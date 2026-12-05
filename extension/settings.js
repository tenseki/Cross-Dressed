import {
  accountHandle, commentPositionKey, connectBluesky, connectMastodon, fedibirdOrigin, getAccounts,
  normalizeMastodonOrigin, registerMastodon, services, webExtension,
} from "./services.js";

const byId = (id) => document.getElementById(id);
const local = webExtension.storage.local;
const mastodonAuthorizationKey = "mastodonAuthorization";
const mastodonServer = byId("mastodon-server");
const commentPosition = byId("comment-position");
let accounts = {};
let pendingMastodon = null;
let settingsBusy = false;

function render() {
  for (const name of Object.keys(services)) {
    const account = accounts[name];
    byId(`${name}-account`).textContent = account ? accountHandle(name, account) : "未接続";
    byId(`${name}-disconnect`).hidden = !account;
    byId(`${name}-disconnect`).disabled = settingsBusy;
  }
  byId("mastodon-registration").hidden = Boolean(accounts.mastodon || pendingMastodon);
  byId("mastodon-connect").disabled = settingsBusy;
  byId("mastodon-authorization").hidden = !pendingMastodon || Boolean(accounts.mastodon);
  byId("mastodon-auth-link").disabled = settingsBusy;
  byId("mastodon-change-server").disabled = settingsBusy;
  byId("mastodon-authorization-server").textContent = pendingMastodon
    ? new URL(pendingMastodon.origin ?? fedibirdOrigin).hostname : "";
  byId("bluesky-authorization").hidden = Boolean(accounts.bluesky);
  for (const element of byId("settings").querySelectorAll("input, button[type=submit]")) {
    element.disabled = settingsBusy;
  }
}

function setMessage(service, message, error = false) {
  const element = byId(`${service}-settings-message`);
  element.textContent = message;
  element.dataset.error = String(error);
}

async function changeSettings(name, change) {
  if (settingsBusy) return;
  settingsBusy = true;
  setMessage(name, "");
  render();
  try {
    await change();
    accounts = await getAccounts();
  } catch (error) {
    setMessage(name, error.message, true);
  } finally {
    settingsBusy = false;
    render();
  }
}

async function storeAccount(name, account) {
  await navigator.locks.request(`${name}-account`, () => account
    ? webExtension.storage.local.set({ [name]: account })
    : webExtension.storage.local.remove(name));
}

byId("mastodon-connect").addEventListener("click", () => changeSettings("mastodon", async () => {
  const origin = normalizeMastodonOrigin(mastodonServer.value);
  // Optional host access must be requested directly from the click handler.
  if (origin !== fedibirdOrigin && !await webExtension.permissions.request({ origins: [`${origin}/*`] })) {
    throw new Error("接続先へのアクセスを許可してから、もう一度お試しください。");
  }
  await navigator.locks.request("mastodon-account", async () => {
    const saved = await local.get(["mastodon", mastodonAuthorizationKey]);
    if (saved.mastodon) return;
    const previous = saved[mastodonAuthorizationKey];
    if (previous && !previous.allowMedia) {
      pendingMastodon = previous;
      return;
    }
    const authorization = await registerMastodon(origin);
    await local.set({ [mastodonAuthorizationKey]: authorization });
    pendingMastodon = authorization;
  });
}));

byId("mastodon-auth-link").addEventListener("click", async () => {
  if (!pendingMastodon) return;
  setMessage("mastodon", "");
  try {
    await webExtension.tabs.create({ url: pendingMastodon.url, active: true });
  } catch {
    setMessage("mastodon", "認証用のタブを開けませんでした。もう一度押してください。", true);
  }
});

byId("mastodon-settings").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = byId("mastodon-code").value.trim();
  const pendingUrl = pendingMastodon?.url;
  if (!pendingUrl || !code) return;
  changeSettings("mastodon", async () => {
    await navigator.locks.request("mastodon-account", async () => {
      const saved = await local.get(["mastodon", mastodonAuthorizationKey]);
      const authorization = saved[mastodonAuthorizationKey];
      if (saved.mastodon) return;
      if (authorization?.url !== pendingUrl || authorization.allowMedia) {
        throw new Error("接続先の認証手続きが変更されました。現在の認証ページからコードを取得してください。");
      }
      const account = await connectMastodon(authorization, code);
      await local.set({ mastodon: account, [mastodonAuthorizationKey]: null });
      pendingMastodon = null;
    });
    byId("mastodon-code").value = "";
  });
});

byId("mastodon-change-server").addEventListener("click", () => changeSettings("mastodon", async () => {
  const pending = pendingMastodon;
  if (!pending) return;
  await navigator.locks.request("mastodon-account", async () => {
    const saved = await local.get([mastodonAuthorizationKey]);
    if (saved[mastodonAuthorizationKey]?.url !== pending.url) return;
    await local.remove(mastodonAuthorizationKey);
    pendingMastodon = null;
    mastodonServer.value = new URL(pending.origin ?? fedibirdOrigin).hostname;
    byId("mastodon-code").value = "";
  });
}));

byId("bluesky-settings").addEventListener("submit", (event) => {
  event.preventDefault();
  const identifier = byId("bluesky-handle").value.trim().replace(/^@/, "");
  const password = byId("bluesky-password").value.trim();
  if (!identifier || !password) return;
  changeSettings("bluesky", async () => {
    try {
      await storeAccount("bluesky", await connectBluesky(identifier, password));
    } finally {
      byId("bluesky-password").value = "";
    }
  });
});

for (const name of Object.keys(services)) {
  byId(`${name}-disconnect`).addEventListener("click", () =>
    changeSettings(name, () => storeAccount(name, null)));
}
let savedPosition;
commentPosition.addEventListener("change", async () => {
  const value = commentPosition.value;
  const status = byId("comment-position-message");
  commentPosition.disabled = true;
  status.textContent = "";
  try {
    await local.set({ [commentPositionKey]: value });
    savedPosition = value;
  } catch {
    commentPosition.value = savedPosition;
    status.textContent = "コメント位置を保存できませんでした。";
    status.dataset.error = "true";
  } finally {
    commentPosition.disabled = false;
  }
});

const saved = await local.get(["mastodon", "bluesky", mastodonAuthorizationKey, commentPositionKey]);
accounts = { mastodon: saved.mastodon, bluesky: saved.bluesky };
const authorization = saved[mastodonAuthorizationKey];
pendingMastodon = authorization?.allowMedia ? null : authorization;
if (accounts.mastodon) {
  mastodonServer.value = new URL(accounts.mastodon.origin ?? fedibirdOrigin).hostname;
}
savedPosition = saved[commentPositionKey] === "after" ? "after" : "before";
commentPosition.value = savedPosition;
commentPosition.disabled = false;
render();

webExtension.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const name of Object.keys(services)) {
    if (changes[name]) accounts[name] = changes[name].newValue;
  }
  if (changes[mastodonAuthorizationKey]) {
    const authorization = changes[mastodonAuthorizationKey].newValue;
    pendingMastodon = authorization?.allowMedia ? null : authorization;
  }
  if (changes[commentPositionKey]) {
    savedPosition = changes[commentPositionKey].newValue === "after" ? "after" : "before";
    commentPosition.value = savedPosition;
  }
  render();
});

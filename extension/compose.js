import {
  accountHandle, accountId, blueskyLength, blueskyPostContent, commentPositionKey, editorKey,
  firstPostLink, getAccounts, hasPostLink, legacyEditorKey, mastodonLength, pageEditorKey, pageSubmissionKey, recordKey,
  services, submissionKey, webExtension,
} from "./services.js";

const isPopup = document.documentElement.classList.contains("popup");
const composerUrl = new URL(location.href);
if (!isPopup && composerUrl.searchParams.has("settings")) {
  location.replace(webExtension.runtime.getURL("settings.html"));
}
const popupSource = isPopup ? activePage() : null;
if (isPopup) {
  const page = await fetch(webExtension.runtime.getURL("compose.html"));
  if (!page.ok) throw new Error("投稿画面を読み込めませんでした。");
  const template = new DOMParser().parseFromString(await page.text(), "text/html");
  const main = template.querySelector("main");
  if (!main) throw new Error("投稿画面が見つかりませんでした。");
  document.querySelector("main").replaceWith(main);
}

const byId = (id) => document.getElementById(id);
const targets = Array.from(document.querySelectorAll("input[name=target]"));
const body = byId("body");
const visibility = byId("visibility");
const blueskyCard = byId("bluesky-card");
const quoteButton = byId("insert-quote");
const restoreButtons = { title: byId("restore-title"), url: byId("restore-url") };
const publish = byId("publish");
const results = byId("results");
const tabSourceKey = "cross-dressed-tab-source";
const local = webExtension.storage.local;

let accounts = {};
let draft = null;
let sourceText = "";
let sourcePage = null;
let quotedSelection = "";
let currentEditorKey = pageEditorKey();
let currentSubmissionKey = pageSubmissionKey();
let editorPage = null;
let bodyBeforeEdit = null;
let shortenedFields = {};
let commentPosition = "before";
let newComposer = false;
let requestInProgress = false;
let composerError = "";
let checked = new Set();

async function activePage() {
  try {
    const [tab] = await webExtension.tabs.query({ active: true, currentWindow: true });
    const page = new URL(tab?.url);
    if (["http:", "https:"].includes(page.protocol) && !page.username && !page.password) {
      return {
        title: tab.title?.trim(),
        url: tab.url,
        selection: Number.isInteger(tab.id) ? readPageSelection(tab.id, page.href) : null,
      };
    }
  } catch {
    // Restricted pages and browsers without a saved permission open a blank composer.
  }
  return null;
}

async function readPageSelection(tabId, url) {
  try {
    const [selection] = await webExtension.scripting.executeScript({
      target: { tabId },
      args: [url],
      func: (expectedUrl) => {
        if (document.URL !== expectedUrl) return "";
        return document.getSelection()?.toString().trim() ?? "";
      },
    });
    return typeof selection?.result === "string" ? selection.result : "";
  } catch {
    // The page can still be shared when scripting is unavailable.
    return "";
  }
}

function canInsertQuote() {
  return Boolean(quotedSelection) && !body.readOnly && !body.value.includes(quotedSelection);
}

function insertQuote() {
  if (!canInsertQuote()) return;
  let reference = "";
  let comment = body.value;
  if (commentPosition === "after") {
    const lines = body.value.split("\n");
    const url = sourcePage?.url;
    let index = url ? lines.findIndex((line) => line.trim() === url || (
      URL.canParse(line.trim()) && new URL(line.trim()).href === new URL(url).href
    )) : -1;
    if (index === -1 && sourcePage?.title) {
      index = lines.findIndex((line) => line.trim() === sourcePage.title);
    }
    if (index !== -1) {
      reference = `${lines.slice(0, index + 1).join("\n")}\n`;
      comment = lines.slice(index + 1).join("\n");
    }
  }
  const beforeComment = `${reference}${quotedSelection}\n`;
  const separator = comment && !comment.startsWith("\n") ? "\n" : "";
  body.value = `${beforeComment}${separator}${comment}`;
  focusAt(beforeComment.length);
  newComposer = false;
  trackEdit();
}

function initialText() {
  if (!sourceText) return "";
  return commentPosition === "after" ? `${sourceText}\n` : `\n${sourceText}`;
}

function focusAt(offset) {
  body.focus();
  body.setSelectionRange(offset, offset);
}

function focusNewComment() {
  if (newComposer) focusAt(commentPosition === "after" ? body.value.length : 0);
}

function loadComposer(saved) {
  draft = saved[currentSubmissionKey] ?? null;
  const legacy = saved[editorKey];
  const editor = saved[currentEditorKey] ?? (legacyEditorKey(legacy) === currentEditorKey ? legacy : null);
  editorPage = editor?.page ?? sourcePage;
  bodyBeforeEdit = null;
  shortenedFields = { ...editor?.shortenedFields };
  newComposer = !draft && typeof editor?.text !== "string";
  body.value = draft?.text ?? editor?.text ?? initialText();
  visibility.value = draft?.visibility ?? editor?.visibility ?? "public";
  blueskyCard.checked = draft ? Boolean(draft.blueskyCard) : (editor?.includeBlueskyCard ?? true);
  checked = new Set(editor?.targets ?? Object.keys(accounts));
}

async function saveEditor() {
  if (draft) return;
  await local.set({ [currentEditorKey]: {
    ...(newComposer ? {} : { text: body.value }),
    source: sourceText,
    page: editorPage,
    shortenedFields,
    visibility: visibility.value,
    includeBlueskyCard: blueskyCard.checked,
    targets: [...checked],
  } });
}

function trackEdit() {
  if (composerError) composerError = "";
  saveEditor().catch(() => {
    composerError = "下書きを保存できませんでした。";
    render();
  });
  render();
}

function canRestore(field) {
  const value = sourcePage?.[field];
  if (!value || body.readOnly) return false;
  if (field === "title") return !body.value.includes(value);
  return !body.value.split("\n").some((line) => line.trim() === value) && !hasPostLink(body.value, value);
}

function trackBodyEdit(event) {
  newComposer = false;
  const lines = body.value.split("\n");
  const before = event.inputType?.startsWith("delete") ? bodyBeforeEdit?.split("\n") : null;
  for (const field of Object.keys(restoreButtons)) {
    const previous = shortenedFields[field];
    const original = sourcePage?.[field];
    // A shortened source line can be replaced without guessing which prose belongs to the user.
    if (original && before?.length === lines.length) {
      const index = before.findIndex((line, i) =>
        (line === original || line === previous) && isShortened(line, lines[i]));
      if (index !== -1) shortenedFields[field] = lines[index];
    }
    if (!lines.includes(shortenedFields[field])) delete shortenedFields[field];
  }
  bodyBeforeEdit = null;
  trackEdit();
}

function isShortened(before, after) {
  const removed = before.length - after.length;
  if (!after || removed <= 0) return false;
  let prefix = 0;
  while (prefix < after.length && before[prefix] === after[prefix]) prefix++;
  return before.slice(prefix + removed) === after.slice(prefix);
}

function restorePageField(field) {
  if (!canRestore(field)) return;
  const lines = body.value ? body.value.split("\n") : [];
  const value = sourcePage[field];
  const shortened = shortenedFields[field];
  const index = lines.indexOf(shortened);
  const anchor = field === "title" ? sourcePage.url : sourcePage.title;
  const anchorIndex = anchor ? lines.findIndex((line) => line.trim() === anchor) : -1;
  if (index !== -1 && index === lines.lastIndexOf(shortened)) {
    lines[index] = value;
    body.value = lines.join("\n");
  } else if (anchorIndex !== -1) {
    lines.splice(field === "title" ? anchorIndex : anchorIndex + 1, 0, value);
    body.value = lines.join("\n");
  } else {
    const separator = body.value && !body.value.endsWith("\n") ? "\n" : "";
    body.value += separator + value;
  }
  delete shortenedFields[field];
  newComposer = false;
  body.focus();
  trackEdit();
}

function pendingSubmission() {
  return draft?.targets.some((name) => draft.results[name]?.pending);
}

async function sendCommand(action, fields) {
  const reply = await webExtension.runtime.sendMessage({
    type: "cross-dressed-submission", action, sourceUrl: sourcePage?.url ?? "", ...fields,
  });
  if (!reply?.ok) throw new Error("投稿処理の結果を取得できませんでした。");
}

async function changeSubmission(action, fields) {
  requestInProgress = true;
  composerError = "";
  render();
  try {
    await sendCommand(action, fields);
    loadComposer(await local.get([currentEditorKey, editorKey, currentSubmissionKey]));
  } catch {
    composerError = "投稿処理の結果を確認できませんでした。投稿先を確認してください。";
  } finally {
    requestInProgress = false;
    render();
  }
}

async function openComposerTab() {
  try {
    await saveEditor();
    const url = new URL(webExtension.runtime.getURL("compose.html"));
    if (sourcePage) url.hash = new URLSearchParams({ title: sourcePage.title ?? "", url: sourcePage.url });
    await webExtension.tabs.create({ url: url.href, active: true });
  } catch {
    composerError = "投稿タブを開けませんでした。";
    render();
  }
}

async function openSettingsTab() {
  try {
    await webExtension.tabs.create({ url: webExtension.runtime.getURL("settings.html"), active: true });
  } catch {
    composerError = "接続設定を開けませんでした。";
    render();
  }
}

function activeTargets() {
  return draft?.targets ?? Object.keys(services).filter((name) => checked.has(name) && accounts[name]);
}

function makeCard(text) {
  if (!blueskyCard.checked) return null;
  const source = editorPage?.url;
  const sharedLink = source && URL.canParse(source) && hasPostLink(text, source) ? new URL(source).href : "";
  const uri = sharedLink || firstPostLink(text);
  if (!uri) return null;
  const title = sharedLink ? editorPage.title : "";
  return { uri, title: title || new URL(uri).hostname };
}

function render() {
  const selected = activeTargets();
  const publishing = requestInProgress || pendingSubmission();
  for (const { value: name } of targets) {
    const account = accounts[name];
    byId(`${name}-target`).textContent = account ? `${services[name]} ${accountHandle(name, account)}` : services[name];
  }
  for (const target of targets) {
    target.checked = selected.includes(target.value);
    target.disabled = requestInProgress || Boolean(draft) || !accounts[target.value];
  }
  byId("setup-hint").hidden = Boolean(accounts.mastodon || accounts.bluesky);
  body.readOnly = requestInProgress || Boolean(draft);
  quoteButton.hidden = !canInsertQuote();
  for (const field of Object.keys(restoreButtons)) {
    restoreButtons[field].hidden = !canRestore(field);
  }
  visibility.disabled = requestInProgress || Boolean(draft);
  byId("visibility-control").hidden = !selected.includes("mastodon");
  byId("bluesky-card-control").hidden = !selected.includes("bluesky");
  blueskyCard.disabled = requestInProgress || Boolean(draft) || !firstPostLink(body.value);

  const text = body.value.trim();
  const mastodonLimit = accounts.mastodon?.maxCharacters ?? 500;
  const mastodonCount = mastodonLength(text, accounts.mastodon?.urlLength ?? 23);
  byId("mastodon-count").textContent = `Mastodon 約 ${mastodonCount} / ${mastodonLimit}`;
  byId("mastodon-count").classList.toggle("over-limit", mastodonCount > mastodonLimit);
  const blueskyText = draft ? (draft.blueskyPost?.text ?? draft.text) : blueskyPostContent(text).text;
  const { characters, bytes } = blueskyLength(blueskyText);
  const blueskyOverLimit = characters > 300 || bytes > 3000;
  const byteNote = bytes > 3000 ? `（${bytes} / 3000 バイト）` : "";
  const linkNote = blueskyText !== text ? "（リンク短縮後）" : "";
  byId("bluesky-count").textContent = `Bluesky ${characters} / 300${byteNote}${linkNote}`;
  byId("bluesky-count").classList.toggle("over-limit", blueskyOverLimit);

  const remaining = selected.filter((name) => !draft?.results[name]?.ok);
  const accountMismatch = draft && remaining.some((name) =>
    !accounts[name] || accountId(name, accounts[name]) !== draft.accounts[name]);
  let message = "";
  if (accountMismatch) {
    message = "再試行するには、投稿開始時と同じアカウントを接続してください。";
  } else if (selected.includes("bluesky") && blueskyOverLimit) {
    message = "Bluesky の文字数上限を超えています。";
  }
  byId("validation").textContent = message || composerError;
  byId("validation").dataset.error = String(Boolean(message || composerError));

  publish.hidden = Boolean(draft) && !remaining.length;
  publish.disabled = publishing || !text || !remaining.length || Boolean(message);
  publish.textContent = publishing ? "送信中…" : draft ? "未完了の投稿を再試行" : "投稿する";
  byId("new-draft").hidden = !draft || publishing;
  renderResults();
}

function renderResults() {
  results.hidden = !draft;
  results.replaceChildren();
  if (!draft) return;
  for (const name of draft.targets) {
    const item = document.createElement("li");
    const result = draft.results[name];
    if (result?.ok && result.url) {
      const link = document.createElement("a");
      link.href = result.url;
      link.textContent = `${services[name]} に投稿済み`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      item.append(link);
    } else {
      const message = result?.ok ? "投稿済み" : result?.error || "送信中…";
      item.textContent = `${services[name]} · ${message}`;
      item.dataset.error = String(Boolean(result?.error));
    }
    results.append(item);
  }
}

byId("open-tab").addEventListener("click", openComposerTab);
byId("toggle-settings").addEventListener("click", openSettingsTab);

for (const target of targets) {
  target.addEventListener("change", () => {
    if (target.checked) checked.add(target.value);
    else checked.delete(target.value);
    trackEdit();
  });
}
body.addEventListener("beforeinput", () => { bodyBeforeEdit = body.value; });
body.addEventListener("input", trackBodyEdit);
quoteButton.addEventListener("click", insertQuote);
for (const [field, button] of Object.entries(restoreButtons)) {
  button.addEventListener("click", () => restorePageField(field));
}
visibility.addEventListener("change", trackEdit);
blueskyCard.addEventListener("change", trackEdit);

byId("new-draft").addEventListener("click", async () => {
  if (!draft || requestInProgress || pendingSubmission()) return;
  await changeSubmission("clear", { id: draft.id });
  focusNewComment();
});

byId("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  if (publish.disabled || publish.hidden) return;
  if (draft) return changeSubmission("retry", { id: draft.id });
  const selected = activeTargets();
  const text = body.value.trim();
  const sendsToBluesky = selected.includes("bluesky");
  return changeSubmission("publish", { draft: {
    id: crypto.randomUUID(),
    rkey: recordKey(),
    createdAt: new Date().toISOString(),
    text,
    visibility: visibility.value,
    blueskyPost: sendsToBluesky ? blueskyPostContent(text) : null,
    blueskyCard: sendsToBluesky ? makeCard(text) : null,
    targets: selected,
    accounts: Object.fromEntries(selected.map((name) => [name, accountId(name, accounts[name])])),
    results: {},
  } });
});

byId("open-tab").hidden = !isPopup;
const pageFromTab = new URLSearchParams(composerUrl.hash.slice(1));
if (pageFromTab.get("url")) {
  sourcePage = { title: pageFromTab.get("title"), url: pageFromTab.get("url") };
  sessionStorage.setItem(tabSourceKey, JSON.stringify(sourcePage));
  composerUrl.hash = "";
  history.replaceState(null, "", composerUrl.href);
} else if (!isPopup) {
  sourcePage = JSON.parse(sessionStorage.getItem(tabSourceKey));
}
const sourceTab = await popupSource;
if (sourceTab) sourcePage = { title: sourceTab.title, url: sourceTab.url };
if (sourcePage) sourceText = [sourcePage.title, sourcePage.url].filter(Boolean).join("\n");
currentEditorKey = pageEditorKey(sourcePage?.url);
currentSubmissionKey = pageSubmissionKey(sourcePage?.url);
const [savedAccounts, saved] = await Promise.all([
  getAccounts(),
  local.get([currentEditorKey, editorKey, currentSubmissionKey, submissionKey, commentPositionKey]),
]);
accounts = savedAccounts;
commentPosition = saved[commentPositionKey] === "after" ? "after" : "before";
if (saved[submissionKey]) {
  try {
    await sendCommand("migrate");
    Object.assign(saved, await local.get(currentSubmissionKey));
  } catch {
    composerError = "以前の投稿結果を読み込めませんでした。";
  }
}
const previousDraft = !isPopup && sessionStorage.getItem("cross-dressed-draft");
if (previousDraft && !saved[currentSubmissionKey]) {
  try {
    await sendCommand("restore", { draft: JSON.parse(previousDraft) });
    Object.assign(saved, await local.get(currentSubmissionKey));
    sessionStorage.removeItem("cross-dressed-draft");
  } catch {
    composerError = "以前の投稿結果を読み込めませんでした。";
  }
}
loadComposer(saved);
webExtension.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  if (changes[commentPositionKey]) {
    commentPosition = changes[commentPositionKey].newValue === "after" ? "after" : "before";
    if (newComposer && !draft) {
      body.value = initialText();
      if (document.activeElement === body) focusNewComment();
    }
  }
  for (const name of Object.keys(services)) {
    if (!changes[name]) continue;
    if (changes[name].newValue) {
      if (!accounts[name]) checked.add(name);
      accounts[name] = changes[name].newValue;
    } else {
      checked.delete(name);
      delete accounts[name];
    }
  }
  if (changes[currentSubmissionKey]) {
    const submitted = changes[currentSubmissionKey].newValue;
    if (submitted) {
      draft = submitted;
      newComposer = false;
      body.value = submitted.text;
      visibility.value = submitted.visibility;
      blueskyCard.checked = Boolean(submitted.blueskyCard);
    } else {
      loadComposer(await local.get([currentEditorKey, editorKey, currentSubmissionKey]));
    }
  } else if (changes[currentEditorKey] && !draft && !document.hasFocus()) {
    loadComposer({ [currentEditorKey]: changes[currentEditorKey].newValue });
  }
  render();
});
render();
focusNewComment();
sourceTab?.selection?.then((selection) => {
  if (!selection) return;
  quotedSelection = `"${selection}"`;
  render();
});
if (pendingSubmission()) {
  sendCommand("recover", { id: draft.id }).catch(() => {
    composerError = "送信結果を確認できませんでした。投稿画面を開き直してください。";
    render();
  });
}

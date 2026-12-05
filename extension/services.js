export const services = { mastodon: "Mastodon", bluesky: "Bluesky" };
export const webExtension = globalThis.browser ?? chrome;
export const editorKey = "cross-dressed-editor";
export const submissionKey = "cross-dressed-submission";
export const commentPositionKey = "comment-position";

function pageStorageSuffix(url) {
  return url && URL.canParse(url) ? new URL(url).href : "manual";
}

export function pageEditorKey(url) {
  return `${editorKey}:${pageStorageSuffix(url)}`;
}

export function pageSubmissionKey(url) {
  return `${submissionKey}:${pageStorageSuffix(url)}`;
}

export function legacyEditorKey(editor) {
  return pageEditorKey(editor?.page?.url ?? editor?.source?.split("\n").at(-1));
}

export const fedibirdOrigin = "https://fedibird.com";
const bsky = "https://bsky.social/xrpc";
const cardService = "https://cardyb.bsky.app/v1/extract";
const redirect = "urn:ietf:wg:oauth:2.0:oob";
const scopes = "read:accounts write:statuses";
const encoder = new TextEncoder();
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const urlPattern = /https?:\/\/[^\s<>"`「」『』【】（）。、，！？]+/gu;

class HttpError extends Error {
  constructor(status, code) {
    super(`サーバーが HTTP ${status} を返しました。`);
    this.status = status;
    this.code = code;
  }
}

async function request(url, { method = "GET", token, body, payload, headers, timeout = 20000 } = {}) {
  const requestHeaders = new Headers(headers);
  if (token) requestHeaders.set("Authorization", `Bearer ${token}`);
  if (body) requestHeaders.set("Content-Type", "application/json");

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: body ? JSON.stringify(body) : payload,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new Error("通信に失敗しました。ネット接続と拡張機能のサイトアクセスを確認してください。");
  }
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    throw new HttpError(response.status, details?.error);
  }
  return response.json();
}

export function getAccounts() {
  return webExtension.storage.local.get(["mastodon", "bluesky"]);
}

export function normalizeMastodonOrigin(input) {
  const host = input.trim().replace(/^https:\/\//i, "").replace(/\/$/, "");
  const address = `https://${host}`;
  const url = /^[^\s/\\@?#]+$/u.test(host) && URL.canParse(address) ? new URL(address) : null;
  if (!url || url.port || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(url.hostname)) {
    throw new Error("Mastodon サーバーのドメイン名を入力してください（例 mastodon.social）。");
  }
  return url.origin;
}

function mastodonOrigin(account) {
  return account.origin ?? fedibirdOrigin;
}

export function accountHandle(service, account) {
  if (service !== "mastodon" || account.handle.includes("@")) return `@${account.handle}`;
  return `@${account.handle}@${new URL(mastodonOrigin(account)).hostname}`;
}

export function accountId(service, account) {
  if (service !== "mastodon") return account.did;
  const origin = mastodonOrigin(account);
  // Keep the IDs stored in existing Fedibird drafts and submission results valid.
  return origin === fedibirdOrigin ? account.id : `${origin}#${account.id}`;
}

export async function registerMastodon(origin) {
  const app = await request(`${origin}/api/v1/apps`, {
    method: "POST",
    body: { client_name: "Cross Dressed", redirect_uris: redirect, scopes },
  });
  if (!app?.client_id || !app.client_secret) {
    throw new Error("接続先から Mastodon の認証情報を取得できませんでした。");
  }
  const url = new URL("/oauth/authorize", origin);
  url.search = new URLSearchParams({
    client_id: app.client_id,
    redirect_uri: redirect,
    response_type: "code",
    scope: scopes,
  });
  return { origin, clientId: app.client_id, clientSecret: app.client_secret, url: url.href };
}

export async function connectMastodon(app, code) {
  const origin = mastodonOrigin(app);
  const { access_token: token } = await request(`${origin}/oauth/token`, {
    method: "POST",
    body: {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      redirect_uri: redirect,
      grant_type: "authorization_code",
      code,
    },
  }).catch((error) => {
    if (error.code === "invalid_grant" || error.status === 400) {
      throw new Error("サーバーが認証コードを受け付けませんでした。「認証ページを別タブで開く」から新しいコードを取得してください。");
    }
    throw error;
  });
  if (!token) throw new Error("Mastodon のアクセストークンを取得できませんでした。");
  const [profile, limits] = await Promise.all([
    request(`${origin}/api/v1/accounts/verify_credentials`, { token }),
    mastodonLimits(origin),
  ]);
  if (!profile?.id || !profile.acct) throw new Error("Mastodon のアカウント情報を取得できませんでした。");
  return { id: profile.id, handle: profile.acct, origin, token, ...limits };
}

async function mastodonLimits(origin) {
  const instance = await request(`${origin}/api/v2/instance`)
    .catch(() => request(`${origin}/api/v1/instance`))
    .catch(() => ({}));
  const statuses = instance.configuration?.statuses;
  return {
    maxCharacters: statuses?.max_characters ?? instance.max_toot_chars ?? 500,
    urlLength: statuses?.characters_reserved_per_url ?? 23,
  };
}

export function connectBluesky(identifier, password) {
  return request(`${bsky}/com.atproto.server.createSession`, {
    method: "POST",
    body: { identifier, password },
  }).then(readBlueskySession);
}

function readBlueskySession(session) {
  const { did, handle, accessJwt, refreshJwt } = session;
  if (!did || !handle || !accessJwt || !refreshJwt || session.active === false) {
    throw new Error("Bluesky のセッションを取得できませんでした。");
  }
  return { did, handle, accessJwt, refreshJwt };
}

export async function postMastodon(account, draft) {
  const origin = mastodonOrigin(account);
  const post = await request(`${origin}/api/v1/statuses`, {
    method: "POST",
    token: account.token,
    headers: { "Idempotency-Key": draft.id },
    body: { status: draft.text, visibility: draft.visibility },
  });
  return safePostUrl(post.url, origin);
}

function sessionExpired(error) {
  return error.status === 401 || error.code === "ExpiredToken";
}

function safePostUrl(url, origin) {
  try {
    return new URL(url).origin === origin ? url : "";
  } catch {
    return "";
  }
}

async function refreshBluesky(account) {
  return navigator.locks.request("bluesky-account", async () => {
    const { bluesky: current } = await getAccounts();
    if (current?.did !== account.did) throw new Error("元の Bluesky アカウントを接続してください。");
    if (current.accessJwt !== account.accessJwt) return current;
    let refreshed;
    try {
      refreshed = readBlueskySession(await request(`${bsky}/com.atproto.server.refreshSession`, {
        method: "POST",
        token: current.refreshJwt,
      }));
    } catch (error) {
      if (error.status === 400 || error.status === 401) {
        throw new Error("Bluesky の接続が期限切れです。接続設定で再接続してください。");
      }
      throw error;
    }
    await webExtension.storage.local.set({ bluesky: refreshed });
    return refreshed;
  });
}

async function cardThumbnail(image, page) {
  if (typeof image !== "string" || !image.trim()) return null;
  try {
    const url = new URL(image, page);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const response = await fetch(url.href, {
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok || Number(response.headers.get("Content-Length")) > 1_000_000) return null;
    const blob = await response.blob();
    if (blob.size > 0 && blob.size <= 1_000_000 && /^image\/(jpeg|png|webp|gif)$/.test(blob.type)) return blob;
  } catch {
    // A normal external card can still be sent without a thumbnail.
  }
  return null;
}

async function prepareBlueskyCard(card) {
  // Previously saved test cards keep their text and never acquire a new image on retry.
  if (card.external) return { external: card.external, image: null };
  const endpoint = new URL(cardService);
  endpoint.searchParams.set("url", card.uri);
  const metadata = await request(endpoint.href, { timeout: 6000 }).catch(() => null);
  const title = typeof metadata?.title === "string" ? metadata.title.trim() : "";
  const description = typeof metadata?.description === "string" ? metadata.description.trim() : "";
  const image = await cardThumbnail(metadata?.image, metadata?.url || card.uri);
  return { external: { uri: card.uri, title: title || card.title, description }, image };
}

export async function postBluesky(account, draft) {
  const collection = "app.bsky.feed.post";
  const query = new URLSearchParams({ repo: account.did, collection, rkey: draft.rkey });
  // Retry drafts from earlier versions with their original text and record key.
  const { text, facets } = draft.blueskyPost ?? blueskyPostContent(draft.text, false);
  const record = {
    $type: collection,
    text,
    createdAt: draft.createdAt,
  };
  if (facets.length) record.facets = facets;
  const card = draft.blueskyCard ? await prepareBlueskyCard(draft.blueskyCard) : null;

  async function createOrConfirm(session) {
    if (card && !record.embed) {
      const external = { ...card.external };
      if (card.image) {
        try {
          const { blob } = await request(`${bsky}/com.atproto.repo.uploadBlob`, {
            method: "POST",
            token: session.accessJwt,
            headers: { "Content-Type": card.image.type },
            payload: card.image,
          });
          if (blob) external.thumb = blob;
        } catch (error) {
          if (sessionExpired(error)) throw error;
        }
      }
      record.embed = { $type: "app.bsky.embed.external", external };
    }
    try {
      await request(`${bsky}/com.atproto.repo.createRecord`, {
        method: "POST",
        token: session.accessJwt,
        body: { repo: account.did, collection, rkey: draft.rkey, record },
      });
    } catch (error) {
      if (sessionExpired(error)) throw error;

      // A lost response can leave the record on the server. Look up the same key.
      const existing = await request(`${bsky}/com.atproto.repo.getRecord?${query}`, {
        token: session.accessJwt,
      }).catch(() => null);
      if (existing?.value?.text !== record.text || existing?.value?.createdAt !== record.createdAt) {
        throw error;
      }
    }
  }

  try {
    await createOrConfirm(account);
  } catch (error) {
    if (!sessionExpired(error)) throw error;
    await createOrConfirm(await refreshBluesky(account));
  }
  return `https://bsky.app/profile/${encodeURIComponent(account.did)}/post/${draft.rkey}`;
}

export function recordKey(now = Date.now()) {
  const alphabet = "234567abcdefghijklmnopqrstuvwxyz";
  const random = crypto.getRandomValues(new Uint32Array(2));
  const microseconds = BigInt(now) * 1000n + BigInt(random[0] % 1000);
  let value = (microseconds << 10n) | BigInt(random[1] & 1023);
  let key = "";
  for (let digit = 0; digit < 13; digit++) {
    key = alphabet[Number(value & 31n)] + key;
    value >>= 5n;
  }
  return key;
}

function* links(text) {
  for (const match of text.matchAll(urlPattern)) {
    const url = match[0].replace(/[.,!?;:]+$/u, "");
    // Keep paired parentheses inside a URL, such as a Wikipedia article.
    const open = url.split("(").length;
    const close = url.split(")").length;
    const tail = url.match(/\)+$/u)?.[0].length ?? 0;
    const extra = Math.min(tail, Math.max(0, close - open));
    const value = extra ? url.slice(0, -extra) : url;
    if (URL.canParse(value)) yield { value, index: match.index };
  }
}

export function firstPostLink(text) {
  for (const { value } of links(text)) {
    const url = new URL(value);
    if (!url.username && !url.password) return url.href;
  }
  return "";
}

export function hasPostLink(text, uri) {
  if (!URL.canParse(uri)) return false;
  const target = new URL(uri).href;
  for (const { value } of links(text)) {
    if (new URL(value).href === target) return true;
  }
  return false;
}

function graphemes(text) {
  return [...segmenter.segment(text)].length;
}

export function mastodonLength(text, urlLength) {
  let offset = 0;
  let count = 0;
  for (const link of links(text)) {
    count += countWithoutRemoteDomains(text.slice(offset, link.index)) + urlLength;
    offset = link.index + link.value.length;
  }
  return count + countWithoutRemoteDomains(text.slice(offset));
}

function countWithoutRemoteDomains(text) {
  return graphemes(text.replace(/(^|[^\w@])(@[\w.-]+)@[\w.-]+\.[a-z]{2,}/giu, "$1$2"));
}

export function blueskyLength(text) {
  return { characters: graphemes(text), bytes: encoder.encode(text).length };
}

function blueskyLinkLabel(value) {
  const url = new URL(value);
  if (url.username || url.password) return value;
  const path = url.pathname === "/" ? "" : url.pathname;
  const suffix = path + url.search + url.hash;
  const label = suffix.length <= 15 ? suffix : `${suffix.slice(0, 13)}...`;
  return url.host + label;
}

export function blueskyPostContent(text, shortenLinks = true) {
  const facets = [];
  let offset = 0;
  let byteEnd = 0;
  let output = "";
  for (const { value, index } of links(text)) {
    const preceding = text.slice(offset, index);
    const label = shortenLinks ? blueskyLinkLabel(value) : value;
    const byteStart = byteEnd + encoder.encode(preceding).length;
    byteEnd = byteStart + encoder.encode(label).length;
    facets.push({
      index: { byteStart, byteEnd },
      features: [{ $type: "app.bsky.richtext.facet#link", uri: value }],
    });
    output += preceding + label;
    offset = index + value.length;
  }
  return { text: output + text.slice(offset), facets };
}

import {
  accountId, editorKey, getAccounts, legacyEditorKey, pageEditorKey, pageSubmissionKey,
  postBluesky, postMastodon, submissionKey, webExtension,
} from "./services.js";

const local = webExtension.storage.local;
const posts = { mastodon: postMastodon, bluesky: postBluesky };
const interrupted = "送信結果を確認できませんでした。投稿先を確認してから再試行してください。";

function markInterrupted(draft) {
  let changed = false;
  for (const service of draft.targets) {
    if (draft.results[service]?.pending) {
      draft.results[service] = { error: interrupted };
      changed = true;
    }
  }
  return changed;
}

async function sendDraft(draft, key) {
  const unsent = draft.targets.filter((service) => !draft.results[service]?.ok);
  for (const service of unsent) draft.results[service] = { pending: true };
  await local.set({ [key]: draft });

  let updates = Promise.resolve();
  await Promise.allSettled(unsent.map(async (service) => {
    let result;
    try {
      const { [service]: account } = await getAccounts();
      if (!account || accountId(service, account) !== draft.accounts[service]) {
        throw new Error("投稿開始時と同じアカウントを接続してください。");
      }
      const url = await posts[service](account, draft);
      result = { ok: true, url };
    } catch (error) {
      result = { error: error.message };
    }
    updates = updates.catch(() => {}).then(() => {
      draft.results[service] = result;
      return local.set({ [key]: draft });
    });
    await updates;
  }));
  await updates;
}

async function migrateSubmission() {
  const { [submissionKey]: draft, [editorKey]: legacy } = await local.get([submissionKey, editorKey]);
  if (!draft) return;
  const legacyUrl = legacy?.text?.trim() === draft.text
    ? legacy?.page?.url ?? legacy?.source?.split("\n").at(-1)
    : undefined;
  const sourceUrl = draft.sourceUrl ?? legacyUrl ?? "";
  const key = pageSubmissionKey(sourceUrl);
  const { [key]: existing } = await local.get(key);
  if (!existing) await local.set({ [key]: { ...draft, sourceUrl } });
  if (!existing || existing.id === draft.id) await local.remove(submissionKey);
}

async function updateSubmission(message, key) {
  const { [key]: draft } = await local.get(key);
  switch (message.action) {
    case "publish":
      if (!draft) await sendDraft({ ...message.draft, sourceUrl: message.sourceUrl }, key);
      break;
    case "retry":
      if (draft?.id === message.id) await sendDraft(draft, key);
      break;
    case "recover":
      if (draft?.id === message.id && markInterrupted(draft)) {
        await local.set({ [key]: draft });
      }
      break;
    case "clear":
      if (draft?.id === message.id) {
        const keys = [key];
        if (typeof draft.sourceUrl === "string") {
          const draftKey = pageEditorKey(draft.sourceUrl);
          keys.push(draftKey);
          const { [editorKey]: legacy } = await local.get(editorKey);
          if (legacy && legacyEditorKey(legacy) === draftKey) keys.push(editorKey);
        } else {
          keys.push(editorKey);
        }
        await local.remove(keys);
      }
      break;
    case "restore":
      if (!draft) {
        markInterrupted(message.draft);
        await local.set({ [key]: { ...message.draft, sourceUrl: message.sourceUrl } });
      }
      break;
  }
}

webExtension.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type !== "cross-dressed-submission") return false;
  const migrating = message.action === "migrate";
  const key = migrating ? submissionKey : pageSubmissionKey(message.sourceUrl);
  // Serialize actions for the same page while leaving other pages available.
  navigator.locks.request(key, () => migrating ? migrateSubmission() : updateSubmission(message, key)).then(
    () => reply({ ok: true }),
    () => reply({ ok: false }),
  );
  return true;
});

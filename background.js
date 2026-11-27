"use strict";
// 表示する HTML は chrome.storage.session（ブラウザを閉じると消える）に置き、
// 新しいタブの viewer.html が読む。メッセージで直接渡すと、service worker が
// 止まったときにタブの側で受け取れないため。
const MAX_KEPT_PREVIEWS = 20;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "open-preview") return false;
  (async () => {
    const id = `preview:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const { html, title, sourceUrl, failures } = message;
    await chrome.storage.session.set({ [id]: { html, title, sourceUrl, failures } });
    await dropOldPreviews();
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`viewer.html#${encodeURIComponent(id)}`),
      index: sender.tab ? sender.tab.index + 1 : undefined,
      openerTabId: sender.tab?.id,
    });
    sendResponse({ ok: true });
  })().catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true;
});

async function dropOldPreviews() {
  const keys = Object.keys(await chrome.storage.session.get(null))
    .filter((key) => key.startsWith("preview:"))
    .sort((a, b) => Number(a.split(":")[1]) - Number(b.split(":")[1]));
  const stale = keys.slice(0, Math.max(0, keys.length - MAX_KEPT_PREVIEWS));
  if (stale.length) await chrome.storage.session.remove(stale);
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id && tab.url?.startsWith("https://github.com/")) {
    chrome.tabs.sendMessage(tab.id, { type: "preview-current-page" }).catch(() => {});
  }
});

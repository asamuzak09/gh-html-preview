"use strict";
// 取ってきた HTML は、拡張機能の権限を持たない sandbox.html の中で動かす。
// プレビューするファイルのスクリプトが chrome.* や拡張機能の保存領域に触れないようにするため。
const frame = document.getElementById("frame");
const id = decodeURIComponent(location.hash.slice(1));

(async () => {
  const stored = (await chrome.storage.session.get(id))[id];
  if (!stored) {
    document.getElementById("warning").hidden = false;
    document.getElementById("warning").textContent =
      "プレビューの内容が見つかりません（ブラウザを閉じると消えます）。GitHub の画面からもう一度開いてください。";
    frame.remove();
    return;
  }
  document.title = `${stored.title} – プレビュー`;
  const source = document.getElementById("source");
  source.href = stored.sourceUrl;
  source.textContent = decodeURI(stored.sourceUrl.replace("https://github.com/", ""));
  if (stored.failures?.length) {
    const warning = document.getElementById("warning");
    warning.hidden = false;
    warning.textContent = `読めなかったファイル ${stored.failures.length} 件`;
    warning.title = stored.failures.join("\n");
  }
  // 読み込みの終わりを取り逃がさないよう、内容が揃ってから sandbox を読み込む。
  frame.addEventListener("load", () => {
    frame.contentWindow.postMessage({ type: "render", html: stored.html }, "*");
  }, { once: true });
  frame.src = "sandbox.html";
})();

"use strict";
// 新しいタブの viewer.html と、GitHub の PR の画面に埋め込んだ枠の両方から使う。
window.addEventListener("message", (event) => {
  if (event.data?.type !== "render") return;
  document.open();
  document.write(event.data.html);
  document.close();
  // 埋め込んだ側が枠の高さを合わせられるよう、中身の高さを知らせる。
  // document.open で window の登録は消えるので、書き込んだ後に登録する。
  const report = () => parent.postMessage(
    { type: "gh-html-preview:height", height: document.documentElement.scrollHeight }, "*");
  new ResizeObserver(report).observe(document.documentElement);
  report();
}, { once: true });

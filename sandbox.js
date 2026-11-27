"use strict";
window.addEventListener("message", (event) => {
  if (event.data?.type !== "render") return;
  document.open();
  document.write(event.data.html);
  document.close();
}, { once: true });

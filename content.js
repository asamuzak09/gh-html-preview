"use strict";
// GitHub の HTML ファイルの画面に「プレビュー」ボタンを足す。
// ファイルは github.com の /raw/ から取る。ページと同じオリジンへの fetch なので、
// ログイン中の Cookie がそのまま使われ、非公開のリポジトリでもトークンは要らない。
// 取ったものは拡張機能の中だけで扱い、外部のサーバーへは送らない。
(() => {
  if (window.__ghHtmlPreviewNoToken) return;
  window.__ghHtmlPreviewNoToken = true;

  const BUTTON_ID = "gh-html-preview-no-token-button";
  const LABEL = "プレビュー";

  const MIME_BY_EXT = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", svg: "image/svg+xml", ico: "image/x-icon", avif: "image/avif",
    bmp: "image/bmp", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf",
    otf: "font/otf", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg",
    wav: "audio/wav", json: "application/json", pdf: "application/pdf",
  };

  function isHtmlBlobPage() {
    return /^\/[^/]+\/[^/]+\/blob\/.+\.html?$/i.test(location.pathname);
  }

  function rawFileUrl() {
    const rawLink = document.querySelector('a[data-testid="raw-button"]');
    if (rawLink?.href) return rawLink.href;
    const [, owner, repo, , ...rest] = location.pathname.split("/");
    return `${location.origin}/${owner}/${repo}/raw/${rest.join("/")}`;
  }

  // 「#」「data:」「https:」「//」と、リポジトリの外を指す「/」始まりは書き換えない。
  function isRelative(url) {
    const value = (url || "").trim();
    return value !== "" && !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(value);
  }

  function mimeFor(url, fallback) {
    const ext = new URL(url).pathname.split(".").pop().toLowerCase();
    return MIME_BY_EXT[ext] || fallback || "application/octet-stream";
  }

  function createFetcher() {
    const cache = new Map();
    const failures = [];
    const get = (url, kind, quiet = false) => {
      const key = `${kind} ${url}`;
      if (!cache.has(key)) {
        cache.set(key, (async () => {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          if (kind === "text") return response.text();
          const blob = await response.blob();
          // raw.githubusercontent.com は多くの形式を text/plain で返すので、拡張子で決め直す。
          const typed = new Blob([blob], { type: mimeFor(url, blob.type) });
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(typed);
          });
        })().catch((error) => {
          if (!quiet) failures.push(`${decodeURI(url)}（${error.message}）`);
          return null;
        }));
      }
      return cache.get(key);
    };
    return {
      text: (url) => get(url, "text"),
      dataUrl: (url) => get(url, "data"),
      // 推測で拾ったパスは、ファイルが無くても失敗として数えない。
      dataUrlIfExists: (url) => get(url, "data", true),
      failures,
    };
  }

  const ASSET_PATH_IN_TEXT =
    /(?<=["'(=\s])([\w\-.~%/]+?\.(?:png|jpe?g|gif|webp|svg|avif|ico|bmp|woff2?|ttf|otf|mp4|webm|mp3|wav))(?=["')\s?#])/gi;

  // スクリプトが文字列で組み立てる画像（'<img src="a.png">' を innerHTML に入れるなど）は、
  // HTML を読んだ時点では要素として見つからない。ファイル全体から画像などのパスらしい文字列を拾って先に取り、
  // 表示した後に現れた要素の相対パスを差し替えるスクリプトを先頭に入れる。
  async function buildRuntimeAssetPatch(source, rawUrl, fetcher) {
    const urls = new Set();
    for (const [, path] of source.matchAll(ASSET_PATH_IN_TEXT)) {
      if (isRelative(path)) urls.add(new URL(path, rawUrl).href);
    }
    const entries = await Promise.all([...urls].map(async (url) => [url, await fetcher.dataUrlIfExists(url)]));
    const assets = Object.fromEntries(entries.filter(([, dataUrl]) => dataUrl));
    if (!Object.keys(assets).length) return null;
    const payload = JSON.stringify({ base: rawUrl, assets }).replace(/</g, "\\u003c");
    return `(() => {
  const { base, assets } = ${payload};
  const ATTRIBUTES = ["src", "href", "poster"];
  const fix = (element, attribute) => {
    const value = element.getAttribute(attribute);
    if (!value || /^([a-z][a-z0-9+.-]*:|#|\\/)/i.test(value)) return;
    const dataUrl = assets[new URL(value, base).href];
    if (dataUrl) element.setAttribute(attribute, dataUrl);
  };
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    for (const element of [node, ...node.querySelectorAll("[src],[href],[poster]")]) {
      for (const attribute of ATTRIBUTES) if (element.hasAttribute(attribute)) fix(element, attribute);
    }
  };
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") fix(mutation.target, mutation.attributeName);
      else mutation.addedNodes.forEach(scan);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ATTRIBUTES });
})();`;
  }

  async function replaceAsync(text, pattern, replacer) {
    const parts = [];
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      parts.push(text.slice(last, match.index), replacer(...match));
      last = match.index + match[0].length;
    }
    parts.push(text.slice(last));
    return (await Promise.all(parts)).join("");
  }

  function inlineCssUrls(css, baseUrl, fetcher) {
    return replaceAsync(css, /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, async (whole, quote, url) => {
      if (!isRelative(url)) return whole;
      const dataUrl = await fetcher.dataUrl(new URL(url, baseUrl).href);
      return dataUrl ? `url("${dataUrl}")` : whole;
    });
  }

  async function inlineSrcset(srcset, baseUrl, fetcher) {
    const candidates = await Promise.all(srcset.split(",").map(async (candidate) => {
      const [url, ...descriptor] = candidate.trim().split(/\s+/);
      if (!isRelative(url)) return candidate.trim();
      const dataUrl = await fetcher.dataUrl(new URL(url, baseUrl).href);
      return [dataUrl || url, ...descriptor].join(" ");
    }));
    return candidates.join(", ");
  }

  // 同じリポジトリの相対パスの CSS・JS・画像・フォントを、1 つの HTML に埋め込む。
  // 表示先は拡張機能の中のページなので、相対パスのままでは GitHub から読めないため。
  async function buildPreviewHtml(source, rawUrl, pageUrl, fetcher) {
    const doc = new DOMParser().parseFromString(source, "text/html");
    const jobs = [];

    for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
      const href = link.getAttribute("href");
      if (!isRelative(href)) continue;
      const cssUrl = new URL(href, rawUrl).href;
      jobs.push(fetcher.text(cssUrl).then(async (css) => {
        if (css == null) return;
        const style = doc.createElement("style");
        if (link.media) style.media = link.media;
        style.textContent = await inlineCssUrls(css, cssUrl, fetcher);
        link.replaceWith(style);
      }));
    }

    for (const script of doc.querySelectorAll("script[src]")) {
      const src = script.getAttribute("src");
      if (!isRelative(src)) continue;
      jobs.push(fetcher.text(new URL(src, rawUrl).href).then((code) => {
        if (code == null) return;
        script.removeAttribute("src");
        script.textContent = code.replace(/<\/script/gi, "<\\/script");
      }));
    }

    const srcTargets = [
      ["img[src], source[src], video[src], audio[src], track[src], embed[src], input[type=image][src]", "src"],
      ["video[poster]", "poster"],
      ['link[rel~="icon"][href], link[rel="apple-touch-icon"][href]', "href"],
      ["image[href], use[href]", "href"],
    ];
    for (const [selector, attribute] of srcTargets) {
      for (const element of doc.querySelectorAll(selector)) {
        const value = element.getAttribute(attribute);
        if (!isRelative(value)) continue;
        jobs.push(fetcher.dataUrl(new URL(value, rawUrl).href).then((dataUrl) => {
          if (dataUrl) element.setAttribute(attribute, dataUrl);
        }));
      }
    }

    for (const element of doc.querySelectorAll("img[srcset], source[srcset]")) {
      jobs.push(inlineSrcset(element.getAttribute("srcset"), rawUrl, fetcher)
        .then((srcset) => element.setAttribute("srcset", srcset)));
    }

    for (const style of doc.querySelectorAll("style")) {
      jobs.push(inlineCssUrls(style.textContent, rawUrl, fetcher)
        .then((css) => { style.textContent = css; }));
    }
    for (const element of doc.querySelectorAll("[style]")) {
      jobs.push(inlineCssUrls(element.getAttribute("style"), rawUrl, fetcher)
        .then((css) => element.setAttribute("style", css)));
    }

    // 同じリポジトリのほかのファイルへのリンクは、GitHub のファイルの画面を新しいタブで開く。
    for (const anchor of doc.querySelectorAll("a[href]")) {
      const href = anchor.getAttribute("href");
      if (!isRelative(href)) continue;
      anchor.setAttribute("href", new URL(href, pageUrl).href);
      anchor.setAttribute("target", "_blank");
    }

    const [runtimePatch] = await Promise.all([buildRuntimeAssetPatch(source, rawUrl, fetcher), ...jobs]);
    if (runtimePatch) {
      const script = doc.createElement("script");
      script.textContent = runtimePatch;
      doc.head.prepend(script);
    }
    const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : "";
    return { html: doctype + doc.documentElement.outerHTML, title: doc.title };
  }

  // target は { rawUrl, pageUrl } を返す関数。pageUrl は GitHub のファイルの画面（blob）の URL。
  async function buildPreview(target) {
    const { rawUrl, pageUrl } = await target();
    const fetcher = createFetcher();
    const source = await fetcher.text(rawUrl);
    if (source == null) throw new Error(`ファイルを取れませんでした: ${fetcher.failures.join(", ")}`);
    const { html, title } = await buildPreviewHtml(source, rawUrl, pageUrl, fetcher);
    const fileName = decodeURIComponent(new URL(pageUrl).pathname.split("/").pop());
    return { html, title: title || fileName, sourceUrl: pageUrl, failures: fetcher.failures };
  }

  async function openInNewTab(built) {
    const response = await chrome.runtime.sendMessage({ type: "open-preview", ...built });
    if (!response?.ok) throw new Error(response?.error || "プレビューのタブを開けませんでした");
  }

  async function withBusyButton(button, label, task) {
    if (button) {
      button.disabled = true;
      button.textContent = "読み込み中…";
    }
    try {
      await task();
    } catch (error) {
      alert(`プレビューできませんでした。\n${error.message}`);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = label;
      }
    }
  }

  const preview = (target, button) =>
    withBusyButton(button, LABEL, async () => openInNewTab(await buildPreview(target)));

  const currentBlobTarget = async () => ({ rawUrl: rawFileUrl(), pageUrl: location.href });

  function ensureBlobPageButton() {
    const existing = document.getElementById(BUTTON_ID);
    if (!isHtmlBlobPage()) {
      existing?.remove();
      return;
    }
    const rawLink = document.querySelector('a[data-testid="raw-button"]');
    if (!rawLink || existing) return;
    const button = document.createElement("button");
    button.id = BUTTON_ID;
    button.type = "button";
    button.textContent = LABEL;
    button.title = "この HTML を新しいタブで表示（トークンなし）";
    button.className = rawLink.className;
    button.style.marginRight = "8px";
    button.addEventListener("click", () => preview(currentBlobTarget, button));
    (rawLink.closest('[data-component="ButtonGroup"]') || rawLink).before(button);
  }

  // --- PR の変更の画面（/pull/N/changes と /pull/N/files） ---
  // .html のファイルは、差分のコードの部分を隠して、その場所にプレビューを出す（初めはプレビュー）。

  const PR_CONTROLS_CLASS = "gh-html-preview-no-token-pr-controls";
  const PREVIEW_WRAP_CLASS = "gh-html-preview-no-token-inline";
  const PREVIEWING_CLASS = "gh-html-preview-no-token-previewing";
  const MAX_HEIGHT_RATIO = 0.85;

  // 画面を移ったり、GitHub が差分を描き直したりしても、ファイルごとの表示の切り替えと取ったものを保つ。
  const showCodeByPath = new Map();
  const builtByRawUrl = new Map();
  const headOidByPage = new Map();

  function injectInlineStyle() {
    if (document.getElementById(`${PREVIEW_WRAP_CLASS}-style`)) return;
    const style = document.createElement("style");
    style.id = `${PREVIEW_WRAP_CLASS}-style`;
    style.textContent = `
      .${PREVIEWING_CLASS} > :not([data-ghp-header]):not(.${PREVIEW_WRAP_CLASS}) { display: none !important; }
      .${PREVIEW_WRAP_CLASS} { border: 1px solid var(--borderColor-default, #d0d7de); border-top: 0;
        border-radius: 0 0 6px 6px; overflow: hidden; background: #fff; }
      .${PREVIEW_WRAP_CLASS} iframe { display: block; width: 100%; height: 480px; border: 0; background: #fff; }
      .${PREVIEW_WRAP_CLASS} [data-ghp-status] { padding: 16px; color: var(--fgColor-muted, #57606a); font-size: 13px; }
    `;
    document.head.append(style);
  }

  function pullRequestPath() {
    const match = location.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/(changes|files)\b/);
    return match ? { owner: match[1], repo: match[2] } : null;
  }

  function encodePath(path) {
    return path.split("/").map(encodeURIComponent).join("/");
  }

  // 変更の画面には各ファイルを開くリンクが無いので、PR の最新コミットのファイルを指す。
  // ページを取り直して読むのは、画面を移ったり push されたりして、
  // 最初に読み込んだときの値が古くなっていることがあるため。ページの URL ごとに 1 回だけ取る。
  function pullRequestHeadOid() {
    const pageKey = location.pathname;
    if (!headOidByPage.has(pageKey)) {
      headOidByPage.set(pageKey, (async () => {
        const pick = (text) => text.match(/"headOid":"([0-9a-f]{40})"/)?.[1];
        const response = await fetch(location.href, { headers: { Accept: "text/html" } });
        const oid = (response.ok ? pick(await response.text()) : null) || pick(Array.from(
          document.querySelectorAll('script[data-target="react-app.embeddedData"]'), (s) => s.textContent).join("\n"));
        if (!oid) throw new Error("PR の最新のコミットが分かりませんでした。ページを読み直してください。");
        return oid;
      })().catch((error) => {
        headOidByPage.delete(pageKey);
        throw error;
      }));
    }
    return headOidByPage.get(pageKey);
  }

  function diffHeaderFilePath(header) {
    const classic = header.getAttribute("data-path");
    if (classic) return classic;
    const code = header.querySelector("h3 a code, h3 code, [class*='file-name'] code");
    // GitHub はパスの前後に向きを固定する見えない文字（U+200E）を入れている。
    return code ? code.textContent.replace(/[\u200e\u200f]/g, "").trim() : null;
  }

  // 見出しとコードの部分をまとめて持つ要素と、その中で見出しを含む子を探す。
  function diffParts(header) {
    const container = header.closest('[role="region"]') || header.closest(".file");
    if (!container) return null;
    const headerChild = [...container.children].find((child) => child.contains(header));
    return headerChild ? { container, headerChild } : null;
  }

  function pullRequestTarget(pr, path, header) {
    // 古い作りの画面（/files）は、各ファイルの見出しに「View file」のリンクがあるので、それを使う。
    const viewFile = [...header.querySelectorAll('a[href*="/blob/"]')].find((link) => {
      try {
        return decodeURIComponent(new URL(link.href).pathname).endsWith(`/${path}`);
      } catch {
        return false;
      }
    });
    if (viewFile) {
      const pageUrl = new URL(viewFile.href);
      pageUrl.hash = "";
      return async () => ({ rawUrl: pageUrl.href.replace("/blob/", "/raw/"), pageUrl: pageUrl.href });
    }
    return async () => {
      const oid = await pullRequestHeadOid();
      const base = `${location.origin}/${pr.owner}/${pr.repo}`;
      return { rawUrl: `${base}/raw/${oid}/${encodePath(path)}`, pageUrl: `${base}/blob/${oid}/${encodePath(path)}` };
    };
  }

  function buildOnce(target) {
    return (async () => {
      const resolved = await target();
      if (!builtByRawUrl.has(resolved.rawUrl)) {
        builtByRawUrl.set(resolved.rawUrl, buildPreview(async () => resolved).catch((error) => {
          builtByRawUrl.delete(resolved.rawUrl);
          throw error;
        }));
      }
      return builtByRawUrl.get(resolved.rawUrl);
    })();
  }

  function renderInline(wrap, target) {
    const status = document.createElement("div");
    status.dataset.ghpStatus = "";
    status.textContent = "プレビューを読み込み中…";
    const iframe = document.createElement("iframe");
    iframe.title = "HTML のプレビュー";
    iframe.hidden = true;
    wrap.replaceChildren(status, iframe);
    const sandboxReady = new Promise((resolve) => iframe.addEventListener("load", resolve, { once: true }));
    iframe.src = chrome.runtime.getURL("sandbox.html");
    Promise.all([buildOnce(target), sandboxReady]).then(([built]) => {
      iframe.contentWindow.postMessage({ type: "render", html: built.html }, "*");
      iframe.hidden = false;
      if (built.failures.length) {
        status.textContent = `読めなかったファイル ${built.failures.length} 件: ${built.failures.join(", ")}`;
      } else {
        status.remove();
      }
    }).catch((error) => {
      status.textContent = `プレビューできませんでした。${error.message}`;
      iframe.remove();
    });
  }

  // sandbox の中の HTML が知らせる高さに合わせる。中身が 100vh を使うと高さが伸び続けるので、画面の高さで抑える。
  window.addEventListener("message", (event) => {
    if (event.data?.type !== "gh-html-preview:height") return;
    for (const iframe of document.querySelectorAll(`.${PREVIEW_WRAP_CLASS} iframe`)) {
      if (iframe.contentWindow !== event.source) continue;
      const height = Math.min(Math.max(Number(event.data.height) || 0, 120), window.innerHeight * MAX_HEIGHT_RATIO);
      iframe.style.height = `${Math.ceil(height)}px`;
    }
  });

  function makeHeaderButton(className, label, title) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.title = title;
    return button;
  }

  function ensurePullRequestPreviews() {
    const pr = pullRequestPath();
    if (!pr) return;
    injectInlineStyle();
    const headers = document.querySelectorAll("[class*='diff-file-header'], .file-header[data-path]");
    for (const header of headers) {
      const path = diffHeaderFilePath(header);
      if (!path || !/\.html?$/i.test(path)) continue;
      const parts = diffParts(header);
      if (!parts) continue;
      const { container, headerChild } = parts;
      const target = pullRequestTarget(pr, path, header);
      const showCode = showCodeByPath.get(path) === true;
      headerChild.dataset.ghpHeader = "";

      // 折りたたんだときは、GitHub がコードの部分を外す。そのときはプレビューも出さない。
      const collapsed = ![...container.children].some(
        (child) => child !== headerChild && !child.classList.contains(PREVIEW_WRAP_CLASS));
      container.classList.toggle(PREVIEWING_CLASS, !showCode && !collapsed);

      let wrap = [...container.children].find((child) => child.classList.contains(PREVIEW_WRAP_CLASS));
      if (!showCode && !collapsed && !wrap) {
        wrap = document.createElement("div");
        wrap.className = PREVIEW_WRAP_CLASS;
        headerChild.after(wrap);
        renderInline(wrap, target);
      }
      if (wrap) wrap.hidden = showCode || collapsed;

      let controls = header.querySelector(`.${PR_CONTROLS_CLASS}`);
      if (!controls) {
        const viewed = header.querySelector('[data-telemetry-action$="toggle_viewed"], .js-reviewed-toggle');
        const buttonClass = viewed?.className || "btn btn-sm";
        controls = document.createElement("span");
        controls.className = PR_CONTROLS_CLASS;
        controls.style.cssText = "display:inline-flex;gap:8px;margin-right:8px;";
        const toggle = makeHeaderButton(buttonClass, "", "差分のコードとプレビューを切り替える");
        toggle.dataset.ghpToggle = "";
        toggle.addEventListener("click", () => {
          showCodeByPath.set(path, showCodeByPath.get(path) !== true);
          ensurePullRequestPreviews();
        });
        const newTab = makeHeaderButton(buttonClass, "別タブ", "この HTML を新しいタブで表示");
        newTab.addEventListener("click", () =>
          withBusyButton(newTab, "別タブ", async () => openInNewTab(await buildOnce(target))));
        controls.append(toggle, newTab);
        if (viewed) viewed.before(controls);
        else header.append(controls);
      }
      const toggle = controls.querySelector("[data-ghp-toggle]");
      const label = showCode ? LABEL : "コード";
      if (toggle.textContent !== label) toggle.textContent = label;
    }
  }

  function ensureButtons() {
    ensureBlobPageButton();
    ensurePullRequestPreviews();
  }

  // GitHub は画面を作り直しながらページを移るので、DOM の変化のたびにボタンを確かめる。
  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      ensureButtons();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
  ensureButtons();

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "preview-current-page") return;
    if (isHtmlBlobPage()) preview(currentBlobTarget, document.getElementById(BUTTON_ID));
    else alert("GitHub の .html ファイルの画面か、PR の変更の画面の「プレビュー」を使ってください。");
  });
})();

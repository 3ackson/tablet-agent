function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Lightweight safe markdown renderer for typographic cards
function renderMarkdown(md) {
  const raw = String(md || "");
  const codeBlocks = [];
  let text = raw.replace(/```(?:\w+)?\n([\s\S]*?)```/g, (_, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = text.split(/\r?\n/);
  const out = [];
  let inList = false;

  const inline = (s) =>
    escapeHtml(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/_([^_]+)_/g, "<em>$1</em>");

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      continue;
    }

    if (trimmed.startsWith("@@CODEBLOCK_")) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      const idx = Number(trimmed.replace(/[^0-9]/g, ""));
      out.push(codeBlocks[idx] || "");
      continue;
    }

    if (/^#{1,3}\s+/.test(trimmed)) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      const level = trimmed.match(/^(#+)/)[1].length;
      out.push(`<h${level}>${inline(trimmed.replace(/^#+\s+/, ""))}</h${level}>`);
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
      continue;
    }

    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    out.push(`<p>${inline(trimmed)}</p>`);
  }

  if (inList) out.push("</ul>");
  return out.join("");
}

function sanitizeSvg(svgMarkup) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(svgMarkup || ""), "image/svg+xml");
  const svg = doc.querySelector("svg");
  if (!svg) return null;
  for (const bad of svg.querySelectorAll("script, foreignObject, iframe, object, embed")) {
    bad.remove();
  }
  for (const el of svg.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      if (attr.name.toLowerCase().startsWith("on")) {
        el.removeAttribute(attr.name);
      }
    }
  }
  return svg;
}

function buildWidgetSrcdoc(rawHtml, cardId) {
  const bridgeScript = `<script>
window.T1 = {
  cardId: ${JSON.stringify(cardId)},
  notify(message) {
    window.parent.postMessage({ __t1Widget: true, cardId: ${JSON.stringify(cardId)}, type: "notify", payload: String(message || "") }, "*");
  },
  ask(prompt) {
    window.parent.postMessage({ __t1Widget: true, cardId: ${JSON.stringify(cardId)}, type: "ask", payload: String(prompt || "") }, "*");
  }
};
<\/script>`;

  const baseStyle = `<style>
:root { --bg:#fbfaf6; --paper:#f5f3ec; --ink:#1a1a18; --muted:#706d65; --border:#d8d4ca; --signal:#ff5a1f; --mono:ui-monospace,Menlo,monospace; --sans:-apple-system,BlinkMacSystemFont,"Inter",sans-serif; }
html, body { margin: 0; background: #fbfaf6; color: #1a1a18; font-family: var(--sans); }
</style>`;

  const html = String(rawHtml || "").trim();
  if (/<html[\s>]/i.test(html) || /<!doctype/i.test(html)) {
    if (/<head[\s>]/i.test(html)) {
      return html.replace(/<head([^>]*)>/i, `<head$1>${bridgeScript}`);
    }
    return `${bridgeScript}${html}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${baseStyle}${bridgeScript}</head><body>${html}</body></html>`;
}

export class ScreenCardManager {
  constructor(stageEl, { onChange, onWidgetEvent } = {}) {
    this.stage = stageEl;
    this.onChange = onChange || (() => {});
    this.onWidgetEvent = onWidgetEvent || (() => {});
    this.items = []; // { id, type, title, el }
    this.zCounter = 21;
    this.cascadeIndex = 0;
    this.idCounter = 0;

    window.addEventListener("message", (event) => {
      const data = event.data;
      if (!data || !data.__t1Widget) return;
      this.onWidgetEvent({
        cardId: data.cardId,
        type: data.type,
        payload: data.payload,
      });
    });
  }

  getSummary() {
    return this.items.map(({ id, type, title }) => ({ id, type, title }));
  }

  getLayoutSnapshot(containerEl) {
    const cRect = containerEl.getBoundingClientRect();
    return this.items.map(({ id, type, title, el }) => {
      const r = el.getBoundingClientRect();
      return {
        id,
        type,
        title,
        left: r.left - cRect.left,
        top: r.top - cRect.top,
        width: r.width,
        height: r.height,
      };
    });
  }

  clearAll() {
    this.items = [];
    this.stage.replaceChildren();
    this.cascadeIndex = 0;
    this.onChange();
  }

  computePosition(zone = "center", prefW = 390) {
    const rect = this.stage.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 520;
    const offset = (this.cascadeIndex % 5) * 22;
    this.cascadeIndex++;

    let left = 24 + offset;
    if (zone === "right") left = Math.max(16, w - prefW - 20 - offset);
    else if (zone === "center") left = Math.max(16, (w - prefW) / 2 + (offset - 32));

    const top = Math.min(Math.max(12, h - 220), 16 + offset);
    return { left, top };
  }

  createShell({ type, title, styleClass = "", zone = "center", externalUrl = null, prefW = 390 }) {
    const id = `c${++this.idCounter}`;
    const card = document.createElement("article");
    card.className = `screen-card ${styleClass}`.trim();
    card.dataset.cardId = id;
    card.style.zIndex = String(++this.zCounter);

    const pos = this.computePosition(zone, prefW);
    card.style.left = `${pos.left}px`;
    card.style.top = `${pos.top}px`;

    const header = document.createElement("div");
    header.className = "card-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "card-title-wrap";
    const dot = document.createElement("span");
    dot.className = "card-dot";
    const titleEl = document.createElement("span");
    titleEl.className = "card-title";
    titleEl.textContent = String(title || type).toUpperCase();
    titleWrap.append(dot, titleEl);

    const actions = document.createElement("div");
    actions.className = "card-actions";

    if (externalUrl) {
      const link = document.createElement("a");
      link.className = "card-link-btn";
      link.href = externalUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "OPEN ↗";
      actions.append(link);
    }

    const closeBtn = document.createElement("button");
    closeBtn.className = "card-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close card");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.removeCard(id, card);
    });
    actions.append(closeBtn);

    header.append(titleWrap, actions);
    card.append(header);

    this.makeDraggable(card, header);
    card.addEventListener("pointerdown", () => {
      card.style.zIndex = String(++this.zCounter);
    });

    const record = { id, type, title: String(title || type), el: card };
    this.items.push(record);
    this.stage.append(card);
    this.onChange();
    return record;
  }

  removeCard(id, el) {
    this.items = this.items.filter((it) => it.id !== id);
    if (el) el.remove();
    this.onChange();
  }

  removeCardById(id) {
    const found = this.items.find((it) => it.id === id);
    if (!found) return false;
    this.removeCard(found.id, found.el);
    return true;
  }

  updateCard({ id, title, content, html, svg, caption }) {
    const found = this.items.find((it) => it.id === id);
    if (!found) return false;

    if (title) {
      found.title = String(title);
      const titleEl = found.el.querySelector(".card-title");
      if (titleEl) titleEl.textContent = found.title.toUpperCase();
    }

    if (typeof html === "string" && found.type === "widget") {
      const iframe = found.el.querySelector("iframe.card-widget-frame");
      if (iframe) iframe.srcdoc = buildWidgetSrcdoc(html, found.id);
    }

    if (typeof content === "string") {
      const body = found.el.querySelector(".card-body");
      if (body) body.innerHTML = renderMarkdown(content);
    }

    if (typeof svg === "string") {
      const wrap = found.el.querySelector(".card-svg-wrap");
      if (wrap) {
        wrap.replaceChildren();
        const parsed = sanitizeSvg(svg);
        if (parsed) wrap.append(parsed);
        else wrap.textContent = "Could not render SVG diagram.";
      }
    }

    if (typeof caption === "string") {
      let cap = found.el.querySelector(".card-caption");
      if (!cap && caption) {
        cap = document.createElement("div");
        cap.className = "card-caption";
        found.el.append(cap);
      }
      if (cap) cap.textContent = caption;
    }

    found.el.style.zIndex = String(++this.zCounter);
    return true;
  }

  makeDraggable(card, handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, a")) return;
      dragging = true;
      card.classList.add("is-dragging");
      card.style.zIndex = String(++this.zCounter);
      startX = e.clientX;
      startY = e.clientY;
      origLeft = parseFloat(card.style.left) || 0;
      origTop = parseFloat(card.style.top) || 0;
      handle.setPointerCapture(e.pointerId);
    });

    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const stageRect = this.stage.getBoundingClientRect();
      const nx = Math.max(0, Math.min(stageRect.width - 80, origLeft + (e.clientX - startX)));
      const ny = Math.max(0, Math.min(stageRect.height - 44, origTop + (e.clientY - startY)));
      card.style.left = `${nx}px`;
      card.style.top = `${ny}px`;
    });

    const stop = () => {
      if (!dragging) return;
      dragging = false;
      card.classList.remove("is-dragging");
    };
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  addWidgetCard({ title, html, width = 400, height = 280, zone = "center" }) {
    const w = Math.max(260, Math.min(640, Number(width) || 400));
    const h = Math.max(160, Math.min(480, Number(height) || 280));
    const rec = this.createShell({
      type: "widget",
      title: title || "TOOL",
      styleClass: "card-widget",
      zone,
      prefW: w,
    });
    rec.el.style.width = `min(${w}px, calc(100% - 16px))`;

    const iframe = document.createElement("iframe");
    iframe.className = "card-widget-frame";
    iframe.style.height = `${h}px`;
    iframe.sandbox = "allow-scripts allow-forms";
    iframe.srcdoc = buildWidgetSrcdoc(html, rec.id);
    rec.el.append(iframe);
    return rec;
  }

  addWriteCard({ title, content, style = "note", zone = "left" }) {
    const styleClass = style === "poster" ? "card-poster" : style === "code" ? "card-code" : "";
    const rec = this.createShell({ type: "note", title, styleClass, zone });
    const body = document.createElement("div");
    body.className = "card-body";
    body.innerHTML = renderMarkdown(content);
    rec.el.append(body);
    return rec;
  }

  addSvgCard({ title, svg, caption = "" }) {
    const rec = this.createShell({ type: "diagram", title, styleClass: "card-svg", zone: "center" });
    const wrap = document.createElement("div");
    wrap.className = "card-svg-wrap";
    const parsed = sanitizeSvg(svg);
    if (parsed) {
      wrap.append(parsed);
    } else {
      wrap.textContent = "Could not render SVG diagram.";
    }
    rec.el.append(wrap);
    if (caption) {
      const cap = document.createElement("div");
      cap.className = "card-caption";
      cap.textContent = caption;
      rec.el.append(cap);
    }
    return rec;
  }

  addImageCard({ title, src, caption = "" }) {
    const rec = this.createShell({ type: "image", title, styleClass: "card-image", zone: "center" });
    const wrap = document.createElement("div");
    wrap.className = "card-img-wrap";
    const img = document.createElement("img");
    img.src = src;
    img.alt = title || "Generated image";
    wrap.append(img);
    rec.el.append(wrap);
    if (caption) {
      const cap = document.createElement("div");
      cap.className = "card-caption";
      cap.textContent = caption;
      rec.el.append(cap);
    }
    return rec;
  }

  addWebpageCard({ title, url, summary = "" }) {
    const safeUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const rec = this.createShell({
      type: "webpage",
      title,
      styleClass: "card-web",
      zone: "center",
      externalUrl: safeUrl,
      prefW: 500,
    });
    const wrap = document.createElement("div");
    wrap.className = "card-web-wrap";

    if (summary) {
      const sum = document.createElement("div");
      sum.className = "card-web-summary";
      sum.textContent = summary;
      wrap.append(sum);
    }

    const iframe = document.createElement("iframe");
    iframe.className = "card-web-frame";
    iframe.src = safeUrl;
    iframe.sandbox = "allow-scripts allow-same-origin allow-forms allow-popups";
    iframe.referrerPolicy = "no-referrer";
    wrap.append(iframe);

    rec.el.append(wrap);
    return rec;
  }
}

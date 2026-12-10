import { FloatingFaceAgent } from "./face-agent.mjs";
import { InkCanvas } from "./canvas-ink.mjs";
import { ScreenCardManager } from "./screen-cards.mjs";
import { VoiceIO } from "./voice-io.mjs";
import { GeminiLiveClient, discoverLiveModels, discoverAgentModels } from "./gemini-live.mjs";

const SETTINGS_KEY = "t1-tablet-settings";
const HISTORY_KEY = "t1-tablet-history";
const WIDGETS_KEY = "t1-tablet-widgets";

// DOM references
const chassisEl = document.getElementById("tablet-chassis");
const screenEl = document.getElementById("tablet-screen");
const hardwareLedEl = document.getElementById("hardware-led");
const osStateEl = document.getElementById("os-state");
const osModeEl = document.getElementById("os-mode");

const btnOrientation = document.getElementById("btn-orientation");
const btnFullscreen = document.getElementById("btn-fullscreen");
const btnSettings = document.getElementById("btn-settings");
const btnSettingsMobile = document.getElementById("btn-settings-mobile");
const btnClearAll = document.getElementById("btn-clear-all");
const widgetDrawerEl = document.getElementById("widget-drawer");
const btnWidgets = document.getElementById("btn-widgets");
const widgetMenuEl = document.getElementById("widget-menu");

const inkCanvasEl = document.getElementById("ink-canvas");
const stageCardsEl = document.getElementById("stage-cards");
const faceEntityEl = document.getElementById("agent-face-entity");
const faceGlyphEl = document.getElementById("face-glyph");
const faceThoughtsEl = document.getElementById("face-thoughts");

const captionBarEl = document.getElementById("caption-bar");
const captionTextEl = document.getElementById("caption-text");
const dropOverlayEl = document.getElementById("drop-overlay");

const voiceTranscriptEl = document.getElementById("voice-transcript");
const voiceTranscriptTextEl = document.getElementById("voice-transcript-text");

const btnUndoInk = document.getElementById("btn-undo-ink");
const btnMic = document.getElementById("btn-mic");
const commForm = document.getElementById("comm-form");
const commInput = document.getElementById("comm-input");

const settingsModal = document.getElementById("settings-modal");
const btnSettingsClose = document.getElementById("btn-settings-close");
const inputApiKey = document.getElementById("input-api-key");
const selectAgentModel = document.getElementById("select-agent-model");
const selectLiveModel = document.getElementById("select-live-model");
const selectVoice = document.getElementById("select-voice");
const checkAutoVoice = document.getElementById("check-auto-voice");
const checkAutoSee = document.getElementById("check-auto-see");
const serverKeyHint = document.getElementById("server-key-hint");
const btnSaveSettings = document.getElementById("btn-save-settings");
const btnClearHistory = document.getElementById("btn-clear-history");

// State
let hasServerKey = false;
let bridgeConnected = false;
let busy = false;
let captionTimer = null;
let lastReplyFeeling = "warm";
let lastLiveFrameAt = 0;
let settings = loadSettings();
let conversation = loadHistory();
let savedWidgets = loadSavedWidgets();
const activeWidgetArchiveIds = new Map(); // cardId -> savedWidget.id

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    const savedModel = raw.liveModel === "gemini-2.0-flash-exp" ? "auto" : raw.liveModel || "auto";
    return {
      apiKey: raw.apiKey || "",
      agentModel: raw.agentModel || "gemini-4-neon",
      liveModel: savedModel,
      voiceName: raw.voiceName || "Aoede",
      voiceOut: raw.voiceOut !== false,
      autoSee: raw.autoSee !== false,
    };
  } catch {
    return {
      apiKey: "",
      agentModel: "gemini-4-neon",
      liveModel: "auto",
      voiceName: "Aoede",
      voiceOut: true,
      autoSee: true,
    };
  }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function loadHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(arr) ? arr.slice(-20) : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(conversation.slice(-20)));
}

function loadSavedWidgets() {
  try {
    const arr = JSON.parse(localStorage.getItem(WIDGETS_KEY) || "[]");
    return Array.isArray(arr) ? arr.slice(0, 30) : [];
  } catch {
    return [];
  }
}

function persistSavedWidgets() {
  localStorage.setItem(WIDGETS_KEY, JSON.stringify(savedWidgets.slice(0, 30)));
}

function recordSavedWidget({ title, html, width, height, zone }) {
  if (!html) return null;
  const cleanTitle = String(title || "TOOL").trim();
  const entry = {
    id: `w-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: cleanTitle,
    html,
    width: Number(width) || 400,
    height: Number(height) || 280,
    zone: zone || "center",
    savedAt: Date.now(),
  };
  // Put most recent first, replacing an older entry with identical title + html
  savedWidgets = [
    entry,
    ...savedWidgets.filter((w) => !(w.title.toLowerCase() === cleanTitle.toLowerCase() && w.html === html)),
  ].slice(0, 30);
  persistSavedWidgets();
  renderWidgetMenu();
  return entry.id;
}

function updateSavedWidgetByCardId(cardId, { title, html }) {
  const archiveId = activeWidgetArchiveIds.get(cardId);
  if (!archiveId) return;
  const target = savedWidgets.find((w) => w.id === archiveId);
  if (!target) return;
  if (title) target.title = String(title).trim();
  if (typeof html === "string") target.html = html;
  target.savedAt = Date.now();
  persistSavedWidgets();
  renderWidgetMenu();
}

function renderWidgetMenu() {
  if (!widgetDrawerEl || !btnWidgets || !widgetMenuEl) return;
  widgetDrawerEl.hidden = savedWidgets.length === 0;
  btnWidgets.textContent = `TOOLS (${savedWidgets.length})`;
  widgetMenuEl.replaceChildren();

  for (const w of savedWidgets) {
    const row = document.createElement("div");
    row.className = "widget-menu-item";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "widget-menu-open";
    openBtn.textContent = w.title.toUpperCase();
    openBtn.title = `Reopen ${w.title}`;
    openBtn.addEventListener("click", () => {
      const rec = cards.addWidgetCard({
        title: w.title,
        html: w.html,
        width: w.width,
        height: w.height,
        zone: w.zone,
      });
      activeWidgetArchiveIds.set(rec.id, w.id);
      syncClearVisibility();
      requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
      closeWidgetMenu();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "widget-menu-del";
    delBtn.setAttribute("aria-label", `Remove ${w.title}`);
    delBtn.textContent = "×";
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      savedWidgets = savedWidgets.filter((item) => item.id !== w.id);
      persistSavedWidgets();
      renderWidgetMenu();
      if (savedWidgets.length === 0) closeWidgetMenu();
    });

    row.append(openBtn, delBtn);
    widgetMenuEl.append(row);
  }
}

function closeWidgetMenu() {
  if (!widgetMenuEl || !btnWidgets) return;
  widgetMenuEl.hidden = true;
  btnWidgets.setAttribute("aria-expanded", "false");
}

if (btnWidgets && widgetMenuEl) {
  btnWidgets.addEventListener("click", (e) => {
    e.stopPropagation();
    const nextOpen = widgetMenuEl.hidden;
    widgetMenuEl.hidden = !nextOpen;
    btnWidgets.setAttribute("aria-expanded", String(nextOpen));
  });
  document.addEventListener("click", (e) => {
    if (!widgetDrawerEl.contains(e.target)) closeWidgetMenu();
  });
}

function syncStateIndicators(state) {
  hardwareLedEl.dataset.state = state;
  osStateEl.dataset.state = state;
  osStateEl.textContent = state === "idle" || state === "speaking" ? "" : state.toUpperCase();
}

function updateModeBadge() {
  const hasKey = hasServerKey || Boolean(settings.apiKey);
  if (live.ready) {
    osModeEl.textContent = "GEMINI LIVE";
    osModeEl.classList.add("is-live");
  } else if (hasKey) {
    osModeEl.textContent = "GEMINI READY";
    osModeEl.classList.add("is-live");
  } else if (bridgeConnected) {
    osModeEl.textContent = "LIVE AGENT";
    osModeEl.classList.add("is-live");
  } else {
    osModeEl.textContent = "DEMO";
    osModeEl.classList.remove("is-live");
  }
}

function syncClearVisibility() {
  const hasAnything = ink.hasInk() || cards.getSummary().length > 0;
  btnClearAll.hidden = !hasAnything;
  btnUndoInk.hidden = !ink.hasInk();
}

function showCaption(text, autoHideMs = 6000) {
  clearTimeout(captionTimer);
  captionTextEl.textContent = text;
  captionBarEl.hidden = !text;
  if (text && autoHideMs > 0) {
    captionTimer = setTimeout(() => {
      captionBarEl.hidden = true;
    }, autoHideMs);
  }
}

captionBarEl.addEventListener("click", () => {
  captionBarEl.hidden = true;
  voice.stopSpeaking();
});

// Initialize subsystems
const face = new FloatingFaceAgent({
  entityEl: faceEntityEl,
  glyphEl: faceGlyphEl,
  thoughtsEl: faceThoughtsEl,
  containerEl: screenEl,
  onStateChange: syncStateIndicators,
});

const cards = new ScreenCardManager(stageCardsEl, {
  onChange: () => syncClearVisibility(),
  onWidgetEvent: ({ cardId, type, payload }) => {
    if (type === "notify" && payload) {
      face.setExpression("delighted");
      face.queueThoughts([{ feeling: "delighted", text: payload.slice(0, 48) }]);
      showCaption(payload, 5000);
      if (settings.voiceOut && !live.ready) voice.speak(payload);
    } else if (type === "ask" && payload) {
      sendToAgent(`[From widget ${cardId}] ${payload}`, { includeDrawing: false });
    }
  },
});

async function callLocalTool(endpoint, payload) {
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload || {}),
  });
  return resp.json().catch(() => ({ ok: false, error: `Tool request failed (${resp.status})` }));
}

// Shared action executor (used by both Gemini Live toolCalls and HTTP /api/agent)
async function executeScreenTool(name, args = {}) {
  if (name === "clear_screen") {
    if (args.clear_cards !== false) cards.clearAll();
    if (args.clear_drawings) ink.clear();
    syncClearVisibility();
    return { ok: true };
  }
  if (name === "set_face") {
    if (args.feeling) {
      lastReplyFeeling = args.feeling;
      face.setExpression(args.feeling);
    }
    if (args.thought) {
      face.queueThoughts([{ feeling: args.feeling || lastReplyFeeling, text: args.thought }]);
    }
    if (args.move_to) {
      face.moveToRegion(args.move_to, face.getCardRects());
    }
    return { ok: true };
  }
  if (name === "create_widget") {
    const rec = cards.addWidgetCard(args);
    const archiveId = recordSavedWidget(args);
    if (archiveId) activeWidgetArchiveIds.set(rec.id, archiveId);
    syncClearVisibility();
    requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
    return { ok: true, id: rec.id };
  }
  if (name === "write_card") {
    const rec = cards.addWriteCard(args);
    syncClearVisibility();
    requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
    return { ok: true, id: rec.id };
  }
  if (name === "update_card") {
    const ok = cards.updateCard(args);
    if (ok) updateSavedWidgetByCardId(args.id, args);
    return ok ? { ok: true, id: args.id } : { ok: false, error: `Card ${args.id} not found` };
  }
  if (name === "remove_card") {
    const ok = cards.removeCardById(args.id);
    syncClearVisibility();
    return ok ? { ok: true, id: args.id } : { ok: false, error: `Card ${args.id} not found` };
  }
  if (name === "draw_svg") {
    const rec = cards.addSvgCard(args);
    syncClearVisibility();
    requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
    return { ok: true, id: rec.id };
  }
  if (name === "show_image") {
    const rec = cards.addImageCard(args);
    syncClearVisibility();
    requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
    return { ok: true, id: rec.id };
  }
  if (name === "generate_image") {
    const apiKey = await resolveGeminiKey();
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers["x-gemini-api-key"] = apiKey;
    try {
      const resp = await fetch("/api/image", {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: args.prompt }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.dataUrl) throw new Error(data.error || "Image generation failed");
      const rec = cards.addImageCard({ title: args.title || "IMAGE", src: data.dataUrl, caption: args.caption || "" });
      syncClearVisibility();
      requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
      return { ok: true, id: rec.id, displayed: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  if (name === "open_webpage") {
    const rec = cards.addWebpageCard(args);
    syncClearVisibility();
    requestAnimationFrame(() => face.moveToRegion("wander", face.getCardRects()));
    return { ok: true, id: rec.id };
  }
  if (name === "save_memory") {
    return callLocalTool("/api/tools/memory/save", args);
  }
  if (name === "recall_memory") {
    return callLocalTool("/api/tools/memory/recall", args);
  }
  if (name === "delete_memory") {
    return callLocalTool("/api/tools/memory/delete", args);
  }
  if (name === "run_code") {
    return callLocalTool("/api/tools/eval", args);
  }
  if (name === "fetch_web") {
    return callLocalTool("/api/tools/fetch", args);
  }
  return { ok: false, error: `Unknown tool ${name}` };
}

// Gemini Live real-time WebSocket client
const live = new GeminiLiveClient({
  onStatus: (status) => {
    updateModeBadge();
    btnMic.classList.toggle("is-recording", status === "live" || status === "connecting");
    if (status === "connecting") {
      face.setState("thinking");
      face.queueThoughts([{ feeling: "curious", text: "connecting live..." }]);
    } else if (status === "live") {
      face.clearThoughts();
      face.setState("listening");
      face.queueThoughts([{ feeling: "delighted", text: "live — talk anytime" }]);
    } else if (status === "disconnected") {
      face.setState("idle");
    }
  },
  onSpeakingChange: (isSpeaking) => {
    if (isSpeaking) {
      face.setState("speaking", lastReplyFeeling);
    } else if (live.ready) {
      face.setState("listening");
    } else {
      face.setState("idle", lastReplyFeeling);
    }
  },
  onToolCall: executeScreenTool,
  onError: (msg) => showCaption(msg, 5000),
});

async function resolveGeminiKey() {
  if (settings.apiKey) return settings.apiKey;
  if (!hasServerKey) return "";
  try {
    const resp = await fetch("/api/live-token");
    if (resp.ok) {
      const data = await resp.json();
      return data.apiKey || "";
    }
  } catch {}
  return "";
}

async function toggleLiveOrMic() {
  const apiKey = await resolveGeminiKey();
  if (apiKey) {
    if (live.connected) {
      live.disconnect();
    } else {
      try {
        await live.connect({
          apiKey,
          model: settings.liveModel,
          voiceName: settings.voiceName,
        });
      } catch (err) {
        if (settings.liveModel !== "auto") {
          try {
            settings.liveModel = "auto";
            saveSettings();
            await live.connect({ apiKey, model: "auto", voiceName: settings.voiceName });
            return;
          } catch (retryErr) {
            showCaption(`Live error: ${retryErr.message}`, 7000);
            return;
          }
        }
        showCaption(`Live error: ${err.message}`, 7000);
      }
    }
    return;
  }

  // Fallback to Web Speech API (Antigravity bridge / Demo mode)
  voice.toggleListening();
}

// Auto-observation for seamless handwriting/drawing
let observeTimer = null;
let lastObservedVersion = 0;

function cancelObserveTimer() {
  if (observeTimer) {
    clearTimeout(observeTimer);
    observeTimer = null;
  }
}

function scheduleObserveInk() {
  cancelObserveTimer();
  if (!settings.autoSee || !ink.hasInk()) return;
  if (ink.strokeVersion === lastObservedVersion) return;

  const delay = live.ready ? 850 : 1350;
  observeTimer = setTimeout(() => {
    observeTimer = null;
    if (!settings.autoSee || !ink.hasInk()) return;
    if (ink.strokeVersion === lastObservedVersion) return;

    // In Gemini Live mode, push a fast JPEG frame + brief nudge directly over WebSocket!
    if (live.ready) {
      lastObservedVersion = ink.strokeVersion;
      const jpeg = ink.exportJpegBase64(cards.getLayoutSnapshot(screenEl));
      if (jpeg) {
        live.sendText("I just wrote or drew something on the tablet screen.", jpeg);
      }
      return;
    }

    if (busy || voice.listening) {
      scheduleObserveInk();
      return;
    }
    lastObservedVersion = ink.strokeVersion;
    sendToAgent("", { includeDrawing: true, silentObserve: true });
  }, delay);
}

const ink = new InkCanvas(inkCanvasEl, {
  onStrokeStart: () => {
    cancelObserveTimer();
    if (!busy && !voice.listening && !live.isSpeaking) face.setState("watching");
  },
  onStrokeMove: (x, y) => {
    face.watchPoint(x, y);
    // Stream live preview frames every ~900ms during drawing when Gemini Live is active
    if (live.ready && performance.now() - lastLiveFrameAt > 900) {
      lastLiveFrameAt = performance.now();
      const jpeg = ink.exportJpegBase64(cards.getLayoutSnapshot(screenEl));
      if (jpeg) live.sendCanvasFrame(jpeg);
    }
  },
  onStrokeEnd: () => {
    syncClearVisibility();
    scheduleObserveInk();
  },
  onChange: (hasInk) => {
    syncClearVisibility();
    if (!hasInk) {
      cancelObserveTimer();
      lastObservedVersion = ink.strokeVersion;
      if (!busy && !voice.listening && !live.ready) face.setState("idle");
    }
  },
});

const voice = new VoiceIO({
  onInterim: (text) => {
    voiceTranscriptEl.hidden = false;
    voiceTranscriptTextEl.textContent = text || "Listening...";
  },
  onFinal: (text) => {
    voiceTranscriptEl.hidden = true;
    sendToAgent(text, { includeDrawing: ink.hasInk() });
  },
  onListeningChange: (isListening) => {
    btnMic.classList.toggle("is-recording", isListening);
    if (isListening) {
      voiceTranscriptEl.hidden = false;
      voiceTranscriptTextEl.textContent = "Listening...";
      face.setState("listening");
    } else {
      voiceTranscriptEl.hidden = true;
      if (!busy) face.setState("idle");
    }
  },
  onSpeakingChange: (isSpeaking) => {
    if (isSpeaking) {
      face.setState("speaking", lastReplyFeeling);
    } else if (!busy && !voice.listening) {
      face.setState("idle", lastReplyFeeling);
    }
  },
  onError: (msg) => showCaption(msg, 4500),
});
voice.setVoiceOut(settings.voiceOut);

// HTTP fallback loop (Local Gemini REST / Demo)
async function sendToAgent(userText, { includeDrawing = false, silentObserve = false, attachments = [] } = {}) {
  const trimmed = (userText || "").trim();

  // If Gemini Live is already open, send text + optional composite canvas frame straight down the WebSocket!
  if (live.ready) {
    const jpeg = includeDrawing && ink.hasInk() ? ink.exportJpegBase64(cards.getLayoutSnapshot(screenEl)) : null;
    if (jpeg) lastObservedVersion = ink.strokeVersion;
    const imgAtt = attachments.find((a) => a.kind === "image" && a.dataUrl);
    const liveImg = imgAtt ? imgAtt.dataUrl.split(",")[1] : jpeg;
    const textAtts = attachments
      .filter((a) => a.kind === "text" && a.text)
      .map((a) => `[Dropped file "${a.name}":\n${a.text.slice(0, 6000)}\n]`)
      .join("\n");
    const combined = [trimmed, textAtts].filter(Boolean).join("\n\n");
    if (combined || liveImg) {
      live.sendText(combined || "Look at what I placed on the screen.", liveImg);
    }
    return;
  }

  if (busy) return;
  cancelObserveTimer();
  const drawingDataUrl =
    includeDrawing && ink.hasInk()
      ? ink.exportDataUrl("image/jpeg", 0.78, 768, cards.getLayoutSnapshot(screenEl))
      : null;
  if (!trimmed && !drawingDataUrl && attachments.length === 0) return;
  if (drawingDataUrl) lastObservedVersion = ink.strokeVersion;

  busy = true;
  syncClearVisibility();
  voice.stopSpeaking();
  face.clearThoughts();
  face.setState("thinking");

  const content =
    trimmed ||
    (silentObserve
      ? "[User wrote or drew on the tablet screen — read/look at it and respond naturally]"
      : attachments.length > 0
      ? `I just dropped ${attachments.map((a) => a.name).join(", ")} onto the tablet surface. Inspect it and help me with it.`
      : "Look at what I drew on the tablet screen.");

  conversation.push({ role: "user", content });
  saveHistory();

  try {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
    };
    if (settings.apiKey) headers["x-gemini-api-key"] = settings.apiKey;

    const resp = await fetch("/api/agent", {
      method: "POST",
      headers,
      body: JSON.stringify({
        messages: conversation.slice(-12),
        drawingDataUrl,
        attachments,
        screenItems: cards.getSummary(),
        model: settings.agentModel,
      }),
    });

    let data = null;
    const ct = resp.headers.get("content-type") || "";
    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      throw new Error(errBody.error || `Request failed (${resp.status})`);
    }

    if (ct.includes("application/x-ndjson") && resp.body) {
      const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.type === "thought") {
            face.queueThoughts([ev]);
          } else if (ev.type === "reply") {
            data = ev;
          } else if (ev.type === "error") {
            throw new Error(ev.error || "Agent error");
          }
        }
      }
      if (!data) throw new Error("Reply stream ended unexpectedly.");
    } else {
      data = await resp.json().catch(() => ({}));
      if (Array.isArray(data.thoughts) && data.thoughts.length > 0) {
        face.queueThoughts(data.thoughts);
      }
    }

    await face.finishThoughts();

    lastReplyFeeling = data.feeling || "warm";
    const replyText = data.reply || "Done.";
    conversation.push({ role: "assistant", content: replyText });
    saveHistory();

    for (const action of data.actions || []) {
      await executeScreenTool(action.type, action);
    }

    if (settings.voiceOut && "speechSynthesis" in window) {
      captionBarEl.hidden = true;
      await voice.speak(replyText);
    } else {
      showCaption(replyText, Math.max(5500, replyText.length * 65));
      face.setState("speaking", lastReplyFeeling);
      setTimeout(() => {
        if (!busy && !voice.listening) face.setState("idle", lastReplyFeeling);
      }, Math.min(3500, Math.max(1200, replyText.length * 32)));
    }
  } catch (err) {
    // Roll back the unanswered user turn so it doesn't bleed into the next request
    if (conversation[conversation.length - 1]?.role === "user") {
      conversation.pop();
      saveHistory();
    }
    face.setGlyph("(x_x)");
    showCaption(`Error: ${err.message}`, 5000);
    setTimeout(() => {
      if (!busy) face.setState("idle");
    }, 2400);
  } finally {
    busy = false;
    syncClearVisibility();
  }
}

// Drag-and-drop files straight onto the tablet surface (no file picker)
let dragDepth = 0;
screenEl.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  if (dropOverlayEl) dropOverlayEl.hidden = false;
});
screenEl.addEventListener("dragover", (e) => {
  e.preventDefault();
});
screenEl.addEventListener("dragleave", (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0 && dropOverlayEl) dropOverlayEl.hidden = true;
});
screenEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  if (dropOverlayEl) dropOverlayEl.hidden = true;

  const files = [...(e.dataTransfer?.files || [])].slice(0, 3);
  if (!files.length) return;

  const attachments = [];
  for (const file of files) {
    if (file.type.startsWith("image/")) {
      const dataUrl = await new Promise((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.readAsDataURL(file);
      });
      cards.addImageCard({ title: file.name, src: dataUrl, caption: "Dropped onto surface" });
      attachments.push({ kind: "image", name: file.name, dataUrl });
    } else {
      const text = await file.text();
      const preview = text.length > 600 ? text.slice(0, 600) + "\n..." : text;
      cards.addWriteCard({
        title: file.name,
        style: "code",
        zone: "left",
        content: "```\n" + preview + "\n```",
      });
      attachments.push({ kind: "text", name: file.name, text: text.slice(0, 12000) });
    }
  }
  syncClearVisibility();
  sendToAgent("", { includeDrawing: ink.hasInk(), attachments });
});

// Pen dots
for (const btn of document.querySelectorAll(".dot-btn[data-tool]")) {
  btn.addEventListener("click", () => {
    for (const other of document.querySelectorAll(".dot-btn[data-tool]")) {
      other.classList.remove("is-active");
    }
    btn.classList.add("is-active");
    ink.setTool(btn.dataset.tool, btn.dataset.color);
  });
}

btnUndoInk.addEventListener("click", () => {
  ink.undo();
  syncClearVisibility();
  scheduleObserveInk();
});

btnClearAll.addEventListener("click", () => {
  cards.clearAll();
  ink.clear();
  captionBarEl.hidden = true;
  syncClearVisibility();
  face.moveToRegion("center");
});

// Communication form & Mic
commForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = commInput.value;
  commInput.value = "";
  sendToAgent(val, { includeDrawing: ink.hasInk() });
});

btnMic.addEventListener("click", toggleLiveOrMic);

// Hold Spacebar for Push-to-Talk (or toggle Live)
let spaceHeld = false;
window.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || e.repeat) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !settingsModal.hidden) return;
  e.preventDefault();
  if (live.ready) return;
  spaceHeld = true;
  voice.startListening();
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space" && spaceHeld) {
    e.preventDefault();
    spaceHeld = false;
    voice.stopListening();
  }
});

// Hardware controls
btnOrientation.addEventListener("click", () => {
  const next = chassisEl.dataset.orientation === "landscape" ? "portrait" : "landscape";
  chassisEl.dataset.orientation = next;
  setTimeout(() => {
    ink.resize();
    face.moveToRegion("center");
  }, 280);
});

btnFullscreen.addEventListener("click", () => {
  document.body.classList.toggle("is-fullscreen");
  setTimeout(() => ink.resize(), 240);
});

// Settings Modal
async function populateAgentModels(apiKey) {
  if (!apiKey || !selectAgentModel) return;
  try {
    const models = await discoverAgentModels(apiKey);
    if (!models.length) return;
    const current = settings.agentModel || "gemini-4-neon";
    selectAgentModel.replaceChildren();
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.name;
      opt.textContent = m.name;
      selectAgentModel.append(opt);
    }
    selectAgentModel.value = [...selectAgentModel.options].some((o) => o.value === current)
      ? current
      : models[0].name;
  } catch {
    // keep default options
  }
}

async function populateLiveModels(apiKey) {
  if (!apiKey) return;
  try {
    const models = await discoverLiveModels(apiKey);
    if (!models.length) return;
    const current = settings.liveModel || "auto";
    selectLiveModel.replaceChildren();
    const autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = `Auto (${models[0].name})`;
    selectLiveModel.append(autoOpt);
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.name;
      opt.textContent = m.name;
      selectLiveModel.append(opt);
    }
    selectLiveModel.value = [...selectLiveModel.options].some((o) => o.value === current) ? current : "auto";
  } catch {
    // keep default options
  }
}

function openSettings() {
  inputApiKey.value = settings.apiKey;
  if (selectAgentModel) selectAgentModel.value = settings.agentModel;
  selectLiveModel.value = settings.liveModel;
  selectVoice.value = settings.voiceName;
  checkAutoVoice.checked = settings.voiceOut;
  checkAutoSee.checked = settings.autoSee;
  settingsModal.hidden = false;
  resolveGeminiKey().then((k) => {
    populateAgentModels(k);
    populateLiveModels(k);
  });
}

function closeSettings() {
  settingsModal.hidden = true;
}

btnSettings.addEventListener("click", openSettings);
btnSettingsMobile.addEventListener("click", openSettings);
btnSettingsClose.addEventListener("click", closeSettings);
settingsModal.addEventListener("click", (e) => {
  if (e.target === settingsModal) closeSettings();
});

btnSaveSettings.addEventListener("click", () => {
  settings.apiKey = inputApiKey.value.trim();
  if (selectAgentModel) settings.agentModel = selectAgentModel.value;
  settings.liveModel = selectLiveModel.value;
  settings.voiceName = selectVoice.value;
  settings.voiceOut = checkAutoVoice.checked;
  settings.autoSee = checkAutoSee.checked;
  voice.setVoiceOut(settings.voiceOut);
  saveSettings();
  updateModeBadge();
  closeSettings();
});

btnClearHistory.addEventListener("click", () => {
  conversation = [];
  saveHistory();
  cards.clearAll();
  ink.clear();
  captionBarEl.hidden = true;
  syncClearVisibility();
  closeSettings();
});

async function refreshConfig() {
  try {
    const resp = await fetch("/api/config");
    if (resp.ok) {
      const cfg = await resp.json();
      hasServerKey = Boolean(cfg.hasServerKey);
      bridgeConnected = Boolean(cfg.bridgeConnected);
      if (hasServerKey) {
        serverKeyHint.textContent = "Server GEMINI_API_KEY is active for real-time Live mode.";
      } else if (bridgeConnected) {
        serverKeyHint.textContent = "Antigravity bridge active. Add a Gemini key for ~400ms native voice Live mode.";
      }
      updateModeBadge();
    }
  } catch {
    // ignore
  }
}

async function boot() {
  renderWidgetMenu();
  await refreshConfig();
  setInterval(refreshConfig, 8000);
}

boot();

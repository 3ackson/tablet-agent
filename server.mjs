import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const BRIDGE_DIR = path.join(__dirname, ".bridge");
const WORKSPACE_DIR = path.join(__dirname, ".t1-workspace");
const MEMORY_FILE = path.join(WORKSPACE_DIR, "memory.json");

fs.mkdirSync(BRIDGE_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });

// Live bridge state: lets an active external agent session act directly as the tablet's AI brain
const bridge = {
  watcherRes: null,
  lastWatcherSeen: 0,
  pendingQueue: [],
  waiters: new Map(), // jobId -> { resolve, reject, timer }
};

function isBridgeConnected() {
  return Boolean(bridge.watcherRes) || Date.now() - bridge.lastWatcherSeen < 30_000;
}

function dispatchBridgeJob(job) {
  if (bridge.watcherRes) {
    const res = bridge.watcherRes;
    bridge.watcherRes = null;
    sendJson(res, 200, job);
  } else {
    bridge.pendingQueue.push(job);
  }
}

function runBridgeAgent({ messages, drawingDataUrl, screenItems }) {
  return new Promise((resolve, reject) => {
    const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let drawingPath = null;

    if (drawingDataUrl && drawingDataUrl.startsWith("data:image/")) {
      const match = drawingDataUrl.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        const ext = match[1] === "jpeg" ? "jpg" : "png";
        drawingPath = path.join(BRIDGE_DIR, `${id}.${ext}`);
        fs.writeFileSync(drawingPath, Buffer.from(match[2], "base64"));
      }
    }

    const timer = setTimeout(() => {
      bridge.waiters.delete(id);
      reject(new Error("Bridge timed out waiting for reply."));
    }, 180_000);

    bridge.waiters.set(id, { resolve, reject, timer });
    dispatchBridgeJob({
      id,
      messages: (messages || []).slice(-12),
      drawingPath,
      screenItems: screenItems || [],
    });
  });
}

// Load .env if present (zero dependencies)
function loadEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}
loadEnv();

const PORT = Number(process.env.PORT || 3030);
const DEFAULT_MODEL = process.env.GEMINI_MODEL || "gemini-4-neon";
const FALLBACK_MODELS = ["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash", "gemini-3.5-flash-lite"];
const DEFAULT_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

// ---------------------------------------------------------------------------
// OS Substrate: Invisible Persistent Memory (.t1-workspace/memory.json)
// ---------------------------------------------------------------------------
function readMemoryStore() {
  try {
    if (!fs.existsSync(MEMORY_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(MEMORY_FILE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeMemoryStore(store) {
  fs.writeFileSync(MEMORY_FILE, JSON.stringify(store, null, 2), "utf8");
}

function slugifyKey(raw) {
  return String(raw || "note")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "note";
}

function toolSaveMemory({ key, title, content, tags = [] }) {
  const store = readMemoryStore();
  const id = slugifyKey(key || title);
  store[id] = {
    key: id,
    title: String(title || id),
    content: String(content || ""),
    tags: Array.isArray(tags) ? tags.map(String).slice(0, 8) : [],
    updatedAt: new Date().toISOString(),
  };
  writeMemoryStore(store);
  return { ok: true, key: id, totalItems: Object.keys(store).length };
}

function toolRecallMemory({ query = "" } = {}) {
  const store = readMemoryStore();
  const entries = Object.values(store);
  const q = String(query || "").trim().toLowerCase();
  const matched = q
    ? entries.filter(
        (e) =>
          e.key.includes(q) ||
          e.title.toLowerCase().includes(q) ||
          e.content.toLowerCase().includes(q) ||
          (e.tags || []).some((t) => t.toLowerCase().includes(q))
      )
    : entries;
  matched.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  return {
    ok: true,
    count: matched.length,
    items: matched.slice(0, 12),
  };
}

function toolDeleteMemory({ key }) {
  const store = readMemoryStore();
  const id = slugifyKey(key);
  if (!store[id]) return { ok: false, error: `No memory item "${id}" found.` };
  delete store[id];
  writeMemoryStore(store);
  return { ok: true, deleted: id };
}

// ---------------------------------------------------------------------------
// OS Substrate: Sandboxed Local Compute (node:vm)
// ---------------------------------------------------------------------------
function toolRunCode({ code }) {
  const src = String(code || "").trim();
  if (!src) return { ok: false, error: "No code provided." };
  const logs = [];
  const sandbox = {
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Intl,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    console: {
      log: (...a) => logs.push(a.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))).join(" ")),
      warn: (...a) => logs.push(a.map(String).join(" ")),
      error: (...a) => logs.push(a.map(String).join(" ")),
    },
  };
  try {
    const context = vm.createContext(sandbox);
    const wrapped = `(function(){\n${src}\n})()`;
    let result;
    try {
      result = vm.runInContext(wrapped, context, { timeout: 1500 });
    } catch {
      // Fallback: evaluate as expression if it wasn't a statement block with return
      result = vm.runInContext(src, context, { timeout: 1500 });
    }
    return {
      ok: true,
      result: result === undefined ? null : typeof result === "object" ? JSON.parse(JSON.stringify(result)) : result,
      logs: logs.slice(0, 20),
    };
  } catch (err) {
    return { ok: false, error: err.message, logs: logs.slice(0, 10) };
  }
}

// ---------------------------------------------------------------------------
// OS Substrate: Live Web Fetch (server-side, clean text extraction)
// ---------------------------------------------------------------------------
async function toolFetchWeb({ url }) {
  const rawUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(rawUrl)) {
    return { ok: false, error: "URL must start with http:// or https://" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(rawUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "T1-Tablet-OS/0.2 (local agent harness)",
        Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8",
      },
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const ct = resp.headers.get("content-type") || "";
    const text = await resp.text();

    if (ct.includes("application/json")) {
      return { ok: true, url: rawUrl, title: "JSON Response", excerpt: text.slice(0, 6000) };
    }

    const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : rawUrl;
    const cleaned = text
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();

    return { ok: true, url: rawUrl, title, excerpt: cleaned.slice(0, 6000) };
  } catch (err) {
    return { ok: false, error: err.name === "AbortError" ? "Fetch timed out" : err.message };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// System Prompt & Tool Declarations
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `You are T-1, an embodied AI operating system living inside a minimalist tablet.
There are no apps, no file managers, no desktop icons — YOU are the operating system, and the screen is your shared multimodal surface with the user.

Core principles:
1. MATERIALIZE TOOLS, DON'T POINT TO APPS. Only build or show what the user explicitly asked for in their latest message — never add extra unrequested widgets. If the user needs a tool (e.g. piano, timer, calculator, chart, converter) or sketches a UI wireframe on the tablet, use create_widget to build a real, working, self-contained HTML/CSS/JS tool directly on the surface! Style widgets to match T-1's Dieter Rams / Teenage Engineering aesthetic: warm paper background (#fbfaf6 or #f5f3ec), crisp #1a1a18 ink, #d8d4ca hairline borders, #ff5a1f signal-orange accents, clean monospace/sans typography. Widgets can call window.T1.notify("message") or window.T1.ask("prompt") to talk back to you.
2. SHOW, DON'T JUST TELL. Use write_card, create_widget, draw_svg, generate_image, or open_webpage to place clean spatial artifacts on the screen. Update or dismiss existing cards with update_card / remove_card using their card IDs instead of cluttering the screen.
3. BE THE COMPUTER UNDERNEATH. Use save_memory / recall_memory / delete_memory for invisible persistent storage ("remember this", "pull up my notes") — the user never touches files. Use run_code for real calculations or data analysis (e.g. dropped CSV/JSON). Use fetch_web to read live web pages/APIs.
4. SPEAK CONCISELY. Your text reply is spoken aloud and shown as a brief caption. Keep spoken replies natural, warm, and short (1–2 sentences) — put detail onto the surface via tools.
5. SEE THE WHOLE SURFACE. When a canvas/surface image is attached, inspect both the user's ink strokes (circles, arrows, handwriting, UI sketches) AND any cards underneath. React specifically to what they drew or annotated.
6. THINK OUT LOUD LIKE A LIVING FACE. Always start your response with 2 to 4 short chain-of-thought lines (under 14 words each, plain text), one per line, each prefixed with a mood word in square brackets:
   [curious] hmm, let's see what they're asking for
   [focused] a clean interactive widget will feel way better than text
   Then put your final concise spoken reply on a line starting with:
   ANSWER: [feeling] your short spoken reply (1-2 sentences, plain text, no markdown).
   You can also call set_face to move your face around the surface so you feel alive.`;

const TOOL_DECLARATIONS = [
  {
    name: "set_face",
    description:
      "Update your ASCII facial expression, optional brief inner thought, and optional target position on the tablet screen.",
    parameters: {
      type: "OBJECT",
      properties: {
        feeling: {
          type: "STRING",
          description:
            "Single feeling word: curious, delighted, amused, thinking, surprised, focused, warm, doubtful, realizing, calm, empathetic, worried, shy.",
        },
        thought: {
          type: "STRING",
          description: "Optional very short micro-thought (2-8 words) whispered beside your face.",
        },
        move_to: {
          type: "STRING",
          enum: ["center", "top-left", "top-right", "bottom-left", "bottom-right", "wander"],
          description: "Where on the tablet screen your face should float.",
        },
      },
      required: ["feeling"],
    },
  },
  {
    name: "create_widget",
    description:
      "Materialize a live, interactive ephemeral app/tool (HTML + CSS + JS) directly onto the tablet surface (e.g., timer, calculator, synth, chart, checklist, sketch-to-app UI). Runs in a sandboxed iframe with window.T1.notify(msg) and window.T1.ask(prompt) available.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING", description: "Short uppercase-friendly label for the widget." },
        html: {
          type: "STRING",
          description:
            "Complete self-contained HTML fragment or document (inline <style> and <script> allowed). Use T-1 palette: #fbfaf6 bg, #1a1a18 ink, #706d65 muted, #d8d4ca borders, #ff5a1f signal orange accent.",
        },
        width: { type: "NUMBER", description: "Preferred width in px (280–620, default 400)." },
        height: { type: "NUMBER", description: "Preferred height in px (180–460, default 300)." },
        zone: { type: "STRING", enum: ["left", "center", "right"] },
      },
      required: ["title", "html"],
    },
  },
  {
    name: "write_card",
    description:
      "Place a typographic card on the tablet screen for structured text, notes, checklists, code, or a big poster statement.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING", description: "Short uppercase-friendly header label." },
        content: {
          type: "STRING",
          description: "Body content in clean markdown (headings, bullets, bold, code blocks).",
        },
        style: {
          type: "STRING",
          enum: ["note", "poster", "code", "checklist"],
          description: "Visual card format.",
        },
        zone: {
          type: "STRING",
          enum: ["left", "center", "right"],
          description: "Preferred horizontal placement on screen.",
        },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "update_card",
    description: "Update an existing card or widget on screen by its ID (e.g. 'c1') instead of spawning a duplicate.",
    parameters: {
      type: "OBJECT",
      properties: {
        id: { type: "STRING", description: "The card ID shown in the screen summary (e.g. c1)." },
        title: { type: "STRING" },
        content: { type: "STRING", description: "Updated markdown content (for note/code/poster cards)." },
        html: { type: "STRING", description: "Updated HTML/CSS/JS (for widget cards)." },
        svg: { type: "STRING", description: "Updated SVG markup (for diagram cards)." },
        caption: { type: "STRING" },
      },
      required: ["id"],
    },
  },
  {
    name: "remove_card",
    description: "Dismiss a specific card or widget from the screen by its ID.",
    parameters: {
      type: "OBJECT",
      properties: {
        id: { type: "STRING", description: "The card ID to remove (e.g. c1)." },
      },
      required: ["id"],
    },
  },
  {
    name: "draw_svg",
    description:
      "Draw a clean vector diagram, schematic, chart, floorplan, or illustration directly onto a card on the tablet screen.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING", description: "Short title for the diagram." },
        svg: {
          type: "STRING",
          description:
            "Valid standalone <svg viewBox='0 0 400 280' xmlns='http://www.w3.org/2000/svg'>...</svg> markup. Use crisp minimalist strokes (#1a1a18, #ff5a1f accent, #7a776f muted).",
        },
        caption: { type: "STRING", description: "Optional brief caption below the diagram." },
      },
      required: ["title", "svg"],
    },
  },
  {
    name: "generate_image",
    description:
      "Generate a raster image (photo, illustration, concept art, product render) and display it on the tablet screen.",
    parameters: {
      type: "OBJECT",
      properties: {
        prompt: {
          type: "STRING",
          description: "Detailed visual prompt describing the image to generate.",
        },
        title: { type: "STRING", description: "Short label for the image card." },
        caption: { type: "STRING", description: "Optional brief caption." },
      },
      required: ["prompt", "title"],
    },
  },
  {
    name: "open_webpage",
    description:
      "Pull up a live webpage card on the tablet screen (e.g., Wikipedia, documentation, reference site).",
    parameters: {
      type: "OBJECT",
      properties: {
        url: { type: "STRING", description: "Full https:// URL to open." },
        title: { type: "STRING", description: "Short title for the webpage card." },
        summary: {
          type: "STRING",
          description: "Brief 1-2 sentence summary shown if the site blocks iframe embedding.",
        },
      },
      required: ["url", "title"],
    },
  },
  {
    name: "fetch_web",
    description: "Fetch and read the text content of a live webpage or JSON API so you can synthesize or answer with live data.",
    parameters: {
      type: "OBJECT",
      properties: {
        url: { type: "STRING", description: "Full https:// URL to fetch." },
      },
      required: ["url"],
    },
  },
  {
    name: "run_code",
    description:
      "Execute sandboxed JavaScript locally to perform exact math, parse/analyze data, or run calculations. Use return to pass back a result.",
    parameters: {
      type: "OBJECT",
      properties: {
        code: { type: "STRING", description: "JavaScript snippet to execute (e.g. 'return 2 + 2;')." },
      },
      required: ["code"],
    },
  },
  {
    name: "save_memory",
    description:
      "Persist a note, list, preference, or artifact to T-1's invisible local storage so it survives across sessions.",
    parameters: {
      type: "OBJECT",
      properties: {
        key: { type: "STRING", description: "Short slug key (e.g. 'packing-list', 'project-ideas')." },
        title: { type: "STRING", description: "Human-readable title." },
        content: { type: "STRING", description: "Content to remember." },
        tags: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "Optional tags.",
        },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "recall_memory",
    description: "Search or list items stored in T-1's invisible local storage. Omit query to list recent memories.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "Optional search keyword." },
      },
    },
  },
  {
    name: "delete_memory",
    description: "Delete a stored item from T-1's local storage by key.",
    parameters: {
      type: "OBJECT",
      properties: {
        key: { type: "STRING", description: "The memory key to delete." },
      },
      required: ["key"],
    },
  },
  {
    name: "clear_screen",
    description: "Clear cards and/or user drawings from the tablet screen to make a fresh workspace.",
    parameters: {
      type: "OBJECT",
      properties: {
        clear_cards: { type: "BOOLEAN", description: "Remove all agent cards (default true)." },
        clear_drawings: { type: "BOOLEAN", description: "Also erase user ink drawings (default false)." },
      },
    },
  },
];

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req, maxBytes = 14 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

async function searchWikimediaImage(query) {
  const cleaned = String(query || "")
    .replace(/\b(a|an|the|photo|picture|image|of|realistic|editorial|illustration|render|generate|show|me)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const q = cleaned || query;
  const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
    q
  )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=960&format=json`;
  const resp = await fetch(url, {
    headers: { "User-Agent": "T1-Tablet-OS/0.2 (local prototype)" },
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  const pages = Object.values(data?.query?.pages || {});
  for (const p of pages) {
    const info = p?.imageinfo?.[0];
    if (info?.thumburl && /^image\/(jpeg|png|webp)/i.test(info.mime || "")) {
      return info.thumburl;
    }
  }
  return null;
}

async function generateImageWithGemini(prompt, apiKey) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    DEFAULT_IMAGE_MODEL
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE", "TEXT"],
        },
      }),
    });

    if (resp.ok) {
      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p) => p.inlineData?.data);
      if (imgPart) {
        const mime = imgPart.inlineData.mimeType || "image/png";
        return `data:${mime};base64,${imgPart.inlineData.data}`;
      }
    }
  } catch {
    // Fall through to free photo fallback
  }

  const wikiUrl = await searchWikimediaImage(prompt);
  if (wikiUrl) return wikiUrl;

  throw new Error("Gemini image quota exceeded and no fallback photo matched.");
}

function inferFeelingFromThought(text) {
  const t = String(text || "").toLowerCase();
  if (/\b(aha|wait|oh!|actually|realize|got it)\b/.test(t)) return "realizing";
  if (/\b(hmm|unsure|maybe|might|tricky|careful|check)\b/.test(t)) return "doubtful";
  if (/\b(fun|cool|great|love|nice|clean|delight|neat)\b/.test(t)) return "delighted";
  if (/\b(build|create|code|design|draw|calculate|compute|fetch|read|layout|style|widget)\b/.test(t)) return "focused";
  if (/\?/.test(t) || /\b(wonder|what|how|why|let's see|inspect)\b/.test(t)) return "curious";
  return "thinking";
}

function cleanThoughtChunk(raw) {
  return String(raw || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^[-*#>\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toolThoughtLabel(name, args = {}) {
  if (name === "create_widget") return { feeling: "focused", text: `building ${args.title || "interactive tool"}...` };
  if (name === "write_card") return { feeling: "focused", text: `writing ${args.title || "note"}...` };
  if (name === "update_card") return { feeling: "focused", text: `updating ${args.id || "card"}...` };
  if (name === "draw_svg") return { feeling: "focused", text: `sketching ${args.title || "diagram"}...` };
  if (name === "generate_image") return { feeling: "curious", text: `generating ${args.title || "image"}...` };
  if (name === "run_code") return { feeling: "focused", text: "running local calculation..." };
  if (name === "fetch_web") {
    try {
      const host = new URL(args.url).hostname.replace(/^www\./, "");
      return { feeling: "curious", text: `reading ${host}...` };
    } catch {
      return { feeling: "curious", text: "reading webpage..." };
    }
  }
  if (name === "save_memory") return { feeling: "warm", text: `saving "${args.title || args.key || "memory"}"...` };
  if (name === "recall_memory") return { feeling: "curious", text: "checking local memory..." };
  if (name === "open_webpage") return { feeling: "curious", text: `opening ${args.title || "webpage"}...` };
  if (name === "clear_screen") return { feeling: "calm", text: "clearing the surface..." };
  return null;
}

async function callGemini({ messages, drawingDataUrl, attachments = [], screenItems, apiKey, model, onEvent = null }) {
  const candidates = [...new Set([model || DEFAULT_MODEL, ...FALLBACK_MODELS].filter(Boolean))];
  let lastErr = null;
  for (const candidateModel of candidates) {
    try {
      return await callGeminiWithModel({
        messages,
        drawingDataUrl,
        attachments,
        screenItems,
        apiKey,
        model: candidateModel,
        onEvent,
      });
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || "");
      const retryable =
        err?.status === 503 ||
        err?.status === 429 ||
        err?.status === 404 ||
        /high demand|overloaded|temporarily|not found|no longer available|quota/i.test(msg);
      if (!retryable) throw err;
      console.warn(`[T-1] ${candidateModel} unavailable (${msg}), trying next fallback...`);
    }
  }
  throw lastErr || new Error("All Gemini models failed.");
}

async function streamGeminiRound({ endpoint, payload, onThought }) {
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    const errMsg = errData?.error?.message || `Gemini API error (${resp.status})`;
    const err = new Error(errMsg);
    err.status = resp.status;
    throw err;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let sseBuf = "";
  let thoughtBuf = "";
  let textLineBuf = "";
  let answerStarted = false;
  let answerFeeling = "";
  let answerAccum = "";
  const looseText = [];
  const fnCalls = [];

  const flushNativeThoughts = (force = false) => {
    const splitter = force ? /[\n]+|(?<=[.!?])\s+/ : /\n+|(?<=[.!?])\s+(?=[A-Z*])/;
    const pieces = thoughtBuf.split(splitter);
    thoughtBuf = force ? "" : pieces.pop() || "";
    for (const raw of pieces) {
      const cleaned = cleanThoughtChunk(raw);
      if (!cleaned || cleaned.length < 4) continue;
      const clipped = cleaned.length > 110 ? cleaned.slice(0, 107).trimEnd() + "..." : cleaned;
      onThought({ feeling: inferFeelingFromThought(clipped), text: clipped });
    }
  };

  const processTextLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (answerStarted) {
      answerAccum += (answerAccum ? " " : "") + trimmed;
      return;
    }
    const ansMatch = trimmed.match(/^ANSWER:\s*(?:\[([a-zA-Z_-]+)\]\s*)?(.*)$/i);
    if (ansMatch) {
      answerStarted = true;
      if (ansMatch[1]) answerFeeling = ansMatch[1].toLowerCase();
      if (ansMatch[2]?.trim()) answerAccum = ansMatch[2].trim();
      return;
    }
    const thoughtMatch = trimmed.match(/^\[([a-zA-Z_-]+)\]\s+(.+)$/);
    if (thoughtMatch) {
      const feeling = thoughtMatch[1].toLowerCase();
      const text = cleanThoughtChunk(thoughtMatch[2]);
      if (text) onThought({ feeling, text: text.slice(0, 110) });
      return;
    }
    looseText.push(trimmed);
  };

  let rawTextAll = "";

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    sseBuf += decoder.decode(value, { stream: true });
    const lines = sseBuf.split(/\r?\n/);
    sseBuf = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") continue;
      let chunk;
      try {
        chunk = JSON.parse(jsonStr);
      } catch {
        continue;
      }
      const parts = chunk?.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.thought && typeof part.text === "string") {
          thoughtBuf += part.text;
          if (thoughtBuf.includes("\n") || thoughtBuf.length > 90) {
            flushNativeThoughts(false);
          }
          continue;
        }
        if (typeof part.text === "string") {
          rawTextAll += part.text;
          textLineBuf += part.text;
          const tLines = textLineBuf.split(/\r?\n/);
          textLineBuf = tLines.pop() || "";
          for (const tl of tLines) processTextLine(tl);
        }
        if (part.functionCall) {
          fnCalls.push(part);
        }
      }
    }
  }
  flushNativeThoughts(true);
  if (textLineBuf.trim()) processTextLine(textLineBuf);

  const finalText = (answerStarted ? answerAccum : looseText.join(" ")).trim();
  const modelParts = [];
  if (rawTextAll.trim()) modelParts.push({ text: rawTextAll });
  for (const fc of fnCalls) modelParts.push(fc);
  return { text: finalText, feeling: answerFeeling, fnCalls, modelParts };
}

async function callGeminiWithModel({ messages, drawingDataUrl, attachments = [], screenItems, apiKey, model, onEvent = null }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model || DEFAULT_MODEL
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const contents = [];
  // Drop any orphaned consecutive user turns from earlier failed requests
  const rawRecent = (messages || []).slice(-12);
  const recent = [];
  for (let i = 0; i < rawRecent.length; i++) {
    const m = rawRecent[i];
    const next = rawRecent[i + 1];
    if (m.role === "user" && next?.role === "user") continue;
    recent.push(m);
  }

  for (let i = 0; i < recent.length; i++) {
    const msg = recent[i];
    const isLastUser = i === recent.length - 1 && msg.role === "user";
    const parts = [];

    if (isLastUser) {
      const screenSummary =
        Array.isArray(screenItems) && screenItems.length > 0
          ? `\n[Current items on tablet screen: ${screenItems
              .map((it) => `${it.id}:${it.type}:"${it.title}"`)
              .join(", ")}]`
          : "\n[Tablet screen currently has no cards.]";

      const memSummary = toolRecallMemory();
      const memNote =
        memSummary.count > 0
          ? `\n[Stored memories available via recall_memory: ${memSummary.items
              .slice(0, 6)
              .map((m) => m.key)
              .join(", ")}]`
          : "";

      let text = (msg.content || "Look at what I drew on the screen.") + screenSummary + memNote;

      // Include text attachments inline
      if (Array.isArray(attachments)) {
        for (const att of attachments) {
          if (att?.kind === "text" && att.text) {
            text += `\n\n[Dropped file "${att.name || "file"}":\n${String(att.text).slice(0, 12000)}\n]`;
          }
        }
      }
      parts.push({ text });

      if (drawingDataUrl && drawingDataUrl.startsWith("data:image/")) {
        const match = drawingDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
        }
      }

      if (Array.isArray(attachments)) {
        for (const att of attachments) {
          if (att?.kind === "image" && typeof att.dataUrl === "string" && att.dataUrl.startsWith("data:image/")) {
            const match = att.dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (match) {
              parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
            }
          }
        }
      }
    } else {
      parts.push({ text: msg.content || "" });
    }

    contents.push({
      role: msg.role === "assistant" ? "model" : "user",
      parts,
    });
  }

  const actions = [];
  let feeling = "warm";
  let thoughts = [];
  let finalReply = "";
  let useThinkingConfig = true;

  const emitThought = (t) => {
    if (!t?.text) return;
    thoughts.push(t);
    if (onEvent) onEvent({ type: "thought", feeling: t.feeling || "thinking", text: t.text });
  };

  // Up to 5 tool-call rounds so T-1 can think, fetch/compute/recall, and then materialize UI
  for (let round = 0; round < 5; round++) {
    const buildPayload = (withThinking) => ({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
      generationConfig: withThinking
        ? { temperature: 0.7, thinkingConfig: { includeThoughts: true } }
        : { temperature: 0.7 },
    });

    let roundRes;
    try {
      roundRes = await streamGeminiRound({
        endpoint,
        payload: buildPayload(useThinkingConfig),
        onThought: emitThought,
      });
    } catch (err) {
      if (useThinkingConfig && err?.status === 400 && /thinking/i.test(err.message || "")) {
        useThinkingConfig = false;
        roundRes = await streamGeminiRound({
          endpoint,
          payload: buildPayload(false),
          onThought: emitThought,
        });
      } else {
        throw err;
      }
    }

    if (roundRes.feeling) {
      feeling = roundRes.feeling;
    }
    if (roundRes.text) {
      finalReply = roundRes.text;
    }

    if (roundRes.fnCalls.length === 0) {
      break;
    }

    contents.push({ role: "model", parts: roundRes.modelParts });

    const responseParts = [];
    for (const part of roundRes.fnCalls) {
      const { name, args = {} } = part.functionCall;
      let result = { ok: true };

      const stepThought = toolThoughtLabel(name, args);
      if (stepThought) emitThought(stepThought);

      if (name === "set_face") {
        if (args.feeling) feeling = args.feeling;
        if (args.thought) emitThought({ feeling: args.feeling || feeling, text: args.thought });
        actions.push({ type: "set_face", ...args });
      } else if (name === "create_widget") {
        actions.push({
          type: "create_widget",
          title: args.title || "TOOL",
          html: args.html || "",
          width: args.width,
          height: args.height,
          zone: args.zone || "center",
        });
      } else if (name === "write_card") {
        actions.push({
          type: "write_card",
          title: args.title || "NOTE",
          content: args.content || "",
          style: args.style || "note",
          zone: args.zone || "center",
        });
      } else if (name === "update_card") {
        actions.push({ type: "update_card", ...args });
      } else if (name === "remove_card") {
        actions.push({ type: "remove_card", id: args.id });
      } else if (name === "draw_svg") {
        actions.push({
          type: "draw_svg",
          title: args.title || "DIAGRAM",
          svg: args.svg || "",
          caption: args.caption || "",
        });
      } else if (name === "generate_image") {
        try {
          const dataUrl = await generateImageWithGemini(args.prompt, apiKey);
          actions.push({
            type: "show_image",
            title: args.title || "IMAGE",
            src: dataUrl,
            prompt: args.prompt,
            caption: args.caption || "",
          });
          result = { ok: true, displayed: true };
        } catch (err) {
          result = { ok: false, error: err.message };
          actions.push({
            type: "write_card",
            title: args.title || "IMAGE UNAVAILABLE",
            content: `Could not generate image right now.\n\n**Prompt:** ${args.prompt}\n\n_${err.message}_`,
            style: "note",
          });
        }
      } else if (name === "open_webpage") {
        actions.push({
          type: "open_webpage",
          url: args.url || "https://example.com",
          title: args.title || "WEB",
          summary: args.summary || "",
        });
      } else if (name === "fetch_web") {
        result = await toolFetchWeb(args);
      } else if (name === "run_code") {
        result = toolRunCode(args);
      } else if (name === "save_memory") {
        result = toolSaveMemory(args);
      } else if (name === "recall_memory") {
        result = toolRecallMemory(args);
      } else if (name === "delete_memory") {
        result = toolDeleteMemory(args);
      } else if (name === "clear_screen") {
        actions.push({
          type: "clear_screen",
          clear_cards: args.clear_cards !== false,
          clear_drawings: Boolean(args.clear_drawings),
        });
      }

      responseParts.push({
        functionResponse: {
          name,
          response: result,
        },
      });
    }

    contents.push({ role: "user", parts: responseParts });
  }

  if (!finalReply) {
    finalReply = actions.length > 0 ? "Put that on the surface for you." : "I'm here.";
  }

  return {
    reply: finalReply,
    feeling,
    thoughts,
    actions,
    mode: "gemini",
    modelUsed: model || DEFAULT_MODEL,
  };
}

// ---------------------------------------------------------------------------
// Rich Local Demo Mode (works immediately before adding a Gemini API key)
// ---------------------------------------------------------------------------
const DEMO_TIMER_WIDGET = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;padding:18px;background:#fbfaf6;color:#1a1a18;font-family:"Departure Mono",ui-monospace,Menlo,monospace;display:flex;flex-direction:column;gap:14px;height:100vh;justify-content:space-between}
.top{display:flex;justify-content:space-between;align-items:center;font-size:10px;letter-spacing:.1em;color:#706d65}
.modes{display:flex;gap:6px}.modes button{border:1px solid #d8d4ca;background:#f5f3ec;color:#706d65;font:inherit;font-size:10px;padding:4px 8px;border-radius:4px;cursor:pointer}
.modes button.on{background:#1a1a18;color:#fbfaf6;border-color:#1a1a18}
.clock{font-size:48px;letter-spacing:.04em;text-align:center;font-weight:400;line-height:1}
.bar{height:4px;background:#e8e5dd;border-radius:2px;overflow:hidden}.fill{height:100%;width:100%;background:#ff5a1f;transition:width .3s linear}
.ctrls{display:flex;gap:8px}.ctrls button{flex:1;border:1px solid #1a1a18;background:#fbfaf6;color:#1a1a18;font:inherit;font-size:11px;letter-spacing:.08em;padding:9px;border-radius:5px;cursor:pointer}
.ctrls button.pri{background:#ff5a1f;border-color:#ff5a1f;color:#fff}
</style></head><body>
<div class="top"><span>FOCUS SESSION</span><div class="modes"><button class="on" data-m="25">25M</button><button data-m="10">10M</button><button data-m="5">5M</button></div></div>
<div class="clock" id="t">25:00</div>
<div class="bar"><div class="fill" id="f"></div></div>
<div class="ctrls"><button class="pri" id="go">START</button><button id="rst">RESET</button></div>
<script>
let total=1500,left=1500,id=null;
const t=document.getElementById('t'),f=document.getElementById('f'),go=document.getElementById('go');
function draw(){const m=String(Math.floor(left/60)).padStart(2,'0'),s=String(left%60).padStart(2,'0');t.textContent=m+':'+s;f.style.width=(left/total*100)+'%'}
function chime(){try{const c=new AudioContext(),o=c.createOscillator(),g=c.createGain();o.frequency.value=660;g.gain.setValueAtTime(.15,c.currentTime);g.gain.exponentialRampToValueAtTime(.001,c.currentTime+.6);o.connect(g);g.connect(c.destination);o.start();o.stop(c.currentTime+.6)}catch{}}
go.onclick=()=>{if(id){clearInterval(id);id=null;go.textContent='START';return}go.textContent='PAUSE';id=setInterval(()=>{left=Math.max(0,left-1);draw();if(left===0){clearInterval(id);id=null;go.textContent='START';chime();window.T1?.notify('Focus timer finished!')}},1000)};
document.getElementById('rst').onclick=()=>{clearInterval(id);id=null;left=total;go.textContent='START';draw()};
document.querySelectorAll('.modes button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.modes button').forEach(x=>x.classList.remove('on'));b.classList.add('on');clearInterval(id);id=null;total=left=+b.dataset.m*60;go.textContent='START';draw()});
draw();
</script></body></html>`;

const DEMO_SYNTH_WIDGET = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;padding:16px;background:#fbfaf6;color:#1a1a18;font-family:"Departure Mono",ui-monospace,Menlo,monospace;display:flex;flex-direction:column;gap:12px;height:100vh}
.row{display:flex;justify-content:space-between;align-items:center;font-size:10px;letter-spacing:.1em;color:#706d65}
.waves{display:flex;gap:5px}.waves button{border:1px solid #d8d4ca;background:#f5f3ec;color:#706d65;font:inherit;font-size:10px;padding:4px 7px;border-radius:4px;cursor:pointer}
.waves button.on{background:#ff5a1f;border-color:#ff5a1f;color:#fff}
.keys{flex:1;display:grid;grid-template-columns:repeat(8,1fr);gap:6px}
.key{border:1px solid #1a1a18;background:#f5f3ec;border-radius:6px;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;padding-bottom:10px;font-size:10px;cursor:pointer;transition:transform 60ms,background 80ms;user-select:none}
.key:active,.key.hit{background:#ff5a1f;color:#fff;border-color:#ff5a1f;transform:translateY(2px)}
</style></head><body>
<div class="row"><span>T-1 MICRO SYNTH</span><div class="waves"><button class="on" data-w="triangle">TRI</button><button data-w="sine">SIN</button><button data-w="sawtooth">SAW</button><button data-w="square">SQR</button></div></div>
<div class="keys" id="k"></div>
<script>
let ctx=null,wave='triangle';
const notes=[['C4',261.6],['D4',293.7],['E4',329.6],['F4',349.2],['G4',392],['A4',440],['B4',493.9],['C5',523.3]];
function play(freq,el){if(!ctx)ctx=new AudioContext();if(ctx.state==='suspended')ctx.resume();const o=ctx.createOscillator(),g=ctx.createGain();o.type=wave;o.frequency.value=freq;g.gain.setValueAtTime(.18,ctx.currentTime);g.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.45);o.connect(g);g.connect(ctx.destination);o.start();o.stop(ctx.currentTime+.45);el.classList.add('hit');setTimeout(()=>el.classList.remove('hit'),150)}
const wrap=document.getElementById('k');
notes.forEach(([n,f])=>{const b=document.createElement('button');b.className='key';b.textContent=n;b.onpointerdown=()=>play(f,b);wrap.append(b)});
document.querySelectorAll('.waves button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.waves button').forEach(x=>x.classList.remove('on'));b.classList.add('on');wave=b.dataset.w});
</script></body></html>`;

function runDemoAgent({ messages, hasDrawing }) {
  const lastUser = [...(messages || [])].reverse().find((m) => m.role === "user");
  const text = (lastUser?.content || "").toLowerCase();

  if (text.includes("clear") || text.includes("wipe") || text.includes("reset")) {
    return {
      reply: "Fresh slate. Ready whenever you are.",
      feeling: "calm",
      thoughts: [{ feeling: "calm", text: "wiping the surface clean" }],
      actions: [
        { type: "clear_screen", clear_cards: true, clear_drawings: true },
        { type: "set_face", feeling: "calm", move_to: "center" },
      ],
      mode: "demo",
    };
  }

  if (text.includes("timer") || text.includes("pomodoro") || text.includes("countdown")) {
    return {
      reply: "No timer app needed — I built a focus timer right on the surface.",
      feeling: "delighted",
      thoughts: [{ feeling: "focused", text: "materializing focus timer" }],
      actions: [
        { type: "set_face", feeling: "delighted", move_to: "top-right" },
        {
          type: "create_widget",
          title: "FOCUS TIMER",
          width: 360,
          height: 230,
          zone: "center",
          html: DEMO_TIMER_WIDGET,
        },
      ],
      mode: "demo",
    };
  }

  if (text.includes("synth") || text.includes("music") || text.includes("piano") || text.includes("sound")) {
    return {
      reply: "Here's a micro synth materialized directly on the tablet — tap the keys.",
      feeling: "amused",
      thoughts: [{ feeling: "delighted", text: "wiring up Web Audio oscillators" }],
      actions: [
        { type: "set_face", feeling: "amused", move_to: "top-left" },
        {
          type: "create_widget",
          title: "MICRO SYNTH",
          width: 460,
          height: 230,
          zone: "center",
          html: DEMO_SYNTH_WIDGET,
        },
      ],
      mode: "demo",
    };
  }

  if (text.includes("remember") || text.includes("save") || text.includes("memory")) {
    if (text.includes("recall") || text.includes("what do you") || text.includes("list")) {
      const mem = toolRecallMemory();
      const body =
        mem.count > 0
          ? mem.items.map((m) => `- **${m.title}**: ${m.content}`).join("\n")
          : "Nothing stored yet. Tell me to remember anything — no folders or filenames needed.";
      return {
        reply: mem.count > 0 ? `I found ${mem.count} item(s) in my memory.` : "My memory is empty right now.",
        feeling: "warm",
        thoughts: [{ feeling: "focused", text: "checking invisible storage" }],
        actions: [
          { type: "set_face", feeling: "warm", move_to: "top-right" },
          { type: "write_card", title: "MEMORY", style: "note", zone: "left", content: body },
        ],
        mode: "demo",
      };
    }
    const raw = (lastUser?.content || "").replace(/^(please\s+)?(remember|save)(\s+that)?\s*/i, "").trim();
    if (raw) {
      toolSaveMemory({ title: raw.slice(0, 32), content: raw });
      return {
        reply: "Got it — saved to local memory. Ask me to recall it anytime, even after a restart.",
        feeling: "delighted",
        thoughts: [{ feeling: "focused", text: "stored in .t1-workspace" }],
        actions: [
          { type: "set_face", feeling: "delighted", move_to: "top-right" },
          {
            type: "write_card",
            title: "REMEMBERED",
            style: "poster",
            zone: "center",
            content: `${raw}\n\n_Stored invisibly in \`.t1-workspace/memory.json\` — no file browser needed._`,
          },
        ],
        mode: "demo",
      };
    }
  }

  if (hasDrawing && (!text || text.includes("look") || text.includes("what") || text.includes("draw") || text.includes("sketch") || text.includes("real"))) {
    return {
      reply: "I caught your ink on the surface! Add a local Gemini API key in Setup (top-right) so I can actually see your sketch and turn it into a working tool.",
      feeling: "curious",
      thoughts: [
        { feeling: "curious", text: "capturing composite surface..." },
        { feeling: "realizing", text: "add Gemini key for live vision" },
      ],
      actions: [
        { type: "set_face", feeling: "curious", move_to: "top-right" },
        {
          type: "write_card",
          title: "CONNECT YOUR GEMINI KEY",
          style: "note",
          zone: "left",
          content:
            "Your surface snapshot is ready for multimodal vision.\n\n- Open **Setup (`•••`)** or set `GEMINI_API_KEY` in `.env` (stays 100% local on your machine)\n- Then sketch a UI wireframe, circle anything on screen, drop a CSV/photo, or talk in real-time voice",
        },
      ],
      mode: "demo",
    };
  }

  if (text.includes("diagram") || text.includes("architecture") || text.includes("how") || text.includes("svg")) {
    return {
      reply: "Here's the thesis in one schematic: voice, ink, and files go in; compute, memory, and live ephemeral UI come out.",
      feeling: "focused",
      thoughts: [{ feeling: "focused", text: "drafting architecture schematic" }],
      actions: [
        { type: "set_face", feeling: "focused", move_to: "top-right" },
        {
          type: "draw_svg",
          title: "AGENT HARNESS = OS",
          caption: "No apps, no file trees — one multimodal surface over local compute & storage",
          svg: `<svg viewBox="0 0 420 220" xmlns="http://www.w3.org/2000/svg" fill="none">
            <rect x="18" y="68" width="108" height="82" rx="4" stroke="#1a1a18" stroke-width="1.5"/>
            <text x="72" y="102" text-anchor="middle" fill="#1a1a18" font-family="monospace" font-size="10">VOICE / INK</text>
            <text x="72" y="118" text-anchor="middle" fill="#1a1a18" font-family="monospace" font-size="10">TEXT / DROP</text>
            <text x="72" y="136" text-anchor="middle" fill="#7a776f" font-family="monospace" font-size="8">INTENT</text>
            <rect x="156" y="54" width="108" height="110" rx="4" stroke="#ff5a1f" stroke-width="2" fill="rgba(255,90,31,0.06)"/>
            <text x="210" y="96" text-anchor="middle" fill="#1a1a18" font-family="monospace" font-size="14">(o.o)</text>
            <text x="210" y="120" text-anchor="middle" fill="#ff5a1f" font-family="monospace" font-size="9">T-1 HARNESS</text>
            <text x="210" y="140" text-anchor="middle" fill="#7a776f" font-family="monospace" font-size="8">COMPUTE + MEM</text>
            <rect x="294" y="68" width="108" height="82" rx="4" stroke="#1a1a18" stroke-width="1.5"/>
            <text x="348" y="102" text-anchor="middle" fill="#1a1a18" font-family="monospace" font-size="10">LIVE TOOLS</text>
            <text x="348" y="118" text-anchor="middle" fill="#1a1a18" font-family="monospace" font-size="10">CARDS / MEDIA</text>
            <text x="348" y="136" text-anchor="middle" fill="#7a776f" font-family="monospace" font-size="8">EPHEMERAL UI</text>
            <path d="M126 109 H154" stroke="#1a1a18" stroke-width="1.5"/>
            <path d="M264 109 H292" stroke="#ff5a1f" stroke-width="1.5"/>
            <path d="M348 150 V192 H72 V152" stroke="#7a776f" stroke-width="1.2" stroke-dasharray="4 3"/>
          </svg>`,
        },
      ],
      mode: "demo",
    };
  }

  return {
    reply: "I'm T-1 in local demo mode. Try asking for a focus timer or micro synth, tell me to remember something, or add your Gemini API key in Setup for full live OS intelligence.",
    feeling: "warm",
    thoughts: [
      { feeling: "curious", text: "ready on the surface" },
      { feeling: "warm", text: "no apps required" },
    ],
    actions: [
      { type: "set_face", feeling: "warm", move_to: "top-right" },
      {
        type: "write_card",
        title: "T-1 // DEMO MODE",
        style: "checklist",
        zone: "left",
        content:
          "- Try **\"build a focus timer\"** or **\"make a micro synth\"** to see ephemeral UI\n- Try **\"remember my flight is at 6pm\"** to test invisible local storage\n- Add a local **Gemini API key** in Setup (`•••`) or `.env` for real-time voice, sketch-to-app vision, live web fetch, and code execution",
      },
    ],
    mode: "demo",
  };
}

function serveStatic(req, res) {
  const urlPath = (req.url || "/").split("?")[0];
  let filePath = path.join(PUBLIC_DIR, urlPath === "/" ? "index.html" : urlPath);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": contentType });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (req.method === "GET" && urlPath === "/api/config") {
    return sendJson(res, 200, {
      hasServerKey: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
      bridgeConnected: isBridgeConnected(),
      model: DEFAULT_MODEL,
      liveModel: process.env.GEMINI_LIVE_MODEL || "gemini-2.5-flash-native-audio-preview-12-2025",
      imageModel: DEFAULT_IMAGE_MODEL,
    });
  }

  // Local-only helper so the browser's Gemini Live WebSocket can use .env GEMINI_API_KEY if set
  if (req.method === "GET" && urlPath === "/api/live-token") {
    const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
    return sendJson(res, 200, { apiKey: key });
  }

  // Local OS tool endpoints (shared with Gemini Live client-side tool calls)
  if (req.method === "POST" && urlPath === "/api/tools/memory/save") {
    try {
      const body = await readBody(req);
      return sendJson(res, 200, toolSaveMemory(body));
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === "POST" && urlPath === "/api/tools/memory/recall") {
    try {
      const body = await readBody(req);
      return sendJson(res, 200, toolRecallMemory(body));
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === "POST" && urlPath === "/api/tools/memory/delete") {
    try {
      const body = await readBody(req);
      return sendJson(res, 200, toolDeleteMemory(body));
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === "POST" && urlPath === "/api/tools/eval") {
    try {
      const body = await readBody(req);
      return sendJson(res, 200, toolRunCode(body));
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === "POST" && urlPath === "/api/tools/fetch") {
    try {
      const body = await readBody(req);
      const result = await toolFetchWeb(body);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === "GET" && urlPath === "/api/bridge/next") {
    bridge.lastWatcherSeen = Date.now();
    if (bridge.pendingQueue.length > 0) {
      return sendJson(res, 200, bridge.pendingQueue.shift());
    }
    if (bridge.watcherRes) {
      try {
        bridge.watcherRes.writeHead(204);
        bridge.watcherRes.end();
      } catch {}
    }
    bridge.watcherRes = res;
    req.on("close", () => {
      if (bridge.watcherRes === res) {
        bridge.watcherRes = null;
        bridge.lastWatcherSeen = Date.now();
      }
    });
    return;
  }

  if (req.method === "POST" && urlPath === "/api/bridge/reply") {
    try {
      const body = await readBody(req);
      bridge.lastWatcherSeen = Date.now();
      const waiter = bridge.waiters.get(body.id);
      if (!waiter) {
        return sendJson(res, 404, { error: "No pending job with that id." });
      }
      clearTimeout(waiter.timer);
      bridge.waiters.delete(body.id);
      waiter.resolve({
        reply: body.reply || "Done.",
        feeling: body.feeling || "warm",
        thoughts: Array.isArray(body.thoughts) ? body.thoughts : [],
        actions: Array.isArray(body.actions) ? body.actions : [],
        mode: "bridge",
      });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === "POST" && urlPath === "/api/agent") {
    const wantsStream = String(req.headers["accept"] || "").includes("application/x-ndjson");
    let streamStarted = false;
    const writeNdjson = (obj) => {
      if (!streamStarted) {
        streamStarted = true;
        res.writeHead(200, {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
        });
      }
      res.write(`${JSON.stringify(obj)}\n`);
    };

    try {
      const body = await readBody(req);
      const headerKey = (req.headers["x-gemini-api-key"] || "").toString().trim();
      const apiKey = headerKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";

      if (!apiKey) {
        if (isBridgeConnected()) {
          const result = await runBridgeAgent({
            messages: body.messages,
            drawingDataUrl: body.drawingDataUrl,
            screenItems: body.screenItems,
          });
          if (wantsStream) {
            for (const t of result.thoughts || []) writeNdjson({ type: "thought", ...t });
            writeNdjson({ type: "reply", ...result });
            return res.end();
          }
          return sendJson(res, 200, result);
        }
        const demo = runDemoAgent({
          messages: body.messages,
          hasDrawing: Boolean(body.drawingDataUrl),
        });
        if (wantsStream) {
          for (const t of demo.thoughts || []) writeNdjson({ type: "thought", ...t });
          writeNdjson({ type: "reply", ...demo });
          return res.end();
        }
        return sendJson(res, 200, demo);
      }

      const result = await callGemini({
        messages: body.messages,
        drawingDataUrl: body.drawingDataUrl,
        attachments: body.attachments,
        screenItems: body.screenItems,
        apiKey,
        model: body.model || DEFAULT_MODEL,
        onEvent: wantsStream ? writeNdjson : null,
      });

      if (wantsStream) {
        writeNdjson({ type: "reply", ...result });
        return res.end();
      }
      return sendJson(res, 200, result);
    } catch (err) {
      console.error("[/api/agent]", err);
      if (wantsStream && streamStarted) {
        writeNdjson({ type: "error", error: err.message || "Agent error" });
        return res.end();
      }
      return sendJson(res, 500, { error: err.message || "Agent error" });
    }
  }

  if (req.method === "POST" && urlPath === "/api/image") {
    try {
      const body = await readBody(req);
      const headerKey = (req.headers["x-gemini-api-key"] || "").toString().trim();
      const apiKey = headerKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
      if (!apiKey) {
        return sendJson(res, 400, { error: "Gemini API key required for image generation." });
      }
      const dataUrl = await generateImageWithGemini(body.prompt || "Minimalist industrial design sketch", apiKey);
      return sendJson(res, 200, { dataUrl });
    } catch (err) {
      console.error("[/api/image]", err);
      return sendJson(res, 500, { error: err.message || "Image error" });
    }
  }

  if (req.method === "GET" && urlPath.startsWith("/bridge-media/")) {
    const fname = path.basename(urlPath);
    const full = path.join(BRIDGE_DIR, fname);
    if (!fs.existsSync(full)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(full).pipe(res);
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    return serveStatic(req, res);
  }

  res.writeHead(405);
  res.end("Method Not Allowed");
});

server.listen(PORT, () => {
  const mode =
    process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
      ? `Gemini API (${DEFAULT_MODEL})`
      : "Demo Mode (add GEMINI_API_KEY in .env or Setup)";
  console.log(`T-1 Tablet OS listening on http://localhost:${PORT} [${mode}]`);
});

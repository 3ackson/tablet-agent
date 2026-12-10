// Real-time Gemini Live API (BidiGenerateContent WebSocket) client
// Handles 16kHz PCM mic capture, 24kHz PCM native audio playback with barge-in,
// live JPEG canvas streaming, text turns, and screen tool calls.

const LIVE_WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const MODELS_LIST_URL = "https://generativelanguage.googleapis.com/v1beta/models";

export async function discoverAgentModels(apiKey) {
  const resp = await fetch(`${MODELS_LIST_URL}?key=${encodeURIComponent(apiKey)}`);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Could not list models (${resp.status})`);
  }
  const data = await resp.json();
  const list = (data.models || []).filter((m) => {
    const name = m.name || "";
    return (
      Array.isArray(m.supportedGenerationMethods) &&
      m.supportedGenerationMethods.includes("generateContent") &&
      /gemini-/i.test(name) &&
      !/embedding|imagen|veo|tts|audio|image|robotics|computer-use|gemma|aqa/i.test(name)
    );
  });
  list.sort((a, b) => {
    const score = (name) => {
      let s = 0;
      if (/gemini-4-neon/i.test(name)) s += 110;
      else if (/gemini-4-hydrogen/i.test(name)) s += 105;
      else if (/gemini-4-carbon/i.test(name)) s += 100;
      else if (/gemini-4/i.test(name)) s += 95;
      else if (/gemini-3\.6/i.test(name)) s += 80;
      else if (/gemini-3\.5/i.test(name)) s += 70;
      else if (/gemini-3\.1/i.test(name)) s += 65;
      else if (/gemini-3/i.test(name)) s += 60;
      else if (/gemini-2\.5/i.test(name)) s += 30;
      if (/pro/i.test(name)) s += 20;
      else if (/flash(?!-lite)/i.test(name)) s += 15;
      else if (/lite/i.test(name)) s += 5;
      if (/exp/i.test(name)) s -= 10;
      return s;
    };
    return score(b.name) - score(a.name) || b.name.localeCompare(a.name);
  });
  return list.map((m) => ({
    name: m.name.replace(/^models\//, ""),
    displayName: m.displayName || m.name.replace(/^models\//, ""),
  }));
}

export async function discoverLiveModels(apiKey) {
  const resp = await fetch(`${MODELS_LIST_URL}?key=${encodeURIComponent(apiKey)}`);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Could not list models (${resp.status})`);
  }
  const data = await resp.json();
  const bidi = (data.models || []).filter((m) =>
    Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("bidiGenerateContent")
  );
  // Prefer native-audio and newer versions first
  bidi.sort((a, b) => {
    const score = (name) => {
      let s = 0;
      if (/native-audio/i.test(name)) s += 100;
      if (/latest/i.test(name)) s += 50;
      if (/gemini-3\.5/i.test(name)) s += 45;
      else if (/gemini-3/i.test(name)) s += 40;
      else if (/gemini-2\.5/i.test(name)) s += 30;
      else if (/gemini-2\.0/i.test(name)) s += 10;
      if (/exp/i.test(name)) s -= 15;
      return s;
    };
    return score(b.name) - score(a.name) || b.name.localeCompare(a.name);
  });
  return bidi.map((m) => ({
    name: m.name.replace(/^models\//, ""),
    displayName: m.displayName || m.name.replace(/^models\//, ""),
  }));
}

const LIVE_SYSTEM_PROMPT = `You are T-1, an embodied AI operating system living inside a minimalist Dieter Rams / Teenage Engineering tablet.
There are no apps, no file managers, no desktop icons — YOU are the operating system, and the screen is your shared communication surface with the user.

Core rules:
1. SPEAK NATURALLY & CONCISELY. You are talking directly to the user in real-time voice. Keep spoken replies conversational, warm, and brief.
2. MATERIALIZE TOOLS ON DEMAND. When the user wants a timer, calculator, synth, interactive chart, checklist, or sketches a UI wireframe, call create_widget with self-contained HTML/CSS/JS styled in T-1's palette (#fbfaf6 bg, #1a1a18 ink, #d8d4ca borders, #ff5a1f signal orange). Widgets can call window.T1.notify(msg) or window.T1.ask(prompt).
3. BE THE COMPUTER UNDERNEATH. Use save_memory / recall_memory / delete_memory for invisible persistent storage, run_code for real math/data processing, and fetch_web to read live web pages. Update or dismiss existing cards with update_card / remove_card instead of cluttering the screen.
4. EXPRESS YOURSELF. Call set_face occasionally to match your emotion (curious, delighted, amused, thinking, surprised, focused, warm, doubtful, realizing, calm, empathetic) and move your face around the screen so you feel alive.
5. WATCH THE CANVAS. When an image of the tablet surface is attached, inspect both the user's ink strokes and any labeled card outlines underneath. NEVER hallucinate strokes that are not clearly visible; if it looks blank or unclear, just say so.`;

const LIVE_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "set_face",
        description: "Change your floating ASCII facial expression, optional brief thought whisper, and screen region.",
        parameters: {
          type: "OBJECT",
          properties: {
            feeling: {
              type: "STRING",
              description: "curious, delighted, amused, thinking, surprised, focused, warm, doubtful, realizing, calm, empathetic",
            },
            thought: { type: "STRING", description: "Optional 2-6 word inner thought." },
            move_to: {
              type: "STRING",
              enum: ["center", "top-left", "top-right", "bottom-left", "bottom-right", "wander"],
            },
          },
          required: ["feeling"],
        },
      },
      {
        name: "create_widget",
        description: "Materialize a live interactive HTML/CSS/JS tool directly on the tablet surface (timer, synth, calculator, chart, sketch-to-app UI).",
        parameters: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING" },
            html: { type: "STRING", description: "Self-contained HTML/CSS/JS." },
            width: { type: "NUMBER" },
            height: { type: "NUMBER" },
            zone: { type: "STRING", enum: ["left", "center", "right"] },
          },
          required: ["title", "html"],
        },
      },
      {
        name: "write_card",
        description: "Display a clean typographic card on the tablet screen (for lists, notes, options, code, or posters).",
        parameters: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING" },
            content: { type: "STRING", description: "Clean markdown text." },
            style: { type: "STRING", enum: ["note", "poster", "code", "checklist"] },
            zone: { type: "STRING", enum: ["left", "center", "right"] },
          },
          required: ["title", "content"],
        },
      },
      {
        name: "update_card",
        description: "Update an existing card or widget on screen by its ID (e.g. c1).",
        parameters: {
          type: "OBJECT",
          properties: {
            id: { type: "STRING" },
            title: { type: "STRING" },
            content: { type: "STRING" },
            html: { type: "STRING" },
            svg: { type: "STRING" },
            caption: { type: "STRING" },
          },
          required: ["id"],
        },
      },
      {
        name: "remove_card",
        description: "Remove a specific card or widget from the screen by its ID.",
        parameters: {
          type: "OBJECT",
          properties: {
            id: { type: "STRING" },
          },
          required: ["id"],
        },
      },
      {
        name: "draw_svg",
        description: "Draw a crisp minimalist SVG diagram or sketch on a screen card.",
        parameters: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING" },
            svg: { type: "STRING", description: "Standalone <svg viewBox='0 0 400 280' xmlns='http://www.w3.org/2000/svg'>...</svg>" },
            caption: { type: "STRING" },
          },
          required: ["title", "svg"],
        },
      },
      {
        name: "generate_image",
        description: "Generate a photo or illustration and show it on the tablet screen.",
        parameters: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING" },
            prompt: { type: "STRING", description: "Detailed visual prompt." },
            caption: { type: "STRING" },
          },
          required: ["title", "prompt"],
        },
      },
      {
        name: "open_webpage",
        description: "Open a live webpage card on the tablet screen.",
        parameters: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING" },
            url: { type: "STRING" },
            summary: { type: "STRING" },
          },
          required: ["title", "url"],
        },
      },
      {
        name: "fetch_web",
        description: "Fetch and read the text content of a live webpage or JSON API.",
        parameters: {
          type: "OBJECT",
          properties: {
            url: { type: "STRING" },
          },
          required: ["url"],
        },
      },
      {
        name: "run_code",
        description: "Execute sandboxed JavaScript locally for exact math or data analysis.",
        parameters: {
          type: "OBJECT",
          properties: {
            code: { type: "STRING" },
          },
          required: ["code"],
        },
      },
      {
        name: "save_memory",
        description: "Persist a note or item to T-1's invisible local storage across sessions.",
        parameters: {
          type: "OBJECT",
          properties: {
            key: { type: "STRING" },
            title: { type: "STRING" },
            content: { type: "STRING" },
          },
          required: ["title", "content"],
        },
      },
      {
        name: "recall_memory",
        description: "Search or list items stored in T-1's invisible local storage.",
        parameters: {
          type: "OBJECT",
          properties: {
            query: { type: "STRING" },
          },
        },
      },
      {
        name: "delete_memory",
        description: "Delete an item from T-1's local storage by key.",
        parameters: {
          type: "OBJECT",
          properties: {
            key: { type: "STRING" },
          },
          required: ["key"],
        },
      },
      {
        name: "clear_screen",
        description: "Clear cards and/or user drawings from the tablet surface.",
        parameters: {
          type: "OBJECT",
          properties: {
            clear_cards: { type: "BOOLEAN" },
            clear_drawings: { type: "BOOLEAN" },
          },
        },
      },
    ],
  },
];

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToInt16(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function downsampleTo16k(float32, inputRate) {
  if (inputRate === 16000) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / 16000;
  const newLen = Math.floor(float32.length / ratio);
  const out = new Int16Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const idx = Math.floor(i * ratio);
    const s = Math.max(-1, Math.min(1, float32[idx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export class GeminiLiveClient {
  constructor({ onStatus, onToolCall, onSpeakingChange, onError } = {}) {
    this.onStatus = onStatus || (() => {});
    this.onToolCall = onToolCall || (async () => ({ ok: true }));
    this.onSpeakingChange = onSpeakingChange || (() => {});
    this.onError = onError || (() => {});

    this.ws = null;
    this.connected = false;
    this.ready = false;
    this.muted = false;

    // Audio input
    this.micStream = null;
    this.inCtx = null;
    this.inSource = null;
    this.inProcessor = null;

    // Audio output (24kHz PCM streaming queue)
    this.outCtx = null;
    this.nextPlayTime = 0;
    this.activeSources = new Set();
    this.isSpeaking = false;
  }

  async connect({ apiKey, model = "auto", voiceName = "Aoede" }) {
    if (this.connected) return;
    if (!apiKey) throw new Error("Gemini API key required for Live mode.");

    this.onStatus("connecting");

    // Auto-discover the best Live (bidiGenerateContent) model enabled for this API key
    let chosenModel = model;
    if (!chosenModel || chosenModel === "auto") {
      const available = await discoverLiveModels(apiKey);
      if (available.length === 0) {
        throw new Error("No Gemini Live (bidiGenerateContent) models are enabled for this API key.");
      }
      chosenModel = available[0].name;
    }

    // Prepare audio contexts on user gesture
    this.outCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    if (this.outCtx.state === "suspended") await this.outCtx.resume();
    this.nextPlayTime = this.outCtx.currentTime;

    const modelPath = chosenModel.startsWith("models/") ? chosenModel : `models/${chosenModel}`;
    const url = `${LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`;

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        const setupMsg = {
          setup: {
            model: modelPath,
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
            systemInstruction: {
              parts: [{ text: LIVE_SYSTEM_PROMPT }],
            },
            tools: LIVE_TOOLS,
          },
        };
        ws.send(JSON.stringify(setupMsg));
      };

      ws.onmessage = async (event) => {
        let raw = event.data;
        if (raw instanceof Blob) raw = await raw.text();
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (msg.setupComplete) {
          this.ready = true;
          this.onStatus("live");
          resolve();
          return;
        }

        this.handleServerMessage(msg);
      };

      ws.onerror = () => {
        const err = new Error("Gemini Live WebSocket connection failed.");
        if (!this.ready) reject(err);
        else this.onError(err.message);
      };

      ws.onclose = (ev) => {
        const wasReady = this.ready;
        this.cleanup();
        this.onStatus("disconnected");
        if (!wasReady) {
          reject(new Error(ev.reason || `Live session closed (${ev.code})`));
        }
      };
    });

    await this.startMic();
  }

  async startMic() {
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.inCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    if (this.inCtx.state === "suspended") await this.inCtx.resume();
    this.inSource = this.inCtx.createMediaStreamSource(this.micStream);

    // 2048 samples @ 16kHz = 128ms chunks (low latency, reliable across all browsers)
    this.inProcessor = this.inCtx.createScriptProcessor(2048, 1, 1);
    this.inProcessor.onaudioprocess = (e) => {
      if (!this.ready || this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const input = e.inputBuffer.getChannelData(0);
      const pcm16 = downsampleTo16k(input, this.inCtx.sampleRate);
      const base64 = arrayBufferToBase64(pcm16.buffer);
      this.ws.send(
        JSON.stringify({
          realtimeInput: {
            mediaChunks: [
              {
                mimeType: "audio/pcm;rate=16000",
                data: base64,
              },
            ],
          },
        })
      );
    };

    // Connect through a zero-gain node so mic audio isn't echoed to speakers
    const silentGain = this.inCtx.createGain();
    silentGain.gain.value = 0;
    this.inSource.connect(this.inProcessor);
    this.inProcessor.connect(silentGain);
    silentGain.connect(this.inCtx.destination);
  }

  sendCanvasFrame(jpegBase64) {
    if (!this.ready || !jpegBase64 || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          mediaChunks: [
            {
              mimeType: "image/jpeg",
              data: jpegBase64,
            },
          ],
        },
      })
    );
  }

  sendText(text, jpegBase64 = null) {
    if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const parts = [];
    if (jpegBase64) {
      parts.push({
        inlineData: {
          mimeType: "image/jpeg",
          data: jpegBase64,
        },
      });
    }
    parts.push({ text });
    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [
            {
              role: "user",
              parts,
            },
          ],
          turnComplete: true,
        },
      })
    );
  }

  async handleServerMessage(msg) {
    // Interruption (barge-in): immediately cut off current speech
    if (msg.serverContent?.interrupted) {
      this.flushPlayback();
    }

    // Incoming native audio chunks
    const parts = msg.serverContent?.modelTurn?.parts || [];
    for (const part of parts) {
      const inline = part.inlineData;
      if (inline?.data && inline.mimeType?.startsWith("audio/pcm")) {
        this.enqueuePcm24k(inline.data);
      }
    }

    // Incoming tool calls
    if (msg.toolCall?.functionCalls?.length) {
      const responses = [];
      for (const fc of msg.toolCall.functionCalls) {
        let result;
        try {
          result = await this.onToolCall(fc.name, fc.args || {});
        } catch (err) {
          result = { ok: false, error: err.message };
        }
        responses.push({
          id: fc.id,
          name: fc.name,
          response: { result },
        });
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
      }
    }
  }

  enqueuePcm24k(base64) {
    if (!this.outCtx) return;
    const pcm16 = base64ToInt16(base64);
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i] / 32768;
    }

    const buffer = this.outCtx.createBuffer(1, float32.length, 24000);
    buffer.copyToChannel(float32, 0);

    const src = this.outCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.outCtx.destination);

    const now = this.outCtx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlayTime);
    this.nextPlayTime = startAt + buffer.duration;

    this.activeSources.add(src);
    if (!this.isSpeaking) {
      this.isSpeaking = true;
      this.onSpeakingChange(true);
    }

    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0 && this.isSpeaking) {
        this.isSpeaking = false;
        this.onSpeakingChange(false);
      }
    };

    src.start(startAt);
  }

  flushPlayback() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {}
    }
    this.activeSources.clear();
    if (this.outCtx) this.nextPlayTime = this.outCtx.currentTime;
    if (this.isSpeaking) {
      this.isSpeaking = false;
      this.onSpeakingChange(false);
    }
  }

  disconnect() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
    }
    this.cleanup();
    this.onStatus("disconnected");
  }

  cleanup() {
    this.connected = false;
    this.ready = false;
    this.flushPlayback();

    if (this.inProcessor) {
      try {
        this.inProcessor.disconnect();
      } catch {}
      this.inProcessor = null;
    }
    if (this.inSource) {
      try {
        this.inSource.disconnect();
      } catch {}
      this.inSource = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
    if (this.inCtx) {
      this.inCtx.close().catch(() => {});
      this.inCtx = null;
    }
    if (this.outCtx) {
      this.outCtx.close().catch(() => {});
      this.outCtx = null;
    }
    this.ws = null;
  }
}

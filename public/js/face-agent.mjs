import {
  faceForFeeling,
  replyFacesFor,
  IDLE_FACES,
  THINKING_FRAMES,
  LISTENING_FRAMES,
  BLINK_FACE,
  GLANCE_LEFT,
  GLANCE_RIGHT,
  POKE_FACES,
} from "./thought-faces.mjs";

export class FloatingFaceAgent {
  constructor({ entityEl, glyphEl, thoughtsEl, containerEl, onStateChange }) {
    this.entityEl = entityEl;
    this.glyphEl = glyphEl;
    this.thoughtsEl = thoughtsEl;
    this.containerEl = containerEl;
    this.onStateChange = onStateChange || (() => {});

    // Physics state (center-based coordinates in container space)
    this.x = 300;
    this.y = 220;
    this.vx = 0;
    this.vy = 0;
    this.targetX = 300;
    this.targetY = 220;
    this.dragging = false;
    this.dragOffsetX = 0;
    this.dragOffsetY = 0;
    this.dragMoved = false;

    // Expression & state machine
    this.state = "idle"; // idle | listening | thinking | speaking | watching
    this.currentFaces = [...IDLE_FACES];
    this.frameIndex = 0;
    this.animTimer = null;
    this.wanderTimer = null;
    this.blinkTimer = null;
    this.thoughtQueue = [];
    this.thoughtTimer = null;
    this.pokeIndex = 0;
    this.lastWatchAt = 0;

    this.initPosition();
    this.bindPointerInteraction();
    this.startPhysicsLoop();
    this.scheduleWander();
    this.scheduleBlink();
  }

  getBounds() {
    const rect = this.containerEl.getBoundingClientRect();
    const padX = Math.max(96, this.entityEl.offsetWidth / 2 + 24);
    const padTop = 76;
    const padBottom = 128;
    return {
      minX: padX,
      maxX: Math.max(padX, rect.width - padX),
      minY: padTop,
      maxY: Math.max(padTop, rect.height - padBottom),
      width: rect.width,
      height: rect.height,
    };
  }

  clampTarget(x, y) {
    const b = this.getBounds();
    return {
      x: Math.min(b.maxX, Math.max(b.minX, x)),
      y: Math.min(b.maxY, Math.max(b.minY, y)),
    };
  }

  initPosition() {
    const b = this.getBounds();
    this.x = b.width * 0.5;
    this.y = b.height * 0.42;
    this.targetX = this.x;
    this.targetY = this.y;
  }

  setState(newState, feeling = null) {
    this.state = newState;
    this.entityEl.dataset.state = newState;
    this.onStateChange(newState);

    clearInterval(this.animTimer);
    this.animTimer = null;

    if (newState === "listening") {
      this.frameIndex = 0;
      this.setGlyph(LISTENING_FRAMES[0]);
      this.animTimer = setInterval(() => {
        this.frameIndex = (this.frameIndex + 1) % LISTENING_FRAMES.length;
        this.setGlyph(LISTENING_FRAMES[this.frameIndex]);
      }, 420);
      return;
    }

    if (newState === "thinking") {
      this.frameIndex = 0;
      this.setGlyph(THINKING_FRAMES[0]);
      this.animTimer = setInterval(() => {
        this.frameIndex = (this.frameIndex + 1) % THINKING_FRAMES.length;
        this.setGlyph(THINKING_FRAMES[this.frameIndex]);
      }, 360);
      return;
    }

    if (newState === "speaking") {
      this.currentFaces = replyFacesFor(feeling);
      this.frameIndex = 0;
      this.setGlyph(this.currentFaces[0]);
      this.animTimer = setInterval(() => {
        this.frameIndex = (this.frameIndex + 1) % this.currentFaces.length;
        this.setGlyph(this.currentFaces[this.frameIndex]);
      }, 240);
      return;
    }

    if (newState === "watching") {
      this.setGlyph(faceForFeeling("curious") || "(o.o)");
      return;
    }

    // Idle
    if (feeling) {
      const f = faceForFeeling(feeling);
      this.currentFaces = f ? [f, "(o_o)"] : [...IDLE_FACES];
    }
    this.setGlyph(this.currentFaces[0]);
  }

  setExpression(feeling) {
    const face = faceForFeeling(feeling);
    if (face) {
      this.currentFaces = [face, "(o_o)"];
      this.setGlyph(face);
    }
  }

  setGlyph(str) {
    this.glyphEl.textContent = str;
  }

  moveToRegion(region = "wander", avoidRects = []) {
    const b = this.getBounds();
    const map = {
      center: [b.width * 0.5, b.height * 0.42],
      "top-left": [b.minX + 20, b.minY + 18],
      "top-right": [b.maxX - 20, b.minY + 18],
      "bottom-left": [b.minX + 20, b.maxY - 24],
      "bottom-right": [b.maxX - 20, b.maxY - 24],
    };

    if (map[region]) {
      const [tx, ty] = map[region];
      const clamped = this.clampTarget(tx, ty);
      this.targetX = clamped.x;
      this.targetY = clamped.y;
      return;
    }

    // Wander to a pleasant spot that avoids cards when possible
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < 12; i++) {
      const cx = b.minX + Math.random() * (b.maxX - b.minX);
      const cy = b.minY + Math.random() * (b.maxY - b.minY);
      let minDist = Infinity;
      for (const r of avoidRects) {
        const rx = Math.max(r.left, Math.min(cx, r.right));
        const ry = Math.max(r.top, Math.min(cy, r.bottom));
        const d = Math.hypot(cx - rx, cy - ry);
        if (d < minDist) minDist = d;
      }
      const moveDist = Math.hypot(cx - this.x, cy - this.y);
      const score = (avoidRects.length ? Math.min(minDist, 160) : 100) + Math.min(moveDist, 220) * 0.2;
      if (score > bestScore) {
        bestScore = score;
        best = { x: cx, y: cy };
      }
    }
    if (best) {
      const clamped = this.clampTarget(best.x, best.y);
      this.targetX = clamped.x;
      this.targetY = clamped.y;
    }
  }

  // Called while the user draws on the canvas so the face watches curiously
  watchPoint(px, py) {
    if (this.dragging || this.state === "thinking" || this.state === "speaking") return;
    const now = performance.now();
    if (now - this.lastWatchAt < 180) return;
    this.lastWatchAt = now;

    // Glance left or right toward the drawing tip
    const dx = px - this.x;
    this.setGlyph(dx < -25 ? GLANCE_LEFT : dx > 25 ? GLANCE_RIGHT : "(o.o)");

    // Keep a respectful distance (~160px) so we don't block the user's pen
    const dist = Math.hypot(px - this.x, py - this.y);
    if (dist < 130) {
      const angle = Math.atan2(this.y - py, this.x - px);
      const escape = this.clampTarget(px + Math.cos(angle) * 190, py + Math.sin(angle) * 160);
      this.targetX = escape.x;
      this.targetY = escape.y;
    } else if (dist > 340) {
      const approach = this.clampTarget(px + (this.x > px ? 170 : -170), Math.max(90, py - 80));
      this.targetX = approach.x;
      this.targetY = approach.y;
    }
  }

  queueThoughts(thoughts = []) {
    if (!Array.isArray(thoughts) || thoughts.length === 0) return;
    for (const t of thoughts) {
      if (!t?.text) continue;
      this.thoughtQueue.push({
        face: faceForFeeling(t.feeling) || "(-_-)",
        text: t.text,
      });
    }
    if (this.thoughtQueue.length > 6) {
      this.thoughtQueue = this.thoughtQueue.slice(-6);
    }
    if (!this.thoughtTimer) this.showNextThought();
  }

  showNextThought() {
    const next = this.thoughtQueue.shift();
    if (!next) {
      this.thoughtTimer = null;
      if (this.state !== "thinking" && this.thoughtsEl.childElementCount > 0) {
        setTimeout(() => {
          if (!this.thoughtTimer && this.state !== "thinking") {
            this.thoughtsEl.classList.add("done");
            setTimeout(() => {
              if (!this.thoughtTimer && this.state !== "thinking") this.clearThoughts();
            }, 300);
          }
        }, 1200);
      }
      return;
    }

    // Pause generic thinking spinner so each thought's facial expression shines through
    if (this.state === "thinking" && this.animTimer) {
      clearInterval(this.animTimer);
      this.animTimer = null;
    }

    this.thoughtsEl.classList.remove("done");
    this.setGlyph(next.face);
    const p = document.createElement("p");
    p.textContent = next.text;
    this.thoughtsEl.append(p);
    while (this.thoughtsEl.childElementCount > 3) {
      this.thoughtsEl.firstElementChild.remove();
    }

    const dwell = Math.min(2000, Math.max(700, next.text.length * 32));
    this.thoughtTimer = setTimeout(() => this.showNextThought(), dwell);
  }

  async finishThoughts() {
    await new Promise((resolve) => {
      const check = () => (this.thoughtTimer ? setTimeout(check, 60) : resolve());
      check();
    });
    if (this.thoughtsEl.childElementCount === 0) return;
    this.thoughtsEl.classList.add("done");
    await new Promise((resolve) => setTimeout(resolve, 320));
    this.clearThoughts();
  }

  clearThoughts() {
    this.thoughtQueue = [];
    clearTimeout(this.thoughtTimer);
    this.thoughtTimer = null;
    this.thoughtsEl.replaceChildren();
    this.thoughtsEl.classList.remove("done");
  }

  getCardRects() {
    const cRect = this.containerEl.getBoundingClientRect();
    return [...this.containerEl.querySelectorAll(".screen-card")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left - cRect.left,
        right: r.right - cRect.left,
        top: r.top - cRect.top,
        bottom: r.bottom - cRect.top,
      };
    });
  }

  scheduleWander() {
    const delay = 4800 + Math.random() * 4500;
    this.wanderTimer = setTimeout(() => {
      if (this.state === "idle" && !this.dragging && performance.now() - this.lastWatchAt > 2500) {
        this.moveToRegion("wander", this.getCardRects());
      }
      this.scheduleWander();
    }, delay);
  }

  scheduleBlink() {
    const delay = 2600 + Math.random() * 3800;
    this.blinkTimer = setTimeout(() => {
      if (this.state === "idle" && !this.dragging && performance.now() - this.lastWatchAt > 1200) {
        const prev = this.glyphEl.textContent;
        this.setGlyph(BLINK_FACE);
        setTimeout(() => {
          if (this.state === "idle") this.setGlyph(prev || this.currentFaces[0]);
        }, 140);
      }
      this.scheduleBlink();
    }, delay);
  }

  bindPointerInteraction() {
    let startX = 0;
    let startY = 0;

    this.entityEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      this.dragging = true;
      this.dragMoved = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = this.containerEl.getBoundingClientRect();
      this.dragOffsetX = this.x - (e.clientX - rect.left);
      this.dragOffsetY = this.y - (e.clientY - rect.top);
      this.entityEl.setPointerCapture(e.pointerId);
      this.setGlyph("(O_O)");
    });

    this.entityEl.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 6) {
        this.dragMoved = true;
      }
      const rect = this.containerEl.getBoundingClientRect();
      const nx = e.clientX - rect.left + this.dragOffsetX;
      const ny = e.clientY - rect.top + this.dragOffsetY;
      const clamped = this.clampTarget(nx, ny);
      this.vx = (clamped.x - this.x) * 0.45;
      this.vy = (clamped.y - this.y) * 0.45;
      this.x = clamped.x;
      this.y = clamped.y;
      this.targetX = clamped.x;
      this.targetY = clamped.y;
    });

    const endDrag = () => {
      if (!this.dragging) return;
      this.dragging = false;
      if (!this.dragMoved) {
        // Gentle poke reaction
        const face = POKE_FACES[this.pokeIndex % POKE_FACES.length];
        this.pokeIndex++;
        this.setGlyph(face);
        this.vy = -6; // playful tiny hop
        setTimeout(() => {
          if (this.state === "idle") this.setGlyph(this.currentFaces[0]);
        }, 900);
      } else {
        // Settle with slight throw momentum
        const settled = this.clampTarget(this.x + this.vx * 5, this.y + this.vy * 5);
        this.targetX = settled.x;
        this.targetY = settled.y;
        if (this.state === "idle") this.setGlyph(this.currentFaces[0]);
      }
    };

    this.entityEl.addEventListener("pointerup", endDrag);
    this.entityEl.addEventListener("pointercancel", endDrag);

    window.addEventListener("resize", () => {
      const c = this.clampTarget(this.targetX, this.targetY);
      this.targetX = c.x;
      this.targetY = c.y;
    });
  }

  startPhysicsLoop() {
    const stiffness = 0.045;
    const damping = 0.82;

    const tick = (t) => {
      if (!this.dragging) {
        // Subtle organic hover bob
        const bobY = Math.sin(t * 0.0022) * 4.5;
        const bobX = Math.cos(t * 0.0014) * 2.5;
        const ax = (this.targetX + bobX - this.x) * stiffness;
        const ay = (this.targetY + bobY - this.y) * stiffness;
        this.vx = (this.vx + ax) * damping;
        this.vy = (this.vy + ay) * damping;
        this.x += this.vx;
        this.y += this.vy;
      }

      const w = this.entityEl.offsetWidth || 160;
      const h = this.entityEl.offsetHeight || 64;
      const tilt = Math.max(-7, Math.min(7, this.vx * 0.65));
      this.entityEl.style.transform = `translate3d(${(this.x - w / 2).toFixed(1)}px, ${(
        this.y - h / 2
      ).toFixed(1)}px, 0) rotate(${tilt.toFixed(2)}deg)`;

      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  }
}

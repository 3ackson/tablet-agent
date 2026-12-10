export class InkCanvas {
  constructor(canvasEl, { onStrokeStart, onStrokeMove, onStrokeEnd, onChange } = {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.onStrokeStart = onStrokeStart || (() => {});
    this.onStrokeMove = onStrokeMove || (() => {});
    this.onStrokeEnd = onStrokeEnd || (() => {});
    this.onChange = onChange || (() => {});

    this.tool = "pen"; // pen | highlighter | eraser
    this.color = "#1a1a18";
    this.strokes = [];
    this.activeStroke = null;
    this.strokeVersion = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.resize();
    this.bindEvents();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.redraw();
  }

  setTool(tool, color) {
    this.tool = tool;
    if (color) this.color = color;
  }

  hasInk() {
    return this.strokes.length > 0;
  }

  undo() {
    if (this.strokes.length === 0) return;
    this.strokes.pop();
    this.redraw();
    this.onChange(this.hasInk());
  }

  clear() {
    if (this.strokes.length === 0) return;
    this.strokes = [];
    this.redraw();
    this.onChange(false);
  }

  bindEvents() {
    const getPoint = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        p: e.pressure && e.pressure > 0 ? e.pressure : 0.5,
      };
    };

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      this.canvas.setPointerCapture(e.pointerId);
      const pt = getPoint(e);
      const baseWidth = this.tool === "highlighter" ? 18 : this.tool === "eraser" ? 22 : 3.4;
      this.activeStroke = {
        tool: this.tool,
        color: this.color,
        width: baseWidth,
        points: [pt],
      };
      this.strokes.push(this.activeStroke);
      this.drawDot(this.activeStroke, pt);
      this.onStrokeStart();
      this.onStrokeMove(pt.x, pt.y);
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.activeStroke) return;
      const pt = getPoint(e);
      const pts = this.activeStroke.points;
      const prev = pts[pts.length - 1];
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1.5) return;
      pts.push(pt);
      this.drawSegment(this.activeStroke, prev, pt);
      this.onStrokeMove(pt.x, pt.y);
    });

    const finish = () => {
      if (!this.activeStroke) return;
      this.activeStroke = null;
      this.strokeVersion++;
      this.onChange(this.hasInk());
      this.onStrokeEnd(this.strokeVersion);
    };

    this.canvas.addEventListener("pointerup", finish);
    this.canvas.addEventListener("pointercancel", finish);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.canvas);
  }

  applyStyle(stroke, pressure = 0.5) {
    const ctx = this.ctx;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (stroke.tool === "eraser") {
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "rgba(0,0,0,1)";
      ctx.lineWidth = stroke.width;
    } else if (stroke.tool === "highlighter") {
      ctx.globalCompositeOperation = "multiply";
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width * (0.65 + pressure * 0.75);
    }
  }

  drawDot(stroke, pt) {
    const ctx = this.ctx;
    ctx.save();
    this.applyStyle(stroke, pt.p);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x + 0.1, pt.y + 0.1);
    ctx.stroke();
    ctx.restore();
  }

  drawSegment(stroke, from, to) {
    const ctx = this.ctx;
    ctx.save();
    this.applyStyle(stroke, to.p);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  }

  redraw() {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();

    for (const stroke of this.strokes) {
      if (stroke.points.length === 1) {
        this.drawDot(stroke, stroke.points[0]);
        continue;
      }
      for (let i = 1; i < stroke.points.length; i++) {
        this.drawSegment(stroke, stroke.points[i - 1], stroke.points[i]);
      }
    }
  }

  // Export crisp paper-backed image for multimodal vision (includes card layout boxes under ink)
  exportDataUrl(mimeType = "image/jpeg", quality = 0.78, maxDim = 768, cardSnapshots = []) {
    if (!this.hasInk()) return null;
    const out = document.createElement("canvas");
    const scale = Math.min(1, maxDim / Math.max(this.canvas.width, this.canvas.height));
    out.width = Math.max(1, Math.round(this.canvas.width * scale));
    out.height = Math.max(1, Math.round(this.canvas.height * scale));
    const octx = out.getContext("2d");
    octx.fillStyle = "#f5f3ec";
    octx.fillRect(0, 0, out.width, out.height);

    // Draw spatial card footprints underneath ink so the agent sees which card was circled or pointed at
    if (Array.isArray(cardSnapshots) && cardSnapshots.length > 0) {
      const cssW = this.canvas.width / this.dpr;
      const cssH = this.canvas.height / this.dpr;
      const sx = out.width / cssW;
      const sy = out.height / cssH;
      octx.save();
      octx.font = `${Math.max(10, Math.round(11 * sx))}px monospace`;
      for (const c of cardSnapshots) {
        const x = c.left * sx;
        const y = c.top * sy;
        const w = c.width * sx;
        const h = c.height * sy;
        octx.fillStyle = "rgba(251, 250, 246, 0.92)";
        octx.strokeStyle = "#b5b0a4";
        octx.lineWidth = 1.5;
        octx.fillRect(x, y, w, h);
        octx.strokeRect(x, y, w, h);
        octx.fillStyle = "#706d65";
        octx.fillText(`[${c.id}] ${String(c.title || c.type).toUpperCase().slice(0, 28)}`, x + 6, y + 14);
      }
      octx.restore();
    }

    octx.drawImage(this.canvas, 0, 0, out.width, out.height);
    return out.toDataURL(mimeType, quality);
  }

  exportJpegBase64(cardSnapshots = []) {
    const url = this.exportDataUrl("image/jpeg", 0.78, 768, cardSnapshots);
    return url ? url.split(",")[1] : null;
  }
}

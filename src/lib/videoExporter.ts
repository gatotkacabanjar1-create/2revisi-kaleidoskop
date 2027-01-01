import {
  ASSETS,
  BANJAR_DISTRICTS,
  JABAR_BANJAR_COORDS,
  MACRO_INDICATORS,
  PILLARS,
  SUMMARY_METRICS,
  SceneCue,
  SceneItem,
  buildSubtitleChunks,
  formatRupiahFull,
  getPillarById,
  resolveSceneCues,
} from "../data/kaleidoskopData";
import {
  AcousticPreset,
  INTER_SCENE_PAUSE_SEC,
  getPlaybackRateForMode,
  SCENE_TRANSITION_SEC,
  estimateLocalSpeechDuration,
  MaleVoiceId,
  audioEngine,
  getBroadcastDspParams,
  stripTrailingWavMetadata,
  trimAudioBufferSilence,
} from "./audioEngine";
import type { AspectMode } from "../components/CinemaStage";

export interface ExportProgress {
  phase: "assets" | "audio" | "recording" | "converting" | "done" | "error";
  label: string;
  pct: number;
  voiceCount?: number;
  totalScenes?: number;
  downloadUrl?: string;
  filename?: string;
  format?: "mp4";
  sizeMb?: string;
  lockedSummary?: string;
}

interface ExportOptions {
  scenes: SceneItem[];
  customNarrations: Record<string, string>;
  aspectMode: AspectMode;
  voiceId: MaleVoiceId;
  preset: AcousticPreset;
  includeMusic: boolean;
  includeSubtitles: boolean;
  durationMode?: "6m" | "3m";
  signal: AbortSignal;
  onProgress: (p: ExportProgress) => void;
}

interface PointerRect {
  x: number;
  y: number;
  w: number;
  h: number;
  align?: "corner" | "left-badge" | "top" | "center";
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Draws text scaled down proportionally in font-size (no horizontal squishing or edge clipping). */
function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  fontStyleWeight: string,
  fontFamily: string,
  maxSize: number,
  minSize = 11
): void {
  let sz = maxSize;
  ctx.font = `${fontStyleWeight} ${sz}px ${fontFamily}`;
  const safeMax = Math.max(24, maxWidth);
  while (sz > minSize && ctx.measureText(text).width > safeMax) {
    sz -= 1;
    ctx.font = `${fontStyleWeight} ${sz}px ${fontFamily}`;
  }
  ctx.fillText(text, x, y, safeMax);
}

const PHOTO_BRIGHT_FILTER = "brightness(1.16) contrast(1.06) saturate(1.14)";

function drawFeatheredRightPhoto(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  img: HTMLImageElement | undefined,
  widthFrac: number,
  opts: {
    zoom?: number;
    cropRightPct?: number;
    contain?: boolean;
    focusY?: number;
    blurBackdrop?: boolean;
  } = {}
) {
  if (!img || !img.complete || img.naturalWidth === 0) return;
  const rx = Math.round(W * (1 - widthFrac));
  const rw = W - rx;

  // Render onto an offscreen canvas so alpha feathering masks smoothly over the royal blue background
  const off = document.createElement("canvas");
  off.width = rw;
  off.height = H;
  const octx = off.getContext("2d");
  if (!octx) return;

  const keepRatio = opts.cropRightPct ? (100 - opts.cropRightPct) / 100 : 1;
  const sw = img.naturalWidth * keepRatio;
  const sh = img.naturalHeight;
  const srcRatio = sw / sh;
  const boxRatio = rw / H;

  if (opts.blurBackdrop) {
    octx.save();
    octx.globalAlpha = 0.52;
    octx.filter = "blur(22px) brightness(1.16)";
    const bgScale = Math.max(rw / img.naturalWidth, H / img.naturalHeight) * 1.12;
    octx.drawImage(
      img,
      (rw - img.naturalWidth * bgScale) / 2,
      (H - img.naturalHeight * bgScale) / 2,
      img.naturalWidth * bgScale,
      img.naturalHeight * bgScale
    );
    octx.restore();
  }

  let dw = rw;
  let dh = H;
  const zoom = opts.zoom ?? 1;
  if (opts.contain) {
    if (srcRatio > boxRatio) {
      dw = rw;
      dh = dw / srcRatio;
    } else {
      dh = H;
      dw = dh * srcRatio;
    }
  } else {
    if (srcRatio > boxRatio) {
      dh = H * zoom;
      dw = dh * srcRatio;
    } else {
      dw = rw * zoom;
      dh = dw / srcRatio;
    }
  }
  const dx = opts.contain ? rw - dw : (rw - dw) / 2;
  const focusY = opts.focusY ?? 0.25;
  const dy = (H - dh) * focusY;

  octx.save();
  octx.filter = PHOTO_BRIGHT_FILTER;
  octx.drawImage(img, 0, 0, sw, sh, dx, dy, dw, dh);
  octx.filter = "none";
  octx.restore();

  // Soft royal-blue edge shading
  const shadeL = octx.createLinearGradient(0, 0, rw * 0.44, 0);
  shadeL.addColorStop(0, "rgba(4, 33, 100, 0.78)");
  shadeL.addColorStop(0.55, "rgba(7, 52, 148, 0.16)");
  shadeL.addColorStop(1, "rgba(7, 52, 148, 0)");
  octx.fillStyle = shadeL;
  octx.fillRect(0, 0, rw, H);

  // Horizontal alpha feather mask on the left 28%
  octx.globalCompositeOperation = "destination-in";
  const mask = octx.createLinearGradient(0, 0, rw * 0.32, 0);
  mask.addColorStop(0, "rgba(0,0,0,0)");
  mask.addColorStop(0.45, "rgba(0,0,0,0.42)");
  mask.addColorStop(1, "rgba(0,0,0,1)");
  octx.fillStyle = mask;
  octx.fillRect(0, 0, rw, H);

  ctx.drawImage(off, rx, 0);
}

function drawTwoLandmarkBackdrop(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  imgA: HTMLImageElement | undefined,
  imgB: HTMLImageElement | undefined,
  layout: "top-pair" | "right-stack",
  opts: { heightFrac?: number; widthFrac?: number; focusYA?: number; focusYB?: number } = {}
) {
  const wf = opts.widthFrac ?? (layout === "top-pair" ? 0.68 : 0.6);
  const hf = opts.heightFrac ?? (layout === "top-pair" ? 0.6 : 1.0);
  const bw = Math.round(W * wf);
  const bh = Math.round(H * hf);
  const bx = W - bw;

  const off = document.createElement("canvas");
  off.width = bw;
  off.height = bh;
  const octx = off.getContext("2d");
  if (!octx) return;

  const renderFeatheredSlot = (
    img: HTMLImageElement | undefined,
    swBox: number,
    shBox: number,
    focusY: number,
    maskSide: "right-fade" | "left-fade" | "bottom-fade" | "top-fade"
  ): HTMLCanvasElement | null => {
    if (!img || !img.complete || img.naturalWidth === 0) return null;
    const sc = document.createElement("canvas");
    sc.width = swBox;
    sc.height = shBox;
    const sctx = sc.getContext("2d");
    if (!sctx) return null;

    const srcR = img.naturalWidth / img.naturalHeight;
    const dstR = swBox / shBox;
    let dw = swBox;
    let dh = shBox;
    if (srcR > dstR) {
      dh = shBox;
      dw = dh * srcR;
    } else {
      dw = swBox;
      dh = dw / srcR;
    }
    const dx = (swBox - dw) / 2;
    const dy = (shBox - dh) * focusY;
    sctx.filter = PHOTO_BRIGHT_FILTER;
    sctx.drawImage(img, dx, dy, dw, dh);
    sctx.filter = "none";

    // Seamless inner alpha cross-fade mask so the two photos melt softly with ZERO hard seam!
    sctx.globalCompositeOperation = "destination-in";
    if (maskSide === "right-fade") {
      const m = sctx.createLinearGradient(swBox * 0.56, 0, swBox, 0);
      m.addColorStop(0, "rgba(0,0,0,1)");
      m.addColorStop(1, "rgba(0,0,0,0)");
      sctx.fillStyle = m;
      sctx.fillRect(0, 0, swBox, shBox);
    } else if (maskSide === "left-fade") {
      const m = sctx.createLinearGradient(0, 0, swBox * 0.44, 0);
      m.addColorStop(0, "rgba(0,0,0,0)");
      m.addColorStop(1, "rgba(0,0,0,1)");
      sctx.fillStyle = m;
      sctx.fillRect(0, 0, swBox, shBox);
    } else if (maskSide === "bottom-fade") {
      const m = sctx.createLinearGradient(0, shBox * 0.52, 0, shBox);
      m.addColorStop(0, "rgba(0,0,0,1)");
      m.addColorStop(1, "rgba(0,0,0,0)");
      sctx.fillStyle = m;
      sctx.fillRect(0, 0, swBox, shBox);
    } else {
      const m = sctx.createLinearGradient(0, 0, 0, shBox * 0.46);
      m.addColorStop(0, "rgba(0,0,0,0)");
      m.addColorStop(1, "rgba(0,0,0,1)");
      sctx.fillStyle = m;
      sctx.fillRect(0, 0, swBox, shBox);
    }
    return sc;
  };

  if (layout === "top-pair") {
    const slotW = Math.round(bw * 0.64);
    const cA = renderFeatheredSlot(imgA, slotW, bh, opts.focusYA ?? 0.35, "right-fade");
    const cB = renderFeatheredSlot(imgB, slotW, bh, opts.focusYB ?? 0.45, "left-fade");
    if (cA) octx.drawImage(cA, 0, 0);
    if (cB) octx.drawImage(cB, bw - slotW, 0);

    // Subtle atmospheric royal-blue mist over the center transition seam
    const seamGlow = octx.createRadialGradient(bw * 0.5, bh * 0.45, 16, bw * 0.5, bh * 0.45, bw * 0.24);
    seamGlow.addColorStop(0, "rgba(12, 74, 184, 0.22)");
    seamGlow.addColorStop(1, "rgba(12, 74, 184, 0)");
    octx.fillStyle = seamGlow;
    octx.fillRect(0, 0, bw, bh);

    // Soft bottom fade into Royal Blue
    const fadeB = octx.createLinearGradient(0, bh * 0.42, 0, bh);
    fadeB.addColorStop(0, "rgba(4,33,100,0)");
    fadeB.addColorStop(1, "rgba(4,33,100,0.96)");
    octx.fillStyle = fadeB;
    octx.fillRect(0, 0, bw, bh);
  } else {
    const slotH = Math.round(bh * 0.62);
    const cA = renderFeatheredSlot(imgA, bw, slotH, opts.focusYA ?? 0.34, "bottom-fade");
    const cB = renderFeatheredSlot(imgB, bw, slotH, opts.focusYB ?? 0.5, "top-fade");
    if (cA) octx.drawImage(cA, 0, 0);
    if (cB) octx.drawImage(cB, 0, bh - slotH);

    // Subtle atmospheric royal-blue mist across horizontal seam
    const seamGlow = octx.createLinearGradient(0, bh * 0.36, 0, bh * 0.64);
    seamGlow.addColorStop(0, "rgba(10, 62, 162, 0)");
    seamGlow.addColorStop(0.5, "rgba(10, 62, 162, 0.26)");
    seamGlow.addColorStop(1, "rgba(10, 62, 162, 0)");
    octx.fillStyle = seamGlow;
    octx.fillRect(0, 0, bw, bh);
  }

  // Soft royal-blue edge shading on left
  const shadeL = octx.createLinearGradient(0, 0, bw * 0.46, 0);
  shadeL.addColorStop(0, "rgba(4, 33, 100, 0.85)");
  shadeL.addColorStop(0.55, "rgba(7, 52, 148, 0.18)");
  shadeL.addColorStop(1, "rgba(7, 52, 148, 0)");
  octx.fillStyle = shadeL;
  octx.fillRect(0, 0, bw, bh);

  // Horizontal alpha feather mask on left 30%
  octx.globalCompositeOperation = "destination-in";
  const maskL = octx.createLinearGradient(0, 0, bw * 0.3, 0);
  maskL.addColorStop(0, "rgba(0,0,0,0)");
  maskL.addColorStop(0.45, "rgba(0,0,0,0.45)");
  maskL.addColorStop(1, "rgba(0,0,0,1)");
  octx.fillStyle = maskL;
  octx.fillRect(0, 0, bw, bh);

  if (layout === "top-pair") {
    const maskB = octx.createLinearGradient(0, bh * 0.56, 0, bh);
    maskB.addColorStop(0, "rgba(0,0,0,1)");
    maskB.addColorStop(1, "rgba(0,0,0,0)");
    octx.fillStyle = maskB;
    octx.fillRect(0, bh * 0.56, bw, bh * 0.44);
  }

  ctx.drawImage(off, bx, 0);
}

/** Unified seamless feathered right-side backdrop for ALL 6 Program Berdaya pillars (Berdaya Pangan pattern, zero hard box, both Wali & Wakil clear). */
function drawPillarSeamlessBackdrop(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  img: HTMLImageElement | undefined,
  opts: {
    contain?: boolean;
    cropRightPct?: number;
    focusX?: number;
    focusY?: number;
    leftFeatherFrac?: number;
  } = {}
) {
  if (!img || !img.complete || img.naturalWidth === 0) return;
  const wf = 0.58;
  const rw = Math.round(W * wf);
  const rx = W - rw;

  const off = document.createElement("canvas");
  off.width = rw;
  off.height = H;
  const octx = off.getContext("2d");
  if (!octx) return;

  // Ambient blurred matching fill extending seamlessly edge-to-edge vertically
  octx.save();
  octx.globalAlpha = 0.55;
  octx.filter = "blur(24px) brightness(1.16)";
  const bgScale = Math.max(rw / img.naturalWidth, H / img.naturalHeight) * 1.12;
  octx.drawImage(
    img,
    (rw - img.naturalWidth * bgScale) / 2,
    (H - img.naturalHeight * bgScale) / 2,
    img.naturalWidth * bgScale,
    img.naturalHeight * bgScale
  );
  octx.restore();

  const keepRatio = opts.cropRightPct ? (100 - opts.cropRightPct) / 100 : 1;
  const sw = img.naturalWidth * keepRatio;
  const sh = img.naturalHeight;
  const srcRatio = sw / sh;

  if (opts.contain) {
    // Full uncropped photo width placed strictly right of left KPI cards, feathered smoothly top/bottom/left
    const fgW = Math.round(rw * 0.86);
    const fgH = Math.round(fgW / srcRatio);
    const fgX = rw - fgW;
    const fgY = Math.round((H - fgH) * 0.5);

    const fg = document.createElement("canvas");
    fg.width = fgW;
    fg.height = fgH;
    const fctx = fg.getContext("2d");
    if (fctx) {
      fctx.filter = PHOTO_BRIGHT_FILTER;
      fctx.drawImage(img, 0, 0, sw, sh, 0, 0, fgW, fgH);
      fctx.filter = "none";

      fctx.globalCompositeOperation = "destination-in";
      const lf = opts.leftFeatherFrac ?? 0.09;
      const mL = fctx.createLinearGradient(0, 0, fgW * lf, 0);
      mL.addColorStop(0, "rgba(0,0,0,0)");
      mL.addColorStop(1, "rgba(0,0,0,1)");
      fctx.fillStyle = mL;
      fctx.fillRect(0, 0, fgW, fgH);

      const mT = fctx.createLinearGradient(0, 0, 0, fgH * 0.14);
      mT.addColorStop(0, "rgba(0,0,0,0)");
      mT.addColorStop(1, "rgba(0,0,0,1)");
      fctx.fillStyle = mT;
      fctx.fillRect(0, 0, fgW, fgH * 0.14);

      const mB = fctx.createLinearGradient(0, fgH * 0.84, 0, fgH);
      mB.addColorStop(0, "rgba(0,0,0,1)");
      mB.addColorStop(1, "rgba(0,0,0,0)");
      fctx.fillStyle = mB;
      fctx.fillRect(0, fgH * 0.84, fgW, fgH * 0.16);

      octx.drawImage(fg, fgX, fgY);
    }
  } else {
    // Full-height cover focused on both leaders (Lokal, Pacu, Tahan)
    const boxRatio = rw / H;
    let dw = rw;
    let dh = H;
    if (srcRatio > boxRatio) {
      dh = H;
      dw = dh * srcRatio;
    } else {
      dw = rw;
      dh = dw / srcRatio;
    }
    const fx = opts.focusX ?? 0.5;
    const fy = opts.focusY ?? 0.38;
    const dx = Math.min(0, Math.max(rw - dw, rw * 0.5 - dw * fx));
    const dy = (H - dh) * fy;

    octx.save();
    octx.filter = PHOTO_BRIGHT_FILTER;
    octx.drawImage(img, 0, 0, sw, sh, dx, dy, dw, dh);
    octx.filter = "none";
    octx.restore();
  }

  // Soft royal-blue edge shading on left (kept ultra-short on contain pillars so Pak Wakil stays crisp!)
  const shadeL = octx.createLinearGradient(0, 0, rw * (opts.contain ? 0.32 : 0.48), 0);
  shadeL.addColorStop(0, "rgba(4, 33, 100, 0.88)");
  shadeL.addColorStop(0.5, opts.contain ? "rgba(4, 33, 100, 0.16)" : "rgba(7, 52, 148, 0.18)");
  shadeL.addColorStop(1, "rgba(7, 52, 148, 0)");
  octx.fillStyle = shadeL;
  octx.fillRect(0, 0, rw, H);

  // Soft top/bottom royal-blue atmospheric veil
  const shadeV = octx.createLinearGradient(0, 0, 0, H);
  shadeV.addColorStop(0, "rgba(4, 33, 100, 0.28)");
  shadeV.addColorStop(0.18, "rgba(4, 33, 100, 0)");
  shadeV.addColorStop(0.78, "rgba(3, 25, 78, 0)");
  shadeV.addColorStop(1, "rgba(3, 25, 78, 0.55)");
  octx.fillStyle = shadeV;
  octx.fillRect(0, 0, rw, H);

  // Outer left alpha feather mask melting into Royal Blue backdrop
  octx.globalCompositeOperation = "destination-in";
  const outerL = octx.createLinearGradient(0, 0, rw * (opts.contain ? 0.18 : 0.3), 0);
  outerL.addColorStop(0, "rgba(0,0,0,0)");
  outerL.addColorStop(0.45, "rgba(0,0,0,0.5)");
  outerL.addColorStop(1, "rgba(0,0,0,1)");
  octx.fillStyle = outerL;
  octx.fillRect(0, 0, rw, H);

  ctx.drawImage(off, rx, 0);
}

function drawVideotronBg(ctx: CanvasRenderingContext2D, W: number, H: number, accentHex: string) {
  // Deep Royal Blue / Sapphire gradient matching attached Kota Banjar videotron poster
  const bg = ctx.createLinearGradient(0, 0, W, H * 0.85);
  bg.addColorStop(0, "#021036");
  bg.addColorStop(0.44, "#062b78");
  bg.addColorStop(0.8, "#0b4db8");
  bg.addColorStop(1, "#041d54");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Sunburst blue-gold ambient glows matching poster
  const blueGlow = ctx.createRadialGradient(W * 0.72, H * 0.38, 24, W * 0.72, H * 0.38, W * 0.54);
  blueGlow.addColorStop(0, "rgba(64, 162, 255, 0.32)");
  blueGlow.addColorStop(0.55, `${accentHex}18`);
  blueGlow.addColorStop(1, "transparent");
  ctx.fillStyle = blueGlow;
  ctx.fillRect(0, 0, W, H);

  const goldGlow = ctx.createRadialGradient(W * 0.16, H * 0.86, 20, W * 0.16, H * 0.86, W * 0.5);
  goldGlow.addColorStop(0, "rgba(255, 210, 77, 0.22)");
  goldGlow.addColorStop(1, "transparent");
  ctx.fillStyle = goldGlow;
  ctx.fillRect(0, 0, W, H);

  const sx = W / 1280;
  const sy = H / 720;

  ctx.save();
  // Sweeping luminous white & gold top-right ribbon arch
  const topWhite = ctx.createLinearGradient(845 * sx, 0, W, 145 * sy);
  topWhite.addColorStop(0, "rgba(255,255,255,0.28)");
  topWhite.addColorStop(1, "rgba(216,232,255,0.06)");
  ctx.fillStyle = topWhite;
  ctx.beginPath();
  ctx.moveTo(845 * sx, -10 * sy);
  ctx.bezierCurveTo(965 * sx, 86 * sy, 1110 * sx, 128 * sy, W + 20, 145 * sy);
  ctx.lineTo(W + 20, -10 * sy);
  ctx.closePath();
  ctx.fill();

  const goldRibbon = ctx.createLinearGradient(860 * sx, 0, W, 140 * sy);
  goldRibbon.addColorStop(0, "#fff6c2");
  goldRibbon.addColorStop(0.48, "#ffd24d");
  goldRibbon.addColorStop(1, "#d99416");
  ctx.strokeStyle = goldRibbon;
  ctx.lineWidth = Math.max(8, 15 * Math.min(sx, sy));
  ctx.lineCap = "round";
  ctx.globalAlpha = 0.94;
  ctx.beginPath();
  ctx.moveTo(860 * sx, -10 * sy);
  ctx.bezierCurveTo(985 * sx, 82 * sy, 1125 * sx, 118 * sy, W + 20, 132 * sy);
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(4, 7 * Math.min(sx, sy));
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.moveTo(902 * sx, -10 * sy);
  ctx.bezierCurveTo(1020 * sx, 66 * sy, 1145 * sx, 98 * sy, W + 20, 108 * sy);
  ctx.stroke();

  // Top-right delicate white 3-leaf botanical outline emblem from poster
  ctx.save();
  const leafScale = Math.max(0.68, Math.min(sx, sy) * 0.88);
  ctx.translate(W - 126 * leafScale, 20 * leafScale);
  ctx.scale(leafScale, leafScale);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.moveTo(46, 78);
  ctx.bezierCurveTo(20, 62, 12, 36, 16, 14);
  ctx.bezierCurveTo(36, 18, 54, 34, 46, 78);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(46, 78);
  ctx.bezierCurveTo(46, 46, 60, 18, 82, 4);
  ctx.bezierCurveTo(88, 28, 76, 58, 46, 78);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(46, 78);
  ctx.bezierCurveTo(66, 64, 90, 52, 108, 42);
  ctx.bezierCurveTo(102, 62, 78, 78, 46, 78);
  ctx.stroke();
  ctx.restore();

  // Bottom-left sweeping gold & white arc
  ctx.strokeStyle = goldRibbon;
  ctx.lineWidth = Math.max(7, 11 * Math.min(sx, sy));
  ctx.globalAlpha = 0.88;
  ctx.beginPath();
  ctx.moveTo(-20, 562 * sy);
  ctx.bezierCurveTo(135 * sx, 648 * sy, 310 * sx, 694 * sy, 520 * sx, H + 15);
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(3, 5 * Math.min(sx, sy));
  ctx.globalAlpha = 0.72;
  ctx.beginPath();
  ctx.moveTo(-20, 582 * sy);
  ctx.bezierCurveTo(145 * sx, 668 * sy, 320 * sx, 710 * sy, 545 * sx, H + 25);
  ctx.stroke();
  ctx.restore();
}

function drawGoldSwooshes(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.shadowColor = "rgba(255, 210, 77, 0.75)";
  ctx.shadowBlur = 10;
  ctx.lineCap = "round";

  ctx.strokeStyle = "#ffe27a";
  ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.moveTo(36, 12);
  ctx.bezierCurveTo(24, 8, 15, 4, 8, 4);
  ctx.stroke();

  ctx.strokeStyle = "#ffd24d";
  ctx.lineWidth = 5.2;
  ctx.beginPath();
  ctx.moveTo(38, 24);
  ctx.bezierCurveTo(24, 22, 12, 20, 3, 23);
  ctx.stroke();

  ctx.strokeStyle = "#f5b800";
  ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.moveTo(34, 36);
  ctx.bezierCurveTo(22, 36, 14, 38, 7, 42);
  ctx.stroke();
  ctx.restore();
}

function drawArrowWatermark(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  ctx.save();
  const s = Math.min(w, h) * 0.42;
  const cx = x + w - s * 0.56;
  const cy = y + s * 0.7;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.085)";
  ctx.lineWidth = Math.max(5, s * 0.14);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.42, cy + s * 0.42);
  ctx.lineTo(cx + s * 0.36, cy - s * 0.36);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.14, cy - s * 0.36);
  ctx.lineTo(cx + s * 0.36, cy - s * 0.36);
  ctx.lineTo(cx + s * 0.36, cy + s * 0.14);
  ctx.stroke();
  ctx.restore();
}

type MedallionKind =
  | "trend"
  | "wallet"
  | "users"
  | "up"
  | "down"
  | "flat"
  | "check"
  | "spark"
  | "pangan"
  | "lokal"
  | "pacu"
  | "didik"
  | "tahan"
  | "bantu";

function drawPosterMedallion(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  kind: MedallionKind
) {
  ctx.save();
  ctx.shadowColor = "rgba(255, 210, 77, 0.75)";
  ctx.shadowBlur = 16;
  const bg = ctx.createRadialGradient(cx - r * 0.25, cy - r * 0.25, r * 0.1, cx, cy, r);
  bg.addColorStop(0, "#ffffff");
  bg.addColorStop(0.75, "#f2f6ff");
  bg.addColorStop(1, "#dce8ff");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "#ffd24d";
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "#062b75";
  ctx.fillStyle = "#062b75";
  ctx.lineWidth = Math.max(2.6, r * 0.11);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const u = r * 0.52;

  if (kind === "trend") {
    ctx.beginPath();
    ctx.moveTo(cx - u, cy + u * 0.45);
    ctx.lineTo(cx - u * 0.25, cy - u * 0.2);
    ctx.lineTo(cx + u * 0.2, cy + u * 0.18);
    ctx.lineTo(cx + u, cy - u * 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + u * 0.45, cy - u * 0.55);
    ctx.lineTo(cx + u, cy - u * 0.55);
    ctx.lineTo(cx + u, cy);
    ctx.stroke();
  } else if (kind === "wallet") {
    roundRectPath(ctx, cx - u, cy - u * 0.65, u * 2, u * 1.35, 3);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - u, cy - u * 0.2);
    ctx.lineTo(cx + u, cy - u * 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + u * 0.48, cy + u * 0.24, Math.max(2.2, r * 0.09), 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === "users") {
    ctx.beginPath();
    ctx.arc(cx - u * 0.3, cy - u * 0.34, u * 0.34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + u * 0.52, cy - u * 0.22, u * 0.24, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - u * 0.3, cy + u * 0.72, u * 0.62, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + u * 0.48, cy + u * 0.64, u * 0.42, Math.PI * 1.18, Math.PI * 1.88);
    ctx.stroke();
  } else if (kind === "up") {
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.62, cy + u * 0.62);
    ctx.lineTo(cx + u * 0.62, cy - u * 0.62);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.05, cy - u * 0.62);
    ctx.lineTo(cx + u * 0.62, cy - u * 0.62);
    ctx.lineTo(cx + u * 0.62, cy + u * 0.05);
    ctx.stroke();
  } else if (kind === "down") {
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.62, cy - u * 0.62);
    ctx.lineTo(cx + u * 0.62, cy + u * 0.62);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + u * 0.62, cy - u * 0.05);
    ctx.lineTo(cx + u * 0.62, cy + u * 0.62);
    ctx.lineTo(cx - u * 0.05, cy + u * 0.62);
    ctx.stroke();
  } else if (kind === "flat") {
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.7, cy);
    ctx.lineTo(cx + u * 0.7, cy);
    ctx.stroke();
  } else if (kind === "check") {
    ctx.beginPath();
    ctx.arc(cx, cy, u * 0.92, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.42, cy + u * 0.02);
    ctx.lineTo(cx - u * 0.1, cy + u * 0.34);
    ctx.lineTo(cx + u * 0.46, cy - u * 0.3);
    ctx.stroke();
  } else if (kind === "spark") {
    ctx.beginPath();
    ctx.moveTo(cx, cy - u * 0.92);
    ctx.lineTo(cx + u * 0.28, cy - u * 0.28);
    ctx.lineTo(cx + u * 0.92, cy);
    ctx.lineTo(cx + u * 0.28, cy + u * 0.28);
    ctx.lineTo(cx, cy + u * 0.92);
    ctx.lineTo(cx - u * 0.28, cy + u * 0.28);
    ctx.lineTo(cx - u * 0.92, cy);
    ctx.lineTo(cx - u * 0.28, cy - u * 0.28);
    ctx.closePath();
    ctx.stroke();
  } else if (kind === "pangan") {
    // Leaf / sprout emblem
    ctx.beginPath();
    ctx.moveTo(cx, cy + u * 0.78);
    ctx.lineTo(cx, cy - u * 0.45);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - u * 0.1);
    ctx.bezierCurveTo(cx - u * 0.85, cy - u * 0.15, cx - u * 0.8, cy - u * 0.85, cx, cy - u * 0.75);
    ctx.bezierCurveTo(cx + u * 0.8, cy - u * 0.85, cx + u * 0.85, cy - u * 0.15, cx, cy - u * 0.1);
    ctx.stroke();
  } else if (kind === "lokal") {
    ctx.beginPath();
    ctx.arc(cx - u * 0.3, cy - u * 0.34, u * 0.32, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + u * 0.5, cy - u * 0.24, u * 0.22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - u * 0.3, cy + u * 0.72, u * 0.58, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + u * 0.48, cy + u * 0.64, u * 0.38, Math.PI * 1.18, Math.PI * 1.88);
    ctx.stroke();
  } else if (kind === "pacu") {
    // Speed gauge arc + needle
    ctx.beginPath();
    ctx.arc(cx, cy + u * 0.18, u * 0.82, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy + u * 0.24);
    ctx.lineTo(cx + u * 0.45, cy - u * 0.36);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + u * 0.24, u * 0.14, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === "didik") {
    // Graduation cap diamond
    ctx.beginPath();
    ctx.moveTo(cx, cy - u * 0.55);
    ctx.lineTo(cx + u * 0.92, cy - u * 0.1);
    ctx.lineTo(cx, cy + u * 0.35);
    ctx.lineTo(cx - u * 0.92, cy - u * 0.1);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.5, cy + u * 0.14);
    ctx.lineTo(cx - u * 0.5, cy + u * 0.58);
    ctx.lineTo(cx + u * 0.5, cy + u * 0.58);
    ctx.lineTo(cx + u * 0.5, cy + u * 0.14);
    ctx.stroke();
  } else if (kind === "tahan") {
    // Shield emblem
    ctx.beginPath();
    ctx.moveTo(cx, cy - u * 0.82);
    ctx.lineTo(cx + u * 0.72, cy - u * 0.46);
    ctx.lineTo(cx + u * 0.62, cy + u * 0.26);
    ctx.quadraticCurveTo(cx, cy + u * 0.92, cx, cy + u * 0.92);
    ctx.quadraticCurveTo(cx, cy + u * 0.92, cx - u * 0.62, cy + u * 0.26);
    ctx.lineTo(cx - u * 0.72, cy - u * 0.46);
    ctx.closePath();
    ctx.stroke();
  } else if (kind === "bantu") {
    // Heart emblem
    ctx.beginPath();
    ctx.moveTo(cx, cy + u * 0.74);
    ctx.bezierCurveTo(cx - u * 0.95, cy + u * 0.18, cx - u * 0.9, cy - u * 0.72, cx, cy - u * 0.2);
    ctx.bezierCurveTo(cx + u * 0.9, cy - u * 0.72, cx + u * 0.95, cy + u * 0.18, cx, cy + u * 0.74);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCurvedPhotoPanelPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  isVertical: boolean
) {
  if (isVertical) {
    roundRectPath(ctx, x, y, w, h, 18);
    return;
  }
  const rTL = Math.min(72, w * 0.22);
  const rBL = Math.min(46, w * 0.16);
  const rR = 18;
  ctx.beginPath();
  ctx.moveTo(x + rTL, y);
  ctx.lineTo(x + w - rR, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rR);
  ctx.lineTo(x + w, y + h - rR);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rR, y + h);
  ctx.lineTo(x + rBL, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rBL);
  ctx.lineTo(x, y + rTL);
  ctx.quadraticCurveTo(x, y, x + rTL, y);
  ctx.closePath();
}

function drawPosterRibbon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  h: number,
  text: string,
  maxWidth: number,
  centered = false
): number {
  const fontSize = Math.max(15, Math.round(h * 0.44));
  ctx.save();
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
  const textW = ctx.measureText(text).width;
  const iconR = h * 0.38;
  const w = Math.min(maxWidth, Math.ceil(textW + h * 1.15 + 22));
  const rx = centered ? x - w / 2 : x;

  ctx.shadowColor = "rgba(255, 210, 77, 0.45)";
  ctx.shadowBlur = 16;
  const bg = ctx.createLinearGradient(rx, y, rx, y + h);
  bg.addColorStop(0, "#ffffff");
  bg.addColorStop(1, "#eaf2ff");
  ctx.fillStyle = bg;
  roundRectPath(ctx, rx, y, w, h, h / 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "#f5c23b";
  ctx.lineWidth = 2.6;
  roundRectPath(ctx, rx, y, w, h, h / 2);
  ctx.stroke();

  // Royal Blue circular bar-chart badge inside left of ribbon
  const icx = rx + h * 0.5;
  const icy = y + h * 0.5;
  ctx.fillStyle = "#062b75";
  ctx.beginPath();
  ctx.arc(icx, icy, iconR, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ffd24d";
  const bw = Math.max(2.6, iconR * 0.24);
  ctx.fillRect(icx - bw * 1.8, icy + iconR * 0.05, bw, iconR * 0.42);
  ctx.fillRect(icx - bw * 0.5, icy - iconR * 0.22, bw, iconR * 0.69);
  ctx.fillRect(icx + bw * 0.8, icy - iconR * 0.46, bw, iconR * 0.93);

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = "#062463";
  ctx.fillText(text, rx + h + 4, y + h / 2 + 0.5, w - h - 18);
  ctx.restore();
  return w;
}

function drawVideotronCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  active: boolean,
  activeBorder = "#ffe27a",
  watermark = false
) {
  ctx.save();
  if (active) {
    ctx.shadowColor = activeBorder;
    ctx.shadowBlur = 24;
  } else {
    ctx.shadowColor = "rgba(0, 12, 46, 0.65)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 9;
  }
  const fill = ctx.createLinearGradient(x, y, x, y + h);
  if (active) {
    fill.addColorStop(0, "rgba(21, 96, 224, 0.97)");
    fill.addColorStop(0.55, "rgba(9, 54, 142, 0.98)");
    fill.addColorStop(1, "rgba(5, 31, 90, 0.99)");
  } else {
    fill.addColorStop(0, "rgba(13, 79, 196, 0.94)");
    fill.addColorStop(0.54, "rgba(7, 49, 130, 0.95)");
    fill.addColorStop(1, "rgba(4, 29, 84, 0.97)");
  }
  ctx.fillStyle = fill;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.restore();

  // Clip inner gloss + optional diagonal upward arrow watermark
  ctx.save();
  roundRectPath(ctx, x + 2, y + 2, w - 4, h - 4, Math.max(2, r - 2));
  ctx.clip();
  const glossH = Math.min(h * 0.44, 72);
  const gloss = ctx.createLinearGradient(0, y, 0, y + glossH);
  gloss.addColorStop(0, "rgba(255,255,255,0.20)");
  gloss.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(x + 2, y + 2, w - 4, glossH);
  if (watermark) {
    drawArrowWatermark(ctx, x, y, w, h);
  }
  ctx.restore();

  // Crisp gold border + subtle top inner shimmer
  ctx.save();
  ctx.strokeStyle = active ? activeBorder : "#ffd24d";
  ctx.lineWidth = active ? 3.5 : 2.6;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.stroke();
  ctx.restore();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  options?: { topAnchor?: boolean; zoom?: number; alpha?: number; brighten?: boolean }
) {
  if (!img || !img.complete || img.naturalWidth === 0) return;
  const zoom = options?.zoom ?? 1;
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const boxRatio = w / h;
  let dw = w;
  let dh = h;
  if (imgRatio > boxRatio) {
    dh = h * zoom;
    dw = dh * imgRatio;
  } else {
    dw = w * zoom;
    dh = dw / imgRatio;
  }
  const dx = x + (w - dw) / 2;
  const dy = options?.topAnchor ? y : y + (h - dh) / 2;
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 0);
  ctx.clip();
  ctx.globalAlpha = options?.alpha ?? 1;
  if (options?.brighten !== false) {
    ctx.filter = PHOTO_BRIGHT_FILTER;
  }
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.filter = "none";
  ctx.restore();
}

function drawCrestBadge(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  pad: number
) {
  ctx.save();
  ctx.shadowColor = "rgba(248,225,166,0.48)";
  ctx.shadowBlur = Math.max(10, Math.round(w * 0.28));
  ctx.fillStyle = "rgba(255,255,255,0.94)";
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = "rgba(240,200,105,0.82)";
  ctx.lineWidth = Math.max(1.5, w * 0.03);
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.stroke();
  drawContainImage(ctx, img, x + pad, y + pad, w - pad * 2, h - pad * 2);
}

function drawContainImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  options?: { bottomAlign?: boolean }
) {
  if (!img || !img.complete || img.naturalWidth === 0) return;
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const boxRatio = w / h;
  let dw = w;
  let dh = h;
  if (imgRatio > boxRatio) {
    dw = w;
    dh = w / imgRatio;
  } else {
    dh = h;
    dw = h * imgRatio;
  }
  const dx = x + (w - dw) / 2;
  const dy = options?.bottomAlign ? y + (h - dh) : y + (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function createHallImpulse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.max(1, Math.floor(rate * durationSec));
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, decay);
      const fade = i < rate * 0.02 ? i / (rate * 0.02) : 1;
      const white = Math.random() * 2 - 1;
      lp = lp * 0.78 + white * 0.22;
      data[i] = lp * env * fade;
    }
  }
  return buf;
}

async function loadImage(url: string): Promise<HTMLImageElement | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(undefined);
    img.src = url;
  });
}

// Subtitle chunking is imported from kaleidoskopData.ts for 100% parity with live CinemaStage preview.

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function exportPresentationVideo(options: ExportOptions): Promise<{
  filename: string;
  format: "mp4";
  downloadUrl: string;
  sizeMb: string;
  voicedScenes: number;
  totalScenes: number;
}> {
  // Freeze immutable snapshot at render start so no live setting change can affect this export
  const scenes: SceneItem[] = options.scenes.map((s) => ({ ...s }));
  const customNarrations: Record<string, string> = { ...options.customNarrations };
  const aspectMode = options.aspectMode;
  const voiceId: MaleVoiceId = options.voiceId;
  const preset: AcousticPreset = options.preset;
  const includeMusic = Boolean(options.includeMusic);
  const includeSubtitles = Boolean(options.includeSubtitles);
  const durationMode: "6m" | "3m" = options.durationMode ?? "3m";
  const signal = options.signal;

  const presetShort =
    preset === "gema-teater"
      ? "Gema Teater"
      : preset === "studio-radio"
        ? "Studio Radio"
        : "Jernih Natural";
  const lockedSummary = [
    voiceId === "Charon" ? "Charon" : "Fenrir",
    presetShort,
    "16:9 HD",
    "MP4",
    includeMusic ? "Musik ON" : "Musik OFF",
    includeSubtitles ? "Subtitle ON" : "Subtitle OFF",
  ].join(" · ");

  const onProgress = (p: ExportProgress) =>
    options.onProgress({
      ...p,
      lockedSummary: p.lockedSummary ?? lockedSummary,
    });

  void aspectMode;
  const isVertical = false;
  const W = 1280;
  const H = 720;

  onProgress({ phase: "assets", label: "Menyiapkan aset visual & peta...", pct: 4 });

  // Preload all unique image assets
  const urls = new Set<string>([
    ASSETS.kantorHero,
    ASSETS.kantorClosing,
    ASSETS.masjidBanjar,
    ASSETS.jembatanPelangi,
    ASSETS.situMustika,
    ASSETS.tuguJabar,
    ASSETS.geloraBanjar,
    ASSETS.monumenAlunAlun,
    ASSETS.lambangKota,
    ASSETS.logoBerdaya,
    ASSETS.walikota,
    ASSETS.wakilWalikota,
    ASSETS.mapJabar,
    ASSETS.mapBanjar,
    ...PILLARS.map((p) => p.photo),
  ]);
  const images = new Map<string, HTMLImageElement | undefined>();
  await Promise.all(
    Array.from(urls).map(async (u) => {
      images.set(u, await loadImage(u));
    })
  );
  if (signal.aborted) throw new Error("EXPORT_CANCELLED");

  // Prepare audio context + Gema Teater DSP bus
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  await audioCtx.resume().catch(() => {});

  const dest = audioCtx.createMediaStreamDestination();
  const voiceInput = audioCtx.createGain();
  const hp = audioCtx.createBiquadFilter();
  hp.type = "highpass";
  const lowShelf = audioCtx.createBiquadFilter();
  lowShelf.type = "lowshelf";
  const midPeak = audioCtx.createBiquadFilter();
  midPeak.type = "peaking";
  const highShelf = audioCtx.createBiquadFilter();
  highShelf.type = "highshelf";
  const comp = audioCtx.createDynamicsCompressor();
  const dry = audioCtx.createGain();
  const wet = audioCtx.createGain();
  const wetLp = audioCtx.createBiquadFilter();
  wetLp.type = "lowpass";
  const dsp = getBroadcastDspParams(preset, voiceId);
  const convolver = audioCtx.createConvolver();
  convolver.buffer = createHallImpulse(audioCtx, 2.1, 2.35);
  const voiceOut = audioCtx.createGain();
  voiceOut.gain.value = dsp.voiceOutGain;

  hp.frequency.value = dsp.hpFreq;
  lowShelf.frequency.value = dsp.lowShelfFreq;
  lowShelf.gain.value = dsp.lowShelfGain;
  midPeak.frequency.value = dsp.midPeakFreq;
  midPeak.Q.value = dsp.midPeakQ;
  midPeak.gain.value = dsp.midPeakGain;
  highShelf.frequency.value = dsp.highShelfFreq;
  highShelf.gain.value = dsp.highShelfGain;
  comp.threshold.value = dsp.compThreshold;
  comp.ratio.value = dsp.compRatio;
  comp.knee.value = dsp.compKnee;
  comp.attack.value = dsp.compAttack;
  comp.release.value = dsp.compRelease;
  dry.gain.value = dsp.dryGain;
  wet.gain.value = dsp.wetGain;
  wetLp.frequency.value = dsp.wetLowpassFreq;

  voiceInput.connect(hp);
  hp.connect(lowShelf);
  lowShelf.connect(midPeak);
  midPeak.connect(highShelf);
  highShelf.connect(comp);
  comp.connect(dry);
  dry.connect(voiceOut);
  comp.connect(convolver);
  convolver.connect(wetLp);
  wetLp.connect(wet);
  wet.connect(voiceOut);
  voiceOut.connect(dest);

  // Subtle ambient cinema music bed
  const musicMaster = audioCtx.createGain();
  const musicFilter = audioCtx.createBiquadFilter();
  musicFilter.type = "lowpass";
  musicFilter.frequency.value = 760;
  musicMaster.gain.value = 0.0;
  musicFilter.connect(musicMaster);
  musicMaster.connect(dest);

  // Decode & trim silence from all scene voice WAVs (reuses persistent disk cache on server!)
  const decodedBuffers: (AudioBuffer | null)[] = [];
  const sceneDurations: number[] = [];
  let voicedScenes = 0;
  let quotaHit = false;
  const playbackRate = getPlaybackRateForMode(durationMode);

  const voiceLabel = voiceId === "Charon" ? "Pria Bariton Teater" : "Pria Gema Teater";
  for (let i = 0; i < scenes.length; i++) {
    if (signal.aborted) {
      await audioCtx.close().catch(() => {});
      throw new Error("EXPORT_CANCELLED");
    }
    const sc = scenes[i];
    const text = customNarrations[sc.id] ?? sc.defaultNarration;
    onProgress({
      phase: "audio",
      label: `Menyelaraskan dubbing ${voiceLabel} (${Math.round(((i + 1) / scenes.length) * 100)}%)...`,
      pct: 8 + Math.round((i / scenes.length) * 20),
      voiceCount: voicedScenes,
      totalScenes: scenes.length,
    });
    let buf: AudioBuffer | null = null;
    try {
      const { bytes, rateLimited } = await audioEngine.getOrFetchVoiceBytes(
        sc.id,
        text,
        voiceId,
        { cacheOnly: quotaHit }
      );
      if (rateLimited) {
        quotaHit = true;
      }
      if (bytes && bytes.byteLength > 100) {
        const cleanWav = stripTrailingWavMetadata(bytes.slice(0));
        const rawBuf = await audioCtx.decodeAudioData(cleanWav);
        buf = trimAudioBufferSilence(audioCtx, rawBuf);
        voicedScenes++;
      }
    } catch {
      buf = null;
    }
    decodedBuffers.push(buf);
    sceneDurations.push(buf ? Math.max(2.2, buf.duration / playbackRate) : estimateLocalSpeechDuration(text, voiceId, durationMode));
  }

  // Re-resume AudioContext after async asset/audio fetches so currentTime never stalls in strict iframes
  await audioCtx.resume().catch(() => {});

  // Inaudible keep-alive signal so MediaRecorder always has a continuous audio clock even without music/voice
  const keepAliveOsc = audioCtx.createOscillator();
  const keepAliveGain = audioCtx.createGain();
  keepAliveGain.gain.value = 0.00001;
  keepAliveOsc.frequency.value = 40;
  keepAliveOsc.connect(keepAliveGain);
  keepAliveGain.connect(dest);
  keepAliveOsc.start(audioCtx.currentTime);

  // Schedule all voice buffers seamlessly back-to-back (0s dead gap) for both 6m and 3m modes.
  // Visual dissolve starts slightly before each scene boundary so incoming frame lands cleanly on the first syllable.
  const OUTRO_TAIL_SEC = 0.25;
  const speechTotalSec = sceneDurations.reduce((a, b) => a + b, 0);
  const gapsTotalSec = Math.max(0, scenes.length - 1) * INTER_SCENE_PAUSE_SEC;
  const contentDurationSec = speechTotalSec + gapsTotalSec;
  const totalDurationSec = contentDurationSec + OUTRO_TAIL_SEC;
  const startAudioAt = audioCtx.currentTime + 0.04;
  let audioCursor = startAudioAt;

  const sceneStartTimes: number[] = [];
  const sceneVisualStarts: number[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const speechStartRel = audioCursor - startAudioAt;
    sceneStartTimes.push(speechStartRel);
    sceneVisualStarts.push(i === 0 ? 0 : Math.max(0, speechStartRel - SCENE_TRANSITION_SEC * 0.45));
    const buf = decodedBuffers[i];
    if (buf) {
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = playbackRate;
      // Gentle micro-envelope preserves natural intonation & prevents splice pops between clips
      const clipGain = audioCtx.createGain();
      const clipDur = Math.max(0.08, buf.duration / playbackRate);
      clipGain.gain.setValueAtTime(0.0001, audioCursor);
      clipGain.gain.linearRampToValueAtTime(1.0, audioCursor + 0.01);
      clipGain.gain.setValueAtTime(1.0, audioCursor + Math.max(0.02, clipDur - 0.025));
      clipGain.gain.linearRampToValueAtTime(0.0001, audioCursor + clipDur);
      src.connect(clipGain);
      clipGain.connect(voiceInput);
      src.start(audioCursor);
    }
    audioCursor += sceneDurations[i];
    if (i < scenes.length - 1) {
      audioCursor += INTER_SCENE_PAUSE_SEC;
    }
  }

  if (includeMusic) {
    const chords = [
      [146.83, 220.0, 277.18, 329.63],
      [123.47, 185.0, 220.0, 293.66],
      [98.0, 146.83, 196.0, 246.94],
      [110.0, 164.81, 220.0, 277.18],
    ];
    musicMaster.gain.setValueAtTime(0.028, startAudioAt);
    musicMaster.gain.setValueAtTime(0.028, startAudioAt + Math.max(0.1, contentDurationSec - 0.25));
    musicMaster.gain.linearRampToValueAtTime(0.0001, startAudioAt + totalDurationSec);
    let t = startAudioAt;
    let step = 0;
    while (t < startAudioAt + totalDurationSec) {
      const chord = chords[step % chords.length];
      step++;
      for (let i = 0; i < chord.length; i++) {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = i === 0 ? "triangle" : "sine";
        osc.frequency.value = chord[i];
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(i === 0 ? 0.24 : 0.12, t + 1.2);
        g.gain.exponentialRampToValueAtTime(0.0001, Math.min(startAudioAt + totalDurationSec + 0.2, t + 6.0));
        osc.connect(g);
        g.connect(musicFilter);
        osc.start(t);
        osc.stop(Math.min(startAudioAt + totalDurationSec + 0.3, t + 6.2));
      }
      t += 5.4;
    }
  }

  // Create offscreen canvas & combined stream recorder
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    await audioCtx.close().catch(() => {});
    throw new Error("Canvas 2D tidak tersedia di browser.");
  }

  const videoStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  if (typeof MediaRecorder === "undefined") {
    await audioCtx.close().catch(() => {});
    throw new Error("Browser ini belum mendukung perekaman video (MediaRecorder). Gunakan Chrome atau Edge terbaru.");
  }

  const mimeCandidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const selectedMime =
    mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

  const recorderOptions: MediaRecorderOptions = {
    videoBitsPerSecond: isVertical ? 2_400_000 : 3_500_000,
    audioBitsPerSecond: 192_000,
  };
  if (selectedMime) {
    recorderOptions.mimeType = selectedMime;
  }

  const recorder = new MediaRecorder(combinedStream, recorderOptions);
  const actualMime = recorder.mimeType || selectedMime || "video/webm";

  // Offscreen buffer used for smooth 0.45s crossfade dissolve between chapters (zero hard scene cuts!)
  const prevCanvas = document.createElement("canvas");
  prevCanvas.width = W;
  prevCanvas.height = H;
  const prevCtx = prevCanvas.getContext("2d");
  const CROSSFADE_SEC = SCENE_TRANSITION_SEC;

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopPromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: actualMime }));
  });

  // Precompute golden particles
  const particles = Array.from({ length: isVertical ? 22 : 34 }, (_, i) => ({
    x: Math.random() * W,
    y: Math.random() * H,
    vx: (Math.random() - 0.5) * 0.4,
    vy: -(0.35 + Math.random() * 0.65),
    r: 1.2 + Math.random() * 2.4,
    gold: i % 3 !== 0,
    phase: Math.random() * Math.PI * 2,
  }));

  // Precompute resolved cues & subtitle chunks per scene
  const resolvedPerScene = scenes.map((sc) =>
    resolveSceneCues(sc, customNarrations[sc.id] ?? sc.defaultNarration)
  );
  const subtitlesPerScene = scenes.map((sc) =>
    buildSubtitleChunks(customNarrations[sc.id] ?? sc.defaultNarration)
  );

  // Smoothly smoothed pointer head position & crossfade state
  let ptrX = W * 0.5;
  let ptrY = H * 0.5;
  let lastSceneIdx = -1;
  let crossfadeStartSec = -10;

  const drawFrame = (elapsedSec: number) => {
    const overallProgress = Math.max(0, Math.min(1, elapsedSec / Math.max(0.1, totalDurationSec)));
    // Find current chapter index using visual start (begins right as previous sentence ends)
    let sIdx = 0;
    for (let i = scenes.length - 1; i >= 0; i--) {
      if (elapsedSec >= sceneVisualStarts[i]) {
        sIdx = i;
        break;
      }
    }
    if (lastSceneIdx >= 0 && sIdx !== lastSceneIdx && prevCtx) {
      prevCtx.clearRect(0, 0, W, H);
      prevCtx.drawImage(canvas, 0, 0);
      crossfadeStartSec = elapsedSec;
    }
    lastSceneIdx = sIdx;

    const sc = scenes[sIdx];
    const sStart = sceneStartTimes[sIdx];
    const sDur = Math.max(0.1, sceneDurations[sIdx]);
    // Hold at 0 during the 0.51s inter-scene breath dissolve, then track speech 1:1 to 1.0
    const progress = Math.max(0, Math.min(1, (elapsedSec - sStart) / sDur));
    const cues = resolvedPerScene[sIdx];
    const activeCue: SceneCue | null =
      cues.find((c) => progress >= c.startRatio && progress <= c.endRatio) ??
      (progress < (cues[0]?.startRatio ?? 0) ? null : cues[cues.length - 1] ?? null);
    const activeTarget = activeCue?.targetKey ?? "";
    const targets = new Map<string, PointerRect>();

    // Real attached Kota Banjar landmark backdrops — EXACTLY 2 PHOTOS per scene!
    const kbZoom = 1.0 + progress * 0.06;
    drawVideotronBg(ctx, W, H, sc.accentHex);

    if (!isVertical) {
      if (sc.kind === "map-overview") {
        drawTwoLandmarkBackdrop(
          ctx,
          W,
          H,
          images.get(ASSETS.situMustika),
          images.get(ASSETS.tuguJabar),
          "top-pair",
          { widthFrac: 0.64, heightFrac: 0.54, focusYA: 0.38, focusYB: 0.58 }
        );
      } else if (sc.kind === "macro") {
        drawTwoLandmarkBackdrop(
          ctx,
          W,
          H,
          images.get(ASSETS.geloraBanjar),
          images.get(ASSETS.monumenAlunAlun),
          "top-pair",
          { widthFrac: 0.64, heightFrac: 0.58, focusYA: 0.5, focusYB: 0.4 }
        );
      } else if (sc.kind === "pillars-grid") {
        drawTwoLandmarkBackdrop(
          ctx,
          W,
          H,
          images.get(ASSETS.masjidBanjar),
          images.get(ASSETS.jembatanPelangi),
          "top-pair",
          { widthFrac: 0.64, heightFrac: 0.58, focusYA: 0.3, focusYB: 0.5 }
        );
      } else if (sc.kind === "summary-gauge") {
        drawTwoLandmarkBackdrop(
          ctx,
          W,
          H,
          images.get(ASSETS.masjidBanjar),
          images.get(ASSETS.jembatanPelangi),
          "right-stack",
          { widthFrac: 0.58, heightFrac: 1.0, focusYA: 0.34, focusYB: 0.5 }
        );
      } else if (sc.kind === "opening" || sc.kind === "closing") {
        drawFeatheredRightPhoto(
          ctx,
          W,
          H,
          images.get(sc.kind === "opening" ? ASSETS.kantorHero : ASSETS.kantorClosing),
          0.62,
          { zoom: kbZoom, focusY: 0.45 }
        );
      } else if (sc.kind === "pillar-detail") {
        const p = getPillarById(sc.pillarId);
        if (p) {
          const focusMap: Record<string, { fx: number; fy: number }> = {
            lokal: { fx: 0.44, fy: 0.38 },
            pacu: { fx: 0.62, fy: 0.38 },
            tahan: { fx: 0.42, fy: 0.4 },
          };
          const f = focusMap[p.id] ?? { fx: 0.5, fy: 0.35 };
          drawPillarSeamlessBackdrop(ctx, W, H, images.get(p.photo), {
            contain: p.photoFit === "contain",
            cropRightPct: p.photoCropRightPct,
            focusX: f.fx,
            focusY: f.fy,
            leftFeatherFrac: p.id === "bantu" ? 0.05 : 0.09,
          });
        }
      }
    }

    // Subtle top-right glossy gold & white corner arc framing across all scenes
    {
      const sx = W / 1280;
      const sy = H / 720;
      ctx.save();
      const topG = ctx.createLinearGradient(860 * sx, 0, W, 140 * sy);
      topG.addColorStop(0, "#fff6c2");
      topG.addColorStop(0.5, "#ffd24d");
      topG.addColorStop(1, "#d99416");
      ctx.strokeStyle = topG;
      ctx.lineWidth = Math.max(8, 13 * Math.min(sx, sy));
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(865 * sx, -10 * sy);
      ctx.bezierCurveTo(990 * sx, 78 * sy, 1128 * sx, 112 * sy, W + 20, 126 * sy);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(4, 6 * Math.min(sx, sy));
      ctx.beginPath();
      ctx.moveTo(908 * sx, -10 * sy);
      ctx.bezierCurveTo(1022 * sx, 62 * sy, 1146 * sx, 94 * sy, W + 20, 104 * sy);
      ctx.stroke();
      ctx.restore();
    }

    // Floating luminous gold embers
    for (const p of particles) {
      p.x = (p.x + p.vx + W) % W;
      p.y = (p.y + p.vy + H) % H;
      ctx.globalAlpha = 0.28 + 0.35 * Math.sin(elapsedSec * 2 + p.phase);
      ctx.fillStyle = p.gold ? "#ffe27a" : "#ffffff";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Minimal poster-style top-left Kota Banjar masthead ONLY (zero duplicate right-side title!)
    const padX = isVertical ? 28 : 40;
    const headerH = 66;
    const animT = easeOutCubic(Math.min(1, progress * 1.65));

    drawCrestBadge(ctx, images.get(ASSETS.lambangKota), padX, 10, 42, 48, 10, 4);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.save();
    ctx.shadowColor = "rgba(0,10,40,0.9)";
    ctx.shadowBlur = 10;
    ctx.font = `900 20px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText("KOTA BANJAR", padX + 54, 25);
    ctx.restore();

    const mastRule = ctx.createLinearGradient(padX + 54, 0, padX + 196, 0);
    mastRule.addColorStop(0, "#ffd24d");
    mastRule.addColorStop(0.6, "rgba(255,255,255,0.9)");
    mastRule.addColorStop(1, "transparent");
    ctx.fillStyle = mastRule;
    ctx.fillRect(padX + 54, 38, 144, 2);

    ctx.font = `800 12.5px "DM Sans", sans-serif`;
    ctx.fillStyle = "#f2f6ff";
    ctx.fillText("J A W A  B A R A T", padX + 54, 51);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    const bodyTop = headerH + 6;
    const subReserve = includeSubtitles ? 98 : 22;
    const bodyH = H - bodyTop - subReserve;
    const bodyW = W - padX * 2;

    // SCENE 01: OPENING — STRICT NON-OVERLAPPING MOCKUP LAYOUT (MODERATE TITLE!)
    if (sc.kind === "opening") {
      const gap = isVertical ? 14 : 20;
      const leftW = isVertical ? bodyW : Math.round((bodyW - gap) * 0.56);
      const rightX = isVertical ? padX : padX + leftW + gap;
      const rightW = isVertical ? bodyW : bodyW - leftW - gap;
      const titleRect: PointerRect = {
        x: padX,
        y: bodyTop + 12,
        w: leftW,
        h: isVertical ? bodyH * 0.53 : bodyH - 20,
        align: "corner",
      };
      targets.set("title", titleRect);

      // Moderate headline (NOT oversized!)
      const headY = isVertical ? titleRect.y + 42 : titleRect.y + 92;
      const banjarSize = isVertical ? 40 : 48;
      const masagiSize = isVertical ? 46 : 54;
      drawGoldSwooshes(ctx, titleRect.x - 4, headY - 30, isVertical ? 0.72 : 0.86);

      ctx.save();
      ctx.shadowColor = "rgba(0, 10, 42, 0.92)";
      ctx.shadowBlur = 14;
      ctx.textAlign = "left";
      ctx.font = `italic 900 ${banjarSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      const hx = titleRect.x + (isVertical ? 26 : 36);
      ctx.fillText("BANJAR ", hx, headY);
      const bW = ctx.measureText("BANJAR ").width;
      const gText = ctx.createLinearGradient(0, headY - 30, 0, headY + 20);
      gText.addColorStop(0, "#fff8d1");
      gText.addColorStop(0.52, "#ffd24d");
      gText.addColorStop(1, "#e6a200");
      ctx.fillStyle = gText;
      ctx.fillText("BERDAYA", hx + bW, headY, Math.max(80, leftW - bW - 40));

      ctx.font = `italic 900 ${masagiSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("BANGUN MASAGI", titleRect.x + 8, headY + (isVertical ? 52 : 62), leftW - 14);
      ctx.restore();

      const ulY = headY + (isVertical ? 84 : 100);
      const ulGrad = ctx.createLinearGradient(titleRect.x + 10, 0, titleRect.x + leftW * 0.78, 0);
      ulGrad.addColorStop(0, "#ffd24d");
      ulGrad.addColorStop(0.65, "#fff5bd");
      ulGrad.addColorStop(1, "transparent");
      ctx.fillStyle = ulGrad;
      roundRectPath(ctx, titleRect.x + 10, ulY, leftW * 0.76, 6, 3);
      ctx.fill();

      const ribY = ulY + 20;
      const ribH = isVertical ? 38 : 44;
      drawPosterRibbon(
        ctx,
        titleRect.x + 6,
        ribY,
        ribH,
        "Kaleidoskop Capaian Kinerja Kota Banjar 2026",
        leftW - 10
      );

      // 3 glossy Royal Blue medallion KPI cards strictly contained in left column
      const kpiGap = isVertical ? 10 : 14;
      const kpiW = (leftW - 8 - kpiGap * 2) / 3;
      const medR = isVertical ? 20 : 25;
      const kpiTop = ribY + ribH + medR + 18;
      const kpiH = isVertical ? 114 : 148;

      [
        { kind: "trend" as MedallionKind, val: "99,02%", l1: "Realisasi", l2: "6 Pilar", col: "#ffffff" },
        { kind: "wallet" as MedallionKind, val: "Rp 82,90 M", l1: "Total Realisasi", l2: "6 Pilar", col: "#ffe27a" },
        { kind: "users" as MedallionKind, val: "IPM 76,25", l1: "Indeks Pembangunan", l2: "Manusia", col: "#ffffff" },
      ].forEach((item, idx) => {
        const kx = titleRect.x + 4 + idx * (kpiW + kpiGap);
        drawVideotronCard(ctx, kx, kpiTop, kpiW, kpiH, 16, false, "#ffe27a", true);
        drawPosterMedallion(ctx, kx + kpiW / 2, kpiTop, medR, item.kind);

        ctx.textAlign = "center";
        ctx.save();
        ctx.shadowColor = "rgba(0,10,40,0.9)";
        ctx.shadowBlur = 10;
        ctx.font = `italic 900 ${isVertical ? 24 : 33}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = item.col;
        ctx.fillText(item.val, kx + kpiW / 2, kpiTop + (isVertical ? 48 : 62), kpiW - 16);
        ctx.restore();

        ctx.font = `800 ${isVertical ? 12.5 : 15}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(item.l1, kx + kpiW / 2, kpiTop + (isVertical ? 78 : 104), kpiW - 12);
        if (item.l2) {
          ctx.fillStyle = "#ffe27a";
          ctx.font = `900 ${isVertical ? 12.5 : 15}px "Plus Jakarta Sans", sans-serif`;
          ctx.fillText(item.l2, kx + kpiW / 2, kpiTop + (isVertical ? 96 : 126), kpiW - 12);
        }
      });

      // Right leaders standing tall directly over open full-bleed Kantor Wali Kota + sleek bottom-right 2-line nameplate
      const leadRect: PointerRect = isVertical
        ? { x: padX, y: bodyTop + Math.round(bodyH * 0.56), w: bodyW, h: Math.round(bodyH * 0.43), align: "top" }
        : { x: rightX, y: bodyTop + 2, w: rightW, h: bodyH - 4, align: "top" };
      targets.set("leaders", leadRect);

      ctx.save();
      if (isVertical) {
        drawCurvedPhotoPanelPath(ctx, leadRect.x, leadRect.y, leadRect.w, leadRect.h, true);
        ctx.clip();
        drawCoverImage(ctx, images.get(ASSETS.kantorHero), leadRect.x, leadRect.y, leadRect.w, leadRect.h, {
          zoom: kbZoom,
          alpha: 0.96,
          brighten: true,
        });
        const rFade = ctx.createLinearGradient(0, leadRect.y, 0, leadRect.y + leadRect.h);
        rFade.addColorStop(0, "rgba(6,42,120,0.28)");
        rFade.addColorStop(0.55, "rgba(6,42,120,0.12)");
        rFade.addColorStop(1, "rgba(2,18,56,0.82)");
        ctx.fillStyle = rFade;
        ctx.fillRect(leadRect.x, leadRect.y, leadRect.w, leadRect.h);
      }

      const nameBoxH = isVertical ? 60 : 72;
      const figH = leadRect.h - nameBoxH + 16;
      const halfW = leadRect.w * 0.54;

      ctx.save();
      ctx.globalAlpha = 0.98;
      ctx.filter = "brightness(1.07) contrast(1.05)";
      ctx.shadowColor = "rgba(0,10,40,0.75)";
      ctx.shadowBlur = 18;
      drawContainImage(
        ctx,
        images.get(ASSETS.wakilWalikota),
        leadRect.x + leadRect.w - halfW + 4,
        leadRect.y + Math.round(figH * 0.04),
        halfW,
        Math.round(figH * 0.96),
        { bottomAlign: true }
      );
      ctx.filter = "none";
      ctx.restore();

      ctx.save();
      ctx.filter = "brightness(1.11) contrast(1.06)";
      ctx.shadowColor = "rgba(0,10,40,0.9)";
      ctx.shadowBlur = 24;
      drawContainImage(
        ctx,
        images.get(ASSETS.walikota),
        leadRect.x + Math.round(leadRect.w * 0.02),
        leadRect.y - 4,
        halfW * 1.04,
        Math.round(figH * 1.0),
        { bottomAlign: true }
      );
      ctx.filter = "none";
      ctx.restore();

      // Sleek floating royal-blue gold-bordered 2-line nameplate anchored bottom-right
      const boxY = leadRect.y + leadRect.h - nameBoxH;
      const npPad = isVertical ? 0 : 8;
      const npW = leadRect.w - npPad * 2;
      drawVideotronCard(ctx, leadRect.x + npPad, boxY, npW, nameBoxH, isVertical ? 0 : 16, false, "#ffd457");
      ctx.textAlign = "center";
      ctx.font = `800 ${isVertical ? 16 : 20}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("Wali Kota Ir. H. Sudarsono", leadRect.x + leadRect.w / 2, boxY + (isVertical ? 20 : 24), npW - 22);
      ctx.fillStyle = "#ffe27a";
      ctx.fillText("Wakil Wali Kota Dr. H. Supriana, M.Pd.", leadRect.x + leadRect.w / 2, boxY + (isVertical ? 44 : 50), npW - 22);
      ctx.restore();

      if (isVertical) {
        ctx.save();
        ctx.strokeStyle = activeTarget === "leaders" ? "#fff4b5" : "#ffd24d";
        ctx.lineWidth = activeTarget === "leaders" ? 5 : 4;
        drawCurvedPhotoPanelPath(ctx, leadRect.x, leadRect.y, leadRect.w, leadRect.h, true);
        ctx.stroke();
        ctx.restore();
      }
    }

    // SCENE 02: ENLARGED DUAL MAP MATCHING MOCKUP
    else if (sc.kind === "map-overview") {
      // Moderate headline + white capsule ribbon shifted gently lower so Situ Mustika & Tugu show clearly above
      const mapTitleY = bodyTop + (isVertical ? 22 : 52);
      ctx.save();
      ctx.shadowColor = "rgba(0,10,42,0.9)";
      ctx.shadowBlur = 12;
      ctx.textAlign = "left";
      ctx.font = `italic 900 ${isVertical ? 28 : 36}px "Plus Jakarta Sans", sans-serif`;
      const hg = ctx.createLinearGradient(0, mapTitleY - 18, 0, mapTitleY + 18);
      hg.addColorStop(0, "#fff8d1");
      hg.addColorStop(0.55, "#ffd24d");
      hg.addColorStop(1, "#e6a200");
      ctx.fillStyle = hg;
      const p1 = "PETA KOTA BANJAR ";
      ctx.fillText(p1, padX, mapTitleY);
      const p1W = ctx.measureText(p1).width;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("PROVINSI JAWA BARAT", padX + p1W, mapTitleY, Math.max(120, bodyW - p1W - 24));
      ctx.restore();

      const activeDistrict = BANJAR_DISTRICTS.find((d) => d.id === activeTarget);
      drawPosterRibbon(
        ctx,
        padX,
        mapTitleY + 26,
        36,
        activeDistrict
          ? `Sorotan: ${activeDistrict.name}`
          : "Kecamatan Banjar · Purwaharja · Pataruman · Langensari",
        bodyW
      );

      const mTop = mapTitleY + 74;
      const mH = bodyTop + bodyH - mTop - 4;
      const mGap = 18;
      const jBox = isVertical
        ? { x: padX, y: mTop, w: bodyW, h: Math.round((mH - mGap) * 0.44) }
        : { x: padX, y: mTop, w: Math.round((bodyW - mGap) * 0.42), h: mH };
      const bBox = isVertical
        ? { x: padX, y: mTop + jBox.h + mGap, w: bodyW, h: mH - jBox.h - mGap }
        : { x: padX + jBox.w + mGap, y: mTop, w: bodyW - jBox.w - mGap, h: mH };

      // LEFT: Enlarged Provinsi Jawa Barat
      drawVideotronCard(ctx, jBox.x, jBox.y, jBox.w, jBox.h, 16, activeTarget === "jabar", "#ffe27a");
      ctx.textAlign = "left";
      ctx.font = `900 18px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("Provinsi Jawa Barat", jBox.x + 16, jBox.y + 24);
      ctx.textAlign = "right";
      ctx.fillStyle = "#ffe27a";
      ctx.fillText("Kota Banjar", jBox.x + jBox.w - 16, jBox.y + 24);

      const jInnerX = jBox.x + 14;
      const jInnerY = jBox.y + 42;
      const jInnerW = jBox.w - 28;
      const jInnerH = jBox.h - 78;
      ctx.fillStyle = "#ffffff";
      roundRectPath(ctx, jInnerX, jInnerY, jInnerW, jInnerH, 12);
      ctx.fill();

      const jImgW = Math.min(jInnerW - 14, ((jInnerH - 14) * 243) / 171);
      const jImgH = (jImgW * 171) / 243;
      const jImgX = jInnerX + (jInnerW - jImgW) / 2;
      const jImgY = jInnerY + (jInnerH - jImgH) / 2;
      ctx.save();
      ctx.filter = PHOTO_BRIGHT_FILTER;
      drawContainImage(ctx, images.get(ASSETS.mapJabar), jImgX, jImgY, jImgW, jImgH);
      ctx.filter = "none";
      ctx.restore();

      const bx = jImgX + (JABAR_BANJAR_COORDS.xPct / 100) * jImgW;
      const by = jImgY + (JABAR_BANJAR_COORDS.yPct / 100) * jImgH;
      targets.set("jabar", { x: bx - 14, y: by - 14, w: 28, h: 28, align: "center" });

      const pulseR = 14 + Math.sin(elapsedSec * 7) * 6;
      ctx.strokeStyle = "#ff3a82";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bx, by, pulseR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#ff3a82";
      ctx.beginPath();
      ctx.arc(bx, by, 7, 0, Math.PI * 2);
      ctx.fill();

      // Legend footer
      ctx.textAlign = "center";
      ctx.font = `800 13px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("● Kota Banjar   ● Jawa Barat", jBox.x + jBox.w / 2, jBox.y + jBox.h - 17);

      // RIGHT: Enlarged Peta Kota Banjar + 4-district pill strip below
      drawVideotronCard(ctx, bBox.x, bBox.y, bBox.w, bBox.h, 16, activeTarget !== "jabar", "#ffe27a");
      ctx.textAlign = "left";
      ctx.font = `900 18px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("Peta Kota Banjar", bBox.x + 16, bBox.y + 24);
      ctx.textAlign = "right";
      ctx.fillStyle = "#ffe27a";
      ctx.fillText(activeDistrict ? activeDistrict.name : "4 Kecamatan", bBox.x + bBox.w - 16, bBox.y + 24);

      const bInnerX = bBox.x + 14;
      const bInnerY = bBox.y + 42;
      const bInnerW = bBox.w - 28;
      const bInnerH = bBox.h - 94;
      ctx.fillStyle = "#ffffff";
      roundRectPath(ctx, bInnerX, bInnerY, bInnerW, bInnerH, 12);
      ctx.fill();
      ctx.strokeStyle = "#ffd24d";
      ctx.lineWidth = 2;
      ctx.stroke();

      const bImgW = Math.min(bInnerW - 12, ((bInnerH - 12) * 960) / 544);
      const bImgH = (bImgW * 544) / 960;
      const bImgX = bInnerX + (bInnerW - bImgW) / 2;
      const bImgY = bInnerY + (bInnerH - bImgH) / 2;
      ctx.save();
      ctx.filter = PHOTO_BRIGHT_FILTER;
      drawContainImage(ctx, images.get(ASSETS.mapBanjar), bImgX, bImgY, bImgW, bImgH);
      ctx.filter = "none";
      ctx.restore();

      for (const d of BANJAR_DISTRICTS) {
        const px = bImgX + (d.xPct / 100) * bImgW;
        const py = bImgY + (d.yPct / 100) * bImgH;
        const act = activeTarget === d.id;
        targets.set(d.id, { x: px - 14, y: py - 14, w: 28, h: 28, align: "center" });
        if (act) {
          ctx.strokeStyle = d.color;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(px, py, 18 + Math.sin(elapsedSec * 9) * 5, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = act ? "#041c52" : "rgba(4,24,72,0.92)";
        const label = d.name.replace("Kec. ", "");
        ctx.font = `800 ${act ? 16 : 14}px "Plus Jakarta Sans", sans-serif`;
        const tw = ctx.measureText(label).width + 22;
        roundRectPath(ctx, px - tw / 2, py - 14, tw, 28, 14);
        ctx.fill();
        ctx.strokeStyle = act ? "#ffe27a" : d.color;
        ctx.lineWidth = act ? 2.5 : 2;
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.fillStyle = act ? "#ffe27a" : "#ffffff";
        ctx.fillText(label, px, py + 0.5);
      }

      // Factual neighbor labels inside Kota Banjar map frame
      ctx.font = `800 11.5px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = "left";
      ctx.fillStyle = "#041a4d";
      ctx.fillText("Kab. Ciamis", bInnerX + 12, bInnerY + bInnerH - 14);
      ctx.textAlign = "right";
      ctx.fillText("Kab. Cilacap", bInnerX + bInnerW - 12, bInnerY + bInnerH - 14);

      // 4-district horizontal strip below map
      const stripY = bBox.y + bBox.h - 42;
      const chipGap = 10;
      const chipW = (bInnerW - chipGap * 3) / 4;
      BANJAR_DISTRICTS.forEach((d, idx) => {
        const act = activeTarget === d.id;
        const cx = bInnerX + idx * (chipW + chipGap);
        ctx.fillStyle = act ? "#ffd24d" : "rgba(4,26,77,0.92)";
        roundRectPath(ctx, cx, stripY, chipW, 30, 15);
        ctx.fill();
        ctx.strokeStyle = act ? "#ffffff" : d.color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.font = `900 14px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = act ? "#041a4d" : "#ffffff";
        ctx.fillText(d.name.replace("Kec. ", ""), cx + chipW / 2, stripY + 15.5, chipW - 10);
      });

      // Clean ZOOM badge on seam
      if (!isVertical) {
        const zx = jBox.x + jBox.w + mGap / 2;
        const zy = mTop + mH / 2;
        ctx.fillStyle = "#041a4d";
        roundRectPath(ctx, zx - 34, zy - 14, 68, 28, 14);
        ctx.fill();
        ctx.strokeStyle = "#ffe27a";
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.font = `900 12px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffe27a";
        ctx.fillText("ZOOM →", zx, zy + 0.5);
      }
    }

    // SCENE 03: MACRO INDICATORS — MODERATE TITLE + ENLARGED 2025/2026 CHARTS
    else if (sc.kind === "macro") {
      // Moderate headline + white capsule ribbon shifted gently lower so Gelora & Monumen Alun-Alun show clearly above
      const macroTitleY = bodyTop + (isVertical ? 22 : 98);
      drawGoldSwooshes(ctx, padX - 4, macroTitleY - 24, 0.78);
      ctx.save();
      ctx.shadowColor = "rgba(0,10,42,0.9)";
      ctx.shadowBlur = 12;
      ctx.textAlign = "left";
      ctx.font = `italic 900 ${isVertical ? 28 : 38}px "Plus Jakarta Sans", sans-serif`;
      const hg = ctx.createLinearGradient(0, macroTitleY - 18, 0, macroTitleY + 18);
      hg.addColorStop(0, "#fff8d1");
      hg.addColorStop(0.55, "#ffd24d");
      hg.addColorStop(1, "#e6a200");
      ctx.fillStyle = hg;
      const m1 = "INDIKATOR MAKRO ";
      ctx.fillText(m1, padX + 30, macroTitleY);
      const m1W = ctx.measureText(m1).width;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("2025 KE 2026", padX + 30 + m1W, macroTitleY, Math.max(120, bodyW - m1W - 44));
      ctx.restore();

      drawPosterRibbon(
        ctx,
        padX + 4,
        macroTitleY + 26,
        38,
        "Efektivitas 99,02% · Total Realisasi Rp 82,90 M",
        bodyW - 8
      );

      const medR = isVertical ? 20 : 21;
      const gap = isVertical ? 14 : 18;
      const cols = isVertical ? 2 : 4;
      const rows = isVertical ? 2 : 1;
      const cardW = (bodyW - gap * (cols - 1)) / cols;
      const gridTop = macroTitleY + 80 + medR;
      const availH = bodyTop + bodyH - gridTop - 6;
      const cardH = Math.min(isVertical ? 290 : 302, (availH - gap * (rows - 1)) / rows);

      MACRO_INDICATORS.forEach((m, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = padX + col * (cardW + gap);
        const cy = gridTop + row * (cardH + gap + medR * 0.9);
        const act = activeTarget === m.id;
        targets.set(m.id, { x: cx, y: cy, w: cardW, h: cardH, align: "corner" });

        drawVideotronCard(ctx, cx, cy, cardW, cardH, 18, act, "#ffe27a", true);
        const mKind: MedallionKind =
          m.direction === "up-good" ? "up" : m.direction === "down-good" ? "down" : "flat";
        drawPosterMedallion(ctx, cx + cardW / 2, cy, medR, mKind);

        const displayTitle = m.id === "tpt" ? "PENGANGGURAN TERBUKA" : m.shortLabel.toUpperCase();
        ctx.textAlign = "center";
        ctx.font = `900 ${isVertical ? 15 : 17.5}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        const lblLines = wrapText(ctx, displayTitle, cardW - 24).slice(0, 2);
        lblLines.forEach((ln, idx) => ctx.fillText(ln, cx + cardW / 2, cy + 40 + idx * 21));

        const mCue = cues.find((c) => c.targetKey === m.id);
        const mStart = mCue?.startRatio ?? 0;
        const mSpan = Math.max(0.12, (mCue?.endRatio ?? 1) - mStart);
        const localT =
          progress >= (mCue?.endRatio ?? 1)
            ? 1
            : progress < mStart
              ? 0
              : easeOutCubic(Math.min(1, (progress - mStart) / (mSpan * 0.65)));
        const val = m.value2025 + (m.value2026 - m.value2025) * localT;

        ctx.save();
        ctx.shadowColor = "rgba(0,10,40,0.9)";
        ctx.shadowBlur = 12;
        ctx.font = `italic 900 ${isVertical ? 36 : 48}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#ffe27a";
        ctx.fillText(
          val.toFixed(2).replace(".", ",") + (m.unit === "%" ? "%" : ""),
          cx + cardW / 2,
          cy + (isVertical ? 102 : 114),
          cardW - 22
        );
        ctx.restore();

        ctx.font = `900 ${isVertical ? 14 : 17.5}px "JetBrains Mono", monospace`;
        ctx.fillStyle = "#ffe27a";
        ctx.fillText(m.deltaLabel, cx + cardW / 2, cy + (isVertical ? 132 : 150), cardW - 22);

        // Slightly compacted aligned comparison bars so real Kota Banjar landmark photos show clearly above
        const bAreaY = cy + cardH - 30;
        const maxBarH = Math.max(58, Math.min(76, cardH - (isVertical ? 196 : 212)));
        const frac25 = Math.max(0.26, Math.min(0.96, (m.value2025 - m.chartMin) / (m.chartMax - m.chartMin)));
        const frac26Target = Math.max(0.26, Math.min(0.96, (m.value2026 - m.chartMin) / (m.chartMax - m.chartMin)));
        const h25 = frac25 * maxBarH;
        const h26 = (frac25 + (frac26Target - frac25) * localT) * maxBarH;
        const bw = (cardW - 60) / 2;

        ctx.strokeStyle = "rgba(255,255,255,0.34)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx + 18, bAreaY);
        ctx.lineTo(cx + cardW - 18, bAreaY);
        ctx.stroke();

        ctx.fillStyle = "rgba(158, 197, 255, 0.9)";
        roundRectPath(ctx, cx + 22, bAreaY - h25, bw, h25, 8);
        ctx.fill();

        const bGrad = ctx.createLinearGradient(0, bAreaY - h26, 0, bAreaY);
        bGrad.addColorStop(0, "#fff6c2");
        bGrad.addColorStop(1, "#f5b800");
        ctx.fillStyle = bGrad;
        roundRectPath(ctx, cx + 38 + bw, bAreaY - h26, bw, h26, 8);
        ctx.fill();

        ctx.textAlign = "center";
        ctx.font = `800 ${isVertical ? 12.5 : 15}px "JetBrains Mono", monospace`;
        ctx.fillStyle = "#dbe9ff";
        ctx.fillText(m.value2025.toFixed(2).replace(".", ","), cx + 22 + bw / 2, bAreaY - h25 - 12);
        ctx.fillStyle = "#ffe27a";
        ctx.fillText(val.toFixed(2).replace(".", ","), cx + 38 + bw * 1.5, bAreaY - h26 - 12);

        ctx.font = `900 ${isVertical ? 13 : 15.5}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText("2025", cx + 22 + bw / 2, bAreaY + 19);
        ctx.fillStyle = "#ffe27a";
        ctx.fillText("2026", cx + 38 + bw * 1.5, bAreaY + 19);
      });
    }

    // SCENE 04: ENAM PILAR — EXACT 3x2 LEFT-MEDALLION HORIZONTAL CARDS
    else if (sc.kind === "pillars-grid") {
      const pTitleY = bodyTop + (isVertical ? 22 : 98);
      drawGoldSwooshes(ctx, padX - 4, pTitleY - 24, 0.78);
      ctx.save();
      ctx.shadowColor = "rgba(0,10,42,0.9)";
      ctx.shadowBlur = 12;
      ctx.textAlign = "left";
      ctx.font = `italic 900 ${isVertical ? 28 : 40}px "Plus Jakarta Sans", sans-serif`;
      const hg = ctx.createLinearGradient(0, pTitleY - 18, 0, pTitleY + 18);
      hg.addColorStop(0, "#fff8d1");
      hg.addColorStop(0.55, "#ffd24d");
      hg.addColorStop(1, "#e6a200");
      ctx.fillStyle = hg;
      const e1 = "ENAM PILAR ";
      ctx.fillText(e1, padX + 30, pTitleY);
      const e1W = ctx.measureText(e1).width;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("PROGRAM BERDAYA", padX + 30 + e1W, pTitleY, Math.max(120, bodyW - e1W - 52));
      ctx.restore();

      drawPosterRibbon(
        ctx,
        padX + 4,
        pTitleY + 26,
        38,
        "Kaleidoskop Capaian Kinerja Enam Pilar Kota Banjar 2026",
        bodyW - 8
      );

      const cols = isVertical ? 2 : 3;
      const rows = isVertical ? 3 : 2;
      const gap = isVertical ? 14 : 18;
      const cardW = (bodyW - gap * (cols - 1)) / cols;
      const gTop = pTitleY + 80;
      const cardH = Math.min(isVertical ? 200 : 146, (bodyTop + bodyH - gTop - 6 - gap * (rows - 1)) / rows);
      const totalH = cardH * rows + gap * (rows - 1);
      const gy = bodyTop + bodyH - totalH - 6;

      PILLARS.forEach((p, i) => {
        const cx = padX + (i % cols) * (cardW + gap);
        const cy = gy + Math.floor(i / cols) * (cardH + gap);
        const act = activeTarget === p.id;
        targets.set(p.id, { x: cx, y: cy, w: cardW, h: cardH, align: "corner" });

        drawVideotronCard(ctx, cx, cy, cardW, cardH, 18, act, "#ffe27a", true);

        // Left white/gold circular icon medallion matching reference mockup
        const medR = isVertical ? 26 : 33;
        const mcx = cx + 18 + medR;
        const mcy = cy + cardH / 2;
        drawPosterMedallion(ctx, mcx, mcy, medR, p.id as MedallionKind);

        const ix = mcx + medR + 16;
        const iw = cx + cardW - ix - 16;

        ctx.textAlign = "left";
        ctx.font = `900 13px "JetBrains Mono", monospace`;
        ctx.fillStyle = "#c8dcff";
        ctx.fillText(`PILAR ${p.number}`, ix, cy + cardH * 0.24);

        ctx.save();
        ctx.shadowColor = "rgba(0,10,40,0.9)";
        ctx.shadowBlur = 10;
        ctx.textAlign = "right";
        ctx.font = `italic 900 ${isVertical ? 24 : 34}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffe27a";
        ctx.fillText(`${p.kinerjaFinal.toFixed(2).replace(".", ",")}%`, cx + cardW - 16, cy + cardH * 0.26);
        ctx.restore();

        ctx.textAlign = "left";
        ctx.font = `italic 900 ${isVertical ? 17 : 22}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(p.name.toUpperCase(), ix, cy + cardH * 0.50, iw);

        const barY = cy + cardH * 0.65;
        const barFrac = act ? p.kinerjaFinal / 100 : Math.min(p.kinerjaFinal, 38 + animT * 62) / 100;
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        roundRectPath(ctx, ix, barY, iw, 11, 5.5);
        ctx.fill();
        const pBarGrad = ctx.createLinearGradient(ix, 0, ix + iw, 0);
        pBarGrad.addColorStop(0, "#f5b800");
        pBarGrad.addColorStop(1, "#fff6c2");
        ctx.fillStyle = pBarGrad;
        roundRectPath(ctx, ix, barY, iw * barFrac, 11, 5.5);
        ctx.fill();

        ctx.textAlign = "left";
        ctx.font = `900 ${isVertical ? 16 : 20}px "JetBrains Mono", monospace`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(p.anggaranFinalShort, ix, cy + cardH * 0.84);
      });
    }

    // SCENE 05: REKONSILIASI FINAL — GAUGE ON RIGHT + 3 MEDALLION KPI CARDS
    else if (sc.kind === "summary-gauge") {
      const novStart = cues.find((c) => c.id === "c5g-1")?.startRatio ?? 0.35;
      const finalStart = cues.find((c) => c.id === "c5g-2")?.startRatio ?? 0.52;
      const deltaStart = cues.find((c) => c.id === "c5g-3")?.startRatio ?? 0.74;

      const gaugeVal =
        progress < novStart
          ? SUMMARY_METRICS.efektivitas2025 *
            easeOutCubic(Math.min(1, progress / Math.max(0.14, novStart * 0.72)))
          : progress < finalStart
            ? SUMMARY_METRICS.efektivitas2025 +
              (SUMMARY_METRICS.efektivitasNov24 - SUMMARY_METRICS.efektivitas2025) *
                easeOutCubic(Math.min(1, (progress - novStart) / Math.max(0.08, (finalStart - novStart) * 0.7)))
            : SUMMARY_METRICS.efektivitasNov24 +
              (SUMMARY_METRICS.efektivitasFinal - SUMMARY_METRICS.efektivitasNov24) *
                easeOutCubic(Math.min(1, (progress - finalStart) / 0.12));

      const rpVal =
        progress < deltaStart
          ? SUMMARY_METRICS.realisasiNov24Rp *
            easeOutCubic(Math.min(1, progress / Math.max(0.2, novStart + 0.1)))
          : SUMMARY_METRICS.realisasiNov24Rp +
            SUMMARY_METRICS.deltaRealisasiRp *
              easeOutCubic(Math.min(1, (progress - deltaStart) / 0.18));

      const leftW = isVertical ? bodyW : Math.round(bodyW * 0.58);
      const hy = bodyTop + (isVertical ? 32 : 84);
      drawGoldSwooshes(ctx, padX - 4, hy - 28, 0.82);

      ctx.save();
      ctx.shadowColor = "rgba(0,10,42,0.9)";
      ctx.shadowBlur = 12;
      ctx.textAlign = "left";
      ctx.font = `italic 900 ${isVertical ? 34 : 46}px "Plus Jakarta Sans", sans-serif`;
      const hg = ctx.createLinearGradient(0, hy - 24, 0, hy + 20);
      hg.addColorStop(0, "#fff8d1");
      hg.addColorStop(0.55, "#ffd24d");
      hg.addColorStop(1, "#e6a200");
      ctx.fillStyle = hg;
      const r1 = "REKONSILIASI ";
      ctx.fillText(r1, padX + 32, hy);
      const r1W = ctx.measureText(r1).width;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("FINAL", padX + 32 + r1W, hy, Math.max(60, leftW - r1W - 36));
      ctx.font = `italic 900 ${isVertical ? 30 : 42}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("31 DESEMBER 2026", padX + 8, hy + (isVertical ? 40 : 52), leftW - 14);
      ctx.restore();

      const ulY = hy + (isVertical ? 68 : 84);
      const ulGrad = ctx.createLinearGradient(padX + 10, 0, padX + leftW * 0.72, 0);
      ulGrad.addColorStop(0, "#ffd24d");
      ulGrad.addColorStop(1, "transparent");
      ctx.fillStyle = ulGrad;
      roundRectPath(ctx, padX + 10, ulY, leftW * 0.7, 6, 3);
      ctx.fill();

      drawPosterRibbon(ctx, padX + 6, ulY + 18, 42, "Realisasi Anggaran Enam Pilar Berdaya", leftW - 12);

      // 3 Glossy top-medallion KPI cards strictly clear of right gauge (wider Card 1 for Rp 82.900.855.332)
      const medR = 24;
      const cGap = isVertical ? 10 : 14;
      const availW = leftW - 4 - cGap * 2;
      const unitW = availW / 3.45;
      const cW1 = unitW * 1.45;
      const cW2 = unitW;
      const cW3 = unitW;
      const cY = ulY + 86 + medR;
      const cH = isVertical ? 116 : 156;
      const cX1 = padX + 2;
      const cX2 = cX1 + cW1 + cGap;
      const cX3 = cX2 + cW2 + cGap;
      const novRect: PointerRect = { x: cX2, y: cY, w: cW2, h: cH, align: "corner" };
      const deltaRect: PointerRect = { x: cX3, y: cY, w: cW3, h: cH, align: "corner" };
      targets.set("nov24", novRect);
      targets.set("delta", deltaRect);

      [
        {
          cx: cX1,
          cw: cW1,
          kind: "trend" as MedallionKind,
          v: formatRupiahFull(rpVal),
          l1: "Total Realisasi",
          l2: "Enam Pilar",
          col: "#ffe27a",
          act: progress >= finalStart,
          fontSz: isVertical ? 19 : 25,
        },
        {
          cx: cX2,
          cw: cW2,
          kind: "wallet" as MedallionKind,
          v: "Rp 51,41 M",
          l1: "24 November 2026",
          l2: "95,60%",
          col: "#ffffff",
          act: activeTarget === "nov24",
          fontSz: isVertical ? 21 : 28,
        },
        {
          cx: cX3,
          cw: cW3,
          kind: "up" as MedallionKind,
          v: "+31,49 M",
          l1: "Akselerasi Akhir",
          l2: "+3,42 Poin",
          col: "#ffe27a",
          act: activeTarget === "delta",
          fontSz: isVertical ? 21 : 28,
        },
      ].forEach((c) => {
        drawVideotronCard(ctx, c.cx, cY, c.cw, cH, 18, c.act, "#ffe27a", true);
        drawPosterMedallion(ctx, c.cx + c.cw / 2, cY, medR, c.kind);
        ctx.textAlign = "center";
        ctx.save();
        ctx.shadowColor = "rgba(0,10,40,0.9)";
        ctx.shadowBlur = 10;
        ctx.fillStyle = c.col;
        drawFittedText(ctx, c.v, c.cx + c.cw / 2, cY + (isVertical ? 52 : 66), c.cw - 22, "italic 900", '"Plus Jakarta Sans", sans-serif', c.fontSz, 14);
        ctx.restore();
        ctx.fillStyle = "#ffffff";
        drawFittedText(ctx, c.l1, c.cx + c.cw / 2, cY + (isVertical ? 82 : 108), c.cw - 16, "800", '"Plus Jakarta Sans", sans-serif', isVertical ? 12 : 14.5, 10);
        ctx.fillStyle = "#ffe27a";
        drawFittedText(ctx, c.l2, c.cx + c.cw / 2, cY + (isVertical ? 100 : 130), c.cw - 16, "900", '"Plus Jakarta Sans", sans-serif', isVertical ? 12 : 14.5, 10);
      });

      // Right enlarged luminous golden circular gauge
      const gCx = isVertical ? W / 2 : padX + bodyW * 0.8;
      const gCy = isVertical ? cY + cH + 150 : bodyTop + bodyH * 0.5;
      const gR = isVertical ? 112 : 158;
      const isFinalLit = progress >= finalStart;
      targets.set("final", { x: gCx - gR, y: gCy - gR, w: gR * 2, h: gR * 2, align: "center" });

      const pulse = 0.5 + 0.5 * Math.sin(elapsedSec * 3.1);
      const auraR = gR * (isFinalLit ? 1.85 + pulse * 0.12 : 1.45);
      const gAura = ctx.createRadialGradient(gCx, gCy, gR * 0.25, gCx, gCy, auraR);
      gAura.addColorStop(0, isFinalLit ? "rgba(255,226,122,0.48)" : "rgba(255,210,77,0.22)");
      gAura.addColorStop(0.55, "rgba(255,210,77,0.14)");
      gAura.addColorStop(1, "rgba(255,210,77,0)");
      ctx.fillStyle = gAura;
      ctx.beginPath();
      ctx.arc(gCx, gCy, auraR, 0, Math.PI * 2);
      ctx.fill();

      const ringW = isVertical ? 26 : 34;
      ctx.fillStyle = "rgba(3,22,68,0.9)";
      ctx.beginPath();
      ctx.arc(gCx, gCy, gR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,240,180,0.28)";
      ctx.lineWidth = ringW;
      ctx.stroke();

      // Metallic outer/inner bevel rims
      ctx.strokeStyle = "rgba(255,242,186,0.68)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(gCx, gCy, gR + ringW * 0.54, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,226,122,0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(gCx, gCy, gR - ringW * 0.54, 0, Math.PI * 2);
      ctx.stroke();

      const startAng = -Math.PI / 2;
      const endAng = startAng + (gaugeVal / 100) * Math.PI * 2;
      ctx.save();
      ctx.shadowColor = isFinalLit ? "#ffe27a" : "#f5c23b";
      ctx.shadowBlur = isFinalLit ? 38 : 18;
      const arcGrad = ctx.createLinearGradient(gCx - gR, gCy - gR, gCx + gR, gCy + gR);
      arcGrad.addColorStop(0, "#fff8d6");
      arcGrad.addColorStop(0.45, "#ffd24d");
      arcGrad.addColorStop(1, "#d99416");
      ctx.strokeStyle = arcGrad;
      ctx.lineWidth = ringW;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(gCx, gCy, gR, startAng, endAng);
      ctx.stroke();
      ctx.restore();

      const novAng = -Math.PI / 2 + (SUMMARY_METRICS.efektivitasNov24 / 100) * Math.PI * 2;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(gCx + (gR - ringW * 0.65) * Math.cos(novAng), gCy + (gR - ringW * 0.65) * Math.sin(novAng));
      ctx.lineTo(gCx + (gR + ringW * 0.65) * Math.cos(novAng), gCy + (gR + ringW * 0.65) * Math.sin(novAng));
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.save();
      ctx.shadowColor = "rgba(0,10,40,0.9)";
      ctx.shadowBlur = 12;
      ctx.font = `italic 900 ${isVertical ? 42 : 58}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = isFinalLit ? "#fff4c2" : "#ffffff";
      ctx.fillText(`${gaugeVal.toFixed(2).replace(".", ",")}%`, gCx, gCy - 8);
      ctx.restore();
      ctx.font = `900 ${isVertical ? 15 : 19}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffe27a";
      ctx.fillText(
        progress < novStart ? "BASIS 2025" : progress < finalStart ? "24 NOV 2026" : "CAPAIAN FINAL",
        gCx,
        gCy + 38
      );
    }

    // SCENES 06–11: PILLAR DETAIL — MIRRORS "BERDAYA BANTU" MOCKUP (LEFT 3 CARDS, RIGHT CURVED PHOTO)
    else if (sc.kind === "pillar-detail") {
      const pillar = getPillarById(sc.pillarId);
      if (pillar) {
        const gap = isVertical ? 14 : 22;
        const leftW = isVertical ? bodyW : Math.round((bodyW - gap) * 0.51);
        const rx = isVertical ? padX : padX + leftW + gap;
        const rw = isVertical ? bodyW : bodyW - leftW - gap;

        const activeActIdx = activeTarget.startsWith("act-")
          ? parseInt(activeTarget.replace("act-", ""), 10)
          : -1;
        const activeAct = activeActIdx >= 0 ? pillar.activities[activeActIdx] : null;

        // Left column: Moderate title + ribbon + 3 top-medallion cards + clean spotlight bar
        const hy = bodyTop + 26;
        drawGoldSwooshes(ctx, padX - 4, hy - 22, 0.78);
        ctx.save();
        ctx.shadowColor = "rgba(0,10,42,0.9)";
        ctx.shadowBlur = 12;
        ctx.textAlign = "left";
        ctx.font = `italic 900 ${isVertical ? 32 : 42}px "Plus Jakarta Sans", sans-serif`;
        const hg = ctx.createLinearGradient(0, hy - 20, 0, hy + 20);
        hg.addColorStop(0, "#fff8d1");
        hg.addColorStop(0.55, "#ffd24d");
        hg.addColorStop(1, "#e6a200");
        ctx.fillStyle = hg;
        ctx.fillText(pillar.name.toUpperCase(), padX + 30, hy, leftW - 56);
        ctx.font = `italic 900 ${isVertical ? 26 : 35}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText("KOTA BANJAR", padX + 8, hy + (isVertical ? 36 : 44), leftW - 36);
        ctx.restore();

        const ulY = hy + (isVertical ? 60 : 72);
        const pUl = ctx.createLinearGradient(padX + 10, 0, padX + leftW * 0.6, 0);
        pUl.addColorStop(0, "#ffd24d");
        pUl.addColorStop(1, "transparent");
        ctx.fillStyle = pUl;
        roundRectPath(ctx, padX + 10, ulY, leftW * 0.58, 5, 2.5);
        ctx.fill();

        drawPosterRibbon(
          ctx,
          padX + 6,
          ulY + 14,
          40,
          activeAct ? `Program Utama ${activeAct.no} · ${pillar.name}` : `Pilar ${pillar.number} · ${pillar.tagline}`,
          leftW - 10
        );

        const kGap = 14;
        const kAvailW = leftW - 4 - kGap * 2;
        const kWeights = activeAct ? [1.06, 0.86, 1.48] : [1, 1, 1];
        const kSum = kWeights[0] + kWeights[1] + kWeights[2];
        const kw1 = (kAvailW * kWeights[0]) / kSum;
        const kw2 = (kAvailW * kWeights[1]) / kSum;
        const kw3 = (kAvailW * kWeights[2]) / kSum;
        const medR = 23;
        const ky = ulY + 72 + medR;
        const kh = isVertical ? 104 : 136;
        targets.set("kpi", { x: padX, y: ky, w: leftW, h: kh, align: "left-badge" });

        const kVal = pillar.kinerjaFinal * easeOutCubic(Math.min(1, progress * 1.65));
        [
          {
            kx: padX + 2,
            cw: kw1,
            kind: "wallet" as MedallionKind,
            val: pillar.anggaranFinalShort,
            l1: "Total Realisasi",
            l2: pillar.name,
            col: "#ffffff",
            act: activeTarget === "kpi",
            maxSz: isVertical ? 22 : 29,
          },
          {
            kx: padX + 2 + kw1 + kGap,
            cw: kw2,
            kind: "check" as MedallionKind,
            val: `${kVal.toFixed(2).replace(".", ",")}%`,
            l1: "Capaian Kinerja",
            l2: "",
            col: "#ffe27a",
            act: activeTarget === "kpi",
            maxSz: isVertical ? 24 : 31,
          },
          {
            kx: padX + 2 + kw1 + kw2 + kGap * 2,
            cw: kw3,
            kind: "spark" as MedallionKind,
            val: activeAct ? activeAct.budgetFormatted : `${pillar.activities.length}`,
            l1: activeAct ? `Anggaran Poin ${activeAct.no}` : "Program Prioritas",
            l2: activeAct ? activeAct.volume : pillar.shortName,
            col: activeAct ? "#ffe27a" : "#ffffff",
            act: Boolean(activeAct),
            maxSz: activeAct ? (isVertical ? 19 : 24) : isVertical ? 24 : 31,
          },
        ].forEach((c) => {
          drawVideotronCard(ctx, c.kx, ky, c.cw, kh, 16, c.act, "#ffe27a", true);
          drawPosterMedallion(ctx, c.kx + c.cw / 2, ky, medR, c.kind);
          ctx.textAlign = "center";
          ctx.save();
          ctx.shadowColor = "rgba(0,10,40,0.9)";
          ctx.shadowBlur = 10;
          ctx.fillStyle = c.col;
          drawFittedText(
            ctx,
            c.val,
            c.kx + c.cw / 2,
            ky + (isVertical ? 46 : 58),
            c.cw - 24,
            "italic 900",
            '"Plus Jakarta Sans", sans-serif',
            c.maxSz,
            13
          );
          ctx.restore();
          ctx.fillStyle = "#ffffff";
          drawFittedText(
            ctx,
            c.l1,
            c.kx + c.cw / 2,
            ky + kh - (c.l2 ? 36 : 22),
            c.cw - 16,
            "800",
            '"Plus Jakarta Sans", sans-serif',
            isVertical ? 12 : 14.5,
            10
          );
          if (c.l2) {
            ctx.fillStyle = "#ffe27a";
            drawFittedText(
              ctx,
              c.l2,
              c.kx + c.cw / 2,
              ky + kh - 16,
              c.cw - 16,
              "900",
              '"Plus Jakarta Sans", sans-serif',
              isVertical ? 11.5 : 14,
              9.5
            );
          }
        });

        // Clean full-width Spotlight Banner + numbered selector pills below 3 KPI cards
        const spotY = ky + kh + 16;
        const spotH = Math.max(120, Math.min(165, bodyTop + bodyH - spotY - 6));
        if (activeAct) {
          targets.set(`act-${activeActIdx}`, { x: padX, y: spotY, w: leftW, h: spotH, align: "corner" });
        }
        drawVideotronCard(ctx, padX, spotY, leftW, spotH, 16, Boolean(activeAct), "#ffe27a", true);
        ctx.textAlign = "left";
        ctx.font = `900 ${isVertical ? 18 : 22}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        const sLines = wrapText(ctx, activeAct ? activeAct.title : pillar.photoCaption, leftW - 36).slice(0, 2);
        sLines.forEach((ln, li) => ctx.fillText(ln, padX + 18, spotY + 30 + li * 26));

        ctx.font = `800 15px "JetBrains Mono", monospace`;
        ctx.fillStyle = "#ffe27a";
        ctx.fillText(
          activeAct
            ? `${activeAct.volume}  ·  ${activeAct.budgetFormatted}`
            : `Sorotan ${pillar.activities.length} program prioritas`,
          padX + 18,
          spotY + spotH - 60,
          leftW - 36
        );

        ctx.strokeStyle = "rgba(255,255,255,0.18)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(padX + 18, spotY + spotH - 44);
        ctx.lineTo(padX + leftW - 18, spotY + spotH - 44);
        ctx.stroke();

        const pSize = 30;
        const pGap = 8;
        pillar.activities.forEach((act, idx) => {
          const isSpot = activeTarget === `act-${idx}`;
          const px = padX + 18 + idx * (pSize + pGap);
          ctx.fillStyle = isSpot ? "#ffd24d" : "rgba(6,36,99,0.92)";
          roundRectPath(ctx, px, spotY + spotH - 36, pSize, pSize - 2, 14);
          ctx.fill();
          ctx.strokeStyle = isSpot ? "#ffffff" : "rgba(255,210,77,0.65)";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.textAlign = "center";
          ctx.font = `900 14px "JetBrains Mono", monospace`;
          ctx.fillStyle = isSpot ? "#041a4d" : "#ffffff";
          ctx.fillText(String(act.no), px + pSize / 2, spotY + spotH - 22);
        });

        // Right column: Uncropped framed card for contain-fit pillars (Didik & Bantu) so Pak Wakil Wali Kota is 100% visible!
        const photoRect: PointerRect = isVertical
          ? { x: padX, y: spotY + spotH + 14, w: bodyW, h: Math.max(180, bodyTop + bodyH - (spotY + spotH + 14)), align: "corner" }
          : { x: rx, y: bodyTop + 4, w: rw, h: bodyH - 8, align: "corner" };
        targets.set("intervensi", photoRect);

        if (isVertical) {
          const boxH = Math.min(photoRect.h - 24, Math.round((photoRect.w * 3) / 4));
          const boxW = Math.min(photoRect.w - 4, Math.round((boxH * 4) / 3));
          const boxX = photoRect.x + Math.round((photoRect.w - boxW) / 2);
          const boxY = photoRect.y + Math.round((photoRect.h - boxH) / 2) + 8;

          ctx.save();
          roundRectPath(ctx, boxX, boxY, boxW, boxH, 18);
          ctx.fillStyle = "#041d58";
          ctx.fill();
          ctx.clip();

          const pImg = images.get(pillar.photo);
          if (pImg && pImg.complete && pImg.naturalWidth > 0) {
            const keepRatio = pillar.photoCropRightPct ? (100 - pillar.photoCropRightPct) / 100 : 1;
            const sw = pImg.naturalWidth * keepRatio;
            const sh = pImg.naturalHeight;
            const srcRatio = sw / sh;
            const innerX = boxX + 6;
            const innerY = boxY + 6;
            const innerW = boxW - 12;
            const innerH = boxH - 12;
            const innerRatio = innerW / innerH;

            ctx.save();
            ctx.globalAlpha = 0.42;
            ctx.filter = "blur(18px) brightness(1.16)";
            const bgScale = Math.max(boxW / pImg.naturalWidth, boxH / pImg.naturalHeight) * 1.1;
            ctx.drawImage(
              pImg,
              boxX + (boxW - pImg.naturalWidth * bgScale) / 2,
              boxY + (boxH - pImg.naturalHeight * bgScale) / 2,
              pImg.naturalWidth * bgScale,
              pImg.naturalHeight * bgScale
            );
            ctx.restore();

            let dw = innerW;
            let dh = innerH;
            if (srcRatio > innerRatio) {
              dw = innerW;
              dh = dw / srcRatio;
            } else {
              dh = innerH;
              dw = dh * srcRatio;
            }
            const dx = innerX + (innerW - dw) / 2;
            const dy = innerY + (innerH - dh) / 2;
            ctx.save();
            ctx.filter = PHOTO_BRIGHT_FILTER;
            ctx.drawImage(pImg, 0, 0, sw, sh, dx, dy, dw, dh);
            ctx.filter = "none";
            ctx.restore();
          }
          ctx.restore();

          ctx.save();
          ctx.strokeStyle = activeTarget === "intervensi" ? "#fff4b5" : "#ffd457";
          ctx.lineWidth = activeTarget === "intervensi" ? 4.5 : 3.5;
          roundRectPath(ctx, boxX, boxY, boxW, boxH, 18);
          ctx.stroke();
          ctx.restore();
        }

        const badgeText = `PILAR ${pillar.number} / 06`;
        ctx.font = `900 15px "JetBrains Mono", monospace`;
        const bPillW = ctx.measureText(badgeText).width + 26;
        ctx.fillStyle = "#ffffff";
        roundRectPath(ctx, photoRect.x + photoRect.w - bPillW - 4, photoRect.y + 8, bPillW, 32, 16);
        ctx.fill();
        ctx.strokeStyle = "#ffd24d";
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.fillStyle = "#062b75";
        ctx.fillText(badgeText, photoRect.x + photoRect.w - bPillW / 2 - 4, photoRect.y + 24.5);
      }
    }

    // SCENE 12: CLOSING — MATCHES OPENING MOCKUP WITH BRIGHT KANTOR CLOSING PANEL
    else if (sc.kind === "closing") {
      const gap = isVertical ? 14 : 20;
      const leftW = isVertical ? bodyW : Math.round((bodyW - gap) * 0.57);
      const rightX = isVertical ? padX : padX + leftW + gap;
      const rightW = isVertical ? bodyW : bodyW - leftW - gap;

      const headY = bodyTop + (isVertical ? 56 : 104);
      const banjarSize = isVertical ? 40 : 48;
      const masagiSize = isVertical ? 46 : 54;
      targets.set("tagline", { x: padX, y: headY - 30, w: leftW, h: 120, align: "top" });

      drawGoldSwooshes(ctx, padX - 4, headY - 30, isVertical ? 0.72 : 0.86);
      ctx.save();
      ctx.shadowColor = "rgba(0,10,42,0.92)";
      ctx.shadowBlur = 14;
      ctx.textAlign = "left";
      ctx.font = `italic 900 ${banjarSize}px "Plus Jakarta Sans", sans-serif`;
      const hx = padX + (isVertical ? 26 : 36);
      ctx.fillStyle = "#ffffff";
      ctx.fillText("BANJAR ", hx, headY);
      const bW = ctx.measureText("BANJAR ").width;
      const gText = ctx.createLinearGradient(0, headY - 30, 0, headY + 20);
      gText.addColorStop(0, "#fff8d1");
      gText.addColorStop(0.52, "#ffd24d");
      gText.addColorStop(1, "#e6a200");
      ctx.fillStyle = gText;
      ctx.fillText("BERDAYA", hx + bW, headY, Math.max(80, leftW - bW - 40));
      ctx.font = `italic 900 ${masagiSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("BANGUN MASAGI", padX + 8, headY + (isVertical ? 52 : 62), leftW - 14);
      ctx.restore();

      const ulY = headY + (isVertical ? 84 : 100);
      const ulGrad = ctx.createLinearGradient(padX + 10, 0, padX + leftW * 0.78, 0);
      ulGrad.addColorStop(0, "#ffd24d");
      ulGrad.addColorStop(1, "transparent");
      ctx.fillStyle = ulGrad;
      roundRectPath(ctx, padX + 10, ulY, leftW * 0.76, 6, 3);
      ctx.fill();

      const ribY = ulY + 20;
      const ribH = 44;
      drawPosterRibbon(ctx, padX + 6, ribY, ribH, "Kaleidoskop Capaian Kinerja Kota Banjar 2026", leftW - 10);

      const medR = isVertical ? 20 : 25;
      const sumY = ribY + ribH + medR + 18;
      const sumH = isVertical ? 114 : 148;
      const cGap = isVertical ? 10 : 14;
      const cw = (leftW - 8 - cGap * 2) / 3;
      targets.set("summary", { x: padX + 4, y: sumY, w: leftW - 8, h: sumH, align: "center" });

      [
        { kind: "trend" as MedallionKind, v: "99,02%", l1: "Realisasi", l2: "6 Pilar", c: "#ffffff" },
        { kind: "wallet" as MedallionKind, v: "Rp 82,90 M", l1: "Total Realisasi", l2: "6 Pilar", c: "#ffe27a" },
        { kind: "users" as MedallionKind, v: "IPM 76,25", l1: "Indeks Pembangunan", l2: "Manusia", c: "#ffffff" },
      ].forEach((s, idx) => {
        const kx = padX + 4 + idx * (cw + cGap);
        drawVideotronCard(ctx, kx, sumY, cw, sumH, 16, activeTarget === "summary", "#ffe27a", true);
        drawPosterMedallion(ctx, kx + cw / 2, sumY, medR, s.kind);
        ctx.textAlign = "center";
        ctx.save();
        ctx.shadowColor = "rgba(0,10,40,0.9)";
        ctx.shadowBlur = 10;
        ctx.font = `italic 900 ${isVertical ? 24 : 33}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = s.c;
        ctx.fillText(s.v, kx + cw / 2, sumY + (isVertical ? 48 : 62), cw - 16);
        ctx.restore();
        ctx.font = `800 ${isVertical ? 12.5 : 15}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(s.l1, kx + cw / 2, sumY + (isVertical ? 78 : 104), cw - 12);
        ctx.font = `900 ${isVertical ? 12.5 : 15}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = "#ffe27a";
        ctx.fillText(s.l2, kx + cw / 2, sumY + (isVertical ? 96 : 126), cw - 12);
      });

      ctx.save();
      ctx.filter = "brightness(1.25)";
      ctx.shadowColor = "rgba(0,10,40,0.9)";
      ctx.shadowBlur = 12;
      drawContainImage(ctx, images.get(ASSETS.logoBerdaya), padX + 10, sumY + sumH + 18, 140, 52);
      ctx.filter = "none";
      ctx.restore();

      if (isVertical) {
        const closeRect: PointerRect = {
          x: padX,
          y: sumY + sumH + 78,
          w: bodyW,
          h: Math.max(150, bodyTop + bodyH - (sumY + sumH + 78)),
          align: "corner",
        };
        ctx.save();
        drawCurvedPhotoPanelPath(ctx, closeRect.x, closeRect.y, closeRect.w, closeRect.h, true);
        ctx.clip();
        drawCoverImage(ctx, images.get(ASSETS.kantorClosing), closeRect.x, closeRect.y, closeRect.w, closeRect.h, {
          zoom: kbZoom,
          alpha: 0.96,
          brighten: true,
        });
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = "#ffd24d";
        ctx.lineWidth = 4;
        drawCurvedPhotoPanelPath(ctx, closeRect.x, closeRect.y, closeRect.w, closeRect.h, true);
        ctx.stroke();
        ctx.restore();
      }
    }

    // LUMINOUS LIGHT POINTER synced smoothly to target
    const tRect = targets.get(activeTarget);
    if (tRect) {
      let tx = tRect.x + tRect.w * 0.5;
      let ty = tRect.y + tRect.h * 0.5;
      if (tRect.align === "corner") {
        tx = tRect.x + 10;
        ty = tRect.y + 12;
      } else if (tRect.align === "left-badge") {
        tx = tRect.x + 16;
        ty = tRect.y + tRect.h * 0.5;
      } else if (tRect.align === "top") {
        tx = tRect.x + tRect.w * 0.5;
        ty = tRect.y + 14;
      }
      ptrX += (tx - ptrX) * 0.28;
      ptrY += (ty - ptrY) * 0.28;

      const beam = ctx.createLinearGradient(W / 2, H - 28, ptrX, ptrY);
      beam.addColorStop(0, "transparent");
      beam.addColorStop(1, "rgba(255, 226, 122, 0.55)");
      ctx.strokeStyle = beam;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(W / 2, H - 28);
      ctx.lineTo(ptrX, ptrY);
      ctx.stroke();

      const aura = ctx.createRadialGradient(ptrX, ptrY, 1, ptrX, ptrY, 28);
      aura.addColorStop(0, "#fff8d6");
      aura.addColorStop(0.45, "rgba(255,210,77,0.65)");
      aura.addColorStop(1, "transparent");
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(ptrX, ptrY, 28, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "#fff8d6";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(ptrX, ptrY, 11 + Math.sin(elapsedSec * 10) * 2.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(ptrX, ptrY, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // High-contrast Royal Blue videotron subtitle ribbon (larger crisp text!)
    if (includeSubtitles) {
      const barTop = H - subReserve;
      const subGrad = ctx.createLinearGradient(0, barTop - 10, 0, H);
      subGrad.addColorStop(0, "rgba(2, 18, 53, 0)");
      subGrad.addColorStop(0.22, "rgba(2, 18, 53, 0.94)");
      subGrad.addColorStop(1, "rgba(2, 15, 44, 0.98)");
      ctx.fillStyle = subGrad;
      ctx.fillRect(0, barTop - 10, W, subReserve + 10);

      // Gold top hairline
      ctx.fillStyle = "rgba(255, 214, 96, 0.45)";
      ctx.fillRect(padX, barTop + 6, W - padX * 2, 1.5);

      const chunksSub = subtitlesPerScene[sIdx];
      let activeChunk = chunksSub[0];
      for (let i = 0; i < chunksSub.length; i++) {
        if (progress >= chunksSub[i].startRatio) {
          activeChunk = chunksSub[i];
        } else {
          break;
        }
      }
      if (activeChunk) {
        const span = Math.max(0.01, activeChunk.endRatio - activeChunk.startRatio);
        const lp = Math.max(0, Math.min(0.999, (progress - activeChunk.startRatio) / span));
        let activeWord = activeChunk.words.length - 1;
        for (let i = 0; i < activeChunk.wordEndRatios.length; i++) {
          if (lp <= activeChunk.wordEndRatios[i]) {
            activeWord = i;
            break;
          }
        }
        ctx.save();
        ctx.font = `800 30px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = "left";
        ctx.shadowColor = "rgba(1,8,28,0.96)";
        ctx.shadowBlur = 10;
        const fullText = activeChunk.words.join(" ");
        const lines = wrapText(ctx, fullText, W - padX * 2 - 20).slice(0, 2);
        const lineH = 38;
        const baseY = lines.length === 2 ? H - 64 : H - 46;
        let wordCursor = 0;
        lines.forEach((ln, li) => {
          const lineWords = ln.split(/\s+/);
          const lineW = ctx.measureText(ln).width;
          let wx = (W - lineW) / 2;
          const wy = baseY + li * lineH;
          for (const w of lineWords) {
            ctx.fillStyle =
              wordCursor === activeWord
                ? "#ffe27a"
                : wordCursor < activeWord
                  ? "#ffffff"
                  : "rgba(232,240,255,0.72)";
            ctx.fillText(w, wx, wy);
            wx += ctx.measureText(w + " ").width;
            wordCursor++;
          }
        });
        ctx.restore();
      }
    }

    // Continuous unified gold progress bar
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fillRect(0, H - 6, W, 6);
    const barGrad = ctx.createLinearGradient(0, 0, W * overallProgress, 0);
    barGrad.addColorStop(0, "#d99416");
    barGrad.addColorStop(0.55, "#ffd24d");
    barGrad.addColorStop(1, "#fff4b5");
    ctx.fillStyle = barGrad;
    ctx.fillRect(0, H - 6, W * overallProgress, 6);

    // Smooth dual-frame crossfade dissolve during chapter transitions
    const fadeElapsed = elapsedSec - crossfadeStartSec;
    if (prevCtx && fadeElapsed >= 0 && fadeElapsed < CROSSFADE_SEC) {
      const tFade = Math.max(0, Math.min(1, fadeElapsed / CROSSFADE_SEC));
      const fadeAlpha = 1 - (tFade < 0.5 ? 2 * tFade * tFade : 1 - Math.pow(-2 * tFade + 2, 2) / 2);
      ctx.save();
      ctx.globalAlpha = fadeAlpha;
      ctx.drawImage(prevCanvas, 0, 0);
      ctx.restore();
    }

    // Gentle closing fade-to-Royal-Navy over final 0.45s outro release
    if (elapsedSec > totalDurationSec - 0.45) {
      const outT = Math.max(0, Math.min(1, (elapsedSec - (totalDurationSec - 0.45)) / 0.45));
      ctx.save();
      ctx.globalAlpha = outT * 0.42;
      ctx.fillStyle = "#03153a";
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  };

  // Start recording locked to AudioContext clock with monotonic wall-clock fallback
  drawFrame(0);
  recorder.start(500);
  const wallStartMs = performance.now();

  await new Promise<void>((resolve, reject) => {
    let rafId = 0;
    let intervalId = 0;
    let done = false;
    let lastProgressReport = 0;

    const cleanup = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (intervalId) window.clearInterval(intervalId);
      signal.removeEventListener("abort", onAbort);
    };

    const finishRecording = () => {
      if (done) return;
      done = true;
      cleanup();
      try {
        keepAliveOsc.stop();
      } catch {
        // ignore
      }
      drawFrame(totalDurationSec);
      window.setTimeout(() => {
        if (recorder.state !== "inactive") {
          try {
            recorder.requestData();
          } catch {
            // ignore
          }
          try {
            recorder.stop();
          } catch {
            // ignore
          }
        }
        resolve();
      }, 120);
    };

    const onAbort = () => {
      if (done) return;
      done = true;
      cleanup();
      try {
        keepAliveOsc.stop();
      } catch {
        // ignore
      }
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      reject(new Error("EXPORT_CANCELLED"));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const step = () => {
      if (done) return;
      const audioElapsed = Math.max(0, audioCtx.currentTime - startAudioAt);
      const wallElapsed = Math.max(0, (performance.now() - wallStartMs) / 1000);
      // If AudioContext stays suspended in a restricted iframe, smoothly follow wall clock instead of freezing at 28%
      const audioStalled = audioCtx.state !== "running" || (wallElapsed > 0.8 && audioElapsed < 0.05);
      const elapsed = audioStalled ? wallElapsed : audioElapsed;
      drawFrame(Math.min(totalDurationSec, elapsed));

      const nowMs = performance.now();
      if (nowMs - lastProgressReport > 220 || elapsed >= totalDurationSec) {
        lastProgressReport = nowMs;
        let activeIdx = 0;
        for (let i = scenes.length - 1; i >= 0; i--) {
          if (elapsed >= sceneVisualStarts[i]) {
            activeIdx = i;
            break;
          }
        }
        const pctDone = Math.round(Math.min(1, elapsed / totalDurationSec) * 100);
        onProgress({
          phase: "recording",
          label: `Merekam video utuh (16:9) — ${pctDone}% (${scenes[activeIdx].title})...`,
          pct: 28 + Math.round(Math.min(1, elapsed / totalDurationSec) * 58),
          voiceCount: voicedScenes,
          totalScenes: scenes.length,
        });
      }

      if (elapsed >= totalDurationSec) {
        finishRecording();
      }
    };

    const rafLoop = () => {
      if (done) return;
      step();
      if (!done) rafId = window.requestAnimationFrame(rafLoop);
    };
    rafId = window.requestAnimationFrame(rafLoop);
    // Heartbeat fallback ensures recording keeps progressing smoothly even if tab briefly throttles rAF
    intervalId = window.setInterval(step, 80);
  });

  const webmBlob = await stopPromise;
  await audioCtx.close().catch(() => {});

  if (!webmBlob || webmBlob.size < 1024) {
    throw new Error("Hasil rekaman video kosong. Pastikan browser mengizinkan perekaman canvas lalu coba lagi.");
  }

  // Convert WebM -> universal MP4 (H.264/AAC) using server ffmpeg
  onProgress({
    phase: "converting",
    label: "Mengonversi video ke format MP4 HD...",
    pct: 90,
    voiceCount: voicedScenes,
    totalScenes: scenes.length,
  });

  const targetMp4Name = `kaleidoskop-kota-banjar-2026-${durationMode}-16x9.mp4`;
  let lastConvertErr = "";
  const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB chunks stay safely below Cloud Run 32 MB proxy limit

  const cleanServerError = (raw: string, status: number): string => {
    const trimmed = (raw || "").trim();
    if (status === 413) return "Ukuran potongan video terlalu besar (HTTP 413).";
    if (!trimmed) return `HTTP ${status}`;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed?.error) return String(parsed.error);
    } catch {
      // not JSON
    }
    if (trimmed.startsWith("<")) {
      return `HTTP ${status} dari server proxy`;
    }
    return trimmed.slice(0, 180);
  };

  // Strictly convert to MP4 (H.264/AAC) using chunked upload + download — never silently fall back to .webm
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (signal.aborted) throw new Error("EXPORT_CANCELLED");
    let jobId = "";
    try {
      // 1. Initialize server conversion session
      const initResp = await fetch("/api/convert-mp4/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: targetMp4Name,
          mimeType: webmBlob.type || "video/webm",
        }),
        signal,
      });
      if (!initResp.ok) {
        const txt = await initResp.text().catch(() => "");
        lastConvertErr = cleanServerError(txt, initResp.status);
        continue;
      }
      const initData = (await initResp.json()) as { jobId?: string };
      jobId = initData?.jobId ?? "";
      if (!jobId) {
        lastConvertErr = "ID sesi konversi MP4 tidak valid.";
        continue;
      }

      // 2. Upload WebM in 4 MB binary chunks
      const totalUpChunks = Math.max(1, Math.ceil(webmBlob.size / CHUNK_SIZE));
      let uploadFailed = false;
      for (let i = 0; i < totalUpChunks; i++) {
        if (signal.aborted) throw new Error("EXPORT_CANCELLED");
        const start = i * CHUNK_SIZE;
        const end = Math.min(webmBlob.size, start + CHUNK_SIZE);
        const slice = webmBlob.slice(start, end);
        onProgress({
          phase: "converting",
          label: `Mengunggah video ke server (${i + 1}/${totalUpChunks})...`,
          pct: Math.round(86 + ((i + 1) / totalUpChunks) * 6),
          voiceCount: voicedScenes,
          totalScenes: scenes.length,
        });
        const chunkResp = await fetch(`/api/convert-mp4/chunk/${jobId}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: slice,
          signal,
        });
        if (!chunkResp.ok) {
          const txt = await chunkResp.text().catch(() => "");
          lastConvertErr = cleanServerError(txt, chunkResp.status);
          uploadFailed = true;
          break;
        }
      }
      if (uploadFailed) continue;

      // 3. Transcode WebM -> MP4 (H.264/AAC) on server
      onProgress({
        phase: "converting",
        label:
          attempt === 1
            ? "Mengonversi video ke format MP4 HD..."
            : "Mengulang konversi ke format MP4 HD...",
        pct: 93,
        voiceCount: voicedScenes,
        totalScenes: scenes.length,
      });
      const finishResp = await fetch(`/api/convert-mp4/finish/${jobId}`, {
        method: "POST",
        signal,
      });
      if (!finishResp.ok) {
        const txt = await finishResp.text().catch(() => "");
        lastConvertErr = cleanServerError(txt, finishResp.status);
        continue;
      }
      const finishData = (await finishResp.json()) as { totalBytes?: number };
      const totalBytes = Number(finishData?.totalBytes ?? 0);
      if (!totalBytes || totalBytes < 1024) {
        lastConvertErr = "File MP4 hasil konversi kosong.";
        continue;
      }

      // 4. Download MP4 in 4 MB chunks so large HD MP4 responses also bypass proxy limits
      const totalDownChunks = Math.max(1, Math.ceil(totalBytes / CHUNK_SIZE));
      const mp4Parts: BlobPart[] = [];
      let downloadFailed = false;
      for (let i = 0; i < totalDownChunks; i++) {
        if (signal.aborted) throw new Error("EXPORT_CANCELLED");
        const start = i * CHUNK_SIZE;
        const end = Math.min(totalBytes - 1, start + CHUNK_SIZE - 1);
        onProgress({
          phase: "converting",
          label: `Mengunduh MP4 HD (${i + 1}/${totalDownChunks})...`,
          pct: Math.round(94 + ((i + 1) / totalDownChunks) * 5),
          voiceCount: voicedScenes,
          totalScenes: scenes.length,
        });
        const dlResp = await fetch(`/api/convert-mp4/download/${jobId}?start=${start}&end=${end}`, {
          method: "GET",
          signal,
        });
        if (!dlResp.ok) {
          const txt = await dlResp.text().catch(() => "");
          lastConvertErr = cleanServerError(txt, dlResp.status);
          downloadFailed = true;
          break;
        }
        mp4Parts.push(await dlResp.arrayBuffer());
      }
      if (downloadFailed) continue;

      const mp4Blob = new Blob(mp4Parts, { type: "video/mp4" });
      if (mp4Blob.size > 1024) {
        const filename = targetMp4Name;
        const downloadUrl = URL.createObjectURL(mp4Blob);
        const sizeMb = (mp4Blob.size / (1024 * 1024)).toFixed(1);
        triggerDownload(mp4Blob, filename);
        onProgress({
          phase: "done",
          label: `Selesai! ${filename} (${sizeMb} MB) siap diunduh.`,
          pct: 100,
          voiceCount: voicedScenes,
          totalScenes: scenes.length,
          downloadUrl,
          filename,
          format: "mp4",
          sizeMb,
        });
        return {
          filename,
          format: "mp4",
          downloadUrl,
          sizeMb,
          voicedScenes,
          totalScenes: scenes.length,
        };
      }
      lastConvertErr = "File MP4 hasil konversi kosong.";
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.message === "EXPORT_CANCELLED")) {
        throw new Error("EXPORT_CANCELLED");
      }
      lastConvertErr = err instanceof Error ? err.message : "Koneksi ke server konversi terputus.";
    } finally {
      if (jobId) {
        fetch(`/api/convert-mp4/${jobId}`, { method: "DELETE" }).catch(() => {});
      }
    }
    if (attempt === 1) {
      await new Promise((r) => window.setTimeout(r, 900));
    }
  }

  throw new Error(
    `Konversi ke format MP4 gagal (${lastConvertErr || "server tidak merespons"}). Pastikan server konversi aktif lalu klik Export ke MP4 kembali.`
  );
}

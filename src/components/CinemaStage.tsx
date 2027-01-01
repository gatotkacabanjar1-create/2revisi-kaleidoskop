import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Gauge,
  GraduationCap,
  HeartHandshake,
  Minus,
  Shield,
  Sparkles,
  Sprout,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import {
  ASSETS,
  MACRO_INDICATORS,
  PILLARS,
  PillarData,
  SUMMARY_METRICS,
  SceneItem,
  buildSubtitleChunks,
  formatRupiahFull,
  getPillarById,
  resolveSceneCues,
} from "../data/kaleidoskopData";
import { BanjarMapStage } from "./BanjarMapStage";
import { GoldenGauge } from "./GoldenGauge";
import { LightPointer } from "./LightPointer";
import { ParticleField } from "./ParticleField";

export type AspectMode = "16:9" | "9:16";

interface CinemaStageProps {
  scene: SceneItem;
  prevScene?: SceneItem | null;
  totalScenes: number;
  sceneProgress: number;
  overallProgress?: number;
  narrationText: string;
  aspectMode: AspectMode;
  playing: boolean;
  showSubtitles: boolean;
  onJumpToPillar?: (pillarId: string) => void;
  onJumpCueRatio?: (ratio: number) => void;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function getPillarIcon(id: PillarData["id"]) {
  switch (id) {
    case "pangan":
      return Sprout;
    case "lokal":
      return Users;
    case "pacu":
      return Gauge;
    case "didik":
      return GraduationCap;
    case "tahan":
      return Shield;
    case "bantu":
      return HeartHandshake;
  }
}

/** Sweeping gold & white ribbons + delicate 3-leaf botanical emblem from reference mockups */
function PosterRibbons() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1280 720"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 z-10 h-full w-full"
    >
      <defs>
        <linearGradient id="prGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#fff6c2" stopOpacity="0.98" />
          <stop offset="48%" stopColor="#ffd24d" stopOpacity="0.96" />
          <stop offset="100%" stopColor="#d99416" stopOpacity="0.88" />
        </linearGradient>
        <linearGradient id="prWhite" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#d8e8ff" stopOpacity="0.25" />
        </linearGradient>
      </defs>
      <path d="M845,-10 C965,86 1110,128 1300,145 L1300,-10 Z" fill="url(#prWhite)" opacity="0.14" />
      <path
        d="M865,-10 C990,78 1128,112 1300,126"
        fill="none"
        stroke="url(#prGold)"
        strokeWidth="13"
        strokeLinecap="round"
      />
      <path
        d="M908,-10 C1022,62 1146,94 1300,104"
        fill="none"
        stroke="#ffffff"
        strokeWidth="6"
        strokeLinecap="round"
        opacity="0.9"
      />
      {/* Top-right delicate white 3-leaf outline emblem */}
      <g transform="translate(1158, 18) scale(0.84)" fill="none" stroke="#ffffff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" opacity="0.88">
        <path d="M46 78 C20 62 12 36 16 14 C36 18 54 34 46 78 Z" />
        <path d="M46 78 C46 46 60 18 82 4 C88 28 76 58 46 78 Z" />
        <path d="M46 78 C66 64 90 52 108 42 C102 62 78 78 46 78 Z" />
      </g>
      <path
        d="M-20,572 C135,652 310,696 520,735"
        fill="none"
        stroke="url(#prGold)"
        strokeWidth="10"
        strokeLinecap="round"
        opacity="0.85"
      />
      <path
        d="M-20,590 C145,670 320,710 545,745"
        fill="none"
        stroke="#ffffff"
        strokeWidth="4.5"
        strokeLinecap="round"
        opacity="0.68"
      />
    </svg>
  );
}

/** Three small gold swoosh accent marks left of hero titles */
function GoldSwooshes() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 42 46"
      className="h-7 w-7 sm:h-8 sm:w-8 shrink-0 -mr-0.5 mb-1 drop-shadow-[0_2px_8px_rgba(255,210,77,0.7)]"
    >
      <path d="M36 12 C24 8 15 4 8 4" stroke="#ffe27a" strokeWidth="4.5" strokeLinecap="round" fill="none" />
      <path d="M38 24 C24 22 12 20 3 23" stroke="#ffd24d" strokeWidth="5" strokeLinecap="round" fill="none" />
      <path d="M34 36 C22 36 14 38 7 42" stroke="#f5b800" strokeWidth="4.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** Automatically scales wide numeric values down smoothly so italic KPI digits never clip inside narrow cards */
function AutoFitValue({ children }: { children: React.ReactNode }) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;

    const measure = () => {
      const avail = outer.clientWidth;
      const needed = inner.scrollWidth;
      if (avail <= 0 || needed <= 0) return;
      const next = needed > avail ? Math.max(0.54, avail / needed) : 1;
      setScale((prev) => (Math.abs(prev - next) > 0.01 ? next : prev));
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(outer);
    return () => ro.disconnect();
  }, [children]);

  return (
    <div
      ref={outerRef}
      className="relative z-10 flex w-full min-w-0 items-center justify-center overflow-visible"
    >
      <span
        ref={innerRef}
        className="inline-block whitespace-nowrap pl-[0.06em] pr-[0.18em] font-display font-black italic tracking-tight leading-none tabular-nums drop-shadow-[0_3px_10px_rgba(0,10,40,0.85)]"
        style={{
          transform: scale < 0.995 ? `scale(${scale})` : undefined,
          transformOrigin: "center center",
        }}
      >
        {children}
      </span>
    </div>
  );
}

/** Glossy blue-gold poster KPI card with overlapping top white/gold circular icon medallion */
function PosterKpiCard({
  icon: Icon,
  valueNode,
  labelLine1,
  labelLine2,
  className = "",
  highlight = false,
}: {
  icon: React.ComponentType<{ className?: string }>;
  valueNode: React.ReactNode;
  labelLine1: string;
  labelLine2?: string;
  className?: string;
  highlight?: boolean;
}) {
  return (
    <div className={`relative min-w-0 pt-6 ${className}`}>
      <div className="poster-medallion absolute left-1/2 top-0 z-20 flex h-11 w-11 sm:h-13 sm:w-13 -translate-x-1/2 items-center justify-center rounded-full">
        <Icon className="h-5 w-5 sm:h-6 sm:w-6 text-[#062b75]" />
      </div>
      <div
        className={`poster-card relative flex h-full min-w-0 flex-col items-center justify-center overflow-hidden rounded-2xl px-2 sm:px-3 pb-3 pt-7 sm:pt-8 text-center ${
          highlight ? "shadow-[0_0_26px_rgba(255,210,77,0.62)]" : ""
        }`}
      >
        <ArrowUpRight
          aria-hidden="true"
          className="pointer-events-none absolute -right-2 top-3 h-16 w-16 text-white/[0.08]"
          strokeWidth={2.4}
        />
        <AutoFitValue>{valueNode}</AutoFitValue>
        <div className="relative z-10 mt-1.5 w-full break-words text-xs sm:text-[13px] lg:text-[14.5px] font-extrabold leading-tight text-white">
          {labelLine1}
        </div>
        {labelLine2 && (
          <div className="relative z-10 w-full break-words text-xs sm:text-[13px] lg:text-[14.5px] font-black leading-tight text-[#ffe27a]">
            {labelLine2}
          </div>
        )}
      </div>
    </div>
  );
}

/** Iconic white capsule ribbon with Royal Blue circular bar chart badge */
function PosterRibbon({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div
      className={`poster-ribbon inline-flex max-w-full items-center gap-2 rounded-full py-1 pl-1.5 pr-4 ${className}`}
    >
      <span className="flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-full bg-[#062b75] shadow-inner">
        <BarChart3 className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#ffd24d]" />
      </span>
      <span className="text-xs sm:text-sm lg:text-[15.5px] font-black tracking-tight text-[#062463] leading-tight">
        {text}
      </span>
    </div>
  );
}

export function CinemaStage({
  scene,
  prevScene,
  totalScenes: _totalScenes,
  sceneProgress,
  overallProgress,
  narrationText,
  aspectMode,
  playing,
  showSubtitles,
  onJumpToPillar,
  onJumpCueRatio,
}: CinemaStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const isVertical = aspectMode === "9:16";
  const pillar = getPillarById(scene.pillarId);

  const resolvedCues = useMemo(
    () => resolveSceneCues(scene, narrationText),
    [scene, narrationText]
  );

  const activeCue = useMemo(() => {
    const found = resolvedCues.find(
      (c) => sceneProgress >= c.startRatio && sceneProgress <= c.endRatio
    );
    return (
      found ??
      (sceneProgress < (resolvedCues[0]?.startRatio ?? 0)
        ? null
        : resolvedCues[resolvedCues.length - 1] ?? null)
    );
  }, [resolvedCues, sceneProgress]);

  const activeTarget = activeCue?.targetKey ?? "";
  const animT = easeOutCubic(Math.min(1, sceneProgress * 1.65));

  const sentenceChunks = useMemo(() => buildSubtitleChunks(narrationText), [narrationText]);
  const activeSubtitle = useMemo(() => {
    if (sentenceChunks.length === 0) return { words: [] as string[], activeWordIdx: -1 };
    let chunk = sentenceChunks[0];
    for (let i = 0; i < sentenceChunks.length; i++) {
      if (sceneProgress >= sentenceChunks[i].startRatio) {
        chunk = sentenceChunks[i];
      } else {
        break;
      }
    }
    const localSpan = Math.max(0.01, chunk.endRatio - chunk.startRatio);
    const localProgress = Math.max(0, Math.min(0.999, (sceneProgress - chunk.startRatio) / localSpan));
    let activeWordIdx = chunk.words.length - 1;
    for (let i = 0; i < chunk.wordEndRatios.length; i++) {
      if (localProgress <= chunk.wordEndRatios[i]) {
        activeWordIdx = i;
        break;
      }
    }
    return {
      words: chunk.words,
      activeWordIdx,
    };
  }, [sentenceChunks, sceneProgress]);

  const activeActivityIndex = activeTarget.startsWith("act-")
    ? parseInt(activeTarget.replace("act-", ""), 10)
    : -1;
  const activeActivity =
    pillar && activeActivityIndex >= 0 ? pillar.activities[activeActivityIndex] : null;

  const scene05CueStarts = useMemo(() => {
    if (scene.kind !== "summary-gauge") {
      return { novStart: 0.35, finalStart: 0.56, deltaStart: 0.74 };
    }
    const novCue = resolvedCues.find((c) => c.id === "c5g-1");
    const finalCue = resolvedCues.find((c) => c.id === "c5g-2");
    const deltaCue = resolvedCues.find((c) => c.id === "c5g-3");
    return {
      novStart: novCue?.startRatio ?? 0.35,
      finalStart: finalCue?.startRatio ?? 0.56,
      deltaStart: deltaCue?.startRatio ?? 0.74,
    };
  }, [scene.kind, resolvedCues]);

  const gaugeDisplayValue = useMemo(() => {
    const { novStart, finalStart } = scene05CueStarts;
    if (sceneProgress < novStart) {
      const t = easeOutCubic(Math.min(1, sceneProgress / Math.max(0.14, novStart * 0.72)));
      return SUMMARY_METRICS.efektivitas2025 * t;
    }
    if (sceneProgress < finalStart) {
      const t = easeOutCubic(
        Math.min(1, (sceneProgress - novStart) / Math.max(0.08, (finalStart - novStart) * 0.7))
      );
      return (
        SUMMARY_METRICS.efektivitas2025 +
        (SUMMARY_METRICS.efektivitasNov24 - SUMMARY_METRICS.efektivitas2025) * t
      );
    }
    const t = easeOutCubic(Math.min(1, (sceneProgress - finalStart) / 0.12));
    return (
      SUMMARY_METRICS.efektivitasNov24 +
      (SUMMARY_METRICS.efektivitasFinal - SUMMARY_METRICS.efektivitasNov24) * t
    );
  }, [sceneProgress, scene05CueStarts]);

  const rupiahDisplayValue = useMemo(() => {
    const { novStart, deltaStart } = scene05CueStarts;
    if (sceneProgress < deltaStart) {
      const t = easeOutCubic(Math.min(1, sceneProgress / Math.max(0.2, novStart + 0.1)));
      return SUMMARY_METRICS.realisasiNov24Rp * t;
    }
    const t = easeOutCubic(Math.min(1, (sceneProgress - deltaStart) / 0.18));
    return SUMMARY_METRICS.realisasiNov24Rp + SUMMARY_METRICS.deltaRealisasiRp * t;
  }, [sceneProgress, scene05CueStarts]);

  return (
    <div
      ref={stageRef}
      className={`relative mx-auto flex flex-col overflow-hidden rounded-2xl border-2 border-[#ffd24d]/85 shadow-2xl shadow-[#000a24]/95 select-none ${
        isVertical
          ? "w-full max-w-[400px] sm:max-w-[430px] min-h-[640px]"
          : "w-full lg:aspect-video lg:min-h-[600px] xl:min-h-[648px]"
      }`}
      style={{
        background:
          "linear-gradient(118deg, #021036 0%, #062b78 44%, #0b4db8 80%, #041d54 100%)",
      }}
    >
      {/* Real attached Kota Banjar landmark backdrops — EXACTLY 2 PHOTOS per scene with smooth gradient cross-fade! */}
      {scene.kind === "map-overview" && !isVertical && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 z-[2] h-[56%] w-[68%] overflow-hidden poster-photo-feather"
        >
          <img
            src={ASSETS.situMustika}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute left-0 top-0 h-full w-[64%] object-cover object-[50%_38%] videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to right, #000 58%, transparent 100%)",
              maskImage: "linear-gradient(to right, #000 58%, transparent 100%)",
            }}
          />
          <img
            src={ASSETS.tuguJabar}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute right-0 top-0 h-full w-[64%] object-cover object-[50%_58%] videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to right, transparent 0%, #000 42%)",
              maskImage: "linear-gradient(to right, transparent 0%, #000 42%)",
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#042164]/16 to-[#042164]" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#042164]/82 via-[#073494]/18 to-transparent" />
          <div
            className="absolute inset-y-0 left-1/2 w-[30%] -translate-x-1/2"
            style={{
              background:
                "radial-gradient(ellipse 65% 75% at 50% 45%, rgba(12, 74, 184, 0.24) 0%, transparent 72%)",
            }}
          />
        </div>
      )}

      {scene.kind === "macro" && !isVertical && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 z-[2] h-[60%] w-[68%] overflow-hidden poster-photo-feather"
        >
          <img
            src={ASSETS.geloraBanjar}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute left-0 top-0 h-full w-[64%] object-cover object-center videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to right, #000 58%, transparent 100%)",
              maskImage: "linear-gradient(to right, #000 58%, transparent 100%)",
            }}
          />
          <img
            src={ASSETS.monumenAlunAlun}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute right-0 top-0 h-full w-[64%] object-cover object-[50%_40%] videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to right, transparent 0%, #000 42%)",
              maskImage: "linear-gradient(to right, transparent 0%, #000 42%)",
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#042164]/14 to-[#042164]" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#042164]/80 via-[#073494]/16 to-transparent" />
          <div
            className="absolute inset-y-0 left-1/2 w-[30%] -translate-x-1/2"
            style={{
              background:
                "radial-gradient(ellipse 65% 75% at 50% 45%, rgba(12, 74, 184, 0.24) 0%, transparent 72%)",
            }}
          />
        </div>
      )}

      {scene.kind === "pillars-grid" && !isVertical && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 z-[2] h-[60%] w-[68%] overflow-hidden poster-photo-feather"
        >
          <img
            src={ASSETS.masjidBanjar}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute left-0 top-0 h-full w-[64%] object-cover object-[50%_30%] videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to right, #000 58%, transparent 100%)",
              maskImage: "linear-gradient(to right, #000 58%, transparent 100%)",
            }}
          />
          <img
            src={ASSETS.jembatanPelangi}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute right-0 top-0 h-full w-[64%] object-cover object-center videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to right, transparent 0%, #000 42%)",
              maskImage: "linear-gradient(to right, transparent 0%, #000 42%)",
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#042164]/14 to-[#042164]" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#042164]/78 via-[#073494]/14 to-transparent" />
          <div
            className="absolute inset-y-0 left-1/2 w-[30%] -translate-x-1/2"
            style={{
              background:
                "radial-gradient(ellipse 65% 75% at 50% 45%, rgba(12, 74, 184, 0.24) 0%, transparent 72%)",
            }}
          />
        </div>
      )}

      {scene.kind === "summary-gauge" && !isVertical && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-[2] w-[60%] overflow-hidden poster-photo-feather"
        >
          <img
            src={ASSETS.masjidBanjar}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-x-0 top-0 h-[62%] w-full object-cover object-[50%_34%] videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to bottom, #000 52%, transparent 100%)",
              maskImage: "linear-gradient(to bottom, #000 52%, transparent 100%)",
            }}
          />
          <img
            src={ASSETS.jembatanPelangi}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-x-0 bottom-0 h-[62%] w-full object-cover object-center videotron-photo"
            style={{
              WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, #000 44%)",
              maskImage: "linear-gradient(to bottom, transparent 0%, #000 44%)",
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#042164]/84 via-[#073494]/22 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#03194e]/55 via-transparent to-[#042164]/20" />
          <div
            className="absolute inset-x-0 top-1/2 h-[28%] -translate-y-1/2"
            style={{
              background:
                "linear-gradient(to bottom, transparent 0%, rgba(10, 62, 162, 0.28) 50%, transparent 100%)",
            }}
          />
        </div>
      )}

      {/* Full-bleed right-side Kantor Wali Kota backdrop for Opening & Closing (zero box wall!) */}
      {(scene.kind === "opening" || scene.kind === "closing") && !isVertical && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-[2] w-[62%] overflow-hidden poster-photo-feather"
        >
          <img
            src={scene.kind === "opening" ? ASSETS.kantorHero : ASSETS.kantorClosing}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover object-center animate-ken-burns videotron-photo"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#042164]/75 via-[#073494]/18 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#03194e]/55 via-transparent to-[#042164]/20" />
        </div>
      )}

      {/* Unified seamless feathered right-side Pillar Photo for ALL 6 Program Berdaya pillars (Berdaya Pangan pattern, zero hard box, BOTH Wali & Wakil clear!) */}
      {scene.kind === "pillar-detail" && pillar && !isVertical && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 right-0 z-[2] w-[58%] overflow-hidden ${
            pillar.photoFit === "contain" ? "poster-photo-feather-soft" : "poster-photo-feather"
          }`}
        >
          {/* Ambient blurred matching backdrop filling full height seamlessly */}
          <img
            src={pillar.photo}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-0 h-full w-full scale-110 object-cover blur-2xl opacity-55 videotron-photo"
          />

          {pillar.photoFit === "contain" ? (
            /* Full uncropped group width placed strictly clear of left KPI cards, smoothly feathered top/bottom/left */
            <div
              className="absolute right-0 top-1/2 z-10 w-[86%] -translate-y-1/2 overflow-hidden"
              style={{
                WebkitMaskImage:
                  pillar.id === "bantu"
                    ? "linear-gradient(to right, transparent 0%, #000 5%), linear-gradient(to bottom, transparent 0%, #000 13%, #000 84%, transparent 100%)"
                    : "linear-gradient(to right, transparent 0%, #000 9%), linear-gradient(to bottom, transparent 0%, #000 14%, #000 85%, transparent 100%)",
                WebkitMaskComposite: "source-in",
                maskImage:
                  pillar.id === "bantu"
                    ? "linear-gradient(to right, transparent 0%, #000 5%), linear-gradient(to bottom, transparent 0%, #000 13%, #000 84%, transparent 100%)"
                    : "linear-gradient(to right, transparent 0%, #000 9%), linear-gradient(to bottom, transparent 0%, #000 14%, #000 85%, transparent 100%)",
                maskComposite: "intersect",
              }}
            >
              {pillar.photoCropRightPct ? (
                <img
                  src={pillar.photo}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="block h-auto max-w-none videotron-photo"
                  style={{
                    width: `${(10000 / (100 - pillar.photoCropRightPct)).toFixed(2)}%`,
                  }}
                />
              ) : (
                <img
                  src={pillar.photo}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="block h-auto w-full videotron-photo"
                />
              )}
            </div>
          ) : (
            /* Seamless full-height feathered cover for centered-group pillars (Lokal, Pacu, Tahan) */
            <img
              src={pillar.photo}
              alt=""
              referrerPolicy="no-referrer"
              className="relative z-10 h-full w-full object-cover videotron-photo"
              style={{ objectPosition: pillar.photoObjectPosition ?? "50% 35%" }}
            />
          )}

          {/* Soft blue atmospheric blending edges (minimal left tint on bantu/didik/pangan so Pak Wakil stays sharp & bright) */}
          <div
            className="absolute inset-0 z-20"
            style={{
              background:
                pillar.photoFit === "contain"
                  ? "linear-gradient(to right, rgba(4,33,100,0.88) 0%, rgba(4,33,100,0.34) 15%, rgba(7,52,148,0.03) 28%, transparent 45%)"
                  : "linear-gradient(to right, rgba(4,33,100,0.78) 0%, rgba(7,52,148,0.16) 36%, transparent 64%)",
            }}
          />
          <div className="absolute inset-0 z-20 bg-gradient-to-t from-[#03194e]/55 via-transparent to-[#042164]/28" />
        </div>
      )}

      {/* Subtle sunburst glow overlay */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[3]"
        style={{
          background:
            "radial-gradient(ellipse 52% 60% at 18% 45%, rgba(28, 122, 255, 0.28) 0%, transparent 66%), radial-gradient(ellipse 46% 42% at 12% 90%, rgba(255, 212, 87, 0.18) 0%, transparent 62%)",
        }}
      />

      {/* Glossy SVG gold & white corner ribbons across all scenes */}
      <PosterRibbons />

      <ParticleField
        accentHex="#ffd24d"
        playing={playing}
        density={isVertical ? 14 : 22}
      />

      {/* Minimal top-left Kota Banjar masthead ONLY (zero duplicate right-side scene title) */}
      <div className="relative z-30 shrink-0 flex items-center gap-2.5 sm:gap-3 px-5 sm:px-7 pt-3 pb-1">
        <div className="flex items-center justify-center rounded-lg bg-white p-1 shadow-[0_0_12px_rgba(255,226,122,0.45)] ring-2 ring-[#ffd24d] shrink-0">
          <img
            src={ASSETS.lambangKota}
            alt="Lambang Kota Banjar"
            referrerPolicy="no-referrer"
            className="h-7 w-6 sm:h-9 sm:w-8 object-contain"
          />
        </div>
        <div className="leading-none">
          <div className="font-display text-sm sm:text-lg lg:text-xl font-black tracking-wide text-white drop-shadow-[0_2px_8px_rgba(0,10,40,0.9)]">
            KOTA BANJAR
          </div>
          <div className="my-1 h-[1.5px] w-full bg-gradient-to-r from-[#ffd24d] via-white/90 to-transparent" />
          <div className="text-[10px] sm:text-[11px] font-extrabold tracking-[0.26em] text-white/95">
            JAWA BARAT
          </div>
        </div>
      </div>

      {/* Outgoing soft crossfade */}
      {prevScene && prevScene.id !== scene.id && (
        <div
          key={`xfade-${prevScene.id}-${scene.id}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 animate-scene-out overflow-hidden"
        >
          <img
            src={prevScene.photo}
            alt=""
            className="h-full w-full object-cover opacity-22 blur-sm scale-105 videotron-photo"
          />
          <div className="absolute inset-0 bg-[#031746]/72" />
        </div>
      )}

      {/* Main dynamic scene body */}
      <div
        key={scene.id}
        className="relative z-20 animate-scene-in flex-1 min-h-0 flex flex-col justify-center px-4 sm:px-6 lg:px-7 py-1.5 sm:py-2"
      >
        {/* SCENE 01: OPENING — STRICT NON-OVERLAPPING MOCKUP LAYOUT */}
        {scene.kind === "opening" && (
          <div
            className={`relative grid flex-1 min-h-0 w-full items-stretch gap-3 sm:gap-4 ${
              isVertical ? "grid-cols-1" : "grid-cols-1 md:grid-cols-[56fr_44fr]"
            }`}
          >
            {/* Left column: moderate title + ribbon + 3 medallion KPI cards (strictly clear of right photo!) */}
            <div
              data-pointer-target="title"
              data-pointer-align="corner"
              className={`flex flex-col justify-center py-1 min-w-0 ${
                activeTarget === "title" ? "cue-ring-blink" : ""
              }`}
            >
              <div className="flex items-end gap-1">
                <GoldSwooshes />
                <h1 className="font-display font-black uppercase italic tracking-tight leading-[0.98] poster-title-shadow text-2xl sm:text-[2.25rem] lg:text-[2.75rem] xl:text-[3.05rem]">
                  <span className="text-white">BANJAR </span>
                  <span className="text-gold-gradient">BERDAYA</span>
                </h1>
              </div>
              <div className="pl-2 sm:pl-3">
                <div className="font-display font-black uppercase italic tracking-tight leading-[0.98] text-white poster-title-shadow text-[1.85rem] sm:text-[2.55rem] lg:text-[3.1rem] xl:text-[3.4rem]">
                  BANGUN MASAGI
                </div>
                <div className="mt-1 h-1.5 w-[76%] rounded-full bg-gradient-to-r from-[#ffd24d] via-[#fff5bd] to-transparent" />
              </div>

              <div className="mt-3 pl-1">
                <PosterRibbon text="Kaleidoskop Capaian Kinerja Kota Banjar 2026" />
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-3">
                <PosterKpiCard
                  icon={TrendingUp}
                  valueNode={
                    <span className="text-xl sm:text-[1.75rem] lg:text-[2.15rem] text-white whitespace-nowrap">
                      99,02<span className="text-[#ffe27a] text-base sm:text-xl">%</span>
                    </span>
                  }
                  labelLine1="Realisasi"
                  labelLine2="6 Pilar"
                />
                <PosterKpiCard
                  icon={Wallet}
                  valueNode={
                    <span className="text-base sm:text-[1.4rem] lg:text-[1.8rem] text-white whitespace-nowrap">
                      <span className="text-[#ffe27a] text-xs sm:text-base mr-0.5">Rp</span>
                      82,90
                      <span className="text-[#ffe27a] text-xs sm:text-base ml-0.5">M</span>
                    </span>
                  }
                  labelLine1="Total Realisasi"
                  labelLine2="6 Pilar"
                />
                <PosterKpiCard
                  icon={Users}
                  valueNode={
                    <span className="text-base sm:text-[1.45rem] lg:text-[1.85rem] text-white whitespace-nowrap">
                      <span className="text-[#ffe27a] text-xs sm:text-base mr-0.5">IPM</span>
                      76,25
                    </span>
                  }
                  labelLine1="Indeks Pembangunan"
                  labelLine2="Manusia"
                />
              </div>
            </div>

            {/* Right column: Full-bleed open leaders standing tall over Kantor Wali Kota + sleek bottom-right 2-line nameplate */}
            <div
              data-pointer-target="leaders"
              data-pointer-align="top"
              className={`relative flex flex-col items-center justify-end min-h-[250px] ${
                isVertical ? "overflow-hidden rounded-2xl border-2 border-[#ffd457]" : ""
              } ${activeTarget === "leaders" ? "cue-blink" : ""}`}
            >
              {isVertical && (
                <>
                  <img
                    src={ASSETS.kantorHero}
                    alt=""
                    aria-hidden="true"
                    referrerPolicy="no-referrer"
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center animate-ken-burns videotron-photo"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#021238]/80 via-[#062a78]/18 to-[#062a78]/26" />
                </>
              )}

              <div className="relative z-10 grid grid-cols-2 items-end justify-items-center flex-1 min-h-0 w-full px-1 pt-0 overflow-visible">
                <div className="relative z-20 flex h-full w-full items-end justify-center">
                  <img
                    src={ASSETS.walikota}
                    alt="Wali Kota Banjar Ir. H. Sudarsono"
                    referrerPolicy="no-referrer"
                    className="h-[106%] max-w-[116%] w-auto object-contain object-bottom scale-[1.04] origin-bottom translate-x-2 sm:translate-x-4 brightness-[1.11] contrast-[1.06] drop-shadow-[0_14px_26px_rgba(0,10,40,0.88)]"
                  />
                </div>
                <div className="relative z-10 flex h-full w-full items-end justify-center">
                  <img
                    src={ASSETS.wakilWalikota}
                    alt="Wakil Wali Kota Banjar Dr. H. Supriana, M.Pd."
                    referrerPolicy="no-referrer"
                    className="h-[101%] max-w-[112%] w-auto object-contain object-bottom origin-bottom -translate-x-1 sm:-translate-x-2 brightness-[1.06] contrast-[1.05] drop-shadow-[0_12px_20px_rgba(0,10,40,0.75)]"
                  />
                </div>
              </div>

              <div
                className={`poster-card relative z-20 text-center py-2 px-4 leading-snug text-white shrink-0 ${
                  isVertical ? "w-full rounded-none rounded-t-xl border-x-0 border-b-0" : "w-[96%] rounded-2xl mb-1"
                }`}
              >
                <div className="text-xs sm:text-sm lg:text-[15.5px] font-bold tracking-tight">
                  Wali Kota <span className="font-black text-[#ffe27a]">Ir. H. Sudarsono</span>
                </div>
                <div className="text-xs sm:text-sm lg:text-[15.5px] font-bold tracking-tight mt-0.5">
                  Wakil Wali Kota <span className="font-black text-[#ffe27a]">Dr. H. Supriana, M.Pd.</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* SCENE 02: ENLARGED DUAL MAP MATCHING MOCKUP */}
        {scene.kind === "map-overview" && (
          <BanjarMapStage
            activeTarget={activeTarget}
            sceneProgress={sceneProgress}
            isVertical={isVertical}
            onJumpCue={(key) => {
              const cue = resolvedCues.find((c) => c.targetKey === key);
              if (cue && onJumpCueRatio) onJumpCueRatio(cue.startRatio + 0.01);
            }}
          />
        )}

        {/* SCENE 03: MACRO INDICATORS — COMPACT ENLARGED BAR CHARTS SO REAL LANDMARKS SHINE ABOVE */}
        {scene.kind === "macro" && (
          <div className="relative flex flex-1 min-h-0 flex-col justify-end gap-2.5 sm:gap-3 pb-1">
            {/* Moderate headline + white capsule ribbon with clear view of Gelora & Monumen Alun-Alun */}
            <div className="flex flex-col items-start shrink-0 pt-2 sm:pt-4 lg:pt-8">
              <div className="flex items-end gap-1">
                <GoldSwooshes />
                <h2 className="font-display font-black italic uppercase tracking-tight leading-[1.08] pr-3 poster-title-shadow text-2xl sm:text-[2.0rem] lg:text-[2.3rem]">
                  <span className="text-gold-gradient">INDIKATOR MAKRO</span>{" "}
                  <span className="text-white">2025 KE 2026</span>
                </h2>
              </div>
              <div className="mt-1.5 pl-1">
                <PosterRibbon text="Efektivitas 99,02% · Total Realisasi Rp 82,90 M" />
              </div>
            </div>

            {/* 4 Slightly Compacted Glossy Medallion Cards so background landmark icons stay clearly visible */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5 items-stretch">
              {MACRO_INDICATORS.map((m, idx) => {
                const isActive = activeTarget === m.id;
                const mCue = resolvedCues.find((c) => c.targetKey === m.id);
                const mStart = mCue?.startRatio ?? 0;
                const mSpan = Math.max(0.12, (mCue?.endRatio ?? 1) - mStart);
                const localT =
                  sceneProgress >= (mCue?.endRatio ?? 1)
                    ? 1
                    : sceneProgress < mStart
                      ? 0
                      : easeOutCubic(Math.min(1, (sceneProgress - mStart) / (mSpan * 0.65)));
                const interpVal = m.value2025 + (m.value2026 - m.value2025) * localT;
                const formatted =
                  interpVal.toFixed(2).replace(".", ",") + (m.unit === "%" ? "%" : "");
                const Icon =
                  m.direction === "up-good"
                    ? ArrowUpRight
                    : m.direction === "down-good"
                      ? ArrowDownRight
                      : Minus;

                const h2025 = Math.max(
                  26,
                  Math.min(96, ((m.value2025 - m.chartMin) / (m.chartMax - m.chartMin)) * 100)
                );
                const h2026Target = Math.max(
                  26,
                  Math.min(96, ((m.value2026 - m.chartMin) / (m.chartMax - m.chartMin)) * 100)
                );
                const h2026 = h2025 + (h2026Target - h2025) * localT;
                const displayTitle = m.id === "tpt" ? "Pengangguran Terbuka" : m.shortLabel;

                return (
                  <div
                    key={m.id}
                    data-pointer-target={m.id}
                    data-pointer-align="corner"
                    onClick={() => {
                      const cue = resolvedCues.find((c) => c.targetKey === m.id);
                      if (cue && onJumpCueRatio) onJumpCueRatio(cue.startRatio + 0.01);
                    }}
                    className={`relative pt-5 cursor-pointer transition-transform duration-300 flex flex-col ${
                      isActive ? "scale-[1.02] z-10 cue-blink" : ""
                    }`}
                  >
                    <div className="poster-medallion absolute left-1/2 top-0 z-20 flex h-10 w-10 -translate-x-1/2 items-center justify-center rounded-full">
                      <Icon className="h-5 w-5 text-[#062b75]" />
                    </div>
                    <div className="poster-card flex flex-1 min-h-0 flex-col justify-between overflow-hidden rounded-2xl px-3 pb-2.5 pt-6">
                      <div className="text-center">
                        <div className="min-h-[2.2em] flex items-center justify-center text-xs sm:text-[13px] lg:text-[14.5px] font-black uppercase text-white leading-tight">
                          {displayTitle}
                        </div>
                        <div
                          className={`mt-0.5 font-display font-black italic tabular-nums text-3xl sm:text-[2.2rem] lg:text-[2.55rem] leading-none poster-title-shadow ${
                            idx % 2 === 0 ? "text-white" : "text-[#ffe27a]"
                          }`}
                        >
                          {formatted}
                        </div>
                        <div className="mt-1 text-xs sm:text-sm font-mono font-black text-[#ffe27a]">
                          {m.deltaLabel}
                        </div>
                      </div>

                      {/* Slightly more compact comparison bars */}
                      <div className="mt-2 flex flex-col justify-end">
                        <div className="grid grid-cols-2 gap-2 text-center mb-1">
                          <span className="text-[11px] sm:text-xs font-mono font-extrabold text-[#dbe9ff] tabular-nums whitespace-nowrap">
                            {m.value2025.toFixed(2).replace(".", ",")}
                          </span>
                          <span className="text-[11px] sm:text-xs font-mono font-black text-[#ffe27a] tabular-nums whitespace-nowrap">
                            {m.value2026.toFixed(2).replace(".", ",")}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-3 items-end h-[66px] sm:h-[74px] border-b-2 border-white/35 px-2 pb-0.5">
                          <div className="h-full flex items-end">
                            <div
                              className="w-full rounded-t-md bg-[#9ec5ff]/90 transition-all duration-300"
                              style={{ height: `${h2025}%` }}
                            />
                          </div>
                          <div className="h-full flex items-end">
                            <div
                              className="w-full rounded-t-md transition-all duration-300"
                              style={{
                                height: `${h2026}%`,
                                background: "linear-gradient(180deg, #fff6c2, #f5b800)",
                                boxShadow: isActive ? "0 0 16px rgba(255,210,77,0.85)" : undefined,
                              }}
                            />
                          </div>
                        </div>
                        <div className="mt-1 grid grid-cols-2 gap-2 text-center text-[11px] sm:text-xs font-black text-white">
                          <span>2025</span>
                          <span className="text-[#ffe27a]">2026</span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* SCENE 04: ENAM PILAR — 2 REAL PHOTOS (MASJID AGUNG + JEMBATAN PELANGI) ABOVE 3x2 CARDS */}
        {scene.kind === "pillars-grid" && (
          <div className="relative flex flex-1 min-h-0 flex-col justify-end gap-3 pb-1">
            <div className="flex flex-col items-start shrink-0 pt-2 sm:pt-4 lg:pt-8">
              <div className="flex items-end gap-1">
                <GoldSwooshes />
                <h2 className="font-display font-black italic uppercase tracking-tight leading-[1.08] pr-3 poster-title-shadow text-2xl sm:text-[2.1rem] lg:text-[2.5rem]">
                  <span className="text-gold-gradient">ENAM PILAR</span>{" "}
                  <span className="text-white">PROGRAM BERDAYA</span>
                </h2>
              </div>
              <div className="mt-1.5 pl-1">
                <PosterRibbon text="Kaleidoskop Capaian Kinerja Enam Pilar Kota Banjar 2026" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-3.5 items-stretch md:max-h-[308px]">
              {PILLARS.map((p) => {
                const isActive = activeTarget === p.id;
                const Icon = getPillarIcon(p.id);
                const barWidth = isActive
                  ? p.kinerjaFinal
                  : Math.min(p.kinerjaFinal, 38 + animT * 62);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-pointer-target={p.id}
                    data-pointer-align="corner"
                    onClick={() => onJumpToPillar?.(p.id)}
                    className={`poster-card relative flex h-full items-center gap-3 sm:gap-4 overflow-hidden rounded-2xl p-3 sm:p-3.5 text-left transition-all duration-300 cursor-pointer ${
                      isActive ? "scale-[1.02] shadow-[0_0_28px_rgba(255,210,77,0.68)] cue-blink z-10" : ""
                    }`}
                  >
                    <ArrowUpRight
                      aria-hidden="true"
                      className="pointer-events-none absolute -right-2 -bottom-2 h-20 w-20 text-white/[0.07]"
                      strokeWidth={2.5}
                    />
                    {/* Left white/gold circular icon medallion matching reference mockup */}
                    <div className="poster-medallion flex h-14 w-14 sm:h-16 sm:w-16 shrink-0 items-center justify-center rounded-full">
                      <Icon className="h-7 w-7 sm:h-8 sm:w-8 text-[#062b75]" />
                    </div>

                    {/* Right info column with generous space, zero truncation */}
                    <div className="relative z-10 flex flex-1 min-w-0 flex-col justify-center gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-black text-[#c8dcff]">
                          PILAR {p.number}
                        </span>
                        <span className="font-display font-black italic tabular-nums whitespace-nowrap pr-1 text-2xl sm:text-[1.9rem] lg:text-[2.1rem] text-[#ffe27a] leading-none poster-title-shadow">
                          {p.kinerjaFinal.toFixed(2).replace(".", ",")}%
                        </span>
                      </div>
                      <div className="font-display font-black italic uppercase text-base sm:text-lg lg:text-[1.22rem] text-white leading-tight poster-title-shadow">
                        {p.name}
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-white/22 overflow-hidden">
                        <div
                          className="relative h-full rounded-full bar-shimmer transition-all duration-500"
                          style={{
                            width: `${barWidth}%`,
                            background: "linear-gradient(90deg, #f5b800, #fff6c2)",
                          }}
                        />
                      </div>
                      <div className="font-mono font-black text-base sm:text-lg text-white tabular-nums leading-none mt-0.5">
                        {p.anggaranFinalShort}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* SCENE 05: REKONSILIASI FINAL — GAUGE ON RIGHT + 3 MEDALLION KPI CARDS */}
        {scene.kind === "summary-gauge" && (
          <div className="relative flex flex-1 min-h-0 w-full flex-col justify-center gap-3 py-1">
            {/* Top row: Left title + ribbon, Right enlarged golden circular gauge */}
            <div
              className={`grid w-full flex-1 min-h-0 items-center gap-4 ${
                isVertical ? "grid-cols-1" : "grid-cols-1 md:grid-cols-[58fr_42fr]"
              }`}
            >
              <div className="flex flex-col justify-center gap-3 min-w-0">
                <div>
                  <div className="flex items-end gap-1">
                    <GoldSwooshes />
                    <h2 className="font-display font-black italic uppercase tracking-tight leading-[1.08] pr-3 poster-title-shadow text-2xl sm:text-[2.15rem] lg:text-[2.55rem]">
                      <span className="text-gold-gradient">REKONSILIASI</span>{" "}
                      <span className="text-white">FINAL</span>
                    </h2>
                  </div>
                  <div className="pl-2 sm:pl-3 font-display font-black italic uppercase tracking-tight leading-[1.02] text-white poster-title-shadow text-[1.6rem] sm:text-[2.05rem] lg:text-[2.45rem]">
                    31 DESEMBER 2026
                  </div>
                  <div className="mt-1 ml-2 h-1.5 w-[70%] rounded-full bg-gradient-to-r from-[#ffd24d] via-[#fff5bd] to-transparent" />
                </div>

                <div className="pl-1">
                  <PosterRibbon text="Realisasi Anggaran Enam Pilar Berdaya" />
                </div>

                {/* 3 Glossy top-medallion KPI cards strictly clear of right gauge */}
                <div className="grid grid-cols-1 sm:grid-cols-[1.45fr_1fr_1fr] gap-2.5 sm:gap-3.5 mt-1">
                  <PosterKpiCard
                    icon={TrendingUp}
                    highlight={sceneProgress >= scene05CueStarts.finalStart}
                    valueNode={
                      <span className="text-[1.15rem] sm:text-[1.22rem] lg:text-[1.35rem] xl:text-[1.48rem] text-[#ffe27a] whitespace-nowrap">
                        {formatRupiahFull(rupiahDisplayValue)}
                      </span>
                    }
                    labelLine1="Total Realisasi"
                    labelLine2="Enam Pilar"
                  />
                  <div
                    data-pointer-target="nov24"
                    data-pointer-align="corner"
                    className={activeTarget === "nov24" ? "cue-blink" : ""}
                  >
                    <PosterKpiCard
                      icon={Wallet}
                      valueNode={
                        <span className="text-xl sm:text-[1.45rem] lg:text-[1.75rem] text-white whitespace-nowrap">
                          <span className="text-[#ffe27a] text-sm sm:text-base mr-0.5">Rp</span>
                          51,41
                          <span className="text-[#ffe27a] text-sm sm:text-base ml-0.5">M</span>
                        </span>
                      }
                      labelLine1="24 November 2026"
                      labelLine2="95,60%"
                    />
                  </div>
                  <div
                    data-pointer-target="delta"
                    data-pointer-align="corner"
                    className={activeTarget === "delta" ? "cue-blink" : ""}
                  >
                    <PosterKpiCard
                      icon={ArrowUpRight}
                      highlight={activeTarget === "delta"}
                      valueNode={
                        <span className="text-xl sm:text-[1.45rem] lg:text-[1.75rem] text-[#ffe27a] whitespace-nowrap">
                          +31,49<span className="text-white text-sm sm:text-base ml-0.5">M</span>
                        </span>
                      }
                      labelLine1="Akselerasi Akhir"
                      labelLine2="+3,42 Poin"
                    />
                  </div>
                </div>
              </div>

              {/* Right enlarged luminous golden gauge */}
              <div
                data-pointer-target="final"
                data-pointer-align="center"
                className={`flex flex-col items-center justify-center p-2 ${
                  activeTarget === "final" ? "cue-blink" : ""
                }`}
              >
                <GoldenGauge
                  value={gaugeDisplayValue}
                  novMarker={SUMMARY_METRICS.efektivitasNov24}
                  label={
                    sceneProgress < scene05CueStarts.novStart
                      ? "Basis 2025"
                      : sceneProgress < scene05CueStarts.finalStart
                        ? "24 Nov 2026"
                        : "Capaian Final"
                  }
                  sublabel=""
                  size={isVertical ? 215 : 295}
                  accentHex="#ffd24d"
                  isFinalLit={sceneProgress >= scene05CueStarts.finalStart}
                />
              </div>
            </div>
          </div>
        )}

        {/* SCENES 06–11: PILLAR DETAIL — MIRRORS "BERDAYA BANTU" MOCKUP (LEFT 3 CARDS, RIGHT CURVED PHOTO) */}
        {scene.kind === "pillar-detail" && pillar && (
          <div
            className={`relative grid flex-1 min-h-0 w-full items-stretch gap-3.5 sm:gap-5 ${
              isVertical ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-[51fr_49fr]"
            }`}
          >
            {/* Left column: Moderate Title + Ribbon + 3 Top-Medallion Cards + Spotlight Bar */}
            <div className="flex flex-col justify-between gap-2.5 sm:gap-3 min-w-0 py-0.5">
              <div>
                <div className="flex items-end gap-1">
                  <GoldSwooshes />
                  <h2 className="font-display font-black uppercase italic tracking-tight leading-[1.08] pr-4 poster-title-shadow text-2xl sm:text-[2.1rem] lg:text-[2.5rem]">
                    {pillar.name.replace("Berdaya ", "") === pillar.name ? (
                      <span className="text-gold-gradient">{pillar.name}</span>
                    ) : (
                      <>
                        <span className="text-gold-gradient">BERDAYA</span>{" "}
                        <span className="text-gold-gradient">
                          {pillar.name.replace("Berdaya ", "").toUpperCase()}
                        </span>
                      </>
                    )}
                  </h2>
                </div>
                <div className="pl-2 sm:pl-3 font-display font-black uppercase italic tracking-tight leading-[1.0] text-white poster-title-shadow text-xl sm:text-[1.75rem] lg:text-[2.15rem]">
                  KOTA BANJAR
                </div>
                <div className="mt-1 ml-2 h-1.5 w-[55%] rounded-full bg-gradient-to-r from-[#ffd24d] via-[#fff5bd] to-transparent" />
              </div>

              <div className="pl-1">
                <PosterRibbon
                  text={
                    activeActivity
                      ? `Program Utama ${activeActivity.no} · ${pillar.name}`
                      : `Pilar ${pillar.number} · ${pillar.tagline}`
                  }
                />
              </div>

              {/* 3 Iconic Glossy Top-Medallion KPI Cards matching Berdaya Bantu mockup */}
              <div
                data-pointer-target="kpi"
                data-pointer-align="left-badge"
                className={`grid gap-2.5 sm:gap-3 ${
                  activeActivity
                    ? "grid-cols-2 sm:grid-cols-[1.06fr_0.86fr_1.48fr]"
                    : "grid-cols-3"
                } ${activeTarget === "kpi" ? "cue-blink" : ""}`}
              >
                <PosterKpiCard
                  icon={Wallet}
                  valueNode={
                    <span className="text-lg sm:text-[1.35rem] lg:text-[1.6rem] xl:text-[1.8rem] text-white whitespace-nowrap">
                      {pillar.anggaranFinalShort}
                    </span>
                  }
                  labelLine1="Total Realisasi"
                  labelLine2={pillar.name}
                />
                <PosterKpiCard
                  icon={CheckCircle2}
                  valueNode={
                    <span className="text-xl sm:text-[1.55rem] lg:text-[1.85rem] xl:text-[2.05rem] text-[#ffe27a] whitespace-nowrap">
                      {(pillar.kinerjaFinal * easeOutCubic(Math.min(1, sceneProgress * 1.65)))
                        .toFixed(2)
                        .replace(".", ",")}
                      <span className="text-white text-sm sm:text-lg">%</span>
                    </span>
                  }
                  labelLine1="Capaian Kinerja"
                />
                <PosterKpiCard
                  icon={Sparkles}
                  highlight={Boolean(activeActivity)}
                  className={activeActivity ? "col-span-2 sm:col-span-1" : ""}
                  valueNode={
                    <span
                      className={
                        activeActivity
                          ? "text-base sm:text-[1.1rem] lg:text-[1.24rem] xl:text-[1.38rem] text-[#ffe27a] whitespace-nowrap tracking-[-0.015em]"
                          : "text-xl sm:text-[1.6rem] lg:text-[1.85rem] text-white whitespace-nowrap"
                      }
                    >
                      {activeActivity ? activeActivity.budgetFormatted : `${pillar.activities.length}`}
                    </span>
                  }
                  labelLine1={activeActivity ? `Anggaran Poin ${activeActivity.no}` : "Program Prioritas"}
                  labelLine2={activeActivity ? activeActivity.volume : pillar.shortName}
                />
              </div>

              {/* Clean full-width Spotlight Banner + numbered selector pills (never clips or crowds!) */}
              <div
                data-pointer-target={activeActivity ? `act-${activeActivityIndex}` : "kpi"}
                data-pointer-align="corner"
                className="poster-card flex flex-col justify-between gap-2 rounded-2xl px-4 py-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-display font-black text-base sm:text-lg lg:text-[1.22rem] text-white leading-snug">
                      {activeActivity ? activeActivity.title : pillar.photoCaption}
                    </div>
                    <div className="mt-0.5 text-xs sm:text-sm font-mono font-bold text-[#ffe27a]">
                      {activeActivity
                        ? `${activeActivity.volume} · ${activeActivity.budgetFormatted}`
                        : `Pilih nomor di bawah untuk menyoroti program utama`}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/15">
                  {pillar.activities.map((act, idx) => {
                    const key = `act-${idx}`;
                    const isSpot = activeTarget === key;
                    return (
                      <button
                        key={act.no}
                        type="button"
                        onClick={() => {
                          const cue = resolvedCues.find((c) => c.targetKey === key);
                          if (cue && onJumpCueRatio) onJumpCueRatio(cue.startRatio + 0.01);
                        }}
                        className={`h-8 min-w-[2.15rem] rounded-full px-2.5 font-mono text-xs sm:text-sm font-black transition-all cursor-pointer border-2 ${
                          isSpot
                            ? "bg-[#ffd24d] text-[#041a4d] border-white scale-105 shadow-[0_0_12px_rgba(255,210,77,0.85)]"
                            : "bg-[#062463]/90 text-white border-[#ffd24d]/60 hover:border-white"
                        }`}
                      >
                        {act.no}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right column: Pointer target zone + pillar badge over seamless feathered backdrop (framed card only in 9:16 vertical mode) */}
            <div
              data-pointer-target="intervensi"
              data-pointer-align="corner"
              className={`relative flex flex-col justify-center ${
                isVertical ? "aspect-[16/10]" : "min-h-[260px]"
              } ${activeTarget === "intervensi" ? "cue-ring-blink" : ""}`}
            >
              {isVertical && (
                <div className="relative flex items-center justify-center w-full max-h-[92%] aspect-[4/3] overflow-hidden rounded-2xl border-[3px] border-[#ffd457] bg-[#041d58] shadow-[0_14px_34px_rgba(0,10,40,0.82)] p-1.5">
                  <img
                    src={pillar.photo}
                    alt=""
                    aria-hidden="true"
                    referrerPolicy="no-referrer"
                    className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover blur-2xl opacity-45 videotron-photo"
                  />
                  {pillar.photoCropRightPct ? (
                    <div className="relative z-10 h-full w-full overflow-hidden rounded-xl">
                      <img
                        src={pillar.photo}
                        alt={pillar.name}
                        referrerPolicy="no-referrer"
                        className="h-full max-w-none object-contain object-left videotron-photo"
                        style={{
                          width: `${(10000 / (100 - pillar.photoCropRightPct)).toFixed(2)}%`,
                        }}
                      />
                    </div>
                  ) : (
                    <img
                      src={pillar.photo}
                      alt={pillar.name}
                      referrerPolicy="no-referrer"
                      className="relative z-10 h-full w-full rounded-xl object-contain object-center videotron-photo"
                    />
                  )}
                </div>
              )}
              <div className="absolute right-0 top-1 z-20 rounded-full bg-white border-2 border-[#ffd24d] px-3 py-1 text-xs sm:text-sm font-mono font-black text-[#062b75] shadow-lg">
                PILAR {pillar.number} / 06
              </div>
            </div>
          </div>
        )}

        {/* SCENE 12: CLOSING — MATCHES OPENING MOCKUP WITH BRIGHT KANTOR CLOSING PANEL */}
        {scene.kind === "closing" && (
          <div
            className={`relative grid flex-1 min-h-0 w-full items-stretch gap-3.5 sm:gap-5 ${
              isVertical ? "grid-cols-1" : "grid-cols-1 md:grid-cols-[58fr_42fr]"
            }`}
          >
            <div className="flex flex-col justify-center gap-3 min-w-0 py-1">
              <div
                data-pointer-target="tagline"
                data-pointer-align="top"
                className={activeTarget === "tagline" ? "cue-blink" : ""}
              >
                <div className="flex items-end gap-1">
                  <GoldSwooshes />
                  <h2 className="font-display font-black uppercase italic tracking-tight leading-[0.98] poster-title-shadow text-2xl sm:text-[2.25rem] lg:text-[2.75rem] xl:text-[3.05rem]">
                    <span className="text-white">BANJAR </span>
                    <span className="text-gold-gradient">BERDAYA</span>
                  </h2>
                </div>
                <div className="pl-2 sm:pl-3 font-display font-black uppercase italic tracking-tight leading-[0.98] text-white poster-title-shadow text-[1.85rem] sm:text-[2.55rem] lg:text-[3.1rem] xl:text-[3.4rem]">
                  BANGUN MASAGI
                </div>
                <div className="mt-1 ml-2 h-1.5 w-[76%] rounded-full bg-gradient-to-r from-[#ffd24d] via-[#fff5bd] to-transparent" />
              </div>

              <div className="pl-1">
                <PosterRibbon text="Kaleidoskop Capaian Kinerja Kota Banjar 2026" />
              </div>

              <div
                data-pointer-target="summary"
                data-pointer-align="center"
                className={`mt-1 grid grid-cols-3 gap-2 sm:gap-3 ${
                  activeTarget === "summary" ? "cue-ring-blink" : ""
                }`}
              >
                <PosterKpiCard
                  icon={TrendingUp}
                  valueNode={
                    <span className="text-xl sm:text-[1.75rem] lg:text-[2.15rem] text-white whitespace-nowrap">
                      99,02<span className="text-[#ffe27a] text-base sm:text-xl">%</span>
                    </span>
                  }
                  labelLine1="Realisasi"
                  labelLine2="6 Pilar"
                />
                <PosterKpiCard
                  icon={Wallet}
                  valueNode={
                    <span className="text-base sm:text-[1.4rem] lg:text-[1.8rem] text-white whitespace-nowrap">
                      <span className="text-[#ffe27a] text-xs sm:text-base mr-0.5">Rp</span>
                      82,90
                      <span className="text-[#ffe27a] text-xs sm:text-base ml-0.5">M</span>
                    </span>
                  }
                  labelLine1="Total Realisasi"
                  labelLine2="6 Pilar"
                />
                <PosterKpiCard
                  icon={Users}
                  valueNode={
                    <span className="text-base sm:text-[1.45rem] lg:text-[1.85rem] text-white whitespace-nowrap">
                      <span className="text-[#ffe27a] text-xs sm:text-base mr-0.5">IPM</span>
                      76,25
                    </span>
                  }
                  labelLine1="Indeks Pembangunan"
                  labelLine2="Manusia"
                />
              </div>

              <div className="mt-1 pl-2">
                <img
                  src={ASSETS.logoBerdaya}
                  alt="Banjar Berdaya Bangun Masagi"
                  referrerPolicy="no-referrer"
                  className="h-9 sm:h-11 object-contain brightness-125 drop-shadow-[0_4px_12px_rgba(0,10,40,0.9)]"
                />
              </div>
            </div>

            <div
              className={`relative min-h-[220px] ${
                isVertical ? "overflow-hidden rounded-2xl border-2 border-[#ffd457]" : ""
              }`}
            >
              {isVertical && (
                <>
                  <img
                    src={ASSETS.kantorClosing}
                    alt="Kantor Wali Kota Banjar"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover animate-ken-burns-alt videotron-photo"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#021238]/65 via-transparent to-[#062a78]/20" />
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Luminous gold pointer */}
      <LightPointer
        containerRef={stageRef}
        activeTarget={activeTarget}
        sceneId={scene.id}
        accentHex="#ffe27a"
        aspectMode={aspectMode}
        visible={Boolean(activeCue)}
      />

      {/* High-contrast Royal Blue subtitle bar */}
      {showSubtitles && (
        <div className="relative z-30 shrink-0 border-t-2 border-[#ffd24d]/80 bg-[#021238]/96 px-4 sm:px-7 py-2 sm:py-2.5">
          <p
            className={`text-center font-extrabold leading-snug tracking-wide min-h-[1.45em] drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)] ${
              isVertical ? "text-sm sm:text-base" : "text-sm sm:text-base lg:text-[20px]"
            }`}
          >
            {activeSubtitle.words.map((word, idx) => (
              <span
                key={`${idx}-${word}`}
                className={
                  idx === activeSubtitle.activeWordIdx
                    ? "text-[#ffe27a] font-black"
                    : idx < activeSubtitle.activeWordIdx
                      ? "text-white"
                      : "text-[#c8dcff]/75"
                }
              >
                {word}{" "}
              </span>
            ))}
          </p>
        </div>
      )}

      {/* Gold progress bar */}
      <div className="relative z-40 shrink-0 h-[5px] w-full bg-white/15">
        <div
          className="h-full transition-[width] duration-100 ease-linear"
          style={{
            width: `${Math.min(100, Math.max(0, (overallProgress ?? sceneProgress) * 100))}%`,
            background: "linear-gradient(90deg, #d99416, #ffd24d, #fff6c2)",
          }}
        />
      </div>
    </div>
  );
}

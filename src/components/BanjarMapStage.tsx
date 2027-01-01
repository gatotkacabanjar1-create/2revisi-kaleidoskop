import { BarChart3, MapPin } from "lucide-react";
import {
  ASSETS,
  BANJAR_DISTRICTS,
  JABAR_BANJAR_COORDS,
} from "../data/kaleidoskopData";

interface BanjarMapStageProps {
  activeTarget: string;
  sceneProgress: number;
  isVertical: boolean;
  onJumpCue?: (targetKey: string) => void;
}

export function BanjarMapStage({
  activeTarget,
  sceneProgress,
  isVertical,
  onJumpCue,
}: BanjarMapStageProps) {
  const isJabarFocus = activeTarget === "jabar" || sceneProgress < 0.34;
  const activeDistrict = BANJAR_DISTRICTS.find((d) => d.id === activeTarget);

  return (
    <div className="relative flex flex-1 min-h-0 w-full flex-col justify-end gap-2 sm:gap-2.5 px-0.5 sm:px-1 pb-0.5">
      {/* Moderate headline + white capsule ribbon with clear view of upper-right landmark photos */}
      <div className="flex flex-col items-start shrink-0 pt-2 sm:pt-4 lg:pt-8">
        <h2
          className={`font-display font-black italic uppercase tracking-tight leading-[1.08] pr-3 poster-title-shadow ${
            isVertical ? "text-[1.55rem]" : "text-2xl sm:text-[2.0rem] lg:text-[2.25rem]"
          }`}
        >
          <span className="text-gold-gradient">PETA KOTA BANJAR</span>{" "}
          <span className="text-white block sm:inline">PROVINSI JAWA BARAT</span>
        </h2>
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          <div className="poster-ribbon inline-flex items-center gap-2 rounded-full py-1 pl-1.5 pr-4">
            <span className="flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-full bg-[#062b75]">
              <BarChart3 className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#ffd24d]" />
            </span>
            <span className="text-xs sm:text-sm font-black tracking-tight text-[#062463] leading-none">
              {activeDistrict
                ? `Sorotan: ${activeDistrict.name}`
                : "Kecamatan Banjar · Purwaharja · Pataruman · Langensari"}
            </span>
          </div>
        </div>
      </div>

      {/* Enlarged dual cartographic panels cleanly docked in lower ~66% */}
      <div
        className={`relative grid items-stretch gap-3 ${
          isVertical ? "grid-cols-1 flex-1 min-h-0" : "grid-cols-1 md:grid-cols-12 md:gap-4 md:h-[67%]"
        }`}
      >
        {/* LEFT: Peta Provinsi Jawa Barat (5/12 cols) */}
        <div
          onClick={() => onJumpCue?.("jabar")}
          className={`relative flex flex-col justify-between overflow-hidden rounded-2xl p-3 sm:p-3.5 cursor-pointer transition-all duration-500 ${
            isVertical ? "" : "md:col-span-5"
          } ${
            isJabarFocus
              ? "poster-card shadow-[0_0_28px_rgba(255,210,77,0.45)]"
              : "bg-[#062463]/90 border-2 border-[#ffd24d]/55 hover:border-[#ffd24d]"
          }`}
        >
          <div className="flex items-center justify-between gap-2 shrink-0 mb-1.5">
            <span className="text-sm sm:text-base lg:text-lg font-black text-white">
              Provinsi Jawa Barat
            </span>
            <span className="text-xs sm:text-sm font-bold text-[#ffe27a]">
              Kota Banjar
            </span>
          </div>

          {/* Enlarged Jabar map preserving exact 243:171 ratio */}
          <div className="relative flex-1 min-h-[180px] flex items-center justify-center rounded-xl bg-white/95 p-2 shadow-inner overflow-hidden">
            <div className="relative w-full h-full flex items-center justify-center">
              <div className="relative w-full max-h-full aspect-[243/171]">
                <img
                  src={ASSETS.mapJabar}
                  alt="Peta Provinsi Jawa Barat menyoroti Kota Banjar"
                  referrerPolicy="no-referrer"
                  className={`h-full w-full object-contain videotron-photo transition-transform duration-700 ${
                    isJabarFocus ? "scale-[1.03]" : "scale-100"
                  }`}
                />

                {/* Pulsing radar beacon pixel-locked to Kota Banjar */}
                <div
                  data-pointer-target="jabar"
                  data-pointer-align="center"
                  className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 ${
                    isJabarFocus ? "cue-blink" : ""
                  }`}
                  style={{
                    left: `${JABAR_BANJAR_COORDS.xPct}%`,
                    top: `${JABAR_BANJAR_COORDS.yPct}%`,
                  }}
                >
                  <span className="absolute -inset-4 rounded-full border-2 border-[#ff3a82]/90 animate-ping" />
                  <span className="absolute -inset-2.5 rounded-full border-2 border-[#ffd24d]" />
                  <span className="relative block h-3.5 w-3.5 rounded-full bg-[#ff3a82] ring-2 ring-white shadow-[0_0_14px_#ff3a82]" />
                </div>

                {/* Clean callout pill placed safely to upper-left of pin */}
                <div
                  className="pointer-events-none absolute -translate-x-full -translate-y-1/2 rounded-md border-2 border-[#ffd24d] bg-[#041a4d] px-2 py-0.5 text-[11px] sm:text-xs font-black text-[#ffe27a] whitespace-nowrap shadow-lg"
                  style={{
                    left: `${JABAR_BANJAR_COORDS.xPct - 8}%`,
                    top: `${Math.max(16, JABAR_BANJAR_COORDS.yPct - 18)}%`,
                  }}
                >
                  Kota Banjar
                </div>
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                >
                  <line
                    x1={JABAR_BANJAR_COORDS.xPct - 8}
                    y1={Math.max(20, JABAR_BANJAR_COORDS.yPct - 14)}
                    x2={JABAR_BANJAR_COORDS.xPct}
                    y2={JABAR_BANJAR_COORDS.yPct}
                    stroke="#062b75"
                    strokeWidth="1.8"
                  />
                </svg>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center gap-4 text-xs sm:text-sm font-bold text-white pt-2 shrink-0">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-[#ff3a82] ring-1 ring-white/70" />
              Kota Banjar
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-[#eee0ba] ring-1 ring-[#062b75]/30" />
              Jawa Barat
            </span>
          </div>
        </div>

        {/* Clean ZOOM connector badge sitting on seam */}
        {!isVertical && (
          <div
            aria-hidden="true"
            className="pointer-events-none hidden md:flex absolute left-[41.666%] top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 items-center"
          >
            <div className="flex items-center gap-1 rounded-full border-2 border-[#ffe27a] bg-[#041a4d] px-2.5 py-1 text-[11px] font-black text-[#ffe27a] shadow-xl">
              <span>ZOOM</span>
              <span>→</span>
            </div>
          </div>
        )}

        {/* RIGHT: Enlarged Peta Kota Banjar (7/12 cols) */}
        <div
          className={`relative flex flex-col justify-between overflow-hidden rounded-2xl p-3 sm:p-3.5 transition-all duration-500 ${
            isVertical ? "" : "md:col-span-7"
          } ${
            !isJabarFocus
              ? "poster-card shadow-[0_0_28px_rgba(255,210,77,0.45)]"
              : "bg-[#062463]/90 border-2 border-[#ffd24d]/55"
          }`}
        >
          <div className="flex items-center justify-between gap-2 shrink-0 mb-1.5">
            <span className="text-sm sm:text-base lg:text-lg font-black text-white">
              Peta Kota Banjar
            </span>
            <span className="text-xs sm:text-sm font-black text-[#ffe27a]">
              {activeDistrict ? activeDistrict.name : "4 Kecamatan"}
            </span>
          </div>

          {/* Maximized map canvas preserving 960:544 ratio */}
          <div className="relative flex-1 min-h-[200px] flex items-center justify-center rounded-xl border-2 border-[#ffd24d]/80 bg-white p-1.5 overflow-hidden shadow-lg">
            <div className="relative w-full max-h-full aspect-[960/544]">
              <img
                src={ASSETS.mapBanjar}
                alt="Peta Administratif Kota Banjar dengan 4 kecamatan"
                referrerPolicy="no-referrer"
                className={`h-full w-full object-contain videotron-photo transition-transform duration-700 ${
                  activeDistrict ? "scale-[1.03]" : "scale-100"
                }`}
              />

              {BANJAR_DISTRICTS.map((d) => {
                const isPinActive = activeTarget === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    data-pointer-target={d.id}
                    data-pointer-align="center"
                    onClick={() => onJumpCue?.(d.id)}
                    className="absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer group z-20"
                    style={{ left: `${d.xPct}%`, top: `${d.yPct}%` }}
                    aria-label={d.name}
                  >
                    {isPinActive && (
                      <span
                        className="absolute -inset-4 rounded-full border-2 animate-ping"
                        style={{ borderColor: d.color }}
                      />
                    )}
                    <span
                      className={`flex items-center gap-1 rounded-full px-2 sm:px-2.5 py-0.5 text-[11px] sm:text-xs lg:text-sm font-black shadow-lg border-2 whitespace-nowrap transition-transform duration-300 ${
                        isPinActive
                          ? "bg-[#041a4d] text-[#ffe27a] scale-110"
                          : "bg-[#041a4d]/92 text-white group-hover:scale-105"
                      }`}
                      style={{
                        borderColor: isPinActive ? "#ffe27a" : d.color,
                      }}
                    >
                      <MapPin className="h-3 w-3 shrink-0" style={{ color: d.color }} />
                      {d.name.replace("Kec. ", "")}
                    </span>
                  </button>
                );
              })}
            </div>
            {/* Clean factual border context labels matching reference */}
            <span className="pointer-events-none absolute left-2.5 bottom-2 z-10 rounded bg-[#041a4d]/85 px-1.5 py-0.5 text-[10px] sm:text-[11px] font-bold text-white/95">
              Kab. Ciamis
            </span>
            <span className="pointer-events-none absolute right-2.5 bottom-2 z-10 rounded bg-[#041a4d]/85 px-1.5 py-0.5 text-[10px] sm:text-[11px] font-bold text-white/95">
              Kab. Cilacap
            </span>
          </div>

          {/* 4-district clean horizontal button strip below map */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 shrink-0">
            {BANJAR_DISTRICTS.map((d) => {
              const active = activeTarget === d.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => onJumpCue?.(d.id)}
                  className={`rounded-full border-2 px-2.5 py-1 text-center transition-all cursor-pointer ${
                    active
                      ? "bg-[#ffd24d] border-white text-[#041a4d] shadow-lg"
                      : "bg-[#041a4d]/90 border-white/40 text-white hover:border-[#ffd24d]"
                  }`}
                  style={!active ? { borderColor: `${d.color}cc` } : undefined}
                >
                  <div className="text-xs sm:text-sm font-black truncate">
                    {d.name.replace("Kec. ", "")}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

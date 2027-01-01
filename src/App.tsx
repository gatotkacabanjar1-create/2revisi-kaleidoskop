import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  Music,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { CinemaStage, AspectMode } from "./components/CinemaStage";
import { ReconciliationView } from "./components/ReconciliationView";
import { ReferenceView } from "./components/ReferenceView";
import { StoryboardView } from "./components/StoryboardView";
import {
  PILLARS,
  VideoDurationMode,
  formatTimeMMSS,
  getScenesForMode,
} from "./data/kaleidoskopData";
import {
  ACOUSTIC_PRESETS,
  AcousticPreset,
  ActiveVoiceBackend,
  INTER_SCENE_PAUSE_SEC,
  estimateLocalSpeechDuration,
  MALE_VOICE_OPTIONS,
  MaleVoiceId,
  VoiceSourceMode,
  audioEngine,
} from "./lib/audioEngine";

import { getLocalTTSManager, type SceneData } from "./lib/local-tts-precache";

import { ExportProgress, exportPresentationVideo } from "./lib/videoExporter";

type AppTab = "panggung" | "storyboard" | "rekonsiliasi" | "referensi";

const STORAGE_NARRATIONS_KEY = "banjar_berdaya_2026_narrations_v8";
const STORAGE_PREFS_KEY = "banjar_berdaya_2026_prefs_v9";

function loadSavedNarrations(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_NARRATIONS_KEY);
    if (raw) return JSON.parse(raw) as Record<string, string>;
  } catch {
    // ignore
  }
  return {};
}

function loadSavedPrefs(): {
  preset?: AcousticPreset;
  aspect?: AspectMode;
  subtitles?: boolean;
  music?: boolean;
  voiceMode?: VoiceSourceMode;
  voiceId?: MaleVoiceId;
  durationMode?: VideoDurationMode;
} {
  try {
    const raw = localStorage.getItem(STORAGE_PREFS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return {};
}

export default function App() {
  const savedPrefs = useMemo(() => loadSavedPrefs(), []);
  const [activeTab, setActiveTab] = useState<AppTab>("panggung");
  const [customNarrations, setCustomNarrations] = useState<Record<string, string>>(
    () => loadSavedNarrations()
  );

  // Playback state
  const [sceneIndex, setSceneIndex] = useState(0);
  const [sceneElapsedSec, setSceneElapsedSec] = useState(0);
  const [playing, setPlaying] = useState(false);

  // Presentation & audio settings (default strictly locked to Pria Bariton Teater / Charon + Gema Teater)
  const [durationMode, setDurationMode] = useState<VideoDurationMode>(
    savedPrefs.durationMode === "3m" ? "3m" : "6m"
  );
  const activeScenes = useMemo(() => getScenesForMode(durationMode), [durationMode]);
  const activeScenesRef = useRef(activeScenes);
  activeScenesRef.current = activeScenes;
  const aspectMode: AspectMode = "16:9";
  const [showSubtitles, setShowSubtitles] = useState<boolean>(savedPrefs.subtitles ?? true);
  const [acousticPreset, setAcousticPreset] = useState<AcousticPreset>(
    savedPrefs.preset ?? "gema-teater"
  );
  const acousticPresetRef = useRef<AcousticPreset>(acousticPreset);
  acousticPresetRef.current = acousticPreset;
  const [maleVoiceId, setMaleVoiceId] = useState<MaleVoiceId>(savedPrefs.voiceId ?? "Charon");
  const [voiceMode, setVoiceMode] = useState<VoiceSourceMode>(savedPrefs.voiceMode ?? "auto");
  const [musicEnabled, setMusicEnabled] = useState<boolean>(savedPrefs.music ?? true);
  const [cacheStatus, setCacheStatus] = useState<{
    cachedIds: string[];
    cachedCount: number;
    total: number;
    available: boolean;
    checked: boolean;
  }>({ cachedIds: [], cachedCount: 0, total: activeScenes.length, available: false, checked: false });
  const [warmState, setWarmState] = useState<{
    running: boolean;
    current: number;
    total: number;
    notice: string | null;
  }>({ running: false, current: 0, total: activeScenes.length, notice: null });
  const [activeBackend, setActiveBackend] = useState<ActiveVoiceBackend>("idle");
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copiedQuick, setCopiedQuick] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const voicedSceneKeyRef = useRef<string | null>(null);
  const audioDrivenRef = useRef<boolean>(false);
  const seamlessAdvanceRef = useRef<boolean>(false);
  const advanceTimeoutRef = useRef<number | null>(null);
  const prevSceneIdRef = useRef<string | null>(null);
  const pendingSeekRatioRef = useRef<number | null>(null);
  const nextLeadInSecRef = useRef<number>(0);
  const isScrubbingRef = useRef<boolean>(false);
  const activePlayingSceneIdxRef = useRef<number>(0);
  const sceneIndexRef = useRef<number>(0);
  const scrubTrackRef = useRef<HTMLDivElement | null>(null);
  const stageDragRef = useRef<{
    active: boolean;
    started: boolean;
    startX: number;
    startY: number;
    startSec: number;
    pointerId: number;
  } | null>(null);

  const [prevScene, setPrevScene] = useState<(typeof activeScenes)[number] | null>(null);
  const [audioProgressRatio, setAudioProgressRatio] = useState<number | null>(null);
  const [realSceneDurations, setRealSceneDurations] = useState<Record<string, number>>({});
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubPreviewSec, setScrubPreviewSec] = useState<number | null>(null);
  const [hoverScrubSec, setHoverScrubSec] = useState<number | null>(null);
  const [seekCommitVersion, setSeekCommitVersion] = useState(0);
  const [stageScrubHintSec, setStageScrubHintSec] = useState<number | null>(null);

  sceneIndexRef.current = sceneIndex;

  // Dynamic durations synced precisely to decoded trimmed audio buffers (falls back to static table)
  const sceneDurations = useMemo(
    () => activeScenes.map((s) => realSceneDurations[s.id] ?? s.durationSec),
    [activeScenes, realSceneDurations]
  );
  const sceneDurationsRef = useRef<number[]>(sceneDurations);
  sceneDurationsRef.current = sceneDurations;

  // Compute cumulative scene start times & total unified duration (including natural 0.51s sentence breaths between parts)
  const { sceneStarts, totalDurationSec } = useMemo(() => {
    const arr: number[] = [];
    let sum = 0;
    sceneDurations.forEach((d, idx) => {
      arr.push(sum);
      sum += d + (idx < sceneDurations.length - 1 ? INTER_SCENE_PAUSE_SEC : 0);
    });
    return { sceneStarts: arr, totalDurationSec: Math.max(1, sum) };
  }, [sceneDurations]);
  const sceneStartsRef = useRef<number[]>(sceneStarts);
  sceneStartsRef.current = sceneStarts;
  const totalDurationSecRef = useRef<number>(totalDurationSec);
  totalDurationSecRef.current = totalDurationSec;

  const currentScene = activeScenes[sceneIndex] ?? activeScenes[0];
  const currentSceneDuration = sceneDurations[sceneIndex] ?? currentScene.durationSec;
  const currentNarration = customNarrations[currentScene.id] ?? currentScene.defaultNarration;
  const sceneProgress =
    audioProgressRatio !== null && (playing || isScrubbing) && voiceMode !== "mute"
      ? Math.min(1, Math.max(0, audioProgressRatio))
      : Math.min(1, Math.max(0, sceneElapsedSec / Math.max(0.1, currentSceneDuration)));

  const totalElapsedSec =
    scrubPreviewSec !== null
      ? Math.max(0, Math.min(totalDurationSec, scrubPreviewSec))
      : (sceneStarts[sceneIndex] ?? 0) + sceneProgress * currentSceneDuration;

  const resolveSceneAtTime = useCallback((targetSec: number) => {
    const total = totalDurationSecRef.current;
    const starts = sceneStartsRef.current;
    const durs = sceneDurationsRef.current;
    const clamped = Math.max(0, Math.min(total - 0.02, targetSec));
    const list = activeScenesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      if (clamped >= starts[i]) {
        const dur = Math.max(0.1, durs[i] ?? list[i].durationSec);
        const localSec = Math.max(0, Math.min(dur, clamped - starts[i]));
        return { index: i, localSec, localRatio: Math.max(0, Math.min(0.985, localSec / dur)), clamped };
      }
    }
    return { index: 0, localSec: 0, localRatio: 0, clamped: 0 };
  }, []);

  // Persist edits & preferences
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_NARRATIONS_KEY, JSON.stringify(customNarrations));
    } catch {
      // ignore
    }
  }, [customNarrations]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_PREFS_KEY,
        JSON.stringify({
          preset: acousticPreset,
          aspect: aspectMode,
          subtitles: showSubtitles,
          music: musicEnabled,
          voiceMode,
          voiceId: maleVoiceId,
          durationMode,
        })
      );
    } catch {
      // ignore
    }
  }, [acousticPreset, showSubtitles, musicEnabled, voiceMode, maleVoiceId, durationMode]);

  useEffect(() => {
    audioEngine.setDurationMode(durationMode);
  }, [durationMode]);

  useEffect(() => {
    audioEngine.applyPreset(acousticPreset, maleVoiceId);
  }, [acousticPreset, maleVoiceId]);

  useEffect(() => {
    audioEngine.setMusicEnabled(musicEnabled);
    if (playing && musicEnabled) {
      audioEngine.startMusicBed();
    }
  }, [musicEnabled, playing]);

  const clearPendingAdvance = () => {
    if (advanceTimeoutRef.current !== null) {
      window.clearTimeout(advanceTimeoutRef.current);
      advanceTimeoutRef.current = null;
    }
  };

  // Preload key visual assets on mount so scene changes never flicker or wait for image decode
  useEffect(() => {
    const urls = new Set<string>([
      ...activeScenes.map((s) => s.photo),
      ...PILLARS.map((p) => p.photo),
    ]);
    urls.forEach((src) => {
      const img = new Image();
      img.src = src;
    });
  }, []);


  // Initialize local TTS pre-cache (debounced lightweight duration cache)
  useEffect(() => {
    let cancelled = false;
    const localTTS = getLocalTTSManager();
    const handleQuotaWarning = (e: CustomEvent) => {
      console.warn("TTS quota low:", e.detail.estimatedRemaining);
    };
    window.addEventListener("tts-quota-warning", handleQuotaWarning as EventListener);
    const timer = window.setTimeout(() => {
      void localTTS.init().then(() => {
        if (cancelled) return;
        const scenes: SceneData[] = activeScenes.map((scene) => ({
          id: scene.id,
          text: customNarrations[scene.id] ?? scene.defaultNarration,
          voice: maleVoiceId,
        }));
        void localTTS.preCacheAll(scenes);
      }).catch(() => {
        // IndexedDB optional
      });
    }, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      localTTS.abort();
      window.removeEventListener("tts-quota-warning", handleQuotaWarning as EventListener);
    };
  }, [activeScenes, maleVoiceId, customNarrations]);

  // Track previous scene for seamless dual-layer crossfade dissolve (zero dark flash/gap)
  useEffect(() => {
    const prevId = prevSceneIdRef.current;
    if (prevId && prevId !== currentScene.id) {
      const found = activeScenes.find((s) => s.id === prevId) ?? null;
      setPrevScene(found);
    }
    prevSceneIdRef.current = currentScene.id;
  }, [currentScene.id, activeScenes]);

  // Preload all cached server WAV buffers (or seed consistent local speech durations) so timeline & subtitles match from frame 0
  useEffect(() => {
    const estimatedMap: Record<string, number> = {};
    if (voiceMode !== "mute") {
      for (const s of activeScenes) {
        const txt = customNarrations[s.id] ?? s.defaultNarration;
        estimatedMap[s.id] = estimateLocalSpeechDuration(txt, maleVoiceId, durationMode);
      }
    }
    setRealSceneDurations(voiceMode === "local" ? estimatedMap : {});
    if (voiceMode !== "auto") return;
    const items = activeScenes.map((s) => ({
      id: s.id,
      text: customNarrations[s.id] ?? s.defaultNarration,
    }));
    let cancelled = false;
    void audioEngine.checkServerCache(items, maleVoiceId).then((res) => {
      if (cancelled) return;
      setCacheStatus({ ...res, checked: true });
      if (!res.available) {
        const cachedSet = new Set(res.cachedIds);
        setRealSceneDurations((prev) => {
          const next = { ...prev };
          for (const s of activeScenes) {
            if (!cachedSet.has(s.id) && next[s.id] === undefined) {
              next[s.id] = estimatedMap[s.id] ?? s.durationSec;
            }
          }
          return next;
        });
      }
    });
    audioEngine.preloadAllCachedScenes(
      items,
      maleVoiceId,
      (id, durSec) => {
        if (!Number.isFinite(durSec) || durSec <= 1) return;
        setRealSceneDurations((prev) => {
          const existing = prev[id];
          if (existing !== undefined && Math.abs(existing - durSec) < 0.05) return prev;
          return { ...prev, [id]: durSec };
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [activeScenes, maleVoiceId, voiceMode, customNarrations, durationMode]);

  // Prefetch next scene narration buffer while current scene is actively playing (0ms transition gap!)
  useEffect(() => {
    if (!playing || voiceMode !== "auto") return;
    const nextIdx = sceneIndex + 1;
    if (nextIdx >= activeScenes.length) return;
    const nextScene = activeScenes[nextIdx];
    const nextNarration = customNarrations[nextScene.id] ?? nextScene.defaultNarration;
    audioEngine.prefetchSceneNarration(nextScene.id, nextNarration, maleVoiceId);
  }, [playing, sceneIndex, activeScenes, voiceMode, maleVoiceId, customNarrations]);

  // Trigger VO when entering a scene while playing — WAIT FOR onEnded THEN ADVANCE IMMEDIATELY (0ms gap!)
  useEffect(() => {
    if (!playing) {
      voicedSceneKeyRef.current = null;
      audioDrivenRef.current = false;
      clearPendingAdvance();
      return;
    }

    if (isScrubbingRef.current) return;

    if (voiceMode === "mute") {
      audioDrivenRef.current = false;
      setAudioProgressRatio(null);
      return;
    }

    const key = `${currentScene.id}|${voiceMode}|${maleVoiceId}|${seekCommitVersion}`;
    if (voicedSceneKeyRef.current === key) return;
    voicedSceneKeyRef.current = key;
    activePlayingSceneIdxRef.current = sceneIndex;
    audioDrivenRef.current = true;
    const initialRatio = pendingSeekRatioRef.current ?? 0;
    pendingSeekRatioRef.current = null;
    const leadInSec = initialRatio > 0 ? 0 : nextLeadInSecRef.current;
    nextLeadInSecRef.current = 0;
    setAudioProgressRatio(initialRatio);
    clearPendingAdvance();

    const seamlessHandoff = seamlessAdvanceRef.current;
    seamlessAdvanceRef.current = false;

    const sceneIdForCallback = currentScene.id;
    const sceneIdxForCallback = sceneIndex;

    void audioEngine.playSceneNarration({
      sceneId: currentScene.id,
      text: currentNarration,
      mode: voiceMode,
      preset: acousticPresetRef.current,
      voiceId: maleVoiceId,
      initialRatio,
      leadInSec,
      seamlessHandoff,
      onDurationReady: (durSec) => {
        if (!Number.isFinite(durSec) || durSec <= 1) return;
        setRealSceneDurations((prev) => {
          const existing = prev[sceneIdForCallback];
          if (existing !== undefined && Math.abs(existing - durSec) < 0.05) return prev;
          return { ...prev, [sceneIdForCallback]: durSec };
        });
      },
      onBackendResolved: (backend, notice) => {
        setActiveBackend(backend);
        if (notice) setFallbackNotice(notice);
        else if (backend === "server") setFallbackNotice(null);
        if (backend === "muted") {
          audioDrivenRef.current = false;
          setAudioProgressRatio(null);
        }
      },
      onProgress: (ratio, freshDur) => {
        if (isScrubbingRef.current) return;
        const dur =
          freshDur && Number.isFinite(freshDur) && freshDur > 1
            ? freshDur
            : (sceneDurationsRef.current[sceneIdxForCallback] ?? currentScene.durationSec);
        setAudioProgressRatio(ratio);
        setSceneElapsedSec(ratio * dur);
      },
      onEnded: () => {
        if (isScrubbingRef.current) return;
        clearPendingAdvance();
        const curIdx = sceneIndexRef.current;
        if (curIdx < activeScenesRef.current.length - 1) {
          // Hardware-timed natural sentence breath (0.51s) matching internal pauses;
          // visual 0.45s crossfade runs smoothly right inside this breath!
          seamlessAdvanceRef.current = true;
          nextLeadInSecRef.current = 0;
          voicedSceneKeyRef.current = null;
          pendingSeekRatioRef.current = 0;
          setSceneElapsedSec(0);
          setAudioProgressRatio(0);
          setSceneIndex(curIdx + 1);
        } else {
          const dur = sceneDurationsRef.current[curIdx] ?? currentScene.durationSec;
          nextLeadInSecRef.current = 0;
          setAudioProgressRatio(1);
          setSceneElapsedSec(dur);
          setPlaying(false);
        }
      },
      onUnavailable: () => {
        audioDrivenRef.current = false;
        setAudioProgressRatio(null);
      },
    });
  }, [playing, sceneIndex, currentScene.id, currentScene.durationSec, currentNarration, voiceMode, maleVoiceId, seekCommitVersion]);

  // Stop audio on pause/unmount
  useEffect(() => {
    if (!playing) {
      clearPendingAdvance();
      audioEngine.stopVoice();
      audioEngine.stopMusicBed();
    }
  }, [playing]);

  useEffect(() => {
    return () => {
      clearPendingAdvance();
      audioEngine.stopVoice();
      audioEngine.stopMusicBed();
    };
  }, []);

  // Fallback animation clock: drives scene strictly when muted or audio is unavailable.
  // When audio is active, onProgress + onEnded control advancement so sentences NEVER cut off!
  useEffect(() => {
    if (!playing) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
      }
      const deltaSec = Math.min(0.25, (now - lastFrameRef.current) / 1000);
      lastFrameRef.current = now;

      if (!audioDrivenRef.current && !isScrubbingRef.current) {
        const dur = sceneDurationsRef.current[sceneIndex] ?? currentScene.durationSec;
        setSceneElapsedSec((prev) => {
          const next = prev + deltaSec;
          if (next >= dur) {
            if (sceneIndex < activeScenesRef.current.length - 1) {
              voicedSceneKeyRef.current = null;
              pendingSeekRatioRef.current = 0;
              setSceneIndex((idx) => idx + 1);
              return 0;
            } else {
              setPlaying(false);
              return dur;
            }
          }
          return next;
        });
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, sceneIndex, currentScene.durationSec]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        setActiveTab("panggung");
        const target = stageContainerRef.current ?? document.documentElement;
        await target.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fallback if iframe restricts fullscreen
      setIsFullscreen((v) => !v);
    }
  }, []);

  const handleTogglePlay = useCallback(() => {
    setActiveTab("panggung");
    if (!playing) audioEngine.unlockAudio();
    setPlaying((p) => {
      if (!p) {
        const curDur = sceneDurationsRef.current[sceneIndex] ?? currentScene.durationSec;
        if (sceneIndex === activeScenesRef.current.length - 1 && sceneElapsedSec >= curDur - 0.15) {
          pendingSeekRatioRef.current = 0;
          setSceneIndex(0);
          setSceneElapsedSec(0);
          setAudioProgressRatio(0);
          voicedSceneKeyRef.current = null;
        } else {
          // Resume immediately from the exact dragged/paused position
          const ratio = Math.max(0, Math.min(0.985, sceneElapsedSec / Math.max(0.1, curDur)));
          nextLeadInSecRef.current = 0;
          pendingSeekRatioRef.current = ratio;
          voicedSceneKeyRef.current = null;
        }
      }
      return !p;
    });
  }, [playing, sceneIndex, sceneElapsedSec, currentScene.durationSec]);

  const handleGoScene = useCallback((idx: number, autoPlay?: boolean) => {
    const clamped = Math.max(0, Math.min(activeScenesRef.current.length - 1, idx));
    clearPendingAdvance();
    voicedSceneKeyRef.current = null;
    pendingSeekRatioRef.current = 0;
    nextLeadInSecRef.current = 0;
    setScrubPreviewSec(null);
    setAudioProgressRatio(null);
    setSceneIndex(clamped);
    setSceneElapsedSec(0);
    if (autoPlay !== undefined) {
      if (autoPlay) audioEngine.unlockAudio();
      setPlaying(autoPlay);
    }
  }, []);

  const previewScrubToTime = useCallback(
    (targetSec: number) => {
      const { index, localSec, localRatio, clamped } = resolveSceneAtTime(targetSec);
      setScrubPreviewSec(clamped);
      setSceneIndex(index);
      setSceneElapsedSec(localSec);
      setAudioProgressRatio(voiceMode !== "mute" ? localRatio : null);
    },
    [resolveSceneAtTime, voiceMode]
  );

  const commitScrubToTime = useCallback(
    (targetSec: number) => {
      const { index, localSec, localRatio } = resolveSceneAtTime(targetSec);
      isScrubbingRef.current = false;
      setIsScrubbing(false);
      setScrubPreviewSec(null);
      setStageScrubHintSec(null);
      clearPendingAdvance();

      setSceneIndex(index);
      setSceneElapsedSec(localSec);
      setAudioProgressRatio(voiceMode !== "mute" ? localRatio : null);

      if (playing && voiceMode !== "mute") {
        if (
          index === activePlayingSceneIdxRef.current &&
          audioDrivenRef.current &&
          audioEngine.hasActiveBuffer()
        ) {
          audioEngine.seekToRatio(localRatio);
        } else {
          pendingSeekRatioRef.current = localRatio;
          nextLeadInSecRef.current = 0;
          seamlessAdvanceRef.current = true;
          voicedSceneKeyRef.current = null;
          setSeekCommitVersion((v) => v + 1);
        }
      } else {
        pendingSeekRatioRef.current = localRatio;
        nextLeadInSecRef.current = 0;
        voicedSceneKeyRef.current = null;
      }
    },
    [resolveSceneAtTime, playing, voiceMode]
  );

  const handleJumpTotalTime = useCallback(
    (targetSec: number) => {
      if (isScrubbingRef.current) {
        previewScrubToTime(targetSec);
      } else {
        commitScrubToTime(targetSec);
      }
    },
    [previewScrubToTime, commitScrubToTime]
  );

  const handleScrubPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = scrubTrackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    setHoverScrubSec(frac * totalDurationSec);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) return;
    stageDragRef.current = {
      active: true,
      started: false,
      startX: e.clientX,
      startY: e.clientY,
      startSec: totalElapsedSec,
      pointerId: e.pointerId,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = stageDragRef.current;
    if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.started) {
      if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
        stageDragRef.current = null;
        return;
      }
      if (Math.abs(dx) < 14) return;
      drag.started = true;
      isScrubbingRef.current = true;
      setIsScrubbing(true);
      try {
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    const width = Math.max(320, e.currentTarget.getBoundingClientRect().width);
    const deltaSec = (dx / width) * Math.min(140, totalDurationSec * 0.45);
    const nextSec = Math.max(0, Math.min(totalDurationSec - 0.05, drag.startSec + deltaSec));
    setStageScrubHintSec(nextSec);
    previewScrubToTime(nextSec);
  };

  const handleStagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = stageDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    stageDragRef.current = null;
    if (drag.started) {
      const targetSec = stageScrubHintSec ?? scrubPreviewSec ?? totalElapsedSec;
      commitScrubToTime(targetSec);
    }
  };

  const handleJumpToPillar = (pillarId: string) => {
    const idx = activeScenesRef.current.findIndex((s) => s.pillarId === pillarId);
    if (idx >= 0) handleGoScene(idx, true);
  };

  const handleJumpCueRatio = (ratio: number) => {
    const clamped = Math.max(0, Math.min(0.985, ratio));
    const curDur = sceneDurationsRef.current[sceneIndex] ?? currentScene.durationSec;
    setAudioProgressRatio(clamped);
    setSceneElapsedSec(clamped * curDur);
    if (playing && voiceMode !== "mute") {
      if (audioDrivenRef.current && audioEngine.hasActiveBuffer()) {
        audioEngine.seekToRatio(clamped);
      } else {
        pendingSeekRatioRef.current = clamped;
        seamlessAdvanceRef.current = true;
        voicedSceneKeyRef.current = null;
        setSeekCommitVersion((v) => v + 1);
      }
    } else {
      pendingSeekRatioRef.current = clamped;
      voicedSceneKeyRef.current = null;
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === "ArrowRight") {
        handleGoScene(sceneIndex + 1);
      } else if (e.code === "ArrowLeft") {
        handleGoScene(sceneIndex - 1);
      } else if (e.key.toLowerCase() === "s") {
        setShowSubtitles((v) => !v);
      } else if (e.key.toLowerCase() === "f") {
        void toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleTogglePlay, handleGoScene, sceneIndex, toggleFullscreen]);

  const handleCopyCurrentScript = async () => {
    await navigator.clipboard.writeText(currentNarration);
    setCopiedQuick(true);
    window.setTimeout(() => setCopiedQuick(false), 1800);
  };

  const handleSwitchDurationMode = (nextMode: VideoDurationMode) => {
    if (nextMode === durationMode) return;
    clearPendingAdvance();
    setPlaying(false);
    audioEngine.stopVoice();
    audioEngine.stopMusicBed();
    voicedSceneKeyRef.current = null;
    pendingSeekRatioRef.current = 0;
    nextLeadInSecRef.current = 0;
    prevSceneIdRef.current = null;
    setPrevScene(null);
    setScrubPreviewSec(null);
    setAudioProgressRatio(null);
    setSceneIndex(0);
    setSceneElapsedSec(0);
    setWarmState({ running: false, current: 0, total: getScenesForMode(nextMode).length, notice: null });
    setDurationMode(nextMode);
  };

  const handleResetDefaults = () => {
    try {
      localStorage.removeItem(STORAGE_PREFS_KEY);
    } catch {
      // ignore
    }
    audioEngine.resetServerCooldown();
    setMaleVoiceId("Charon");
    setAcousticPreset("gema-teater");
    setVoiceMode("auto");
    setMusicEnabled(true);
    setShowSubtitles(true);
    setFallbackNotice(null);
    setWarmState((w) => ({ ...w, notice: "Setelan suara dikembalikan ke bawaan: Pria Bariton Teater (Charon) · Gema Teater." }));
    voicedSceneKeyRef.current = null;
  };

  const handleWarmAllVoices = async () => {
    if (warmState.running) return;
    const list = activeScenes;
    setWarmState({ running: true, current: 0, total: list.length, notice: null });
    setVoiceMode("auto");
    audioEngine.resetServerCooldown();
    let done = 0;
    let lastErr: string | null = null;
    for (const sc of list) {
      const text = customNarrations[sc.id] ?? sc.defaultNarration;
      const res = await audioEngine.synthesizeSceneToCache(sc.id, text, maleVoiceId, { forceRetry: true });
      done++;
      if (res.ok) {
        if (res.durationSec && res.durationSec > 1) {
          setRealSceneDurations((prev) => ({ ...prev, [sc.id]: res.durationSec! }));
        }
        setWarmState({ running: true, current: done, total: list.length, notice: null });
      } else {
        lastErr = res.error || "Gagal menyiapkan suara server.";
        if (res.code === "NO_SERVER_KEY" || res.code === "RATE_LIMIT_429" || res.code === "PERMISSION_DENIED") {
          break;
        }
      }
    }
    const refreshed = await audioEngine.checkServerCache(
      list.map((s) => ({ id: s.id, text: customNarrations[s.id] ?? s.defaultNarration })),
      maleVoiceId
    );
    setCacheStatus({ ...refreshed, checked: true });
    setWarmState({
      running: false,
      current: refreshed.cachedCount,
      total: list.length,
      notice: lastErr
        ? lastErr
        : `Seluruh ${refreshed.cachedCount}/${list.length} klip suara ${maleVoiceId === "Charon" ? "Pria Bariton Teater (Charon)" : "Pria Gema Teater (Fenrir)"} siap diputar & diunduh.`,
    });
  };

  const handleRetryServerTts = () => {
    audioEngine.resetServerFallback();
    setFallbackNotice(null);
    setVoiceMode("auto");
    voicedSceneKeyRef.current = null;
    nextLeadInSecRef.current = 0;
    if (playing) {
      pendingSeekRatioRef.current = sceneProgress;
      setSeekCommitVersion((v) => v + 1);
    }
  };

  const handleCloseExportModal = () => {
    if (exportProgress?.downloadUrl) {
      URL.revokeObjectURL(exportProgress.downloadUrl);
    }
    setExportProgress(null);
  };

  const handleDownloadVideo = async () => {
    if (exportProgress && exportProgress.phase !== "done" && exportProgress.phase !== "error") {
      return;
    }
    if (exportProgress?.downloadUrl) {
      URL.revokeObjectURL(exportProgress.downloadUrl);
    }
    // Pause live playback so audio streams never collide
    setPlaying(false);
    audioEngine.stopVoice();
    audioEngine.stopMusicBed();

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportProgress({ phase: "assets", label: "Memulai ekspor video utuh...", pct: 2 });

    try {
      await exportPresentationVideo({
        scenes: activeScenes,
        customNarrations,
        aspectMode,
        voiceId: maleVoiceId,
        preset: acousticPreset,
        includeMusic: musicEnabled,
        includeSubtitles: showSubtitles,
        durationMode,
        signal: controller.signal,
        onProgress: (p) => setExportProgress(p),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "EXPORT_CANCELLED") {
        setExportProgress(null);
      } else {
        setExportProgress({
          phase: "error",
          label: msg || "Terjadi kendala saat membuat video. Silakan coba lagi.",
          pct: 0,
        });
      }
    } finally {
      exportAbortRef.current = null;
    }
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    handleCloseExportModal();
  };

  const navItems: { id: AppTab; label: string }[] = [
    { id: "panggung", label: "Panggung" },
    { id: "storyboard", label: "Storyboard" },
    { id: "rekonsiliasi", label: "Rekonsiliasi" },
    { id: "referensi", label: "Referensi" },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#08080a] text-[#f5f3ee]">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-50 border-b border-[#f5f3ee]/10 bg-[#08080a]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 sm:gap-8 px-4 sm:px-6 py-3.5">
          {/* Zone 1: Single wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab("panggung")}
            className="font-display text-base sm:text-lg font-extrabold tracking-tight text-gold-gradient whitespace-nowrap shrink-0 cursor-pointer"
          >
            Banjar Berdaya
          </button>

          {/* Zone 2: 4 clean single-line text nav links */}
          <nav className="flex items-center gap-4 sm:gap-6 overflow-x-auto text-xs sm:text-sm font-medium">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active ? "text-white" : "text-[#a6a39a] hover:text-white"
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute inset-x-0 -bottom-[14px] h-[2px] bg-[#d4a64a]" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#d4a64a] px-3.5 sm:px-4 py-2 text-xs font-semibold text-[#08080a] hover:bg-[#e5bc62] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Keluar</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Layar Penuh</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 px-4 sm:px-6 py-5 sm:py-7">
        {activeTab === "panggung" && (
          <div className="mx-auto max-w-6xl space-y-5">
            {/* Compact presentation title row above stage */}
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-xs text-[#a6a39a]">
                  Laporan Final 31 Desember 2026 · Efektivitas 99,02% · Realisasi Rp 82.900.855.332
                </div>
                <h1 className="mt-0.5 font-display text-xl sm:text-2xl font-bold tracking-tight text-white">
                  Kaleidoskop Capaian Kinerja Pemerintah Kota Banjar 2026
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {/* Duration mode toggle (6 Menit Lengkap / 3 Menit Ringkas) */}
                <div className="inline-flex items-center gap-1 rounded-lg bg-[#121217] p-1 border border-[#d4a64a]/30 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleSwitchDurationMode("6m")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      durationMode === "6m"
                        ? "bg-[#d4a64a] text-[#08080a] font-semibold"
                        : "text-[#a6a39a] hover:text-white"
                    }`}
                  >
                    <Clock className="h-3.5 w-3.5" />
                    6 Menit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchDurationMode("3m")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      durationMode === "3m"
                        ? "bg-[#d4a64a] text-[#08080a] font-semibold"
                        : "text-[#a6a39a] hover:text-white"
                    }`}
                  >
                    <Clock className="h-3.5 w-3.5" />
                    3 Menit
                  </button>
                </div>
                {/* Format terkunci lanskap 16:9 HD (tanpa mode potret) */}
                <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#121217] px-3 py-1.5 border border-[#f5f3ee]/10 shrink-0 text-xs font-medium text-[#f2cf78]">
                  <Monitor className="h-3.5 w-3.5" />
                  16:9 HD
                </div>
                <button
                  type="button"
                  onClick={() => void handleDownloadVideo()}
                  disabled={Boolean(exportProgress && exportProgress.phase !== "done" && exportProgress.phase !== "error")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#d4a64a] px-3.5 py-1.5 text-xs font-semibold text-[#08080a] hover:bg-[#e5bc62] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
                  title="Ekspor dan unduh presentasi video menjadi file MP4 HD 16:9"
                >
                  {exportProgress && exportProgress.phase !== "done" && exportProgress.phase !== "error" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  Export ke MP4
                </button>
              </div>
            </div>

            {/* Cinema Stage Container (Fullscreen target) */}
            <div
              ref={stageContainerRef}
              className={`space-y-3 ${
                isFullscreen
                  ? "bg-[#050507] p-4 sm:p-6 flex flex-col justify-center min-h-screen"
                  : ""
              }`}
            >
              <div
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerEnd}
                onPointerCancel={handleStagePointerEnd}
                className={`relative select-none touch-pan-y ${
                  stageScrubHintSec !== null ? "cursor-grabbing" : "cursor-grab"
                }`}
                title="Geser kiri/kanan pada video untuk memindahkan posisi waktu"
              >
                <CinemaStage
                  scene={currentScene}
                  prevScene={prevScene}
                  totalScenes={activeScenes.length}
                  sceneProgress={sceneProgress}
                  overallProgress={Math.min(1, Math.max(0, totalElapsedSec / totalDurationSec))}
                  narrationText={currentNarration}
                  aspectMode={aspectMode}
                  playing={playing}
                  showSubtitles={showSubtitles}
                  onJumpToPillar={handleJumpToPillar}
                  onJumpCueRatio={handleJumpCueRatio}
                />
                {stageScrubHintSec !== null && (
                  <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-lg border border-[#d4a64a]/60 bg-[#08080a]/90 px-3.5 py-1.5 font-mono text-xs font-semibold tabular-nums text-[#f8e1a6] shadow-xl backdrop-blur-md">
                    {formatTimeMMSS(stageScrubHintSec)} · {currentScene.title}
                  </div>
                )}
              </div>

              {/* Transport & Timeline Scrubber Bar */}
              <div className="mx-auto w-full rounded-xl border border-[#f5f3ee]/10 bg-[#101015] px-4 py-3 space-y-3">
                {/* Seamless continuous unified video timeline scrubber (draggable + visible gold knob) */}
                <div className="space-y-1.5">
                  {(() => {
                    const activePct = Math.min(
                      100,
                      Math.max(0, (totalElapsedSec / totalDurationSec) * 100)
                    );
                    const tipSec = isScrubbing ? totalElapsedSec : hoverScrubSec;
                    const tipPct =
                      tipSec !== null
                        ? Math.min(100, Math.max(0, (tipSec / totalDurationSec) * 100))
                        : null;
                    const tipScene =
                      tipSec !== null
                        ? activeScenes[resolveSceneAtTime(tipSec).index] ?? currentScene
                        : null;

                    return (
                      <div
                        ref={scrubTrackRef}
                        onMouseMove={handleScrubPointerMove}
                        onMouseLeave={() => setHoverScrubSec(null)}
                        className="group relative flex h-7 w-full items-center touch-none"
                      >
                        {/* Hover/drag timestamp tooltip */}
                        {tipSec !== null && tipPct !== null && tipScene && (
                          <div
                            className="pointer-events-none absolute -top-8 z-20 -translate-x-1/2 whitespace-nowrap rounded-md border border-[#d4a64a]/50 bg-[#0c0c12]/95 px-2 py-0.5 text-[10.5px] font-mono tabular-nums text-[#f8e1a6] shadow-lg"
                            style={{ left: `${Math.min(92, Math.max(8, tipPct))}%` }}
                          >
                            {formatTimeMMSS(tipSec)} · {tipScene.title}
                          </div>
                        )}

                        {/* Track */}
                        <div className="relative h-2 group-hover:h-2.5 w-full rounded-full bg-[#f5f3ee]/14 overflow-hidden transition-[height] duration-150">
                          <div
                            className="h-full"
                            style={{
                              width: `${activePct}%`,
                              background:
                                "linear-gradient(90deg, #b5842e 0%, #d4a64a 55%, #f8e1a6 100%)",
                            }}
                          />
                          {activeScenes.slice(1).map((s, i) => {
                            const leftPct = (sceneStarts[i + 1] / totalDurationSec) * 100;
                            return (
                              <span
                                key={s.id}
                                aria-hidden="true"
                                className="pointer-events-none absolute top-0 bottom-0 w-px bg-[#08080a]/65"
                                style={{ left: `${leftPct}%` }}
                              />
                            );
                          })}
                        </div>

                        {/* Visible glowing gold drag thumb */}
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#08080a] bg-[#f8e1a6] shadow-[0_0_12px_rgba(240,200,105,0.85)] transition-transform duration-150 ${
                            isScrubbing
                              ? "h-5 w-5 scale-110"
                              : "h-4 w-4 group-hover:scale-125"
                          }`}
                          style={{ left: `${activePct}%` }}
                        />

                        {/* Full-area accessible range input for mouse, touch & keyboard dragging */}
                        <input
                          type="range"
                          min={0}
                          max={totalDurationSec}
                          step={0.05}
                          value={totalElapsedSec}
                          onPointerDown={() => {
                            isScrubbingRef.current = true;
                            setIsScrubbing(true);
                          }}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            handleJumpTotalTime(val);
                          }}
                          onPointerUp={(e) => {
                            const val = parseFloat((e.target as HTMLInputElement).value);
                            commitScrubToTime(val);
                          }}
                          onPointerCancel={(e) => {
                            const val = parseFloat((e.target as HTMLInputElement).value);
                            commitScrubToTime(val);
                          }}
                          onMouseUp={(e) => {
                            if (isScrubbingRef.current) {
                              const val = parseFloat((e.target as HTMLInputElement).value);
                              commitScrubToTime(val);
                            }
                          }}
                          onTouchEnd={(e) => {
                            if (isScrubbingRef.current) {
                              const val = parseFloat((e.target as HTMLInputElement).value);
                              commitScrubToTime(val);
                            }
                          }}
                          onKeyUp={(e) => {
                            if (
                              e.key === "ArrowLeft" ||
                              e.key === "ArrowRight" ||
                              e.key === "Home" ||
                              e.key === "End"
                            ) {
                              commitScrubToTime(parseFloat((e.target as HTMLInputElement).value));
                            }
                          }}
                          aria-label="Timeline video utuh (geser untuk pindah waktu)"
                          className="absolute inset-0 z-10 h-full w-full opacity-0 cursor-pointer"
                        />
                      </div>
                    );
                  })()}

                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#a6a39a]">
                    <span className="truncate pr-2">
                      Video Utuh ·{" "}
                      <span className="font-sans text-[#f5f3ee] font-medium">
                        {currentScene.title}
                      </span>
                      <span className="hidden sm:inline text-[#a6a39a]/75 font-sans">
                        {" "}· geser garis waktu atau layar
                      </span>
                    </span>
                    <span className="shrink-0">
                      {formatTimeMMSS(totalElapsedSec)} / {formatTimeMMSS(totalDurationSec)}
                    </span>
                  </div>
                </div>

                {/* Main button controls */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {/* Left: Playback controls */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleGoScene(sceneIndex - 1)}
                      disabled={sceneIndex === 0}
                      className="rounded-lg p-2 text-[#f5f3ee]/85 hover:bg-[#f5f3ee]/10 disabled:opacity-35 cursor-pointer transition-colors"
                      title="Scene sebelumnya"
                    >
                      <SkipBack className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleTogglePlay}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#d4a64a] px-4 py-2 text-xs font-semibold text-[#08080a] hover:bg-[#e5bc62] transition-colors cursor-pointer"
                    >
                      {playing ? (
                        <>
                          <Pause className="h-4 w-4" />
                          Jeda
                        </>
                      ) : (
                        <>
                          <Play className="h-4 w-4" />
                          Putar Utuh
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleGoScene(sceneIndex + 1)}
                      disabled={sceneIndex === activeScenes.length - 1}
                      className="rounded-lg p-2 text-[#f5f3ee]/85 hover:bg-[#f5f3ee]/10 disabled:opacity-35 cursor-pointer transition-colors"
                      title="Bagian berikutnya"
                    >
                      <SkipForward className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleGoScene(0, true)}
                      className="rounded-lg p-2 text-[#a6a39a] hover:text-white hover:bg-[#f5f3ee]/10 cursor-pointer transition-colors"
                      title="Putar ulang dari awal"
                    >
                      <RotateCcw className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Right: Subtitle, Music, Copy, Fullscreen */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowSubtitles((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        showSubtitles
                          ? "border-[#d4a64a]/50 bg-[#d4a64a]/12 text-[#f2cf78]"
                          : "border-[#f5f3ee]/12 text-[#a6a39a] hover:text-white"
                      }`}
                    >
                      <Subtitles className="h-3.5 w-3.5" />
                      Subtitle
                    </button>
                    <button
                      type="button"
                      onClick={() => setMusicEnabled((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        musicEnabled
                          ? "border-[#d4a64a]/50 bg-[#d4a64a]/12 text-[#f2cf78]"
                          : "border-[#f5f3ee]/12 text-[#a6a39a] hover:text-white"
                      }`}
                    >
                      <Music className="h-3.5 w-3.5" />
                      Musik Latar
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyCurrentScript}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#f5f3ee]/12 px-2.5 py-1.5 text-xs font-medium text-[#c7c3b8] hover:border-[#f0c869]/50 hover:text-white transition-colors cursor-pointer"
                    >
                      {copiedQuick ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#10b981]" />
                          Disalin
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Salin Naskah
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadVideo()}
                      disabled={Boolean(exportProgress && exportProgress.phase !== "done" && exportProgress.phase !== "error")}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#d4a64a] px-3 py-1.5 text-xs font-semibold text-[#08080a] hover:bg-[#e5bc62] disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
                      title="Export dan download video versi MP4 16:9 HD sesuai setelan suara, teks, dan transisi saat ini"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Export ke MP4
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleFullscreen()}
                      className="rounded-lg border border-[#f5f3ee]/12 p-1.5 text-[#c7c3b8] hover:border-[#f0c869]/50 hover:text-white transition-colors cursor-pointer"
                      title="Mode layar penuh"
                    >
                      {isFullscreen ? (
                        <Minimize2 className="h-3.5 w-3.5" />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Audio & Acoustic Preset Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 rounded-xl border border-[#f5f3ee]/10 bg-[#101014] p-4">
              <div className="lg:col-span-7 space-y-2">
                <div className="text-xs font-medium text-[#f5f3ee]">
                  Preset Akustik Narator
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {ACOUSTIC_PRESETS.map((p) => {
                    const selected = acousticPreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setAcousticPreset(p.id)}
                        className={`text-left rounded-lg border px-3 py-2 transition-colors cursor-pointer ${
                          selected
                            ? "border-[#d4a64a]/70 bg-[#d4a64a]/12"
                            : "border-[#f5f3ee]/10 bg-[#0b0b0f] hover:border-[#f5f3ee]/25"
                        }`}
                      >
                        <div className={`text-xs font-semibold ${selected ? "text-[#f2cf78]" : "text-white"}`}>
                          {p.label}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-[#a6a39a] leading-snug">
                          {p.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="lg:col-span-5 flex flex-col justify-between gap-2.5 lg:border-l lg:border-[#f5f3ee]/10 lg:pl-4">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <div className="text-xs font-medium text-[#f5f3ee]">
                      Karakter Suara Pria (Terkunci {durationMode === "3m" ? "3 Menit" : "6 Menit"})
                    </div>
                    <button
                      type="button"
                      onClick={handleResetDefaults}
                      className="inline-flex items-center gap-1 rounded-md border border-[#d4a64a]/35 bg-[#0b0b0f] px-2 py-0.5 text-[10.5px] font-medium text-[#f0c869] hover:bg-[#d4a64a]/15 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset Bawaan
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 mb-2.5">
                    {MALE_VOICE_OPTIONS.map((v) => {
                      const active = maleVoiceId === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => {
                            setMaleVoiceId(v.id);
                            voicedSceneKeyRef.current = null;
                          }}
                          className={`text-left rounded-lg border px-2.5 py-1.5 transition-colors cursor-pointer ${
                            active
                              ? "border-[#d4a64a]/80 bg-[#d4a64a]/15"
                              : "border-[#f5f3ee]/10 bg-[#0b0b0f] hover:border-[#f5f3ee]/25"
                          }`}
                        >
                          <div className={`text-[11px] font-semibold leading-tight ${active ? "text-[#f2cf78]" : "text-white"}`}>
                            {v.label}
                          </div>
                          <div className="text-[9.5px] text-[#a6a39a] leading-tight mt-0.5 truncate">
                            {v.subtitle}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="text-xs font-medium text-[#f5f3ee] mb-1.5">
                    Sumber Sulih Suara (dengan Fallback Aman)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "auto", label: "Otomatis", icon: Volume2 },
                        { id: "local", label: "Suara Lokal", icon: Volume2 },
                        { id: "mute", label: "Senyap", icon: VolumeX },
                      ] as const
                    ).map((opt) => {
                      const Icon = opt.icon;
                      const active = voiceMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setVoiceMode(opt.id);
                            voicedSceneKeyRef.current = null;
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? "border-[#d4a64a]/70 bg-[#d4a64a]/15 text-[#f2cf78]"
                              : "border-[#f5f3ee]/10 bg-[#0b0b0f] text-[#a6a39a] hover:text-white"
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="text-[11px] text-[#a6a39a] leading-snug">
                  {activeBackend === "server" &&
                    `Suara ${maleVoiceId === "Fenrir" ? "Pria Gema Teater (bass dada rendah)" : "Pria Bariton Teater"} konsisten sama di semua slide.`}
                  {activeBackend === "local" && (
                    <span>
                      {fallbackNotice
                        ? fallbackNotice
                        : "Suara pria lokal konsisten terkunci agar pemutaran tetap lancar."}{" "}
                      <button
                        type="button"
                        onClick={handleRetryServerTts}
                        className="text-[#f0c869] hover:underline ml-1 cursor-pointer"
                      >
                        Coba server lagi
                      </button>
                    </span>
                  )}
                  {activeBackend === "muted" && "Audio dinonaktifkan. Subtitle dan animasi tetap sinkron penuh."}
                  {activeBackend === "idle" &&
                    (maleVoiceId === "Charon"
                      ? "Suara bawaan terkunci: Pria Bariton Teater (Charon) · bariton hangat, gema aula & kompresi siaran."
                      : "Suara Pria Gema Teater (Fenrir) · bass dada rendah, gema aula gelap hangat & kompresi siaran.")}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#f5f3ee]/10 bg-[#0b0b0f] px-2 py-1 text-[10.5px] font-mono tabular-nums text-[#e4e0d5]">
                      Suara {durationMode === "3m" ? "3m" : "6m"}: {cacheStatus.cachedCount}/{cacheStatus.total} tersimpan
                    </span>
                    <button
                      type="button"
                      disabled={warmState.running}
                      onClick={() => void handleWarmAllVoices()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#d4a64a]/50 bg-[#d4a64a]/12 px-2.5 py-1 text-[10.5px] font-semibold text-[#f2cf78] hover:bg-[#d4a64a]/22 disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {warmState.running ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Menyiapkan {warmState.current}/{warmState.total}...
                        </>
                      ) : (
                        "Siapkan Semua Suara"
                      )}
                    </button>
                  </div>
                  {warmState.notice && (
                    <div className="mt-1.5 text-[10.5px] text-[#f0c869] leading-snug">
                      {warmState.notice}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Seamless video chapter jump strip */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#a6a39a]">
                <span>Alur Video Utuh ({formatTimeMMSS(totalDurationSec)} · Tanpa Jeda Scene)</span>
                <span className="hidden sm:inline">Pintasan: Spasi putar/jeda · ←/→ geser bagian · F layar penuh</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                {activeScenes.map((s, idx) => {
                  const isCurrent = idx === sceneIndex;
                  const pillar = PILLARS.find((p) => p.id === s.pillarId);
                  const durSec = Math.round(sceneDurations[idx] ?? s.durationSec);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => handleGoScene(idx, true)}
                      className={`text-left rounded-lg border p-2.5 transition-all cursor-pointer ${
                        isCurrent
                          ? "bg-[#16161f] border-[#d4a64a]/80"
                          : "bg-[#101014] border-[#f5f3ee]/8 hover:border-[#f5f3ee]/25"
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                        <span style={{ color: s.accentHex }}>{s.code}</span>
                        <span className="text-[#a6a39a]">{durSec}s</span>
                      </div>
                      <div className="mt-1 text-xs font-semibold text-white truncate">
                        {s.title}
                      </div>
                      {pillar && (
                        <div className="mt-0.5 text-[10px] font-mono text-[#a6a39a] tabular-nums">
                          {pillar.kinerjaFinal.toFixed(2).replace(".", ",")}% · {pillar.anggaranFinalShort}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {activeTab === "storyboard" && (
          <StoryboardView
            scenes={activeScenes}
            customNarrations={customNarrations}
            activeSceneIndex={sceneIndex}
            onUpdateNarration={(id, text) =>
              setCustomNarrations((prev) => ({ ...prev, [id]: text }))
            }
            onResetNarrations={() => setCustomNarrations({})}
            onPlayScene={(idx) => {
              setActiveTab("panggung");
              handleGoScene(idx, true);
            }}
          />
        )}

        {activeTab === "rekonsiliasi" && <ReconciliationView />}

        {activeTab === "referensi" && <ReferenceView />}
      </main>

      {/* In-app Video Export Progress Overlay */}
      {exportProgress && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#d4a64a]/40 bg-[#111117] p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {exportProgress.phase === "done" ? (
                  <Check className="h-5 w-5 text-[#10b981] shrink-0" />
                ) : exportProgress.phase === "error" ? (
                  <X className="h-5 w-5 text-[#fb7185] shrink-0" />
                ) : (
                  <Loader2 className="h-5 w-5 text-[#f0c869] animate-spin shrink-0" />
                )}
                <div>
                  <h3 className="font-display text-sm font-bold text-white">
                    {exportProgress.phase === "done"
                      ? "Video Siap Digunakan"
                      : exportProgress.phase === "error"
                        ? "Ekspor Video Tergendala"
                        : `Mengekspor Video ${aspectMode} (MP4)`}
                  </h3>
                  <p className="mt-0.5 text-xs text-[#a6a39a]">{exportProgress.label}</p>
                </div>
              </div>
              {(exportProgress.phase === "done" || exportProgress.phase === "error") && (
                <button
                  type="button"
                  onClick={handleCloseExportModal}
                  className="rounded-lg p-1 text-[#a6a39a] hover:text-white cursor-pointer"
                  aria-label="Tutup"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {exportProgress.phase !== "error" && (
              <div className="space-y-1.5">
                <div className="h-2 w-full rounded-full bg-[#f5f3ee]/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#d4a64a] to-[#f8e1a6] transition-[width] duration-200"
                    style={{ width: `${Math.max(2, Math.min(100, exportProgress.pct))}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#a6a39a]">
                  <span>{exportProgress.pct}%</span>
                  {typeof exportProgress.voiceCount === "number" && exportProgress.totalScenes && (
                    <span>
                      Audio pria terkunci: {exportProgress.voiceCount}/{exportProgress.totalScenes} bagian
                    </span>
                  )}
                </div>
                {exportProgress.phase === "done" &&
                  typeof exportProgress.voiceCount === "number" &&
                  typeof exportProgress.totalScenes === "number" &&
                  exportProgress.voiceCount < exportProgress.totalScenes && (
                    <p className="rounded-lg border border-[#d4a64a]/35 bg-[#d4a64a]/10 px-2.5 py-1.5 text-[11px] text-[#f2cf78] leading-snug">
                      Sebagian dubbing server belum tersedia ({exportProgress.voiceCount}/{exportProgress.totalScenes}). Pastikan billing Gemini API aktif di Settings &gt; Secrets lalu klik <strong>Siapkan Semua Suara</strong> agar semua bagian terisi penuh suara Charon.
                    </p>
                  )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {exportProgress.phase !== "done" && exportProgress.phase !== "error" ? (
                <button
                  type="button"
                  onClick={handleCancelExport}
                  className="rounded-lg border border-[#f5f3ee]/15 px-3 py-1.5 text-xs font-medium text-[#c7c3b8] hover:text-white cursor-pointer"
                >
                  Batalkan
                </button>
              ) : exportProgress.phase === "done" && exportProgress.downloadUrl ? (
                <>
                  <button
                    type="button"
                    onClick={handleCloseExportModal}
                    className="rounded-lg border border-[#f5f3ee]/15 px-3 py-1.5 text-xs font-medium text-[#c7c3b8] hover:text-white cursor-pointer"
                  >
                    Tutup
                  </button>
                  <a
                    href={exportProgress.downloadUrl}
                    download={exportProgress.filename || "kaleidoskop-kota-banjar-2026.mp4"}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#d4a64a] px-4 py-1.5 text-xs font-semibold text-[#08080a] hover:bg-[#e5bc62] cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Unduh {exportProgress.format?.toUpperCase() || "Video"}
                    {exportProgress.sizeMb ? ` (${exportProgress.sizeMb} MB)` : ""}
                  </a>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleCloseExportModal}
                  className="rounded-lg bg-[#d4a64a] px-4 py-1.5 text-xs font-semibold text-[#08080a] hover:bg-[#e5bc62] cursor-pointer"
                >
                  Selesai
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quiet minimal footer */}
      <footer className="border-t border-[#f5f3ee]/8 px-6 py-4 text-center text-[11px] text-[#a6a39a]">
        Sinergi Pemerintah dan Masyarakat Kota Banjar di Provinsi Jawa Barat · Banjar Berdaya Bangun Masagi · Data Final 31 Desember 2026
      </footer>
    </div>
  );
}

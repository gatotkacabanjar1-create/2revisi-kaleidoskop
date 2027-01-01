import { buildSpokenWeightMap } from "../data/kaleidoskopData";
import { getLocalTTSManager, type SceneData } from "./local-tts-precache";


export type AcousticPreset = "gema-teater" | "studio-radio" | "jernih-natural";
export type MaleVoiceId = "Fenrir" | "Charon";
export type VoiceSourceMode = "auto" | "local" | "mute";
export type ActiveVoiceBackend = "idle" | "server" | "local" | "muted";

export interface AcousticPresetInfo {
  id: AcousticPreset;
  label: string;
  description: string;
  stylePrompt: string;
}

// Measured across all 139 natural sentence breaks in the narrator's recordings
// (median 525ms / mean 535ms raw -> ~510ms at 1.04x playback rate).
// Shared identically between live playback and exported video so scene transitions
// breathe identically to normal sentence-to-sentence pauses.
// Zero dead silence between scenes so narration flows seamlessly back-to-back;
// visual transitions stay uniform across live preview and exported MP4 via SCENE_TRANSITION_SEC.
export const INTER_SCENE_PAUSE_SEC = 0;
export const SCENE_TRANSITION_SEC = 0.34;
export const NARRATION_PLAYBACK_RATE = 1.04;
export const NARRATION_PLAYBACK_RATE_3M = 1.05;

export function getPlaybackRateForMode(mode: "6m" | "3m" = "6m"): number {
  return mode === "3m" ? NARRATION_PLAYBACK_RATE_3M : NARRATION_PLAYBACK_RATE;
}

export function estimateLocalSpeechDuration(
  text: string,
  voiceId: MaleVoiceId = "Charon",
  durationMode: "6m" | "3m" = "6m"
): number {
  const spoken = normalizeForSpeech(text);
  if (!spoken) return 4;
  const { total } = buildSpokenWeightMap(spoken);
  const baseRate = getPlaybackRateForMode(durationMode);
  const rate = voiceId === "Charon" ? baseRate : Math.max(0.95, baseRate - 0.03);
  return Math.max(3, total / (14.2 * rate));
}

export interface MaleVoiceOption {
  id: MaleVoiceId;
  label: string;
  subtitle: string;
}

export const MALE_VOICE_OPTIONS: MaleVoiceOption[] = [
  {
    id: "Fenrir",
    label: "Pria Gema Teater",
    subtitle: "Bass dada rendah, gema aula gelap hangat & kompresi siaran",
  },
  {
    id: "Charon",
    label: "Pria Bariton Teater",
    subtitle: "Bariton hangat teater, terkunci konsisten di seluruh bagian",
  },
];

// Deep resonant adult male voice style direction strictly locked across the entire continuous video
export const MALE_VOICE_STYLE: Record<MaleVoiceId, string> = {
  Fenrir:
    "Deep resonant adult Indonesian male theatrical narrator. Rich low chest bass, warm dark hall resonance, broadcast-compressed authoritative tone, calm measured unhurried tempo with natural breathing pauses at periods, crystal clear on every number and item, exact same male voice every slide. Read verbatim.",
  Charon:
    "Deep warm baritone Indonesian male theatrical narrator. Focused broadcast-compressed authoritative tone, firm warm resonance, calm measured unhurried tempo with natural breathing pauses at periods, crystal clear on every number and item, exact same male baritone voice every slide. Read verbatim.",
};

export interface BroadcastDspParams {
  hpFreq: number;
  lowShelfFreq: number;
  lowShelfGain: number;
  midPeakFreq: number;
  midPeakQ: number;
  midPeakGain: number;
  highShelfFreq: number;
  highShelfGain: number;
  compThreshold: number;
  compRatio: number;
  compKnee: number;
  compAttack: number;
  compRelease: number;
  dryGain: number;
  wetGain: number;
  wetLowpassFreq: number;
  voiceOutGain: number;
}

// Single source of truth for acoustic DSP chain shared identically between live playback and exported MP4
export function getBroadcastDspParams(preset: AcousticPreset, voiceId: MaleVoiceId = "Charon"): BroadcastDspParams {
  if (preset === "gema-teater") {
    return voiceId === "Charon"
      ? {
          hpFreq: 52,
          lowShelfFreq: 135,
          lowShelfGain: 6.2,
          midPeakFreq: 260,
          midPeakQ: 1.0,
          midPeakGain: 3.0,
          highShelfFreq: 4600,
          highShelfGain: -0.4,
          compThreshold: -24,
          compRatio: 4.8,
          compKnee: 9,
          compAttack: 0.003,
          compRelease: 0.15,
          dryGain: 0.92,
          wetGain: 0.22,
          wetLowpassFreq: 1680,
          voiceOutGain: 1.24,
        }
      : {
          // Pria Gema Teater: bass dada rendah, gema aula gelap hangat, kompresi siaran
          hpFreq: 38,
          lowShelfFreq: 118,
          lowShelfGain: 9.2,
          midPeakFreq: 205,
          midPeakQ: 0.95,
          midPeakGain: 3.6,
          highShelfFreq: 4100,
          highShelfGain: -1.4,
          compThreshold: -25,
          compRatio: 5.2,
          compKnee: 10,
          compAttack: 0.003,
          compRelease: 0.17,
          dryGain: 0.86,
          wetGain: 0.34,
          wetLowpassFreq: 1580,
          voiceOutGain: 1.26,
        };
  }
  if (preset === "studio-radio") {
    return {
      hpFreq: 75,
      lowShelfFreq: 145,
      lowShelfGain: voiceId === "Charon" ? 3.8 : 4.6,
      midPeakFreq: 2900,
      midPeakQ: 0.9,
      midPeakGain: 3.4,
      highShelfFreq: 5800,
      highShelfGain: 1.5,
      compThreshold: -24,
      compRatio: 5.0,
      compKnee: 8,
      compAttack: 0.003,
      compRelease: 0.14,
      dryGain: 0.98,
      wetGain: 0.07,
      wetLowpassFreq: 1900,
      voiceOutGain: 1.22,
    };
  }
  return {
    hpFreq: 62,
    lowShelfFreq: 120,
    lowShelfGain: voiceId === "Charon" ? 1.8 : 2.5,
    midPeakFreq: 1200,
    midPeakQ: 0.8,
    midPeakGain: 0.4,
    highShelfFreq: 4500,
    highShelfGain: 0.4,
    compThreshold: -18,
    compRatio: 2.6,
    compKnee: 12,
    compAttack: 0.005,
    compRelease: 0.18,
    dryGain: 1.0,
    wetGain: 0.08,
    wetLowpassFreq: 1850,
    voiceOutGain: 1.18,
  };
}

export const ACOUSTIC_PRESETS: AcousticPresetInfo[] = [
  {
    id: "gema-teater",
    label: "Gema Teater",
    description: "Bariton hangat teater, gema aula gelap & kompresi siaran",
    stylePrompt: MALE_VOICE_STYLE.Charon,
  },
  {
    id: "studio-radio",
    label: "Studio Radio",
    description: "Bariton pria dekat, kompresi siaran fokus",
    stylePrompt: MALE_VOICE_STYLE.Charon,
  },
  {
    id: "jernih-natural",
    label: "Jernih Natural",
    description: "Suara pria tegas, hangat, jernih tiap angka",
    stylePrompt: MALE_VOICE_STYLE.Fenrir,
  },
];

// Keep script verbatim as written except stripping [stage headers], expanding standalone TPT,
// converting % to Indonesian "persen", and applying standard Indonesian pronunciation for PAUD (pa ud) and RA (er a).
export function normalizeForSpeech(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\bTPT\b/g, "Tingkat Pengangguran Terbuka")
    .replace(/\bPAUD\b/gi, "pa ud")
    .replace(/\bRA\b/g, "er a")
    .replace(/(\d)\s*%/g, "$1 persen")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Strip trailing non-audio metadata chunks (e.g. C2PA manifests appended by Gemini 3.8 TTS)
// so every browser decodes pure PCM cleanly with zero end-of-clip pops or silent padding.
export function stripTrailingWavMetadata(arrayBuf: ArrayBuffer): ArrayBuffer {
  if (arrayBuf.byteLength < 44) return arrayBuf;
  const view = new DataView(arrayBuf);
  const readTag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );
  if (readTag(0) !== "RIFF" || readTag(8) !== "WAVE") return arrayBuf;

  let offset = 12;
  while (offset + 8 <= arrayBuf.byteLength) {
    const tag = readTag(offset);
    const size = view.getUint32(offset + 4, true);
    if (tag === "data") {
      const end = Math.min(arrayBuf.byteLength, offset + 8 + size);
      if (end < arrayBuf.byteLength) {
        const sliced = arrayBuf.slice(0, end);
        new DataView(sliced).setUint32(4, sliced.byteLength - 8, true);
        return sliced;
      }
      return arrayBuf;
    }
    offset += 8 + size + (size % 2);
  }
  return arrayBuf;
}

// Strip dead leading and trailing silence using a 15ms RMS energy window so quiet breath/room-tone
// tails (0.12s-0.32s) are completely removed and parts flow back-to-back with zero audible gap.
export function trimAudioBufferSilence(
  ctx: AudioContext,
  buffer: AudioBuffer,
  rmsThreshold = 0.018
): AudioBuffer {
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const channels = buffer.numberOfChannels;
  if (length <= Math.floor(sampleRate * 0.12)) return buffer;

  const winSize = Math.max(16, Math.floor(sampleRate * 0.015)); // 15ms RMS window
  const windowRms = (start: number, end: number): number => {
    const count = end - start;
    if (count <= 0) return 0;
    let maxRms = 0;
    for (let ch = 0; ch < channels; ch++) {
      const data = buffer.getChannelData(ch);
      let sum = 0;
      for (let i = start; i < end; i++) {
        const v = data[i];
        sum += v * v;
      }
      const r = Math.sqrt(sum / count);
      if (r > maxRms) maxRms = r;
    }
    return maxRms;
  };

  let firstSample = 0;
  let foundStart = false;
  for (let i = 0; i < length; i += winSize) {
    const end = Math.min(length, i + winSize);
    if (windowRms(i, end) > rmsThreshold) {
      firstSample = i;
      foundStart = true;
      break;
    }
  }

  let lastSample = length;
  let foundEnd = false;
  for (let i = length; i > firstSample; i -= winSize) {
    const start = Math.max(firstSample, i - winSize);
    if (windowRms(start, i) > rmsThreshold) {
      lastSample = i;
      foundEnd = true;
      break;
    }
  }

  if (!foundStart || !foundEnd || lastSample <= firstSample) return buffer;

  const leadGuard = Math.floor(sampleRate * 0.005); // 5ms clean attack guard
  const trailGuard = Math.floor(sampleRate * 0.018); // 18ms smooth intonation tail (zero gap, zero click)
  const start = Math.max(0, firstSample - leadGuard);
  const end = Math.min(length, lastSample + trailGuard);
  const trimmedLen = Math.max(1, end - start);

  if (trimmedLen >= length - Math.floor(sampleRate * 0.015)) return buffer;

  const out = ctx.createBuffer(channels, trimmedLen, sampleRate);
  const fadeIn = Math.min(trimmedLen, Math.floor(sampleRate * 0.004));
  const fadeOut = Math.min(trimmedLen, Math.floor(sampleRate * 0.016));

  for (let ch = 0; ch < channels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    dst.set(src.subarray(start, end));
    for (let i = 0; i < fadeIn; i++) {
      dst[i] *= i / fadeIn;
    }
    for (let i = 0; i < fadeOut; i++) {
      const idx = trimmedLen - 1 - i;
      dst[idx] *= i / fadeOut;
    }
  }
  return out;
}

// Dark warm hall impulse response with gentle 1-pole lowpass damping (no harsh metallic tail)
function createImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(rate * durationSec));
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const channelData = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      const preDelayFade = i < rate * 0.02 ? i / (rate * 0.02) : 1;
      const white = Math.random() * 2 - 1;
      // Heavy lowpass damping for dark, velvet, warm concert-hall reverb tail
      lp = lp * 0.78 + white * 0.22;
      channelData[i] = lp * env * preDelayFade;
    }
  }
  return impulse;
}

class KaleidoskopAudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;

  // Voice FX chain
  private voiceInput: GainNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private lowShelf: BiquadFilterNode | null = null;
  private midPeak: BiquadFilterNode | null = null;
  private highShelf: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private wetLowpass: BiquadFilterNode | null = null;
  private convolver: ConvolverNode | null = null;
  private voiceOut: GainNode | null = null;

  // Procedural ambient cinema bed
  private musicMaster: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private chordTimer: number | null = null;
  private activeOscs: OscillatorNode[] = [];
  private musicEnabled = true;
  private isSpeaking = false;
  private currentPreset: AcousticPreset = "gema-teater";
  private currentVoiceId: MaleVoiceId = "Charon";

  // Playback state & strict session voice consistency lock
  private currentBufferSource: AudioBufferSourceNode | null = null;
  private currentBuffer: AudioBuffer | null = null;
  private currentBufferStartCtxTime = 0;
  private currentBufferStartOffset = 0;
  private currentDurationMode: "6m" | "3m" = "6m";
  private currentPlaybackRate = NARRATION_PLAYBACK_RATE;
  private currentBufferCallbacks: {
    onProgress?: (ratio: number, durationSec?: number) => void;
    onEnded?: () => void;
  } = {};
  private audioProgressRaf: number | null = null;
  private clientWavCache = new Map<string, string>();
  private decodedBufferCache = new Map<string, AudioBuffer>();
  private missedCacheKeys = new Set<string>();
  private serverKeyUnavailable = false;
  private inFlightFetches = new Map<string, Promise<AudioBuffer | null>>();
  private lockedLocalVoiceName: string | null = null;
  private lockedLocalIsFemaleFallback = false;
  private uncachedCooldownUntil = 0;
  private lastFallbackReason: string | null = null;
  private synthUtterance: SpeechSynthesisUtterance | null = null;
  private synthProgressRaf: number | null = null;
  private synthWatchdogTimer: number | null = null;
  private synthLeadInTimer: number | null = null;
  private calibratedLocalCharsPerSec: number | null = null;
  private activeSessionId = 0;
  private localTTSManager = getLocalTTSManager();
  private preCacheStarted = false;
  private quotaWarningShown = false;


  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount) as Uint8Array<ArrayBuffer>;

      this.voiceInput = this.ctx.createGain();
      this.highpass = this.ctx.createBiquadFilter();
      this.highpass.type = "highpass";
      this.lowShelf = this.ctx.createBiquadFilter();
      this.lowShelf.type = "lowshelf";
      this.midPeak = this.ctx.createBiquadFilter();
      this.midPeak.type = "peaking";
      this.highShelf = this.ctx.createBiquadFilter();
      this.highShelf.type = "highshelf";
      this.compressor = this.ctx.createDynamicsCompressor();
      this.dryGain = this.ctx.createGain();
      this.wetGain = this.ctx.createGain();
      this.wetLowpass = this.ctx.createBiquadFilter();
      this.wetLowpass.type = "lowpass";
      this.wetLowpass.frequency.value = 1750;
      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = createImpulseResponse(this.ctx, 2.1, 2.35);
      this.voiceOut = this.ctx.createGain();
      this.voiceOut.gain.value = 1.24;

      this.voiceInput.connect(this.highpass);
      this.highpass.connect(this.lowShelf);
      this.lowShelf.connect(this.midPeak);
      this.midPeak.connect(this.highShelf);
      this.highShelf.connect(this.compressor);

      this.compressor.connect(this.dryGain);
      this.dryGain.connect(this.voiceOut);

      this.compressor.connect(this.convolver);
      this.convolver.connect(this.wetLowpass);
      this.wetLowpass.connect(this.wetGain);
      this.wetGain.connect(this.voiceOut);

      this.voiceOut.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.musicFilter = this.ctx.createBiquadFilter();
      this.musicFilter.type = "lowpass";
      this.musicFilter.frequency.value = 760;

      this.musicMaster = this.ctx.createGain();
      this.musicMaster.gain.value = 0.0;

      this.musicFilter.connect(this.musicMaster);
      this.musicMaster.connect(this.analyser);

      this.applyPreset(this.currentPreset);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public applyPreset(preset: AcousticPreset, voiceId?: MaleVoiceId) {
    this.currentPreset = preset;
    if (voiceId) this.currentVoiceId = voiceId;
    if (
      !this.ctx ||
      !this.highpass ||
      !this.lowShelf ||
      !this.midPeak ||
      !this.highShelf ||
      !this.dryGain ||
      !this.wetGain ||
      !this.wetLowpass ||
      !this.voiceOut ||
      !this.compressor
    ) {
      return;
    }
    const p = getBroadcastDspParams(preset, this.currentVoiceId);
    const now = this.ctx.currentTime;
    this.highpass.frequency.setTargetAtTime(p.hpFreq, now, 0.05);
    this.lowShelf.frequency.setTargetAtTime(p.lowShelfFreq, now, 0.05);
    this.lowShelf.gain.setTargetAtTime(p.lowShelfGain, now, 0.05);
    this.midPeak.frequency.setTargetAtTime(p.midPeakFreq, now, 0.05);
    this.midPeak.Q.setTargetAtTime(p.midPeakQ, now, 0.05);
    this.midPeak.gain.setTargetAtTime(p.midPeakGain, now, 0.05);
    this.highShelf.frequency.setTargetAtTime(p.highShelfFreq, now, 0.05);
    this.highShelf.gain.setTargetAtTime(p.highShelfGain, now, 0.05);
    this.compressor.threshold.setTargetAtTime(p.compThreshold, now, 0.05);
    this.compressor.ratio.setTargetAtTime(p.compRatio, now, 0.05);
    this.compressor.knee.setTargetAtTime(p.compKnee, now, 0.05);
    this.compressor.attack.setTargetAtTime(p.compAttack, now, 0.05);
    this.compressor.release.setTargetAtTime(p.compRelease, now, 0.05);
    this.dryGain.gain.setTargetAtTime(p.dryGain, now, 0.05);
    this.wetGain.gain.setTargetAtTime(p.wetGain, now, 0.05);
    this.wetLowpass.frequency.setTargetAtTime(p.wetLowpassFreq, now, 0.05);
    this.voiceOut.gain.setTargetAtTime(p.voiceOutGain, now, 0.05);
  }

  public setMusicEnabled(enabled: boolean) {
    this.musicEnabled = enabled;
    this.updateMusicDucking();
    if (!enabled) this.stopMusicBed();
  }

  private updateMusicDucking() {
    if (!this.ctx || !this.musicMaster) return;
    const now = this.ctx.currentTime;
    const targetGain = !this.musicEnabled ? 0.0 : this.isSpeaking ? 0.018 : 0.075;
    this.musicMaster.gain.setTargetAtTime(targetGain, now, this.isSpeaking ? 0.2 : 0.6);
  }

  public startMusicBed() {
    if (!this.musicEnabled) return;
    this.ensureContext();
    if (this.chordTimer !== null) {
      this.updateMusicDucking();
      return;
    }

    const chords = [
      [146.83, 220.0, 277.18, 329.63],
      [123.47, 185.0, 220.0, 293.66],
      [98.0, 146.83, 196.0, 246.94],
      [110.0, 164.81, 220.0, 277.18],
    ];
    let step = 0;

    const triggerChord = () => {
      if (!this.ctx || !this.musicFilter || !this.musicEnabled) return;
      const now = this.ctx.currentTime;
      const chord = chords[step % chords.length];
      step++;

      const oldOscs = this.activeOscs;
      this.activeOscs = [];
      for (const osc of oldOscs) {
        try {
          osc.stop(now + 1.2);
        } catch {
          // ignore
        }
      }

      for (let i = 0; i < chord.length; i++) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = i === 0 ? "triangle" : "sine";
        osc.frequency.value = chord[i];
        osc.detune.value = (i - 1.5) * 4;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.exponentialRampToValueAtTime(i === 0 ? 0.28 : 0.14, now + 1.3);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 6.2);
        osc.connect(g);
        g.connect(this.musicFilter);
        osc.start(now);
        osc.stop(now + 6.6);
        this.activeOscs.push(osc);
      }
    };

    triggerChord();
    this.updateMusicDucking();
    this.chordTimer = window.setInterval(triggerChord, 5400);
  }

  public stopMusicBed() {
    if (this.chordTimer !== null) {
      window.clearInterval(this.chordTimer);
      this.chordTimer = null;
    }
    const now = this.ctx?.currentTime ?? 0;
    for (const osc of this.activeOscs) {
      try {
        osc.stop(now + 0.1);
      } catch {
        // ignore
      }
    }
    this.activeOscs = [];
    if (this.ctx && this.musicMaster) {
      this.musicMaster.gain.setTargetAtTime(0, now, 0.2);
    }
  }

  public setDurationMode(mode: "6m" | "3m") {
    this.currentDurationMode = mode;
    this.currentPlaybackRate = getPlaybackRateForMode(mode);
  }

  public unlockAudio() {
    this.ensureContext();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.getVoices();
      } catch {
        // ignore
      }
    }
  }

  public hasActiveBuffer(): boolean {
    return Boolean(this.currentBuffer && this.isSpeaking);
  }

  public hasActiveLocalSpeech(): boolean {
    return Boolean(this.synthUtterance && this.isSpeaking);
  }

  public seekToRatio(ratio: number) {
    const clamped = Math.max(0, Math.min(0.985, ratio));
    if (this.currentBuffer && this.isSpeaking) {
      const offset = clamped * this.currentBuffer.duration;
      this.startBufferAtOffset(
        this.activeSessionId,
        this.currentBuffer,
        offset,
        this.currentBufferCallbacks
      );
    }
  }

  public stopVoice(options?: { keepDucking?: boolean; skipSynthCancel?: boolean }) {
    this.activeSessionId++;
    if (!options?.keepDucking) {
      this.isSpeaking = false;
      this.updateMusicDucking();
    }

    if (this.audioProgressRaf !== null) {
      window.cancelAnimationFrame(this.audioProgressRaf);
      this.audioProgressRaf = null;
    }

    if (this.synthProgressRaf !== null) {
      window.cancelAnimationFrame(this.synthProgressRaf);
      this.synthProgressRaf = null;
    }

    if (this.synthWatchdogTimer !== null) {
      window.clearTimeout(this.synthWatchdogTimer);
      this.synthWatchdogTimer = null;
    }
    if (this.synthLeadInTimer !== null) {
      window.clearTimeout(this.synthLeadInTimer);
      this.synthLeadInTimer = null;
    }

    if (this.currentBufferSource) {
      try {
        this.currentBufferSource.onended = null;
        this.currentBufferSource.stop();
        this.currentBufferSource.disconnect();
      } catch {
        // ignore if already stopped
      }
      this.currentBufferSource = null;
    }
    this.currentBuffer = null;
    if ((!options?.skipSynthCancel || this.synthUtterance) && typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    this.synthUtterance = null;
  }

  public getEnergy(): number {
    if (!this.analyser || !this.freqData) {
      return this.isSpeaking ? 0.44 + Math.sin(performance.now() * 0.012) * 0.2 : 0.1;
    }
    this.analyser.getByteFrequencyData(this.freqData);
    let sum = 0;
    const len = Math.min(32, this.freqData.length);
    for (let i = 0; i < len; i++) {
      sum += this.freqData[i];
    }
    const avg = sum / (len * 255);
    if (this.synthUtterance && this.isSpeaking) {
      return Math.max(avg, 0.38 + Math.abs(Math.sin(performance.now() * 0.012)) * 0.32);
    }
    return avg;
  }

  public resetServerFallback() {
    this.uncachedCooldownUntil = 0;
    this.serverKeyUnavailable = false;
    this.missedCacheKeys.clear();
    this.lastFallbackReason = null;
  }

  private getConsistentLocalVoice(): SpeechSynthesisVoice | null {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;

    if (this.lockedLocalVoiceName) {
      const existing = voices.find((v) => v.name === this.lockedLocalVoiceName);
      if (existing) return existing;
    }

    // Strictly prioritize MALE authoritative Indonesian/Malay voices first (avoid known female names)
    const idVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("id"));
    const msVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("ms"));
    const isFemale = (name: string) => /gadis|female|woman|wanita|putri|sari|damayanti|linda|google bahasa indonesia/i.test(name);
    const isMale = (name: string) => /ardhi|andika|budi|dimas|rizky|reza|bagus|osman|pria|male|man|daniel|david|george/i.test(name);

    const preferredMale =
      idVoices.find((v) => isMale(v.name)) ||
      msVoices.find((v) => isMale(v.name)) ||
      idVoices.find((v) => !isFemale(v.name)) ||
      msVoices.find((v) => !isFemale(v.name));

    const fallback =
      preferredMale ||
      idVoices[0] ||
      voices.find((v) => v.name.toLowerCase().includes("indonesia")) ||
      msVoices[0] ||
      null;

    this.lockedLocalIsFemaleFallback = Boolean(!preferredMale && fallback && isFemale(fallback.name));
    if (fallback) {
      this.lockedLocalVoiceName = fallback.name;
    }
    return fallback;
  }

  private async waitForLocalVoices(timeoutMs = 700): Promise<SpeechSynthesisVoice | null> {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
    const immediate = this.getConsistentLocalVoice();
    if (immediate) return immediate;
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try {
          window.speechSynthesis.removeEventListener("voiceschanged", onChange);
        } catch {
          // ignore
        }
        resolve(this.getConsistentLocalVoice());
      };
      const onChange = () => {
        if (window.speechSynthesis.getVoices().length > 0) done();
      };
      const timer = window.setTimeout(done, timeoutMs);
      try {
        window.speechSynthesis.addEventListener("voiceschanged", onChange);
      } catch {
        // ignore
      }
    });
  }

  private async fetchAndDecodeTrimmedBuffer(
    sceneId: string,
    spokenText: string,
    voiceId: MaleVoiceId,
    options?: { allowRetry?: boolean; cacheOnly?: boolean; forceRetry?: boolean }
  ): Promise<AudioBuffer> {
    const cacheKey = `${sceneId}|${voiceId}|v8|${spokenText}`;
    const cached = this.decodedBufferCache.get(cacheKey);
    if (cached) return cached;

    const existingPromise = this.inFlightFetches.get(cacheKey);
    if (existingPromise) {
      const awaited = await existingPromise;
      if (awaited) return awaited;
      throw new Error(this.lastFallbackReason || "Audio scene belum tersedia di cache.");
    }

    const work = (async (): Promise<AudioBuffer | null> => {
      const ctx = this.ensureContext();
      const stylePrompt = MALE_VOICE_STYLE[voiceId];
      let arrayBuf: ArrayBuffer | null = null;

      const existingUrl = this.clientWavCache.get(cacheKey);
      if (existingUrl) {
        const r = await fetch(existingUrl);
        arrayBuf = await r.arrayBuffer();
      } else {
        if (this.serverKeyUnavailable && this.missedCacheKeys.has(cacheKey) && !options?.forceRetry) {
          throw new Error(this.lastFallbackReason || "NO_SERVER_KEY");
        }
        const cacheOnly =
          options?.cacheOnly === true ||
          this.serverKeyUnavailable ||
          (!options?.forceRetry && Date.now() < this.uncachedCooldownUntil);
        if (cacheOnly && this.missedCacheKeys.has(cacheKey) && !options?.forceRetry) {
          throw new Error(this.lastFallbackReason || "CACHE_MISS");
        }
        const maxAttempts = options?.allowRetry && !cacheOnly ? 2 : 1;
        let lastError = "Gagal mengambil suara pria server.";
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const resp = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: spokenText,
              voice: voiceId,
              style: stylePrompt,
              cacheOnly,
              forceRetry: options?.forceRetry === true,
            }),
          });
          if (resp.ok) {
            const data = (await resp.json()) as { audioBase64?: string; mimeType?: string };
            if (!data.audioBase64) throw new Error("Data audio server kosong.");
            const bin = atob(data.audioBase64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const blob = new Blob([bytes], { type: data.mimeType || "audio/wav" });
            this.clientWavCache.set(cacheKey, URL.createObjectURL(blob));
            this.missedCacheKeys.delete(cacheKey);
            arrayBuf = bytes.buffer;
            break;
          }
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string; code?: string; retryAfterSec?: number };
          lastError =
            errJson.error || `Layanan suara server (${resp.status}) tidak tersedia untuk bagian ini.`;
          const cooldownMs =
            typeof errJson.retryAfterSec === "number" && errJson.retryAfterSec > 0
              ? errJson.retryAfterSec * 1000
              : 120_000;
          if (resp.status === 503 || errJson.code === "NO_SERVER_KEY") {
            this.serverKeyUnavailable = true;
            this.missedCacheKeys.add(cacheKey);
            this.uncachedCooldownUntil = Date.now() + cooldownMs;
            this.lastFallbackReason = lastError;
            throw new Error(lastError);
          }
          if (resp.status === 429 || resp.status === 403) {
            // Cooldown ONLY affects uncached parts — ALL cached male clips continue playing!
            this.uncachedCooldownUntil = Date.now() + cooldownMs;
            this.lastFallbackReason = lastError;
            throw new Error(lastError);
          }
          if (resp.status === 404 || errJson.code === "CACHE_MISS") {
            this.missedCacheKeys.add(cacheKey);
            throw new Error("CACHE_MISS");
          }
          if (attempt < maxAttempts - 1) {
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        if (!arrayBuf) {
          this.lastFallbackReason = lastError;
          throw new Error(lastError);
        }
      }

      const cleanWav = stripTrailingWavMetadata(arrayBuf.slice(0));
      const rawBuffer = await ctx.decodeAudioData(cleanWav);
      const trimmed = trimAudioBufferSilence(ctx, rawBuffer);
      this.decodedBufferCache.set(cacheKey, trimmed);
      return trimmed;
    })();

    this.inFlightFetches.set(cacheKey, work);
    try {
      const result = await work;
      if (!result) throw new Error(this.lastFallbackReason || "Data audio server kosong.");
      return result;
    } finally {
      this.inFlightFetches.delete(cacheKey);
    }
  }

  public prefetchSceneNarration(sceneId: string, text: string, voiceId: MaleVoiceId) {
    if (!text.trim()) return;
    const spokenText = normalizeForSpeech(text);
    const cacheKey = `${sceneId}|${voiceId}|v8|${spokenText}`;
    if (
      this.decodedBufferCache.has(cacheKey) ||
      this.inFlightFetches.has(cacheKey) ||
      this.missedCacheKeys.has(cacheKey)
    ) {
      return;
    }
    // Always use cacheOnly during prefetch so prefetch never triggers rate-limits mid-playback
    void this.fetchAndDecodeTrimmedBuffer(sceneId, spokenText, voiceId, {
      allowRetry: false,
      cacheOnly: true,
    }).catch(() => {
      // Prefetch miss is harmless
    });
  }

  public getDecodedDuration(
    sceneId: string,
    text: string,
    voiceId: MaleVoiceId
  ): number | null {
    const spokenText = normalizeForSpeech(text);
    const cacheKey = `${sceneId}|${voiceId}|v8|${spokenText}`;
    const buf = this.decodedBufferCache.get(cacheKey);
    return buf ? buf.duration / this.currentPlaybackRate : null;
  }

  public resetServerCooldown() {
    this.serverKeyUnavailable = false;
    this.uncachedCooldownUntil = 0;
    this.lastFallbackReason = null;
  }

  public async checkServerCache(
    items: { id: string; text: string }[],
    voiceId: MaleVoiceId = "Charon"
  ): Promise<{ cachedIds: string[]; cachedCount: number; total: number; available: boolean }> {
    try {
      const resp = await fetch("/api/tts/check-cache", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voice: voiceId,
          style: MALE_VOICE_STYLE[voiceId],
          items: items.map((it) => ({ id: it.id, text: normalizeForSpeech(it.text) })),
        }),
      });
      if (!resp.ok) {
        return { cachedIds: [], cachedCount: 0, total: items.length, available: false };
      }
      const data = (await resp.json()) as {
        cachedIds?: string[];
        cachedCount?: number;
        total?: number;
        available?: boolean;
      };
      return {
        cachedIds: Array.isArray(data.cachedIds) ? data.cachedIds : [],
        cachedCount: typeof data.cachedCount === "number" ? data.cachedCount : 0,
        total: typeof data.total === "number" ? data.total : items.length,
        available: Boolean(data.available),
      };
    } catch {
      return { cachedIds: [], cachedCount: 0, total: items.length, available: false };
    }
  }

  public async synthesizeSceneToCache(
    sceneId: string,
    text: string,
    voiceId: MaleVoiceId = "Charon",
    options?: { forceRetry?: boolean }
  ): Promise<{ ok: boolean; durationSec?: number; code?: string; error?: string }> {
    const spokenText = normalizeForSpeech(text);
    if (!spokenText) return { ok: false, error: "Teks kosong" };
    if (options?.forceRetry) {
      this.serverKeyUnavailable = false;
      this.uncachedCooldownUntil = 0;
    }
    try {
      const buf = await this.fetchAndDecodeTrimmedBuffer(sceneId, spokenText, voiceId, {
        allowRetry: true,
        cacheOnly: false,
        forceRetry: options?.forceRetry === true,
      });
      return { ok: true, durationSec: buf.duration / this.currentPlaybackRate };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal sintesis suara.";
      const isAuthErr = msg.includes("403") || msg.includes("PERMISSION_DENIED") || msg.toLowerCase().includes("ditolak");
      const isKeyErr = msg.includes("GEMINI_API_KEY") || msg === "NO_SERVER_KEY";
      const isRate = msg.includes("429") || msg.toLowerCase().includes("kuota");
      return {
        ok: false,
        code: isAuthErr ? "PERMISSION_DENIED" : isKeyErr ? "NO_SERVER_KEY" : isRate ? "RATE_LIMIT_429" : "TTS_ERROR",
        error: msg,
      };
    }
  }

  public preloadAllCachedScenes(
    items: { id: string; text: string }[],
    voiceId: MaleVoiceId,
    onDurationReady?: (sceneId: string, durationSec: number) => void
  ) {
    let cursor = 0;
    const concurrency = 2; // Gentle concurrency keeps decoding fast without stalling late scenes (09–12)
    const runWorker = async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        if (!item.text.trim()) continue;
        const spokenText = normalizeForSpeech(item.text);
        const cacheKey = `${item.id}|${voiceId}|v8|${spokenText}`;
        const existing = this.decodedBufferCache.get(cacheKey);
        if (existing) {
          onDurationReady?.(item.id, existing.duration / this.currentPlaybackRate);
          continue;
        }
        if (this.inFlightFetches.has(cacheKey) || this.missedCacheKeys.has(cacheKey)) {
          continue;
        }
        try {
          const buf = await this.fetchAndDecodeTrimmedBuffer(item.id, spokenText, voiceId, {
            allowRetry: false,
            cacheOnly: true,
          });
          onDurationReady?.(item.id, buf.duration / this.currentPlaybackRate);
        } catch {
          // Cache miss is harmless
        }
      }
    };
    for (let w = 0; w < concurrency; w++) {
      void runWorker();
    }
  }


  async startLocalTTSPreCache(scenes: SceneData[]): Promise<void> {
    if (this.preCacheStarted) return;
    this.preCacheStarted = true;
    this.localTTSManager.preCacheAll(scenes).then(result => {
      console.log(`[AudioEngine] Local TTS pre-cache complete: ${result.cached} cached, ${result.failed} failed`);
    }).catch(err => {
      console.error("[AudioEngine] Local TTS pre-cache failed:", err);
    });
    this.setupQuotaWarningListener();
  }

  private setupQuotaWarningListener(): void {
    const checkQuota = async () => {
      try {
        const resp = await fetch("/api/tts/status");
        if (resp.ok) {
          const data = await resp.json();
          if (data.quotaWarning && !this.quotaWarningShown) {
            this.quotaWarningShown = true;
            window.dispatchEvent(new CustomEvent("tts-quota-warning", { detail: { estimatedRemaining: data.estimatedQuotaRemaining } }));
            console.warn(`[AudioEngine] TTS quota warning: ~${data.estimatedQuotaRemaining} requests remaining`);
          }
        }
      } catch { /* ignore */ }
    };
    setInterval(checkQuota, 30_000);
    checkQuota();
  }

  public async playSceneNarration(options: {
    sceneId: string;
    text: string;
    mode: VoiceSourceMode;
    preset: AcousticPreset;
    voiceId?: MaleVoiceId;
    initialRatio?: number;
    leadInSec?: number;
    seamlessHandoff?: boolean;
    onBackendResolved?: (backend: ActiveVoiceBackend, notice?: string) => void;
    onDurationReady?: (durationSec: number) => void;
    onProgress?: (ratio: number, durationSec?: number) => void;
    onEnded?: () => void;
    onUnavailable?: () => void;
  }): Promise<void> {
    const {
      sceneId,
      text,
      mode,
      preset,
      voiceId = "Charon",
      initialRatio = 0,
      leadInSec = 0,
      seamlessHandoff = false,
      onBackendResolved,
      onDurationReady,
      onProgress,
      onEnded,
      onUnavailable,
    } = options;
    this.stopVoice({
      keepDucking: seamlessHandoff,
      skipSynthCancel: seamlessHandoff,
    });
    const sessionId = this.activeSessionId;
    this.applyPreset(preset, voiceId);

    if (mode === "mute" || !text.trim()) {
      this.isSpeaking = false;
      this.updateMusicDucking();
      onBackendResolved?.("muted");
      onUnavailable?.();
      return;
    }

    this.ensureContext();
    if (this.musicEnabled) this.startMusicBed();

    const spokenText = normalizeForSpeech(text);
    const cacheKey = `${sceneId}|${voiceId}|v8|${spokenText}`;
    const clampedRatio = Math.max(0, Math.min(0.99, initialRatio));
    const safeLeadInSec = clampedRatio > 0 ? 0 : Math.max(0, leadInSec);

    if (mode === "auto") {
      // Instant 0ms-overhead path if already decoded in memory!
      const memBuf = this.decodedBufferCache.get(cacheKey);
      if (memBuf) {
        onDurationReady?.(memBuf.duration / this.currentPlaybackRate);
        onBackendResolved?.("server");
        this.startBufferAtOffset(
          sessionId,
          memBuf,
          clampedRatio * memBuf.duration,
          { onProgress, onEnded },
          safeLeadInSec
        );
        return;
      }

      const skipNetwork =
        (this.serverKeyUnavailable || Date.now() < this.uncachedCooldownUntil) &&
        this.missedCacheKeys.has(cacheKey);

      if (!skipNetwork) {
        try {
          const buffer = await this.fetchAndDecodeTrimmedBuffer(sceneId, spokenText, voiceId, {
            allowRetry: false,
          });
          if (sessionId !== this.activeSessionId) return;
          onDurationReady?.(buffer.duration / this.currentPlaybackRate);
          onBackendResolved?.("server");
          this.startBufferAtOffset(
            sessionId,
            buffer,
            clampedRatio * buffer.duration,
            { onProgress, onEnded },
            safeLeadInSec
          );
          return;
        } catch (err) {
          if (sessionId !== this.activeSessionId) return;
          const msg = err instanceof Error ? err.message : "";
          if (msg === "SESSION_CANCELLED") return;
        }
      }

      // Use already-loaded local voice synchronously (0ms inter-scene gap!) or wait briefly on first load
      const localVoice = this.getConsistentLocalVoice() ?? (await this.waitForLocalVoices(700));
      if (sessionId !== this.activeSessionId) return;

      if (!localVoice) {
        onBackendResolved?.(
          "local",
          `Suara server untuk ${voiceId === "Charon" ? "Pria Bariton Teater" : "Pria Gema Teater"} belum tersedia dan browser belum memiliki suara Bahasa Indonesia. Tampilan & musik latar tetap berjalan sinkron.`
        );
        onUnavailable?.();
        return;
      }

      const notice =
        this.lastFallbackReason ||
        (this.lockedLocalIsFemaleFallback
          ? "Suara server belum tersedia. Menggunakan suara lokal perangkat (nada diturunkan) agar narasi & subtitle tetap sinkron."
          : "Menggunakan suara lokal perangkat agar narasi & subtitle tetap sinkron.");
      onBackendResolved?.("local", notice);
      this.playLocalSpeech(sessionId, spokenText, preset, voiceId, {
        initialRatio: clampedRatio,
        leadInSec: safeLeadInSec,
        onDurationReady,
        onProgress,
        onEnded,
        onUnavailable,
      });
      return;
    }

    if (!this.getConsistentLocalVoice()) {
      await this.waitForLocalVoices(700);
      if (sessionId !== this.activeSessionId) return;
    }
    const fallbackNotice =
      this.lastFallbackReason ??
      (this.lockedLocalIsFemaleFallback
        ? "Menggunakan suara lokal perangkat dengan nada bariton diturunkan agar narasi tetap sinkron."
        : undefined);
    onBackendResolved?.("local", fallbackNotice);
    this.playLocalSpeech(sessionId, spokenText, preset, voiceId, {
      initialRatio: clampedRatio,
      leadInSec: safeLeadInSec,
      onDurationReady,
      onProgress,
      onEnded,
      onUnavailable,
    });
  }

  public async getOrFetchVoiceBytes(
    sceneId: string,
    text: string,
    voiceId: MaleVoiceId,
    options?: { cacheOnly?: boolean }
  ): Promise<{ bytes: ArrayBuffer | null; rateLimited?: boolean }> {
    const spokenText = normalizeForSpeech(text);
    const cacheKey = `${sceneId}|${voiceId}|v8|${spokenText}`;
    const existingUrl = this.clientWavCache.get(cacheKey);
    if (existingUrl) {
      const resp = await fetch(existingUrl);
      return { bytes: await resp.arrayBuffer() };
    }
    if ((this.serverKeyUnavailable || Date.now() < this.uncachedCooldownUntil) && this.missedCacheKeys.has(cacheKey)) {
      return { bytes: null, rateLimited: true };
    }
    const resp = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: spokenText,
        voice: voiceId,
        style: MALE_VOICE_STYLE[voiceId],
        cacheOnly: options?.cacheOnly === true || this.serverKeyUnavailable || Date.now() < this.uncachedCooldownUntil,
      }),
    });
    if (resp.status === 503) {
      this.serverKeyUnavailable = true;
      this.missedCacheKeys.add(cacheKey);
      this.uncachedCooldownUntil = Date.now() + 120_000;
      return { bytes: null, rateLimited: true };
    }
    if (resp.status === 429 || resp.status === 403) {
      const errJson = (await resp.json().catch(() => ({}))) as { retryAfterSec?: number };
      const cooldownMs =
        typeof errJson.retryAfterSec === "number" && errJson.retryAfterSec > 0
          ? errJson.retryAfterSec * 1000
          : 120_000;
      this.uncachedCooldownUntil = Date.now() + cooldownMs;
      return { bytes: null, rateLimited: true };
    }
    if (resp.status === 404) {
      this.missedCacheKeys.add(cacheKey);
      return { bytes: null };
    }
    if (!resp.ok) return { bytes: null };
    const data = (await resp.json()) as { audioBase64?: string; mimeType?: string };
    if (!data.audioBase64) return { bytes: null };
    const bin = atob(data.audioBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: data.mimeType || "audio/wav" });
    this.clientWavCache.set(cacheKey, URL.createObjectURL(blob));
    this.missedCacheKeys.delete(cacheKey);
    return { bytes: bytes.buffer };
  }

  private startBufferAtOffset(
    sessionId: number,
    buffer: AudioBuffer,
    offsetSec: number,
    callbacks: {
      onProgress?: (ratio: number, durationSec?: number) => void;
      onEnded?: () => void;
    },
    leadInSec = 0
  ) {
    const ctx = this.ensureContext();
    if (this.currentBufferSource) {
      try {
        this.currentBufferSource.onended = null;
        this.currentBufferSource.stop();
        this.currentBufferSource.disconnect();
      } catch {
        // ignore
      }
      this.currentBufferSource = null;
    }
    if (this.audioProgressRaf !== null) {
      window.cancelAnimationFrame(this.audioProgressRaf);
      this.audioProgressRaf = null;
    }

    const clampedOffset = Math.max(0, Math.min(Math.max(0, buffer.duration - 0.02), offsetSec));
    const safeLeadIn = Math.max(0, leadInSec);
    const startAt = ctx.currentTime + safeLeadIn;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.currentPlaybackRate;
    if (this.voiceInput) {
      source.connect(this.voiceInput);
    } else {
      source.connect(ctx.destination);
    }

    this.currentBufferSource = source;
    this.currentBuffer = buffer;
    this.currentBufferCallbacks = callbacks;
    this.currentBufferStartCtxTime = startAt;
    this.currentBufferStartOffset = clampedOffset;

    const effectiveTotalDur = buffer.duration / this.currentPlaybackRate;

    source.onended = () => {
      if (sessionId !== this.activeSessionId || source !== this.currentBufferSource) return;
      if (this.audioProgressRaf !== null) {
        window.cancelAnimationFrame(this.audioProgressRaf);
        this.audioProgressRaf = null;
      }
      this.currentBufferSource = null;
      this.currentBuffer = null;
      // Keep ducking steady across automatic inter-scene breath transitions
      callbacks.onProgress?.(1, effectiveTotalDur);
      callbacks.onEnded?.();
    };

    this.isSpeaking = true;
    this.updateMusicDucking();
    // Hardware-timed start so inter-scene breath matches natural sentence pauses exactly
    source.start(startAt, clampedOffset);

    const step = () => {
      if (sessionId !== this.activeSessionId || source !== this.currentBufferSource) return;
      const elapsedSinceStart = Math.max(0, ctx.currentTime - this.currentBufferStartCtxTime);
      const elapsedBufSec =
        this.currentBufferStartOffset + elapsedSinceStart * this.currentPlaybackRate;
      const ratio = Math.min(0.999, Math.max(0, elapsedBufSec / buffer.duration));
      callbacks.onProgress?.(ratio, effectiveTotalDur);
      this.audioProgressRaf = window.requestAnimationFrame(step);
    };
    this.audioProgressRaf = window.requestAnimationFrame(step);
  }

  private playLocalSpeech(
    sessionId: number,
    text: string,
    _preset: AcousticPreset,
    voiceId: MaleVoiceId,
    callbacks: {
      initialRatio?: number;
      leadInSec?: number;
      onDurationReady?: (durationSec: number) => void;
      onProgress?: (ratio: number, durationSec?: number) => void;
      onEnded?: () => void;
      onUnavailable?: () => void;
    }
  ) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      this.isSpeaking = false;
      this.updateMusicDucking();
      callbacks.onUnavailable?.();
      return;
    }

    // Slice starting at the exact spoken-weight position (handles long numbers & Rp currency accurately!)
    const fullMap = buildSpokenWeightMap(text);
    const initRatio = Math.max(0, Math.min(0.95, callbacks.initialRatio ?? 0));
    let sliceStartChar = 0;
    if (initRatio > 0.02 && text.length > 16) {
      const targetWeight = initRatio * fullMap.total;
      let idx = 0;
      while (idx < text.length && fullMap.cumulative[idx] < targetWeight) {
        idx++;
      }
      // Snap cleanly to the start of the word at/before idx so we never cut a word in half
      while (idx > 0 && text[idx - 1] !== " ") {
        idx--;
      }
      while (idx < text.length && text[idx] === " ") {
        idx++;
      }
      if (idx < text.length - 6) {
        sliceStartChar = idx;
      }
    }
    const spokenSlice = text.slice(sliceStartChar).trim() || text;
    const actualStartRatio = Math.max(0, Math.min(0.96, fullMap.cumulative[sliceStartChar] / fullMap.total));
    const sliceMap = buildSpokenWeightMap(spokenSlice);
    const voice = this.getConsistentLocalVoice();

    // Natural, crystal-clear pitch (avoid heavy pitch-shifting that makes SpeechSynthesis sound robotic/muffled)
    const isCharon = voiceId === "Charon";
    const baseRate = getPlaybackRateForMode(this.currentDurationMode);
    const rate = isCharon ? Math.min(1.04, baseRate) : Math.max(0.96, Math.min(1.0, baseRate - 0.03));
    const pitch = isCharon
      ? this.lockedLocalIsFemaleFallback ? 0.96 : 0.95
      : this.lockedLocalIsFemaleFallback ? 0.92 : 0.9;

    // Split into individual sentences so Chrome's ~15s SpeechSynthesis cutoff never truncates long slides
    // and periods receive a real, calm, natural breathing pause.
    const rawSentences = spokenSlice
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const sentences = rawSentences.length > 0 ? rawSentences : [spokenSlice];
    const sentenceWeights = sentences.map((s) => Math.max(1, buildSpokenWeightMap(s).total));
    const totalSentenceWeight = sentenceWeights.reduce((a, b) => a + b, 0);
    const sentenceStarts: number[] = [];
    let accWeight = 0;
    for (const w of sentenceWeights) {
      sentenceStarts.push(accWeight);
      accWeight += w;
    }

    // Account for natural 180ms pause between sentences in duration estimate
    const pauseSecPerBreak = 0.18;
    const totalPauseSec = Math.max(0, sentences.length - 1) * pauseSecPerBreak;
    const baseCharsPerSec = (this.calibratedLocalCharsPerSec ?? 14.0) * rate;
    const fullEstDurationSec = Math.max(4, fullMap.total / baseCharsPerSec + totalPauseSec);
    callbacks.onDurationReady?.(fullEstDurationSec);
    callbacks.onProgress?.(actualStartRatio, fullEstDurationSec);
    const estDurationSec = Math.max(1.5, sliceMap.total / baseCharsPerSec + totalPauseSec);
    const safeLeadInMs = Math.max(0, Math.round((callbacks.leadInSec ?? 0) * 1000));
    let startedAt = performance.now();
    let maxBoundaryRatio = actualStartRatio;
    let lastBoundaryTime = 0;
    let observedCharsPerSec = baseCharsPerSec;
    let smoothRatio = actualStartRatio;
    let finished = false;
    let currentSentenceIdx = 0;

    const cleanup = () => {
      if (this.synthProgressRaf !== null) {
        window.cancelAnimationFrame(this.synthProgressRaf);
        this.synthProgressRaf = null;
      }
      if (this.synthWatchdogTimer !== null) {
        window.clearTimeout(this.synthWatchdogTimer);
        this.synthWatchdogTimer = null;
      }
      if (this.synthLeadInTimer !== null) {
        window.clearTimeout(this.synthLeadInTimer);
        this.synthLeadInTimer = null;
      }
    };

    const finishScene = () => {
      if (finished || sessionId !== this.activeSessionId) return;
      finished = true;
      cleanup();
      this.synthUtterance = null;
      callbacks.onProgress?.(1, fullEstDurationSec);
      callbacks.onEnded?.();
    };

    const speakNextSentence = () => {
      if (finished || sessionId !== this.activeSessionId) return;
      if (currentSentenceIdx >= sentences.length) {
        const realElapsedSec = (performance.now() - startedAt) / 1000;
        const netSpeechSec = Math.max(0.5, realElapsedSec - totalPauseSec);
        if (netSpeechSec > 2.5 && sliceMap.total > 35) {
          const trueNormSpeed = Math.max(8.5, Math.min(19.0, (sliceMap.total / netSpeechSec) / Math.max(0.85, rate)));
          this.calibratedLocalCharsPerSec = this.calibratedLocalCharsPerSec
            ? this.calibratedLocalCharsPerSec * 0.55 + trueNormSpeed * 0.45
            : trueNormSpeed;
        }
        finishScene();
        return;
      }

      const idx = currentSentenceIdx;
      const sentenceText = sentences[idx];
      const sentMap = buildSpokenWeightMap(sentenceText);
      const sentBaseWeight = sentenceStarts[idx];
      const utterance = new SpeechSynthesisUtterance(sentenceText);
      if (voice) utterance.voice = voice;
      utterance.lang = "id-ID";
      utterance.rate = rate;
      utterance.pitch = pitch;
      utterance.volume = 1.0;

      // Keep watchdog generous per sentence so slow Indonesian voices never get cut off
      const sentEstSec = Math.max(1.2, sentMap.total / observedCharsPerSec);
      if (this.synthWatchdogTimer !== null) window.clearTimeout(this.synthWatchdogTimer);
      this.synthWatchdogTimer = window.setTimeout(() => {
        if (!finished && sessionId === this.activeSessionId && currentSentenceIdx === idx) {
          currentSentenceIdx++;
          try {
            window.speechSynthesis.cancel();
          } catch {
            // ignore
          }
          speakNextSentence();
        }
      }, Math.round(Math.max(sentEstSec * 2.1, sentEstSec + 6) * 1000));

      utterance.onboundary = (ev) => {
        if (finished || sessionId !== this.activeSessionId || currentSentenceIdx !== idx) return;
        if (ev.charIndex >= 0) {
          const clampedIdx = Math.min(sentMap.cumulative.length - 1, ev.charIndex);
          const sentWeightSoFar = sentMap.cumulative[clampedIdx];
          const globalWeightSoFar = sentBaseWeight + sentWeightSoFar;
          const elapsedSec = (performance.now() - startedAt) / 1000;
          if (elapsedSec > 0.6 && globalWeightSoFar > 8) {
            const measured = Math.max(9.0, Math.min(19.0, globalWeightSoFar / elapsedSec));
            observedCharsPerSec = observedCharsPerSec * 0.65 + measured * 0.35;
          }
          const sliceWeighted = globalWeightSoFar / Math.max(1, totalSentenceWeight);
          const mappedRatio = actualStartRatio + (1 - actualStartRatio) * sliceWeighted;
          maxBoundaryRatio = Math.max(maxBoundaryRatio, Math.min(0.99, mappedRatio));
          lastBoundaryTime = performance.now();
        }
      };

      utterance.onend = () => {
        if (finished || sessionId !== this.activeSessionId || currentSentenceIdx !== idx) return;
        if (this.synthWatchdogTimer !== null) {
          window.clearTimeout(this.synthWatchdogTimer);
          this.synthWatchdogTimer = null;
        }
        const doneRatio =
          actualStartRatio +
          (1 - actualStartRatio) * ((sentBaseWeight + sentMap.total) / Math.max(1, totalSentenceWeight));
        maxBoundaryRatio = Math.max(maxBoundaryRatio, Math.min(0.99, doneRatio));
        lastBoundaryTime = performance.now();
        currentSentenceIdx++;
        if (currentSentenceIdx >= sentences.length) {
          speakNextSentence();
        } else {
          this.synthLeadInTimer = window.setTimeout(
            speakNextSentence,
            Math.round(pauseSecPerBreak * 1000)
          );
        }
      };

      utterance.onerror = (ev) => {
        if (finished || sessionId !== this.activeSessionId) return;
        if (ev.error === "canceled" || ev.error === "interrupted") return;
        if (this.synthWatchdogTimer !== null) {
          window.clearTimeout(this.synthWatchdogTimer);
          this.synthWatchdogTimer = null;
        }
        // Only abort if the very first sentence cannot speak at all
        if (idx === 0 && sentences.length === 1) {
          finished = true;
          cleanup();
          this.synthUtterance = null;
          this.isSpeaking = false;
          this.updateMusicDucking();
          callbacks.onUnavailable?.();
        } else {
          currentSentenceIdx++;
          speakNextSentence();
        }
      };

      this.synthUtterance = utterance;
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        window.speechSynthesis.speak(utterance);
      } catch {
        currentSentenceIdx++;
        speakNextSentence();
      }
    };

    const beginSpeaking = () => {
      if (finished || sessionId !== this.activeSessionId) return;
      startedAt = performance.now();

      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
      } catch {
        // ignore
      }

      // 60fps smooth adaptive progress synced to real sentence/word boundaries + spoken-weight curve
      const rafStep = () => {
        if (finished || sessionId !== this.activeSessionId) {
          cleanup();
          return;
        }
        const elapsedSec = Math.max(0, (performance.now() - startedAt) / 1000);
        const adaptiveEstSec = Math.max(1.5, estDurationSec);
        const sliceRatio = Math.min(0.99, elapsedSec / adaptiveEstSec);
        const timeRatio = actualStartRatio + (1 - actualStartRatio) * sliceRatio;
        const hasFreshBoundary = lastBoundaryTime > 0 && performance.now() - lastBoundaryTime < 2200;
        const targetRatio = hasFreshBoundary
          ? Math.max(smoothRatio, maxBoundaryRatio * 0.78 + timeRatio * 0.22)
          : Math.max(smoothRatio, timeRatio);
        smoothRatio = smoothRatio + (targetRatio - smoothRatio) * 0.22;
        callbacks.onProgress?.(Math.min(0.99, Math.max(0, smoothRatio)), fullEstDurationSec);
        this.synthProgressRaf = window.requestAnimationFrame(rafStep);
      };
      this.synthProgressRaf = window.requestAnimationFrame(rafStep);

      speakNextSentence();
    };

    this.isSpeaking = true;
    this.updateMusicDucking();
    if (safeLeadInMs > 0) {
      this.synthLeadInTimer = window.setTimeout(beginSpeaking, safeLeadInMs);
    } else {
      beginSpeaking();
    }
  }
}

export const audioEngine = new KaleidoskopAudioEngine();

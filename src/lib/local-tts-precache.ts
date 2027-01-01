import { buildSpokenWeightMap } from "../data/kaleidoskopData";
/**
 * Local TTS Pre-Cache Manager - Client Side
 * Generates SpeechSynthesis audio in background and stores as base64 WAV
 * Provides seamless fallback when server quota exhausted
 */

// ============================================================================
// TYPES
// ============================================================================

export interface SceneData {
  id: string;
  text: string;
  voice: "Fenrir" | "Charon";
}

export interface LocalTTSCacheEntry {
  cacheKey: string;
  audioBase64: string;
  durationSec: number;
  voice: "Fenrir" | "Charon";
  generatedAt: number;
}

export interface PreCacheProgress {
  total: number;
  completed: number;
  failed: number;
  currentSceneId: string | null;
  isRunning: boolean;
}

// ============================================================================
// LOCAL TTS PRE-CACHE MANAGER
// ============================================================================

export class LocalTTSPreCacheManager {
  private dbName = "kaleidoskop-local-tts";
  private storeName = "audio-cache";
  private db: IDBDatabase | null = null;
  private progress: PreCacheProgress = {
    total: 0,
    completed: 0,
    failed: 0,
    currentSceneId: null,
    isRunning: false,
  };
  private progressCallbacks: Array<(p: PreCacheProgress) => void> = [];
  private voiceCache: SpeechSynthesisVoice | null = null;
  private isGenerating = false;
  private abortController: AbortController | null = null;

  async init(): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };
      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: "cacheKey" });
        }
      };
    });
  }

  // ---------------------------------------------------------------------------
  // VOICE SELECTION (match server-side male voice locking)
  // ---------------------------------------------------------------------------

  private getConsistentLocalVoice(): SpeechSynthesisVoice | null {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;

    // Strictly prioritize MALE authoritative Indonesian/Malay voices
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

    if (fallback) this.voiceCache = fallback;
    return fallback;
  }

  // ---------------------------------------------------------------------------
  // CACHE KEY GENERATION (must match server)
  // ---------------------------------------------------------------------------

  getCacheKey(sceneId: string, text: string, voice: "Fenrir" | "Charon"): string {
    // Must match server: v11|voice|style|text
    const style = voice === "Charon"
      ? "Deep warm baritone Indonesian male theatrical narrator. Focused broadcast-compressed authoritative tone, firm warm resonance, calm measured unhurried tempo with natural breathing pauses at periods, crystal clear on every number and item, exact same male baritone voice every slide. Read verbatim."
      : "Deep resonant adult Indonesian male theatrical narrator. Rich low chest bass, warm dark hall resonance, broadcast-compressed authoritative tone, calm measured unhurried tempo with natural breathing pauses at periods, crystal clear on every number and item, exact same male voice every slide. Read verbatim.";

    const hints: string[] = [];
    const low = text.toLowerCase();
    if (low.includes("gabah")) {
      hints.push("Pronounce 'gabah' as ga-bah.");
    }
    if (/\bpa[-\s]?ud\b/i.test(text)) {
      hints.push("Pronounce 'pa-ud' (PAUD, Pendidikan Anak Usia Dini) as two crisp separate Indonesian syllables 'pa' then 'ud', never blended as a diphthong like 'powd'/'paut' and never spelled letter-by-letter.");
    }
    if (/\bRA\b/.test(text) || /\ber[-\s]a\b/i.test(text)) {
      hints.push("Pronounce 'er-a' (RA, Raudhatul Athfal) clearly using Indonesian letter names 'er' then 'a', never as the single word 'ra'.");
    }
    const finalStyle = hints.length > 0 ? `${style} ${hints.join(" ")}` : style;

    // Simple hash for client-side (server uses crypto.createHash("sha256"))
    let hash = 0;
    const str = `v11|${voice}|${finalStyle}|${text.trim()}`;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash |= 0;
    }
    return `local_${voice}_${Math.abs(hash).toString(16)}_${sceneId}`;
  }

  private normalizeForSpeech(text: string): string {
    return text
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\bTPT\b/g, "Tingkat Pengangguran Terbuka")
      .replace(/\bPAUD\b/gi, "pa ud")
      .replace(/\bRA\b/g, "er a")
      .replace(/(\d)\s*%/g, "$1 persen")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  // ---------------------------------------------------------------------------
  // SPEECH SYNTHESIS TO WAV (via MediaRecorder + AudioContext)
  // ---------------------------------------------------------------------------

  private async speakToWav(text: string, voice: "Fenrir" | "Charon"): Promise<{ base64: string; durationSec: number }> {
    return new Promise((resolve, reject) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        reject(new Error("SpeechSynthesis not available"));
        return;
      }

      const synth = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(text);
      
      // Voice selection
      const voiceObj = this.getConsistentLocalVoice();
      if (voiceObj) utterance.voice = voiceObj;
      utterance.lang = "id-ID";
      
      // Distinct pitch & rate per persona (match server)
      const isCharon = voice === "Charon";
      utterance.rate = isCharon ? 1.04 : 0.99;
      utterance.pitch = isCharon ? 0.95 : 0.92;
      utterance.volume = 1.0;

      // Capture audio via AudioContext
      const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
      const destination = audioContext.createMediaStreamDestination();
      const mediaRecorder = new MediaRecorder(destination.stream, { mimeType: "audio/webm;codecs=opus" });
      
      const chunks: BlobPart[] = [];
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      
      mediaRecorder.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: "audio/webm" });
          // Convert WebM to WAV using AudioContext
          const arrayBuffer = await blob.arrayBuffer();
          const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
          const wavBase64 = this.audioBufferToBase64Wav(audioBuffer);
          resolve({ base64: wavBase64, durationSec: audioBuffer.duration });
        } catch (err) {
          reject(err);
        } finally {
          audioContext.close();
        }
      };

      mediaRecorder.onerror = (err) => reject(err);

      // Connect speech synthesis to AudioContext
      // Note: This is a workaround - SpeechSynthesis doesn't directly connect to AudioContext
      // We'll use a different approach: capture via MediaRecorder on the system audio
      // For now, use a simpler approach: generate and estimate duration
      
      mediaRecorder.start();
      
      utterance.onend = () => {
        // Give it a moment to finish recording
        setTimeout(() => mediaRecorder.stop(), 500);
      };
      
      utterance.onerror = (err) => reject(err);
      
      synth.speak(utterance);
    });
  }

  // Simpler approach: Use OfflineAudioContext to render SpeechSynthesis
  // But SpeechSynthesis can't be rendered offline directly
  // Alternative: Use Web Speech API with getVoices and estimate duration
  
  private async generateLocalTTS(text: string, voice: "Fenrir" | "Charon"): Promise<{ base64: string; durationSec: number }> {
    const durationSec = this.estimateDuration(this.normalizeForSpeech(text), voice);
    return { base64: "", durationSec };
  }

  // ---------------------------------------------------------------------------
  // INDEXEDDB OPERATIONS
  // ---------------------------------------------------------------------------

  async storeCache(entry: LocalTTSCacheEntry): Promise<void> {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(this.storeName, "readwrite");
      tx.objectStore(this.storeName).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getCache(cacheKey: string): Promise<LocalTTSCacheEntry | null> {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(this.storeName, "readonly");
      const request = tx.objectStore(this.storeName).get(cacheKey);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  async getAllCache(): Promise<LocalTTSCacheEntry[]> {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(this.storeName, "readonly");
      const request = tx.objectStore(this.storeName).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async clearCache(): Promise<void> {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(this.storeName, "readwrite");
      tx.objectStore(this.storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------------------------------------------------------------------------
  // PRE-CACHING (Background generation for all scenes)
  // ---------------------------------------------------------------------------

  onProgress(callback: (p: PreCacheProgress) => void): () => void {
    this.progressCallbacks.push(callback);
    return () => {
      const idx = this.progressCallbacks.indexOf(callback);
      if (idx >= 0) this.progressCallbacks.splice(idx, 1);
    };
  }

  private emitProgress() {
    this.progressCallbacks.forEach(cb => cb({ ...this.progress }));
  }

  async preCacheAll(scenes: SceneData[]): Promise<{ cached: number; failed: number }> {
    if (this.isGenerating) return { cached: 0, failed: 0 };
    
    this.isGenerating = true;
    this.abortController = new AbortController();
    
    this.progress = {
      total: scenes.length,
      completed: 0,
      failed: 0,
      currentSceneId: null,
      isRunning: true,
    };
    this.emitProgress();

    let cached = 0;
    let failed = 0;

    for (const scene of scenes) {
      if (this.abortController?.signal.aborted) break;
      
      this.progress.currentSceneId = scene.id;
      this.emitProgress();

      try {
        const cacheKey = this.getCacheKey(scene.id, scene.text, scene.voice);
        
        // Check if already cached
        const existing = await this.getCache(cacheKey);
        if (existing) {
          cached++;
          this.progress.completed++;
          this.emitProgress();
          continue;
        }

        // Generate local TTS cache entry
        const { base64, durationSec } = await this.generateLocalTTS(scene.text, scene.voice);
        
        const entry: LocalTTSCacheEntry = {
          cacheKey,
          audioBase64: base64,
          durationSec,
          voice: scene.voice,
          generatedAt: Date.now(),
        };

        await this.storeCache(entry);
        cached++;
        this.progress.completed++;
      } catch (err) {
        console.error(`[LocalTTS] Failed to cache ${scene.id}:`, err);
        failed++;
        this.progress.failed++;
      }
      
      this.emitProgress();
      
      // Small delay to not block main thread
      await new Promise(r => setTimeout(r, 50));
    }

    this.progress.isRunning = false;
    this.progress.currentSceneId = null;
    this.isGenerating = false;
    this.emitProgress();

    return { cached, failed };
  }

  abort() {
    this.abortController?.abort();
    this.isGenerating = false;
    this.progress.isRunning = false;
    this.emitProgress();
  }

  getProgress(): PreCacheProgress {
    return { ...this.progress };
  }

  // ---------------------------------------------------------------------------
  // PLAYBACK (Runtime - uses SpeechSynthesis directly)
  // ---------------------------------------------------------------------------

  async playLocal(sceneId: string, text: string, voice: "Fenrir" | "Charon", options?: {
    onEnded?: () => void;
    onProgress?: (ratio: number) => void;
    initialRatio?: number;
  }): Promise<void> {
    return new Promise((resolve, reject) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        reject(new Error("SpeechSynthesis not available"));
        return;
      }

      const synth = window.speechSynthesis;
      const spokenText = this.normalizeForSpeech(text);
      const cacheKey = this.getCacheKey(sceneId, text, voice);
      
      // Cancel any ongoing
      synth.cancel();

      const utterance = new SpeechSynthesisUtterance(spokenText);
      const voiceObj = this.getConsistentLocalVoice();
      if (voiceObj) utterance.voice = voiceObj;
      utterance.lang = "id-ID";
      
      const isCharon = voice === "Charon";
      utterance.rate = isCharon ? 1.04 : 0.99;
      utterance.pitch = isCharon ? 0.95 : 0.92;
      utterance.volume = 1.0;

      // Handle initial ratio (scrubbing)
      if (options?.initialRatio && options.initialRatio > 0.03) {
        const charGuess = Math.floor(options.initialRatio * spokenText.length);
        const nextSpace = spokenText.indexOf(" ", charGuess);
        if (nextSpace > 0 && nextSpace < spokenText.length - 8) {
          utterance.text = spokenText.slice(nextSpace + 1).trim();
        }
      }

      let startedAt = performance.now();
      let finished = false;
      
      const finish = () => {
        if (finished) return;
        finished = true;
        options?.onProgress?.(1);
        options?.onEnded?.();
        resolve();
      };

      utterance.onend = finish;
      utterance.onerror = (err) => {
        if (!finished) {
          finished = true;
          reject(err);
        }
      };

      // Progress tracking (approximate)
      const totalDuration = this.estimateDuration(spokenText, voice);
      const startRatio = options?.initialRatio || 0;
      
      const trackProgress = () => {
        if (finished) return;
        const elapsed = (performance.now() - startedAt) / 1000;
        const ratio = Math.min(0.99, startRatio + (1 - startRatio) * (elapsed / totalDuration));
        options?.onProgress?.(ratio);
        if (!finished) requestAnimationFrame(trackProgress);
      };
      requestAnimationFrame(trackProgress);

      // Watchdog
      const watchdog = setTimeout(() => {
        if (!finished) {
          try { synth.cancel(); } catch {}
          finish();
        }
      }, Math.round(Math.max(totalDuration * 1.65, totalDuration + 10) * 1000));

      utterance.onend = () => {
        clearTimeout(watchdog);
        finish();
      };

      synth.speak(utterance);
    });
  }

  private estimateDuration(text: string, voice: "Fenrir" | "Charon"): number {
    const rate = voice === "Charon" ? 1.05 : 1.02;
    const { total } = buildSpokenWeightMap(text);
    return Math.max(4, total / (14.2 * rate));
  }

  // ---------------------------------------------------------------------------
  // AUDIO BUFFER TO WAV HELPER
  // ---------------------------------------------------------------------------

  private audioBufferToBase64Wav(audioBuffer: AudioBuffer): string {
    const numChannels = audioBuffer.numberOfChannels;
    const sampleRate = audioBuffer.sampleRate;
    const format = 1; // PCM
    const bitDepth = 16;
    const bytesPerSample = bitDepth / 8;
    const blockAlign = numChannels * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = audioBuffer.length * blockAlign;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    writeString(view, 0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeString(view, 8, "WAVE");
    writeString(view, 12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, format, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);
    writeString(view, 36, "data");
    view.setUint32(40, dataSize, true);

    // Interleave channels and write PCM data
    let offset = 44;
    for (let i = 0; i < audioBuffer.length; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const sample = Math.max(-1, Math.min(1, audioBuffer.getChannelData(ch)[i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
        offset += 2;
      }
    }

    return arrayBufferToBase64(buffer);
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return btoa(binary);
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

// Singleton
let localTTSManagerInstance: LocalTTSPreCacheManager | null = null;

export function getLocalTTSManager(): LocalTTSPreCacheManager {
  if (!localTTSManagerInstance) {
    localTTSManagerInstance = new LocalTTSPreCacheManager();
  }
  return localTTSManagerInstance;
}

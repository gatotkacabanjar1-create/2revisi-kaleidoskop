/**
 * TTS Manager - Multi-key rotation, proactive caching, usage tracking
 * Drop-in replacement for server-side Gemini TTS with quota resilience
 */

import { GoogleGenAI } from "@google/genai";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ============================================================================
// CONFIGURATION
// ============================================================================

interface TTSConfig {
  apiKeys: string[];           // Multiple Gemini API keys for rotation
  models: string[];            // Model priority order
  fallbackModel: string;       // Fallback model
  maxCacheEntries: number;     // In-memory cache limit
  cacheDir: string;            // Persistent cache directory
  rateLimitCooldownMs: number; // Cooldown after 429
  requestDelayMs: number;      // Delay between requests to avoid rate limits
  maxRetries: number;          // Max retries per key
  quotaWarningThreshold: number; // Warn when estimated quota remaining < this
}

const DEFAULT_CONFIG: TTSConfig = {
  apiKeys: [], // Filled from env at runtime
  models: ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"],
  fallbackModel: "gemini-3.1-flash-tts-preview",
  maxCacheEntries: 200,
  cacheDir: path.resolve(__dirname, "..", "..", "data", "tts-cache"),
  rateLimitCooldownMs: 120_000, // 2 minutes
  requestDelayMs: 500, // 500ms between requests
  maxRetries: 2,
  quotaWarningThreshold: 50, // Warn when < 50 requests estimated remaining
};

const MALE_VOICE_STYLE: Record<"Fenrir" | "Charon", string> = {
  Fenrir:
    "Deep resonant adult Indonesian male theatrical narrator. Rich low chest bass, warm dark hall resonance, broadcast-compressed authoritative tone, calm measured unhurried tempo with natural breathing pauses at periods, crystal clear on every number and item, exact same male voice every slide. Read verbatim.",
  Charon:
    "Deep warm baritone Indonesian male theatrical narrator. Focused broadcast-compressed authoritative tone, firm warm resonance, calm measured unhurried tempo with natural breathing pauses at periods, crystal clear on every number and item, exact same male baritone voice every slide. Read verbatim.",
};

function normalizeNarrationText(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\bTPT\b/g, "Tingkat Pengangguran Terbuka")
    .replace(/\bPAUD\b/gi, "pa-ud")
    .replace(/\bRA\b/g, "er-a")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function buildVoiceStyle(text: string, voice: "Fenrir" | "Charon"): string {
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
  return hints.length > 0
    ? `${MALE_VOICE_STYLE[voice]} ${hints.join(" ")}`
    : MALE_VOICE_STYLE[voice];
}

// ============================================================================
// TYPES
// ============================================================================

interface CachedAudio {
  audioBase64: string;
  mimeType: string;
  model: string;
  createdAt: number;
  keyIndex: number; // Which API key generated this
}

interface TTSRequest {
  text: string;
  voice: "Fenrir" | "Charon";
  style: string;
  cacheOnly?: boolean;
  forceRetry?: boolean;
  priority?: number; // Lower = higher priority
}

interface TTSResponse {
  audioBase64: string;
  mimeType: string;
  voice: "Fenrir" | "Charon";
  model: string;
  cached: boolean;
  keyIndex: number;
  estimatedQuotaRemaining?: number;
}

interface KeyHealth {
  index: number;
  key: string;
  healthy: boolean;
  lastError: string | null;
  lastErrorTime: number;
  consecutiveErrors: number;
  totalRequests: number;
  totalErrors: number;
  cooldownUntil: number;
  estimatedQuotaUsed: number;
}

interface UsageStats {
  totalRequests: number;
  totalCachedHits: number;
  totalErrors: number;
  keys: KeyHealth[];
  estimatedQuotaRemaining: number;
  lastReset: number;
}

// ============================================================================
// TTS MANAGER CLASS
// ============================================================================

function parseRetryDelayMs(message: string, fallbackMs: number): number {
  const jsonMatch = message.match(/retryDelay["\x27\s:]+(\d+)s/i);
  if (jsonMatch) {
    return Math.min(24 * 3600_000, Math.max(fallbackMs, Number(jsonMatch[1]) * 1000));
  }
  const hmsMatch = message.match(/retry\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const secs =
      (Number(hmsMatch[1] || 0) * 3600) +
      (Number(hmsMatch[2] || 0) * 60) +
      Math.ceil(Number(hmsMatch[3] || 0));
    if (secs > 0) {
      return Math.min(24 * 3600_000, Math.max(fallbackMs, secs * 1000));
    }
  }
  return fallbackMs;
}

function isQuotaErrorMessage(message: string): boolean {
  const msg = message.toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("quota") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit")
  );
}

function isBillingUnavailableMessage(message: string): boolean {
  const msg = message.toLowerCase();
  return (
    msg.includes("free tier is not available") ||
    msg.includes("set up billing") ||
    msg.includes("upgrade to the paid tier") ||
    msg.includes("project-unavailable")
  );
}

function isAuthOrBillingErrorMessage(message: string): boolean {
  if (isQuotaErrorMessage(message)) return false;
  const msg = message.toLowerCase();
  return (
    isBillingUnavailableMessage(message) ||
    msg.includes("403") ||
    msg.includes("permission_denied") ||
    msg.includes("api_key_invalid") ||
    msg.includes("unauthenticated")
  );
}

export class TTSManager {
  private config: TTSConfig;
  private clients: Map<number, GoogleGenAI> = new Map();
  private keyHealth: KeyHealth[] = [];
  private modelCooldowns = new Map<string, number>(); // `${keyIndex}:${model}` -> epoch ms
  private currentKeyIndex = 0;
  private memoryCache = new Map<string, CachedAudio>();
  private requestQueue: Array<{ request: TTSRequest; resolve: (v: TTSResponse) => void; reject: (e: Error) => void }> = [];
  private processingQueue = false;
  private lastRequestTime = 0;
  private usageStats: UsageStats = {
    totalRequests: 0,
    totalCachedHits: 0,
    totalErrors: 0,
    keys: [],
    estimatedQuotaRemaining: 0,
    lastReset: Date.now(),
  };
  private localTTSCache = new Map<string, string>(); // cacheKey -> base64 WAV from local SpeechSynthesis
  private preCacheQueue: string[] = [];
  private preCaching = false;

  constructor(config: Partial<TTSConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.init();
  }

  private init() {
    // Load API keys from environment
    const keys = this.loadApiKeys();
    this.config.apiKeys = keys;
    
    // Initialize key health
    this.keyHealth = keys.map((key, index) => ({
      index,
      key,
      healthy: true,
      lastError: null,
      lastErrorTime: 0,
      consecutiveErrors: 0,
      totalRequests: 0,
      totalErrors: 0,
      cooldownUntil: 0,
      estimatedQuotaUsed: 0,
    }));

    // Initialize clients
    keys.forEach((key, index) => {
      this.clients.set(index, new GoogleGenAI({
        apiKey: key,
        apiVersion: "v1beta",
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      }));
    });

    // Ensure cache directory
    try {
      fs.mkdirSync(this.config.cacheDir, { recursive: true });
    } catch { /* ignore */ }

    // Load persistent cache
    this.loadDiskCache();

    console.log(`[TTSManager] Initialized with ${keys.length} API key(s)`);
    if (keys.length === 0) {
      console.warn("[TTSManager] WARNING: No GEMINI_API_KEY found in environment!");
    }
  }

  private loadApiKeys(): string[] {
    const keys: string[] = [];
    
    // Primary key
    const primary = (process.env.GEMINI_API_KEY || "").trim();
    if (primary) keys.push(primary);

    // Additional keys: GEMINI_API_KEY_1, GEMINI_API_KEY_2, etc.
    for (let i = 1; i <= 10; i++) {
      const key = (process.env[`GEMINI_API_KEY_${i}`] || "").trim();
      if (key && !keys.includes(key)) keys.push(key);
    }

    // Also check for comma-separated in single env var
    const multi = (process.env.GEMINI_API_KEYS || "").trim();
    if (multi) {
      multi.split(",").map(k => k.trim()).filter(k => k && !keys.includes(k)).forEach(k => keys.push(k));
    }

    return keys;
  }

  // ============================================================================
  // CACHE MANAGEMENT
  // ============================================================================

  private getCacheKey(text: string, voice: string, style: string): string {
    return crypto.createHash("sha256").update(`v11|${voice}|${style}|${text.trim()}`).digest("hex");
  }

  private resolveCachePath(cacheKey: string): string | null {
    if (!/^[a-f0-9]{64}$/.test(cacheKey)) return null;
    const resolved = path.resolve(this.config.cacheDir, `${cacheKey}.json`);
    if (!resolved.startsWith(path.resolve(this.config.cacheDir) + path.sep)) return null;
    return resolved;
  }

  private readDiskCache(cacheKey: string): CachedAudio | null {
    try {
      const filePath = this.resolveCachePath(cacheKey);
      if (filePath && fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as CachedAudio;
        if (parsed?.audioBase64) return parsed;
      }
    } catch { /* ignore */ }
    return null;
  }

  private writeDiskCache(cacheKey: string, entry: CachedAudio) {
    try {
      const filePath = this.resolveCachePath(cacheKey);
      if (filePath) fs.writeFileSync(filePath, JSON.stringify(entry), "utf8");
    } catch { /* ignore */ }
  }

  private loadDiskCache() {
    try {
      const files = fs.readdirSync(this.config.cacheDir).filter(f => f.endsWith(".json"));
      for (const file of files) {
        const key = file.slice(0, -5);
        const entry = this.readDiskCache(key);
        if (entry) this.memoryCache.set(key, entry);
      }
      console.log(`[TTSManager] Loaded ${this.memoryCache.size} cached entries from disk`);
    } catch { /* ignore */ }
  }

  private evictOldCache() {
    if (this.memoryCache.size >= this.config.maxCacheEntries) {
      const firstKey = this.memoryCache.keys().next().value;
      if (firstKey) this.memoryCache.delete(firstKey);
    }
  }

  private isModelInCooldown(keyIndex: number, model: string): boolean {
    const until = this.modelCooldowns.get(`${keyIndex}:${model}`) || 0;
    return Date.now() < until;
  }

  private setModelCooldown(keyIndex: number, model: string, message: string): number {
    const retryMs = parseRetryDelayMs(message, this.config.rateLimitCooldownMs);
    const until = Date.now() + retryMs;
    this.modelCooldowns.set(`${keyIndex}:${model}`, until);
    return until;
  }

  private getEarliestRetryAfterSec(): number {
    const now = Date.now();
    let earliest = Infinity;
    for (const h of this.keyHealth) {
      if (h.cooldownUntil > now) earliest = Math.min(earliest, h.cooldownUntil);
    }
    return earliest < Infinity ? Math.max(60, Math.ceil((earliest - now) / 1000)) : 0;
  }

  // ============================================================================
  // KEY ROTATION & HEALTH
  // ============================================================================

  private hasAnyUsableKey(): boolean {
    const now = Date.now();
    return this.keyHealth.some((h) => now >= h.cooldownUntil && (h.healthy || h.consecutiveErrors === 0));
  }

  private getLastAuthError(): string | null {
    const authKey = this.keyHealth.find((h) => !h.healthy && h.lastError && isAuthOrBillingErrorMessage(h.lastError));
    return authKey?.lastError ?? null;
  }

  private getNextHealthyKey(): number | null {
    const now = Date.now();
    let attempts = 0;
    const maxAttempts = this.keyHealth.length;

    while (attempts < maxAttempts) {
      const health = this.keyHealth[this.currentKeyIndex];
      
      // Skip if in cooldown or marked unhealthy
      if (now < health.cooldownUntil || !health.healthy) {
        this.currentKeyIndex = (this.currentKeyIndex + 1) % this.keyHealth.length;
        attempts++;
        continue;
      }

      return this.currentKeyIndex;
    }

    return null; // No healthy keys
  }

  private rotateKey() {
    this.currentKeyIndex = (this.currentKeyIndex + 1) % this.keyHealth.length;
  }

  private markKeyError(keyIndex: number, error: Error) {
    const health = this.keyHealth[keyIndex];
    health.consecutiveErrors++;
    health.totalErrors++;
    health.lastError = error.message;
    health.lastErrorTime = Date.now();

    const isRateLimit = isQuotaErrorMessage(error.message);
    const isAuthError = isAuthOrBillingErrorMessage(error.message);

    if (isRateLimit) {
      const retryMs = parseRetryDelayMs(error.message, this.config.rateLimitCooldownMs);
      health.cooldownUntil = Date.now() + retryMs;
      const mins = Math.ceil(retryMs / 60_000);
      console.info(`[TTSManager] Key ${keyIndex} entered ${mins}m quota cooldown; serving cache/local fallback.`);
    } else if (isAuthError) {
      health.healthy = false;
      health.cooldownUntil = Date.now() + 3600_000; // 1 hour cooldown for auth/billing errors
      const reason = isBillingUnavailableMessage(error.message)
        ? "Gemini API free tier unavailable (billing required on project)"
        : "API key permission denied or invalid";
      console.warn(`[TTSManager] Key ${keyIndex} paused for 1h (${reason}); serving cache/local fallback.`);
    }
  }

  private markKeySuccess(keyIndex: number) {
    const health = this.keyHealth[keyIndex];
    health.consecutiveErrors = 0;
    health.healthy = true;
    health.totalRequests++;
    health.estimatedQuotaUsed++;
    this.usageStats.totalRequests++;
    this.usageStats.estimatedQuotaRemaining = Math.max(0, this.usageStats.estimatedQuotaRemaining - 1);
  }

  // ============================================================================
  // CORE TTS GENERATION
  // ============================================================================

  async generate(request: TTSRequest): Promise<TTSResponse> {
    const cacheKey = this.getCacheKey(request.text, request.voice, request.style);

    // 1. Check memory cache (instant)
    const memCached = this.memoryCache.get(cacheKey);
    if (memCached && !request.forceRetry) {
      this.usageStats.totalCachedHits++;
      return {
        audioBase64: memCached.audioBase64,
        mimeType: memCached.mimeType,
        voice: request.voice,
        model: memCached.model,
        cached: true,
        keyIndex: memCached.keyIndex,
        estimatedQuotaRemaining: this.usageStats.estimatedQuotaRemaining,
      };
    }

    // 2. Check disk cache
    const diskCached = this.readDiskCache(cacheKey);
    if (diskCached && !request.forceRetry) {
      this.memoryCache.set(cacheKey, diskCached);
      this.evictOldCache();
      this.usageStats.totalCachedHits++;
      return {
        audioBase64: diskCached.audioBase64,
        mimeType: diskCached.mimeType,
        voice: request.voice,
        model: diskCached.model,
        cached: true,
        keyIndex: diskCached.keyIndex,
        estimatedQuotaRemaining: this.usageStats.estimatedQuotaRemaining,
      };
    }

    // 3. Cache-only mode
    if (request.cacheOnly) {
      throw new Error("CACHE_MISS");
    }

    // 4. No keys available
    if (this.config.apiKeys.length === 0) {
      throw new Error("NO_SERVER_KEY");
    }

    // 5. Queue request for rate-limited processing
    return new Promise((resolve, reject) => {
      this.requestQueue.push({ request, resolve, reject });
      this.requestQueue.sort((a, b) => (a.request.priority || 0) - (b.request.priority || 0));
      this.processQueue();
    });
  }

  private async processQueue() {
    if (this.processingQueue || this.requestQueue.length === 0) return;
    this.processingQueue = true;

    while (this.requestQueue.length > 0) {
      const { request, resolve, reject } = this.requestQueue.shift()!;
      
      try {
        const result = await this.generateWithRotation(request);
        resolve(result);
      } catch (err) {
        reject(err as Error);
      }

      // Rate limiting delay
      const now = Date.now();
      const delay = this.config.requestDelayMs - (now - this.lastRequestTime);
      if (delay > 0) await new Promise(r => setTimeout(r, delay));
      this.lastRequestTime = Date.now();
    }

    this.processingQueue = false;
  }

  private async generateWithRotation(request: TTSRequest): Promise<TTSResponse> {
    const cacheKey = this.getCacheKey(request.text, request.voice, request.style);
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.config.maxRetries; attempt++) {
      const keyIndex = this.getNextHealthyKey();
      
      if (keyIndex === null) {
        // All keys exhausted - check if we have any cached version
        const cached = this.memoryCache.get(cacheKey) || this.readDiskCache(cacheKey);
        if (cached) {
          return {
            audioBase64: cached.audioBase64,
            mimeType: cached.mimeType,
            voice: request.voice,
            model: cached.model,
            cached: true,
            keyIndex: cached.keyIndex,
            estimatedQuotaRemaining: 0,
          };
        }
        throw new Error("ALL_KEYS_EXHAUSTED");
      }

      const client = this.clients.get(keyIndex)!;
      const health = this.keyHealth[keyIndex];

      try {
        // Try primary models
        let synthesized: CachedAudio | null = null;

        let allModelsCoolingDown = true;
        let earliestCooldown = Infinity;

        for (const model of this.config.models) {
          if (this.isModelInCooldown(keyIndex, model)) {
            earliestCooldown = Math.min(earliestCooldown, this.modelCooldowns.get(`${keyIndex}:${model}`) || Infinity);
            continue;
          }
          allModelsCoolingDown = false;
          try {
            const interaction = await client.interactions.create({
              model,
              input: [{
                type: "text",
                text: request.text,
                annotations: [{ type: "speech_metadata", style: request.style }],
              }],
              response_format: { type: "audio" },
              generation_config: {
                speech_config: [{ language: "id-ID", voice: request.voice }],
              },
              store: false,
            });

            const audio = interaction.output_audio;
            if (audio?.data) {
              const rawMime = audio.mime_type || "audio/wav";
              const rawBuf = Buffer.from(audio.data, "base64");
              const isWav = rawMime.includes("wav") || rawBuf.toString("ascii", 0, 4) === "RIFF";
              const rateMatch = rawMime.match(/rate=(\d+)/i);
              const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
              const finalBuf = isWav ? rawBuf : this.pcmToWavBuffer(rawBuf, sampleRate);
              synthesized = {
                audioBase64: finalBuf.toString("base64"),
                mimeType: "audio/wav",
                model,
                createdAt: Date.now(),
                keyIndex,
              };
              break;
            }
          } catch (err) {
            lastError = err as Error;
            const eMsg = lastError.message || String(lastError);
            if (isQuotaErrorMessage(eMsg)) {
              const until = this.setModelCooldown(keyIndex, model, eMsg);
              earliestCooldown = Math.min(earliestCooldown, until);
              console.info(`[TTSManager] Model ${model} quota reached (429); skipping until ${new Date(until).toISOString()}`);
            } else if (isAuthOrBillingErrorMessage(eMsg)) {
              // Stop trying remaining models on a key rejected with 403/auth/billing error
              break;
            } else {
              console.info(`[TTSManager] Model ${model} unavailable: ${eMsg.slice(0, 140)}`);
            }
            continue;
          }
        }

        const keyRejectedForAuth = isAuthOrBillingErrorMessage(lastError?.message || "");

        // Fallback model (skipped while in 429 cooldown or after 403/auth/billing rejection)
        if (!synthesized && !keyRejectedForAuth) {
          if (this.isModelInCooldown(keyIndex, this.config.fallbackModel)) {
            earliestCooldown = Math.min(earliestCooldown, this.modelCooldowns.get(`${keyIndex}:${this.config.fallbackModel}`) || Infinity);
          } else {
            allModelsCoolingDown = false;
            try {
              const prompt = request.voice === "Charon"
                ? `Bacakan teks bahasa Indonesia berikut persis seperti tertulis. Gunakan suara pria dewasa bariton hangat teater, tegas, fokus siaran, tempo tenang terukur dengan jeda napas alami di akhir kalimat, tidak tergesa-gesa, konsisten di setiap bagian.\n\n${request.text}`
                : `Bacakan teks bahasa Indonesia berikut persis seperti tertulis. Gunakan suara pria dewasa gema teater dengan bass dada rendah, hangat berwibawa, kompresi siaran, tempo tenang terukur dengan jeda napas alami di akhir kalimat, tidak tergesa-gesa, konsisten di setiap bagian.\n\n${request.text}`;

              const resp = await client.models.generateContent({
                model: this.config.fallbackModel,
                contents: [{ parts: [{ text: prompt }] }],
                config: {
                  responseModalities: ["AUDIO"],
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: request.voice },
                    },
                  },
                },
              });

              const inlineAudio = resp.candidates?.[0]?.content?.parts?.[0]?.inlineData;
              if (inlineAudio?.data) {
                const rawMime = inlineAudio.mimeType || "audio/L16;codec=pcm;rate=24000";
                const rateMatch = rawMime.match(/rate=(\d+)/i);
                const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
                const rawBuf = Buffer.from(inlineAudio.data, "base64");
                const isWav = rawMime.includes("wav") || rawBuf.toString("ascii", 0, 4) === "RIFF";
                const wavBuf = isWav ? rawBuf : this.pcmToWavBuffer(rawBuf, sampleRate);
                synthesized = {
                  audioBase64: wavBuf.toString("base64"),
                  mimeType: "audio/wav",
                  model: this.config.fallbackModel,
                  createdAt: Date.now(),
                  keyIndex,
                };
              }
            } catch (err) {
              lastError = err as Error;
              const eMsg = lastError.message || String(lastError);
              if (isQuotaErrorMessage(eMsg)) {
                const until = this.setModelCooldown(keyIndex, this.config.fallbackModel, eMsg);
                earliestCooldown = Math.min(earliestCooldown, until);
                console.info(`[TTSManager] Fallback ${this.config.fallbackModel} quota reached (429); skipping until ${new Date(until).toISOString()}`);
              } else if (!isAuthOrBillingErrorMessage(eMsg)) {
                console.info(`[TTSManager] Fallback ${this.config.fallbackModel} unavailable: ${eMsg.slice(0, 140)}`);
              }
            }
          }
        }

        if (!synthesized) {
          if (allModelsCoolingDown || (earliestCooldown < Infinity && isQuotaErrorMessage(lastError?.message || ""))) {
            health.cooldownUntil = Math.max(health.cooldownUntil, earliestCooldown < Infinity ? earliestCooldown : Date.now() + this.config.rateLimitCooldownMs);
            throw new Error("ALL_KEYS_EXHAUSTED");
          }
          throw lastError ?? new Error("No audio generated");
        }

        // Success - cache and return
        this.markKeySuccess(keyIndex);
        this.memoryCache.set(cacheKey, synthesized);
        this.writeDiskCache(cacheKey, synthesized);
        this.evictOldCache();

        return {
          audioBase64: synthesized.audioBase64,
          mimeType: synthesized.mimeType,
          voice: request.voice,
          model: synthesized.model,
          cached: false,
          keyIndex,
          estimatedQuotaRemaining: this.usageStats.estimatedQuotaRemaining,
        };

      } catch (err) {
        lastError = err as Error;
        this.markKeyError(keyIndex, lastError);
        this.usageStats.totalErrors++;
        this.rotateKey();
        
        const isQuotaExhausted = isQuotaErrorMessage(lastError.message || "");
        const isAuthErr = isAuthOrBillingErrorMessage(lastError.message || "");
        if ((isQuotaExhausted || isAuthErr) && this.keyHealth.length <= 1) {
          break; // Do not spam a single exhausted or auth-rejected key
        }
        // Wait before retry
        if (attempt < this.config.maxRetries - 1) {
          await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
        }
      }
    }

    throw lastError ?? new Error("All attempts failed");
  }

  private pcmToWavBuffer(pcm: Buffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16): Buffer {
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
  }

  // ============================================================================
  // LOCAL TTS PRE-CACHING (Browser SpeechSynthesis)
  // ============================================================================

  /**
   * Generate local TTS cache for all scenes - call from client during idle time
   * This creates base64 WAV files using browser's SpeechSynthesis
   */
  async preCacheLocalTTS(scenes: Array<{ id: string; text: string; voice: "Fenrir" | "Charon" }>): Promise<{ cached: number; failed: number }> {
    // This runs on the CLIENT side (browser), not server
    // Server just provides the API endpoint to store the generated local TTS
    return { cached: 0, failed: 0 };
  }

  storeLocalTTSCache(cacheKey: string, base64Wav: string) {
    this.localTTSCache.set(cacheKey, base64Wav);
  }

  getLocalTTSCache(cacheKey: string): string | undefined {
    return this.localTTSCache.get(cacheKey);
  }

  // ============================================================================
  // USAGE STATS & MONITORING
  // ============================================================================

  getStats(): UsageStats & { quotaWarning: boolean } {
    const totalQuotaEstimate = this.keyHealth.length * 1500; // Rough estimate per key
    const used = this.keyHealth.reduce((sum, k) => sum + k.estimatedQuotaUsed, 0);
    this.usageStats.estimatedQuotaRemaining = Math.max(0, totalQuotaEstimate - used);

    return {
      ...this.usageStats,
      quotaWarning: this.usageStats.estimatedQuotaRemaining < this.config.quotaWarningThreshold,
    };
  }

  getKeyHealth() {
    return this.keyHealth.map(k => ({
      index: k.index,
      healthy: k.healthy,
      consecutiveErrors: k.consecutiveErrors,
      totalRequests: k.totalRequests,
      totalErrors: k.totalErrors,
      cooldownRemaining: Math.max(0, k.cooldownUntil - Date.now()),
      estimatedQuotaUsed: k.estimatedQuotaUsed,
    }));
  }

  // ============================================================================
  // EXPRESS ROUTE HANDLERS
  // ============================================================================

  handleTTSRequest = async (req: any, res: any) => {
    try {
      const rawText = normalizeNarrationText(typeof req.body?.text === "string" ? req.body.text : "");
      const rawVoice = typeof req.body?.voice === "string" ? req.body.voice : "Charon";
      const voice: "Fenrir" | "Charon" = rawVoice === "Fenrir" ? "Fenrir" : "Charon";
      const style = buildVoiceStyle(rawText, voice);

      if (!rawText) {
        return res.status(400).json({ error: "Teks narasi tidak boleh kosong.", fallbackRecommended: true });
      }

      if (rawText.length > 2200) {
        return res.status(400).json({ error: "Teks narasi melebihi batas 2200 karakter.", fallbackRecommended: true });
      }

      const cacheOnly = req.body?.cacheOnly === true;
      const forceRetry = req.body?.forceRetry === true;

      const result = await this.generate({
        text: rawText,
        voice,
        style,
        cacheOnly,
        forceRetry,
        priority: cacheOnly ? 10 : 0, // Cache-only requests lower priority
      });

      res.json({
        audioBase64: result.audioBase64,
        mimeType: result.mimeType,
        voice: result.voice,
        model: result.model,
        cached: result.cached,
        estimatedQuotaRemaining: result.estimatedQuotaRemaining,
      });

    } catch (err: unknown) {
      const errorObj = err as { status?: number; code?: string; message?: string };
      const msg = errorObj?.message || "Gagal memproses sintesis suara.";
      const isRateLimit = isQuotaErrorMessage(msg);
      const isNoKey = msg.includes("NO_SERVER_KEY");
      const isAllExhausted = msg.includes("ALL_KEYS_EXHAUSTED");
      const isCacheMiss = msg.includes("CACHE_MISS");
      const lastAuthErr = this.getLastAuthError();
      const isAuthError = !isRateLimit && (isAuthOrBillingErrorMessage(msg) || (isAllExhausted && lastAuthErr !== null));
      const isBillingErr = isBillingUnavailableMessage(msg) || (lastAuthErr !== null && isBillingUnavailableMessage(lastAuthErr));

      let status = 500;
      let code = "TTS_ERROR";
      let error = "Sintesis suara server mengalami gangguan sementara.";
      let fallbackRecommended = true;

      if (isCacheMiss) {
        status = 404; code = "CACHE_MISS"; error = "Audio bagian ini belum tersimpan di cache server.";
      } else if (isNoKey) {
        status = 503; code = "NO_SERVER_KEY"; error = "GEMINI_API_KEY belum tersedia di server. Beralih ke suara lokal browser.";
      } else if (isAuthError) {
        status = 403;
        code = "PERMISSION_DENIED";
        error = isBillingErr
          ? "Layanan suara server memerlukan API key dengan billing aktif (Settings > Secrets). Saat ini beralih otomatis ke suara lokal browser."
          : "Akses layanan suara server ditolak. Periksa API key di Settings > Secrets. Saat ini beralih otomatis ke suara lokal browser.";
      } else if (isAllExhausted) {
        status = 429; code = "RATE_LIMIT_429"; error = "Kuota harian TTS Free Tier tercapai. Beralih otomatis ke suara lokal browser.";
      } else if (isRateLimit) {
        status = 429; code = "RATE_LIMIT_429"; error = "Kuota harian TTS tercapai (429). Beralih otomatis ke suara lokal browser.";
      }

      const retryAfterSec = (status === 429 || status === 403) ? this.getEarliestRetryAfterSec() : 0;
      if (retryAfterSec > 0) res.setHeader("Retry-After", String(retryAfterSec));
      res.status(status).json({ error, code, fallbackRecommended, retryAfterSec });
    }
  };

  handleCheckCache = async (req: any, res: any) => {
    const rawVoice = typeof req.body?.voice === "string" ? req.body.voice : "Charon";
    const voice: "Fenrir" | "Charon" = rawVoice === "Fenrir" ? "Fenrir" : "Charon";
    const items = Array.isArray(req.body?.items) ? req.body.items : [];

    const cachedIds: string[] = [];
    for (const item of items) {
      const id = typeof item?.id === "string" ? item.id : "";
      const rawText = normalizeNarrationText(typeof item?.text === "string" ? item.text : "");
      if (!id || !rawText) continue;

      const style = buildVoiceStyle(rawText, voice);
      const cacheKey = this.getCacheKey(rawText, voice, style);

      if (this.memoryCache.has(cacheKey) || this.readDiskCache(cacheKey)) {
        cachedIds.push(id);
      }
    }

    res.json({
      cachedIds,
      cachedCount: cachedIds.length,
      total: items.length,
      available: this.config.apiKeys.length > 0 && this.hasAnyUsableKey(),
      voice,
    });
  };

  handleStatus = async (_req: any, res: any) => {
    const stats = this.getStats();
    let diskCount = 0;
    try {
      diskCount = fs.readdirSync(this.config.cacheDir).filter(f => f.endsWith(".json")).length;
    } catch { /* ignore */ }

    const lastAuthErr = this.getLastAuthError();
    res.json({
      available: this.config.apiKeys.length > 0 && this.hasAnyUsableKey(),
      billingRequired: lastAuthErr ? isBillingUnavailableMessage(lastAuthErr) : false,
      cacheCount: Math.max(this.memoryCache.size, diskCount),
      model: this.config.models[0],
      defaultVoice: "Charon",
      keys: this.getKeyHealth(),
      quotaWarning: stats.quotaWarning,
      estimatedQuotaRemaining: stats.estimatedQuotaRemaining,
      retryAfterSec: this.getEarliestRetryAfterSec(),
    });
  };

  handleStoreLocalCache = async (req: any, res: any) => {
    // Client sends locally generated SpeechSynthesis audio for server-side caching
    const { cacheKey, audioBase64 } = req.body;
    if (!cacheKey || !audioBase64) {
      return res.status(400).json({ error: "Missing cacheKey or audioBase64" });
    }
    this.storeLocalTTSCache(cacheKey, audioBase64);
    res.json({ ok: true });
  };

  handleGetLocalCache = async (req: any, res: any) => {
    const { cacheKey } = req.query;
    if (!cacheKey) return res.status(400).json({ error: "Missing cacheKey" });
    const audio = this.getLocalTTSCache(cacheKey as string);
    if (!audio) return res.status(404).json({ error: "Not found" });
    res.json({ audioBase64: audio });
  };
}

// Singleton instance
let ttsManagerInstance: TTSManager | null = null;

export function getTTSManager(config?: Partial<TTSConfig>): TTSManager {
  if (!ttsManagerInstance) {
    ttsManagerInstance = new TTSManager(config);
  }
  return ttsManagerInstance;
}

export function resetTTSManager() {
  ttsManagerInstance = null;
}

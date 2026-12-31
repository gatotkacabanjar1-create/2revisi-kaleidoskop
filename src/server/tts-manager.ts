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
  models: ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"],
  fallbackModel: "gemini-3.1-flash-tts-preview",
  maxCacheEntries: 200,
  cacheDir: path.join(__dirname, "data", "tts-cache"),
  rateLimitCooldownMs: 120_000, // 2 minutes
  requestDelayMs: 500, // 500ms between requests
  maxRetries: 2,
  quotaWarningThreshold: 50, // Warn when < 50 requests estimated remaining
};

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

export class TTSManager {
  private config: TTSConfig;
  private clients: Map<number, GoogleGenAI> = new Map();
  private keyHealth: KeyHealth[] = [];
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
          headers: { "User-Agent": "kaleidoskop-tts-manager" },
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
    return crypto.createHash("sha256").update(`v9|${voice}|${style}|${text.trim()}`).digest("hex");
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

  // ============================================================================
  // KEY ROTATION & HEALTH
  // ============================================================================

  private getNextHealthyKey(): number | null {
    const now = Date.now();
    let attempts = 0;
    const maxAttempts = this.keyHealth.length;

    while (attempts < maxAttempts) {
      const health = this.keyHealth[this.currentKeyIndex];
      
      // Skip if in cooldown
      if (now < health.cooldownUntil) {
        this.currentKeyIndex = (this.currentKeyIndex + 1) % this.keyHealth.length;
        attempts++;
        continue;
      }

      // Skip if unhealthy (too many consecutive errors)
      if (!health.healthy && health.consecutiveErrors >= 3) {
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

    const msg = error.message.toLowerCase();
    const isRateLimit = msg.includes("429") || msg.includes("quota") || msg.includes("resource_exhausted");
    const isAuthError = msg.includes("403") || msg.includes("permission_denied") || msg.includes("billing") || msg.includes("api_key_invalid");

    if (isRateLimit) {
      health.cooldownUntil = Date.now() + this.config.rateLimitCooldownMs;
      console.warn(`[TTSManager] Key ${keyIndex} rate limited, cooldown until ${new Date(health.cooldownUntil).toISOString()}`);
    }

    if (isAuthError) {
      health.healthy = false;
      health.cooldownUntil = Date.now() + 3600_000; // 1 hour cooldown for auth errors
      console.error(`[TTSManager] Key ${keyIndex} auth error, marked unhealthy: ${error.message}`);
    }

    // Auto-recover after cooldown
    if (health.consecutiveErrors > 0 && now > health.cooldownUntil) {
      health.consecutiveErrors = Math.max(0, health.consecutiveErrors - 1);
      if (health.consecutiveErrors === 0) health.healthy = true;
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

        for (const model of this.config.models) {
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
              synthesized = {
                audioBase64: audio.data,
                mimeType: audio.mime_type || "audio/wav",
                model,
                createdAt: Date.now(),
                keyIndex,
              };
              break;
            }
          } catch (err) {
            lastError = err as Error;
            continue;
          }
        }

        // Fallback model
        if (!synthesized) {
          try {
            const prompt = request.voice === "Charon"
              ? `Bacakan teks bahasa Indonesia berikut persis seperti tertulis. Gunakan suara pria dewasa bariton hangat teater, tegas, fokus siaran, tempo sedang-cepat tanpa jeda bertele-tele, konsisten di setiap bagian.\n\n${request.text}`
              : `Bacakan teks bahasa Indonesia berikut persis seperti tertulis. Gunakan suara pria dewasa gema teater dengan bass dada rendah, hangat berwibawa, kompresi siaran, tempo sedang-cepat tanpa jeda bertele-tele, konsisten di setiap bagian.\n\n${request.text}`;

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
          }
        }

        if (!synthesized) throw lastError ?? new Error("No audio generated");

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
      const rawText = (typeof req.body?.text === "string" ? req.body.text : "")
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\bTPT\b/g, "Tingkat Pengangguran Terbuka")
        .replace(/\s{2,}/g, " ")
        .trim();

      const rawVoice = typeof req.body?.voice === "string" ? req.body.voice : "Charon";
      const voice = ["Fenrir", "Charon"].includes(rawVoice) ? rawVoice : "Charon";

      const hasGabah = rawText.toLowerCase().includes("gabah");
      const baseStyle = voice === "Charon"
        ? "Deep warm baritone Indonesian male theatrical narrator. Focused broadcast-compressed authoritative tone, firm warm resonance, crisp medium-fast tempo, razor-clear on every number and item, no dragging pauses, exact same male baritone voice every slide. Read verbatim."
        : "Deep resonant adult Indonesian male theatrical narrator. Rich low chest bass, warm dark hall resonance, broadcast-compressed authoritative tone, crisp medium-fast tempo, crystal clear on every number, exact same male voice every slide. Read verbatim.";

      const style = hasGabah ? `${baseStyle} Pronounce 'gabah' as ga-bah.` : baseStyle;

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
      const isRateLimit = msg.includes("429") || msg.includes("quota") || msg.includes("RESOURCE_EXHAUSTED");
      const isAuthError = msg.includes("403") || msg.includes("PERMISSION_DENIED") || msg.includes("billing");
      const isNoKey = msg.includes("NO_SERVER_KEY");
      const isAllExhausted = msg.includes("ALL_KEYS_EXHAUSTED");
      const isCacheMiss = msg.includes("CACHE_MISS");

      let status = 500;
      let code = "TTS_ERROR";
      let error = "Sintesis suara server mengalami gangguan sementara.";
      let fallbackRecommended = true;

      if (isCacheMiss) {
        status = 404; code = "CACHE_MISS"; error = "Audio bagian ini belum tersimpan di cache server.";
      } else if (isNoKey) {
        status = 503; code = "NO_SERVER_KEY"; error = "GEMINI_API_KEY belum tersedia di server. Beralih ke suara lokal browser.";
      } else if (isAllExhausted) {
        status = 503; code = "ALL_KEYS_EXHAUSTED"; error = "Semua API key habis kuota. Gunakan mode lokal atau tambah key.";
      } else if (isAuthError) {
        status = 403; code = "PERMISSION_DENIED"; error = "Akses layanan suara server ditolak. Periksa API key & billing.";
      } else if (isRateLimit) {
        status = 429; code = "RATE_LIMIT_429"; error = "Kuota sintesis suara server tercapai sementara.";
      }

      res.status(status).json({ error, code, fallbackRecommended });
    }
  };

  handleCheckCache = async (req: any, res: any) => {
    const rawVoice = typeof req.body?.voice === "string" ? req.body.voice : "Charon";
    const voice = ["Fenrir", "Charon"].includes(rawVoice) ? rawVoice : "Charon";
    const items = Array.isArray(req.body?.items) ? req.body.items : [];

    const baseStyle = voice === "Charon"
      ? "Deep warm baritone Indonesian male theatrical narrator. Focused broadcast-compressed authoritative tone, firm warm resonance, crisp medium-fast tempo, razor-clear on every number and item, no dragging pauses, exact same male baritone voice every slide. Read verbatim."
      : "Deep resonant adult Indonesian male theatrical narrator. Rich low chest bass, warm dark hall resonance, broadcast-compressed authoritative tone, crisp medium-fast tempo, razor-clear on every number and item, no dragging pauses, exact same male voice every slide. Read verbatim.";

    const cachedIds: string[] = [];
    for (const item of items) {
      const id = typeof item?.id === "string" ? item.id : "";
      const rawText = (typeof item?.text === "string" ? item.text : "")
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\bTPT\b/g, "Tingkat Pengangguran Terbuka")
        .replace(/\s{2,}/g, " ")
        .trim();
      if (!id || !rawText) continue;

      const hasGabah = rawText.toLowerCase().includes("gabah");
      const style = hasGabah ? `${baseStyle} Pronounce 'gabah' as ga-bah.` : baseStyle;
      const cacheKey = this.getCacheKey(rawText, voice, style);

      if (this.memoryCache.has(cacheKey) || this.readDiskCache(cacheKey)) {
        cachedIds.push(id);
      }
    }

    res.json({
      cachedIds,
      cachedCount: cachedIds.length,
      total: items.length,
      available: this.config.apiKeys.length > 0,
      voice,
    });
  };

  handleStatus = async (_req: any, res: any) => {
    const stats = this.getStats();
    let diskCount = 0;
    try {
      diskCount = fs.readdirSync(this.config.cacheDir).filter(f => f.endsWith(".json")).length;
    } catch { /* ignore */ }

    res.json({
      available: this.config.apiKeys.length > 0,
      cacheCount: Math.max(this.memoryCache.size, diskCount),
      model: this.config.models[0],
      defaultVoice: "Charon",
      keys: this.getKeyHealth(),
      quotaWarning: stats.quotaWarning,
      estimatedQuotaRemaining: stats.estimatedQuotaRemaining,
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

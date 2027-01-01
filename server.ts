import "dotenv/config";
import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
import { getTTSManager } from "./src/server/tts-manager.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === "production";


// Initialize TTS Manager (multi-key rotation, queue, cache)
const ttsManager = getTTSManager({
  requestDelayMs: 500,
  rateLimitCooldownMs: 120_000,
  maxRetries: 2,
  maxCacheEntries: 200,
});

const app = express();
app.use(express.json({ limit: "2mb" }));


// TTS endpoints - delegated to TTSManager
app.post("/api/tts", ttsManager.handleTTSRequest);
app.post("/api/tts/check-cache", ttsManager.handleCheckCache);
app.get("/api/tts/status", ttsManager.handleStatus);
app.post("/api/tts/local-cache/store", ttsManager.handleStoreLocalCache);
app.get("/api/tts/local-cache/get", ttsManager.handleGetLocalCache);

function sanitizeMp4Filename(rawName: unknown): string {
  const s = typeof rawName === "string" ? rawName.trim() : "";
  return /^[a-zA-Z0-9._-]+\.mp4$/.test(s) ? s : "kaleidoskop-kota-banjar-2026.mp4";
}

function transcodeWebmToMp4(inPath: string, outPath: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const ff = spawn("ffmpeg", [
      "-y",
      "-fflags",
      "+genpts",
      "-i",
      inPath,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-profile:v",
      "high",
      "-level",
      "4.1",
      "-crf",
      "19",
      "-r",
      "30",
      "-vsync",
      "cfr",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-b:a",
      "192k",
      "-avoid_negative_ts",
      "make_zero",
      "-movflags",
      "+faststart",
      outPath,
    ]);

    let stderr = "";
    ff.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    ff.on("error", (err) => reject(err));
    ff.on("close", (code) => {
      if (code === 0 && fs.existsSync(outPath)) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-300)}`));
    });
  });
}

function safeUnlink(filePath: string) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup error
  }
}

interface Mp4Job {
  inPath: string;
  outPath: string;
  filename: string;
  createdAt: number;
  writtenBytes: number;
  totalBytes?: number;
}

const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
const MP4_JOB_TTL_MS = 20 * 60 * 1000;
const JOB_ID_RE = /^[a-f0-9]{16}$/;
const mp4Jobs = new Map<string, Mp4Job>();

function cleanupMp4Job(jobId: string) {
  const job = mp4Jobs.get(jobId);
  if (!job) return;
  safeUnlink(job.inPath);
  safeUnlink(job.outPath);
  mp4Jobs.delete(jobId);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of mp4Jobs.entries()) {
    if (now - job.createdAt > MP4_JOB_TTL_MS) {
      cleanupMp4Job(id);
    }
  }
}, 5 * 60 * 1000).unref();

// Chunked upload endpoints (each request/response <= 4 MB, avoiding proxy 413 Request Entity Too Large!)
app.post("/api/convert-mp4/init", (req, res) => {
  const jobId = crypto.randomBytes(8).toString("hex");
  const filename = sanitizeMp4Filename(req.body?.filename);
  const inPath = path.join(os.tmpdir(), `banjar-${jobId}.webm`);
  const outPath = path.join(os.tmpdir(), `banjar-${jobId}.mp4`);

  try {
    fs.writeFileSync(inPath, Buffer.alloc(0));
    mp4Jobs.set(jobId, {
      inPath,
      outPath,
      filename,
      createdAt: Date.now(),
      writtenBytes: 0,
    });
    res.json({ jobId, filename });
  } catch (err) {
    console.error("MP4 init error:", err);
    res.status(500).json({ error: "Gagal menyiapkan sesi konversi MP4 di server." });
  }
});

app.post(
  "/api/convert-mp4/chunk/:jobId",
  express.raw({
    type: () => true,
    limit: "16mb",
  }),
  async (req, res) => {
    const jobId = req.params.jobId;
    if (!JOB_ID_RE.test(jobId)) {
      res.status(400).json({ error: "ID sesi konversi tidak valid." });
      return;
    }
    const job = mp4Jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: "Sesi konversi MP4 tidak ditemukan atau sudah kedaluwarsa." });
      return;
    }

    const chunk = req.body as Buffer | undefined;
    if (!chunk || !Buffer.isBuffer(chunk) || chunk.length === 0) {
      res.status(400).json({ error: "Potongan video kosong." });
      return;
    }
    if (job.writtenBytes + chunk.length > MAX_UPLOAD_BYTES) {
      cleanupMp4Job(jobId);
      res.status(413).json({ error: "Ukuran video melebihi batas maksimal 300 MB." });
      return;
    }

    try {
      await fs.promises.appendFile(job.inPath, chunk);
      job.writtenBytes += chunk.length;
      job.createdAt = Date.now();
      res.json({ ok: true, writtenBytes: job.writtenBytes });
    } catch (err) {
      console.error("MP4 chunk write error:", err);
      cleanupMp4Job(jobId);
      res.status(500).json({ error: "Gagal menyimpan potongan video di server." });
    }
  }
);

app.post("/api/convert-mp4/finish/:jobId", async (req, res) => {
  const jobId = req.params.jobId;
  if (!JOB_ID_RE.test(jobId)) {
    res.status(400).json({ error: "ID sesi konversi tidak valid." });
    return;
  }
  const job = mp4Jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: "Sesi konversi MP4 tidak ditemukan atau sudah kedaluwarsa." });
    return;
  }
  if (job.writtenBytes < 1024) {
    cleanupMp4Job(jobId);
    res.status(400).json({ error: "Data video kosong atau tidak valid." });
    return;
  }

  try {
    await transcodeWebmToMp4(job.inPath, job.outPath);
    safeUnlink(job.inPath);
    const stat = fs.statSync(job.outPath);
    job.totalBytes = stat.size;
    job.createdAt = Date.now();
    res.json({ jobId, filename: job.filename, totalBytes: stat.size });
  } catch (err) {
    console.error("MP4 finish transcode error:", err);
    cleanupMp4Job(jobId);
    res.status(500).json({ error: "Gagal mengonversi video ke MP4 di server." });
  }
});

app.get("/api/convert-mp4/download/:jobId", (req, res) => {
  const jobId = req.params.jobId;
  if (!JOB_ID_RE.test(jobId)) {
    res.status(400).json({ error: "ID sesi unduhan tidak valid." });
    return;
  }
  const job = mp4Jobs.get(jobId);
  if (!job || !fs.existsSync(job.outPath) || !job.totalBytes) {
    res.status(404).json({ error: "File MP4 tidak ditemukan atau sudah dihapus." });
    return;
  }

  const total = job.totalBytes;
  const qStart = Number(req.query.start);
  const qEnd = Number(req.query.end);
  const start = Number.isFinite(qStart) && qStart >= 0 ? Math.min(Math.floor(qStart), total - 1) : 0;
  const end =
    Number.isFinite(qEnd) && qEnd >= start ? Math.min(Math.floor(qEnd), total - 1) : total - 1;
  const chunkLen = end - start + 1;

  job.createdAt = Date.now();
  res.status(200);
  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Content-Length", String(chunkLen));
  res.setHeader("X-Total-Bytes", String(total));
  res.setHeader("Cache-Control", "no-store");
  const stream = fs.createReadStream(job.outPath, { start, end });
  stream.on("error", (err) => {
    console.error("MP4 download stream error:", err);
    if (!res.headersSent) res.status(500).end();
    else res.destroy(err);
  });
  stream.pipe(res);
});

app.delete("/api/convert-mp4/:jobId", (req, res) => {
  const jobId = req.params.jobId;
  if (JOB_ID_RE.test(jobId)) {
    cleanupMp4Job(jobId);
  }
  res.json({ ok: true });
});

// Backwards-compatible single-shot endpoint for small clips
app.post(
  "/api/convert-mp4",
  express.raw({
    type: (req) => {
      const ct = String(req.headers["content-type"] || "").toLowerCase();
      return ct.includes("webm") || ct.includes("octet-stream") || ct.includes("video/");
    },
    limit: "300mb",
  }),
  async (req, res) => {
    const body = req.body as Buffer | undefined;
    if (!body || !Buffer.isBuffer(body) || body.length < 1024) {
      res.status(400).json({ error: "Data video kosong atau tidak valid." });
      return;
    }

    const tmpId = crypto.randomBytes(8).toString("hex");
    const inPath = path.join(os.tmpdir(), `banjar-${tmpId}.webm`);
    const outPath = path.join(os.tmpdir(), `banjar-${tmpId}.mp4`);

    try {
      fs.writeFileSync(inPath, body);
      await transcodeWebmToMp4(inPath, outPath);
      const safeName = sanitizeMp4Filename(req.headers["x-export-filename"]);
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
      await new Promise<void>((resolve, reject) => {
        res.sendFile(outPath, (err) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      console.error("MP4 transcode error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Gagal mengonversi video ke MP4 di server." });
      }
    } finally {
      safeUnlink(inPath);
      safeUnlink(outPath);
    }
  }
);


// TTS status and check-cache endpoints defined above with TTSManager
async function startServer() {
  if (!isProd) {
    process.env.DISABLE_HMR = "true";
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });

    // Prevent Vite 8's dev client from attempting dead WSS connections to port 24678 inside cloud iframes
    // while preserving updateStyle, removeStyle, createHotContext, injectQuery, and ErrorOverlay exports.
    app.get("/@vite/client", async (_req, res, next) => {
      try {
        const result = await vite.transformRequest("/@vite/client");
        if (!result?.code) {
          next();
          return;
        }
        const patched = result.code.replace(
          "async connect(handlers) {",
          "async connect(handlers) { return;"
        );
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.send(patched);
      } catch {
        next();
      }
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server berjalan di http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Gagal menjalankan server:", err);
  process.exit(1);
});

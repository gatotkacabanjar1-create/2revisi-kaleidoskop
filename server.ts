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

// Transcode recorded WebM canvas video + audio to universal H.264/AAC MP4 using ffmpeg
app.post(
  "/api/convert-mp4",
  express.raw({ type: ["video/webm", "application/octet-stream"], limit: "200mb" }),
  async (req, res) => {
    const body = req.body as Buffer | undefined;
    if (!body || !Buffer.isBuffer(body) || body.length < 1024) {
      res.status(400).json({ error: "Data video WebM kosong atau tidak valid." });
      return;
    }

    const tmpId = crypto.randomBytes(8).toString("hex");
    const inPath = path.join(os.tmpdir(), `banjar-${tmpId}.webm`);
    const outPath = path.join(os.tmpdir(), `banjar-${tmpId}.mp4`);

    try {
      fs.writeFileSync(inPath, body);

      await new Promise<void>((resolve, reject) => {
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
          "-crf",
          "21",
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

      const mp4Buffer = fs.readFileSync(outPath);
      res.setHeader("Content-Type", "video/mp4");
      const rawName = typeof req.headers["x-export-filename"] === "string" ? req.headers["x-export-filename"] : "";
      const safeName = /^[a-zA-Z0-9._-]+\.mp4$/.test(rawName) ? rawName : "kaleidoskop-kota-banjar-2026.mp4";
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeName}"`
      );
      res.send(mp4Buffer);
    } catch (err) {
      console.error("MP4 transcode error:", err);
      res.status(500).json({ error: "Gagal mengonversi video ke MP4 di server." });
    } finally {
      try {
        if (fs.existsSync(inPath)) fs.unlinkSync(inPath);
      } catch {
        // ignore
      }
      try {
        if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
      } catch {
        // ignore
      }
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

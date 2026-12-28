"use strict";
/*
 * Steady Speaker — server.
 *
 * Runs the Presage SmartSpectra SDK (Node) against this machine's
 * camera, decodes the metrics stream, and forwards pulse / breathing /
 * HRV to the browser UI over a local WebSocket. The browser never
 * touches the camera or the SDK; all measurement happens here, frames
 * are processed by the SDK and discarded — nothing is recorded,
 * stored, or sent anywhere except Presage's authenticated SDK session.
 *
 * Modes:
 *   LIVE  — SMARTSPECTRA_API_KEY set: real SDK session.
 *   MOCK  — no key (or MOCK_SIGNALS=1): synthetic signal stream through
 *           the exact same WebSocket path, clearly labelled in the UI.
 *           For UI development and judge previews only; a valid
 *           challenge demo must use LIVE mode.
 *
 * Binds to 127.0.0.1 only.
 */

const fs = require("fs");
const http = require("http");
const path = require("path");
const { WebSocketServer } = require("ws");

// --- tiny .env loader (no dependency) --------------------------------
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const PORT = Number(process.env.PORT || 8080);
const API_KEY = (process.env.SMARTSPECTRA_API_KEY || "").trim();
const SAMPLE_VIDEO = (process.env.SAMPLE_VIDEO || "").trim();
const MOCK = process.env.MOCK_SIGNALS === "1" || !API_KEY;

// --- static file server ----------------------------------------------
const PUBLIC = path.join(__dirname, "public");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const urlPath = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const file = path.join(PUBLIC, path.normalize(urlPath));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "text/plain" });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server });
function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(msg);
  }
}
function status(text) {
  console.log(`[steady-speaker] ${text}`);
  broadcast({ type: "status", text });
}

// --- vitals extraction -------------------------------------------------
// decodeMetrics() output shape varies slightly across SDK versions, so
// extraction is defensive: walk the decoded object, pick the first
// plausible numeric leaf for each signal, and also forward the raw
// payload (throttled) so the UI footer can show it for debugging.
function findMetric(root, patterns, min, max) {
  let found = null;
  (function walk(node, keyPath) {
    if (found !== null || node === null || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      const p = keyPath ? `${keyPath}.${k}` : k;
      if (typeof v === "number" && patterns.some((re) => re.test(p))) {
        if (v >= min && v <= max) { found = v; return; }
      }
      if (typeof v === "object") walk(v, p);
      if (found !== null) return;
    }
  })(root, "");
  return found;
}

function extractVitals(decoded) {
  return {
    pulse: findMetric(decoded, [/pulse.*rate/i, /heartrate/i, /\bhr\b/i], 35, 200),
    breathing: findMetric(decoded, [/breathing.*rate/i, /respiration/i], 4, 45),
    hrv: findMetric(decoded, [/hrv/i, /heart.*variability/i], 5, 300),
  };
}

// --- live SDK session ----------------------------------------------------
async function startLive() {
  let S;
  try {
    S = require("@smartspectra/node-sdk");
  } catch {
    status("SmartSpectra SDK not installed — run `npm install` first. Falling back to MOCK mode.");
    startMock();
    return;
  }
  const sdk = new S.SmartSpectraSDK({
    apiKey: API_KEY,
    requestedMetrics: [...S.breathingMetrics, ...S.cardioMetrics],
    enableTelemetry: false, // no SDK telemetry; see README consent notes
  });
  // Validation hints: the SDK tells us WHY it cannot measure yet
  // (too dark, face off-center, chest not visible, ...). Surface it
  // in the terminal and the UI instead of leaving the user guessing.
  const VALIDATION_HINTS = {
    0: "OK — measurement conditions good",
    1: "No face found — face the camera",
    2: "Multiple faces — only one person in frame",
    3: "Face not centered — move to the middle of the frame",
    4: "Face size out of range — adjust distance (~0.5 m)",
    5: "Too dark — put a bright light in front of your face",
    6: "Too bright — reduce light / avoid backlight",
    7: "Chest not visible — tilt camera down / sit back so chest shows",
    10: "Camera tuning — hold still a few seconds",
    11: "Frame rate too low — close other camera apps",
    12: "Excessive motion — sit still, especially first 30 s",
    13: "Face too close — move back",
    14: "Face too far — move closer (~0.5 m)",
    15: "Face too high — lower camera / raise seat",
    16: "Face too low — raise camera to eye level",
    17: "Face not forward — look at the camera",
  };
  let lastValidation = null;
  try {
    sdk.on("validationStatus", (code, ts, hint) => {
      if (code === lastValidation) return;
      lastValidation = code;
      const text = VALIDATION_HINTS[code] || `Validation code ${code}`;
      status(`Validation: ${text}${hint ? ` (${hint})` : ""}`);
      broadcast({ type: "validation", code, text });
    });
    sdk.on("processingStatus", (st) => status(`Processing: ${st}`));
  } catch {}
  let lastRaw = 0;
  let metricsCount = 0, pulseCount = 0, lastCountLog = Date.now();
  sdk.on("metrics", (buf) => {
    try {
      const decoded = S.decodeMetrics(buf);
      const vitals = extractVitals(decoded);
      metricsCount += 1;
      if (vitals.pulse != null) pulseCount += 1;
      if (metricsCount === 1) status("First metrics payload received — signal is flowing.");
      if (Date.now() - lastCountLog > 15000) {
        lastCountLog = Date.now();
        status(`Metrics so far: ${metricsCount} payloads, ${pulseCount} with pulse.`);
      }
      broadcast({ type: "metrics", source: "live", ts: Date.now(), ...vitals });
      const now = Date.now();
      if (now - lastRaw > 5000) {
        lastRaw = now;
        broadcast({ type: "raw", payload: decoded });
      }
    } catch (err) {
      console.error("metrics decode error:", err);
    }
  });
  if (typeof sdk.on === "function") {
    try { sdk.on("error", (e) => console.error("SDK error:", e)); } catch {}
  }
  if (SAMPLE_VIDEO) {
    status(`Measuring sample video file: ${SAMPLE_VIDEO}`);
    sdk.useFile(SAMPLE_VIDEO);
  } else {
    status("Starting camera session — look at your webcam.");
    sdk.useCamera(S.CameraSelection.default, { width: 1280, height: 720, fps: 30 });
  }
  await sdk.start();
  status("Live SmartSpectra session running.");
}

// --- mock signal stream ----------------------------------------------------
function startMock() {
  status("MOCK mode: synthetic signals (no API key). Add SMARTSPECTRA_API_KEY to .env for live measurement.");
  const t0 = Date.now();
  setInterval(() => {
    const t = (Date.now() - t0) / 1000;
    // Calm baseline with a rehearsal "spike" every ~75 s so the
    // timeline/summary UI has something to flag in demos.
    const spike = Math.max(0, Math.sin(t / 75)) ** 12 * 14;
    const pulse = 71 + Math.sin(t / 9) * 2.5 + spike + (Math.random() - 0.5) * 1.6;
    const breathing = 13 + Math.sin(t / 7) * 1.2 + spike / 6 + (Math.random() - 0.5) * 0.5;
    broadcast({
      type: "metrics", source: "mock", ts: Date.now(),
      pulse: Math.round(pulse * 10) / 10,
      breathing: Math.round(breathing * 10) / 10,
      hrv: Math.round((46 + Math.sin(t / 11) * 5 - spike) * 10) / 10,
    });
  }, 1000);
}

// --- boot: consent gate ------------------------------------------------------
// The camera / SDK session does NOT start with the server. It starts only
// when the browser sends "consent-start", which the UI sends after the user
// ticks the consent box and presses Start. Before that moment nothing is
// measured and nothing is sent to Presage.
let sessionStarted = false;
function beginSession() {
  if (sessionStarted) return;
  sessionStarted = true;
  if (MOCK) startMock();
  else startLive().catch((err) => {
    console.error("Failed to start SDK session:", err);
    status(`SDK failed to start (${err.message}). Falling back to MOCK mode.`);
    startMock();
  });
}
wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "status", text: sessionStarted
    ? "Session already running."
    : "Waiting for consent — camera is off until you tick the box and press Start." }));
  ws.on("message", (data) => {
    try {
      const msg = JSON.parse(String(data));
      if (msg && msg.type === "consent-start") beginSession();
    } catch {}
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Steady Speaker UI: http://127.0.0.1:${PORT}`);
  console.log("[steady-speaker] Waiting for consent in the browser — camera not started.");
});

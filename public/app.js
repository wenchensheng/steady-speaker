"use strict";
/*
 * Steady Speaker — browser side.
 *
 * Receives decoded vitals from the local server over WebSocket.
 * The server does not start the camera session until the user
 * ticks consent and presses Start (it sends "consent-start" then). Session samples live in this tab's memory only — nothing
 * is persisted, uploaded, or shared. Closing the tab deletes them.
 */

const $ = (id) => document.getElementById(id);
const state = {
  consented: false,
  running: false,
  startedAt: null,
  samples: [], // {t (s), pulse, breathing, hrv}
  baseline: null, // {pulse, breathing} medians of first 30 s
  lastBreathing: null,
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function fmtTime(s) {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

// --- consent / session control ---------------------------------------
$("consentBox").addEventListener("change", (e) => {
  $("startBtn").disabled = !e.target.checked;
});
$("startBtn").addEventListener("click", () => {
  // Consent given: only now tell the server to start the camera session.
  const consentMsg = JSON.stringify({ type: "consent-start" });
  if (ws.readyState === 1) ws.send(consentMsg);
  else ws.addEventListener("open", () => ws.send(consentMsg), { once: true });
  state.consented = true;
  state.running = true;
  state.startedAt = Date.now();
  state.samples = [];
  state.baseline = null;
  $("consentGate").classList.add("hidden");
  $("summaryView").classList.add("hidden");
  $("liveView").classList.remove("hidden");
});
$("finishBtn").addEventListener("click", () => {
  state.running = false;
  $("liveView").classList.add("hidden");
  renderSummary();
  $("summaryView").classList.remove("hidden");
});
$("againBtn").addEventListener("click", () => {
  state.consented = false;
  state.samples = [];
  state.baseline = null;
  $("summaryView").classList.add("hidden");
  $("consentGate").classList.remove("hidden");
  $("consentBox").checked = false;
  $("startBtn").disabled = true;
});

// --- live updates ------------------------------------------------------
setInterval(() => {
  if (!state.running) return;
  const t = (Date.now() - state.startedAt) / 1000;
  $("timerNum").textContent = fmtTime(Math.floor(t));

  // Baseline: median of the first 30 s OF DATA. The SDK can take a
  // while to deliver its first payload (windowed metrics), so the
  // window is anchored to the first sample, not to session start —
  // otherwise a late-starting stream would never set a baseline and
  // the composure meter would never activate.
  if (!state.baseline && state.samples.length) {
    const t0 = state.samples[0].t;
    if (t - t0 >= 30) {
      const early = state.samples.filter((s) => s.t - t0 <= 30 && s.pulse != null);
      if (early.length >= 5) {
        state.baseline = {
          pulse: median(early.map((s) => s.pulse)),
          breathing: median(early.map((s) => s.breathing).filter((v) => v != null)),
        };
        $("phaseLbl").textContent = "baseline set — composure is live";
      }
    }
  }
  // Breathing ring: one full in-out cycle per measured breath.
  if (state.lastBreathing) {
    const period = 60 / state.lastBreathing;
    $("breathRing").style.transition = `transform ${period / 2}s ease-in-out`;
    const phase = Math.sin((Date.now() / 1000 / period) * Math.PI * 2);
    $("breathRing").style.transform = `scale(${1 + phase * 0.16})`;
  }
}, 250);

function onMetrics(m) {
  const badge = $("sourceBadge");
  if (m.source === "live") { badge.textContent = "● LIVE SmartSpectra signal"; badge.className = "badge live"; }
  if (m.source === "mock") { badge.textContent = "MOCK signals (no API key) — UI preview only"; badge.className = "badge mock"; }
  if (!state.consented || !state.running) return;

  if (m.pulse != null) $("pulseNum").textContent = Math.round(m.pulse);
  if (m.breathing != null) { $("breathNum").textContent = m.breathing.toFixed(1); state.lastBreathing = m.breathing; }
  if (m.hrv != null) $("hrvNum").textContent = Math.round(m.hrv);

  const t = (Date.now() - state.startedAt) / 1000;
  state.samples.push({ t, pulse: m.pulse, breathing: m.breathing, hrv: m.hrv });

  if (state.baseline && m.pulse != null) {
    const pulseDev = Math.abs(m.pulse - state.baseline.pulse) / state.baseline.pulse;
    const breathDev = m.breathing != null && state.baseline.breathing
      ? Math.abs(m.breathing - state.baseline.breathing) / state.baseline.breathing : 0;
    const composure = clamp(100 - (pulseDev * 160 + breathDev * 90), 4, 100);
    const fill = $("meterFill");
    fill.style.width = `${composure}%`;
    fill.style.background = composure > 66 ? "var(--accent)" : composure > 40 ? "#d9a441" : "var(--warn)";
  }
}

// --- summary -------------------------------------------------------------
function renderSummary() {
  const cv = $("chart");
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, cv.width, cv.height);
  const pts = state.samples.filter((s) => s.pulse != null);
  if (pts.length < 5) {
    $("summaryText").textContent = "Session too short to chart — rehearse for at least a minute next time.";
    $("spikeList").innerHTML = "";
    return;
  }
  const maxT = pts[pts.length - 1].t;
  const vals = pts.map((s) => s.pulse);
  const lo = Math.min(...vals) - 4, hi = Math.max(...vals) + 4;
  const X = (t) => 40 + (t / maxT) * (cv.width - 55);
  const Y = (v) => cv.height - 28 - ((v - lo) / (hi - lo)) * (cv.height - 48);

  ctx.strokeStyle = "#d5dad2"; ctx.beginPath();
  ctx.moveTo(40, 10); ctx.lineTo(40, cv.height - 28); ctx.lineTo(cv.width - 15, cv.height - 28); ctx.stroke();
  if (state.baseline) {
    ctx.strokeStyle = "#2f7d5b"; ctx.setLineDash([5, 4]); ctx.beginPath();
    ctx.moveTo(40, Y(state.baseline.pulse)); ctx.lineTo(cv.width - 15, Y(state.baseline.pulse)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#2f7d5b"; ctx.fillText("your baseline", 46, Y(state.baseline.pulse) - 5);
  }
  ctx.strokeStyle = "#1c2333"; ctx.lineWidth = 1.6; ctx.beginPath();
  pts.forEach((s, i) => (i ? ctx.lineTo(X(s.t), Y(s.pulse)) : ctx.moveTo(X(s.t), Y(s.pulse))));
  ctx.stroke(); ctx.lineWidth = 1;
  ctx.fillStyle = "#5b6478";
  ctx.fillText(`${Math.round(hi)} bpm`, 4, 16);
  ctx.fillText(`${Math.round(lo)} bpm`, 4, cv.height - 30);
  ctx.fillText(fmtTime(Math.floor(maxT)), cv.width - 48, cv.height - 12);

  // Top-3 highest 10-second windows.
  const windows = [];
  for (let start = 0; start + 10 <= maxT; start += 5) {
    const w = pts.filter((s) => s.t >= start && s.t < start + 10);
    if (w.length) windows.push({ start, avg: w.reduce((a, s) => a + s.pulse, 0) / w.length });
  }
  windows.sort((a, b) => b.avg - a.avg);
  const top = windows.filter((w, i) => i === 0 || w.start - windows[0].start > 15).slice(0, 3);
  ctx.fillStyle = "#c4553b";
  for (const w of top) ctx.fillRect(X(w.start), 12, Math.max(3, X(w.start + 10) - X(w.start)), 5);

  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  const peak = Math.max(...vals);
  $("summaryText").innerHTML =
    `Session length <strong>${fmtTime(Math.floor(maxT))}</strong> · average pulse ` +
    `<strong>${avg.toFixed(0)} bpm</strong> · peak <strong>${peak.toFixed(0)} bpm</strong>` +
    (state.baseline ? ` · baseline <strong>${state.baseline.pulse.toFixed(0)} bpm</strong>` : "");
  $("spikeList").innerHTML = top
    .map((w) => `<li><strong>${fmtTime(w.start)} – ${fmtTime(w.start + 10)}</strong> — average ${w.avg.toFixed(0)} bpm</li>`)
    .join("") || "<li>No clear spikes — steady rehearsal.</li>";
}

// --- socket ----------------------------------------------------------------
const ws = new WebSocket(`ws://${location.host}`);
ws.onmessage = (ev) => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }
  if (msg.type === "metrics") onMetrics(msg);
  if (msg.type === "status") $("statusLine").textContent = msg.text;
  if (msg.type === "validation") {
    $("statusLine").textContent = msg.text;
    if (state.running && !state.baseline) $("phaseLbl").textContent = msg.text;
  }
  if (msg.type === "raw") $("rawBox").textContent = JSON.stringify(msg.payload, null, 2).slice(0, 4000);
};
ws.onclose = () => { $("statusLine").textContent = "Disconnected from local server."; };

# Steady Speaker — rehearse with your own pulse

A rehearsal companion for presentations, interviews and talks. While you
practice out loud, the **Presage SmartSpectra SDK** reads your **live
pulse, breathing rate and HRV** from an ordinary webcam. Steady Speaker
shows you a simple composure meter while you speak — and afterwards, a
timeline of your session marking the moments your pulse ran highest, so
you know which part of the talk to rehearse again.

It is rehearsal feedback, like watching a recording of yourself. It is
**not** a medical tool: no diagnosis, no treatment suggestions, no
health claims.

Built for the
[Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09)
on DEV. Targets the *Best Accessibility or Wellbeing Use* category (and
the overall pool).

## How it works

```
webcam ──> Node server (this repo) ──WebSocket──> browser UI
           SmartSpectra SDK session               consent gate,
           breathing + cardio metrics             live gauges,
           decodeMetrics() → vitals               composure meter,
                                                  session timeline
```

There is no browser SDK for SmartSpectra, so the SDK runs in a local
Node server (127.0.0.1 only) and decoded metrics are streamed to the UI.
Frames are processed by the SDK and discarded; the server stores
nothing.

- **Baseline:** the first 30 s of a session set your personal
  pulse/breathing baseline (median).
- **Composure meter:** live deviation of pulse and breathing rate from
  that baseline, smoothed into one calm↔spiked meter.
- **Breathing ring:** an on-screen ring expands/contracts at your
  *measured* breathing rate.
- **Timeline:** pulse is sampled at 1 Hz in tab memory; at the end you
  get a chart with your baseline marked and the three highest 10-second
  windows flagged as "rehearse this part."

## Setup

Requirements: Node.js 20+, a webcam, and a free Presage API key.

```bash
# 1. Get a key (no credit card): register at
#    https://physiology.presagetech.com
#    Challenge participants: Upgrade to Premium + promo code
#    PRESAGEDEV26 = 2 free months of Premium (3,000 credits/mo).

# 2. Install (the SDK is a large download — all platforms, ~380 MB)
npm install

# 3. Configure
cp .env.example .env   # then paste your key into SMARTSPECTRA_API_KEY

# 4. Run
npm start              # http://127.0.0.1:8080
```

No key yet? `npm run demo` starts a clearly-labelled **MOCK mode** with
synthetic signals through the same WebSocket path, so you can explore
the UI. A real session requires the key (and a face in front of the
camera).

You can also measure a recorded clip instead of the live camera:
set `SAMPLE_VIDEO=/path/to/clip.mp4` in `.env` (uses the SDK's
`useFile()` input).

## Consent & data handling

- The camera starts only after an explicit in-app consent checkbox.
- Server binds to `127.0.0.1`; nothing is exposed on your network.
- Camera images and video are processed on-device and are never
  recorded or sent anywhere by this app; the UI shows no camera preview.
  Session samples exist only in the browser tab's memory and are
  deleted when the tab closes.
- The SmartSpectra SDK does, however, automatically send derived
  measurements (such as pulse, breathing rate and HRV) with session
  identifiers to Presage to generate AI Insights, which cannot be
  disabled; Presage shares those measurements and any prompt text with
  Anthropic for that purpose and retains Insights requests and responses
  while the developer account is active (deleted within 60 days after
  account closure). This app sets `enableTelemetry: false`, which does
  not disable authentication, model delivery, or Insights.
- The API key is read from `.env` (gitignored) and held only in the
  server process memory.

## Layout

```
server.js          SDK session + static server + WebSocket bridge
public/index.html  consent gate, live view, summary view
public/app.js      baseline/composure logic, timeline chart
public/style.css
.env.example       SMARTSPECTRA_API_KEY, SAMPLE_VIDEO, PORT
```

MIT licensed.

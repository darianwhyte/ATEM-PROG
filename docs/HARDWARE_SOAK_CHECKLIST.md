# ATEM-PROG Hardware Soak & Release Packaging Guide

Run this checklist on the `testing` branch before merging a release to `main`.

## 1. Automated Pre-Flight (Offline)
Run all three verification suites from the repo root:
```powershell
node tests/run-tests.js
node tests/run-browser-tests.js
node tests/soak.js --duration=60
```
Verify:
- `GET /api/health` stays `200 OK` throughout the soak loop.
- Zero `pending` timeouts when Studio is connected, zero passive Remote cross-routing, and stable `rssMb` / `heapUsedMb`.

## 2. Live ATEM & Companion Hardware Soak Checklist
Start the service with `Launch-ATEM-PROG.bat` (or `node bridge/server.js`) and connect to a real ATEM switcher:

- [ ] **Discovery & Connect**: mDNS scan finds the switcher cleanly, or manual IP connects cleanly and pulls full profile/labels/macros.
- [ ] **Health Telemetry**: Open Launcher UI (`http://127.0.0.1:8993/launcher.html`) and verify **Bridge Health & Soak Telemetry** updates Studio WS, SSE, OSC Targets, Actions OK/Rej, and RSS memory.
- [ ] **Switcher & 2-Way Tally**: Perform rapid CUT, AUTO, T-Bar scrub, SuperSource preset animate, DSK toggle, and Aux changes. Confirm hardware tally echoes cleanly with no bounce.
- [ ] **Audio Mixer & 15Hz Meters**: Open **Audio** tab, adjust Fairlight/Classic channel faders & `ON` / `AFV` / `OFF`, enable **Hardware Meters**, verify live VU bars and **↺ Reset Peaks**, then disable meters cleanly.
- [ ] **Broadcast GFX & Cue Stack**:
  - [ ] Fire cues via **Cue Stack** (`▶ GO` with mixed Switcher + GFX + Timer + Wait actions).
  - [ ] Confirm separated Webpage Outputs (`?out=program` and `?out=foldback`) stay responsive and 1Hz timer updates reach `remote.html` without stealing focus from message inputs.
- [ ] **Two-Way Companion & OSC API**:
  - [ ] Poll `GET /api/variables` and subscribe to `GET /api/events` (SSE) — confirm immediate `snapshot` and live `diff` / `removed` frames.
  - [ ] Register Companion/TouchOSC UDP target (`ATEM_OSC_FEEDBACK=127.0.0.1:12321` or **Connections → Pro Integrations → Outbound OSC Feedback Targets**) and verify live tally + GFX + Cue Stack + Audio OSC packets.
- [ ] **Disconnect & Reconnect Recovery**: Unplug Ethernet (or power-cycle switcher), wait 10s, reconnect, and verify `/api/health` recovers cleanly and resyncs state without restarting Node.

## 3. Portable Release Packaging
Build a clean distributable ZIP under `dist/` (automatically excludes `.git/`, `tests/`, `.vscode/`, and the ATEM SDK PDF):
```powershell
# Standard release (runs tests/soak first; installs bridge npm deps on first launch)
powershell -ExecutionPolicy Bypass -File scripts/package-release.ps1

# Fully offline / air-gapped USB bundle (includes bridge/node_modules)
powershell -ExecutionPolicy Bypass -File scripts/package-release.ps1 -IncludeNodeModules
```

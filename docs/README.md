# ATEM-PROG Documentation

Welcome to the **ATEM-PROG** engineering and operator documentation.  
ATEM-PROG is a zero-build, vanilla JavaScript + HTML5 Canvas virtual **Blackmagic Design ATEM** broadcast switcher studio, show pre-programmer, Broadcast GFX engine, Run-of-Show cue caller, audio mixer, Ethernet hardware controller, Two-Way Companion/OSC server, and LAN touch remote.

---

## Documentation Map

| Guide | What It Covers |
|---|---|
| **[Codebase & Script Reference Guide](CODEBASE_GUIDE.md)** | Full script-by-script catalog, exact load/import graph, 5 end-to-end call-flow walkthroughs, and contributor recipes for adding actions, feedback variables, and views. |
| **[1. Architecture & Core Engine](ARCHITECTURE.md)** | Script tiers (classic globals + native ES Modules), global `state` schema, `AtemActions` + domain engines (`SwitcherEngine`, `GfxEngine`, `CueStackEngine`, `AudioMixerEngine`), Canvas 2D compositor, Undo/Redo, and `.atemprog.json` show files. |
| **[2. Switcher Console & Compose Studio](SWITCHER_AND_COMPOSE.md)** | Modular 24-column 2D grid Switcher console, Layout Lock, S/M/L scaling, `★ Custom` Multi-M/E desk, Multi-Target Gang transitions, Destination Source Bus with virtual PVW staging, Bus Filter Pages, Saved Layout Presets, and Compose Studio keyer/SuperSource/DSK editing. |
| **[3. Routing, Bus Mapping, Macros & XML](ROUTING_MACROS_AND_XML.md)** | Cascade routing rules, Constellation ATEM 10.2 Bus Follow & Source Substitution, MultiViewer editor, Media Pool stills & clips, Macro Engine / Recorder / Sandbox Player, Show Templates, Blackmagic ATEM 1.5 XML import/export, and Patch Sheet generator. |
| **[4. Hardware Bridge, Touch Remote & Two-Way API](BRIDGE_AND_REMOTE.md)** | `bridge/server.js`, mDNS discovery, Live Sync & echo guard, Fairlight/Classic audio & 15Hz meters, Companion REST + SSE (`/api/variables`, `/api/events`) + 2-way UDP OSC, `remote.html`, and automated CLI/E2E/Soak tests. |
| **[5. Hardware Soak & Release Packaging Checklist](HARDWARE_SOAK_CHECKLIST.md)** | Pre-flight verification commands, real-ATEM hardware soak test checklist, and `scripts/package-release.ps1` ZIP packaging instructions. |

---

## Quick Start

### Option A — Offline Studio Only (No Node Required)
Open `ATEM-PROG.html` directly in Chromium/Edge/Firefox/Safari for offline show editing.  
Live ATEM hardware, bridge controls, and the browser test suite require the local service because they use ES modules and a WebSocket connection. Launch through `Launch-ATEM-PROG.command` or `ATEM-PROG.app` on macOS, or `Launch-ATEM-PROG.bat` / `ATEM-PROG.exe` on Windows.

### Option B — Full Studio + Live ATEM Hardware Bridge + LAN Remote + Companion/OSC API
Launch on **Windows** (`Launch-ATEM-PROG.bat` or `ATEM-PROG.exe`), **macOS** (`Launch-ATEM-PROG.command` or `ATEM-PROG.app`), or manually run `node bridge/server.js`.

Default HTTP / WebSocket endpoints on port `8993`:
- Studio Web UI: `http://127.0.0.1:8993/` (`ATEM-PROG.html`)
- Service Launcher & Health Dashboard: `http://127.0.0.1:8993/launcher.html`
- Live Broadcast GFX Output: `http://127.0.0.1:8993/gfx` (`?out=program`, `?out=foldback`, etc.)
- Tablet / Phone Touch Remote: `http://<your-lan-ip>:8993/remote.html`
- Companion Variables & SSE Feed: `GET /api/variables`, `GET /api/events`, `POST /api/action`, `GET /api/health`
- Browser E2E Test Runner: `http://127.0.0.1:8993/tests.html`

---

## Automated Verification Summary

| Command | Suite |
|---|---|
| `node tests/run-tests.js` | Node CLI suite: 32 Engine/XML/Storage checks (1 browser-only skip), ATEM 10.2 binary parser, and Bridge/OSC/Feedback/Audio/Health unit tests. |
| `node tests/run-browser-tests.js` | Headless Edge/Chrome CDP runner executing `tests.html`: 67 Engine, `DOMParser` XML round-trip, DOM/Canvas UI, GFX, Cue Stack, Audio, and `remote.html` E2E tests. |
| `node tests/soak.js --duration=60` | Spawned bridge stress test exercising Studio WS, Remote isolation, SSE `diff` streaming, UDP OSC feedback, correlated `200`/`400` actions, and memory stability. |

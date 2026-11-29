# ATEM-PROG Codebase & Script Reference Guide

This guide explains **how ATEM-PROG works under the hood**, how every script is organized, who calls whom, and how data flows from UI clicks and external APIs down to hardware UDP packets and back.

---

## 1. Architectural Mental Model

ATEM-PROG has **zero build step** (no Vite/Webpack/TypeScript compile step). It runs directly from plain HTML, CSS, and JavaScript using two intentionally bridged loading styles:

1. **Classic Global Scripts (`<script src="...">`):**
   Core hardware specs (`profiles.js`), the single mutable `state` tree (`state.js`), source/cascade rules (`sources.js`), the Blackmagic XML codec (`atem-xml.js`), coordinate helpers (`layout.js`), the core switcher engine (`engine.js`), Undo/Redo (`history.js`), persistence (`storage.js`), macros (`macro*.js`), and `AppUI` (`ui/app-shell.js`). Classic scripts attach their APIs directly onto top-level `const` globals (which also makes them trivial to load in Node CLI tests via `vm` or `fs` sandboxes).
2. **Native ES Modules (`<script type="module" src="...">`):**
   Newer subsystems (`js/core/actions.js`, `js/atem-bridge.js`, `js/canvas-renderer.js`, `js/gfx/*`, `js/cuestack/*`, `js/audio/*`, `js/switcher/*`, `js/compose/*`, `js/overlays/*`, and modular `js/ui/view-*.js`) use clean `import`/`export` boundaries AND assign `window.<ModuleName> = ...` on boot so classic scripts, HTML harnesses, and E2E tests can interact uniformly.

**Single Source of Truth Rule:**
All runtime state lives inside `state` (`js/state.js`). UI views never poke Switcher/GFX/Cue/Audio internals directly — external callers (`remote.html`, Companion HTTP, UDP OSC, Cue Stack, Switcher Console shortcuts) funnel through `AtemActions.dispatch()` (`js/core/actions.js`), which delegates to the validated domain engines (`SwitcherEngine`, `GfxEngine`, `CueStackEngine`, `AudioMixerEngine`).

---

## 2. Core Data & Call-Flow Walkthroughs

### Flow 1 — Studio Boot & Hydration (`ATEM-PROG.html` → `app-shell.js`)
1. `ATEM-PROG.html` loads `style.css` (`@import`s `css/*.css`), then scripts in strict bottom-up order:
   `profiles.js` → `state.js` → `sources.js` → `atem-xml.js` → `layout.js` → `engine/ss-animator.js` → `engine/stream-rec.js` → `engine.js` → `history.js` → `storage.js` → `templates.js` → `live-video.js` → `canvas-renderer.js` → `popout.js` → `core/actions.js` → `atem-bridge.js` → `macro*.js` → `import.js`/`export.js`/`patch-sheet.js` → `view-*` → `overlays.js` → `app-shell.js`.
2. `AppUI.boot()` runs:
   - Loads theme & Pro Mode flag from `localStorage`.
   - Calls `buildSources()` & `initialiseResources()`.
   - Calls `StateStorage.restoreConfigSync()` (`localStorage` key `atem_prog_state_v1`) synchronously before first paint, then asynchronously hydrates binary stills/clips/thumbnails from IndexedDB (`restoreBinaryAssets()`).
   - Initializes `HistoryManager.init()`, `StateStorage.init()`, and `AtemBridge.init()` (which opens a WebSocket back to `bridge/server.js` when served over HTTP/HTTPS).
   - Subscribes `AppUI.refresh(reason)` to `SwitcherEngine` and renders the active workspace view.

---

### Flow 2 — UI Switch & 2-Way Hardware Echo Guard

```mermaid
flowchart LR
    UI["Studio UI / View"] -->|"Calls engine setter"| ENG["Engine (Switcher / Audio / GFX)"]
    ENG -->|"Mutates + notify(reason)"| SHELL["AppUI.refresh()"]
    ENG -->|"notify()"| HIST["HistoryManager + StateStorage"]
    ENG -->|"notify()"| OUT["js/bridge/sync-out.js"]
    OUT -->|"markOutboundGuard(key) + sendThrottled"| WS["WebSocket -> bridge/server.js"]
    WS -->|"executeAtemCommand()"| CMD["bridge/atem-commands.js"]
    CMD -->|"atem-connection UDP 9910"| HW["Physical ATEM Switcher"]
    HW -->|"stateChanged / levelChanged"| SNAP["bridge/snapshot.js -> WS 'state'"]
    SNAP --> IN["js/bridge/sync-in.js"]
    IN -->|"Skips keys guarded within 300ms"| ENG
```

- **Why the Echo Guard Exists:** When dragging a T-Bar, SuperSource box, or Audio fader, ATEM hardware echoes intermediate states back over UDP while the user is still dragging. Without echo suppression, older hardware echoes would snap sliders backwards.
- **Two Layers of Protection (`js/atem-bridge.js`):**
  1. `_applyingHardwareEcho = true` inside `sync-in.js` stops outbound subscriptions from re-sending inbound hardware updates back out to the ATEM.
  2. `_recentOutbound.set(key, Date.now())` ignores inbound echoes on that exact resource key (`me:0:pos`, `ss:0:box:0`, `audio:ch:1:gain`, etc.) for **300ms** after an outbound send, while `sendThrottled()` paces continuous streams cleanly using leading + trailing edge timing.

---

### Flow 3 — Two-Way Companion HTTP, SSE & UDP OSC Feedback

```mermaid
sequenceDiagram
    participant Comp as Companion / Script
    participant API as bridge/osc-api.js + server.js
    participant Studio as js/atem-bridge.js (Studio Tab)
    participant Act as AtemActions (actions.js)

    Comp->>API: POST /api/action { type: "me.cut", me: 0 }
    API->>Studio: broadcastToStudioClients({ type: "remoteAction", reqId, action })
    Note over API: Only targets _isStudioClient sockets (ignores remote.html / gfx-output)
    Studio->>Act: AtemActions.dispatch(action)
    Studio-->>API: { cmd: "actionResult", reqId, ok, action, error }
    API-->>Comp: HTTP 200 (ok:true) or 400 (validation error)

    Studio->>API: { cmd: "publishStudioState", studio: buildStudioSummary() }
    API->>API: buildFeedbackVariables() + buildOscFeedbackMap() + diffMaps() + findRemovedKeys()
    API-->>Comp: SSE event: diff (/api/events) + UDP OSC 1.0 packets (ATEM_OSC_FEEDBACK / targets)
```

- All REST write/stream endpoints (`/api/action`, `/api/events`, `/api/osc/targets`, `/api/gfx/data`, `/api/health`) enforce LAN-only callers (`isLocalOrLanRequest()`).
- If no Studio tab is connected (`forwardedClients === 0`), `POST /api/action` returns immediately with `{ ok: true, pending: true, forwardedClients: 0 }` instead of blocking for 400ms.
- `bridge/feedback.js` is zero-dependency pure Node (`encodeOscPacket` implements OSC 1.0 binary framing inverse of `parseOscPacket`).

---

### Flow 4 — Broadcast GFX Dual-Path Architecture (`js/gfx/*`)
- **Path A — `ATEM MP (Static)` (`js/gfx/rasterizer.js`):** Renders cue HTML cleanly into a 1920×1080 canvas, encodes RGBA/PNG, uploads to hardware Media Pool scratch slots (`pingPongSlots`), and orchestrates 1-MP fade-swap or 2-MP ping-pong transitions via DSK/USK.
- **Path B — `Webpage (Dynamic)` (`js/gfx/live-transport.js` → `gfx-output.html`):**
  - Supports multiple independent named outputs (`?out=program`, `?out=foldback`, etc.) and 3 layered channels (`main`, `bug`, `ticker`) stored in `liveSlots["<outputId>:<channelId>"]`.
  - Updates travel simultaneously via local zero-latency `BroadcastChannel("atem_prog_gfx_v1")` and bridge WebSocket (`publishGfxState`).
  - Supports **Partial Refresh** (swaps `[data-gfx-field]` text and transforms in place for live scores/timers without tearing down outer DOM) vs **Full Refresh** (animates out → swaps HTML → animates in).
  - Running timers emit a 1Hz `gfxTick`: `GfxEngine.notify()` skips `HistoryManager` & `StateStorage` writes on ticks, updates local stage readouts, and triggers throttled `AtemBridge.publishStudioStateNow()` so `/api/variables`, SSE diffs, OSC timer feedback, and `remote.html` stay live without stealing input focus.

---

### Flow 5 — Run-of-Show Cue Stack & Hardware Audio Meters
- **Cue Stack (`js/cuestack/engine.js`):** Each cue holds an ordered array of `AtemActions` descriptors plus optional `cue.wait` delays (`ms`). Firing increments `_fireAbortToken` so a rapid next `GO` or `resetShow()` cancels any still-waiting prior cue cleanly.
- **Audio Mixer (`js/audio/engine.js`, `js/ui/view-audio.js`):**
  - Supports **Fairlight** (ATEM Mini / Extreme / Constellation: `faderGain` in hundredths of dB, `balance * 200`, `mixOption` `1=Off / 2=On / 4=AFV`) and **Classic** (`gain` float dB clamped `-100` in JSON snapshots to prevent `-Infinity -> null`, `balance` integer, `0=Off / 1=On / 2=AFV`).
  - Live Fairlight meters stream from `hardwareAtem.on("levelChanged")` (`bridge/server.js`), convert `BigInt` source IDs to strings, coalesce into 66ms (~15Hz) `audioLevels` frames, and update bar CSS heights directly via `ViewAudio.renderLiveMeters()`.

---

## 3. Complete Script-by-Script Catalog

### A. HTML Entrypoints & Native Launchers
| File | Role | Key Exports / Behavior |
|---|---|---|
| `ATEM-PROG.html` | Main Studio UI host | Loads `style.css` and all ordered scripts; boots `AppUI.boot()`. |
| `remote.html` | Standalone LAN Touch Remote | Zero-build single-file tablet/phone controller (`Switch`, `★ Custom`, `Dest / Aux`, `SuperSource`, `DSK`, `GFX`, `Cues`, `Macros`, `Tally`); communicates via bridge WebSocket `studioState` & `remoteAction`. |
| `gfx-output.html` | Browser Source / Foldback output | Receives `gfxState` via `BroadcastChannel`, `postMessage`, or bridge WS; filters by `?out=`, `?bg=`, `?ch=`, `?role=`; runs 250ms clock/timer interpolation. |
| `launcher.html` | Service control & LAN URL dashboard | Polls `/api/status`, displays LAN URLs, mDNS hardware scanner, startup mode selector, **Bridge Health & Soak Telemetry**, and **Copy Diagnostics**. |
| `tests.html` | Interactive in-browser test suite | Runs `AtemTestSuite`, `AtemUiTestSuite`, and `AtemSyncTestSuite` while backing up & restoring user `localStorage` keys. |
| `Launch-ATEM-PROG.bat` / `.command` | OS 1-click launchers | Starts native app or headless `node bridge/server.js` on port `8993` and opens `launcher.html`. |
| `launcher/win/AtemProgLauncher.cs` | Windows system tray & launcher binary | C# WinForms host compiled by `launcher/win/build.bat` into `ATEM-PROG.exe` with no SDK required. |
| `scripts/package-release.ps1` | Release ZIP builder | Runs tests/soak (unless `-SkipTests`), copies clean runtime tree (excluding `.git/`, `tests/`, SDK PDF), and writes `dist/ATEM-PROG-v<ver>.zip`. |

### B. Node.js Hardware & Automation Bridge (`bridge/`)
| File | Role | Called By / Calls |
|---|---|---|
| `bridge/server.js` | HTTP + WebSocket coordinator | Entrypoint (`node bridge/server.js`). Wires static server, `/api/health`, `/api/status`, `/api/discover`, `/api/connect`, `/api/disconnect`, `/api/shutdown`, `wss`, `atem-connection`, raw `meSE/meSS/auSE/auSS` interceptor, 15Hz audio level coalescer, and soak telemetry (`buildHealthPayload`). |
| `bridge/atem-commands.js` | Hardware command executor | Called by `server.js`. Translates Studio WS commands (`setProgram`, `setSSBoxesBatch`, `setAudioChannel`, `pushConfig`, `captureStill`, media/clip uploads, etc.) into `atem-connection` UDP calls. |
| `bridge/snapshot.js` | Hardware state normalizer + codecs | Called by `server.js` & `atem-commands.js`. Builds compact snapshots (`mixEffects`, `superSources`, `busFollowRules`, `streaming`, `recording`, `audio` Fairlight/Classic), RGBA→BMP encoder, and binary macro parser. |
| `bridge/osc-api.js` | Companion REST/SSE + OSC 1.0 server/sender | Called by `server.js`. Handles `/api/state`, `/api/variables`, `/api/events` (SSE), `/api/osc`, `/api/osc/targets`, `/api/gfx/data`, correlated `/api/action`, inbound UDP `startOptionalOscUdpServer`, and outbound `createOscFeedbackSender`. |
| `bridge/feedback.js` | Zero-dep OSC encoder & feedback mapper | Called by `server.js` & `osc-api.js`. Implements `encodeOscPacket`, `buildFeedbackVariables`, `buildOscFeedbackMap`, `diffMaps`, and `findRemovedKeys`. |
| `bridge/discovery.js` | mDNS hardware scanner | Called by `server.js`. Queries `_blackmagic._tcp.local` over `224.0.0.251:5353` for LAN ATEMs. |
| `bridge/bus-mapping.js` | ATEM 10.2 binary parser | Called by `server.js`. Parses raw `meSE`/`meSS`/`auSE`/`auSS` command packets for hardware Bus Follow rules. |

### C. Core Engines, Codecs & State (`js/`)
| File | Type | Responsibility & Key API |
|---|---|---|
| `js/profiles.js` | Classic | Hardware specs for 18+ ATEM models + capability helpers (`getUpstreamKeyersPerME`, `supportsBusMapping`, `getMediaPoolLimits`, `isStreamingRecordingAvailable`). |
| `js/state.js` | Classic | Global `state` tree + constructors (`createMEData`, `createDSK`, `createMultiViewData`, `createDefaultGfxState`, `createDefaultCueStackState`, `createDefaultAudioState`, `createDefaultStreamingState`, `createDefaultRecordingState`), DVE allocator, capability checks. |
| `js/sources.js` | Classic | Builds valid source lists (`buildSources`, `getSourcesForDestination`), enforces cascade/anti-loop rules (`isSourceValidForDestination`), manages 4-char short names (`getSourceShortName`). |
| `js/layout.js` | Classic | Translates between Blackmagic ATEM centered 16:9 units (`x ±16`, `y ±9`) and canvas coordinates. |
| `js/atem-xml.js` | Classic | Converts numeric IDs (`1..40`, `2001..2002`, `3010..3021`, `6000..6001`, `10010+`), RGB↔ATEM HSL, masks, crops, and video modes (`atemNumericToSourceId`, `sourceIdToAtemNumeric`, `rgbToHsl`). |
| `js/engine.js` | Classic | Headless `SwitcherEngine` pub/sub core: M/E PGM/PVW, Cut/Auto/T-Bar/FTB/PrevTrans, USK/DSK/SS/Aux setters, Bus Follow propagation, and Media Player slots. |
| `js/engine/ss-animator.js` | Classic | Smooth interpolation animator (`animateSuperSourceTo`, `commitSuperSourceState`) driving Compose transitions & live SuperSource bridge streams. |
| `js/engine/stream-rec.js` | Classic | Simulated & synced Streaming/Recording clock tick engine attached to `SwitcherEngine`. |
| `js/core/actions.js` | ESM | `AtemActions` unified command gateway (`dispatch`, `dispatchOsc`, `parseOscPath`, `listActions`) across Switcher, GFX, Cue Stack, and Audio. |
| `js/history.js` | Classic | `HistoryManager`: compact blob-free JSON snapshots (`captureCompactState`, `applyCompactState`), debounced drag coalescing (`scheduleCommit`), synchronous checkpoints (`checkpoint`), 50-deep `undo()`/`redo()`. |
| `js/storage.js` | Classic | `StateStorage`: debounced `localStorage` autosave (`atem_prog_state_v1`), 150 MB IndexedDB asset store (`atem_prog_assets_v1`), and Portable Show File `.atemprog.json` export/import with rollback. |
| `js/templates.js` | Classic | `ShowTemplates`: built-in/custom SuperSource presets, Bus Follow broadcast recipes, and Show Templates. |
| `js/macro.js` | Classic | `MacroEngine`: 100-slot macro storage, XML op execution, hardware catalog filtering, impact badge classifier (`LIVE`/`PVW`/`EMPTY`), including GFX macro ops. |
| `js/record-macro.js` | Classic | `MacroRecorder`: live recording, record-append splicing, and Granular Macro Snapshot generator. |
| `js/playback-macro.js` | Classic | `MacroPlayer`: async Sandbox (isolated cloned state + step debugger) and Live macro playback. |
| `js/import.js` / `js/export.js` | Classic | Official Blackmagic ATEM 1.5 XML show importer (`ImportManager`) and exporter + ZIP packager (`ExportManager`). |
| `js/patch-sheet.js` | Classic | Printable HTML & CSV engineering patch sheet generator. |

### D. Bridge Client, Compositor & Feature Engines (`js/bridge/`, `js/renderer/`, `js/gfx/`, `js/cuestack/`, `js/audio/`)
| File | Type | Responsibility |
|---|---|---|
| `js/atem-bridge.js` | ESM | Coordinator for WebSocket lifecycle, `getStatus()`, `sendAudioCommand()`, OSC target management (`addOscTarget`/`removeOscTarget`/`syncOscFeedbackNow`), `reqId`→`actionResult` acks, and mock transport test hooks (`_attachMockTransport`). |
| `js/bridge/sync-in.js` | ESM | Normalizes inbound hardware snapshots & macro lists into `state`, applying profile matching and `_recentOutbound` echo guards. |
| `js/bridge/sync-out.js` | ESM | Subscribes to `SwitcherEngine` and pushes throttled hardware commands + Media Pool PNG/video frame uploads to `bridge/server.js`. |
| `js/bridge/remote-summary.js` | ESM | Builds lightweight `studioState` (`buildStudioSummary`) for `remote.html` and `/api/variables`, and routes inbound `remoteAction`/`oscAction` to `AtemActions`. |
| `js/canvas-renderer.js` | ESM | HTML5 Canvas 2D broadcast rasterizer (`CanvasRenderer`) + scratch canvas pool + recursive cycle guard. |
| `js/renderer/transitions.js` | ESM | Mix, Dip, Wipe geometry, DVE squeeze/push effects, and Fade-to-Black renderers. |
| `js/renderer/keyers.js` | ESM | Luma, Linear (fill+key matte), Chroma keyer, Pattern, and USK/DSK mask renderers. |
| `js/renderer/media-clips.js` | ESM | Live Media Player clip playback (`syncLiveMediaClips`, `controlMediaClip`). |
| `js/live-video.js` / `js/popout.js` | Classic | USB/HDMI WebRTC capture card manager + detachable multi-monitor popout windows. |
| `js/gfx/engine.js` | ESM | `GfxEngine`: output/channel slot state (`liveSlots`), cue CRUD, Data Lists, stage timer tick loop, JSON data feeds, custom template management. |
| `js/gfx/templates.js` | ESM | 11 built-in HTML templates (`lower-third`, `agenda-overlay`, `countdown-timer`, `scoreboard`, etc.), custom Visual/HTML/CSS sanitization, position transforms, and `HH:MM:SS` timer math. |
| `js/gfx/live-transport.js` | ESM | Broadcasts `gfxState` via `BroadcastChannel` + bridge WS and builds separable output URLs. |
| `js/gfx/rasterizer.js` | ESM | Rasterizes cues to Media Pool stills and executes Path A 1-MP/2-MP hardware swaps. |
| `js/gfx/studio-rundown.js` / `studio-designer.js` | ESM | Modular UI helpers for `ViewGfx` (cue rundown panel, data list editor, Visual + HTML/CSS designer). |
| `js/cuestack/engine.js` | ESM | `CueStackEngine`: ordered rundown cues, `go`/`next`/`prev`/`fire`/`standby`/`resetShow`, async `cue.wait`, look capture, JSON import/export. |
| `js/audio/engine.js` | ESM | `AudioMixerEngine`: Fairlight & Classic audio state, dB curve math, hardware sync, and zero-rebuild `applyLiveLevels()`. |

### E. Studio UI Views, Panels & Stylesheets
- **Workspace Shell & Routing:** [`js/ui/app-shell.js`](../js/ui/app-shell.js) (`AppUI`: topbar nav, view switching, scroll preservation, shortcuts, theme & Pro Mode toggles) and [`js/ui/overlays.js`](../js/ui/overlays.js) delegating to [`js/overlays/bridge-drawer.js`](../js/overlays/bridge-drawer.js), [`capture-drawer.js`](../js/overlays/capture-drawer.js), [`stream-rec-drawer.js`](../js/overlays/stream-rec-drawer.js), [`project-modals.js`](../js/overlays/project-modals.js), and [`macro-modal.js`](../js/overlays/macro-modal.js).
- **Views:** `view-start.js`, `view-switcher.js` (+ `js/switcher/layout.js`, `panels.js`, `destinations.js`, `grid-ui.js`), `view-compose.js` (+ `js/compose/stage.js`, `inspector.js`), `view-gfx.js`, `view-cuestack.js`, `view-audio.js`, `view-routing.js`, `view-macros.js`, `view-media.js`.
- **Styles:** [`style.css`](../style.css) imports modular per-view CSS in `css/base.css`, `css/views.css`, `css/switcher.css`, `css/compose.css`, `css/gfx.css`, `css/cuestack.css`, `css/audio.css`, and `css/overlays.css`.

### F. Automated Tests (`tests/`)
| File | How Run | Coverage |
|---|---|---|
| `tests/run-tests.js` | `node tests/run-tests.js` | Headless CLI runner executing `tests/engine.test.js` (32 tests), ATEM 10.2 binary parser verification, and `tests/bridge.test.js` (HTTP/WS/OSC/Feedback/Audio/Health). |
| `tests/run-browser-tests.js` | `node tests/run-browser-tests.js` | Launches headless Edge/Chrome CDP against `tests.html`, running `engine.test.js` (including native `DOMParser` XML round-trip), `ui.test.js`, and `sync.test.js` (67 tests). |
| `tests/soak.js` | `node tests/soak.js --duration=60` | Spawns live `bridge/server.js`, runs concurrent Studio WS, Remote WS, SSE `/api/events`, UDP OSC feedback, correlated `200`/`400` actions, and checks RSS/heap memory. |

---

## 4. Common Extension Recipes

- **Add a new controllable action + OSC route:**
  1. Add handler `"domain.verb"(a)` in `HANDLERS` and path rule in `parseOscPath()` inside `js/core/actions.js`.
  2. Document the OSC example string in `OSC_EXAMPLES` inside `bridge/osc-api.js`.
  3. Add unit/E2E assertions in `tests/ui.test.js` and `tests/bridge.test.js`.
- **Add a new live Companion variable / OSC feedback address:**
  1. Expose the compact field in `buildStudioSummary()` (`js/bridge/remote-summary.js`).
  2. Flatten it inside `buildFeedbackVariables()` and `buildOscFeedbackMap()` (`bridge/feedback.js`). SSE diffs, removed-key detection, and UDP OSC delta pushes happen automatically!
- **Add a new Studio workspace tab:**
  1. Add `css/<name>.css` + `@import` in `style.css`.
  2. Add `<script type="module" src="js/ui/view-<name>.js">` to both `ATEM-PROG.html` and `tests.html`.
  3. Register `<name>` in `navigate()`, `tabs`, `renderActiveView()`, and `snapshotScrollState()` inside `js/ui/app-shell.js`.

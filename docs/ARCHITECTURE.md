# 1. Programming Architecture & Core Engine

ATEM-PROG uses a **zero-build hybrid architecture** combining ordered classic IIFE scripts and native browser ES Modules (`<script type="module">` that also bind to `window.*` globals). The live bridge and browser test suite require `http://` because they use ES modules and WebSockets; opening the HTML directly via `file://` is only suitable for offline show editing. Core engine modules also run headlessly inside Node.js (`tests/run-tests.js`) and in Chromium/Edge/Safari.

---

## Architectural Layers

```mermaid
flowchart TD
    UI["Studio Views (js/ui/view-*.js, app-shell.js, overlays.js)"]
    Remote["LAN Touch Remote (remote.html)"]
    Comp["Companion / OSC (POST /api/action, UDP 8994)"]
    Bridge["Hardware Bridge (js/atem-bridge.js <-> bridge/server.js + feedback.js)"]
    Actions["Unified Action Gateway (js/core/actions.js · AtemActions)"]

    Engine["SwitcherEngine (js/engine.js)"]
    Domain["Domain Engines (GfxEngine · CueStackEngine · AudioMixerEngine)"]
    State["Global State Tree (js/state.js) + Profiles/Sources"]
    Render["HTML5 Canvas 2D Compositor (js/canvas-renderer.js + js/renderer/*)"]
    Persist["HistoryManager (js/history.js) + StateStorage (js/storage.js)"]
    Macros["MacroEngine / Recorder / Player (js/macro*.js)"]
    XML["Blackmagic XML Codec (js/atem-xml.js, import.js, export.js)"]

    UI -->|"UI gestures"| Engine
    UI -->|"GFX / Cues / Audio"| Domain
    Remote -->|"remoteAction"| Bridge
    Comp -->|"action / oscAction (reqId ack)"| Bridge
    Bridge -->|"handleIncomingRemoteAction / OscAction"| Actions
    Actions -->|"Validated dispatch"| Engine
    Actions -->|"Validated dispatch"| Domain
    Engine -->|"Mutates"| State
    Domain -->|"Mutates"| State
    Engine -->|"Pub/Sub notify()"| UI
    Engine -->|"Pub/Sub"| Persist
    Engine -->|"Pub/Sub"| Bridge
    Domain -->|"scheduleCommit / save / publishStudioStateNow"| Persist
    Domain -->|"publishStudioStateNow"| Bridge
    Engine -->|"Logs ops if recording"| Macros
    UI -->|"Draws canvases"| Render
    Render -->|"Reads"| State
    XML <-->|"Import / Export"| State
```

---

## Script Load Order (`ATEM-PROG.html`)

Scripts load in four clean tiers so lower layers never depend on UI views (matching `tests.html` load order):

1. **Core State, Specs & Headless Engine:**
   `profiles.js` → `state.js` → `sources.js` → `atem-xml.js` → `layout.js` → `engine/ss-animator.js` → `engine/stream-rec.js` → `engine.js` → `history.js` → `storage.js` → `templates.js`
2. **Real-Time Video, Rendering, Action Gateway & Bridge:**
   `live-video.js` → `canvas-renderer.js` *(ESM)* → `popout.js` → `core/actions.js` *(ESM)* → `atem-bridge.js` *(ESM)*
3. **Macros, XML Import/Export & Documentation Outputs:**
   `macro.js` → `record-macro.js` → `playback-macro.js` → `import.js` → `export.js` → `patch-sheet.js`
4. **Workspace Views, Feature Engines & Shell:**
   `view-start.js` → `view-switcher.js` *(ESM)* → `view-compose.js` *(ESM)* → `gfx/engine.js` *(ESM)* → `view-gfx.js` *(ESM)* → `cuestack/engine.js` *(ESM)* → `view-cuestack.js` *(ESM)* → `audio/engine.js` *(ESM)* → `view-audio.js` *(ESM)* → `view-routing.js` → `view-macros.js` → `view-media.js` → `overlays.js` *(ESM)* → `app-shell.js`

---

## Global State Model (`js/state.js`)

A single mutable `state` object holds the entire virtual switcher and show configuration so Undo/Redo, `localStorage` autosave, `.atemprog.json` export, and Companion/Remote state snapshots operate on one canonical structure:

- `projectName`, `deviceProfile`, `canvas: { width, height, frameRate }`
- `workspaces`: Fixed array of 6 workspace slots — **4 M/Es** (`id: 0..3`) and **2 SuperSources** (`id: 4..5`), gated by `isWorkspaceAvailable(ws)`.
- `dsks`: 4 Downstream Keyers (`createDSK(0..3)`), gated by `profile.downstreamKeyers`.
- `inputs` / `outputs`: Input labels/shortNames/thumbnails and Aux output routes/labels.
- `media` & `mediaPlayers`: Stills/video clips (object URLs backed by IndexedDB) and 4 Media Player slots.
- `multiViews`: 4 MultiViewer layouts (`layout`, `swapPvwPgm`, `safeArea`, `vuMeters`, `windows[16]`).
- `macros`: 100-slot macro array (`0..99`).
- `busFollowRules`, `customSSPresets`, `customBusPages`: Constellation 10.2 Bus Follow rules, user SuperSource layouts, and Source Bus filter pages.
- `gfx`: Broadcast GFX Studio state. Existing cue IDs remain the canonical persisted identity; GfxEngine overlays `designInstanceId`, ordered linked `fieldGroups[]`, staged/applied row indices, channel renderer/routing metadata, and serializable control semantics during initialization. Dynamic fields/timers are browser-only, while fully static instances retain the ATEM prerendered MP path.
- `cueStack`: Ordered Run-of-Show cue list (`activeIndex`, `standbyIndex`, `autoAdvance`, `cues[]` with `AtemActions` lists + `cue.wait`).
- `audio`: Fairlight/Classic mixer state (`system`, `master`, `channels{}` with `gainDb`, `balance`, `mixOption`, live VU levels, `metersActive`).
- `streaming` & `recording`: Stream service/bitrate/status/duration and recording filename/ISO/disk/duration metadata.

---

## GFX Studio Boundary

The GFX UI has four first-class workflows: **DESIGN** for reusable 1920×1080 visual objects, **CONFIGURE** for one instance's data, runtime fields and timer policy, **OUTPUTS** for output-owned ordered channel/layer composition and delivery metadata, and **OPERATE** for direct record staging, atomic Take/advance, compact Preview/Program status and isolated timer transport. Existing `cue.outputId` / `cue.channelId` state is normalized into each output's ordered `layers[]` without changing cue identities. Channel Take/Out/reset controls are the only GFX actions that may invoke downstream ATEM routing; configuration and composition editing never reroute live hardware.

Remote, Companion and OSC integrations address stable payloads such as `{ type: "gfx.stageRow", designInstanceId, fieldGroupId, row }` and `{ type: "gfx.take", designInstanceId }`. `GfxEngine` continues to expose the legacy cue, `liveSlots`, webpage output and static MP APIs for compatibility.

Custom visual sources are edited in `studio-designer.js` as a draft over the persisted `customTemplates[].elements[]` model. The desktop editor persists object name, visibility, lock, z-order, transform, appearance, project-local image data, and optional runtime metadata. Save/Apply is the engine boundary; dynamic Text/Image fields use stable generated IDs plus display names, while grouped rows and external sources remain Configure concerns. The renderer consumes the same element records, and remote summaries expose runtime metadata without a second editing model.

The editor autosaves on property changes and navigation. Every custom visual/HTML source is linked to a reusable Design instance; built-in sources are detached into editable project copies before modification. The DESIGN surface uses an office-style ribbon, tool rail, layers, 1920×1080 canvas, rulers, safe guides and contextual properties. Multi-selection, marquee, grouped movement, group/ungroup, ticker/text effects and project-local font/image data remain serialized on visual element records.

---

## Hardware Profiles & Capability Gating (`js/profiles.js` & `js/sources.js`)

`profiles` defines real Blackmagic ATEM specs across **Mini**, **SDI**, **Television Studio (TVS)**, and **Constellation** lines. Helpers gate features cleanly:
- `getUpstreamKeyersPerME(profile)` & `getMultiViewerCount(profile)`
- `supportsBusMapping(profile)` (Constellation models only)
- `getMediaPoolLimits(profile)` (`0` video clips on Mini/SDI)
- `isStreamingRecordingAvailable(profile)`
- `isSourceValidForDestination()` (cascade upstream-only M/E rules & self-route loop prevention)

---

## Pub/Sub, High-Frequency Ticks & Focus Safety (`js/ui/app-shell.js`)

- `AppUI.refresh(reason)` routes high-frequency tick reasons (`transitionAutoFrame`, `dskAutoFrame`, `ftbFrame`, `superSourceAnimFrame`, `gfxTransform`, `audioGain`, `audioBalance`, `audioLevels`, slider drags) directly to `renderLiveTick()` (canvas / meter / overlay patch only — **zero DOM teardown**).
- Full view updates coalesce cleanly inside `requestAnimationFrame`, preserve `.scrollTop`/`.scrollLeft` across scrollable lists, and defer DOM rebuilds whenever `isTextFocused()` is active (except `STRUCTURAL_REBUILD_REASONS`).

---

## Undo/Redo, Persistence & Portable Show Files (`js/history.js` & `js/storage.js`)

1. **`HistoryManager` (`js/history.js`):** Serializes compact config JSON (`captureCompactState()`, stripping heavy binary media/thumbnails and volatile meter dB values), coalesces continuous slider drags, and maintains a 50-step Undo/Redo stack covering Switcher, GFX, Cue Stack, and Audio state.
2. **`StateStorage` (`js/storage.js`):** Writes config to `localStorage` (`atem_prog_state_v1`, 800ms debounce + `beforeunload` flush) and binary stills/clips/thumbnails up to 150 MB into IndexedDB (`atem_prog_assets_v1`).
3. **Portable `.atemprog.json`:** Bundles compact config state, layout presets, and optional base64 media/thumbnails with atomic rollback if an import fails.

*(See [Codebase & Script Reference Guide](CODEBASE_GUIDE.md) for the complete file-by-file reference table.)*

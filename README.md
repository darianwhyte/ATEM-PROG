# ATEM-PROG — Broadcast Switcher Programmer & Console

A zero-dependency offline-first virtual **Blackmagic Design ATEM** switcher programmer, visual SuperSource/Keyer studio, live software console, and optional LAN hardware bridge — built with vanilla JavaScript and HTML5 Canvas.

Runs directly from `ATEM-PROG.html` (100% offline, no build step), or via the included **Windows / macOS Companion-style Launcher** for LAN multi-device control (iPads/phones), mDNS ATEM switcher discovery, and 2-way Ethernet hardware sync.

---

## Highlights

- **Start & Setup Wizard**: 1-click Resume, LAN mDNS ATEM discovery (`_blackmagic._tcp.local`), Pull/Push hardware config, XML/ZIP/Folder import, and real-world editable Show Templates (*Blank*, *Hybrid Corporate / Conference*, *Broadcast / Podcast Studio*, *Live Event / HoW*).
- **Modular Switcher Console**: Resizable, movable, hideable panels (`Monitors`, `Source Bus`, `Transition & DSK`, `Aux Outputs`, `Macro Pads`, `Quick Sources`), S/M/L button scaling, strict ATEM cascade routing, inline Dip/Wipe/DVE parameters, manual T-Bar, `PREV TRANS`, `FTB`, and **Custom Source Bus Pages** with `Shift+1`–`Shift+9` hotkeys.
- **Compose (Visual Studio)**: Interactive 16:9 drag/resize/snap canvas for SuperSource 1–2, M/E 1–4 USKs, and DSK 1–4, with visual mini-wireframe **SuperSource Layout Presets**, user-savable custom presets (`+ Save Layout`), Flying Key Keyframes (`A/B/Full`), and a calm 3-tab inspector.
- **Dedicated ATEM 10.2 Bus Mapping**: Pick a Lead M/E, add any Aux Output or secondary M/E as a follower column, toggle **Hide matching (1:1) rows**, or apply 1-click broadcast recipes (*VC Video Mix-Minus*, *Stage Foldback / DSM*, *IMAG Clean*).
- **Media Pool (Stills & Video Clips)**: Drag-and-drop PNG/JPG/WebP stills and MP4/WebM/MOV video clips, pull/push from the connected ATEM, reconcile removed still slots, optional live-hardware sync, 30fps Media Player playback, and local IndexedDB persistence.
- **Macros & Sandbox Debugger**: Record live, append to existing macros, capture switcher snapshots, step through or run macros in an isolated Sandbox preview without touching live outputs, or trigger live via `Alt+1`–`Alt+0` and custom hotkeys.
- **Multi-View 1–4 & USB Capture Slicer**: Configure up to 4 Multi-Views with per-window Safe Area and VU flags, click-to-switch Popout monitors, feed a USB capture card into the live Multi-View grid slicer, and snap input thumbnails in 1 click.
- **Official Blackmagic ATEM 1.5 XML & Patch Sheets**: Full XML Export/Import round-trip plus printable Engineering Patch Sheets (HTML/PDF) and CSV manifests.
- **3 Studio Themes**: Dark Studio, Light Studio, and High Contrast.
- **iPad / Phone Touch Remote**: Served over LAN (`/remote.html`) with large touch buttons, synced Custom Source Bus Pages, Aux routing, DSKs, **GFX**, **Cues**, Macro pads, and full-screen wireless **Camera Tally Lamp** mode.
- **Broadcast GFX Studio (`/gfx`)**: 11 built-in live templates, explicit **Selected Design** and **Composited Output** stage views, clearly labeled output/channel destinations, Data Lists, separable Webpage outputs, ATEM Media Pool static baking, stage timers, Custom Visual + HTML/CSS Designer, and live JSON feeds.
- **Run-of-Show Cue Stack**: Ordered show rundown (`CueStackEngine`) firing combined Switcher, DSK, Aux, SuperSource, Macro, GFX/Timer, Stream/Record, and timed `Wait` steps via `GO / Prev / Next` across Studio, Switcher panel, Touch Remote, and OSC.
- **Basic Audio Mixer & Hardware Feedback**: Clean Fairlight & Classic ATEM audio strips (`ON` / `AFV` / `OFF`, dB faders, balance, Master Follow FTB) with 2-way hardware sync and live ~15Hz VU metering.
- **Two-Way Companion & OSC API**: LAN-guarded `GET /api/variables`, `GET /api/events` (SSE live diffs + removed-key tombstones), correlated `POST /api/action` acks, bidirectional UDP OSC (`ATEM_OSC_PORT` + `ATEM_OSC_FEEDBACK`), and `GET /api/health` soak telemetry.

---

## Quick Start

### Standalone Offline Mode (No Node.js Required)
Simply open **`ATEM-PROG.html`** in Chrome, Edge, Brave, or Safari.

### Windows (Native Taskbar & System Tray App)
1. Install [Node.js LTS](https://nodejs.org).
2. Double-click **`ATEM-PROG.exe`** — starts the local/LAN background service silently, lives in the **Windows System Tray** (bottom-right notification area), and opens a compact native **ATEM-PROG Launcher** window to launch the Web GUI, copy LAN Touch Remote URLs for iPads/phones, or scan/connect to ATEM hardware.
   - Right-click **`ATEM-PROG.exe`** → **Pin to taskbar** to keep it directly on your taskbar (clicking it when minimized to tray reopens the launcher; closing the window minimizes to tray without stopping the service).
   - *(Rebuild from source anytime with zero SDK required via `launcher\win\build.bat`.)*
3. *(Optional)* Double-click **`Create-Dock-Shortcut.bat`** to add a Desktop shortcut for `ATEM-PROG.exe`.

### macOS (Native Dock App)
1. Install [Node.js LTS](https://nodejs.org) (`brew install node`).
2. Double-click **`ATEM-PROG.app`** (launches silently with zero Terminal window) — drag `ATEM-PROG.app` onto your **macOS Dock** to pin it.
   - If Node.js is missing, the app offers to open the official download page or continue in standalone offline mode. Service packages are installed automatically on first launch.
   - Packaged releases include the app's runtime files and copy them into `~/Library/Application Support/ATEM-PROG` on first launch, so Gatekeeper's temporary launch location does not hide them.
   - For a source checkout, keep `ATEM-PROG.app` beside the project files. If macOS translocates it, use `Launch-ATEM-PROG.command` from the project folder or run `xattr -dr com.apple.quarantine "ATEM-PROG.app"` there before relaunching.
   - *(If an archive has stripped executable permissions, run `chmod +x "ATEM-PROG.app/Contents/MacOS/ATEM-PROG" "Launch-ATEM-PROG.command"` once.)*

### iPad / Phone Touch Remote
While the Launcher is running, open the **Remote Access** URL shown in the Launcher (e.g. `http://192.168.1.50:8993/remotes`) on any tablet or phone on the same Wi-Fi/LAN. Enter the LAN token when prompted, then use the hub to open Main Studio, the Touch Remote, or configured GFX outputs with one-click Open, Copy and offline QR controls.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `F1` – `F5` | Switch workspace (`Switcher`, `Compose`, `Routing`, `Macros`, `Media`) |
| `Space` / `Enter` | `CUT` / `AUTO` on active M/E (in Switcher) |
| `Shift+1` – `Shift+9` | Switch / toggle Source Bus filter pages (built-in & custom) |
| `Alt+1` – `Alt+0` | Trigger active bank Macro slots 1–10 |
| `Ctrl/⌘ + Z` / `Y` | Undo / Redo |
| `Esc` | Close open drawer or modal |

---

## Running the Automated Test Suite

- **Node CLI + Bridge Suite:**
  ```bash
  node tests/run-tests.js
  ```
- **Headless Browser E2E Suite (Chrome/Edge CDP + native `DOMParser` XML round-trip):**
  ```bash
  node tests/run-browser-tests.js
  ```
  *(Or open `http://127.0.0.1:8993/tests.html` interactively.)*
- **Automated Bridge Soak Harness:**
  ```bash
  node tests/soak.js --duration=10
  ```
- **Portable Release ZIP Packager (Windows):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts/package-release.ps1
  ```

---

## Documentation
- **[Developer & Codebase Guide (`docs/CODEBASE_GUIDE.md`)](docs/CODEBASE_GUIDE.md)** — Complete script catalog, call flows, and extension recipes
- **[Architecture & Core Engine (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)**
- **[Hardware Bridge, Touch Remote & Two-Way API (`docs/BRIDGE_AND_REMOTE.md`)](docs/BRIDGE_AND_REMOTE.md)**
- **[Hardware Soak & Packaging Checklist (`docs/HARDWARE_SOAK_CHECKLIST.md`)](docs/HARDWARE_SOAK_CHECKLIST.md)**

---

## License

MIT License — see [LICENSE](LICENSE).

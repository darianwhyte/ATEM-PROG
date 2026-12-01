# 4. Hardware ATEM Bridge, Touch Remote & Two-Way API

This guide covers how ATEM-PROG talks to physical ATEM switchers over Ethernet (`UDP 9910`), how external controllers (Bitfocus Companion, TouchOSC, custom scripts) send actions and receive real-time feedback, how `remote.html` connects over LAN, and how automated tests & soak harnesses run.

---

## Local Bridge Server (`bridge/`)

Because browsers cannot send raw **UDP 9910** packets or multicast mDNS probes, the zero-config Node.js bridge (`bridge/server.js`, using only `ws` and `atem-connection`) runs on the host machine (default `http://0.0.0.0:8993`, listening on all interfaces). The native Windows Launcher can bind the server and mDNS discovery to one selected LAN interface instead. The bridge joins the mDNS multicast group on the selected interface (or all available IPv4 interfaces when set to All):

| Module | Responsibility |
|---|---|
| `bridge/server.js` | HTTP server (static assets + `/api/status`, `/api/health`, `/api/auth`, `/api/auth/session`, `/api/discover`, `/api/connect`, `/api/disconnect`, `/api/shutdown`), WebSocket hub (strict same-origin + localhost `null`-origin gate + token auth + admin WS command isolation), `_isStudioClient` routing, 15Hz `audioLevels` coalescer, raw `meSE`/`meSS`/`auSE`/`auSS` packet interceptor, and soak metrics. |
| `bridge/auth.js` | Always-on localhost/RFC-1918 LAN IP checks (`isLocalOrLanRequest`), 12+ character token validation, `HttpOnly; SameSite=Strict` session cookies, and toggleable shared-token authentication (`createBridgeAuth`, ON by default for LAN with localhost auto-trusted). |
| `bridge/atem-commands.js` | Translates Studio WS commands into `atem-connection` SDK calls (`setProgram`, `setSSBoxesBatch` coalescing, `setAudioChannel`/`setAudioMaster`, `pushConfig`, `pullConfig`, `captureStill`, Still/Clip uploads). |
| `bridge/snapshot.js` | Builds compact hardware snapshots (`mixEffects`, `superSources`, `busFollowRules`, `streaming`, `recording`, Fairlight/Classic `audio`, macros, stills/clips) plus BMP & binary macro parsers. |
| `bridge/osc-api.js` | Implements `/api/state`, `/api/variables`, `/api/events` (SSE), `/api/osc`, `/api/osc/targets` (LAN-only, max 16 targets), `/api/gfx/data`, correlated `/api/action`, inbound UDP OSC listener (`ATEM_OSC_PORT`), and `createOscFeedbackSender()`. |
| `bridge/feedback.js` | Zero-dependency OSC 1.0 binary packet encoder (`encodeOscPacket`), Companion flat variable mapper (`buildFeedbackVariables`), canonical OSC address map (`buildOscFeedbackMap`), `diffMaps`, and `findRemovedKeys`. |
| `bridge/discovery.js` | Raw UDP `224.0.0.251:5353` mDNS scanner for `_blackmagic._tcp.local` ATEM switchers. |
| `bridge/bus-mapping.js` | Parses ATEM 10.2 Bus Follow and substitution packets. |

---

## Two-Way Companion, SSE & OSC API

All API routes, WebSocket connections, and outbound OSC targets enforce private/LAN IP boundaries (`isLocalOrLanRequest`) by default, and outbound OSC targets are capped at 16 localhost/RFC-1918 addresses. Hardware/admin actions (`connect`, `disconnect`, `discover`, `addOscTarget`, `removeOscTarget`, `/api/auth` writes) require localhost or an authenticated session.

| Endpoint | Purpose |
|---|---|
| `GET /api/state` | Full nested Studio summary (`studio`) + physical ATEM connection status (`atem`). |
| `GET /api/variables` | Flat Companion-ready dictionary (`atem_connected`, `me1_pgm`, `tally_input1`, `dsk1_onair`, `gfx_*`, `cuestack_*`, `audio_*`). |
| `GET /api/events` | Server-Sent Events (`text/event-stream`): emits initial `event: snapshot`, incremental `event: diff` (changed keys + `removed` deleted keys), `event: status`, and 20s `: keepalive` heartbeats. |
| `GET /api/osc` | Machine-readable list of HTTP/SSE endpoints, active `oscTargets`, and all supported `/atem/*` OSC paths. |
| `GET/POST/DELETE /api/osc/targets` | Register, inspect, or remove outbound UDP OSC feedback targets (`{ host, port, includeTimers }`). Targets must be localhost or private LAN IPs. Also configurable via `ATEM_OSC_FEEDBACK=host:port` (and inbound listener via `ATEM_OSC_PORT=8994`). |
| `POST /api/action` | Accepts canonical `{ type, ... }` actions or `{ osc: "/atem/...", args: [...] }`. Correlates via `reqId` with `_isStudioClient` Studio tabs (`200` on validated success, `400` with reason on rejection, or `{ ok: true, pending: true, forwardedClients: 0 }` when no Studio tab is connected). |
| `GET/POST /api/gfx/data` | External live JSON data feed pushed straight into GFX templates (`type: "gfxDataPush"`). |
| `GET /api/health` | Returns bridge version, uptime, active WS/Studio/SSE/OSC client counts, `soakMetrics`, and `rssMb`/`heapUsedMb`. |
| `GET/POST /api/auth` | Read LAN token auth state (`enabled`, `trustLocalhost`), or toggle/rotate token from localhost (`POST`). |
| `POST /api/auth/session` | Exchange a valid token (`{ token }`, `Bearer`, or `X-ATEM-Token`) for an `HttpOnly; SameSite=Strict` session cookie (`atem_prog_token`), or pass `{ clear: true }` to clear it. |

### LAN Token Authentication (Enabled by Default, Localhost Auto-Trusted)

LAN token authentication is **ON by default** (with `127.0.0.1`/`::1` auto-trusted for seamless host operation) and can be toggled off/on in the Windows Launcher, Web Launcher (`launcher.html`), or Studio **Bridge Drawer** (`bridge-drawer.js`) — or configured via env vars:
- `ATEM_BRIDGE_AUTH=0` — disable LAN token authentication (`1` by default).
- `ATEM_BRIDGE_TOKEN=<secret>` — custom token (minimum 12 characters, no spaces).
- `ATEM_BRIDGE_AUTH_STRICT=1` — also require token authentication on `127.0.0.1`/`::1`.
- `ATEM_OSC_ALLOW_HOSTS=192.168.1.50` — optional IP allowlist for inbound UDP OSC packets on `ATEM_OSC_PORT`.

Authenticated LAN callers can supply the token via `Authorization: Bearer <token>`, `X-ATEM-Token: <token>`, or an `HttpOnly` cookie exchanged via `POST /api/auth/session`. Copied `remote.html` / `/gfx` / Studio LAN URLs use a `#token=...` hash fragment (never sent to HTTP logs) which the page exchanges for a session cookie and strips from the address bar.

### Remote Access Hub (`/remotes`)

Open `http://<host-lan-ip>:8993/remotes` from an iPad, phone, secondary PC, or browser source. The page is publicly served within the existing private-LAN boundary and presents a token prompt when LAN auth is required. A valid token is exchanged for the existing `HttpOnly; SameSite=Strict` session cookie; the fragment is removed from the address bar after use.

The hub lists the Main Studio, Touch Switcher Remote, every configured webpage GFX output, and direct fill/key URL pairs. Each entry provides **Open**, **Copy URL**, and an offline-generated **QR**. The host Launcher and Studio Connections drawer contain the same controls and prefer an externally reachable LAN origin, warning instead of silently sharing `127.0.0.1`.

The QR generator is bundled locally and makes no network requests. Token-bearing links are censored in visible UI; copying or scanning necessarily carries the token fragment into the target page so it can establish a cookie.

---

## Live Sync, Echo Guard & 15Hz Hardware Audio Meters

```mermaid
sequenceDiagram
    participant Remote as remote.html / Companion
    participant Bridge as bridge/server.js
    participant Studio as Studio Tab (atem-bridge.js)
    participant ATEM as Physical ATEM (UDP 9910)

    Remote->>Bridge: POST /api/action or remoteAction
    Bridge->>Studio: Targeted dispatch (reqId) to _isStudioClient
    Studio->>Studio: AtemActions.dispatch() -> Switcher / GFX / Cue / Audio
    Studio-->>Bridge: actionResult (ok / error)
    Studio->>Bridge: publishStudioState + hardware commands (Live Sync ON)
    Bridge->>ATEM: UDP 9910 Command
    ATEM-->>Bridge: levelChanged (BigInt-safe -> 66ms flush) + stateChanged
    Bridge-->>Studio: audioLevels (15Hz) + compact state snapshot
    Bridge-->>Remote: SSE diff + UDP OSC delta packets
```

- `_applyingHardwareEcho` + 300ms `_recentOutbound` key guards (`js/atem-bridge.js`) prevent hardware echoes from fighting active slider/fader drags.
- Fairlight VU meter events (`hardwareAtem.on("levelChanged")`) normalize `BigInt` source IDs to strings and flush at 66ms (~15Hz) directly to `AudioMixerEngine.applyLiveLevels()` → `ViewAudio.renderLiveMeters()`, avoiding DOM teardown.

---

## LAN Touch Remote (`remote.html`)

Served from `http://<host-lan-ip>:8993/remote.html`, supporting:
- **`Switch`**, **`★ Custom` (Multi-M/E Gang)**, **`Dest / Aux` (Virtual PVW + Cut)**, **`SuperSource`**, **`DSK`**, **`GFX`** (separable outputs, data stepping, timer transport, focus-safe speaker message push), **`Cues`** (Run-of-Show `GO / Prev / Next / Reset` + cue cards), **`Macros`**, and **`Tally`**.

---

## Automated Tests & Hardware Soak (`tests/`)

| Suite | Command | What It Verifies |
|---|---|---|
| **Node CLI Engine + Bridge Suite** | `node tests/run-tests.js` | 32 headless engine/XML/macro/storage assertions (1 browser-only `DOMParser` skip), ATEM 10.2 binary parser, and `tests/bridge.test.js` (HTTP/OSC/SSE/UDP/Feedback/Audio/Health). |
| **Headless Browser E2E Suite** | `node tests/run-browser-tests.js` | Edge/Chrome CDP against `tests.html`: 67 tests covering Engine + native `DOMParser` XML round-trip, Switcher Grid, Compose, GFX Stage 1–3, Cue Stack, Audio Mixer, `AtemActions`/`AtemBridge`, and `remote.html` iframes. |
| **Automated Bridge Soak Harness** | `node tests/soak.js --duration=60` | Spawns an isolated `bridge/server.js`, runs continuous Studio WS state cycles, SSE diffs, UDP OSC packets, correlated `200`/`400` acks, Remote isolation, and checks RSS/heap growth. |

See [Hardware Soak & Release Checklist](HARDWARE_SOAK_CHECKLIST.md) for pre-flight and live hardware verification steps.

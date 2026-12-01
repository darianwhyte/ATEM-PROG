// =========================================================================
// ATEM ETHERNET BRIDGE CLIENT (js/atem-bridge.js)
// Owner: browser bridge orchestration. Manages the Studio WebSocket, inbound/outbound sync modules, action acknowledgements, OSC targets, and audio-meter transport.
// Exports/entry points: `AtemBridge` (ESM/global) for init/status/connect/pull/push/media/audio/feedback operations and test transport hooks.
// Load: ESM after engine/actions and served over HTTP(S); imports `js/bridge/*`; expects the Node bridge at the current host or configured address.
// State/resources: owns connection/queue/guard state and mutates canonical state only through sync helpers; holds WebSocket and outbound-pacing maps.
// Flow: Studio events are normalized/throttled outbound; bridge snapshots/actions return inbound; echo guards prevent delayed hardware feedback from snapping controls.
// Troubleshoot: inspect `getStatus`, WebSocket URL/ready state, and guard/pacer timestamps first; then trace the corresponding sync-in/sync-out message type.
// =========================================================================

import {
    matchProfileByProduct,
    applyHardwareSnapshot as applyHardwareSnapshotImpl,
    handleIncomingHardwareMacros as handleIncomingHardwareMacrosImpl,
    handleIncomingStill,
    handleIncomingClipPreview
} from "./bridge/sync-in.js";

import {
    uploadMediaToAtem as uploadMediaToAtemImpl,
    pushConfig as pushConfigImpl,
    bindEngineOutboundSync
} from "./bridge/sync-out.js";

import {
    buildStudioSummary,
    handleIncomingRemoteAction as handleIncomingRemoteActionImpl,
    handleIncomingOscAction as handleIncomingOscActionImpl
} from "./bridge/remote-summary.js";

const AtemBridge = (() => {
    const PREFS_KEY = "atem_prog_bridge_v1";
    const DISCOVERY_INTERFACE_KEY = "atem_prog_discovery_interface_v1";
    let ws = null;
    let bridgeUrl = "ws://127.0.0.1:8993";
    let pendingHashToken = "";
    let authConfig = { enabled: true, trustLocalhost: true, tokenConfigured: false, token: "" };
    let atemIp = "192.168.1.240";
    let bridgeOpen = false;
    let atemConnected = false;
    let atemProduct = "";
    let liveSyncEnabled = false;
    let discoveredDevices = [];
    let hardwareStills = [];
    let hardwareClips = [];
    let oscTargets = [];
    let isDiscovering = false;
    let isAtemConnecting = false;
    let _applyingHardwareEcho = false;
    let _pendingDiscoverResolve = null;
    let _pubTimer = null;
    let _subscribed = false;
    const _recentOutbound = new Map();
    const _throttleState = new Map();
    const _lastSentSSBoxes = new Map();
    const _listeners = new Set();
    const pendingStillSaves = [];

    // Two-layer echo guard: mark outbound resource keys for 300ms so delayed UDP
    // hardware state echoes do not snap active faders, T-bars, or SS boxes backwards.
    function markOutboundGuard(key) {
        _recentOutbound.set(key, Date.now());
    }

    function isOutboundGuarded(key, windowMs = 300) {
        const ts = _recentOutbound.get(key);
        if (!ts) return false;
        if ((Date.now() - ts) < windowMs) return true;
        _recentOutbound.delete(key);
        return false;
    }

    // Leading + trailing edge pacer (never starves continuous 60fps animation/drag streams)
    function sendThrottled(key, intervalMs, fn) {
        markOutboundGuard(key);
        const now = Date.now();
        let slot = _throttleState.get(key);
        if (!slot) {
            slot = { lastSent: 0, timer: null, pendingFn: null };
            _throttleState.set(key, slot);
        }
        const elapsed = now - slot.lastSent;
        if (elapsed >= intervalMs && !slot.timer) {
            slot.lastSent = now;
            slot.pendingFn = null;
            try { fn(); } catch (err) { console.error(err); }
            return;
        }
        slot.pendingFn = fn;
        if (!slot.timer) {
            const wait = Math.max(1, intervalMs - elapsed);
            slot.timer = setTimeout(() => {
                slot.timer = null;
                slot.lastSent = Date.now();
                const run = slot.pendingFn;
                slot.pendingFn = null;
                markOutboundGuard(key);
                if (run) {
                    try { run(); } catch (err) { console.error(err); }
                }
            }, wait);
        }
    }

    function cancelThrottled(key) {
        const slot = _throttleState.get(key);
        if (slot) {
            if (slot.timer) clearTimeout(slot.timer);
            _throttleState.delete(key);
        }
    }

    function clearAllThrottles() {
        if (_pubTimer) {
            clearTimeout(_pubTimer);
            _pubTimer = null;
        }
        _throttleState.forEach(slot => {
            if (slot.timer) clearTimeout(slot.timer);
        });
        _throttleState.clear();
        _lastSentSSBoxes.clear();
    }

    function getDefaultBridgeUrl() {
        if (typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:") && location.host) {
            const proto = location.protocol === "https:" ? "wss:" : "ws:";
            return `${proto}//${location.host}`;
        }
        return "ws://127.0.0.1:8993";
    }

    function consumeHashToken() {
        try {
            if (typeof location === "undefined" || !location.hash) return "";
            const rawHash = location.hash.replace(/^#/, "");
            const params = new URLSearchParams(rawHash);
            const hTok = (params.get("token") || "").trim();
            if (!hTok) return "";
            params.delete("token");
            const rem = params.toString();
            const cleanUrl = location.pathname + (location.search || "") + (rem ? `#${rem}` : "");
            if (typeof history !== "undefined" && typeof history.replaceState === "function") {
                history.replaceState(null, "", cleanUrl);
            }
            return hTok;
        } catch {
            return "";
        }
    }

    async function establishSession(token) {
        if (typeof fetch !== "function" || typeof location === "undefined" || (location.protocol !== "http:" && location.protocol !== "https:")) {
            return { ok: true };
        }
        const clean = String(token || "").trim();
        try {
            const resp = await fetch("/api/auth/session", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(clean ? { token: clean } : { clear: true })
            });
            const data = await resp.json().catch(() => ({}));
            return resp.ok ? { ok: true } : { ok: false, error: data?.error || "Invalid bridge access token." };
        } catch (err) {
            return { ok: false, error: err?.message || "Failed to authenticate session." };
        }
    }

    function loadPrefs() {
        bridgeUrl = getDefaultBridgeUrl();
        pendingHashToken = consumeHashToken();
        try {
            const raw = localStorage.getItem(PREFS_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (typeof location !== "undefined" && location.protocol === "file:" && parsed.bridgeUrl) {
                bridgeUrl = parsed.bridgeUrl;
            }
            if (parsed.atemIp) atemIp = parsed.atemIp;
        } catch {}
    }

    function savePrefs() {
        try {
            localStorage.setItem(PREFS_KEY, JSON.stringify({ bridgeUrl, atemIp }));
        } catch {}
    }

    async function setClientToken(token, { reconnect = true } = {}) {
        const res = await establishSession(token);
        if (!res.ok) {
            emit({ error: res.error });
            return res;
        }
        emit();
        if (reconnect) {
            if (ws) {
                try { ws.close?.(); } catch {}
                ws = null;
            }
            bridgeOpen = false;
            await ensureSocket(bridgeUrl);
        }
        return { ok: true };
    }

    function setAuthConfig(cfg = {}) {
        if (!bridgeOpen) {
            emit({ error: "Connect to the local bridge first." });
            return false;
        }
        return send({
            cmd: "setAuthConfig",
            ...(typeof cfg.enabled === "boolean" ? { enabled: cfg.enabled } : {}),
            ...(typeof cfg.trustLocalhost === "boolean" ? { trustLocalhost: cfg.trustLocalhost } : {}),
            ...(typeof cfg.token === "string" && cfg.token.trim() ? { token: cfg.token.trim() } : {}),
            ...(cfg.regenerate === true ? { regenerate: true } : {})
        });
    }

    function emit(extra = {}) {
        const status = getStatus();
        _listeners.forEach(fn => {
            try { fn({ ...status, ...extra }); } catch (err) { console.error(err); }
        });
    }

    function subscribe(fn) {
        if (typeof fn !== "function") return () => {};
        _listeners.add(fn);
        return () => _listeners.delete(fn);
    }

    function getStatus() {
        return {
            bridgeOpen,
            atemConnected,
            atemProduct,
            bridgeUrl,
            atemIp,
            liveSyncEnabled,
            authConfig: { ...authConfig },
            hasClientToken: bridgeOpen,
            discoveredDevices: [...discoveredDevices],
            hardwareStills: hardwareStills.map(s => ({ ...s })),
            hardwareClips: hardwareClips.map(c => ({ ...c })),
            oscTargets: oscTargets.map(t => ({ ...t })),
            isDiscovering,
            atemConnecting: isAtemConnecting
        };
    }

    function send(payload) {
        const isOpen = !!ws && (ws.readyState === 1 || (typeof WebSocket !== "undefined" && ws.readyState === WebSocket.OPEN));
        if (!isOpen) return false;
        try {
            ws.send(JSON.stringify(payload));
            return true;
        } catch {
            return false;
        }
    }

    function notifyUI(reason = "bridge") {
        if (typeof AppUI !== "undefined" && typeof AppUI.refresh === "function") {
            AppUI.refresh(reason);
        }
    }

    function schedulePublishStudioState() {
        if (!bridgeOpen || _pubTimer) return;
        _pubTimer = setTimeout(() => {
            _pubTimer = null;
            if (bridgeOpen) send({ cmd: "publishStudioState", studio: buildStudioSummary() });
        }, 80);
    }

    const syncInCtx = {
        setApplyingFromHardware: (val) => { _applyingHardwareEcho = !!val; },
        isOutboundGuarded,
        isAtemConnected: () => atemConnected,
        getAtemIp: () => atemIp,
        setHardwareMedia: ({ stills, clips }) => {
            if (stills) hardwareStills = stills;
            if (clips) hardwareClips = clips;
        },
        emit,
        notifyUI,
        schedulePublishStudioState,
        send
    };

    const syncOutCtx = {
        isAtemConnected: () => atemConnected,
        isBridgeOpen: () => bridgeOpen,
        isLiveSyncReady: () => liveSyncEnabled && atemConnected && !_applyingHardwareEcho,
        emit,
        send,
        sendThrottled,
        cancelThrottled,
        markOutboundGuard,
        schedulePublishStudioState,
        lastSentSSBoxes: _lastSentSSBoxes
    };

    const applyHardwareSnapshot = (snap, opts) => applyHardwareSnapshotImpl(snap, opts, syncInCtx);
    const handleIncomingHardwareMacros = (list) => handleIncomingHardwareMacrosImpl(list, syncInCtx);
    const uploadMediaToAtem = (opts) => uploadMediaToAtemImpl(opts, syncOutCtx);
    const pushConfig = (sections) => pushConfigImpl(sections, syncOutCtx);
    const handleIncomingRemoteAction = (a) => handleIncomingRemoteActionImpl(a, { schedulePublishStudioState });
    const handleIncomingOscAction = (msg) => handleIncomingOscActionImpl(msg, { schedulePublishStudioState, emit });

    function handleSocketMessage(msg) {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "connecting") {
            isAtemConnecting = true;
            emit();
        } else if (msg.type === "status") {
            atemConnected = !!msg.connected;
            atemProduct = msg.product || "";
            if (msg.ip) atemIp = msg.ip;
            if (atemConnected) isAtemConnecting = false;
            if (atemConnected && state.audio?.metersActive) {
                send({ cmd: "setAudioSendLevels", enabled: true });
            }
            emit(isAtemConnecting ? {} : {
                notice: atemConnected ? `Connected: ${atemProduct}` : "Local bridge ready"
            });
        } else if (msg.type === "discovered") {
            isDiscovering = false;
            discoveredDevices = Array.isArray(msg.devices) ? msg.devices : [];
            if (_pendingDiscoverResolve) {
                const res = _pendingDiscoverResolve;
                _pendingDiscoverResolve = null;
                res(discoveredDevices);
            }
            emit({
                notice: discoveredDevices.length
                    ? `Found ${discoveredDevices.length} ATEM switcher(s) on LAN.`
                    : "No ATEM switchers advertised via mDNS — enter IP manually."
            });
        } else if (msg.type === "fullConfig") {
            applyHardwareSnapshot(msg.snapshot, {
                fullPull: !msg.selective,
                selective: msg.selective || null
            });
        } else if (msg.type === "hardwareMacros") {
            handleIncomingHardwareMacros(msg.macros);
        } else if (msg.type === "pushComplete") {
            emit({ notice: `Pushed ${msg.count || 0} settings to ATEM switcher.` });
        } else if (msg.type === "state" && liveSyncEnabled) {
            applyHardwareSnapshot(msg.snapshot, { fullPull: false });
            // When dispatched via POST /api/action, bridge attaches reqId so we reply with
            // validated AtemActions success/failure (eliminating blind 400ms HTTP waiting).
        } else if (msg.type === "remoteAction" && msg.action) {
            const res = handleIncomingRemoteAction(msg.action);
            if (msg.reqId) {
                send({
                    cmd: "actionResult",
                    reqId: msg.reqId,
                    ok: !!res?.ok,
                    action: res?.action || null,
                    error: res?.error || null
                });
            }
        } else if (msg.type === "oscAction" && msg.address) {
            const res = handleIncomingOscAction(msg);
            if (msg.reqId) {
                send({
                    cmd: "actionResult",
                    reqId: msg.reqId,
                    ok: !!res?.ok,
                    action: res?.action || null,
                    error: res?.error || null
                });
            }
        } else if (msg.type === "oscTargets") {
            oscTargets = Array.isArray(msg.targets) ? msg.targets : [];
            emit();
        } else if (msg.type === "authConfig" && msg.auth) {
            authConfig = {
                enabled: !!msg.auth.enabled,
                trustLocalhost: msg.auth.trustLocalhost !== false,
                tokenConfigured: !!msg.auth.tokenConfigured,
                token: typeof msg.auth.token === "string" ? msg.auth.token : ""
            };
            emit();
        } else if (msg.type === "audioLevels") {
            if (typeof AudioMixerEngine !== "undefined" && typeof AudioMixerEngine.applyLiveLevels === "function") {
                AudioMixerEngine.applyLiveLevels(msg);
            }
        } else if (msg.type === "gfxDataPush" && msg.data) {
            if (typeof GfxEngine !== "undefined" && typeof GfxEngine.applyExternalData === "function") {
                GfxEngine.applyExternalData(msg.data);
            }
        } else if (msg.type === "stillImage") {
            const save = handleIncomingStill(msg, syncInCtx);
            if (save?.then) pendingStillSaves.push(save);
        } else if (msg.type === "clipPreview") {
            handleIncomingClipPreview(msg, syncInCtx);
        } else if (msg.type === "allStillsComplete") {
            const pending = pendingStillSaves.splice(0);
            Promise.all(pending).then(() => {
                const emptySlots = Array.isArray(msg.emptySlots) ? msg.emptySlots.map(Number) : [];
                let removed = 0;
                emptySlots.forEach(slot => {
                    const idx = state.media.findIndex(m => m.kind !== "video" && m.id === slot);
                    if (idx < 0) return;
                    const [item] = state.media.splice(idx, 1);
                    if (item?.url?.startsWith("blob:")) URL.revokeObjectURL(item.url);
                    if (typeof StateStorage !== "undefined") StateStorage.deleteMediaAsset(slot);
                    removed++;
                });
                if (removed) {
                    if (typeof StateStorage !== "undefined") StateStorage.scheduleSave();
                    buildSources();
                    notifyUI("mediaPool");
                }
                emit({
                    notice: msg.count
                        ? `Downloaded ${msg.count} still(s) from ATEM${removed ? ` and removed ${removed} empty-slot copy${removed === 1 ? "" : "ies"}` : ""}.`
                        : (msg.message || "No populated stills found in ATEM Media Pool.")
                });
            }).catch(err => emit({ error: `Media Pool pull failed: ${err?.message || err}` }));
        } else if (msg.type === "allClipsComplete") {
            emit({
                notice: msg.count
                    ? `Downloaded ${msg.count} clip preview(s) from ATEM Media Pool.`
                    : (msg.message || "No populated clips found in ATEM Media Pool.")
            });
        } else if (msg.type === "mediaSyncItem") {
            emit({
                notice: msg.direction === "delete"
                    ? `Cleared ${msg.kind || "media"} slot ${(Number(msg.slot) || 0) + 1} on ATEM.`
                    : `Synced ${msg.kind || "media"} slot ${(Number(msg.slot) || 0) + 1} to ATEM.`
            });
        } else if (msg.type === "scanInputsComplete") {
            emit({ notice: `Captured ${msg.count || 0} input thumbnail(s) via ATEM Program.` });
        } else if (msg.type === "error") {
            isAtemConnecting = false;
            emit({ error: msg.message });
        }
    }

    function ensureSocket(url = bridgeUrl) {
        bridgeUrl = String(url || "ws://127.0.0.1:8993").trim();
        savePrefs();

        return new Promise((resolve) => {
            if (ws && ws.readyState === WebSocket.OPEN) return resolve(true);
            if (ws) {
                try { ws.close(); } catch {}
                ws = null;
            }

            let settled = false;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                resolve(ok);
            };

            let sock;
            try {
                sock = new WebSocket(String(bridgeUrl || "ws://127.0.0.1:8993").trim());
                ws = sock;
            } catch (err) {
                emit({ error: `Invalid bridge URL: ${err.message}` });
                return finish(false);
            }

            sock.addEventListener("open", () => {
                if (sock !== ws) { finish(false); return; }
                bridgeOpen = true;
                send({ cmd: "getOscTargets" });
                emit();
                finish(true);
            });

            sock.addEventListener("message", (ev) => {
                if (sock !== ws) return;
                try {
                    handleSocketMessage(JSON.parse(ev.data));
                } catch {}
            });

            sock.addEventListener("close", () => {
                if (sock !== ws) { finish(false); return; }
                const hadPendingDiscover = !!_pendingDiscoverResolve;
                const wasConnecting = isAtemConnecting;
                bridgeOpen = false;
                atemConnected = false;
                atemProduct = "";
                isAtemConnecting = false;
                isDiscovering = false;
                ws = null;
                if (_pendingDiscoverResolve) {
                    const res = _pendingDiscoverResolve;
                    _pendingDiscoverResolve = null;
                    res([]);
                }
                if (hadPendingDiscover) {
                    emit({ error: "The local bridge disconnected during the network scan. Please try again." });
                } else if (wasConnecting) {
                    emit({ error: "The local bridge disconnected while connecting to the ATEM." });
                } else {
                    emit();
                }
                finish(false);
            });

            sock.addEventListener("error", () => {
                finish(false);
            });
        });
    }

    async function discoverDevices(url = bridgeUrl) {
        isDiscovering = true;
        emit({ notice: "Scanning LAN for Blackmagic ATEM switchers (mDNS)..." });
        const ok = await ensureSocket(url);
        if (!ok) {
            isDiscovering = false;
            emit({ error: "Local bridge offline. Launch via Launch-ATEM-PROG.bat for automatic LAN discovery." });
            return [];
        }
        return new Promise((resolve) => {
            _pendingDiscoverResolve = resolve;
            let interfaceAddress = "";
            try {
                interfaceAddress = localStorage.getItem(DISCOVERY_INTERFACE_KEY) || "";
            } catch {}
            if (!send({
                cmd: "discover",
                timeoutMs: 2200,
                ...(interfaceAddress ? { interfaceAddress } : {})
            })) {
                _pendingDiscoverResolve = null;
                isDiscovering = false;
                emit({ error: "The local bridge disconnected before the scan request was sent. Please try again." });
                resolve([]);
                return;
            }
            setTimeout(() => {
                if (_pendingDiscoverResolve === resolve) {
                    _pendingDiscoverResolve = null;
                    isDiscovering = false;
                    emit();
                    resolve(discoveredDevices);
                }
            }, 3500);
        });
    }

    async function connect(url = bridgeUrl, ip = atemIp) {
        bridgeUrl = String(url || "ws://127.0.0.1:8993").trim();
        atemIp = String(ip || "192.168.1.240").trim();
        savePrefs();

        isAtemConnecting = true;
        emit({ notice: `Connecting to ATEM at ${atemIp}...` });

        const ok = await ensureSocket(bridgeUrl);
        if (!ok) {
            isAtemConnecting = false;
            emit({ error: `Cannot reach local bridge at ${bridgeUrl}. Start ATEM-PROG from its launcher first.` });
            return false;
        }
        if (!send({ cmd: "connect", ip: atemIp })) {
            isAtemConnecting = false;
            emit({ error: "The local bridge disconnected before the connect request was sent. Please try again." });
            return false;
        }
        return true;
    }

    function disconnect() {
        clearAllThrottles();
        if (ws) {
            try { send({ cmd: "disconnect" }); } catch {}
            try { ws.close?.(); } catch {}
            ws = null;
        }
        bridgeOpen = false;
        atemConnected = false;
        atemProduct = "";
        isAtemConnecting = false;
        hardwareStills = [];
        hardwareClips = [];
        emit();
    }

    function pullFullConfig() {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: "Pulling configuration from ATEM..." });
        return send({ cmd: "pullConfig" });
    }

    function pullSelectiveConfig(sections = {}) {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        const configSections = {};
        const cfgKeys = ["inputs", "auxOutputs", "colorGenerators", "dsks", "mixEffects", "superSources", "multiViewers", "busMapping", "streamingRecording", "mediaPlayers"];
        let hasCfg = false;
        cfgKeys.forEach(k => {
            if (sections[k]) {
                configSections[k] = sections[k];
                hasCfg = true;
            }
        });
        if (sections.macros) configSections.macros = true;
        if (hasCfg || sections.macros) {
            emit({ notice: "Pulling selected configuration from ATEM..." });
            send({ cmd: "pullConfig", selective: configSections });
        }
        if (sections.stills) {
            send({
                cmd: "downloadAllStills",
                purpose: "mediaPool",
                ...(Array.isArray(sections.stills) ? { slots: sections.stills } : {})
            });
        }
        if (sections.clips) {
            send({
                cmd: "downloadClips",
                ...(Array.isArray(sections.clips) ? { clipIndices: sections.clips } : {})
            });
        }
        return true;
    }

    function pushFullConfig() {
        return pushConfig({
            inputs: true,
            auxOutputs: true,
            colorGenerators: true,
            mixEffects: true,
            superSources: true,
            dsks: true,
            multiViewers: true
        });
    }

    function setLiveSync(enabled) {
        liveSyncEnabled = !!enabled;
        emit();
    }

    function captureStillToInput(targetInput = 1) {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: `Capturing Program still from ATEM for Input ${targetInput}...` });
        return send({ cmd: "captureStill", purpose: "thumbnail", targetInput: Number(targetInput) || 1, clearTempSlot: true });
    }

    function capturePgmStillToMediaPool() {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: "Capturing Program still to Media Pool..." });
        return send({ cmd: "captureStill", purpose: "mediaPool" });
    }

    function pullStillToMediaPool(slotIndex = 0) {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: `Downloading Media Pool Slot ${slotIndex + 1} from ATEM...` });
        return send({ cmd: "downloadStill", purpose: "mediaPool", slot: Math.max(0, Number(slotIndex) || 0) });
    }

    function pullAllStillsToMediaPool() {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: "Downloading all populated stills from ATEM Media Pool..." });
        return send({ cmd: "downloadAllStills", purpose: "mediaPool" });
    }

    function clearStillFromAtem(slotIndex = 0) {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: `Clearing Media Pool Slot ${slotIndex + 1} on ATEM...` });
        return send({ cmd: "clearMediaPoolStill", slot: Math.max(0, Number(slotIndex) || 0) });
    }

    function scanInputsViaPgm(inputChannels) {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        const profile = getProfile() || {};
        const list = Array.isArray(inputChannels) && inputChannels.length
            ? inputChannels
            : Array.from({ length: Math.min(20, profile.inputs || 4) }, (_, i) => i + 1);
        emit({ notice: `Scanning ${list.length} input(s) via ATEM Program...` });
        return send({ cmd: "scanInputsViaPgm", inputs: list });
    }

    function pullHardwareMacros() {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        emit({ notice: "Downloading macros from ATEM..." });
        return send({ cmd: "pullMacros" });
    }

    function runHardwareMacro(index = 0) {
        if (!atemConnected) {
            emit({ error: "Connect to an ATEM switcher first." });
            return false;
        }
        return send({ cmd: "runMacro", index: Math.max(0, Number(index) || 0) });
    }

    function stopHardwareMacro() {
        if (!atemConnected) return false;
        return send({ cmd: "stopMacro" });
    }

    function ensureEngineSubscription() {
        if (_subscribed || typeof SwitcherEngine === "undefined") return;
        _subscribed = true;
        bindEngineOutboundSync(syncOutCtx);
    }

    async function init() {
        loadPrefs();
        if (typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:")) {
            if (pendingHashToken) {
                const tok = pendingHashToken;
                pendingHashToken = "";
                await establishSession(tok);
            }
            ensureSocket(bridgeUrl).then(ok => {
                if (ok) schedulePublishStudioState();
            }).catch(() => {});
        }
        ensureEngineSubscription();
    }

    function _attachMockTransport(mockWs, { connected = true, liveSync = true, product = "Mock ATEM" } = {}) {
        clearAllThrottles();
        _recentOutbound.clear();
        ws = mockWs;
        bridgeOpen = true;
        atemConnected = !!connected;
        isAtemConnecting = false;
        liveSyncEnabled = !!liveSync;
        atemProduct = product;
        ensureEngineSubscription();
    }

    function _detachMockTransport() {
        clearAllThrottles();
        _recentOutbound.clear();
        ws = null;
        bridgeOpen = false;
        atemConnected = false;
        isAtemConnecting = false;
        liveSyncEnabled = false;
        atemProduct = "";
        hardwareStills = [];
        hardwareClips = [];
        oscTargets = [];
    }

    function addOscTarget({ host, port, label = "", includeTimers = false } = {}) {
        if (!bridgeOpen) {
            emit({ error: "Connect to the local bridge first." });
            return false;
        }
        return send({
            cmd: "addOscTarget",
            target: {
                host: String(host || "").trim(),
                port: Number(port),
                label: String(label || "").trim(),
                includeTimers: !!includeTimers,
                enabled: true
            }
        });
    }

    function removeOscTarget(id) {
        if (!bridgeOpen || !id) return false;
        return send({ cmd: "removeOscTarget", id: String(id) });
    }

    function syncOscFeedbackNow(targetId = null) {
        if (!bridgeOpen) return false;
        return send({ cmd: "syncOscFeedbackNow", targetId: targetId || null });
    }

    // Route Fairlight/Classic audio commands through the same echo-guard & 50ms throttle
    // pacer used by video transitions. Peaks & meter toggles work even if liveSync is off.
    function sendAudioCommand(payload, { throttleKey = null, guardKey = null, alwaysIfConnected = false } = {}) {
        if (!payload || !atemConnected) return false;
        if (!alwaysIfConnected && (!liveSyncEnabled || _applyingHardwareEcho)) return false;
        if (guardKey) markOutboundGuard(guardKey);
        if (throttleKey) {
            markOutboundGuard(throttleKey);
            sendThrottled(throttleKey, 50, () => {
                markOutboundGuard(throttleKey);
                send(payload);
            });
            return true;
        }
        return send(payload);
    }

    return {
        init,
        connect,
        disconnect,
        discoverDevices,
        matchProfileByProduct,
        pullFullConfig,
        pullSelectiveConfig,
        pullHardwareMacros,
        runHardwareMacro,
        stopHardwareMacro,
        applyHardwareSnapshot,
        handleIncomingHardwareMacros,
        pushConfig,
        pushFullConfig,
        uploadMediaToAtem,
        setLiveSync,
        captureStillToInput,
        capturePgmStillToMediaPool,
        pullStillToMediaPool,
        pullAllStillsToMediaPool,
        clearStillFromAtem,
        scanInputsViaPgm,
        buildStudioSummary,
        handleIncomingRemoteAction,
        handleIncomingOscAction,
        addOscTarget,
        removeOscTarget,
        syncOscFeedbackNow,
        setAuthConfig,
        setClientToken,
        sendAudioCommand,
        publishStudioStateNow: schedulePublishStudioState,
        publishGfxState(gfx) {
            if (!bridgeOpen || !gfx) return false;
            return send({ cmd: "publishGfxState", gfx });
        },
        uploadStillRgba(slot, name, rgbaBase64) {
            if (!atemConnected || !rgbaBase64) return false;
            return send({ cmd: "uploadStill", slot: Number(slot) || 0, name: String(name || "GFX").slice(0, 48), description: "", rgbaBase64 });
        },
        getStatus,
        subscribe,
        _attachMockTransport,
        _detachMockTransport,
        _handleMockMessage: handleSocketMessage
    };
})();

export { AtemBridge };
export default AtemBridge;
if (typeof window !== "undefined") {
    window.AtemBridge = AtemBridge;
}

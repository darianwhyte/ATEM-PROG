// =========================================================================
// ATEM-PROG LOCAL HTTP + WEBSOCKET <-> ATEM ETHERNET BRIDGE (bridge/server.js)
// - Thin coordinator wiring:
//   1) Static asset server (ATEM-PROG.html, remote.html, gfx-output.html, launcher.html)
//   2) Companion HTTP / SSE / OSC REST API (delegated to bridge/osc-api.js)
//   3) Launcher Health & Hardware Lifecycle API (/api/health, /api/status, /api/connect)
//   4) WebSocket hub routing:
//      - Tagged Studio tabs (_isStudioClient) <-> Switcher / GFX / Cue / Audio actions
//      - Passive LAN tablets (remote.html) & Browser Sources (gfx-output.html)
//   5) atem-connection UDP 9910 bridge, mDNS discovery & 15Hz Fairlight meter coalescer
// =========================================================================

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { WebSocketServer } = require("ws");
const { Atem } = require("atem-connection");

const { createBusMappingStore } = require("./bus-mapping");
const { discoverBlackmagicDevices } = require("./discovery");
const { buildCompactHardwareSnapshotFor } = require("./snapshot");
const { flushSSBoxesBatch, executeAtemCommand } = require("./atem-commands");
const {
    parseOscPacket,
    parseOscMessages,
    handleCompanionApiRequest,
    startOptionalOscUdpServer,
    createOscFeedbackSender
} = require("./osc-api");
const {
    encodeOscPacket,
    buildFeedbackVariables,
    buildOscFeedbackMap,
    diffMaps,
    findRemovedKeys
} = require("./feedback");

const HOST = process.env.ATEM_BRIDGE_HOST || "0.0.0.0";
const PORT = parseInt(process.env.ATEM_BRIDGE_PORT || "8993", 10);
const BRIDGE_VERSION = (() => {
    try { return require("./package.json").version || "1.0.0"; } catch { return "1.0.0"; }
})();
const APP_ROOT = path.resolve(__dirname, "..");
const STARTED_AT = Date.now();
const serviceLogs = [];
const soakMetrics = {
    wsConnectionsTotal: 0,
    actionsDispatched: 0,
    actionsRejected: 0,
    oscPacketsSent: 0,
    audioLevelFlushes: 0,
    atemConnects: 0,
    atemDisconnects: 0,
    lastAtemError: "",
    lastStudioPublishAt: 0,
    lastHardwareStateAt: 0
};

function addLog(msg) {
    const entry = `[${new Date().toLocaleTimeString()}] ${msg}`;
    serviceLogs.push(entry);
    if (serviceLogs.length > 60) serviceLogs.shift();
    console.log(entry);
}

function getLanIPv4Addresses() {
    const nets = os.networkInterfaces();
    const out = [];
    Object.entries(nets).forEach(([iface, addrs]) => {
        (addrs || []).forEach(a => {
            if (a.family === "IPv4" && !a.internal) {
                out.push({ iface, address: a.address });
            }
        });
    });
    return out;
}

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon"
};

function isPrivateOrLocalHostname(hostname) {
    const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
    if (!h) return false;
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local")) return true;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
}

function isLocalOrLanRequest(req) {
    const raw = String(req?.socket?.remoteAddress || "").replace(/^::ffff:/i, "");
    return isPrivateOrLocalHostname(raw);
}

function isAllowedWsOrigin(origin, hostHeader) {
    // Allow non-browser / CLI / standalone file:// (Origin: "null" or omitted)
    if (!origin || origin === "null") return true;
    try {
        const parsed = new URL(origin);
        if (hostHeader && parsed.host.toLowerCase() === String(hostHeader).toLowerCase()) return true;
        return isPrivateOrLocalHostname(parsed.hostname);
    } catch {
        return false;
    }
}

// =========================================================================
// LOCAL + LAN STATIC HTTP SERVER, LAUNCHER API & COMPANION / OSC API
// =========================================================================
function parseOscFeedbackEnv(raw) {
    if (!raw || typeof raw !== "string") return [];
    return raw.split(",").map(part => part.trim()).filter(Boolean).map(entry => {
        const idx = entry.lastIndexOf(":");
        if (idx <= 0) return null;
        const host = entry.slice(0, idx).trim();
        const port = Number(entry.slice(idx + 1).trim());
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
        return { host, port, includeTimers: false, enabled: true };
    }).filter(Boolean);
}

let latestStudioState = null;
let latestGfxState = null;
let latestGfxData = {};
let latestFeedbackVars = buildFeedbackVariables(null, { connected: false, ip: "", product: "" });
let latestOscMap = buildOscFeedbackMap(null, { connected: false, ip: "", product: "" }, { includeTimers: true });
const sseClients = new Set();
const pendingActionAcks = new Map();
let nextAckReqId = 1;
const oscFeedbackSender = createOscFeedbackSender({
    addLog,
    initialTargets: require.main === module ? parseOscFeedbackEnv(process.env.ATEM_OSC_FEEDBACK) : []
});
const hardwareAtem = new Atem({ disableMultithreaded: true });
const busMappingStore = createBusMappingStore();
const ssBatchInFlight = new Map();
const ssBatchPending = new Map();
const pendingClipUploads = new Map();

let currentIp = null;
let isConnected = false;
let wss = null;

function broadcast(payload) {
    if (!wss) return 0;
    const raw = JSON.stringify(payload);
    let count = 0;
    wss.clients.forEach(client => {
        if (client.readyState === 1) {
            client.send(raw);
            count++;
        }
    });
    return count;
}

// Broadcast only to Studio tabs (ignores passive remote.html / gfx-output.html
// sockets so POST /api/action never waits 400ms for a tab that cannot run AtemActions).
function broadcastToStudioClients(payload) {
    if (!wss) return 0;
    const raw = JSON.stringify(payload);
    let count = 0;
    wss.clients.forEach(client => {
        if (client.readyState === 1 && client._isStudioClient) {
            client.send(raw);
            count++;
        }
    });
    return count;
}

function getAtemStatusSummary() {
    return {
        connected: isConnected,
        ip: currentIp || "",
        product: isConnected ? (hardwareAtem.state?.info?.productIdentifier || "ATEM Switcher") : ""
    };
}

function broadcastSse(eventName, payload) {
    if (!sseClients.size) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    sseClients.forEach((clientRes) => {
        try {
            if (clientRes.writableEnded || clientRes.destroyed) {
                sseClients.delete(clientRes);
                return;
            }
            clientRes.write(frame);
        } catch {
            sseClients.delete(clientRes);
        }
    });
}

// Recompute flat Companion variables + canonical OSC map from latest Studio & ATEM
// states, then push incremental diffs (and removed-key lists) over SSE + UDP OSC.
function emitFeedbackUpdate({ statusChanged = false } = {}) {
    const atem = getAtemStatusSummary();
    const nextVars = buildFeedbackVariables(latestStudioState, atem);
    const nextOsc = buildOscFeedbackMap(latestStudioState, atem, { includeTimers: true });
    const varDiff = diffMaps(latestFeedbackVars, nextVars);
    const removedVars = findRemovedKeys(latestFeedbackVars, nextVars);
    const oscDiff = diffMaps(latestOscMap, nextOsc);
    latestFeedbackVars = nextVars;
    latestOscMap = nextOsc;

    if (Object.keys(varDiff).length > 0 || removedVars.length > 0) {
        broadcastSse("diff", {
            variables: varDiff,
            ...(removedVars.length ? { removed: removedVars } : {}),
            updatedAt: Date.now()
        });
    }
    if (statusChanged) {
        broadcastSse("status", { atem, updatedAt: Date.now() });
    }
    if (Object.keys(oscDiff).length > 0) {
        soakMetrics.oscPacketsSent += oscFeedbackSender.sendEntries(oscDiff);
    }
}

// Snapshot bridge health, client counts & soak counters for GET /api/health and Launcher UI.
function buildHealthPayload() {
    const mem = process.memoryUsage();
    let studioClients = 0;
    if (wss) {
        wss.clients.forEach(c => {
            if (c.readyState === 1 && c._isStudioClient) studioClients++;
        });
    }
    return {
        ok: true,
        version: BRIDGE_VERSION,
        nodeVersion: process.version,
        platform: process.platform,
        uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
        atem: getAtemStatusSummary(),
        clients: {
            wsTotal: wss ? wss.clients.size : 0,
            studio: studioClients,
            sse: sseClients.size,
            oscTargets: oscFeedbackSender.listTargets().length
        },
        metrics: {
            ...soakMetrics,
            rssMb: Math.round((mem.rss / 1048576) * 10) / 10,
            heapUsedMb: Math.round((mem.heapUsed / 1048576) * 10) / 10
        }
    };
}

// Dispatch an inbound HTTP action with a short-lived reqId and wait up to timeoutMs
// for a Studio tab to validate via AtemActions and reply with cmd: "actionResult".
function dispatchActionWithAck(payload, { timeoutMs = 400 } = {}) {
    soakMetrics.actionsDispatched++;
    const reqId = `act_${nextAckReqId++}`;
    const forwardedClients = broadcastToStudioClients({ ...payload, reqId });
    if (forwardedClients === 0) {
        return Promise.resolve({ ok: true, pending: true, forwardedClients: 0 });
    }
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            pendingActionAcks.delete(reqId);
            resolve({ ok: true, pending: true, forwardedClients });
        }, Math.max(50, Number(timeoutMs) || 400));
        timer.unref?.();
        pendingActionAcks.set(reqId, {
            resolve: (result) => {
                if (result?.ok === false) soakMetrics.actionsRejected++;
                resolve({ ...result, forwardedClients });
            },
            timer
        });
    });
}

function buildCompactHardwareSnapshot() {
    return buildCompactHardwareSnapshotFor(hardwareAtem.state || {}, busMappingStore);
}

const server = http.createServer(async (req, res) => {
    try {
        // Companion, GFX Data & Automation HTTP/OSC endpoints
        const handledCompanion = await handleCompanionApiRequest(req, res, {
            getStudioState: () => latestStudioState,
            getAtemStatus: getAtemStatusSummary,
            getFeedbackVariables: () => latestFeedbackVars,
            registerSseClient: (clientRes) => {
                sseClients.add(clientRes);
                return () => sseClients.delete(clientRes);
            },
            getOscTargets: () => oscFeedbackSender.listTargets(),
            addOscTarget: (cfg) => {
                const resTarget = oscFeedbackSender.addTarget(cfg);
                if (resTarget.ok) {
                    oscFeedbackSender.sendFullSync(latestOscMap, resTarget.target.id);
                    broadcast({ type: "oscTargets", targets: oscFeedbackSender.listTargets() });
                }
                return resTarget;
            },
            removeOscTarget: (id) => {
                const resRemove = oscFeedbackSender.removeTarget(id);
                broadcast({ type: "oscTargets", targets: oscFeedbackSender.listTargets() });
                return resRemove;
            },
            isLocalOrLanRequest,
            forwardToStudioClients: broadcastToStudioClients,
            dispatchActionWithAck,
            getGfxData: () => latestGfxData,
            updateGfxData: (body, { replace = false } = {}) => {
                latestGfxData = replace ? { ...body } : { ...latestGfxData, ...body };
                broadcast({ type: "gfxDataPush", data: latestGfxData });
                return latestGfxData;
            }
        });
        if (handledCompanion) return;

        const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);

        // Bridge Health & Soak Telemetry API (LAN-guarded)
        if (reqPath === "/api/health") {
            if (req.method !== "GET") {
                res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
                return;
            }
            if (!isLocalOrLanRequest(req)) {
                res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(buildHealthPayload()));
            return;
        }

        // Launcher Status API
        if (reqPath === "/api/status") {
            const lanIps = getLanIPv4Addresses();
            const payload = {
                ok: true,
                version: BRIDGE_VERSION,
                host: HOST,
                port: PORT,
                lanEnabled: HOST === "0.0.0.0",
                uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
                clients: wss ? wss.clients.size : 0,
                atem: getAtemStatusSummary(),
                health: buildHealthPayload(),
                urls: {
                    local: `http://127.0.0.1:${PORT}/`,
                    launcher: `http://127.0.0.1:${PORT}/launcher.html`,
                    remoteLocal: `http://127.0.0.1:${PORT}/remote.html`,
                    gfxLocal: `http://127.0.0.1:${PORT}/gfx`,
                    variables: `http://127.0.0.1:${PORT}/api/variables`,
                    events: `http://127.0.0.1:${PORT}/api/events`,
                    tests: `http://127.0.0.1:${PORT}/tests.html`,
                    lan: lanIps.map(item => ({
                        iface: item.iface,
                        ip: item.address,
                        studio: `http://${item.address}:${PORT}/`,
                        remote: `http://${item.address}:${PORT}/remote.html`,
                        gfx: `http://${item.address}:${PORT}/gfx`
                    }))
                },
                logs: serviceLogs.slice(-30)
            };
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(payload));
            return;
        }

        const isLocalRequest = () => {
            const remoteAddr = req.socket?.remoteAddress || "";
            return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remoteAddr);
        };

        const readJsonBody = () => new Promise((resolve) => {
            let body = "";
            req.on("data", chunk => {
                if (body.length < 16384) body += chunk.toString("utf8");
            });
            req.on("end", () => {
                try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); }
            });
            req.on("error", () => resolve({}));
        });

        // Clean Shutdown API (Restricted strictly to localhost callers!)
        if (reqPath === "/api/shutdown" && req.method === "POST") {
            if (!isLocalRequest()) {
                res.writeHead(403);
                res.end("Forbidden");
                return;
            }
            addLog("Shutdown requested from Launcher.");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            setTimeout(() => process.exit(0), 250);
            return;
        }

        // Localhost mDNS Discovery API (for native desktop launchers)
        if (reqPath === "/api/discover" && req.method === "POST") {
            if (!isLocalRequest()) {
                res.writeHead(403);
                res.end("Forbidden");
                return;
            }
            addLog("Scanning LAN for Blackmagic ATEM switchers via mDNS...");
            discoverBlackmagicDevices(2200).then((devices) => {
                addLog(`mDNS scan complete: ${devices.length} device(s) found.`);
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                res.end(JSON.stringify({ ok: true, devices }));
            }).catch((err) => {
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: false, error: String(err?.message || err), devices: [] }));
            });
            return;
        }

        // Localhost ATEM Connect API (for native desktop launchers)
        if (reqPath === "/api/connect" && req.method === "POST") {
            if (!isLocalRequest()) {
                res.writeHead(403);
                res.end("Forbidden");
                return;
            }
            const body = await readJsonBody();
            const ip = String(body.ip || "").trim();
            if (!ip) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: false, error: "Missing ATEM IP address." }));
                return;
            }
            currentIp = ip;
            addLog(`Connecting to ATEM at ${ip}...`);
            try {
                await hardwareAtem.disconnect().catch(() => {});
                busMappingStore.clear();
                ssBatchInFlight.clear();
                ssBatchPending.clear();
                attachRawBusMappingInterceptor();
                await hardwareAtem.connect(ip);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, ip }));
            } catch (err) {
                addLog(`ATEM connect failed (${ip}): ${err.message}`);
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: false, error: err.message }));
            }
            return;
        }

        // Localhost ATEM Disconnect API (for native desktop launchers)
        if (reqPath === "/api/disconnect" && req.method === "POST") {
            if (!isLocalRequest()) {
                res.writeHead(403);
                res.end("Forbidden");
                return;
            }
            await hardwareAtem.disconnect().catch(() => {});
            isConnected = false;
            busMappingStore.clear();
            ssBatchInFlight.clear();
            ssBatchPending.clear();
            addLog("Disconnected from ATEM hardware.");
            broadcast({ type: "status", connected: false, ip: currentIp, product: "" });
            emitFeedbackUpdate({ statusChanged: true });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            return;
        }

        const relPath = reqPath === "/" ? "ATEM-PROG.html" : reqPath === "/gfx" ? "gfx-output.html" : reqPath.replace(/^\/+/, "");
        const resolved = path.resolve(APP_ROOT, relPath);

        // Strictly prevent escaping APP_ROOT or serving bridge/node_modules
        if (!resolved.startsWith(APP_ROOT + path.sep) || resolved.includes(`${path.sep}bridge${path.sep}`)) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
        }

        fs.stat(resolved, (err, stat) => {
            if (err || !stat.isFile()) {
                res.writeHead(404);
                res.end("Not Found");
                return;
            }
            const ext = path.extname(resolved).toLowerCase();
            res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream", "Cache-Control": "no-store" });
            fs.createReadStream(resolved).pipe(res);
        });
    } catch {
        res.writeHead(400);
        res.end("Bad Request");
    }
});

wss = new WebSocketServer({
    server,
    verifyClient: ({ req }, done) => {
        const origin = req.headers?.origin;
        const ok = isAllowedWsOrigin(origin, req.headers?.host);
        if (!ok) {
            addLog(`Blocked cross-origin WebSocket connection from ${origin}`);
            done(false, 403, "Forbidden Origin");
            return;
        }
        done(true);
    }
});

// Intercept raw ATEM 10.2 binary command packets (meSE/meSS/auSE/auSS) before
// atem-connection strips unknown packets, preserving Bus Follow rules locally.
function attachRawBusMappingInterceptor() {
    const sock = hardwareAtem?.client?.socket;
    if (!sock || typeof sock._parseCommands !== "function" || sock._atemProgHooked) return;
    sock._atemProgHooked = true;
    const origParse = sock._parseCommands.bind(sock);
    sock._parseCommands = function (buffer) {
        let cursor = buffer;
        let updated = false;
        while (cursor && cursor.length > 8) {
            const length = cursor.readUInt16BE(0);
            if (length < 8 || length > cursor.length) break;
            const rawName = cursor.toString("ascii", 4, 8);
            if (rawName === "meSE" || rawName === "meSS" || rawName === "auSE" || rawName === "auSS") {
                if (busMappingStore.ingestPacket(rawName, cursor.subarray(8, length))) {
                    updated = true;
                }
            }
            cursor = cursor.subarray(length);
        }
        const res = origParse(buffer);
        if (updated && isConnected) scheduleStateBroadcast();
        return res;
    };
}
attachRawBusMappingInterceptor();

// =========================================================================
// ATEM EVENTS
// =========================================================================
let durationPollTimer = null;
function stopDurationPolling() {
    if (durationPollTimer) {
        clearInterval(durationPollTimer);
        durationPollTimer = null;
    }
}
function startDurationPolling() {
    stopDurationPolling();
    durationPollTimer = setInterval(() => {
        if (!isConnected) return;
        const stState = hardwareAtem.state?.streaming?.status?.state;
        const recState = hardwareAtem.state?.recording?.status?.state;
        if (stState === 4 && typeof hardwareAtem.requestStreamingDuration === "function") {
            hardwareAtem.requestStreamingDuration().catch(() => {});
        }
        if (recState === 1 && typeof hardwareAtem.requestRecordingDuration === "function") {
            hardwareAtem.requestRecordingDuration().catch(() => {});
        }
    }, 1000);
}

hardwareAtem.on("connected", () => {
    isConnected = true;
    soakMetrics.atemConnects++;
    soakMetrics.lastHardwareStateAt = Date.now();
    startDurationPolling();
    console.log(`[ATEM Bridge] Connected to ${currentIp} (${hardwareAtem.state?.info?.productIdentifier || "ATEM"})`);
    broadcast({
        type: "status",
        connected: true,
        ip: currentIp,
        product: hardwareAtem.state?.info?.productIdentifier || "ATEM Switcher"
    });
    broadcast({ type: "state", snapshot: buildCompactHardwareSnapshot() });
    emitFeedbackUpdate({ statusChanged: true });
});

hardwareAtem.on("disconnected", () => {
    isConnected = false;
    soakMetrics.atemDisconnects++;
    stopDurationPolling();
    stopAudioLevelFlush();
    busMappingStore.clear();
    ssBatchInFlight.clear();
    ssBatchPending.clear();
    console.log("[ATEM Bridge] Disconnected from ATEM.");
    broadcast({ type: "status", connected: false, ip: currentIp, product: "" });
    emitFeedbackUpdate({ statusChanged: true });
});

hardwareAtem.on("error", (err) => {
    soakMetrics.lastAtemError = String(err?.message || err);
    console.error("[ATEM Bridge] Error:", err);
    broadcast({ type: "error", message: String(err?.message || err) });
});

// Coalesce high-frequency Fairlight audio level events to ~15Hz (66ms batches) so
// live meters remain responsive without flooding UI or WebSocket event queues.
let audioLevelFlushTimer = null;
let pendingAudioLevels = { master: null, channels: {} };
function stopAudioLevelFlush() {
    if (audioLevelFlushTimer) {
        clearTimeout(audioLevelFlushTimer);
        audioLevelFlushTimer = null;
    }
    pendingAudioLevels = { master: null, channels: {} };
}
function toDb(rawVal) {
    const n = Number(rawVal);
    return Number.isFinite(n) ? Math.max(-100, Math.min(6, Math.round(n) / 100)) : -100;
}
hardwareAtem.on("levelChanged", (lvl) => {
    if (!isConnected || !lvl?.levels) return;
    const lv = lvl.levels;
    const entry = {
        leftDb: toDb(lv.outputLeftLevel ?? lv.leftLevel ?? -10000),
        rightDb: toDb(lv.outputRightLevel ?? lv.rightLevel ?? -10000),
        leftPeakDb: toDb(lv.outputLeftPeak ?? lv.leftPeak ?? -10000),
        rightPeakDb: toDb(lv.outputRightPeak ?? lv.rightPeak ?? -10000)
    };
    if (lvl.type === "master") {
        pendingAudioLevels.master = entry;
    } else if (lvl.type === "source") {
        // NOTE: atem-connection lvl.source is BigInt — always convert to String before JSON
        pendingAudioLevels.channels[String(lvl.index)] = entry;
    }
    if (!audioLevelFlushTimer) {
        audioLevelFlushTimer = setTimeout(() => {
            audioLevelFlushTimer = null;
            const payload = pendingAudioLevels;
            pendingAudioLevels = { master: null, channels: {} };
            if (isConnected && (payload.master || Object.keys(payload.channels).length)) {
                soakMetrics.audioLevelFlushes++;
                broadcast({ type: "audioLevels", master: payload.master, channels: payload.channels });
            }
        }, 66);
        audioLevelFlushTimer.unref?.();
    }
});

let stateThrottleTimer = null;
function hasActiveHardwareTransition(s = hardwareAtem.state) {
    const mes = s?.video?.mixEffects || [];
    if (mes.some(me => me?.transitionPosition?.inTransition || me?.fadeToBlack?.inTransition)) return true;
    const dsks = s?.video?.downstreamKeyers || [];
    return dsks.some(d => d?.inTransition);
}
function scheduleStateBroadcast() {
    if (stateThrottleTimer) return;
    const delayMs = hasActiveHardwareTransition() ? 33 : 60;
    stateThrottleTimer = setTimeout(() => {
        stateThrottleTimer = null;
        if (isConnected) {
            soakMetrics.lastHardwareStateAt = Date.now();
            broadcast({ type: "state", snapshot: buildCompactHardwareSnapshot() });
        }
    }, delayMs);
}
hardwareAtem.on("stateChanged", scheduleStateBroadcast);

function executeAtemCommandWithDefaults(ws, msg, ctx = {}) {
    return executeAtemCommand(ws, msg, {
        atem: hardwareAtem,
        isConnected,
        busMappingStore,
        ssBatchInFlight,
        ssBatchPending,
        pendingClipUploads,
        addLog,
        ...ctx
    });
}

async function handleCommand(ws, msg) {
    const cmd = msg?.cmd;
    if (!cmd) return;

    // Identify full Studio tabs vs read-only remote.html / gfx-output.html viewers
    if (["publishStudioState", "getOscTargets", "addOscTarget", "removeOscTarget", "syncOscFeedbackNow", "actionResult", "pullConfig", "pushConfig"].includes(cmd)) {
        ws._isStudioClient = true;
    }

    if (cmd === "discover") {
        addLog("Scanning LAN for Blackmagic ATEM switchers via mDNS...");
        const devices = await discoverBlackmagicDevices(Number(msg.timeoutMs) || 2200);
        addLog(`mDNS scan complete: ${devices.length} device(s) found.`);
        ws.send(JSON.stringify({ type: "discovered", devices }));
        return;
    }

    if (cmd === "publishStudioState" && msg.studio) {
        latestStudioState = msg.studio;
        soakMetrics.lastStudioPublishAt = Date.now();
        const raw = JSON.stringify({ type: "studioState", studio: latestStudioState });
        wss.clients.forEach(client => {
            if (client !== ws && client.readyState === 1) client.send(raw);
        });
        emitFeedbackUpdate();
        return;
    }

    if (cmd === "actionResult" && msg.reqId) {
        const entry = pendingActionAcks.get(msg.reqId);
        if (entry) {
            clearTimeout(entry.timer);
            pendingActionAcks.delete(msg.reqId);
            entry.resolve({
                ok: !!msg.ok,
                action: msg.action || null,
                error: msg.error || null
            });
        }
        return;
    }

    if (cmd === "getOscTargets") {
        ws.send(JSON.stringify({ type: "oscTargets", targets: oscFeedbackSender.listTargets() }));
        return;
    }

    if (cmd === "addOscTarget") {
        const resTarget = oscFeedbackSender.addTarget(msg.target || msg);
        if (!resTarget.ok) {
            ws.send(JSON.stringify({ type: "error", message: resTarget.error }));
            return;
        }
        oscFeedbackSender.sendFullSync(latestOscMap, resTarget.target.id);
        broadcast({ type: "oscTargets", targets: oscFeedbackSender.listTargets() });
        return;
    }

    if (cmd === "removeOscTarget") {
        oscFeedbackSender.removeTarget(msg.id);
        broadcast({ type: "oscTargets", targets: oscFeedbackSender.listTargets() });
        return;
    }

    if (cmd === "syncOscFeedbackNow") {
        const count = oscFeedbackSender.sendFullSync(latestOscMap, msg.targetId || null);
        addLog(`OSC feedback full sync sent (${count} packet(s)).`);
        return;
    }

    if (cmd === "publishGfxState" && msg.gfx) {
        latestGfxState = msg.gfx;
        const raw = JSON.stringify({ type: "gfxState", gfx: latestGfxState });
        wss.clients.forEach(client => {
            if (client !== ws && client.readyState === 1) client.send(raw);
        });
        return;
    }

    if (cmd === "remoteAction" && msg.action) {
        broadcastToStudioClients({ type: "remoteAction", action: msg.action, ...(msg.reqId ? { reqId: msg.reqId } : {}) });
        return;
    }

    if (cmd === "connect") {
        const ip = String(msg.ip || "").trim();
        if (!ip) return ws.send(JSON.stringify({ type: "error", message: "Missing ATEM IP address." }));
        currentIp = ip;
        try {
            await hardwareAtem.disconnect().catch(() => {});
            busMappingStore.clear();
            ssBatchInFlight.clear();
            ssBatchPending.clear();
            attachRawBusMappingInterceptor();
            await hardwareAtem.connect(ip);
        } catch (err) {
            ws.send(JSON.stringify({ type: "error", message: `Connect failed: ${err.message}` }));
        }
        return;
    }

    if (cmd === "disconnect") {
        await hardwareAtem.disconnect().catch(() => {});
        isConnected = false;
        busMappingStore.clear();
        ssBatchInFlight.clear();
        ssBatchPending.clear();
        broadcast({ type: "status", connected: false, ip: currentIp, product: "" });
        return;
    }

    return executeAtemCommandWithDefaults(ws, msg);
}

wss.on("connection", (ws) => {
    soakMetrics.wsConnectionsTotal++;
    ws.send(JSON.stringify({
        type: "status",
        bridgeReady: true,
        connected: isConnected,
        ip: currentIp || "",
        product: isConnected ? (hardwareAtem.state?.info?.productIdentifier || "ATEM Switcher") : ""
    }));
    if (isConnected) {
        ws.send(JSON.stringify({ type: "state", snapshot: buildCompactHardwareSnapshot() }));
    }
    if (latestStudioState) {
        ws.send(JSON.stringify({ type: "studioState", studio: latestStudioState }));
    }
    if (latestGfxState) {
        ws.send(JSON.stringify({ type: "gfxState", gfx: latestGfxState }));
    }
    ws.send(JSON.stringify({ type: "oscTargets", targets: oscFeedbackSender.listTargets() }));

    ws.on("message", (raw) => {
        try {
            handleCommand(ws, JSON.parse(raw.toString()));
        } catch (err) {
            ws.send(JSON.stringify({ type: "error", message: `Invalid JSON: ${err.message}` }));
        }
    });
});

if (require.main === module) {
    server.on("error", (err) => {
        if (err.code === "EADDRINUSE") {
            console.log(`[ATEM Bridge] Already running on http://${HOST}:${PORT}`);
            process.exit(0);
        }
        console.error("[ATEM Bridge] Server error:", err);
        process.exit(1);
    });

    server.listen(PORT, HOST, () => {
        addLog(`ATEM-PROG Service online at http://127.0.0.1:${PORT}/ (Launcher: /launcher.html · Remote: /remote.html)`);
        getLanIPv4Addresses().forEach(item => {
            addLog(`LAN access (${item.iface}): http://${item.address}:${PORT}/remote.html`);
        });
    });

    const oscPort = Number(process.env.ATEM_OSC_PORT) || 0;
    if (oscPort > 0) {
        startOptionalOscUdpServer({
            port: oscPort,
            onOscMessage: (m) => broadcastToStudioClients({ type: "oscAction", address: m.address, args: m.args }),
            addLog
        });
    }
}

module.exports = {
    buildCompactHardwareSnapshotFor,
    executeAtemCommand: executeAtemCommandWithDefaults,
    flushSSBoxesBatch,
    parseOscPacket,
    parseOscMessages,
    handleCompanionApiRequest,
    createOscFeedbackSender,
    encodeOscPacket,
    buildFeedbackVariables,
    buildOscFeedbackMap,
    diffMaps,
    findRemovedKeys,
    buildHealthPayload
};

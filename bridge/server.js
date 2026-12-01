// =========================================================================
// BRIDGE PROCESS COORDINATOR (bridge/server.js)
//
// Owns: HTTP/static serving, WebSocket routing, ATEM connection lifecycle,
// hardware subscriptions, compact state broadcasts, and Companion/OSC wiring.
// Flow: Studio command -> executeAtemCommand -> atem-connection; hardware event
// -> snapshot / SSE / WS -> browser apply path. Studio tabs and passive remote
// or GFX clients are routed separately so privileged actions remain controlled.
// Delegates: command translation, snapshots, auth, discovery, OSC/API handling.
// Debug: start at /api/health metrics, then the "state", "levelChanged", or
// command path to locate stale or missing hardware data.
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
    createOscFeedbackSender,
    isOscSourceAllowed,
    MAX_OSC_TARGETS
} = require("./osc-api");
const {
    MIN_TOKEN_LENGTH,
    isLocalAddress,
    isPrivateOrLocalHostname,
    buildSessionCookieHeader,
    extractTokenFromRequest,
    createBridgeAuth
} = require("./auth");
const {
    encodeOscPacket,
    buildFeedbackVariables,
    buildOscFeedbackMap,
    diffMaps,
    findRemovedKeys
} = require("./feedback");

const HOST = process.env.ATEM_BRIDGE_HOST || "0.0.0.0";
const PORT = parseInt(process.env.ATEM_BRIDGE_PORT || "8993", 10);
const DISCOVERY_INTERFACE = String(process.env.ATEM_BRIDGE_INTERFACE || "").trim();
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

const bridgeAuth = createBridgeAuth({ persist: require.main === module });

function parseListEnv(raw) {
    return String(raw || "").split(",").map(s => s.trim()).filter(Boolean);
}
const oscAllowHosts = parseListEnv(process.env.ATEM_OSC_ALLOW_HOSTS);

function isAllowedWsOrigin(origin, hostHeader, isLocal = false) {
    // Allow non-browser / CLI / Companion clients with no Origin header.
    if (!origin) return true;
    // Allow null origin (e.g. standalone file:// launch) ONLY from localhost.
    if (origin === "null") return !!isLocal;
    try {
        const parsed = new URL(origin);
        if (hostHeader && parsed.host.toLowerCase() === String(hostHeader).toLowerCase()) return true;
        if (isLocal && isLocalAddress(parsed.hostname)) return true;
        return false;
    } catch {
        return false;
    }
}

function isAllowedHttpMutationRequest(req) {
    const fetchSite = String(req?.headers?.["sec-fetch-site"] || "").toLowerCase();
    if (fetchSite === "cross-site") return false;
    const origin = req?.headers?.origin;
    if (!origin) return true;
    if (origin === "null") return isLocalAddress(req?.socket?.remoteAddress);
    try {
        const parsed = new URL(origin);
        const hostHeader = String(req?.headers?.host || "").toLowerCase();
        if (!hostHeader) return false;
        return parsed.host.toLowerCase() === hostHeader;
    } catch {
        return false;
    }
}

const HTTP_MUTATION_PATHS = new Set([
    "/api/auth",
    "/api/auth/session",
    "/api/shutdown",
    "/api/discover",
    "/api/connect",
    "/api/disconnect",
    "/api/action",
    "/api/gfx/data",
    "/api/osc/targets"
]);

function broadcastAuthConfig() {
    if (!wss) return;
    const localPayload = JSON.stringify({ type: "authConfig", auth: bridgeAuth.getPublicStatus({ includeToken: true }) });
    const remotePayload = JSON.stringify({ type: "authConfig", auth: bridgeAuth.getPublicStatus({ includeToken: false }) });
    wss.clients.forEach(client => {
        if (client.readyState === 1) {
            client.send(client._isLocal ? localPayload : remotePayload);
        }
    });
}

function disconnectUnauthorizedClients({ tokenRotated = false, authStateChanged = false } = {}) {
    const authSt = bridgeAuth.getPublicStatus();
    if (!authSt.enabled) return;
    if (wss) {
        wss.clients.forEach(client => {
            const trustedLocal = !!(client._isLocal && authSt.trustLocalhost);
            if (!trustedLocal && (authStateChanged || tokenRotated || !client._authenticated)) {
                try { client.close(4001, "Authentication required"); } catch {}
            }
        });
    }
    sseClients.forEach(clientRes => {
        const meta = clientRes._atemAuth || {};
        const trustedLocal = !!(meta.isLocal && authSt.trustLocalhost);
        if (!trustedLocal && (authStateChanged || tokenRotated || !meta.authenticated)) {
            sseClients.delete(clientRes);
            try { clientRes.end(); } catch {}
        }
    });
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
let latestRemoteGfxOutputs = [];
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

async function handleHttpRequest(req, res) {
    try {
        let reqPath = "/";
        try {
            const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
            reqPath = path.posix.normalize(decodeURIComponent(parsedUrl.pathname));
        } catch {
            res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: "Malformed request URL." }));
            return;
        }

        if ((req.method === "POST" || req.method === "DELETE") && HTTP_MUTATION_PATHS.has(reqPath) && !isAllowedHttpMutationRequest(req)) {
            res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: "Forbidden cross-origin mutation." }));
            return;
        }
        if (req.method === "POST" && HTTP_MUTATION_PATHS.has(reqPath)) {
            const contentType = String(req.headers?.["content-type"] || "").toLowerCase();
            if (!contentType.includes("application/json")) {
                res.writeHead(415, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: "Content-Type must be application/json." }));
                return;
            }
        }

        // Companion, GFX Data & Automation HTTP/OSC endpoints
        const handledCompanion = await handleCompanionApiRequest(req, res, {
            pathname: reqPath,
            getStudioState: () => latestStudioState,
            getAtemStatus: getAtemStatusSummary,
            getFeedbackVariables: () => latestFeedbackVars,
            registerSseClient: (clientRes, clientReq) => {
                clientRes._atemAuth = bridgeAuth.isAuthorizedRequest(clientReq);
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
            isLocalOrLanRequest: (r) => bridgeAuth.isLocalOrLanRequest(r),
            authorizeRequest: (r) => bridgeAuth.isAuthorizedRequest(r),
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

        const isLocalRequest = () => bridgeAuth.isLocalRequest(req);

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

        // Bridge LAN Authentication Config API (GET is LAN-visible without token, POST is localhost-only)
        if (reqPath === "/api/auth") {
            if (req.method === "GET") {
                if (!bridgeAuth.isLocalOrLanRequest(req)) {
                    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
                    return;
                }
                const auth = bridgeAuth.getPublicStatus({ includeToken: isLocalRequest() });
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                res.end(JSON.stringify({ ok: true, auth }));
                return;
            }
            if (req.method === "POST") {
                if (!isLocalRequest()) {
                    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ ok: false, error: "Forbidden: auth settings can only be changed from localhost." }));
                    return;
                }
                const body = await readJsonBody();
                const prev = bridgeAuth.getPublicStatus({ includeToken: true });
                const auth = bridgeAuth.updateConfig({
                    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
                    trustLocalhost: typeof body.trustLocalhost === "boolean" ? body.trustLocalhost : undefined,
                    token: typeof body.token === "string" ? body.token : undefined,
                    regenerate: body.regenerate === true
                });
                if (!auth.ok) {
                    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                    res.end(JSON.stringify({ ok: false, error: auth.error }));
                    return;
                }
                const tokenRotated = auth.token !== prev.token;
                const authStateChanged = prev.enabled !== auth.enabled || prev.trustLocalhost !== auth.trustLocalhost;
                if (auth.enabled && (authStateChanged || tokenRotated)) {
                    disconnectUnauthorizedClients({ tokenRotated, authStateChanged });
                }
                broadcastAuthConfig();
                addLog(`Bridge LAN Auth ${auth.enabled ? "ENABLED" : "DISABLED"}${tokenRotated ? " (new token generated)" : ""}.`);
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                res.end(JSON.stringify({ ok: true, auth }));
                return;
            }
            res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
            return;
        }

        // Exchange LAN token (#token= / modal) for an HttpOnly SameSite=Strict cookie
        if (reqPath === "/api/auth/session") {
            if (req.method !== "POST") {
                res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
                return;
            }
            if (!bridgeAuth.isLocalOrLanRequest(req)) {
                res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
                return;
            }
            const body = await readJsonBody();
            if (body?.clear === true) {
                res.writeHead(200, {
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "no-store",
                    "Set-Cookie": buildSessionCookieHeader("", { clear: true })
                });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            const candidate = String(body?.token || extractTokenFromRequest(req) || "").trim();
            const authCfg = bridgeAuth.getPublicStatus();
            if (authCfg.enabled && !bridgeAuth.verifyToken(candidate)) {
                res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                res.end(JSON.stringify({ ok: false, error: "Invalid bridge access token." }));
                return;
            }
            const headers = {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store"
            };
            if (candidate) {
                headers["Set-Cookie"] = buildSessionCookieHeader(candidate);
            }
            res.writeHead(200, headers);
            res.end(JSON.stringify({ ok: true }));
            return;
        }

        // Bridge Health & Soak Telemetry API (LAN + auth guarded)
        if (reqPath === "/api/health") {
            if (req.method !== "GET") {
                res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
                return;
            }
            const auth = bridgeAuth.isAuthorizedRequest(req);
            if (!auth.ok) {
                res.writeHead(auth.status, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: auth.error }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(buildHealthPayload()));
            return;
        }

        // Launcher Status API (LAN + auth guarded)
        if (reqPath === "/api/status") {
            const authCheck = bridgeAuth.isAuthorizedRequest(req);
            if (!authCheck.ok) {
                res.writeHead(authCheck.status, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, error: authCheck.error }));
                return;
            }
            const authInfo = bridgeAuth.getPublicStatus({ includeToken: authCheck.isLocal });
            const tokenHash = (authInfo.enabled && authCheck.isLocal && authInfo.token)
                ? `#token=${encodeURIComponent(authInfo.token)}`
                : "";
            const lanInterfaces = getLanIPv4Addresses();
            const lanIps = HOST === "0.0.0.0"
                ? lanInterfaces
                : lanInterfaces.filter(item => item.address === HOST);
            const gfxOutputSource = latestStudioState?.gfx?.outputs || latestRemoteGfxOutputs;
            const gfxOutputs = gfxOutputSource.map(output => ({
                id: String(output?.id || ""),
                name: String(output?.name || output?.id || "GFX Output"),
                renderer: output?.renderer || "webpage",
                bgMode: output?.bgMode || "transparent"
            })).filter(output => output.id);
            const payload = {
                ok: true,
                version: BRIDGE_VERSION,
                host: HOST,
                port: PORT,
                lanEnabled: !["127.0.0.1", "::1", "localhost"].includes(HOST.toLowerCase()),
                interfaces: lanInterfaces,
                auth: authInfo,
                uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
                clients: wss ? wss.clients.size : 0,
                atem: getAtemStatusSummary(),
                gfx: { outputs: gfxOutputs },
                session: {
                    authEnabled: !!authInfo.enabled,
                    authenticated: !!authCheck.authenticated,
                    localhost: !!authCheck.isLocal
                },
                health: buildHealthPayload(),
                urls: {
                    local: `http://127.0.0.1:${PORT}/`,
                    launcher: `http://127.0.0.1:${PORT}/launcher.html`,
                    remotesLocal: `http://127.0.0.1:${PORT}/remotes`,
                    remoteLocal: `http://127.0.0.1:${PORT}/remote.html`,
                    gfxLocal: `http://127.0.0.1:${PORT}/gfx`,
                    variables: `http://127.0.0.1:${PORT}/api/variables`,
                    events: `http://127.0.0.1:${PORT}/api/events`,
                    tests: `http://127.0.0.1:${PORT}/tests.html`,
                    lan: lanIps.map(item => ({
                        iface: item.iface,
                        ip: item.address,
                        studio: `http://${item.address}:${PORT}/${tokenHash}`,
                        remote: `http://${item.address}:${PORT}/remote.html${tokenHash}`,
                        gfx: `http://${item.address}:${PORT}/gfx${tokenHash}`,
                        launcher: `http://${item.address}:${PORT}/launcher.html${tokenHash}`,
                        remotes: `http://${item.address}:${PORT}/remotes${tokenHash}`
                    }))
                },
                logs: serviceLogs.slice(-30)
            };
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(payload));
            return;
        }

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
            discoverBlackmagicDevices(2200, DISCOVERY_INTERFACE).then((devices) => {
                addLog(`mDNS scan complete: ${devices.length} device(s) found.`);
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                res.end(JSON.stringify({ ok: true, devices }));
            }).catch((err) => {
                addLog(`mDNS scan failed: ${String(err?.message || err)}`);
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
                pendingClipUploads.clear();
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
            pendingClipUploads.clear();
            addLog("Disconnected from ATEM hardware.");
            broadcast({ type: "status", connected: false, ip: currentIp, product: "" });
            emitFeedbackUpdate({ statusChanged: true });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            return;
        }

        const relPath = reqPath === "/"
            ? "ATEM-PROG.html"
            : reqPath === "/gfx"
                ? "gfx-output.html"
                : (reqPath === "/remotes" || reqPath === "/remotes/")
                    ? "remotes.html"
                    : reqPath.replace(/^\/+/, "");
        const resolved = path.resolve(APP_ROOT, relPath);

        // Strictly prevent escaping APP_ROOT or serving bridge/node_modules (case-insensitive on Win/macOS)
        const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
        const normResolved = caseInsensitive ? resolved.toLowerCase() : resolved;
        const normRoot = caseInsensitive ? (APP_ROOT + path.sep).toLowerCase() : (APP_ROOT + path.sep);
        const normBridgeDir = caseInsensitive ? path.join(APP_ROOT, "bridge").toLowerCase() : path.join(APP_ROOT, "bridge");
        const normBridgePrefix = `${normBridgeDir}${path.sep}`;
        if (!normResolved.startsWith(normRoot) || normResolved === normBridgeDir || normResolved.startsWith(normBridgePrefix)) {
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
}

const server = http.createServer(handleHttpRequest);

wss = new WebSocketServer({
    server,
    verifyClient: ({ req }, done) => {
        const origin = req.headers?.origin;
        const isLocal = bridgeAuth.isLocalRequest(req);
        const okOrigin = isAllowedWsOrigin(origin, req.headers?.host, isLocal);
        if (!okOrigin) {
            addLog(`Blocked cross-origin WebSocket connection from ${origin}`);
            done(false, 403, "Forbidden Origin");
            return;
        }
        const auth = bridgeAuth.isAuthorizedRequest(req);
        if (!auth.ok) {
            addLog(`Blocked unauthorized WebSocket connection from ${req.socket?.remoteAddress || "unknown"}`);
            done(false, auth.status, auth.status === 401 ? "Unauthorized" : "Forbidden");
            return;
        }
        req._atemAuth = auth;
        done(true);
    }
});
wss.on("error", () => {});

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
    addLog(`Connected to ATEM at ${currentIp}.`);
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
    pendingClipUploads.clear();
    console.log("[ATEM Bridge] Disconnected from ATEM.");
    addLog("Disconnected from ATEM.");
    broadcast({ type: "status", connected: false, ip: currentIp, product: "" });
    emitFeedbackUpdate({ statusChanged: true });
});

hardwareAtem.on("error", (err) => {
    soakMetrics.lastAtemError = String(err?.message || err);
    console.error("[ATEM Bridge] Error:", err);
    addLog(`ATEM connection error: ${String(err?.message || err)}`);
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
        const chIdStr = String(lvl.index);
        const srcIdStr = lvl.source !== undefined && lvl.source !== null ? String(lvl.source) : "";
        let chKey = chIdStr;
        if (srcIdStr) {
            const flSources = hardwareAtem.state?.fairlight?.inputs?.[chIdStr]?.sources;
            if (flSources) {
                const srcKeys = Object.entries(flSources).filter(([, v]) => !!v).map(([k]) => String(k));
                const idx = srcKeys.indexOf(srcIdStr);
                if (srcKeys.length > 1 && idx > 0) {
                    chKey = `${chIdStr}:${srcIdStr}`;
                }
            }
        }
        pendingAudioLevels.channels[chKey] = entry;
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

const ADMIN_WS_CMDS = new Set(["connect", "disconnect", "discover", "addOscTarget", "removeOscTarget", "setAuthConfig"]);

async function handleCommand(ws, msg) {
    const cmd = msg?.cmd;
    if (!cmd) return;

    if (cmd === "getAuthConfig") {
        ws.send(JSON.stringify({ type: "authConfig", auth: bridgeAuth.getPublicStatus({ includeToken: !!ws._isLocal }) }));
        return;
    }

    if (cmd === "setAuthConfig") {
        if (!ws._isLocal) {
            ws.send(JSON.stringify({ type: "error", message: "Forbidden: bridge auth settings can only be changed from localhost." }));
            return;
        }
        const prev = bridgeAuth.getPublicStatus({ includeToken: true });
        const next = bridgeAuth.updateConfig({
            enabled: typeof msg.enabled === "boolean" ? msg.enabled : undefined,
            trustLocalhost: typeof msg.trustLocalhost === "boolean" ? msg.trustLocalhost : undefined,
            token: typeof msg.token === "string" ? msg.token : undefined,
            regenerate: msg.regenerate === true
        });
        if (!next.ok) {
            ws.send(JSON.stringify({ type: "error", message: next.error }));
            return;
        }
        const tokenRotated = next.token !== prev.token;
        const authStateChanged = prev.enabled !== next.enabled || prev.trustLocalhost !== next.trustLocalhost;
        if (next.enabled && (authStateChanged || tokenRotated)) {
            disconnectUnauthorizedClients({ tokenRotated, authStateChanged });
        }
        broadcastAuthConfig();
        addLog(`Bridge LAN Auth ${next.enabled ? "ENABLED" : "DISABLED"}${tokenRotated ? " (new token generated)" : ""}.`);
        return;
    }

    if (ADMIN_WS_CMDS.has(cmd) && !ws._isLocal && !ws._authenticated) {
        ws.send(JSON.stringify({ type: "error", message: "Forbidden: bridge admin commands require localhost or an authenticated session." }));
        return;
    }

    // Identify full Studio tabs vs read-only remote.html / gfx-output.html viewers
    if (["publishStudioState", "getOscTargets", "addOscTarget", "removeOscTarget", "syncOscFeedbackNow", "actionResult", "pullConfig", "pushConfig"].includes(cmd)) {
        ws._isStudioClient = true;
    }

    if (cmd === "discover") {
        const requestedInterface = typeof msg.interfaceAddress === "string"
            ? msg.interfaceAddress.trim()
            : DISCOVERY_INTERFACE;
        const interfaceAddress = requestedInterface === "all" ? "" : requestedInterface;
        const scanOn = interfaceAddress || "all available interfaces";
        addLog(`Scanning LAN for Blackmagic ATEM switchers via mDNS (${scanOn})...`);
        try {
            const devices = await discoverBlackmagicDevices(Number(msg.timeoutMs) || 2200, interfaceAddress);
            addLog(`mDNS scan complete: ${devices.length} device(s) found.`);
            ws.send(JSON.stringify({ type: "discovered", devices }));
        } catch (err) {
            const message = `mDNS scan failed: ${String(err?.message || err)}`;
            addLog(message);
            ws.send(JSON.stringify({ type: "error", message }));
        }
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

    if (cmd === "publishRemoteCatalog") {
        if (!ws._isLocal) {
            ws.send(JSON.stringify({ type: "error", message: "Forbidden: remote page catalog can only be published from localhost." }));
            return;
        }
        latestRemoteGfxOutputs = Array.isArray(msg.outputs)
            ? msg.outputs.slice(0, 64).map(output => ({
                id: String(output?.id || "").slice(0, 128),
                name: String(output?.name || output?.id || "GFX Output").slice(0, 128),
                renderer: output?.renderer || "webpage",
                bgMode: output?.bgMode || "transparent"
            })).filter(output => output.id)
            : [];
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
        addLog(`Connecting to ATEM at ${ip}...`);
        broadcast({ type: "connecting", ip });
        try {
            await hardwareAtem.disconnect().catch(() => {});
            busMappingStore.clear();
            ssBatchInFlight.clear();
            ssBatchPending.clear();
            pendingClipUploads.clear();
            attachRawBusMappingInterceptor();
            await hardwareAtem.connect(ip);
        } catch (err) {
            const message = `Connect failed: ${String(err?.message || err)}`;
            addLog(message);
            ws.send(JSON.stringify({ type: "error", message }));
        }
        return;
    }

    if (cmd === "disconnect") {
        await hardwareAtem.disconnect().catch(() => {});
        isConnected = false;
        busMappingStore.clear();
        ssBatchInFlight.clear();
        ssBatchPending.clear();
        pendingClipUploads.clear();
        broadcast({ type: "status", connected: false, ip: currentIp, product: "" });
        return;
    }

    return executeAtemCommandWithDefaults(ws, msg);
}

wss.on("connection", (ws, req) => {
    soakMetrics.wsConnectionsTotal++;
    const authMeta = req?._atemAuth || { isLocal: isLocalAddress(req?.socket?.remoteAddress || ""), authenticated: false };
    ws._isLocal = !!authMeta.isLocal;
    ws._authenticated = !!authMeta.authenticated;
    ws.on("error", (err) => {
        addLog(`WebSocket client error: ${err?.message || err}`);
    });
    ws.on("close", () => {
        for (const [k, v] of pendingClipUploads.entries()) {
            if (v?.ownerWs === ws) pendingClipUploads.delete(k);
        }
    });
    ws.send(JSON.stringify({
        type: "status",
        bridgeReady: true,
        connected: isConnected,
        ip: currentIp || "",
        product: isConnected ? (hardwareAtem.state?.info?.productIdentifier || "ATEM Switcher") : ""
    }));
    ws.send(JSON.stringify({
        type: "authConfig",
        auth: bridgeAuth.getPublicStatus({ includeToken: ws._isLocal })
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
            const parsed = JSON.parse(raw.toString());
            Promise.resolve(handleCommand(ws, parsed)).catch((err) => {
                try {
                    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "error", message: String(err?.message || err) }));
                } catch {}
            });
        } catch (err) {
            try {
                if (ws.readyState === 1) ws.send(JSON.stringify({ type: "error", message: `Invalid JSON: ${err.message}` }));
            } catch {}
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
        addLog(`ATEM-PROG Service online on ${HOST}:${PORT} (Launcher: /launcher.html · Remote: /remote.html)`);
        getLanIPv4Addresses().forEach(item => {
            if (HOST === "0.0.0.0" || item.address === HOST) {
                addLog(`Remote Access (${item.iface}): http://${item.address}:${PORT}/remotes`);
            }
        });
    });

    const oscPort = Number(process.env.ATEM_OSC_PORT) || 0;
    if (oscPort > 0) {
        startOptionalOscUdpServer({
            port: oscPort,
            host: HOST,
            allowHosts: oscAllowHosts,
            shouldAccept: (rinfo) => {
                const authCfg = bridgeAuth.getPublicStatus();
                return isOscSourceAllowed(rinfo?.address, {
                    allowHosts: oscAllowHosts,
                    authEnabled: authCfg.enabled,
                    trustLocalhost: authCfg.trustLocalhost
                });
            },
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
    isOscSourceAllowed,
    isAllowedWsOrigin,
    isAllowedHttpMutationRequest,
    handleHttpRequest,
    MAX_OSC_TARGETS,
    MIN_TOKEN_LENGTH,
    createBridgeAuth,
    encodeOscPacket,
    buildFeedbackVariables,
    buildOscFeedbackMap,
    diffMaps,
    findRemovedKeys,
    buildHealthPayload
};

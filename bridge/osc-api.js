// =========================================================================
// COMPANION / OSC API ADAPTER (bridge/osc-api.js)
//
// Owns: automation REST routes, OSC 1.0 packet/bundle parsing, address mapping,
// validation, and optional UDP listener startup. Valid commands become the same
// canonical actions used by the touch remote; server.js supplies live state
// and the final dispatch handlers. Access checks are shared with auth.js.
// Debug: parser/address failures belong here; action rejections continue into
// correlated API responses; missing outbound feedback belongs in feedback.js.
// =========================================================================

const dgram = require("dgram");
const path = require("path");
const { encodeOscPacket, buildFeedbackVariables } = require("./feedback");
const { isPrivateOrLocalHostname, isLocalAddress, normalizeRemoteAddr } = require("./auth");

const MAX_OSC_TARGETS = 16;

const OSC_EXAMPLES = [
    "/atem/me/1/cut",
    "/atem/me/1/auto",
    "/atem/me/1/ftb",
    "/atem/me/1/program <sourceId>",
    "/atem/me/1/preview <sourceId>",
    "/atem/me/1/style <Mix|Dip|Wipe|DVE>",
    "/atem/me/1/rate <frames>",
    "/atem/me/1/usk/1/onair <0|1>",
    "/atem/me/1/usk/1/source <sourceId>",
    "/atem/dsk/1/onair <0|1>",
    "/atem/dsk/1/auto",
    "/atem/dsk/1/tie <0|1>",
    "/atem/dsk/1/source <sourceId>",
    "/atem/aux/1/source <sourceId>",
    "/atem/ss/1/preset <presetId> [animate]",
    "/atem/ss/1/box/1/enabled <0|1>",
    "/atem/ss/1/box/1/source <sourceId>",
    "/atem/mp/1/slot <mediaId>",
    "/atem/mp/1/transport <mediaId> <play|pause|stop|toggle|loop>",
    "/atem/macro/1/run",
    "/atem/stream/toggle",
    "/atem/record/toggle",
    "/atem/record/switchDisk",
    "/atem/gfx/take [cueId]",
    "/atem/gfx/toggle [cueId]",
    "/atem/gfx/out [cueId|outputId] [channelId]",
    "/atem/gfx/outall",
    "/atem/gfx/next [channelId] [outputId]",
    "/atem/gfx/timer/start [cueId]",
    "/atem/gfx/timer/pause [cueId]",
    "/atem/gfx/timer/toggle [cueId]",
    "/atem/gfx/timer/reset [cueId] [duration]",
    "/atem/gfx/timer/adjust [cueId] <deltaSec>",
    "/atem/gfx/timer/message [cueId] [text] [visible] [replace] [flash]",
    "/atem/cuestack/go",
    "/atem/cuestack/next",
    "/atem/cuestack/prev",
    "/atem/cuestack/fire <cueId|cueNumber>",
    "/atem/cuestack/standby <cueId|cueNumber>",
    "/atem/cuestack/reset",
    "/atem/audio/channel/<id>/mix <off|on|afv>",
    "/atem/audio/channel/<id>/gain <dB>",
    "/atem/audio/channel/<id>/balance <-50..50>",
    "/atem/audio/master/gain <dB>",
    "/atem/audio/master/ftb <0|1>",
    "/atem/audio/resetPeaks"
];

// Parse a single OSC 1.0 packet: NUL-terminated address + ',tags' + 4-byte aligned args.
function parseOscPacket(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return null;

    const addrEnd = buf.indexOf(0x00, 0);
    if (addrEnd < 1) return null;
    const address = buf.toString("utf8", 0, addrEnd);
    if (!address.startsWith("/")) return null;

    let pos = (addrEnd + 4) & ~3;
    const args = [];
    let typeTags = "";

    if (pos < buf.length && buf[pos] === 0x2c) { // ','
        const tagEnd = buf.indexOf(0x00, pos);
        if (tagEnd < 0) return null;
        typeTags = buf.toString("utf8", pos + 1, tagEnd);
        pos = (tagEnd + 4) & ~3;

        for (let i = 0; i < typeTags.length; i++) {
            const tag = typeTags[i];
            if (tag === "i") {
                if (pos + 4 > buf.length) return null;
                args.push(buf.readInt32BE(pos));
                pos += 4;
            } else if (tag === "f") {
                if (pos + 4 > buf.length) return null;
                args.push(buf.readFloatBE(pos));
                pos += 4;
            } else if (tag === "s") {
                const sEnd = buf.indexOf(0x00, pos);
                if (sEnd < 0) return null;
                args.push(buf.toString("utf8", pos, sEnd));
                pos = (sEnd + 4) & ~3;
            } else if (tag === "T") {
                args.push(true);
            } else if (tag === "F") {
                args.push(false);
            } else if (tag === "N") {
                args.push(null);
            } else {
                return null;
            }
        }
    }

    return { address, typeTags, args };
}

// Parse either a single OSC packet or a recursive '#bundle' container of timestamped elements.
function parseOscMessages(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return [];

    // Standard OSC Bundle (#bundle\0 + 8-byte timetag + [int32 size, elem]...)
    if (buf.length >= 16 && buf.toString("ascii", 0, 8) === "#bundle\0") {
        const out = [];
        let pos = 16;
        while (pos + 4 <= buf.length) {
            const elemSize = buf.readInt32BE(pos);
            pos += 4;
            if (elemSize <= 0 || pos + elemSize > buf.length) break;
            const nested = parseOscMessages(buf.subarray(pos, pos + elemSize));
            for (const m of nested) out.push(m);
            pos += elemSize;
        }
        return out;
    }

    const single = parseOscPacket(buf);
    return single ? [single] : [];
}

function readJsonBodyStrict(req, maxBytes = 65536) {
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        let overflow = false;
        req.on("data", chunk => {
            size += chunk.length;
            if (size <= maxBytes) chunks.push(chunk);
            else overflow = true;
        });
        req.on("end", () => {
            if (overflow) return resolve({ __error: "Payload too large" });
            const raw = Buffer.concat(chunks).toString("utf8").trim();
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch {
                resolve({ __error: "Invalid JSON body." });
            }
        });
        req.on("error", () => resolve({ __error: "Request stream error." }));
    });
}

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });
    res.end(JSON.stringify(payload));
}

function normalizeOscTarget(cfg = {}, { allowExternalTargets = false } = {}) {
    const host = String(cfg.host || "").trim();
    const port = Number(cfg.port);
    if (!host || /\s/.test(host)) {
        return { ok: false, error: "Invalid target host." };
    }
    if (!allowExternalTargets && !isPrivateOrLocalHostname(host)) {
        return { ok: false, error: "Target host must be localhost or a private LAN IP address." };
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false, error: "Target port must be an integer between 1 and 65535." };
    }
    const id = String(cfg.id || `${host}:${port}`);
    return {
        ok: true,
        target: {
            id,
            host,
            port,
            label: String(cfg.label || "").trim(),
            includeTimers: !!cfg.includeTimers,
            enabled: cfg.enabled !== false
        }
    };
}

// Manages outbound UDP OSC 1.0 feedback targets (Bitfocus Companion, TouchOSC, etc.).
// Filters high-frequency '/atem/gfx/timer/*' packets unless target.includeTimers is enabled.
function createOscFeedbackSender({ addLog, initialTargets = [], allowExternalTargets = false, maxTargets = MAX_OSC_TARGETS } = {}) {
    const logFn = typeof addLog === "function" ? addLog : (() => {});
    const targets = [];
    let sock = null;
    let closed = false;

    function ensureSocket() {
        if (closed) return null;
        if (!sock) {
            sock = dgram.createSocket("udp4");
            sock.on("error", (err) => {
                logFn(`OSC feedback UDP error: ${err?.message || err}`);
            });
            sock.unref?.();
        }
        return sock;
    }

    function listTargets() {
        return targets.map(t => ({ ...t }));
    }

    function addTarget(cfg = {}) {
        const res = normalizeOscTarget(cfg, { allowExternalTargets });
        if (!res.ok) return res;
        const idx = targets.findIndex(t => t.id === res.target.id || (t.host === res.target.host && t.port === res.target.port));
        if (idx >= 0) {
            targets[idx] = { ...targets[idx], ...res.target };
        } else {
            if (targets.length >= maxTargets) {
                return { ok: false, error: `Maximum OSC feedback targets (${maxTargets}) reached.` };
            }
            targets.push(res.target);
        }
        logFn(`OSC feedback target registered: ${res.target.host}:${res.target.port}${res.target.includeTimers ? " (timers)" : ""}`);
        return { ok: true, target: { ...res.target } };
    }

    function removeTarget(idOrHostPort) {
        const needle = String(idOrHostPort || "").trim();
        const idx = targets.findIndex(t => t.id === needle || `${t.host}:${t.port}` === needle);
        if (idx < 0) return { ok: false };
        const [removed] = targets.splice(idx, 1);
        logFn(`OSC feedback target removed: ${removed.host}:${removed.port}`);
        return { ok: true, removed };
    }

    function sendEntries(oscMap = {}, { targetId = null } = {}) {
        const entries = Object.entries(oscMap || {});
        if (!entries.length || !targets.length) return 0;
        const activeTargets = targets.filter(t => t.enabled && (!targetId || t.id === targetId));
        if (!activeTargets.length) return 0;

        const udp = ensureSocket();
        if (!udp) return 0;

        let sent = 0;
        for (const [address, args] of entries) {
            const isTimerAddr = address.startsWith("/atem/gfx/timer/");
            let pkt = null;
            for (const target of activeTargets) {
                if (isTimerAddr && !target.includeTimers) continue;
                if (!pkt) pkt = encodeOscPacket(address, args);
                try {
                    udp.send(pkt, target.port, target.host);
                    sent++;
                } catch {}
            }
        }
        return sent;
    }

    function sendFullSync(oscMap = {}, targetId = null) {
        return sendEntries(oscMap, { targetId });
    }

    function close() {
        closed = true;
        if (sock) {
            try { sock.close(); } catch {}
            sock = null;
        }
    }

    for (const cfg of initialTargets || []) {
        addTarget(cfg);
    }

    return {
        listTargets,
        addTarget,
        removeTarget,
        sendEntries,
        sendFullSync,
        close
    };
}

function checkCompanionAuth(req, res, ctx) {
    if (typeof ctx.authorizeRequest === "function") {
        const auth = ctx.authorizeRequest(req);
        if (!auth?.ok) {
            sendJson(res, auth?.status || 403, { ok: false, error: auth?.error || "Forbidden" });
            return false;
        }
        return true;
    }
    if (typeof ctx.isLocalOrLanRequest === "function" && !ctx.isLocalOrLanRequest(req)) {
        sendJson(res, 403, { ok: false, error: "Forbidden: local or LAN caller required." });
        return false;
    }
    return true;
}

async function handleCompanionApiRequest(req, res, ctx = {}) {
    let urlObj;
    let pathname = "/";
    try {
        urlObj = new URL(req.url || "/", "http://127.0.0.1");
        pathname = typeof ctx.pathname === "string" && ctx.pathname
            ? ctx.pathname
            : path.posix.normalize(decodeURIComponent(urlObj.pathname));
    } catch {
        return false;
    }

    if (pathname === "/api/state") {
        if (req.method !== "GET") {
            sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
            return true;
        }
        if (!checkCompanionAuth(req, res, ctx)) return true;
        const studio = typeof ctx.getStudioState === "function" ? ctx.getStudioState() : null;
        const atem = typeof ctx.getAtemStatus === "function" ? ctx.getAtemStatus() : { connected: false, ip: "", product: "" };
        sendJson(res, 200, { ok: true, studio, atem });
        return true;
    }

    if (pathname === "/api/variables") {
        if (req.method !== "GET") {
            sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
            return true;
        }
        if (!checkCompanionAuth(req, res, ctx)) return true;
        const studio = typeof ctx.getStudioState === "function" ? ctx.getStudioState() : null;
        const atem = typeof ctx.getAtemStatus === "function" ? ctx.getAtemStatus() : { connected: false, ip: "", product: "" };
        const variables = typeof ctx.getFeedbackVariables === "function"
            ? ctx.getFeedbackVariables()
            : buildFeedbackVariables(studio, atem);
        sendJson(res, 200, {
            ok: true,
            variables,
            count: Object.keys(variables || {}).length,
            updatedAt: Date.now()
        });
        return true;
    }

    if (pathname === "/api/events") {
        if (req.method !== "GET") {
            sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
            return true;
        }
        if (!checkCompanionAuth(req, res, ctx)) return true;
        const studio = typeof ctx.getStudioState === "function" ? ctx.getStudioState() : null;
        const atem = typeof ctx.getAtemStatus === "function" ? ctx.getAtemStatus() : { connected: false, ip: "", product: "" };
        const variables = typeof ctx.getFeedbackVariables === "function"
            ? ctx.getFeedbackVariables()
            : buildFeedbackVariables(studio, atem);

        res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive"
        });

        const unregister = typeof ctx.registerSseClient === "function"
            ? ctx.registerSseClient(res, req)
            : null;

        // Send initial snapshot immediately; keepalive timer is unref'd so unit tests exit cleanly.
        try {
            res.write(`event: snapshot\ndata: ${JSON.stringify({ studio, atem, variables, updatedAt: Date.now() })}\n\n`);
        } catch {}

        const keepalive = setInterval(() => {
            try {
                res.write(": keepalive\n\n");
            } catch {
                clearInterval(keepalive);
                if (typeof unregister === "function") unregister();
            }
        }, 20000);
        keepalive.unref?.();

        if (typeof req.on === "function") {
            req.on("close", () => {
                clearInterval(keepalive);
                if (typeof unregister === "function") unregister();
            });
        }
        return true;
    }

    if (pathname === "/api/osc") {
        if (req.method !== "GET") {
            sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
            return true;
        }
        if (!checkCompanionAuth(req, res, ctx)) return true;
        sendJson(res, 200, {
            ok: true,
            version: 2,
            endpoints: {
                state: "GET /api/state",
                variables: "GET /api/variables",
                events: "GET /api/events",
                osc: "GET /api/osc",
                oscTargets: "GET/POST/DELETE /api/osc/targets",
                action: "POST /api/action",
                gfxData: "GET/POST /api/gfx/data"
            },
            udpEnvVar: "ATEM_OSC_PORT",
            feedbackEnvVar: "ATEM_OSC_FEEDBACK",
            oscTargets: typeof ctx.getOscTargets === "function" ? ctx.getOscTargets() : [],
            oscExamples: OSC_EXAMPLES
        });
        return true;
    }

    if (pathname === "/api/osc/targets") {
        if (!checkCompanionAuth(req, res, ctx)) return true;
        if (req.method === "GET") {
            const targets = typeof ctx.getOscTargets === "function" ? ctx.getOscTargets() : [];
            sendJson(res, 200, { ok: true, targets });
            return true;
        }
        if (req.method === "POST") {
            const body = typeof ctx.readJsonBody === "function"
                ? await ctx.readJsonBody(req)
                : await readJsonBodyStrict(req);
            if (!body || typeof body !== "object" || Array.isArray(body) || body.__error) {
                sendJson(res, 400, { ok: false, error: body?.__error || "Invalid JSON body." });
                return true;
            }
            const result = typeof ctx.addOscTarget === "function"
                ? ctx.addOscTarget(body)
                : normalizeOscTarget(body);
            if (!result?.ok) {
                sendJson(res, 400, { ok: false, error: result?.error || "Failed to register OSC target." });
                return true;
            }
            const targets = typeof ctx.getOscTargets === "function" ? ctx.getOscTargets() : [result.target];
            sendJson(res, 200, { ok: true, target: result.target, targets });
            return true;
        }
        if (req.method === "DELETE") {
            let targetId = urlObj.searchParams.get("id") || "";
            if (!targetId) {
                const body = typeof ctx.readJsonBody === "function"
                    ? await ctx.readJsonBody(req)
                    : await readJsonBodyStrict(req);
                if (body && !body.__error) {
                    targetId = body.id || (body.host && body.port ? `${body.host}:${body.port}` : "");
                }
            }
            if (!String(targetId).trim()) {
                sendJson(res, 400, { ok: false, error: "Missing target id." });
                return true;
            }
            const result = typeof ctx.removeOscTarget === "function"
                ? ctx.removeOscTarget(targetId)
                : { ok: false };
            const targets = typeof ctx.getOscTargets === "function" ? ctx.getOscTargets() : [];
            sendJson(res, 200, { ok: true, removed: !!result?.ok, targets });
            return true;
        }
        sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
        return true;
    }

    if (pathname === "/api/gfx/data") {
        if (!checkCompanionAuth(req, res, ctx)) return true;
        if (req.method === "GET") {
            const data = typeof ctx.getGfxData === "function" ? ctx.getGfxData() : {};
            sendJson(res, 200, { ok: true, data });
            return true;
        }
        if (req.method === "POST") {
            const body = typeof ctx.readJsonBody === "function"
                ? await ctx.readJsonBody(req)
                : await readJsonBodyStrict(req);
            if (!body || typeof body !== "object" || Array.isArray(body) || body.__error) {
                sendJson(res, 400, { ok: false, error: body?.__error || "Invalid JSON object." });
                return true;
            }
            const replace = String(req.url || "").includes("replace=1");
            const next = typeof ctx.updateGfxData === "function" ? ctx.updateGfxData(body, { replace }) : body;
            sendJson(res, 200, { ok: true, data: next });
            return true;
        }
        sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
        return true;
    }

    if (pathname === "/api/action") {
        if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
            return true;
        }
        if (!checkCompanionAuth(req, res, ctx)) return true;

        const body = typeof ctx.readJsonBody === "function"
            ? await ctx.readJsonBody(req)
            : await readJsonBodyStrict(req);

        if (!body || typeof body !== "object" || body.__error) {
            sendJson(res, 400, { ok: false, error: body?.__error || "Invalid JSON body." });
            return true;
        }

        const forward = typeof ctx.forwardToStudioClients === "function"
            ? ctx.forwardToStudioClients
            : (() => 0);

        let payload = null;
        let responseMeta = null;

        if (typeof body.osc === "string" || typeof body.address === "string") {
            const address = String(body.osc || body.address).trim();
            if (!address.startsWith("/")) {
                sendJson(res, 400, { ok: false, error: "OSC address must start with '/'." });
                return true;
            }
            const args = Array.isArray(body.args)
                ? body.args
                : (body.arg !== undefined ? [body.arg] : []);
            payload = { type: "oscAction", address, args };
            responseMeta = { mode: "osc", address, args };
        } else {
            const action = (body.action && typeof body.action === "object") ? body.action : body;
            if (!action || typeof action.type !== "string" || !action.type.trim()) {
                sendJson(res, 400, { ok: false, error: "Expected action { type } or { osc }." });
                return true;
            }
            payload = { type: "remoteAction", action };
            responseMeta = { mode: "action", type: action.type };
        }

        // Use correlated Studio ack when dispatcher is supplied; fall back to fire-and-forget for standalone tests.
        if (typeof ctx.dispatchActionWithAck === "function") {
            const ack = await ctx.dispatchActionWithAck(payload, { timeoutMs: 400 });
            const forwardedClients = Number(ack?.forwardedClients) || 0;
            if (forwardedClients === 0) {
                sendJson(res, 200, { ok: true, pending: true, ...responseMeta, forwardedClients: 0 });
                return true;
            }
            if (ack?.ok === false) {
                sendJson(res, 400, {
                    ok: false,
                    ...responseMeta,
                    error: ack.error || "Action rejected by Studio.",
                    action: ack.action || null,
                    forwardedClients
                });
                return true;
            }
            sendJson(res, 200, {
                ok: true,
                ...(ack?.pending ? { pending: true } : {}),
                ...responseMeta,
                ...(ack?.action ? { action: ack.action } : {}),
                forwardedClients
            });
            return true;
        }

        const forwardedClients = forward(payload);
        sendJson(res, 200, { ok: true, ...responseMeta, forwardedClients });
        return true;
    }

    return false;
}

function isOscSourceAllowed(remoteAddress, { allowHosts = null, authEnabled = false, trustLocalhost = true } = {}) {
    const addr = normalizeRemoteAddr(remoteAddress);
    if (!addr) return false;
    if (Array.isArray(allowHosts) && allowHosts.length > 0) {
        return allowHosts.map(h => normalizeRemoteAddr(h)).includes(addr);
    }
    if (!isPrivateOrLocalHostname(addr)) return false;
    if (authEnabled) {
        return !!(trustLocalhost && isLocalAddress(addr));
    }
    return true;
}

function startOptionalOscUdpServer({ port, host = "127.0.0.1", allowHosts = null, shouldAccept = null, onOscMessage, addLog } = {}) {
    const numPort = Number(port);
    if (!Number.isFinite(numPort) || numPort <= 0 || numPort > 65535) return null;

    const sock = dgram.createSocket("udp4");
    const logFn = typeof addLog === "function" ? addLog : (() => {});
    const loggedBlocked = new Set();

    sock.on("error", (err) => {
        logFn(`OSC UDP listener error on port ${numPort}: ${err?.message || err}`);
        try { sock.close(); } catch {}
    });

    sock.on("message", (buf, rinfo) => {
        const allowed = typeof shouldAccept === "function"
            ? !!shouldAccept(rinfo)
            : isOscSourceAllowed(rinfo?.address, { allowHosts });
        if (!allowed) {
            const src = normalizeRemoteAddr(rinfo?.address || "unknown");
            if (!loggedBlocked.has(src) && loggedBlocked.size < 20) {
                loggedBlocked.add(src);
                logFn(`Blocked unauthorized UDP OSC packet from ${src}`);
            }
            return;
        }
        const msgs = parseOscMessages(buf);
        if (!msgs.length || typeof onOscMessage !== "function") return;
        for (const m of msgs) {
            try { onOscMessage(m, rinfo); } catch {}
        }
    });

    const bindHost = host || "127.0.0.1";
    sock.bind(numPort, bindHost, () => {
        logFn(`OSC UDP listener active on ${bindHost}:${numPort}`);
    });

    return sock;
}

module.exports = {
    OSC_EXAMPLES,
    MAX_OSC_TARGETS,
    parseOscPacket,
    parseOscMessages,
    handleCompanionApiRequest,
    startOptionalOscUdpServer,
    createOscFeedbackSender,
    isOscSourceAllowed
};

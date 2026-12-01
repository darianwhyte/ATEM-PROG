// =========================================================================
// BRIDGE ACCESS CONTROL (bridge/auth.js)
//
// Owns: local/private-network detection, token generation and validation,
// bearer/cookie extraction, HttpOnly sessions, and persisted LAN auth config.
// Inputs are socket addresses and request headers; outputs are authorization
// decisions and configuration without requiring a web framework.
// Privileged routes still perform their final role/origin checks in server.js.
// Debug: access failures start here, then move to Origin and WS/HTTP gating.
// Never log or commit generated tokens.
// =========================================================================

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MIN_TOKEN_LENGTH = 12;
const AUTH_COOKIE_NAME = "atem_prog_token";

function normalizeRemoteAddr(rawAddr) {
    return String(rawAddr || "").trim().replace(/^::ffff:/i, "").replace(/^\[|\]$/g, "");
}

function isLocalAddress(rawAddr) {
    const addr = normalizeRemoteAddr(rawAddr).toLowerCase();
    return addr === "127.0.0.1" || addr === "::1" || addr === "localhost";
}

function isPrivateOrLocalHostname(hostname) {
    const h = normalizeRemoteAddr(hostname).toLowerCase();
    if (!h) return false;
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local")) return true;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) return false;
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
}

function generateBridgeToken() {
    return crypto.randomBytes(12).toString("base64url");
}

function validateCustomToken(raw) {
    if (typeof raw !== "string") {
        return { ok: false, error: `Token must be at least ${MIN_TOKEN_LENGTH} characters with no spaces.` };
    }
    const trimmed = raw.trim();
    if (!trimmed || /\s/.test(trimmed) || trimmed.length < MIN_TOKEN_LENGTH) {
        return { ok: false, error: `Token must be at least ${MIN_TOKEN_LENGTH} characters with no spaces.` };
    }
    return { ok: true, token: trimmed };
}

function tokensMatch(candidate, expected) {
    const a = String(candidate || "");
    const b = String(expected || "");
    if (!a || !b) return false;
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) return false;
    try {
        return crypto.timingSafeEqual(bufA, bufB);
    } catch {
        return false;
    }
}

function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader || typeof cookieHeader !== "string") return out;
    cookieHeader.split(";").forEach(pair => {
        const idx = pair.indexOf("=");
        if (idx <= 0) return;
        const k = pair.slice(0, idx).trim();
        const v = pair.slice(idx + 1).trim();
        if (!k) return;
        try {
            out[k] = decodeURIComponent(v);
        } catch {
            out[k] = v;
        }
    });
    return out;
}

function buildSessionCookieHeader(token, { clear = false } = {}) {
    if (clear) {
        return `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
    }
    return `${AUTH_COOKIE_NAME}=${encodeURIComponent(String(token || ""))}; Path=/; HttpOnly; SameSite=Strict`;
}

function extractTokenFromRequest(req) {
    if (!req) return "";
    const headers = req.headers || {};
    let authHeader = headers.authorization || headers.Authorization || "";
    if (Array.isArray(authHeader)) authHeader = authHeader[0] || "";
    const bearerMatch = String(authHeader).match(/^\s*Bearer\s+(.+?)\s*$/i);
    if (bearerMatch && bearerMatch[1]) {
        return bearerMatch[1].trim();
    }

    let xToken = headers["x-atem-token"] || headers["X-ATEM-Token"] || "";
    if (Array.isArray(xToken)) xToken = xToken[0] || "";
    if (String(xToken).trim()) return String(xToken).trim();

    let cookieHeader = headers.cookie || headers.Cookie || "";
    if (Array.isArray(cookieHeader)) cookieHeader = cookieHeader.join("; ");
    const cookies = parseCookies(cookieHeader);
    if (typeof cookies[AUTH_COOKIE_NAME] === "string" && cookies[AUTH_COOKIE_NAME].trim()) {
        return cookies[AUTH_COOKIE_NAME].trim();
    }

    return "";
}

function getDefaultAuthConfigPath() {
    if (process.platform === "win32") {
        const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        return path.join(base, "ATEM-PROG", "bridge-auth.json");
    }
    return path.join(os.homedir(), ".config", "atem-prog", "bridge-auth.json");
}

function parseBoolEnv(raw) {
    if (raw === undefined || raw === null) return null;
    const s = String(raw).trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(s)) return true;
    if (["0", "false", "no", "off"].includes(s)) return false;
    return null;
}

/**
 * Manages shared-token LAN authentication (enabled by default with localhost
 * auto-trusted) alongside always-on localhost/RFC-1918 source boundary checks.
 */
function createBridgeAuth({ configPath = null, env = process.env, persist = true } = {}) {
    const filePath = persist ? (configPath || getDefaultAuthConfigPath()) : null;
    const state = {
        enabled: true,
        trustLocalhost: true,
        token: ""
    };

    if (filePath) {
        try {
            if (fs.existsSync(filePath)) {
                const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
                if (parsed && typeof parsed === "object") {
                    if (typeof parsed.enabled === "boolean") state.enabled = parsed.enabled;
                    if (typeof parsed.trustLocalhost === "boolean") state.trustLocalhost = parsed.trustLocalhost;
                    if (typeof parsed.token === "string") {
                        const checked = validateCustomToken(parsed.token);
                        if (checked.ok) state.token = checked.token;
                    }
                }
            }
        } catch {}
    }

    const envEnabled = parseBoolEnv(env?.ATEM_BRIDGE_AUTH);
    if (envEnabled !== null) state.enabled = envEnabled;

    const envStrict = parseBoolEnv(env?.ATEM_BRIDGE_AUTH_STRICT);
    if (envStrict !== null) state.trustLocalhost = !envStrict;

    if (typeof env?.ATEM_BRIDGE_TOKEN === "string") {
        const checkedEnv = validateCustomToken(env.ATEM_BRIDGE_TOKEN);
        if (checkedEnv.ok) state.token = checkedEnv.token;
    }

    if (state.enabled && !state.token) {
        state.token = generateBridgeToken();
        saveState();
    }

    function saveState() {
        if (!filePath) return;
        try {
            const dir = path.dirname(filePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const json = JSON.stringify({
                enabled: state.enabled,
                trustLocalhost: state.trustLocalhost,
                token: state.token
            }, null, 2);
            if (process.platform !== "win32") {
                fs.writeFileSync(filePath, json, { encoding: "utf8", mode: 0o600 });
            } else {
                fs.writeFileSync(filePath, json, "utf8");
            }
        } catch {}
    }

    function getRemoteAddr(req) {
        return normalizeRemoteAddr(req?.socket?.remoteAddress || "");
    }

    function isLocalRequest(req) {
        return isLocalAddress(getRemoteAddr(req));
    }

    function isLocalOrLanRequest(req) {
        const addr = getRemoteAddr(req);
        return isLocalAddress(addr) || isPrivateOrLocalHostname(addr);
    }

    function verifyToken(candidate) {
        return tokensMatch(candidate, state.token);
    }

    function isAuthorizedRequest(req) {
        const addr = getRemoteAddr(req);
        const isLocal = isLocalAddress(addr);
        const isLan = isPrivateOrLocalHostname(addr);
        if (!isLocal && !isLan) {
            return {
                ok: false,
                status: 403,
                error: "Forbidden: local or LAN caller required.",
                isLocal: false,
                authenticated: false
            };
        }
        if (!state.enabled) {
            return { ok: true, isLocal, authenticated: isLocal };
        }
        if (isLocal && state.trustLocalhost) {
            return { ok: true, isLocal: true, authenticated: true };
        }
        if (verifyToken(extractTokenFromRequest(req))) {
            return { ok: true, isLocal, authenticated: true };
        }
        return {
            ok: false,
            status: 401,
            error: "Unauthorized: valid bridge token required.",
            isLocal,
            authenticated: false
        };
    }

    function getPublicStatus({ includeToken = false } = {}) {
        return {
            enabled: !!state.enabled,
            trustLocalhost: !!state.trustLocalhost,
            tokenConfigured: Boolean(state.token),
            ...(includeToken ? { token: state.token } : {})
        };
    }

    function updateConfig({ enabled, trustLocalhost, token, regenerate } = {}) {
        if (token !== undefined) {
            const v = validateCustomToken(token);
            if (!v.ok) return { ok: false, error: v.error };
            state.token = v.token;
        }
        if (typeof enabled === "boolean") state.enabled = enabled;
        if (typeof trustLocalhost === "boolean") state.trustLocalhost = trustLocalhost;
        if (regenerate === true || (state.enabled && !state.token)) {
            state.token = generateBridgeToken();
        }
        saveState();
        return {
            ok: true,
            ...getPublicStatus({ includeToken: true })
        };
    }

    return {
        isLocalRequest,
        isLocalOrLanRequest,
        isAuthorizedRequest,
        verifyToken,
        getPublicStatus,
        updateConfig
    };
}

module.exports = {
    MIN_TOKEN_LENGTH,
    AUTH_COOKIE_NAME,
    normalizeRemoteAddr,
    isLocalAddress,
    isPrivateOrLocalHostname,
    generateBridgeToken,
    validateCustomToken,
    tokensMatch,
    parseCookies,
    buildSessionCookieHeader,
    extractTokenFromRequest,
    createBridgeAuth
};

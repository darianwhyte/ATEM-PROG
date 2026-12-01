// =========================================================================
// DYNAMIC GFX LIVE OUTPUT TRANSPORT (js/gfx/live-transport.js)
// Owner: webpage-output delivery. Publishes separable GFX channel state locally and over the bridge for `gfx-output.html` browser sources.
// Exports/entry points: ESM transport init/publish functions and helpers for output URL construction.
// Load: ESM by GfxEngine in a browser with `BroadcastChannel`; bridge WebSocket delivery is optional/degrades without a connected `AtemBridge`.
// State/resources: owns a BroadcastChannel and state-provider callback; serializes current output/channel live-slot state without persisting it.
// Flow: GfxEngine publishes -> transport builds `gfxState` -> BroadcastChannel and bridge WS deliver -> output page filters by output/channel/role.
// Troubleshoot: verify same channel name/origin and output query ID first, then bridge readiness and the serialized state provider.
// =========================================================================

const GFX_BC_NAME = "atem_prog_gfx_v1";
let _bc = null;
let _stateProvider = null;
const _openedWindows = new Set();

function ensureBroadcastChannel() {
    if (_bc || typeof BroadcastChannel === "undefined") return _bc;
    try {
        _bc = new BroadcastChannel(GFX_BC_NAME);
        _bc.addEventListener("message", (ev) => {
            if (ev.data?.type === "gfxRequestState" && typeof _stateProvider === "function") {
                const payload = _stateProvider();
                if (payload) {
                    try { _bc.postMessage({ type: "gfxState", gfx: payload }); } catch {}
                }
            }
        });
    } catch {
        _bc = null;
    }
    return _bc;
}

export function registerStateProvider(fn) {
    _stateProvider = typeof fn === "function" ? fn : null;
    ensureBroadcastChannel();
}

export function broadcastGfxState(payload) {
    if (!payload) return;
    const ch = ensureBroadcastChannel();
    if (ch) {
        try { ch.postMessage({ type: "gfxState", gfx: payload }); } catch {}
    }
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.publishGfxState === "function") {
        AtemBridge.publishGfxState(payload);
    }
}

export function getLiveOutputUrl({ outputId = "program", bg = "transparent", ch = "all", role = "fill" } = {}) {
    const params = new URLSearchParams();
    if (outputId) params.set("out", outputId);
    if (bg && bg !== "transparent") params.set("bg", bg);
    if (ch && ch !== "all") params.set("ch", ch);
    if (role && role !== "fill") params.set("role", role);
    const qs = params.toString() ? `?${params.toString()}` : "";

    if (typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:")) {
        return `${location.origin}/gfx${qs}`;
    }
    return `gfx-output.html${qs}`;
}

export function openLiveOutputWindow(opts = {}) {
    if (typeof window === "undefined" || typeof window.open !== "function") return null;
    for (const existing of _openedWindows) {
        if (!existing || existing.closed) _openedWindows.delete(existing);
    }
    const outputId = opts.outputId || "program";
    const outObj = (state?.gfx?.outputs || []).find(o => o.id === outputId);
    const bg = opts.bg || outObj?.bgMode || state?.gfx?.output?.liveBgMode || "transparent";
    const ch = opts.ch || "all";
    const role = opts.role || (bg === "keyMatte" ? "key" : "fill");
    const url = getLiveOutputUrl({ outputId, bg, ch, role });
    const winName = `atem_prog_gfx_${outputId}_${role}_${ch}`;
    const features = opts.features || "width=1280,height=720,menubar=no,toolbar=no,location=no,status=no";
    const win = window.open(url, winName, features);
    if (win) _openedWindows.add(win);
    return win;
}

export function openFillAndKeyPair({ outputId = "program", ch = "all" } = {}) {
    const fill = openLiveOutputWindow({ outputId, bg: "lumaBlack", ch, role: "fill" });
    const key = openLiveOutputWindow({ outputId, bg: "keyMatte", ch, role: "key" });
    return { fill, key };
}

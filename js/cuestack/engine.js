// =========================================================================
// RUN-OF-SHOW CUE STACK ENGINE (js/cuestack/engine.js)
// Owner: Cue Stack domain. Maintains the ordered show rundown and fires validated multi-action cues with waits, standby transport, and look capture.
// Exports/entry points: `CueStackEngine` (ESM/global) with CRUD, go/next/prev/fire/standby/reset, JSON transfer, and subscriptions.
// Load: ESM after `AtemActions`; browser timers support asynchronous `cue.wait` cancellation and UI playback state.
// State/resources: initializes/mutates `state.cueStack`; owns listeners, fire-abort generation, and transient wait timing only.
// Flow: UI/action selects a cue -> steps dispatch sequentially through AtemActions -> wait/cancel token advances state -> subscribers render/persist/feedback.
// Troubleshoot: inspect active/standby indices and abort token first, then cue action validation and wait units/auto-advance handling.
// =========================================================================

import { AtemActions } from "../core/actions.js";

const _listeners = new Set();
let _fireAbortToken = 0;
let _activeWaitTimer = null;
let _activeWaitResolve = null;
let _seq = 1;

function abortInFlightWait() {
    _fireAbortToken++;
    if (_activeWaitTimer !== null) {
        clearTimeout(_activeWaitTimer);
        _activeWaitTimer = null;
    }
    if (_activeWaitResolve) {
        const res = _activeWaitResolve;
        _activeWaitResolve = null;
        res();
    }
}

export const CUE_COLORS = [
    "#0ea5e9", "#22c55e", "#f59e0b", "#ef4444", "#a855f7", "#ec4899", "#64748b"
];

function cloneJson(val) {
    return JSON.parse(JSON.stringify(val));
}

export function formatCueDuration(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    const pad = (x) => String(x).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function parseCueDuration(raw) {
    if (typeof raw === "number") return Math.max(0, Math.round(raw));
    const str = String(raw || "").trim();
    if (!str) return 0;
    if (/^\d+$/.test(str)) return Math.max(0, parseInt(str, 10));
    const parts = str.split(":").map(p => Number(p.trim()));
    if (parts.some(p => !Number.isFinite(p) || p < 0)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
}

function ensureState() {
    if (!state.cueStack || typeof state.cueStack !== "object") {
        state.cueStack = typeof createDefaultCueStackState === "function"
            ? createDefaultCueStackState()
            : { activeIndex: -1, standbyIndex: 0, autoAdvance: true, cues: [] };
    }
    const cs = state.cueStack;
    if (!Array.isArray(cs.cues)) cs.cues = [];
    if (typeof cs.autoAdvance !== "boolean") cs.autoAdvance = true;
    const maxIdx = cs.cues.length - 1;
    if (!Number.isInteger(cs.activeIndex) || cs.activeIndex < -1 || cs.activeIndex > maxIdx) {
        cs.activeIndex = -1;
    }
    if (!cs.cues.length) {
        cs.standbyIndex = 0;
        cs.activeIndex = -1;
    } else if (!Number.isInteger(cs.standbyIndex) || cs.standbyIndex < 0 || cs.standbyIndex > maxIdx) {
        cs.standbyIndex = 0;
    }
    cs.cues.forEach((c, idx) => {
        if (!c || typeof c !== "object") return;
        if (!c.id) c.id = `ros_${Date.now().toString(36)}_${idx}`;
        if (!Array.isArray(c.actions)) c.actions = [];
        if (c.number === undefined) c.number = String(idx + 1);
        if (!c.color) c.color = CUE_COLORS[idx % CUE_COLORS.length];
    });
    return cs;
}

function getState() {
    return ensureState();
}

function getCueIndex(cueIdOrIndex) {
    const cs = ensureState();
    if (!cs.cues.length) return -1;
    if (typeof cueIdOrIndex === "number" && Number.isInteger(cueIdOrIndex)) {
        return cueIdOrIndex >= 0 && cueIdOrIndex < cs.cues.length ? cueIdOrIndex : -1;
    }
    const str = String(cueIdOrIndex ?? "").trim();
    if (!str) return -1;
    const byId = cs.cues.findIndex(c => c.id === str);
    if (byId >= 0) return byId;
    const byNum = cs.cues.findIndex(c => String(c.number || "").trim() === str);
    if (byNum >= 0) return byNum;
    if (/^\d+$/.test(str)) {
        const idx = parseInt(str, 10);
        if (idx >= 0 && idx < cs.cues.length) return idx;
    }
    return -1;
}

function getCue(cueIdOrIndex) {
    const cs = ensureState();
    const idx = getCueIndex(cueIdOrIndex);
    return idx >= 0 ? cs.cues[idx] : null;
}

// Broadcast cue stack mutations; navigation-only standby moves ("cueStackSelect") skip Undo history.
function notify(reason = "cueStack") {
    const cs = ensureState();
    _listeners.forEach(fn => {
        try { fn({ reason, cueStack: cs }); } catch (err) { console.error(err); }
    });
    if (reason !== "cueStackSelect") {
        if (typeof HistoryManager !== "undefined") HistoryManager.scheduleCommit?.();
    }
    if (typeof StateStorage !== "undefined") StateStorage.scheduleSave?.();
    if (typeof AtemBridge !== "undefined") AtemBridge.publishStudioStateNow?.();
    if (typeof AppUI !== "undefined") AppUI.refresh?.(reason);
}

function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    _listeners.add(fn);
    return () => _listeners.delete(fn);
}

function srcLabel(srcId) {
    if (!srcId) return "None";
    if (typeof getSourceShortName === "function") return getSourceShortName(srcId) || srcId;
    return srcId;
}

export function summarizeAction(act) {
    if (!act || !act.type) return "Action";
    const t = act.type;
    const meNum = (Number(act.me ?? 0) || 0) + 1;
    if (t === "me.setProgram") return `M/${meNum} PGM → ${srcLabel(act.source)}`;
    if (t === "me.setPreview") return `M/${meNum} PVW → ${srcLabel(act.source)}`;
    if (t === "me.cut") return `M/${meNum} CUT`;
    if (t === "me.auto") return `M/${meNum} AUTO`;
    if (t === "me.ftb") return `M/${meNum} FTB`;
    if (t === "dsk.setOnAir") return `DSK ${(Number(act.dsk ?? 0) || 0) + 1} ${act.enabled === false ? "OFF" : "ON"}`;
    if (t === "dsk.auto") return `DSK ${(Number(act.dsk ?? 0) || 0) + 1} AUTO`;
    if (t === "aux.setSource") return `AUX ${Number(act.aux ?? 1) || 1} → ${srcLabel(act.source)}`;
    if (t === "ss.applyPreset") return `SS Preset: ${act.presetId || "?"}`;
    if (t === "macro.run") {
        const mIdx = Number(act.index ?? 0) || 0;
        const mName = state?.macros?.[mIdx]?.name;
        return `Macro #${mIdx + 1}${mName ? ` (${mName})` : ""}`;
    }
    if (t === "gfx.take" || t === "gfx.toggle") {
        const cue = state?.gfx?.cues?.find(c => c.id === act.cueId);
        return `GFX ${t === "gfx.toggle" ? "Toggle" : "Take"}: ${cue?.name || act.cueId || "First"}`;
    }
    if (t === "gfx.out") return `GFX Out (${act.outputId || "program"})`;
    if (t === "gfx.outAll") return "GFX Out All";
    if (t === "gfx.timerStart") return "Timer Start";
    if (t === "gfx.timerPause") return "Timer Pause";
    if (t === "gfx.timerReset") return "Timer Reset";
    if (t === "gfx.timerMessage") return act.visible === false ? "Timer Msg Hide" : `Msg: "${String(act.message || "").slice(0, 18)}"`;
    if (t === "stream.start") return "Stream Start";
    if (t === "stream.stop") return "Stream Stop";
    if (t === "record.start") return "Record Start";
    if (t === "record.stop") return "Record Stop";
    if (t === "cue.wait") return `Wait ${Math.max(0, Number(act.ms) || 0)}ms`;
    return t;
}

function addCue(opts = {}, insertAfterIdx = null) {
    const cs = ensureState();
    const id = String(opts.id || `ros_${Date.now().toString(36)}_${_seq++}`);
    const nextNum = String(opts.number || (cs.cues.length + 1));
    const cue = {
        id,
        number: nextNum,
        title: String(opts.title || `Cue ${nextNum}`),
        notes: String(opts.notes || ""),
        color: String(opts.color || CUE_COLORS[cs.cues.length % CUE_COLORS.length]),
        durationSec: Math.max(0, Number(opts.durationSec) || 0),
        actions: Array.isArray(opts.actions) ? cloneJson(opts.actions) : []
    };
    if (Number.isInteger(insertAfterIdx) && insertAfterIdx >= 0 && insertAfterIdx < cs.cues.length) {
        cs.cues.splice(insertAfterIdx + 1, 0, cue);
        cs.standbyIndex = insertAfterIdx + 1;
    } else {
        cs.cues.push(cue);
        cs.standbyIndex = cs.cues.length - 1;
    }
    notify("cueStack");
    return cue;
}

function updateCue(cueId, patch = {}) {
    const cue = getCue(cueId);
    if (!cue || !patch || typeof patch !== "object") return null;
    if (patch.number !== undefined) cue.number = String(patch.number);
    if (patch.title !== undefined) cue.title = String(patch.title);
    if (patch.notes !== undefined) cue.notes = String(patch.notes);
    if (patch.color !== undefined) cue.color = String(patch.color);
    if (patch.durationSec !== undefined) cue.durationSec = Math.max(0, Number(patch.durationSec) || 0);
    if (Array.isArray(patch.actions)) cue.actions = cloneJson(patch.actions);
    notify("cueStack");
    return cue;
}

function deleteCue(cueId) {
    const cs = ensureState();
    const idx = getCueIndex(cueId);
    if (idx < 0) return false;
    abortInFlightWait();
    cs.cues.splice(idx, 1);
    if (!cs.cues.length) {
        cs.activeIndex = -1;
        cs.standbyIndex = 0;
    } else {
        if (cs.activeIndex === idx) cs.activeIndex = -1;
        else if (cs.activeIndex > idx) cs.activeIndex--;
        if (cs.standbyIndex >= cs.cues.length) cs.standbyIndex = cs.cues.length - 1;
        else if (cs.standbyIndex > idx) cs.standbyIndex--;
    }
    notify("cueStack");
    return true;
}

function duplicateCue(cueId) {
    const cs = ensureState();
    const idx = getCueIndex(cueId);
    if (idx < 0) return null;
    const orig = cs.cues[idx];
    return addCue({
        number: `${orig.number || idx + 1}b`,
        title: `${orig.title} (Copy)`,
        notes: orig.notes,
        color: orig.color,
        durationSec: orig.durationSec,
        actions: orig.actions
    }, idx);
}

function moveCue(cueId, delta) {
    const cs = ensureState();
    const idx = getCueIndex(cueId);
    const target = idx + (delta > 0 ? 1 : -1);
    if (idx < 0 || target < 0 || target >= cs.cues.length) return false;
    const activeCueId = cs.activeIndex >= 0 ? cs.cues[cs.activeIndex]?.id : null;
    const standbyCueId = cs.cues[cs.standbyIndex]?.id || null;
    const [item] = cs.cues.splice(idx, 1);
    cs.cues.splice(target, 0, item);
    cs.activeIndex = activeCueId ? cs.cues.findIndex(c => c.id === activeCueId) : -1;
    if (standbyCueId) {
        const s = cs.cues.findIndex(c => c.id === standbyCueId);
        if (s >= 0) cs.standbyIndex = s;
    }
    notify("cueStack");
    return true;
}

function addCueAction(cueId, action) {
    const cue = getCue(cueId);
    if (!cue || !action?.type) return false;
    cue.actions.push(cloneJson(action));
    notify("cueStack");
    return true;
}

function updateCueAction(cueId, actionIdx, patch = {}) {
    const cue = getCue(cueId);
    const act = cue?.actions?.[actionIdx];
    if (!act || !patch || typeof patch !== "object") return false;
    Object.assign(act, patch);
    notify("cueStack");
    return true;
}

function removeCueAction(cueId, actionIdx) {
    const cue = getCue(cueId);
    if (!cue || actionIdx < 0 || actionIdx >= cue.actions.length) return false;
    cue.actions.splice(actionIdx, 1);
    notify("cueStack");
    return true;
}

function moveCueAction(cueId, actionIdx, delta) {
    const cue = getCue(cueId);
    const target = actionIdx + (delta > 0 ? 1 : -1);
    if (!cue || actionIdx < 0 || target < 0 || target >= cue.actions.length) return false;
    const [item] = cue.actions.splice(actionIdx, 1);
    cue.actions.splice(target, 0, item);
    notify("cueStack");
    return true;
}

function captureCurrentStateAsCue(title = "") {
    const cs = ensureState();
    const actions = [];
    const me0 = state?.workspaces?.find(w => w.type === "me" && w.resourceId === 0);
    if (me0?.data?.source) {
        actions.push({ type: "me.setProgram", me: 0, source: me0.data.source });
    }
    (state?.dsks || []).forEach(d => {
        if (d?.enabled) actions.push({ type: "dsk.setOnAir", dsk: d.id, enabled: true });
    });
    const liveSlots = state?.gfx?.liveSlots || {};
    const seenGfx = new Set();
    Object.values(liveSlots).forEach(s => {
        if (s?.state === "on" && s.onAirCueId && !seenGfx.has(s.onAirCueId)) {
            seenGfx.add(s.onAirCueId);
            actions.push({ type: "gfx.take", cueId: s.onAirCueId });
        }
    });
    const insertIdx = cs.cues.length ? cs.standbyIndex : null;
    return addCue({
        title: title || `Snapshot Look #${cs.cues.length + 1}`,
        notes: "Captured from current live studio look",
        actions
    }, insertIdx);
}

// Fire a cue sequentially through AtemActions; _fireAbortToken cancels any in-flight
// cue.wait delay immediately if the operator calls another GO or Reset before it finishes.
async function fireCue(cueIdOrIndex) {
    const cs = ensureState();
    const idx = getCueIndex(cueIdOrIndex);
    if (idx < 0) return { ok: false, error: "Cue not found" };
    const cue = cs.cues[idx];
    abortInFlightWait();
    const token = _fireAbortToken;

    cs.activeIndex = idx;
    if (cs.autoAdvance) {
        cs.standbyIndex = (idx + 1 < cs.cues.length) ? idx + 1 : idx;
    } else {
        cs.standbyIndex = idx;
    }
    notify("cueStackGo");

    const results = [];
    const actionsSnap = cloneJson(cue.actions || []);
    for (const act of actionsSnap) {
        if (token !== _fireAbortToken) {
            return { ok: true, aborted: true, cueId: cue.id, firedIndex: idx, results };
        }
        if (!act || !act.type) continue;
        if (act.type === "cue.wait") {
            const ms = Math.max(0, Math.min(30000, Number(act.ms) || 0));
            if (ms > 0) {
                await new Promise(resolve => {
                    _activeWaitResolve = () => {
                        _activeWaitTimer = null;
                        _activeWaitResolve = null;
                        resolve();
                    };
                    _activeWaitTimer = setTimeout(_activeWaitResolve, ms);
                });
            }
            if (token !== _fireAbortToken) {
                return { ok: true, aborted: true, cueId: cue.id, firedIndex: idx, results };
            }
            results.push({ type: "cue.wait", ok: true, ms });
            continue;
        }
        const res = AtemActions.dispatch(act);
        results.push({ type: act.type, ok: !!res.ok, error: res.error || null });
    }
    return { ok: true, cueId: cue.id, firedIndex: idx, results };
}

function go() {
    const cs = ensureState();
    if (!cs.cues.length) return Promise.resolve({ ok: false, error: "Cue stack is empty" });
    const targetIdx = Math.max(0, Math.min(cs.cues.length - 1, cs.standbyIndex || 0));
    return fireCue(targetIdx);
}

function standby(cueIdOrIndex) {
    const cs = ensureState();
    const idx = getCueIndex(cueIdOrIndex);
    if (idx < 0) return false;
    cs.standbyIndex = idx;
    notify("cueStackSelect");
    return true;
}

function next() {
    const cs = ensureState();
    if (!cs.cues.length) return false;
    cs.standbyIndex = Math.min(cs.cues.length - 1, Math.max(0, cs.standbyIndex) + 1);
    notify("cueStackSelect");
    return true;
}

function prev() {
    const cs = ensureState();
    if (!cs.cues.length) return false;
    cs.standbyIndex = Math.max(0, Math.min(cs.cues.length - 1, cs.standbyIndex) - 1);
    notify("cueStackSelect");
    return true;
}

function resetShow() {
    const cs = ensureState();
    abortInFlightWait();
    cs.activeIndex = -1;
    cs.standbyIndex = 0;
    notify("cueStack");
    return true;
}

function setAutoAdvance(enabled) {
    const cs = ensureState();
    cs.autoAdvance = !!enabled;
    notify("cueStackSelect");
    return cs.autoAdvance;
}

function exportJson() {
    const cs = ensureState();
    return {
        format: "atem-prog-cuestack",
        version: 1,
        exportedAt: new Date().toISOString(),
        projectName: state?.projectName || "Untitled Show",
        autoAdvance: cs.autoAdvance,
        cues: cloneJson(cs.cues)
    };
}

function importJson(rawInput, { replace = true } = {}) {
    let parsed = rawInput;
    if (typeof rawInput === "string") {
        try {
            parsed = JSON.parse(rawInput);
        } catch (err) {
            return { ok: false, error: err?.message || "Invalid JSON" };
        }
    }
    const rawCues = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.cues) ? parsed.cues : null);
    if (!Array.isArray(rawCues) || !rawCues.length) {
        return { ok: false, error: "No cues found in Cue Stack JSON" };
    }

    const cs = ensureState();
    const clean = [];
    const usedIds = replace ? new Set() : new Set(cs.cues.map(c => c.id));
    rawCues.forEach((raw, idx) => {
        if (!raw || typeof raw !== "object") return;
        let id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `ros_${Date.now().toString(36)}_${idx}`;
        if (usedIds.has(id)) id = `${id}_${_seq++}`;
        usedIds.add(id);
        clean.push({
            id,
            number: String(raw.number ?? (idx + 1)),
            title: String(raw.title || `Cue ${idx + 1}`),
            notes: String(raw.notes || ""),
            color: String(raw.color || CUE_COLORS[idx % CUE_COLORS.length]),
            durationSec: Math.max(0, Number(raw.durationSec) || 0),
            actions: Array.isArray(raw.actions) ? cloneJson(raw.actions.filter(a => a && typeof a.type === "string")) : []
        });
    });

    if (!clean.length) return { ok: false, error: "No valid cues found" };
    if (replace) {
        abortInFlightWait();
        cs.cues = clean;
        cs.activeIndex = -1;
        cs.standbyIndex = 0;
        if (typeof parsed?.autoAdvance === "boolean") cs.autoAdvance = parsed.autoAdvance;
    } else {
        cs.cues.push(...clean);
    }
    notify("cueStack");
    return { ok: true, count: clean.length };
}

export const CueStackEngine = {
    CUE_COLORS,
    ensureState,
    getState,
    getCue,
    getCueIndex,
    subscribe,
    formatDuration: formatCueDuration,
    parseDuration: parseCueDuration,
    summarizeAction,
    addCue,
    updateCue,
    deleteCue,
    duplicateCue,
    moveCue,
    addCueAction,
    updateCueAction,
    removeCueAction,
    moveCueAction,
    captureCurrentStateAsCue,
    fireCue,
    go,
    standby,
    next,
    prev,
    resetShow,
    setAutoAdvance,
    exportJson,
    importJson
};

if (typeof window !== "undefined") {
    window.CueStackEngine = CueStackEngine;
}
export default CueStackEngine;

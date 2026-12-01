// =========================================================================
// BROADCAST GFX ENGINE (js/gfx/engine.js)
// Owner: graphics domain state. Manages outputs/channels, cues, Data Lists, timers, live JSON feeds, custom templates, and static/dynamic render paths.
// Exports/entry points: `GfxEngine` (ESM/global) with cue/output/channel CRUD, playback/timer/data APIs, subscriptions, and tick control.
// Load: ESM after templates/transport/global state; browser timers/DOM may be used by caller-specific rendering and feeds.
// State/resources: initializes and mutates `state.gfx`, including `outputs`, `channels`, `liveSlots`, cues, timers, Data Lists, and feeds.
// Flow: UI/actions mutate cues -> notify subscribers -> local/bridge live transport publishes or rasterizer uploads MP stills -> timer ticks stay history-light.
// Troubleshoot: inspect output/channel/cue IDs and initialization first, then transport-vs-rasterizer path selection and timer/feed tick reasons.
// =========================================================================

import {
    GFX_TEMPLATES,
    getBuiltinTemplate,
    getAllTemplates,
    parseDurationToSec,
    parseTimeOfDayTodayMs,
    computeGapSec,
    computeTimerState,
    extractTemplateFields,
    convertVisualTemplateToHtml,
    normalizeCueTransform,
    resolveCueFields,
    renderCueHtml,
    sanitizeCustomHtml,
    canPrebakeCue
} from "./templates.js";
import {
    getScratchSlotPair,
    saveCueToMediaPoolSlot,
    pushCuePathA,
    clearPathA,
    bakeCueListToMediaPool,
    bakeAllCuesToMediaPool
} from "./rasterizer.js";
import {
    broadcastGfxState,
    registerStateProvider,
    openLiveOutputWindow,
    openFillAndKeyPair,
    getLiveOutputUrl
} from "./live-transport.js";

const _listeners = new Set();
const _autoOutTimers = new Map();
const _cycleCounters = new Map();
const _sessionId = `gfx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
let _tickInterval = null;
let _pollTimer = null;
let _seq = 0;

function ensureGfxState() {
    if (!state.gfx || typeof state.gfx !== "object") {
        state.gfx = typeof createDefaultGfxState === "function"
            ? createDefaultGfxState()
            : { theme: {}, output: {}, outputs: [], channels: [], liveSlots: {}, cues: [], customTemplates: [], timers: {}, dataFeed: { data: {} } };
    }
    state.gfx.theme ??= {};
    state.gfx.output ??= {
        mode: "webpage",
        assignedMPs: [0],
        mediaPlayerIndex: 0,
        swapStrategy: "fadeSwap",
        fadeOutDurationMs: 1000,
        swapHoldMs: 120,
        pingPongSlots: [18, 19],
        autoDskIndex: 0,
        autoDskMode: "auto",
        liveBgMode: "transparent",
        autoPushHardware: true
    };
    if (!state.gfx.output.mode) {
        state.gfx.output.mode = state.gfx.output.activePath === "mediaPool" ? "atemMp" : "webpage";
    }
    if (!Array.isArray(state.gfx.output.assignedMPs) || !state.gfx.output.assignedMPs.length) {
        state.gfx.output.assignedMPs = [Number(state.gfx.output.mediaPlayerIndex) || 0];
    }
    if (!Array.isArray(state.gfx.outputs) || !state.gfx.outputs.length) {
        state.gfx.outputs = [
            { id: "program", name: "Program GFX", bgMode: "transparent", fillInput: "", keyInput: "", autoKeyTarget: "none" },
            { id: "foldback", name: "Stage Foldback", bgMode: "lumaBlack", fillInput: "", keyInput: "", autoKeyTarget: "none" }
        ];
    }
    if (!Array.isArray(state.gfx.channels) || !state.gfx.channels.length) {
        state.gfx.channels = [
            { id: "main", name: "Main / L3", onAirCueId: null, previewCueId: null, state: "off", revision: 0 },
            { id: "bug", name: "Corner Bug", onAirCueId: null, previewCueId: null, state: "off", revision: 0 },
            { id: "ticker", name: "Ticker / Bar", onAirCueId: null, previewCueId: null, state: "off", revision: 0 }
        ];
    }
    state.gfx.channels.forEach(channel => {
        channel.renderer = channel.renderer === "atemMp" ? "atemMp" : "webpage";
        channel.composition ??= "";
        channel.layout ??= "overlay";
        channel.downstreamUse ??= "";
        channel.fillInput ??= "";
        channel.keyInput ??= "";
        channel.autoKeyTarget ??= "none";
    });
    if (!state.gfx.liveSlots || typeof state.gfx.liveSlots !== "object") {
        state.gfx.liveSlots = {};
    }
    if (!Array.isArray(state.gfx.cues)) state.gfx.cues = [];
    const defaultOutId = state.gfx.outputs[0]?.id || "program";
    state.gfx.cues.forEach(c => {
        if (!c) return;
        if (!state.gfx.outputs.some(output => output.id === c.outputId)) c.outputId = defaultOutId;
        if (!state.gfx.channels.some(channel => channel.id === c.channelId)) c.channelId = state.gfx.channels[0]?.id || "main";
        normalizeDesignInstance(c);
    });
    if (!Array.isArray(state.gfx.customTemplates)) state.gfx.customTemplates = [];
    if (!state.gfx.timers || typeof state.gfx.timers !== "object") state.gfx.timers = {};
    normalizeOutputCompositions(state.gfx);
    if (!state.gfx.dataFeed || typeof state.gfx.dataFeed !== "object") {
        state.gfx.dataFeed = { url: "", pollMs: 3000, enabled: false, data: {}, lastUpdated: 0, lastError: "" };
    }
    return state.gfx;
}

function normalizeOutputLayer(output, cue, index = 0) {
        const channel = state.gfx.channels.find(ch => ch.id === cue.channelId) || state.gfx.channels[0];
        const tpl = (state.gfx.customTemplates || []).find(t => t.id === cue.templateId) || getBuiltinTemplate(cue.templateId);
        const browserOnly = tpl?.hasTimer || !!state.gfx.timers?.[cue.id] || !canPrebakeCue(cue, tpl).allowed;
        return {
            id: `layer_${cue.id}`,
            name: channel?.name || cue.channelId || `Layer ${index + 1}`,
            channelId: cue.channelId || channel?.id || "main",
            designInstanceId: cue.designInstanceId || cue.id,
            visible: true,
            order: index,
            renderer: browserOnly ? "webpage" : (output.renderer || channel?.renderer || state.gfx.output.mode || "webpage")
        };
    }

function normalizeOutputCompositions(gfx) {
        gfx.outputs.forEach(output => {
            const raw = Array.isArray(output.layers) ? output.layers : [];
            const layerByDesign = new Map(raw.filter(l => l?.designInstanceId).map(l => [l.designInstanceId, l]));
            const legacy = gfx.cues.filter(c => (c.outputId || gfx.outputs[0]?.id) === output.id);
            const migrated = output._compositionInitialized || Array.isArray(output.layers)
                ? [...raw]
                : legacy.map((cue, idx) => {
                const existing = layerByDesign.get(cue.designInstanceId || cue.id);
                return {
                    ...normalizeOutputLayer(output, cue, idx),
                    ...(existing || {}),
                    id: existing?.id || `layer_${cue.id}`,
                    designInstanceId: cue.designInstanceId || cue.id,
                    order: Number.isFinite(existing?.order) ? existing.order : idx
                };
                });
            output.layers = migrated.filter(layer => {
                const cue = gfx.cues.find(item => (item.designInstanceId || item.id) === layer?.designInstanceId);
                return !!cue && (cue.outputId || gfx.outputs[0]?.id) === output.id;
            });
            output._compositionInitialized = true;
            output.layers.sort((a, b) => Number(a.order) - Number(b.order));
            output.layers.forEach((layer, index) => {
                layer.order = index;
                layer.visible = layer.visible !== false;
                const cue = gfx.cues.find(item => (item.designInstanceId || item.id) === layer.designInstanceId);
                const tpl = (gfx.customTemplates || []).find(t => t.id === cue?.templateId) || getBuiltinTemplate(cue?.templateId);
                if (cue && (tpl?.hasTimer || gfx.timers?.[cue.id] || !canPrebakeCue(cue, tpl).allowed)) layer.renderer = "webpage";
            });
            output.renderer = output.renderer === "atemMp" ? "atemMp" : "webpage";
            output.fillInput ??= "";
            output.keyInput ??= "";
            output.autoKeyTarget ??= "none";
        });
    }

function normalizeFieldGroup(cue, rawGroup, index = 0) {
    const tpl = (state.gfx?.customTemplates || []).find(t => t.id === cue.templateId)
        || getBuiltinTemplate(cue.templateId)
        || { listFields: [], listLabel: "Records" };
    const fields = Array.isArray(rawGroup?.fields) && rawGroup.fields.length
        ? rawGroup.fields.map(fd => {
            const raw = typeof fd === "string" ? { key: fd, label: fd } : { ...fd };
            return { ...(tpl.fields || []).find(field => field.key === raw.key), ...raw };
        })
        : (tpl.listFields || []).map(fd => ({ ...fd }));
    const rows = Array.isArray(rawGroup?.rows)
        ? rawGroup.rows
        : (index === 0 && Array.isArray(cue.items) ? cue.items : []);
    const staged = Number.isInteger(rawGroup?.stagedRowIndex)
        ? rawGroup.stagedRowIndex
        : Math.max(0, Number(cue.activeItemIndex) || 0);
    const applied = Number.isInteger(rawGroup?.appliedRowIndex)
        ? rawGroup.appliedRowIndex
        : Math.max(0, Number(cue.activeItemIndex) || 0);
    return {
        id: String(rawGroup?.id || (index === 0 ? "primary" : `group_${index + 1}`)),
        name: String(rawGroup?.name || (index === 0 ? (tpl.listLabel || "Records") : `Linked Group ${index + 1}`)),
        fields,
        rows,
        source: { type: "manual", ...(rawGroup?.source || {}) },
        requiredFields: Array.isArray(rawGroup?.requiredFields)
            ? [...rawGroup.requiredFields]
            : (fields[0] ? [fields[0].key] : []),
        optionalBlankMode: rawGroup?.optionalBlankMode === "blank" ? "blank" : "retain",
        stagedRowIndex: rows.length ? Math.max(0, Math.min(rows.length - 1, staged)) : 0,
        appliedRowIndex: rows.length ? Math.max(0, Math.min(rows.length - 1, applied)) : 0
    };
}

// Cues remain the persisted identity and rendering object. `designInstanceId`
// and fieldGroups are compatibility overlays, so older shows stay addressable.
function normalizeDesignInstance(cue) {
    if (!cue || typeof cue !== "object") return cue;
    cue.designInstanceId ||= String(cue.id || "");
    cue.fields ??= {};
    cue.fieldBindings ??= {};
    cue.fieldRuntime ??= {};
    const tpl = (state.gfx?.customTemplates || []).find(t => t.id === cue.templateId);
    if (tpl?.fields) {
        tpl.fields.forEach(field => {
            if (cue.fieldRuntime[field.key] === undefined) cue.fieldRuntime[field.key] = field.runtime === true;
        });
    }
    cue.items = Array.isArray(cue.items) ? cue.items : [];
    const rawGroups = Array.isArray(cue.fieldGroups) ? cue.fieldGroups : [];
    cue.fieldGroups = rawGroups.length
        ? rawGroups.map((group, idx) => Object.assign(group && typeof group === "object" ? group : {}, normalizeFieldGroup(cue, group, idx)))
        : [normalizeFieldGroup(cue, null, 0)];
    // Preserve the existing Data List API while allowing additional independent
    // linked tables. The primary group owns the legacy cue.items array.
    cue.items = cue.fieldGroups[0].rows;
    cue.fieldGroups.slice(1).forEach(group => {
        group.rows = group.rows || [];
    });
    return cue;
}

function getOutputMode() {
    const raw = ensureGfxState().output.mode;
    return raw === "atemMp" ? "atemMp" : "webpage";
}

function getOutputs() {
    return ensureGfxState().outputs;
}

function getOutput(outputId) {
    const list = getOutputs();
    return list.find(o => o.id === outputId) || list[0] || null;
}

function getSlotKey(outputId, channelId) {
    return `${outputId || "program"}:${channelId || "main"}`;
}

// Resolve or lazily allocate a separable output layer slot keyed by "<outputId>:<channelId>".
// Keeps e.g. ?out=foldback speaker timers independent from ?out=program lower thirds.
function getSlot(outputId, channelId) {
    const g = ensureGfxState();
    const outId = getOutput(outputId)?.id || "program";
    const chId = (g.channels.find(c => c.id === channelId)?.id) || "main";
    const key = getSlotKey(outId, chId);
    if (!g.liveSlots[key]) {
        const legacyCh = outId === "program" ? g.channels.find(c => c.id === chId) : null;
        g.liveSlots[key] = {
            outputId: outId,
            channelId: chId,
            onAirCueId: legacyCh?.onAirCueId || null,
            previewCueId: legacyCh?.previewCueId || null,
            state: legacyCh?.state || "off",
            revision: legacyCh?.revision || 0
        };
    }
    return g.liveSlots[key];
}

function syncLegacyChannelMirror(slot) {
    if (!slot || slot.outputId !== "program") return;
    const ch = ensureGfxState().channels.find(c => c.id === slot.channelId);
    if (!ch) return;
    ch.onAirCueId = slot.onAirCueId;
    ch.previewCueId = slot.previewCueId;
    ch.state = slot.state;
    ch.revision = slot.revision;
}

function getOutputSlots(outputId) {
    const g = ensureGfxState();
    const outId = getOutput(outputId)?.id || "program";
    return g.channels.map(ch => getSlot(outId, ch.id));
}

function getTemplate(templateId) {
    const g = ensureGfxState();
    return g.customTemplates.find(t => t.id === templateId) || getBuiltinTemplate(templateId);
}

function getCue(cueId) {
    return ensureGfxState().cues.find(c => c.id === cueId || c.designInstanceId === cueId) || null;
}

function getChannel(channelId, outputId = "program") {
    return getSlot(outputId, channelId);
}

function getFieldGroups(cueOrId) {
    const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
    return cue ? normalizeDesignInstance(cue).fieldGroups : [];
}

function getCueCapabilities(cueOrId) {
    const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
    if (!cue) return { dynamic: false, browserOnly: false, prerenderedMp: true, reasons: [] };
    const tpl = getTemplate(cue.templateId);
    const groups = getFieldGroups(cue);
    const reasons = [];
    if (tpl?.hasTimer || ensureGfxState().timers?.[cue.id]) reasons.push("timer");
    if (Object.values(cue.fieldBindings || {}).some(Boolean)) reasons.push("data-binding");
    if (Object.values(cue.fields || {}).some(v => /\{\{\s*feed\./.test(String(v || "")))) reasons.push("data-feed");
    if (groups.some(group => group.source?.type !== "static" && group.rows?.length)) reasons.push("dynamic-rows");
    if (tpl?.fields?.some(field => field.runtime === true)) reasons.push("dynamic-fields");
    if (!canPrebakeCue(cue, tpl).allowed && !reasons.length) reasons.push("dynamic-template");
    const dynamic = reasons.length > 0;
    return { dynamic, browserOnly: dynamic, prerenderedMp: !dynamic, reasons: [...new Set(reasons)] };
}

function getGroupRowStatus(cueOrId, groupId, rowIndex) {
    const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
    const groups = cue?.fieldGroups?.length ? cue.fieldGroups : getFieldGroups(cue);
    const group = groups.find(g => g.id === groupId) || null;
    const row = group?.rows?.[rowIndex];
    if (!group || !row) return { valid: false, hidden: false, reason: "Record not found" };
    const activeKeys = new Set(group.fields.filter(field => field.runtime !== false).map(field => field.key));
    const missing = group.requiredFields.filter(key => activeKeys.has(key) && String(row[key] ?? "").trim() === "");
    return missing.length
        ? { valid: false, hidden: true, reason: `Required field${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}` }
        : { valid: true, hidden: false, reason: "" };
}

function updateFieldGroup(cueId, groupId, patch = {}) {
    const cue = getCue(cueId);
    const group = getFieldGroups(cue).find(g => g.id === groupId);
    if (!group) return null;
    if (patch.name !== undefined) group.name = String(patch.name || group.id);
    if (patch.requiredFields !== undefined) group.requiredFields = Array.isArray(patch.requiredFields) ? [...patch.requiredFields] : [];
    if (patch.optionalBlankMode === "retain" || patch.optionalBlankMode === "blank") group.optionalBlankMode = patch.optionalBlankMode;
    if (patch.source && typeof patch.source === "object") group.source = { ...(group.source || {}), ...patch.source };
    notify({ reason: "gfxFieldGroup", broadcast: false });
    return group;
}

function addFieldGroup(cueId, opts = {}) {
    const cue = getCue(cueId);
    if (!cue) return null;
    const tpl = getTemplate(cue.templateId);
    const fields = Array.isArray(opts.fields) && opts.fields.length
        ? opts.fields.map(fd => typeof fd === "string" ? { key: fd, label: fd } : { ...fd })
        : (tpl.fields || []).map(fd => ({ key: fd.key, label: fd.label }));
    const used = new Set(getFieldGroups(cue).map(g => g.id));
    const baseId = String(opts.id || opts.name || `linked_${cue.fieldGroups.length + 1}`)
        .toLowerCase().replace(/[^a-z0-9_-]+/g, "_") || "linked";
    let id = baseId;
    let suffix = 2;
    while (used.has(id)) id = `${baseId}_${suffix++}`;
    const group = normalizeFieldGroup(cue, {
        id,
        name: opts.name || `Linked Group ${cue.fieldGroups.length}`,
        fields,
        rows: Array.isArray(opts.rows) ? opts.rows.map(row => ({ ...row })) : [],
        source: opts.source || { type: "manual" },
        requiredFields: Array.isArray(opts.requiredFields) ? opts.requiredFields : (fields[0] ? [fields[0].key] : []),
        optionalBlankMode: opts.optionalBlankMode || "retain",
        stagedRowIndex: 0,
        appliedRowIndex: 0
    }, cue.fieldGroups.length);
    cue.fieldGroups.push(group);
    notify({ reason: "gfxFieldGroup", broadcast: false });
    return group;
}

function updateFieldGroupRow(cueId, groupId, rowIndex, patch = {}) {
    const cue = getCue(cueId);
    const group = getFieldGroups(cue).find(g => g.id === groupId);
    const row = group?.rows?.[rowIndex];
    if (!row) return null;
    Object.assign(row, patch);
    notify({ reason: "gfxFieldGroupRow", broadcast: false });
    return row;
}

function addFieldGroupRow(cueId, groupId, row = {}) {
    const cue = getCue(cueId);
    const group = getFieldGroups(cue).find(g => g.id === groupId);
    if (!group) return null;
    const next = {};
    group.fields.forEach(fd => { next[fd.key] = row[fd.key] ?? ""; });
    group.rows.push(next);
    notify({ reason: "gfxFieldGroupRow", broadcast: false });
    return next;
}

function getEffectiveRenderer(cueOrId, requestedMode = null) {
    const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
    const output = getOutput(cue?.outputId);
    const layer = output?.layers?.find(item => item.designInstanceId === (cue?.designInstanceId || cue?.id));
    const channel = ensureGfxState().channels.find(ch => ch.id === cue?.channelId);
    const requested = requestedMode
        || (layer?._rendererExplicit ? layer.renderer : null)
        || (channel?._rendererExplicit ? channel.renderer : null)
        || (output?._rendererExplicit ? output.renderer : null)
        || channel?.renderer
        || output?.renderer
        || getOutputMode();
    const caps = getCueCapabilities(cue);
    return caps.browserOnly && requested === "atemMp" ? "webpage" : (requested === "atemMp" ? "atemMp" : "webpage");
}

function isCueComposed(cue) {
    if (!cue) return false;
    const output = getOutputComposition(cue.outputId);
    return !!output?.layers?.some(layer => layer.designInstanceId === (cue.designInstanceId || cue.id));
}

function canTakeCue(cue) {
    if (!isCueComposed(cue)) return false;
    return getFieldGroups(cue).every(group =>
        !group.rows.length || getGroupRowStatus(cue, group.id, group.stagedRowIndex ?? group.appliedRowIndex ?? 0).valid
    );
}

function cueUsesWebpage(cue) {
    return !!cue && getEffectiveRenderer(cue) === "webpage";
}

function slotUsesWebpage(slot, cue = getCue(slot?.onAirCueId)) {
    if (slot?.renderer === "webpage" || slot?.renderer === "atemMp") return slot.renderer === "webpage";
    return slot?.state === "on" && !cue ? true : cueUsesWebpage(cue);
}

function buildControlPayload(action, cueOrId, payload = {}) {
    const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
    if (!cue) return null;
    const type = action.startsWith("gfx.") ? action : `gfx.${action}`;
    return {
        type,
        designInstanceId: cue.designInstanceId || cue.id,
        outputId: cue.outputId || "program",
        channelId: cue.channelId || "main",
        ...payload
    };
}

function getSnapshot(updateHint = null) {
    const g = ensureGfxState();
    const liveSlotsCopy = {};
    g.outputs.forEach(o => {
        g.channels.forEach(ch => {
            const s = getSlot(o.id, ch.id);
            liveSlotsCopy[getSlotKey(o.id, ch.id)] = { ...s };
        });
    });
    return {
        sessionId: _sessionId,
        seq: ++_seq,
        ts: Date.now(),
        theme: { ...g.theme },
        outputs: g.outputs.map(o => ({ ...o })),
        channels: g.channels.map(c => ({ ...c })),
        liveSlots: liveSlotsCopy,
        cues: g.cues.map(c => ({
            ...c,
            fields: { ...(c.fields || {}) },
            fieldBindings: { ...(c.fieldBindings || {}) },
            overrides: { ...(c.overrides || {}) },
            items: Array.isArray(c.items) ? c.items.map(it => ({ ...it })) : []
        })),
        customTemplates: g.customTemplates,
        timers: g.timers,
        dataFeed: { data: { ...(g.dataFeed?.data || {}) } },
        updateHint
    };
}

function notify({ reason = "gfx", persist = true, broadcast = true, updateHint = null } = {}) {
    const snap = broadcast ? getSnapshot(updateHint) : null;
    if (broadcast && snap) broadcastGfxState(snap);

    _listeners.forEach(fn => {
        try { fn({ reason, updateHint, snapshot: snap }); } catch (err) { console.error(err); }
    });

    if (persist) {
        if (typeof HistoryManager !== "undefined" && reason !== "gfxTick" && reason !== "gfxTimerDraft") {
            HistoryManager.scheduleCommit?.();
        }
        if (typeof StateStorage !== "undefined" && reason !== "gfxTick") {
            StateStorage.scheduleSave();
        }
    }
    // Skip Undo/Autosave on 1Hz timer ticks & draft typing, but still publish 1Hz timer
    // state so /api/variables, SSE diffs, UDP OSC timers, and remote.html stay live.
    if (reason !== "gfxTimerDraft" && typeof AtemBridge !== "undefined") {
        AtemBridge.publishStudioStateNow?.();
    }
    if (typeof AppUI !== "undefined") {
        if (reason === "gfxTick") AppUI.renderLiveTick?.();
        else if (reason !== "gfxTimerDraft") AppUI.refresh?.(reason);
    }
}

function broadcastCurrentState() {
    broadcastGfxState(getSnapshot());
}

function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    _listeners.add(fn);
    return () => _listeners.delete(fn);
}

// =========================================================================
// SEPARABLE WEBPAGE OUTPUTS & ATEM HARDWARE CONTROL PANEL ROUTING
// =========================================================================
function addOutput(name = "", opts = {}) {
    const g = ensureGfxState();
    const label = String(name || `GFX Output ${g.outputs.length + 1}`).trim();
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "out";
    let id = slug;
    if (g.outputs.some(o => o.id === id)) {
        id = `${slug}_${Math.random().toString(36).slice(2, 5)}`;
    }
    const outObj = {
        id,
        name: label,
        bgMode: opts.bgMode || "transparent",
        fillInput: opts.fillInput || "",
        keyInput: opts.keyInput || "",
        autoKeyTarget: opts.autoKeyTarget || "none",
        renderer: opts.renderer === "atemMp" ? "atemMp" : "webpage",
        _rendererExplicit: true,
        layers: [],
        _compositionInitialized: true
    };
    g.outputs.push(outObj);
    notify({ reason: "gfxOutputTarget", broadcast: true });
    return outObj;
}

function updateOutputTarget(outputId, patch = {}) {
    const out = getOutput(outputId);
    if (!out) return null;
    Object.assign(out, patch);
    if (patch.renderer === "webpage" || patch.renderer === "atemMp") {
        out.renderer = patch.renderer;
        out._rendererExplicit = true;
        (out.layers || []).forEach(layer => {
            const cue = getCue(layer.designInstanceId);
            if (!layer._rendererExplicit) {
                layer.renderer = cue && getCueCapabilities(cue).browserOnly ? "webpage" : patch.renderer;
            }
        });
    }
    notify({ reason: "gfxOutputTarget", broadcast: true });
    return out;
}

function getOutputComposition(outputId) {
    const output = getOutput(outputId);
    if (!output) return null;
    normalizeOutputCompositions(ensureGfxState());
    return output;
}

function addOutputLayer(outputId, designInstanceId, opts = {}) {
    const output = getOutput(outputId);
    const cue = getCue(designInstanceId);
    if (!output || !cue) return null;
    normalizeOutputCompositions(ensureGfxState());
    const previousOutputId = cue.outputId;
    const previousChannelId = cue.channelId;
    let displacedLive = false;
    ensureGfxState().outputs.forEach(other => {
        if (other.id === output.id) return;
        const index = other.layers.findIndex(item => item.designInstanceId === cue.designInstanceId);
        if (index >= 0) {
            const oldSlot = getSlot(other.id, cue.channelId);
            if (oldSlot.onAirCueId === cue.id) {
                const oldUsedWebpage = slotUsesWebpage(oldSlot, cue);
                clearAutoOut(getSlotKey(other.id, cue.channelId));
                oldSlot.onAirCueId = null;
                oldSlot.state = "off";
                oldSlot.revision = (oldSlot.revision || 0) + 1;
                syncLegacyChannelMirror(oldSlot);
                if (oldUsedWebpage) syncOutputAtemTarget(other, false, cue.channelId);
                else if (!Object.values(ensureGfxState().liveSlots).some(slot => slot?.state === "on" && slot?.onAirCueId)) clearPathA(ensureGfxState().output);
                displacedLive = true;
            }
            other.layers.splice(index, 1);
            other.layers.forEach((item, order) => { item.order = order; });
        }
    });
    let layer = output.layers.find(item => item.designInstanceId === cue.designInstanceId);
    if (layer) {
        if (opts.channelId && layer.channelId !== opts.channelId) {
            layer.channelId = opts.channelId;
            cue.channelId = opts.channelId;
        }
        cue.outputId = output.id;
        if (displacedLive) notify({ reason: "gfxOutputComposition", broadcast: true });
        else if (previousOutputId !== cue.outputId || previousChannelId !== cue.channelId) notify({ reason: "gfxOutputComposition", broadcast: true });
        return layer;
    }
    layer = {
        ...normalizeOutputLayer(output, cue, output.layers.length),
        channelId: opts.channelId || cue.channelId || "main",
        visible: opts.visible !== false,
        renderer: getCueCapabilities(cue).browserOnly ? "webpage" : (opts.renderer === "atemMp" ? "atemMp" : "webpage")
    };
    output.layers.push(layer);
    cue.outputId = output.id;
    cue.channelId = layer.channelId;
    notify({ reason: "gfxOutputComposition", broadcast: true });
    return layer;
}

function updateOutputLayer(outputId, layerId, patch = {}) {
    const output = getOutputComposition(outputId);
    const layer = output?.layers.find(item => item.id === layerId);
    if (!layer) return null;
    const cue = getCue(layer.designInstanceId);
    if (patch.visible !== undefined) layer.visible = !!patch.visible;
    if (patch.channelId) {
        const previousChannelId = layer.channelId;
        const previousSlot = getSlot(output.id, previousChannelId);
        const previousCueWasWebpage = slotUsesWebpage(previousSlot, cue);
        if (previousSlot?.onAirCueId === cue?.id && previousChannelId !== patch.channelId) {
            clearAutoOut(getSlotKey(output.id, previousChannelId));
            previousSlot.onAirCueId = null;
            previousSlot.state = "off";
            previousSlot.revision = (previousSlot.revision || 0) + 1;
            syncLegacyChannelMirror(previousSlot);
            if (previousCueWasWebpage) syncOutputAtemTarget(output, false, previousChannelId);
            else if (!Object.values(ensureGfxState().liveSlots).some(slot => slot?.state === "on" && slot?.onAirCueId)) clearPathA(ensureGfxState().output);
        }
        layer.channelId = String(patch.channelId);
        if (cue) cue.channelId = layer.channelId;
    }
    if (patch.renderer === "webpage" || patch.renderer === "atemMp") {
        layer.renderer = cue && getCueCapabilities(cue).browserOnly ? "webpage" : patch.renderer;
        layer._rendererExplicit = true;
    }
    if (patch.name !== undefined) layer.name = String(patch.name || layer.name);
    notify({ reason: "gfxOutputComposition", broadcast: true });
    return layer;
}

function moveOutputLayer(outputId, layerId, delta) {
    const output = getOutputComposition(outputId);
    if (!output) return false;
    const index = output.layers.findIndex(layer => layer.id === layerId);
    const target = index + Number(delta);
    if (index < 0 || target < 0 || target >= output.layers.length) return false;
    const [layer] = output.layers.splice(index, 1);
    output.layers.splice(target, 0, layer);
    output.layers.forEach((item, order) => { item.order = order; });
    notify({ reason: "gfxOutputComposition", broadcast: true });
    return true;
}

function removeOutputLayer(outputId, layerId) {
    const output = getOutputComposition(outputId);
    if (!output) return false;
    const index = output.layers.findIndex(layer => layer.id === layerId);
    if (index < 0) return false;
    const cue = getCue(output.layers[index].designInstanceId);
    const slot = cue ? getSlot(output.id, output.layers[index].channelId) : null;
    if (slot?.onAirCueId === cue?.id) {
        const usedWebpage = slotUsesWebpage(slot, cue);
        clearAutoOut(getSlotKey(slot.outputId, slot.channelId));
        slot.onAirCueId = null;
        slot.state = "off";
        slot.revision = (slot.revision || 0) + 1;
        syncLegacyChannelMirror(slot);
        if (usedWebpage) syncOutputAtemTarget(output, false, slot.channelId);
        else if (!Object.values(ensureGfxState().liveSlots).some(item => item?.state === "on" && item?.onAirCueId)) clearPathA(ensureGfxState().output);
    }
    output.layers.splice(index, 1);
    output.layers.forEach((item, order) => { item.order = order; });
    notify({ reason: "gfxOutputComposition", broadcast: true });
    return true;
}

function updateChannel(channelId, patch = {}) {
    const channel = ensureGfxState().channels.find(ch => ch.id === channelId);
    if (!channel) return null;
    const safe = {};
    if (patch.renderer === "webpage" || patch.renderer === "atemMp") {
        safe.renderer = patch.renderer;
        safe._rendererExplicit = true;
    }
    if (patch.composition !== undefined) safe.composition = String(patch.composition || "");
    if (patch.layout !== undefined) safe.layout = String(patch.layout || "");
    if (patch.downstreamUse !== undefined) safe.downstreamUse = String(patch.downstreamUse || "");
    if (patch.fillInput !== undefined) safe.fillInput = String(patch.fillInput || "");
    if (patch.keyInput !== undefined) safe.keyInput = String(patch.keyInput || "");
    if (patch.autoKeyTarget !== undefined) safe.autoKeyTarget = String(patch.autoKeyTarget || "none");
    Object.assign(channel, safe);
    notify({ reason: "gfxChannelUpdate", broadcast: false });
    return channel;
}

function deleteOutput(outputId) {
    const g = ensureGfxState();
    if (g.outputs.length <= 1) return false;
    const idx = g.outputs.findIndex(o => o.id === outputId);
    if (idx < 0) return false;
    const removed = g.outputs[idx];
    let removedWebpage = false;
    let removedMediaPool = false;
    g.channels.forEach(ch => {
        const slot = getSlot(removed.id, ch.id);
        const cue = getCue(slot.onAirCueId);
        if (slot.state === "on" && slot.onAirCueId) {
            if (slotUsesWebpage(slot, cue)) removedWebpage = true;
            else removedMediaPool = true;
        }
        clearAutoOut(getSlotKey(removed.id, ch.id));
        slot.state = "off";
        slot.onAirCueId = null;
        slot.revision = (slot.revision || 0) + 1;
        syncLegacyChannelMirror(slot);
    });
    if (removedWebpage) g.channels.forEach(ch => syncOutputAtemTarget(removed, false, ch.id));
    if (removedMediaPool && !Object.values(g.liveSlots).some(slot => slot?.state === "on" && slot?.onAirCueId)) clearPathA(g.output);
    Object.keys(g.liveSlots).forEach(k => {
        if (k.startsWith(`${outputId}:`)) delete g.liveSlots[k];
    });
    g.outputs.splice(idx, 1);
    const fallbackId = g.outputs[0].id;
    const fallback = g.outputs[0];
    g.cues.forEach(c => {
        if (c.outputId !== outputId) return;
        c.outputId = fallbackId;
        if (!fallback.layers.some(layer => layer.designInstanceId === (c.designInstanceId || c.id))) {
            fallback.layers.push(normalizeOutputLayer(fallback, c, fallback.layers.length));
        }
    });
    notify({ reason: "gfxOutputTarget", broadcast: true });
    return true;
}

function syncOutputAtemTarget(outObj, turnOn, channelId = "main") {
    const channel = ensureGfxState().channels.find(ch => ch.id === channelId);
    const routing = {
        ...outObj,
        fillInput: channel?.fillInput || outObj?.fillInput || "",
        keyInput: channel?.keyInput || outObj?.keyInput || "",
        autoKeyTarget: (channel?.autoKeyTarget && channel.autoKeyTarget !== "none")
            ? channel.autoKeyTarget
            : (outObj?.autoKeyTarget || "none")
    };
    if (!routing || !routing.autoKeyTarget || routing.autoKeyTarget === "none") return false;
    if (!routing.fillInput || typeof SwitcherEngine === "undefined") return false;

    const target = String(routing.autoKeyTarget);
    const fill = routing.fillInput;
    const key = routing.keyInput || fill;

    // Only turn ATEM keyer OFF when all channels on this output are idle
    if (!turnOn && getOutputSlots(outObj.id).some(s => s.state === "on" && s.onAirCueId)) {
        return false;
    }

    const dskMatch = target.match(/^dsk:(\d+)$/);
    if (dskMatch) {
        const dskIdx = Number(dskMatch[1]);
        const dsk = typeof getDSK === "function" ? getDSK(dskIdx) : null;
        if (!dsk) return false;
        if (turnOn) {
            SwitcherEngine.setDSKFill?.(dskIdx, fill);
            SwitcherEngine.setDSKKey?.(dskIdx, key);
            if (!dsk.enabled) SwitcherEngine.setDSKEnabled?.(dskIdx, true);
        } else if (dsk.enabled) {
            SwitcherEngine.setDSKEnabled?.(dskIdx, false);
        }
        return true;
    }

    const uskMatch = target.match(/^me(\d+):usk:(\d+)$/);
    if (uskMatch) {
        const meIdx = Number(uskMatch[1]);
        const uskIdx = Number(uskMatch[2]);
        const ws = state?.workspaces?.find(w => w.type === "me" && w.resourceId === meIdx);
        const usk = ws?.data?.usk?.[uskIdx];
        if (!ws || !usk) return false;
        if (turnOn) {
            SwitcherEngine.setLayerSource?.(ws, uskIdx, fill, "usk");
            if (outObj.keyInput && usk.keyType === "linear") {
                SwitcherEngine.setLinearSetting?.(ws, uskIdx, "keySource", outObj.keyInput);
            }
            if (!usk.enabled) SwitcherEngine.setLayerEnabled?.(ws, uskIdx, true, "usk", true);
        } else if (usk.enabled) {
            SwitcherEngine.setLayerEnabled?.(ws, uskIdx, false, "usk", true);
        }
        return true;
    }

    const auxMatch = target.match(/^aux:(\d+)$/);
    if (auxMatch && turnOn) {
        SwitcherEngine.setAuxSource?.(Number(auxMatch[1]), fill);
        return true;
    }
    return false;
}

// =========================================================================
// CUE CRUD & DATA LIST MANAGEMENT
// =========================================================================
function addCue(templateId = "lower-third-clean", opts = {}) {
    const g = ensureGfxState();
    const tpl = getTemplate(templateId);
    const id = `cue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const defaultOutId = opts.outputId || g.outputs[0]?.id || "program";
    const cue = {
        id,
        name: opts.name || tpl.name,
        templateId: tpl.id,
        outputId: getOutput(defaultOutId)?.id || "program",
        channelId: opts.channelId || tpl.defaultChannel || "main",
        updateMode: opts.updateMode || tpl.defaultUpdateMode || "full",
        animIn: opts.animIn || tpl.defaultAnimIn || "fade",
        animOut: opts.animOut || tpl.defaultAnimOut || "fade",
        autoOutSec: Number(opts.autoOutSec) || 0,
        cycleSec: Number(opts.cycleSec) || 0,
        fields: { ...(tpl.defaults || {}), ...(opts.fields || {}) },
        fieldBindings: { ...(opts.fieldBindings || {}) },
        overrides: { ...(opts.overrides || {}) },
        fieldRuntime: Object.fromEntries((tpl.fields || []).map(field => [field.key, field.runtime === true])),
        items: Array.isArray(opts.items) ? opts.items.map(i => ({ ...i })) : [],
        activeItemIndex: 0,
        bakedSlotId: null
    };
    g.cues.push(cue);
    if (tpl.hasTimer) {
        const dur = parseDurationToSec(cue.fields.durationSec ?? 300) || 300;
        g.timers[id] = { mode: "countdown", durationSec: dur, remainingSec: dur, running: false, startedAt: null };
    }
    normalizeDesignInstance(cue);
    const output = getOutput(cue.outputId);
    normalizeOutputCompositions(g);
    if (output && !output.layers.some(layer => layer.designInstanceId === cue.designInstanceId)) {
        output.layers.push(normalizeOutputLayer(output, cue, output.layers.length));
    }
    notify({ reason: "gfxCueAdd" });
    return cue;
}

function updateCue(cueId, patch = {}) {
    const cue = getCue(cueId);
    if (!cue) return null;
    const prevOut = cue.outputId || "program";
    const prevCh = cue.channelId || "main";
    const g = ensureGfxState();
    const prevSlot = getSlot(prevOut, prevCh);
    const prevWasWebpage = slotUsesWebpage(prevSlot, cue);
    const oldLayer = getOutput(prevOut)?.layers?.find(layer => layer.designInstanceId === (cue.designInstanceId || cue.id));
    Object.assign(cue, patch);
    if (!g.outputs.some(output => output.id === cue.outputId)) cue.outputId = prevOut;
    if (!g.channels.some(channel => channel.id === cue.channelId)) cue.channelId = prevCh;
    cue.bakedSlotId = null;

    // Clear previous live slot if cue moved to another output or channel
    let wasClearedLive = false;
    if (prevOut !== cue.outputId || prevCh !== cue.channelId) {
        if (prevSlot.onAirCueId === cueId) {
            wasClearedLive = true;
            clearAutoOut(getSlotKey(prevOut, prevCh));
            prevSlot.onAirCueId = null;
            prevSlot.state = "off";
            prevSlot.revision = (prevSlot.revision || 0) + 1;
            syncLegacyChannelMirror(prevSlot);
            if (prevWasWebpage) {
                syncOutputAtemTarget(getOutput(prevOut), false, prevCh);
            } else if (!Object.values(g.liveSlots).some(slot => slot?.state === "on" && slot?.onAirCueId)) clearPathA(g.output);
        }
        g.outputs.forEach(output => {
            if (output.id !== cue.outputId) {
                output.layers = (output.layers || []).filter(layer => layer.designInstanceId !== (cue.designInstanceId || cue.id));
            }
        });
        const targetOutput = getOutput(cue.outputId);
        let targetLayer = targetOutput?.layers?.find(layer => layer.designInstanceId === (cue.designInstanceId || cue.id));
        if (!targetLayer && targetOutput && patch.outputId !== undefined) {
            targetLayer = { ...normalizeOutputLayer(targetOutput, cue, targetOutput.layers.length), ...(oldLayer || {}) };
            targetLayer.channelId = cue.channelId;
            targetLayer.order = targetOutput.layers.length;
            targetLayer.designInstanceId = cue.designInstanceId || cue.id;
            targetOutput.layers.push(targetLayer);
        }
        if (targetLayer) targetLayer.channelId = cue.channelId;
    }

    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot.onAirCueId === cueId;
    if (isLive && Number(cue.cycleSec) > 0 && Array.isArray(cue.items) && cue.items.length > 1) {
        _ensureTickLoop();
    }
    const structuralPatchKeys = new Set(["showClock", "showProgress", "colorA", "colorB", "cardOpacity", "backdropOpacity", "position"]);
    const hasStructuralFieldPatch = patch.fields && Object.keys(patch.fields).some(k => structuralPatchKeys.has(k));
    const hintMode = (hasStructuralFieldPatch || patch.overrides || patch.templateId)
        ? ((cue.updateMode || "partial") === "partial" ? "rerender" : "full")
        : (cue.updateMode || "partial");
    notify({
        reason: "gfxCueUpdate",
        broadcast: (isLive && cueUsesWebpage(cue)) || wasClearedLive,
        updateHint: isLive ? { outputId: cue.outputId, channelId: cue.channelId, mode: hintMode } : null
    });
    return cue;
}

function deleteCue(cueId) {
    const g = ensureGfxState();
    const idx = g.cues.findIndex(c => c.id === cueId);
    if (idx < 0) return false;
    const removedCue = g.cues[idx];
    let removedWebpage = false;
    let removedMediaPool = false;
    g.outputs.forEach(o => {
        g.channels.forEach(ch => {
            const slot = getSlot(o.id, ch.id);
            if (slot.onAirCueId === cueId) {
                if (slotUsesWebpage(slot, removedCue)) removedWebpage = true;
                else removedMediaPool = true;
                clearAutoOut(getSlotKey(o.id, ch.id));
                slot.onAirCueId = null;
                slot.state = "off";
                slot.revision = (slot.revision || 0) + 1;
            }
            if (slot.previewCueId === cueId) slot.previewCueId = null;
            syncLegacyChannelMirror(slot);
        });
    });
    if (removedWebpage) {
        g.outputs.forEach(output => g.channels.forEach(channel => syncOutputAtemTarget(output, false, channel.id)));
    }
    if (removedMediaPool && !Object.values(g.liveSlots).some(slot => slot?.state === "on" && slot?.onAirCueId)) clearPathA(g.output);
    delete g.timers[cueId];
    g.outputs.forEach(output => {
        output.layers = (output.layers || []).filter(layer => layer.designInstanceId !== (g.cues[idx].designInstanceId || cueId));
        output.layers.forEach((layer, order) => { layer.order = order; });
    });
    g.cues.splice(idx, 1);
    notify({ reason: "gfxCueDelete", broadcast: removedWebpage || removedMediaPool });
    return true;
}

function duplicateCue(cueId) {
    const src = getCue(cueId);
    if (!src) return null;
    return addCue(src.templateId, {
        ...JSON.parse(JSON.stringify(src)),
        name: `${src.name} (Copy)`,
        bakedSlotId: null
    });
}

function moveCue(cueId, delta) {
    const g = ensureGfxState();
    const idx = g.cues.findIndex(c => c.id === cueId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= g.cues.length) return false;
    const [item] = g.cues.splice(idx, 1);
    g.cues.splice(nextIdx, 0, item);
    notify({ reason: "gfxCueReorder", broadcast: false });
    return true;
}

function addCueItem(cueId, row = {}) {
    const cue = getCue(cueId);
    if (!cue) return null;
    const tpl = getTemplate(cue.templateId);
    if (!Array.isArray(cue.items)) cue.items = [];
    const newRow = {};
    (tpl.listFields || []).forEach(lf => {
        newRow[lf.key] = row[lf.key] !== undefined ? row[lf.key] : (cue.fields?.[lf.key] ?? "");
    });
    Object.assign(newRow, row);
    cue.items.push(newRow);
    const slot = getSlot(cue.outputId, cue.channelId);
    const isLiveTicker = slot?.state === "on" && slot?.onAirCueId === cueId && cue.templateId === "ticker-crawl";
    notify({
        reason: "gfxListAdd",
        broadcast: isLiveTicker,
        updateHint: isLiveTicker ? { outputId: cue.outputId, channelId: cue.channelId, mode: "rerender" } : null
    });
    return newRow;
}

function updateCueItem(cueId, itemIdx, patch = {}) {
    const cue = getCue(cueId);
    const item = cue?.items?.[itemIdx];
    if (!item) return null;
    Object.assign(item, patch);
    delete item.bakedSlotId;
    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot?.onAirCueId === cueId && (cue.activeItemIndex === itemIdx || cue.templateId === "ticker-crawl");
    const mode = cue.templateId === "ticker-crawl" ? "rerender" : (cue.updateMode || "partial");
    notify({
        reason: "gfxListUpdate",
        broadcast: isLive,
        updateHint: isLive ? { outputId: cue.outputId, channelId: cue.channelId, mode } : null
    });
    return item;
}

function deleteCueItem(cueId, itemIdx) {
    const cue = getCue(cueId);
    if (!cue || !Array.isArray(cue.items) || itemIdx < 0 || itemIdx >= cue.items.length) return false;
    cue.items.splice(itemIdx, 1);
    if (cue.activeItemIndex >= cue.items.length) cue.activeItemIndex = Math.max(0, cue.items.length - 1);
    const primary = getFieldGroups(cue)[0];
    if (primary) {
        primary.stagedRowIndex = primary.rows.length ? Math.max(0, Math.min(primary.stagedRowIndex, primary.rows.length - 1)) : 0;
        primary.appliedRowIndex = primary.rows.length ? Math.max(0, Math.min(primary.appliedRowIndex, primary.rows.length - 1)) : 0;
    }
    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot?.onAirCueId === cueId && (cue.templateId === "ticker-crawl" || cue.activeItemIndex === itemIdx);
    const mode = cue.templateId === "ticker-crawl" ? "rerender" : (cue.updateMode || "partial");
    notify({
        reason: "gfxListDelete",
        broadcast: isLive,
        updateHint: isLive ? { outputId: cue.outputId, channelId: cue.channelId, mode } : null
    });
    return true;
}

function parseDelimitedLine(line) {
    if (line.includes("|")) return line.split("|").map(s => s.trim());
    const out = [];
    let cur = "", inQ = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') { inQ = !inQ; continue; }
        if (ch === "," && !inQ) { out.push(cur.trim()); cur = ""; continue; }
        cur += ch;
    }
    out.push(cur.trim());
    return out;
}

function importCueItemsFromText(cueId, rawText, { replace = false } = {}) {
    const cue = getCue(cueId);
    if (!cue) return 0;
    const tpl = getTemplate(cue.templateId);
    const fields = tpl.listFields || [{ key: "title" }, { key: "subtitle" }];
    const lines = String(rawText || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) return 0;

    const parsed = lines.map(line => {
        const parts = parseDelimitedLine(line);
        const row = {};
        fields.forEach((lf, idx) => {
            let val = parts[idx] ?? "";
            if (lf.key === "durationSec") val = parseDurationToSec(val || 300);
            row[lf.key] = val;
        });
        return row;
    });

    const nextRows = replace ? parsed : [...(cue.items || []), ...parsed];
    normalizeDesignInstance(cue);
    cue.fieldGroups[0].rows = nextRows;
    cue.items = nextRows;
    cue.fieldGroups[0].stagedRowIndex = nextRows.length
        ? Math.max(0, Math.min(cue.fieldGroups[0].stagedRowIndex || 0, nextRows.length - 1))
        : 0;
    cue.fieldGroups[0].appliedRowIndex = nextRows.length
        ? Math.max(0, Math.min(cue.fieldGroups[0].appliedRowIndex || 0, nextRows.length - 1))
        : 0;
    if (cue.activeItemIndex >= nextRows.length) cue.activeItemIndex = 0;
    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot?.onAirCueId === cueId && (cue.templateId === "ticker-crawl" || replace);
    const mode = cue.templateId === "ticker-crawl" ? "rerender" : (cue.updateMode || "partial");
    notify({
        reason: "gfxListImport",
        broadcast: isLive,
        updateHint: isLive ? { outputId: cue.outputId, channelId: cue.channelId, mode } : null
    });
    return parsed.length;
}

function syncTimerFromRowIfNeeded(cue, row) {
    const g = ensureGfxState();
    const tpl = getTemplate(cue.templateId);
    if (!tpl.hasTimer || !row) return;
    const hasRowTimeRange = !!(row.startTime && row.endTime);
    const hasRowDurationStr = row.duration !== undefined && String(row.duration).trim() !== "";
    const hasRowDurationSec = row.durationSec !== undefined && row.durationSec !== null && row.durationSec !== "";
    if (!hasRowTimeRange && !hasRowDurationStr && !hasRowDurationSec) return;
    const cur = _ensureTimer(cue.id);
    let dur = cur.durationSec;
    if (hasRowTimeRange) {
        const gap = computeGapSec(row.startTime, row.endTime);
        if (gap > 0) dur = gap;
        cur.startTime = row.startTime;
        cur.endTime = row.endTime;
    } else if (hasRowDurationStr) {
        dur = Math.max(0, parseDurationToSec(row.duration));
    } else if (hasRowDurationSec) {
        dur = Math.max(0, parseDurationToSec(row.durationSec));
    }
    g.timers[cue.id] = {
        ...cur,
        durationSec: dur,
        remainingSec: dur,
        remainingAtStart: dur,
        elapsedBaseSec: 0,
        startedAt: cur.running ? Date.now() : null
    };
}

async function selectCueItem(cueId, itemIdx, { takeIfLive = true } = {}) {
    const cue = getCue(cueId);
    if (!cue || !Array.isArray(cue.items) || !cue.items.length) return false;
    const clamped = ((itemIdx % cue.items.length) + cue.items.length) % cue.items.length;
    cue.activeItemIndex = clamped;
    const primary = getFieldGroups(cue)[0];
    if (primary) {
        primary.appliedRowIndex = clamped;
        if (takeIfLive) primary.stagedRowIndex = clamped;
    }
    syncTimerFromRowIfNeeded(cue, cue.items[clamped]);

    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot.onAirCueId === cueId;
    if (isLive && takeIfLive) {
        return takeCue(cueId, { forceMode: cue.updateMode || getTemplate(cue.templateId).defaultUpdateMode });
    }
    notify({ reason: "gfxListSelect", broadcast: false });
    return true;
}

function stepCueItem(cueId, delta = 1, opts = { takeIfLive: true }) {
    const cue = getCue(cueId);
    if (!cue || !Array.isArray(cue.items) || !cue.items.length) return false;
    const group = getFieldGroups(cue)[0];
    const direction = Number(delta) < 0 ? -1 : 1;
    let target = (cue.activeItemIndex || 0) + direction;
    for (let offset = 1; offset <= cue.items.length; offset++) {
        const idx = ((target % cue.items.length) + cue.items.length) % cue.items.length;
        if (!group || getGroupRowStatus(cue, group.id, idx).valid) return selectCueItem(cueId, idx, opts);
        target += direction;
    }
    return false;
}

function getNextValidRowIndex(cue, group, fromIndex) {
    const len = group.rows.length;
    for (let offset = 1; offset <= len; offset++) {
        const idx = (fromIndex + offset) % len;
        if (getGroupRowStatus(cue, group.id, idx).valid) return idx;
    }
    return fromIndex;
}

function stageCueItem(cueId, rowIndex, groupId = "primary") {
    const cue = getCue(cueId);
    const group = getFieldGroups(cue).find(g => g.id === groupId);
    if (!cue || !group) return false;
    const idx = Math.max(0, Math.min(group.rows.length - 1, Number(rowIndex) || 0));
    const status = getGroupRowStatus(cue, group.id, idx);
    if (!status.valid) return false;
    group.stagedRowIndex = idx;
    if (group === cue.fieldGroups[0]) {
        cue.stagedItemIndex = idx;
        syncTimerFromRowIfNeeded(cue, group.rows[idx]);
    }
    previewCue(cueId);
    notify({ reason: "gfxRowStage", broadcast: false });
    return true;
}

function applyStagedRows(cue, { advance = true } = {}) {
    const groups = getFieldGroups(cue);
    for (const group of groups) {
        if (!group.rows.length) continue;
        const rowIndex = group.stagedRowIndex ?? group.appliedRowIndex ?? 0;
        const status = getGroupRowStatus(cue, group.id, rowIndex);
        if (!status.valid) return { ok: false, error: status.reason };
    }
    for (const group of groups) {
        if (!group.rows.length) continue;
        const rowIndex = group.stagedRowIndex ?? 0;
        const row = group.rows[rowIndex];
        const patch = {};
        group.fields.filter(fd => fd.runtime !== false).forEach(fd => {
            const key = fd.key;
            const val = row?.[key];
            if (val === undefined || String(val ?? "").trim() !== "") patch[key] = val;
            else if (group.optionalBlankMode === "blank") patch[key] = "";
        });
        Object.assign(cue.fields, patch);
        group.appliedRowIndex = rowIndex;
        if (group === groups[0]) cue.activeItemIndex = rowIndex;
        if (advance && group.rows.length) group.stagedRowIndex = getNextValidRowIndex(cue, group, rowIndex);
    }
    if (groups[0]) cue.stagedItemIndex = groups[0].stagedRowIndex;
    return { ok: true };
}

function getStagedCueFields(cueOrId) {
    const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
    if (!cue) return {};
    const fields = { ...(cue.fields || {}) };
    getFieldGroups(cue).forEach(group => {
        const row = group.rows?.[group.stagedRowIndex ?? 0];
        if (!row) return;
        group.fields.filter(fd => fd.runtime !== false).forEach(fd => {
            const val = row[fd.key];
            if (val !== undefined && (String(val ?? "").trim() !== "" || group.optionalBlankMode === "blank")) {
                fields[fd.key] = val;
            }
        });
    });
    return fields;
}

// =========================================================================
// CHANNEL TAKES, PARTIAL/FULL REFRESH & MODE DISPATCH (ATEM MP vs WEBPAGE)
// =========================================================================
function clearAutoOut(slotKey) {
    const t = _autoOutTimers.get(slotKey);
    if (t) { clearTimeout(t); _autoOutTimers.delete(slotKey); }
}

function previewCue(cueId) {
    const cue = getCue(cueId);
    if (!cue) return false;
    const slot = getSlot(cue.outputId, cue.channelId);
    if (!slot) return false;
    slot.previewCueId = cueId;
    syncLegacyChannelMirror(slot);
    notify({ reason: "gfxPreview", broadcast: false });
    return true;
}

async function takeCue(cueId, opts = {}) {
    const g = ensureGfxState();
    const cue = getCue(cueId);
    if (!cue) return false;
    if (!isCueComposed(cue) || (opts.applyStaged !== false && !canTakeCue(cue))) return false;
    const tpl = getTemplate(cue.templateId);
    const outObj = getOutput(cue.outputId);
    const slot = getSlot(outObj.id, cue.channelId);
    if (!slot) return false;
    if (opts.applyStaged !== false) {
        const applied = applyStagedRows(cue, { advance: opts.advancePreview !== false });
        if (!applied.ok) return false;
    }

    const slotKey = getSlotKey(slot.outputId, slot.channelId);
    const wasSameCue = slot.state === "on" && slot.onAirCueId === cueId;
    const updateMode = opts.forceMode || cue.updateMode || tpl.defaultUpdateMode || "full";
    slot.onAirCueId = cueId;
    slot.state = "on";
    slot.revision = (slot.revision || 0) + 1;
    syncLegacyChannelMirror(slot);

    clearAutoOut(slotKey);
    if (Number(cue.autoOutSec) > 0) {
        _autoOutTimers.set(slotKey, setTimeout(() => {
            _autoOutTimers.delete(slotKey);
            outSlot(slot.outputId, slot.channelId);
        }, Number(cue.autoOutSec) * 1000));
    }

    if (Number(cue.cycleSec) > 0 && Array.isArray(cue.items) && cue.items.length > 1) {
        _ensureTickLoop();
    }

    const mode = opts.modeOverride || (opts.pathOverride === "mediaPool" ? "atemMp" : getEffectiveRenderer(cue));
    const useAtemMp = mode === "atemMp";
    const useWebpage = mode === "webpage";
    slot.renderer = useAtemMp ? "atemMp" : "webpage";

    notify({
        reason: "gfxTake",
        broadcast: useWebpage,
        updateHint: { outputId: slot.outputId, channelId: slot.channelId, mode: wasSameCue ? updateMode : "full" }
    });

    if (useWebpage) {
        syncOutputAtemTarget(outObj, true, cue.channelId);
    }

    if (useAtemMp && !opts.skipMediaPool) {
        await pushCuePathA(
            cue,
            g.theme,
            { timer: g.timers[cue.id] || null, nowMs: Date.now(), dataFeedData: g.dataFeed?.data || {}, customTemplates: g.customTemplates },
            g.output
        );
    }
    return true;
}

function outSlot(outputId, channelId) {
    const g = ensureGfxState();
    const outObj = getOutput(outputId);
    const slot = getSlot(outObj?.id || "program", channelId);
    if (!slot) return false;
    const liveCue = getCue(slot.onAirCueId);
    const usedWebpage = slotUsesWebpage(slot, liveCue);
    clearAutoOut(getSlotKey(slot.outputId, slot.channelId));
    slot.state = "off";
    slot.onAirCueId = null;
    slot.revision = (slot.revision || 0) + 1;
    syncLegacyChannelMirror(slot);

    notify({
        reason: "gfxOut",
        broadcast: usedWebpage,
        updateHint: { outputId: slot.outputId, channelId: slot.channelId, mode: "full" }
    });
    if (usedWebpage) {
        syncOutputAtemTarget(outObj, false, channelId);
    } else {
        const anyStillOn = Object.values(g.liveSlots || {}).some(s => s?.state === "on" && s.onAirCueId);
        if (!anyStillOn) clearPathA(g.output);
    }
    return true;
}

function outChannel(channelId, outputId = "program") {
    return outSlot(outputId, channelId);
}

function outOutput(outputId) {
    const g = ensureGfxState();
    const outObj = getOutput(outputId);
    if (!outObj) return false;
    let anyWebpage = false;
    let anyMediaPool = false;
    g.channels.forEach(ch => {
        const slot = getSlot(outObj.id, ch.id);
        const liveCue = getCue(slot.onAirCueId);
        if (liveCue) {
            if (slotUsesWebpage(slot, liveCue)) anyWebpage = true;
            else anyMediaPool = true;
        }
        clearAutoOut(getSlotKey(outObj.id, ch.id));
        slot.state = "off";
        slot.onAirCueId = null;
        slot.revision = (slot.revision || 0) + 1;
        syncLegacyChannelMirror(slot);
    });
    notify({
        reason: "gfxOut",
        broadcast: anyWebpage,
        updateHint: { outputId: outObj.id, mode: "full" }
    });
    if (anyWebpage) g.channels.forEach(ch => syncOutputAtemTarget(outObj, false, ch.id));
    if (anyMediaPool) clearPathA(g.output);
    return true;
}

function outAll() {
    const g = ensureGfxState();
    let anyWebpage = false;
    let anyMediaPool = false;
    g.outputs.forEach(outObj => {
        g.channels.forEach(ch => {
            const slot = getSlot(outObj.id, ch.id);
            const liveCue = getCue(slot.onAirCueId);
            if (liveCue) {
                if (slotUsesWebpage(slot, liveCue)) anyWebpage = true;
                else anyMediaPool = true;
            }
            clearAutoOut(getSlotKey(outObj.id, ch.id));
            slot.state = "off";
            slot.onAirCueId = null;
            slot.revision = (slot.revision || 0) + 1;
            syncLegacyChannelMirror(slot);
        });
    });
    notify({ reason: "gfxOutAll", broadcast: anyWebpage });
    if (anyWebpage) {
        g.outputs.forEach(outObj => g.channels.forEach(ch => syncOutputAtemTarget(outObj, false, ch.id)));
    }
    if (anyMediaPool) clearPathA(g.output);
    return true;
}

function nextCue(channelId = "main", outputId = "program") {
    const g = ensureGfxState();
    const outId = getOutput(outputId)?.id || "program";
    const slot = getSlot(outId, channelId);
    const list = g.cues.filter(c => (c.outputId || "program") === outId && c.channelId === (slot?.channelId || channelId));
    if (!list.length) return false;
    const curId = slot?.onAirCueId || slot?.previewCueId;
    const idx = list.findIndex(c => c.id === curId);
    const next = list[(idx + 1) % list.length];
    return takeCue(next.id);
}

function setCueField(cueId, key, val) {
    const cue = getCue(cueId);
    if (!cue || !key) return false;
    cue.fields ??= {};
    cue.fields[key] = val;
    cue.bakedSlotId = null;

    // Also update the active row if key belongs to this template's Data List
    const activeItem = cue.items?.[cue.activeItemIndex || 0];
    if (activeItem && Object.prototype.hasOwnProperty.call(activeItem, key)) {
        activeItem[key] = val;
        delete activeItem.bakedSlotId;
    }

    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot.onAirCueId === cueId;
    const tpl = getTemplate(cue.templateId);
    const mode = cue.updateMode || tpl.defaultUpdateMode || "partial";

    notify({
        reason: "gfxField",
        broadcast: isLive && cueUsesWebpage(cue),
        updateHint: isLive ? { outputId: slot.outputId, channelId: slot.channelId, mode } : null
    });
    return true;
}

function setCueFieldBinding(cueId, fieldKey, jsonPath) {
    const cue = getCue(cueId);
    if (!cue || !fieldKey) return false;
    cue.fieldBindings ??= {};
    if (jsonPath) cue.fieldBindings[fieldKey] = String(jsonPath).trim();
    else delete cue.fieldBindings[fieldKey];

    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot.onAirCueId === cueId;
    notify({
        reason: "gfxBinding",
        broadcast: isLive && cueUsesWebpage(cue),
        updateHint: isLive ? { outputId: slot.outputId, channelId: slot.channelId, mode: "partial" } : null
    });
    return true;
}

function setCueTransform(cueId, patch = {}) {
    const cue = getCue(cueId);
    if (!cue) return null;
    const cur = normalizeCueTransform(cue.transform);
    const hasExplicitXY = (patch.x !== undefined && Number(patch.x) !== 0) || (patch.y !== undefined && Number(patch.y) !== 0);

    let nextMode = cur.mode;
    if (patch.mode === "freeform" || patch.mode === "preset") {
        nextMode = patch.mode;
    } else if (patch.preset !== undefined && !hasExplicitXY) {
        nextMode = "preset";
    } else if (hasExplicitXY) {
        nextMode = "freeform";
    }

    const next = normalizeCueTransform({
        mode: nextMode,
        preset: patch.preset !== undefined ? patch.preset : cur.preset,
        x: nextMode === "preset" ? 0 : (patch.x !== undefined ? patch.x : cur.x),
        y: nextMode === "preset" ? 0 : (patch.y !== undefined ? patch.y : cur.y),
        scale: patch.scale !== undefined ? patch.scale : cur.scale
    });
    cue.transform = next;
    cue.bakedSlotId = null;

    const slot = getSlot(cue.outputId, cue.channelId);
    const isLive = slot?.state === "on" && slot.onAirCueId === cueId;
    notify({
        reason: "gfxTransform",
        broadcast: isLive && cueUsesWebpage(cue),
        updateHint: isLive ? { outputId: slot.outputId, channelId: slot.channelId, mode: "partial" } : null
    });
    return next;
}

function resetCueTransform(cueId) {
    return setCueTransform(cueId, { mode: "preset", preset: "default", x: 0, y: 0, scale: 1 });
}

// =========================================================================
// CUSTOM VISUAL & HTML/CSS TEMPLATE CRUD
// =========================================================================
function addCustomTemplate(opts = {}) {
    const g = ensureGfxState();
    const kind = opts.kind === "html" ? "html" : "visual";
    const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const defaultElements = [
        { id: "el_bg", kind: "shape", shapeType: "rect", x: 5, y: 74, w: 46, h: 16, bg: "var(--gfx-surface)", radius: 10, borderWidth: 1, borderColor: "rgba(255,255,255,0.14)", opacity: 0.94 },
        { id: "el_bar", kind: "shape", shapeType: "rect", x: 5, y: 74, w: 1, h: 16, bg: "var(--gfx-primary)", radius: 2 },
        { id: "el_title", kind: "text", fieldKey: "title", text: "{{title}}", x: 8, y: 76, w: 41, h: 7, color: "var(--gfx-text)", fontSize: 38, fontWeight: 800, textAlign: "left" },
        { id: "el_sub", kind: "text", fieldKey: "subtitle", text: "{{subtitle}}", x: 8, y: 83, w: 41, h: 5, color: "var(--gfx-muted)", fontSize: 22, fontWeight: 500, textAlign: "left" }
    ];
    const tpl = {
        id,
        name: String(opts.name || `Custom Design ${g.customTemplates.length + 1}`).trim(),
        category: "Custom",
        badge: kind === "html" ? "HTML/CSS" : "Visual",
        kind,
        defaultChannel: opts.defaultChannel || "main",
        defaultUpdateMode: opts.defaultUpdateMode || "partial",
        defaultAnimIn: opts.defaultAnimIn || "slide-left",
        defaultAnimOut: opts.defaultAnimOut || "slide-left",
        supportsList: true,
        listLabel: "Rows",
        elements: kind === "visual" ? (Array.isArray(opts.elements) ? opts.elements : defaultElements) : [],
        html: opts.html || `<div class="custom-card">\n  <div class="title" data-gfx-field="title">{{title}}</div>\n  <div class="sub" data-gfx-field="subtitle">{{subtitle}}</div>\n</div>`,
        css: opts.css || `.custom-card { position:absolute; left:5%; bottom:6%; padding:20px 32px; background:var(--gfx-surface); border-left:8px solid var(--gfx-primary); border-radius:var(--gfx-radius); }\n.custom-card .title { font-size:38px; font-weight:800; color:var(--gfx-text); }\n.custom-card .sub { font-size:22px; color:var(--gfx-muted); margin-top:4px; }`,
        defaults: opts.defaults || { title: "Custom Graphic", subtitle: "Editable in Studio" }
    };
    const meta = extractTemplateFields(tpl);
    tpl.fields = meta.fields;
    tpl.defaults = meta.defaults;
    tpl.listFields = meta.listFields;
    tpl.hasTimer = !!meta.hasTimer;
    g.customTemplates.push(tpl);
    notify({ reason: "gfxCustomTpl", broadcast: false });
    return tpl;
}

function duplicateTemplateAsCustom(templateId, opts = {}) {
    const source = getTemplate(templateId);
    if (!source) return null;
    if (source.kind === "visual" || source.kind === "html") {
        const copy = JSON.parse(JSON.stringify(source));
        delete copy.id;
        copy.name = `${source.name || "Design"} Copy`;
        return addCustomTemplate(copy);
    }
    const fields = Object.fromEntries((source.fields || []).map(fd => [fd.key, `{{${fd.key}}}`]));
    const html = source.render ? source.render({ ...(source.defaults || {}), ...fields }, ensureGfxState().theme, {}) : "";
    return addCustomTemplate({
        kind: "html",
        name: `${source.name || "Built-in"} Copy`,
        html,
        css: "",
        defaults: { ...(source.defaults || {}) },
        defaultChannel: source.defaultChannel || "main",
        defaultAnimIn: source.defaultAnimIn || "fade",
        defaultAnimOut: source.defaultAnimOut || "fade"
    });
}

function updateCustomTemplate(tplId, patch = {}) {
    const g = ensureGfxState();
    const tpl = g.customTemplates.find(t => t.id === tplId);
    if (!tpl) return null;
    Object.assign(tpl, patch);
    tpl.badge = tpl.kind === "html" ? "HTML/CSS" : "Visual";
    const meta = extractTemplateFields(tpl);
    tpl.fields = meta.fields;
    tpl.defaults = { ...meta.defaults, ...(patch.defaults || {}) };
    tpl.listFields = meta.listFields;
    tpl.hasTimer = !!meta.hasTimer;
    g.cues.filter(cue => cue.templateId === tplId).forEach(cue => {
        cue.fieldRuntime = Object.fromEntries((tpl.fields || []).map(field => [field.key, field.runtime === true]));
        if (tpl.hasTimer && !g.timers[cue.id]) {
            const dur = parseDurationToSec(cue.fields?.durationSec ?? tpl.defaults?.durationSec ?? 300) || 300;
            g.timers[cue.id] = { mode: "countdown", durationSec: dur, remainingSec: dur, running: false, startedAt: null };
        } else if (!tpl.hasTimer) {
            delete g.timers[cue.id];
        }
    });
    const anyLiveUsing = Object.values(g.liveSlots || {}).some(s => {
        if (!s || s.state !== "on" || !s.onAirCueId) return false;
        return getCue(s.onAirCueId)?.templateId === tplId;
    });
    notify({
        reason: "gfxCustomTpl",
        broadcast: anyLiveUsing,
        updateHint: anyLiveUsing ? { mode: "rerender", all: true } : null
    });
    return tpl;
}

function convertCustomTemplateToHtml(tplId) {
    const g = ensureGfxState();
    const tpl = g.customTemplates.find(t => t.id === tplId);
    if (!tpl) return null;
    if (tpl.kind !== "html") {
        const { html, css } = convertVisualTemplateToHtml(tpl);
        updateCustomTemplate(tplId, { kind: "html", html, css });
    }
    return tpl;
}

function deleteCustomTemplate(tplId) {
    const g = ensureGfxState();
    const idx = g.customTemplates.findIndex(t => t.id === tplId);
    if (idx < 0) return false;
    if (g.cues.some(cue => cue.templateId === tplId)) return false;
    g.customTemplates.splice(idx, 1);
    notify({ reason: "gfxCustomTpl", broadcast: false });
    return true;
}

function exportCustomTemplatesJson(tplId = null) {
    const g = ensureGfxState();
    const src = tplId
        ? g.customTemplates.filter(t => t.id === tplId)
        : g.customTemplates;
    return {
        format: "atem-prog-gfx-pack",
        version: 1,
        exportedAt: new Date().toISOString(),
        templates: JSON.parse(JSON.stringify(src))
    };
}

function importCustomTemplatesJson(rawInput) {
    const g = ensureGfxState();
    let parsed = rawInput;
    if (typeof rawInput === "string") {
        try {
            parsed = JSON.parse(rawInput);
        } catch (err) {
            return { ok: false, error: err?.message || "Invalid JSON" };
        }
    }
    const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.templates) ? parsed.templates : (parsed && typeof parsed === "object" && (parsed.kind || parsed.elements || parsed.html) ? [parsed] : null));
    if (!Array.isArray(list) || !list.length) {
        return { ok: false, error: "No custom templates found in JSON pack" };
    }

    const usedIds = new Set(g.customTemplates.map(t => t.id));
    const imported = [];
    list.forEach((raw) => {
        if (!raw || typeof raw !== "object") return;
        const kind = raw.kind === "html" ? "html" : "visual";
        let id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "";
        if (!id || usedIds.has(id)) {
            id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        }
        usedIds.add(id);
        const safeHtml = sanitizeCustomHtml(raw.html || "");
        const tpl = {
            id,
            name: String(raw.name || `Imported Design ${g.customTemplates.length + imported.length + 1}`).trim(),
            category: "Custom",
            badge: kind === "html" ? "HTML/CSS" : "Visual",
            kind,
            defaultChannel: raw.defaultChannel || "main",
            defaultUpdateMode: raw.defaultUpdateMode || "partial",
            defaultAnimIn: raw.defaultAnimIn || "slide-left",
            defaultAnimOut: raw.defaultAnimOut || "slide-left",
            supportsList: raw.supportsList !== false,
            listLabel: String(raw.listLabel || "Rows"),
            elements: kind === "visual" && Array.isArray(raw.elements) ? JSON.parse(JSON.stringify(raw.elements)) : [],
            html: safeHtml,
            css: String(raw.css || ""),
            defaults: raw.defaults && typeof raw.defaults === "object" ? { ...raw.defaults } : {}
        };
        const meta = extractTemplateFields(tpl);
        tpl.fields = meta.fields;
        tpl.defaults = { ...meta.defaults, ...tpl.defaults };
        tpl.listFields = meta.listFields;
        tpl.hasTimer = !!meta.hasTimer;
        g.customTemplates.push(tpl);
        imported.push(tpl);
    });

    if (!imported.length) {
        return { ok: false, error: "No valid templates imported" };
    }
    notify({ reason: "gfxCustomTpl", broadcast: false });
    return { ok: true, count: imported.length, templates: imported };
}

// =========================================================================
// LIVE TIMERS (Ontime / Stagetimer.io Modes, Gaps, Thresholds & Messages)
// =========================================================================
function _ensureTimer(cueId) {
    const g = ensureGfxState();
    const cue = getCue(cueId);
    const dur = parseDurationToSec(cue?.fields?.durationSec ?? 300) || 300;
    const existing = g.timers[cueId];
    if (!existing) {
        g.timers[cueId] = {
            mode: "countdown",
            durationSec: dur,
            remainingSec: dur,
            startTime: "",
            endTime: "",
            trackWallClock: false,
            allowOvertime: true,
            warnSec: 120,
            dangerSec: 30,
            use24h: false,
            showSeconds: true,
            message: "",
            liveMessage: "",
            messageVisible: false,
            messageReplace: false,
            messageFlash: false,
            running: false,
            startedAt: null
        };
    } else {
        if (existing.allowOvertime === undefined) existing.allowOvertime = true;
        if (existing.warnSec === undefined) existing.warnSec = 120;
        if (existing.dangerSec === undefined) existing.dangerSec = 30;
        if (existing.startTime === undefined) existing.startTime = "";
        if (existing.endTime === undefined) existing.endTime = "";
        if (existing.message === undefined) existing.message = "";
        if (existing.liveMessage === undefined) existing.liveMessage = "";
        if (existing.messageVisible === undefined) existing.messageVisible = false;
        if (existing.messageReplace === undefined) existing.messageReplace = false;
        if (existing.messageFlash === undefined) existing.messageFlash = false;
    }
    return g.timers[cueId];
}

function _formatTimeOfDayFromMs(ms, includeSeconds = false) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return includeSeconds ? `${hm}:${pad(d.getSeconds())}` : hm;
}

function _computeCurrentTimerSec(t, nowMs = Date.now()) {
    return computeTimerState(t, nowMs).sec;
}

function updateTimerConfig(cueId, patch = {}) {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    const keys = Object.keys(patch || {});
    const isDraftOnly = keys.length > 0 && keys.every(k => k === "message");

    Object.assign(t, patch);

    if (patch.messageVisible === true && patch.liveMessage === undefined) {
        const clean = String(t.message || "").trim();
        t.liveMessage = clean;
        if (!clean) t.messageVisible = false;
    }

    if (patch.durationHms !== undefined) {
        const parsed = Math.max(0, parseDurationToSec(patch.durationHms));
        t.durationSec = parsed;
        if (!t.running && patch.remainingSec === undefined) {
            t.remainingSec = parsed;
            t.remainingAtStart = parsed;
        }
    }

    if ((patch.startTime !== undefined || patch.endTime !== undefined || patch.mode === "startToEnd") && t.startTime && t.endTime) {
        const gap = computeGapSec(t.startTime, t.endTime);
        if (gap > 0) {
            t.durationSec = gap;
            if (!t.running && patch.remainingSec === undefined) {
                t.remainingSec = gap;
                t.remainingAtStart = gap;
            }
        }
    }

    if (t.mode === "countToEnd" || t.mode === "clock" || (t.mode === "startToEnd" && t.trackWallClock && t.endTime)) {
        _ensureTickLoop();
    }

    if (isDraftOnly) {
        notify({ reason: "gfxTimerDraft", broadcast: false });
        return t;
    }

    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: "partial" } });
    return t;
}

function setTimerMessageLive(cueId, visible, opts = {}) {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    if (opts.replace !== undefined) t.messageReplace = !!opts.replace;
    if (opts.flash !== undefined) t.messageFlash = !!opts.flash;

    if (visible) {
        if (opts.message !== undefined) t.message = String(opts.message);
        const clean = String(t.message || "").trim();
        t.liveMessage = clean;
        t.messageVisible = !!clean;
    } else {
        t.messageVisible = false;
        if (opts.clearDraft) {
            t.message = "";
            t.liveMessage = "";
            t.messageFlash = false;
        }
    }

    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: "partial" } });
    return t;
}

function timerAdjustSec(cueId, deltaSec = 60) {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    const delta = Number(deltaSec) || 0;
    if (t.mode === "countToEnd" || (t.mode === "startToEnd" && t.trackWallClock)) {
        const baseMs = parseTimeOfDayTodayMs(t.endTime) ?? (Date.now() + 1800 * 1000);
        const nextMs = baseMs + delta * 1000;
        const secPart = new Date(nextMs).getSeconds();
        t.endTime = _formatTimeOfDayFromMs(nextMs, secPart !== 0);
        if (t.mode === "startToEnd" && t.startTime) {
            const gap = computeGapSec(t.startTime, t.endTime);
            if (gap > 0) t.durationSec = gap;
        }
        t.remainingSec = _computeCurrentTimerSec(t, Date.now());
    } else if (t.running) {
        if (t.mode === "countup" || t.mode === "stopwatch") {
            t.elapsedBaseSec = Math.max(0, (t.elapsedBaseSec || 0) + delta);
        } else {
            t.remainingAtStart = (t.remainingAtStart ?? t.remainingSec ?? t.durationSec ?? 0) + delta;
        }
        t.remainingSec = _computeCurrentTimerSec(t, Date.now());
    } else {
        const next = Math.max(0, (t.remainingSec ?? t.durationSec ?? 0) + delta);
        t.remainingSec = next;
        t.remainingAtStart = next;
        t.durationSec = Math.max(t.durationSec || 0, next);
    }
    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: "partial" } });
    return t;
}

function timerStart(cueId) {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    const now = Date.now();
    if (t.mode === "countup" || t.mode === "stopwatch") {
        t.elapsedBaseSec = Number(t.remainingSec || 0);
    } else {
        t.remainingAtStart = Number(t.remainingSec ?? t.durationSec ?? 300);
    }
    t.running = true;
    t.startedAt = now;
    _ensureTickLoop();
    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: "partial" } });
    return t;
}

function timerPause(cueId) {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    const cur = _computeCurrentTimerSec(t, Date.now());
    t.remainingSec = cur;
    t.running = false;
    t.startedAt = null;
    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: "partial" } });
    return t;
}

function timerStop(cueId) {
    return timerPause(cueId);
}

function timerReset(cueId, newDurationSec = null) {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    if (newDurationSec !== null && newDurationSec !== undefined) {
        t.durationSec = Math.max(0, parseDurationToSec(newDurationSec));
    }
    const base = (t.mode === "countup" || t.mode === "stopwatch") ? 0 : (t.durationSec || 0);
    t.remainingSec = base;
    t.remainingAtStart = base;
    t.elapsedBaseSec = 0;
    t.running = false;
    t.startedAt = null;
    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: "partial" } });
    return t;
}

function setTimerMode(cueId, mode = "countdown") {
    const t = _ensureTimer(cueId);
    const cue = getCue(cueId);
    const prevMode = t.mode;
    const valid = ["countdown", "countup", "stopwatch", "countToEnd", "startToEnd", "clock"];
    t.mode = valid.includes(mode) ? mode : "countdown";

    if (t.mode === "countToEnd" && !t.endTime) {
        t.endTime = _formatTimeOfDayFromMs(Date.now() + 30 * 60000);
    }
    if (t.mode === "startToEnd") {
        if (!t.startTime) t.startTime = "10:00";
        if (!t.endTime) t.endTime = "10:30";
        const gap = computeGapSec(t.startTime, t.endTime);
        if (gap > 0) t.durationSec = gap;
    }

    const hintMode = (prevMode === "clock" || t.mode === "clock") ? "full" : "partial";
    if (t.mode === "countToEnd" || t.mode === "clock") {
        t.running = false;
        t.startedAt = null;
        t.remainingSec = _computeCurrentTimerSec(t, Date.now());
        _ensureTickLoop();
        notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: hintMode } });
        return t;
    }

    const base = (t.mode === "countup" || t.mode === "stopwatch") ? 0 : (t.durationSec || 0);
    t.remainingSec = base;
    t.remainingAtStart = base;
    t.elapsedBaseSec = 0;
    t.running = false;
    t.startedAt = null;
    if (t.mode === "startToEnd" && t.trackWallClock && t.endTime) {
        _ensureTickLoop();
    }
    notify({ reason: "gfxTimer", broadcast: true, updateHint: { outputId: cue?.outputId, channelId: cue?.channelId, mode: hintMode } });
    return t;
}

function adjustScore(cueId, side = "a", delta = 1) {
    const cue = getCue(cueId);
    if (!cue) return false;
    const key = String(side).toLowerCase() === "b" ? "scoreB" : "scoreA";
    const cur = Number(cue.fields?.[key] ?? 0) || 0;
    return setCueField(cueId, key, Math.max(0, cur + (Number(delta) || 0)));
}

function _hasActiveTickWork() {
    const g = ensureGfxState();
    const anyTimer = Object.values(g.timers || {}).some(t => t?.running || t?.mode === "countToEnd" || t?.mode === "clock" || (t?.mode === "startToEnd" && t?.trackWallClock));
    const anyCycle = Object.values(g.liveSlots || {}).some(s => {
        if (!s || s.state !== "on" || !s.onAirCueId) return false;
        const c = getCue(s.onAirCueId);
        return c && Number(c.cycleSec) > 0 && Array.isArray(c.items) && c.items.length > 1;
    });
    return anyTimer || anyCycle;
}

// Start a single shared 1Hz timer/playlist cycle loop when needed; automatically clears itself
// when no running timers, wall clocks, or cycling Data Lists remain active.
function _ensureTickLoop() {
    if (_tickInterval || typeof setInterval === "undefined") return;
    _tickInterval = setInterval(() => {
        if (!_hasActiveTickWork()) {
            clearInterval(_tickInterval);
            _tickInterval = null;
            return;
        }
        const g = ensureGfxState();
        const now = Date.now();
        Object.entries(g.timers || {}).forEach(([cueId, t]) => {
            if (!t) return;
            const liveWall = t.mode === "countToEnd" || t.mode === "clock" || (t.mode === "startToEnd" && t.trackWallClock);
            if (!t.running && !liveWall) return;
            t.remainingSec = _computeCurrentTimerSec(t, now);
            if (t.mode === "countdown" && t.allowOvertime === false && t.remainingSec <= 0) {
                t.running = false;
                t.startedAt = null;
            }
        });

        Object.values(g.liveSlots || {}).forEach(s => {
            if (!s || s.state !== "on" || !s.onAirCueId) return;
            const cue = getCue(s.onAirCueId);
            if (!cue || !(Number(cue.cycleSec) > 0) || !Array.isArray(cue.items) || cue.items.length <= 1) return;
            const nextCount = (_cycleCounters.get(cue.id) || 0) + 1;
            if (nextCount >= Number(cue.cycleSec)) {
                _cycleCounters.set(cue.id, 0);
                cue.activeItemIndex = ((cue.activeItemIndex || 0) + 1) % cue.items.length;
                if (cueUsesWebpage(cue)) {
                    broadcastGfxState(getSnapshot({ outputId: s.outputId, channelId: s.channelId, mode: "partial" }));
                }
            } else {
                _cycleCounters.set(cue.id, nextCount);
            }
        });

        notify({ reason: "gfxTick", persist: false, broadcast: false });
    }, 1000);
}

// =========================================================================
// LIVE JSON DATA FEED & THEME/OUTPUT SETTINGS
// =========================================================================
function applyExternalData(dataObj, { replace = false } = {}) {
    if (!dataObj || typeof dataObj !== "object") return false;
    const g = ensureGfxState();
    g.dataFeed ??= { url: "", pollMs: 3000, enabled: false, data: {}, lastUpdated: 0, lastError: "" };
    g.dataFeed.data = replace ? { ...dataObj } : { ...(g.dataFeed.data || {}), ...dataObj };
    g.dataFeed.lastUpdated = Date.now();
    g.dataFeed.lastError = "";

    const liveSlots = Object.values(g.liveSlots || {}).filter(s => s?.state === "on" && s.onAirCueId);
    const webpageLive = liveSlots.some(slot => cueUsesWebpage(getCue(slot.onAirCueId)));
    notify({
        reason: "gfxDataFeed",
        persist: false,
        broadcast: webpageLive,
        updateHint: liveSlots.length > 0 ? { mode: "partial", all: true } : null
    });
    return true;
}

async function pollDataFeedNow() {
    const g = ensureGfxState();
    const url = String(g.dataFeed?.url || "").trim();
    if (!url || typeof fetch !== "function") return false;
    try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const payload = (json && json.ok === true && json.data && typeof json.data === "object") ? json.data : json;
        return applyExternalData(payload, { replace: true });
    } catch (err) {
        g.dataFeed.lastError = String(err?.message || err);
        notify({ reason: "gfxDataError", persist: false, broadcast: false });
        return false;
    }
}

function setDataFeedConfig(patch = {}) {
    const g = ensureGfxState();
    g.dataFeed = { ...(g.dataFeed || {}), ...patch };
    if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
    if (g.dataFeed.enabled && g.dataFeed.url && typeof setInterval !== "undefined") {
        const ms = Math.max(500, Number(g.dataFeed.pollMs) || 3000);
        pollDataFeedNow();
        _pollTimer = setInterval(pollDataFeedNow, ms);
    }
    notify({ reason: "gfxFeedCfg", broadcast: false });
}

function updateTheme(patch = {}) {
    const g = ensureGfxState();
    g.theme = { ...(g.theme || {}), ...patch };
    const anyLive = Object.values(g.liveSlots || {}).some(s => s?.state === "on");
    notify({
        reason: "gfxTheme",
        broadcast: anyLive,
        updateHint: anyLive ? { mode: "rerender", all: true } : null
    });
}

function updateOutput(patch = {}) {
    const g = ensureGfxState();
    g.output = { ...(g.output || {}), ...patch };
    if ((patch.mode === "webpage" || patch.mode === "atemMp")) {
        g.channels.forEach(channel => {
            if (!channel._rendererExplicit) channel.renderer = patch.mode;
        });
    }
    notify({ reason: "gfxOutput", broadcast: false });
}

async function bakeCueList(cueId) {
    const g = ensureGfxState();
    const cue = getCue(cueId);
    if (!cue) return [];
    if (!canPrebakeCue(cue, getTemplate(cue.templateId)).allowed) return [];
    const res = await bakeCueListToMediaPool(cue, g.theme, {
        timer: g.timers[cue.id] || null,
        nowMs: Date.now(),
        dataFeedData: g.dataFeed?.data || {},
        customTemplates: g.customTemplates
    });
    notify({ reason: "gfxBaked", broadcast: false });
    return res;
}

async function bakeAllCues() {
    const g = ensureGfxState();
    const eligible = g.cues.filter(c => canPrebakeCue(c, getTemplate(c.templateId)).allowed);
    const res = await bakeAllCuesToMediaPool(eligible, g.theme, {
        timers: g.timers,
        nowMs: Date.now(),
        dataFeedData: g.dataFeed?.data || {},
        customTemplates: g.customTemplates
    });
    notify({ reason: "gfxBaked", broadcast: false });
    return res;
}

function resumeBackgroundLoops() {
    const g = ensureGfxState();
    if (_hasActiveTickWork()) _ensureTickLoop();
    if (g.dataFeed?.enabled && g.dataFeed?.url && typeof setInterval !== "undefined" && !_pollTimer) {
        const ms = Math.max(500, Number(g.dataFeed.pollMs) || 3000);
        pollDataFeedNow();
        _pollTimer = setInterval(pollDataFeedNow, ms);
    }
}

registerStateProvider(() => getSnapshot(null));

const GfxEngine = {
    GFX_TEMPLATES,
    ensureGfxState,
    subscribe,
    getSnapshot,
    getOutputMode,
    getOutputs,
    getOutput,
    getOutputComposition,
    addOutputLayer,
    updateOutputLayer,
    moveOutputLayer,
    removeOutputLayer,
    updateChannel,
    addOutput,
    updateOutputTarget,
    deleteOutput,
    getSlot,
    getOutputSlots,
    getTemplate,
    getCue,
    getChannel,
    getFieldGroups,
    addFieldGroup,
    updateFieldGroup,
    addFieldGroupRow,
    updateFieldGroupRow,
    getCueCapabilities,
    isCueComposed: (cueOrId) => isCueComposed(typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId),
    canTakeCue: (cueOrId) => canTakeCue(typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId),
    getGroupRowStatus,
    getEffectiveRenderer,
    buildControlPayload,
    stageCueItem,
    getStagedCueFields,
    getNextValidRowIndex,
    getAllTemplates: () => getAllTemplates(ensureGfxState().customTemplates),
    resolveCueFields: (cue) => {
        const g = ensureGfxState();
        return resolveCueFields(cue, getTemplate(cue?.templateId), g.dataFeed?.data || {}, {
            timer: g.timers?.[cue?.id] || null,
            nowMs: Date.now()
        });
    },
    renderCueHtml: (cue, runtime = {}) => {
        const g = ensureGfxState();
        return renderCueHtml(cue, g.theme, {
            timer: g.timers?.[cue?.id] || null,
            nowMs: Date.now(),
            dataFeedData: g.dataFeed?.data || {},
            customTemplates: g.customTemplates,
            ...runtime
        });
    },
    addCue,
    updateCue,
    deleteCue,
    duplicateCue,
    moveCue,
    addCueItem,
    updateCueItem,
    deleteCueItem,
    importCueItemsFromText,
    selectCueItem,
    stepCueItem,
    previewCue,
    takeCue,
    outSlot,
    outChannel,
    outOutput,
    outAll,
    nextCue,
    setCueField,
    setCueFieldBinding,
    setCueTransform,
    resetCueTransform,
    addCustomTemplate,
    duplicateTemplateAsCustom,
    updateCustomTemplate,
    convertCustomTemplateToHtml,
    deleteCustomTemplate,
    exportCustomTemplatesJson,
    importCustomTemplatesJson,
    updateTimerConfig,
    setTimerMessageLive,
    timerAdjustSec,
    timerStart,
    timerPause,
    timerStop,
    timerReset,
    setTimerMode,
    adjustScore,
    broadcastCurrentState,
    applyExternalData,
    pollDataFeedNow,
    setDataFeedConfig,
    updateTheme,
    updateOutput,
    getScratchSlotPair: () => getScratchSlotPair(ensureGfxState().output),
    saveCueToMediaPoolSlot: (cue, slotId) => {
        const g = ensureGfxState();
        return saveCueToMediaPoolSlot(cue, slotId, g.theme, { timer: g.timers?.[cue?.id], nowMs: Date.now(), dataFeedData: g.dataFeed?.data || {}, customTemplates: g.customTemplates });
    },
    bakeCueList,
    bakeAllCues,
    canPrebakeCue: (cueOrId) => {
        const cue = typeof cueOrId === "string" ? getCue(cueOrId) : cueOrId;
        if (!cue) return { allowed: false, reason: "Cue not found." };
        return canPrebakeCue(cue, getTemplate(cue.templateId));
    },
    resumeBackgroundLoops,
    openLiveOutputWindow,
    openFillAndKeyPair,
    getLiveOutputUrl
};

if (typeof window !== "undefined") {
    window.GfxEngine = GfxEngine;
}
export { GfxEngine };
export default GfxEngine;

// =========================================================================
// UNIFIED ACTION AND OSC/COMPANION DISPATCHER (js/core/actions.js)
// Owner: external control gateway. Validates and canonicalizes actions from UI, Touch Remote, Cue Stack, Companion HTTP, and UDP OSC.
// Exports/entry points: `AtemActions` with `dispatch`, `dispatchOsc`, `parseOscPath`, and `listActions` (also exposed on `window`).
// Load: ESM after domain engines/globals it resolves lazily; depends on their public APIs and one-based external/index conventions.
// State/resources: normally delegates rather than owning state; validates profile/resource bounds before invoking Switcher/GFX/CueStack/Audio engines.
// Flow: caller -> normalize/validate -> handler -> domain engine -> `{ok, action, error}` result for bridge/remote acknowledgement.
// Troubleshoot: inspect alias/canonical type and OSC argument parsing first, then the handler's resource/profile validation.
// =========================================================================

const TRANSITION_STYLES = new Set(["Mix", "Dip", "Wipe", "DVE"]);

// Legacy Touch Remote action names normalized to canonical "<domain>.<verb>" handlers
const ACTION_ALIASES = {
    setProgram: "me.setProgram",
    setPreview: "me.setPreview",
    cut: "me.cut",
    auto: "me.auto",
    ftb: "me.ftb",
    setTransitionStyle: "me.setTransitionStyle",
    setTransitionRate: "me.setTransitionRate",
    togglePrevTrans: "me.togglePreviewTransition",
    toggleNextTrans: "me.toggleNextTransition",
    toggleUSK: "usk.setOnAir",
    setUSKSource: "usk.setSource",
    setAux: "aux.setSource",
    toggleDSK: "dsk.setOnAir",
    autoDSK: "dsk.auto",
    toggleDSKTie: "dsk.setTie",
    setDSKSource: "dsk.setSource",
    setSSBoxEnabled: "ss.setBoxEnabled",
    setSSBoxSource: "ss.setBoxSource",
    setSSArtSource: "ss.setArtSource",
    applySSPreset: "ss.applyPreset",
    gangAction: "gang.execute",
    controlMediaClip: "mediaPlayer.transport",
    runMacro: "macro.run",
    toggleStream: "stream.toggle",
    toggleRecord: "record.toggle",
    takeGfx: "gfx.take",
    outGfx: "gfx.out",
    outAllGfx: "gfx.outAll",
    nextGfx: "gfx.next"
};

function getAvailableME(meIndex) {
    const idx = Number(meIndex ?? 0);
    if (!Number.isInteger(idx) || idx < 0) return null;
    const profile = typeof getProfile === "function" ? getProfile() : null;
    if (profile && idx >= (profile.me || 1)) return null;
    const ws = state?.workspaces?.find(w => w.type === "me" && w.resourceId === idx);
    return ws && (typeof isWorkspaceAvailable !== "function" || isWorkspaceAvailable(ws)) ? ws : null;
}

function getAvailableSS(ssIndex) {
    const idx = Number(ssIndex ?? 0);
    if (!Number.isInteger(idx) || idx < 0) return null;
    const profile = typeof getProfile === "function" ? getProfile() : null;
    if (profile && idx >= (profile.superSource || 0)) return null;
    const ws = state?.workspaces?.find(w => w.type === "superSource" && w.resourceId === idx);
    return ws && (typeof isWorkspaceAvailable !== "function" || isWorkspaceAvailable(ws)) ? ws : null;
}

function getValidatedDSK(dskIndex) {
    const idx = Number(dskIndex ?? 0);
    if (!Number.isInteger(idx) || idx < 0) return null;
    const profile = typeof getProfile === "function" ? getProfile() : null;
    if (profile && idx >= (profile.downstreamKeyers || 0)) return null;
    return typeof getDSK === "function" ? getDSK(idx) : state?.dsks?.[idx] || null;
}

function getGfxEngineRef() {
    if (typeof GfxEngine !== "undefined") return GfxEngine;
    if (typeof globalThis !== "undefined" && globalThis.GfxEngine) return globalThis.GfxEngine;
    return null;
}

function getCueStackRef() {
    if (typeof CueStackEngine !== "undefined") return CueStackEngine;
    if (typeof globalThis !== "undefined" && globalThis.CueStackEngine) return globalThis.CueStackEngine;
    return null;
}

function getAudioEngineRef() {
    if (typeof AudioMixerEngine !== "undefined") return AudioMixerEngine;
    if (typeof globalThis !== "undefined" && globalThis.AudioMixerEngine) return globalThis.AudioMixerEngine;
    return null;
}

function resolveGfxCueRef(eng, cueRef) {
    if (!eng) return null;
    const cues = eng.ensureGfxState?.()?.cues || [];
    if (cueRef === undefined || cueRef === null || cueRef === "") return cues[0] || null;
    if (typeof cueRef === "number" && Number.isInteger(cueRef)) {
        return cues[cueRef - 1] || cues[cueRef] || null;
    }
    const str = String(cueRef).trim();
    const byId = eng.getCue?.(str) || cues.find(c => c.id === str);
    if (byId) return byId;
    if (/^\d+$/.test(str)) {
        const idx = parseInt(str, 10) - 1;
        return idx >= 0 ? cues[idx] || null : null;
    }
    return null;
}

const HANDLERS = {
    "me.setProgram"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        return SwitcherEngine.setMEProgram(ws.resourceId, a.source ?? "") ? null : "Failed to set M/E Program";
    },
    "me.setPreview"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        return SwitcherEngine.setMEPreview(ws.resourceId, a.source ?? "") ? null : "Failed to set M/E Preview";
    },
    "me.cut"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        SwitcherEngine.performTransitionCut(ws.resourceId, { record: a.record !== false, emit: a.emit !== false });
        return null;
    },
    "me.auto"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        SwitcherEngine.performTransitionAuto(ws.resourceId);
        return null;
    },
    "me.ftb"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        SwitcherEngine.performFTB(ws.resourceId);
        return null;
    },
    "me.setTransitionStyle"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        const style = TRANSITION_STYLES.has(a.style) ? a.style : "Mix";
        SwitcherEngine.setTransitionStyle(ws.resourceId, style);
        return null;
    },
    "me.setTransitionRate"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        const rate = Math.max(1, Math.min(250, Math.round(Number(a.rate) || 25)));
        SwitcherEngine.setTransitionRate(ws.resourceId, rate);
        return null;
    },
    "me.setTransitionParam"(a) {
        const ws = getAvailableME(a.me);
        if (!ws || !a.param) return "Invalid M/E or transition parameter";
        return SwitcherEngine.setTransitionParam(ws.resourceId, String(a.param), a.value)
            ? null
            : "Rejected transition parameter value";
    },
    "me.togglePreviewTransition"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        const next = a.enabled !== undefined ? !!a.enabled : !ws.data.previewTransition;
        SwitcherEngine.setPreviewTransition(ws.resourceId, next);
        return null;
    },
    "me.toggleNextTransition"(a) {
        const ws = getAvailableME(a.me);
        if (!ws) return "Invalid or unavailable M/E index";
        if (a.target === "bkgd") SwitcherEngine.toggleNextTransitionBkgd(ws.resourceId);
        else SwitcherEngine.toggleNextTransitionKey(ws.resourceId, Number(a.target) || 0);
        return null;
    },

    "usk.setOnAir"(a) {
        const ws = getAvailableME(a.me);
        const uskIdx = Number(a.usk ?? 0);
        const maxUsk = typeof getUpstreamKeyersPerME === "function" ? getUpstreamKeyersPerME(getProfile()) : 4;
        const usk = ws?.data?.usk?.[uskIdx];
        if (!ws || !usk || !Number.isInteger(uskIdx) || uskIdx < 0 || uskIdx >= maxUsk) return "Invalid or unavailable USK";
        const next = a.enabled !== undefined ? !!a.enabled : !usk.enabled;
        const direct = a.direct !== undefined ? !!a.direct : true;
        SwitcherEngine.setLayerEnabled(ws, uskIdx, next, "usk", direct);
        return null;
    },
    "usk.setSource"(a) {
        const ws = getAvailableME(a.me);
        const uskIdx = Number(a.usk ?? 0);
        const maxUsk = typeof getUpstreamKeyersPerME === "function" ? getUpstreamKeyersPerME(getProfile()) : 4;
        if (!ws || !Number.isInteger(uskIdx) || uskIdx < 0 || uskIdx >= maxUsk) return "Invalid or unavailable USK";
        return SwitcherEngine.setLayerSource(ws, uskIdx, a.source ?? "", "usk")
            ? null
            : "Invalid or illegal USK source";
    },
    "usk.runKeyframe"(a) {
        const ws = getAvailableME(a.me);
        const uskIdx = Number(a.usk ?? 0);
        const maxUsk = typeof getUpstreamKeyersPerME === "function" ? getUpstreamKeyersPerME(getProfile()) : 4;
        if (!ws || !Number.isInteger(uskIdx) || uskIdx < 0 || uskIdx >= maxUsk) return "Invalid or unavailable USK";
        return SwitcherEngine.runUSKKeyframe(ws, uskIdx, a.target || "A")
            ? null
            : "Unable to run USK keyframe";
    },

    "dsk.setOnAir"(a) {
        const dsk = getValidatedDSK(a.dsk);
        if (!dsk) return "Invalid or unavailable DSK index";
        const next = a.enabled !== undefined ? !!a.enabled : !dsk.enabled;
        SwitcherEngine.setDSKEnabled(dsk.id, next);
        return null;
    },
    "dsk.auto"(a) {
        const dsk = getValidatedDSK(a.dsk);
        if (!dsk) return "Invalid or unavailable DSK index";
        SwitcherEngine.performDSKAuto(dsk.id);
        return null;
    },
    "dsk.setTie"(a) {
        const dsk = getValidatedDSK(a.dsk);
        if (!dsk) return "Invalid or unavailable DSK index";
        const next = a.tie !== undefined ? !!a.tie : !dsk.tie;
        SwitcherEngine.setDSKTie(dsk.id, next);
        return null;
    },
    "dsk.setSource"(a) {
        const dsk = getValidatedDSK(a.dsk);
        if (!dsk) return "Invalid or unavailable DSK index";
        const fn = SwitcherEngine.setDSKFill || SwitcherEngine.setDSKSource;
        if (typeof fn !== "function") return "DSK source setter unavailable";
        return fn(dsk.id, a.source ?? "") ? null : "Invalid or illegal DSK fill source";
    },

    "aux.setSource"(a) {
        const ch = Number(a.aux);
        const maxAux = (typeof getProfile === "function" ? getProfile()?.assignableOutputs : 0) || 0;
        if (!Number.isInteger(ch) || ch < 1 || ch > maxAux) return "Invalid or unavailable Aux channel";
        return SwitcherEngine.setAuxSource(ch, a.source ?? "") ? null : "Invalid or illegal Aux source";
    },

    "ss.setBoxEnabled"(a) {
        const ws = getAvailableSS(a.ss);
        const boxIdx = Number(a.box ?? 0);
        const box = ws?.data?.boxes?.[boxIdx];
        if (!ws || !box) return "Invalid or unavailable SuperSource box";
        const next = a.enabled !== undefined ? !!a.enabled : !box.enabled;
        SwitcherEngine.setLayerEnabled(ws, boxIdx, next, "box");
        return null;
    },
    "ss.setBoxSource"(a) {
        const ws = getAvailableSS(a.ss);
        const boxIdx = Number(a.box ?? 0);
        if (!ws || !ws?.data?.boxes?.[boxIdx]) return "Invalid or unavailable SuperSource box";
        return SwitcherEngine.setLayerSource(ws, boxIdx, a.source ?? "", "box")
            ? null
            : "Invalid or illegal SuperSource box source";
    },
    "ss.setArtSource"(a) {
        const ws = getAvailableSS(a.ss);
        if (!ws) return "Invalid or unavailable SuperSource";
        SwitcherEngine.setSuperSourceArt(ws.resourceId, { artSource: a.source ?? "" });
        return null;
    },
    "ss.applyPreset"(a) {
        const ws = getAvailableSS(a.ss);
        if (!ws || typeof ShowTemplates === "undefined") return "SuperSource or ShowTemplates unavailable";
        const preset = ShowTemplates.getAllSSPresets().find(p => p.id === a.presetId);
        if (!preset) return "SuperSource preset not found";
        ShowTemplates.applySSPreset(ws, preset, { animate: !!a.animate });
        return null;
    },

    "gang.execute"(a) {
        const targets = Array.isArray(a.targets) ? a.targets : [];
        const mode = a.mode || "cut";
        const auxPreviewMap = (a.auxPreviewMap && typeof a.auxPreviewMap === "object") ? a.auxPreviewMap : {};
        targets.forEach(t => {
            if (typeof t !== "string") return;
            const meMatch = t.match(/^me:(\d+)$/);
            if (meMatch) {
                const ws = getAvailableME(Number(meMatch[1]));
                if (!ws) return;
                if (mode === "cut") SwitcherEngine.performTransitionCut(ws.resourceId, { record: true, emit: true });
                else if (mode === "auto") SwitcherEngine.performTransitionAuto(ws.resourceId);
                else if (mode === "ftb") SwitcherEngine.performFTB(ws.resourceId);
                return;
            }
            const auxMatch = t.match(/^aux:(\d+)$/);
            if (auxMatch && (mode === "cut" || mode === "auto")) {
                const auxNum = Number(auxMatch[1]);
                const maxAux = (typeof getProfile === "function" ? getProfile()?.assignableOutputs : 0) || 0;
                if (auxNum >= 1 && auxNum <= maxAux && auxPreviewMap[t] !== undefined) {
                    SwitcherEngine.setAuxSource(auxNum, auxPreviewMap[t]);
                }
            }
        });
        return null;
    },

    "mediaPlayer.setSlot"(a) {
        const mpIdx = Number(a.mp ?? 0);
        const mpCount = (typeof getProfile === "function" ? getProfile()?.mediaPlayers : 1) || 1;
        if (!Number.isInteger(mpIdx) || mpIdx < 0 || mpIdx >= mpCount) return "Invalid or unavailable Media Player index";
        const val = (a.mediaId === null || a.mediaId === undefined || a.mediaId === "") ? null : Number(a.mediaId);
        return SwitcherEngine.setMediaPlayerSlot(mpIdx, val) ? null : "Failed to set Media Player slot";
    },
    "mediaPlayer.transport"(a) {
        const id = Number(a.mediaId);
        const action = String(a.action || "toggle");
        if (action === "loop") {
            const item = (state?.media || []).find(m => m.id === id);
            if (!item) return "Media item not found";
            item.loop = item.loop === false;
            if (item._video) item._video.loop = item.loop;
            return null;
        }
        if (typeof CanvasRenderer === "undefined" || typeof CanvasRenderer.controlMediaClip !== "function") {
            return "CanvasRenderer media transport unavailable";
        }
        return CanvasRenderer.controlMediaClip(id, action) ? null : "Media clip not found or not playable";
    },

    "macro.run"(a) {
        const slot = Number(a.index);
        if (!Number.isInteger(slot) || slot < 0 || !state?.macros?.[slot]) return "Macro slot empty or invalid";
        if (typeof MacroPlayer === "undefined" || typeof MacroPlayer.playMacro !== "function") return "MacroPlayer unavailable";
        MacroPlayer.playMacro(slot, { mode: a.mode || "live", speed: Number(a.speed) || 1 });
        return null;
    },

    "stream.toggle"() {
        if (state?.streaming?.status === "streaming" || state?.streaming?.status === "connecting") SwitcherEngine.stopStreaming();
        else SwitcherEngine.startStreaming();
        return null;
    },
    "stream.start"() {
        SwitcherEngine.startStreaming();
        return null;
    },
    "stream.stop"() {
        SwitcherEngine.stopStreaming();
        return null;
    },

    "record.toggle"() {
        if (state?.recording?.status === "recording") SwitcherEngine.stopRecording();
        else SwitcherEngine.startRecording();
        return null;
    },
    "record.start"() {
        SwitcherEngine.startRecording();
        return null;
    },
    "record.stop"() {
        SwitcherEngine.stopRecording();
        return null;
    },
    "record.switchDisk"() {
        SwitcherEngine.switchRecordingDisk();
        return null;
    },

    "gfx.take"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        if (a.row !== undefined && !eng.stageCueItem?.(cue.id, Number(a.row), a.fieldGroupId || "primary")) {
            return "Invalid or incomplete GFX record";
        }
        if (eng.isCueComposed?.(cue.id) === false) return "GFX design is not assigned to an output layer";
        if (eng.canTakeCue?.(cue.id) === false) return "Stage a valid GFX record before taking";
        eng.takeCue(cue.id, a.opts || {});
        return null;
    },
    "gfx.toggle"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        const outId = cue.outputId || "program";
        const chId = cue.channelId || "main";
        const slot = eng.getSlot?.(outId, chId);
        if (slot?.state === "on" && slot?.onAirCueId === cue.id) {
            eng.outSlot(outId, chId);
        } else {
            if (eng.isCueComposed?.(cue.id) === false) return "GFX design is not assigned to an output layer";
            if (eng.canTakeCue?.(cue.id) === false) return "Stage a valid GFX record before taking";
            eng.takeCue(cue.id, a.opts || {});
        }
        return null;
    },
    "gfx.out"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        if (!a.cueId && !a.cue && !a.outputId && !a.channelId) {
            eng.outAll();
            return null;
        }
        const outputs = typeof eng.getOutputs === "function" ? eng.getOutputs() : [];
        const hasExplicitOutput = !!(a.outputId && outputs.some(o => o.id === a.outputId));
        if (a.cueId || a.cue || (!hasExplicitOutput && a.outputId)) {
            const cue = resolveGfxCueRef(eng, a.cueId ?? a.cue ?? a.outputId);
            if (cue && (!hasExplicitOutput || (a.cueId && a.cueId === cue.id))) {
                return eng.outSlot(cue.outputId || "program", cue.channelId || "main") ? null : "GFX output/layer not found";
            }
        }
        if (hasExplicitOutput || a.channelId) {
            return eng.outSlot(a.outputId || "program", a.channelId || "main") ? null : "GFX output/layer not found";
        }
        return "GFX cue or output not found";
    },
    "gfx.outAll"() {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        eng.outAll();
        return null;
    },
    "gfx.next"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        return eng.nextCue(a.channelId || "main", a.outputId || "program") ? null : "No GFX cues on target channel";
    },
    "gfx.stepItem"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        return eng.stepCueItem(cue.id, Number(a.delta) || 1) ? null : "GFX cue has no Data List items";
    },
    "gfx.stageRow"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX design instance not found";
        return eng.stageCueItem?.(cue.id, Number(a.row ?? a.rowIndex ?? 0), a.fieldGroupId || "primary")
            ? null
            : "Invalid or incomplete GFX record";
    },
    "gfx.clearField"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue || !a.field) return "GFX design instance or field not found";
        eng.setCueField(cue.id, String(a.field), "");
        return null;
    },
    "gfx.channelTransport"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const op = String(a.operation || a.action || "").toLowerCase();
        const outputId = a.outputId || "program";
        const channelId = a.channelId || "main";
        if (op === "out" || op === "off" || op === "clear") {
            return eng.outSlot(outputId, channelId) ? null : "GFX channel not found";
        }
        if (op === "reset") {
            const priorCueId = eng.getSlot(outputId, channelId)?.onAirCueId;
            eng.outSlot(outputId, channelId);
            const cueRef = a.designInstanceId || a.cueId || priorCueId;
            const cue = resolveGfxCueRef(eng, cueRef);
            if (cue) eng.timerReset(cue.id);
            return null;
        }
        return "Unknown GFX channel transport operation";
    },
    "gfx.setRenderer"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        if (a.renderer !== "webpage" && a.renderer !== "atemMp") return "Invalid GFX renderer";
        return eng.updateChannel(a.channelId || "main", { renderer: a.renderer }) ? null : "GFX channel not found";
    },
    "gfx.outputLayerAdd"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        return eng.addOutputLayer?.(a.outputId || "program", a.designInstanceId || a.cueId, a)
            ? null : "GFX output or design instance not found";
    },
    "gfx.outputLayerUpdate"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        return eng.updateOutputLayer?.(a.outputId || "program", a.layerId, a.patch || a)
            ? null : "GFX output layer not found";
    },
    "gfx.outputLayerMove"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        return eng.moveOutputLayer?.(a.outputId || "program", a.layerId, Number(a.delta) || 1)
            ? null : "GFX output layer cannot move";
    },
    "gfx.outputLayerRemove"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        return eng.removeOutputLayer?.(a.outputId || "program", a.layerId)
            ? null : "GFX output layer not found";
    },
    "gfx.timerStart"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        eng.timerStart(cue.id);
        return null;
    },
    "gfx.timerPause"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        eng.timerPause(cue.id);
        return null;
    },
    "gfx.timerStop"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        eng.timerStop(cue.id);
        return null;
    },
    "gfx.timerToggle"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        const t = eng.ensureGfxState?.().timers?.[cue.id];
        if (t?.running) eng.timerPause(cue.id);
        else eng.timerStart(cue.id);
        return null;
    },
    "gfx.timerReset"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        eng.timerReset(cue.id, a.duration !== undefined ? a.duration : null);
        return null;
    },
    "gfx.timerAdjust"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        eng.timerAdjustSec(cue.id, Number(a.deltaSec ?? a.delta) || 0);
        return null;
    },
    "gfx.timerMessage"(a) {
        const eng = getGfxEngineRef();
        if (!eng) return "GfxEngine unavailable";
        const cue = resolveGfxCueRef(eng, a.designInstanceId ?? a.cueId ?? a.cue);
        if (!cue) return "GFX cue not found";
        eng.setTimerMessageLive(cue.id, a.visible !== false, {
            message: a.message,
            replace: a.replace,
            flash: a.flash
        });
        return null;
    },

    "cuestack.go"() {
        const cs = getCueStackRef();
        if (!cs) return "CueStackEngine unavailable";
        const stateObj = cs.ensureState?.();
        if (!stateObj?.cues?.length) return "Cue stack is empty";
        cs.go();
        return null;
    },
    "cuestack.next"() {
        const cs = getCueStackRef();
        if (!cs) return "CueStackEngine unavailable";
        return cs.next() ? null : "Cue stack is empty";
    },
    "cuestack.prev"() {
        const cs = getCueStackRef();
        if (!cs) return "CueStackEngine unavailable";
        return cs.prev() ? null : "Cue stack is empty";
    },
    "cuestack.reset"() {
        const cs = getCueStackRef();
        if (!cs) return "CueStackEngine unavailable";
        cs.resetShow();
        return null;
    },
    "cuestack.fire"(a) {
        const cs = getCueStackRef();
        if (!cs) return "CueStackEngine unavailable";
        const ref = a.cueId ?? a.cue ?? a.index;
        const cue = cs.getCue?.(ref);
        if (!cue) return "Cue stack item not found";
        cs.fireCue(cue.id);
        return null;
    },
    "cuestack.standby"(a) {
        const cs = getCueStackRef();
        if (!cs) return "CueStackEngine unavailable";
        const ref = a.cueId ?? a.cue ?? a.index;
        return cs.standby?.(ref) ? null : "Cue stack item not found";
    },

    "audio.setMixOption"(a) {
        const eng = getAudioEngineRef();
        if (!eng) return "AudioMixerEngine unavailable";
        return eng.setChannelMixOption(a.channel ?? a.channelId ?? a.key, a.mixOption) ? null : "Invalid audio channel or mixOption";
    },
    "audio.setGain"(a) {
        const eng = getAudioEngineRef();
        if (!eng) return "AudioMixerEngine unavailable";
        const rawGain = a.gainDb ?? a.gain;
        const gainNum = Number(rawGain);
        if (rawGain === undefined || rawGain === null || rawGain === "" || !Number.isFinite(gainNum)) {
            return "Invalid audio gainDb";
        }
        return eng.setChannelGain(a.channel ?? a.channelId ?? a.key, gainNum) ? null : "Audio channel not found";
    },
    "audio.setBalance"(a) {
        const eng = getAudioEngineRef();
        if (!eng) return "AudioMixerEngine unavailable";
        return eng.setChannelBalance(a.channel ?? a.channelId ?? a.key, a.balance) ? null : "Audio channel not found";
    },
    "audio.setMasterGain"(a) {
        const eng = getAudioEngineRef();
        if (!eng) return "AudioMixerEngine unavailable";
        const rawGain = a.gainDb ?? a.gain;
        const gainNum = Number(rawGain);
        if (rawGain === undefined || rawGain === null || rawGain === "" || !Number.isFinite(gainNum)) {
            return "Invalid audio gainDb";
        }
        eng.setMasterGain(gainNum);
        return null;
    },
    "audio.setMasterFTB"(a) {
        const eng = getAudioEngineRef();
        if (!eng) return "AudioMixerEngine unavailable";
        eng.setMasterFollowFTB(a.enabled !== undefined ? !!a.enabled : !(eng.ensureState?.().master?.followFadeToBlack));
        return null;
    },
    "audio.resetPeaks"(a) {
        const eng = getAudioEngineRef();
        if (!eng) return "AudioMixerEngine unavailable";
        eng.resetPeaks(a.channel ?? a.channelId ?? null);
        return null;
    }
};

function normalizeOscSource(raw) {
    if (raw === undefined || raw === null) return "";
    const str = String(raw).trim();
    if (!str) return "";
    if (/^\d+$/.test(str)) {
        const num = parseInt(str, 10);
        if (typeof AtemXml !== "undefined" && typeof AtemXml.atemNumericToSourceId === "function") {
            return AtemXml.atemNumericToSourceId(num);
        }
        return num > 0 ? `input${num}` : "";
    }
    return str;
}

// Translate human 1-based OSC addresses (/atem/me/1/..., /atem/dsk/1/..., /atem/cuestack/fire 1)
// into 0-based internal indices used by SwitcherEngine & CueStackEngine (Aux remains 1-based).
function parseOscPath(address, args = []) {
    const clean = String(address || "").trim().replace(/\/+$/, "");
    if (!clean.startsWith("/")) return null;
    const parts = clean.slice(1).split("/");
    if (parts[0] === "atem") parts.shift();
    if (!parts.length) return null;

    const toBool = (v) => (v === undefined ? undefined : (v === true || v === 1 || v === "1" || v === "true"));
    const parseOneBasedIndex = (seg) => {
        if (!/^\d+$/.test(String(seg || ""))) return -1;
        const n = Number.parseInt(seg, 10);
        return n >= 1 ? n - 1 : -1;
    };

    // /atem/me/<1-based n>/...
    if (parts[0] === "me" && parts.length >= 3) {
        const me = parseOneBasedIndex(parts[1]);
        if (me < 0) return null;
        if (parts[2] === "cut") return { type: "me.cut", me };
        if (parts[2] === "auto") return { type: "me.auto", me };
        if (parts[2] === "ftb") return { type: "me.ftb", me };
        if (parts[2] === "program") return { type: "me.setProgram", me, source: normalizeOscSource(args[0]) };
        if (parts[2] === "preview") return { type: "me.setPreview", me, source: normalizeOscSource(args[0]) };
        if (parts[2] === "style") return { type: "me.setTransitionStyle", me, style: String(args[0] ?? "Mix") };
        if (parts[2] === "rate") return { type: "me.setTransitionRate", me, rate: Number(args[0]) || 25 };
        if (parts[2] === "usk" && parts.length >= 5) {
            const usk = parseOneBasedIndex(parts[3]);
            if (usk < 0) return null;
            if (parts[4] === "onair") return { type: "usk.setOnAir", me, usk, enabled: toBool(args[0]), direct: true };
            if (parts[4] === "source") return { type: "usk.setSource", me, usk, source: normalizeOscSource(args[0]) };
        }
        return null;
    }

    // /atem/dsk/<1-based n>/...
    if (parts[0] === "dsk" && parts.length >= 3) {
        const dsk = parseOneBasedIndex(parts[1]);
        if (dsk < 0) return null;
        if (parts[2] === "onair") return { type: "dsk.setOnAir", dsk, enabled: toBool(args[0]) };
        if (parts[2] === "auto") return { type: "dsk.auto", dsk };
        if (parts[2] === "tie") return { type: "dsk.setTie", dsk, tie: toBool(args[0]) };
        if (parts[2] === "source") return { type: "dsk.setSource", dsk, source: normalizeOscSource(args[0]) };
        return null;
    }

    // /atem/aux/<1-based n>/source
    if (parts[0] === "aux" && parts.length >= 3 && parts[2] === "source") {
        const aux = /^\d+$/.test(String(parts[1] || "")) ? parseInt(parts[1], 10) : 0;
        if (aux < 1) return null;
        return { type: "aux.setSource", aux, source: normalizeOscSource(args[0]) };
    }

    // /atem/ss/<1-based n>/...
    if (parts[0] === "ss" && parts.length >= 3) {
        const ss = parseOneBasedIndex(parts[1]);
        if (ss < 0) return null;
        if (parts[2] === "preset") return { type: "ss.applyPreset", ss, presetId: String(args[0] ?? ""), animate: toBool(args[1]) };
        if (parts[2] === "box" && parts.length >= 5) {
            const box = parseOneBasedIndex(parts[3]);
            if (box < 0) return null;
            if (parts[4] === "enabled") return { type: "ss.setBoxEnabled", ss, box, enabled: toBool(args[0]) };
            if (parts[4] === "source") return { type: "ss.setBoxSource", ss, box, source: normalizeOscSource(args[0]) };
        }
        return null;
    }

    // /atem/mp/<1-based n>/...
    if (parts[0] === "mp" && parts.length >= 3) {
        const mp = parseOneBasedIndex(parts[1]);
        if (mp < 0) return null;
        if (parts[2] === "slot") return { type: "mediaPlayer.setSlot", mp, mediaId: args[0] ?? null };
        if (parts[2] === "transport") return { type: "mediaPlayer.transport", mediaId: Number(args[0]), action: String(args[1] ?? "toggle") };
        return null;
    }

    // /atem/macro/<1-based n>/run
    if (parts[0] === "macro" && parts.length >= 3 && parts[2] === "run") {
        const index = parseOneBasedIndex(parts[1]);
        if (index < 0) return null;
        return { type: "macro.run", index };
    }

    // /atem/stream/<toggle|start|stop>
    if (parts[0] === "stream" && parts.length >= 2) {
        if (["toggle", "start", "stop"].includes(parts[1])) return { type: `stream.${parts[1]}` };
        return null;
    }

    // /atem/record/<toggle|start|stop|switchDisk>
    if (parts[0] === "record" && parts.length >= 2) {
        if (["toggle", "start", "stop", "switchDisk"].includes(parts[1])) return { type: `record.${parts[1]}` };
        return null;
    }

    // /atem/gfx/...
    if (parts[0] === "gfx" && parts.length >= 2) {
        if (parts[1] === "take") return { type: "gfx.take", cueId: args[0] };
        if (parts[1] === "stage") return { type: "gfx.stageRow", designInstanceId: args[0], fieldGroupId: args[1] ? String(args[1]) : "primary", row: Number(args[2]) || 0 };
        if (parts[1] === "toggle") return { type: "gfx.toggle", cueId: args[0] };
        if (parts[1] === "out") {
            if (!args.length) return { type: "gfx.outAll" };
            if (args.length === 1) {
                const raw = args[0] !== undefined ? String(args[0]) : "";
                return raw ? { type: "gfx.out", cueId: raw, outputId: raw } : { type: "gfx.outAll" };
            }
            return { type: "gfx.out", outputId: args[0] ? String(args[0]) : "program", channelId: args[1] ? String(args[1]) : "main" };
        }
        if (parts[1] === "outall") return { type: "gfx.outAll" };
        if (parts[1] === "next") {
            return { type: "gfx.next", channelId: args[0] ? String(args[0]) : "main", outputId: args[1] ? String(args[1]) : "program" };
        }
        if (parts[1] === "timer" && parts.length >= 3) {
            const sub = parts[2];
            if (sub === "start") return { type: "gfx.timerStart", cueId: args[0] };
            if (sub === "pause") return { type: "gfx.timerPause", cueId: args[0] };
            if (sub === "stop") return { type: "gfx.timerStop", cueId: args[0] };
            if (sub === "toggle") return { type: "gfx.timerToggle", cueId: args[0] };
            if (sub === "reset") return { type: "gfx.timerReset", cueId: args[0], duration: args[1] };
            if (sub === "adjust") return { type: "gfx.timerAdjust", cueId: args[0], deltaSec: Number(args[1]) || 0 };
            if (sub === "message") {
                const msg = args[1] !== undefined ? String(args[1]) : undefined;
                const vis = args[2] !== undefined ? toBool(args[2]) : (args[1] === undefined || String(args[1]).trim() !== "");
                return { type: "gfx.timerMessage", cueId: args[0], message: msg, visible: vis, replace: toBool(args[3]), flash: toBool(args[4]) };
            }
        }
        return null;
    }

    // /atem/cuestack/...
    if (parts[0] === "cuestack" && parts.length >= 2) {
        const sub = parts[1];
        if (sub === "go") return { type: "cuestack.go" };
        if (sub === "next") return { type: "cuestack.next" };
        if (sub === "prev") return { type: "cuestack.prev" };
        if (sub === "reset") return { type: "cuestack.reset" };
        if (sub === "fire" || sub === "standby") {
            const actType = sub === "fire" ? "cuestack.fire" : "cuestack.standby";
            const raw = args[0];
            if (raw === undefined || raw === null || raw === "") return null;
            const cs = getCueStackRef();
            const cues = cs?.ensureState?.()?.cues || [];
            const str = String(raw).trim();
            if (cues.some(c => c.id === str)) return { type: actType, cueId: str };
            if (/^\d+$/.test(str)) {
                const num = parseInt(str, 10);
                if (num >= 1) return { type: actType, index: num - 1 };
            }
            return { type: actType, cueId: str };
        }
        return null;
    }

    // /atem/audio/...
    if (parts[0] === "audio" && parts.length >= 2) {
        if (parts[1] === "resetPeaks") return { type: "audio.resetPeaks" };
        if (parts[1] === "master" && parts.length >= 3) {
            if (parts[2] === "gain") return { type: "audio.setMasterGain", gainDb: Number(args[0]) };
            if (parts[2] === "ftb") return { type: "audio.setMasterFTB", enabled: toBool(args[0]) };
        }
        if (parts[1] === "channel" && parts.length >= 4) {
            const ch = parts[2];
            if (parts[3] === "mix") return { type: "audio.setMixOption", channel: ch, mixOption: String(args[0] ?? "off") };
            if (parts[3] === "gain") return { type: "audio.setGain", channel: ch, gainDb: Number(args[0]) };
            if (parts[3] === "balance") return { type: "audio.setBalance", channel: ch, balance: Number(args[0]) };
        }
        return null;
    }

    return null;
}

function dispatch(action) {
    if (!action || typeof action !== "object" || !action.type) {
        return { ok: false, action: null, error: "Action object with type is required" };
    }
    const rawType = String(action.type);
    const canonical = ACTION_ALIASES[rawType] || rawType;
    const handler = HANDLERS[canonical];
    if (!handler) {
        return { ok: false, action: canonical, error: `Unknown action: ${rawType}` };
    }
    try {
        const err = handler(action);
        return err ? { ok: false, action: canonical, error: err } : { ok: true, action: canonical };
    } catch (e) {
        return { ok: false, action: canonical, error: e?.message || String(e) };
    }
}

function dispatchOsc(address, args = []) {
    const parsed = parseOscPath(address, args);
    if (!parsed) {
        return { ok: false, action: null, error: `Unrecognized OSC address: ${address}` };
    }
    return dispatch(parsed);
}

function listActions() {
    return Object.keys(HANDLERS).sort();
}

export const AtemActions = {
    dispatch,
    dispatchOsc,
    parseOscPath,
    listActions
};

if (typeof window !== "undefined") {
    window.AtemActions = AtemActions;
}

export default AtemActions;

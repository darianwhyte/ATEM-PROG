// =========================================================================
// REMOTE STATE + ACTION ADAPTER (js/bridge/remote-summary.js)
//
// Owns: the compact Studio summary sent to touch remotes, Companion, OSC, and
// other passive clients, plus translation of remote actions into AtemActions.
// It deliberately exposes a small stable shape instead of serializing all
// application state, media blobs, history, or editing-only metadata.
// Inputs: canonical global state, profile/source helpers, and validated remote
// messages. Outputs: UI-ready summaries and action dispatch results.
// Debug: remote display problems start in buildStudioSummary(); control
// problems continue through handleIncomingRemoteAction()/AtemActions dispatch.
// =========================================================================

import { AtemActions } from "../core/actions.js";

export function mapSourceList(list) {
    return (list || []).map(s => ({
        id: s.id,
        type: s.type,
        shortName: getSourceShortName(s.id),
        name: getSourceDisplayName(s.id)
    }));
}

export function buildStudioSummary() {
    const profile = getProfile() || {};
    const maxUsk = typeof getUpstreamKeyersPerME === "function"
        ? getUpstreamKeyersPerME(profile)
        : Math.max(0, Number(profile.keyers) || 0);
    const meList = state.workspaces
        .filter(w => w.type === "me" && isWorkspaceAvailable(w))
        .map(w => {
            const nt = w.data.nextTransition || { bkgd: true, usk: [] };
            const usks = (w.data.usk || []).slice(0, maxUsk).map((u, idx) => ({
                index: idx,
                enabled: !!u.enabled,
                source: u.source || "",
                shortName: getSourceShortName(u.source || ""),
                name: getSourceDisplayName(u.source || "")
            }));
            return {
                index: w.resourceId,
                name: w.name,
                program: w.data.source || "",
                preview: w.data.previewSource || "",
                ftb: !!w.data.ftb?.enabled,
                transitionStyle: w.data.transitionStyle || "Mix",
                transitionRate: Number(w.data.transitionRate) || 25,
                previewTransition: !!w.data.previewTransition,
                nextTransition: {
                    bkgd: nt.bkgd !== false,
                    usk: (nt.usk || []).slice(0, maxUsk).map(Boolean)
                },
                usks,
                sources: mapSourceList(getSourcesForDestination("me", w)),
                uskSources: mapSourceList(getSourcesForDestination("usk", w))
            };
        });
    const auxList = [];
    for (let a = 1; a <= (profile.assignableOutputs || 0); a++) {
        const out = getOutputData(a);
        auxList.push({
            id: a,
            label: out.label || `AUX ${a}`,
            source: out.source || "",
            shortName: getSourceShortName(out.source || ""),
            sourceName: getSourceDisplayName(out.source || "")
        });
    }
    const dskList = getAvailableDSKs().map(d => ({
        id: d.id,
        enabled: !!d.enabled,
        tie: !!d.tie,
        rate: Number(d.rate) || 25,
        source: d.source || "",
        fillShort: getSourceShortName(d.source || ""),
        fillName: getSourceDisplayName(d.source || "")
    }));
    const dskSources = mapSourceList(getSourcesForDestination("dsk"));

    const ssList = (profile.superSource || 0) > 0
        ? state.workspaces
            .filter(w => w.type === "superSource" && isWorkspaceAvailable(w))
            .map(w => ({
                index: w.resourceId,
                name: w.name || `SuperSource ${w.resourceId + 1}`,
                artSource: w.data.artSource || "",
                artShort: getSourceShortName(w.data.artSource || ""),
                artName: getSourceDisplayName(w.data.artSource || ""),
                artPlace: w.data.artPlace || "Background",
                boxes: (w.data.boxes || []).slice(0, 4).map((b, idx) => ({
                    index: idx,
                    enabled: !!b.enabled,
                    source: b.source || "",
                    shortName: getSourceShortName(b.source || ""),
                    name: getSourceDisplayName(b.source || "")
                })),
                boxSources: mapSourceList(getSourcesForDestination("superSourceBox", w)),
                artSources: mapSourceList(getSourcesForDestination("superSourceArt", w))
            }))
        : [];

    const ssPresets = ((profile.superSource || 0) > 0 && typeof ShowTemplates !== "undefined" && typeof ShowTemplates.getAllSSPresets === "function")
        ? ShowTemplates.getAllSSPresets().map(p => ({
            id: p.id,
            name: p.name,
            builtIn: !!p.builtIn,
            boxes: (p.boxes || []).slice(0, 4).map(b => ({
                enabled: !!b?.enabled,
                x: Number(b?.x || 0),
                y: Number(b?.y || 0),
                size: Number(b?.size || 0.4),
                cropEnabled: !!b?.cropEnabled,
                cropLeft: Number(b?.cropLeft || 0),
                cropRight: Number(b?.cropRight || 0),
                cropTop: Number(b?.cropTop || 0),
                cropBottom: Number(b?.cropBottom || 0)
            }))
        }))
        : [];

    const macros = (state.macros || []).map((m, i) => {
        if (!m) return null;
        const impact = typeof MacroEngine !== "undefined" && typeof MacroEngine.classifyMacroImpact === "function"
            ? MacroEngine.classifyMacroImpact(m)
            : { kind: "live", icon: "●", shortLabel: "LIVE", badgeClass: "red" };
        return {
            index: i,
            name: m.name || `Macro ${i + 1}`,
            hotkey: m.hotkey || "",
            stepCount: Array.isArray(m.ops) ? m.ops.length : 0,
            impact: {
                kind: impact.kind,
                icon: impact.icon,
                shortLabel: impact.shortLabel,
                badgeClass: impact.badgeClass
            }
        };
    }).filter(Boolean);

    const activeClips = (typeof CanvasRenderer !== "undefined" && typeof CanvasRenderer.getActiveMediaPlayerClips === "function")
        ? CanvasRenderer.getActiveMediaPlayerClips().map(c => ({
            mpNum: c.mpNum,
            mediaId: c.item.id,
            name: c.item.name || `Clip ${c.mpNum}`,
            playing: c.item.playing === true,
            isLive: !!c.isLive
        }))
        : [];

    const gfxState = state.gfx && typeof state.gfx === "object" ? state.gfx : null;
    const gfxEng = typeof globalThis !== "undefined" ? globalThis.GfxEngine : null;
    const gfx = gfxState ? {
        mode: gfxState.output?.mode || "webpage",
        outputs: (gfxState.outputs || []).map(o => ({
            id: o.id,
            name: o.name,
            renderer: o.renderer || gfxState.output?.mode || "webpage",
            bgMode: o.bgMode || "transparent",
            layers: (o.layers || []).map(layer => ({
                id: layer.id,
                channelId: layer.channelId,
                designInstanceId: layer.designInstanceId,
                visible: layer.visible !== false,
                order: Number(layer.order) || 0,
                renderer: layer.renderer || o.renderer || "webpage"
            }))
        })),
        channels: (gfxState.channels || []).map(ch => ({
            id: ch.id,
            name: ch.name,
            renderer: ch.renderer || gfxState.output?.mode || "webpage",
            composition: ch.composition || "",
            layout: ch.layout || "overlay",
            downstreamUse: ch.downstreamUse || "",
            transport: {
                onAirDesignInstanceId: ch.onAirCueId,
                previewDesignInstanceId: ch.previewCueId,
                state: ch.state || "off",
                revision: Number(ch.revision) || 0
            }
        })),
        cues: (gfxState.cues || []).map(c => {
            const outId = c.outputId || "program";
            const chId = c.channelId || "main";
            const outObj = (gfxState.outputs || []).find(o => o.id === outId);
            const slot = gfxState.liveSlots?.[`${outId}:${chId}`] || (outId === "program" ? gfxState.channels?.find(ch => ch.id === chId) : null);
            const resolved = gfxEng?.resolveCueFields?.(c) || c.fields || {};
            const summary = resolved.title || resolved.author || resolved.heading || resolved.label || resolved.teamA || resolved.text || c.templateId || "";
            const itemCount = Array.isArray(c.items) ? c.items.length : 0;
            const rawTimer = gfxState.timers?.[c.id] || null;
            const capabilities = gfxEng?.getCueCapabilities?.(c) || { dynamic: false, browserOnly: false, prerenderedMp: true, reasons: [] };
            return {
                id: c.id,
                designInstanceId: c.designInstanceId || c.id,
                name: c.name,
                outputId: outId,
                outputName: outObj?.name || outId,
                channelId: chId,
                onAir: !!(slot?.state === "on" && slot?.onAirCueId === c.id),
                summary: String(summary || ""),
                itemCount,
                composed: gfxEng?.isCueComposed?.(c) !== false,
                canTake: (c.fieldGroups || []).every(group =>
                    !group.rows?.length || gfxEng?.getGroupRowStatus?.(c, group.id, group.stagedRowIndex ?? group.appliedRowIndex ?? 0)?.valid !== false
                ),
                activeItemIndex: Number(c.activeItemIndex) || 0,
                hasTimer: !!rawTimer,
                capabilities,
                runtimeFields: (gfxEng?.getTemplate?.(c.templateId)?.fields || []).map(field => ({
                    key: field.key,
                    label: field.label,
                    type: field.type || "text",
                    runtime: c.fieldRuntime?.[field.key] ?? (field.runtime !== false),
                    showInOperate: field.showInOperate !== false
                })),
                controls: {
                    take: gfxEng?.buildControlPayload?.("take", c) || { type: "gfx.take", designInstanceId: c.designInstanceId || c.id },
                    out: { type: "gfx.channelTransport", operation: "out", outputId: outId, channelId: chId },
                    reset: { type: "gfx.channelTransport", operation: "reset", outputId: outId, channelId: chId, designInstanceId: c.designInstanceId || c.id }
                },
                fieldGroups: (c.fieldGroups || []).map(group => ({
                    id: group.id,
                    name: group.name,
                    fieldKeys: (group.fields || []).filter(f => f.runtime !== false).map(f => f.key),
                    stagedRow: Number(group.stagedRowIndex) || 0,
                    appliedRow: Number(group.appliedRowIndex) || 0,
                    rows: (group.rows || []).map((row, rowIndex) => ({
                        row: rowIndex,
                        values: { ...row },
                        valid: gfxEng?.getGroupRowStatus?.(c, group.id, rowIndex)?.valid !== false,
                        control: gfxEng?.buildControlPayload?.("stageRow", c, { fieldGroupId: group.id, row: rowIndex }) || {
                            type: "gfx.stageRow",
                            designInstanceId: c.designInstanceId || c.id,
                            fieldGroupId: group.id,
                            row: rowIndex
                        }
                    }))
                })),
                timer: rawTimer ? {
                    mode: rawTimer.mode || "countdown",
                    display: resolved._timerDisplay || "05:00",
                    running: !!rawTimer.running,
                    message: rawTimer.message || "",
                    liveMessage: rawTimer.liveMessage || "",
                    messageVisible: !!rawTimer.messageVisible,
                    messageReplace: !!rawTimer.messageReplace,
                    messageFlash: !!rawTimer.messageFlash
                } : null
            };
        }),
        designInstances: (gfxState.cues || []).map(c => c.designInstanceId || c.id)
    } : null;

    const csState = state.cueStack && typeof state.cueStack === "object" ? state.cueStack : null;
    const cueStack = csState ? (() => {
        const cues = Array.isArray(csState.cues) ? csState.cues : [];
        const activeIdx = Number.isInteger(csState.activeIndex) ? csState.activeIndex : -1;
        const standbyIdx = Number.isInteger(csState.standbyIndex) ? csState.standbyIndex : 0;
        const activeCue = activeIdx >= 0 ? cues[activeIdx] || null : null;
        const standbyCue = standbyIdx >= 0 ? cues[standbyIdx] || null : null;
        return {
            activeIndex: activeIdx,
            standbyIndex: standbyIdx,
            autoAdvance: csState.autoAdvance !== false,
            count: cues.length,
            activeCue: activeCue ? { id: activeCue.id, number: activeCue.number, title: activeCue.title } : null,
            standbyCue: standbyCue ? { id: standbyCue.id, number: standbyCue.number, title: standbyCue.title } : null,
            cues: cues.map((c, idx) => ({
                index: idx,
                id: c.id,
                number: c.number || String(idx + 1),
                title: c.title || `Cue ${idx + 1}`,
                notes: c.notes || "",
                color: c.color || "#0ea5e9",
                durationSec: Number(c.durationSec) || 0,
                actionCount: Array.isArray(c.actions) ? c.actions.length : 0
            }))
        };
    })() : null;

    const audEng = typeof globalThis !== "undefined" ? globalThis.AudioMixerEngine : null;
    const audState = state.audio && typeof state.audio === "object" ? state.audio : null;
    const audio = audState ? {
        system: audState.system || "fairlight",
        master: {
            gainDb: Number(audState.master?.gainDb) || 0,
            followFadeToBlack: !!audState.master?.followFadeToBlack
        },
        channels: (audEng?.getSortedChannels ? audEng.getSortedChannels() : Object.values(audState.channels || {})).map(ch => ({
            key: String(ch.key || ch.id),
            id: Number(ch.id) || 0,
            label: ch.displayLabel || ch.label || `CH ${ch.id}`,
            gainDb: Number(ch.gainDb) || 0,
            balance: Number(ch.balance) || 0,
            mixOption: ch.mixOption || "off"
        }))
    } : null;

    const outputSources = mapSourceList(getSourcesForDestination("output"));
    return {
        projectName: state.projectName || "Untitled Show",
        deviceProfile: state.deviceProfile,
        supportsBusMapping: typeof supportsBusMapping === "function" ? supportsBusMapping(profile) : false,
        mixEffects: meList,
        auxOutputs: auxList,
        outputSources,
        dsks: dskList,
        dskSources,
        superSources: ssList,
        ssPresets,
        macros,
        activeClips,
        gfx,
        cueStack,
        audio,
        streaming: state.streaming ? {
            status: state.streaming.status || "idle",
            serviceName: state.streaming.serviceName || "",
            duration: state.streaming.duration || { hours: 0, minutes: 0, seconds: 0 }
        } : null,
        recording: state.recording ? {
            status: state.recording.status || "idle",
            filename: state.recording.filename || "",
            recordAllInputs: !!state.recording.recordAllInputs,
            duration: state.recording.duration || { hours: 0, minutes: 0, seconds: 0 }
        } : null,
        customBusPages: Array.isArray(state.customBusPages) ? state.customBusPages : []
    };
}

export function handleIncomingRemoteAction(a, { schedulePublishStudioState, emit } = {}) {
    if (!a || typeof SwitcherEngine === "undefined") {
        return { ok: false, action: null, error: "Invalid action or SwitcherEngine unavailable" };
    }
    const res = AtemActions.dispatch(a);
    if (res.ok && res.action === "mediaPlayer.transport" && typeof schedulePublishStudioState === "function") {
        schedulePublishStudioState();
    }
    if (!res.ok && typeof emit === "function" && res.error) {
        emit({ error: res.error });
    }
    return res;
}

export function handleIncomingOscAction(msg, { schedulePublishStudioState, emit } = {}) {
    if (typeof SwitcherEngine === "undefined") {
        return { ok: false, action: null, error: "SwitcherEngine unavailable" };
    }
    const address = typeof msg === "string" ? msg : msg?.address;
    const args = Array.isArray(msg?.args) ? msg.args : [];
    const res = AtemActions.dispatchOsc(address, args);
    if (res.ok && res.action === "mediaPlayer.transport" && typeof schedulePublishStudioState === "function") {
        schedulePublishStudioState();
    }
    if (!res.ok && typeof emit === "function" && res.error) {
        emit({ error: res.error });
    }
    return res;
}

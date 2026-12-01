// =========================================================================
// COMPACT UNDO/REDO HISTORY ENGINE (js/history.js)
// Owner: editing history. Captures lightweight show snapshots, coalesces drag gestures, and restores Switcher/GFX/Cue Stack/Audio configuration.
// Exports/entry points: global `HistoryManager` (`init`, `checkpoint`, `scheduleCommit`, `undo`, `redo`, and compact capture/apply helpers).
// Load: classic script after `state.js`/`engine.js`; subscribers expect stable reason strings and serializable state.
// State/resources: reads canonical state but strips binary media/thumbnails and volatile meter data; keeps a 50-step in-memory stack.
// Flow: engine/domain notifications create checkpoints; undo/redo applies a compact blob and requests a full UI/bridge refresh.
// Troubleshoot: inspect the notify reason/filter and coalescing window first, then the compact serializer for omitted or retained fields.
// =========================================================================

const HistoryManager = (() => {
    const MAX_STACK = 50;
    const COALESCE_MS = 400;

    // Reasons that represent transient animation frames or internal restores (never recorded)
    const IGNORED_REASONS = new Set([
        "transitionAutoFrame",
        "transitionAutoStart",
        "transitionPosition",
        "dskAutoFrame",
        "dskAutoStart",
        "ftbStart",
        "superSourceAnimFrame",
        "streamTick",
        "recordTick",
        "streamStart",
        "streamStop",
        "recordStart",
        "recordStop",
        "historyRestore",
        "storageRestore",
        "workspace",
        "previewMode",
        "activeDSK",
        "gfxTick",
        "gfxTimerDraft",
        "cueStackSelect",
        "audioLevels"
    ]);

    // Continuous drag/slider reasons that coalesce into a single undo step per gesture
    const CONTINUOUS_REASONS = new Set([
        "layerPos",
        "layerSize",
        "layerCrop",
        "layerMask",
        "lumaClip",
        "lumaGain",
        "linearClip",
        "linearGain",
        "chromaColor",
        "chromaCorrection",
        "chromaSpill",
        "patternSize",
        "patternSoftness",
        "patternX",
        "patternY",
        "borderWidth",
        "borderColor",
        "superSourceArt",
        "dskClip",
        "dskGain",
        "dskMask",
        "generatorColor",
        "gfxTransform",
        "audioGain",
        "audioBalance"
    ]);

    let _undoStack = [];
    let _redoStack = [];
    let _isRestoring = false;
    let _debounceTimer = null;
    const _changeListeners = new Set();

    // =========================================================================
    // COMPACT STATE SERIALIZER (Strips derived sources, blobs & thumbnails)
    // =========================================================================
    function captureCompactState() {
        const inputsMeta = {};
        Object.entries(state.inputs || {}).forEach(([id, inp]) => {
            if (!inp) return;
            if (inp.label || inp.shortName || inp.notes) {
                inputsMeta[id] = {
                    label: inp.label || "",
                    shortName: inp.shortName || "",
                    notes: inp.notes || ""
                };
            }
        });

        const outputsMeta = {};
        Object.entries(state.outputs || {}).forEach(([id, out]) => {
            if (!out) return;
            outputsMeta[id] = {
                label: out.label || `Output ${id}`,
                shortName: out.shortName || "",
                source: out.source || "",
                notes: out.notes || ""
            };
        });

        const sparseMacros = {};
        if (Array.isArray(state.macros)) {
            state.macros.forEach((m, idx) => {
                if (m && Array.isArray(m.ops)) {
                    sparseMacros[idx] = m;
                }
            });
        }

        // Only serialize workspaces that hold editable switcher config
        const workspaces = state.workspaces
            .filter(w => w.type === "me" || w.type === "superSource")
            .map(w => ({ id: w.id, type: w.type, resourceId: w.resourceId, data: w.data }));

        const dsks = (state.dsks || []).map(d => ({
            ...d,
            transitionProgress: 0
        }));

        const snapshotObj = {
            v: 2,
            projectName: state.projectName || "Untitled Show",
            deviceProfile: state.deviceProfile,
            canvas: { ...state.canvas },
            workspaces,
            dsks,
            activeDSKId: state.activeDSKId || 0,
            resources: state.resources,
            generators: { ...state.generators },
            colors: state.colors,
            multiViews: state.multiViews || [getMultiView(0)],
            mediaPlayers: state.mediaPlayers,
            inputs: inputsMeta,
            outputs: outputsMeta,
            macros: sparseMacros,
            busFollowRules: Array.isArray(state.busFollowRules) ? state.busFollowRules : [],
            customSSPresets: Array.isArray(state.customSSPresets) ? state.customSSPresets : [],
            customBusPages: Array.isArray(state.customBusPages) ? state.customBusPages : [],
            gfx: state.gfx || null,
            cueStack: state.cueStack || null,
            audio: state.audio ? {
                system: state.audio.system || "fairlight",
                _profileName: state.audio._profileName || state.deviceProfile,
                master: {
                    gainDb: Number(state.audio.master?.gainDb) || 0,
                    followFadeToBlack: !!state.audio.master?.followFadeToBlack
                },
                channels: Object.fromEntries(
                    Object.entries(state.audio.channels || {}).map(([k, ch]) => [k, {
                        id: Number(ch.id) || 1,
                        key: String(ch.key || k),
                        sourceId: String(ch.sourceId || "-65280"),
                        label: String(ch.label || `Ch ${k}`),
                        gainDb: Number(ch.gainDb) || 0,
                        balance: Number(ch.balance) || 0,
                        mixOption: ch.mixOption || "off"
                    }])
                )
            } : null,
            streaming: state.streaming ? {
                serviceName: state.streaming.serviceName || "YouTube",
                url: state.streaming.url || "",
                key: state.streaming.key || "",
                quality: state.streaming.quality || "Streaming High",
                bitrates: Array.isArray(state.streaming.bitrates) ? [...state.streaming.bitrates] : [6000000, 9000000],
                audioBitrates: state.streaming.audioBitrates ? { ...state.streaming.audioBitrates } : { lowBitrate: 128000, highBitrate: 128000 }
            } : null,
            recording: state.recording ? {
                filename: state.recording.filename || "ATEM_Show",
                recordAllInputs: !!state.recording.recordAllInputs,
                recordInAllCameras: !!state.recording.recordInAllCameras,
                workingSet1DiskId: Number(state.recording.workingSet1DiskId) || 0,
                workingSet2DiskId: Number(state.recording.workingSet2DiskId) || 0
            } : null,
            studioMode: !!state.studioMode,
            editLiveProgram: !!state.editLiveProgram
        };

        return JSON.stringify(snapshotObj);
    }

    function applyCompactState(snapshotStr) {
        if (!snapshotStr) return false;
        const snap = JSON.parse(snapshotStr);
        const profileChanged = snap.deviceProfile && snap.deviceProfile !== state.deviceProfile;

        if (typeof snap.projectName === "string" && snap.projectName.trim()) {
            state.projectName = snap.projectName.trim();
        }
        if (snap.deviceProfile && profiles[snap.deviceProfile]) {
            state.deviceProfile = snap.deviceProfile;
        }
        if (snap.canvas) {
            state.canvas.width = snap.canvas.width || 1920;
            state.canvas.height = snap.canvas.height || 1080;
            state.canvas.frameRate = snap.canvas.frameRate || 60;
        }

        // Restore M/E and SuperSource workspaces in-place
        if (Array.isArray(snap.workspaces)) {
            snap.workspaces.forEach(savedWs => {
                const target = state.workspaces.find(w => w.id === savedWs.id);
                if (target && savedWs.data) {
                    if (target.type === "me") {
                        const defaults = typeof createMEData === "function" ? createMEData() : {};
                        target.data = {
                            ...defaults,
                            ...savedWs.data,
                            transitionParams: { ...(defaults.transitionParams || {}), ...(savedWs.data.transitionParams || {}) },
                            ftb: { ...(defaults.ftb || { enabled: false, rate: 25, progress: 0 }), ...(savedWs.data.ftb || {}), progress: savedWs.data.ftb?.enabled ? 1 : 0 },
                            transitionProgress: 0,
                            previewTransition: false
                        };
                    } else {
                        target.data = savedWs.data;
                    }
                }
            });
        }

        if (Array.isArray(snap.dsks)) {
            state.dsks = snap.dsks.map((d, i) => ({ ...createDSK(i), ...d, transitionProgress: 0 }));
        }
        state.activeDSKId = snap.activeDSKId || 0;

        if (snap.resources) {
            state.resources = snap.resources;
        }
        if (snap.generators) {
            state.generators = { ...snap.generators };
        }
        if (Array.isArray(snap.colors)) {
            state.colors = snap.colors;
        }
        if (Array.isArray(snap.multiViews)) {
            state.multiViews = [0, 1, 2, 3].map(i => ({
                ...createMultiViewData(i),
                ...(snap.multiViews[i] || {}),
                index: i
            }));
        } else if (snap.multiView) {
            state.multiViews = [
                { ...createMultiViewData(0), ...snap.multiView, index: 0 },
                createMultiViewData(1),
                createMultiViewData(2),
                createMultiViewData(3)
            ];
        }
        if (Array.isArray(snap.mediaPlayers)) {
            state.mediaPlayers = snap.mediaPlayers;
        }

        // Restore input labels/notes while preserving live thumbnail & thumbnailImage references
        const restoredInputs = {};
        const allInputIds = new Set([...Object.keys(state.inputs || {}), ...Object.keys(snap.inputs || {})]);
        allInputIds.forEach(id => {
            const existing = state.inputs[id];
            const saved = snap.inputs?.[id];
            if (saved || existing?.thumbnail) {
                restoredInputs[id] = {
                    label: saved?.label || "",
                    shortName: saved?.shortName || "",
                    notes: saved?.notes || "",
                    thumbnail: existing?.thumbnail || null,
                    thumbnailImage: existing?.thumbnailImage || null
                };
            }
        });
        state.inputs = restoredInputs;

        // Restore outputs while preserving live thumbnail references
        const restoredOutputs = {};
        const allOutputIds = new Set([...Object.keys(state.outputs || {}), ...Object.keys(snap.outputs || {})]);
        allOutputIds.forEach(id => {
            const existing = state.outputs[id];
            const saved = snap.outputs?.[id];
            if (saved || existing?.thumbnail) {
                restoredOutputs[id] = {
                    label: saved?.label || `Output ${id}`,
                    shortName: saved?.shortName || "",
                    source: saved?.source || "",
                    notes: saved?.notes || "",
                    thumbnail: existing?.thumbnail || null,
                    thumbnailImage: existing?.thumbnailImage || null
                };
            }
        });
        state.outputs = restoredOutputs;

        // Restore sparse macros into fixed 100-slot array
        const maxSlots = typeof MacroEngine !== "undefined" ? MacroEngine.MAX_MACRO_SLOTS : 100;
        state.macros = new Array(maxSlots).fill(null);
        if (snap.macros && typeof snap.macros === "object") {
            Object.entries(snap.macros).forEach(([idxStr, macro]) => {
                const idx = parseInt(idxStr, 10);
                if (idx >= 0 && idx < maxSlots && macro) {
                    state.macros[idx] = macro;
                }
            });
        }

        state.busFollowRules = Array.isArray(snap.busFollowRules) ? snap.busFollowRules : [];
        state.customSSPresets = Array.isArray(snap.customSSPresets) ? snap.customSSPresets : [];
        state.customBusPages = Array.isArray(snap.customBusPages) ? snap.customBusPages : [];
        if (typeof createDefaultGfxState === "function") {
            const defGfx = createDefaultGfxState();
            const g = snap.gfx;
            if (g && typeof g === "object") {
                state.gfx = {
                    ...defGfx,
                    ...g,
                    theme: { ...defGfx.theme, ...(g.theme || {}) },
                    output: {
                        ...defGfx.output,
                        ...(g.output || {}),
                        mode: g.output?.mode || (g.output?.activePath === "mediaPool" ? "atemMp" : "webpage")
                    },
                    outputs: Array.isArray(g.outputs) && g.outputs.length ? g.outputs : defGfx.outputs,
                    channels: Array.isArray(g.channels) && g.channels.length ? g.channels : defGfx.channels,
                    liveSlots: g.liveSlots && typeof g.liveSlots === "object" ? g.liveSlots : {},
                    cues: Array.isArray(g.cues) ? g.cues : defGfx.cues,
                    customTemplates: Array.isArray(g.customTemplates) ? g.customTemplates : [],
                    timers: g.timers && typeof g.timers === "object" ? g.timers : {},
                    dataFeed: { ...defGfx.dataFeed, ...(g.dataFeed || {}) }
                };
            } else {
                state.gfx = defGfx;
            }
        }
        if (typeof createDefaultCueStackState === "function") {
            const defCs = createDefaultCueStackState();
            const cs = snap.cueStack;
            if (cs && typeof cs === "object") {
                const cues = Array.isArray(cs.cues) ? cs.cues : defCs.cues;
                const maxIdx = cues.length - 1;
                const aIdx = Number.isInteger(Number(cs.activeIndex)) ? Number(cs.activeIndex) : -1;
                const sIdx = Number.isInteger(Number(cs.standbyIndex)) ? Number(cs.standbyIndex) : 0;
                state.cueStack = {
                    activeIndex: aIdx >= -1 && aIdx <= maxIdx ? aIdx : -1,
                    standbyIndex: cues.length ? Math.max(0, Math.min(maxIdx, sIdx)) : 0,
                    autoAdvance: cs.autoAdvance !== false,
                    cues
                };
            } else {
                state.cueStack = defCs;
            }
        }
        if (typeof createDefaultAudioState === "function") {
            const defAud = createDefaultAudioState();
            const a = snap.audio;
            if (a && typeof a === "object") {
                const channels = {};
                Object.entries(a.channels || {}).forEach(([k, ch]) => {
                    if (!ch) return;
                    const cur = state.audio?.channels?.[k] || {};
                    channels[k] = {
                        id: Number(ch.id) || 1,
                        key: String(ch.key || k),
                        sourceId: String(ch.sourceId || "-65280"),
                        label: String(ch.label || `Ch ${k}`),
                        gainDb: Number(ch.gainDb) || 0,
                        balance: Number(ch.balance) || 0,
                        mixOption: ["off", "on", "afv"].includes(ch.mixOption) ? ch.mixOption : "off",
                        leftDb: cur.leftDb ?? -100,
                        rightDb: cur.rightDb ?? -100,
                        leftPeakDb: cur.leftPeakDb ?? -100,
                        rightPeakDb: cur.rightPeakDb ?? -100
                    };
                });
                state.audio = {
                    ...defAud,
                    system: a.system === "classic" ? "classic" : "fairlight",
                    master: {
                        ...defAud.master,
                        gainDb: Number(a.master?.gainDb) || 0,
                        followFadeToBlack: !!a.master?.followFadeToBlack
                    },
                    channels,
                    metersActive: !!state.audio?.metersActive,
                    _hardwareSynced: !!state.audio?._hardwareSynced,
                    _profileName: a._profileName || state.deviceProfile
                };
            } else {
                state.audio = defAud;
            }
        }
        if (snap.streaming) {
            const curS = state.streaming || (typeof createDefaultStreamingState === "function" ? createDefaultStreamingState() : {});
            state.streaming = { ...curS, ...snap.streaming };
        }
        if (snap.recording) {
            const curR = state.recording || (typeof createDefaultRecordingState === "function" ? createDefaultRecordingState() : {});
            state.recording = { ...curR, ...snap.recording };
        }
        state.studioMode = !!snap.studioMode;
        state.editLiveProgram = !!snap.editLiveProgram;

        return profileChanged;
    }

    // =========================================================================
    // STACK MANAGEMENT
    // =========================================================================
    function emitHistoryChange() {
        const info = {
            canUndo: canUndo(),
            canRedo: canRedo(),
            undoDepth: Math.max(0, _undoStack.length - 1),
            redoDepth: _redoStack.length
        };
        _changeListeners.forEach(fn => {
            try { fn(info); } catch (err) { console.error(err); }
        });
    }

    function commitSnapshot() {
        if (_isRestoring) return false;
        if (_debounceTimer !== null) {
            clearTimeout(_debounceTimer);
            _debounceTimer = null;
        }

        const serialized = captureCompactState();
        if (_undoStack.length > 0 && _undoStack[_undoStack.length - 1] === serialized) {
            return false; // No-op deduplication
        }

        _undoStack.push(serialized);
        if (_undoStack.length > MAX_STACK + 1) {
            _undoStack.shift();
        }
        _redoStack = [];
        emitHistoryChange();
        return true;
    }

    function scheduleCommit() {
        if (_isRestoring) return;
        if (_debounceTimer !== null) clearTimeout(_debounceTimer);
        _debounceTimer = setTimeout(() => {
            _debounceTimer = null;
            commitSnapshot();
        }, COALESCE_MS);
    }

    function reset(seedCurrent = true) {
        if (_debounceTimer !== null) {
            clearTimeout(_debounceTimer);
            _debounceTimer = null;
        }
        _undoStack = seedCurrent ? [captureCompactState()] : [];
        _redoStack = [];
        emitHistoryChange();
    }

    function canUndo() {
        return _undoStack.length > 1;
    }

    function canRedo() {
        return _redoStack.length > 0;
    }

    function syncDomAfterRestore(profileChanged) {
        if (profileChanged) {
            const preservedDves = state.resources?.dves ? JSON.parse(JSON.stringify(state.resources.dves)) : null;
            buildSources();
            initialiseResources();
            if (preservedDves && state.resources) {
                state.resources.dves = preservedDves;
            }
        }

        if (typeof AppUI !== "undefined" && typeof AppUI.refresh === "function") {
            AppUI.refresh("historyRestore");
        } else {
            if (typeof elements !== "undefined") {
                if (elements.selectDeviceProfile) elements.selectDeviceProfile.value = state.deviceProfile;
                if (elements.selectResolution) {
                    const resStr = `${state.canvas.width}x${state.canvas.height}`;
                    if ([...elements.selectResolution.options].some(o => o.value === resStr)) {
                        elements.selectResolution.value = resStr;
                    }
                }
                if (elements.selectFrameRate) elements.selectFrameRate.value = String(state.canvas.frameRate);
                if (elements.chkStudioMode) elements.chkStudioMode.checked = !!state.studioMode;
                if (elements.chkEditLiveProgram) elements.chkEditLiveProgram.checked = !!state.editLiveProgram;
            }

            if (profileChanged) {
                if (typeof buildSources === "function") buildSources();
                if (typeof initialiseResources === "function") initialiseResources();
            } else if (typeof SidebarUI !== "undefined") {
                SidebarUI.updateDSKUI();
                SidebarUI.renderMediaPlayersSidebar();
            }
            if (typeof AppUI !== "undefined" && typeof AppUI.refresh === "function") {
                AppUI.refresh(profileChanged ? "profile" : "history");
            }
        }

        if (typeof StateStorage !== "undefined") {
            StateStorage.scheduleSave();
        }
        if (typeof GfxEngine !== "undefined" && typeof GfxEngine.broadcastCurrentState === "function") {
            GfxEngine.broadcastCurrentState();
        }
    }

    function undo() {
        // Flush any in-flight debounced drag/slider edit before stepping back
        if (_debounceTimer !== null) {
            commitSnapshot();
        }
        if (!canUndo()) return false;

        _isRestoring = true;
        try {
            const current = _undoStack.pop();
            _redoStack.push(current);
            const previous = _undoStack[_undoStack.length - 1];
            const profileChanged = applyCompactState(previous);
            syncDomAfterRestore(profileChanged);
        } finally {
            _isRestoring = false;
        }
        emitHistoryChange();
        return true;
    }

    function redo() {
        if (!canRedo()) return false;

        _isRestoring = true;
        try {
            const next = _redoStack.pop();
            _undoStack.push(next);
            const profileChanged = applyCompactState(next);
            syncDomAfterRestore(profileChanged);
        } finally {
            _isRestoring = false;
        }
        emitHistoryChange();
        return true;
    }

    function isEditableTarget(target) {
        if (!target) return false;
        const tag = target.tagName;
        return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    }

    function init() {
        reset(true);

        if (typeof SwitcherEngine !== "undefined") {
            SwitcherEngine.subscribe(({ reason }) => {
                if (_isRestoring || IGNORED_REASONS.has(reason)) return;
                if (CONTINUOUS_REASONS.has(reason)) {
                    scheduleCommit();
                } else {
                    commitSnapshot();
                }
            });
        }

        window.addEventListener("keydown", (e) => {
            if (isEditableTarget(e.target)) return;
            const mod = e.ctrlKey || e.metaKey;
            if (!mod) return;

            const key = e.key.toLowerCase();
            if (key === "z" && !e.shiftKey) {
                if (canUndo()) {
                    e.preventDefault();
                    undo();
                }
            } else if (key === "y" || (key === "z" && e.shiftKey)) {
                if (canRedo()) {
                    e.preventDefault();
                    redo();
                }
            }
        });
    }

    function onHistoryChange(listener) {
        if (typeof listener !== "function") return () => {};
        _changeListeners.add(listener);
        return () => _changeListeners.delete(listener);
    }

    return {
        init,
        reset,
        checkpoint: commitSnapshot,
        scheduleCommit,
        commitPending: () => { if (_debounceTimer !== null) commitSnapshot(); },
        captureCompactState,
        applyCompactState,
        undo,
        redo,
        canUndo,
        canRedo,
        onHistoryChange,
        get isRestoring() { return _isRestoring; }
    };
})();

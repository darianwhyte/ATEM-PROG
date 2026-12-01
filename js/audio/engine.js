// =========================================================================
// FAIRLIGHT AND CLASSIC AUDIO MIXER ENGINE (js/audio/engine.js)
// Owner: audio domain. Normalizes Fairlight/Classic mixer state, parameter edits, hardware snapshots, meter curves/peaks, and transport/OSC commands.
// Exports/entry points: `AudioMixerEngine` (ESM/global) plus `formatDb`/`dbToMeterPct`; includes subscriptions and hardware snapshot/level application.
// Load: ESM after profiles/state/history/bridge globals; classic and Fairlight use different gain/balance/mix numeric conventions.
// State/resources: initializes/mutates `state.audio.channels/master/meters`; stores listeners and peak levels, and triggers persistence/bridge/UI notifications.
// Flow: UI/action edits call engine setters -> notify/pacer sends hardware commands; 15 Hz inbound level frames update meters without full DOM/state serialization.
// Troubleshoot: verify audio system and source ID/channel key first, then dB/mix convention conversion, guard behavior, and meter reason/element mapping.
// =========================================================================

const _listeners = new Set();

function clampDb(db, min = -100, max = 6) {
    const n = Number(db);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
}

export function formatDb(db) {
    const n = Number(db);
    if (!Number.isFinite(n) || n <= -60) return "-∞ dB";
    return `${n > 0 ? "+" : ""}${n.toFixed(1)} dB`;
}

export function dbToMeterPct(db) {
    const n = Number(db);
    if (!Number.isFinite(n) || n <= -60) return 0;
    if (n >= 0) return 100;
    // Broadcast meter curve: give extra resolution near -20..0 dB
    const norm = (n + 60) / 60;
    return Math.round(Math.pow(norm, 1.35) * 100);
}

function getDefaultChannelLabel(id) {
    const num = Number(id);
    if (num >= 1 && num <= 999) {
        if (typeof getSourceShortName === "function") {
            const sn = getSourceShortName(`input${num}`);
            const dn = typeof getSourceDisplayName === "function" ? getSourceDisplayName(`input${num}`) : "";
            return dn && dn !== sn ? `${sn} · ${dn}` : (sn || `CAM ${num}`);
        }
        return `CAM ${num}`;
    }
    if (num === 1301 || num === 1302) return `MIC ${num - 1300}`;
    if (num === 1001) return "XLR";
    if (num === 1101) return "AES/EBU";
    if (num === 1201) return "RCA";
    if (num >= 2001 && num <= 2009) return `MP ${num - 2000}`;
    return `CH ${id}`;
}

function buildDefaultChannelsForProfile() {
    const profile = typeof getProfile === "function" ? (getProfile() || {}) : {};
    const count = Math.min(12, Math.max(1, Number(profile.inputs) || 4));
    const channels = {};
    for (let i = 1; i <= count; i++) {
        const k = String(i);
        channels[k] = {
            id: i,
            key: k,
            sourceId: "-65280",
            label: getDefaultChannelLabel(i),
            gainDb: 0,
            balance: 0,
            mixOption: "afv",
            leftDb: -100,
            rightDb: -100,
            leftPeakDb: -100,
            rightPeakDb: -100
        };
    }
    if (count <= 8) {
        [1301, 1302].forEach(micId => {
            const k = String(micId);
            channels[k] = {
                id: micId,
                key: k,
                sourceId: "-65280",
                label: getDefaultChannelLabel(micId),
                gainDb: 0,
                balance: 0,
                mixOption: "off",
                leftDb: -100,
                rightDb: -100,
                leftPeakDb: -100,
                rightPeakDb: -100
            };
        });
    }
    const mpCount = Math.min(4, Math.max(1, Number(profile.mediaPlayers) || 1));
    for (let m = 1; m <= mpCount; m++) {
        const mpId = 2000 + m;
        const k = String(mpId);
        channels[k] = {
            id: mpId,
            key: k,
            sourceId: "-65280",
            label: getDefaultChannelLabel(mpId),
            gainDb: 0,
            balance: 0,
            mixOption: "off",
            leftDb: -100,
            rightDb: -100,
            leftPeakDb: -100,
            rightPeakDb: -100
        };
    }
    return channels;
}

// Populate offline mixer strips matched to the active ATEM hardware profile until real
// hardware Fairlight/Classic channels sync via applyHardwareAudioSnapshot().
function ensureState() {
    if (!state.audio || typeof state.audio !== "object") {
        state.audio = typeof createDefaultAudioState === "function"
            ? createDefaultAudioState()
            : { system: "fairlight", master: { gainDb: 0, followFadeToBlack: false, leftDb: -100, rightDb: -100, leftPeakDb: -100, rightPeakDb: -100 }, channels: {}, metersActive: false, _hardwareSynced: false };
    }
    if (!state.audio.master) {
        state.audio.master = { gainDb: 0, followFadeToBlack: false, leftDb: -100, rightDb: -100, leftPeakDb: -100, rightPeakDb: -100 };
    }
    if (!state.audio.channels || typeof state.audio.channels !== "object") {
        state.audio.channels = {};
    }
    if (!state.audio._hardwareSynced && (Object.keys(state.audio.channels).length === 0 || state.audio._profileName !== state.deviceProfile)) {
        state.audio.channels = buildDefaultChannelsForProfile();
        state.audio._profileName = state.deviceProfile;
    }
    return state.audio;
}

function getSortedChannels() {
    const a = ensureState();
    return Object.values(a.channels)
        .filter(Boolean)
        .map(ch => ({
            ...ch,
            displayLabel: getDefaultChannelLabel(ch.id) || ch.label || `CH ${ch.key}`
        }))
        .sort((x, y) => (Number(x.id) - Number(y.id)) || String(x.key).localeCompare(String(y.key)));
}

// Audio parameter edits record Undo & publish studioState; drag/gain changes debounce cleanly
// via scheduleCommit, while high-frequency meter updates skip Undo and state serialization.
function notify(reason = "audio") {
    const a = ensureState();
    _listeners.forEach(fn => {
        try { fn({ reason, audio: a }); } catch (err) { console.error(err); }
    });
    if (reason !== "audioLevels") {
        if (typeof HistoryManager !== "undefined") {
            if (reason === "audioGain" || reason === "audioBalance") HistoryManager.scheduleCommit?.();
            else HistoryManager.checkpoint?.();
        }
        if (typeof StateStorage !== "undefined") StateStorage.scheduleSave?.();
        if (typeof AtemBridge !== "undefined") AtemBridge.publishStudioStateNow?.();
    }
    if (typeof AppUI !== "undefined") AppUI.refresh?.(reason);
}

function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    _listeners.add(fn);
    return () => _listeners.delete(fn);
}

function resolveChannel(ref) {
    const a = ensureState();
    const key = String(ref ?? "").trim();
    if (!key) return null;
    if (a.channels[key]) return a.channels[key];
    return Object.values(a.channels).find(c => String(c.id) === key) || null;
}

function setChannelGain(channelKey, gainDb) {
    const a = ensureState();
    const ch = resolveChannel(channelKey);
    if (!ch) return false;
    ch.gainDb = clampDb(gainDb, -100, 6);
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
        AtemBridge.sendAudioCommand({
            cmd: "setAudioChannel",
            system: a.system,
            channelId: ch.id,
            sourceId: ch.sourceId,
            gainDb: ch.gainDb
        }, { throttleKey: `audio:ch:${ch.key}:gain` });
    }
    notify("audioGain");
    return true;
}

function setChannelBalance(channelKey, balance) {
    const a = ensureState();
    const ch = resolveChannel(channelKey);
    if (!ch) return false;
    ch.balance = Math.max(-50, Math.min(50, Math.round(Number(balance) || 0)));
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
        AtemBridge.sendAudioCommand({
            cmd: "setAudioChannel",
            system: a.system,
            channelId: ch.id,
            sourceId: ch.sourceId,
            balance: ch.balance
        }, { throttleKey: `audio:ch:${ch.key}:bal` });
    }
    notify("audioBalance");
    return true;
}

function setChannelMixOption(channelKey, mixOption) {
    const a = ensureState();
    const ch = resolveChannel(channelKey);
    const clean = String(mixOption || "off").toLowerCase();
    if (!ch || !["off", "on", "afv"].includes(clean)) return false;
    ch.mixOption = clean;
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
        AtemBridge.sendAudioCommand({
            cmd: "setAudioChannel",
            system: a.system,
            channelId: ch.id,
            sourceId: ch.sourceId,
            mixOption: clean
        }, { guardKey: `audio:ch:${ch.key}:mix` });
    }
    notify("audio");
    return true;
}

function setMasterGain(gainDb) {
    const a = ensureState();
    a.master.gainDb = clampDb(gainDb, -100, 6);
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
        AtemBridge.sendAudioCommand({
            cmd: "setAudioMaster",
            system: a.system,
            gainDb: a.master.gainDb
        }, { throttleKey: "audio:master:gain" });
    }
    notify("audioGain");
    return true;
}

function setMasterFollowFTB(enabled) {
    const a = ensureState();
    a.master.followFadeToBlack = !!enabled;
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
        AtemBridge.sendAudioCommand({
            cmd: "setAudioMaster",
            system: a.system,
            followFadeToBlack: a.master.followFadeToBlack
        }, { guardKey: "audio:master:ftb" });
    }
    notify("audio");
    return true;
}

function resetPeaks(channelKey = null) {
    const a = ensureState();
    if (channelKey !== null && channelKey !== undefined && channelKey !== "") {
        const ch = resolveChannel(channelKey);
        if (!ch) return false;
        ch.leftPeakDb = -100;
        ch.rightPeakDb = -100;
        if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
            AtemBridge.sendAudioCommand({
                cmd: "resetAudioPeaks",
                system: a.system,
                channelId: ch.id,
                sourceId: ch.sourceId
            }, { alwaysIfConnected: true });
        }
    } else {
        a.master.leftPeakDb = -100;
        a.master.rightPeakDb = -100;
        Object.values(a.channels).forEach(ch => {
            if (!ch) return;
            ch.leftPeakDb = -100;
            ch.rightPeakDb = -100;
        });
        if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
            AtemBridge.sendAudioCommand({
                cmd: "resetAudioPeaks",
                system: a.system
            }, { alwaysIfConnected: true });
        }
    }
    if (typeof ViewAudio !== "undefined" && typeof ViewAudio.renderLiveMeters === "function") {
        ViewAudio.renderLiveMeters();
    }
    return true;
}

function setHardwareMeters(enabled) {
    const a = ensureState();
    a.metersActive = !!enabled;
    if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
        AtemBridge.sendAudioCommand({
            cmd: "setAudioSendLevels",
            enabled: a.metersActive
        }, { alwaysIfConnected: true });
    }
    notify("audioMeters");
    return a.metersActive;
}

function applyHardwareAudioSnapshot(audioSnap, { isOutboundGuarded } = {}) {
    if (!audioSnap || typeof audioSnap !== "object") return false;
    const a = ensureState();
    const guarded = typeof isOutboundGuarded === "function" ? isOutboundGuarded : (() => false);

    a.system = audioSnap.system === "classic" ? "classic" : "fairlight";
    if (a.system === "classic" && a.metersActive) {
        a.metersActive = false;
        if (typeof AtemBridge !== "undefined" && typeof AtemBridge.sendAudioCommand === "function") {
            AtemBridge.sendAudioCommand({ cmd: "setAudioSendLevels", enabled: false }, { alwaysIfConnected: true });
        }
    }
    a._hardwareSynced = true;

    if (audioSnap.master && typeof audioSnap.master === "object") {
        if (!guarded("audio:master:gain") && Number.isFinite(audioSnap.master.gainDb)) {
            a.master.gainDb = clampDb(audioSnap.master.gainDb, -100, 6);
        }
        if (!guarded("audio:master:ftb") && audioSnap.master.followFadeToBlack !== undefined) {
            a.master.followFadeToBlack = !!audioSnap.master.followFadeToBlack;
        }
    }

    if (Array.isArray(audioSnap.channels)) {
        const nextMap = {};
        audioSnap.channels.forEach(hwCh => {
            if (!hwCh) return;
            const k = String(hwCh.key || hwCh.id);
            const existing = a.channels[k] || {};
            nextMap[k] = {
                id: Number(hwCh.id) || 1,
                key: k,
                sourceId: String(hwCh.sourceId || "-65280"),
                label: getDefaultChannelLabel(hwCh.id),
                gainDb: guarded(`audio:ch:${k}:gain`) ? (existing.gainDb ?? 0) : clampDb(hwCh.gainDb ?? 0, -100, 6),
                balance: guarded(`audio:ch:${k}:bal`) ? (existing.balance ?? 0) : Math.max(-50, Math.min(50, Math.round(Number(hwCh.balance) || 0))),
                mixOption: guarded(`audio:ch:${k}:mix`) ? (existing.mixOption || "off") : (["off", "on", "afv"].includes(hwCh.mixOption) ? hwCh.mixOption : "off"),
                leftDb: existing.leftDb ?? -100,
                rightDb: existing.rightDb ?? -100,
                leftPeakDb: existing.leftPeakDb ?? -100,
                rightPeakDb: existing.rightPeakDb ?? -100
            };
        });
        a.channels = nextMap;
    }
    return true;
}

// Fast-path handler for ~15Hz bridge audioLevels frames: updates level/peak hold state and
// mutates VU bar CSS directly via ViewAudio.renderLiveMeters() with zero DOM rebuild.
function applyLiveLevels(msg) {
    if (!msg || typeof msg !== "object") return;
    const a = ensureState();
    if (msg.master) {
        a.master.leftDb = clampDb(msg.master.leftDb, -100, 6);
        a.master.rightDb = clampDb(msg.master.rightDb, -100, 6);
        if (Number.isFinite(msg.master.leftPeakDb)) {
            a.master.leftPeakDb = Math.max(a.master.leftPeakDb ?? -100, clampDb(msg.master.leftPeakDb, -100, 6));
        }
        if (Number.isFinite(msg.master.rightPeakDb)) {
            a.master.rightPeakDb = Math.max(a.master.rightPeakDb ?? -100, clampDb(msg.master.rightPeakDb, -100, 6));
        }
    }
    if (msg.channels && typeof msg.channels === "object") {
        Object.entries(msg.channels).forEach(([rawKey, lv]) => {
            const ch = a.channels[rawKey] || resolveChannel(rawKey);
            if (!ch || !lv) return;
            ch.leftDb = clampDb(lv.leftDb, -100, 6);
            ch.rightDb = clampDb(lv.rightDb, -100, 6);
            if (Number.isFinite(lv.leftPeakDb)) {
                ch.leftPeakDb = Math.max(ch.leftPeakDb ?? -100, clampDb(lv.leftPeakDb, -100, 6));
            }
            if (Number.isFinite(lv.rightPeakDb)) {
                ch.rightPeakDb = Math.max(ch.rightPeakDb ?? -100, clampDb(lv.rightPeakDb, -100, 6));
            }
        });
    }
    if (typeof ViewAudio !== "undefined" && typeof ViewAudio.renderLiveMeters === "function") {
        ViewAudio.renderLiveMeters();
    }
}

export const AudioMixerEngine = {
    ensureState,
    getSortedChannels,
    resolveChannel,
    subscribe,
    formatDb,
    dbToMeterPct,
    setChannelGain,
    setChannelBalance,
    setChannelMixOption,
    setMasterGain,
    setMasterFollowFTB,
    resetPeaks,
    setHardwareMeters,
    applyHardwareAudioSnapshot,
    applyLiveLevels
};

if (typeof window !== "undefined") {
    window.AudioMixerEngine = AudioMixerEngine;
}
export default AudioMixerEngine;

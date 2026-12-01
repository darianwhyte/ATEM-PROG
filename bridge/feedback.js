// =========================================================================
// OUTBOUND FEEDBACK ADAPTER (bridge/feedback.js)
//
// Owns: flattening published Studio state for Companion, building the canonical
// OSC feedback map, calculating incremental additions/removals, and encoding
// OSC 1.0 binary packets. Companion, OSC, and SSE therefore share stable keys
// rather than deriving independent interpretations of application state.
// Debug: verify buildStudioSummary() first, then the feedback map, diff output,
// and finally UDP wire encoding. This module does not own network listeners.
// =========================================================================

function safeKey(raw) {
    return String(raw || "").replace(/[^a-zA-Z0-9_]/g, "_");
}

// Encode string with OSC 1.0 mandatory NUL terminator padded to a 4-byte boundary.
function encodeOscString(str) {
    const s = String(str ?? "");
    const rawLen = Buffer.byteLength(s, "utf8");
    const padLen = 4 - (rawLen % 4); // Always at least 1 NUL byte (1..4)
    const buf = Buffer.allocUnsafe(rawLen + padLen);
    buf.write(s, 0, "utf8");
    buf.fill(0, rawLen);
    return buf;
}

/**
 * Encode an OSC 1.0 message into a UDP-ready Buffer.
 * Supports: boolean ('T'/'F'), int32 ('i'), float32 ('f'), and string ('s').
 */
function encodeOscPacket(address, args = []) {
    let addr = String(address || "/").trim();
    if (!addr.startsWith("/")) addr = `/${addr}`;
    const list = Array.isArray(args) ? args : (args === undefined ? [] : [args]);

    let typeTags = ",";
    const argBuffers = [];

    for (const val of list) {
        if (typeof val === "boolean") {
            typeTags += val ? "T" : "F";
        } else if (typeof val === "number" && Number.isFinite(val)) {
            if (Number.isInteger(val) && val >= -2147483648 && val <= 2147483647) {
                typeTags += "i";
                const b = Buffer.allocUnsafe(4);
                b.writeInt32BE(val, 0);
                argBuffers.push(b);
            } else {
                typeTags += "f";
                const b = Buffer.allocUnsafe(4);
                b.writeFloatBE(val, 0);
                argBuffers.push(b);
            }
        } else if (val === null || val === undefined) {
            typeTags += "s";
            argBuffers.push(encodeOscString(""));
        } else {
            typeTags += "s";
            argBuffers.push(encodeOscString(String(val)));
        }
    }

    return Buffer.concat([
        encodeOscString(addr),
        encodeOscString(typeTags),
        ...argBuffers
    ]);
}

function collectTallyStates(studio) {
    const pgmSources = new Set();
    const pvwSources = new Set();
    const knownSources = new Set();

    const mes = Array.isArray(studio?.mixEffects) ? studio.mixEffects : [];
    for (const me of mes) {
        if (me?.program) {
            pgmSources.add(me.program);
            knownSources.add(me.program);
        }
        if (me?.preview) {
            pvwSources.add(me.preview);
            knownSources.add(me.preview);
        }
        if (Array.isArray(me?.sources)) {
            for (const s of me.sources) {
                if (s?.id) knownSources.add(s.id);
            }
        }
    }

    if (Array.isArray(studio?.outputSources)) {
        for (const s of studio.outputSources) {
            if (s?.id) knownSources.add(s.id);
        }
    }

    const tally = new Map();
    for (const srcId of knownSources) {
        if (pgmSources.has(srcId)) tally.set(srcId, "pgm");
        else if (pvwSources.has(srcId)) tally.set(srcId, "pvw");
        else tally.set(srcId, "off");
    }
    return tally;
}

/**
 * Flatten current Studio summary + hardware ATEM status into a Companion-ready
 * flat key/value dictionary (`GET /api/variables` & SSE `diff`).
 * Index convention: M/Es, USKs, DSKs & SS boxes are converted 0-based -> 1-based,
 * whereas `studio.auxOutputs[i].id` is already 1-based from remote-summary.js.
 */
function buildFeedbackVariables(studio, atem) {
    const vars = {
        atem_connected: !!atem?.connected,
        atem_product: String(atem?.product || ""),
        atem_ip: String(atem?.ip || ""),
        project_name: String(studio?.projectName || "")
    };

    const mes = Array.isArray(studio?.mixEffects) ? studio.mixEffects : [];
    for (const me of mes) {
        if (!me) continue;
        const n = (Number(me.index) || 0) + 1;
        const srcNameMap = {};
        if (Array.isArray(me.sources)) {
            for (const s of me.sources) {
                if (s?.id) srcNameMap[s.id] = s.shortName || s.name || s.id;
            }
        }
        const pgm = String(me.program || "");
        const pvw = String(me.preview || "");
        vars[`me${n}_pgm`] = pgm;
        vars[`me${n}_pgm_name`] = pgm ? String(srcNameMap[pgm] || pgm) : "";
        vars[`me${n}_pvw`] = pvw;
        vars[`me${n}_pvw_name`] = pvw ? String(srcNameMap[pvw] || pvw) : "";
        vars[`me${n}_ftb`] = !!me.ftb;
        vars[`me${n}_style`] = String(me.transitionStyle || "Mix");
        vars[`me${n}_rate`] = Number(me.transitionRate) || 25;

        const usks = Array.isArray(me.usks) ? me.usks : [];
        for (const u of usks) {
            if (!u) continue;
            const uNum = (Number(u.index) || 0) + 1;
            vars[`me${n}_usk${uNum}_onair`] = !!u.enabled;
            vars[`me${n}_usk${uNum}_src`] = String(u.source || "");
        }
    }

    const dsks = Array.isArray(studio?.dsks) ? studio.dsks : [];
    for (const d of dsks) {
        if (!d) continue;
        const n = (Number(d.id) || 0) + 1;
        vars[`dsk${n}_onair`] = !!d.enabled;
        vars[`dsk${n}_tie`] = !!d.tie;
        vars[`dsk${n}_src`] = String(d.source || "");
    }

    // NOTE: studio.auxOutputs[i].id is ALREADY 1-based (1..N)
    const auxs = Array.isArray(studio?.auxOutputs) ? studio.auxOutputs : [];
    for (const a of auxs) {
        if (!a) continue;
        const id = Number(a.id) || 1;
        const src = String(a.source || "");
        vars[`aux${id}_src`] = src;
        vars[`aux${id}_src_name`] = src ? String(a.shortName || a.sourceName || src) : "";
    }

    const sss = Array.isArray(studio?.superSources) ? studio.superSources : [];
    for (const s of sss) {
        if (!s) continue;
        const sNum = (Number(s.index) || 0) + 1;
        const boxes = Array.isArray(s.boxes) ? s.boxes : [];
        for (const b of boxes) {
            if (!b) continue;
            const bNum = (Number(b.index) || 0) + 1;
            vars[`ss${sNum}_box${bNum}_enabled`] = !!b.enabled;
            vars[`ss${sNum}_box${bNum}_src`] = String(b.source || "");
        }
    }

    const tally = collectTallyStates(studio);
    tally.forEach((stateStr, srcId) => {
        vars[`tally_${safeKey(srcId)}`] = stateStr;
    });

    const stStatus = String(studio?.streaming?.status || "idle");
    const recStatus = String(studio?.recording?.status || "idle");
    vars.stream_status = stStatus;
    vars.stream_onair = stStatus.toLowerCase() === "streaming";
    vars.rec_status = recStatus;
    vars.rec_onair = recStatus.toLowerCase() === "recording";

    const gfx = studio?.gfx && typeof studio.gfx === "object" ? studio.gfx : null;
    if (gfx) {
        const cues = Array.isArray(gfx.cues) ? gfx.cues : [];
        vars.gfx_mode = String(gfx.mode || "webpage");
        vars.gfx_any_onair = cues.some(c => !!c?.onAir);
        for (const c of cues) {
            if (!c?.id) continue;
            const ck = safeKey(c.id);
            vars[`gfx_cue_${ck}_onair`] = !!c.onAir;
            if (c.timer) {
                vars[`gfx_timer_${ck}_display`] = String(c.timer.display || "");
                vars[`gfx_timer_${ck}_running`] = !!c.timer.running;
                vars[`gfx_timer_${ck}_msg_visible`] = !!c.timer.messageVisible;
            }
        }
    }

    const cs = studio?.cueStack && typeof studio.cueStack === "object" ? studio.cueStack : null;
    if (cs) {
        vars.cuestack_count = Number(cs.count) || 0;
        vars.cuestack_active_index = Number(cs.activeIndex ?? -1);
        vars.cuestack_active_num = String(cs.activeCue?.number || "");
        vars.cuestack_active_title = String(cs.activeCue?.title || "");
        vars.cuestack_next_index = Number(cs.standbyIndex ?? 0);
        vars.cuestack_next_num = String(cs.standbyCue?.number || "");
        vars.cuestack_next_title = String(cs.standbyCue?.title || "");
    }

    const aud = studio?.audio && typeof studio.audio === "object" ? studio.audio : null;
    if (aud) {
        vars.audio_system = String(aud.system || "fairlight");
        vars.audio_master_gain = Number(aud.master?.gainDb) || 0;
        vars.audio_master_ftb = !!aud.master?.followFadeToBlack;
        (Array.isArray(aud.channels) ? aud.channels : []).forEach(ch => {
            if (!ch) return;
            const ck = safeKey(ch.key || ch.id);
            vars[`audio_ch${ck}_mix`] = String(ch.mixOption || "off");
            vars[`audio_ch${ck}_gain`] = Number(ch.gainDb) || 0;
        });
    }

    return vars;
}

/**
 * Build canonical OSC feedback address -> args[] map for UDP push targets.
 */
function buildOscFeedbackMap(studio, atem, { includeTimers = true } = {}) {
    const map = {
        "/atem/connected": [atem?.connected ? 1 : 0]
    };

    const mes = Array.isArray(studio?.mixEffects) ? studio.mixEffects : [];
    for (const me of mes) {
        if (!me) continue;
        const n = (Number(me.index) || 0) + 1;
        map[`/atem/me/${n}/program`] = [String(me.program || "")];
        map[`/atem/me/${n}/preview`] = [String(me.preview || "")];
        map[`/atem/me/${n}/ftb`] = [me.ftb ? 1 : 0];
        const usks = Array.isArray(me.usks) ? me.usks : [];
        for (const u of usks) {
            if (!u) continue;
            const uNum = (Number(u.index) || 0) + 1;
            map[`/atem/me/${n}/usk/${uNum}/onair`] = [u.enabled ? 1 : 0];
        }
    }

    const dsks = Array.isArray(studio?.dsks) ? studio.dsks : [];
    for (const d of dsks) {
        if (!d) continue;
        const n = (Number(d.id) || 0) + 1;
        map[`/atem/dsk/${n}/onair`] = [d.enabled ? 1 : 0];
        map[`/atem/dsk/${n}/tie`] = [d.tie ? 1 : 0];
    }

    const auxs = Array.isArray(studio?.auxOutputs) ? studio.auxOutputs : [];
    for (const a of auxs) {
        if (!a) continue;
        const id = Number(a.id) || 1;
        map[`/atem/aux/${id}/source`] = [String(a.source || "")];
    }

    const tally = collectTallyStates(studio);
    tally.forEach((stateStr, srcId) => {
        map[`/atem/tally/${srcId}`] = [stateStr === "pgm" ? 2 : (stateStr === "pvw" ? 1 : 0)];
    });

    map["/atem/stream/status"] = [String(studio?.streaming?.status || "idle")];
    map["/atem/record/status"] = [String(studio?.recording?.status || "idle")];

    const gfx = studio?.gfx && typeof studio.gfx === "object" ? studio.gfx : null;
    if (gfx) {
        const cues = Array.isArray(gfx.cues) ? gfx.cues : [];
        map["/atem/gfx/anyOnAir"] = [cues.some(c => !!c?.onAir) ? 1 : 0];
        for (const c of cues) {
            if (!c?.id) continue;
            map[`/atem/gfx/cue/${c.id}/onair`] = [c.onAir ? 1 : 0];
            if (includeTimers && c.timer) {
                map[`/atem/gfx/timer/${c.id}/display`] = [String(c.timer.display || "")];
                map[`/atem/gfx/timer/${c.id}/running`] = [c.timer.running ? 1 : 0];
                map[`/atem/gfx/timer/${c.id}/msgVisible`] = [c.timer.messageVisible ? 1 : 0];
            }
        }
    }

    const cs = studio?.cueStack && typeof studio.cueStack === "object" ? studio.cueStack : null;
    if (cs) {
        map["/atem/cuestack/activeIndex"] = [Number(cs.activeIndex ?? -1)];
        map["/atem/cuestack/activeTitle"] = [String(cs.activeCue?.title || "")];
        map["/atem/cuestack/standbyIndex"] = [Number(cs.standbyIndex ?? 0)];
        map["/atem/cuestack/standbyTitle"] = [String(cs.standbyCue?.title || "")];
    }

    const aud = studio?.audio && typeof studio.audio === "object" ? studio.audio : null;
    if (aud) {
        map["/atem/audio/master/gain"] = [Number(aud.master?.gainDb) || 0];
        map["/atem/audio/master/ftb"] = [aud.master?.followFadeToBlack ? 1 : 0];
        (Array.isArray(aud.channels) ? aud.channels : []).forEach(ch => {
            if (!ch) return;
            const ck = String(ch.key || ch.id);
            map[`/atem/audio/channel/${ck}/mix`] = [String(ch.mixOption || "off")];
            map[`/atem/audio/channel/${ck}/gain`] = [Number(ch.gainDb) || 0];
        });
    }

    return map;
}

function valuesEqual(a, b) {
    if (a === b) return true;
    if (a && b && typeof a === "object" && typeof b === "object") {
        if (Array.isArray(a) && Array.isArray(b)) {
            if (a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) {
                if (a[i] !== b[i]) return false;
            }
            return true;
        }
        return JSON.stringify(a) === JSON.stringify(b);
    }
    return false;
}

/**
 * Compute shallow delta between two flat feedback maps (or OSC arg maps).
 * Companion with `diffMaps`: call `findRemovedKeys(prevMap, nextMap)` to emit SSE tombstones
 * when cues disappear or a smaller ATEM profile hides higher M/Es.
 */
function diffMaps(prevMap = {}, nextMap = {}) {
    const prev = prevMap && typeof prevMap === "object" ? prevMap : {};
    const next = nextMap && typeof nextMap === "object" ? nextMap : {};
    const diff = {};
    for (const [k, val] of Object.entries(next)) {
        if (!(k in prev) || !valuesEqual(prev[k], val)) {
            diff[k] = val;
        }
    }
    return diff;
}

/**
 * Return list of keys that existed in prevMap but no longer exist in nextMap.
 */
function findRemovedKeys(prevMap = {}, nextMap = {}) {
    const prev = prevMap && typeof prevMap === "object" ? prevMap : {};
    const next = nextMap && typeof nextMap === "object" ? nextMap : {};
    const removed = [];
    for (const k of Object.keys(prev)) {
        if (!(k in next)) removed.push(k);
    }
    return removed;
}

module.exports = {
    encodeOscPacket,
    buildFeedbackVariables,
    buildOscFeedbackMap,
    diffMaps,
    findRemovedKeys
};

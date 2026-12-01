// =========================================================================
// BROADCAST GFX TEMPLATE LIBRARY AND SAFE RENDERER (js/gfx/templates.js)
// Owner: GFX markup generation. Defines built-in cue templates, layout/animation metadata, field sanitization, transform CSS, and timer formatting/math.
// Exports/entry points: template constants and ESM helpers for lookup, field resolution, HTML/CSS rendering, transforms, duration, and timer state.
// Load: ESM with no external packages; callers render generated markup in Studio, rasterizer, or isolated live-output documents.
// State/resources: pure derived functions over cue/template values plus built-in constants; custom templates are supplied from `state.gfx` by callers.
// Flow: cue + selected template + data row -> resolved/escaped fields -> CSS/HTML/transform output consumed by preview, static PNG, or webpage output.
// Troubleshoot: inspect template/field IDs and sanitization first, then timer units and transform/position precedence.
// =========================================================================

export const GFX_ANIMATIONS = [
    { id: "slide-left",  label: "Slide from Left" },
    { id: "slide-right", label: "Slide from Right" },
    { id: "slide-up",    label: "Slide Up" },
    { id: "fade",        label: "Cross Dissolve" },
    { id: "wipe",        label: "Mask Wipe" },
    { id: "scale-pop",   label: "Scale Pop" },
    { id: "none",        label: "Cut (No Animation)" }
];

export const GFX_POSITION_PRESETS = [
    { id: "default",       label: "Default" },
    { id: "top-left",      label: "Top Left" },
    { id: "top-center",    label: "Top Center" },
    { id: "top-right",     label: "Top Right" },
    { id: "center-left",   label: "Middle Left" },
    { id: "center",        label: "Center" },
    { id: "center-right",  label: "Middle Right" },
    { id: "bottom-left",   label: "Bottom Left" },
    { id: "bottom-center", label: "Bottom Center" },
    { id: "bottom-right",  label: "Bottom Right" }
];

const VALID_POSITION_PRESETS = new Set(GFX_POSITION_PRESETS.map(p => p.id));

export function normalizeCueTransform(raw = {}) {
    const tr = raw && typeof raw === "object" ? raw : {};
    const rawX = Number(tr.x) || 0;
    const rawY = Number(tr.y) || 0;
    const mode = tr.mode === "freeform" || (!tr.mode && (rawX !== 0 || rawY !== 0))
        ? "freeform"
        : "preset";
    const preset = VALID_POSITION_PRESETS.has(tr.preset) ? tr.preset : "default";
    const x = mode === "freeform" ? Math.max(-100, Math.min(100, rawX)) : 0;
    const y = mode === "freeform" ? Math.max(-100, Math.min(100, rawY)) : 0;
    const rawScale = Number(tr.scale ?? 1);
    const sFallback = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
    const scale = mode === "freeform"
        ? Math.max(0.2, Math.min(3.0, sFallback))
        : Math.max(0.5, Math.min(1.5, sFallback));
    return { mode, preset, x, y, scale };
}

function inferDefaultAnchor(tpl, f = {}) {
    const pos = f.position;
    if (pos && VALID_POSITION_PRESETS.has(pos)) return pos;
    const id = tpl?.id || "";
    if (id === "side-panel") return f.side === "left" ? "center-left" : "center-right";
    if (id === "scoreboard-bar") return "top-center";
    if (id === "ticker-crawl") return "bottom-center";
    if (id === "countdown-timer") {
        if (f.layout === "corner") return "top-right";
        if (f.layout === "bar") return "bottom-center";
        return "center";
    }
    if (id === "corner-bug") return "top-right";
    if (id === "agenda-overlay" || id === "fullscreen-slate") return "center";
    if (id.startsWith("lower-third") || id === "qa-card") return "bottom-left";
    return "center";
}

const ORIGIN_MAP = {
    "top-left":      "var(--gfx-pad-x) var(--gfx-pad-y)",
    "top-center":    "50% var(--gfx-pad-y)",
    "top-right":     "calc(100% - var(--gfx-pad-x)) var(--gfx-pad-y)",
    "center-left":   "var(--gfx-pad-x) 50%",
    "center":        "50% 50%",
    "center-right":  "calc(100% - var(--gfx-pad-x)) 50%",
    "bottom-left":   "var(--gfx-pad-x) calc(100% - var(--gfx-pad-y))",
    "bottom-center": "50% calc(100% - var(--gfx-pad-y))",
    "bottom-right":  "calc(100% - var(--gfx-pad-x)) calc(100% - var(--gfx-pad-y))"
};

export function buildCueTransformCss(cue, tpl, fields = {}) {
    const norm = normalizeCueTransform(cue?.transform);
    const anchor = norm.preset !== "default" ? norm.preset : inferDefaultAnchor(tpl, fields);
    const origin = ORIGIN_MAP[anchor] || "50% 50%";
    const parts = [];
    if (norm.mode === "freeform" && (norm.x !== 0 || norm.y !== 0)) {
        parts.push(`translate(${norm.x}%, ${norm.y}%)`);
    }
    if (norm.scale !== 1) {
        parts.push(`scale(${norm.scale})`);
    }
    const transformStyle = parts.join(" ");
    const posClass = norm.preset !== "default" ? `gfx-pos-${norm.preset}` : "";
    const cssParts = [`transform-origin: ${origin};`];
    if (transformStyle) cssParts.push(`transform: ${transformStyle};`);
    return {
        ...norm,
        anchor,
        origin,
        posClass,
        transformStyle,
        cssText: cssParts.join(" ")
    };
}

export function escapeHtml(val) {
    return String(val ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function formatTimerSec(sec, { alwaysHMS = false } = {}) {
    const num = Math.round(Number(sec) || 0);
    const neg = num < 0;
    const abs = Math.abs(num);
    const hrs = Math.floor(abs / 3600);
    const mins = Math.floor((abs % 3600) / 60);
    const secs = abs % 60;
    const pad = (n) => String(n).padStart(2, "0");
    const core = (hrs > 0 || alwaysHMS)
        ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
        : `${pad(mins)}:${pad(secs)}`;
    return neg ? `-${core}` : core;
}

export function formatClockNow(use24h = false, showSeconds = false) {
    const d = new Date();
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    const secPart = showSeconds ? `:${s}` : "";
    if (use24h) return `${String(h).padStart(2, "0")}:${m}${secPart}`;
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h}:${m}${secPart} ${ampm}`;
}

export function parseDurationToSec(raw) {
    if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw);
    const s = String(raw || "").trim();
    if (!s) return 0;
    const neg = s.startsWith("-");
    const clean = neg ? s.slice(1).trim() : s;
    if (/^\d+$/.test(clean)) {
        const v = parseInt(clean, 10);
        return neg ? -v : v;
    }
    const parts = clean.split(":").map(x => parseInt(x, 10));
    if (parts.some(n => !Number.isFinite(n))) return 0;
    let total = 0;
    if (parts.length === 2) total = parts[0] * 60 + parts[1];
    else if (parts.length === 3) total = parts[0] * 3600 + parts[1] * 60 + parts[2];
    return neg ? -total : total;
}

export function parseTimeOfDayTodayMs(hhmmss, nowMs = Date.now()) {
    const m = String(hhmmss || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const hh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
    const mm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
    const ss = m[3] ? Math.min(59, Math.max(0, parseInt(m[3], 10))) : 0;
    const d = new Date(nowMs);
    d.setHours(hh, mm, ss, 0);
    return d.getTime();
}

export function computeGapSec(startTimeStr, endTimeStr) {
    const base = new Date(2025, 0, 1).getTime();
    const sMs = parseTimeOfDayTodayMs(startTimeStr, base);
    const eMs = parseTimeOfDayTodayMs(endTimeStr, base);
    if (sMs === null || eMs === null) return 0;
    let diff = Math.round((eMs - sMs) / 1000);
    if (diff < 0) diff += 86400; // handles past-midnight wrap cleanly
    return diff;
}

export function computeTimerState(timer, nowMs = Date.now(), fallbackDurationSec = 300) {
    const t = timer || {};
    const mode = t.mode || "countdown";
    const warnSec = Math.max(0, Number(t.warnSec ?? 120));
    const dangerSec = Math.max(0, Number(t.dangerSec ?? 30));
    const allowOvertime = t.allowOvertime !== false;

    const rawLiveMsg = t.liveMessage !== undefined ? t.liveMessage : (t.message || "");
    const messageVisible = !!t.messageVisible && !!String(rawLiveMsg).trim();
    const activeMessage = messageVisible ? String(rawLiveMsg).trim() : "";
    const messageReplace = messageVisible && !!t.messageReplace;

    if (mode === "clock") {
        return {
            mode: "clock",
            sec: 0,
            display: formatClockNow(!!t.use24h, t.showSeconds !== false),
            showProgress: false,
            progressPct: 0,
            status: "ok",
            isWarn: false,
            isLow: false,
            isOver: false,
            message: activeMessage,
            messageVisible,
            messageReplace,
            messageFlash: !!t.messageFlash
        };
    }

    let durationSec = Math.max(0, Number(t.durationSec ?? fallbackDurationSec ?? 300) || 0);
    if (mode === "startToEnd" && t.startTime && t.endTime) {
        const gap = computeGapSec(t.startTime, t.endTime);
        if (gap > 0) durationSec = gap;
    }

    let sec = Number(t.remainingSec ?? durationSec);
    if (mode === "countToEnd" || (mode === "startToEnd" && t.trackWallClock && t.endTime)) {
        const endMs = parseTimeOfDayTodayMs(t.endTime, nowMs);
        if (endMs !== null) {
            const rawSec = Math.round((endMs - nowMs) / 1000);
            sec = allowOvertime ? rawSec : Math.max(0, rawSec);
        }
    } else if (t.running && t.startedAt) {
        const elapsed = Math.max(0, (nowMs - t.startedAt) / 1000);
        if (mode === "countup" || mode === "stopwatch") {
            sec = Math.floor((t.elapsedBaseSec || 0) + elapsed);
        } else {
            const raw = Math.ceil((t.remainingAtStart ?? t.remainingSec ?? durationSec) - elapsed);
            sec = allowOvertime ? raw : Math.max(0, raw);
        }
    } else if ((mode === "countup" || mode === "stopwatch") && t.remainingSec === undefined) {
        sec = 0;
    }

    let progressPct = 100;
    if (durationSec > 0) {
        progressPct = Math.max(0, Math.min(100, Math.round((sec / durationSec) * 100)));
    }

    let isOver = false;
    let isLow = false;
    let isWarn = false;
    if (mode === "countup" || mode === "stopwatch") {
        isOver = durationSec > 0 && sec > durationSec;
        const rem = durationSec > 0 ? durationSec - sec : 99999;
        isLow = !isOver && durationSec > 0 && rem <= dangerSec;
        isWarn = !isOver && !isLow && durationSec > 0 && rem <= warnSec;
    } else {
        isOver = sec < 0;
        isLow = !isOver && sec <= dangerSec && durationSec > 0;
        isWarn = !isOver && !isLow && sec <= warnSec && durationSec > 0;
    }

    const status = isOver ? "overtime" : isLow ? "danger" : isWarn ? "warn" : "ok";
    return {
        mode,
        sec,
        durationSec,
        display: formatTimerSec(sec),
        showProgress: true,
        progressPct,
        status,
        isWarn,
        isLow,
        isOver,
        message: activeMessage,
        messageVisible,
        messageReplace,
        messageFlash: !!t.messageFlash
    };
}

export function resolveJsonPath(obj, dotPath) {
    if (!obj || typeof obj !== "object" || !dotPath) return undefined;
    const clean = String(dotPath).trim().replace(/^feed\./, "");
    const parts = clean.split(".");
    let cur = obj;
    for (const p of parts) {
        if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
        cur = cur[p];
    }
    return cur;
}

export function resolveCueFields(cue, template, dataFeedData = {}, runtime = {}) {
    const base = { ...(template?.defaults || {}), ...(cue?.fields || {}) };
    const items = Array.isArray(cue?.items) ? cue.items : [];
    const activeIdx = Math.max(0, Math.min(items.length - 1, Number(cue?.activeItemIndex) || 0));
    const activeItem = items[activeIdx] || null;
    if (activeItem && typeof activeItem === "object") {
        Object.entries(activeItem).forEach(([k, v]) => {
            if (k !== "bakedSlotId" && v !== undefined && v !== null) {
                base[k] = v;
            }
        });
    }

    // Explicit per-field JSON bindings override static text when present
    if (cue?.fieldBindings && typeof cue.fieldBindings === "object") {
        Object.entries(cue.fieldBindings).forEach(([fieldKey, path]) => {
            if (!path) return;
            const val = resolveJsonPath(dataFeedData, path);
            if (val !== undefined && val !== null) {
                base[fieldKey] = val;
            }
        });
    }

    // Inline {{feed.path}} interpolation inside any string field
    Object.keys(base).forEach(k => {
        if (typeof base[k] === "string" && base[k].includes("{{")) {
            base[k] = base[k].replace(/\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g, (_, tok) => {
                if (tok.startsWith("feed.")) {
                    const v = resolveJsonPath(dataFeedData, tok);
                    return v !== undefined && v !== null ? String(v) : "";
                }
                const v = base[tok];
                return v !== undefined && v !== null ? String(v) : "";
            });
        }
    });

    // Live ticking timer injection (Stagetimer / Ontime features)
    const timer = runtime?.timer || null;
    if (timer) {
        const ts = computeTimerState(timer, runtime?.nowMs || Date.now(), parseDurationToSec(base.durationSec ?? base.duration ?? 300));
        base._timerMode = ts.mode;
        base._timerDisplay = ts.display;
        base._timerStatus = ts.status;
        base._timerShowProgress = ts.showProgress;
        base._timerProgressPct = ts.progressPct;
        base._timerWarn = ts.isWarn;
        base._timerLow = ts.isLow;
        base._timerOver = ts.isOver;
        base._timerMessage = ts.message;
        base._timerMessageVisible = ts.messageVisible;
        base._timerMessageReplace = ts.messageReplace;
        base._timerMessageFlash = ts.messageFlash;
        base._timerEndLabel = timer.endTime ? `Ends ${timer.endTime}` : "";
    } else {
        const fallbackSec = parseDurationToSec(base.duration ?? base.durationSec ?? 300);
        base._timerMode = "countdown";
        base._timerDisplay = formatTimerSec(fallbackSec);
        base._timerStatus = "ok";
        base._timerShowProgress = true;
        base._timerProgressPct = 100;
        base._timerWarn = false;
        base._timerLow = false;
        base._timerOver = false;
        base._timerMessage = "";
        base._timerMessageVisible = false;
        base._timerMessageReplace = false;
        base._timerMessageFlash = false;
    }

    return base;
}

export function buildThemeStyleAttr(theme = {}, overrides = {}) {
    const t = {
        primary: "#0ea5e9",
        accent: "#f59e0b",
        surface: "#0b1220",
        text: "#f8fafc",
        mutedText: "#cbd5e1",
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        radius: 10,
        safeMarginPct: 5,
        ...theme,
        ...overrides
    };
    const finiteOr = (v, fb) => (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) ? Number(v) : fb;
    const safePct = Math.max(0, Math.min(12, finiteOr(t.safeMarginPct, 5)));
    const rad = Math.max(0, Math.min(36, finiteOr(t.radius, 10)));
    return [
        `--gfx-primary:${escapeHtml(t.primary)}`,
        `--gfx-accent:${escapeHtml(t.accent)}`,
        `--gfx-surface:${escapeHtml(t.surface)}`,
        `--gfx-text:${escapeHtml(t.text)}`,
        `--gfx-muted:${escapeHtml(t.mutedText)}`,
        `--gfx-font:${String(t.fontFamily || "sans-serif").replace(/["<>]/g, "")}`,
        `--gfx-radius:${rad}px`,
        `--gfx-safe:${safePct}%`,
        `--gfx-safe-x:${Math.round((1920 * safePct) / 100)}px`,
        `--gfx-safe-y:${Math.round((1080 * safePct) / 100)}px`
    ].join("; ");
}

function logoImgHtml(theme, cls = "gfx-logo-img") {
    const src = theme?.logoDataUrl || "";
    if (!src) return "";
    return `<img class="${cls}" src="${escapeHtml(src)}" alt="" />`;
}

// =========================================================================
// SELF-CONTAINED 1920x1080 BROADCAST CSS (Shared by Stage, Path A, Path B)
// =========================================================================
export const GFX_BASE_CSS = `
@keyframes gfx-scroll-left { from { translate: 100% 0; } to { translate: -100% 0; } }
@keyframes gfx-pulse { 0%,100% { opacity: 1; } 50% { opacity: .55; } }
.gfx-stage-root {
    position: relative;
    width: 1920px;
    height: 1080px;
    overflow: hidden;
    font-family: var(--gfx-font, Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
    color: var(--gfx-text, #f8fafc);
    pointer-events: none;
    box-sizing: border-box;
    -webkit-font-smoothing: antialiased;
}
.gfx-stage-root *, .gfx-stage-root *::before, .gfx-stage-root *::after { box-sizing: border-box; }
.gfx-channel-slot {
    position: absolute;
    inset: 0;
    pointer-events: none;
}
.gfx-cue-wrap {
    position: absolute;
    inset: 0;
    --gfx-pad-x: var(--gfx-safe-x, 96px);
    --gfx-pad-y: var(--gfx-safe-y, 54px);
}
.gfx-cue-transform {
    position: absolute;
    inset: 0;
    transform-origin: center center;
}

/* Entrance & Exit Animations (420ms broadcast curve) */
@keyframes gfxInSlideLeft  { from { opacity: 0; transform: translate3d(-72px, 0, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }
@keyframes gfxOutSlideLeft { from { opacity: 1; transform: translate3d(0, 0, 0); } to { opacity: 0; transform: translate3d(-72px, 0, 0); } }
@keyframes gfxInSlideRight { from { opacity: 0; transform: translate3d(72px, 0, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }
@keyframes gfxOutSlideRight{ from { opacity: 1; transform: translate3d(0, 0, 0); } to { opacity: 0; transform: translate3d(72px, 0, 0); } }
@keyframes gfxInSlideUp    { from { opacity: 0; transform: translate3d(0, 56px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }
@keyframes gfxOutSlideUp   { from { opacity: 1; transform: translate3d(0, 0, 0); } to { opacity: 0; transform: translate3d(0, 56px, 0); } }
@keyframes gfxInFade       { from { opacity: 0; } to { opacity: 1; } }
@keyframes gfxOutFade      { from { opacity: 1; } to { opacity: 0; } }
@keyframes gfxInWipe       { from { clip-path: inset(0 100% 0 0); opacity: 0.4; } to { clip-path: inset(0 0 0 0); opacity: 1; } }
@keyframes gfxOutWipe      { from { clip-path: inset(0 0 0 0); opacity: 1; } to { clip-path: inset(0 100% 0 0); opacity: 0; } }
@keyframes gfxInPop        { from { opacity: 0; transform: scale(0.88); } to { opacity: 1; transform: scale(1); } }
@keyframes gfxOutPop       { from { opacity: 1; transform: scale(1); } to { opacity: 0; transform: scale(0.9); } }
@keyframes gfxFieldSwap    { 0% { opacity: 0.15; transform: translateY(6px); } 100% { opacity: 1; transform: translateY(0); } }

.gfx-anim-in-slide-left  { animation: gfxInSlideLeft  0.42s cubic-bezier(0.22, 1, 0.36, 1) both; }
.gfx-anim-out-slide-left { animation: gfxOutSlideLeft 0.32s ease-in both; }
.gfx-anim-in-slide-right { animation: gfxInSlideRight 0.42s cubic-bezier(0.22, 1, 0.36, 1) both; }
.gfx-anim-out-slide-right{ animation: gfxOutSlideRight 0.32s ease-in both; }
.gfx-anim-in-slide-up    { animation: gfxInSlideUp    0.40s cubic-bezier(0.22, 1, 0.36, 1) both; }
.gfx-anim-out-slide-up   { animation: gfxOutSlideUp   0.30s ease-in both; }
.gfx-anim-in-fade        { animation: gfxInFade       0.38s ease both; }
.gfx-anim-out-fade       { animation: gfxOutFade      0.30s ease both; }
.gfx-anim-in-wipe        { animation: gfxInWipe       0.46s cubic-bezier(0.22, 1, 0.36, 1) both; }
.gfx-anim-out-wipe       { animation: gfxOutWipe      0.32s ease-in both; }
.gfx-anim-in-scale-pop   { animation: gfxInPop        0.38s cubic-bezier(0.22, 1, 0.36, 1) both; }
.gfx-anim-out-scale-pop  { animation: gfxOutPop       0.28s ease-in both; }
.gfx-field-swap          { animation: gfxFieldSwap    0.34s cubic-bezier(0.22, 1, 0.36, 1) both; }

/* Shared surface & badge styles */
.gfx-logo-img { max-height: 54px; max-width: 120px; object-fit: contain; display: block; border-radius: 6px; }
.gfx-box {
    background: var(--gfx-surface, #0b1220);
    color: var(--gfx-text, #f8fafc);
    border-radius: var(--gfx-radius, 10px);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.08);
}

/* 1-3: Lower Thirds */
.gfx-l3-anchor { position: absolute; bottom: var(--gfx-pad-y); display: flex; align-items: flex-end; max-width: 72%; }
.gfx-l3-anchor.pos-bottom-left  { left: var(--gfx-pad-x); }
.gfx-l3-anchor.pos-bottom-right { right: var(--gfx-pad-x); }
.gfx-l3-anchor.pos-bottom-center { left: 50%; transform: translateX(-50%); }

.gfx-l3-clean {
    display: flex; align-items: center; gap: 22px;
    padding: 20px 34px 20px 0;
    background: linear-gradient(135deg, var(--gfx-surface), rgba(15, 23, 42, 0.94));
    border-radius: var(--gfx-radius);
    box-shadow: 0 20px 44px rgba(0,0,0,0.52), 0 0 0 1px rgba(255,255,255,0.1);
    overflow: hidden;
}
.gfx-l3-clean .gfx-bar { width: 12px; align-self: stretch; background: linear-gradient(180deg, var(--gfx-primary), var(--gfx-accent)); flex-shrink: 0; }
.gfx-l3-clean .gfx-title { font-size: 40px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.1; }
.gfx-l3-clean .gfx-sub   { font-size: 23px; font-weight: 500; color: var(--gfx-muted); margin-top: 6px; }

.gfx-l3-pill {
    display: flex; align-items: center; gap: 20px;
    padding: 18px 36px;
    background: linear-gradient(90deg, var(--gfx-surface), rgba(15, 23, 42, 0.88));
    border: 2px solid var(--gfx-primary);
    border-radius: 999px;
    box-shadow: 0 18px 40px rgba(0,0,0,0.48);
}
.gfx-l3-pill .gfx-pill-dot { width: 18px; height: 18px; border-radius: 50%; background: var(--gfx-accent); flex-shrink: 0; }
.gfx-l3-pill .gfx-title { font-size: 36px; font-weight: 800; line-height: 1.1; }
.gfx-l3-pill .gfx-sub   { font-size: 21px; font-weight: 500; color: var(--gfx-muted); margin-top: 4px; }

.gfx-l3-split { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.gfx-l3-split .gfx-eyebrow {
    background: var(--gfx-accent); color: #090d16; font-size: 18px; font-weight: 900;
    letter-spacing: 0.08em; text-transform: uppercase; padding: 6px 18px;
    border-radius: calc(var(--gfx-radius) * 0.6);
}
.gfx-l3-split .gfx-main {
    background: var(--gfx-surface); padding: 18px 34px; border-radius: var(--gfx-radius);
    border-bottom: 5px solid var(--gfx-primary);
    box-shadow: 0 18px 44px rgba(0,0,0,0.5);
}
.gfx-l3-split .gfx-title { font-size: 38px; font-weight: 800; line-height: 1.1; }
.gfx-l3-split .gfx-sub   { font-size: 22px; color: var(--gfx-muted); margin-top: 5px; }

/* 4: Q&A Floating Card */
.gfx-qa-wrap { position: absolute; bottom: var(--gfx-pad-y); max-width: 980px; width: 52%; }
.gfx-qa-wrap.pos-bottom-left   { left: var(--gfx-pad-x); }
.gfx-qa-wrap.pos-bottom-right  { right: var(--gfx-pad-x); }
.gfx-qa-wrap.pos-bottom-center { left: 50%; transform: translateX(-50%); }
.gfx-qa-card {
    padding: 26px 32px;
    border-radius: var(--gfx-radius);
    border-left: 8px solid var(--gfx-accent);
    box-shadow: 0 24px 56px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.12);
}
.gfx-qa-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.gfx-qa-tag { font-size: 17px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase; color: var(--gfx-accent); }
.gfx-qa-author { font-size: 26px; font-weight: 800; }
.gfx-qa-role { font-size: 20px; color: var(--gfx-muted); margin-left: 10px; font-weight: 500; }
.gfx-qa-body { font-size: 31px; line-height: 1.32; font-weight: 600; color: var(--gfx-text); }

/* 5: OTS / Side Panel (leaves ~64% camera clear) */
.gfx-side-panel {
    position: absolute; top: var(--gfx-pad-y); bottom: var(--gfx-pad-y); width: 610px;
    padding: 36px 34px; display: flex; flex-direction: column; justify-content: space-between;
    border-radius: var(--gfx-radius);
    box-shadow: 0 26px 60px rgba(0,0,0,0.58), 0 0 0 1px rgba(255,255,255,0.12);
    border-top: 8px solid var(--gfx-primary);
}
.gfx-side-panel.side-right { right: var(--gfx-pad-x); }
.gfx-side-panel.side-left  { left: var(--gfx-pad-x); }
.gfx-side-tag { display: inline-block; padding: 6px 16px; border-radius: 999px; background: var(--gfx-primary); color: #04101b; font-size: 18px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; align-self: flex-start; }
.gfx-side-heading { font-size: 46px; font-weight: 800; line-height: 1.12; margin: 18px 0 16px; }
.gfx-side-body { font-size: 27px; line-height: 1.48; color: var(--gfx-muted); white-space: pre-line; }

/* 6: Floating Agenda / Upcoming Session Overlay (Compound Timer + Cycling Blurb over live camera) */
.gfx-agenda-scrim { position: absolute; inset: 0; background: #040812; transition: opacity 0.35s ease; }
.gfx-agenda-pos { position: absolute; inset: var(--gfx-pad-y) var(--gfx-pad-x); display: flex; pointer-events: none; }
.gfx-agenda-pos.pos-center { align-items: center; justify-content: center; }
.gfx-agenda-pos.pos-left   { align-items: center; justify-content: flex-start; }
.gfx-agenda-pos.pos-right  { align-items: center; justify-content: flex-end; }
.gfx-agenda-card {
    width: 980px; max-width: 100%;
    padding: 40px 48px;
    border-radius: calc(var(--gfx-radius) * 1.4);
    box-shadow: 0 32px 72px rgba(0,0,0,0.62), 0 0 0 1px rgba(255,255,255,0.14);
    border-top: 7px solid var(--gfx-accent);
}
.gfx-agenda-top { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding-bottom: 24px; border-bottom: 1px solid rgba(255,255,255,0.12); }
.gfx-agenda-kicker { font-size: 20px; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; color: var(--gfx-accent); }
.gfx-agenda-timer { font-size: 56px; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: 0.02em; color: var(--gfx-text); background: rgba(255,255,255,0.07); padding: 8px 24px; border-radius: var(--gfx-radius); border: 1px solid rgba(255,255,255,0.12); }
.gfx-agenda-timer.is-low { color: #fca5a5; border-color: #ef4444; }
.gfx-agenda-time { font-size: 24px; font-weight: 700; color: var(--gfx-primary); margin-top: 26px; }
.gfx-agenda-title { font-size: 52px; font-weight: 800; line-height: 1.12; margin: 10px 0 8px; }
.gfx-agenda-speaker { font-size: 26px; font-weight: 600; color: var(--gfx-accent); margin-bottom: 14px; }
.gfx-agenda-blurb { font-size: 27px; line-height: 1.42; color: var(--gfx-muted); }

/* 7: Corner Bug */
.gfx-bug {
    position: absolute; display: flex; align-items: center; gap: 14px;
    padding: 12px 22px; border-radius: var(--gfx-radius);
    background: rgba(11, 18, 32, 0.86); box-shadow: 0 12px 32px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.12);
}
.gfx-bug.pos-top-right    { top: var(--gfx-pad-y); right: var(--gfx-pad-x); }
.gfx-bug.pos-top-left     { top: var(--gfx-pad-y); left: var(--gfx-pad-x); }
.gfx-bug.pos-bottom-right { bottom: var(--gfx-pad-y); right: var(--gfx-pad-x); }
.gfx-bug.pos-bottom-left  { bottom: var(--gfx-pad-y); left: var(--gfx-pad-x); }
.gfx-bug-label { font-size: 24px; font-weight: 800; letter-spacing: 0.04em; }
.gfx-bug-badge { background: #dc2626; color: #fff; font-size: 16px; font-weight: 900; letter-spacing: 0.08em; padding: 4px 11px; border-radius: 6px; text-transform: uppercase; }
.gfx-bug-clock { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--gfx-muted); padding-left: 8px; border-left: 1px solid rgba(255,255,255,0.18); }

/* 8: Countdown / Speaker Timer */
.gfx-timer-wrap { position: absolute; }
.gfx-timer-wrap.layout-corner { top: var(--gfx-pad-y); right: var(--gfx-pad-x); }
.gfx-timer-wrap.layout-bar    { bottom: var(--gfx-pad-y); left: 50%; transform: translateX(-50%); }
.gfx-timer-wrap.layout-card   { top: 50%; left: 50%; transform: translate(-50%, -50%); }
.gfx-timer-box {
    display: flex; align-items: center; gap: 24px; padding: 18px 34px;
    border-bottom: 5px solid var(--gfx-primary); position: relative; overflow: hidden;
}
.gfx-timer-wrap.layout-card .gfx-timer-box { flex-direction: column; gap: 12px; padding: 44px 72px; text-align: center; min-width: 540px; }
.gfx-timer-lbl { font-size: 22px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--gfx-accent); }
.gfx-timer-num { font-size: 56px; font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1; }
.gfx-timer-wrap.layout-card .gfx-timer-num { font-size: 132px; }
.gfx-timer-num.is-warn { color: #fbbf24; }
.gfx-timer-num.is-low  { color: #f87171; }
.gfx-timer-num.is-over { color: #ef4444; }
.gfx-timer-progress { width: 100%; height: 8px; background: rgba(255,255,255,0.12); border-radius: 99px; overflow: hidden; margin-top: 8px; }
.gfx-timer-progress-fill { height: 100%; background: #22c55e; transition: width 0.35s linear, background-color 0.25s ease; }
.gfx-timer-progress-fill.is-warn { background: #f59e0b; }
.gfx-timer-progress-fill.is-low  { background: #ef4444; }
.gfx-timer-progress-fill.is-over { background: #dc2626; }
@keyframes gfxMsgPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.gfx-timer-msg {
    margin-top: 10px; padding: 10px 22px; border-radius: 8px; background: rgba(245, 158, 11, 0.2);
    border: 1px solid #f59e0b; color: #fef3c7; font-size: 26px; font-weight: 800;
}
.gfx-timer-msg.is-replace {
    margin-top: 4px; padding: 18px 34px; font-size: 40px; line-height: 1.2; text-align: center; max-width: 1100px;
}
.gfx-timer-wrap.layout-card .gfx-timer-msg.is-replace { font-size: 68px; padding: 24px 42px; }
.gfx-timer-msg.is-flash { animation: gfxMsgPulse 0.85s ease-in-out infinite; }
.gfx-agenda-timer.is-warn { color: #fbbf24; border-color: #f59e0b; }
.gfx-agenda-timer.is-over { color: #fca5a5; border-color: #ef4444; background: rgba(239,68,68,0.22); }

/* 9: Scrolling Ticker Crawl */
@keyframes gfxTickerScroll {
    0%   { transform: translateX(0); }
    100% { transform: translateX(-50%); }
}
.gfx-ticker {
    position: absolute; left: var(--gfx-pad-x); right: var(--gfx-pad-x); bottom: 32px;
    height: 68px; display: flex; align-items: center; overflow: hidden;
    border-radius: var(--gfx-radius); background: var(--gfx-surface);
    box-shadow: 0 14px 36px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.12);
}
.gfx-ticker-tag {
    height: 100%; display: flex; align-items: center; padding: 0 28px;
    background: var(--gfx-primary); color: #04101b; font-size: 22px; font-weight: 900;
    letter-spacing: 0.08em; text-transform: uppercase; flex-shrink: 0; z-index: 2;
}
.gfx-ticker-viewport { flex: 1; overflow: hidden; white-space: nowrap; }
.gfx-ticker-track { display: inline-flex; align-items: center; white-space: nowrap; animation: gfxTickerScroll 24s linear infinite; font-size: 25px; font-weight: 600; }
.gfx-ticker-track span { padding: 0 26px; }
.gfx-ticker-sep { color: var(--gfx-accent); font-weight: 900; }

/* 10: Scoreboard / VS Bar */
.gfx-score-wrap { position: absolute; top: var(--gfx-pad-y); left: 50%; transform: translateX(-50%); }
.gfx-score-bar {
    display: flex; align-items: stretch; border-radius: var(--gfx-radius); overflow: hidden;
    background: var(--gfx-surface); box-shadow: 0 18px 48px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.14);
}
.gfx-score-team { display: flex; align-items: center; gap: 18px; padding: 14px 28px; min-width: 290px; }
.gfx-score-team.right { flex-direction: row-reverse; text-align: right; }
.gfx-score-swatch { width: 10px; align-self: stretch; border-radius: 4px; }
.gfx-score-name { font-size: 28px; font-weight: 800; letter-spacing: 0.02em; flex: 1; }
.gfx-score-val { font-size: 44px; font-weight: 900; font-variant-numeric: tabular-nums; background: rgba(255,255,255,0.08); padding: 4px 20px; border-radius: 8px; }
.gfx-score-mid { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 10px 26px; background: rgba(0,0,0,0.35); border-left: 1px solid rgba(255,255,255,0.1); border-right: 1px solid rgba(255,255,255,0.1); min-width: 150px; }
.gfx-score-period { font-size: 16px; font-weight: 800; color: var(--gfx-accent); text-transform: uppercase; letter-spacing: 0.08em; }
.gfx-score-clock { font-size: 30px; font-weight: 800; font-variant-numeric: tabular-nums; margin-top: 2px; }

/* 11: Full-Frame Slate (with optional translucent scrim) */
.gfx-slate {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center; padding: 90px 140px;
}
.gfx-slate-inner { position: relative; z-index: 2; max-width: 1320px; display: flex; flex-direction: column; align-items: center; gap: 22px; }
.gfx-slate-kicker { padding: 8px 24px; border-radius: 999px; background: var(--gfx-primary); color: #04101b; font-size: 22px; font-weight: 900; letter-spacing: 0.1em; text-transform: uppercase; }
.gfx-slate-title { font-size: 86px; font-weight: 900; line-height: 1.06; letter-spacing: -0.02em; }
.gfx-slate-sub   { font-size: 36px; font-weight: 500; color: var(--gfx-muted); line-height: 1.35; }
.gfx-slate-note  { font-size: 26px; font-weight: 700; color: var(--gfx-accent); margin-top: 10px; }

/* Linear Key Matte Output Mode (White silhouette on Black #000000) */
.gfx-stage-root.bg-keyMatte { background: #000000 !important; }
.gfx-stage-root.bg-keyMatte * {
    color: #ffffff !important;
    border-color: #ffffff !important;
    text-shadow: none !important;
    box-shadow: none !important;
}
.gfx-stage-root.bg-keyMatte .gfx-box,
.gfx-stage-root.bg-keyMatte .gfx-l3-clean,
.gfx-stage-root.bg-keyMatte .gfx-l3-pill,
.gfx-stage-root.bg-keyMatte .gfx-l3-split .gfx-main,
.gfx-stage-root.bg-keyMatte .gfx-l3-split .gfx-eyebrow,
.gfx-stage-root.bg-keyMatte .gfx-qa-card,
.gfx-stage-root.bg-keyMatte .gfx-side-panel,
.gfx-stage-root.bg-keyMatte .gfx-agenda-card,
.gfx-stage-root.bg-keyMatte .gfx-bug,
.gfx-stage-root.bg-keyMatte .gfx-ticker,
.gfx-stage-root.bg-keyMatte .gfx-score-bar {
    background: #ffffff !important;
    opacity: 1 !important;
}
.gfx-stage-root.bg-keyMatte img { filter: brightness(0) invert(1); }

/* Unified Position Preset Overrides */
.gfx-cue-transform[class*="gfx-pos-"] .gfx-l3-anchor,
.gfx-cue-transform[class*="gfx-pos-"] .gfx-qa-wrap,
.gfx-cue-transform[class*="gfx-pos-"] .gfx-bug,
.gfx-cue-transform[class*="gfx-pos-"] .gfx-timer-wrap,
.gfx-cue-transform[class*="gfx-pos-"] .gfx-score-wrap {
    top: auto; right: auto; bottom: auto; left: auto; transform: none;
}
.gfx-cue-transform.gfx-pos-top-left .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-top-left .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-top-left .gfx-bug,
.gfx-cue-transform.gfx-pos-top-left .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-top-left .gfx-score-wrap { top: var(--gfx-pad-y); left: var(--gfx-pad-x); }
.gfx-cue-transform.gfx-pos-top-center .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-top-center .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-top-center .gfx-bug,
.gfx-cue-transform.gfx-pos-top-center .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-top-center .gfx-score-wrap { top: var(--gfx-pad-y); left: 50%; transform: translateX(-50%); }
.gfx-cue-transform.gfx-pos-top-right .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-top-right .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-top-right .gfx-bug,
.gfx-cue-transform.gfx-pos-top-right .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-top-right .gfx-score-wrap { top: var(--gfx-pad-y); right: var(--gfx-pad-x); }

.gfx-cue-transform.gfx-pos-center-left .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-center-left .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-center-left .gfx-bug,
.gfx-cue-transform.gfx-pos-center-left .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-center-left .gfx-score-wrap { top: 50%; left: var(--gfx-pad-x); transform: translateY(-50%); }
.gfx-cue-transform.gfx-pos-center .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-center .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-center .gfx-bug,
.gfx-cue-transform.gfx-pos-center .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-center .gfx-score-wrap { top: 50%; left: 50%; transform: translate(-50%, -50%); }
.gfx-cue-transform.gfx-pos-center-right .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-center-right .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-center-right .gfx-bug,
.gfx-cue-transform.gfx-pos-center-right .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-center-right .gfx-score-wrap { top: 50%; right: var(--gfx-pad-x); transform: translateY(-50%); }

.gfx-cue-transform.gfx-pos-bottom-left .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-bottom-left .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-bottom-left .gfx-bug,
.gfx-cue-transform.gfx-pos-bottom-left .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-bottom-left .gfx-score-wrap { bottom: var(--gfx-pad-y); left: var(--gfx-pad-x); }
.gfx-cue-transform.gfx-pos-bottom-center .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-bottom-center .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-bottom-center .gfx-bug,
.gfx-cue-transform.gfx-pos-bottom-center .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-bottom-center .gfx-score-wrap { bottom: var(--gfx-pad-y); left: 50%; transform: translateX(-50%); }
.gfx-cue-transform.gfx-pos-bottom-right .gfx-l3-anchor,
.gfx-cue-transform.gfx-pos-bottom-right .gfx-qa-wrap,
.gfx-cue-transform.gfx-pos-bottom-right .gfx-bug,
.gfx-cue-transform.gfx-pos-bottom-right .gfx-timer-wrap,
.gfx-cue-transform.gfx-pos-bottom-right .gfx-score-wrap { bottom: var(--gfx-pad-y); right: var(--gfx-pad-x); }

/* Side Panel Position Overrides */
.gfx-cue-transform.gfx-pos-top-left .gfx-side-panel,
.gfx-cue-transform.gfx-pos-center-left .gfx-side-panel,
.gfx-cue-transform.gfx-pos-bottom-left .gfx-side-panel { left: var(--gfx-pad-x); right: auto; transform: none; }
.gfx-cue-transform.gfx-pos-top-center .gfx-side-panel,
.gfx-cue-transform.gfx-pos-center .gfx-side-panel,
.gfx-cue-transform.gfx-pos-bottom-center .gfx-side-panel { left: 50%; right: auto; transform: translateX(-50%); }
.gfx-cue-transform.gfx-pos-top-right .gfx-side-panel,
.gfx-cue-transform.gfx-pos-center-right .gfx-side-panel,
.gfx-cue-transform.gfx-pos-bottom-right .gfx-side-panel { right: var(--gfx-pad-x); left: auto; transform: none; }

/* Agenda Position Overrides */
.gfx-cue-transform[class*="gfx-pos-top"] .gfx-agenda-pos { align-items: flex-start; }
.gfx-cue-transform[class*="gfx-pos-center"] .gfx-agenda-pos { align-items: center; }
.gfx-cue-transform[class*="gfx-pos-bottom"] .gfx-agenda-pos { align-items: flex-end; }
.gfx-cue-transform[class*="-left"] .gfx-agenda-pos { justify-content: flex-start; }
.gfx-cue-transform.gfx-pos-top-center .gfx-agenda-pos,
.gfx-cue-transform.gfx-pos-center .gfx-agenda-pos,
.gfx-cue-transform.gfx-pos-bottom-center .gfx-agenda-pos { justify-content: center; }
.gfx-cue-transform[class*="-right"] .gfx-agenda-pos { justify-content: flex-end; }

/* Ticker Position Overrides */
.gfx-cue-transform[class*="gfx-pos-top"] .gfx-ticker { top: var(--gfx-pad-y); bottom: auto; transform: none; }
.gfx-cue-transform[class*="gfx-pos-center"] .gfx-ticker { top: 50%; bottom: auto; transform: translateY(-50%); }
.gfx-cue-transform[class*="gfx-pos-bottom"] .gfx-ticker { bottom: 32px; top: auto; transform: none; }
`;

export const GFX_TEMPLATES = [
    {
        id: "lower-third-clean",
        name: "Broadcast Lower Third",
        category: "Lower Thirds",
        badge: "Static / Dynamic",
        defaultChannel: "main",
        defaultMode: "hybrid",
        defaultUpdateMode: "full",
        defaultAnimIn: "slide-left",
        defaultAnimOut: "slide-left",
        supportsList: true,
        listLabel: "Speaker List",
        listFields: [
            { key: "title", label: "Name" },
            { key: "subtitle", label: "Title / Role" }
        ],
        fields: [
            { key: "title", label: "Primary Title", type: "text" },
            { key: "subtitle", label: "Subtitle / Role", type: "text" }
        ],
        defaults: { title: "Alex Rivera", subtitle: "Keynote Speaker", position: "bottom-left" },
        render(f, theme) {
            const pos = escapeHtml(f.position || "bottom-left");
            return `
                <div class="gfx-l3-anchor pos-${pos}">
                    <div class="gfx-l3-clean">
                        <div class="gfx-bar"></div>
                        ${logoImgHtml(theme)}
                        <div>
                            <div class="gfx-title" data-gfx-field="title">${escapeHtml(f.title)}</div>
                            ${f.subtitle ? `<div class="gfx-sub" data-gfx-field="subtitle">${escapeHtml(f.subtitle)}</div>` : ""}
                        </div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "lower-third-pill",
        name: "Floating Glass Pill",
        category: "Lower Thirds",
        badge: "Static / Dynamic",
        defaultChannel: "main",
        defaultMode: "hybrid",
        defaultUpdateMode: "full",
        defaultAnimIn: "slide-up",
        defaultAnimOut: "slide-up",
        supportsList: true,
        listLabel: "Speaker List",
        listFields: [
            { key: "title", label: "Name" },
            { key: "subtitle", label: "Title / Handle" }
        ],
        fields: [
            { key: "title", label: "Name", type: "text" },
            { key: "subtitle", label: "Subtitle", type: "text" }
        ],
        defaults: { title: "Jordan Patel", subtitle: "@jordan · Panelist", position: "bottom-center" },
        render(f, theme) {
            const pos = escapeHtml(f.position || "bottom-center");
            return `
                <div class="gfx-l3-anchor pos-${pos}">
                    <div class="gfx-l3-pill">
                        <span class="gfx-pill-dot"></span>
                        ${logoImgHtml(theme)}
                        <div>
                            <div class="gfx-title" data-gfx-field="title">${escapeHtml(f.title)}</div>
                            ${f.subtitle ? `<div class="gfx-sub" data-gfx-field="subtitle">${escapeHtml(f.subtitle)}</div>` : ""}
                        </div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "lower-third-split",
        name: "Two-Tone Split Tag",
        category: "Lower Thirds",
        badge: "Static / Dynamic",
        defaultChannel: "main",
        defaultMode: "hybrid",
        defaultUpdateMode: "full",
        defaultAnimIn: "wipe",
        defaultAnimOut: "fade",
        supportsList: true,
        listLabel: "Speaker List",
        listFields: [
            { key: "tag", label: "Tag" },
            { key: "title", label: "Name" },
            { key: "subtitle", label: "Role" }
        ],
        fields: [
            { key: "tag", label: "Category / Eyebrow Tag", type: "text" },
            { key: "title", label: "Name", type: "text" },
            { key: "subtitle", label: "Role / Organization", type: "text" }
        ],
        defaults: { tag: "INTERVIEW", title: "Samira Khan", subtitle: "Director of Operations", position: "bottom-left" },
        render(f) {
            const pos = escapeHtml(f.position || "bottom-left");
            return `
                <div class="gfx-l3-anchor pos-${pos}">
                    <div class="gfx-l3-split">
                        ${f.tag ? `<div class="gfx-eyebrow" data-gfx-field="tag">${escapeHtml(f.tag)}</div>` : ""}
                        <div class="gfx-main">
                            <div class="gfx-title" data-gfx-field="title">${escapeHtml(f.title)}</div>
                            ${f.subtitle ? `<div class="gfx-sub" data-gfx-field="subtitle">${escapeHtml(f.subtitle)}</div>` : ""}
                        </div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "qa-card",
        name: "Q&A Question Card",
        category: "Cards & Overlays",
        badge: "Partial Refresh",
        defaultChannel: "main",
        defaultMode: "hybrid",
        defaultUpdateMode: "partial",
        defaultAnimIn: "slide-up",
        defaultAnimOut: "slide-up",
        supportsList: true,
        listLabel: "Q&A Queue",
        listFields: [
            { key: "author", label: "Asker Name" },
            { key: "role", label: "Role / Handle" },
            { key: "question", label: "Question" }
        ],
        fields: [
            { key: "tag", label: "Card Tag", type: "text" },
            { key: "author", label: "Asker Name", type: "text" },
            { key: "role", label: "Role / City", type: "text" },
            { key: "question", label: "Question Text", type: "textarea" },
            { key: "cardOpacity", label: "Card Opacity (%)", type: "range", min: 50, max: 100 }
        ],
        defaults: {
            tag: "AUDIENCE Q&A",
            author: "Jamie Chen",
            role: "Sydney · #ATEMPROG",
            question: "How cleanly does switching between Media Pool stills and live graphics work mid-show?",
            cardOpacity: 92,
            position: "bottom-center"
        },
        render(f, theme) {
            const pos = escapeHtml(f.position || "bottom-center");
            const op = Math.max(0.4, Math.min(1, (Number(f.cardOpacity ?? 92) || 92) / 100));
            return `
                <div class="gfx-qa-wrap pos-${pos}">
                    <div class="gfx-qa-card gfx-box" style="background:${escapeHtml(theme.surface || "#0b1220")}; opacity:${op};">
                        <div class="gfx-qa-head">
                            <div>
                                <span class="gfx-qa-author" data-gfx-field="author">${escapeHtml(f.author)}</span>
                                ${f.role ? `<span class="gfx-qa-role" data-gfx-field="role">${escapeHtml(f.role)}</span>` : ""}
                            </div>
                            <span class="gfx-qa-tag" data-gfx-field="tag">${escapeHtml(f.tag || "Q&A")}</span>
                        </div>
                        <div class="gfx-qa-body" data-gfx-field="question">${escapeHtml(f.question)}</div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "side-panel",
        name: "OTS Side Panel",
        category: "Cards & Overlays",
        badge: "Non-Full-Frame",
        defaultChannel: "main",
        defaultMode: "hybrid",
        defaultUpdateMode: "partial",
        defaultAnimIn: "slide-right",
        defaultAnimOut: "slide-right",
        supportsList: true,
        listLabel: "Panel Slides",
        listFields: [
            { key: "tag", label: "Tag" },
            { key: "heading", label: "Heading" },
            { key: "body", label: "Bullet / Body" }
        ],
        fields: [
            { key: "tag", label: "Badge / Tag", type: "text" },
            { key: "heading", label: "Heading", type: "text" },
            { key: "body", label: "Bullet Points / Details", type: "textarea" },
            { key: "footer", label: "Footer Note", type: "text" },
            { key: "cardOpacity", label: "Panel Opacity (%)", type: "range", min: 55, max: 100 }
        ],
        defaults: {
            tag: "KEY TAKEAWAYS",
            heading: "Studio Signal Flow",
            body: "• Camera 1 stays clean on left\n• OTS panel updates live\n• Zero hardware re-patching",
            footer: "ATEM-PROG Broadcast Suite",
            side: "right",
            cardOpacity: 90
        },
        render(f, theme) {
            const side = f.side === "left" ? "left" : "right";
            const op = Math.max(0.45, Math.min(1, (Number(f.cardOpacity ?? 90) || 90) / 100));
            return `
                <div class="gfx-side-panel side-${side} gfx-box" style="background:${escapeHtml(theme.surface || "#0b1220")}; opacity:${op};">
                    <div>
                        ${f.tag ? `<span class="gfx-side-tag" data-gfx-field="tag">${escapeHtml(f.tag)}</span>` : ""}
                        <div class="gfx-side-heading" data-gfx-field="heading">${escapeHtml(f.heading)}</div>
                        <div class="gfx-side-body" data-gfx-field="body">${escapeHtml(f.body)}</div>
                    </div>
                    <div style="display:flex; align-items:center; justify-content:space-between; padding-top:18px; border-top:1px solid rgba(255,255,255,0.12);">
                        <span style="font-size:20px; font-weight:600; color:var(--gfx-muted);" data-gfx-field="footer">${escapeHtml(f.footer)}</span>
                        ${logoImgHtml(theme)}
                    </div>
                </div>
            `;
        }
    },
    {
        id: "agenda-overlay",
        name: "Floating Agenda + Countdown",
        category: "Cards & Overlays",
        badge: "Mixed Data · Live Cam",
        defaultChannel: "main",
        defaultMode: "dynamic",
        defaultUpdateMode: "partial",
        defaultAnimIn: "fade",
        defaultAnimOut: "fade",
        supportsList: true,
        hasTimer: true,
        hasCycle: true,
        listLabel: "Upcoming Sessions",
        listFields: [
            { key: "time", label: "Time" },
            { key: "title", label: "Session Title" },
            { key: "speaker", label: "Speaker" },
            { key: "blurb", label: "Session Blurb" }
        ],
        fields: [
            { key: "header", label: "Header Label", type: "text" },
            { key: "time", label: "Session Time", type: "text" },
            { key: "title", label: "Session Title", type: "text" },
            { key: "speaker", label: "Speaker / Host", type: "text" },
            { key: "blurb", label: "Session Blurb", type: "textarea" },
            { key: "backdropOpacity", label: "Camera Dim Behind (%)", type: "range", min: 0, max: 85 },
            { key: "cardOpacity", label: "Card Opacity (%)", type: "range", min: 60, max: 100 }
        ],
        defaults: {
            header: "UP NEXT",
            time: "10:00 AM",
            title: "Opening Keynote",
            speaker: "Alex Rivera",
            blurb: "Live audience camera remains visible behind this card.",
            position: "center",
            backdropOpacity: 30,
            cardOpacity: 90
        },
        render(f, theme) {
            const pos = escapeHtml(f.position || "center");
            const bgDim = Math.max(0, Math.min(0.9, (Number(f.backdropOpacity ?? 30) || 0) / 100));
            const cardOp = Math.max(0.5, Math.min(1, (Number(f.cardOpacity ?? 90) || 90) / 100));
            return `
                ${bgDim > 0 ? `<div class="gfx-agenda-scrim" style="opacity:${bgDim};"></div>` : ""}
                <div class="gfx-agenda-pos pos-${pos}">
                    <div class="gfx-agenda-card gfx-box" style="background:${escapeHtml(theme.surface || "#0b1220")}; opacity:${cardOp};">
                        <div class="gfx-agenda-top">
                            <div style="display:flex; align-items:center; gap:16px;">
                                ${logoImgHtml(theme)}
                                <span class="gfx-agenda-kicker" data-gfx-field="header">${escapeHtml(f.header || "UP NEXT")}</span>
                            </div>
                            <div class="gfx-agenda-timer ${f._timerOver ? "is-over" : (f._timerLow ? "is-low" : (f._timerWarn ? "is-warn" : ""))}" data-gfx-field="_timerDisplay">${escapeHtml(f._timerDisplay || "05:00")}</div>
                        </div>
                        <div class="gfx-agenda-time" data-gfx-field="time">${escapeHtml(f.time)}</div>
                        <div class="gfx-agenda-title" data-gfx-field="title">${escapeHtml(f.title)}</div>
                        ${f.speaker ? `<div class="gfx-agenda-speaker" data-gfx-field="speaker">${escapeHtml(f.speaker)}</div>` : ""}
                        ${f.blurb ? `<div class="gfx-agenda-blurb" data-gfx-field="blurb">${escapeHtml(f.blurb)}</div>` : ""}
                    </div>
                </div>
            `;
        }
    },
    {
        id: "corner-bug",
        name: "Corner Bug / Live Tag",
        category: "Bugs & Data",
        badge: "Channel: Bug",
        defaultChannel: "bug",
        defaultMode: "hybrid",
        defaultUpdateMode: "partial",
        defaultAnimIn: "fade",
        defaultAnimOut: "fade",
        supportsList: false,
        fields: [
            { key: "label", label: "Brand / Channel Name", type: "text" },
            { key: "badgeText", label: "Badge Text (blank to hide)", type: "text" },
            { key: "showClock", label: "Show Clock", type: "checkbox" }
        ],
        defaults: { label: "ATEM-PROG", badgeText: "LIVE", showClock: false, position: "top-right" },
        render(f, theme) {
            const pos = escapeHtml(f.position || "top-right");
            const showClk = !!f.showClock;
            return `
                <div class="gfx-bug pos-${pos}">
                    ${logoImgHtml(theme)}
                    ${f.label ? `<span class="gfx-bug-label" data-gfx-field="label">${escapeHtml(f.label)}</span>` : ""}
                    ${f.badgeText ? `<span class="gfx-bug-badge" data-gfx-field="badgeText">${escapeHtml(f.badgeText)}</span>` : ""}
                    ${showClk ? `<span class="gfx-bug-clock" data-gfx-field="_clock">${escapeHtml(formatClockNow(false))}</span>` : ""}
                </div>
            `;
        }
    },
    {
        id: "countdown-timer",
        name: "Countdown / Speaker Timer",
        category: "Bugs & Data",
        badge: "Dynamic · List",
        defaultChannel: "bug",
        defaultMode: "dynamic",
        defaultUpdateMode: "partial",
        defaultAnimIn: "scale-pop",
        defaultAnimOut: "fade",
        supportsList: true,
        hasTimer: true,
        listLabel: "Timer Segments",
        listFields: [
            { key: "label", label: "Segment Name" },
            { key: "duration", label: "Duration (HH:MM:SS)" },
            { key: "startTime", label: "Start (HH:MM)" },
            { key: "endTime", label: "End (HH:MM)" }
        ],
        fields: [
            { key: "label", label: "Timer Label", type: "text" },
            { key: "layout", label: "Timer Style", type: "select", options: ["corner", "bar", "card"] },
            { key: "showProgress", label: "Show Progress Bar", type: "checkbox" }
        ],
        defaults: { label: "SPEAKER TIME", layout: "card", showProgress: true, durationSec: 300 },
        render(f) {
            const layout = escapeHtml(f.layout || "card");
            const statusCls = f._timerOver ? "is-over" : (f._timerLow ? "is-low" : (f._timerWarn ? "is-warn" : ""));
            const pct = Math.max(0, Math.min(100, Number(f._timerProgressPct ?? 100)));
            const showMsg = !!f._timerMessageVisible && !!f._timerMessage;
            const replaceTimer = showMsg && !!f._timerMessageReplace;
            const isClock = f._timerMode === "clock";
            const showProg = !isClock && f.showProgress !== false && f._timerShowProgress !== false;
            return `
                <div class="gfx-timer-wrap layout-${layout}">
                    <div class="gfx-timer-box gfx-box">
                        <div class="gfx-timer-lbl" data-gfx-field="label">${escapeHtml(f.label || "TIMER")}</div>
                        <div class="gfx-timer-num ${statusCls}" data-gfx-field="_timerDisplay" style="display:${replaceTimer ? "none" : ""};">${escapeHtml(f._timerDisplay || "05:00")}</div>
                        ${showProg ? `
                            <div class="gfx-timer-progress" style="display:${replaceTimer ? "none" : ""};">
                                <div class="gfx-timer-progress-fill ${statusCls}" style="width:${pct}%;"></div>
                            </div>
                        ` : ""}
                        <div class="gfx-timer-msg ${f._timerMessageFlash ? "is-flash" : ""} ${replaceTimer ? "is-replace" : ""}" data-gfx-field="_timerMessage" style="display:${showMsg ? "block" : "none"};">${escapeHtml(f._timerMessage || "")}</div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "ticker-crawl",
        name: "Scrolling News Ticker",
        category: "Bugs & Data",
        badge: "Dynamic · Loop",
        defaultChannel: "ticker",
        defaultMode: "dynamic",
        defaultUpdateMode: "partial",
        defaultAnimIn: "slide-up",
        defaultAnimOut: "slide-up",
        supportsList: true,
        listLabel: "Headlines",
        listFields: [
            { key: "text", label: "Headline / Notice" }
        ],
        fields: [
            { key: "tag", label: "Left Badge", type: "text" },
            { key: "text", label: "Fallback Headline (when list empty)", type: "text" }
        ],
        defaults: { tag: "UPDATES", text: "Welcome to our live broadcast • Submit questions with #ATEMPROG" },
        render(f, _theme, runtime = {}) {
            const cueItems = Array.isArray(runtime?.items) && runtime.items.length
                ? runtime.items.map(it => it.text).filter(Boolean)
                : [f.text].filter(Boolean);
            const strip = cueItems.map(t => `<span>${escapeHtml(t)}</span><span class="gfx-ticker-sep">•</span>`).join("");
            return `
                <div class="gfx-ticker">
                    <div class="gfx-ticker-tag" data-gfx-field="tag">${escapeHtml(f.tag || "INFO")}</div>
                    <div class="gfx-ticker-viewport">
                        <div class="gfx-ticker-track">${strip}${strip}</div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "scoreboard-bar",
        name: "Scoreboard / VS Bug",
        category: "Bugs & Data",
        badge: "Dynamic · Partial",
        defaultChannel: "main",
        defaultMode: "dynamic",
        defaultUpdateMode: "partial",
        defaultAnimIn: "slide-up",
        defaultAnimOut: "fade",
        supportsList: true,
        hasTimer: true,
        listLabel: "Match Presets",
        listFields: [
            { key: "teamA", label: "Home Team" },
            { key: "teamB", label: "Away Team" },
            { key: "period", label: "Period" }
        ],
        fields: [
            { key: "teamA", label: "Home Team", type: "text" },
            { key: "scoreA", label: "Home Score", type: "number" },
            { key: "colorA", label: "Home Color", type: "color" },
            { key: "teamB", label: "Away Team", type: "text" },
            { key: "scoreB", label: "Away Score", type: "number" },
            { key: "colorB", label: "Away Color", type: "color" },
            { key: "period", label: "Period / Half", type: "text" }
        ],
        defaults: {
            teamA: "HOME", scoreA: 0, colorA: "#0ea5e9",
            teamB: "AWAY", scoreB: 0, colorB: "#ef4444",
            period: "1ST HALF"
        },
        render(f) {
            return `
                <div class="gfx-score-wrap">
                    <div class="gfx-score-bar">
                        <div class="gfx-score-team">
                            <div class="gfx-score-swatch" style="background:${escapeHtml(f.colorA || "#0ea5e9")};"></div>
                            <span class="gfx-score-name" data-gfx-field="teamA">${escapeHtml(f.teamA)}</span>
                            <span class="gfx-score-val" data-gfx-field="scoreA">${escapeHtml(f.scoreA ?? 0)}</span>
                        </div>
                        <div class="gfx-score-mid">
                            <span class="gfx-score-period" data-gfx-field="period">${escapeHtml(f.period)}</span>
                            <span class="gfx-score-clock" data-gfx-field="_timerDisplay">${escapeHtml(f._timerDisplay || "00:00")}</span>
                        </div>
                        <div class="gfx-score-team right">
                            <div class="gfx-score-swatch" style="background:${escapeHtml(f.colorB || "#ef4444")};"></div>
                            <span class="gfx-score-name" data-gfx-field="teamB">${escapeHtml(f.teamB)}</span>
                            <span class="gfx-score-val" data-gfx-field="scoreB">${escapeHtml(f.scoreB ?? 0)}</span>
                        </div>
                    </div>
                </div>
            `;
        }
    },
    {
        id: "fullscreen-slate",
        name: "Full-Frame / Scrim Slate",
        category: "Full-Screen",
        badge: "Static / Scrim",
        defaultChannel: "main",
        defaultMode: "static",
        defaultUpdateMode: "full",
        defaultAnimIn: "fade",
        defaultAnimOut: "fade",
        supportsList: true,
        listLabel: "Slate List",
        listFields: [
            { key: "kicker", label: "Kicker" },
            { key: "title", label: "Title" },
            { key: "subtitle", label: "Subtitle" }
        ],
        fields: [
            { key: "kicker", label: "Top Pill", type: "text" },
            { key: "title", label: "Main Title", type: "text" },
            { key: "subtitle", label: "Subtitle", type: "textarea" },
            { key: "note", label: "Bottom Accent Note", type: "text" },
            { key: "backdropOpacity", label: "Background Opacity (% — <100 lets camera show)", type: "range", min: 40, max: 100 }
        ],
        defaults: {
            kicker: "STARTING SOON",
            title: "Welcome to Today's Broadcast",
            subtitle: "We will begin shortly. Thank you for tuning in.",
            note: "Please stay seated — stream is live",
            backdropOpacity: 96
        },
        render(f, theme) {
            const bgOp = Math.max(0.35, Math.min(1, (Number(f.backdropOpacity ?? 96) || 96) / 100));
            return `
                <div class="gfx-slate">
                    <div class="gfx-agenda-scrim" style="background:${escapeHtml(theme.surface || "#0b1220")}; opacity:${bgOp};"></div>
                    <div class="gfx-slate-inner">
                        ${logoImgHtml(theme)}
                        ${f.kicker ? `<div class="gfx-slate-kicker" data-gfx-field="kicker">${escapeHtml(f.kicker)}</div>` : ""}
                        <div class="gfx-slate-title" data-gfx-field="title">${escapeHtml(f.title)}</div>
                        ${f.subtitle ? `<div class="gfx-slate-sub" data-gfx-field="subtitle">${escapeHtml(f.subtitle)}</div>` : ""}
                        ${f.note ? `<div class="gfx-slate-note" data-gfx-field="note">${escapeHtml(f.note)}</div>` : ""}
                    </div>
                </div>
            `;
        }
    }
];

export function getBuiltinTemplate(id) {
    return GFX_TEMPLATES.find(t => t.id === id) || GFX_TEMPLATES[0];
}

export function getAllTemplates(customTemplates = []) {
    return [...GFX_TEMPLATES, ...(Array.isArray(customTemplates) ? customTemplates : [])];
}

export function sanitizeCustomHtml(html) {
    const raw = String(html || "");
    if (typeof DOMParser !== "undefined") {
        try {
            const doc = new DOMParser().parseFromString(raw, "text/html");
            doc.querySelectorAll("script, iframe, object, embed, link, meta, base, form, foreignObject").forEach(el => el.remove());
            const urlAttrs = new Set(["href", "src", "xlink:href", "action", "formaction", "poster"]);
            doc.body.querySelectorAll("*").forEach(el => {
                for (const attr of Array.from(el.attributes)) {
                    const name = attr.name.toLowerCase();
                    const val = String(attr.value || "").replace(/[\u0000-\u0020]+/g, "").toLowerCase();
                    if (name.startsWith("on") || name === "srcdoc") {
                        el.removeAttribute(attr.name);
                        continue;
                    }
                    if (urlAttrs.has(name) && (/^(javascript|vbscript):/i.test(val) || /^data:(?!image\/(png|jpeg|jpg|gif|webp);)/i.test(val))) {
                        el.removeAttribute(attr.name);
                    }
                }
            });
            return doc.body.innerHTML;
        } catch {}
    }
    let cleaned = raw;
    let prev = "";
    while (cleaned !== prev) {
        prev = cleaned;
        cleaned = cleaned
            .replace(/<script[\s\S]*?>[\s\S]*?<\/script\s*>/gi, "")
            .replace(/<\/?(?:script|iframe|object|embed|link|meta|base|form|foreignObject)\b[^>]*>/gi, "")
            .replace(/([\s/"'=])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "$1")
            .replace(/\b(?:javascript|vbscript)\s*:/gi, "blocked:");
    }
    return cleaned;
}

export function canPrebakeCue(cue, tpl = null) {
    const resolvedTpl = tpl || (cue?.templateId ? getBuiltinTemplate(cue.templateId) : null);
    const tplId = resolvedTpl?.id || cue?.templateId || "";
    if (tplId === "countdown-timer") {
        return { allowed: false, reason: "Live timers cannot be pre-baked as static stills." };
    }
    if (tplId === "ticker-crawl") {
        return { allowed: false, reason: "Scrolling tickers require Webpage Dynamic output and cannot be pre-baked." };
    }
    if (tplId === "scoreboard-bar") {
        return { allowed: false, reason: "Live scoreboards with match clocks cannot be pre-baked." };
    }
    if (tplId === "corner-bug" && cue?.fields?.showClock === true) {
        return { allowed: false, reason: "Corner bugs with a live clock cannot be pre-baked." };
    }
    const isBuiltin = GFX_TEMPLATES.some(b => b.id === tplId);
    if (!isBuiltin && resolvedTpl?.hasTimer) {
        return { allowed: false, reason: "Templates with a live timer cannot be pre-baked." };
    }

    const hasDynamicToken = (str) => /\{\{\s*(?:feed\.[a-zA-Z0-9_.\-]+|_clock|_timerDisplay)\s*\}\}/.test(String(str || ""));
    const fieldsMatch = Object.values(cue?.fields || {}).some(hasDynamicToken);
    const bindingsMatch = Object.values(cue?.fieldBindings || {}).some(v => String(v || "").trim().length > 0);
    const itemsMatch = Array.isArray(cue?.items) && cue.items.some(it => it && Object.values(it).some(hasDynamicToken));
    const tplHtmlMatch = hasDynamicToken(resolvedTpl?.html) || (Array.isArray(resolvedTpl?.elements) && resolvedTpl.elements.some(el => el?.kind === "timer" || hasDynamicToken(el?.text)));

    if (fieldsMatch || bindingsMatch || itemsMatch || tplHtmlMatch) {
        return { allowed: false, reason: "Cues bound to live data feeds, clocks, or timers cannot be pre-baked." };
    }
    return { allowed: true, reason: "" };
}

export function extractTemplateFields(tpl) {
    const tokens = new Set();
    const runtimeMeta = new Map();
    let hasTimer = false;
    const scanText = (str) => {
        String(str || "").replace(/\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g, (_, tok) => {
            if (tok === "_timerDisplay") hasTimer = true;
            if (!tok.startsWith("feed.") && !tok.startsWith("_") && tok !== "logo") {
                tokens.add(tok);
            }
        });
    };
    if (tpl?.kind === "html") {
        scanText(tpl.html);
    } else {
        (tpl?.elements || []).forEach(el => {
            if (el.kind === "timer") hasTimer = true;
            if (el.fieldKey && !el.fieldKey.startsWith("_")) {
                tokens.add(el.fieldKey);
                runtimeMeta.set(el.fieldKey, el);
            }
            scanText(el.text);
        });
    }
    const fields = [...tokens].map(k => {
        const meta = runtimeMeta.get(k);
        return {
        key: k,
        label: meta?.runtimeName || k.replace(/([A-Z])/g, " $1").replace(/[_-]+/g, " ").replace(/^\w/, c => c.toUpperCase()),
        type: meta?.fieldType || "text",
        runtime: meta ? meta.runtime !== false : true,
        showInOperate: meta?.showInOperate !== false
        };
    });
    const existingDefaults = tpl?.defaults || {};
    const defaults = {};
    fields.forEach(fd => {
        defaults[fd.key] = existingDefaults[fd.key] !== undefined
            ? existingDefaults[fd.key]
            : (runtimeMeta.get(fd.key)?.kind === "image" ? "" : fd.label);
    });
    const listFields = fields.filter(fd => fd.runtime !== false).map(fd => ({ key: fd.key, label: fd.label }));
    return { fields, defaults, listFields, hasTimer };
}

function buildElementStyleString(el) {
    const x = Number(el.x || 0), y = Number(el.y || 0), w = Number(el.w || 30), h = Number(el.h || 10);
    const radius = el.shapeType === "circle" ? "50%" : el.shapeType === "pill" ? "999px" : `${Number(el.radius ?? 0)}px`;
    const bgVal = el.bgGradient || el.bg || "";
    const borderCss = Number(el.borderWidth) > 0 ? `${Number(el.borderWidth)}px solid ${escapeHtml(el.borderColor || "rgba(255,255,255,0.2)")}` : "";
    return [
        `position:absolute`, `left:${x}%`, `top:${y}%`, `width:${w}%`, `height:${h}%`,
        Number(el.rotation || 0) ? `transform:rotate(${Number(el.rotation)}deg)` : "",
        el.shadowBlur ? `box-shadow:0 ${Math.max(1, Number(el.shadowBlur) / 4)}px ${Number(el.shadowBlur)}px rgba(0,0,0,.45)` : "",
        el.cropInset ? `clip-path:inset(${Number(el.cropInset)}%)` : "",
        bgVal ? `background:${escapeHtml(bgVal)}` : "",
        el.color ? `color:${escapeHtml(el.color)}` : "",
        el.fontSize ? `font-size:${Number(el.fontSize)}px` : "",
        el.fontFamily ? `font-family:${escapeHtml(el.fontFamily)}` : "",
        el.fontWeight ? `font-weight:${escapeHtml(el.fontWeight)}` : "",
        el.textAlign ? `text-align:${escapeHtml(el.textAlign)}` : "",
        el.uppercase ? `text-transform:uppercase` : "",
        el.wrap === false ? `white-space:nowrap` : `white-space:normal`,
        el.shrinkToFit ? `font-stretch:condensed;overflow:hidden` : "",
        el.autoSize ? `width:max-content;height:max-content;min-width:1px;min-height:1px` : "",
        el.continuousAnimation === "scroll-left" ? `animation:gfx-scroll-left 12s linear infinite` : el.continuousAnimation === "pulse" ? `animation:gfx-pulse 1.8s ease-in-out infinite` : "",
        `display:flex`, `align-items:center`,
        el.textAlign === "center" ? "justify-content:center" : el.textAlign === "right" ? "justify-content:flex-end" : "justify-content:flex-start",
        `border-radius:${radius}`,
        borderCss ? `border:${borderCss}` : "",
        el.opacity !== undefined && Number(el.opacity) < 1 ? `opacity:${Number(el.opacity)}` : "",
        el.padding ? `padding:${escapeHtml(el.padding)}` : "",
        el.style ? escapeHtml(String(el.style).replace(/[<>]/g, "")) : ""
    ].filter(Boolean).join("; ");
}

function renderCustomVisualTemplate(tpl, f, theme) {
    const els = Array.isArray(tpl.elements) ? tpl.elements : [];
    const fonts = els.filter(el => el.fontName && el.fontDataUrl).map(el =>
        `@font-face{font-family:'${escapeHtml(el.fontName)}';src:url('${escapeHtml(el.fontDataUrl)}') format('woff2');font-display:swap;}`
    ).join("");
    return `${fonts ? `<style>${fonts}</style>` : ""}${els.filter(el => el.visible !== false).map(el => {
        const st = buildElementStyleString(el);

        if (el.kind === "shape") return `<div style="${st}"></div>`;
        if (el.kind === "image") {
            const src = f[el.fieldKey] || theme?.logoDataUrl || el.src || "";
            return src ? `<img src="${escapeHtml(src)}" alt="" style="${st};object-fit:${el.objectFit === "cover" ? "cover" : "contain"};" />` : "";
        }
        if (el.kind === "timer") {
            const statusCls = f._timerOver ? "is-over" : (f._timerLow ? "is-low" : (f._timerWarn ? "is-warn" : ""));
            return `<div class="${statusCls}" style="${st};font-variant-numeric:tabular-nums;" data-gfx-field="_timerDisplay">${escapeHtml(f._timerDisplay || "05:00")}</div>`;
        }
        const rawText = escapeHtml(String(el.text || "")).replace(/\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g, (_, k) => escapeHtml(f[k] ?? ""));
        const fAttr = el.fieldKey ? `data-gfx-field="${escapeHtml(el.fieldKey)}"` : "";
        return `<div style="${st}" ${fAttr}>${rawText}</div>`;
    }).join("")}`;
}

export function convertVisualTemplateToHtml(tpl) {
    const els = Array.isArray(tpl?.elements) ? tpl.elements : [];
    const lines = [`<div class="custom-root">`];
    const cssLines = [`.custom-root { position: absolute; inset: 0; font-family: var(--gfx-font); }`];

    els.forEach((el, idx) => {
        const cls = `el-${idx + 1}`;
        const st = buildElementStyleString(el);
        cssLines.push(`.${cls} { ${st}; }`);
        if (el.kind === "shape") {
            lines.push(`  <div class="${cls}"></div>`);
        } else if (el.kind === "image") {
            lines.push(`  <img class="${cls}" src="{{logo}}" alt="" style="object-fit:contain;" />`);
        } else if (el.kind === "timer") {
            lines.push(`  <div class="${cls}" data-gfx-field="_timerDisplay">{{_timerDisplay}}</div>`);
        } else {
            const fAttr = el.fieldKey ? ` data-gfx-field="${escapeHtml(el.fieldKey)}"` : "";
            lines.push(`  <div class="${cls}"${fAttr}>${escapeHtml(el.text || "")}</div>`);
        }
    });
    lines.push(`</div>`);
    return { html: lines.join("\n"), css: cssLines.join("\n") };
}

function renderCustomHtmlTemplate(tpl, f, theme) {
    let css = String(tpl.css || "");
    while (/<\/style/i.test(css)) css = css.replace(/<\/style/gi, "");
    const safeHtml = sanitizeCustomHtml(tpl.html || "").replace(/\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g, (_, k) => {
        if (k === "logo") return escapeHtml(theme?.logoDataUrl || "");
        return escapeHtml(f[k] ?? "");
    });
    return `${css ? `<style>${css}</style>` : ""}${safeHtml}`;
}

export function renderCueHtml(cue, theme = {}, runtime = {}) {
    const customList = Array.isArray(runtime?.customTemplates) ? runtime.customTemplates : [];
    const customTpl = customList.find(t => t.id === cue?.templateId);
    const tpl = customTpl || getBuiltinTemplate(cue?.templateId);
    const fields = resolveCueFields(cue, tpl, runtime?.dataFeedData || {}, runtime);
    const animState = runtime?.animState || "idle"; // "in" | "out" | "idle"
    const animName = animState === "in"
        ? (cue?.animIn || tpl.defaultAnimIn || "fade")
        : animState === "out"
            ? (cue?.animOut || tpl.defaultAnimOut || "fade")
            : "none";
    const animCls = (animState === "in" || animState === "out") && animName !== "none"
        ? `gfx-anim-${animState}-${escapeHtml(animName)}`
        : "";
    const styleAttr = buildThemeStyleAttr(theme, cue?.overrides || {});

    const tm = buildCueTransformCss(cue, tpl, fields);

    let inner = "";
    if (tpl.kind === "visual") inner = renderCustomVisualTemplate(tpl, fields, theme);
    else if (tpl.kind === "html") inner = renderCustomHtmlTemplate(tpl, fields, theme);
    else inner = tpl.render(fields, theme, { ...runtime, items: cue?.items || [] });

    const trCls = tm.posClass ? `gfx-cue-transform ${tm.posClass}` : "gfx-cue-transform";
    return {
        template: tpl,
        fields,
        html: `<div class="gfx-cue-wrap ${animCls}" style="${styleAttr}" data-gfx-cue="${escapeHtml(cue?.id || "")}"><div class="${trCls}" style="${tm.cssText}">${inner}</div></div>`
    };
}

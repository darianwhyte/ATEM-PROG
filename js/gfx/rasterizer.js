// =========================================================================
// ATEM MEDIA POOL GFX RASTERIZER AND SAFE SWAP (js/gfx/rasterizer.js)
// Owner: static GFX hardware path. Rasterizes template cues to transparent 1920x1080 assets and orchestrates one-/multi-MP safe swaps or pre-bakes.
// Exports/entry points: ESM rasterize/upload/preview and safe-swap/pre-bake functions used by GfxEngine/ViewGfx.
// Load: ESM after templates, Canvas/SVG/image encoders, storage/media APIs, `AtemBridge`, and SwitcherEngine; hardware mode requires connected sync.
// State/resources: reads cues/state and writes temporary canvases, media pool asset metadata, MP assignments, and DSK/USK routing during swaps.
// Flow: render cue HTML into image -> RGBA/PNG upload -> DSK/MP fade or ping-pong sequence -> restore live routing safely on completion/failure.
// Troubleshoot: verify template raster readiness/CORS and target slot bounds first, then upload ack, MP count, and swap cleanup/finalization.
// =========================================================================

import { GFX_BASE_CSS, renderCueHtml, resolveCueFields, getBuiltinTemplate, canPrebakeCue } from "./templates.js";

function uint8ToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 32768) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    }
    return btoa(bin);
}

export function getScratchSlotPair(outputCfg = {}) {
    const maxStills = typeof getMediaPoolLimits === "function"
        ? (getMediaPoolLimits().maxStills || 20)
        : (getProfile?.()?.mediaPoolStills || 20);
    const maxIdx = Math.max(1, maxStills - 1);
    const raw = Array.isArray(outputCfg.pingPongSlots) ? outputCfg.pingPongSlots : [maxIdx - 1, maxIdx];
    const s0 = Math.max(0, Math.min(maxIdx, Number.isFinite(Number(raw[0])) ? Number(raw[0]) : maxIdx - 1));
    let s1 = Math.max(0, Math.min(maxIdx, Number.isFinite(Number(raw[1])) ? Number(raw[1]) : maxIdx));
    if (s1 === s0) s1 = s0 > 0 ? s0 - 1 : Math.min(maxIdx, s0 + 1);
    return [s0, s1];
}

function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
}

export function drawFallbackCueToCanvas(ctx, cue, theme = {}, runtime = {}) {
    const w = ctx.canvas.width || 1920;
    const h = ctx.canvas.height || 1080;
    const customList = runtime?.customTemplates || [];
    const tpl = customList.find(t => t.id === cue?.templateId) || getBuiltinTemplate(cue?.templateId);
    const f = resolveCueFields(cue, tpl, runtime?.dataFeedData || {}, runtime);
    const primary = theme.primary || "#0ea5e9";
    const accent = theme.accent || "#f59e0b";
    const surface = theme.surface || "#0b1220";
    const textCol = theme.text || "#f8fafc";
    const mutedCol = theme.mutedText || "#cbd5e1";
    const safePct = (theme.safeMarginPct !== undefined && theme.safeMarginPct !== null && theme.safeMarginPct !== "" && Number.isFinite(Number(theme.safeMarginPct)))
        ? Math.max(0, Math.min(12, Number(theme.safeMarginPct)))
        : 5;
    const safeX = Math.round((w * safePct) / 100);
    const safeY = Math.round((h * safePct) / 100);

    ctx.clearRect(0, 0, w, h);

    if (tpl.id === "fullscreen-slate" || tpl.id === "agenda-overlay") {
        const bgOp = tpl.id === "fullscreen-slate"
            ? Math.max(0.35, Math.min(1, (Number(f.backdropOpacity ?? 95) || 95) / 100))
            : Math.max(0, Math.min(0.85, (Number(f.backdropOpacity ?? 30) || 0) / 100));
        if (bgOp > 0) {
            ctx.save();
            ctx.globalAlpha = bgOp;
            ctx.fillStyle = surface;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }
        const cardW = Math.round(w * 0.56);
        const cardH = Math.round(h * 0.42);
        const cx = Math.round((w - cardW) / 2);
        const cy = Math.round((h - cardH) / 2);
        ctx.fillStyle = surface;
        drawRoundedRect(ctx, cx, cy, cardW, cardH, 14);
        ctx.fill();
        ctx.fillStyle = accent;
        ctx.fillRect(cx, cy, cardW, 8);
        ctx.fillStyle = textCol;
        ctx.font = "800 52px sans-serif";
        ctx.fillText(String(f.title || cue?.name || "Broadcast Graphic"), cx + 44, cy + 130, cardW - 88);
        ctx.fillStyle = mutedCol;
        ctx.font = "500 28px sans-serif";
        ctx.fillText(String(f.subtitle || f.blurb || f.speaker || ""), cx + 44, cy + 200, cardW - 88);
        if (f._timerDisplay) {
            ctx.fillStyle = accent;
            ctx.font = "800 46px monospace";
            ctx.fillText(String(f._timerDisplay), cx + cardW - 210, cy + 82);
        }
        return;
    }

    if (tpl.id === "corner-bug" || tpl.id === "countdown-timer") {
        const bw = 340, bh = 88;
        const bx = w - safeX - bw, by = safeY;
        ctx.fillStyle = surface;
        drawRoundedRect(ctx, bx, by, bw, bh, 10);
        ctx.fill();
        ctx.fillStyle = primary;
        ctx.fillRect(bx, by + bh - 5, bw, 5);
        ctx.fillStyle = textCol;
        ctx.font = "800 32px sans-serif";
        ctx.fillText(String(f._timerDisplay || f.label || "LIVE"), bx + 24, by + 56, bw - 48);
        return;
    }

    // Standard lower-third / Q&A / bar fallback
    const bw = Math.min(1120, w - safeX * 2);
    const bh = 136;
    const bx = f.position === "bottom-right" ? (w - safeX - bw) : f.position === "bottom-center" ? Math.round((w - bw) / 2) : safeX;
    const by = h - safeY - bh;
    ctx.fillStyle = surface;
    drawRoundedRect(ctx, bx, by, bw, bh, 10);
    ctx.fill();
    ctx.fillStyle = primary;
    ctx.fillRect(bx, by, 14, bh);
    ctx.fillStyle = textCol;
    ctx.font = "800 40px sans-serif";
    ctx.fillText(String(f.title || f.author || f.heading || f.teamA || cue?.name || ""), bx + 36, by + 56, bw - 60);
    ctx.fillStyle = mutedCol;
    ctx.font = "500 24px sans-serif";
    ctx.fillText(String(f.subtitle || f.question || f.body || f.text || ""), bx + 36, by + 102, bw - 60);
}

export async function renderCueToCanvas(cue, theme = {}, runtime = {}, opts = {}) {
    const width = Number(opts.width) || state?.canvas?.width || 1920;
    const height = Number(opts.height) || state?.canvas?.height || 1080;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const rendered = renderCueHtml(cue, theme, { ...runtime, animState: "idle" });
    let xhtmlBody = rendered.html;
    if (typeof DOMParser !== "undefined" && typeof XMLSerializer !== "undefined") {
        try {
            const parsedDoc = new DOMParser().parseFromString(`<div xmlns="http://www.w3.org/1999/xhtml">${rendered.html}</div>`, "text/html");
            const ser = new XMLSerializer();
            const host = parsedDoc.body?.firstElementChild;
            if (host) {
                xhtmlBody = Array.from(host.childNodes).map(n => ser.serializeToString(n)).join("");
            }
        } catch {}
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
        + `<foreignObject x="0" y="0" width="100%" height="100%">`
        + `<div xmlns="http://www.w3.org/1999/xhtml" class="gfx-stage-root" style="width:${width}px;height:${height}px;background:transparent;">`
        + `<style>${GFX_BASE_CSS}</style>${xhtmlBody}</div>`
        + `</foreignObject></svg>`;

    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const svgUrl = URL.createObjectURL(blob);

    try {
        await new Promise((resolve, reject) => {
            const img = new Image();
            const timer = setTimeout(() => reject(new Error("SVG rasterize timeout")), 1500);
            img.onload = () => {
                clearTimeout(timer);
                try {
                    ctx.clearRect(0, 0, width, height);
                    ctx.drawImage(img, 0, 0, width, height);
                    // Verify pixel buffer isn't tainted before returning
                    ctx.getImageData(0, 0, 1, 1);
                    resolve();
                } catch (err) {
                    reject(err);
                }
            };
            img.onerror = (err) => {
                clearTimeout(timer);
                reject(err || new Error("SVG image load error"));
            };
            img.src = svgUrl;
        });
    } catch {
        drawFallbackCueToCanvas(ctx, cue, theme, runtime);
    } finally {
        URL.revokeObjectURL(svgUrl);
    }

    return canvas;
}

export async function canvasToPngBlob(canvas) {
    if (typeof canvas.toBlob === "function") {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
        if (blob) return blob;
    }
    return new Blob([""], { type: "image/png" });
}

export function canvasToRgbaBase64(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return uint8ToBase64(rgba);
}

export async function saveCueToMediaPoolSlot(cue, slotId, theme = {}, runtime = {}, opts = {}) {
    const canvas = await renderCueToCanvas(cue, theme, runtime);
    const pngBlob = await canvasToPngBlob(canvas);
    const rgbaBase64 = canvasToRgbaBase64(canvas);
    const itemName = String(opts.name || `${cue?.name || "GFX"}_${slotId + 1}`).slice(0, 48);

    const url = typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(pngBlob)
        : "";

    if (!Array.isArray(state.media)) state.media = [];
    const existingIdx = state.media.findIndex(m => m.id === slotId);
    if (existingIdx >= 0 && state.media[existingIdx]?.url?.startsWith("blob:")) {
        try { URL.revokeObjectURL(state.media[existingIdx].url); } catch {}
    }

    const mediaItem = {
        id: slotId,
        name: `${itemName}.png`,
        kind: "still",
        url,
        nativeWidth: canvas.width,
        nativeHeight: canvas.height,
        scaleX: 1,
        scaleY: 1,
        _gfxCueId: cue?.id || null
    };

    if (existingIdx >= 0) state.media[existingIdx] = mediaItem;
    else {
        state.media.push(mediaItem);
        state.media.sort((a, b) => a.id - b.id);
    }

    if (typeof StateStorage !== "undefined" && typeof StateStorage.saveMediaAsset === "function") {
        StateStorage.saveMediaAsset(mediaItem, pngBlob).catch(() => {});
    }
    if (typeof AppUI !== "undefined" && typeof AppUI.refresh === "function") {
        AppUI.refresh("media");
    }

    return { slotId, rgbaBase64, blob: pngBlob, mediaItem };
}

let _swapToken = 0;

function sleep(ms) {
    return new Promise(r => setTimeout(r, Math.max(0, Number(ms) || 0)));
}

export async function pushCuePathA(cue, theme = {}, runtime = {}, outputCfg = {}) {
    if (!cue) return { ok: false, reason: "Missing cue" };
    const token = ++_swapToken;
    const mpCount = typeof getProfile === "function" ? (getProfile()?.mediaPlayers || 1) : 1;
    const assigned = Array.isArray(outputCfg.assignedMPs) && outputCfg.assignedMPs.length
        ? outputCfg.assignedMPs.filter(i => Number.isInteger(i) && i >= 0 && i < mpCount)
        : [Math.max(0, Math.min(mpCount - 1, Number(outputCfg.mediaPlayerIndex ?? 0) || 0))];
    const activePoolMPs = assigned.length ? assigned : [0];
    const mpIdx = activePoolMPs.includes(Number(outputCfg.mediaPlayerIndex))
        ? Number(outputCfg.mediaPlayerIndex)
        : activePoolMPs[0];
    const dskIdx = Number(outputCfg.autoDskIndex ?? -1);
    const maxDsk = typeof getProfile === "function" ? (getProfile()?.downstreamKeyers || 0) : 1;
    const useDsk = Number.isInteger(dskIdx) && dskIdx >= 0 && dskIdx < maxDsk;
    const activeItem = Array.isArray(cue.items) ? cue.items[cue.activeItemIndex || 0] : null;
    const prebakedSlot = Number.isInteger(activeItem?.bakedSlotId)
        ? activeItem.bakedSlotId
        : (Number.isInteger(cue.bakedSlotId) ? cue.bakedSlotId : null);

    let slotId = prebakedSlot;
    let rgbaBase64 = null;

    if (slotId === null) {
        const pair = getScratchSlotPair(outputCfg);
        const curMpSlot = state.mediaPlayers?.[mpIdx]?.mediaId;
        slotId = curMpSlot === pair[0] ? pair[1] : pair[0];
        outputCfg.activeScratchToggle = slotId === pair[0] ? 0 : 1;

        const saved = await saveCueToMediaPoolSlot(cue, slotId, theme, runtime, {
            name: `GFX_${cue.name || cue.id}`
        });
        rgbaBase64 = saved.rgbaBase64;
        if (token !== _swapToken) return { ok: false, superseded: true };
    }

    // Upload still to real ATEM hardware silently while DSK still shows old slot
    const bridgeStatus = typeof AtemBridge !== "undefined" ? AtemBridge.getStatus?.() : {};
    if (rgbaBase64 && bridgeStatus?.atemConnected && outputCfg.autoPushHardware !== false) {
        AtemBridge.uploadStillRgba?.(slotId, `GFX_${cue.name || slotId + 1}`, rgbaBase64);
    }

    const strategy = outputCfg.swapStrategy || "fadeSwap";
    const dsk = useDsk && typeof getDSK === "function" ? getDSK(dskIdx) : null;

    // 2+ Assigned MP Ping-Pong (alternate across assigned MPs & matching DSKs cleanly)
    if (strategy === "pingPong" && activePoolMPs.length >= 2 && maxDsk >= 2 && outputCfg.autoDskMode !== "none") {
        const curPos = activePoolMPs.indexOf(mpIdx);
        const nextMp = activePoolMPs[(curPos + 1) % activePoolMPs.length];
        const curDskIdx = Math.min(maxDsk - 1, mpIdx);
        const nextDskIdx = Math.min(maxDsk - 1, nextMp);
        const curDsk = getDSK(curDskIdx);
        const nextDsk = getDSK(nextDskIdx);
        if (nextDsk && nextDskIdx !== curDskIdx) {
            SwitcherEngine.setDSKFill?.(nextDskIdx, `mediaPlayer${nextMp + 1}`);
            SwitcherEngine.setDSKKey?.(nextDskIdx, `mediaPlayer${nextMp + 1}Key`);
            SwitcherEngine.setMediaPlayerSlot?.(nextMp, slotId);
            if (curDsk?.enabled) SwitcherEngine.performDSKAuto?.(curDskIdx);
            if (!nextDsk.enabled) SwitcherEngine.performDSKAuto?.(nextDskIdx);
            outputCfg.mediaPlayerIndex = nextMp;
            outputCfg.autoDskIndex = nextDskIdx;
            return { ok: true, slotId, strategy: "pingPong", mpIndex: nextMp };
        }
    }

    // Cut strategy or manual DSK
    if (!useDsk || outputCfg.autoDskMode === "none" || strategy === "cut" || outputCfg.autoDskMode === "cut") {
        SwitcherEngine.setMediaPlayerSlot?.(mpIdx, slotId);
        if (useDsk && outputCfg.autoDskMode !== "none") {
            SwitcherEngine.setDSKFill?.(dskIdx, `mediaPlayer${mpIdx + 1}`);
            SwitcherEngine.setDSKKey?.(dskIdx, `mediaPlayer${mpIdx + 1}Key`);
            if (!dsk?.enabled) SwitcherEngine.setDSKEnabled?.(dskIdx, true);
        }
        return { ok: true, slotId, strategy: "cut", mpIndex: mpIdx };
    }

    // Default 1-MP Safe Swap: Fade Off -> Switch Slot -> Fade Back On
    const fadeMs = Math.max(120, Math.min(4000, Number(outputCfg.fadeOutDurationMs) || 1000));
    const holdMs = Math.max(40, Math.min(1000, Number(outputCfg.swapHoldMs) || 120));
    const fps = Number(state.canvas?.frameRate) || 60;
    const rateFrames = Math.max(4, Math.min(250, Math.round((fadeMs / 1000) * fps)));

    SwitcherEngine.setDSKFill?.(dskIdx, `mediaPlayer${mpIdx + 1}`);
    SwitcherEngine.setDSKKey?.(dskIdx, `mediaPlayer${mpIdx + 1}Key`);
    SwitcherEngine.setDSKRate?.(dskIdx, rateFrames);

    if (dsk?.enabled) {
        SwitcherEngine.performDSKAuto?.(dskIdx);
        await sleep(fadeMs + holdMs);
        if (token !== _swapToken) return { ok: false, superseded: true };
    }

    SwitcherEngine.setMediaPlayerSlot?.(mpIdx, slotId);
    await sleep(60);
    if (token !== _swapToken) return { ok: false, superseded: true };

    if (!getDSK(dskIdx)?.enabled) {
        SwitcherEngine.performDSKAuto?.(dskIdx);
    }

    return { ok: true, slotId, strategy: "fadeSwap", mpIndex: mpIdx };
}

export function clearPathA(outputCfg = {}) {
    _swapToken++;
    const dskIdx = Number(outputCfg.autoDskIndex ?? -1);
    const maxDsk = typeof getProfile === "function" ? (getProfile()?.downstreamKeyers || 0) : 1;
    if (!Number.isInteger(dskIdx) || dskIdx < 0 || dskIdx >= maxDsk) return false;
    if (outputCfg.autoDskMode === "none") return false;
    const dsk = typeof getDSK === "function" ? getDSK(dskIdx) : null;
    if (!dsk?.enabled) return false;
    if (outputCfg.autoDskMode === "cut" || outputCfg.swapStrategy === "cut") {
        SwitcherEngine.setDSKEnabled?.(dskIdx, false);
    } else {
        SwitcherEngine.performDSKAuto?.(dskIdx);
    }
    return true;
}

export async function bakeCueListToMediaPool(cue, theme = {}, runtime = {}, startSlot = 0) {
    if (!cue) return [];
    const maxStills = typeof getMediaPoolLimits === "function" ? (getMediaPoolLimits().maxStills || 20) : 20;
    const scratchSet = new Set(getScratchSlotPair(state.gfx?.output || {}));
    const items = Array.isArray(cue.items) && cue.items.length ? cue.items : [null];
    const results = [];
    let slotCursor = Math.max(0, startSlot);

    for (let i = 0; i < items.length; i++) {
        while (scratchSet.has(slotCursor) && slotCursor < maxStills) slotCursor++;
        if (slotCursor >= maxStills) break;

        const virtualCue = items[i]
            ? { ...cue, activeItemIndex: i }
            : cue;
        const label = items[i]?.title || items[i]?.author || items[i]?.heading || cue.name || `GFX_${i + 1}`;
        const saved = await saveCueToMediaPoolSlot(virtualCue, slotCursor, theme, runtime, { name: label });
        if (items[i]) items[i].bakedSlotId = slotCursor;
        else cue.bakedSlotId = slotCursor;

        if (AtemBridge?.getStatus?.()?.atemConnected && state.gfx?.output?.autoPushHardware !== false) {
            AtemBridge.uploadStillRgba?.(slotCursor, label, saved.rgbaBase64);
        }
        results.push({ itemIndex: i, slotId: slotCursor, name: saved.mediaItem.name });
        slotCursor++;
    }
    return results;
}

export async function bakeAllCuesToMediaPool(cues = [], theme = {}, runtime = {}) {
    const baked = [];
    let cursor = 0;
    const customList = runtime?.customTemplates || [];
    for (const cue of cues) {
        const tpl = customList.find(t => t.id === cue?.templateId) || getBuiltinTemplate(cue?.templateId);
        if (!canPrebakeCue(cue, tpl).allowed) continue;
        const cueRuntime = {
            ...runtime,
            timer: runtime?.timers?.[cue.id] ?? runtime?.timer ?? null
        };
        const listRes = await bakeCueListToMediaPool(cue, theme, cueRuntime, cursor);
        baked.push(...listRes);
        if (listRes.length > 0) cursor = listRes[listRes.length - 1].slotId + 1;
    }
    return baked;
}

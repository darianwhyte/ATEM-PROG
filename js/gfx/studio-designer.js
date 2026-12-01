// =========================================================================
// CUSTOM GFX VISUAL AND HTML/CSS DESIGNER (js/gfx/studio-designer.js)
// Owner: custom GFX editing. Supports visual shape/text/timer/logo placement with drag/resize plus raw HTML/CSS and template sanitization.
// Exports/entry points: ESM designer render/select/cleanup functions consumed by `ViewGfx`.
// Load: ESM after GfxEngine/templates; requires DOM/CSSOM, pointer events, File/image URL APIs, and the main shell modal context.
// State/resources: reads/mutates custom template elements and cue previews through GfxEngine; owns transient selection/gesture/editor state and object URLs.
// Flow: choose/create template -> edit visual/raw representation -> sanitize/normalize -> save Gfx template -> preview/raster/output paths use it.
// Troubleshoot: check selected template/element IDs and staged draft first, then pointer scaling, CSS sanitizer, and File/object-URL cleanup.
// =========================================================================

import { GfxEngine } from "./engine.js";
import { GFX_ANIMATIONS } from "./templates.js";

let selectedTplId = null;
let selectedElIdx = 0;
let _designerResizeObs = null;

export function cleanupDesigner() {
    if (_designerResizeObs) {
        _designerResizeObs.disconnect();
        _designerResizeObs = null;
    }
}

function getSelectedCustomTpl() {
    const list = GfxEngine.ensureGfxState().customTemplates || [];
    let tpl = list.find(t => t.id === selectedTplId);
    if (!tpl && list.length) {
        tpl = list[0];
        selectedTplId = tpl.id;
    }
    return tpl || null;
}

function buildDesignerHtml(tpl) {
    const esc = AppUI.esc;
    const customList = GfxEngine.ensureGfxState().customTemplates || [];
    const els = Array.isArray(tpl?.elements) ? tpl.elements : [];
    const curEl = els[selectedElIdx] || null;
    const g = GfxEngine.ensureGfxState();

    const previewCue = tpl ? {
        id: "__designer_prev",
        templateId: tpl.id,
        fields: tpl.defaults || {},
        items: [],
        overrides: {}
    } : null;

    return `
        <div class="gfx-body">
            <aside class="gfx-rundown-col">
                <div class="gfx-col-head">
                    <div class="field-row" style="justify-content:space-between;">
                        <span class="section-label" style="margin:0;">Custom Designs</span>
                        <div class="field-row" style="gap:4px;">
                            <button class="btn btn-xs btn-accent-soft" id="btnDesNewVisual">+ Visual</button>
                            <button class="btn btn-xs" id="btnDesNewHtml">+ HTML</button>
                        </div>
                    </div>
                    <div class="field-row" style="gap:4px;">
                        <button type="button" class="btn btn-xs" id="btnDesExportPack" style="flex:1;" ${customList.length ? "" : "disabled"} title="Export custom designs as .atemgfx.json pack">⬇ Export</button>
                        <label class="btn btn-xs" style="flex:1; cursor:pointer; justify-content:center;" title="Import .atemgfx.json custom design pack">
                            ⬆ Import
                            <input type="file" id="inpDesImportPack" accept=".json,.atemgfx.json" style="display:none;">
                        </label>
                    </div>
                </div>
                <div class="gfx-rundown-list">
                    ${customList.length ? customList.map(t => `
                        <div class="gfx-cue-card ${t.id === tpl?.id ? "selected" : ""}" data-des-tpl="${esc(t.id)}">
                            <div class="gfx-cue-title-row">
                                <span class="gfx-cue-name">${esc(t.name)}</span>
                                <span class="badge cyan">${t.kind === "html" ? "HTML/CSS" : "Visual"}</span>
                            </div>
                            <div class="gfx-cue-sub">${(t.fields || []).length} field(s) · Ch: ${esc(t.defaultChannel)}</div>
                        </div>
                    `).join("") : `
                        <p class="muted" style="font-size:12px; text-align:center; padding:16px 8px;">
                            No custom designs yet. Click <strong>+ Visual</strong> to draw shapes &amp; fields, or <strong>+ HTML</strong> to code one directly.
                        </p>
                    `}

                    ${tpl && tpl.kind === "visual" ? `
                        <div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:6px;">
                            <span class="section-label" style="margin:0;">Add Elements</span>
                            <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:4px;">
                                <button class="btn btn-xs" data-des-addel="text">+ Text</button>
                                <button class="btn btn-xs" data-des-addel="shape">+ Shape</button>
                                <button class="btn btn-xs" data-des-addel="badge">+ Pill Badge</button>
                                <button class="btn btn-xs" data-des-addel="timer">+ Timer</button>
                                <button class="btn btn-xs" data-des-addel="image">+ Show Logo</button>
                            </div>
                            <span class="section-label" style="margin:6px 0 0;">Layers (${els.length})</span>
                            ${els.map((el, i) => `
                                <div class="gfx-cue-card ${i === selectedElIdx ? "selected" : ""}" data-des-el="${i}" style="padding:6px 8px;">
                                    <div class="field-row" style="justify-content:space-between;">
                                        <span style="font-size:11.5px; font-weight:600;">${esc(el.kind.toUpperCase())}${el.fieldKey ? ` · {{${esc(el.fieldKey)}}}` : ""}</span>
                                        <button class="btn btn-xs" data-des-delel="${i}" title="Remove element">✕</button>
                                    </div>
                                </div>
                            `).join("")}
                        </div>
                    ` : ""}
                </div>
            </aside>

            <main class="gfx-stage-col">
                <div class="gfx-stage-bar">
                    <span class="muted" style="font-size:11.5px;">
                        ${tpl ? (tpl.kind === "visual" ? "Drag elements to position · Drag bottom-right corner handle to resize" : "Live HTML & CSS Preview — scripts stripped automatically") : "Create or pick a Custom Design"}
                    </span>
                    ${tpl ? `<button class="btn btn-xs btn-pvw solid" id="btnDesUseCue">▶ Create Cue from Design</button>` : ""}
                </div>

                <div class="gfx-stage-frame bg-cam" id="gfxDesignerStageFrame">
                    <div class="gfx-stage-scaler" id="gfxDesignerScaler">
                        <div class="gfx-stage-root" id="gfxDesignerStageRoot">
                            ${previewCue ? GfxEngine.renderCueHtml(previewCue, { animState: "idle" }).html : ""}
                        </div>
                    </div>
                    ${tpl && tpl.kind === "visual" ? `
                        <div class="stage-overlay-layer interactive" id="gfxDesignerOverlay">
                            ${els.map((el, i) => `
                                <div class="gfx-designer-box ${i === selectedElIdx ? "selected" : ""}" data-des-drag="${i}"
                                     style="left:${Number(el.x || 0)}%; top:${Number(el.y || 0)}%; width:${Number(el.w || 20)}%; height:${Number(el.h || 10)}%; z-index:${i === selectedElIdx ? 20 : i + 1};">
                                    ${i === selectedElIdx ? `<div class="stage-resize-handle" data-des-resize="${i}"></div>` : ""}
                                </div>
                            `).join("")}
                        </div>
                    ` : ""}
                </div>

                ${tpl && tpl.kind === "html" ? `
                    <div class="gfx-code-split">
                        <div class="field">
                            <div class="field-row" style="justify-content:space-between;">
                                <label>HTML Markup (use <code>{{fieldName}}</code> &amp; <code>{{_timerDisplay}}</code>)</label>
                                <div class="field-row" style="gap:3px;">
                                    ${["{{title}}", "{{subtitle}}", "{{_timerDisplay}}", "{{logo}}"].map(tok => `<button type="button" class="btn btn-xs" data-des-tok="${esc(tok)}">${esc(tok)}</button>`).join("")}
                                </div>
                            </div>
                            <textarea id="txtDesHtml" rows="7" style="font-family:var(--font-mono); font-size:11.5px;">${esc(tpl.html || "")}</textarea>
                        </div>
                        <div class="field">
                            <label>Scoped CSS (theme vars: <code>var(--gfx-primary)</code>, <code>--gfx-accent</code>, <code>--gfx-surface</code>)</label>
                            <textarea id="txtDesCss" rows="7" style="font-family:var(--font-mono); font-size:11.5px;">${esc(tpl.css || "")}</textarea>
                        </div>
                    </div>
                ` : ""}
            </main>

            <aside class="gfx-inspector-col">
                <div class="gfx-col-head">
                    <span class="section-label" style="margin:0;">Template Inspector</span>
                </div>
                <div class="gfx-inspector-body">
                    ${tpl ? `
                        <div class="field-row" style="gap:6px;">
                            <input type="text" id="inpDesName" value="${esc(tpl.name)}" style="font-weight:700; flex:1;">
                            <button class="btn btn-xs" id="btnDesDelTpl" title="Delete custom template">🗑</button>
                        </div>
                        <div class="seg" style="width:100%;">
                            <button class="seg-item ${tpl.kind === "visual" ? "active" : ""}" id="btnDesModeVisual" style="flex:1; font-size:11px;">Visual Elements</button>
                            <button class="seg-item ${tpl.kind === "html" ? "active" : ""}" id="btnDesModeHtml" style="flex:1; font-size:11px;">HTML &amp; CSS</button>
                        </div>
                        <div class="field-row" style="gap:6px;">
                            <select id="selDesChannel" style="flex:1;">
                                ${g.channels.map(c => `<option value="${esc(c.id)}" ${tpl.defaultChannel === c.id ? "selected" : ""}>Layer: ${esc(c.name)}</option>`).join("")}
                            </select>
                            <select id="selDesUpdateMode" style="flex:1;">
                                <option value="partial" ${tpl.defaultUpdateMode === "partial" ? "selected" : ""}>Partial Refresh</option>
                                <option value="full" ${tpl.defaultUpdateMode === "full" ? "selected" : ""}>Full Animate</option>
                            </select>
                        </div>
                        <div class="field-row" style="gap:6px;">
                            <select id="selDesAnimIn" style="flex:1;">${GFX_ANIMATIONS.map(a => `<option value="${a.id}" ${tpl.defaultAnimIn === a.id ? "selected" : ""}>In: ${esc(a.label)}</option>`).join("")}</select>
                            <select id="selDesAnimOut" style="flex:1;">${GFX_ANIMATIONS.map(a => `<option value="${a.id}" ${tpl.defaultAnimOut === a.id ? "selected" : ""}>Out: ${esc(a.label)}</option>`).join("")}</select>
                        </div>

                        ${tpl.kind === "visual" && curEl ? `
                            <div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:7px;">
                                <span class="section-label" style="margin:0;">Element Properties</span>
                                <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:6px;">
                                    <div class="field"><label>X %</label><input type="number" step="0.5" data-des-prop="x" value="${Number(curEl.x || 0)}"></div>
                                    <div class="field"><label>Y %</label><input type="number" step="0.5" data-des-prop="y" value="${Number(curEl.y || 0)}"></div>
                                    <div class="field"><label>Width %</label><input type="number" step="0.5" data-des-prop="w" value="${Number(curEl.w || 20)}"></div>
                                    <div class="field"><label>Height %</label><input type="number" step="0.5" data-des-prop="h" value="${Number(curEl.h || 10)}"></div>
                                </div>
                                ${curEl.kind !== "shape" && curEl.kind !== "timer" ? `
                                    <div class="field"><label>Field Binding Key</label><input type="text" data-des-prop="fieldKey" value="${esc(curEl.fieldKey || "")}" placeholder="e.g. title, speaker"></div>
                                ` : ""}
                                ${curEl.kind === "text" || curEl.kind === "badge" ? `
                                    <div class="field"><label>Text / Token</label><input type="text" data-des-prop="text" value="${esc(curEl.text || "")}"></div>
                                    <div class="field-row" style="gap:6px;">
                                        <div class="field" style="flex:1;"><label>Font px</label><input type="number" min="10" max="160" data-des-prop="fontSize" value="${Number(curEl.fontSize || 32)}"></div>
                                        <div class="field" style="flex:1;"><label>Align</label>
                                            <select data-des-prop="textAlign">
                                                ${["left", "center", "right"].map(al => `<option value="${al}" ${(curEl.textAlign || "left") === al ? "selected" : ""}>${al}</option>`).join("")}
                                            </select>
                                        </div>
                                    </div>
                                    <div class="field"><label>Text Color</label><input type="text" data-des-prop="color" value="${esc(curEl.color || "var(--gfx-text)")}"></div>
                                ` : ""}
                                ${curEl.kind === "shape" ? `
                                    <div class="field"><label>Shape</label>
                                        <select data-des-prop="shapeType">
                                            ${[["rect","Rectangle"],["pill","Pill"],["circle","Circle"]].map(([sv, sl]) => `<option value="${sv}" ${(curEl.shapeType || "rect") === sv ? "selected" : ""}>${sl}</option>`).join("")}
                                        </select>
                                    </div>
                                ` : ""}
                                <div class="field"><label>Background Fill / CSS</label><input type="text" data-des-prop="bg" value="${esc(curEl.bg || "")}" placeholder="var(--gfx-surface) or #0ea5e9"></div>
                                <div class="field-row" style="gap:6px;">
                                    <div class="field" style="flex:1;"><label>Radius px</label><input type="number" min="0" max="200" data-des-prop="radius" value="${Number(curEl.radius ?? 6)}"></div>
                                    <div class="field" style="flex:1;"><label>Border px</label><input type="number" min="0" max="24" data-des-prop="borderWidth" value="${Number(curEl.borderWidth || 0)}"></div>
                                </div>
                                <div class="field"><label>Opacity <span class="mono">${Math.round((curEl.opacity ?? 1) * 100)}%</span></label><input type="range" data-des-prop="opacity" min="0.1" max="1" step="0.05" value="${Number(curEl.opacity ?? 1)}"></div>
                            </div>
                        ` : ""}
                    ` : `<p class="muted" style="font-size:12px;">Click <strong>+ Visual</strong> or <strong>+ HTML</strong> on the left to start designing.</p>`}
                </div>
            </aside>
        </div>
    `;
}

export function renderDesignerView(hostEl, parentCtx) {
    const tpl = getSelectedCustomTpl();
    hostEl.innerHTML = buildDesignerHtml(tpl);

    const frame = hostEl.querySelector("#gfxDesignerStageFrame");
    const syncScale = () => {
        const scaler = frame?.querySelector("#gfxDesignerScaler");
        if (!frame || !scaler) return;
        const w = frame.getBoundingClientRect().width;
        if (w > 0) scaler.style.transform = `translate(-50%, -50%) scale(${w / 1920})`;
    };
    syncScale();
    cleanupDesigner();
    if (frame && typeof ResizeObserver !== "undefined") {
        _designerResizeObs = new ResizeObserver(syncScale);
        _designerResizeObs.observe(frame);
    }

    const rerenderPreviewOnly = () => {
        const curTpl = getSelectedCustomTpl();
        const root = hostEl.querySelector("#gfxDesignerStageRoot");
        if (!curTpl || !root) return;
        root.innerHTML = GfxEngine.renderCueHtml({
            id: "__designer_prev",
            templateId: curTpl.id,
            fields: curTpl.defaults || {},
            items: [],
            overrides: {}
        }, { animState: "idle" }).html;
    };

    hostEl.querySelector("#btnDesNewVisual")?.addEventListener("click", () => {
        const created = GfxEngine.addCustomTemplate({ kind: "visual" });
        selectedTplId = created.id;
        selectedElIdx = 0;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesNewHtml")?.addEventListener("click", () => {
        const created = GfxEngine.addCustomTemplate({ kind: "html" });
        selectedTplId = created.id;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesExportPack")?.addEventListener("click", () => {
        const pack = GfxEngine.exportCustomTemplatesJson(tpl?.id || null);
        const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${(tpl?.name || "custom-gfx-pack").replace(/[^a-z0-9_-]+/gi, "_").toLowerCase()}.atemgfx.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        AppUI.toast(`Exported ${pack.templates.length} custom GFX template(s).`, "ok");
    });
    hostEl.querySelector("#inpDesImportPack")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const res = GfxEngine.importCustomTemplatesJson(text);
            if (!res.ok) return AppUI.toast(res.error || "Import failed.", "err");
            selectedTplId = res.templates[0]?.id || selectedTplId;
            selectedElIdx = 0;
            renderDesignerView(hostEl, parentCtx);
            AppUI.toast(`Imported ${res.count} custom GFX template(s).`, "ok");
        } catch (err) {
            AppUI.toast(`Import failed: ${err?.message || err}`, "err");
        }
    });
    hostEl.querySelectorAll("[data-des-tpl]").forEach(c => {
        c.addEventListener("click", () => {
            selectedTplId = c.dataset.desTpl;
            selectedElIdx = 0;
            renderDesignerView(hostEl, parentCtx);
        });
    });

    if (!tpl) return;

    hostEl.querySelector("#btnDesUseCue")?.addEventListener("click", () => {
        const cue = GfxEngine.addCue(tpl.id, {
            outputId: parentCtx.getActiveMonitorOutputId?.() || "program",
            channelId: tpl.defaultChannel || "main"
        });
        if (cue) parentCtx.onCreatedCueFromDesigner?.(cue);
    });

    hostEl.querySelector("#inpDesName")?.addEventListener("input", (e) => GfxEngine.updateCustomTemplate(tpl.id, { name: e.target.value }));
    hostEl.querySelector("#btnDesDelTpl")?.addEventListener("click", () => {
        GfxEngine.deleteCustomTemplate(tpl.id);
        selectedTplId = null;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#selDesChannel")?.addEventListener("change", (e) => GfxEngine.updateCustomTemplate(tpl.id, { defaultChannel: e.target.value }));
    hostEl.querySelector("#selDesUpdateMode")?.addEventListener("change", (e) => GfxEngine.updateCustomTemplate(tpl.id, { defaultUpdateMode: e.target.value }));
    hostEl.querySelector("#selDesAnimIn")?.addEventListener("change", (e) => GfxEngine.updateCustomTemplate(tpl.id, { defaultAnimIn: e.target.value }));
    hostEl.querySelector("#selDesAnimOut")?.addEventListener("change", (e) => GfxEngine.updateCustomTemplate(tpl.id, { defaultAnimOut: e.target.value }));

    hostEl.querySelector("#btnDesModeHtml")?.addEventListener("click", () => {
        GfxEngine.convertCustomTemplateToHtml(tpl.id);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesModeVisual")?.addEventListener("click", () => {
        if (tpl.kind === "html") {
            GfxEngine.updateCustomTemplate(tpl.id, {
                kind: "visual",
                elements: Array.isArray(tpl.elements) && tpl.elements.length ? tpl.elements : undefined
            });
            renderDesignerView(hostEl, parentCtx);
        }
    });

    // HTML & CSS live editors
    hostEl.querySelector("#txtDesHtml")?.addEventListener("input", (e) => {
        GfxEngine.updateCustomTemplate(tpl.id, { html: e.target.value });
        rerenderPreviewOnly();
    });
    hostEl.querySelector("#txtDesCss")?.addEventListener("input", (e) => {
        GfxEngine.updateCustomTemplate(tpl.id, { css: e.target.value });
        rerenderPreviewOnly();
    });
    hostEl.querySelectorAll("[data-des-tok]").forEach(btn => {
        btn.addEventListener("click", () => {
            const ta = hostEl.querySelector("#txtDesHtml");
            if (!ta) return;
            ta.value += ` ${btn.dataset.desTok}`;
            GfxEngine.updateCustomTemplate(tpl.id, { html: ta.value });
            rerenderPreviewOnly();
        });
    });

    // Visual elements add / remove / select / property edit
    hostEl.querySelectorAll("[data-des-addel]").forEach(btn => {
        btn.addEventListener("click", () => {
            const kind = btn.dataset.desAddel;
            const els = [...(tpl.elements || [])];
            const idx = els.length + 1;
            const samples = {
                text:  { id: `el_${Date.now()}`, kind: "text", fieldKey: `field${idx}`, text: `{{field${idx}}}`, x: 10, y: 20, w: 32, h: 8, color: "var(--gfx-text)", fontSize: 34, fontWeight: 700, textAlign: "left" },
                shape: { id: `el_${Date.now()}`, kind: "shape", shapeType: "rect", x: 10, y: 20, w: 30, h: 14, bg: "var(--gfx-primary)", radius: 10, opacity: 0.9 },
                badge: { id: `el_${Date.now()}`, kind: "badge", fieldKey: `tag${idx}`, text: `{{tag${idx}}}`, x: 10, y: 12, w: 14, h: 6, bg: "var(--gfx-accent)", color: "#090d16", fontSize: 20, fontWeight: 900, textAlign: "center", shapeType: "pill" },
                timer: { id: `el_${Date.now()}`, kind: "timer", x: 70, y: 8, w: 22, h: 10, bg: "var(--gfx-surface)", color: "var(--gfx-text)", fontSize: 52, fontWeight: 800, textAlign: "center", radius: 10 },
                image: { id: `el_${Date.now()}`, kind: "image", fieldKey: "logo", x: 6, y: 8, w: 12, h: 10 }
            };
            els.push(samples[kind] || samples.text);
            selectedElIdx = els.length - 1;
            GfxEngine.updateCustomTemplate(tpl.id, { elements: els });
            renderDesignerView(hostEl, parentCtx);
        });
    });

    hostEl.querySelectorAll("[data-des-el]").forEach(row => {
        row.addEventListener("click", (e) => {
            if (e.target.closest("[data-des-delel]")) return;
            selectedElIdx = Number(row.dataset.desEl);
            renderDesignerView(hostEl, parentCtx);
        });
    });
    hostEl.querySelectorAll("[data-des-delel]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const els = [...(tpl.elements || [])];
            els.splice(Number(btn.dataset.desDelel), 1);
            selectedElIdx = Math.max(0, Math.min(selectedElIdx, els.length - 1));
            GfxEngine.updateCustomTemplate(tpl.id, { elements: els });
            renderDesignerView(hostEl, parentCtx);
        });
    });

    hostEl.querySelectorAll("[data-des-prop]").forEach(el => {
        const prop = el.dataset.desProp;
        const evt = el.tagName === "SELECT" ? "change" : "input";
        el.addEventListener(evt, () => {
            const target = tpl.elements?.[selectedElIdx];
            if (!target) return;
            const numProps = new Set(["x", "y", "w", "h", "fontSize", "radius", "borderWidth", "opacity"]);
            target[prop] = numProps.has(prop) ? Number(el.value) : el.value;
            GfxEngine.updateCustomTemplate(tpl.id, { elements: tpl.elements });
            const box = frame?.querySelector(`[data-des-drag="${selectedElIdx}"]`);
            if (box) {
                box.style.left = `${Number(target.x || 0)}%`;
                box.style.top = `${Number(target.y || 0)}%`;
                box.style.width = `${Number(target.w || 20)}%`;
                box.style.height = `${Number(target.h || 10)}%`;
            }
            rerenderPreviewOnly();
        });
    });

    // Pointer Drag & Resize on Designer Stage
    const overlay = hostEl.querySelector("#gfxDesignerOverlay");
    overlay?.addEventListener("pointerdown", (e) => {
        const resizeHandle = e.target.closest("[data-des-resize]");
        const boxEl = e.target.closest("[data-des-drag]");
        if (!resizeHandle && !boxEl) return;

        const idx = Number(resizeHandle ? resizeHandle.dataset.desResize : boxEl.dataset.desDrag);
        const isResize = !!resizeHandle;
        selectedElIdx = idx;
        const elObj = tpl.elements?.[idx];
        if (!elObj || !frame) return;

        e.preventDefault();
        const rect = frame.getBoundingClientRect();
        const sx = e.clientX, sy = e.clientY;
        const origX = Number(elObj.x || 0), origY = Number(elObj.y || 0);
        const origW = Number(elObj.w || 20), origH = Number(elObj.h || 10);

        const onMove = (ev) => {
            const dx = ((ev.clientX - sx) / rect.width) * 100;
            const dy = ((ev.clientY - sy) / rect.height) * 100;
            if (isResize) {
                elObj.w = Math.max(2, Math.min(100 - origX, Number((origW + dx).toFixed(1))));
                elObj.h = Math.max(2, Math.min(100 - origY, Number((origH + dy).toFixed(1))));
            } else {
                elObj.x = Math.max(0, Math.min(100 - origW, Number((origX + dx).toFixed(1))));
                elObj.y = Math.max(0, Math.min(100 - origH, Number((origY + dy).toFixed(1))));
            }
            const targetBox = overlay.querySelector(`[data-des-drag="${idx}"]`);
            if (targetBox) {
                targetBox.style.left = `${elObj.x}%`;
                targetBox.style.top = `${elObj.y}%`;
                targetBox.style.width = `${elObj.w}%`;
                targetBox.style.height = `${elObj.h}%`;
            }
            rerenderPreviewOnly();
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            GfxEngine.updateCustomTemplate(tpl.id, { elements: tpl.elements });
            renderDesignerView(hostEl, parentCtx);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    });

    if (typeof enhanceRangeInputs === "function") enhanceRangeInputs(hostEl);
}

export function selectCustomTemplate(id) {
    selectedTplId = id;
    selectedElIdx = 0;
}

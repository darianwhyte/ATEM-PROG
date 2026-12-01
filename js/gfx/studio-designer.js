// =========================================================================
// CUSTOM GFX VISUAL AND HTML/CSS DESIGNER (js/gfx/studio-designer.js)
// Conventional visual editor for project-local custom GFX templates. Visual
// elements are edited through a draft and applied with Save; the GfxEngine
// remains the sole persistent/template rendering boundary.
// =========================================================================

import { GfxEngine } from "./engine.js";
import { convertVisualTemplateToHtml } from "./templates.js";

let selectedTplId = null;
let selectedElId = null;
let selectedElIds = new Set();
let activeTool = "select";
let zoomMode = "fit";
let showDesignerSafe = true;
let _designerResizeObs = null;
let _keydownHandler = null;
const _drafts = new Map();
const _undoDrafts = new Map();
const _redoDrafts = new Map();
const _copyBuffer = [];

const clone = value => JSON.parse(JSON.stringify(value));

export function cleanupDesigner() {
    autosaveAllDrafts();
    if (_designerResizeObs) {
        _designerResizeObs.disconnect();
        _designerResizeObs = null;
    }
    if (_keydownHandler) {
        window.removeEventListener("keydown", _keydownHandler);
        _keydownHandler = null;
    }
}

function getSelectedCustomTpl() {
    const list = GfxEngine.ensureGfxState().customTemplates || [];
    let tpl = list.find(item => item.id === selectedTplId);
    if (!tpl && list.length) {
        tpl = list[0];
        selectedTplId = tpl.id;
    }
    return tpl || null;
}

function getDraft(tpl) {
    if (!tpl) return null;
    if (!_drafts.has(tpl.id)) _drafts.set(tpl.id, clone(tpl));
    return _drafts.get(tpl.id);
}

function isDirty(tpl) {
    const draft = getDraft(tpl);
    return !!draft && JSON.stringify(draft) !== JSON.stringify(tpl);
}

function rememberDraft(draft) {
    const stack = _undoDrafts.get(draft.id) || [];
    stack.push(clone(draft));
    if (stack.length > 60) stack.shift();
    _undoDrafts.set(draft.id, stack);
    _redoDrafts.set(draft.id, []);
}

function autosaveAllDrafts() {
    const g = GfxEngine.ensureGfxState();
    for (const [id, draft] of _drafts) {
        const tpl = g.customTemplates.find(item => item.id === id);
        if (tpl && JSON.stringify(tpl) !== JSON.stringify(draft)) {
            GfxEngine.updateCustomTemplate(id, clone(draft));
            _drafts.set(id, clone(GfxEngine.getTemplate(id)));
        }

    }
}

function autosaveDraft(tpl) {
    if (!tpl) return;
    const draft = _drafts.get(tpl.id);
    if (draft) {
        GfxEngine.updateCustomTemplate(tpl.id, clone(draft));
        _drafts.set(tpl.id, clone(GfxEngine.getTemplate(tpl.id)));
    }
}

function ensureElementMeta(element) {
    element.id ||= `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    element.name ||= `${String(element.kind || "object").replace(/^./, c => c.toUpperCase())}`;
    element.visible !== false || (element.visible = false);
    element.locked = !!element.locked;
    element.rotation = Number(element.rotation) || 0;
    element.showInOperate = element.showInOperate !== false;
    element.runtime = element.runtime !== false && !!element.fieldKey;
    element.runtimeName ||= element.fieldKey?.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase()) || element.name || "Field";
    return element;
}

function selectedElement(draft) {
    const elements = Array.isArray(draft?.elements) ? draft.elements : [];
    let selected = elements.find(el => el.id === selectedElId);
    if (!selected && elements.length) {
        selected = elements.at(-1);
        selectedElId = selected.id;
    }
    if (selected && !selectedElIds.size) selectedElIds.add(selected.id);

    return selected ? ensureElementMeta(selected) : null;
}

function selectedElements(draft) {
    const ids = selectedElIds.size ? selectedElIds : (selectedElId ? new Set([selectedElId]) : new Set());
    return (draft?.elements || []).filter(el => ids.has(el.id));
}

function syncPrimarySelection(id, toggle = false) {
    if (toggle && id) {
        if (selectedElIds.has(id)) selectedElIds.delete(id);
        else selectedElIds.add(id);
        selectedElId = [...selectedElIds].at(-1) || null;
    } else if (id) {
        selectedElIds = new Set([id]);
        selectedElId = id;
    } else {
        selectedElIds.clear();
        selectedElId = null;
    }
}

function objectLabel(el) {
    return el.name || (el.fieldKey ? `{{${el.fieldKey}}}` : String(el.kind || "Object"));
}

function kindIcon(kind) {
    return { text: "T", ticker: "→", badge: "B", shape: "□", image: "▧", timer: "00" }[kind] || "•";
}

function friendlyColor(value, fallback = "#ffffff") {
    const raw = String(value || "").trim();
    if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
    const vars = {
        "var(--gfx-primary)": GfxEngine.ensureGfxState().theme?.primary,
        "var(--gfx-accent)": GfxEngine.ensureGfxState().theme?.accent,
        "var(--gfx-surface)": GfxEngine.ensureGfxState().theme?.surface,
        "var(--gfx-text)": GfxEngine.ensureGfxState().theme?.text,
        "var(--gfx-muted)": GfxEngine.ensureGfxState().theme?.mutedText
    };
    return vars[raw] || fallback;
}

function friendlyFont(value) {
    const raw = String(value || "").trim();
    if (!raw || raw.includes("var(") || raw.includes("Inter")) return "system";
    if (/arial/i.test(raw)) return "Arial";
    if (/georgia/i.test(raw)) return "Georgia";
    if (/times/i.test(raw)) return "Times New Roman";
    if (/verdana/i.test(raw)) return "Verdana";
    if (/courier/i.test(raw) || /mono/i.test(raw)) return "monospace";
    return raw.split(",")[0].replace(/['"]/g, "");
}

function fontCssValue(value) {
    const map = {
        system: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        Arial: "Arial, sans-serif",
        Georgia: "Georgia, serif",
        "Times New Roman": "'Times New Roman', serif",
        Verdana: "Verdana, sans-serif",
        monospace: "ui-monospace, Consolas, monospace"
    };
    return map[value] || value;
}

function toolButtons() {
    return [
        ["select", "↖", "Select"],
        ["text", "T", "Text"],
        ["rect", "□", "Rectangle"],
        ["ellipse", "○", "Ellipse"],
        ["image", "▧", "Image"],
        ["timer", "00", "Timer"],
        ["ticker", "→", "Ticker"]
    ].map(([id, icon, title]) => `
        <button class="gfx-editor-tool ${activeTool === id ? "active" : ""}" data-des-tool="${id}" data-des-addel="${id === "rect" ? "shape" : id === "ellipse" ? "shape" : id === "select" ? "" : id}" title="${title}" aria-label="${title}">
            <span>${icon}</span><small>${title}</small>
        </button>
    `).join("");
}

function visualPropertiesHtml(el, draft) {
    const esc = AppUI.esc;
    if (!el) return `<p class="muted">Select an object on the canvas or in Layers.</p>`;
    const isText = el.kind === "text" || el.kind === "ticker" || el.kind === "badge";
    const isImage = el.kind === "image";
    const isTimer = el.kind === "timer";
    const isShape = el.kind === "shape" || el.kind === "badge";
    return `
        <section class="gfx-prop-section">
            <div class="gfx-prop-title"><span>Object</span><span class="badge cyan">${esc(el.kind.toUpperCase())}</span></div>
            <label class="field">Name<input data-des-prop="name" value="${esc(el.name || objectLabel(el))}"></label>
            <div class="field-row"><label class="check-row"><input type="checkbox" data-des-prop="visible" ${el.visible !== false ? "checked" : ""}> Visible</label><label class="check-row"><input type="checkbox" data-des-prop="locked" ${el.locked ? "checked" : ""}> Locked</label></div>
        </section>
        <section class="gfx-prop-section">
            <div class="gfx-prop-title">Transform · pixels on 1920 × 1080</div>
            <div class="gfx-prop-grid">
                <label class="field">X position<input type="number" step="1" data-des-px="x" value="${Math.round(Number(el.x || 0) * 19.2)}"></label>
                <label class="field">Y position<input type="number" step="1" data-des-px="y" value="${Math.round(Number(el.y || 0) * 10.8)}"></label>
                <label class="field">Width<input type="number" min="1" step="1" data-des-px="w" value="${Math.round(Number(el.w || 20) * 19.2)}"></label>
                <label class="field">Height<input type="number" min="1" step="1" data-des-px="h" value="${Math.round(Number(el.h || 10) * 10.8)}"></label>
                <label class="field">Rotation °<input type="number" step="1" min="-180" max="180" data-des-prop="rotation" value="${Number(el.rotation || 0)}"></label>
                <label class="field">Opacity %<input type="number" min="0" max="100" step="1" data-des-prop="opacityPct" value="${Math.round(Number(el.opacity ?? 1) * 100)}"></label>
            </div>
        </section>
        ${isText || isShape || isTimer ? `
            <section class="gfx-prop-section">
                <div class="gfx-prop-title">Appearance</div>
                ${isText ? `
                    <label class="field">${el.runtime && el.fieldKey ? "Default text" : "Text"}<input data-des-friendly-text value="${esc(el.runtime && el.fieldKey ? (draft?.defaults?.[el.fieldKey] ?? "") : (el.text || ""))}"></label>
                    <div class="gfx-prop-grid">
                        <label class="field">Font family<select data-des-font-family>${[
                            ["system","System / Inter"],["Arial","Arial"],["Georgia","Georgia"],["Times New Roman","Times New Roman"],["Verdana","Verdana"],["monospace","Monospace"]
                        ].map(([value,label]) => `<option value="${value}" ${friendlyFont(el.fontFamily) === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
                        <label class="field">Font size<input type="number" min="8" max="240" data-des-prop="fontSize" value="${Number(el.fontSize || 32)}"></label>
                        <label class="field">Weight<select data-des-prop="fontWeight">${[400,500,600,700,800,900].map(n => `<option value="${n}" ${Number(el.fontWeight || 400) === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
                    </div>
                    <label class="field">Load font file<input type="file" id="inpDesFontAsset" accept=".woff,.woff2,.ttf,.otf"></label>
                    <label class="field">Alignment<select data-des-prop="textAlign"><option value="left" ${el.textAlign !== "center" && el.textAlign !== "right" ? "selected" : ""}>Left</option><option value="center" ${el.textAlign === "center" ? "selected" : ""}>Center</option><option value="right" ${el.textAlign === "right" ? "selected" : ""}>Right</option></select></label>
                    <div class="gfx-prop-checks"><label class="check-row"><input type="checkbox" data-des-prop="wrap" ${el.wrap !== false ? "checked" : ""}> Wrap text</label><label class="check-row"><input type="checkbox" data-des-prop="shrinkToFit" ${el.shrinkToFit ? "checked" : ""}> Shrink to fit</label><label class="check-row"><input type="checkbox" data-des-prop="autoSize" ${el.autoSize ? "checked" : ""}> Auto-size box</label><label class="check-row"><input type="checkbox" data-des-prop="uppercase" ${el.uppercase ? "checked" : ""}> Uppercase</label></div>
                    <label class="field">Text color<input type="color" data-des-prop="color" value="${friendlyColor(el.color, "#f8fafc")}"></label>
                ` : ""}
                ${isShape || isTimer ? `<label class="field">Fill color<input type="color" data-des-prop="bg" value="${friendlyColor(el.bg, "#0ea5e9")}"></label>` : ""}
                ${isTimer ? `<div class="gfx-prop-grid"><label class="field">Time color<input type="color" data-des-prop="color" value="${friendlyColor(el.color, "#f8fafc")}"></label><label class="field">Font size<input type="number" data-des-prop="fontSize" value="${Number(el.fontSize || 52)}"></label></div>` : ""}
                <div class="gfx-prop-grid">
                    <label class="field">Border color<input type="color" data-des-prop="borderColor" value="${friendlyColor(el.borderColor, "#334155")}"></label>
                    <label class="field">Border width<input type="number" min="0" max="80" data-des-prop="borderWidth" value="${Number(el.borderWidth || 0)}"></label>
                    <label class="field">Corner radius<input type="number" min="0" max="300" data-des-prop="radius" value="${Number(el.radius || 0)}"></label>
                </div>
                ${isShape ? `<label class="field">Shape type<select data-des-prop="shapeType"><option value="rect" ${el.shapeType !== "circle" && el.shapeType !== "pill" ? "selected" : ""}>Rectangle</option><option value="ellipse" ${el.shapeType === "circle" ? "selected" : ""}>Ellipse</option><option value="pill" ${el.shapeType === "pill" ? "selected" : ""}>Pill</option></select></label>` : ""}
                <div class="gfx-prop-grid"><label class="field">Shadow<input type="number" min="0" max="80" data-des-prop="shadowBlur" value="${Number(el.shadowBlur || 0)}"></label><label class="field">Crop / mask %<input type="number" min="0" max="45" data-des-prop="cropInset" value="${Number(el.cropInset || 0)}"></label></div>
            </section>
        ` : ""}
        ${isImage ? `
            <section class="gfx-prop-section">
                <div class="gfx-prop-title">Image asset · project-local</div>
                ${el.src ? `<div class="gfx-image-thumb"><img src="${esc(el.src)}" alt=""></div>` : `<p class="muted">No image assigned. Upload a still/SVG and it will be stored in this project.</p>`}
                <label class="btn btn-xs btn-accent-soft">Upload / replace image<input type="file" id="inpDesImageAsset" accept="image/*,.svg" hidden></label>
                <label class="field">Fit<select data-des-prop="objectFit"><option value="contain" ${el.objectFit !== "cover" ? "selected" : ""}>Fit inside</option><option value="cover" ${el.objectFit === "cover" ? "selected" : ""}>Fill / crop</option></select></label>
            </section>
        ` : ""}
        <section class="gfx-prop-section">
            <div class="gfx-prop-title">Motion metadata</div>
            <div class="gfx-prop-grid">
                <label class="field">Enter transition<select data-des-prop="animIn"><option value="">Use design</option><option value="fade" ${el.animIn === "fade" ? "selected" : ""}>Fade</option><option value="slide-left" ${el.animIn === "slide-left" ? "selected" : ""}>Slide left</option><option value="none" ${el.animIn === "none" ? "selected" : ""}>None</option></select></label>
                <label class="field">Data change<select data-des-prop="dataChangeAnimation"><option value="none">None</option><option value="fade" ${el.dataChangeAnimation === "fade" ? "selected" : ""}>Fade</option><option value="pulse" ${el.dataChangeAnimation === "pulse" ? "selected" : ""}>Pulse</option></select></label>
                <label class="field">Continuous<select data-des-prop="continuousAnimation"><option value="">None</option><option value="scroll-left" ${el.continuousAnimation === "scroll-left" ? "selected" : ""}>Scroll left</option><option value="pulse" ${el.continuousAnimation === "pulse" ? "selected" : ""}>Pulse</option></select></label>
            </div>
            <p class="muted">Metadata is serialized; the browser renderer supports fade/pulse/scroll. Other hardware animation remains explicitly unavailable.</p>
        </section>
        <section class="gfx-prop-section">
            <div class="gfx-prop-title">Data / Runtime</div>
            ${isTimer || (!isText && !isImage) ? `<p class="muted">${isTimer ? "Timer runtime is controlled by the existing timer engine." : "Shape objects are visual-only and are not data-bound."}</p>` : `
                <label class="check-row"><input type="checkbox" data-des-dynamic-toggle ${el.runtime ? "checked" : ""}> Dynamic data</label>
                ${el.runtime ? `
                    <label class="field">Runtime / display name<input data-des-runtime-name value="${esc(el.runtimeName || objectLabel(el))}" placeholder="Speaker name"></label>
                    <div class="gfx-runtime-id"><span>Field ID</span><code>${esc(el.fieldKey)}</code></div>
                    <p class="muted">Stable ID is generated once. Linked rows and sources are configured in Configure, not here.</p>
                ` : `<p class="muted">Enable to generate a stable field ID. The visual property remains unchanged.</p>`}
            `}
        </section>
        <details class="gfx-prop-advanced">
            <summary>Advanced · raw appearance</summary>
            <div class="gfx-prop-section">
                <label class="field">Raw fill / CSS<input data-des-prop="bg" value="${esc(el.bg || "")}"></label>
                <label class="field">Raw text / token<input data-des-prop="text" value="${esc(el.text || "")}"></label>
                <label class="field">Raw text color / variable<input data-des-prop="color" value="${esc(el.color || "")}"></label>
                <label class="field">Raw border color / variable<input data-des-prop="borderColor" value="${esc(el.borderColor || "")}"></label>
                <label class="field">Font CSS<input data-des-prop="fontFamily" value="${esc(el.fontFamily || "")}" placeholder="Arial, sans-serif"></label>
                <label class="field">Custom CSS fragment<input data-des-prop="style" value="${esc(el.style || "")}" placeholder="letter-spacing: 2px"></label>
            </div>
        </details>`;
}

function layersHtml(draft) {
    const esc = AppUI.esc;
    const elements = Array.isArray(draft?.elements) ? draft.elements : [];
    return [...elements].reverse().map((el, reversedIndex) => {
        const index = elements.length - 1 - reversedIndex;
        ensureElementMeta(el);
        return `<div class="gfx-layer-object ${selectedElIds.has(el.id) || el.id === selectedElId ? "active" : ""}" data-des-el="${esc(el.id)}">
            <button class="gfx-layer-toggle" data-des-visible="${esc(el.id)}" title="${el.visible !== false ? "Hide" : "Show"}">${el.visible !== false ? "◉" : "○"}</button>
            <span class="gfx-layer-icon">${kindIcon(el.kind)}</span>
            <input class="gfx-layer-name" data-des-rename="${esc(el.id)}" value="${esc(objectLabel(el))}" aria-label="Object name">
            <button class="gfx-layer-toggle" data-des-lock="${esc(el.id)}" title="${el.locked ? "Unlock" : "Lock"}">${el.locked ? "🔒" : "·"}</button>
            <div class="gfx-layer-actions">
                <button data-des-layer-up="${index}" title="Move up" ${index === elements.length - 1 ? "disabled" : ""}>↑</button>
                <button data-des-layer-down="${index}" title="Move down" ${index === 0 ? "disabled" : ""}>↓</button>
                <button data-des-duplicate="${esc(el.id)}" title="Duplicate">⧉</button>
                <button data-des-delete="${esc(el.id)}" title="Delete">×</button>
            </div>
        </div>`;
    }).join("");
}

function buildDesignerHtml(tpl, draft) {
    const esc = AppUI.esc;
    const customList = GfxEngine.ensureGfxState().customTemplates || [];
    const elements = Array.isArray(draft?.elements) ? draft.elements.map(ensureElementMeta) : [];
    const curEl = selectedElement(draft);
    const previewCue = draft ? { id: "__designer_prev", templateId: draft.id, fields: draft.defaults || {}, items: [], overrides: {} } : null;
    const dirty = isDirty(tpl);
    const zoomLabel = zoomMode === "fit" ? "Fit" : `${Math.round(Number(zoomMode) * 100)}%`;
    return `
        <div class="gfx-designer-workspace" data-gfx-designer>
            <div class="gfx-designer-topbar">
                <div class="field-row">
                    <span class="section-label">GT-STYLE VISUAL EDITOR</span>
                    <select id="selDesTemplate" aria-label="Custom design source">${customList.map(t => `<option value="${esc(t.id)}" ${t.id === tpl?.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>
                    <button class="btn btn-xs" id="btnDesNewVisual">+ New Visual</button>
                    <button class="btn btn-xs" id="btnDesNewHtml">+ HTML</button>
                </div>
                <div class="field-row">
                    <span class="badge ${dirty ? "amber" : "green"}">${dirty ? "UNSAVED DRAFT" : "SAVED"}</span>
                    <button class="btn btn-xs" id="btnDesCancel" ${dirty ? "" : "disabled"}>Discard</button>
                    <button class="btn btn-xs btn-accent-soft" id="btnDesApply" ${dirty ? "" : "disabled"}>Save / Apply</button>
                    <button class="btn btn-xs btn-pvw solid" id="btnDesUseCue" ${tpl ? "" : "disabled"}>Create Instance</button>
                </div>
            </div>
            <div class="gfx-designer-ribbon">
                <button class="btn btn-xs" id="btnDesUndo" ${_undoDrafts.get(tpl?.id)?.length ? "" : "disabled"} title="Undo">Undo</button>
                <button class="btn btn-xs" id="btnDesRedo" ${_redoDrafts.get(tpl?.id)?.length ? "" : "disabled"} title="Redo">Redo</button>
                <button class="btn btn-xs" id="btnDesCut">Cut</button>
                <button class="btn btn-xs" id="btnDesCopy">Copy</button>
                <button class="btn btn-xs" id="btnDesPaste" ${_copyBuffer.length ? "" : "disabled"}>Paste</button>
                <button class="btn btn-xs" id="btnDesDuplicateSelection">Duplicate</button>
                <button class="btn btn-xs" id="btnDesDeleteSelection">Delete</button>
                <span class="gfx-ribbon-sep"></span>
                <button class="btn btn-xs" data-des-batch="textAlign:left">Left</button>
                <button class="btn btn-xs" data-des-batch="textAlign:center">Center</button>
                <button class="btn btn-xs" data-des-batch="textAlign:right">Right</button>
                <button class="btn btn-xs" id="btnDesGroup" ${selectedElements(draft).length > 1 ? "" : "disabled"}>Group</button>
                <button class="btn btn-xs" id="btnDesUngroup" ${curEl?.groupId ? "" : "disabled"}>Ungroup</button>
                <button class="btn btn-xs" id="btnDesSaveTemplate">Save as Template</button>
                <span class="gfx-ribbon-note">${selectedElements(draft).length || 1} selected</span>
            </div>
            <aside class="gfx-designer-tools" aria-label="Designer tools">${toolButtons()}
                <button class="gfx-editor-tool" data-des-zoom="fit" title="Fit canvas"><span>Fit</span></button>
                <button class="gfx-editor-tool" data-des-zoom="0.5" title="Zoom 50%"><span>50</span></button>
                <button class="gfx-editor-tool" data-des-zoom="1" title="Zoom 100%"><span>100</span></button>
                <button class="gfx-editor-tool" data-des-zoom="1.25" title="Zoom 125%"><span>125</span></button>
                <span class="gfx-tool-hint">Video is not supported by the visual renderer.</span>
            </aside>
            <aside class="gfx-designer-layers">
                <div class="gfx-designer-panel-head"><strong>Layers / Objects</strong><span>${elements.length}</span></div>
                ${draft?.kind === "visual" ? layersHtml(draft) : `<p class="muted" style="padding:10px;">HTML/CSS sources do not expose an editable object tree.</p>`}
                <div class="gfx-designer-library-actions">
                    <button class="btn btn-xs" id="btnDesExportPack" ${customList.length ? "" : "disabled"}>Export</button>
                    <label class="btn btn-xs">Import<input type="file" id="inpDesImportPack" accept=".json,.atemgfx.json" hidden></label>
                </div>
            </aside>
            <main class="gfx-designer-canvas-shell">
                <div class="gfx-designer-canvas-head">
                    <strong>${esc(draft?.name || "Custom Design")}</strong><span>${draft?.kind === "visual" ? `1920 × 1080 · ${zoomLabel}` : "HTML / CSS source"}</span>
                </div>
                ${draft?.kind === "visual" ? `
                    <div class="gfx-designer-viewport" id="gfxDesignerViewport">
                        <div class="gfx-stage-frame bg-checker" id="gfxDesignerStageFrame" tabindex="0">
                            <div class="gfx-ruler gfx-ruler-top"><span>0</span><span>480</span><span>960</span><span>1440</span><span>1920</span></div>
                            <div class="gfx-ruler gfx-ruler-left"><span>0</span><span>270</span><span>540</span><span>810</span><span>1080</span></div>
                            <div class="gfx-stage-scaler" id="gfxDesignerScaler"><div class="gfx-stage-root" id="gfxDesignerStageRoot"></div></div>
                            ${showDesignerSafe ? `<div class="safe-guides"><div class="safe-action"></div><div class="safe-title"></div></div>` : ""}
                            <div class="gfx-designer-overlay" id="gfxDesignerOverlay">
                                ${elements.map(el => el.visible !== false ? `<div class="gfx-designer-box ${selectedElIds.has(el.id) || el.id === selectedElId ? "selected" : ""} ${el.locked ? "locked" : ""}" data-des-drag="${esc(el.id)}" style="left:${Number(el.x || 0)}%;top:${Number(el.y || 0)}%;width:${Number(el.w || 20)}%;height:${Number(el.h || 10)}%;transform:rotate(${Number(el.rotation || 0)}deg);">
                                    ${el.id === selectedElId && !el.locked ? ["nw","ne","sw","se"].map(corner => `<span class="gfx-designer-handle ${corner}" data-des-resize="${esc(el.id)}:${corner}"></span>`).join("") : ""}
                                </div>` : "").join("")}
                                <div class="gfx-marquee-box" id="gfxDesignerMarquee" hidden></div>
                            </div>
                        </div>
                    </div>
                ` : `
                    <div class="gfx-code-editor">
                        <label>HTML<textarea id="txtDesHtml">${esc(draft?.html || "")}</textarea></label>
                        <label>Scoped CSS<textarea id="txtDesCss">${esc(draft?.css || "")}</textarea></label>
                    </div>
                `}
                <div class="gfx-designer-status"><span>1920 × 1080 · ${zoomLabel} · ${selectedElements(draft).length} selected</span><span><button class="btn btn-xs" data-des-safe>${showDesignerSafe ? "Hide guides" : "Show guides"}</button><button class="btn btn-xs" data-des-zoom="fit">Fit</button><span>Drag · resize · nudge · Delete · Ctrl/Cmd+D</span></span></div>
            </main>
            <aside class="gfx-designer-properties">
                <div class="gfx-designer-panel-head"><strong>Properties</strong><button class="btn btn-xs" id="btnDesDelTpl">Delete source</button></div>
                <div class="gfx-prop-section">
                    <label class="field">Design name<input id="inpDesName" value="${esc(draft?.name || "")}"></label>
                    <button class="btn btn-xs" id="btnDesModeHtml" ${draft?.kind === "html" ? "disabled" : ""}>${draft?.kind === "visual" ? "Convert a copy to HTML / CSS" : "HTML source active"}</button>
                </div>
                ${draft?.kind === "visual" ? visualPropertiesHtml(curEl, draft) : `<div class="gfx-prop-section"><p class="muted">HTML/CSS is rendered with the existing sanitizer. Object-level properties are unavailable because this source has no visual object model.</p></div>`}
            </aside>
        </div>`;
}

function makeElement(kind, elements) {
    const id = `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const base = { id, name: `${kind === "rect" || kind === "ellipse" ? "Shape" : kind[0].toUpperCase() + kind.slice(1)} ${elements.length + 1}`, x: 10, y: 12, w: 28, h: 12, visible: true, locked: false, rotation: 0, opacity: 1, runtime: false, showInOperate: true };
    if (kind === "text") return { ...base, kind: "text", fieldKey: "", text: "Text", color: "var(--gfx-text)", fontSize: 40, fontWeight: 700, textAlign: "left", h: 7 };
    if (kind === "ticker") return { ...base, kind: "ticker", fieldKey: "", text: "Ticker text", fontSize: 32, color: "var(--gfx-text)", continuousAnimation: "scroll-left", runtime: false, h: 7 };
    if (kind === "timer") return { ...base, kind: "timer",  w: 20, h: 10, x: 70, y: 8, bg: "var(--gfx-surface)", color: "var(--gfx-text)", fontSize: 52, fontWeight: 800, textAlign: "center", radius: 10 };
    if (kind === "image") return { ...base, kind: "image", fieldKey: "", w: 18, h: 15, src: "" };
    return { ...base, kind: "shape", shapeType: kind === "ellipse" ? "circle" : "rect", bg: "var(--gfx-primary)", radius: kind === "ellipse" ? 999 : 8 };
}

export function addDesignerElement(tplId, kind) {
    const source = GfxEngine.ensureGfxState().customTemplates.find(item => item.id === tplId);
    if (!source || source.kind !== "visual") return null;
    const draft = getDraft(source);
    const nextKind = kind === "ellipse" ? "ellipse" : kind === "shape" ? "rect" : kind;
    rememberDraft(draft);
    const element = makeElement(nextKind, draft.elements || []);
    draft.elements.push(element);
    syncPrimarySelection(element.id);
    return element;
}

function applyDraft(tpl) {
    if (!tpl) return false;
    const draft = getDraft(tpl);
    HistoryManager?.checkpoint?.();
    const applied = GfxEngine.updateCustomTemplate(tpl.id, clone(draft));
    _drafts.set(tpl.id, clone(applied));
    return true;
}

function updateElement(draft, property, rawValue) {
    selectedElements(draft).forEach(el => {
        if (!el || (el.locked && property !== "locked")) return;
        if (property === "visible" || property === "locked" || property === "wrap" || property === "shrinkToFit" || property === "autoSize" || property === "uppercase") el[property] = !!rawValue;
        else if (property === "opacityPct") el.opacity = Math.max(0, Math.min(1, Number(rawValue) / 100));
        else if (["rotation", "fontSize", "fontWeight", "radius", "borderWidth", "shadowBlur", "cropInset"].includes(property)) el[property] = Number(rawValue) || 0;
        else el[property] = rawValue;
        if (property === "shapeType" && rawValue === "ellipse") el.shapeType = "circle";
    });
}

function duplicateElement(draft, id = selectedElId) {
    const index = draft.elements.findIndex(el => el.id === id);
    if (index < 0) return null;
    const copy = clone(draft.elements[index]);
    copy.id = `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    copy.name = `${copy.name || objectLabel(copy)} Copy`;
    copy.x = Math.min(100 - Number(copy.w || 20), Number(copy.x || 0) + 2);
    copy.y = Math.min(100 - Number(copy.h || 10), Number(copy.y || 0) + 2);
    draft.elements.splice(index + 1, 0, copy);
    selectedElId = copy.id;
    return copy;
}

function duplicateSelection(draft) {
    rememberDraft(draft);
    const ids = [...(selectedElIds.size ? selectedElIds : new Set([selectedElId]))];
    selectedElIds.clear();
    ids.forEach(id => {
        const copy = duplicateElement(draft, id);
        if (copy) selectedElIds.add(copy.id);
    });
    selectedElId = [...selectedElIds].at(-1) || null;
}

export function renderDesignerView(hostEl, parentCtx) {
    cleanupDesigner();
    const tpl = getSelectedCustomTpl();
    ensureLinkedInstance(tpl, parentCtx);
    const draft = getDraft(tpl);
    if (draft?.elements) draft.elements.forEach(ensureElementMeta);
    hostEl.innerHTML = buildDesignerHtml(tpl, draft);
    if (!draft) return;
    const preview = hostEl.querySelector("#gfxDesignerStageRoot");
    const renderPreview = () => {
        if (!preview) return;
        preview.innerHTML = GfxEngine.renderCueHtml({
            id: "__designer_prev",
            templateId: draft.id,
            fields: draft.defaults || {},
            items: [],
            overrides: {}
        }, { animState: "idle", customTemplates: [draft] }).html;
    };
    renderPreview();

    const frame = hostEl.querySelector("#gfxDesignerStageFrame");
    const viewport = hostEl.querySelector("#gfxDesignerViewport");
    const syncScale = () => {
        if (!frame || !viewport) return;
        const fitWidth = Math.max(320, viewport.clientWidth - 28);
        const width = zoomMode === "fit" ? fitWidth : 1920 * Number(zoomMode);
        frame.style.width = `${width}px`;
        frame.style.height = `${width * 9 / 16}px`;
        const scaler = frame.querySelector("#gfxDesignerScaler");
        if (scaler) scaler.style.transform = `translate(-50%, -50%) scale(${width / 1920})`;
    };
    syncScale();
    if (frame && typeof ResizeObserver !== "undefined") {
        _designerResizeObs = new ResizeObserver(syncScale);
        _designerResizeObs.observe(viewport);
    }

    function ensureLinkedInstance(tpl, parentCtx) {
        if (!tpl || !parentCtx) return null;
        const g = GfxEngine.ensureGfxState();
        let cue = g.cues.find(item => item.templateId === tpl.id);
        if (!cue) {
            cue = GfxEngine.addCue(tpl.id, {
                outputId: parentCtx.getActiveMonitorOutputId?.() || g.outputs[0]?.id || "program",
                channelId: tpl.defaultChannel || "main",
                name: tpl.name
            });
        }
        return cue;
    }

    hostEl.querySelector("#selDesTemplate")?.addEventListener("change", event => {
        selectedTplId = event.target.value;
        selectedElId = null;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesNewVisual")?.addEventListener("click", () => {
        const created = GfxEngine.addCustomTemplate({ kind: "visual", elements: [], name: "Untitled Visual" });
        selectedTplId = created.id;
        selectedElId = null;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesNewHtml")?.addEventListener("click", () => {
        const created = GfxEngine.addCustomTemplate({ kind: "html", name: "Untitled HTML" });
        selectedTplId = created.id;
        selectedElId = null;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesApply")?.addEventListener("click", () => {
        if (applyDraft(tpl)) {
            AppUI.toast("Design source saved and applied.", "ok");
            renderDesignerView(hostEl, parentCtx);
        }
    });
    hostEl.querySelector("#btnDesCancel")?.addEventListener("click", () => {
        _drafts.delete(tpl.id);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesUndo")?.addEventListener("click", () => {
        const undo = _undoDrafts.get(draft.id) || [];
        if (!undo.length) return;
        const redo = _redoDrafts.get(draft.id) || [];
        redo.push(clone(draft));
        _redoDrafts.set(draft.id, redo);
        _drafts.set(draft.id, undo.pop());
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesRedo")?.addEventListener("click", () => {
        const redo = _redoDrafts.get(draft.id) || [];
        if (!redo.length) return;
        const undo = _undoDrafts.get(draft.id) || [];
        undo.push(clone(draft));
        _undoDrafts.set(draft.id, undo);
        _drafts.set(draft.id, redo.pop());
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesSaveTemplate")?.addEventListener("click", () => {
        autosaveAllDrafts();
        const saved = GfxEngine.duplicateTemplateAsCustom(draft.id);
        if (saved) {
            selectedTplId = saved.id;
            syncPrimarySelection(null);
            renderDesignerView(hostEl, parentCtx);
            AppUI.toast("Saved as a new project template.", "ok");
        }
    });
    hostEl.querySelector("#btnDesCopy")?.addEventListener("click", () => {
        _copyBuffer.splice(0, _copyBuffer.length, ...clone(selectedElements(draft)));
    });
    hostEl.querySelector("#btnDesDuplicateSelection")?.addEventListener("click", () => {
        duplicateSelection(draft);
        autosaveDraft(tpl);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesDeleteSelection")?.addEventListener("click", () => {
        rememberDraft(draft);
        const ids = new Set(selectedElements(draft).map(el => el.id));
        draft.elements = draft.elements.filter(el => !ids.has(el.id));
        syncPrimarySelection(draft.elements.at(-1)?.id || null);
        autosaveDraft(tpl);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesCut")?.addEventListener("click", () => {
        rememberDraft(draft);
        _copyBuffer.splice(0, _copyBuffer.length, ...clone(selectedElements(draft)));
        const ids = new Set(_copyBuffer.map(el => el.id));
        draft.elements = draft.elements.filter(el => !ids.has(el.id));
        syncPrimarySelection(null);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesPaste")?.addEventListener("click", () => {
        if (!_copyBuffer.length) return;
        rememberDraft(draft);
        selectedElIds.clear();
        _copyBuffer.forEach(item => {
            const copy = clone(item);
            copy.id = `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            copy.name = `${copy.name || objectLabel(copy)} Copy`;
            copy.x = Math.min(100 - Number(copy.w || 20), Number(copy.x || 0) + 2);
            copy.y = Math.min(100 - Number(copy.h || 10), Number(copy.y || 0) + 2);
            draft.elements.push(copy);
            selectedElIds.add(copy.id);
        });
        selectedElId = [...selectedElIds].at(-1);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesGroup")?.addEventListener("click", () => {
        const groupId = `group_${Date.now().toString(36)}`;
        const chosen = selectedElements(draft);
        if (chosen.length < 2) return;
        rememberDraft(draft);
        chosen.forEach(el => { el.groupId = groupId; });
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesUngroup")?.addEventListener("click", () => {
        const id = selectedElement(draft)?.groupId;
        if (!id) return;
        rememberDraft(draft);
        draft.elements.filter(el => el.groupId === id).forEach(el => delete el.groupId);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelectorAll("[data-des-batch]").forEach(btn => btn.addEventListener("click", () => {
        rememberDraft(draft);
        const [prop, value] = btn.dataset.desBatch.split(":");
        updateElement(draft, prop, value);
        renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelector("#btnDesUseCue")?.addEventListener("click", () => {
        applyDraft(tpl);
        const cue = GfxEngine.ensureGfxState().cues.find(item => item.templateId === tpl.id) || GfxEngine.addCue(tpl.id, { outputId: parentCtx.getActiveMonitorOutputId?.() || "program", channelId: tpl.defaultChannel || "main" });
        if (cue) parentCtx.onCreatedCueFromDesigner?.(cue);
    });
    hostEl.querySelector("#inpDesName")?.addEventListener("input", event => {
        draft.name = event.target.value;
        hostEl.querySelector(".gfx-designer-canvas-head strong").textContent = draft.name;
        hostEl.querySelector("#btnDesApply").disabled = false;
    });
    hostEl.querySelector("#btnDesDelTpl")?.addEventListener("click", () => {
        if (!GfxEngine.deleteCustomTemplate(tpl.id)) return AppUI.toast("Delete cue(s) using this custom design before deleting it.", "info");
        _drafts.delete(tpl.id);
        selectedTplId = null;
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("#btnDesModeHtml")?.addEventListener("click", () => {
        if (draft.kind === "visual") {
            const { html, css } = convertVisualTemplateToHtml(draft);
            const copy = GfxEngine.addCustomTemplate({ kind: "html", name: `${draft.name} HTML`, html, css });
            selectedTplId = copy.id;
            selectedElId = null;
            renderDesignerView(hostEl, parentCtx);
            AppUI.toast("Created an HTML copy; the visual source was preserved.", "info");
        }
    });
    hostEl.querySelector("#txtDesHtml")?.addEventListener("input", event => { draft.html = event.target.value; hostEl.querySelector("#btnDesApply").disabled = false; });
    hostEl.querySelector("#txtDesCss")?.addEventListener("input", event => { draft.css = event.target.value; hostEl.querySelector("#btnDesApply").disabled = false; });

    hostEl.querySelectorAll("[data-des-tool]").forEach(button => button.addEventListener("click", () => {
        activeTool = button.dataset.desTool;
        if (activeTool !== "select") {
            if (draft.kind !== "visual") return;
            addDesignerElement(draft.id, activeTool);
            activeTool = "select";
            renderDesignerView(hostEl, parentCtx);
        } else renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelectorAll("[data-des-zoom]").forEach(button => button.addEventListener("click", () => {
        zoomMode = button.dataset.desZoom;
        renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelector("[data-des-safe]")?.addEventListener("click", () => {
        showDesignerSafe = !showDesignerSafe;
        renderDesignerView(hostEl, parentCtx);
    });

    hostEl.querySelectorAll("[data-des-el]").forEach(row => row.addEventListener("click", event => {
        if (event.target.matches("input,button")) return;
        const el = draft.elements.find(item => item.id === row.dataset.desEl);
        if (el?.groupId && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
            selectedElIds = new Set(draft.elements.filter(item => item.groupId === el.groupId).map(item => item.id));
            selectedElId = el.id;
        } else syncPrimarySelection(row.dataset.desEl, event.shiftKey || event.ctrlKey || event.metaKey);
        renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelectorAll("[data-des-rename]").forEach(input => input.addEventListener("change", () => {
        const el = draft.elements.find(item => item.id === input.dataset.desRename);
        if (el) { el.name = input.value; renderDesignerView(hostEl, parentCtx); }
    }));
    hostEl.querySelectorAll("[data-des-visible]").forEach(button => button.addEventListener("click", event => {
        event.stopPropagation();
        const el = draft.elements.find(item => item.id === button.dataset.desVisible);
        if (el) { rememberDraft(draft); el.visible = el.visible === false; renderDesignerView(hostEl, parentCtx); }
    }));
    hostEl.querySelectorAll("[data-des-lock]").forEach(button => button.addEventListener("click", event => {
        event.stopPropagation();
        const el = draft.elements.find(item => item.id === button.dataset.desLock);
        if (el) { rememberDraft(draft); el.locked = !el.locked; renderDesignerView(hostEl, parentCtx); }
    }));
    hostEl.querySelectorAll("[data-des-duplicate]").forEach(button => button.addEventListener("click", event => {
        event.stopPropagation();
        rememberDraft(draft);
        duplicateElement(draft, button.dataset.desDuplicate);
        renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelectorAll("[data-des-delete]").forEach(button => button.addEventListener("click", event => {
        event.stopPropagation();
        rememberDraft(draft);
        draft.elements = draft.elements.filter(el => el.id !== button.dataset.desDelete);
        selectedElId = draft.elements.at(-1)?.id || null;
        renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelectorAll("[data-des-layer-up], [data-des-layer-down]").forEach(button => button.addEventListener("click", () => {
        const index = Number(button.dataset.desLayerUp ?? button.dataset.desLayerDown);
        const delta = button.hasAttribute("data-des-layer-up") ? 1 : -1;
        const target = Math.max(0, Math.min(draft.elements.length - 1, index + delta));
        if (target === index) return;
        const [el] = draft.elements.splice(index, 1);
        rememberDraft(draft);
        draft.elements.splice(target, 0, el);
        renderDesignerView(hostEl, parentCtx);
    }));

    hostEl.querySelectorAll("[data-des-prop]").forEach(input => {
        const eventName = input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "input";
        input.addEventListener(eventName, () => {
            rememberDraft(draft);
            updateElement(draft, input.dataset.desProp, input.type === "checkbox" ? input.checked : input.value);
            autosaveDraft(tpl);
            renderPreview();
            hostEl.querySelector("#btnDesApply").disabled = false;
        });
    });
    hostEl.querySelector("[data-des-dynamic-toggle]")?.addEventListener("change", event => {
        const el = selectedElement(draft);
        if (!el || el.locked || el.kind === "timer") return;
        rememberDraft(draft);
        el.runtime = event.target.checked;
        if (event.target.checked) {
            el.showInOperate = true;
            if (!el.fieldKey) {
                const stem = String(el.name || el.kind || "field").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "field";
                const used = new Set(draft.elements.map(item => item.fieldKey).filter(Boolean));
                let key = `${stem}_${Date.now().toString(36)}`;
                while (used.has(key)) key = `${key}_x`;
                el.fieldKey = key;
            }
            el.runtimeName ||= String(el.name || objectLabel(el));
            if (el.text && el.fieldKey) el.text = String(el.text).includes("{{") ? el.text : `{{${el.fieldKey}}}`;
        } else el.showInOperate = false;
        autosaveDraft(tpl);
        renderDesignerView(hostEl, parentCtx);
    });
    hostEl.querySelector("[data-des-font-family]")?.addEventListener("change", event => {
        rememberDraft(draft);
        selectedElements(draft).filter(el => el.kind === "text" || el.kind === "ticker" || el.kind === "badge").forEach(el => { el.fontFamily = fontCssValue(event.target.value); });
        autosaveDraft(tpl);
        renderPreview();
        hostEl.querySelector("#btnDesApply").disabled = false;
    });
    hostEl.querySelector("[data-des-friendly-text]")?.addEventListener("input", event => {
        const el = selectedElement(draft);
        if (!el || el.locked) return;
        rememberDraft(draft);
        if (el.runtime && el.fieldKey) {
            draft.defaults ||= {};
            draft.defaults[el.fieldKey] = event.target.value;
        } else el.text = event.target.value;
        autosaveDraft(tpl);
        renderPreview();
        hostEl.querySelector("#btnDesApply").disabled = false;
    });
    hostEl.querySelector("[data-des-runtime-name]")?.addEventListener("input", event => {
        const el = selectedElement(draft);
        if (!el) return;
        rememberDraft(draft);
        el.runtimeName = event.target.value;
        autosaveDraft(tpl);
        hostEl.querySelector("#btnDesApply").disabled = false;
    });
    hostEl.querySelectorAll("[data-des-px]").forEach(input => input.addEventListener("change", () => {
        const el = selectedElement(draft);
        if (!el || el.locked) return;
        const prop = input.dataset.desPx;
        const divisor = prop === "y" || prop === "h" ? 10.8 : 19.2;
        el[prop] = Number(input.value) / divisor;
        if (prop === "x" || prop === "y") {
            el.x = Math.max(0, Math.min(100 - Number(el.w || 20), el.x));
            el.y = Math.max(0, Math.min(100 - Number(el.h || 10), el.y));
        } else {
            el.w = Math.max(1 / 19.2, Math.min(100 - Number(el.x || 0), Number(el.w)));
            el.h = Math.max(1 / 10.8, Math.min(100 - Number(el.y || 0), Number(el.h)));
        }
        renderDesignerView(hostEl, parentCtx);
    }));
    hostEl.querySelector("#inpDesImageAsset")?.addEventListener("change", event => {
        const file = event.target.files?.[0];
        const el = selectedElement(draft);
        if (!file || !el) return;
        const reader = new FileReader();
        reader.onload = () => { el.src = String(reader.result || ""); el.assetName = file.name; renderDesignerView(hostEl, parentCtx); };
        reader.readAsDataURL(file);
    });
    hostEl.querySelector("#inpDesFontAsset")?.addEventListener("change", event => {
        const file = event.target.files?.[0];
        const el = selectedElement(draft);
        if (!file || !el) return;
        const reader = new FileReader();
        reader.onload = () => {
            el.fontName = `GfxLocal_${file.name.replace(/[^a-z0-9]+/gi, "_")}_${Date.now().toString(36)}`;
            el.fontDataUrl = String(reader.result || "");
            el.fontFamily = el.fontName;
            if (typeof FontFace !== "undefined") {
                const face = new FontFace(el.fontName, `url(${el.fontDataUrl})`);
                face.load().then(loaded => document.fonts.add(loaded)).catch(() => AppUI.toast("Font could not be loaded; the file is still stored with the design.", "info"));
            }
            renderDesignerView(hostEl, parentCtx);
        };
        reader.readAsDataURL(file);
    });

    hostEl.querySelector("#btnDesExportPack")?.addEventListener("click", () => {
        const pack = { format: "atem-prog-gfx-pack", version: 1, templates: [clone(draft)] };
        const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${(draft.name || "design").replace(/[^a-z0-9_-]+/gi, "_").toLowerCase()}.atemgfx.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    hostEl.querySelector("#inpDesImportPack")?.addEventListener("change", async event => {
        const file = event.target.files?.[0];
        if (!file) return;
        const result = GfxEngine.importCustomTemplatesJson(await file.text());
        if (!result.ok) return AppUI.toast(result.error || "Import failed.", "err");
        selectedTplId = result.templates[0]?.id || selectedTplId;
        selectedElId = null;
        renderDesignerView(hostEl, parentCtx);
    });

    const overlay = hostEl.querySelector("#gfxDesignerOverlay");
    overlay?.addEventListener("pointerdown", event => {
        const handle = event.target.closest("[data-des-resize]");
        const box = event.target.closest("[data-des-drag]");
        if (!box) {
            const rect = frame?.getBoundingClientRect();
            if (!rect) return;
            const startX = event.clientX;
            const startY = event.clientY;
            const marquee = hostEl.querySelector("#gfxDesignerMarquee");
            if (!event.shiftKey && !event.ctrlKey && !event.metaKey) syncPrimarySelection(null);
            const move = next => {
                const left = Math.min(startX, next.clientX) - rect.left;
                const top = Math.min(startY, next.clientY) - rect.top;
                const width = Math.abs(next.clientX - startX);
                const height = Math.abs(next.clientY - startY);
                if (marquee) {
                    marquee.hidden = false;
                    Object.assign(marquee.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
                }
                const selRect = { left: Math.min(startX, next.clientX), top: Math.min(startY, next.clientY), right: Math.max(startX, next.clientX), bottom: Math.max(startY, next.clientY) };
                selectedElIds.clear();
                draft.elements.forEach(el => {
                    if (el.visible === false || el.locked) return;
                    const x = rect.left + Number(el.x || 0) * rect.width / 100;
                    const y = rect.top + Number(el.y || 0) * rect.height / 100;
                    const w = Number(el.w || 20) * rect.width / 100;
                    const h = Number(el.h || 10) * rect.height / 100;
                    if (x + w >= selRect.left && x <= selRect.right && y + h >= selRect.top && y <= selRect.bottom) selectedElIds.add(el.id);
                });
                selectedElId = [...selectedElIds].at(-1) || null;
            };
            const up = () => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", up);
                renderDesignerView(hostEl, parentCtx);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            return;
        }
        const id = box.dataset.desDrag;
        const el = draft.elements.find(item => item.id === id);
        if (el?.groupId && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
            selectedElIds = new Set(draft.elements.filter(item => item.groupId === el.groupId).map(item => item.id));
            selectedElId = id;
        } else syncPrimarySelection(id, event.shiftKey || event.ctrlKey || event.metaKey);
        if (!el || el.locked || !frame) { renderDesignerView(hostEl, parentCtx); return; }
        event.preventDefault();
        const rect = frame.getBoundingClientRect();
        const startX = event.clientX, startY = event.clientY;
        const initial = { x: Number(el.x || 0), y: Number(el.y || 0), w: Number(el.w || 20), h: Number(el.h || 10) };
        const moving = selectedElements(draft).filter(item => !item.locked).map(item => ({ el: item, x: Number(item.x || 0), y: Number(item.y || 0) }));
        rememberDraft(draft);
        const corner = handle?.dataset.desResize.split(":")[1] || "";
        const move = next => {
            const dx = ((next.clientX - startX) / rect.width) * 100;
            const dy = ((next.clientY - startY) / rect.height) * 100;
            if (handle) {
                let w = initial.w, h = initial.h, x = initial.x, y = initial.y;
                if (corner.includes("e")) w = Math.max(1, Math.min(100 - initial.x, initial.w + dx));
                if (corner.includes("s")) h = Math.max(1, Math.min(100 - initial.y, initial.h + dy));
                if (corner.includes("w")) { x = Math.max(0, Math.min(initial.x + initial.w - 1, initial.x + dx)); w = initial.w + (initial.x - x); }
                if (corner.includes("n")) { y = Math.max(0, Math.min(initial.y + initial.h - 1, initial.y + dy)); h = initial.h + (initial.y - y); }
                Object.assign(el, { x, y, w, h });
            } else {
                el.x = Math.max(0, Math.min(100 - initial.w, initial.x + dx));
                el.y = Math.max(0, Math.min(100 - initial.h, initial.y + dy));
                moving.forEach(item => {
                    item.el.x = Math.max(0, Math.min(100 - Number(item.el.w || 20), item.x + dx));
                    item.el.y = Math.max(0, Math.min(100 - Number(item.el.h || 10), item.y + dy));
                });
            }
            const target = overlay.querySelector(`[data-des-drag="${id}"]`);
            if (target) {
                target.style.left = `${el.x}%`;
                target.style.top = `${el.y}%`;
                target.style.width = `${el.w}%`;
                target.style.height = `${el.h}%`;
            }
            renderPreview();
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
            renderDesignerView(hostEl, parentCtx);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
    });

    _keydownHandler = event => {
        if (event.target.matches("input,textarea,select")) return;
        const el = selectedElement(draft);
        if (event.key === "Escape") { selectedElId = null; renderDesignerView(hostEl, parentCtx); return; }
        if (!el) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
            event.preventDefault();
            duplicateSelection(draft);
            renderDesignerView(hostEl, parentCtx);
            return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
            event.preventDefault();
            const undo = _undoDrafts.get(draft.id) || [];
            if (undo.length) {
                const redo = _redoDrafts.get(draft.id) || [];
                redo.push(clone(draft));
                _redoDrafts.set(draft.id, redo);
                _drafts.set(draft.id, undo.pop());
                renderDesignerView(hostEl, parentCtx);
            }
            return;
        }
        if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            const ids = selectedElements(draft).map(item => item.id);
            draft.elements = draft.elements.filter(item => !ids.includes(item.id));
            syncPrimarySelection(draft.elements.at(-1)?.id || null);
            renderDesignerView(hostEl, parentCtx);
            return;
        }
        const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (arrows[event.key] && !el.locked) {
            event.preventDefault();
            rememberDraft(draft);
            const step = event.shiftKey ? 10 : 1;
            selectedElements(draft).filter(item => !item.locked).forEach(item => {
                item.x = Math.max(0, Math.min(100 - Number(item.w || 20), Number(item.x || 0) + arrows[event.key][0] * step / 19.2));
                item.y = Math.max(0, Math.min(100 - Number(item.h || 10), Number(item.y || 0) + arrows[event.key][1] * step / 10.8));
            });
            renderDesignerView(hostEl, parentCtx);
        }
    };
    window.addEventListener("keydown", _keydownHandler);
    if (selectedElement(draft)?.locked) {
        hostEl.querySelectorAll('.gfx-designer-properties input:not([data-des-prop="locked"]), .gfx-designer-properties select').forEach(control => { control.disabled = true; });
    }
    if (typeof enhanceRangeInputs === "function") enhanceRangeInputs(hostEl);
}

export function selectCustomTemplate(id) {
    if (id) _drafts.delete(id);
    selectedTplId = id;
    selectedElId = null;
    selectedElIds.clear();
}

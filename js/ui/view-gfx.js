// =========================================================================
// BROADCAST GFX STUDIO VIEW (js/ui/view-gfx.js)
// Owner: GFX authoring UI. Coordinates DESIGN, CONFIGURE and OPERATE workflows while retaining the static MP and dynamic webpage paths.
// Exports/entry points: `ViewGfx` (ESM/global) for render, live preview updates, modal controls, and output/channel selection.
// Load: ESM after GfxEngine/templates/rasterizer transport and the rundown/designer modules; browser DOM/File/Blob APIs back editing.
// State/resources: reads/mutates `state.gfx` through `GfxEngine`; owns only workflow/selection/filter/designer UI state.
// Flow: design/configure events update reusable instances -> Operate stages rows -> GfxEngine atomically takes and publishes or rasterizes.
// Troubleshoot: inspect selected output/channel and cue lookup first, then template resolution, transport publish, or rasterizer readiness errors.
// =========================================================================

import { GfxEngine } from "../gfx/engine.js";
import { GFX_ANIMATIONS, GFX_BASE_CSS, GFX_POSITION_PRESETS, formatTimerSec, parseDurationToSec, computeTimerState, computeGapSec, normalizeCueTransform, buildCueTransformCss } from "../gfx/templates.js";
import { openTemplatePickerModal, openBulkListModal } from "../gfx/studio-rundown.js";
import { renderDesignerView, selectCustomTemplate, cleanupDesigner, addDesignerElement } from "../gfx/studio-designer.js";

let studioMode = "rundown"; // "rundown" | "designer"
let workflowMode = "design"; // "design" | "configure" | "outputs" | "operate"
let configureTab = "data"; // "data" | "fields" | "timer" | "validation"
let selectedDesignField = "";
let selectedCueId = null;
let outputFilter = "all";
let activeMonitorOutputId = "program";
let stageBackdrop = "cam"; // "cam" | "checker" | "bars" | "chroma"
let showSafeGuides = true;
let _styleInjected = false;
let _stageResizeObs = null;

function ensureGfxCssInjected() {
    if (_styleInjected || typeof document === "undefined") return;
    _styleInjected = true;
    if (!document.getElementById("gfxSharedStageStyle")) {
        const st = document.createElement("style");
        st.id = "gfxSharedStageStyle";
        st.textContent = GFX_BASE_CSS;
        document.head.appendChild(st);
    }
}

function getSelectedCue() {
    const g = GfxEngine.ensureGfxState();
    let cue = g.cues.find(c => c.id === selectedCueId);
    if (!cue && g.cues.length) {
        cue = g.cues[0];
        selectedCueId = cue.id;
    }
    return cue || null;
}

function updateStageScale(frame) {
    const scaler = frame?.querySelector(".gfx-stage-scaler");
    if (!frame || !scaler) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0) return;
    const scale = rect.width / 1920;
    scaler.style.transform = `translate(-50%, -50%) scale(${scale})`;
}

function renderStageContent(container) {
    const stageRoot = container.querySelector("#gfxStudioStageRoot");
    if (!stageRoot) return;
    const cue = getSelectedCue();
    const previewCue = cue ? { ...cue, items: [], fields: GfxEngine.getStagedCueFields(cue) } : null;
    stageRoot.innerHTML = previewCue
        ? `<div class="gfx-channel-slot">${GfxEngine.renderCueHtml(previewCue, { animState: "idle" }).html}</div>`
        : "";
}

function renderDesignLibraryHtml(cue) {
    const esc = AppUI.esc;
    const g = GfxEngine.ensureGfxState();
    const editableVisual = GfxEngine.getTemplate(cue?.templateId)?.kind === "visual";
    return `
        <div class="gfx-compact-head">
            <span class="section-label">Designs</span>
            <button class="btn btn-xs btn-accent-soft" id="btnGfxAddCue">+ Template</button>
        </div>
        <div class="gfx-design-list">
            ${g.cues.map(item => `
                <button class="gfx-design-item ${item.id === cue?.id ? "active" : ""}" data-gfx-select="${esc(item.id)}">
                    <strong>${esc(item.name)}</strong>
                    <span>${esc(GfxEngine.getTemplate(item.templateId)?.name || item.templateId)}</span>
                </button>
            `).join("")}
        </div>
        <div class="gfx-design-create">
            <button class="btn btn-xs" id="btnGfxBlankDesign">+ Blank Visual</button>
            <button class="btn btn-xs" id="btnGfxCustomHtml">+ HTML / CSS</button>
        </div>
        <div class="gfx-object-rail">
            <div class="gfx-compact-head"><span class="section-label">Objects & layers</span></div>
            ${(GfxEngine.getTemplate(cue?.templateId)?.fields || []).map(fd => `
                <button class="gfx-object-item ${selectedDesignField === fd.key ? "active" : ""}" data-gfx-select-field="${AppUI.esc(fd.key)}">
                    <span class="gfx-object-icon">T</span><span>${AppUI.esc(fd.label || fd.key)}</span>
                    <span class="badge">${cue?.fieldRuntime?.[fd.key] !== false ? "RUNTIME" : "DESIGN"}</span>
                </button>`).join("") || `<span class="muted" style="padding:8px;">No exposed fields</span>`}
            <div class="gfx-object-tools">
                <button class="btn btn-xs" id="btnGfxAddTextObject" ${editableVisual ? "" : "disabled"} title="${editableVisual ? "Add a text field to the custom design" : "Select or create an editable visual design first"}">+ Text / field</button>
                <button class="btn btn-xs" id="btnGfxAddVisualObject" ${editableVisual ? "" : "disabled"} title="${editableVisual ? "Add a shape to the custom design" : "Select or create an editable visual design first"}">+ Shape</button>
                <button class="btn btn-xs" id="btnGfxAddTimerObject" ${editableVisual ? "" : "disabled"} title="${editableVisual ? "Add a timer to the custom design" : "Select or create an editable visual design first"}">+ Timer</button>
            </div>
        </div>`;
}

function renderDesignToolsHtml(cue) {
    const esc = AppUI.esc;
    if (!cue) return `<p class="muted">Create or select a design.</p>`;
    const tpl = GfxEngine.getTemplate(cue.templateId);
    const tr = normalizeCueTransform(cue.transform);
    if (!tpl.fields?.some(fd => fd.key === selectedDesignField)) selectedDesignField = tpl.fields?.[0]?.key || "";
    const activeField = tpl.fields?.find(fd => fd.key === selectedDesignField);
    return `
        <div class="gfx-tool-head">
            <input id="inpGfxDesignName" value="${esc(cue.name)}" aria-label="Design instance name">
            <div class="field-row">
                <button class="btn btn-xs" id="btnGfxDupCue">Duplicate</button>
                <button class="btn btn-xs" id="btnGfxDelCue">Delete</button>
            </div>
        </div>
        <div class="gfx-tool-section">
            <span class="section-label">${activeField ? "Element properties" : "Design properties"}</span>
            ${activeField ? `
                <label class="field"><span>${esc(activeField.label || activeField.key)}</span><input type="text" data-gfx-field="${esc(activeField.key)}" value="${esc(cue.fields?.[activeField.key] ?? tpl.defaults?.[activeField.key] ?? "")}"></label>
                <label class="check-row"><input type="checkbox" id="chkGfxExposeRuntime" ${cue.fieldRuntime?.[activeField.key] !== false ? "checked" : ""}> Expose as runtime/data field</label>
                <p class="muted" style="font-size:10.5px;">Runtime exposure controls Configure/remote data access; canvas styling remains visual-only.</p>
            ` : ""}
        </div>
        <div class="gfx-tool-section">
            <span class="section-label">Canvas placement</span>
            <select id="selGfxPosMode">
                ${GFX_POSITION_PRESETS.map(p => `<option value="${esc(p.id)}" ${tr.mode !== "freeform" && tr.preset === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
                <option value="freeform" ${tr.mode === "freeform" ? "selected" : ""}>Freeform</option>
            </select>
            <label class="field"><span>Scale</span><input type="range" id="rngGfxScale" min="${tr.mode === "freeform" ? "0.2" : "0.5"}" max="${tr.mode === "freeform" ? "3" : "1.5"}" step="0.05" value="${tr.scale}"></label>
            ${tr.mode === "freeform" ? `
                <label class="field"><span>X</span><input type="range" id="rngGfxPosX" min="-100" max="100" step=".5" value="${tr.x}"></label>
                <label class="field"><span>Y</span><input type="range" id="rngGfxPosY" min="-100" max="100" step=".5" value="${tr.y}"></label>
            ` : ""}
            <button class="btn btn-xs" id="btnGfxResetTransform">Reset placement</button>
        </div>
        <div class="gfx-tool-section">
            <span class="section-label">Source design</span>
            ${tpl.kind === "visual" || tpl.kind === "html"
                ? `<button class="btn btn-xs btn-accent-soft" id="btnGfxEditSource">Open visual / HTML designer</button>`
                : `<button class="btn btn-xs btn-accent-soft" id="btnGfxEditSource">Edit a detached copy</button>`}
            <p class="muted" style="font-size:10.5px;">Component assets remain with this project.</p>
        </div>`;
}

function renderConfigureDataHtml(cue) {
    const esc = AppUI.esc;
    if (!cue) return `<div class="gfx-empty-state">Select a design instance.</div>`;
    const tpl = GfxEngine.getTemplate(cue.templateId);
    const groups = GfxEngine.getFieldGroups(cue);
    return `
        <div class="gfx-config-heading">
            <div><span class="section-label">Instance data</span><h2>${esc(cue.name)}</h2></div>
            <button class="btn btn-xs" id="btnGfxBulkAdd">Paste / import rows</button>
        </div>
        ${groups.map((group, groupIdx) => `
            <section class="gfx-data-section">
                <div class="gfx-data-head">
                    <div><strong>${esc(group.name)}</strong><span>${group.rows.length} ordered records · source ${esc(group.source?.type || "manual")}</span></div>
                    <button class="btn btn-xs btn-accent-soft" data-gfx-add-group-row="${esc(group.id)}">+ Row</button>
                </div>
                <div class="gfx-table-wrap">
                    <table class="gfx-data-table">
                        <thead><tr><th>#</th>${group.fields.filter(fd => fd.runtime !== false).map(fd => `<th>${esc(fd.label || fd.key)}</th>`).join("")}<th>Status</th><th></th></tr></thead>
                        <tbody>${group.rows.map((row, idx) => {
                            const status = GfxEngine.getGroupRowStatus(cue, group.id, idx);
                            return `<tr class="${idx === group.stagedRowIndex ? "staged" : ""}">
                                <td>${idx + 1}</td>
                                ${group.fields.filter(fd => fd.runtime !== false).map(fd => `<td><input data-gfx-group-row="${esc(group.id)}:${idx}:${esc(fd.key)}" value="${esc(row[fd.key] ?? "")}" aria-label="${esc(fd.label || fd.key)}"></td>`).join("")}
                                <td><span class="badge ${status.valid ? "green" : "red"}">${status.valid ? "READY" : "INCOMPLETE"}</span></td>
                                <td><button class="btn btn-xs" data-gfx-stage-row="${esc(cue.id)}:${esc(group.id)}:${idx}" ${status.valid ? "" : "disabled"}>Stage</button></td>
                            </tr>`;
                        }).join("") || `<tr><td colspan="${group.fields.length + 3}">No rows</td></tr>`}</tbody>
                    </table>
                </div>
                <div class="gfx-data-policy">
                    <label>Required fields ${group.fields.filter(fd => fd.runtime !== false).map(fd => `<label class="check-row"><input type="checkbox" data-gfx-group-required="${esc(group.id)}:${esc(fd.key)}" ${group.requiredFields.includes(fd.key) ? "checked" : ""}> ${esc(fd.label || fd.key)}</label>`).join("")}</label>
                    <label>Optional blank
                        <select data-gfx-group-blank="${esc(group.id)}"><option value="retain" ${group.optionalBlankMode !== "blank" ? "selected" : ""}>Retain previous</option><option value="blank" ${group.optionalBlankMode === "blank" ? "selected" : ""}>Blank output</option></select>
                    </label>
                </div>
                ${groupIdx === 0 ? `<p class="muted">Selecting a row stages this linked state. Take applies the complete state and advances Preview to the next valid row.</p>` : ""}
            </section>
        `).join("")}
        <button class="btn btn-xs btn-accent-soft" id="btnGfxAddFieldGroup">+ Linked field group</button>`;
}

function renderConfigureTimingHtml(cue) {
    const esc = AppUI.esc;
    if (!cue) return `<div class="gfx-empty-state">Select a design instance.</div>`;
    const tpl = GfxEngine.getTemplate(cue.templateId);
    const timer = GfxEngine.ensureGfxState().timers?.[cue.id];
    return `
        <section class="gfx-config-card">
            <div class="gfx-config-heading"><div><span class="section-label">Named dynamic fields</span><h2>${esc(cue.name)}</h2></div></div>
            <div class="gfx-fields-grid">${(tpl.fields || []).filter(fd => fd.runtime !== false).map(fd => `
                <label class="field"><span>${esc(fd.label)}</span>
                    ${fd.type === "checkbox"
                        ? `<input type="checkbox" data-gfx-field="${esc(fd.key)}" ${cue.fields?.[fd.key] ? "checked" : ""}>`
                        : `<input type="${fd.type === "number" ? "number" : "text"}" data-gfx-field="${esc(fd.key)}" value="${esc(cue.fields?.[fd.key] ?? tpl.defaults?.[fd.key] ?? "")}">`}
                </label>
            `).join("")}</div>
        </section>
        <section class="gfx-config-card">
            <span class="section-label">Timer policy</span>
            ${timer ? `
                <div class="gfx-timer-config-grid">
                    <label class="field">Start mode<select id="selGfxTimerMode">
                        <option value="countdown" ${timer.mode === "countdown" ? "selected" : ""}>Manual duration</option>
                        <option value="clock" ${timer.mode === "clock" ? "selected" : ""}>Wall clock display</option>
                        <option value="countToEnd" ${timer.mode === "countToEnd" ? "selected" : ""}>Count to wall end</option>
                        <option value="startToEnd" ${timer.mode === "startToEnd" ? "selected" : ""}>Scheduled start -> end</option>
                        <option value="countup" ${timer.mode === "countup" ? "selected" : ""}>Count up</option>
                    </select></label>
                    <label class="field">Duration<input id="inpGfxTimerHms" value="${esc(formatTimerSec(timer.durationSec || 0, { alwaysHMS: true }))}"></label>
                    <label class="field">Start time<input id="inpGfxTimerStart" value="${esc(timer.startTime || "")}" placeholder="HH:MM"></label>
                    <label class="field">End time<input id="inpGfxTimerEnd" value="${esc(timer.endTime || "")}" placeholder="HH:MM"></label>
                    <label class="field">Direction<select data-gfx-timer-field="direction"><option value="countdown" ${timer.direction !== "countup" ? "selected" : ""}>Down</option><option value="countup" ${timer.direction === "countup" ? "selected" : ""}>Up</option></select></label>
                    <label class="check-row"><input id="chkGfxOvertime" type="checkbox" ${timer.allowOvertime !== false ? "checked" : ""}> Allow zero / overrun</label>
                    <label class="field">Warning at<input id="inpGfxWarnHms" value="${esc(formatTimerSec(timer.warnSec ?? 120))}"></label>
                    <label class="field">Danger at<input id="inpGfxDangerHms" value="${esc(formatTimerSec(timer.dangerSec ?? 30))}"></label>
                    <label class="check-row"><input id="chkGfxTrackEnd" type="checkbox" ${timer.trackWallClock ? "checked" : ""}> Track wall / cue time</label>
                </div>
                <div class="gfx-message-config">
                    <label class="field">Notes / operator cue<input data-gfx-timer-field="notes" value="${esc(timer.notes || "")}"></label>
                    <label class="field">Title / speaker message<input id="inpGfxTimerMsg" value="${esc(timer.message || "")}"></label>
                    <button class="btn btn-xs" id="btnGfxTimerMsgPush">Push message</button>
                </div>
            ` : `<p class="muted">This design has no timer component. Add a timer element in DESIGN to enable these policies.</p>`}
        </section>`;
}

function renderConfigureFieldsHtml(cue) {
    const esc = AppUI.esc;
    if (!cue) return `<div class="gfx-empty-state">Select a design instance.</div>`;
    const tpl = GfxEngine.getTemplate(cue.templateId);
    return `
        <section class="gfx-config-card">
            <div class="gfx-config-heading"><div><span class="section-label">Fields & runtime exposure</span><h2>${esc(cue.name)}</h2></div></div>
            <div class="gfx-fields-grid">${(tpl.fields || []).filter(fd => fd.runtime !== false).map(fd => `
                <label class="field"><span>${esc(fd.label)}</span>
                    <input type="${fd.type === "number" ? "number" : "text"}" data-gfx-field="${esc(fd.key)}" value="${esc(cue.fields?.[fd.key] ?? tpl.defaults?.[fd.key] ?? "")}">
                    <label class="check-row"><input type="checkbox" data-gfx-field-runtime="${esc(fd.key)}" ${cue.fieldRuntime?.[fd.key] !== false ? "checked" : ""}> Runtime / remote</label>
                </label>
            `).join("")}</div>
            <p class="muted">Visual styling stays in DESIGN. Runtime fields are available to data tables, Operate and remote control.</p>
        </section>`;
}

function renderConfigureTimerHtml(cue) {
    const esc = AppUI.esc;
    if (!cue) return `<div class="gfx-empty-state">Select a design instance.</div>`;
    const timer = GfxEngine.ensureGfxState().timers?.[cue.id];
    if (!timer) return `<div class="gfx-config-card"><span class="section-label">Timer</span><p class="muted">No timer element is attached to this design.</p></div>`;
    return `
        <section class="gfx-config-card">
            <div class="gfx-config-heading"><div><span class="section-label">Timer policy</span><h2>${esc(cue.name)}</h2></div></div>
            <div class="gfx-timer-config-grid">
                <label class="field">Start mode<select id="selGfxTimerMode">
                    <option value="countdown" ${timer.mode === "countdown" ? "selected" : ""}>Manual duration</option>
                    <option value="clock" ${timer.mode === "clock" ? "selected" : ""}>Wall clock</option>
                    <option value="countToEnd" ${timer.mode === "countToEnd" ? "selected" : ""}>Count to cue end</option>
                    <option value="startToEnd" ${timer.mode === "startToEnd" ? "selected" : ""}>Scheduled start → end</option>
                    <option value="countup" ${timer.mode === "countup" ? "selected" : ""}>Count up</option>
                </select></label>
                <label class="field">Duration<input id="inpGfxTimerHms" value="${esc(formatTimerSec(timer.durationSec || 0, { alwaysHMS: true }))}"></label>
                <label class="field">Planned start<input id="inpGfxTimerStart" value="${esc(timer.startTime || "")}" placeholder="HH:MM"></label>
                <label class="field">Planned end<input id="inpGfxTimerEnd" value="${esc(timer.endTime || "")}" placeholder="HH:MM"></label>
                <label class="check-row"><input id="chkGfxOvertime" type="checkbox" ${timer.allowOvertime !== false ? "checked" : ""}> Permit overrun beyond zero</label>
                <label class="check-row"><input id="chkGfxTrackEnd" type="checkbox" ${timer.trackWallClock ? "checked" : ""}> Track wall / cue time</label>
                <label class="field">Warning at<input id="inpGfxWarnHms" value="${esc(formatTimerSec(timer.warnSec ?? 120))}"></label>
                <label class="field">Danger at<input id="inpGfxDangerHms" value="${esc(formatTimerSec(timer.dangerSec ?? 30))}"></label>
            </div>
            <div class="gfx-message-config">
                <label class="field">Notes / speaker<input data-gfx-timer-field="notes" value="${esc(timer.notes || "")}"></label>
                <label class="field">Runtime title / message<input id="inpGfxTimerMsg" value="${esc(timer.message || "")}"></label>
                <button class="btn btn-xs" id="btnGfxTimerMsgPush">Push message</button>
            </div>
        </section>`;
}

function renderConfigureChannelHtml(cue) {
    const esc = AppUI.esc;
    const g = GfxEngine.ensureGfxState();
    if (!cue) return `<div class="gfx-empty-state">Select a design instance.</div>`;
    const channel = g.channels.find(ch => ch.id === cue.channelId) || g.channels[0];
    const output = GfxEngine.getOutput(cue.outputId);
    const caps = GfxEngine.getCueCapabilities(cue);
    return `
        <section class="gfx-config-card">
            <div class="gfx-config-heading"><div><span class="section-label">Channel arrangement</span><h2>${esc(channel.name)}</h2></div><span class="badge ${caps.browserOnly ? "cyan" : ""}">${caps.browserOnly ? "Browser required" : "Static MP eligible"}</span></div>
            <div class="gfx-fields-grid">
                <label class="field">Channel<select data-gfx-instance-prop="channelId">${g.channels.map(ch => `<option value="${esc(ch.id)}" ${ch.id === cue.channelId ? "selected" : ""}>${esc(ch.name)}</option>`).join("")}</select></label>
                <label class="field">Output<select data-gfx-instance-prop="outputId">${GfxEngine.getOutputs().map(o => `<option value="${esc(o.id)}" ${o.id === cue.outputId ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select></label>
                <label class="field">Layout<input data-gfx-channel-prop="${esc(channel.id)}:layout" value="${esc(channel.layout || "overlay")}"></label>
                <label class="field">Composition / downstream use<input data-gfx-channel-prop="${esc(channel.id)}:downstreamUse" value="${esc(channel.downstreamUse || "")}"></label>
            </div>
        </section>
        <section class="gfx-config-card">
            <span class="section-label">Delivery path</span>
            <div class="gfx-delivery-choice">
                <button class="btn ${channel.renderer !== "atemMp" ? "btn-accent-soft" : ""}" data-gfx-set-renderer="${esc(channel.id)}:webpage">Browser webpage</button>
                <button class="btn ${channel.renderer === "atemMp" ? "btn-accent-soft" : ""}" data-gfx-set-renderer="${esc(channel.id)}:atemMp" ${caps.browserOnly ? "disabled" : ""}>Prerendered ATEM MP</button>
            </div>
            ${caps.browserOnly ? `<div class="gfx-readiness warning">Dynamic fields, rows or timers make this instance browser-only.</div>` : ""}
            <div class="gfx-fields-grid">
                <label class="field">ATEM fill input<select data-gfx-channel-prop="${esc(channel.id)}:fillInput">${buildInputSelectOptions(channel.fillInput)}</select></label>
                <label class="field">ATEM key input<select data-gfx-channel-prop="${esc(channel.id)}:keyInput">${buildInputSelectOptions(channel.keyInput)}</select></label>
                <label class="field">Key / route target<select data-gfx-channel-prop="${esc(channel.id)}:autoKeyTarget">${buildAutoKeyTargetOptions(channel.autoKeyTarget || "none")}</select></label>
            </div>
            <div class="gfx-fields-grid">
                <label class="field">Output name<input data-gfx-outprop="${esc(output.id)}:name" value="${esc(output.name)}"></label>
                <label class="field">Output background<select data-gfx-outprop="${esc(output.id)}:bgMode">
                    <option value="transparent" ${output.bgMode === "transparent" ? "selected" : ""}>Transparent</option>
                    <option value="chromaGreen" ${output.bgMode === "chromaGreen" ? "selected" : ""}>Chroma green</option>
                    <option value="lumaBlack" ${output.bgMode === "lumaBlack" ? "selected" : ""}>Luma black</option>
                    <option value="keyMatte" ${output.bgMode === "keyMatte" ? "selected" : ""}>Key matte</option>
                </select></label>
                <label class="field">Add output<button class="btn btn-xs" id="btnGfxAddOutput">+ New output</button></label>
            </div>
            ${channel.renderer === "atemMp" && !caps.browserOnly ? `
                <div class="gfx-fields-grid">
                    <label class="field">Swap strategy<select id="selGfxSwapStrategy"><option value="fadeSwap" ${g.output.swapStrategy === "fadeSwap" ? "selected" : ""}>Fade-safe swap</option><option value="pingPong" ${g.output.swapStrategy === "pingPong" ? "selected" : ""}>Ping-pong</option><option value="cut" ${g.output.swapStrategy === "cut" ? "selected" : ""}>Cut</option></select></label>
                    <label class="field">Fade duration (ms)<input type="number" id="inpGfxFadeMs" value="${Number(g.output.fadeOutDurationMs) || 1000}" min="250" max="2500"></label>
                </div>
            ` : ""}
            <div class="field-row">
                <button class="btn btn-xs" id="btnGfxChannelOpenOutput" ${channel.renderer === "atemMp" ? "disabled" : ""}>Open webpage output</button>
                <button class="btn btn-xs" id="btnGfxChannelFillKey" ${channel.renderer === "atemMp" ? "disabled" : ""}>Open fill + key</button>
                <button class="btn btn-xs" id="btnGfxChannelBake" ${caps.browserOnly ? "disabled" : ""}>Pre-render selected rows</button>
            </div>
            <p class="muted">Configuration only. It does not reroute the ATEM; channel transport does that.</p>
        </section>`;
}

function renderConfigureValidationHtml(cue) {
    if (!cue) return `<div class="gfx-empty-state">Select a design instance.</div>`;
    const esc = AppUI.esc;
    const groups = GfxEngine.getFieldGroups(cue);
    const invalid = [];
    groups.forEach(group => group.rows.forEach((row, idx) => {
        const status = GfxEngine.getGroupRowStatus(cue, group.id, idx);
        if (!status.valid) invalid.push(`${group.name} row ${idx + 1}: ${status.reason}`);
    }));
    const caps = GfxEngine.getCueCapabilities(cue);
    const channel = GfxEngine.ensureGfxState().channels.find(ch => ch.id === cue.channelId);
    return `
        <section class="gfx-config-card">
            <span class="section-label">Readiness</span>
            <div class="gfx-readiness ${invalid.length ? "error" : "ok"}"><strong>${invalid.length ? "Needs attention" : "Ready to operate"}</strong><span>${invalid.length ? `${invalid.length} invalid required state(s) are hidden from Operate.` : "All required linked states are complete."}</span></div>
            ${invalid.map(msg => `<div class="gfx-validation-row"><span>!</span>${esc(msg)}</div>`).join("")}
            <div class="gfx-validation-row"><span>${caps.browserOnly ? "B" : "MP"}</span>${caps.browserOnly ? `Browser-only because: ${esc(caps.reasons.join(", "))}` : "Static Media Player prerendering is available."}</div>
            <div class="gfx-validation-row"><span>CH</span>${esc(channel?.name || cue.channelId)} -> ${esc(GfxEngine.getOutput(cue.outputId)?.name || cue.outputId)} using ${esc(channel?.renderer || "webpage")}</div>
        </section>`;
}

function renderOutputsWorkspaceHtml(g, outputId) {
    const esc = AppUI.esc;
    const output = GfxEngine.getOutputComposition(outputId) || GfxEngine.getOutputComposition(g.outputs[0]?.id);
    if (!output) return `<div class="gfx-empty-state">Create an output.</div>`;
    const available = g.cues.filter(c => !output.layers.some(layer => layer.designInstanceId === (c.designInstanceId || c.id)));
    return `
        <div class="gfx-task-layout gfx-outputs-layout" data-gfx-task="outputs">
            <aside class="gfx-output-rail">
                <div class="gfx-compact-head"><span class="section-label">Outputs</span><div class="field-row"><button class="btn btn-xs btn-accent-soft" id="btnGfxCreateOutput">+ Output</button><button class="btn btn-xs" id="btnGfxDeleteOutput" ${g.outputs.length > 1 ? "" : "disabled"} title="Delete selected output and move its cues to the first remaining output">Delete</button></div></div>
                ${g.outputs.map(item => `<button class="gfx-design-item ${item.id === output.id ? "active" : ""}" data-gfx-select-output="${esc(item.id)}"><strong>${esc(item.name)}</strong><span>${item.renderer === "atemMp" ? "Static MP" : "Webpage"} · ${item.layers?.length || 0} layers</span></button>`).join("")}
                <section class="gfx-output-summary">
                    <span class="section-label">Status</span>
                    <span class="badge green">${GfxEngine.getOutputSlots(output.id).some(slot => slot.state === "on") ? "LIVE" : "CLEAR"}</span>
                    <button class="btn btn-xs" id="btnGfxOpenSelectedOutput">Open browser output</button>
                    <button class="btn btn-xs" id="btnGfxOpenSelectedFillKey">Open fill + key</button>
                </section>
            </aside>
            <main class="gfx-output-main">
                <section class="gfx-output-heading">
                    <div><span class="section-label">Output composition</span><input id="inpGfxOutputName" value="${esc(output.name)}"></div>
                    <div class="field-row"><button class="btn btn-xs" id="btnGfxBakeOutput" ${output.layers.length && output.layers.every(layer => GfxEngine.getCueCapabilities(layer.designInstanceId).prerenderedMp) ? "" : "disabled"}>Pre-render static layers</button></div>
                </section>
                <section class="gfx-output-layers">
                    <div class="gfx-data-head"><div><strong>Ordered channels / layers</strong><span>Bottom-to-top composition</span></div>
                        <div class="field-row"><select id="selGfxAddLayer">${available.map(c => `<option value="${esc(c.designInstanceId || c.id)}">${esc(c.name)}</option>`).join("")}</select><button class="btn btn-xs btn-accent-soft" id="btnGfxAddOutputLayer" ${available.length ? "" : "disabled"}>+ Layer</button></div>
                    </div>
                    ${output.layers.map((layer, index) => {
                        const cue = GfxEngine.getCue(layer.designInstanceId);
                        const caps = GfxEngine.getCueCapabilities(cue);
                        const slot = GfxEngine.getSlot(output.id, layer.channelId);
                        return `<article class="gfx-output-layer ${slot?.state === "on" ? "on-air" : ""}">
                            <div class="gfx-layer-order"><button class="btn btn-xs" data-gfx-layer-move="${esc(layer.id)}:-1" ${index === 0 ? "disabled" : ""}>↑</button><span>${index + 1}</span><button class="btn btn-xs" data-gfx-layer-move="${esc(layer.id)}:1" ${index === output.layers.length - 1 ? "disabled" : ""}>↓</button></div>
                            <div class="gfx-layer-main"><strong>${esc(cue?.name || layer.designInstanceId)}</strong><span>${esc(layer.channelId)} · ${caps.browserOnly ? "browser only" : "static eligible"}</span></div>
                            <label class="check-row"><input type="checkbox" data-gfx-layer-visible="${esc(layer.id)}" ${layer.visible ? "checked" : ""}> Visible</label>
                            <select data-gfx-layer-channel="${esc(layer.id)}">${g.channels.map(ch => `<option value="${esc(ch.id)}" ${ch.id === layer.channelId ? "selected" : ""}>${esc(ch.name)}</option>`).join("")}</select>
                            <select data-gfx-layer-renderer="${esc(layer.id)}"><option value="webpage" ${GfxEngine.getEffectiveRenderer(cue) !== "atemMp" ? "selected" : ""}>Webpage dynamic</option><option value="atemMp" ${GfxEngine.getEffectiveRenderer(cue) === "atemMp" ? "selected" : ""} ${caps.browserOnly ? "disabled" : ""}>Static MP</option></select>
                            <button class="btn btn-xs" data-gfx-layer-remove="${esc(layer.id)}">Remove</button>
                        </article>`;
                    }).join("") || `<div class="gfx-empty-state">Add a Design instance as the first layer.</div>`}
                </section>
                <section class="gfx-output-settings">
                    <div class="gfx-fields-grid">
                        <label class="field">Background<select data-gfx-output-prop="bgMode"><option value="transparent" ${output.bgMode === "transparent" ? "selected" : ""}>Transparent</option><option value="chromaGreen" ${output.bgMode === "chromaGreen" ? "selected" : ""}>Chroma green</option><option value="lumaBlack" ${output.bgMode === "lumaBlack" ? "selected" : ""}>Luma black</option><option value="keyMatte" ${output.bgMode === "keyMatte" ? "selected" : ""}>Key matte</option></select></label>
                        <label class="field">Default renderer<select data-gfx-output-prop="renderer"><option value="webpage" ${output.renderer !== "atemMp" ? "selected" : ""}>Webpage / browser</option><option value="atemMp" ${output.renderer === "atemMp" ? "selected" : ""}>Static ATEM MP</option></select></label>
                        <label class="field">Fill input<select data-gfx-output-prop="fillInput">${buildInputSelectOptions(output.fillInput)}</select></label>
                        <label class="field">Key input<select data-gfx-output-prop="keyInput">${buildInputSelectOptions(output.keyInput)}</select></label>
                        <label class="field">Physical destination<select data-gfx-output-prop="autoKeyTarget">${buildAutoKeyTargetOptions(output.autoKeyTarget || "none")}</select></label>
                    </div>
                    <p class="muted">Output metadata does not reroute the ATEM. Routing occurs only through live output transport.</p>
                </section>
                <section class="gfx-output-preview-strip">
                    <span class="section-label">Compact composition preview</span>
                    <div class="gfx-output-thumb" id="gfxOutputThumb"></div>
                </section>
            </main>
        </div>`;
}

function wireTaskSelection(container, ctx) {
    container.querySelectorAll("[data-gfx-select], [data-gfx-cueid]").forEach(card => {
        card.addEventListener("click", event => {
            const nestedButton = event.target.closest("button");
            if (nestedButton && nestedButton !== card) return;
            const id = card.dataset.gfxSelect || card.dataset.gfxCueid;
            ctx.setSelectedCueId(id);
            const cue = GfxEngine.getCue(id);
            if (cue) {
                ctx.setActiveMonitorOutputId(cue.outputId);
                GfxEngine.previewCue(cue.id);
            }
            ctx.render(container);
        });
    });
}

function wireConfigureActions(container, cue) {
    if (!cue) return;
    container.querySelectorAll("[data-gfx-instance-prop]").forEach(el => {
        el.addEventListener("change", () => {
            GfxEngine.updateCue(cue.id, { [el.dataset.gfxInstanceProp]: el.value });
            render(container);
        });
    });
    container.querySelectorAll("[data-gfx-channel-prop]").forEach(el => {
        const eventName = el.tagName === "SELECT" ? "change" : "change";
        el.addEventListener(eventName, () => {
            const [channelId, prop] = el.dataset.gfxChannelProp.split(":");
            GfxEngine.updateChannel(channelId, { [prop]: el.value });
        });
    });
    container.querySelectorAll("[data-gfx-set-renderer]").forEach(btn => {
        btn.addEventListener("click", () => {
            const [channelId, renderer] = btn.dataset.gfxSetRenderer.split(":");
            GfxEngine.updateChannel(channelId, { renderer });
            render(container);
        });
    });
    container.querySelectorAll("[data-gfx-outprop]").forEach(el => {
        el.addEventListener("change", () => {
            const [outputId, prop] = el.dataset.gfxOutprop.split(":");
            GfxEngine.updateOutputTarget(outputId, { [prop]: el.value });
        });
    });
    container.querySelector("#btnGfxAddOutput")?.addEventListener("click", () => {
        const output = GfxEngine.addOutput(`GFX Output ${GfxEngine.getOutputs().length + 1}`);
        if (output) { activeMonitorOutputId = output.id; GfxEngine.updateCue(cue.id, { outputId: output.id }); render(container); }
    });
    container.querySelector("#selGfxSwapStrategy")?.addEventListener("change", e => GfxEngine.updateOutput({ swapStrategy: e.target.value }));
    container.querySelector("#inpGfxFadeMs")?.addEventListener("change", e => GfxEngine.updateOutput({ fadeOutDurationMs: Number(e.target.value) || 1000 }));
    container.querySelector("#btnGfxAddFieldGroup")?.addEventListener("click", () => {
        const tpl = GfxEngine.getTemplate(cue.templateId);
        const group = GfxEngine.addFieldGroup(cue.id, {
            name: `Linked Group ${GfxEngine.getFieldGroups(cue).length}`,
            fields: (tpl.fields || []).filter(fd => fd.runtime !== false).map(fd => ({ key: fd.key, label: fd.label })),
            rows: [{}]
        });
        if (group) render(container);
    });
    container.querySelectorAll("[data-gfx-add-group-row]").forEach(btn => {
        btn.addEventListener("click", () => {
            GfxEngine.addFieldGroupRow(cue.id, btn.dataset.gfxAddGroupRow, {});
            render(container);
        });
    });
    container.querySelectorAll("[data-gfx-group-row]").forEach(inp => {
        inp.addEventListener("change", () => {
            const [groupId, row, key] = inp.dataset.gfxGroupRow.split(":");
            GfxEngine.updateFieldGroupRow(cue.id, groupId, Number(row), { [key]: inp.value });
        });
    });
    container.querySelectorAll("[data-gfx-group-required]").forEach(chk => {
        chk.addEventListener("change", () => {
            const [groupId, key] = chk.dataset.gfxGroupRequired.split(":");
            const group = GfxEngine.getFieldGroups(cue).find(g => g.id === groupId);
            const required = new Set(group?.requiredFields || []);
            chk.checked ? required.add(key) : required.delete(key);
            GfxEngine.updateFieldGroup(cue.id, groupId, { requiredFields: [...required] });
            render(container);
        });
    });
    container.querySelectorAll("[data-gfx-group-blank]").forEach(el => {
        el.addEventListener("change", () => {
            GfxEngine.updateFieldGroup(cue.id, el.dataset.gfxGroupBlank, { optionalBlankMode: el.value });
        });
    });
    container.querySelectorAll("[data-gfx-field]").forEach(el => {
        const eventName = el.type === "checkbox" ? "change" : "input";
        el.addEventListener(eventName, () => {
            const val = el.type === "checkbox" ? el.checked : (el.type === "number" ? Number(el.value) : el.value);
            GfxEngine.setCueField(cue.id, el.dataset.gfxField, val);
        });
    });
    container.querySelector("#selGfxTimerMode")?.addEventListener("change", e => { GfxEngine.setTimerMode(cue.id, e.target.value); render(container); });
    container.querySelector("#inpGfxTimerHms")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { durationHms: e.target.value }));
    container.querySelector("#inpGfxTimerStart")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { startTime: e.target.value }));
    container.querySelector("#inpGfxTimerEnd")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { endTime: e.target.value }));
    container.querySelector("#chkGfxTrackEnd")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { trackWallClock: e.target.checked }));
    container.querySelector("#chkGfxOvertime")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { allowOvertime: e.target.checked }));
    container.querySelector("#inpGfxWarnHms")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { warnSec: parseDurationToSec(e.target.value) }));
    container.querySelector("#inpGfxDangerHms")?.addEventListener("change", e => GfxEngine.updateTimerConfig(cue.id, { dangerSec: parseDurationToSec(e.target.value) }));
    container.querySelector("#inpGfxTimerMsg")?.addEventListener("input", e => GfxEngine.updateTimerConfig(cue.id, { message: e.target.value }));
    container.querySelector("#btnGfxTimerMsgPush")?.addEventListener("click", () => GfxEngine.setTimerMessageLive(cue.id, true));
    container.querySelectorAll("[data-gfx-timer-field]").forEach(el => {
        el.addEventListener("change", () => {
            const key = el.dataset.gfxTimerField;
            if (key === "direction") GfxEngine.setTimerMode(cue.id, el.value === "countup" ? "countup" : "countdown");
            else GfxEngine.updateTimerConfig(cue.id, { [key]: el.value });
        });
    });
    container.querySelector("#btnGfxChannelOpenOutput")?.addEventListener("click", () => GfxEngine.openLiveOutputWindow({ outputId: cue.outputId }));
    container.querySelector("#btnGfxChannelFillKey")?.addEventListener("click", () => GfxEngine.openFillAndKeyPair({ outputId: cue.outputId }));
    container.querySelector("#btnGfxChannelBake")?.addEventListener("click", async () => {
        const result = await GfxEngine.bakeCueList(cue.id);
        AppUI.toast(`Pre-rendered ${result.length} state(s).`, "ok");
    });
}

function renderTaskWorkspace(bodyHost, container, g, cue, ctx) {
    const esc = AppUI.esc;
    const instances = g.cues;
    if (workflowMode === "design") {
        bodyHost.innerHTML = `
            <div class="gfx-task-layout gfx-design-layout" data-gfx-task="design">
                <aside class="gfx-design-library">${renderDesignLibraryHtml(cue)}</aside>
                <main class="gfx-canvas-workbench">
                    <div class="gfx-canvas-toolbar">
                        <strong>${cue ? esc(cue.name) : "Untitled design"}</strong>
                        <div class="field-row"><select id="selGfxBackdrop" title="Canvas backdrop">
                            <option value="cam" ${stageBackdrop === "cam" ? "selected" : ""}>Studio backdrop</option>
                            <option value="checker" ${stageBackdrop === "checker" ? "selected" : ""}>Transparency</option>
                            <option value="chroma" ${stageBackdrop === "chroma" ? "selected" : ""}>Chroma</option>
                        </select><button class="btn btn-xs ${showSafeGuides ? "btn-accent-soft" : ""}" id="btnGfxSafe">Safe guides</button></div>
                    </div>
                    <div class="gfx-stage-frame bg-${esc(stageBackdrop)}" id="gfxStudioStageFrame">
                        <div class="gfx-stage-scaler" id="gfxStudioScaler"><div class="gfx-stage-root" id="gfxStudioStageRoot"></div></div>
                        ${showSafeGuides ? `<div class="safe-guides"><div class="safe-action"></div><div class="safe-title"></div></div>` : ""}
                        <div class="gfx-stage-drag-surface" id="gfxStageDragSurface" title="Drag to position the design on the canvas"></div>
                    </div>
                    <div class="gfx-canvas-meta">1920 x 1080 · reusable design instance · ${esc(cue?.designInstanceId || "new")}</div>
                </main>
                <aside class="gfx-design-tools">${renderDesignToolsHtml(cue)}</aside>
            </div>`;
    } else if (workflowMode === "configure") {
        bodyHost.innerHTML = `
            <div class="gfx-task-layout gfx-configure-layout" data-gfx-task="configure">
                <aside class="gfx-instance-rail">
                    <div class="gfx-compact-head"><span class="section-label">Design instances</span><span class="badge">${instances.length}</span></div>
                    ${instances.map(item => `<button class="gfx-design-item ${item.id === cue?.id ? "active" : ""}" data-gfx-select="${esc(item.id)}"><strong>${esc(item.name)}</strong><span>${esc(item.channelId)} · ${esc(item.outputId)}</span></button>`).join("")}
                </aside>
                <main class="gfx-configure-main">
                    <nav class="gfx-task-tabs">
                        ${[["data","Data"],["fields","Fields & Runtime"],["timer","Timer"],["validation","Validation"]].map(([id,label]) => `<button class="${configureTab === id ? "active" : ""}" data-gfx-config-tab="${id}">${label}</button>`).join("")}
                    </nav>
                    <div class="gfx-config-content">
                        ${configureTab === "data" ? renderConfigureDataHtml(cue) : configureTab === "fields" ? renderConfigureFieldsHtml(cue) : configureTab === "timer" ? renderConfigureTimerHtml(cue) : renderConfigureValidationHtml(cue)}
                    </div>
                </main>
            </div>`;
    } else if (workflowMode === "outputs") {
        bodyHost.innerHTML = renderOutputsWorkspaceHtml(g, activeMonitorOutputId);
    } else {
        bodyHost.innerHTML = `
            <div class="gfx-task-layout gfx-operate-layout" data-gfx-task="operate">
                <aside class="gfx-operate-instances">
                    <div class="gfx-compact-head"><span class="section-label">Instances by channel</span></div>
                    ${g.channels.map(ch => `
                        <section class="gfx-op-channel">
                            <div class="gfx-channel-group-head"><strong>${esc(ch.name)}</strong></div>
                            ${instances.filter(item => (item.channelId || "main") === ch.id).map(item => {
                                const slot = GfxEngine.getSlot(item.outputId, item.channelId);
                                const live = slot?.state === "on" && slot.onAirCueId === item.id;
                                return `<button class="gfx-operate-instance ${item.id === cue?.id ? "active" : ""} ${live ? "on-air" : ""}" data-gfx-select="${esc(item.id)}"><span>${esc(item.name)}</span><span class="badge ${live ? "red" : ""}">${live ? "AIR" : "IDLE"}</span></button>`;
                            }).join("") || `<span class="muted">No instances</span>`}
                        </section>
                    `).join("")}
                </aside>
                <main class="gfx-operate-console">
                    <div class="gfx-operate-monitor-strip">
                        <div><span class="badge green">PREVIEW</span><strong>${esc(cue ? `${cue.name} · ${GfxEngine.getStagedCueFields(cue).title || "staged state"}` : "Select an instance")}</strong></div>
                        <div><span class="badge red">PROGRAM</span><strong>${esc(g.cues.find(item => {
                            if (cue && (item.outputId !== cue.outputId || item.channelId !== cue.channelId)) return false;
                            const slot = GfxEngine.getSlot(item.outputId, item.channelId);
                            return slot?.state === "on" && slot.onAirCueId === item.id;
                        })?.name || "Clear")}</strong></div>
                    </div>
                    <div class="gfx-operate-controls">${renderOperateControlsHtml(cue)}</div>
                </main>
            </div>`;
    }

    const frame = bodyHost.querySelector("#gfxStudioStageFrame");
    if (frame) {
        renderStageContent(bodyHost);
        updateStageScale(frame);
        if (_stageResizeObs) _stageResizeObs.disconnect();
        if (typeof ResizeObserver !== "undefined") {
            _stageResizeObs = new ResizeObserver(() => updateStageScale(frame));
            _stageResizeObs.observe(frame);
        }
    }

    wireTaskSelection(container, ctx);
    container.querySelectorAll("[data-gfx-config-tab]").forEach(btn => btn.addEventListener("click", () => {
        configureTab = btn.dataset.gfxConfigTab;
        render(container);
    }));
    container.querySelectorAll("[data-gfx-select-field]").forEach(btn => btn.addEventListener("click", () => {
        selectedDesignField = btn.dataset.gfxSelectField;
        render(container);
    }));
    container.querySelector("#chkGfxExposeRuntime")?.addEventListener("change", event => {
        if (!cue || !selectedDesignField) return;
        GfxEngine.updateCue(cue.id, { fieldRuntime: { ...(cue.fieldRuntime || {}), [selectedDesignField]: event.target.checked } });
    });
    container.querySelectorAll("[data-gfx-field-runtime]").forEach(chk => chk.addEventListener("change", () => {
        if (!cue) return;
        GfxEngine.updateCue(cue.id, { fieldRuntime: { ...(cue.fieldRuntime || {}), [chk.dataset.gfxFieldRuntime]: chk.checked } });
    }));
    [["#btnGfxAddTextObject", "text"], ["#btnGfxAddVisualObject", "shape"], ["#btnGfxAddTimerObject", "timer"]].forEach(([selector, kind]) => {
        container.querySelector(selector)?.addEventListener("click", () => {
            if (!cue) return;
            const tpl = GfxEngine.getTemplate(cue.templateId);
            if (tpl?.kind !== "visual") return;
            addDesignerElement(tpl.id, kind);
            openDesigner(tpl.id, container);
        });
    });
    container.querySelector("#btnGfxAddCue")?.addEventListener("click", () => openTemplatePickerModal(ctx, container));
    container.querySelector("#btnGfxBulkAdd")?.addEventListener("click", () => openBulkListModal(ctx, container));
    container.querySelector("#btnGfxBlankDesign")?.addEventListener("click", () => {
        const tpl = GfxEngine.addCustomTemplate({ kind: "visual", name: "Blank Design", elements: [] });
        studioMode = "designer";
        selectCustomTemplate(tpl.id);
        render(container);
    });
    container.querySelector("#btnGfxCustomHtml")?.addEventListener("click", () => {
        const tpl = GfxEngine.addCustomTemplate({ kind: "html", name: "HTML Design" });
        studioMode = "designer";
        selectCustomTemplate(tpl.id);
        render(container);
    });
    container.querySelector("#btnGfxEditSource")?.addEventListener("click", () => {
        const tpl = GfxEngine.getTemplate(cue?.templateId);
        if (tpl && (tpl.kind === "visual" || tpl.kind === "html")) {
            selectCustomTemplate(tpl.id);
            studioMode = "designer";
            render(container);
        } else {
            const copy = GfxEngine.duplicateTemplateAsCustom(cue?.templateId);
            if (copy) {
                GfxEngine.updateCue(cue.id, { templateId: copy.id });
                selectCustomTemplate(copy.id);
                studioMode = "designer";
                render(container);
                AppUI.toast("Created a detached editable copy; the built-in template is unchanged.", "ok");
            }
        }
    });
    container.querySelector("#inpGfxDesignName")?.addEventListener("change", e => GfxEngine.updateCue(cue.id, { name: e.target.value }));
    container.querySelector("#btnGfxDupCue")?.addEventListener("click", () => {
        const copy = GfxEngine.duplicateCue(cue.id);
        if (copy) { selectedCueId = copy.id; render(container); }
    });
    container.querySelector("#btnGfxDelCue")?.addEventListener("click", () => {
        GfxEngine.deleteCue(cue.id);
        selectedCueId = null;
        render(container);
    });
    container.querySelector("#selGfxBackdrop")?.addEventListener("change", e => {
        stageBackdrop = e.target.value;
        render(container);
    });
    container.querySelector("#btnGfxSafe")?.addEventListener("click", () => { showSafeGuides = !showSafeGuides; render(container); });
    container.querySelector("#selGfxPosMode")?.addEventListener("change", e => {
        GfxEngine.setCueTransform(cue.id, e.target.value === "freeform" ? { mode: "freeform" } : { mode: "preset", preset: e.target.value });
        render(container);
    });
    container.querySelector("#rngGfxScale")?.addEventListener("input", e => GfxEngine.setCueTransform(cue.id, { scale: Number(e.target.value) }));
    container.querySelector("#rngGfxPosX")?.addEventListener("input", e => GfxEngine.setCueTransform(cue.id, { x: Number(e.target.value) }));
    container.querySelector("#rngGfxPosY")?.addEventListener("input", e => GfxEngine.setCueTransform(cue.id, { y: Number(e.target.value) }));
    container.querySelector("#btnGfxResetTransform")?.addEventListener("click", () => { GfxEngine.resetCueTransform(cue.id); render(container); });
    container.querySelector("#gfxStageDragSurface")?.addEventListener("pointerdown", event => {
        if (!cue) return;
        event.preventDefault();
        const frame = container.querySelector("#gfxStudioStageFrame");
        const rect = frame?.getBoundingClientRect();
        if (!rect?.width) return;
        const initial = normalizeCueTransform(cue.transform);
        const startX = event.clientX;
        const startY = event.clientY;
        const move = next => {
            const x = Number(initial.x || 0) + ((next.clientX - startX) / rect.width) * 100;
            const y = Number(initial.y || 0) + ((next.clientY - startY) / rect.height) * 100;
            GfxEngine.setCueTransform(cue.id, { mode: "freeform", x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) });
            renderStageContent(container);
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
            render(container);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
    });
    container.querySelectorAll("[data-gfx-stage-row]").forEach(btn => btn.addEventListener("click", () => {
        const [id, groupId, row] = btn.dataset.gfxStageRow.split(":");
        if (GfxEngine.stageCueItem(id, Number(row), groupId)) render(container);
    }));
    container.querySelector("#btnGfxOperateTake")?.addEventListener("click", () => { if (cue) GfxEngine.takeCue(cue.id); });
    container.querySelector("#btnGfxOperateOut")?.addEventListener("click", () => { if (cue) GfxEngine.outSlot(cue.outputId, cue.channelId); });
    container.querySelector("#btnGfxOpPrev")?.addEventListener("click", () => {
        const group = GfxEngine.getFieldGroups(cue)[0];
        if (group?.rows?.length) {
            for (let offset = 1; offset <= group.rows.length; offset++) {
                const idx = (group.stagedRowIndex - offset + group.rows.length) % group.rows.length;
                if (GfxEngine.getGroupRowStatus(cue, group.id, idx).valid) {
                    GfxEngine.stageCueItem(cue.id, idx, group.id);
                    break;
                }
            }
            render(container);
        }
    });
    container.querySelector("#btnGfxOpNext")?.addEventListener("click", () => {
        const group = GfxEngine.getFieldGroups(cue)[0];
        if (group?.rows?.length) {
            if (GfxEngine.stageCueItem(cue.id, GfxEngine.getNextValidRowIndex(cue, group, group.stagedRowIndex), group.id)) render(container);
        }
    });
    container.querySelector("#btnGfxOpTimerStart")?.addEventListener("click", () => {
        if (!cue) return;
        const timer = GfxEngine.ensureGfxState().timers?.[cue.id];
        if (!timer) return;
        timer.running ? GfxEngine.timerPause(cue.id) : GfxEngine.timerStart(cue.id);
        render(container);
    });
    container.querySelector("#btnGfxOpTimerStop")?.addEventListener("click", () => {
        if (cue && GfxEngine.ensureGfxState().timers?.[cue.id]) {
            GfxEngine.timerStop(cue.id);
            render(container);
        }
    });
    container.querySelector("#btnGfxOpReset")?.addEventListener("click", () => {
        if (!cue) return;
        if (GfxEngine.ensureGfxState().timers?.[cue.id]) GfxEngine.timerReset(cue.id);
        const primary = GfxEngine.getFieldGroups(cue)[0];
        if (primary?.rows?.length) {
            for (let idx = 0; idx < primary.rows.length; idx++) {
                if (GfxEngine.stageCueItem(cue.id, idx, primary.id)) break;
            }
        }
        render(container);
    });
    container.querySelector("#btnGfxClearField")?.addEventListener("click", () => {
        const field = container.querySelector("#selGfxClearField")?.value;
        if (cue && field) GfxEngine.setCueField(cue.id, field, "");
    });
    container.querySelectorAll("[data-gfx-runtime]").forEach(btn => btn.addEventListener("click", () => {
        if (!cue) return;
        const action = btn.dataset.gfxRuntime;
        if (action === "start") GfxEngine.timerStart(cue.id);
        else if (action === "pause") GfxEngine.timerPause(cue.id);
        else if (action === "stop") GfxEngine.timerStop(cue.id);
        else if (action === "reset") GfxEngine.timerReset(cue.id);
        render(container);
    }));
    container.querySelectorAll("[data-gfx-runtime-adjust]").forEach(btn => btn.addEventListener("click", () => {
        if (cue) { GfxEngine.timerAdjustSec(cue.id, Number(btn.dataset.gfxRuntimeAdjust)); render(container); }
    }));
    container.querySelectorAll("[data-gfx-select-output]").forEach(btn => btn.addEventListener("click", () => {
        activeMonitorOutputId = btn.dataset.gfxSelectOutput;
        render(container);
    }));
    container.querySelector("#btnGfxCreateOutput")?.addEventListener("click", () => {
        const output = GfxEngine.addOutput(`Output ${GfxEngine.getOutputs().length + 1}`);
        activeMonitorOutputId = output.id;
        render(container);
    });
    container.querySelector("#btnGfxDeleteOutput")?.addEventListener("click", () => {
        if (!GfxEngine.deleteOutput(activeMonitorOutputId)) {
            AppUI.toast("At least one GFX output is required.", "info");
            return;
        }
        activeMonitorOutputId = GfxEngine.getOutputs()[0]?.id || "program";
        render(container);
    });
    container.querySelector("#inpGfxOutputName")?.addEventListener("change", event => {
        GfxEngine.updateOutputTarget(activeMonitorOutputId, { name: event.target.value });
        render(container);
    });
    container.querySelectorAll("[data-gfx-output-prop]").forEach(el => el.addEventListener("change", () => {
        GfxEngine.updateOutputTarget(activeMonitorOutputId, { [el.dataset.gfxOutputProp]: el.value });
        render(container);
    }));
    container.querySelector("#btnGfxAddOutputLayer")?.addEventListener("click", () => {
        const id = container.querySelector("#selGfxAddLayer")?.value;
        if (id) { GfxEngine.addOutputLayer(activeMonitorOutputId, id); render(container); }
    });
    container.querySelectorAll("[data-gfx-layer-move]").forEach(btn => btn.addEventListener("click", () => {
        const [layerId, delta] = btn.dataset.gfxLayerMove.split(":");
        GfxEngine.moveOutputLayer(activeMonitorOutputId, layerId, Number(delta));
        render(container);
    }));
    container.querySelectorAll("[data-gfx-layer-visible]").forEach(chk => chk.addEventListener("change", () => {
        GfxEngine.updateOutputLayer(activeMonitorOutputId, chk.dataset.gfxLayerVisible, { visible: chk.checked });
    }));
    container.querySelectorAll("[data-gfx-layer-channel]").forEach(el => el.addEventListener("change", () => {
        GfxEngine.updateOutputLayer(activeMonitorOutputId, el.dataset.gfxLayerChannel, { channelId: el.value });
    }));
    container.querySelectorAll("[data-gfx-layer-renderer]").forEach(el => el.addEventListener("change", () => {
        GfxEngine.updateOutputLayer(activeMonitorOutputId, el.dataset.gfxLayerRenderer, { renderer: el.value });
        render(container);
    }));
    container.querySelectorAll("[data-gfx-layer-remove]").forEach(btn => btn.addEventListener("click", () => {
        GfxEngine.removeOutputLayer(activeMonitorOutputId, btn.dataset.gfxLayerRemove);
        render(container);
    }));
    container.querySelector("#btnGfxOpenSelectedOutput")?.addEventListener("click", () => GfxEngine.openLiveOutputWindow({ outputId: activeMonitorOutputId }));
    container.querySelector("#btnGfxOpenSelectedFillKey")?.addEventListener("click", () => GfxEngine.openFillAndKeyPair({ outputId: activeMonitorOutputId }));
    container.querySelector("#btnGfxBakeOutput")?.addEventListener("click", async () => {
        const output = GfxEngine.getOutputComposition(activeMonitorOutputId);
        for (const layer of output?.layers || []) await GfxEngine.bakeCueList(layer.designInstanceId);
        AppUI.toast("Static output layers pre-rendered.", "ok");
    });
    const outputThumb = container.querySelector("#gfxOutputThumb");
    if (outputThumb) {
        const output = GfxEngine.getOutputComposition(activeMonitorOutputId);
        outputThumb.innerHTML = (output?.layers || []).filter(layer => layer.visible).map(layer => {
            const cue = GfxEngine.getCue(layer.designInstanceId);
            return cue ? `<div class="gfx-output-thumb-layer">${GfxEngine.renderCueHtml(cue, { animState: "idle" }).html}</div>` : "";
        }).join("");
    }
    wireConfigureActions(container, cue);
}
function renderOperateControlsHtml(cue) {
    const esc = AppUI.esc;
    if (!cue) return `<p class="muted">Select a design instance.</p>`;
    const groups = GfxEngine.getFieldGroups(cue);
    const timer = GfxEngine.ensureGfxState().timers?.[cue.id];
    const primary = groups[0];
    const hasValidRows = !!primary?.rows?.length && primary.rows.some((_, idx) => GfxEngine.getGroupRowStatus(cue, primary.id, idx).valid);
    const canTakeStaged = groups.every(group =>
        !group.rows.length || GfxEngine.getGroupRowStatus(cue, group.id, group.stagedRowIndex ?? group.appliedRowIndex ?? 0).valid
    );
    const clearableFields = (GfxEngine.getTemplate(cue.templateId).fields || []).filter(fd => fd.runtime !== false && fd.showInOperate !== false);
    const currentLabel = primary?.rows?.[primary.appliedRowIndex] ? primary.fields.map(fd => primary.rows[primary.appliedRowIndex][fd.key]).filter(Boolean).join(" · ") : cue.name;
    const nextLabel = primary?.rows?.[primary.stagedRowIndex] ? primary.fields.map(fd => primary.rows[primary.stagedRowIndex][fd.key]).filter(Boolean).join(" · ") : "No staged record";
    const timerState = timer ? computeTimerState(timer, Date.now()) : null;
    const plannedEnd = timer?.endTime || "";
    const estimatedEnd = timer?.running && timerState ? new Date(Date.now() + Math.max(0, Number(timerState.sec) || 0) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : plannedEnd || "—";
    const scheduleDelta = plannedEnd && timerState ? (parseDurationToSec(plannedEnd) - Math.round(Date.now() / 1000) % 86400) : null;
    const pace = scheduleDelta === null ? "READY" : (timerState.isOver ? "OVER" : scheduleDelta < 0 ? "UNDER" : "ON TIME");
    return `
        <div class="gfx-console-object">
            <div><span class="section-label">CURRENT OBJECT</span><strong>${esc(currentLabel || cue.name)}</strong></div>
            <div><span class="section-label">NEXT / STAGED</span><strong>${esc(nextLabel)}</strong></div>
        </div>
        <div class="gfx-console-transport" aria-label="GFX transport">
            <button class="btn" id="btnGfxOpPrev" ${hasValidRows ? "" : "disabled"}>Prev</button>
            <button class="btn" id="btnGfxOpTimerStart" ${timer ? "" : "disabled"}>${timer?.running ? "Pause" : "Start"}</button>
            <button class="btn" id="btnGfxOpTimerStop" ${timer ? "" : "disabled"}>Stop</button>
            <button class="btn" id="btnGfxOpNext" ${hasValidRows ? "" : "disabled"}>Next</button>
            <button class="btn btn-pgm solid" id="btnGfxOperateTake" ${GfxEngine.isCueComposed(cue) && canTakeStaged ? "" : "disabled"} title="${!GfxEngine.isCueComposed(cue) ? "Add this design to an output composition first" : !canTakeStaged ? "Stage a complete record before taking" : "Take staged graphic"}">TAKE</button>
            <button class="btn" id="btnGfxOperateOut">OUT</button>
            <button class="btn" id="btnGfxOpReset">Reset</button>
        </div>
        ${groups.filter(g => g.rows.length).map(group => `
            <div class="gfx-operate-records">
                <div class="field-row" style="justify-content:space-between;">
                    <strong>${esc(group.name)}</strong>
                    <span class="badge">${group.stagedRowIndex + 1}/${group.rows.length}</span>
                </div>
                ${group.rows.map((row, idx) => {
                    const status = GfxEngine.getGroupRowStatus(cue, group.id, idx);
                    if (status.hidden) return "";
                    const summary = group.fields.filter(fd => fd.runtime !== false).map(fd => row[fd.key]).filter(Boolean).join(" · ") || `Record ${idx + 1}`;
                    return `<button class="gfx-record-button ${idx === group.stagedRowIndex ? "active" : ""}" data-gfx-stage-row="${esc(cue.id)}:${esc(group.id)}:${idx}">${esc(summary)}</button>`;
                }).join("")}
            </div>
        `).join("")}
        ${timer ? `
            <div class="gfx-runtime-timer">
                <div class="gfx-runtime-heading"><span>${esc(timer.message || cue.name)}</span><span class="badge ${pace === "OVER" ? "red" : pace === "ON TIME" ? "green" : ""}">${pace}</span></div>
                <div class="gfx-runtime-value">${esc(timerState.display)}</div>
                <dl class="gfx-timer-readouts">
                    <div><dt>Current clock</dt><dd>${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</dd></div>
                    <div><dt>Planned end</dt><dd>${esc(plannedEnd || "—")}</dd></div>
                    <div><dt>Estimated end</dt><dd>${esc(estimatedEnd)}</dd></div>
                </dl>
                <div class="field-row"><button class="btn btn-xs" data-gfx-runtime-adjust="-60">-1m</button><button class="btn btn-xs" data-gfx-runtime-adjust="60">+1m</button></div>
            </div>
        ` : ""}
        <div class="field-row" style="gap:5px;">
            <select id="selGfxClearField" style="flex:1;">
                ${clearableFields.map(fd => `<option value="${esc(fd.key)}">${esc(fd.label || fd.key)}</option>`).join("")}
            </select>
            <button class="btn btn-xs" id="btnGfxClearField" ${clearableFields.length ? "" : "disabled"}>Clear Field</button>
        </div>
        `;
}

function buildInputSelectOptions(selectedVal) {
    const esc = AppUI.esc;
    const inputCount = getProfile?.()?.inputs || 4;
    let html = `<option value="">None (Manual)</option>`;
    for (let i = 1; i <= inputCount; i++) {
        const id = `input${i}`;
        const lbl = typeof getSourceDisplayName === "function" ? getSourceDisplayName(id) : `Input ${i}`;
        html += `<option value="${id}" ${selectedVal === id ? "selected" : ""}>${esc(lbl)}</option>`;
    }
    return html;
}

function buildAutoKeyTargetOptions(selectedVal) {
    const p = getProfile?.() || {};
    const maxDsk = p.downstreamKeyers ?? 1;
    const maxMe = p.me || 1;
    const maxUsk = typeof getUpstreamKeyersPerME === "function" ? getUpstreamKeyersPerME(p) : 2;
    const maxAux = p.assignableOutputs || 0;
    const opts = [{ v: "none", l: "None (Manual Control)" }];
    for (let d = 0; d < maxDsk; d++) opts.push({ v: `dsk:${d}`, l: `Auto Key: DSK ${d + 1}` });
    for (let m = 0; m < maxMe; m++) {
        for (let u = 0; u < maxUsk; u++) {
            opts.push({ v: `me${m}:usk:${u}`, l: `Auto Key: M/E ${m + 1} USK ${u + 1}` });
        }
    }
    for (let a = 1; a <= maxAux; a++) opts.push({ v: `aux:${a}`, l: `Auto Route: Aux ${a}` });
    return opts.map(o => `<option value="${o.v}" ${selectedVal === o.v ? "selected" : ""}>${AppUI.esc(o.l)}</option>`).join("");
}

function render(container) {
    ensureGfxCssInjected();
    const g = GfxEngine.ensureGfxState();
    const cue = getSelectedCue();
    const monOut = GfxEngine.getOutput(activeMonitorOutputId);
    activeMonitorOutputId = monOut?.id || "program";

    const ctx = {
        getSelectedCueId: () => selectedCueId,
        setSelectedCueId: (id) => { selectedCueId = id; },
        getOutputFilter: () => outputFilter,
        setOutputFilter: (v) => { outputFilter = v; },
        getActiveMonitorOutputId: () => activeMonitorOutputId,
        setActiveMonitorOutputId: (id) => { activeMonitorOutputId = id; },
        openDesigner: (tplId) => openDesigner(tplId, container),
        render
    };

    container.innerHTML = `
        <div class="gfx-view">
            <div class="gfx-workflow-bar">
                <div class="seg gfx-mode-switch" title="GFX Studio workflow">
                    <button class="seg-item ${workflowMode === "design" ? "active" : ""}" data-gfx-workflow="design">DESIGN</button>
                    <button class="seg-item ${workflowMode === "configure" ? "active" : ""}" data-gfx-workflow="configure">CONFIGURE</button>
                    <button class="seg-item ${workflowMode === "outputs" ? "active" : ""}" data-gfx-workflow="outputs">OUTPUTS</button>
                    <button class="seg-item ${workflowMode === "operate" ? "active" : ""}" data-gfx-workflow="operate">OPERATE</button>
                </div>
                <span class="gfx-mode-summary">${workflowMode === "design" ? "Canvas-first reusable design" : workflowMode === "configure" ? "Instance data, fields and timing" : workflowMode === "outputs" ? "Output-owned composition and delivery" : "Direct channel controls"}</span>
                ${studioMode === "designer" && workflowMode === "design" ? `<button class="btn btn-xs" id="btnGfxDesignerToggle">&larr; Design canvas</button>` : ""}
            </div>

            <div id="gfxWorkspaceBody" style="flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden;"></div>
        </div>
    `;

    // Wire Subbar buttons
    container.querySelectorAll("[data-gfx-workflow]").forEach(btn => {
        btn.addEventListener("click", () => {
            workflowMode = btn.dataset.gfxWorkflow;
            studioMode = "rundown";
            if (workflowMode === "configure") configureTab = "data";
            render(container);
        });
    });
    container.querySelector("#btnGfxDesignerToggle")?.addEventListener("click", () => {
        studioMode = studioMode === "designer" ? "rundown" : "designer";
        render(container);
    });
    container.querySelectorAll("[data-gfx-mode]").forEach(btn => {
        btn.addEventListener("click", () => {
            GfxEngine.updateOutput({ mode: btn.dataset.gfxMode });
            render(container);
        });
    });
    container.querySelector("#btnGfxTakeSelected")?.addEventListener("click", () => { if (cue) GfxEngine.takeCue(cue.id); });
    container.querySelector("#btnGfxOutAll")?.addEventListener("click", () => GfxEngine.outAll());
    container.querySelector("#btnGfxPushMP")?.addEventListener("click", () => {
        if (cue) GfxEngine.takeCue(cue.id, { modeOverride: "atemMp" });
    });
    container.querySelector("#btnGfxBakeAll")?.addEventListener("click", async () => {
        const res = await GfxEngine.bakeAllCues();
        AppUI.toast(`Pre-baked ${res.length} still(s) into Media Pool.`, "ok");
    });
    container.querySelector("#btnGfxOpenLive")?.addEventListener("click", () => {
        GfxEngine.openLiveOutputWindow({ outputId: activeMonitorOutputId });
    });
    container.querySelector("#btnGfxOpenFillKey")?.addEventListener("click", () => {
        GfxEngine.openFillAndKeyPair({ outputId: activeMonitorOutputId });
    });
    container.querySelector("#btnGfxCopyUrl")?.addEventListener("click", () => {
        const url = GfxEngine.getLiveOutputUrl({ outputId: activeMonitorOutputId, bg: monOut?.bgMode || "transparent" });
        navigator.clipboard?.writeText?.(url).catch(() => {});
        AppUI.toast(`Output URL: ${url}`, "ok");
    });

    const bodyHost = container.querySelector("#gfxWorkspaceBody");
    if (studioMode === "designer") {
        if (_stageResizeObs) { _stageResizeObs.disconnect(); _stageResizeObs = null; }
        renderDesignerView(bodyHost, {
            getActiveMonitorOutputId: () => activeMonitorOutputId,
            onCreatedCueFromDesigner: (newCue) => {
                selectedCueId = newCue.id;
                studioMode = "rundown";
                render(container);
            }
        });
        return;
    }
    cleanupDesigner();

    renderTaskWorkspace(bodyHost, container, g, cue, ctx);
    if (typeof enhanceRangeInputs === "function") enhanceRangeInputs(container);
}

function openDesigner(tplId = null, container = document.getElementById("appViewport")) {
    workflowMode = "design";
    studioMode = "designer";
    if (tplId) selectCustomTemplate(tplId);
    if (container) render(container);
}

function nudgeSelectedCue(dxPct = 0, dyPct = 0) {
    if (studioMode !== "rundown") return false;
    const cue = getSelectedCue();
    if (!cue) return false;
    const cur = normalizeCueTransform(cue.transform);
    const wasPreset = cur.mode !== "freeform";
    const tr = GfxEngine.setCueTransform(cue.id, {
        mode: "freeform",
        x: Number((Number(cur.x || 0) + dxPct).toFixed(2)),
        y: Number((Number(cur.y || 0) + dyPct).toFixed(2))
    });
    const vp = document.getElementById("appViewport");
    if (vp) {
        if (wasPreset) {
            render(vp);
        } else {
            renderStageContent(vp);
            const roX = vp.querySelector('[data-ro="gfxX"]');
            const roY = vp.querySelector('[data-ro="gfxY"]');
            const rngX = vp.querySelector("#rngGfxPosX");
            const rngY = vp.querySelector("#rngGfxPosY");
            if (roX && tr) roX.value = tr.x.toFixed(1);
            if (roY && tr) roY.value = tr.y.toFixed(1);
            if (rngX && tr) rngX.value = String(tr.x);
            if (rngY && tr) rngY.value = String(tr.y);
        }
    }
    return true;
}

function renderLiveTick() {
    const vp = document.getElementById("appViewport");
    if (!vp || studioMode === "designer") return;
    renderStageContent(vp);
    const cue = getSelectedCue();
    const tVal = vp.querySelector("#gfxInspectorTimerVal");
    if (cue && tVal) {
        const timer = GfxEngine.ensureGfxState().timers?.[cue.id];
        if (timer) tVal.textContent = computeTimerState(timer, Date.now()).display;
    }
}

const ViewGfx = {
    render,
    renderLiveTick,
    openDesigner,
    nudgeSelectedCue,
    getSelectedCueId: () => selectedCueId,
    setSelectedCueId: (id) => { selectedCueId = id; },
    getStudioMode: () => studioMode
};

if (typeof window !== "undefined") {
    window.ViewGfx = ViewGfx;
}
export { ViewGfx };
export default ViewGfx;

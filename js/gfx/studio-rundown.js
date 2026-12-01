// =========================================================================
// GFX RUNDOWN AND TEMPLATE PICKER (js/gfx/studio-rundown.js)
// Owner: GFX rundown interaction. Renders cue rows, output filtering, template selection, and bulk Data List/import controls for `ViewGfx`.
// Exports/entry points: ESM `renderRundownHtml` and `wireRundownEvents` plus focused bulk/template helpers.
// Load: ESM after GfxEngine/templates and `AppUI`; receives selected cue/output getters and rerender callbacks from `ViewGfx`.
// State/resources: reads/writes `state.gfx` through GfxEngine; owns no persistent selection beyond supplied view context.
// Flow: cue/template/data-list controls -> GfxEngine CRUD/reorder/take/off operations -> coordinator rerenders the rundown and stage.
// Troubleshoot: inspect output filter and cue ID first, then row `data-*` wiring and the GfxEngine mutation/notify call.
// =========================================================================

import { GfxEngine } from "./engine.js";

export function renderRundownHtml(stateGfx, ctx) {
    const esc = AppUI.esc;
    const outFilter = ctx.getOutputFilter();
    const selectedCueId = ctx.getSelectedCueId();
    const outputs = GfxEngine.getOutputs();
    const filteredCues = stateGfx.cues.filter(c => outFilter === "all" || (c.outputId || "program") === outFilter);

    return `
        <div class="gfx-col-head">
            <div class="field-row" style="justify-content:space-between;">
                <span class="section-label" style="margin:0;">Show Rundown</span>
                <div class="field-row" style="gap:4px;">
                    <button class="btn btn-xs btn-accent-soft" id="btnGfxAddCue" title="Create new graphic cue from template">+ Add Cue</button>
                    <button class="btn btn-xs" id="btnGfxBulkAdd" title="Paste speakers, timers or Q&A rows into active cue">📋 List</button>
                </div>
            </div>
            <div class="field-row" style="justify-content:space-between;">
                <span class="muted" style="font-size:10.5px;">Rundown filter</span>
            </div>
            <div class="seg" style="width:100%; overflow-x:auto;">
                <button class="seg-item ${outFilter === "all" ? "active" : ""}" data-gfx-outfilter="all" style="flex:1; font-size:10.5px;">All</button>
                ${outputs.map(o => `
                    <button class="seg-item ${outFilter === o.id ? "active" : ""}" data-gfx-outfilter="${esc(o.id)}" style="flex:1; font-size:10.5px;">${esc(o.name)}</button>
                `).join("")}
            </div>
        </div>
        <div class="gfx-rundown-list">
            ${filteredCues.length ? filteredCues.map(cue => {
                const tpl = GfxEngine.getTemplate(cue.templateId);
                const outObj = GfxEngine.getOutput(cue.outputId);
                const slot = GfxEngine.getSlot(cue.outputId, cue.channelId);
                const isOnAir = slot?.state === "on" && slot.onAirCueId === cue.id;
                const isPreview = slot?.previewCueId === cue.id;
                const isSel = cue.id === selectedCueId;
                const resolved = GfxEngine.resolveCueFields(cue);
                const summary = resolved.title || resolved.author || resolved.heading || resolved.label || resolved.teamA || resolved.text || tpl.name;
                const itemCount = Array.isArray(cue.items) ? cue.items.length : 0;
                const canTakeStaged = GfxEngine.getFieldGroups(cue).every(group =>
                    !group.rows.length || GfxEngine.getGroupRowStatus(cue, group.id, group.stagedRowIndex ?? group.appliedRowIndex ?? 0).valid
                );

                return `
                    <div class="gfx-cue-card ${isSel ? "selected" : ""} ${isOnAir ? "on-air" : ""}" data-gfx-cueid="${esc(cue.id)}">
                        <div class="gfx-cue-title-row">
                            <span class="gfx-cue-name">${esc(cue.name)}</span>
                            <div class="field-row" style="gap:4px; flex-shrink:0;">
                                ${isOnAir ? `<span class="badge red">AIR</span>` : (isPreview ? `<span class="badge green">PVW</span>` : "")}
                                <span class="badge" title="Cue destination output and channel">${esc(outObj?.name || "Program")} / ${esc(cue.channelId || "main")}</span>
                            </div>
                        </div>
                        <div class="gfx-cue-sub">${esc(summary)}${itemCount > 0 ? ` · ${cue.activeItemIndex + 1}/${itemCount}` : ""}</div>
                        <div class="field-row" style="justify-content:space-between; margin-top:2px;">
                            <div class="field-row" style="gap:3px;">
                                <button class="btn btn-xs ${isOnAir ? "btn-pgm solid" : "btn-accent-soft"}" data-gfx-take="${esc(cue.id)}" ${GfxEngine.isCueComposed?.(cue) && canTakeStaged ? "" : "disabled"} title="${!GfxEngine.isCueComposed?.(cue) ? "Add this design to an output composition first" : !canTakeStaged ? "Stage a complete record first" : ""}">${isOnAir ? "Update" : "Take"}</button>
                                ${isOnAir ? `<button class="btn btn-xs" data-gfx-out="${esc(cue.outputId || "program")}:${esc(cue.channelId)}">Out</button>` : `<button class="btn btn-xs" data-gfx-pvw="${esc(cue.id)}">Pvw</button>`}
                            </div>
                            ${itemCount > 1 ? `
                                <div class="field-row" style="gap:2px;">
                                    <button class="btn btn-xs" data-gfx-step="${esc(cue.id)}:-1" title="Previous list item">◀</button>
                                    <button class="btn btn-xs" data-gfx-step="${esc(cue.id)}:1" title="Next list item">▶</button>
                                </div>
                            ` : `<span class="muted" style="font-size:10px;">${cue.channelId} · ${cue.updateMode === "partial" ? "Partial" : "Animate"}</span>`}
                        </div>
                    </div>
                `;
            }).join("") : `<p class="muted" style="font-size:12px; text-align:center; padding:18px 8px;">No cues assigned to this output. Click <strong>+ Add Cue</strong> above.</p>`}
        </div>
    `;
}

export function wireRundownEvents(container, ctx) {
    container.querySelectorAll("[data-gfx-outfilter]").forEach(btn => {
        btn.addEventListener("click", () => {
            const nextFilter = btn.dataset.gfxOutfilter;
            ctx.setOutputFilter(nextFilter);
            if (nextFilter !== "all") ctx.setActiveMonitorOutputId(nextFilter);
            ctx.render(container);
        });
    });

    container.querySelectorAll("[data-gfx-cueid]").forEach(card => {
        card.addEventListener("click", (e) => {
            if (e.target.closest("button")) return;
            const cueId = card.dataset.gfxCueid;
            const cue = GfxEngine.getCue(cueId);
            ctx.setSelectedCueId(cueId);
            if (cue?.outputId) ctx.setActiveMonitorOutputId(cue.outputId);
            GfxEngine.previewCue(cueId);
            ctx.render(container);
        });
    });

    container.querySelectorAll("[data-gfx-take]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const cue = GfxEngine.getCue(btn.dataset.gfxTake);
            ctx.setSelectedCueId(btn.dataset.gfxTake);
            if (cue?.outputId) ctx.setActiveMonitorOutputId(cue.outputId);
            GfxEngine.takeCue(btn.dataset.gfxTake);
        });
    });

    container.querySelectorAll("[data-gfx-pvw]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const cue = GfxEngine.getCue(btn.dataset.gfxPvw);
            ctx.setSelectedCueId(btn.dataset.gfxPvw);
            if (cue?.outputId) ctx.setActiveMonitorOutputId(cue.outputId);
            GfxEngine.previewCue(btn.dataset.gfxPvw);
        });
    });

    container.querySelectorAll("[data-gfx-out]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const [outId, chId] = btn.dataset.gfxOut.split(":");
            GfxEngine.outSlot(outId, chId);
        });
    });

    container.querySelectorAll("[data-gfx-step]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const [id, delta] = btn.dataset.gfxStep.split(":");
            ctx.setSelectedCueId(id);
            GfxEngine.stepCueItem(id, Number(delta) || 1);
        });
    });

    container.querySelector("#btnGfxAddCue")?.addEventListener("click", () => openTemplatePickerModal(ctx, container));
    container.querySelector("#btnGfxBulkAdd")?.addEventListener("click", () => openBulkListModal(ctx, container));
}

export function openTemplatePickerModal(ctx, hostContainer) {
    document.getElementById("gfxModalHost")?.remove();
    const esc = AppUI.esc;
    const all = GfxEngine.getAllTemplates();
    const targetOutId = ctx.getOutputFilter() !== "all"
        ? ctx.getOutputFilter()
        : (ctx.getActiveMonitorOutputId?.() || GfxEngine.getOutputs()[0]?.id || "program");
    const targetOut = GfxEngine.getOutput(targetOutId);

    const dlg = document.createElement("div");
    dlg.id = "gfxModalHost";
    dlg.className = "overlay-backdrop";
    dlg.innerHTML = `
        <div class="modal-box" role="dialog" aria-label="Choose Broadcast GFX Template" style="width:760px; max-width:92vw;">
            <div class="modal-head">
                <h3>Choose Broadcast GFX Template <span class="badge cyan" style="margin-left:6px;">Target: ${esc(targetOut?.name || "Program")}</span></h3>
                <button class="btn btn-sm btn-ghost" id="btnCloseGfxPicker">✕</button>
            </div>
            <div class="modal-body">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding-bottom:6px; border-bottom:1px solid var(--border);">
                    <span class="muted" style="font-size:11.5px;">Pick a built-in broadcast layout or build your own visual/HTML design:</span>
                    <button type="button" class="btn btn-xs btn-accent-soft" id="btnPickerCreateCustom">🎨 + Create Custom Design</button>
                </div>
                <div class="gfx-tpl-grid">
                    ${all.map(t => `
                        <button type="button" class="gfx-tpl-card" data-pick-tpl="${esc(t.id)}">
                            <div class="field-row" style="justify-content:space-between; width:100%;">
                                <span class="badge cyan">${esc(t.category || "Custom")}</span>
                                <span class="muted" style="font-size:10px;">${esc(t.badge || t.defaultUpdateMode || "")}</span>
                            </div>
                            <strong style="font-size:13px; margin-top:4px; color:var(--text);">${esc(t.name)}</strong>
                            <span class="muted" style="font-size:11px;">
                                Layer: ${esc(t.defaultChannel || "main")} · ${t.defaultUpdateMode === "partial" ? "Partial Refresh" : "Animate In/Out"}
                            </span>
                        </button>
                    `).join("")}
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(dlg);

    const onKey = (e) => { if (e.key === "Escape") close(); };
    const close = () => {
        document.removeEventListener("keydown", onKey);
        dlg.remove();
    };
    document.addEventListener("keydown", onKey);
    dlg.querySelector("#btnCloseGfxPicker")?.addEventListener("click", close);
    dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
    dlg.querySelector("#btnPickerCreateCustom")?.addEventListener("click", () => {
        const created = GfxEngine.addCustomTemplate({ kind: "visual" });
        close();
        ctx.openDesigner?.(created.id);
    });
    dlg.querySelectorAll("[data-pick-tpl]").forEach(btn => {
        btn.addEventListener("click", () => {
            const cue = GfxEngine.addCue(btn.dataset.pickTpl, { outputId: targetOutId });
            if (cue) {
                ctx.setSelectedCueId(cue.id);
                ctx.setActiveMonitorOutputId(cue.outputId);
                GfxEngine.previewCue(cue.id);
            }
            close();
            if (hostContainer) ctx.render(hostContainer);
        });
    });
}

export function openBulkListModal(ctx, hostContainer) {
    const cue = GfxEngine.getCue(ctx.getSelectedCueId());
    if (!cue) return AppUI.toast("Select a cue first.", "info");
    const tpl = GfxEngine.getTemplate(cue.templateId);
    if (!tpl.supportsList) {
        return AppUI.toast(`${tpl.name} does not use a Data List.`, "info");
    }

    document.getElementById("gfxModalHost")?.remove();
    const cols = (tpl.listFields || []).map(f => f.label).join(" | ");
    const dlg = document.createElement("div");
    dlg.id = "gfxModalHost";
    dlg.className = "overlay-backdrop";
    dlg.innerHTML = `
        <div class="modal-box" role="dialog" aria-label="Bulk Import Data List" style="width:540px;">
            <div class="modal-head">
                <h3>Paste ${AppUI.esc(tpl.listLabel || "Data List")} (${AppUI.esc(cue.name)})</h3>
                <button class="btn btn-sm btn-ghost" id="btnCloseBulk">✕</button>
            </div>
            <div class="modal-body">
                <p class="muted" style="font-size:12px; margin:0;">
                    One item per line separated by <code>|</code> or commas:<br>
                    <strong>Format:</strong> <code>${AppUI.esc(cols)}</code>
                </p>
                <textarea id="txtGfxBulk" rows="7" placeholder="Alex Rivera | Keynote Speaker&#10;Jordan Patel | Producer" style="width:100%; font-family:var(--font-mono); font-size:12px;"></textarea>
                <label class="check-row"><input type="checkbox" id="chkBulkReplace"> Replace existing list items</label>
            </div>
            <div class="modal-foot">
                <button class="btn btn-sm" id="btnCancelBulk">Cancel</button>
                <button class="btn btn-sm btn-primary" id="btnApplyBulk">Import Rows</button>
            </div>
        </div>
    `;
    document.body.appendChild(dlg);

    const onKey = (e) => { if (e.key === "Escape") close(); };
    const close = () => {
        document.removeEventListener("keydown", onKey);
        dlg.remove();
    };
    document.addEventListener("keydown", onKey);
    dlg.querySelector("#btnCloseBulk")?.addEventListener("click", close);
    dlg.querySelector("#btnCancelBulk")?.addEventListener("click", close);
    dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
    dlg.querySelector("#btnApplyBulk")?.addEventListener("click", () => {
        const text = dlg.querySelector("#txtGfxBulk")?.value || "";
        const replace = !!dlg.querySelector("#chkBulkReplace")?.checked;
        const count = GfxEngine.importCueItemsFromText(cue.id, text, { replace });
        AppUI.toast(`Imported ${count} item(s).`, count ? "ok" : "info");
        close();
        if (hostContainer) ctx.render(hostContainer);
    });
}

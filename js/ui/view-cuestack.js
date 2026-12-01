// =========================================================================
// RUN-OF-SHOW CUE STACK VIEW (js/ui/view-cuestack.js)
// Owner: show-calling UI. Edits ordered multi-action cues and exposes standby, GO, previous/next, reset, auto-advance, and JSON transfer controls.
// Exports/entry points: `ViewCueStack` (ESM/global) for render, live status, and event wiring.
// Load: ESM after `CueStackEngine` and `AtemActions`; expects the shell container and import/export File/Blob capabilities.
// State/resources: reads/mutates `state.cueStack` through the engine; selected cue and transient editor fields remain view-local.
// Flow: cue edits persist through CueStackEngine -> GO/standby selects a cue -> `AtemActions` executes its ordered steps and waits.
// Troubleshoot: check cue/step IDs and active/standby indices first, then action validation and the fire-abort token/auto-advance path.
// =========================================================================

import { CueStackEngine, CUE_COLORS, formatCueDuration, parseCueDuration, summarizeAction } from "../cuestack/engine.js";

const ViewCueStack = (() => {
    let selectedCueId = null;

    const esc = (v) => AppUI.esc(v);

    function getSelectedCue(cs) {
        const cues = cs?.cues || [];
        if (!cues.length) {
            selectedCueId = null;
            return null;
        }
        const match = selectedCueId && cues.find(c => c.id === selectedCueId);
        if (match) return match;
        const standbyCue = cues[cs.standbyIndex] || cues[0];
        selectedCueId = standbyCue?.id || null;
        return standbyCue || null;
    }

    function getSourcesFor(destType = "me", ws = null) {
        const list = typeof getSourcesForDestination === "function" ? getSourcesForDestination(destType, ws) : (state?.sources || []);
        return (list || []).map(s => ({
            id: s.id,
            label: `${typeof getSourceShortName === "function" ? getSourceShortName(s.id) : s.id} · ${typeof getSourceDisplayName === "function" ? getSourceDisplayName(s.id) : s.id}`
        }));
    }

    function buildDefaultAction(kind) {
        const gfxCueId = state?.gfx?.cues?.[0]?.id || "";
        const ssPreset = (typeof ShowTemplates !== "undefined" ? ShowTemplates.getAllSSPresets?.()[0]?.id : "") || "pip-br";
        switch (kind) {
            case "me.setProgram": return { type: "me.setProgram", me: 0, source: "input1" };
            case "me.setPreview": return { type: "me.setPreview", me: 0, source: "input2" };
            case "me.cut": return { type: "me.cut", me: 0 };
            case "me.auto": return { type: "me.auto", me: 0 };
            case "me.ftb": return { type: "me.ftb", me: 0 };
            case "dsk.setOnAir": return { type: "dsk.setOnAir", dsk: 0, enabled: true };
            case "dsk.auto": return { type: "dsk.auto", dsk: 0 };
            case "aux.setSource": return { type: "aux.setSource", aux: 1, source: "me1" };
            case "ss.applyPreset": return { type: "ss.applyPreset", ss: 0, presetId: ssPreset, animate: true };
            case "macro.run": return { type: "macro.run", index: 0 };
            case "gfx.take": return { type: "gfx.take", cueId: gfxCueId };
            case "gfx.out": return { type: "gfx.out", outputId: "program", channelId: "main" };
            case "gfx.outAll": return { type: "gfx.outAll" };
            case "gfx.timerStart": return { type: "gfx.timerStart", cueId: gfxCueId };
            case "gfx.timerPause": return { type: "gfx.timerPause", cueId: gfxCueId };
            case "gfx.timerReset": return { type: "gfx.timerReset", cueId: gfxCueId };
            case "gfx.timerMessage": return { type: "gfx.timerMessage", cueId: gfxCueId, message: "", visible: true, replace: false, flash: false };
            case "stream.start": return { type: "stream.start" };
            case "stream.stop": return { type: "stream.stop" };
            case "record.start": return { type: "record.start" };
            case "record.stop": return { type: "record.stop" };
            case "cue.wait": return { type: "cue.wait", ms: 500 };
            default: return { type: "me.cut", me: 0 };
        }
    }

    function renderActionParamsHtml(act, idx) {
        const t = act?.type || "";
        const meCount = Math.max(1, getProfile()?.me || 1);
        const auxCount = Math.max(1, getProfile()?.assignableOutputs || 1);
        const dskCount = Math.max(1, getProfile()?.downstreamKeyers || 1);
        const gfxCues = state?.gfx?.cues || [];
        const gfxOutputs = state?.gfx?.outputs || [];
        const presets = typeof ShowTemplates !== "undefined" ? (ShowTemplates.getAllSSPresets?.() || []) : [];

        const meSel = meCount > 1 ? `
            <select data-cs-act-param="${idx}:me:num" style="width:74px;">
                ${Array.from({ length: meCount }, (_, i) => `<option value="${i}" ${Number(act.me ?? 0) === i ? "selected" : ""}>M/E ${i + 1}</option>`).join("")}
            </select>
        ` : "";

        if (t === "me.setProgram" || t === "me.setPreview") {
            const targetMeWs = state?.workspaces?.find(w => w.type === "me" && w.resourceId === Number(act.me ?? 0)) || null;
            const meSources = getSourcesFor("me", targetMeWs);
            return `
                <div class="field-row" style="gap:6px;">
                    ${meSel}
                    <select data-cs-act-param="${idx}:source:str" style="flex:1;">
                        ${meSources.map(s => `<option value="${esc(s.id)}" ${act.source === s.id ? "selected" : ""}>${esc(s.label)}</option>`).join("")}
                    </select>
                </div>
            `;
        }
        if (t === "me.cut" || t === "me.auto" || t === "me.ftb") {
            return meCount > 1 ? `<div class="field-row">${meSel}</div>` : "";
        }
        if (t === "dsk.setOnAir" || t === "dsk.auto") {
            return `
                <div class="field-row" style="gap:6px;">
                    <select data-cs-act-param="${idx}:dsk:num" style="flex:1;">
                        ${Array.from({ length: dskCount }, (_, i) => `<option value="${i}" ${Number(act.dsk ?? 0) === i ? "selected" : ""}>DSK ${i + 1}</option>`).join("")}
                    </select>
                    ${t === "dsk.setOnAir" ? `
                        <select data-cs-act-param="${idx}:enabled:bool" style="width:90px;">
                            <option value="true" ${act.enabled !== false ? "selected" : ""}>On Air</option>
                            <option value="false" ${act.enabled === false ? "selected" : ""}>Off Air</option>
                        </select>
                    ` : ""}
                </div>
            `;
        }
        if (t === "aux.setSource") {
            const auxSources = getSourcesFor("output");
            return `
                <div class="field-row" style="gap:6px;">
                    <select data-cs-act-param="${idx}:aux:num" style="width:82px;">
                        ${Array.from({ length: auxCount }, (_, i) => `<option value="${i + 1}" ${Number(act.aux ?? 1) === (i + 1) ? "selected" : ""}>AUX ${i + 1}</option>`).join("")}
                    </select>
                    <select data-cs-act-param="${idx}:source:str" style="flex:1;">
                        ${auxSources.map(s => `<option value="${esc(s.id)}" ${act.source === s.id ? "selected" : ""}>${esc(s.label)}</option>`).join("")}
                    </select>
                </div>
            `;
        }
        if (t === "ss.applyPreset") {
            return `
                <div class="field-row" style="gap:6px;">
                    <select data-cs-act-param="${idx}:presetId:str" style="flex:1;">
                        ${presets.map(p => `<option value="${esc(p.id)}" ${act.presetId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
                    </select>
                    <label class="check-row" style="font-size:11px;"><input type="checkbox" data-cs-act-chk="${idx}:animate" ${act.animate !== false ? "checked" : ""}> Animate</label>
                </div>
            `;
        }
        if (t === "macro.run") {
            const macs = (state?.macros || []).map((m, i) => m ? { index: i, name: m.name || `Macro ${i + 1}` } : null).filter(Boolean);
            return `
                <select data-cs-act-param="${idx}:index:num" style="width:100%;">
                    ${macs.length
                        ? macs.map(m => `<option value="${m.index}" ${Number(act.index ?? 0) === m.index ? "selected" : ""}>#${m.index + 1} · ${esc(m.name)}</option>`).join("")
                        : `<option value="${Number(act.index ?? 0)}">Macro Slot #${(Number(act.index ?? 0)) + 1}</option>`}
                </select>
            `;
        }
        if (t.startsWith("gfx.") && t !== "gfx.outAll" && t !== "gfx.out") {
            const timerOnly = t.startsWith("gfx.timer");
            const opts = timerOnly ? gfxCues.filter(c => state?.gfx?.timers?.[c.id] || c.templateId === "countdown-timer") : gfxCues;
            const list = opts.length ? opts : gfxCues;
            return `
                <div style="display:flex; flex-direction:column; gap:5px;">
                    <select data-cs-act-param="${idx}:cueId:str" style="width:100%;">
                        ${list.map(c => `<option value="${esc(c.id)}" ${act.cueId === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
                    </select>
                    ${t === "gfx.timerMessage" ? `
                        <input type="text" data-cs-act-param="${idx}:message:str" value="${esc(act.message || "")}" placeholder="Speaker message...">
                    ` : ""}
                </div>
            `;
        }
        if (t === "gfx.out") {
            return `
                <div class="field-row" style="gap:6px;">
                    <select data-cs-act-param="${idx}:outputId:str" style="flex:1;">
                        ${gfxOutputs.map(o => `<option value="${esc(o.id)}" ${(act.outputId || "program") === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}
                    </select>
                    <select data-cs-act-param="${idx}:channelId:str" style="width:100px;">
                        ${(state?.gfx?.channels || []).map(ch => `<option value="${esc(ch.id)}" ${(act.channelId || "main") === ch.id ? "selected" : ""}>${esc(ch.name)}</option>`).join("")}
                    </select>
                </div>
            `;
        }
        if (t === "cue.wait") {
            return `
                <div class="field-row" style="gap:6px;">
                    <span class="muted" style="font-size:11px;">Delay (ms):</span>
                    <input type="number" min="0" max="30000" step="50" data-cs-act-param="${idx}:ms:num" value="${Number(act.ms) || 500}" class="mono" style="width:95px;">
                </div>
            `;
        }
        return "";
    }

    function render(container) {
        if (!container) return;
        const cs = CueStackEngine.ensureState();
        const cues = cs.cues;
        const sel = getSelectedCue(cs);
        const liveCue = cs.activeIndex >= 0 ? cues[cs.activeIndex] || null : null;
        const nextCue = cues[cs.standbyIndex] || null;
        const totalSec = cues.reduce((sum, c) => sum + (Number(c?.durationSec) || 0), 0);

        container.innerHTML = `
            <div class="cs-workspace">
                <div class="cs-main-col">
                    <div class="cs-transport-bar">
                        <div class="field-row" style="gap:6px;">
                            <button type="button" class="cs-go-btn" id="btnCsGo" ${cues.length ? "" : "disabled"}>▶ GO${nextCue ? ` · #${esc(nextCue.number)} ${esc(nextCue.title)}` : ""}</button>
                            <button type="button" class="btn btn-sm" id="btnCsPrev" ${cues.length ? "" : "disabled"} title="Previous Standby Cue">◀ Prev</button>
                            <button type="button" class="btn btn-sm" id="btnCsNext" ${cues.length ? "" : "disabled"} title="Next Standby Cue">Next ▶</button>
                            <button type="button" class="btn btn-sm" id="btnCsReset" ${cues.length ? "" : "disabled"} title="Reset Show to Cue 1">↺ Reset</button>
                            <label class="check-row" style="font-size:11px; margin-left:4px;"><input type="checkbox" id="chkCsAutoAdv" ${cs.autoAdvance ? "checked" : ""}> Auto-Advance</label>
                        </div>
                        <div class="field-row" style="gap:6px;">
                            <button type="button" class="btn btn-sm btn-accent-soft" id="btnCsAddCue">+ Cue</button>
                            <button type="button" class="btn btn-sm" id="btnCsCaptureLook" title="Snapshot live M/E PGM, DSKs & GFX into a new Cue">📷 Capture Look</button>
                            <button type="button" class="btn btn-xs" id="btnCsExport">⬇ Export</button>
                            <button type="button" class="btn btn-xs" id="btnCsImport">⬆ Import</button>
                            <input type="file" id="inpCsImport" accept=".json,.atemcues.json" style="display:none;">
                        </div>
                    </div>

                    <div class="cs-status-strip">
                        <div class="cs-status-cell">
                            <span class="badge ${liveCue ? "red" : ""}">LIVE</span>
                            <strong>${liveCue ? `#${esc(liveCue.number)} · ${esc(liveCue.title)}` : "Ready (No cue fired yet)"}</strong>
                        </div>
                        <div class="cs-status-cell">
                            <span class="badge ${nextCue ? "green" : ""}">NEXT</span>
                            <strong>${nextCue ? `#${esc(nextCue.number)} · ${esc(nextCue.title)}` : "None"}</strong>
                        </div>
                        <div class="cs-status-cell mono muted" style="justify-content:flex-end;">
                            ${cues.length} cue(s) · ${formatCueDuration(totalSec)}
                        </div>
                    </div>

                    <div class="cs-list">
                        ${cues.length ? cues.map((cue, idx) => {
                            const isLive = cs.activeIndex === idx;
                            const isNext = cs.standbyIndex === idx;
                            const isSel = sel?.id === cue.id;
                            return `
                                <div class="cs-row ${isLive ? "is-live" : ""} ${isNext ? "is-standby" : ""} ${isSel ? "is-selected" : ""}" data-cs-row="${esc(cue.id)}">
                                    <div class="cs-swatch" style="background:${esc(cue.color || "#0ea5e9")};"></div>
                                    <div class="cs-num">#${esc(cue.number || idx + 1)}</div>
                                    <div style="min-width:0;">
                                        <div class="field-row" style="gap:6px;">
                                            <strong style="font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(cue.title)}</strong>
                                            ${isLive ? `<span class="badge red" style="font-size:9px;">LIVE</span>` : ""}
                                            ${isNext ? `<span class="badge green" style="font-size:9px;">NEXT</span>` : ""}
                                            <span class="mono muted" style="font-size:10px;">${formatCueDuration(cue.durationSec)}</span>
                                        </div>
                                        ${cue.notes ? `<div class="muted" style="font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(cue.notes)}</div>` : ""}
                                        <div class="cs-chips">
                                            ${(cue.actions || []).length
                                                ? cue.actions.map(a => `<span class="cs-action-chip">${esc(summarizeAction(a))}</span>`).join("")
                                                : `<span class="muted" style="font-size:10px;">No actions attached</span>`}
                                        </div>
                                    </div>
                                    <div class="field-row" style="gap:4px;" data-cs-row-actions>
                                        <button type="button" class="btn btn-xs ${isNext ? "btn-pvw solid" : ""}" data-cs-standby="${esc(cue.id)}" title="Arm as Next Standby">Next</button>
                                        <button type="button" class="btn btn-xs btn-accent-soft" data-cs-fire="${esc(cue.id)}" title="Fire this cue immediately">GO</button>
                                        <button type="button" class="btn btn-xs btn-ghost" data-cs-move="${esc(cue.id)}:-1" ${idx === 0 ? "disabled" : ""}>↑</button>
                                        <button type="button" class="btn btn-xs btn-ghost" data-cs-move="${esc(cue.id)}:1" ${idx === cues.length - 1 ? "disabled" : ""}>↓</button>
                                        <button type="button" class="btn btn-xs btn-ghost" data-cs-dup="${esc(cue.id)}" title="Duplicate Cue">Dup</button>
                                        <button type="button" class="btn btn-xs btn-ghost" data-cs-del="${esc(cue.id)}" title="Delete Cue">✕</button>
                                    </div>
                                </div>
                            `;
                        }).join("") : `
                            <div class="card" style="text-align:center; padding:28px;">
                                <strong>No cues in Run-of-Show Stack</strong>
                                <p class="muted" style="font-size:12px;">Click <strong>+ Cue</strong> or <strong>Capture Look</strong> to build your show rundown.</p>
                            </div>
                        `}
                    </div>
                </div>

                <aside class="cs-inspector" id="csInspector">
                    <div class="cs-inspector-head">
                        <span class="section-label">${sel ? `Cue #${esc(sel.number)} Inspector` : "Cue Inspector"}</span>
                        ${sel ? `<button type="button" class="btn btn-xs btn-accent-soft" id="btnCsTestFire">▶ Test Fire</button>` : ""}
                    </div>
                    <div class="cs-inspector-body">
                        ${sel ? `
                            <div style="display:grid; grid-template-columns:72px 1fr 90px; gap:6px;">
                                <div class="field">
                                    <label for="inpCsNum">Cue #</label>
                                    <input type="text" id="inpCsNum" value="${esc(sel.number)}" class="mono">
                                </div>
                                <div class="field">
                                    <label for="inpCsTitle">Title</label>
                                    <input type="text" id="inpCsTitle" value="${esc(sel.title)}">
                                </div>
                                <div class="field">
                                    <label for="inpCsDur">Est. Dur</label>
                                    <input type="text" id="inpCsDur" value="${formatCueDuration(sel.durationSec)}" class="mono" placeholder="05:00">
                                </div>
                            </div>
                            <div class="field-row" style="justify-content:space-between; align-items:center;">
                                <span class="muted" style="font-size:11px;">Color Tag</span>
                                <div class="field-row" style="gap:5px;">
                                    ${CUE_COLORS.map(col => `
                                        <button type="button" class="cs-color-dot ${sel.color === col ? "active" : ""}" data-cs-color="${esc(col)}" style="background:${esc(col)};" aria-label="Color ${esc(col)}"></button>
                                    `).join("")}
                                </div>
                            </div>
                            <div class="field">
                                <label for="inpCsNotes">Operator Notes</label>
                                <textarea id="inpCsNotes" rows="2" placeholder="Script cue / call notes...">${esc(sel.notes || "")}</textarea>
                            </div>

                            <div style="border-top:1px solid var(--border); padding-top:10px; display:flex; flex-direction:column; gap:8px;">
                                <div class="field-row" style="justify-content:space-between;">
                                    <span class="section-label">Actions (${(sel.actions || []).length})</span>
                                </div>
                                ${(sel.actions || []).map((act, aIdx) => `
                                    <div class="cs-action-card">
                                        <div class="field-row" style="justify-content:space-between; gap:4px;">
                                            <strong style="font-size:11.5px;">${esc(summarizeAction(act))}</strong>
                                            <div class="field-row" style="gap:2px;">
                                                <button type="button" class="btn btn-xs btn-ghost" data-cs-actmove="${aIdx}:-1" ${aIdx === 0 ? "disabled" : ""}>↑</button>
                                                <button type="button" class="btn btn-xs btn-ghost" data-cs-actmove="${aIdx}:1" ${aIdx === sel.actions.length - 1 ? "disabled" : ""}>↓</button>
                                                <button type="button" class="btn btn-xs btn-ghost" data-cs-actdel="${aIdx}">✕</button>
                                            </div>
                                        </div>
                                        ${renderActionParamsHtml(act, aIdx)}
                                    </div>
                                `).join("") || `<div class="muted" style="font-size:11px;">No actions in this cue yet.</div>`}

                                <div class="field-row" style="gap:6px; margin-top:4px;">
                                    <select id="selCsAddAction" style="flex:1;">
                                        <optgroup label="Switcher &amp; Routing">
                                            <option value="me.setProgram">M/E Program Source</option>
                                            <option value="me.setPreview">M/E Preview Source</option>
                                            <option value="me.cut">M/E CUT</option>
                                            <option value="me.auto">M/E AUTO Transition</option>
                                            <option value="me.ftb">M/E Fade To Black</option>
                                            <option value="dsk.setOnAir">DSK On-Air Toggle</option>
                                            <option value="dsk.auto">DSK Auto</option>
                                            <option value="aux.setSource">Aux Output Route</option>
                                        </optgroup>
                                        <optgroup label="SuperSource &amp; Macros">
                                            <option value="ss.applyPreset">Apply SuperSource Preset</option>
                                            <option value="macro.run">Run Macro</option>
                                        </optgroup>
                                        <optgroup label="Broadcast GFX &amp; Timers">
                                            <option value="gfx.take">GFX Take Cue</option>
                                            <option value="gfx.out">GFX Out Layer</option>
                                            <option value="gfx.outAll">GFX Out All</option>
                                            <option value="gfx.timerStart">GFX Timer Start</option>
                                            <option value="gfx.timerPause">GFX Timer Pause</option>
                                            <option value="gfx.timerReset">GFX Timer Reset</option>
                                            <option value="gfx.timerMessage">GFX Speaker Message</option>
                                        </optgroup>
                                        <optgroup label="Streaming, Recording &amp; Timing">
                                            <option value="stream.start">Start Stream</option>
                                            <option value="stream.stop">Stop Stream</option>
                                            <option value="record.start">Start Record</option>
                                            <option value="record.stop">Stop Record</option>
                                            <option value="cue.wait">Wait / Delay (ms)</option>
                                        </optgroup>
                                    </select>
                                    <button type="button" class="btn btn-sm btn-primary" id="btnCsAddAction">+ Add</button>
                                </div>
                            </div>
                        ` : `<div class="muted" style="font-size:12px;">Select or create a cue to inspect its actions.</div>`}
                    </div>
                </aside>
            </div>
        `;

        // Wire Transport Controls
        container.querySelector("#btnCsGo")?.addEventListener("click", () => CueStackEngine.go());
        container.querySelector("#btnCsPrev")?.addEventListener("click", () => CueStackEngine.prev());
        container.querySelector("#btnCsNext")?.addEventListener("click", () => CueStackEngine.next());
        container.querySelector("#btnCsReset")?.addEventListener("click", () => CueStackEngine.resetShow());
        container.querySelector("#chkCsAutoAdv")?.addEventListener("change", (e) => CueStackEngine.setAutoAdvance(e.target.checked));

        container.querySelector("#btnCsAddCue")?.addEventListener("click", () => {
            const c = CueStackEngine.addCue();
            if (c) {
                selectedCueId = c.id;
                render(container);
            }
        });
        container.querySelector("#btnCsCaptureLook")?.addEventListener("click", () => {
            const c = CueStackEngine.captureCurrentStateAsCue();
            if (c) {
                selectedCueId = c.id;
                render(container);
                AppUI.toast?.(`Captured "${c.title}"`, "ok");
            }
        });
        container.querySelector("#btnCsExport")?.addEventListener("click", () => {
            const pack = CueStackEngine.exportJson();
            const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${(state?.projectName || "show").replace(/[^a-z0-9_-]+/gi, "_")}.atemcues.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        container.querySelector("#btnCsImport")?.addEventListener("click", () => container.querySelector("#inpCsImport")?.click());
        container.querySelector("#inpCsImport")?.addEventListener("change", async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const txt = await file.text();
            const res = CueStackEngine.importJson(txt, { replace: true });
            if (res.ok) AppUI.toast?.(`Imported ${res.count} cue(s).`, "ok");
            else AppUI.toast?.(res.error || "Import failed.", "err");
        });

        // Wire Row Actions
        container.querySelectorAll("[data-cs-row]").forEach(row => {
            row.addEventListener("click", (e) => {
                if (e.target?.closest?.("[data-cs-row-actions]")) return;
                selectedCueId = row.dataset.csRow;
                render(container);
            });
        });
        container.querySelectorAll("[data-cs-standby]").forEach(btn => {
            btn.addEventListener("click", () => CueStackEngine.standby(btn.dataset.csStandby));
        });
        container.querySelectorAll("[data-cs-fire]").forEach(btn => {
            btn.addEventListener("click", () => CueStackEngine.fireCue(btn.dataset.csFire));
        });
        container.querySelectorAll("[data-cs-move]").forEach(btn => {
            const [id, d] = btn.dataset.csMove.split(":");
            btn.addEventListener("click", () => CueStackEngine.moveCue(id, Number(d)));
        });
        container.querySelectorAll("[data-cs-dup]").forEach(btn => {
            btn.addEventListener("click", () => {
                const copy = CueStackEngine.duplicateCue(btn.dataset.csDup);
                if (copy) {
                    selectedCueId = copy.id;
                    render(container);
                }
            });
        });
        container.querySelectorAll("[data-cs-del]").forEach(btn => {
            btn.addEventListener("click", () => CueStackEngine.deleteCue(btn.dataset.csDel));
        });

        // Wire Inspector
        if (sel) {
            container.querySelector("#btnCsTestFire")?.addEventListener("click", () => CueStackEngine.fireCue(sel.id));
            container.querySelector("#inpCsNum")?.addEventListener("change", (e) => CueStackEngine.updateCue(sel.id, { number: e.target.value }));
            container.querySelector("#inpCsTitle")?.addEventListener("change", (e) => CueStackEngine.updateCue(sel.id, { title: e.target.value }));
            container.querySelector("#inpCsDur")?.addEventListener("change", (e) => CueStackEngine.updateCue(sel.id, { durationSec: parseCueDuration(e.target.value) }));
            container.querySelector("#inpCsNotes")?.addEventListener("change", (e) => CueStackEngine.updateCue(sel.id, { notes: e.target.value }));
            container.querySelectorAll("[data-cs-color]").forEach(btn => {
                btn.addEventListener("click", () => CueStackEngine.updateCue(sel.id, { color: btn.dataset.csColor }));
            });
            container.querySelector("#btnCsAddAction")?.addEventListener("click", () => {
                const kind = container.querySelector("#selCsAddAction")?.value || "me.cut";
                CueStackEngine.addCueAction(sel.id, buildDefaultAction(kind));
            });
            container.querySelectorAll("[data-cs-actmove]").forEach(btn => {
                const [idx, d] = btn.dataset.csActmove.split(":");
                btn.addEventListener("click", () => CueStackEngine.moveCueAction(sel.id, Number(idx), Number(d)));
            });
            container.querySelectorAll("[data-cs-actdel]").forEach(btn => {
                btn.addEventListener("click", () => CueStackEngine.removeCueAction(sel.id, Number(btn.dataset.csActdel)));
            });
            container.querySelectorAll("[data-cs-act-param]").forEach(el => {
                el.addEventListener("change", (e) => {
                    const [idxStr, key, kind] = el.dataset.csActParam.split(":");
                    const aIdx = Number(idxStr);
                    let val = e.target.value;
                    if (kind === "num") val = Number(val) || 0;
                    else if (kind === "bool") val = val === "true";
                    CueStackEngine.updateCueAction(sel.id, aIdx, { [key]: val });
                });
            });
            container.querySelectorAll("[data-cs-act-chk]").forEach(chk => {
                chk.addEventListener("change", (e) => {
                    const [idxStr, key] = chk.dataset.csActChk.split(":");
                    CueStackEngine.updateCueAction(sel.id, Number(idxStr), { [key]: e.target.checked });
                });
            });
        }
    }

    return {
        render,
        setSelectedCueId(id) { selectedCueId = id; },
        getSelectedCueId() { return selectedCueId; }
    };
})();

if (typeof window !== "undefined") {
    window.ViewCueStack = ViewCueStack;
}
export { ViewCueStack };
export default ViewCueStack;

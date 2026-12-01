// =========================================================================
// VIEW: BROADCAST GFX STUDIO (js/ui/view-gfx.js)
// Unified Studio for ATEM MP (Static) & Webpage (Dynamic) Separable Outputs,
// Cue Move/Resize Transform, Stage Timer (HH:MM:SS / Start-End / Flash),
// 11-Template Library & Custom Visual + HTML/CSS Designer.
// =========================================================================

import { GfxEngine } from "../gfx/engine.js";
import { GFX_ANIMATIONS, GFX_BASE_CSS, GFX_POSITION_PRESETS, formatTimerSec, parseDurationToSec, computeTimerState, computeGapSec, normalizeCueTransform, buildCueTransformCss } from "../gfx/templates.js";
import { renderRundownHtml, wireRundownEvents } from "../gfx/studio-rundown.js";
import { renderDesignerView, selectCustomTemplate, cleanupDesigner } from "../gfx/studio-designer.js";

let studioMode = "rundown"; // "rundown" | "designer"
let selectedCueId = null;
let outputFilter = "all";
let activeMonitorOutputId = "program";
let stageViewMode = "selected"; // "selected" | "output"
let inspectorTab = "cue"; // "cue" | "list" | "theme" | "output"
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
    const scaler = frame?.querySelector("#gfxStudioScaler");
    if (!frame || !scaler) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0) return;
    const scale = rect.width / 1920;
    scaler.style.transform = `translate(-50%, -50%) scale(${scale})`;
}

function renderStageContent(container) {
    const stageRoot = container.querySelector("#gfxStudioStageRoot");
    if (!stageRoot) return;
    const monOut = GfxEngine.getOutput(activeMonitorOutputId);
    const outId = monOut?.id || "program";
    const slots = GfxEngine.getOutputSlots(outId);
    const anyOnAir = slots.some(s => s.state === "on" && s.onAirCueId);
    const cue = getSelectedCue();

    if (stageViewMode === "selected") {
        stageRoot.innerHTML = cue
            ? `<div class="gfx-channel-slot">${GfxEngine.renderCueHtml(cue, { animState: "idle" }).html}</div>`
            : "";
        return;
    }

    if (anyOnAir) {
        stageRoot.innerHTML = slots.map(s => {
            if (s.state !== "on" || !s.onAirCueId) return "";
            const chCue = GfxEngine.getCue(s.onAirCueId);
            if (!chCue) return "";
            return `<div class="gfx-channel-slot">${GfxEngine.renderCueHtml(chCue, { animState: "idle" }).html}</div>`;
        }).join("");
    } else {
        stageRoot.innerHTML = "";
    }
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

function renderInspectorHtml(cue) {
    const esc = AppUI.esc;
    const g = GfxEngine.ensureGfxState();

    if (inspectorTab === "output") {
        const mode = GfxEngine.getOutputMode();
        const outCfg = g.output;
        const mpCount = getProfile?.()?.mediaPlayers || 1;
        const maxDsk = getProfile?.()?.downstreamKeyers || 1;
        const pair = GfxEngine.getScratchSlotPair();
        const assignedMPs = Array.isArray(outCfg.assignedMPs) ? outCfg.assignedMPs : [0];
        const outputs = GfxEngine.getOutputs();

        return `
            <span class="section-label" style="margin:0;">Delivery &amp; Routing Mode</span>
            <div class="seg" style="width:100%;">
                <button class="seg-item ${mode === "atemMp" ? "active" : ""}" data-gfx-mode="atemMp" style="flex:1; font-size:11px;">ATEM MP (Static)</button>
                <button class="seg-item ${mode === "webpage" ? "active" : ""}" data-gfx-mode="webpage" style="flex:1; font-size:11px;">Webpage (Dynamic)</button>
            </div>

            ${mode === "atemMp" ? `
                <div style="padding-top:8px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:8px;">
                    <span class="section-label" style="margin:0;">Assigned Media Player(s)</span>
                    <div class="gfx-mp-checks">
                        ${Array.from({ length: mpCount }, (_, i) => `
                            <label class="check-row" style="font-size:11.5px;">
                                <input type="checkbox" data-gfx-assign-mp="${i}" ${assignedMPs.includes(i) ? "checked" : ""}>
                                MP ${i + 1}
                            </label>
                        `).join("")}
                    </div>
                    <div class="field">
                        <label>Swap Strategy</label>
                        <select id="selGfxSwapStrategy">
                            <option value="fadeSwap" ${outCfg.swapStrategy === "fadeSwap" ? "selected" : ""}>1-MP Safe Swap (Fade Off → Swap → Fade On)</option>
                            <option value="pingPong" ${outCfg.swapStrategy === "pingPong" ? "selected" : ""} ${assignedMPs.length < 2 ? "disabled" : ""}>Multi-MP Ping-Pong (${assignedMPs.length >= 2 ? "MP1 ↔ MP2" : "Needs 2+ MPs"})</option>
                            <option value="cut" ${outCfg.swapStrategy === "cut" ? "selected" : ""}>Instant Cut Slot</option>
                        </select>
                    </div>
                    <div class="field-row" style="gap:6px;">
                        <div class="field" style="flex:1;">
                            <label>Auto DSK</label>
                            <select id="selGfxAutoDsk">
                                <option value="-1" ${Number(outCfg.autoDskIndex) < 0 ? "selected" : ""}>Manual</option>
                                ${Array.from({ length: maxDsk }, (_, i) => `<option value="${i}" ${Number(outCfg.autoDskIndex) === i ? "selected" : ""}>DSK ${i + 1}</option>`).join("")}
                            </select>
                        </div>
                        <div class="field" style="flex:1;">
                            <label>Fade Time <span class="mono">${Number(outCfg.fadeOutDurationMs) || 1000}ms</span></label>
                            <input type="range" id="rngGfxFadeMs" min="250" max="2500" step="50" value="${Number(outCfg.fadeOutDurationMs) || 1000}">
                        </div>
                    </div>
                    <div class="muted" style="font-size:11px;">
                        Scratch Slots: <strong>Slot ${pair[0] + 1}</strong> &amp; <strong>Slot ${pair[1] + 1}</strong> · Use <strong>Pre-Bake All</strong> for instant 0ms switches.
                    </div>
                    <button class="btn btn-xs btn-accent-soft" id="btnGfxBakeAllSide">🧁 Pre-Bake All Cues &amp; Lists</button>
                </div>
            ` : `
                <div style="padding-top:8px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:8px;">
                    <div class="field-row" style="justify-content:space-between;">
                        <span class="section-label" style="margin:0;">Webpage Outputs (${outputs.length})</span>
                        <button class="btn btn-xs btn-accent-soft" id="btnGfxAddOutput">+ New Output</button>
                    </div>
                    <p class="muted" style="font-size:11px; margin:0;">
                        Run separable browser windows (e.g. Program GFX vs Stage Foldback) and optionally link each output to its ATEM switcher input.
                    </p>
                    ${outputs.map(o => `
                        <div class="gfx-output-card" data-gfx-outcard="${esc(o.id)}">
                            <div class="field-row" style="gap:6px;">
                                <input type="text" data-gfx-outprop="${esc(o.id)}:name" value="${esc(o.name)}" style="font-weight:700; font-size:12px; flex:1;" title="Output Name">
                                ${outputs.length > 1 ? `<button class="btn btn-xs" data-gfx-delout="${esc(o.id)}" title="Delete output">🗑</button>` : ""}
                            </div>
                            <div class="field-row" style="gap:6px;">
                                <div class="field" style="flex:1;">
                                    <label>Background / Key</label>
                                    <select data-gfx-outprop="${esc(o.id)}:bgMode">
                                        <option value="transparent" ${o.bgMode === "transparent" ? "selected" : ""}>Transparent</option>
                                        <option value="chromaGreen" ${o.bgMode === "chromaGreen" ? "selected" : ""}>Chroma Green</option>
                                        <option value="chromaMagenta" ${o.bgMode === "chromaMagenta" ? "selected" : ""}>Chroma Magenta</option>
                                        <option value="lumaBlack" ${o.bgMode === "lumaBlack" ? "selected" : ""}>Luma Black</option>
                                        <option value="keyMatte" ${o.bgMode === "keyMatte" ? "selected" : ""}>Key Matte</option>
                                    </select>
                                </div>
                                <div class="field" style="flex:1;">
                                    <label>ATEM Fill Input</label>
                                    <select data-gfx-outprop="${esc(o.id)}:fillInput">${buildInputSelectOptions(o.fillInput)}</select>
                                </div>
                            </div>
                            <div class="field-row" style="gap:6px;">
                                <div class="field" style="flex:1;">
                                    <label>ATEM Key Input (opt)</label>
                                    <select data-gfx-outprop="${esc(o.id)}:keyInput">${buildInputSelectOptions(o.keyInput)}</select>
                                </div>
                                <div class="field" style="flex:1;">
                                    <label>Control Panel Switch</label>
                                    <select data-gfx-outprop="${esc(o.id)}:autoKeyTarget">${buildAutoKeyTargetOptions(o.autoKeyTarget || "none")}</select>
                                </div>
                            </div>
                            <div class="field-row" style="gap:4px;">
                                <button class="btn btn-xs btn-accent-soft" data-gfx-openout="${esc(o.id)}" style="flex:1;">⧉ Open Window</button>
                                <button class="btn btn-xs" data-gfx-fkout="${esc(o.id)}">Fill+Key</button>
                                <button class="btn btn-xs" data-gfx-copyout="${esc(o.id)}">🔗 URL</button>
                            </div>
                        </div>
                    `).join("")}
                </div>
            `}
        `;
    }

    if (!cue) return `<p class="muted" style="font-size:12px;">Add or select a cue on the left.</p>`;

    if (inspectorTab === "cue") {
        const tpl = GfxEngine.getTemplate(cue.templateId);
        const timer = g.timers?.[cue.id] || { mode: "countdown", durationSec: 300, remainingSec: 300, allowOvertime: true, warnSec: 120, dangerSec: 30 };
        const ts = computeTimerState(timer, Date.now());
        const gapSec = (timer.startTime && timer.endTime) ? computeGapSec(timer.startTime, timer.endTime) : 0;
        const outputs = GfxEngine.getOutputs();
        const tr = normalizeCueTransform(cue.transform);
        const isFreeform = tr.mode === "freeform";
        const anchorIds = [
            "top-left", "top-center", "top-right",
            "center-left", "center", "center-right",
            "bottom-left", "bottom-center", "bottom-right"
        ];
        const tMode = timer.mode || "countdown";
        const isClock = tMode === "clock";
        const showTransport = !isClock && tMode !== "countToEnd" && !(tMode === "startToEnd" && timer.trackWallClock);

        const fieldsHtml = (tpl.fields || []).filter(fd => !(tpl.hasTimer && isClock && fd.key === "showProgress")).map(fd => {
            const val = cue.fields?.[fd.key] ?? tpl.defaults?.[fd.key] ?? "";
            if (fd.type === "select") {
                return `
                    <div class="field">
                        <label>${esc(fd.label)}</label>
                        <select data-gfx-field="${esc(fd.key)}">
                            ${(fd.options || []).map(opt => `<option value="${esc(opt)}" ${String(val) === String(opt) ? "selected" : ""}>${esc(opt)}</option>`).join("")}
                        </select>
                    </div>
                `;
            }
            if (fd.type === "checkbox") {
                return `<label class="check-row"><input type="checkbox" data-gfx-field="${esc(fd.key)}" ${val ? "checked" : ""}> ${esc(fd.label)}</label>`;
            }
            if (fd.type === "range") {
                return `
                    <div class="field">
                        <label>${esc(fd.label)} <span class="mono">${Number(val)}</span></label>
                        <input type="range" data-gfx-field="${esc(fd.key)}" min="${fd.min ?? 0}" max="${fd.max ?? 100}" value="${Number(val)}">
                    </div>
                `;
            }
            if (fd.type === "color") {
                return `
                    <div class="field-row" style="justify-content:space-between;">
                        <span style="font-size:12px;">${esc(fd.label)}</span>
                        <input type="color" data-gfx-field="${esc(fd.key)}" value="${esc(val || "#0ea5e9")}">
                    </div>
                `;
            }
            if (fd.type === "textarea") {
                return `
                    <div class="field">
                        <label>${esc(fd.label)}</label>
                        <textarea rows="3" data-gfx-field="${esc(fd.key)}">${esc(val)}</textarea>
                    </div>
                `;
            }
            return `
                <div class="field">
                    <label>${esc(fd.label)}</label>
                    <input type="${fd.type === "number" ? "number" : "text"}" data-gfx-field="${esc(fd.key)}" value="${esc(val)}">
                </div>
            `;
        }).join("");

        return `
            <div class="field-row" style="justify-content:space-between;">
                <input type="text" id="inpGfxCueName" value="${esc(cue.name)}" style="font-weight:700; flex:1;" title="Cue Label">
                <button class="btn btn-xs" id="btnGfxDupCue" title="Duplicate cue">⧉</button>
                <button class="btn btn-xs" id="btnGfxDelCue" title="Delete cue">🗑</button>
            </div>

            <div class="field-row" style="gap:6px;">
                <div class="field" style="flex:1;">
                    <label>Target Output</label>
                    <select id="selGfxCueOutput">
                        ${outputs.map(o => `<option value="${esc(o.id)}" ${(cue.outputId || "program") === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}
                    </select>
                </div>
                <div class="field" style="flex:1;">
                    <label>Layer</label>
                    <select id="selGfxCueChannel">
                        ${g.channels.map(c => `<option value="${esc(c.id)}" ${cue.channelId === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
                    </select>
                </div>
            </div>

            ${tpl.id === "scoreboard-bar" ? `
                <div class="field-row" style="gap:6px; padding:8px; border-radius:7px; background:var(--bg-surface); border:1px solid var(--border); justify-content:space-between;">
                    <div class="field-row" style="gap:4px;">
                        <button class="btn btn-xs" data-gfx-score="a:-1">-1</button>
                        <strong>${Number(cue.fields?.scoreA || 0)}</strong>
                        <button class="btn btn-xs btn-accent-soft" data-gfx-score="a:1">+1 A</button>
                    </div>
                    <div class="field-row" style="gap:4px;">
                        <button class="btn btn-xs btn-accent-soft" data-gfx-score="b:1">+1 B</button>
                        <strong>${Number(cue.fields?.scoreB || 0)}</strong>
                        <button class="btn btn-xs" data-gfx-score="b:-1">-1</button>
                    </div>
                </div>
            ` : ""}

            ${tpl.hasTimer ? `
                <div style="padding:9px; border-radius:7px; background:var(--bg-surface); border:1px solid var(--border); display:flex; flex-direction:column; gap:7px;">
                    <div class="field-row" style="justify-content:space-between;">
                        <span class="section-label" style="margin:0;">Stage Timer</span>
                        <span class="mono" id="gfxInspectorTimerVal" style="font-weight:800; font-size:14px;">${esc(ts.display)}</span>
                    </div>
                    <div class="field-row" style="gap:4px;">
                        ${showTransport ? `
                            <button class="btn btn-xs ${timer.running ? "btn-amber" : "btn-pvw solid"}" id="btnGfxTimerToggle" style="flex:1;">${timer.running ? "⏸ Pause" : "▶ Start"}</button>
                            <button class="btn btn-xs" id="btnGfxTimerReset">↺ Reset</button>
                        ` : ""}
                        <select id="selGfxTimerMode" style="${showTransport ? "width:auto;" : "flex:1;"} font-size:11px; padding:3px 6px;">
                            <option value="countdown" ${tMode === "countdown" ? "selected" : ""}>Countdown</option>
                            <option value="countup" ${tMode === "countup" || tMode === "stopwatch" ? "selected" : ""}>Count Up</option>
                            <option value="countToEnd" ${tMode === "countToEnd" ? "selected" : ""}>Count to End Time</option>
                            <option value="startToEnd" ${tMode === "startToEnd" ? "selected" : ""}>Start → End Gap</option>
                            <option value="clock" ${tMode === "clock" ? "selected" : ""}>Wall Clock</option>
                        </select>
                    </div>

                    ${isClock ? `
                        <div class="field-row" style="justify-content:space-between; font-size:11px;">
                            <label class="check-row"><input type="checkbox" id="chkGfxClock24h" ${timer.use24h ? "checked" : ""}> 24-Hour Clock</label>
                            <label class="check-row"><input type="checkbox" id="chkGfxClockSec" ${timer.showSeconds !== false ? "checked" : ""}> Show Seconds</label>
                        </div>
                    ` : `
                        ${tMode !== "countToEnd" && tMode !== "startToEnd" ? `
                            <div class="field">
                                <label>Duration (HH:MM:SS)</label>
                                <input type="text" id="inpGfxTimerHms" value="${esc(formatTimerSec(timer.durationSec ?? 300, { alwaysHMS: true }))}" placeholder="00:05:00" class="mono">
                            </div>
                        ` : ""}

                        ${tMode === "countToEnd" || tMode === "startToEnd" ? `
                            <div class="field-row" style="gap:6px;">
                                ${tMode === "startToEnd" ? `<div class="field" style="flex:1;"><label>Start (HH:MM)</label><input type="text" id="inpGfxTimerStart" value="${esc(timer.startTime || "10:00")}" class="mono"></div>` : ""}
                                <div class="field" style="flex:1;"><label>End Time (HH:MM)</label><input type="text" id="inpGfxTimerEnd" value="${esc(timer.endTime || "10:30")}" class="mono"></div>
                            </div>
                            ${tMode === "startToEnd" ? `
                                <div class="field-row" style="justify-content:space-between; font-size:11px;">
                                    <span class="muted">Computed Gap: <strong>${esc(formatTimerSec(gapSec, { alwaysHMS: true }))}</strong></span>
                                    <label class="check-row"><input type="checkbox" id="chkGfxTrackEnd" ${timer.trackWallClock ? "checked" : ""}> Track Clock End</label>
                                </div>
                            ` : ""}
                        ` : ""}

                        <div class="field-row" style="gap:3px; flex-wrap:wrap;">
                            ${[[-60,"-1m"],[-30,"-30s"],[30,"+30s"],[60,"+1m"],[300,"+5m"]].map(([d, lbl]) => `
                                <button class="btn btn-xs" data-gfx-tadj="${d}" style="flex:1;">${lbl}</button>
                            `).join("")}
                        </div>

                        <div class="field-row" style="gap:6px;">
                            <label class="check-row" style="font-size:11px; flex:1;"><input type="checkbox" id="chkGfxOvertime" ${timer.allowOvertime !== false ? "checked" : ""}> Overtime (-00:01)</label>
                            <div class="field" style="width:76px;"><label>Warn</label><input type="text" id="inpGfxWarnHms" value="${esc(formatTimerSec(timer.warnSec ?? 120, { alwaysHMS: false }))}" class="mono" style="font-size:11px; padding:3px 5px;"></div>
                            <div class="field" style="width:76px;"><label>Red</label><input type="text" id="inpGfxDangerHms" value="${esc(formatTimerSec(timer.dangerSec ?? 30, { alwaysHMS: false }))}" class="mono" style="font-size:11px; padding:3px 5px;"></div>
                        </div>
                    `}

                    <div class="field" style="padding-top:6px; border-top:1px solid var(--border); gap:5px;">
                        <div class="field-row" style="justify-content:space-between;">
                            <label style="margin:0;">Speaker Message</label>
                            ${timer.messageVisible ? `<span class="badge red">ON SCREEN</span>` : `<span class="muted" style="font-size:10px;">Draft</span>`}
                        </div>
                        <input type="text" id="inpGfxTimerMsg" value="${esc(timer.message || "")}" placeholder="Type speaker cue, then Push to Screen..." style="font-size:11.5px;">
                        <div class="field-row" style="gap:4px;">
                            ${timer.messageVisible ? `
                                <button class="btn btn-xs btn-accent-soft" id="btnGfxTimerMsgPush" title="Push updated message text to screen">↻ Push</button>
                                <button class="btn btn-xs btn-pgm solid" id="btnGfxTimerMsgHide" style="flex:1;" title="Remove message from screen">■ Hide from Screen</button>
                            ` : `
                                <button class="btn btn-xs btn-accent-soft" id="btnGfxTimerMsgPush" style="flex:1;" title="Send message live to output">▶ Push to Screen</button>
                            `}
                            <button class="btn btn-xs ${timer.messageFlash ? "btn-amber solid" : ""}" id="btnGfxTimerFlash" title="Pulse message">⚡</button>
                            ${timer.message || timer.messageVisible ? `<button class="btn btn-xs" id="btnGfxTimerMsgClr" title="Clear draft & hide message">✕</button>` : ""}
                        </div>
                        <label class="check-row" style="font-size:11px;"><input type="checkbox" id="chkGfxTimerMsgReplace" ${timer.messageReplace ? "checked" : ""}> Replace Timer on Screen</label>
                    </div>
                </div>
            ` : ""}

            ${fieldsHtml}

            <div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:7px;">
                <div class="field-row" style="justify-content:space-between;">
                    <span class="section-label" style="margin:0;">Position</span>
                    <button class="btn btn-xs" id="btnGfxResetTransform">Reset</button>
                </div>
                <div class="gfx-pos-row">
                    <div class="gfx-pos-grid" title="Quick screen anchor positions">
                        ${anchorIds.map(pid => `
                            <button type="button" class="gfx-pos-dot ${!isFreeform && tr.preset === pid ? "active" : ""}" data-gfx-pospreset="${pid}" title="${esc(GFX_POSITION_PRESETS.find(p => p.id === pid)?.label || pid)}"></button>
                        `).join("")}
                    </div>
                    <div style="flex:1; display:flex; flex-direction:column; gap:5px;">
                        <select id="selGfxPosMode" style="font-size:11.5px;">
                            ${GFX_POSITION_PRESETS.map(p => `<option value="${esc(p.id)}" ${!isFreeform && tr.preset === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
                            <option value="freeform" ${isFreeform ? "selected" : ""}>Freeform (Custom Move &amp; Scale)</option>
                        </select>
                        <button type="button" class="btn btn-xs ${isFreeform ? "btn-accent-soft" : ""}" id="btnGfxPosFreeform">
                            ${isFreeform ? "✓ Freeform Active (Drag Stage)" : "Switch to Freeform"}
                        </button>
                    </div>
                </div>
                <div class="field">
                    <label>Scale ${isFreeform ? "(20–300%)" : "(50–150%)"} <span class="mono" data-ro="gfxScale">${Math.round((tr.scale ?? 1) * 100)}%</span></label>
                    <input type="range" id="rngGfxScale" data-ro-scale="100" min="${isFreeform ? "0.2" : "0.5"}" max="${isFreeform ? "3.0" : "1.5"}" step="0.05" value="${Number(tr.scale ?? 1)}">
                </div>
                ${isFreeform ? `
                    <div class="field">
                        <label>Position X <span class="mono" data-ro="gfxX">${Number(tr.x || 0).toFixed(1)}%</span></label>
                        <input type="range" id="rngGfxPosX" min="-100" max="100" step="0.5" value="${Number(tr.x || 0)}">
                    </div>
                    <div class="field">
                        <label>Position Y <span class="mono" data-ro="gfxY">${Number(tr.y || 0).toFixed(1)}%</span></label>
                        <input type="range" id="rngGfxPosY" min="-100" max="100" step="0.5" value="${Number(tr.y || 0)}">
                    </div>
                ` : ""}
            </div>

            <div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:7px;">
                <span class="section-label" style="margin:0;">Refresh &amp; Animations</span>
                <select id="selGfxUpdateMode" title="Live update behavior when already On Air">
                    <option value="partial" ${cue.updateMode === "partial" ? "selected" : ""}>Partial Refresh (Update Text In Place)</option>
                    <option value="full" ${cue.updateMode === "full" ? "selected" : ""}>Full Refresh (Animate Out → Swap → Animate In)</option>
                </select>
                <div class="field-row" style="gap:6px;">
                    <select id="selGfxAnimIn" style="flex:1;" title="Animate In">${GFX_ANIMATIONS.map(a => `<option value="${a.id}" ${cue.animIn === a.id ? "selected" : ""}>In: ${esc(a.label)}</option>`).join("")}</select>
                    <select id="selGfxAnimOut" style="flex:1;" title="Animate Out">${GFX_ANIMATIONS.map(a => `<option value="${a.id}" ${cue.animOut === a.id ? "selected" : ""}>Out: ${esc(a.label)}</option>`).join("")}</select>
                </div>
                <div class="field-row" style="gap:6px;">
                    <div class="field" style="flex:1;"><label>Auto-Out (s, 0=off)</label><input type="number" id="inpGfxAutoOut" min="0" max="300" value="${Number(cue.autoOutSec) || 0}"></div>
                    ${tpl.hasCycle ? `<div class="field" style="flex:1;"><label>Cycle List (s, 0=off)</label><input type="number" id="inpGfxCycleSec" min="0" max="120" value="${Number(cue.cycleSec) || 0}"></div>` : ""}
                </div>
            </div>
        `;
    }

    if (inspectorTab === "list") {
        const tpl = GfxEngine.getTemplate(cue.templateId);
        if (!tpl.supportsList) {
            return `<p class="muted" style="font-size:12px;">${esc(tpl.name)} uses single fields instead of a Data List.</p>`;
        }
        const items = Array.isArray(cue.items) ? cue.items : [];
        const lFields = tpl.listFields || [];
        const bakeInfo = GfxEngine.canPrebakeCue(cue);
        return `
            <div class="field-row" style="justify-content:space-between;">
                <span class="section-label" style="margin:0;">${esc(tpl.listLabel || "Items")} (${items.length})</span>
                <div class="field-row" style="gap:4px;">
                    <button class="btn btn-xs btn-accent-soft" id="btnGfxAddRow">+ Row</button>
                    ${bakeInfo.allowed
                        ? `<button class="btn btn-xs" id="btnGfxBakeList" title="Render every row to Media Pool stills">🧁 Bake List</button>`
                        : `<button class="btn btn-xs" id="btnGfxBakeList" disabled title="${esc(bakeInfo.reason)}">⚡ Dynamic Only</button>`
                    }
                </div>
            </div>
            ${items.map((row, idx) => `
                <div class="gfx-list-row ${cue.activeItemIndex === idx ? "active" : ""}">
                    <div style="display:flex; flex-direction:column; gap:4px;">
                        ${lFields.map(lf => `
                            <input type="text" data-gfx-row="${idx}:${esc(lf.key)}" placeholder="${esc(lf.label)}" value="${esc(row[lf.key] ?? "")}" style="font-size:11.5px; padding:4px 6px;">
                        `).join("")}
                        ${Number.isInteger(row.bakedSlotId) ? `<span class="badge" style="align-self:flex-start;">Baked MP Slot ${row.bakedSlotId + 1}</span>` : ""}
                    </div>
                    <div style="display:flex; flex-direction:column; gap:4px;">
                        <button class="btn btn-xs ${cue.activeItemIndex === idx ? "btn-accent-soft" : ""}" data-gfx-selrow="${idx}" title="Load / Take Row">▶</button>
                        <button class="btn btn-xs" data-gfx-delrow="${idx}" title="Remove Row">✕</button>
                    </div>
                </div>
            `).join("")}
            ${!items.length ? `<p class="muted" style="font-size:12px;">Click <strong>+ Row</strong> or <strong>📋 List</strong> on the left to populate multiple speakers, Q&amp;As, or timers.</p>` : ""}
        `;
    }

    // Theme & Live JSON Feed tab
    const th = g.theme;
    const df = g.dataFeed || {};
    return `
        <span class="section-label" style="margin:0;">Show Brand Theme</span>
        <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:8px;">
            <label class="field-row" style="justify-content:space-between; font-size:11.5px;">Primary <input type="color" data-gfx-theme="primary" value="${esc(th.primary || "#0ea5e9")}"></label>
            <label class="field-row" style="justify-content:space-between; font-size:11.5px;">Accent <input type="color" data-gfx-theme="accent" value="${esc(th.accent || "#f59e0b")}"></label>
            <label class="field-row" style="justify-content:space-between; font-size:11.5px;">Surface <input type="color" data-gfx-theme="surface" value="${esc(th.surface || "#0b1220")}"></label>
            <label class="field-row" style="justify-content:space-between; font-size:11.5px;">Text <input type="color" data-gfx-theme="text" value="${esc(th.text || "#f8fafc")}"></label>
        </div>
        <div class="field">
            <label>Safe Area Margin <span class="mono">${Number(th.safeMarginPct ?? 5)}%</span></label>
            <input type="range" data-gfx-theme="safeMarginPct" min="0" max="10" value="${Number(th.safeMarginPct ?? 5)}">
        </div>
        <div class="field">
            <label>Corner Radius <span class="mono">${Number(th.radius ?? 10)}px</span></label>
            <input type="range" data-gfx-theme="radius" min="0" max="24" value="${Number(th.radius ?? 10)}">
        </div>
        <div class="field-row" style="justify-content:space-between;">
            <span style="font-size:12px;">Show Logo</span>
            <div class="field-row" style="gap:4px;">
                <label class="btn btn-xs btn-accent-soft" style="cursor:pointer;">Upload Logo <input type="file" id="inpGfxLogoFile" accept="image/*" style="display:none;"></label>
                ${th.logoDataUrl ? `<button class="btn btn-xs" id="btnGfxClearLogo">Clear</button>` : ""}
            </div>
        </div>

        <div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:7px;">
            <span class="section-label" style="margin:0;">Live JSON Data Feed</span>
            <p class="muted" style="font-size:11px; margin:0;">Use <code>{{feed.path}}</code> inside any field or push JSON to <code>/api/gfx/data</code>.</p>
            <div class="field">
                <label>Poll URL (optional)</label>
                <input type="text" id="inpGfxFeedUrl" placeholder="http://127.0.0.1:8993/api/gfx/data" value="${esc(df.url || "")}">
            </div>
            <div class="field-row" style="justify-content:space-between;">
                <label class="check-row"><input type="checkbox" id="chkGfxFeedEnabled" ${df.enabled ? "checked" : ""}> Auto-Poll</label>
                <button class="btn btn-xs" id="btnGfxFeedPull">↻ Pull Now</button>
            </div>
            <div class="field">
                <label>Test / Manual JSON Payload</label>
                <textarea id="txtGfxFeedJson" rows="4" style="font-family:var(--font-mono); font-size:11px;">${esc(JSON.stringify(df.data || {}, null, 2))}</textarea>
            </div>
            <button class="btn btn-xs btn-accent-soft" id="btnGfxApplyFeedJson">Apply JSON to Live Fields</button>
        </div>
    `;
}

function render(container) {
    ensureGfxCssInjected();
    const g = GfxEngine.ensureGfxState();
    const cue = getSelectedCue();
    const esc = AppUI.esc;
    const mode = GfxEngine.getOutputMode();
    const outputs = GfxEngine.getOutputs();
    const monOut = GfxEngine.getOutput(activeMonitorOutputId);
    activeMonitorOutputId = monOut?.id || "program";
    const monSlots = GfxEngine.getOutputSlots(activeMonitorOutputId);
    const anyMonOnAir = monSlots.some(s => s.state === "on" && s.onAirCueId);
    const anyOnAir = Object.values(g.liveSlots || {}).some(s => s?.state === "on" && s.onAirCueId);
    const cuePos = cue ? normalizeCueTransform(cue.transform) : { mode: "preset", preset: "default", x: 0, y: 0, scale: 1 };
    const cuePosLabel = GFX_POSITION_PRESETS.find(p => p.id === cuePos.preset)?.label || "Default";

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
            <div class="subbar">
                <div class="field-row" style="gap:8px; flex-wrap:wrap;">
                    <button class="btn btn-xs ${studioMode === "designer" ? "btn-accent-soft" : ""}" id="btnGfxDesignerToggle">
                        ${studioMode === "designer" ? "← Back to Rundown" : "🎨 Custom Designer"}
                    </button>
                    <div class="seg" title="Switch GFX delivery between ATEM Media Players and Dynamic Browser Outputs">
                        <button class="seg-item ${mode === "atemMp" ? "active" : ""}" data-gfx-mode="atemMp">ATEM MP (Static)</button>
                        <button class="seg-item ${mode === "webpage" ? "active" : ""}" data-gfx-mode="webpage">Webpage (Dynamic)</button>
                    </div>
                    <button class="btn btn-xs btn-pgm solid" id="btnGfxTakeSelected" ${cue ? "" : "disabled"}>▶ TAKE ${cue ? esc(cue.name) : "Cue"}${cue ? ` → ${esc(GfxEngine.getOutput(cue.outputId)?.name || "Program")} / ${esc(cue.channelId || "main")}` : ""}</button>
                    <button class="btn btn-xs ${anyOnAir ? "btn-amber solid" : ""}" id="btnGfxOutAll" ${anyOnAir ? "" : "disabled"}>■ OUT ALL</button>
                    ${mode === "atemMp" ? `
                        <button class="btn btn-xs" id="btnGfxPushMP" ${cue ? "" : "disabled"}>📤 Push MP</button>
                        <button class="btn btn-xs" id="btnGfxBakeAll">🧁 Pre-Bake All</button>
                    ` : `
                        <button class="btn btn-xs btn-accent-soft" id="btnGfxOpenLive">⧉ Open ${esc(monOut?.name || "Output")}</button>
                        <button class="btn btn-xs" id="btnGfxOpenFillKey">⧉ Fill+Key</button>
                        <button class="btn btn-xs" id="btnGfxCopyUrl">🔗 Copy URL</button>
                    `}
                </div>
                <div class="field-row" style="gap:6px; flex-wrap:wrap;">
                    <select id="selGfxBackdrop" style="width:auto; padding:3px 7px; font-size:11px;" title="Preview Stage Backdrop">
                        <option value="cam" ${stageBackdrop === "cam" ? "selected" : ""}>BG: Live Cam Sim</option>
                        <option value="checker" ${stageBackdrop === "checker" ? "selected" : ""}>BG: Transparent</option>
                        <option value="bars" ${stageBackdrop === "bars" ? "selected" : ""}>BG: SMPTE Bars</option>
                        <option value="chroma" ${stageBackdrop === "chroma" ? "selected" : ""}>BG: Chroma Green</option>
                    </select>
                    <button class="btn btn-xs ${showSafeGuides ? "btn-accent-soft" : ""}" id="btnGfxSafe">Safe Area</button>
                </div>
            </div>

            <div id="gfxWorkspaceBody" style="flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden;"></div>
        </div>
    `;

    // Wire Subbar buttons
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

    bodyHost.innerHTML = `
        <div class="gfx-body">
            <aside class="gfx-rundown-col">
                ${renderRundownHtml(g, ctx)}
            </aside>

            <main class="gfx-stage-col">
                <div class="gfx-stage-bar">
                    <div class="field-row" style="gap:6px; flex-wrap:wrap;">
                        <span class="muted" style="font-size:10.5px;">Monitor output:</span>
                        <div class="seg" title="Select the output whose composited live result is monitored">
                        ${outputs.map(o => {
                            const oLive = GfxEngine.getOutputSlots(o.id).some(s => s.state === "on" && s.onAirCueId);
                            return `
                                <button class="seg-item ${activeMonitorOutputId === o.id ? "active" : ""}" data-gfx-mon="${esc(o.id)}">
                                    <span class="dot ${oLive ? "air" : ""}" style="margin-right:4px;"></span>${esc(o.name)}
                                </button>
                            `;
                        }).join("")}
                        </div>
                    </div>
                    <div class="field-row" style="gap:6px;">
                        <div class="seg" title="Choose between editing one design or viewing the composited live output">
                            <button class="seg-item ${stageViewMode === "selected" ? "active" : ""}" data-gfx-stage-view="selected">Selected Design</button>
                            <button class="seg-item ${stageViewMode === "output" ? "active" : ""}" data-gfx-stage-view="output">Composited Output</button>
                        </div>
                    </div>
                    <span class="muted" style="font-size:11px;">
                        ${stageViewMode === "selected"
                            ? `Viewing selected design · Destination: ${esc(GfxEngine.getOutput(cue?.outputId)?.name || monOut?.name || "Program")} / ${esc(cue?.channelId || "main")}`
                            : (anyMonOnAir
                                ? `Composited live output · ${esc(monOut?.name || "")}`
                                : `Composited output · ${esc(monOut?.name || "")} is clear`)}
                    </span>
                </div>

                <div class="gfx-stage-bar">
                    <div class="gfx-channel-strip">
                        ${monSlots.map(s => {
                            const chMeta = g.channels.find(c => c.id === s.channelId);
                            const onCue = s.onAirCueId ? GfxEngine.getCue(s.onAirCueId) : null;
                            return `
                                <div class="gfx-ch-pill ${s.state === "on" ? "on" : ""}">
                                    <span class="dot ${s.state === "on" ? "air" : ""}"></span>
                                    <strong>${esc(chMeta?.name || s.channelId)}:</strong>
                                    <span>${s.state === "on" && onCue ? esc(onCue.name) : "OFF"}</span>
                                    ${s.state === "on" ? `<button class="btn btn-xs" data-gfx-chclear="${esc(s.outputId)}:${esc(s.channelId)}">Out</button>` : ""}
                                </div>
                            `;
                        }).join("")}
                    </div>
                </div>

                <div class="gfx-stage-frame bg-${esc(stageBackdrop)}" id="gfxStudioStageFrame">
                    <div class="gfx-stage-scaler" id="gfxStudioScaler">
                        <div class="gfx-stage-root" id="gfxStudioStageRoot"></div>
                    </div>
                    ${showSafeGuides ? `<div class="safe-guides"><div class="safe-action"></div><div class="safe-title"></div></div>` : ""}
                    <div class="gfx-stage-drag-surface ${cuePos.mode === "freeform" && stageViewMode === "selected" ? "" : "locked"}" id="gfxStageDragSurface" title="${stageViewMode === "output" ? "Composited output is read-only; switch to Selected Design to edit" : (cuePos.mode === "freeform" ? "Drag to move active graphic on canvas" : "Select Freeform position mode to drag freely")}"></div>
                </div>
            </main>

            <aside class="gfx-inspector-col">
                <div class="gfx-col-head">
                    <div class="seg" style="width:100%;">
                        ${[["cue","Cue"],["list","Data List"],["theme","Theme & Data"],["output","Delivery & Routing"]].map(([k, lbl]) => `
                            <button class="seg-item ${inspectorTab === k ? "active" : ""}" data-gfx-itab="${k}" style="flex:1; font-size:11px;">${lbl}</button>
                        `).join("")}
                    </div>
                </div>
                <div class="gfx-inspector-body">
                    ${renderInspectorHtml(cue)}
                </div>
            </aside>
        </div>
    `;

    const frame = container.querySelector("#gfxStudioStageFrame");
    renderStageContent(container);
    updateStageScale(frame);
    if (_stageResizeObs) { _stageResizeObs.disconnect(); _stageResizeObs = null; }
    if (frame && typeof ResizeObserver !== "undefined") {
        _stageResizeObs = new ResizeObserver(() => updateStageScale(frame));
        _stageResizeObs.observe(frame);
    }

    wireRundownEvents(container, ctx);
    container.querySelectorAll("[data-gfx-stage-view]").forEach(btn => {
        btn.addEventListener("click", () => {
            stageViewMode = btn.dataset.gfxStageView === "output" ? "output" : "selected";
            render(container);
        });
    });

    // Stage interactive Move drag (active in Freeform mode)
    const dragSurf = container.querySelector("#gfxStageDragSurface");
    dragSurf?.addEventListener("pointerdown", (e) => {
        if (!cue || stageViewMode !== "selected") return;
        const curTr = normalizeCueTransform(cue.transform);
        if (curTr.mode !== "freeform") return;
        e.preventDefault();
        const rect = frame.getBoundingClientRect();
        const sx = e.clientX, sy = e.clientY;
        const startX = Number(curTr.x || 0), startY = Number(curTr.y || 0);

        const onMove = (ev) => {
            const dxPct = ((ev.clientX - sx) / rect.width) * 100;
            const dyPct = ((ev.clientY - sy) / rect.height) * 100;
            const tr = GfxEngine.setCueTransform(cue.id, {
                mode: "freeform",
                x: Number((startX + dxPct).toFixed(1)),
                y: Number((startY + dyPct).toFixed(1))
            });
            const elTr = container.querySelector("#gfxStudioStageRoot .gfx-cue-transform");
            if (elTr && tr) {
                const tpl = GfxEngine.getTemplate(cue.templateId);
                const tm = buildCueTransformCss(cue, tpl, cue.fields || {});
                elTr.style.transformOrigin = tm.origin;
                elTr.style.transform = tm.transformStyle;
            }
            const roX = container.querySelector('[data-ro="gfxX"]');
            const roY = container.querySelector('[data-ro="gfxY"]');
            if (roX && tr) roX.value = tr.x.toFixed(1);
            if (roY && tr) roY.value = tr.y.toFixed(1);
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
            render(container);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });

    container.querySelector("#selGfxBackdrop")?.addEventListener("change", (e) => {
        stageBackdrop = e.target.value;
        frame.className = `gfx-stage-frame bg-${stageBackdrop}`;
    });
    container.querySelector("#btnGfxSafe")?.addEventListener("click", () => {
        showSafeGuides = !showSafeGuides;
        render(container);
    });
    container.querySelectorAll("[data-gfx-mon]").forEach(btn => {
        btn.addEventListener("click", () => {
            activeMonitorOutputId = btn.dataset.gfxMon;
            render(container);
        });
    });
    container.querySelectorAll("[data-gfx-chclear]").forEach(btn => {
        btn.addEventListener("click", () => {
            const [outId, chId] = btn.dataset.gfxChclear.split(":");
            GfxEngine.outSlot(outId, chId);
        });
    });
    container.querySelectorAll("[data-gfx-itab]").forEach(btn => {
        btn.addEventListener("click", () => {
            inspectorTab = btn.dataset.gfxItab;
            render(container);
        });
    });

    // Cue inspector wiring
    if (cue && inspectorTab === "cue") {
        container.querySelector("#inpGfxCueName")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { name: e.target.value }));
        container.querySelector("#btnGfxDupCue")?.addEventListener("click", () => {
            const c = GfxEngine.duplicateCue(cue.id);
            if (c) selectedCueId = c.id;
        });
        container.querySelector("#btnGfxDelCue")?.addEventListener("click", () => { GfxEngine.deleteCue(cue.id); selectedCueId = null; });
        container.querySelector("#selGfxCueOutput")?.addEventListener("change", (e) => {
            GfxEngine.updateCue(cue.id, { outputId: e.target.value });
            activeMonitorOutputId = e.target.value;
            render(container);
        });
        container.querySelector("#selGfxCueChannel")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { channelId: e.target.value }));
        container.querySelectorAll("[data-gfx-field]").forEach(el => {
            const key = el.dataset.gfxField;
            const evt = el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input";
            el.addEventListener(evt, () => {
                const v = el.type === "checkbox" ? el.checked : el.type === "range" || el.type === "number" ? Number(el.value) : el.value;
                GfxEngine.setCueField(cue.id, key, v);
                renderStageContent(container);
            });
        });
        container.querySelectorAll("[data-gfx-score]").forEach(btn => {
            btn.addEventListener("click", () => {
                const [side, delta] = btn.dataset.gfxScore.split(":");
                GfxEngine.adjustScore(cue.id, side, Number(delta));
            });
        });

        // Stage Timer UI Wiring
        container.querySelector("#btnGfxTimerToggle")?.addEventListener("click", () => {
            const t = g.timers?.[cue.id];
            if (t?.running) GfxEngine.timerPause(cue.id);
            else GfxEngine.timerStart(cue.id);
            render(container);
        });
        container.querySelector("#btnGfxTimerReset")?.addEventListener("click", () => {
            GfxEngine.timerReset(cue.id);
            render(container);
        });
        container.querySelector("#selGfxTimerMode")?.addEventListener("change", (e) => {
            GfxEngine.setTimerMode(cue.id, e.target.value);
            render(container);
        });
        container.querySelector("#inpGfxTimerHms")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { durationHms: e.target.value });
            render(container);
        });
        container.querySelector("#inpGfxTimerStart")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { startTime: e.target.value });
            render(container);
        });
        container.querySelector("#inpGfxTimerEnd")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { endTime: e.target.value });
            render(container);
        });
        container.querySelector("#chkGfxTrackEnd")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { trackWallClock: e.target.checked });
            render(container);
        });
        container.querySelector("#chkGfxClock24h")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { use24h: e.target.checked });
            render(container);
        });
        container.querySelector("#chkGfxClockSec")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { showSeconds: e.target.checked });
            render(container);
        });
        container.querySelectorAll("[data-gfx-tadj]").forEach(btn => {
            btn.addEventListener("click", () => {
                GfxEngine.timerAdjustSec(cue.id, Number(btn.dataset.gfxTadj));
                render(container);
            });
        });
        container.querySelector("#chkGfxOvertime")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { allowOvertime: e.target.checked });
            render(container);
        });
        container.querySelector("#inpGfxWarnHms")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { warnSec: Math.max(0, parseDurationToSec(e.target.value)) });
            render(container);
        });
        container.querySelector("#inpGfxDangerHms")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { dangerSec: Math.max(0, parseDurationToSec(e.target.value)) });
            render(container);
        });
        container.querySelector("#inpGfxTimerMsg")?.addEventListener("input", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { message: e.target.value });
        });
        container.querySelector("#btnGfxTimerMsgPush")?.addEventListener("click", () => {
            const msgVal = container.querySelector("#inpGfxTimerMsg")?.value;
            GfxEngine.setTimerMessageLive(cue.id, true, { message: msgVal });
            render(container);
        });
        container.querySelector("#btnGfxTimerMsgHide")?.addEventListener("click", () => {
            GfxEngine.setTimerMessageLive(cue.id, false);
            render(container);
        });
        container.querySelector("#chkGfxTimerMsgReplace")?.addEventListener("change", (e) => {
            GfxEngine.updateTimerConfig(cue.id, { messageReplace: e.target.checked });
            render(container);
        });
        container.querySelector("#btnGfxTimerFlash")?.addEventListener("click", () => {
            const cur = g.timers?.[cue.id]?.messageFlash;
            GfxEngine.updateTimerConfig(cue.id, { messageFlash: !cur });
            render(container);
        });
        container.querySelector("#btnGfxTimerMsgClr")?.addEventListener("click", () => {
            GfxEngine.setTimerMessageLive(cue.id, false, { clearDraft: true });
            render(container);
        });

        // Position Presets, Freeform Mode & Scaling
        container.querySelector("#selGfxPosMode")?.addEventListener("change", (e) => {
            const val = e.target.value;
            if (val === "freeform") GfxEngine.setCueTransform(cue.id, { mode: "freeform" });
            else GfxEngine.setCueTransform(cue.id, { mode: "preset", preset: val });
            render(container);
        });
        container.querySelectorAll("[data-gfx-pospreset]").forEach(btn => {
            btn.addEventListener("click", () => {
                GfxEngine.setCueTransform(cue.id, { mode: "preset", preset: btn.dataset.gfxPospreset });
                render(container);
            });
        });
        container.querySelector("#btnGfxPosFreeform")?.addEventListener("click", () => {
            const curMode = normalizeCueTransform(cue.transform).mode;
            GfxEngine.setCueTransform(cue.id, { mode: curMode === "freeform" ? "preset" : "freeform" });
            render(container);
        });
        container.querySelector("#rngGfxPosX")?.addEventListener("input", (e) => {
            GfxEngine.setCueTransform(cue.id, { mode: "freeform", x: Number(e.target.value) });
            renderStageContent(container);
        });
        container.querySelector("#rngGfxPosY")?.addEventListener("input", (e) => {
            GfxEngine.setCueTransform(cue.id, { mode: "freeform", y: Number(e.target.value) });
            renderStageContent(container);
        });
        container.querySelector("#rngGfxScale")?.addEventListener("input", (e) => {
            GfxEngine.setCueTransform(cue.id, { scale: Number(e.target.value) });
            renderStageContent(container);
        });
        container.querySelector("#btnGfxResetTransform")?.addEventListener("click", () => {
            GfxEngine.resetCueTransform(cue.id);
            render(container);
        });

        container.querySelector("#selGfxUpdateMode")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { updateMode: e.target.value }));
        container.querySelector("#selGfxAnimIn")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { animIn: e.target.value }));
        container.querySelector("#selGfxAnimOut")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { animOut: e.target.value }));
        container.querySelector("#inpGfxAutoOut")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { autoOutSec: Number(e.target.value) || 0 }));
        container.querySelector("#inpGfxCycleSec")?.addEventListener("change", (e) => GfxEngine.updateCue(cue.id, { cycleSec: Number(e.target.value) || 0 }));
    }

    // Data List wiring
    if (cue && inspectorTab === "list") {
        container.querySelector("#btnGfxAddRow")?.addEventListener("click", () => GfxEngine.addCueItem(cue.id, {}));
        container.querySelector("#btnGfxBakeList")?.addEventListener("click", async () => {
            const info = GfxEngine.canPrebakeCue(cue);
            if (!info.allowed) return AppUI.toast(info.reason, "err");
            const res = await GfxEngine.bakeCueList(cue.id);
            AppUI.toast(`Baked ${res.length} item(s) to Media Pool.`, "ok");
        });
        container.querySelectorAll("[data-gfx-row]").forEach(inp => {
            inp.addEventListener("input", () => {
                const [idx, key] = inp.dataset.gfxRow.split(":");
                GfxEngine.updateCueItem(cue.id, Number(idx), { [key]: inp.value });
                renderStageContent(container);
            });
        });
        container.querySelectorAll("[data-gfx-selrow]").forEach(btn => {
            btn.addEventListener("click", () => GfxEngine.selectCueItem(cue.id, Number(btn.dataset.gfxSelrow)));
        });
        container.querySelectorAll("[data-gfx-delrow]").forEach(btn => {
            btn.addEventListener("click", () => GfxEngine.deleteCueItem(cue.id, Number(btn.dataset.gfxDelrow)));
        });
    }

    // Theme & JSON Feed wiring
    if (inspectorTab === "theme") {
        container.querySelectorAll("[data-gfx-theme]").forEach(el => {
            el.addEventListener("input", () => {
                const key = el.dataset.gfxTheme;
                const val = el.type === "range" ? Number(el.value) : el.value;
                GfxEngine.updateTheme({ [key]: val });
                renderStageContent(container);
            });
        });
        container.querySelector("#inpGfxLogoFile")?.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const r = new FileReader();
            r.onload = () => GfxEngine.updateTheme({ logoDataUrl: String(r.result || "") });
            r.readAsDataURL(file);
        });
        container.querySelector("#btnGfxClearLogo")?.addEventListener("click", () => GfxEngine.updateTheme({ logoDataUrl: "" }));
        container.querySelector("#inpGfxFeedUrl")?.addEventListener("change", (e) => GfxEngine.setDataFeedConfig({ url: e.target.value }));
        container.querySelector("#chkGfxFeedEnabled")?.addEventListener("change", (e) => GfxEngine.setDataFeedConfig({ enabled: e.target.checked }));
        container.querySelector("#btnGfxFeedPull")?.addEventListener("click", () => GfxEngine.pollDataFeedNow());
        container.querySelector("#btnGfxApplyFeedJson")?.addEventListener("click", () => {
            try {
                const obj = JSON.parse(container.querySelector("#txtGfxFeedJson")?.value || "{}");
                GfxEngine.applyExternalData(obj, { replace: true });
                AppUI.toast("Applied JSON data feed.", "ok");
            } catch (err) {
                AppUI.toast(`Invalid JSON: ${err.message}`, "err");
            }
        });
    }

    // Output settings wiring (ATEM MP vs Separable Webpage Outputs)
    if (inspectorTab === "output") {
        container.querySelectorAll("[data-gfx-assign-mp]").forEach(chk => {
            chk.addEventListener("change", () => {
                const selected = [...container.querySelectorAll("[data-gfx-assign-mp]")]
                    .filter(c => c.checked)
                    .map(c => Number(c.dataset.gfxAssignMp));
                const next = selected.length ? selected : [0];
                GfxEngine.updateOutput({ assignedMPs: next, mediaPlayerIndex: next[0] });
                render(container);
            });
        });
        container.querySelector("#selGfxSwapStrategy")?.addEventListener("change", (e) => GfxEngine.updateOutput({ swapStrategy: e.target.value }));
        container.querySelector("#selGfxAutoDsk")?.addEventListener("change", (e) => GfxEngine.updateOutput({ autoDskIndex: Number(e.target.value) }));
        container.querySelector("#rngGfxFadeMs")?.addEventListener("input", (e) => GfxEngine.updateOutput({ fadeOutDurationMs: Number(e.target.value) }));
        container.querySelector("#btnGfxBakeAllSide")?.addEventListener("click", async () => {
            const res = await GfxEngine.bakeAllCues();
            AppUI.toast(`Pre-baked ${res.length} still(s) into Media Pool.`, "ok");
        });

        container.querySelector("#btnGfxAddOutput")?.addEventListener("click", () => {
            const created = GfxEngine.addOutput(`Output ${GfxEngine.getOutputs().length + 1}`);
            if (created) activeMonitorOutputId = created.id;
            render(container);
        });
        container.querySelectorAll("[data-gfx-delout]").forEach(btn => {
            btn.addEventListener("click", () => {
                GfxEngine.deleteOutput(btn.dataset.gfxDelout);
                activeMonitorOutputId = GfxEngine.getOutputs()[0]?.id || "program";
                render(container);
            });
        });
        container.querySelectorAll("[data-gfx-outprop]").forEach(el => {
            const [outId, prop] = el.dataset.gfxOutprop.split(":");
            const evt = el.tagName === "INPUT" ? "input" : "change";
            el.addEventListener(evt, () => {
                GfxEngine.updateOutputTarget(outId, { [prop]: el.value });
            });
        });
        container.querySelectorAll("[data-gfx-openout]").forEach(btn => {
            btn.addEventListener("click", () => GfxEngine.openLiveOutputWindow({ outputId: btn.dataset.gfxOpenout }));
        });
        container.querySelectorAll("[data-gfx-fkout]").forEach(btn => {
            btn.addEventListener("click", () => GfxEngine.openFillAndKeyPair({ outputId: btn.dataset.gfxFkout }));
        });
        container.querySelectorAll("[data-gfx-copyout]").forEach(btn => {
            btn.addEventListener("click", () => {
                const o = GfxEngine.getOutput(btn.dataset.gfxCopyout);
                const url = GfxEngine.getLiveOutputUrl({ outputId: btn.dataset.gfxCopyout, bg: o?.bgMode || "transparent" });
                navigator.clipboard?.writeText?.(url).catch(() => {});
                AppUI.toast(`Copied URL: ${url}`, "ok");
            });
        });
    }

    if (typeof enhanceRangeInputs === "function") enhanceRangeInputs(container);
}

function openDesigner(tplId = null, container = document.getElementById("appViewport")) {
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

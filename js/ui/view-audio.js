// =========================================================================
// FAIRLIGHT/CLASSIC AUDIO MIXER VIEW (js/ui/view-audio.js)
// Owner: audio controls. Renders channel strips, master controls, hardware meter mode, gain/balance/mix option controls, and peak reset.
// Exports/entry points: `ViewAudio` (ESM/global) with render and high-frequency meter/gain update methods.
// Load: ESM after AudioMixerEngine and global shell/state; DOM slider events are delegated and live bridge meter messages may be absent.
// State/resources: reads/mutates `state.audio` through the audio engine; view retains filtering/tab state and DOM element references.
// Flow: control event -> AudioMixerEngine -> notify/bridge -> shell full or live render; 15 Hz level frames patch VU CSS directly.
// Troubleshoot: verify Fairlight vs Classic mapping and channel key first, then meter mode/element IDs and the engine notification reason.
// =========================================================================

import { AudioMixerEngine, formatDb, dbToMeterPct } from "../audio/engine.js";

const ViewAudio = (() => {
    const esc = (v) => AppUI.esc(v);

    function clampSliderGain(db) {
        const n = Number(db);
        if (!Number.isFinite(n) || n <= -60) return -60;
        return Math.max(-60, Math.min(6, n));
    }

    function meterPairHtml(attrPrefix, key, lDb, rDb, lPk, rPk) {
        const lPct = dbToMeterPct(lDb);
        const rPct = dbToMeterPct(rDb);
        const lPkPct = dbToMeterPct(lPk);
        const rPkPct = dbToMeterPct(rPk);
        const lAttr = attrPrefix === "master" ? "data-aud-master-l" : `data-aud-meter-l="${esc(key)}"`;
        const rAttr = attrPrefix === "master" ? "data-aud-master-r" : `data-aud-meter-r="${esc(key)}"`;
        const lpAttr = attrPrefix === "master" ? "data-aud-master-pl" : `data-aud-peak-l="${esc(key)}"`;
        const rpAttr = attrPrefix === "master" ? "data-aud-master-pr" : `data-aud-peak-r="${esc(key)}"`;
        return `
            <div class="aud-meter-pair" aria-label="Stereo Level Meter">
                <div class="aud-meter-col">
                    <div class="aud-meter-fill" ${lAttr} style="height:${lPct}%;"></div>
                    <div class="aud-meter-peak" ${lpAttr} style="bottom:${lPkPct}%; opacity:${lPkPct > 1 ? 0.9 : 0};"></div>
                </div>
                <div class="aud-meter-col">
                    <div class="aud-meter-fill" ${rAttr} style="height:${rPct}%;"></div>
                    <div class="aud-meter-peak" ${rpAttr} style="bottom:${rPkPct}%; opacity:${rPkPct > 1 ? 0.9 : 0};"></div>
                </div>
            </div>
        `;
    }

    function render(container) {
        if (!container) return;
        const a = AudioMixerEngine.ensureState();
        const channels = AudioMixerEngine.getSortedChannels();
        const bridgeSt = typeof AtemBridge !== "undefined" ? AtemBridge.getStatus() : {};
        const sysLabel = a.system === "classic" ? "Classic Audio" : "Fairlight Audio";

        container.innerHTML = `
            <div class="aud-workspace">
                <div class="aud-toolbar">
                    <div class="field-row" style="gap:8px;">
                        <strong style="font-size:14px;">Audio Mixer</strong>
                        <span class="badge ${bridgeSt.atemConnected ? "green" : "cyan"}">${esc(sysLabel)} · ${bridgeSt.atemConnected ? (a._hardwareSynced ? "Hardware Synced" : "Live Connected") : "Offline Preview"}</span>
                        <span class="muted" style="font-size:11px;">${channels.length} channel(s)</span>
                    </div>
                    <div class="field-row" style="gap:10px;">
                        <label class="check-row" style="font-size:11px;" title="Stream real-time ATEM Fairlight VU meters over the local bridge">
                            <input type="checkbox" id="chkAudioLiveMeters" ${a.metersActive ? "checked" : ""} ${bridgeSt.atemConnected && a.system !== "classic" ? "" : "disabled"}>
                            Hardware Meters
                        </label>
                        <button type="button" class="btn btn-sm" id="btnAudioResetPeaks">↺ Reset Peaks</button>
                    </div>
                </div>

                <div class="aud-deck">
                    <div class="aud-strips">
                        ${channels.map(ch => {
                            const mix = ch.mixOption || "off";
                            const sVal = clampSliderGain(ch.gainDb);
                            return `
                                <div class="aud-strip is-${esc(mix)}" data-aud-ch="${esc(ch.key)}">
                                    <div class="aud-strip-head">
                                        <div class="aud-strip-name" title="${esc(ch.displayLabel)}">${esc(ch.displayLabel)}</div>
                                        <span class="mono muted" style="font-size:10px;">CH ${esc(ch.id)}</span>
                                    </div>

                                    <div class="aud-mix-btns">
                                        <button type="button" class="aud-mix-btn ${mix === "on" ? "is-on" : ""}" data-aud-mix-ch="${esc(ch.key)}" data-aud-mix-opt="on">ON</button>
                                        <button type="button" class="aud-mix-btn ${mix === "afv" ? "is-afv" : ""}" data-aud-mix-ch="${esc(ch.key)}" data-aud-mix-opt="afv">AFV</button>
                                        <button type="button" class="aud-mix-btn ${mix === "off" ? "is-off" : ""}" data-aud-mix-ch="${esc(ch.key)}" data-aud-mix-opt="off">OFF</button>
                                    </div>

                                    <div class="aud-fader-area">
                                        ${meterPairHtml("ch", ch.key, ch.leftDb, ch.rightDb, ch.leftPeakDb, ch.rightPeakDb)}
                                        <div class="aud-fader-wrap">
                                            <input type="number" step="0.5" min="-100" max="6" class="mono" data-aud-db="${esc(ch.key)}" value="${ch.gainDb <= -60 ? -60 : Number(ch.gainDb).toFixed(1)}" style="width:100%; text-align:center; font-size:11px;" aria-label="${esc(ch.displayLabel)} Gain dB">
                                            <input type="range" class="aud-fader-slider" min="-60" max="6" step="0.5" data-aud-fader="${esc(ch.key)}" value="${sVal}" aria-label="${esc(ch.displayLabel)} Fader">
                                            <span class="mono muted" data-aud-dblabel="${esc(ch.key)}" style="font-size:10px;">${formatDb(ch.gainDb)}</span>
                                        </div>
                                    </div>

                                    <div class="field" style="gap:2px;">
                                        <div class="field-row" style="justify-content:space-between; font-size:10px;">
                                            <span class="muted">Bal</span>
                                            <span class="mono" data-aud-ballabel="${esc(ch.key)}">${ch.balance === 0 ? "C" : ch.balance}</span>
                                        </div>
                                        <input type="range" min="-50" max="50" step="1" data-aud-bal="${esc(ch.key)}" value="${Number(ch.balance) || 0}" style="width:100%;" aria-label="${esc(ch.displayLabel)} Balance">
                                    </div>
                                </div>
                            `;
                        }).join("")}
                    </div>

                    <div class="aud-strip is-master" data-aud-master>
                        <div class="aud-strip-head">
                            <div class="aud-strip-name">MASTER OUT</div>
                            <span class="mono muted" style="font-size:10px;">PGM MIX</span>
                        </div>
                        <button type="button" class="btn btn-xs ${a.master?.followFadeToBlack ? "btn-amber solid" : ""}" id="btnAudioMasterFtb" title="Fade Audio with FTB">${a.master?.followFadeToBlack ? "● Follow FTB ON" : "Follow FTB"}</button>
                        <div class="aud-fader-area">
                            ${meterPairHtml("master", "master", a.master?.leftDb, a.master?.rightDb, a.master?.leftPeakDb, a.master?.rightPeakDb)}
                            <div class="aud-fader-wrap">
                                <input type="number" step="0.5" min="-100" max="6" id="inpAudioMasterDb" class="mono" value="${(a.master?.gainDb ?? 0) <= -60 ? -60 : Number(a.master?.gainDb ?? 0).toFixed(1)}" style="width:100%; text-align:center; font-size:11px;" aria-label="Master Gain dB">
                                <input type="range" class="aud-fader-slider" id="rngAudioMasterGain" min="-60" max="6" step="0.5" value="${clampSliderGain(a.master?.gainDb ?? 0)}" aria-label="Master Fader">
                                <span class="mono" id="lblAudioMasterDb" style="font-size:10.5px; font-weight:700;">${formatDb(a.master?.gainDb ?? 0)}</span>
                            </div>
                        </div>
                        <div class="muted" style="font-size:10px; text-align:center;">
                            ${bridgeSt.atemConnected ? "2-Way Hardware Link" : "Local Preview"}
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Toolbar listeners
        container.querySelector("#chkAudioLiveMeters")?.addEventListener("change", (e) => {
            AudioMixerEngine.setHardwareMeters(e.target.checked);
        });
        container.querySelector("#btnAudioResetPeaks")?.addEventListener("click", () => {
            AudioMixerEngine.resetPeaks(null);
        });
        container.querySelector("#btnAudioMasterFtb")?.addEventListener("click", () => {
            AudioMixerEngine.setMasterFollowFTB(!AudioMixerEngine.ensureState().master.followFadeToBlack);
        });

        // Master gain controls
        const syncMasterReadout = (val) => {
            const db = Number(val) <= -60 ? -100 : Number(val);
            AudioMixerEngine.setMasterGain(db);
            const lbl = container.querySelector("#lblAudioMasterDb");
            if (lbl) lbl.textContent = formatDb(db);
            const dbInp = container.querySelector("#inpAudioMasterDb");
            if (dbInp && document.activeElement !== dbInp) dbInp.value = db <= -60 ? -60 : db.toFixed(1);
            const rng = container.querySelector("#rngAudioMasterGain");
            if (rng && document.activeElement !== rng) rng.value = clampSliderGain(db);
        };
        container.querySelector("#rngAudioMasterGain")?.addEventListener("input", (e) => syncMasterReadout(e.target.value));
        container.querySelector("#inpAudioMasterDb")?.addEventListener("change", (e) => syncMasterReadout(e.target.value));

        // Channel controls
        container.querySelectorAll("[data-aud-mix-ch]").forEach(btn => {
            btn.addEventListener("click", () => {
                AudioMixerEngine.setChannelMixOption(btn.dataset.audMixCh, btn.dataset.audMixOpt);
            });
        });

        const updateChannelGainDom = (chKey, rawVal) => {
            const db = Number(rawVal) <= -60 ? -100 : Number(rawVal);
            AudioMixerEngine.setChannelGain(chKey, db);
            const strip = Array.from(container.querySelectorAll("[data-aud-ch]")).find(el => el.dataset.audCh === chKey);
            if (!strip) return;
            const lbl = strip.querySelector("[data-aud-dblabel]");
            if (lbl) lbl.textContent = formatDb(db);
            const dbInp = strip.querySelector("[data-aud-db]");
            if (dbInp && document.activeElement !== dbInp) dbInp.value = db <= -60 ? -60 : db.toFixed(1);
            const rng = strip.querySelector("[data-aud-fader]");
            if (rng && document.activeElement !== rng) rng.value = clampSliderGain(db);
        };
        container.querySelectorAll("[data-aud-fader]").forEach(rng => {
            rng.addEventListener("input", (e) => updateChannelGainDom(rng.dataset.audFader, e.target.value));
        });
        container.querySelectorAll("[data-aud-db]").forEach(inp => {
            inp.addEventListener("change", (e) => updateChannelGainDom(inp.dataset.audDb, e.target.value));
        });
        container.querySelectorAll("[data-aud-bal]").forEach(rng => {
            rng.addEventListener("input", (e) => {
                const chKey = rng.dataset.audBal;
                const bal = Math.max(-50, Math.min(50, Math.round(Number(e.target.value) || 0)));
                AudioMixerEngine.setChannelBalance(chKey, bal);
                const strip = rng.closest("[data-aud-ch]");
                const lbl = strip?.querySelector("[data-aud-ballabel]");
                if (lbl) lbl.textContent = bal === 0 ? "C" : String(bal);
            });
        });
    }

    function renderLiveMeters() {
        const a = state?.audio;
        if (!a) return;
        const m = a.master || {};
        const setBar = (el, pct) => { if (el) el.style.height = `${pct}%`; };
        const setPeak = (el, pct) => {
            if (!el) return;
            el.style.bottom = `${pct}%`;
            el.style.opacity = pct > 1 ? "0.9" : "0";
        };
        setBar(document.querySelector("[data-aud-master-l]"), dbToMeterPct(m.leftDb));
        setBar(document.querySelector("[data-aud-master-r]"), dbToMeterPct(m.rightDb));
        setPeak(document.querySelector("[data-aud-master-pl]"), dbToMeterPct(m.leftPeakDb));
        setPeak(document.querySelector("[data-aud-master-pr]"), dbToMeterPct(m.rightPeakDb));

        document.querySelectorAll("[data-aud-meter-l]").forEach(el => {
            const ch = a.channels?.[el.dataset.audMeterL];
            if (ch) setBar(el, dbToMeterPct(ch.leftDb));
        });
        document.querySelectorAll("[data-aud-meter-r]").forEach(el => {
            const ch = a.channels?.[el.dataset.audMeterR];
            if (ch) setBar(el, dbToMeterPct(ch.rightDb));
        });
        document.querySelectorAll("[data-aud-peak-l]").forEach(el => {
            const ch = a.channels?.[el.dataset.audPeakL];
            if (ch) setPeak(el, dbToMeterPct(ch.leftPeakDb));
        });
        document.querySelectorAll("[data-aud-peak-r]").forEach(el => {
            const ch = a.channels?.[el.dataset.audPeakR];
            if (ch) setPeak(el, dbToMeterPct(ch.rightPeakDb));
        });
    }

    return { render, renderLiveMeters };
})();

if (typeof window !== "undefined") {
    window.ViewAudio = ViewAudio;
}
export { ViewAudio };
export default ViewAudio;

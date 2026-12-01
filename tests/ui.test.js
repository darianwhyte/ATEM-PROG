// =========================================================================
// AUTOMATED BROWSER UI & DOM END-TO-END TEST SUITE (tests/ui.test.js)
// Runs inside tests.html against the real production views, live DOM,
// HTML5 Canvas, and native DOMParser. Never mutates user localStorage
// (tests.html snapshots & restores all atem_prog_* keys around runs).
// =========================================================================

const AtemUiTestSuite = (() => {
    function assert(cond, msg = "Assertion failed") {
        if (!cond) throw new Error(msg);
    }
    function assertEqual(actual, expected, msg = "") {
        if (actual !== expected) {
            throw new Error(`${msg ? msg + ": " : ""}Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
    }

    function getStage() {
        let el = document.getElementById("uiTestStage");
        if (!el) {
            el = document.createElement("div");
            el.id = "uiTestStage";
            el.style.cssText = "position:fixed; left:-99999px; top:0; width:1440px; height:900px; overflow:hidden; visibility:hidden;";
            document.body.appendChild(el);
        }
        el.innerHTML = "";
        return el;
    }

    function resetFreshProfile(profileName = "ATEM 2 M/E Constellation HD") {
        ShowTemplates.applyShowTemplate("blank", {
            projectName: "UI Test Show",
            deviceProfile: profileName
        });
        state.macros = new Array(100).fill(null);
        state.media = [];
        state.customBusPages = [];
        AppUI.activeME = 0;
        if (typeof AppUI !== "undefined" && typeof AppUI.setProMode === "function") AppUI.setProMode(true);
        localStorage.removeItem("atem_prog_switcher_layout_v5");
        localStorage.removeItem("atem_prog_switcher_custom_v4");
        localStorage.removeItem("atem_prog_switcher_saved_presets_v1");
        if (typeof ViewSwitcher !== "undefined" && typeof ViewSwitcher.reloadFromStorage === "function") {
            ViewSwitcher.reloadFromStorage();
        }
        if (typeof ViewCompose !== "undefined" && typeof ViewCompose.resetSelection === "function") {
            ViewCompose.resetSelection();
        }
    }

    const suites = [
        {
            name: "11. UI E2E: Switcher Console — Lock, Vertical Bus, Transition Sections, Custom Multi-M/E & Saved Presets",
            tests: [
                {
                    name: "Layout Lock hides drag/resize handles by default; unlocking exposes grid controls & Transition section toggles",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const stage = getStage();
                        ViewSwitcher.render(stage);
                        const uskCard = stage.querySelector(".usk-mini-card");
                        if (uskCard) {
                            uskCard.style.width = "126px";
                            const uskButtons = uskCard.querySelectorAll(".usk-card-btns .btn");
                            if (uskButtons.length === 2) {
                                const delta = Math.abs(uskButtons[0].getBoundingClientRect().width - uskButtons[1].getBoundingClientRect().width);
                                assert(delta <= 1, "USK NEXT and ON AIR buttons have equal narrow-width sizing");
                            }
                        }

                        // Locked by default -> no drag handles or resize edges
                        assertEqual(stage.querySelectorAll("[data-drag-head]").length, 0, "Locked layout has 0 drag heads");
                        assertEqual(stage.querySelectorAll("[data-resize-blk]").length, 0, "Locked layout has 0 resize bars");

                        // Unlock via real button click
                        stage.querySelector("#btnSwLock").click();
                        assert(stage.querySelectorAll("[data-drag-head]").length > 0, "Unlocked layout exposes drag heads");
                        assert(stage.querySelectorAll("[data-resize-blk]").length > 0, "Unlocked layout exposes resize bars");

                        // Toggle Transition 'Style' section OFF and confirm group disappears
                        const styleBtn = stage.querySelector('[data-trans-sec-blk="trans"][data-trans-sec-name="style"]');
                        assert(!!styleBtn, "Style section toggle exists when unlocked");
                        styleBtn.click();
                        const transText = stage.querySelector('[data-block-id="trans"] .sw-block-body').textContent;
                        assert(!transText.includes("Style & Rate"), "Style & Rate section hidden after toggle");
                        assert(transText.includes("CUT") && transText.includes("AUTO"), "Take section remains visible");
                    }
                },
                {
                    name: "Vertical Source Bus places PVW Left & PGM Right; Destination Bus supports virtual PVW staging & CUT",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const stage = getStage();
                        ViewSwitcher.render(stage);
                        stage.querySelector("#btnSwLock").click();

                        // Click PGM input3 button on Source Bus
                        const pgm3 = stage.querySelector('[data-pgm="input3"]');
                        assert(!!pgm3, "PGM Input 3 button rendered");
                        pgm3.click();
                        assertEqual(state.workspaces[0].data.source, "input3", "Clicking PGM button switches M/E 1 Program");

                        // Flip Source Bus to vertical orientation -> PVW column must precede PGM column
                        stage.querySelector('[data-orient-blk="bus"]').click();
                        const tags = Array.from(stage.querySelectorAll('[data-block-id="bus"] .bus-vertical-col .bus-row-tag')).map(e => e.textContent.trim());
                        assertEqual(tags.join(","), "PVW,PGM", "Vertical Source Bus aligns PVW Left / PGM Right");

                        // Open Customize Layout, enable Destination Bus, enable PVW row, stage input4, and CUT!
                        stage.querySelector("#btnSwLayout").click();
                        const destChk = stage.querySelector('[data-vis-blk="destBus"]');
                        destChk.checked = true;
                        destChk.dispatchEvent(new Event("change"));

                        // Destination bus defaults to PGM-only (no PVW buttons yet)
                        assertEqual(stage.querySelectorAll('[data-dest-pvw-target]').length, 0, "Dest Bus defaults to PGM-only");

                        // Toggle PVW row ON on destBus
                        stage.querySelector('[data-bus-row-toggle="destBus"][data-bus-row-kind="pvw"]').click();
                        assert(stage.querySelectorAll('[data-dest-pvw-target]').length > 0, "Dest Bus PVW buttons shown when enabled");

                        // Stage input4 on AUX 1 PVW and click inline CUT
                        stage.querySelector('[data-dest-pvw-target="aux:1"][data-dest-pvw-src="input4"]').click();
                        stage.querySelector('[data-dest-cut="aux:1"]').click();
                        assertEqual(getOutputData(1).source, "input4", "Dest Bus inline CUT takes staged PVW onto AUX 1 PGM");
                    }
                },
                {
                    name: "Custom Multi-M/E tab allows 0 armed shortcuts, Multi-Target Transition gang CUT, and Saved Layout Presets",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        SwitcherEngine.setMEProgram(0, "input1");
                        SwitcherEngine.setMEPreview(0, "input2");
                        SwitcherEngine.setMEProgram(1, "input3");
                        SwitcherEngine.setMEPreview(1, "input4");

                        const stage = getStage();
                        ViewSwitcher.render(stage);

                        // Switch to ★ Custom tab
                        stage.querySelector("[data-sw-custom-tab]").click();
                        assert(stage.querySelector('[data-block-id="me0:monitors"]'), "Custom tab renders M/E 1 Monitors");
                        assert(stage.querySelector('[data-block-id="me1:monitors"]'), "Custom tab renders M/E 2 Monitors");

                        // Toggle off M/E 1 shortcut -> 0 armed targets allowed!
                        stage.querySelector('[data-toggle-shortcut-key="me:0"]').click();
                        assertEqual(ViewSwitcher.getArmedShortcutKeys().length, 0, "Custom tab allows 0 armed shortcuts");
                        assertEqual(ViewSwitcher.triggerShortcutCut(), false, "Space/CUT fires nothing when 0 targets armed");

                        // Enable Multi-Target Transition panel & click CUT ALL (cuts M/E 1 + M/E 2 together)
                        if (!stage.querySelector('[data-vis-blk="multiTrans"]')) {
                            stage.querySelector("#btnSwLayout").click();
                        }
                        const mtChk = stage.querySelector('[data-vis-blk="multiTrans"]');
                        mtChk.checked = true;
                        mtChk.dispatchEvent(new Event("change"));
                        stage.querySelector('[data-mt-act="cut"][data-mt-blk="multiTrans"]').click();
                        assertEqual(state.workspaces[0].data.source, "input2", "Multi-Trans CUT ALL cut M/E 1");
                        assertEqual(state.workspaces[1].data.source, "input4", "Multi-Trans CUT ALL cut M/E 2");

                        // Save & Reload Custom Layout Preset
                        const saved = ViewSwitcher.saveCurrentLayoutAsPreset("Test Desk");
                        assert(!!saved, "Saved custom layout preset");
                        ViewSwitcher.render(stage);
                        assert(!!stage.querySelector(`[data-saved-preset="${saved.id}"]`), "Saved preset chip appears in Preset bar");
                        assert(ViewSwitcher.deleteSavedPreset(saved.id), "Deleted saved preset cleanly");
                    }
                }
            ]
        },
        {
            name: "12. UI E2E: Compose Studio — Toggle Controls, Linked Sliders & DSK Canvas Rendering",
            tests: [
                {
                    name: "Crop, Border & Mask checkboxes show/hide sliders, linked sliders sync, and Compose DOM structure is intact",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const stage = getStage();
                        ViewCompose.render(stage);

                        // Structural guard: .compose-body MUST be a direct child of .compose-view (never swallowed by .subbar)
                        const composeView = stage.querySelector(".compose-view");
                        const composeBody = stage.querySelector(".compose-body");
                        assert(!!composeView && !!composeBody, "Compose view & body rendered");
                        assertEqual(composeBody.parentElement, composeView, ".compose-body is a direct child of .compose-view");
                        assertEqual(stage.querySelector(".subbar .compose-body"), null, ".compose-body is not nested inside .subbar");

                        // Switch to Crop & Style tab on SuperSource 1 Box 1
                        stage.querySelector('[data-itab="style"]').click();
                        assertEqual(stage.querySelectorAll("[data-crop-edge]").length, 0, "Crop sliders hidden when crop disabled");

                        // Enable Crop -> engine emits layerCropToggle -> re-render reveals sliders
                        const cropChk = stage.querySelector("#cmpCropEn");
                        cropChk.checked = true;
                        cropChk.dispatchEvent(new Event("change"));
                        ViewCompose.render(stage);
                        assertEqual(stage.querySelectorAll("[data-crop-edge]").length, 4, "Crop sliders visible when crop enabled");

                        // Linked slider sync: drag real cropLeft slider & verify paired cropRight thumb syncs!
                        const ss1 = state.workspaces.find(w => w.type === "superSource" && w.resourceId === 0);
                        ss1.data.boxes[0].cropLinked = true;
                        const leftRange = stage.querySelector('[data-crop-edge="cropLeft"]');
                        leftRange.value = "4200";
                        leftRange.dispatchEvent(new Event("input"));
                        ViewCompose.syncLiveStageOverlays();
                        const rightRange = stage.querySelector('[data-crop-edge="cropRight"]');
                        assertEqual(rightRange.value, "4200", "Linked cropRight slider thumb synced to 4200");

                        // Enable Border -> border width slider appears
                        const borderChk = stage.querySelector("#cmpBorderEn");
                        borderChk.checked = true;
                        borderChk.dispatchEvent(new Event("change"));
                        ViewCompose.render(stage);
                        assert(!!stage.querySelector("#cmpBorderW"), "Border width slider shown when border enabled");

                        // Focus DSK 1 and render real 2D canvas without error
                        ViewCompose.focusDSK(0);
                        const dsk0 = getDSK(0);
                        dsk0.source = "bars";
                        dsk0.keySource = "";
                        dsk0.enabled = true;
                        ViewCompose.render(stage);
                        const canvas = stage.querySelector("#composeCanvas");
                        assert(!!canvas && canvas.width === 1920, "Compose canvas rendered for DSK 1");
                    }
                }
            ]
        },
        {
            name: "13. UI E2E: Macro Editor & Granular Snapshot Modal",
            tests: [
                {
                    name: "Inline step editor renders directly below selected step, + Pause defaults 12f & action search filters by hardware",
                    fn() {
                        resetFreshProfile("ATEM Mini Pro");
                        const m = MacroEngine.createBlankMacro(0, "Test Inline");
                        MacroEngine.insertPresetStep(0, -1, "mePreview", { meIndex: 0, source: "input1" });
                        MacroEngine.insertPresetStep(0, 0, "meProgram", { meIndex: 0, source: "input2" });

                        const stage = getStage();
                        ViewMacros.render(stage);

                        // Mini Pro catalog in #selMacInsert must NOT contain SuperSource options
                        const selHtml = stage.querySelector("#selMacInsert").innerHTML;
                        assert(!selHtml.includes("SuperSource"), "Mini Pro Macro picker hides SuperSource actions");

                        // Click step #1 (index 0) -> inline editor must appear INSIDE [data-step-wrap="0"], NOT at the bottom!
                        stage.querySelector('[data-step-i="0"]').click();
                        const wrap0 = stage.querySelector('[data-step-wrap="0"]');
                        assert(!!wrap0.querySelector(".macro-step-inline-editor"), "Step #1 inline editor rendered directly below step #1");

                        // Click dedicated + Pause button -> inserts 12f pause right after step #1 (index 1)
                        stage.querySelector("#btnMacAddPause").click();
                        assertEqual(m.ops[1].id, "MacroSleep", "Dedicated + Pause inserted MacroSleep");
                        assertEqual(m.ops[1].frames, "12", "Dedicated + Pause defaulted to 12 frames");

                        // Verify LIVE badge rendered on Macro Pool button
                        const poolText = stage.querySelector('[data-mslot="0"]').textContent;
                        assert(poolText.includes("LIVE"), "LIVE impact badge displayed on macro pool entry");
                    }
                },
                {
                    name: "Granular Snapshot modal toggles Stage-to-Preview vs Cut-to-Program and builds lean macro",
                    fn() {
                        resetFreshProfile("ATEM 4 M/E Constellation 4K");
                        SwitcherEngine.setMEProgram(0, "input5");

                        OverlaysUI.openMacroCreateModal("snapshot");
                        const overlay = document.getElementById("appOverlayRoot");
                        assert(!!overlay.querySelector('[data-snap-mode="preview"]'), "Snapshot modal shows Stage to Preview pill");
                        assert(!!overlay.querySelector('[data-snap-mode="program"]'), "Snapshot modal shows Cut to Program pill");

                        // Default lean scope on Active M/E (1 op) -> switch to Cut to Program -> Save!
                        overlay.querySelector('[data-snap-mode="program"]').click();
                        overlay.querySelector("#btnMcConfirm").click();

                        const saved = state.macros[0];
                        assert(!!saved && saved.ops.length === 1, `Expected lean 1-op snapshot, got ${saved?.ops?.length}`);
                        assertEqual(saved.ops[0].id, "ProgramInput", "Cut-to-Program snapshot emitted ProgramInput");
                        assertEqual(saved.ops[0].source, "Input5", "Captured active M/E 1 Program source");
                        OverlaysUI.close();
                    }
                }
            ]
        },
        {
            name: "14. UI E2E: Hardware Gating — Routing Bus Mapping & Media Pool Clip Limits",
            tests: [
                {
                    name: "Routing hides Bus Mapping tab on ATEM Mini Pro and shows it on Constellation",
                    fn() {
                        const stage = getStage();
                        resetFreshProfile("ATEM Mini Pro");
                        stage.innerHTML = `<select id="profileGroupProbe">${renderProfileOptions(state.deviceProfile, AppUI.esc)}</select>`;
                        assert(stage.querySelectorAll("#profileGroupProbe optgroup").length >= 5, "Profile selector groups ATEM models by family");
                        assertEqual(stage.querySelector("#profileGroupProbe optgroup[label='Mini'] option")?.value, "ATEM Mini", "Mini family lists base model first");
                        ViewRouting.render(stage);
                        assertEqual(stage.querySelector('[data-rtab="busmap"]'), null, "Bus Mapping tab hidden on ATEM Mini Pro");

                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        ViewRouting.render(stage);
                        assert(!!stage.querySelector('[data-rtab="busmap"]'), "Bus Mapping tab visible on 2 M/E Constellation");
                    }
                },
                {
                    name: "Media Pool enforces stills-only file input on ATEM Mini Pro and enables clips on Constellation",
                    fn() {
                        const stage = getStage();
                        resetFreshProfile("ATEM Mini Pro");
                        ViewMedia.render(stage);
                        assertEqual(stage.querySelector("#inpMediaFiles").getAttribute("accept"), "image/*", "Mini Pro restricts upload accept to image/*");

                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        ViewMedia.render(stage);
                        assertEqual(stage.querySelector("#inpMediaFiles").getAttribute("accept"), "image/*,video/*", "Constellation allows image/*,video/*");
                        assert(!!stage.querySelector("#btnMediaPull"), "Media page exposes ATEM pull");
                        assert(!!stage.querySelector("#btnMediaPushSelected"), "Media page exposes selected push");
                        assert(!!stage.querySelector("#btnMediaPushAll"), "Media page exposes full push");
                    }
                }
            ]
        },
        {
            name: "15. UI E2E: Touch Remote Bridge Sync & remote.html Parity",
            tests: [
                {
                    name: "AtemBridge buildStudioSummary & handleIncomingRemoteAction sync M/E transition, USK, SS presets, gang CUT & Macro badges",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        // Add a Preview-only macro and a Live macro
                        MacroEngine.ensureMacroPool();
                        state.macros[0] = { index: 0, name: "Stage Cam 2", ops: [{ id: "PreviewInput", mixEffectBlockIndex: "0", source: "Camera2" }] };
                        state.macros[1] = { index: 1, name: "Take Live", ops: [{ id: "TransitionCut", mixEffectBlockIndex: "0" }] };
                        state.customBusPages = [{ id: "cams", name: "Cams", sources: ["input1", "input2", "input3"] }];

                        const summary = AtemBridge.buildStudioSummary();
                        assertEqual(summary.mixEffects.length, 2, "Summary includes 2 M/Es");
                        assert(summary.superSources.length >= 1, "Summary includes SuperSource on 2 M/E Constellation");
                        assert(summary.ssPresets.length >= 4, "Summary includes built-in SuperSource presets");
                        assertEqual(summary.macros.length, 2, "Summary includes both macros");
                        assertEqual(summary.macros[0].impact.kind, "preview", "Preview-only macro tagged PVW");
                        assertEqual(summary.macros[1].impact.kind, "live", "Cut macro tagged LIVE");

                        // Exercise remote actions through handleIncomingRemoteAction
                        AtemBridge.handleIncomingRemoteAction({ type: "setTransitionStyle", me: 0, style: "Wipe" });
                        AtemBridge.handleIncomingRemoteAction({ type: "setTransitionRate", me: 0, rate: 40 });
                        AtemBridge.handleIncomingRemoteAction({ type: "togglePrevTrans", me: 0 });
                        AtemBridge.handleIncomingRemoteAction({ type: "toggleNextTrans", me: 0, target: 0 });
                        AtemBridge.handleIncomingRemoteAction({ type: "toggleUSK", me: 0, usk: 0 });
                        AtemBridge.handleIncomingRemoteAction({ type: "setUSKSource", me: 0, usk: 0, source: "input4" });
                        AtemBridge.handleIncomingRemoteAction({ type: "setDSKSource", dsk: 0, source: "mediaPlayer1" });

                        const me1 = state.workspaces.find(w => w.type === "me" && w.resourceId === 0);
                        assertEqual(me1.data.transitionStyle, "Wipe", "Remote changed M/E 1 transition style");
                        assertEqual(me1.data.transitionRate, 40, "Remote changed M/E 1 transition rate");
                        assertEqual(me1.data.previewTransition, true, "Remote toggled PREV TRANS");
                        assertEqual(me1.data.nextTransition.usk[0], true, "Remote toggled Next Trans Key 1");
                        assertEqual(me1.data.usk[0].enabled, true, "Remote toggled USK 1 On Air");
                        assertEqual(me1.data.usk[0].source, "input4", "Remote routed USK 1 Fill");
                        assertEqual(getDSK(0).source, "mediaPlayer1", "Remote routed DSK 1 Fill");

                        // SuperSource preset + box routing
                        const presetId = summary.ssPresets[0].id;
                        AtemBridge.handleIncomingRemoteAction({ type: "applySSPreset", ss: 0, presetId });
                        AtemBridge.handleIncomingRemoteAction({ type: "setSSBoxSource", ss: 0, box: 0, source: "input5" });
                        const ss1 = state.workspaces.find(w => w.type === "superSource" && w.resourceId === 0);
                        assertEqual(ss1.data.boxes[0].source, "input5", "Remote routed SS1 Box 1");

                        // Multi-Target Gang CUT across M/E 1 + M/E 2 + Aux 1
                        SwitcherEngine.setMEProgram(0, "input1");
                        SwitcherEngine.setMEPreview(0, "input2");
                        SwitcherEngine.setMEProgram(1, "input3");
                        SwitcherEngine.setMEPreview(1, "input4");
                        SwitcherEngine.setAuxSource(1, "input1");
                        AtemBridge.handleIncomingRemoteAction({
                            type: "gangAction",
                            mode: "cut",
                            targets: ["me:0", "me:1", "aux:1"],
                            auxPreviewMap: { "aux:1": "input6" }
                        });
                        const me2 = state.workspaces.find(w => w.type === "me" && w.resourceId === 1);
                        assertEqual(me1.data.source, "input2", "Gang CUT switched M/E 1 PGM");
                        assertEqual(me2.data.source, "input4", "Gang CUT switched M/E 2 PGM");
                        assertEqual(getOutputData(1).source, "input6", "Gang CUT routed Aux 1 to staged virtual PVW");
                    }
                },
                {
                    name: "remote.html renders Switch, Custom Multi-M/E Gang, Dest Bus + Virtual PVW, SuperSource Presets, DSK, Macros & Tally cleanly",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        MacroEngine.ensureMacroPool();
                        state.macros[0] = { index: 0, name: "Stage Cam 2", ops: [{ id: "PreviewInput", mixEffectBlockIndex: "0", source: "Camera2" }] };
                        state.macros[1] = { index: 1, name: "Live Cut", ops: [{ id: "TransitionCut", mixEffectBlockIndex: "0" }] };
                        state.customBusPages = [{ id: "cams", name: "Cameras", sources: ["input1", "input2", "input3"] }];
                        const summary = AtemBridge.buildStudioSummary();

                        const iframe = document.createElement("iframe");
                        iframe.src = "remote.html";
                        iframe.style.cssText = "position:fixed;left:-2000px;top:0;width:1024px;height:768px;border:0;";
                        document.body.appendChild(iframe);

                        try {
                            await new Promise((resolve, reject) => {
                                const t = setTimeout(() => reject(new Error("remote.html iframe load timeout")), 5000);
                                iframe.onload = () => { clearTimeout(t); resolve(); };
                                iframe.onerror = () => { clearTimeout(t); reject(new Error("remote.html iframe failed")); };
                            });

                            const rw = iframe.contentWindow;
                            const rd = iframe.contentDocument;
                            assert(!!rw.__ATEM_REMOTE__, "remote.html exposes __ATEM_REMOTE__ hook");

                            const emitted = [];
                            rw.__ATEM_REMOTE_ON_ACTION__ = (a) => emitted.push(a);
                            rw.__ATEM_REMOTE__.applyStudioState(summary);

                            // 1. Switch tab: Vertical bus PVW-left/PGM-right, transition style & section toggles
                            rw.__ATEM_REMOTE__.setTab("switch");
                            assert(!!rd.querySelector('[data-tstyle="Wipe"]'), "Switch tab shows transition style buttons");
                            rd.querySelector('[data-tstyle="Wipe"]').click();
                            assertEqual(emitted[emitted.length - 1]?.type, "me.setTransitionStyle", "Clicking Wipe emits me.setTransitionStyle");
                            const vertBtn = rd.querySelector("#btnVertBus");
                            if (!rd.querySelector(".bus-split")) vertBtn.click();
                            const cols = rd.querySelectorAll(".bus-split .bus-col");
                            assertEqual(cols.length, 2, "Side-by-side bus creates 2 columns");
                            assert(cols[0].textContent.includes("Preview"), "Left column is PVW");
                            assert(cols[1].textContent.includes("Program"), "Right column is PGM");

                            // 2. Custom Multi-M/E & Gang tab
                            rw.__ATEM_REMOTE__.setTab("custom");
                            assertEqual(rd.querySelectorAll(".me-desk-card").length, 2, "Custom tab renders both M/E desk cards");
                            assert(!!rd.querySelector("#gangCut"), "Custom tab renders Multi-Target Gang CUT button");

                            // 3. Dest / Aux tab: default PGM-only, toggle PVW staging + CUT
                            rw.__ATEM_REMOTE__.setTab("dest");
                            assert(!!rd.querySelector("#selDestTarget"), "Dest tab renders destination selector");
                            if (!rd.querySelector("#btnDestCut")) {
                                rd.querySelector('[data-drow="pvw"]').click();
                            }
                            const pvwBtn = rd.querySelector('[data-dest-pvw="input3"]');
                            assert(!!pvwBtn, "Dest PVW button available once PVW enabled");
                            pvwBtn.click();
                            rd.querySelector("#btnDestCut").click();
                            const lastDestAction = emitted[emitted.length - 1];
                            assertEqual(lastDestAction?.type, "aux.setSource", "Dest virtual PVW CUT emits aux.setSource");
                            assertEqual(lastDestAction?.source, "input3", "Dest virtual PVW CUT sends staged input3");

                            // 4. SuperSource tab: SVG wireframe presets + boxes
                            rw.__ATEM_REMOTE__.setTab("ss");
                            const presetBtns = rd.querySelectorAll("[data-ss-preset]");
                            assert(presetBtns.length >= 4, "SuperSource tab renders visual SVG layout preset buttons");
                            assert(!!presetBtns[0].querySelector("svg"), "SuperSource preset button contains SVG wireframe");
                            presetBtns[0].click();
                            assertEqual(emitted[emitted.length - 1]?.type, "ss.applyPreset", "Clicking SS preset emits ss.applyPreset");

                            // 5. DSK, Macros (with LIVE/PVW badges), and Tally tabs
                            rw.__ATEM_REMOTE__.setTab("dsk");
                            assert(rd.querySelectorAll("[data-dsk-air]").length >= 1, "DSK tab renders ON AIR controls");

                            rw.__ATEM_REMOTE__.setTab("macros");
                            const pills = Array.from(rd.querySelectorAll(".macro-impact-pill")).map(el => el.textContent);
                            assert(pills.some(t => t.includes("PVW")), "Macros tab shows PVW impact badge");
                            assert(pills.some(t => t.includes("LIVE")), "Macros tab shows LIVE impact badge");

                            rw.__ATEM_REMOTE__.setTab("tally");
                            assert(!!rd.querySelector(".tally-lamp"), "Tally tab renders tally lamp");
                        } finally {
                            iframe.remove();
                        }
                    }
                },
                {
                    name: "2-way Hardware Bridge syncs SuperSource box moves/crop, Transition style/rate/next/prev, DSK fill/key/rate, and Hardware Macros",
                    fn() {
                        assert(!!profiles["ATEM 4 M/E Constellation HD"], "ATEM 4 M/E Constellation HD profile exists");
                        resetFreshProfile("ATEM 4 M/E Constellation HD");

                        // Verify exact notification metadata on SwitcherEngine mutations used for 2-way Live Sync
                        const events = [];
                        const unsub = SwitcherEngine.subscribe(ev => events.push(ev));
                        try {
                            const ss1 = state.workspaces.find(w => w.type === "superSource" && w.resourceId === 0);
                            const me1 = state.workspaces.find(w => w.type === "me" && w.resourceId === 0);
                            SwitcherEngine.setLayerPosition(ss1, 1, -6.5, 3.25, "box");
                            SwitcherEngine.setLayerSize(ss1, 1, 0.42, "box");
                            SwitcherEngine.setLayerCropEnabled(ss1, 1, true, "box");
                            SwitcherEngine.setLayerCropEdge(ss1, 1, "left", 1500, "box");
                            SwitcherEngine.setTransitionStyle(me1, "DVE");
                            SwitcherEngine.setTransitionRate(me1, 35);
                            SwitcherEngine.toggleNextTransitionKey(me1, 1);
                            SwitcherEngine.setPreviewTransition(me1, true);
                            SwitcherEngine.setDSKFill(0, "input7");
                            SwitcherEngine.setDSKKey(0, "input8");
                            SwitcherEngine.setDSKRate(0, 18);
                            ShowTemplates.applySSPreset(ss1, ShowTemplates.BUILT_IN_SS_PRESETS[0]);

                            assert(events.some(e => e.reason === "layerPos" && e.ss === 0 && e.box === 1), "layerPos includes ss/box metadata");
                            assert(events.some(e => e.reason === "layerSize" && e.ss === 0 && e.box === 1), "layerSize includes ss/box metadata");
                            assert(events.some(e => e.reason === "layerCrop" && e.ss === 0 && e.box === 1), "layerCrop includes ss/box metadata");
                            assert(events.some(e => e.reason === "transitionStyle" && e.me === 0), "transitionStyle includes me metadata");
                            assert(events.some(e => e.reason === "nextTransition" && e.me === 0), "nextTransition includes me metadata");
                            assert(events.some(e => e.reason === "previewTransition" && e.me === 0), "previewTransition includes me metadata");
                            assert(events.some(e => e.reason === "dskFill" && e.dsk === 0), "dskFill includes dsk metadata");
                            assert(events.some(e => e.reason === "dskKey" && e.dsk === 0), "dskKey includes dsk metadata");
                            assert(events.some(e => e.reason === "superSourcePreset" && e.ss === 0), "superSourcePreset includes ss metadata");
                        } finally {
                            unsub();
                        }

                        // Wait-free inbound Live Sync check (fullPull: false) using a different box index (box 2) so outbound guard does not block
                        AtemBridge.applyHardwareSnapshot({
                            product: "ATEM 4 M/E Constellation HD",
                            mixEffects: [{
                                index: 0,
                                programInput: 3,
                                previewInput: 4,
                                transitionStyle: 2, // Wipe
                                transitionRate: 44,
                                nextSelection: [1, 4], // BKGD + K2
                                previewTransition: false,
                                ftbFullyBlack: false,
                                usks: []
                            }],
                            downstreamKeyers: [{
                                index: 0,
                                onAir: true,
                                tie: true,
                                rate: 22,
                                fillSource: 5,
                                keySource: 6
                            }],
                            superSources: [{
                                index: 0,
                                artFillSource: 3010,
                                artCutSource: 3011,
                                artOption: 1,
                                boxes: [{
                                    index: 2,
                                    enabled: true,
                                    source: 9,
                                    x: -4.25,
                                    y: 2.5,
                                    size: 0.38,
                                    cropped: true,
                                    cropTop: 100,
                                    cropBottom: 200,
                                    cropLeft: 300,
                                    cropRight: 400
                                }]
                            }]
                        }, { fullPull: false });

                        const me1 = state.workspaces.find(w => w.type === "me" && w.resourceId === 0);
                        const ss1 = state.workspaces.find(w => w.type === "superSource" && w.resourceId === 0);
                        const dsk0 = getDSK(0);
                        assertEqual(me1.data.transitionStyle, "Wipe", "Live hardware snapshot syncs M/E transitionStyle");
                        assertEqual(me1.data.transitionRate, 44, "Live hardware snapshot syncs M/E transitionRate");
                        assertEqual(me1.data.nextTransition.bkgd, true, "Live hardware snapshot syncs BKGD nextTransition");
                        assertEqual(me1.data.nextTransition.usk[1], true, "Live hardware snapshot syncs K2 nextTransition");
                        assertEqual(dsk0.source, "input5", "Live hardware snapshot syncs DSK fillSource");
                        assertEqual(dsk0.keySource, "input6", "Live hardware snapshot syncs DSK keySource");
                        assertEqual(dsk0.rate, 22, "Live hardware snapshot syncs DSK rate");
                        assertEqual(ss1.data.artPlace, "Foreground", "Live hardware snapshot syncs SS Art Place");
                        assertEqual(ss1.data.boxes[2].x, -4.25, "Live hardware snapshot syncs SS Box 3 X");
                        assertEqual(ss1.data.boxes[2].y, 2.5, "Live hardware snapshot syncs SS Box 3 Y");
                        assertEqual(ss1.data.boxes[2].size, 0.38, "Live hardware snapshot syncs SS Box 3 Size");
                        assertEqual(ss1.data.boxes[2].cropEnabled, true, "Live hardware snapshot syncs SS Box 3 Crop flag");
                        assertEqual(ss1.data.boxes[2].cropLeft, 300, "Live hardware snapshot syncs SS Box 3 CropLeft");

                        // Hardware macro download handler imports both XML and binary-decoded macros cleanly
                        const pulledCount = AtemBridge.handleIncomingHardwareMacros([
                            {
                                index: 0,
                                name: "Constellation Cut",
                                description: "Hardware binary macro",
                                format: "binary",
                                ops: [
                                    { id: "ProgramInput", mixEffectBlockIndex: "0", source: "Camera3" },
                                    { id: "MacroSleep", frames: "12" }
                                ]
                            },
                            {
                                index: 4,
                                name: "XML Key",
                                description: "Hardware XML macro",
                                format: "xml",
                                xml: `<Macro index="4" name="XML Key"><Op id="KeyOnAir" mixEffectBlockIndex="0" keyIndex="0" onAir="True"/></Macro>`
                            }
                        ]);
                        assertEqual(pulledCount, 2, "Imported 2 hardware macros");
                        assertEqual(state.macros[0].name, "Constellation Cut", "Binary hardware macro saved to slot 0");
                        assertEqual(state.macros[0].ops.length, 2, "Binary hardware macro preserved 2 ops");
                        assertEqual(state.macros[4].ops[0].id, "UpstreamKeyerEnabled", "XML hardware macro translated KeyOnAir op");
                    }
                },
                {
                    name: "SuperSource stacks Box 1 above Box 4, Compose Offline Stage isolates live state until Cut, and Merge Animator animates cleanly",
                    async fn() {
                        const stage = getStage();
                        resetFreshProfile("ATEM 2 M/E Constellation HD");

                        // 1. Canvas & DOM stack order: Box 1 (red color1) must sit on top of Box 4 (green color2)
                        const ss1 = state.workspaces.find(w => w.type === "superSource" && w.resourceId === 0);
                        SwitcherEngine.setGeneratorColor("color1", "#ff0000");
                        SwitcherEngine.setGeneratorColor("color2", "#00ff00");
                        ss1.data.boxes[0] = { ...ss1.data.boxes[0], enabled: true, source: "color1", x: 0, y: 0, size: 0.6 };
                        ss1.data.boxes[3] = { ...ss1.data.boxes[3], enabled: true, source: "color2", x: 0, y: 0, size: 0.6 };

                        const canvas = document.createElement("canvas");
                        canvas.width = 320;
                        canvas.height = 180;
                        const ctx = canvas.getContext("2d");
                        CanvasRenderer.renderSuperSource(ctx, ss1);
                        const px = ctx.getImageData(160, 90, 1, 1).data;
                        assert(px[0] > 200 && px[1] < 40, `Center pixel should be Box 1 red (${px[0]},${px[1]},${px[2]})`);

                        // 2. Compose DOM stack z-index & Offline Stage isolation
                        ViewCompose.resetSelection();
                        ViewCompose.render(stage);
                        const b1El = stage.querySelector('[data-drag-kind="box"][data-drag-idx="0"]');
                        const b4El = stage.querySelector('[data-drag-kind="box"][data-drag-idx="3"]');
                        assert(Number(b1El.style.zIndex) > Number(b4El.style.zIndex), "Box 1 overlay has higher z-index than Box 4");

                        stage.querySelector("#btnCmpModeStage").click();
                        assertEqual(ViewCompose.getEditMode(), "stage", "Compose switched to Offline Stage mode");
                        assert(!!stage.querySelector("#cmpStageActionBar"), "Offline Stage action bar visible");

                        // Switch to Transform tab and drag/adjust Box 1 X slider inside Stage mode
                        stage.querySelector('[data-itab="transform"]').click();
                        const posXInp = stage.querySelector("#cmpPosX");
                        posXInp.value = "-9.5";
                        posXInp.dispatchEvent(new Event("input", { bubbles: true }));
                        assertEqual(ss1.data.boxes[0].x, 0, "Live state Box 1 X untouched while in Offline Stage mode");

                        // Cut Stage to Live -> updates live state
                        stage.querySelector("#btnCmpCommitCut").click();
                        assertEqual(ss1.data.boxes[0].x, -9.5, "Cut to Live committed staged Box 1 X to live state");

                        // 3. SuperSource Merge Animator (shrink & fade modes)
                        const okShrink = await SwitcherEngine.animateSuperSourceTo(ss1, [
                            { enabled: true, x: -8, y: 0, size: 0.45 },
                            { enabled: true, x: 8, y: 0, size: 0.45 },
                            { enabled: false },
                            { enabled: false }
                        ], { durationMs: 45, easing: "easeOut", offBoxMode: "shrink" });
                        assertEqual(okShrink, true, "animateSuperSourceTo shrink resolved true");
                        assertEqual(ss1.data.boxes[0].x, -8, "Animated Box 1 to target X");
                        assertEqual(ss1.data.boxes[1].enabled, true, "Animated Box 2 ON");
                        assertEqual(ss1.data.boxes[3].enabled, false, "Animated Box 4 OFF");

                        const okFade = await SwitcherEngine.animateSuperSourceTo(ss1, [
                            { enabled: true, x: 0, y: 0, size: 0.9 },
                            { enabled: false },
                            { enabled: false },
                            { enabled: false }
                        ], { durationMs: 45, easing: "linear", offBoxMode: "fade" });
                        assertEqual(okFade, true, "animateSuperSourceTo fade resolved true");
                        assertEqual(ss1.data.boxes[0].size, 0.9, "Animated Box 1 to target size");
                        assertEqual(ss1.data.boxes[1]._animAlpha, undefined, "Fade animation cleaned up _animAlpha");

                        ViewCompose.resetSelection();
                    }
                }
            ]
        },
        {
            name: "16. UI E2E: ATEM Bridge Full XML/IP Snapshot Sync & Bus Mapping",
            tests: [
                {
                    name: "applyHardwareSnapshot syncs VideoMode, Bus Mapping, Color Generators, Aux Labels, USK/DSK Keying & MultiViewer",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");

                        AtemBridge.applyHardwareSnapshot({
                            product: "ATEM 4 M/E Constellation HD",
                            videoMode: 18, // 2160p50 -> 3840x2160 @ 50fps
                            colorGenerators: [
                                { index: 0, hue: 0, saturation: 1000, luma: 500 },   // #ff0000
                                { index: 1, hue: 2400, saturation: 1000, luma: 500 } // #0000ff
                            ],
                            inputs: {
                                "1": { longName: "Wide Cam", shortName: "WIDE" },
                                "8001": { longName: "Stage PGM", shortName: "STG" }
                            },
                            busFollowRules: [
                                {
                                    id: "hw_aux:1:0",
                                    leadMeIndex: 0,
                                    targetType: "aux",
                                    targetIndex: 1,
                                    enabled: true,
                                    substitutions: { "6000": "10010", "6001": "10010" },
                                    _hardwareSynced: true
                                }
                            ],
                            mediaPlayers: [
                                { index: 0, sourceType: 1, stillIndex: 4, clipIndex: 0 }
                            ],
                            mixEffects: [
                                {
                                    index: 0,
                                    programInput: 1,
                                    previewInput: 2,
                                    transitionStyle: 2,
                                    transitionRate: 30,
                                    ftbRate: 45,
                                    transitionParams: {
                                        dipSource: 2002,
                                        wipePattern: 7,
                                        wipeReverse: true,
                                        dveEffect: 27,
                                        dveReverse: true
                                    },
                                    usks: [
                                        {
                                            index: 0,
                                            onAir: true,
                                            fillSource: 3,
                                            cutSource: 4,
                                            keyType: 0,
                                            flyEnabled: true,
                                            luma: { preMultiplied: true, clip: 620, gain: 740, invert: true },
                                            mask: { maskEnabled: true, maskTop: 4500, maskBottom: -4500, maskLeft: -8000, maskRight: 8000 }
                                        }
                                    ]
                                }
                            ],
                            downstreamKeyers: [
                                {
                                    index: 0,
                                    onAir: true,
                                    tie: true,
                                    rate: 35,
                                    fillSource: 3010,
                                    keySource: 3011,
                                    preMultiply: true,
                                    clip: 650,
                                    gain: 800,
                                    invert: true,
                                    mask: { enabled: true, top: 4500, bottom: -4500, left: -8000, right: 8000 }
                                }
                            ],
                            multiViewers: [
                                {
                                    index: 0,
                                    layout: 3, // ProgramBottom
                                    swapPvwPgm: true,
                                    windows: [
                                        { index: 0, source: 10011, safeTitle: true, audioMeter: true },
                                        { index: 1, source: 10010, safeTitle: false, audioMeter: true }
                                    ]
                                }
                            ]
                        }, { fullPull: true });

                        assertEqual(state.canvas.width, 3840, "VideoMode 18 sets 4K canvas width");
                        assertEqual(state.canvas.frameRate, 50, "VideoMode 18 sets 50fps");
                        assertEqual(state.generators.color1, "#ff0000", "Color 1 synced from HSL");
                        assertEqual(state.generators.color2, "#0000ff", "Color 2 synced from HSL");
                        assertEqual(getOutputData(1).label, "Stage PGM", "Aux 8001 longName synced");
                        assertEqual(state.mediaPlayers[0].mediaId, 4, "Media Player 1 still index synced");

                        // Bus Mapping checks
                        const hwAuxRule = state.busFollowRules.find(r => r.id === "hw_aux:1:0");
                        assert(!!hwAuxRule && hwAuxRule.enabled === true, "Bus Mapping AUX 1 synced");
                        assertEqual(hwAuxRule.substitutions.superSource1, "me1", "SS1 -> ME1 PGM substitution mapped");
                        assertEqual(hwAuxRule.substitutions.superSource2, "me1", "SS2 -> ME1 PGM substitution mapped");
                        assertEqual(SwitcherEngine.resolveFollowerSource(hwAuxRule, "superSource1"), "me1", "Follower resolves substituted source");

                        // M/E, Transition Params & USK Keying/Mask
                        const me1 = state.workspaces[0].data;
                        assertEqual(me1.ftb.rate, 45, "FTB rate synced");
                        assertEqual(me1.transitionParams.dipSource, "color2", "Dip source synced");
                        assertEqual(me1.transitionParams.wipePattern, "CircleIris", "Wipe pattern synced");
                        assertEqual(me1.transitionParams.wipeReverse, true, "Wipe reverse synced");
                        assertEqual(me1.transitionParams.dveEffect, "PushLeft", "DVE effect synced");
                        assertEqual(me1.transitionParams.dveReverse, true, "DVE reverse synced");

                        const usk0 = me1.usk[0];
                        assertEqual(usk0.keyType, "linear", "USK keyType linear inferred from preMultiplied + cutSource");
                        assertEqual(usk0.flyingKey, true, "USK flyingKey synced");
                        assertEqual(usk0.keySettings.linear.clip, 62, "USK clip synced");
                        assertEqual(usk0.keySettings.linear.gain, 74, "USK gain synced");
                        assertEqual(usk0.keySettings.luma.invert, true, "USK invert synced");
                        assertEqual(usk0.maskEnabled, true, "USK maskEnabled synced");
                        assert(usk0.maskTop > 4000 && usk0.maskLeft > 4000, "USK mask coordinates converted cleanly");

                        // DSK Keying & Mask
                        const dsk0 = getDSK(0);
                        assertEqual(dsk0.keySettings.linear.premultiplied, true, "DSK premultiplied synced");
                        assertEqual(dsk0.keySettings.linear.clip, 65, "DSK clip synced");
                        assertEqual(dsk0.keySettings.linear.gain, 80, "DSK gain synced");
                        assertEqual(dsk0.keySettings.linear.invert, true, "DSK invert synced");
                        assertEqual(dsk0.maskEnabled, true, "DSK maskEnabled synced");
                        assert(dsk0.maskTop > 4000 && dsk0.maskLeft > 4000, "DSK mask coordinates converted cleanly");

                        // MultiViewer
                        const mv0 = getMultiView(0);
                        assertEqual(mv0.layout, "ProgramBottom", "MV layout synced");
                        assertEqual(mv0.swapPvwPgm, true, "MV swap PVW/PGM synced");
                        assertEqual(mv0.safeArea, true, "MV safe area synced");
                        assertEqual(mv0.vuMeters, true, "MV VU meters synced");
                        assertEqual(mv0.windows[0], "me1Preview", "MV Window 1 preserved me1Preview");

                        // Selective Push checkboxes present in Connections -> ATEM Bridge tab
                        await OverlaysUI.openConnectionsDrawer("bridge");
                        assert(!!document.getElementById("chkPushColors"), "Selective Push Colors checkbox present");
                        assert(!!document.getElementById("chkPushDSK"), "Selective Push DSK checkbox present");
                        OverlaysUI.close();
                    }
                },
                {
                    name: "Streaming & Recording capabilities, OverlaysUI drawer, Switcher streamRec panel & Undo/Redo config persistence",
                    fn() {
                        // 1. Capability gating checks across Mini Pro, Mini Pro ISO, and Constellation
                        resetFreshProfile("ATEM Mini Pro");
                        assertEqual(supportsStreamingRecording(), true, "ATEM Mini Pro supports built-in Stream & Record");
                        assertEqual(supportsISORecording(), false, "ATEM Mini Pro does not support ISO recording");

                        resetFreshProfile("ATEM Mini Pro ISO");
                        assertEqual(supportsStreamingRecording(), true, "ATEM Mini Pro ISO supports built-in Stream & Record");
                        assertEqual(supportsISORecording(), true, "ATEM Mini Pro ISO supports ISO recording");

                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        assertEqual(supportsStreamingRecording(), false, "Constellation flags offline built-in badge false");

                        // 2. Open Stream & Record Drawer and mutate settings + toggles
                        resetFreshProfile("ATEM Mini Extreme ISO");
                        OverlaysUI.openStreamRecDrawer();
                        const platSel = document.getElementById("selOvrStreamPlatform");
                        const qualSel = document.getElementById("selOvrStreamQuality");
                        const fnInp = document.getElementById("inpOvrRecFilename");
                        const isoChk = document.getElementById("chkOvrRecISO");
                        assert(!!platSel && !!qualSel && !!fnInp && !!isoChk, "Stream & Record drawer controls rendered");

                        platSel.value = "Twitch";
                        platSel.dispatchEvent(new Event("change"));
                        assertEqual(state.streaming.url, "rtmp://live.twitch.tv/app", "Selecting Twitch sets RTMP preset URL");

                        qualSel.value = "HyperDeck High";
                        qualSel.dispatchEvent(new Event("change"));
                        assertEqual(state.streaming.bitrates[0], 45000000, "Selecting HyperDeck High sets 45Mbps low bitrate");

                        fnInp.value = "Event_Main";
                        fnInp.dispatchEvent(new Event("change"));
                        assertEqual(state.recording.filename, "Event_Main", "Filename updated");

                        isoChk.checked = true;
                        isoChk.dispatchEvent(new Event("change"));
                        assertEqual(state.recording.recordAllInputs, true, "ISO recording enabled");

                        HistoryManager.checkpoint();
                        document.getElementById("btnOvrStreamToggle").click();
                        document.getElementById("btnOvrRecToggle").click();
                        assertEqual(state.streaming.status, "streaming", "Drawer toggle started streaming");
                        assertEqual(state.recording.status, "recording", "Drawer toggle started recording");

                        // Stop cleanly and verify Switcher modular Stream & Record panel
                        document.getElementById("btnOvrStreamToggle").click();
                        document.getElementById("btnOvrRecToggle").click();
                        OverlaysUI.close();

                        const stage = getStage();
                        ViewSwitcher.render(stage);
                        stage.querySelector("#btnSwLayout").click();
                        const srVis = stage.querySelector('[data-vis-blk="streamRec"]');
                        assert(!!srVis, "Stream & Record checkbox present in Customize Layout");
                        srVis.checked = true;
                        srVis.dispatchEvent(new Event("change"));

                        const swStBtn = stage.querySelector("#btnSwStreamToggle");
                        const swRecBtn = stage.querySelector("#btnSwRecToggle");
                        assert(!!swStBtn && !!swRecBtn, "Switcher Stream & Record panel buttons rendered");
                        swStBtn.click();
                        swRecBtn.click();
                        assertEqual(state.streaming.status, "streaming", "Switcher panel started stream");
                        assertEqual(state.recording.status, "recording", "Switcher panel started recording");
                        SwitcherEngine.stopStreaming();
                        SwitcherEngine.stopRecording();

                        // 3. History Undo/Redo preserves streaming/recording settings without restoring live active state
                        SwitcherEngine.setStreamingService({ serviceName: "YouTube" });
                        SwitcherEngine.setRecordingSettings({ filename: "Tape_Two" });
                        HistoryManager.checkpoint();
                        assert(HistoryManager.undo(), "Undo restored prior streaming/recording config");
                        assertEqual(state.streaming.serviceName, "Twitch", "Undo restored Twitch platform");
                        assertEqual(state.recording.filename, "Event_Main", "Undo restored filename");
                        assertEqual(state.streaming.status, "idle", "Undo kept streaming idle");
                        assertEqual(state.recording.status, "idle", "Undo kept recording idle");
                    }
                },
                {
                    name: "Standalone Capture drawer merges Ethernet Stills + USB Slicer; Switcher supports per-submodule H/V & compact S scale",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");

                        // 1. Standalone Capture drawer & Bidirectional Expandable Selective Push/Pull Bridge drawer
                        await OverlaysUI.openConnectionsDrawer("bridge");
                        assert(!!document.getElementById("chkPushColors"), "ATEM Bridge drawer shows push checkboxes");
                        assert(!!document.getElementById("btnDrvPull") && !!document.getElementById("btnDrvPushFull"), "Full Pull and Full Push buttons rendered");
                        assert(!!document.getElementById("btnDrvPullSelected") && !!document.getElementById("btnDrvPush"), "Selective Pull and Selective Push buttons rendered");
                        assert(!!document.getElementById("chkPushStills") && !!document.getElementById("chkPushClips"), "Media Pool Stills and Clips selective checkboxes rendered");
                        assert(!document.getElementById("btnDrvCapThumb"), "Ethernet still grab moved out of Bridge drawer");
                        assert(!!document.getElementById("btnDrvGoCapture"), "Bridge drawer links cleanly to Capture drawer");

                        document.querySelector('[data-sync-expand="me"]').click();
                        assert(!!document.querySelector('[data-sync-me="0"]') && !!document.querySelector('[data-sync-me="1"]'), "Expanding M/Es reveals per-M/E checkboxes");

                        await OverlaysUI.openCaptureDrawer();
                        assert(!!document.getElementById("btnDrvCapThumb"), "Capture drawer includes PGM->Input capture");
                        assert(!!document.getElementById("btnDrvCapPgmPool"), "Capture drawer includes PGM->Media Pool capture");
                        assert(!!document.getElementById("btnDrvPullAllStills"), "Capture drawer includes Download All Stills");
                        assert(!!document.getElementById("btnDrvScanAllInputs"), "Capture drawer includes Scan All Inputs via PGM");
                        assert(!!document.getElementById("selDrvVideoDev") && !!document.getElementById("btnDrvStartCap"), "Capture drawer includes USB capture controls");
                        OverlaysUI.close();

                        // 2. Per-submodule H/V arrangement works even while layout is locked
                        const stage = getStage();
                        ViewSwitcher.render(stage);
                        const takeBtn = stage.querySelector('[data-sub-orient-blk="trans"][data-sub-orient-name="take"]');
                        assert(!!takeBtn, "Inline submodule H/V toggle exists on Take submodule while locked");
                        assert(stage.querySelector('[data-block-id="trans"] .trans-action-btns.is-row'), "Take defaults to row arrangement");
                        takeBtn.click();
                        assert(stage.querySelector('[data-block-id="trans"] .trans-action-btns.is-col'), "Clicking submodule toggle switches Take to vertical column");
                        stage.querySelector('[data-sub-orient-blk="trans"][data-sub-orient-name="take"]').click();
                        assert(stage.querySelector('[data-block-id="trans"] .trans-action-btns.is-row'), "Clicking again restores Take to horizontal row");

                        const dskSubBtn = stage.querySelector('[data-sub-orient-blk="dsk"][data-sub-orient-name="dsk_0"]');
                        assert(!!dskSubBtn, "DSK card exposes inline H/V submodule toggle");
                        dskSubBtn.click();
                        assert(stage.querySelector('[data-block-id="dsk"] .dsk-card-btns.is-col'), "DSK card buttons switch to vertical column");

                        // 3. Small (S) panel button scale uses compact abbreviations cleanly
                        stage.querySelector("#btnSwLock").click();
                        stage.querySelector('[data-bscale-blk="trans"][data-bscale-val="sm"]').click();
                        stage.querySelector('[data-bscale-blk="dsk"][data-bscale-val="sm"]').click();
                        const bkgdText = stage.querySelector('[data-block-id="trans"] [data-nt="bkgd"]').textContent.trim();
                        const prevText = stage.querySelector('[data-block-id="trans"] [data-sw-prev-trans]').textContent.trim();
                        const autoText = stage.querySelector('[data-block-id="trans"] [data-sw-auto]').textContent.trim();
                        const dskAirText = stage.querySelector('[data-block-id="dsk"] [data-dsk-air="0"]').textContent.trim();
                        assertEqual(bkgdText, "BG", "S scale compacts BKGD -> BG");
                        assertEqual(prevText, "PRV", "S scale compacts PREV -> PRV");
                        assertEqual(autoText, "AUT", "S scale compacts AUTO -> AUT");
                        assertEqual(dskAirText, "AIR", "S scale compacts DSK ON AIR -> AIR");

                        // Restore defaults
                        stage.querySelector('[data-bscale-blk="trans"][data-bscale-val="md"]').click();
                        stage.querySelector('[data-bscale-blk="dsk"][data-bscale-val="md"]').click();
                        stage.querySelector("#btnSwLock").click();
                    }
                },
                {
                    name: "Switcher supports 1-col & 1-row sizing, universal panel duplication, per-panel element filtering & colored layout regions",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const stage = getStage();
                        ViewSwitcher.render(stage);
                        stage.querySelector("#btnSwLock").click();

                        // 1. 1-col & 1-row panel support
                        const col1Btn = stage.querySelector('[data-span-blk="trans"][data-span-val="1"]');
                        assert(!!col1Btn, "1c (1 column) preset button rendered in Switcher header");
                        col1Btn.click();
                        assert(stage.querySelector('[data-block-id="trans"].sw-col-1'), "trans shrinks to 1-column class sw-col-1");

                        const savedRaw = JSON.parse(localStorage.getItem("atem_prog_switcher_layout_v5"));
                        savedRaw.rects.trans.rowSpan = 1;
                        localStorage.setItem("atem_prog_switcher_layout_v5", JSON.stringify(savedRaw));
                        ViewSwitcher.reloadFromStorage();
                        ViewSwitcher.render(stage);
                        assert(stage.querySelector('[data-block-id="trans"].sw-row-1'), "trans persists and renders 1-row class sw-row-1");

                        // 2. Universal panel duplication (DSK + Stream & Record)
                        stage.querySelector('[data-dup-blk="dsk"]').click();
                        assert(!!stage.querySelector('[data-block-id="dsk"]') && !!stage.querySelector('[data-block-id="dsk_2"]'), "Duplicate DSK panel (dsk_2) rendered alongside original dsk");

                        // 3. Per-panel element filtering (hide DSK 1 only in dsk_2)
                        stage.querySelector('[data-filter-blk="dsk_2"]').click();
                        const dsk0Chk = stage.querySelector('[data-item-flt-blk="dsk_2"][data-item-flt-id="dsk_0"]');
                        assert(!!dsk0Chk, "Per-panel item filter pill rendered for dsk_2");
                        dsk0Chk.checked = false;
                        dsk0Chk.dispatchEvent(new Event("change"));
                        assert(!stage.querySelector('[data-block-id="dsk_2"] [data-dsk-air="0"]'), "DSK 1 hidden in filtered dsk_2 panel");
                        assert(!!stage.querySelector('[data-block-id="dsk_2"] [data-dsk-air="1"]'), "DSK 2 still visible in dsk_2 panel");
                        assert(!!stage.querySelector('[data-block-id="dsk"] [data-dsk-air="0"]'), "Original dsk panel still shows DSK 1 independently");

                        // Filter Quick Sources panel (hide USK 1; Constellation HD gates out Stream & Record)
                        stage.querySelector("#btnSwLayout").click();
                        const srcVis = stage.querySelector('[data-vis-blk="sources"]');
                        srcVis.checked = true;
                        srcVis.dispatchEvent(new Event("change"));
                        assert(!stage.querySelector('[data-vis-blk="streamRec"]'), "Stream & Record option gated off on ATEM 2 M/E Constellation HD");

                        stage.querySelector('[data-filter-blk="sources"]').click();
                        const u0Chk = stage.querySelector('[data-item-flt-blk="sources"][data-item-flt-id="usk_0"]');
                        u0Chk.checked = false;
                        u0Chk.dispatchEvent(new Event("change"));
                        assert(!stage.querySelector('[data-block-id="sources"] [data-q-usk-air="0"]'), "Quick Sources panel hid USK 1");

                        // 4. Colored background layout regions (title, color, lock & delete)
                        stage.querySelector("#btnSwAddRegion").click();
                        const regEl = stage.querySelector(".sw-region");
                        assert(!!regEl, "Colored region created underneath panels");
                        const titleInp = regEl.querySelector("[data-reg-title]");
                        const colorInp = regEl.querySelector("[data-reg-color]");
                        titleInp.value = "Cameras & Keyers";
                        titleInp.dispatchEvent(new Event("input"));
                        colorInp.value = "#ef4444";
                        colorInp.dispatchEvent(new Event("input"));
                        colorInp.dispatchEvent(new Event("change"));

                        // Lock and verify clean region title badge + border/tint remain intact
                        stage.querySelector("#btnSwLock").click();
                        const lockedReg = stage.querySelector(".sw-region.is-locked");
                        assert(!!lockedReg && lockedReg.textContent.includes("Cameras & Keyers"), "Locked region shows updated title");

                        // Unlock, reactivate floating region title & delete region
                        stage.querySelector("#btnSwLock").click();
                        stage.querySelector("[data-reg-activate]").click();
                        stage.querySelector("[data-reg-del]").click();
                        assertEqual(stage.querySelectorAll(".sw-region").length, 0, "Deleted region removed cleanly");
                    }
                },
                {
                    name: "Streaming/Recording capability gating, compact panel overflow menu, Layout Lock & Show/Edit Mode",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        assert(!isStreamingRecordingAvailable(), "Constellation HD does not report built-in Streaming/Recording");
                        state.streaming._hardwareSupported = true;
                        assert(isStreamingRecordingAvailable(), "Hardware capability flag enables Streaming/Recording availability");
                        state.streaming._hardwareSupported = false;

                        resetFreshProfile("ATEM Mini Extreme ISO");
                        assert(isStreamingRecordingAvailable(), "ATEM Mini Extreme ISO reports built-in Streaming/Recording");
                        const stage = getStage();
                        ViewSwitcher.render(stage);

                        // Verify Stream & Record is present in Customize Layout and can be enabled + duplicated
                        stage.querySelector("#btnSwLock").click();
                        stage.querySelector("#btnSwLayout").click();
                        const srVis = stage.querySelector('[data-vis-blk="streamRec"]');
                        assert(!!srVis, "Stream & Record option available in Customize Layout on Mini Extreme ISO");
                        srVis.checked = true;
                        srVis.dispatchEvent(new Event("change"));
                        stage.querySelector('[data-dup-blk="streamRec"]').click();
                        assert(!!stage.querySelector('[data-block-id="streamRec_2"] [data-sw-stream-toggle]'), "Duplicate Stream & Record panel (streamRec_2) rendered");
                        stage.querySelector("#btnSwLayout").click();

                        // 1. Compact panel overflow menu when narrow (1 col)
                        stage.querySelector('[data-span-blk="trans"][data-span-val="1"]').click();
                        const transMenuBtn = stage.querySelector('[data-blk-menu="trans"]');
                        assert(!!transMenuBtn, "Compact panel renders clickable overflow menu button instead of overflowing header");
                        transMenuBtn.click();
                        const popRestoreFull = stage.querySelector('[data-block-id="trans"] .sw-blk-menu-pop [data-span-blk="trans"][data-span-val="24"]');
                        assert(!!popRestoreFull, "Overflow menu popover opens with width controls");
                        popRestoreFull.click();
                        assert(!stage.querySelector('[data-block-id="trans"].sw-col-1'), "Clicking width inside overflow menu restores panel width");

                        // 2. Grid Lock vs Layout Lock labels and control hiding
                        const gridBtn = stage.querySelector("#btnSwLock");
                        const layoutLockBtn = stage.querySelector("#btnSwLayoutLock");
                        assert(gridBtn.textContent.includes("Grid Unlocked") && layoutLockBtn.textContent.includes("Layout Unlocked"), "Grid & Layout lock buttons display explicit Unlocked states");
                        assert(!!stage.querySelector('[data-sub-orient-blk]') && !!stage.querySelector('[data-add-bus-page]'), "Sub-orientation and bus page controls visible when Layout Unlocked");

                        layoutLockBtn.click();
                        assert(stage.querySelector("#btnSwLayoutLock").textContent.includes("Layout Locked"), "Layout lock button updates to Layout Locked");
                        assert(!stage.querySelector('[data-sub-orient-blk]') && !stage.querySelector('[data-add-bus-page]'), "Layout Locked hides panel arrangement and page-edit controls");
                        assert(!!stage.querySelector("#btnSwLock") && !!stage.querySelector("#btnSwLayout"), "Grid Lock and Customise Layout remain visible while Layout Locked");

                        // 3. Superlevel Show / Edit Mode
                        const showBtn = stage.querySelector("#btnSwModeShow");
                        const editBtn = stage.querySelector("#btnSwModeEdit");
                        assert(!!showBtn && !!editBtn, "Show / Edit mode buttons rendered");
                        showBtn.click();
                        assert(!stage.querySelector("#btnSwLock") && !stage.querySelector("#btnSwLayoutLock") && !stage.querySelector("#btnSwLayout") && !stage.querySelector("#btnSwAddRegion"), "Show mode hides Grid Lock, Layout Lock, Add Region, and Customise Layout");
                        assert(!!stage.querySelector('[data-block-id="trans"] [data-sw-cut]'), "Live switcher controls remain operational in Show mode");

                        stage.querySelector("#btnSwModeEdit").click();
                        assert(!!stage.querySelector("#btnSwLock") && !!stage.querySelector("#btnSwLayoutLock") && !!stage.querySelector("#btnSwLayout"), "Edit mode restores Grid Lock, Layout Lock, and Customise Layout controls");
                    }
                },
                {
                    name: "24-col grid with min-span clamping, legacy 12-col migration, active-only Regions with push-down, and USK / Media Players / SS Boxes panels",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");

                        // 1. Legacy 12-col layout migration -> 24-col coordinates
                        const legacyLayout = {
                            locked: false,
                            visible: { monitors: true, bus: true, trans: true, dsk: true },
                            rects: {
                                monitors: { col: 1, row: 1, span: 12, rowSpan: 6 },
                                bus: { col: 1, row: 7, span: 12, rowSpan: 3 },
                                trans: { col: 1, row: 10, span: 8, rowSpan: 3 },
                                dsk: { col: 9, row: 10, span: 4, rowSpan: 3 }
                            }
                        };
                        localStorage.setItem("atem_prog_switcher_layout_v5", JSON.stringify(legacyLayout));
                        ViewSwitcher.reloadFromStorage();
                        const stage = getStage();
                        ViewSwitcher.render(stage);
                        const dskBlk = stage.querySelector('[data-block-id="dsk"]');
                        assert(dskBlk.style.gridColumn.includes("17") && dskBlk.style.gridColumn.includes("span 8"), "Legacy 12-col DSK rect (col 9, span 4) migrates to 24-col (col 17, span 8)");

                        // 2. 24-col micro width & per-type min-span clamping
                        assert(!stage.querySelector('[data-span-blk="monitors"][data-span-val="1"]') && !stage.querySelector('[data-span-blk="monitors"][data-span-val="2"]'), "Monitors clamp minimum width above 1c/2c");
                        assert(!!stage.querySelector('[data-span-blk="monitors"][data-span-val="4"]'), "Monitors expose clamped 4c minimum preset");
                        stage.querySelector('[data-span-blk="trans"][data-span-val="1"]').click();
                        assert(!!stage.querySelector('[data-block-id="trans"].sw-col-micro.sw-col-1'), "Transition panel shrinks down to micro 1/24 column width");

                        // 3. Active-only Region controls & top-row panel push-down
                        stage.querySelector("#btnSwAddRegion").click();
                        assert(!!stage.querySelector(".sw-region.is-active [data-reg-title]") && !!stage.querySelector(".sw-region.is-active [data-reg-color]") && !!stage.querySelector(".sw-region.is-active [data-reg-del]"), "Newly added region opens active with title, color, and delete controls");
                        assert(!!stage.querySelector('[data-block-id="monitors"].sw-under-reg-head'), "Top-row panel overlapping region gets sw-under-reg-head push-down class");

                        // Click away -> passive floating title badge only
                        stage.querySelector(".subbar").click();
                        assert(!stage.querySelector("[data-reg-title]") && !!stage.querySelector("[data-reg-activate]"), "Clicking away switches region to passive floating title");

                        // Click floating title while unlocked -> reactivates edit controls
                        stage.querySelector("[data-reg-activate]").click();
                        assert(!!stage.querySelector(".sw-region.is-active [data-reg-title]"), "Clicking floating title while unlocked reactivates region editing");

                        // Locking grid hides region edit controls while keeping title visible
                        stage.querySelector("#btnSwLock").click();
                        assert(!stage.querySelector("[data-reg-title]") && stage.querySelector(".sw-region.is-locked").textContent.includes("Region 1"), "Grid Lock hides region edit controls while preserving title");
                        stage.querySelector("#btnSwLock").click();

                        // 4. Seed Still + Clip in Media Pool and enable USK, Media Players, SS Boxes panels
                        state.media = [
                            { id: 0, name: "Show Bug", kind: "image", w: 1920, h: 1080, url: "" },
                            { id: 1, name: "Intro Stinger", kind: "video", w: 1920, h: 1080, url: "", playing: false, loop: true }
                        ];
                        stage.querySelector("#btnSwLayout").click();
                        ["usk", "mediaPlayers", "ssBoxes"].forEach(k => {
                            const chk = stage.querySelector(`[data-vis-blk="${k}"]`);
                            assert(!!chk, `Customize Layout includes ${k} panel toggle`);
                            chk.checked = true;
                            chk.dispatchEvent(new Event("change"));
                        });
                        stage.querySelector("#btnSwLayout").click();

                        // USK panel controls
                        stage.querySelector('[data-block-id="usk"] [data-usk-air="0"]').click();
                        stage.querySelector('[data-block-id="usk"] [data-usk-next="0"]').click();
                        const uskSrcSel = stage.querySelector('[data-block-id="usk"] [data-usk-src="0"]');
                        uskSrcSel.value = "input2";
                        uskSrcSel.dispatchEvent(new Event("change"));
                        const me0 = state.workspaces.find(w => w.type === "me" && w.resourceId === 0);
                        assertEqual(me0.data.usk[0].enabled, true, "USK panel toggles Key 1 On Air");
                        assertEqual(me0.data.nextTransition.usk[0], true, "USK panel toggles Key 1 in Next Transition");
                        assertEqual(me0.data.usk[0].source, "input2", "USK panel updates Key 1 fill source");

                        // Media Players panel: wide preview + clip selection + transport + narrow preview hide
                        assert(!!stage.querySelector('[data-block-id="mediaPlayers"] [data-sw-mp-canvas="0"]'), "Wide Media Players panel renders preview canvas");
                        const mpSel = stage.querySelector('[data-block-id="mediaPlayers"] [data-sw-mp-sel="0"]');
                        mpSel.value = "1";
                        mpSel.dispatchEvent(new Event("change"));
                        assertEqual(state.mediaPlayers[0].mediaId, 1, "Media Players panel assigns Clip #2 to MP 1");
                        stage.querySelector('[data-block-id="mediaPlayers"] [data-sw-mp-play="1"]').click();
                        assertEqual(state.media[1].playing, true, "Media Players transport toggles clip playback");
                        stage.querySelector('[data-block-id="mediaPlayers"] [data-sw-mp-loop="1"]').click();
                        assertEqual(state.media[1].loop, false, "Media Players transport toggles clip loop flag");

                        stage.querySelector('[data-span-blk="mediaPlayers"][data-span-val="2"]').click();
                        assert(!stage.querySelector('[data-block-id="mediaPlayers"] [data-sw-mp-canvas="0"]'), "Narrow 2c Media Players panel hides preview canvas while keeping selector");
                        assert(!!stage.querySelector('[data-block-id="mediaPlayers"] [data-sw-mp-sel="0"]'), "Narrow 2c Media Players panel keeps slot selector accessible");

                        // SuperSource Boxes panel
                        const ss0 = state.workspaces.find(w => w.type === "superSource" && w.resourceId === 0);
                        const prevBox0 = !!ss0.data.boxes[0].enabled;
                        stage.querySelector('[data-block-id="ssBoxes"] [data-q-box-en="0"]').click();
                        assertEqual(!!ss0.data.boxes[0].enabled, !prevBox0, "SuperSource Boxes panel toggles Box 1 enabled state");
                    }
                },
                {
                    name: "Panel layout options stay visible when Grid Locked + Layout Unlocked; Bus page strip switches to dropdown when narrow or overflowed",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const stage = getStage();
                        ViewSwitcher.render(stage);

                        // 1. Default state is Grid Locked + Layout Unlocked: layout options MUST remain visible on non-compact panels
                        assertEqual(stage.querySelectorAll("[data-drag-head]").length, 0, "Grid Locked hides drag handles");
                        assertEqual(stage.querySelectorAll("[data-span-blk]").length, 0, "Grid Locked hides width presets");
                        assert(!!stage.querySelector('[data-bscale-blk="dsk"]'), "DSK S/M/L layout option stays visible when Grid Locked + Layout Unlocked");
                        assert(!!stage.querySelector('[data-orient-blk="dsk"]'), "DSK H/V layout option stays visible when Grid Locked + Layout Unlocked");
                        assert(!!stage.querySelector('[data-filter-blk="dsk"]'), "DSK filter option stays visible when Grid Locked + Layout Unlocked");
                        assert(!!stage.querySelector('[data-trans-sec-blk="trans"]'), "Transition section toggles stay visible when Grid Locked + Layout Unlocked");
                        assert(!!stage.querySelector('[data-bus-row-toggle="bus"]'), "Bus PGM/PVW toggles stay visible when Grid Locked + Layout Unlocked");

                        // 2. Layout Lock hides all panel layout options
                        stage.querySelector("#btnSwLayoutLock").click();
                        assert(!stage.querySelector('[data-bscale-blk]') && !stage.querySelector('[data-orient-blk]') && !stage.querySelector('[data-filter-blk]'), "Layout Lock hides S/M/L, H/V, and filter controls");
                        assert(!stage.querySelector('[data-trans-sec-blk]') && !stage.querySelector('[data-bus-row-toggle]'), "Layout Lock hides Transition sections and Bus PGM/PVW toggles");
                        stage.querySelector("#btnSwLayoutLock").click();

                        // 3. Source Bus page strip adapts to compact dropdown when narrow or inside overflow popover
                        assert(!!stage.querySelector('[data-block-id="bus"] [data-bfilter="all"]') && !stage.querySelector('[data-bfilter-sel="bus"]'), "Full-width Source Bus renders inline page buttons");

                        stage.querySelector("#btnSwLock").click();
                        stage.querySelector('[data-span-blk="bus"][data-span-val="8"]').click();
                        assert(!!stage.querySelector('[data-bfilter-sel="bus"]') && !stage.querySelector('[data-block-id="bus"] [data-bfilter="all"]'), "Narrower 8c Source Bus switches inline page buttons to compact dropdown");

                        stage.querySelector('[data-span-blk="bus"][data-span-val="4"]').click();
                        const busMenuBtn = stage.querySelector('[data-blk-menu="bus"]');
                        assert(!!busMenuBtn, "4c Source Bus collapses header options into clickable menu trigger");
                        busMenuBtn.click();
                        const pageSel = stage.querySelector('[data-block-id="bus"] .sw-blk-menu-pop [data-bfilter-sel="bus"]');
                        assert(!!pageSel && !stage.querySelector('[data-block-id="bus"] .sw-blk-menu-pop [data-bfilter]'), "Overflow popover uses compact page dropdown instead of wide button strip");

                        pageSel.value = "external";
                        pageSel.dispatchEvent(new Event("change"));
                        assert(!stage.querySelector('[data-block-id="bus"] [data-pgm="color1"]'), "Changing page dropdown in overflow menu filters Source Bus to external inputs");
                    }
                },
                {
                    name: "Unified AtemActions API validates canonical actions, Touch Remote aliases & OSC paths safely",
                    fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        state.media = [
                            { id: 0, name: "Stinger", kind: "video", w: 1920, h: 1080, url: "", playing: false, loop: true }
                        ];

                        // 1. Canonical dispatches across M/E, USK, DSK, Aux, Media Player
                        assertEqual(AtemActions.dispatch({ type: "me.setProgram", me: 0, source: "input2" }).ok, true, "me.setProgram succeeds");
                        assertEqual(state.workspaces[0].data.source, "input2", "me.setProgram updated M/E 1 Program");
                        assertEqual(AtemActions.dispatch({ type: "me.setPreview", me: 0, source: "input4" }).ok, true, "me.setPreview succeeds");
                        assertEqual(AtemActions.dispatch({ type: "me.cut", me: 0 }).ok, true, "me.cut succeeds");
                        assertEqual(state.workspaces[0].data.source, "input4", "me.cut swapped Preview to Program");

                        assertEqual(AtemActions.dispatch({ type: "usk.setOnAir", me: 0, usk: 0, enabled: true }).ok, true, "usk.setOnAir succeeds");
                        assertEqual(state.workspaces[0].data.usk[0].enabled, true, "USK 1 set On Air via AtemActions");

                        assertEqual(AtemActions.dispatch({ type: "dsk.setOnAir", dsk: 0, enabled: true }).ok, true, "dsk.setOnAir succeeds");
                        assertEqual(getDSK(0).enabled, true, "DSK 1 set On Air via AtemActions");

                        assertEqual(AtemActions.dispatch({ type: "aux.setSource", aux: 1, source: "input3" }).ok, true, "aux.setSource succeeds");
                        assertEqual(getOutputData(1).source, "input3", "AUX 1 updated via AtemActions");

                        assertEqual(AtemActions.dispatch({ type: "mediaPlayer.setSlot", mp: 0, mediaId: 0 }).ok, true, "mediaPlayer.setSlot succeeds");
                        assertEqual(state.mediaPlayers[0].mediaId, 0, "MP 1 assigned slot 0");
                        assertEqual(AtemActions.dispatch({ type: "mediaPlayer.transport", mediaId: 0, action: "toggle" }).ok, true, "mediaPlayer.transport toggle succeeds");
                        assertEqual(state.media[0].playing, true, "MP clip playback started");
                        assertEqual(AtemActions.dispatch({ type: "mediaPlayer.transport", mediaId: 0, action: "loop" }).ok, true, "mediaPlayer.transport loop succeeds");
                        assertEqual(state.media[0].loop, false, "MP clip loop toggled off");

                        // 2. Legacy Touch Remote aliases via AtemActions + AtemBridge.handleIncomingRemoteAction
                        AtemBridge.handleIncomingRemoteAction({ type: "toggleDSK", dsk: 0 });
                        assertEqual(getDSK(0).enabled, false, "Legacy toggleDSK alias works via AtemBridge -> AtemActions");
                        AtemBridge.handleIncomingRemoteAction({ type: "setProgram", me: 0, source: "input1" });
                        assertEqual(state.workspaces[0].data.source, "input1", "Legacy setProgram alias works via AtemBridge -> AtemActions");

                        // 3. Validation guards reject out-of-range/unknown actions cleanly without corrupting state
                        assertEqual(AtemActions.dispatch({ type: "unknown.op" }).ok, false, "Unknown action rejected safely");
                        assertEqual(AtemActions.dispatch({ type: "me.cut", me: 99 }).ok, false, "Out-of-range M/E rejected safely");
                        assertEqual(AtemActions.dispatch({ type: "dsk.auto", dsk: 99 }).ok, false, "Out-of-range DSK rejected safely");
                        assertEqual(AtemActions.dispatch({ type: "aux.setSource", aux: 99, source: "input1" }).ok, false, "Out-of-range Aux rejected safely");

                        // 4. OSC Path Parser & Dispatcher
                        assertEqual(AtemActions.parseOscPath("/atem/me/1/cut")?.type, "me.cut", "Parses 1-based OSC M/E cut path");
                        assertEqual(AtemActions.parseOscPath("/invalid/foo"), null, "Returns null on unrecognized OSC path");
                        assertEqual(AtemActions.dispatchOsc("/atem/me/1/preview", ["input5"]).ok, true, "dispatchOsc executes valid OSC preview command");
                        assertEqual(state.workspaces[0].data.previewSource, "input5", "OSC command updated M/E 1 Preview");
                        assertEqual(AtemActions.dispatchOsc("/atem/dsk/1/onair", [1]).ok, true, "dispatchOsc executes valid OSC DSK On Air command");
                        assertEqual(getDSK(0).enabled, true, "OSC command enabled DSK 1");
                        assert(AtemActions.listActions().includes("me.cut"), "listActions exposes canonical action catalog");

                        // 5. AtemBridge.handleIncomingOscAction round-trip through AtemActions
                        assertEqual(AtemBridge.handleIncomingOscAction({ address: "/atem/me/1/program", args: ["input5"] }).ok, true, "AtemBridge.handleIncomingOscAction sets ME 1 Program");
                        assertEqual(state.workspaces[0].data.source, "input5", "AtemBridge OSC updated ME 1 Program to input5");
                        assertEqual(AtemBridge.handleIncomingOscAction({ address: "/atem/dsk/1/onair", args: [0] }).ok, true, "AtemBridge.handleIncomingOscAction sets DSK 1 Off Air");
                        assertEqual(getDSK(0).enabled, false, "AtemBridge OSC disabled DSK 1");
                        assertEqual(AtemBridge.handleIncomingOscAction({ address: "/atem/me/1/program", args: [3] }).ok, true, "OSC numeric shorthand sets ME 1 Program");
                        assertEqual(state.workspaces[0].data.source, "input3", "OSC numeric 3 resolved to input3");
                        assertEqual(AtemBridge.handleIncomingOscAction({ address: "/atem/aux/1/source", args: [2001] }).ok, true, "OSC numeric shorthand sets AUX 1");
                        assertEqual(getOutputData(1).source, "color1", "OSC numeric 2001 resolved to color1");
                        assertEqual(AtemBridge.handleIncomingOscAction({ address: "/atem/invalid/path" }).ok, false, "AtemBridge.handleIncomingOscAction rejects unknown path cleanly");
                    }
                },
                {
                    name: "Standard Mode vs Pro Mode cleanly gates Switcher, Routing & Bridge pro chrome",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const stage = getStage();

                        // 1. Standard Mode (Pro Mode OFF)
                        AppUI.setProMode(false);
                        ViewSwitcher.render(stage);
                        assert(!stage.querySelector("[data-sw-custom-tab]"), "Standard Mode hides ★ Custom Switcher tab");
                        assert(!stage.querySelector("#btnSwLayoutLock"), "Standard Mode hides Layout Lock button");
                        assert(!stage.querySelector("[data-dup-blk]"), "Standard Mode hides panel duplicate controls");
                        assert(!stage.querySelector("[data-filter-blk]"), "Standard Mode hides per-panel item filter");
                        assert(!stage.querySelector("[data-sub-orient-blk]"), "Standard Mode hides submodule H/V toggles");

                        stage.querySelector("#btnSwLock").click();
                        assert(!stage.querySelector("#btnSwAddRegion"), "Standard Mode hides + Region when grid unlocked");
                        assert(!stage.querySelector('[data-span-blk][data-span-val="1"]') && !stage.querySelector('[data-span-blk][data-span-val="2"]'), "Standard Mode hides 1c/2c micro width presets");

                        ViewRouting.render(stage);
                        assert(!stage.querySelector('[data-rtab="busmap"]'), "Standard Mode hides Bus Mapping tab even on Constellation");

                        await OverlaysUI.openConnectionsDrawer("bridge");
                        assert(!document.querySelector("[data-sync-expand]"), "Standard Mode hides expandable Selective Push/Pull sub-trees");
                        assert(!document.querySelector(".sw-companion-osc-card"), "Standard Mode hides Companion & OSC API card");
                        OverlaysUI.close();

                        // 2. Pro Mode (Pro Mode ON)
                        AppUI.setProMode(true);
                        ViewSwitcher.render(stage);
                        assert(!!stage.querySelector("[data-sw-custom-tab]"), "Pro Mode reveals ★ Custom Switcher tab");
                        assert(!!stage.querySelector("#btnSwLayoutLock"), "Pro Mode reveals Layout Lock button");
                        assert(!!stage.querySelector("[data-dup-blk]"), "Pro Mode reveals panel duplicate controls");
                        assert(!!stage.querySelector("[data-filter-blk]"), "Pro Mode reveals per-panel item filter");
                        assert(!!stage.querySelector("[data-sub-orient-blk]"), "Pro Mode reveals submodule H/V toggles");
                        stage.querySelector("#btnSwLayout").click();
                        assertEqual(stage.querySelectorAll("#btnSwAddRegion").length, 1, "Pro Mode renders exactly one #btnSwAddRegion ID even with Customize Layout open");
                        assert(!!stage.querySelector("[data-sw-add-region]"), "Pro Mode exposes region creation control");

                        ViewRouting.render(stage);
                        assert(!!stage.querySelector('[data-rtab="busmap"]'), "Pro Mode reveals Bus Mapping tab on Constellation");

                        await OverlaysUI.openConnectionsDrawer("bridge");
                        assert(!!document.querySelector("[data-sync-expand]"), "Pro Mode reveals expandable Selective Push/Pull sub-trees");
                        const oscCard = document.querySelector(".sw-companion-osc-card");
                        assert(!!oscCard && oscCard.textContent.includes("/api/state") && oscCard.textContent.includes("/api/variables") && oscCard.textContent.includes("/api/events") && oscCard.textContent.includes("/api/action"), "Pro Mode renders Two-Way Companion & OSC API card");
                        assert(!!document.querySelector("#inpOscHost") && !!document.querySelector("#inpOscPort") && !!document.querySelector("#btnOscAddTarget") && !!document.querySelector("#btnOscSyncNow"), "Pro Mode Bridge Drawer renders Outbound OSC feedback target controls");

                        // 3. Correlated reqId -> actionResult ack & OSC target WS round-trip over mock transport
                        const sentMsgs = [];
                        AtemBridge._attachMockTransport({ readyState: 1, send: (raw) => sentMsgs.push(JSON.parse(raw)) }, { connected: true });
                        try {
                            AtemBridge._handleMockMessage({ type: "remoteAction", reqId: "req_1", action: { type: "me.cut", me: 0 } });
                            AtemBridge._handleMockMessage({ type: "oscAction", reqId: "req_2", address: "/atem/bad/unknown", args: [] });
                            const ack1 = sentMsgs.find(m => m.cmd === "actionResult" && m.reqId === "req_1");
                            const ack2 = sentMsgs.find(m => m.cmd === "actionResult" && m.reqId === "req_2");
                            assert(!!ack1 && ack1.ok === true && ack1.action === "me.cut", "AtemBridge returns ok:true actionResult ack for valid reqId");
                            assert(!!ack2 && ack2.ok === false && !!ack2.error, "AtemBridge returns ok:false actionResult ack for rejected OSC reqId");

                            AtemBridge._handleMockMessage({ type: "oscTargets", targets: [{ id: "127.0.0.1:12321", host: "127.0.0.1", port: 12321, includeTimers: true }] });
                            assertEqual(AtemBridge.getStatus().oscTargets.length, 1, "AtemBridge tracks oscTargets from bridge message");

                            await OverlaysUI.openConnectionsDrawer("bridge");
                            assert(document.querySelector(".sw-companion-osc-card").textContent.includes("127.0.0.1:12321"), "Bridge Drawer displays synced OSC target");
                            document.getElementById("inpOscHost").value = "127.0.0.1";
                            document.getElementById("inpOscPort").value = "12322";
                            document.getElementById("btnOscAddTarget").click();
                            assert(sentMsgs.some(m => m.cmd === "addOscTarget" && m.target?.port === 12322), "Clicking + Add dispatches addOscTarget over WS");
                            document.getElementById("btnOscSyncNow").click();
                            assert(sentMsgs.some(m => m.cmd === "syncOscFeedbackNow"), "Clicking Sync Feedback dispatches syncOscFeedbackNow over WS");

                            await OverlaysUI.openConnectionsDrawer("bridge");
                            document.getElementById("drvAtemIp").value = "10.0.0.42";
                            document.getElementById("btnDrvConnect").click();
                            await new Promise(resolve => setTimeout(resolve, 0));
                            assert(sentMsgs.some(m => m.cmd === "connect" && m.ip === "10.0.0.42"), "Bridge drawer Connect button sends the entered ATEM IP");
                            assertEqual(AtemBridge.getStatus().atemConnecting, true, "Bridge drawer shows a pending ATEM connection");
                        } finally {
                            AtemBridge._detachMockTransport();
                        }
                        OverlaysUI.close();
                    }
                }
            ]
        },
        {
            name: "20. UI E2E: Broadcast GFX Studio — 11 Templates, Data Lists, Partial/Full Refresh & Path A/B",
            tests: [
                {
                    name: "All 11 templates render safely, escape HTML, support Data Lists, Timers, Scoreboard & Live JSON feeds",
                    fn: async () => {
                        resetFreshProfile("ATEM Mini Pro");
                        if (typeof createDefaultGfxState === "function") state.gfx = createDefaultGfxState();
                        assert(typeof GfxEngine !== "undefined", "GfxEngine global exposed");
                        assertEqual(GfxEngine.GFX_TEMPLATES.length, 11, "All 11 built-in broadcast templates registered");

                        // 1. Verify XSS escaping & rendering across every built-in template
                        GfxEngine.GFX_TEMPLATES.forEach(tpl => {
                            const rendered = GfxEngine.renderCueHtml({
                                id: `test_${tpl.id}`,
                                templateId: tpl.id,
                                fields: { title: "<script>alert(1)</script>Safe", subtitle: "Role & Co", question: "Q?" }
                            });
                            assert(rendered.html.includes("data-gfx-cue="), `Template ${tpl.id} rendered wrapper`);
                            assert(!rendered.html.includes("<script>"), `Template ${tpl.id} escaped <script> tags`);
                        });

                        // 2. Bulk Data List import + Timer preset parsing + stepping
                        const l3 = GfxEngine.ensureGfxState().cues[0];
                        const added = GfxEngine.importCueItemsFromText(l3.id, "Dana Lin | VP Product\nChris Park, Stage Director", { replace: true });
                        assertEqual(added, 2, "Parsed pipe and comma-delimited Data List rows");
                        await GfxEngine.selectCueItem(l3.id, 1, { takeIfLive: false });
                        assertEqual(GfxEngine.resolveCueFields(l3).title, "Chris Park", "Selected second speaker from list");

                        // 3. Compound template (agenda-overlay): timer + session list + partial refresh hint
                        const agenda = GfxEngine.getCue("cue_agenda_1");
                        let lastHint = null;
                        const unsub = GfxEngine.subscribe((ev) => { if (ev.updateHint) lastHint = ev.updateHint; });
                        await GfxEngine.takeCue(agenda.id, { skipMediaPool: true });
                        assertEqual(lastHint.mode, "full", "Initial mount uses full entrance animation");
                        GfxEngine.setCueField(agenda.id, "blurb", "Updated session details");
                        assertEqual(lastHint.mode, "partial", "Compound agenda updates blurb in place via partial refresh");
                        GfxEngine.timerStart(agenda.id);
                        assertEqual(GfxEngine.ensureGfxState().timers[agenda.id].running, true, "Agenda countdown timer started");
                        GfxEngine.timerPause(agenda.id);

                        // 4. Scoreboard + Live JSON Data Feed interpolation
                        const scoreCue = GfxEngine.addCue("scoreboard-bar", {
                            fields: { teamA: "{{feed.match.home}}", teamB: "LIONS", scoreA: 0, scoreB: 1 }
                        });
                        GfxEngine.setCueFieldBinding(scoreCue.id, "scoreA", "match.scoreA");
                        GfxEngine.applyExternalData({ match: { home: "TIGERS", scoreA: 4 } });
                        const scoreResolved = GfxEngine.resolveCueFields(scoreCue);
                        assertEqual(scoreResolved.teamA, "TIGERS", "Inline {{feed.match.home}} resolved from live JSON");
                        assertEqual(scoreResolved.scoreA, 4, "Bound JSON path updated Scoreboard A");
                        GfxEngine.adjustScore(scoreCue.id, "b", 2);
                        assertEqual(scoreCue.fields.scoreB, 3, "Scoreboard +2 adjusted Team B score");
                        unsub();
                    }
                },
                {
                    name: "Path A (ATEM MP Static) & Webpage (Dynamic) separable outputs, modals & ATEM input auto-keying",
                    fn: async () => {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        if (typeof createDefaultGfxState === "function") state.gfx = createDefaultGfxState();
                        GfxEngine.updateOutput({ mode: "atemMp", assignedMPs: [0, 1], swapStrategy: "cut", autoDskIndex: 0, autoDskMode: "cut" });
                        const agenda = GfxEngine.getCue("cue_agenda_1");

                        // Batch bake Data List items into Media Pool
                        const baked = await GfxEngine.bakeCueList(agenda.id);
                        assertEqual(baked.length, 2, "Baked all 2 agenda session list items to Media Pool stills");
                        assert(state.media.some(m => m.id === baked[0].slotId && m.kind === "still"), "Media Pool populated with still entry");

                        // Path A Ping-Pong scratch slot alternation with assigned MP
                        const l3 = GfxEngine.ensureGfxState().cues[0];
                        l3.bakedSlotId = null;
                        l3.items = [{ title: "Test Speaker", subtitle: "Host" }];
                        await GfxEngine.takeCue(l3.id, { modeOverride: "atemMp" });
                        const firstMpSlot = state.mediaPlayers[0].mediaId;
                        const pair = GfxEngine.getScratchSlotPair();
                        assert(pair.includes(firstMpSlot), `Assigned scratch slot from pair [${pair.join(",")}]`);
                        assertEqual(getDSK(0).enabled, true, "Auto DSK turned On Air for ATEM MP mode");
                        GfxEngine.outAll();
                        assertEqual(getDSK(0).enabled, false, "OUT ALL cleared DSK off air");

                        // Separable named Webpage outputs + ATEM control panel live input/keyer switching
                        GfxEngine.updateOutput({ mode: "webpage" });
                        GfxEngine.updateOutputTarget("program", { fillInput: "input7", autoKeyTarget: "me0:usk:0" });
                        GfxEngine.updateOutputTarget("foldback", { fillInput: "input8", autoKeyTarget: "aux:1" });
                        const ledOut = GfxEngine.addOutput("LED Wall", { bgMode: "lumaBlack" });
                        assert(GfxEngine.getOutputs().some(o => o.id === ledOut.id), "Added custom separable Webpage output");

                        await GfxEngine.takeCue("cue_l3_1");
                        await GfxEngine.takeCue("cue_timer_1");
                        assertEqual(GfxEngine.getSlot("program", "main").state, "on", "Program output main layer is live");
                        assertEqual(GfxEngine.getSlot("foldback", "main").state, "on", "Foldback output main layer is independently live");
                        assertEqual(state.workspaces[0].data.usk[0].source, "input7", "Webpage mode routed Fill Input 7 to M/E 1 USK 1");
                        assertEqual(state.workspaces[0].data.usk[0].enabled, true, "Webpage mode turned M/E 1 USK 1 On Air");
                        assertEqual(getOutputData(1).source, "input8", "Foldback output auto-routed Aux 1 to Input 8");

                        GfxEngine.outOutput("foldback");
                        assertEqual(GfxEngine.getSlot("foldback", "main").state, "off", "Cleared foldback output");
                        assertEqual(GfxEngine.getSlot("program", "main").state, "on", "Program output stayed On Air when Foldback cleared");
                        GfxEngine.outAll();
                        assertEqual(state.workspaces[0].data.usk[0].enabled, false, "OUT ALL cleared USK 1 off air");

                        // Mount GFX Studio UI & verify + Add Cue overlay modal opens & creates cue
                        const stage = getStage();
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();
                        assert(!!stage.querySelector(".gfx-view"), "Mounted GFX Studio view");
                        assert(!!stage.querySelector("#gfxStudioStageRoot [data-gfx-cue]"), "Live 16:9 GFX preview rendered active cue");

                        stage.querySelector("#btnGfxAddCue")?.click();
                        const modalBox = document.querySelector("#gfxModalHost.overlay-backdrop .modal-box");
                        assert(!!modalBox, "+ Add Cue opened visible .overlay-backdrop .modal-box modal");
                        modalBox.querySelector('[data-pick-tpl="qa-card"]')?.click();
                        assert(!document.getElementById("gfxModalHost"), "Picking template closed modal cleanly");
                        assert(GfxEngine.ensureGfxState().cues.some(c => c.templateId === "qa-card"), "Added Q&A card cue from modal");

                        // Independent OUTPUTS workspace owns delivery.
                        stage.querySelector('[data-gfx-workflow="outputs"]')?.click();
                        assert(!!stage.querySelector("#btnGfxCreateOutput"), "OUTPUTS shows + Output");
                        assert(!stage.querySelector("[data-gfx-mode]"), "Global ATEM MP/Webpage toggle is absent");
                        assert(!!stage.querySelector("[data-gfx-layer-renderer]"), "OUTPUTS composes per-layer renderer");
                        document.getElementById("gfxModalHost")?.remove();

                        // Compose typeable slider readouts & arrow-key layer nudge
                        ViewCompose.resetSelection();
                        ViewCompose.render(stage);
                        stage.querySelector('[data-itab="transform"]')?.click();
                        const posXRo = stage.querySelector('[data-ro="posX"]');
                        const scaleRo = stage.querySelector('[data-ro="scale"]');
                        assert(posXRo?.tagName === "INPUT" && scaleRo?.tagName === "INPUT", "Compose slider readouts are typeable inputs");
                        posXRo.value = "-6.5";
                        posXRo.dispatchEvent(new Event("change", { bubbles: true }));
                        assertEqual(state.workspaces[4].data.boxes[0].x, -6.5, "Typing into Position X readout updates SuperSource Box 1 X");
                        scaleRo.value = "75";
                        scaleRo.dispatchEvent(new Event("change", { bubbles: true }));
                        assertEqual(state.workspaces[4].data.boxes[0].size, 0.75, "Typing into Scale readout updates SuperSource Box 1 Size");
                        const prevY = Number(state.workspaces[4].data.boxes[0].y || 0);
                        ViewCompose.nudgeSelectedLayer(1.5, -0.5);
                        assertEqual(state.workspaces[4].data.boxes[0].x, -5, "nudgeSelectedLayer bumped Box 1 X");
                        assertEqual(state.workspaces[4].data.boxes[0].y, Number((prevY - 0.5).toFixed(2)), "nudgeSelectedLayer bumped Box 1 Y");
                    }
                },
                {
                    name: "GFX Stage 2: cue transform move/resize, broadcast timer HH:MM:SS & modes, and custom visual/HTML designer",
                    fn: async () => {
                        const stage = getStage();
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();

                        // 1. Position Presets, Freeform Mode & Smart Scaling + arrow nudge
                        const cues = GfxEngine.ensureGfxState().cues;
                        assert(cues.length > 0, "GFX has initial cues");
                        const firstCueId = cues[0].id;
                        ViewGfx.setSelectedCueId(firstCueId);
                        GfxEngine.previewCue(firstCueId);
                        GfxEngine.resetCueTransform(firstCueId);
                        ViewGfx.render(stage);
                        assert(!!stage.querySelector("[data-gfx-task='design'] #gfxStudioStageRoot"), "Selected design canvas dominates DESIGN");
                        assert(!stage.querySelector("[data-gfx-itab]") && !stage.querySelector("#btnGfxOutAll") && !stage.querySelector("[data-gfx-mode]"), "DESIGN omits old inspect/delivery/transport controls");

                        // Preset mode by default: X/Y sliders hidden, Scale bounded 0.5..1.5, drag surface locked
                        assert(!stage.querySelector("#rngGfxPosX") && !stage.querySelector("#rngGfxPosY"), "Preset mode hides Freeform X/Y sliders");
                        const presetScale = stage.querySelector("#rngGfxScale");
                        assert(!!presetScale && presetScale.min === "0.5" && presetScale.max === "1.5", "Preset mode bounds scale slider to 50–150%");
                        assert(!stage.querySelector("#gfxStageDragSurface")?.classList.contains("locked"), "Design canvas supports direct manipulation by default");

                        // Picking a position preset updates .gfx-pos-* class & clamps scale
                        const presetSelect = stage.querySelector("#selGfxPosMode");
                        presetSelect.value = "top-right";
                        presetSelect.dispatchEvent(new Event("change", { bubbles: true }));
                        let updatedCue = GfxEngine.getCue(firstCueId);
                        assertEqual(updatedCue.transform.mode, "preset", "Preset pad keeps preset mode");
                        assertEqual(updatedCue.transform.preset, "top-right", "Preset pad sets top-right anchor");
                        assertEqual(updatedCue.transform.x, 0, "Preset mode keeps X at 0");
                        assert(!!stage.querySelector(".gfx-cue-transform.gfx-pos-top-right"), "Stage applies .gfx-pos-top-right class");

                        // Switching to Freeform reveals X/Y sliders (-100..100), full Scale (0.2..3.0), & unlocks drag
                        const posSel = stage.querySelector("#selGfxPosMode");
                        posSel.value = "freeform";
                        posSel.dispatchEvent(new Event("change", { bubbles: true }));
                        const rngX = stage.querySelector("#rngGfxPosX");
                        const rngY = stage.querySelector("#rngGfxPosY");
                        const freeScale = stage.querySelector("#rngGfxScale");
                        assert(!!rngX && rngX.min === "-100" && rngX.max === "100", "Freeform mode reveals Position X (-100..100)");
                        assert(!!rngY && rngY.min === "-100" && rngY.max === "100", "Freeform mode reveals Position Y (-100..100)");
                        assert(!!freeScale && freeScale.min === "0.2" && Number(freeScale.max) === 3, "Freeform mode unlocks Scale (20–300%)");
                        assert(!stage.querySelector("#gfxStageDragSurface")?.classList.contains("locked"), "Stage drag overlay unlocks in Freeform mode");

                        GfxEngine.setCueTransform(firstCueId, { mode: "freeform", x: 65, y: -40, scale: 2.4 });
                        updatedCue = GfxEngine.getCue(firstCueId);
                        assertEqual(updatedCue.transform.x, 65, "Freeform accepts wide X (+65%)");
                        assertEqual(updatedCue.transform.y, -40, "Freeform accepts wide Y (-40%)");
                        assertEqual(updatedCue.transform.scale, 2.4, "Freeform accepts wide Scale (240%)");

                        GfxEngine.setCueTransform(firstCueId, { x: 12, y: -8, scale: 0.85 });
                        updatedCue = GfxEngine.getCue(firstCueId);
                        assertEqual(updatedCue.transform.x, 12, "setCueTransform updates X");
                        assertEqual(updatedCue.transform.y, -8, "setCueTransform updates Y");
                        assertEqual(updatedCue.transform.scale, 0.85, "setCueTransform updates Scale (0.85 = 85%)");
                        ViewGfx.nudgeSelectedCue(1.5, 2);
                        updatedCue = GfxEngine.getCue(firstCueId);
                        assertEqual(updatedCue.transform.x, 13.5, "nudgeSelectedCue bumps X");
                        assertEqual(updatedCue.transform.y, -6, "nudgeSelectedCue bumps Y");
                        ViewGfx.render(stage);
                        const xformEl = stage.querySelector(".gfx-cue-transform");
                        assert(!!xformEl && xformEl.style.transform.includes("scale(0.85)"), "Stage HTML renders .gfx-cue-transform with scale(0.85)");
                        GfxEngine.resetCueTransform(firstCueId);
                        updatedCue = GfxEngine.getCue(firstCueId);
                        assertEqual(updatedCue.transform.mode, "preset", "resetCueTransform restores preset mode");
                        assertEqual(updatedCue.transform.preset, "default", "resetCueTransform restores default preset");
                        assertEqual(updatedCue.transform.x, 0, "resetCueTransform resets X to 0");
                        assertEqual(updatedCue.transform.scale, 1, "resetCueTransform resets Scale to 1");

                        // 2. Broadcast Stage Timer: HH:MM:SS, startToEnd gap, overtime formatting, nudges, flash message
                        const timerCue = GfxEngine.addCue("countdown-timer", { title: "Keynote Timer", outputId: "program" });
                        assert(!!timerCue, "Countdown timer cue created");
                        GfxEngine.updateTimerConfig(timerCue.id, {
                            mode: "countdown",
                            durationHms: "01:15:30",
                            allowOvertime: true,
                            warnSec: 300,
                            dangerSec: 60,
                            message: "Wrap up soon",
                            messageFlash: true
                        });
                        let liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.durationSec, 4530, "HH:MM:SS 01:15:30 parses to 4530 seconds");
                        assertEqual(liveTimer.messageFlash, true, "Timer flash message flag stored");

                        GfxEngine.updateTimerConfig(timerCue.id, {
                            mode: "startToEnd",
                            startTime: "14:00",
                            endTime: "14:45"
                        });
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.mode, "startToEnd", "Timer switches to startToEnd mode");
                        assertEqual(liveTimer.durationSec, 2700, "startToEnd 14:00->14:45 computes 2700s gap");

                        GfxEngine.updateTimerConfig(timerCue.id, {
                            mode: "countdown",
                            durationHms: "00:05:00",
                            remainingSec: -12,
                            allowOvertime: true
                        });
                        ViewGfx.setSelectedCueId(timerCue.id);
                        GfxEngine.previewCue(timerCue.id);
                        ViewGfx.render(stage);
                        assert(GfxEngine.renderCueHtml(timerCue).html.includes("-00:12"), "Overtime -12s renders as -00:12 on cue output");
                        GfxEngine.timerAdjustSec(timerCue.id, 60);
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.remainingSec, 48, "timerAdjustSec +60s nudges -12s to +48s");

                        // 2b. Timer Mode dropdown swaps inspector fields immediately & Wall Clock hides progress bar
                        stage.querySelector('[data-gfx-workflow="configure"]')?.click();
                        stage.querySelector('[data-gfx-config-tab="timer"]')?.click();
                        const modeSel = stage.querySelector("#selGfxTimerMode");
                        assert(!!modeSel, "Timer mode selector rendered");
                        modeSel.value = "startToEnd";
                        modeSel.dispatchEvent(new Event("change", { bubbles: true }));
                        assert(!!stage.querySelector("#inpGfxTimerStart") && !!stage.querySelector("#inpGfxTimerEnd"), "Switching to startToEnd renders Start/End inputs");
                        assert(!!stage.querySelector("#inpGfxTimerHms"), "Timing panel keeps duration available alongside scheduled times");
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assert(liveTimer.durationSec > 0, "startToEnd initializes non-zero Computed Gap");

                        stage.querySelector("#selGfxTimerMode").value = "clock";
                        stage.querySelector("#selGfxTimerMode").dispatchEvent(new Event("change", { bubbles: true }));
                        assert(!stage.querySelector("[data-gfx-runtime]"), "CONFIGURE does not expose Operate runtime transport");

                        // Switch back to countdown before message workflow checks
                        stage.querySelector("#selGfxTimerMode").value = "countdown";
                        stage.querySelector("#selGfxTimerMode").dispatchEvent(new Event("change", { bubbles: true }));
                        assert(GfxEngine.renderCueHtml(timerCue).html.includes("gfx-timer-progress"), "Countdown output restores progress bar");

                        // 2c. Explicit Speaker Message Push/Hide/Replace workflow
                        const msgInp = stage.querySelector("#inpGfxTimerMsg");
                        assert(!!msgInp, "Speaker message draft input rendered");
                        msgInp.value = "Wrap up NOW";
                        msgInp.dispatchEvent(new Event("input", { bubbles: true }));
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.message, "Wrap up NOW", "Typing updates speaker message draft");
                        assertEqual(liveTimer.messageVisible, false, "Typing does NOT auto-show speaker message on screen");
                        ViewGfx.render(stage);
                        assert(GfxEngine.renderCueHtml(timerCue).html.includes('style="display:none;"'), "Output keeps unpushed draft message hidden");

                        stage.querySelector("#btnGfxTimerMsgPush")?.click();
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.messageVisible, true, "Push to Screen shows speaker message");
                        const pushedHtml = GfxEngine.renderCueHtml(timerCue).html;
                        assert(pushedHtml.includes("Wrap up NOW"), "Pushed speaker message renders in live output");

                        GfxEngine.updateTimerConfig(timerCue.id, { messageReplace: true });
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.messageReplace, true, "Replace Timer toggle saved");
                        const replacedHtml = GfxEngine.renderCueHtml(timerCue).html;
                        assert(replacedHtml.includes("is-replace"), "Replace Timer adds .is-replace styling");

                        GfxEngine.setTimerMessageLive(timerCue.id, false);
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assertEqual(liveTimer.messageVisible, false, "Hide from Screen removes message from screen");
                        assertEqual(stage.querySelector("#inpGfxTimerMsg")?.value, "Wrap up NOW", "Hiding message preserves draft input text");

                        // 2d. Unified AtemActions / OSC / Studio Summary GFX integration + 1Hz tick publishing
                        const gfxTakeRes = AtemActions.dispatch({ type: "gfx.take", cueId: timerCue.id });
                        assert(gfxTakeRes.ok, "AtemActions dispatches gfx.take cleanly");
                        const oscOutCueRes = AtemActions.dispatchOsc("/atem/gfx/out", [timerCue.id]);
                        assert(oscOutCueRes.ok && !AtemBridge.buildStudioSummary().gfx.cues.some(c => c.id === timerCue.id && c.onAir), "OSC /atem/gfx/out <cueId> clears matching slot");
                        const oscTog1 = AtemActions.dispatchOsc("/atem/gfx/toggle", [timerCue.id]);
                        assert(oscTog1.ok && AtemBridge.buildStudioSummary().gfx.cues.some(c => c.id === timerCue.id && c.onAir), "OSC /atem/gfx/toggle takes cue On Air");
                        const oscTimerTog1 = AtemActions.dispatchOsc("/atem/gfx/timer/toggle", [timerCue.id]);
                        assert(oscTimerTog1.ok && GfxEngine.ensureGfxState().timers[timerCue.id].running, "OSC /atem/gfx/timer/toggle starts timer");
                        const oscTimerTog2 = AtemActions.dispatchOsc("/atem/gfx/timer/toggle", [timerCue.id]);
                        assert(oscTimerTog2.ok && !GfxEngine.ensureGfxState().timers[timerCue.id].running, "OSC /atem/gfx/timer/toggle pauses running timer");

                        const oscMsgRes = AtemActions.dispatchOsc("/atem/gfx/timer/message", [timerCue.id, "5 Min Left", 1, 0, 1]);
                        assert(oscMsgRes.ok, "OSC /atem/gfx/timer/message pushes speaker message");
                        liveTimer = GfxEngine.ensureGfxState().timers[timerCue.id];
                        assert(liveTimer.messageVisible && liveTimer.liveMessage === "5 Min Left" && liveTimer.messageFlash, "OSC timer message sets liveMessage & flash");
                        const summaryGfx = AtemBridge.buildStudioSummary().gfx;
                        assert(summaryGfx && Array.isArray(summaryGfx.cues) && summaryGfx.cues.some(c => c.id === timerCue.id && c.onAir), "Studio summary exposes GFX cues and On Air status");

                        // Verify 1Hz timer tick (gfxTick) publishes studioState over bridge
                        const tickSent = [];
                        AtemBridge._attachMockTransport({ readyState: 1, send: (raw) => tickSent.push(JSON.parse(raw)) }, { connected: true });
                        try {
                            GfxEngine.timerStart(timerCue.id);
                            await new Promise(r => setTimeout(r, 140));
                            tickSent.length = 0; // clear initial timerStart publish
                            await new Promise(r => setTimeout(r, 1150));
                            assert(tickSent.some(m => m.cmd === "publishStudioState"), "1Hz gfxTick publishes studioState to bridge for live timer feedback");
                        } finally {
                            GfxEngine.timerPause(timerCue.id);
                            AtemBridge._detachMockTransport();
                        }

                        const oscTog2 = AtemActions.dispatchOsc("/atem/gfx/toggle", [timerCue.id]);
                        assert(oscTog2.ok && !AtemBridge.buildStudioSummary().gfx.cues.some(c => c.id === timerCue.id && c.onAir), "OSC /atem/gfx/toggle second call takes cue Off Air");
                        const oscOutRes = AtemActions.dispatchOsc("/atem/gfx/outall");
                        assert(oscOutRes.ok && !AtemBridge.buildStudioSummary().gfx.cues.some(c => c.onAir), "OSC /atem/gfx/outall clears live GFX slots");

                        // 3. Custom Visual Designer & HTML/CSS toggle (with <script> stripping)
                        const customTpl = GfxEngine.addCustomTemplate({
                            name: "Stage Test Badge",
                            kind: "visual",
                            elements: [
                                { id: "el-shape", kind: "shape", x: 10, y: 70, w: 35, h: 16, bg: "#1e293b", radius: 10 },
                                { id: "el-txt", kind: "text", x: 12, y: 74, w: 30, h: 8, text: "{{speaker}}", color: "#ffffff", fontSize: 28 },
                                { id: "el-tmr", kind: "timer", x: 65, y: 8, w: 20, h: 10 }
                            ]
                        });
                        assert(!!customTpl && Array.isArray(customTpl.fields), "Custom visual template created with extracted fields");
                        assert(customTpl.fields.some((f) => f.key === "speaker"), "Template auto-extracts {{speaker}} token field");
                        assertEqual(customTpl.hasTimer, true, "Custom template auto-detects timer element");

                        ViewGfx.openDesigner(customTpl.id, stage);
                        assert(!!stage.querySelector("#btnDesNewVisual"), "Designer mounts with + Visual button");
                        assert(!!stage.querySelector('[data-des-addel="shape"]'), "Designer mounts Shape add tool");
                        stage.querySelector('[data-des-addel="shape"]')?.click();
                        const converted = GfxEngine.convertCustomTemplateToHtml(customTpl.id);
                        assert(converted?.kind === "html", "convertCustomTemplateToHtml switches visual design to HTML/CSS mode");
                        GfxEngine.updateCustomTemplate(customTpl.id, {
                            html: `${converted.html || ""}<script>window.__xss = true;</script>`
                        });
                        const customCue = GfxEngine.addCue(customTpl.id, { fields: { speaker: "Alice" } });
                        ViewGfx.setSelectedCueId(customCue.id);
                        GfxEngine.previewCue(customCue.id);
                        ViewGfx.openDesigner(customTpl.id, stage);
                        assert(!!stage.querySelector("#txtDesHtml") && !!stage.querySelector("#txtDesCss"), "HTML & CSS designer editors render for converted template");
                        const returnBtn = stage.querySelector("#btnGfxDesignerToggle");
                        returnBtn?.click();
                        assert(!stage.innerHTML.includes("<script>window.__xss"), "Custom template strips <script> tags during preview render");
                        assert(stage.textContent.includes("Alice"), "Custom template interpolates {{speaker}} field");

                        GfxEngine.deleteCue(customCue.id);
                        GfxEngine.deleteCue(timerCue.id);
                        GfxEngine.deleteCustomTemplate(customTpl.id);
                        document.getElementById("gfxModalHost")?.remove();
                    }
                },
                {
                    name: "GFX Milestone 3: Switcher GFX Panel, Remote GFX Tab, Macro GFX Steps (XML pure) & Template Pack Import/Export",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        if (typeof createDefaultGfxState === "function") state.gfx = createDefaultGfxState();
                        GfxEngine.outAll();
                        const stage = getStage();

                        // 1. Switcher Console Broadcast GFX Panel
                        ViewSwitcher.render(stage);
                        stage.querySelector("#btnSwLayout")?.click();
                        const gfxChk = stage.querySelector('[data-vis-blk="gfx"]');
                        assert(!!gfxChk, "Switcher Customize Layout shows Broadcast GFX panel toggle");
                        gfxChk.click();
                        const gfxBlock = stage.querySelector('[data-block-id="gfx"]');
                        assert(!!gfxBlock, "Switcher mounts Broadcast GFX panel");

                        const takeBtn = gfxBlock.querySelector('[data-sw-gfx-take="cue_l3_1"]');
                        assert(!!takeBtn, "Switcher GFX panel renders Take button for cue_l3_1");
                        takeBtn.click();
                        assertEqual(GfxEngine.getSlot("program", "main").state, "on", "Switcher GFX Take puts cue_l3_1 On Air");
                        assertEqual(GfxEngine.getSlot("program", "main").onAirCueId, "cue_l3_1", "Program main slot tracks cue_l3_1");

                        const timerTog = gfxBlock.querySelector('[data-sw-gfx-ttoggle="cue_timer_1"]');
                        assert(!!timerTog, "Switcher GFX panel renders timer Start/Pause button for cue_timer_1");
                        timerTog.click();
                        assertEqual(GfxEngine.ensureGfxState().timers.cue_timer_1.running, true, "Switcher GFX panel starts speaker timer");
                        GfxEngine.timerPause("cue_timer_1");

                        ViewSwitcher.render(stage);
                        stage.querySelector('[data-block-id="gfx"] [data-sw-gfx-outall]')?.click();
                        assertEqual(GfxEngine.getSlot("program", "main").state, "off", "Switcher GFX OUT ALL clears live GFX");

                        // 2. Touch Remote (remote.html) GFX Tab
                        await GfxEngine.takeCue("cue_l3_1", { skipMediaPool: true });
                        const summary = AtemBridge.buildStudioSummary();
                        assert(summary.gfx && summary.gfx.cues.some(c => c.id === "cue_l3_1" && c.onAir && c.outputName), "Studio summary enriches GFX cues with outputName, summary & timer");

                        const iframe = document.createElement("iframe");
                        iframe.src = "remote.html";
                        iframe.style.cssText = "position:fixed;left:-2000px;top:0;width:1024px;height:768px;border:0;";
                        document.body.appendChild(iframe);
                        try {
                            await new Promise((resolve, reject) => {
                                const t = setTimeout(() => reject(new Error("remote.html iframe load timeout")), 5000);
                                iframe.onload = () => { clearTimeout(t); resolve(); };
                                iframe.onerror = () => { clearTimeout(t); reject(new Error("remote.html iframe failed")); };
                            });
                            const rw = iframe.contentWindow;
                            const rd = iframe.contentDocument;
                            const emitted = [];
                            rw.__ATEM_REMOTE_ON_ACTION__ = (a) => emitted.push(a);
                            rw.__ATEM_REMOTE__.applyStudioState(summary);
                            rw.__ATEM_REMOTE__.setTab("gfx");

                            assert(!!rd.querySelector('#remTabs [data-tab="gfx"]'), "Touch Remote includes GFX navigation tab");
                            assert(!!rd.querySelector('[data-rem-gfxcue="cue_timer_1"]'), "Remote GFX tab renders cue cards");
                            rd.querySelector('[data-rem-gfx-step="cue_l3_1:1"]')?.click();
                            assertEqual(emitted[emitted.length - 1]?.type, "gfx.stageRow", "Remote Next stages a valid record instead of taking immediately");
                            const remMsgInp = rd.querySelector('[data-rem-gfx-msg="cue_timer_1"]');
                            assert(!!remMsgInp, "Remote GFX tab renders speaker message draft field");
                            remMsgInp.focus();
                            remMsgInp.value = "Wrap Soon";
                            remMsgInp.dispatchEvent(new rw.Event("input", { bubbles: true }));

                            // Simulate 1Hz studioState timer update while user is actively typing in remote message input
                            const tickSummary = JSON.parse(JSON.stringify(summary));
                            const tCue = tickSummary.gfx.cues.find(c => c.id === "cue_timer_1");
                            if (tCue?.timer) tCue.timer.display = "04:19";
                            rw.__ATEM_REMOTE__.applyStudioState(tickSummary);
                            assertEqual(rd.activeElement, remMsgInp, "1Hz studioState update preserves focus on remote message input");
                            assertEqual(rd.querySelector('[data-rem-gfx-tdisp="cue_timer_1"]')?.textContent, "04:19", "1Hz studioState patches remote timer readout in place");

                            rd.querySelector('[data-rem-gfx-msgpush="cue_timer_1"]')?.click();
                            const lastMsgAct = emitted[emitted.length - 1];
                            assertEqual(lastMsgAct?.type, "gfx.timerMessage", "Remote Push emits gfx.timerMessage action");
                            assertEqual(lastMsgAct?.message, "Wrap Soon", "Remote gfx.timerMessage carries typed speaker text");

                            rd.querySelector("#btnRemGfxOutAll")?.click();
                            assertEqual(emitted[emitted.length - 1]?.type, "gfx.outAll", "Remote OUT ALL emits gfx.outAll");
                        } finally {
                            iframe.remove();
                        }
                        GfxEngine.outAll();

                        // 3. Macro Integration & ATEM XML Purity
                        MacroEngine.ensureMacroPool();
                        const slot = 12;
                        MacroEngine.createBlankMacro(slot, "GFX + Cam Macro");
                        MacroEngine.insertPresetStep(slot, -1, "meProgram", { meIndex: 0, source: "input2" });
                        MacroEngine.insertPresetStep(slot, 0, "gfxTake", { cueId: "cue_l3_1" });
                        MacroEngine.insertPresetStep(slot, 1, "gfxTimerMessage", { cueId: "cue_timer_1", visible: true, message: "Time Up", replace: true });

                        const mac = state.macros[slot];
                        assertEqual(MacroEngine.classifyMacroImpact(mac).kind, "live", "GFX macro classifies as LIVE");
                        assert(MacroEngine.getTouchedBuses(mac).includes("GFX"), "getTouchedBuses includes GFX");
                        assert(MacroEngine.formatOpDescription(mac.ops[1]).includes("GFX Take"), "formatOpDescription formats GfxTake cleanly");

                        const xmlOut = MacroEngine.compileMacrosXml([slot]);
                        assert(xmlOut.includes("ProgramInput") && !xmlOut.includes("GfxTake") && !xmlOut.includes("GfxTimerMessage"), "compileMacrosXml strips studio GFX ops to preserve Blackmagic XML purity");

                        // Sandbox playback must NOT touch live GFX slots
                        GfxEngine.outAll();
                        await MacroPlayer.playMacro(slot, { mode: "sandbox", speed: 0 });
                        assertEqual(GfxEngine.getSlot("program", "main").state, "off", "Sandbox macro execution leaves live GFX untouched");
                        MacroPlayer.restorePrePlayState();

                        // Live playback executes GFX Take & Timer Message
                        await MacroPlayer.playMacro(slot, { mode: "live", speed: 0 });
                        assertEqual(GfxEngine.getSlot("program", "main").state, "on", "Live macro executes GfxTake onto Program slot");
                        const macTimer = GfxEngine.ensureGfxState().timers.cue_timer_1;
                        assert(macTimer.messageVisible && macTimer.liveMessage === "Time Up" && macTimer.messageReplace, "Live macro executes GfxTimerMessage onto speaker timer");
                        GfxEngine.outAll();
                        MacroEngine.deleteMacro(slot);

                        // 4. Custom GFX Template Pack Import / Export
                        const packSrc = GfxEngine.addCustomTemplate({
                            name: "Exportable Bug",
                            kind: "visual",
                            elements: [
                                { id: "e1", kind: "text", fieldKey: "tag", text: "{{tag}}", x: 5, y: 5, w: 20, h: 6 },
                                { id: "e2", kind: "timer", x: 5, y: 12, w: 20, h: 8 }
                            ]
                        });
                        const exportedPack = GfxEngine.exportCustomTemplatesJson(packSrc.id);
                        assertEqual(exportedPack.format, "atem-prog-gfx-pack", "Exported pack has atem-prog-gfx-pack format header");
                        assertEqual(exportedPack.templates.length, 1, "Exported single selected template cleanly");

                        const importRes = GfxEngine.importCustomTemplatesJson(JSON.stringify(exportedPack));
                        assert(importRes.ok && importRes.count === 1, "importCustomTemplatesJson imports exported pack JSON");
                        const importedTpl = importRes.templates[0];
                        assert(importedTpl.id !== packSrc.id, "Imported template gets collision-free ID");
                        assertEqual(importedTpl.hasTimer, true, "Imported template retains auto-detected timer flag");
                        assert(importedTpl.fields.some(f => f.key === "tag"), "Imported template retains extracted fields");

                        ViewGfx.openDesigner(importedTpl.id, stage);
                        assert(!!stage.querySelector("#btnDesExportPack") && !!stage.querySelector("#inpDesImportPack"), "Designer mounts Export & Import pack buttons");
                        stage.querySelector("#btnGfxDesignerToggle")?.click();

                        GfxEngine.deleteCustomTemplate(packSrc.id);
                        GfxEngine.deleteCustomTemplate(importedTpl.id);
                    }
                }
            ]
        },
        {
            name: "21. UI E2E: Run-of-Show Cue Stack — Engine, Action Builder, Switcher Panel, OSC & Touch Remote",
            tests: [
                {
                    name: "Cue Stack CRUD, GO transport with wait/auto-advance, OSC, History/Portable persistence, Switcher & Remote",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        if (typeof createDefaultGfxState === "function") state.gfx = createDefaultGfxState();
                        if (typeof createDefaultCueStackState === "function") state.cueStack = createDefaultCueStackState();
                        GfxEngine.outAll();
                        assert(typeof CueStackEngine !== "undefined" && typeof ViewCueStack !== "undefined", "CueStackEngine & ViewCueStack exposed globally");

                        const cs0 = CueStackEngine.ensureState();
                        assertEqual(cs0.cues.length, 3, "Default cue stack initializes 3 starter cues");
                        assertEqual(cs0.activeIndex, -1, "Starts with activeIndex=-1");
                        assertEqual(cs0.standbyIndex, 0, "Starts armed on Cue 1");

                        // 1. Fire Cue 1 via go() -> updates Switcher PGM, takes GFX overlay, advances standby to index 1
                        const go1 = await CueStackEngine.go();
                        assert(go1.ok && go1.firedIndex === 0, "GO fires standby cue 0");
                        assertEqual(state.workspaces[0].data.source, "input1", "Cue 1 switches M/E 1 PGM to input1");
                        assertEqual(GfxEngine.getSlot("program", "main").onAirCueId, "cue_agenda_1", "Cue 1 takes Upcoming Session overlay");
                        assertEqual(cs0.activeIndex, 0, "Active index moves to 0");
                        assertEqual(cs0.standbyIndex, 1, "Auto-advance arms Cue 2");

                        // 2. Capture Current Look & add cue.wait action + verify async GO execution
                        await CueStackEngine.go(); // Fires Cue 2 (PGM input2 + cue_l3_1 + timerStart)
                        assertEqual(state.workspaces[0].data.source, "input2", "Cue 2 switches M/E 1 PGM to input2");
                        GfxEngine.timerPause("cue_timer_1");

                        const snapCue = CueStackEngine.captureCurrentStateAsCue("Captured Look");
                        assert(!!snapCue && snapCue.actions.some(a => a.type === "me.setProgram" && a.source === "input2"), "captureCurrentStateAsCue captures live PGM & GFX");
                        CueStackEngine.addCueAction(snapCue.id, { type: "cue.wait", ms: 20 });
                        CueStackEngine.addCueAction(snapCue.id, { type: "me.setProgram", me: 0, source: "input3" });
                        const waitRes = await CueStackEngine.fireCue(snapCue.id);
                        assert(waitRes.ok && waitRes.results.some(r => r.type === "cue.wait"), "fireCue awaits cue.wait delay cleanly");
                        assertEqual(state.workspaces[0].data.source, "input3", "Post-wait action executes onto M/E 1 PGM");

                        // 3. Reorder, duplicate, export/import & delete
                        const dupCue = CueStackEngine.duplicateCue(snapCue.id);
                        assert(!!dupCue && dupCue.id !== snapCue.id, "duplicateCue clones with distinct ID");
                        const exported = CueStackEngine.exportJson();
                        assertEqual(exported.format, "atem-prog-cuestack", "exportJson writes format header");
                        CueStackEngine.deleteCue(dupCue.id);
                        assert(!CueStackEngine.getCue(dupCue.id), "deleteCue removes cue cleanly");

                        const impRes = CueStackEngine.importJson(JSON.stringify(exported), { replace: true });
                        assert(impRes.ok && impRes.count === exported.cues.length, "importJson round-trips Cue Stack");

                        // 4. Unified AtemActions & OSC routing
                        CueStackEngine.resetShow();
                        assertEqual(CueStackEngine.getState().activeIndex, -1, "resetShow clears activeIndex");
                        assertEqual(CueStackEngine.getState().standbyIndex, 0, "resetShow arms Cue 1");
                        assert(AtemActions.dispatchOsc("/atem/cuestack/next").ok, "OSC /atem/cuestack/next succeeds");
                        assertEqual(CueStackEngine.getState().standbyIndex, 1, "OSC next advances standby");
                        assert(AtemActions.dispatchOsc("/atem/cuestack/prev").ok, "OSC /atem/cuestack/prev succeeds");
                        assertEqual(CueStackEngine.getState().standbyIndex, 0, "OSC prev rewinds standby");
                        assert(AtemActions.dispatchOsc("/atem/cuestack/standby", [3]).ok, "OSC standby 3 arms 3rd cue");
                        assertEqual(CueStackEngine.getState().standbyIndex, 2, "1-based OSC standby maps to index 2");
                        assert(AtemActions.dispatchOsc("/atem/cuestack/fire", [1]).ok, "OSC fire 1 executes Cue 1");
                        assertEqual(CueStackEngine.getState().activeIndex, 0, "OSC fire 1 updates activeIndex");

                        // 5. HistoryManager & Portable Show File preservation
                        HistoryManager.checkpoint();
                        const titleBefore = CueStackEngine.getCue("ros_1").title;
                        CueStackEngine.updateCue("ros_1", { title: "Edited Keynote Hold" });
                        HistoryManager.undo();
                        assertEqual(CueStackEngine.getCue("ros_1").title, titleBefore, "History undo restores Cue Stack state");
                        HistoryManager.redo();
                        assertEqual(CueStackEngine.getCue("ros_1").title, "Edited Keynote Hold", "History redo restores edited Cue Stack");

                        const compact = JSON.parse(HistoryManager.captureCompactState());
                        assert(!!compact.cueStack && Array.isArray(compact.cueStack.cues), "Portable snapshot captures cueStack");

                        // 6. Cue Stack Studio DOM View & Action Builder
                        const stage = getStage();
                        ViewCueStack.render(stage);
                        assert(!!stage.querySelector("#btnCsGo") && !!stage.querySelector(".cs-list"), "ViewCueStack renders transport bar & cue rundown");
                        stage.querySelector("#selCsAddAction").value = "dsk.auto";
                        const selCue = CueStackEngine.getCue(ViewCueStack.getSelectedCueId());
                        const beforeActLen = selCue.actions.length;
                        stage.querySelector("#btnCsAddAction").click();
                        assertEqual(selCue.actions.length, beforeActLen + 1, "Inspector + Add appends selected action to cue");

                        // 7. Switcher Console Cue Stack Panel
                        ViewSwitcher.render(stage);
                        stage.querySelector("#btnSwLayout")?.click();
                        const csChk = stage.querySelector('[data-vis-blk="cueStack"]');
                        assert(!!csChk, "Switcher Customize Layout includes Run-of-Show Cue Stack panel toggle");
                        csChk.click();
                        const csPanel = stage.querySelector('[data-block-id="cueStack"]');
                        assert(!!csPanel && !!csPanel.querySelector("[data-sw-cs-go]"), "Switcher mounts Cue Stack panel with GO button");
                        CueStackEngine.resetShow();
                        csPanel.querySelector("[data-sw-cs-go]").click();
                        assertEqual(CueStackEngine.getState().activeIndex, 0, "Switcher Cue Stack GO triggers cue 1");

                        // 8. Touch Remote (remote.html) Cues Tab
                        const summary = AtemBridge.buildStudioSummary();
                        assert(summary.cueStack && summary.cueStack.cues.length > 0, "buildStudioSummary exposes cueStack state");
                        const iframe = document.createElement("iframe");
                        iframe.src = "remote.html";
                        iframe.style.cssText = "position:fixed;left:-2000px;top:0;width:1024px;height:768px;border:0;";
                        document.body.appendChild(iframe);
                        try {
                            await new Promise((resolve, reject) => {
                                const t = setTimeout(() => reject(new Error("remote.html iframe load timeout")), 5000);
                                iframe.onload = () => { clearTimeout(t); resolve(); };
                                iframe.onerror = () => { clearTimeout(t); reject(new Error("remote.html iframe failed")); };
                            });
                            const rw = iframe.contentWindow;
                            const rd = iframe.contentDocument;
                            const emitted = [];
                            rw.__ATEM_REMOTE_ON_ACTION__ = (a) => emitted.push(a);
                            rw.__ATEM_REMOTE__.applyStudioState(summary);
                            rw.__ATEM_REMOTE__.setTab("cuestack");

                            assert(!!rd.querySelector('#remTabs [data-tab="cuestack"]'), "Touch Remote includes Cues tab");
                            assert(!!rd.querySelector("#btnRemCsGo"), "Touch Remote Cues tab renders GO transport button");
                            rd.querySelector("#btnRemCsGo").click();
                            assertEqual(emitted[emitted.length - 1]?.type, "cuestack.go", "Remote GO button emits cuestack.go");
                        } finally {
                            iframe.remove();
                        }
                        GfxEngine.outAll();
                    }
                }
            ]
        },
        {
            name: "22. UI E2E: Basic Audio Mixer & 2-Way Hardware Audio Feedback",
            tests: [
                {
                    name: "AudioMixerEngine, ViewAudio strips, OSC control, History undo & 15Hz live meter feedback",
                    async fn() {
                        resetFreshProfile("ATEM Mini Extreme");
                        if (typeof createDefaultAudioState === "function") state.audio = createDefaultAudioState();
                        assert(typeof AudioMixerEngine !== "undefined" && typeof ViewAudio !== "undefined", "AudioMixerEngine & ViewAudio exposed globally");

                        const stage = getStage();
                        ViewAudio.render(stage);
                        assert(stage.querySelectorAll("[data-aud-ch]").length >= 4, "ViewAudio renders channel strips");
                        assert(!!stage.querySelector("[data-aud-master]"), "ViewAudio renders Master Out strip");

                        // 1. Outbound controls over mock hardware transport
                        const sent = [];
                        AtemBridge._attachMockTransport({ readyState: 1, send: (raw) => sent.push(JSON.parse(raw)) }, { connected: true, liveSync: true });
                        try {
                            stage.querySelector('[data-aud-mix-ch="1"][data-aud-mix-opt="on"]')?.click();
                            assertEqual(AudioMixerEngine.resolveChannel("1").mixOption, "on", "Clicking ON sets channel 1 mixOption to on");
                            assert(sent.some(m => m.cmd === "setAudioChannel" && m.channelId === 1 && m.mixOption === "on"), "Live sync emits setAudioChannel mixOption");

                            const fader = stage.querySelector('[data-aud-fader="1"]');
                            fader.value = "-6";
                            fader.dispatchEvent(new Event("input", { bubbles: true }));
                            assertEqual(AudioMixerEngine.resolveChannel("1").gainDb, -6, "Moving fader updates channel gainDb");
                            assert(sent.some(m => m.cmd === "setAudioChannel" && m.channelId === 1 && m.gainDb === -6), "Moving fader emits throttled setAudioChannel gainDb");

                            // 2. Unified AtemActions / OSC control
                            assert(AtemActions.dispatchOsc("/atem/audio/channel/2/mix", ["afv"]).ok, "OSC /atem/audio/channel/2/mix succeeds");
                            assertEqual(AudioMixerEngine.resolveChannel("2").mixOption, "afv", "OSC updates channel 2 to AFV");
                            assert(AtemActions.dispatchOsc("/atem/audio/master/gain", [-3.5]).ok, "OSC /atem/audio/master/gain succeeds");
                            assertEqual(state.audio.master.gainDb, -3.5, "OSC updates Master gainDb");
                            assert(AtemActions.dispatchOsc("/atem/audio/master/ftb", [1]).ok, "OSC /atem/audio/master/ftb succeeds");
                            assertEqual(state.audio.master.followFadeToBlack, true, "OSC enables Master Follow FTB");

                            // 3. Inbound Hardware Snapshot & Live VU Meters
                            AtemBridge.applyHardwareSnapshot({
                                product: "ATEM Mini Extreme",
                                videoMode: 13,
                                mixEffects: [],
                                auxilliaries: [],
                                downstreamKeyers: [],
                                audio: {
                                    system: "fairlight",
                                    master: { gainDb: -1.5, followFadeToBlack: false },
                                    channels: [
                                        { id: 1, key: "1", sourceId: "-65280", gainDb: -4, balance: 0, mixOption: "on" },
                                        { id: 3, key: "3", sourceId: "-65280", gainDb: -12, balance: 5, mixOption: "afv" }
                                    ]
                                }
                            }, { fullPull: true });
                            assertEqual(state.audio._hardwareSynced, true, "Inbound hardware audio snapshot marks _hardwareSynced");
                            assertEqual(AudioMixerEngine.resolveChannel("3").gainDb, -12, "Inbound hardware snapshot syncs channel 3 gainDb");

                            ViewAudio.render(stage);
                            AtemBridge._handleMockMessage({
                                type: "audioLevels",
                                master: { leftDb: -6, rightDb: -12, leftPeakDb: -3, rightPeakDb: -6 },
                                channels: { "3": { leftDb: -10, rightDb: -15, leftPeakDb: -5, rightPeakDb: -8 } }
                            });
                            const mHeight = stage.querySelector("[data-aud-master-l]")?.style.height || "0%";
                            const cHeight = stage.querySelector('[data-aud-meter-l="3"]')?.style.height || "0%";
                            assert(parseFloat(mHeight) > 50, "Inbound audioLevels updates Master VU bar height in place");
                            assert(parseFloat(cHeight) > 40, "Inbound audioLevels updates Channel 3 VU bar height in place");

                            stage.querySelector("#btnAudioResetPeaks")?.click();
                            assertEqual(state.audio.master.leftPeakDb, -100, "Reset Peaks clears Master peak hold");
                            assert(sent.some(m => m.cmd === "resetAudioPeaks"), "Reset Peaks dispatches resetAudioPeaks to bridge");

                            // 4. Undo/Redo + Companion Feedback Summary
                            const summary = AtemBridge.buildStudioSummary();
                            assert(summary.audio && summary.audio.channels.length >= 2, "buildStudioSummary exposes compact audio channels");

                            HistoryManager.checkpoint();
                            AudioMixerEngine.setChannelMixOption("3", "off");
                            HistoryManager.undo();
                            assertEqual(AudioMixerEngine.resolveChannel("3").mixOption, "afv", "History undo restores channel mixOption");
                        } finally {
                            AtemBridge._detachMockTransport();
                        }
                    }
                },
                {
                    name: "Batch 4 regressions: split-stereo audio, GFX scale/bake UI gating, empty macro slot, CueStack Aux & ISO guard",
                    fn() {
                        const stage = getStage();

                        // 1. Split-stereo Fairlight key with colon ("1301:-65279") ON button works cleanly
                        resetFreshProfile("ATEM Mini Extreme");
                        AudioMixerEngine.ensureState();
                        state.audio.channels["1301:-65279"] = {
                            id: 1301, key: "1301:-65279", sourceId: "-65279",
                            label: "Cam 1 L", gainDb: 0, balance: 0, mixOption: "off",
                            leftDb: -100, rightDb: -100, leftPeakDb: -100, rightPeakDb: -100
                        };
                        ViewAudio.render(stage);
                        stage.querySelector('[data-aud-mix-ch="1301:-65279"][data-aud-mix-opt="on"]')?.click();
                        assertEqual(state.audio.channels["1301:-65279"].mixOption, "on", "Split-stereo Fairlight channel ON button works with colon in key");

                        // 2. GFX Scale slider shows "100%" (not "1.00") & Bake List disabled for dynamic-only ticker-crawl
                        if (typeof createDefaultGfxState === "function") state.gfx = createDefaultGfxState();
                        const l3 = state.gfx.cues[0];
                        ViewGfx.setSelectedCueId(l3.id);
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();
                        const scaleControl = stage.querySelector("#rngGfxScale");
                        assertEqual(scaleControl?.value, "1", "GFX DESIGN scale control uses normalized 100% value");

                        const tickerCue = GfxEngine.addCue("ticker-crawl", { name: "Live Ticker" });
                        ViewGfx.setSelectedCueId(tickerCue.id);
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="outputs"]')?.click();
                        const bakeBtn = stage.querySelector("#btnGfxBakeOutput");
                        assert(!!bakeBtn && bakeBtn.disabled === true, "Dynamic-only ticker-crawl disables task-specific pre-render action");

                        // 3. ViewMacros allows selecting empty slots when Show Empty checked & protects Slot 1 when pool is full
                        resetFreshProfile("ATEM Mini Pro");
                        state.macros = new Array(100).fill(null);
                        MacroEngine.createBlankMacro(0, "First Macro");
                        ViewMacros.render(stage);
                        stage.querySelector("#macShowEmpty")?.click();
                        stage.querySelector('[data-mslot="2"]')?.click();
                        assert(!!stage.querySelector("#btnMacCreateInSlot"), "Clicking empty macro slot 3 preserves empty slot selection instead of snapping back");

                        state.macros = Array.from({ length: 100 }, (_, i) => ({ index: i, name: `M${i + 1}`, description: "", hotkey: "", ops: [] }));
                        ViewMacros.render(stage);
                        stage.querySelector("#btnMacNew")?.click();
                        assertEqual(state.macros[0].name, "M1", "+ Blank Macro does not overwrite Macro #1 when all 100 slots are full");

                        // 4. CueStack Aux default uses valid "me1" and Aux dropdown offers "me1"
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        const csCue = CueStackEngine.addCue({
                            number: "88",
                            title: "Aux Valid Test",
                            actions: [{ type: "aux.setSource", aux: 1, source: "me1" }]
                        });
                        CueStackEngine.standby(csCue.id);
                        ViewCueStack.render(stage);
                        stage.querySelector(`[data-cs-row="${csCue.id}"]`)?.click();
                        const auxSrcOpt = stage.querySelector('[data-cs-act-param="0:source:str"] option[value="me1"]');
                        assert(!!auxSrcOpt, "CueStack Aux Route dropdown includes valid me1 source");
                        CueStackEngine.deleteCue(csCue.id);

                        // 5. Stream/Rec Drawer disables ISO recording checkbox on non-ISO ATEM Mini Pro
                        resetFreshProfile("ATEM Mini Pro");
                        OverlaysUI.openStreamRecDrawer();
                        assertEqual(document.getElementById("chkOvrRecISO")?.disabled, true, "Non-ISO ATEM Mini Pro disables Record ISO checkbox");
                        OverlaysUI.close();
                    }
                }
            ]
        },
        {
            name: "23. UI E2E: GFX Studio Design, Configure & Operate workflows",
            tests: [
                {
                    name: "Mode switching, dynamic renderer gating, linked staging/Take, timer isolation and control payloads",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        if (typeof createDefaultGfxState === "function") state.gfx = createDefaultGfxState();
                        const stage = getStage();
                        ViewGfx.render(stage);
                        assertEqual(stage.querySelectorAll("[data-gfx-workflow]").length, 4, "GFX exposes four top-level workspaces");
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();
                        assert(stage.querySelector('[data-gfx-workflow="design"]')?.classList.contains("active"), "DESIGN is the default GFX workflow");
                        assert(!!stage.querySelector(".gfx-design-layout #gfxStudioStageRoot"), "DESIGN is canvas-first");
                        assert(!stage.querySelector("[data-gfx-config-tab]") && !stage.querySelector("#btnGfxOutAll"), "DESIGN hides Configure and Operate controls");
                        stage.querySelector('[data-gfx-workflow="configure"]')?.click();
                        assert(stage.querySelector('[data-gfx-workflow="configure"]')?.classList.contains("active"), "CONFIGURE mode switches in place");
                        assert(!!stage.querySelector('[data-gfx-config-tab="data"]') && !!stage.querySelector(".gfx-data-table"), "CONFIGURE is data-first with ordered tables");
                        assert(!stage.querySelector('[data-gfx-config-tab="channel"]'), "CONFIGURE has no Channel & Output tab");
                        stage.querySelector('[data-gfx-config-tab="fields"]')?.click();
                        assert(!!stage.querySelector("[data-gfx-field-runtime]"), "Fields & Runtime is separate from visual properties");
                        assert(!stage.querySelector("#gfxStudioStageRoot") && !stage.querySelector("#btnGfxOutAll"), "CONFIGURE has no giant stage or live transport");
                        stage.querySelector('[data-gfx-workflow="outputs"]')?.click();
                        assert(!!stage.querySelector(".gfx-outputs-layout") && stage.querySelectorAll("[data-gfx-layer-renderer]").length > 0, "OUTPUTS is an independent output composer");
                        const firstLayer = GfxEngine.getOutputComposition("program").layers[0];
                        const moved = GfxEngine.moveOutputLayer("program", firstLayer.id, 1);
                        assert(moved || GfxEngine.getOutputComposition("program").layers.length < 2, "Output composition supports ordered layer move");
                        GfxEngine.updateOutputLayer("program", firstLayer.id, { visible: false });
                        GfxEngine.ensureGfxState();
                        assertEqual(GfxEngine.getOutputComposition("program").layers.find(layer => layer.id === firstLayer.id).visible, false, "Output layer visibility persists normalization");
                        assert(AtemActions.dispatch({ type: "gfx.outputLayerUpdate", outputId: "program", layerId: firstLayer.id, patch: { visible: true } }).ok, "Output layer API exposes dispatchable composition control");
                        stage.querySelector('[data-gfx-workflow="operate"]')?.click();
                        assert(!!stage.querySelector("#btnGfxOperateTake") && !!stage.querySelector(".gfx-console-transport") && !!stage.querySelector(".gfx-operate-monitor-strip"), "OPERATE exposes stable transport and compact Preview/Program");
                        assert(!stage.querySelector("[data-gfx-config-tab]") && !stage.querySelector("#gfxStudioStageFrame"), "OPERATE omits configuration tabs and giant old stage");
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();

                        const l3 = GfxEngine.getCue("cue_l3_1");
                        GfxEngine.ensureGfxState();
                        GfxEngine.updateChannel("main", { renderer: "atemMp" });
                        assert(GfxEngine.getCueCapabilities(l3).browserOnly, "Rows make a design browser-only");
                        assertEqual(GfxEngine.getEffectiveRenderer(l3), "webpage", "Dynamic browser-only capability overrides ATEM MP renderer");
                        const bug = GfxEngine.getCue("cue_bug_1");
                        GfxEngine.updateChannel("bug", { renderer: "atemMp" });
                        assertEqual(GfxEngine.getEffectiveRenderer(bug), "atemMp", "Fully static design can still use prerendered MP");

                        l3.fieldGroups.push({
                            id: "speaker-notes",
                            name: "Speaker Notes",
                            fields: [{ key: "speaker", label: "Speaker" }, { key: "notes", label: "Notes" }],
                            rows: [{ speaker: "Jordan Patel", notes: "Linked state" }],
                            requiredFields: ["speaker"],
                            optionalBlankMode: "retain",
                            stagedRowIndex: 0,
                            appliedRowIndex: 0
                        });
                        assert(GfxEngine.stageCueItem(l3.id, 1, "primary"), "Second complete primary record stages");
                        assert(GfxEngine.stageCueItem(l3.id, 0, "speaker-notes"), "Linked group record stages atomically");
                        await GfxEngine.takeCue(l3.id, { skipMediaPool: true });
                        assertEqual(l3.activeItemIndex, 1, "Take applies staged primary row");
                        assertEqual(l3.fields.speaker, "Jordan Patel", "Take applies linked fields in the same state");
                        assertEqual(l3.fieldGroups[0].stagedRowIndex, 0, "Take advances primary preview row");

                        const timerA = GfxEngine.getCue("cue_agenda_1");
                        const timerB = GfxEngine.getCue("cue_timer_1");
                        GfxEngine.timerStart(timerA.id);
                        assertEqual(GfxEngine.ensureGfxState().timers[timerA.id].running, true, "Selected timer starts");
                        assertEqual(GfxEngine.ensureGfxState().timers[timerB.id].running, false, "Different timer remains stopped");
                        GfxEngine.timerStop(timerA.id);

                        const primary = GfxEngine.getFieldGroups(l3)[0];
                        primary.rows.push({ title: "", subtitle: "Incomplete" });
                        assertEqual(GfxEngine.getGroupRowStatus(l3, primary.id, primary.rows.length - 1).hidden, true, "Required blank row is hidden from Operate");
                        const payload = GfxEngine.buildControlPayload("stageRow", l3, { fieldGroupId: primary.id, row: 0 });
                        assert(payload && payload.designInstanceId === l3.id && payload.fieldGroupId === primary.id && payload.row === 0, "Control payload uses stable serializable identifiers");
                        const summary = AtemBridge.buildStudioSummary().gfx;
                        assertEqual(summary.designInstances.find(id => id === l3.id), l3.id, "Remote summary exposes designInstance identity");
                        assert(summary.cues.find(c => c.id === l3.id).fieldGroups[0].rows[0].control.type === "gfx.stageRow", "Remote row summary includes dispatchable control payload");
                    }
                },
                {
                    name: "Focused GFX regressions: composition CRUD, custom entry/edit, stale controls, and output-aware transport",
                    async fn() {
                        resetFreshProfile("ATEM 2 M/E Constellation HD");
                        state.gfx = createDefaultGfxState();
                        const stage = getStage();
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();
                        stage.querySelector('[data-gfx-select="cue_bug_1"] strong')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
                        assertEqual(ViewGfx.getSelectedCueId(), "cue_bug_1", "Clicking a design label selects it through the nested button content");

                        const builtInCount = GfxEngine.ensureGfxState().customTemplates.length;
                        ViewGfx.render(stage);
                        stage.querySelector("#btnGfxEditSource")?.click();
                        assert(GfxEngine.ensureGfxState().customTemplates.length === builtInCount + 1, "Editing a built-in design creates a detached custom copy");
                        const detachedCue = GfxEngine.getCue("cue_bug_1");
                        assert(GfxEngine.getTemplate(detachedCue.templateId).kind, "Detached cue points at an editable custom source");
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="design"]')?.click();
                        stage.querySelector('[data-gfx-select="cue_bug_1"]')?.click();

                        // + Blank Visual is truly blank, and the visible object tools add real elements.
                        stage.querySelector("#btnGfxBlankDesign")?.click();
                        const blank = GfxEngine.ensureGfxState().customTemplates.at(-1);
                        assert(blank && blank.elements.length === 0, "Blank Visual creates an empty editable visual source");
                        const before = blank.elements.length;
                        stage.querySelector('[data-des-addel="shape"]')?.click();
                        assertEqual(stage.querySelectorAll(".gfx-layer-object").length, before + 1, "Designer Shape tool adds an editable visual element draft");
                        stage.querySelector('[data-des-addel="timer"]')?.click();
                        stage.querySelector("#btnDesApply")?.click();
                        assertEqual(GfxEngine.getTemplate(blank.id).hasTimer, true, "Designer Timer tool updates template capability metadata");
                        stage.querySelector("#btnDesUseCue")?.click();
                        const customCue = GfxEngine.ensureGfxState().cues.at(-1);
                        assert(GfxEngine.getOutputComposition(customCue.outputId).layers.some(l => l.designInstanceId === customCue.designInstanceId), "Creating a cue from the designer composes it in the selected output");
                        assert(!!GfxEngine.ensureGfxState().timers[customCue.id], "Creating a timer design cue allocates its timer state");

                        // A source still used by a cue cannot be deleted into a dangling-template project.
                        ViewGfx.openDesigner(blank.id, stage);
                        stage.querySelector("#btnDesDelTpl")?.click();
                        assert(GfxEngine.ensureGfxState().customTemplates.some(t => t.id === blank.id), "Designer blocks deletion of a custom source still referenced by a cue");

                        // Removing a composition layer disables Take until the cue is explicitly recomposed.
                        const program = GfxEngine.getOutputComposition("program");
                        const customLayer = program.layers.find(l => l.designInstanceId === customCue.designInstanceId);
                        GfxEngine.removeOutputLayer("program", customLayer.id);
                        assertEqual(GfxEngine.isCueComposed(customCue), false, "Removed output layer leaves the reusable design uncomposed");
                        assertEqual(await GfxEngine.takeCue(customCue.id, { skipMediaPool: true }), false, "Uncomposed design cannot take to a stale output slot");
                        GfxEngine.addOutputLayer("program", customCue.id);
                        assert(GfxEngine.isCueComposed(customCue), "Re-adding the design restores composition");

                        // Moving an existing design between outputs never leaves duplicate composition records.
                        const led = GfxEngine.addOutput("LED Wall");
                        GfxEngine.addOutputLayer(led.id, customCue.id);
                        assert(!GfxEngine.getOutputComposition("program").layers.some(l => l.designInstanceId === customCue.designInstanceId), "Output reassignment removes the old output layer");
                        assert(GfxEngine.getOutputComposition(led.id).layers.some(l => l.designInstanceId === customCue.designInstanceId), "Output reassignment creates the target layer");

                        // OUTPUTS Delete is a real CRUD action and migrates cue membership safely.
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="outputs"]')?.click();
                        stage.querySelector(`[data-gfx-select-output="${led.id}"]`)?.click();
                        assert(!!stage.querySelector("#btnGfxDeleteOutput"), "OUTPUTS exposes Delete for a selected output");
                        stage.querySelector("#btnGfxDeleteOutput")?.click();
                        assertEqual(customCue.outputId, "program", "Deleting an output rehomes cues to the remaining output");
                        assert(GfxEngine.getOutputComposition("program").layers.some(l => l.designInstanceId === customCue.designInstanceId), "Deleted-output migration recreates the cue layer");

                        // Operate transport never offers a no-op timer on timerless designs.
                        const bug = GfxEngine.getCue("cue_bug_1");
                        ViewGfx.setSelectedCueId(bug.id);
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="operate"]')?.click();
                        assert(stage.querySelector("#btnGfxOpTimerStart")?.disabled, "Timer Start is disabled when the selected design has no timer");
                        assert(stage.querySelector("#btnGfxOpTimerStop")?.disabled, "Timer Stop is disabled when the selected design has no timer");
                        const hadTimer = !!GfxEngine.ensureGfxState().timers[bug.id];
                        stage.querySelector("#btnGfxOpReset")?.click();
                        assertEqual(!!GfxEngine.ensureGfxState().timers[bug.id], hadTimer, "Reset does not manufacture a timer for a timerless design");

                        // Next skips hidden invalid records instead of becoming a visible no-op.
                        const l3 = GfxEngine.getCue("cue_l3_1");
                        const group = GfxEngine.getFieldGroups(l3)[0];
                        group.rows.splice(1, 0, { title: "", subtitle: "Incomplete" });
                        group.stagedRowIndex = 0;
                        ViewGfx.setSelectedCueId(l3.id);
                        ViewGfx.render(stage);
                        stage.querySelector("#btnGfxOpNext")?.click();
                        assertEqual(group.stagedRowIndex, 2, "OPERATE Next skips invalid required rows");

                        // Per-output renderer choice wins over stale global mode for live webpage updates and OUT.
                        GfxEngine.updateOutput({ mode: "atemMp" });
                        GfxEngine.updateOutputTarget("program", { renderer: "webpage" });
                        assertEqual(GfxEngine.getEffectiveRenderer(l3), "webpage", "Explicit output webpage renderer is honored over legacy global ATEM MP mode");
                        let snapshots = 0;
                        const unsub = GfxEngine.subscribe(ev => { if (ev.snapshot) snapshots++; });
                        await GfxEngine.takeCue(l3.id, { skipMediaPool: true });
                        GfxEngine.setCueField(l3.id, "title", "Live update");
                        assert(snapshots >= 2, "Webpage cue take and field update publish live GFX snapshots");
                        unsub();
                    }
                },
                {
                    name: "Graphics editor DOM workflow: tools, draft canvas manipulation, layers, properties and runtime binding",
                    async fn() {
                        resetFreshProfile();
                        state.gfx = createDefaultGfxState();
                        const tpl = GfxEngine.addCustomTemplate({
                            kind: "visual",
                            name: "Editor E2E",
                            elements: [
                                { id: "editor_shape", name: "Backdrop", kind: "shape", shapeType: "rect", x: 5, y: 5, w: 40, h: 20, bg: "#123456" }
                            ]
                        });
                        const stage = getStage();
                        ViewGfx.openDesigner(tpl.id, stage);
                        assert(!!stage.querySelector("[data-gfx-designer]"), "Conventional graphics editor mounts");
                        assert(stage.querySelectorAll("[data-des-tool]").length >= 6, "Editor exposes select/text/shape/image/timer tools");
                        assert(!!stage.querySelector(".gfx-designer-tools") && !!stage.querySelector(".gfx-designer-layers") && !!stage.querySelector(".gfx-designer-properties"), "Desktop editor has tools, layers and properties regions");

                        const originalCount = tpl.elements.length;
                        stage.querySelector('[data-des-tool="text"]')?.click();
                        assertEqual(stage.querySelectorAll(".gfx-layer-object").length, originalCount + 1, "Text tool creates an object draft through the DOM");
                        assertEqual(tpl.elements.length, originalCount + 1, "Autosave publishes source edits immediately");
                        assert(GfxEngine.ensureGfxState().cues.some(c => c.templateId === tpl.id), "Opening a new custom source auto-creates a linked Design instance");
                        assert(stage.querySelector('[data-des-px="x"]')?.previousSibling?.textContent?.includes("position") || stage.textContent.includes("X position"), "Properties show human-readable X position");
                        assert(stage.querySelector("[data-des-font-family]"), "Text properties expose a friendly font family picker");
                        assert(stage.querySelector('[data-des-prop="fontSize"]')?.type === "number", "Font size uses an understandable numeric control");
                        assert(stage.querySelector('[data-des-prop="color"]')?.type === "color", "Text color defaults to a color picker");
                        const advanced = stage.querySelector(".gfx-prop-advanced");
                        assert(advanced && advanced.open === false, "Advanced raw CSS section starts collapsed");
                        const defaultVisibleRaw = advanced.querySelector('[data-des-prop="bg"]');
                        assert(defaultVisibleRaw && advanced.contains(defaultVisibleRaw), "Raw CSS compatibility controls are isolated inside Advanced");
                        assert(!stage.querySelector(".gfx-designer-properties").firstElementChild?.textContent?.includes("var(--gfx-text)"), "Raw CSS variables are not shown as default property values");

                        const dynamicToggle = stage.querySelector("[data-des-dynamic-toggle]");
                        assert(dynamicToggle && !dynamicToggle.checked, "New Text starts as visual-only");
                        dynamicToggle.checked = true;
                        dynamicToggle.dispatchEvent(new Event("change", { bubbles: true }));
                        const generatedId = stage.querySelector(".gfx-runtime-id code")?.textContent;
                        assert(generatedId && generatedId.length > 8, "Dynamic data toggle generates a stable field ID");
                        const runtimeName = stage.querySelector("[data-des-runtime-name]");
                        runtimeName.value = "Speaker display";
                        runtimeName.dispatchEvent(new Event("input", { bubbles: true }));
                        assert(!stage.querySelector('[data-gfx-config-tab="channel"]'), "Design properties do not expose Configure/output workflows");
                        stage.querySelector("#btnDesApply")?.click();

                        let text = tpl.elements.find(el => el.fieldKey === generatedId);
                        assert(text && text.runtime === true && text.runtimeName === "Speaker display", "Apply serializes simple runtime metadata");
                        const cue = GfxEngine.addCue(tpl.id, { fields: { [generatedId]: "Alex Rivera" } });
                        assertEqual(cue.fieldRuntime[generatedId], true, "Design instance inherits runtime field exposure");
                        const runtimeSummary = AtemBridge.buildStudioSummary().gfx.cues.find(c => c.id === cue.id).runtimeFields.find(f => f.key === generatedId);
                        assert(runtimeSummary && runtimeSummary.label === "Speaker display" && runtimeSummary.runtime, "Remote summary exposes display name and runtime metadata");

                        ViewGfx.openDesigner(tpl.id, stage);
                        const shapeRow = stage.querySelector('[data-des-el="editor_shape"]');
                        const textRowForMulti = stage.querySelector(`[data-des-el="${text.id}"]`);
                        shapeRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
                        textRowForMulti?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
                        assertEqual(stage.querySelectorAll(".gfx-layer-object.active").length, 2, "Shift-click selects a layer set");
                        assert(!stage.querySelector("#btnDesGroup")?.disabled, "Multiple selection enables Group");
                        stage.querySelector("#btnDesGroup")?.click();
                        const grouped = GfxEngine.ensureGfxState().customTemplates.find(t => t.id === tpl.id).elements;
                        const groupedIds = grouped.filter(el => el.id === "editor_shape" || el.id === text.id);
                        assert(groupedIds.length === 2 && groupedIds[0].groupId && groupedIds[0].groupId === groupedIds[1].groupId, "Group assigns serializable shared group metadata");

                        const opacity = stage.querySelector('[data-des-prop="opacityPct"]');
                        opacity.value = "64";
                        opacity.dispatchEvent(new Event("input", { bubbles: true }));
                        const batched = GfxEngine.ensureGfxState().customTemplates.find(t => t.id === tpl.id).elements;
                        assert(batched.filter(el => groupedIds.some(g => g.id === el.id) && el.opacity === 0.64).length === 2, "Batch property edit applies to the selected set");

                        const overlay = stage.querySelector("#gfxDesignerOverlay");
                        const frameRect = stage.querySelector("#gfxDesignerStageFrame").getBoundingClientRect();
                        overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 20, clientX: frameRect.left + frameRect.width * .01, clientY: frameRect.top + frameRect.height * .01 }));
                        window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 20, clientX: frameRect.left + frameRect.width * .95, clientY: frameRect.top + frameRect.height * .95 }));
                        window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 20 }));
                        assert(stage.querySelectorAll(".gfx-layer-object.active").length >= 2, "Marquee drag selects objects intersecting its rectangle");

                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="configure"]')?.click();
                        ViewGfx.openDesigner(tpl.id, stage);
                        const autoSaved = GfxEngine.getTemplate(tpl.id).elements.find(el => el.id === "editor_shape");
                        assertEqual(autoSaved.opacity, 0.64, "Navigating through workspaces autosaves designer draft edits");

                        const textRow = stage.querySelector(`[data-des-el="${text.id}"]`);
                        textRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
                        const xInput = stage.querySelector('[data-des-px="x"]');
                        const oldX = Number(xInput.value);
                        xInput.value = String(oldX + 48);
                        xInput.dispatchEvent(new Event("change", { bubbles: true }));
                        const box = stage.querySelector(`[data-des-drag="${text.id}"]`);
                        const boxRect = box.getBoundingClientRect();
                        box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, clientX: boxRect.left + 4, clientY: boxRect.top + 4 }));
                        window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 7, clientX: boxRect.left + 28, clientY: boxRect.top + 14 }));
                        window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7 }));
                        const visibleBox = stage.querySelector(`[data-des-drag="${text.id}"]`);
                        assert(!!visibleBox && visibleBox.style.left !== `${Number(text.x)}%`, "Pointer drag updates the draft canvas geometry");

                        const handle = stage.querySelector(`[data-des-resize^="${text.id}:"]`);
                        const handleRect = handle.getBoundingClientRect();
                        handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 8, clientX: handleRect.left, clientY: handleRect.top }));
                        window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 8, clientX: handleRect.left + 35, clientY: handleRect.top + 22 }));
                        window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 8 }));
                        assert(!!stage.querySelector(`[data-des-drag="${text.id}"]`), "Resize handles remain connected to the selected object");

                        stage.querySelector(`[data-des-lock="${text.id}"]`)?.click();
                        stage.querySelector(`[data-des-visible="${text.id}"]`)?.click();
                        stage.querySelector("#btnDesApply")?.click();
                        text = tpl.elements.find(el => el.fieldKey === generatedId);
                        assertEqual(text.locked, true, "Layer lock persists from the UI");
                        assertEqual(text.visible, false, "Layer visibility persists from the UI");

                        const layerCount = stage.querySelectorAll(".gfx-layer-object").length;
                        stage.querySelector(`[data-des-duplicate="${text.id}"]`)?.click();
                        assertEqual(stage.querySelectorAll(".gfx-layer-object").length, layerCount + 1, "Layer duplicate creates a new ordered object");
                        const copyDelete = stage.querySelectorAll("[data-des-delete]")[0];
                        copyDelete?.click();
                        assertEqual(stage.querySelectorAll(".gfx-layer-object").length, layerCount, "Layer delete removes the duplicated object");
                        stage.querySelector("#btnDesApply")?.click();

                        const beforeReorder = tpl.elements.map(el => el.id);
                        const reorderButton = [...stage.querySelectorAll("[data-des-layer-up]")].find(btn => Number(btn.dataset.desLayerUp) < tpl.elements.length - 1);
                        reorderButton?.click();
                        stage.querySelector("#btnDesApply")?.click();
                        assert(JSON.stringify(tpl.elements.map(el => el.id)) !== JSON.stringify(beforeReorder), "Layer reorder updates z-order in template state");

                        ViewGfx.openDesigner(tpl.id, stage);
                        stage.querySelector(`[data-des-el="${text.id}"]`)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
                        stage.querySelector(`[data-des-lock="${text.id}"]`)?.click();
                        const disableDynamic = stage.querySelector("[data-des-dynamic-toggle]");
                        disableDynamic.checked = false;
                        disableDynamic.dispatchEvent(new Event("change", { bubbles: true }));
                        stage.querySelector("#btnDesApply")?.click();
                        text = tpl.elements.find(el => el.id === text.id);
                        assertEqual(text.fieldKey, generatedId, "Disabling dynamic data preserves the stable field ID");
                        assertEqual(text.runtime, false, "Disabling dynamic data removes runtime exposure");
                        const compact = JSON.parse(HistoryManager.captureCompactState());
                        const restored = compact.gfx.customTemplates.find(t => t.id === tpl.id).elements.find(el => el.id === text.id);
                        assert(restored && restored.fieldKey === generatedId && restored.runtime === false, "Runtime metadata survives persisted compact state");
                        ViewGfx.setSelectedCueId(cue.id);
                        ViewGfx.render(stage);
                        stage.querySelector('[data-gfx-workflow="configure"]')?.click();
                        stage.querySelector('[data-gfx-config-tab="fields"]')?.click();
                        assert(!stage.querySelector(`[data-gfx-field="${generatedId}"]`), "Disabled dynamic field is absent from Configure runtime fields");
                        const disabledSummary = AtemBridge.buildStudioSummary().gfx.cues.find(c => c.id === cue.id).runtimeFields.find(field => field.key === generatedId);
                        assert(disabledSummary && disabledSummary.runtime === false, "Remote summary preserves the stable field with runtime disabled");
                        assert(GfxEngine.renderCueHtml(cue).html.includes(`data-gfx-cue="${cue.id}"`), "Updated custom source remains render-compatible");
                    }
                }
            ]
        }
    ];

    async function runAll() {
        const results = [];
        let passed = 0;
        let failed = 0;
        let skipped = 0;

        for (const suite of suites) {
            const suiteResult = { name: suite.name, tests: [] };
            for (const test of suite.tests) {
                const t0 = Date.now();
                try {
                    const ret = await test.fn();
                    const ms = Date.now() - t0;
                    if (typeof ret === "string" && ret.startsWith("SKIPPED")) {
                        skipped++;
                        suiteResult.tests.push({ name: test.name, status: "skip", message: ret, ms });
                    } else {
                        passed++;
                        suiteResult.tests.push({ name: test.name, status: "pass", message: "", ms });
                    }
                } catch (err) {
                    failed++;
                    suiteResult.tests.push({
                        name: test.name,
                        status: "fail",
                        message: err?.message || String(err),
                        ms: Date.now() - t0
                    });
                }
            }
            results.push(suiteResult);
        }

        // Clean up hidden test stage & overlay
        document.getElementById("uiTestStage")?.remove();
        if (typeof OverlaysUI !== "undefined") OverlaysUI.close();

        return { results, passed, failed, skipped, total: passed + failed + skipped };
    }

    return { runAll };
})();

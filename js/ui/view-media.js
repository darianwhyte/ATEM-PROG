// =========================================================================
// MEDIA POOL, CLIPS, AND COLOR GENERATOR VIEW (js/ui/view-media.js)
// Owner: media management UI. Uploads/deletes/labels stills and clips, assigns Media Player slots, and configures color generators within profile limits.
// Exports/entry points: global `ViewMedia` with render, selection, upload, assignment, and live clip control handling.
// Load: classic script after storage/profile/state/renderer; depends on File, image/video decoding, object URLs, and IndexedDB persistence.
// State/resources: mutates `state.media`, `state.mediaPlayers`, and color-generator data; uploaded binary assets are persisted by `StateStorage`.
// Flow: file decode -> profile-limit check -> state/IndexedDB registration -> renderer and bridge see the asset -> MP assignment controls clip transport.
// Troubleshoot: check model clip/still limits and decode errors first, then asset ID/object URL persistence and selected Media Player channel.
// =========================================================================

const ViewMedia = (() => {
    let selectedMediaId = null;

    function fmtDuration(sec) {
        if (!Number.isFinite(sec) || sec <= 0) return "";
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${m}:${String(s).padStart(2, "0")}`;
    }

    function allocateSlotId(reservedIds) {
        let id = 0;
        while (reservedIds.has(id)) id++;
        reservedIds.add(id);
        return id;
    }

    function isLiveHardwareSyncEnabled() {
        if (typeof AtemBridge === "undefined") return false;
        const status = AtemBridge.getStatus();
        return !!(status.atemConnected && status.liveSyncEnabled);
    }

    function ingestFiles(fileList) {
        const files = Array.from(fileList || []).filter(f => f.type.startsWith("image/") || f.type.startsWith("video/"));
        if (!files.length) return;
        const profile = getProfile() || {};
        const limits = typeof getMediaPoolLimits === "function"
            ? getMediaPoolLimits(profile)
            : { maxStills: profile.mediaPoolStills || 20, maxClips: profile.mediaPoolClips || 0, supportsClips: (profile.mediaPoolClips || 0) > 0 };

        const reservedIds = new Set(state.media.map(m => m.id));
        let currentStills = state.media.filter(m => m.kind !== "video").length;
        let currentClips = state.media.filter(m => m.kind === "video").length;

        files.forEach(file => {
            const isVideo = file.type.startsWith("video/");
            if (isVideo) {
                if (!limits.supportsClips) {
                    AppUI.toast(`${profile.name || state.deviceProfile} does not support video clips (stills only).`, "err");
                    return;
                }
                if (currentClips >= limits.maxClips) {
                    AppUI.toast(`Clip pool full (${limits.maxClips} clip${limits.maxClips === 1 ? "" : "s"} max on ${profile.name || state.deviceProfile}).`, "err");
                    return;
                }
                currentClips++;
            } else {
                if (currentStills >= limits.maxStills) {
                    AppUI.toast(`Still pool full (${limits.maxStills} stills max on ${profile.name || state.deviceProfile}).`, "err");
                    return;
                }
                currentStills++;
            }

            const id = allocateSlotId(reservedIds);
            const url = URL.createObjectURL(file);

            if (isVideo) {
                const vid = document.createElement("video");
                vid.muted = true;
                vid.playsInline = true;
                vid.preload = "auto";
                vid.src = url;
                vid.addEventListener("error", () => {
                    URL.revokeObjectURL(url);
                    AppUI.toast(`Failed to load video "${file.name}".`, "err");
                }, { once: true });
                vid.addEventListener("loadeddata", () => {
                    const vw = vid.videoWidth || 1920;
                    const vh = vid.videoHeight || 1080;
                    // Capture poster thumbnail for Media Pool card
                    let posterUrl = null;
                    try {
                        const c = document.createElement("canvas");
                        c.width = 480;
                        c.height = 270;
                        c.getContext("2d").drawImage(vid, 0, 0, 480, 270);
                        posterUrl = c.toDataURL("image/jpeg", 0.8);
                    } catch {}

                    const item = {
                        id,
                        name: file.name,
                        kind: "video",
                        duration: vid.duration || 0,
                        loop: true,
                        playing: false, // ATEM hardware behavior: cued at 0:00 until pushed Live or played
                        posterUrl,
                        url,
                        nativeWidth: vw,
                        nativeHeight: vh,
                        scaleX: vw / state.canvas.width,
                        scaleY: vh / state.canvas.height
                    };
                    state.media.push(item);
                    state.media.sort((a, b) => a.id - b.id);
                    selectedMediaId = item.id;
                    if (typeof StateStorage !== "undefined") {
                        StateStorage.saveMediaAsset(item, file);
                        StateStorage.scheduleSave();
                    }
                    buildSources();
                    if (isLiveHardwareSyncEnabled()) {
                        const clipSlot = state.media.filter(m => m.kind === "video").findIndex(m => m.id === item.id);
                        AtemBridge.pushConfig({ clips: [Math.max(0, clipSlot)] });
                    }
                    AppUI.refresh("mediaAdded");
                    AppUI.toast(`Imported clip "${file.name}" (cued at 0:00 — auto-starts on Live)`, "ok");
                }, { once: true });
                return;
            }

            const img = new Image();
            img.onerror = () => {
                URL.revokeObjectURL(url);
                AppUI.toast(`Failed to load image "${file.name}".`, "err");
            };
            img.onload = () => {
                const item = {
                    id,
                    name: file.name,
                    kind: "still",
                    url,
                    nativeWidth: img.naturalWidth || 1920,
                    nativeHeight: img.naturalHeight || 1080,
                    scaleX: (img.naturalWidth || 1920) / state.canvas.width,
                    scaleY: (img.naturalHeight || 1080) / state.canvas.height
                };
                state.media.push(item);
                state.media.sort((a, b) => a.id - b.id);
                selectedMediaId = item.id;
                if (typeof StateStorage !== "undefined") {
                    StateStorage.saveMediaAsset(item, file);
                    StateStorage.scheduleSave();
                }
                buildSources();
                if (isLiveHardwareSyncEnabled()) {
                    AtemBridge.pushConfig({ stills: [item.id] });
                }
                AppUI.refresh("mediaAdded");
                AppUI.toast(`Imported still "${file.name}" into Slot ${id + 1}`, "ok");
            };
            img.src = url;
        });
    }

    function render(container) {
        const esc = AppUI.esc;
        const profile = getProfile() || {};
        const limits = typeof getMediaPoolLimits === "function"
            ? getMediaPoolLimits(profile)
            : { maxStills: profile.mediaPoolStills || 20, maxClips: profile.mediaPoolClips || 0, supportsClips: (profile.mediaPoolClips || 0) > 0 };
        const assets = getAvailableStills();
        const mpCount = profile.mediaPlayers || 1;
        const stillCount = assets.filter(a => a.kind !== "video").length;
        const clipCount = assets.filter(a => a.kind === "video").length;
        const connected = typeof AtemBridge !== "undefined" && !!AtemBridge.getStatus().atemConnected;

        container.innerHTML = `
            <div class="routing-view">
                <div class="subbar">
                    <div class="field-row" style="gap:8px; flex-wrap:wrap;">
                        <span class="section-label">Media Pool · Stills ${stillCount}/${limits.maxStills}</span>
                        ${limits.supportsClips
                            ? `<span class="badge amber">Clips ${clipCount}/${limits.maxClips} · Auto-play on Live</span>`
                            : `<span class="badge" title="${esc(profile.name || state.deviceProfile)} hardware only supports still images in the Media Pool">Stills Only (${esc(profile.name || state.deviceProfile)})</span>`}
                    </div>
                    <div class="field-row" style="gap:5px; flex-wrap:wrap;">
                        <button class="btn btn-sm" id="btnMediaPull" ${connected ? "" : "disabled"} title="Pull all populated stills and clip previews from ATEM">⬇ Pull ATEM</button>
                        <button class="btn btn-sm btn-amber" id="btnMediaPushSelected" ${connected && selectedMediaId !== null ? "" : "disabled"} title="Push the selected local asset to its ATEM slot">⬆ Push Selected</button>
                        <button class="btn btn-sm" id="btnMediaPushAll" ${connected ? "" : "disabled"} title="Push all local stills and clips to the ATEM Media Pool">⬆ Push All</button>
                        <button class="btn btn-sm btn-primary" id="btnMediaUpload">${limits.supportsClips ? "+ Import Stills / Clips" : "+ Import Stills"}</button>
                        <input type="file" id="inpMediaFiles" accept="${limits.supportsClips ? "image/*,video/*" : "image/*"}" multiple style="display:none;">
                    </div>
                </div>

                <div class="split-2col" style="grid-template-columns:1fr 340px;">
                    <div class="pane pane-dark">
                        <div class="pane-body">
                            <div class="dropzone" id="mediaDropzone">
                                ${limits.supportsClips
                                    ? `Drop <strong>Still Images</strong> (PNG / JPG / WebP — up to ${limits.maxStills}) or <strong>Video Clips</strong> (MP4 / WebM / MOV — up to ${limits.maxClips}) here — or click to browse`
                                    : `Drop <strong>Still Images</strong> (PNG / JPG / WebP — up to ${limits.maxStills} slots) here — or click to browse <span class="muted">(Video clips are not supported on ${esc(profile.name || state.deviceProfile)})</span>`}
                            </div>
                            <div class="media-grid">
                                ${assets.map(st => {
                                    const isVid = st.kind === "video";
                                    const isPlaying = isVid && st.playing === true;
                                    const thumbSrc = isVid ? (st.posterUrl || "") : (st.url || "");
                                    return `
                                        <div class="media-card ${st.id === selectedMediaId ? "selected" : ""}" data-mid="${st.id}">
                                            <div class="media-thumb-box" style="position:relative;">
                                                ${thumbSrc
                                                    ? `<img src="${esc(thumbSrc)}" alt="${esc(st.name)}">`
                                                    : (isVid ? `<span class="badge cyan">🎬 VIDEO CLIP</span>` : `<span class="muted" style="font-size:11px;">Placeholder</span>`)}
                                                <span class="badge ${isVid ? (isPlaying ? "red" : "amber") : ""}" style="position:absolute; top:6px; left:6px;">
                                                    ${isVid ? `${isPlaying ? "▶ " : ""}CLIP ${fmtDuration(st.duration)}` : "STILL"}
                                                </span>
                                            </div>
                                            <div class="media-card-meta">
                                                <div class="field-row" style="justify-content:space-between;">
                                                    <span class="badge">Slot ${st.id + 1}</span>
                                                    <div class="field-row" style="gap:3px;">
                                                        ${isVid ? `
                                                            <button class="btn btn-xs ${isPlaying ? "btn-pvw" : ""}" data-vplay="${st.id}" title="${isPlaying ? "Pause Clip" : "Play Clip"}">${isPlaying ? "⏸" : "▶"}</button>
                                                            <button class="btn btn-xs" data-vstop="${st.id}" title="Stop & Rewind to 0:00">⏹</button>
                                                            <button class="btn btn-xs ${st.loop !== false ? "btn-accent-soft" : ""}" data-vloop="${st.id}" title="Toggle Loop">🔁</button>
                                                        ` : ""}
                                                        <button class="btn btn-xs btn-danger-text" data-mdel="${st.id}" title="Delete asset">✕</button>
                                                    </div>
                                                </div>
                                                <div style="font-size:12px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${esc(st.name)}">
                                                    ${esc(st.name)}
                                                </div>
                                                <div class="field-row" style="gap:4px; flex-wrap:wrap;">
                                                    ${Array.from({ length: mpCount }, (_, m) => `
                                                        <button class="btn btn-xs ${state.mediaPlayers?.[m]?.mediaId === st.id ? "btn-accent-soft" : ""}" data-assign-mp="${m}" data-assign-id="${st.id}">
                                                            → MP${m + 1}
                                                        </button>
                                                    `).join("")}
                                                </div>
                                            </div>
                                        </div>
                                    `;
                                }).join("") || `<div class="muted" style="font-size:12px;">No ${limits.supportsClips ? "stills or video clips" : "stills"} imported yet.</div>`}
                            </div>
                        </div>
                    </div>

                    <div class="pane">
                        <div class="pane-head"><span class="section-label">Media Players & Color Generators</span></div>
                        <div class="pane-body">
                            ${Array.from({ length: mpCount }, (_, m) => {
                                const mp = state.mediaPlayers[m] || { id: m + 1, mediaId: null };
                                const asset = assets.find(s => s.id === mp.mediaId);
                                const isVid = asset?.kind === "video";
                                const isPlaying = isVid && asset.playing === true;
                                return `
                                    <div class="card" style="padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
                                        <div class="field-row" style="justify-content:space-between;">
                                            <strong>Media Player ${m + 1}</strong>
                                            <span class="badge ${asset ? (isVid ? (isPlaying ? "red" : "amber") : "cyan") : ""}">
                                                ${asset ? `${isVid ? (isPlaying ? "▶ CLIP" : "CLIP CUED") : "STILL"} #${asset.id + 1}` : "Empty"}
                                            </span>
                                        </div>
                                        <select data-mp-sel="${m}">
                                            <option value="">Empty (Placeholder Graphic)</option>
                                            ${assets.map(s => `<option value="${s.id}" ${mp.mediaId === s.id ? "selected" : ""}>[${s.kind === "video" ? "CLIP" : "STILL"}] Slot ${s.id + 1} — ${esc(s.name)}</option>`).join("")}
                                        </select>
                                        ${isVid ? `
                                            <div class="field-row" style="gap:5px;">
                                                <button class="btn btn-xs ${isPlaying ? "btn-pvw solid" : ""}" data-vplay="${asset.id}" style="flex:1;">
                                                    ${isPlaying ? "⏸ Pause" : "▶ Play"}
                                                </button>
                                                <button class="btn btn-xs btn-pgm" data-vstop="${asset.id}" title="Stop & cue to 0:00">⏹ Stop</button>
                                                <button class="btn btn-xs ${asset.loop !== false ? "btn-accent-soft" : ""}" data-vloop="${asset.id}" title="Toggle Loop">
                                                    ${asset.loop !== false ? "🔁" : "1×"}
                                                </button>
                                            </div>
                                        ` : ""}
                                    </div>
                                `;
                            }).join("")}

                            <div style="padding-top:12px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:10px;">
                                <span class="section-label">Color Generators</span>
                                <div class="field-row" style="justify-content:space-between; padding:8px 10px; border-radius:6px; background:var(--bg-elevated); border:1px solid var(--border);">
                                    <span>Color Generator 1</span>
                                    <input type="color" id="medColor1" value="${esc(state.generators?.color1 || "#ffffff")}">
                                </div>
                                <div class="field-row" style="justify-content:space-between; padding:8px 10px; border-radius:6px; background:var(--bg-elevated); border:1px solid var(--border);">
                                    <span>Color Generator 2</span>
                                    <input type="color" id="medColor2" value="${esc(state.generators?.color2 || "#00ff00")}">
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        const fileIn = container.querySelector("#inpMediaFiles");
        container.querySelector("#btnMediaPull")?.addEventListener("click", () => {
            AtemBridge.pullSelectiveConfig({ stills: true, clips: true });
        });
        const pushAsset = (all) => {
            const selected = state.media.find(m => m.id === selectedMediaId);
            if (all) {
                AtemBridge.pushConfig({ stills: true, clips: limits.supportsClips });
                return;
            }
            if (!selected) return;
            if (selected.kind === "video") {
                const clipItems = state.media.filter(m => m.kind === "video");
                const clipSlot = Number.isFinite(selected._hardwareClipIndex)
                    ? selected._hardwareClipIndex
                    : clipItems.findIndex(m => m.id === selected.id);
                AtemBridge.pushConfig({ clips: [Math.max(0, clipSlot)] });
            } else {
                AtemBridge.pushConfig({ stills: [selected.id] });
            }
        };
        container.querySelector("#btnMediaPushSelected")?.addEventListener("click", () => pushAsset(false));
        container.querySelector("#btnMediaPushAll")?.addEventListener("click", () => {
            if (!confirm("Replace the ATEM Media Pool from this page? Local stills will be uploaded and ATEM still slots not present locally will be cleared. Existing clip slots are replaced by local clips; hardware clip clearing is unsupported.")) return;
            pushAsset(true);
            const localStillSlots = new Set(state.media.filter(m => m.kind !== "video").map(m => m.id));
            AtemBridge.getStatus().hardwareStills
                .filter(still => still.isUsed && !localStillSlots.has(still.index))
                .forEach(still => AtemBridge.clearStillFromAtem(still.index));
        });
        container.querySelector("#btnMediaUpload")?.addEventListener("click", () => fileIn.click());
        fileIn?.addEventListener("change", (e) => ingestFiles(e.target.files));

        const dz = container.querySelector("#mediaDropzone");
        dz?.addEventListener("click", () => fileIn.click());
        dz?.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
        dz?.addEventListener("dragleave", () => dz.classList.remove("dragover"));
        dz?.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("dragover"); ingestFiles(e.dataTransfer.files); });

        container.querySelectorAll("[data-mid]").forEach(card => {
            card.addEventListener("click", () => { selectedMediaId = Number(card.dataset.mid); render(container); });
        });
        container.querySelectorAll("[data-vplay]").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                CanvasRenderer.controlMediaClip?.(Number(btn.dataset.vplay), "toggle");
                render(container);
            });
        });
        container.querySelectorAll("[data-vstop]").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                CanvasRenderer.controlMediaClip?.(Number(btn.dataset.vstop), "stop");
                render(container);
            });
        });
        container.querySelectorAll("[data-vloop]").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const item = state.media.find(m => m.id === Number(btn.dataset.vloop));
                if (!item) return;
                item.loop = item.loop === false;
                if (item._video) item._video.loop = item.loop;
                render(container);
            });
        });
        container.querySelectorAll("[data-mdel]").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const id = Number(btn.dataset.mdel);
                const idx = state.media.findIndex(m => m.id === id);
                if (idx >= 0) {
                    const item = state.media[idx];
                    const liveHardware = connected && isLiveHardwareSyncEnabled();
                    const clearHardware = item.kind !== "video"
                        && connected
                        && (liveHardware || confirm(`Delete "${item.name}" locally and clear ATEM Still Slot ${item.id + 1} too?`));
                    if (clearHardware) AtemBridge.clearStillFromAtem(item.id);
                    if (state.media[idx]._video) { try { state.media[idx]._video.pause(); } catch {} }
                    if (state.media[idx].url?.startsWith("blob:")) URL.revokeObjectURL(state.media[idx].url);
                    state.media.splice(idx, 1);
                    state.mediaPlayers.forEach(mp => { if (mp.mediaId === id) mp.mediaId = null; });
                    StateStorage.deleteMediaAsset(id);
                    StateStorage.scheduleSave();
                    buildSources();
                    render(container);
                    if (item.kind === "video") {
                        AppUI.toast("Deleted local clip. The ATEM API cannot clear hardware clip slots.", "warn");
                    }
                }
            });
        });
        container.querySelectorAll("[data-assign-mp]").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                SwitcherEngine.setMediaPlayerSlot(Number(btn.dataset.assignMp), Number(btn.dataset.assignId));
                render(container);
            });
        });
        container.querySelectorAll("[data-mp-sel]").forEach(sel => {
            sel.addEventListener("change", (e) => {
                const val = e.target.value === "" ? null : Number(e.target.value);
                SwitcherEngine.setMediaPlayerSlot(Number(sel.dataset.mpSel), val);
                render(container);
            });
        });
        container.querySelector("#medColor1")?.addEventListener("input", (e) => SwitcherEngine.setGeneratorColor("color1", e.target.value));
        container.querySelector("#medColor2")?.addEventListener("input", (e) => SwitcherEngine.setGeneratorColor("color2", e.target.value));
    }

    return { render };
})();

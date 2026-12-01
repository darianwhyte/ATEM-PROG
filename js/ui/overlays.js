// =========================================================================
// UNIFIED OVERLAY COORDINATOR (js/ui/overlays.js)
// Owner: Studio overlay shell. Owns backdrop/focus/lifecycle routing and delegates concrete drawers/modals to `js/overlays/*`.
// Exports/entry points: `AppOverlays` (ESM/global) for opening/closing bridge, capture, project, macro, and stream/record surfaces.
// Load: ESM after delegated overlay modules and `AppUI`; requires shared overlay backdrop nodes in the main document.
// State/resources: owns active overlay/backdrop/focus state only; child modules delegate domain changes through engines, storage, import/export, and bridge APIs.
// Flow: shell/menu request -> coordinator ensures backdrop/context -> delegated renderer wires controls -> close restores focus and active state.
// Troubleshoot: inspect active overlay and delegate import first, then missing backdrop DOM, stale close callbacks, or modal focus restoration.
// =========================================================================

import { renderStreamRecDrawer } from "../overlays/stream-rec-drawer.js";
import { renderConnectionsDrawer } from "../overlays/bridge-drawer.js";
import { renderCaptureDrawer } from "../overlays/capture-drawer.js";
import { openProjectModal as openProjectModalImpl, openExportModal as openExportModalImpl, openImportModal as openImportModalImpl } from "../overlays/project-modals.js";
import { openMacroCreateModal as openMacroCreateModalImpl } from "../overlays/macro-modal.js";

const OverlaysUI = (() => {
    let activeOverlay = null; // null | "connections" | "capture" | "streamRec" | "project" | "import" | "export" | "macroCreate"
    let captureDevices = [];

    function ensureBackdrop() {
        let el = document.getElementById("appOverlayRoot");
        if (!el) {
            el = document.createElement("div");
            el.id = "appOverlayRoot";
            document.body.appendChild(el);
        }
        return el;
    }

    function close() {
        activeOverlay = null;
        const el = document.getElementById("appOverlayRoot");
        if (el) el.innerHTML = "";
    }

    function isOpen() {
        return activeOverlay !== null;
    }

    const baseCtx = {
        ensureBackdrop,
        close,
        setActiveOverlay: (v) => { activeOverlay = v; },
        getCaptureDevices: () => captureDevices,
        setCaptureDevices: (list) => { captureDevices = Array.isArray(list) ? list : []; },
        openConnectionsDrawer: (tab) => openConnectionsDrawer(tab),
        openCaptureDrawer: () => openCaptureDrawer()
    };

    async function openConnectionsDrawer(tab = "bridge") {
        if (tab === "capture") return openCaptureDrawer();
        activeOverlay = "connections";
        renderConnectionsDrawer({ ...baseCtx, remoteAccessFocus: tab === "remote" });
    }

    async function openCaptureDrawer() {
        activeOverlay = "capture";
        if (typeof LiveVideoManager !== "undefined") {
            captureDevices = await LiveVideoManager.listVideoDevices().catch(() => []);
        }
        renderCaptureDrawer(baseCtx);
        if (typeof enhanceRangeInputs === "function") enhanceRangeInputs(document.getElementById("appOverlayRoot"));
    }

    function openStreamRecDrawer() {
        activeOverlay = "streamRec";
        renderStreamRecDrawer(baseCtx);
    }

    function openProjectModal() {
        openProjectModalImpl(baseCtx);
    }

    function openExportModal() {
        openExportModalImpl(baseCtx);
    }

    function openImportModal(autoTrigger = null) {
        openImportModalImpl(baseCtx, autoTrigger);
    }

    function openMacroCreateModal(mode = "snapshot") {
        openMacroCreateModalImpl(baseCtx, mode);
    }

    function syncStatus() {
        const ae = document.activeElement;
        const root = document.getElementById("appOverlayRoot");
        const isEditingField = !!(ae && root?.contains(ae) && ["INPUT", "SELECT"].includes(ae.tagName));
        if (isEditingField) return;
        if (activeOverlay === "connections") {
            renderConnectionsDrawer(baseCtx);
        } else if (activeOverlay === "capture") {
            renderCaptureDrawer(baseCtx);
        } else if (activeOverlay === "streamRec") {
            renderStreamRecDrawer(baseCtx);
        }
    }

    return {
        openConnectionsDrawer,
        openCaptureDrawer,
        openStreamRecDrawer,
        openProjectModal,
        openExportModal,
        openImportModal,
        openMacroCreateModal,
        close,
        isOpen,
        syncStatus
    };
})();

export { OverlaysUI };
export default OverlaysUI;
if (typeof window !== "undefined") {
    window.OverlaysUI = OverlaysUI;
}

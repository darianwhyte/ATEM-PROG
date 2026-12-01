// =========================================================================
// ATEM CANVAS COORDINATE HELPERS (js/layout.js)
// Owner: spatial geometry. Converts ATEM DVE/SuperSource units to canvas pixels and provides snapping used by Compose editing.
// Exports/entry points: global geometry helpers including `snap`, `atemToCanvas`, and inverse coordinate conversion utilities.
// Load: classic script before rendering/Compose; assumes the ATEM 32 x 18 virtual coordinate space and square-pixel canvas dimensions.
// State/resources: consumes box/DVE descriptors and caller dimensions; does not mutate `state` directly.
// Flow: Compose pointer gestures and canvas rendering convert between screen pixels and ATEM `x/y/size` values through this module.
// Troubleshoot: check unit ranges and aspect ratio first, then the drag resize/snap call site for stale canvas bounds.
// =========================================================================

const GRID = 0.1;

function snap(value) {
    return Number((Math.round(value / GRID) * GRID).toFixed(2));
}

function atemToCanvas(box) {


    const width = box.size * 100;
    const height = width;

    const centerX = ((box.x + 16) / 32) * 100;
    const centerY = ((9 - box.y) / 18) * 100;

    return {
        left: centerX - width / 2,
        top: centerY - height / 2,
        width,
        height
    };
}

function canvasToAtem(left, top, width) {

    const centerX = left + width / 2;
    const centerY = top + width / 2;

    return {
        x: ((centerX / 100) * 32) - 16,
        y: 9 - ((centerY / 100) * 18),
        size: width / 100
    };
}

function mediaToCanvas(media) {
    return {
        widthPercent:
            (media.nativeWidth /
            state.canvas.width) * 100,

        heightPercent:
            (media.nativeHeight /
            state.canvas.height) * 100
    };

}

function initialiseFrameBuffer(
    canvas
) {

    if (
        canvas.width !== state.canvas.width ||
        canvas.height !== state.canvas.height
    ) {

        canvas.width =
            state.canvas.width;

        canvas.height =
            state.canvas.height;
    }

}

function ensureFrameBuffer(canvas) {

    const width =
        state.canvas.width;

    const height =
        state.canvas.height;

    if (
        canvas.width !== width ||
        canvas.height !== height
    ) {

        canvas.width = width;
        canvas.height = height;
    }

}

function enhanceRangeInputs(root) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    root.querySelectorAll(".field").forEach(field => {
        const range = field.querySelector('input[type="range"]');
        const label = field.querySelector("label");
        if (!range || !label || range.dataset.roEnhanced === "1") return;
        const readoutSpan = label.querySelector("span[data-ro], span.mono");
        if (!readoutSpan) return;

        range.dataset.roEnhanced = "1";
        const rawText = (readoutSpan.textContent || "").trim();
        const unitMatch = rawText.match(/(%|px|ms|fps|f)$/i);
        const unit = unitMatch ? unitMatch[1] : "";
        const maxVal = Number(range.max);
        const minVal = Number(range.min);
        const explicitScale = Number(range.dataset.roScale);
        const hasExplicitScale = Number.isFinite(explicitScale) && explicitScale > 0;
        const isScalePct = hasExplicitScale || (unit === "%" && Number.isFinite(maxVal) && maxVal <= 1);
        const scaleFactor = hasExplicitScale ? explicitScale : (isScalePct ? 100 : 1);

        const formatDisplay = (rawVal) => {
            const scaled = Number(rawVal) * scaleFactor;
            if (!Number.isFinite(scaled)) return "0";
            if (isScalePct) return String(Math.round(scaled));
            const step = Number(range.step) || 1;
            return step < 1 ? scaled.toFixed(step <= 0.05 ? 2 : 1) : String(Math.round(scaled));
        };

        const roAttr = readoutSpan.getAttribute("data-ro");
        const wrap = document.createElement("span");
        wrap.className = "ro-edit-wrap";

        const numInp = document.createElement("input");
        numInp.type = "text";
        numInp.inputMode = "decimal";
        numInp.className = "ro-num-input mono";
        if (roAttr) numInp.setAttribute("data-ro", roAttr);
        numInp.value = formatDisplay(range.value);
        numInp.title = "Type exact numeric value and press Enter";
        wrap.appendChild(numInp);

        if (unit) {
            const unitEl = document.createElement("span");
            unitEl.className = "ro-unit";
            unitEl.textContent = unit;
            wrap.appendChild(unitEl);
        }

        readoutSpan.replaceWith(wrap);

        const commitTypedValue = () => {
            const cleaned = numInp.value.replace(/[^\d.\-+]/g, "");
            const parsed = parseFloat(cleaned);
            if (!Number.isFinite(parsed)) {
                numInp.value = formatDisplay(range.value);
                return;
            }
            let target = parsed / scaleFactor;
            if (Number.isFinite(minVal)) target = Math.max(minVal, target);
            if (Number.isFinite(maxVal)) target = Math.min(maxVal, target);
            range.value = String(target);
            numInp.value = formatDisplay(target);
            range.dispatchEvent(new Event("input", { bubbles: true }));
            range.dispatchEvent(new Event("change", { bubbles: true }));
        };

        numInp.addEventListener("focus", () => numInp.select());
        numInp.addEventListener("change", commitTypedValue);
        numInp.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
                commitTypedValue();
                numInp.blur();
            } else if (e.key === "Escape") {
                numInp.value = formatDisplay(range.value);
                numInp.blur();
            }
        });
        range.addEventListener("input", () => {
            if (document.activeElement !== numInp) {
                numInp.value = formatDisplay(range.value);
            }
        });
        range.addEventListener("pointerup", () => {
            setTimeout(() => { if (document.activeElement === range) range.blur(); }, 0);
        });
    });
}

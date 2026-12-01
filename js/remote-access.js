// Shared, offline Remote Access helpers. This file is deliberately UMD so it can
// be used by the launcher, main Studio, tests, and Node without a bundler.
(function initRemoteAccess(root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.RemoteAccess = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createRemoteAccess() {
    const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
    const QR_BYTE_CAPACITIES = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271];
    const QR_RS_BLOCKS = [
        [[19, 7]],
        [[34, 10]],
        [[55, 15]],
        [[80, 20]],
        [[108, 26]],
        [[68, 18], [68, 18]],
        [[78, 20], [78, 20]],
        [[97, 24], [97, 24]],
        [[116, 30], [116, 30]],
        [[68, 18], [68, 18], [69, 18], [69, 18]]
    ];
    const QR_ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
        [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

    function isLoopbackHost(hostname) {
        return LOOPBACK.has(String(hostname || "").toLowerCase());
    }

    function bridgeUrlToHttp(value) {
        try {
            const url = new URL(value);
            if (url.protocol === "ws:") url.protocol = "http:";
            if (url.protocol === "wss:") url.protocol = "https:";
            url.pathname = "/";
            url.search = "";
            url.hash = "";
            return url;
        } catch {
            return null;
        }
    }

    function censorUrl(value) {
        try {
            const url = new URL(value);
            const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
            if (hash.has("token")) {
                hash.set("token", "••••");
                const censoredHash = hash.toString().replace(/%E2%80%A2/gi, "•");
                url.hash = "";
                return `${url.href}#${censoredHash}`;
            }
            return url.href;
        } catch {
            return String(value || "").replace(/(#token=)[^&]*/i, "$1••••");
        }
    }

    function consumeAuthFragment(locationLike, historyLike) {
        if (!locationLike || !locationLike.hash) return { token: "", cleanUrl: "" };
        try {
            const params = new URLSearchParams(String(locationLike.hash).replace(/^#/, ""));
            const token = String(params.get("token") || "").trim();
            if (!token) return { token: "", cleanUrl: "" };
            params.delete("token");
            const remaining = params.toString();
            const cleanUrl = `${locationLike.pathname || "/"}${locationLike.search || ""}${remaining ? `#${remaining}` : ""}`;
            if (historyLike && typeof historyLike.replaceState === "function") {
                historyLike.replaceState(null, "", cleanUrl);
            }
            return { token, cleanUrl };
        } catch {
            return { token: "", cleanUrl: "" };
        }
    }

    function withAuthFragment(url, token) {
        const clean = String(token || "").trim();
        const parsed = new URL(url);
        if (clean) {
            const params = new URLSearchParams(parsed.hash.replace(/^#/, ""));
            params.set("token", clean);
            parsed.hash = params.toString();
        }
        return parsed.href;
    }

    function selectRemoteBase(status, currentOrigin) {
        const candidates = Array.isArray(status?.urls?.lan) ? status.urls.lan : [];
        let chosen = candidates.find(item => {
            try { return new URL(item.studio || item.remote || item.gfx || "").hostname === new URL(currentOrigin).hostname; } catch { return false; }
        });
        chosen ||= candidates[0];
        if (chosen) {
            const raw = chosen.studio || chosen.remote || chosen.gfx;
            try {
                const url = new URL(raw);
                return { origin: url.origin, iface: chosen.iface || "", ip: chosen.ip || url.hostname, loopback: false };
            } catch {}
        }
        const direct = status?.urls?.local || currentOrigin;
        try {
            const url = bridgeUrlToHttp(direct) || new URL(direct);
            return { origin: url.origin, iface: "Host", ip: url.hostname, loopback: isLoopbackHost(url.hostname) };
        } catch {
            return { origin: "http://127.0.0.1:8993", iface: "Host", ip: "127.0.0.1", loopback: true };
        }
    }

    function normalizeOutputs(outputs) {
        const seen = new Set();
        return (Array.isArray(outputs) ? outputs : []).filter(output => output && output.id && !seen.has(String(output.id)) && seen.add(String(output.id)))
            .map(output => ({
                id: String(output.id),
                name: String(output.name || output.id),
                renderer: output.renderer || "webpage",
                bgMode: output.bgMode || "transparent"
            }));
    }

    function enumerateRemoteEntries({ baseUrl, outputs = [], token = "", authEnabled = false } = {}) {
        const origin = String(baseUrl || "").replace(/\/+$/, "");
        if (!origin) return [];
        const add = (url) => withAuthFragment(url, authEnabled ? token : "");
        const entries = [
            { id: "remotes", group: "Devices", label: "Remote Access / Link This Device", description: "Shareable LAN entry page", url: add(`${origin}/remotes`) },
            { id: "studio", group: "Studio", label: "Main Studio", description: "Full ATEM-PROG Studio interface", url: add(`${origin}/`) },
            { id: "remote", group: "Devices", label: "Touch Switcher Remote", description: "iPad and phone control", url: add(`${origin}/remote.html`) }
        ];
        normalizeOutputs(outputs).forEach(output => {
            if (output.renderer === "atemMp") return;
            const query = new URLSearchParams({ out: output.id, bg: output.bgMode || "transparent" });
            const direct = `${origin}/gfx?${query.toString()}`;
            entries.push({
                id: `gfx-${output.id}`,
                group: "GFX Outputs",
                label: `${output.name} — Composited`,
                description: `Configured webpage output · ${output.bgMode || "transparent"}`,
                url: add(direct)
            });
            const fill = new URLSearchParams({ out: output.id, bg: "lumaBlack", role: "fill" });
            const key = new URLSearchParams({ out: output.id, bg: "keyMatte", role: "key" });
            entries.push({
                id: `gfx-${output.id}-pair`,
                group: "GFX Fill + Key",
                label: `${output.name} — Fill + Key Pair`,
                description: "Two browser sources: luma-black fill and key matte",
                url: add(`${origin}/gfx?${fill.toString()}`),
                pairUrl: add(`${origin}/gfx?${key.toString()}`),
                isPair: true
            });
        });
        return entries;
    }

    function qrGfMultiply(x, y) {
        let z = 0;
        for (let i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >>> 7) * 0x11d);
            z ^= ((y >>> i) & 1) * x;
        }
        return z;
    }

    function qrReedSolomonGenerator(degree) {
        let out = [1];
        let root = 1;
        for (let i = 0; i < degree; i++) {
            const next = new Array(out.length + 1).fill(0);
            for (let j = 0; j < out.length; j++) {
                next[j] ^= out[j];
                next[j + 1] ^= qrGfMultiply(out[j], root);
            }
            out = next;
            root = qrGfMultiply(root, 2);
        }
        return out;
    }

    function qrRemainder(data, divisor) {
        const result = [...data, ...new Array(divisor.length - 1).fill(0)];
        for (let i = 0; i < data.length; i++) {
            const factor = result[i];
            if (!factor) continue;
            divisor.forEach((coef, j) => { result[i + j] ^= qrGfMultiply(coef, factor); });
        }
        return result.slice(data.length);
    }

    function appendBits(parts, value, count) {
        for (let i = count - 1; i >= 0; i--) parts.push((value >>> i) & 1);
    }

    function qrEncodeCodewords(text, version) {
        const utf8 = typeof TextEncoder !== "undefined" ? new TextEncoder().encode(text) : new Uint8Array(unescape(encodeURIComponent(text)).split("").map(ch => ch.charCodeAt(0)));
        if (utf8.length > QR_BYTE_CAPACITIES[version - 1]) throw new Error("QR content is too long.");
        const bits = [];
        appendBits(bits, 4, 4);
        appendBits(bits, utf8.length, version <= 9 ? 8 : 16);
        utf8.forEach(b => appendBits(bits, b, 8));
        const maxData = QR_RS_BLOCKS[version - 1].reduce((sum, block) => sum + block[0], 0);
        const capacity = maxData * 8;
        appendBits(bits, 0, Math.min(4, capacity - bits.length));
        while (bits.length % 8) bits.push(0);
        const data = [];
        for (let i = 0; i < bits.length; i += 8) {
            let value = 0;
            for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
            data.push(value);
        }
        for (let i = 0; data.length < maxData; i++) data.push(i % 2 ? 0x11 : 0xec);

        const blocks = [];
        let offset = 0;
        for (const [dataLen, eccLen] of QR_RS_BLOCKS[version - 1]) {
            const chunk = data.slice(offset, offset + dataLen);
            offset += dataLen;
            blocks.push({ data: chunk, ecc: qrRemainder(chunk, qrReedSolomonGenerator(eccLen)) });
        }
        const out = [];
        const maxDataLen = Math.max(...blocks.map(block => block.data.length));
        const maxEccLen = Math.max(...blocks.map(block => block.ecc.length));
        for (let i = 0; i < maxDataLen; i++) blocks.forEach(block => { if (i < block.data.length) out.push(block.data[i]); });
        for (let i = 0; i < maxEccLen; i++) blocks.forEach(block => { if (i < block.ecc.length) out.push(block.ecc[i]); });
        return out;
    }

    function createQrMatrix(text) {
        const clean = String(text || "");
        const bytes = typeof TextEncoder !== "undefined" ? new TextEncoder().encode(clean).length : unescape(encodeURIComponent(clean)).length;
        const version = QR_BYTE_CAPACITIES.findIndex(cap => bytes <= cap) + 1;
        if (!version) throw new Error(`QR content exceeds ${QR_BYTE_CAPACITIES[QR_BYTE_CAPACITIES.length - 1]} UTF-8 bytes.`);
        const size = version * 4 + 17;
        const modules = Array.from({ length: size }, () => Array(size).fill(false));
        const isFunction = Array.from({ length: size }, () => Array(size).fill(false));
        const set = (x, y, dark) => {
            if (x >= 0 && x < size && y >= 0 && y < size) {
                modules[y][x] = !!dark;
                isFunction[y][x] = true;
            }
        };
        const finder = (x, y) => {
            for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
                const dist = Math.max(Math.abs(dx), Math.abs(dy));
                const xx = x + dx + 3;
                const yy = y + dy + 3;
                set(xx, yy, dist !== 2 && dist !== 4);
            }
        };
        finder(0, 0);
        finder(size - 7, 0);
        finder(0, size - 7);
        for (let i = 8; i < size - 8; i++) {
            set(i, 6, i % 2 === 0);
            set(6, i, i % 2 === 0);
        }
        const drawAlignment = (x, y) => {
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
                set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            }
        };
        QR_ALIGNMENT[version - 1].forEach((y, yi) => QR_ALIGNMENT[version - 1].forEach((x, xi) => {
            if ((yi === 0 && xi === 0) || (yi === 0 && xi === QR_ALIGNMENT[version - 1].length - 1) ||
                (yi === QR_ALIGNMENT[version - 1].length - 1 && xi === 0)) return;
            drawAlignment(x, y);
        }));
        set(8, size - 8, true);

        function drawFormat(mask) {
            const data = (1 << 3) | mask;
            let rem = data;
            for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
            const bits = ((data << 10) | rem) ^ 0x5412;
            for (let i = 0; i <= 5; i++) set(8, i, (bits >>> i) & 1);
            set(8, 7, (bits >>> 6) & 1);
            set(8, 8, (bits >>> 7) & 1);
            set(7, 8, (bits >>> 8) & 1);
            for (let i = 9; i < 15; i++) set(14 - i, 8, (bits >>> i) & 1);
            for (let i = 0; i < 8; i++) set(size - 1 - i, 8, (bits >>> i) & 1);
            for (let i = 8; i < 15; i++) set(8, size - 15 + i, (bits >>> i) & 1);
            set(8, size - 8, true);
        }
        drawFormat(0);
        if (version >= 7) {
            let rem = version;
            for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
            const bits = (version << 12) | rem;
            for (let i = 0; i < 18; i++) {
                const bit = (bits >>> i) & 1;
                const a = size - 11 + (i % 3);
                const b = Math.floor(i / 3);
                set(a, b, bit);
                set(b, a, bit);
            }
        }
        const codewords = qrEncodeCodewords(clean, version);
        let bitIndex = 0;
        for (let right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let vert = 0; vert < size; vert++) {
                const upward = ((right + 1) & 2) === 0;
                const y = upward ? size - 1 - vert : vert;
                for (let j = 0; j < 2; j++) {
                    const x = right - j;
                    if (isFunction[y][x]) continue;
                    let bit = false;
                    if (bitIndex < codewords.length * 8) {
                        bit = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
                        bitIndex++;
                    }
                    modules[y][x] = bit ^ ((x + y) % 2 === 0);
                }
            }
        }
        return modules;
    }

    function qrToSvg(text, { size = 256, margin = 4, dark = "#000000", light = "#ffffff" } = {}) {
        const matrix = createQrMatrix(text);
        const extent = matrix.length + margin * 2;
        let path = "";
        matrix.forEach((row, y) => row.forEach((bit, x) => {
            if (bit) path += `M${x + margin} ${y + margin}h1v1h-1z`;
        }));
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${extent} ${extent}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${extent}" height="${extent}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
    }

    return {
        isLoopbackHost,
        bridgeUrlToHttp,
        censorUrl,
        consumeAuthFragment,
        withAuthFragment,
        selectRemoteBase,
        normalizeOutputs,
        enumerateRemoteEntries,
        createQrMatrix,
        qrToSvg
    };
});

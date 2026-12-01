const AtemRemoteAccessTestSuite = (() => {
    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }
    function equal(actual, expected, message) {
        if (actual !== expected) throw new Error(`${message}: expected ${expected}, got ${actual}`);
    }

    async function runAll() {
        const tests = [
            {
                name: "builds private-LAN device, output and fill/key links with censored display",
                fn() {
                    const entries = RemoteAccess.enumerateRemoteEntries({
                        baseUrl: "http://192.168.1.50:8993",
                        token: "secret-session-token",
                        authEnabled: true,
                        outputs: [
                            { id: "program", name: "Program", renderer: "webpage", bgMode: "transparent" },
                            { id: "backup", name: "Backup", renderer: "atemMp", bgMode: "transparent" }
                        ]
                    });
                    const ids = entries.map(entry => entry.id);
                    assert(ids.includes("remotes") && ids.includes("studio") && ids.includes("remote"), "core remote links are enumerated");
                    assert(ids.includes("gfx-program") && ids.includes("gfx-program-pair"), "web GFX direct and pair links are enumerated");
                    assert(!ids.includes("gfx-backup"), "ATEM media-pool-only output is not advertised as a webpage");
                    const direct = entries.find(entry => entry.id === "gfx-program");
                    assert(direct.url.includes("/gfx?out=program") && direct.url.includes("#token=secret-session-token"), "GFX URL preserves query and auth fragment");
                    assert(RemoteAccess.censorUrl(direct.url).includes("#token=••••"), "display censor hides auth fragment");
                    assert(!RemoteAccess.censorUrl(direct.url).includes("secret-session-token"), "display censor never reveals token");
                }
            },
            {
                name: "consumes and strips auth fragment without losing unrelated URL state",
                fn() {
                    let replacement = "";
                    const loc = {
                        pathname: "/gfx",
                        search: "?out=program&bg=transparent",
                        hash: "#token=session-secret&panel=live"
                    };
                    const consumed = RemoteAccess.consumeAuthFragment(loc, {
                        replaceState(_, __, url) { replacement = url; }
                    });
                    equal(consumed.token, "session-secret", "token consumed");
                    equal(replacement, "/gfx?out=program&bg=transparent#panel=live", "address bar replacement");
                    assert(!replacement.includes("session-secret"), "stripped address bar contains no token");
                }
            },
            {
                name: "selects an externally reachable LAN origin and warns for loopback fallback",
                fn() {
                    const selected = RemoteAccess.selectRemoteBase({
                        urls: {
                            local: "http://127.0.0.1:8993/",
                            lan: [{ iface: "Wi-Fi", ip: "192.168.4.22", studio: "http://192.168.4.22:8993/#token=hidden" }]
                        }
                    }, "http://127.0.0.1:8993/launcher.html");
                    equal(selected.origin, "http://192.168.4.22:8993", "LAN origin selected");
                    assert(!selected.loopback, "selected LAN origin is externally reachable");
                    assert(RemoteAccess.selectRemoteBase({ urls: { local: "http://127.0.0.1:8993/" } }, "http://127.0.0.1:8993").loopback, "loopback fallback is marked");
                }
            },
            {
                name: "generates deterministic offline QR SVG with finder patterns",
                fn() {
                    const url = "http://192.168.1.20:8993/remotes#token=offline-session";
                    const first = RemoteAccess.createQrMatrix(url);
                    const second = RemoteAccess.createQrMatrix(url);
                    assert(first.length >= 21 && first.every(row => row.length === first.length), "square QR matrix generated");
                    assert(first[0][0] && first[0][6] && !first[0][7], "top-left finder and separator rendered");
                    equal(JSON.stringify(first), JSON.stringify(second), "QR output is deterministic");
                    const svg = RemoteAccess.qrToSvg(url, { size: 180 });
                    assert(svg.startsWith("<svg") && svg.includes('viewBox="0 0') && svg.includes('fill="#000000"'), "offline SVG QR generated");
                    assert(!svg.includes("offline-session"), "QR SVG does not include URL plaintext");
                }
            }
        ];
        const rows = [];
        for (const test of tests) {
            const started = performance.now();
            try {
                await test.fn();
                rows.push({ name: test.name, status: "pass", ms: Math.round(performance.now() - started) });
            } catch (error) {
                rows.push({ name: test.name, status: "fail", ms: Math.round(performance.now() - started), message: error.message });
            }
        }
        return {
            results: [{ name: "18. Remote Access URL, Auth & Offline QR", tests: rows }],
            passed: rows.filter(row => row.status === "pass").length,
            failed: rows.filter(row => row.status === "fail").length,
            skipped: 0,
            total: rows.length
        };
    }
    return { runAll };
})();

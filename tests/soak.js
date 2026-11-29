// =========================================================================
// AUTOMATED BRIDGE SOAK & STRESS HARNESS (tests/soak.js)
// Exercises continuous WebSocket state publishing, correlated HTTP action
// acks, SSE /api/events diff streaming, outbound UDP OSC feedback, and
// memory stability against a spawned bridge/server.js process.
//
// Usage:
//   node tests/soak.js [--duration=5] [--interval=100] [--port=0]
// =========================================================================

const assert = require("assert");
const path = require("path");
const http = require("http");
const net = require("net");
const dgram = require("dgram");
const { spawn } = require("child_process");
const WebSocket = require(path.join(__dirname, "..", "bridge", "node_modules", "ws"));
const { parseOscPacket } = require(path.join(__dirname, "..", "bridge", "osc-api.js"));

function parseArgs(argv) {
    const out = { durationSec: 5, intervalMs: 120, port: 0 };
    for (const arg of argv.slice(2)) {
        const m = arg.match(/^--(duration|interval|port)=(.+)$/);
        if (!m) continue;
        const val = Number(m[2]);
        if (m[1] === "duration" && Number.isFinite(val) && val > 0) out.durationSec = val;
        if (m[1] === "interval" && Number.isFinite(val) && val >= 20) out.intervalMs = val;
        if (m[1] === "port" && Number.isInteger(val) && val > 0) out.port = val;
    }
    return out;
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, "127.0.0.1", () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on("error", reject);
    });
}

function httpRequest(port, reqPath, method = "GET", jsonBody = null) {
    return new Promise((resolve, reject) => {
        const bodyStr = jsonBody !== null ? JSON.stringify(jsonBody) : null;
        const req = http.request({
            host: "127.0.0.1",
            port,
            path: reqPath,
            method,
            headers: bodyStr !== null ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(bodyStr)
            } : {}
        }, (res) => {
            let raw = "";
            res.on("data", c => { raw += c; });
            res.on("end", () => {
                let data = null;
                try { data = raw ? JSON.parse(raw) : null; } catch {}
                resolve({ status: res.statusCode, data, raw });
            });
        });
        req.on("error", reject);
        if (bodyStr !== null) req.write(bodyStr);
        req.end();
    });
}

async function waitForHealth(port, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await httpRequest(port, "/api/health");
            if (res.status === 200 && res.data?.ok) return res.data;
        } catch {}
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for bridge /api/health on port ${port}`);
}

async function runSoak() {
    const opts = parseArgs(process.argv);
    const port = opts.port || await getFreePort();
    const udpRecv = dgram.createSocket("udp4");
    await new Promise((resolve) => udpRecv.bind(0, "127.0.0.1", resolve));
    const udpPort = udpRecv.address().port;

    let oscPackets = 0;
    let lastOscAddress = "";
    udpRecv.on("message", (buf) => {
        const parsed = parseOscPacket(buf);
        if (parsed) {
            oscPackets++;
            lastOscAddress = parsed.address;
        }
    });

    console.log(`\n=== ATEM-PROG BRIDGE SOAK TEST (${opts.durationSec}s, port=${port}, udp=${udpPort}) ===`);
    const child = spawn(process.execPath, [path.join(__dirname, "..", "bridge", "server.js")], {
        env: {
            ...process.env,
            ATEM_BRIDGE_HOST: "127.0.0.1",
            ATEM_BRIDGE_PORT: String(port),
            ATEM_OSC_FEEDBACK: `127.0.0.1:${udpPort}`
        },
        stdio: ["ignore", "pipe", "pipe"]
    });

    let childStderr = "";
    child.stderr.on("data", (d) => { childStderr += String(d); });

    let studioWs = null;
    let remoteWs = null;
    let sseReq = null;

    try {
        const initialHealth = await waitForHealth(port);
        const startRssMb = initialHealth.metrics?.rssMb || 0;

        // 1. Connect SSE feedback listener
        let sseSnapshots = 0;
        let sseDiffs = 0;
        await new Promise((resolve, reject) => {
            sseReq = http.get({ host: "127.0.0.1", port, path: "/api/events" }, (res) => {
                assert.strictEqual(res.statusCode, 200, "SSE /api/events returned 200");
                let buf = "";
                res.on("data", (chunk) => {
                    buf += chunk.toString("utf8");
                    const frames = buf.split("\n\n");
                    buf = frames.pop() || "";
                    for (const f of frames) {
                        if (f.includes("event: snapshot")) {
                            sseSnapshots++;
                            resolve();
                        } else if (f.includes("event: diff")) {
                            sseDiffs++;
                        }
                    }
                });
            });
            sseReq.on("error", reject);
            setTimeout(() => reject(new Error("SSE snapshot timeout")), 3000);
        });

        // 2. Connect Studio WS client + passive Remote WS client
        studioWs = new WebSocket(`ws://127.0.0.1:${port}`);
        remoteWs = new WebSocket(`ws://127.0.0.1:${port}`);
        await Promise.all([
            new Promise((r, j) => { studioWs.once("open", r); studioWs.once("error", j); }),
            new Promise((r, j) => { remoteWs.once("open", r); remoteWs.once("error", j); })
        ]);

        let remoteReceivedAction = 0;
        remoteWs.on("message", (raw) => {
            const msg = JSON.parse(raw.toString("utf8"));
            if (msg.type === "remoteAction" || msg.type === "oscAction") remoteReceivedAction++;
        });

        studioWs.on("message", (raw) => {
            const msg = JSON.parse(raw.toString("utf8"));
            if (msg.type === "remoteAction" && msg.reqId) {
                studioWs.send(JSON.stringify({ cmd: "actionResult", reqId: msg.reqId, ok: true, action: msg.action?.type || "ok" }));
            } else if (msg.type === "oscAction" && msg.reqId) {
                const ok = !String(msg.address || "").includes("invalid");
                studioWs.send(JSON.stringify({
                    cmd: "actionResult",
                    reqId: msg.reqId,
                    ok,
                    action: ok ? "osc.ok" : null,
                    error: ok ? null : "Rejected invalid test OSC"
                }));
            }
        });

        const buildMockStudio = (cycle) => ({
            projectName: "Soak Test Show",
            mixEffects: [{
                index: 0,
                program: cycle % 2 === 0 ? "input1" : "input2",
                preview: cycle % 2 === 0 ? "input2" : "input1",
                ftb: false,
                transitionStyle: "Mix",
                transitionRate: 25,
                usks: [{ index: 0, enabled: cycle % 3 === 0, source: "input3" }],
                sources: [
                    { id: "input1", shortName: "CAM1", name: "Cam 1" },
                    { id: "input2", shortName: "CAM2", name: "Cam 2" }
                ]
            }],
            dsks: [{ id: 0, enabled: cycle % 4 === 0, tie: false, source: "mediaPlayer1" }],
            auxOutputs: [{ id: 1, label: "AUX 1", source: "me1Program", shortName: "ME1", sourceName: "ME1 PGM" }],
            streaming: { status: "streaming" },
            recording: { status: "idle" },
            gfx: { mode: "webpage", cues: [{ id: "c1", onAir: cycle % 2 === 1, timer: { display: `00:${String(cycle % 60).padStart(2, "0")}`, running: true, messageVisible: false } }] },
            cueStack: { activeIndex: cycle % 2, standbyIndex: (cycle + 1) % 2, count: 2, activeCue: { number: String((cycle % 2) + 1), title: `Cue ${(cycle % 2) + 1}` }, standbyCue: { number: "2", title: "Next" }, cues: [] },
            audio: { system: "fairlight", master: { gainDb: 0, followFadeToBlack: false }, channels: [{ key: "1", id: 1, label: "CAM 1", gainDb: 0, balance: 0, mixOption: cycle % 2 === 0 ? "on" : "afv" }] }
        });

        // Seed initial state so Studio WS is tagged before action loop
        studioWs.send(JSON.stringify({ cmd: "publishStudioState", studio: buildMockStudio(0) }));
        await new Promise(r => setTimeout(r, 80));

        // 3. Timed soak loop
        const deadline = Date.now() + opts.durationSec * 1000;
        let cycles = 0;
        let ackOk = 0;
        let ackErr = 0;

        while (Date.now() < deadline) {
            cycles++;
            studioWs.send(JSON.stringify({ cmd: "publishStudioState", studio: buildMockStudio(cycles) }));

            const rOk = await httpRequest(port, "/api/action", "POST", { type: "me.cut", me: 0 });
            assert.strictEqual(rOk.status, 200, `Cycle ${cycles}: valid action expected 200, got ${rOk.status}`);
            assert.strictEqual(rOk.data?.ok, true);
            assert.strictEqual(rOk.data?.pending, undefined, "Studio ack completed without pending timeout");
            ackOk++;

            const rBad = await httpRequest(port, "/api/action", "POST", { osc: "/atem/invalid/test" });
            assert.strictEqual(rBad.status, 400, `Cycle ${cycles}: invalid OSC expected 400, got ${rBad.status}`);
            assert.strictEqual(rBad.data?.ok, false);
            ackErr++;

            const rVars = await httpRequest(port, "/api/variables");
            assert.strictEqual(rVars.status, 200);
            assert.strictEqual(rVars.data?.ok, true);

            await new Promise(r => setTimeout(r, opts.intervalMs));
        }

        const endHealthRes = await httpRequest(port, "/api/health");
        assert.strictEqual(endHealthRes.status, 200);
        const h = endHealthRes.data;

        assert.strictEqual(sseSnapshots, 1, "SSE delivered initial snapshot");
        assert(sseDiffs >= 1, `SSE delivered incremental diffs (${sseDiffs})`);
        assert(oscPackets >= 1, `UDP OSC feedback packets received (${oscPackets}, last=${lastOscAddress})`);
        assert.strictEqual(remoteReceivedAction, 0, "Passive Remote WS never received Studio-targeted remoteAction commands");
        assert(h.metrics.actionsDispatched >= ackOk + ackErr, "Health metrics tracked dispatched actions");

        console.log(`  [PASS] Cycles: ${cycles} · Acks OK/400: ${ackOk}/${ackErr} · SSE Diffs: ${sseDiffs} · UDP OSC Pkts: ${oscPackets}`);
        console.log(`  [PASS] RSS Start->End: ${startRssMb} MB -> ${h.metrics.rssMb} MB (heapUsed=${h.metrics.heapUsedMb} MB)`);
    } finally {
        try { sseReq?.destroy(); } catch {}
        try { studioWs?.close(); } catch {}
        try { remoteWs?.close(); } catch {}
        try { udpRecv.close(); } catch {}
        try { await httpRequest(port, "/api/shutdown", "POST", {}); } catch {}
        await new Promise(r => setTimeout(r, 350));
        if (child.exitCode === null) {
            try { child.kill(); } catch {}
        }
        if (childStderr.trim()) {
            console.warn("Bridge stderr:", childStderr.trim());
        }
    }
    console.log("=== SOAK TEST COMPLETE ===\n");
}

runSoak().catch((err) => {
    console.error("SOAK TEST FAILED:", err);
    process.exit(1);
});

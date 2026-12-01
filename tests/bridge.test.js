// =========================================================================
// NODE BRIDGE PROTOCOL, SCALING & COALESCING TEST SUITE (tests/bridge.test.js)
// Runs in Node via tests/run-tests.js. Exercises bridge/server.js directly
// against a mock atem-connection instance (zero network/hardware dependency).
// =========================================================================

const assert = require("assert");
const path = require("path");
const dgram = require("dgram");
const { EventEmitter } = require("events");
const { Readable, Writable } = require("stream");
const {
    buildCompactHardwareSnapshotFor,
    executeAtemCommand,
    parseOscPacket,
    parseOscMessages,
    handleCompanionApiRequest,
    createOscFeedbackSender,
    isOscSourceAllowed,
    isAllowedWsOrigin,
    isAllowedHttpMutationRequest,
    handleHttpRequest,
    MAX_OSC_TARGETS,
    MIN_TOKEN_LENGTH,
    createBridgeAuth,
    encodeOscPacket,
    buildFeedbackVariables,
    buildOscFeedbackMap,
    diffMaps,
    findRemovedKeys,
    buildHealthPayload
} = require(path.join(__dirname, "..", "bridge", "server.js"));
const { createBusMappingStore } = require(path.join(__dirname, "..", "bridge", "bus-mapping.js"));
const { discoverBlackmagicDevices } = require(path.join(__dirname, "..", "bridge", "discovery.js"));

function createMockWs() {
    const msgs = [];
    return {
        msgs,
        send(raw) {
            msgs.push(JSON.parse(raw));
        }
    };
}

function createMockAtem({ sendDelayMs = 0 } = {}) {
    const calls = [];
    const record = (method, args, extra = {}) => {
        calls.push({ method, args, ...extra });
        if (sendDelayMs > 0) return new Promise(r => setTimeout(r, sendDelayMs));
        return Promise.resolve();
    };
    return {
        calls,
        state: {},
        changeProgramInput: (...a) => record("changeProgramInput", a),
        changePreviewInput: (...a) => record("changePreviewInput", a),
        cut: (...a) => record("cut", a),
        autoTransition: (...a) => record("autoTransition", a),
        fadeToBlack: (...a) => record("fadeToBlack", a),
        setFadeToBlackRate: (...a) => record("setFadeToBlackRate", a),
        setTransitionPosition: (...a) => record("setTransitionPosition", a),
        setTransitionStyle: (...a) => record("setTransitionStyle", a),
        setDipTransitionSettings: (...a) => record("setDipTransitionSettings", a),
        setWipeTransitionSettings: (...a) => record("setWipeTransitionSettings", a),
        setDVETransitionSettings: (...a) => record("setDVETransitionSettings", a),
        setMixTransitionSettings: (...a) => record("setMixTransitionSettings", a),
        previewTransition: (...a) => record("previewTransition", a),
        setColorGeneratorColour: (...a) => record("setColorGeneratorColour", a),
        setAuxSource: (...a) => record("setAuxSource", a),
        setDownstreamKeyOnAir: (...a) => record("setDownstreamKeyOnAir", a),
        setDownstreamKeyTie: (...a) => record("setDownstreamKeyTie", a),
        autoDownstreamKey: (...a) => record("autoDownstreamKey", a),
        setDownstreamKeyFillSource: (...a) => record("setDownstreamKeyFillSource", a),
        setDownstreamKeyCutSource: (...a) => record("setDownstreamKeyCutSource", a),
        setDownstreamKeyRate: (...a) => record("setDownstreamKeyRate", a),
        setDownstreamKeyGeneralProperties: (...a) => record("setDownstreamKeyGeneralProperties", a),
        setDownstreamKeyMaskSettings: (...a) => record("setDownstreamKeyMaskSettings", a),
        setUpstreamKeyerOnAir: (...a) => record("setUpstreamKeyerOnAir", a),
        setUpstreamKeyerFillSource: (...a) => record("setUpstreamKeyerFillSource", a),
        setUpstreamKeyerCutSource: (...a) => record("setUpstreamKeyerCutSource", a),
        setUpstreamKeyerType: (...a) => record("setUpstreamKeyerType", a),
        setUpstreamKeyerLumaSettings: (...a) => record("setUpstreamKeyerLumaSettings", a),
        setUpstreamKeyerChromaSettings: (...a) => record("setUpstreamKeyerChromaSettings", a),
        setUpstreamKeyerPatternSettings: (...a) => record("setUpstreamKeyerPatternSettings", a),
        setUpstreamKeyerMaskSettings: (...a) => record("setUpstreamKeyerMaskSettings", a),
        setUpstreamKeyerDVESettings: (...a) => record("setUpstreamKeyerDVESettings", a),
        storeUpstreamKeyerFlyKeyKeyframe: (...a) => record("storeUpstreamKeyerFlyKeyKeyframe", a),
        runUpstreamKeyerFlyKeyTo: (...a) => record("runUpstreamKeyerFlyKeyTo", a),
        setSuperSourceBoxSettings: (...a) => record("setSuperSourceBoxSettings", a),
        setSuperSourceProperties: (...a) => record("setSuperSourceProperties", a),
        setMultiViewerProperties: (...a) => record("setMultiViewerProperties", a),
        setMultiViewerWindowSource: (...a) => record("setMultiViewerWindowSource", a),
        setMultiViewerWindowSafeAreaEnabled: (...a) => record("setMultiViewerWindowSafeAreaEnabled", a),
        setMultiViewerWindowVuEnabled: (...a) => record("setMultiViewerWindowVuEnabled", a),
        setMediaPlayerSource: (...a) => record("setMediaPlayerSource", a),
        setInputSettings: (...a) => record("setInputSettings", a),
        startStreaming: (...a) => record("startStreaming", a),
        stopStreaming: (...a) => record("stopStreaming", a),
        setStreamingService: (...a) => record("setStreamingService", a),
        setStreamingAudioBitrates: (...a) => record("setStreamingAudioBitrates", a),
        startRecording: (...a) => record("startRecording", a),
        stopRecording: (...a) => record("stopRecording", a),
        setRecordingSettings: (...a) => record("setRecordingSettings", a),
        setEnableISORecording: (...a) => record("setEnableISORecording", a),
        switchRecordingDisk: (...a) => record("switchRecordingDisk", a),
        sendCommands: (cmds) => record("sendCommands", [cmds.map(c => ({
            rawName: c.constructor?.rawName,
            ssrcId: c.ssrcId,
            boxId: c.boxId,
            props: { ...c.properties }
        }))])
    };
}

async function runBridgeTests() {
    // mDNS discovery must listen on the standard multicast port and join the selected adapter.
    {
        const calls = { memberships: [], multicastInterfaces: [], sends: [] };
        class MockMdnsSocket extends EventEmitter {
            bind(options, callback) {
                calls.bind = options;
                setImmediate(callback);
            }
            addMembership(group, address) {
                calls.memberships.push([group, address]);
            }
            setMulticastTTL(ttl) {
                calls.multicastTtl = ttl;
            }
            setMulticastInterface(address) {
                calls.multicastInterfaces.push(address);
            }
            send(packet, offset, length, port, address) {
                calls.sends.push({ packet, offset, length, port, address });
            }
            close() {
                calls.closed = true;
            }
        }

        const devices = await discoverBlackmagicDevices(10, "192.168.10.20", {
            createSocket: () => new MockMdnsSocket(),
            networkInterfaces: {
                Ethernet: [{ family: "IPv4", address: "192.168.10.20", internal: false }]
            }
        });
        assert.deepStrictEqual(devices, [], "Timed out discovery returns an empty result when no ATEM advertises");
        assert.deepStrictEqual(calls.bind, { port: 5353, address: "0.0.0.0" }, "mDNS receiver binds the standard port");
        assert.deepStrictEqual(calls.memberships, [["224.0.0.251", "192.168.10.20"]], "mDNS group joined on the selected interface");
        assert.deepStrictEqual(calls.multicastInterfaces, ["192.168.10.20"], "mDNS query uses the selected interface");
        assert.strictEqual(calls.sends[0].port, 5353, "mDNS query targets the standard responder port");
        assert.strictEqual(calls.sends[0].address, "224.0.0.251", "mDNS query uses the multicast group");
        assert.strictEqual(calls.multicastTtl, 255, "mDNS query uses link-local TTL");
        assert.strictEqual(calls.closed, true, "mDNS socket closes after the scan");
    }

    // 1. Outbound command execution & integer scaling verification
    {
        const mockAtem = createMockAtem();
        const ws = createMockWs();
        const ctx = { atem: mockAtem, isConnected: true };

        await executeAtemCommand(ws, { cmd: "setProgram", me: 1, input: 4 }, ctx);
        await executeAtemCommand(ws, { cmd: "setPreview", me: 1, input: 5 }, ctx);
        await executeAtemCommand(ws, { cmd: "cut", me: 0 }, ctx);
        await executeAtemCommand(ws, { cmd: "auto", me: 0 }, ctx);
        await executeAtemCommand(ws, { cmd: "ftb", me: 0 }, ctx);
        await executeAtemCommand(ws, { cmd: "setFTBRate", me: 0, rate: 45 }, ctx);
        await executeAtemCommand(ws, { cmd: "setTransitionPosition", me: 0, position: 6250 }, ctx);
        await executeAtemCommand(ws, { cmd: "setTransitionStyle", me: 0, style: "Wipe" }, ctx);
        await executeAtemCommand(ws, { cmd: "setTransitionRate", me: 0, style: "Wipe", rate: 30 }, ctx);
        await executeAtemCommand(ws, { cmd: "setPreviewTransition", me: 0, enabled: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setTransitionParam", me: 0, dipInput: 2002, wipePattern: "CircleIris", wipeReverse: true, dveEffect: "PushLeft", dveReverse: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setColorGenerator", index: 0, hue: 1200, saturation: 1000, luma: 500 }, ctx);
        await executeAtemCommand(ws, { cmd: "setAux", aux: 2, input: 10010 }, ctx);
        await executeAtemCommand(ws, { cmd: "setDSKGeneral", dsk: 0, preMultiply: true, clip: 650, gain: 750, invert: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setDSKMask", dsk: 0, enabled: true, top: 4500, bottom: -4500, left: -8000, right: 8000 }, ctx);
        await executeAtemCommand(ws, { cmd: "setUSKType", me: 0, usk: 1, keyType: "chroma", flyEnabled: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setUSKDVE", me: 0, usk: 0, x: -4.5, y: 2.25, size: 0.6 }, ctx);
        await executeAtemCommand(ws, { cmd: "storeUSKKeyframe", me: 0, usk: 0, slot: "B" }, ctx);
        await executeAtemCommand(ws, { cmd: "runUSKKeyframe", me: 0, usk: 0, target: "Full" }, ctx);
        await executeAtemCommand(ws, { cmd: "setSSBox", ss: 0, box: 1, enabled: true, source: 3, x: -8.5, y: 4.2, size: 0.45 }, ctx);
        await executeAtemCommand(ws, { cmd: "setSSArt", ss: 0, artFillSource: 3010, artOption: 1, artClip: 42, artGain: 68 }, ctx);
        await executeAtemCommand(ws, { cmd: "setMultiViewProps", mv: 0, layout: 3, swapPvwPgm: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setMultiViewWindow", mv: 0, win: 2, source: 10011 }, ctx);
        await executeAtemCommand(ws, { cmd: "setMultiViewWindowFlags", mv: 0, count: 4, safeTitle: true, audioMeter: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setMediaPlayerSource", player: 1, sourceType: 1, stillIndex: 7 }, ctx);
        await executeAtemCommand(ws, { cmd: "startStreaming" }, ctx);
        await executeAtemCommand(ws, { cmd: "stopStreaming" }, ctx);
        await executeAtemCommand(ws, { cmd: "setStreamingService", serviceName: "Twitch", url: "rtmp://live.twitch.tv/app", key: "k1", bitrates: [4500000, 7000000], audioBitrates: { lowBitrate: 96000, highBitrate: 192000 } }, ctx);
        await executeAtemCommand(ws, { cmd: "startRecording" }, ctx);
        await executeAtemCommand(ws, { cmd: "stopRecording" }, ctx);
        await executeAtemCommand(ws, { cmd: "setRecordingSettings", filename: "RecShow", workingSet1DiskId: 1, workingSet2DiskId: 2, recordInAllCameras: true }, ctx);
        await executeAtemCommand(ws, { cmd: "setISORecording", enabled: true }, ctx);
        await executeAtemCommand(ws, { cmd: "switchRecordingDisk" }, ctx);

        const byMethod = (m) => mockAtem.calls.find(c => c.method === m);
        assert.deepStrictEqual(byMethod("changeProgramInput").args, [4, 1]);
        assert.deepStrictEqual(byMethod("setTransitionPosition").args, [6250, 0]);
        assert.deepStrictEqual(byMethod("setWipeTransitionSettings").args, [{ rate: 30 }, 0]);
        assert.deepStrictEqual(byMethod("setColorGeneratorColour").args, [{ hue: 1200, saturation: 1000, luma: 500 }, 0]);
        assert.deepStrictEqual(byMethod("setUpstreamKeyerDVESettings").args, [{ positionX: -4500, positionY: 2250, sizeX: 600, sizeY: 600 }, 0, 0]);
        assert.deepStrictEqual(byMethod("storeUpstreamKeyerFlyKeyKeyframe").args, [0, 0, 2]);
        assert.deepStrictEqual(byMethod("runUpstreamKeyerFlyKeyTo").args, [0, 0, 3]);
        assert.deepStrictEqual(byMethod("setSuperSourceBoxSettings").args, [{ enabled: true, source: 3, x: -850, y: 420, size: 450 }, 1, 0]);
        assert.deepStrictEqual(byMethod("setSuperSourceProperties").args, [{ artFillSource: 3010, artOption: 1, artClip: 420, artGain: 680 }, 0]);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "setMultiViewerWindowSafeAreaEnabled").length, 4);
        assert.deepStrictEqual(byMethod("setMediaPlayerSource").args, [{ sourceType: 1, stillIndex: 7, clipIndex: 0 }, 1]);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "startStreaming").length, 1);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "stopStreaming").length, 1);
        assert.deepStrictEqual(byMethod("setStreamingService").args, [{ serviceName: "Twitch", url: "rtmp://live.twitch.tv/app", key: "k1", bitrates: [4500000, 7000000] }]);
        assert.deepStrictEqual(byMethod("setStreamingAudioBitrates").args, [96000, 192000]);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "startRecording").length, 1);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "stopRecording").length, 1);
        assert.deepStrictEqual(byMethod("setRecordingSettings").args, [{ filename: "RecShow", workingSet1DiskId: 1, workingSet2DiskId: 2, recordInAllCameras: true }]);
        assert.deepStrictEqual(byMethod("setEnableISORecording").args, [true]);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "switchRecordingDisk").length, 1);
        assert.strictEqual(ws.msgs.filter(m => m.type === "error").length, 0);
    }

    // 2. SuperSource batched sendCommands & latest-frame coalescing test
    {
        const mockAtem = createMockAtem({ sendDelayMs: 25 });
        const ws = createMockWs();
        const inFlight = new Map();
        const pending = new Map();
        const ctx = { atem: mockAtem, isConnected: true, ssBatchInFlight: inFlight, ssBatchPending: pending };

        // Fire 4 rapid frames while the first sendCommands is waiting for UDP ACK
        const p1 = executeAtemCommand(ws, {
            cmd: "setSSBoxesBatch",
            ss: 0,
            isFinal: false,
            boxes: [{ index: 0, enabled: true, x: -10, y: 0, size: 0.4 }, { index: 1, enabled: true, x: 10, y: 0, size: 0.4 }]
        }, ctx);
        const p2 = executeAtemCommand(ws, {
            cmd: "setSSBoxesBatch",
            ss: 0,
            isFinal: false,
            boxes: [{ index: 0, enabled: true, x: -6, y: 0, size: 0.45 }]
        }, ctx);
        const p3 = executeAtemCommand(ws, {
            cmd: "setSSBoxesBatch",
            ss: 0,
            isFinal: false,
            boxes: [{ index: 0, enabled: true, x: -2, y: 0, size: 0.48 }]
        }, ctx);
        const p4 = executeAtemCommand(ws, {
            cmd: "setSSBoxesBatch",
            ss: 0,
            isFinal: true,
            boxes: [{ index: 0, enabled: true, source: 5, x: 0, y: 0, size: 0.5 }]
        }, ctx);

        await Promise.all([p1, p2, p3, p4]);
        const sentBatches = mockAtem.calls.filter(c => c.method === "sendCommands");
        // Frame 1 executes immediately with 2 bundled commands; frames 2 & 3 collapse into frame 4!
        assert.strictEqual(sentBatches.length, 2, "Overlapping intermediate animation frames coalesced cleanly into 2 ATEM flushes");
        assert.strictEqual(sentBatches[0].args[0].length, 2, "First flush bundled 2 boxes into one sendCommands call");
        assert.strictEqual(sentBatches[0].args[0][0].rawName, "CSBP");
        assert.strictEqual(sentBatches[1].args[0][0].props.x, 0, "Final coalesced flush executed latest frame (x=0)");
        assert.strictEqual(sentBatches[1].args[0][0].props.source, 5, "Final coalesced flush included box source");
    }

    // 3. Selective pushConfig & buildCompactHardwareSnapshotFor test
    {
        const mockAtem = createMockAtem();
        const ws = createMockWs();
        const store = createBusMappingStore();
        store.ingestPacket("auSE", Buffer.from("00071f4101060006", "hex"));
        const auSs = Buffer.alloc(10);
        auSs.writeUInt8(0, 0); auSs.writeUInt8(0xc3, 1); auSs.writeUInt16BE(8001, 2); auSs.writeUInt16BE(1, 4);
        auSs.writeUInt16BE(6000, 6); auSs.writeUInt16BE(10010, 8);
        store.ingestPacket("auSS", auSs);

        mockAtem.state = {
            info: { productIdentifier: "Mock 4 M/E Constellation" },
            settings: { videoMode: 18, multiViewers: [] },
            colorGenerators: { 0: { hue: 0, saturation: 1000, luma: 500 } },
            inputs: { 8001: { longName: "Proj Out", shortName: "PRJ" } },
            video: { mixEffects: [], auxilliaries: [10010], downstreamKeyers: [], superSources: [] },
            media: { stillPool: [], players: [] },
            macro: { macroProperties: [] },
            streaming: {
                status: { state: 4, error: 0 },
                stats: { cacheUsed: 15, encodingBitrate: 7500000 },
                service: { serviceName: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2", key: "sk", bitrates: [6000000, 9000000] },
                duration: { hours: 0, minutes: 12, seconds: 34, frames: 0 }
            },
            recording: {
                status: { state: 1, error: 2, recordingTimeAvailable: 4200 },
                properties: { filename: "Capture01", workingSet1DiskId: 1, workingSet2DiskId: 0, recordInAllCameras: false },
                recordAllInputs: true,
                duration: { hours: 0, minutes: 5, seconds: 22, frames: 0 },
                disks: { 1: { diskId: 1, volumeName: "ATEM SSD", recordingTimeAvailable: 4200, status: 8 } }
            }
        };

        const ctx = { atem: mockAtem, isConnected: true, busMappingStore: store };
        await executeAtemCommand(ws, { cmd: "pullConfig" }, ctx);
        const pulled = ws.msgs.find(m => m.type === "fullConfig");
        assert(pulled && pulled.snapshot.product === "Mock 4 M/E Constellation");
        assert.strictEqual(pulled.snapshot.busFollowRules.length, 1);
        assert.strictEqual(pulled.snapshot.busFollowRules[0].substitutions["6000"], "10010");
        assert.strictEqual(pulled.snapshot.streaming.status, "streaming");
        assert.strictEqual(pulled.snapshot.streaming.duration.minutes, 12);
        assert.strictEqual(pulled.snapshot.recording.status, "recording");
        assert.strictEqual(pulled.snapshot.recording.recordAllInputs, true);
        assert.strictEqual(pulled.snapshot.recording.disks[0].volumeName, "ATEM SSD");

        await executeAtemCommand(ws, {
            cmd: "pushConfig",
            config: {
                inputs: [{ id: 1, longName: "Host Cam", shortName: "HOST" }],
                auxOutputs: [{ index: 0, source: 3, longName: "Stage", shortName: "STG" }],
                colorGenerators: [{ index: 0, hue: 1200, saturation: 800, luma: 500 }],
                dsks: [{ index: 0, fillSource: 3010, keySource: 3011, rate: 25, tie: true, preMultiply: true, clip: 500, gain: 500, invert: false }]
            }
        }, ctx);
        const done = ws.msgs.find(m => m.type === "pushComplete");
        assert(done && done.count === 4, "pushConfig reported 4 pushed items");

        const snap = buildCompactHardwareSnapshotFor(mockAtem.state, store);
        assert.strictEqual(snap.inputs["8001"].longName, "Proj Out");
    }

    // 4. Ethernet still capture (captureMediaPoolStill), downloadAllStills & scanInputsViaPgm
    {
        const rgba = Buffer.alloc(1920 * 1080 * 4, 255);
        const mockAtem = createMockAtem();
        mockAtem.state = {
            settings: { videoMode: 18 },
            video: { mixEffects: [{ programInput: 2 }] },
            media: {
                stillPool: [
                    { isUsed: true, hash: "h0", fileName: "Logo.bmp" },
                    { isUsed: false, hash: "" },
                    { isUsed: true, hash: "h2", fileName: "Slate.bmp" }
                ]
            }
        };
        mockAtem.captureMediaPoolStill = () => {
            mockAtem.calls.push({ method: "captureMediaPoolStill", args: [] });
            mockAtem.state.media.stillPool[1] = { isUsed: true, hash: "cap1", fileName: "Grab_2.bmp" };
            return Promise.resolve();
        };
        mockAtem.downloadStill = (slot, fmt) => {
            mockAtem.calls.push({ method: "downloadStill", args: [slot, fmt] });
            return Promise.resolve(rgba);
        };
        mockAtem.clearMediaPoolStill = (slot) => {
            mockAtem.calls.push({ method: "clearMediaPoolStill", args: [slot] });
            mockAtem.state.media.stillPool[slot] = { isUsed: false, hash: "" };
            return Promise.resolve();
        };

        const ws = createMockWs();
        const ctx = { atem: mockAtem, isConnected: true };

        // 4a. captureStill -> uses captureMediaPoolStill, detects slot 1, downloads RGBA, cleans temp slot
        await executeAtemCommand(ws, { cmd: "captureStill", purpose: "thumbnail", targetInput: 4, clearTempSlot: true }, ctx);
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "captureMediaPoolStill").length, 1, "Used captureMediaPoolStill instead of broken captureStill");
        const dlCall = mockAtem.calls.find(c => c.method === "downloadStill");
        assert.deepStrictEqual(dlCall.args, [1, "rgba"], "Downloaded newly populated slot 1");
        assert.strictEqual(mockAtem.calls.filter(c => c.method === "clearMediaPoolStill" && c.args[0] === 1).length, 1, "Cleared temporary slot 1");
        const stillMsg = ws.msgs.find(m => m.type === "stillImage");
        assert(stillMsg && stillMsg.targetInput === 4 && stillMsg.dataUrl.startsWith("data:image/bmp;base64,"), "Sent BMP stillImage payload");

        // 4b. downloadAllStills -> downloads slots 0 and 2 (ignoring empty slot 1) + emits allStillsComplete
        ws.msgs.length = 0;
        mockAtem.calls.length = 0;
        await executeAtemCommand(ws, { cmd: "downloadAllStills", purpose: "mediaPool" }, ctx);
        const dlSlots = mockAtem.calls.filter(c => c.method === "downloadStill").map(c => c.args[0]);
        assert.deepStrictEqual(dlSlots, [0, 2], "Downloaded all populated still slots");
        const doneMsg = ws.msgs.find(m => m.type === "allStillsComplete");
        assert(doneMsg && doneMsg.count === 2, "Emitted allStillsComplete with count 2");
        assert.deepStrictEqual(doneMsg.emptySlots, [1], "Reported empty still slots for local reconciliation");

        // Clearing a still reports a confirmed hardware deletion.
        await executeAtemCommand(ws, { cmd: "clearMediaPoolStill", slot: 0 }, ctx);
        assert(mockAtem.calls.some(c => c.method === "clearMediaPoolStill" && c.args[0] === 0), "Cleared requested ATEM still slot");
        const clearMsg = ws.msgs.find(m => m.type === "mediaSyncItem" && m.direction === "delete");
        assert(clearMsg && clearMsg.slot === 0 && clearMsg.ok === true, "Emitted confirmed still deletion");

        // 4c. scanInputsViaPgm -> steps inputs 1 & 3, restores original PGM input 2
        ws.msgs.length = 0;
        mockAtem.calls.length = 0;
        await executeAtemCommand(ws, { cmd: "scanInputsViaPgm", inputs: [1, 3] }, ctx);
        const pgmSwitches = mockAtem.calls.filter(c => c.method === "changeProgramInput").map(c => c.args[0]);
        assert.deepStrictEqual(pgmSwitches, [1, 3, 2], "Stepped PGM through inputs [1, 3] and restored original PGM 2");
        const scanDone = ws.msgs.find(m => m.type === "scanInputsComplete");
        assert(scanDone && scanDone.count === 2, "Emitted scanInputsComplete with count 2");
    }

    // 5. Transition progress, Wipe/DVE enum fidelity, selective pullConfig, and Media Pool still/clip upload/download
    {
        const rgba = Buffer.alloc(1920 * 1080 * 4, 128);
        const mockAtem = createMockAtem();
        mockAtem.uploadStill = (slot, data, name, desc) => {
            mockAtem.calls.push({ method: "uploadStill", args: [slot, data.length, name, desc] });
            return Promise.resolve();
        };
        mockAtem.uploadClip = (clipIdx, frames, name) => {
            mockAtem.calls.push({ method: "uploadClip", args: [clipIdx, frames.length, name] });
            return Promise.resolve();
        };
        mockAtem.downloadClipFrame = (clipIdx, frameIdx, fmt) => {
            mockAtem.calls.push({ method: "downloadClipFrame", args: [clipIdx, frameIdx, fmt] });
            return Promise.resolve(rgba);
        };
        mockAtem.state = {
            settings: { videoMode: 18 },
            video: {
                mixEffects: [{
                    programInput: 1,
                    previewInput: 2,
                    transitionPosition: { inTransition: true, remainingFrames: 12, handlePosition: 5200 },
                    transitionProperties: { nextStyle: 2, nextSelection: [1] },
                    transitionSettings: {
                        mix: { rate: 25 },
                        wipe: { rate: 24, pattern: 6, reverseDirection: true },
                        DVE: { rate: 30, style: 16, reverse: false }
                    },
                    downstreamKeyers: []
                }],
                downstreamKeyers: [{ index: 0, onAir: false, inTransition: true, remainingFrames: 6, properties: { rate: 25, tie: false }, sources: { fillSource: 0, cutSource: 0 } }],
                auxilliaries: [],
                superSources: []
            },
            media: {
                stillPool: [{ isUsed: true, fileName: "BG.bmp" }],
                clipPool: [{ isUsed: true, name: "Stinger1", frameCount: 30 }],
                players: []
            },
            macro: { macroProperties: [] }
        };

        const ws = createMockWs();
        const clipUploads = new Map();
        const ctx = { atem: mockAtem, isConnected: true, pendingClipUploads: clipUploads };

        const snap = buildCompactHardwareSnapshotFor(mockAtem.state);
        assert.strictEqual(snap.mixEffects[0].transitionPosition.inTransition, true, "Snapshot exposes ME inTransition");
        assert.strictEqual(snap.mixEffects[0].transitionPosition.handlePosition, 5200, "Snapshot exposes handlePosition");
        assert.strictEqual(snap.mixEffects[0].transitionParams.wipePattern, 6, "Snapshot preserves DiamondIris (6)");
        assert.strictEqual(snap.mixEffects[0].transitionParams.dveEffect, 16, "Snapshot preserves SqueezeTopLeft (16)");
        assert.strictEqual(snap.downstreamKeyers[0].inTransition, true, "Snapshot exposes DSK inTransition");
        assert.strictEqual(snap.clips.length, 1, "Snapshot includes clipPool metadata");
        assert.strictEqual(snap.clips[0].name, "Stinger1", "Snapshot preserves clip name");

        // Selective pullConfig echoes selective flags
        await executeAtemCommand(ws, { cmd: "pullConfig", selective: { mixEffects: [0] } }, ctx);
        const selMsg = ws.msgs.find(m => m.type === "fullConfig");
        assert.deepStrictEqual(selMsg.selective, { mixEffects: [0] }, "pullConfig echoes selective mask");

        // Extended Wipe / DVE enum commands
        await executeAtemCommand(ws, { cmd: "setTransitionParam", me: 0, wipePattern: "DiamondIris", wipeReverse: true, dveEffect: "SqueezeTopLeft", dveReverse: true }, ctx);
        const wipeSet = mockAtem.calls.find(c => c.method === "setWipeTransitionSettings");
        const dveSet = mockAtem.calls.find(c => c.method === "setDVETransitionSettings");
        assert.strictEqual(wipeSet.args[0].pattern, 6, "DiamondIris mapped to Pattern 6");
        assert.strictEqual(dveSet.args[0].style, 16, "SqueezeTopLeft mapped to DVEEffect 16");

        // Zero-value preservation for Dip-to-Black (dipInput=0) and pushConfig DSK clip/gain/mask=0
        await executeAtemCommand(ws, { cmd: "setTransitionParam", me: 0, dipInput: 0 }, ctx);
        const dipBlackCall = mockAtem.calls.filter(c => c.method === "setDipTransitionSettings").pop();
        assert.strictEqual(dipBlackCall.args[0].input, 0, "setTransitionParam preserves dipInput=0 (Black)");

        await executeAtemCommand(ws, {
            cmd: "pushConfig",
            config: {
                dsks: [{
                    index: 0,
                    fillSource: 1,
                    keySource: 2,
                    rate: 25,
                    tie: false,
                    clip: 0,
                    gain: 0,
                    mask: { enabled: true, top: 0, bottom: 0, left: 0, right: 0 }
                }]
            }
        }, ctx);
        const dskGen = mockAtem.calls.filter(c => c.method === "setDownstreamKeyGeneralProperties").pop();
        const dskMask = mockAtem.calls.filter(c => c.method === "setDownstreamKeyMaskSettings").pop();
        assert.strictEqual(dskGen.args[0].clip, 0, "pushConfig preserves DSK clip=0");
        assert.strictEqual(dskGen.args[0].gain, 0, "pushConfig preserves DSK gain=0");
        assert.deepStrictEqual(dskMask.args[0], { enabled: true, top: 0, bottom: 0, left: 0, right: 0 }, "pushConfig preserves center-split mask=0");

        // uploadStill + chunked uploadClip + downloadClips
        await executeAtemCommand(ws, { cmd: "uploadStill", slot: 2, name: "TestStill", rgbaBase64: Buffer.from([1, 2, 3, 4]).toString("base64") }, ctx);
        assert.deepStrictEqual(mockAtem.calls.find(c => c.method === "uploadStill").args, [2, 4, "TestStill", ""]);

        await executeAtemCommand(ws, { cmd: "uploadClipStart", clipIndex: 0, name: "IntroClip" }, ctx);
        await executeAtemCommand(ws, { cmd: "uploadClipFrame", clipIndex: 0, rgbaBase64: Buffer.from([1, 2, 3, 4]).toString("base64") }, ctx);
        await executeAtemCommand(ws, { cmd: "uploadClipFrame", clipIndex: 0, rgbaBase64: Buffer.from([5, 6, 7, 8]).toString("base64") }, ctx);
        await executeAtemCommand(ws, { cmd: "uploadClipFinish", clipIndex: 0 }, ctx);
        assert.deepStrictEqual(mockAtem.calls.find(c => c.method === "uploadClip").args, [0, 2, "IntroClip"]);

        await executeAtemCommand(ws, { cmd: "downloadClips" }, ctx);
        assert(ws.msgs.some(m => m.type === "clipPreview" && m.clipIndex === 0 && m.name === "Stinger1"), "downloadClips emitted clipPreview");
        assert(ws.msgs.some(m => m.type === "allClipsComplete" && m.count === 1), "downloadClips emitted allClipsComplete");
    }

    // 6. OSC Packet Parser & Companion HTTP API (/api/state, /api/osc, /api/action)
    {
        const padOscString = (str) => {
            const raw = Buffer.from(str, "utf8");
            const paddedLen = (raw.length + 4) & ~3;
            const out = Buffer.alloc(paddedLen, 0);
            raw.copy(out, 0);
            return out;
        };
        const buildOscBuf = (address, tags, vals = []) => {
            const chunks = [padOscString(address), padOscString("," + tags)];
            let vi = 0;
            for (const t of tags) {
                if (t === "i") {
                    const b = Buffer.alloc(4);
                    b.writeInt32BE(vals[vi++], 0);
                    chunks.push(b);
                } else if (t === "f") {
                    const b = Buffer.alloc(4);
                    b.writeFloatBE(vals[vi++], 0);
                    chunks.push(b);
                } else if (t === "s") {
                    chunks.push(padOscString(String(vals[vi++])));
                }
            }
            return Buffer.concat(chunks);
        };

        const pInt = parseOscPacket(buildOscBuf("/atem/me/1/pgm", "i", [3]));
        assert.deepStrictEqual(pInt, { address: "/atem/me/1/pgm", typeTags: "i", args: [3] }, "Decoded int32 OSC packet");

        const pFloat = parseOscPacket(buildOscBuf("/atem/ss/1/box/1/pos", "ff", [-8.5, 4.25]));
        assert(pFloat && pFloat.address === "/atem/ss/1/box/1/pos", "Decoded float32 OSC address");
        assert(Math.abs(pFloat.args[0] - (-8.5)) < 1e-5 && Math.abs(pFloat.args[1] - 4.25) < 1e-5, "Decoded float32 args accurately");

        const pStr = parseOscPacket(buildOscBuf("/atem/me/1/style", "s", ["Wipe"]));
        assert.deepStrictEqual(pStr, { address: "/atem/me/1/style", typeTags: "s", args: ["Wipe"] }, "Decoded string OSC packet");

        const pBoolTrue = parseOscPacket(buildOscBuf("/atem/dsk/1/onair", "T"));
        const pBoolFalse = parseOscPacket(buildOscBuf("/atem/dsk/1/onair", "F"));
        assert.deepStrictEqual(pBoolTrue.args, [true], "Decoded OSC T true arg");
        assert.deepStrictEqual(pBoolFalse.args, [false], "Decoded OSC F false arg");

        assert.strictEqual(parseOscPacket(Buffer.alloc(0)), null, "Empty buffer safely returns null");
        assert.strictEqual(parseOscPacket(Buffer.from("not-osc\0")), null, "Non-slash OSC address safely returns null");
        assert.strictEqual(parseOscPacket(Buffer.concat([padOscString("/a"), padOscString(",i"), Buffer.from([1, 2])])), null, "Truncated int32 packet safely returns null");

        const elem1 = buildOscBuf("/atem/me/1/cut", "");
        const len1 = Buffer.alloc(4);
        len1.writeInt32BE(elem1.length, 0);
        const bundle = Buffer.concat([Buffer.from("#bundle\0"), Buffer.alloc(8), len1, elem1]);
        const bundledMsgs = parseOscMessages(bundle);
        assert.strictEqual(bundledMsgs.length, 1, "Parsed OSC #bundle packet");
        assert.strictEqual(bundledMsgs[0].address, "/atem/me/1/cut", "Extracted bundled OSC message address");

        const createMockRes = () => {
            const res = { statusCode: 0, headers: {}, body: "" };
            res.writeHead = (code, headers = {}) => { res.statusCode = code; res.headers = headers; };
            res.end = (chunk = "") => { res.body += String(chunk); };
            return res;
        };
        const forwarded = [];
        const baseCtx = {
            getStudioState: () => ({ projectName: "Live Show" }),
            getAtemStatus: () => ({ connected: true, ip: "192.168.1.240", product: "ATEM Mini" }),
            isLocalOrLanRequest: () => true,
            forwardToStudioClients: (payload) => { forwarded.push(payload); return 1; }
        };

        const resState = createMockRes();
        assert.strictEqual(await handleCompanionApiRequest({ url: "/api/state", method: "GET" }, resState, baseCtx), true);
        assert.strictEqual(resState.statusCode, 200);
        const stateJson = JSON.parse(resState.body);
        assert.strictEqual(stateJson.ok, true);
        assert.strictEqual(stateJson.studio.projectName, "Live Show");
        assert.strictEqual(stateJson.atem.connected, true);

        const resOscDoc = createMockRes();
        assert.strictEqual(await handleCompanionApiRequest({ url: "/api/osc", method: "GET" }, resOscDoc, baseCtx), true);
        assert.strictEqual(resOscDoc.statusCode, 200);
        const oscDocJson = JSON.parse(resOscDoc.body);
        assert(Array.isArray(oscDocJson.oscExamples) && oscDocJson.oscExamples.includes("/atem/me/1/cut"));

        const resAction = createMockRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resAction,
            { ...baseCtx, readJsonBody: async () => ({ type: "me.cut", me: 0 }) }
        );
        assert.strictEqual(resAction.statusCode, 200);
        assert.deepStrictEqual(JSON.parse(resAction.body), { ok: true, mode: "action", type: "me.cut", forwardedClients: 1 });
        assert.deepStrictEqual(forwarded[0], { type: "remoteAction", action: { type: "me.cut", me: 0 } });

        const resOscAct = createMockRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resOscAct,
            { ...baseCtx, readJsonBody: async () => ({ osc: "/atem/me/1/program", args: ["input4"] }) }
        );
        assert.strictEqual(resOscAct.statusCode, 200);
        assert.strictEqual(JSON.parse(resOscAct.body).mode, "osc");
        assert.deepStrictEqual(forwarded[1], { type: "oscAction", address: "/atem/me/1/program", args: ["input4"] });

        const resForbidden = createMockRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resForbidden,
            { ...baseCtx, isLocalOrLanRequest: () => false, readJsonBody: async () => ({ type: "me.cut", me: 0 }) }
        );
        assert.strictEqual(resForbidden.statusCode, 403, "Rejected non-local/non-LAN caller with 403");
        assert.strictEqual(forwarded.length, 2, "Forbidden call did not forward to studio clients");

        const resBad = createMockRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resBad,
            { ...baseCtx, readJsonBody: async () => ({}) }
        );
        assert.strictEqual(resBad.statusCode, 400, "Rejected invalid empty action payload with 400");
        assert.strictEqual(forwarded.length, 2, "Invalid call did not forward to studio clients");

        // GFX Live JSON Data Feed endpoints
        let gfxStore = {};
        const gfxCtx = {
            ...baseCtx,
            getGfxData: () => gfxStore,
            updateGfxData: (body, { replace = false } = {}) => {
                gfxStore = replace ? { ...body } : { ...gfxStore, ...body };
                forwarded.push({ type: "gfxDataPush", data: gfxStore });
                return gfxStore;
            }
        };
        const resGfxPost = createMockRes();
        await handleCompanionApiRequest(
            { url: "/api/gfx/data", method: "POST" },
            resGfxPost,
            { ...gfxCtx, readJsonBody: async () => ({ scoreA: 3, period: "2ND HALF" }) }
        );
        assert.strictEqual(resGfxPost.statusCode, 200);
        assert.deepStrictEqual(gfxStore, { scoreA: 3, period: "2ND HALF" });
        assert.deepStrictEqual(forwarded[2], { type: "gfxDataPush", data: { scoreA: 3, period: "2ND HALF" } });

        const resGfxGet = createMockRes();
        await handleCompanionApiRequest({ url: "/api/gfx/data", method: "GET" }, resGfxGet, gfxCtx);
        assert.strictEqual(resGfxGet.statusCode, 200);
        assert.strictEqual(JSON.parse(resGfxGet.body).data.scoreA, 3);
    }

    // -----------------------------------------------------------------
    // TWO-WAY FEEDBACK ENGINE: OSC 1.0 ENCODER, VARIABLES, SSE, UDP & ACKS
    // -----------------------------------------------------------------
    {
        // 1. OSC 1.0 Binary Encoder <-> Decoder round-trip
        const pkt = encodeOscPacket("/atem/me/1/program", ["input2", 1, 0.5, true, false]);
        const decoded = parseOscPacket(pkt);
        assert.strictEqual(decoded.address, "/atem/me/1/program");
        assert.strictEqual(decoded.args[0], "input2");
        assert.strictEqual(decoded.args[1], 1);
        assert(Math.abs(decoded.args[2] - 0.5) < 1e-5, "Float32 OSC arg round-tripped cleanly");
        assert.strictEqual(decoded.args[3], true);
        assert.strictEqual(decoded.args[4], false);

        // 2. Feedback variables, OSC map & diff helper
        const sampleStudio = {
            projectName: "Two-Way Broadcast",
            mixEffects: [{
                index: 0,
                program: "input1",
                preview: "input2",
                ftb: false,
                transitionStyle: "Mix",
                transitionRate: 25,
                usks: [{ index: 0, enabled: true, source: "input3" }],
                sources: [
                    { id: "input1", shortName: "CAM1", name: "Camera 1" },
                    { id: "input2", shortName: "CAM2", name: "Camera 2" },
                    { id: "input3", shortName: "KEY", name: "Key Src" }
                ]
            }],
            dsks: [{ id: 0, enabled: true, tie: false, source: "mediaPlayer1" }],
            auxOutputs: [{ id: 1, label: "AUX 1", source: "me1Program", shortName: "ME1", sourceName: "ME 1 Program" }],
            superSources: [{ index: 0, boxes: [{ index: 0, enabled: true, source: "input1" }] }],
            streaming: { status: "streaming" },
            recording: { status: "idle" },
            gfx: {
                mode: "webpage",
                cues: [{
                    id: "c1",
                    onAir: true,
                    timer: { display: "04:30", running: true, messageVisible: false }
                }]
            },
            cueStack: {
                activeIndex: 0,
                standbyIndex: 1,
                count: 2,
                activeCue: { id: "ros_1", number: "1", title: "Walk-In" },
                standbyCue: { id: "ros_2", number: "2", title: "Keynote" },
                cues: []
            },
            audio: {
                system: "fairlight",
                master: { gainDb: -2.5, followFadeToBlack: true },
                channels: [{ key: "1", id: 1, label: "CAM 1", gainDb: -6, balance: 0, mixOption: "on" }]
            }
        };
        const atemStatus = { connected: true, ip: "192.168.1.240", product: "ATEM 2 M/E" };
        const vars = buildFeedbackVariables(sampleStudio, atemStatus);
        assert.strictEqual(vars.atem_connected, true);
        assert.strictEqual(vars.me1_pgm, "input1");
        assert.strictEqual(vars.me1_pgm_name, "CAM1");
        assert.strictEqual(vars.me1_usk1_onair, true);
        assert.strictEqual(vars.dsk1_onair, true);
        assert.strictEqual(vars.aux1_src, "me1Program");
        assert.strictEqual(vars.ss1_box1_enabled, true);
        assert.strictEqual(vars.tally_input1, "pgm");
        assert.strictEqual(vars.tally_input2, "pvw");
        assert.strictEqual(vars.tally_input3, "off");
        assert.strictEqual(vars.stream_onair, true);
        assert.strictEqual(vars.rec_onair, false);
        assert.strictEqual(vars.gfx_any_onair, true);
        assert.strictEqual(vars.gfx_cue_c1_onair, true);
        assert.strictEqual(vars.gfx_timer_c1_display, "04:30");
        assert.strictEqual(vars.cuestack_count, 2);
        assert.strictEqual(vars.cuestack_active_title, "Walk-In");
        assert.strictEqual(vars.cuestack_next_title, "Keynote");

        const oscNoTimers = buildOscFeedbackMap(sampleStudio, atemStatus, { includeTimers: false });
        assert.deepStrictEqual(oscNoTimers["/atem/tally/input1"], [2]);
        assert.deepStrictEqual(oscNoTimers["/atem/tally/input2"], [1]);
        assert.strictEqual(oscNoTimers["/atem/gfx/timer/c1/display"], undefined, "Timer OSC omitted when includeTimers=false");
        assert.deepStrictEqual(oscNoTimers["/atem/cuestack/activeTitle"], ["Walk-In"]);
        assert.deepStrictEqual(oscNoTimers["/atem/cuestack/standbyTitle"], ["Keynote"]);

        const mutatedVars = { ...vars, me1_pgm: "input2", tally_input1: "off", tally_input2: "pgm" };
        const varDelta = diffMaps(vars, mutatedVars);
        assert.deepStrictEqual(varDelta, { me1_pgm: "input2", tally_input1: "off", tally_input2: "pgm" });

        const shrunkStudio = { ...sampleStudio, gfx: { mode: "webpage", cues: [] } };
        const shrunkVars = buildFeedbackVariables(shrunkStudio, atemStatus);
        const removedKeys = findRemovedKeys(vars, shrunkVars);
        assert(removedKeys.includes("gfx_cue_c1_onair") && removedKeys.includes("gfx_timer_c1_display"), "findRemovedKeys detects deleted GFX variables for SSE diffs");

        // 3. GET /api/variables & GET /api/events (SSE snapshot + cleanup)
        const createRes = () => {
            const chunks = [];
            return {
                statusCode: 0,
                headers: {},
                chunks,
                body: "",
                writeHead(code, h = {}) { this.statusCode = code; this.headers = h; },
                write(chunk = "") { chunks.push(String(chunk)); },
                end(chunk = "") { this.body += String(chunk); }
            };
        };
        const sseClientsMock = new Set();
        const sender = createOscFeedbackSender();
        const apiCtx = {
            getStudioState: () => sampleStudio,
            getAtemStatus: () => atemStatus,
            getFeedbackVariables: () => vars,
            registerSseClient: (r) => { sseClientsMock.add(r); return () => sseClientsMock.delete(r); },
            getOscTargets: () => sender.listTargets(),
            addOscTarget: (cfg) => sender.addTarget(cfg),
            removeOscTarget: (id) => sender.removeTarget(id),
            isLocalOrLanRequest: () => true,
            forwardToStudioClients: () => 1
        };

        const resOscDocCheck = createRes();
        assert.strictEqual(await handleCompanionApiRequest({ url: "/api/osc", method: "GET" }, resOscDocCheck, apiCtx), true);
        const oscDoc = JSON.parse(resOscDocCheck.body);
        assert(oscDoc.oscExamples.includes("/atem/gfx/toggle [cueId]") && oscDoc.oscExamples.includes("/atem/gfx/timer/toggle [cueId]") && oscDoc.oscExamples.includes("/atem/cuestack/go") && oscDoc.oscExamples.includes("/atem/audio/master/gain <dB>"), "GET /api/osc examples match implemented GFX, Cue Stack & Audio OSC paths");
        assert.strictEqual(vars.audio_system, "fairlight");
        assert.strictEqual(vars.audio_master_gain, -2.5);
        assert.strictEqual(vars.audio_ch1_mix, "on");
        assert.deepStrictEqual(oscNoTimers["/atem/audio/channel/1/mix"], ["on"]);

        const resVars = createRes();
        assert.strictEqual(await handleCompanionApiRequest({ url: "/api/variables", method: "GET" }, resVars, apiCtx), true);
        assert.strictEqual(resVars.statusCode, 200);
        const varsJson = JSON.parse(resVars.body);
        assert.strictEqual(varsJson.ok, true);
        assert.strictEqual(varsJson.variables.me1_pgm, "input1");
        assert(varsJson.count > 10);

        const sseReq = new EventEmitter();
        sseReq.url = "/api/events";
        sseReq.method = "GET";
        const resSse = createRes();
        assert.strictEqual(await handleCompanionApiRequest(sseReq, resSse, apiCtx), true);
        assert.strictEqual(resSse.statusCode, 200);
        assert(resSse.headers["Content-Type"].includes("text/event-stream"));
        assert.strictEqual(sseClientsMock.size, 1);
        assert(resSse.chunks[0].includes("event: snapshot"), "SSE sent immediate snapshot event");
        sseReq.emit("close");
        assert.strictEqual(sseClientsMock.size, 0, "SSE cleaned up on request close");

        const sseForbidden = createRes();
        await handleCompanionApiRequest({ url: "/api/events", method: "GET" }, sseForbidden, { ...apiCtx, isLocalOrLanRequest: () => false });
        assert.strictEqual(sseForbidden.statusCode, 403);

        // 4. Outbound OSC targets (/api/osc/targets) + real localhost UDP packet receipt
        const recvSock = dgram.createSocket("udp4");
        try {
            await new Promise((resolve) => recvSock.bind(0, "127.0.0.1", resolve));
            const recvPort = recvSock.address().port;

            const resPostTarget = createRes();
            await handleCompanionApiRequest(
                { url: "/api/osc/targets", method: "POST" },
                resPostTarget,
                { ...apiCtx, readJsonBody: async () => ({ host: "127.0.0.1", port: recvPort, includeTimers: false }) }
            );
            assert.strictEqual(resPostTarget.statusCode, 200);
            assert.strictEqual(JSON.parse(resPostTarget.body).targets.length, 1);

            const pktPromise = new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(new Error("Timed out waiting for localhost UDP OSC feedback packet")), 1500);
                recvSock.once("message", (buf) => {
                    clearTimeout(t);
                    resolve(parseOscPacket(buf));
                });
            });
            const sentCount = sender.sendEntries({
                "/atem/me/1/program": ["input4"],
                "/atem/gfx/timer/c1/display": ["01:00"]
            });
            assert.strictEqual(sentCount, 1, "Filtered out timer packet because includeTimers=false");
            const receivedOsc = await pktPromise;
            assert.strictEqual(receivedOsc.address, "/atem/me/1/program");
            assert.strictEqual(receivedOsc.args[0], "input4");

            const resDelTarget = createRes();
            await handleCompanionApiRequest(
                { url: `/api/osc/targets?id=127.0.0.1:${recvPort}`, method: "DELETE" },
                resDelTarget,
                apiCtx
            );
            assert.strictEqual(resDelTarget.statusCode, 200);
            assert.strictEqual(JSON.parse(resDelTarget.body).removed, true);
            assert.strictEqual(sender.listTargets().length, 0);
        } finally {
            try { recvSock.close(); } catch {}
            sender.close();
        }

        // 5. Correlated POST /api/action ack responses
        const resAckOk = createRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resAckOk,
            {
                ...apiCtx,
                readJsonBody: async () => ({ type: "me.cut", me: 0 }),
                dispatchActionWithAck: async () => ({ ok: true, action: "me.cut", forwardedClients: 1 })
            }
        );
        assert.strictEqual(resAckOk.statusCode, 200);
        assert.strictEqual(JSON.parse(resAckOk.body).action, "me.cut");

        const resAckFail = createRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resAckFail,
            {
                ...apiCtx,
                readJsonBody: async () => ({ osc: "/atem/bad/path" }),
                dispatchActionWithAck: async () => ({ ok: false, error: "Unsupported OSC address", forwardedClients: 1 })
            }
        );
        assert.strictEqual(resAckFail.statusCode, 400);
        assert.strictEqual(JSON.parse(resAckFail.body).ok, false);
        assert.strictEqual(JSON.parse(resAckFail.body).error, "Unsupported OSC address");

        const resAckPending = createRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST" },
            resAckPending,
            {
                ...apiCtx,
                readJsonBody: async () => ({ type: "me.cut", me: 0 }),
                dispatchActionWithAck: async () => ({ ok: true, pending: true, forwardedClients: 0 })
            }
        );
        assert.strictEqual(resAckPending.statusCode, 200);
        assert.strictEqual(JSON.parse(resAckPending.body).pending, true);
    }

    // -----------------------------------------------------------------
    // HARDWARE AUDIO SNAPSHOT & COMMANDS (FAIRLIGHT + CLASSIC)
    // -----------------------------------------------------------------
    {
        const fairlightSnap = buildCompactHardwareSnapshotFor({
            info: { productIdentifier: "ATEM Mini Extreme" },
            fairlight: {
                master: { properties: { faderGain: -300, followFadeToBlack: true } },
                inputs: {
                    1: { sources: { "-65280": { properties: { faderGain: -600, balance: 2000, mixOption: 2 } } } },
                    1301: { sources: { "-65280": { properties: { faderGain: -10000, balance: 0, mixOption: 4 } } } }
                }
            }
        });
        assert.strictEqual(fairlightSnap.audio.system, "fairlight");
        assert.strictEqual(fairlightSnap.audio.master.gainDb, -3);
        assert.strictEqual(fairlightSnap.audio.master.followFadeToBlack, true);
        assert.strictEqual(fairlightSnap.audio.channels[0].mixOption, "on");
        assert.strictEqual(fairlightSnap.audio.channels[0].balance, 10);
        assert.strictEqual(fairlightSnap.audio.channels[1].mixOption, "afv");

        const classicSnap = buildCompactHardwareSnapshotFor({
            info: { productIdentifier: "ATEM 2 M/E" },
            audio: {
                master: { gain: -Infinity, followFadeToBlack: false },
                channels: { 1: { gain: -4.5, balance: -15, mixOption: 1 } }
            }
        });
        assert.strictEqual(classicSnap.audio.system, "classic");
        assert.strictEqual(classicSnap.audio.master.gainDb, -100, "Classic -Infinity clamps cleanly for JSON");
        assert.strictEqual(classicSnap.audio.channels[0].gainDb, -4.5);
        assert.strictEqual(classicSnap.audio.channels[0].mixOption, "on");

        const calls = [];
        const audioAtem = {
            state: { fairlight: { inputs: { 1: { sources: { "-65280": {} } } } } },
            setFairlightAudioMixerSourceProps: async (...a) => calls.push({ m: "flSource", a }),
            setFairlightAudioMixerMasterProps: async (...a) => calls.push({ m: "flMaster", a }),
            setFairlightAudioMixerResetPeaks: async (...a) => calls.push({ m: "flReset", a }),
            startFairlightMixerSendLevels: async () => calls.push({ m: "startLevels" }),
            stopFairlightMixerSendLevels: async () => calls.push({ m: "stopLevels" }),
            setClassicAudioMixerInputProps: async (...a) => calls.push({ m: "clInput", a }),
            setClassicAudioMixerMasterProps: async (...a) => calls.push({ m: "clMaster", a }),
            setClassicAudioResetPeaks: async (...a) => calls.push({ m: "clReset", a })
        };
        const ws = createMockWs();
        await executeAtemCommand(ws, { cmd: "setAudioChannel", system: "fairlight", channelId: 1, gainDb: -6, mixOption: "afv", balance: 15 }, { atem: audioAtem, isConnected: true });
        await executeAtemCommand(ws, { cmd: "setAudioMaster", system: "fairlight", gainDb: -1.5, followFadeToBlack: true }, { atem: audioAtem, isConnected: true });
        await executeAtemCommand(ws, { cmd: "setAudioSendLevels", enabled: true }, { atem: audioAtem, isConnected: true });
        await executeAtemCommand(ws, { cmd: "resetAudioPeaks", system: "fairlight" }, { atem: audioAtem, isConnected: true });
        await executeAtemCommand(ws, { cmd: "setAudioChannel", system: "classic", channelId: 1, gainDb: -100, mixOption: "off" }, { atem: audioAtem, isConnected: true });

        assert.deepStrictEqual(calls.find(c => c.m === "flSource").a, [1, "-65280", { faderGain: -600, balance: 3000, mixOption: 4 }]);
        assert.deepStrictEqual(calls.find(c => c.m === "flMaster").a, [{ faderGain: -150, followFadeToBlack: true }]);
        assert(calls.some(c => c.m === "startLevels"), "Started Fairlight meter streaming");
        assert(calls.some(c => c.m === "flReset"), "Reset Fairlight peaks");
        assert.deepStrictEqual(calls.find(c => c.m === "clInput").a, [1, { gain: -Infinity, mixOption: 0 }]);

        const health = buildHealthPayload();
        assert.strictEqual(health.ok, true);
        assert(typeof health.version === "string" && health.version.length > 0, "buildHealthPayload returns bridge version");
        assert(Number.isFinite(health.metrics.rssMb) && health.metrics.rssMb > 0, "buildHealthPayload reports positive RSS memory");
    }

    // -----------------------------------------------------------------
    // BRIDGE SECURITY: LAN AUTH ON BY DEFAULT, TOKEN ENTROPY, COOKIES & WS ORIGIN
    // -----------------------------------------------------------------
    {
        const auth = createBridgeAuth({ persist: false, env: {} });
        const initSt = auth.getPublicStatus({ includeToken: true });
        assert.strictEqual(initSt.enabled, true, "LAN auth enabled by default");
        assert.strictEqual(initSt.trustLocalhost, true, "Localhost auto-trusted by default");
        assert(typeof initSt.token === "string" && initSt.token.length >= MIN_TOKEN_LENGTH, "Auto-generated strong token");

        const lanReq = { url: "/api/state", method: "GET", headers: {}, socket: { remoteAddress: "192.168.1.42" } };
        const localReq = { url: "/api/state", method: "GET", headers: {}, socket: { remoteAddress: "::ffff:127.0.0.1" } };
        const wanReq = { url: "/api/state", method: "GET", headers: {}, socket: { remoteAddress: "8.8.8.8" } };

        assert.strictEqual(auth.isAuthorizedRequest(localReq).ok, true, "Localhost bypasses token by default");
        assert.strictEqual(auth.isAuthorizedRequest(lanReq).status, 401, "LAN caller without token rejected with 401 by default");
        assert.strictEqual(auth.isAuthorizedRequest(wanReq).status, 403, "Public IP rejected with 403");

        const bearerReq = { ...lanReq, headers: { authorization: `Bearer ${initSt.token}` } };
        const headerReq = { ...lanReq, headers: { "x-atem-token": initSt.token } };
        const cookieReq = { ...lanReq, headers: { cookie: `foo=bar; atem_prog_token=${encodeURIComponent(initSt.token)}` } };
        const queryReq = { ...lanReq, url: `/api/events?token=${encodeURIComponent(initSt.token)}` };
        const badReq = { ...lanReq, headers: { authorization: "Bearer wrong-token" } };

        assert.strictEqual(auth.isAuthorizedRequest(bearerReq).ok, true, "Bearer token accepted");
        assert.strictEqual(auth.isAuthorizedRequest(headerReq).ok, true, "X-ATEM-Token header accepted");
        assert.strictEqual(auth.isAuthorizedRequest(cookieReq).ok, true, "HttpOnly cookie token accepted");
        assert.strictEqual(auth.isAuthorizedRequest(queryReq).status, 401, "Query ?token= rejected (headers/cookies only)");
        assert.strictEqual(auth.isAuthorizedRequest(badReq).status, 401, "Wrong token rejected with 401");

        // Minimum custom token length / entropy validation
        assert.strictEqual(auth.updateConfig({ token: "short" }).ok, false, "Rejected short (<12 chars) custom token");
        assert.strictEqual(auth.updateConfig({ token: "has spaces here" }).ok, false, "Rejected custom token containing spaces");
        const customRes = auth.updateConfig({ token: "StudioProd2026!" });
        assert.strictEqual(customRes.ok, true, "Accepted strong custom token (>=12 chars)");
        assert.strictEqual(auth.isAuthorizedRequest(bearerReq).status, 401, "Old token invalidated after custom token set");

        // Toggling LAN auth OFF allows LAN callers without token (still blocking WAN)
        auth.updateConfig({ enabled: false });
        assert.strictEqual(auth.isAuthorizedRequest(lanReq).ok, true, "LAN caller allowed when explicitly toggled OFF");
        assert.strictEqual(auth.isAuthorizedRequest(wanReq).status, 403, "Public IP still blocked when LAN auth OFF");

        // Strict mode requires token on localhost too
        auth.updateConfig({ enabled: true, trustLocalhost: false });
        assert.strictEqual(auth.isAuthorizedRequest(localReq).status, 401, "Strict mode rejects localhost without token");
        auth.updateConfig({ trustLocalhost: true });

        // Token rotation invalidates old token
        const rotated = auth.updateConfig({ regenerate: true });
        assert.strictEqual(rotated.ok, true);
        assert.notStrictEqual(rotated.token, "StudioProd2026!", "Regenerate rotated token");

        // WebSocket Origin hardening
        assert.strictEqual(isAllowedWsOrigin(undefined, "192.168.1.10:8993", false), true, "Non-browser WS client without Origin allowed");
        assert.strictEqual(isAllowedWsOrigin("null", "127.0.0.1:8993", true), true, "Localhost file:// null Origin allowed");
        assert.strictEqual(isAllowedWsOrigin("null", "192.168.1.10:8993", false), false, "Remote LAN null Origin rejected");
        assert.strictEqual(isAllowedWsOrigin("http://192.168.1.10:8993", "192.168.1.10:8993", false), true, "Same-origin LAN Origin allowed");
        assert.strictEqual(isAllowedWsOrigin("http://192.168.1.99:8080", "192.168.1.10:8993", false), false, "Cross-origin other LAN host rejected");

        // Enforce authorizeRequest uniformly across all Companion HTTP endpoints
        const createRes = () => ({
            statusCode: 0,
            headers: {},
            body: "",
            writeHead(code, h = {}) { this.statusCode = code; this.headers = h; },
            write() {},
            end(chunk = "") { this.body += String(chunk); }
        });
        const guardedCtx = {
            authorizeRequest: (r) => auth.isAuthorizedRequest(r),
            getStudioState: () => ({ projectName: "Guarded" }),
            getAtemStatus: () => ({ connected: false, ip: "", product: "" }),
            readJsonBody: async () => ({ type: "me.cut", me: 0 }),
            forwardToStudioClients: () => 1
        };
        for (const [ep, method] of [
            ["/api/state", "GET"],
            ["/api/variables", "GET"],
            ["/api/events", "GET"],
            ["/api/osc", "GET"],
            ["/api/osc/targets", "GET"],
            ["/api/gfx/data", "GET"],
            ["/api/action", "POST"]
        ]) {
            const unauthRes = createRes();
            await handleCompanionApiRequest({ url: ep, method, headers: {}, socket: { remoteAddress: "192.168.1.42" } }, unauthRes, guardedCtx);
            assert.strictEqual(unauthRes.statusCode, 401, `${method} ${ep} returns 401 for unauthenticated LAN caller`);
        }
        const authActionRes = createRes();
        await handleCompanionApiRequest(
            { url: "/api/action", method: "POST", headers: { "x-atem-token": rotated.token }, socket: { remoteAddress: "192.168.1.42" } },
            authActionRes,
            guardedCtx
        );
        assert.strictEqual(authActionRes.statusCode, 200, "Authenticated LAN caller succeeds on /api/action");

        // Outbound OSC target validation blocks external/public hosts and enforces cap
        const sender = createOscFeedbackSender();
        assert.strictEqual(sender.addTarget({ host: "8.8.8.8", port: 12321 }).ok, false, "Blocked public IP OSC feedback target");
        assert.strictEqual(sender.addTarget({ host: "example.com", port: 12321 }).ok, false, "Blocked external hostname OSC feedback target");
        assert.strictEqual(sender.addTarget({ host: "192.168.1.50", port: 12321 }).ok, true, "Allowed RFC-1918 LAN OSC target");
        for (let i = 1; i < MAX_OSC_TARGETS; i++) {
            assert.strictEqual(sender.addTarget({ host: `192.168.1.${50 + i}`, port: 12321 }).ok, true);
        }
        assert.strictEqual(sender.addTarget({ host: "192.168.1.200", port: 12321 }).ok, false, "Enforced MAX_OSC_TARGETS cap");
        sender.close();

        // Inbound UDP OSC source validation
        assert.strictEqual(isOscSourceAllowed("8.8.8.8", { authEnabled: false }), false, "UDP OSC blocks public IP");
        assert.strictEqual(isOscSourceAllowed("192.168.1.50", { authEnabled: false }), true, "UDP OSC allows LAN when auth disabled");
        assert.strictEqual(isOscSourceAllowed("192.168.1.50", { authEnabled: true, trustLocalhost: true }), false, "UDP OSC blocks unauthenticated LAN when auth enabled");
        assert.strictEqual(isOscSourceAllowed("127.0.0.1", { authEnabled: true, trustLocalhost: true }), true, "UDP OSC allows localhost when auth enabled");
        assert.strictEqual(isOscSourceAllowed("192.168.1.50", { allowHosts: ["192.168.1.50"], authEnabled: true }), true, "UDP OSC allowlist permits trusted Companion host");

        assert.strictEqual(isAllowedHttpMutationRequest({
            headers: { origin: "https://evil.example", host: "127.0.0.1:8993" },
            socket: { remoteAddress: "127.0.0.1" }
        }), false, "Cross-origin HTTP mutation rejected");
        assert.strictEqual(isAllowedHttpMutationRequest({
            headers: { origin: "http://127.0.0.1:8993", host: "127.0.0.1:8993" },
            socket: { remoteAddress: "127.0.0.1" }
        }), true, "Same-origin HTTP mutation allowed");
        assert.strictEqual(isAllowedHttpMutationRequest({
            headers: { origin: "http://app.example", host: "127.0.0.1:8993", "sec-fetch-site": "cross-site" },
            socket: { remoteAddress: "127.0.0.1" }
        }), false, "Fetch-Metadata cross-site mutation rejected");
        assert.strictEqual(isAllowedHttpMutationRequest({
            headers: { origin: "http://127.0.0.1:8993", host: "" },
            socket: { remoteAddress: "127.0.0.1" }
        }), false, "Mutation with Origin and empty Host rejected");

        // Full handleHttpRequest pipeline ordering: CSRF & Content-Type checks execute before Companion API routes
        const createHttpReq = (url, method, headers = {}, jsonBody = null) => {
            const payload = jsonBody !== null ? Buffer.from(JSON.stringify(jsonBody)) : null;
            const stream = Readable.from(payload ? [payload] : []);
            stream.url = url;
            stream.method = method;
            stream.headers = headers;
            stream.socket = { remoteAddress: "127.0.0.1" };
            return stream;
        };

        const crossOriginActionRes = createRes();
        await handleHttpRequest(
            createHttpReq("/api/action", "POST", {
                origin: "https://evil.example",
                host: "127.0.0.1:8993",
                "content-type": "application/json"
            }, { type: "me.cut", me: 0 }),
            crossOriginActionRes
        );
        assert.strictEqual(crossOriginActionRes.statusCode, 403, "Cross-origin POST /api/action blocked with 403 before Companion handler");

        const crossSiteDeleteRes = createRes();
        await handleHttpRequest(
            createHttpReq("/api/osc/targets?id=127.0.0.1:12321", "DELETE", {
                origin: "http://127.0.0.1:8993",
                host: "127.0.0.1:8993",
                "sec-fetch-site": "cross-site"
            }),
            crossSiteDeleteRes
        );
        assert.strictEqual(crossSiteDeleteRes.statusCode, 403, "Cross-site DELETE /api/osc/targets blocked with 403 before Companion handler");

        const badCtActionRes = createRes();
        await handleHttpRequest(
            createHttpReq("/api/action", "POST", {
                origin: "http://127.0.0.1:8993",
                host: "127.0.0.1:8993",
                "content-type": "text/plain"
            }, { type: "me.cut", me: 0 }),
            badCtActionRes
        );
        assert.strictEqual(badCtActionRes.statusCode, 415, "POST /api/action with text/plain rejected with 415");

        const badCtGfxRes = createRes();
        await handleHttpRequest(
            createHttpReq("/api/gfx/data", "POST", {
                origin: "http://127.0.0.1:8993",
                host: "127.0.0.1:8993",
                "content-type": "text/plain"
            }, { score: 1 }),
            badCtGfxRes
        );
        assert.strictEqual(badCtGfxRes.statusCode, 415, "POST /api/gfx/data with text/plain rejected with 415");

        const validActionRes = createRes();
        await handleHttpRequest(
            createHttpReq("/api/action", "POST", {
                origin: "http://127.0.0.1:8993",
                host: "127.0.0.1:8993",
                "content-type": "application/json"
            }, { type: "me.cut", me: 0 }),
            validActionRes
        );
        assert.strictEqual(validActionRes.statusCode, 200, "Same-origin JSON POST /api/action succeeds with 200");
        assert.strictEqual(JSON.parse(validActionRes.body).ok, true);

        // Dot-segment & encoded dot-segment CSRF / Content-Type bypass regression checks
        const dotCsrfRes = createRes();
        await handleHttpRequest(
            createHttpReq("/x/../api/action", "POST", {
                origin: "https://evil.example",
                host: "127.0.0.1:8993",
                "sec-fetch-site": "cross-site",
                "content-type": "text/plain"
            }, { type: "me.cut", me: 0 }),
            dotCsrfRes
        );
        assert.strictEqual(dotCsrfRes.statusCode, 403, "Dot-segment cross-site POST /x/../api/action blocked with 403");

        const encodedDotCtRes = createRes();
        await handleHttpRequest(
            createHttpReq("/x/%2e%2e/api/action", "POST", {
                origin: "http://127.0.0.1:8993",
                host: "127.0.0.1:8993",
                "content-type": "text/plain"
            }, { type: "me.cut", me: 0 }),
            encodedDotCtRes
        );
        assert.strictEqual(encodedDotCtRes.statusCode, 415, "Encoded dot-segment POST /x/%2e%2e/api/action enforces Content-Type 415");

        const bridgePkgRes = createRes();
        await handleHttpRequest(
            createHttpReq(process.platform === "win32" || process.platform === "darwin" ? "/Bridge/package.json" : "/bridge/package.json", "GET", {
                host: "127.0.0.1:8993"
            }),
            bridgePkgRes
        );
        assert.strictEqual(bridgePkgRes.statusCode, 403, "Case-insensitive bridge/ directory access blocked with 403");

        const createStaticRes = () => {
            const res = new Writable({
                write(chunk, encoding, callback) {
                    res.body += chunk.toString();
                    callback();
                }
            });
            res.statusCode = 0;
            res.headers = {};
            res.body = "";
            res.writeHead = (code, headers = {}) => {
                res.statusCode = code;
                res.headers = headers;
            };
            return res;
        };
        const syncOutRes = createStaticRes();
        const syncOutFinished = new Promise((resolve, reject) => {
            syncOutRes.once("finish", resolve);
            syncOutRes.once("error", reject);
        });
        await handleHttpRequest(
            createHttpReq("/js/bridge/sync-out.js", "GET", { host: "127.0.0.1:8993" }),
            syncOutRes
        );
        await syncOutFinished;
        assert.strictEqual(syncOutRes.statusCode, 200, "Client bridge modules under js/bridge are served");
        assert(syncOutRes.body.includes("uploadMediaToAtem"), "Served the requested client bridge module");

        for (const route of ["/remotes", "/remotes/", "/remotes.html"]) {
            const hubRes = createStaticRes();
            const hubFinished = new Promise((resolve, reject) => {
                hubRes.once("finish", resolve);
                hubRes.once("error", reject);
            });
            await handleHttpRequest(createHttpReq(route, "GET", { host: "192.168.1.50:8993" }), hubRes);
            await hubFinished;
            assert.strictEqual(hubRes.statusCode, 200, `${route} serves the public Remote Access hub`);
            assert(hubRes.body.includes("ATEM-PROG Remote Access"), `${route} serves remotes.html`);
            assert(hubRes.body.includes("/api/auth/session"), `${route} supports LAN token exchange`);
        }

        const localStatusRes = createRes();
        await handleHttpRequest(createHttpReq("/api/status", "GET", { host: "127.0.0.1:8993" }), localStatusRes);
        assert.strictEqual(localStatusRes.statusCode, 200, "Local launcher can inspect bridge status");
        const localStatus = JSON.parse(localStatusRes.body);
        const lanToken = localStatus.auth.token;
        assert(lanToken, "Local status receives the token needed to make device links");

        const lanStatusReq = createHttpReq("/api/status", "GET", { host: "192.168.1.50:8993" });
        lanStatusReq.socket.remoteAddress = "192.168.1.42";
        const lanStatusRes = createRes();
        await handleHttpRequest(lanStatusReq, lanStatusRes);
        assert.strictEqual(lanStatusRes.statusCode, 401, "Unauthenticated LAN device sees auth prompt status");

        const sessionReq = createHttpReq("/api/auth/session", "POST", {
            host: "192.168.1.50:8993",
            "content-type": "application/json"
        }, { token: lanToken });
        sessionReq.socket.remoteAddress = "192.168.1.42";
        const sessionRes = createRes();
        await handleHttpRequest(sessionReq, sessionRes);
        assert.strictEqual(sessionRes.statusCode, 200, "LAN token prompt exchanges a valid token");
        assert(sessionRes.headers["Set-Cookie"].includes("HttpOnly"), "LAN token exchange creates an HttpOnly session cookie");
        assert(!sessionRes.body.includes(lanToken), "LAN session response does not echo the access token");

        const remoteCookieReq = createHttpReq("/api/status", "GET", {
            host: "192.168.1.50:8993",
            cookie: sessionRes.headers["Set-Cookie"].split(";")[0]
        });
        remoteCookieReq.socket.remoteAddress = "192.168.1.42";
        const cookieRes = createRes();
        await handleHttpRequest(remoteCookieReq, cookieRes);
        assert.strictEqual(cookieRes.statusCode, 200, "HttpOnly cookie authenticates subsequent LAN status requests");
        assert(!JSON.parse(cookieRes.body).auth.token, "Authenticated remote status never exposes the LAN token");
    }

    console.log("  [PASS] Bridge server commands, scaling, SS batch coalescing, 2-way feedback & audio verified\n");
}

module.exports = { runBridgeTests };

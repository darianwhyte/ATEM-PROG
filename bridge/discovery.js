// =========================================================================
// LOCAL ATEM mDNS DISCOVERY (bridge/discovery.js)
//
// Owns: zero-dependency multicast DNS queries/parsing for
// _blackmagic._tcp.local and selection of the LAN interface used for scanning.
// PTR, SRV, TXT, A, and AAAA records become a deduplicated device list for the
// launcher and connection drawer; discovery does not prove ATEM connectivity.
// Debug: no devices usually means multicast/interface routing; a listed device
// that fails connection points to subnet, firewall, IP, or ATEM UDP access.
// =========================================================================

const dgram = require("dgram");
const os = require("os");

function encodeDnsName(name) {
    const parts = name.split(".").filter(Boolean);
    const bufs = parts.map(p => {
        const b = Buffer.from(p, "utf8");
        return Buffer.concat([Buffer.from([b.length]), b]);
    });
    bufs.push(Buffer.from([0]));
    return Buffer.concat(bufs);
}

function readDnsName(buf, offset) {
    const labels = [];
    let pos = offset;
    let jumped = false;
    let nextPos = offset;
    let guard = 0;

    while (pos < buf.length && guard++ < 64) {
        const len = buf[pos];
        if (len === 0) {
            if (!jumped) nextPos = pos + 1;
            break;
        }
        if ((len & 0xc0) === 0xc0) {
            if (!jumped) nextPos = pos + 2;
            pos = ((len & 0x3f) << 8) | buf[pos + 1];
            jumped = true;
            continue;
        }
        pos += 1;
        labels.push(buf.slice(pos, pos + len).toString("utf8"));
        pos += len;
    }
    return { name: labels.join("."), nextOffset: nextPos };
}

function parseMdnsPacket(buf) {
    if (!buf || buf.length < 12) return [];
    const qdCount = buf.readUInt16BE(4);
    const anCount = buf.readUInt16BE(6);
    const nsCount = buf.readUInt16BE(8);
    const arCount = buf.readUInt16BE(10);
    let pos = 12;

    for (let i = 0; i < qdCount && pos < buf.length; i++) {
        pos = readDnsName(buf, pos).nextOffset + 4;
    }

    const records = [];
    const total = anCount + nsCount + arCount;
    for (let i = 0; i < total && pos + 10 <= buf.length; i++) {
        const { name, nextOffset } = readDnsName(buf, pos);
        pos = nextOffset;
        if (pos + 10 > buf.length) break;
        const type = buf.readUInt16BE(pos);
        const rdLength = buf.readUInt16BE(pos + 8);
        pos += 10;
        const rdataStart = pos;
        if (rdataStart + rdLength > buf.length) break;

        let data = null;
        if (type === 1 && rdLength === 4) { // A (IPv4)
            data = `${buf[rdataStart]}.${buf[rdataStart + 1]}.${buf[rdataStart + 2]}.${buf[rdataStart + 3]}`;
        } else if (type === 12) { // PTR
            data = readDnsName(buf, rdataStart).name;
        } else if (type === 33 && rdLength >= 6) { // SRV
            data = {
                port: buf.readUInt16BE(rdataStart + 4),
                target: readDnsName(buf, rdataStart + 6).name
            };
        } else if (type === 16) { // TXT
            const kv = {};
            let tpos = rdataStart;
            while (tpos < rdataStart + rdLength) {
                const tlen = buf[tpos++];
                const entry = buf.slice(tpos, tpos + tlen).toString("utf8");
                tpos += tlen;
                const eq = entry.indexOf("=");
                if (eq > 0) kv[entry.slice(0, eq).toLowerCase()] = entry.slice(eq + 1);
            }
            data = kv;
        }
        records.push({ name, type, data });
        pos = rdataStart + rdLength;
    }
    return records;
}

function discoverBlackmagicDevices(timeoutMs = 2200, interfaceAddress = "", options = {}) {
    return new Promise((resolve, reject) => {
        const services = new Map(); // instanceName -> { name, host, ip, port, model, cls }
        const hostIps = new Map();  // hostName -> ip
        const createSocket = options.createSocket || dgram.createSocket;
        const networkInterfaces = options.networkInterfaces || os.networkInterfaces();
        const availableAddresses = [...new Set(Object.values(networkInterfaces)
            .flatMap(addrs => (addrs || [])
                .filter(addr => (addr.family === "IPv4" || addr.family === 4) && !addr.internal)
                .map(addr => addr.address)))];
        const selectedAddress = String(interfaceAddress || "").trim();
        if (selectedAddress && !availableAddresses.includes(selectedAddress)) {
            reject(new Error(`Selected discovery interface ${selectedAddress} is not available on this computer.`));
            return;
        }
        const scanAddresses = selectedAddress ? [selectedAddress] : availableAddresses;
        const sock = createSocket({ type: "udp4", reuseAddr: true });
        const multicastAddress = "224.0.0.251";
        let timer = null;
        let repeatTimer = null;
        let finished = false;

        const finish = (error = null) => {
            if (finished) return;
            finished = true;
            if (timer) clearTimeout(timer);
            if (repeatTimer) clearTimeout(repeatTimer);
            try { sock.close(); } catch {}
            if (error) {
                reject(error);
                return;
            }
            const list = [];
            const seenIps = new Set();
            services.forEach(svc => {
                const ip = svc.ip || (svc.host ? hostIps.get(svc.host.toLowerCase()) : "");
                const isAtem = /atem/i.test(`${svc.cls || ""} ${svc.name || ""} ${svc.model || ""}`);
                if (!ip || seenIps.has(ip)) return;
                if (!isAtem && svc.cls && !/switcher/i.test(svc.cls)) return;
                seenIps.add(ip);
                list.push({
                    name: svc.name || svc.model || "ATEM Switcher",
                    model: svc.model || svc.name || "ATEM Switcher",
                    ip,
                    port: svc.port || 9910
                });
            });
            resolve(list);
        };

        timer = setTimeout(() => finish(), timeoutMs);

        sock.on("error", (err) => {
            finish(err);
        });

        sock.on("message", (msg, rinfo) => {
            try {
                const recs = parseMdnsPacket(msg);
                recs.forEach(r => {
                    if (r.type === 1 && r.data) {
                        hostIps.set(r.name.toLowerCase(), r.data);
                    }
                });
                recs.forEach(r => {
                    if (r.type === 12 && /_blackmagic\._tcp/i.test(r.name) && r.data) {
                        const inst = r.data;
                        const entry = services.get(inst) || { name: inst.split(".")[0], ip: rinfo.address };
                        services.set(inst, entry);
                    } else if (r.type === 33 && /_blackmagic\._tcp/i.test(r.name) && r.data) {
                        const entry = services.get(r.name) || { name: r.name.split(".")[0] };
                        entry.host = r.data.target;
                        entry.port = r.data.port;
                        entry.ip = hostIps.get((r.data.target || "").toLowerCase()) || entry.ip || rinfo.address;
                        services.set(r.name, entry);
                    } else if (r.type === 16 && /_blackmagic\._tcp/i.test(r.name) && r.data) {
                        const entry = services.get(r.name) || { name: r.name.split(".")[0] };
                        if (r.data.name) entry.name = r.data.name;
                        if (r.data.class) entry.cls = r.data.class;
                        if (r.data.model) entry.model = r.data.model;
                        services.set(r.name, entry);
                    }
                });
            } catch {}
        });

        sock.bind({ port: 5353, address: "0.0.0.0" }, () => {
            try {
                // Standard mDNS PTR query for _blackmagic._tcp.local
                const header = Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
                const qName = encodeDnsName("_blackmagic._tcp.local");
                const qMeta = Buffer.from([0x00, 0x0c, 0x00, 0x01]); // PTR, IN
                const query = Buffer.concat([header, qName, qMeta]);

                let joined = 0;
                let lastJoinError = null;
                for (const address of scanAddresses) {
                    try {
                        sock.addMembership(multicastAddress, address);
                        joined++;
                    } catch (err) {
                        lastJoinError = err;
                    }
                }
                if (!scanAddresses.length) {
                    sock.addMembership(multicastAddress);
                    joined++;
                }
                if (!joined) {
                    throw lastJoinError || new Error("Could not join the mDNS multicast group.");
                }

                sock.setMulticastTTL(255);
                const sendQueries = () => {
                    if (!scanAddresses.length) {
                        sock.send(query, 0, query.length, 5353, multicastAddress);
                        return;
                    }
                    let sent = 0;
                    let lastSendError = null;
                    for (const address of scanAddresses) {
                        try {
                            sock.setMulticastInterface(address);
                            sock.send(query, 0, query.length, 5353, multicastAddress);
                            sent++;
                        } catch (err) {
                            lastSendError = err;
                        }
                    }
                    if (!sent) throw lastSendError || new Error("Could not send an mDNS query on the selected network interface.");
                };
                sendQueries();
                repeatTimer = setTimeout(() => {
                    try { sendQueries(); } catch (err) { finish(err); }
                }, 450);
            } catch (err) {
                finish(err);
            }
        });
    });
}

module.exports = {
    encodeDnsName,
    readDnsName,
    parseMdnsPacket,
    discoverBlackmagicDevices
};

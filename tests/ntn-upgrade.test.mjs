import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { decodeNupgFrame, encodeNupgFrame } from "../src/ntn-upgrade-wire.js";
import { NtnUpgradeSession, compileCa034Nv, negotiateNtnSessionBaud, openNtnUpgradeSession, prepareNtnPackage, queryNtnCapability } from "../src/ntn-upgrade.js";

function mockDevice({ total = 0, dropDataRequests = 0, dropDataReplies = 0 } = {}) {
  const replies = [];
  const received = [];
  const requests = [];
  let state = 0, phase = 0, profile = 0;
  let lostReply = false;
  let lastRequest, lastReply;
  const input = { byte: async () => replies.shift() ?? -1 };
  const send = packet => replies.push(...packet);
  const port = {
    async write(packet) {
      const frame = decodeNupgFrame(packet);
      requests.push(frame);
      if (frame.type === 5 && dropDataRequests > 0) {
        dropDataRequests--;
        return;
      }
      if (lastRequest?.sequence === frame.sequence) {
        assert.deepEqual(frame, lastRequest);
        if (frame.type === 5 && dropDataReplies > 0) {
          dropDataReplies--;
          return;
        }
        send(lastReply);
        return;
      }
      if (frame.sequence !== (lastRequest?.sequence ?? 0) + 1) return;
      if (frame.type === 10) phase = 1;
      if (frame.type === 2) {
        phase = 2;
        state = 1;
        profile = frame.payload[0];
      }
      if (frame.type === 5) {
        assert.equal(new DataView(frame.payload.buffer, frame.payload.byteOffset).getUint32(0), received.length);
        received.push(...frame.payload.subarray(4));
      }
      if (frame.type === 7) state = 2;
      if (frame.type === 9) {
        assert.equal(state, 2);
        state = 6;
        phase = 8;
      }
      const payload = new Uint8Array(16);
      payload.set([state, 0, phase, 0, profile]);
      new DataView(payload.buffer).setUint32(8, received.length);
      new DataView(payload.buffer).setUint32(12, total);
      lastRequest = frame;
      lastReply = encodeNupgFrame({ ...frame, type: 0x80, payload });
      if (frame.type === 5 && dropDataReplies > 0) {
        dropDataReplies--;
        return;
      }
      if (frame.type === 5 && !lostReply) {
        lostReply = true;
        return;
      }
      send(Uint8Array.of(0, 13, 10));
      send(lastReply);
    }
  };
  return { port, input, received, requests };
}

test("probes, uploads, retries a lost acknowledgement, installs and closes in one session", async () => {
  const mock = mockDevice();
  const session = new NtnUpgradeSession(mock.port, mock.input);
  const updates = [];
  assert.equal((await session.status()).state, 0);
  await session.probe(value => updates.push(value));
  const image = Uint8Array.from({ length: 2041 }, (_, i) => i & 255);
  await session.stage({ image, profile: 0 }, value => updates.push(value));
  await session.install(value => updates.push(value));
  await session.close();
  assert.deepEqual(Uint8Array.from(mock.received), image);
  assert.equal(mock.requests.filter(frame => frame.type === 5).length, 4);
  assert.equal(updates.at(-1).state, 6);
});

test("queries the committed cache offset when every DATA acknowledgement is lost", async () => {
  const image = Uint8Array.of(1, 2, 3, 4);
  const mock = mockDevice({ total: image.length, dropDataReplies: 6 });
  const session = new NtnUpgradeSession(mock.port, mock.input);
  const progress = [];
  await session.stage({ image, profile: 0 }, status => progress.push(status));
  assert.deepEqual(Uint8Array.from(mock.received), image);
  assert.equal(progress[0].done, image.length);
  assert.ok(mock.requests.some(frame => frame.type === 1 && frame.sequence === 3));
});

test("replays the original DATA if neither the block nor the following status query reached the MCU", async () => {
  const image = Uint8Array.of(5, 6, 7, 8);
  const mock = mockDevice({ total: image.length, dropDataRequests: 6 });
  const session = new NtnUpgradeSession(mock.port, mock.input);
  await session.stage({ image, profile: 0 }, () => {});
  assert.deepEqual(Uint8Array.from(mock.received), image);
  assert.ok(mock.requests.filter(frame => frame.type === 5).every(frame => frame.sequence === 2));
});

test("retries corrupted status replies and finds the valid frame after a truncated reply", async () => {
  const replies = [];
  const requests = [];
  const port = {
    async write(packet) {
      const request = decodeNupgFrame(packet);
      requests.push(request);
      const payload = new Uint8Array(16);
      payload.set([6, 0, 1, 0, 1]);
      const ack = encodeNupgFrame({ ...request, type: 0x80, payload });
      if (requests.length <= 3) {
        ack[17] = 255;
        replies.push(...ack);
      } else {
        replies.push(...ack.subarray(0, -1), ...ack);
      }
    }
  };
  const input = { byte: async () => replies.shift() ?? -1 };
  const status = await new NtnUpgradeSession(port, input).status();
  assert.equal(status.state, 6);
  assert.equal(status.phase, 1);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(request => request.sequence === 1));
});

test("packages a new ST1000 release without a built-in version or image size", async () => {
  const version = "V12_R017_CB108";
  const e31 = new File([new Uint8Array(1090), version], "SHARK-NTN_E31_CHIP_ST1000_V12-R017-CB108_20261207144323.bin");
  const dsp = new File(["DSP0", new Uint8Array(97)], "SHARK-NTN_DSP_CHIP_ST1000_V12-R017-CB108_20261207144802.bin");
  const wrongDsp = new File(["DSP0"], "SHARK-NTN_DSP_CHIP_ST1000_V12-R017-CB109.bin");
  const pkg = await prepareNtnPackage({ E31: e31, DSP: dsp });
  assert.equal(pkg.profile, 0x23);
  assert.equal(pkg.version, version);
  assert.equal(pkg.image.length, e31.size + dsp.size);
  assert.equal(new TextDecoder().decode(pkg.image.subarray(e31.size, e31.size + 4)), "DSP0");
  const sizes = new DataView(pkg.manifest.buffer);
  assert.deepEqual([0, 4, 8, 12].map(offset => sizes.getUint32(offset)), [e31.size, dsp.size, 0, 0]);
  const mock = mockDevice();
  const session = new NtnUpgradeSession(mock.port, mock.input);
  await session.stage(pkg, () => {});
  const begin = mock.requests.find(frame => frame.type === 2).payload;
  assert.equal(begin[0], 0x23);
  assert.deepEqual(begin.subarray(1), pkg.manifest);
  await assert.rejects(prepareNtnPackage({ E31: e31, DSP: wrongDsp }), /同一版本/);
  await assert.rejects(prepareNtnPackage({ E31: e31 }, 2), /需更新 MCU/);
});

test("checks capability again after a broken JSON reply without requiring a trailing OK", async () => {
  const lines = [];
  const written = [];
  const port = {
    async write(bytes) {
      written.push(new TextDecoder().decode(bytes));
      lines.push(written.length === 1 ? '+MCUNTNUPG:{"target":ST1000","wire":3}' :
        '+MCUNTNUPG:{"target":"ST1000","supported":true,"storage_ready":true,"wire":3}');
    }
  };
  const input = { async line(_timeout, match) {
    const line = lines.shift();
    if (match(line)) return line;
    throw new Error("等待设备响应超时");
  } };
  assert.equal((await queryNtnCapability(port, input)).wire, 3);
  assert.deepEqual(written, ["AT+MCUNTNUPG?\r\n", "AT+MCUNTNUPG?\r\n"]);
});

test("uses a verified binary status when the ENTER ready response is missing", async () => {
  const mock = mockDevice();
  const commands = [];
  const port = { async write(bytes) {
    if (bytes[0] === 65) {
      commands.push(new TextDecoder().decode(bytes));
      return;
    }
    await mock.port.write(bytes);
  } };
  const input = { ...mock.input, async line() { throw new Error("等待设备响应超时"); } };
  const { status } = await openNtnUpgradeSession(port, input);
  assert.deepEqual(commands, ["AT+MCUNTNUPG=ENTER\r\n"]);
  assert.equal(status.state, 0);
  assert.deepEqual(mock.requests.map(request => request.type), [1]);
});

test("NV page compiler reproduces U32 saturation, XOR and zero padding", () => {
  const fields = [
    { name: "Pageflag", type: "U32", value: "4294967055" },
    { name: "Padding", type: "STRING", value: "", length: "418" },
    { name: "PageCRC", type: "U8", value: "0" }
  ].map(field => ({ localName: field.name, getAttribute: key => field[key] ?? null }));
  const payload = compileCa034Nv(fields);
  assert.equal(payload.length, 512);
  assert.deepEqual(payload.subarray(0, 4), Uint8Array.of(255, 255, 255, 127));
  assert.equal(payload[422], 127);
  assert.ok(payload.subarray(423).every(byte => byte === 0));
});

test("wire 4 compresses firmware, streams a 3-frame window, and recovers lost window ACKs", async () => {
  const version = "V00_R005_CA035";
  const body = new Uint8Array(8192);
  for (let i = 0; i < body.length; i += 1) body[i] = (i & 31) ^ 0x5a;
  const e31 = new File([body, version], "SHARK-NTN_E31_CHIP_ST1000_V00-R005-CA035_20261202.bin");
  const dsp = new File(["DSP0", new Uint8Array(2048)], "SHARK-NTN_DSP_CHIP_ST1000_V00-R005-CA035_20261202.bin");
  const pkg = await prepareNtnPackage({ E31: e31, DSP: dsp }, 4);
  assert.equal(pkg.compressed, true);
  assert.equal(pkg.profile, 0x63);
  assert.equal(pkg.baseProfile, 0x23);
  assert.ok(pkg.image.length < pkg.rawLength);

  const replies = [];
  const wireReceived = [];
  const history = new Map();
  let lastSeq = 0, lastDataSeq = 0, state = 0, phase = 0, storedProfile = 0, busy = 0;
  let droppedOnce = false;
  const input = { byte: async () => replies.shift() ?? -1 };
  const port = {
    async write(packet) {
      const frame = decodeNupgFrame(packet);
      if (history.has(frame.sequence)) {
        replies.push(...history.get(frame.sequence));
        return;
      }
      if (frame.sequence !== lastSeq + 1) return;
      if (frame.type === 12) busy = 0;
      if (frame.type === 2) {
        state = 1;
        phase = 2;
        storedProfile = frame.payload[0] & ~0x40;
      }
      if (frame.type === 5) {
        assert.equal(new DataView(frame.payload.buffer, frame.payload.byteOffset).getUint32(0), wireReceived.length);
        wireReceived.push(...frame.payload.subarray(4));
        lastDataSeq = frame.sequence & 0xffff;
      }
      if (frame.type === 7) state = 2;
      const payload = new Uint8Array(16);
      payload.set([state, busy, phase, 0, storedProfile, 1, lastDataSeq >> 8, lastDataSeq & 0xff]);
      new DataView(payload.buffer).setUint32(8, state === 2 ? pkg.rawLength : wireReceived.length);
      new DataView(payload.buffer).setUint32(12, pkg.rawLength);
      const reply = encodeNupgFrame({ ...frame, type: 0x80, payload });
      lastSeq = frame.sequence;
      history.set(frame.sequence, reply);
      if (frame.type === 5 && !droppedOnce) {
        droppedOnce = true;
        return;
      }
      replies.push(...reply);
    }
  };
  const session = new NtnUpgradeSession(port, input, { windowSize: 3, allowReuse: true });
  await session.stage(pkg, () => {});
  const restored = inflateRawSync(Buffer.from(wireReceived));
  assert.equal(restored.length, pkg.rawLength);
  assert.equal(restored.includes(Buffer.from(version)), true);
});

test("reuses matching verified NOR cache without re-uploading blocks", async () => {
  const version = "V00_R005_CA035";
  const e31 = new File([new Uint8Array(512), version], "SHARK-NTN_E31_CHIP_ST1000_V00-R005-CA035_20261202.bin");
  const dsp = new File(["DSP0", new Uint8Array(128)], "SHARK-NTN_DSP_CHIP_ST1000_V00-R005-CA035_20261202.bin");
  const pkg = await prepareNtnPackage({ E31: e31, DSP: dsp }, 4);
  const replies = [];
  const seenTypes = [];
  const input = { byte: async () => replies.shift() ?? -1 };
  const port = {
    async write(packet) {
      const frame = decodeNupgFrame(packet);
      seenTypes.push(frame.type);
      const payload = new Uint8Array(16);
      if (frame.type === 12) payload.set([2, 1, 2, 0, pkg.baseProfile]);
      else payload.set([2, 0, 2, 0, pkg.baseProfile]);
      new DataView(payload.buffer).setUint32(8, pkg.rawLength);
      new DataView(payload.buffer).setUint32(12, pkg.rawLength);
      replies.push(...encodeNupgFrame({ ...frame, type: 0x80, payload }));
    }
  };
  const session = new NtnUpgradeSession(port, input, { windowSize: 3, allowReuse: true });
  await session.stage(pkg, () => {});
  assert.equal(seenTypes.includes(12), true);
  assert.equal(seenTypes.includes(2), false);
  assert.equal(seenTypes.includes(5), false);
});

test("negotiates supported session baud (256000/128000) and automatically falls back to 115200 on probe failure", async () => {
  const makeEnv = (failBaud) => {
    const replies = [];
    const reopens = [];
    let baudRate = 115200;
    const port = {
      get baudRate() { return baudRate; },
      async write(bytes) {
        if (bytes[0] === 65) return;
        const frame = decodeNupgFrame(bytes);
        if (baudRate === failBaud) return;
        const payload = new Uint8Array(16);
        replies.push(...encodeNupgFrame({ ...frame, type: 0x80, payload }));
      }
    };
    const input = {
      byte: async () => replies.shift() ?? -1,
      line: async (_t, match) => {
        const line = "+MCUNTNUPG:READY,1";
        if (match(line)) return line;
        throw new Error("等待设备响应超时");
      }
    };
    const reopen = async next => { baudRate = next; reopens.push(next); };
    return { port, input, reopen, reopens };
  };

  const okEnv = makeEnv(0);
  const okOpen = await openNtnUpgradeSession(okEnv.port, okEnv.input, { pause: async () => {}, windowSize: 3 });
  const boosted = await negotiateNtnSessionBaud(okOpen.session, okEnv.port, okEnv.input,
    { wire: 4, max_baud: 256000, window: 3 }, { reopen: okEnv.reopen, pause: async () => {} });
  assert.equal(boosted.boosted, true);
  assert.equal(boosted.activeBaud, 256000);
  assert.deepEqual(okEnv.reopens, [256000]);

  const fbEnv = makeEnv(256000);
  const fbOpen = await openNtnUpgradeSession(fbEnv.port, fbEnv.input, { pause: async () => {}, windowSize: 2 });
  const fallback = await negotiateNtnSessionBaud(fbOpen.session, fbEnv.port, fbEnv.input,
    { wire: 4, max_baud: 256000, window: 2 }, { reopen: fbEnv.reopen, pause: async () => {} });
  assert.equal(fallback.boosted, false);
  assert.equal(fallback.activeBaud, 115200);
  assert.deepEqual(fbEnv.reopens, [256000, 115200]);

  // Legacy capability declaring 230400 negotiates 128000 (supported) rather than fake 230400
  const cap128Env = makeEnv(0);
  const cap128Open = await openNtnUpgradeSession(cap128Env.port, cap128Env.input, { pause: async () => {}, windowSize: 2 });
  const cap128 = await negotiateNtnSessionBaud(cap128Open.session, cap128Env.port, cap128Env.input,
    { wire: 4, max_baud: 230400, window: 2 }, { reopen: cap128Env.reopen, pause: async () => {} });
  assert.equal(cap128.boosted, true);
  assert.equal(cap128.activeBaud, 128000);
  assert.deepEqual(cap128Env.reopens, [128000]);

  // P1-01: STATUS returning error=5 (UPG_UART) at target baud must fall back instead of reporting boosted=true
  const errReplies = [];
  const errReopens = [];
  let errBaud = 115200;
  const errPort = {
    get baudRate() { return errBaud; },
    async write(bytes) {
      if (bytes[0] === 65) return;
      const frame = decodeNupgFrame(bytes);
      const payload = new Uint8Array(16);
      if (errBaud === 256000 && frame.type === 0x01) payload[3] = 5;
      errReplies.push(...encodeNupgFrame({ ...frame, type: 0x80, payload }));
    }
  };
  const errInput = {
    byte: async () => errReplies.shift() ?? -1,
    line: async (_t, match) => {
      const line = "+MCUNTNUPG:READY,1";
      if (match(line)) return line;
      throw new Error("timeout");
    }
  };
  const errOpen = await openNtnUpgradeSession(errPort, errInput, { pause: async () => {}, windowSize: 2 });
  const errFb = await negotiateNtnSessionBaud(errOpen.session, errPort, errInput,
    { wire: 4, max_baud: 256000, window: 2 }, { reopen: async b => { errBaud = b; errReopens.push(b); }, pause: async () => {} });
  assert.equal(errFb.boosted, false);
  assert.equal(errFb.activeBaud, 115200);
  assert.deepEqual(errReopens, [256000, 115200]);
});

test("recovers from dropped pipelined request frame via confirmCommittedData without sequence deadlock", async () => {
  const version = "V00_R005_CA033";
  const e31 = new File([new Uint8Array(6144).map((_, i) => (i * 17) & 0xff), version],
    "SHARK-NTN_E31_CHIP_ST1000_V00-R005-CA033_20261010.bin");
  const pkg = await prepareNtnPackage({ E31: e31 }, 4, { compress: false });
  const replies = [];
  const history = new Map();
  let lastSeq = 0;
  let state = 0;
  let phase = 0;
  let storedProfile = 0;
  let done = 0;
  let dropCount = 0;
  const origNow = Date.now;
  let fakeNow = origNow();
  Date.now = () => fakeNow;
  try {
    const input = {
      byte: async () => {
        if (replies.length) return replies.shift();
        fakeNow += 2000;
        return -1;
      }
    };
    const port = {
      async write(packet) {
        if (packet.length < 22) return;
        const frame = decodeNupgFrame(packet);
        if (history.has(frame.sequence)) {
          replies.push(...history.get(frame.sequence));
          return;
        }
        /* Simulate 7 consecutive drops of the first pipelined DATA frame (initial + 6 exchange retries)
         * so stageWindowed is forced into confirmCommittedData while sequence is ahead. */
        if (frame.type === 5 && frame.sequence === 2 && dropCount < 7) {
          dropCount += 1;
          return;
        }
        if (frame.sequence !== lastSeq + 1 && frame.type !== 1) return;
        if (frame.type === 2) {
          state = 1;
          phase = 2;
          storedProfile = frame.payload[0];
        }
        if (frame.type === 5 && frame.sequence === lastSeq + 1) {
          done += frame.payload.length - 4;
        }
        if (frame.type === 7 && frame.sequence === lastSeq + 1) state = 2;
        const payload = new Uint8Array(16);
        payload.set([state, 0, phase, 0, storedProfile, 0, 0, 0]);
        new DataView(payload.buffer).setUint32(8, done);
        new DataView(payload.buffer).setUint32(12, pkg.rawLength);
        const reply = encodeNupgFrame({ ...frame, type: 0x80, payload });
        if (frame.sequence === lastSeq + 1) {
          lastSeq = frame.sequence;
          history.set(frame.sequence, reply);
        }
        replies.push(...reply);
      }
    };
    const session = new NtnUpgradeSession(port, input, { windowSize: 2 });
    session.writeFrame = async bytes => port.write(bytes);
    await session.stage(pkg, () => {});
    assert.equal(done, pkg.rawLength);
  } finally {
    Date.now = origNow;
  }
});

test("falls back to cold upload when REUSE fails with UPG_IMAGE (error 4) and falls back to raw when deflate-raw throws", async () => {
  const version = "V00_R005_CA033";
  const e31 = new File([new Uint8Array(2048).fill(0x55), version],
    "SHARK-NTN_E31_CHIP_ST1000_V00-R005-CA033_20261010.bin");

  const OrigCS = globalThis.CompressionStream;
  globalThis.CompressionStream = class {
    constructor() { throw new RangeError("deflate-raw unsupported"); }
  };
  let rawPkg;
  try {
    rawPkg = await prepareNtnPackage({ E31: e31 }, 4, { compress: true });
    assert.equal(rawPkg.compressed, false);
  } finally {
    globalThis.CompressionStream = OrigCS;
  }

  const replies = [];
  const seenTypes = [];
  let state = 2;
  let error = 0;
  let done = 0;
  let pendingReuseFail = false;
  const input = { byte: async () => replies.shift() ?? -1 };
  const port = {
    async write(bytes) {
      const frame = decodeNupgFrame(bytes);
      seenTypes.push(frame.type);
      const payload = new Uint8Array(16);
      if (frame.type === 12) {
        state = 0;
        error = 0;
        pendingReuseFail = true;
        payload.set([state, 1, 2, error, 0, 0, 0, 0]);
      } else if (frame.type === 1 && pendingReuseFail) {
        pendingReuseFail = false;
        state = 0;
        error = 4;
        payload.set([state, 0, 2, error, 0, 0, 0, 0]);
      } else {
        error = 0;
        if (frame.type === 2) { state = 1; done = 0; }
        if (frame.type === 5) done += frame.payload.length - 4;
        if (frame.type === 7) state = 2;
        payload.set([state, 0, 2, error, rawPkg.baseProfile, 0, 0, 0]);
        new DataView(payload.buffer).setUint32(8, done);
        new DataView(payload.buffer).setUint32(12, rawPkg.rawLength);
      }
      replies.push(...encodeNupgFrame({ ...frame, type: 0x80, payload }));
    }
  };
  const session = new NtnUpgradeSession(port, input, { windowSize: 2, allowReuse: true });
  session.writeFrame = async bytes => port.write(bytes);
  await session.stage(rawPkg, () => {});
  assert.equal(seenTypes.filter(t => t === 12).length, 1);
  assert.equal(seenTypes.includes(1), true);
  assert.equal(seenTypes.filter(t => t === 2).length, 1);
  assert.equal(seenTypes.includes(5), true);
  assert.equal(done, rawPkg.rawLength);
});

test("does not send BEGIN when REUSE fails with UPG_STORAGE (error 3) and surfaces error 15 (UPG_NOMEM)", async () => {
  const version = "V00_R005_CA033";
  const e31 = new File([new Uint8Array(1024).fill(0x55), version],
    "SHARK-NTN_E31_CHIP_ST1000_V00-R005-CA033_20261010.bin");
  const pkg = await prepareNtnPackage({ E31: e31 }, 4, { compress: false });

  {
    const replies = [];
    const seenTypes = [];
    let pendingStorageFail = false;
    const input = { byte: async () => replies.shift() ?? -1 };
    const port = {
      async write(bytes) {
        const frame = decodeNupgFrame(bytes);
        seenTypes.push(frame.type);
        const payload = new Uint8Array(16);
        if (frame.type === 12) {
          pendingStorageFail = true;
          payload.set([0, 1, 2, 0, 0, 0, 0, 0]);
        } else if (frame.type === 1 && pendingStorageFail) {
          pendingStorageFail = false;
          payload.set([0, 0, 2, 3, 0, 0, 0, 0]);
        } else {
          payload.set([0, 0, 2, 0, 0, 0, 0, 0]);
        }
        replies.push(...encodeNupgFrame({ ...frame, type: 0x80, payload }));
      }
    };
    const session = new NtnUpgradeSession(port, input, { windowSize: 2, allowReuse: true });
    session.writeFrame = async bytes => port.write(bytes);
    await assert.rejects(() => session.stage(pkg, () => {}), err => err.code === 3);
    assert.equal(seenTypes.filter(t => t === 2).length, 0);
  }

  {
    const replies = [];
    const seenTypes = [];
    const input = { byte: async () => replies.shift() ?? -1 };
    const port = {
      async write(bytes) {
        const frame = decodeNupgFrame(bytes);
        seenTypes.push(frame.type);
        const payload = new Uint8Array(16);
        payload.set([0, 0, 2, frame.type === 2 ? 15 : 0, 0, 0, 0, 0]);
        replies.push(...encodeNupgFrame({ ...frame, type: frame.type === 2 ? 0x81 : 0x80, payload }));
      }
    };
    const session = new NtnUpgradeSession(port, input, { windowSize: 2, allowReuse: false });
    session.writeFrame = async bytes => port.write(bytes);
    await assert.rejects(() => session.stage({ ...pkg, compressed: true }, () => {}), err => err.code === 15);
    assert.equal(seenTypes.filter(t => t === 2).length, 1);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { decodeNupgFrame, encodeNupgFrame } from "../src/ntn-upgrade-wire.js";
import { NtnUpgradeSession, compileCa034Nv, prepareNtnPackage } from "../src/ntn-upgrade.js";

function mockDevice() {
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
      if (lastRequest?.sequence === frame.sequence) {
        assert.deepEqual(frame, lastRequest);
        send(lastReply);
        return;
      }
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
      lastRequest = frame;
      lastReply = encodeNupgFrame({ ...frame, type: 0x80, payload });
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

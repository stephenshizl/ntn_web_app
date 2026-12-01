import test from "node:test";
import assert from "node:assert/strict";
import { decodeNupgFrame, encodeNupgFrame } from "../src/ntn-upgrade-wire.js";
import { NtnUpgradeSession, compileCa034Nv } from "../src/ntn-upgrade.js";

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

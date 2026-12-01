import test from "node:test";
import assert from "node:assert/strict";
import { decodeNupgFrame, encodeNupgFrame, NUPG_MAX_PAYLOAD } from "../src/ntn-upgrade-wire.js";

const fixture = {
  type: 0x05,
  session: 0x10203040,
  sequence: 0x01020304,
  payload: Uint8Array.of(0, 13, 10, 43, 43, 43, 65, 84, 78, 85, 80, 71, 255)
};
// Independently generated with struct.pack and zlib.crc32.
const golden = "4e555047010500001020304001020304000d000d0a2b2b2b41544e555047ffc4d180cd";

test("NUPG wire matches the golden frame and preserves binary payload", () => {
  const wire = encodeNupgFrame(fixture);
  assert.equal(Buffer.from(wire).toString("hex"), golden);
  const withPrefix = new Uint8Array(wire.length + 1);
  withPrefix.set(wire, 1);
  assert.deepEqual(decodeNupgFrame(withPrefix.subarray(1)), fixture);
});

test("NUPG accepts zero and maximum payload lengths and rejects malformed frames", () => {
  for (const length of [0, NUPG_MAX_PAYLOAD]) {
    const frame = { ...fixture, payload: new Uint8Array(length).fill(0xa5) };
    assert.deepEqual(decodeNupgFrame(encodeNupgFrame(frame)), frame);
  }
  assert.throws(() => encodeNupgFrame({ ...fixture, payload: new Uint8Array(NUPG_MAX_PAYLOAD + 1) }));
  assert.throws(() => encodeNupgFrame({ ...fixture, session: 0 }));
  assert.throws(() => encodeNupgFrame({ ...fixture, sequence: 0x100000000 }));

  const wire = encodeNupgFrame(fixture);
  assert.throws(() => decodeNupgFrame(wire.subarray(0, -1)));
  assert.throws(() => decodeNupgFrame(Uint8Array.of(...wire, 0)));
  for (const index of [0, 4, 6, 12, 16, 18, wire.length - 1]) {
    const altered = wire.slice();
    altered[index] ^= 1;
    assert.throws(() => decodeNupgFrame(altered));
  }
});

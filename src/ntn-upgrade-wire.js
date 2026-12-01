// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

const MAGIC = Uint8Array.of(0x4e, 0x55, 0x50, 0x47);
const VERSION = 1;
const HEADER_SIZE = 18;
const OVERHEAD = 22;
export const NUPG_MAX_PAYLOAD = 1024;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (~crc) >>> 0;
}

function isUint(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function encodeNupgFrame({ type, session, sequence, payload = new Uint8Array() }) {
  if (!isUint(type, 0, 0xff) || !isUint(session, 1, 0xffffffff)
      || !isUint(sequence, 1, 0xffffffff) || !(payload instanceof Uint8Array)
      || payload.length > NUPG_MAX_PAYLOAD) {
    throw new RangeError("Invalid NUPG frame fields");
  }

  const wire = new Uint8Array(OVERHEAD + payload.length);
  const view = new DataView(wire.buffer);
  wire.set(MAGIC);
  wire[4] = VERSION;
  wire[5] = type;
  view.setUint32(8, session);
  view.setUint32(12, sequence);
  view.setUint16(16, payload.length);
  wire.set(payload, HEADER_SIZE);
  const crcOffset = HEADER_SIZE + payload.length;
  view.setUint32(crcOffset, crc32(wire.subarray(MAGIC.length, crcOffset)));
  return wire;
}

// Decode exactly one complete frame. The payload view borrows the input buffer.
export function decodeNupgFrame(wire) {
  if (!(wire instanceof Uint8Array) || wire.length < OVERHEAD
      || wire.length > OVERHEAD + NUPG_MAX_PAYLOAD
      || !MAGIC.every((byte, index) => byte === wire[index]) || wire[4] !== VERSION) {
    throw new Error("Invalid NUPG header");
  }

  const view = new DataView(wire.buffer, wire.byteOffset, wire.byteLength);
  const session = view.getUint32(8);
  const sequence = view.getUint32(12);
  const length = view.getUint16(16);
  if (view.getUint16(6) !== 0 || session === 0 || sequence === 0 || wire.length !== OVERHEAD + length) {
    throw new Error("Invalid NUPG frame fields");
  }
  const crcOffset = HEADER_SIZE + length;
  if (view.getUint32(crcOffset) !== crc32(wire.subarray(MAGIC.length, crcOffset))) {
    throw new Error("Invalid NUPG CRC");
  }
  return { type: wire[5], session, sequence, payload: wire.subarray(HEADER_SIZE, crcOffset) };
}

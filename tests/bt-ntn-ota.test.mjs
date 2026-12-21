// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import test from "node:test";
import assert from "node:assert/strict";

import { CTRL2_TYPE, Ctrl2Decoder, encodeCtrl2Frame } from "../src/ctrl2-codec.js";
import { BtSppClient, STANDARD_SPP_UUID } from "../src/bt-spp-client.js";
import { decodeNupgFrame, encodeNupgFrame } from "../src/ntn-upgrade-wire.js";
import { NTN_STATE } from "../src/ntn-upgrade.js";
import {
  BT_NUPG_CMD,
  BT_NUPG_PROFILE_E31_DSP,
  BtNtnOtaSession,
  prepareBtNtnPackage,
  verifyBtNtnAfterInstall
} from "../src/bt-ntn-ota.js";

function makeNtnFiles(version = "V00_R005_CA035", e31Size = 2400, dspSize = 600) {
  const verTag = version.replaceAll("_", "-");
  const e31Body = new Uint8Array(e31Size);
  for (let i = 0; i < e31Body.length; i += 1) e31Body[i] = (i * 7 + 13) & 0xff;
  const verBytes = new TextEncoder().encode(version);
  e31Body.set(verBytes, 64);
  const dspBody = new Uint8Array(dspSize);
  dspBody.set([0x44, 0x53, 0x50, 0x30], 0); // "DSP0"
  for (let i = 4; i < dspBody.length; i += 1) dspBody[i] = (i * 3 + 5) & 0xff;
  return {
    E31: new File([e31Body], `SHARK-NTN_E31_CHIP_ST1000_${verTag}_20261221.bin`),
    DSP: new File([dspBody], `SHARK-NTN_DSP_CHIP_ST1000_${verTag}_20261221.bin`)
  };
}

function encodeNupgStatusReply({
  session,
  sequence,
  type = 0x80,
  state = 0,
  busy = 0,
  phase = 0,
  error = 0,
  profile = 0x23,
  done = 0,
  total = 0
}) {
  const payload = new Uint8Array(16);
  payload[0] = state;
  payload[1] = busy ? 1 : 0;
  payload[2] = phase;
  payload[3] = error;
  payload[4] = profile;
  const view = new DataView(payload.buffer);
  view.setUint32(8, done >>> 0, false);
  view.setUint32(12, total >>> 0, false);
  return encodeNupgFrame({ type, session, sequence, payload });
}

function createFakeNtnSppPort(onNupgWire, onLocal, onNtnAt) {
  let rxController = null;
  const rxDec = new Ctrl2Decoder();
  const readable = new ReadableStream({
    start(controller) {
      rxController = controller;
    }
  });
  const writable = new WritableStream({
    write(chunk) {
      const frames = rxDec.feed(new Uint8Array(chunk));
      for (const frame of frames) {
        if (frame.type === CTRL2_TYPE.LOCAL_REQUEST) {
          const cmd = frame.text.trim();
          let text = onLocal ? onLocal(cmd) : null;
          if (text == null) {
            if (cmd === "AT+MCUVER?") {
              text = '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":"112233445566778899AABBCC"}\r\nOK\r\n';
            } else if (cmd === "AT+MCUBTIDENT?") {
              text = '+MCUBTIDENT:{"terminal_sn":"SN1","imei":"123","uid":"112233445566778899AABBCC"}\r\nOK\r\n';
            } else {
              text = "OK\r\n";
            }
          }
          rxController.enqueue(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, frame.requestId, text));
        } else if (frame.type === CTRL2_TYPE.NTN_REQUEST) {
          const res = onNtnAt ? onNtnAt(frame.text.trim()) : { ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" };
          if (res.text) {
            rxController.enqueue(encodeCtrl2Frame(CTRL2_TYPE.NTN_FRAGMENT, frame.requestId, res.text));
          }
          rxController.enqueue(encodeCtrl2Frame(CTRL2_TYPE.NTN_FINAL, frame.requestId, JSON.stringify({ ok: res.ok, error: res.error })));
        } else if (frame.type === CTRL2_TYPE.NTN_OTA_REQ) {
          const replyWire = onNupgWire(frame.payload);
          if (replyWire) {
            rxController.enqueue(encodeCtrl2Frame(CTRL2_TYPE.NTN_OTA_RESP, frame.requestId, replyWire));
          }
        }
      }
    }
  });
  return {
    getInfo() { return { bluetoothServiceClassId: STANDARD_SPP_UUID }; },
    async open() {},
    async close() { try { rxController?.close(); } catch { /* ignore */ } },
    readable,
    writable
  };
}

test("prepareBtNtnPackage validates E31+DSP raw profile=0x23 and rejects mismatch/bad header", async () => {
  const files = makeNtnFiles("V00_R005_CA035", 2400, 600);
  const pkg = await prepareBtNtnPackage(files);
  assert.equal(pkg.profile, BT_NUPG_PROFILE_E31_DSP);
  assert.equal(pkg.compressed, false);
  assert.equal(pkg.rawLength, 3000);
  assert.equal(pkg.manifest.length, 176);
  assert.equal(pkg.version, "V00_R005_CA035");

  await assert.rejects(() => prepareBtNtnPackage({ E31: files.E31 }), /同时选择/);
  const other = makeNtnFiles("V00_R005_CA036", 2400, 600);
  await assert.rejects(() => prepareBtNtnPackage({ E31: files.E31, DSP: other.DSP }), /同一版本/);
});

test("BtNtnOtaSession uploads raw E31+DSP over CTRL2 0x0D/0x0E with lost ACK retry, HASH->READY, INSTALL->COMPLETE, and CGMR verify", async () => {
  const pkg = await prepareBtNtnPackage(makeNtnFiles("V00_R005_CA035", 2400, 600));
  const stored = new Uint8Array(pkg.rawLength);
  let state = 0;
  let busy = 0;
  let phase = 0;
  let done = 0;
  let lastSeq = 0;
  let droppedOnce = false;
  let hashPolls = 0;
  let installPolls = 0;
  let installStarts = 0;
  const history = new Map();

  const port = createFakeNtnSppPort(wire => {
    const req = decodeNupgFrame(wire);
    if (history.has(req.sequence)) {
      return history.get(req.sequence);
    }
    let type = 0x80;
    let error = 0;
    if (req.type === BT_NUPG_CMD.HELLO) {
      if (busy && phase === 2) {
        hashPolls += 1;
        if (hashPolls >= 2) {
          busy = 0;
          state = NTN_STATE.READY;
          done = pkg.rawLength;
        }
      } else if (busy && phase === 3) {
        installPolls += 1;
        if (installPolls >= 2) {
          busy = 0;
          state = NTN_STATE.COMPLETE;
          done = pkg.rawLength;
        }
      }
    } else if (req.type === BT_NUPG_CMD.REUSE) {
      // Cache mismatch MUST return explicit UPG_IMAGE (4) error, NOT fake OK!
      type = 0x81;
      error = 4;
    } else if (req.type === BT_NUPG_CMD.BEGIN) {
      assert.equal(req.payload[0], 0x23);
      assert.equal(req.payload.length, 177);
      state = 1;
      phase = 2;
      done = 0;
    } else if (req.type === BT_NUPG_CMD.DATA) {
      const off = new DataView(req.payload.buffer, req.payload.byteOffset).getUint32(0, false);
      const data = req.payload.subarray(4);
      assert.equal(off, done);
      stored.set(data, off);
      done += data.length;
    } else if (req.type === BT_NUPG_CMD.FINISH) {
      assert.equal(done, pkg.rawLength);
      busy = 1;
      phase = 2;
    } else if (req.type === BT_NUPG_CMD.INSTALL) {
      assert.equal(state, NTN_STATE.READY);
      installStarts += 1;
      busy = 1;
      phase = 3;
      state = NTN_STATE.INSTALLING;
      done = 0;
    }
    const reply = encodeNupgStatusReply({
      session: req.session,
      sequence: req.sequence,
      type,
      state,
      busy,
      phase,
      error,
      done,
      total: pkg.rawLength
    });
    lastSeq = req.sequence;
    history.set(req.sequence, reply);
    if (req.type === BT_NUPG_CMD.DATA && !droppedOnce) {
      droppedOnce = true;
      return null; // Simulate lost Bluetooth ACK -> client retries same sequence -> hits idempotent history
    }
    return reply;
  });

  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  await spp.connectStandardSpp();
  const session = new BtNtnOtaSession(spp, { requestTimeoutMs: 60, pollIntervalMs: 5, sleepFn: async () => {} });
  const stageRes = await session.stagePackage(pkg);
  assert.equal(stageRes.reused, false);
  assert.equal(stageRes.status.state, NTN_STATE.READY);
  assert.equal(droppedOnce, true);
  assert.deepEqual(stored, pkg.image);

  const installStatus = await session.install();
  assert.equal(installStatus.state, NTN_STATE.COMPLETE);
  assert.equal(installStarts, 1);

  const ver = await verifyBtNtnAfterInstall({ spp, expectedVersion: pkg.version });
  assert.equal(ver.ok, true);
  assert.equal(ver.localAtOk, true);
  assert.match(ver.actualVersion, /V00_R005_CA035/);
  await spp.drainAndDisconnect("done");
});

test("BtNtnOtaSession reuses verified NOR cache on REUSE hit and aborts on low voltage without upload/install", async () => {
  const pkg = await prepareBtNtnPackage(makeNtnFiles("V00_R005_CA035", 1024, 512));

  // Case 1: REUSE hits -> JOB_HASH -> READY with 0 DATA frames
  {
    const seen = [];
    let polls = 0;
    const port = createFakeNtnSppPort(wire => {
      const req = decodeNupgFrame(wire);
      seen.push(req.type);
      if (req.type === BT_NUPG_CMD.REUSE) {
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: 2, busy: 1, phase: 2, total: pkg.rawLength });
      }
      if (req.type === BT_NUPG_CMD.HELLO && seen.includes(BT_NUPG_CMD.REUSE)) {
        polls += 1;
        return encodeNupgStatusReply({
          session: req.session,
          sequence: req.sequence,
          state: NTN_STATE.READY,
          busy: polls < 2 ? 1 : 0,
          phase: 2,
          done: pkg.rawLength,
          total: pkg.rawLength
        });
      }
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: 0, total: pkg.rawLength });
    });
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const session = new BtNtnOtaSession(spp, { pollIntervalMs: 5, sleepFn: async () => {} });
    const res = await session.stagePackage(pkg);
    assert.equal(res.reused, true);
    assert.equal(res.status.state, NTN_STATE.READY);
    assert.equal(seen.includes(BT_NUPG_CMD.DATA), false);
    await spp.drainAndDisconnect("done");
  }

  // Case 2: Low voltage on REUSE (UPG_STORAGE=3) MUST fail immediately without falling through to BEGIN/INSTALL
  {
    let beginCalled = false;
    const port = createFakeNtnSppPort(wire => {
      const req = decodeNupgFrame(wire);
      if (req.type === BT_NUPG_CMD.REUSE) {
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, error: 3 });
      }
      if (req.type === BT_NUPG_CMD.BEGIN) beginCalled = true;
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: 0 });
    });
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const session = new BtNtnOtaSession(spp, { sleepFn: async () => {} });
    await assert.rejects(() => session.stagePackage(pkg), /UPG_STORAGE=3/);
    assert.equal(beginCalled, false);
    await spp.drainAndDisconnect("done");
  }
});

test("verifyBtNtnAfterInstall rejects mismatched AT+CGMR version", async () => {
  const port = createFakeNtnSppPort(
    () => null,
    null,
    () => ({ ok: true, error: 0, text: "V00_R005_CA034\r\nOK\r\n" })
  );
  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  await spp.connectStandardSpp();
  const ver = await verifyBtNtnAfterInstall({ spp, expectedVersion: "V00_R005_CA035" });
  assert.equal(ver.ok, false);
  assert.match(ver.reason, /版本不匹配/);
  await spp.drainAndDisconnect("done");
});

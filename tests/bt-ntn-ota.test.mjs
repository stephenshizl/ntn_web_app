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

test("prepareBtNtnPackage supports E31/DSP/BOOT/NV combinations with deflate compression and rejects invalid inputs", async () => {
  const files = makeNtnFiles("V00_R005_CA035", 2400, 600);
  const pkg = await prepareBtNtnPackage(files, { compress: false });
  assert.equal(pkg.profile, BT_NUPG_PROFILE_E31_DSP);
  assert.equal(pkg.compressed, false);
  assert.equal(pkg.rawLength, 3000);
  assert.equal(pkg.manifest.length, 176);
  assert.equal(pkg.version, "V00_R005_CA035");
  assert.equal(pkg.componentsLabel, "E31+DSP");
  assert.equal(pkg.hasVersionComponent, true);

  // Single E31 allowed now
  const e31Only = await prepareBtNtnPackage({ E31: files.E31 }, { compress: false });
  assert.equal(e31Only.baseProfile, 0x21);
  assert.equal(e31Only.componentsLabel, "E31");

  // BOOT-only allowed (no version string required)
  const bootFile = {
    name: "shark_ntn_second_boot_test.bin",
    size: 2048,
    async arrayBuffer() { return new Uint8Array(2048).fill(0x5a).buffer; }
  };
  const bootOnly = await prepareBtNtnPackage({ BOOT: bootFile });
  assert.equal(bootOnly.baseProfile, 0x24);
  assert.equal(bootOnly.compressed, true);
  assert.equal(bootOnly.profile, 0x64);
  assert.ok(bootOnly.image.length < bootOnly.rawLength);
  assert.equal(bootOnly.version, "");
  assert.equal(bootOnly.hasVersionComponent, false);

  // Deflate auto-enabled for compressible E31+DSP
  const defPkg = await prepareBtNtnPackage(files);
  assert.equal(defPkg.baseProfile, 0x23);
  assert.equal(defPkg.profile, 0x63);
  assert.equal(defPkg.compressed, true);
  assert.ok(defPkg.rawImage instanceof Uint8Array);
  assert.ok(defPkg.image.length < defPkg.rawLength);

  // Empty selection & version mismatch still rejected
  await assert.rejects(() => prepareBtNtnPackage({}), /至少选择一项/);
  const other = makeNtnFiles("V00_R005_CA036", 2400, 600);
  await assert.rejects(() => prepareBtNtnPackage({ E31: files.E31, DSP: other.DSP }), /同一版本/);
});

test("BtNtnOtaSession uploads raw E31+DSP over CTRL2 0x0D/0x0E with lost ACK retry, HASH->READY, INSTALL->COMPLETE, and CGMR verify", async () => {
  const pkg = await prepareBtNtnPackage(makeNtnFiles("V00_R005_CA035", 2400, 600), { compress: false });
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
  const session = new BtNtnOtaSession(spp, { requestTimeoutMs: 60, pollIntervalMs: 5, windowSize: 1, sleepFn: async () => {} });
  const stageRes = await session.stagePackage(pkg);
  assert.equal(stageRes.reused, false);
  assert.equal(stageRes.status.state, NTN_STATE.READY);
  assert.equal(droppedOnce, true);
  assert.deepEqual(stored, pkg.image);

  const installStatus = await session.install();
  assert.equal(installStatus.state, NTN_STATE.COMPLETE);
  assert.equal(installStarts, 1);

  const ver = await verifyBtNtnAfterInstall({
    spp,
    expectedUid: "112233445566778899AABBCC",
    expectedVersion: pkg.version,
    ntnStatus: installStatus,
    installRequested: true
  });
  assert.equal(ver.ok, true);
  assert.equal(ver.localAtOk, true);
  assert.equal(ver.actualUid, "112233445566778899AABBCC");
  assert.match(ver.actualVersion, /V00_R005_CA035/);
  await spp.drainAndDisconnect("done");
});

test("BtNtnOtaSession falls back from deflate to raw on UPG_NOMEM(15) and pipelines 2-frame window with lost ACK recovery", async () => {
  const files = makeNtnFiles("V00_R005_CA035", 3200, 600);
  const pkg = await prepareBtNtnPackage(files, { compress: true });
  assert.equal(pkg.compressed, true);
  assert.equal(pkg.profile, 0x63);

  const stored = new Uint8Array(pkg.rawLength);
  let state = 0;
  let busy = 0;
  let phase = 0;
  let done = 0;
  let lastDataSeq = 0;
  let beginCount = 0;
  let droppedOnce = false;
  let maxObservedInFlight = 0;
  let activeInFlight = 0;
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
        busy = 0;
        state = NTN_STATE.READY;
        done = pkg.rawLength;
      }
    } else if (req.type === BT_NUPG_CMD.REUSE) {
      type = 0x81;
      error = 4;
    } else if (req.type === BT_NUPG_CMD.BEGIN) {
      beginCount += 1;
      if (beginCount === 1) {
        assert.equal(req.payload[0], 0x63);
        type = 0x81;
        error = 15; // UPG_NOMEM -> must auto-fallback to raw 0x23!
      } else {
        assert.equal(req.payload[0], 0x23);
        state = 1;
        phase = 2;
        done = 0;
      }
    } else if (req.type === BT_NUPG_CMD.DATA) {
      activeInFlight += 1;
      maxObservedInFlight = Math.max(maxObservedInFlight, activeInFlight);
      const off = new DataView(req.payload.buffer, req.payload.byteOffset).getUint32(0, false);
      const data = req.payload.subarray(4);
      assert.equal(off, done);
      assert.ok(data.length <= 900);
      stored.set(data, off);
      done += data.length;
      lastDataSeq = req.sequence & 0xffff;
      activeInFlight -= 1;
    } else if (req.type === BT_NUPG_CMD.FINISH) {
      assert.equal(done, pkg.rawLength);
      busy = 1;
      phase = 2;
    }
    const reply = encodeNupgStatusReply({
      session: req.session,
      sequence: req.sequence,
      type,
      state,
      busy,
      phase,
      error,
      dataSeq: lastDataSeq,
      done,
      total: pkg.rawLength
    });
    history.set(req.sequence, reply);
    if (req.type === BT_NUPG_CMD.DATA && !droppedOnce) {
      droppedOnce = true;
      return null;
    }
    return reply;
  });

  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  await spp.connectStandardSpp();
  const session = new BtNtnOtaSession(spp, { requestTimeoutMs: 60, pollIntervalMs: 5, windowSize: 2, sleepFn: async () => {} });
  const stageRes = await session.stagePackage(pkg);
  assert.equal(beginCount, 2, "压缩 BEGIN 返回 UPG_NOMEM 后应自动回退原始模式");
  assert.equal(stageRes.compressed, false);
  assert.equal(stageRes.status.state, NTN_STATE.READY);
  assert.equal(droppedOnce, true);
  assert.deepEqual(stored, pkg.rawImage);

  // BOOT/NV-only post-install verify allows empty expectedVersion when requireVersion=false
  const verNoVer = await verifyBtNtnAfterInstall({
    spp,
    expectedUid: "112233445566778899AABBCC",
    expectedVersion: "",
    requireVersion: false,
    ntnStatus: { state: NTN_STATE.COMPLETE, error: 0, busy: false },
    installRequested: true
  });
  assert.equal(verNoVer.ok, true);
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

test("verifyBtNtnAfterInstall enforces same-board UID, non-empty CGMR, COMPLETE(error=0), and rejects wrong board or missing conditions (R5)", async () => {
  const completeStatus = { state: NTN_STATE.COMPLETE, error: 0, busy: false };
  const targetUid = "112233445566778899AABBCC";

  // 1. Mismatched version on same board -> fail
  {
    const port = createFakeNtnSppPort(() => null, null, () => ({ ok: true, error: 0, text: "V00_R005_CA034\r\nOK\r\n" }));
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ver = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: completeStatus, installRequested: true });
    assert.equal(ver.ok, false);
    assert.match(ver.reason, /版本不匹配/);
    await spp.drainAndDisconnect("done");
  }

  // 2. Different board UID with SAME target version -> MUST fail (uidMismatch)
  {
    const port = createFakeNtnSppPort(
      () => null,
      cmd => cmd === "AT+MCUVER?" ? '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":"BBBBBBBBBBBBBBBBBBBBBBBB"}\r\nOK\r\n' : "OK\r\n",
      () => ({ ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" })
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ver = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: completeStatus, installRequested: true });
    assert.equal(ver.ok, false);
    assert.equal(ver.uidMismatch, true);
    assert.equal(ver.actualUid, "BBBBBBBBBBBBBBBBBBBBBBBB");
    await spp.drainAndDisconnect("done");
  }

  // 3. Empty/missing UID from device -> MUST fail
  {
    const port = createFakeNtnSppPort(
      () => null,
      cmd => cmd === "AT+MCUVER?" ? '+MCUVER:{"fw":"1.0.0","ctrl":2}\r\nOK\r\n'
        : (cmd === "AT+MCUBTIDENT?" ? '+MCUBTIDENT:{"terminal_sn":"SN1"}\r\nOK\r\n' : "OK\r\n"),
      () => ({ ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" })
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ver = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: completeStatus, installRequested: true });
    assert.equal(ver.ok, false);
    assert.equal(ver.uidMismatch, true);
    assert.equal(ver.actualUid, "");
    await spp.drainAndDisconnect("done");
  }

  // 4. Empty AT+CGMR version (only OK, or empty key labels) -> MUST fail even when expectedVersion is empty
  {
    const port = createFakeNtnSppPort(() => null, null, () => ({ ok: true, error: 0, text: "AT+CGMR\rfirmware:\r\nhardware:\r\nrfe:\r\n\r\nOK\r\n" }));
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ver = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: completeStatus, installRequested: true });
    assert.equal(ver.ok, false);
    assert.equal(ver.actualVersion, "");
    await spp.drainAndDisconnect("done");
  }

  // 4b. Echoed AT+CGMR with bare CR or glued prefix before firmware: -> MUST extract firmware:V00_R005_CA035, never "hardware:"
  for (const sample of [
    "AT+CGMR\rfirmware:V00_R005_CA035\r\nhardware:\r\nrfe:\r\n\r\nOK\r\n",
    "AT+CGMRfirmware:V00_R005_CA035\r\nhardware:\r\nrfe:\r\n\r\nOK\r\n"
  ]) {
    const port = createFakeNtnSppPort(() => null, null, () => ({ ok: true, error: 0, text: sample }));
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ver = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: completeStatus, installRequested: true });
    assert.equal(ver.ok, true);
    assert.equal(ver.actualVersion, "firmware:V00_R005_CA035");
    await spp.drainAndDisconnect("done");
  }

  // 5. Not COMPLETE, installRequested=false (stage-only / failed upload on same version), or missing task context -> insufficientConditions=true, ok=false
  {
    const port = createFakeNtnSppPort(() => null, null, () => ({ ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" }));
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const notComp = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: { state: NTN_STATE.READY, error: 0, busy: false }, installRequested: true });
    assert.equal(notComp.ok, false);
    assert.equal(notComp.insufficientConditions, true);
    assert.equal(notComp.notCompleted, true);
    assert.equal(notComp.actualVersion, "V00_R005_CA035");

    const stageOnly = await verifyBtNtnAfterInstall({ spp, expectedUid: targetUid, expectedVersion: "V00_R005_CA035", ntnStatus: completeStatus, installRequested: false });
    assert.equal(stageOnly.ok, false);
    assert.equal(stageOnly.insufficientConditions, true);
    assert.equal(stageOnly.installNotRequested, true);

    const noTask = await verifyBtNtnAfterInstall({ spp, expectedUid: "", expectedVersion: "", ntnStatus: null, installRequested: false });
    assert.equal(noTask.ok, false);
    assert.equal(noTask.insufficientConditions, true);
    assert.equal(noTask.localAtOk, true);
    assert.equal(noTask.actualVersion, "V00_R005_CA035");
    await spp.drainAndDisconnect("done");
  }
});

test("BluetoothPageController verifyBluetoothNtnVersion always queries live status and handles lost INSTALL reply (S3)", async () => {
  const { BluetoothPageController } = await import("../src/bt-page.js");
  let liveState = 1; // NTN_STAGE_RECEIVING
  let failHello = false;
  let helloCount = 0;

  const port = createFakeNtnSppPort(
    wire => {
      const req = decodeNupgFrame(wire);
      if (req.type === BT_NUPG_CMD.HELLO) {
        helloCount += 1;
        if (failHello) return null;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: liveState, busy: 0, error: 0 });
      }
      return null;
    },
    null,
    () => ({ ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" })
  );
  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  await spp.connectStandardSpp();

  const ctrl = new BluetoothPageController({
    doc: { getElementById: () => null },
    win: { isSecureContext: true }
  });
  ctrl.spp = spp;
  ctrl.mcuCap = { bt_ntn_ota: true };
  ctrl.pendingNtnOtaVerify = {
    expectedUid: "112233445566778899AABBCC",
    expectedVersion: "V00_R005_CA035",
    installRequested: true
  };
  // Case A: Cached COMPLETE in memory, but device live state is RECEIVING -> MUST query live & fail!
  ctrl.ntnOtaStatus = { state: NTN_STATE.COMPLETE, error: 0, busy: false };
  const rA = await ctrl.verifyBluetoothNtnVersion();
  assert.equal(helloCount, 1);
  assert.equal(rA.ok, false);
  assert.equal(rA.notCompleted, true);
  assert.equal(ctrl.ntnOtaStatus.state, 1);

  // Case B: Live status query fails (timeout/lost) -> MUST report statusUnknown & never trust cached COMPLETE!
  ctrl.ntnOtaStatus = { state: NTN_STATE.COMPLETE, error: 0, busy: false };
  failHello = true;
  const origRefresh = ctrl.refreshNtnOtaStatus.bind(ctrl);
  ctrl.refreshNtnOtaStatus = async () => { throw new Error("timeout"); };
  const rB = await ctrl.verifyBluetoothNtnVersion();
  assert.equal(rB.ok, false);
  assert.equal(rB.statusUnknown, true);
  assert.equal(ctrl.ntnOtaStatus, null);

  // Case C: Same-version stage-only (installRequested=false) even when device live state is historical COMPLETE -> MUST fail!
  ctrl.refreshNtnOtaStatus = origRefresh;
  failHello = false;
  liveState = NTN_STATE.COMPLETE;
  ctrl.pendingNtnOtaVerify.installRequested = false;
  const rC = await ctrl.verifyBluetoothNtnVersion();
  assert.equal(rC.ok, false);
  assert.equal(rC.installNotRequested, true);

  // Case D: INSTALL was sent (reply lost / reconnected), live state is now COMPLETE + same UID + matching CGMR -> PASS!
  ctrl.pendingNtnOtaVerify.installRequested = true;
  const rD = await ctrl.verifyBluetoothNtnVersion();
  assert.equal(rD.ok, true);
  assert.equal(ctrl.pendingNtnOtaVerify, null);
  await spp.drainAndDisconnect("done");
});

test("BluetoothPageController installBluetoothNtnOta preserves installRequested on NTN_OTA_TIMEOUT and clears it on explicit NUPG_ERROR (0x81)", async () => {
  const { BluetoothPageController } = await import("../src/bt-page.js");

  // Subcase 1: Device executes INSTALL, but all 4 replies time out (NTN_OTA_TIMEOUT) -> installRequested stays true -> live COMPLETE verify passes!
  {
    let installAttempts = 0;
    let liveState = NTN_STATE.READY;
    const port = createFakeNtnSppPort(
      wire => {
        const req = decodeNupgFrame(wire);
        if (req.type === BT_NUPG_CMD.HELLO) {
          return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: liveState, busy: 0, error: 0 });
        }
        if (req.type === BT_NUPG_CMD.INSTALL) {
          installAttempts += 1;
          liveState = NTN_STATE.COMPLETE; // Executed on device, but Bluetooth ACK dropped!
          return null;
        }
        return null;
      },
      cmd => {
        if (cmd === "AT+MCUMODE?") return '+MCUMODE:{"effective":0,"saved":0}\r\nOK\r\n';
        if (cmd === "AT+MCUVER?") return '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":"112233445566778899AABBCC"}\r\nOK\r\n';
        return "OK\r\n";
      },
      () => ({ ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" })
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    // Use short timeout on sendNtnOtaFrame so real NTN_OTA_TIMEOUT retries complete quickly
    const origSend = spp.sendNtnOtaFrame.bind(spp);
    spp.sendNtnOtaFrame = (wire, opts = {}) => origSend(wire, { ...opts, timeoutMs: 30 });

    const ctrl = new BluetoothPageController({
      doc: { getElementById: () => null },
      win: { isSecureContext: true },
      confirmDialog: async () => true
    });
    ctrl.spp = spp;
    ctrl.mcuCap = { bt_ntn_ota: true };
    ctrl.ntnOtaPkg = { version: "V00_R005_CA035" };
    ctrl.ntnOtaSession = new BtNtnOtaSession(spp, { requestTimeoutMs: 30, pollIntervalMs: 5, sleepFn: async () => {} });
    await ctrl.ntnOtaSession.helloStatus();
    ctrl.ntnOtaReadyForInstall = true;
    ctrl.ntnOtaReadyAt = Date.now();
    ctrl.pendingNtnOtaVerify = { expectedUid: "112233445566778899AABBCC", expectedVersion: "V00_R005_CA035", installRequested: false };

    let caught = null;
    try {
      await ctrl.installBluetoothNtnOta();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.equal(caught.code, "NTN_OTA_TIMEOUT");
    assert.equal(installAttempts, 4);
    assert.equal(ctrl.pendingNtnOtaVerify?.installRequested, true);

    const ver = await ctrl.verifyBluetoothNtnVersion();
    assert.equal(ver.ok, true);
    assert.equal(ctrl.pendingNtnOtaVerify, null);
    await spp.drainAndDisconnect("done");
  }

  // Subcase 2: Device explicitly rejects INSTALL with NUPG_ERROR (0x81, UPG_REQUEST=1) -> installRequested cleared -> historical COMPLETE cannot pass!
  {
    const port = createFakeNtnSppPort(
      wire => {
        const req = decodeNupgFrame(wire);
        if (req.type === BT_NUPG_CMD.HELLO) {
          return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: NTN_STATE.COMPLETE, busy: 0, error: 0 });
        }
        if (req.type === BT_NUPG_CMD.INSTALL) {
          return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, state: NTN_STATE.COMPLETE, busy: 0, error: 1 });
        }
        return null;
      },
      cmd => {
        if (cmd === "AT+MCUMODE?") return '+MCUMODE:{"effective":0,"saved":0}\r\nOK\r\n';
        if (cmd === "AT+MCUVER?") return '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":"112233445566778899AABBCC"}\r\nOK\r\n';
        return "OK\r\n";
      },
      () => ({ ok: true, error: 0, text: "V00_R005_CA035\r\nOK\r\n" })
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();

    const ctrl = new BluetoothPageController({
      doc: { getElementById: () => null },
      win: { isSecureContext: true },
      confirmDialog: async () => true
    });
    ctrl.spp = spp;
    ctrl.mcuCap = { bt_ntn_ota: true };
    ctrl.ntnOtaPkg = { version: "V00_R005_CA035" };
    ctrl.ntnOtaSession = new BtNtnOtaSession(spp, { pollIntervalMs: 5, sleepFn: async () => {} });
    await ctrl.ntnOtaSession.helloStatus();
    ctrl.ntnOtaReadyForInstall = true;
    ctrl.ntnOtaReadyAt = Date.now();
    ctrl.pendingNtnOtaVerify = { expectedUid: "112233445566778899AABBCC", expectedVersion: "V00_R005_CA035", installRequested: false };

    let caught = null;
    try {
      await ctrl.installBluetoothNtnOta();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.equal(caught.status?.type, 0x81);
    assert.equal(ctrl.pendingNtnOtaVerify?.installRequested, false);

    const ver = await ctrl.verifyBluetoothNtnVersion();
    assert.equal(ver.ok, false);
    assert.equal(ver.installNotRequested, true);
    await spp.drainAndDisconnect("done");
  }
});

test("BtNtnOtaSession recovery install auto-attaches HELLO seq=1 and rejects ABORT during running INSTALL (R4)", async () => {
  const seen = [];
  let activeSession = 0;
  let state = NTN_STATE.INSTALLING;
  let busy = 0;
  let polls = 0;
  const port = createFakeNtnSppPort(wire => {
    const req = decodeNupgFrame(wire);
    seen.push({ type: req.type, session: req.session, seq: req.sequence });
    if (req.type === BT_NUPG_CMD.HELLO && req.sequence === 1) {
      activeSession = req.session;
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 3 });
    }
    if (req.session !== activeSession) {
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, state, busy, error: 2 });
    }
    if (req.type === BT_NUPG_CMD.INSTALL) {
      busy = 1;
      state = NTN_STATE.INSTALLING;
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 3 });
    }
    if (req.type === BT_NUPG_CMD.ABORT && busy) {
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, state, busy, error: 2 });
    }
    if (req.type === BT_NUPG_CMD.HELLO && busy) {
      polls += 1;
      if (polls >= 2) {
        busy = 0;
        state = NTN_STATE.COMPLETE;
      }
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 8 });
    }
    return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy });
  });
  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  await spp.connectStandardSpp();
  const session = new BtNtnOtaSession(spp, { pollIntervalMs: 5, sleepFn: async () => {} });
  const doneSt = await session.install();
  assert.equal(doneSt.state, NTN_STATE.COMPLETE);
  assert.equal(seen[0].type, BT_NUPG_CMD.HELLO);
  assert.equal(seen[0].seq, 1);
  assert.equal(seen[1].type, BT_NUPG_CMD.INSTALL);
  assert.equal(seen[1].seq, 2);
  assert.equal(seen[0].session, seen[1].session);

  // Verify ABORT while device busy returns UPG_BUSY=2 error (never falsely ACKed)
  busy = 1;
  state = NTN_STATE.INSTALLING;
  await assert.rejects(() => session.abort(), /UPG_BUSY=2/);
  await spp.drainAndDisconnect("done");
});

test("BluetoothPageController auto-refreshes expired READY session via REUSE_CACHE (never full re-upload or retry on real busy)", async () => {
  const pkg = await prepareBtNtnPackage(makeNtnFiles("V00_R005_CA034", 2400, 600), { compress: false });
  const { BluetoothPageController } = await import("../src/bt-page.js");
  const noopDoc = { getElementById: () => null, querySelectorAll: () => [] };

  // Case 1: Proactive refresh when operator reads confirm dialog past 45s
  {
    const seen = [];
    let activeSession = 0;
    let verified = false;
    let hashPolls = 0;
    let busy = 0;
    let state = NTN_STATE.READY;
    const port = createFakeNtnSppPort(wire => {
      const req = decodeNupgFrame(wire);
      seen.push(req.type);
      if (req.type === BT_NUPG_CMD.HELLO && req.sequence === 1) {
        activeSession = req.session;
        verified = false;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 2, total: pkg.rawLength, done: pkg.rawLength });
      }
      if (req.type === BT_NUPG_CMD.REUSE) {
        busy = 1; hashPolls = 0;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: NTN_STATE.READY, busy: 1, phase: 2, total: pkg.rawLength });
      }
      if (req.type === BT_NUPG_CMD.HELLO && busy && state === NTN_STATE.READY) {
        hashPolls += 1;
        if (hashPolls >= 2) { busy = 0; verified = true; }
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 2, total: pkg.rawLength, done: pkg.rawLength });
      }
      if (req.type === BT_NUPG_CMD.INSTALL) {
        if (req.session !== activeSession || !verified) {
          return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, state, busy, error: 2 });
        }
        busy = 1; state = NTN_STATE.INSTALLING; hashPolls = 0;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 3 });
      }
      if (req.type === BT_NUPG_CMD.HELLO && busy && state === NTN_STATE.INSTALLING) {
        hashPolls += 1;
        if (hashPolls >= 2) { busy = 0; state = NTN_STATE.COMPLETE; }
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 8, total: pkg.rawLength, done: pkg.rawLength });
      }
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, total: pkg.rawLength, done: pkg.rawLength });
    }, cmd => cmd === "AT+MCUMODE?" ? '+MCUMODE:{"saved":0,"effective":0}\r\nOK\r\n' : null,
       cmd => cmd === "AT+CGMR" ? { ok: true, error: 0, text: "firmware:V00_R005_CA034\r\nOK\r\n" } : null);
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ctrl = new BluetoothPageController({ doc: noopDoc, win: { isSecureContext: true }, confirmDialog: async () => true });
    ctrl.spp = spp;
    ctrl.mcuCap = { bt_ntn_ota: true };
    ctrl.ntnOtaPkg = pkg;
    ctrl.ntnOtaSession = new BtNtnOtaSession(spp, { pollIntervalMs: 5, sleepFn: async () => {} });
    await ctrl.ntnOtaSession.helloStatus();
    ctrl.ntnOtaReadyForInstall = true;
    ctrl.ntnOtaReadyAt = Date.now() - 62000;
    const result = await ctrl.installBluetoothNtnOta();
    assert.equal(result.finalStatus.state, NTN_STATE.COMPLETE);
    assert.equal(result.verify.ok, true);
    assert.equal(seen.includes(BT_NUPG_CMD.BEGIN), false, "must NOT re-upload full image");
    assert.equal(seen.includes(BT_NUPG_CMD.REUSE), true, "must renew via REUSE_CACHE");
    await spp.drainAndDisconnect("done");
  }

  // Case 2: Reactive fallback on UPG_BUSY=2 when MCU expired early (!busy && READY)
  {
    const seen = [];
    let activeSession = 0;
    let verified = false;
    let state = NTN_STATE.READY;
    let busy = 0;
    let installAttempts = 0;
    const port = createFakeNtnSppPort(wire => {
      const req = decodeNupgFrame(wire);
      seen.push(req.type);
      if (req.type === BT_NUPG_CMD.HELLO && req.sequence === 1) {
        activeSession = req.session;
        verified = false;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, phase: 2, total: pkg.rawLength, done: pkg.rawLength });
      }
      if (req.type === BT_NUPG_CMD.REUSE) {
        verified = true;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: NTN_STATE.READY, busy: 0, phase: 2, total: pkg.rawLength, done: pkg.rawLength });
      }
      if (req.type === BT_NUPG_CMD.INSTALL) {
        installAttempts += 1;
        if (installAttempts === 1) {
          return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, state: NTN_STATE.READY, busy: 0, error: 2 });
        }
        state = NTN_STATE.COMPLETE;
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy: 0, phase: 8, total: pkg.rawLength, done: pkg.rawLength });
      }
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state, busy, total: pkg.rawLength, done: pkg.rawLength });
    }, cmd => cmd === "AT+MCUMODE?" ? '+MCUMODE:{"saved":0,"effective":0}\r\nOK\r\n' : null,
       cmd => cmd === "AT+CGMR" ? { ok: true, error: 0, text: "firmware:V00_R005_CA034\r\nOK\r\n" } : null);
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ctrl = new BluetoothPageController({ doc: noopDoc, win: { isSecureContext: true }, confirmDialog: async () => true });
    ctrl.spp = spp;
    ctrl.mcuCap = { bt_ntn_ota: true };
    ctrl.ntnOtaPkg = pkg;
    ctrl.ntnOtaSession = new BtNtnOtaSession(spp, { pollIntervalMs: 5, sleepFn: async () => {} });
    await ctrl.ntnOtaSession.helloStatus();
    ctrl.ntnOtaReadyForInstall = true;
    ctrl.ntnOtaReadyAt = Date.now();
    const result = await ctrl.installBluetoothNtnOta();
    assert.equal(result.finalStatus.state, NTN_STATE.COMPLETE);
    assert.equal(installAttempts, 2);
    assert.equal(seen.includes(BT_NUPG_CMD.REUSE), true);
    await spp.drainAndDisconnect("done");
  }

  // Case 3: Negative - UPG_BUSY=2 while device genuinely busy MUST NOT send REUSE_CACHE or retry INSTALL
  {
    const seen = [];
    const port = createFakeNtnSppPort(wire => {
      const req = decodeNupgFrame(wire);
      seen.push(req.type);
      if (req.type === BT_NUPG_CMD.INSTALL) {
        return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, type: 0x81, state: NTN_STATE.INSTALLING, busy: 1, error: 2 });
      }
      return encodeNupgStatusReply({ session: req.session, sequence: req.sequence, state: NTN_STATE.INSTALLING, busy: 1, phase: 3 });
    }, cmd => cmd === "AT+MCUMODE?" ? '+MCUMODE:{"saved":0,"effective":0}\r\nOK\r\n' : null);
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const ctrl = new BluetoothPageController({ doc: noopDoc, win: { isSecureContext: true }, confirmDialog: async () => true });
    ctrl.spp = spp;
    ctrl.mcuCap = { bt_ntn_ota: true };
    ctrl.ntnOtaPkg = pkg;
    ctrl.ntnOtaSession = new BtNtnOtaSession(spp, { pollIntervalMs: 5, sleepFn: async () => {} });
    await ctrl.ntnOtaSession.helloStatus();
    ctrl.ntnOtaReadyForInstall = true;
    ctrl.ntnOtaReadyAt = Date.now();
    await assert.rejects(() => ctrl.installBluetoothNtnOta(), /UPG_BUSY=2/);
    assert.equal(seen.includes(BT_NUPG_CMD.REUSE), false, "must NOT send REUSE while busy");
    assert.equal(seen.filter(t => t === BT_NUPG_CMD.INSTALL).length, 1, "must NOT retry INSTALL while busy");
    await spp.drainAndDisconnect("done");
  }
});

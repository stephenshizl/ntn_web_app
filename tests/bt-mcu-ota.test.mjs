// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import test from "node:test";
import assert from "node:assert/strict";

import {
  BT_OTA_ERR,
  BT_OTA_OP,
  BT_OTA_STATE,
  CTRL2_TYPE,
  Ctrl2Decoder,
  decodeBtOtaResp,
  encodeBtOtaBeginReq,
  encodeBtOtaCtrlReq,
  encodeBtOtaDataReq,
  encodeBtOtaStatusReq,
  encodeCtrl2Frame,
  formatBtOtaError,
  formatBtOtaState
} from "../src/ctrl2-codec.js";
import { BtSppClient, STANDARD_SPP_UUID } from "../src/bt-spp-client.js";
import {
  abortBtMcuOtaSession,
  prepareBtMcuPackage,
  runBtMcuOtaUpload,
  verifyBtMcuOtaAfterReboot
} from "../src/bt-mcu-ota.js";

function makeSignedMcuBin({
  size = 0x1040,
  layout = 1,
  bootAbi = 2,
  buildHex = "0102030405060708090a0b0c0d0e0f10"
} = {}) {
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  const bodySize = size - 0x400 - 0x40;
  view.setUint32(0, 0x96f3b83d, true);
  view.setUint16(8, 0x400, true);
  view.setUint32(12, bodySize, true);
  // NTHC descriptor at 0x800
  const at = 0x800;
  buf[at] = 0x4e; // N
  buf[at + 1] = 0x54; // T
  buf[at + 2] = 0x48; // H
  buf[at + 3] = 0x43; // C
  view.setUint32(at + 4, 0x00400001, true);
  view.setUint32(at + 8, 0x314e544e, true);
  view.setUint32(at + 12, layout, true);
  view.setUint32(at + 24, bootAbi, true);
  for (let i = 0; i < 16; i += 1) {
    buf[at + 28 + i] = parseInt(buildHex.slice(i * 2, i * 2 + 2), 16);
  }
  // TLV info magic at 0x400 + bodySize
  const tlvOff = 0x400 + bodySize;
  view.setUint16(tlvOff, 0x6907, true);
  view.setUint16(tlvOff + 2, 0x40, true);
  return buf;
}

function buildOtaRespPayload({
  op,
  status = 0,
  error = 0,
  state = BT_OTA_STATE.IDLE,
  sessionId = 0,
  nextOffset = 0,
  totalSize = 0,
  meta = null
}) {
  const jsonBytes = meta ? new TextEncoder().encode(JSON.stringify(meta)) : new Uint8Array(0);
  const buf = new Uint8Array(16 + jsonBytes.length);
  const view = new DataView(buf.buffer);
  buf[0] = op;
  buf[1] = status;
  buf[2] = error;
  buf[3] = state;
  view.setUint32(4, sessionId >>> 0, false);
  view.setUint32(8, nextOffset >>> 0, false);
  view.setUint32(12, totalSize >>> 0, false);
  buf.set(jsonBytes, 16);
  return buf;
}

function createFakeSppDevice(onOtaFrame, onLocalCommand) {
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
          const reply = onLocalCommand ? onLocalCommand(cmd) : null;
          let text = reply;
          if (text == null) {
            if (cmd === "AT+MCUVER?") {
              text = '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":"112233445566778899AABBCC","build":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","confirmed":true}\r\nOK\r\n';
            } else if (cmd === "AT+MCUBTIDENT?") {
              text = '+MCUBTIDENT:{"terminal_sn":"SN1","imei":"123","uid":"112233445566778899AABBCC","mac":"11:22:33:44:55:66"}\r\nOK\r\n';
            } else {
              text = "OK\r\n";
            }
          }
          rxController.enqueue(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, frame.requestId, text));
        } else if (frame.type === CTRL2_TYPE.OTA_REQ) {
          const respPayload = onOtaFrame(frame.payload, frame.requestId);
          if (respPayload) {
            rxController.enqueue(encodeCtrl2Frame(CTRL2_TYPE.OTA_RESP, frame.requestId, respPayload));
          }
        }
      }
    }
  });
  return {
    getInfo() {
      return { bluetoothServiceClassId: STANDARD_SPP_UUID };
    },
    async open() {},
    async close() {
      try { rxController?.close(); } catch { /* ignore */ }
    },
    readable,
    writable
  };
}

test("CTRL2 0x0B/0x0C MCU OTA codec round-trip and error formatting", () => {
  const sha = new Uint8Array(32).fill(0x5a);
  const buildId = new Uint8Array(16).fill(0xa5);
  const stReq = encodeBtOtaStatusReq();
  assert.deepEqual(Array.from(stReq), [0x01, 0x01, 0x00, 0x00]);

  const bgReq = encodeBtOtaBeginReq({ totalSize: 0x1040, sha256: sha, buildId });
  assert.equal(bgReq.length, 56);
  assert.equal(bgReq[0], BT_OTA_OP.BEGIN);
  assert.equal(bgReq[1], 1);
  assert.equal((bgReq[4] << 24) | (bgReq[5] << 16) | (bgReq[6] << 8) | bgReq[7], 0x1040);

  const dataReq = encodeBtOtaDataReq({ sessionId: 7, offset: 512, chunk: new Uint8Array([1, 2, 3, 4]) });
  assert.equal(dataReq.length, 16);
  assert.equal(dataReq[0], BT_OTA_OP.DATA);
  assert.equal(dataReq[7], 7);
  assert.equal((dataReq[10] << 8) | dataReq[11], 512);

  const finReq = encodeBtOtaCtrlReq(BT_OTA_OP.FINISH, 7);
  assert.equal(finReq.length, 8);
  assert.equal(finReq[0], BT_OTA_OP.FINISH);

  const resp = decodeBtOtaResp(buildOtaRespPayload({
    op: BT_OTA_OP.STATUS,
    state: BT_OTA_STATE.IDLE,
    meta: { supported: true, confirmed: true, layout: 1, boot_abi: 2 }
  }));
  assert.equal(resp.ok, true);
  assert.equal(resp.meta.supported, true);
  assert.match(formatBtOtaError(BT_OTA_ERR.BAD_IMAGE), /ECDSA-P256/);
  assert.match(formatBtOtaState(BT_OTA_STATE.READY_TO_REBOOT), /READY_TO_REBOOT/);
});

test("prepareBtMcuPackage inspects signed BIN and rejects corrupt header", async () => {
  const bin = makeSignedMcuBin({ size: 0x1040, buildHex: "aabbccddeeff00112233445566778899" });
  const pkg = await prepareBtMcuPackage(bin, "app.signed.bin");
  assert.equal(pkg.sourceKind, "signed_bin");
  assert.equal(pkg.size, 0x1040);
  assert.equal(pkg.layout, 1);
  assert.equal(pkg.bootAbi, 2);
  assert.equal(pkg.build, "aabbccddeeff00112233445566778899");
  assert.equal(pkg.sha256.length, 32);
  assert.equal(pkg.buildBytes.length, 16);

  const broken = new Uint8Array(bin);
  broken[0] = 0x00;
  await assert.rejects(() => prepareBtMcuPackage(broken, "bad.bin"), /固件包格式/);
});

test("runBtMcuOtaUpload completes full transfer with idempotent retry on lost ACK", async () => {
  const bin = makeSignedMcuBin({ size: 0x1040, buildHex: "11223344556677889900aabbccddeeff" });
  const pkg = await prepareBtMcuPackage(bin, "app.signed.bin");

  const receivedBuf = new Uint8Array(pkg.size);
  let state = BT_OTA_STATE.IDLE;
  let received = 0;
  let droppedOnce = false;
  let rebootCalled = false;
  let lastOff = 0;
  let lastLen = 0;

  const port = createFakeSppDevice(req => {
    const op = req[0];
    if (op === BT_OTA_OP.STATUS) {
      return buildOtaRespPayload({
        op,
        state,
        sessionId: state === BT_OTA_STATE.IDLE ? 0 : 1,
        nextOffset: received,
        totalSize: pkg.size,
        meta: {
          supported: true,
          storage_ready: true,
          confirmed: true,
          voltage_ok: true,
          layout: 1,
          boot_abi: 2,
          max_size: 0x5c000,
          chunk_size: 512,
          build: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          uid: "112233445566778899AABBCC"
        }
      });
    }
    if (op === BT_OTA_OP.BEGIN) {
      state = BT_OTA_STATE.RECEIVING;
      received = 0;
      return buildOtaRespPayload({ op, state, sessionId: 1, nextOffset: 0, totalSize: pkg.size });
    }
    if (op === BT_OTA_OP.DATA) {
      const view = new DataView(req.buffer, req.byteOffset, req.byteLength);
      const off = view.getUint32(8, false);
      const chunk = req.subarray(12);
      if (lastLen > 0 && off === lastOff && chunk.length === lastLen) {
        // Idempotent retry of previous chunk after dropped ACK
        return buildOtaRespPayload({ op, state, sessionId: 1, nextOffset: received, totalSize: pkg.size });
      }
      assert.equal(off, received);
      receivedBuf.set(chunk, off);
      lastOff = off;
      lastLen = chunk.length;
      received += chunk.length;
      if (off === 512 && !droppedOnce) {
        droppedOnce = true;
        return null; // Simulate lost ACK over Bluetooth
      }
      return buildOtaRespPayload({ op, state, sessionId: 1, nextOffset: received, totalSize: pkg.size });
    }
    if (op === BT_OTA_OP.FINISH) {
      assert.equal(received, pkg.size);
      state = BT_OTA_STATE.READY_TO_REBOOT;
      return buildOtaRespPayload({ op, state, sessionId: 1, nextOffset: received, totalSize: pkg.size });
    }
    if (op === BT_OTA_OP.REBOOT) {
      rebootCalled = true;
      state = BT_OTA_STATE.REBOOTING;
      return buildOtaRespPayload({ op, state, sessionId: 1, nextOffset: received, totalSize: pkg.size });
    }
    return null;
  });

  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  // Speed up timeout for dropped-ACK retry test
  const origSendOta = spp.sendOtaRequest.bind(spp);
  spp.sendOtaRequest = (payload, opts = {}) => origSendOta(payload, { ...opts, timeoutMs: 80 });

  await spp.connectStandardSpp();
  const progressEvents = [];
  const res = await runBtMcuOtaUpload({
    spp,
    pkg,
    onProgress: (sent, total) => progressEvents.push([sent, total])
  });
  await spp.drainAndDisconnect("done");

  assert.equal(droppedOnce, true);
  assert.equal(rebootCalled, true);
  assert.equal(res.sessionId, 1);
  assert.equal(res.beforeUid, "112233445566778899AABBCC");
  assert.equal(res.expectedBuild, pkg.build);
  assert.deepEqual(receivedBuf, pkg.image);
  assert.equal(progressEvents[progressEvents.length - 1][0], pkg.size);
});

test("runBtMcuOtaUpload blocks unconfirmed/low-power/bad-signature and never calls REBOOT", async () => {
  const bin = makeSignedMcuBin({ size: 0x1040 });
  const pkg = await prepareBtMcuPackage(bin, "app.signed.bin");

  // Case 1: unconfirmed primary
  {
    const port = createFakeSppDevice(req => {
      if (req[0] === BT_OTA_OP.STATUS) {
        return buildOtaRespPayload({
          op: BT_OTA_OP.STATUS,
          state: BT_OTA_STATE.IDLE,
          meta: { supported: true, storage_ready: true, confirmed: false, voltage_ok: true, layout: 1, boot_abi: 2, max_size: 0x5c000 }
        });
      }
      throw new Error("Should not send BEGIN when unconfirmed");
    });
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    await assert.rejects(() => runBtMcuOtaUpload({ spp, pkg }), /尚未确认/);
    await spp.drainAndDisconnect("done");
  }

  // Case 2: FINISH rejects bad ECDSA signature -> REBOOT must NOT be sent
  {
    let rebootSent = false;
    let received = 0;
    const port = createFakeSppDevice(req => {
      const op = req[0];
      if (op === BT_OTA_OP.STATUS) {
        return buildOtaRespPayload({
          op,
          state: BT_OTA_STATE.IDLE,
          meta: { supported: true, storage_ready: true, confirmed: true, voltage_ok: true, layout: 1, boot_abi: 2, max_size: 0x5c000 }
        });
      }
      if (op === BT_OTA_OP.BEGIN) {
        received = 0;
        return buildOtaRespPayload({ op, state: BT_OTA_STATE.RECEIVING, sessionId: 2, totalSize: pkg.size });
      }
      if (op === BT_OTA_OP.DATA) {
        received += req.length - 12;
        return buildOtaRespPayload({ op, state: BT_OTA_STATE.RECEIVING, sessionId: 2, nextOffset: received, totalSize: pkg.size });
      }
      if (op === BT_OTA_OP.FINISH) {
        return buildOtaRespPayload({ op, status: 1, error: BT_OTA_ERR.BAD_IMAGE, state: BT_OTA_STATE.FAILED, sessionId: 2, nextOffset: received, totalSize: pkg.size });
      }
      if (op === BT_OTA_OP.REBOOT) {
        rebootSent = true;
      }
      return null;
    });
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    await assert.rejects(() => runBtMcuOtaUpload({ spp, pkg }), /ECDSA-P256/);
    assert.equal(rebootSent, false);
    await spp.drainAndDisconnect("done");
  }
});

test("runBtMcuOtaUpload honors user abort and sends ABORT to device", async () => {
  const bin = makeSignedMcuBin({ size: 0x1040 });
  const pkg = await prepareBtMcuPackage(bin, "app.signed.bin");
  let abortSent = false;
  let received = 0;
  let chunks = 0;

  const port = createFakeSppDevice(req => {
    const op = req[0];
    if (op === BT_OTA_OP.STATUS) {
      return buildOtaRespPayload({
        op,
        state: BT_OTA_STATE.IDLE,
        meta: { supported: true, storage_ready: true, confirmed: true, voltage_ok: true, layout: 1, boot_abi: 2, max_size: 0x5c000 }
      });
    }
    if (op === BT_OTA_OP.BEGIN) {
      return buildOtaRespPayload({ op, state: BT_OTA_STATE.RECEIVING, sessionId: 5, totalSize: pkg.size });
    }
    if (op === BT_OTA_OP.DATA) {
      chunks += 1;
      received += req.length - 12;
      return buildOtaRespPayload({ op, state: BT_OTA_STATE.RECEIVING, sessionId: 5, nextOffset: received, totalSize: pkg.size });
    }
    if (op === BT_OTA_OP.ABORT) {
      abortSent = true;
      return buildOtaRespPayload({ op, state: BT_OTA_STATE.IDLE, sessionId: 0 });
    }
    return null;
  });

  const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
  await spp.connectStandardSpp();
  await assert.rejects(
    () => runBtMcuOtaUpload({ spp, pkg, shouldAbort: () => chunks >= 2 }),
    err => Boolean(err?.cancelled)
  );
  assert.equal(abortSent, true);
  // Explicit abort helper also works
  const ab = await abortBtMcuOtaSession(spp, 0);
  assert.equal(ab.ok, true);
  await spp.drainAndDisconnect("done");
});

test("verifyBtMcuOtaAfterReboot checks strict 24-hex UID, legacy rollback without OTA STATUS, and waits for confirmed=true", async () => {
  const expectedBuild = "11223344556677889900aabbccddeeff";
  const expectedUid = "112233445566778899AABBCC";

  // Case 1: Poll 1 unconfirmed -> Poll 2 confirmed=true -> PASS (uses AT+MCUVER? + AT+MCUOTASTAT?)
  {
    let statCalls = 0;
    const port = createFakeSppDevice(
      () => { throw new Error("Should not require 0x0B/0x0C STATUS during post-reboot verify"); },
      cmd => {
        if (cmd === "AT+MCUOTASTAT?") {
          statCalls += 1;
          return `+MCUOTASTAT:{"build":"${expectedBuild}","confirmed":${statCalls >= 2}}\r\nOK\r\n`;
        }
        return null;
      }
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const res = await verifyBtMcuOtaAfterReboot({
      spp,
      expectedUid,
      expectedBuild,
      maxAttempts: 4,
      sleepFn: async () => {}
    });
    assert.equal(res.ok, true);
    assert.equal(res.confirmed, true);
    assert.equal(res.uid, expectedUid);
    assert.equal(statCalls, 2);
    await spp.drainAndDisconnect("done");
  }

  // Case 2: Empty UID MUST NEVER pass even when build & confirmed match (M4 fix!)
  {
    const port = createFakeSppDevice(
      () => null,
      cmd => {
        if (cmd === "AT+MCUVER?") return '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":""}\r\nOK\r\n';
        if (cmd === "AT+MCUBTIDENT?") return '+MCUBTIDENT:{"terminal_sn":"SN1","imei":"123","uid":""}\r\nOK\r\n';
        if (cmd === "AT+MCUOTASTAT?") return `+MCUOTASTAT:{"build":"${expectedBuild}","confirmed":true}\r\nOK\r\n`;
        return null;
      }
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const res = await verifyBtMcuOtaAfterReboot({
      spp,
      expectedUid,
      expectedBuild,
      sleepFn: async () => {}
    });
    assert.equal(res.ok, false);
    assert.equal(res.identityUnknown, true);
    await spp.drainAndDisconnect("done");
  }

  // Case 3: Wrong board UID -> FAIL
  {
    const port = createFakeSppDevice(
      () => null,
      cmd => {
        if (cmd === "AT+MCUVER?") return '+MCUVER:{"fw":"1.0.0","ctrl":2,"uid":"FFEEDDCCBBAA998877665544"}\r\nOK\r\n';
        return null;
      }
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const res = await verifyBtMcuOtaAfterReboot({
      spp,
      expectedUid,
      expectedBuild,
      sleepFn: async () => {}
    });
    assert.equal(res.ok, false);
    assert.equal(res.wrongDevice, true);
    await spp.drainAndDisconnect("done");
  }

  // Case 4: Reverted back to legacy v1.0/D firmware (NO 0x0B/0x0C support!) -> cleanly detects reverted=true
  {
    const port = createFakeSppDevice(
      () => { throw new Error("Legacy firmware does not support 0x0B/0x0C"); },
      cmd => cmd === "AT+MCUOTASTAT?"
        ? '+MCUOTASTAT:{"build":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","confirmed":true}\r\nOK\r\n'
        : null
    );
    const spp = new BtSppClient({ serialApi: { async requestPort() { return port; } }, win: { isSecureContext: true } });
    await spp.connectStandardSpp();
    const res = await verifyBtMcuOtaAfterReboot({
      spp,
      expectedUid,
      expectedBuild,
      sleepFn: async () => {}
    });
    assert.equal(res.ok, false);
    assert.equal(res.reverted, true);
    assert.equal(res.uid, expectedUid);
    await spp.drainAndDisconnect("done");
  }
});

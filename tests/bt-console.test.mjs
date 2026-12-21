// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as protocol from "../src/protocol.js";
import * as mcuOta from "../src/mcu-ota.js";
import { extractReleaseApp } from "../src/release-hex.js";
import { SerialClient } from "../src/serial-client.js";
import {
  CTRL2_RAW_MAX_PAYLOAD,
  CTRL2_TYPE,
  Ctrl2Decoder,
  bytesToHex,
  ctrl2Crc16,
  decodeCtrl2RawAck,
  encodeCtrl2Frame,
  encodeRawDataInput,
  formatRawDataAckError,
  modemRegistrationLabel,
  modemSimLabel,
  normalizeAtCommand,
  parseEndpointPort,
  parseGnssReading,
  parseMcuDataSrc,
  parseModemRegistration,
  parseModemSim,
  parseTimeReading,
  validEndpointHost
} from "../src/ctrl2-codec.js";
import {
  BtSppClient,
  SPP_RAW_TIMEOUT_MS,
  STANDARD_SPP_UUID,
  classifySerialPortInfo
} from "../src/bt-spp-client.js";
import {
  BLE_RCSP_SERVICE,
  BleSerialWriteQueue,
  BtBleOtaController,
  HostWinRtBleDevice,
  buildBleRequestFilters,
  buildBleRequestFiltersForCandidate,
  deriveAc6323aLoaderBleMac,
  evaluateBleCandidateSelection,
  evaluateTargetCorrelation,
  normalizeTargetVersion,
  resolveFirmwareReleaseMetadata,
  reverseMacBytes,
  validateUfwFirmware,
  wiredMatchesBleCandidate
} from "../src/bt-ble-ota.js";
import {
  BluetoothPageController,
  buildBluetoothConsoleMarkup,
  initBluetoothPage,
  verifyMcuLocalWriteReply
} from "../src/bt-page.js";
import { packRelease, verifyCustomerNoLeak } from "../scripts/pack-release.mjs";

const enc = new TextEncoder();

function hexOf(bytes) {
  return Array.from(bytes, b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

function makeMockDom() {
  const nodes = new Map();
  const makeEl = id => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        hidden: id === "bluetoothConsoleView",
        innerHTML: "",
        value: id === "btBaudSelect" ? "115200" : "",
        checked: false,
        files: [],
        textContent: "",
        className: "",
        disabled: false,
        dataset: {},
        handlers: {},
        options: ["9600", "19200", "38400", "57600", "115200"].map(value => ({ value })),
        classList: {
          set: new Set(),
          toggle(c, f) {
            if (f === undefined) {
              if (this.set.has(c)) this.set.delete(c);
              else this.set.add(c);
            } else if (f) {
              this.set.add(c);
            } else {
              this.set.delete(c);
            }
          },
          add(c) { this.set.add(c); },
          remove(c) { this.set.delete(c); },
          contains(c) { return this.set.has(c); }
        },
        replaceChildren(...children) { this.children = children; },
        showModal() { this.open = true; },
        close() { this.open = false; },
        setAttribute() {},
        addEventListener(type, fn) { this.handlers[type] = fn; }
      });
    }
    return nodes.get(id);
  };
  return {
    nodes,
    makeEl,
    doc: {
      hidden: false,
      getElementById: makeEl,
      querySelectorAll: () => [],
      head: { appendChild() {} },
      createElement: () => ({
        textContent: "",
        dataset: {},
        classList: { toggle() {}, add() {}, remove() {} },
        click() {}
      })
    }
  };
}

function makeFakeSerialPort({
  info = { bluetoothServiceClassId: STANDARD_SPP_UUID },
  openDelayMs = 0,
  onWrite
} = {}) {
  let controllerRef = null;
  let opened = false;
  let openCalls = 0;
  let closed = false;
  const writtenChunks = [];

  const readable = new ReadableStream({
    start(controller) {
      controllerRef = controller;
    }
  });

  const writable = new WritableStream({
    write(chunk) {
      const copy = new Uint8Array(chunk);
      writtenChunks.push(copy);
      onWrite?.(copy, bytes => controllerRef?.enqueue(bytes));
    }
  });

  return {
    get opened() { return opened; },
    get openCalls() { return openCalls; },
    get closed() { return closed; },
    writtenChunks,
    pushRx(bytes) {
      controllerRef?.enqueue(bytes);
    },
    getInfo() {
      return info;
    },
    async open() {
      openCalls += 1;
      if (openDelayMs > 0) {
        await new Promise(r => setTimeout(r, openDelayMs));
      }
      opened = true;
      closed = false;
    },
    async close() {
      closed = true;
      opened = false;
      try { controllerRef?.close(); } catch { /* ignore */ }
    },
    readable,
    writable
  };
}

test("CTRL2 v2 golden vectors, fragmentation, coalescing, CRC resync and oversize recovery", () => {
  assert.equal(ctrl2Crc16(enc.encode("123456789")), 0x29b1);

  const f1 = encodeCtrl2Frame(CTRL2_TYPE.LOCAL_REQUEST, 1, enc.encode("AT+MCUVER?\r\n"));
  assert.equal(hexOf(f1), "AA 55 02 01 00 01 00 0C 41 54 2B 4D 43 55 56 45 52 3F 0D 0A 9C F6");

  const f2 = encodeCtrl2Frame(CTRL2_TYPE.NTN_REQUEST, 2, enc.encode("AT\r\n"));
  assert.equal(hexOf(f2), "AA 55 02 03 00 02 00 04 41 54 0D 0A B6 22");

  const badVer = Uint8Array.of(0xaa, 0x55, 0x01, 0x02, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00);
  const badLen = Uint8Array.of(0xaa, 0x55, 0x02, 0x02, 0x00, 0x01, 0x09, 0x00, 0x00, 0x00);
  const badCrc = f2.slice();
  badCrc[badCrc.length - 1] ^= 0xff;

  const stream = new Uint8Array(3 + badVer.length + badLen.length + badCrc.length + f1.length + f2.length);
  let pos = 0;
  stream.set(Uint8Array.of(0x00, 0x7e, 0xaa), pos); pos += 3;
  stream.set(badVer, pos); pos += badVer.length;
  stream.set(badLen, pos); pos += badLen.length;
  stream.set(badCrc, pos); pos += badCrc.length;
  stream.set(f1, pos); pos += f1.length;
  stream.set(f2, pos);

  const dec = new Ctrl2Decoder();
  const out = [];
  for (let i = 0; i < stream.length; i += 1) {
    out.push(...dec.feed(stream.subarray(i, i + 1)));
  }
  assert.equal(out.length, 2);
  assert.equal(out[0].type, CTRL2_TYPE.LOCAL_REQUEST);
  assert.equal(out[0].requestId, 1);
  assert.equal(out[0].text, "AT+MCUVER?\r\n");
  assert.equal(out[1].type, CTRL2_TYPE.NTN_REQUEST);
  assert.equal(out[1].requestId, 2);
  assert.equal(out[1].text, "AT\r\n");
  assert.ok(dec.crcErrors >= 1);
  assert.ok(dec.protocolErrors >= 2);
});

test("AT command normalization, EndpointConfig, GnssReading zero-boundary/age and ModemStatus parity", () => {
  assert.equal(normalizeAtCommand("  at+mcubtname=NTN-SiteA_01  ", { isLocal: true }), "AT+MCUBTNAME=NTN-SiteA_01");
  assert.throws(() => normalizeAtCommand(`AT+MCUAPN=${"a".repeat(380)}`, { isLocal: true }), /长度超限/);
  assert.throws(() => normalizeAtCommand("AT+MCUVER?\r\nAT", { isLocal: true }), /ASCII/);

  assert.equal(validEndpointHost("192.168.1.10"), true);
  assert.equal(validEndpointHost("ntn.youyoutech.com"), true);
  assert.equal(validEndpointHost("999.1.1.1"), false);
  assert.equal(validEndpointHost("http://example.com"), false);
  assert.equal(parseEndpointPort("8000", false), 8000);
  assert.equal(parseEndpointPort("0", true), 0);
  assert.throws(() => parseEndpointPort("0", false));

  const fixZero = parseGnssReading({
    configured: true,
    valid: true,
    lat_e7: 0,
    lon_e7: 0,
    alt_mm: 12345,
    alt_valid: true,
    speed_cm_s: 250,
    sats: 9,
    fix_quality: 1,
    constellations: "GPS+BDS",
    age_ms: 1200
  }, 10000);
  assert.equal(fixZero.hasCoordinates(), true);
  assert.equal(fixZero.isFresh(13500), true);
  assert.equal(fixZero.isFresh(14001), false);
  assert.equal(fixZero.latitudeText(), "0.0000000");

  const unfixedZero = parseGnssReading({
    configured: true,
    valid: false,
    lat_e7: 0,
    lon_e7: 0,
    age_ms: 500
  }, 10000);
  assert.equal(unfixedZero.reportedValid, false);
  assert.equal(unfixedZero.isFresh(10100), false);

  const utc = parseTimeReading("1,2026-12-15T12:00:00Z,GNSS,800", 20000);
  assert.equal(utc.isFresh(24000), true);
  assert.equal(utc.isFresh(24500), false);
  assert.throws(() => parseTimeReading("1,2026-12-15T12:00:00+08:00,GNSS,100", 20000));

  assert.equal(modemRegistrationLabel(parseModemRegistration("\r\n+CEREG: 0,5\r\nOK\r\n")), "已注册（漫游）");
  assert.equal(modemRegistrationLabel(parseModemRegistration("+CEREG: 2")), "正在搜网");
  assert.equal(modemSimLabel(parseModemSim("\r\n+CPIN: READY\r\nOK\r\n")), "已插卡，SIM就绪");
});

test("BtSppClient blocks wired USB ports with zero writes, handles timeout/cancel, LOCAL_PENDING and late/async frames", async () => {
  const usbPort = makeFakeSerialPort({ info: { usbVendorId: 0x1a86, usbProductId: 0x7523 } });
  const sppUsb = new BtSppClient({
    serialApi: { requestPort: async () => usbPort }
  });
  await assert.rejects(
    sppUsb.connectCompatOutgoingCom({ confirmUntypedPort: async () => true }),
    /有线 USB 串口/
  );
  assert.equal(usbPort.opened, false);
  assert.equal(usbPort.writtenChunks.length, 0);
  assert.equal(classifySerialPortInfo({ usbVendorId: 0x10c4 }).kind, "wired_usb");

  const silentPort = makeFakeSerialPort({ info: { bluetoothServiceClassId: STANDARD_SPP_UUID } });
  let requestedOptions = null;
  const sppTimeout = new BtSppClient({
    probeTimeoutMs: 80,
    serialApi: {
      requestPort: async opts => {
        requestedOptions = opts;
        return silentPort;
      }
    }
  });
  await assert.rejects(sppTimeout.connectStandardSpp(), /未收到有效 CTRL2 终态应答/);
  assert.deepEqual(requestedOptions, { filters: [{ bluetoothServiceClassId: STANDARD_SPP_UUID }] });
  assert.equal(sppTimeout.isConnected(), false);
  assert.equal(silentPort.closed, true);

  const livePort = makeFakeSerialPort({
    onWrite(chunk, reply) {
      const dec = new Ctrl2Decoder();
      for (const req of dec.feed(chunk)) {
        if (req.type === CTRL2_TYPE.LOCAL_REQUEST && req.text === "AT+MCUVER?\r\n") {
          reply(encodeCtrl2Frame(
            CTRL2_TYPE.LOCAL_FINAL,
            req.requestId,
            "\r\n+MCUVER:{\"fw\":\"V3.0.0\",\"hw\":\"HC32F460-V2.0\",\"ctrl\":2,\"build\":\"c34d9082\"}\r\nOK\r\n"
          ));
        } else if (req.type === CTRL2_TYPE.LOCAL_REQUEST && req.text === "AT+MCUBTIDENT?\r\n") {
          reply(encodeCtrl2Frame(
            CTRL2_TYPE.LOCAL_FINAL,
            req.requestId,
            "\r\n+MCUBTIDENT:{\"terminal_sn\":\"SN01\",\"modem_sn\":\"MSN01\",\"imei\":\"300234060000001\",\"mac\":\"A0:AE:AE:27:66:F0\"}\r\nOK\r\n"
          ));
        } else if (req.type === CTRL2_TYPE.LOCAL_REQUEST && req.text === "AT+MCURS232=115200\r\n") {
          reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, 9999, "\r\n+MCUVER:{}\r\nOK\r\n"));
          reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_PENDING, req.requestId, "\r\n+MCUPENDING:{\"baud\":115200}\r\n"));
          setTimeout(() => {
            reply(encodeCtrl2Frame(
              CTRL2_TYPE.LOCAL_FINAL,
              req.requestId,
              "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"baud\":115200,\"persisted\":true}\r\nOK\r\n"
            ));
          }, 15);
        } else if (req.type === CTRL2_TYPE.NTN_REQUEST && req.text === "AT+CEREG?\r\n") {
          reply(encodeCtrl2Frame(CTRL2_TYPE.NTN_FRAGMENT, req.requestId, "\r\n+CEREG: 0,"));
          reply(encodeCtrl2Frame(CTRL2_TYPE.NTN_ASYNC, 0, "\r\n+CSCON: 1\r\n"));
          reply(encodeCtrl2Frame(CTRL2_TYPE.EVENT, 0, "{\"event\":\"NTN_DOWNLINK\",\"socket_id\":1,\"hex\":\"AABB\"}"));
          reply(encodeCtrl2Frame(CTRL2_TYPE.NTN_FRAGMENT, req.requestId, "1\r\n\r\nOK\r\n"));
          reply(encodeCtrl2Frame(CTRL2_TYPE.NTN_FINAL, req.requestId, "{\"ok\":true,\"error\":0}"));
        }
      }
    }
  });

  const spp = new BtSppClient({
    serialApi: { requestPort: async () => livePort }
  });
  let pendingSeen = 0;
  let lateSeen = 0;
  let asyncSeen = 0;
  let eventSeen = 0;
  spp.addEventListener("localPending", () => { pendingSeen += 1; });
  spp.addEventListener("lateFrame", () => { lateSeen += 1; });
  spp.addEventListener("ntnAsync", () => { asyncSeen += 1; });
  spp.addEventListener("deviceEvent", () => { eventSeen += 1; });

  const hs = await spp.connectStandardSpp();
  assert.equal(spp.isConnected(), true);
  assert.equal(hs.version.fw, "V3.0.0");
  assert.equal(hs.identity.mac, "A0:AE:AE:27:66:F0");

  const baudReply = await spp.sendLocal("AT+MCURS232=115200");
  assert.equal(pendingSeen, 1);
  assert.equal(lateSeen, 1);
  assert.match(baudReply, /"baud":115200/);

  const ntnRes = await spp.sendNtn("at+cereg?");
  assert.equal(ntnRes.ok, true);
  assert.equal(parseModemRegistration(ntnRes.fragments), 1);
  assert.equal(asyncSeen, 1);
  assert.equal(eventSeen, 1);

  await spp.drainAndDisconnect("test_done");
  assert.equal(spp.isConnected(), false);
});

test("Jieli v2.2.0 ESM SDK offline audit, UFW validation, serial GATT write queue and RCSP Auth failure gate", async () => {
  const sdkMeta = BtBleOtaController.sdkMetadata();
  assert.equal(sdkMeta.version, "2.2.0");
  assert.equal(sdkMeta.license, "Apache-2.0");

  for (const rel of ["jl_rcsp_2.2.0_ota.esm.js", "jl_ota_2.2.0_ota.esm.js"]) {
    const content = await readFile(new URL(`../src/vendor/jl-ota/${rel}`, import.meta.url), "utf8");
    assert.equal(/\bwx\./.test(content), false, `${rel} must have 0 wx.* globals`);
    assert.equal(/\buni\./.test(content), false, `${rel} must have 0 uni.* globals`);
    assert.equal(/\brequire\(/.test(content), false, `${rel} must have 0 CommonJS require calls`);
  }

  const filters = buildBleRequestFilters();
  assert.deepEqual(filters.optionalServices, [BLE_RCSP_SERVICE]);
  assert.ok(filters.filters.some(f => Array.isArray(f.services) && f.services.includes(0xaf30)));

  await assert.rejects(validateUfwFirmware("app.signed.bin", new Uint8Array(128)), /\.ufw/);
  await assert.rejects(validateUfwFirmware("tiny.ufw", new Uint8Array(16)), /文件大小/);
  const validUfw = await validateUfwFirmware("ntn-bt-1.3.0.2.ufw", new Uint8Array(256).fill(0x5a));
  assert.equal(validUfw.size, 256);
  assert.equal(validUfw.sha256.length, 64);
  assert.equal(validUfw.metadataBound, false);

  const q = new BleSerialWriteQueue();
  q.setChunkLimit(60);
  let activeWrites = 0;
  let maxConcurrent = 0;
  let rejectedLargeOnce = false;
  const sentSlices = [];
  await Promise.all([
    q.enqueue(new Uint8Array(50).fill(1), async slice => {
      activeWrites += 1;
      maxConcurrent = Math.max(maxConcurrent, activeWrites);
      await new Promise(r => setTimeout(r, 5));
      if (!rejectedLargeOnce && slice.byteLength > 20) {
        rejectedLargeOnce = true;
        activeWrites -= 1;
        throw new Error("ATT MTU exceeded");
      }
      sentSlices.push(slice.byteLength);
      activeWrites -= 1;
    }),
    q.enqueue(new Uint8Array(25).fill(2), async slice => {
      activeWrites += 1;
      maxConcurrent = Math.max(maxConcurrent, activeWrites);
      sentSlices.push(slice.byteLength);
      activeWrites -= 1;
    })
  ]);
  assert.equal(maxConcurrent, 1, "GATT writes must be strictly serialized");
  assert.deepEqual(sentSlices, [20, 20, 10, 25]);
  assert.equal(q.packetsSent, 4);
  assert.equal(q.bytesSent, 75);

  let gattDisconnected = false;
  let notifyListener = null;
  const fakeNotifyChar = {
    properties: { notify: true },
    addEventListener(type, fn) { if (type === "characteristicvaluechanged") notifyListener = fn; },
    removeEventListener() {},
    async startNotifications() {}
  };
  const fakeWriteChar = {
    properties: { writeWithoutResponse: true },
    async writeValueWithoutResponse(slice) {
      if (slice.byteLength === 17 && slice[0] === 0x00) {
        setTimeout(() => {
          const bad = new Uint8Array([0x02, 0x00, 0x00, 0x00]);
          notifyListener?.({ target: { value: new DataView(bad.buffer) } });
        }, 10);
      }
    }
  };
  const fakeBleDevice = {
    id: "ble-dev-1",
    name: "NTN-Terminal-300234060000001",
    addEventListener() {},
    removeEventListener() {},
    gatt: {
      connected: true,
      disconnect() { gattDisconnected = true; this.connected = false; },
      async connect() {
        return {
          connected: true,
          disconnect: () => { gattDisconnected = true; },
          async getPrimaryService() {
            return {
              async getCharacteristic(uuid) {
                return uuid.includes("ae01") ? fakeWriteChar : fakeNotifyChar;
              }
            };
          }
        };
      }
    }
  };

  let sppPreempted = false;
  const ota = new BtBleOtaController({
    handshakeTimeoutMs: 400,
    beforeBleSession: async () => { sppPreempted = true; },
    bluetoothApi: { requestDevice: async () => fakeBleDevice }
  });
  await assert.rejects(ota.selectAndConnect(), /认证|超时/);
  assert.equal(sppPreempted, true);
  assert.equal(ota.authVerified, false);
  assert.equal(ota.protocolReady, false);
  assert.equal(gattDisconnected, true);
});

test("BluetoothPageController scope parity, tab switch zero-write isolation and customer/factory packaging", async () => {
  const markup = buildBluetoothConsoleMarkup();
  for (const excluded of ["写入APN", "写入 DNS", "写入 RAWPACK", "资产上报", "MCUQUEUECLR", "MCUNVCLR"]) {
    assert.equal(markup.includes(excluded), false, `Bluetooth page must omit non-phone control: ${excluded}`);
  }
  for (const requiredId of [
    "btBleConnectBtn", "btBleFileInput", "btBleStartBtn", "btBleLoaderContinueBtn", "btBlePostVerifyBtn",
    "btSppConnectBtn", "btSppCompatBtn", "btVerQueryBtn", "btStatQueryBtn", "btSelfTestBtn",
    "btNameInput", "btNameSetBtn", "btNameAutoBtn", "btGnssQueryBtn", "btGnssAutoCheck",
    "btNetQueryBtn", "btSimQueryBtn", "btMode0Btn", "btMode1Btn", "btSettingsSaveBtn",
    "btBaudSelect", "btBaudSetBtn", "btLocalAtInput", "btNtnAtInput"
  ]) {
    assert.equal(markup.includes(`id="${requiredId}"`), true, `Missing required Bluetooth control ${requiredId}`);
  }

  const { doc, makeEl } = makeMockDom();
  let wiredVisibleState = true;
  let sppWrites = 0;
  const fakeSpp = new EventTarget();
  Object.assign(fakeSpp, {
    isSupported: () => true,
    isConnected: () => false,
    isBusy: () => false,
    handshaking: false,
    sendLocal: async () => { sppWrites += 1; return ""; },
    drainAndDisconnect: async () => {}
  });
  const fakeBle = new EventTarget();
  Object.assign(fakeBle, {
    isSupported: () => true,
    isSessionActive: () => false,
    updating: false,
    protocolReady: false,
    gattServer: null,
    canStartUpgrade: () => false
  });

  const page = new BluetoothPageController({
    doc,
    win: { location: { origin: "http://127.0.0.1:8765" } },
    sppClient: fakeSpp,
    bleOta: fakeBle,
    onViewSwitch: showWired => { wiredVisibleState = showWired; }
  }).mount();

  page.switchView(true);
  assert.equal(wiredVisibleState, false);
  assert.equal(makeEl("mainConsoleView").hidden, true);
  assert.equal(makeEl("bluetoothConsoleView").hidden, false);
  assert.equal(sppWrites, 0);

  page.switchView(false);
  assert.equal(wiredVisibleState, true);
  assert.equal(makeEl("mainConsoleView").hidden, false);
  assert.equal(makeEl("bluetoothConsoleView").hidden, true);
  assert.equal(sppWrites, 0);

  const tempDist = await mkdtemp(join(tmpdir(), "ntn-bt-pack-"));
  try {
    const customer = await packRelease("customer", { distRoot: tempDist });
    const factory = await packRelease("factory", { distRoot: tempDist });
    for (const expected of [
      "src/bt-page.js",
      "src/bt-page.css",
      "src/bt-ble-ota.js",
      "src/bt-spp-client.js",
      "src/ctrl2-codec.js",
      "src/vendor/jl-ota/jl_ota_2.2.0_ota.esm.js",
      "src/vendor/jl-ota/jl_rcsp_2.2.0_ota.esm.js",
      "src/vendor/jl-ota/LICENSE"
    ]) {
      assert.ok(customer.files.includes(expected), `Customer bundle missing ${expected}`);
      assert.ok(factory.files.includes(expected), `Factory bundle missing ${expected}`);
    }
    await verifyCustomerNoLeak(customer.outDir);
  } finally {
    await rm(tempDist, { recursive: true, force: true });
  }
});

test("[P0-1 复审验收] Loader 防串板统一关联门禁：同名邻板/异板/仅BLE/空基准/全缺地址/拒绝确认/刷新直连/超时恢复/正常接力", async () => {
  assert.equal(deriveAc6323aLoaderBleMac("A0:AE:AE:27:66:F0"), "A0:AE:AE:27:66:F1");

  const makeRelayOta = () => {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    let startOtaCalls = 0;
    let firmwareBytesWritten = 0;
    ota.otaWrapper.startOTA = () => {
      startOtaCalls += 1;
      firmwareBytesWritten += 128;
    };
    return {
      ota,
      get startOtaCalls() { return startOtaCalls; },
      get firmwareBytesWritten() { return firmwareBytesWritten; }
    };
  };

  // 1. Original reproduction: baseline EDR AA:BB:CC:DD:EE:01, candidate only has unrelated BLE 11:22:33:44:55:66, confirm rejects -> 0 onResult, 0 startOTA, 0 bytes
  {
    const h = makeRelayOta();
    h.ota.updating = true;
    h.ota.targetBaseline = { edrAddr: "AA:BB:CC:DD:EE:01", bleAddr: "", vid: 1, pid: 1 };
    let resumedId = null;
    let confirmCalls = 0;
    h.ota.pendingLoaderCallback = { onResult(id) { resumedId = id; } };
    await assert.rejects(
      h.ota.verifyAndResumeLoaderRelay(
        "other",
        "NTN-Terminal",
        { isMandatoryUpgrade: true, vid: 1, pid: 1, edrAddr: "", bleAddr: "11:22:33:44:55:66" },
        async () => { confirmCalls += 1; return false; }
      ),
      /未确认单目标隔离/
    );
    assert.equal(confirmCalls, 1);
    assert.equal(resumedId, null);
    assert.equal(h.startOtaCalls, 0);
    assert.equal(h.firmwareBytesWritten, 0);
  }

  // 2. Missing confirmation callback on ambiguous Loader (same device name & VID/PID) -> rejected with 0 writes
  {
    const h = makeRelayOta();
    h.ota.updating = true;
    h.ota.targetBaseline = { initialDeviceName: "NTN-Terminal", edrAddr: "AA:BB:CC:DD:EE:01", bleAddr: "", vid: 1, pid: 1 };
    let resumedId = null;
    h.ota.pendingLoaderCallback = { onResult(id) { resumedId = id; } };
    await assert.rejects(
      h.ota.verifyAndResumeLoaderRelay(
        "same-name-neighbor",
        "NTN-Terminal",
        { isMandatoryUpgrade: true, vid: 1, pid: 1, edrAddr: "", bleAddr: "" }
      ),
      /未提供人工物理隔离确认回调/
    );
    assert.equal(resumedId, null);
    assert.equal(h.startOtaCalls, 0);
    assert.equal(h.firmwareBytesWritten, 0);
  }

  // 3. Explicit cross-board conflict (different EDR or incompatible BLE or VID/PID) -> rejected WITHOUT even asking confirmation!
  {
    const h = makeRelayOta();
    h.ota.updating = true;
    h.ota.targetBaseline = { edrAddr: "AA:BB:CC:DD:EE:01", bleAddr: "AA:BB:CC:DD:EE:01", vid: 1, pid: 1 };
    let confirmCalls = 0;
    let resumedId = null;
    h.ota.pendingLoaderCallback = { onResult(id) { resumedId = id; } };
    await assert.rejects(
      h.ota.verifyAndResumeLoaderRelay(
        "board-b",
        "NTN-Terminal",
        { isMandatoryUpgrade: true, vid: 1, pid: 1, edrAddr: "AA:BB:CC:DD:EE:99", bleAddr: "" },
        async () => { confirmCalls += 1; return true; }
      ),
      /目标关联冲突/
    );
    assert.equal(confirmCalls, 0, "明确冲突必须直接拒绝，不得询问放行");
    assert.equal(resumedId, null);
    assert.equal(h.startOtaCalls, 0);
  }

  // 4. Extended >80s reconnect window (pendingLoaderCallback === null) shares the exact same gate
  {
    const h = makeRelayOta();
    await h.ota.importFirmwareFile("pkg.ufw", new Uint8Array(64).fill(0x22));
    h.ota.targetBaseline = { edrAddr: "AA:BB:CC:DD:EE:01", bleAddr: "", vid: 1, pid: 1 };
    h.ota.pendingLoaderCallback = null;
    await assert.rejects(
      h.ota.verifyAndResumeLoaderRelay(
        "unknown-loader",
        "OTA-Loader",
        { isMandatoryUpgrade: true, vid: 1, pid: 1, edrAddr: "", bleAddr: "" },
        async () => false
      )
    );
    assert.equal(h.startOtaCalls, 0);
    assert.equal(h.firmwareBytesWritten, 0);
  }

  // 5. Refresh / direct recovery on Loader via startUpgrade: empty baseline requires explicit isolation confirmation!
  {
    const h = makeRelayOta();
    await h.ota.importFirmwareFile("recover.ufw", new Uint8Array(64).fill(0x44));
    h.ota.authVerified = true;
    h.ota.protocolReady = true;
    h.ota.isMandatoryLoader = true;
    h.ota.activeDeviceId = "direct-loader-1";
    h.ota.deviceInfo = {
      deviceId: "direct-loader-1",
      deviceName: "NTN-Loader",
      versionName: "RECOVERY_LOADER",
      versionCode: 0,
      versionKnown: false,
      displayVersion: "RECOVERY_LOADER",
      edrAddr: "",
      bleAddr: "11:22:33:44:55:66",
      vid: 1,
      pid: 1,
      isMandatoryUpgrade: true
    };
    // Without confirmation callback -> blocked with 0 startOTA & 0 bytes
    await assert.rejects(h.ota.startUpgrade(), /未提供人工物理隔离确认回调/);
    assert.equal(h.startOtaCalls, 0);
    assert.equal(h.firmwareBytesWritten, 0);

    // Declined confirmation -> blocked with 0 startOTA & 0 bytes
    await assert.rejects(
      h.ota.startUpgrade({ confirmAmbiguousLoader: async () => false }),
      /未确认单目标隔离/
    );
    assert.equal(h.startOtaCalls, 0);

    // Operator explicitly confirms physical isolation & matching package -> starts and records correlation evidence
    await h.ota.startUpgrade({ confirmAmbiguousLoader: async () => true });
    assert.equal(h.startOtaCalls, 1);
    const rep = h.ota.exportEvidenceReport();
    assert.equal(rep.loaderCorrelations.length, 1);
    assert.equal(rep.loaderCorrelations[0].entryMode, "direct_loader_recovery");
    assert.equal(rep.loaderCorrelations[0].operatorConfirmed, true);
    assert.ok(rep.loaderCorrelations[0].missingFields.includes("baseline.edrAddr"));
    await h.ota.disconnectGatt("test_done");
  }

  // 6. Tightened normal relay:
  //    a) Explicit SDK reconnect BLE address match (sdk_reconnect_ble_exact) auto-passes with sameBoardProof;
  //    b) Standalone F0->F1 (+1) is downgraded to heuristicClue and requires isolation confirmation.
  {
    const h = makeRelayOta();
    h.ota.updating = true;
    h.ota.targetBaseline = { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "", vid: 2, pid: 148 };
    h.ota.pendingReconnectInfo = { deviceBleMac: "A0:AE:AE:27:66:F1", deviceSppMac: "A0:AE:AE:27:66:F0" };
    let resumedId = null;
    let confirmCalls = 0;
    h.ota.pendingLoaderCallback = { onResult(id) { resumedId = id; } };
    await h.ota.verifyAndResumeLoaderRelay(
      "verified-loader",
      "NTN-Terminal-yix",
      { isMandatoryUpgrade: true, vid: 2, pid: 148, edrAddr: "", bleAddr: "A0:AE:AE:27:66:F1" },
      async () => { confirmCalls += 1; return false; }
    );
    assert.equal(confirmCalls, 0);
    assert.equal(resumedId, "verified-loader");
    const accepted = h.ota.evidenceEvents.find(e => e.step === "loader_correlation_accepted");
    assert.equal(accepted.identitySource, "sdk_reconnect_ble_exact");
    assert.equal(accepted.sameBoardProof.rule, "sdk_reconnect_ble_exact");
    assert.equal(accepted.operatorConfirmed, false);

    // Without SDK reconnect BLE, standalone F0->F1 must treat +1 strictly as heuristicClue and ask confirmation
    const h2 = makeRelayOta();
    h2.ota.updating = true;
    h2.ota.targetBaseline = { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "", vid: 2, pid: 148 };
    let clueConfirm = 0;
    let clueResumed = null;
    h2.ota.pendingLoaderCallback = { onResult(id) { clueResumed = id; } };
    await h2.ota.verifyAndResumeLoaderRelay(
      "plus1-clue-loader",
      "NTN-Terminal-yix",
      { isMandatoryUpgrade: true, vid: 2, pid: 148, edrAddr: "", bleAddr: "A0:AE:AE:27:66:F1" },
      async ctx => {
        clueConfirm += 1;
        assert.equal(ctx.reason, "uncorrelated_address_types");
        return true;
      }
    );
    assert.equal(clueConfirm, 1);
    assert.equal(clueResumed, "plus1-clue-loader");
    const clueEv = h2.ota.evidenceEvents.find(e => e.step === "loader_correlation_accepted");
    assert.equal(clueEv.heuristicClue, "ac6323a_loader_plus1_from_edr_clue");
    assert.equal(clueEv.operatorConfirmed, true);
  }
  // 7. Real AC6323A Mandatory Loader byte-reversed EDR MAC (A0:AE:AE:27:66:F0 <-> F0:66:27:AE:AE:A0):
  //    a) Without independent BLE/SDK reconnect address, byte-reversed EDR alone MUST NOT auto-grant sameBoardProof;
  //       it enters physical-isolation confirmation (cancel => blocked with 0 firmware sent; confirm => proceeds with clue).
  //    b) With independent SDK reconnect BLE match + Mandatory Loader, it matches with sdk_reconnect_ble_exact proof.
  //    c) Missing or false isMandatoryUpgrade, neighbor board, and post_reboot normal mode are ALL rejected as conflict!
  {
    assert.equal(reverseMacBytes("A0:AE:AE:27:66:F0"), "F0:66:27:AE:AE:A0");

    // 7a-1: Missing isMandatoryUpgrade MUST be rejected as edr_mismatch conflict
    const missingFlagEval = evaluateTargetCorrelation({
      baseline: { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "A0:AE:AE:27:66:F0", vid: 2, pid: 148 },
      candidate: { edrAddr: "F0:66:27:AE:AE:A0", bleAddr: "", vid: 0, pid: 0 },
      mode: "loader"
    });
    assert.equal(missingFlagEval.status, "conflict");
    assert.equal(missingFlagEval.reason, "edr_mismatch");

    // 7a-2: Mandatory Loader with byte-reversed EDR only (no BLE addr) => unverified, cancel blocks (0 sent)
    const hCancel = makeRelayOta();
    hCancel.ota.updating = true;
    hCancel.ota.targetBaseline = { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "A0:AE:AE:27:66:F0", vid: 2, pid: 148 };
    hCancel.ota.pendingReconnectInfo = { deviceBleMac: "A0:AE:AE:27:66:F1", deviceSppMac: "A0:AE:AE:27:66:F0" };
    let cancelResumed = null;
    let cancelConfirmCalls = 0;
    hCancel.ota.pendingLoaderCallback = { onResult(id) { cancelResumed = id; } };
    await assert.rejects(
      hCancel.ota.verifyAndResumeLoaderRelay(
        "real-ac6323a-loader",
        "OTA",
        { isMandatoryUpgrade: true, vid: 0, pid: 0, edrAddr: "F0:66:27:AE:AE:A0", bleAddr: "" },
        async () => { cancelConfirmCalls += 1; return false; }
      ),
      /未确认单目标隔离/
    );
    assert.equal(cancelConfirmCalls, 1);
    assert.equal(cancelResumed, null);

    // 7a-3: Mandatory Loader with byte-reversed EDR only => operator confirms physical isolation => proceeds with clue
    const h = makeRelayOta();
    h.ota.updating = true;
    h.ota.targetBaseline = { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "A0:AE:AE:27:66:F0", vid: 2, pid: 148 };
    h.ota.pendingReconnectInfo = { deviceBleMac: "A0:AE:AE:27:66:F1", deviceSppMac: "A0:AE:AE:27:66:F0" };
    let resumedId = null;
    let confirmCalls = 0;
    h.ota.pendingLoaderCallback = { onResult(id) { resumedId = id; } };
    await h.ota.verifyAndResumeLoaderRelay(
      "real-ac6323a-loader",
      "OTA",
      { isMandatoryUpgrade: true, vid: 0, pid: 0, edrAddr: "F0:66:27:AE:AE:A0", bleAddr: "" },
      async () => { confirmCalls += 1; return true; }
    );
    assert.equal(confirmCalls, 1);
    assert.equal(resumedId, "real-ac6323a-loader");
    const accepted = h.ota.evidenceEvents.find(e => e.step === "loader_correlation_accepted");
    assert.equal(accepted.identitySource, "operator_isolated_confirmation");
    assert.equal(accepted.correlationVerdict, "operator_isolation_confirmed");
    assert.equal(accepted.normalizedCandidateEdr, "A0:AE:AE:27:66:F0");
    assert.equal(accepted.candidateEdr, "F0:66:27:AE:AE:A0");
    assert.equal(accepted.sameBoardProof, null);
    assert.equal(accepted.heuristicClue, "ac6323a_loader_edr_byte_reversed");
    assert.equal(accepted.operatorConfirmed, true);

    // 7b: Mandatory Loader with reversed EDR AND matching SDK reconnect BLE => auto-matched with sdk_reconnect_ble_exact
    const dualMatchEval = evaluateTargetCorrelation({
      baseline: { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "A0:AE:AE:27:66:F0", vid: 2, pid: 148 },
      reconnectInfo: { deviceBleMac: "A0:AE:AE:27:66:F1" },
      candidate: { isMandatoryUpgrade: true, edrAddr: "F0:66:27:AE:AE:A0", bleAddr: "A0:AE:AE:27:66:F1", vid: 0, pid: 0 },
      mode: "loader"
    });
    assert.equal(dualMatchEval.status, "matched");
    assert.equal(dualMatchEval.sameBoardProof.rule, "sdk_reconnect_ble_exact");
    assert.equal(dualMatchEval.normalizedCandidateEdr, "A0:AE:AE:27:66:F0");

    // 7c: Neighbor board's byte-reversed MAC must still be rejected as conflict
    await assert.rejects(
      h.ota.verifyAndResumeLoaderRelay(
        "other-board-loader",
        "OTA",
        { isMandatoryUpgrade: true, vid: 0, pid: 0, edrAddr: "F1:66:27:AE:AE:A0", bleAddr: "" },
        async () => true
      ),
      /目标关联冲突 \(edr_mismatch\)/
    );

    // Post-reboot normal mode MUST NOT accept byte-reversed EDR
    const postEval = evaluateTargetCorrelation({
      baseline: { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "A0:AE:AE:27:66:F0", vid: 2, pid: 148 },
      candidate: { isMandatoryUpgrade: false, edrAddr: "F0:66:27:AE:AE:A0", bleAddr: "", vid: 2, pid: 148 },
      mode: "post_reboot"
    });
    assert.equal(postEval.status, "conflict");
    assert.equal(postEval.reason, "edr_mismatch");
  }
});

test("[P0-2 复审验收] 发布清单绑定、0x0未知版本、旧版本/错版本/空版本/换板同版/同版本重刷/新版本通过与独立轮次隔离", async () => {
  // 1. 0x0 and empty versionName+versionCode=0 MUST be treated as unknown
  const unknownZero = normalizeTargetVersion("", 0, false);
  assert.equal(unknownZero.versionKnown, false);
  assert.equal(unknownZero.versionName, "");
  const literalZeroHex = normalizeTargetVersion("0x0", 0, false);
  const boardReadback = normalizeTargetVersion("V_1.3.0.3", 0x1303);
  assert.equal(boardReadback.rawVersionName, "V_1.3.0.3");
  assert.equal(boardReadback.versionName, "1.3.0.3");
  assert.equal(literalZeroHex.versionKnown, false);
  assert.equal(literalZeroHex.versionName, "");

  // 2. Uncatalogued .ufw without manifest only displays "文件已载入" and refuses automatic pass on post-reboot
  const rawBytes = new Uint8Array(128).fill(0x33);
  const otaNoMeta = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
  const loadedNoMeta = await otaNoMeta.importFirmwareFile("1.3.0.2.ufw", rawBytes);
  assert.equal(loadedNoMeta.metadataBound, false);
  assert.match(otaNoMeta.describeLoadedFirmware(otaNoMeta.firmware), /文件已载入/);

  // Helper to create a controller whose current round has completed SDK transfer with a controlled approved manifest
  const makeCompletedRoundOta = async ({
    initialVersion = "1.3.0.0",
    initialVersionCode = 0x1300,
    expectedVersion = "1.3.0.2",
    expectedVersionCode = 0x1302,
    bindManifest = true,
    trustedChannel = true
  } = {}) => {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    const fwBytes = new Uint8Array(128).fill(0x7a);
    let manifest = null;
    if (bindManifest) {
      const dummy = await validateUfwFirmware("approved.ufw", fwBytes);
      manifest = {
        sha256: dummy.sha256,
        product: "NTN-AC6323A",
        expectedVersion,
        expectedVersionCode
      };
      if (trustedChannel) {
        ota.registerApprovedManifest(manifest, {
          trustedReleaseChannel: true,
          releaseChannelId: "ci-approved-release"
        });
        manifest = null;
      }
    }
    await ota.importFirmwareFile("candidate.ufw", fwBytes, manifest);
    ota.authVerified = true;
    ota.protocolReady = true;
    ota.activeDeviceId = "dev-a";
    ota.deviceInfo = {
      deviceId: "dev-a",
      deviceName: "NTN-Terminal-A",
      versionName: initialVersion,
      rawVersionName: initialVersion,
      versionCode: initialVersionCode,
      versionKnown: true,
      displayVersion: initialVersion,
      edrAddr: "AA:BB:CC:DD:EE:01",
      bleAddr: "AA:BB:CC:DD:EE:01",
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: false
    };
    ota.otaWrapper.startOTA = (_dev, _cfg, cb) => {
      cb.onStartOTA();
      cb.onReadData(0, 64);
      cb.onStopOTA();
    };
    await ota.startUpgrade();
    return ota;
  };

  // 3. Missing expected version -> verify_missing_expected_version (never verified_complete)
  {
    const ota = await makeCompletedRoundOta({ bindManifest: false });
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-A", {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.2",
        versionCode: 0x1302,
        edrAddr: "AA:BB:CC:DD:EE:01",
        bleAddr: "AA:BB:CC:DD:EE:01",
        vid: 2,
        pid: 148
      });
    }, /缺少批准的目标版本元数据/);
    assert.equal(ota.phase, "verify_missing_expected_version");
  }

  // 4. Same target still on old version 1.3.0.0 -> verify_version_mismatch (failed_still_old_version)
  {
    const ota = await makeCompletedRoundOta();
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-A", {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.0",
        versionCode: 0x1300,
        edrAddr: "AA:BB:CC:DD:EE:01",
        bleAddr: "",
        vid: 2,
        pid: 148
      });
    }, /旧版本/);
    assert.equal(ota.phase, "verify_version_mismatch");
    assert.equal(ota.exportEvidenceReport().verdict, "failed_still_old_version");
  }

  // 5. Same target wrong version 1.3.0.1 -> verify_version_mismatch (failed_unexpected_version)
  {
    const ota = await makeCompletedRoundOta();
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-A", {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.1",
        versionCode: 0x1301,
        edrAddr: "AA:BB:CC:DD:EE:01",
        bleAddr: "",
        vid: 2,
        pid: 148
      });
    }, /不符/);
    assert.equal(ota.phase, "verify_version_mismatch");
    assert.equal(ota.exportEvidenceReport().verdict, "failed_unexpected_version");
  }

  // 6. Empty / 0x0 version on readback -> verify_readback_failed
  {
    const ota = await makeCompletedRoundOta();
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-A", {
        isMandatoryUpgrade: false,
        versionName: "",
        versionCode: 0,
        edrAddr: "AA:BB:CC:DD:EE:01",
        bleAddr: ""
      });
    }, /为空或未知/);
    assert.equal(ota.phase, "verify_readback_failed");
  }

  // 7. Still in Mandatory Loader -> verify_still_in_loader
  {
    const ota = await makeCompletedRoundOta();
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Loader", {
        isMandatoryUpgrade: true,
        versionName: "RECOVERY_LOADER",
        versionCode: 0,
        edrAddr: "AA:BB:CC:DD:EE:01"
      });
    }, /恢复引导器/);
    assert.equal(ota.phase, "verify_still_in_loader");
  }

  // 8. Swapped board B that happens to already have target version 1.3.0.2 -> verify_target_mismatch!
  {
    const ota = await makeCompletedRoundOta();
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-B", {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.2",
        versionCode: 0x1302,
        edrAddr: "AA:BB:CC:DD:EE:99",
        bleAddr: "AA:BB:CC:DD:EE:99",
        vid: 2,
        pid: 148
      });
    }, /身份不匹配/);
    assert.equal(ota.phase, "verify_target_mismatch");
  }

  // 9. Missing both readback addresses -> verify_target_unknown AND raw readback fields MUST stay empty ""
  {
    const ota = await makeCompletedRoundOta();
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-A", {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.2",
        versionCode: 0x1302,
        edrAddr: "",
        bleAddr: "",
        vid: 2,
        pid: 148
      });
    }, /目标身份不明/);
    assert.equal(ota.phase, "verify_target_unknown");
    const failEv = ota.evidenceEvents.findLast(e => e.step === "post_reboot_verify_failed");
    assert.equal(failEv.readback.edrAddr, "", "禁止用升级前地址回填实测回读字段");
  }

  // 10. Same-version reflash (1.3.0.2 -> 1.3.0.2) -> dedicated verified_same_version_reflash (not verified_complete), raw missing edrAddr preserved as "" when matched via bleAddr!
  {
    const ota = await makeCompletedRoundOta({
      initialVersion: "1.3.0.2",
      initialVersionCode: 0x1302,
      expectedVersion: "1.3.0.2",
      expectedVersionCode: 0x1302
    });
    const res = ota.verifyPostRebootReadback("NTN-Terminal-A", {
      isMandatoryUpgrade: false,
      versionName: "1.3.0.2",
      versionCode: 0x1302,
      edrAddr: "",
      bleAddr: "AA:BB:CC:DD:EE:01",
      vid: 2,
      pid: 148
    });
    assert.equal(ota.phase, "verified_same_version_reflash");
    assert.equal(res.verdict, "same_version_reflash");
    assert.equal(res.edrAddr, "", "回读缺失的 edrAddr 必须保持空字符串");
    assert.equal(res.bleAddr, "AA:BB:CC:DD:EE:01");
    assert.equal(ota.exportEvidenceReport().verdict, "same_version_reflash");
  }

  // 11. Correct new version upgrade (1.3.0.0 -> 1.3.0.2) + round isolation on re-selecting file / retry / reconnect
  {
    const ota = await makeCompletedRoundOta();
    const round1Id = ota.activeRound.roundId;
    const res = ota.verifyPostRebootReadback("NTN-Terminal-A", {
      isMandatoryUpgrade: false,
      versionName: "1.3.0.2",
      versionCode: 0x1302,
      edrAddr: "AA:BB:CC:DD:EE:01",
      bleAddr: "",
      vid: 2,
      pid: 148
    });
    assert.equal(ota.phase, "verified_complete");
    assert.equal(res.verdict, "upgrade_verified");
    assert.equal(res.bleAddr, "");
    assert.equal(ota.exportEvidenceReport().roundId, round1Id);

    // Re-importing firmware invalidates Round 1 pass record so post-reboot verify cannot borrow Round 1!
    await ota.importFirmwareFile("next.ufw", new Uint8Array(96).fill(0x11));
    assert.equal(ota.activeRound, null);
    assert.throws(() => {
      ota.verifyPostRebootReadback("NTN-Terminal-A", {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.2",
        versionCode: 0x1302,
        edrAddr: "AA:BB:CC:DD:EE:01"
      });
    }, /尚未完成/);
    assert.equal(ota.phase, "verify_failed_incomplete_round");
  }
});

test("[P0-3 复审验收] BleSerialWriteQueue 首片悬挂/次片失败/部分降级失败/断线清队列/重连迟到屏蔽与统计一致性", async () => {
  // 1. First slice hangs past timeout: peakInFlight === 1, 0 subsequent sends, all waiters exit
  {
    const q = new BleSerialWriteQueue({ writeTimeoutMs: 10 });
    q.setChunkLimit(20);
    let inFlight = 0;
    let peakInFlight = 0;
    let writeCalls = 0;
    const p1 = q.enqueue(new Uint8Array(40).fill(0xaa), async () => {
      writeCalls += 1;
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise(r => setTimeout(r, 60));
      inFlight -= 1;
    });
    const p2 = q.enqueue(new Uint8Array(20).fill(0xbb), async () => {
      writeCalls += 1;
    });
    await assert.rejects(p1, /超时/);
    await assert.rejects(p2, /超时|已关闭|已冻结/);
    await new Promise(r => setTimeout(r, 75));
    assert.equal(peakInFlight, 1);
    assert.equal(writeCalls, 1);
    assert.equal(q.packetsSent, 0);
    assert.equal(q.bytesSent, 0);
  }

  // 2. Second slice fails with non-length error: slice 1 counted, slice 3 NOT sent, queue frozen
  {
    const q = new BleSerialWriteQueue({ writeTimeoutMs: 200 });
    q.setChunkLimit(20);
    let calls = 0;
    await assert.rejects(
      q.enqueue(new Uint8Array(60).fill(0x11), async () => {
        calls += 1;
        if (calls === 2) throw new Error("GATT link dropped");
      }),
      /GATT link dropped/
    );
    assert.equal(calls, 2, "第二片失败后第三片发送次数必须为 0");
    assert.equal(q.packetsSent, 1);
    assert.equal(q.bytesSent, 20);
  }

  // 3. Partial 20B fallback failure: 50B chunk hits MTU length limit -> 20B sub-slice 1 succeeds, sub-slice 2 fails -> sub-slice 3 (10B) & next enqueue NOT sent
  {
    const q = new BleSerialWriteQueue({ writeTimeoutMs: 200 });
    q.setChunkLimit(60);
    const callLengths = [];
    const pA = q.enqueue(new Uint8Array(50).fill(0x22), async slice => {
      callLengths.push(slice.byteLength);
      if (slice.byteLength > 20) {
        throw new Error("Attribute value length exceeds MTU");
      }
      if (callLengths.length === 3) {
        throw new Error("Radio link lost mid-fallback");
      }
    });
    const pB = q.enqueue(new Uint8Array(20).fill(0x33), async slice => {
      callLengths.push(slice.byteLength);
    });
    await assert.rejects(pA, /Radio link lost mid-fallback/);
    await assert.rejects(pB, /Radio link lost mid-fallback|已冻结/);
    assert.deepEqual(callLengths, [50, 20, 20], "第2个20B子片失败后不得继续发送第3个10B子片及后续包");
    assert.equal(q.packetsSent, 1);
    assert.equal(q.bytesSent, 20);
    assert.equal(q.fallback20BTriggers, 1);
  }

  // 4. Disconnect clear() wakes all pending waiters and late completion/error from old session token is masked on BtBleOtaController
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    const oldToken = ++ota.connectionToken;
    ota.updating = true;
    // Simulate reconnecting to a new token before old session's fatal callback fires
    const newToken = ++ota.connectionToken;
    ota.handleFatalWriteFailure(oldToken, "old-dev", new Error("late timeout from old channel"), { kind: "timeout" });
    assert.equal(ota.updating, true, "旧会话迟到错误不得打断新连接会话");
    assert.equal(ota.connectionToken, newToken);

    // Active token fatal write failure MUST terminate active OTA session immediately
    ota.handleFatalWriteFailure(newToken, "new-dev", new Error("active channel timeout"), { kind: "timeout" });
    assert.equal(ota.updating, false, "当前活跃会话写失败必须立即终止升级事务");
  }
});

test("[P0-4 复审验收] 参数写入终态校验：首条失败零后续写、次条失败部分生效回读、未知/临时持久化、波特率核对与手工AT保真", async () => {
  // Unit checks on verifyMcuLocalWriteReply
  assert.throws(() => verifyMcuLocalWriteReply("AT+MCUHOST=a.com", "\r\n+MCUERROR:6\r\nERROR\r\n"), /写入未成功/);
  assert.throws(() => verifyMcuLocalWriteReply("AT+MCUHOST=a.com", "\r\nOK\r\n"), /缺少 \+MCUAPPLY/);
  assert.throws(
    () => verifyMcuLocalWriteReply("AT+MCURS232=57600", "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"baud\":115200,\"persisted\":true}\r\nOK\r\n"),
    /波特率不匹配/
  );
  assert.equal(
    verifyMcuLocalWriteReply("AT+MCUMODE=1", "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"mode\":1}\r\nOK\r\n").persistState,
    "unknown"
  );

  const setupPage = replyHandler => {
    const { doc, makeEl } = makeMockDom();
    const sent = [];
    const fakeSpp = new EventTarget();
    Object.assign(fakeSpp, {
      epoch: 1,
      isSupported: () => true,
      isConnected: () => true,
      isBusy: () => false,
      handshaking: false,
      sendLocal: async cmd => {
        sent.push(cmd);
        return replyHandler(cmd, sent.length);
      },
      drainAndDisconnect: async () => {}
    });
    const fakeBle = new EventTarget();
    Object.assign(fakeBle, {
      isSupported: () => true,
      isSessionActive: () => false,
      updating: false,
      protocolReady: false,
      gattServer: null,
      canStartUpgrade: () => false
    });
    const page = new BluetoothPageController({
      doc,
      win: { location: { origin: "http://127.0.0.1:8765" } },
      sppClient: fakeSpp,
      bleOta: fakeBle
    }).mount();
    return { page, makeEl, sent, fakeSpp };
  };

  // 1. First write fails -> 0 subsequent writes, never displays saved
  {
    const { page, makeEl, sent } = setupPage(cmd => {
      if (cmd === "AT+MCUHOST=test.com") return "\r\n+MCUERROR:6\r\nERROR\r\n";
      return "\r\nOK\r\n";
    });
    await assert.rejects(
      page.writeSettingsAndVerify(
        ["AT+MCUHOST=test.com", "AT+MCUPORT=90,1"],
        { expectedHost: "test.com", expectedRemote: 90, expectedLocal: 1 }
      )
    );
    assert.deepEqual(sent, ["AT+MCUHOST=test.com"]);
    assert.notEqual(makeEl("btSettingsStatusVal").textContent, "配置已保存并回读核验通过");
  }

  // 2. Second write fails -> displays partial-apply warning AND re-reads actual values into UI controls!
  {
    const { page, makeEl, sent } = setupPage(cmd => {
      if (cmd === "AT+MCUHOST=new.youyoutech.com") {
        return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"rev\":2,\"host\":\"new.youyoutech.com\",\"persisted\":true}\r\nOK\r\n";
      }
      if (cmd === "AT+MCUPORT=9000,10") return "\r\n+MCUERROR:3\r\nERROR\r\n";
      if (cmd === "AT+MCUMODE?") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUHOST?") return "\r\n+MCUHOST:{\"host\":\"new.youyoutech.com\",\"configured\":true,\"remote_port\":8000}\r\nOK\r\n";
      if (cmd === "AT+MCUPORT?") return "\r\n+MCUPORT:{\"remote\":8000,\"local\":0}\r\nOK\r\n";
      if (cmd === "AT+MCURS232?") return "\r\n+MCURS232:{\"saved_baud\":115200,\"effective_baud\":115200,\"persisted\":true}\r\nOK\r\n";
      return "\r\nERROR\r\n";
    });
    await assert.rejects(
      page.writeSettingsAndVerify(
        ["AT+MCUHOST=new.youyoutech.com", "AT+MCUPORT=9000,10"],
        { expectedHost: "new.youyoutech.com", expectedRemote: 9000, expectedLocal: 10 }
      ),
      /部分配置已生效/
    );
    assert.equal(makeEl("btSettingsStatusVal").textContent, "部分配置已生效，后续写入失败");
    assert.equal(makeEl("btHostInput").value, "new.youyoutech.com");
    assert.equal(makeEl("btRemotePortInput").value, "8000", "必须重新回读设备真实端口并刷新表单");
    assert.equal(sent.includes("AT+MCUPORT?"), true);
  }

  // 3. Unknown persistence vs Volatile persistence vs Baud mismatch / volatile baud + Manual AT raw error preservation
  {
    const { page, makeEl } = setupPage(cmd => {
      if (cmd === "AT+MCUMODE=1") return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"mode\":1}\r\nOK\r\n";
      if (cmd === "AT+MCUMODE?") return "\r\n+MCUMODE:{\"effective\":1}\r\nOK\r\n";
      if (cmd === "AT+MCUHOST?") return "\r\n+MCUHOST:{\"host\":\"\",\"configured\":false,\"remote_port\":0}\r\nOK\r\n";
      if (cmd === "AT+MCUPORT?") return "\r\n+MCUPORT:{\"remote\":0,\"local\":0}\r\nOK\r\n";
      if (cmd === "AT+MCURS232?") return "\r\n+MCURS232:{\"effective_baud\":57600,\"saved_baud\":115200,\"persisted\":false}\r\nOK\r\n";
      if (cmd === "AT+MCURS232=57600") return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"baud\":57600,\"persisted\":false}\r\nOK\r\n";
      if (cmd === "AT+MCUCAP?") return "\r\n+MCUERROR:6\r\nERROR\r\n";
      return "\r\nERROR\r\n";
    });

    await page.writeSettingsAndVerify(["AT+MCUMODE=1"], { expectedMode: 1 });
    assert.equal(makeEl("btSettingsStatusVal").textContent, "配置已生效（持久化状态未知）");
    assert.match(makeEl("btModeDetailVal").textContent, /持久化 \(persisted\): 未知/);

    makeEl("btBaudSelect").value = "57600";
    const baudRes = await page.writeRs232Baud();
    assert.equal(baudRes.persistState, "volatile");
    assert.equal(makeEl("btSettingsStatusVal").textContent, "RS232 波特率已临时生效（未持久化至 Flash）");
    assert.equal(makeEl("btBaudWriteNotice").hidden, false);

    // Manual AT preserves raw error verbatim
    makeEl("btLocalAtInput").value = "AT+MCUCAP?";
    await makeEl("btSendLocalBtn").handlers.click();
    assert.equal(makeEl("btLocalReplyBox").textContent, "+MCUERROR:6\r\nERROR");
  }
});

test("[第3节复审验收] 有线/无线双向互斥、跨会话MAC零残留、端口前置保护/二段取消/打开阻塞与异步选包锁定", async () => {
  // S3-1: Load real src/app.js + initBluetoothPage and verify bidirectional zero-write mutual exclusion
  {
    const { doc, makeEl } = makeMockDom();
    let wiredClient = null;
    class FakeWiredClient extends EventTarget {
      constructor() {
        super();
        wiredClient = this;
        this.connected = true;
        this.baudRate = 115200;
        this.writes = [];
      }
      static isSupported() { return true; }
      async write(bytes) { this.writes.push(bytes); }
      async reopen(baud) { this.baudRate = baud; }
      async disconnect() { this.connected = false; }
      async waitForSilence() { return true; }
      emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }
    }

    let sppLocalWrites = 0;
    let sppNtnWrites = 0;
    const fakeSpp = new EventTarget();
    Object.assign(fakeSpp, {
      epoch: 1,
      handshaking: false,
      pendingLocal: null,
      pendingNtn: null,
      isSupported: () => true,
      isConnected: () => true,
      isBusy() { return Boolean(this.handshaking || this.pendingLocal || this.pendingNtn); },
      sendLocal: async () => { sppLocalWrites += 1; return "\r\nOK\r\n"; },
      sendNtn: async () => { sppNtnWrites += 1; return { ok: true, error: 0, fragments: "OK" }; },
      drainAndDisconnect: async () => {}
    });
    const fakeBle = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });

    const timers = new Map();
    let nextTimer = 1;
    const context = {
      ...protocol,
      ...mcuOta,
      extractReleaseApp,
      SerialClient: FakeWiredClient,
      initBluetoothPage: opts => initBluetoothPage({
        ...opts,
        doc,
        win: { location: { origin: "http://127.0.0.1:8765" } },
        sppClient: fakeSpp,
        bleOta: fakeBle
      }),
      initI18n() {},
      t: s => s,
      TextDecoder,
      TextEncoder,
      CustomEvent,
      Uint8Array,
      DataView,
      Date,
      document: doc,
      navigator: { serial: { addEventListener() {} } },
      localStorage: { getItem: () => null, setItem() {} },
      FormData: class { constructor(f) { this.f = f; } get(k) { return this.f?.fields?.[k] ?? null; } },
      setInterval(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
      clearInterval(id) { timers.delete(id); },
      setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
      clearTimeout(id) { timers.delete(id); },
      console
    };
    const appSource = (await readFile(new URL("../src/app.js", import.meta.url), "utf8"))
      .replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, "");
    vm.runInNewContext(appSource, context, { filename: "src/app.js" });
    const settle = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

    // Direction A: Bluetooth occupies first (e.g. awaiting_loader_gesture) -> switch back to Wired -> upgradeNtn, upgradeMcu, sendText perform 0 wired writes!
    fakeBle.phase = "awaiting_loader_gesture";
    makeEl("tabWiredConsoleBtn").handlers.click();
    makeEl("textInput").value = "AT+MCUVER?";
    makeEl("sendTextButton").handlers.click();
    makeEl("ntnUpgradeProbe").handlers.click();
    makeEl("mcuOtaStart").handlers.click();
    await settle();
    assert.equal(wiredClient.writes.length, 0, "蓝牙事务占用期间切回有线执行发送或升级必须 0 字节写入");

    // Once Bluetooth exits awaiting_loader_gesture -> Wired recovers immediately!
    fakeBle.phase = "idle";
    makeEl("lineEnding").value = "crlf";
    makeEl("sendTextButton").handlers.click();
    await settle();
    assert.equal(wiredClient.writes.length, 1, "蓝牙释放后有线操作应立即恢复");

    // Clear commandInFlight via OK line, then Direction B: Wired occupies (pending query) -> Bluetooth manual Local & manual NTN perform 0 writes!
    wiredClient.emit("rx", enc.encode("OK\r\n"));
    await settle();
    vm.runInNewContext("queryAt(\"AT+MCUVER?\")", context);
    await settle();

    makeEl("btLocalAtInput").value = "AT+MCUSTAT?";
    await makeEl("btSendLocalBtn").handlers.click();
    makeEl("btNtnAtInput").value = "ATI";
    await makeEl("btSendNtnBtn").handlers.click();
    assert.equal(sppLocalWrites, 0, "有线查询在途期间蓝牙本地发送必须 0 写入");
    assert.equal(sppNtnWrites, 0, "有线查询在途期间蓝牙手工 NTN 发送必须 0 写入");

    // Complete wired query -> Bluetooth recovers immediately!
    wiredClient.emit("rx", enc.encode("+MCUVER:{\"fw\":\"1.0.25\",\"ctrl\":2}\r\nOK\r\n"));
    await settle();
    await makeEl("btSendNtnBtn").handlers.click();
    assert.equal(sppNtnWrites, 1, "有线事务结束后蓝牙手工 NTN 发送应恢复");
  }

  // S3-2: Disconnect Board A (with MAC) -> Connect Board B (no identity MAC) -> Self-test & BLE Evidence MUST NOT inherit Board A's MAC
  {
    const { doc, makeEl } = makeMockDom();
    const fakeSpp = new EventTarget();
    Object.assign(fakeSpp, {
      epoch: 1,
      handshaking: false,
      isSupported: () => true,
      isConnected: () => true,
      isBusy: () => false,
      sendLocal: async cmd => {
        if (cmd === "AT+MCUSELFTEST?") {
          return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true,\"config_saved\":true,\"gnss_valid\":false,\"registered\":0}\r\nOK\r\n";
        }
        return "\r\nERROR\r\n";
      },
      drainAndDisconnect: async () => {}
    });
    const ble = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    const page = new BluetoothPageController({
      doc,
      win: { location: { origin: "http://127.0.0.1:8765" } },
      sppClient: fakeSpp,
      bleOta: ble
    }).mount();

    fakeSpp.dispatchEvent(new CustomEvent("state", {
      detail: {
        state: "connected",
        epoch: 1,
        probeElapsedMs: 25,
        version: { fw: "1.0.25", ctrl: 2 },
        identity: { mac: "AA:AA:AA:AA:AA:01" }
      }
    }));
    assert.equal(page.currentSppMac, "AA:AA:AA:AA:AA:01");

    // Disconnect Board A and connect Board B (identity: null)
    fakeSpp.epoch = 2;
    fakeSpp.dispatchEvent(new CustomEvent("state", { detail: { state: "disconnected", epoch: 2, reason: "manual" } }));
    assert.equal(page.currentSppMac, "");
    fakeSpp.epoch = 3;
    fakeSpp.dispatchEvent(new CustomEvent("state", {
      detail: {
        state: "connected",
        epoch: 3,
        probeElapsedMs: 30,
        version: { fw: "1.0.20", ctrl: 2 },
        identity: null
      }
    }));
    assert.equal(page.currentSppMac, "");
    assert.equal(page.getExpectedBleTargetMac(), "");

    await page.runTerminalSelfTest();
    assert.equal(makeEl("btSelfTestResult").textContent.includes("AA:AA:AA:AA:AA:01"), false, "B 无身份时自检不得沿用 A 的 MAC");
    assert.match(makeEl("btSelfTestResult").textContent, /关联设备 MAC: 未上报/);
  }

  // S3-3: Standard SPP rejects USB / non-SPP before open(), empty fw rejected, open blocking timeout closes late port with 0 writes, 2nd query cancel works, Wired connectAuthorized blocks SPP port
  {
    // Wired SerialClient.connectAuthorized blocks Bluetooth SPP port before open()
    let sppPortOpenedByWired = false;
    const prevNav = globalThis.navigator;
    try {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          serial: {
            getPorts: async () => [{
              getInfo: () => ({ bluetoothServiceClassId: STANDARD_SPP_UUID }),
              open: async () => { sppPortOpenedByWired = true; }
            }]
          }
        }
      });
      const wired = new SerialClient();
      await assert.rejects(wired.connectAuthorized(115200), /经典蓝牙虚拟串口/);
      assert.equal(sppPortOpenedByWired, false);
    } finally {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    }

    // Standard SPP rejects USB and non-SPP Bluetooth service before open()
    const usbViaStd = makeFakeSerialPort({ info: { usbVendorId: 0x0403, usbProductId: 0x6001 } });
    const spp1 = new BtSppClient({ serialApi: { requestPort: async () => usbViaStd } });
    await assert.rejects(spp1.connectStandardSpp(), /有线 USB 串口/);
    assert.equal(usbViaStd.openCalls, 0);

    const hfpPort = makeFakeSerialPort({ info: { bluetoothServiceClassId: "0000111e-0000-1000-8000-00805f9b34fb" } });
    const spp2 = new BtSppClient({ serialApi: { requestPort: async () => hfpPort } });
    await assert.rejects(spp2.connectStandardSpp(), /不是经典蓝牙 SPP/);
    assert.equal(hfpPort.openCalls, 0);

    // Empty fw in +MCUVER is rejected
    const emptyFwPort = makeFakeSerialPort({
      onWrite(chunk, reply) {
        const [req] = new Ctrl2Decoder().feed(chunk);
        if (req) {
          reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, req.requestId, "\r\n+MCUVER:{\"fw\":\"   \",\"ctrl\":2}\r\nOK\r\n"));
        }
      }
    });
    const sppEmptyFw = new BtSppClient({ serialApi: { requestPort: async () => emptyFwPort } });
    await assert.rejects(sppEmptyFw.connectStandardSpp(), /非空 fw/);
    assert.equal(sppEmptyFw.isConnected(), false);

    // port.open() blocking timeout reports port_open stage & closes late-resolved port with 0 writes
    const blockedOpenPort = makeFakeSerialPort({ openDelayMs: 90 });
    const sppOpenBlock = new BtSppClient({
      probeTimeoutMs: 25,
      serialApi: { requestPort: async () => blockedOpenPort }
    });
    await assert.rejects(sppOpenBlock.connectStandardSpp(), /打开蓝牙串口 \(port\.open\)/);
    await new Promise(r => setTimeout(r, 95));
    assert.equal(blockedOpenPort.writtenChunks.length, 0);
    assert.equal(blockedOpenPort.closed, true, "迟到完成打开的阻塞端口必须被自动关闭");

    // Cancellation during 2nd query (AT+MCUBTIDENT?) aborts handshake cleanly
    let sppSecondCancel = null;
    const secondQueryHangPort = makeFakeSerialPort({
      onWrite(chunk, reply) {
        const [req] = new Ctrl2Decoder().feed(chunk);
        if (req?.text === "AT+MCUVER?\r\n") {
          reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, req.requestId, "\r\n+MCUVER:{\"fw\":\"1.0.25\",\"ctrl\":2}\r\nOK\r\n"));
        } else if (req?.text === "AT+MCUBTIDENT?\r\n") {
          setTimeout(() => sppSecondCancel.cancelConnect(), 10);
        }
      }
    });
    sppSecondCancel = new BtSppClient({
      probeTimeoutMs: 500,
      serialApi: { requestPort: async () => secondQueryHangPort }
    });
    await assert.rejects(sppSecondCancel.connectStandardSpp(), /取消.*AT\+MCUBTIDENT\?/);
    assert.equal(sppSecondCancel.isConnected(), false);
    assert.equal(secondQueryHangPort.closed, true);
  }

  // S3-4: Async file import A -> import B (where A finishes loading AFTER B) + immutable locked firmware during OTA onReadData
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    let resolveSlowA;
    const pA = ota.importFirmwareFile("slowA.ufw", () => new Promise(resolve => { resolveSlowA = resolve; }));
    const bytesB = new Uint8Array(64).fill(0xb2);
    const pB = ota.importFirmwareFile("fastB.ufw", bytesB);
    await pB;
    assert.equal(ota.firmware.name, "fastB.ufw");

    // Now slow A finishes loading: MUST NOT overwrite fastB!
    resolveSlowA(new Uint8Array(64).fill(0xa1));
    await pA;
    assert.equal(ota.firmware.name, "fastB.ufw", "晚到的旧文件导入结果不得覆盖新选择的固件包");
    assert.equal(ota.firmware.bytes[0], 0xb2);

    // Start upgrade, mutate caller's original Uint8Array, and verify SDK onReadData still reads locked 0xb2 bytes
    ota.authVerified = true;
    ota.protocolReady = true;
    ota.activeDeviceId = "dev-lock";
    ota.deviceInfo = {
      deviceId: "dev-lock",
      deviceName: "NTN-Lock",
      versionName: "1.3.0.0",
      rawVersionName: "1.3.0.0",
      versionCode: 0x1300,
      versionKnown: true,
      displayVersion: "1.3.0.0",
      edrAddr: "AA:BB:CC:DD:EE:01",
      bleAddr: "",
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: false
    };
    let sdkCallbackRef = null;
    ota.otaWrapper.startOTA = (_dev, _cfg, cb) => { sdkCallbackRef = cb; };
    await ota.startUpgrade();
    bytesB.fill(0x00);
    ota.firmware.bytes.fill(0xff);
    const readSlice = sdkCallbackRef.onReadData(0, 16);
    assert.equal(readSlice[0], 0xb2, "onReadData 必须读取启动时锁定的不可变固件快照");
    await ota.disconnectGatt("test_done");
  }
});

test("[V1.3 复审验收 1] 无地址 Loader 最终回读防串板、全 00/FF 占位过滤与机器同板证明校验", async () => {
  const fwBytes = new Uint8Array(128).fill(0x55);
  const dummy = await validateUfwFirmware("std.ufw", fwBytes);

  const makeAuthFakeDevice = ({ id, name, rawInfo }) => {
    // Helper returning a fake BLE device only used when mocking connectBleDevice in post-reboot / selector tests
    return { id, name, rawInfo, gatt: { connected: false, async connect() { throw new Error("not used directly"); } } };
  };
  void makeAuthFakeDevice;

  // 1. Addressless Loader -> even when operator confirms isolation before write AND at readback chooser,
  //    selecting a device (e.g. neighbor AA:BB:CC:DD:EE:99 with same VID/PID & target version 1.3.0.2)
  //    MUST stay pending_manual_target_verification (autoPassed=false, sameBoardProof=null), NEVER verified_complete!
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    ota.registerApprovedManifest(
      {
        sha256: dummy.sha256,
        product: "NTN-AC6323A",
        expectedVersion: "1.3.0.2",
        expectedVersionCode: 0x1302
      },
      { trustedReleaseChannel: true, releaseChannelId: "v1.3-official" }
    );
    await ota.importFirmwareFile("std.ufw", fwBytes);
    ota.authVerified = true;
    ota.protocolReady = true;
    ota.isMandatoryLoader = true;
    ota.activeDeviceId = "loader-no-addr";
    ota.deviceInfo = {
      deviceId: "loader-no-addr",
      deviceName: "NTN-Loader",
      versionName: "RECOVERY_LOADER",
      versionCode: 0,
      versionKnown: false,
      displayVersion: "RECOVERY_LOADER",
      edrAddr: "",
      bleAddr: "",
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: true
    };
    ota.otaWrapper.startOTA = (_dev, _cfg, cb) => {
      cb.onStartOTA();
      cb.onReadData(0, 64);
      cb.onStopOTA();
    };
    await ota.startUpgrade({ confirmAmbiguousLoader: async () => true });

    const pendingRes = ota.verifyPostRebootReadback(
      "Neighbor-Board",
      {
        isMandatoryUpgrade: false,
        versionName: "1.3.0.2",
        versionCode: 0x1302,
        edrAddr: "AA:BB:CC:DD:EE:99",
        bleAddr: "",
        vid: 2,
        pid: 148
      },
      { readbackIsolationConfirmed: true }
    );
    assert.equal(ota.phase, "pending_manual_target_verification");
    assert.equal(pendingRes.verdict, "pending_manual_verification");
    assert.equal(pendingRes.autoPassed, false);
    assert.equal(pendingRes.sameBoardProof, null);
    assert.equal(pendingRes.readbackIsolationConfirmed, true);
    const report = ota.exportEvidenceReport();
    assert.equal(report.verdict, "pending_manual_verification");
    assert.equal(report.events.some(e => e.step === "post_reboot_version_verified"), false);
    assert.equal(report.events.some(e => e.step === "post_reboot_pending_manual_verification"), true);
    await ota.disconnectGatt("test_done");
  }

  // 2. Placeholder MACs (all-00 and all-FF) MUST be treated as missing while preserving raw fields for diagnosis
  for (const placeholder of ["00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF"]) {
    const corr = evaluateTargetCorrelation({
      baseline: { edrAddr: placeholder, bleAddr: placeholder },
      candidate: { edrAddr: placeholder, bleAddr: placeholder },
      mode: "post_reboot"
    });
    assert.equal(corr.status, "ambiguous", `占位地址 ${placeholder} 不得判定 matched`);
    assert.equal(corr.sameBoardProof, null);
    assert.equal(corr.candidateEdr, "");
    assert.equal(corr.candidateBle, "");
    assert.ok(corr.placeholderFields.includes("baseline.edrAddr"));
    assert.ok(corr.placeholderFields.includes("candidate.edrAddr"));

    // Starting OTA from all-00/all-FF Loader + reading back normal board -> must stay pending_manual_target_verification
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    await ota.importFirmwareFile("std.ufw", fwBytes, {
      sha256: dummy.sha256,
      product: "NTN-AC6323A",
      expectedVersion: "1.3.0.2",
      expectedVersionCode: 0x1302
    });
    ota.authVerified = true;
    ota.protocolReady = true;
    ota.isMandatoryLoader = true;
    ota.activeDeviceId = "placeholder-loader";
    ota.deviceInfo = {
      deviceId: "placeholder-loader",
      deviceName: "NTN-Loader",
      edrAddr: placeholder,
      bleAddr: placeholder,
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: true
    };
    ota.otaWrapper.startOTA = (_dev, _cfg, cb) => {
      cb.onStartOTA();
      cb.onReadData(0, 32);
      cb.onStopOTA();
    };
    await ota.startUpgrade({ confirmAmbiguousLoader: async () => true });
    assert.equal(ota.targetBaseline.edrAddr, "");
    assert.equal(ota.targetBaseline.rawEdrAddr, placeholder, "诊断记录需保留原始占位地址");

    const v = ota.verifyPostRebootReadback("Board-X", {
      isMandatoryUpgrade: false,
      versionName: "1.3.0.2",
      versionCode: 0x1302,
      edrAddr: placeholder,
      bleAddr: "",
      vid: 2,
      pid: 148
    });
    assert.equal(ota.phase, "pending_manual_target_verification");
    assert.equal(v.autoPassed, false);
    assert.equal(v.rawEdrAddr, placeholder);
    await ota.disconnectGatt("test_done");
  }

  // 3. Machine-correlated right board writes explicit sameBoardProof and passes verified_complete
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    ota.registerApprovedManifest(
      {
        sha256: dummy.sha256,
        product: "NTN-AC6323A",
        expectedVersion: "1.3.0.2",
        expectedVersionCode: 0x1302
      },
      { trustedReleaseChannel: true, releaseChannelId: "v1.3-official" }
    );
    await ota.importFirmwareFile("std.ufw", fwBytes);
    ota.authVerified = true;
    ota.protocolReady = true;
    ota.activeDeviceId = "right-board";
    ota.deviceInfo = {
      deviceId: "right-board",
      deviceName: "NTN-Right",
      versionName: "1.3.0.0",
      versionCode: 0x1300,
      edrAddr: "A0:AE:AE:27:66:F0",
      bleAddr: "A0:AE:AE:27:66:F0",
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: false
    };
    ota.otaWrapper.startOTA = (_dev, _cfg, cb) => {
      cb.onStartOTA();
      cb.onReadData(0, 64);
      cb.onStopOTA();
    };
    await ota.startUpgrade();
    const res = ota.verifyPostRebootReadback("NTN-Right", {
      isMandatoryUpgrade: false,
      versionName: "1.3.0.2",
      versionCode: 0x1302,
      edrAddr: "A0:AE:AE:27:66:F0",
      bleAddr: "A0:AE:AE:27:66:F0",
      vid: 2,
      pid: 148
    });
    assert.equal(ota.phase, "verified_complete");
    assert.equal(res.verdict, "upgrade_verified");
    assert.equal(res.autoPassed, true);
    assert.deepEqual(res.sameBoardProof, {
      rule: "edr_exact",
      baselineField: "edrAddr",
      baselineValue: "A0:AE:AE:27:66:F0",
      candidateField: "edrAddr",
      candidateValue: "A0:AE:AE:27:66:F0"
    });
    await ota.disconnectGatt("test_done");
  }

  // 4. Rejecting readback isolation confirmation during forPostRebootVerify aborts with verify_target_unknown
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    ota.registerApprovedManifest(
      {
        sha256: dummy.sha256,
        product: "NTN-AC6323A",
        expectedVersion: "1.3.0.2",
        expectedVersionCode: 0x1302
      },
      { trustedReleaseChannel: true, releaseChannelId: "v1.3-official" }
    );
    await ota.importFirmwareFile("std.ufw", fwBytes);
    ota.activeRound = {
      roundId: "r-readback-decline",
      sdkCompleted: true,
      baseline: { edrAddr: "", bleAddr: "", startedFromLoader: true },
      lockedFirmware: { name: "std.ufw", sha256: dummy.sha256, expectedVersion: "1.3.0.2", expectedVersionCode: 0x1302, approved: false, metadataSource: "user_imported_manifest" },
      loaderCorrelations: [],
      transportStats: { packetsSent: 1, bytesSent: 32, retries: 0, fallback20BTriggers: 0, writeTimeouts: 0, writeErrors: 0, peakInFlightCount: 1 }
    };
    ota.performGattAuthAndInit = async () => ({
      deviceId: "rb-1",
      deviceName: "Neighbor-Board",
      versionName: "1.3.0.2",
      rawVersionName: "1.3.0.2",
      versionCode: 0x1302,
      versionKnown: true,
      displayVersion: "1.3.0.2",
      edrAddr: "AA:BB:CC:DD:EE:99",
      bleAddr: "",
      rawEdrAddr: "AA:BB:CC:DD:EE:99",
      rawBleAddr: "",
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: false
    });
    let readbackConfirmCalls = 0;
    await assert.rejects(
      ota.connectBleDevice(
        { id: "rb-1", name: "Neighbor-Board", gatt: { connected: true, disconnect() {} } },
        {
          forPostRebootVerify: true,
          confirmAmbiguousReadback: async () => {
            readbackConfirmCalls += 1;
            return false;
          }
        }
      ),
      /未确认回读期间单目标物理隔离/
    );
    assert.equal(readbackConfirmCalls, 1);
    assert.equal(ota.phase, "verify_target_unknown");
    assert.equal(ota.exportEvidenceReport().verdict, "failed_readback_isolation_declined");
  }
});

test("[V1.3 复审验收 2] 清单导入原子提交、防覆盖内置 1.3.0.2、重复哈希拦截、导入顺序与受控渠道区分", async () => {
  const builtinStdHash = "4f991a7be79cbbe2826bcd2b2bc576af556b7247f009ddc93a1cb78098eb906e";
  const pkgABytes = new Uint8Array(96).fill(0x6a);
  const pkgADummy = await validateUfwFirmware("pkgA.ufw", pkgABytes);
  const pkgBBytes = new Uint8Array(96).fill(0x6b);
  const pkgBDummy = await validateUfwFirmware("pkgB.ufw", pkgBBytes);

  // 1. Valid entry #1 (trying to overwrite builtin OR declaring pkgA) + Invalid entry #2 ("bad") -> ZERO mutation on catalog, firmware, AND completed prior round!
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    // Pre-populate a completed prior round + loaded pkgA (version 2.0.0.1)
    ota.registerApprovedManifest({
      sha256: pkgADummy.sha256,
      product: "NTN-AC6323A",
      expectedVersion: "2.0.0.1",
      expectedVersionCode: 0x2001
    });
    await ota.importFirmwareFile("pkgA.ufw", pkgABytes);
    ota.activeRound = {
      roundId: "completed-round-keep",
      sdkCompleted: true,
      baseline: { edrAddr: "AA:BB:CC:DD:EE:01" },
      lockedFirmware: { name: "pkgA.ufw", sha256: pkgADummy.sha256, expectedVersion: "2.0.0.1", expectedVersionCode: 0x2001 },
      verdict: "upgrade_verified",
      verification: { verdict: "upgrade_verified" },
      loaderCorrelations: [],
      transportStats: { packetsSent: 1, bytesSent: 20, retries: 0, fallback20BTriggers: 0, writeTimeouts: 0, writeErrors: 0, peakInFlightCount: 1 }
    };

    // Valid pkgB update + invalid entry -> throws and rolls back completely
    assert.throws(() => {
      ota.registerApprovedManifest({
        packages: [
          { sha256: pkgADummy.sha256, product: "NTN-AC6323A", expectedVersion: "9.9.9.9", expectedVersionCode: 0x9999 },
          { sha256: "bad", product: "NTN-AC6323A", expectedVersion: "1.0.0.0" }
        ]
      });
    }, /64 位十六进制/);
    assert.equal(ota.firmware.expectedVersion, "2.0.0.1", "失败导入后当前选包预期版本不得变化");
    assert.equal(ota.activeRound.roundId, "completed-round-keep", "失败导入不得破坏已有轮次记录");
    assert.equal(ota.activeRound.verdict, "upgrade_verified");

    // Attempt to overwrite builtin 1.3.0.2 even in a single-item untrusted manifest -> rejected & builtin stays 1.3.0.2!
    assert.throws(() => {
      ota.registerApprovedManifest({
        packages: [
          { sha256: builtinStdHash, product: "NTN-AC6323A", expectedVersion: "9.9.9.9", expectedVersionCode: 0x9999 },
          { sha256: "not-hex", product: "NTN-AC6323A", expectedVersion: "1.0.0.0" }
        ]
      });
    });
    assert.throws(() => {
      ota.registerApprovedManifest({
        sha256: builtinStdHash,
        product: "NTN-AC6323A",
        expectedVersion: "9.9.9.9",
        expectedVersionCode: 0x9999
      });
    }, /内置批准基准/);

    const resolvedBuiltin = resolveFirmwareReleaseMetadata(builtinStdHash, null, ota.customApprovedCatalog, ota.confirmedReleaseCatalog);
    assert.equal(resolvedBuiltin.approved, true);
    assert.equal(resolvedBuiltin.expectedVersion, "1.3.0.2");
    assert.equal(resolvedBuiltin.metadataSource, "builtin_release_catalog");
  }

  // 2. Duplicate hashes within a single manifest -> rejected atomically with zero writes
  {
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    assert.throws(() => {
      ota.registerApprovedManifest({
        packages: [
          { sha256: pkgBDummy.sha256, product: "NTN-AC6323A", expectedVersion: "2.0.0.2" },
          { sha256: pkgBDummy.sha256.toUpperCase(), product: "NTN-AC6323A", expectedVersion: "2.0.0.3" }
        ]
      });
    }, /重复的 SHA-256/);
    assert.equal(ota.customApprovedCatalog.size, 0);
  }

  // 3. Ordering parity (select .ufw first then import manifest vs import manifest first then select .ufw)
  //    AND ordinary manifest (approved:false, user_imported_manifest) vs confirmed release channel (approved:true)
  {
    const otaOrder1 = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    const fw1 = await otaOrder1.importFirmwareFile("pkgB.ufw", pkgBBytes);
    assert.equal(fw1.metadataBound, false);
    otaOrder1.registerApprovedManifest({
      sha256: pkgBDummy.sha256,
      product: "NTN-AC6323A",
      expectedVersion: "2.0.0.2",
      expectedVersionCode: 0x2002
    });
    assert.equal(otaOrder1.firmware.metadataBound, true);
    assert.equal(otaOrder1.firmware.approved, false);
    assert.equal(otaOrder1.firmware.metadataSource, "user_imported_manifest");
    assert.equal(otaOrder1.firmware.expectedVersion, "2.0.0.2");

    const otaOrder2 = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    otaOrder2.registerApprovedManifest(
      {
        sha256: pkgBDummy.sha256,
        product: "NTN-AC6323A",
        expectedVersion: "2.0.0.2",
        expectedVersionCode: 0x2002
      },
      { trustedReleaseChannel: true, releaseChannelId: "youyoutech-qa-20261215" }
    );
    const fw2 = await otaOrder2.importFirmwareFile("pkgB.ufw", pkgBBytes);
    assert.equal(fw2.metadataBound, true);
    assert.equal(fw2.approved, true);
    assert.equal(fw2.metadataSource, "confirmed_release_channel:youyoutech-qa-20261215");
    assert.equal(fw2.expectedVersion, "2.0.0.2");
  }
});

test("[V1.3 S3-1/S3-4 补验] BLE/SPP 选择器打开期间双向抢占零写与启动确认弹窗期间换包拦截", async () => {
  // 1. While BLE requestDevice() chooser is open:
  //    a) btPageController.isBusy() is TRUE so Wired console cannot transmit (0 writes);
  //    b) If Wired became busy before requestDevice() resolves, gatt.connect() is NOT called (0 BLE attempts).
  {
    const { doc } = makeMockDom();
    let wiredBusyFlag = false;
    let resolveChooser;
    let gattConnectCalls = 0;

    const fakeBleDevice = {
      id: "ble-race-1",
      name: "NTN-Race",
      gatt: {
        connected: false,
        async connect() {
          gattConnectCalls += 1;
          throw new Error("must not connect when conflicted");
        }
      }
    };

    const ble = new BtBleOtaController({
      bluetoothApi: {
        requestDevice: () => new Promise(resolve => { resolveChooser = resolve; })
      },
      assertNoExternalConflict: () => {
        if (wiredBusyFlag) throw new Error("有线串口占用冲突");
      }
    });
    const page = new BluetoothPageController({
      doc,
      win: { location: { origin: "http://127.0.0.1:8765" } },
      bleOta: ble,
      isWiredBusy: () => wiredBusyFlag
    }).mount();

    const pendingSelect = ble.selectAndConnect();
    await Promise.resolve();
    assert.equal(ble.selectingDevice, true);
    assert.equal(page.isBusy(), true, "BLE 选择器打开期间 btPageController.isBusy() 必须为 true 以阻断有线");

    wiredBusyFlag = true;
    resolveChooser(fakeBleDevice);
    await assert.rejects(pendingSelect, /冲突/);
    assert.equal(gattConnectCalls, 0, "选择器返回发现有线占用后不得调用 gatt.connect()");
    assert.equal(ble.selectingDevice, false);
  }

  // 2. While SPP requestPort() chooser is open and wired becomes busy -> port.open() is NOT called (0 writes)
  {
    let wiredBusyFlag = false;
    let resolvePort;
    const sppPort = makeFakeSerialPort({ info: { bluetoothServiceClassId: STANDARD_SPP_UUID } });
    const spp = new BtSppClient({
      serialApi: { requestPort: () => new Promise(resolve => { resolvePort = resolve; }) },
      assertNoExternalConflict: () => {
        if (wiredBusyFlag) throw new Error("有线冲突");
      }
    });
    const pendingSpp = spp.connectStandardSpp();
    await Promise.resolve();
    assert.equal(spp.isBusy(), true, "SPP 选择器打开期间 spp.isBusy() 必须为 true");
    wiredBusyFlag = true;
    resolvePort(sppPort);
    await assert.rejects(pendingSpp, /有线冲突/);
    assert.equal(sppPort.openCalls, 0, "SPP 选择器返回发现有线占用后不得打开端口");
    assert.equal(sppPort.writtenChunks.length, 0);
  }

  // 3. During start confirmDialog window: file/manifest inputs are disabled AND if another package is slipped in before confirm resolves, startUpgrade aborts with 0 startOTA!
  {
    const { doc, makeEl } = makeMockDom();
    const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
    let startOtaCalls = 0;
    ota.otaWrapper.startOTA = () => { startOtaCalls += 1; };
    await ota.importFirmwareFile("A.ufw", new Uint8Array(64).fill(0x1a));
    ota.authVerified = true;
    ota.protocolReady = true;
    ota.activeDeviceId = "dev-confirm-race";
    ota.deviceInfo = {
      deviceId: "dev-confirm-race",
      deviceName: "NTN-Confirm",
      versionName: "1.3.0.0",
      versionCode: 0x1300,
      edrAddr: "AA:BB:CC:DD:EE:01",
      bleAddr: "",
      vid: 2,
      pid: 148,
      isMandatoryUpgrade: false
    };

    let resolveConfirm;
    let alertText = "";
    const page = new BluetoothPageController({
      doc,
      win: { location: { origin: "http://127.0.0.1:8765" } },
      bleOta: ota,
      confirmDialog: () => new Promise(resolve => { resolveConfirm = resolve; }),
      alertDialog: msg => { alertText = msg; }
    }).mount();
    page.syncControls();
    assert.equal(makeEl("btBleStartBtn").disabled, false);

    const clickPromise = makeEl("btBleStartBtn").handlers.click();
    await Promise.resolve();
    assert.equal(makeEl("btBleFileInput").disabled, true, "确认弹窗期间必须锁定选包控件");
    assert.equal(makeEl("btBleManifestInput").disabled, true, "确认弹窗期间必须锁定清单导入控件");
    assert.equal(page.isBusy(), true);

    // Slip a different file in bypassing UI disabled guard
    await ota.importFirmwareFile("B.ufw", new Uint8Array(64).fill(0x2b));
    resolveConfirm(true);
    await clickPromise;
    assert.equal(startOtaCalls, 0, "确认窗口期间若固件包发生变化不得启动 startOTA");
    assert.match(makeEl("btBleStatus").textContent, /已更换或重选/);
    void alertText;
    await ota.disconnectGatt("test_done");
  }
});

test("[V1.4 复审验收] 本地清单 approved=false 降级为来源待确认、不可自动通过，且批准包转本地清单不串用通过状态", async () => {
  const { doc, makeEl } = makeMockDom();
  const ota = new BtBleOtaController({ bluetoothApi: { requestDevice: async () => null } });
  const page = new BluetoothPageController({
    doc,
    win: { location: { origin: "http://127.0.0.1:8765" } },
    bleOta: ota
  }).mount();

  const officialBytes = new Uint8Array(128).fill(0x55);
  const officialMeta = await validateUfwFirmware("official.ufw", officialBytes);
  ota.registerApprovedManifest(
    {
      sha256: officialMeta.sha256,
      product: "NTN-AC6323A",
      expectedVersion: "1.3.0.2",
      expectedVersionCode: 0x1302
    },
    { trustedReleaseChannel: true, releaseChannelId: "release-official" }
  );

  const localBytes = new Uint8Array(128).fill(0x66);
  const localMeta = await validateUfwFirmware("local-exp.ufw", localBytes);
  const localManifest = {
    sha256: localMeta.sha256,
    product: "NTN-AC6323A",
    expectedVersion: "1.3.0.2",
    expectedVersionCode: 0x1302
  };
  ota.registerApprovedManifest(localManifest); // approved=false, user_imported_manifest

  ota.otaWrapper.startOTA = (_dev, _cfg, cb) => {
    cb.onStartOTA();
    cb.onReadData(0, 64);
    cb.onStopOTA();
  };

  // Round 1: Approved channel package -> verified_complete, autoPassed=true
  await ota.importFirmwareFile("official.ufw", officialBytes);
  ota.authVerified = true;
  ota.protocolReady = true;
  ota.activeDeviceId = "board-1";
  ota.deviceInfo = {
    deviceId: "board-1",
    deviceName: "NTN-Terminal-862",
    versionName: "1.3.0.0",
    rawVersionName: "1.3.0.0",
    versionCode: 0x1300,
    versionKnown: true,
    displayVersion: "1.3.0.0",
    edrAddr: "A0:AE:AE:27:66:F0",
    bleAddr: "A0:AE:AE:27:66:F0",
    vid: 2,
    pid: 148,
    isMandatoryUpgrade: false
  };
  await ota.startUpgrade();
  const r1 = ota.verifyPostRebootReadback("NTN-Terminal-862", {
    isMandatoryUpgrade: false,
    versionName: "1.3.0.2",
    versionCode: 0x1302,
    edrAddr: "A0:AE:AE:27:66:F0",
    bleAddr: "A0:AE:AE:27:66:F0",
    vid: 2,
    pid: 148
  });
  assert.equal(ota.phase, "verified_complete");
  assert.equal(r1.autoPassed, true);
  assert.equal(r1.packageApproved, true);
  assert.match(makeEl("btBleBadge").textContent, /BLE 升级已验证/);
  assert.equal(makeEl("btMileVerifyCard").classList.contains("done"), true);

  // Round 2: Switch to local JSON manifest (approved=false, user_imported_manifest) ->
  // MUST NOT auto-pass; UI & evidence MUST report "发布来源待确认" and autoPassed=false!
  await ota.importFirmwareFile("local-exp.ufw", localBytes);
  ota.authVerified = true;
  ota.protocolReady = true;
  ota.activeDeviceId = "board-1";
  ota.deviceInfo = {
    deviceId: "board-1",
    deviceName: "NTN-Terminal-862",
    versionName: "1.3.0.0",
    rawVersionName: "1.3.0.0",
    versionCode: 0x1300,
    versionKnown: true,
    displayVersion: "1.3.0.0",
    edrAddr: "A0:AE:AE:27:66:F0",
    bleAddr: "A0:AE:AE:27:66:F0",
    vid: 2,
    pid: 148,
    isMandatoryUpgrade: false
  };
  await ota.startUpgrade();
  const r2 = ota.verifyPostRebootReadback("NTN-Terminal-862", {
    isMandatoryUpgrade: false,
    versionName: "1.3.0.2",
    versionCode: 0x1302,
    edrAddr: "A0:AE:AE:27:66:F0",
    bleAddr: "A0:AE:AE:27:66:F0",
    vid: 2,
    pid: 148
  });
  assert.equal(ota.phase, "verified_unapproved_source");
  assert.equal(r2.verdict, "version_matched_unapproved_source");
  assert.equal(r2.autoPassed, false);
  assert.equal(r2.packageApproved, false);
  assert.equal(r2.metadataSource, "user_imported_manifest");
  assert.equal(r2.firmwareSha256, localMeta.sha256);
  assert.equal(r2.expectedVersion, "1.3.0.2");
  assert.match(makeEl("btBleBadge").textContent, /发布来源待确认/);
  assert.equal(makeEl("btMileVerifyCard").classList.contains("done"), false);
  assert.match(makeEl("btMileVerifyVal").textContent, /身份与声明版本.*发布来源待确认/);

  const exported = ota.exportEvidenceReport();
  assert.equal(exported.verdict, "version_matched_unapproved_source");
  assert.equal(exported.verification.autoPassed, false);
  assert.equal(exported.verification.packageApproved, false);
  assert.equal(exported.verification.metadataSource, "user_imported_manifest");
  assert.equal(exported.verification.firmwareSha256, localMeta.sha256);
  void page;
  await ota.disconnectGatt("test_done");
});

test("[V1.4 新需求] 无串口禁止自动选择、串口设备名称高亮标识、单板自动匹配与多板列表人工改选其他 NTN 蓝牙", async () => {
  // 1. Pure matching rules
  assert.equal(
    wiredMatchesBleCandidate(
      { connected: true, appliedName: "NTN-Terminal-862130042600001", mac: "A0:AE:AE:27:66:F0" },
      { name: "NTN-Terminal-862", mac: "A0:AE:AE:27:66:F0" }
    ).matched,
    true
  );
  assert.equal(
    wiredMatchesBleCandidate(
      { connected: true, appliedName: "NTN-Terminal-862130042600001", mac: "A0:AE:AE:27:66:F0" },
      { name: "NTN-Terminal-862", mac: "AA:BB:CC:DD:EE:99" }
    ).matched,
    false,
    "MAC 不一致时即使同前缀名称也不得误判为串口对应蓝牙"
  );
  assert.deepEqual(buildBleRequestFiltersForCandidate({ name: "NTN-Terminal-999" }), {
    filters: [{ name: "NTN-Terminal-999" }],
    optionalServices: [BLE_RCSP_SERVICE]
  });

  // 2. Without wired serial -> cannot auto-select even when only 1 NTN device is nearby
  const noWiredEval = evaluateBleCandidateSelection({
    wiredSerial: { connected: false, appliedName: "", mac: "" },
    candidates: [{ candidateKey: "A0:AE:AE:27:66:F0", name: "NTN-Terminal-862", mac: "A0:AE:AE:27:66:F0", rssi: -62 }]
  });
  assert.equal(noWiredEval.canAutoSelect, false);
  assert.equal(noWiredEval.reason, "no_wired_serial");
  assert.equal(noWiredEval.requiresUserConfirmation, true);

  // 3. A sole live address match is suggested and requires a click to connect.
  const mockWiredGatt = { connected: true, async connect() { throw new Error("mock_connect_reached"); } };
  const fakeBleDevWired = { id: "id-wired", name: "NTN-Terminal-862", gatt: mockWiredGatt };
  const fakeBleDevOther = { id: "id-other", name: "NTN-Terminal-999", gatt: { connected: true, disconnect() {} } };

  let scanMode = "single_wired";
  let connectedDevices = [];
  let requestedFilters = [];

  const ota = new BtBleOtaController({
    bluetoothApi: {
      getDevices: async () => (scanMode === "single_wired" ? [fakeBleDevWired] : [fakeBleDevWired, fakeBleDevOther]),
      requestDevice: async filters => {
        requestedFilters.push(filters);
        return fakeBleDevOther;
      }
    }
  });
  ota.scanNearbyBleDevices = async () => {
    const devs = scanMode === "single_wired"
      ? [{
        candidateKey: "A0:AE:AE:27:66:F0",
        name: "NTN-Terminal-862",
        classicName: "NTN-Terminal-862130042600001",
        mac: "A0:AE:AE:27:66:F0",
        rssi: -58,
        hasBleAdv: true,
        browserAuthorized: true,
        bleDevice: fakeBleDevWired
      }]
      : [
        {
          candidateKey: "A0:AE:AE:27:66:F0",
          name: "NTN-Terminal-862",
          classicName: "NTN-Terminal-862130042600001",
          mac: "A0:AE:AE:27:66:F0",
          rssi: -58,
          hasBleAdv: true,
          browserAuthorized: true,
          bleDevice: fakeBleDevWired
        },
        {
          candidateKey: "B0:11:22:33:44:55",
          name: "NTN-Terminal-999",
          classicName: "NTN-Terminal-999000000000001",
          mac: "B0:11:22:33:44:55",
          rssi: -64,
          browserAuthorized: false,
          bleDevice: null
        }
      ];
    return { hostSupported: true, hostError: "", durationMs: 1200, devices: devs };
  };
  ota.connectBleDevice = async dev => {
    connectedDevices.push(dev.name);
    ota.activeDeviceId = dev.id;
    ota.deviceInfo = { deviceId: dev.id, deviceName: dev.name, edrAddr: dev === fakeBleDevWired ? "A0:AE:AE:27:66:F0" : "B0:11:22:33:44:55" };
    return ota.deviceInfo;
  };

  const { doc, makeEl } = makeMockDom();
  const page = new BluetoothPageController({
    doc,
    win: { location: { origin: "http://127.0.0.1:8765" } },
    bleOta: ota
  }).mount();

  // Without wired serial connected: scan renders list & refuses auto-connect!
  await page.scanAndMatchNearbyBle();
  assert.equal(connectedDevices.length, 0, "无串口线连接时不得自动连接任何蓝牙");
  assert.match(makeEl("btBleWiredBanner").textContent, /未连接/);
  assert.equal(makeEl("btBleCandidateListWrap").hidden, false);

  // Connect wired serial context -> banner highlights wired device BT name & MAC
  page.setWiredSerialContext({
    connected: true,
    portLabel: "VID:067B PID:23A3",
    baudRate: 115200,
    appliedName: "NTN-Terminal-862130042600001",
    mac: "A0:AE:AE:27:66:F0",
    terminalSn: "SN001"
  });
  assert.match(makeEl("btBleWiredBanner").textContent, /NTN-Terminal-862130042600001/);
  assert.match(makeEl("btBleWiredBanner").textContent, /A0:AE:AE:27:66:F0/);

  // Single wired match -> suggests the row without initiating GATT.
  await page.scanAndMatchNearbyBle();
  assert.equal(page.selectedCandidateKey, "A0:AE:AE:27:66:F0");
  assert.equal(connectedDevices.length, 0);
  await page.connectSelectedCandidate();
  assert.deepEqual(connectedDevices, ["NTN-Terminal-862"]);
  assert.equal(page.confirmedTargetSelection.isWiredMatch, true);
  assert.equal(page.confirmedTargetSelection.mode, "operator_confirmed_wired_match");

  // Multi-device scan -> MUST NOT auto-connect; displays wired device tag + other device, lets operator pick other device!
  scanMode = "multi";
  connectedDevices = [];
  await page.scanAndMatchNearbyBle();
  assert.equal(connectedDevices.length, 0, "发现其他 NTN 蓝牙时必须停留在列表等待人工确认，禁止直接自动连接");
  assert.match(makeEl("btBleScanSummary").textContent, /NTN-Terminal-862130042600001/);
  assert.match(makeEl("btBleCandidateList").innerHTML, /★ 电脑连接设备的蓝牙（NTN-Terminal-862130042600001）/);
  assert.match(makeEl("btBleCandidateList").innerHTML, /其他Ntn蓝牙/);
  assert.equal(page.selectedCandidateKey, "");

  // Operator switches radio choice to the OTHER NTN Bluetooth (wired board does NOT need upgrade)
  page.selectCandidateKey("B0:11:22:33:44:55");
  page.currentSppMac = "A0:AE:AE:27:66:F0";
  await page.connectSelectedCandidate();
  assert.deepEqual(connectedDevices, ["NTN-Terminal-999"]);
  assert.equal(requestedFilters.length, 1);
  assert.deepEqual(requestedFilters[0].filters, [{ name: "NTN-Terminal-999" }]);
  assert.equal(page.confirmedTargetSelection.isOtherNtnDevice, true);
  assert.equal(page.confirmedTargetSelection.wiredDisplayName, "NTN-Terminal-862130042600001");
  assert.equal(page.getExpectedBleTargetMac(), "", "显式选定 B 后，A 的 SPP 地址不能覆盖 BLE 目标");

  // Unplug wired serial -> wired banner resets & no longer matches wired device
  page.setWiredSerialContext({ connected: false });
  assert.match(makeEl("btBleWiredBanner").textContent, /未连接/);
  assert.equal(page.bleSelectionEval.canAutoSelect, false);
  assert.equal(page.selectedCandidateKey, "");
});

test("BLE scan does not join same-name permissions and rejects a different address before OTA is ready", async () => {
  const chosenMac = "A0:AE:AE:27:66:F0";
  const otherMac = "A0:AE:AE:27:66:F1";
  const name = "NTN-Terminal";
  const sameNameDevice = { id: "same-name-B", name, gatt: {} };
  const ota = new BtBleOtaController({
    bluetoothApi: {
      getDevices: async () => [sameNameDevice],
      requestDevice: async () => sameNameDevice
    }
  });
  const scan = await ota.scanNearbyBleDevices({
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ supported: true, devices: [{ name, mac: chosenMac, hasBleAdv: true }] })
    })
  });
  assert.equal(scan.devices.length, 1);
  const [candidate] = scan.devices;
  assert.equal(candidate.browserAuthorized, false);
  assert.equal(candidate.bleDevice, null);
  assert.equal(wiredMatchesBleCandidate({ connected: true, appliedName: name }, candidate).matched, false);

  ota.otaWrapper.onRcspInitSuccess = () => {};
  ota.performGattAuthAndInit = async () => ({ edrAddr: otherMac, bleAddr: "", displayVersion: "1.3.0.2" });
  await assert.rejects(ota.selectAndConnect({ candidate }), /回读地址无法核对/);
  assert.equal(ota.protocolReady, false);
  assert.equal(ota.canStartUpgrade(), false);

  ota.performGattAuthAndInit = async () => ({ edrAddr: otherMac, bleAddr: chosenMac, displayVersion: "1.3.0.2" });
  const info = await ota.selectAndConnect({ candidate });
  assert.equal(info.bleAddr, chosenMac);
  assert.equal(ota.protocolReady, true);
  await ota.disconnectGatt("manual");
});

test("unnamed BLE advertisements use only exact-address serial and authenticated names", async () => {
  const mac = "A0:AE:AE:27:66:F0";
  const neighbor = "A0:AE:AE:27:66:F1";
  const device = { id: "confirmed-device", name: "NTN-Terminal-862", gatt: { connected: true } };
  const ota = new BtBleOtaController({ bluetoothApi: {
    getDevices: async () => [device],
    requestDevice: async () => assert.fail("An already authenticated target needs no second chooser")
  } });
  ota.deviceInfo = { deviceId: device.id, deviceName: device.name, bleAddr: mac, versionName: "1.3.0.3" };
  ota.protocolReady = true;
  ota.authVerified = true;
  ota.activeDeviceId = device.id;
  ota.activeDevice = device;
  ota.gattServer = device.gatt;
  const scan = await ota.scanNearbyBleDevices({ fetchFn: async () => ({
    ok: true, json: async () => ({ supported: true, devices: [
      { mac, hasBleAdv: true }, { mac: neighbor, hasBleAdv: true }
    ] })
  }) });
  assert.equal(scan.devices.length, 2);
  assert.equal(scan.devices[0].authenticatedName, device.name);
  assert.equal(scan.devices[1].authenticatedName, undefined);

  const { doc, makeEl } = makeMockDom();
  const page = new BluetoothPageController({ doc, bleOta: ota }).mount();
  page.bleScanCandidates = scan.devices;
  page.setWiredSerialContext({ connected: false });
  const list = makeEl("btBleCandidateList");
  assert.match(list.innerHTML, /NTN-Terminal-862<\/strong>/);
  assert.match(list.innerHTML, /未广播名称<\/strong>/);
  assert.equal(page.selectedCandidateKey, "");

  page.setWiredSerialContext({ connected: true, appliedName: "NTN-Terminal-862130042600001", mac });
  assert.match(list.innerHTML, /NTN-Terminal-862130042600001<\/strong>/);
  assert.equal(page.selectedCandidateKey, "");
  page.selectCandidateKey(mac);
  const verified = await page.connectSelectedCandidate();
  assert.equal(verified.deviceId, device.id);
  assert.equal(page.confirmedTargetSelection.mode, "operator_confirmed_wired_match");

  ota.bluetoothApi.getDevices = async () => [];
  const noAdvertisements = await ota.scanNearbyBleDevices({ fetchFn: null });
  assert.equal(noAdvertisements.devices.length, 1);
  assert.equal(noAdvertisements.devices[0].mac, mac);
  assert.equal(noAdvertisements.devices[0].hasBleAdv, false);
});

test("[V1.4 实机防呆] 100% 写完后重连失败保持 awaiting_post_reboot_verify 且保留重连核验按钮", async () => {
  const { doc, makeEl } = makeMockDom();
  const staleHandle = {
    id: "loader-handle",
    name: "NTN-Terminal-",
    gatt: {
      connected: false,
      async connect() {
        throw new Error("Connection Error: Connection attempt failed.");
      }
    }
  };
  const ota = new BtBleOtaController({
    bluetoothApi: {
      requestDevice: async () => staleHandle,
      getDevices: async () => [staleHandle]
    }
  });
  const page = new BluetoothPageController({
    doc,
    win: { location: { origin: "http://127.0.0.1:8765" } },
    bleOta: ota
  }).mount();

  ota.activeRound = {
    roundId: "r-post-retry",
    sdkCompleted: true,
    baseline: { edrAddr: "A0:AE:AE:27:66:F0", bleAddr: "A0:AE:AE:27:66:F0", initialVersion: "1.3.0.3", initialVersionCode: 0x1303 },
    lockedFirmware: { name: "ntn_package.ufw", sha256: "1".repeat(64), expectedVersion: "1.3.0.2", expectedVersionCode: 0x1302, approved: false, metadataSource: "user_imported_manifest" },
    loaderCorrelations: [],
    verification: null,
    transportStats: { packetsSent: 10, bytesSent: 1000, retries: 0, fallback20BTriggers: 0, writeTimeouts: 0, writeErrors: 0, peakInFlightCount: 1 }
  };
  ota.setPhase("awaiting_post_reboot_verify", "固件刷写完成并已向蓝牙芯片发送重启命令！", { progress: 100 });
  assert.equal(makeEl("btBlePostVerifyBtn").hidden, false);

  await assert.rejects(ota.selectAndConnect({ forPostRebootVerify: true }), /Connection attempt failed/);
  assert.equal(ota.phase, "awaiting_post_reboot_verify", "重连握手失败不得覆盖为 error 导致丢失待重连核验状态");
  assert.equal(makeEl("btBlePostVerifyBtn").hidden, false, "重连失败后【升级后重连核验新版本】按钮必须保持可见");
  assert.notEqual(makeEl("btBleBadge").className, "bt-pill error");
  assert.ok(ota.activeRound?.sdkCompleted, "sdkCompleted 标志不得被清零");

  // Even if operator clicks btBleConnectBtn during awaiting_post_reboot_verify, Step 3 MUST execute & complete instead of discarding activeRound!
  const normalHandle = { id: "normal-dev", name: "NTN-Terminal-862130042600001", gatt: { connected: true, disconnect() {} } };
  ota.bluetoothApi.requestDevice = async () => normalHandle;
  ota.performGattAuthAndInit = async () => ({
    deviceId: "normal-dev",
    deviceName: "NTN-Terminal-862130042600001",
    versionName: "1.3.0.2",
    rawVersionName: "V_1.3.0.2",
    versionCode: 0x1302,
    versionKnown: true,
    displayVersion: "1.3.0.2",
    edrAddr: "A0:AE:AE:27:66:F0",
    bleAddr: "A0:AE:AE:27:66:F0",
    rawEdrAddr: "A0:AE:AE:27:66:F0",
    rawBleAddr: "A0:AE:AE:27:66:F0",
    vid: 2,
    pid: 148,
    isMandatoryUpgrade: false
  });
  await makeEl("btBleConnectBtn").handlers.click();
  assert.equal(ota.phase, "verified_unapproved_source");
  assert.equal(makeEl("btBleRelayBox").hidden, true, "核验完成后黄色接力框必须收起");
  assert.match(makeEl("btMileVerifyVal").textContent, /1\.3\.0\.2/);
});

test("BluetoothPageController resets file input value on click so recompiled same-filename files always reload", () => {
  const elements = new Map();
  const makeEl = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        className: "",
        disabled: false,
        hidden: false,
        style: {},
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; }
      });
    }
    return elements.get(id);
  };
  const doc = {
    getElementById: id => makeEl(id),
    querySelectorAll: () => []
  };
  new BluetoothPageController({
    doc,
    win: { location: { origin: "http://127.0.0.1:8765" } },
    bleOta: new BtBleOtaController({ bluetoothApi: null })
  }).mount();

  const fwInput = makeEl("btBleFileInput");
  const manifestInput = makeEl("btBleManifestInput");
  fwInput.value = "C:\\fakepath\\ntn_package.ufw";
  manifestInput.value = "C:\\fakepath\\ntn_package_manifest.json";

  assert.equal(typeof fwInput.handlers.click, "function");
  assert.equal(typeof manifestInput.handlers.click, "function");
  fwInput.handlers.click({ currentTarget: fwInput });
  manifestInput.handlers.click({ currentTarget: manifestInput });

  assert.equal(fwInput.value, "", "点击固件选择框前必须清空 value，确保重编同名 .ufw 时触发 change");
  assert.equal(manifestInput.value, "", "点击清单选择框前必须清空 value，确保重编同名 .json 时触发 change");
});

test("[D6] CTRL2 0x09/0x0A raw data codec, payload boundary validation, 4B ACK and MCUDATASRC parsing", () => {
  assert.equal(CTRL2_TYPE.RAW_DATA_REQ, 0x09);
  assert.equal(CTRL2_TYPE.RAW_DATA_ACK, 0x0a);
  assert.equal(CTRL2_RAW_MAX_PAYLOAD, 256);
  assert.equal(SPP_RAW_TIMEOUT_MS, 7000);

  // Text & HEX payload encoding & strict 1..256 B boundaries
  assert.throws(() => encodeRawDataInput("", "text"), /不能为空/);
  assert.throws(() => encodeRawDataInput("   ", "hex"), /不能为空/);
  assert.throws(() => encodeRawDataInput("01 0", "hex"), /偶数位/);
  assert.throws(() => encodeRawDataInput("ZZ 01", "hex"), /HEX/);
  assert.equal(encodeRawDataInput("A", "text").length, 1);
  assert.equal(encodeRawDataInput("A".repeat(256), "text").length, 256);
  assert.throws(() => encodeRawDataInput("A".repeat(257), "text"), /超过 256/);
  const hexBytes = encodeRawDataInput("01 02 0a ff", "hex");
  assert.equal(bytesToHex(hexBytes), "01 02 0A FF");
  assert.equal(encodeRawDataInput("AA ".repeat(256), "hex").length, 256);
  assert.throws(() => encodeRawDataInput("AA ".repeat(257), "hex"), /超过 256/);

  // 0x09 / 0x0A frame roundtrip + A2 expectedLen strict validation (4/4 OK, 4/0 & 4/3 abnormal unknown, reject 0 OK)
  const reqFrame = encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_REQ, 0x0042, hexBytes);
  const ackPayloadOk = Uint8Array.of(0x00, 0x00, 0x00, 0x04); // status=0, err=0, accepted=4
  const ackFrameOk = encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, 0x0042, ackPayloadOk);
  const dec = new Ctrl2Decoder();
  const decoded = [...dec.feed(reqFrame), ...dec.feed(ackFrameOk)];
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].type, CTRL2_TYPE.RAW_DATA_REQ);
  assert.equal(decoded[0].requestId, 0x0042);
  assert.equal(bytesToHex(decoded[0].payload), "01 02 0A FF");
  const ackOk = decodeCtrl2RawAck(decoded[1].payload, 4);
  assert.deepEqual(ackOk, { ok: true, abnormal: false, unknownResult: false, status: 0, error: 0, acceptedLen: 4, expectedLen: 4 });

  const ackZeroAccepted = decodeCtrl2RawAck(Uint8Array.of(0x00, 0x00, 0x00, 0x00), 4);
  assert.equal(ackZeroAccepted.ok, false);
  assert.equal(ackZeroAccepted.abnormal, true);
  assert.equal(ackZeroAccepted.unknownResult, true);

  const ackShortAccepted = decodeCtrl2RawAck(Uint8Array.of(0x00, 0x00, 0x00, 0x03), 4);
  assert.equal(ackShortAccepted.ok, false);
  assert.equal(ackShortAccepted.abnormal, true);
  assert.equal(ackShortAccepted.unknownResult, true);

  const ackRejectBadLen = decodeCtrl2RawAck(Uint8Array.of(0x01, 0x07, 0x00, 0x04), 4);
  assert.equal(ackRejectBadLen.ok, false);
  assert.equal(ackRejectBadLen.abnormal, true);
  assert.equal(ackRejectBadLen.unknownResult, true);

  const ackFull = decodeCtrl2RawAck(Uint8Array.of(0x01, 0x07, 0x00, 0x00), 4);
  assert.deepEqual(ackFull, { ok: false, abnormal: false, unknownResult: false, status: 1, error: 7, acceptedLen: 0, expectedLen: 4 });
  assert.match(formatRawDataAckError(7), /31/);
  assert.match(formatRawDataAckError(10), /桥接/);
  assert.throws(() => decodeCtrl2RawAck(Uint8Array.of(0x00, 0x00, 0x00), 4), /4 字节/);

  // A1: exact real MCU AT+MCUDATASRC? fields (mcu_local_cmd.c:2660-2664)
  const ds = parseMcuDataSrc({
    effective: "SPP",
    src_epoch: 3,
    busy: false,
    bridge_sync: true,
    bt_tx_ready: true,
    rs232_ignored: 102,
    bt_enqueued: 15,
    bt_rej_src: 2,
    bt_rej_busy: 3,
    bt_rej_full: 1,
    queue_limit: 31
  });
  assert.equal(ds.effective, "SPP");
  assert.equal(ds.btTxReady, true);
  assert.equal(ds.queueDepth, null);
  assert.equal(ds.queueLimit, 31);
  assert.equal(ds.btEnqueued, 15);
  assert.equal(ds.btRejSrc, 2);
  assert.equal(ds.btRejBusy, 3);
  assert.equal(ds.btRejFull, 1);
  assert.equal(ds.btRejectedTotal, 6);
  assert.equal(ds.rs232Ignored, 102);
  assert.throws(() => parseMcuDataSrc({ effective: "USB" }), /effective/);
});

test("[D6] BtSppClient.sendRawData enforces single in-flight, 4B ACK length check (A2), late ACK drop, and timeout=unknown with ZERO auto-resend", async () => {
  let rawMode = "ok";
  let rawReqCount = 0;
  const port = makeFakeSerialPort({
    onWrite(chunk, reply) {
      const dec = new Ctrl2Decoder();
      for (const req of dec.feed(chunk)) {
        if (req.type === CTRL2_TYPE.LOCAL_REQUEST && req.text === "AT+MCUVER?\r\n") {
          reply(encodeCtrl2Frame(
            CTRL2_TYPE.LOCAL_FINAL,
            req.requestId,
            "\r\n+MCUVER:{\"fw\":\"V3.0.1\",\"hw\":\"HC32F460-V2.0\",\"ctrl\":2,\"build\":\"test\"}\r\nOK\r\n"
          ));
        } else if (req.type === CTRL2_TYPE.LOCAL_REQUEST && req.text === "AT+MCUBTIDENT?\r\n") {
          reply(encodeCtrl2Frame(
            CTRL2_TYPE.LOCAL_FINAL,
            req.requestId,
            "\r\n+MCUBTIDENT:{\"terminal_sn\":\"SN1\",\"modem_sn\":\"MSN1\",\"imei\":\"123\",\"mac\":\"A0:AE:AE:27:66:F0\"}\r\nOK\r\n"
          ));
        } else if (req.type === CTRL2_TYPE.RAW_DATA_REQ) {
          rawReqCount += 1;
          if (rawMode === "ok") {
            // Send a stale/wrong requestId ACK first to verify lateFrame isolation.
            reply(encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, req.requestId + 50, Uint8Array.of(1, 2, 0, 0)));
            const len = req.payload.length;
            reply(encodeCtrl2Frame(
              CTRL2_TYPE.RAW_DATA_ACK,
              req.requestId,
              Uint8Array.of(0, 0, (len >>> 8) & 0xff, len & 0xff)
            ));
          } else if (rawMode === "abnormal_0") {
            reply(encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, req.requestId, Uint8Array.of(0, 0, 0, 0)));
          } else if (rawMode === "abnormal_3") {
            reply(encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, req.requestId, Uint8Array.of(0, 0, 0, 3)));
          } else if (rawMode === "reject_full") {
            reply(encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, req.requestId, Uint8Array.of(1, 7, 0, 0)));
          } else if (rawMode === "hang") {
            // Never reply -> simulate 7s timeout.
          }
        }
      }
    }
  });

  const spp = new BtSppClient({ serialApi: { requestPort: async () => port } });
  const lateReasons = [];
  spp.addEventListener("lateFrame", ev => lateReasons.push(ev.detail.reason));
  await spp.connectStandardSpp();

  // 1. Success ACK (4/4) + wrong-id late ACK ignored
  const okAck = await spp.sendRawData(Uint8Array.of(0x11, 0x22, 0x33, 0x44));
  assert.equal(okAck.ok, true);
  assert.equal(okAck.acceptedLen, 4);
  assert.equal(okAck.unknownResult, false);
  assert.deepEqual(lateReasons, ["unmatched_raw_ack"]);

  // 2. A2: Abnormal 4/0 and 4/3 ACKs MUST NOT be ok and MUST mark unknownResult=true with 0 resend
  const beforeAbn = rawReqCount;
  rawMode = "abnormal_0";
  const abn0 = await spp.sendRawData(Uint8Array.of(0x01, 0x02, 0x03, 0x04));
  assert.equal(abn0.ok, false);
  assert.equal(abn0.unknownResult, true);
  assert.equal(abn0.acceptedLen, 0);

  rawMode = "abnormal_3";
  const abn3 = await spp.sendRawData(Uint8Array.of(0x01, 0x02, 0x03, 0x04));
  assert.equal(abn3.ok, false);
  assert.equal(abn3.unknownResult, true);
  assert.equal(abn3.acceptedLen, 3);
  assert.equal(rawReqCount, beforeAbn + 2, "异常回执不得自动重发");

  // 3. Device queue-full error=7 ACK (0 accepted)
  rawMode = "reject_full";
  const errAck = await spp.sendRawData(Uint8Array.of(0x44));
  assert.equal(errAck.ok, false);
  assert.equal(errAck.unknownResult, false);
  assert.equal(errAck.error, 7);

  // 4. Timeout => RAW_DATA_TIMEOUT_UNKNOWN + single in-flight lock + ZERO auto-resend
  rawMode = "hang";
  const beforeCount = rawReqCount;
  const inflight = spp.sendRawData(Uint8Array.of(0x55, 0x66), { timeoutMs: 60 });
  await assert.rejects(spp.sendRawData(Uint8Array.of(0x77)), /仍在等待/);
  await assert.rejects(inflight, err => err.code === "RAW_DATA_TIMEOUT_UNKNOWN" && err.unknownResult === true);
  assert.equal(rawReqCount, beforeCount + 1, "超时后必须零自动重发，且在途期间禁止第二包写入");

  // 5. Disconnect aborts in-flight raw send cleanly
  const hang2 = spp.sendRawData(Uint8Array.of(0x88), { timeoutMs: 5000 });
  await spp.drainAndDisconnect("test_disconnect");
  await assert.rejects(hang2, /关闭|断开/);
});

test("[D6] BluetoothPageController A1 real MCU stats, A2 abnormal ACK, A3 switch readback failure, A4 zero post-ACK wait, and NTN_DOWNLINK", async () => {
  const { doc, makeEl } = makeMockDom();
  let capSupportsBtData = true;
  let effectiveSrc = "RS232";
  let effectiveMode = 1;
  let rawMode = "ok";
  let rawTxCount = 0;
  let dataSrcQueryCount = 0;
  let dataSrcQueryMode = "ok"; // "ok" | "error6" | "slow250" | "badjson" | "hang"

  const port = makeFakeSerialPort({
    onWrite(chunk, reply) {
      const dec = new Ctrl2Decoder();
      for (const req of dec.feed(chunk)) {
        if (req.type === CTRL2_TYPE.LOCAL_REQUEST) {
          const cmd = req.text.trim();
          const sendOk = body => reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, req.requestId, `\r\n${body}\r\nOK\r\n`));
          if (cmd === "AT+MCUVER?") sendOk("+MCUVER:{\"fw\":\"V3.0.1\",\"hw\":\"HC32F460\",\"ctrl\":2,\"build\":\"d6\"}");
          else if (cmd === "AT+MCUBTIDENT?") sendOk("+MCUBTIDENT:{\"terminal_sn\":\"SN1\",\"modem_sn\":\"MSN1\",\"imei\":\"123\",\"mac\":\"A0:AE:AE:27:66:F0\"}");
          else if (cmd === "AT+MCUMODE?") sendOk(`+MCUMODE:{"effective":${effectiveMode},"saved":1,"persisted":true}`);
          else if (cmd === "AT+MCUHOST?") sendOk("+MCUHOST:{\"host\":\"1.2.3.4\"}");
          else if (cmd === "AT+MCUPORT?") sendOk("+MCUPORT:{\"remote\":8000,\"local\":0}");
          else if (cmd === "AT+MCURS232?") sendOk("+MCURS232:{\"effective_baud\":115200,\"saved_baud\":115200,\"persisted\":true,\"format\":\"8N1\"}");
          else if (cmd === "AT+MCUCAP?") {
            sendOk(capSupportsBtData
              ? "+MCUCAP:{\"ctrl\":2,\"bt_data_src\":true,\"bt_raw_req\":9,\"bt_raw_ack\":10,\"bt_queue_limit\":31}"
              : "+MCUCAP:{\"ctrl\":2}");
          } else if (cmd === "AT+MCUDATASRC?") {
            dataSrcQueryCount += 1;
            const ready = effectiveMode === 1 && effectiveSrc === "SPP";
            const realBody = `+MCUDATASRC:{"effective":"${effectiveSrc}","src_epoch":2,"busy":false,"bridge_sync":true,"bt_tx_ready":${ready},"rs232_ignored":10,"bt_enqueued":15,"bt_rej_src":2,"bt_rej_busy":3,"bt_rej_full":1,"queue_limit":31}`;
            if (dataSrcQueryMode === "error6") {
              reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, req.requestId, "\r\n+MCUERROR:6\r\nERROR\r\n"));
            } else if (dataSrcQueryMode === "badjson") {
              sendOk("+MCUDATASRC:{broken_json");
            } else if (dataSrcQueryMode === "hang") {
              // Never reply -> timeout
            } else if (dataSrcQueryMode === "slow250") {
              setTimeout(() => sendOk(realBody), 250);
            } else {
              sendOk(realBody);
            }
          } else if (cmd === "AT+MCUDATASRC=SPP,RAM") {
            effectiveSrc = "SPP";
            sendOk("+MCUDATASRC:{\"state\":\"APPLIED\",\"effective\":\"SPP\",\"src_epoch\":2,\"persisted\":false}");
          } else if (cmd === "AT+MCUDATASRC=RS232,RAM") {
            effectiveSrc = "RS232";
            sendOk("+MCUDATASRC:{\"state\":\"APPLIED\",\"effective\":\"RS232\",\"src_epoch\":3,\"persisted\":false}");
          } else if (cmd === "AT+MCUBTNAME?") sendOk("+MCUBTNAME:{\"mode\":\"AUTO\",\"source\":\"IMEI\",\"state\":\"APPLIED\",\"desired\":\"NTN\",\"applied\":\"NTN\",\"mac\":\"A0:AE:AE:27:66:F0\",\"last_error\":0}");
          else if (cmd === "AT+MCUGNSS?") sendOk("+MCUGNSS:{\"configured\":true,\"valid\":false,\"age_ms\":4294967295}");
          else if (cmd === "AT+MCUTIME?") sendOk("+MCUTIME:0,,NONE,4294967295");
          else reply(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, req.requestId, "\r\n+MCUERROR:1\r\nERROR\r\n"));
        } else if (req.type === CTRL2_TYPE.RAW_DATA_REQ) {
          rawTxCount += 1;
          if (rawMode === "ok") {
            const len = req.payload.length;
            reply(encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, req.requestId, Uint8Array.of(0, 0, (len >>> 8) & 0xff, len & 0xff)));
          } else if (rawMode === "abnormal_0") {
            reply(encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_ACK, req.requestId, Uint8Array.of(0, 0, 0, 0)));
          }
        }
      }
    }
  });

  const spp = new BtSppClient({ serialApi: { requestPort: async () => port } });
  const page = new BluetoothPageController({
    doc,
    win: { location: { origin: "http://127.0.0.1:8765" } },
    sppClient: spp,
    bleOta: new BtBleOtaController({ bluetoothApi: null })
  }).mount();

  // 1. Legacy firmware without bt_data_src => controls disabled
  capSupportsBtData = false;
  await spp.connectStandardSpp();
  await page.queryDataSrcCapabilityAndStatus({ forceCap: true });
  assert.equal(makeEl("btDataSrcSppBtn").disabled, true);
  assert.equal(makeEl("btRawSendBtn").disabled, true);
  assert.match(makeEl("btRawCapNotice").textContent, /bt_data_src=true/);

  // 2. A1: Supported firmware defaulting to RS232 displays real MCU stats (15 enqueued, 6 rejected, limit 31)
  capSupportsBtData = true;
  await page.queryDataSrcCapabilityAndStatus({ forceCap: true });
  assert.equal(makeEl("btDataSrcSppBtn").disabled, false);
  assert.equal(makeEl("btRawSendBtn").disabled, true);
  assert.match(makeEl("btDataSrcDetailVal").textContent, /已入队：15/);
  assert.match(makeEl("btDataSrcDetailVal").textContent, /拒绝：6/);
  assert.match(makeEl("btDataSrcDetailVal").textContent, /上限 31 槽/);

  // 3. Switch to SPP => readback unlocks send; A4: send completes immediately with 0 extra AT+MCUDATASRC? blocking queries
  await page.switchDataSource("SPP");
  assert.equal(page.dataSrcState.effective, "SPP");
  assert.equal(makeEl("btRawSendBtn").disabled, false);
  makeEl("btRawFormatSelect").value = "hex";
  makeEl("btRawPayloadInput").value = "DE AD BE EF";

  dataSrcQueryMode = "slow250";
  const queriesBeforeSend = dataSrcQueryCount;
  const t0 = Date.now();
  const ack = await page.sendBluetoothRawData();
  const elapsed = Date.now() - t0;
  assert.equal(ack.ok, true);
  assert.equal(ack.acceptedLen, 4);
  assert.equal(dataSrcQueryCount, queriesBeforeSend, "A4: 业务回执返回后不应同步插入阻塞式 AT+MCUDATASRC? 查询");
  assert.ok(elapsed < 150, `A4: 收到有效0x0A回执应立即释放发送锁，实际耗时 ${elapsed} ms`);
  assert.match(makeEl("btRawSendStatus").textContent, /入队成功/);
  dataSrcQueryMode = "ok";

  // 4. A2: Abnormal 4/0 ACK MUST display "结果未知" and NEVER "入队成功"
  rawMode = "abnormal_0";
  const abnAck = await page.sendBluetoothRawData();
  assert.equal(abnAck.ok, false);
  assert.equal(abnAck.unknownResult, true);
  assert.match(makeEl("btRawSendStatus").textContent, /结果未知/);
  assert.doesNotMatch(makeEl("btRawSendStatus").textContent, /入队成功/);
  rawMode = "ok";

  // 5. A3: When already SPP, switch write OK + readback +MCUERROR:6 MUST NOT reuse stale SPP or report confirmed
  dataSrcQueryMode = "error6";
  await assert.rejects(page.switchDataSource("SPP"), /回读确认失败|待重新确认/);
  assert.equal(page.dataSrcState, null);
  assert.equal(page.dataSrcUnconfirmed, true);
  assert.equal(makeEl("btRawSendBtn").disabled, true, "A3: 回读失败后必须锁定发送按钮");
  assert.match(makeEl("btRawSendStatus").textContent, /待重新确认/);
  assert.match(makeEl("btDataSrcDetailVal").textContent, /上次读值：SPP/);
  await assert.rejects(page.sendBluetoothRawData(), /未确认/);
  dataSrcQueryMode = "ok";

  // Refresh restores confirmed state
  await page.queryDataSrcCapabilityAndStatus();
  assert.equal(page.dataSrcUnconfirmed, false);
  assert.equal(makeEl("btRawSendBtn").disabled, false);

  // 5b. A5: Manual refresh JSON parse failure MUST invalidate stale SPP ready state and lock send
  dataSrcQueryMode = "badjson";
  await assert.rejects(page.queryDataSrcCapabilityAndStatus());
  assert.equal(page.dataSrcState, null);
  assert.equal(page.dataSrcUnconfirmed, true);
  assert.equal(makeEl("btRawSendBtn").disabled, true, "A5: 刷新解析失败必须锁定发送按钮");
  dataSrcQueryMode = "ok";
  await page.queryDataSrcCapabilityAndStatus();
  assert.equal(page.dataSrcUnconfirmed, false);
  assert.equal(makeEl("btRawSendBtn").disabled, false);

  // 5c. A5: Manual refresh timeout MUST invalidate stale SPP ready state and lock send
  const origSendLocal = spp.sendLocal.bind(spp);
  spp.sendLocal = (cmd, opts) => origSendLocal(cmd, { ...opts, timeoutMs: 40 });
  dataSrcQueryMode = "hang";
  await assert.rejects(page.queryDataSrcCapabilityAndStatus(), /超时/);
  assert.equal(page.dataSrcState, null);
  assert.equal(page.dataSrcUnconfirmed, true);
  assert.equal(makeEl("btRawSendBtn").disabled, true, "A5: 刷新超时必须锁定发送按钮");
  spp.sendLocal = origSendLocal;
  dataSrcQueryMode = "ok";
  await page.queryDataSrcCapabilityAndStatus();
  assert.equal(page.dataSrcUnconfirmed, false);
  assert.equal(makeEl("btRawSendBtn").disabled, false);

  // 6. Downlink NTN_DOWNLINK event updates dedicated downlink box
  port.pushRx(encodeCtrl2Frame(CTRL2_TYPE.EVENT, 0, "{\"event\":\"NTN_DOWNLINK\",\"socket_id\":1,\"hex\":\"48656C6C6F\"}"));
  await new Promise(r => setTimeout(r, 20));
  assert.match(makeEl("btRawDownlinkBox").textContent, /48 65 6C 6C 6F/);
  assert.match(makeEl("btRawDownlinkBox").textContent, /Hello/);

  // 7. Switch back to RS232 => send immediately locked again
  await page.switchDataSource("RS232");
  assert.equal(makeEl("btRawSendBtn").disabled, true);

  await spp.drainAndDisconnect("done");
});

test("[PC BLE 免弹窗自动直连] 本机 WinRT BLE 桥接按串口 MAC/唯一扫描设备自动直连、多设备防串板与 9cb8d3d 内置目录识别", async () => {
  // 1. Builtin catalog recognizes ac6323a_9cb8d3d_update.ufw without needing an extra .json manifest
  const v2Meta = resolveFirmwareReleaseMetadata("b7bc3c960c09d3fe0ed0c32ad657996e9474467dc11316262accb6f785c798c9");
  assert.equal(v2Meta.approved, true);
  assert.equal(v2Meta.metadataBound, true);
  assert.equal(v2Meta.expectedVersion, "1.3.0.3");
  assert.equal(v2Meta.expectedVersionCode, 0x1303);

  // 2. Classic-only candidate (hasBleAdv=false, no advertisedName) falls back to broad BLE filters instead of strict name
  const broadFallback = buildBleRequestFiltersForCandidate({
    name: "NTN-Terminal-862130042600001",
    advertisedName: "",
    hasBleAdv: false
  });
  assert.ok(broadFallback.filters.length > 1, "无 BLE 广播名时不得退化为仅按单一 name 精确过滤");

  // 3. HostWinRtBleDevice + BtBleOtaController + BluetoothPageController auto-connects wired MAC with ZERO requestDevice() chooser calls
  let chooserCalls = 0;
  const bridgeCalls = [];
  let scanDevices = [
    { name: "NTN-Terminal-862130042600001", bleName: "NTN-Terminal-862130042600001", classicName: "NTN-Terminal-862130042600001", mac: "A0:AE:AE:27:66:F0", rssi: -75, hasBleAdv: true }
  ];
  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    bridgeCalls.push(u);
    if (u.includes("/api/bt/ble/status")) {
      return { ok: true, json: async () => ({ supported: true, platform: "win32" }) };
    }
    if (u.includes("/api/bt/scan")) {
      return { ok: true, json: async () => ({ supported: true, platform: "win32", durationMs: 900, devices: scanDevices }) };
    }
    if (u.includes("/api/bt/ble/connect")) {
      const body = JSON.parse(opts.body);
      return {
        ok: true,
        json: async () => ({
          ok: true,
          sessionId: `sid-${body.mac}`,
          mac: body.mac,
          name: "NTN-Terminal-862130042600001",
          writeWithoutResponse: true,
          write: false
        })
      };
    }
    if (u.includes("/api/bt/ble/disconnect")) {
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (u.includes("/api/bt/ble/poll")) {
      return { ok: true, json: async () => ({ ok: true, events: [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const ota = new BtBleOtaController({
    hostBleBridge: true,
    fetchFn: mockFetch,
    win: { location: { protocol: "http:", hostname: "127.0.0.1", origin: "http://127.0.0.1:8765" } }
  });
  ota.bluetoothApi = {
    requestDevice: async () => {
      chooserCalls += 1;
      throw new Error("User cancelled the requestDevice() chooser.");
    }
  };
  ota.otaWrapper.onRcspInitSuccess = () => {};
  let connectedHostDevs = [];
  ota.performGattAuthAndInit = async (bleDev, deviceId, deviceName) => {
    assert.equal(bleDev instanceof HostWinRtBleDevice, true);
    await bleDev.gatt.connect();
    connectedHostDevs.push(bleDev.mac);
    return {
      deviceId,
      deviceName,
      versionName: "1.3.0.3",
      rawVersionName: "V_1.3.0.3",
      versionCode: 0x1303,
      versionKnown: true,
      displayVersion: "1.3.0.3",
      edrAddr: bleDev.mac,
      bleAddr: bleDev.mac,
      rawEdrAddr: bleDev.mac,
      rawBleAddr: bleDev.mac,
      vid: 0,
      pid: 0,
      isMandatoryUpgrade: false
    };
  };

  const { doc, makeEl } = makeMockDom();
  const page = new BluetoothPageController({
    doc,
    win: { location: { protocol: "http:", hostname: "127.0.0.1", origin: "http://127.0.0.1:8765" } },
    fetchFn: mockFetch,
    bleOta: ota
  }).mount();

  // Case A: Wired serial connected with MAC -> clicking btBleConnectBtn connects directly by wired MAC with 0 scan & 0 browser chooser!
  page.setWiredSerialContext({
    connected: true,
    portLabel: "COM8",
    baudRate: 256000,
    appliedName: "NTN-Terminal-862130042600001",
    mac: "A0:AE:AE:27:66:F0"
  });
  await makeEl("btBleConnectBtn").handlers.click();
  assert.equal(chooserCalls, 0, "本机 WinRT 桥接可用时不得调用浏览器 requestDevice 选择弹窗");
  assert.deepEqual(connectedHostDevs, ["A0:AE:AE:27:66:F0"]);
  assert.equal(ota.protocolReady, true);
  assert.equal(page.confirmedTargetSelection.mode, "auto_wired_host_ble");
  await ota.disconnectGatt("manual");

  // Case B: Wired serial NOT connected, 1 nearby NTN BLE device -> clicking btBleConnectBtn auto-scans & auto-connects sole device!
  connectedHostDevs = [];
  page.setWiredSerialContext({ connected: false });
  await makeEl("btBleConnectBtn").handlers.click();
  assert.equal(chooserCalls, 0);
  assert.deepEqual(connectedHostDevs, ["A0:AE:AE:27:66:F0"]);
  await ota.disconnectGatt("manual");

  // Case C: Wired serial NOT connected, MULTIPLE nearby NTN BLE devices -> refuses blind auto-connect and prompts selection in webpage list!
  connectedHostDevs = [];
  scanDevices = [
    { name: "NTN-Terminal-001", bleName: "NTN-Terminal-001", mac: "A0:AE:AE:27:66:F0", rssi: -70, hasBleAdv: true },
    { name: "NTN-Terminal-002", bleName: "NTN-Terminal-002", mac: "A0:AE:AE:27:66:F9", rssi: -72, hasBleAdv: true }
  ];
  await makeEl("btBleConnectBtn").handlers.click();
  assert.equal(connectedHostDevs.length, 0, "多台设备且无串口匹配时不得盲连");
  assert.match(makeEl("btBleStatus").textContent, /2 台 NTN 蓝牙设备/);
});






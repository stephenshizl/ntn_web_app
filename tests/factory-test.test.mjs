// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AUTH_VERIFIER,
  FactoryAtRunner,
  FactoryAuthGate,
  FactoryTestEngine,
  NTN_INSTRUMENT_CONFIG,
  RESULT_CATEGORY,
  buildFactoryAtBytes,
  computeOverallResult,
  createBrowserBluetoothConnector,
  createPasswordVerifier,
  isValidBtMac,
  parseCeregQueryStat,
  parseExactCpinState,
  parseModemFirmware,
  parseModemImei,
  verifyFactoryPassword
} from "../src/factory-test.js";

class MockSerialClient extends EventTarget {
  constructor(responder, baudRate = 19200) {
    super();
    this.connected = true;
    this.baudRate = baudRate;
    this.writes = [];
    this.silenceOk = true;
    this.responder = responder;
  }

  async waitForSilence() {
    return typeof this.silenceOk === "function" ? this.silenceOk() : this.silenceOk;
  }

  async write(bytes) {
    const text = new TextDecoder().decode(bytes);
    this.writes.push(text);
    const reply = await this.responder(text, this);
    if (typeof reply === "string") {
      queueMicrotask(() => this.pushRx(reply));
    } else if (Array.isArray(reply)) {
      queueMicrotask(() => {
        for (const chunk of reply) this.pushRx(chunk);
      });
    }
  }

  pushRx(text) {
    this.dispatchEvent(new CustomEvent("rx", { detail: new TextEncoder().encode(text) }));
  }
}

test("PBKDF2 工位门禁：默认未配置口令不可解锁、5次错误冻结60秒与30分钟空闲自动锁定", async () => {
  assert.equal(DEFAULT_AUTH_VERIFIER.provisioned, false);
  assert.equal(await verifyFactoryPassword("any", DEFAULT_AUTH_VERIFIER), false);

  const unprovGate = new FactoryAuthGate();
  const unprovRes = await unprovGate.verify("any");
  assert.equal(unprovRes.ok, false);
  assert.equal(unprovRes.unprovisioned, true);

  let clock = 1_000_000;
  const verifier = await createPasswordVerifier(
    "Station#Pass9",
    new Uint8Array(16).fill(0x3a),
    10_000
  );
  assert.equal(verifier.provisioned, true);
  assert.equal(await verifyFactoryPassword("Station#Pass9", verifier), true);
  assert.equal(await verifyFactoryPassword("WrongPass", verifier), false);
  assert.equal(await verifyFactoryPassword("", verifier), false);

  const gate = new FactoryAuthGate({
    verifier,
    now: () => clock,
    maxFailures: 5,
    lockoutMs: 60_000,
    idleTimeoutMs: 30 * 60_000
  });

  for (let i = 1; i <= 4; i += 1) {
    const r = await gate.verify("bad");
    assert.equal(r.ok, false);
    assert.equal(r.locked, false);
    assert.equal(r.attemptsLeft, 5 - i);
  }
  const fifth = await gate.verify("bad");
  assert.equal(fifth.ok, false);
  assert.equal(fifth.locked, true);
  assert.equal(fifth.remainingSeconds, 60);

  const duringLock = await gate.verify("Station#Pass9");
  assert.equal(duringLock.ok, false);
  assert.equal(duringLock.locked, true);

  clock += 60_000;
  const afterLock = await gate.verify("Station#Pass9");
  assert.equal(afterLock.ok, true);
  assert.equal(gate.unlocked, true);

  clock += 29 * 60_000;
  assert.equal(gate.checkIdleExpired(), false);
  clock += 61_000;
  assert.equal(gate.checkIdleExpired(), true);
  assert.equal(gate.unlocked, false);
});

test("MS150 严格 CGMR 版本解析（拦截空标签/hardware/杂行）、SIM CPIN 与双字段 CEREG 防误判", () => {
  assert.equal(new TextDecoder().decode(buildFactoryAtBytes("ate0")), "ATE0\r\n");
  assert.equal(new TextDecoder().decode(buildFactoryAtBytes("at+mcuflashtest=run")), "AT+mcuflashtest=run\r\n");
  assert.throws(() => buildFactoryAtBytes("AT\r\nAT+BAD"), /非法AT指令/);

  assert.equal(
    parseModemFirmware(["AT+CGMR", "firmware:V00_R005_CA033", "hardware:", "rfe:", "OK"]),
    "V00_R005_CA033"
  );
  assert.equal(parseModemFirmware(["+CGMR: MS150_V1.2.3", "OK"]), "MS150_V1.2.3");
  // Empty firmware tag, hardware/rfe only, async URCs, bare OK MUST ALL return null!
  assert.equal(parseModemFirmware(["firmware:", "OK"]), null);
  assert.equal(parseModemFirmware(["firmware:   ", "hardware:V1.0", "rfe:V2.0", "OK"]), null);
  assert.equal(parseModemFirmware(["hardware:HW_V2.0", "rfe:RFE_1.1", "OK"]), null);
  assert.equal(parseModemFirmware(["+CEREG: 1", "RDY", "ENTER DEEPSLEEP", "OK"]), null);
  assert.equal(parseModemFirmware(["AT+CGMR", "OK"]), null);

  assert.equal(parseModemImei(["+CGSN: \"862130042600001\"", "OK"]), "862130042600001");
  assert.equal(parseModemImei(["862130042600001", "OK"]), "862130042600001");
  assert.equal(parseModemImei(["yixing_249_005", "OK"]), null);

  assert.equal(parseExactCpinState(["+CPIN: READY"]), "READY");
  assert.equal(parseExactCpinState(["+CPIN: NOT READY"]), "NOT READY");
  assert.notEqual(parseExactCpinState(["+CPIN: NOT READY"]), "READY");
  assert.equal(parseExactCpinState(["+CPIN: SIM PIN"]), "SIM PIN");

  assert.deepEqual(parseCeregQueryStat(["+CEREG: 1"]), null);
  assert.deepEqual(
    parseCeregQueryStat(["+CEREG: 1", "+CEREG: 2,0", "OK"]),
    { mode: 2, stat: 0 }
  );
  assert.deepEqual(
    parseCeregQueryStat(["+CEREG: 2,5,\"0001\",\"01A2B3C4\",14", "OK"]),
    { mode: 2, stat: 5 }
  );

  assert.equal(isValidBtMac("C8:47:8C:12:34:56"), true);
  assert.equal(isValidBtMac("00:00:00:00:00:00"), false);
  assert.equal(isValidBtMac("FF:FF:FF:FF:FF:FF"), false);
});

test("FactoryAtRunner 分片拼帧、忽略前置OK、+MCUERROR:6退避、超时零盲发且物理拦截 QUEUECLR", async () => {
  let verCalls = 0;
  let slowCalls = 0;
  const client = new MockSerialClient(text => {
    if (text === "AT+MCUVER?\r\n") {
      verCalls += 1;
      if (verCalls === 1) return "\r\n+MCUERROR:6\r\nERROR\r\n";
      return ["OK\r\n+MCUVER:{\"boot_id\":7,\"uid\":\"112233445566778899AABBCC\",\"fw\":", "\"V3.0.0\",\"hw\":\"V2\"}\r\nOK\r\n"];
    }
    if (text === "AT+CEREG?\r\n") {
      slowCalls += 1;
      return null;
    }
    return "OK\r\n";
  });

  const runner = new FactoryAtRunner(client, { sleep: async () => {}, busyDelayMs: 1 });
  const ver = await runner.exec("AT+MCUVER?", { expectPrefix: "+MCUVER", timeoutMs: 500 });
  assert.equal(ver.ok, true);
  assert.equal(verCalls, 2);
  assert.equal(ver.json.fw, "V3.0.0");

  await assert.rejects(
    runner.exec("AT+MCUQUEUECLR"),
    err => err.code === "FORBIDDEN_CMD"
  );

  await assert.rejects(
    runner.exec("AT+CEREG?", { lineMatcher: line => line.startsWith("+CEREG:"), timeoutMs: 30 }),
    err => err.code === "AT_TIMEOUT"
  );
  assert.equal(slowCalls, 1);
  runner.dispose();
});

test("全流程产测 (V1.1 零清队列)：可维护模式1带离线数据无损切模式0 -> 5项全绿 + 终态复核 OK", async () => {
  let inRaw = true;
  let inMaint = false;
  let mode = 1;
  let savedMode = 1;
  let rawBytes = 0;
  let ramBlocks = 4;
  let flashPending = 19;
  let mcuRoundToken = "";
  let gnssPollCount = 0;
  let btRefreshed = false;
  let btReplySeq = 10;
  let ceregCalls = 0;
  let bleConnected = false;
  let ae10Hex = "00000000";

  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      bluetooth: {
        async getAvailability() { return true; },
        async requestDevice({ filters }) {
          const targetName = filters[0].name;
          return {
            name: targetName,
            gatt: {
              connected: false,
              disconnect() {
                this.connected = false;
                bleConnected = false;
                ae10Hex = "00000000";
              },
              async connect() {
                this.connected = true;
                bleConnected = true;
                return {
                  async getPrimaryService(uuid) {
                    if (uuid === 0x1800) {
                      return {
                        async getCharacteristic() {
                          return {
                            async readValue() {
                              const b = new TextEncoder().encode(targetName);
                              return new DataView(b.buffer, b.byteOffset, b.byteLength);
                            }
                          };
                        }
                      };
                    }
                    if (uuid === 0xae30) {
                      return {
                        async getCharacteristic() {
                          return {
                            async writeValueWithResponse(buf) {
                              const u = new Uint8Array(buf);
                              ae10Hex = Array.from(u, x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
                            },
                            async readValue() {
                              const bytes = new Uint8Array(4);
                              for (let i = 0; i < 4; i += 1) {
                                bytes[i] = Number.parseInt(ae10Hex.slice(i * 2, i * 2 + 2), 16);
                              }
                              return new DataView(bytes.buffer);
                            }
                          };
                        }
                      };
                    }
                    throw new Error("Unknown service");
                  }
                };
              }
            }
          };
        }
      }
    }
  });

  try {
    const client = new MockSerialClient(text => {
      assert.ok(!text.includes("QUEUECLR"), "全流程严禁发送任何 QUEUECLR 清队列指令");
      if (inRaw) {
        if (text === "+++") {
          inMaint = true;
          return null;
        }
        if (inMaint && text === "AT+MCUCFG=1\r\n") {
          inRaw = false;
          return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"pc_config\":true}\r\nOK\r\n";
        }
        rawBytes += text.length;
        return null;
      }

      if (text.startsWith("AT+MCURND=")) {
        mcuRoundToken = text.slice("AT+MCURND=".length).trim();
        return `\r\n+MCURND:{"round":"${mcuRoundToken}"}\r\nOK\r\n`;
      }
      switch (text) {
        case "AT+MCURND?\r\n":
          return `\r\n+MCURND:{"round":"${mcuRoundToken}"}\r\nOK\r\n`;
        case "AT+MCUCAP?\r\n":
          return "\r\n+MCUCAP:{\"udp\":true,\"factory_v2\":true,\"raw_max\":256}\r\nOK\r\n";
        case "AT+MCUMODE?\r\n":
          return `\r\n+MCUMODE:{"saved":${savedMode},"effective":${mode},"revision":2,"persisted":true,"flash_valid":true}\r\nOK\r\n`;
        case "AT+MCUMODE=0\r\n":
          mode = 0;
          savedMode = 0;
          inMaint = false;
          return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"rev\":3,\"mode\":0,\"saved\":0,\"persisted\":true}\r\nOK\r\n";
        case "AT+MCUSTAT?\r\n":
          return `\r\n+MCUSTAT:{"mode":${mode},"ram_blocks":${ramBlocks},"ram_bytes":256,"building_bytes":0,"flash_pending":${flashPending}}\r\nOK\r\n`;
        case "AT+MCUVER?\r\n":
          return "\r\n+MCUVER:{\"boot_id\":99,\"uid\":\"00112233445566778899AABB\",\"fw\":\"V3.0.0\",\"hw\":\"HC32F460-V2.0\"}\r\nOK\r\n";
        case "AT+MCUOTASTAT?\r\n":
          return "\r\n+MCUOTASTAT:{\"build\":\"b1d2e3f400112233445566778899aabb\",\"confirmed\":true}\r\nOK\r\n";
        case "AT+MCURS232?\r\n":
          return "\r\n+MCURS232:{\"saved_baud\":19200,\"effective_baud\":19200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
        case "AT+MCUSN?\r\n":
          return "\r\n+MCUSN:{\"sn\":\"NTN26120001\"}\r\nOK\r\n";
        case "AT+MCUFLASH?\r\n":
          return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"dev\":\"norflash0\",\"chip\":\"BY25Q64ES\",\"jedec\":\"684017\",\"size_known\":true,\"size_bytes\":8388608,\"size_kb\":8192,\"size_mb\":8,\"sector_bytes\":4096}\r\nOK\r\n";
        case "AT+MCUSELFTEST?\r\n":
          return "\r\n+MCUSELFTEST:{\"sn\":\"NTN26120001\",\"nor_ready\":true,\"queue_ready\":true,\"config_saved\":true,\"gnss_valid\":true,\"registered\":1,\"ntn_error\":0}\r\nOK\r\n";
        case "AT+MCUFLASHTEST=RUN\r\n":
          return "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":48}\r\nOK\r\n";
        case "AT+MCUPWR?\r\n":
          return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1,\"ntn_pa\":1,\"ntn_status\":1,\"persisted\":false}\r\nOK\r\n";
        case "AT\r\n":
        case "ATE0\r\n":
          return "\r\nOK\r\n";
        case "AT+CGMR\r\n":
          return "\r\nfirmware:V00_R005_CA033\r\nhardware:\r\nrfe:\r\nOK\r\n";
        case "AT+CGSN=1\r\n":
          return "\r\n+CGSN: \"862130042600001\"\r\nOK\r\n";
        case "AT+CPIN?\r\n":
          return "\r\n+CPIN: READY\r\nOK\r\n";
        case "AT+MKBAND?\r\n":
          return "\r\n+MKBAND: 249\r\nOK\r\n";
        case "AT+MKEARFCN?\r\n":
          return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
        case "AT+CEREG?\r\n":
          ceregCalls += 1;
          if (ceregCalls === 1) return "\r\n+CEREG: 1\r\n+CEREG: 2,2\r\nOK\r\n";
          return "\r\n+CEREG: 2,1\r\nOK\r\n";
        case "AT+MCUBTREFRESH\r\n":
          btRefreshed = true;
          return "\r\n+MCUBTNAME:{\"mode\":\"AUTO\",\"source\":\"BT_MAC\",\"state\":\"PENDING\",\"desired\":\"NTN-Terminal-3456\",\"applied\":\"NTN-Terminal-3456\",\"mac\":\"C8:47:8C:12:34:56\",\"last_error\":0}\r\nOK\r\n";
        case "AT+MCUBTIDENT=POLL\r\n":
        case "AT+MCUBTIDENT?\r\n":
          btReplySeq += 1;
          if (!btRefreshed) {
            return `\r\n+MCUBTIDENT:{"terminal_sn":"NTN26120001","modem_sn":"","imei":"","mac":"C8:47:8C:12:34:56","mode":"AUTO","desired":"NTN-Terminal-3456","applied":"NTN-Terminal-3456","source":"BT_MAC","state":"APPLIED","link_version":1,"connected":false,"conn_flags":0,"reply_age_ms":120,"ae10_supported":true,"ae10":"00000000","ctrl_token":"","reply_id":${btReplySeq},"last_error":0}\r\nOK\r\n`;
          }
          return `\r\n+MCUBTIDENT:{"terminal_sn":"NTN26120001","modem_sn":"yixing_249_005","imei":"862130042600001","mac":"C8:47:8C:12:34:56","mode":"AUTO","desired":"NTN-Terminal-862130042600001","applied":"NTN-Terminal-862130042600001","source":"IMEI","state":"APPLIED","link_version":1,"connected":${bleConnected},"conn_flags":${bleConnected ? 2 : 0},"reply_age_ms":80,"ae10_supported":true,"ae10":"${ae10Hex}","ctrl_token":"","reply_id":${btReplySeq},"last_error":0}\r\nOK\r\n`;
        case "AT+MCUGNSS=PROBE\r\n":
          return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":18,\"reply\":\"h11\"}\r\nOK\r\n";
        case "AT+MCUGNSS?\r\n": {
          gnssPollCount += 1;
          const fixed = gnssPollCount >= 3;
          return `\r\n+MCUGNSS:{"configured":true,"valid":${fixed},"age_ms":300,"lat_e7":${fixed ? 399042000 : 0},"lon_e7":${fixed ? 1164074000 : 0},"alt_mm":50000,"alt_valid":true,"speed_cm_s":0,"sats":${fixed ? 9 : 2},"fix_quality":${fixed ? 1 : 0},"rx_bytes":${gnssPollCount * 240},"sentences":${gnssPollCount * 5},"nmea_ok":${gnssPollCount * 3},"rmc_ok":${fixed ? 2 : 0},"gga_ok":${fixed ? 2 : 0},"crc_err":0,"fmt_err":0}\r\nOK\r\n`;
        }
        default:
          throw new Error(`Unexpected command in test: ${JSON.stringify(text)}`);
      }
    });

    let clock = 10_000;
    const sleep = async ms => { clock += ms; };
    const runner = new FactoryAtRunner(client, { now: () => clock, sleep });
    const btConnector = createBrowserBluetoothConnector({
      openPhoneDialog() {},
      updatePhoneDialogCountdown() {},
      closePhoneDialog() {},
      async promptPcBtGesture() { return { device: null }; }
    });

    const engine = new FactoryTestEngine({
      client,
      runner,
      now: () => clock,
      sleep,
      btConnector,
      incomingMode: "mode1_maint",
      instrumentConfig: { ...NTN_INSTRUMENT_CONFIG, ceregPollIntervalMs: 100, ceregTimeoutMs: 5000 },
      gnssSampleGapMs: 50,
      gnssPollIntervalMs: 50,
      gnssTimeoutMs: 2000,
      btSyncSilenceMs: 50
    });
    engine.expectedSn = "NTN26120001";

    const result = await engine.runAll();
    assert.equal(result.verdict, "OK");
    assert.equal(result.resultCategory, RESULT_CATEGORY.PASS);
    assert.equal(result.passCount, 5);
    assert.equal(rawBytes, 0, "可维护模式 1 唤醒路径业务队列新增字节必须为 0");
    assert.equal(ramBlocks, 4, "原有 RAM 待发块必须完整保留");
    assert.equal(flashPending, 19, "原有 768KiB Flash 离线待发记录必须完整保留");

    const report = await engine.verifyAndExportCurrentReport();
    assert.equal(report.verdict, "OK");
    assert.equal(report.releaseEligible, true);
    assert.equal(report.shippingModeStatus, "VERIFIED_MODE0_PERSISTED");
    assert.equal(report.summary.mcuUid, "00112233445566778899AABB");
    assert.equal(report.summary.btName, "NTN-Terminal-862130042600001");
    runner.dispose();
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }
});

test("【V1.1 负例组1】来料模式边界、持久化失败与返修临时RAM模式：未知来料/维护禁用/超时均0清队列停测", async () => {
  // 1a. Unknown incoming mode -> stops immediately with 0 bytes written
  const cUnknown = new MockSerialClient(() => "\r\nOK\r\n");
  const rUnknown = new FactoryAtRunner(cUnknown);
  const eUnknown = new FactoryTestEngine({ client: cUnknown, runner: rUnknown, incomingMode: "unknown" });
  const resUnknown = await eUnknown.runAll();
  assert.equal(resUnknown.resultCategory, RESULT_CATEGORY.STATION_NOT_READY);
  assert.equal(cUnknown.writes.length, 0, "未知来料状态不得盲发任何串口探测字节");
  rUnknown.dispose();

  // 1b. Mode 0 incoming selected, AT+MCUMODE? times out -> stops at STATION_NOT_READY, 0 +++ / 0 QUEUECLR
  const cTimeout = new MockSerialClient(() => null);
  const rTimeout = new FactoryAtRunner(cTimeout, { sleep: async () => {} });
  const eTimeout = new FactoryTestEngine({ client: cTimeout, runner: rTimeout, incomingMode: "mode0" });
  await assert.rejects(
    eTimeout.ensureMode0(),
    err => err.failureClass === RESULT_CATEGORY.STATION_NOT_READY
  );
  assert.equal(cTimeout.writes.some(w => w.includes("+++") || w.includes("QUEUECLR")), false);
  rTimeout.dispose();

  // 1c. Mode 1 maintenance disabled (pc_config:false) or silence broken -> stops cleanly, 0 QUEUECLR
  const cDis = new MockSerialClient(text => {
    if (text === "AT+MCUCFG=1\r\n") return "\r\n+MCUERROR:5\r\nERROR\r\n";
    return null;
  });
  const rDis = new FactoryAtRunner(cDis);
  const eDis = new FactoryTestEngine({ client: cDis, runner: rDis, incomingMode: "mode1_maint" });
  await assert.rejects(eDis.ensureMode0(), err => err.failureClass === RESULT_CATEGORY.STATION_NOT_READY);
  assert.equal(cDis.writes.some(w => w.includes("QUEUECLR")), false);
  rDis.dispose();

  // 1d. NV persistence failure (persisted:false, saved remains 1) -> fails with PERSIST_FAILED
  const cNvFail = new MockSerialClient(text => {
    if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":1,\"effective\":1,\"revision\":2,\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUMODE=0\r\n") return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"rev\":2,\"mode\":0,\"saved\":1,\"persisted\":false}\r\nOK\r\n";
    return "\r\nOK\r\n";
  });
  const rNvFail = new FactoryAtRunner(cNvFail);
  const eNvFail = new FactoryTestEngine({ client: cNvFail, runner: rNvFail, incomingMode: "mode0" });
  await assert.rejects(eNvFail.ensureMode0(), /持久化保存失败/);
  assert.equal(eNvFail.shippingModeStatus, "PERSIST_FAILED");
  rNvFail.dispose();

  // 1e. Repair work-order shippingPolicy="preserve_original" -> uses AT+MCUMODE=0,RAM and exports PENDING_VERIFY
  const cRepair = new MockSerialClient(text => {
    if (text === "AT+MCUMODE?\r\n") {
      const eff = cRepair.writes.includes("AT+MCUMODE=0,RAM\r\n") ? 0 : 1;
      return `\r\n+MCUMODE:{"saved":1,"effective":${eff},"revision":5,"persisted":${eff === 1}}\r\nOK\r\n`;
    }
    if (text === "AT+MCUMODE=0,RAM\r\n") {
      return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"rev\":5,\"mode\":0,\"saved\":1,\"persisted\":false,\"volatile\":true}\r\nOK\r\n";
    }
    return "\r\nOK\r\n";
  });
  const rRepair = new FactoryAtRunner(cRepair);
  const eRepair = new FactoryTestEngine({
    client: cRepair,
    runner: rRepair,
    incomingMode: "mode0",
    shippingPolicy: "preserve_original"
  });
  await eRepair.ensureMode0();
  assert.ok(cRepair.writes.includes("AT+MCUMODE=0,RAM\r\n"));
  assert.equal(eRepair.shippingModeStatus, "PENDING_VERIFY");
  assert.equal(eRepair.rebootLoadMode, 1);
  rRepair.dispose();
});

test("【V1.1 负例组2】真实蓝牙连接器四证防串板：同名邻板、AE10末字节错、令牌不符、仅SPP、旧AC63、8位手机令牌负例", async () => {
  const prevNav = globalThis.navigator;
  const connector = createBrowserBluetoothConnector({
    openPhoneDialog() {},
    updatePhoneDialogCountdown() {},
    closePhoneDialog() {},
    async promptPcBtGesture() { return { device: null }; }
  });

  function mockBleDevice({ ae10CorruptLastByte = false, ae10Throws = false } = {}) {
    let written = null;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        bluetooth: {
          async getAvailability() { return true; },
          async requestDevice() {
            return {
              name: "NTN-Terminal-862130042600001",
              gatt: {
                connected: true,
                disconnect() { this.connected = false; },
                async connect() {
                  return {
                    async getPrimaryService(uuid) {
                      if (uuid === 0x1800) {
                        return {
                          async getCharacteristic() {
                            return {
                              async readValue() {
                                const b = new TextEncoder().encode("NTN-Terminal-862130042600001");
                                return new DataView(b.buffer, b.byteOffset, b.byteLength);
                              }
                            };
                          }
                        };
                      }
                      if (uuid === 0xae30 && !ae10Throws) {
                        return {
                          async getCharacteristic() {
                            return {
                              async writeValueWithResponse(buf) {
                                written = new Uint8Array(buf);
                              },
                              async readValue() {
                                const out = new Uint8Array(written);
                                if (ae10CorruptLastByte) out[3] ^= 0xff;
                                return new DataView(out.buffer);
                              }
                            };
                          }
                        };
                      }
                      throw new Error("AE30 unavailable");
                    }
                  };
                }
              }
            };
          }
        }
      }
    });
    return () => written;
  }

  try {
    // 2a. Neighbor returns matching 0x2A00, AE10 throws, serial DUT returns connected=false
    mockBleDevice({ ae10Throws: true });
    const resNeighbor = await connector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({ connected: false, conn_flags: 0, reply_age_ms: 80, ae10_supported: true, ae10: "00000000", reply_id: 2 })
    });
    assert.equal(resNeighbor.ok, false);

    // 2b. AE10 4th byte corrupted while MCU reports connected=true
    const getW1 = mockBleDevice({ ae10CorruptLastByte: true });
    const resByte4 = await connector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true,
        conn_flags: 2,
        reply_age_ms: 80,
        ae10_supported: true,
        ae10: Array.from(getW1() ?? [0, 0, 0, 0], b => b.toString(16).padStart(2, "0")).join("").toUpperCase(),
        reply_id: 3
      })
    });
    assert.equal(resByte4.ok, false);

    // 2c. Two same-name boards: neighbor echoes all 4B of AE10 AND serial DUT happens to have BLE connected=true, BUT different AE10 token!
    mockBleDevice();
    const resWrongToken = await connector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      initialReplyId: 5,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true,
        conn_flags: 2,
        reply_age_ms: 60,
        ae10_supported: true,
        ae10: "DEADBEEF",
        reply_id: 6
      })
    });
    assert.equal(resWrongToken.ok, false);

    // 2d. SPP-only flag (conn_flags=1, BLE bit 0x02 missing) or Old AC63 (ae10_supported:false) -> MUST FAIL
    const getW2 = mockBleDevice();
    const resSppOnly = await connector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true,
        conn_flags: 1,
        reply_age_ms: 60,
        ae10_supported: true,
        ae10: Array.from(getW2() ?? [0, 0, 0, 0], b => b.toString(16).padStart(2, "0")).join("").toUpperCase(),
        reply_id: 7
      })
    });
    assert.equal(resSppOnly.ok, false);

    mockBleDevice();
    const resOldAc63 = await connector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true,
        conn_flags: 2,
        reply_age_ms: 60,
        ae10_supported: false,
        ae10: "",
        reply_id: 8
      })
    });
    assert.equal(resOldAc63.ok, false);
    assert.equal(resOldAc63.failureClass, RESULT_CATEGORY.STATION_NOT_READY);

    // 2e. Phone DATA_TRANSACTION mode: displays 8-hex-digit token and accepts SPP ctrl_token match
    let shownChallenge = "";
    const phoneDataConnector = createBrowserBluetoothConnector({
      openPhoneDialog({ challengeHex }) { shownChallenge = challengeHex; },
      updatePhoneDialogCountdown() {},
      closePhoneDialog() {},
      async promptPcBtGesture() { return { device: null }; }
    });
    const phoneDataRes = await phoneDataConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "phone_token",
      phoneVerifyLevel: "DATA_TRANSACTION",
      phonePollMs: 10,
      phoneTimeoutMs: 500,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true,
        conn_flags: 1,
        reply_age_ms: 40,
        ae10_supported: true,
        ae10: "00000000",
        ctrl_token: shownChallenge,
        reply_id: 9
      })
    });
    assert.equal(shownChallenge.length, 8, "手机数据事务挑战码必须为 8 位十六进制 (4B)");
    assert.equal(phoneDataRes.ok, true);
    assert.equal(phoneDataRes.verifyLevel, "PHONE_DATA_VERIFIED");
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }
});

test("【V1.1 负例组3】断线封存、不拔USB仅换DB9裸板(UID变化)、同板复位(RAM轮次标记清零)与迟到回包隔离", async () => {
  let currentUid = "AAAA11112222333344445555";
  let currentSn = "BOARD-A";
  let mcuRamRound = "";
  let flashShouldFail = true;

  const client = new MockSerialClient(text => {
    if (text.startsWith("AT+MCURND=")) {
      mcuRamRound = text.slice("AT+MCURND=".length).trim();
      return `\r\n+MCURND:{"round":"${mcuRamRound}"}\r\nOK\r\n`;
    }
    if (text === "AT+MCURND?\r\n") return `\r\n+MCURND:{"round":"${mcuRamRound}"}\r\nOK\r\n`;
    if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true}\r\nOK\r\n";
    if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUVER?\r\n") return `\r\n+MCUVER:{"boot_id":100,"uid":"${currentUid}","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n`;
    if (text === "AT+MCUSN?\r\n") return `\r\n+MCUSN:{"sn":"${currentSn}"}\r\nOK\r\n`;
    if (text === "AT+MCURS232?\r\n") return "\r\n+MCURS232:{\"saved_baud\":19200,\"effective_baud\":19200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUPWR?\r\n") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
    if (text === "AT+MCUGNSS=PROBE\r\n") return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":10,\"reply\":\"h11\"}\r\nOK\r\n";
    if (text === "AT+MCUGNSS?\r\n") return "\r\n+MCUGNSS:{\"configured\":true,\"valid\":true,\"age_ms\":100,\"lat_e7\":300000000,\"lon_e7\":1200000000,\"sats\":8,\"fix_quality\":1,\"rx_bytes\":500,\"sentences\":10,\"nmea_ok\":10,\"rmc_ok\":5,\"gga_ok\":5,\"crc_err\":0}\r\nOK\r\n";
    if (text === "AT+CGMR\r\n") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
    if (text === "AT+CGSN=1\r\n") return "\r\n+CGSN: \"862130042600001\"\r\nOK\r\n";
    if (text === "AT+CPIN?\r\n") return "\r\n+CPIN: READY\r\nOK\r\n";
    if (text === "AT+MKBAND?\r\n") return "\r\n+MKBAND: 249\r\nOK\r\n";
    if (text === "AT+MKEARFCN?\r\n") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
    if (text === "AT+CEREG?\r\n") return "\r\n+CEREG: 2,1\r\nOK\r\n";
    if (text.startsWith("AT+MCUBTIDENT")) {
      return "\r\n+MCUBTIDENT:{\"imei\":\"862130042600001\",\"mac\":\"C8:47:8C:12:34:56\",\"mode\":\"AUTO\",\"desired\":\"NTN-Terminal-862130042600001\",\"applied\":\"NTN-Terminal-862130042600001\",\"source\":\"IMEI\",\"state\":\"APPLIED\",\"link_version\":1,\"connected\":false,\"conn_flags\":0,\"reply_age_ms\":50,\"ae10_supported\":true,\"ae10\":\"00000000\",\"reply_id\":1,\"last_error\":0}\r\nOK\r\n";
    }
    if (text === "AT+MCUFLASH?\r\n") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
    if (text === "AT+MCUSELFTEST?\r\n") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
    if (text === "AT+MCUFLASHTEST=RUN\r\n") {
      return flashShouldFail
        ? "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":false,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":0,\"neighbor64_ok\":true,\"stage\":\"ERASE_BLANK\",\"err\":-5,\"elapsed_ms\":15}\r\nOK\r\n"
        : "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":44}\r\nOK\r\n";
    }
    return "\r\nOK\r\n";
  });

  let gnssCalls = 0;
  const origResp = client.responder;
  client.responder = async (text, c) => {
    if (text === "AT+MCUGNSS?\r\n") {
      gnssCalls += 1;
      return `\r\n+MCUGNSS:{"configured":true,"valid":true,"age_ms":100,"lat_e7":300000000,"lon_e7":1200000000,"sats":8,"fix_quality":1,"rx_bytes":${gnssCalls * 300},"sentences":${gnssCalls * 6},"nmea_ok":${gnssCalls * 4},"rmc_ok":${gnssCalls * 2},"gga_ok":${gnssCalls * 2},"crc_err":0}\r\nOK\r\n`;
    }
    return origResp(text, c);
  };

  const runner = new FactoryAtRunner(client, { sleep: async () => {} });
  const engine = new FactoryTestEngine({
    client,
    runner,
    sleep: async () => {},
    gnssSampleGapMs: 10,
    btConnector: { async verifyAirConnection() { return { ok: true, mode: "PC_BLE", summary: "OK" }; } }
  });

  // Step 3a: Board A gets 4 PASS + 1 FAIL (Flash)
  const r1 = await engine.runAll();
  assert.equal(r1.verdict, "FAILED");
  assert.equal(r1.passCount, 4);

  // Hot-swap DB9 cable to bare Board B (sn="", UID changed, USB-RS232 stayed connected!) and try runFailedOnly()
  currentUid = "BBBB99998888777766665555";
  currentSn = "";
  flashShouldFail = false;
  const afterSwap = await engine.runFailedOnly();
  assert.notEqual(afterSwap.verdict, "OK", "只换 DB9 裸板未拔 USB 后重测单败项，严禁拼出 5/5 OK");
  assert.equal(engine.historyRounds.length, 1);
  assert.equal(engine.historyRounds[0].sealedReason, "DUT_UID_SWAPPED");
  assert.equal(engine.historyRounds[0].summary.deviceSn, "BOARD-A");

  // Step 3b: Board B runs 4 PASS + 1 FAIL, then SAME Board B reboots at identical boot_id=100 (mcuRamRound cleared to "")
  flashShouldFail = true;
  const r2 = await engine.runAll();
  assert.equal(r2.passCount, 4);
  mcuRamRound = ""; // Simulated MCU reset cleared .bss RAM round token while UID & boot_id=100 stayed same!
  flashShouldFail = false;
  const afterSameBoardReboot = await engine.runFailedOnly();
  assert.notEqual(afterSameBoardReboot.verdict, "OK", "同一单板中途重启丢失 RAM 轮次标记后严禁继承旧 PASS");
  assert.equal(engine.historyRounds.at(-1).sealedReason, "DUT_REBOOT_DETECTED");

  // Step 3c: Complete 5/5 OK on Board B, then trigger serial disconnect -> active report wiped, history sealed
  const r3 = await engine.runAll();
  assert.equal(r3.verdict, "OK");
  const oldSeq = engine.roundSeq;
  engine.invalidateConnection();
  // Late async callback attempting to write to old roundSeq MUST be ignored
  engine.setSubcheck("rs232", "mode0", "pass", "LATE_STALE_CALLBACK", oldSeq);
  assert.equal(engine.items.rs232.subchecks[0].value, "—");

  const activeReport = engine.toReportObject();
  assert.notEqual(activeReport.verdict, "OK");
  assert.equal(activeReport.releaseEligible, false);
  assert.equal(activeReport.summary.mcuUid, "");
  assert.equal(engine.historyRounds.at(-1).sealed, true);
  assert.equal(engine.historyRounds.at(-1).releaseEligible, false);
  runner.dispose();
});

test("【V1.1 负例组4】NTN 读参失败/格式错误/频点不符三态零写参零重启，GNSS 冷启无天线 vs TX单断，旧固件 Flash 零擦写保护", async () => {
  // 4a. NTN MKBAND? read error, format error, and mismatch -> 0 writes, 0 MKRB
  for (const [bandReply, expectedCategory] of [
    ["\r\nERROR\r\n", RESULT_CATEGORY.DUT_TEST_FAIL],
    ["\r\n+MKBAND:   \r\nOK\r\n", RESULT_CATEGORY.DUT_TEST_FAIL],
    ["\r\n+MKBAND: 255\r\nOK\r\n", RESULT_CATEGORY.STATION_NOT_READY]
  ]) {
    const c = new MockSerialClient(text => {
      if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
      if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true}\r\nOK\r\n";
      if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (text === "AT+MCUVER?\r\n") return "\r\n+MCUVER:{\"boot_id\":1,\"uid\":\"11223344556677889900AABB\",\"fw\":\"V3.0.0\"}\r\nOK\r\n";
      if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
      if (text === "AT+MCUPWR?\r\n") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (text === "AT+CGMR\r\n") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (text === "AT+CGSN=1\r\n") return "\r\n+CGSN: \"862130042600001\"\r\nOK\r\n";
      if (text === "AT+CPIN?\r\n") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (text === "AT+MKBAND?\r\n") return bandReply;
      if (text === "AT+MKEARFCN?\r\n") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
      return "\r\nOK\r\n";
    });
    const r = new FactoryAtRunner(c, { sleep: async () => {} });
    const e = new FactoryTestEngine({ client: c, runner: r, sleep: async () => {} });
    await e.runSingle("ntn");
    assert.equal(e.items.ntn.status, "fail");
    assert.equal(e.items.ntn.failureClass, expectedCategory);
    assert.equal(
      c.writes.some(w => w.startsWith("AT+MKBAND=") || w.startsWith("AT+MKEARFCN=") || w.startsWith("AT+MKRB")),
      false
    );
    r.dispose();
  }

  // 4b. GNSS cold-boot no antenna (empty UTC -> rmc_ok/gga_ok=0, nmea_ok increments, $CFGSYS*1B probe ok) -> 2A PASS, 2B FAIL
  let gSample = 0;
  let probeOk = true;
  const cGnss = new MockSerialClient(text => {
    if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
    if (text === "AT+MCURND?\r\n") return `\r\n+MCURND:{"round":"${eGnss.roundToken}"}\r\nOK\r\n`;
    if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true}\r\nOK\r\n";
    if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUVER?\r\n") return "\r\n+MCUVER:{\"boot_id\":1,\"uid\":\"11223344556677889900AABB\",\"fw\":\"V3.0.0\"}\r\nOK\r\n";
    if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
    if (text === "AT+MCUPWR?\r\n") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
    if (text === "AT+MCUGNSS=PROBE\r\n") {
      return probeOk
        ? "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":12,\"reply\":\"h11\"}\r\nOK\r\n"
        : "\r\n+MCUGNSSPROBE:{\"ok\":false,\"stage\":\"TIMEOUT\",\"rtt_ms\":1000,\"reply\":\"\"}\r\nOK\r\n";
    }
    if (text === "AT+MCUGNSS?\r\n") {
      gSample += 1;
      return `\r\n+MCUGNSS:{"configured":true,"valid":false,"age_ms":4294967295,"lat_e7":0,"lon_e7":0,"sats":0,"fix_quality":0,"rx_bytes":${gSample * 120},"sentences":${gSample * 3},"nmea_ok":${gSample * 2},"rmc_ok":0,"gga_ok":0,"crc_err":0,"fmt_err":${gSample * 2}}\r\nOK\r\n`;
    }
    return "\r\nOK\r\n";
  });
  let gClock = 1000;
  const gSleep = async ms => { gClock += ms; };
  const rGnss = new FactoryAtRunner(cGnss, { now: () => gClock, sleep: gSleep });
  const eGnss = new FactoryTestEngine({
    client: cGnss,
    runner: rGnss,
    now: () => gClock,
    sleep: gSleep,
    gnssSampleGapMs: 10,
    gnssPollIntervalMs: 20,
    gnssTimeoutMs: 50
  });
  await eGnss.runSingle("gnss");
  assert.equal(eGnss.items.gnss.subchecks[0].status, "pass", "无天线冷启动 $CFGSYS*1B 双向握手应为绿");
  assert.equal(eGnss.items.gnss.subchecks[1].status, "pass", "无天线冷启动 nmea_ok 校验和帧流应为绿");
  assert.equal(eGnss.items.gnss.subchecks[2].status, "fail", "无天线冷启动定位子项应为红");

  // Break PA3 TX while RX still streams NMEA -> 2A must immediately FAIL!
  probeOk = false;
  await eGnss.runSingle("gnss");
  assert.equal(eGnss.items.gnss.subchecks[0].status, "fail", "PA3 TX 断开时当轮 PROBE 必须失败标红");
  rGnss.dispose();

  // 4c. Old MCU firmware without factory_v2 capability -> MUST NOT send AT+MCUFLASHTEST? or AT+MCUFLASHTEST
  const cOldFw = new MockSerialClient(text => {
    if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
    if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"udp\":true,\"raw_max\":256}\r\nOK\r\n";
    if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUVER?\r\n") return "\r\n+MCUVER:{\"boot_id\":1,\"uid\":\"11223344556677889900AABB\",\"fw\":\"V3.0.0\"}\r\nOK\r\n";
    if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
    if (text === "AT+MCUFLASH?\r\n") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
    if (text === "AT+MCUSELFTEST?\r\n") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
    return "\r\nOK\r\n";
  });
  const rOldFw = new FactoryAtRunner(cOldFw);
  const eOldFw = new FactoryTestEngine({ client: cOldFw, runner: rOldFw });
  await eOldFw.runSingle("flash");
  assert.equal(eOldFw.items.flash.status, "fail");
  assert.equal(eOldFw.items.flash.failureClass, RESULT_CATEGORY.STATION_NOT_READY);
  assert.equal(
    cOldFw.writes.some(w => w.includes("MCUFLASHTEST")),
    false,
    "旧版 MCU 固件未声明 factory_v2 时，严禁发送任何带副作用风险的 MCUFLASHTEST 指令"
  );
  rOldFw.dispose();
});

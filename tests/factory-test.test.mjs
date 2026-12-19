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
  isValidMcuUid,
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
    this.linkCounters = { rxBytes: 0, noiseBytes: 0, recoverableErrors: 0, framing: 0, parity: 0, breakErr: 0, overrun: 0 };
  }

  getLinkCounters() {
    return { ...this.linkCounters };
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

test("P0-3 工厂 RS232 严格 MCU 诊断契约：缺能力、缺 rx_diag_ok、ORE 增加(PC=0)、代次跳变、总数不一致、XYZ/重复OK均拦截", async () => {
  const makeCase = async ({ cap, before, after, extraVer1 = "", missingLines = false, pcErrDelta = 0 }) => {
    let probeIdx = 0;
    const client = new MockSerialClient(text => {
      if (text === "AT+MCUCAP?\r\n") return `\r\n+MCUCAP:${JSON.stringify(cap)}\r\nOK\r\n`;
      if (text === "AT+MCUBAUDPROBE?\r\n") {
        probeIdx += 1;
        const snap = probeIdx === 1 ? before : after;
        return `\r\n+MCUBAUDPROBE:${JSON.stringify(snap)}\r\nOK\r\n`;
      }
      if (text === "AT+MCUVER?\r\n") return `\r\n+MCUVER:{"boot_id":1,"uid":"00112233445566778899AABB","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n${extraVer1}`;
      if (text === "AT+MCURS232?\r\n") return `\r\n+MCURS232:{"saved_baud":19200,"effective_baud":19200,"format":"8N1","persisted":true}\r\nOK\r\n`;
      if (text === "AT+MCUSN?\r\n") return `\r\n+MCUSN:{"sn":"S1"}\r\nOK\r\n`;
      return "\r\nOK\r\n";
    }, 19200);
    const runner = new FactoryAtRunner(client);
    const engine = new FactoryTestEngine({ client, runner });
    if (missingLines) {
      const origExec = engine.runner.exec.bind(engine.runner);
      engine.runner.exec = async (cmd, opts) => {
        const r = await origExec(cmd, opts);
        if (cmd === "AT+MCUSN?") { delete r.lines; delete r.rawLines; }
        return r;
      };
    } else if (pcErrDelta > 0) {
      const origExec = engine.runner.exec.bind(engine.runner);
      engine.runner.exec = async (cmd, opts) => {
        const r = await origExec(cmd, opts);
        if (cmd === "AT+MCUSN?") client.linkCounters.recoverableErrors += pcErrDelta;
        return r;
      };
    }
    const item = engine.items.rs232;
    try {
      await engine.testRs232(item, engine.roundSeq);
      return { passed: true };
    } catch (e) {
      return { passed: false, message: e.message };
    } finally {
      runner.dispose();
    }
  };

  const goodCap = { baud_probe: 1, link_chk: 1, rx_error_counters: true };
  const goodSnap = { ver: 1, state: "IDLE", rx_fe: 0, rx_pe: 0, rx_ore: 0, dma_ovf: 0, dma_err: 0, rx_epoch: 0, rx_err: 0, base_rx_err: 0, rx_diag_ok: true, err: "NONE" };

  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: goodSnap })).passed, true);
  assert.equal((await makeCase({ cap: { baud_probe: 1, link_chk: 1 }, before: goodSnap, after: goodSnap })).passed, false);
  const { rx_diag_ok: _omitted, ...noDiagFlag } = goodSnap;
  assert.equal((await makeCase({ cap: goodCap, before: noDiagFlag, after: noDiagFlag })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: { ...goodSnap, rx_ore: 1, rx_err: 1 } })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: { ...goodSnap, rx_epoch: 1 } })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: { ...goodSnap, rx_ore: 1, rx_err: 0 } })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: goodSnap, extraVer1: "XYZ\r\n" })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: goodSnap, extraVer1: "OK\r\n" })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: goodSnap, missingLines: true })).passed, false);
  assert.equal((await makeCase({ cap: goodCap, before: goodSnap, after: goodSnap, pcErrDelta: 1 })).passed, false);
});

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
  assert.equal(parseModemFirmware(["123456789", "OK"]), null);

  assert.equal(parseModemImei(["+CGSN: \"862130042600001\"", "OK"]), "862130042600001");
  assert.equal(parseModemImei(["862130042600001", "OK"]), "862130042600001");
  assert.equal(parseModemImei(["yixing_249_005", "OK"]), null);
  assert.equal(parseModemImei(["000000000000000", "OK"]), null);
  assert.equal(parseModemImei(["111111111111111", "OK"]), null);
  assert.equal(parseModemImei(["+CGSN: \"000000000000000\"", "OK"]), null);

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
          return "\r\n+MCUCAP:{\"udp\":true,\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true,\"raw_max\":256}\r\nOK\r\n";
        case "AT+MCUMODE?\r\n":
          return `\r\n+MCUMODE:{"saved":${savedMode},"effective":${mode},"revision":2,"persisted":true,"flash_valid":true}\r\nOK\r\n`;
        case "AT+MCUMODE=0\r\n":
          mode = 0;
          savedMode = 0;
          inMaint = false;
          return "\r\n+MCUAPPLY:{\"state\":\"APPLIED\",\"rev\":3,\"mode\":0,\"saved\":0,\"persisted\":true}\r\nOK\r\n";
        case "AT+MCUSTAT?\r\n":
          return `\r\n+MCUSTAT:{"mode":${mode},"ram_blocks":${ramBlocks},"ram_bytes":256,"building_bytes":0,"flash_pending":${flashPending}}\r\nOK\r\n`;
        case "AT+MCUBAUDPROBE?\r\n":
          return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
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
            return `\r\n+MCUBTIDENT:{"terminal_sn":"NTN26120001","modem_sn":"","imei":"","mac":"C8:47:8C:12:34:56","mode":"AUTO","desired":"NTN-Terminal-3456","applied":"NTN-Terminal-3456","source":"BT_MAC","state":"APPLIED","link_version":1,"connected":false,"conn_flags":0,"reply_age_ms":120,"ae10_supported":true,"ae10":"00000000","ctrl_token":"","reply_id":${btReplySeq},"poll_ok":true,"poll_req_id":${btReplySeq},"poll_reply_id":${btReplySeq},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
          }
          return `\r\n+MCUBTIDENT:{"terminal_sn":"NTN26120001","modem_sn":"yixing_249_005","imei":"862130042600001","mac":"C8:47:8C:12:34:56","mode":"AUTO","desired":"NTN-Terminal-862130042600001","applied":"NTN-Terminal-862130042600001","source":"IMEI","state":"APPLIED","link_version":1,"connected":${bleConnected},"conn_flags":${bleConnected ? 2 : 0},"reply_age_ms":80,"ae10_supported":true,"ae10":"${ae10Hex}","ctrl_token":"","reply_id":${btReplySeq},"poll_ok":true,"poll_req_id":${btReplySeq},"poll_reply_id":${btReplySeq},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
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
      initialReplyId: 1,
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
      initialReplyId: 1,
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
      initialReplyId: 1,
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
      initialReplyId: 1,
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
  let btReplySeq3 = 0;

  const client = new MockSerialClient(text => {
    if (text.startsWith("AT+MCURND=")) {
      mcuRamRound = text.slice("AT+MCURND=".length).trim();
      return `\r\n+MCURND:{"round":"${mcuRamRound}"}\r\nOK\r\n`;
    }
    if (text === "AT+MCURND?\r\n") return `\r\n+MCURND:{"round":"${mcuRamRound}"}\r\nOK\r\n`;
    if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
    if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUBAUDPROBE?\r\n") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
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
      btReplySeq3 += 1;
      return `\r\n+MCUBTIDENT:{"imei":"862130042600001","mac":"C8:47:8C:12:34:56","mode":"AUTO","desired":"NTN-Terminal-862130042600001","applied":"NTN-Terminal-862130042600001","source":"IMEI","state":"APPLIED","link_version":1,"connected":false,"conn_flags":0,"reply_age_ms":50,"ae10_supported":true,"ae10":"00000000","reply_id":${btReplySeq3},"poll_ok":true,"poll_req_id":${btReplySeq3},"poll_reply_id":${btReplySeq3},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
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
  assert.equal(afterSwap.verdict, "ABORTED", "换板拦截后 verdict 应为 ABORTED，不得默默退回空白 PENDING");
  assert.equal(afterSwap.resultCategory, RESULT_CATEGORY.ROUND_ABORTED);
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
  assert.equal(afterSameBoardReboot.verdict, "ABORTED", "同板重启拦截后 verdict 应为 ABORTED");
  assert.equal(afterSameBoardReboot.resultCategory, RESULT_CATEGORY.ROUND_ABORTED);
  assert.ok(engine.roundEvidenceLogs.some(l => l.includes("ABORT") || l.includes("重启")), "应在证据日志保留明确中止原因");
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
  // 4a. NTN MKBAND? / MKEARFCN? read error, format error, and mismatch (including real multi-band & default 0) -> 0 writes, 0 MKRB
  for (const [bandReply, earfcnReply, expectedCategory] of [
    ["\r\nERROR\r\n", "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n", RESULT_CATEGORY.DUT_TEST_FAIL],
    ["\r\n+MKBAND:   \r\nOK\r\n", "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n", RESULT_CATEGORY.DUT_TEST_FAIL],
    ["\r\n+MKBAND: 255\r\nOK\r\n", "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n", RESULT_CATEGORY.STATION_NOT_READY],
    ["\r\n+MKBAND:23,249,255,256\r\nOK\r\n", "\r\n+MKEARFCN:0\r\nOK\r\n", RESULT_CATEGORY.STATION_NOT_READY]
  ]) {
    const c = new MockSerialClient(text => {
      if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
      if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (text === "AT+MCUBAUDPROBE?\r\n") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (text === "AT+MCUVER?\r\n") return "\r\n+MCUVER:{\"boot_id\":1,\"uid\":\"11223344556677889900AABB\",\"fw\":\"V3.0.0\"}\r\nOK\r\n";
      if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
      if (text === "AT+MCUPWR?\r\n") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (text === "AT+CGMR\r\n") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (text === "AT+CGSN=1\r\n") return "\r\n+CGSN: \"862130042600001\"\r\nOK\r\n";
      if (text === "AT+CPIN?\r\n") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (text === "AT+MKBAND?\r\n") return bandReply;
      if (text === "AT+MKEARFCN?\r\n") return earfcnReply;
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
    if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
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

test("【V1.2 P0-1 回归】PC BLE 四证：缺失 ae10_supported、缺失/为0/重复 reply_id 与缺 initialReplyId 均不得误判通过", async () => {
  const prevNav = globalThis.navigator;
  let lastBleWrite = null;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      bluetooth: {
        async getAvailability() { return true; },
        async requestDevice() {
          lastBleWrite = null;
          return {
            name: "NTN-Terminal-862130042600001",
            gatt: {
              connected: true,
              disconnect() {},
              async connect() {
                return {
                  async getPrimaryService(uuid) {
                    if (uuid === 0x1800) {
                      return {
                        async getCharacteristic() {
                          return { async readValue() { return new TextEncoder().encode("NTN-Terminal-862130042600001"); } };
                        }
                      };
                    }
                    if (uuid === 0xae30) {
                      return {
                        async getCharacteristic() {
                          return {
                            async writeValueWithResponse(buf) { lastBleWrite = new Uint8Array(buf); },
                            async readValue() { return new DataView(lastBleWrite.buffer); }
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

  const bleConnector = createBrowserBluetoothConnector({
    openPhoneDialog() {},
    updatePhoneDialogCountdown() {},
    closePhoneDialog() {},
    async promptPcBtGesture() { return { device: null }; }
  });
  const writtenHex = () => Array.from(lastBleWrite ?? [0, 0, 0, 0], b => b.toString(16).padStart(2, "0")).join("").toUpperCase();

  try {
    const passBle = await bleConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      initialReplyId: 10,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true, conn_flags: 2, reply_age_ms: 40, ae10_supported: true, ae10: writtenHex(), reply_id: 11
      })
    });
    assert.equal(passBle.ok, true);

    const missingCap = await bleConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      initialReplyId: 10,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true, conn_flags: 2, reply_age_ms: 40, ae10: writtenHex(), reply_id: 11
      })
    });
    assert.equal(missingCap.ok, false, "缺少 ae10_supported 时禁止误判通过");

    const missingNextId = await bleConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      initialReplyId: 10,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true, conn_flags: 2, reply_age_ms: 40, ae10_supported: true, ae10: writtenHex()
      })
    });
    assert.equal(missingNextId.ok, false, "写令牌后缺少 reply_id 时禁止误判通过");

    const zeroNextId = await bleConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      initialReplyId: 10,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true, conn_flags: 2, reply_age_ms: 40, ae10_supported: true, ae10: writtenHex(), reply_id: 0
      })
    });
    assert.equal(zeroNextId.ok, false, "写令牌后 reply_id=0 时禁止误判通过");

    const missingInitId = await bleConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true, conn_flags: 2, reply_age_ms: 40, ae10_supported: true, ae10: writtenHex(), reply_id: 11
      })
    });
    assert.equal(missingInitId.ok, false, "缺失起始 initialReplyId 时禁止误判通过");

    const sameReplyId = await bleConnector.verifyAirConnection({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "C8:47:8C:12:34:56",
      strategy: "auto",
      initialReplyId: 10,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({
        connected: true, conn_flags: 2, reply_age_ms: 40, ae10_supported: true, ae10: writtenHex(), reply_id: 10
      })
    });
    assert.equal(sameReplyId.ok, false, "reply_id 与起始值相同时禁止误判通过");
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }
});
test("【V1.2 P0-2 回归】96-bit 硅片 UID 格式校验：初次绑定、RS232 首尾帧及复核统一要求 24 位十六进制", async () => {
  assert.equal(isValidMcuUid("35473931ff125045ffff6014"), true);
  assert.equal(isValidMcuUid("X"), false);
  assert.equal(isValidMcuUid("35473931FF125045FFFF601G"), false);
  assert.equal(isValidMcuUid("35473931FF125045FFFF601"), false);

  for (const badUid of ["X", "00112233445566778899AABZ", "00112233445566778899AAB", ""]) {
    const cBadUid = new MockSerialClient(text => {
      if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
      if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (text === "AT+MCUBAUDPROBE?\r\n") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (text === "AT+MCUVER?\r\n") return `\r\n+MCUVER:{"boot_id":10,"uid":"${badUid}","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n`;
      if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
      if (text === "AT+MCURS232?\r\n") return "\r\n+MCURS232:{\"saved_baud\":19200,\"effective_baud\":19200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
      return "\r\nOK\r\n";
    });
    const rBad = new FactoryAtRunner(cBadUid, { sleep: async () => {} });
    const eBad = new FactoryTestEngine({ client: cBadUid, runner: rBad, sleep: async () => {} });
    const resBad = await eBad.runSingle("rs232");
    assert.equal(eBad.items.rs232.status, "fail", `非法 UID (${badUid || "空"}) 不得让 RS232 通过`);
    assert.equal(resBad.resultCategory, RESULT_CATEGORY.DUT_TEST_FAIL);
    assert.equal(eBad.toReportObject().releaseEligible, false);
    rBad.dispose();
  }

  let rs232VerCalls = 0;
  const cMidBadUid = new MockSerialClient(text => {
    if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
    if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
    if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
    if (text === "AT+MCUVER?\r\n") {
      rs232VerCalls += 1;
      const uid = rs232VerCalls === 1 ? "35473931FF125045FFFF6014" : "35473931FF125045FFFF601G";
      return `\r\n+MCUVER:{"boot_id":10,"uid":"${uid}","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n`;
    }
    if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
    if (text === "AT+MCURS232?\r\n") return "\r\n+MCURS232:{\"saved_baud\":19200,\"effective_baud\":19200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
    return "\r\nOK\r\n";
  });
  const rMidBad = new FactoryAtRunner(cMidBadUid, { sleep: async () => {} });
  const eMidBad = new FactoryTestEngine({ client: cMidBadUid, runner: rMidBad, sleep: async () => {} });
  await eMidBad.runSingle("rs232");
  assert.equal(eMidBad.items.rs232.status, "fail", "RS232 首尾帧出现非十六进制 UID 时必须失败");
  rMidBad.dispose();
});

test("【V1.2 P0-3 回归】已绑定蓝牙 MAC 及 UID 复核在局部重测/5项结单/在线导出三处入口全状态严格阻断", async () => {
  function makeMacScenarioEngine({ initialMac = "C8:47:8C:12:34:56", getNextFlashFail = () => false, getBtMode = () => "VALID" }) {
    let mcuRoundToken = "";
    let gnssCalls = 0;
    let flashRunCount = 0;
    let uidMode = "VALID";
    let btReplySeqMac = 0;
    const client = new MockSerialClient(text => {
      if (text.startsWith("AT+MCURND=")) {
        mcuRoundToken = text.slice("AT+MCURND=".length).trim();
        return `\r\n+MCURND:{"round":"${mcuRoundToken}"}\r\nOK\r\n`;
      }
      if (text === "AT+MCURND?\r\n") return `\r\n+MCURND:{"round":"${mcuRoundToken}"}\r\nOK\r\n`;
      if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (text === "AT+MCUBAUDPROBE?\r\n") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (text === "AT+MCUVER?\r\n") {
        const uid = uidMode === "INVALID" ? "X" : "35473931FF125045FFFF6014";
        return `\r\n+MCUVER:{"boot_id":88,"uid":"${uid}","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n`;
      }
      if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
      if (text === "AT+MCURS232?\r\n") return "\r\n+MCURS232:{\"saved_baud\":19200,\"effective_baud\":19200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
      if (text === "AT+MCUPWR?\r\n") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (text === "AT+MCUGNSS=PROBE\r\n") return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":10,\"reply\":\"CFGMSG,0,0,1:$OK\"}\r\nOK\r\n";
      if (text === "AT+MCUGNSS?\r\n") {
        gnssCalls += 1;
        return `\r\n+MCUGNSS:{"configured":true,"valid":true,"age_ms":100,"lat_e7":300000000,"lon_e7":1200000000,"sats":8,"fix_quality":1,"rx_bytes":${gnssCalls * 300},"sentences":10,"nmea_ok":${gnssCalls * 4},"rmc_ok":${gnssCalls * 2},"gga_ok":${gnssCalls * 2},"crc_err":0}\r\nOK\r\n`;
      }
      if (text === "AT+CGMR\r\n") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (text === "AT+CGSN=1\r\n") return "\r\n+CGSN: \"862130042600001\"\r\nOK\r\n";
      if (text === "AT+CPIN?\r\n") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (text === "AT+MKBAND?\r\n") return "\r\n+MKBAND: 249\r\nOK\r\n";
      if (text === "AT+MKEARFCN?\r\n") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
      if (text === "AT+CEREG?\r\n") return "\r\n+CEREG: 2,1\r\nOK\r\n";
      if (text.startsWith("AT+MCUBTIDENT")) {
        const mode = getBtMode();
        if (mode === "ERROR") return "\r\nERROR\r\n";
        btReplySeqMac += 1;
        const mac = mode === "EMPTY" ? ""
          : mode === "INVALID" ? "00:00:00:00:00:00"
          : mode === "SWAPPED" ? "D0:11:22:33:44:55"
          : initialMac;
        return `\r\n+MCUBTIDENT:{"imei":"862130042600001","mac":"${mac}","mode":"AUTO","desired":"NTN-Terminal-862130042600001","applied":"NTN-Terminal-862130042600001","source":"IMEI","state":"APPLIED","link_version":1,"connected":false,"conn_flags":0,"reply_age_ms":50,"ae10_supported":true,"ae10":"00000000","reply_id":${btReplySeqMac},"poll_ok":true,"poll_req_id":${btReplySeqMac},"poll_reply_id":${btReplySeqMac},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
      }
      if (text === "AT+MCUFLASH?\r\n") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
      if (text === "AT+MCUSELFTEST?\r\n") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
      if (text === "AT+MCUFLASHTEST=RUN\r\n") {
        flashRunCount += 1;
        return getNextFlashFail()
          ? "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":false,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":0,\"neighbor64_ok\":true,\"stage\":\"ERASE_BLANK\",\"err\":-5,\"elapsed_ms\":15}\r\nOK\r\n"
          : "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":44}\r\nOK\r\n";
      }
      return "\r\nOK\r\n";
    });
    const runner = new FactoryAtRunner(client, { sleep: async () => {} });
    const engine = new FactoryTestEngine({
      client,
      runner,
      sleep: async () => {},
      gnssSampleGapMs: 5,
      btConnector: { async verifyAirConnection() { return { ok: true, mode: "PC_BLE", summary: "OK" }; } }
    });
    return {
      engine,
      runner,
      getFlashRunCount: () => flashRunCount,
      setUidInvalid: flag => { uidMode = flag ? "INVALID" : "VALID"; }
    };
  }

  // Entry 1: Partial retest inheritance (4 PASS w/ btMac + Flash FAIL -> fault on retest)
  for (const faultMode of ["EMPTY", "INVALID", "ERROR", "SWAPPED"]) {
    let btMode = "VALID";
    let flashFail = true;
    const h = makeMacScenarioEngine({ getNextFlashFail: () => flashFail, getBtMode: () => btMode });
    const r0 = await h.engine.runAll();
    assert.equal(r0.passCount, 4);
    assert.equal(h.getFlashRunCount(), 1);
    btMode = faultMode;
    flashFail = false;
    const afterRetest = await h.engine.runFailedOnly();
    assert.equal(h.getFlashRunCount(), 1, `局部重测复核发现 MAC=${faultMode} 时不得继续重测 Flash`);
    assert.notEqual(afterRetest.verdict, "OK");
    assert.equal(h.engine.toReportObject().releaseEligible, false);
    assert.ok(h.engine.roundEvidenceLogs.some(l => l.includes("MAC") || l.includes("ABORT")), "局部重测拦截必须记录明确原因");
    if (faultMode === "SWAPPED") {
      assert.equal(afterRetest.verdict, "ABORTED");
      assert.equal(h.engine.historyRounds.at(-1).sealedReason, "DUT_BTMAC_CHANGED");
      assert.equal(h.engine.historyRounds.at(-1).releaseEligible, false);
    } else {
      assert.equal(afterRetest.verdict, "FAILED");
      assert.equal(afterRetest.resultCategory, RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    h.runner.dispose();
  }

  // Entry 2: 5/5 final signoff before turning green (bt runs before gnss in BATCH_EXEC_ORDER; flip btMode during final signoff)
  for (const faultMode of ["EMPTY", "INVALID", "ERROR", "SWAPPED"]) {
    let btPollCounter = 0;
    const h = makeMacScenarioEngine({
      getBtMode: () => {
        btPollCounter += 1;
        // call #1 is inside testBluetooth (activePoll), call #2 is inside verifySameRoundAndDut("5/5结单前终态复核")
        return btPollCounter >= 2 ? faultMode : "VALID";
      }
    });
    const res = await h.engine.runAll();
    assert.notEqual(res.verdict, "OK", `5/5 结单复核遇 MAC=${faultMode} 不得亮绿`);
    assert.equal(h.engine.toReportObject().releaseEligible, false);
    assert.ok(h.engine.roundEvidenceLogs.some(l => l.includes("MAC") || l.includes("ABORT")));
    if (faultMode === "SWAPPED") {
      assert.equal(res.verdict, "ABORTED");
      assert.equal(h.engine.historyRounds.at(-1).sealedReason, "DUT_BTMAC_CHANGED");
      assert.equal(h.engine.historyRounds.at(-1).releaseEligible, false);
    } else {
      assert.equal(res.verdict, "FAILED");
      assert.equal(res.resultCategory, RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    h.runner.dispose();
  }

  // Entry 3: Online qualified export (all 5 PASS -> MAC fault OR invalid UID on verifyAndExportCurrentReport)
  for (const faultMode of ["EMPTY", "INVALID", "ERROR", "SWAPPED"]) {
    let btMode = "VALID";
    const h = makeMacScenarioEngine({ getBtMode: () => btMode });
    const res = await h.engine.runAll();
    assert.equal(res.verdict, "OK");
    assert.equal(h.engine.toReportObject().releaseEligible, true);

    btMode = faultMode;
    await assert.rejects(() => h.engine.verifyAndExportCurrentReport());
    const afterCatch = h.engine.computeResult();
    assert.notEqual(afterCatch.verdict, "OK", `导出复核捕获 MAC=${faultMode} 后状态不得仍为 OK`);
    assert.equal(h.engine.toReportObject().releaseEligible, false);
    assert.ok(h.engine.roundEvidenceLogs.some(l => l.includes("MAC") || l.includes("ABORT")));
    if (faultMode === "SWAPPED") {
      assert.equal(afterCatch.verdict, "ABORTED");
      assert.equal(h.engine.historyRounds.at(-1).sealedReason, "DUT_BTMAC_CHANGED");
      assert.equal(h.engine.historyRounds.at(-1).releaseEligible, false);
    } else {
      assert.equal(afterCatch.verdict, "FAILED");
      assert.equal(afterCatch.resultCategory, RESULT_CATEGORY.DUT_TEST_FAIL);
      assert.equal(h.engine.historyRounds.length, 0);
    }
    h.runner.dispose();
  }

  // Entry 3 + UID invalid format during online export recheck
  {
    const h = makeMacScenarioEngine({});
    const res = await h.engine.runAll();
    assert.equal(res.verdict, "OK");
    h.setUidInvalid(true);
    await assert.rejects(() => h.engine.verifyAndExportCurrentReport());
    assert.equal(h.engine.computeResult().verdict, "FAILED");
    assert.equal(h.engine.toReportObject().releaseEligible, false);
    h.runner.dispose();
  }
});

test("【V1.2 P0-4 回归】模式失效封存防跨板/重启继承、UART4 离线/超龄/未刷新 MAC 拦截、16位请求号与字符串类型校验", async () => {
  const boards = {
    A: { uid: "111111111111111111111111", mac: "C8:47:8C:12:34:56", imei: "862130042600001", bootId: 88 },
    B: { uid: "222222222222222222222222", mac: "D0:11:22:33:44:55", imei: "862130042600002", bootId: 89 }
  };

  function makeCompositeStation() {
    let board = "A";
    let mode = 0;
    let marker = "";
    let gnssCalls = 0;
    let flashFail = true;
    let offlineMode = "ONLINE"; // ONLINE | LINK_TIMEOUT | STALE_AGE | UNFRESH_ID | MAC_ARRAY | MAC_OBJ
    let uidOverride = null;
    let hasUidOverride = false;
    let idSeq = 10;
    let fixedBeforeId = null;
    let fixedAfterId = null;
    let expectAdvanceBtId = false;
    let activeToken = null;
    const cmdTrace = [];
    let flashRunCount = 0;

    const client = new MockSerialClient(text => {
      const cmd = text.trim();
      cmdTrace.push([board, cmd]);
      const dev = boards[board];
      if (cmd.startsWith("AT+MCURND=")) {
        marker = cmd.slice("AT+MCURND=".length);
        return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCURND?") return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`;
      if (cmd === "AT+MCUCAP?") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUSTAT?") return "\r\n+MCUSTAT:{\"ram_blocks\":0,\"ram_bytes\":0,\"building_bytes\":0,\"flash_pending\":0}\r\nOK\r\n";
      if (cmd === "AT+MCUMODE?") return `\r\n+MCUMODE:{"saved":0,"effective":${mode},"revision":1,"persisted":${mode === 0}}\r\nOK\r\n`;
      if (cmd === "AT+MCUBAUDPROBE?") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (cmd === "AT+MCUVER?") {
        const uidVal = hasUidOverride ? uidOverride : dev.uid;
        return `\r\n+MCUVER:${JSON.stringify({ boot_id: dev.bootId, uid: uidVal, fw: "V3.0.0", hw: "V2" })}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCUSN?") return "\r\n+MCUSN:{\"sn\":\"\"}\r\nOK\r\n";
      if (cmd === "AT+MCUOTASTAT?") return "\r\n+MCUOTASTAT:{\"build\":\"c34d9082c67055be65279b36437f95f1\",\"confirmed\":true}\r\nOK\r\n";
      if (cmd === "AT+MCURS232?") return "\r\n+MCURS232:{\"saved_baud\":115200,\"effective_baud\":115200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUPWR?") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS=PROBE") return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":12,\"reply\":\"CFGMSG,0,0,1:$OK\"}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS?") {
        gnssCalls += 1;
        return `\r\n+MCUGNSS:{"configured":true,"valid":true,"age_ms":100,"lat_e7":300000000,"lon_e7":1200000000,"sats":8,"fix_quality":1,"rx_bytes":${gnssCalls * 300},"nmea_ok":${gnssCalls * 4},"rmc_ok":${gnssCalls * 2},"gga_ok":${gnssCalls * 2},"crc_err":0}\r\nOK\r\n`;
      }
      if (cmd === "AT" || cmd === "ATE0") return "\r\nOK\r\n";
      if (cmd === "AT+CGMR") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (cmd === "AT+CGSN=1") return `\r\n+CGSN: "${dev.imei}"\r\nOK\r\n`;
      if (cmd === "AT+CPIN?") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (cmd === "AT+MKBAND?") return "\r\n+MKBAND: 249\r\nOK\r\n";
      if (cmd === "AT+MKEARFCN?") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
      if (cmd === "AT+CEREG?") return "\r\n+CEREG: 2,1\r\nOK\r\n";
      if (cmd.startsWith("AT+MCUBTIDENT")) {
        const isPoll = cmd === "AT+MCUBTIDENT=POLL";
        let rid;
        if (activeToken === null && fixedBeforeId !== null) rid = fixedBeforeId;
        else if (activeToken !== null && fixedAfterId !== null) {
          rid = fixedAfterId;
          if (expectAdvanceBtId && typeof fixedAfterId === "number" && Number.isInteger(fixedAfterId) && fixedAfterId >= 1 && fixedAfterId <= 65535) {
            idSeq = fixedAfterId;
            fixedAfterId = null;
            fixedBeforeId = null;
          }
        } else if (offlineMode === "UNFRESH_ID") rid = idSeq;
        else { idSeq = idSeq >= 65535 ? 1 : idSeq + 1; rid = idSeq; }
        const macVal = offlineMode === "MAC_ARRAY" ? [dev.mac]
          : offlineMode === "MAC_OBJ" ? { value: dev.mac }
          : dev.mac;
        const linkVer = offlineMode === "LINK_TIMEOUT" ? 0 : 1;
        const ageMs = offlineMode === "LINK_TIMEOUT" ? 4294967295 : offlineMode === "STALE_AGE" ? 3001 : 20;
        const stateStr = offlineMode === "LINK_TIMEOUT" ? "LINK_TIMEOUT" : "APPLIED";
        const afterBle = isPoll && activeToken !== null;
        return `\r\n+MCUBTIDENT:${JSON.stringify({
          mac: macVal, imei: dev.imei, mode: "AUTO", state: stateStr,
          applied: offlineMode === "LINK_TIMEOUT" ? "" : `NTN-Terminal-${dev.imei}`,
          desired: `NTN-Terminal-${dev.imei}`,
          link_version: linkVer, reply_age_ms: ageMs,
          connected: afterBle, conn_flags: afterBle ? 2 : 0,
          ae10_supported: true, ae10: afterBle ? activeToken : "00000000",
          reply_id: rid,
          poll_ok: true,
          poll_req_id: rid,
          poll_reply_id: rid,
          poll_fallback: false,
          poll_result: "OK"
        })}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCUFLASH?") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
      if (cmd === "AT+MCUSELFTEST?") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUFLASHTEST=RUN") {
        flashRunCount += 1;
        return flashFail
          ? "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":false,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":0,\"neighbor64_ok\":true,\"stage\":\"ERASE_BLANK\",\"err\":-5,\"elapsed_ms\":15}\r\nOK\r\n"
          : "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":44}\r\nOK\r\n";
      }
      return "\r\nOK\r\n";
    }, 115200);

    const runner = new FactoryAtRunner(client, { sleep: async () => {} });
    const connector = createBrowserBluetoothConnector({});
    connector.verifyAirConnection = ctx => connector.verifyWithPcWebBluetooth(ctx);
    connector.requestTargetDevice = async name => ({
      name,
      gatt: {
        async connect() {
          return {
            async getPrimaryService(uuid) {
              if (uuid === 0x1800) throw new Error("No 0x1800");
              return {
                async getCharacteristic() {
                  return {
                    async writeValueWithResponse(bytes) {
                      activeToken = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
                    },
                    async readValue() {
                      const out = new Uint8Array(4);
                      for (let i = 0; i < 4; i += 1) out[i] = Number.parseInt(activeToken.slice(i * 2, i * 2 + 2), 16);
                      return out;
                    }
                  };
                }
              };
            }
          };
        }
      }
    });
    const engine = new FactoryTestEngine({
      client, runner, btConnector: connector, gnssSampleGapMs: 1, sleep: async () => {}
    });
    return {
      engine, runner, cmdTrace,
      setBoard: b => { board = b; },
      bumpBootA: () => { boards.A.bootId += 1; },
      setMode: m => { mode = m; },
      setMarker: m => { marker = m; },
      setFlashFail: f => { flashFail = f; },
      setOfflineMode: o => { offlineMode = o; },
      setUidOverride: u => { uidOverride = u; hasUidOverride = true; },
      setBleIds: (b, a, advance = false) => { fixedBeforeId = b; fixedAfterId = a; expectAdvanceBtId = advance; activeToken = null; },
      getFlashRuns: () => flashRunCount
    };
  }

  // 1. Mode loss followed by board swap OR same-board reboot MUST NEVER inherit old round results
  for (const kind of ["swap_runFailedOnly", "swap_runSingleFlash", "reboot_runFailedOnly", "reboot_runSingleFlash"]) {
    const st = makeCompositeStation();
    const first = await st.engine.runAll();
    const oldRound = st.engine.roundId;
    assert.equal(first.passCount, 4);

    st.setFlashFail(false);
    st.setMode(1);
    const lost = await st.engine.runFailedOnly();
    assert.equal(lost.verdict, "ABORTED", `${kind}: 模式失效时必须立即中止并封存旧轮`);
    assert.equal(st.engine.historyRounds.at(-1).sealedReason, "MODE0_LOST");
    assert.equal(st.engine.historyRounds.at(-1).releaseEligible, false);

    st.setMode(0);
    if (kind.startsWith("swap")) st.setBoard("B");
    else st.bumpBootA();
    st.setMarker("");
    const traceStart = st.cmdTrace.length;
    const flashBefore = st.getFlashRuns();

    const retry = kind.endsWith("runFailedOnly")
      ? await st.engine.runFailedOnly()
      : await st.engine.runSingle("flash");
    const postCmds = st.cmdTrace.slice(traceStart);

    assert.equal(
      postCmds.some(([, c]) => c === `AT+MCURND=${oldRound.replace("-", "_")}`),
      false,
      `${kind}: 严禁在模式失效后的新板/重启板上重放旧轮次标记`
    );
    assert.notEqual(retry.verdict, "OK", `${kind}: 绝不允许把 A 板 4 项继承拼成 5/5 OK`);
    const rep = st.engine.toReportObject();
    assert.equal(rep.releaseEligible, false);
    assert.equal(rep.summary.btMac, "", `${kind}: 不得混入旧板蓝牙 MAC`);
    assert.equal(rep.summary.ntnImei, "", `${kind}: 不得混入旧板 IMEI`);
    if (kind.endsWith("runFailedOnly")) {
      assert.equal(st.getFlashRuns(), flashBefore, `${kind}: 封存清空后 runFailedOnly 不得执行 Flash`);
    } else {
      assert.notEqual(rep.roundId, oldRound, `${kind}: 单项测 B 板必须开启新轮号`);
      assert.equal(retry.passCount, 1, `${kind}: 只测 Flash 时仅允许得 1/5`);
    }
    await assert.rejects(() => st.engine.verifyAndExportCurrentReport().then(r => {
      if (!r.releaseEligible) throw new Error("NOT_ELIGIBLE");
      return r;
    }));
    st.runner.dispose();
  }

  // 2. BLE request ID full flow: 65535 -> 1 wraparound passes; true / [10] / 65536 / [11] / duplicate fail
  for (const [bId, aId, expectOk] of [
    [65535, 1, true],
    [true, 11, false],
    [[10], 11, false],
    [10, 65536, false],
    [10, [11], false],
    [10, 10, false],
    [10, 0, false]
  ]) {
    const st = makeCompositeStation();
    st.setFlashFail(false);
    st.setBleIds(bId, aId, expectOk);
    const res = await st.engine.runAll();
    if (expectOk) {
      assert.equal(res.verdict, "OK", `合法回卷 ${bId}->${aId} 必须通过`);
      assert.equal(st.engine.toReportObject().releaseEligible, true);
    } else {
      assert.equal(st.engine.items.bt.status, "fail", `异常 BLE 请求号 ${JSON.stringify(bId)}->${JSON.stringify(aId)} 必须拦截`);
      assert.notEqual(res.verdict, "OK");
      assert.equal(st.engine.toReportObject().releaseEligible, false);
    }
    st.runner.dispose();
  }

  // 3. Offline / stale-age / unrefreshed POLL / non-string MAC & UID across Export
  for (const fault of ["LINK_TIMEOUT", "STALE_AGE", "UNFRESH_ID", "MAC_ARRAY", "MAC_OBJ"]) {
    const st = makeCompositeStation();
    st.setFlashFail(false);
    const okRes = await st.engine.runAll();
    assert.equal(okRes.verdict, "OK");
    assert.equal(st.engine.toReportObject().releaseEligible, true);

    st.setOfflineMode(fault);
    await assert.rejects(() => st.engine.verifyAndExportCurrentReport());
    assert.notEqual(st.engine.computeResult().verdict, "OK", `导出前注入 ${fault} 必须被拒`);
    assert.equal(st.engine.toReportObject().releaseEligible, false);
    st.runner.dispose();
  }

  for (const badField of [["111111111111111111111111"], { uid: "111111111111111111111111" }, 123456, null, undefined]) {
    const stInit = makeCompositeStation();
    stInit.setFlashFail(false);
    stInit.setUidOverride(badField);
    const rInit = await stInit.engine.runSingle("rs232");
    assert.equal(stInit.engine.items.rs232.status, "fail", `非法类型 UID=${JSON.stringify(badField)} 初次绑定不得通过`);
    assert.notEqual(rInit.verdict, "OK");
    stInit.runner.dispose();

    const stExp = makeCompositeStation();
    stExp.setFlashFail(false);
    const okExp = await stExp.engine.runAll();
    assert.equal(okExp.verdict, "OK");
    stExp.setUidOverride(badField);
    await assert.rejects(() => stExp.engine.verifyAndExportCurrentReport());
    assert.equal(stExp.engine.toReportObject().releaseEligible, false);
    stExp.runner.dispose();
  }

  // Also test partial retest inheritance blocked on LINK_TIMEOUT, UNFRESH_ID, MAC_ARRAY, and UID array
  for (const [faultLabel, setupFault] of [
    ["LINK_TIMEOUT", st => st.setOfflineMode("LINK_TIMEOUT")],
    ["STALE_AGE", st => st.setOfflineMode("STALE_AGE")],
    ["UNFRESH_ID", st => st.setOfflineMode("UNFRESH_ID")],
    ["MAC_ARRAY", st => st.setOfflineMode("MAC_ARRAY")],
    ["UID_ARRAY", st => st.setUidOverride(["111111111111111111111111"])]
  ]) {
    const st = makeCompositeStation();
    const r0 = await st.engine.runAll();
    assert.equal(r0.passCount, 4);
    st.setFlashFail(false);
    setupFault(st);
    const flashBefore = st.getFlashRuns();
    const r1 = await st.engine.runFailedOnly();
    assert.equal(st.getFlashRuns(), flashBefore, `局部重测遇 ${faultLabel} 不得执行 Flash`);
    assert.notEqual(r1.verdict, "OK");
    assert.equal(st.engine.toReportObject().releaseEligible, false);
    st.runner.dispose();
  }
});

test("【V1.2 P0-5 回归】主动 POLL 协议证明：实板断电后台编号跃迁(164->165无poll_ok)、失败POLL与编号失配在三入口首次即阻断", async () => {
  // Exact telemetry structure observed on COM8 when bt_identity_poll bumped reply_id 164->165 right before BT=0
  const legacyCachedOffPoll165 = '\r\n+MCUBTIDENT:{"terminal_sn":"","modem_sn":"yixing_249_008","imei":"862130042600001","mac":"A0:AE:AE:27:66:F0","mode":"AUTO","desired":"NTN-Terminal-862130042600001","applied":"NTN-Terminal-862130042600001","source":"IMEI","state":"APPLIED","link_version":1,"connected":false,"conn_flags":0,"reply_age_ms":879,"ae10_supported":false,"ae10":"","ctrl_token":"","reply_id":165,"last_error":0}\r\nOK\r\n';
  const legacyCached165MissingCap = '\r\n+MCUBTIDENT:{"terminal_sn":"","modem_sn":"yixing_249_008","imei":"862130042600001","mac":"A0:AE:AE:27:66:F0","mode":"AUTO","desired":"NTN-Terminal-862130042600001","applied":"NTN-Terminal-862130042600001","source":"IMEI","state":"APPLIED","link_version":1,"connected":false,"conn_flags":0,"reply_age_ms":879,"ae10_supported":true,"ae10":"00000000","ctrl_token":"","reply_id":165,"last_error":0}\r\nOK\r\n';

  function makeReplayEngine(overrideOnCall) {
    let pollIdx = 0;
    let idSeq = 160;
    let token = null;
    let marker = "";
    let flashFail = false;
    let flashRuns = 0;
    let gnssCalls = 0;
    const uid = "35473931FF125045FFFF6014";
    const mac = "A0:AE:AE:27:66:F0";
    const imei = "862130042600001";

    const client = new MockSerialClient(text => {
      const cmd = text.trim();
      if (cmd.startsWith("AT+MCURND=")) {
        marker = cmd.slice(10);
        return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCURND?") return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`;
      if (cmd === "AT+MCUCAP?") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUMODE?") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":61,\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUSTAT?") return "\r\n+MCUSTAT:{\"ram_blocks\":0,\"ram_bytes\":0,\"building_bytes\":0,\"flash_pending\":6}\r\nOK\r\n";
      if (cmd === "AT+MCUBAUDPROBE?") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (cmd === "AT+MCUVER?") return `\r\n+MCUVER:{"boot_id":707,"uid":"${uid}","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n`;
      if (cmd === "AT+MCUSN?") return "\r\n+MCUSN:{\"sn\":\"\"}\r\nOK\r\n";
      if (cmd === "AT+MCUOTASTAT?") return "\r\n+MCUOTASTAT:{\"build\":\"c34d9082c67055be65279b36437f95f1\",\"confirmed\":true}\r\nOK\r\n";
      if (cmd === "AT+MCURS232?") return "\r\n+MCURS232:{\"saved_baud\":115200,\"effective_baud\":115200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUPWR?") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS=PROBE") return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":12,\"reply\":\"CFGMSG,0,0,1:$OK\"}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS?") {
        gnssCalls += 1;
        return `\r\n+MCUGNSS:{"configured":true,"valid":true,"age_ms":100,"lat_e7":300000000,"lon_e7":1200000000,"sats":8,"fix_quality":1,"rx_bytes":${gnssCalls * 300},"nmea_ok":${gnssCalls * 4},"rmc_ok":${gnssCalls * 2},"gga_ok":${gnssCalls * 2},"crc_err":0}\r\nOK\r\n`;
      }
      if (cmd === "AT" || cmd === "ATE0") return "\r\nOK\r\n";
      if (cmd === "AT+CGMR") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (cmd === "AT+CGSN=1") return `\r\n+CGSN: "${imei}"\r\nOK\r\n`;
      if (cmd === "AT+CPIN?") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (cmd === "AT+MKBAND?") return "\r\n+MKBAND: 249\r\nOK\r\n";
      if (cmd === "AT+MKEARFCN?") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
      if (cmd === "AT+CEREG?") return "\r\n+CEREG: 2,1\r\nOK\r\n";
      if (cmd === "AT+MCUBTIDENT=POLL" || cmd === "AT+MCUBTIDENT?") {
        pollIdx += 1;
        const ov = overrideOnCall?.(pollIdx, idSeq, mac, imei, token);
        if (ov) return ov;
        idSeq = idSeq === 164 ? 166 : idSeq + 1; // default valid poll advances cleanly, leaving 165 unused for replay
        const rid = pollIdx === 2 ? 164 : idSeq;
        const after = cmd === "AT+MCUBTIDENT=POLL" && token !== null;
        return `\r\n+MCUBTIDENT:{"imei":"${imei}","mac":"${mac}","mode":"AUTO","desired":"NTN-Terminal-${imei}","applied":"NTN-Terminal-${imei}","source":"IMEI","state":"APPLIED","link_version":1,"connected":${after},"conn_flags":${after ? 2 : 0},"reply_age_ms":9,"ae10_supported":true,"ae10":"${after ? token : "00000000"}","ctrl_token":"","reply_id":${rid},"poll_ok":true,"poll_req_id":${rid},"poll_reply_id":${rid},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCUFLASH?") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
      if (cmd === "AT+MCUSELFTEST?") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUFLASHTEST=RUN") {
        flashRuns += 1;
        return flashFail
          ? "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":false,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":0,\"neighbor64_ok\":true,\"stage\":\"ERASE_BLANK\",\"err\":-5,\"elapsed_ms\":15}\r\nOK\r\n"
          : "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":44}\r\nOK\r\n";
      }
      return "\r\nOK\r\n";
    }, 115200);

    const runner = new FactoryAtRunner(client, { sleep: async () => {} });
    const connector = createBrowserBluetoothConnector({});
    connector.verifyAirConnection = ctx => connector.verifyWithPcWebBluetooth(ctx);
    connector.requestTargetDevice = async name => ({
      name,
      gatt: {
        async connect() {
          return {
            async getPrimaryService() {
              return {
                async getCharacteristic() {
                  return {
                    async writeValueWithResponse(bytes) {
                      token = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
                    },
                    async readValue() {
                      const out = new Uint8Array(4);
                      for (let i = 0; i < 4; i += 1) out[i] = Number.parseInt(token.slice(i * 2, i * 2 + 2), 16);
                      return out;
                    }
                  };
                }
              };
            }
          };
        }
      }
    });
    const engine = new FactoryTestEngine({
      client, runner, btConnector: connector, gnssSampleGapMs: 1, sleep: async () => {}
    });
    return {
      engine, runner,
      setFlashFail: f => { flashFail = f; },
      getFlashRuns: () => flashRuns
    };
  }

  for (const legacyPacket of [legacyCachedOffPoll165, legacyCached165MissingCap]) {
    // 1a. partial retest: must block on FIRST try with 0 additional Flash RUNs
    {
      const h = makeReplayEngine(idx => (idx >= 3 ? legacyPacket : null));
      h.setFlashFail(true);
      const r0 = await h.engine.runAll();
      assert.equal(r0.passCount, 4);
      const beforeRuns = h.getFlashRuns();
      h.setFlashFail(false);
      const retry = await h.engine.runFailedOnly();
      assert.equal(h.getFlashRuns(), beforeRuns, "后台跃迁断电缓存包不得通过局部重测前首次复核执行 Flash");
      assert.notEqual(retry.verdict, "OK");
      assert.equal(h.engine.toReportObject().releaseEligible, false);
      h.runner.dispose();
    }

    // 1b. 5/5 signoff: first runAll() must NOT turn OK or become releaseEligible
    {
      const h = makeReplayEngine(idx => (idx >= 3 ? legacyPacket : null));
      const res = await h.engine.runAll();
      assert.notEqual(res.verdict, "OK", "后台跃迁断电缓存包不得通过 5/5 结单首次亮绿");
      assert.equal(h.engine.toReportObject().releaseEligible, false);
      h.runner.dispose();
    }

    // 1c. online export: FIRST verifyAndExportCurrentReport() must reject and clear eligibility
    {
      const h = makeReplayEngine(idx => (idx >= 4 ? legacyPacket : null));
      const res = await h.engine.runAll();
      assert.equal(res.verdict, "OK");
      assert.equal(h.engine.toReportObject().releaseEligible, true);
      await assert.rejects(() => h.engine.verifyAndExportCurrentReport(), "后台跃迁断电缓存包首次导出必须被拦截");
      assert.equal(h.engine.toReportObject().releaseEligible, false);
      h.runner.dispose();
    }
  }

  // 2. New protocol explicit POLL error / mismatched poll_req_id / poll_ok:false on first try
  for (const badPollResp of [
    `\r\n+MCUBTIDENT:{"mac":"A0:AE:AE:27:66:F0","mode":"AUTO","state":"APPLIED","link_version":1,"reply_age_ms":9,"reply_id":165,"poll_ok":false,"poll_req_id":0,"poll_reply_id":0,"poll_fallback":false,"poll_result":"POWER_OFF"}\r\nERROR\r\n`,
    `\r\n+MCUBTIDENT:{"mac":"A0:AE:AE:27:66:F0","mode":"AUTO","state":"APPLIED","link_version":1,"reply_age_ms":510,"reply_id":165,"poll_ok":false,"poll_req_id":167,"poll_reply_id":0,"poll_fallback":true,"poll_result":"TIMEOUT"}\r\nERROR\r\n`,
    `\r\n+MCUBTIDENT:{"mac":"A0:AE:AE:27:66:F0","mode":"AUTO","state":"APPLIED","link_version":1,"reply_age_ms":9,"reply_id":165,"poll_ok":false,"poll_req_id":166,"poll_reply_id":0,"poll_fallback":false,"poll_result":"TX_FAIL"}\r\nERROR\r\n`,
    `\r\n+MCUBTIDENT:{"mac":"A0:AE:AE:27:66:F0","mode":"AUTO","state":"APPLIED","link_version":1,"reply_age_ms":9,"reply_id":165,"poll_ok":true,"poll_req_id":166,"poll_reply_id":165,"poll_fallback":false,"poll_result":"OK"}\r\nOK\r\n`
  ]) {
    const h = makeReplayEngine(idx => (idx >= 4 ? badPollResp : null));
    const res = await h.engine.runAll();
    assert.equal(res.verdict, "OK");
    await assert.rejects(() => h.engine.verifyAndExportCurrentReport());
    assert.equal(h.engine.toReportObject().releaseEligible, false);
    h.runner.dispose();
  }
});

test("【V1.2 P0-6 回归】手机辅助四路径（自动回退/手动选手机/PC转手机/令牌事务）统一校验主动 POLL 证明与目标 MAC", async () => {
  const prevNav = globalThis.navigator;
  let gnssCalls = 0;

  function makePhoneScenario({ mode, confirmFault }) {
    const uid = "35473931FF125045FFFF6014";
    const imei = "862130042600001";
    const targetMac = "C8:47:8C:12:34:56";
    const otherMac = "D0:11:22:33:44:55";
    let pollIdx = 0;
    let idSeq = 200;
    let marker = "";
    let shownChallenge = "";

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        bluetooth: {
          async getAvailability() { return mode === "pc_gesture_to_phone"; },
          async requestDevice() {
            const err = new Error("User gesture required");
            err.name = "SecurityError";
            throw err;
          }
        }
      }
    });

    const client = new MockSerialClient(text => {
      const cmd = text.trim();
      if (cmd.startsWith("AT+MCURND=")) { marker = cmd.slice(10); return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`; }
      if (cmd === "AT+MCURND?") return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`;
      if (cmd === "AT+MCUCAP?") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUMODE?") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUSTAT?") return "\r\n+MCUSTAT:{\"ram_blocks\":0,\"ram_bytes\":0,\"building_bytes\":0,\"flash_pending\":0}\r\nOK\r\n";
      if (cmd === "AT+MCUBAUDPROBE?") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (cmd === "AT+MCUVER?") return `\r\n+MCUVER:{"boot_id":88,"uid":"${uid}","fw":"V3.0.0","hw":"V2"}\r\nOK\r\n`;
      if (cmd === "AT+MCUSN?") return "\r\n+MCUSN:{\"sn\":\"\"}\r\nOK\r\n";
      if (cmd === "AT+MCUOTASTAT?") return "\r\n+MCUOTASTAT:{\"build\":\"c34d9082c67055be65279b36437f95f1\",\"confirmed\":true}\r\nOK\r\n";
      if (cmd === "AT+MCURS232?") return "\r\n+MCURS232:{\"saved_baud\":115200,\"effective_baud\":115200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUPWR?") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS=PROBE") return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":12,\"reply\":\"CFGMSG,0,0,1:$OK\"}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS?") {
        gnssCalls += 1;
        return `\r\n+MCUGNSS:{"configured":true,"valid":true,"age_ms":100,"lat_e7":300000000,"lon_e7":1200000000,"sats":8,"fix_quality":1,"rx_bytes":${gnssCalls * 300},"nmea_ok":${gnssCalls * 4},"rmc_ok":${gnssCalls * 2},"gga_ok":${gnssCalls * 2},"crc_err":0}\r\nOK\r\n`;
      }
      if (cmd === "AT" || cmd === "ATE0") return "\r\nOK\r\n";
      if (cmd === "AT+CGMR") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (cmd === "AT+CGSN=1") return `\r\n+CGSN: "${imei}"\r\nOK\r\n`;
      if (cmd === "AT+CPIN?") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (cmd === "AT+MKBAND?") return "\r\n+MKBAND: 249\r\nOK\r\n";
      if (cmd === "AT+MKEARFCN?") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
      if (cmd === "AT+CEREG?") return "\r\n+CEREG: 2,1\r\nOK\r\n";
      if (cmd === "AT+MCUBTIDENT=POLL" || cmd === "AT+MCUBTIDENT?") {
        pollIdx += 1;
        idSeq = idSeq >= 65535 ? 1 : idSeq + 1;
        const rid = idSeq;
        // call #1 is initial testBluetooth ident (always valid & matching), call #2 is phone confirm poll, call #3+ is normal recovery/recheck
        if (pollIdx === 2 && confirmFault !== "NONE") {
          if (confirmFault === "MISSING_PROOF") {
            return `\r\n+MCUBTIDENT:{"imei":"${imei}","mac":"${targetMac}","mode":"AUTO","desired":"NTN-Terminal-${imei}","applied":"NTN-Terminal-${imei}","source":"IMEI","state":"APPLIED","link_version":1,"connected":true,"conn_flags":2,"reply_age_ms":20,"ae10_supported":true,"ae10":"${shownChallenge || "00000000"}","ctrl_token":"${shownChallenge}","reply_id":${rid},"last_error":0}\r\nOK\r\n`;
          }
          if (confirmFault === "TIMEOUT_OK_TAIL") {
            return `\r\n+MCUBTIDENT:{"imei":"${imei}","mac":"${targetMac}","mode":"AUTO","desired":"NTN-Terminal-${imei}","applied":"NTN-Terminal-${imei}","source":"IMEI","state":"APPLIED","link_version":1,"connected":true,"conn_flags":2,"reply_age_ms":20,"ae10_supported":true,"ae10":"${shownChallenge || "00000000"}","ctrl_token":"${shownChallenge}","reply_id":${rid},"poll_ok":false,"poll_req_id":${rid},"poll_reply_id":0,"poll_fallback":true,"poll_result":"TIMEOUT","last_error":0}\r\nOK\r\n`;
          }
          if (confirmFault === "SWAPPED_MAC") {
            return `\r\n+MCUBTIDENT:{"imei":"${imei}","mac":"${otherMac}","mode":"AUTO","desired":"NTN-Terminal-${imei}","applied":"NTN-Terminal-${imei}","source":"IMEI","state":"APPLIED","link_version":1,"connected":true,"conn_flags":2,"reply_age_ms":20,"ae10_supported":true,"ae10":"${shownChallenge || "00000000"}","ctrl_token":"${shownChallenge}","reply_id":${rid},"poll_ok":true,"poll_req_id":${rid},"poll_reply_id":${rid},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
          }
        }
        const connected = pollIdx === 2;
        return `\r\n+MCUBTIDENT:{"imei":"${imei}","mac":"${targetMac}","mode":"AUTO","desired":"NTN-Terminal-${imei}","applied":"NTN-Terminal-${imei}","source":"IMEI","state":"APPLIED","link_version":1,"connected":${connected},"conn_flags":${connected ? 2 : 0},"reply_age_ms":20,"ae10_supported":true,"ae10":"${connected && shownChallenge ? shownChallenge : "00000000"}","ctrl_token":"${connected ? shownChallenge : ""}","reply_id":${rid},"poll_ok":true,"poll_req_id":${rid},"poll_reply_id":${rid},"poll_fallback":false,"poll_result":"OK","last_error":0}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCUFLASH?") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
      if (cmd === "AT+MCUSELFTEST?") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUFLASHTEST=RUN") return "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":44}\r\nOK\r\n";
      return "\r\nOK\r\n";
    }, 115200);

    const runner = new FactoryAtRunner(client, { sleep: async () => {} });
    const connector = createBrowserBluetoothConnector({
      openPhoneDialog({ challengeHex }) { shownChallenge = challengeHex; },
      updatePhoneDialogCountdown() {},
      closePhoneDialog() {},
      async promptPcBtGesture() { return { switchToPhone: true }; }
    });
    const engine = new FactoryTestEngine({
      client,
      runner,
      btConnector: connector,
      gnssSampleGapMs: 1,
      btPhonePollMs: 1,
      btPhoneTimeoutMs: 500,
      sleep: async () => {}
    });
    engine.btStrategy = mode === "manual_phone_link" ? "phone"
      : mode === "phone_token" ? "phone_token"
      : "auto";
    return { engine, runner };
  }

  try {
    for (const mode of ["fallback_no_pc_bt", "manual_phone_link", "pc_gesture_to_phone", "phone_token"]) {
      // Positive control
      {
        const { engine, runner } = makePhoneScenario({ mode, confirmFault: "NONE" });
        const res = await engine.runAll();
        assert.equal(res.verdict, "OK", `${mode} 正例必须通过`);
        assert.equal(
          engine.summary.btVerifyLevel,
          mode === "phone_token" ? "PHONE_DATA_VERIFIED" : "PHONE_LINK_ONLY"
        );
        const rep = await engine.verifyAndExportCurrentReport();
        assert.equal(rep.releaseEligible, true);
        runner.dispose();
      }

      // Bad packet cases (even when subsequent poll returns normal same-board state!)
      for (const confirmFault of ["MISSING_PROOF", "TIMEOUT_OK_TAIL", "SWAPPED_MAC"]) {
        const { engine, runner } = makePhoneScenario({ mode, confirmFault });
        const res = await engine.runAll();
        assert.notEqual(res.verdict, "OK", `${mode} 遇 ${confirmFault} 不得亮绿`);
        assert.equal(engine.toReportObject().releaseEligible, false, `${mode} 遇 ${confirmFault} 即使后续身份正常也不得可导出`);
        if (confirmFault === "SWAPPED_MAC") {
          assert.equal(res.verdict, "ABORTED");
          assert.equal(engine.historyRounds.at(-1).sealedReason, "DUT_BTMAC_CHANGED");
          assert.equal(engine.historyRounds.at(-1).releaseEligible, false);
        }
        await assert.rejects(() => engine.verifyAndExportCurrentReport().then(r => {
          if (!r.releaseEligible) throw new Error("NOT_ELIGIBLE");
          return r;
        }));
        runner.dispose();
      }
    }
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }
});

test("【V1.2 P0-7 回归】手机等待 POLL 在途期间人工中止、查询抛错、超时迟到回包与断线换轮均不得亮绿或可导出", async () => {
  async function runScenario({ btStrategy, timing }) {
    let phoneDialogClosed = false;
    let pollCounter = 0;
    let gnssCalls = 0;
    let marker = "";
    let abortCallback = null;
    let capturedChallenge = "";
    let lateResolveHook = null;

    const client = new MockSerialClient(async text => {
      const cmd = text.trim();
      if (cmd.startsWith("AT+MCURND=")) { marker = cmd.slice(10); return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`; }
      if (cmd === "AT+MCURND?") return `\r\n+MCURND:{"round":"${marker}"}\r\nOK\r\n`;
      if (cmd === "AT+MCUCAP?") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUMODE?") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUSTAT?") return "\r\n+MCUSTAT:{\"ram_blocks\":0,\"ram_bytes\":0,\"building_bytes\":0,\"flash_pending\":0}\r\nOK\r\n";
      if (cmd === "AT+MCUBAUDPROBE?") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (cmd === "AT+MCUVER?") return "\r\n+MCUVER:{\"boot_id\":88,\"uid\":\"35473931FF125045FFFF6014\",\"fw\":\"V3.0.0\",\"hw\":\"V2\"}\r\nOK\r\n";
      if (cmd === "AT+MCUSN?") return "\r\n+MCUSN:{\"sn\":\"\"}\r\nOK\r\n";
      if (cmd === "AT+MCUOTASTAT?") return "\r\n+MCUOTASTAT:{\"build\":\"c34d9082c67055be65279b36437f95f1\",\"confirmed\":true}\r\nOK\r\n";
      if (cmd === "AT+MCURS232?") return "\r\n+MCURS232:{\"saved_baud\":115200,\"effective_baud\":115200,\"format\":\"8N1\",\"persisted\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUPWR?") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS=PROBE") return "\r\n+MCUGNSSPROBE:{\"ok\":true,\"stage\":\"OK\",\"rtt_ms\":12,\"reply\":\"CFGMSG,0,0,1:$OK\"}\r\nOK\r\n";
      if (cmd === "AT+MCUGNSS?") {
        gnssCalls += 1;
        return `\r\n+MCUGNSS:{"configured":true,"valid":true,"age_ms":100,"lat_e7":300000000,"lon_e7":1200000000,"sats":8,"fix_quality":1,"rx_bytes":${gnssCalls * 300},"nmea_ok":${gnssCalls * 4},"rmc_ok":${gnssCalls * 2},"gga_ok":${gnssCalls * 2},"crc_err":0}\r\nOK\r\n`;
      }
      if (cmd === "AT" || cmd === "ATE0") return "\r\nOK\r\n";
      if (cmd === "AT+CGMR") return "\r\nfirmware:V00_R005_CA033\r\nOK\r\n";
      if (cmd === "AT+CGSN=1") return "\r\n+CGSN: \"862130042600001\"\r\nOK\r\n";
      if (cmd === "AT+CPIN?") return "\r\n+CPIN: READY\r\nOK\r\n";
      if (cmd === "AT+MKBAND?") return "\r\n+MKBAND: 249\r\nOK\r\n";
      if (cmd === "AT+MKEARFCN?") return "\r\n+MKEARFCN: 1,1,196702\r\nOK\r\n";
      if (cmd === "AT+CEREG?") return "\r\n+CEREG: 2,1\r\nOK\r\n";
      if (cmd === "AT+MCUFLASH?") return "\r\n+MCUFLASH:{\"sfud_ready\":true,\"fal_ready\":true,\"jedec\":\"684017\",\"size_bytes\":8388608,\"sector_bytes\":4096}\r\nOK\r\n";
      if (cmd === "AT+MCUSELFTEST?") return "\r\n+MCUSELFTEST:{\"nor_ready\":true,\"queue_ready\":true}\r\nOK\r\n";
      if (cmd === "AT+MCUFLASHTEST=RUN") return "\r\n+MCUFLASHTEST:{\"ran\":true,\"ok\":true,\"part\":\"ntn_spare\",\"offset\":3039232,\"phys_addr\":\"0x7FF000\",\"verify_bytes\":64,\"blank_bytes\":4096,\"neighbor64_ok\":true,\"stage\":\"DONE\",\"err\":0,\"elapsed_ms\":44}\r\nOK\r\n";
      if (cmd.startsWith("AT+MCUBTIDENT")) {
        pollCounter += 1;
        const reqId = 10 + pollCounter;
        if (pollCounter === 2) {
          if (timing === "during_poll") {
            await new Promise(resolve => setTimeout(resolve, 10));
            abortCallback();
          } else if (timing === "during_poll_throw") {
            await new Promise(resolve => setTimeout(resolve, 10));
            abortCallback();
            throw new Error("UART POLL TIMEOUT");
          } else if (timing === "late_after_deadline") {
            await new Promise(resolve => setTimeout(resolve, 45));
          } else if (timing === "disconnect_during_poll") {
            await new Promise(resolve => setTimeout(resolve, 10));
            lateResolveHook();
          }
        }
        const connected = pollCounter === 2;
        const ident = {
          mode: "AUTO",
          imei: "862130042600001",
          desired: "NTN-Terminal-862130042600001",
          applied: "NTN-Terminal-862130042600001",
          state: "APPLIED",
          mac: "A0:AE:AE:27:66:F0",
          link_version: 1,
          connected,
          conn_flags: connected ? 2 : 0,
          ae10_supported: true,
          ae10: connected ? capturedChallenge : "00000000",
          reply_id: reqId,
          reply_age_ms: 10,
          poll_ok: true,
          poll_req_id: reqId,
          poll_reply_id: reqId,
          poll_result: "OK"
        };
        return `\r\n+MCUBTIDENT:${JSON.stringify(ident)}\r\nOK\r\n`;
      }
      return "\r\nOK\r\n";
    }, 115200);

    const runner = new FactoryAtRunner(client, { sleep: async () => {} });
    const connector = createBrowserBluetoothConnector({
      openPhoneDialog({ challengeHex, onAbort }) {
        capturedChallenge = challengeHex;
        abortCallback = onAbort;
        if (timing === "before_poll") {
          onAbort();
        }
      },
      updatePhoneDialogCountdown() {},
      closePhoneDialog() {
        phoneDialogClosed = true;
      }
    });

    const engine = new FactoryTestEngine({
      client,
      runner,
      btConnector: connector,
      gnssSampleGapMs: 1,
      btPhonePollMs: 5,
      btPhoneTimeoutMs: timing === "late_after_deadline" ? 25 : 500,
      sleep: async ms => new Promise(resolve => setTimeout(resolve, ms))
    });
    engine.btStrategy = btStrategy;
    lateResolveHook = () => {
      client.connected = false;
      engine.invalidateConnection("SERIAL_DISCONNECTED");
    };

    const res = await engine.runAll();
    const exported = await engine.verifyAndExportCurrentReport();
    runner.dispose();
    return { res, exported, engine, phoneDialogClosed };
  }

  for (const btStrategy of ["phone", "phone_token"]) {
    // Controls: none -> OK, before_poll -> ABORTED
    {
      const okRun = await runScenario({ btStrategy, timing: "none" });
      assert.equal(okRun.res.verdict, "OK", `${btStrategy} 正常对照必须通过`);
      assert.equal(okRun.exported.verdict, "OK");
      assert.equal(okRun.exported.releaseEligible, true);
      assert.equal(okRun.phoneDialogClosed, true);

      const preAbort = await runScenario({ btStrategy, timing: "before_poll" });
      assert.equal(preAbort.res.verdict, "ABORTED", `${btStrategy} 查询前中止必须为 ABORTED`);
      assert.equal(preAbort.exported.verdict, "ABORTED");
      assert.equal(preAbort.exported.releaseEligible, false);
      assert.equal(preAbort.phoneDialogClosed, true);
    }

    // In-flight aborts & late/disconnect faults
    for (const timing of ["during_poll", "during_poll_throw"]) {
      const out = await runScenario({ btStrategy, timing });
      assert.equal(out.res.verdict, "ABORTED", `${btStrategy} ${timing} 必须保持 ABORTED`);
      assert.equal(out.res.resultCategory, RESULT_CATEGORY.ROUND_ABORTED);
      assert.equal(out.engine.items.bt.status, "fail");
      assert.equal(out.exported.verdict, "ABORTED");
      assert.equal(out.exported.releaseEligible, false);
      assert.equal(out.phoneDialogClosed, true);
    }

    {
      const late = await runScenario({ btStrategy, timing: "late_after_deadline" });
      assert.notEqual(late.res.verdict, "OK", `${btStrategy} 等待窗到期迟到应答不得亮绿`);
      assert.equal(late.exported.releaseEligible, false);
      assert.equal(late.phoneDialogClosed, true);
    }

    {
      const disc = await runScenario({ btStrategy, timing: "disconnect_during_poll" });
      assert.notEqual(disc.res.verdict, "OK", `${btStrategy} 在途断线封存不得亮绿`);
      assert.equal(disc.exported.releaseEligible, false);
      assert.equal(disc.engine.historyRounds.at(-1)?.sealedReason, "SERIAL_DISCONNECTED");
      assert.equal(disc.engine.historyRounds.at(-1)?.releaseEligible, false);
      assert.equal(disc.phoneDialogClosed, true);
    }
  }

  // PC BLE stale round / abort before 0xAE10 write must perform 0 token writes
  for (const staleStage of ["connect", "service", "characteristic"]) {
    let stale = false;
    let writeCount = 0;
    const connector = createBrowserBluetoothConnector({});
    connector.requestTargetDevice = async () => ({
      name: "NTN-Terminal-862130042600001",
      gatt: {
        connected: true,
        disconnect() {},
        async connect() {
          if (staleStage === "connect") stale = true;
          return {
            async getPrimaryService(uuid) {
              if (uuid === 0x1800) throw new Error("Optional 0x1800 unsupported");
              if (staleStage === "service") stale = true;
              return {
                async getCharacteristic() {
                  if (staleStage === "characteristic") stale = true;
                  let written = new Uint8Array(4);
                  return {
                    async writeValueWithResponse(v) { writeCount += 1; written = Uint8Array.from(v); },
                    async readValue() { return Uint8Array.from(written); }
                  };
                }
              };
            }
          };
        }
      }
    });
    const res = await connector.verifyWithPcWebBluetooth({
      targetName: "NTN-Terminal-862130042600001",
      targetMac: "A0:AE:AE:27:66:F0",
      initialReplyId: 10,
      requireActivePollProof: true,
      isAborted: () => false,
      isRoundStale: () => stale,
      sleep: async () => {},
      pollMcuIdentFresh: async () => ({})
    });
    assert.equal(res.ok, false);
    assert.equal(res.failureClass, RESULT_CATEGORY.ROUND_ABORTED);
    assert.equal(writeCount, 0, `PC BLE 在 ${staleStage} 阶段轮次失效后写令牌次数必须为 0`);
  }
});

test("【IMEI 歧义回归】空标签混入裸数字、双标签冲突、残缺引号、错误终止符与双入口阻断", async () => {
  const valid = "123456789012345";
  assert.equal(parseModemImei(["+CGSN:" + valid, "OK"]), valid);
  assert.equal(parseModemImei(["+CGSN: \"" + valid + "\"", "OK"]), valid);
  assert.equal(parseModemImei([valid, "OK"]), valid);
  assert.equal(parseModemImei(["\"" + valid + "\"", "OK"]), valid);
  for (const bad of [
    ["+CGSN:", "OK"],
    ["+CGSN:000000000000000", "OK"],
    ["+CGSN:", valid, "OK"],
    ["+CGSN:" + valid, "+CGSN:123456789012346", "OK"],
    ["+CGSN:\"" + valid, "OK"],
    ["+CGSN:" + valid + "\"", "OK"],
    ["\"" + valid, "OK"],
    [valid, "123456789012346", "OK"],
    ["+CGSN:" + valid, "ERROR"],
    ["+CGSN:" + valid, "OK", "123456789012346"]
  ]) {
    assert.equal(parseModemImei(bad), null, `应拒绝异常 IMEI 回包: ${JSON.stringify(bad)}`);
  }

  // Verify BOTH callers (readRoundModemImei and runSingle("ntn")) reject, never keep stale IMEI, and never call MCUBTREFRESH.
  for (const badLines of [
    ["+CGSN:", valid],
    ["+CGSN:" + valid, "+CGSN:123456789012346"],
    ["+CGSN:\"" + valid]
  ]) {
    const writes = [];
    const client = new MockSerialClient(text => {
      writes.push(text.trim());
      if (text.startsWith("AT+MCURND=")) return `\r\n+MCURND:{"round":"${text.slice(10).trim()}"}\r\nOK\r\n`;
      if (text === "AT+MCUCAP?\r\n") return "\r\n+MCUCAP:{\"factory_v2\":true,\"baud_probe\":1,\"link_chk\":1,\"rx_error_counters\":true}\r\nOK\r\n";
      if (text === "AT+MCUBAUDPROBE?\r\n") return "\r\n+MCUBAUDPROBE:{\"ver\":1,\"state\":\"IDLE\",\"rx_fe\":0,\"rx_pe\":0,\"rx_ore\":0,\"dma_ovf\":0,\"dma_err\":0,\"rx_epoch\":0,\"rx_err\":0,\"base_rx_err\":0,\"rx_diag_ok\":true,\"err\":\"NONE\"}\r\nOK\r\n";
      if (text === "AT+MCUMODE?\r\n") return "\r\n+MCUMODE:{\"saved\":0,\"effective\":0,\"revision\":1,\"persisted\":true}\r\nOK\r\n";
      if (text === "AT+MCUVER?\r\n") return "\r\n+MCUVER:{\"boot_id\":1,\"uid\":\"11223344556677889900AABB\",\"fw\":\"V3.0.0\"}\r\nOK\r\n";
      if (text === "AT+MCUSN?\r\n") return "\r\n+MCUSN:{\"sn\":\"S1\"}\r\nOK\r\n";
      if (text === "AT+MCUPWR?\r\n") return "\r\n+MCUPWR:{\"bt\":1,\"gps\":1,\"ntn\":1}\r\nOK\r\n";
      if (text === "AT+CGMR\r\n") return "\r\nfirmware:V00_R005_CA035\r\nOK\r\n";
      if (text === "AT+CGSN=1\r\n") return [...badLines, "OK", ""].join("\r\n");
      return "\r\nOK\r\n";
    });
    const runner = new FactoryAtRunner(client, { sleep: async () => {} });
    const engine = new FactoryTestEngine({ client, runner, sleep: async () => {} });
    engine.ensureNtnAwakeAndEchoOff = async () => {};
    await assert.rejects(() => engine.readRoundModemImei(engine.roundSeq));
    assert.equal(engine.summary.ntnImei, "");
    await engine.runSingle("ntn");
    assert.equal(engine.items.ntn.status, "fail");
    assert.equal(engine.summary.ntnImei, "");
    assert.equal(engine.buildSnapshotReport([]).releaseEligible, false);
    assert.equal(writes.some(w => w.includes("MCUBTREFRESH")), false);
    runner.dispose();
  }
});

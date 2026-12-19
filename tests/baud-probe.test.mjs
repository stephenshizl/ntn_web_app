import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as protocol from "../src/protocol.js";
import * as mcuOta from "../src/mcu-ota.js";
import { extractReleaseApp } from "../src/release-hex.js";
import {
  BAUD_PROBE_MAX_TOTAL_MS,
  buildLinkCheckPayload,
  bytesToUpperHex,
  computeBaudProbeTiming,
  crc32IsoHdlc,
  invertHex,
  orderSweepBaudRates,
  runBaudSelfTestSweep
} from "../src/baud-probe.js";

test("V1.2 suggested_vector: CRC-32/ISO-HDLC=24650D57 and bitwise inversion match spec", () => {
  const payload = buildLinkCheckPayload(1, 128);
  assert.equal(bytesToUpperHex(payload).slice(0, 10), "0001020304");
  assert.equal(bytesToUpperHex(payload).slice(-6), "7D7E7F");
  assert.equal(crc32IsoHdlc(payload), "24650D57");
  assert.equal(invertHex(payload).slice(0, 10), "FFFEFDFCFB");
  assert.equal(invertHex(payload).slice(-6), "828180");
});

test("V1.2 corrected timing table and 300000 ms pre-flight ceiling", () => {
  const t9600_4 = computeBaudProbeTiming(9600, 4);
  assert.equal(t9600_4.wireMsUpper, 2709);
  assert.equal(t9600_4.totalMs, 12000);

  const t9600_64 = computeBaudProbeTiming(9600, 64);
  assert.equal(t9600_64.wireMsUpper, 43334);
  assert.equal(t9600_64.totalMs, 69001);

  const t9600_256 = computeBaudProbeTiming(9600, 256);
  assert.equal(t9600_256.wireMsUpper, 173334);
  assert.equal(t9600_256.totalMs, 264001);
  assert.ok(t9600_256.totalMs <= BAUD_PROBE_MAX_TOTAL_MS);

  assert.throws(() => computeBaudProbeTiming(9600, 300), /无效校验帧数/);
});

test("Way-C sweeps all 7 bauds starting & returning to runOrigEffective with independent verification", async () => {
  const reopens = [];
  const cmds = [];
  let deviceBaud = 19200;
  let activeSid = "";
  let probeState = "IDLE";

  assert.deepEqual(
    orderSweepBaudRates(19200),
    [19200, 9600, 38400, 57600, 115200, 128000, 256000]
  );

  const res = await runBaudSelfTestSweep({
    runOrigEffective: 19200,
    baselineIdentity: { uid: "00112233445566778899AABB", boot_id: "BOOT-1", fw: "1.0.25" },
    baselineRs232: { effective_baud: 19200, saved_baud: 19200, persisted: true },
    capability: { baud_probe: 1, rx_error_counters: true },
    delay: async () => {},
    sidGenerator: idx => `AA00000${idx + 1}`,
    reopenBaud: async b => { reopens.push(b); },
    execAt: async cmd => {
      cmds.push(cmd);
      if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) {
        activeSid = cmd.split(",")[1];
        probeState = "ACTIVE";
        return { ok: true, data: { ver: 1, state: "ACTIVE", sid: activeSid, orig_eff: 19200, orig_saved: 19200, target: 19200 } };
      }
      if (cmd.startsWith("AT+MCUBAUDPROBE=ENTER,")) {
        const parts = cmd.split(",");
        activeSid = parts[1];
        deviceBaud = Number(parts[2]);
        probeState = "ACTIVE";
        return { ok: true, data: { ver: 1, state: "SWITCHING", sid: activeSid, orig_eff: 19200, orig_saved: 19200, target: deviceBaud } };
      }
      if (cmd.startsWith("AT+MCULINKCHK=")) {
        const [sid, seqStr, , hex] = cmd.slice("AT+MCULINKCHK=".length).split(",");
        const bytes = new Uint8Array(hex.length / 2);
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        return {
          ok: true,
          data: { sid, seq: Number(seqStr), len: bytes.length, ul_ok: true, rx_crc: crc32IsoHdlc(bytes), rx_err: 0, rx_diag_ok: true, inv: invertHex(bytes) }
        };
      }
      if (cmd.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
        const sid = cmd.split(",")[1];
        deviceBaud = 19200;
        probeState = "IDLE";
        return { ok: true, data: { ver: 1, state: "IDLE", sid, baud: 19200 } };
      }
      if (cmd === "AT+MCUBAUDPROBE?") {
        return { ok: true, data: { ver: 1, state: probeState, orig_eff: 19200, orig_saved: 19200, cur: deviceBaud, rx_err: 0, base_rx_err: 0, rx_diag_ok: true, err: "NONE" } };
      }
      if (cmd === "AT+MCURS232?") {
        return { ok: true, data: { effective_baud: deviceBaud, saved_baud: 19200, persisted: true } };
      }
      if (cmd === "AT+MCUVER?") {
        return { ok: true, data: { uid: "00112233445566778899AABB", boot_id: "BOOT-1", fw: "1.0.25" } };
      }
      return { ok: false, data: null };
    }
  });

  assert.equal(res.supported, true);
  assert.equal(res.allPassed, true);
  assert.equal(res.bands.length, 7);
  assert.deepEqual(res.passedHighSpeed, [128000, 256000]);
  assert.equal(res.bands[0].plannedFrames, 4);
  assert.equal(res.bands[0].sentFrames, 4);
  assert.equal(res.bands[0].validReplies, 4);
  assert.equal(res.bands[0].crcPass, 4);
  assert.equal(res.bands[0].untriggeredFrames, 0);
  assert.equal(res.bands[0].recoveryState, "RESTORED");
  assert.deepEqual(
    reopens,
    [9600, 19200, 38400, 19200, 57600, 19200, 115200, 19200, 128000, 19200, 256000, 19200]
  );
  assert.ok(cmds.some(c => c.startsWith("AT+MCULINKCHK=AA000001,1,24650D57,")));
});

test("Way-C baseline failure aborts remaining 6 bands as untested; legacy MCU downgrades cleanly", async () => {
  const legacy = await runBaudSelfTestSweep({
    runOrigEffective: 19200,
    baselineIdentity: { uid: "00112233445566778899AABB", boot_id: "B1", fw: "1.0.20" },
    capability: { factory_v2: true },
    execAt: async () => { throw new Error("must not transmit"); },
    reopenBaud: async () => {}
  });
  assert.equal(legacy.supported, false);
  assert.match(legacy.reason, /不支持多波特率链路自检/);

  const baseFail = await runBaudSelfTestSweep({
    runOrigEffective: 19200,
    baselineIdentity: { uid: "00112233445566778899AABB", boot_id: "B1", fw: "1.0.25" },
    baselineRs232: { effective_baud: 19200, saved_baud: 19200, persisted: true },
    capability: { baud_probe: 1, rx_error_counters: true },
    delay: async () => {},
    reopenBaud: async () => {},
    execAt: async cmd => {
      if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) return { ok: false, errorCode: 6, data: null };
      if (cmd === "AT+MCUBAUDPROBE?") return { ok: true, data: { state: "IDLE" } };
      if (cmd === "AT+MCURS232?") return { ok: true, data: { effective_baud: 19200 } };
      if (cmd === "AT+MCUVER?") return { ok: true, data: { uid: "00112233445566778899AABB", boot_id: "B1", fw: "1.0.25" } };
      return { ok: false, data: null };
    }
  });
  assert.equal(baseFail.allPassed, false);
  assert.equal(baseFail.bands[0].status, "fail");
  for (let i = 1; i < 7; i += 1) {
    assert.equal(baseFail.bands[i].status, "untested");
  }
});

test("app.js Panel 04 pre-save guard blocks unverified 256000 when pre-check fails and allows after pass", async () => {
  const elements = new Map();
  const makeEl = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: id === "newBaudSelect" ? "256000" : id === "baudSelect" ? "19200" : "",
        textContent: "",
        className: "",
        disabled: false,
        hidden: false,
        replaceChildren(...children) { this.children = children; },
        showModal() {},
        close() {},
        options: protocol.RS232_BAUD_RATES.map(v => ({ value: String(v) })),
        handlers: {},
        addEventListener(name, fn) { this.handlers[name] = fn; }
      });
    }
    return elements.get(id);
  };

  let client;
  let linkFail256 = true;
  let capMode = "ok";
  let failOnFrame = 0;
  let savedBaud = 19200;
  let probeState = "IDLE";
  let activeSid = "";
  let modeVal = 0;
  class MockSerialClient extends EventTarget {
    constructor() {
      super();
      client = this;
      this.connected = true;
      this.port = { getInfo: () => ({}) };
      this.baudRate = 19200;
      this.writes = [];
    }
    static isSupported() { return true; }
    async reopen(baud) {
      this.emit("state", { connected: false, port: this.port });
      this.baudRate = baud;
      this.emit("state", { connected: true, baudRate: baud, port: this.port });
    }
    async waitForSilence() { return true; }
    async disconnect(clearPort = true) {
      this.connected = false;
      if (clearPort) this.port = null;
      this.emit("state", { connected: false, port: this.port });
    }
    async write(bytes) {
      const cmd = new TextDecoder().decode(bytes).trim();
      this.writes.push(cmd);
      setTimeout(() => {
        if (cmd === "AT+MCUCAP?") {
          if (capMode === "error") {
            this.emit("rx", new TextEncoder().encode("\r\n+MCUERROR:1\r\nERROR\r\n"));
          } else if (capMode === "empty") {
            this.emit("rx", new TextEncoder().encode("\r\n+MCUCAP:{}\r\nOK\r\n"));
          } else {
            this.emit("rx", new TextEncoder().encode('\r\n+MCUCAP:{"baud_probe":1,"rx_error_counters":true}\r\nOK\r\n'));
          }
        } else if (cmd === "AT+MCUMODE?") {
          this.emit("rx", new TextEncoder().encode(`\r\n+MCUMODE:{"effective":${modeVal},"saved":${modeVal}}\r\nOK\r\n`));
        } else if (cmd === "AT+MCUMODE=1") {
          modeVal = 1;
          this.emit("rx", new TextEncoder().encode('\r\n+MCUAPPLY:{"state":"APPLIED","mode":1,"persisted":true}\r\nOK\r\n'));
        } else if (cmd === "AT+MCUCFG=1") {
          this.emit("rx", new TextEncoder().encode('\r\n+MCUAPPLY:{"state":"APPLIED","pc_config":true}\r\nOK\r\n'));
        } else if (cmd === "AT+MCURS232?") {
          this.emit("rx", new TextEncoder().encode(`\r\n+MCURS232:{"effective_baud":${this.baudRate},"saved_baud":${savedBaud},"persisted":true}\r\nOK\r\n`));
        } else if (cmd === "AT+MCURS232=256000") {
          savedBaud = 256000;
          this.emit("rx", new TextEncoder().encode('\r\n+MCUAPPLY:{"state":"APPLIED","baud":256000,"persisted":true}\r\nOK\r\n'));
        } else if (cmd === "AT+MCUVER?") {
          this.emit("rx", new TextEncoder().encode('\r\n+MCUVER:{"fw":"1.0.25","uid":"00112233445566778899AABB","boot_id":"B1"}\r\nOK\r\n'));
        } else if (cmd === "AT+MCUSELFTEST?") {
          this.emit("rx", new TextEncoder().encode('\r\n+MCUSELFTEST:{"nor_ready":true,"queue_ready":true,"sn":"SN1"}\r\nOK\r\n'));
        } else if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) {
          activeSid = cmd.split(",")[1];
          probeState = "ACTIVE";
          this.emit("rx", new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"ACTIVE","sid":"${activeSid}","orig_eff":${savedBaud},"orig_saved":${savedBaud},"target":${savedBaud}}\r\nOK\r\n`));
        } else if (cmd.startsWith("AT+MCUBAUDPROBE=ENTER,")) {
          const parts = cmd.split(",");
          activeSid = parts[1];
          probeState = "ACTIVE";
          this.emit("rx", new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"SWITCHING","sid":"${activeSid}","orig_eff":${savedBaud},"target":${parts[2]}}\r\nOK\r\n`));
        } else if (cmd.startsWith("AT+MCULINKCHK=")) {
          const [sid, seq, , hex] = cmd.slice("AT+MCULINKCHK=".length).split(",");
          const bytesDec = new Uint8Array(hex.length / 2);
          for (let i = 0; i < bytesDec.length; i += 1) bytesDec[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
          if (linkFail256 || (failOnFrame > 0 && Number(seq) === failOnFrame)) {
            this.emit("rx", new TextEncoder().encode(`\r\n+MCULINKCHK:{"sid":"${sid}","seq":${seq},"ul_ok":false}\r\nOK\r\n`));
          } else {
            this.emit("rx", new TextEncoder().encode(`\r\n+MCULINKCHK:{"sid":"${sid}","seq":${seq},"len":${bytesDec.length},"ul_ok":true,"rx_crc":"${crc32IsoHdlc(bytesDec)}","rx_err":0,"rx_diag_ok":true,"inv":"${invertHex(bytesDec)}"}\r\nOK\r\n`));
          }
        } else if (cmd.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
          const sid = cmd.split(",")[1];
          probeState = "IDLE";
          this.emit("rx", new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"IDLE","sid":"${sid}","baud":${savedBaud}}\r\nOK\r\n`));
        } else if (cmd === "AT+MCUBAUDPROBE?") {
          this.emit("rx", new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"${probeState}","orig_eff":${savedBaud},"orig_saved":${savedBaud},"cur":${this.baudRate},"rx_err":0,"base_rx_err":0,"rx_diag_ok":true,"err":"NONE"}\r\nOK\r\n`));
        }
      }, 0);
    }
    emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }
  }

  const context = {
    ...protocol,
    ...mcuOta,
    extractReleaseApp,
    runBaudSelfTestSweep,
    SerialClient: MockSerialClient,
    initI18n() {},
    t: s => s,
    TextDecoder,
    TextEncoder,
    CustomEvent,
    Uint8Array,
    DataView,
    Date,
    document: {
      getElementById: makeEl,
      querySelectorAll: () => [],
      createElement: () => ({ textContent: "", classList: { toggle() {} } })
    },
    navigator: { serial: { addEventListener() {} } },
    localStorage: { getItem() { return null; }, setItem() {} },
    FormData: class { constructor(form) { this.form = form; } get() { return null; } },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    console
  };
  const source = (await readFile(new URL("../src/app.js", import.meta.url), "utf8"))
    .replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, "");
  vm.runInNewContext(source, context, { filename: "src/app.js" });

  // Establish known Mode 0 before running P0-02/P0-03 channel-guarded pre-check
  await makeEl("sendTextButton").handlers.click?.().catch(() => {});
  makeEl("textInput").value = "AT+MCUMODE?";
  makeEl("lineEnding").value = "crlf";
  await makeEl("sendTextButton").handlers.click();
  await new Promise(r => setTimeout(r, 50));

  // 1) P0-02: capability error / empty / partial 2-of-8 frame failure NEVER send AT+MCURS232=256000
  capMode = "error";
  await makeEl("changeBaudButton").handlers.click();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(client.writes.some(w => w.startsWith("AT+MCURS232=256000")), false);

  capMode = "empty";
  await makeEl("changeBaudButton").handlers.click();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(client.writes.some(w => w.startsWith("AT+MCURS232=256000")), false);

  capMode = "ok";
  linkFail256 = false;
  failOnFrame = 2;
  await makeEl("changeBaudButton").handlers.click();
  await new Promise(r => setTimeout(r, 250));
  assert.equal(client.writes.some(w => w.startsWith("AT+MCURS232=256000")), false);

  // 2) Full 8-frame pre-check passes -> AT+MCURS232=256000 proceeds! And no stale pass cache skips later runs
  failOnFrame = 0;
  client.writes.length = 0;
  await makeEl("changeBaudButton").handlers.click();
  await new Promise(r => setTimeout(r, 300));
  const chkCount1 = client.writes.filter(w => w.startsWith("AT+MCULINKCHK=")).length;
  assert.equal(chkCount1, 8);
  assert.equal(client.writes.some(w => w === "AT+MCURS232=256000"), true);

  // Second save at 256000 (after reverting savedBaud) still re-runs 8 frames instead of trusting cache
  savedBaud = 19200;
  client.baudRate = 19200;
  makeEl("baudSelect").value = "19200";
  makeEl("newBaudSelect").value = "256000";
  client.writes.length = 0;
  linkFail256 = true;
  await makeEl("changeBaudButton").handlers.click();
  await new Promise(r => setTimeout(r, 250));
  assert.equal(client.writes.some(w => w === "AT+MCURS232=256000"), false);

  // 3) P0-03: unknown effective mode (null) blocks self-test with 0 bytes written;
  //    Mode 1 + enterMaintenance OK preserves confirmed state and allows self-test.
  modeVal = 1;
  client.connected = false;
  client.emit("state", { connected: false, port: client.port });
  client.connected = true;
  client.emit("state", { connected: true, baudRate: 19200, port: client.port });
  client.writes.length = 0;
  await makeEl("selfTestButton").handlers.click();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(client.writes.length, 0);

  await makeEl("enterMaintenanceButton").handlers.click();
  await new Promise(r => setTimeout(r, 80));
  assert.match(makeEl("maintenanceBadge").textContent, /维护模式/);

  // Auto mode discovery already populated effectiveMode=1 upon maintenance entry (no manual AT+MCUMODE? needed)
  linkFail256 = false;
  client.writes.length = 0;
  await makeEl("selfTestButton").handlers.click();
  await new Promise(r => setTimeout(r, 900));
  assert.ok(client.writes.some(w => w === "AT+MCUCAP?"));
  assert.ok(client.writes.some(w => w.startsWith("AT+MCUBAUDPROBE=START,")));

  // R5 panel UI: single-band + 64/256 frames plan hint & single-band sweep
  makeEl("selfTestBandSelect").value = "256000";
  makeEl("selfTestFramesSelect").value = "64";
  makeEl("selfTestBandSelect").handlers.change?.();
  assert.equal(makeEl("selfTestPlanHint").textContent, "共 64 帧");
  makeEl("selfTestBandSelect").value = "all";
  makeEl("selfTestFramesSelect").value = "default";
  makeEl("selfTestFramesSelect").handlers.change?.();
  assert.equal(makeEl("selfTestPlanHint").textContent, "共 48 帧");

  // R2 panel check: cancel during high-speed precheck frame 2 blocks AT+MCURS232=256000, and subsequent retry works
  client.writes.length = 0;
  let cancelOnFrame2 = true;
  const origWriteFn = client.write.bind(client);
  client.write = async bytes => {
    const cmd = new TextDecoder().decode(bytes).trim();
    if (cancelOnFrame2 && cmd.startsWith("AT+MCULINKCHK=") && cmd.split(",")[1] === "2") {
      cancelOnFrame2 = false;
      const btn = makeEl("cancelSelfTestButton");
      assert.equal(btn.hidden, false);
      assert.equal(btn.disabled, false);
      btn.handlers.click();
    }
    return origWriteFn(bytes);
  };
  await makeEl("changeBaudButton").handlers.click();
  assert.equal(client.writes.some(w => w.startsWith("AT+MCURS232=256000")), false);
  client.writes.length = 0;
  await makeEl("changeBaudButton").handlers.click();
  await new Promise(r => setTimeout(r, 300));
  assert.ok(client.writes.some(w => w === "AT+MCURS232=256000"));
  await new Promise(r => setTimeout(r, 50));
  client.emit("rx", new TextEncoder().encode('\r\n+MCUAPPLY:{"state":"APPLIED","baud":256000,"persisted":false}\r\nOK\r\n'));
  await new Promise(r => setTimeout(r, 30));
  client.write = origWriteFn;

  // R5 panel check: pre-write rejection shows 0/4 sent and 未发 4 (never 1/4)
  client.baudRate = 19200;
  makeEl("baudSelect").value = "19200";
  savedBaud = 19200;
  client.writes.length = 0;
  client.write = async bytes => {
    const cmd = new TextDecoder().decode(bytes).trim();
    if (cmd.startsWith("AT+MCULINKCHK=")) throw new Error("mock reject before write");
    return origWriteFn(bytes);
  };
  await makeEl("selfTestButton").handlers.click();
  const row19200 = makeEl("selfTestItems").children?.find(x => x.textContent.includes("19200 bps"))?.textContent || "";
  assert.match(row19200, /0\/4.*未发 4/);
  client.write = origWriteFn;
});

test("P0-04/P0-05/P1 regressions: missingIdentity, wrongAck, wrongLen, restoreLost, savedChanged, openRejected, badFrameDisconnect & stats", async () => {
  const baseId = { uid: "00112233445566778899AABB", boot_id: "B1", fw: "1.0.25" };

  // 1) missingIdentity
  const rMissing = await runBaudSelfTestSweep({
    runOrigEffective: 19200,
    baselineIdentity: { uid: "", boot_id: "B1", fw: "1.0.25" },
    capability: { baud_probe: 1 },
    execAt: async () => { throw new Error("must not tx"); },
    reopenBaud: async () => {}
  });
  assert.equal(rMissing.allPassed, false);

  // Helper building a customizable fake device for remaining single-band tests
  const runFault = async ({ wrongAck = false, wrongLen = false, restoreLost = false, savedChanged = false, probeErr = "NONE", rejectOpen = false, badFrame = false }) => {
    const disconnects = [];
    const reopens = [];
    let currentTarget = 19200;
    const res = await runBaudSelfTestSweep({
      runOrigEffective: 19200,
      baselineIdentity: baseId,
      baselineRs232: { effective_baud: 19200, saved_baud: 19200, persisted: true },
      capability: { baud_probe: 1, rx_error_counters: true },
      targetBauds: wrongAck || restoreLost ? [19200] : [19200, 115200],
      frameCountForBaud: () => 2,
      idleMs: 10,
      delay: async () => {},
      reopenBaud: async b => {
        reopens.push(b);
        if (rejectOpen && b === 115200) throw new Error("Failed to open serial port");
      },
      disconnectPort: async clear => { disconnects.push(clear); },
      execAt: async cmd => {
        if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) {
          currentTarget = 19200;
          const sid = cmd.split(",")[1];
          if (wrongAck) return { ok: true, data: { ver: 1, state: "WRONG", sid, orig_eff: 19200, target: 19200 } };
          return { ok: true, data: { ver: 1, state: "ACTIVE", sid, orig_eff: 19200, orig_saved: 19200, target: 19200 } };
        }
        if (cmd.startsWith("AT+MCUBAUDPROBE=ENTER,")) {
          const [, sid, target] = cmd.split(",");
          currentTarget = Number(target);
          return { ok: true, data: { ver: 1, state: "SWITCHING", sid, orig_eff: 19200, orig_saved: 19200, target: currentTarget } };
        }
        if (cmd.startsWith("AT+MCULINKCHK=")) {
          const [sid, seqStr, , hex] = cmd.slice("AT+MCULINKCHK=".length).split(",");
          const bytes = new Uint8Array(hex.length / 2);
          for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
          if (badFrame && currentTarget === 115200 && Number(seqStr) === 2) {
            return { ok: true, data: { sid, seq: 2, len: bytes.length, ul_ok: false, rx_err: 0, rx_diag_ok: true } };
          }
          if (wrongLen) {
            return { ok: true, data: { sid, seq: Number(seqStr), len: 0, ul_ok: true, rx_crc: crc32IsoHdlc(bytes), rx_err: 0, rx_diag_ok: true, inv: invertHex(bytes) } };
          }
          return { ok: true, data: { sid, seq: Number(seqStr), len: bytes.length, ul_ok: true, rx_crc: crc32IsoHdlc(bytes), rx_err: 0, rx_diag_ok: true, inv: invertHex(bytes) } };
        }
        if (cmd.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
          const sid = cmd.split(",")[1];
          if (restoreLost || (badFrame && currentTarget === 115200)) return { ok: false, timeout: true, data: null };
          return { ok: true, data: { ver: 1, state: "IDLE", sid, baud: 19200 } };
        }
        if (cmd === "AT+MCUBAUDPROBE?") return { ok: true, data: { ver: 1, state: "IDLE", orig_eff: 19200, orig_saved: 19200, cur: 19200, rx_err: 0, base_rx_err: 0, rx_diag_ok: true, err: probeErr } };
        if (cmd === "AT+MCURS232?") return { ok: true, data: { effective_baud: 19200, saved_baud: savedChanged ? 115200 : 19200, persisted: true } };
        if (cmd === "AT+MCUVER?") return { ok: true, data: baseId };
        return { ok: false, data: null };
      }
    });
    return { res, disconnects, reopens };
  };

  assert.equal((await runFault({ wrongAck: true })).res.allPassed, false);
  const wl = await runFault({ wrongLen: true });
  assert.equal(wl.res.allPassed, false);
  assert.equal(wl.res.bands[0].stoppedEarly, true);
  assert.equal(wl.res.bands[0].untriggeredFrames, 1);

  const rl = await runFault({ restoreLost: true });
  assert.equal(rl.res.allPassed, false);
  assert.equal(rl.res.bands[0].recoveryState, "TIMEOUT_RECOVERED");

  assert.equal((await runFault({ savedChanged: true })).res.allPassed, false);
  assert.equal((await runFault({ probeErr: "REVERT_FAIL" })).res.allPassed, false);

  const or = await runFault({ rejectOpen: true });
  assert.equal(or.res.allPassed, false);
  assert.deepEqual(or.disconnects, [false]);
  assert.equal(or.res.bands[1].status, "fail");
  assert.equal(or.res.bands[1].recoveryState, "TIMEOUT_RECOVERED");

  const bf = await runFault({ badFrame: true });
  assert.equal(bf.res.allPassed, false);
  assert.deepEqual(bf.disconnects, [false]);
  assert.equal(bf.res.bands[1].sentFrames, 2);
  assert.equal(bf.res.bands[1].validReplies, 1);
  assert.equal(bf.res.bands[1].crcFail, 1);
});

test("Employee 1 S3.2/S3.3/S3.4 regressions: exitLost/noiseExpiry, enterAckLost/badSid, restoreNoSid, wrongProbeQuery, missingBaseline, linkError, sendRejected, channelUnsafe, 1bit, 7thTimeout & cancel", async () => {
  // Part A: S3.2 app.js maintenance exit loss + unrelated RX noise expiry
  const appSource = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
  const clip = (a, b) => appSource.slice(appSource.indexOf(a), appSource.indexOf(b, appSource.indexOf(a)));
  const runMaintHarness = (effectiveModeInit, scenario) => {
    let pendingMaintenanceTimer = null;
    let pendingMaintenance = null;
    let maintenanceResponseMatched = false;
    let maintenanceConfirmed = false;
    let maintenanceLastActivityMs = 0;
    let effectiveMode = effectiveModeInit;
    let visibilityReconfirmRequired = false;
    let stageIdentityInvalidated = false;
    let wiredSessionGen = 1;
    let maintenanceRequestSessionGen = 1;
    let pendingQuery = null;
    let baudSelfTestActive = false;
    const client = { connected: true };
    let now = 3000;
    const MAINTENANCE_IDLE_MS = 55000;
    let timerFn = null;
    const Date = { now: () => now };
    const byId = () => ({});
    const setBadge = () => {};
    const setControls = () => {};
    const renderEnvStageBar = () => {};
    const setTimeout = fn => { timerFn = fn; return 1; };
    const clearTimeout = () => { timerFn = null; };
    const appendSystem = () => {};
    const extractJsonResponse = () => null;
    const execLocalAt = () => Promise.reject(new Error("stub"));
    const body = `
      ${clip("function clearPendingMaintenance()", "function resetQuery(")}
      function feedLine(line, applied) {
        ${clip("if (pendingMaintenance && maintenanceRequestSessionGen === wiredSessionGen", "if (line === \"ERROR\")")}
      }
      beginMaintenance("enter");
      feedLine("+MCUAPPLY", { pc_config: true });
      feedLine("OK", null);
      if (scenario === "duringExit") {
        beginMaintenance("exit");
      } else if (scenario === "exitLost") {
        beginMaintenance("exit");
        advanceNow(8000);
        runLatestTimer();
      } else if (scenario === "noise") {
        advanceNow(54000);
        feedLine("UNRELATED_NOISE", null);
        advanceNow(9000);
      }
      try { ensureDiagSafeChannel(); return "ALLOWED"; } catch (e) { return "BLOCKED:" + e.message; }
    `;
    return new Function(
      "scenario",
      "pendingMaintenanceTimer", "pendingMaintenance", "maintenanceResponseMatched",
      "maintenanceConfirmed", "maintenanceLastActivityMs", "effectiveMode",
      "visibilityReconfirmRequired", "stageIdentityInvalidated",
      "wiredSessionGen", "maintenanceRequestSessionGen",
      "pendingQuery", "baudSelfTestActive", "client", "MAINTENANCE_IDLE_MS",
      "Date", "byId", "setBadge", "setControls", "renderEnvStageBar",
      "setTimeout", "clearTimeout", "appendSystem",
      "extractJsonResponse", "execLocalAt", "runLatestTimer", "advanceNow",
      body
    )(scenario, pendingMaintenanceTimer, pendingMaintenance, maintenanceResponseMatched,
      maintenanceConfirmed, maintenanceLastActivityMs, effectiveMode,
      visibilityReconfirmRequired, stageIdentityInvalidated,
      wiredSessionGen, maintenanceRequestSessionGen,
      pendingQuery, baudSelfTestActive, client, MAINTENANCE_IDLE_MS,
      Date, byId, setBadge, setControls, renderEnvStageBar,
      setTimeout, clearTimeout, appendSystem,
      extractJsonResponse, execLocalAt, () => { if (timerFn) timerFn(); }, ms => { now += ms; });
  };

  assert.equal(runMaintHarness(1, "normal"), "ALLOWED");
  assert.match(runMaintHarness(1, "duringExit"), /^BLOCKED:/);
  assert.match(runMaintHarness(1, "exitLost"), /^BLOCKED:/);
  assert.match(runMaintHarness(1, "noise"), /^BLOCKED:/);

  // Part B: S3.3 & S3.4 baud-probe edge cases
  const id = { uid: "0123456789ABCDEF01234567", boot_id: 7, fw: "fixture" };
  const baseRs232 = { effective_baud: 115200, saved_baud: 115200, persisted: true };

  // 1) Missing saved_baud/persisted rejected BEFORE sweeping
  const missingBase = await runBaudSelfTestSweep({
    runOrigEffective: 115200,
    baselineIdentity: id,
    baselineRs232: { effective_baud: 115200 },
    capability: { baud_probe: 1 },
    execAt: async () => { throw new Error("must not tx"); },
    reopenBaud: async () => {}
  });
  assert.equal(missingBase.allPassed, false);
  assert.equal(missingBase.bands.length, 0);

  const runEdge = async fault => {
    const trace = [];
    let safe = true;
    let current = 115200;
    let sid = "";
    let tx = 0;
    let cancelFlag = false;
    const res = await runBaudSelfTestSweep({
      execAt: async c => {
        if (!safe) trace.push("UNSAFE:" + c.split("=")[0]);
        if (c.startsWith("AT+MCULINKCHK=")) {
          const [s, q, crc] = c.split("=")[1].split(",");
          if (fault === "sendRejected") throw new Error("before write");
          tx += 1;
          if (fault === "cancel3" && tx === 3) cancelFlag = true;
          if (fault === "sevenTimeout" && tx === 7) return { ok: false, timeout: true };
          let inv = invertHex(buildLinkCheckPayload(Number(q)));
          if (fault === "onebit" && Number(q) === 1) {
            inv = (Number.parseInt(inv[0], 16) ^ 1).toString(16).toUpperCase() + inv.slice(1);
          }
          return { ok: fault !== "linkError", errorCode: fault === "linkError" ? 6 : null, data: { sid: s, seq: Number(q), ul_ok: true, len: 128, rx_crc: crc, rx_err: 0, rx_diag_ok: true, inv } };
        }
        trace.push(c.split("=")[1]?.split(",")[0] ?? c);
        if (fault === "expireBetweenReads" && c === "AT+MCUBAUDPROBE?") safe = false;
        if (fault === "lateCancel" && c === "AT+MCUVER?") cancelFlag = true;
        if (c === "AT+MCUVER?") return { ok: true, data: id };
        if (c === "AT+MCURS232?") return { ok: true, data: { saved_baud: 115200, effective_baud: current, persisted: true } };
        if (c === "AT+MCUBAUDPROBE?") {
          return { ok: true, data: { ver: fault === "wrongProbeQuery" ? 2 : 1, state: "IDLE", sid: "00000000", cur: fault === "wrongProbeQuery" ? 9600 : current, rx_err: 0, base_rx_err: 0, rx_diag_ok: true, err: "NONE" } };
        }
        const [op, s, t] = c.split("=")[1].split(",");
        sid = s;
        if (op === "RESTORE") {
          if (fault === "restoreNoSidWrongBaud") return { ok: true, data: { state: "RESTORING", baud: 9600, ver: 1 } };
          current = 115200;
          return { ok: true, data: { state: "IDLE", sid, baud: 115200, ver: 1 } };
        }
        if (fault === "enterAckLost") throw new Error("ENTER response lost");
        if (fault === "enterBadSid") return { ok: true, data: { state: "SWITCHING", sid: "FFFFFFFF", ver: 1, orig_eff: 115200, target: Number(t) } };
        current = Number(t);
        return { ok: true, data: { state: "SWITCHING", sid, ver: 1, orig_eff: 115200, orig_saved: 115200, target: Number(t) } };
      },
      baselineIdentity: id,
      baselineRs232: baseRs232,
      runOrigEffective: 115200,
      capability: { baud_probe: 1, rx_error_counters: true },
      delay: async ms => trace.push(`delay:${ms}`),
      idleMs: 2500,
      sidGenerator: i => `1234500${i}`,
      targetBauds: fault === "disconnectedAfterError" ? [256000, 128000] : [256000],
      isCancelled: () => cancelFlag,
      ensureSafeChannel: async () => { if (!safe) throw new Error("expired or mode unknown"); },
      disconnectPort: async clear => { trace.push(`disconnect:${clear}`); safe = false; },
      reopenBaud: async b => {
        trace.push(`open:${b}`);
        if (fault === "disconnectedAfterError" && b === 256000) throw new Error("open rejected");
        if (fault === "expiredDuringReopen") safe = false;
        if (b === 115200 && fault !== "disconnectedAfterError" && fault !== "expiredDuringReopen") safe = true;
        current = b;
      }
    });
    return { res, trace };
  };

  for (const name of ["restoreNoSidWrongBaud", "wrongProbeQuery", "linkError", "onebit"]) {
    const out = await runEdge(name);
    assert.equal(out.res.allPassed, false, `${name} must fail`);
    assert.equal(out.res.bands[0].status, "fail");
  }

  // enterAckLost & enterBadSid must wait idleMs+300 and reopen 115200 BEFORE issuing RESTORE/queries
  for (const name of ["enterAckLost", "enterBadSid"]) {
    const { res, trace } = await runEdge(name);
    assert.equal(res.allPassed, false);
    assert.equal(trace.includes("open:256000"), false, `${name} must not open target`);
    assert.equal(trace.includes("RESTORE"), false, `${name} must not send blind RESTORE before recovery`);
    assert.ok(trace.indexOf("delay:2800") < trace.indexOf("open:115200"));
    assert.ok(trace.indexOf("open:115200") < trace.indexOf("AT+MCUBAUDPROBE?"));
  }

  // sendRejected: 0 sentFrames, 8 untriggeredFrames, stoppedEarly: true
  const sr = await runEdge("sendRejected");
  assert.equal(sr.res.allPassed, false);
  assert.equal(sr.res.bands[0].sentFrames, 0);
  assert.equal(sr.res.bands[0].untriggeredFrames, 8);
  assert.equal(sr.res.bands[0].stoppedEarly, true);

  // expiredDuringReopen & disconnectedAfterError: 0 post-band queries when unsafe, no throw
  for (const name of ["expiredDuringReopen", "disconnectedAfterError"]) {
    const { res, trace } = await runEdge(name);
    assert.equal(res.allPassed, false);
    assert.equal(trace.some(x => x.startsWith("UNSAFE:")), false, `${name} must send 0 queries on unsafe channel`);
    assert.equal(res.bands[0].recoveryState, "CHANNEL_UNSAFE");
  }

  // sevenTimeout: exact stats [7 sent, 6 valid, 1 untriggered, 1 timeout, 768 B, 0 bits, stoppedEarly]
  const st = await runEdge("sevenTimeout");
  assert.equal(st.res.allPassed, false);
  assert.equal(st.res.bands[0].sentFrames, 7);
  assert.equal(st.res.bands[0].validReplies, 6);
  assert.equal(st.res.bands[0].untriggeredFrames, 1);
  assert.equal(st.res.bands[0].timeouts, 1);
  assert.equal(st.res.bands[0].comparableBytes, 768);
  assert.equal(st.res.bands[0].diffBits, 0);
  assert.equal(st.res.bands[0].stoppedEarly, true);

  // cancel at frame 3
  const cn = await runEdge("cancel3");
  assert.equal(cn.res.allPassed, false);
  assert.equal(cn.res.cancelled, true);
  assert.equal(cn.res.bands[0].sentFrames, 3);
  assert.equal(cn.res.bands[0].stoppedEarly, true);

  // R2: lateCancel during AT+MCUVER? MUST set allPassed:false alongside cancelled:true
  const lc = await runEdge("lateCancel");
  assert.equal(lc.res.cancelled, true);
  assert.equal(lc.res.allPassed, false);
  assert.equal(lc.res.bands[0].status, "fail");

  // R3: expireBetweenReads right after AT+MCUBAUDPROBE? -> 0 AT+MCURS232?, 0 AT+MCUVER?, CHANNEL_UNSAFE
  const ebr = await runEdge("expireBetweenReads");
  assert.equal(ebr.res.allPassed, false);
  assert.equal(ebr.res.bands[0].recoveryState, "CHANNEL_UNSAFE");
  assert.equal(ebr.trace.includes("AT+MCURS232?"), false);
  assert.equal(ebr.trace.includes("AT+MCUVER?"), false);

  // R3: restoreNoSidWrongBaud must disconnect+open 115200 only ONCE (not twice when safe becomes false during disconnect)
  const rnsw = await runEdge("restoreNoSidWrongBaud");
  assert.equal(rnsw.trace.filter(x => x === "disconnect:false").length, 1);
  assert.equal(rnsw.trace.filter(x => x === "open:115200").length, 1);
});

test("Live COM8 regressions: SerialClient recovers FramingError during probe/TX crosstalk without disconnect and openTimeout prevents UI hang", async () => {
  const { SerialClient, SERIAL_STATE } = await import("../src/serial-client.js");
  let isOpen = false;
  let readerLocked = false;
  let pendingRead = null;
  let hangNextOpen = false;
  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x067b, usbProductId: 0x23a3 }),
    get readable() {
      if (!isOpen) return null;
      return {
        getReader() {
          if (readerLocked) throw new Error("locked");
          readerLocked = true;
          return {
            read: () => new Promise((resolve, reject) => { pendingRead = { resolve, reject }; }),
            cancel: async () => { if (pendingRead) { pendingRead.resolve({ done: true }); pendingRead = null; } },
            releaseLock: () => { readerLocked = false; }
          };
        }
      };
    },
    get writable() {
      if (!isOpen) return null;
      return {
        getWriter: () => ({
          write: async () => {},
          releaseLock: () => {}
        })
      };
    },
    async open() {
      if (hangNextOpen) return new Promise(() => {});
      isOpen = true;
    },
    async close() {
      isOpen = false;
    }
  };

  const client = new SerialClient({ closeTimeoutMs: 200, openTimeoutMs: 60 });
  const rxChunks = [];
  const lineErrors = [];
  client.addEventListener("rx", e => rxChunks.push(new TextDecoder().decode(e.detail)));
  client.addEventListener("line-error", e => lineErrors.push(e.detail));

  await client.open(mockPort, 57600);
  client.setLineErrorRecovery(true);
  const fe = new Error("Framing error");
  fe.name = "FramingError";
  pendingRead.reject(fe);
  await new Promise(r => setTimeout(r, 25));

  assert.equal(client.connected, true, "recoverable FramingError during baud probe must NOT disconnect port");
  assert.equal(lineErrors.length, 1);
  pendingRead.resolve({
    done: false,
    value: new TextEncoder().encode("o\x7f+MCUBAUDPROBE:{\"ver\":1,\"state\":\"ACTIVE\",\"sid\":\"12345678\",\"orig_eff\":57600,\"orig_saved\":57600,\"target\":57600}\r\nOK\r\n")
  });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(rxChunks.length, 1);
  client.setLineErrorRecovery(false);
  await client.disconnect();

  hangNextOpen = true;
  await assert.rejects(client.open(mockPort, 57600), err => err.name === "TimeoutError");
  assert.notEqual(client.state, SERIAL_STATE.OPENING, "openTimeout must exit OPENING state so UI controls never freeze");
});

test("Late 350ms FramingError after AT+MCUMODE? TX recovers without disconnect and retries query cleanly", async () => {
  const { SerialClient } = await import("../src/serial-client.js");
  let isOpen = false;
  let readerLocked = false;
  let pendingRead = null;
  let writes = [];
  let modeQueries = 0;

  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x067b, usbProductId: 0x23a3 }),
    get readable() {
      if (!isOpen) return null;
      return {
        getReader() {
          if (readerLocked) throw new Error("locked");
          readerLocked = true;
          return {
            read: () => new Promise((resolve, reject) => { pendingRead = { resolve, reject }; }),
            cancel: async () => { if (pendingRead) { pendingRead.resolve({ done: true }); pendingRead = null; } },
            releaseLock: () => { readerLocked = false; }
          };
        }
      };
    },
    get writable() {
      if (!isOpen) return null;
      return {
        getWriter: () => ({
          write: async bytes => {
            const txt = new TextDecoder().decode(bytes).trim();
            writes.push(txt);
            if (txt === "AT+MCUMODE?") {
              modeQueries += 1;
              if (modeQueries === 1) {
                setTimeout(() => {
                  pendingRead?.resolve({ done: false, value: new TextEncoder().encode("\x1F+") });
                  setTimeout(() => {
                    const fe = new Error("Framing error");
                    fe.name = "FramingError";
                    pendingRead?.reject(fe);
                  }, 190);
                }, 150);
              } else {
                setTimeout(() => {
                  pendingRead?.resolve({ done: false, value: new TextEncoder().encode('\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n') });
                }, 20);
              }
            }
          },
          releaseLock: () => {}
        })
      };
    },
    async open() { isOpen = true; },
    async close() { isOpen = false; }
  };

  const client = new SerialClient({ closeTimeoutMs: 200, openTimeoutMs: 200 });
  const chunks = [];
  let disconnected = 0;
  client.addEventListener("rx", e => chunks.push(new TextDecoder().decode(e.detail)));
  client.addEventListener("state", e => { if (e.detail?.unexpected) disconnected += 1; });

  await client.open(mockPort, 57600);
  await client.write(new TextEncoder().encode("AT+MCUMODE?\r\n"));
  await new Promise(r => setTimeout(r, 400));

  assert.equal(disconnected, 0, "340ms late FramingError after TX must recover inside 1000ms crosstalk window");
  assert.equal(client.connected, true);
  assert.ok(client.recoverableLineErrors >= 1);

  await client.write(new TextEncoder().encode("AT+MCUMODE?\r\n"));
  await new Promise(r => setTimeout(r, 50));
  assert.ok(chunks.some(c => c.includes('"effective":0')));
  await client.disconnect();
});

test("SerialClient writeTimeoutMs aborts stalled writer, releases lock, and allows recovery", async () => {
  const { SerialClient } = await import("../src/serial-client.js");
  let isOpen = false;
  let writerLocked = false;
  let holdNextWrite = true;
  let abortCalled = 0;
  let pendingRead = null;
  const writes = [];
  const port = {
    getInfo: () => ({ usbVendorId: 0x067b, usbProductId: 0x23a3 }),
    get readable() {
      if (!isOpen) return null;
      return {
        getReader() {
          return {
            read: () => new Promise((resolve, reject) => { pendingRead = { resolve, reject }; }),
            cancel: async () => { pendingRead?.resolve({ value: undefined, done: true }); pendingRead = null; },
            releaseLock() {}
          };
        }
      };
    },
    get writable() {
      if (!isOpen) return null;
      return {
        getWriter() {
          if (writerLocked) throw new Error("WritableStream is locked");
          writerLocked = true;
          return {
            write(bytes) {
              writes.push(bytes);
              if (holdNextWrite) {
                holdNextWrite = false;
                return new Promise(() => {});
              }
              return Promise.resolve();
            },
            async abort() {
              abortCalled += 1;
            },
            releaseLock() {
              writerLocked = false;
            }
          };
        }
      };
    },
    async open() { isOpen = true; },
    async close() { isOpen = false; }
  };

  const client = new SerialClient({ closeTimeoutMs: 200, openTimeoutMs: 200, writeTimeoutMs: 50 });
  await client.open(port, 57600);
  await assert.rejects(
    () => client.write(new Uint8Array([0x41])),
    (err) => err?.name === "TimeoutError" && err?.stage === "write"
  );
  assert.equal(abortCalled, 1);
  assert.equal(writerLocked, false);

  await client.write(new Uint8Array([0x42]));
  assert.equal(writes.length, 2);
  assert.equal(writerLocked, false);
  await client.disconnect();
});

test("P0-03 历史累计 dma_ovf/rx_ore/rx_err 不得误判为本轮新增，仅按本轮增量失败", async () => {
  const baseVer = { uid: "35473931FF125045FFFF6014", boot_id: 2, fw: "V3.0.0" };
  const baseRs232 = { effective_baud: 256000, saved_baud: 256000, persisted: true };
  const cap = { baud_probe: 1, link_chk: 1, rx_error_counters: true };

  const runCase = async ({ rxOre = 0, dmaOvf = 0, dmaErr = 0, rxEpoch = 0, baseRxErr = 0, rxErr = 0, linkChkRxErr = 0, rxDiagOk = true }) => {
    let activeSid = "";
    let state = "IDLE";
    const execAt = async cmd => {
      if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) {
        activeSid = cmd.split(",")[1];
        state = "ACTIVE";
        return { ok: true, data: { ver: 1, state: "ACTIVE", sid: activeSid, orig_eff: 256000, orig_saved: 256000, target: 256000 } };
      }
      if (cmd.startsWith("AT+MCULINKCHK=")) {
        const parts = cmd.slice("AT+MCULINKCHK=".length).split(",");
        const seq = Number(parts[1]);
        const crc = parts[2];
        const payload = buildLinkCheckPayload(seq, 128);
        return { ok: true, data: { sid: activeSid, seq, len: 128, ul_ok: true, rx_crc: crc, rx_err: linkChkRxErr, dma_ovf: dmaOvf, rx_diag_ok: rxDiagOk, inv: invertHex(payload) } };
      }
      if (cmd.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
        state = "IDLE";
        return { ok: true, data: { ver: 1, state: "IDLE", sid: activeSid, baud: 256000 } };
      }
      if (cmd === "AT+MCUBAUDPROBE?") {
        return { ok: true, data: { ver: 1, state, sid: activeSid, cur: 256000, err: "NONE", rx_fe: 0, rx_pe: 0, rx_ore: rxOre, dma_ovf: dmaOvf, dma_err: dmaErr, rx_epoch: rxEpoch, base_rx_err: baseRxErr, rx_err: rxErr, rx_diag_ok: rxDiagOk } };
      }
      if (cmd === "AT+MCURS232?") return { ok: true, data: { ...baseRs232 } };
      if (cmd === "AT+MCUVER?") return { ok: true, data: { ...baseVer } };
      return { ok: false };
    };
    return await runBaudSelfTestSweep({
      execAt,
      reopenBaud: async () => {},
      getLinkCounters: () => ({ recoverableErrors: 0, noiseBytes: 0 }),
      runOrigEffective: 256000,
      baselineIdentity: baseVer,
      baselineRs232: baseRs232,
      capability: cap,
      targetBauds: [256000],
      frameCountForBaud: () => 2,
      delay: async () => {}
    });
  };

  // Row 1: All zeros -> PASS
  const r0 = await runCase({});
  assert.equal(r0.allPassed, true);
  assert.equal(r0.bands[0].mcuRxErrors, 0);

  // Row 2: Historical dma_ovf=61, rx_ore=1, rx_err=62, base_rx_err=62 (delta=0) -> PASS, history preserved
  const rHist = await runCase({ rxOre: 1, dmaOvf: 61, rxEpoch: 61, baseRxErr: 62, rxErr: 62, linkChkRxErr: 0 });
  assert.equal(rHist.allPassed, true);
  assert.equal(rHist.bands[0].status, "pass");
  assert.equal(rHist.bands[0].mcuRxErrors, 0);
  assert.equal(rHist.bands[0].mcuHistDiag.dma_ovf, 61);
  assert.equal(rHist.bands[0].mcuHistDiag.rx_ore, 1);

  // Row 3: Historical base=62, one new overflow rx_err=63 -> FAIL with delta=1 (NOT 62!)
  const rNew = await runCase({ rxOre: 1, dmaOvf: 62, rxEpoch: 62, baseRxErr: 62, rxErr: 63, linkChkRxErr: 1 });
  assert.equal(rNew.allPassed, false);
  assert.equal(rNew.bands[0].status, "fail");
  assert.equal(rNew.bands[0].mcuRxErrors, 1);

  // Missing rx_diag_ok -> FAIL
  const rMissing = await runCase({ rxOre: 1, dmaOvf: 61, rxEpoch: 61, baseRxErr: 62, rxErr: 62, rxDiagOk: null });
  assert.equal(rMissing.allPassed, false);

  // Regressed rx_err < base_rx_err -> FAIL
  const rRegress = await runCase({ rxOre: 1, dmaOvf: 61, rxEpoch: 61, baseRxErr: 62, rxErr: 61 });
  assert.equal(rRegress.allPassed, false);
});

test("self-test fails on out-of-frame noise bytes, recoverable line errors, and MCU rx_err delta", async () => {
  const baseVer = { uid: "35473931FF125045FFFF6014", boot_id: 1, fw: "V3.0.0" };
  const baseRs232 = { effective_baud: 115200, saved_baud: 115200, persisted: true };
  const cap = { baud_probe: 1, link_chk: 1, rx_error_counters: true };

  const makeMockExec = ({ mcuRxErr = 0, injectHook = null } = {}) => {
    let activeSid = "";
    let state = "IDLE";
    return async (cmd) => {
      if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) {
        activeSid = cmd.split(",")[1];
        state = "ACTIVE";
        return { ok: true, data: { ver: 1, state: "ACTIVE", sid: activeSid, orig_eff: 115200, orig_saved: 115200, target: 115200 } };
      }
      if (cmd.startsWith("AT+MCULINKCHK=")) {
        const parts = cmd.slice("AT+MCULINKCHK=".length).split(",");
        const seq = Number(parts[1]);
        const crc = parts[2];
        const payload = buildLinkCheckPayload(seq, 128);
        if (injectHook) injectHook(seq);
        return { ok: true, data: { sid: activeSid, seq, len: 128, ul_ok: true, rx_crc: crc, rx_err: mcuRxErr, rx_diag_ok: true, inv: invertHex(payload) } };
      }
      if (cmd.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
        state = "IDLE";
        return { ok: true, data: { ver: 1, state: "IDLE", sid: activeSid, baud: 115200 } };
      }
      if (cmd === "AT+MCUBAUDPROBE?") {
        return { ok: true, data: { ver: 1, state, sid: activeSid, cur: 115200, err: "NONE", base_rx_err: 0, rx_err: mcuRxErr, rx_diag_ok: true } };
      }
      if (cmd === "AT+MCURS232?") return { ok: true, data: { ...baseRs232 } };
      if (cmd === "AT+MCUVER?") return { ok: true, data: { ...baseVer } };
      return { ok: false };
    };
  };

  // Case 1: out-of-frame noise bytes (e.g. FB FD 7F) must FAIL the band even if CRC/inv match
  const noiseCounters = { recoverableErrors: 0, noiseBytes: 0 };
  const noiseRes = await runBaudSelfTestSweep({
    execAt: makeMockExec({ injectHook: () => { noiseCounters.noiseBytes += 3; } }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ ...noiseCounters }),
    runOrigEffective: 115200,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: cap,
    targetBauds: [115200],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(noiseRes.allPassed, false);
  assert.equal(noiseRes.bands[0].status, "fail");
  assert.equal(noiseRes.bands[0].noiseBytes, 6);

  // Case 2: recoverable line errors (e.g. FramingError) must FAIL the band
  const lineCounters = { recoverableErrors: 0, noiseBytes: 0 };
  const lineRes = await runBaudSelfTestSweep({
    execAt: makeMockExec({ injectHook: (seq) => { if (seq === 1) lineCounters.recoverableErrors += 2; } }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ ...lineCounters }),
    runOrigEffective: 115200,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: cap,
    targetBauds: [115200],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(lineRes.allPassed, false);
  assert.equal(lineRes.bands[0].status, "fail");
  assert.equal(lineRes.bands[0].lineErrors, 2);

  // Case 3: MCU hardware RX error counter delta (rx_err > 0) must FAIL the band
  const mcuErrRes = await runBaudSelfTestSweep({
    execAt: makeMockExec({ mcuRxErr: 1 }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ recoverableErrors: 0, noiseBytes: 0 }),
    runOrigEffective: 115200,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: cap,
    targetBauds: [115200],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(mcuErrRes.allPassed, false);
  assert.equal(mcuErrRes.bands[0].status, "fail");
  assert.equal(mcuErrRes.bands[0].mcuRxErrors, 1);
});

test("P0-02A/B/C regressions: printable garbage, final recovery noise, missing capability, negative/regressed rx_err", async () => {
  const baseVer = { uid: "35473931FF125045FFFF6014", boot_id: 1, fw: "V3.0.0" };
  const baseRs232 = { effective_baud: 256000, saved_baud: 256000, persisted: true };

  // P0-02C: missing rx_error_counters capability must NOT pass strict sweep
  const noCapRes = await runBaudSelfTestSweep({
    execAt: async () => ({ ok: true, data: {} }),
    reopenBaud: async () => {},
    runOrigEffective: 256000,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: { baud_probe: 1, link_chk: 1 },
    targetBauds: [256000],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(noCapRes.allPassed, false);
  assert.equal(noCapRes.passedHighSpeed.length, 0);

  const makeExec = ({ extraLine = "", finalNoiseFn = null, rxErrVal = 0, baseErrVal = 0 } = {}) => {
    let activeSid = "";
    let state = "IDLE";
    return async cmd => {
      if (cmd.startsWith("AT+MCUBAUDPROBE=START,")) {
        activeSid = cmd.split(",")[1];
        state = "ACTIVE";
        return { ok: true, data: { ver: 1, state: "ACTIVE", sid: activeSid, orig_eff: 256000, orig_saved: 256000, target: 256000 } };
      }
      if (cmd.startsWith("AT+MCULINKCHK=")) {
        const parts = cmd.slice("AT+MCULINKCHK=".length).split(",");
        const seq = Number(parts[1]);
        const crc = parts[2];
        const payload = buildLinkCheckPayload(seq, 128);
        const lines = extraLine ? [extraLine, `+MCULINKCHK:{"sid":"${activeSid}","seq":${seq}}`, "OK"] : [];
        return { ok: true, lines, data: { sid: activeSid, seq, len: 128, ul_ok: true, rx_crc: crc, rx_err: rxErrVal, rx_diag_ok: true, inv: invertHex(payload) } };
      }
      if (cmd.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
        state = "IDLE";
        return { ok: true, data: { ver: 1, state: "IDLE", sid: activeSid, baud: 256000 } };
      }
      if (cmd === "AT+MCUBAUDPROBE?") {
        return { ok: true, data: { ver: 1, state, sid: activeSid, cur: 256000, err: "NONE", base_rx_err: baseErrVal, rx_err: rxErrVal, rx_diag_ok: true } };
      }
      if (cmd === "AT+MCURS232?") return { ok: true, data: { ...baseRs232 } };
      if (cmd === "AT+MCUVER?") {
        if (finalNoiseFn) finalNoiseFn();
        return { ok: true, data: { ...baseVer } };
      }
      return { ok: false };
    };
  };

  // P0-02A: printable ASCII garbage ("XYZ") must FAIL
  const printableRes = await runBaudSelfTestSweep({
    execAt: makeExec({ extraLine: "XYZ" }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ recoverableErrors: 0, noiseBytes: 0 }),
    runOrigEffective: 256000,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: { baud_probe: 1, link_chk: 1, rx_error_counters: true },
    targetBauds: [256000],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(printableRes.allPassed, false);
  assert.equal(printableRes.bands[0].status, "fail");
  assert.ok(printableRes.bands[0].noiseBytes >= 3);

  // P0-02B: noise injected during final AT+MCUVER? must FAIL
  const finalCtr = { recoverableErrors: 0, noiseBytes: 0 };
  const finalRes = await runBaudSelfTestSweep({
    execAt: makeExec({ finalNoiseFn: () => { finalCtr.noiseBytes += 3; } }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ ...finalCtr }),
    runOrigEffective: 256000,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: { baud_probe: 1, link_chk: 1, rx_error_counters: true },
    targetBauds: [256000],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(finalRes.allPassed, false);
  assert.equal(finalRes.bands[0].status, "fail");
  assert.equal(finalRes.bands[0].noiseBytes, 3);

  // P0-02C: negative rx_err must FAIL
  const negRes = await runBaudSelfTestSweep({
    execAt: makeExec({ rxErrVal: -1 }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ recoverableErrors: 0, noiseBytes: 0 }),
    runOrigEffective: 256000,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: { baud_probe: 1, link_chk: 1, rx_error_counters: true },
    targetBauds: [256000],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(negRes.allPassed, false);
  assert.equal(negRes.bands[0].status, "fail");

  // P0-02C: regressed rx_err < base_rx_err must FAIL
  const regRes = await runBaudSelfTestSweep({
    execAt: makeExec({ rxErrVal: 0, baseErrVal: 5 }),
    reopenBaud: async () => {},
    getLinkCounters: () => ({ recoverableErrors: 0, noiseBytes: 0 }),
    runOrigEffective: 256000,
    baselineIdentity: baseVer,
    baselineRs232: baseRs232,
    capability: { baud_probe: 1, link_chk: 1, rx_error_counters: true },
    targetBauds: [256000],
    frameCountForBaud: () => 2,
    delay: async () => {}
  });
  assert.equal(regRes.allPassed, false);
  assert.equal(regRes.bands[0].status, "fail");
});

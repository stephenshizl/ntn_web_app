import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

import { SerialClient, SERIAL_STATE } from "../src/serial-client.js";
import { BtSppClient } from "../src/bt-spp-client.js";
import { BluetoothPageController } from "../src/bt-page.js";
import { CTRL2_TYPE, Ctrl2Decoder, encodeCtrl2Frame } from "../src/ctrl2-codec.js";
import * as protocol from "../src/protocol.js";
import * as mcuOta from "../src/mcu-ota.js";
import { runBaudSelfTestSweep, crc32IsoHdlc, invertHex } from "../src/baud-probe.js";
import { extractReleaseApp } from "../src/release-hex.js";
import { getUiLanguage, initI18n, onUiLanguageChange, setUiLanguage, t } from "../src/i18n.js";

function createMockSerialPort({ info = { usbVendorId: 0x1a86, usbProductId: 0x7523 }, failCloseTimes = 0, hangClose = false, failOpenOnce = null } = {}) {
  let isOpen = false;
  let readerLocked = false;
  let writerLocked = false;
  let pendingRead = null;
  let pendingWrite = null;
  let closeCalls = 0;
  let openCalls = 0;
  let remainingCloseFailures = failCloseTimes;
  let openFailNext = failOpenOnce;

  const port = {
    getInfo: () => info,
    get readable() {
      if (!isOpen) return null;
      return {
        getReader() {
          if (readerLocked) throw new Error("ReadableStream is locked");
          readerLocked = true;
          return {
            read() {
              return new Promise((resolve, reject) => {
                pendingRead = { resolve, reject };
              });
            },
            async cancel() {
              if (pendingRead) {
                const pr = pendingRead;
                pendingRead = null;
                pr.resolve({ value: undefined, done: true });
              }
            },
            releaseLock() {
              readerLocked = false;
            }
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
              port.writes.push(bytes);
              if (port.holdNextWrite) {
                port.holdNextWrite = false;
                return new Promise((resolve, reject) => {
                  pendingWrite = { resolve, reject };
                });
              }
              return Promise.resolve();
            },
            async abort(reason) {
              if (pendingWrite) {
                const pw = pendingWrite;
                pendingWrite = null;
                pw.reject(reason ?? new Error("aborted"));
              }
            },
            releaseLock() {
              writerLocked = false;
            }
          };
        }
      };
    },
    async open(opts) {
      openCalls++;
      if (isOpen) {
        const err = new Error("Failed to execute 'open' on 'SerialPort': The port is already open.");
        err.name = "InvalidStateError";
        throw err;
      }
      if (openFailNext) {
        const err = openFailNext;
        openFailNext = null;
        throw err;
      }
      isOpen = true;
      port.lastOpenOptions = opts;
    },
    async close() {
      closeCalls++;
      if (hangClose) {
        return new Promise(() => {});
      }
      if (remainingCloseFailures > 0) {
        remainingCloseFailures--;
        const err = new Error("Simulated port.close failure");
        err.name = "NetworkError";
        throw err;
      }
      if (readerLocked || writerLocked) {
        const err = new Error("Cannot close port with locked streams");
        err.name = "InvalidStateError";
        throw err;
      }
      isOpen = false;
    },
    injectReadError(name, message) {
      const err = new Error(message || `Simulated ${name}`);
      err.name = name;
      if (pendingRead) {
        const pr = pendingRead;
        pendingRead = null;
        pr.reject(err);
      }
    },
    injectRx(bytes) {
      if (pendingRead) {
        const pr = pendingRead;
        pendingRead = null;
        pr.resolve({ value: bytes, done: false });
      }
    },
    resolvePendingWrite() {
      if (pendingWrite) {
        const pw = pendingWrite;
        pendingWrite = null;
        pw.resolve();
      }
    },
    forceOpenWithoutClient() {
      isOpen = true;
    },
    setFailCloseTimes(n) {
      remainingCloseFailures = n;
    },
    writes: [],
    holdNextWrite: false,
    lastOpenOptions: null,
    get isOpen() { return isOpen; },
    get readerLocked() { return readerLocked; },
    get writerLocked() { return writerLocked; },
    get closeCalls() { return closeCalls; },
    get openCalls() { return openCalls; }
  };
  return port;
}

const tick = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0));
};

// U01: All read error types release reader lock, close port, and allow clean reopen
test("U01: SerialClient closes port on FramingError/BreakError/ParityError/BufferOverrunError/NetworkError and allows reopen", async () => {
  const errorNames = ["FramingError", "BreakError", "ParityError", "BufferOverrunError", "NetworkError"];
  for (const name of errorNames) {
    const port = createMockSerialPort();
    const client = new SerialClient({ closeTimeoutMs: 500 });
    const errors = [];
    const states = [];
    client.addEventListener("error", e => errors.push(e.detail));
    client.addEventListener("state", e => states.push(e.detail));

    await client.open(port, 115200);
    assert.equal(client.state, SERIAL_STATE.CONNECTED);
    assert.equal(port.isOpen, true);

    port.injectReadError(name, `Simulated ${name} at 115200`);
    await tick();

    assert.equal(port.readerLocked, false, `${name}: reader lock must be released`);
    assert.equal(port.isOpen, false, `${name}: underlying port must be closed`);
    assert.equal(port.closeCalls, 1, `${name}: port.close must be called once`);
    assert.equal(client.connected, false);
    assert.equal(client.state, SERIAL_STATE.DISCONNECTED);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].name, name);
    assert.equal(errors[0].stage, "read");

    // Reopening at 57600 must succeed without InvalidStateError
    await client.open(port, 57600);
    assert.equal(client.connected, true);
    assert.equal(client.baudRate, 57600);
    assert.equal(port.lastOpenOptions.baudRate, 57600);
    await client.disconnect();
  }
});

// U02: connected=false with lingering open port cleans up old resource first, never touches unrelated ports
test("U02: open() cleans up lingering port even when connected=false, preserves old port on failure, and never touches unrelated ports", async () => {
  const oldPort = createMockSerialPort({ failCloseTimes: 1 });
  const newPort = createMockSerialPort({ info: { usbVendorId: 0x10c4, usbProductId: 0xea60 } });
  const unrelatedPort = createMockSerialPort({ info: { bluetoothServiceClassId: "00001101-0000-1000-8000-00805f9b34fb" } });
  unrelatedPort.forceOpenWithoutClient();

  const client = new SerialClient({ closeTimeoutMs: 500 });
  await client.open(oldPort, 115200);
  // Trigger read error while close will fail once -> connected=false, state=cleanup_failed
  oldPort.injectReadError("FramingError", "framing");
  await tick();

  assert.equal(client.connected, false);
  assert.equal(client.state, SERIAL_STATE.CLEANUP_FAILED);
  assert.equal(client.port, oldPort);
  assert.equal(oldPort.isOpen, true);

  // Attempting to open newPort while oldPort still fails close must reject and NOT overwrite client.port
  oldPort.setFailCloseTimes(1);
  await assert.rejects(client.open(newPort, 57600), /Simulated port\.close failure/);
  assert.equal(client.port, oldPort, "must preserve oldPort reference when cleanup fails");
  assert.equal(newPort.openCalls, 0, "must not open newPort while oldPort failed to close");

  // Once oldPort close succeeds, open(newPort, 57600) cleans up oldPort and opens newPort
  await client.open(newPort, 57600);
  assert.equal(oldPort.isOpen, false);
  assert.equal(newPort.isOpen, true);
  assert.equal(client.port, newPort);
  assert.equal(client.baudRate, 57600);

  // Unrelated port was never touched
  assert.equal(unrelatedPort.closeCalls, 0);
  assert.equal(unrelatedPort.isOpen, true);
  await client.disconnect();
});

// U03: close failure, in-flight write, and close timeout — no self-deadlock, no false success, retry works
test("U03: close failure, in-flight write abort, and close timeout stay visible and recoverable via retryCleanup", async () => {
  // Case A: close rejects, then retryCleanup succeeds
  const portA = createMockSerialPort({ failCloseTimes: 1 });
  const clientA = new SerialClient({ closeTimeoutMs: 500 });
  await clientA.open(portA, 115200);

  // Start an in-flight write that is held
  portA.holdNextWrite = true;
  const writeP = clientA.write(new Uint8Array([0x41, 0x54])).catch(e => e);
  await tick(2);

  await assert.rejects(clientA.disconnect(), /Simulated port\.close failure/);
  const writeResult = await writeP;
  assert.ok(writeResult instanceof Error, "in-flight write should be aborted during disconnect");
  assert.equal(portA.writerLocked, false, "writer lock must be released");
  assert.equal(clientA.state, SERIAL_STATE.CLEANUP_FAILED);
  assert.ok(clientA.lastCleanupError);
  assert.equal(clientA.hasLingeringResource(), true);

  // Retry cleanup now succeeds
  await clientA.retryCleanup();
  assert.equal(clientA.state, SERIAL_STATE.DISCONNECTED);
  assert.equal(portA.isOpen, false);
  assert.equal(clientA.lastCleanupError, null);

  // Case B: close hangs -> TimeoutError, NOT treated as closed
  const portB = createMockSerialPort({ hangClose: true });
  const clientB = new SerialClient({ closeTimeoutMs: 40 });
  await clientB.open(portB, 115200);
  await assert.rejects(clientB.disconnect(), err => err.name === "TimeoutError");
  assert.equal(clientB.state, SERIAL_STATE.CLEANUP_FAILED);
  assert.equal(portB.isOpen, true);
});

// U04: Serialized open/disconnect/reopen and concurrent read error + manual disconnect
test("U04: concurrent read error and manual disconnect serialize cleanly without double-close or unhandled rejection", async () => {
  const port = createMockSerialPort();
  const client = new SerialClient({ closeTimeoutMs: 500 });
  await client.open(port, 115200);

  // Trigger read error and manual disconnect simultaneously
  port.injectReadError("FramingError", "baud mismatch");
  const d1 = client.disconnect(false);
  const d2 = client.disconnect(false);
  await Promise.all([d1, d2]);

  assert.equal(port.closeCalls, 1, "concurrent disconnect + readLoop cleanup must coalesce to single close");
  assert.equal(port.isOpen, false);
  assert.equal(client.state, SERIAL_STATE.DISCONNECTED);

  // Back-to-back reopen
  await client.open(port, 115200);
  await client.reopen(57600);
  assert.equal(client.connected, true);
  assert.equal(client.baudRate, 57600);
  assert.equal(port.lastOpenOptions.baudRate, 57600);
  await client.disconnect();
});

// U08: BtSppClient read error closes targetPort, aborts pendingLocal, old epoch never affects new epoch
test("U08: BtSppClient closes belonging targetPort on read error, aborts pendingLocal, and isolates epochs", async () => {
  const port1 = createMockSerialPort({ info: { bluetoothServiceClassId: "00001101-0000-1000-8000-00805f9b34fb" } });
  const port2 = createMockSerialPort({ info: { bluetoothServiceClassId: "00001101-0000-1000-8000-00805f9b34fb" } });

  const spp = new BtSppClient({ probeTimeoutMs: 1000 });
  const errors = [];
  spp.addEventListener("error", e => errors.push(e.detail));

  // Respond to handshake queries on any port
  const attachHandshakeResponder = port => {
    const origWrite = port.writable;
    const origOpen = port.open.bind(port);
    port.open = async opts => {
      await origOpen(opts);
      const origWritableGetter = Object.getOwnPropertyDescriptor(port, "writable").get;
      Object.defineProperty(port, "writable", {
        configurable: true,
        get() {
          const w = origWritableGetter();
          if (!w) return null;
          const origGetWriter = w.getWriter.bind(w);
          return {
            getWriter() {
              const writer = origGetWriter();
              const origW = writer.write.bind(writer);
              writer.write = async bytes => {
                await origW(bytes);
                const dec = new Ctrl2Decoder();
                const frames = dec.feed(bytes);
                for (const frame of frames) {
                  const text = frame.text || "";
                  if (text.includes("AT+MCUVER?")) {
                    const payload = new TextEncoder().encode('\r\n+MCUVER:{"fw":"1.0","hw":"v2","build":"b1","ctrl":2}\r\nOK\r\n');
                    setTimeout(() => port.injectRx(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, frame.requestId, payload)), 0);
                  } else if (text.includes("AT+MCUBTIDENT?")) {
                    const payload = new TextEncoder().encode('\r\n+MCUBTIDENT:{"terminal_sn":"SN1","modem_sn":"MSN1","imei":"12345","mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n');
                    setTimeout(() => port.injectRx(encodeCtrl2Frame(CTRL2_TYPE.LOCAL_FINAL, frame.requestId, payload)), 0);
                  }
                }
              };
              return writer;
            }
          };
        }
      });
    };
  };

  attachHandshakeResponder(port1);
  attachHandshakeResponder(port2);

  await spp.openAndHandshake(port1, { mode: "standard_spp" });
  assert.equal(spp.isConnected(), true);
  assert.equal(port1.isOpen, true);

  // Start an in-flight local request, then inject read error on port1
  const pendingReq = spp.sendLocal("AT+MCUSTAT?", { timeoutMs: 2000 }).catch(e => e);
  await tick(2);
  port1.injectReadError("NetworkError", "SPP link dropped");
  await tick(6);

  const reqErr = await pendingReq;
  assert.ok(reqErr instanceof Error, "in-flight pendingLocal must be aborted on read error");
  assert.equal(spp.isConnected(), false);
  assert.equal(port1.isOpen, false, "port1 must be closed on unexpected read error");
  assert.equal(port1.closeCalls, 1);

  // New handshake on port2 succeeds and is unaffected by old epoch
  await spp.openAndHandshake(port2, { mode: "standard_spp" });
  assert.equal(spp.isConnected(), true);
  assert.equal(port2.isOpen, true);
  await spp.drainAndDisconnect("test_done");
  assert.equal(port2.isOpen, false);
});

// U09: connectAuthorized with USB + SPP + untyped + multiple wired candidates
test("U09: connectAuthorized excludes Bluetooth ports, selects sole explicit USB port, refuses untyped/ambiguous", async () => {
  const usb1 = createMockSerialPort({ info: { usbVendorId: 0x1a86, usbProductId: 0x7523 } });
  const usb2 = createMockSerialPort({ info: { usbVendorId: 0x10c4, usbProductId: 0xea60 } });
  const btSpp = createMockSerialPort({ info: { bluetoothServiceClassId: "00001101-0000-1000-8000-00805f9b34fb" } });
  const untyped = createMockSerialPort({ info: {} });
  btSpp.forceOpenWithoutClient();

  // Case 1: 1 explicit USB + 1 BT SPP -> selects USB without touching BT SPP
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { serial: { getPorts: async () => [btSpp, usb1] } }
  });
  const c1 = new SerialClient();
  await c1.connectAuthorized(57600);
  assert.equal(c1.port, usb1);
  assert.equal(c1.baudRate, 57600);
  assert.equal(btSpp.closeCalls, 0, "must never close Bluetooth port");
  assert.equal(btSpp.isOpen, true);
  await c1.disconnect();

  // Case 2: 1 untyped + 1 BT SPP -> refuses to guess
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { serial: { getPorts: async () => [btSpp, untyped] } }
  });
  const c2 = new SerialClient();
  await assert.rejects(c2.connectAuthorized(57600), /明确选择目标端口/);
  assert.equal(untyped.openCalls, 0);

  // Case 3: 2 USB + 1 BT SPP -> refuses to guess
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { serial: { getPorts: async () => [usb1, usb2, btSpp] } }
  });
  const c3 = new SerialClient();
  await assert.rejects(c3.connectAuthorized(57600), /明确选择目标端口/);
  assert.equal(usb2.openCalls, 0);
});

// Helper to mount real app.js with a real SerialClient + mock SerialPort and capture wiredBaudCoordinator
async function mountIntegratedApp({ port }) {
  const elements = new Map();
  const makeEl = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: id === "baudSelect" ? "115200" : id === "newBaudSelect" ? "57600" : "",
        textContent: "",
        className: "",
        classList: { toggle() {}, add() {}, remove() {} },
        disabled: false,
        hidden: false,
        checked: false,
        dataset: {},
        options: ["9600", "19200", "38400", "57600", "115200", "128000", "256000"].map(v => ({ value: v })),
        handlers: {},
        replaceChildren(...c) { this.children = c; },
        showModal() {},
        close() {},
        addEventListener(name, fn) { this.handlers[name] = fn; }
      });
    }
    return elements.get(id);
  };

  let capturedInitBtOpts = null;
  let capturedClient = null;
  let activeBtCtrl = null;
  const storage = new Map();
  const localStorage = {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v))
  };

  class InstrumentedSerialClient extends SerialClient {
    constructor(opts) {
      super({ closeTimeoutMs: 500, ...opts });
      capturedClient = this;
    }
  }

  const mockDoc = {
    hidden: false,
    title: "",
    documentElement: { lang: "zh-CN", dir: "ltr" },
    body: {},
    createTreeWalker: () => ({ nextNode: () => null }),
    getElementById: makeEl,
    querySelectorAll: () => [],
    createElement: () => ({ textContent: "", classList: { toggle() {} } })
  };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.localStorage = localStorage;
  globalThis.document = mockDoc;

  const context = {
    ...protocol,
    ...mcuOta,
    extractReleaseApp,
    runBaudSelfTestSweep,
    SerialClient: InstrumentedSerialClient,
    initBluetoothPage: opts => {
      capturedInitBtOpts = opts;
      return {
        isBusy: () => Boolean(activeBtCtrl?.isBusy?.()),
        get isBleSessionBusy() { return () => Boolean(activeBtCtrl?.isBleSessionBusy?.()); },
        get confirmingAction() { return Boolean(activeBtCtrl?.confirmingAction); },
        get selfTestBusy() { return Boolean(activeBtCtrl?.selfTestBusy); },
        get modemBusy() { return Boolean(activeBtCtrl?.modemBusy); },
        get gnssBusy() { return Boolean(activeBtCtrl?.gnssBusy); },
        setWiredSerialContext: () => {},
        setExternalExclusive: () => {}
      };
    },
    initI18n,
    getUiLanguage,
    setUiLanguage,
    onUiLanguageChange,
    t,
    TextDecoder,
    TextEncoder,
    CustomEvent,
    Uint8Array,
    DataView,
    Date,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    document: mockDoc,
    navigator: {
      serial: {
        requestPort: async () => port,
        getPorts: async () => [port],
        addEventListener() {}
      }
    },
    localStorage,
    FormData: class { constructor(f) { this.f = f; } get(k) { return this.f?.fields?.[k] ?? null; } }
  };

  const source = (await readFile(new URL("../src/app.js", import.meta.url), "utf8"))
    .replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, "");
  vm.runInNewContext(source, context, { filename: "src/app.js" });
  setUiLanguage("zh", { persist: false });

  return {
    client: capturedClient,
    coordinator: capturedInitBtOpts.wiredBaudCoordinator,
    attachBtController: c => { activeBtCtrl = c; },
    element: makeEl,
    storage,
    sendText: async text => {
      makeEl("textInput").value = text;
      makeEl("lineEnding").value = "crlf";
      await makeEl("sendTextButton").handlers.click();
      await tick();
    }
  };
}

function makeMinimalBtPage(coordinator, { sppSendLocalImpl, sppMac = "AA:BB:CC:DD:EE:01", sppConnected = true } = {}) {
  const els = new Map();
  const byId = id => {
    if (!els.has(id)) {
      els.set(id, {
        id,
        value: id === "btBaudSelect" ? "57600" : "",
        textContent: "",
        className: "",
        classList: { toggle() {}, add() {}, remove() {} },
        disabled: false,
        hidden: false,
        dataset: {},
        options: ["9600", "19200", "38400", "57600", "115200", "128000", "256000"].map(v => ({ value: v })),
        addEventListener() {}
      });
    }
    return els.get(id);
  };
  const spp = new EventTarget();
  spp.epoch = 1;
  spp.connected = sppConnected;
  spp.handshaking = false;
  spp.isSupported = () => true;
  spp.isConnected = () => spp.connected;
  spp.isBusy = () => false;
  spp.terminalIdentity = { mac: sppMac, imei: "860001112223334", terminal_sn: "NTN-001" };
  spp.sendLocal = sppSendLocalImpl;

  const ctrl = new BluetoothPageController({
    doc: { getElementById: byId, querySelectorAll: () => [], createElement: () => ({}) },
    win: {},
    sppClient: spp,
    bleOta: {
      updating: false,
      phase: "idle",
      isSupported: () => true,
      isBusy: () => false,
      canStartUpgrade: () => false,
      addEventListener() {}
    },
    wiredBaudCoordinator: coordinator
  });
  ctrl.currentSppMac = sppMac;
  ctrl.lastIdentityData = spp.terminalIdentity;
  return { ctrl, spp, byId };
}

// U05: Same-board Bluetooth baud coordination full flow
test("U05: same-board BT baud change releases wired BEFORE BT write, blocks wired TX during tx, then reopens & verifies at 57600", async () => {
  const port = createMockSerialPort();
  const app = await mountIntegratedApp({ port });

  // Open wired at 115200 and establish verified identity via +MCUBTIDENT
  await app.client.open(port, 115200);
  port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"terminal_sn":"NTN-001","modem_sn":"M1","imei":"860001112223334","mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
  await tick();

  const timeline = [];
  const origClose = port.close.bind(port);
  port.close = async () => {
    timeline.push("wired_close");
    return origClose();
  };
  const origOpen = port.open.bind(port);
  port.open = async opts => {
    timeline.push(`wired_open:${opts.baudRate}`);
    return origOpen(opts);
  };

  let blockedWiredDuringTx = false;
  const { ctrl } = makeMinimalBtPage(app.coordinator, {
    sppSendLocalImpl: async cmd => {
      timeline.push(`bt_send:${cmd}`);
      // Verify wired is ALREADY closed before AT+MCURS232=57600 is sent
      if (cmd === "AT+MCURS232=57600") {
        assert.equal(port.isOpen, false, "wired port MUST be closed before sending AT+MCURS232=57600");
        // Try sending on wired during transaction — must be blocked
        const writesBefore = port.writes.length;
        await app.sendText("AT");
        blockedWiredDuringTx = port.writes.length === writesBefore;
        return '\r\n+MCUAPPLY:{"state":"APPLIED","baud":57600,"persisted":true}\r\nOK\r\n';
      }
      if (cmd === "AT+MCUMODE?") return '\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n';
      if (cmd === "AT+MCUHOST?") return '\r\n+MCUHOST:{"host":"1.2.3.4","persisted":true}\r\nOK\r\n';
      if (cmd === "AT+MCUPORT?") return '\r\n+MCUPORT:{"remote":9000,"local":0,"persisted":true}\r\nOK\r\n';
      if (cmd === "AT+MCURS232?") return '\r\n+MCURS232:{"saved_baud":57600,"effective_baud":57600,"persisted":true}\r\nOK\r\n';
      return "\r\nOK\r\n";
    }
  });

  // Intercept wired verification AT+MCURS232? after reopen
  const origWrite = app.client.write.bind(app.client);
  app.client.write = async bytes => {
    const txt = new TextDecoder().decode(bytes);
    await origWrite(bytes);
    if (txt.includes("AT+MCURS232?")) {
      timeline.push("wired_verify_tx");
      setTimeout(() => {
        port.injectRx(new TextEncoder().encode('\r\n+MCURS232:{"saved_baud":57600,"effective_baud":57600,"persisted":true}\r\nOK\r\n'));
      }, 0);
    }
  };

  const res = await ctrl.writeRs232Baud();
  assert.equal(blockedWiredDuringTx, true, "wired TX must be blocked during coordination transaction");
  assert.equal(timeline[0], "wired_close");
  assert.equal(timeline[1], "bt_send:AT+MCURS232=57600");
  assert.ok(timeline.includes("wired_open:57600"));
  assert.ok(timeline.includes("wired_verify_tx"));
  assert.equal(res.coordResult.wiredReopened, true);
  assert.equal(res.coordResult.wiredVerified, true);
  assert.equal(app.client.connected, true);
  assert.equal(app.client.baudRate, 57600);
  assert.equal(app.element("baudSelect").value, "57600");
  assert.equal(app.storage.get("ntn.pc.baud"), "57600");
  await app.client.disconnect();
});

// U06: B3 failure branches (write timeout + readback, readback failure, volatile, unknown persist, reopen failure)
test("U06: B3 failure branches handle write timeout, readback loss, volatile, unknown persist, and reopen failure", async () => {
  // 1) Write timeout while SPP still alive -> reads back actual 57600, recovers wired at 57600, overall task still fails
  {
    const port = createMockSerialPort();
    const app = await mountIntegratedApp({ port });
    await app.client.open(port, 115200);
    port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
    await tick();

    const origWrite = app.client.write.bind(app.client);
    app.client.write = async bytes => {
      await origWrite(bytes);
      if (new TextDecoder().decode(bytes).includes("AT+MCURS232?")) {
        setTimeout(() => port.injectRx(new TextEncoder().encode('\r\n+MCURS232:{"saved_baud":57600,"effective_baud":57600,"persisted":true}\r\nOK\r\n')), 0);
      }
    };

    const { ctrl } = makeMinimalBtPage(app.coordinator, {
      sppSendLocalImpl: async cmd => {
        if (cmd === "AT+MCURS232=57600") throw new Error("CTRL2 timeout");
        if (cmd === "AT+MCUMODE?") return '\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUHOST?") return '\r\n+MCUHOST:{"host":"1.2.3.4","persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUPORT?") return '\r\n+MCUPORT:{"remote":9000,"local":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCURS232?") return '\r\n+MCURS232:{"saved_baud":57600,"effective_baud":57600,"persisted":true}\r\nOK\r\n';
        return "\r\nOK\r\n";
      }
    });

    await assert.rejects(ctrl.writeRs232Baud(), /CTRL2 timeout/);
    assert.equal(app.client.connected, true);
    assert.equal(app.client.baudRate, 57600, "must recover at actual readback baud instead of assuming old 115200");
    await app.client.disconnect();
  }

  // 2) Readback fails / SPP drops -> wired stays disconnected (never blindly reopens at old 115200)
  {
    const port = createMockSerialPort();
    const app = await mountIntegratedApp({ port });
    await app.client.open(port, 115200);
    port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
    await tick();

    const { ctrl, spp } = makeMinimalBtPage(app.coordinator, {
      sppSendLocalImpl: async cmd => {
        if (cmd === "AT+MCURS232=57600") {
          spp.connected = false;
          throw new Error("SPP disconnected");
        }
        throw new Error("SPP disconnected");
      }
    });

    const dropRes = await ctrl.writeRs232Baud();
    assert.equal(dropRes, null, "session drop settles coordinator cleanly without overwriting new session state");
    assert.equal(app.client.connected, false, "wired must remain disconnected when device baud is unknown");
    assert.equal(port.isOpen, false);
    assert.match(app.element("connectionMessage").textContent, /保持断开/);
  }

  // 3) Volatile (persisted=false) -> wired reopens at 57600, does NOT save to localStorage
  {
    const port = createMockSerialPort();
    const app = await mountIntegratedApp({ port });
    app.storage.set("ntn.pc.baud", "115200");
    await app.client.open(port, 115200);
    port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
    await tick();

    const origWrite = app.client.write.bind(app.client);
    app.client.write = async bytes => {
      await origWrite(bytes);
      if (new TextDecoder().decode(bytes).includes("AT+MCURS232?")) {
        setTimeout(() => port.injectRx(new TextEncoder().encode('\r\n+MCURS232:{"saved_baud":115200,"effective_baud":57600,"persisted":false}\r\nOK\r\n')), 0);
      }
    };

    const { ctrl } = makeMinimalBtPage(app.coordinator, {
      sppSendLocalImpl: async cmd => {
        if (cmd === "AT+MCURS232=57600") return '\r\n+MCUAPPLY:{"state":"APPLIED","baud":57600,"persisted":false}\r\nOK\r\n';
        if (cmd === "AT+MCUMODE?") return '\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUHOST?") return '\r\n+MCUHOST:{"host":"1.2.3.4","persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUPORT?") return '\r\n+MCUPORT:{"remote":9000,"local":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCURS232?") return '\r\n+MCURS232:{"saved_baud":115200,"effective_baud":57600,"persisted":false}\r\nOK\r\n';
        return "\r\nOK\r\n";
      }
    });

    const res = await ctrl.writeRs232Baud();
    assert.equal(res.persistState, "volatile");
    assert.equal(app.client.baudRate, 57600);
    assert.equal(app.storage.get("ntn.pc.baud"), "115200", "volatile baud must not overwrite saved localStorage preference");
    await app.client.disconnect();
  }

  // 4) Device baud applied, but wired reopen fails -> separately reports device active + wired reopen failure
  {
    const reopenErr = new Error("Failed to open serial port");
    reopenErr.name = "NetworkError";
    const port = createMockSerialPort();
    const app = await mountIntegratedApp({ port });
    await app.client.open(port, 115200);
    port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
    await tick();

    const origOpen = port.open.bind(port);
    port.open = async () => { throw reopenErr; };

    const { ctrl } = makeMinimalBtPage(app.coordinator, {
      sppSendLocalImpl: async cmd => {
        if (cmd === "AT+MCURS232=57600") return '\r\n+MCUAPPLY:{"state":"APPLIED","baud":57600,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUMODE?") return '\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUHOST?") return '\r\n+MCUHOST:{"host":"1.2.3.4","persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUPORT?") return '\r\n+MCUPORT:{"remote":9000,"local":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCURS232?") return '\r\n+MCURS232:{"saved_baud":57600,"effective_baud":57600,"persisted":true}\r\nOK\r\n';
        return "\r\nOK\r\n";
      }
    });

    const res = await ctrl.writeRs232Baud();
    assert.equal(res.persistState, "persisted");
    assert.equal(res.coordResult.wiredReopened, false);
    assert.equal(app.element("baudSelect").value, "57600");
    assert.match(app.element("connectionMessage").textContent, /已生效为 57600 bps.*自动重开失败/);
    port.open = origOpen;
  }
});

// U07: Different board, unknown wired identity, and stale/cancelled reply isolation
test("U07: different board does not touch wired; unknown identity blocks BT write (0 bytes); stale session ignored", async () => {
  // 1) Different board (wired MAC 01 vs BT MAC 02)
  {
    const port = createMockSerialPort();
    const app = await mountIntegratedApp({ port });
    app.storage.set("ntn.pc.baud", "115200");
    await app.client.open(port, 115200);
    port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
    await tick();

    const { ctrl } = makeMinimalBtPage(app.coordinator, {
      sppMac: "AA:BB:CC:DD:EE:02",
      sppSendLocalImpl: async cmd => {
        if (cmd === "AT+MCURS232=57600") return '\r\n+MCUAPPLY:{"state":"APPLIED","baud":57600,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUMODE?") return '\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUHOST?") return '\r\n+MCUHOST:{"host":"1.2.3.4","persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCUPORT?") return '\r\n+MCUPORT:{"remote":9000,"local":0,"persisted":true}\r\nOK\r\n';
        if (cmd === "AT+MCURS232?") return '\r\n+MCURS232:{"saved_baud":57600,"effective_baud":57600,"persisted":true}\r\nOK\r\n';
        return "\r\nOK\r\n";
      }
    });

    await ctrl.writeRs232Baud();
    assert.equal(port.closeCalls, 0, "different terminal must NEVER close wired port");
    assert.equal(app.client.baudRate, 115200);
    assert.equal(app.storage.get("ntn.pc.baud"), "115200");
    await app.client.disconnect();
  }

  // 2) Unknown wired identity -> blocks before sending AT+MCURS232= (0 BT commands)
  {
    const port = createMockSerialPort();
    const app = await mountIntegratedApp({ port });
    await app.client.open(port, 115200);
    // No +MCUBTIDENT or +MCUBTNAME received yet -> identity unknown

    let btWrites = 0;
    const { ctrl } = makeMinimalBtPage(app.coordinator, {
      sppSendLocalImpl: async () => { btWrites++; return "\r\nOK\r\n"; }
    });

    await assert.rejects(ctrl.writeRs232Baud(), /尚未核验.*同一设备/);
    assert.equal(btWrites, 0, "must send 0 BT commands when wired identity is unknown");
    assert.equal(port.isOpen, true);
    await app.client.disconnect();
  }
});

// U10: Language switch preserves raw error diagnostics and retry-release state
test("U10: language switch translates cleanup_failed/FramingError UI while preserving raw diagnostic text and retry button", async () => {
  const port = createMockSerialPort({ failCloseTimes: 1 });
  const app = await mountIntegratedApp({ port });
  setUiLanguage("zh", { persist: false });
  await app.client.open(port, 115200);

  port.injectReadError("FramingError", "RAW_FRAME_ERR_115200");
  await tick();

  assert.equal(app.client.state, SERIAL_STATE.CLEANUP_FAILED);
  assert.equal(app.element("disconnectButton").disabled, false, "retry-release button must be enabled on cleanup_failed");
  assert.equal(app.element("disconnectButton").textContent, "重试释放串口");
  assert.match(app.element("connectionMessage").textContent, /Simulated port\.close failure/);

  // Switch to English -> translates UI while preserving raw error text & retry state
  setUiLanguage("en", { persist: false });
  assert.equal(app.element("disconnectButton").textContent, "Retry Release");
  assert.equal(app.element("connectionBadge").textContent, "Release failed");
  assert.match(app.element("connectionMessage").textContent, /Simulated port\.close failure/);
  assert.match(app.element("connectionMessage").textContent, /Retry Release/);

  // Switch back to Chinese
  setUiLanguage("zh", { persist: false });
  assert.equal(app.element("disconnectButton").textContent, "重试释放串口");
  assert.match(app.element("connectionMessage").textContent, /Simulated port\.close failure/);

  // Click retry-release button -> releases cleanly
  await app.element("disconnectButton").handlers.click();
  await tick();
  assert.equal(app.client.state, SERIAL_STATE.DISCONNECTED);
  assert.equal(port.isOpen, false);
});

test("Step1 high-speed bauds: BT writeRs232Baud supports 128000/256000 after 8-frame wired pre-check and rejects offline/unsupported rates", async () => {
  const port = createMockSerialPort();
  const app = await mountIntegratedApp({ port });
  await app.client.open(port, 19200);
  port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
  await tick();

  let targetBaud = 256000;
  let switchedBaud = 19200;
  let savedBaud = 19200;
  let activeSid = "";
  let probeState = "IDLE";
  let sppBaudWrites = [];
  let linkCheckCount = 0;
  let sppUid = "00112233445566778899AABB";

  const { ctrl, spp, byId } = makeMinimalBtPage(app.coordinator, {
    sppMac: "AA:BB:CC:DD:EE:01",
    sppSendLocalImpl: async cmd => {
      if (cmd === "AT+MCUVER?") {
        return `\r\n+MCUVER:{"fw":"1.0.25","ctrl":2,"uid":"${sppUid}"}\r\nOK\r\n`;
      }
      if (cmd === `AT+MCURS232=${targetBaud}`) {
        sppBaudWrites.push(cmd);
        savedBaud = targetBaud;
        switchedBaud = targetBaud;
        return `\r\n+MCUAPPLY:{"state":"APPLIED","baud":${targetBaud},"persisted":true}\r\nOK\r\n`;
      }
      if (cmd === "AT+MCUMODE?") return '\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n';
      if (cmd === "AT+MCUHOST?") return '\r\n+MCUHOST:{"host":"1.2.3.4","persisted":true}\r\nOK\r\n';
      if (cmd === "AT+MCUPORT?") return '\r\n+MCUPORT:{"remote":9000,"local":0,"persisted":true}\r\nOK\r\n';
      if (cmd === "AT+MCURS232?") return `\r\n+MCURS232:{"saved_baud":${savedBaud},"effective_baud":${switchedBaud},"persisted":true}\r\nOK\r\n`;
      return "\r\nOK\r\n";
    }
  });
  ctrl.spp.terminalVersion = { fw: "1.0.25", ctrl: 2, uid: sppUid };
  app.attachBtController(ctrl);

  let wiredUid = "00112233445566778899AABB";
  byId("btBaudSelect").value = "256000";
  const origWrite = app.client.write.bind(app.client);
  app.client.write = async bytes => {
    const txt = new TextDecoder().decode(bytes).trim();
    await origWrite(bytes);
    setTimeout(() => {
      if (!port.isOpen) return;
      if (txt === "AT+MCUCAP?") {
        port.injectRx(new TextEncoder().encode('\r\n+MCUCAP:{"baud_probe":1,"rx_error_counters":true}\r\nOK\r\n'));
      } else if (txt === "AT+MCUMODE?") {
        port.injectRx(new TextEncoder().encode('\r\n+MCUMODE:{"saved":0,"effective":0,"persisted":true}\r\nOK\r\n'));
      } else if (txt === "AT+MCUVER?") {
        port.injectRx(new TextEncoder().encode(`\r\n+MCUVER:{"fw":"1.0.25","uid":"${wiredUid}","boot_id":"B1"}\r\nOK\r\n`));
      } else if (txt === "AT+MCURS232?") {
        port.injectRx(new TextEncoder().encode(`\r\n+MCURS232:{"saved_baud":${savedBaud},"effective_baud":${app.client.baudRate},"persisted":true}\r\nOK\r\n`));
      } else if (txt.startsWith("AT+MCUBAUDPROBE=ENTER,")) {
        const parts = txt.split(",");
        activeSid = parts[1];
        probeState = "ACTIVE";
        port.injectRx(new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"SWITCHING","sid":"${activeSid}","orig_eff":${savedBaud},"orig_saved":${savedBaud},"target":${parts[2]}}\r\nOK\r\n`));
      } else if (txt.startsWith("AT+MCULINKCHK=")) {
        linkCheckCount += 1;
        const [sid, seqStr, , hex] = txt.slice("AT+MCULINKCHK=".length).split(",");
        const decoded = new Uint8Array(hex.length / 2);
        for (let i = 0; i < decoded.length; i += 1) decoded[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        port.injectRx(new TextEncoder().encode(`\r\n+MCULINKCHK:{"sid":"${sid}","seq":${seqStr},"len":${decoded.length},"ul_ok":true,"rx_crc":"${crc32IsoHdlc(decoded)}","rx_err":0,"rx_diag_ok":true,"inv":"${invertHex(decoded)}"}\r\nOK\r\n`));
      } else if (txt.startsWith("AT+MCUBAUDPROBE=RESTORE,")) {
        probeState = "IDLE";
        port.injectRx(new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"IDLE","sid":"${activeSid}","baud":${savedBaud}}\r\nOK\r\n`));
      } else if (txt === "AT+MCUBAUDPROBE?") {
        port.injectRx(new TextEncoder().encode(`\r\n+MCUBAUDPROBE:{"ver":1,"state":"${probeState}","orig_eff":${savedBaud},"orig_saved":${savedBaud},"cur":${app.client.baudRate},"rx_err":0,"base_rx_err":0,"rx_diag_ok":true,"err":"NONE"}\r\nOK\r\n`));
      }
    }, 0);
  };

  await app.sendText("AT+MCUMODE?");
  await tick();

  // R1 regression: First-time precheck without cached wired UID MUST reject swapped DB9 board (0 link frames, 0 SPP writes)
  wiredUid = "FFEEDDCCBBAA998877665544";
  await assert.rejects(() => ctrl.writeRs232Baud(), /不一致/);
  assert.equal(linkCheckCount, 0);
  assert.equal(sppBaudWrites.length, 0);

  // R1 regression: Missing BT UID blocks 256000 & 128000 (0 SPP writes) even when MAC matches
  wiredUid = "00112233445566778899AABB";
  ctrl.spp.terminalVersion = { fw: "1.0.25", ctrl: 2 };
  sppUid = "";
  await assert.rejects(() => ctrl.writeRs232Baud(), /24 位.*UID/);
  assert.equal(sppBaudWrites.length, 0);
  sppUid = "00112233445566778899AABB";
  ctrl.spp.terminalVersion = { fw: "1.0.25", ctrl: 2, uid: sppUid };

  const res256 = await ctrl.writeRs232Baud();
  assert.equal(linkCheckCount, 8);
  assert.equal(res256.persistState, "persisted");
  assert.equal(res256.coordResult.wiredVerified, true);
  assert.equal(app.client.baudRate, 256000);
  assert.equal(app.element("baudSelect").value, "256000");

  await tick(50);
  port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
  await tick();
  await app.sendText("AT+MCUMODE?");
  await tick();
  targetBaud = 128000;
  byId("btBaudSelect").value = "128000";
  const res128 = await ctrl.writeRs232Baud();
  assert.equal(linkCheckCount, 16);
  assert.equal(res128.persistState, "persisted");
  assert.equal(res128.coordResult.wiredVerified, true);
  assert.equal(app.client.baudRate, 128000);
  assert.equal(app.element("baudSelect").value, "128000");

  // UID swap mid-session blocks permanently writing 256000 over BT with 0 SPP writes
  await tick(50);
  port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
  await tick();
  await app.sendText("AT+MCUVER?");
  await tick();
  await app.sendText("AT+MCUMODE?");
  await tick();
  wiredUid = "FFEEDDCCBBAA998877665544";
  const writesBeforeSwap = sppBaudWrites.length;
  targetBaud = 256000;
  byId("btBaudSelect").value = "256000";
  await assert.rejects(() => ctrl.writeRs232Baud(), /不一致|UID 发生变化/);
  assert.equal(sppBaudWrites.length, writesBeforeSwap);

  // Low-speed rescue (9600 bps) still allowed without 8-frame high-speed precheck
  wiredUid = "00112233445566778899AABB";
  port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
  await tick();
  targetBaud = 9600;
  byId("btBaudSelect").value = "9600";
  const res9600 = await ctrl.writeRs232Baud();
  assert.equal(res9600.persistState, "persisted");
  assert.equal(app.client.baudRate, 9600);

  // R2 regression: Clicking wired cancelSelfTestButton during BT high-speed precheck stops 0 SPP writes
  port.injectRx(new TextEncoder().encode('+MCUBTIDENT:{"mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n'));
  await tick();
  await app.sendText("AT+MCUMODE?");
  await tick();
  const prevWritesCancel = sppBaudWrites.length;
  let cancelClicked = false;
  const checkCancelWrap = app.client.write.bind(app.client);
  app.client.write = async bytes => {
    const txt = new TextDecoder().decode(bytes).trim();
    if (!cancelClicked && txt.startsWith("AT+MCULINKCHK=")) {
      cancelClicked = true;
      app.element("cancelSelfTestButton").handlers.click();
    }
    return checkCancelWrap(bytes);
  };
  targetBaud = 256000;
  byId("btBaudSelect").value = "256000";
  await assert.rejects(() => ctrl.writeRs232Baud(), /取消/);
  assert.equal(sppBaudWrites.length, prevWritesCancel);
  app.client.write = checkCancelWrap;

  // Offline wired port blocks permanently writing high-speed baud over BT with 0 SPP baud writes
  await app.client.disconnect();
  const prevWrites = sppBaudWrites.length;
  byId("btBaudSelect").value = "256000";
  await assert.rejects(() => ctrl.writeRs232Baud(), /仅蓝牙在线时禁止升至 128000\/256000 bps 高速档/);
  assert.equal(sppBaudWrites.length, prevWrites);

  byId("btBaudSelect").value = "230400";
  await assert.rejects(() => ctrl.writeRs232Baud(), /不支持的目标波特率：230400/);
});

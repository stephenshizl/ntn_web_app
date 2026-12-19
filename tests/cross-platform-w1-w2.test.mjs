// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as protocol from "../src/protocol.js";
import * as mcuOta from "../src/mcu-ota.js";
import { extractReleaseApp } from "../src/release-hex.js";
import { runBaudSelfTestSweep } from "../src/baud-probe.js";
import { SerialClient, detectBrowserPlatform, detectRuntimeCapabilities } from "../src/serial-client.js";
import { BtSppClient, STANDARD_SPP_UUID } from "../src/bt-spp-client.js";
import { BtBleOtaController } from "../src/bt-ble-ota.js";
import { BluetoothPageController } from "../src/bt-page.js";
import { t, setUiLanguage } from "../src/i18n.js";
import { USER_GUIDE_CONTENT } from "../src/user-guide.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function makeSpyPort(info = {}) {
  const state = {
    openCalls: 0,
    closeCalls: 0,
    writtenBytes: 0,
    isOpen: false
  };
  let cancelRead = null;
  const port = {
    getInfo: () => ({ ...info }),
    open: async () => {
      state.openCalls += 1;
      state.isOpen = true;
    },
    close: async () => {
      state.closeCalls += 1;
      state.isOpen = false;
      cancelRead?.();
    },
    get readable() {
      return state.isOpen
        ? {
            getReader: () => ({
              read: () => new Promise(resolve => {
                cancelRead = () => resolve({ value: undefined, done: true });
              }),
              cancel: async () => {
                cancelRead?.();
              },
              releaseLock() {}
            })
          }
        : null;
    },
    get writable() {
      return state.isOpen
        ? {
            getWriter: () => ({
              write: async chunk => {
                state.writtenBytes += chunk?.byteLength ?? chunk?.length ?? 0;
              },
              abort: async () => {},
              releaseLock() {}
            })
          }
        : null;
    }
  };
  return { port, state };
}

function makeMockDom() {
  const els = new Map();
  const listeners = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        className: "",
        hidden: false,
        disabled: false,
        checked: false,
        dataset: {},
        handlers: {},
        classList: {
          toggle() {},
          add() {},
          remove() {},
          contains() { return false; }
        },
        setAttribute() {},
        addEventListener(type, fn) {
          this.handlers[type] = fn;
        },
        replaceChildren(...children) {
          this.children = children;
        }
      });
    }
    return els.get(id);
  };
  const doc = {
    hidden: false,
    head: { appendChild() {} },
    getElementById: id => makeEl(id),
    createElement: () => ({ id: "", rel: "", href: "" }),
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    emit(type) {
      listeners.get(type)?.();
    }
  };
  return { doc, makeEl };
}

test("W1: start.sh 与 diag-unix-serial.sh 使用 LF、严格只读且不含实验开关或禁用提权命令", async () => {
  const startSh = await readFile(join(REPO_ROOT, "start.sh"), "utf8");
  const diagSh = await readFile(join(REPO_ROOT, "diag-unix-serial.sh"), "utf8");
  const gitattrs = await readFile(join(REPO_ROOT, ".gitattributes"), "utf8");

  assert.match(gitattrs, /\*\.sh\s+text\s+eol=lf/);
  assert.equal(startSh.includes("\r"), false, "start.sh 必须使用 LF 换行");
  assert.equal(diagSh.includes("\r"), false, "diag-unix-serial.sh 必须使用 LF 换行");

  // start.sh binds 18787 by default, passes --port cleanly, no experimental browser flags
  assert.match(startSh, /TARGET_PORT="\$\{PORT:-18787\}"/);
  assert.match(startSh, /--port "\$TARGET_PORT"/);
  assert.equal(/enable-experimental|enable-web-bluetooth|enable-unsafe/i.test(startSh), false);

  // diag-unix-serial.sh must remain 100% read-only (no mutating commands)
  for (const forbidden of [
    /\bsudo\b/,
    /\bchmod\b/,
    /\bchown\b/,
    /\busermod\b/,
    /\bapt(?:-get)?\b/,
    /\bsystemctl\s+(?:stop|disable|mask|restart|start)\b/,
    /\bsnap\s+connect\b/,
    /\brm\s+-/
  ]) {
    assert.equal(forbidden.test(diagSh), false, `diag-unix-serial.sh 禁止包含变更命令: ${forbidden}`);
  }
  assert.match(diagSh, /\/dev\/cu\.\*/);
  assert.match(diagSh, /\/dev\/ttyUSB\*/);
  assert.match(diagSh, /ModemManager/);
  assert.match(diagSh, /brltty/);
  assert.match(diagSh, /snap/i);
});

test("W1: serve.mjs 端口冲突时以非零退出码终止且明确报出端口占用", async () => {
  const blocker = createServer();
  await new Promise(resolve => blocker.listen(0, "127.0.0.1", resolve));
  const busyPort = blocker.address().port;
  try {
    const child = spawn(process.execPath, ["serve.mjs", "--port", String(busyPort)], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    let stdout = "";
    child.stdout.on("data", c => { stdout += c.toString("utf8"); });
    child.stderr.on("data", c => { stderr += c.toString("utf8"); });
    const exitCode = await new Promise(resolve => child.once("exit", resolve));
    assert.equal(exitCode, 1);
    assert.equal(stdout.trim(), "", "端口冲突时不得打印服务启动成功 URL");
    assert.match(stderr, /端口.*已被占用/);
  } finally {
    await new Promise(resolve => blocker.close(resolve));
  }
});

test("W2: 有线双入口 (chooseAndConnect / connectAuthorized) 对蓝牙口、未知口均保持 open=0 与 tx=0", async () => {
  const prevNav = globalThis.navigator;
  const prevWin = globalThis.window;
  try {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { isSecureContext: true, location: { origin: "http://127.0.0.1:18787", protocol: "http:", hostname: "127.0.0.1" } }
    });

    const cases = [
      {
        label: "bluetooth_spp",
        info: { bluetoothServiceClassId: STANDARD_SPP_UUID },
        confirm: async () => true,
        errRe: /经典蓝牙虚拟串口/
      },
      {
        label: "bluetooth_non_spp",
        info: { bluetoothServiceClassId: "0000111e-0000-1000-8000-00805f9b34fb" },
        confirm: async () => true,
        errRe: /经典蓝牙虚拟串口/
      },
      {
        label: "untyped_missing_callback",
        info: {},
        confirm: undefined,
        errRe: /USB VID\/PID/
      },
      {
        label: "untyped_declined",
        info: {},
        confirm: async () => false,
        errRe: /已取消打开/
      }
    ];

    for (const c of cases) {
      // Entry 1: chooseAndConnect
      const spyChoose = makeSpyPort(c.info);
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          serial: {
            requestPort: async () => spyChoose.port,
            getPorts: async () => [spyChoose.port]
          }
        }
      });
      const cli1 = new SerialClient();
      await assert.rejects(
        cli1.chooseAndConnect(115200, c.confirm ? { confirmUntypedPort: c.confirm } : {}),
        c.errRe,
        `chooseAndConnect/${c.label}`
      );
      assert.equal(spyChoose.state.openCalls, 0, `chooseAndConnect/${c.label} port.open 必须为 0`);
      assert.equal(spyChoose.state.writtenBytes, 0, `chooseAndConnect/${c.label} 写入字节必须为 0`);
      assert.equal(cli1.getGuardCounters().openAttempts, 0);
      assert.equal(cli1.getGuardCounters().txBytes, 0);

      // Entry 2: connectAuthorized
      const spyAuth = makeSpyPort(c.info);
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          serial: {
            requestPort: async () => spyAuth.port,
            getPorts: async () => [spyAuth.port]
          }
        }
      });
      const cli2 = new SerialClient();
      await assert.rejects(
        cli2.connectAuthorized(115200, c.confirm ? { confirmUntypedPort: c.confirm } : {}),
        c.errRe,
        `connectAuthorized/${c.label}`
      );
      assert.equal(spyAuth.state.openCalls, 0, `connectAuthorized/${c.label} port.open 必须为 0`);
      assert.equal(spyAuth.state.writtenBytes, 0, `connectAuthorized/${c.label} 写入字节必须为 0`);
      assert.equal(cli2.getGuardCounters().openAttempts, 0);
      assert.equal(cli2.getGuardCounters().txBytes, 0);
    }

    // Positive: untyped confirmed opens with 0 auto-AT bytes sent
    const spyUntypedOk = makeSpyPort({});
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        serial: {
          requestPort: async () => spyUntypedOk.port,
          getPorts: async () => [spyUntypedOk.port]
        }
      }
    });
    const cliOk = new SerialClient();
    await cliOk.chooseAndConnect(115200, { confirmUntypedPort: async () => true });
    assert.equal(spyUntypedOk.state.openCalls, 1);
    assert.equal(spyUntypedOk.state.writtenBytes, 0, "打开未知模式有线口后必须保持 0 自动 AT 字节");
    await cliOk.disconnect();
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin });
  }
});

test("W2: 平台识别、非安全上下文拦截、独立 API 能力探测", async () => {
  assert.equal(detectBrowserPlatform({ userAgentData: { platform: "Android" } }), "android");
  assert.equal(detectBrowserPlatform({ platform: "MacIntel" }), "macos");
  assert.equal(detectBrowserPlatform({ platform: "Linux x86_64" }), "linux");
  assert.equal(detectBrowserPlatform({ platform: "Win32" }), "windows");

  const insecureEnv = detectRuntimeCapabilities({
    win: { isSecureContext: false, location: { origin: "http://192.168.1.20:8080", protocol: "http:", hostname: "192.168.1.20" } },
    nav: {
      platform: "Linux x86_64",
      serial: { requestPort: async () => {}, getPorts: async () => [] },
      bluetooth: { requestDevice: async () => {} }
    }
  });
  assert.equal(insecureEnv.secureContext, false);
  assert.equal(insecureEnv.apis.wiredSerial, false);
  assert.equal(insecureEnv.apis.btSpp, false);
  assert.equal(insecureEnv.apis.webBluetooth, false);
  assert.equal(insecureEnv.showWindowsCompatCom, false);

  const androidEnv = detectRuntimeCapabilities({
    win: { isSecureContext: true, location: { origin: "https://ntn.example.com", protocol: "https:", hostname: "ntn.example.com" } },
    nav: {
      userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/138.0.0.0 Mobile Safari/537.36",
      serial: { requestPort: async () => {}, getPorts: async () => [] }
    }
  });
  assert.equal(androidEnv.platform, "android");
  assert.equal(androidEnv.isStaticRemoteHttps, true);
  assert.equal(androidEnv.apis.btSpp, true);
  assert.equal(androidEnv.apis.webBluetooth, false);
  assert.equal(androidEnv.showWindowsCompatCom, false);

  // BtSppClient blocks insecure context and reports platform-specific NotFoundError / SecurityError
  const sppInsecure = new BtSppClient({
    win: { isSecureContext: false },
    nav: { userAgent: "Android Chrome/138" },
    serialApi: { requestPort: async () => { throw new Error("must not call"); } }
  });
  await assert.rejects(sppInsecure.connectStandardSpp(), /非安全上下文/);

  const sppAndroidNotFound = new BtSppClient({
    win: { isSecureContext: true },
    nav: { userAgent: "Android Chrome/138" },
    serialApi: {
      requestPort: async () => {
        const err = new Error("No port selected");
        err.name = "NotFoundError";
        throw err;
      }
    }
  });
  await assert.rejects(sppAndroidNotFound.connectStandardSpp(), /未选择蓝牙端口.*Android.*附近的设备/);

  const sppLinuxSec = new BtSppClient({
    win: { isSecureContext: true },
    nav: { platform: "Linux x86_64" },
    serialApi: {
      requestPort: async () => {
        const err = new Error("blocked");
        err.name = "SecurityError";
        throw err;
      }
    }
  });
  await assert.rejects(sppLinuxSec.connectStandardSpp(), /阻止了经典蓝牙串口访问权限/);
});

test("W2: 静态 HTTPS 站点跳过 /api/bt/* 且非 Windows 隐藏兼容 COM 口按钮", async () => {
  const { doc, makeEl } = makeMockDom();
  const fetchCalls = [];
  const mockFetch = async url => {
    fetchCalls.push(url);
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const fakeSpp = new EventTarget();
  Object.assign(fakeSpp, {
    isSupported: () => true,
    isConnected: () => false,
    isBusy: () => false,
    handshaking: false,
    drainAndDisconnect: async () => {}
  });
  const ble = new BtBleOtaController({
    bluetoothApi: { requestDevice: async () => ({}), getDevices: async () => [] }
  });

  const page = new BluetoothPageController({
    doc,
    win: { isSecureContext: true, location: { origin: "https://ntn.example.com", protocol: "https:", hostname: "ntn.example.com" } },
    nav: { userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/138.0.0.0 Mobile Safari/537.36" },
    fetchFn: mockFetch,
    sppClient: fakeSpp,
    bleOta: ble
  }).mount();

  assert.equal(makeEl("btSppCompatBtn").hidden, true, "Android 非 Windows 首版必须隐藏兼容 COM 按钮");
  assert.equal(makeEl("btSppCompatBtn").disabled, true);
  assert.match(makeEl("btSppGuideHint").textContent, /Android.*138\+.*HTTPS/);

  try {
    page.switchView(true);
    await page.refreshHostSppPorts();
    await page.scanAndMatchNearbyBle();
    assert.deepEqual(fetchCalls, [], "纯静态 HTTPS 远程部署必须跳过 /api/bt/spp-ports 与 /api/bt/scan");
    assert.equal(makeEl("btSppPortHint").hidden, true);
    assert.equal(makeEl("btBleScanSummary").textContent.includes("离线"), true);
    assert.match(makeEl("btBleScanSummary").textContent, /不代表终端离线/);
  } finally {
    page.stopBackgroundTick();
  }

  // Local HTTP returning 404 degrades silently without marking device offline
  const localFetchCalls = [];
  const localPage = new BluetoothPageController({
    doc: makeMockDom().doc,
    win: { isSecureContext: true, location: { origin: "http://127.0.0.1:18787", protocol: "http:", hostname: "127.0.0.1" } },
    nav: { platform: "Win32" },
    fetchFn: async url => {
      localFetchCalls.push(url);
      return { ok: false, status: 404, json: async () => ({}) };
    },
    sppClient: fakeSpp,
    bleOta: ble
  }).mount();
  assert.equal(localPage.byId("btSppCompatBtn").hidden, false);
  await localPage.refreshHostSppPorts();
  assert.equal(localPage.hostSppApiState, "unavailable");
  await localPage.refreshHostSppPorts();
  assert.equal(localFetchCalls.length, 1, "本地 /api/bt/spp-ports 404 后应缓存为 unavailable 不重复请求");
});

test("W2: 六语言新文案与跨平台使用说明均完整可用", () => {
  const prevDoc = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  try {
    Object.defineProperty(globalThis, "NodeFilter", {
      configurable: true,
      value: { SHOW_TEXT: 4 }
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        documentElement: { lang: "", dir: "" },
        title: "NTN",
        getElementById: () => null,
        querySelectorAll: () => [],
        createTreeWalker: () => ({ nextNode: () => false }),
        body: {}
      }
    });
    for (const lang of ["zh", "en", "fr", "ru", "es", "ar"]) {
      assert.ok(USER_GUIDE_CONTENT[lang]?.sections?.length >= 8, `${lang} 使用说明必须完整`);
      assert.match(USER_GUIDE_CONTENT[lang].sections[0].paragraphs[0], /start\.sh/);
      setUiLanguage(lang, { persist: false });
      if (lang !== "zh") {
        assert.notEqual(t("安全上下文已就绪"), "安全上下文已就绪", `${lang} 缺少 W2 翻译`);
        assert.notEqual(t("已拦截蓝牙口（0 字节）"), "已拦截蓝牙口（0 字节）", `${lang} 缺少 W2 翻译`);
        assert.notEqual(t("API暴露"), "API暴露", `${lang} 缺少 API暴露 翻译`);
        assert.notEqual(t("后台恢复待重新确认"), "后台恢复待重新确认", `${lang} 缺少后台恢复翻译`);
      }
    }
    setUiLanguage("zh", { persist: false });
  } finally {
    Object.defineProperty(globalThis, "document", { configurable: true, value: prevDoc });
    Object.defineProperty(globalThis, "NodeFilter", { configurable: true, value: prevNodeFilter });
  }
});

function fakeSignedAppFile(buildByte = 0xd4) {
  const data = new Uint8Array(3072);
  const view = new DataView(data.buffer);
  view.setUint32(0, 0x96f3b83d, true);
  view.setUint16(8, 0x400, true);
  view.setUint32(12, data.length - 0x480, true);
  data.set(new TextEncoder().encode("NTHC"), 0x800);
  view.setUint32(0x804, 0x00400001, true);
  view.setUint32(0x808, 0x314e544e, true);
  view.setUint32(0x80c, 1, true);
  view.setUint32(0x818, 1, true);
  data.fill(buildByte, 0x81c, 0x82c);
  return { name: "app.signed.bin", size: data.length, async arrayBuffer() { return data.buffer; } };
}

async function mountAppForW2Gate() {
  const elements = new Map();
  const docListeners = new Map();
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: id === "baudSelect" ? "115200" : id === "newBaudSelect" ? "19200" : "",
        textContent: "",
        className: "",
        disabled: false,
        hidden: false,
        checked: false,
        files: [],
        children: [],
        classList: { toggle() {}, add() {}, remove() {} },
        replaceChildren(...children) { this.children = children; },
        showModal() { this.open = true; },
        close() { this.open = false; },
        options: ["9600", "19200", "38400", "57600", "115200"].map(value => ({ value })),
        handlers: {},
        addEventListener(name, fn) { this.handlers[name] = fn; }
      });
    }
    return elements.get(id);
  };
  let client;
  let disconnectCalls = 0;
  class FakeSerialClient extends EventTarget {
    constructor() {
      super();
      client = this;
      this.connected = true;
      this.state = "connected";
      this.baudRate = 115200;
      this.sessionId = 1;
      this.port = { readable: {}, writable: {} };
      this.writes = [];
      this.rawWrites = [];
      this.reopens = [];
    }
    static isSupported() { return true; }
    static detectEnvironment() {
      return detectRuntimeCapabilities({
        win: { isSecureContext: true, location: { origin: "http://127.0.0.1:18787", protocol: "http:", hostname: "127.0.0.1" } },
        nav: { platform: "Linux x86_64", serial: { requestPort: async () => {}, getPorts: async () => [] } }
      });
    }
    hasLingeringResource() { return false; }
    async write(bytes) {
      this.rawWrites.push(bytes);
      this.writes.push(new TextDecoder().decode(bytes));
      this.onWrite?.(bytes);
    }
    async reopen(baud) {
      this.reopens.push(baud);
      this.baudRate = baud;
    }
    async disconnect() {
      disconnectCalls += 1;
      this.connected = false;
      this.state = "disconnected";
      this.emit("state", { connected: false, state: "disconnected" });
    }
    async waitForSilence() { return true; }
    emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }
  }
  const timers = new Map();
  let nextTimer = 1;
  const documentObj = {
    hidden: false,
    getElementById: element,
    querySelectorAll: () => [],
    createElement: () => ({ textContent: "", className: "", classList: { toggle() {} } }),
    addEventListener(name, fn) { docListeners.set(name, fn); }
  };
  const context = {
    ...protocol,
    ...mcuOta,
    extractReleaseApp,
    runBaudSelfTestSweep,
    SerialClient: FakeSerialClient,
    initI18n() {},
    t: s => s,
    TextDecoder,
    TextEncoder,
    CustomEvent,
    Uint8Array,
    DataView,
    Date,
    window: { isSecureContext: true, location: { origin: "http://127.0.0.1:18787", protocol: "http:", hostname: "127.0.0.1" }, confirm: () => true },
    document: documentObj,
    navigator: { platform: "Linux x86_64", serial: { addEventListener() {}, getPorts: async () => [] } },
    localStorage: { getItem() { return null; }, setItem() {} },
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form.fields?.[name] ?? null; } },
    setInterval(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms, interval: true }); return id; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    console
  };
  const source = (await readFile(join(REPO_ROOT, "src/app.js"), "utf8"))
    .replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, "");
  vm.runInNewContext(source, context, { filename: "src/app.js" });
  const settle = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  const rx = async text => { client.emit("rx", new TextEncoder().encode(text)); await settle(); };
  const emitVisibility = async hidden => {
    documentObj.hidden = hidden;
    docListeners.get("visibilitychange")?.();
    await settle();
  };
  const totalTxBytes = () => client.rawWrites.reduce((acc, b) => acc + (b?.byteLength ?? b?.length ?? 0), 0);
  // Simulate an opened port (unknown mode initially)
  client.emit("state", { connected: true, state: "connected", baudRate: 115200, sessionId: 1, info: {} });
  await settle();
  return {
    client,
    element,
    rx,
    settle,
    emitVisibility,
    totalTxBytes,
    getDisconnectCalls: () => disconnectCalls,
    query: cmd => vm.runInNewContext(`queryAt(${JSON.stringify(cmd)})`, context),
    clearWrites: () => { client.writes.length = 0; client.rawWrites.length = 0; }
  };
}

test("W1: start.sh 与 diag-unix-serial.sh 在 Git 索引中具有 100755 可执行权限", () => {
  const out = execFileSync("git", ["ls-files", "-s", "start.sh", "diag-unix-serial.sh"], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });
  const lines = out.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line, /^100755\s+/, `脚本在 Git 中必须为 100755: ${line}`);
  }
});

test("W2 整改复核: 未知模式常规 MCU/NTN 升级 0 写 0 字节，19200 救援独立可用，后台恢复与换板均作废旧状态", async () => {
  const a = await mountAppForW2Gate();
  a.element("mcuOtaFile").files = [fakeSignedAppFile(0xe5)];

  // 0. Stage 2 uses API exposure semantics (not prematurely claiming channel usable)
  const stage2 = a.element("envStageBar").children[1].textContent;
  assert.match(stage2, /API暴露/);
  assert.match(stage2, /已暴露/);

  // 1. Unknown mode right after opening untyped port: normal upgrades disabled & 0 writes / 0 bytes even if invoked directly
  for (const id of ["mcuOtaStart", "ntnUpgradeProbe", "ntnUpgradeStart", "ntnUpgradeRecover"]) {
    assert.equal(a.element(id).disabled, true, `未知模式下 ${id} 必须禁用`);
    a.element(id).handlers.click();
    await a.settle();
  }
  assert.equal(a.client.writes.length, 0, "未知模式点击常规升级不得发起任何写入");
  assert.equal(a.totalTxBytes(), 0, "未知模式点击常规升级写入字节必须为 0");
  assert.equal(a.element("mcuOtaRecovery").disabled, false, "19200 上电救援按钮在未知模式下仍应可用");

  // 2. Explicit 19200 power-on recovery works independently even when mode is unknown
  a.client.onWrite = bytes => {
    const txt = new TextDecoder().decode(bytes);
    if (txt === "NTN-MCU-OTA/1 HELLO\r\n") {
      a.client.emit("state", { connected: false, state: "disconnected" });
    }
  };
  a.element("mcuOtaRecovery").handlers.click();
  await a.settle();
  assert.equal(a.client.writes[0], "NTN-MCU-OTA/1 HELLO\r\n");
  // Restore connected state for remaining checks
  a.client.onWrite = null;
  a.client.connected = true;
  a.client.state = "connected";
  a.client.baudRate = 115200;
  a.client.port = { readable: {}, writable: {} };
  a.client.emit("state", { connected: true, state: "connected", baudRate: 115200, sessionId: 2, info: {} });
  await a.settle();
  a.clearWrites();

  // 3. Mode 0 enables normal MCU/NTN upgrade & sends capability probe
  await a.rx('+MCUVER:{"fw":"V3.0.0","uid":"111111111111111111111111"}\r\n+MCUSTAT:{"mode":0}\r\nOK\r\n');
  assert.equal(a.element("mcuOtaStart").disabled, false);
  assert.equal(a.element("ntnUpgradeProbe").disabled, false);

  // 4. Visibility return while BOTH streams still exist -> invalidates mode/maintenance/UID, discards stale query reply, blocks normal upgrades (0 writes / 0 bytes)
  await a.query("AT+MCUVER?");
  a.clearWrites();
  await a.emitVisibility(true);
  await a.emitVisibility(false);
  assert.equal(a.getDisconnectCalls(), 0, "双流仍存在时后台恢复不应强制断开");
  assert.equal(a.element("mcuOtaStart").disabled, true);
  assert.equal(a.element("ntnUpgradeProbe").disabled, true);
  // Late reply from before background return must NOT populate queryResponse
  await a.rx('+MCUVER:{"fw":"STALE_FW","uid":"111111111111111111111111"}\r\nOK\r\n');
  assert.equal(a.element("queryResponse").textContent, "—");
  for (const id of ["mcuOtaStart", "ntnUpgradeProbe"]) {
    a.element(id).handlers.click();
    await a.settle();
  }
  assert.equal(a.client.writes.length, 0);
  assert.equal(a.totalTxBytes(), 0);
  assert.match(a.element("envStageBar").children[5].textContent, /后台恢复待重新确认/);

  // 4b. Late unassociated +MCUSTAT / +MCUMODE / +MCUAPPLY MUST NOT lift visibilityReconfirmRequired!
  for (const staleLine of [
    '+MCUSTAT:{"mode":0}\r\nOK\r\n',
    '+MCUMODE:{"effective":0}\r\nOK\r\n',
    '+MCUAPPLY:{"state":"APPLIED","mode":0}\r\nOK\r\n'
  ]) {
    await a.rx(staleLine);
    assert.equal(a.element("mcuOtaStart").disabled, true, `迟到回包不得提前解除门禁: ${staleLine.trim()}`);
    assert.equal(a.element("ntnUpgradeProbe").disabled, true);
    a.element("mcuOtaStart").handlers.click();
    await a.settle();
  }
  assert.equal(a.client.writes.length, 0, "迟到回包后常规升级必须仍为 0 次写入");
  assert.equal(a.totalTxBytes(), 0, "迟到回包后常规升级写入字节必须为 0");

  // 5. Explicit fresh AT+MCUSTAT? confirming Mode 1 without maintenance -> still blocked (0 writes / 0 bytes); with maintenance confirmed -> allowed
  await a.query("AT+MCUSTAT?");
  a.clearWrites();
  await a.rx('+MCUSTAT:{"mode":1}\r\nOK\r\n');
  assert.equal(a.element("mcuOtaStart").disabled, true);
  a.element("mcuOtaStart").handlers.click();
  await a.settle();
  assert.equal(a.client.writes.length, 0);
  assert.equal(a.totalTxBytes(), 0);
  a.element("enterMaintenanceButton").handlers.click();
  await a.settle();
  await a.rx('+MCUAPPLY:{"pc_config":true}\r\nOK\r\n');
  assert.equal(a.element("mcuOtaStart").disabled, false);

  // 6. Board swap (UID A -> UID B) invalidates mode, maintenance, telemetry & blocks normal upgrades (0 writes / 0 bytes)
  await a.rx('+MCUVER:{"fw":"V3.0.0","uid":"111111111111111111111111"}\r\nOK\r\n');
  a.clearWrites();
  await a.rx('+MCUVER:{"fw":"V3.1.0","uid":"222222222222222222222222"}\r\nOK\r\n');
  assert.equal(a.element("mcuOtaStart").disabled, true);
  assert.equal(a.element("modeValue").textContent, "—", "换板后旧工作模式显示必须清空");
  assert.match(a.element("envStageBar").children[5].textContent, /身份变更已重置/);
  // Late unassociated mode reply after board swap must NOT unlock upgrades
  await a.rx('+MCUSTAT:{"mode":0}\r\nOK\r\n');
  assert.equal(a.element("mcuOtaStart").disabled, true);
  a.element("mcuOtaStart").handlers.click();
  await a.settle();
  assert.equal(a.client.writes.length, 0);
  assert.equal(a.totalTxBytes(), 0);

  // 7. Explicit fresh AT+MCUSTAT? confirming Mode 0 -> mcuOtaStart sends AT+MCUCAP?
  await a.query("AT+MCUSTAT?");
  a.clearWrites();
  await a.rx('+MCUSTAT:{"mode":0}\r\nOK\r\n');
  assert.equal(a.element("mcuOtaStart").disabled, false);
  a.element("mcuOtaStart").handlers.click();
  await a.settle();
  assert.equal(a.client.writes[0], "AT+MCUCAP?\r\n");
  a.client.emit("state", { connected: false, state: "disconnected" });
  await a.settle();

  // 8. Single-direction closed stream on visibility return triggers disconnect
  const b = await mountAppForW2Gate();
  b.client.port = { readable: {}, writable: null };
  await b.emitVisibility(false);
  assert.equal(b.getDisconnectCalls(), 1, "单方向流关闭时后台恢复必须触发断开释放");
});

test("W2 整改复核: BluetoothPageController 后台恢复双流递增会话令牌并停轮询，单向流关闭触发断开", async () => {
  const { doc, makeEl } = makeMockDom();
  let disconnectReason = "";
  const fakeSpp = new EventTarget();
  Object.assign(fakeSpp, {
    port: { readable: {}, writable: {} },
    epoch: 1,
    handshaking: false,
    isSupported: () => true,
    isConnected: () => true,
    isBusy: () => false,
    drainAndDisconnect: async reason => { disconnectReason = reason; }
  });
  const ble = new BtBleOtaController({
    bluetoothApi: { requestDevice: async () => ({}), getDevices: async () => [] }
  });
  const page = new BluetoothPageController({
    doc,
    win: { isSecureContext: true, location: { origin: "https://ntn.example.com", protocol: "https:", hostname: "ntn.example.com" } },
    nav: { userAgent: "Android Chrome/138" },
    sppClient: fakeSpp,
    bleOta: ble
  }).mount();

  const tokenBefore = page.sppSessionToken;
  makeEl("btNetAutoCheck").checked = true;
  makeEl("btGnssAutoCheck").checked = true;
  page.namePollActive = true;
  doc.hidden = false;
  doc.emit("visibilitychange");
  assert.equal(page.sppSessionToken, tokenBefore + 1, "后台恢复必须递增 SPP 会话令牌作废旧回包");
  assert.equal(page.sppReconfirmRequired, true);
  assert.equal(makeEl("btNetAutoCheck").checked, false);
  assert.equal(makeEl("btGnssAutoCheck").checked, false);
  assert.equal(page.namePollActive, false);
  assert.equal(disconnectReason, "", "双流仍在时不得强制断开");
  assert.match(makeEl("btSppMessage").textContent, /后台恢复/);

  // Single-direction closed stream triggers disconnect
  fakeSpp.port = { readable: null, writable: {} };
  doc.emit("visibilitychange");
  assert.equal(disconnectReason, "visibility_lost");
});

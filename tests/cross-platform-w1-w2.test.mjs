// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
      }
    }
    setUiLanguage("zh", { persist: false });
  } finally {
    Object.defineProperty(globalThis, "document", { configurable: true, value: prevDoc });
    Object.defineProperty(globalThis, "NodeFilter", { configurable: true, value: prevNodeFilter });
  }
});

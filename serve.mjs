// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
function parseCliArgs(argv) {
  let cliPort = null;
  let openBrowser = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--open-browser") {
      openBrowser = true;
    } else if (arg === "--port" && i + 1 < argv.length) {
      cliPort = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--port=")) {
      cliPort = Number(arg.slice("--port=".length));
    }
  }
  return { cliPort, openBrowser };
}

function openSystemBrowser(url) {
  if (process.platform === "darwin") {
    execFile("open", [url], { windowsHide: true }, () => {});
  } else if (process.platform === "win32") {
    execFile("cmd.exe", ["/c", "start", "", url], { windowsHide: true }, () => {});
  } else {
    execFile("xdg-open", [url], { windowsHide: true }, () => {});
  }
}

const { cliPort, openBrowser } = parseCliArgs(process.argv.slice(2));
const port = cliPort !== null ? cliPort : Number(process.env.PORT ?? 8765);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write(`无效端口号: ${port}（必须在 0 到 65535 之间）\n`);
  process.exit(2);
}
const gatePath = join(root, "station-gate.mjs");
const stationGate = existsSync(gatePath)
  ? (await import(pathToFileURL(gatePath).href)).createStationGate(root)
  : null;

const scanScript = join(root, "winrt-bt-scan.ps1");
const linuxBleScript = join(root, "linux_bt_ble.py");
function hasLinuxBtAdapter() {
  try {
    return readdirSync("/sys/class/bluetooth").some(name => name.startsWith("hci"));
  } catch {
    return false;
  }
}
function isHostWinRtSupported() {
  if (process.platform === "win32") return existsSync(scanScript);
  if (process.platform === "linux") return existsSync(linuxBleScript) && hasLinuxBtAdapter();
  return false;
}

let inFlightBtScan = null;
function runHostBtScan(durationMs = 3000) {
  if (inFlightBtScan) return inFlightBtScan;
  const clamped = Math.max(800, Math.min(4800, Number(durationMs) || 3000));
  inFlightBtScan = new Promise(resolveScan => {
    if (!isHostWinRtSupported()) {
      resolveScan({ supported: false, platform: process.platform, error: "host_scan_unavailable", devices: [] });
      return;
    }
    const cmd = process.platform === "win32" ? "powershell.exe" : "python3";
    const args = process.platform === "win32"
      ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scanScript, "-DurationMs", String(clamped)]
      : [linuxBleScript, "--scan-ms", String(clamped)];
    execFile(
      cmd,
      args,
      { cwd: root, timeout: 12000, windowsHide: true },
      (err, stdout) => {
        if (err && !stdout?.trim()) {
          resolveScan({ supported: false, platform: process.platform, error: String(err.message || err), devices: [] });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || "").trim());
          resolveScan(parsed);
        } catch (parseErr) {
          resolveScan({ supported: false, platform: process.platform, error: `invalid_scan_json: ${parseErr.message}`, devices: [] });
        }
      }
    );
  }).finally(() => {
    inFlightBtScan = null;
  });
  return inFlightBtScan;
}

class HostBleGattBridge {
  constructor() {
    this.proc = null;
    this.readyPromise = null;
    this.stdoutBuf = "";
    this.reqSeq = 0;
    this.pending = new Map();
    this.activeSessionId = "";
    this.activeMac = "";
    this.activeName = "";
    this.eventQueues = new Map();
    this.sseClients = new Map();
  }

  ensureWorker() {
    if (!isHostWinRtSupported()) {
      return Promise.reject(new Error("当前系统不支持本机 BLE 直连桥接"));
    }
    if (this.proc && this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const cmd = process.platform === "win32" ? "powershell.exe" : "python3";
      const args = process.platform === "win32"
        ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scanScript, "-GattWorker"]
        : ["-u", linuxBleScript, "--gatt-worker"];
      const child = spawn(
        cmd,
        args,
        { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }
      );
      this.proc = child;
      this.stdoutBuf = "";

      const readyTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.shutdownWorker("WinRT BLE 桥接进程启动超时");
          rejectReady(new Error("WinRT BLE 桥接进程启动超时"));
        }
      }, 15000);
      readyTimer.unref?.();

      child.stdout.on("data", chunk => {
        this.stdoutBuf += chunk.toString("utf8");
        let nl;
        while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
          const line = this.stdoutBuf.slice(0, nl).trim();
          this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.event === "ready") {
            clearTimeout(readyTimer);
            if (!settled) {
              settled = true;
              if (msg.supported) {
                resolveReady();
              } else {
                this.shutdownWorker(msg.error || "WinRT unavailable");
                rejectReady(new Error(msg.error || "WinRT BLE 不可用"));
              }
            }
            continue;
          }
          if (msg.event === "notify" || msg.event === "disconnected") {
            this.pushSessionEvent(msg.sessionId, msg);
            continue;
          }
          if (msg.id && this.pending.has(String(msg.id))) {
            const waiter = this.pending.get(String(msg.id));
            this.pending.delete(String(msg.id));
            clearTimeout(waiter.timer);
            waiter.resolve(msg);
          }
        }
      });

      const onExit = () => {
        clearTimeout(readyTimer);
        if (this.proc === child) {
          this.proc = null;
          this.readyPromise = null;
        }
        if (!settled) {
          settled = true;
          rejectReady(new Error("WinRT BLE 桥接进程意外退出"));
        }
        for (const [, waiter] of this.pending.entries()) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error("WinRT BLE 桥接进程已退出"));
        }
        this.pending.clear();
        if (this.activeSessionId) {
          const sid = this.activeSessionId;
          this.activeSessionId = "";
          this.activeMac = "";
          this.activeName = "";
          this.pushSessionEvent(sid, { event: "disconnected", sessionId: sid });
        }
      };
      child.once("exit", onExit);
      child.once("error", onExit);
    });
    return this.readyPromise;
  }

  pushSessionEvent(sessionId, ev) {
    if (!sessionId) return;
    if (ev.event === "disconnected" && this.activeSessionId === sessionId) {
      this.activeSessionId = "";
      this.activeMac = "";
      this.activeName = "";
    }
    const listeners = this.sseClients.get(sessionId);
    if (listeners && listeners.size > 0) {
      const payload = `data: ${JSON.stringify(ev)}\n\n`;
      for (const res of [...listeners]) {
        try {
          res.write(payload);
        } catch {
          listeners.delete(res);
        }
      }
      return;
    }
    let q = this.eventQueues.get(sessionId);
    if (!q) {
      q = [];
      this.eventQueues.set(sessionId, q);
    }
    q.push(ev);
    if (q.length > 4096) {
      q.splice(0, q.length - 4096);
    }
  }

  drainEvents(sessionId) {
    if (!sessionId) return [];
    const q = this.eventQueues.get(sessionId);
    if (!q || q.length === 0) return [];
    return q.splice(0);
  }

  attachSse(sessionId, response) {
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive"
    });
    response.write(": connected\n\n");
    let set = this.sseClients.get(sessionId);
    if (!set) {
      set = new Set();
      this.sseClients.set(sessionId, set);
    }
    set.add(response);
    const queued = this.drainEvents(sessionId);
    for (const ev of queued) {
      response.write(`data: ${JSON.stringify(ev)}\n\n`);
    }
    response.on("close", () => {
      set.delete(response);
      if (set.size === 0) this.sseClients.delete(sessionId);
    });
  }

  async sendCmd(cmdObj, timeoutMs = 15000) {
    await this.ensureWorker();
    const id = String(++this.reqSeq);
    const line = `${JSON.stringify({ ...cmdObj, id })}\n`;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCmd(new Error(`WinRT BLE 操作超时 (${cmdObj.cmd})`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer });
      try {
        this.proc.stdin.write(line, "utf8");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectCmd(err);
      }
    });
  }

  async connect(mac) {
    const res = await this.sendCmd({ cmd: "connect", mac: String(mac || "") }, 22000);
    if (res?.ok && res.sessionId) {
      this.activeSessionId = res.sessionId;
      this.activeMac = res.mac || "";
      this.activeName = res.name || "";
      if (!this.eventQueues.has(res.sessionId)) {
        this.eventQueues.set(res.sessionId, []);
      }
    }
    return res;
  }

  async write(sessionId, hex, withoutResponse = true) {
    const res = await this.sendCmd(
      { cmd: "write", sessionId: String(sessionId || ""), hex: String(hex || ""), withoutResponse: Boolean(withoutResponse) },
      10000
    );
    return {
      ...res,
      events: this.drainEvents(sessionId)
    };
  }

  async disconnect(sessionId = "") {
    if (!this.proc) return { ok: true };
    const sid = String(sessionId || this.activeSessionId || "");
    if (!sid || sid === this.activeSessionId) {
      this.activeSessionId = "";
      this.activeMac = "";
      this.activeName = "";
    }
    try {
      const res = await this.sendCmd({ cmd: "disconnect", sessionId: sid }, 5000);
      this.eventQueues.delete(sid);
      const set = this.sseClients.get(sid);
      if (set) {
        for (const r of set) {
          try { r.end(); } catch { /* ignore */ }
        }
        this.sseClients.delete(sid);
      }
      this.shutdownWorker();
      return res;
    } catch {
      this.shutdownWorker();
      return { ok: true };
    }
  }

  shutdownWorker() {
    const child = this.proc;
    this.proc = null;
    this.readyPromise = null;
    if (child) {
      try { child.stdin.write('{"id":"0","cmd":"quit"}\n'); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
    }
  }
}

const hostBleBridge = new HostBleGattBridge();
process.on("exit", () => hostBleBridge.shutdownWorker());

function readJsonBody(request, maxBytes = 128 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    request.on("data", chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectBody(new Error("请求体超出长度上限"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolveBody(raw ? JSON.parse(raw) : {});
      } catch (err) {
        rejectBody(err);
      }
    });
    request.on("error", rejectBody);
  });
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function runHostBtSppPorts() {
  if (process.platform !== "win32") {
    return Promise.resolve({ supported: false, platform: process.platform, ports: [] });
  }
  const psScript = [
    "$btMap = @{}",
    "Get-PnpDevice -Class Bluetooth -Status OK -ErrorAction SilentlyContinue | ForEach-Object { if ($_.InstanceId -match 'DEV_([0-9A-Fa-f]{12})') { $btMap[$matches[1].ToUpper()] = $_.FriendlyName } }",
    "$ports = @()",
    "Get-PnpDevice -Class Ports -Status OK -ErrorAction SilentlyContinue | ForEach-Object { if ($_.InstanceId -match '00001101-0000-1000-8000-00805F9B34FB' -and $_.FriendlyName -match '\\((COM\\d+)\\)') { $com = $matches[1].ToUpper(); $macRaw = ''; $dir = 'incoming'; if ($_.InstanceId -match '&([0-9A-Fa-f]{12})_C\\d+' -and $matches[1] -ne '000000000000') { $macRaw = $matches[1].ToUpper(); $dir = 'outgoing' }; $macFmt = if ($macRaw) { $macRaw -replace '(.{2})(?=.)','$1:' } else { '' }; $name = if ($macRaw -and $btMap.ContainsKey($macRaw)) { $btMap[$macRaw] } else { '' }; $ports += [PSCustomObject]@{ com = $com; direction = $dir; mac = $macFmt; name = $name } } }",
    "[PSCustomObject]@{ supported = $true; platform = 'win32'; ports = @($ports) } | ConvertTo-Json -Compress -Depth 4"
  ].join("; ");
  return new Promise(resolvePorts => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { cwd: root, timeout: 9000, windowsHide: true },
      (err, stdout) => {
        if (err && !stdout?.trim()) {
          resolvePorts({ supported: false, platform: process.platform, error: String(err.message || err), ports: [] });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || "").trim());
          resolvePorts({ supported: true, platform: process.platform, ports: Array.isArray(parsed?.ports) ? parsed.ports : [] });
        } catch (parseErr) {
          resolvePorts({ supported: false, platform: process.platform, error: String(parseErr.message || parseErr), ports: [] });
        }
      }
    );
  });
}

const server = createServer(async (request, response) => {
  let reqUrl;
  let pathname;
  try {
    reqUrl = new URL(request.url, "http://localhost");
    pathname = decodeURIComponent(reqUrl.pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  if (stationGate && await stationGate.handleRequest(request, response, pathname)) {
    return;
  }
  if (pathname === "/api/bt/spp-ports" && request.method === "GET") {
    const result = await runHostBtSppPorts();
    sendJson(response, 200, result);
    return;
  }
  if (pathname === "/api/bt/scan" && request.method === "GET") {
    const result = await runHostBtScan(reqUrl.searchParams.get("ms"));
    sendJson(response, 200, result);
    return;
  }
  if (pathname === "/api/bt/ble/status" && request.method === "GET") {
    sendJson(response, 200, {
      supported: isHostWinRtSupported(),
      platform: process.platform,
      connected: Boolean(hostBleBridge.activeSessionId),
      sessionId: hostBleBridge.activeSessionId,
      mac: hostBleBridge.activeMac,
      name: hostBleBridge.activeName
    });
    return;
  }
  if (pathname === "/api/bt/ble/events" && request.method === "GET") {
    const sid = String(reqUrl.searchParams.get("sessionId") || "");
    if (!sid) {
      sendJson(response, 400, { ok: false, error: "missing_session_id" });
      return;
    }
    hostBleBridge.attachSse(sid, response);
    return;
  }
  if (pathname === "/api/bt/ble/poll" && request.method === "GET") {
    const sid = String(reqUrl.searchParams.get("sessionId") || "");
    sendJson(response, 200, { ok: true, events: hostBleBridge.drainEvents(sid) });
    return;
  }
  if (pathname === "/api/bt/ble/connect" && request.method === "POST") {
    try {
      const body = await readJsonBody(request);
      const res = await hostBleBridge.connect(body?.mac);
      sendJson(response, 200, res);
    } catch (err) {
      sendJson(response, 200, { ok: false, error: String(err?.message || err) });
    }
    return;
  }
  if (pathname === "/api/bt/ble/write" && request.method === "POST") {
    try {
      const body = await readJsonBody(request);
      const res = await hostBleBridge.write(body?.sessionId, body?.hex, body?.withoutResponse !== false);
      sendJson(response, 200, res);
    } catch (err) {
      sendJson(response, 200, { ok: false, error: String(err?.message || err) });
    }
    return;
  }
  if (pathname === "/api/bt/ble/disconnect" && request.method === "POST") {
    try {
      const body = await readJsonBody(request);
      const res = await hostBleBridge.disconnect(body?.sessionId);
      sendJson(response, 200, res);
    } catch (err) {
      sendJson(response, 200, { ok: false, error: String(err?.message || err) });
    }
    return;
  }
  if (pathname.endsWith(".local.json") || pathname === "/station-gate.mjs" || pathname === "/station_gate.py") {
    response.writeHead(403).end();
    return;
  }
  const filename = resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`);
  if (filename !== root && !filename.startsWith(root + sep)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(filename);
    if (!info.isFile()) throw new Error("Not a file");
    response.writeHead(200, {
      "Content-Type": `${types[extname(filename)] || "application/octet-stream"}; charset=utf-8`,
      "Cache-Control": "no-store"
    });
    createReadStream(filename).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});

server.on("close", () => hostBleBridge.shutdownWorker());

server.on("error", err => {
  const code = err?.code || "ERROR";
  if (code === "EADDRINUSE") {
    process.stderr.write(
      `无法启动本地服务（端口 ${port} 已被占用）：请关闭占用该端口的程序，或指定其他端口（注意：更换端口会导致浏览器安全源变化，需重新授权串口/蓝牙设备）。\n`
    );
  } else if (code === "EACCES") {
    process.stderr.write(`无法绑定本地服务端口 ${port}（权限不足 ${code}）：请改用 1024 以上空闲端口。\n`);
  } else {
    process.stderr.write(`本地服务启动失败（端口 ${port}）：${err?.message ?? err}\n`);
  }
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}/`;
  process.stdout.write(`NTN 配置台 ${url}\n`);
  if (openBrowser) {
    setTimeout(() => openSystemBrowser(url), 300).unref?.();
  }
});

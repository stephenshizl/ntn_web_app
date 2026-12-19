// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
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

let inFlightBtScan = null;
function runHostBtScan(durationMs = 2000) {
  if (inFlightBtScan) return inFlightBtScan;
  const clamped = Math.max(800, Math.min(4500, Number(durationMs) || 2000));
  const scanScript = join(root, "winrt-bt-scan.ps1");
  inFlightBtScan = new Promise(resolveScan => {
    if (process.platform !== "win32" || !existsSync(scanScript)) {
      resolveScan({ supported: false, platform: process.platform, error: "host_scan_unavailable", devices: [] });
      return;
    }
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scanScript, "-DurationMs", String(clamped)],
      { cwd: root, timeout: 9000, windowsHide: true },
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
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    response.end(JSON.stringify(result));
    return;
  }
  if (pathname === "/api/bt/scan" && request.method === "GET") {
    const result = await runHostBtScan(reqUrl.searchParams.get("ms"));
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    response.end(JSON.stringify(result));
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

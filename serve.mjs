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
const port = Number(process.env.PORT || 8765);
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

createServer(async (request, response) => {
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
}).listen(port, "127.0.0.1", () => {
  process.stdout.write(`NTN 配置台 http://127.0.0.1:${port}/\n`);
});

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

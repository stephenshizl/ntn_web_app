// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { createServer } from "node:http";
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

createServer(async (request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  if (stationGate && await stationGate.handleRequest(request, response, pathname)) {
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

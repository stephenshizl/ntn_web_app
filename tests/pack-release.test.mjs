// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packRelease, verifyCustomerNoLeak } from "../scripts/pack-release.mjs";
import { provisionStationAuth } from "../scripts/provision-station-auth.mjs";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(err => (err ? reject(err) : resolve(addr.port)));
    });
    srv.on("error", reject);
  });
}

function startOutOfRepoServer(kind, cwd, port) {
  const cmd = kind === "node" ? process.execPath : "python";
  const args = kind === "node"
    ? ["serve.mjs"]
    : ["start_server.py", "--port", String(port), "--no-browser"];
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"]
  });

  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${kind} server startup timeout: ${output}`));
    }, 8000);

    const onData = chunk => {
      output += chunk.toString("utf8");
      if (output.includes(`127.0.0.1:${port}`)) {
        clearTimeout(timer);
        resolve({
          url: `http://127.0.0.1:${port}`,
          stop: () => new Promise(res => {
            child.once("exit", () => res());
            child.kill();
            setTimeout(res, 500);
          })
        });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("error", err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function verifyServerAuthLifecycle(baseUrl) {
  // 1. Before station password provisioning: factory script blocked (403), login returns 503
  const preRes = await fetch(`${baseUrl}/src/factory-test.js`);
  assert.equal(preRes.status, 403, "未配置口令前必须拒绝下发 factory-test.js");
  const unprovLogin = await fetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Station#2026" })
  });
  assert.equal(unprovLogin.status, 503);
}

async function verifyProvisionedAuthLifecycle(baseUrl) {
  // 1. Unauthenticated request for factory script/css & internal auth config MUST be 403
  assert.equal((await fetch(`${baseUrl}/src/factory-test.js`)).status, 403);
  assert.equal((await fetch(`${baseUrl}/src/factory-test.css`)).status, 403);
  assert.equal((await fetch(`${baseUrl}/station-auth.local.json`)).status, 403);

  // 2. Main index.html loads normally (200)
  assert.equal((await fetch(`${baseUrl}/`)).status, 200);

  // 3. Wrong password returns 401
  const badLogin = await fetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "WrongPassword!" })
  });
  assert.equal(badLogin.status, 401);

  // 4. Correct password returns 200 + HttpOnly cookie -> factory-test.js loads 200
  const okLogin = await fetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Station#2026" })
  });
  assert.equal(okLogin.status, 200);
  const setCookie = okLogin.headers.get("set-cookie") || "";
  assert.match(setCookie, /ntn_station_sid=[0-9a-f]{64}/i);
  assert.match(setCookie, /HttpOnly/i);
  const cookieHeader = setCookie.split(";")[0];

  const authedJs = await fetch(`${baseUrl}/src/factory-test.js`, {
    headers: { Cookie: cookieHeader }
  });
  assert.equal(authedJs.status, 200);
  const jsText = await authedJs.text();
  assert.match(jsText, /FactoryTestEngine/);

  // 5. Wait past idleTimeoutMs (250ms) -> session expires -> 403 again
  await new Promise(r => setTimeout(r, 320));
  const expiredJs = await fetch(`${baseUrl}/src/factory-test.js`, {
    headers: { Cookie: cookieHeader }
  });
  assert.equal(expiredJs.status, 403, "会话空闲超时后必须重新拒绝加载工厂脚本");

  // 6. Login again and explicit logout -> immediately 403
  const relogin = await fetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Station#2026" })
  });
  const cookie2 = (relogin.headers.get("set-cookie") || "").split(";")[0];
  assert.equal(
    (await fetch(`${baseUrl}/src/factory-test.js`, { headers: { Cookie: cookie2 } })).status,
    200
  );
  await fetch(`${baseUrl}/api/station-auth/logout`, {
    method: "POST",
    headers: { Cookie: cookie2 }
  });
  assert.equal(
    (await fetch(`${baseUrl}/src/factory-test.js`, { headers: { Cookie: cookie2 } })).status,
    403
  );
}

test("双目标白名单打包裁剪与仓库外干净目录双启动路径 (Node serve.mjs + Python start_server.py) 鉴权闭环", async () => {
  const tempDist = await mkdtemp(join(tmpdir(), "ntn-pc-pack-"));
  try {
    const factoryRes = await packRelease("factory", { distRoot: tempDist });
    assert.ok(factoryRes.files.includes("package.json"));
    assert.ok(factoryRes.files.includes("src/factory-test.js"));
    assert.ok(factoryRes.files.includes("src/factory-test.css"));
    assert.ok(factoryRes.files.includes("station-gate.mjs"));
    assert.ok(factoryRes.files.includes("station_gate.py"));
    assert.ok(factoryRes.files.includes("provision-station-auth.mjs"));
    assert.ok(!factoryRes.files.some(f => f.startsWith("tests/") || f.startsWith("scripts/")));

    const customerRes = await packRelease("customer", { distRoot: tempDist });
    assert.ok(customerRes.files.includes("package.json"));
    assert.ok(!customerRes.files.includes("src/factory-test.js"));
    assert.ok(!customerRes.files.includes("src/factory-test.css"));
    assert.ok(!customerRes.files.includes("station-gate.mjs"));
    assert.ok(!customerRes.files.includes("station_gate.py"));
    assert.ok(!customerRes.files.includes("provision-station-auth.mjs"));

    const customerProfile = await readFile(join(customerRes.outDir, "src", "build-profile.js"), "utf8");
    assert.match(customerProfile, /FACTORY_BUILD = false/);
    assert.ok(!customerProfile.includes("factory-test"));

    const customerHtml = await readFile(join(customerRes.outDir, "index.html"), "utf8");
    assert.ok(!customerHtml.includes("factoryEntrySlot"));
    const customerScript = await readFile(join(customerRes.outDir, "src", "app.js"), "utf8");
    const htmlIds = new Set([...customerHtml.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
    const usedIds = new Set([...customerScript.matchAll(/byId\(["']([^"']+)["']\)/g)].map(m => m[1]));
    const missingIds = [...usedIds].filter(id => !htmlIds.has(id));
    assert.deepEqual(missingIds, [], "客户裁剪版 index.html 必须满足 app.js 全部控件 ID 契约");

    // Verify customer package clean out-of-repo startup on both Node and Python
    for (const kind of ["node", "python"]) {
      const port = await getFreePort();
      const srv = await startOutOfRepoServer(kind, customerRes.outDir, port);
      try {
        assert.equal((await fetch(`${srv.url}/`)).status, 200);
        assert.equal((await fetch(`${srv.url}/src/app.js`)).status, 200);
        assert.equal((await fetch(`${srv.url}/src/factory-test.js`)).status, 404);
        const scanRes = await fetch(`${srv.url}/api/bt/scan?ms=800`);
        assert.equal(scanRes.status, 200);
        const scanJson = await scanRes.json();
        assert.equal(Array.isArray(scanJson.devices), true);
      } finally {
        await srv.stop();
      }
    }

    // Verify factory package unprovisioned -> provisioned -> login -> idle expiry -> logout on BOTH Node (npm start) and Python (start.bat)
    for (const kind of ["node", "python"]) {
      await rm(join(factoryRes.outDir, "station-auth.local.json"), { force: true });
      const port = await getFreePort();
      const srv = await startOutOfRepoServer(kind, factoryRes.outDir, port);
      try {
        await verifyServerAuthLifecycle(srv.url);
        await provisionStationAuth(factoryRes.outDir, "Station#2026", {
          iterations: 10000,
          idleTimeoutMs: 250
        });
        await verifyProvisionedAuthLifecycle(srv.url);
      } finally {
        await srv.stop();
      }
    }

    // Negative check: planting a factory token in customer package MUST be caught by Leak Guard
    await writeFile(join(customerRes.outDir, "src", "leak.js"), "// MCUFLASHTEST", "utf8");
    await assert.rejects(
      verifyCustomerNoLeak(customerRes.outDir),
      /Leak Guard 阻断/
    );
  } finally {
    await rm(tempDist, { recursive: true, force: true });
  }
});

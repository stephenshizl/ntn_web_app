// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packRelease, verifyBundleModuleDependencies, verifyCustomerNoLeak } from "../scripts/pack-release.mjs";
import { pathToFileURL } from "node:url";
import { provisionStationAuth } from "../scripts/provision-station-auth.mjs";

function localHttpFetch(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyBuf = options.body !== undefined
      ? (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), "utf8"))
      : null;
    const headers = { ...(options.headers || {}) };
    if (bodyBuf !== null && !Object.keys(headers).some(k => k.toLowerCase() === "content-length")) {
      headers["Content-Length"] = String(bodyBuf.byteLength);
    }
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || "GET",
        headers
      },
      res => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const textBody = buf.toString("utf8");
          const setCookie = res.headers["set-cookie"];
          const cookieStr = Array.isArray(setCookie) ? setCookie.join("; ") : String(setCookie ?? "");
          resolve({
            status: res.statusCode ?? 0,
            headers: {
              get: name => (name.toLowerCase() === "set-cookie" ? cookieStr : res.headers[name.toLowerCase()] ?? "")
            },
            text: async () => textBody,
            json: async () => JSON.parse(textBody)
          });
        });
      }
    );
    req.on("error", reject);
    if (bodyBuf !== null) req.write(bodyBuf);
    req.end();
  });
}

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

function resolvePythonCommand() {
  for (const candidate of ["python3", "python"]) {
    try {
      execFileSync(candidate, ["-c", "import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)"], { stdio: "ignore" });
      return candidate;
    } catch { /* try next */ }
  }
  return "python";
}

function startOutOfRepoServer(kind, cwd, port) {
  const cmd = kind === "node" ? process.execPath : resolvePythonCommand();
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
  const preRes = await localHttpFetch(`${baseUrl}/src/factory-test.js`);
  assert.equal(preRes.status, 403, "未配置口令前必须拒绝下发 factory-test.js");
  const unprovLogin = await localHttpFetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Station#2026" })
  });
  assert.equal(unprovLogin.status, 503);
}

async function verifyProvisionedAuthLifecycle(baseUrl) {
  // 1. Unauthenticated request for factory script/css & internal auth config MUST be 403
  assert.equal((await localHttpFetch(`${baseUrl}/src/factory-test.js`)).status, 403);
  assert.equal((await localHttpFetch(`${baseUrl}/src/factory-test.css`)).status, 403);
  assert.equal((await localHttpFetch(`${baseUrl}/station-auth.local.json`)).status, 403);

  // 2. Main index.html loads normally (200)
  assert.equal((await localHttpFetch(`${baseUrl}/`)).status, 200);

  // 3. Wrong password returns 401
  const badLogin = await localHttpFetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "WrongPassword!" })
  });
  assert.equal(badLogin.status, 401);

  // 4. Correct password returns 200 + HttpOnly cookie -> factory-test.js loads 200
  const okLogin = await localHttpFetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Station#2026" })
  });
  assert.equal(okLogin.status, 200);
  const setCookie = okLogin.headers.get("set-cookie") || "";
  assert.match(setCookie, /ntn_station_sid=[0-9a-f]{64}/i);
  assert.match(setCookie, /HttpOnly/i);
  const cookieHeader = setCookie.split(";")[0];

  const authedJs = await localHttpFetch(`${baseUrl}/src/factory-test.js`, {
    headers: { Cookie: cookieHeader }
  });
  assert.equal(authedJs.status, 200);
  const jsText = await authedJs.text();
  assert.match(jsText, /FactoryTestEngine/);

  // 5. Wait past idleTimeoutMs (250ms) -> session expires -> 403 again
  await new Promise(r => setTimeout(r, 320));
  const expiredJs = await localHttpFetch(`${baseUrl}/src/factory-test.js`, {
    headers: { Cookie: cookieHeader }
  });
  assert.equal(expiredJs.status, 403, "会话空闲超时后必须重新拒绝加载工厂脚本");

  // 6. Login again and explicit logout -> immediately 403
  const relogin = await localHttpFetch(`${baseUrl}/api/station-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Station#2026" })
  });
  const cookie2 = (relogin.headers.get("set-cookie") || "").split(";")[0];
  assert.equal(
    (await localHttpFetch(`${baseUrl}/src/factory-test.js`, { headers: { Cookie: cookie2 } })).status,
    200
  );
  await localHttpFetch(`${baseUrl}/api/station-auth/logout`, {
    method: "POST",
    headers: { Cookie: cookie2 }
  });
  assert.equal(
    (await localHttpFetch(`${baseUrl}/src/factory-test.js`, { headers: { Cookie: cookie2 } })).status,
    403
  );
}

test("双目标白名单打包裁剪与仓库外干净目录双启动路径 (Node serve.mjs + Python start_server.py) 鉴权闭环", async () => {
  const tempDist = await mkdtemp(join(tmpdir(), "ntn-pc-pack-"));
  try {
    const factoryRes = await packRelease("factory", { distRoot: tempDist });
    assert.ok(factoryRes.files.includes("package.json"));
    assert.ok(factoryRes.files.includes("src/baud-probe.js"));
    assert.ok(factoryRes.files.includes("src/factory-test.js"));
    assert.ok(factoryRes.files.includes("src/factory-test.css"));
    assert.ok(factoryRes.files.includes("station-gate.mjs"));
    assert.ok(factoryRes.files.includes("station_gate.py"));
    assert.ok(factoryRes.files.includes("provision-station-auth.mjs"));
    assert.ok(factoryRes.files.includes("setup-station-auth.bat"));
    assert.ok(!factoryRes.files.some(f => f.startsWith("tests/") || f.startsWith("scripts/")));

    const customerRes = await packRelease("customer", { distRoot: tempDist });
    assert.ok(customerRes.files.includes("package.json"));
    assert.ok(customerRes.files.includes("start.sh"));
    assert.ok(customerRes.files.includes("diag-unix-serial.sh"));
    assert.ok(customerRes.files.includes("src/baud-probe.js"));
    assert.ok(!customerRes.files.includes("src/factory-test.js"));
    for (const shName of ["start.sh", "diag-unix-serial.sh"]) {
      const shContent = await readFile(join(customerRes.outDir, shName), "utf8");
      assert.equal(shContent.includes("\r"), false, `${shName} 打包输出必须使用 LF 换行`);
    }

    const staticRes = await packRelease("customer-static", { distRoot: tempDist });
    assert.ok(staticRes.files.includes("index.html"));
    assert.ok(staticRes.files.includes("styles.css"));
    assert.ok(staticRes.files.includes("src/app.js"));
    assert.ok(staticRes.files.includes("src/build-profile.js"));
    for (const excluded of ["serve.mjs", "start_server.py", "start.bat", "start.ps1", "start.sh", "diag-unix-serial.sh", "linux_bt_ble.py", "winrt-bt-scan.ps1", "package.json", "src/factory-test.js", "station-gate.mjs", "station_gate.py"]) {
      assert.ok(!staticRes.files.includes(excluded), `静态 HTTPS 发布包禁止包含 ${excluded}`);
    }
    await import(pathToFileURL(join(customerRes.outDir, "src", "baud-probe.js")).href);
    await import(pathToFileURL(join(factoryRes.outDir, "src", "baud-probe.js")).href);
    assert.ok(!customerRes.files.includes("src/factory-test.css"));
    assert.ok(!customerRes.files.includes("station-gate.mjs"));
    assert.ok(!customerRes.files.includes("station_gate.py"));
    assert.ok(!customerRes.files.includes("provision-station-auth.mjs"));
    assert.ok(!customerRes.files.includes("setup-station-auth.bat"));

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

    // Verify missing runtime dependency causes pack dependency check to fail immediately
    await rm(join(customerRes.outDir, "src", "baud-probe.js"));
    await assert.rejects(() => verifyBundleModuleDependencies(customerRes.outDir), /baud-probe\.js/);

    // Verify customer package clean out-of-repo startup on both Node and Python (re-pack clean first)
    const customerClean = await packRelease("customer", { distRoot: tempDist });
    for (const kind of ["node", "python"]) {
      const port = await getFreePort();
      const srv = await startOutOfRepoServer(kind, customerClean.outDir, port);
      try {
        assert.equal((await localHttpFetch(`${srv.url}/`)).status, 200);
        assert.equal((await localHttpFetch(`${srv.url}/src/app.js`)).status, 200);
        assert.equal((await localHttpFetch(`${srv.url}/src/factory-test.js`)).status, 404);
        const scanRes = await localHttpFetch(`${srv.url}/api/bt/scan?ms=800`);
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

test("工位口令交互式脚本校验长度与二次确认并生成 station-auth.local.json", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "ntn-pc-interactive-auth-"));
  try {
    const child = spawn(process.execPath, ["scripts/provision-station-auth.mjs", "--dir", tempDir, "--interactive"], {
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", c => { stdout += c.toString("utf8"); });
    child.stderr.on("data", c => { stderr += c.toString("utf8"); });

    // 1. Too short (<6), 2. Mismatch, 3. Valid match
    child.stdin.write("123\n");
    child.stdin.write("Worker#2026\n");
    child.stdin.write("WrongConfirm\n");
    child.stdin.write("Worker#2026\n");
    child.stdin.write("Worker#2026\n");
    child.stdin.end();

    const code = await new Promise(resolve => child.once("exit", resolve));
    assert.equal(code, 0, `interactive script failed: ${stderr}`);
    assert.match(stdout, /口令长度不足 6 位/);
    assert.match(stdout, /两次输入的口令不一致/);
    assert.match(stdout, /工位口令配置已写入/);

    const port = await getFreePort();
    await new Promise(resolve => setTimeout(resolve, 10));
    const authJson = JSON.parse(await readFile(join(tempDir, "station-auth.local.json"), "utf8"));
    assert.match(authJson.saltHex, /^[0-9a-f]{32}$/);
    assert.match(authJson.hashHex, /^[0-9a-f]{64}$/);
    assert.equal(authJson.iterations, 100000);
    assert.ok(port > 0);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

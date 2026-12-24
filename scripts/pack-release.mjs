// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { chmod, copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const ROOT_RUNTIME_FILES = [
  "styles.css",
  "serve.mjs",
  "start_server.py",
  "start.bat",
  "start.ps1",
  "start.sh",
  "diag-unix-serial.sh",
  "linux_bt_ble.py",
  "winrt-bt-scan.ps1"
];

const STATIC_ROOT_FILES = [
  "styles.css"
];

const STATIC_FORBIDDEN_RUNTIME_FILES = [
  "serve.mjs",
  "start_server.py",
  "start.bat",
  "start.ps1",
  "start.sh",
  "diag-unix-serial.sh",
  "linux_bt_ble.py",
  "winrt-bt-scan.ps1",
  "package.json"
];

const SRC_COMMON_FILES = [
  "src/app.js",
  "src/baud-probe.js",
  "src/bt-ble-ota.js",
  "src/bt-mcu-ota.js",
  "src/bt-ntn-ota.js",
  "src/bt-page.css",
  "src/bt-page.js",
  "src/bt-spp-client.js",
  "src/ctrl2-codec.js",
  "src/i18n.js",
  "src/user-guide.js",
  "src/mcu-ota.js",
  "src/ntn-upgrade-wire.js",
  "src/ntn-upgrade.js",
  "src/protocol.js",
  "src/release-hex.js",
  "src/serial-client.js",
  "src/vendor/jl-ota/LICENSE",
  "src/vendor/jl-ota/jl_ota_2.2.0_ota.esm.js",
  "src/vendor/jl-ota/jl_rcsp_2.2.0_ota.esm.js"
];

const SRC_FACTORY_FILES = [
  "src/factory-test.js",
  "src/factory-test.css",
  "station-gate.mjs",
  "station_gate.py"
];

export const CUSTOMER_FORBIDDEN_PATTERNS = [
  "factory-test",
  "factoryEntrySlot",
  "factoryAuthDialog",
  "factoryServerAuthDialog",
  "factoryBtPhoneDialog",
  "MCUFLASHTEST",
  "NTN_INSTRUMENT_CONFIG",
  "DEFAULT_AUTH_VERIFIER",
  "station-auth.local.json",
  "6d64e1afcf8de232b917c6d0b80fcea9",
  "0d1289eed4924ad9797bbec1266c9a4356aad8c77c1e1b8c61b7c54f0c1072aa"
];

function buildProfileSource(isFactory) {
  if (isFactory) {
    return [
      "// Copyright (c) 2026, youyoutech.",
      "// SPDX-License-Identifier: Apache-2.0",
      "export const FACTORY_BUILD = true;",
      "",
      "export function loadFactoryModule() {",
      '  return import("./factory-test.js");',
      "}",
      ""
    ].join("\n");
  }
  return [
    "// Copyright (c) 2026, youyoutech.",
    "// SPDX-License-Identifier: Apache-2.0",
    "export const FACTORY_BUILD = false;",
    "",
    "export function loadFactoryModule() {",
    "  return Promise.resolve(null);",
    "}",
    ""
  ].join("\n");
}

async function listFilesRecursive(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFilesRecursive(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export async function verifyBundleModuleDependencies(bundleDir) {
  const files = await listFilesRecursive(bundleDir);
  const visited = new Set();
  const missing = [];

  async function walk(filePath) {
    const abs = resolve(filePath);
    if (visited.has(abs)) return;
    visited.add(abs);
    if (!/\.(?:m?js)$/i.test(abs)) return;
    const text = await readFile(abs, "utf8");
    const importRe = /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)/g;
    for (const m of text.matchAll(importRe)) {
      const spec = m[1] ?? m[2];
      if (!spec) continue;
      const target = resolve(dirname(abs), spec);
      if (!files.some(f => resolve(f) === target)) {
        missing.push(`${relative(bundleDir, abs).replace(/\\/g, "/")} -> ${spec}`);
      } else {
        await walk(target);
      }
    }
  }

  const htmlPath = join(bundleDir, "index.html");
  if (files.some(f => resolve(f) === resolve(htmlPath))) {
    const htmlText = await readFile(htmlPath, "utf8");
    for (const m of htmlText.matchAll(/<script\b[^>]*\bsrc=["'](\.[^"']+)["']/gi)) {
      const target = resolve(bundleDir, m[1]);
      if (!files.some(f => resolve(f) === target)) {
        missing.push(`index.html -> ${m[1]}`);
      } else {
        await walk(target);
      }
    }
  }
  for (const f of files) {
    if (/\.(?:m?js)$/i.test(f)) await walk(f);
  }
  if (missing.length > 0) {
    throw new Error(`打包依赖校验失败，缺少相对模块: ${missing.join(", ")}`);
  }
  return files.length;
}

export async function verifyCustomerNoLeak(customerDir) {
  const files = await listFilesRecursive(customerDir);
  if (files.length === 0) {
    throw new Error(`客户版输出目录为空: ${customerDir}`);
  }
  for (const fullPath of files) {
    const rel = relative(customerDir, fullPath).replace(/\\/g, "/");
    if (/factory/i.test(rel) || /\.test\.m?js$/i.test(rel) || rel.startsWith("tests/") || rel.startsWith("scripts/")) {
      throw new Error(`Leak Guard 阻断：客户发布包存在禁止文件 ${rel}`);
    }
    const content = await readFile(fullPath, "utf8");
    for (const token of CUSTOMER_FORBIDDEN_PATTERNS) {
      if (content.includes(token)) {
        throw new Error(`Leak Guard 阻断：客户发布包文件 ${rel} 检出工厂特征串 "${token}"`);
      }
    }
  }
  return files.map(f => relative(customerDir, f).replace(/\\/g, "/")).sort();
}

export async function packRelease(target, options = {}) {
  if (target !== "factory" && target !== "customer" && target !== "customer-static") {
    throw new Error(`未知打包目标 "${target}"，仅支持 "factory"、"customer" 或 "customer-static"`);
  }
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const distRoot = options.distRoot ?? join(repoRoot, "dist");
  const isFactory = target === "factory";
  const isStatic = target === "customer-static";
  const outDirName = isFactory
    ? "ntn-pc-factory"
    : isStatic
      ? "ntn-pc-customer-static"
      : "ntn-pc-customer";
  const outDir = join(distRoot, outDirName);

  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, "src"), { recursive: true });

  const rootFiles = isStatic ? STATIC_ROOT_FILES : ROOT_RUNTIME_FILES;
  for (const rel of [...rootFiles, ...SRC_COMMON_FILES]) {
    const dest = join(outDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    if (rel.endsWith(".sh")) {
      const shText = (await readFile(join(repoRoot, rel), "utf8")).replace(/\r\n/g, "\n");
      await writeFile(dest, shText, "utf8");
      await chmod(dest, 0o755).catch(() => {});
    } else {
      await copyFile(join(repoRoot, rel), dest);
    }
  }

  let html = await readFile(join(repoRoot, "index.html"), "utf8");
  if (!isFactory) {
    html = html.replace(/^[ \t]*<span id="factoryEntrySlot" hidden><\/span>\r?\n/m, "");
  }
  await writeFile(join(outDir, "index.html"), html, "utf8");

  if (!isStatic) {
    const pkgRaw = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
    const releasePkg = {
      name: isFactory ? `${pkgRaw.name}-factory` : pkgRaw.name,
      version: pkgRaw.version,
      private: true,
      type: "module",
      scripts: {
        start: "node serve.mjs"
      }
    };
    await writeFile(join(outDir, "package.json"), `${JSON.stringify(releasePkg, null, 2)}\n`, "utf8");
  }

  if (isFactory) {
    await copyFile(join(repoRoot, "src", "build-profile.js"), join(outDir, "src", "build-profile.js"));
    await copyFile(
      join(repoRoot, "scripts", "provision-station-auth.mjs"),
      join(outDir, "provision-station-auth.mjs")
    );
    await copyFile(
      join(repoRoot, "scripts", "provision_station_auth.py"),
      join(outDir, "provision_station_auth.py")
    );
    await chmod(join(outDir, "provision_station_auth.py"), 0o755).catch(() => {});
    await copyFile(
      join(repoRoot, "setup-station-auth.bat"),
      join(outDir, "setup-station-auth.bat")
    );
    for (const rel of SRC_FACTORY_FILES) {
      const dest = join(outDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(repoRoot, rel), dest);
    }
  } else {
    await writeFile(join(outDir, "src", "build-profile.js"), buildProfileSource(false), "utf8");
  }

  let verifiedFiles;
  if (!isFactory) {
    verifiedFiles = await verifyCustomerNoLeak(outDir);
    if (isStatic) {
      for (const forbiddenRel of STATIC_FORBIDDEN_RUNTIME_FILES) {
        if (verifiedFiles.includes(forbiddenRel)) {
          throw new Error(`[Static Guard 阻断] HTTPS 静态发布包禁止包含本机服务或启动脚本: ${forbiddenRel}`);
        }
      }
    }
  } else {
    const files = await listFilesRecursive(outDir);
    verifiedFiles = files.map(f => relative(outDir, f).replace(/\\/g, "/")).sort();
  }
  await verifyBundleModuleDependencies(outDir);

  return { target, outDir, files: verifiedFiles };
}

async function main() {
  const arg = (process.argv[2] ?? "").trim().toLowerCase();
  const targets = arg === "all" ? ["factory", "customer", "customer-static"] : [arg];
  if (!arg || !targets.every(t => t === "factory" || t === "customer" || t === "customer-static")) {
    process.stderr.write("用法: node scripts/pack-release.mjs <factory|customer|customer-static|all>\n");
    process.exit(1);
  }
  for (const target of targets) {
    const result = await packRelease(target);
    process.stdout.write(`[pack:${result.target}] 输出完成 -> ${result.outDir} (${result.files.length} files)\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`${error.message ?? error}\n`);
    process.exit(1);
  });
}

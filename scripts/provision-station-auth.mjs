// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export async function provisionStationAuth(targetDir, password, options = {}) {
  const pwd = String(password ?? "");
  if (pwd.length < 6) {
    throw new Error("工位授权口令长度至少需 6 位字符");
  }
  const iterations = options.iterations ?? 100000;
  const salt = options.saltBytes ? Buffer.from(options.saltBytes) : randomBytes(16);
  const hash = pbkdf2Sync(Buffer.from(pwd, "utf8"), salt, iterations, 32, "sha256");
  const record = {
    saltHex: salt.toString("hex"),
    iterations,
    hashHex: hash.toString("hex"),
    idleTimeoutMs: options.idleTimeoutMs ?? 30 * 60_000,
    maxFailures: options.maxFailures ?? 5,
    lockoutMs: options.lockoutMs ?? 60_000
  };
  await mkdir(targetDir, { recursive: true });
  const filePath = join(targetDir, "station-auth.local.json");
  await writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return { filePath, record };
}

async function main() {
  const args = process.argv.slice(2);
  let dir = process.cwd();
  let password = process.env.NTN_STATION_PASSWORD ?? "";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--dir" && args[i + 1]) {
      dir = resolve(args[i + 1]);
      i += 1;
    } else if (args[i] === "--password" && args[i + 1]) {
      password = args[i + 1];
      i += 1;
    }
  }
  if (!password) {
    process.stderr.write("用法: node scripts/provision-station-auth.mjs --dir <工位目录> --password <工位口令>\n");
    process.exit(1);
  }
  const { filePath } = await provisionStationAuth(dir, password);
  process.stdout.write(`工位口令配置已写入 -> ${filePath}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    process.stderr.write(`${err.message ?? err}\n`);
    process.exit(1);
  });
}

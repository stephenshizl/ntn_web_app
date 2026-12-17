// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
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

function readMaskedLine(promptText) {
  return new Promise((resolveLine, rejectLine) => {
    process.stdout.write(promptText);
    const stdin = process.stdin;
    stdin.setEncoding("utf8");
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();

    let value = "";
    const cleanup = () => {
      stdin.removeListener("data", onData);
      try { stdin.setRawMode(wasRaw); } catch { /* ignore */ }
      stdin.pause();
    };
    const onData = chunk => {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolveLine(value);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          rejectLine(new Error("已取消设置工位口令"));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (ch >= " ") {
          value += ch;
          process.stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function promptInteractivePassword(targetDir) {
  const isRawTty = Boolean(process.stdin.isTTY && typeof process.stdin.setRawMode === "function");
  let lineReader = null;
  let lineIterator = null;
  if (!isRawTty) {
    lineReader = createInterface({ input: process.stdin, crlfDelay: Infinity });
    lineIterator = lineReader[Symbol.asyncIterator]();
  }
  const ask = async label => {
    if (isRawTty) return readMaskedLine(label);
    process.stdout.write(label);
    const next = await lineIterator.next();
    if (next.done) throw new Error("输入已结束，未获取到工位口令");
    return String(next.value ?? "");
  };

  process.stdout.write(`=== NTN 工厂测试工位口令设置 ===\n`);
  process.stdout.write(`目标工位目录: ${targetDir}\n\n`);
  try {
    for (;;) {
      const first = await ask("请输入工位授权口令（至少 6 位字符，Ctrl+C 取消）: ");
      if (first.length < 6) {
        process.stdout.write("口令长度不足 6 位，请重新输入。\n");
        continue;
      }
      const second = await ask("请再次输入工位授权口令确认: ");
      if (first !== second) {
        process.stdout.write("两次输入的口令不一致，请重新输入。\n");
        continue;
      }
      return first;
    }
  } finally {
    lineReader?.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  let dir = process.cwd();
  let password = process.env.NTN_STATION_PASSWORD ?? "";
  let interactive = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--dir" && args[i + 1]) {
      dir = resolve(args[i + 1]);
      i += 1;
    } else if (args[i] === "--password" && args[i + 1]) {
      password = args[i + 1];
      i += 1;
    } else if (args[i] === "--interactive" || args[i] === "-i") {
      interactive = true;
    }
  }
  if (!password) {
    if (interactive || process.stdin.isTTY) {
      password = await promptInteractivePassword(dir);
    } else {
      process.stderr.write("用法: node scripts/provision-station-auth.mjs --dir <工位目录> --password <工位口令>\n");
      process.exit(1);
    }
  }
  const { filePath } = await provisionStationAuth(dir, password);
  process.stdout.write(`\n工位口令配置已写入 -> ${filePath}\n`);
  process.stdout.write("现在可打开或刷新网页，点击「🔒 工厂测试」并输入刚才设置的口令解锁。\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    process.stderr.write(`${err.message ?? err}\n`);
    process.exit(1);
  });
}

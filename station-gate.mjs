// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const COOKIE_NAME = "ntn_station_sid";
const PROTECTED_PATHS = new Set(["/src/factory-test.js", "/src/factory-test.css"]);

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function readJsonBody(request, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on("data", chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, payload, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(`${JSON.stringify(payload)}\n`);
}

export function createStationGate(rootDir, options = {}) {
  const now = options.now ?? (() => Date.now());
  const authFile = options.authFile ?? join(rootDir, "station-auth.local.json");
  const sessions = new Map();
  let failedAttempts = 0;
  let lockedUntilMs = 0;

  async function loadVerifier() {
    try {
      const raw = JSON.parse(await readFile(authFile, "utf8"));
      if (
        typeof raw?.saltHex === "string" &&
        /^[0-9a-f]{32,64}$/i.test(raw.saltHex) &&
        typeof raw?.hashHex === "string" &&
        /^[0-9a-f]{64}$/i.test(raw.hashHex) &&
        Number.isInteger(raw?.iterations) &&
        raw.iterations >= 10000
      ) {
        return raw;
      }
      return null;
    } catch {
      return null;
    }
  }

  function checkSession(request, verifier) {
    const cookies = parseCookies(request.headers.cookie);
    const sid = cookies[COOKIE_NAME];
    if (!sid || !sessions.has(sid)) return null;
    const entry = sessions.get(sid);
    const idleLimit = Number(verifier?.idleTimeoutMs ?? 30 * 60_000);
    if (now() - entry.lastActiveMs >= idleLimit) {
      sessions.delete(sid);
      return null;
    }
    entry.lastActiveMs = now();
    return sid;
  }

  return {
    async handleRequest(request, response, pathname) {
      if (pathname === "/api/station-auth/status" && request.method === "GET") {
        const verifier = await loadVerifier();
        const sid = verifier ? checkSession(request, verifier) : null;
        const rem = Math.max(0, Math.ceil((lockedUntilMs - now()) / 1000));
        sendJson(response, 200, {
          provisioned: Boolean(verifier),
          authenticated: Boolean(sid),
          locked: rem > 0,
          remainingSeconds: rem
        });
        return true;
      }

      if (pathname === "/api/station-auth/login" && request.method === "POST") {
        const verifier = await loadVerifier();
        if (!verifier) {
          sendJson(response, 503, {
            ok: false,
            error: "STATION_NOT_PROVISIONED",
            message: "工位尚未配置授权口令，请先执行工位口令初始化脚本"
          });
          return true;
        }
        const maxFailures = Number(verifier.maxFailures ?? 5);
        const lockoutMs = Number(verifier.lockoutMs ?? 60_000);
        if (now() < lockedUntilMs) {
          sendJson(response, 429, {
            ok: false,
            locked: true,
            remainingSeconds: Math.max(1, Math.ceil((lockedUntilMs - now()) / 1000)),
            attemptsLeft: 0
          });
          return true;
        }
        let body;
        try {
          body = await readJsonBody(request);
        } catch {
          sendJson(response, 400, { ok: false, error: "BAD_JSON" });
          return true;
        }
        const password = typeof body?.password === "string" ? body.password : "";
        if (!password) {
          sendJson(response, 400, { ok: false, error: "EMPTY_PASSWORD" });
          return true;
        }
        const salt = Buffer.from(verifier.saltHex, "hex");
        const expected = Buffer.from(verifier.hashHex, "hex");
        const actual = pbkdf2Sync(Buffer.from(password, "utf8"), salt, verifier.iterations, 32, "sha256");
        if (actual.length === expected.length && timingSafeEqual(actual, expected)) {
          failedAttempts = 0;
          lockedUntilMs = 0;
          const sid = randomBytes(32).toString("hex");
          sessions.set(sid, { createdAtMs: now(), lastActiveMs: now() });
          sendJson(
            response,
            200,
            { ok: true, locked: false, remainingSeconds: 0 },
            { "Set-Cookie": `${COOKIE_NAME}=${sid}; HttpOnly; SameSite=Strict; Path=/` }
          );
          return true;
        }
        failedAttempts += 1;
        if (failedAttempts >= maxFailures) {
          lockedUntilMs = now() + lockoutMs;
          failedAttempts = 0;
          sendJson(response, 429, {
            ok: false,
            locked: true,
            remainingSeconds: Math.max(1, Math.ceil(lockoutMs / 1000)),
            attemptsLeft: 0
          });
          return true;
        }
        sendJson(response, 401, {
          ok: false,
          locked: false,
          remainingSeconds: 0,
          attemptsLeft: maxFailures - failedAttempts
        });
        return true;
      }

      if (pathname === "/api/station-auth/logout" && request.method === "POST") {
        const cookies = parseCookies(request.headers.cookie);
        const sid = cookies[COOKIE_NAME];
        if (sid) sessions.delete(sid);
        sendJson(
          response,
          200,
          { ok: true },
          { "Set-Cookie": `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` }
        );
        return true;
      }

      if (PROTECTED_PATHS.has(pathname)) {
        const verifier = await loadVerifier();
        const sid = verifier ? checkSession(request, verifier) : null;
        if (!sid) {
          sendJson(response, 403, {
            ok: false,
            error: verifier ? "AUTH_REQUIRED" : "STATION_NOT_PROVISIONED"
          });
          return true;
        }
      }

      return false;
    }
  };
}

// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import { RS232_BAUD_RATES } from "./protocol.js";

const CRC32_POLY = 0xedb88320;
export const BAUD_PROBE_IDLE_MS = 2500;
export const BAUD_PROBE_MAX_TOTAL_MS = 300000;
const UID_HEX24_RE = /^[0-9A-F]{24}$/i;

export function crc32IsoHdlc(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? ((crc >>> 1) ^ CRC32_POLY) >>> 0 : crc >>> 1;
    }
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

export function bytesToUpperHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0").toUpperCase();
  }
  return out;
}

export function invertHex(bytes) {
  const inv = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    inv[i] = bytes[i] ^ 0xff;
  }
  return bytesToUpperHex(inv);
}

export function buildLinkCheckPayload(seq, len = 128) {
  const offset = (seq - 1) & 0xff;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = (i + offset) & 0xff;
  }
  return bytes;
}

export function defaultFrameCountForBaud(baudRate) {
  return Number(baudRate) <= 19200 ? 4 : 8;
}

/**
 * Compute per-band duration using V1.2 formula:
 * upper wire bytes per AT+MCULINKCHK round-trip ~ 650 bytes (6500 bits in 8N1).
 */
export function computeBaudProbeTiming(baudRate, frameCount = defaultFrameCountForBaud(baudRate)) {
  const baud = Number(baudRate);
  const frames = Number(frameCount);
  if (!RS232_BAUD_RATES.includes(baud)) {
    throw new Error(`不支持的波特率：${baudRate}`);
  }
  if (!Number.isInteger(frames) || frames < 1 || frames > 256) {
    throw new Error(`无效校验帧数：${frameCount}`);
  }
  const wireMsUpper = Math.ceil((frames * 650 * 10 * 1000) / baud);
  const formulaMs = 4000 + Math.ceil(wireMsUpper * 1.5);
  const totalMs = Math.max(12000, formulaMs);
  if (totalMs > BAUD_PROBE_MAX_TOTAL_MS) {
    throw new Error(`档位 ${baud} bps 预计耗时 ${totalMs} ms 超过 MCU 总上限 ${BAUD_PROBE_MAX_TOTAL_MS} ms`);
  }
  return { baud, frames, wireMsUpper, formulaMs, idleMs: BAUD_PROBE_IDLE_MS, totalMs };
}

export function orderSweepBaudRates(runOrigEffective, customTargets = null) {
  const orig = Number(runOrigEffective);
  if (Array.isArray(customTargets) && customTargets.length > 0) {
    return [...new Set(customTargets.map(Number))];
  }
  return [orig, ...RS232_BAUD_RATES.filter(b => b !== orig)];
}

export function generateSessionId() {
  const value = Math.floor(Math.random() * 0xffffffff) >>> 0;
  return (value === 0 ? 0x12345678 : value).toString(16).toUpperCase().padStart(8, "0");
}

export function isValidBaselineIdentity(ver) {
  if (!ver || typeof ver !== "object") return false;
  if (typeof ver.uid !== "string" || !UID_HEX24_RE.test(ver.uid.trim())) return false;
  const hasBoot = Number.isInteger(ver.boot_id)
    ? ver.boot_id > 0
    : typeof ver.boot_id === "string" && ver.boot_id.trim().length > 0;
  if (!hasBoot) return false;
  return typeof ver.fw === "string" && ver.fw.trim().length > 0;
}

function sameIdentity(a, b) {
  if (!isValidBaselineIdentity(a) || !isValidBaselineIdentity(b)) return false;
  return a.uid.trim().toUpperCase() === b.uid.trim().toUpperCase()
    && String(a.boot_id).trim() === String(b.boot_id).trim()
    && a.fw.trim() === b.fw.trim();
}

function popcount8(v) {
  let x = v & 0xff;
  let c = 0;
  while (x !== 0) {
    c += x & 1;
    x >>>= 1;
  }
  return c;
}

function countDiffMetrics(expectedHex, actualHex) {
  let diffBytes = 0;
  let diffBits = 0;
  const len = Math.min(expectedHex.length, actualHex.length) >>> 1;
  for (let i = 0; i < len; i += 1) {
    const expByte = Number.parseInt(expectedHex.slice(i * 2, i * 2 + 2), 16);
    const actByte = Number.parseInt(actualHex.slice(i * 2, i * 2 + 2), 16);
    const xor = (expByte ^ actByte) & 0xff;
    if (xor !== 0) {
      diffBytes += 1;
      diffBits += popcount8(xor);
    }
  }
  return { comparableBytes: len, diffBytes, diffBits };
}

function validProbeAck(data, { expectedState, expectedSid, expectedOrigEff, expectedOrigSaved, expectedTarget }) {
  if (!data || typeof data !== "object") return false;
  if (Number(data.ver) !== 1) return false;
  if (data.state !== expectedState) return false;
  if (String(data.sid ?? "").toUpperCase() !== expectedSid) return false;
  if (expectedOrigEff !== undefined && Number(data.orig_eff) !== expectedOrigEff) return false;
  if (expectedOrigSaved !== undefined && data.orig_saved !== undefined && Number(data.orig_saved) !== expectedOrigSaved) return false;
  if (expectedTarget !== undefined && Number(data.target) !== expectedTarget) return false;
  return true;
}

function validNormalRestoreAck(data, expectedSid, expectedOrigEff) {
  if (!data || typeof data !== "object") return false;
  if (Number(data.ver) !== 1) return false;
  const ackSid = String(data.sid ?? "").toUpperCase();
  if (!ackSid || ackSid !== expectedSid) return false;
  if (data.state !== "RESTORING" && data.state !== "IDLE") return false;
  if (!Number.isInteger(data.baud) || Number(data.baud) !== expectedOrigEff) return false;
  return true;
}

/**
 * Execute Way-C RS232 baud-rate & link-data self-test across target baud rates.
 */
const ALLOWED_AT_URCS = new Set(["RDY", "BOOT", "NORMAL POWER DOWN", "ENTER DEEPSLEEP", "EXIT DEEPSLEEP"]);

/**
 * Strictly inspect raw AT response lines during self-test/pre-check/factory checks.
 * Rejects printable garbage (e.g. "XYZ"), stray prefixes/suffixes, duplicate OK/data,
 * replacement chars, and control bytes.
 */
export function inspectStrictAtLines(lines, expectedCommand, expectedPrefix) {
  if (!Array.isArray(lines)) {
    return { clean: true, noiseBytes: 0, reason: "" };
  }
  const cmdUpper = String(expectedCommand ?? "").trim().toUpperCase();
  const pfx = String(expectedPrefix ?? "").trim();
  const pfxKey = pfx ? `${pfx}:` : "";
  let prefixCount = 0;
  let okCount = 0;
  let noiseBytes = 0;
  const reasons = [];

  for (const raw of lines) {
    const s = String(raw ?? "");
    if (/[\uFFFD\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) {
      noiseBytes += Math.max(1, s.length);
      reasons.push("含非法控制符或替换符");
      continue;
    }
    const line = s.replace(/\r?\n$/, "").trim();
    if (!line) continue;
    if (cmdUpper && line.toUpperCase() === cmdUpper) continue;
    if (ALLOWED_AT_URCS.has(line.toUpperCase())) continue;
    if (line === "OK") {
      okCount += 1;
      if (okCount > 1) {
        noiseBytes += line.length;
        reasons.push("重复 OK 终止行");
      }
      continue;
    }
    if (pfxKey && line.startsWith(pfxKey)) {
      prefixCount += 1;
      if (prefixCount > 1) {
        noiseBytes += line.length;
        reasons.push(`重复 ${pfxKey} 应答行`);
      }
      continue;
    }
    noiseBytes += Math.max(1, line.length);
    reasons.push(`意外帧外内容: ${line.slice(0, 24)}`);
  }

  return {
    clean: noiseBytes === 0,
    noiseBytes,
    reason: reasons.length > 0 ? reasons[0] : ""
  };
}

function isNonNegInt(v) {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

export async function runBaudSelfTestSweep({
  execAt,
  reopenBaud,
  disconnectPort = null,
  getLinkCounters = null,
  ensureSafeChannel = null,
  allowLegacyAppOnly = false,
  runOrigEffective,
  baselineIdentity,
  baselineRs232 = null,
  capability,
  targetBauds = null,
  frameCountForBaud = defaultFrameCountForBaud,
  idleMs = BAUD_PROBE_IDLE_MS,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)),
  sidGenerator = generateSessionId,
  isCancelled = () => false,
  onBandUpdate = () => {}
}) {
  if (Number(capability?.baud_probe) !== 1 && capability?.baud_probe !== true) {
    return {
      supported: false,
      allPassed: false,
      reason: "当前 MCU 固件不支持多波特率链路自检",
      bands: []
    };
  }
  if (!allowLegacyAppOnly && capability?.rx_error_counters !== true) {
    return {
      supported: true,
      strictCountersSupported: false,
      allPassed: false,
      passedHighSpeed: [],
      reason: "当前 MCU 固件缺少 rx_error_counters 错误统计能力，严格自检未验证",
      bands: []
    };
  }
  const orig = Number(runOrigEffective);
  if (!RS232_BAUD_RATES.includes(orig)) {
    throw new Error(`基准波特率无效：${runOrigEffective}`);
  }
  if (!isValidBaselineIdentity(baselineIdentity)) {
    return {
      supported: true,
      allPassed: false,
      reason: "基准设备身份缺少 24 位 UID、启动标识或固件版本",
      bands: []
    };
  }
  if (!baselineRs232 || !Number.isInteger(baselineRs232.saved_baud) || typeof baselineRs232.persisted !== "boolean") {
    return {
      supported: true,
      allPassed: false,
      reason: "基准串口参数缺少 saved_baud 或 persisted 字段",
      bands: []
    };
  }

  const expectedSaved = Number(baselineRs232.saved_baud);
  const expectedPersisted = baselineRs232.persisted;

  const ordered = orderSweepBaudRates(orig, targetBauds);
  const bands = ordered.map(baud => {
    const plannedFrames = frameCountForBaud(baud);
    return {
      baud,
      isBaseline: baud === orig,
      status: "pending",
      plannedFrames,
      sentFrames: 0,
      validReplies: 0,
      crcPass: 0,
      crcFail: 0,
      seqErrors: 0,
      timeouts: 0,
      linkErrors: 0,
      lineErrors: 0,
      noiseBytes: 0,
      mcuRxErrors: 0,
      unknownFrames: 0,
      untriggeredFrames: plannedFrames,
      comparableBytes: 0,
      diffBytes: 0,
      diffBits: 0,
      stoppedEarly: false,
      cancelled: false,
      recoveryState: "NOT_NEEDED",
      framesOk: 0,
      framesTotal: plannedFrames,
      error: "",
      elapsedMs: 0
    };
  });

  const emitProgress = () => onBandUpdate(bands.map(item => ({ ...item })));
  emitProgress();

  let aborted = false;
  let abortReason = "";
  let finalVerifiedIdentity = baselineIdentity;
  const passedHighSpeed = [];

  const checkSafe = async () => {
    if (typeof ensureSafeChannel === "function") {
      await ensureSafeChannel();
    }
  };

  for (let idx = 0; idx < bands.length; idx += 1) {
    const band = bands[idx];
    if (aborted || isCancelled()) {
      band.status = "untested";
      band.error = isCancelled() ? "自检已人工取消" : (abortReason || "基准档失败或设备恢复异常");
      continue;
    }

    const sid = sidGenerator(idx, band.baud).toUpperCase();
    const countersBeforeBand = typeof getLinkCounters === "function" ? getLinkCounters() : null;
    const baseRecoverableErr = Number(countersBeforeBand?.recoverableErrors ?? 0);
    const baseNoiseBytes = Number(countersBeforeBand?.noiseBytes ?? 0);
    const timing = computeBaudProbeTiming(band.baud, band.plannedFrames);
    const started = Date.now();
    band.status = "running";
    emitProgress();

    let transactionInitiated = false;
    let mayHaveSwitched = false;
    let enterAckVerified = false;
    let portDetachedForRevert = false;
    let channelUnsafe = false;
    let bandCancelled = Boolean(isCancelled());
    let bandError = "";

    const checkStrictResponse = (res, cmd, pfx) => {
      if (!res) return;
      const reportedNoise = Number(res.unexpectedBytes ?? 0);
      if (Number.isFinite(reportedNoise) && reportedNoise > 0) {
        band.noiseBytes += reportedNoise;
      }
      const lineAudit = inspectStrictAtLines(res.rawLines ?? res.lines, cmd, pfx);
      if (!lineAudit.clean) {
        band.noiseBytes += lineAudit.noiseBytes;
        throw new Error(`检测到帧外异常内容 (${lineAudit.reason})`);
      }
    };

    try {
      await checkSafe();
      if (band.baud === orig) {
        transactionInitiated = true;
        const startCmd = `AT+MCUBAUDPROBE=START,${sid},${idleMs},${timing.totalMs}`;
        const startRes = await execAt(startCmd, "+MCUBAUDPROBE", 3000);
        if (!startRes.ok || !validProbeAck(startRes.data, {
          expectedState: "ACTIVE",
          expectedSid: sid,
          expectedOrigEff: orig,
          expectedOrigSaved: expectedSaved,
          expectedTarget: orig
        })) {
          throw new Error(startRes.errorCode === 6 ? "设备正忙，无法启动基线自检" : "基线自检启动应答无效或超时");
        }
        checkStrictResponse(startRes, startCmd, "+MCUBAUDPROBE");
        enterAckVerified = true;
      } else {
        transactionInitiated = true;
        mayHaveSwitched = true;
        const enterRes = await execAt(`AT+MCUBAUDPROBE=ENTER,${sid},${band.baud},${idleMs},${timing.totalMs}`, "+MCUBAUDPROBE", 3000);
        if (!enterRes.ok || !validProbeAck(enterRes.data, {
          expectedState: "SWITCHING",
          expectedSid: sid,
          expectedOrigEff: orig,
          expectedOrigSaved: expectedSaved,
          expectedTarget: band.baud
        })) {
          throw new Error(enterRes.errorCode === 6 ? "设备正忙，拒绝切换测试波特率" : "发起临时切速应答无效或超时");
        }
        enterAckVerified = true;
        await delay(80);
        await reopenBaud(band.baud);
        await delay(80);
      }

      for (let seq = 1; seq <= timing.frames; seq += 1) {
        if (isCancelled()) {
          bandCancelled = true;
          throw new Error("自检已人工取消");
        }
        await checkSafe();
        const payload = buildLinkCheckPayload(seq, 128);
        const expectedCrc = crc32IsoHdlc(payload);
        const expectedInv = invertHex(payload);
        const payloadHex = bytesToUpperHex(payload);
        const frameTimeout = band.baud <= 19200 ? 4000 : 2500;

        let chk;
        try {
          chk = await execAt(
            `AT+MCULINKCHK=${sid},${seq},${expectedCrc},${payloadHex}`,
            "+MCULINKCHK",
            frameTimeout
          );
        } catch (txErr) {
          if (txErr?.partialWrite || txErr?.resultUnknown) {
            band.sentFrames += 1;
            band.unknownFrames += 1;
            band.untriggeredFrames = Math.max(0, band.plannedFrames - band.sentFrames);
          }
          throw txErr;
        }
        if (chk?.preTxRejected) {
          throw new Error(chk?.message || `第 ${seq}/${timing.frames} 帧写前被拒绝`);
        }
        // Count only frames that entered the TX path (not pre-TX rejections)
        band.sentFrames += 1;
        band.untriggeredFrames = Math.max(0, band.plannedFrames - band.sentFrames);

        if (chk?.partialWrite || chk?.sendUnknown) {
          band.unknownFrames += 1;
          throw new Error(`第 ${seq}/${timing.frames} 帧部分写入或结果不明`);
        }
        if (!chk?.ok) {
          if (chk?.timeout) {
            band.timeouts += 1;
            throw new Error(`第 ${seq}/${timing.frames} 帧超时`);
          }
          band.linkErrors += 1;
          throw new Error(`第 ${seq}/${timing.frames} 帧命令失败 (code=${chk?.errorCode ?? "unknown"})`);
        }

        const d = chk.data;
        const sidMatch = Boolean(d && String(d.sid ?? "").toUpperCase() === sid);
        const seqMatch = Boolean(d && Number(d.seq) === seq);
        if (!sidMatch || !seqMatch) {
          band.seqErrors += 1;
          throw new Error(`第 ${seq}/${timing.frames} 帧 SID 或序号异常`);
        }

        const lenMatch = Number(d.len) === payload.length;
        const invValid = typeof d.inv === "string" && d.inv.length === payload.length * 2 && /^[0-9A-F]+$/i.test(d.inv);
        const crcMatch = d.ul_ok === true && String(d.rx_crc ?? "").toUpperCase() === expectedCrc;
        if (chk?.ok) {
          checkStrictResponse(chk, `AT+MCULINKCHK=${sid},${seq},${expectedCrc},${payloadHex}`, "+MCULINKCHK");
        }
        if (!allowLegacyAppOnly) {
          if (d.rx_diag_ok !== true || !isNonNegInt(d.rx_err)) {
            band.mcuRxErrors = Math.max(band.mcuRxErrors, 1);
            throw new Error(`第 ${seq}/${timing.frames} 帧 MCU 错误计数缺失或非法 (rx_diag_ok=${String(d.rx_diag_ok)}, rx_err=${String(d.rx_err)})`);
          }
        }
        const mcuRxErr = isNonNegInt(d.rx_err) ? d.rx_err : 0;
        if (mcuRxErr > 0) {
          band.mcuRxErrors = Math.max(band.mcuRxErrors, mcuRxErr);
          throw new Error(`第 ${seq}/${timing.frames} 帧检测到 MCU 硬件/DMA 接收错误 (rx_err=${mcuRxErr})`);
        }
        if (!crcMatch) {
          band.crcFail += 1;
          throw new Error(`第 ${seq}/${timing.frames} 帧上行校验失败 (ul_ok=${d.ul_ok})`);
        }
        band.crcPass += 1;

        if (!lenMatch || !invValid) {
          throw new Error(`第 ${seq}/${timing.frames} 帧响应长度或反码格式非法 (len=${d.len}, invLen=${typeof d.inv === "string" ? d.inv.length : 0})`);
        }

        const metrics = countDiffMetrics(expectedInv, d.inv.toUpperCase());
        band.comparableBytes += metrics.comparableBytes;
        band.diffBytes += metrics.diffBytes;
        band.diffBits += metrics.diffBits;

        if (metrics.diffBytes !== 0 || metrics.diffBits !== 0) {
          throw new Error(`第 ${seq}/${timing.frames} 帧下行反码误码 (${metrics.diffBytes}B / ${metrics.diffBits}bit)`);
        }

        band.validReplies += 1;
        band.framesOk = seq;
      }

      await checkSafe();
      const restoreRes = await execAt(`AT+MCUBAUDPROBE=RESTORE,${sid}`, "+MCUBAUDPROBE", 2500).catch(() => null);
      const restoreAckOk = validNormalRestoreAck(restoreRes?.data, sid, orig) && restoreRes?.ok === true;
      if (mayHaveSwitched) {
        if (restoreAckOk) {
          await delay(80);
          await reopenBaud(orig);
          await delay(80);
          mayHaveSwitched = false;
          await checkSafe();
          band.recoveryState = "RESTORED";
        } else {
          if (typeof disconnectPort === "function") {
            await disconnectPort(false).catch(() => {});
            portDetachedForRevert = true;
          }
          await delay(idleMs + 300);
          await reopenBaud(orig);
          await delay(80);
          portDetachedForRevert = false;
          mayHaveSwitched = false;
          band.recoveryState = "TIMEOUT_RECOVERED";
          bandError = "目标档退出应答无效或丢失";
          try {
            await checkSafe();
          } catch (safeErr) {
            channelUnsafe = true;
            band.recoveryState = "CHANNEL_UNSAFE";
            bandError = `${bandError}；通道安全条件失效: ${safeErr?.message ?? safeErr}`;
          }
        }
      } else {
        if (!restoreAckOk || restoreRes.data.state !== "IDLE") {
          await delay(idleMs + 300);
          band.recoveryState = "TIMEOUT_RECOVERED";
          bandError = "基线退出应答无效、丢失或状态非 IDLE";
        } else {
          band.recoveryState = "RESTORED";
        }
      }
    } catch (error) {
      bandError = error?.message ?? String(error);
      band.untriggeredFrames = Math.max(0, band.plannedFrames - band.sentFrames);
      band.stoppedEarly = band.sentFrames < band.plannedFrames;

      if (/模式|维护|未连接|unsafe|expired/i.test(bandError)) {
        channelUnsafe = true;
      }

      if (mayHaveSwitched) {
        let restoredByCmd = false;
        const mayTryRestoreAtTarget = enterAckVerified && !portDetachedForRevert && !channelUnsafe &&
          !/refused|rejected|open|没有可重开|before write/i.test(bandError);
        if (mayTryRestoreAtTarget) {
          try {
            await checkSafe();
            const rr = await execAt(`AT+MCUBAUDPROBE=RESTORE,${sid}`, "+MCUBAUDPROBE", 1200).catch(() => null);
            restoredByCmd = validNormalRestoreAck(rr?.data, sid, orig) && rr?.ok === true;
          } catch (innerErr) {
            restoredByCmd = false;
            if (/模式|维护|未连接|unsafe|expired/i.test(innerErr?.message ?? "")) {
              channelUnsafe = true;
            }
          }
        }
        try {
          if (!restoredByCmd) {
            if (typeof disconnectPort === "function") {
              await disconnectPort(false).catch(() => {});
              portDetachedForRevert = true;
            }
            await delay(idleMs + 300);
          } else {
            await delay(80);
          }
          await reopenBaud(orig);
          await delay(80);
          portDetachedForRevert = false;
          mayHaveSwitched = false;
          band.recoveryState = restoredByCmd ? "RESTORED" : "TIMEOUT_RECOVERED";
          try {
            await checkSafe();
          } catch (safeErr) {
            channelUnsafe = true;
            band.recoveryState = "CHANNEL_UNSAFE";
            bandError = `${bandError}；通道安全条件失效: ${safeErr?.message ?? safeErr}`;
          }
        } catch (reopenErr) {
          band.recoveryState = "RECOVERY_FAILED";
          bandError = `${bandError}；恢复原速 ${orig} 失败: ${reopenErr?.message ?? reopenErr}`;
          aborted = true;
          abortReason = bandError;
        }
        mayHaveSwitched = false;
      } else if (transactionInitiated && !channelUnsafe) {
        try {
          await checkSafe();
          const rr = await execAt(`AT+MCUBAUDPROBE=RESTORE,${sid}`, "+MCUBAUDPROBE", 1200).catch(() => null);
          if (!validNormalRestoreAck(rr?.data, sid, orig) || !rr?.ok) {
            await delay(idleMs + 300);
            band.recoveryState = "TIMEOUT_RECOVERED";
          } else {
            band.recoveryState = "RESTORED";
          }
        } catch {
          channelUnsafe = true;
          band.recoveryState = "CHANNEL_UNSAFE";
        }
      } else if (channelUnsafe) {
        band.recoveryState = "CHANNEL_UNSAFE";
      }
    }

    band.untriggeredFrames = Math.max(0, band.plannedFrames - band.sentFrames);
    if (band.sentFrames < band.plannedFrames && bandError) {
      band.stoppedEarly = true;
    }

    // Check channel safety before EACH post-band verification query
    let postQuerySafe = !channelUnsafe && band.recoveryState !== "RECOVERY_FAILED" && band.recoveryState !== "CHANNEL_UNSAFE";
    if (!postQuerySafe) {
      aborted = true;
      abortReason = bandError || "恢复或安全通道失效";
    } else {
      const execSafeQuery = async (cmd, prefix, ms) => {
        try {
          await checkSafe();
        } catch (safeErr) {
          const wrapped = new Error(`安全通道失效，停止后续诊断: ${safeErr?.message ?? safeErr}`);
          wrapped.isUnsafeChannel = true;
          throw wrapped;
        }
        const r = await execAt(cmd, prefix, ms);
        if (r?.ok) {
          const audit = inspectStrictAtLines(r.rawLines ?? r.lines, cmd, prefix);
          if (!audit.clean) {
            band.noiseBytes += audit.noiseBytes;
            const why = `恢复核验检测到帧外异常 (${audit.reason})`;
            bandError = bandError ? `${bandError}；${why}` : why;
          }
        }
        return r;
      };
      try {
        const probeQ = await execSafeQuery("AT+MCUBAUDPROBE?", "+MCUBAUDPROBE", 2000);
        const baudQ = await execSafeQuery("AT+MCURS232?", "+MCURS232", 2000);
        const verQ = await execSafeQuery("AT+MCUVER?", "+MCUVER", 2000);

        const verOk = Boolean(probeQ.ok && Number(probeQ.data?.ver) === 1);
        const stateIdle = Boolean(probeQ.ok && probeQ.data?.state === "IDLE");
        const curMatch = Boolean(probeQ.ok && Number.isInteger(probeQ.data?.cur) && Number(probeQ.data.cur) === orig);
        const probeErrClean = Boolean(probeQ.ok && probeQ.data?.err === "NONE");
        let mcuDiagValid = true;
        if (!allowLegacyAppOnly) {
          const rxErr = probeQ.data?.rx_err;
          const baseErr = probeQ.data?.base_rx_err;
          const dmaOvf = probeQ.data?.dma_ovf;
          const dmaErr = probeQ.data?.dma_err;
          const rxEpoch = probeQ.data?.rx_epoch;
          const hasEpoch = rxEpoch === undefined ? false : isNonNegInt(rxEpoch);
          const hasDmaFields = dmaOvf === undefined ? false : (isNonNegInt(dmaOvf) && isNonNegInt(dmaErr));
          if (!probeQ.ok || probeQ.data?.rx_diag_ok !== true || !isNonNegInt(rxErr) || !isNonNegInt(baseErr) || rxErr < baseErr ||
              (hasEpoch === false && probeQ.data?.rx_epoch !== undefined) ||
              (hasDmaFields === false && (probeQ.data?.dma_ovf !== undefined || probeQ.data?.dma_err !== undefined))) {
            mcuDiagValid = false;
            band.mcuRxErrors = Math.max(band.mcuRxErrors, 1);
            const whyDiag = `MCU 错误计数缺失、无效或倒退 (rx_diag_ok=${String(probeQ.data?.rx_diag_ok)}, rx_err=${String(rxErr)}, base=${String(baseErr)})`;
            bandError = bandError ? `${bandError}；${whyDiag}` : whyDiag;
          } else {
            /* dma_ovf, dma_err and rx_epoch are cumulative lifetime counters on MCU.
             * Preserve them for diagnostics and judge this transaction strictly by delta. */
            band.mcuHistDiag = {
              rx_ore: isNonNegInt(probeQ.data?.rx_ore) ? probeQ.data.rx_ore : null,
              dma_ovf: hasDmaFields ? dmaOvf : null,
              dma_err: hasDmaFields ? dmaErr : null,
              rx_epoch: hasEpoch ? rxEpoch : null,
              rx_err: rxErr,
              base_rx_err: baseErr
            };
            const delta = rxErr - baseErr;
            if (delta > 0) {
              band.mcuRxErrors = Math.max(band.mcuRxErrors, delta);
              const whyErr = `MCU 硬件/DMA 接收错误计数增加 (${delta})`;
              bandError = bandError ? `${bandError}；${whyErr}` : whyErr;
            }
          }
        } else if (probeQ.ok && isNonNegInt(probeQ.data?.rx_err) && isNonNegInt(probeQ.data?.base_rx_err) && probeQ.data.rx_err > probeQ.data.base_rx_err) {
          const delta = probeQ.data.rx_err - probeQ.data.base_rx_err;
          band.mcuRxErrors = Math.max(band.mcuRxErrors, delta);
          const whyErr = `MCU 硬件/DMA 接收错误计数增加 (${delta})`;
          bandError = bandError ? `${bandError}；${whyErr}` : whyErr;
        }
        const baudRestored = Boolean(baudQ.ok && Number(baudQ.data?.effective_baud) === orig);
        const savedMatch = Boolean(baudQ.ok && Number(baudQ.data?.saved_baud) === expectedSaved);
        const persistMatch = Boolean(baudQ.ok && baudQ.data?.persisted === expectedPersisted);
        const idOk = Boolean(verQ.ok && sameIdentity(baselineIdentity, verQ.data));
        if (idOk && verQ?.data) {
          finalVerifiedIdentity = verQ.data;
        }

        if (!verOk || !stateIdle || !curMatch || !probeErrClean || !mcuDiagValid || !baudRestored || !savedMatch || !persistMatch || !idOk) {
          const reasons = [];
          if (!idOk) reasons.push("设备身份缺失/不匹配/发生复位");
          if (!baudRestored || !curMatch) reasons.push(`当前速率未回落至 ${orig} bps`);
          if (!savedMatch || !persistMatch) reasons.push("参数档或持久化状态发生变化");
          if (!verOk || !stateIdle) reasons.push(`自检状态或协议版本异常 (${probeQ.data?.state ?? "未知"})`);
          if (!probeErrClean) reasons.push(`MCU恢复异常标记 (${probeQ.data?.err ?? "未知"})`);
          const why = reasons.join("，");
          bandError = bandError ? `${bandError}；${why}` : why;
          if (!idOk || !baudRestored || !curMatch || !savedMatch || !persistMatch || !verOk || !stateIdle) {
            aborted = true;
            abortReason = why;
          }
          if (!stateIdle || !baudRestored || !curMatch) {
            band.recoveryState = "RECOVERY_FAILED";
          }
        }
      } catch (verifyErr) {
        if (verifyErr?.isUnsafeChannel || /模式|维护|未连接|unsafe|expired|安全通道失效/i.test(verifyErr?.message ?? "")) {
          const msg = verifyErr?.message ?? "安全通道失效";
          bandError = bandError ? `${bandError}；${msg}` : msg;
          band.recoveryState = "CHANNEL_UNSAFE";
          aborted = true;
          abortReason = msg;
        } else {
          const msg = `基准速率恢复核验失败: ${verifyErr?.message ?? verifyErr}`;
          bandError = bandError ? `${bandError}；${msg}` : msg;
          band.recoveryState = "RECOVERY_FAILED";
          aborted = true;
          abortReason = msg;
        }
      }
    }

    // Sample PC link counters AFTER the final 3 recovery/identity queries (fixes P0-02B).
    const countersAfterBand = typeof getLinkCounters === "function" ? getLinkCounters() : null;
    if (countersAfterBand) {
      const lineErrDelta = Math.max(0, Number(countersAfterBand.recoverableErrors ?? 0) - baseRecoverableErr);
      const noiseDelta = Math.max(0, Number(countersAfterBand.noiseBytes ?? 0) - baseNoiseBytes);
      band.lineErrors = Math.max(band.lineErrors, lineErrDelta);
      band.noiseBytes = Math.max(band.noiseBytes, noiseDelta);
      if (lineErrDelta > 0) {
        const whyLine = `检测到串口线路错误 (${lineErrDelta} 次)`;
        if (!bandError) bandError = whyLine;
      }
      if (noiseDelta > 0) {
        const whyNoise = `检测到帧外异常/乱码字节 (${noiseDelta} B)`;
        if (!bandError) bandError = whyNoise;
      }
    }

    if (isCancelled()) {
      bandCancelled = true;
    }
    band.cancelled = bandCancelled;
    if (bandCancelled && !/已人工取消/.test(bandError)) {
      bandError = bandError ? `${bandError}；自检已人工取消` : "自检已人工取消";
    }

    band.elapsedMs = Math.max(1, Date.now() - started);
    const cleanPass =
      !bandCancelled &&
      !bandError &&
      band.validReplies === band.plannedFrames &&
      band.crcPass === band.plannedFrames &&
      band.crcFail === 0 &&
      band.seqErrors === 0 &&
      band.timeouts === 0 &&
      band.linkErrors === 0 &&
      band.lineErrors === 0 &&
      band.noiseBytes === 0 &&
      band.mcuRxErrors === 0 &&
      band.unknownFrames === 0 &&
      band.diffBits === 0 &&
      band.recoveryState === "RESTORED";

    if (cleanPass) {
      band.status = "pass";
      if (band.baud >= 128000) passedHighSpeed.push(band.baud);
    } else {
      band.status = "fail";
      band.error = bandError || "链路校验或恢复状态未通过";
      if (band.isBaseline || bandCancelled) {
        aborted = true;
        abortReason = bandCancelled ? "自检已人工取消" : "基准档自检未通过";
      }
    }
    emitProgress();
  }

  const anyCancelled = Boolean(isCancelled()) || bands.some(b => b.cancelled);
  const allPassed = !anyCancelled && bands.length > 0 && bands.every(b => b.status === "pass");
  return {
    supported: true,
    allPassed,
    cancelled: anyCancelled,
    runOrigEffective: orig,
    finalIdentity: finalVerifiedIdentity,
    passedHighSpeed,
    bands
  };
}

// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import {
  BT_OTA_CHUNK_MAX,
  BT_OTA_OP,
  BT_OTA_STATE,
  bytesToHex,
  decodeHexBytes,
  encodeBtOtaBeginReq,
  encodeBtOtaCtrlReq,
  encodeBtOtaDataReq,
  encodeBtOtaStatusReq,
  extractPrefixedJson,
  formatBtOtaError,
  formatBtOtaState
} from "./ctrl2-codec.js";
import { hasCtrl2LocalOk } from "./bt-spp-client.js";
import { inspectMcuPackage } from "./mcu-ota.js";
import { extractReleaseApp } from "./release-hex.js";

const decoder = new TextDecoder();

export const BT_OTA_STATUS_TIMEOUT_MS = 10000;
export const BT_OTA_BEGIN_TIMEOUT_MS = 45000;
export const BT_OTA_DATA_TIMEOUT_MS = 12000;
export const BT_OTA_FINISH_TIMEOUT_MS = 45000;
export const BT_OTA_REBOOT_TIMEOUT_MS = 10000;

export function normalizeValidUid24(value) {
  const clean = String(value ?? "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (!/^[0-9A-F]{24}$/.test(clean) || /^0+$/.test(clean)) return "";
  return clean;
}

export async function queryDeviceUidViaLegacyAt(spp) {
  try {
    const verReply = await spp.sendLocal("AT+MCUVER?", { timeoutMs: 7000 });
    if (hasCtrl2LocalOk(verReply) && verReply.includes("+MCUVER:")) {
      const ver = extractPrefixedJson(verReply, "+MCUVER:");
      const uid = normalizeValidUid24(ver?.uid);
      if (uid) return uid;
    }
  } catch {
    // Fall through to AT+MCUBTIDENT?
  }
  try {
    const idReply = await spp.sendLocal("AT+MCUBTIDENT?", { timeoutMs: 7000 });
    if (hasCtrl2LocalOk(idReply) && idReply.includes("+MCUBTIDENT:")) {
      const ident = extractPrefixedJson(idReply, "+MCUBTIDENT:");
      const uid = normalizeValidUid24(ident?.uid);
      if (uid) return uid;
    }
  } catch {
    // Unable to read valid UID
  }
  return "";
}

export async function sha256Bytes(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("sha256Bytes expects Uint8Array");
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("当前浏览器环境缺少 Web Crypto SHA-256 支持（请通过 HTTPS 或本机 127.0.0.1 访问）");
  }
  const digest = await subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

export async function prepareBtMcuPackage(rawBytes, fileName = "") {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.length === 0) {
    throw new Error("MCU 固件文件为空");
  }
  const lower = String(fileName ?? "").trim().toLowerCase();
  const looksHex = lower.endsWith(".hex") || rawBytes[0] === 0x3a;
  const image = looksHex ? extractReleaseApp(decoder.decode(rawBytes)) : rawBytes;
  const info = inspectMcuPackage(image);
  const sha256 = await sha256Bytes(image);
  const buildBytes = decodeHexBytes(info.build);
  if (buildBytes.length !== 16) {
    throw new Error("MCU 固件包构建标识长度异常");
  }
  return {
    fileName: String(fileName ?? ""),
    sourceKind: looksHex ? "release_hex" : "signed_bin",
    image,
    size: image.length,
    layout: info.layout,
    bootAbi: info.bootAbi,
    build: info.build.toLowerCase(),
    buildBytes,
    sha256,
    sha256Hex: bytesToHex(sha256, "").toLowerCase()
  };
}

function makeDeviceOtaError(prefix, resp) {
  const err = new Error(`${prefix}：${formatBtOtaError(resp.error)}（设备状态：${formatBtOtaState(resp.state)}）`);
  err.otaError = resp.error;
  err.otaState = resp.state;
  err.resp = resp;
  return err;
}

export async function queryBtMcuOtaStatus(spp, { timeoutMs = BT_OTA_STATUS_TIMEOUT_MS } = {}) {
  const resp = await spp.sendOtaRequest(encodeBtOtaStatusReq(), {
    timeoutMs,
    label: "OTA_STATUS"
  });
  if (resp.op !== BT_OTA_OP.STATUS || !resp.ok || !resp.meta || typeof resp.meta !== "object") {
    throw makeDeviceOtaError("查询 MCU 蓝牙升级状态失败", resp);
  }
  return {
    ...resp,
    supported: Boolean(resp.meta.supported),
    storageReady: Boolean(resp.meta.storage_ready),
    confirmed: Boolean(resp.meta.confirmed),
    voltageOk: Boolean(resp.meta.voltage_ok),
    layout: Number(resp.meta.layout ?? 0),
    bootAbi: Number(resp.meta.boot_abi ?? 0),
    maxSize: Number(resp.meta.max_size ?? 0),
    chunkSize: Number(resp.meta.chunk_size ?? BT_OTA_CHUNK_MAX),
    lastError: Number(resp.meta.last_error ?? 0),
    build: String(resp.meta.build ?? "").trim().toLowerCase(),
    uid: String(resp.meta.uid ?? "").trim().toUpperCase()
  };
}

export async function abortBtMcuOtaSession(spp, sessionId = 0, { timeoutMs = BT_OTA_STATUS_TIMEOUT_MS } = {}) {
  const resp = await spp.sendOtaRequest(encodeBtOtaCtrlReq(BT_OTA_OP.ABORT, sessionId), {
    timeoutMs,
    label: "OTA_ABORT"
  });
  if (resp.op !== BT_OTA_OP.ABORT || !resp.ok) {
    throw makeDeviceOtaError("中止 MCU 蓝牙升级会话失败", resp);
  }
  return resp;
}

export async function runBtMcuOtaUpload({
  spp,
  pkg,
  onStage = () => {},
  onProgress = () => {},
  onBeforeReboot = () => {},
  shouldAbort = () => false,
  maxChunkRetries = 3
} = {}) {
  if (!spp || !spp.isConnected()) {
    throw new Error("蓝牙 SPP 尚未建立有效连接");
  }
  if (!pkg || !(pkg.image instanceof Uint8Array) || !(pkg.sha256 instanceof Uint8Array)) {
    throw new Error("请先选择并校验有效的 MCU 固件包 (.bin / .hex)");
  }

  onStage("status", "正在查询设备升级状态与安全前置条件…");
  const status = await queryBtMcuOtaStatus(spp);
  if (!status.supported) {
    throw new Error("当前 MCU 固件未启用蓝牙升级验签能力 (supported=false)");
  }
  if (!status.storageReady) {
    throw new Error("设备外部 Flash 下载分区未就绪，已阻止发起蓝牙升级");
  }
  if (!status.confirmed) {
    throw new Error("当前运行固件尚未确认，禁止发起新升级（请等待开机确认完成或回退后重试）");
  }
  if (!status.voltageOk) {
    throw new Error("设备供电电压低于安全门限，禁止发起蓝牙升级");
  }
  if (status.layout !== pkg.layout || status.bootAbi !== pkg.bootAbi) {
    throw new Error(
      `固件包与设备不匹配（设备 layout=${status.layout}/boot_abi=${status.bootAbi}，固件包 layout=${pkg.layout}/boot_abi=${pkg.bootAbi}）`
    );
  }
  if (status.maxSize > 0 && pkg.size > status.maxSize) {
    throw new Error(`固件包大小 ${pkg.size} B 超过设备下载槽上限 ${status.maxSize} B`);
  }
  if (status.state !== BT_OTA_STATE.IDLE && status.state !== BT_OTA_STATE.FAILED) {
    throw new Error(`设备当前已有未结束的升级会话（${formatBtOtaState(status.state)}），请先点击【中止/清理会话】后重试`);
  }

  let beforeUid = normalizeValidUid24(status.uid);
  if (!beforeUid) {
    beforeUid = await queryDeviceUidViaLegacyAt(spp);
  }
  if (!beforeUid) {
    throw new Error("未能读取到合法的 24 位十六进制设备 UID，已阻止发起升级以防重启后无法防串板核验");
  }

  const chunkSize = Math.max(64, Math.min(BT_OTA_CHUNK_MAX, Number(status.chunkSize) || BT_OTA_CHUNK_MAX));

  onStage("begin", "正在擦除外部 Flash 下载分区并建立升级会话…");
  const beginResp = await spp.sendOtaRequest(
    encodeBtOtaBeginReq({
      totalSize: pkg.size,
      sha256: pkg.sha256,
      buildId: pkg.buildBytes
    }),
    { timeoutMs: BT_OTA_BEGIN_TIMEOUT_MS, label: "OTA_BEGIN" }
  );
  if (beginResp.op !== BT_OTA_OP.BEGIN || !beginResp.ok || beginResp.state !== BT_OTA_STATE.RECEIVING || beginResp.sessionId === 0) {
    throw makeDeviceOtaError("启动 MCU 蓝牙升级失败", beginResp);
  }

  const sessionId = beginResp.sessionId;
  onStage("transfer", `会话 #${sessionId} 已建立，开始分片写入 (${chunkSize} B/帧)…`);
  onProgress(0, pkg.size, sessionId);

  let offset = 0;
  while (offset < pkg.size) {
    if (shouldAbort()) {
      try {
        await abortBtMcuOtaSession(spp, sessionId);
      } catch {
        // Best-effort abort before throwing cancellation.
      }
      const cancelErr = new Error("已按用户请求中止 MCU 蓝牙升级");
      cancelErr.cancelled = true;
      throw cancelErr;
    }
    const chunk = pkg.image.subarray(offset, Math.min(pkg.size, offset + chunkSize));
    const req = encodeBtOtaDataReq({ sessionId, offset, chunk });
    let resp = null;
    let attempt = 0;
    while (true) {
      try {
        resp = await spp.sendOtaRequest(req, {
          timeoutMs: BT_OTA_DATA_TIMEOUT_MS,
          label: `OTA_DATA@${offset}`
        });
        break;
      } catch (err) {
        if (err?.retryable && attempt < maxChunkRetries && spp.isConnected() && !shouldAbort()) {
          attempt += 1;
          onStage("transfer", `偏移 ${offset} B 响应超时，正在执行第 ${attempt}/${maxChunkRetries} 次幂等重传…`);
          continue;
        }
        throw err;
      }
    }
    if (resp.op !== BT_OTA_OP.DATA || !resp.ok) {
      throw makeDeviceOtaError(`写入分片 (offset=${offset}) 失败`, resp);
    }
    const expectedNext = offset + chunk.length;
    if (resp.nextOffset !== expectedNext) {
      throw new Error(`设备确认的写入偏移异常（期望 ${expectedNext}，返回 ${resp.nextOffset}）`);
    }
    offset = expectedNext;
    onProgress(offset, pkg.size, sessionId);
  }

  onStage("verify", "传输完成，设备正在执行全包 SHA-256、MCUboot ECDSA-P256 验签与试启动提交…");
  const finishResp = await spp.sendOtaRequest(encodeBtOtaCtrlReq(BT_OTA_OP.FINISH, sessionId), {
    timeoutMs: BT_OTA_FINISH_TIMEOUT_MS,
    label: "OTA_FINISH"
  });
  if (finishResp.op !== BT_OTA_OP.FINISH || !finishResp.ok || finishResp.state !== BT_OTA_STATE.READY_TO_REBOOT) {
    throw makeDeviceOtaError("设备验签或提交试启动失败", finishResp);
  }

  const verifyTarget = {
    sessionId,
    beforeUid,
    beforeBuild: status.build,
    expectedBuild: pkg.build,
    sha256Hex: pkg.sha256Hex,
    totalSize: pkg.size
  };
  /* Persist expected UID and Build ID BEFORE sending REBOOT so even if the reboot ACK
   * is lost when the MCU resets, post-reboot reconnect can still verify the exact board. */
  onBeforeReboot(verifyTarget);

  onStage("reboot", "MCUboot 验签与试启动提交通过，正在通知设备重启进入 BL2 换槽…");
  const rebootResp = await spp.sendOtaRequest(encodeBtOtaCtrlReq(BT_OTA_OP.REBOOT, sessionId), {
    timeoutMs: BT_OTA_REBOOT_TIMEOUT_MS,
    label: "OTA_REBOOT"
  });
  if (rebootResp.op !== BT_OTA_OP.REBOOT || !rebootResp.ok || rebootResp.state !== BT_OTA_STATE.REBOOTING) {
    throw makeDeviceOtaError("设备拒绝执行升级重启", rebootResp);
  }

  return verifyTarget;
}

export async function verifyBtMcuOtaAfterReboot({
  spp,
  expectedUid = "",
  expectedBuild,
  maxAttempts = 10,
  intervalMs = 1500,
  sleepFn = ms => new Promise(resolve => setTimeout(resolve, ms)),
  onPoll = () => {}
} = {}) {
  if (!spp || !spp.isConnected()) {
    throw new Error("请先重新连接升级后重启完成的蓝牙终端，再执行版本核验");
  }
  const targetBuild = String(expectedBuild ?? "").trim().toLowerCase();
  const targetUid = normalizeValidUid24(expectedUid);
  if (!targetBuild) {
    throw new Error("缺少期望的新固件构建标识 (expectedBuild)");
  }
  if (!targetUid) {
    return {
      ok: false,
      identityUnknown: true,
      wrongDevice: false,
      reverted: false,
      uid: "",
      build: "",
      confirmed: false,
      reason: "升级前缺少合法的 24 位十六进制期望 UID，无法确认当前重连的是同一块开发板"
    };
  }

  /* Use legacy-compatible AT+MCUVER? / AT+MCUBTIDENT? instead of requiring new 0x0B/0x0C STATUS,
   * so rollback to v1.0 or D firmware without BT OTA STATUS still cleanly identifies UID and build. */
  const actualUid = await queryDeviceUidViaLegacyAt(spp);
  if (!actualUid) {
    return {
      ok: false,
      identityUnknown: true,
      wrongDevice: false,
      reverted: false,
      uid: "",
      build: "",
      confirmed: false,
      reason: "未能从当前重连设备读取到合法的 24 位十六进制 UID，无法判定升级成功"
    };
  }
  if (actualUid !== targetUid) {
    return {
      ok: false,
      identityUnknown: false,
      wrongDevice: true,
      reverted: false,
      uid: actualUid,
      build: "",
      confirmed: false,
      reason: `重连设备 UID 不一致（升级前 ${targetUid}，当前 ${actualUid}），请确认连接的是同一块开发板`
    };
  }

  let latestBuild = "";
  let latestConfirmed = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const statReply = await spp.sendLocal("AT+MCUOTASTAT?", { timeoutMs: 7000 });
    if (!hasCtrl2LocalOk(statReply) || !statReply.includes("+MCUOTASTAT:")) {
      throw new Error(`AT+MCUOTASTAT? 查询失败：${String(statReply ?? "").trim()}`);
    }
    const stat = extractPrefixedJson(statReply, "+MCUOTASTAT:");
    latestBuild = String(stat.build ?? "").trim().toLowerCase();
    latestConfirmed = Boolean(stat.confirmed);
    onPoll({ attempt, maxAttempts, build: latestBuild, confirmed: latestConfirmed, uid: actualUid });
    if (latestBuild === targetBuild && latestConfirmed) {
      return {
        ok: true,
        identityUnknown: false,
        wrongDevice: false,
        reverted: false,
        uid: actualUid,
        build: latestBuild,
        confirmed: true,
        reason: "新固件运行且已自动确认 (confirmed=true)"
      };
    }
    if (latestBuild && latestBuild !== targetBuild && latestConfirmed) {
      return {
        ok: false,
        identityUnknown: false,
        wrongDevice: false,
        reverted: true,
        uid: actualUid,
        build: latestBuild,
        confirmed: true,
        reason: `设备已回退或仍运行旧版本（期望 ${targetBuild}，实际 ${latestBuild}，confirmed=true）`
      };
    }
    if (attempt < maxAttempts) {
      await sleepFn(intervalMs);
    }
  }

  return {
    ok: false,
    identityUnknown: false,
    wrongDevice: false,
    reverted: Boolean(latestBuild) && latestBuild !== targetBuild,
    uid: actualUid,
    build: latestBuild,
    confirmed: latestConfirmed,
    reason: latestBuild === targetBuild
      ? `新固件 ${latestBuild} 已启动，但在轮询窗口内尚未完成自动确认 (confirmed=false)，请稍后再次点击核验`
      : `核验未通过（期望 ${targetBuild}，实际 ${latestBuild || "未知"}，confirmed=${latestConfirmed}）`
  };
}

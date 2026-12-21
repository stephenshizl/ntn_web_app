// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import { decodeNupgFrame, encodeNupgFrame, NUPG_MAX_PAYLOAD } from "./ntn-upgrade-wire.js";
import { NTN_STATE, prepareNtnPackage } from "./ntn-upgrade.js";
import { hasCtrl2LocalOk } from "./bt-spp-client.js";
import { extractPrefixedJson } from "./ctrl2-codec.js";
import { normalizeValidUid24, queryDeviceUidViaLegacyAt } from "./bt-mcu-ota.js";

export const BT_NUPG_CMD = Object.freeze({
  HELLO: 0x01,
  BEGIN: 0x02,
  DATA: 0x05,
  FINISH: 0x07,
  ABORT: 0x08,
  INSTALL: 0x09,
  PROBE: 0x0a,
  REUSE: 0x0c
});

export const BT_NUPG_DATA_CHUNK = NUPG_MAX_PAYLOAD - 4; // 1020 bytes raw data per NUPG frame
export const BT_NUPG_PROFILE_E31_DSP = 0x23;

const NUPG_ERRORS = [
  "",
  "请求或缓存状态不匹配 (UPG_REQUEST=1)",
  "设备忙、非模式 0 或存在冲突升级/恢复任务 (UPG_BUSY=2)",
  "外部 NOR 或供电状态/主槽确认不允许写入 (UPG_STORAGE=3)",
  "缓存 SHA-256 或清单不匹配 (UPG_IMAGE=4)",
  "USART3 正被占用 (UPG_UART=5)",
  "ST1000 BootROM 握手失败 (UPG_ROM=6)",
  "ST1000 分区表不匹配 (UPG_LAYOUT=7)",
  "Flash 页读回超时 (UPG_READ=8)",
  "Flash 擦除失败 (UPG_ERASE=9)",
  "Flash 写入失败 (UPG_WRITE=10)",
  "Flash 读回内容不匹配 (UPG_COMPARE=11)",
  "AT+CGMR 未确认预期 NTN 版本 (UPG_START=12)",
  "分区表或 NV 备份校验失败 (UPG_BACKUP=13)",
  "固件版本与模组要求不匹配 (UPG_VERSION=14)",
  "MCU 内存不足 (UPG_NOMEM=15)"
];

export function formatNupgError(code) {
  return NUPG_ERRORS[code] || `NTN 升级错误 (code=${code})`;
}

export function formatNupgState(state) {
  switch (Number(state)) {
    case 0: return "空闲 (IDLE)";
    case 1: return "接收缓存中 (RECEIVING)";
    case 2: return "缓存校验就绪 (READY)";
    case 3: return "模组烧录中 (INSTALLING)";
    case 4: return "写入分区表 (TABLE)";
    case 5: return "重启核验版本中 (VERIFYING)";
    case 6: return "安装完成 (COMPLETE)";
    case 7: return "缓存失效 (INVALID)";
    default: return `状态 ${state}`;
  }
}

export function formatNupgPhase(phase) {
  switch (Number(phase)) {
    case 0: return "空闲";
    case 1: return "BootROM 探测";
    case 2: return "NOR 缓存/SHA-256 校验";
    case 3: return "写入 E31";
    case 4: return "写入 DSP";
    case 5: return "写入二级 Boot";
    case 6: return "写入 NV";
    case 7: return "更新分区表";
    case 8: return "重启核验 AT+CGMR";
    default: return `阶段 ${phase}`;
  }
}

export function parseNupgStatusPayload(frame) {
  if (!frame || !(frame.payload instanceof Uint8Array) || frame.payload.length !== 16) {
    throw new Error("NUPG 状态响应长度无效（期望 16 字节）");
  }
  const [state, busy, phase, error, profile, flags] = frame.payload;
  const view = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.length);
  return {
    type: frame.type,
    session: frame.session,
    sequence: frame.sequence,
    ok: frame.type === 0x80,
    state,
    busy: busy === 1,
    phase,
    error,
    profile,
    deflated: flags === 1,
    dataSeq: view.getUint16(6),
    done: view.getUint32(8),
    total: view.getUint32(12)
  };
}

function makeNupgDeviceError(code, status = null) {
  const err = new Error(formatNupgError(code));
  err.code = code;
  err.status = status;
  return err;
}

export async function prepareBtNtnPackage({ E31, DSP } = {}) {
  if (!E31 || !DSP) {
    throw new Error("首版蓝牙 NTN 升级需同时选择配套的同版本 E31 与 DSP 固件文件 (.bin)");
  }
  // Reuse official ntn-upgrade.js manifest/SHA-256 validator in raw uncompressed mode (profile=0x23).
  const pkg = await prepareNtnPackage({ E31, DSP }, 4, { compress: false });
  if (pkg.profile !== BT_NUPG_PROFILE_E31_DSP || pkg.compressed) {
    throw new Error(`蓝牙 NTN 首版仅支持原始未压缩 E31+DSP 组合 (profile=0x23)，当前 profile=0x${pkg.profile.toString(16)}`);
  }
  return {
    ...pkg,
    e31Name: E31.name || "E31.bin",
    dspName: DSP.name || "DSP.bin"
  };
}

export class BtNtnOtaSession {
  constructor(spp, {
    sessionId = 0,
    requestTimeoutMs = 15000,
    maxRetries = 3,
    pollIntervalMs = 600,
    sleepFn = ms => new Promise(resolve => setTimeout(resolve, ms))
  } = {}) {
    this.spp = spp;
    const rand = sessionId || (globalThis.crypto?.getRandomValues
      ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0]
      : ((Date.now() & 0x7fffffff) || 1));
    this.session = (rand >>> 0) || 1;
    this.sequence = 0;
    this.requestTimeoutMs = requestTimeoutMs;
    this.maxRetries = maxRetries;
    this.pollIntervalMs = pollIntervalMs;
    this.sleepFn = sleepFn;
    this.lastStatus = null;
  }

  async exchange(sequence, type, payload = new Uint8Array(0), { timeoutMs = this.requestTimeoutMs, label = "NUPG" } = {}) {
    if (!this.spp || !this.spp.isConnected()) {
      throw new Error("蓝牙 SPP 尚未建立有效连接");
    }
    const wire = encodeNupgFrame({
      type,
      session: this.session,
      sequence,
      payload
    });
    const attempts = type === BT_NUPG_CMD.ABORT ? 1 : (this.maxRetries + 1);
    let lastErr = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const { payload: respWire } = await this.spp.sendNtnOtaFrame(wire, {
          timeoutMs,
          label: `${label}#${sequence}`
        });
        const decoded = decodeNupgFrame(respWire);
        if (decoded.session !== this.session || decoded.sequence !== sequence) {
          throw new Error(`NUPG 响应会话或序号不匹配 (期望 ${this.session}/${sequence}，收到 ${decoded.session}/${decoded.sequence})`);
        }
        const status = parseNupgStatusPayload(decoded);
        this.lastStatus = status;
        if (decoded.type === 0x81) {
          throw makeNupgDeviceError(status.error, status);
        }
        if (decoded.type !== 0x80) {
          throw new Error(`收到未知 NUPG 响应类型 0x${decoded.type.toString(16)}`);
        }
        return status;
      } catch (err) {
        lastErr = err;
        if (err?.retryable && attempt + 1 < attempts && this.spp.isConnected()) {
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error("NTN 蓝牙升级请求失败");
  }

  request(type, payload, opts) {
    return this.exchange(++this.sequence, type, payload, opts);
  }

  helloStatus() {
    return this.request(BT_NUPG_CMD.HELLO, new Uint8Array(0), { label: "NUPG_HELLO" });
  }

  abort() {
    return this.request(BT_NUPG_CMD.ABORT, new Uint8Array(0), { label: "NUPG_ABORT" });
  }

  async waitJob(onProgress = () => {}, { maxWaitMs = 35 * 60 * 1000 } = {}) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      const status = await this.helloStatus();
      onProgress(status);
      if (!status.busy) {
        if (status.error !== 0) {
          throw makeNupgDeviceError(status.error, status);
        }
        return status;
      }
      await this.sleepFn(this.pollIntervalMs);
    }
    throw new Error("等待设备 NTN 后台任务完成超时，请重新查询状态");
  }

  async stagePackage(pkg, {
    allowReuse = true,
    onStage = () => {},
    onProgress = () => {},
    shouldAbort = () => false
  } = {}) {
    if (!pkg || !(pkg.image instanceof Uint8Array) || !(pkg.manifest instanceof Uint8Array)) {
      throw new Error("请先选择有效的 E31 + DSP 固件包");
    }

    onStage("hello", "正在建立 NTN 蓝牙升级会话并查询缓存状态…");
    const initStatus = await this.helloStatus();
    if (initStatus.busy) {
      throw new Error(`设备当前正在执行后台任务（${formatNupgPhase(initStatus.phase)}），请等待完成后再试`);
    }
    if (initStatus.state >= NTN_STATE.INSTALLING && initStatus.state <= NTN_STATE.VERIFYING) {
      throw new Error(`设备处于待恢复安装状态（${formatNupgState(initStatus.state)}），请勿重新上传，可直接执行恢复安装`);
    }

    if (allowReuse) {
      onStage("reuse", "正在核对设备 NOR 已有缓存是否与当前清单匹配…");
      const reusePayload = new Uint8Array(1 + pkg.manifest.length);
      reusePayload[0] = pkg.baseProfile;
      reusePayload.set(pkg.manifest, 1);
      try {
        const reuseAck = await this.request(BT_NUPG_CMD.REUSE, reusePayload, {
          timeoutMs: 15000,
          label: "NUPG_REUSE"
        });
        if (reuseAck.busy || reuseAck.state === NTN_STATE.READY) {
          onStage("hash", "命中同清单缓存，设备正在执行全量 SHA-256 读回校验…");
          const verified = await this.waitJob(st => onProgress(st));
          if (verified.state === NTN_STATE.READY) {
            onStage("ready", `缓存复用校验通过 (READY)，共 ${pkg.rawLength} B，等待人工确认安装。`);
            return { reused: true, status: verified };
          }
        }
      } catch (err) {
        // Code 4 (UPG_IMAGE) means cache mismatch -> fall through to full upload cleanly.
        // Low voltage (code 3) or busy (code 2) MUST abort immediately!
        if (err?.code !== 4) {
          throw err;
        }
      }
    }

    onStage("begin", "正在写入清单并准备 NOR 缓存区…");
    const beginPayload = new Uint8Array(1 + pkg.manifest.length);
    beginPayload[0] = pkg.profile;
    beginPayload.set(pkg.manifest, 1);
    await this.request(BT_NUPG_CMD.BEGIN, beginPayload, {
      timeoutMs: 25000,
      label: "NUPG_BEGIN"
    });

    const total = pkg.image.length;
    onStage("transfer", `开始上传 E31+DSP 原始镜像（共 ${total} B，1020 B/帧，单在途）…`);
    for (let offset = 0; offset < total; offset += BT_NUPG_DATA_CHUNK) {
      if (shouldAbort()) {
        try {
          await this.abort();
        } catch {
          // Best-effort abort.
        }
        const cancelErr = new Error("已按用户请求中止 NTN 固件上传");
        cancelErr.cancelled = true;
        throw cancelErr;
      }
      const part = pkg.image.subarray(offset, Math.min(total, offset + BT_NUPG_DATA_CHUNK));
      const payload = new Uint8Array(4 + part.length);
      new DataView(payload.buffer).setUint32(0, offset, false);
      payload.set(part, 4);
      const st = await this.request(BT_NUPG_CMD.DATA, payload, {
        timeoutMs: this.requestTimeoutMs,
        label: `NUPG_DATA@${offset}`
      });
      const expectedNext = offset + part.length;
      if (st.done !== expectedNext) {
        throw new Error(`设备确认的 NTN 缓存偏移异常（期望 ${expectedNext} B，实际 ${st.done} B）`);
      }
      onProgress(st);
    }

    onStage("hash", "上传完成，设备正在执行后台全量 SHA-256 读回校验…");
    await this.request(BT_NUPG_CMD.FINISH, new Uint8Array(0), {
      timeoutMs: 15000,
      label: "NUPG_FINISH"
    });
    const finalStatus = await this.waitJob(st => onProgress(st));
    if (finalStatus.state !== NTN_STATE.READY) {
      throw new Error(`缓存校验后未进入 READY 状态（当前 ${formatNupgState(finalStatus.state)}）`);
    }
    onStage("ready", `上传并校验完成 (READY)，共 ${total} B，请确认后点击【2. 确认安装到模组】。`);
    return { reused: false, status: finalStatus };
  }

  async install({ onStage = () => {}, onProgress = () => {}, onInstallSent = () => {}, onInstallAcked = () => {} } = {}) {
    if (this.sequence === 0) {
      onStage("hello", "正在建立 NTN 蓝牙升级会话 (HELLO seq=1)…");
      const st = await this.helloStatus();
      if (st.busy) {
        throw new Error(`设备当前正在执行后台任务（${formatNupgPhase(st.phase)}），请等待完成`);
      }
    }
    onStage("install", "正在通知 MCU 启动 ST1000 BootROM 烧录安装（安装启动后请勿断电）…");
    onInstallSent();
    await this.request(BT_NUPG_CMD.INSTALL, new Uint8Array(0), {
      timeoutMs: 20000,
      label: "NUPG_INSTALL"
    });
    onInstallAcked();
    const finalStatus = await this.waitJob(st => {
      onStage("installing", `模组烧录中：${formatNupgPhase(st.phase)}（${st.done} / ${st.total} B）…`);
      onProgress(st);
    });
    if (finalStatus.state !== NTN_STATE.COMPLETE || finalStatus.error !== 0) {
      throw new Error(
        `NTN 模组安装未完成（状态 ${formatNupgState(finalStatus.state)}，错误 ${formatNupgError(finalStatus.error)}）`
      );
    }
    return finalStatus;
  }
}

export async function verifyBtNtnAfterInstall({
  spp,
  expectedUid = "",
  expectedVersion = "",
  ntnStatus = null,
  installRequested = false
} = {}) {
  if (!spp || !spp.isConnected()) {
    throw new Error("请先连接蓝牙终端再核验 NTN 模组版本");
  }
  // 1. Verify local MCU AT communication is healthy and extract device 24-hex UID
  const verReply = await spp.sendLocal("AT+MCUVER?", { timeoutMs: 7000 });
  const localAtOk = hasCtrl2LocalOk(verReply);
  if (!localAtOk) {
    return {
      ok: false,
      localAtOk: false,
      actualUid: "",
      actualVersion: "",
      insufficientConditions: false,
      uidMismatch: false,
      notCompleted: false,
      reason: "MCU 本地 AT 通信复核未返回 OK"
    };
  }
  let actualUid = "";
  if (verReply.includes("+MCUVER:")) {
    try {
      actualUid = normalizeValidUid24(extractPrefixedJson(verReply, "+MCUVER:")?.uid);
    } catch {
      actualUid = "";
    }
  }
  if (!actualUid) {
    actualUid = await queryDeviceUidViaLegacyAt(spp);
  }

  // 2. Query NTN module AT+CGMR through CTRL2 0x03/0x04/0x07
  const ntnRes = await spp.sendNtn("AT+CGMR", { timeoutMs: 15000 });
  const raw = String(ntnRes?.fragments ?? "").trim();
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const versionLine = lines.find(l => l.toUpperCase() !== "OK" && !l.toUpperCase().startsWith("AT")) || "";
  if (!ntnRes?.ok) {
    return {
      ok: false,
      localAtOk: true,
      actualUid,
      actualVersion: versionLine,
      insufficientConditions: false,
      uidMismatch: false,
      notCompleted: false,
      reason: `查询 NTN 模组 AT+CGMR 失败（error=${ntnRes?.error ?? "?"}，返回：${raw || "空"}）`
    };
  }
  if (!versionLine) {
    return {
      ok: false,
      localAtOk: true,
      actualUid,
      actualVersion: "",
      insufficientConditions: false,
      uidMismatch: false,
      notCompleted: false,
      reason: "NTN 模组 AT+CGMR 未返回有效版本字符串，无法判定核验通过"
    };
  }

  const targetUid = normalizeValidUid24(expectedUid);
  const targetVer = String(expectedVersion ?? "").trim();
  const statusComplete = Boolean(
    ntnStatus && ntnStatus.state === NTN_STATE.COMPLETE && ntnStatus.error === 0 && !ntnStatus.busy
  );
  const hasInstall = Boolean(installRequested);

  // 3. Require current-task installRequested, target UID, target version, and live COMPLETE/error=0.
  if (!hasInstall || !targetUid || !targetVer || !statusComplete) {
    const missing = [];
    if (!hasInstall) missing.push("本次任务尚未发起安装（或安装被取消/拒绝）");
    if (!targetUid) missing.push("升级前记录的 24 位目标板 UID");
    if (!targetVer) missing.push("目标 NTN 固件版本");
    if (!statusComplete) {
      missing.push(
        ntnStatus
          ? `设备当前安装状态未达 COMPLETE(error=0)（当前 ${formatNupgState(ntnStatus.state)}，busy=${ntnStatus.busy ? "是" : "否"}，err=${ntnStatus.error}）`
          : "设备实时 COMPLETE(error=0) 安装状态"
      );
    }
    return {
      ok: false,
      localAtOk: true,
      actualUid,
      actualVersion: versionLine,
      insufficientConditions: true,
      installNotRequested: !hasInstall,
      uidMismatch: false,
      notCompleted: !statusComplete,
      reason:
        `核验条件不足，不能判定本次升级成功（缺少：${missing.join("、")}）。` +
        `当前独立查询结果：MCU AT=OK，UID=${actualUid || "缺失"}，AT+CGMR=${versionLine}`
    };
  }

  if (!actualUid) {
    return {
      ok: false,
      localAtOk: true,
      actualUid: "",
      actualVersion: versionLine,
      insufficientConditions: false,
      uidMismatch: true,
      notCompleted: false,
      reason: `当前设备未返回合法 24 位非零 UID，无法确认是否同一块目标板（AT+CGMR=${versionLine}）`
    };
  }
  if (actualUid !== targetUid) {
    return {
      ok: false,
      localAtOk: true,
      actualUid,
      actualVersion: versionLine,
      insufficientConditions: false,
      uidMismatch: true,
      notCompleted: false,
      reason:
        `设备身份不匹配（目标板 UID=${targetUid}，当前连接 UID=${actualUid}），` +
        `禁止将其他设备的模组版本（${versionLine}）判定为本次升级成功`
    };
  }
  if (!versionLine.toUpperCase().includes(targetVer.toUpperCase())) {
    return {
      ok: false,
      localAtOk: true,
      actualUid,
      actualVersion: versionLine,
      insufficientConditions: false,
      uidMismatch: false,
      notCompleted: false,
      reason: `NTN 模组版本不匹配（期望包含 ${targetVer}，实际返回：${versionLine}）`
    };
  }
  return {
    ok: true,
    localAtOk: true,
    actualUid,
    actualVersion: versionLine,
    insufficientConditions: false,
    uidMismatch: false,
    notCompleted: false,
    reason: `NTN 模组升级核验通过！同板 UID=${actualUid}，COMPLETE(error=0)，AT+CGMR=${versionLine}`
  };
}

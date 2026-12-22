// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import {
  CTRL2_MAX_PAYLOAD,
  CTRL2_RAW_MAX_PAYLOAD,
  CTRL2_TYPE,
  Ctrl2Decoder,
  ctrl2TypeName,
  decodeBtOtaResp,
  decodeCtrl2RawAck,
  encodeCtrl2Frame,
  extractPrefixedJson,
  normalizeAtCommand
} from "./ctrl2-codec.js";
import { detectBrowserPlatform } from "./serial-client.js";

export const STANDARD_SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";
export const SPP_HANDSHAKE_TIMEOUT_MS = 8000;
export const SPP_LOCAL_TIMEOUT_MS = 7000;
export const SPP_RAW_TIMEOUT_MS = 7000;
export const SPP_OTA_TIMEOUT_MS = 15000;
export const SPP_NTN_TIMEOUT_MS = 65000;
export const NTN_FRAGMENT_CHAR_CAP = 8192;

const encoder = new TextEncoder();

export function isStandardSppServiceId(serviceId) {
  if (serviceId === undefined || serviceId === null) return false;
  if (typeof serviceId === "number") {
    return serviceId === 0x1101;
  }
  const normalized = String(serviceId).trim().toLowerCase();
  return (
    normalized === STANDARD_SPP_UUID ||
    normalized === "0x1101" ||
    normalized === "1101" ||
    normalized === "00001101"
  );
}

export function classifySerialPortInfo(info = {}) {
  const safeInfo = info ?? {};
  const hasUsbIds = safeInfo.usbVendorId !== undefined || safeInfo.usbProductId !== undefined;
  if (hasUsbIds) {
    return {
      kind: "wired_usb",
      usbVendorId: safeInfo.usbVendorId,
      usbProductId: safeInfo.usbProductId
    };
  }
  if (safeInfo.bluetoothServiceClassId !== undefined && safeInfo.bluetoothServiceClassId !== null) {
    const rawId = String(safeInfo.bluetoothServiceClassId).toLowerCase();
    if (isStandardSppServiceId(safeInfo.bluetoothServiceClassId)) {
      return {
        kind: "bluetooth_spp",
        bluetoothServiceClassId: rawId
      };
    }
    return {
      kind: "bluetooth_non_spp",
      bluetoothServiceClassId: rawId
    };
  }
  return { kind: "untyped_com" };
}

export function hasCtrl2LocalOk(replyText) {
  const lines = String(replyText ?? "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  for (const line of lines) {
    if (
      line === "ERROR" ||
      line.startsWith("+MCUERROR:") ||
      line.startsWith("+CME ERROR:") ||
      line.startsWith("+CMS ERROR:")
    ) {
      return false;
    }
  }
  return lines[lines.length - 1] === "OK";
}

function stageLabel(stage) {
  if (stage === "port_open") return "打开蓝牙串口 (port.open)";
  if (stage === "query_mcuver") return "查询 MCU 版本 (AT+MCUVER?)";
  if (stage === "query_mcubtident") return "查询终端蓝牙身份 (AT+MCUBTIDENT?)";
  return stage || "未知阶段";
}

function makeHandshakeError(message, code, stage) {
  const err = new Error(message);
  err.code = code;
  err.stage = stage;
  return err;
}

export class BtSppClient extends EventTarget {
  constructor({
    serialApi,
    nav,
    win,
    probeTimeoutMs = SPP_HANDSHAKE_TIMEOUT_MS,
    assertNoExternalConflict = null
  } = {}) {
    super();
    this.nav = nav !== undefined ? nav : (typeof navigator !== "undefined" ? navigator : null);
    this.win = win !== undefined ? win : (typeof window !== "undefined" ? window : null);
    this.serialApi = serialApi ?? (this.nav ? this.nav.serial : null);
    this.probeTimeoutMs = probeTimeoutMs;
    this.assertNoExternalConflict = assertNoExternalConflict;
    this.decoder = new Ctrl2Decoder();
    this.port = null;
    this.reader = null;
    this.readTask = null;
    this.closing = false;
    this.connected = false;
    this.selectingPort = false;
    this.handshaking = false;
    this.handshakeStage = "idle";
    this.epoch = 0;
    this.nextRequestId = 1;
    this.pendingLocal = null;
    this.pendingNtn = null;
    this.pendingRaw = null;
    this.pendingOta = null;
    this.pendingNtnOta = null;
    this.pendingNtnOtaMap = new Map();
    this._txBusy = false;
    this._txQueue = [];
    this.handshakeCancel = null;
    this.terminalIdentity = null;
    this.terminalVersion = null;
    this.portSummary = "";
    this.lastCleanupError = null;
    this._pendingCleanup = null;
    this.guardCounters = {
      preOpenBlocked: 0,
      openAttempts: 0,
      txBytes: 0
    };
  }

  getPlatform() {
    return detectBrowserPlatform(this.nav);
  }

  getGuardCounters() {
    return { ...this.guardCounters };
  }

  isSupported() {
    if (this.win && typeof this.win.isSecureContext === "boolean" && !this.win.isSecureContext) {
      return false;
    }
    return Boolean(this.serialApi && typeof this.serialApi.requestPort === "function");
  }

  isConnected() {
    return this.connected && !this.closing && this.port !== null;
  }

  isBusy() {
    return Boolean(
      this.selectingPort ||
      this.handshaking ||
      this.pendingLocal ||
      this.pendingNtn ||
      this.pendingRaw ||
      this.pendingOta ||
      this.pendingNtnOta ||
      this.pendingNtnOtaMap.size > 0
    );
  }

  allocateRequestId() {
    const id = this.nextRequestId;
    this.nextRequestId = id >= 0xffff ? 1 : id + 1;
    return id;
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  async validatePortBeforeOpen(port, { mode = "standard_spp", confirmUntypedPort } = {}) {
    if (!port || typeof port.open !== "function") {
      this.guardCounters.preOpenBlocked += 1;
      throw new Error("未选择有效的蓝牙串口设备");
    }
    const info = typeof port.getInfo === "function" ? port.getInfo() : {};
    const classified = classifySerialPortInfo(info);
    const platform = this.getPlatform();
    if (classified.kind === "wired_usb") {
      this.guardCounters.preOpenBlocked += 1;
      throw new Error(
        "检测到有线 USB 串口设备（含 USB VID/PID），已拦截蓝牙探测（0 字节发送）。有线串口请使用【有线串口配置台】，蓝牙连接请选择已配对经典蓝牙 SPP 终端。"
      );
    }
    if (classified.kind === "bluetooth_non_spp") {
      this.guardCounters.preOpenBlocked += 1;
      throw new Error(
        `所选蓝牙服务 (${classified.bluetoothServiceClassId}) 不是经典蓝牙 SPP 串口服务 (${STANDARD_SPP_UUID})，已拒绝打开（0 字节发送）。`
      );
    }
    if (classified.kind === "untyped_com") {
      if (mode === "standard_spp") {
        this.guardCounters.preOpenBlocked += 1;
        const winTail = platform === "windows" || platform === "unknown"
          ? "若需使用 Windows 蓝牙虚拟传出 COM 口，请改用“兼容模式：系统蓝牙传出 COM 口”。"
          : "请重新选择携带标准 SPP 服务标识的已配对蓝牙终端。";
        throw new Error(
          `标准 SPP 入口收到未携带蓝牙 SPP 服务标识的端口，已在打开前拒绝（0 字节发送）。${winTail}`
        );
      }
      if (typeof confirmUntypedPort !== "function") {
        this.guardCounters.preOpenBlocked += 1;
        throw new Error("端口未包含蓝牙服务标识，缺少操作员传出蓝牙映射确认，已取消连接（0 字节发送）。");
      }
      const confirmed = await confirmUntypedPort(info);
      if (!confirmed) {
        this.guardCounters.preOpenBlocked += 1;
        throw new Error("已取消连接未知类型的系统端口（0 字节发送）。");
      }
    }
    return classified;
  }

  async connectStandardSpp() {
    if (this.win && typeof this.win.isSecureContext === "boolean" && !this.win.isSecureContext) {
      const err = new Error("当前页面处于非安全上下文，浏览器已禁用经典蓝牙 Web Serial 接口。请通过受信任 HTTPS 地址或本机 http://127.0.0.1 打开页面。");
      err.name = "SecurityError";
      throw err;
    }
    const platform = this.getPlatform();
    if (!this.isSupported()) {
      throw new Error(
        platform === "android" || platform === "ios"
          ? "当前移动端浏览器不支持经典蓝牙 Web Serial。请使用 Android 稳定版 Chrome (138+) 通过 HTTPS 访问，或改用 Android 原生 App。"
          : "当前浏览器不支持 Web Serial，请使用稳定版桌面 Chrome 或 Edge (117+) 并通过本地安全源或 HTTPS 打开。"
      );
    }
    this.assertNoExternalConflict?.("经典蓝牙 SPP 连接");
    this.selectingPort = true;
    let port;
    let classified;
    try {
      try {
        port = await this.serialApi.requestPort({
          filters: [{ bluetoothServiceClassId: STANDARD_SPP_UUID }]
        });
      } catch (error) {
        if (error?.name === "TypeError") {
          throw new Error(
            platform === "windows" || platform === "unknown"
              ? "当前浏览器版本不支持按标准蓝牙 SPP 服务枚举。请升级至 Chrome/Edge 117 以上，或显式使用“兼容模式：系统蓝牙传出 COM 口”。"
              : "当前浏览器版本不支持按标准蓝牙 SPP 服务枚举。请升级至最新稳定版 Chrome 后重试（Android 亦可改用原生 App）。"
          );
        }
        if (error?.name === "SecurityError") {
          throw new Error(
            "浏览器或操作系统阻止了经典蓝牙串口访问权限。请检查网站权限及系统授予 Chrome 的蓝牙/附近设备权限后重试。"
          );
        }
        if (error?.name === "NotFoundError") {
          if (platform === "android") {
            throw new Error(
              "未选择蓝牙端口，或当前手机无已配对的匹配终端。请先在 Android「系统设置 → 蓝牙」中配对目标终端（如 NTN-Terminal-<IMEI>），并确认已授予 Chrome「附近的设备」权限后重试；若仍不可用请转用 Android 原生 App。"
            );
          }
          if (platform === "macos") {
            throw new Error(
              "未选择蓝牙端口，或当前系统无已配对的匹配终端。请先在 macOS「系统设置 → 蓝牙」中完成目标终端配对，并在「隐私与安全性 → 蓝牙」允许 Google Chrome 访问蓝牙后重试。"
            );
          }
          if (platform === "linux") {
            throw new Error(
              "未选择蓝牙端口，或当前系统无已配对的匹配终端。请先在 Ubuntu/Linux 系统蓝牙 (BlueZ) 中配对并信任目标终端，且确认使用官方原生版 Chrome（非受限 Snap 沙箱）后重试。"
            );
          }
          throw new Error(
            "未选择蓝牙端口，或当前系统无已配对的匹配终端。请先在系统蓝牙设置中完成目标终端配对（未配对的经典蓝牙无法被浏览器搜索），配对后重试；Windows 若已绑定虚拟串口亦可改用“兼容模式：系统蓝牙传出 COM 口”。"
          );
        }
        throw error;
      }
      this.assertNoExternalConflict?.("经典蓝牙 SPP 连接");
      classified = await this.validatePortBeforeOpen(port, { mode: "standard_spp" });
      this.assertNoExternalConflict?.("经典蓝牙 SPP 连接");
    } finally {
      this.selectingPort = false;
    }
    return this.openAndHandshake(port, { mode: "standard_spp", classified });
  }

  async connectCompatOutgoingCom({ confirmUntypedPort } = {}) {
    if (!this.isSupported()) {
      throw new Error("当前浏览器不支持 Web Serial，请使用桌面版 Chrome 或 Edge。");
    }
    this.assertNoExternalConflict?.("经典蓝牙兼容端口连接");
    this.selectingPort = true;
    let port;
    let classified;
    try {
      try {
        port = await this.serialApi.requestPort();
      } catch (error) {
        if (error?.name === "NotFoundError") {
          throw new Error(
            "未选择蓝牙传出 COM 口。若列表中没有蓝牙 COM 口，请先在 Windows「设置 → 蓝牙和其他设备」中配对目标终端，并在「更多蓝牙选项 → COM 端口」确认已分配传出 (Outgoing) 端口。"
          );
        }
        throw error;
      }
      this.assertNoExternalConflict?.("经典蓝牙兼容端口连接");
      classified = await this.validatePortBeforeOpen(port, {
        mode: "compat_com",
        confirmUntypedPort
      });
      this.assertNoExternalConflict?.("经典蓝牙兼容端口连接");
    } finally {
      this.selectingPort = false;
    }
    return this.openAndHandshake(port, { mode: "compat_com", classified });
  }

  cancelConnect() {
    if (this.handshakeCancel) {
      const cancel = this.handshakeCancel;
      this.handshakeCancel = null;
      cancel(makeHandshakeError(
        `已手动取消蓝牙 SPP 握手（取消阶段：${stageLabel(this.handshakeStage)}）。`,
        "HANDSHAKE_CANCELLED",
        this.handshakeStage
      ));
    }
  }

  async openAndHandshake(port, { mode = "standard_spp", classified: preClassified } = {}) {
    const classified = preClassified ?? await this.validatePortBeforeOpen(port, {
      mode,
      confirmUntypedPort: mode === "compat_com" ? async () => false : undefined
    });

    if (this.port || this.connected || this.handshaking) {
      await this.drainAndDisconnect("reconnecting");
    }
    const myEpoch = ++this.epoch;
    this.port = port;
    this.closing = false;
    this.connected = false;
    this.handshaking = true;
    this.handshakeStage = "port_open";
    this.decoder.reset();
    this.terminalIdentity = null;
    this.terminalVersion = null;
    this.portSummary = classified.kind === "bluetooth_spp"
      ? `SPP (${classified.bluetoothServiceClassId})`
      : "蓝牙传出虚拟串口 (兼容模式)";

    this.emit("state", {
      state: "handshaking",
      epoch: myEpoch,
      mode,
      stage: this.handshakeStage,
      portSummary: this.portSummary
    });

    const startedAt = Date.now();
    const deadlineMs = startedAt + this.probeTimeoutMs;
    let totalTimer = null;
    let openCompleted = false;

    const abortSignal = new Promise((_, reject) => {
      this.handshakeCancel = err => reject(err);
      totalTimer = setTimeout(() => {
        reject(makeHandshakeError(
          `蓝牙 SPP 握手总预算 (${this.probeTimeoutMs} ms) 超时，停滞阶段：${stageLabel(this.handshakeStage)}`,
          "HANDSHAKE_TIMEOUT",
          this.handshakeStage
        ));
      }, this.probeTimeoutMs);
    });
    // Prevent unhandled rejection if abortSignal fires after main flow already exited.
    abortSignal.catch(() => {});

    const raceWithHandshakeGuard = promise => Promise.race([promise, abortSignal]);
    const remainingBudgetMs = () => {
      const rem = deadlineMs - Date.now();
      if (rem <= 0) {
        throw makeHandshakeError(
          `蓝牙 SPP 握手总预算 (${this.probeTimeoutMs} ms) 已耗尽，停滞阶段：${stageLabel(this.handshakeStage)}`,
          "HANDSHAKE_TIMEOUT",
          this.handshakeStage
        );
      }
      return rem;
    };

    try {
      const attemptOpen = async () => {
        this.guardCounters.openAttempts += 1;
        const openPromise = port.open({
          baudRate: 115200,
          dataBits: 8,
          stopBits: 1,
          parity: "none",
          flowControl: "none",
          bufferSize: 4096
        });
        // If port.open resolves late after timeout/cancel/new-epoch, close the orphan port immediately with 0 writes.
        openPromise.then(
          () => {
            openCompleted = true;
            if (myEpoch !== this.epoch || (!this.handshaking && !this.connected) || this.port !== port) {
              try { void port.close(); } catch { /* ignore */ }
            }
          },
          () => {}
        );
        await raceWithHandshakeGuard(openPromise);
      };

      try {
        await attemptOpen();
      } catch (openErr) {
        const isTransientOpenErr =
          (openErr?.name === "NetworkError" || /Failed to open serial port/i.test(String(openErr?.message ?? ""))) &&
          openErr?.code !== "HANDSHAKE_TIMEOUT" &&
          openErr?.code !== "HANDSHAKE_CANCELLED" &&
          myEpoch === this.epoch &&
          !this.closing &&
          (deadlineMs - Date.now()) > 1200;
        if (!isTransientOpenErr) throw openErr;
        await raceWithHandshakeGuard(new Promise(resolve => setTimeout(resolve, 400)));
        if (myEpoch !== this.epoch || this.closing) throw openErr;
        await attemptOpen();
      }
      if (myEpoch !== this.epoch) {
        throw makeHandshakeError("连接会话已被新操作替代。", "EPOCH_SUPERSEDED", "port_open");
      }

      this.readTask = this.readLoop(myEpoch, port);

      this.handshakeStage = "query_mcuver";
      const verText = await raceWithHandshakeGuard(
        this.sendLocalInternal("AT+MCUVER?", {
          epoch: myEpoch,
          timeoutMs: remainingBudgetMs(),
          allowDuringHandshake: true
        })
      );

      if (myEpoch !== this.epoch) {
        throw makeHandshakeError("连接会话已被新操作替代。", "EPOCH_SUPERSEDED", "query_mcuver");
      }
      if (!hasCtrl2LocalOk(verText)) {
        throw makeHandshakeError("对端 AT+MCUVER? 未返回完整 OK 终态。", "INVALID_MCUVER", "query_mcuver");
      }
      const verJson = extractPrefixedJson(verText, "+MCUVER:");
      const fwVersion = typeof verJson?.fw === "string" ? verJson.fw.trim() : "";
      if (!fwVersion || Number(verJson?.ctrl) !== 2) {
        throw makeHandshakeError(
          "对端未返回有效的 CTRL2 v2 +MCUVER 响应（要求非空 fw 版本号且 ctrl=2）。",
          "INVALID_MCUVER",
          "query_mcuver"
        );
      }
      const normalizedVer = { ...verJson, fw: fwVersion };
      this.terminalVersion = normalizedVer;

      // Stage 3: Read terminal identity strictly within remaining total handshake budget.
      // Cancellation, disconnect, epoch change, or handshake timeout MUST abort cleanly;
      // only a deterministic device ERROR reply (legacy firmware without MCUBTIDENT) falls back to identity=null.
      this.handshakeStage = "query_mcubtident";
      let identJson = null;
      try {
        const identText = await raceWithHandshakeGuard(
          this.sendLocalInternal("AT+MCUBTIDENT?", {
            epoch: myEpoch,
            timeoutMs: remainingBudgetMs(),
            allowDuringHandshake: true
          })
        );
        if (hasCtrl2LocalOk(identText) && identText.includes("+MCUBTIDENT:")) {
          identJson = extractPrefixedJson(identText, "+MCUBTIDENT:");
        }
      } catch (identErr) {
        const errCode = identErr?.code ?? "";
        const errMsg = String(identErr?.message ?? identErr ?? "");
        if (
          myEpoch !== this.epoch ||
          errCode === "HANDSHAKE_CANCELLED" ||
          errCode === "HANDSHAKE_TIMEOUT" ||
          errCode === "EPOCH_SUPERSEDED" ||
          /超时|已断开|已关闭|取消/.test(errMsg)
        ) {
          throw identErr;
        }
        // Deterministic parse error on legacy firmware: proceed with identity = null.
      }

      if (myEpoch !== this.epoch) {
        throw makeHandshakeError("连接会话已被新操作替代。", "EPOCH_SUPERSEDED", "query_mcubtident");
      }

      clearTimeout(totalTimer);
      totalTimer = null;
      this.handshakeCancel = null;
      this.terminalIdentity = identJson;
      this.handshaking = false;
      this.handshakeStage = "connected";
      this.connected = true;
      const probeElapsedMs = Date.now() - startedAt;
      this.emit("state", {
        state: "connected",
        epoch: myEpoch,
        mode,
        portSummary: this.portSummary,
        probeElapsedMs,
        version: normalizedVer,
        identity: identJson
      });
      return {
        epoch: myEpoch,
        probeElapsedMs,
        version: normalizedVer,
        identity: identJson
      };
    } catch (error) {
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      const failedStage = error?.stage || this.handshakeStage;
      if (myEpoch === this.epoch) {
        this.handshakeCancel = null;
        this.handshakeStage = "idle";
        await this.closePortInternal(openCompleted ? port : null);
      } else if (openCompleted) {
        try { await port.close(); } catch { /* ignore */ }
      }
      const elapsedMs = Date.now() - startedAt;
      const rawMsg = String(error?.message ?? error ?? "");
      const rawName = String(error?.name ?? "Error");
      const platform = this.getPlatform();
      const isWindowsLike = platform === "windows" || platform === "unknown";
      const isPortOpenFailure = failedStage === "port_open" &&
        (rawName === "NetworkError" || rawName === "InvalidStateError" || /Failed to open serial port|already open/i.test(rawMsg));
      const detail = (error?.code === "HANDSHAKE_TIMEOUT" || /超时/.test(rawMsg))
        ? `蓝牙 SPP 握手在 ${elapsedMs} ms 内超时，未收到有效 CTRL2 终态应答（停滞阶段：${stageLabel(failedStage)}）。请检查：① 系统蓝牙是否已与目标终端配对；② 终端已上电且在有效距离内、未被其他手机或标签页占用；${isWindowsLike ? "③ 未误选 Windows 蓝牙“传入(Incoming)”端口或其他设备。" : "③ 若刚修改过蓝牙名称，请在系统蓝牙中取消配对后重新配对。"}`
        : isPortOpenFailure
          ? (mode === "standard_spp"
            ? (isWindowsLike
              ? `蓝牙标准 SPP 端口在打开阶段失败（可能因终端未就绪/超出距离、SPP 已被其他手机或标签页占用、Windows 已绑定虚拟 COM 口，或改名后配对缓存未刷新）。可确认设备在线后重试，或改用【兼容模式：系统蓝牙传出 COM 口】；若刚修改蓝牙名称，请在系统蓝牙设置中删除旧配对后重新配对。 [${rawName}: ${rawMsg}]`
              : `蓝牙标准 SPP 端口在打开阶段失败（可能因终端未上电或超出有效距离、SPP 已被其他设备/标签页占用、系统蓝牙权限受限，或改名后系统配对缓存未刷新）。请确认终端在线且未被其他设备连接，必要时在系统蓝牙中重新配对后再试（Android 若持续受阻可转用原生 App）。 [${rawName}: ${rawMsg}]`)
            : `蓝牙虚拟 COM 口在打开阶段失败（可能被其他程序/标签页占用、误选“传入(Incoming)”端口，或终端蓝牙未就绪）。请关闭占用程序，确认在 Windows「更多蓝牙选项 → COM 端口」中选择【传出(Outgoing)】端口后重试。 [${rawName}: ${rawMsg}]`)
          : rawMsg;
      const wrapped = new Error(detail);
      wrapped.code = error?.code;
      wrapped.stage = failedStage;
      if (myEpoch === this.epoch) {
        this.emit("state", { state: "disconnected", epoch: myEpoch, stage: failedStage, error: detail });
      }
      throw wrapped;
    }
  }

  async writeRawFrame(bytes, meta = {}, expectedEpoch = this.epoch) {
    if (this._txBusy) {
      await new Promise(resolve => this._txQueue.push(resolve));
    }
    this._txBusy = true;
    try {
      if (expectedEpoch !== this.epoch || !this.port?.writable || this.closing) {
        throw new Error("蓝牙 SPP 未就绪或已关闭");
      }
      const writer = this.port.writable.getWriter();
      try {
        await writer.write(bytes);
        this.guardCounters.txBytes += bytes?.byteLength ?? bytes?.length ?? 0;
        this.emit("frameTx", { bytes, ...meta });
      } finally {
        writer.releaseLock();
      }
    } finally {
      this._txBusy = false;
      const next = this._txQueue.shift();
      if (next) next();
    }
  }

  async sendLocal(command, { timeoutMs = SPP_LOCAL_TIMEOUT_MS } = {}) {
    if (!this.isConnected()) {
      throw new Error("蓝牙 SPP 尚未建立有效连接");
    }
    return this.sendLocalInternal(command, {
      epoch: this.epoch,
      timeoutMs,
      allowDuringHandshake: false
    });
  }

  async sendLocalInternal(command, { epoch, timeoutMs, allowDuringHandshake = false }) {
    if (epoch !== this.epoch || (!allowDuringHandshake && !this.isConnected())) {
      throw new Error("蓝牙 SPP 未连接");
    }
    if (this.pendingLocal) {
      throw new Error("上一条蓝牙本地指令仍在等待响应，请稍候");
    }
    const clean = normalizeAtCommand(command, { isLocal: true });
    const requestId = this.allocateRequestId();
    const payload = encoder.encode(`${clean}\r\n`);
    const frame = encodeCtrl2Frame(CTRL2_TYPE.LOCAL_REQUEST, requestId, payload);

    return new Promise((resolve, reject) => {
      const resetTimer = ms => {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (this.pendingLocal === entry) {
            this.pendingLocal = null;
          }
          reject(new Error(`蓝牙本地指令响应超时 (${clean})`));
        }, ms);
      };
      const entry = {
        epoch,
        requestId,
        command: clean,
        pendingAckText: null,
        timer: null,
        resetTimer,
        resolve: text => {
          if (entry.timer) clearTimeout(entry.timer);
          if (this.pendingLocal === entry) this.pendingLocal = null;
          resolve(text);
        },
        reject: err => {
          if (entry.timer) clearTimeout(entry.timer);
          if (this.pendingLocal === entry) this.pendingLocal = null;
          reject(err);
        }
      };
      this.pendingLocal = entry;
      resetTimer(timeoutMs);
      this.writeRawFrame(frame, {
        type: CTRL2_TYPE.LOCAL_REQUEST,
        typeName: "LOCAL_REQUEST",
        requestId,
        command: clean
      }, epoch).catch(err => entry.reject(err));
    });
  }

  async sendNtn(command, { timeoutMs = SPP_NTN_TIMEOUT_MS, onFragment } = {}) {
    if (!this.isConnected()) {
      throw new Error("蓝牙 SPP 尚未建立有效连接");
    }
    if (this.pendingNtn) {
      throw new Error("已有 NTN 模组 AT 事务在途，请等待完成后再发送");
    }
    const clean = normalizeAtCommand(command, { isLocal: false });
    if (clean.startsWith("AT+MCU")) {
      throw new Error("AT+MCU* 属于主控本地命令，请在 MCU 本地命令入口发送");
    }
    const myEpoch = this.epoch;
    const requestId = this.allocateRequestId();
    const payload = encoder.encode(`${clean}\r\n`);
    const frame = encodeCtrl2Frame(CTRL2_TYPE.NTN_REQUEST, requestId, payload);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingNtn === entry) {
          this.pendingNtn = null;
        }
        reject(new Error(`NTN 模组 AT 事务超时 (${clean})`));
      }, timeoutMs);

      const entry = {
        epoch: myEpoch,
        requestId,
        command: clean,
        fragments: "",
        onFragment,
        resolve: finalResult => {
          clearTimeout(timer);
          if (this.pendingNtn === entry) this.pendingNtn = null;
          resolve(finalResult);
        },
        reject: err => {
          clearTimeout(timer);
          if (this.pendingNtn === entry) this.pendingNtn = null;
          reject(err);
        }
      };
      this.pendingNtn = entry;
      this.writeRawFrame(frame, {
        type: CTRL2_TYPE.NTN_REQUEST,
        typeName: "NTN_REQUEST",
        requestId,
        command: clean
      }, myEpoch).catch(err => entry.reject(err));
    });
  }

  async sendRawData(payloadBytes, { timeoutMs = SPP_RAW_TIMEOUT_MS } = {}) {
    if (!this.isConnected()) {
      throw new Error("蓝牙 SPP 尚未建立有效连接");
    }
    if (this.pendingRaw) {
      throw new Error("上一包蓝牙业务数据仍在等待设备入队回执，请勿重复发送");
    }
    if (
      !(payloadBytes instanceof Uint8Array) ||
      payloadBytes.length < 1 ||
      payloadBytes.length > CTRL2_RAW_MAX_PAYLOAD
    ) {
      throw new Error(`单次蓝牙数传负载需为 1–${CTRL2_RAW_MAX_PAYLOAD} 字节`);
    }
    const myEpoch = this.epoch;
    const requestId = this.allocateRequestId();
    const sentLen = payloadBytes.length;
    const frame = encodeCtrl2Frame(CTRL2_TYPE.RAW_DATA_REQ, requestId, payloadBytes);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRaw === entry) {
          this.pendingRaw = null;
        }
        const err = new Error("发送结果未知（7 秒未收到设备入队回执），请查询状态核对队列，已禁止自动重发");
        err.code = "RAW_DATA_TIMEOUT_UNKNOWN";
        err.unknownResult = true;
        err.requestId = requestId;
        err.sentLen = sentLen;
        reject(err);
      }, timeoutMs);

      const entry = {
        epoch: myEpoch,
        requestId,
        sentLen,
        resolve: ack => {
          clearTimeout(timer);
          if (this.pendingRaw === entry) this.pendingRaw = null;
          resolve(ack);
        },
        reject: err => {
          clearTimeout(timer);
          if (this.pendingRaw === entry) this.pendingRaw = null;
          reject(err);
        }
      };
      this.pendingRaw = entry;
      this.writeRawFrame(frame, {
        type: CTRL2_TYPE.RAW_DATA_REQ,
        typeName: "RAW_DATA_REQ",
        requestId,
        command: `<RAW ${sentLen}B>`
      }, myEpoch).catch(err => entry.reject(err));
    });
  }

  async sendOtaRequest(payloadBytes, { timeoutMs = SPP_OTA_TIMEOUT_MS, label = "OTA" } = {}) {
    if (!this.isConnected()) {
      throw new Error("蓝牙 SPP 尚未建立有效连接");
    }
    if (this.pendingOta) {
      throw new Error("上一条蓝牙升级请求仍在等待设备响应，请勿并发发送");
    }
    if (
      !(payloadBytes instanceof Uint8Array) ||
      payloadBytes.length < 1 ||
      payloadBytes.length > CTRL2_MAX_PAYLOAD
    ) {
      throw new Error(`CTRL2 OTA_REQ 负载长度无效（${payloadBytes?.length ?? 0} B）`);
    }
    const myEpoch = this.epoch;
    const requestId = this.allocateRequestId();
    const frame = encodeCtrl2Frame(CTRL2_TYPE.OTA_REQ, requestId, payloadBytes);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingOta === entry) {
          this.pendingOta = null;
        }
        const err = new Error(`蓝牙升级请求 (${label}) 等待设备响应超时`);
        err.code = "OTA_TIMEOUT";
        err.retryable = true;
        err.requestId = requestId;
        reject(err);
      }, timeoutMs);

      const entry = {
        epoch: myEpoch,
        requestId,
        resolve: resp => {
          clearTimeout(timer);
          if (this.pendingOta === entry) this.pendingOta = null;
          resolve(resp);
        },
        reject: err => {
          clearTimeout(timer);
          if (this.pendingOta === entry) this.pendingOta = null;
          reject(err);
        }
      };
      this.pendingOta = entry;
      this.writeRawFrame(frame, {
        type: CTRL2_TYPE.OTA_REQ,
        typeName: "OTA_REQ",
        requestId,
        command: `<${label} ${payloadBytes.length}B>`
      }, myEpoch).catch(err => entry.reject(err));
    });
  }

  async sendNtnOtaFrame(nupgBytes, { timeoutMs = SPP_OTA_TIMEOUT_MS, label = "NTN_OTA", maxInFlight = 1 } = {}) {
    if (!this.isConnected()) {
      throw new Error("蓝牙 SPP 尚未建立有效连接");
    }
    const activeCount = (this.pendingNtnOta ? 1 : 0) + this.pendingNtnOtaMap.size;
    if (maxInFlight <= 1) {
      if (activeCount > 0) {
        throw new Error("上一条 NTN 蓝牙升级请求仍在等待设备响应，请勿并发发送");
      }
    } else if (this.pendingNtnOta || this.pendingNtnOtaMap.size >= maxInFlight) {
      throw new Error(`NTN 蓝牙升级在途窗口已满 (${activeCount}/${maxInFlight})`);
    }
    if (
      !(nupgBytes instanceof Uint8Array) ||
      nupgBytes.length < 22 ||
      nupgBytes.length > CTRL2_MAX_PAYLOAD
    ) {
      throw new Error(`CTRL2 NTN_OTA_REQ 负载长度无效（${nupgBytes?.length ?? 0} B）`);
    }
    const myEpoch = this.epoch;
    const requestId = this.allocateRequestId();
    const frame = encodeCtrl2Frame(CTRL2_TYPE.NTN_OTA_REQ, requestId, nupgBytes);

    return new Promise((resolve, reject) => {
      const clearEntry = () => {
        if (this.pendingNtnOta === entry) {
          this.pendingNtnOta = null;
        }
        if (this.pendingNtnOtaMap.get(requestId) === entry) {
          this.pendingNtnOtaMap.delete(requestId);
        }
      };

      const timer = setTimeout(() => {
        clearEntry();
        const err = new Error(`NTN 蓝牙升级请求 (${label}) 等待设备响应超时`);
        err.code = "NTN_OTA_TIMEOUT";
        err.retryable = true;
        err.requestId = requestId;
        reject(err);
      }, timeoutMs);

      const entry = {
        epoch: myEpoch,
        requestId,
        resolve: payload => {
          clearTimeout(timer);
          clearEntry();
          resolve({ payload, requestId });
        },
        reject: err => {
          clearTimeout(timer);
          clearEntry();
          reject(err);
        }
      };
      if (maxInFlight <= 1) {
        this.pendingNtnOta = entry;
      } else {
        this.pendingNtnOtaMap.set(requestId, entry);
      }
      this.writeRawFrame(frame, {
        type: CTRL2_TYPE.NTN_OTA_REQ,
        typeName: "NTN_OTA_REQ",
        requestId,
        command: `<${label} ${nupgBytes.length}B>`
      }, myEpoch).catch(err => entry.reject(err));
    });
  }

  handleIncomingChunk(epoch, chunk) {
    if (epoch !== this.epoch || this.closing) return;
    const frames = this.decoder.feed(chunk);
    for (const frame of frames) {
      this.handleDecodedFrame(epoch, frame);
    }
  }

  handleDecodedFrame(epoch, frame) {
    if (epoch !== this.epoch) return;
    const typeName = ctrl2TypeName(frame.type);
    this.emit("frameRx", { ...frame, typeName, epoch });

    if (frame.type === CTRL2_TYPE.LOCAL_PENDING) {
      if (this.pendingLocal && this.pendingLocal.epoch === epoch && this.pendingLocal.requestId === frame.requestId) {
        this.pendingLocal.pendingAckText = frame.text;
        this.pendingLocal.resetTimer(SPP_LOCAL_TIMEOUT_MS);
        this.emit("localPending", { requestId: frame.requestId, text: frame.text });
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_local_pending" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.LOCAL_FINAL) {
      if (this.pendingLocal && this.pendingLocal.epoch === epoch && this.pendingLocal.requestId === frame.requestId) {
        this.pendingLocal.resolve(frame.text);
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_local_final" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.NTN_FRAGMENT) {
      if (this.pendingNtn && this.pendingNtn.epoch === epoch && this.pendingNtn.requestId === frame.requestId) {
        const room = NTN_FRAGMENT_CHAR_CAP - this.pendingNtn.fragments.length;
        if (room > 0) {
          this.pendingNtn.fragments += frame.text.slice(0, room);
        }
        this.pendingNtn.onFragment?.(this.pendingNtn.fragments, frame.text);
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_ntn_fragment" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.NTN_FINAL) {
      if (this.pendingNtn && this.pendingNtn.epoch === epoch && this.pendingNtn.requestId === frame.requestId) {
        let parsed = { ok: false, error: 4 };
        try {
          const json = JSON.parse(frame.text);
          parsed = {
            ok: Boolean(json.ok),
            error: Number.isInteger(json.error) ? json.error : (json.ok ? 0 : 4)
          };
        } catch {
          // Keep default error=4 while preserving raw final text.
        }
        this.pendingNtn.resolve({
          ...parsed,
          requestId: frame.requestId,
          fragments: this.pendingNtn.fragments,
          finalText: frame.text
        });
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_ntn_final" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.RAW_DATA_ACK) {
      if (this.pendingRaw && this.pendingRaw.epoch === epoch && this.pendingRaw.requestId === frame.requestId) {
        try {
          const ack = decodeCtrl2RawAck(frame.payload, this.pendingRaw.sentLen);
          this.pendingRaw.resolve({
            ...ack,
            requestId: frame.requestId,
            sentLen: this.pendingRaw.sentLen
          });
        } catch (err) {
          err.code = "MALFORMED_RAW_ACK";
          err.unknownResult = true;
          this.pendingRaw.reject(err);
        }
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_raw_ack" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.OTA_RESP) {
      if (this.pendingOta && this.pendingOta.epoch === epoch && this.pendingOta.requestId === frame.requestId) {
        try {
          const resp = decodeBtOtaResp(frame.payload);
          this.pendingOta.resolve({
            ...resp,
            requestId: frame.requestId
          });
        } catch (err) {
          err.code = "MALFORMED_OTA_RESP";
          this.pendingOta.reject(err);
        }
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_ota_resp" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.NTN_OTA_RESP) {
      const queued = this.pendingNtnOtaMap.get(frame.requestId);
      if (queued && queued.epoch === epoch) {
        queued.resolve(frame.payload);
      } else if (this.pendingNtnOta && this.pendingNtnOta.epoch === epoch && this.pendingNtnOta.requestId === frame.requestId) {
        this.pendingNtnOta.resolve(frame.payload);
      } else {
        this.emit("lateFrame", { ...frame, typeName, reason: "unmatched_ntn_ota_resp" });
      }
      return;
    }

    if (frame.type === CTRL2_TYPE.NTN_ASYNC) {
      this.emit("ntnAsync", { text: frame.text, payload: frame.payload });
      return;
    }

    if (frame.type === CTRL2_TYPE.EVENT) {
      let eventJson = null;
      try {
        eventJson = JSON.parse(frame.text);
      } catch {
        // Emit raw event text even if JSON parsing fails.
      }
      this.emit("deviceEvent", { text: frame.text, data: eventJson });
    }
  }

  async readLoop(epoch, targetPort) {
    let localReader = null;
    let readError = null;
    try {
      while (!this.closing && epoch === this.epoch && targetPort?.readable) {
        localReader = targetPort.readable.getReader();
        if (epoch === this.epoch) {
          this.reader = localReader;
        }
        try {
          while (!this.closing && epoch === this.epoch) {
            const { value, done } = await localReader.read();
            if (done) break;
            if (value?.length) {
              this.handleIncomingChunk(epoch, value);
            }
          }
        } finally {
          try { localReader.releaseLock(); } catch { /* ignore */ }
          if (this.reader === localReader) {
            this.reader = null;
          }
        }
        break;
      }
    } catch (error) {
      readError = error;
      if (!this.closing && epoch === this.epoch) {
        this.emit("error", {
          stage: "read",
          name: String(error?.name ?? "Error"),
          message: String(error?.message ?? error),
          epoch
        });
      }
    } finally {
      if (!this.closing && epoch === this.epoch && (this.connected || this.handshaking)) {
        this.closing = true;
        this.connected = false;
        this.handshaking = false;
        this.handshakeStage = "idle";
        this.abortInFlight(new Error("蓝牙 SPP 连接已断开"));
        this.decoder.reset();
        // Close targetPort without awaiting this.readTask (avoiding self-deadlock).
        this._cleanupPortFromReadLoop(epoch, targetPort, readError).catch(() => {});
      }
    }
  }

  _cleanupPortFromReadLoop(epoch, targetPort, readError = null) {
    const run = async () => {
      let closeError = null;
      if (targetPort && typeof targetPort.close === "function") {
        try {
          await targetPort.close();
        } catch (err) {
          closeError = err;
        }
      }
      if (epoch !== this.epoch || this.port !== targetPort) {
        return;
      }
      this.closing = false;
      this.readTask = null;
      if (closeError) {
        this.lastCleanupError = {
          stage: "close",
          name: String(closeError?.name ?? "Error"),
          message: String(closeError?.message ?? closeError),
          epoch
        };
        this.emit("error", this.lastCleanupError);
        this.emit("state", {
          state: "disconnected",
          epoch,
          unexpected: true,
          cleanupFailed: true,
          error: this.lastCleanupError.message,
          readError: readError ? String(readError?.message ?? readError) : ""
        });
        throw closeError;
      }
      this.port = null;
      this.lastCleanupError = null;
      this.emit("state", {
        state: "disconnected",
        epoch,
        unexpected: true,
        readError: readError ? String(readError?.message ?? readError) : ""
      });
    };
    const promise = run();
    this._pendingCleanup = { epoch, port: targetPort, promise };
    promise.finally(() => {
      if (this._pendingCleanup?.promise === promise) {
        this._pendingCleanup = null;
      }
    }).catch(() => {});
    return promise;
  }

  abortInFlight(error) {
    if (this.handshakeCancel) {
      const cancel = this.handshakeCancel;
      this.handshakeCancel = null;
      cancel(error);
    }
    if (this.pendingLocal) {
      this.pendingLocal.reject(error);
    }
    if (this.pendingNtn) {
      this.pendingNtn.reject(error);
    }
    if (this.pendingRaw) {
      this.pendingRaw.reject(error);
    }
    if (this.pendingOta) {
      this.pendingOta.reject(error);
    }
    if (this.pendingNtnOta) {
      this.pendingNtnOta.reject(error);
    }
    if (this.pendingNtnOtaMap.size > 0) {
      for (const entry of [...this.pendingNtnOtaMap.values()]) {
        entry.reject(error);
      }
      this.pendingNtnOtaMap.clear();
    }
  }

  async closePortInternal(portToClose = this.port) {
    this.closing = true;
    this.handshaking = false;
    this.handshakeStage = "idle";
    this.connected = false;
    this.abortInFlight(new Error("蓝牙 SPP 会话已关闭"));
    if (this._pendingCleanup && this._pendingCleanup.port === portToClose) {
      try { await this._pendingCleanup.promise; } catch { /* will retry close below if still open */ }
    }
    if (this.reader) {
      try { await this.reader.cancel(); } catch { /* ignore */ }
    }
    if (this.readTask) {
      try { await this.readTask; } catch { /* ignore */ }
    }
    let closeError = null;
    if (portToClose && (portToClose.readable || portToClose.writable || this.lastCleanupError)) {
      try { await portToClose.close(); } catch (err) { closeError = err; }
    } else if (portToClose && typeof portToClose.close === "function") {
      try { await portToClose.close(); } catch { /* already closed */ }
    }
    if (closeError && (portToClose?.readable || portToClose?.writable)) {
      this.lastCleanupError = {
        stage: "close",
        name: String(closeError?.name ?? "Error"),
        message: String(closeError?.message ?? closeError),
        epoch: this.epoch
      };
      this.closing = false;
      this.readTask = null;
      this.decoder.reset();
      this.emit("error", this.lastCleanupError);
      throw closeError;
    }
    this.port = null;
    this.readTask = null;
    this.closing = false;
    this.lastCleanupError = null;
    this.decoder.reset();
  }

  async drainAndDisconnect(reason = "manual") {
    const prevEpoch = ++this.epoch;
    const activePort = this.port;
    await this.closePortInternal(activePort);
    this.terminalIdentity = null;
    this.terminalVersion = null;
    this.emit("state", { state: "disconnected", epoch: prevEpoch, reason });
  }
}

export const SERIAL_STATE = Object.freeze({
  DISCONNECTED: "disconnected",
  OPENING: "opening",
  CONNECTED: "connected",
  CLOSING: "closing",
  CLEANUP_FAILED: "cleanup_failed"
});

export function detectBrowserPlatform(nav = typeof navigator !== "undefined" ? navigator : null) {
  if (!nav || typeof nav !== "object") return "unknown";
  const uaDataPlatform = String(nav.userAgentData?.platform ?? "");
  const platformStr = String(nav.platform ?? "");
  const ua = String(nav.userAgent ?? "");
  const combined = `${uaDataPlatform} ${platformStr} ${ua}`;
  if (!combined.trim()) return "unknown";
  if (/android/i.test(combined)) return "android";
  if (/iphone|ipad|ipod/i.test(combined)) return "ios";
  if (/mac|darwin/i.test(combined)) return "macos";
  if (/win/i.test(combined)) return "windows";
  if (/linux|ubuntu|x11/i.test(combined)) return "linux";
  return "other";
}

export function detectRuntimeCapabilities({ win, nav } = {}) {
  const w = win !== undefined ? win : (typeof window !== "undefined" ? window : null);
  const n = nav !== undefined ? nav : (typeof navigator !== "undefined" ? navigator : null);
  const platform = detectBrowserPlatform(n);
  const secureContext = w && typeof w.isSecureContext === "boolean" ? w.isSecureContext : true;
  const origin = String(w?.location?.origin ?? "");
  const protocol = String(w?.location?.protocol ?? "");
  const hostname = String(w?.location?.hostname ?? "");
  const isLoopback =
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]";
  const isStaticRemoteHttps = protocol === "https:" && Boolean(hostname) && !isLoopback;

  const hasSerial = Boolean(
    n &&
    "serial" in n &&
    n.serial &&
    (typeof n.serial.requestPort === "function" || typeof n.serial.getPorts === "function")
  );
  const hasBluetooth = Boolean(
    n &&
    "bluetooth" in n &&
    n.bluetooth &&
    typeof n.bluetooth.requestDevice === "function"
  );
  const hasUsb = Boolean(
    n &&
    "usb" in n &&
    n.usb &&
    typeof n.usb.requestDevice === "function"
  );

  const isNonWindows =
    platform === "macos" ||
    platform === "linux" ||
    platform === "android" ||
    platform === "ios";

  return {
    platform,
    secureContext,
    origin,
    protocol,
    hostname,
    isLoopback,
    isStaticRemoteHttps,
    rawApis: {
      serial: hasSerial,
      bluetooth: hasBluetooth,
      usb: hasUsb
    },
    apis: {
      wiredSerial: secureContext && hasSerial,
      btSpp: secureContext && hasSerial,
      webBluetooth: secureContext && hasBluetooth,
      webUsb: secureContext && hasUsb
    },
    wiredSerialNote: platform === "android" ? "android_otg_dependent" : "standard",
    showWindowsCompatCom: !isNonWindows
  };
}

const RECOVERABLE_LINE_ERRORS = new Set([
  "FramingError",
  "BreakError",
  "ParityError",
  "BufferOverrunError"
]);

function makeSerialError(error, { stage = "unknown", sessionId = 0, baudRate = 0 } = {}) {
  const rawName = String(error?.rawName ?? error?.name ?? "Error");
  const rawMessage = String(error?.rawMessage ?? error?.message ?? error ?? "未知错误");
  const wrapped = new Error(rawMessage);
  wrapped.name = rawName;
  wrapped.stage = stage;
  wrapped.sessionId = sessionId;
  wrapped.baudRate = baudRate;
  wrapped.rawName = rawName;
  wrapped.rawMessage = rawMessage;
  if (error !== wrapped) wrapped.cause = error;
  return wrapped;
}

function withTimeout(promise, ms, timeoutMessage) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(promise);
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(timeoutMessage);
      err.name = "TimeoutError";
      reject(err);
    }, ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timer !== null) clearTimeout(timer);
    }),
    timeout
  ]);
}

function portAppearsOpen(port) {
  return Boolean(port && (port.readable || port.writable));
}

export class SerialClient extends EventTarget {
  constructor({ closeTimeoutMs = 3000, openTimeoutMs = 4000, writeTimeoutMs = 3000 } = {}) {
    super();
    this.closeTimeoutMs = closeTimeoutMs;
    this.openTimeoutMs = openTimeoutMs;
    this.writeTimeoutMs = writeTimeoutMs;
    this.port = null;
    this.reader = null;
    this.readTask = null;
    this.baudRate = 115200;
    this.connected = false;
    this.closing = false;
    this.state = SERIAL_STATE.DISCONNECTED;
    this.sessionId = 0;
    this.activeSession = null;
    this.lastCleanupError = null;
    this.lastActivityAt = 0;
    this.lineErrorRecovery = false;
    this.linkCounters = {
      rxBytes: 0,
      noiseBytes: 0,
      recoverableErrors: 0,
      framing: 0,
      parity: 0,
      breakErr: 0,
      overrun: 0
    };
    this.guardCounters = {
      preOpenBlocked: 0,
      openAttempts: 0,
      txBytes: 0
    };
    this.lastClassifiedPort = null;
    this._opChain = Promise.resolve();
  }

  setLineErrorRecovery(enabled) {
    this.lineErrorRecovery = Boolean(enabled);
  }

  get recoverableLineErrors() {
    return this.activeSession?.recoverableErrors ?? 0;
  }

  getLinkCounters() {
    return { ...this.linkCounters };
  }

  getGuardCounters() {
    return { ...this.guardCounters };
  }

  static detectEnvironment(opts = {}) {
    return detectRuntimeCapabilities(opts);
  }

  static isSupported(opts) {
    if (opts && (opts.win !== undefined || opts.nav !== undefined)) {
      return detectRuntimeCapabilities(opts).apis.wiredSerial;
    }
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      return false;
    }
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  static classifyPort(port) {
    const info = typeof port?.getInfo === "function" ? (port.getInfo() ?? {}) : {};
    if (info.bluetoothServiceClassId !== undefined && info.bluetoothServiceClassId !== null) {
      return {
        kind: "bluetooth",
        bluetoothServiceClassId: String(info.bluetoothServiceClassId),
        info
      };
    }
    if (info.usbVendorId !== undefined || info.usbProductId !== undefined) {
      return {
        kind: "usb",
        usbVendorId: info.usbVendorId,
        usbProductId: info.usbProductId,
        info
      };
    }
    return {
      kind: "untyped",
      info
    };
  }

  static isBluetoothPort(port) {
    return SerialClient.classifyPort(port).kind === "bluetooth";
  }

  static isExplicitUsbPort(port) {
    return SerialClient.classifyPort(port).kind === "usb";
  }

  static assertNotBluetoothPort(port) {
    if (SerialClient.isBluetoothPort(port)) {
      const err = makeSerialError(
        new Error("检测到经典蓝牙虚拟串口，有线配置台已拦截打开（0 字节发送）。蓝牙连接请切换至【蓝牙无线控制台】，有线连接请重新选择 USB 转 RS232 端口"),
        { stage: "classify" }
      );
      err.code = "BLUETOOTH_PORT_BLOCKED";
      throw err;
    }
  }

  async validateWiredPortBeforeOpen(port, { confirmUntypedPort, entry = "choose" } = {}) {
    if (!port || typeof port.open !== "function") {
      this.guardCounters.preOpenBlocked += 1;
      const err = makeSerialError(new Error("未获得有效的串口对象（0 字节发送）"), { stage: "classify" });
      err.code = "INVALID_PORT";
      throw err;
    }
    const classified = SerialClient.classifyPort(port);
    this.lastClassifiedPort = classified;
    if (classified.kind === "bluetooth") {
      this.guardCounters.preOpenBlocked += 1;
      SerialClient.assertNotBluetoothPort(port);
    }
    if (classified.kind === "usb") {
      return classified;
    }
    if (typeof confirmUntypedPort !== "function") {
      this.guardCounters.preOpenBlocked += 1;
      const err = makeSerialError(
        new Error("该端口缺少 USB VID/PID 硬件标识，未确认前拒绝自动作为有线串口打开（0 字节发送）；请使用选择并连接串口，明确选择目标端口并完成人工确认"),
        { stage: "classify" }
      );
      err.code = "UNTYPED_PORT_UNCONFIRMED";
      throw err;
    }
    const confirmed = Boolean(await confirmUntypedPort(classified.info, { entry, classified }));
    if (!confirmed) {
      this.guardCounters.preOpenBlocked += 1;
      const err = makeSerialError(
        new Error("已取消打开缺少 USB VID/PID 标识的未知类型端口（0 字节发送）；请明确选择目标端口"),
        { stage: "classify" }
      );
      err.code = "UNTYPED_PORT_DECLINED";
      throw err;
    }
    const confirmedResult = { ...classified, confirmedUntyped: true };
    this.lastClassifiedPort = confirmedResult;
    return confirmedResult;
  }

  hasLingeringResource() {
    return Boolean(
      this.activeSession ||
      this.state === SERIAL_STATE.CLOSING ||
      this.state === SERIAL_STATE.CLEANUP_FAILED ||
      portAppearsOpen(this.port)
    );
  }

  _enqueueOp(fn) {
    const next = this._opChain.then(fn, fn);
    this._opChain = next.then(() => {}, () => {});
    return next;
  }

  _assertSerialCallable(baudRate) {
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      const err = new Error("当前页面处于非安全上下文，浏览器已禁用串口接口。请改用受信任 HTTPS 或本机 http://127.0.0.1 地址打开");
      err.name = "SecurityError";
      throw makeSerialError(err, { stage: "env", baudRate: Number(baudRate) || 0 });
    }
    if (!SerialClient.isSupported()) {
      throw makeSerialError(new Error("当前浏览器不支持Web Serial"), { stage: "env", baudRate: Number(baudRate) || 0 });
    }
  }

  async chooseAndConnect(baudRate, { confirmUntypedPort } = {}) {
    this._assertSerialCallable(baudRate);
    let port;
    try {
      port = await navigator.serial.requestPort();
    } catch (error) {
      throw makeSerialError(error, { stage: "requestPort", baudRate: Number(baudRate) || 0 });
    }
    const classified = await this.validateWiredPortBeforeOpen(port, { confirmUntypedPort, entry: "choose" });
    await this.open(port, baudRate, { classified });
  }

  async connectAuthorized(baudRate, { confirmUntypedPort } = {}) {
    this._assertSerialCallable(baudRate);
    const ports = await navigator.serial.getPorts();
    if (ports.length === 0) {
      this.guardCounters.preOpenBlocked += 1;
      throw makeSerialError(
        new Error("尚未存在已授权串口记录；请使用选择并连接串口，明确选择目标端口"),
        { stage: "authorize", baudRate: Number(baudRate) || 0 }
      );
    }
    if (ports.length === 1) {
      const classified = await this.validateWiredPortBeforeOpen(ports[0], { confirmUntypedPort, entry: "authorized" });
      await this.open(ports[0], baudRate, { classified });
      return;
    }
    const nonBluetooth = ports.filter(port => !SerialClient.isBluetoothPort(port));
    if (nonBluetooth.length === 1 && SerialClient.isExplicitUsbPort(nonBluetooth[0])) {
      const classified = SerialClient.classifyPort(nonBluetooth[0]);
      this.lastClassifiedPort = classified;
      await this.open(nonBluetooth[0], baudRate, { classified });
      return;
    }
    this.guardCounters.preOpenBlocked += 1;
    throw makeSerialError(
      new Error("存在多个或未知类型的已授权端口，请使用选择并连接串口，明确选择目标端口"),
      { stage: "authorize", baudRate: Number(baudRate) || 0 }
    );
  }

  async open(port, baudRate, { classified = null } = {}) {
    try {
      SerialClient.assertNotBluetoothPort(port);
    } catch (err) {
      this.guardCounters.preOpenBlocked += 1;
      throw err;
    }
    return this._enqueueOp(() => this._openInternal(port, baudRate, { classified }));
  }

  async reopen(baudRate) {
    return this._enqueueOp(async () => {
      const selected = this.activeSession?.port || this.port;
      if (!selected) throw new Error("没有可重开的串口");
      await this._disconnectInternal(false, { stage: "reopen" });
      await this._openInternal(selected, baudRate, { stage: "reopen" });
    });
  }

  async disconnect(clearPort = true) {
    return this._enqueueOp(() => this._disconnectInternal(clearPort, { stage: "close" }));
  }

  async retryCleanup(clearPort = true) {
    return this._enqueueOp(() => this._disconnectInternal(clearPort, { stage: "close", forceRetry: true }));
  }

  async _openInternal(port, baudRate, { stage = "open", classified = null } = {}) {
    SerialClient.assertNotBluetoothPort(port);
    const resolvedClass = classified ?? SerialClient.classifyPort(port);
    this.lastClassifiedPort = resolvedClass;
    const targetBaud = Number(baudRate);

    if (this.activeSession) {
      await this._closeSessionResources(this.activeSession, {
        fromReadLoop: false,
        clearPort: this.activeSession.port !== port,
        forceRetry: true,
        stage: "close"
      });
    } else if (this.port && this.port !== port && portAppearsOpen(this.port)) {
      await this._closeLoosePort(this.port, { clearPort: true, baudRate: this.baudRate });
    }

    if (portAppearsOpen(port)) {
      await this._closeLoosePort(port, { clearPort: false, baudRate: targetBaud });
    }

    const nextSessionId = ++this.sessionId;
    this.port = port;
    this.baudRate = targetBaud;
    this.closing = false;
    this.connected = false;
    this.state = SERIAL_STATE.OPENING;
    this.emit("state", {
      state: SERIAL_STATE.OPENING,
      connected: false,
      baudRate: targetBaud,
      sessionId: nextSessionId
    });

    try {
      this.guardCounters.openAttempts += 1;
      await withTimeout(
        port.open({
          baudRate: targetBaud,
          dataBits: 8,
          stopBits: 1,
          parity: "none",
          flowControl: "none",
          bufferSize: 4096
        }),
        this.openTimeoutMs,
        "等待串口打开超时，底层端口可能被占用或驱动未响应"
      );
    } catch (error) {
      const wrapped = makeSerialError(error, { stage, sessionId: nextSessionId, baudRate: targetBaud });
      this.connected = false;
      this.closing = false;
      if (portAppearsOpen(port)) {
        this.state = SERIAL_STATE.CLEANUP_FAILED;
        this.lastCleanupError = wrapped;
        this.emit("state", {
          state: SERIAL_STATE.CLEANUP_FAILED,
          connected: false,
          cleanupFailed: true,
          openFailed: true,
          sessionId: nextSessionId,
          error: wrapped
        });
      } else {
        this.state = SERIAL_STATE.DISCONNECTED;
        this.emit("state", {
          state: SERIAL_STATE.DISCONNECTED,
          connected: false,
          openFailed: true,
          sessionId: nextSessionId,
          error: wrapped
        });
      }
      throw wrapped;
    }

    const session = {
      id: nextSessionId,
      port,
      baudRate: targetBaud,
      reader: null,
      readTask: null,
      activeWriter: null,
      writePromises: new Set(),
      inWrite: 0,
      lastWriteAt: 0,
      recoverableErrors: 0,
      closing: false,
      closed: false,
      unexpectedError: null,
      cleanupPromise: null,
      cleanupFailed: false
    };
    this.activeSession = session;
    this.lastCleanupError = null;
    this.connected = true;
    this.state = SERIAL_STATE.CONNECTED;
    this.lastActivityAt = Date.now();
    const info = typeof port.getInfo === "function" ? port.getInfo() : {};
    this.emit("state", {
      state: SERIAL_STATE.CONNECTED,
      connected: true,
      baudRate: targetBaud,
      sessionId: session.id,
      info,
      classified: resolvedClass
    });
    session.readTask = this.readLoop(session);
    this.readTask = session.readTask;
  }

  async _closeLoosePort(port, { clearPort = true, baudRate = this.baudRate } = {}) {
    const sid = this.sessionId;
    this.closing = true;
    this.connected = false;
    this.state = SERIAL_STATE.CLOSING;
    this.emit("state", { state: SERIAL_STATE.CLOSING, connected: false, sessionId: sid });
    try {
      await withTimeout(port.close(), this.closeTimeoutMs, "等待串口关闭超时，底层端口可能仍未释放");
      this.lastCleanupError = null;
      this.closing = false;
      this.state = SERIAL_STATE.DISCONNECTED;
      if (clearPort && this.port === port) this.port = null;
      this.emit("state", { state: SERIAL_STATE.DISCONNECTED, connected: false, sessionId: sid });
    } catch (error) {
      const wrapped = makeSerialError(error, { stage: "close", sessionId: sid, baudRate });
      this.port = port;
      this.closing = false;
      this.connected = false;
      this.state = SERIAL_STATE.CLEANUP_FAILED;
      this.lastCleanupError = wrapped;
      this.emit("error", wrapped);
      this.emit("state", {
        state: SERIAL_STATE.CLEANUP_FAILED,
        connected: false,
        cleanupFailed: true,
        sessionId: sid,
        error: wrapped
      });
      throw wrapped;
    }
  }

  async _disconnectInternal(clearPort = true, { stage = "close", forceRetry = false } = {}) {
    const session = this.activeSession;
    if (session) {
      await this._closeSessionResources(session, {
        fromReadLoop: false,
        clearPort,
        forceRetry,
        stage
      });
      return;
    }
    if (this.port && (portAppearsOpen(this.port) || this.state === SERIAL_STATE.CLEANUP_FAILED)) {
      await this._closeLoosePort(this.port, { clearPort, baudRate: this.baudRate });
      return;
    }
    this.connected = false;
    this.closing = false;
    this.readTask = null;
    this.lastCleanupError = null;
    this.state = SERIAL_STATE.DISCONNECTED;
    if (clearPort) this.port = null;
    this.emit("state", { state: SERIAL_STATE.DISCONNECTED, connected: false, sessionId: this.sessionId });
  }

  _closeSessionResources(session, { fromReadLoop = false, clearPort = true, forceRetry = false, unexpected = false, stage = "close" } = {}) {
    if (session.closed) {
      if (clearPort && this.port === session.port) this.port = null;
      return Promise.resolve();
    }
    if (session.cleanupPromise && (!session.cleanupFailed || !forceRetry)) {
      return session.cleanupPromise.then(() => {
        if (clearPort && this.port === session.port && session.closed) this.port = null;
      });
    }

    session.closing = true;
    session.cleanupFailed = false;
    if (this.activeSession === session) {
      this.closing = true;
      this.connected = false;
      this.state = SERIAL_STATE.CLOSING;
      this.emit("state", {
        state: SERIAL_STATE.CLOSING,
        connected: false,
        unexpected,
        sessionId: session.id,
        error: session.unexpectedError
      });
    }

    const runCleanup = async () => {
      let firstError = null;
      const captureError = err => {
        if (!firstError) {
          firstError = makeSerialError(err, { stage, sessionId: session.id, baudRate: session.baudRate });
        }
      };

      if (!fromReadLoop) {
        if (session.reader) {
          try {
            await withTimeout(session.reader.cancel(), this.closeTimeoutMs, "取消串口读取超时");
          } catch (err) {
            captureError(err);
          }
        }
        if (session.readTask) {
          try {
            await withTimeout(session.readTask, this.closeTimeoutMs, "等待串口读取任务退出超时");
          } catch (err) {
            captureError(err);
          }
        }
      }

      if (session.activeWriter && typeof session.activeWriter.abort === "function") {
        try {
          await withTimeout(
            session.activeWriter.abort(new Error("串口正在关闭")),
            this.closeTimeoutMs,
            "中止在途串口写入超时"
          );
        } catch (err) {
          captureError(err);
        }
      }

      if (session.writePromises.size > 0) {
        try {
          await withTimeout(
            Promise.allSettled([...session.writePromises]),
            this.closeTimeoutMs,
            "等待在途串口写入释放超时"
          );
        } catch (err) {
          captureError(err);
        }
      }

      if (session.port && typeof session.port.close === "function") {
        try {
          await withTimeout(
            session.port.close(),
            this.closeTimeoutMs,
            "等待串口关闭超时，底层端口可能仍未释放"
          );
        } catch (err) {
          captureError(err);
        }
      }

      if (firstError || portAppearsOpen(session.port)) {
        const finalError = firstError ?? makeSerialError(
          new Error("串口关闭后句柄仍处于打开状态"),
          { stage, sessionId: session.id, baudRate: session.baudRate }
        );
        session.cleanupFailed = true;
        session.cleanupPromise = null;
        if (this.activeSession === session) {
          this.closing = false;
          this.connected = false;
          this.state = SERIAL_STATE.CLEANUP_FAILED;
          this.lastCleanupError = finalError;
          this.emit("error", finalError);
          this.emit("state", {
            state: SERIAL_STATE.CLEANUP_FAILED,
            connected: false,
            cleanupFailed: true,
            unexpected,
            sessionId: session.id,
            error: finalError
          });
        }
        throw finalError;
      }

      session.closed = true;
      session.cleanupFailed = false;
      if (this.activeSession === session) {
        this.activeSession = null;
        this.connected = false;
        this.closing = false;
        this.readTask = null;
        this.reader = null;
        this.lastCleanupError = null;
        this.state = SERIAL_STATE.DISCONNECTED;
        if (clearPort && this.port === session.port) this.port = null;
        this.emit("state", {
          state: SERIAL_STATE.DISCONNECTED,
          connected: false,
          unexpected,
          sessionId: session.id,
          error: session.unexpectedError
        });
      }
    };

    const cleanupPromise = runCleanup();
    session.cleanupPromise = cleanupPromise;
    return cleanupPromise;
  }

  async write(bytes) {
    const session = this.activeSession;
    if (!session || !this.connected || session.closing || this.state !== SERIAL_STATE.CONNECTED || !session.port?.writable) {
      throw makeSerialError(new Error("串口未连接"), {
        stage: "write",
        sessionId: session?.id ?? this.sessionId,
        baudRate: this.baudRate
      });
    }
    const writer = session.port.writable.getWriter();
    session.activeWriter = writer;
    session.inWrite += 1;
    session.lastWriteAt = Date.now();
    const writePromise = (async () => {
      let writeTimer = null;
      try {
        const byteLen = bytes?.byteLength ?? bytes?.length ?? 0;
        const pendingWrite = Promise.resolve(writer.write(bytes));
        pendingWrite.catch(() => {});
        if (Number.isFinite(this.writeTimeoutMs) && this.writeTimeoutMs > 0) {
          await Promise.race([
            pendingWrite,
            new Promise((_, reject) => {
              writeTimer = setTimeout(() => {
                try {
                  Promise.resolve(writer.abort?.()).catch(() => {});
                } catch {
                  /* ignore abort errors on stalled writer */
                }
                reject(Object.assign(new Error("串口写入超时"), { name: "TimeoutError" }));
              }, this.writeTimeoutMs);
            })
          ]);
        } else {
          await pendingWrite;
        }
        this.guardCounters.txBytes += byteLen;
        if (this.activeSession === session && !session.closing) {
          const now = Date.now();
          this.lastActivityAt = now;
          session.lastWriteAt = now;
          this.emit("tx", bytes);
        }
      } catch (error) {
        throw makeSerialError(error, {
          stage: "write",
          sessionId: session.id,
          baudRate: session.baudRate
        });
      } finally {
        if (writeTimer) clearTimeout(writeTimer);
        session.inWrite = Math.max(0, session.inWrite - 1);
        session.lastWriteAt = Date.now();
        try { writer.releaseLock(); } catch { /* already released */ }
        if (session.activeWriter === writer) session.activeWriter = null;
      }
    })();
    session.writePromises.add(writePromise);
    try {
      await writePromise;
    } finally {
      session.writePromises.delete(writePromise);
    }
  }

  async waitForSilence(durationMs, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const remaining = durationMs - (Date.now() - this.lastActivityAt);
      if (remaining <= 0) return true;
      await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 100)));
    }
    return false;
  }

  async readLoop(session) {
    let localReader = null;
    try {
      while (!session.closing && this.activeSession === session && session.port?.readable) {
        localReader = session.port.readable.getReader();
        session.reader = localReader;
        if (this.activeSession === session) this.reader = localReader;
        let recoverStream = false;
        try {
          while (!session.closing && this.activeSession === session) {
            const { value, done } = await localReader.read();
            if (done) break;
            if (value?.length && this.activeSession === session && !session.closing) {
              this.lastActivityAt = Date.now();
              this.linkCounters.rxBytes += value.length;
              for (let i = 0; i < value.length; i += 1) {
                const b = value[i];
                if (b >= 0x80 || b === 0x7f || (b < 0x20 && b !== 0x0a && b !== 0x0d)) {
                  this.linkCounters.noiseBytes += 1;
                }
              }
              this.emit("rx", value);
            }
          }
        } catch (readErr) {
          const errName = String(readErr?.rawName ?? readErr?.name ?? "");
          const txCrosstalkWindow = session.inWrite > 0 || (session.lastWriteAt > 0 && (Date.now() - session.lastWriteAt) <= 1000);
          const canRecover =
            !session.closing &&
            this.activeSession === session &&
            RECOVERABLE_LINE_ERRORS.has(errName) &&
            (this.lineErrorRecovery || txCrosstalkWindow);
          if (!canRecover) {
            throw readErr;
          }
          recoverStream = true;
          session.recoverableErrors += 1;
          this.linkCounters.recoverableErrors += 1;
          if (errName === "FramingError") this.linkCounters.framing += 1;
          else if (errName === "ParityError") this.linkCounters.parity += 1;
          else if (errName === "BreakError") this.linkCounters.breakErr += 1;
          else if (errName === "BufferOverrunError") this.linkCounters.overrun += 1;
          this.emit("line-error", makeSerialError(readErr, {
            stage: "read_recover",
            sessionId: session.id,
            baudRate: session.baudRate
          }));
        } finally {
          try { localReader.releaseLock(); } catch { /* already released */ }
          if (session.reader === localReader) session.reader = null;
          if (this.reader === localReader) this.reader = null;
        }
        if (recoverStream) {
          await new Promise(resolve => setTimeout(resolve, 8));
          if (!session.closing && this.activeSession === session && session.port?.readable) {
            continue;
          }
        }
        break;
      }
    } catch (error) {
      if (!session.closing && this.activeSession === session) {
        const wrapped = makeSerialError(error, {
          stage: "read",
          sessionId: session.id,
          baudRate: session.baudRate
        });
        session.unexpectedError = wrapped;
        this.emit("error", wrapped);
      }
    } finally {
      if (!session.closing && !session.closed && this.activeSession === session) {
        // Complete port teardown without awaiting this.readTask (avoiding self-deadlock).
        this._closeSessionResources(session, {
          fromReadLoop: true,
          clearPort: false,
          unexpected: true,
          stage: "close"
        }).catch(() => {
          // Failure state and error event are already emitted by _closeSessionResources.
        });
      }
    }
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }
}

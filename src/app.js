import { SerialClient } from "./serial-client.js";
import { FACTORY_BUILD, loadFactoryModule } from "./build-profile.js";
import { initBluetoothPage } from "./bt-page.js";
import { getUiLanguage, initI18n, onUiLanguageChange, setUiLanguage, t } from "./i18n.js";
import { initUserGuide } from "./user-guide.js";
import { inspectMcuPackage, OtaInput, sendMcuPackage } from "./mcu-ota.js";
import { NTN_STATE, openNtnUpgradeSession, prepareNtnPackage, queryNtnCapability } from "./ntn-upgrade.js";
import { extractReleaseApp } from "./release-hex.js";
import { runBaudSelfTestSweep } from "./baud-probe.js";
import {
  RS232_BAUD_RATES,
  buildAtBytes, buildTextBytes, bytesToEscapedText, bytesToHex,
  extractJsonResponse, lineEndingValue, parseHex, safeCommandValue, ReadableSerialLog,
  parseRegistration, registrationLabel, parseSimState, simStateLabel
} from "./protocol.js";

const byId = id => document.getElementById(id);
const client = new SerialClient();
const decoder = new TextDecoder();
const logs = [];
const readableLog = new ReadableSerialLog();
let textStream = "";
let pendingQuery = null;
let queryTimer = null;
let effectiveMode = null;
let pendingModemAfterMode = null;
let networkRefreshTimer = null;
let commandInFlight = false;
let commandInFlightTimer = null;
let pendingMaintenance = null;
let pendingBaud = null;
let pendingBaudTimer = null;
let pendingMaintenanceTimer = null;
let maintenanceConfirmed = false;
let maintenanceResponseMatched = false;
let maintenanceLastActivityMs = 0;
const MAINTENANCE_IDLE_MS = 55000;
let baudSwitching = false;
let transientMessageTimer = null;
let btNamePoll=null;
let lastRequestIsName=false;
let btNamePollUntil=0;
let otaInput = null;
let otaCanCancel = false;
let otaBinaryTransfer = false;
let otaReopening = false;
let extensionExclusive = false;
let wiredViewVisible = true;
let btPageController = null;
let baudSelfTestActive = false;
let baudSelfTestCancelled = false;
let baudSelfTestReopening = false;
let baudSweepTxSeq = 0;
let activeBaudSweepCancelToken = null;
let pendingRawLogChunks = [];
let logFlushTimer = null;
let btBaudCoordLock = null;
let knownDeviceBaud = null;
let wiredIdentitySessionId = 0;
let lastConnectionNotice = { zh: "", rawSuffix: "", kind: "info" };
let lastBadgeState = { text: "串口未连接", kind: "" };
let authorizedPortCount = null;
let stagePortTypeState = { kind: "none", label: "" };
let stageOpenState = "closed";
let stageIdentityInvalidated = false;
let visibilityReconfirmRequired = false;
let wiredSessionGen = 0;
let maintenanceRequestSessionGen = 0;
const SUPPORTED_RS232_BAUDS = new Set(RS232_BAUD_RATES);

function getRuntimeEnv() {
  if (typeof SerialClient.detectEnvironment === "function") {
    return SerialClient.detectEnvironment();
  }
  const winObj = typeof window !== "undefined" ? window : null;
  const navObj = typeof navigator !== "undefined" ? navigator : null;
  const secureContext = winObj && typeof winObj.isSecureContext === "boolean" ? winObj.isSecureContext : true;
  const hasSerial = Boolean(SerialClient.isSupported());
  const hasBluetooth = Boolean(navObj && "bluetooth" in navObj && navObj.bluetooth);
  const hasUsb = Boolean(navObj && "usb" in navObj && navObj.usb);
  return {
    platform: "unknown",
    secureContext,
    origin: String(winObj?.location?.origin ?? ""),
    apis: {
      wiredSerial: secureContext && hasSerial,
      btSpp: secureContext && hasSerial,
      webBluetooth: secureContext && hasBluetooth,
      webUsb: secureContext && hasUsb
    },
    showWindowsCompatCom: true
  };
}

function renderEnvStageBar() {
  const bar = byId("envStageBar");
  if (!bar || typeof bar.replaceChildren !== "function") return;
  const env = getRuntimeEnv();
  const exposedWord = t("已暴露");
  const unexposedWord = t("未暴露");

  const s1Tone = env.secureContext ? "ok" : "error";
  const s1Val = env.secureContext ? t("安全上下文已就绪") : t("非安全源（需 HTTPS 或 127.0.0.1）");

  const apiSummary = [
    `${t("串口暴露")}:${env.apis.wiredSerial ? exposedWord : unexposedWord}`,
    `${t("SPP过滤API")}:${env.apis.btSpp ? exposedWord : unexposedWord}`,
    `BLE:${env.apis.webBluetooth ? exposedWord : unexposedWord}`,
    `USB:${env.apis.webUsb ? exposedWord : unexposedWord}`
  ].join(" · ");
  const s2Tone = env.apis.wiredSerial ? "ok" : (env.apis.webBluetooth || env.apis.webUsb ? "warn" : "error");

  let s3Val = t("未读取（可直接点击选择）");
  let s3Tone = "";
  if (authorizedPortCount === 0) {
    s3Val = t("0 个已授权（仍可点击选择器授权）");
  } else if (Number.isInteger(authorizedPortCount) && authorizedPortCount > 0) {
    s3Val = `${authorizedPortCount} ${t("个已授权")}`;
    s3Tone = "ok";
  }

  let s4Val = t("待选择端口");
  let s4Tone = "";
  if (stagePortTypeState.kind === "usb") {
    s4Val = `${t("明确 USB")} (${stagePortTypeState.label})`;
    s4Tone = "ok";
  } else if (stagePortTypeState.kind === "untyped_confirmed") {
    s4Val = t("无标识串口（已人工确认）");
    s4Tone = "warn";
  } else if (stagePortTypeState.kind === "blocked_bt") {
    s4Val = t("已拦截蓝牙口（0 字节）");
    s4Tone = "error";
  } else if (stagePortTypeState.kind === "blocked_untyped") {
    s4Val = t("已拒绝未知口（0 字节）");
    s4Tone = "warn";
  }

  let s5Val = t("未打开");
  let s5Tone = "";
  if (stageOpenState === "opening") {
    s5Val = t("正在打开");
    s5Tone = "warn";
  } else if (stageOpenState === "open" && client.connected) {
    s5Val = `${t("已打开")} (${client.baudRate} 8N1)`;
    s5Tone = "ok";
  } else if (stageOpenState === "open_failed") {
    s5Val = t("打开失败");
    s5Tone = "error";
  } else if (stageOpenState === "cleanup_failed") {
    s5Val = t("释放失败");
    s5Tone = "error";
  }

  let s6Val = t("待连接");
  let s6Tone = "";
  if (client.connected) {
    const uidShort = wiredBtContext.mcuUid ? `${wiredBtContext.mcuUid.slice(0, 8)}…` : "";
    if (visibilityReconfirmRequired) {
      s6Val = t("后台恢复待重新确认");
      s6Tone = "warn";
    } else if (stageIdentityInvalidated) {
      s6Val = t("身份变更已重置（需重读）");
      s6Tone = "warn";
    } else if (uidShort && (effectiveMode === 0 || effectiveMode === 1)) {
      s6Val = `UID ${uidShort} · ${effectiveMode === 0 ? t("模式0") : t("模式1")}`;
      s6Tone = "ok";
    } else if (effectiveMode === 0 || effectiveMode === 1) {
      s6Val = `${effectiveMode === 0 ? t("模式0") : t("模式1")} (${t("UID 待查询")})`;
      s6Tone = "ok";
    } else if (uidShort) {
      s6Val = `UID ${uidShort} (${t("模式待查询")})`;
      s6Tone = "warn";
    } else {
      s6Val = t("模式未知（0 自动 AT）");
    }
  }

  const stages = [
    ["1. " + t("安全源"), s1Val, s1Tone],
    ["2. " + t("API暴露"), apiSummary, s2Tone],
    ["3. " + t("授权"), s3Val, s3Tone],
    ["4. " + t("端口类型"), s4Val, s4Tone],
    ["5. " + t("打开状态"), s5Val, s5Tone],
    ["6. " + t("握手身份"), s6Val, s6Tone]
  ];
  const nodes = stages.map(([label, val, tone]) => {
    const item = document.createElement("span");
    item.className = `env-stage-pill${tone ? ` ${tone}` : ""}`;
    item.textContent = `${label}：${val}`;
    return item;
  });
  bar.replaceChildren(...nodes);
}

async function refreshAuthorizedPortCount() {
  if (!SerialClient.isSupported() || typeof navigator === "undefined" || typeof navigator.serial?.getPorts !== "function") {
    renderEnvStageBar();
    return;
  }
  try {
    const ports = await navigator.serial.getPorts();
    authorizedPortCount = Array.isArray(ports) ? ports.length : 0;
  } catch {
    authorizedPortCount = null;
  }
  renderEnvStageBar();
}

function confirmUntypedWiredPort(_info, { entry = "choose" } = {}) {
  const winObj = typeof window !== "undefined" ? window : null;
  if (typeof winObj?.confirm !== "function") return false;
  const env = getRuntimeEnv();
  const platformNote = env.platform === "macos"
    ? t("macOS 提示：请确认在选择器中选用 /dev/cu.* 呼叫设备节点（勿选蓝牙传入或 tty.*）。")
    : env.platform === "linux"
      ? t("Ubuntu/Linux 提示：请确认所选节点为 USB 转 RS232 对应的 /dev/ttyUSB* 或 /dev/ttyACM*。")
      : t("请确认所选端口确实为目标 NTN 终端的有线 RS232 串口，严禁选择经典蓝牙虚拟串口。");
  const entryLabel = entry === "authorized" ? t("连接已授权串口") : t("选择并连接串口");
  const promptText =
    `【${t("未知类型串口人工确认")} · ${entryLabel}】\n\n` +
    `${t("当前串口未提供 USB VID/PID 硬件标识，系统无法自动判定其为有线 USB 转 RS232 适配器。")}\n` +
    `${platformNote}\n\n` +
    `${t("确认以有线串口方式打开吗？（打开后保持 0 字节自动发送，需人工查询确认状态）")}`;
  return Boolean(winObj.confirm(promptText));
}

function handleWiredIdentityChange(reasonLabel) {
  wiredSessionGen += 1;
  effectiveMode = null;
  pendingModemAfterMode = null;
  knownDeviceBaud = null;
  textStream = "";
  stageIdentityInvalidated = true;
  visibilityReconfirmRequired = false;
  stopNetworkRefresh();
  stopBtNamePoll();
  clearPendingBaud();
  resetQuery("检测到终端身份变更，请重新查询确认当前设备");
  resetTelemetry();
  byId("btNameState").textContent = t("连接后查询名称");
  byId("btNameActual").textContent = "";
  byId("btNameIdentity").textContent = "";
  invalidateMaintenanceSession("身份变更·维护已失效", "warn");
  Object.assign(wiredBtContext, {
    appliedName: "",
    desiredName: "",
    btState: "",
    mac: "",
    mcuUid: "",
    terminalSn: "",
    modemSn: "",
    imei: "",
    updatedAt: ""
  });
  pushWiredBtContext();
  appendSystem(`检测到有线连接终端身份发生变化 (${reasonLabel})，已自动作废原工作模式、波特率缓存与维护写权限，请重新读取版本与模式`);
  setControls(client.connected);
  renderEnvStageBar();
}

function handleWiredVisibilityReturn() {
  if (!client.connected) return;
  if (otaInput || baudSwitching || baudSelfTestActive || otaReopening || btBaudCoordLock) {
    // Do not disrupt an active upgrade, baud switch, or coordinated transaction.
    return;
  }
  if (client.port && (!client.port.readable || !client.port.writable)) {
    appendSystem("页面从后台恢复，检测到有线串口流已部分或全部关闭，正在断开并释放会话");
    void client.disconnect().catch(() => {});
    return;
  }
  wiredSessionGen += 1;
  visibilityReconfirmRequired = true;
  effectiveMode = null;
  pendingModemAfterMode = null;
  knownDeviceBaud = null;
  textStream = "";
  stopNetworkRefresh();
  stopBtNamePoll();
  clearPendingBaud();
  resetQuery("页面从后台恢复，已暂停写入与轮询；请重新查询版本与模式确认当前设备");
  invalidateMaintenanceSession("后台恢复·待重新确认", "warn");
  clearWiredBtIdentity();
  setConnectionMessage("页面从后台恢复，为防止跨设备陈旧状态误写，已重置当前模式与维护授权；请重新查询 AT+MCUVER? / AT+MCUMODE? 或执行 +++ 维护宏确认。", "warn");
  setControls(client.connected);
  renderEnvStageBar();
}
const wiredBtContext = {
  connected: false,
  sessionId: 0,
  portLabel: "",
  baudRate: 0,
  appliedName: "",
  desiredName: "",
  btState: "",
  mac: "",
  mcuUid: "",
  terminalSn: "",
  modemSn: "",
  imei: "",
  updatedAt: ""
};

function normalizeUid24(value) {
  const clean = String(value ?? "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (!/^[0-9A-F]{24}$/.test(clean) || /^0+$/.test(clean)) return "";
  return clean;
}

function normalizeIdToken(value, { hex = false } = {}) {
  const s = String(value ?? "").trim();
  if (!s || s === "—" || s === "-" || /^unknown$/i.test(s)) return "";
  if (hex) {
    const clean = s.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    if (!clean || /^0+$/.test(clean)) return "";
    return clean;
  }
  return s;
}

function compareTerminalIdentity(wiredIdent, btIdent) {
  if (!wiredIdent || !btIdent || !(Number(wiredIdent.sessionId) > 0) || !(Number(btIdent.sessionEpoch) > 0)) {
    return { relation: "unknown", reason: "session_unbound", matchedFields: [], mismatchedFields: [] };
  }
  const fields = [
    ["mcuUid", true],
    ["mac", true],
    ["imei", false],
    ["terminalSn", false],
    ["modemSn", false]
  ];
  const matchedFields = [];
  const mismatchedFields = [];
  for (const [key, isHex] of fields) {
    const w = normalizeIdToken(wiredIdent[key], { hex: isHex });
    const b = normalizeIdToken(btIdent[key], { hex: isHex });
    if (!w || !b) continue;
    if (w === b) matchedFields.push(key);
    else mismatchedFields.push(key);
  }
  if (mismatchedFields.length > 0) {
    return { relation: "different", reason: "field_mismatch", matchedFields, mismatchedFields };
  }
  if (matchedFields.length > 0) {
    return { relation: "same", reason: "verified_match", matchedFields, mismatchedFields };
  }
  return { relation: "unknown", reason: "no_shared_identity", matchedFields, mismatchedFields };
}

function pushWiredBtContext() {
  btPageController?.setWiredSerialContext?.({ ...wiredBtContext });
}

function clearWiredBtIdentity() {
  Object.assign(wiredBtContext, {
    appliedName: "",
    desiredName: "",
    btState: "",
    mac: "",
    mcuUid: "",
    terminalSn: "",
    modemSn: "",
    imei: "",
    updatedAt: ""
  });
  pushWiredBtContext();
}

function resetWiredBtContext() {
  Object.assign(wiredBtContext, { connected: false, sessionId: 0, portLabel: "", baudRate: 0 });
  clearWiredBtIdentity();
}

function setBadge(element, text, kind = "") {
  if (element === byId("connectionBadge")) {
    lastBadgeState = { text, kind };
  }
  element.textContent = t(text);
  element.className = `badge ${kind ? `badge-${kind}` : ""}`.trim();
}

function setConnectionMessage(message, kind = "info", rawSuffix = "") {
  lastConnectionNotice = { zh: message, rawSuffix, kind };
  const target = byId("connectionMessage");
  const translated = t(message);
  target.textContent = rawSuffix ? `${translated} ${rawSuffix}` : translated;
  target.className = `connection-message ${kind}`;
}

function rerenderWiredConnectionUiForLanguage() {
  if (lastBadgeState.text) {
    const badge = byId("connectionBadge");
    if (badge) {
      badge.textContent = t(lastBadgeState.text);
      badge.className = `badge ${lastBadgeState.kind ? `badge-${lastBadgeState.kind}` : ""}`.trim();
    }
  }
  if (lastConnectionNotice.zh) {
    const target = byId("connectionMessage");
    if (target) {
      const translated = t(lastConnectionNotice.zh);
      target.textContent = lastConnectionNotice.rawSuffix
        ? `${translated} ${lastConnectionNotice.rawSuffix}`
        : translated;
      target.className = `connection-message ${lastConnectionNotice.kind}`;
    }
  }
  const disconnectBtn = byId("disconnectButton");
  if (disconnectBtn) {
    disconnectBtn.textContent = t(client.state === "cleanup_failed" ? "重试释放串口" : "断开");
  }
  renderEnvStageBar();
}

function restoreConnectedMessage() {
  if (!client.connected) return;
  if (knownDeviceBaud && client.baudRate && knownDeviceBaud !== client.baudRate) {
    setConnectionMessage(
      `串口已连接，但波特率可能不一致（电脑 ${client.baudRate} / 设备 ${knownDeviceBaud}）。`,
      "warn"
    );
    return;
  }
  setConnectionMessage(`串口已连接，当前参数：${client.baudRate}、8N1、无流控。`, "ok");
}

function showTransientActionError(error) {
  const message = String(error?.message ?? error ?? "未知错误");
  setConnectionMessage(`操作未执行：${message}`, "error");
  if (transientMessageTimer) clearTimeout(transientMessageTimer);
  transientMessageTimer = setTimeout(() => {
    transientMessageTimer = null;
    restoreConnectedMessage();
  }, 4000);
}

function buildSerialDiagSuffix(error, { stage, pcBaud, deviceBaud } = {}) {
  const effStage = stage || error?.stage || "";
  const name = String(error?.rawName ?? error?.name ?? "Error");
  const message = String(error?.rawMessage ?? error?.message ?? error ?? "未知错误");
  const sid = error?.sessionId ?? client.sessionId ?? 0;
  const baud = pcBaud || error?.baudRate || client.baudRate || Number(byId("baudSelect")?.value) || 0;
  const devBaud = deviceBaud ?? knownDeviceBaud;
  const parts = [];
  if (effStage) parts.push(`stage=${effStage}`);
  parts.push(`${name}: ${message}`);
  if (sid) parts.push(`session=#${sid}`);
  if (baud) parts.push(`PC=${baud}`);
  if (devBaud) parts.push(`Device=${devBaud}`);
  return `[${parts.join(" | ")}]`;
}

function serialErrorParts(error, { stage, pcBaud, deviceBaud } = {}) {
  const name = String(error?.rawName ?? error?.name ?? "");
  const message = String(error?.rawMessage ?? error?.message ?? error ?? "未知错误");
  const effStage = stage || error?.stage || "open";
  const rawSuffix = buildSerialDiagSuffix(error, { stage: effStage, pcBaud, deviceBaud });
  const env = getRuntimeEnv();
  if (error?.code === "BLUETOOTH_PORT_BLOCKED") {
    stagePortTypeState = { kind: "blocked_bt", label: "" };
    renderEnvStageBar();
    return { zh: message, rawSuffix };
  }
  if (error?.code === "UNTYPED_PORT_DECLINED" || error?.code === "UNTYPED_PORT_UNCONFIRMED") {
    stagePortTypeState = { kind: "blocked_untyped", label: "" };
    renderEnvStageBar();
    return { zh: message, rawSuffix };
  }
  if (name === "NotFoundError") {
    const zh = env.platform === "macos"
      ? "未选择串口，或当前系统无匹配的有线串口设备。请检查 USB 转 RS232 线缆与驱动，并在选择器中优先选用 /dev/cu.* 节点。"
      : env.platform === "linux"
        ? "未选择串口，或当前系统无匹配的有线串口设备。请检查 /dev/ttyUSB* 或 /dev/ttyACM* 节点、当前用户 dialout 权限及非受限沙箱浏览器（可运行 ./diag-unix-serial.sh 只读排查）。"
        : env.platform === "android"
          ? "未选择串口，或当前 Android 设备未向浏览器暴露有线 USB 串口。手机端请切换至【蓝牙无线控制台】使用标准 SPP 连接已配对终端，或改用 Android 原生 App。"
          : "未选择串口，或当前系统没有发现匹配的可选端口。请确认 USB 转 RS232 线缆已连接且驱动已正常识别。";
    return { zh, rawSuffix };
  }
  if (name === "SecurityError") {
    const zh = !env.secureContext
      ? "当前页面处于非安全上下文，浏览器已阻止串口权限。请通过受信任 HTTPS 地址或本机 http://127.0.0.1 打开本页面。"
      : "浏览器或系统策略阻止了串口访问权限。请检查地址栏网站串口授权设置（Linux 请同时确认设备节点读写权限及非受限沙箱浏览器）。";
    return { zh, rawSuffix };
  }
  if (name === "FramingError" || name === "BreakError" || name === "ParityError") {
    return {
      zh: "串口接收异常（帧/校验/Break 错误），请检查波特率与线路；正在关闭并释放当前会话以便重连。",
      rawSuffix
    };
  }
  if (name === "BufferOverrunError") {
    return {
      zh: "串口接收缓冲区溢出，正在关闭并释放当前会话以便重连。",
      rawSuffix
    };
  }
  if (name === "InvalidStateError") {
    return {
      zh: "串口状态冲突（端口仍处于打开状态），请先完成释放后再重新连接。",
      rawSuffix
    };
  }
  if (name === "TimeoutError" && effStage === "close") {
    return {
      zh: "串口关闭超时，底层端口可能仍未释放。请点击“重试释放串口”；若仍失败请关闭占用标签页并检查驱动。",
      rawSuffix
    };
  }
  if (effStage === "close") {
    return {
      zh: "串口释放失败，底层句柄可能仍未关闭。请点击“重试释放串口”；若仍失败请关闭占用标签页并检查驱动。",
      rawSuffix
    };
  }
  if (name === "NetworkError" && effStage === "read") {
    return {
      zh: "串口读取异常中断（驱动、线路或参数异常），正在释放当前会话以便重连。",
      rawSuffix
    };
  }
  if (name === "NetworkError" && effStage === "write") {
    return {
      zh: "串口发送异常中断，请检查连接、线路和波特率设置。",
      rawSuffix
    };
  }
  if (name === "NetworkError" || /open serial port|无法打开/i.test(message)) {
    return {
      zh: "串口在打开阶段失败（可能原因：端口被其他程序或后台服务如 ModemManager/brltty 占用、当前用户缺少设备节点读写权限、驱动异常或设备已断开）。请核查后重试。",
      rawSuffix
    };
  }
  return { zh: `串口操作失败：${message}`, rawSuffix: effStage ? rawSuffix : "" };
}

function serialErrorMessage(error, opts = {}) {
  const { zh, rawSuffix } = serialErrorParts(error, opts);
  return rawSuffix ? `${t(zh)} ${rawSuffix}` : t(zh);
}

function flushDeferredLogs() {
  if (logFlushTimer !== null) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  const target = byId("rawLog");
  if (pendingRawLogChunks.length > 0 && target) {
    target.textContent += pendingRawLogChunks.join("");
    pendingRawLogChunks = [];
    if (target.textContent.length > 600000) target.textContent = target.textContent.slice(-450000);
    if (!target.hidden) target.scrollTop = target.scrollHeight;
  }
  const readable = byId("serialLog");
  if (readable) {
    readable.textContent = readableLog.toString();
    if (!readable.hidden) readable.scrollTop = readable.scrollHeight;
  }
}

function appendLog(direction, bytes, note = "") {
  const entry = {
    time: new Date().toISOString(),
    direction,
    note,
    hex: bytesToHex(bytes),
    text: bytesToEscapedText(bytes)
  };
  logs.push(entry);
  if (logs.length > 3000) logs.splice(0, logs.length - 3000);
  const line = `[${entry.time.slice(11, 23)}] ${direction.padEnd(6)} ${note}${note ? " " : ""}len=${bytes.length}\n` +
    `  TXT ${entry.text || "(empty)"}\n  HEX ${entry.hex || "(empty)"}\n`;
  readableLog.append(direction, bytes, entry.time, note);
  if (baudSelfTestActive) {
    pendingRawLogChunks.push(line);
    if (logFlushTimer === null) {
      logFlushTimer = setTimeout(flushDeferredLogs, 120);
    }
    return;
  }
  if (pendingRawLogChunks.length > 0 || logFlushTimer !== null) {
    pendingRawLogChunks.push(line);
    flushDeferredLogs();
    return;
  }
  const target = byId("rawLog");
  target.textContent += line;
  if (target.textContent.length > 600000) target.textContent = target.textContent.slice(-450000);
  if (!target.hidden) target.scrollTop = target.scrollHeight;
  const readable = byId("serialLog");
  readable.textContent = readableLog.toString();
  if (!readable.hidden) readable.scrollTop = readable.scrollHeight;
}

function appendSystem(message) {
  appendLog("SYSTEM", new TextEncoder().encode(t(message)));
}

function isMaintConfirmedPure() {
  if (!maintenanceConfirmed) return false;
  if (pendingMaintenance === "exit") return false;
  if (maintenanceLastActivityMs > 0 && (Date.now() - maintenanceLastActivityMs) >= MAINTENANCE_IDLE_MS) {
    return false;
  }
  return true;
}

function canRunNormalUpgrade() {
  if (visibilityReconfirmRequired || stageIdentityInvalidated) return false;
  if (pendingMaintenance) return false;
  if (effectiveMode === 0) return true;
  if (effectiveMode === 1) return isMaintConfirmedPure();
  return isMaintConfirmedPure();
}

function setControls(connected) {
  const cleanupFailed = client.state === "cleanup_failed";
  const closing = client.state === "closing";
  const opening = client.state === "opening";
  const coordLocked = Boolean(btBaudCoordLock);
  const lingering = Boolean(client.hasLingeringResource?.());
  const normalUpgradeReady = connected && !otaInput && !coordLocked && !baudSelfTestActive && canRunNormalUpgrade();
  byId("connectButton").disabled = connected || opening || closing || coordLocked || !SerialClient.isSupported();
  byId("disconnectButton").disabled = (!connected && !cleanupFailed && !lingering) || closing || coordLocked;
  byId("disconnectButton").textContent = t(cleanupFailed ? "重试释放串口" : "断开");
  byId("connectAuthorizedButton").disabled = connected || opening || closing || coordLocked || !SerialClient.isSupported();
  document.querySelectorAll("[data-at], form button, #selfTestButton, #sendTextButton, #sendHexButton, #enterMaintenanceButton, #exitMaintenanceButton, #changeBaudButton, #networkQueryButton, #simQueryButton")
    .forEach(button => { button.disabled = !connected || Boolean(otaInput) || coordLocked || baudSelfTestActive; });
  byId("mcuOtaStart").disabled = !normalUpgradeReady;
  byId("mcuOtaRecovery").disabled = !connected || Boolean(otaInput) || coordLocked || baudSelfTestActive;
  byId("mcuOtaCancel").disabled = !otaCanCancel;
  for (const id of ["ntnUpgradeProbe", "ntnUpgradeStart", "ntnUpgradeRecover"]) {
    byId(id).disabled = !normalUpgradeReady;
  }
  const bandSel = byId("selfTestBandSelect");
  if (bandSel) bandSel.disabled = !connected || Boolean(otaInput) || coordLocked || baudSelfTestActive;
  const framesSel = byId("selfTestFramesSelect");
  if (framesSel) framesSel.disabled = !connected || Boolean(otaInput) || coordLocked || baudSelfTestActive;
  const cancelSelfTestBtn = byId("cancelSelfTestButton");
  if (cancelSelfTestBtn) {
    cancelSelfTestBtn.hidden = !baudSelfTestActive;
    cancelSelfTestBtn.disabled = !baudSelfTestActive || Boolean(activeBaudSweepCancelToken?.commitSent);
  }
}

function clearPendingBaud() {
  if (pendingBaudTimer !== null) clearTimeout(pendingBaudTimer);
  pendingBaudTimer = null;
  pendingBaud = null;
}

function clearPendingMaintenance() {
  if (pendingMaintenanceTimer !== null) clearTimeout(pendingMaintenanceTimer);
  pendingMaintenanceTimer = null;
  pendingMaintenance = null;
  maintenanceResponseMatched = false;
}

function invalidateMaintenanceSession(badgeText = "维护状态未知", tone = "") {
  clearPendingMaintenance();
  maintenanceConfirmed = false;
  maintenanceLastActivityMs = 0;
  setBadge(byId("maintenanceBadge"), badgeText, tone);
}

function isMaintenanceSessionUsable() {
  if (!maintenanceConfirmed) return false;
  if (pendingMaintenance === "exit") return false;
  if (maintenanceLastActivityMs > 0 && (Date.now() - maintenanceLastActivityMs) >= MAINTENANCE_IDLE_MS) {
    invalidateMaintenanceSession("维护状态未知", "warn");
    return false;
  }
  return true;
}

function ensureDiagSafeChannel() {
  if (!client.connected) throw new Error("请先连接串口");
  if (pendingMaintenance) throw new Error("维护模式状态切换中，已暂停诊断发送");
  if (visibilityReconfirmRequired) {
    throw new Error("页面从后台恢复，当前设备身份与工作模式待重新确认：请先通过同板 SPP、AT+MCUMODE?/AT+MCUVER? 或 +++ 维护宏重新确认后再试");
  }
  if (stageIdentityInvalidated) {
    throw new Error("检测到终端身份变更，已暂停常规诊断与升级：请先重新确认当前工作模式或执行 +++ 维护宏后再试");
  }
  if (effectiveMode === 0) return { mode: 0 };
  if (effectiveMode === 1) {
    if (!isMaintenanceSessionUsable()) {
      throw new Error("模式1未进入维护或维护会话已过期：请先按静默保护执行 +++ 维护宏后再试");
    }
    return { mode: 1 };
  }
  if (isMaintenanceSessionUsable()) {
    return { mode: "maint_confirmed" };
  }
  throw new Error("当前运行模式未知：为防止诊断或升级指令误入模式1业务队列，请先经同板 SPP / AT+MCUMODE? 确认处于模式0，或执行 +++ 维护宏（19200 上电恢复救援仍可单独使用）");
}

function beginMaintenance(action) {
  if (pendingMaintenance) throw new Error("已有维护操作进行中");
  pendingMaintenance = action;
  maintenanceResponseMatched = false;
  maintenanceRequestSessionGen = wiredSessionGen;
  if (action === "enter") {
    maintenanceConfirmed = false;
    maintenanceLastActivityMs = 0;
  } else if (action === "exit") {
    // Pause and invalidate confirmed state until explicit exit outcome or fresh enter
    maintenanceConfirmed = false;
    maintenanceLastActivityMs = 0;
  }
  pendingMaintenanceTimer = setTimeout(() => {
    clearPendingMaintenance();
    maintenanceConfirmed = false;
    maintenanceLastActivityMs = 0;
    setBadge(byId("maintenanceBadge"), "维护状态未知", "warn");
    appendSystem("维护操作未收到确认，请查询维护入口状态后重试");
  }, 8000);
}

function setCommandInFlight(active, timeoutMs = 5500) {
  if (commandInFlightTimer !== null) {
    clearTimeout(commandInFlightTimer);
    commandInFlightTimer = null;
  }
  commandInFlight = Boolean(active);
  if (commandInFlight && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    commandInFlightTimer = setTimeout(() => {
      commandInFlightTimer = null;
      if (!pendingQuery) commandInFlight = false;
    }, timeoutMs);
  }
}

function resetQuery(message = "点击快捷查询查看设备应答") {
  if (queryTimer !== null) clearTimeout(queryTimer);
  queryTimer = null;
  pendingQuery?.onComplete?.(null);
  pendingQuery = null;
  setCommandInFlight(false);
  byId("queryMessage").textContent = t(message);
  byId("queryMessage").className = "";
  byId("queryResponse").textContent = "—";
}

function resetTelemetry() {
  effectiveMode = null;
  pendingModemAfterMode = null;
  stopNetworkRefresh();
  renderSelfTest("尚未自检");
  byId("configWriteStatus").hidden = true;
  for (const id of ["firmwareValue", "hardwareValue", "buildValue", "modeValue", "ntnValue",
    "socketValue", "flashValue", "gnssValue", "errorValue", "timeValue", "rxModeValue", "networkValue", "simValue"]) {
    byId(id).textContent = "—";
  }
}

async function queryAt(command, onComplete, options = {}) {
  if (baudSelfTestActive && !options.quiet) throw new Error("波特率自检进行中，请等待完成");
  if (pendingQuery) throw new Error("请等待当前查询结束");
  const prefix = options.prefix ?? command.split("=")[0].replace(/^AT/, "").replace(/\?$/, "");
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
  const capturedGen = wiredSessionGen;
  pendingQuery = {
    command,
    prefix: prefix === "+MCUQUEUE" ? "+MCUSTAT" : prefix,
    matched: false,
    lines: [],
    errorCode: null,
    quiet: Boolean(options.quiet),
    sessionGen: capturedGen,
    onComplete
  };
  if (command === "AT+MCUSELFTEST?" && !options.quiet) renderSelfTest("等待设备应答");
  byId("queryResponse").textContent = "—";
  byId("queryMessage").textContent = `${command} · ${t("等待设备应答")}`;
  byId("queryMessage").className = "";
  queryTimer = setTimeout(() => {
    if (!pendingQuery || pendingQuery.sessionGen !== capturedGen || capturedGen !== wiredSessionGen) return;
    if (pendingQuery?.command === "AT+MCUSTAT?") pendingModemAfterMode = null;
    if (pendingQuery && !pendingQuery.quiet) finishQueryStatus(pendingQuery, false);
    pendingQuery?.onComplete?.(null, { ok: false, errorCode: null, timeout: true, lines: pendingQuery.lines });
    pendingQuery = null;
    queryTimer = null;
    setCommandInFlight(false);
    byId("queryMessage").textContent = t("查询超时：请检查波特率、连接和模式1维护状态");
    byId("queryMessage").className = "error";
  }, timeoutMs);
  try {
    await sendAt(command, {
      allowDuringBaudSelfTest: Boolean(options.quiet),
      coordTxId: options.coordTxId ?? null,
      commandTimeoutMs: timeoutMs + 500,
      expectedSessionGen: capturedGen
    });
  } catch (error) {
    const failedQuery = pendingQuery;
    if (queryTimer !== null) clearTimeout(queryTimer);
    queryTimer = null;
    pendingQuery = null;
    setCommandInFlight(false);
    if (failedQuery && !failedQuery.quiet) finishQueryStatus(failedQuery, false);
    byId("queryMessage").textContent = t("查询发送失败");
    byId("queryMessage").className = "";
    byId("queryResponse").textContent = "—";
    throw error;
  }
}

function execLocalAt(command, prefix, timeoutMs = 4000, options = {}) {
  return new Promise((resolve, reject) => {
    const captureRaw = Boolean(baudSelfTestActive && typeof client?.addEventListener === "function");
    const rawChunks = [];
    const onRawRx = ev => {
      if (ev?.detail instanceof Uint8Array && ev.detail.length > 0) {
        rawChunks.push(ev.detail);
      }
    };
    if (captureRaw) client.addEventListener("rx", onRawRx);
    const cleanup = () => {
      if (captureRaw) client.removeEventListener("rx", onRawRx);
    };
    queryAt(
      command,
      (data, meta = {}) => {
        cleanup();
        let rawLines = meta.lines ?? [];
        if (captureRaw && rawChunks.length > 0) {
          let total = 0;
          for (const c of rawChunks) total += c.length;
          const merged = new Uint8Array(total);
          let off = 0;
          for (const c of rawChunks) { merged.set(c, off); off += c.length; }
          rawLines = new TextDecoder("utf-8", { fatal: false }).decode(merged).split(/\r?\n/);
        }
        resolve({
          ok: Boolean(meta.ok),
          data: data ?? null,
          errorCode: meta.errorCode ?? null,
          timeout: Boolean(meta.timeout),
          lines: meta.lines ?? [],
          rawLines
        });
      },
      { prefix, timeoutMs, quiet: true, coordTxId: options.coordTxId ?? null }
    ).catch(err => {
      cleanup();
      reject(err);
    });
  });
}

async function execDiagAtWithRetry(command, prefix, timeoutMs = 4000, options = {}) {
  const before = client.recoverableLineErrors ?? 0;
  const first = await execLocalAt(command, prefix, timeoutMs, options);
  if (first?.ok) return first;
  const after = client.recoverableLineErrors ?? 0;
  if (after > before && client.connected && !options.isCancelled?.()) {
    await new Promise(resolve => setTimeout(resolve, 80));
    return execLocalAt(command, prefix, timeoutMs, options);
  }
  return first;
}

function renderSelfTest(summary, items = [], sn = "") {
  byId("selfTestSummary").textContent = sn ? `${t(summary)} · SN: ${sn}` : t(summary);
  const list = byId("selfTestItems");
  list.replaceChildren(...items.map(([label, value, fault]) => {
    const item = document.createElement("li");
    item.textContent = `${t(label)}：${t(value)}`;
    item.classList.toggle("self-test-fault", fault);
    return item;
  }));
  list.hidden = items.length === 0;
}

function buildCoreSelfTestRows(value) {
  const rows = [
    ["外置 NOR", value.nor_ready ? t("可用") : t("初始化或分区异常"), !value.nor_ready],
    ["离线存储", value.queue_ready ? t("可用") : t("不可用"), !value.queue_ready],
    ["配置", value.config_saved === true ? t("已加载保存配置") : t("未加载保存配置"), false],
    ["GNSS", value.gnss_valid === true ? t("定位有效") : t("未定位"), false],
    ["NTN 入网", t(registrationLabel(value.registered)), false]
  ];
  if (Number.isInteger(value.ntn_error) && value.ntn_error !== 0) {
    rows.push(["NTN 最近错误码", String(value.ntn_error), false]);
  }
  return rows;
}

function finishQueryStatus(query, ok) {
  if (query.command === "AT+MCUSELFTEST?") {
    const value = ok ? query.data : null;
    if (typeof value?.nor_ready !== "boolean" || typeof value.queue_ready !== "boolean") {
      renderSelfTest("自检未完成，请确认连接和固件支持");
      return;
    }
    if (value.nor_ready) byId("bootDiagnostic").hidden = true;
    const fault = !value.nor_ready || !value.queue_ready;
    renderSelfTest(fault ? "检测到存储异常" : "存储检查通过", buildCoreSelfTestRows(value), value.sn);
    return;
  }
  const network = query.command === "AT+CEREG?";
  if (!network && query.command !== "AT+CPIN?") return;
  const value = network ? parseRegistration(query.lines.join("\n")) : parseSimState(query.lines.join("\n"));
  byId(network ? "networkValue" : "simValue").textContent = ok && value !== null
    ? t(network ? registrationLabel(value) : simStateLabel(value)) : t("查询失败，状态未知");
}

async function queryModemStatus(sim = false) {
  if (pendingMaintenance || pendingBaud || baudSwitching || commandInFlight || pendingQuery) throw new Error("当前通道忙，请稍后查询");
  byId(sim ? "simValue" : "networkValue").textContent = t("等待设备应答");
  if (effectiveMode === null) {
    pendingModemAfterMode = sim;
    await queryAt("AT+MCUSTAT?");
    return;
  }
  if (effectiveMode !== 0) throw new Error("当前为模式1，请使用蓝牙App查询NTN和SIM状态");
  await queryAt(sim ? "AT+CPIN?" : "AT+CEREG?");
}

function continueModemQueryAfterMode(command, ok) {
  if (command !== "AT+MCUSTAT?" || pendingModemAfterMode === null) return;
  const sim = pendingModemAfterMode;
  pendingModemAfterMode = null;
  if (!ok || effectiveMode === null) {
    byId(sim ? "simValue" : "networkValue").textContent = t("查询失败，状态未知");
    return;
  }
  if (effectiveMode !== 0) {
    showTransientActionError(new Error("当前为模式1，请使用蓝牙App查询NTN和SIM状态"));
    return;
  }
  void runAction(() => queryModemStatus(sim));
}

function stopNetworkRefresh() {
  if (networkRefreshTimer !== null) clearInterval(networkRefreshTimer);
  networkRefreshTimer = null;
  byId("networkAutoRefresh").checked = false;
}

function isActiveReconfirmQuery(expectedCommands) {
  if (!pendingQuery || pendingQuery.sessionGen !== wiredSessionGen) return false;
  return expectedCommands.includes(pendingQuery.command);
}

function updateQueryResponse(line) {
  if (!pendingQuery) return;
  if (pendingQuery.sessionGen !== undefined && pendingQuery.sessionGen !== wiredSessionGen) {
    return;
  }
  if (line.includes(`${pendingQuery.prefix}:`)) {
    pendingQuery.matched = true;
    const data = extractJsonResponse(line, pendingQuery.prefix);
    pendingQuery.data = data;
    pendingQuery.lines.push(data ? `${pendingQuery.prefix}:\n${JSON.stringify(data, null, 2)}` : line);
  } else if (/\+MCUERROR:\s*\d+/.test(line)) {
    const codeMatch = line.match(/\+MCUERROR:\s*(\d+)/);
    if (codeMatch) pendingQuery.errorCode = Number(codeMatch[1]);
    pendingQuery.lines.push(line);
  } else if (!/^(ERROR|\+CME ERROR:.*|\+CMS ERROR:.*)$/.test(line) && !(line === "OK" && pendingQuery.matched)) {
    return;
  } else {
    const completedCommand = pendingQuery.command;
    const completedOk = line === "OK";
    finishQueryStatus(pendingQuery, line === "OK");
    pendingQuery.lines.push(line);
    byId("queryMessage").textContent = `${pendingQuery.command} · ${t(line === "OK" ? "查询成功" : "设备返回错误")}`;
    byId("queryMessage").className = line === "OK" ? "" : "error";
    clearTimeout(queryTimer);
    queryTimer = null;
    const lines = pendingQuery.lines;
    const errorCode = pendingQuery.errorCode ?? null;
    pendingQuery.onComplete?.(completedOk ? pendingQuery.data : null, { ok: completedOk, errorCode, lines });
    if (completedCommand === "AT+MCUBTNAME?" && completedOk && pendingQuery.data) {
      updateWiredBtIdentity(pendingQuery.data);
    }
    if (maintenanceConfirmed && completedOk && /^AT\+MCU/.test(completedCommand)) {
      maintenanceLastActivityMs = Date.now();
    }
    if (completedOk && pendingQuery.matched && (completedCommand === "AT+MCUSTAT?" || completedCommand === "AT+MCUMODE?")) {
      const qData = pendingQuery.data;
      const confirmedMode = completedCommand === "AT+MCUSTAT?"
        ? (qData?.mode ?? qData?.work_mode)
        : qData?.effective;
      if (confirmedMode === 0 || confirmedMode === 1) {
        effectiveMode = confirmedMode;
        visibilityReconfirmRequired = false;
        stageIdentityInvalidated = false;
        if (confirmedMode !== 0) stopNetworkRefresh();
        setControls(client.connected);
        renderEnvStageBar();
      }
    }
    pendingQuery = null;
    byId("queryResponse").textContent = lines.join("\n");
    continueModemQueryAfterMode(completedCommand, completedOk);
    return;
  }
  byId("queryResponse").textContent = pendingQuery.lines.join("\n");
}

function updateStatusFromResponse(line) {
  const version = extractJsonResponse(line, "+MCUVER");
  if (version) {
    if (!btBaudCoordLock && wiredBtContext.connected && typeof version.uid === "string" && version.uid.trim()) {
      const nextUid = normalizeUid24(version.uid) || version.uid.trim().toUpperCase();
      const prevUid = normalizeUid24(wiredBtContext.mcuUid);
      if (prevUid && nextUid && prevUid !== nextUid) {
        handleWiredIdentityChange(`UID ${prevUid} -> ${nextUid}`);
      }
      wiredBtContext.mcuUid = nextUid;
      pushWiredBtContext();
    }
    byId("firmwareValue").textContent = version.fw ?? "—";
    byId("hardwareValue").textContent = version.hw ?? "—";
    byId("buildValue").textContent = version.build ?? "—";
    renderEnvStageBar();
  }
  const gnss = extractJsonResponse(line, "+MCUGNSS");
  if (gnss) byId("gnssValue").textContent = gnss.valid === true ? t("定位有效") : gnss.valid === false ? t("未定位") : "—";
  const rxMode = extractJsonResponse(line, "+MCURXMODE");
  if (rxMode) byId("rxModeValue").textContent = `${rxMode.name ?? rxMode.saved ?? "—"} (${t("实际生效")}: ${rxMode.effective ?? "—"})`;
  if (line.startsWith("+MCUTIME:")) {
    const [valid, utc] = line.slice("+MCUTIME:".length).split(",");
    byId("timeValue").textContent = valid === "1" && utc ? utc : t("时间无效");
  }
  const status = extractJsonResponse(line, "+MCUSTAT");
  if (!status) return;
  const mode = status.mode ?? status.work_mode;
  const needsReconfirm = visibilityReconfirmRequired || stageIdentityInvalidated;
  if (mode === 0 || mode === 1) {
    if (needsReconfirm) {
      // Do NOT let an unassociated/late +MCUSTAT frame lift the reconfirm gate.
      // Only an active AT+MCUSTAT? query in the current sessionGen clears it on matching OK.
      if (!isActiveReconfirmQuery(["AT+MCUSTAT?"])) {
        appendSystem("已忽略待重新确认期间的非关联 +MCUSTAT 回包（常规升级门禁保持锁定）");
        return;
      }
    } else {
      effectiveMode = mode;
      if (mode !== 0) stopNetworkRefresh();
      setControls(client.connected);
      renderEnvStageBar();
    }
  }
  byId("modeValue").textContent = mode === 0 ? t("模式0 · AT透传") : mode === 1 ? t("模式1 · RAW上行") : mode ?? "—";
  const registration = ["未注册", "已注册（本地）", "正在搜网", "注册被拒", "网络状态未知", "已注册（漫游）"];
  byId("ntnValue").textContent = typeof status.registered === "boolean"
    ? t(status.registered ? "已注册" : "未注册")
    : t(registration[status.registered] ?? "网络状态未知");
  byId("socketValue").textContent = status.socket_open === true ? "OPEN" : status.socket_open === false ? "CLOSED" : "—";
  byId("flashValue").textContent = status.flash_pending ?? status.flash_used ?? "—";
  byId("gnssValue").textContent = status.gnss_valid === true ? t("定位有效") : status.gnss_valid === false ? t("未定位") : "—";
  byId("errorValue").textContent = status.last_error ?? "0";
}

function stopBtNamePoll() {
  if (btNamePoll) clearInterval(btNamePoll);
  btNamePoll=null;
}
function startBtNamePoll() {
  stopBtNamePoll();btNamePollUntil=Date.now()+20000;
  btNamePoll=setInterval(() => {
    if (!client.connected || Date.now()>btNamePollUntil) {stopBtNamePoll();return;}
    void runAction(() => sendAt("AT+MCUBTNAME?"));
  },2500);
}
function showBootDiagnostic(line) {
  const bootDiagnostic = byId("bootDiagnostic");
  if (line.includes("BOOT2 WARN NOR_INIT_FALLBACK_PRIMARY")) {
    bootDiagnostic.textContent = t("外置 NOR 初始化失败，终端正尝试启动片内固件");
    bootDiagnostic.hidden = false;
  } else if (line.includes("BOOT2 ERROR NOR_INIT")) {
    bootDiagnostic.textContent = t("外置 NOR 初始化失败，终端停在 BL2");
    bootDiagnostic.hidden = false;
  }
}

function updateWiredBtIdentity(btName) {
  wiredBtContext.sessionId = client.sessionId || wiredIdentitySessionId || (client.connected ? 1 : 0);
  wiredBtContext.appliedName = String(btName.applied ?? "").trim();
  wiredBtContext.desiredName = String(btName.desired ?? "").trim();
  wiredBtContext.btState = String(btName.state ?? "").trim();
  wiredBtContext.mac = String(btName.mac ?? "").trim();
  wiredBtContext.updatedAt = new Date().toISOString();
  pushWiredBtContext();
}

function processLine(rawLine) {
  const line = rawLine.replace(/^[\uFFFD\u0000-\u001f]+/, "").trim();
  if (!line) return;
  showBootDiagnostic(line);
  if (/^(OK|ERROR|\+CME ERROR:.*|\+CMS ERROR:.*)$/.test(line)) setCommandInFlight(false);
  if (line.includes("[BOOT] NTN-Terminal started")) {
    setCommandInFlight(false);
    resetQuery("设备已重启，请重新查询");
    resetTelemetry();
    clearWiredBtIdentity();
    clearPendingBaud();
    invalidateMaintenanceSession("维护状态未知");
  }
  const btName=extractJsonResponse(line,"+MCUBTNAME");
  if (btName) {
    byId("btNameState").textContent=`${btName.mode} · ${btName.source} · ${btName.state}${btName.state==="DEFERRED" ? t("（已写入蓝牙 VM，断开蓝牙连接后自动生效）") : ""}`;
    byId("btNameActual").textContent=`Desired: ${btName.desired}\nApplied: ${btName.applied}\nMAC: ${btName.mac} · Error: ${btName.last_error}`;
    updateWiredBtIdentity(btName);
    if (btName.state==="APPLIED" || btName.state==="SAVE_FAILED" || btName.state==="INVALID_NAME") stopBtNamePoll();
  }
  const identity=extractJsonResponse(line,"+MCUBTIDENT");
  if (identity) {
    const nextUid = identity.mcu_uid ? (normalizeUid24(identity.mcu_uid) || String(identity.mcu_uid).trim()) : "";
    const prevUid = normalizeUid24(wiredBtContext.mcuUid);
    const nextMac = identity.mac ? String(identity.mac).trim().toUpperCase() : "";
    const prevMac = wiredBtContext.mac ? String(wiredBtContext.mac).trim().toUpperCase() : "";
    if (!btBaudCoordLock && wiredBtContext.connected && (
      (prevUid && nextUid && prevUid !== nextUid) ||
      (prevMac && nextMac && prevMac !== nextMac)
    )) {
      handleWiredIdentityChange(prevUid && nextUid && prevUid !== nextUid ? `UID ${prevUid} -> ${nextUid}` : `MAC ${prevMac} -> ${nextMac}`);
    }
    byId("btNameIdentity").textContent=`Terminal SN: ${identity.terminal_sn}\nModem SN: ${identity.modem_sn}\nIMEI: ${identity.imei}`;
    wiredBtContext.sessionId = client.sessionId || wiredIdentitySessionId || (client.connected ? 1 : 0);
    wiredBtContext.terminalSn = String(identity.terminal_sn ?? "").trim();
    wiredBtContext.modemSn = String(identity.modem_sn ?? "").trim();
    wiredBtContext.imei = String(identity.imei ?? "").trim();
    if (nextUid) wiredBtContext.mcuUid = nextUid;
    if (identity.mac) wiredBtContext.mac = String(identity.mac).trim();
    wiredBtContext.updatedAt = new Date().toISOString();
    pushWiredBtContext();
    renderEnvStageBar();
  }
  const pending = extractJsonResponse(line, "+MCUPENDING");
  const applied = extractJsonResponse(line, "+MCUAPPLY");
  const baud = extractJsonResponse(line, "+MCURS232");
  if (Number.isInteger(baud?.effective_baud) && SUPPORTED_RS232_BAUDS.has(baud.effective_baud)) {
    knownDeviceBaud = baud.effective_baud;
  } else if (applied?.state === "APPLIED" && Number.isInteger(applied.baud) && SUPPORTED_RS232_BAUDS.has(applied.baud)) {
    knownDeviceBaud = applied.baud;
  }
  if (applied?.state === "APPLIED" && typeof applied.persisted === "boolean") {
    const status = byId("configWriteStatus");
    status.hidden = false;
    setBadge(status, applied.persisted ? "配置已生效并保存至 Flash" : "配置已临时生效，重启后失效",
      applied.persisted ? "ok" : "warn");
  }
  if (!baudSelfTestActive && ((applied?.state === "APPLIED" && applied.baud === client.baudRate && applied.persisted === true)
      || (baud && baud.effective_baud === client.baudRate && baud.persisted === true))) {
    localStorage.setItem("ntn.pc.baud", String(client.baudRate));
  }
  if (pending?.action === "RS232_BAUD" && pending.baud === pendingBaud && !baudSwitching) {
    void performBaudSwitch(pendingBaud);
  }
  if (pendingBaud !== null && !baudSwitching && applied?.state === "APPLIED" && applied.baud === pendingBaud) {
    clearPendingBaud();
  }
  const mode = extractJsonResponse(line, "+MCUMODE");
  const reportedMode = applied?.mode ?? mode?.effective;
  const needsReconfirm = visibilityReconfirmRequired || stageIdentityInvalidated;
  if (reportedMode === 0 || reportedMode === 1) {
    if (needsReconfirm) {
      if (!isActiveReconfirmQuery(["AT+MCUMODE?"])) {
        appendSystem("已忽略待重新确认期间的非关联模式回包（常规升级门禁保持锁定）");
      }
    } else {
      effectiveMode = reportedMode;
      if (reportedMode !== 0) stopNetworkRefresh();
      setControls(client.connected);
      renderEnvStageBar();
    }
  }
  if (!needsReconfirm && (applied?.mode === 0 || mode?.effective === 0)) {
    invalidateMaintenanceSession("RAW/普通模式");
  }
  if (pendingMaintenance && maintenanceRequestSessionGen === wiredSessionGen && typeof applied?.pc_config === "boolean") {
    maintenanceResponseMatched = applied.pc_config === (pendingMaintenance === "enter");
  }
  const maintenance = extractJsonResponse(line, "+MCUCFG");
  if (typeof maintenance?.active === "boolean") {
    if (!maintenance.active) {
      maintenanceConfirmed = false;
      maintenanceLastActivityMs = 0;
    }
    setBadge(byId("maintenanceBadge"), maintenance.active ? "维护模式" : "RAW/普通模式", maintenance.active ? "warn" : "");
    setControls(client.connected);
  }
  if (line === "OK" && pendingMaintenance && maintenanceRequestSessionGen === wiredSessionGen && maintenanceResponseMatched) {
    const active = pendingMaintenance === "enter";
    maintenanceConfirmed = active;
    maintenanceLastActivityMs = active ? Date.now() : 0;
    if (active) {
      visibilityReconfirmRequired = false;
      stageIdentityInvalidated = false;
    }
    setBadge(byId("maintenanceBadge"), active ? "维护模式" : "RAW/普通模式", active ? "warn" : "");
    clearPendingMaintenance();
    setControls(client.connected);
    renderEnvStageBar();
    if (active && effectiveMode === null && client.connected) {
      setTimeout(() => {
        if (maintenanceConfirmed && effectiveMode === null && client.connected && !pendingQuery && !baudSelfTestActive) {
          void execLocalAt("AT+MCUMODE?", "+MCUMODE", 1500).catch(() => {});
        }
      }, 0);
    }
  }
  if (line === "ERROR") {
    if (lastRequestIsName) {
      stopBtNamePoll();lastRequestIsName=false;
      byId("btNameState").textContent=t("名称请求失败，请检查固件支持和连接状态");
    }
    if (pendingMaintenance) {
      clearPendingMaintenance();
      maintenanceConfirmed = false;
      maintenanceLastActivityMs = 0;
    }
    if (!baudSwitching) clearPendingBaud();
  }
  updateStatusFromResponse(line);
  updateQueryResponse(line);
}

function consumeText(bytes) {
  const decoded = decoder.decode(bytes, { stream: true });
  textStream += decoded;
  const lines = textStream.split(/\r\n|\r|\n/);
  textStream = lines.pop() ?? "";
  lines.forEach(processLine);
}

function guardNoBluetoothConflict(actionName = "有线串口操作", { coordTxId = null } = {}) {
  if (btBaudCoordLock) {
    if (coordTxId !== null && coordTxId === btBaudCoordLock.txId && btBaudCoordLock.phase !== "bt_writing") {
      if (btPageController?.isBleSessionBusy?.() || btPageController?.confirmingAction ||
          btPageController?.selfTestBusy || btPageController?.modemBusy || btPageController?.gnssBusy) {
        throw new Error(`蓝牙无线控制台存在并发操作，已阻止${actionName}`);
      }
      return;
    }
    throw new Error(`蓝牙正在协调修改当前终端 RS232 波特率，已暂停${actionName}，请等待改速完成`);
  }
  if (btPageController?.isBusy?.()) {
    throw new Error(`蓝牙无线控制台当前有未完成事务（握手/固件升级/Loader等待/待回读或业务指令），为避免同终端冲突，请等待其完成或退出后再执行${actionName}`);
  }
}

async function sendBytes(bytes, note = "", options = {}) {
  if (otaInput) throw new Error("固件升级正在使用串口");
  if (baudSelfTestActive && !options.allowDuringBaudSelfTest) throw new Error("波特率自检进行中，禁止并发发送");
  if (options.expectedSessionGen !== undefined && options.expectedSessionGen !== wiredSessionGen) {
    throw new Error("串口会话状态已变更，已取消发送旧指令（0 字节发送）");
  }
  guardNoBluetoothConflict("有线串口指令发送", options);
  setCommandInFlight(true, options.commandTimeoutMs ?? 5500);
  try { await client.write(bytes); }
  catch (error) { setCommandInFlight(false); throw error; }
  appendLog("TX", bytes, note);
}

async function sendAt(command, options = {}) {
  lastRequestIsName=/^AT\+MCUBT/.test(command);
  await sendBytes(buildAtBytes(command), "AT", options);
}

async function runAction(action, options = {}) {
  try {
    await action();
  } catch (error) {
    const diag = buildSerialDiagSuffix(error, { stage: options.stage });
    appendSystem(`错误：${error.message ?? error}${options.connection ? ` ${diag}` : ""}`);
    if (options.connection) {
      const { zh, rawSuffix } = serialErrorParts(error, { stage: options.stage });
      setConnectionMessage(zh, "error", rawSuffix);
    } else {
      showTransientActionError(error);
    }
  }
}

client.addEventListener("rx", event => {
  if (otaInput) {
    otaInput.push(event.detail);
    return;
  }
  appendLog("RX", event.detail);
  if (extensionExclusive) return;
  consumeText(event.detail);
});
client.addEventListener("error", event => {
  const err = event.detail;
  const diag = buildSerialDiagSuffix(err);
  appendSystem(`串口异常：${err?.message ?? err} ${diag}`);
  const { zh, rawSuffix } = serialErrorParts(err);
  setConnectionMessage(zh, "error", rawSuffix);
});
client.addEventListener("state", event => {
  const state = event.detail;
  const lifecycle = state.state ?? (state.connected ? "connected" : "disconnected");
  setControls(Boolean(state.connected));
  if (lifecycle === "opening") {
    stageOpenState = "opening";
    setBadge(byId("connectionBadge"), "正在打开串口", "warn");
    renderEnvStageBar();
    return;
  }
  if (lifecycle === "closing") {
    setBadge(byId("connectionBadge"), "正在释放串口", "warn");
    if (!btBaudCoordLock && state.unexpected) {
      const { zh, rawSuffix } = state.error
        ? serialErrorParts(state.error)
        : { zh: "串口读取异常中断，正在释放当前会话以便重连。", rawSuffix: "" };
      setConnectionMessage(zh, "error", rawSuffix);
    }
    return;
  }
  if (lifecycle === "cleanup_failed" || state.cleanupFailed) {
    stageOpenState = "cleanup_failed";
    resetWiredBtContext();
    setCommandInFlight(false);
    stopBtNamePoll();
    stopNetworkRefresh();
    clearPendingBaud();
    clearPendingMaintenance();
    setBadge(byId("connectionBadge"), "释放失败", "error");
    const { zh, rawSuffix } = serialErrorParts(state.error ?? new Error("端口释放失败"), { stage: "close" });
    appendSystem(`串口释放失败：${rawSuffix}`);
    setConnectionMessage(zh, "error", rawSuffix);
    renderEnvStageBar();
    return;
  }
  if (state.connected) {
    if (!baudSelfTestReopening) {
      wiredSessionGen += 1;
      visibilityReconfirmRequired = false;
    }
    stageOpenState = "open";
    stageIdentityInvalidated = false;
    wiredIdentitySessionId = state.sessionId || (wiredIdentitySessionId + 1);
    const usb = state.info ?? {};
    const identity = usb.usbVendorId !== undefined
      ? `VID:${usb.usbVendorId.toString(16).padStart(4, "0")} PID:${(usb.usbProductId ?? 0).toString(16).padStart(4, "0")}`.toUpperCase()
      : t("已人工确认串口");
    stagePortTypeState = usb.usbVendorId !== undefined || state.classified?.kind === "usb"
      ? { kind: "usb", label: identity }
      : { kind: "untyped_confirmed", label: identity };
    setBadge(byId("connectionBadge"), `${state.baudRate} · 已连接`, "ok");
    byId("portInfo").textContent = identity;
    if (!baudSelfTestReopening) {
      appendSystem(`串口已连接：${state.baudRate} 8N1`);
      if (knownDeviceBaud && Number(state.baudRate) && knownDeviceBaud !== Number(state.baudRate)) {
        setConnectionMessage(
          `串口已连接，但波特率可能不一致（电脑 ${state.baudRate} / 设备 ${knownDeviceBaud}）。`,
          "warn"
        );
      } else {
        setConnectionMessage(`已连接 ${identity}，当前串口参数：${state.baudRate}、8N1、无流控。`, "ok");
      }
      Object.assign(wiredBtContext, {
        connected: true,
        sessionId: wiredIdentitySessionId,
        portLabel: identity,
        baudRate: Number(state.baudRate) || 0,
        appliedName: "",
        desiredName: "",
        btState: "",
        mac: "",
        mcuUid: "",
        terminalSn: "",
        modemSn: "",
        imei: "",
        updatedAt: ""
      });
      pushWiredBtContext();
      void refreshAuthorizedPortCount();
    }
    renderEnvStageBar();
  } else {
    if (baudSelfTestReopening && !state.unexpected) {
      setCommandInFlight(false);
      textStream = "";
      decoder.decode();
      return;
    }
    stageOpenState = state.openFailed ? "open_failed" : "closed";
    if (!state.openFailed) {
      stagePortTypeState = { kind: "none", label: "" };
    }
    wiredSessionGen += 1;
    visibilityReconfirmRequired = false;
    stageIdentityInvalidated = false;
    resetWiredBtContext();
    setCommandInFlight(false);
    stopBtNamePoll();
    byId("btNameState").textContent=t("连接后查询名称");
    byId("btNameActual").textContent="";byId("btNameIdentity").textContent="";
    clearPendingBaud();
    clearPendingMaintenance();
    textStream = "";
    resetQuery("串口已断开，请重新连接并查询");
    resetTelemetry();
    byId("bootDiagnostic").hidden = true;
    decoder.decode();
    readableLog.endReceive();
    invalidateMaintenanceSession("维护状态未知");
    setBadge(byId("connectionBadge"), "串口未连接");
    renderEnvStageBar();
    if (btBaudCoordLock) {
      if (!otaReopening) otaInput?.close();
      return;
    }
    if (state.openFailed) {
      return;
    }
    if (!state.unexpected) {
      if (!otaReopening) otaInput?.close();
      setConnectionMessage("串口已断开，可重新连接已授权串口。", "info");
    }
    if (state.unexpected) {
      otaInput?.close();
      if (state.error) {
        const { zh, rawSuffix } = serialErrorParts(state.error);
        appendSystem(`串口异常已释放：${rawSuffix}`);
        setConnectionMessage(zh, "error", rawSuffix);
      } else {
        appendSystem("串口意外断开并已释放，请检查连接后重试");
        setConnectionMessage("串口意外断开，已释放端口；请检查 USB 连接和波特率后重新连接。", "error");
      }
    }
  }
});

async function upgradeNtn(action) {
  guardNoBluetoothConflict("有线 NTN 固件升级");
  if (!client.connected) throw new Error("请先连接串口");
  if (otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight) {
    throw new Error("串口有操作正在执行");
  }
  ensureDiagSafeChannel();
  const startSessionGen = wiredSessionGen;

  const status = byId("ntnUpgradeStatus");
  const progress = byId("ntnUpgradeProgress");
  const cacheStatus = byId("ntnCacheStatus");
  const cacheProgress = byId("ntnCacheProgress");
  const describe = ["等待设备", "进入 BootROM 并检测读回", "校验或上传 NOR 缓存",
    "安装与读回 E31", "安装与读回 DSP", "安装与读回二级 Boot", "安装与读回 NV",
    "提交与读回分区表", "重启并查询 NTN 版本"];
  const update = ({ phase, done, total, state }) => {
    if (phase === 2) {
      if (state === NTN_STATE.READY) {
        cacheProgress.value = 100;
        cacheStatus.textContent = t("缓存校验通过 · READY");
      } else if (total) {
        cacheProgress.value = 100 * done / total;
        cacheStatus.textContent = `${t("正在上传固件缓存")} · ${done} / ${total} B`;
      }
      return;
    }
    status.textContent = t(describe[phase] ?? describe[0]);
    if (phase >= 3) progress.value = total ? 100 * done / total : 0;
    if (total && phase >= 3) status.textContent += ` · ${done} / ${total} B`;
  };
  let session;
  const appBaud = client.baudRate;
  const input = new OtaInput();
  otaInput = input;
  progress.value = 0;
  cacheProgress.value = 0;
  const cacheMessage = {
    install: "正在校验所选 NTN 固件",
    recover: "使用现有缓存",
    probe: "只读检测，无需上传固件"
  };
  cacheStatus.textContent = t(cacheMessage[action]);
  status.textContent = t("正在准备 NTN 操作");
  stopNetworkRefresh();
  stopBtNamePoll();
  setControls(true);
  try {
    if (wiredSessionGen !== startSessionGen) {
      throw new Error("会话状态已变更，已取消 NTN 升级探测（0 字节发送）");
    }
    status.textContent = t("正在查询 MCU 的 NTN 升级能力");
    const capability = await queryNtnCapability(client, input, { log: appendSystem });
    if (!capability?.supported || !capability.storage_ready) throw new Error("MCU 未开放 NTN 升级或外置 NOR 未就绪");
    const wire = capability.wire ?? 1;
    const selectedFiles = action === "install" ? ntnSelectedFiles() : null;
    const allowDeflate = wire >= 4 && capability.deflate === true;
    const pkg = selectedFiles ? await prepareNtnPackage(selectedFiles, wire, { compress: allowDeflate }) : null;
    if (pkg?.profile >= 0x10 && wire < 2) throw new Error("逐项选择需要更新 MCU 固件");
    status.textContent = t("正在建立 MCU 升级会话");
    const opened = await openNtnUpgradeSession(client, input, {
      log: appendSystem,
      windowSize: wire >= 4 ? Math.min(2, Math.max(1, Number(capability.window) || 1)) : 1,
      allowReuse: wire >= 4
    });
    session = opened.session;
    const initial = opened.status;
    if (action === "recover" && initial.state === NTN_STATE.READY) {
      cacheProgress.value = 100;
      cacheStatus.textContent = t("缓存校验通过 · READY");
    }
    if (initial.busy) {
      if (action !== "recover") throw new Error("设备已有 NTN 操作进行中");
      const result = await session.wait(update);
      if (result.state !== NTN_STATE.COMPLETE) throw new Error("设备操作结束，请查询 NTN 升级状态");
    } else if (action === "probe") {
      status.textContent = t("进入 BootROM 并检测读回");
      await session.probe(update);
    } else {
      if (pkg) {
        appendSystem(`使用当前串口波特率 ${appBaud} bps 上传固件`);
        try {
          await session.stage(pkg, update);
        } catch (error) {
          if (error?.code !== 15 || !pkg.compressed) throw error;
          appendSystem("MCU 解压内存不足，正在回退为原始格式");
          const rawPkg = await prepareNtnPackage(selectedFiles, wire, { compress: false });
          await session.stage(rawPkg, update);
        }
        cacheProgress.value = 100;
        cacheStatus.textContent = t("缓存校验通过 · READY");
      }
      await session.install(update);
    }
    progress.value = 100;
    status.textContent = action === "probe" ? t("BootROM B5.0 与 E31 非零地址读回通过") :
      [t("NTN 安装完成，版本检查通过"), pkg?.version].filter(Boolean).join(" · ");
  } catch (error) {
    if (action === "install" && cacheProgress.value < 100) {
      cacheStatus.textContent = `${t("缓存阶段中断")} · ${cacheProgress.value.toFixed(1)}%`;
    }
    status.textContent = `${t("NTN 操作失败")} · ${t(error.message)}`;
    throw error;
  } finally {
    if (session && client.connected && !input.closed) {
      await session.close().catch(() => {});
    }
    input.close();
    otaInput = null;
    setControls(client.connected);
  }
}

function ntnSelectedFiles() {
  const selected = {};
  for (const [key, checkbox, picker] of [
    ["E31", "ntnSelectE31", "ntnFileE31"], ["DSP", "ntnSelectDsp", "ntnFileDsp"],
    ["BOOT", "ntnSelectBoot", "ntnFileBoot"], ["NV", "ntnSelectNv", "ntnFileNv"]
  ]) {
    if (!byId(checkbox).checked) continue;
    const file = byId(picker).files[0];
    if (!file) throw new Error(`请为已勾选的 ${key} 选择固件文件`);
    selected[key] = file;
  }
  return selected;
}

async function upgradeMcu(recovery) {
  guardNoBluetoothConflict("有线 MCU 固件升级");
  if (!recovery) {
    if (!client.connected) throw new Error("请先连接串口");
    if (otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight) {
      throw new Error("串口有操作正在执行");
    }
    ensureDiagSafeChannel();
  }
  const startSessionGen = wiredSessionGen;
  const file = byId("mcuOtaFile").files[0];
  const isHex = file?.name.toLowerCase().endsWith(".hex");
  if (!file || file.size > (isHex ? 2 * 1024 * 1024 : 0x5c000))
    throw new Error("请选择整机 HEX 或 App 签名 BIN");
  const image = isHex ? extractReleaseApp(await file.text()) : new Uint8Array(await file.arrayBuffer());
  inspectMcuPackage(image);
  if (!recovery) {
    if (wiredSessionGen !== startSessionGen) {
      throw new Error("读取升级包期间会话状态已变更，已取消发送（0 字节发送）");
    }
    ensureDiagSafeChannel();
  }
  if (otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight) throw new Error("串口有操作正在执行");

  const progress = byId("mcuOtaProgress");
  const status = byId("mcuOtaStatus");
  const appBaud = client.baudRate;
  const rawMode = effectiveMode === 1;
  const encode = value => new TextEncoder().encode(value);
  otaInput = new OtaInput(line => {
    showBootDiagnostic(line);
    appendSystem(line);
  });
  otaCanCancel = true;
  otaBinaryTransfer = false;
  setControls(client.connected);
  stopNetworkRefresh();
  stopBtNamePoll();
  resetQuery();
  progress.value = 0;
  async function reopenOtaBaud(baud) {
    otaReopening = true;
    try {
      await client.reopen(baud);
    } finally {
      otaReopening = false;
    }
  }
  let previousBuild = null;
  const prevLineErrorRecovery = Boolean(client.lineErrorRecovery);
  client.setLineErrorRecovery?.(true);
  try {
    if (!recovery) {
      status.textContent = "读取设备升级能力";
      await client.write(buildAtBytes("AT+MCUCAP?"));
      const line = await otaInput.line(3000, value => value.startsWith("+MCUCAP:"));
      const capabilities = extractJsonResponse(line, "+MCUCAP");
      if (capabilities?.ota_storage_ready === false) {
        throw new Error("设备的外置 NOR 升级存储不可用，无法进行网页升级");
      }
      if (!capabilities?.upgrade) {
        throw new Error("设备未报告升级能力。模式 1 请先进入维护，或使用上电恢复。");
      }
      await client.write(buildAtBytes("AT+MCUOTASTAT?"));
      const prevLine = await otaInput.line(1500, value => value.startsWith("+MCUOTASTAT:")).catch(error => {
        if (otaInput.closed || error.message !== "等待设备响应超时") throw error;
        return null;
      });
      previousBuild = prevLine ? (extractJsonResponse(prevLine, "+MCUOTASTAT")?.build ?? null) : null;
      status.textContent = "业务 App 正在切换至升级引导程序";
      await client.write(buildAtBytes("AT+MCUOTA=BOOT"));
      try {
        await otaInput.line(3000, value => value.startsWith("+MCUOTA:"));
      } catch (error) {
        if (otaInput.closed || error.message !== "等待设备响应超时") throw error;
        throw new Error("业务 App 未确认升级重启命令（AT+MCUOTA=BOOT）。请检查当前业务串口波特率和 App 是否为已确认状态。");
      }
    }
    if (client.baudRate !== 19200) await reopenOtaBaud(19200);
    status.textContent = recovery ? "请重新给设备上电" : "App 已确认重启，等待 BL2 引导程序（19200 bps）";
    const deadline = Date.now() + (recovery ? 20000 : 7000);
    let ready;
    while (!ready && Date.now() < deadline) {
      await client.write(encode("NTN-MCU-OTA/1 HELLO\r\n"));
      try { ready = await otaInput.line(400, value => value.startsWith("READY ")); }
      catch (error) {
        if (otaInput.closed || error.message !== "等待设备响应超时") throw error;
      }
    }
    if (!ready) {
      if (recovery) throw new Error("上电后 20 秒内未收到 BL2 引导程序 READY。请检查 RS232 接线和 19200 bps 设置。");
      throw new Error("BL2 未进入串口升级态：业务 App 已确认重启，但 7 秒内未收到 READY。请点击“上电恢复”后断电重上电；若仍失败，请用 J-Link 全量烧录 ntn-ota-l0.hex。");
    }
    status.textContent = "正在准备片外下载区";
    const { build } = await sendMcuPackage(client, otaInput, image, ready, (sent, total) => {
      progress.value = sent * 100 / total;
      status.textContent = `已传输 ${sent} / ${total} B`;
      if (sent === total) {
        otaCanCancel = false;
        setControls(client.connected);
      }
    }, () => { otaBinaryTransfer = true; });
    status.textContent = "设备已验签，等待安装和试运行";
    if (client.baudRate !== appBaud) await reopenOtaBaud(appBaud);
    const confirmDeadline = Date.now() + 180000;
    let rawMaintEntered = false;
    let sawTargetTrial = false;
    let lastConfirmedBuild = null;
    let maintenanceAttempts = 0;
    while (Date.now() < confirmDeadline) {
      if (rawMode && !rawMaintEntered) {
        await otaInput.line(15000, line => {
          if (line.startsWith("[BOOT]")) return true;
          return false;
        }).catch(error => {
          if (otaInput.closed || error.message !== "等待设备响应超时") throw error;
        });
        if (++maintenanceAttempts > 3) throw new Error("RAW 维护入口未确认，请重新连接后查询升级状态。");
        if (await client.waitForSilence(1100, 5000)) {
          await client.write(encode("+++"));
          if (await client.waitForSilence(1100, 5000)) {
            await client.write(buildAtBytes("AT+MCUCFG=1"));
            const reply = await otaInput.line(2000, line =>
              line.startsWith("+MCUAPPLY:") && extractJsonResponse(line, "+MCUAPPLY")?.pc_config === true
            ).catch(error => {
              if (otaInput.closed || error.message !== "等待设备响应超时") throw error;
              return null;
            });
            rawMaintEntered = reply !== null;
          }
        }
        if (!rawMaintEntered) continue;
        maintenanceAttempts = 0;
      }
      await client.write(buildAtBytes("AT+MCUOTASTAT?"));
      let reply;
      try {
        reply = await otaInput.line(3000, value => {
          if (value.startsWith("[BOOT]")) {
            if (rawMode) rawMaintEntered = false;
            return false;
          }
          return value.startsWith("+MCUOTASTAT:");
        });
      } catch (error) {
        if (otaInput.closed || error.message !== "等待设备响应超时") throw error;
        continue;
      }
      const installed = extractJsonResponse(reply, "+MCUOTASTAT");
      if (installed?.confirmed === false && installed.build === build) sawTargetTrial = true;
      if (installed?.confirmed === true) lastConfirmedBuild = installed.build;
      if (installed?.confirmed === true && installed.build === build &&
          (previousBuild !== build || sawTargetTrial)) {
        /* A confirmed MCUboot trailer proves the image accepted itself, but not
         * that the business-side PC command router is live.  Probe it before
         * declaring success.  The one-shot [BOOT] banner may have been emitted
         * while Web Serial was reopening from BL2's 19200 bps channel. */
        status.textContent = `固件 ${build} 已确认，正在检查业务 App`;
        await client.write(buildAtBytes("AT+MCUCAP?"));
        const capLine = await otaInput.line(3000, value => value.startsWith("+MCUCAP:"));
        if (!extractJsonResponse(capLine, "+MCUCAP"))
          throw new Error("镜像已确认，但业务 App 启动确认失败。请重新连接后查询设备状态。");
        appendSystem(`APP_READY build=${build}（业务 App 已响应；若未显示 [BOOT]，该一次性日志已在串口切换期间发出）`);
        status.textContent = `已确认固件 ${build}`;
        return;
      }
      if (previousBuild && previousBuild !== build &&
          sawTargetTrial &&
          installed?.confirmed === true && installed.build === previousBuild) {
        throw new Error(`试运行后设备已回滚至旧版本 ${previousBuild}`);
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    if (lastConfirmedBuild) {
      throw new Error(`当前已确认构建 ${lastConfirmedBuild}，本次安装结果未能确认。请查询设备启动记录。`);
    }
    throw new Error("设备已验签，尚未确认目标构建。请重新连接查询设备状态。");
  } catch (error) {
    status.textContent = error.message;
    throw error;
  } finally {
    client.setLineErrorRecovery?.(prevLineErrorRecovery);
    otaReopening = false;
    otaInput.close();
    otaInput = null;
    otaCanCancel = false;
    otaBinaryTransfer = false;
    setCommandInFlight(false);
    textStream = "";
    setControls(client.connected);
  }
}

async function performBaudSwitch(newBaud) {
  baudSwitching = true;
  const prevRecovery = Boolean(client.lineErrorRecovery);
  client.setLineErrorRecovery?.(true);
  if (pendingBaudTimer !== null) clearTimeout(pendingBaudTimer);
  pendingBaudTimer = null;
  appendSystem(`收到PENDING，准备以${newBaud}重新打开串口`);
  try {
    await new Promise(resolve => setTimeout(resolve, 80));
    await client.reopen(Number(newBaud));
    byId("baudSelect").value = String(newBaud);
    await new Promise(resolve => setTimeout(resolve, 750));
    const check = await execDiagAtWithRetry("AT+MCURS232?", "+MCURS232", 3000);
    if (!check.ok || Number(check.data?.effective_baud) !== Number(newBaud)) {
      throw new Error(`新波特率 ${newBaud} bps 回读核验失败`);
    }
    const persisted = check.data.persisted === true && Number(check.data.saved_baud) === Number(newBaud);
    const status = byId("configWriteStatus");
    if (status) {
      status.hidden = false;
      setBadge(status, persisted ? "配置已生效并保存至 Flash" : "配置已临时生效，重启后失效", persisted ? "ok" : "warn");
    }
    if (persisted) localStorage.setItem("ntn.pc.baud", String(newBaud));
  } catch (error) {
    appendSystem(`自动改速失败：${error.message ?? error}；请手动选择新波特率后重连`);
  } finally {
    client.setLineErrorRecovery?.(prevRecovery);
    clearPendingBaud();
    baudSwitching = false;
  }
}

async function enterMaintenance() {
  if (baudSelfTestActive) throw new Error("波特率自检进行中，请等待完成");
  appendSystem("等待1.1秒前静默…");
  if (!await client.waitForSilence(1100, 15000)) throw new Error("15秒内未形成静默窗口，请改用蓝牙配置");
  await sendBytes(new TextEncoder().encode("+++"), "维护保护序列");
  appendSystem("等待1.1秒后静默…");
  if (!await client.waitForSilence(1100, 6000)) throw new Error("+++后出现串口数据，维护入口可能失败");
  beginMaintenance("enter");
  try {
    await sendAt("AT+MCUCFG=1");
  } catch (error) {
    clearPendingMaintenance();
    throw error;
  }
}

function bindForm(id, builder) {
  byId(id).addEventListener("submit", event => {
    event.preventDefault();
    void runAction(async () => {
      const commands = builder(new FormData(event.currentTarget));
      for (const command of commands) {
        await sendAt(command);
        await new Promise(resolve => setTimeout(resolve, 80));
      }
    });
  });
}

function init() {
  byId("ntnUpgradeProbe").addEventListener("click", () => runAction(() => upgradeNtn("probe")));
  byId("ntnUpgradeStart").addEventListener("click", () => runAction(() => upgradeNtn("install")));
  byId("ntnUpgradeRecover").addEventListener("click", () => runAction(() => upgradeNtn("recover")));
  byId("mcuOtaStart").addEventListener("click", () => runAction(() => upgradeMcu(false)));
  byId("mcuOtaRecovery").addEventListener("click", () => runAction(() => upgradeMcu(true)));
  byId("mcuOtaCancel").addEventListener("click", () => runAction(async () => {
    if (!otaCanCancel || !otaInput) return;
    otaInput.close();
    if (client.connected && otaBinaryTransfer) await client.write(Uint8Array.of(24, 24));
  }));
  byId("userGuideButton").addEventListener("click", () => byId("userGuideDialog").showModal());
  byId("userGuideClose").addEventListener("click", () => byId("userGuideDialog").close());
  const uiLang = initI18n();
  const userGuide = typeof initUserGuide === "function" ? initUserGuide() : null;
  if (userGuide && uiLang) {
    userGuide.setLanguage(uiLang, { persist: false });
  }
  byId("languageSelect")?.addEventListener("change", () => {
    userGuide?.setLanguage(byId("languageSelect").value, { persist: true });
  });
  byId("userGuideLangSelect")?.addEventListener("change", () => {
    if (typeof setUiLanguage === "function") {
      setUiLanguage(byId("userGuideLangSelect").value, { persist: true });
    }
  });
  const env = getRuntimeEnv();
  const supported = SerialClient.isSupported();
  if (!env.secureContext) {
    setBadge(byId("supportBadge"), "非安全上下文", "error");
    setConnectionMessage("当前页面未运行在安全上下文，浏览器已禁用 Web Serial / Web Bluetooth。请改用受信任 HTTPS 地址或本机 http://127.0.0.1 打开页面。", "error");
    byId("connectButton").disabled = true;
  } else if (supported) {
    setBadge(byId("supportBadge"), "Web Serial可用", "ok");
    if (env.platform === "android") {
      setConnectionMessage("Android Chrome 已支持经典蓝牙 RFCOMM/SPP：请切换至【蓝牙无线控制台】连接已配对终端；网页原生有线 USB 串口需 Android 17 (SDK 37) 系统串口服务（更低版本请用蓝牙 SPP 或 Android 原生 App）。", "info");
    } else if (env.platform === "macos") {
      setConnectionMessage("点击“选择并连接串口”。macOS 请在端口列表中优先选择 /dev/cu.* 对应的 USB 转 RS232 设备。", "info");
    } else if (env.platform === "linux") {
      setConnectionMessage("点击“选择并连接串口”。Ubuntu/Linux 若未见端口或打开失败，可运行 ./diag-unix-serial.sh 检查 dialout 权限与浏览器沙箱。", "info");
    } else {
      setConnectionMessage("点击“选择并连接串口”。若列表为空，请检查 USB 转 RS232 驱动、系统串口识别和端口占用。", "info");
    }
  } else {
    setBadge(byId("supportBadge"), "浏览器不支持Web Serial", "error");
    setConnectionMessage(
      env.platform === "android" || env.platform === "ios"
        ? "当前移动端浏览器不支持 Web Serial（Android 需稳定版 Chrome 138+ 且通过 HTTPS 访问；失败时请改用 Android 原生 App）。"
        : "当前浏览器不支持 Web Serial。请使用稳定版桌面 Chrome 或 Edge，并通过本地回环 http://127.0.0.1 或 HTTPS 打开页面。",
      "error"
    );
    byId("connectButton").disabled = true;
  }
  renderEnvStageBar();
  void refreshAuthorizedPortCount();
  const savedBaud = localStorage.getItem("ntn.pc.baud");
  if (savedBaud && [...byId("baudSelect").options].some(option => option.value === savedBaud)) {
    byId("baudSelect").value = savedBaud;
  }
  setControls(false);

  byId("networkQueryButton").addEventListener("click", () => runAction(() => queryModemStatus(false)));
  byId("simQueryButton").addEventListener("click", () => runAction(() => queryModemStatus(true)));
  byId("networkAutoRefresh").addEventListener("change", () => {
    const enabled = byId("networkAutoRefresh").checked;
    stopNetworkRefresh();
    if (!enabled) return;
    if (!client.connected || effectiveMode === 1) {
      showTransientActionError(new Error(effectiveMode === 1
        ? "当前为模式1，请使用蓝牙App查询NTN和SIM状态"
        : "请先连接串口"));
      return;
    }
    byId("networkAutoRefresh").checked = true;
    networkRefreshTimer = setInterval(() => {
      if (!wiredViewVisible || !client.connected || document.hidden || effectiveMode !== 0 || commandInFlight || pendingQuery || pendingMaintenance || pendingBaud || baudSwitching || baudSelfTestActive || btNamePoll || btBaudCoordLock) return;
      void runAction(() => queryModemStatus(false));
    }, 5000);
    if (!pendingQuery) void runAction(() => queryModemStatus(false));
  });

  byId("connectButton").addEventListener("click", () => runAction(async () => {
    guardNoBluetoothConflict("有线串口连接");
    const baud = Number(byId("baudSelect").value);
    setConnectionMessage("正在请求浏览器串口权限，请在弹出的端口列表中选择 USB 转 RS232 有线串口。", "info");
    await client.chooseAndConnect(baud, { confirmUntypedPort: confirmUntypedWiredPort });
    localStorage.setItem("ntn.pc.baud", String(baud));
  }, { connection: true }));
  byId("connectAuthorizedButton").addEventListener("click", () => runAction(async () => {
    guardNoBluetoothConflict("有线已授权串口连接");
    const baud = Number(byId("baudSelect").value);
    await client.connectAuthorized(baud, { confirmUntypedPort: confirmUntypedWiredPort });
    localStorage.setItem("ntn.pc.baud", String(baud));
  }, { connection: true }));
  byId("disconnectButton").addEventListener("click", () => runAction(async () => {
    if (client.state === "cleanup_failed" && typeof client.retryCleanup === "function") {
      await client.retryCleanup();
    } else {
      await client.disconnect();
    }
  }, { connection: true, stage: "close" }));
  byId("refreshPortsButton").addEventListener("click", () => runAction(async () => {
    if (!SerialClient.isSupported()) throw new Error("浏览器不支持Web Serial");
    const ports = await navigator.serial.getPorts();
    authorizedPortCount = ports.length;
    renderEnvStageBar();
    appendSystem(`浏览器已授权串口数量：${ports.length}`);
    setConnectionMessage(ports.length
      ? `浏览器已授权 ${ports.length} 个串口；点击“选择并连接串口”可重新选择。`
      : "尚未存在已授权串口列表（getPorts 为空不会禁用选择器）。请直接点击“选择并连接串口”授权目标 USB 转 RS232 端口。", "info");
  }, { connection: true }));
  document.querySelectorAll("[data-at]").forEach(button => {
    button.addEventListener("click", () => runAction(async () => {
      if (button.dataset.at.endsWith("?")) await queryAt(button.dataset.at);
      else await sendAt(button.dataset.at);
      if (button.dataset.at==="AT+MCUBTNAMEAUTO" || button.dataset.at==="AT+MCUBTREFRESH") startBtNamePoll();
    }));
  });

  bindForm("btNameForm", data => {
    const name=String(data.get("btName")??"");
    if (!/^[A-Za-z0-9_-]{1,31}$/.test(name)) throw new Error("蓝牙名称格式无效");
    startBtNamePoll();return [`AT+MCUBTNAME=${name}`];
  });
  bindForm("modeForm", data => [`AT+MCUMODE=${data.get("mode")}`]);
  bindForm("hostForm", data => {
    const host = safeCommandValue(data.get("host"), "主机");
    const remote = Number(data.get("remote"));
    const local = Number(data.get("local"));
    if (remote < 1 || remote > 65535 || local < 0 || local > 65535) throw new Error("端口范围无效");
    return [`AT+MCUHOST=${host}`, `AT+MCUPORT=${remote},${local}`];
  });
  bindForm("networkForm", data => {
    const commands = [];
    const apn = String(data.get("apn") ?? "").trim();
    if (apn) commands.push(`AT+MCUAPN=${safeCommandValue(apn, "APN")}`);
    commands.push(`AT+MCURXMODE=${data.get("rxMode")}`);
    return commands;
  });
  bindForm("dnsForm", data => {
    const mode = data.get("dnsMode");
    const primary = String(data.get("primary") ?? "").trim();
    const secondary = String(data.get("secondary") ?? "").trim();
    if (mode === "2" && !primary) throw new Error("强制DNS模式必须填写主DNS");
    const values = [mode];
    if (primary || secondary) {
      values.push(
        primary ? safeCommandValue(primary, "主DNS") : "",
        secondary ? safeCommandValue(secondary, "备用DNS") : ""
      );
    }
    return [`AT+MCUDNS=${values.join(",")}`];
  });
  bindForm("identityForm", data => {
    const sn = safeCommandValue(data.get("sn"), "SN");
    const period = Number(data.get("period"));
    if (!Number.isInteger(period) || period < 1) throw new Error("上报周期无效");
    return [`AT+MCUSN=${sn}`, `AT+MCUASSET=${data.get("enabled")},${period}`];
  });
  bindForm("rawForm", data => {
    const values = ["gap", "block", "wait"].map(name => Number(data.get(name)));
    if (values.some(value => !Number.isInteger(value) || value < 1)) throw new Error("RAW分块参数无效");
    return [`AT+MCURAWPACK=${values.join(",")}`];
  });

  async function prepareBaudProbeBaseline(preloadedCap = null, options = {}) {
    const coordTxId = options.coordTxId ?? null;
    ensureDiagSafeChannel();
    let capData = preloadedCap;
    if (!capData) {
      const capRes = await execDiagAtWithRetry("AT+MCUCAP?", "+MCUCAP", 3000, { coordTxId, isCancelled: options.isCancelled });
      if (!capRes.ok || !capRes.data) {
        return { ok: false, reason: "未收到完整的设备能力应答 (AT+MCUCAP?)" };
      }
      capData = capRes.data;
    }
    const modeRes = await (ensureDiagSafeChannel(), execDiagAtWithRetry("AT+MCUMODE?", "+MCUMODE", 3000, { coordTxId, isCancelled: options.isCancelled }));
    if (!modeRes.ok || !modeRes.data || (modeRes.data.effective !== 0 && modeRes.data.effective !== 1)) {
      return { ok: false, reason: "无法确认设备当前工作模式 (AT+MCUMODE?)" };
    }
    const curMode = modeRes.data.effective;
    effectiveMode = curMode;
    if (curMode === 1 && !isMaintenanceSessionUsable()) {
      return { ok: false, reason: "模式1维护会话未确认或已失效，请重新执行 +++ 维护宏" };
    }
    if (Number(capData.baud_probe) !== 1 && capData.baud_probe !== true) {
      return { ok: true, cap: capData, supported: false };
    }
    ensureDiagSafeChannel();
    const rs232Res = await execDiagAtWithRetry("AT+MCURS232?", "+MCURS232", 3000, { coordTxId, isCancelled: options.isCancelled });
    ensureDiagSafeChannel();
    const verRes = await execDiagAtWithRetry("AT+MCUVER?", "+MCUVER", 3000, { coordTxId, isCancelled: options.isCancelled });
    if (!rs232Res.ok || !rs232Res.data ||
        !Number.isInteger(rs232Res.data.effective_baud) ||
        !Number.isInteger(rs232Res.data.saved_baud) ||
        typeof rs232Res.data.persisted !== "boolean") {
      return { ok: false, reason: "未能读回完整的 RS232 参数基准 (effective/saved/persisted)" };
    }
    if (!verRes.ok || !verRes.data) {
      return { ok: false, reason: "未能读回设备身份版本信息 (AT+MCUVER?)" };
    }
    return {
      ok: true,
      supported: true,
      cap: capData,
      runOrigEffective: Number(rs232Res.data.effective_baud),
      baselineRs232: rs232Res.data,
      baselineIdentity: verRes.data
    };
  }

  async function reopenForBaudSweep(baud) {
    baudSelfTestReopening = true;
    baudSwitching = true;
    try {
      await client.reopen(Number(baud));
      byId("baudSelect").value = String(baud);
    } finally {
      baudSwitching = false;
      baudSelfTestReopening = false;
    }
  }

  async function disconnectForBaudSweep(clearPort) {
    const preserveSweepState = baudSelfTestActive && !clearPort;
    if (preserveSweepState) {
      baudSelfTestReopening = true;
      baudSwitching = true;
    }
    try {
      await client.disconnect(Boolean(clearPort));
    } finally {
      if (preserveSweepState) {
        baudSwitching = false;
        baudSelfTestReopening = false;
      }
    }
  }

  function reconcileDisconnectedAfterBaudSweep() {
    if (client.connected) return;
    resetWiredBtContext();
    setCommandInFlight(false);
    stopBtNamePoll();
    clearPendingBaud();
    clearPendingMaintenance();
    textStream = "";
    resetQuery("串口已断开，请重新连接并查询");
    effectiveMode = null;
    pendingModemAfterMode = null;
    stopNetworkRefresh();
    invalidateMaintenanceSession("维护状态未知");
    setBadge(byId("connectionBadge"), "串口未连接");
  }

  function verifyUidAgainstExpectedBt(identityData, expectedBtIdentity, expectedWiredUid = "") {
    if (!expectedBtIdentity && !expectedWiredUid) return;
    const prevWiredUid = normalizeUid24(expectedWiredUid || wiredBtContext.mcuUid || "");
    const freshUid = normalizeUid24(identityData?.uid);
    if (!freshUid) {
      throw new Error("预检身份缺少有效 24 位 UID，无法确认有线与蓝牙为同一设备");
    }
    if (expectedBtIdentity) {
      const btUid = normalizeUid24(expectedBtIdentity.mcuUid);
      if (!btUid) {
        throw new Error("当前蓝牙 SPP 会话缺少 24 位设备 UID，禁止执行高速改速");
      }
      if (btUid !== freshUid) {
        throw new Error(`有线读取 UID (${freshUid}) 与当前蓝牙 UID (${btUid}) 不一致，可能已换板，已阻止高速永久改速`);
      }
    }
    if (prevWiredUid && prevWiredUid !== freshUid) {
      throw new Error(`有线串口设备 UID 发生变化 (${prevWiredUid} -> ${freshUid})，已阻止高速永久改速`);
    }
    wiredBtContext.mcuUid = freshUid;
    if (expectedBtIdentity) {
      const recheck = compareTerminalIdentity({ ...wiredBtContext, connected: true, mcuUid: freshUid }, expectedBtIdentity);
      if (recheck.relation !== "same") {
        throw new Error(`预检重读 UID (${freshUid}) 与当前蓝牙目标不一致，可能已换板，已阻止高速永久改速`);
      }
    }
  }

  async function verifyHighSpeedLinkBeforeWrite(targetBaud, { coordTxId = null, expectedBtIdentity = null, expectedWiredUid = "", cancelToken = null } = {}) {
    if (!Number.isInteger(targetBaud) || !SUPPORTED_RS232_BAUDS.has(targetBaud)) {
      throw new Error(`不支持的目标波特率：${targetBaud}`);
    }
    if (targetBaud < 128000) return { required: false, passed: true };
    if (typeof runBaudSelfTestSweep !== "function") {
      throw new Error("缺少高速链路预检模块，已阻止永久写入高速波特率");
    }
    const txCancel = cancelToken || { id: ++baudSweepTxSeq, cancelled: false, commitSent: false };
    const prevCancelToken = activeBaudSweepCancelToken;
    activeBaudSweepCancelToken = txCancel;
    baudSelfTestCancelled = false;
    const prevRecovery = Boolean(client.lineErrorRecovery);
    client.setLineErrorRecovery?.(true);
    try {
      if (!client.connected) throw new Error("请先连接串口");
      if (targetBaud >= 128000 || pendingMaintenance || effectiveMode === 1) {
        ensureDiagSafeChannel();
      }
      if (txCancel.cancelled) throw new Error("自检已人工取消");
      let capPre;
      try {
        capPre = await execDiagAtWithRetry("AT+MCUCAP?", "+MCUCAP", 3000, { coordTxId, isCancelled: () => Boolean(txCancel.cancelled) });
      } catch (err) {
        throw new Error(`能力查询失败，已阻止永久写入 ${targetBaud} bps：${err?.message ?? err}`);
      }
      if (!capPre?.ok || !capPre.data) {
        throw new Error(`设备未返回有效能力应答，已阻止永久写入 ${targetBaud} bps（未写入 Flash）`);
      }
      if (Number(capPre.data.baud_probe) !== 1 && capPre.data.baud_probe !== true) {
        throw new Error(`当前 MCU 固件不支持高速链路预检（baud_probe=1 缺失），已阻止永久写入 ${targetBaud} bps；可使用 9600~115200 bps`);
      }
      if (txCancel.cancelled) throw new Error("自检已人工取消");
      const base = await prepareBaudProbeBaseline(capPre.data, { coordTxId, isCancelled: () => Boolean(txCancel.cancelled) });
      if (!base.ok) throw new Error(base.reason);
      if (!base.supported) {
        throw new Error(`当前 MCU 固件不支持高速链路预检，已阻止永久写入 ${targetBaud} bps`);
      }
      if (txCancel.cancelled) throw new Error("自检已人工取消");
      const baselineWiredUid = normalizeUid24(expectedWiredUid || base.baselineIdentity?.uid);
      verifyUidAgainstExpectedBt(base.baselineIdentity, expectedBtIdentity, expectedWiredUid);
      baudSelfTestActive = true;
      setControls(client.connected);
      let pre;
      try {
        pre = await runBaudSelfTestSweep({
          execAt: (c, p, ms) => execLocalAt(c, p, ms, { coordTxId }),
          reopenBaud: reopenForBaudSweep,
          disconnectPort: disconnectForBaudSweep,
          getLinkCounters: () => client.getLinkCounters?.() ?? null,
          ensureSafeChannel: async () => ensureDiagSafeChannel(),
          isCancelled: () => Boolean(txCancel.cancelled),
          runOrigEffective: base.runOrigEffective,
          baselineIdentity: base.baselineIdentity,
          baselineRs232: base.baselineRs232,
          capability: base.cap,
          targetBauds: [targetBaud],
          frameCountForBaud: () => 8
        });
      } finally {
        baudSelfTestActive = false;
        baudSelfTestReopening = false;
        flushDeferredLogs();
        reconcileDisconnectedAfterBaudSweep();
        setControls(client.connected);
      }
      if (txCancel.cancelled || pre?.cancelled) {
        throw new Error("自检已人工取消，已阻止永久改速（未写入 Flash）");
      }
      if (!pre?.allPassed) {
        const errDetail = pre?.bands?.[0]?.error || pre?.reason || "8 帧预检未通过";
        throw new Error(`${targetBaud} bps 8 帧预检未通过，已阻止永久改速（未写入 Flash）：${errDetail}`);
      }
      const pcCountersAfterSweep = client.getLinkCounters?.() ?? null;
      verifyUidAgainstExpectedBt(pre.finalIdentity || base.baselineIdentity, expectedBtIdentity, baselineWiredUid);
      ensureDiagSafeChannel();
      if (txCancel.cancelled) {
        throw new Error("自检已人工取消，已阻止永久改速（未写入 Flash）");
      }
      return { required: true, passed: true, origBaud: base.runOrigEffective, wiredUid: baselineWiredUid, pcCounters: pcCountersAfterSweep };
    } finally {
      client.setLineErrorRecovery?.(prevRecovery);
      if (activeBaudSweepCancelToken === txCancel) {
        activeBaudSweepCancelToken = prevCancelToken;
      }
      baudSelfTestCancelled = false;
    }
  }

  async function runDeviceSelfTest() {
    if (otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive) {
      throw new Error("串口有操作正在执行");
    }
    try {
      ensureDiagSafeChannel();
    } catch (safeErr) {
      renderSelfTest(safeErr?.message ?? String(safeErr));
      throw safeErr;
    }
    const txCancel = { id: ++baudSweepTxSeq, cancelled: false, commitSent: false };
    activeBaudSweepCancelToken = txCancel;
    baudSelfTestActive = true;
    client.setLineErrorRecovery?.(true);
    baudSelfTestCancelled = false;
    setControls(client.connected);
    let origBaud = client.baudRate;
    const bandSelection = byId("selfTestBandSelect")?.value || "all";
    const parsedBand = Number(bandSelection);
    const selectedBand = bandSelection !== "all" && Number.isInteger(parsedBand) && SUPPORTED_RS232_BAUDS.has(parsedBand)
      ? parsedBand
      : null;
    const framePreset = byId("selfTestFramesSelect")?.value ?? "default";
    const presetFrames = framePreset === "64" ? 64 : framePreset === "256" ? 256 : 0;
    const recoveryLabel = state => {
      const map = {
        RESTORED: "已恢复原速",
        TIMEOUT_RECOVERED: "超时自动回退原速",
        RECOVERY_FAILED: "恢复原速失败",
        CHANNEL_UNSAFE: "安全通道失效",
        NOT_NEEDED: "无需恢复"
      };
      return t(map[state] ?? "无需恢复");
    };
    const formatBandRow = b => {
      const metrics = [
        `${b.sentFrames}/${b.plannedFrames} (${t("有效")} ${b.validReplies}`,
        `CRC ${b.crcPass}/${b.crcFail}`,
        `${t("超时")} ${b.timeouts}`,
        `${t("未发")} ${b.untriggeredFrames}`
      ];
      if ((b.unknownFrames ?? 0) > 0) {
        metrics.push(`${t("结果不明")} ${b.unknownFrames}`);
      }
      if ((b.lineErrors ?? 0) > 0) {
        metrics.push(`${t("线路错误")} ${b.lineErrors}`);
      }
      if ((b.noiseBytes ?? 0) > 0) {
        metrics.push(`${t("杂散")} ${b.noiseBytes}B`);
      }
      if ((b.mcuRxErrors ?? 0) > 0) {
        metrics.push(`MCU ${b.mcuRxErrors}`);
      }
      if (b.comparableBytes > 0) {
        metrics.push(`${b.comparableBytes}B Δ${b.diffBytes}B/${b.diffBits}bit`);
      }
      metrics.push(`${recoveryLabel(b.recoveryState)})`);
      const statsText = metrics.join(" · ");
      if (b.status === "pass") return [`${b.baud} bps`, `${t("通过")} · ${statsText} · ${b.elapsedMs}ms`, false];
      if (b.status === "fail") return [`${b.baud} bps`, `${t("失败")} (${b.error}) · ${statsText}`, true];
      if (b.status === "running") return [`${b.baud} bps`, t("检测中…"), false];
      if (b.status === "untested") return [`${b.baud} bps`, t("未测试"), false];
      return [`${b.baud} bps`, t("待测试"), false];
    };
    try {
      renderSelfTest("等待设备应答");
      const selfRes = await execDiagAtWithRetry("AT+MCUSELFTEST?", "+MCUSELFTEST", 5000, { isCancelled: () => Boolean(txCancel.cancelled) });
      if (!selfRes.ok || typeof selfRes.data?.nor_ready !== "boolean" || typeof selfRes.data?.queue_ready !== "boolean") {
        renderSelfTest("自检未完成，请确认连接和固件支持");
        return;
      }
      const coreVal = selfRes.data;
      if (coreVal.nor_ready) byId("bootDiagnostic").hidden = true;
      const coreFault = !coreVal.nor_ready || !coreVal.queue_ready;
      const coreRows = buildCoreSelfTestRows(coreVal);
      renderSelfTest(coreFault ? "检测到存储异常" : "正在执行 7 档 RS232 速率链路自检", coreRows, coreVal.sn);

      const base = await prepareBaudProbeBaseline(null, { isCancelled: () => Boolean(txCancel.cancelled) });
      if (!base.ok) {
        renderSelfTest(base.reason, coreRows, coreVal.sn);
        return;
      }
      if (!base.supported) {
        renderSelfTest(
          coreFault ? "检测到存储异常" : "存储检查通过",
          [...coreRows, ["RS232 速率扫描", t("当前 MCU 固件不支持多波特率链路自检"), false]],
          coreVal.sn
        );
        return;
      }

      origBaud = base.runOrigEffective;

      const sweep = await runBaudSelfTestSweep({
        execAt: execLocalAt,
        reopenBaud: reopenForBaudSweep,
        disconnectPort: disconnectForBaudSweep,
        getLinkCounters: () => client.getLinkCounters?.() ?? null,
        ensureSafeChannel: async () => ensureDiagSafeChannel(),
        runOrigEffective: origBaud,
        baselineIdentity: base.baselineIdentity,
        baselineRs232: base.baselineRs232,
        capability: base.cap,
        targetBauds: Number.isInteger(selectedBand) ? [selectedBand] : null,
        frameCountForBaud: presetFrames > 0 ? () => presetFrames : undefined,
        isCancelled: () => Boolean(txCancel.cancelled),
        onBandUpdate: bands => {
          renderSelfTest("正在执行 7 档 RS232 速率链路自检", [...coreRows, ...bands.map(formatBandRow)], coreVal.sn);
        }
      });

      byId("baudSelect").value = String(origBaud);
      const summary = txCancel.cancelled || sweep.cancelled
        ? "自检已取消"
        : coreFault
          ? "检测到存储异常"
          : sweep.allPassed
            ? (Number.isInteger(selectedBand)
              ? "指定单档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）"
              : "设备与 7 档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）")
            : "检测到 RS232 速率或链路异常";
      renderSelfTest(summary, [...coreRows, ...sweep.bands.map(formatBandRow)], coreVal.sn);
    } finally {
      if (activeBaudSweepCancelToken === txCancel) activeBaudSweepCancelToken = null;
      client.setLineErrorRecovery?.(false);
      baudSelfTestActive = false;
      baudSelfTestCancelled = false;
      baudSelfTestReopening = false;
      flushDeferredLogs();
      reconcileDisconnectedAfterBaudSweep();
      byId("baudSelect").value = String(client.baudRate || origBaud);
      setControls(client.connected);
    }
  }

  function updateSelfTestPlanHint() {
    const hint = byId("selfTestPlanHint");
    if (!hint) return;
    const bandSelection = byId("selfTestBandSelect")?.value || "all";
    const parsedBand = Number(bandSelection);
    const singleBand = bandSelection !== "all" && Number.isInteger(parsedBand) && SUPPORTED_RS232_BAUDS.has(parsedBand);
    const framePreset = byId("selfTestFramesSelect")?.value || "default";
    const bandCount = singleBand ? 1 : 7;
    let total = 48;
    if (framePreset === "64") total = bandCount * 64;
    else if (framePreset === "256") total = bandCount * 256;
    else total = singleBand ? 8 : 48;
    hint.textContent = t(`共 ${total} 帧`);
  }
  byId("selfTestBandSelect")?.addEventListener("change", updateSelfTestPlanHint);
  byId("selfTestFramesSelect")?.addEventListener("change", updateSelfTestPlanHint);
  updateSelfTestPlanHint();

  byId("selfTestButton")?.addEventListener("click", () => runAction(runDeviceSelfTest));
  byId("cancelSelfTestButton")?.addEventListener("click", () => {
    if (activeBaudSweepCancelToken?.commitSent) {
      appendSystem("已提交，结果待回读");
      return;
    }
    if (activeBaudSweepCancelToken) {
      activeBaudSweepCancelToken.cancelled = true;
    }
    baudSelfTestCancelled = true;
    if (btBaudCoordLock) btBaudCoordLock.cancelled = true;
  });

  byId("enterMaintenanceButton").addEventListener("click", () => runAction(enterMaintenance));
  byId("exitMaintenanceButton").addEventListener("click", () => runAction(async () => {
    beginMaintenance("exit");
    try {
      await sendAt("AT+MCUCFG=0");
    } catch (error) {
      invalidateMaintenanceSession("维护状态未知", "warn");
      throw error;
    }
  }));
  byId("changeBaudButton").addEventListener("click", () => runAction(async () => {
    if (pendingBaud || baudSelfTestActive) throw new Error("已有改速或自检操作进行中");
    const targetBaud = Number(byId("newBaudSelect").value);
    const txCancel = { id: ++baudSweepTxSeq, cancelled: false, commitSent: false };
    activeBaudSweepCancelToken = txCancel;
    try {
      let preWriteCheck = null;
      if (targetBaud >= 128000) {
        preWriteCheck = await verifyHighSpeedLinkBeforeWrite(targetBaud, { cancelToken: txCancel });
      }
      if (txCancel.cancelled) throw new Error("已取消修改波特率");
      if (!client.connected) throw new Error("请先连接串口");
      if (targetBaud >= 128000 || pendingMaintenance || effectiveMode === 1) {
        ensureDiagSafeChannel();
      }
      if (preWriteCheck?.pcCounters) {
        const nowCounters = client.getLinkCounters?.() ?? null;
        const errNow = Number(nowCounters?.recoverableErrors ?? -1);
        const noiseNow = Number(nowCounters?.noiseBytes ?? -1);
        const errBase = Number(preWriteCheck.pcCounters.recoverableErrors ?? 0);
        const noiseBase = Number(preWriteCheck.pcCounters.noiseBytes ?? 0);
        if (!Number.isInteger(errNow) || !Number.isInteger(noiseNow) || errNow < errBase || noiseNow < noiseBase || errNow > errBase || noiseNow > noiseBase) {
          throw new Error("预检结束后、发送永久改速前检测到新增线路错误，已阻止写入 Flash");
        }
      }
      if (txCancel.cancelled) throw new Error("已取消修改波特率");
      pendingBaud = targetBaud;
      pendingBaudTimer = setTimeout(() => {
        clearPendingBaud();
        appendSystem("改速未收到确认，请核对设备实际波特率后重试");
      }, 10000);
      txCancel.commitSent = true;
      setControls(client.connected);
      try {
        await sendAt(`AT+MCURS232=${pendingBaud}`);
      } catch (error) {
        clearPendingBaud();
        throw error;
      }
    } finally {
      if (activeBaudSweepCancelToken === txCancel) activeBaudSweepCancelToken = null;
      setControls(client.connected);
    }
  }));
  byId("sendTextButton").addEventListener("click", () => runAction(async () => {
    const ending = lineEndingValue(byId("lineEnding").value);
    await sendBytes(buildTextBytes(byId("textInput").value, ending), "文本");
  }));
  byId("sendHexButton").addEventListener("click", () => runAction(async () => {
    const bytes = parseHex(byId("hexInput").value);
    if (!bytes.length) throw new Error("HEX不能为空");
    await sendBytes(bytes, "RAW HEX");
  }));
  byId("clearLogButton").addEventListener("click", () => {
    if (logFlushTimer !== null) {
      clearTimeout(logFlushTimer);
      logFlushTimer = null;
    }
    pendingRawLogChunks = [];
    logs.length = 0;
    readableLog.clear();
    byId("serialLog").textContent = "";
    byId("rawLog").textContent = "";
  });
  byId("logView").addEventListener("change", () => {
    const raw = byId("logView").value === "raw";
    byId("serialLog").hidden = raw;
    byId("rawLog").hidden = !raw;
    const visible = byId(raw ? "rawLog" : "serialLog");
    visible.scrollTop = visible.scrollHeight;
  });
  byId("exportLogButton").addEventListener("click", () => {
    const blob = new Blob([logs.map(entry => JSON.stringify(entry)).join("\n") + "\n"], { type: "application/x-ndjson;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ntn-serial-${new Date().toISOString().replace(/[:.]/g, "-")}.ndjson`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  navigator.serial?.addEventListener("disconnect", event => {
    void refreshAuthorizedPortCount();
    if (event.port === client.port) void client.disconnect().catch(() => {});
  });
  navigator.serial?.addEventListener?.("connect", () => {
    void refreshAuthorizedPortCount();
  });
  document.addEventListener?.("visibilitychange", () => {
    if (!document.hidden) {
      handleWiredVisibilityReturn();
    }
  });
  if (typeof onUiLanguageChange === "function") {
    onUiLanguageChange(() => rerenderWiredConnectionUiForLanguage());
  }

  async function verifyWiredRs232Baud(expectedBaud, coordTxId, timeoutMs = 4000) {
    if (!client.connected) return { ok: false, reason: "not_connected", data: null };
    return new Promise(resolve => {
      let settled = false;
      const finish = result => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const timer = setTimeout(() => {
        if (pendingQuery?.command === "AT+MCURS232?") resetQuery("有线改速回读超时");
        finish({ ok: false, reason: "timeout", data: null });
      }, timeoutMs);
      const onComplete = data => {
        clearTimeout(timer);
        if (data && Number.isInteger(data.effective_baud) && data.effective_baud === expectedBaud) {
          finish({ ok: true, reason: "verified", data });
        } else {
          finish({ ok: false, reason: "mismatch_or_error", data });
        }
      };
      if (pendingQuery) {
        clearTimeout(timer);
        finish({ ok: false, reason: "query_busy", data: null });
        return;
      }
      pendingQuery = { command: "AT+MCURS232?", prefix: "+MCURS232", matched: false, lines: [], onComplete };
      sendAt("AT+MCURS232?", { coordTxId }).catch(err => {
        clearTimeout(timer);
        if (pendingQuery?.command === "AT+MCURS232?") resetQuery("查询发送失败");
        finish({ ok: false, reason: String(err?.message ?? err), data: null });
      });
    });
  }

  const wiredBaudCoordinator = {
    getState: () => ({
      connected: Boolean(client.connected),
      state: client.state ?? (client.connected ? "connected" : "disconnected"),
      sessionId: client.sessionId ?? wiredIdentitySessionId,
      baudRate: Number(client.baudRate) || 0,
      hasLingeringResource: Boolean(client.hasLingeringResource?.()),
      busy: Boolean(
        extensionExclusive || otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight || btBaudCoordLock
      ),
      identity: { ...wiredBtContext }
    }),
    beginBluetoothBaudTx: async ({ txId, targetBaud, btIdentity }) => {
      if (!Number.isInteger(targetBaud) || !SUPPORTED_RS232_BAUDS.has(targetBaud)) {
        throw new Error(`不支持的目标波特率：${targetBaud}`);
      }
      if (btBaudCoordLock) {
        throw new Error("已有蓝牙改速协调事务正在进行中");
      }
      if (extensionExclusive || otaInput || pendingBaud || baudSwitching || baudSelfTestActive || pendingMaintenance || pendingQuery || commandInFlight) {
        throw new Error("当前有线串口正在执行升级、维护或查询任务，请等待完成后再通过蓝牙修改波特率");
      }
      const lingering = Boolean(client.hasLingeringResource?.());
      if (!client.connected && !lingering) {
        if (targetBaud >= 128000) {
          throw new Error("仅蓝牙在线时禁止升至 128000/256000 bps 高速档；请先连接同一设备的有线串口并完成 8 帧链路预检，或选择 9600~115200 bps");
        }
        return { mode: "no_wired" };
      }
      if (!client.connected && lingering) {
        throw new Error("有线串口存在未释放资源，请先在【有线串口配置台】完成释放后再通过蓝牙修改波特率");
      }
      const identityCheck = compareTerminalIdentity(wiredBtContext, btIdentity);
      if (identityCheck.relation === "different") {
        if (targetBaud >= 128000) {
          throw new Error("当前蓝牙与已连接的有线串口不是同一设备，禁止通过蓝牙下发 128000/256000 bps 高速波特率");
        }
        return { mode: "different_terminal", identityCheck };
      }
      if (identityCheck.relation !== "same") {
        throw new Error("有线串口已连接但尚未核验与当前蓝牙终端为同一设备，请先断开有线串口（或读取有线设备身份核验同板）后再通过蓝牙修改波特率");
      }
      const oldPort = client.port;
      const oldBaud = Number(client.baudRate) || 0;
      const oldSessionId = client.sessionId || wiredIdentitySessionId;
      const initialWiredUid = normalizeUid24(wiredBtContext.mcuUid);
      const expectedBtUid = normalizeUid24(btIdentity?.mcuUid);
      const btSessionEpoch = Number(btIdentity?.sessionEpoch) || 0;
      if (targetBaud >= 128000) {
        if (!expectedBtUid || btSessionEpoch <= 0) {
          throw new Error("当前蓝牙 SPP 会话缺少有效 24 位 UID 或会话无效，已阻止蓝牙下发高速改速");
        }
        if (initialWiredUid && initialWiredUid !== expectedBtUid) {
          throw new Error(`有线读取 UID (${initialWiredUid}) 与当前蓝牙 UID (${expectedBtUid}) 不一致，已阻止蓝牙下发高速改速`);
        }
      }
      const coordCancelToken = { id: ++baudSweepTxSeq, cancelled: false, commitSent: false };
      btBaudCoordLock = {
        txId,
        targetBaud,
        oldBaud,
        oldPort,
        oldSessionId,
        btSessionEpoch,
        btUid: expectedBtUid,
        cancelToken: coordCancelToken,
        cancelled: false,
        phase: "precheck"
      };
      stopNetworkRefresh();
      stopBtNamePoll();
      setControls(false);
      try {
        let preBtCounters = null;
        if (targetBaud >= 128000) {
          appendSystem(`蓝牙同板改速事务 #${txId}：正在通过有线串口执行 ${targetBaud} bps 8 帧链路预检…`);
          const preResult = await verifyHighSpeedLinkBeforeWrite(targetBaud, {
            coordTxId: txId,
            expectedBtIdentity: btIdentity,
            expectedWiredUid: initialWiredUid,
            cancelToken: coordCancelToken
          });
          preBtCounters = preResult?.pcCounters ?? null;
          if (btBaudCoordLock?.cancelled || coordCancelToken.cancelled) {
            throw new Error("蓝牙高速改速已在提交前被取消");
          }
          if (!client.connected) {
            throw new Error("有线串口在预检后断开，已阻止蓝牙下发高速改速");
          }
          btBaudCoordLock.oldPort = client.port;
          btBaudCoordLock.oldBaud = Number(client.baudRate) || 0;
          btBaudCoordLock.oldSessionId = client.sessionId || wiredIdentitySessionId;
          btBaudCoordLock.wiredUid = preResult?.wiredUid || normalizeUid24(wiredBtContext.mcuUid);
        }
        const assertBtPreWriteCounters = stageLabel => {
          if (!preBtCounters) return;
          const nowCounters = client.getLinkCounters?.() ?? null;
          const errNow = Number(nowCounters?.recoverableErrors ?? -1);
          const noiseNow = Number(nowCounters?.noiseBytes ?? -1);
          const errBase = Number(preBtCounters.recoverableErrors ?? 0);
          const noiseBase = Number(preBtCounters.noiseBytes ?? 0);
          if (!Number.isInteger(errNow) || !Number.isInteger(noiseNow) || errNow !== errBase || noiseNow !== noiseBase) {
            throw new Error(`${stageLabel}检测到新增或异常线路错误，已阻止蓝牙永久改速`);
          }
        };
        assertBtPreWriteCounters("有线释放前");
        if (btBaudCoordLock?.cancelled || coordCancelToken.cancelled) {
          throw new Error("蓝牙高速改速已在释放有线端口前被取消");
        }
        btBaudCoordLock.phase = "releasing";
        appendSystem(`蓝牙同板改速事务 #${txId}：正在安全释放有线串口（原 ${btBaudCoordLock.oldBaud} bps -> 目标 ${targetBaud} bps）`);
        setConnectionMessage("蓝牙正在为当前同一终端修改 RS232 波特率，正在释放有线串口…", "info");
        await client.disconnect(false);
        if (client.hasLingeringResource?.() || client.state === "cleanup_failed") {
          throw new Error("有线串口未能确认释放完成");
        }
        assertBtPreWriteCounters("蓝牙写入前");
        if (btBaudCoordLock?.cancelled || coordCancelToken.cancelled) {
          throw new Error("蓝牙高速改速已在发送永久改速前被取消");
        }
      } catch (error) {
        btBaudCoordLock = null;
        setControls(Boolean(client.connected));
        throw new Error(`有线高速预检或释放失败，已阻止蓝牙下发改速：${error?.message ?? error}`);
      }
      btBaudCoordLock.phase = "bt_writing";
      setControls(false);
      setConnectionMessage("有线串口已安全释放，正在通过蓝牙写入并回读新 RS232 波特率…", "info");
      return {
        mode: "coordinated",
        txId,
        oldBaud,
        oldSessionId,
        btSessionEpoch,
        btUid: expectedBtUid,
        wiredUid: btBaudCoordLock.wiredUid || initialWiredUid,
        identityCheck
      };
    },
    completeBluetoothBaudTx: async ({
      txId,
      targetBaud,
      confirmedEffectiveBaud = null,
      persisted = null,
      readbackOk = false,
      bluetoothDisconnected = false,
      cancelled = false
    }) => {
      const lock = btBaudCoordLock;
      if (!lock || lock.txId !== txId) {
        return { stale: true, wiredReopened: false, wiredVerified: false };
      }
      try {
        const validEffective = Number.isInteger(confirmedEffectiveBaud) && SUPPORTED_RS232_BAUDS.has(confirmedEffectiveBaud)
          ? confirmedEffectiveBaud
          : null;
        if (cancelled || bluetoothDisconnected || !readbackOk || validEffective === null) {
          knownDeviceBaud = null;
          appendSystem(`蓝牙改速事务 #${txId} 未确认设备生效波特率，有线串口保持断开（禁止按旧速率盲发）`);
          setConnectionMessage("蓝牙改速未确认设备当前波特率，有线串口已保持断开；请核对设备实际速率后手动重连。", "warn");
          return { wiredReopened: false, wiredVerified: false, deviceBaudKnown: false };
        }
        knownDeviceBaud = validEffective;
        byId("baudSelect").value = String(validEffective);
        if (!lock.oldPort) {
          setConnectionMessage(`设备 RS232 已生效为 ${validEffective} bps，有线端口引用缺失，请手动选择端口重连。`, "warn");
          return { wiredReopened: false, wiredVerified: false, deviceBaudKnown: true, deviceBaud: validEffective };
        }
        lock.phase = "reopening";
        try {
          await client.open(lock.oldPort, validEffective);
        } catch (openErr) {
          const diag = buildSerialDiagSuffix(openErr, { stage: "reopen", pcBaud: validEffective, deviceBaud: validEffective });
          appendSystem(`设备已生效 ${validEffective} bps，但有线串口自动重开失败：${diag}`);
          setConnectionMessage(
            `设备 RS232 已生效为 ${validEffective} bps，但有线串口自动重开失败，请确认端口后以 ${validEffective} bps 手动重连。`,
            "error",
            diag
          );
          return {
            wiredReopened: false,
            wiredVerified: false,
            deviceBaudKnown: true,
            deviceBaud: validEffective,
            wiredError: String(openErr?.message ?? openErr)
          };
        }
        lock.phase = "verifying";
        const verify = await verifyWiredRs232Baud(validEffective, txId);
        if (verify.ok) {
          if (persisted === true) {
            localStorage.setItem("ntn.pc.baud", String(validEffective));
          }
          const suffix = persisted === false
            ? "（临时生效，未持久化至 Flash）"
            : persisted === true
              ? "（已保存至 Flash）"
              : "（持久化状态未知）";
          const mismatchNote = targetBaud && validEffective !== targetBaud
            ? `（目标 ${targetBaud} / 实际 ${validEffective}）`
            : "";
          appendSystem(`有线串口已按 ${validEffective} bps 重开并通过 AT+MCURS232? 独立回读验证${suffix}${mismatchNote}`);
          setConnectionMessage(`已自动按 ${validEffective} bps 重开有线串口并验证通过${suffix}${mismatchNote}。`, persisted === false || mismatchNote ? "warn" : "ok");
          return {
            wiredReopened: true,
            wiredVerified: true,
            deviceBaudKnown: true,
            deviceBaud: validEffective
          };
        }
        appendSystem(`有线串口已按 ${validEffective} bps 重开，但独立回读 AT+MCURS232? 未确认（${verify.reason}）`);
        setConnectionMessage(`有线串口已按 ${validEffective} bps 重开，但独立回读 AT+MCURS232? 未确认，请手动查询核对。`, "warn");
        return {
          wiredReopened: true,
          wiredVerified: false,
          deviceBaudKnown: true,
          deviceBaud: validEffective,
          wiredError: verify.reason
        };
      } finally {
        if (btBaudCoordLock?.txId === txId) {
          btBaudCoordLock = null;
        }
        setControls(Boolean(client.connected));
      }
    },
    abortBluetoothBaudTx: (txId, reason = "aborted") => {
      if (btBaudCoordLock?.txId !== txId) return false;
      btBaudCoordLock = null;
      knownDeviceBaud = null;
      appendSystem(`蓝牙改速协调事务 #${txId} 已中止（${reason}），有线串口保持断开`);
      setControls(Boolean(client.connected));
      return true;
    }
  };

  if (typeof initBluetoothPage === "function") {
    btPageController = initBluetoothPage({
      isWiredBusy: () => Boolean(
        extensionExclusive || otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight
      ),
      wiredBaudCoordinator,
      queryWiredBtContext: async () => {
        if (!client.connected) throw new Error("当前未连接有线串口");
        if (extensionExclusive || otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight || btBaudCoordLock) {
          throw new Error("当前有线串口正忙，请稍后读取");
        }
        stopBtNamePoll();
        clearWiredBtIdentity();
        const data = await new Promise((resolve, reject) => {
          queryAt("AT+MCUBTNAME?", resolve).catch(reject);
        });
        if (!data || !client.connected) throw new Error("未收到当前串口设备完整的蓝牙名称应答");
      },
      onViewSwitch: showWired => {
        wiredViewVisible = Boolean(showWired);
      }
    });
    pushWiredBtContext();
    const activeLang = typeof getUiLanguage === "function" ? getUiLanguage() : uiLang;
    if (typeof setUiLanguage === "function" && activeLang && activeLang !== "zh") {
      setUiLanguage(activeLang, { persist: false });
    }
  }
  if (typeof FACTORY_BUILD !== "undefined" && FACTORY_BUILD && typeof loadFactoryModule === "function") {
    void loadFactoryModule().then(mod => mod?.initFactoryTest?.({
      client,
      appendLog,
      appendSystem,
      isConsoleBusy: () => Boolean(
        otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || baudSelfTestActive || commandInFlight || btPageController?.isBusy?.()
      ),
      onEnterExclusive: () => {
        stopNetworkRefresh();
        stopBtNamePoll();
        resetQuery();
        clearPendingBaud();
        clearPendingMaintenance();
        setCommandInFlight(false);
        textStream = "";
        extensionExclusive = true;
        wiredViewVisible = false;
        btPageController?.setExternalExclusive?.(true);
      },
      onExitExclusive: () => {
        extensionExclusive = false;
        wiredViewVisible = true;
        setCommandInFlight(false);
        textStream = "";
        btPageController?.setExternalExclusive?.(false);
        setControls(client.connected);
      },
      syncWorkMode: mode => {
        if (mode === 0 || mode === 1) {
          effectiveMode = mode;
          byId("modeValue").textContent = mode === 0 ? t("模式0 · AT透传") : t("模式1 · RAW上行");
          if (mode === 0) {
            clearPendingMaintenance();
            setBadge(byId("maintenanceBadge"), "RAW/普通模式");
          }
        }
      }
    })).catch(() => {});
  }
}

init();

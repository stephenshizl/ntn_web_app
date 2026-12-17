import { SerialClient } from "./serial-client.js";
import { FACTORY_BUILD, loadFactoryModule } from "./build-profile.js";
import { initBluetoothPage } from "./bt-page.js";
import { getUiLanguage, initI18n, onUiLanguageChange, setUiLanguage, t } from "./i18n.js";
import { initUserGuide } from "./user-guide.js";
import { inspectMcuPackage, OtaInput, sendMcuPackage } from "./mcu-ota.js";
import { NTN_STATE, openNtnUpgradeSession, prepareNtnPackage, queryNtnCapability } from "./ntn-upgrade.js";
import { extractReleaseApp } from "./release-hex.js";
import {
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
let pendingMaintenance = null;
let pendingBaud = null;
let pendingBaudTimer = null;
let pendingMaintenanceTimer = null;
let maintenanceConfirmed = false;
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
let btBaudCoordLock = null;
let knownDeviceBaud = null;
let wiredIdentitySessionId = 0;
let lastConnectionNotice = { zh: "", rawSuffix: "", kind: "info" };
let lastBadgeState = { text: "串口未连接", kind: "" };
const SUPPORTED_RS232_BAUDS = new Set([9600, 19200, 38400, 57600, 115200]);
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
  if (name === "NotFoundError") {
    return {
      zh: "未选择串口，或浏览器没有发现可选端口。请确认 USB 转 RS232 已在设备管理器中显示为 COM 口。",
      rawSuffix
    };
  }
  if (name === "SecurityError") {
    return {
      zh: "浏览器阻止了串口权限。请用 Chrome/Edge 桌面版，并通过本地安全地址打开本页面。",
      rawSuffix
    };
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
      zh: "串口无法打开，可能涉及端口占用、驱动异常或设备状态异常。请确认已释放且无其他程序/标签页占用后重试。",
      rawSuffix
    };
  }
  return { zh: `串口操作失败：${message}`, rawSuffix: effStage ? rawSuffix : "" };
}

function serialErrorMessage(error, opts = {}) {
  const { zh, rawSuffix } = serialErrorParts(error, opts);
  return rawSuffix ? `${t(zh)} ${rawSuffix}` : t(zh);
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
  const target = byId("rawLog");
  target.textContent += line;
  if (target.textContent.length > 600000) target.textContent = target.textContent.slice(-450000);
  target.scrollTop = target.scrollHeight;
  readableLog.append(direction, bytes, entry.time, note);
  const readable = byId("serialLog");
  readable.textContent = readableLog.toString();
  readable.scrollTop = readable.scrollHeight;
}

function appendSystem(message) {
  appendLog("SYSTEM", new TextEncoder().encode(t(message)));
}

function setControls(connected) {
  const cleanupFailed = client.state === "cleanup_failed";
  const closing = client.state === "closing";
  const opening = client.state === "opening";
  const coordLocked = Boolean(btBaudCoordLock);
  const lingering = Boolean(client.hasLingeringResource?.());
  byId("connectButton").disabled = connected || opening || closing || coordLocked || !SerialClient.isSupported();
  byId("disconnectButton").disabled = (!connected && !cleanupFailed && !lingering) || closing || coordLocked;
  byId("disconnectButton").textContent = t(cleanupFailed ? "重试释放串口" : "断开");
  byId("connectAuthorizedButton").disabled = connected || opening || closing || coordLocked || !SerialClient.isSupported();
  document.querySelectorAll("[data-at], form button, #sendTextButton, #sendHexButton, #enterMaintenanceButton, #exitMaintenanceButton, #changeBaudButton, #networkQueryButton, #simQueryButton")
    .forEach(button => { button.disabled = !connected || Boolean(otaInput) || coordLocked; });
  byId("mcuOtaStart").disabled = !connected || Boolean(otaInput) || coordLocked;
  byId("mcuOtaRecovery").disabled = !connected || Boolean(otaInput) || coordLocked;
  byId("mcuOtaCancel").disabled = !otaCanCancel;
  for (const id of ["ntnUpgradeProbe", "ntnUpgradeStart", "ntnUpgradeRecover"]) {
    byId(id).disabled = !connected || Boolean(otaInput) || coordLocked;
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
  maintenanceConfirmed = false;
}

function beginMaintenance(action) {
  if (pendingMaintenance) throw new Error("已有维护操作进行中");
  pendingMaintenance = action;
  maintenanceConfirmed = false;
  pendingMaintenanceTimer = setTimeout(() => {
    clearPendingMaintenance();
    setBadge(byId("maintenanceBadge"), "维护状态未知", "warn");
    appendSystem("维护操作未收到确认，请查询维护入口状态后重试");
  }, 8000);
}

function resetQuery(message = "点击快捷查询查看设备应答") {
  if (queryTimer !== null) clearTimeout(queryTimer);
  queryTimer = null;
  pendingQuery?.onComplete?.(null);
  pendingQuery = null;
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

async function queryAt(command, onComplete) {
  if (pendingQuery) throw new Error("请等待当前查询结束");
  const prefix = command.replace(/^AT/, "").replace(/\?$/, "");
  pendingQuery = { command, prefix: prefix === "+MCUQUEUE" ? "+MCUSTAT" : prefix, matched: false, lines: [], onComplete };
  if (command === "AT+MCUSELFTEST?") renderSelfTest("等待设备应答");
  byId("queryResponse").textContent = "—";
  byId("queryMessage").textContent = `${command} · ${t("等待设备应答")}`;
  byId("queryMessage").className = "";
  queryTimer = setTimeout(() => {
    if (pendingQuery?.command === "AT+MCUSTAT?") pendingModemAfterMode = null;
    if (pendingQuery) finishQueryStatus(pendingQuery, false);
    pendingQuery?.onComplete?.(null);
    pendingQuery = null;
    queryTimer = null;
    byId("queryMessage").textContent = t("查询超时：请检查波特率、连接和模式1维护状态");
    byId("queryMessage").className = "error";
  }, 5000);
  try {
    await sendAt(command);
  } catch (error) {
    if (pendingQuery) finishQueryStatus(pendingQuery, false);
    resetQuery("查询发送失败");
    throw error;
  }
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

function finishQueryStatus(query, ok) {
  if (query.command === "AT+MCUSELFTEST?") {
    const value = ok ? query.data : null;
    if (typeof value?.nor_ready !== "boolean" || typeof value.queue_ready !== "boolean") {
      renderSelfTest("自检未完成，请确认连接和固件支持");
      return;
    }
    if (value.nor_ready) byId("bootDiagnostic").hidden = true;
    const fault = !value.nor_ready || !value.queue_ready;
    const items = [
      ["外置 NOR", value.nor_ready ? "可用" : "初始化或分区异常", !value.nor_ready],
      ["离线存储", value.queue_ready ? "可用" : "不可用", !value.queue_ready],
      ["配置", value.config_saved === true ? "已加载保存配置" : "未加载保存配置", false],
      ["GNSS", value.gnss_valid === true ? "定位有效" : "未定位", false],
      ["NTN 入网", registrationLabel(value.registered), false],
    ];
    if (Number.isInteger(value.ntn_error) && value.ntn_error !== 0)
      items.push(["NTN 最近错误码", String(value.ntn_error), false]);
    renderSelfTest(fault ? "检测到存储异常" : "存储检查通过", items, value.sn);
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

function updateQueryResponse(line) {
  if (!pendingQuery) return;
  if (line.startsWith(`${pendingQuery.prefix}:`)) {
    pendingQuery.matched = true;
    const data = extractJsonResponse(line, pendingQuery.prefix);
    pendingQuery.data = data;
    pendingQuery.lines.push(data ? `${pendingQuery.prefix}:\n${JSON.stringify(data, null, 2)}` : line);
  } else if (/^\+MCUERROR:/.test(line)) {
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
    pendingQuery.onComplete?.(completedOk ? pendingQuery.data : null);
    if (completedCommand === "AT+MCUBTNAME?" && completedOk && pendingQuery.data) {
      updateWiredBtIdentity(pendingQuery.data);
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
    byId("firmwareValue").textContent = version.fw ?? "—";
    byId("hardwareValue").textContent = version.hw ?? "—";
    byId("buildValue").textContent = version.build ?? "—";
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
  if (mode === 0 || mode === 1) {
    effectiveMode = mode;
    if (mode !== 0) stopNetworkRefresh();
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
  const line = rawLine.trim();
  if (!line) return;
  showBootDiagnostic(line);
  if (/^(OK|ERROR|\+CME ERROR:.*|\+CMS ERROR:.*)$/.test(line)) commandInFlight = false;
  if (line.includes("[BOOT] NTN-Terminal started")) {
    commandInFlight = false;
    resetQuery("设备已重启，请重新查询");
    resetTelemetry();
    clearWiredBtIdentity();
    clearPendingBaud();
    clearPendingMaintenance();
    setBadge(byId("maintenanceBadge"), "维护状态未知");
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
    byId("btNameIdentity").textContent=`Terminal SN: ${identity.terminal_sn}\nModem SN: ${identity.modem_sn}\nIMEI: ${identity.imei}`;
    wiredBtContext.sessionId = client.sessionId || wiredIdentitySessionId || (client.connected ? 1 : 0);
    wiredBtContext.terminalSn = String(identity.terminal_sn ?? "").trim();
    wiredBtContext.modemSn = String(identity.modem_sn ?? "").trim();
    wiredBtContext.imei = String(identity.imei ?? "").trim();
    if (identity.mcu_uid) wiredBtContext.mcuUid = String(identity.mcu_uid).trim();
    if (identity.mac) wiredBtContext.mac = String(identity.mac).trim();
    wiredBtContext.updatedAt = new Date().toISOString();
    pushWiredBtContext();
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
  if ((applied?.state === "APPLIED" && applied.baud === client.baudRate && applied.persisted !== false)
      || (baud && baud.effective_baud === client.baudRate && baud.persisted !== false)) {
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
  if (reportedMode === 0 || reportedMode === 1) {
    effectiveMode = reportedMode;
    if (reportedMode !== 0) stopNetworkRefresh();
  }
  if (applied?.mode === 0 || mode?.effective === 0) {
    clearPendingMaintenance();
    setBadge(byId("maintenanceBadge"), "RAW/普通模式");
  }
  if (pendingMaintenance && typeof applied?.pc_config === "boolean") {
    maintenanceConfirmed = applied.pc_config === (pendingMaintenance === "enter");
  }
  const maintenance = extractJsonResponse(line, "+MCUCFG");
  if (typeof maintenance?.active === "boolean") {
    setBadge(byId("maintenanceBadge"), maintenance.active ? "维护模式" : "RAW/普通模式", maintenance.active ? "warn" : "");
  }
  if (line === "OK" && pendingMaintenance && maintenanceConfirmed) {
    const active = pendingMaintenance === "enter";
    setBadge(byId("maintenanceBadge"), active ? "维护模式" : "RAW/普通模式", active ? "warn" : "");
    clearPendingMaintenance();
  }
  if (line === "ERROR") {
    if (lastRequestIsName) {
      stopBtNamePoll();lastRequestIsName=false;
      byId("btNameState").textContent=t("名称请求失败，请检查固件支持和连接状态");
    }
    clearPendingMaintenance();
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
  if (btBaudCoordLock && btBaudCoordLock.txId !== coordTxId) {
    throw new Error(`蓝牙正在协调修改当前终端 RS232 波特率，已暂停${actionName}，请等待改速完成`);
  }
  if (!coordTxId && btPageController?.isBusy?.()) {
    throw new Error(`蓝牙无线控制台当前有未完成事务（握手/固件升级/Loader等待/待回读或业务指令），为避免同终端冲突，请等待其完成或退出后再执行${actionName}`);
  }
}

async function sendBytes(bytes, note = "", options = {}) {
  if (otaInput) throw new Error("固件升级正在使用串口");
  guardNoBluetoothConflict("有线串口指令发送", options);
  commandInFlight = true;
  try { await client.write(bytes); }
  catch (error) { commandInFlight = false; throw error; }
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
    setBadge(byId("connectionBadge"), "正在打开串口", "warn");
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
    resetWiredBtContext();
    commandInFlight = false;
    stopBtNamePoll();
    stopNetworkRefresh();
    clearPendingBaud();
    clearPendingMaintenance();
    setBadge(byId("connectionBadge"), "释放失败", "error");
    const { zh, rawSuffix } = serialErrorParts(state.error ?? new Error("端口释放失败"), { stage: "close" });
    appendSystem(`串口释放失败：${rawSuffix}`);
    setConnectionMessage(zh, "error", rawSuffix);
    return;
  }
  if (state.connected) {
    wiredIdentitySessionId = state.sessionId || (wiredIdentitySessionId + 1);
    const usb = state.info ?? {};
    const identity = usb.usbVendorId
      ? `VID:${usb.usbVendorId.toString(16).padStart(4, "0")} PID:${(usb.usbProductId ?? 0).toString(16).padStart(4, "0")}`.toUpperCase()
      : "已授权串口";
    setBadge(byId("connectionBadge"), `${state.baudRate} · 已连接`, "ok");
    byId("portInfo").textContent = identity;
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
  } else {
    resetWiredBtContext();
    commandInFlight = false;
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
    setBadge(byId("maintenanceBadge"), "维护状态未知");
    setBadge(byId("connectionBadge"), "串口未连接");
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
  if (otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || commandInFlight) {
    throw new Error("串口有操作正在执行");
  }
  if (effectiveMode === 1 && !maintenanceConfirmed) throw new Error("模式 1 请先进入维护模式");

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
  const file = byId("mcuOtaFile").files[0];
  const isHex = file?.name.toLowerCase().endsWith(".hex");
  if (!file || file.size > (isHex ? 2 * 1024 * 1024 : 0x5c000))
    throw new Error("请选择整机 HEX 或 App 签名 BIN");
  const image = isHex ? extractReleaseApp(await file.text()) : new Uint8Array(await file.arrayBuffer());
  inspectMcuPackage(image);
  if (otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || commandInFlight) throw new Error("串口有操作正在执行");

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
    otaReopening = false;
    otaInput.close();
    otaInput = null;
    otaCanCancel = false;
    otaBinaryTransfer = false;
    commandInFlight = false;
    textStream = "";
    setControls(client.connected);
  }
}

async function performBaudSwitch(newBaud) {
  baudSwitching = true;
  if (pendingBaudTimer !== null) clearTimeout(pendingBaudTimer);
  pendingBaudTimer = null;
  appendSystem(`收到PENDING，准备以${newBaud}重新打开串口`);
  try {
    await new Promise(resolve => setTimeout(resolve, 80));
    await client.reopen(Number(newBaud));
    byId("baudSelect").value = String(newBaud);
    await new Promise(resolve => setTimeout(resolve, 750));
    await sendAt("AT+MCURS232?");
  } catch (error) {
    appendSystem(`自动改速失败：${error.message ?? error}；请手动选择新波特率后重连`);
  } finally {
    clearPendingBaud();
    baudSwitching = false;
  }
}

async function enterMaintenance() {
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
  const supported = SerialClient.isSupported();
  if (supported) {
    setBadge(byId("supportBadge"), "Web Serial可用", "ok");
    setConnectionMessage("点击“选择并连接串口”。若列表为空，请检查 USB 转 RS232 驱动、COM 口和端口占用。", "info");
  } else {
    setBadge(byId("supportBadge"), "浏览器不支持Web Serial", "error");
    setConnectionMessage("当前浏览器不支持 Web Serial。请使用 Chrome 或 Edge 桌面版，并从本地服务地址打开页面。", "error");
    byId("connectButton").disabled = true;
  }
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
      if (!wiredViewVisible || !client.connected || document.hidden || effectiveMode !== 0 || commandInFlight || pendingQuery || pendingMaintenance || pendingBaud || baudSwitching || btNamePoll || btBaudCoordLock) return;
      void runAction(() => queryModemStatus(false));
    }, 5000);
    if (!pendingQuery) void runAction(() => queryModemStatus(false));
  });

  byId("connectButton").addEventListener("click", () => runAction(async () => {
    guardNoBluetoothConflict("有线串口连接");
    const baud = Number(byId("baudSelect").value);
    setConnectionMessage("正在请求浏览器串口权限，请在弹出的端口列表中选择 USB 转 RS232 对应的 COM 口。", "info");
    await client.chooseAndConnect(baud);
    localStorage.setItem("ntn.pc.baud", String(baud));
  }, { connection: true }));
  byId("connectAuthorizedButton").addEventListener("click", () => runAction(async () => {
    guardNoBluetoothConflict("有线已授权串口连接");
    const baud = Number(byId("baudSelect").value);
    await client.connectAuthorized(baud);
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
    appendSystem(`浏览器已授权串口数量：${ports.length}`);
    setConnectionMessage(ports.length
      ? `浏览器已授权 ${ports.length} 个串口；点击“选择并连接串口”可重新选择。`
      : "尚未授权串口。点击“选择并连接串口”后，在浏览器弹窗选择 USB 转 RS232 对应的 COM 口。", "info");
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

  byId("enterMaintenanceButton").addEventListener("click", () => runAction(enterMaintenance));
  byId("exitMaintenanceButton").addEventListener("click", () => runAction(async () => {
    beginMaintenance("exit");
    try {
      await sendAt("AT+MCUCFG=0");
    } catch (error) {
      clearPendingMaintenance();
      throw error;
    }
  }));
  byId("changeBaudButton").addEventListener("click", () => runAction(async () => {
    if (pendingBaud) throw new Error("已有改速操作进行中");
    pendingBaud = Number(byId("newBaudSelect").value);
    pendingBaudTimer = setTimeout(() => {
      clearPendingBaud();
      appendSystem("改速未收到确认，请核对设备实际波特率后重试");
    }, 10000);
    try {
      await sendAt(`AT+MCURS232=${pendingBaud}`);
    } catch (error) {
      clearPendingBaud();
      throw error;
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
    if (event.port === client.port) void client.disconnect().catch(() => {});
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
        extensionExclusive || otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || commandInFlight || btBaudCoordLock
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
      if (extensionExclusive || otaInput || pendingBaud || baudSwitching || pendingMaintenance || pendingQuery || commandInFlight) {
        throw new Error("当前有线串口正在执行升级、维护或查询任务，请等待完成后再通过蓝牙修改波特率");
      }
      const lingering = Boolean(client.hasLingeringResource?.());
      if (!client.connected && !lingering) {
        return { mode: "no_wired" };
      }
      if (!client.connected && lingering) {
        throw new Error("有线串口存在未释放资源，请先在【有线串口配置台】完成释放后再通过蓝牙修改波特率");
      }
      const identityCheck = compareTerminalIdentity(wiredBtContext, btIdentity);
      if (identityCheck.relation === "different") {
        return { mode: "different_terminal", identityCheck };
      }
      if (identityCheck.relation !== "same") {
        throw new Error("有线串口已连接但尚未核验与当前蓝牙终端为同一设备，请先断开有线串口（或读取有线设备身份核验同板）后再通过蓝牙修改波特率");
      }
      const oldPort = client.port;
      const oldBaud = Number(client.baudRate) || 0;
      const oldSessionId = client.sessionId || wiredIdentitySessionId;
      btBaudCoordLock = {
        txId,
        targetBaud,
        oldBaud,
        oldPort,
        oldSessionId,
        phase: "releasing"
      };
      stopNetworkRefresh();
      stopBtNamePoll();
      setControls(false);
      appendSystem(`蓝牙同板改速事务 #${txId}：正在安全释放有线串口（原 ${oldBaud} bps -> 目标 ${targetBaud} bps）`);
      setConnectionMessage("蓝牙正在为当前同一终端修改 RS232 波特率，正在释放有线串口…", "info");
      try {
        await client.disconnect(false);
        if (client.hasLingeringResource?.() || client.state === "cleanup_failed") {
          throw new Error("有线串口未能确认释放完成");
        }
      } catch (error) {
        btBaudCoordLock = null;
        setControls(Boolean(client.connected));
        throw new Error(`有线串口释放失败，已阻止蓝牙下发改速：${error?.message ?? error}`);
      }
      btBaudCoordLock.phase = "bt_writing";
      setControls(false);
      setConnectionMessage("有线串口已安全释放，正在通过蓝牙写入并回读新 RS232 波特率…", "info");
      return { mode: "coordinated", txId, oldBaud, oldSessionId, identityCheck };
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
        extensionExclusive || otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || commandInFlight
      ),
      wiredBaudCoordinator,
      queryWiredBtContext: async () => {
        if (!client.connected) throw new Error("当前未连接有线串口");
        if (extensionExclusive || otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || commandInFlight || btBaudCoordLock) {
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
        otaInput || pendingQuery || pendingBaud || pendingMaintenance || baudSwitching || commandInFlight || btPageController?.isBusy?.()
      ),
      onEnterExclusive: () => {
        stopNetworkRefresh();
        stopBtNamePoll();
        resetQuery();
        clearPendingBaud();
        clearPendingMaintenance();
        commandInFlight = false;
        textStream = "";
        extensionExclusive = true;
        wiredViewVisible = false;
        btPageController?.setExternalExclusive?.(true);
      },
      onExitExclusive: () => {
        extensionExclusive = false;
        wiredViewVisible = true;
        commandInFlight = false;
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

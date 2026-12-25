// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import {
  BT_OTA_STATE,
  CTRL2_RAW_MAX_PAYLOAD,
  GNSS_UNKNOWN_AGE,
  bytesToHex,
  decodeHexBytes,
  encodeRawDataInput,
  extractPrefixedJson,
  extractPrefixedLine,
  formatBtOtaState,
  formatDownlinkPreview,
  formatRawDataAckError,
  modemRegistrationLabel,
  modemSimLabel,
  normalizeAtCommand,
  parseEndpointPort,
  parseGnssReading,
  parseMcuDataSrc,
  parseModemRegistration,
  parseModemSim,
  parseTimeReading,
  shouldRefreshModem,
  validEndpointHost
} from "./ctrl2-codec.js";
import { RS232_BAUD_RATES } from "./protocol.js";
import { BtSppClient, SPP_RAW_TIMEOUT_MS, hasCtrl2LocalOk } from "./bt-spp-client.js";
import {
  abortBtMcuOtaSession,
  normalizeValidUid24,
  prepareBtMcuPackage,
  queryBtMcuOtaStatus,
  queryDeviceUidViaLegacyAt,
  runBtMcuOtaUpload,
  verifyBtMcuOtaAfterReboot
} from "./bt-mcu-ota.js";
import {
  BtNtnOtaSession,
  formatNupgError,
  formatNupgPhase,
  formatNupgState,
  prepareBtNtnPackage,
  verifyBtNtnAfterInstall
} from "./bt-ntn-ota.js";
import { NTN_STATE } from "./ntn-upgrade.js";
import { onUiLanguageChange, t } from "./i18n.js";
import { BtBleOtaController, evaluateBleCandidateSelection, normalizeMac } from "./bt-ble-ota.js";
import { detectRuntimeCapabilities } from "./serial-client.js";

const BT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,31}$/;
const SETTINGS_READ_SEQ = ["AT+MCUMODE?", "AT+MCUHOST?", "AT+MCUPORT?", "AT+MCURS232?"];

function normalizeUid24(value) {
  const clean = String(value ?? "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (!/^[0-9A-F]{24}$/.test(clean) || /^0+$/.test(clean)) return "";
  return clean;
}

function parseStrictJsonInteger(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatClock(ms = Date.now()) {
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8);
}

function formatAgeSec(ageMs) {
  if (ageMs == null || ageMs === GNSS_UNKNOWN_AGE) return "—";
  return `${(ageMs / 1000).toFixed(1)} s`;
}

export function classifyPersistFlag(obj) {
  if (!obj || typeof obj !== "object") return "unknown";
  if (obj.persisted === false || obj.volatile === true) return "volatile";
  if (obj.persisted === true) return "persisted";
  return "unknown";
}

export function verifyMcuLocalWriteReply(command, replyText) {
  const cleanCmd = normalizeAtCommand(command, { isLocal: true });
  const rawTrimmed = String(replyText ?? "").trim();
  if (!hasCtrl2LocalOk(replyText)) {
    const err = new Error(`${cleanCmd} 写入未成功：${rawTrimmed || "未收到完整 OK 终态"}`);
    err.rawReply = String(replyText ?? "");
    throw err;
  }
  if (!String(replyText ?? "").includes("+MCUAPPLY:")) {
    const err = new Error(`${cleanCmd} 缺少 +MCUAPPLY 应用确认响应：${rawTrimmed}`);
    err.rawReply = String(replyText ?? "");
    throw err;
  }
  const applied = extractPrefixedJson(replyText, "+MCUAPPLY:");
  if (applied?.state !== "APPLIED") {
    const err = new Error(`${cleanCmd} 未处于 APPLIED 状态 (state=${applied?.state ?? "未知"})`);
    err.rawReply = String(replyText ?? "");
    throw err;
  }

  const eqIdx = cleanCmd.indexOf("=");
  const key = (eqIdx >= 0 ? cleanCmd.slice(0, eqIdx) : cleanCmd).toUpperCase();
  const valPart = eqIdx >= 0 ? cleanCmd.slice(eqIdx + 1) : "";

  if (key === "AT+MCUMODE" || key === "AT+SETWORKMODE") {
    const modeToken = valPart.split(",")[0];
    const expectedMode = Number(modeToken);
    if (!Number.isInteger(applied.mode) || Number(applied.mode) !== expectedMode) {
      throw new Error(`${cleanCmd} 响应模式不匹配 (期望 ${expectedMode}，返回 ${applied.mode ?? "空"})`);
    }
  } else if (key === "AT+MCUHOST" || key === "AT+MCUIP") {
    if (typeof applied.host !== "string" || applied.host !== valPart) {
      throw new Error(`${cleanCmd} 响应主机地址不匹配 (期望 "${valPart}"，返回 "${applied.host ?? ""}")`);
    }
  } else if (key === "AT+MCUPORT") {
    const [expRemStr, expLocStr] = valPart.split(",");
    const expRem = Number(expRemStr);
    const expLoc = Number(expLocStr);
    if (Number(applied.remote) !== expRem || Number(applied.local) !== expLoc) {
      throw new Error(
        `${cleanCmd} 响应端口不匹配 (期望 ${expRem},${expLoc}，返回 ${applied.remote ?? "?"},${applied.local ?? "?"})`
      );
    }
  } else if (key === "AT+MCURS232" || key === "AT+MCUBAUD") {
    const baudToken = valPart.split(",")[0];
    const expectedBaud = Number(baudToken);
    if (Number(applied.baud) !== expectedBaud) {
      throw new Error(`${cleanCmd} 响应波特率不匹配 (期望 ${expectedBaud}，返回 ${applied.baud ?? "空"})`);
    }
  }

  return {
    command: cleanCmd,
    applied,
    persistState: classifyPersistFlag(applied)
  };
}

export function buildBluetoothConsoleMarkup() {
  return `
    <section class="panel span-2">
      <div class="panel-title">
        <div><span class="step">B1</span><h2>蓝牙芯片固件升级 (AC6323A · BLE 直连)</h2></div>
        <div class="bt-status-strip">
          <span id="btBleBadge" class="bt-pill">BLE 未连接</span>
        </div>
      </div>
      <p class="hint">此通道通过电脑自身 BLE 直接连接 AC6323A 蓝牙芯片 (服务 0xAE00 / RCSP)，不经过 MCU。实机验收请先拔掉 RS232 串口线并断开手机蓝牙；启动升级前会自动断开下方经典蓝牙 SPP 业务连接。</p>

      <div class="bt-milestones">
        <div id="btMileAuthCard" class="bt-milestone">
          <span>步骤 1 · 连接并认证设备</span>
          <strong id="btMileAuthVal">待连接验证</strong>
        </div>
        <div id="btMileModeCard" class="bt-milestone">
          <span>步骤 2 · 查看当前版本</span>
          <strong id="btMileModeVal">—</strong>
        </div>
        <div id="btMileVerifyCard" class="bt-milestone">
          <span>步骤 3 · 升级后核验版本</span>
          <strong id="btMileVerifyVal">待升级后核验</strong>
        </div>
      </div>

      <div id="btBleDiscoveryBox" class="bt-discovery-box">
        <p id="btBleWiredBanner" class="bt-wired-banner disconnected">当前有线串口：未连接（无法自动识别串口设备对应的蓝牙，请人工确认要连接的终端）</p>
        <div class="toolbar">
          <button id="btBleConnectBtn" type="button" class="primary">直接连接蓝牙设备</button>
          <button id="btBleScanBtn" type="button">多台设备：先扫描区分再连接</button>
          <button id="btBleReadWiredBtn" type="button" class="ghost" disabled>识别当前串口设备蓝牙名</button>
          <button id="btBleDisconnectBtn" type="button" disabled>断开蓝牙</button>
        </div>
        <p id="btBleScanSummary" class="hint" style="margin:0">只有 1 台设备可直接点【直接连接蓝牙设备】；周围有多台 NTN 设备时，点【多台设备：先扫描区分再连接】查看列表并区分当前串口板。</p>
        <div id="btBleCandidateListWrap" hidden>
          <div id="btBleCandidateList" class="bt-candidate-list"></div>
          <div class="toolbar" style="margin-top:8px">
            <button id="btBleConnectSelectedBtn" type="button" class="primary" disabled>连接上方勾选的设备</button>
          </div>
        </div>
      </div>

      <div class="toolbar">
        <label style="min-width:240px;flex:1">选择蓝牙固件包 (.ufw)
          <input id="btBleFileInput" type="file" accept=".ufw">
        </label>
        <label style="min-width:220px;flex:1">选择版本清单 (.json，可选)
          <input id="btBleManifestInput" type="file" accept=".json,application/json">
        </label>
        <button id="btBleStartBtn" type="button" class="warn" disabled>开始升级蓝牙固件</button>
        <button id="btBleExportEvidenceBtn" type="button" class="ghost">导出验收记录</button>
      </div>

      <p id="btBleFileSummary" class="hint">尚未选择 .ufw 蓝牙固件文件。</p>

      <div id="btBleRelayBox" class="bt-relay-callout" hidden>
        <strong id="btBleRelayTitle">单备份升级阶段接力 / 重启核验</strong>
        <p id="btBleRelayDesc" style="margin:0;font-size:13px"></p>
        <div class="toolbar">
          <button id="btBleLoaderContinueBtn" type="button" class="warn" hidden>阶段 2：选择升级引导器 (Loader) 继续写入</button>
          <button id="btBlePostVerifyBtn" type="button" class="primary" hidden>升级后重连核验新版本</button>
        </div>
      </div>

      <div class="ntn-progress">
        <strong>BLE 固件传输进度</strong>
        <progress id="btBleProgress" max="100" value="0"></progress>
        <p id="btBleStatus" role="status">等待选择 BLE 蓝牙芯片或导入 .ufw 固件。</p>
      </div>
    </section>

    <section class="panel span-2">
      <div class="panel-title">
        <div><span class="step">B2</span><h2>经典蓝牙 SPP 终端业务连接</h2></div>
        <div class="bt-status-strip">
          <span id="btSppBadge" class="bt-pill">业务蓝牙未连接</span>
        </div>
      </div>
      <p id="btSppGuideHint" class="hint"><strong>重要：</strong>浏览器无法直接搜索未配对的经典蓝牙。请先在系统蓝牙设置中完成目标终端（如 NTN-Terminal-&lt;IMEI&gt;）的<strong>配对</strong>，再点击下方按钮连接。若弹窗显示“找不到任何兼容设备”，请确认已完成系统配对且浏览器拥有蓝牙权限。</p>
      <div class="toolbar">
        <button id="btSppConnectBtn" type="button" class="primary">连接已配对蓝牙终端 (标准 SPP)</button>
        <button id="btSppCompatBtn" type="button" class="ghost">兼容模式：系统蓝牙传出 COM 口</button>
        <button id="btSppCancelBtn" type="button" disabled>取消握手</button>
        <button id="btSppDisconnectBtn" type="button" disabled>断开业务蓝牙</button>
      </div>
      <p id="btSppPortHint" class="hint" hidden></p>
      <p id="btSppMessage" class="connection-message info" role="status">未连接经典蓝牙 SPP。连接握手机制为只读查询 AT+MCUVER?（分阶段超时保护）。</p>
    </section>

    <section class="panel">
      <div class="panel-title">
        <div><span class="step">B3</span><h2>终端版本、状态与终端设备自检</h2></div>
      </div>
      <div class="toolbar">
        <button id="btVerQueryBtn" type="button" disabled>查询 MCU 版本</button>
        <button id="btStatQueryBtn" type="button" disabled>查询运行状态</button>
        <button id="btSelfTestBtn" type="button" disabled>运行终端设备自检</button>
      </div>
      <div class="telemetry-grid">
        <article><span>MCU 固件版本</span><strong id="btMcuFwVal">—</strong></article>
        <article><span>硬件 / Build</span><strong id="btMcuBuildVal">—</strong></article>
        <article><span>运行模式 / 队列</span><strong id="btRuntimeStatVal">—</strong></article>
      </div>
      <div class="query-result">
        <h3>终端设备自检（范围同手机 App）</h3>
        <p id="btSelfTestResult" class="bt-pre-box">尚未执行终端自检</p>
      </div>
    </section>

    <section class="panel">
      <div class="panel-title">
        <div><span class="step">B4</span><h2>蓝牙名称与终端身份</h2></div>
      </div>
      <p id="btNameStateVal" class="hint">连接业务蓝牙后自动读取名称与身份</p>
      <pre id="btNameDetailVal" class="bt-pre-box">—</pre>
      <div class="toolbar" style="margin-top:12px">
        <label style="flex:1;min-width:180px">手动蓝牙名称 (1–31位字母/数字/_/-)
          <input id="btNameInput" type="text" maxlength="31" placeholder="NTN-SiteA-01">
        </label>
        <button id="btNameSetBtn" type="button" disabled>保存手动名称</button>
      </div>
      <div class="toolbar" style="margin-top:10px">
        <button id="btNameQueryBtn" type="button" disabled>查询名称与身份</button>
        <button id="btNameAutoBtn" type="button" disabled>恢复自动命名</button>
        <button id="btNameRefreshBtn" type="button" disabled>刷新模组身份</button>
      </div>
    </section>

    <section class="panel">
      <div class="panel-title">
        <div><span class="step">B5</span><h2>终端 GNSS 定位与 UTC 授时</h2></div>
      </div>
      <div class="toolbar">
        <button id="btGnssQueryBtn" type="button" disabled>刷新定位与时间</button>
        <button id="btTimeQueryBtn" type="button" disabled>仅查 UTC 时间</button>
        <label class="inline-check"><input id="btGnssAutoCheck" type="checkbox" disabled>每 5 秒自动刷新定位</label>
      </div>
      <div class="telemetry-grid">
        <article><span>定位状态</span><strong id="btGnssStatusVal">蓝牙未连接</strong></article>
        <article><span>纬度 / 经度</span><strong id="btGnssCoordVal">—</strong></article>
        <article><span>卫星数 / 定位质量</span><strong id="btGnssSatsVal">—</strong></article>
        <article><span>星座配置</span><strong id="btGnssConstelVal">—</strong></article>
        <article><span>海拔 / 地面速度</span><strong id="btGnssMotionVal">—</strong></article>
        <article><span>UTC 时间</span><strong id="btGnssUtcVal">—</strong></article>
        <article><span>数据龄期 (GNSS / UTC)</span><strong id="btGnssAgeVal">—</strong></article>
        <article><span>最近刷新时刻</span><strong id="btGnssUpdatedVal">—</strong></article>
      </div>
    </section>

    <section class="panel">
      <div class="panel-title">
        <div><span class="step">B6</span><h2>NTN 卫星入网与 SIM 状态</h2></div>
      </div>
      <div class="toolbar">
        <button id="btNetQueryBtn" type="button" disabled>查询 NTN 入网</button>
        <button id="btSimQueryBtn" type="button" disabled>查询 SIM 状态</button>
        <label class="inline-check"><input id="btNetAutoCheck" type="checkbox" disabled>网络状态每 5 秒自动刷新</label>
      </div>
      <p class="hint">通过 CTRL2 NTN 通道发送只读 AT+CEREG? / AT+CPIN?（支持模式 0 与模式 1，单事务超时 65 秒）。</p>
      <div class="telemetry-grid">
        <article><span>NTN 注册状态</span><strong id="btNetStatusVal">网络状态未知</strong></article>
        <article><span>SIM 卡状态</span><strong id="btSimStatusVal">SIM状态未知</strong></article>
      </div>
    </section>

    <section class="panel span-2">
      <div class="panel-title">
        <div><span class="step">B7</span><h2>终端参数设置（顺序写入并逐项回读核验）</h2></div>
        <span id="btSettingsStatusVal" class="muted">未连接</span>
      </div>
      <p id="btSettingsSummaryVal" class="connection-message info">尚未读取终端设置（蓝牙通道在模式 1 连续串口采集中亦可免 +++ 静默读写配置）。</p>
      <p id="btSettingsVolatileBanner" class="bt-volatile-banner" hidden>注意：设备报告当前配置仅在 RAM 临时生效（persisted=false），断电重启后将恢复为 Flash 保存值！</p>

      <div class="config-grid" style="margin-top:14px">
        <div class="config-card">
          <h3>工作模式 (AT+MCUMODE)</h3>
          <div class="bt-mode-switch">
            <button id="btMode0Btn" type="button" class="bt-mode-btn" disabled>模式 0 · AT 透传</button>
            <button id="btMode1Btn" type="button" class="bt-mode-btn" disabled>模式 1 · 数据终端</button>
          </div>
          <p id="btModeDetailVal" class="hint">运行生效 (effective): — · 掉电保存 (saved): — · 持久化 (persisted): —</p>
        </div>

        <div class="config-card">
          <h3>UDP 目标服务器 (HOST &amp; PORT)</h3>
          <label>域名或 IPv4 地址
            <input id="btHostInput" type="text" placeholder="example.com">
          </label>
          <div class="two-cols">
            <label>远端端口 (1–65535)
              <input id="btRemotePortInput" type="number" min="1" max="65535" placeholder="8000">
            </label>
            <label>本地端口 (0=自动)
              <input id="btLocalPortInput" type="number" min="0" max="65535" value="0">
            </label>
          </div>
          <div class="toolbar">
            <button id="btSettingsReadBtn" type="button" disabled>读取终端设置</button>
            <button id="btSettingsSaveBtn" type="button" class="primary" disabled>保存并回读核验</button>
          </div>
        </div>

        <div class="config-card">
          <h3>有线 RS232 串口波特率</h3>
          <p id="btRs232CurrentVal" class="hint">当前 RS232 波特率：未知</p>
          <label>目标波特率 (8N1)
            <select id="btBaudSelect">
              <option value="9600">9600</option>
              <option value="19200">19200</option>
              <option value="38400">38400</option>
              <option value="57600">57600</option>
              <option value="115200" selected>115200</option>
              <option value="128000">128000</option>
              <option value="256000">256000</option>
            </select>
          </label>
          <button id="btBaudSetBtn" type="button" disabled>写入 RS232 波特率</button>
          <p id="btBaudWriteNotice" class="hint" hidden></p>
        </div>
      </div>
    </section>

    <section id="btRawDataPanel" class="panel span-2">
      <div class="panel-title">
        <div><span class="step">B7b</span><h2>模式 1 蓝牙业务数传 (SPP · CTRL2 0x09/0x0A)</h2></div>
        <div class="bt-status-strip">
          <span id="btDataSrcBadge" class="bt-pill">未连接</span>
        </div>
      </div>
      <p id="btRawCapNotice" class="connection-message info" role="status">连接业务蓝牙后自动查询 AT+MCUCAP? 与 AT+MCUDATASRC? 能力状态。</p>
      <div class="bt-datasrc-bar">
        <div class="bt-datasrc-meta">
          <strong id="btDataSrcDetailVal">当前数传输入源：— · 桥同步：— · 蓝牙可发：— · 队列：—</strong>
          <p class="hint" style="margin:4px 0 0">切换至蓝牙 SPP 数传前请先停止有线 RS232 传感器发送；蓝牙断开后不会自动切回串口，重启后默认恢复 RS232。</p>
        </div>
        <div class="toolbar compact">
          <button id="btDataSrcRefreshBtn" type="button" disabled>刷新数传状态</button>
          <button id="btDataSrcRs232Btn" type="button" class="bt-mode-btn" disabled>串口 RS232 数传</button>
          <button id="btDataSrcSppBtn" type="button" class="bt-mode-btn" disabled>蓝牙 SPP 数传 (RAM)</button>
        </div>
      </div>
      <div class="bt-raw-grid">
        <div>
          <div class="toolbar compact" style="margin-bottom:8px;justify-content:space-between">
            <label style="flex:0 0 auto">输入格式
              <select id="btRawFormatSelect">
                <option value="text" selected>文本 (UTF-8)</option>
                <option value="hex">HEX 十六进制</option>
              </select>
            </label>
            <span id="btRawByteCount" class="muted">0 / 256 B</span>
          </div>
          <label>业务数传负载 (1–256 字节，仅当模式 1 且来源为 SPP 且就绪时可发)
            <textarea id="btRawPayloadInput" rows="3" placeholder="输入文本或十六进制字节（如 01 02 03 04）"></textarea>
          </label>
          <div class="toolbar" style="margin-top:8px">
            <button id="btRawSendBtn" type="button" class="primary" disabled>发送业务数据</button>
            <button id="btRawClearDownlinkBtn" type="button" class="ghost">清空下行记录</button>
          </div>
          <p id="btRawSendStatus" class="connection-message info" role="status">等待连接并切换至模式 1 蓝牙 SPP 数传。</p>
        </div>
        <div>
          <h3 style="margin:0 0 6px;font-size:14px">NTN 下行数据接收 (CTRL2 0x06 · NTN_DOWNLINK)</h3>
          <pre id="btRawDownlinkBox" class="bt-pre-box" style="margin-top:0;min-height:142px">等待接收 NTN 下行数据…</pre>
        </div>
      </div>
    </section>

    <section id="btMcuOtaPanel" class="panel span-2">
      <div class="panel-title">
        <div><span class="step">B7c</span><h2>MCU 主控固件蓝牙升级 (SPP · CTRL2 0x0B/0x0C)</h2></div>
        <div class="bt-status-strip">
          <span id="btMcuOtaBadge" class="bt-pill">未连接</span>
        </div>
      </div>
      <p id="btMcuOtaNotice" class="connection-message info" role="status">连接业务蓝牙后自动核对 AT+MCUCAP? (bt_mcu_ota)。复用现有签名固件 (.bin / 整机 .hex)、MCUboot ECDSA-P256 验签及冻版 BL2 试启动机制，并完整保留有线 RS232 (19200) 救援通道。</p>
      <div class="toolbar">
        <label style="min-width:260px;flex:1">选择 MCU 签名固件 (.bin 或整机 .hex)
          <input id="btMcuOtaFileInput" type="file" accept=".bin,.hex">
        </label>
        <button id="btMcuOtaRefreshBtn" type="button" disabled>查询升级状态</button>
        <button id="btMcuOtaStartBtn" type="button" class="warn" disabled>开始蓝牙升级 MCU</button>
        <button id="btMcuOtaAbortBtn" type="button" class="ghost" disabled>中止 / 清理会话</button>
        <button id="btMcuOtaVerifyBtn" type="button" class="primary" disabled>重连后核验新版本</button>
      </div>
      <p id="btMcuOtaFileSummary" class="hint">尚未选择 MCU 固件文件（支持 app.signed.bin 或整机 .hex，自动提取并校对 NTHC 描述符与 SHA-256）。</p>
      <div class="toolbar compact" style="align-items:center;gap:12px">
        <progress id="btMcuOtaProgress" max="100" value="0" style="flex:1;height:14px"></progress>
        <span id="btMcuOtaProgressText" class="muted" style="min-width:130px;text-align:right">0% (0 / 0 B)</span>
      </div>
      <p id="btMcuOtaDetailVal" class="hint" style="margin:6px 0 0">设备状态：—</p>
    </section>

    <section id="btNtnOtaPanel" class="panel span-2">
      <div class="panel-title">
        <div><span class="step">B7d</span><h2>NTN 模组固件蓝牙升级 (SPP · CTRL2 0x0D/0x0E · NUPG v1)</h2></div>
        <div class="bt-status-strip">
          <span id="btNtnOtaBadge" class="bt-pill">未连接</span>
        </div>
      </div>
      <p id="btNtnOtaNotice" class="connection-message info" role="status">连接业务蓝牙后自动核对 AT+MCUCAP? (bt_ntn_ota)。复用现有 NOR 缓存、SHA-256 读回校验、BootROM 安装器与 AT+CGMR 判版；支持任意勾选 E31 / DSP / 二级 Boot / NV，并默认开启 deflate 压缩 + 2 帧窗口加速（零额外 MCU RAM/Flash），升级前需处于模式 0（AT 透传模式）。</p>
      <div class="toolbar">
        <label style="min-width:220px;flex:1">E31 主固件 (.bin，可选)
          <input id="btNtnOtaE31Input" type="file" accept=".bin">
        </label>
        <label style="min-width:220px;flex:1">DSP 固件 (.bin，可选)
          <input id="btNtnOtaDspInput" type="file" accept=".bin">
        </label>
        <label style="min-width:220px;flex:1">二级 Boot (.bin，可选)
          <input id="btNtnOtaBootInput" type="file" accept=".bin">
        </label>
        <label style="min-width:220px;flex:1">NV 参数 (.xml / .bin，可选)
          <input id="btNtnOtaNvInput" type="file" accept=".xml,.bin">
        </label>
      </div>
      <div class="toolbar" style="margin-top:6px">
        <button id="btNtnOtaRefreshBtn" type="button" disabled>查询 NTN 升级状态</button>
        <button id="btNtnOtaStageBtn" type="button" class="primary" disabled>1. 上传并校验缓存</button>
        <button id="btNtnOtaInstallBtn" type="button" class="warn" disabled>2. 确认安装到模组</button>
        <button id="btNtnOtaAbortBtn" type="button" class="ghost" disabled>中止上传</button>
        <button id="btNtnOtaVerifyBtn" type="button" disabled>核验模组版本 (AT+CGMR)</button>
      </div>
      <p id="btNtnOtaFileSummary" class="hint">尚未选择 NTN 固件文件（至少选择一项 E31 / DSP / 二级 Boot / NV，总大小不超过 3,129,344 B）。</p>
      <div class="toolbar compact" style="align-items:center;gap:12px">
        <progress id="btNtnOtaProgress" max="100" value="0" style="flex:1;height:14px"></progress>
        <span id="btNtnOtaProgressText" class="muted" style="min-width:150px;text-align:right">0% (0 / 0 B)</span>
      </div>
      <p id="btNtnOtaDetailVal" class="hint" style="margin:6px 0 0">模组缓存与安装状态：—</p>
    </section>

    <div class="terminal-log-grid span-2">
      <section class="panel">
        <div class="panel-title">
          <div><span class="step">B8</span><h2>双目标手工 AT 调试 (CTRL2)</h2></div>
        </div>
        <label>MCU 本地命令 (TYPE=0x01 · 如 AT+MCUCAP? / AT+MCUAPN?)
          <input id="btLocalAtInput" type="text" placeholder="AT+MCUVER?">
        </label>
        <div class="toolbar" style="margin:8px 0 8px">
          <button id="btSendLocalBtn" type="button" class="primary" disabled>发送至 MCU</button>
        </div>
        <pre id="btLocalReplyBox" class="bt-pre-box" style="margin-bottom:14px">等待发送 MCU 本地指令…</pre>

        <label>NTN 模组原始 AT 命令 (TYPE=0x03 · 如 ATI / AT+CGMR / AT+CSQ)
          <input id="btNtnAtInput" type="text" placeholder="ATI">
        </label>
        <div class="toolbar" style="margin-top:8px">
          <button id="btSendNtnBtn" type="button" disabled>发送至 NTN 模组</button>
        </div>
        <pre id="btNtnReplyBox" class="bt-pre-box">等待发送 NTN 模组指令…</pre>
      </section>

      <section class="panel">
        <div class="panel-title">
          <div><span class="step">B9</span><h2>蓝牙协议帧与事件日志</h2></div>
          <div class="toolbar compact">
            <button id="btClearLogBtn" type="button" class="ghost">清空</button>
          </div>
        </div>
        <pre id="btCtrl2Log">等待蓝牙连接…\n</pre>
      </section>
    </div>
  `;
}

export class BluetoothPageController {
  constructor({
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    nav = typeof navigator !== "undefined" ? navigator : null,
    fetchFn = null,
    sppClient,
    bleOta,
    isWiredBusy = () => false,
    wiredBaudCoordinator = null,
    queryWiredBtContext = null,
    onViewSwitch = () => {},
    confirmDialog,
    alertDialog
  } = {}) {
    this.doc = doc;
    this.win = win;
    this.nav = nav;
    this.fetchFn = fetchFn;
    this.hostSppApiState = "unknown";
    this.isWiredBusy = isWiredBusy;
    this.wiredBaudCoordinator = wiredBaudCoordinator;
    this.queryWiredBtContext = queryWiredBtContext;
    this.onViewSwitch = onViewSwitch;
    this.confirmDialog = confirmDialog ?? (msg => (this.win?.confirm ? this.win.confirm(msg) : false));
    this.alertDialog = alertDialog ?? (msg => this.win?.alert?.(msg));

    this.currentSppMac = "";
    this.handoffSppSnapshot = null;
    this.uiFileImportSeq = 0;
    this.wiredSerialContext = {
      connected: false,
      portLabel: "",
      baudRate: 0,
      appliedName: "",
      desiredName: "",
      btState: "",
      mac: "",
      terminalSn: "",
      modemSn: "",
      imei: "",
      updatedAt: ""
    };
    this.bleScanCandidates = [];
    this.bleSelectionEval = null;
    this.selectedCandidateKey = "";
    this.confirmedTargetSelection = null;
    this.scanningBle = false;

    this.spp = sppClient ?? new BtSppClient({
      nav: this.nav,
      win: this.win,
      assertNoExternalConflict: action => this.guardNoWiredConflict(action)
    });
    this.ble = bleOta ?? new BtBleOtaController({
      win: this.win,
      fetchFn: this.fetchFn,
      assertNoExternalConflict: action => this.guardNoWiredConflict(action),
      beforeBleSession: async () => {
        if (this.mcuOtaBusy || this.ntnOtaBusy) {
          throw new Error("MCU/NTN 蓝牙升级正在进行中，禁止启动 BLE 升级");
        }
        if (this.spp.isConnected() || this.spp.handshaking) {
          if (this.spp.isConnected() && this.currentSppMac) {
            this.handoffSppSnapshot = Object.freeze({
              mac: this.currentSppMac,
              fromEpoch: this.spp.epoch,
              capturedAt: new Date().toISOString()
            });
          }
          this.appendBtLog("BLE OTA 启动前自动排空并断开经典蓝牙 SPP 业务连接");
          await this.spp.drainAndDisconnect("ble_ota_preempt");
        }
      }
    });
    if (this.ble && !("autoVerifyConfirmAmbiguousReadback" in this.ble && this.ble.autoVerifyConfirmAmbiguousReadback)) {
      this.ble.autoVerifyConfirmAmbiguousReadback = this.buildPostRebootReadbackConfirmer();
    }

    this.visible = false;
    this.externalExclusive = false;
    this.confirmingAction = false;
    this.settingsBusy = false;
    this.modemBusy = false;
    this.gnssBusy = false;
    this.selfTestBusy = false;
    this.lastGnssRefreshMs = 0;
    this.lastModemQueryMs = 0;
    this.lastNameQueryMs = 0;
    this.namePollActive = false;
    this.gnssReading = null;
    this.timeReading = null;
    this.gnssFailed = false;
    this.timeFailed = false;
    this.gnssUpdatedWallMs = 0;
    this.tickTimer = null;
    this.sppSessionToken = 0;
    this.settingsTxCounter = 0;
    this.settingsBusyOwner = 0;
    this.modemTxCounter = 0;
    this.modemBusyOwner = 0;
    this.gnssTxCounter = 0;
    this.gnssBusyOwner = 0;
    this.lastRuntimeStat = null;
    this.lastSelfTestState = null;
    this.lastBtNameData = null;
    this.lastIdentityData = null;
    this.lastSettingsView = null;
    this.settingsTxState = { kind: "disconnected", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving: false, staleSnapshot: false };
    this.baudNoticeState = null;
    this.b6NetState = { kind: "disconnected" };
    this.b6SimState = { kind: "disconnected" };
    this.b8LocalState = { kind: "idle", raw: "", errorMessage: "" };
    this.b8NtnState = { kind: "idle", raw: "", result: null, errorMessage: "" };
    this.lastNtnReply = null;
    this.mcuCap = null;
    this.dataSrcState = null;
    this.lastKnownDataSrcState = null;
    this.dataSrcUnconfirmed = false;
    this.dataSrcBusy = false;
    this.rawSendBusy = false;
    this.rawSendStatus = { kind: "idle", text: "" };
    this.rawDownlinkLines = [];
    this.mcuOtaPkg = null;
    this.mcuOtaDeviceStatus = null;
    this.mcuOtaBusy = false;
    this.mcuOtaAbortRequested = false;
    this.mcuOtaStatusBanner = { kind: "info", text: "" };
    this.mcuOtaProgress = { sent: 0, total: 0 };
    this.pendingMcuOtaVerify = null;
    this.ntnOtaFiles = { E31: null, DSP: null, BOOT: null, NV: null };
    this.ntnOtaPkg = null;
    this.ntnOtaSession = null;
    this.ntnOtaStatus = null;
    this.ntnOtaReadyForInstall = false;
    this.ntnOtaReadyAt = 0;
    this.ntnOtaBusy = false;
    this.ntnOtaInstalling = false;
    this.ntnOtaAbortRequested = false;
    this.pendingNtnOtaVerify = null;
    this.ntnOtaBanner = { kind: "info", text: "" };
    this.ntnOtaProgress = { done: 0, total: 0 };
    this.lastBleStateEvent = null;
  }

  getRuntimeEnv() {
    return detectRuntimeCapabilities({ win: this.win, nav: this.nav });
  }

  shouldQueryHostHelperApi() {
    const loc = this.win?.location ?? (typeof location !== "undefined" ? location : null);
    const protocol = String(loc?.protocol ?? "");
    if (!/^https?:$/.test(protocol)) return false;
    const env = detectRuntimeCapabilities({ win: this.win ?? (loc ? { location: loc } : null), nav: this.nav });
    if (env.isStaticRemoteHttps) return false;
    if (this.hostSppApiState === "unavailable") return false;
    return true;
  }

  updatePlatformSpecificSppUi() {
    const env = this.getRuntimeEnv();
    const compatBtn = this.byId("btSppCompatBtn");
    if (compatBtn) {
      compatBtn.hidden = !env.showWindowsCompatCom;
    }
    const hintEl = this.byId("btSppGuideHint");
    if (hintEl) {
      if (env.platform === "android") {
        hintEl.textContent = t("重要：Android 请使用稳定版 Chrome (138+) 通过 HTTPS 访问。先在 Android「系统设置 → 蓝牙」配对目标终端并授予 Chrome「附近的设备」权限，再点击「连接已配对蓝牙终端 (标准 SPP)」。若系统不支持或连接受阻，请转用 Android 原生 App。");
      } else if (env.platform === "macos") {
        hintEl.textContent = t("重要：请先在 macOS「系统设置 → 蓝牙」配对目标终端，并在「隐私与安全性 → 蓝牙」允许 Google Chrome 访问蓝牙，再点击「连接已配对蓝牙终端 (标准 SPP)」。");
      } else if (env.platform === "linux") {
        hintEl.textContent = t("重要：请先在 Ubuntu/Linux 系统蓝牙 (BlueZ) 配对并信任目标终端，并使用官方原生版 Chrome（非受限 Snap 沙箱），再点击「连接已配对蓝牙终端 (标准 SPP)」。");
      } else {
        hintEl.textContent = t("重要：浏览器无法直接搜索未配对的经典蓝牙。请先在系统蓝牙设置中完成目标终端的配对，再点击下方按钮连接。Windows 若已绑定虚拟串口且标准 SPP 无法打开，可改用【兼容模式：系统蓝牙传出 COM 口】。");
      }
    }
    if (!env.showWindowsCompatCom) {
      const portHint = this.byId("btSppPortHint");
      if (portHint) portHint.hidden = true;
    }
  }

  isSppSessionValid(sessionToken, sessionEpoch) {
    return Boolean(
      this.spp.isConnected() &&
      this.sppSessionToken === sessionToken &&
      this.spp.epoch === sessionEpoch
    );
  }

  byId(id) {
    return this.doc?.getElementById(id) ?? null;
  }

  isBleSessionBusy() {
    if (typeof this.ble?.isSessionActive === "function") {
      return Boolean(this.ble.isSessionActive());
    }
    return Boolean(
      this.ble?.updating ||
      this.ble?.phase === "connecting" ||
      this.ble?.phase === "authenticating" ||
      this.ble?.phase === "awaiting_loader_gesture" ||
      this.ble?.phase === "awaiting_post_reboot_verify"
    );
  }

  isBusy() {
    return Boolean(
      this.isBleSessionBusy() ||
      this.spp.isBusy() ||
      this.confirmingAction ||
      this.settingsBusy ||
      this.modemBusy ||
      this.gnssBusy ||
      this.selfTestBusy ||
      this.dataSrcBusy ||
      this.rawSendBusy ||
      this.mcuOtaBusy ||
      this.ntnOtaBusy
    );
  }

  getExpectedBleTargetMac() {
    const selection = this.confirmedTargetSelection;
    if (selection?.deviceId && selection.deviceId === this.ble.deviceInfo?.deviceId) {
      return "";
    }
    return this.currentSppMac || this.handoffSppSnapshot?.mac || "";
  }

  mount() {
    if (!this.doc) return this;
    const container = this.byId("bluetoothConsoleView");
    if (!container) return this;

    if (!this.doc.getElementById("btPageStylesheet")) {
      const link = this.doc.createElement?.("link");
      if (link && this.doc.head?.appendChild) {
        link.id = "btPageStylesheet";
        link.rel = "stylesheet";
        link.href = "./src/bt-page.css";
        this.doc.head.appendChild(link);
      }
    }

    container.innerHTML = buildBluetoothConsoleMarkup();
    const originEl = this.byId("viewOriginHint");
    if (originEl && this.win?.location?.origin) {
      originEl.textContent = `当前安全源: ${this.win.location.origin}（端口变更后需重新授权浏览器设备）`;
    }

    this.bindViewTabs();
    this.bindBleEvents();
    this.bindSppEvents();
    this.updatePlatformSpecificSppUi();
    this.renderBleDiscoveryPanel();
    this.syncControls();
    if (typeof this.ble?.probeHostBleBridge === "function") {
      void this.ble.probeHostBleBridge().then(() => {
        this.renderBleDiscoveryPanel();
        this.syncControls();
      });
    }
    if (!this.visibilityBound && typeof this.doc.addEventListener === "function") {
      this.visibilityBound = true;
      this.doc.addEventListener("visibilitychange", () => {
        if (this.doc?.hidden || !this.spp.isConnected?.() || this.isBleSessionBusy()) return;
        const port = this.spp.port;
        if (port && (!port.readable || !port.writable) && !this.spp.handshaking) {
          this.appendBtLog("页面从后台恢复，检测到经典蓝牙 SPP 端口流已关闭，正在重置会话并清除在途写入状态");
          void this.spp.drainAndDisconnect("visibility_lost");
          return;
        }
        // Streams still exist, but mobile suspend/resume may have swapped or stalled the peer:
        // bump session token, pause auto-polling, and require fresh readback before trusting cached identity.
        this.sppSessionToken += 1;
        this.sppReconfirmRequired = true;
        this.namePollActive = false;
        this.settingsBusy = false;
        this.settingsBusyOwner = 0;
        this.modemBusy = false;
        this.modemBusyOwner = 0;
        this.gnssBusy = false;
        this.gnssBusyOwner = 0;
        this.selfTestBusy = false;
        this.dataSrcBusy = false;
        this.rawSendBusy = false;
        this.lastKnownDataSrcState = this.dataSrcState ?? this.lastKnownDataSrcState;
        this.dataSrcState = null;
        this.dataSrcUnconfirmed = true;
        this.mcuOtaDeviceStatus = null;
        this.ntnOtaStatus = null;
        this.ntnOtaSession = null;
        this.ntnOtaReadyForInstall = false;
        this.ntnOtaReadyAt = 0;
        this.renderRawDataPanel();
        this.renderMcuOtaPanel();
        this.renderNtnOtaPanel();
        const netAuto = this.byId("btNetAutoCheck");
        if (netAuto) netAuto.checked = false;
        const gnssAuto = this.byId("btGnssAutoCheck");
        if (gnssAuto) gnssAuto.checked = false;
        const msg = this.byId("btSppMessage");
        if (msg) {
          msg.textContent = t("页面从后台恢复，已暂停自动轮询与旧会话回写；请重新查询版本与状态确认当前设备。");
          msg.className = "connection-message warn";
        }
        this.appendBtLog("页面从后台恢复，已递增 SPP 会话令牌并暂停自动轮询，等待重新查询确认当前设备");
        this.syncControls();
      });
    }
    if (!this.unsubLanguageChange) {
      this.unsubLanguageChange = onUiLanguageChange(() => this.reRenderLocalizedState());
    }
    return this;
  }

  reRenderLocalizedState() {
    const originEl = this.byId("viewOriginHint");
    if (originEl && this.win?.location?.origin) {
      originEl.textContent = t(`当前安全源: ${this.win.location.origin}（端口变更后需重新授权浏览器设备）`);
    }
    this.updatePlatformSpecificSppUi();
    this.renderBleDiscoveryPanel();
    if (this.lastBleStateEvent) {
      this.renderBleStateEvent(this.lastBleStateEvent);
    } else {
      const bleBadge = this.byId("btBleBadge");
      if (bleBadge && bleBadge.textContent?.trim()) bleBadge.textContent = t(bleBadge.textContent.trim());
      const authVal = this.byId("btMileAuthVal");
      if (authVal && authVal.textContent?.trim()) authVal.textContent = t(authVal.textContent.trim());
      const verVal = this.byId("btMileVerifyVal");
      if (verVal && verVal.textContent?.trim()) verVal.textContent = t(verVal.textContent.trim());
      const bleStatus = this.byId("btBleStatus");
      if (bleStatus && bleStatus.textContent?.trim()) bleStatus.textContent = t(bleStatus.textContent.trim());
    }
    const connected = this.spp.isConnected();
    if (connected && this.lastRuntimeStat) {
      this.renderRuntimeStatDisplay(this.lastRuntimeStat);
    }
    if (connected && this.lastSelfTestState) {
      this.renderSelfTestDisplay();
    } else if (!connected) {
      const selfEl = this.byId("btSelfTestResult");
      if (selfEl) selfEl.textContent = t("尚未执行终端自检");
    }
    if (connected && (this.lastBtNameData || this.lastIdentityData)) {
      if (this.lastBtNameData) {
        this.renderBtNameDisplay(this.lastBtNameData);
      }
      if (this.lastIdentityData) {
        this.renderIdentityDisplay(this.lastIdentityData);
      }
    } else if (!connected) {
      const nameStateEl = this.byId("btNameStateVal");
      if (nameStateEl) nameStateEl.textContent = t("蓝牙已断开");
    }
    this.renderModemStatus();
    if (typeof this.renderGnss === "function") {
      this.renderGnss();
    }
    this.renderSettingsState();
    this.renderRawDataPanel();
    this.renderMcuOtaPanel();
    this.renderNtnOtaPanel();
    this.renderLocalManualReply();
    this.renderNtnManualState();
  }

  async refreshHostSppPorts({ returnSummary = false } = {}) {
    const hintEl = this.byId("btSppPortHint");
    const env = this.getRuntimeEnv();
    const doFetch = this.fetchFn ?? (typeof fetch === "function" ? fetch : null);
    if (!env.showWindowsCompatCom || !doFetch || !this.shouldQueryHostHelperApi()) {
      if (hintEl) hintEl.hidden = true;
      return "";
    }
    try {
      const resp = await doFetch("/api/bt/spp-ports", { cache: "no-store" });
      if (!resp?.ok) {
        if (resp?.status === 404 || resp?.status === 405 || resp?.status === 501) {
          this.hostSppApiState = "unavailable";
        }
        if (hintEl) hintEl.hidden = true;
        return "";
      }
      const data = await resp.json();
      if (data?.supported === false) {
        this.hostSppApiState = "unavailable";
        if (hintEl) hintEl.hidden = true;
        return "";
      }
      this.hostSppApiState = "available";
      const ports = Array.isArray(data?.ports) ? data.ports : [];
      const outgoing = ports.filter(p => p?.direction === "outgoing" && p?.com);
      const incoming = ports.filter(p => p?.direction === "incoming" && p?.com);
      if (outgoing.length === 0) {
        if (hintEl) hintEl.hidden = true;
        return "";
      }
      const outDesc = outgoing
        .map(p => `${p.name || "已配对蓝牙"} → ${p.com}${p.mac ? `（MAC ${p.mac}）` : ""}`)
        .join("；");
      const inDesc = incoming.length ? `；请勿选择传入端口 ${incoming.map(p => p.com).join("/")}` : "";
      const summary = `${outDesc}${inDesc}`;
      if (hintEl) {
        hintEl.textContent = `本机检测到的蓝牙传出端口：${summary}`;
        hintEl.hidden = false;
      }
      return returnSummary ? summary : "";
    } catch {
      if (hintEl) hintEl.hidden = true;
      return "";
    }
  }

  bindViewTabs() {
    const wiredTab = this.byId("tabWiredConsoleBtn");
    const btTab = this.byId("tabBluetoothConsoleBtn");
    wiredTab?.addEventListener("click", () => this.switchView(false));
    btTab?.addEventListener("click", () => this.switchView(true));
  }

  switchView(showBluetooth) {
    if (this.externalExclusive) return;
    this.visible = Boolean(showBluetooth);
    const mainView = this.byId("mainConsoleView");
    const btView = this.byId("bluetoothConsoleView");
    const wiredTab = this.byId("tabWiredConsoleBtn");
    const btTab = this.byId("tabBluetoothConsoleBtn");

    if (mainView) mainView.hidden = this.visible;
    if (btView) btView.hidden = !this.visible;
    if (wiredTab) {
      wiredTab.classList.toggle("active", !this.visible);
      wiredTab.setAttribute?.("aria-selected", String(!this.visible));
    }
    if (btTab) {
      btTab.classList.toggle("active", this.visible);
      btTab.setAttribute?.("aria-selected", String(this.visible));
    }

    if (this.visible) {
      this.startBackgroundTick();
      void this.refreshHostSppPorts();
    } else {
      this.stopBackgroundTick();
    }
    this.onViewSwitch(!this.visible);
    this.renderGnss();
  }

  setExternalExclusive(exclusive) {
    this.externalExclusive = Boolean(exclusive);
    const nav = this.byId("consoleViewNav");
    const btView = this.byId("bluetoothConsoleView");
    if (this.externalExclusive) {
      this.visible = false;
      this.stopBackgroundTick();
      if (nav) nav.hidden = true;
      if (btView) btView.hidden = true;
    } else if (nav) {
      nav.hidden = false;
      this.switchView(false);
    }
  }

  startBackgroundTick() {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => this.onTick(), 1000);
  }

  stopBackgroundTick() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  onTick() {
    if (!this.visible || this.externalExclusive || this.doc?.hidden) return;
    const now = Date.now();

    if (this.spp.isConnected() && !this.isBleSessionBusy() && !this.isWiredBusy() && !this.mcuOtaBusy && !this.ntnOtaBusy) {
      if (
        this.byId("btGnssAutoCheck")?.checked &&
        !this.gnssBusy &&
        !this.spp.pendingLocal &&
        !this.settingsBusy &&
        !this.selfTestBusy &&
        now - this.lastGnssRefreshMs >= 5000
      ) {
        void this.refreshGnssAndTime();
      }

      if (
        this.namePollActive &&
        !this.spp.pendingLocal &&
        !this.settingsBusy &&
        !this.selfTestBusy &&
        now - this.lastNameQueryMs >= 2000
      ) {
        void this.queryBtNameOnly();
      }

      const idleForModem = !this.modemBusy && !this.spp.pendingNtn && !this.settingsBusy && !this.isBleSessionBusy();
      if (
        shouldRefreshModem({
          enabled: Boolean(this.byId("btNetAutoCheck")?.checked),
          connected: this.spp.isConnected(),
          foreground: !this.doc?.hidden,
          pageVisible: this.visible,
          idle: idleForModem,
          nowMs: now,
          lastQueryMs: this.lastModemQueryMs
        })
      ) {
        void this.queryModemStatus(false);
      }
    }

    this.renderGnss(now);
  }

  appendBtLog(text) {
    const logEl = this.byId("btCtrl2Log");
    if (!logEl) return;
    logEl.textContent += `[${formatClock()}]  ${text}\n`;
    if (logEl.textContent.length > 100000) {
      logEl.textContent = logEl.textContent.slice(-80000);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  setWiredSerialContext(ctx = null) {
    const previous = this.wiredSerialContext;
    const connected = Boolean(ctx?.connected);
    this.wiredSerialContext = {
      connected,
      portLabel: connected ? String(ctx?.portLabel ?? "").trim() : "",
      baudRate: connected ? Number(ctx?.baudRate) || 0 : 0,
      appliedName: connected ? String(ctx?.appliedName ?? "").trim() : "",
      desiredName: connected ? String(ctx?.desiredName ?? "").trim() : "",
      btState: connected ? String(ctx?.btState ?? "").trim() : "",
      mac: connected ? normalizeMac(ctx?.mac) : "",
      terminalSn: connected ? String(ctx?.terminalSn ?? "").trim() : "",
      modemSn: connected ? String(ctx?.modemSn ?? "").trim() : "",
      imei: connected ? String(ctx?.imei ?? "").trim() : "",
      updatedAt: connected ? String(ctx?.updatedAt ?? "").trim() : ""
    };

    if (this.bleScanCandidates.length > 0) {
      const evalRes = evaluateBleCandidateSelection({
        wiredSerial: this.wiredSerialContext,
        candidates: this.bleScanCandidates
      });
      this.bleSelectionEval = evalRes;
      this.bleScanCandidates = evalRes.annotatedCandidates;
      const wiredChanged = previous.connected !== connected ||
        previous.mac !== this.wiredSerialContext.mac ||
        previous.appliedName !== this.wiredSerialContext.appliedName;
      if (wiredChanged || !this.bleScanCandidates.some(c => c.candidateKey === this.selectedCandidateKey)) {
        this.selectedCandidateKey = "";
      }
    } else if (!connected && this.bleSelectionEval?.reason === "single_wired_match") {
      this.bleSelectionEval = null;
    }

    this.renderBleDiscoveryPanel();
    this.syncControls();
  }

  getWiredBluetoothDisplayName() {
    if (!this.wiredSerialContext?.connected) return "";
    return this.wiredSerialContext.appliedName;
  }

  renderBleDiscoveryPanel() {
    const banner = this.byId("btBleWiredBanner");
    const summaryEl = this.byId("btBleScanSummary");
    const wrap = this.byId("btBleCandidateListWrap");
    const listEl = this.byId("btBleCandidateList");
    const w = this.wiredSerialContext;
    const wiredName = this.getWiredBluetoothDisplayName();

    if (banner) {
      if (!w.connected) {
        banner.textContent = t("电脑连接设备的蓝牙：未连接有线串口（无法自动识别当前串口设备，请人工确认要连接的蓝牙）");
        banner.className = "bt-wired-banner disconnected";
      } else if (wiredName || w.mac) {
        const parts = [];
        if (wiredName) parts.push(`${wiredName}`);
        if (w.desiredName && w.desiredName !== wiredName) parts.push(`${t("配置名")}：${w.desiredName}`);
        if (w.mac) parts.push(`MAC：${w.mac}`);
        if (w.terminalSn) parts.push(`SN：${w.terminalSn}`);
        banner.textContent = t(`★ 电脑连接设备的蓝牙：${parts.join(" · ")}`);
        banner.className = "bt-wired-banner connected";
      } else {
        banner.textContent = t(`已连接有线串口（${w.portLabel || "COM口"}），尚未读到该设备的蓝牙名 — 请点击【识别当前串口设备蓝牙名】或扫描。`);
        banner.className = "bt-wired-banner";
      }
    }

    if (summaryEl) {
      if (this.bleSelectionEval?.message) {
        summaryEl.textContent = t(this.bleSelectionEval.message);
      } else if (!w.connected) {
        summaryEl.textContent = t("未连接有线串口。请扫描附近 NTN 蓝牙，或使用浏览器选择器人工选板。");
      } else {
        summaryEl.textContent = wiredName
          ? t(`当前串口设备蓝牙为【${wiredName}】。扫描后可确认该设备，也可另选其他 NTN。`)
          : t("已连接有线串口，点击【读取当前串口设备蓝牙名】或直接扫描附近 NTN 蓝牙。");
      }
    }

    if (wrap) {
      wrap.hidden = this.bleScanCandidates.length === 0;
    }

    if (listEl) {
      if (this.bleScanCandidates.length === 0) {
        listEl.innerHTML = "";
      } else {
        listEl.innerHTML = this.bleScanCandidates.map(cand => {
          const checked = cand.candidateKey === this.selectedCandidateKey;
          const tagClass = cand.isWiredMatch
            ? "bt-candidate-tag wired"
            : (w.connected ? "bt-candidate-tag other" : "bt-candidate-tag");
          const authenticated = this.ble.getAuthenticatedCandidate?.(cand.mac);
          const verifiedName = authenticated?.deviceName || cand.authenticatedName || "";
          const fullTitle = (cand.isWiredMatch && wiredName) || cand.classicName ||
            cand.advertisedName || verifiedName || cand.name;
          const nameSource = cand.isWiredMatch && wiredName ? t("名称来自串口回读")
            : cand.classicName ? t("名称来自 Windows 蓝牙")
            : cand.advertisedName ? t("名称来自 BLE 广播")
            : verifiedName ? t("名称来自已认证的浏览器设备") : "";
          const canHostDirect = Boolean(this.ble?.hostBleSupported && cand.mac);
          const details = [
            cand.mac ? `MAC: ${cand.mac}` : t("MAC: 浏览器未暴露"),
            cand.rssi !== null && cand.rssi !== undefined && cand.rssi > -127 ? t(`信号: ${cand.rssi} dBm`) : "",
            cand.hasBleAdv ? t("本次收到 BLE 广播") : t("本次未收到 BLE 广播"),
            nameSource,
            authenticated ? t("当前已认证连接") : (canHostDirect ? t("本机 BLE 自动直连（免弹窗）") : (cand.browserAuthorized ? t("浏览器已有授权") : t("需要浏览器确认")))
          ].filter(Boolean).join(" · ");
          const roleText = cand.isWiredMatch
            ? t(`★ 电脑连接设备的蓝牙（${wiredName || cand.mac}）`)
            : (w.connected ? t("其他Ntn蓝牙") : t(cand.roleLabel));
          return `
            <label class="bt-candidate-item ${cand.isWiredMatch ? "wired-match" : ""} ${checked ? "selected" : ""}" data-key="${escapeHtml(cand.candidateKey)}">
              <span class="bt-candidate-main">
                <input type="radio" name="btBleCandidate" value="${escapeHtml(cand.candidateKey)}" ${checked ? "checked" : ""}>
                <span class="bt-candidate-meta">
                  <strong>${escapeHtml(fullTitle)}</strong>
                  <span>${escapeHtml(details)}</span>
                </span>
              </span>
              <span class="${tagClass}">${escapeHtml(roleText)}</span>
            </label>
          `;
        }).join("");
      }
    }
  }

  selectCandidateKey(candidateKey) {
    this.selectedCandidateKey = String(candidateKey ?? "");
    this.renderBleDiscoveryPanel();
    this.syncControls();
  }

  async scanAndMatchNearbyBle() {
    this.guardNoWiredConflict("扫描附近 NTN 蓝牙");
    if (this.isBleSessionBusy()) {
      throw new Error("蓝牙 BLE 升级会话进行中，暂不可重新扫描");
    }
    if (this.scanningBle) {
      throw new Error("正在扫描附近 NTN 蓝牙，请稍候");
    }
    this.scanningBle = true;
    const summaryEl = this.byId("btBleScanSummary");
    if (summaryEl) summaryEl.textContent = t("正在扫描附近 NTN 蓝牙设备并与当前串口核对…");
    this.syncControls();

    try {
      if (
        this.wiredSerialContext.connected &&
        typeof this.queryWiredBtContext === "function"
      ) {
        try {
          await this.queryWiredBtContext();
        } catch (error) {
          this.appendBtLog(`本轮串口蓝牙身份读取失败：${error.message}`);
        }
      }

      const scanRes = await this.ble.scanNearbyBleDevices({
        fetchFn: this.fetchFn ?? (typeof fetch === "function" ? fetch : null),
        win: this.win,
        nav: this.nav
      });
      const evalRes = evaluateBleCandidateSelection({
        wiredSerial: this.wiredSerialContext,
        candidates: scanRes.devices
      });
      this.bleSelectionEval = evalRes;
      this.bleScanCandidates = evalRes.annotatedCandidates;

      this.selectedCandidateKey = evalRes.canAutoSelect
        ? evalRes.matchedCandidate.candidateKey
        : (this.ble?.hostBleSupported &&
           evalRes.matchedCandidates?.length === 1 &&
           evalRes.otherCandidates?.length === 0 &&
           evalRes.matchedCandidates[0]?.mac
          ? evalRes.matchedCandidates[0].candidateKey
          : "");

      this.appendBtLog(
        `[BLE-SCAN] count=${evalRes.annotatedCandidates.length} hostSupported=${scanRes.hostSupported} reason=${evalRes.reason} wired=${this.getWiredBluetoothDisplayName() || "无"}`
      );
      this.renderBleDiscoveryPanel();
      this.syncControls();

      if (!scanRes.hostSupported && summaryEl) {
        summaryEl.textContent = t(
          evalRes.annotatedCandidates.length > 0
            ? "当前环境未启用本机辅助扫描服务，以下仅列出浏览器已授权设备；如需选择其他设备，请点击上方【直接连接蓝牙设备】。"
            : "当前环境未启用本机辅助扫描服务（这不代表终端离线）。请直接点击上方【直接连接蓝牙设备】，通过浏览器选择器选取设备。"
        );
      }
      return evalRes;
    } finally {
      this.scanningBle = false;
      this.syncControls();
    }
  }

  buildPostRebootReadbackConfirmer() {
    return async ({ deviceName, versionDisplay, readbackEdr, readbackBle, firmwareName }) => this.confirmDialog(
      `【无基准地址恢复后回读隔离核对】\n\n` +
      `本轮起始于无有效蓝牙地址的引导器，当前回读设备：\n` +
      `• 设备名称：${deviceName}\n` +
      `• 回读版本：v${versionDisplay}\n` +
      `• 回读地址：EDR=${readbackEdr || "空"} / BLE=${readbackBle || "空"}\n` +
      `• 本轮文件：${firmwareName}\n\n` +
      `请确认从写入开始直至本次回读选择器全程仅此唯一样机供电且无其他邻板误选（注意：因无同板机器地址证明，此结果仍将保留为“待人工核验”，不会自动标为通过）。`
    );
  }

  async connectSelectedCandidate(candidateKey = this.selectedCandidateKey) {
    this.guardNoWiredConflict("连接选定 NTN 蓝牙");
    const targetKey = String(candidateKey ?? "").trim();
    const cand = this.bleScanCandidates.find(c => c.candidateKey === targetKey);
    if (!cand) {
      throw new Error("请先在扫描列表中选中一台要连接的 NTN 蓝牙设备");
    }
    const wiredName = this.getWiredBluetoothDisplayName();
    const isOther = cand.roleTag === "other_ntn";
    const isPostVerify = this.ble.phase === "awaiting_post_reboot_verify" && Boolean(this.ble.activeRound?.sdkCompleted);
    this.confirmedTargetSelection = null;
    const info = await this.ble.selectAndConnect({
      candidate: cand,
      forPostRebootVerify: isPostVerify,
      confirmAmbiguousReadback: isPostVerify ? this.buildPostRebootReadbackConfirmer() : undefined
    });
    if (!info) return info;
    this.confirmedTargetSelection = Object.freeze({
      mode: isOther ? "operator_selected_other_ntn" : (cand.isWiredMatch ? "operator_confirmed_wired_match" : "operator_manual"),
      deviceId: info.deviceId,
      name: cand.name,
      classicName: cand.classicName || "",
      mac: cand.mac || "",
      isWiredMatch: Boolean(cand.isWiredMatch),
      isOtherNtnDevice: isOther,
      wiredDisplayName: wiredName,
      confirmedAt: new Date().toISOString()
    });
    if (isOther) {
      this.appendBtLog(
        `操作员选择连接其他 NTN 蓝牙：${cand.name} (${cand.mac || "无MAC"})；串口设备蓝牙【${wiredName || this.wiredSerialContext.mac}】`
      );
    } else if (cand.isWiredMatch) {
      this.appendBtLog(`操作员确认连接当前串口设备的蓝牙：${cand.name} (${cand.mac || "无MAC"})`);
    }
    return info;
  }

  guardNoWiredConflict(actionName) {
    if (this.isWiredBusy()) {
      throw new Error(`有线串口配置台当前正在执行升级、查询或维护事务，为避免同终端冲突，请等待其完成后再执行${actionName}`);
    }
  }

  renderBleFileSummary(info) {
    const summaryEl = this.byId("btBleFileSummary");
    if (!summaryEl) return;
    if (!info) {
      summaryEl.textContent = t("尚未选择 .ufw 蓝牙固件文件。");
      return;
    }
    if (info.metadataBound && info.approved) {
      summaryEl.textContent = t(
        `已载入批准固件：${info.name} · 大小：${info.size} B · 目标版本：v${info.expectedVersion || "清单绑定"} ` +
        `· 产品：${info.product} · 来源：${info.metadataSource} · SHA-256：${info.sha256}`
      );
    } else if (info.metadataBound) {
      summaryEl.textContent = t(
        `文件已载入（本地清单声明）：${info.name} · 大小：${info.size} B · 声明目标版本：v${info.expectedVersion || "未知"} ` +
        `· SHA-256：${info.sha256}（仅用于核对版本声明，非受控批准渠道）`
      );
    } else {
      summaryEl.textContent = t(
        `文件已载入：${info.name} · 大小：${info.size} B · SHA-256：${info.sha256}（未绑定发布清单目标版本，升级后无法仅凭本地文件名自动判定版本通过）`
      );
    }
  }

  promptLoaderIsolationConfirmation({
    entryMode,
    loaderName,
    expectedMac,
    candidateEdr,
    candidateBle,
    missingFields = [],
    firmwareName = "",
    firmwareSha256 = ""
  }) {
    const modeNote = entryMode === "direct_loader_recovery"
      ? "直接连接单备份恢复引导器启动恢复"
      : "单备份阶段 2 连接恢复引导器接力";
    return this.confirmDialog(
      `【防串板物理隔离确认 · ${modeNote}】\n\n` +
      `恢复引导器 "${loaderName}" 当前无法通过同类或实测映射地址唯一关联到原目标：\n` +
      `• 期望目标标识：${expectedMac || "无升级前基准 (刷新后直连恢复)"}\n` +
      `• 引导器上报标识：EDR=${candidateEdr || "空"} / BLE=${candidateBle || "空"}\n` +
      `• 缺失标识项：${missingFields.join(", ") || "无同类地址"}\n` +
      `• 待写入固件包：${firmwareName || "—"} (${firmwareSha256 ? `${firmwareSha256.slice(0, 16)}…` : "—"})\n\n` +
      `请确认：① 现场周围所有其他同型号终端均已断电隔离，仅保留此唯一待恢复样机供电；② 所选 .ufw 固件包与该样机硬件型号完全配套。\n是否确认继续写入固件？`
    );
  }

  renderBleStateEvent(st) {
    if (!st) return;
    const statusEl = this.byId("btBleStatus");
    if (statusEl && st.message) statusEl.textContent = t(st.message);
    const progEl = this.byId("btBleProgress");
    if (progEl && typeof st.progress === "number") progEl.value = st.progress;

    const isVerifyFail = typeof st.phase === "string" && st.phase.startsWith("verify_");

    const badge = this.byId("btBleBadge");
    if (badge) {
      if (st.phase === "verified_complete") {
        badge.textContent = t(`BLE 升级已验证 (v${st.verification?.newDisplayVersion ?? st.verification?.newVersion ?? ""})`);
        badge.className = "bt-pill ok";
      } else if (st.phase === "verified_unapproved_source") {
        badge.textContent = t(`版本吻合·发布来源待确认 (v${st.verification?.newDisplayVersion ?? st.verification?.newVersion ?? ""})`);
        badge.className = "bt-pill warn";
      } else if (st.phase === "verified_same_version_reflash") {
        badge.textContent = t(`同版本重刷已回读 (v${st.verification?.newDisplayVersion ?? st.verification?.newVersion ?? ""})`);
        badge.className = "bt-pill warn";
      } else if (st.phase === "pending_manual_target_verification") {
        badge.textContent = t("待人工核验目标身份");
        badge.className = "bt-pill warn";
      } else if (isVerifyFail) {
        badge.textContent = t("升级后回读核验未通过");
        badge.className = "bt-pill error";
      } else if (st.updating || st.phase === "awaiting_loader_gesture") {
        badge.textContent = t(st.phase === "awaiting_loader_gesture" ? "等待连接 Loader (阶段2)" : "BLE 固件升级中");
        badge.className = "bt-pill warn";
      } else if (st.phase === "awaiting_post_reboot_verify") {
        badge.textContent = t("待重连核验新版本");
        badge.className = "bt-pill warn";
      } else if (st.ready) {
        badge.textContent = st.isMandatoryLoader
          ? t("恢复引导器 (Loader) 已就绪")
          : t(`BLE 已认证 (${st.deviceInfo?.displayVersion ?? st.deviceInfo?.versionName ?? "未知"})`);
        badge.className = st.isMandatoryLoader ? "bt-pill warn" : "bt-pill ok";
      } else if (st.phase === "error" || st.phase === "interrupted_recovery") {
        badge.textContent = t("BLE 升级异常/待恢复");
        badge.className = "bt-pill error";
      } else {
        badge.textContent = t("BLE 未连接");
        badge.className = "bt-pill";
      }
    }

    const authCard = this.byId("btMileAuthCard");
    const authVal = this.byId("btMileAuthVal");
    if (authVal) {
      if (
        st.authVerified ||
        st.phase === "verified_complete" ||
        st.phase === "verified_unapproved_source" ||
        st.phase === "verified_same_version_reflash" ||
        st.phase === "pending_manual_target_verification"
      ) {
        authCard?.classList.add("done");
        authVal.textContent = t("✓ RCSP 设备双向认证通过");
      } else if (st.phase === "idle" || (st.phase === "error" && !st.authVerified && !st.deviceInfo)) {
        authCard?.classList.remove("done");
        authVal.textContent = t("待连接验证");
      }
    }

    const modeCard = this.byId("btMileModeCard");
    const modeVal = this.byId("btMileModeVal");
    if (modeVal) {
      if (st.deviceInfo) {
        modeCard?.classList.add("done");
        const macNote = st.deviceInfo.edrAddr
          ? ` · EDR ${st.deviceInfo.edrAddr}`
          : (st.deviceInfo.bleAddr ? ` · BLE ${st.deviceInfo.bleAddr}` : "");
        modeVal.textContent = st.deviceInfo.isMandatoryUpgrade
          ? t(`单备份恢复引导器 (Mandatory Loader)${macNote}`)
          : t(`正常应用态 ${st.deviceInfo.versionKnown ? `v${st.deviceInfo.displayVersion}` : "未知版本"}${macNote}`);
      } else if (st.phase === "idle" || st.phase === "error") {
        modeCard?.classList.remove("done");
        modeVal.textContent = "—";
      }
    }

    const verCard = this.byId("btMileVerifyCard");
    const verVal = this.byId("btMileVerifyVal");
    if (verVal) {
      if (st.phase === "verified_complete" && st.verification) {
        verCard?.classList.add("done");
        const macLabel = st.verification.edrAddr || st.verification.bleAddr || "N/A";
        verVal.textContent = t(`✓ 已回读新版本 v${st.verification.newDisplayVersion || st.verification.newVersion} (${macLabel})`);
      } else if (st.phase === "verified_unapproved_source" && st.verification) {
        verCard?.classList.remove("done");
        const macLabel = st.verification.edrAddr || st.verification.bleAddr || "N/A";
        verVal.textContent = t(`⚠ 身份与声明版本 v${st.verification.newDisplayVersion || st.verification.newVersion} 已核验 (${macLabel})，发布来源待确认（实验记录）`);
      } else if (st.phase === "verified_same_version_reflash" && st.verification) {
        verCard?.classList.remove("done");
        const macLabel = st.verification.edrAddr || st.verification.bleAddr || "N/A";
        verVal.textContent = t(`⚠ 同版本重刷 v${st.verification.newDisplayVersion || st.verification.newVersion} (${macLabel})`);
      } else if (st.phase === "pending_manual_target_verification" && st.verification) {
        verCard?.classList.remove("done");
        const macLabel = st.verification.edrAddr || st.verification.bleAddr || "N/A";
        verVal.textContent = t(`⚠ 版本 v${st.verification.newDisplayVersion || st.verification.newVersion} 符合预期 (${macLabel})，无同板地址证明，待人工核验`);
      } else if (isVerifyFail) {
        verCard?.classList.remove("done");
        verVal.textContent = `✕ ${t(st.message || "回读核验未通过")}`;
      } else if (st.phase === "awaiting_post_reboot_verify") {
        verCard?.classList.remove("done");
        verVal.textContent = t("等待点击【升级后重连核验新版本】");
      } else if (st.phase === "file_loaded" || st.phase === "ready" || st.phase === "loader_ready" || st.phase === "idle") {
        verCard?.classList.remove("done");
        verVal.textContent = t("待升级后核验");
      }
    }

    const relayBox = this.byId("btBleRelayBox");
    const relayDesc = this.byId("btBleRelayDesc");
    const loaderBtn = this.byId("btBleLoaderContinueBtn");
    const postBtn = this.byId("btBlePostVerifyBtn");
    const showLoader = st.phase === "awaiting_loader_gesture";
    const showPost = st.phase === "awaiting_post_reboot_verify" ||
      ((isVerifyFail || st.phase === "error") && Boolean(this.ble.activeRound?.sdkCompleted) && !this.ble.activeRound?.verification);
    if (relayBox) relayBox.hidden = !(showLoader || showPost);
    if (loaderBtn) loaderBtn.hidden = !showLoader;
    if (postBtn) postBtn.hidden = !showPost;
    if (relayDesc && (showLoader || showPost)) {
      relayDesc.textContent = t(st.message);
    }
  }

  bindBleEvents() {
    this.ble.addEventListener("state", event => {
      const st = event.detail;
      this.lastBleStateEvent = st;
      this.renderBleStateEvent(st);

      if (st.firmware) {
        this.renderBleFileSummary(st.firmware);
      }

      if (this.bleScanCandidates.length > 0) this.renderBleDiscoveryPanel();
      this.syncControls();
    });

    this.ble.addEventListener("evidence", event => {
      const ev = event.detail;
      this.appendBtLog(`[BLE-OTA] ${ev.step} ${JSON.stringify(ev)}`);
    });

    this.byId("btBleConnectBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      await this.autoConnectBleTarget();
    }, "btBleStatus"));

    this.byId("btBleScanBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      await this.scanAndMatchNearbyBle();
    }, "btBleStatus"));

    this.byId("btBleReadWiredBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("读取串口设备蓝牙名称");
      if (!this.wiredSerialContext.connected || typeof this.queryWiredBtContext !== "function") {
        throw new Error("当前未连接有线串口，无法读取串口设备蓝牙名称");
      }
      await this.queryWiredBtContext();
    }, "btBleStatus"));

    this.byId("btBleCandidateList")?.addEventListener("change", event => {
      const targetVal = event?.target?.value;
      if (targetVal) this.selectCandidateKey(targetVal);
    });

    this.byId("btBleConnectSelectedBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      await this.connectSelectedCandidate();
    }, "btBleStatus"));

    this.byId("btBleDisconnectBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      if (this.ble.phase === "awaiting_loader_gesture") {
        const ok = await this.confirmDialog(
          "当前蓝牙芯片处于单备份恢复引导器等待阶段，中止本轮会话后芯片仍停留在 Loader 态（后续可重新连接 Loader 恢复）。确认退出当前 BLE 会话？"
        );
        if (!ok) return;
      }
      this.handoffSppSnapshot = null;
      await this.ble.disconnectGatt("manual", { keepUpgradeSession: false, preserveRound: false });
    }, "btBleStatus"));

    const resetFileInputForReselect = event => {
      if (event?.currentTarget) {
        event.currentTarget.value = "";
      }
    };

    this.byId("btBleFileInput")?.addEventListener("click", resetFileInputForReselect);
    this.byId("btBleFileInput")?.addEventListener("change", event => this.runUiAction(async () => {
      const file = event.target?.files?.[0];
      if (!file) return;
      const myUiSeq = ++this.uiFileImportSeq;
      this.syncControls();
      const info = await this.ble.importFirmwareFile(file.name, () => file.arrayBuffer());
      if (myUiSeq === this.uiFileImportSeq && info) {
        this.renderBleFileSummary(info);
      }
      this.syncControls();
    }, "btBleStatus"));

    this.byId("btBleManifestInput")?.addEventListener("click", resetFileInputForReselect);
    this.byId("btBleManifestInput")?.addEventListener("change", event => this.runUiAction(async () => {
      const file = event.target?.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = JSON.parse(text);
      const count = this.ble.registerApprovedManifest(parsed);
      this.appendBtLog(`已导入本地固件清单 ${file.name}（${count} 条版本声明）`);
      if (this.ble.firmware) {
        this.renderBleFileSummary(this.ble.publicFirmwareSummary());
      }
    }, "btBleStatus"));

    this.byId("btBleStartBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("蓝牙固件升级");
      if (!this.ble.canStartUpgrade()) {
        if (this.canAutoConnectBeforeBleUpgrade()) {
          await this.autoConnectBleTarget();
        }
        if (!this.ble.canStartUpgrade()) return;
      }
      const dev = this.ble.deviceInfo;
      const fw = this.ble.firmware;
      const confirmedSha256 = fw.sha256;
      const confirmedDeviceId = dev?.deviceId ?? "";
      const expectedMac = this.getExpectedBleTargetMac();
      const targetMacLabel = dev?.edrAddr || expectedMac || (dev?.bleAddr ? `BLE:${dev.bleAddr}` : "待核验");
      const targetVerNote = fw.metadataBound
        ? `v${fw.expectedVersion || "清单绑定"} (${fw.product} · ${fw.approved ? "批准渠道" : "本地清单声明"})`
        : "未绑定发布清单（升级后无法自动判定版本通过）";

      this.confirmingAction = true;
      this.syncControls();
      let ok = false;
      try {
        ok = Boolean(await this.confirmDialog(
          `确认开始升级 AC6323A 蓝牙芯片固件？\n\n` +
          `• 目标设备：${dev?.deviceName ?? "—"} (${targetMacLabel})\n` +
          `• 当前状态：${dev?.isMandatoryUpgrade ? "恢复引导器 (Loader)" : `v${dev?.displayVersion ?? dev?.versionName ?? "未知"}`}\n` +
          `• 升级文件：${fw.name} (${fw.size} B)\n` +
          `• 预期目标版本：${targetVerNote}\n` +
          `• SHA-256：${fw.sha256}\n\n` +
          `升级期间请保持终端供电稳定，单备份模式将在阶段 1 完成后提示您点击连接升级引导器。`
        ));
      } finally {
        this.confirmingAction = false;
        this.syncControls();
      }
      if (!ok) return;
      this.guardNoWiredConflict("蓝牙固件升级");
      await this.ble.startUpgrade({
        expectedTargetMac: expectedMac,
        expectedFirmwareSha256: confirmedSha256,
        expectedDeviceId: confirmedDeviceId,
        confirmAmbiguousLoader: ctx => this.promptLoaderIsolationConfirmation(ctx)
      });
    }, "btBleStatus"));

    this.byId("btBleLoaderContinueBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("连接蓝牙升级引导器");
      await this.ble.selectAndConnect({
        forLoaderRelay: true,
        confirmAmbiguousLoader: ctx => this.promptLoaderIsolationConfirmation(ctx)
      });
    }, "btBleStatus"));

    this.byId("btBlePostVerifyBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("升级后蓝牙版本回读");
      await this.ble.selectAndConnect({
        forPostRebootVerify: true,
        confirmAmbiguousReadback: this.buildPostRebootReadbackConfirmer()
      });
    }, "btBleStatus"));

    this.byId("btBleExportEvidenceBtn")?.addEventListener("click", () => {
      const report = this.ble.exportEvidenceReport({
        currentSppTargetMac: this.currentSppMac || "",
        handoffSppTargetMac: this.handoffSppSnapshot?.mac || "",
        wiredSerialBluetooth: { ...this.wiredSerialContext },
        confirmedBleSelection: this.confirmedTargetSelection
      });
      const blob = new Blob([`${JSON.stringify(report, null, 2)}\n`], { type: "application/json;charset=utf-8" });
      const link = this.doc.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `ntn-ble-ota-evidence-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
  }

  bindSppEvents() {
    this.spp.addEventListener("state", event => {
      const st = event.detail;
      const badge = this.byId("btSppBadge");
      const msg = this.byId("btSppMessage");
      if (st.state === "handshaking") {
        // Clear previous SPP session identity immediately on new connection attempt.
        this.currentSppMac = "";
        this.handoffSppSnapshot = null;
        if (badge) {
          badge.textContent = t("SPP 握手中…");
          badge.className = "bt-pill warn";
        }
        if (msg) {
          msg.textContent = t(`正在通过 ${st.portSummary} 执行只读 CTRL2 握手 (AT+MCUVER? / AT+MCUBTIDENT?)，等待终态确认…`);
          msg.className = "connection-message info";
        }
      } else if (st.state === "connected") {
        this.sppSessionToken += 1;
        this.settingsBusy = false;
        this.settingsBusyOwner = 0;
        this.modemBusy = false;
        this.modemBusyOwner = 0;
        this.gnssBusy = false;
        this.gnssBusyOwner = 0;
        this.lastRuntimeStat = null;
        this.lastSelfTestState = null;
        this.lastBtNameData = null;
        this.lastIdentityData = null;
        this.lastSettingsView = null;
        this.settingsTxState = { kind: "idle", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving: false, staleSnapshot: false };
        this.baudNoticeState = null;
        this.b6NetState = { kind: "idle" };
        this.b6SimState = { kind: "idle" };
        this.b8LocalState = { kind: "idle", raw: "", errorMessage: "" };
        this.b8NtnState = { kind: "idle", raw: "", result: null, errorMessage: "" };
        this.lastNtnReply = null;
        this.mcuCap = null;
        this.dataSrcState = null;
        this.lastKnownDataSrcState = null;
        this.dataSrcUnconfirmed = false;
        this.dataSrcBusy = false;
        this.rawSendBusy = false;
        this.rawSendStatus = { kind: "idle", text: "" };
        this.rawDownlinkLines = [];
        this.renderRawDataPanel();
        if (badge) {
          badge.textContent = t("业务蓝牙 SPP 已连接");
          badge.className = "bt-pill ok";
        }
        this.currentSppMac = normalizeMac(st.identity?.mac);
        this.handoffSppSnapshot = null;
        if (msg) {
          msg.textContent = t(`蓝牙 SPP 已连接 (${st.probeElapsedMs} ms 握手确认) · MCU ${st.version?.fw ?? ""} · Build ${st.version?.build ?? "—"}${this.currentSppMac ? ` · MAC ${this.currentSppMac}` : ""}`);
          msg.className = "connection-message ok";
        }
        this.renderMcuVersion(st.version);
        if (st.identity) this.renderIdentityData(st.identity);
        void this.runInitialReadOnlyQueries();
      } else {
        if (st.reason !== "ble_ota_preempt") {
          this.handoffSppSnapshot = null;
        }
        if (badge) {
          badge.textContent = t("业务蓝牙未连接");
          badge.className = st.error ? "bt-pill error" : "bt-pill";
        }
        if (msg) {
          msg.textContent = st.error
            ? t(`连接未建立：${st.error}`)
            : t("经典蓝牙 SPP 已断开。");
          msg.className = st.error ? "connection-message error" : "connection-message info";
        }
        this.resetSppSessionState();
      }
      this.syncControls();
    });

    this.spp.addEventListener("frameTx", event => {
      const { typeName, requestId, command } = event.detail;
      this.appendBtLog(`TX [${typeName} #${requestId}] ${command}`);
    });

    this.spp.addEventListener("frameRx", event => {
      const { typeName, requestId, payload, text } = event.detail;
      this.appendBtLog(`RX [${typeName} #${requestId} len=${payload.length}] ${text.trim()}`);
    });

    this.spp.addEventListener("lateFrame", event => {
      const { typeName, requestId, reason } = event.detail;
      this.appendBtLog(`IGNORED [${typeName} #${requestId}] (${reason})`);
    });

    this.spp.addEventListener("localPending", event => {
      this.appendBtLog(`PENDING [#${event.detail.requestId}] ${event.detail.text.trim()}`);
    });

    this.spp.addEventListener("ntnAsync", event => {
      this.appendBtLog(`NTN_ASYNC ${event.detail.text.trim()}`);
    });

    this.spp.addEventListener("deviceEvent", event => {
      this.appendBtLog(`EVENT ${event.detail.text.trim()}`);
      this.handleRawDownlinkEvent(event.detail);
    });

    this.byId("btSppConnectBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("经典蓝牙 SPP 连接");
      if (this.isBleSessionBusy()) throw new Error("BLE 蓝牙固件升级会话未结束，请完成后再连接业务 SPP");
      try {
        await this.spp.connectStandardSpp();
      } catch (err) {
        if (err?.stage === "port_open" && this.getRuntimeEnv().showWindowsCompatCom) {
          const hint = await this.refreshHostSppPorts({ returnSummary: true });
          if (hint) {
            throw new Error(`蓝牙标准 SPP 打开失败（可能因 Windows 已将该设备绑定为虚拟串口）。请点击【兼容模式：系统蓝牙传出 COM 口】并直接选择：${hint}`);
          }
        }
        throw err;
      }
    }, "btSppMessage"));

    this.byId("btSppCompatBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("经典蓝牙兼容端口连接");
      if (this.isBleSessionBusy()) throw new Error("BLE 蓝牙固件升级会话未结束，请完成后再连接业务 SPP");
      const hint = await this.refreshHostSppPorts({ returnSummary: true });
      if (hint) {
        this.setMessage("btSppMessage", `请在浏览器弹窗中选择传出端口：${hint}`, "info");
      }
      await this.spp.connectCompatOutgoingCom({
        confirmUntypedPort: async () => this.confirmDialog(
          `所选端口未携带浏览器标准蓝牙服务标识（且已确认不是 USB 有线串口）。\n\n` +
          (hint ? `本机检测到的蓝牙传出端口：${hint}\n\n` : "") +
          `请确认该 COM 口对应目标终端的【传出 (Outgoing)】端口，是否发送只读 CTRL2 握手帧？`
        )
      });
    }, "btSppMessage"));

    this.byId("btSppCancelBtn")?.addEventListener("click", () => {
      this.spp.cancelConnect();
    });

    this.byId("btSppDisconnectBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.handoffSppSnapshot = null;
      await this.spp.drainAndDisconnect("manual");
    }, "btSppMessage"));

    this.byId("btVerQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询 MCU 版本");
      const sessionToken = this.sppSessionToken;
      const sessionEpoch = this.spp.epoch;
      const text = await this.spp.sendLocal("AT+MCUVER?");
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      if (!hasCtrl2LocalOk(text)) throw new Error(`AT+MCUVER? 返回错误：${text.trim()}`);
      this.sppReconfirmRequired = false;
      this.renderMcuVersion(extractPrefixedJson(text, "+MCUVER:"));
    }));

    this.byId("btStatQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询运行状态");
      const sessionToken = this.sppSessionToken;
      const sessionEpoch = this.spp.epoch;
      const text = await this.spp.sendLocal("AT+MCUSTAT?");
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      if (!hasCtrl2LocalOk(text)) throw new Error(`AT+MCUSTAT? 返回错误：${text.trim()}`);
      const stat = extractPrefixedJson(text, "+MCUSTAT:");
      this.lastRuntimeStat = stat;
      this.renderRuntimeStatDisplay(stat);
    }));

    this.byId("btSelfTestBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("运行终端设备自检");
      await this.runTerminalSelfTest();
    }));

    this.byId("btNameQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询蓝牙名称与身份");
      await this.queryBtNameAndIdentity();
    }));

    this.byId("btNameSetBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("修改蓝牙名称");
      const raw = String(this.byId("btNameInput")?.value ?? "");
      if (!BT_NAME_PATTERN.test(raw)) {
        throw new Error("手动蓝牙名称无效：仅允许 1–31 位 ASCII 字母、数字、下划线或连字符，不自动裁剪空格");
      }
      const text = await this.spp.sendLocal(`AT+MCUBTNAME=${raw}`);
      this.consumeBtNameReply(text, `AT+MCUBTNAME=${raw}`);
    }));

    this.byId("btNameAutoBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("恢复自动蓝牙命名");
      const text = await this.spp.sendLocal("AT+MCUBTNAMEAUTO");
      this.consumeBtNameReply(text, "AT+MCUBTNAMEAUTO");
    }));

    this.byId("btNameRefreshBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("刷新模组身份");
      const text = await this.spp.sendLocal("AT+MCUBTREFRESH");
      this.consumeBtNameReply(text, "AT+MCUBTREFRESH");
      const idText = await this.spp.sendLocal("AT+MCUBTIDENT?");
      if (!hasCtrl2LocalOk(idText)) throw new Error(`AT+MCUBTIDENT? 返回错误：${idText.trim()}`);
      this.renderIdentityData(extractPrefixedJson(idText, "+MCUBTIDENT:"));
    }));

    this.byId("btGnssQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("刷新定位与时间");
      await this.refreshGnssAndTime();
    }));

    this.byId("btTimeQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询 UTC 时间");
      await this.queryTimeOnly();
    }));

    this.byId("btNetQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询 NTN 入网状态");
      await this.queryModemStatus(false);
    }));

    this.byId("btSimQueryBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询 SIM 卡状态");
      await this.queryModemStatus(true);
    }));

    this.byId("btNetAutoCheck")?.addEventListener("change", event => {
      if (event.target?.checked && this.spp.isConnected() && !this.spp.pendingNtn && !this.settingsBusy && !this.isWiredBusy()) {
        void this.queryModemStatus(false);
      }
    });

    this.byId("btSettingsReadBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("读取终端设置");
      await this.readAllTerminalSettings();
    }));

    this.byId("btMode0Btn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("切换工作模式");
      await this.writeSettingsAndVerify(["AT+MCUMODE=0"], { expectedMode: 0 });
    }));

    this.byId("btMode1Btn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("切换工作模式");
      await this.writeSettingsAndVerify(["AT+MCUMODE=1"], { expectedMode: 1 });
    }));

    this.byId("btSettingsSaveBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("保存服务器配置");
      const host = String(this.byId("btHostInput")?.value ?? "").trim();
      if (!validEndpointHost(host)) {
        throw new Error("服务器地址无效：请输入合法的域名或 IPv4 地址（不含 http://）");
      }
      const remotePort = parseEndpointPort(this.byId("btRemotePortInput")?.value, false);
      const localPort = parseEndpointPort(this.byId("btLocalPortInput")?.value, true);
      await this.writeSettingsAndVerify(
        [`AT+MCUHOST=${host}`, `AT+MCUPORT=${remotePort},${localPort}`],
        { expectedHost: host, expectedRemote: remotePort, expectedLocal: localPort }
      );
    }));

    this.byId("btBaudSetBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("修改 RS232 波特率");
      await this.writeRs232Baud();
    }));

    this.byId("btDataSrcRefreshBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询蓝牙数传状态");
      await this.queryDataSrcCapabilityAndStatus({ forceCap: !this.mcuCap });
    }, "btRawSendStatus"));

    this.byId("btDataSrcRs232Btn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("切换为串口 RS232 数传");
      await this.switchDataSource("RS232");
    }, "btRawSendStatus"));

    this.byId("btDataSrcSppBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("切换为蓝牙 SPP 数传");
      await this.switchDataSource("SPP");
    }, "btRawSendStatus"));

    this.byId("btRawFormatSelect")?.addEventListener("change", () => this.updateRawByteCount());
    this.byId("btRawPayloadInput")?.addEventListener("input", () => this.updateRawByteCount());

    this.byId("btRawSendBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("发送蓝牙业务数据");
      await this.sendBluetoothRawData();
    }, "btRawSendStatus"));

    this.byId("btRawClearDownlinkBtn")?.addEventListener("click", () => {
      this.rawDownlinkLines = [];
      this.renderRawDownlinkBox();
    });

    this.byId("btMcuOtaFileInput")?.addEventListener("change", event => this.runUiAction(async () => {
      const file = event?.target?.files?.[0];
      if (!file) {
        this.mcuOtaPkg = null;
        this.renderMcuOtaPanel();
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      this.mcuOtaPkg = await prepareBtMcuPackage(bytes, file.name);
      this.mcuOtaStatusBanner = {
        kind: "ok",
        text: `已加载 MCU 固件包 ${file.name}（${this.mcuOtaPkg.size} B，build=${this.mcuOtaPkg.build.slice(0, 16)}…，SHA-256=${this.mcuOtaPkg.sha256Hex.slice(0, 16)}…）`
      };
      this.appendBtLog(
        `[MCU-OTA] 已加载 ${file.name} (${this.mcuOtaPkg.sourceKind}) size=${this.mcuOtaPkg.size} layout=${this.mcuOtaPkg.layout} abi=${this.mcuOtaPkg.bootAbi} build=${this.mcuOtaPkg.build}`
      );
      this.renderMcuOtaPanel();
    }, "btMcuOtaNotice"));

    this.byId("btMcuOtaRefreshBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询 MCU 蓝牙升级状态");
      await this.refreshMcuOtaStatus();
    }, "btMcuOtaNotice"));

    this.byId("btMcuOtaStartBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("开始蓝牙升级 MCU 固件");
      await this.startBluetoothMcuOta();
    }, "btMcuOtaNotice"));

    this.byId("btMcuOtaAbortBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("中止 MCU 蓝牙升级会话");
      await this.abortBluetoothMcuOta();
    }, "btMcuOtaNotice"));

    this.byId("btMcuOtaVerifyBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("核验 MCU 蓝牙升级后新版本");
      await this.verifyBluetoothMcuOtaAfterReboot();
    }, "btMcuOtaNotice"));

    const onNtnFilePicked = key => event => this.runUiAction(async () => {
      const file = event?.target?.files?.[0] ?? null;
      this.ntnOtaFiles[key] = file;
      this.ntnOtaPkg = null;
      this.ntnOtaReadyForInstall = false;
      const hasAny = Boolean(this.ntnOtaFiles.E31 || this.ntnOtaFiles.DSP || this.ntnOtaFiles.BOOT || this.ntnOtaFiles.NV);
      if (hasAny) {
        this.ntnOtaPkg = await prepareBtNtnPackage(this.ntnOtaFiles);
        const ratio = this.ntnOtaPkg.compressed && this.ntnOtaPkg.rawLength > 0
          ? `deflate 压缩至 ${this.ntnOtaPkg.image.length} B (${((this.ntnOtaPkg.image.length * 100) / this.ntnOtaPkg.rawLength).toFixed(1)}%)`
          : `原始 ${this.ntnOtaPkg.rawLength} B`;
        this.ntnOtaBanner = {
          kind: "ok",
          text: `已校验 ${this.ntnOtaPkg.componentsLabel} 固件：${this.ntnOtaPkg.version ? `版本 ${this.ntnOtaPkg.version}，` : ""}原始总大小 ${this.ntnOtaPkg.rawLength} B，${ratio} (profile=0x${this.ntnOtaPkg.profile.toString(16)})。`
        };
        this.appendBtLog(
          `[NTN-OTA] 已加载 ${this.ntnOtaPkg.componentsLabel} version=${this.ntnOtaPkg.version || "—"} raw=${this.ntnOtaPkg.rawLength} wire=${this.ntnOtaPkg.image.length} profile=0x${this.ntnOtaPkg.profile.toString(16)}`
        );
      } else {
        this.ntnOtaBanner = { kind: "info", text: "请至少选择一项 NTN 固件文件（E31 / DSP / 二级 Boot / NV）。" };
      }
      this.renderNtnOtaPanel();
    }, "btNtnOtaNotice");

    this.byId("btNtnOtaE31Input")?.addEventListener("change", onNtnFilePicked("E31"));
    this.byId("btNtnOtaDspInput")?.addEventListener("change", onNtnFilePicked("DSP"));
    this.byId("btNtnOtaBootInput")?.addEventListener("change", onNtnFilePicked("BOOT"));
    this.byId("btNtnOtaNvInput")?.addEventListener("change", onNtnFilePicked("NV"));

    this.byId("btNtnOtaRefreshBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("查询 NTN 蓝牙升级状态");
      await this.refreshNtnOtaStatus();
    }, "btNtnOtaNotice"));

    this.byId("btNtnOtaStageBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("上传并校验 NTN 固件缓存");
      await this.stageBluetoothNtnOta();
    }, "btNtnOtaNotice"));

    this.byId("btNtnOtaInstallBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("安装 NTN 模组固件");
      await this.installBluetoothNtnOta();
    }, "btNtnOtaNotice"));

    this.byId("btNtnOtaAbortBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("中止 NTN 固件上传");
      await this.abortBluetoothNtnOta();
    }, "btNtnOtaNotice"));

    this.byId("btNtnOtaVerifyBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("核验 NTN 模组版本");
      await this.verifyBluetoothNtnVersion();
    }, "btNtnOtaNotice"));

    this.byId("btSendLocalBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("发送 MCU 本地命令");
      const cmd = String(this.byId("btLocalAtInput")?.value ?? "");
      const sessionToken = this.sppSessionToken;
      const sessionEpoch = this.spp.epoch;
      this.b8LocalState = { kind: "waiting", raw: "", errorMessage: "" };
      this.renderLocalManualReply();
      try {
        const rawReply = await this.spp.sendLocal(cmd);
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
        // Preserve raw MCU reply verbatim (including +MCUERROR:x / ERROR) for manual AT debugging.
        this.b8LocalState = { kind: "done", raw: String(rawReply ?? "").trim(), errorMessage: "" };
        this.renderLocalManualReply();
      } catch (err) {
        if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
          this.b8LocalState = { kind: "error", raw: "", errorMessage: String(err?.message ?? err) };
          this.renderLocalManualReply();
        }
        throw err;
      }
    }));

    this.byId("btSendNtnBtn")?.addEventListener("click", () => this.runUiAction(async () => {
      this.guardNoWiredConflict("发送 NTN 模组命令");
      const cmd = String(this.byId("btNtnAtInput")?.value ?? "");
      const sessionToken = this.sppSessionToken;
      const sessionEpoch = this.spp.epoch;
      this.lastNtnReply = null;
      this.b8NtnState = { kind: "waiting", raw: "", result: null, errorMessage: "" };
      this.renderNtnManualState();
      try {
        const result = await this.spp.sendNtn(cmd, {
          onFragment: accumulated => {
            if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
            this.b8NtnState = {
              kind: "partial",
              raw: String(accumulated ?? "").trim(),
              result: null,
              errorMessage: ""
            };
            this.renderNtnManualState();
          }
        });
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
        this.lastNtnReply = result;
        this.b8NtnState = {
          kind: "done",
          raw: String(result?.fragments ?? "").trim(),
          result,
          errorMessage: ""
        };
        this.renderNtnManualState();
      } catch (err) {
        if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
          this.b8NtnState = {
            kind: "error",
            raw: this.b8NtnState?.raw ?? "",
            result: null,
            errorMessage: String(err?.message ?? err)
          };
          this.renderNtnManualState();
        }
        throw err;
      }
    }));

    this.byId("btClearLogBtn")?.addEventListener("click", () => {
      const logEl = this.byId("btCtrl2Log");
      if (logEl) logEl.textContent = "";
    });
  }

  async runUiAction(fn, errorTargetId = "") {
    try {
      await fn();
    } catch (error) {
      const msg = String(error?.message ?? error);
      this.appendBtLog(`ERROR: ${msg}`);
      if (errorTargetId) {
        const el = this.byId(errorTargetId);
        if (el) {
          el.textContent = t(msg);
          if (el.classList?.contains("connection-message")) {
            el.className = "connection-message error";
          }
        }
      } else {
        this.alertDialog?.(t(msg));
      }
    } finally {
      this.syncControls();
    }
  }

  resetSppSessionState() {
    this.sppSessionToken += 1;
    this.currentSppMac = "";
    this.settingsBusy = false;
    this.settingsBusyOwner = 0;
    this.modemBusy = false;
    this.modemBusyOwner = 0;
    this.gnssBusy = false;
    this.gnssBusyOwner = 0;
    this.selfTestBusy = false;
    this.namePollActive = false;
    this.gnssReading = null;
    this.timeReading = null;
    this.gnssFailed = false;
    this.timeFailed = false;
    this.gnssUpdatedWallMs = 0;
    this.lastRuntimeStat = null;
    this.lastSelfTestState = null;
    this.lastBtNameData = null;
    this.lastIdentityData = null;
    this.lastSettingsView = null;
    this.settingsTxState = { kind: "disconnected", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving: false, staleSnapshot: false };
    this.baudNoticeState = null;
    this.b6NetState = { kind: "disconnected" };
    this.b6SimState = { kind: "disconnected" };
    this.b8LocalState = { kind: "idle", raw: "", errorMessage: "" };
    this.b8NtnState = { kind: "idle", raw: "", result: null, errorMessage: "" };
    this.lastNtnReply = null;
    this.mcuCap = null;
    this.dataSrcState = null;
    this.lastKnownDataSrcState = null;
    this.dataSrcUnconfirmed = false;
    this.dataSrcBusy = false;
    this.rawSendBusy = false;
    this.rawSendStatus = { kind: "idle", text: "" };
    this.rawDownlinkLines = [];
    this.mcuOtaDeviceStatus = null;
    this.mcuOtaBusy = false;
    this.mcuOtaAbortRequested = false;
    if (this.pendingMcuOtaVerify) {
      this.mcuOtaStatusBanner = {
        kind: "warn",
        text: `设备正在重启切换新固件（期望 build=${this.pendingMcuOtaVerify.expectedBuild.slice(0, 16)}…）。等待重启完成后请重新连接蓝牙 SPP，再点击【重连后核验新版本】。`
      };
    } else {
      this.mcuOtaStatusBanner = { kind: "info", text: "" };
    }
    this.renderMcuOtaPanel();
    this.ntnOtaStatus = null;
    this.ntnOtaSession = null;
    this.ntnOtaReadyForInstall = false;
    this.ntnOtaReadyAt = 0;
    this.ntnOtaBusy = false;
    this.ntnOtaAbortRequested = false;
    if (this.ntnOtaInstalling) {
      this.ntnOtaBanner = {
        kind: "warn",
        text: "安装期间蓝牙已断开；设备端会继续完成 BootROM 烧录，请重连后点击【查询 NTN 升级状态】或【核验模组版本 (AT+CGMR)】。"
      };
    } else {
      this.ntnOtaBanner = { kind: "info", text: "" };
    }
    this.ntnOtaInstalling = false;
    this.renderNtnOtaPanel();

    const netAuto = this.byId("btNetAutoCheck");
    if (netAuto) netAuto.checked = false;
    const gnssAuto = this.byId("btGnssAutoCheck");
    if (gnssAuto) gnssAuto.checked = false;

    const detail = this.byId("btNameDetailVal");
    if (detail?.dataset) {
      delete detail.dataset.nameLine;
      delete detail.dataset.identLine;
    }

    for (const [id, val] of [
      ["btMcuFwVal", "—"],
      ["btMcuBuildVal", "—"],
      ["btRuntimeStatVal", "—"],
      ["btSelfTestResult", "尚未执行终端自检"],
      ["btNameStateVal", "蓝牙已断开"],
      ["btNameDetailVal", "—"],
      ["btNetStatusVal", "网络状态未知"],
      ["btSimStatusVal", "SIM状态未知"],
      ["btSettingsStatusVal", "未连接"],
      ["btSettingsSummaryVal", "蓝牙未连接，尚未读取终端设置。"],
      ["btModeDetailVal", "运行生效 (effective): — · 掉电保存 (saved): — · 持久化 (persisted): —"],
      ["btRs232CurrentVal", "当前 RS232 波特率：未知"],
      ["btLocalReplyBox", "等待发送 MCU 本地指令…"],
      ["btNtnReplyBox", "等待发送 NTN 模组指令…"]
    ]) {
      const el = this.byId(id);
      if (el) el.textContent = val === "—" ? "—" : t(val);
    }
    const summaryEl = this.byId("btSettingsSummaryVal");
    if (summaryEl) summaryEl.className = "connection-message info";
    const volBanner = this.byId("btSettingsVolatileBanner");
    if (volBanner) volBanner.hidden = true;
    const baudNotice = this.byId("btBaudWriteNotice");
    if (baudNotice) baudNotice.hidden = true;
    this.byId("btMode0Btn")?.classList.remove("selected");
    this.byId("btMode1Btn")?.classList.remove("selected");
    this.renderRawDataPanel();
    this.renderGnss();
  }

  async runInitialReadOnlyQueries() {
    if (!this.spp.isConnected()) return;
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    try {
      await this.readAllTerminalSettings();
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      await this.queryDataSrcCapabilityAndStatus({ forceCap: true });
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      await this.queryBtNameAndIdentity();
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      await this.refreshGnssAndTime();
    } catch {
      // Individual panel states already reflect any read error.
    }
  }

  updateRawByteCount() {
    const countEl = this.byId("btRawByteCount");
    if (!countEl) return;
    const format = this.byId("btRawFormatSelect")?.value === "hex" ? "hex" : "text";
    const raw = String(this.byId("btRawPayloadInput")?.value ?? "");
    if (!raw.trim() && format === "hex") {
      countEl.textContent = `0 / ${CTRL2_RAW_MAX_PAYLOAD} B`;
      return;
    }
    if (format === "hex") {
      const compact = raw.replace(/\s+/g, "");
      if (!/^[0-9a-fA-F]*$/.test(compact)) {
        countEl.textContent = t("HEX 含非法字符");
        return;
      }
      if (compact.length % 2 !== 0) {
        countEl.textContent = t(`HEX 需偶数位 (${compact.length} 字符)`);
        return;
      }
      const len = compact.length / 2;
      countEl.textContent = len > CTRL2_RAW_MAX_PAYLOAD
        ? `${len} / ${CTRL2_RAW_MAX_PAYLOAD} B (${t("超限")})`
        : `${len} / ${CTRL2_RAW_MAX_PAYLOAD} B`;
      return;
    }
    const len = new TextEncoder().encode(raw).length;
    countEl.textContent = len > CTRL2_RAW_MAX_PAYLOAD
      ? `${len} / ${CTRL2_RAW_MAX_PAYLOAD} B (${t("超限")})`
      : `${len} / ${CTRL2_RAW_MAX_PAYLOAD} B`;
  }

  renderRawDownlinkBox() {
    const box = this.byId("btRawDownlinkBox");
    if (!box) return;
    box.textContent = this.rawDownlinkLines.length > 0
      ? this.rawDownlinkLines.join("\n")
      : t("等待接收 NTN 下行数据…");
    box.scrollTop = box.scrollHeight;
  }

  handleRawDownlinkEvent(detail) {
    const data = detail?.data;
    if (!data || data.event !== "NTN_DOWNLINK") return;
    const hexRaw = typeof data.hex === "string" ? data.hex.trim() : "";
    let hexFormatted = hexRaw;
    let preview = "";
    let byteLen = Number.isInteger(data.len) ? data.len : 0;
    if (hexRaw) {
      try {
        const bytes = decodeHexBytes(hexRaw);
        byteLen = bytes.length;
        hexFormatted = bytesToHex(bytes);
        preview = formatDownlinkPreview(bytes);
      } catch {
        // Keep raw hex string if malformed.
      }
    }
    const sock = data.socket_id !== undefined ? `sock=${data.socket_id} ` : "";
    const line = `[${formatClock()}] ${sock}${byteLen}B HEX=${hexFormatted || "—"}${preview ? ` | TXT="${preview}"` : ""}`;
    this.rawDownlinkLines.push(line);
    if (this.rawDownlinkLines.length > 200) {
      this.rawDownlinkLines = this.rawDownlinkLines.slice(-150);
    }
    this.renderRawDownlinkBox();
  }

  renderRawDataPanel() {
    const connected = this.spp.isConnected();
    const capSupported = Boolean(this.mcuCap?.bt_data_src);
    const ds = this.dataSrcState;
    const badge = this.byId("btDataSrcBadge");
    const capNotice = this.byId("btRawCapNotice");
    const detail = this.byId("btDataSrcDetailVal");
    const statusEl = this.byId("btRawSendStatus");
    const rs232Btn = this.byId("btDataSrcRs232Btn");
    const sppBtn = this.byId("btDataSrcSppBtn");

    rs232Btn?.classList.toggle("selected", Boolean(connected && capSupported && ds?.effective === "RS232"));
    sppBtn?.classList.toggle("selected", Boolean(connected && capSupported && ds?.effective === "SPP"));

    if (!connected) {
      if (badge) { badge.textContent = t("未连接"); badge.className = "bt-pill"; }
      if (capNotice) {
        capNotice.textContent = t("连接业务蓝牙后自动查询 AT+MCUCAP? 与 AT+MCUDATASRC? 能力状态。");
        capNotice.className = "connection-message info";
      }
      if (detail) detail.textContent = t("当前数传输入源：— · 桥同步：— · 蓝牙可发：— · 队列：—");
      if (statusEl) {
        statusEl.textContent = t("等待连接并切换至模式 1 蓝牙 SPP 数传。");
        statusEl.className = "connection-message info";
      }
      this.updateRawByteCount();
      this.renderRawDownlinkBox();
      return;
    }

    if (this.mcuCap && !capSupported) {
      if (badge) { badge.textContent = t("固件不支持"); badge.className = "bt-pill warn"; }
      if (capNotice) {
        capNotice.textContent = t("当前设备固件 AT+MCUCAP? 未声明 bt_data_src=true，已禁用模式 1 蓝牙数传入口。");
        capNotice.className = "connection-message warn";
      }
      if (detail) detail.textContent = t("当前数传输入源：旧固件不支持");
    } else if (!ds) {
      const prev = this.lastKnownDataSrcState;
      const pendingReconfirm = Boolean(this.dataSrcUnconfirmed);
      if (badge) {
        badge.textContent = t(pendingReconfirm ? "待重新确认" : "待查询能力");
        badge.className = pendingReconfirm ? "bt-pill warn" : "bt-pill";
      }
      if (capNotice) {
        capNotice.textContent = t(pendingReconfirm
          ? "当前数传来源尚未回读确认（发送已锁定），请点击【刷新数传状态】重新确认设备真实状态。"
          : "正在查询或等待查询 AT+MCUCAP? / AT+MCUDATASRC? 状态。");
        capNotice.className = pendingReconfirm ? "connection-message warn" : "connection-message info";
      }
      if (detail) {
        if (prev) {
          const qText = prev.queueDepth === null ? `上限 ${prev.queueLimit} 槽` : `${prev.queueDepth}/${prev.queueLimit}`;
          detail.textContent = t(
            `当前数传输入源：待重新确认（上次读值：${prev.effective} epoch=${prev.srcEpoch} · 队列${qText} · 已入队 ${prev.btEnqueued} · 拒绝 ${prev.btRejectedTotal}）`
          );
        } else {
          detail.textContent = t("当前数传输入源：— · 桥同步：— · 蓝牙可发：— · 队列上限：—");
        }
      }
    } else {
      const ready = ds.effective === "SPP" && ds.btTxReady;
      if (badge) {
        badge.textContent = ready
          ? t("SPP 数传就绪")
          : ds.effective === "SPP"
            ? t("SPP 未就绪")
            : t("当前 RS232 数传");
        badge.className = ready ? "bt-pill ok" : (ds.effective === "SPP" ? "bt-pill warn" : "bt-pill");
      }
      if (capNotice) {
        if (ready) {
          capNotice.textContent = t("模式 1 蓝牙 SPP 数传已就绪，可发送 1–256 字节原始业务数据（单包在途，7 秒回执超时判定为结果未知，不自动重发）。");
          capNotice.className = "connection-message ok";
        } else if (ds.effective === "RS232") {
          capNotice.textContent = t("当前业务数传输入源为有线 RS232（开机默认）。如需通过蓝牙发数，请先停止串口仪表发送，再点击【蓝牙 SPP 数传 (RAM)】。");
          capNotice.className = "connection-message info";
        } else {
          capNotice.textContent = t(`当前来源为 SPP，但设备报告 bt_tx_ready=false（bridge_sync=${ds.bridgeSync}，请确认工作模式为模式 1 且桥接已同步）。`);
          capNotice.className = "connection-message warn";
        }
      }
      if (detail) {
        const queueText = ds.queueDepth === null ? `上限 ${ds.queueLimit} 槽` : `${ds.queueDepth}/${ds.queueLimit}`;
        detail.textContent = t(
          `当前数传输入源：${ds.effective} (epoch=${ds.srcEpoch}) · 桥同步：${ds.bridgeSync ? "已同步" : "未同步"} · ` +
          `蓝牙可发：${ds.btTxReady ? "是" : "否"} · 队列：${queueText} · 已入队：${ds.btEnqueued} · ` +
          `拒绝：${ds.btRejectedTotal} (源=${ds.btRejSrc}/忙=${ds.btRejBusy}/满=${ds.btRejFull}) · 串口忽略：${ds.rs232Ignored} B`
        );
      }
    }

    if (statusEl) {
      const st = this.rawSendStatus;
      if (st?.text) {
        statusEl.textContent = t(st.text);
        statusEl.className = `connection-message ${st.kind === "ok" ? "ok" : st.kind === "error" ? "error" : st.kind === "warn" ? "warn" : "info"}`;
      } else {
        statusEl.textContent = t(capSupported && ds?.effective === "SPP" && ds?.btTxReady
          ? "已就绪：可输入文本或 HEX 发送 1–256 字节业务数据。"
          : "仅当固件支持、处于模式 1 且有效来源为 SPP 且就绪时才允许发送。");
        statusEl.className = "connection-message info";
      }
    }
    this.updateRawByteCount();
    this.renderRawDownlinkBox();
  }

  async queryDataSrcCapabilityAndStatus({ forceCap = false } = {}) {
    if (!this.spp.isConnected()) return null;
    if (this.dataSrcBusy) return this.dataSrcState;
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    this.dataSrcBusy = true;
    this.syncControls();
    try {
      if (forceCap || !this.mcuCap) {
        try {
          const capText = await this.spp.sendLocal("AT+MCUCAP?", { timeoutMs: 7000 });
          if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
          if (hasCtrl2LocalOk(capText) && capText.includes("+MCUCAP:")) {
            this.mcuCap = extractPrefixedJson(capText, "+MCUCAP:");
          } else {
            this.mcuCap = { bt_data_src: false };
          }
        } catch {
          if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
          this.mcuCap = { bt_data_src: false };
        }
      }
      if (!this.mcuCap?.bt_data_src) {
        this.dataSrcState = null;
        this.renderRawDataPanel();
        return null;
      }
      try {
        const srcText = await this.spp.sendLocal("AT+MCUDATASRC?", { timeoutMs: 7000 });
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
        if (!hasCtrl2LocalOk(srcText)) {
          throw new Error(`AT+MCUDATASRC? 查询失败：${String(srcText ?? "").trim()}`);
        }
        const parsed = parseMcuDataSrc(extractPrefixedJson(srcText, "+MCUDATASRC:"));
        this.dataSrcState = parsed;
        this.lastKnownDataSrcState = parsed;
        this.dataSrcUnconfirmed = false;
        this.renderRawDataPanel();
        return this.dataSrcState;
      } catch (err) {
        if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
          this.lastKnownDataSrcState = this.dataSrcState ?? this.lastKnownDataSrcState;
          this.dataSrcState = null;
          this.dataSrcUnconfirmed = true;
        }
        throw err;
      }
    } finally {
      this.dataSrcBusy = false;
      this.renderRawDataPanel();
      this.renderMcuOtaPanel();
      this.renderNtnOtaPanel();
      this.syncControls();
    }
  }

  renderMcuOtaPanel() {
    const connected = this.spp.isConnected();
    const capSupported = Boolean(this.mcuCap?.bt_mcu_ota);
    const st = this.mcuOtaDeviceStatus;
    const badge = this.byId("btMcuOtaBadge");
    const notice = this.byId("btMcuOtaNotice");
    const fileSummary = this.byId("btMcuOtaFileSummary");
    const detail = this.byId("btMcuOtaDetailVal");
    const prog = this.byId("btMcuOtaProgress");
    const progText = this.byId("btMcuOtaProgressText");

    if (fileSummary) {
      if (this.mcuOtaPkg) {
        fileSummary.textContent = t(
          `已选固件：${this.mcuOtaPkg.fileName || "未命名"} (${this.mcuOtaPkg.sourceKind === "release_hex" ? "整机 HEX 提取" : "签名 BIN"}) · ` +
          `大小 ${this.mcuOtaPkg.size} B · layout=${this.mcuOtaPkg.layout} · boot_abi=${this.mcuOtaPkg.bootAbi} · ` +
          `build=${this.mcuOtaPkg.build}`
        );
      } else {
        fileSummary.textContent = t("尚未选择 MCU 固件文件（支持 app.signed.bin 或整机 .hex，自动提取并校对 NTHC 描述符与 SHA-256）。");
      }
    }

    if (prog && progText) {
      const total = this.mcuOtaProgress?.total || 0;
      const sent = this.mcuOtaProgress?.sent || 0;
      const pct = total > 0 ? Math.min(100, Math.round((sent * 100) / total)) : 0;
      prog.value = pct;
      progText.textContent = `${pct}% (${sent} / ${total} B)`;
    }

    if (badge) {
      if (!connected) {
        badge.textContent = this.pendingMcuOtaVerify ? t("等待重连核验") : t("未连接");
        badge.className = this.pendingMcuOtaVerify ? "bt-pill warn" : "bt-pill";
      } else if (this.mcuOtaBusy) {
        badge.textContent = t("升级进行中");
        badge.className = "bt-pill warn";
      } else if (this.mcuCap && !capSupported) {
        badge.textContent = t("固件不支持");
        badge.className = "bt-pill warn";
      } else if (this.pendingMcuOtaVerify) {
        badge.textContent = t("待核验新版本");
        badge.className = "bt-pill warn";
      } else if (st) {
        badge.textContent = st.confirmed && st.voltageOk && st.storageReady ? t("可发起升级") : t("前置条件未就绪");
        badge.className = st.confirmed && st.voltageOk && st.storageReady ? "bt-pill ok" : "bt-pill warn";
      } else {
        badge.textContent = capSupported ? t("已支持 (待查状态)") : t("待查询能力");
        badge.className = "bt-pill";
      }
    }

    if (notice) {
      if (this.mcuOtaStatusBanner?.text) {
        notice.textContent = t(this.mcuOtaStatusBanner.text);
        notice.className = `connection-message ${this.mcuOtaStatusBanner.kind || "info"}`;
      } else if (!connected) {
        notice.textContent = t("连接业务蓝牙后自动核对 AT+MCUCAP? (bt_mcu_ota)。复用现有签名固件 (.bin / 整机 .hex)、MCUboot ECDSA-P256 验签及冻版 BL2 试启动机制，并完整保留有线 RS232 (19200) 救援通道。");
        notice.className = "connection-message info";
      } else if (this.mcuCap && !capSupported) {
        notice.textContent = t("当前设备固件 AT+MCUCAP? 未声明 bt_mcu_ota=true，已禁用蓝牙 MCU 升级入口（可继续使用有线 RS232 升级）。");
        notice.className = "connection-message warn";
      } else {
        notice.textContent = t("当前设备支持经典蓝牙 SPP 升级 MCU 固件（CTRL2 0x0B/0x0C，512 B/帧）。请选择签名固件包后点击【开始蓝牙升级 MCU】。");
        notice.className = "connection-message ok";
      }
    }

    if (detail) {
      if (st) {
        detail.textContent = t(
          `设备状态：${formatBtOtaState(st.state)} · confirmed=${st.confirmed ? "是" : "否"} · ` +
          `供电=${st.voltageOk ? "正常" : "欠压"} · 下载槽=${st.storageReady ? "就绪" : "异常"} · ` +
          `layout=${st.layout}/abi=${st.bootAbi}/上限=${st.maxSize} B · 当前 build=${st.build || "—"} · UID=${st.uid || "—"}`
        );
      } else {
        detail.textContent = t("设备状态：—");
      }
    }
  }

  async refreshMcuOtaStatus() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_mcu_ota) {
      await this.queryDataSrcCapabilityAndStatus({ forceCap: true });
    }
    if (!this.mcuCap?.bt_mcu_ota) {
      throw new Error("当前设备固件未声明支持蓝牙 MCU 升级 (bt_mcu_ota=false)");
    }
    const status = await queryBtMcuOtaStatus(this.spp);
    this.mcuOtaDeviceStatus = status;
    this.mcuOtaStatusBanner = {
      kind: status.confirmed && status.voltageOk && status.storageReady ? "ok" : "warn",
      text: `已获取 MCU 蓝牙升级状态：${formatBtOtaState(status.state)}（当前 build=${status.build || "—"}）`
    };
    this.appendBtLog(
      `[MCU-OTA] STATUS state=${status.state} confirmed=${status.confirmed} voltage=${status.voltageOk} storage=${status.storageReady} build=${status.build} uid=${status.uid}`
    );
    this.renderMcuOtaPanel();
    return status;
  }

  async startBluetoothMcuOta() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_mcu_ota) throw new Error("当前设备固件不支持蓝牙升级 MCU (bt_mcu_ota=false)");
    if (!this.mcuOtaPkg) throw new Error("请先选择有效的 MCU 签名固件文件 (.bin 或 .hex)");
    if (this.mcuOtaBusy) throw new Error("MCU 蓝牙升级正在进行中");

    const ok = await this.confirmDialog?.(
      t(
        `确认通过经典蓝牙 SPP 升级 MCU 主控固件？\n` +
        `文件：${this.mcuOtaPkg.fileName}\n` +
        `大小：${this.mcuOtaPkg.size} B\n` +
        `目标构建：${this.mcuOtaPkg.build}\n` +
        `升级过程将校验 SHA-256 与 ECDSA-P256 签名，并以试启动模式重启切换；若新版本未确认，冻版 BL2 将自动回退。`
      )
    );
    if (!ok) return null;

    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    this.mcuOtaBusy = true;
    this.mcuOtaAbortRequested = false;
    this.mcuOtaProgress = { sent: 0, total: this.mcuOtaPkg.size };
    this.syncControls();
    this.renderMcuOtaPanel();

    try {
      const result = await runBtMcuOtaUpload({
        spp: this.spp,
        pkg: this.mcuOtaPkg,
        shouldAbort: () => this.mcuOtaAbortRequested || !this.isSppSessionValid(sessionToken, sessionEpoch),
        onBeforeReboot: target => {
          this.pendingMcuOtaVerify = {
            expectedUid: target.beforeUid,
            expectedBuild: target.expectedBuild,
            beforeBuild: target.beforeBuild,
            sha256Hex: target.sha256Hex
          };
        },
        onStage: (stage, message) => {
          this.mcuOtaStatusBanner = { kind: "info", text: message };
          this.appendBtLog(`[MCU-OTA:${stage}] ${message}`);
          this.renderMcuOtaPanel();
        },
        onProgress: (sent, total) => {
          this.mcuOtaProgress = { sent, total };
          this.renderMcuOtaPanel();
        }
      });
      this.pendingMcuOtaVerify = {
        expectedUid: result.beforeUid,
        expectedBuild: result.expectedBuild,
        beforeBuild: result.beforeBuild,
        sha256Hex: result.sha256Hex
      };
      this.mcuOtaStatusBanner = {
        kind: "ok",
        text: `MCU 固件已验签并提交试启动重启（目标 build=${result.expectedBuild}）。请等待设备完成 BL2 换槽并重启，然后重新连接蓝牙并点击【重连后核验新版本】。`
      };
      this.appendBtLog(`[MCU-OTA] 已触发重启换槽 session=${result.sessionId} expectedBuild=${result.expectedBuild}`);
      return result;
    } catch (err) {
      this.mcuOtaStatusBanner = {
        kind: err?.cancelled ? "warn" : "error",
        text: String(err?.message ?? err)
      };
      throw err;
    } finally {
      this.mcuOtaBusy = false;
      this.mcuOtaAbortRequested = false;
      this.renderMcuOtaPanel();
      this.syncControls();
    }
  }

  async abortBluetoothMcuOta() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (this.mcuOtaBusy) {
      this.mcuOtaAbortRequested = true;
      this.mcuOtaStatusBanner = { kind: "warn", text: "已请求中止当前分片传输，等待当前帧返回后发送 ABORT…" };
      this.renderMcuOtaPanel();
      return null;
    }
    const resp = await abortBtMcuOtaSession(this.spp, this.mcuOtaDeviceStatus?.sessionId || 0);
    this.mcuOtaStatusBanner = { kind: "ok", text: "已向设备发送 ABORT 并清理蓝牙升级会话。" };
    this.appendBtLog(`[MCU-OTA] ABORT ok state=${resp.state}`);
    await this.refreshMcuOtaStatus().catch(() => {});
    return resp;
  }

  async verifyBluetoothMcuOtaAfterReboot() {
    if (!this.spp.isConnected()) throw new Error("请先重新连接重启完成后的蓝牙终端");
    const expectedBuild = this.pendingMcuOtaVerify?.expectedBuild || this.mcuOtaPkg?.build || "";
    const expectedUid = this.pendingMcuOtaVerify?.expectedUid || "";
    if (!expectedUid) {
      throw new Error("缺少升级前记录的 24 位合法设备 UID，请先在本页执行一次升级以绑定目标板 UID");
    }
    if (!expectedBuild) {
      throw new Error("缺少待核验的目标固件构建标识（请先选择目标固件或先执行一次蓝牙升级）");
    }
    this.mcuOtaBusy = true;
    this.mcuOtaStatusBanner = { kind: "info", text: "正在核对设备 UID 与 AT+MCUOTASTAT?（等待新固件自动确认）…" };
    this.renderMcuOtaPanel();
    this.syncControls();
    try {
      const res = await verifyBtMcuOtaAfterReboot({
        spp: this.spp,
        expectedUid,
        expectedBuild,
        onPoll: ({ attempt, maxAttempts, build, confirmed }) => {
          this.mcuOtaStatusBanner = {
            kind: "info",
            text: `正在核验 (${attempt}/${maxAttempts})：build=${build || "—"}，confirmed=${confirmed ? "true" : "false"}…`
          };
          this.renderMcuOtaPanel();
        }
      });
      if (res.ok) {
        this.pendingMcuOtaVerify = null;
        this.mcuOtaStatusBanner = {
          kind: "ok",
          text: `MCU 蓝牙升级核验通过！UID=${res.uid || "—"}，新固件 build=${res.build} 已运行并确认 (confirmed=true)。`
        };
      } else {
        this.mcuOtaStatusBanner = { kind: "error", text: res.reason };
      }
      this.appendBtLog(`[MCU-OTA] VERIFY ok=${res.ok} uid=${res.uid} build=${res.build} confirmed=${res.confirmed} reason=${res.reason}`);
      await this.refreshMcuOtaStatus().catch(() => {});
      return res;
    } finally {
      this.mcuOtaBusy = false;
      this.renderMcuOtaPanel();
      this.syncControls();
    }
  }

  renderNtnOtaPanel() {
    const connected = this.spp.isConnected();
    const capSupported = Boolean(this.mcuCap?.bt_ntn_ota);
    const st = this.ntnOtaStatus;
    const badge = this.byId("btNtnOtaBadge");
    const notice = this.byId("btNtnOtaNotice");
    const fileSummary = this.byId("btNtnOtaFileSummary");
    const detail = this.byId("btNtnOtaDetailVal");
    const prog = this.byId("btNtnOtaProgress");
    const progText = this.byId("btNtnOtaProgressText");

    if (fileSummary) {
      if (this.ntnOtaPkg) {
        const compNames = [
          this.ntnOtaPkg.e31Name ? `E31=${this.ntnOtaPkg.e31Name}` : "",
          this.ntnOtaPkg.dspName ? `DSP=${this.ntnOtaPkg.dspName}` : "",
          this.ntnOtaPkg.bootName ? `BOOT=${this.ntnOtaPkg.bootName}` : "",
          this.ntnOtaPkg.nvName ? `NV=${this.ntnOtaPkg.nvName}` : ""
        ].filter(Boolean).join(" · ");
        const xfer = this.ntnOtaPkg.compressed && this.ntnOtaPkg.rawLength > 0
          ? `deflate 压缩 ${this.ntnOtaPkg.image.length} B (${((this.ntnOtaPkg.image.length * 100) / this.ntnOtaPkg.rawLength).toFixed(1)}%)`
          : "原始未压缩";
        fileSummary.textContent = t(
          `已选组件 [${this.ntnOtaPkg.componentsLabel}]：${compNames} · ` +
          `${this.ntnOtaPkg.version ? `目标版本 ${this.ntnOtaPkg.version} · ` : ""}` +
          `总大小 ${this.ntnOtaPkg.rawLength} B · profile=0x${this.ntnOtaPkg.profile.toString(16)} (${xfer})`
        );
      } else {
        const picked = [
          this.ntnOtaFiles.E31 ? `E31=${this.ntnOtaFiles.E31.name}` : "",
          this.ntnOtaFiles.DSP ? `DSP=${this.ntnOtaFiles.DSP.name}` : "",
          this.ntnOtaFiles.BOOT ? `BOOT=${this.ntnOtaFiles.BOOT.name}` : "",
          this.ntnOtaFiles.NV ? `NV=${this.ntnOtaFiles.NV.name}` : ""
        ].filter(Boolean).join(" · ");
        fileSummary.textContent = picked
          ? t(`当前选择：${picked}`)
          : t("尚未选择 NTN 固件文件（至少选择一项 E31 / DSP / 二级 Boot / NV，总大小不超过 3,129,344 B）。");
      }
    }

    if (prog && progText) {
      const total = this.ntnOtaProgress?.total || 0;
      const done = this.ntnOtaProgress?.done || 0;
      const pct = total > 0 ? Math.min(100, Math.round((done * 100) / total)) : 0;
      prog.value = pct;
      progText.textContent = `${pct}% (${done} / ${total} B)`;
    }

    if (badge) {
      if (!connected) {
        badge.textContent = t("未连接");
        badge.className = "bt-pill";
      } else if (this.ntnOtaBusy) {
        badge.textContent = this.ntnOtaInstalling ? t("模组烧录中") : t("缓存/校验中");
        badge.className = "bt-pill warn";
      } else if (this.mcuCap && !capSupported) {
        badge.textContent = t("固件不支持");
        badge.className = "bt-pill warn";
      } else if (this.ntnOtaReadyForInstall || st?.state === NTN_STATE.READY) {
        badge.textContent = t("缓存就绪可安装");
        badge.className = "bt-pill ok";
      } else if (st?.state === NTN_STATE.COMPLETE) {
        badge.textContent = t("安装已完成");
        badge.className = "bt-pill ok";
      } else if (st && st.state >= NTN_STATE.INSTALLING && st.state <= NTN_STATE.VERIFYING) {
        badge.textContent = t("存在待恢复安装");
        badge.className = "bt-pill warn";
      } else {
        badge.textContent = capSupported ? t("支持蓝牙 NTN 升级") : t("待查询能力");
        badge.className = "bt-pill";
      }
    }

    if (notice) {
      if (this.ntnOtaBanner?.text) {
        notice.textContent = t(this.ntnOtaBanner.text);
        notice.className = `connection-message ${this.ntnOtaBanner.kind || "info"}`;
      } else if (!connected) {
        notice.textContent = t("连接业务蓝牙后自动核对 AT+MCUCAP? (bt_ntn_ota)。支持任意勾选 E31 / DSP / 二级 Boot / NV，默认开启 deflate 压缩 + 2 帧窗口加速，升级前需处于模式 0（AT 透传模式）。");
        notice.className = "connection-message info";
      } else if (this.mcuCap && !capSupported) {
        notice.textContent = t("当前设备固件 AT+MCUCAP? 未声明 bt_ntn_ota=true，已禁用蓝牙 NTN 升级入口（可继续使用有线 RS232 升级）。");
        notice.className = "connection-message warn";
      } else {
        notice.textContent = t("当前设备支持经典蓝牙 SPP 升级 NTN 模组（CTRL2 0x0D/0x0E · NUPG v1）。请确认处于模式 0 后选择 E31 / DSP / 二级 Boot / NV 固件。");
        notice.className = "connection-message ok";
      }
    }

    if (detail) {
      if (st) {
        detail.textContent = t(
          `模组缓存与安装状态：${formatNupgState(st.state)} · 阶段=${formatNupgPhase(st.phase)} · ` +
          `后台忙=${st.busy ? "是" : "否"} · 进度=${st.done}/${st.total} B · 错误=${st.error === 0 ? "无" : formatNupgError(st.error)}`
        );
      } else {
        detail.textContent = t("模组缓存与安装状态：—");
      }
    }
  }

  async ensureMode0ForNtnOta() {
    const reply = await this.spp.sendLocal("AT+MCUMODE?", { timeoutMs: 7000 });
    if (!hasCtrl2LocalOk(reply) || !reply.includes("+MCUMODE:")) {
      throw new Error("无法查询当前工作模式 (AT+MCUMODE?)，已阻止发起 NTN 蓝牙升级");
    }
    const obj = extractPrefixedJson(reply, "+MCUMODE:");
    if (Number(obj.effective) !== 0) {
      throw new Error(`蓝牙升级 NTN 要求终端处于模式 0 (AT 透传模式)，当前有效模式为模式 ${obj.effective}；请先切换至模式 0 后再试`);
    }
  }

  async refreshNtnOtaStatus() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_ntn_ota) {
      await this.queryDataSrcCapabilityAndStatus({ forceCap: true });
    }
    if (!this.mcuCap?.bt_ntn_ota) {
      throw new Error("当前设备固件未声明支持蓝牙 NTN 升级 (bt_ntn_ota=false)");
    }
    /* After reconnect or >55s idle, open a fresh NUPG session (HELLO seq=1) and persist it
     * so recovery INSTALL reuses the exact attached session. Reconnected READY cache must still
     * run REUSE/HASH + manual confirm before installing. */
    const readyStillFresh = Boolean(
      this.ntnOtaSession &&
      this.ntnOtaReadyForInstall &&
      this.ntnOtaReadyAt > 0 &&
      (Date.now() - this.ntnOtaReadyAt) < 55000
    );
    const session = readyStillFresh ? this.ntnOtaSession : new BtNtnOtaSession(this.spp);
    let st;
    try {
      st = await session.helloStatus();
    } catch (err) {
      this.ntnOtaStatus = null;
      this.ntnOtaSession = null;
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
      this.renderNtnOtaPanel();
      this.syncControls();
      throw err;
    }
    this.ntnOtaSession = session;
    this.ntnOtaStatus = st;
    if (!readyStillFresh || st.state !== NTN_STATE.READY || st.busy) {
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
    }
    this.ntnOtaProgress = { done: st.done, total: st.total };
    if (st.state >= NTN_STATE.INSTALLING && st.state <= NTN_STATE.VERIFYING && !st.busy) {
      this.ntnOtaBanner = {
        kind: "warn",
        text: `检测到上次 NTN 安装中断（${formatNupgState(st.state)}），已建立新会话，可直接点击【2. 确认安装到模组】继续恢复。`
      };
    } else if (st.busy) {
      this.ntnOtaBanner = {
        kind: "info",
        text: `设备正在执行后台任务：${formatNupgPhase(st.phase)}（${st.done}/${st.total} B），期间禁止中止或重复安装，请稍候再查。`
      };
    } else if (st.state === NTN_STATE.READY && !this.ntnOtaReadyForInstall) {
      this.ntnOtaBanner = {
        kind: "info",
        text: "设备 NOR 存在已校验缓存 (READY)。为保证本次会话安全，请点击【1. 上传并校验缓存】执行同清单复检后再确认安装。"
      };
    } else {
      this.ntnOtaBanner = {
        kind: st.error === 0 ? "ok" : "warn",
        text: `已查询 NTN 升级状态：${formatNupgState(st.state)}${st.error ? `（${formatNupgError(st.error)}）` : ""}`
      };
    }
    this.appendBtLog(`[NTN-OTA] HELLO session=${session.session} seq=${session.sequence} state=${st.state} busy=${st.busy} phase=${st.phase} err=${st.error} ${st.done}/${st.total}`);
    this.renderNtnOtaPanel();
    this.syncControls();
    return st;
  }

  async stageBluetoothNtnOta() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_ntn_ota) throw new Error("当前设备固件不支持蓝牙 NTN 升级 (bt_ntn_ota=false)");
    if (!this.ntnOtaPkg) throw new Error("请先至少选择一项 NTN 固件文件（E31 / DSP / 二级 Boot / NV）");
    if (this.ntnOtaBusy || this.mcuOtaBusy) throw new Error("当前已有升级任务进行中");
    if (this.ntnOtaStatus?.busy) throw new Error("设备当前正在执行后台 NTN 任务，请先查询等待完成后再试");

    await this.ensureMode0ForNtnOta();
    const targetUid = await queryDeviceUidViaLegacyAt(this.spp);
    if (!targetUid) {
      throw new Error("未能读取到设备合法 24 位非零 UID，无法绑定目标板身份，已阻止 NTN 蓝牙升级");
    }

    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    this.ntnOtaBusy = true;
    this.ntnOtaInstalling = false;
    this.ntnOtaAbortRequested = false;
    this.ntnOtaReadyForInstall = false;
    this.ntnOtaReadyAt = 0;
    this.pendingNtnOtaVerify = {
      expectedUid: targetUid,
      expectedVersion: this.ntnOtaPkg.version,
      requireVersion: Boolean(this.ntnOtaPkg.hasVersionComponent ?? ((this.ntnOtaPkg.baseProfile & 0x03) !== 0)),
      installRequested: false
    };
    this.ntnOtaProgress = { done: 0, total: this.ntnOtaPkg.rawLength };
    const session = new BtNtnOtaSession(this.spp);
    this.ntnOtaSession = session;
    this.syncControls();
    this.renderNtnOtaPanel();

    try {
      const res = await session.stagePackage(this.ntnOtaPkg, {
        allowReuse: true,
        shouldAbort: () => this.ntnOtaAbortRequested || !this.isSppSessionValid(sessionToken, sessionEpoch),
        onStage: (stage, message) => {
          this.ntnOtaBanner = { kind: stage === "ready" ? "ok" : "info", text: message };
          this.appendBtLog(`[NTN-OTA:${stage}] ${message}`);
          this.renderNtnOtaPanel();
        },
        onProgress: st => {
          this.ntnOtaStatus = st;
          this.ntnOtaProgress = { done: st.done, total: st.total || this.ntnOtaPkg.rawLength };
          this.renderNtnOtaPanel();
        }
      });
      this.ntnOtaStatus = res.status;
      this.ntnOtaReadyForInstall = res.status.state === NTN_STATE.READY;
      this.ntnOtaReadyAt = this.ntnOtaReadyForInstall ? Date.now() : 0;
      return res;
    } catch (err) {
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
      this.ntnOtaBanner = { kind: err?.cancelled ? "warn" : "error", text: String(err?.message ?? err) };
      throw err;
    } finally {
      this.ntnOtaBusy = false;
      this.ntnOtaAbortRequested = false;
      this.renderNtnOtaPanel();
      this.syncControls();
    }
  }

  async installBluetoothNtnOta() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_ntn_ota) throw new Error("当前设备固件不支持蓝牙 NTN 升级 (bt_ntn_ota=false)");
    if (this.ntnOtaBusy || this.mcuOtaBusy) throw new Error("当前已有升级任务进行中");
    if (this.ntnOtaStatus?.busy) throw new Error("设备后台任务运行中，禁止重复发起安装");
    const recoverable = this.ntnOtaStatus &&
      this.ntnOtaStatus.state >= NTN_STATE.INSTALLING &&
      this.ntnOtaStatus.state <= NTN_STATE.VERIFYING &&
      !this.ntnOtaStatus.busy;
    if (!this.ntnOtaReadyForInstall && !recoverable) {
      throw new Error("请先完成【1. 上传并校验缓存】直至设备进入 READY 状态后再启动安装");
    }
    const canReuseCache = Boolean(
      this.ntnOtaPkg &&
      this.ntnOtaPkg.manifest instanceof Uint8Array &&
      this.ntnOtaPkg.baseProfile !== undefined
    );
    if (this.ntnOtaReadyForInstall && !recoverable && !canReuseCache &&
        this.ntnOtaReadyAt > 0 && (Date.now() - this.ntnOtaReadyAt) >= 55000) {
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
      this.ntnOtaSession = null;
      this.ntnOtaBanner = {
        kind: "warn",
        text: "READY 会话已接近或超过 60 秒空闲上限，请重新点击【1. 上传并校验缓存】复检缓存后再确认安装。"
      };
      this.renderNtnOtaPanel();
      this.syncControls();
      throw new Error(this.ntnOtaBanner.text);
    }

    const ok = await this.confirmDialog?.(
      t(
        `确认向 ST1000 NTN 模组烧录已校验缓存？\n` +
        `目标版本：${this.ntnOtaPkg?.version || this.pendingNtnOtaVerify?.expectedVersion || "恢复安装"}\n` +
        `烧录期间请保持终端供电稳定；一旦开始安装，蓝牙断连不会中止设备端烧录。`
      )
    );
    if (!ok) return null;

    await this.ensureMode0ForNtnOta();
    const currentUid = await queryDeviceUidViaLegacyAt(this.spp);
    if (!currentUid) {
      throw new Error("未能读取到设备合法 24 位非零 UID，已阻止发起 NTN 安装");
    }
    if (this.pendingNtnOtaVerify?.expectedUid && this.pendingNtnOtaVerify.expectedUid !== currentUid) {
      throw new Error(
        `当前连接设备 UID (${currentUid}) 与缓存阶段目标板 (${this.pendingNtnOtaVerify.expectedUid}) 不一致，已阻止安装`
      );
    }
    this.pendingNtnOtaVerify = {
      expectedUid: currentUid,
      expectedVersion: this.pendingNtnOtaVerify?.expectedVersion || this.ntnOtaPkg?.version || "",
      requireVersion: this.pendingNtnOtaVerify?.requireVersion ?? Boolean(this.ntnOtaPkg ? (this.ntnOtaPkg.baseProfile & 0x03) !== 0 : true),
      installRequested: false
    };

    this.ntnOtaBusy = true;
    this.ntnOtaInstalling = true;
    let session = this.ntnOtaSession || new BtNtnOtaSession(this.spp);
    this.ntnOtaSession = session;
    this.syncControls();
    this.renderNtnOtaPanel();

    const onStage = (stage, message) => {
      this.ntnOtaBanner = { kind: "info", text: message };
      this.appendBtLog(`[NTN-OTA:${stage}] ${message}`);
      this.renderNtnOtaPanel();
    };
    const onProgress = st => {
      this.ntnOtaStatus = st;
      this.ntnOtaProgress = { done: st.done, total: st.total };
      this.renderNtnOtaPanel();
    };

    let installAcked = false;
    let sessionRefreshed = false;
    const refreshSessionForReadyCache = async () => {
      onStage("reuse", "READY 会话已接近或超过 60 秒空闲上限，正在通过 REUSE_CACHE 自动续期并复检 NOR 缓存…");
      const freshSession = new BtNtnOtaSession(this.spp, {
        pollIntervalMs: session.pollIntervalMs,
        sleepFn: session.sleepFn,
        requestTimeoutMs: session.requestTimeoutMs
      });
      const res = await freshSession.reuseCacheOnly(this.ntnOtaPkg, { onStage, onProgress });
      this.ntnOtaSession = freshSession;
      this.ntnOtaStatus = res.status;
      this.ntnOtaReadyAt = Date.now();
      session = freshSession;
      sessionRefreshed = true;
    };

    try {
      /* Refresh session right after operator confirmation (not only before dialog) so reading
       * the prompt for >45s never triggers MCU BT_SESSION_MS (60s) UPG_BUSY expiry. */
      if (this.ntnOtaReadyForInstall && !recoverable && canReuseCache &&
          this.ntnOtaReadyAt > 0 && (Date.now() - this.ntnOtaReadyAt) >= 45000) {
        await refreshSessionForReadyCache();
      }
      const installOpts = {
        onInstallSent: () => {
          if (this.pendingNtnOtaVerify) {
            this.pendingNtnOtaVerify.installRequested = true;
          }
        },
        onInstallAcked: () => {
          installAcked = true;
        },
        onStage,
        onProgress
      };
      let finalStatus;
      try {
        finalStatus = await session.install(installOpts);
      } catch (err) {
        const isIdleBusyReject = !installAcked &&
          !sessionRefreshed &&
          !recoverable &&
          canReuseCache &&
          err?.code === 2 &&
          err?.status?.type === 0x81;
        if (!isIdleBusyReject) throw err;
        /* Only refresh when the device explicitly confirms idle READY (!busy);
         * preserve the original UPG_BUSY=2 error for any real conflict. */
        try {
          if (this.pendingNtnOtaVerify) this.pendingNtnOtaVerify.installRequested = false;
          await refreshSessionForReadyCache();
        } catch {
          throw err;
        }
        finalStatus = await session.install(installOpts);
      }
      this.ntnOtaStatus = finalStatus;
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
      this.ntnOtaInstalling = false;
      this.ntnOtaBanner = { kind: "info", text: "NTN 模组烧录返回 COMPLETE，正在核验同板 UID、AT+CGMR 与 MCU 本地通信…" };
      this.renderNtnOtaPanel();
      const verify = await verifyBtNtnAfterInstall({
        spp: this.spp,
        expectedUid: this.pendingNtnOtaVerify?.expectedUid || "",
        expectedVersion: this.pendingNtnOtaVerify?.expectedVersion || this.ntnOtaPkg?.version || "",
        requireVersion: this.pendingNtnOtaVerify?.requireVersion ?? true,
        ntnStatus: finalStatus,
        installRequested: true
      });
      if (verify.ok) {
        this.pendingNtnOtaVerify = null;
      }
      this.ntnOtaBanner = {
        kind: verify.ok ? "ok" : (verify.insufficientConditions ? "warn" : "error"),
        text: verify.ok
          ? verify.reason
          : `NTN 安装结束但核验未通过：${verify.reason}`
      };
      this.appendBtLog(`[NTN-OTA] INSTALL COMPLETE verify=${verify.ok} uid=${verify.actualUid} ver="${verify.actualVersion}"`);
      return { finalStatus, verify };
    } catch (err) {
      /* Only clear installRequested when the device explicitly rejected NUPG_INSTALL with NUPG_ERROR (0x81);
       * transport timeouts (e.g. NTN_OTA_TIMEOUT), disconnects, or link errors keep installRequested=true. */
      if (!installAcked && err?.status?.type === 0x81 && this.pendingNtnOtaVerify) {
        this.pendingNtnOtaVerify.installRequested = false;
      }
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
      this.ntnOtaBanner = { kind: "error", text: String(err?.message ?? err) };
      throw err;
    } finally {
      this.ntnOtaBusy = false;
      this.ntnOtaInstalling = false;
      this.renderNtnOtaPanel();
      this.syncControls();
    }
  }

  async abortBluetoothNtnOta() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (this.ntnOtaInstalling || this.ntnOtaStatus?.busy) {
      throw new Error("设备当前处于后台校验/烧录阶段，禁止中途取消安装");
    }
    if (this.ntnOtaBusy) {
      this.ntnOtaAbortRequested = true;
      this.ntnOtaBanner = { kind: "warn", text: "已请求中止 NTN 固件上传，等待当前块应答后发送 ABORT…" };
      this.renderNtnOtaPanel();
      return null;
    }
    const session = this.ntnOtaSession || new BtNtnOtaSession(this.spp);
    if (session.sequence === 0) {
      const helloSt = await session.helloStatus();
      this.ntnOtaSession = session;
      this.ntnOtaStatus = helloSt;
      if (helloSt.busy) {
        this.renderNtnOtaPanel();
        this.syncControls();
        throw new Error(`设备正在执行后台任务（${formatNupgPhase(helloSt.phase)}），禁止中止`);
      }
    }
    try {
      const st = await session.abort();
      this.ntnOtaStatus = st;
      this.ntnOtaSession = null;
      this.ntnOtaReadyForInstall = false;
      this.ntnOtaReadyAt = 0;
      this.ntnOtaBanner = { kind: "ok", text: "已向设备发送 NUPG ABORT 并关闭上传会话。" };
      this.renderNtnOtaPanel();
      this.syncControls();
      return st;
    } catch (err) {
      if (err?.status) {
        this.ntnOtaStatus = err.status;
      }
      this.ntnOtaBanner = { kind: "error", text: `中止请求被设备拒绝：${String(err?.message ?? err)}` };
      this.renderNtnOtaPanel();
      this.syncControls();
      throw err;
    }
  }

  async verifyBluetoothNtnVersion() {
    if (!this.spp.isConnected()) throw new Error("请先连接蓝牙终端再核验 NTN 模组版本");
    /* Always query LIVE device NUPG status on manual verify; never trust a historical COMPLETE cache. */
    let liveStatus = null;
    if (this.mcuCap?.bt_ntn_ota) {
      try {
        liveStatus = await this.refreshNtnOtaStatus();
      } catch (err) {
        this.ntnOtaStatus = null;
        const reason = `无法获取设备当前 NTN 升级状态（状态未知），不能判定本次升级成功：${String(err?.message ?? err)}`;
        this.ntnOtaBanner = { kind: "error", text: reason };
        this.appendBtLog(`[NTN-OTA] VERIFY status_unknown err=${String(err?.message ?? err)}`);
        this.renderNtnOtaPanel();
        this.syncControls();
        return {
          ok: false,
          localAtOk: false,
          actualUid: "",
          actualVersion: "",
          statusUnknown: true,
          insufficientConditions: true,
          notCompleted: true,
          reason
        };
      }
    }
    const res = await verifyBtNtnAfterInstall({
      spp: this.spp,
      expectedUid: this.pendingNtnOtaVerify?.expectedUid || "",
      expectedVersion: this.pendingNtnOtaVerify?.expectedVersion || this.ntnOtaPkg?.version || "",
      requireVersion: this.pendingNtnOtaVerify?.requireVersion ?? Boolean(this.ntnOtaPkg ? (this.ntnOtaPkg.baseProfile & 0x03) !== 0 : true),
      ntnStatus: liveStatus,
      installRequested: Boolean(this.pendingNtnOtaVerify?.installRequested)
    });
    if (res.ok) {
      this.pendingNtnOtaVerify = null;
    }
    this.ntnOtaBanner = {
      kind: res.ok ? "ok" : (res.insufficientConditions ? "warn" : "error"),
      text: res.reason
    };
    this.appendBtLog(`[NTN-OTA] VERIFY ok=${res.ok} localAt=${res.localAtOk} uid=${res.actualUid} ver="${res.actualVersion}"`);
    this.renderNtnOtaPanel();
    this.syncControls();
    return res;
  }

  async switchDataSource(target) {
    const normalized = String(target ?? "").trim().toUpperCase();
    if (normalized !== "RS232" && normalized !== "SPP") {
      throw new Error(`不支持的数传输入源：${target}`);
    }
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_data_src) throw new Error("当前设备固件不支持模式 1 蓝牙数传切源");
    if (this.dataSrcBusy || this.rawSendBusy) throw new Error("蓝牙数传状态操作进行中，请稍候");

    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    this.dataSrcBusy = true;
    // Invalidate previous confirmed source BEFORE writing so failed readback can NEVER reuse stale state.
    this.lastKnownDataSrcState = this.dataSrcState ?? this.lastKnownDataSrcState;
    this.dataSrcState = null;
    this.dataSrcUnconfirmed = true;
    this.rawSendStatus = { kind: "info", text: `正在切换业务数传输入源至 ${normalized} (RAM) 并回读核验…` };
    this.renderRawDataPanel();
    this.syncControls();

    try {
      const cmd = `AT+MCUDATASRC=${normalized},RAM`;
      const reply = await this.spp.sendLocal(cmd, { timeoutMs: 7000 });
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
      const writeOk = hasCtrl2LocalOk(reply);
      // Always perform a fresh AT+MCUDATASRC? readback; ONLY a real OK + valid parse confirms state.
      let freshState = null;
      let readErr = null;
      try {
        const srcText = await this.spp.sendLocal("AT+MCUDATASRC?", { timeoutMs: 7000 });
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
        if (hasCtrl2LocalOk(srcText)) {
          freshState = parseMcuDataSrc(extractPrefixedJson(srcText, "+MCUDATASRC:"));
        } else {
          readErr = new Error(`AT+MCUDATASRC? 回读未返回 OK：${String(srcText ?? "").trim()}`);
        }
      } catch (err) {
        readErr = err;
      }
      if (freshState) {
        this.dataSrcState = freshState;
        this.lastKnownDataSrcState = freshState;
        this.dataSrcUnconfirmed = false;
      } else {
        this.dataSrcState = null;
        this.dataSrcUnconfirmed = true;
      }
      if (!writeOk) {
        const m = /\+MCUERROR:(\d+)/.exec(String(reply ?? ""));
        const errHint = m ? formatRawDataAckError(Number(m[1])) : String(reply ?? "").trim();
        this.rawSendStatus = { kind: "error", text: `切换至 ${normalized} 被设备拒绝：${errHint}` };
        throw new Error(this.rawSendStatus.text);
      }
      if (readErr || !freshState) {
        this.rawSendStatus = {
          kind: "warn",
          text: `切源写入已应答，但回读确认失败（待重新确认），已锁定发送，请刷新数传状态核对：${String(readErr?.message ?? "未获取到有效状态")}`
        };
        throw new Error(this.rawSendStatus.text);
      }
      if (freshState.effective !== normalized) {
        this.rawSendStatus = {
          kind: "error",
          text: `切源回读不一致：期望 ${normalized}，设备当前有效来源为 ${freshState.effective}`
        };
        throw new Error(this.rawSendStatus.text);
      }
      this.rawSendStatus = {
        kind: "ok",
        text: `已切换并回读确认：当前有效数传来源 = ${freshState.effective} (仅本次上电 RAM 生效，重启恢复 RS232)`
      };
      return freshState;
    } finally {
      this.dataSrcBusy = false;
      this.renderRawDataPanel();
      this.syncControls();
    }
  }

  async sendBluetoothRawData() {
    if (!this.spp.isConnected()) throw new Error("蓝牙 SPP 尚未连接");
    if (!this.mcuCap?.bt_data_src) throw new Error("当前设备固件不支持模式 1 蓝牙数传");
    const modeVal = this.lastSettingsView?.rendered?.effectiveMode;
    if (modeVal !== undefined && modeVal !== 1) {
      throw new Error("当前非模式 1 数据终端模式，禁止发送蓝牙业务数据");
    }
    if (this.dataSrcBusy || this.dataSrcUnconfirmed || !this.dataSrcState || this.dataSrcState.effective !== "SPP" || !this.dataSrcState.btTxReady) {
      throw new Error("当前数传来源未确认或非 SPP 就绪态，请先切换至蓝牙 SPP 数传并刷新状态");
    }
    if (this.rawSendBusy || this.spp.pendingRaw) {
      throw new Error("上一包蓝牙业务数据仍在等待设备回执，单包在途期间禁止重复发送");
    }

    const format = this.byId("btRawFormatSelect")?.value === "hex" ? "hex" : "text";
    const rawInput = String(this.byId("btRawPayloadInput")?.value ?? "");
    const payloadBytes = encodeRawDataInput(rawInput, format);

    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    this.rawSendBusy = true;
    this.rawSendStatus = { kind: "info", text: `正在发送 ${payloadBytes.length} 字节业务数据，等待设备 CTRL2 0x0A 入队回执（最长 7 秒）…` };
    this.renderRawDataPanel();
    this.syncControls();

    try {
      const ack = await this.spp.sendRawData(payloadBytes, { timeoutMs: SPP_RAW_TIMEOUT_MS });
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
      if (ack.ok) {
        this.rawSendStatus = {
          kind: "ok",
          text: `入队成功：设备已接收 ${ack.acceptedLen} 字节 (#${ack.requestId}，HEX=${bytesToHex(payloadBytes).slice(0, 47)}${payloadBytes.length > 16 ? "…" : ""})`
        };
      } else if (ack.abnormal || ack.unknownResult) {
        this.rawSendStatus = {
          kind: "warn",
          text: `结果未知：收到异常入队回执（发送 ${ack.sentLen} B，status=${ack.status}, error=${ack.error}, accepted=${ack.acceptedLen} B），请刷新数传状态核对，系统已禁止自动重发。`
        };
      } else {
        this.rawSendStatus = {
          kind: "error",
          text: `发送失败：${formatRawDataAckError(ack.error)} (status=${ack.status}, error=${ack.error}, accepted=${ack.acceptedLen})`
        };
      }
      this.renderRawDataPanel();
      return ack;
    } catch (err) {
      if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
        if (err?.code === "RAW_DATA_TIMEOUT_UNKNOWN" || err?.unknownResult) {
          this.rawSendStatus = {
            kind: "warn",
            text: err?.code === "RAW_DATA_TIMEOUT_UNKNOWN"
              ? "结果未知：7 秒内未收到设备入队回执，请刷新数传状态核对队列与计数器，系统已禁止自动重发。"
              : `结果未知：收到不完整或非法回执（${String(err?.message ?? err)}），请刷新数传状态核对，系统已禁止自动重发。`
          };
        } else {
          this.rawSendStatus = {
            kind: "error",
            text: `发送失败：${String(err?.message ?? err)}`
          };
        }
        this.renderRawDataPanel();
      }
      throw err;
    } finally {
      this.rawSendBusy = false;
      this.renderRawDataPanel();
      this.syncControls();
    }
  }

  renderMcuVersion(ver) {
    if (!ver) return;
    const fwEl = this.byId("btMcuFwVal");
    const buildEl = this.byId("btMcuBuildVal");
    if (fwEl) fwEl.textContent = `${ver.fw ?? "—"} (CTRL v${ver.ctrl ?? "?"})`;
    if (buildEl) buildEl.textContent = `${ver.hw ?? "—"} · ${ver.build ?? "—"}`;
  }

  renderRuntimeStatDisplay(stat) {
    if (!stat) return;
    const el = this.byId("btRuntimeStatVal");
    if (el) {
      el.textContent = t(`模式 ${stat.mode} · 注册 ${stat.registered} · 待发队列 RAM=${stat.ram_blocks}/Flash=${stat.flash_pending}`);
    }
  }

  renderLocalManualReply() {
    const localReplyEl = this.byId("btLocalReplyBox");
    if (!localReplyEl) return;
    const st = this.b8LocalState ?? { kind: "idle", raw: "", errorMessage: "" };
    if (st.kind === "waiting") {
      localReplyEl.textContent = t("正在等待 MCU 本地响应…");
    } else if (st.kind === "done") {
      localReplyEl.textContent = st.raw || t("(空响应)");
    } else if (st.kind === "error") {
      localReplyEl.textContent = `${t("MCU 命令请求失败")}: ${st.errorMessage}`;
    } else {
      localReplyEl.textContent = t("等待发送 MCU 本地指令…");
    }
  }

  renderNtnManualState() {
    const replyEl = this.byId("btNtnReplyBox");
    if (!replyEl) return;
    const st = this.b8NtnState ?? { kind: "idle", raw: "", result: null, errorMessage: "" };
    if (st.kind === "waiting") {
      replyEl.textContent = t("正在等待 NTN 模组响应…");
    } else if (st.kind === "partial") {
      replyEl.textContent = st.raw
        ? `${t("正在接收 NTN 模组分段响应…")}\n${st.raw}`
        : t("正在等待 NTN 模组响应…");
    } else if (st.kind === "done" && st.result) {
      this.renderNtnManualReply(st.result);
    } else if (st.kind === "error") {
      replyEl.textContent = `${t("NTN 命令请求失败")}: ${st.errorMessage}${st.raw ? `\n${st.raw}` : ""}`;
    } else {
      replyEl.textContent = t("等待发送 NTN 模组指令…");
    }
  }

  renderNtnManualReply(result) {
    if (!result) return;
    const replyEl = this.byId("btNtnReplyBox");
    const header = result.ok
      ? t("NTN 命令执行成功")
      : t(result.error === 1 ? "NTN 命令格式错误 (error=1)"
        : result.error === 6 ? "NTN 通道忙 (error=6)"
          : result.error === 12 ? "NTN 模组响应超时 (error=12)"
            : `NTN 模组错误 (error=${result.error})`);
    if (replyEl) {
      replyEl.textContent = `${header}\n${String(result.fragments ?? "").trim()}`.trim();
    }
  }

  renderIdentityDisplay(ident) {
    if (!ident) return;
    const detail = this.byId("btNameDetailVal");
    const existing = detail?.dataset?.nameLine ?? "";
    const idLine = t(`终端 SN: ${ident.terminal_sn || "—"} | 模组 SN: ${ident.modem_sn || "—"} | IMEI: ${ident.imei || "—"}${ident.mcu_uid ? ` | UID: ${ident.mcu_uid}` : ""}`);
    if (detail) {
      if (detail.dataset) detail.dataset.identLine = idLine;
      detail.textContent = [existing, idLine].filter(Boolean).join("\n");
    }
  }

  renderIdentityData(ident) {
    if (!ident) return;
    this.lastIdentityData = ident;
    const mac = normalizeMac(ident.mac);
    if (mac && this.spp.isConnected()) {
      this.currentSppMac = mac;
    }
    this.renderIdentityDisplay(ident);
  }

  consumeBtNameReply(text, commandLabel = "AT+MCUBTNAME") {
    if (!hasCtrl2LocalOk(text)) {
      this.namePollActive = false;
      const stateEl = this.byId("btNameStateVal");
      if (stateEl) stateEl.textContent = `${commandLabel} 请求失败`;
      throw new Error(`${commandLabel} 返回错误：${String(text ?? "").trim()}`);
    }
    const data = extractPrefixedJson(text, "+MCUBTNAME:");
    const mac = normalizeMac(data.mac);
    if (mac && this.spp.isConnected()) {
      this.currentSppMac = mac;
    }
    const state = String(data.state ?? "");
    this.namePollActive = !(state === "APPLIED" || state === "SAVE_FAILED" || state === "INVALID_NAME");
    this.lastNameQueryMs = Date.now();

    this.lastBtNameData = data;
    this.renderBtNameDisplay(data);
    if (state === "SAVE_FAILED" || state === "INVALID_NAME") {
      throw new Error(`蓝牙名称未生效 (${state}, error=${data.last_error ?? "?"})`);
    }
  }

  renderBtNameDisplay(data) {
    if (!data) return;
    const state = String(data.state ?? "");
    const stateEl = this.byId("btNameStateVal");
    if (stateEl) {
      stateEl.textContent = `${data.mode} · ${data.source} · ${state}${state === "DEFERRED" ? t("（已写入蓝牙 VM，断开蓝牙连接后自动生效）") : ""}`;
    }
    const nameLine = t(`期望名称: ${data.desired} | 当前生效: ${data.applied} | MAC: ${data.mac || "—"} | 错误码: ${data.last_error}`);
    const detail = this.byId("btNameDetailVal");
    if (detail) {
      if (detail.dataset) detail.dataset.nameLine = nameLine;
      detail.textContent = [nameLine, detail.dataset?.identLine ?? ""].filter(Boolean).join("\n");
    }
  }

  async queryBtNameOnly() {
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    try {
      this.lastNameQueryMs = Date.now();
      const text = await this.spp.sendLocal("AT+MCUBTNAME?");
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      this.consumeBtNameReply(text, "AT+MCUBTNAME?");
    } catch {
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      this.namePollActive = false;
      const stateEl = this.byId("btNameStateVal");
      if (stateEl) stateEl.textContent = t("蓝牙名称状态读取失败");
    }
  }

  async queryBtNameAndIdentity() {
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    await this.queryBtNameOnly();
    if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
    const idText = await this.spp.sendLocal("AT+MCUBTIDENT?");
    if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
    if (hasCtrl2LocalOk(idText) && idText.includes("+MCUBTIDENT:")) {
      this.renderIdentityData(extractPrefixedJson(idText, "+MCUBTIDENT:"));
    }
  }

  async runTerminalSelfTest() {
    if (this.selfTestBusy) return;
    this.selfTestBusy = true;
    const outEl = this.byId("btSelfTestResult");
    if (outEl) outEl.textContent = t("正在执行终端设备自检…");
    this.syncControls();
    try {
      const sessionEpoch = this.spp.epoch;
      const text = await this.spp.sendLocal("AT+MCUSELFTEST?", { timeoutMs: 7000 });
      if (!this.spp.isConnected() || this.spp.epoch !== sessionEpoch || !hasCtrl2LocalOk(text)) {
        throw new Error("incomplete");
      }
      const data = extractPrefixedJson(text, "+MCUSELFTEST:");
      if (typeof data.nor_ready !== "boolean" || typeof data.queue_ready !== "boolean") {
        throw new Error("incomplete");
      }
      const pass = data.nor_ready && data.queue_ready;
      const activeMac = this.spp.isConnected() && this.spp.epoch === sessionEpoch
        ? (this.currentSppMac || "")
        : "";
      this.lastSelfTestState = { status: "done", data, pass, activeMac };
      this.renderSelfTestDisplay();
    } catch {
      this.lastSelfTestState = { status: "error" };
      this.renderSelfTestDisplay();
    } finally {
      this.selfTestBusy = false;
      this.syncControls();
    }
  }

  renderSelfTestDisplay() {
    const outEl = this.byId("btSelfTestResult");
    const st = this.lastSelfTestState;
    if (!outEl || !st) return;
    if (st.status === "error") {
      outEl.textContent = t("终端自检未完成，请确认蓝牙连接与固件支持");
      return;
    }
    const { data, pass, activeMac } = st;
    const macLabel = activeMac || t("未上报");
    const lines = [
      t(`总体结论：${pass ? "存储与核心检查通过" : "检测到终端存储异常"} (关联设备 MAC: ${macLabel})`),
      `• ${t("外置 NOR Flash")}：${t(data.nor_ready ? "可用" : "初始化或分区异常")}`,
      `• ${t("离线续传队列")}：${t(data.queue_ready ? "可用" : "不可用")}`,
      `• ${t("参数持久化")}：${t(data.config_saved ? "已加载保存配置" : "使用默认配置")}`,
      `• ${t("GNSS 定位")}：${t(data.gnss_valid ? "定位有效" : "未定位")}`,
      `• ${t("卫星网络注册")}：${t(modemRegistrationLabel(Number(data.registered)))}`
    ];
    if (data.sn) lines.push(`• ${t("终端 SN")}：${data.sn}`);
    if (Number.isInteger(data.ntn_error) && data.ntn_error !== 0) {
      lines.push(`• ${t("NTN 最近错误码")}：${data.ntn_error}`);
    }
    outEl.textContent = lines.join("\n");
  }

  async refreshGnssAndTime() {
    if (this.gnssBusy || !this.spp.isConnected()) return;
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    const txId = ++this.gnssTxCounter;
    this.gnssBusy = true;
    this.gnssBusyOwner = txId;
    this.lastGnssRefreshMs = Date.now();
    this.renderGnss();
    try {
      try {
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
        const gnssText = await this.spp.sendLocal("AT+MCUGNSS?", { timeoutMs: 7000 });
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
        if (!hasCtrl2LocalOk(gnssText)) throw new Error("GNSS query not OK");
        const now = Date.now();
        this.gnssReading = parseGnssReading(extractPrefixedLine(gnssText, "+MCUGNSS:"), now);
        this.gnssUpdatedWallMs = now;
        this.gnssFailed = false;
      } catch {
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
        this.gnssReading = null;
        this.gnssFailed = true;
      }
      if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
        await this.queryTimeOnly(sessionToken, sessionEpoch);
      }
    } finally {
      if (this.gnssBusyOwner === txId) {
        this.gnssBusy = false;
        this.gnssBusyOwner = 0;
        this.lastGnssRefreshMs = Date.now();
        this.renderGnss();
      }
    }
  }

  async queryTimeOnly(sessionToken = this.sppSessionToken, sessionEpoch = this.spp.epoch) {
    if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
    try {
      const timeText = await this.spp.sendLocal("AT+MCUTIME?", { timeoutMs: 7000 });
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      if (!hasCtrl2LocalOk(timeText)) throw new Error("TIME query not OK");
      this.timeReading = parseTimeReading(extractPrefixedLine(timeText, "+MCUTIME:"), Date.now());
      this.timeFailed = false;
    } catch {
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      this.timeReading = null;
      this.timeFailed = true;
    }
    this.renderGnss();
  }

  renderGnss(nowMs = Date.now()) {
    const connected = this.spp.isConnected();
    const reading = connected ? this.gnssReading : null;
    const time = connected ? this.timeReading : null;
    const fresh = Boolean(reading && reading.isFresh(nowMs));

    let statusText = t("尚未查询");
    if (!connected) statusText = t("蓝牙未连接");
    else if (this.gnssBusy) statusText = t("正在查询…");
    else if (this.gnssFailed) statusText = t("定位查询失败");
    else if (reading) {
      if (!reading.configured) statusText = t("GNSS 未配置");
      else if (!reading.reportedValid) statusText = t("未定位");
      else if (!reading.hasCoordinates()) statusText = t("定位数据异常");
      else statusText = t(fresh ? "定位有效" : "数据陈旧 (>5s)");
    }

    const set = (id, val) => {
      const el = this.byId(id);
      if (el) el.textContent = val;
    };

    set("btGnssStatusVal", statusText);
    set("btGnssCoordVal", fresh ? `${reading.latitudeText()}, ${reading.longitudeText()}` : "—, —");
    set(
      "btGnssSatsVal",
      reading
        ? `${reading.satellites >= 0 ? reading.satellites : "—"} / ${t("质量")} ${reading.fixQuality >= 0 ? reading.fixQuality : "—"}`
        : "—"
    );
    set("btGnssConstelVal", reading ? reading.constellations : "—");
    set(
      "btGnssMotionVal",
      `${fresh && reading.altitudeValid && reading.altitudeMm !== null ? `${reading.altitudeText()} m` : "—"} / ` +
      `${fresh && reading.speedCmS !== null && reading.speedCmS >= 0 ? `${reading.speedText()} m/s` : "—"}`
    );

    let utcText = t("时间未知");
    if (connected && this.timeFailed) utcText = t("时间查询失败");
    else if (time) {
      if (!time.valid) utcText = t("时间无效");
      else utcText = time.isFresh(nowMs) ? `${time.utc} (${time.source})` : `${t("数据陈旧")} (${time.utc})`;
    }
    set("btGnssUtcVal", utcText);
    set(
      "btGnssAgeVal",
      `${reading ? formatAgeSec(reading.currentAge(nowMs)) : "—"} / ${time ? formatAgeSec(time.currentAge(nowMs)) : "—"}`
    );
    set("btGnssUpdatedVal", connected && this.gnssUpdatedWallMs ? formatClock(this.gnssUpdatedWallMs) : "—");
  }

  renderModemStatus() {
    const connected = this.spp.isConnected();
    const renderOne = (elId, state, unknownKey) => {
      const el = this.byId(elId);
      if (!el) return;
      const st = connected ? (state ?? { kind: "idle" }) : { kind: "disconnected" };
      if (st.kind === "querying") {
        el.textContent = t("正在查询…");
      } else if (st.kind === "ok") {
        el.textContent = `${t(st.labelKey)} (${st.clock})`;
      } else if (st.kind === "error") {
        el.textContent = t(st.code === 12 ? "查询超时" : st.code === 6 ? "模组通道忙" : "模组返回错误");
      } else if (st.kind === "exception") {
        el.textContent = t(st.isTimeout ? "查询超时" : "查询失败");
      } else {
        el.textContent = t(unknownKey);
      }
    };
    renderOne("btNetStatusVal", this.b6NetState, "网络状态未知");
    renderOne("btSimStatusVal", this.b6SimState, "SIM状态未知");
  }

  async queryModemStatus(isSim = false) {
    if (this.modemBusy || this.spp.pendingNtn || this.settingsBusy || this.isBleSessionBusy()) {
      throw new Error("通道忙，请等待当前事务完成后查询");
    }
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    const txId = ++this.modemTxCounter;
    this.modemBusy = true;
    this.modemBusyOwner = txId;
    this.lastModemQueryMs = Date.now();
    const setState = st => {
      if (isSim) this.b6SimState = st;
      else this.b6NetState = st;
      this.renderModemStatus();
    };
    setState({ kind: "querying" });
    this.syncControls();

    try {
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      const res = await this.spp.sendNtn(isSim ? "AT+CPIN?" : "AT+CEREG?");
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return;
      if (!res.ok) {
        setState({ kind: "error", code: res.error });
        return;
      }
      const labelKey = isSim
        ? modemSimLabel(parseModemSim(res.fragments))
        : modemRegistrationLabel(parseModemRegistration(res.fragments));
      setState({ kind: "ok", labelKey, clock: formatClock() });
    } catch (error) {
      if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
        setState({ kind: "exception", isTimeout: /超时|timeout/i.test(String(error?.message)) });
      }
      throw error;
    } finally {
      if (this.modemBusyOwner === txId) {
        this.modemBusy = false;
        this.modemBusyOwner = 0;
        this.lastModemQueryMs = Date.now();
        this.syncControls();
      }
    }
  }

  async querySettingsSnapshot(sessionToken = this.sppSessionToken, sessionEpoch = this.spp.epoch) {
    let modeObj = null;
    let hostObj = null;
    let portObj = null;
    let baudObj = null;

    for (const readCmd of SETTINGS_READ_SEQ) {
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
      const reply = await this.spp.sendLocal(readCmd);
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
      if (!hasCtrl2LocalOk(reply)) {
        throw new Error(`${readCmd} 回读未返回完整 OK：${String(reply ?? "").trim()}`);
      }
      if (readCmd === "AT+MCUMODE?") modeObj = extractPrefixedJson(reply, "+MCUMODE:");
      else if (readCmd === "AT+MCUHOST?") hostObj = extractPrefixedJson(reply, "+MCUHOST:");
      else if (readCmd === "AT+MCUPORT?") portObj = extractPrefixedJson(reply, "+MCUPORT:");
      else if (readCmd === "AT+MCURS232?") baudObj = extractPrefixedJson(reply, "+MCURS232:");
    }
    return { modeObj, hostObj, portObj, baudObj };
  }

  validateSettingsSnapshot(snapshot) {
    const missing = [];
    const modeObj = snapshot?.modeObj;
    const hostObj = snapshot?.hostObj;
    const portObj = snapshot?.portObj;
    const baudObj = snapshot?.baudObj;

    const effMode = modeObj && Object.prototype.hasOwnProperty.call(modeObj, "effective")
      ? parseStrictJsonInteger(modeObj.effective)
      : null;
    if (effMode !== 0 && effMode !== 1) {
      missing.push("MCUMODE.effective");
    }

    if (
      !hostObj ||
      !Object.prototype.hasOwnProperty.call(hostObj, "host") ||
      typeof hostObj.host !== "string"
    ) {
      missing.push("MCUHOST.host");
    }

    const remotePort = portObj && Object.prototype.hasOwnProperty.call(portObj, "remote")
      ? parseStrictJsonInteger(portObj.remote)
      : null;
    const localPort = portObj && Object.prototype.hasOwnProperty.call(portObj, "local")
      ? parseStrictJsonInteger(portObj.local)
      : null;
    if (
      remotePort === null ||
      remotePort < 0 ||
      remotePort > 65535 ||
      localPort === null ||
      localPort < 0 ||
      localPort > 65535
    ) {
      missing.push("MCUPORT.remote/local");
    }

    const effBaud = baudObj && Object.prototype.hasOwnProperty.call(baudObj, "effective_baud")
      ? parseStrictJsonInteger(baudObj.effective_baud)
      : null;
    if (effBaud === null || effBaud <= 0) {
      missing.push("MCURS232.effective_baud");
    }

    if (missing.length > 0) {
      const err = new Error(`设备配置回读缺少必需字段或取值非法 (${missing.join(", ")})`);
      err.errorKey = "设备配置回读缺少必需字段或取值非法";
      err.errorDetail = `(${missing.join(", ")})`;
      throw err;
    }
  }

  renderSettingsSnapshot({ modeObj, hostObj, portObj, baudObj }, overallPersistState = null, options = {}) {
    const { populateInputs = true, historical = false } = options;
    const effectiveMode = parseStrictJsonInteger(modeObj?.effective) ?? NaN;
    const savedModeParsed = parseStrictJsonInteger(modeObj?.saved);
    const hasSavedMode = savedModeParsed !== null;
    const savedMode = hasSavedMode ? savedModeParsed : NaN;
    const modePersistRaw = classifyPersistFlag(modeObj);
    const modeMismatchVolatile = hasSavedMode && Number.isInteger(savedMode) && savedMode !== effectiveMode;

    const persistState = overallPersistState ?? (
      modePersistRaw === "volatile" || modeMismatchVolatile
        ? "volatile"
        : modePersistRaw
    );

    const actualHost = String(hostObj?.host ?? "");
    const remotePort = parseStrictJsonInteger(portObj?.remote) ?? 0;
    const localPort = parseStrictJsonInteger(portObj?.local) ?? 0;
    const effectiveBaud = parseStrictJsonInteger(baudObj?.effective_baud) ?? 0;
    const savedBaudParsed = parseStrictJsonInteger(baudObj?.saved_baud);
    const hasSavedBaud = savedBaudParsed !== null && savedBaudParsed > 0;
    const savedBaud = hasSavedBaud ? savedBaudParsed : NaN;
    const histSuffix = historical ? ` (${t("历史读数")})` : "";

    this.byId("btMode0Btn")?.classList.toggle("selected", effectiveMode === 0);
    this.byId("btMode1Btn")?.classList.toggle("selected", effectiveMode === 1);
    const modeDetail = this.byId("btModeDetailVal");
    if (modeDetail) {
      const persistText = persistState === "persisted"
        ? t("已落盘")
        : persistState === "volatile"
          ? t("仅 RAM 临时生效")
          : t("未知");
      const savedModeText = Number.isInteger(savedMode) ? `${t("模式")} ${savedMode}` : t("未知");
      modeDetail.textContent = `${t("运行生效 (effective)")}: ${t("模式")} ${effectiveMode} · ${t("掉电保存 (saved)")}: ${savedModeText} · ${t("持久化 (persisted)")}: ${persistText}${histSuffix}`;
    }

    if (populateInputs) {
      const hostIn = this.byId("btHostInput");
      const remIn = this.byId("btRemotePortInput");
      const locIn = this.byId("btLocalPortInput");
      if (hostIn) hostIn.value = actualHost;
      if (remIn) remIn.value = remotePort === 0 ? "" : String(remotePort);
      if (locIn) locIn.value = String(localPort);

      const baudSel = this.byId("btBaudSelect");
      if (baudSel && effectiveBaud > 0) baudSel.value = String(effectiveBaud);
    }
    const baudCur = this.byId("btRs232CurrentVal");
    if (baudCur) {
      const savedBaudText = Number.isInteger(savedBaud) && savedBaud > 0 ? `${savedBaud} bps` : t("未知");
      baudCur.textContent = `${t(`当前 RS232 波特率：运行生效 ${effectiveBaud} bps / 掉电保存 ${savedBaudText} (${baudObj?.format ?? "8N1"})`)}${histSuffix}`;
    }

    const volBanner = this.byId("btSettingsVolatileBanner");
    if (volBanner) {
      if (persistState === "volatile") {
        volBanner.hidden = false;
        volBanner.textContent = t("注意：设备报告当前配置仅在 RAM 临时生效（persisted=false），断电重启后将恢复为 Flash 保存值！");
      } else if (persistState === "unknown") {
        volBanner.hidden = false;
        volBanner.textContent = t("提示：设备响应未携带明确的持久化布尔标志，当前 Flash 持久化状态未知。");
      } else {
        volBanner.hidden = true;
      }
    }

    return {
      effectiveMode,
      savedMode,
      actualHost,
      remotePort,
      localPort,
      effectiveBaud,
      savedBaud,
      hasSavedBaud,
      persistState
    };
  }

  renderBaudNotice() {
    const noticeEl = this.byId("btBaudWriteNotice");
    if (!noticeEl) return;
    const st = this.baudNoticeState;
    if (!st || !this.spp.isConnected()) {
      noticeEl.hidden = true;
      return;
    }
    noticeEl.hidden = false;
    if (st.kind === "flash_err") {
      noticeEl.textContent = t("RS232 波特率保存至外部 Flash 失败 (+MCUERROR:3)");
    } else if (st.kind === "volatile") {
      const savedText = st.hasSavedBaud ? `${st.savedBaud} bps` : t("未更新");
      noticeEl.textContent = `${t("注意：新波特率")} ${st.targetBaud} bps ${t("仅在当前运行期临时生效")} (${t("掉电保存值")} ${savedText})，${t("未持久化至 Flash")}`;
    } else if (st.kind === "unknown") {
      noticeEl.textContent = `${t("RS232 波特率")} ${st.targetBaud} bps ${t("已生效，Flash 持久化状态未知")}`;
    }
  }

  renderSettingsState() {
    const statusEl = this.byId("btSettingsStatusVal");
    const summaryEl = this.byId("btSettingsSummaryVal");
    const tx = this.settingsTxState ?? { kind: "disconnected", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving: false, staleSnapshot: false };
    const connected = this.spp.isConnected();

    if (!connected || tx.kind === "disconnected") {
      if (statusEl) statusEl.textContent = t("未连接");
      if (summaryEl) {
        summaryEl.textContent = t("蓝牙未连接，尚未读取终端设置。");
        summaryEl.className = "connection-message info";
      }
      const modeDetail = this.byId("btModeDetailVal");
      if (modeDetail) modeDetail.textContent = t("运行生效 (effective): — · 掉电保存 (saved): — · 持久化 (persisted): —");
      const baudCur = this.byId("btRs232CurrentVal");
      if (baudCur) baudCur.textContent = t("当前 RS232 波特率：未知");
      this.renderBaudNotice();
      return;
    }

    if (this.lastSettingsView) {
      this.renderSettingsSnapshot(this.lastSettingsView.snapshot, this.lastSettingsView.aggregatePersist, {
        populateInputs: false,
        historical: Boolean(tx.staleSnapshot)
      });
    }

    if (tx.kind === "busy") {
      if (statusEl) {
        statusEl.textContent = t(tx.isSaving ? "正在顺序写入并回读核验…" : "正在读取终端设置…");
      }
      this.renderBaudNotice();
      return;
    }

    if (tx.kind === "partial" || tx.kind === "error") {
      if (statusEl) {
        statusEl.textContent = t(tx.partialApplied ? "部分配置已生效，后续写入失败" : "配置读写或回读核验失败");
      }
      if (summaryEl) {
        const bodyText = tx.errorKey
          ? `${t(tx.errorKey)}${tx.errorDetail ? ` ${tx.errorDetail}` : ""}`
          : tx.message;
        summaryEl.textContent = `${t("设置事务失败：")}${bodyText}`;
        summaryEl.className = "connection-message error";
      }
      this.renderBaudNotice();
      return;
    }

    if (tx.kind === "ok" && this.lastSettingsView) {
      this.renderSettingsOutcome(this.lastSettingsView);
      if (tx.baudStatusKey && statusEl) {
        statusEl.textContent = t(tx.baudStatusKey);
      }
    }
    this.renderBaudNotice();
  }

  renderSettingsOutcome(viewState) {
    if (!viewState) return;
    const { rendered, aggregatePersist, isSaving } = viewState;
    const statusEl = this.byId("btSettingsStatusVal");
    const summaryEl = this.byId("btSettingsSummaryVal");
    const modeLabel = rendered.effectiveMode === 0 ? t("模式 0 (AT 透传)") : t("模式 1 (数据终端)");
    if (summaryEl) {
      summaryEl.textContent = !rendered.actualHost || rendered.remotePort === 0
        ? t(`当前为 ${modeLabel} · UDP 目标服务器尚未配置`)
        : t(`当前为 ${modeLabel} · 目标服务器 ${rendered.actualHost}:${rendered.remotePort} (本地端口 ${rendered.localPort})`);
      summaryEl.className = "connection-message ok";
    }
    if (statusEl) {
      if (!isSaving) {
        statusEl.textContent = t("已同步设备真实配置");
      } else if (aggregatePersist === "persisted") {
        statusEl.textContent = t("配置已保存并回读核验通过");
      } else if (aggregatePersist === "volatile") {
        statusEl.textContent = t("配置已临时生效（未持久化至 Flash）");
      } else {
        statusEl.textContent = t("配置已生效（持久化状态未知）");
      }
    }
  }

  async readAllTerminalSettings(expectations = null, internalOpts = null) {
    return this.writeSettingsAndVerify([], expectations, internalOpts);
  }

  async writeSettingsAndVerify(writeCommands = [], expectations = null, internalOpts = null) {
    const parentTxId = internalOpts?.parentTxId ?? 0;
    const ownsLock = parentTxId === 0;
    if (ownsLock && this.settingsBusy) throw new Error("终端设置读写正在进行中");
    const isSaving = writeCommands.length > 0 || Boolean(internalOpts?.isSaving);
    const sessionToken = internalOpts?.sessionToken ?? this.sppSessionToken;
    const sessionEpoch = internalOpts?.sessionEpoch ?? this.spp.epoch;
    const txId = ownsLock ? ++this.settingsTxCounter : parentTxId;
    if (ownsLock) {
      this.settingsBusy = true;
      this.settingsBusyOwner = txId;
    }
    this.settingsTxState = { kind: "busy", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving, staleSnapshot: false };
    this.renderSettingsState();
    this.syncControls();

    const appliedWrites = [];
    let refreshedInTx = false;

    try {
      for (let idx = 0; idx < writeCommands.length; idx += 1) {
        if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
        const writeCmd = writeCommands[idx];
        try {
          const reply = await this.spp.sendLocal(writeCmd);
          if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
          const verifiedWrite = verifyMcuLocalWriteReply(writeCmd, reply);
          appliedWrites.push(verifiedWrite);
        } catch (writeErr) {
          if (appliedWrites.length === 0) {
            // First write failed: abort immediately with ZERO subsequent writes!
            throw writeErr;
          }
          // Second/subsequent write failed after an earlier write already succeeded:
          // report partial apply AND re-read actual terminal settings so UI reflects real device state.
          let refreshedNote = "回读设备实际值失败";
          if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
            try {
              const snap = await this.querySettingsSnapshot(sessionToken, sessionEpoch);
              if (snap && this.isSppSessionValid(sessionToken, sessionEpoch)) {
                this.validateSettingsSnapshot(snap);
                const partialRendered = this.renderSettingsSnapshot(snap);
                this.lastSettingsView = { snapshot: snap, rendered: partialRendered, aggregatePersist: partialRendered.persistState, isSaving };
                refreshedInTx = true;
                refreshedNote = "已重新读取并同步设备当前实际值";
              }
            } catch {
              // Keep refreshedNote failure text if link also dropped.
            }
          }
          const partialMsg =
            `部分配置已生效：${appliedWrites.map(w => w.command).join(", ")} 已应用，但后续 ${writeCmd} 失败（${String(writeErr?.message ?? writeErr)}）；${refreshedNote}`;
          const partialErr = new Error(partialMsg);
          partialErr.partialApplied = true;
          throw partialErr;
        }
      }

      const snapshot = await this.querySettingsSnapshot(sessionToken, sessionEpoch);
      if (!snapshot || !this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
      this.validateSettingsSnapshot(snapshot);
      const { modeObj, baudObj } = snapshot;

      const states = appliedWrites.map(w => w.persistState);
      const modePersist = classifyPersistFlag(modeObj);
      const effModeParsed = parseStrictJsonInteger(modeObj?.effective);
      const savedModeParsed = parseStrictJsonInteger(modeObj?.saved);
      if (modePersist === "volatile" || (savedModeParsed !== null && savedModeParsed !== effModeParsed)) {
        states.push("volatile");
      } else if (modeObj?.saved !== undefined && savedModeParsed === null) {
        states.push("unknown");
      } else {
        states.push(modePersist);
      }

      if (expectations?.expectedEffectiveBaud !== undefined) {
        const baudPersist = classifyPersistFlag(baudObj);
        const effBaudParsed = parseStrictJsonInteger(baudObj?.effective_baud);
        const savedBaudParsed = parseStrictJsonInteger(baudObj?.saved_baud);
        const hasValidSavedBaud = savedBaudParsed !== null && savedBaudParsed > 0;
        if (baudPersist === "volatile" || (hasValidSavedBaud && savedBaudParsed !== effBaudParsed)) {
          states.push("volatile");
        } else if (!hasValidSavedBaud) {
          states.push("unknown");
        } else {
          states.push(baudPersist);
        }
      }

      let aggregatePersist = "persisted";
      if (states.includes("volatile")) {
        aggregatePersist = "volatile";
      } else if (states.includes("unknown")) {
        aggregatePersist = "unknown";
      }

      const rendered = this.renderSettingsSnapshot(snapshot, aggregatePersist, { populateInputs: true });
      // Commit the freshly-read live device snapshot BEFORE checking expectations so that a
      // readback mismatch never falls back to a stale previous snapshot on re-render.
      this.lastSettingsView = { snapshot, rendered, aggregatePersist, isSaving };
      refreshedInTx = true;

      const mismatchParts = [];
      if (expectations?.expectedMode !== undefined && expectations.expectedMode !== rendered.effectiveMode) {
        mismatchParts.push(`mode: expected ${expectations.expectedMode}, actual ${rendered.effectiveMode}`);
      }
      if (expectations?.expectedHost !== undefined && (
        expectations.expectedHost !== rendered.actualHost ||
        expectations.expectedRemote !== rendered.remotePort ||
        expectations.expectedLocal !== rendered.localPort
      )) {
        mismatchParts.push(
          `endpoint: expected ${expectations.expectedHost}:${expectations.expectedRemote}/${expectations.expectedLocal}, ` +
          `actual ${rendered.actualHost}:${rendered.remotePort}/${rendered.localPort}`
        );
      }
      if (expectations?.expectedEffectiveBaud !== undefined && expectations.expectedEffectiveBaud !== rendered.effectiveBaud) {
        mismatchParts.push(`RS232 baud: expected ${expectations.expectedEffectiveBaud} bps, actual ${rendered.effectiveBaud} bps`);
      }

      if (mismatchParts.length > 0) {
        const detail = `(${mismatchParts.join("; ")})`;
        const mismatchErr = new Error(`设备回读值与写入预期不一致，请检查终端状态 ${detail}`);
        mismatchErr.readbackMismatch = true;
        mismatchErr.errorKey = "设备回读值与写入预期不一致，请检查终端状态";
        mismatchErr.errorDetail = detail;
        throw mismatchErr;
      }

      this.settingsTxState = { kind: "ok", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving, staleSnapshot: false };
      this.renderSettingsState();
      if (expectations?.expectedMode !== undefined && this.mcuCap?.bt_data_src && this.isSppSessionValid(sessionToken, sessionEpoch)) {
        try {
          const srcText = await this.spp.sendLocal("AT+MCUDATASRC?", { timeoutMs: 4000 });
          if (this.isSppSessionValid(sessionToken, sessionEpoch) && hasCtrl2LocalOk(srcText)) {
            const parsed = parseMcuDataSrc(extractPrefixedJson(srcText, "+MCUDATASRC:"));
            this.dataSrcState = parsed;
            this.lastKnownDataSrcState = parsed;
            this.dataSrcUnconfirmed = false;
            this.renderRawDataPanel();
          }
        } catch {
          // Non-fatal refresh after mode switch.
        }
      }
      return { ...snapshot, rendered, aggregatePersist };
    } catch (error) {
      if (this.isSppSessionValid(sessionToken, sessionEpoch)) {
        this.settingsTxState = {
          kind: error?.partialApplied ? "partial" : "error",
          message: String(error?.message ?? error),
          errorKey: error?.errorKey ?? "",
          errorDetail: error?.errorDetail ?? "",
          partialApplied: Boolean(error?.partialApplied),
          isSaving,
          staleSnapshot: !refreshedInTx && Boolean(this.lastSettingsView)
        };
        this.renderSettingsState();
      }
      throw error;
    } finally {
      if (ownsLock && this.settingsBusyOwner === txId) {
        this.settingsBusy = false;
        this.settingsBusyOwner = 0;
        this.syncControls();
      }
    }
  }

  getCurrentSppIdentityForCoord() {
    const ident = this.lastIdentityData ?? this.spp.terminalIdentity ?? {};
    const rawUid = ident.mcu_uid ?? this.spp.terminalVersion?.uid ?? "";
    return {
      sessionEpoch: this.spp.isConnected() ? this.spp.epoch : 0,
      mac: normalizeMac(this.currentSppMac || ident.mac || ""),
      mcuUid: normalizeUid24(rawUid),
      imei: String(ident.imei ?? "").trim(),
      terminalSn: String(ident.terminal_sn ?? "").trim(),
      modemSn: String(ident.modem_sn ?? "").trim()
    };
  }

  async ensureSppUidForHighSpeed(sessionToken, sessionEpoch) {
    let btUid = this.getCurrentSppIdentityForCoord().mcuUid;
    if (btUid) return btUid;
    const verReply = await this.spp.sendLocal("AT+MCUVER?", { timeoutMs: 4000 });
    if (!this.isSppSessionValid(sessionToken, sessionEpoch)) {
      throw new Error("蓝牙 SPP 会话已变更或断开，已阻止写入高速波特率");
    }
    if (!hasCtrl2LocalOk(verReply)) {
      throw new Error("蓝牙 SPP 读取 AT+MCUVER? 未返回完整 OK，已阻止写入高速波特率");
    }
    const verJson = extractPrefixedJson(verReply, "+MCUVER:");
    btUid = normalizeUid24(verJson?.uid);
    if (!btUid) {
      throw new Error("当前蓝牙 SPP 会话缺少有效 24 位设备 UID，禁止写入 128000/256000 bps 高速波特率");
    }
    if (verJson && typeof verJson === "object") {
      this.spp.terminalVersion = { ...(this.spp.terminalVersion || {}), ...verJson, uid: btUid };
    }
    return btUid;
  }

  async writeRs232Baud() {
    if (this.settingsBusy) throw new Error("终端设置读写正在进行中");
    if (this.isBleSessionBusy() || this.confirmingAction || this.selfTestBusy || this.modemBusy || this.gnssBusy) {
      throw new Error("蓝牙控制台其他操作正在进行，请等待完成后再修改波特率");
    }
    const targetBaud = Number(this.byId("btBaudSelect")?.value ?? 115200);
    if (!Number.isInteger(targetBaud) || !RS232_BAUD_RATES.includes(targetBaud)) {
      throw new Error(`不支持的目标波特率：${targetBaud}`);
    }
    const sessionToken = this.sppSessionToken;
    const sessionEpoch = this.spp.epoch;
    const txId = ++this.settingsTxCounter;
    this.settingsBusy = true;
    this.settingsBusyOwner = txId;
    this.baudNoticeState = null;
    this.settingsTxState = { kind: "busy", message: "", errorKey: "", errorDetail: "", partialApplied: false, isSaving: true, staleSnapshot: false };
    this.renderSettingsState();
    this.syncControls();

    let coordinated = false;
    let coordSettled = false;
    let pinnedBtUid = "";
    const settleCoord = async payload => {
      if (!coordinated || coordSettled) return null;
      coordSettled = true;
      return this.wiredBaudCoordinator?.completeBluetoothBaudTx?.({ txId, targetBaud, ...payload }) ?? null;
    };

    try {
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;
      if (targetBaud >= 128000 && typeof this.wiredBaudCoordinator?.beginBluetoothBaudTx !== "function") {
        throw new Error("修改 128000/256000 bps 高速波特率前，必须先连接同一设备的有线串口完成 8 帧链路预检");
      }
      if (targetBaud >= 128000) {
        pinnedBtUid = await this.ensureSppUidForHighSpeed(sessionToken, sessionEpoch);
      }
      let coord = null;
      if (this.wiredBaudCoordinator?.beginBluetoothBaudTx) {
        coord = await this.wiredBaudCoordinator.beginBluetoothBaudTx({
          txId,
          targetBaud,
          btIdentity: this.getCurrentSppIdentityForCoord()
        });
        coordinated = coord?.mode === "coordinated";
        if (!this.isSppSessionValid(sessionToken, sessionEpoch) || coord?.cancelled) {
          if (coordinated) {
            coordSettled = true;
            this.wiredBaudCoordinator.abortBluetoothBaudTx?.(txId, coord?.cancelled ? "user_cancelled" : "spp_session_invalid");
          }
          if (coord?.cancelled) throw new Error("已取消蓝牙高速波特率修改，未发送永久写命令");
          return null;
        }
        if (targetBaud >= 128000) {
          const liveBt = this.getCurrentSppIdentityForCoord();
          if (liveBt.sessionEpoch !== sessionEpoch || !liveBt.mcuUid || liveBt.mcuUid !== pinnedBtUid) {
            if (coordinated) {
              coordSettled = true;
              this.wiredBaudCoordinator.abortBluetoothBaudTx?.(txId, "bt_identity_changed");
            }
            throw new Error("预检期间蓝牙设备会话或 UID 发生变化，已阻止发送永久改速命令");
          }
        }
      }

      let reply;
      let writeError = null;
      try {
        reply = await this.spp.sendLocal(`AT+MCURS232=${targetBaud}`, { timeoutMs: 9000 });
      } catch (err) {
        writeError = err;
      }

      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) {
        await settleCoord({ readbackOk: false, cancelled: true, bluetoothDisconnected: !this.spp.isConnected() });
        return null;
      }

      if (writeError) {
        if (this.spp.isConnected()) {
          // Write timed out or failed while SPP is still alive: read back actual effective_baud before deciding.
          let recoveryRead = null;
          try {
            recoveryRead = await this.readAllTerminalSettings(
              {},
              { sessionToken, sessionEpoch, parentTxId: txId, isSaving: true }
            );
          } catch {
            recoveryRead = null;
          }
          if (!this.isSppSessionValid(sessionToken, sessionEpoch)) {
            await settleCoord({ readbackOk: false, cancelled: true, bluetoothDisconnected: !this.spp.isConnected() });
            return null;
          }
          const actualBaud = recoveryRead?.rendered?.effectiveBaud ?? null;
          const actualPersist = recoveryRead?.baudObj
            ? (classifyPersistFlag(recoveryRead.baudObj) === "persisted" &&
               recoveryRead.rendered.hasSavedBaud &&
               recoveryRead.rendered.savedBaud === actualBaud
              ? true
              : classifyPersistFlag(recoveryRead.baudObj) === "volatile"
                ? false
                : null)
            : null;
          await settleCoord({
            confirmedEffectiveBaud: actualBaud,
            persisted: actualPersist,
            readbackOk: Number.isInteger(actualBaud)
          });
        } else {
          await settleCoord({ readbackOk: false, bluetoothDisconnected: true });
        }
        throw writeError;
      }

      if (!hasCtrl2LocalOk(reply) && String(reply ?? "").includes("+MCUERROR:3")) {
        this.baudNoticeState = { kind: "flash_err" };
        this.renderBaudNotice();
      }
      let writeCheck;
      try {
        writeCheck = verifyMcuLocalWriteReply(`AT+MCURS232=${targetBaud}`, reply);
      } catch (verifyErr) {
        if (this.spp.isConnected() && this.isSppSessionValid(sessionToken, sessionEpoch)) {
          let recoveryRead = null;
          try {
            recoveryRead = await this.readAllTerminalSettings(
              {},
              { sessionToken, sessionEpoch, parentTxId: txId, isSaving: true }
            );
          } catch {
            recoveryRead = null;
          }
          const actualBaud = recoveryRead?.rendered?.effectiveBaud ?? null;
          await settleCoord({
            confirmedEffectiveBaud: actualBaud,
            persisted: null,
            readbackOk: Number.isInteger(actualBaud)
          });
        } else {
          await settleCoord({ readbackOk: false, bluetoothDisconnected: !this.spp.isConnected() });
        }
        throw verifyErr;
      }

      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) {
        await settleCoord({ readbackOk: false, cancelled: true, bluetoothDisconnected: !this.spp.isConnected() });
        return null;
      }
      const prevSettingsView = this.lastSettingsView;
      let readResult;
      try {
        readResult = await this.readAllTerminalSettings(
          { expectedEffectiveBaud: targetBaud },
          { sessionToken, sessionEpoch, parentTxId: txId, isSaving: true }
        );
      } catch (readErr) {
        const freshView = this.lastSettingsView !== prevSettingsView ? this.lastSettingsView : null;
        const actualBaud = freshView?.rendered?.effectiveBaud ?? null;
        const readbackValid = Number.isInteger(actualBaud) && this.isSppSessionValid(sessionToken, sessionEpoch);
        const actualPersist = readbackValid && freshView?.snapshot?.baudObj
          ? (classifyPersistFlag(freshView.snapshot.baudObj) === "persisted" &&
             freshView.rendered.hasSavedBaud &&
             freshView.rendered.savedBaud === actualBaud
            ? true
            : classifyPersistFlag(freshView.snapshot.baudObj) === "volatile"
              ? false
              : null)
          : null;
        await settleCoord({
          confirmedEffectiveBaud: readbackValid ? actualBaud : null,
          persisted: actualPersist,
          readbackOk: readbackValid,
          bluetoothDisconnected: !this.spp.isConnected()
        });
        throw readErr;
      }
      if (!readResult || !this.isSppSessionValid(sessionToken, sessionEpoch)) {
        await settleCoord({ readbackOk: false, cancelled: true, bluetoothDisconnected: !this.spp.isConnected() });
        return null;
      }

      const { baudObj, rendered } = readResult;
      const baudReadPersist = classifyPersistFlag(baudObj);
      const savedMatchesTarget = rendered.hasSavedBaud && rendered.savedBaud === targetBaud;

      const isVolatile =
        writeCheck.persistState === "volatile" ||
        baudReadPersist === "volatile" ||
        (rendered.hasSavedBaud && rendered.savedBaud !== targetBaud);
      const isUnknownPersist =
        !isVolatile && (
          writeCheck.persistState === "unknown" ||
          baudReadPersist === "unknown" ||
          !rendered.hasSavedBaud
        );
      const persistedFlag = isVolatile ? false : isUnknownPersist ? null : Boolean(savedMatchesTarget);

      const coordResult = await settleCoord({
        confirmedEffectiveBaud: rendered.effectiveBaud,
        persisted: persistedFlag,
        readbackOk: true
      });
      if (!this.isSppSessionValid(sessionToken, sessionEpoch)) return null;

      if (isVolatile) {
        this.baudNoticeState = {
          kind: "volatile",
          targetBaud,
          hasSavedBaud: rendered.hasSavedBaud,
          savedBaud: rendered.savedBaud
        };
        this.settingsTxState = {
          ...this.settingsTxState,
          kind: "ok",
          baudStatusKey: "RS232 波特率已临时生效（未持久化至 Flash）"
        };
        this.renderSettingsState();
        return { targetBaud, persistState: "volatile", rendered, coordResult };
      }

      if (isUnknownPersist) {
        this.baudNoticeState = { kind: "unknown", targetBaud };
        this.settingsTxState = {
          ...this.settingsTxState,
          kind: "ok",
          baudStatusKey: "RS232 波特率已生效（持久化状态未知）"
        };
        this.renderSettingsState();
        return { targetBaud, persistState: "unknown", rendered, coordResult };
      }

      if (savedMatchesTarget) {
        this.settingsTxState = {
          ...this.settingsTxState,
          kind: "ok",
          baudStatusKey: "RS232 波特率已保存并回读核验通过"
        };
        this.renderSettingsState();
      }
      return { targetBaud, persistState: "persisted", rendered, coordResult };
    } catch (error) {
      if (coordinated && !coordSettled) {
        coordSettled = true;
        this.wiredBaudCoordinator?.abortBluetoothBaudTx?.(txId, String(error?.message ?? error));
      }
      if (this.isSppSessionValid(sessionToken, sessionEpoch) && this.settingsTxState?.kind !== "error" && this.settingsTxState?.kind !== "partial") {
        this.settingsTxState = {
          kind: "error",
          message: String(error?.message ?? error),
          errorKey: error?.errorKey ?? "",
          errorDetail: error?.errorDetail ?? "",
          partialApplied: false,
          isSaving: true,
          staleSnapshot: Boolean(this.lastSettingsView)
        };
        this.renderSettingsState();
      }
      throw error;
    } finally {
      if (coordinated && !coordSettled) {
        coordSettled = true;
        this.wiredBaudCoordinator?.abortBluetoothBaudTx?.(txId, "finally_cleanup");
      }
      if (this.settingsBusyOwner === txId) {
        this.settingsBusy = false;
        this.settingsBusyOwner = 0;
        this.syncControls();
      }
    }
  }

  canAutoConnectBeforeBleUpgrade() {
    return Boolean(
      this.ble?.hostBleSupported &&
      this.ble?.firmware &&
      typeof this.ble.isImporting === "function" &&
      !this.ble.isImporting() &&
      !this.ble.startingUpgrade &&
      !this.ble.updating &&
      this.ble.phase !== "awaiting_loader_gesture"
    );
  }

  async autoConnectBleTarget() {
    this.guardNoWiredConflict("蓝牙芯片连接");
    const statusEl = this.byId("btBleStatus");
    if (statusEl) {
      statusEl.textContent = t("正在自动识别并连接目标蓝牙芯片 (BLE 0xAE00)…");
    }
    if (typeof this.ble?.probeHostBleBridge === "function" && !this.ble.hostBleProbed) {
      await this.ble.probeHostBleBridge();
    }
    const isPostVerify = this.ble.phase === "awaiting_post_reboot_verify" && Boolean(this.ble.activeRound?.sdkCompleted);

    if (!isPostVerify && this.ble?.hostBleSupported) {
      if (
        this.selectedCandidateKey &&
        this.bleScanCandidates.length === 1 &&
        this.bleScanCandidates[0].candidateKey === this.selectedCandidateKey &&
        this.wiredSerialContext?.connected &&
        this.bleScanCandidates[0].isWiredMatch
      ) {
        return await this.connectSelectedCandidate(this.selectedCandidateKey);
      }
      if (this.wiredSerialContext?.connected && !this.wiredSerialContext?.mac && typeof this.queryWiredBtContext === "function") {
        try {
          await this.queryWiredBtContext();
        } catch (err) {
          this.appendBtLog(`串口蓝牙身份预读未完成：${err?.message ?? err}`);
        }
      }
      if (this.wiredSerialContext?.connected && this.wiredSerialContext?.mac) {
        const wiredMac = normalizeMac(this.wiredSerialContext.mac);
        const wiredName = this.getWiredBluetoothDisplayName() || wiredMac;
        this.confirmedTargetSelection = null;
        const info = await this.ble.selectAndConnect({
          candidate: {
            candidateKey: wiredMac,
            name: wiredName,
            classicName: wiredName,
            mac: wiredMac,
            isWiredMatch: true
          }
        });
        if (info) {
          this.confirmedTargetSelection = Object.freeze({
            mode: "auto_wired_host_ble",
            deviceId: info.deviceId,
            name: info.deviceName || wiredName,
            classicName: wiredName,
            mac: wiredMac,
            isWiredMatch: true,
            isOtherNtnDevice: false,
            wiredDisplayName: wiredName,
            confirmedAt: new Date().toISOString()
          });
          this.appendBtLog(`已通过本机 BLE 自动直连当前串口设备的蓝牙：${wiredName} (${wiredMac})`);
        }
        return info;
      }

      if (!this.wiredSerialContext?.connected && this.selectedCandidateKey) {
        this.selectedCandidateKey = "";
      }
      const evalRes = await this.scanAndMatchNearbyBle();
      const withMac = (evalRes?.annotatedCandidates ?? []).filter(c => c.mac);
      if (withMac.length === 1) {
        this.selectCandidateKey(withMac[0].candidateKey);
        return await this.connectSelectedCandidate(withMac[0].candidateKey);
      }
      if (withMac.length > 1) {
        throw new Error(`附近发现 ${withMac.length} 台 NTN 蓝牙设备，请在上方列表中勾选目标设备后点击【连接上方勾选的设备】。`);
      }
      throw new Error("本次未扫描到附近的 NTN 蓝牙广播，请确认终端已上电且蓝牙未被其他手机连接占用。");
    }

    this.confirmedTargetSelection = null;
    const info = await this.ble.selectAndConnect({
      forPostRebootVerify: isPostVerify,
      confirmAmbiguousReadback: isPostVerify ? this.buildPostRebootReadbackConfirmer() : undefined
    });
    if (info) {
      this.confirmedTargetSelection = Object.freeze({
        mode: "operator_browser_chooser",
        deviceId: info.deviceId,
        name: info.deviceName,
        mac: info.edrAddr || info.bleAddr || "",
        wiredDisplayName: this.getWiredBluetoothDisplayName(),
        confirmedAt: new Date().toISOString()
      });
    }
    return info;
  }

  syncControls() {
    const sppConn = this.spp.isConnected();
    const sppHandshaking = this.spp.handshaking;
    const bleUpdating = Boolean(this.ble.updating);
    const bleSessionBusy = this.isBleSessionBusy();
    const bleCanAbortOrDisconnect =
      (!bleUpdating && (Boolean(this.ble.gattServer) || Boolean(this.ble.protocolReady) ||
        this.ble.phase === "awaiting_loader_gesture" || this.ble.phase === "awaiting_post_reboot_verify")) ||
      this.ble.phase === "awaiting_loader_gesture";

    const setDisabled = (id, val) => {
      const el = this.byId(id);
      if (el) el.disabled = Boolean(val);
    };

    const anyOtaBusy = this.mcuOtaBusy || this.ntnOtaBusy;
    setDisabled("btBleConnectBtn", !this.ble.isSupported() || bleSessionBusy || this.confirmingAction || anyOtaBusy);
    setDisabled("btBleDisconnectBtn", !bleCanAbortOrDisconnect);
    setDisabled("btBleScanBtn", !this.ble.isSupported() || this.scanningBle || bleSessionBusy || this.confirmingAction || anyOtaBusy);
    setDisabled(
      "btBleReadWiredBtn",
      !this.wiredSerialContext?.connected || typeof this.queryWiredBtContext !== "function" || this.isWiredBusy() || this.scanningBle || bleSessionBusy || anyOtaBusy
    );
    setDisabled(
      "btBleConnectSelectedBtn",
      !this.ble.isSupported() || !this.selectedCandidateKey || this.scanningBle || bleSessionBusy || this.confirmingAction || anyOtaBusy
    );
    setDisabled("btBleFileInput", bleUpdating || this.confirmingAction || this.ble.phase === "awaiting_loader_gesture" || anyOtaBusy);
    setDisabled("btBleManifestInput", bleUpdating || this.confirmingAction || this.ble.phase === "awaiting_loader_gesture" || anyOtaBusy);
    setDisabled(
      "btBleStartBtn",
      this.confirmingAction || anyOtaBusy || (!this.ble.canStartUpgrade() && !this.canAutoConnectBeforeBleUpgrade())
    );

    const env = this.getRuntimeEnv();
    setDisabled("btSppConnectBtn", !this.spp.isSupported() || sppConn || sppHandshaking || bleSessionBusy);
    const compatBtn = this.byId("btSppCompatBtn");
    if (compatBtn) {
      compatBtn.hidden = !env.showWindowsCompatCom;
    }
    setDisabled("btSppCompatBtn", !env.showWindowsCompatCom || !this.spp.isSupported() || sppConn || sppHandshaking || bleSessionBusy);
    setDisabled("btSppCancelBtn", !sppHandshaking);
    setDisabled("btSppDisconnectBtn", !sppConn && !sppHandshaking);

    const bizLocked = !sppConn || bleSessionBusy || this.settingsBusy || this.selfTestBusy || this.dataSrcBusy || this.rawSendBusy || anyOtaBusy;
    for (const id of [
      "btVerQueryBtn",
      "btStatQueryBtn",
      "btSelfTestBtn",
      "btNameSetBtn",
      "btNameQueryBtn",
      "btNameAutoBtn",
      "btNameRefreshBtn",
      "btGnssQueryBtn",
      "btTimeQueryBtn",
      "btGnssAutoCheck",
      "btNetQueryBtn",
      "btSimQueryBtn",
      "btNetAutoCheck",
      "btMode0Btn",
      "btMode1Btn",
      "btSettingsReadBtn",
      "btSettingsSaveBtn",
      "btBaudSetBtn",
      "btSendLocalBtn",
      "btSendNtnBtn"
    ]) {
      setDisabled(id, bizLocked);
    }

    const capSupported = Boolean(this.mcuCap?.bt_data_src);
    const effMode = this.lastSettingsView?.rendered?.effectiveMode;
    const modeAllowsRaw = effMode === undefined || effMode === 1;
    const dsControlsLocked = bizLocked || !capSupported;
    setDisabled("btDataSrcRefreshBtn", bizLocked);
    setDisabled("btDataSrcRs232Btn", dsControlsLocked);
    setDisabled("btDataSrcSppBtn", dsControlsLocked || !modeAllowsRaw);
    const canSendRaw = Boolean(
      !dsControlsLocked &&
      modeAllowsRaw &&
      this.dataSrcState?.effective === "SPP" &&
      this.dataSrcState?.btTxReady === true &&
      !this.spp.pendingRaw
    );
    setDisabled("btRawSendBtn", !canSendRaw);

    const otaCapSupported = Boolean(this.mcuCap?.bt_mcu_ota);
    setDisabled("btMcuOtaFileInput", this.mcuOtaBusy || bleSessionBusy);
    setDisabled("btMcuOtaRefreshBtn", bizLocked || !otaCapSupported);
    setDisabled("btMcuOtaStartBtn", bizLocked || !otaCapSupported || !this.mcuOtaPkg);
    setDisabled(
      "btMcuOtaAbortBtn",
      !sppConn || bleSessionBusy || (!this.mcuOtaBusy && !otaCapSupported)
    );
    setDisabled(
      "btMcuOtaVerifyBtn",
      bizLocked || !this.pendingMcuOtaVerify
    );

    const ntnCapSupported = Boolean(this.mcuCap?.bt_ntn_ota);
    const ntnDeviceBusy = Boolean(this.ntnOtaStatus?.busy);
    const ntnRecoverable = Boolean(
      this.ntnOtaStatus &&
      this.ntnOtaStatus.state >= NTN_STATE.INSTALLING &&
      this.ntnOtaStatus.state <= NTN_STATE.VERIFYING &&
      !this.ntnOtaStatus.busy
    );
    setDisabled("btNtnOtaE31Input", this.ntnOtaBusy || bleSessionBusy);
    setDisabled("btNtnOtaDspInput", this.ntnOtaBusy || bleSessionBusy);
    setDisabled("btNtnOtaBootInput", this.ntnOtaBusy || bleSessionBusy);
    setDisabled("btNtnOtaNvInput", this.ntnOtaBusy || bleSessionBusy);
    setDisabled("btNtnOtaRefreshBtn", bizLocked || !ntnCapSupported);
    setDisabled("btNtnOtaStageBtn", bizLocked || !ntnCapSupported || !this.ntnOtaPkg || ntnDeviceBusy);
    setDisabled(
      "btNtnOtaInstallBtn",
      bizLocked || !ntnCapSupported || ntnDeviceBusy || (!this.ntnOtaReadyForInstall && !ntnRecoverable)
    );
    setDisabled(
      "btNtnOtaAbortBtn",
      !sppConn || bleSessionBusy || this.ntnOtaInstalling || ntnDeviceBusy || (!this.ntnOtaBusy && !ntnCapSupported)
    );
    setDisabled("btNtnOtaVerifyBtn", bizLocked);
  }
}

export function initBluetoothPage(options = {}) {
  const controller = new BluetoothPageController(options);
  return controller.mount();
}

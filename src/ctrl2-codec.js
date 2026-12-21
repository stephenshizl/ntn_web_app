// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const CTRL2_SYNC_1 = 0xaa;
export const CTRL2_SYNC_2 = 0x55;
export const CTRL2_VERSION = 0x02;
export const CTRL2_OVERHEAD = 10;
export const CTRL2_MAX_PAYLOAD = 2048;
export const CTRL2_RAW_MAX_PAYLOAD = 256;
export const CTRL2_RX_STREAM_CAP = 4096;
export const MCU_LOCAL_CMD_MAX = 383;

export const CTRL2_TYPE = Object.freeze({
  LOCAL_REQUEST: 0x01,
  LOCAL_FINAL: 0x02,
  NTN_REQUEST: 0x03,
  NTN_FRAGMENT: 0x04,
  NTN_ASYNC: 0x05,
  EVENT: 0x06,
  NTN_FINAL: 0x07,
  LOCAL_PENDING: 0x08,
  RAW_DATA_REQ: 0x09,
  RAW_DATA_ACK: 0x0a,
  OTA_REQ: 0x0b,
  OTA_RESP: 0x0c,
  NTN_OTA_REQ: 0x0d,
  NTN_OTA_RESP: 0x0e
});

export function ctrl2TypeName(type) {
  switch (type) {
    case CTRL2_TYPE.LOCAL_REQUEST: return "LOCAL_REQUEST";
    case CTRL2_TYPE.LOCAL_FINAL: return "LOCAL_FINAL";
    case CTRL2_TYPE.NTN_REQUEST: return "NTN_REQUEST";
    case CTRL2_TYPE.NTN_FRAGMENT: return "NTN_FRAGMENT";
    case CTRL2_TYPE.NTN_ASYNC: return "NTN_ASYNC";
    case CTRL2_TYPE.EVENT: return "EVENT";
    case CTRL2_TYPE.NTN_FINAL: return "NTN_FINAL";
    case CTRL2_TYPE.LOCAL_PENDING: return "LOCAL_PENDING";
    case CTRL2_TYPE.RAW_DATA_REQ: return "RAW_DATA_REQ";
    case CTRL2_TYPE.RAW_DATA_ACK: return "RAW_DATA_ACK";
    case CTRL2_TYPE.OTA_REQ: return "OTA_REQ";
    case CTRL2_TYPE.OTA_RESP: return "OTA_RESP";
    case CTRL2_TYPE.NTN_OTA_REQ: return "NTN_OTA_REQ";
    case CTRL2_TYPE.NTN_OTA_RESP: return "NTN_OTA_RESP";
    default: return `TYPE_0x${(type & 0xff).toString(16).toUpperCase().padStart(2, "0")}`;
  }
}

export function ctrl2Crc16(bytes, offset = 0, length = bytes.length - offset) {
  let crc = 0xffff;
  const end = offset + length;
  for (let i = offset; i < end; i += 1) {
    crc ^= (bytes[i] & 0xff) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  return crc;
}

export function encodeCtrl2Frame(type, requestId, payload) {
  if (!Number.isInteger(type) || type < 0 || type > 0xff) {
    throw new RangeError("CTRL2 type out of range");
  }
  if (!Number.isInteger(requestId) || requestId < 0 || requestId > 0xffff) {
    throw new RangeError("CTRL2 requestId out of range");
  }
  const body = payload == null
    ? new Uint8Array(0)
    : (payload instanceof Uint8Array ? payload : encoder.encode(String(payload)));
  if (body.length > CTRL2_MAX_PAYLOAD) {
    throw new RangeError("CTRL2 payload exceeds 2048 bytes");
  }
  const frame = new Uint8Array(CTRL2_OVERHEAD + body.length);
  frame[0] = CTRL2_SYNC_1;
  frame[1] = CTRL2_SYNC_2;
  frame[2] = CTRL2_VERSION;
  frame[3] = type;
  frame[4] = (requestId >>> 8) & 0xff;
  frame[5] = requestId & 0xff;
  frame[6] = (body.length >>> 8) & 0xff;
  frame[7] = body.length & 0xff;
  frame.set(body, 8);
  const crc = ctrl2Crc16(frame, 2, 6 + body.length);
  frame[8 + body.length] = (crc >>> 8) & 0xff;
  frame[9 + body.length] = crc & 0xff;
  return frame;
}

export class Ctrl2Decoder {
  constructor() {
    this.stream = new Uint8Array(CTRL2_RX_STREAM_CAP);
    this.streamLength = 0;
    this.crcErrors = 0;
    this.protocolErrors = 0;
    this.framesDecoded = 0;
  }

  reset() {
    this.streamLength = 0;
  }

  dropPrefix(count) {
    if (count >= this.streamLength) {
      this.streamLength = 0;
      return;
    }
    this.stream.copyWithin(0, count, this.streamLength);
    this.streamLength -= count;
  }

  feed(chunk) {
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError("Ctrl2Decoder expects Uint8Array");
    }
    const frames = [];
    let offset = 0;
    while (offset < chunk.length) {
      const space = this.stream.length - this.streamLength;
      if (space === 0) {
        this.protocolErrors += 1;
        this.dropPrefix(1);
      }
      const copyCount = Math.min(chunk.length - offset, this.stream.length - this.streamLength);
      this.stream.set(chunk.subarray(offset, offset + copyCount), this.streamLength);
      this.streamLength += copyCount;
      offset += copyCount;
      this.drainFrames(frames);
    }
    return frames;
  }

  drainFrames(frames) {
    while (this.streamLength >= 2) {
      let sync = 0;
      while (
        sync + 1 < this.streamLength &&
        (this.stream[sync] !== CTRL2_SYNC_1 || this.stream[sync + 1] !== CTRL2_SYNC_2)
      ) {
        sync += 1;
      }
      if (sync > 0) {
        this.dropPrefix(sync);
      }
      if (this.streamLength < CTRL2_OVERHEAD) {
        return;
      }
      if (this.stream[2] !== CTRL2_VERSION) {
        this.protocolErrors += 1;
        this.dropPrefix(1);
        continue;
      }
      const payloadLength = (this.stream[6] << 8) | this.stream[7];
      if (payloadLength > CTRL2_MAX_PAYLOAD) {
        this.protocolErrors += 1;
        this.dropPrefix(1);
        continue;
      }
      const frameLength = CTRL2_OVERHEAD + payloadLength;
      if (this.streamLength < frameLength) {
        return;
      }
      const expected = (this.stream[8 + payloadLength] << 8) | this.stream[9 + payloadLength];
      const actual = ctrl2Crc16(this.stream, 2, 6 + payloadLength);
      if (expected !== actual) {
        this.crcErrors += 1;
        this.dropPrefix(1);
        continue;
      }
      const type = this.stream[3];
      const requestId = (this.stream[4] << 8) | this.stream[5];
      const payload = this.stream.slice(8, 8 + payloadLength);
      this.framesDecoded += 1;
      frames.push({
        type,
        requestId,
        payload,
        text: decoder.decode(payload)
      });
      this.dropPrefix(frameLength);
    }
  }
}

export function normalizeAtCommand(input, { isLocal = false } = {}) {
  const text = input == null ? "" : String(input).trim();
  const maxLen = isLocal ? MCU_LOCAL_CMD_MAX : CTRL2_MAX_PAYLOAD - 2;
  if (text.length < 2 || text.length > maxLen || text.slice(0, 2).toUpperCase() !== "AT") {
    throw new Error("AT 命令格式无效或长度超限");
  }
  let headEnd = text.length;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      throw new Error("AT 命令必须为单行可打印 ASCII 字符");
    }
    if ((code === 0x3d || code === 0x20) && headEnd === text.length) {
      headEnd = i;
    }
  }
  return text.slice(0, headEnd).toUpperCase() + text.slice(headEnd);
}

export function extractPrefixedLine(responseText, prefix) {
  if (typeof responseText !== "string" || !responseText.includes("\r\nOK\r\n")) {
    throw new Error("设备响应未返回 OK");
  }
  for (const line of responseText.split(/[\r\n]+/)) {
    if (line.startsWith(prefix)) {
      return line.slice(prefix.length);
    }
  }
  throw new Error(`未找到响应前缀 ${prefix}`);
}

export function extractPrefixedJson(responseText, prefix) {
  return JSON.parse(extractPrefixedLine(responseText, prefix));
}

export function validEndpointHost(host) {
  if (typeof host !== "string" || host.length === 0 || host.length > 253) {
    return false;
  }
  const labels = host.split(".");
  for (const label of labels) {
    if (label.length < 1 || label.length > 63 || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)) {
      return false;
    }
  }
  if (/^[0-9.]+$/.test(host)) {
    if (labels.length !== 4) return false;
    for (const label of labels) {
      if (label.length > 3 || Number(label) > 255) return false;
    }
  }
  return true;
}

export function parseEndpointPort(text, isLocal = false) {
  const clean = typeof text === "string" ? text.trim() : String(text ?? "").trim();
  if (!/^[0-9]{1,5}$/.test(clean)) {
    throw new Error(isLocal ? "本地端口格式无效" : "远端端口格式无效");
  }
  const value = Number(clean);
  if (value > 65535 || (!isLocal && value === 0)) {
    throw new Error(isLocal ? "本地端口需在 0–65535 之间" : "远端端口需在 1–65535 之间");
  }
  return value;
}

export const GNSS_UNKNOWN_AGE = 0xffffffff;
export const GNSS_FRESH_MS = 5000;

function optionalInt(obj, key) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === null || obj[key] === undefined) {
    return null;
  }
  const value = Number(obj[key]);
  if (!Number.isInteger(value)) {
    throw new Error(`Invalid integer field ${key}`);
  }
  return value;
}

export function computeElapsedAge(reportedAgeMs, receivedMs, nowMs) {
  if (reportedAgeMs === GNSS_UNKNOWN_AGE) return GNSS_UNKNOWN_AGE;
  return Math.min(GNSS_UNKNOWN_AGE, reportedAgeMs + Math.max(0, nowMs - receivedMs));
}

export function parseGnssReading(jsonOrObj, receivedMs = Date.now()) {
  const data = typeof jsonOrObj === "string" ? JSON.parse(jsonOrObj) : jsonOrObj;
  if (!data || typeof data.valid !== "boolean") {
    throw new Error("GNSS 响应缺少 valid 字段");
  }
  const ageMs = Number(data.age_ms);
  if (!Number.isInteger(ageMs) || ageMs < 0 || ageMs > GNSS_UNKNOWN_AGE) {
    throw new Error("GNSS age_ms 超出有效范围");
  }
  const latitudeE7 = optionalInt(data, "lat_e7");
  const longitudeE7 = optionalInt(data, "lon_e7");
  const altitudeMm = optionalInt(data, "alt_mm");
  const speedCmS = optionalInt(data, "speed_cm_s");
  const satellites = Number.isInteger(data.sats) ? data.sats : -1;
  const fixQuality = Number.isInteger(data.fix_quality) ? data.fix_quality : -1;

  return {
    configured: Boolean(data.configured),
    reportedValid: data.valid,
    latitudeE7,
    longitudeE7,
    altitudeMm,
    altitudeValid: Boolean(data.alt_valid),
    speedCmS,
    satellites,
    fixQuality,
    constellations: typeof data.constellations === "string" && data.constellations ? data.constellations : "—",
    ageMs,
    receivedMs,
    hasCoordinates() {
      return (
        this.latitudeE7 !== null &&
        this.longitudeE7 !== null &&
        this.latitudeE7 >= -900000000 &&
        this.latitudeE7 <= 900000000 &&
        this.longitudeE7 >= -1800000000 &&
        this.longitudeE7 <= 1800000000
      );
    },
    currentAge(nowMs = Date.now()) {
      return computeElapsedAge(this.ageMs, this.receivedMs, nowMs);
    },
    isFresh(nowMs = Date.now()) {
      return this.configured && this.reportedValid && this.hasCoordinates() && this.currentAge(nowMs) <= GNSS_FRESH_MS;
    },
    latitudeText() {
      return (this.latitudeE7 / 10000000).toFixed(7);
    },
    longitudeText() {
      return (this.longitudeE7 / 10000000).toFixed(7);
    },
    altitudeText() {
      return (this.altitudeMm / 1000).toFixed(3);
    },
    speedText() {
      return (this.speedCmS / 100).toFixed(2);
    }
  };
}

export function parseTimeReading(csvText, receivedMs = Date.now()) {
  const fields = String(csvText ?? "").trim().split(",");
  if (fields.length !== 4 || (fields[0] !== "0" && fields[0] !== "1")) {
    throw new Error("MCUTIME 格式无效");
  }
  if (!/^[0-9]+$/.test(fields[3])) {
    throw new Error("MCUTIME 龄期格式无效");
  }
  const ageMs = Number(fields[3]);
  if (!Number.isInteger(ageMs) || ageMs < 0 || ageMs > GNSS_UNKNOWN_AGE) {
    throw new Error("MCUTIME 龄期越界");
  }
  const valid = fields[0] === "1";
  if (valid) {
    if (!fields[1].endsWith("Z") || Number.isNaN(Date.parse(fields[1]))) {
      throw new Error("UTC 时间缺少 Z 时区或格式无效");
    }
  }
  return {
    valid,
    utc: valid ? fields[1] : "",
    source: fields[2],
    ageMs,
    receivedMs,
    currentAge(nowMs = Date.now()) {
      return computeElapsedAge(this.ageMs, this.receivedMs, nowMs);
    },
    isFresh(nowMs = Date.now()) {
      return this.valid && this.currentAge(nowMs) <= GNSS_FRESH_MS;
    }
  };
}

export function parseModemRegistration(response) {
  const match = /^\+CEREG:[ \t]*(\d+)(?:[ \t]*,[ \t]*(\d+)(?:[ \t]*,.*)?)?[ \t]*\r?$/m.exec(String(response ?? ""));
  if (!match) return -1;
  const value = Number(match[2] !== undefined ? match[2] : match[1]);
  return Number.isInteger(value) ? value : -1;
}

export function modemRegistrationLabel(stat) {
  switch (stat) {
    case 0: return "未注册";
    case 1: return "已注册（本地）";
    case 2: return "正在搜网";
    case 3: return "注册被拒";
    case 5: return "已注册（漫游）";
    default: return "网络状态未知";
  }
}

export function parseModemSim(response) {
  const match = /^\+CPIN:[ \t]*([^\r\n]+)\r?$/m.exec(String(response ?? ""));
  return match ? match[1].trim().toUpperCase() : "UNKNOWN";
}

export function modemSimLabel(state) {
  switch (state) {
    case "READY": return "已插卡，SIM就绪";
    case "SIM PIN": return "已插卡，需要PIN";
    case "SIM PUK": return "已插卡，需要PUK";
    case "SIM PIN2": return "已插卡，需要PIN2";
    case "SIM PUK2": return "已插卡，需要PUK2";
    case "NOT READY": return "SIM未就绪（未插卡或不可用）";
    case "NOT INSERTED": return "未插卡";
    default: return "SIM状态未知";
  }
}

export function shouldRefreshModem({
  enabled,
  connected,
  foreground,
  pageVisible,
  idle,
  nowMs,
  lastQueryMs
}) {
  return Boolean(enabled && connected && foreground && pageVisible && idle && nowMs - lastQueryMs >= 5000);
}

export function bytesToHex(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return "";
  return Array.from(bytes, b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

export function decodeHexBytes(hexText) {
  const compact = String(hexText ?? "").replace(/[\s,:-]+/g, "");
  if (compact.length === 0) return new Uint8Array(0);
  if (compact.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(compact)) {
    throw new Error("HEX 格式无效，仅允许偶数位十六进制字符（可用空格分隔）");
  }
  const out = new Uint8Array(compact.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(compact.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function encodeRawDataInput(input, format = "text") {
  const mode = format === "hex" ? "hex" : "text";
  let bytes;
  if (mode === "hex") {
    const raw = String(input ?? "").replace(/\s+/g, "");
    if (raw.length === 0) {
      throw new Error("发送内容不能为空（单包需 1–256 字节）");
    }
    if (raw.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(raw)) {
      throw new Error("HEX 格式无效，仅允许偶数位十六进制字符与空白分隔");
    }
    bytes = new Uint8Array(raw.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    }
  } else {
    const text = String(input ?? "");
    bytes = encoder.encode(text);
    if (bytes.length === 0) {
      throw new Error("发送内容不能为空（单包需 1–256 字节）");
    }
  }
  if (bytes.length > CTRL2_RAW_MAX_PAYLOAD) {
    throw new Error(`单次蓝牙数传负载超过 ${CTRL2_RAW_MAX_PAYLOAD} 字节上限（当前 ${bytes.length} 字节）`);
  }
  return bytes;
}

export function decodeCtrl2RawAck(payload, expectedLen = null) {
  if (!(payload instanceof Uint8Array) || payload.length !== 4) {
    throw new Error(`CTRL2 RAW_DATA_ACK 负载长度无效（期望 4 字节，收到 ${payload?.length ?? 0} 字节）`);
  }
  const status = payload[0];
  const error = payload[1];
  const acceptedLen = (payload[2] << 8) | payload[3];
  const hasExpectedLen = Number.isInteger(expectedLen) && expectedLen > 0;
  const isCleanOk = status === 0 && error === 0 && (!hasExpectedLen || acceptedLen === expectedLen);
  const isCleanReject = status !== 0 && error !== 0 && acceptedLen === 0;
  const abnormal = !isCleanOk && !isCleanReject;
  return {
    ok: isCleanOk,
    abnormal,
    unknownResult: abnormal,
    status,
    error,
    acceptedLen,
    ...(hasExpectedLen ? { expectedLen } : {})
  };
}

export function formatRawDataAckError(error) {
  switch (Number(error)) {
    case 0: return "已入队";
    case 1: return "数据帧格式或长度错误 (error=1)";
    case 2: return "当前数传输入源非蓝牙 SPP 或未就绪 (error=2)";
    case 5: return "当前非模式 1 数据终端模式 (error=5)";
    case 6: return "通道忙或串口存在半包/切源冲突 (error=6)";
    case 7: return "卫星发送队列已满（已达 31 槽蓝牙预留上限）(error=7)";
    case 10: return "蓝牙桥接尚未同步，请重连后再试 (error=10)";
    case 11: return "未配置 UDP 目标服务器地址或端口 (error=11)";
    case 21: return "单包超过 256 字节上限 (error=21)";
    default: return `设备拒绝入队 (error=${error})`;
  }
}

export function parseMcuDataSrc(jsonOrObj) {
  const data = typeof jsonOrObj === "string" ? JSON.parse(jsonOrObj) : jsonOrObj;
  const effective = typeof data?.effective === "string" ? data.effective.trim().toUpperCase() : "";
  if (effective !== "RS232" && effective !== "SPP") {
    throw new Error("MCUDATASRC 响应缺少有效的 effective 来源字段");
  }
  const readInt = (key, fallback = 0) => (
    Object.prototype.hasOwnProperty.call(data, key) && Number.isInteger(data[key]) && data[key] >= 0
      ? data[key]
      : fallback
  );
  const btEnqueued = readInt("bt_enqueued", 0);
  const btRejSrc = readInt("bt_rej_src", 0);
  const btRejBusy = readInt("bt_rej_busy", 0);
  const btRejFull = readInt("bt_rej_full", 0);
  const btRejectedTotal = btRejSrc + btRejBusy + btRejFull;
  const rs232Ignored = readInt("rs232_ignored", 0);
  const queueDepth = Object.prototype.hasOwnProperty.call(data, "queue_depth") && Number.isInteger(data.queue_depth) && data.queue_depth >= 0
    ? data.queue_depth
    : null;
  const queueLimit = readInt("queue_limit", 31);

  return {
    effective,
    srcEpoch: readInt("src_epoch", 0),
    busy: Boolean(data.busy),
    bridgeSync: Boolean(data.bridge_sync),
    btTxReady: Boolean(data.bt_tx_ready),
    queueDepth,
    queueLimit,
    rs232Ignored,
    btEnqueued,
    btRejSrc,
    btRejBusy,
    btRejFull,
    btRejectedTotal
  };
}

export function formatDownlinkPreview(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return "";
  try {
    const text = decoder.decode(bytes);
    return text.replace(/[^\x20-\x7e\u00a0-\uffff]/g, ".");
  } catch {
    return "";
  }
}

export const BT_OTA_TARGET_MCU = 1;
export const BT_OTA_CHUNK_MAX = 512;
export const BT_OTA_RESP_HDR_LEN = 16;

export const BT_OTA_OP = Object.freeze({
  STATUS: 0x01,
  BEGIN: 0x02,
  DATA: 0x03,
  FINISH: 0x04,
  ABORT: 0x05,
  REBOOT: 0x06
});

export const BT_OTA_ERR = Object.freeze({
  OK: 0,
  FORMAT: 1,
  NOT_CONFIRMED: 2,
  STORAGE: 3,
  BAD_IMAGE: 4,
  LOW_POWER: 5,
  BUSY: 6,
  SESSION: 7,
  OFFSET: 8,
  STATE: 9,
  COMMIT: 10
});

export const BT_OTA_STATE = Object.freeze({
  IDLE: 0,
  RECEIVING: 1,
  VERIFYING: 2,
  READY_TO_REBOOT: 3,
  REBOOTING: 4,
  FAILED: 5
});

function writeBe32(buf, off, value) {
  const v = value >>> 0;
  buf[off] = (v >>> 24) & 0xff;
  buf[off + 1] = (v >>> 16) & 0xff;
  buf[off + 2] = (v >>> 8) & 0xff;
  buf[off + 3] = v & 0xff;
}

function readBe32(buf, off) {
  return (
    ((buf[off] << 24) >>> 0) |
    ((buf[off + 1] & 0xff) << 16) |
    ((buf[off + 2] & 0xff) << 8) |
    (buf[off + 3] & 0xff)
  ) >>> 0;
}

export function encodeBtOtaStatusReq(target = BT_OTA_TARGET_MCU) {
  return Uint8Array.of(BT_OTA_OP.STATUS, target & 0xff, 0, 0);
}

export function encodeBtOtaBeginReq({ totalSize, sha256, buildId, target = BT_OTA_TARGET_MCU }) {
  if (!Number.isInteger(totalSize) || totalSize <= 0) {
    throw new RangeError("MCU OTA totalSize 无效");
  }
  if (!(sha256 instanceof Uint8Array) || sha256.length !== 32) {
    throw new RangeError("MCU OTA sha256 需为 32 字节");
  }
  if (!(buildId instanceof Uint8Array) || buildId.length !== 16) {
    throw new RangeError("MCU OTA buildId 需为 16 字节");
  }
  const buf = new Uint8Array(56);
  buf[0] = BT_OTA_OP.BEGIN;
  buf[1] = target & 0xff;
  writeBe32(buf, 4, totalSize);
  buf.set(sha256, 8);
  buf.set(buildId, 40);
  return buf;
}

export function encodeBtOtaDataReq({ sessionId, offset, chunk, target = BT_OTA_TARGET_MCU }) {
  if (!(chunk instanceof Uint8Array) || chunk.length < 1 || chunk.length > BT_OTA_CHUNK_MAX) {
    throw new RangeError(`MCU OTA DATA 分片需为 1–${BT_OTA_CHUNK_MAX} 字节`);
  }
  const buf = new Uint8Array(12 + chunk.length);
  buf[0] = BT_OTA_OP.DATA;
  buf[1] = target & 0xff;
  writeBe32(buf, 4, sessionId);
  writeBe32(buf, 8, offset);
  buf.set(chunk, 12);
  return buf;
}

export function encodeBtOtaCtrlReq(op, sessionId = 0, target = BT_OTA_TARGET_MCU) {
  if (op !== BT_OTA_OP.FINISH && op !== BT_OTA_OP.ABORT && op !== BT_OTA_OP.REBOOT) {
    throw new RangeError(`无效的 MCU OTA 控制操作码: ${op}`);
  }
  const buf = new Uint8Array(8);
  buf[0] = op & 0xff;
  buf[1] = target & 0xff;
  writeBe32(buf, 4, sessionId);
  return buf;
}

export function decodeBtOtaResp(payload) {
  if (!(payload instanceof Uint8Array) || payload.length < BT_OTA_RESP_HDR_LEN) {
    throw new Error(`CTRL2 OTA_RESP 负载长度不足（期望至少 16 字节，收到 ${payload?.length ?? 0} 字节）`);
  }
  const op = payload[0];
  const status = payload[1];
  const error = payload[2];
  const state = payload[3];
  const sessionId = readBe32(payload, 4);
  const nextOffset = readBe32(payload, 8);
  const totalSize = readBe32(payload, 12);
  let meta = null;
  let metaText = "";
  if (payload.length > BT_OTA_RESP_HDR_LEN) {
    metaText = decoder.decode(payload.subarray(BT_OTA_RESP_HDR_LEN));
    try {
      meta = JSON.parse(metaText);
    } catch {
      meta = null;
    }
  }
  return {
    ok: status === 0 && error === 0,
    op,
    status,
    error,
    state,
    sessionId,
    nextOffset,
    totalSize,
    meta,
    metaText
  };
}

export function formatBtOtaState(state) {
  switch (Number(state)) {
    case BT_OTA_STATE.IDLE: return "空闲 (IDLE)";
    case BT_OTA_STATE.RECEIVING: return "接收写入中 (RECEIVING)";
    case BT_OTA_STATE.VERIFYING: return "验签与提交中 (VERIFYING)";
    case BT_OTA_STATE.READY_TO_REBOOT: return "已验签待重启 (READY_TO_REBOOT)";
    case BT_OTA_STATE.REBOOTING: return "即将重启切换 (REBOOTING)";
    case BT_OTA_STATE.FAILED: return "上次失败 (FAILED)";
    default: return `未知状态 (${state})`;
  }
}

export function formatBtOtaError(error) {
  switch (Number(error)) {
    case BT_OTA_ERR.OK: return "成功";
    case BT_OTA_ERR.FORMAT: return "固件包或升级帧格式/长度错误 (ERR_FORMAT=1)";
    case BT_OTA_ERR.NOT_CONFIRMED: return "当前运行固件尚未确认，禁止发起新升级 (ERR_NOT_CONFIRMED=2)";
    case BT_OTA_ERR.STORAGE: return "外部 Flash 下载分区未就绪或读写失败 (ERR_STORAGE=3)";
    case BT_OTA_ERR.BAD_IMAGE: return "固件头/构建标识/SHA-256/ECDSA-P256 验签未通过 (ERR_BAD_IMAGE=4)";
    case BT_OTA_ERR.LOW_POWER: return "供电电压低于安全门限，已拒绝或中止写入 (ERR_LOW_POWER=5)";
    case BT_OTA_ERR.BUSY: return "设备正在执行其他升级或已有活动会话 (ERR_BUSY=6)";
    case BT_OTA_ERR.SESSION: return "升级会话号或蓝牙连接归属不匹配 (ERR_SESSION=7)";
    case BT_OTA_ERR.OFFSET: return "写入偏移量不连续 (ERR_OFFSET=8)";
    case BT_OTA_ERR.STATE: return "当前设备状态或固件能力不支持该操作 (ERR_STATE=9)";
    case BT_OTA_ERR.COMMIT: return "提交试启动标志失败 (ERR_COMMIT=10)";
    default: return `设备返回升级错误 (error=${error})`;
  }
}

// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const CTRL2_SYNC_1 = 0xaa;
export const CTRL2_SYNC_2 = 0x55;
export const CTRL2_VERSION = 0x02;
export const CTRL2_OVERHEAD = 10;
export const CTRL2_MAX_PAYLOAD = 2048;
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
  LOCAL_PENDING: 0x08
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

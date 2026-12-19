/* Copyright (c) 2026, youyoutech. SPDX-License-Identifier: Apache-2.0 */
import { decodeNupgFrame, encodeNupgFrame, NUPG_MAX_PAYLOAD } from "./ntn-upgrade-wire.js";
import { buildAtBytes, extractJsonResponse } from "./protocol.js";

const firmware = [
  { key: "E31", name: "E31", bit: 1, length: 2509271, sha: "020a16241006c5b7267fc851435d7b10f1ddef5ccd8a0ca0e1f50ef6b77472b0" },
  { key: "DSP", name: "DSP", bit: 2, length: 74519, sha: "336c1e450fabe14c9ba344f30f751bbf4e76b88593c79a8b9e7106f1fe4dd2a7" },
  { key: "BOOT", name: "二级 Boot", bit: 4, length: 122622, sha: "cde23423dd56357bd3488ce3cab9db56637d77ff92e6140d1b88351704c57fad" }
];
const componentLimits = [0x380000, 0x60000, 0x20000, 512];
const cacheLimit = 0x2fc000;
const manifestSize = 176;
const deflateFlag = 0x40;
const xmlHash = "f49ecff77de9069831445faa114626a4b699b20d3229d5d905f4081ac218f6a9";
const nvHash = "bd2b65dccaf6ac773709932442a5a3e369225b09e718b95c63205143f6c7eab5";
const errors = ["", "请求或缓存状态不匹配", "设备忙或需要恢复", "NOR 或供电状态不允许写入",
  "缓存 SHA-256 不匹配", "USART3 正被使用", "BootROM 握手失败", "ST1000 分区表不匹配",
  "Flash 页读回超时", "Flash 擦除失败", "Flash 写入失败", "Flash 读回内容不匹配",
  "AT+CGMR 未确认预期的 NTN 版本", "分区表或 NV 备份校验失败",
  "单独烧录 E31 或 DSP 时，文件版本须与模组当前版本一致；更换版本请选择配套的 E31 和 DSP",
  "MCU 解压内存不足，正在回退为原始格式"];
const magic = Uint8Array.of(78, 85, 80, 71);
const statusPayloadSize = 16;
const statusFrameSize = 22 + statusPayloadSize;

const CMD = { STATUS: 1, BEGIN: 2, DATA: 5, FINISH: 7, CLOSE: 8, INSTALL: 9, PROBE: 10, SET_BAUD: 11, REUSE: 12 };
const commandNames = Object.fromEntries(Object.entries(CMD).map(([name, code]) => [code, name]));
export const NTN_STATE = { READY: 2, INSTALLING: 3, VERIFYING: 5, COMPLETE: 6 };

async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    value => value.toString(16).padStart(2, "0")).join("");
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== "function") return null;
  try {
    const cs = new CompressionStream("deflate-raw");
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

export function compileCa034Nv(elements) {
  const sizes = { U8: 1, S8: 1, U16: 2, S16: 2, U32: 4, S32: 4 };
  const page = new Uint8Array(512);
  const view = new DataView(page.buffer);
  let offset = 0;
  let crcAt = -1;
  for (const element of elements) {
    const value = element.getAttribute("value");
    const type = (element.getAttribute("type") ?? "").toUpperCase();
    if (["PageCRC", "nv_CRC"].includes(element.localName)) {
      if (type !== "U8" || crcAt !== -1) throw new Error("NV PageCRC 无效");
      crcAt = offset;
    }
    if (type === "STRING") {
      const length = Number(element.getAttribute("length"));
      if (!Number.isInteger(length) || length < value.length || offset + length > page.length ||
          /[^\x00-\x7f]/.test(value)) throw new Error("NV 字符串格式无效");
      page.set(new TextEncoder().encode(value), offset);
      offset += length;
      continue;
    }
    const scalar = type.replace(/^ARR_/, "");
    const size = sizes[scalar];
    if (!size) throw new Error("NV 字段类型无效");
    for (const field of type.startsWith("ARR_") ? value.split(",").filter(item => item.trim()) : [value]) {
      let number = Number(field.trim());
      const signed = scalar.startsWith("S");
      const limit = 2 ** (8 * size - (signed ? 1 : 0));
      if (scalar === "U32") number = Math.min(0x7fffffff, Math.max(-0x80000000, number));
      if (!Number.isInteger(number) || number < (signed ? -limit : scalar === "U32" ? -0x80000000 : 0) ||
          number >= limit || offset + size > page.length) throw new Error("NV 数值超出范围");
      view[`setUint${size * 8}`](offset, number, true);
      offset += size;
    }
  }
  if (offset !== 423 || crcAt !== 422) throw new Error("NTN NV 页布局不匹配");
  page[crcAt] = 0;
  page[crcAt] = page.reduce((crc, value) => crc ^ value, 0xff);
  return page;
}

async function prepareLegacyPackage(selection) {
  const mask = firmware.reduce((bits, item) => bits | (selection[item.key] ? item.bit : 0), 0)
    | (selection.NV ? 8 : 0);
  if (!mask) throw new Error("请至少勾选一个 NTN 固件组件");
  const length = firmware.reduce((size, item) => size + item.length, 0) + (mask & 8 ? 512 : 0);
  const image = new Uint8Array(length);
  image.fill(0xff);
  let offset = 0;
  for (const item of firmware) {
    const file = selection[item.key];
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length !== item.length || await sha256(bytes) !== item.sha) {
        throw new Error(`当前 MCU 仅支持 CA034。烧录其他版本需更新 MCU · ${file.name}`);
      }
      image.set(bytes, offset);
    }
    offset += item.length;
  }
  if (selection.NV) {
    const file = selection.NV;
    let bytes = new Uint8Array(await file.arrayBuffer());
    if (await sha256(bytes) === xmlHash) {
      const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
      if (xml.querySelector("parsererror")) throw new Error("NV XML 无法解析");
      bytes = compileCa034Nv(xml.querySelectorAll("[value]"));
    }
    if (bytes.length !== 512 || await sha256(bytes) !== nvHash) {
      throw new Error(`NV 文件校验失败 · ${file.name}`);
    }
    image.set(bytes, offset);
  }
  return { image, profile: mask === 7 ? 0 : mask === 15 ? 1 : 0x10 | mask, version: "V00_R005_CA034" };
}

function fileRelease(file, component) {
  const match = new RegExp(`^SHARK-NTN_${component}_CHIP_ST1000_(V[0-9]+[-_]R[0-9]+[-_][A-Z]+[0-9]+)(?:[_-][a-z0-9]+)*\\.bin$`, "i")
    .exec(file.name);
  if (!match) throw new Error(`无法识别 ST1000 ${component} 固件版本 · ${file.name}`);
  const version = match[1].toUpperCase().replaceAll("-", "_");
  if (version.length > 31) throw new Error(`版本标识过长 · ${file.name}`);
  return version;
}

async function readNvPage(file) {
  if (file.size > 65536) throw new Error(`NV 文件过大 · ${file.name}`);
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.xml$/i.test(file.name)) {
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
    if (xml.querySelector("parsererror")) throw new Error("NV XML 无法解析");
    bytes = compileCa034Nv(xml.querySelectorAll("[value]"));
  }
  if (bytes.length !== 512 || bytes.reduce((crc, value) => crc ^ value, 0xff) !== 0 ||
      bytes.subarray(423).some(value => value !== 0)) {
    throw new Error(`NV 页长度或校验值错误 · ${file.name}`);
  }
  return bytes;
}

export async function prepareNtnPackage(selection, wire = 3, { compress = wire >= 4 } = {}) {
  if (wire < 3) return prepareLegacyPackage(selection);
  const keys = ["E31", "DSP", "BOOT", "NV"];
  const parts = Array(keys.length).fill(null);
  const manifest = new Uint8Array(manifestSize);
  const view = new DataView(manifest.buffer);
  let mask = 0;
  let total = 0;
  let version = "";

  for (const [i, key] of keys.entries()) {
    const file = selection[key];
    if (!file) continue;
    if (key !== "NV" && file.size > componentLimits[i]) {
      throw new Error(`${key} 文件超过 ST1000 分区大小 · ${file.name}`);
    }
    const bytes = key === "NV" ? await readNvPage(file) : new Uint8Array(await file.arrayBuffer());
    if (!bytes.length || bytes.length > componentLimits[i]) {
      throw new Error(`${key} 文件大小无效 · ${file.name}`);
    }
    if (key === "BOOT" && !/^shark_ntn_second_boot.*\.bin$/i.test(file.name)) {
      throw new Error(`请选择 ST1000 二级 Boot 文件 · ${file.name}`);
    }
    if (key === "E31" || key === "DSP") {
      const release = fileRelease(file, key);
      if (version && version !== release) throw new Error("E31 与 DSP 必须来自同一版本");
      if (key === "E31" && !new TextDecoder().decode(bytes).includes(release)) {
        throw new Error(`E31 文件内容与版本标识不符 · ${file.name}`);
      }
      if (key === "DSP" && ![0x44, 0x53, 0x50, 0x30].every((value, j) => bytes[j] === value)) {
        throw new Error(`DSP 文件头错误 · ${file.name}`);
      }
      version = release;
    }
    parts[i] = bytes;
    mask |= 1 << i;
    total += bytes.length;
    view.setUint32(4 * i, bytes.length);
    manifest.set(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), 16 + 32 * i);
  }
  if (!mask) throw new Error("请至少勾选一个 NTN 固件组件");
  if (total > cacheLimit) throw new Error("所选固件超过 MCU 暂存容量");
  manifest.set(new TextEncoder().encode(version), 144);
  const image = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    if (!part) continue;
    image.set(part, offset);
    offset += part.length;
  }
  const baseProfile = 0x20 | mask;
  if (wire >= 4 && compress) {
    const compressed = await deflateRaw(image);
    if (compressed && compressed.length < image.length) {
      return {
        image: compressed,
        rawLength: total,
        compressed: true,
        profile: baseProfile | deflateFlag,
        baseProfile,
        version,
        manifest
      };
    }
  }
  return { image, rawLength: total, compressed: false, profile: baseProfile, baseProfile, version, manifest };
}

async function readFrame(input, expiredAt) {
  const bytes = [];
  while (Date.now() < expiredAt) {
    const byte = await input.byte(Math.max(1, expiredAt - Date.now()));
    if (byte < 0) return null;
    bytes.push(byte);
    while (bytes.length >= magic.length) {
      if (!magic.every((value, i) => bytes[i] === value)) {
        bytes.shift();
        continue;
      }
      if (bytes.length < 18) break;
      if (bytes[4] !== 1 || (bytes[5] !== 0x80 && bytes[5] !== 0x81) ||
          bytes[6] !== 0 || bytes[7] !== 0 || bytes[16] !== 0 || bytes[17] !== statusPayloadSize) {
        bytes.shift();
        continue;
      }
      if (bytes.length < statusFrameSize) break;
      try {
        return decodeNupgFrame(Uint8Array.from(bytes));
      } catch {
        // A dropped byte can leave the next reply's magic inside this candidate.
        bytes.shift();
      }
    }
  }
  return null;
}

function parseStatus(frame) {
  if (frame.payload.length !== statusPayloadSize) throw new Error("NTN 状态帧长度错误");
  const [state, busy, phase, error, profile, flags] = frame.payload;
  const view = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.length);
  return {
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

function deviceError(code) {
  const error = new Error(errors[code] || `NTN 错误 ${code}`);
  error.code = code;
  return error;
}

class NtnResponseTimeout extends Error {
  constructor(type) {
    super(`等待 MCU 升级协议响应超时 (${commandNames[type]})`);
  }
}

function isLineTimeout(error) {
  return error.message === "等待设备响应超时";
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const sessionIdleMs = 12500;
const baudProbeRevertMs = 2650;

export async function queryNtnCapability(port, input, { log = () => {}, pause = wait } = {}) {
  const command = "AT+MCUNTNUPG?";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt === 3) {
      log("等待上一条 NTN 升级会话释放");
      await pause(sessionIdleMs);
    }
    log(command);
    await port.write(buildAtBytes(command));
    let capability;
    try {
      await input.line(1400, line => {
        if (!line.includes("+MCUNTNUPG:")) return false;
        capability = extractJsonResponse(line, "+MCUNTNUPG");
        return capability?.target === "ST1000" &&
          typeof capability.supported === "boolean" && typeof capability.storage_ready === "boolean";
      });
      return capability;
    } catch (error) {
      if (!isLineTimeout(error)) throw error;
    }
  }
  throw new Error("查询 MCU 的 NTN 升级能力失败 · 未收到完整 AT+MCUNTNUPG? 回复");
}

export async function openNtnUpgradeSession(port, input, { log = () => {}, pause = wait, windowSize = 1, allowReuse = false } = {}) {
  const command = "AT+MCUNTNUPG=ENTER";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) {
      log("等待上一条 NTN 升级会话释放");
      await pause(sessionIdleMs);
    }
    log(command);
    await port.write(buildAtBytes(command));
    try {
      await input.line(1400, line => line.includes("+MCUNTNUPG:READY,1"));
    } catch (error) {
      if (!isLineTimeout(error)) throw error;
      log("未收到完整 READY，正在用协议状态确认会话");
    }
    // A CRC-verified HELLO response proves ENTER succeeded even if the textual
    // READY or trailing OK was damaged. No write command precedes this check.
    const session = new NtnUpgradeSession(port, input, { windowSize, allowReuse });
    try {
      const status = await session.status();
      return { session, status };
    } catch (error) {
      if (!(error instanceof NtnResponseTimeout)) throw error;
    }
  }
  throw new Error("进入 MCU 的 NTN 升级会话失败 · 未收到有效的协议状态");
}

export async function negotiateNtnSessionBaud(session, port, input, capability,
  { reopen, log = () => {}, pause = wait } = {}) {
  const originalBaud = Number(port.baudRate) || 115200;
  const maxBaud = Number(capability?.max_baud) || 115200;
  const targetBaud = maxBaud >= 256000 ? 256000 : maxBaud >= 128000 ? 128000 : 115200;
  if (!reopen || (capability?.wire ?? 1) < 4 || maxBaud < targetBaud || originalBaud >= targetBaud) {
    return { session, boosted: false, originalBaud, activeBaud: originalBaud };
  }
  const windowSize = (capability?.wire ?? 1) >= 4 ? Math.min(2, Math.max(1, Number(capability?.window) || 1)) : 1;
  try {
    await session.setBaud(targetBaud);
    await pause(40);
    await reopen(targetBaud);
    /* Two verified round-trips prove bidirectional link integrity and disarm MCU's 2.5s auto-revert. */
    const s1 = await session.status();
    const s2 = await session.status();
    if (Number(s1?.error ?? -1) !== 0 || Number(s2?.error ?? -1) !== 0) {
      throw new Error(`目标速率状态异常 (error=${s1?.error ?? "?"}/${s2?.error ?? "?"})`);
    }
    log(`升级会话已临时提速至 ${targetBaud} bps`);
    return { session, boosted: true, originalBaud, activeBaud: targetBaud };
  } catch {
    log(`${targetBaud} bps 链路自检未通过，正在自动回退至原波特率`);
    await pause(baudProbeRevertMs);
    await reopen(originalBaud);
    const reopened = await openNtnUpgradeSession(port, input, {
      log,
      pause,
      windowSize,
      allowReuse: true
    });
    return { session: reopened.session, boosted: false, originalBaud, activeBaud: originalBaud };
  }
}

export class NtnUpgradeSession {
  constructor(port, input, { windowSize = 1, allowReuse = false } = {}) {
    this.port = port;
    this.input = input;
    this.windowSize = Math.max(1, Math.min(3, Number(windowSize) || 1));
    this.allowReuse = Boolean(allowReuse);
    const [session] = crypto.getRandomValues(new Uint32Array(1));
    this.session = session || 1;
    this.sequence = 0;
  }

  request(type, payload) {
    return this.exchange(++this.sequence, type, payload);
  }

  async writeFrame(bytes, paced) {
    if (!paced || bytes.length <= 128) {
      await this.port.write(bytes);
      return;
    }
    // Let the MCU drain UART input between chunks of the same protocol frame.
    for (let offset = 0; offset < bytes.length; offset += 128) {
      if (offset) await new Promise(resolve => setTimeout(resolve, 24));
      await this.port.write(bytes.subarray(offset, offset + 128));
    }
  }

  async exchange(sequence, type, payload, forcePacing = false) {
    const bytes = encodeNupgFrame({ type, session: this.session, sequence, payload });
    // The MCU leaves binary mode after CLOSE, even if its final ACK is lost.
    const attempts = type === CMD.CLOSE ? 1 : 6;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await this.writeFrame(bytes, type === CMD.DATA && (forcePacing || attempt >= 3));
      const expires = Date.now() + 1600;
      for (;;) {
        const response = await readFrame(this.input, expires);
        if (!response) break;
        if (response.session !== this.session || response.sequence !== sequence) continue;
        const status = parseStatus(response);
        if (response.type === 0x81) throw deviceError(status.error);
        if (response.type === 0x80) return status;
      }
    }
    throw new NtnResponseTimeout(type);
  }

  status() { return this.request(CMD.STATUS); }
  close() { return this.request(CMD.CLOSE); }

  setBaud(baudRate) {
    const payload = new Uint8Array(4);
    new DataView(payload.buffer).setUint32(0, baudRate);
    return this.request(CMD.SET_BAUD, payload);
  }

  async wait(onProgress) {
    const expires = Date.now() + 35 * 60 * 1000;
    while (Date.now() < expires) {
      const status = await this.status();
      onProgress(status);
      if (!status.busy) {
        if (status.error) throw deviceError(status.error);
        return status;
      }
      await new Promise(resolve => setTimeout(resolve, 450));
    }
    throw new Error("等待 NTN 操作完成超时，请重新连接查询状态");
  }

  async probe(onProgress) {
    await this.request(CMD.PROBE);
    const status = await this.wait(onProgress);
    if (status.phase !== 1) throw new Error("缺少 BootROM 检测结果");
  }

  async confirmCommittedData(dataSequence, payload, expectedOffset, rawProfile, rawTotal, compressed,
    stateless = false) {
    const matchesCommit = status => status.state === 1 && status.phase === 2 &&
      status.profile === rawProfile && status.total === rawTotal && !status.error &&
      (compressed ? status.dataSeq === (dataSequence & 0xffff) : status.done === expectedOffset);

    const statusSequence = stateless ? 0xffffffff : ++this.sequence;
    const queryStatus = () => this.exchange(statusSequence, CMD.STATUS);
    let status;
    try {
      status = await queryStatus();
    } catch (error) {
      if (!(error instanceof NtnResponseTimeout)) throw error;
      try {
        await this.exchange(dataSequence, CMD.DATA, payload, true);
      } catch (retryError) {
        if (!(retryError instanceof NtnResponseTimeout)) throw retryError;
      }
      status = await queryStatus();
    }
    if (!matchesCommit(status)) {
      try {
        status = await this.exchange(dataSequence, CMD.DATA, payload, true);
      } catch (retryError) {
        if (!(retryError instanceof NtnResponseTimeout)) throw retryError;
        status = stateless ? await queryStatus() : await this.request(CMD.STATUS);
      }
    }
    if (!matchesCommit(status)) {
      throw new Error(`MCU 缓存状态不匹配 · 已确认 ${status.done} B，预期 ${expectedOffset} B`);
    }
    return status;
  }

  async stageBlock(payload, expectedOffset, rawProfile, rawTotal, compressed = false) {
    const dataSequence = ++this.sequence;
    try {
      return await this.exchange(dataSequence, CMD.DATA, payload);
    } catch (error) {
      if (!(error instanceof NtnResponseTimeout)) throw error;
    }
    return this.confirmCommittedData(dataSequence, payload, expectedOffset, rawProfile, rawTotal, compressed, false);
  }

  async stageWindowed(image, rawProfile, rawTotal, compressed, onProgress) {
    const maxData = NUPG_MAX_PAYLOAD - 4;
    const totalWire = image.length;
    let nextOffset = 0;
    const inFlight = [];

    while (nextOffset < totalWire || inFlight.length > 0) {
      while (nextOffset < totalWire && inFlight.length < this.windowSize) {
        const part = image.subarray(nextOffset, nextOffset + maxData);
        const payload = new Uint8Array(4 + part.length);
        new DataView(payload.buffer).setUint32(0, nextOffset);
        payload.set(part, 4);
        const seq = ++this.sequence;
        const expectedOffset = nextOffset + part.length;
        const wireBytes = encodeNupgFrame({ type: CMD.DATA, session: this.session, sequence: seq, payload });
        await this.port.write(wireBytes);
        inFlight.push({ seq, payload, expectedOffset });
        nextOffset = expectedOffset;
      }

      const response = await readFrame(this.input, Date.now() + 1800);
      if (response && response.session === this.session) {
        const status = parseStatus(response);
        if (response.type === 0x81) throw deviceError(status.error);
        if (response.type === 0x80) {
          const idx = inFlight.findIndex(item => item.seq === response.sequence);
          if (idx >= 0) {
            const confirmed = inFlight[idx];
            inFlight.splice(0, idx + 1);
            if (!compressed && status.done !== confirmed.expectedOffset) {
              throw new Error("MCU 返回的缓存偏移不匹配");
            }
            onProgress(status);
            continue;
          }
        }
      }

      /* Timeout or out-of-window reply: deterministically confirm or replay every in-flight frame in order. */
      const pending = inFlight.splice(0, inFlight.length);
      for (const item of pending) {
        let status;
        try {
          status = await this.exchange(item.seq, CMD.DATA, item.payload);
        } catch (error) {
          if (!(error instanceof NtnResponseTimeout)) throw error;
          status = await this.confirmCommittedData(item.seq, item.payload, item.expectedOffset,
            rawProfile, rawTotal, compressed, true);
        }
        if (!compressed && status.done !== item.expectedOffset) {
          throw new Error("MCU 返回的缓存偏移不匹配");
        }
        onProgress(status);
      }
    }
  }

  async tryReuseCache({ baseProfile, manifest }, onProgress) {
    if (!this.allowReuse || !manifest || !baseProfile) return false;
    const payload = new Uint8Array(1 + manifest.length);
    payload[0] = baseProfile;
    payload.set(manifest, 1);
    const ack = await this.request(CMD.REUSE, payload);
    if (!ack.busy) return false;
    const status = await this.wait(onProgress);
    return status.state === NTN_STATE.READY;
  }

  async stage({ image, profile, baseProfile, rawLength, compressed = false, manifest }, onProgress) {
    const storedProfile = baseProfile ?? (profile & ~deflateFlag);
    const rawTotal = rawLength ?? image.length;

    if (this.allowReuse && manifest && storedProfile) {
      try {
        if (await this.tryReuseCache({ baseProfile: storedProfile, manifest }, onProgress)) {
          return;
        }
      } catch (error) {
        if (error?.code !== 4) throw error;
      }
    }

    const begin = new Uint8Array(1 + (manifest?.length ?? 0));
    begin[0] = profile;
    if (manifest) begin.set(manifest, 1);
    await this.request(CMD.BEGIN, begin);

    if (this.windowSize > 1) {
      await this.stageWindowed(image, storedProfile, rawTotal, compressed, onProgress);
    } else {
      const maxData = NUPG_MAX_PAYLOAD - 4;
      for (let offset = 0; offset < image.length; offset += maxData) {
        const part = image.subarray(offset, offset + maxData);
        const payload = new Uint8Array(4 + part.length);
        new DataView(payload.buffer).setUint32(0, offset);
        payload.set(part, 4);
        const status = await this.stageBlock(payload, offset + part.length, storedProfile, rawTotal, compressed);
        if (!compressed && status.done !== offset + part.length) {
          throw new Error("MCU 返回的缓存偏移不匹配");
        }
        onProgress(status);
      }
    }

    await this.request(CMD.FINISH);
    const status = await this.wait(onProgress);
    if (status.state !== NTN_STATE.READY) throw new Error("缓存尚未进入 READY");
  }

  async install(onProgress) {
    await this.request(CMD.INSTALL);
    const status = await this.wait(onProgress);
    if (status.state !== NTN_STATE.COMPLETE) throw new Error("MCU 未确认 NTN 安装完成");
  }
}

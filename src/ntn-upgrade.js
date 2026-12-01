/* Copyright (c) 2026, youyoutech. SPDX-License-Identifier: Apache-2.0 */
import { decodeNupgFrame, encodeNupgFrame, NUPG_MAX_PAYLOAD } from "./ntn-upgrade-wire.js";

const firmware = [
  { name: "E31", length: 2509271, sha: "020a16241006c5b7267fc851435d7b10f1ddef5ccd8a0ca0e1f50ef6b77472b0" },
  { name: "DSP", length: 74519, sha: "336c1e450fabe14c9ba344f30f751bbf4e76b88593c79a8b9e7106f1fe4dd2a7" },
  { name: "二级 Boot", length: 122622, sha: "cde23423dd56357bd3488ce3cab9db56637d77ff92e6140d1b88351704c57fad" }
];
const xmlHash = "f49ecff77de9069831445faa114626a4b699b20d3229d5d905f4081ac218f6a9";
const nvHash = "bd2b65dccaf6ac773709932442a5a3e369225b09e718b95c63205143f6c7eab5";
const errors = ["", "请求或缓存状态不匹配", "设备忙或需要恢复", "NOR 或供电状态不允许写入",
  "缓存 SHA-256 不匹配", "USART3 正被使用", "BootROM 握手失败", "ST1000 分区表不匹配",
  "Flash 页读回超时", "Flash 擦除失败", "Flash 写入失败", "Flash 读回内容不匹配",
  "重启后 AT+CGMR 未确认 CA034", "分区表或 NV 备份校验失败"];
const magic = Uint8Array.of(78, 85, 80, 71);

const CMD = { STATUS: 1, BEGIN: 2, DATA: 5, FINISH: 7, CLOSE: 8, INSTALL: 9, PROBE: 10 };
export const NTN_STATE = { READY: 2, INSTALLING: 3, VERIFYING: 5, COMPLETE: 6 };

async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    value => value.toString(16).padStart(2, "0")).join("");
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
  if (offset !== 423 || crcAt !== 422) throw new Error("CA034 NV 页布局不匹配");
  page[crcAt] = 0;
  page[crcAt] = page.reduce((crc, value) => crc ^ value, 0xff);
  return page;
}

export async function prepareNtnPackage(files, factoryNv) {
  if (files.length !== (factoryNv ? 4 : 3)) {
    throw new Error(factoryNv ? "请选择 E31、DSP、二级 Boot 和 CA034 NV 文件" : "请选择 E31、DSP 和二级 Boot 三个 BIN 文件");
  }
  const components = new Map();
  for (const file of files) {
    if (file.size > firmware[0].length) throw new Error(`文件过大 · ${file.name}`);
    let bytes = new Uint8Array(await file.arrayBuffer());
    let digest = await sha256(bytes);
    if (factoryNv && digest === xmlHash) {
      const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
      if (xml.querySelector("parsererror")) throw new Error("NV XML 无法解析");
      bytes = compileCa034Nv(xml.querySelectorAll("[value]"));
      digest = await sha256(bytes);
    }
    const component = firmware.find(item => item.length === bytes.length && item.sha === digest);
    const name = component?.name ?? (factoryNv && bytes.length === 512 && digest === nvHash ? "NV" : null);
    if (!name || components.has(name)) throw new Error(`CA034 文件校验失败或重复 · ${file.name}`);
    components.set(name, bytes);
  }
  const parts = [...firmware.map(item => components.get(item.name)), ...(factoryNv ? [components.get("NV")] : [])];
  if (parts.some(part => !part)) throw new Error("缺少 CA034 组件");
  const image = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    image.set(part, offset);
    offset += part.length;
  }
  return { image, profile: factoryNv ? 1 : 0 };
}

async function readFrame(input, expiredAt) {
  const wire = new Uint8Array(NUPG_MAX_PAYLOAD + 22);
  let count = 0;
  let expected = 0;
  while (Date.now() < expiredAt) {
    const byte = await input.byte(Math.max(1, expiredAt - Date.now()));
    if (byte < 0) return null;
    if (count < 4 && byte !== magic[count]) {
      count = 0;
      if (byte !== magic[0]) continue;
    }
    wire[count++] = byte;
    if (count === 18) {
      const length = (wire[16] << 8) | wire[17];
      if (wire[4] !== 1 || length > NUPG_MAX_PAYLOAD) {
        count = 0;
        continue;
      }
      expected = length + 22;
    }
    if (count >= 22 && count === expected) {
      try {
        return decodeNupgFrame(wire.subarray(0, count));
      } catch {
        count = 0;
      }
    }
  }
  return null;
}

function parseStatus(frame) {
  if (frame.payload.length !== 16) throw new Error("NTN 状态帧长度错误");
  const [state, busy, phase, error, profile] = frame.payload;
  const view = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.length);
  return { state, busy: busy === 1, phase, error, profile, done: view.getUint32(8), total: view.getUint32(12) };
}

function deviceError(code) {
  return new Error(errors[code] || `NTN 错误 ${code}`);
}

export class NtnUpgradeSession {
  constructor(port, input) {
    this.port = port;
    this.input = input;
    const [session] = crypto.getRandomValues(new Uint32Array(1));
    this.session = session || 1;
    this.sequence = 0;
  }

  async request(type, payload) {
    const sequence = ++this.sequence;
    const bytes = encodeNupgFrame({ type, session: this.session, sequence, payload });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await this.port.write(bytes);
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
    throw new Error("等待 NTN 串口响应超时");
  }

  status() { return this.request(CMD.STATUS); }
  close() { return this.request(CMD.CLOSE); }

  async wait(onProgress) {
    const expires = Date.now() + 35 * 60 * 1000;
    while (Date.now() < expires) {
      const status = await this.status();
      onProgress(status);
      if (!status.busy) {
        if (status.error) throw deviceError(status.error);
        return status;
      }
      await new Promise(resolve => setTimeout(resolve, 750));
    }
    throw new Error("等待 NTN 操作完成超时，请重新连接查询状态");
  }

  async probe(onProgress) {
    await this.request(CMD.PROBE);
    const status = await this.wait(onProgress);
    if (status.phase !== 1) throw new Error("缺少 BootROM 检测结果");
  }

  async stage({ image, profile }, onProgress) {
    await this.request(CMD.BEGIN, Uint8Array.of(profile));
    const maxData = NUPG_MAX_PAYLOAD - 4;
    for (let offset = 0; offset < image.length; offset += maxData) {
      const part = image.subarray(offset, offset + maxData);
      const payload = new Uint8Array(4 + part.length);
      new DataView(payload.buffer).setUint32(0, offset);
      payload.set(part, 4);
      const status = await this.request(CMD.DATA, payload);
      if (status.done !== offset + part.length) throw new Error("MCU 返回的缓存偏移不匹配");
      onProgress(status);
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

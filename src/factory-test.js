// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { SerialClient } from "./serial-client.js";
import { buildTextBytes, extractJsonResponse } from "./protocol.js";
import { inspectStrictAtLines } from "./baud-probe.js";

export const DEFAULT_AUTH_VERIFIER = Object.freeze({
  saltHex: "00000000000000000000000000000000",
  iterations: 100000,
  hashHex: "0000000000000000000000000000000000000000000000000000000000000000",
  provisioned: false
});

export const RESULT_CATEGORY = Object.freeze({
  PASS: "PASS",
  DUT_TEST_FAIL: "DUT_TEST_FAIL",
  STATION_NOT_READY: "STATION_NOT_READY",
  ROUND_ABORTED: "ROUND_ABORTED",
  PENDING: "PENDING"
});

export const NTN_INSTRUMENT_CONFIG = {
  keepBand: { query: "AT+MKBAND?", prefix: "+MKBAND:", expected: "249", apply: "AT+MKBAND=249" },
  keepEarfcn: { query: "AT+MKEARFCN?", prefix: "+MKEARFCN:", expected: "1,1,196702", apply: "AT+MKEARFCN=1,1,196702" },
  allowAutoWriteRf: false,
  requireGnssLocation: false,
  ceregPollIntervalMs: 2000,
  ceregTimeoutMs: 45000,
  preAttachAtSteps: [],
  postAttachAtSteps: []
};

export const ITEM_ORDER = Object.freeze(["rs232", "gnss", "bt", "ntn", "flash"]);
export const BATCH_EXEC_ORDER = Object.freeze(["rs232", "flash", "ntn", "bt", "gnss"]);

const VALID_MODEM_FW_RE = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9][A-Za-z0-9_.-]{2,63}$/;

const FACTORY_EN = {
  "🔒 工厂测试": "🔒 Factory Test",
  "工厂测试授权验证": "Factory Test Authorization",
  "请输入产线工位授权密码进入工厂生产测试专页：": "Enter the station password to open the factory production test console:",
  "工位密码": "Station Password",
  "请输入授权密码": "Enter password",
  "取消": "Cancel",
  "验证并进入": "Verify & Open",
  "密码错误": "Incorrect password",
  "密码不能为空": "Password is required",
  "工位尚未配置授权口令": "Station password has not been provisioned",
  "连续输错次数过多，已临时冻结": "Too many failed attempts; temporarily locked",
  "NTN终端 工厂生产测试专页": "NTN Terminal · Factory Production Test",
  "🔒 锁定并返回配置台": "🔒 Lock & Return to Console",
  "串口未连接": "Serial Disconnected",
  "模式0 待确认": "Mode 0 Pending",
  "模式0 已锁定": "Mode 0 Locked",
  "蓝牙适配器检测中…": "Checking BT Adapter…",
  "本机蓝牙: 已就绪": "PC Bluetooth: Ready",
  "本机蓝牙: 未检测到 (手机辅助)": "PC Bluetooth: Absent (Phone Mode)",
  "波特率": "Baud Rate",
  "来料工作模式": "Incoming Board State",
  "已确认模式 0 / 已在维护态": "Confirmed Mode 0 / In Maint",
  "已确认可维护模式 1 (+++ 无损唤醒)": "Confirmed Maint-Enabled Mode 1 (+++)",
  "未知来料状态 (停在准备页核实)": "Unknown Incoming State (Verify First)",
  "出货模式策略": "Shipping Mode Policy",
  "要求模式 0 持久化出货 (量产默认)": "Require Persisted Mode 0 (Production)",
  "临时切模式 0 测试 (保留原出货态)": "Temporary RAM Mode 0 (Keep Original)",
  "选择并连接串口": "Select & Connect",
  "连接已授权串口": "Connect Authorized",
  "断开": "Disconnect",
  "🔄 换板 / 开启新一轮": "🔄 Swap Board / New Round",
  "⚙️ 综测仪频点准备": "⚙️ Provision Instrument RF",
  "扫码/工单SN (可选核对)": "Scanned / Order SN (Optional)",
  "蓝牙测试策略": "Bluetooth Test Mode",
  "自动检测本机蓝牙 (推荐)": "Auto Detect PC Bluetooth (Default)",
  "强制手机辅助连接 (连接跳变)": "Force Phone Mode (Link Transition)",
  "强制手机辅助连接 (8位令牌事务)": "Force Phone Mode (8-Hex Data Token)",
  "GNSS定位超时": "GNSS Fix Timeout",
  "▶ 一键开始全部测试 (自动进模式0)": "▶ Start Full Test (Mode 0)",
  "■ 停止测试": "■ Stop Test",
  "↻ 仅重测失败项": "↻ Retest Failed Only",
  "⬇ 导出当前 CSV": "⬇ Export Current CSV",
  "⬇ 导出当前 JSON": "⬇ Export Current JSON",
  "设备读回 SN": "Device Readback SN",
  "硅片 UID": "Silicon UID",
  "MCU 固件版本": "MCU Firmware",
  "NTN 模组 IMEI": "NTN Module IMEI",
  "目标蓝牙名称": "Target Bluetooth Name",
  "蓝牙 MAC 地址": "Bluetooth MAC",
  "总体测试结果 (OVERALL RESULT)": "OVERALL TEST RESULT",
  "等待开始测试": "Waiting to Start",
  "请确认来料模式并连接 RS232 串口后点击“一键开始全部测试”。": "Confirm incoming mode, connect RS232, and click Start Full Test.",
  "正在执行工厂测试…": "Factory Test Running…",
  "测试结果：OK": "RESULT: OK",
  "测试结果：FAILED": "RESULT: FAILED",
  "工位未准备": "STATION NOT READY",
  "本轮已中止": "ROUND ABORTED",
  "RS232 串口通信": "RS232 Serial Communication",
  "定位模块 (UM220 · UART2)": "GNSS Module (UM220 · UART2)",
  "蓝牙模块 (AC6323A · UART4)": "Bluetooth Module (AC6323A · UART4)",
  "NTN 卫星模块 (综测仪连接)": "NTN Satellite Module (Instrument)",
  "外部 Flash 存储测试 (BY25Q64ES · 8MiB)": "External Flash Storage (BY25Q64ES · 8MiB)",
  "待测试": "Pending",
  "测试中…": "Testing…",
  "● 通过": "● PASS",
  "✕ 未通过": "✕ FAIL",
  "单步重测": "Retest Item",
  "正常": "OK",
  "异常": "FAIL",
  "等待": "WAIT",
  "底层串口 AT 收发与蓝牙连接原始证据日志": "Raw Serial AT & Bluetooth Connection Evidence Log",
  "历史封存轮次记录": "Sealed Historical Test Rounds",
  "清空测试日志": "Clear Test Log",
  "电脑未检测到蓝牙适配器 —— 请使用测试手机连接": "No PC Bluetooth Adapter — Connect with Test Phone",
  "请使用产线测试手机搜索并连接以下唯一匹配的被测设备蓝牙名称：": "Use the test phone to scan and connect ONLY to the following target Bluetooth name:",
  "手机连上后电脑将通过串口实时识别连接状态并自动判定，无需人工点击通过。": "Once connected, the PC automatically detects the link over RS232 and judges PASS/FAIL.",
  "中止并判失败": "Abort & Mark FAIL",
  "启动本机蓝牙精确匹配连接": "Start PC Bluetooth Exact-Name Match",
  "已确认被测模块唯一蓝牙名称，请点击下方按钮在浏览器设备列表中选择该设备：": "Target Bluetooth name confirmed. Click below to select the device in the browser chooser:",
  "🔵 点击选择并验证本机蓝牙": "🔵 Select & Verify PC Bluetooth",
  "📱 改用手机辅助连接": "📱 Switch to Phone Mode",
  "留空则仅读取不强校SN": "Leave empty to read without strict SN check",
  "导出封存JSON": "Export Sealed JSON",
  "模式0确认与出货持久化": "Mode 0 confirmation & shipping persistence",
  "串口参数与帧校验": "Serial parameters & frame check",
  "硅片UID / 固件版本 / SN": "Silicon UID / Firmware / SN",
  "UART2 当轮双向探测 (NPL指令)": "UART2 bidirectional probe (NPL)",
  "校验和有效导航帧流 (nmea_ok)": "Valid checksummed NMEA stream (nmea_ok)",
  "新鲜卫星定位状态": "Fresh GNSS satellite fix",
  "UART4 NTNL通信与MAC": "UART4 NTNL link & MAC",
  "目标蓝牙名称 (当轮IMEI绑定)": "Target Bluetooth name (round IMEI bound)",
  "空中同板跨链路连接验证": "Over-the-air same-board cross-link check",
  "UART3 AT通信与固件版本": "UART3 AT link & firmware version",
  "模组 15位IMEI 与 SIM卡识别": "15-digit IMEI & SIM detection",
  "频段/频点只读核验 (249 / 196702)": "Band / EARFCN read-only check (249 / 196702)",
  "综测仪入网状态 (AT+CEREG?)": "Instrument registration status (AT+CEREG?)",
  "芯片识别与8MiB几何核验": "JEDEC ID & 8MiB geometry check",
  "FAL分区与离线队列自检": "FAL partitions & offline queue self-test",
  "ntn_spare 顶扇区(0x7FF000) 64B写读+4096B擦净": "ntn_spare top sector (0x7FF000) 64B R/W + 4096B erase",
  "测试已人工中止": "Test aborted by operator",
  "MCU本地AT应答不完整或JSON损坏": "Incomplete MCU local AT response or malformed JSON",
  "RS232 双向通信、硅片 UID 绑定及模式 0 校验通过": "RS232 bidirectional link, silicon UID binding, and Mode 0 check passed",
  "因 UART2 双向探测失败终止": "Stopped due to UART2 bidirectional probe failure",
  "因 UART2 双向探测失败跳过等待": "Skipped waiting due to UART2 bidirectional probe failure",
  "MCU固件缺少 nmea_ok 校验和统计字段": "MCU firmware lacks nmea_ok checksum counter field",
  "因导航语句流异常跳过等待": "Skipped waiting due to abnormal NMEA stream",
  "UART2 当轮双向握手与校验和帧流正常，但卫星定位超时（请检查 GNSS 天线或转发器信号）": "UART2 handshake and checksummed NMEA stream OK, but GNSS fix timed out (check GNSS antenna or repeater signal)",
  "UM220 当轮 UART2 双向通信、校验和帧流与新鲜卫星定位全部通过": "UM220 UART2 bidirectional link, checksummed NMEA stream, and fresh GNSS fix all passed",
  "AT+CGMR 未返回有效非空固件版本": "AT+CGMR did not return a valid non-empty firmware version",
  "AT+CGSN=1 未返回15位IMEI": "AT+CGSN=1 did not return a 15-digit IMEI",
  "MKBAND?/MKEARFCN? 查询返回错误": "MKBAND?/MKEARFCN? query returned an error",
  "注册被拒 (CEREG stat=3)": "Registration denied (CEREG stat=3)",
  "NTN 模组 UART3、严格版本、SIM 卡、只读频点与综测仪入网验证通过": "NTN module UART3, strict firmware version, SIM, read-only RF band/EARFCN, and instrument attach passed",
  "缺少本轮实读 15 位 NTN IMEI": "Missing 15-digit NTN IMEI read in this round",
  "测试前已被外部设备连接占用": "Bluetooth already occupied by an external device before test",
  "AT+MCUFLASH? 无有效应答": "No valid response from AT+MCUFLASH?",
  "旧版 MCU 固件不支持安全擦写契约 (已阻断)": "Legacy MCU firmware does not support safe erase/write contract (blocked)",
  "AT+MCUFLASHTEST=RUN 执行失败": "AT+MCUFLASHTEST=RUN failed",
  "外部 8MiB NOR Flash 几何契约、分区自检及 0x7FF000 顶扇区 64B 写读 / 4096B 还原通过": "External 8MiB NOR Flash geometry, FAL self-test, and 0x7FF000 top-sector 64B R/W + 4096B restore passed",
  "已封存上一轮并重置，可接入下一台被测板。": "Previous round sealed and reset. Ready for next DUT board.",
  "正在写入综测仪频段/频点并受控重启模组…": "Writing instrument band/EARFCN and performing controlled module reboot…",
  "人工点击停止测试": "Operator clicked Stop Test",
  "未完成": "Incomplete",
  "请先连接 RS232 串口": "Connect RS232 serial port first",
  "工厂测试正在执行中": "Factory test is already running",
  "请等待当前测试结束后再执行频点准备": "Wait for the current test to finish before RF provisioning",
  "effective=0 · 出货模式0已持久化": "effective=0 · Shipping Mode 0 persisted",
  "effective=0 · 临时RAM模式(保留原出货态)": "effective=0 · Temporary RAM Mode 0 (keep original)",
  "RS232 连续 4 帧校验未通过，请检查线缆或串口接触": "RS232 4-frame continuity check failed; check cable or serial connector",
  "测试期间检测到硅片 UID 非法(非24位HEX字符串)、不一致、缺失或发生复位": "Invalid (non-24-hex), mismatched, missing silicon UID or MCU reset detected during test",
  "GNSS 模块上电指令 AT+MCUPWR=GPS,1 失败": "GNSS power-on command AT+MCUPWR=GPS,1 failed",
  "UM220 当轮 UART2 双向握手失败（检查 GPS 供电及 PA3(TX)/PA4(RX) 焊接）": "UM220 UART2 bidirectional handshake failed (check GPS power and PA3/PA4 solder joints)",
  "读取 AT+MCUGNSS? 失败": "Failed to read AT+MCUGNSS?",
  "二次采样 AT+MCUGNSS? 失败": "Second AT+MCUGNSS? sample failed",
  "当前 MCU 固件未输出 nmea_ok 字段，请烧录 V1.1+ 候选固件": "Current MCU firmware does not report nmea_ok; flash V1.1+ candidate firmware",
  "UM220 未收到足够的校验和正确 RMC/GGA 导航帧或存在 CRC 错误": "UM220 did not receive enough valid checksummed RMC/GGA frames or had CRC errors",
  "NTN 模组上电指令 AT+MCUPWR=NTN,1 失败": "NTN module power-on command AT+MCUPWR=NTN,1 failed",
  "NTN 模组 UART3 AT 握手无响应（检查 PB15 供电及 PB4/PB5 焊接）": "NTN module UART3 AT handshake timed out (check PB15 power and PB4/PB5 solder joints)",
  "NTN 模组 AT 握手返回错误": "NTN module AT handshake returned an error",
  "NTN 模组关闭回显 (ATE0) 执行失败": "NTN module disable-echo (ATE0) failed",
  "读取 NTN 模组固件版本 (AT+CGMR) 失败或版本字段为空": "Failed to read NTN module firmware version (AT+CGMR) or version is empty",
  "读取 NTN 模组 15 位 IMEI (AT+CGSN=1) 失败": "Failed to read 15-digit NTN IMEI (AT+CGSN=1)",
  "读取 NTN 模组 15 位 IMEI 失败": "Failed to read 15-digit NTN IMEI",
  "查询 NTN 模组频段/频点失败（通信或指令错误，已阻断自动写参与复位）": "Failed to query NTN band/EARFCN (communication/command error; auto-write blocked)",
  "综测仪拒绝终端入网注册 (CEREG=3)": "Instrument rejected terminal registration (CEREG=3)",
  "蓝牙模块上电指令 AT+MCUPWR=BT,1 失败": "Bluetooth power-on command AT+MCUPWR=BT,1 failed",
  "当前蓝牙处于 MANUAL 手动命名模式，量产默认工单要求 AUTO (NTN-Terminal-<15位IMEI>)": "Bluetooth is in MANUAL name mode; production default requires AUTO (NTN-Terminal-<15-digit IMEI>)",
  "未能获取本轮 NTN 15 位 IMEI，禁止在 AUTO 模式下豁免蓝牙名核验": "Missing 15-digit NTN IMEI for this round; cannot skip AUTO Bluetooth name check",
  "蓝牙 MAC 与本轮首次绑定不一致": "Bluetooth MAC does not match initial binding for this round",
  "未配置蓝牙连接执行器": "Bluetooth connection runner is not configured",
  "蓝牙空中连接验证失败": "Over-the-air Bluetooth connection check failed",
  "kvdb 就绪 · store_forward 就绪": "kvdb ready · store_forward ready",
  "读取外部 Flash 芯片信息失败": "Failed to read external Flash chip info",
  "外部 NOR Flash 芯片型号或 8MiB 容量校验不通过（检查 QSPI 焊接）": "External NOR Flash chip model or 8MiB capacity check failed (check QSPI solder joints)",
  "外部 Flash 业务分区或离线存储队列初始化异常": "External Flash business partition or offline queue initialization failed",
  "当前 MCU 固件未声明 factory_v2 能力，为防止旧固件误擦写已停测，请先升级 V1.1+ 候选固件": "MCU firmware lacks factory_v2 capability; stopped to prevent unsafe erase/write (upgrade to V1.1+ firmware)",
  "ntn_spare 顶扇区擦写测试指令失败或被权限守卫拒绝": "ntn_spare top-sector erase/write command failed or rejected by guard",
  "蓝牙固件不支持跨链路令牌核验": "Bluetooth firmware does not support cross-link token check",
  "当前 AC63 蓝牙固件不支持 NTNL_INFO_EXT 4B 令牌回传，请烧录候选蓝牙固件": "Current AC63 Bluetooth firmware lacks NTNL_INFO_EXT 4B token echo; flash candidate BT firmware",
  "蓝牙同板跨链路校验未通过": "Bluetooth same-board cross-link verification failed",
  "未完成目标蓝牙选择": "Target Bluetooth selection was not completed",
  "本机蓝牙连接异常": "PC Bluetooth connection error",
  "起始蓝牙 POLL 请求编号无效": "Invalid initial Bluetooth POLL request ID",
  "已人工中止手机蓝牙连接等待": "Operator aborted phone Bluetooth connection wait",
  "测试员中止了手机辅助蓝牙连接测试": "Operator aborted phone-assisted Bluetooth test",
  "手机辅助等待期间检测到蓝牙 MAC 变化": "Bluetooth MAC changed while waiting for phone assist",
  "手机辅助主动 POLL 校验未通过": "Phone-assist active POLL check failed",
  "手机连接或8位令牌数据事务超时 (60s)": "Phone connection or 8-hex token transaction timed out (60s)",
  "手机连接等待超时 (60s)": "Phone connection wait timed out (60s)"
};

const FACTORY_EN_TO_ZH = Object.fromEntries(Object.entries(FACTORY_EN).map(([zh, en]) => [en, zh]));

const FACTORY_DYNAMIC_EN_RULES = [
  [/^(\d+)\s+(\S+)\s*·\s*4\/4帧 OK\s*·\s*RTT\s*(\d+)ms$/, "$1 $2 · 4/4 frames OK · RTT $3ms"],
  [/^串口参数不匹配：期望\s*(.+?)，读回\s*(.+)$/, "Serial parameter mismatch: expected $1, readback $2"],
  [/^UID:(\S+)\s*·\s*(.+?)\s*·\s*SN:\(未写\)$/, "UID:$1 · $2 · SN:(empty)"],
  [/^设备 SN 核对不一致：工单扫码\s*(.+?)，设备读回\s*(.+)$/, (m, e, a) => `Device SN mismatch: scanned ${e}, readback ${a === "(未写入)" ? "(empty)" : a}`],
  [/^当轮双向应答正常\s*\((.+)\)$/, "Bidirectional probe OK ($1)"],
  [/^双向探测失败\s*\((.+)\)$/, "Bidirectional probe failed ($1)"],
  [/^校验通过帧\s*\+(\d+)\s*\/\s*\+(\d+)B\s*·\s*CRC错\+(\d+)$/, "Valid frames +$1 / +$2B · CRC err +$3"],
  [/^等待新鲜定位…\s*sats=(\S+)\s*\(剩余\s*(\d+)s\)$/, "Waiting for fresh fix… sats=$1 ($2s left)"],
  [/^超时未获当轮有效定位\s*\(sats=(\S+),\s*valid=(\S+)\)$/, "Timed out waiting for fresh fix (sats=$1, valid=$2)"],
  [/^已定位\s*sats=(\S+)\s*\((.+)\)$/, "Fixed sats=$1 ($2)"],
  [/^UID\/boot_id 异常\s*\((.+)\)$/, "UID/boot_id anomaly ($1)"],
  [/^扫码\s*(.+?)\s*≠\s*读回\s*(.+)$/, (m, e, a) => `Scanned SN ${e} ≠ readback ${a === "(空)" ? "(empty)" : a}`],
  [/^UART3 正常\s*·\s*(.+)$/, "UART3 OK · $1"],
  [/^IMEI:(\S+)\s*·\s*SIM:无响应$/, "IMEI:$1 · SIM:No response"],
  [/^已识别 SIM 卡但处于锁卡状态\s*\((.+)\)$/, "SIM detected but locked ($1)"],
  [/^未识别到就绪 SIM 卡\s*\((.+?)，请检查 SIM 卡插卡或卡座焊接\)$/, "Ready SIM not detected ($1; check SIM card or socket solder joints)"],
  [/^响应格式错误\s*\(BAND=(.+?),\s*EARFCN=(.+)\)$/, (m, b, e) => `Malformed response (BAND=${b === "空" ? "empty" : b}, EARFCN=${e === "空" ? "empty" : e})`],
  [/^NTN 频段\/频点响应格式非法\s*\(BAND=(.+?),\s*EARFCN=(.+)\)，未执行任何写参$/, (m, b, e) => `Invalid NTN band/EARFCN response (BAND=${b === "空" ? "empty" : b}, EARFCN=${e === "空" ? "empty" : e}); no write performed`],
  [/^频点不符\s*\(读回\s*(.+?)\s*\/\s*(.+)\)$/, "Band/EARFCN mismatch (readback $1 / $2)"],
  [/^模组当前频点\s*\((.+?)\)\s*与综测仪要求\s*\((.+?)\)\s*不符，请先点击“综测仪频点准备”完成配置$/, "Current RF ($1) does not match instrument requirement ($2); click Provision Instrument RF first"],
  [/^搜网中\s*stat=(\S+)\s*\(剩余\s*(\d+)s\)$/, "Searching network stat=$1 ($2s left)"],
  [/^超时未入网\s*\(CEREG stat=(.+)\)$/, (m, s) => `Timed out waiting for attach (CEREG stat=${s === "无" ? "none" : s})`],
  [/^综测仪入网超时\s*\(CEREG=(.+?)\)，请检查射频测试线或综测仪小区开关$/, "Instrument attach timed out (CEREG=$1); check RF cable or instrument cell state"],
  [/^已入网\s*\(CEREG stat=(\d+)\s*(本地|漫游)\)$/, (m, s, kind) => `Attached (CEREG stat=${s} ${kind === "漫游" ? "roaming" : "home"})`],
  [/^扩展仪表指令未通过:\s*(.+)$/, "Extended instrument command failed: $1"],
  [/^仪表测试项\s*(.+?)\s*未达标$/, "Instrument test item $1 did not pass"],
  [/^入网前仪表配置指令\s*(.+?)\s*执行失败$/, "Pre-attach instrument command $1 failed"],
  [/^在线\s*\(age=(\S+)ms\s*·\s*MAC\s*(.+)\)$/, "Online (age=$1ms · MAC $2)"],
  [/^异常\s*\((.+)\)$/, "Fault ($1)"],
  [/^MCU 与蓝牙芯片 UART4 \(PB6\/PB7\) 主动 POLL 未通过：(.+)$/, "MCU-to-BT UART4 (PB6/PB7) active POLL failed: $1"],
  [/^(.+?)\s*\(IMEI三方一致\)$/, (m, n) => `${n === "(空)" ? "(empty)" : n} (IMEI 3-way match)`],
  [/^(.+?)\s*\(手动工单\)$/, (m, n) => `${n === "(空)" ? "(empty)" : n} (manual order)`],
  [/^当前为手动命名\s*\((.+)\)$/, "Currently manual BT name ($1)"],
  [/^蓝牙广播名或缓存 IMEI 不一致：期望\s*(.+?)，实际\s*(.+)$/, "BT name or cached IMEI mismatch: expected $1, actual $2"],
  [/^被测蓝牙\s*(.+?)\s*测试前已处于连接态\s*\(flags=(\S+)\)，请先断开外部设备后重测$/, "Target BT $1 already connected before test (flags=$2); disconnect external device and retry"],
  [/^正在按名称\s*(.+?)\s*建立同板闭环验证…$/, "Establishing same-board cross-link check for $1…"],
  [/^(.+?)\s*·\s*JEDEC\s*(\S+)\s*·\s*(\S+)MiB\s*\/\s*扇区(\S+)B$/, (m, chip, j, sz, sec) => `${chip === "未知" ? "Unknown" : chip} · JEDEC ${j === "无" ? "none" : j} · ${sz}MiB / Sector ${sec}B`],
  [/^(\S+)\s*\(off=(\S+)\)\s*·\s*64B写读\+4096B还原\+邻区64B完好\s*\((\S+)ms\)$/, "$1 (off=$2) · 64B R/W + 4096B restore + neighbor 64B intact ($3ms)"],
  [/^失败阶段\s*(\S+)\s*\((.+)\)$/, "Failed stage $1 ($2)"],
  [/^ntn_spare 顶扇区\s*\((.+?)\)\s*校验未通过，阶段=(.+)$/, "ntn_spare top sector ($1) verification failed at stage=$2"],
  [/^频点准备完成：BAND=(.+?)\s*\/\s*EARFCN=(.+)$/, "RF provisioning complete: BAND=$1 / EARFCN=$2"],
  [/^来源:\s*(.+?)\s*·\s*MAC:\s*(.+)$/, "Source: $1 · MAC: $2"],
  [/^需执行数据事务：请向 BLE 0xAE10 写入 4B 十六进制 (\S+)，或经 SPP CTRL2 发送 AT\+MCUBTTOKEN=(\S+)$/, "Data token required: write 4B hex $1 to BLE 0xAE10, or send AT+MCUBTTOKEN=$2 over SPP CTRL2"],
  [/^● 正在通过串口实时检测模块蓝牙连接状态…\s*剩余等待:\s*(\d+)\s*秒$/, "● Monitoring module BT link via RS232… $1s remaining"],
  [/^本机蓝牙同板四证闭环通过\s*\(BLE flags=(\S+)\s*·\s*令牌\s*(\S+)\)$/, "PC Bluetooth 4-way same-board check passed (BLE flags=$1 · token $2)"],
  [/^手机蓝牙连接已确认\s*\((\S+)\s*连接跳变\s*·\s*未执行空口数据事务\)$/, "Phone Bluetooth link confirmed ($1 link transition · no over-the-air token)"],
  [/^手机已连接且 8 位令牌数据事务已确认\s*\((.+?)\s*·\s*(\S+)\)$/, "Phone connected and 8-hex token verified ($1 · $2)"],
  [/^未搜索到目标蓝牙\s*(.+?)\s*或人工取消了浏览器设备选择框$/, "Target Bluetooth $1 not found or browser device chooser cancelled"],
  [/^本机蓝牙连接失败:\s*(.+)$/, "PC Bluetooth connection failed: $1"],
  [/^未在规定时间内收到手机向\s*(.+?)\s*写入的 8 位令牌\s*(\S+)$/, "Timed out waiting for phone to write 8-hex token $2 to $1"],
  [/^在规定时间内未检测到手机连入\s*(.+)$/, "Timed out waiting for phone to connect to $1"]
];

export function formatFactoryDisplayText(raw, isEn) {
  const text = String(raw ?? "");
  if (!isEn || !text) return text;
  if (Object.prototype.hasOwnProperty.call(FACTORY_EN, text)) {
    return FACTORY_EN[text];
  }
  for (const [pattern, replacement] of FACTORY_DYNAMIC_EN_RULES) {
    if (pattern.test(text)) {
      return text.replace(pattern, replacement);
    }
  }
  return text;
}

function hexToBytes(hex) {
  const clean = String(hex ?? "").trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(clean)) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToLowerHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function bytesToUpperHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function randomNonTrivial4Bytes(excludeUpperHex = "") {
  const buf = new Uint8Array(4);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    if (globalThis.crypto?.getRandomValues) {
      globalThis.crypto.getRandomValues(buf);
    } else {
      const seed = (Date.now() + attempt * 0x9e3779b9) >>> 0;
      buf[0] = (seed >>> 24) & 0xff;
      buf[1] = (seed >>> 16) & 0xff;
      buf[2] = (seed >>> 8) & 0xff;
      buf[3] = (seed ^ 0x5a) & 0xff;
    }
    const hex = bytesToUpperHex(buf);
    if (hex !== "00000000" && hex !== "FFFFFFFF" && hex !== excludeUpperHex) {
      return { bytes: buf, hex };
    }
  }
  const fallback = Uint8Array.of(0x5a, 0xa5, 0x3c, 0xc3);
  return { bytes: fallback, hex: bytesToUpperHex(fallback) };
}

function makeClassifiedError(message, category = RESULT_CATEGORY.DUT_TEST_FAIL, code = category) {
  const err = new Error(message);
  err.failureClass = category;
  err.code = code;
  return err;
}

export async function deriveFactoryHashBytes(password, saltBytes, iterations = 100000) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("当前环境不支持 Web Crypto PBKDF2");
  const key = await subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password ?? "")),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations },
    key,
    256
  );
  return new Uint8Array(bits);
}

export async function createPasswordVerifier(password, saltBytes = null, iterations = 100000) {
  const salt = saltBytes ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const hashBytes = await deriveFactoryHashBytes(password, salt, iterations);
  return {
    saltHex: bytesToLowerHex(salt),
    iterations,
    hashHex: bytesToLowerHex(hashBytes),
    provisioned: true
  };
}

export async function verifyFactoryPassword(password, verifier = DEFAULT_AUTH_VERIFIER) {
  if (!verifier || verifier.provisioned === false) return false;
  if (typeof password !== "string" || password.length === 0) return false;
  const salt = hexToBytes(verifier.saltHex);
  const expected = hexToBytes(verifier.hashHex);
  const actual = await deriveFactoryHashBytes(password, salt, verifier.iterations);
  return constantTimeEqual(actual, expected);
}

export class FactoryAuthGate {
  constructor(options = {}) {
    this.verifier = options.verifier ?? DEFAULT_AUTH_VERIFIER;
    this.maxFailures = options.maxFailures ?? 5;
    this.lockoutMs = options.lockoutMs ?? 60_000;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60_000;
    this.now = options.now ?? (() => Date.now());
    this.unlocked = false;
    this.failedAttempts = 0;
    this.lockedUntilMs = 0;
    this.lastActiveMs = 0;
  }

  isProvisioned() {
    return Boolean(this.verifier && this.verifier.provisioned !== false);
  }

  isLockedOut() {
    return this.now() < this.lockedUntilMs;
  }

  remainingLockoutSeconds() {
    const rem = this.lockedUntilMs - this.now();
    return rem > 0 ? Math.ceil(rem / 1000) : 0;
  }

  markUnlocked() {
    this.unlocked = true;
    this.failedAttempts = 0;
    this.lockedUntilMs = 0;
    this.lastActiveMs = this.now();
  }

  async verify(password) {
    if (!this.isProvisioned()) {
      return {
        ok: false,
        unprovisioned: true,
        locked: false,
        remainingSeconds: 0,
        attemptsLeft: 0
      };
    }
    if (this.isLockedOut()) {
      return {
        ok: false,
        locked: true,
        remainingSeconds: this.remainingLockoutSeconds(),
        attemptsLeft: 0
      };
    }
    const ok = await verifyFactoryPassword(password, this.verifier);
    if (ok) {
      this.markUnlocked();
      return { ok: true, locked: false, remainingSeconds: 0, attemptsLeft: this.maxFailures };
    }
    this.failedAttempts += 1;
    if (this.failedAttempts >= this.maxFailures) {
      this.lockedUntilMs = this.now() + this.lockoutMs;
      this.failedAttempts = 0;
      return {
        ok: false,
        locked: true,
        remainingSeconds: this.remainingLockoutSeconds(),
        attemptsLeft: 0
      };
    }
    return {
      ok: false,
      locked: false,
      remainingSeconds: 0,
      attemptsLeft: this.maxFailures - this.failedAttempts
    };
  }

  touch() {
    if (this.unlocked) this.lastActiveMs = this.now();
  }

  checkIdleExpired() {
    if (!this.unlocked) return false;
    if (this.now() - this.lastActiveMs >= this.idleTimeoutMs) {
      this.lock();
      return true;
    }
    return false;
  }

  lock() {
    this.unlocked = false;
    this.lastActiveMs = 0;
  }
}

export function buildFactoryAtBytes(command) {
  const clean = String(command ?? "").trim();
  if (!clean || /[\r\n]/.test(clean) || !/^AT[A-Za-z0-9+?=,_.:/-]*$/i.test(clean)) {
    throw new Error(`非法AT指令: ${clean}`);
  }
  const normalized = clean.toUpperCase().startsWith("AT+")
    ? `AT+${clean.slice(3)}`
    : clean.toUpperCase();
  return buildTextBytes(normalized, "\r\n");
}

export function parseModemFirmware(lines) {
  const list = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  let fallback = null;
  let sawFirmwareTag = false;
  for (const raw of list) {
    const line = String(raw ?? "").trim();
    if (!line) continue;
    if (/^(AT\+CGMR|ATI|OK|ERROR|\+CM[ES] ERROR:.*|RDY|BOOT|NORMAL POWER DOWN|ENTER DEEPSLEEP|EXIT DEEPSLEEP)$/i.test(line)) {
      continue;
    }
    if (/^[+*^]/.test(line)) {
      const cgmrMatch = line.match(/^\+CGMR\s*:\s*(.*)$/i);
      if (cgmrMatch) {
        const candidate = cgmrMatch[1].trim().replace(/^"|"$/g, "");
        return VALID_MODEM_FW_RE.test(candidate) ? candidate : null;
      }
      continue;
    }
    const fwMatch = line.match(/^firmware\s*:\s*(.*)$/i);
    if (fwMatch) {
      sawFirmwareTag = true;
      const candidate = fwMatch[1].trim().replace(/^"|"$/g, "");
      return VALID_MODEM_FW_RE.test(candidate) ? candidate : null;
    }
    if (/^[A-Za-z0-9_.-]+\s*:/.test(line)) {
      // Never treat hardware:/rfe:/boot:/dsp:/model: key-value lines as firmware version.
      continue;
    }
    if (!fallback && VALID_MODEM_FW_RE.test(line)) {
      fallback = line;
    }
  }
  return sawFirmwareTag ? null : fallback;
}

export function parseModemImei(lines) {
  const list = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  const tagCandidates = [];
  const bareCandidates = [];
  let tagLineCount = 0;
  let sawOk = false;

  for (const raw of list) {
    const line = String(raw ?? "").trim();
    if (!line) continue;
    if (/^AT\+CGSN(?:=\d+)?$/i.test(line)) continue;
    if (/^(?:ERROR|\+CME\s+ERROR\s*:|\+CMS\s+ERROR\s*:)/i.test(line)) return null;
    if (line.toUpperCase() === "OK") {
      sawOk = true;
      continue;
    }
    if (sawOk) return null;

    if (/^\+CGSN\s*:/i.test(line)) {
      tagLineCount += 1;
      const m = line.match(/^\+CGSN\s*:\s*(?:"(\d{15})"|(\d{15}))$/i);
      if (!m) return null;
      const val = m[1] ?? m[2];
      if (/^(\d)\1{14}$/.test(val)) return null;
      tagCandidates.push(val);
      continue;
    }
    if (/^"?\d{15}"?$/.test(line)) {
      const m = line.match(/^(?:"(\d{15})"|(\d{15}))$/);
      if (!m) return null;
      const val = m[1] ?? m[2];
      if (/^(\d)\1{14}$/.test(val)) return null;
      bareCandidates.push(val);
    }
  }

  /* If any +CGSN: tag is present, require a single unique valid tagged IMEI and never fall back to bare digits. */
  if (tagLineCount > 0) {
    return (tagLineCount === 1 && tagCandidates.length === 1 && bareCandidates.length === 0)
      ? tagCandidates[0]
      : null;
  }
  return bareCandidates.length === 1 ? bareCandidates[0] : null;
}

export function parseExactCpinState(lines) {
  const list = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  for (const raw of list) {
    const match = String(raw ?? "").trim().match(/^\+CPIN\s*:\s*([^\r\n]+)$/i);
    if (match) return match[1].trim().toUpperCase();
  }
  return null;
}

export function parsePrefixedValue(lines, prefix) {
  const list = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  const upperPrefix = prefix.toUpperCase();
  for (const raw of list) {
    const line = String(raw ?? "").trim();
    if (line.toUpperCase().startsWith(upperPrefix)) {
      const value = line.slice(prefix.length).trim().replace(/\s*,\s*/g, ",");
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function parseCeregQueryStat(lines) {
  const list = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  let latest = null;
  for (const raw of list) {
    const line = String(raw ?? "").trim();
    const match = line.match(/^\+CEREG\s*:\s*(\d+)\s*,\s*(\d+)(?:\s*,.*)?$/i);
    if (match) {
      latest = { mode: Number(match[1]), stat: Number(match[2]) };
    }
  }
  return latest;
}

export function isValidBtMac(mac) {
  if (typeof mac !== "string") return false;
  const text = mac.trim().toUpperCase();
  if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(text)) return false;
  return text !== "00:00:00:00:00:00" && text !== "FF:FF:FF:FF:FF:FF";
}

export function isValidMcuUid(uid) {
  if (typeof uid !== "string") return false;
  const text = uid.trim().toUpperCase();
  return /^[0-9A-F]{24}$/.test(text);
}

export function parseBtReqId16(val) {
  return typeof val === "number" && Number.isInteger(val) && val >= 1 && val <= 65535
    ? val
    : null;
}

function isFreshBtAge(val, maxMs = 3000) {
  return typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= maxMs;
}

export function validateBtActivePollIdent(ident, opts = {}) {
  const {
    maxAgeMs = 3000,
    prevReplyId = null,
    expectedMac = null
  } = opts;
  if (!ident || typeof ident !== "object") {
    return { ok: false, failureClass: RESULT_CATEGORY.DUT_TEST_FAIL, reason: "缺少有效蓝牙轮询 JSON 载荷" };
  }
  if (ident.poll_ok !== true) {
    if (ident.poll_ok === undefined) {
      return {
        ok: false,
        failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
        reason: "MCU 蓝牙主动 POLL 响应缺少 poll_ok=true 证明（疑似旧固件或缓存回包），拒绝放行"
      };
    }
    return {
      ok: false,
      failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
      reason: `MCU 主动 POLL 未收到本轮匹配 UART4 应答 (poll_ok=${JSON.stringify(ident.poll_ok)}, result=${ident.poll_result || "未知"})`
    };
  }
  const pollReqId = parseBtReqId16(ident.poll_req_id);
  const pollReplyId = parseBtReqId16(ident.poll_reply_id);
  const replyId = parseBtReqId16(ident.reply_id);
  if (pollReqId === null || pollReplyId === null || replyId === null || pollReqId !== pollReplyId || replyId !== pollReplyId) {
    return {
      ok: false,
      failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
      reason: `蓝牙 POLL 请求/应答编号不匹配或无效 (req=${JSON.stringify(ident.poll_req_id)}, poll_reply=${JSON.stringify(ident.poll_reply_id)}, reply=${JSON.stringify(ident.reply_id)})`
    };
  }
  if (ident.poll_result !== "OK") {
    return {
      ok: false,
      failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
      reason: `蓝牙 POLL 结果非 OK (${JSON.stringify(ident.poll_result)})`
    };
  }
  if (ident.link_version !== 1 || ident.state === "LINK_TIMEOUT" || !isFreshBtAge(ident.reply_age_ms, maxAgeMs)) {
    return {
      ok: false,
      failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
      reason: `蓝牙 UART4 链路离线或状态超龄 (link=${ident.link_version}, state=${ident.state || "空"}, age=${ident.reply_age_ms ?? "空"})，拒绝凭缓存 MAC 放行`
    };
  }
  if (!isValidBtMac(ident.mac)) {
    const macDesc = typeof ident.mac === "string" ? (ident.mac.trim() || "空") : JSON.stringify(ident.mac);
    return {
      ok: false,
      failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
      reason: `回读蓝牙 MAC 缺失或格式/类型非法 (${macDesc})，拒绝继续或放行`
    };
  }
  const cleanMac = ident.mac.trim().toUpperCase();
  if (expectedMac && cleanMac !== expectedMac.trim().toUpperCase()) {
    return {
      ok: false,
      swappedMac: cleanMac,
      failureClass: RESULT_CATEGORY.ROUND_ABORTED,
      reason: `蓝牙 MAC 变化 (${expectedMac} -> ${cleanMac})`
    };
  }
  if (prevReplyId !== null && prevReplyId !== undefined && replyId === prevReplyId) {
    return {
      ok: false,
      failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
      reason: `蓝牙 POLL 未取得新的 UART4 应答编号 (reply_id=${replyId})，疑似链路未刷新`
    };
  }
  return { ok: true, replyId, mac: cleanMac };
}

function viewToUint8Array(dataViewOrBuf) {
  if (dataViewOrBuf instanceof Uint8Array) return dataViewOrBuf;
  if (ArrayBuffer.isView(dataViewOrBuf)) {
    return new Uint8Array(dataViewOrBuf.buffer, dataViewOrBuf.byteOffset, dataViewOrBuf.byteLength);
  }
  if (dataViewOrBuf instanceof ArrayBuffer) {
    return new Uint8Array(dataViewOrBuf);
  }
  return new Uint8Array(0);
}

export class FactoryAtRunner {
  constructor(client, options = {}) {
    this.client = client;
    this.appendLog = options.appendLog ?? null;
    this.onEvidence = options.onEvidence ?? null;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.busyDelayMs = options.busyDelayMs ?? 300;
    this.maxBusyRetries = options.maxBusyRetries ?? 3;
    this.decoder = new TextDecoder();
    this.streamBuffer = "";
    this.activeTx = null;
    this.queue = Promise.resolve();
    this.aborted = false;
    this.streamEpoch = 1;
    this.onRx = event => this.handleBytes(event.detail);
    this.onState = event => {
      if (!event.detail?.connected) {
        this.resetStream("串口连接已断开", "DISCONNECTED");
      }
    };
    this.client.addEventListener("rx", this.onRx);
    this.client.addEventListener("state", this.onState);
  }

  dispose() {
    this.abort("工厂测试已退出");
    this.client.removeEventListener("rx", this.onRx);
    this.client.removeEventListener("state", this.onState);
  }

  resetStream(reason = "轮次已重置", code = "DISCONNECTED") {
    this.streamEpoch += 1;
    this.decoder = new TextDecoder();
    this.streamBuffer = "";
    if (this.activeTx) {
      this.activeTx.reject(this.makeError(reason, code));
    }
  }

  resetAbort() {
    this.aborted = false;
  }

  abort(reason = "测试已停止") {
    this.aborted = true;
    if (this.activeTx) {
      this.activeTx.reject(this.makeError(reason, "ABORTED", {
        failureClass: RESULT_CATEGORY.ROUND_ABORTED
      }));
    }
  }

  makeError(message, code, extra = {}) {
    const error = new Error(message);
    error.code = code;
    if (!extra.failureClass) {
      if (code === "ABORTED" || code === "DISCONNECTED") {
        error.failureClass = RESULT_CATEGORY.ROUND_ABORTED;
      } else {
        error.failureClass = RESULT_CATEGORY.DUT_TEST_FAIL;
      }
    }
    Object.assign(error, extra);
    return error;
  }

  handleBytes(bytes) {
    const epoch = this.streamEpoch;
    const chunk = this.decoder.decode(bytes, { stream: true });
    if (epoch !== this.streamEpoch) return;
    this.streamBuffer += chunk;
    const lines = this.streamBuffer.split(/\r\n|\r|\n/);
    this.streamBuffer = lines.pop() ?? "";
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      this.onEvidence?.("RX", line);
      if (this.activeTx && this.activeTx.epoch === this.streamEpoch) {
        this.activeTx.onLine(line);
      }
    }
  }

  async sendRaw(bytes, note = "RAW") {
    if (this.aborted) throw this.makeError("测试已停止", "ABORTED");
    if (!this.client.connected) throw this.makeError("串口未连接", "DISCONNECTED");
    const text = new TextDecoder().decode(bytes).replace(/\r\n$/g, "");
    this.onEvidence?.("TX", text || `(${note})`);
    await this.client.write(bytes);
    this.appendLog?.("TX", bytes, note);
  }

  exec(command, options = {}) {
    const run = () => this.execWithBusyRetry(command, options);
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async execWithBusyRetry(command, options = {}) {
    const maxRetries = options.retryOnBusy === false ? 0 : (options.maxBusyRetries ?? this.maxBusyRetries);
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (this.aborted) throw this.makeError("测试已停止", "ABORTED");
      const result = await this.execOnce(command, options);
      if (!result.ok && result.mcuErrorCode === 6 && attempt < maxRetries) {
        this.onEvidence?.("INFO", `${command} 收到 +MCUERROR:6 (通道暂忙)，${this.busyDelayMs}ms 后重试 (${attempt + 1}/${maxRetries})`);
        await this.sleep(this.busyDelayMs);
        continue;
      }
      return result;
    }
    throw this.makeError(`${command} 设备持续忙`, "BUSY");
  }

  execOnce(command, options = {}) {
    if (this.aborted) return Promise.reject(this.makeError("测试已停止", "ABORTED"));
    if (!this.client.connected) return Promise.reject(this.makeError("串口未连接", "DISCONNECTED"));
    if (/QUEUECLR/i.test(command)) {
      return Promise.reject(this.makeError("工厂测试严禁调用清队列命令", "FORBIDDEN_CMD"));
    }
    const timeoutMs = options.timeoutMs ?? 2000;
    const expectPrefix = options.expectPrefix ?? null;
    const requireMatch = options.requireMatch ?? Boolean(expectPrefix || options.lineMatcher);
    const lineMatcher = options.lineMatcher ?? null;
    const bytes = buildFactoryAtBytes(command);
    const upperCmd = command.trim().toUpperCase();
    const startedAt = this.now();
    const txEpoch = this.streamEpoch;

    return new Promise((resolve, reject) => {
      const lines = [];
      let json = null;
      let matched = !requireMatch;
      let mcuErrorCode = null;
      let settled = false;

      const finish = (fn, payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.activeTx === tx) this.activeTx = null;
        fn(payload);
      };

      const timer = setTimeout(() => {
        finish(reject, this.makeError(`${command} 响应超时 (${timeoutMs}ms)`, "AT_TIMEOUT", {
          command,
          lines: [...lines]
        }));
      }, timeoutMs);

      const tx = {
        command,
        epoch: txEpoch,
        reject: err => finish(reject, err),
        onLine: line => {
          if (txEpoch !== this.streamEpoch) return;
          if (line.toUpperCase() === upperCmd) return;
          const errMatch = line.match(/^\+MCUERROR:(\d+)$/);
          if (errMatch) {
            mcuErrorCode = Number(errMatch[1]);
            lines.push(line);
            return;
          }
          if (expectPrefix) {
            const prefixes = Array.isArray(expectPrefix) ? expectPrefix : [expectPrefix];
            for (const pfx of prefixes) {
              if (line.startsWith(`${pfx}:`)) {
                const parsed = extractJsonResponse(line, pfx);
                if (parsed !== null) {
                  json = parsed;
                  matched = true;
                } else {
                  matched = true;
                }
              }
            }
          }
          if (lineMatcher && lineMatcher(line)) {
            matched = true;
          }
          if (line === "OK") {
            if (!matched) return;
            finish(resolve, {
              ok: true,
              command,
              statusLine: "OK",
              lines,
              json,
              mcuErrorCode,
              elapsedMs: Math.max(1, this.now() - startedAt)
            });
            return;
          }
          if (line === "ERROR" || /^\+CM[ES] ERROR:/i.test(line)) {
            finish(resolve, {
              ok: false,
              command,
              statusLine: line,
              lines,
              json,
              mcuErrorCode,
              elapsedMs: Math.max(1, this.now() - startedAt)
            });
            return;
          }
          lines.push(line);
        }
      };

      this.activeTx = tx;
      this.onEvidence?.("TX", command.trim());
      this.client.write(bytes).then(() => {
        this.appendLog?.("TX", bytes, "FACTORY_AT");
      }).catch(error => {
        finish(reject, this.makeError(`串口发送失败: ${error.message ?? error}`, "WRITE_ERROR"));
      });
    });
  }
}

function createEmptySummary() {
  return {
    deviceSn: "",
    mcuUid: "",
    mcuFw: "",
    mcuHw: "",
    otaBuildId: "",
    otaConfirmed: false,
    ntnFw: "",
    ntnImei: "",
    btName: "",
    btMac: "",
    btVerifyLevel: "",
    baudRate: 0
  };
}

function createInitialItemState() {
  return {
    rs232: {
      id: "rs232",
      num: "01",
      title: "RS232 串口通信",
      status: "idle",
      failureClass: RESULT_CATEGORY.PENDING,
      elapsedMs: 0,
      diagnosis: "",
      subchecks: [
        { key: "mode0", label: "模式0确认与出货持久化", value: "—", status: "wait" },
        { key: "baud", label: "串口参数与帧校验", value: "—", status: "wait" },
        { key: "identity", label: "硅片UID / 固件版本 / SN", value: "—", status: "wait" }
      ]
    },
    gnss: {
      id: "gnss",
      num: "02",
      title: "定位模块 (UM220 · UART2)",
      status: "idle",
      failureClass: RESULT_CATEGORY.PENDING,
      elapsedMs: 0,
      diagnosis: "",
      subchecks: [
        { key: "uart2", label: "UART2 当轮双向探测 (NPL指令)", value: "—", status: "wait" },
        { key: "stream", label: "校验和有效导航帧流 (nmea_ok)", value: "—", status: "wait" },
        { key: "fix", label: "新鲜卫星定位状态", value: "—", status: "wait" }
      ]
    },
    bt: {
      id: "bt",
      num: "03",
      title: "蓝牙模块 (AC6323A · UART4)",
      status: "idle",
      failureClass: RESULT_CATEGORY.PENDING,
      elapsedMs: 0,
      diagnosis: "",
      subchecks: [
        { key: "uart4", label: "UART4 NTNL通信与MAC", value: "—", status: "wait" },
        { key: "name", label: "目标蓝牙名称 (当轮IMEI绑定)", value: "—", status: "wait" },
        { key: "air", label: "空中同板跨链路连接验证", value: "—", status: "wait" }
      ]
    },
    ntn: {
      id: "ntn",
      num: "04",
      title: "NTN 卫星模块 (综测仪连接)",
      status: "idle",
      failureClass: RESULT_CATEGORY.PENDING,
      elapsedMs: 0,
      diagnosis: "",
      subchecks: [
        { key: "uart3", label: "UART3 AT通信与固件版本", value: "—", status: "wait" },
        { key: "imei", label: "模组 15位IMEI 与 SIM卡识别", value: "—", status: "wait" },
        { key: "rf", label: "频段/频点只读核验 (249 / 196702)", value: "—", status: "wait" },
        { key: "cereg", label: "综测仪入网状态 (AT+CEREG?)", value: "—", status: "wait" }
      ]
    },
    flash: {
      id: "flash",
      num: "05",
      title: "外部 Flash 存储测试 (BY25Q64ES · 8MiB)",
      status: "idle",
      failureClass: RESULT_CATEGORY.PENDING,
      elapsedMs: 0,
      diagnosis: "",
      subchecks: [
        { key: "jedec", label: "芯片识别与8MiB几何核验", value: "—", status: "wait" },
        { key: "fal", label: "FAL分区与离线队列自检", value: "—", status: "wait" },
        { key: "top64", label: "ntn_spare 顶扇区(0x7FF000) 64B写读+4096B擦净", value: "—", status: "wait" }
      ]
    }
  };
}

export function computeOverallResult(items, running = false, options = {}) {
  const list = ITEM_ORDER.map(id => items[id]);
  const passCount = list.filter(item => item.status === "pass").length;
  const failedItems = list.filter(item => item.status === "fail");
  const roundCategory = options.roundCategory ?? null;
  const signoffVerified = options.signoffVerified ?? true;

  if (running) {
    return {
      state: "running",
      verdict: "TESTING",
      resultCategory: RESULT_CATEGORY.PENDING,
      passCount,
      total: list.length,
      failedTitles: failedItems.map(item => item.title)
    };
  }
  if (roundCategory === RESULT_CATEGORY.ROUND_ABORTED) {
    return {
      state: "failed",
      verdict: "ABORTED",
      resultCategory: RESULT_CATEGORY.ROUND_ABORTED,
      passCount,
      total: list.length,
      failedTitles: failedItems.map(item => item.title)
    };
  }
  if (roundCategory === RESULT_CATEGORY.STATION_NOT_READY) {
    return {
      state: "failed",
      verdict: "STATION_NOT_READY",
      resultCategory: RESULT_CATEGORY.STATION_NOT_READY,
      passCount,
      total: list.length,
      failedTitles: failedItems.map(item => item.title)
    };
  }
  if (roundCategory === RESULT_CATEGORY.DUT_TEST_FAIL) {
    return {
      state: "failed",
      verdict: "FAILED",
      resultCategory: RESULT_CATEGORY.DUT_TEST_FAIL,
      passCount,
      total: list.length,
      failedTitles: failedItems.map(item => item.title)
    };
  }
  if (failedItems.length > 0) {
    const allStation = failedItems.every(i => i.failureClass === RESULT_CATEGORY.STATION_NOT_READY);
    const anyAbort = failedItems.some(i => i.failureClass === RESULT_CATEGORY.ROUND_ABORTED);
    const cat = anyAbort
      ? RESULT_CATEGORY.ROUND_ABORTED
      : allStation
        ? RESULT_CATEGORY.STATION_NOT_READY
        : RESULT_CATEGORY.DUT_TEST_FAIL;
    return {
      state: "failed",
      verdict: "FAILED",
      resultCategory: cat,
      passCount,
      total: list.length,
      failedTitles: failedItems.map(item => item.title)
    };
  }
  if (passCount === list.length && signoffVerified) {
    return {
      state: "ok",
      verdict: "OK",
      resultCategory: RESULT_CATEGORY.PASS,
      passCount,
      total: list.length,
      failedTitles: []
    };
  }
  return {
    state: "idle",
    verdict: "PENDING",
    resultCategory: RESULT_CATEGORY.PENDING,
    passCount,
    total: list.length,
    failedTitles: []
  };
}

export class FactoryTestEngine {
  constructor(options) {
    this.client = options.client;
    this.runner = options.runner;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.onUpdate = options.onUpdate ?? (() => {});
    this.onEvidence = options.onEvidence ?? (() => {});
    this.syncWorkMode = options.syncWorkMode ?? (() => {});
    this.btConnector = options.btConnector ?? null;
    this.instrumentConfig = options.instrumentConfig ?? NTN_INSTRUMENT_CONFIG;
    this.gnssSampleGapMs = options.gnssSampleGapMs ?? 1500;
    this.gnssPollIntervalMs = options.gnssPollIntervalMs ?? 2000;
    this.gnssTimeoutMs = options.gnssTimeoutMs ?? 60_000;
    this.btSyncSilenceMs = options.btSyncSilenceMs ?? 1600;
    this.btPhonePollMs = options.btPhonePollMs ?? 1000;
    this.btPhoneTimeoutMs = options.btPhoneTimeoutMs ?? 60_000;

    this.incomingMode = options.incomingMode ?? "mode0";
    this.shippingPolicy = options.shippingPolicy ?? "require_mode0_persisted";
    this.allowManualBtName = options.allowManualBtName ?? false;
    this.phoneVerifyLevel = options.phoneVerifyLevel ?? "LINK_TRANSITION";

    this.roundSeq = 0;
    this.roundId = "";
    this.roundToken = "";
    this.dutFingerprint = null;
    this.mcuFactoryV2 = null;
    this.initialQueueSnapshot = null;
    this.shippingModeStatus = "PENDING_VERIFY";
    this.rebootLoadMode = null;
    this.roundCategory = null;
    this.signoffVerified = false;
    this.roundEvidenceLogs = [];
    this.historyRounds = [];

    this.items = createInitialItemState();
    this.running = false;
    this.mode0Locked = false;
    this.totalElapsedMs = 0;
    this.expectedSn = "";
    this.btStrategy = "auto";
    this.summary = createEmptySummary();
  }

  recordRoundEvidence(tag, text) {
    const ts = new Date(this.now()).toISOString().slice(11, 23);
    this.roundEvidenceLogs.push(`[${ts}] [${this.roundId || "PREP"}] ${tag.padEnd(5)} ${text}`);
    if (this.roundEvidenceLogs.length > 1500) {
      this.roundEvidenceLogs.splice(0, this.roundEvidenceLogs.length - 1500);
    }
    this.onEvidence(tag, text);
  }

  hasAnyRoundData() {
    if (this.roundId || this.summary.deviceSn || this.summary.mcuUid || this.summary.ntnImei) return true;
    return ITEM_ORDER.some(id => this.items[id].status !== "idle");
  }

  sealCurrentRound(reason = "NEW_ROUND") {
    this.roundSeq += 1;
    if (this.hasAnyRoundData()) {
      const archived = this.buildSnapshotReport(this.roundEvidenceLogs, {
        sealed: true,
        sealedReason: reason,
        forceNonRelease: true
      });
      this.historyRounds.push(archived);
      if (this.historyRounds.length > 50) {
        this.historyRounds.splice(0, this.historyRounds.length - 50);
      }
    }
    this.roundId = "";
    this.roundToken = "";
    this.dutFingerprint = null;
    this.mcuFactoryV2 = null;
    this.initialQueueSnapshot = null;
    this.shippingModeStatus = "PENDING_VERIFY";
    this.rebootLoadMode = null;
    this.roundCategory = null;
    this.signoffVerified = false;
    this.roundEvidenceLogs = [];
    this.items = createInitialItemState();
    this.summary = createEmptySummary();
    this.mode0Locked = false;
    this.totalElapsedMs = 0;
  }

  resetAll(reason = "MANUAL_RESET") {
    this.runner.resetStream("手动开启新一轮", "ABORTED");
    this.sealCurrentRound(reason);
    this.onUpdate();
  }

  invalidateConnection(reason = "SERIAL_DISCONNECTED") {
    this.runner.resetStream("串口连接已断开", "DISCONNECTED");
    this.sealCurrentRound(reason);
    this.onUpdate();
  }

  setExpectedSn(nextSn) {
    const clean = String(nextSn ?? "").trim();
    if (clean !== this.expectedSn) {
      if (this.hasAnyRoundData() && !this.running) {
        this.sealCurrentRound("SCANNED_SN_CHANGED");
      }
      this.expectedSn = clean;
      this.onUpdate();
    }
  }

  allocateRoundIdentity() {
    this.roundSeq += 1;
    const randHex = randomNonTrivial4Bytes().hex;
    const seqText = String(this.roundSeq).padStart(4, "0");
    this.roundId = `R${seqText}-${randHex}`;
    this.roundToken = `R${seqText}_${randHex}`;
    return { seq: this.roundSeq, roundId: this.roundId, roundToken: this.roundToken };
  }

  setSubcheck(itemId, key, status, value, guardSeq = this.roundSeq) {
    if (guardSeq !== this.roundSeq) return;
    const item = this.items[itemId];
    const target = item.subchecks.find(entry => entry.key === key);
    if (target) {
      target.status = status;
      target.value = value;
    }
    this.onUpdate();
  }

  async sleepAbortable(ms, guardSeq = this.roundSeq) {
    const step = 100;
    let remaining = ms;
    while (remaining > 0) {
      if (this.runner.aborted || guardSeq !== this.roundSeq) {
        throw makeClassifiedError("测试已停止", RESULT_CATEGORY.ROUND_ABORTED, "ABORTED");
      }
      const slice = Math.min(remaining, step);
      await this.sleep(slice);
      remaining -= slice;
    }
  }

  async ensureMode0(guardSeq = this.roundSeq) {
    this.recordRoundEvidence("STEP", `前置准备：按来料策略 (${this.incomingMode}) 检查并进入模式 0 (全程零清队列)`);
    if (this.incomingMode === "unknown") {
      throw makeClassifiedError(
        "来料工作模式未确认：已停在准备页（请先按工单或经蓝牙可信配置通道核实模式与维护开关，防止未知 RAW 态混入串口字节）",
        RESULT_CATEGORY.STATION_NOT_READY
      );
    }

    let probe = null;
    let fromMaintWake = false;

    if (this.incomingMode === "mode1_maint") {
      fromMaintWake = true;
      this.recordRoundEvidence("INFO", "已选“可维护模式 1 来料”，执行 1.15s 静默 -> +++ -> 1.15s 静默 -> AT+MCUCFG=1 无损唤醒");
      if (!await this.client.waitForSilence(1150, 5000)) {
        throw makeClassifiedError(
          "串口持续有数据流，无法满足 +++ 前置 1.15s 静默保护窗口（0 字节已发送，原始队列完好）",
          RESULT_CATEGORY.STATION_NOT_READY
        );
      }
      await this.runner.sendRaw(new TextEncoder().encode("+++"), "PLUS3");
      if (!await this.client.waitForSilence(1150, 5000)) {
        throw makeClassifiedError(
          "发送 +++ 后 1.15s 静默窗口被打断，未确认进入维护会话",
          RESULT_CATEGORY.STATION_NOT_READY
        );
      }
      let enterRes;
      try {
        enterRes = await this.runner.exec("AT+MCUCFG=1", {
          expectPrefix: "+MCUAPPLY",
          timeoutMs: 2000
        });
      } catch (err) {
        if (err.code === "AT_TIMEOUT") {
          throw makeClassifiedError(
            "AT+MCUCFG=1 未应答（可能设备 pc_cfg_enabled 已禁用或非模式 1），已停止操作并保留原始数据",
            RESULT_CATEGORY.STATION_NOT_READY
          );
        }
        throw err;
      }
      if (!enterRes.ok || enterRes.json?.pc_config !== true) {
        throw makeClassifiedError(
          "模式 1 维护入口未确认 (pc_config!==true)，已停止测试并保留原始业务数据",
          RESULT_CATEGORY.STATION_NOT_READY
        );
      }
    }

    try {
      probe = await this.runner.exec("AT+MCUMODE?", {
        expectPrefix: "+MCUMODE",
        timeoutMs: 1200
      });
    } catch (error) {
      if (error.code === "AT_TIMEOUT") {
        throw makeClassifiedError(
          "AT+MCUMODE? 响应超时：已停止测试（严禁凭超时推断 RAW 或自动清队列；请核查串口线/波特率，若为可维护模式 1 请切换来料模式选项）",
          RESULT_CATEGORY.STATION_NOT_READY
        );
      }
      throw error;
    }

    if (!probe?.ok || typeof probe.json?.effective !== "number") {
      throw makeClassifiedError("读取 AT+MCUMODE? 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    // Read-only audit of pre-existing business queue (never cleared!).
    const statRes = await this.runner.exec("AT+MCUSTAT?", {
      expectPrefix: "+MCUSTAT",
      timeoutMs: 1500
    }).catch(() => null);
    if (statRes?.ok && statRes.json) {
      this.initialQueueSnapshot = {
        ramBlocks: Number(statRes.json.ram_blocks ?? 0),
        ramBytes: Number(statRes.json.ram_bytes ?? 0),
        buildingBytes: Number(statRes.json.building_bytes ?? 0),
        flashPending: Number(statRes.json.flash_pending ?? 0)
      };
    }

    if (this.shippingPolicy === "preserve_original") {
      if (probe.json.effective !== 0) {
        const tempRes = await this.runner.exec("AT+MCUMODE=0,RAM", {
          expectPrefix: "+MCUAPPLY",
          timeoutMs: 2000
        });
        if (!tempRes.ok || tempRes.json?.mode !== 0) {
          throw makeClassifiedError("临时切换 RAM 模式 0 (AT+MCUMODE=0,RAM) 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
        }
      }
      const verifyTemp = await this.runner.exec("AT+MCUMODE?", {
        expectPrefix: "+MCUMODE",
        timeoutMs: 1500
      });
      if (!verifyTemp.ok || verifyTemp.json?.effective !== 0) {
        throw makeClassifiedError("回读 AT+MCUMODE? 未确认 effective=0", RESULT_CATEGORY.DUT_TEST_FAIL);
      }
      if (guardSeq !== this.roundSeq) return { ok: false };
      this.mode0Locked = true;
      this.shippingModeStatus = "PENDING_VERIFY";
      this.rebootLoadMode = Number.isInteger(verifyTemp.json.saved) ? verifyTemp.json.saved : null;
      this.syncWorkMode(0);
      this.onUpdate();
      return { ok: true, fromMaintWake, shippingModeStatus: this.shippingModeStatus };
    }

    // Default mass-production policy: require Mode 0 persisted in kvdb.
    if (probe.json.effective !== 0 || probe.json.saved !== 0 || probe.json.persisted !== true) {
      const applyRes = await this.runner.exec("AT+MCUMODE=0", {
        expectPrefix: "+MCUAPPLY",
        timeoutMs: 2000
      });
      if (!applyRes.ok || applyRes.json?.state !== "APPLIED" || applyRes.json?.mode !== 0) {
        throw makeClassifiedError("发送 AT+MCUMODE=0 切换模式 0 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
      }
      if (applyRes.json?.persisted !== true) {
        this.shippingModeStatus = "PERSIST_FAILED";
        this.rebootLoadMode = Number.isInteger(applyRes.json?.saved) ? applyRes.json.saved : null;
        throw makeClassifiedError(
          `模式 0 出货配置持久化保存失败 (persisted=false，重启将加载模式 ${this.rebootLoadMode ?? "未知"})`,
          RESULT_CATEGORY.DUT_TEST_FAIL
        );
      }
    }

    const verifyRes = await this.runner.exec("AT+MCUMODE?", {
      expectPrefix: "+MCUMODE",
      timeoutMs: 1500
    });
    if (!verifyRes.ok || verifyRes.json?.effective !== 0) {
      throw makeClassifiedError("回读 AT+MCUMODE? 未确认 effective=0", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    if (verifyRes.json?.saved !== 0 || verifyRes.json?.persisted !== true) {
      this.shippingModeStatus = "PERSIST_FAILED";
      this.rebootLoadMode = Number.isInteger(verifyRes.json?.saved) ? verifyRes.json.saved : null;
      throw makeClassifiedError(
        `回读 AT+MCUMODE? 未确认出货模式 0 持久化 (saved=${verifyRes.json?.saved}, persisted=${verifyRes.json?.persisted})`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    if (guardSeq !== this.roundSeq) return { ok: false };
    this.mode0Locked = true;
    this.shippingModeStatus = "VERIFIED_MODE0_PERSISTED";
    this.rebootLoadMode = 0;
    this.syncWorkMode(0);
    this.onUpdate();
    return { ok: true, fromMaintWake, shippingModeStatus: this.shippingModeStatus };
  }

  async lockInitialDutFingerprint(guardSeq) {
    // Write volatile RAM round marker ONCE at round start; reset/reboot wipes it to "".
    const rndRes = await this.runner.exec(`AT+MCURND=${this.roundToken}`, {
      expectPrefix: "+MCURND",
      timeoutMs: 1500
    });
    if (!rndRes.ok || rndRes.json?.round !== this.roundToken) {
      throw makeClassifiedError(
        "写入 MCU RAM 轮次标记 (AT+MCURND) 失败，请确认已烧录 V1.1+ 产测候选固件",
        RESULT_CATEGORY.STATION_NOT_READY
      );
    }

    const capRes = await this.runner.exec("AT+MCUCAP?", {
      expectPrefix: "+MCUCAP",
      timeoutMs: 1500
    });
    this.mcuFactoryV2 = Boolean(capRes.ok && capRes.json?.factory_v2 === true);

    const verRes = await this.runner.exec("AT+MCUVER?", {
      expectPrefix: "+MCUVER",
      timeoutMs: 1500
    });
    const snRes = await this.runner.exec("AT+MCUSN?", {
      expectPrefix: "+MCUSN",
      timeoutMs: 1500
    });
    if (!verRes.ok || !verRes.json || !snRes.ok || !snRes.json) {
      throw makeClassifiedError(
        "读取设备硅片 UID / 版本 / SN 失败（固件缺少 uid 字段或串口响应异常）",
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    const otaRes = await this.runner.exec("AT+MCUOTASTAT?", {
      expectPrefix: "+MCUOTASTAT",
      timeoutMs: 1500
    }).catch(() => null);

    if (guardSeq !== this.roundSeq) return;
    if (!isValidMcuUid(verRes.json.uid)) {
      const uidDesc = typeof verRes.json.uid === "string" ? (verRes.json.uid.trim() || "空") : JSON.stringify(verRes.json.uid);
      throw makeClassifiedError(
        `读取设备硅片 UID 格式非法或类型无效 (${uidDesc})，要求 24 位十六进制字符串`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }
    const uid = verRes.json.uid.trim().toUpperCase();
    const deviceSn = String(snRes.json.sn ?? "");
    this.dutFingerprint = {
      roundToken: this.roundToken,
      uid,
      bootId: verRes.json.boot_id,
      deviceSn,
      btMac: "",
      btReplyId: null,
      ntnImei: ""
    };
    this.summary.mcuUid = uid;
    this.summary.deviceSn = deviceSn;
    this.summary.mcuFw = String(verRes.json.fw ?? "");
    this.summary.mcuHw = String(verRes.json.hw ?? "");
    if (otaRes?.ok && otaRes.json) {
      this.summary.otaBuildId = String(otaRes.json.build ?? "");
      this.summary.otaConfirmed = Boolean(otaRes.json.confirmed);
    }
  }

  async verifySameRoundAndDut(stageLabel = "复核") {
    if (!this.dutFingerprint) {
      throw makeClassifiedError("当前无有效绑定轮次，请开启新一轮完整测试", RESULT_CATEGORY.STATION_NOT_READY);
    }
    const fp = this.dutFingerprint;
    const rndRes = await this.runner.exec("AT+MCURND?", { expectPrefix: "+MCURND", timeoutMs: 1500 });
    const verRes = await this.runner.exec("AT+MCUVER?", { expectPrefix: "+MCUVER", timeoutMs: 1500 });
    const snRes = await this.runner.exec("AT+MCUSN?", { expectPrefix: "+MCUSN", timeoutMs: 1500 });
    const modeRes = await this.runner.exec("AT+MCUMODE?", { expectPrefix: "+MCUMODE", timeoutMs: 1500 });

    if (!rndRes.ok || !verRes.ok || !snRes.ok || !modeRes.ok) {
      throw makeClassifiedError(`${stageLabel}时读取设备身份状态失败`, RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const liveRound = String(rndRes.json?.round ?? "");
    const rawLiveUid = verRes.json?.uid;
    const liveBoot = verRes.json?.boot_id;
    const liveSn = String(snRes.json?.sn ?? "");

    if (!isValidMcuUid(rawLiveUid)) {
      const uidDesc = typeof rawLiveUid === "string" ? (rawLiveUid.trim() || "空") : JSON.stringify(rawLiveUid);
      throw makeClassifiedError(
        `${stageLabel}检测到硅片 UID 格式非法或类型无效 (${uidDesc})：要求 24 位十六进制字符串`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }
    const liveUid = rawLiveUid.trim().toUpperCase();
    if (liveUid !== fp.uid) {
      this.sealCurrentRound("DUT_UID_SWAPPED");
      throw makeClassifiedError(
        `${stageLabel}检测到硅片 UID 变化 (${fp.uid} -> ${liveUid || "空"})：已封存上一板并清空结果，请对新板执行完整全测`,
        RESULT_CATEGORY.ROUND_ABORTED,
        "ROUND_SEALED"
      );
    }
    if (liveRound !== fp.roundToken || liveBoot !== fp.bootId) {
      this.sealCurrentRound("DUT_REBOOT_DETECTED");
      throw makeClassifiedError(
        `${stageLabel}检测到 MCU RAM 轮次标记丢失或复位 (${fp.roundToken} -> ${liveRound || "空"})：单板曾发生重启，已封存本轮并作废继承资格`,
        RESULT_CATEGORY.ROUND_ABORTED,
        "ROUND_SEALED"
      );
    }
    if (liveSn !== fp.deviceSn) {
      this.sealCurrentRound("DUT_SN_CHANGED");
      throw makeClassifiedError(
        `${stageLabel}检测到设备 SN 变化 (${fp.deviceSn} -> ${liveSn})：已封存旧轮次`,
        RESULT_CATEGORY.ROUND_ABORTED,
        "ROUND_SEALED"
      );
    }
    if (modeRes.json?.effective !== 0) {
      this.sealCurrentRound("MODE0_LOST");
      throw makeClassifiedError(
        `${stageLabel}时终端未保持在模式 0 (effective=${modeRes.json?.effective})：已封存旧轮并作废继承资格`,
        RESULT_CATEGORY.ROUND_ABORTED,
        "ROUND_SEALED"
      );
    }
    if (this.shippingPolicy === "require_mode0_persisted") {
      if (modeRes.json?.saved !== 0 || modeRes.json?.persisted !== true) {
        this.sealCurrentRound("MODE0_PERSIST_LOST");
        throw makeClassifiedError(
          `${stageLabel}核查出货模式 0 持久化未成立 (saved=${modeRes.json?.saved}, persisted=${modeRes.json?.persisted})：已封存旧轮并作废继承资格`,
          RESULT_CATEGORY.ROUND_ABORTED,
          "ROUND_SEALED"
        );
      }
      this.shippingModeStatus = "VERIFIED_MODE0_PERSISTED";
    }
    if (fp.btMac || this.items.bt.status === "pass") {
      if (!isValidBtMac(fp.btMac)) {
        throw makeClassifiedError(
          `${stageLabel}检测到蓝牙项已通过但缺少有效绑定 MAC`,
          RESULT_CATEGORY.DUT_TEST_FAIL
        );
      }
      let btRes;
      try {
        btRes = await this.queryBtIdent(true);
      } catch (btErr) {
        throw makeClassifiedError(
          `${stageLabel}时主动 POLL 蓝牙状态失败：${btErr?.message ?? btErr}`,
          RESULT_CATEGORY.DUT_TEST_FAIL
        );
      }
      const pollCheck = validateBtActivePollIdent(btRes, {
        maxAgeMs: 3000,
        prevReplyId: fp.btReplyId,
        expectedMac: fp.btMac
      });
      if (!pollCheck.ok) {
        if (pollCheck.swappedMac) {
          this.sealCurrentRound("DUT_BTMAC_CHANGED");
          throw makeClassifiedError(
            `${stageLabel}检测到蓝牙 MAC 变化 (${fp.btMac} -> ${pollCheck.swappedMac})：已封存旧轮次`,
            RESULT_CATEGORY.ROUND_ABORTED,
            "ROUND_SEALED"
          );
        }
        throw makeClassifiedError(`${stageLabel}时${pollCheck.reason}`, pollCheck.failureClass);
      }
      fp.btReplyId = pollCheck.replyId;
    }
    return true;
  }

  async runAll() {
    return this.executeItems(BATCH_EXEC_ORDER, true);
  }

  async runFailedOnly() {
    const failed = BATCH_EXEC_ORDER.filter(id => this.items[id].status === "fail");
    if (failed.length === 0) return this.computeResult();
    return this.executeItems(failed, false);
  }

  async runSingle(itemId) {
    if (!ITEM_ORDER.includes(itemId)) throw new Error(`未知测试项: ${itemId}`);
    return this.executeItems([itemId], false);
  }

  computeResult() {
    return computeOverallResult(this.items, this.running, {
      roundCategory: this.roundCategory,
      signoffVerified: this.signoffVerified
    });
  }

  async executeItems(itemIds, startFreshRound) {
    if (this.running) throw new Error("工厂测试正在执行中");
    if (!this.client.connected) {
      throw makeClassifiedError("请先连接 RS232 串口", RESULT_CATEGORY.STATION_NOT_READY);
    }
    this.runner.resetAbort();

    const needsNewRound = startFreshRound || !this.dutFingerprint;
    if (needsNewRound) {
      this.sealCurrentRound(startFreshRound ? "START_FULL_TEST" : "SINGLE_NEW_ROUND");
      this.allocateRoundIdentity();
    }

    const activeSeq = this.roundSeq;
    this.running = true;
    this.signoffVerified = false;
    this.roundCategory = null;
    this.summary.baudRate = this.client.baudRate;
    const batchStart = this.now();
    this.onUpdate();

    try {
      if (needsNewRound) {
        try {
          const modeRes = await this.ensureMode0(activeSeq);
          if (activeSeq !== this.roundSeq) return this.computeResult();
          await this.lockInitialDutFingerprint(activeSeq);
          if (activeSeq !== this.roundSeq) return this.computeResult();
          const shipLabel = modeRes.shippingModeStatus === "VERIFIED_MODE0_PERSISTED"
            ? "effective=0 · 出货模式0已持久化"
            : "effective=0 · 临时RAM模式(保留原出货态)";
          this.setSubcheck("rs232", "mode0", "pass", shipLabel, activeSeq);
        } catch (prepErr) {
          if (activeSeq !== this.roundSeq) return this.computeResult();
          const cat = prepErr.failureClass ?? RESULT_CATEGORY.STATION_NOT_READY;
          this.roundCategory = cat;
          const rsItem = this.items.rs232;
          rsItem.status = "fail";
          rsItem.failureClass = cat;
          this.setSubcheck("rs232", "mode0", "fail", prepErr.message, activeSeq);
          rsItem.diagnosis = prepErr.message;
          this.running = false;
          this.onUpdate();
          return this.computeResult();
        }
      } else {
        if (!this.mode0Locked || !this.dutFingerprint) {
          this.sealCurrentRound("ROUND_STATE_INVALID");
          throw makeClassifiedError(
            "当前轮次模式锁定或身份绑定已失效，已封存旧轮并作废局部重测资格",
            RESULT_CATEGORY.ROUND_ABORTED,
            "ROUND_SEALED"
          );
        }
        // Partial retest: MUST prove same round, same UID, no reboot BEFORE running or keeping old PASSes!
        await this.verifySameRoundAndDut("局部重测前身份复核");
      }

      for (const id of itemIds) {
        if (this.runner.aborted || activeSeq !== this.roundSeq) {
          this.roundCategory = RESULT_CATEGORY.ROUND_ABORTED;
          break;
        }
        await this.runItemInternal(id, activeSeq);
      }

      const allFivePassed =
        activeSeq === this.roundSeq &&
        !this.runner.aborted &&
        ITEM_ORDER.every(id => this.items[id].status === "pass");

      if (allFivePassed) {
        await this.verifySameRoundAndDut("5/5结单前终态复核");
        if (activeSeq === this.roundSeq) {
          this.signoffVerified = true;
        }
      }
    } catch (err) {
      if (err?.code === "ROUND_SEALED") {
        this.roundCategory = RESULT_CATEGORY.ROUND_ABORTED;
        this.recordRoundEvidence("ABORT", err.message ?? "检测到换板或复位，已封存上一轮并作废继承资格");
      } else if (activeSeq === this.roundSeq) {
        this.signoffVerified = false;
        this.roundCategory = err.failureClass ?? RESULT_CATEGORY.ROUND_ABORTED;
        if (err?.message) {
          this.recordRoundEvidence("ABORT", err.message);
        }
      }
    } finally {
      if (activeSeq === this.roundSeq || this.roundCategory === RESULT_CATEGORY.ROUND_ABORTED) {
        this.totalElapsedMs = Math.max(1, this.now() - batchStart);
      }
      this.running = false;
      this.onUpdate();
    }
    return this.computeResult();
  }

  async runItemInternal(itemId, guardSeq) {
    if (guardSeq !== this.roundSeq) return;
    const item = this.items[itemId];
    item.status = "running";
    item.failureClass = RESULT_CATEGORY.PENDING;
    item.diagnosis = "";
    for (const sub of item.subchecks) {
      if (itemId === "rs232" && sub.key === "mode0" && this.mode0Locked) continue;
      sub.status = "wait";
      sub.value = "…";
    }
    const started = this.now();
    this.onUpdate();

    try {
      if (itemId === "rs232") await this.testRs232(item, guardSeq);
      else if (itemId === "gnss") await this.testGnss(item, guardSeq);
      else if (itemId === "bt") await this.testBluetooth(item, guardSeq);
      else if (itemId === "ntn") await this.testNtnInstrument(item, guardSeq);
      else if (itemId === "flash") await this.testFlash(item, guardSeq);
      if (guardSeq === this.roundSeq && item.status === "pass") {
        item.failureClass = RESULT_CATEGORY.PASS;
      }
    } catch (error) {
      if (error?.code === "ROUND_SEALED") {
        throw error;
      }
      if (guardSeq !== this.roundSeq) return;
      const cat = error.code === "ABORTED" || error.code === "DISCONNECTED"
        ? RESULT_CATEGORY.ROUND_ABORTED
        : (error.failureClass ?? RESULT_CATEGORY.DUT_TEST_FAIL);
      item.status = "fail";
      item.failureClass = cat;
      item.diagnosis = error.code === "ABORTED" ? "测试已人工中止" : (error.message ?? String(error));
      for (const sub of item.subchecks) {
        if (sub.status === "wait") {
          sub.status = "fail";
          sub.value = "未完成";
        }
      }
      if (cat === RESULT_CATEGORY.ROUND_ABORTED) {
        this.roundCategory = RESULT_CATEGORY.ROUND_ABORTED;
        throw error;
      }
    } finally {
      if (guardSeq === this.roundSeq) {
        item.elapsedMs = Math.max(1, this.now() - started);
        this.onUpdate();
      }
    }
  }

  async testRs232(item, guardSeq) {
    this.recordRoundEvidence("STEP", "[01] 开始 RS232 串口双向通信与硅片身份核验");
    if (typeof this.client?.getLinkCounters !== "function") {
      this.setSubcheck("rs232", "baud", "fail", "串口客户端缺少错误计数能力（严格诊断未验证）", guardSeq);
      throw makeClassifiedError("串口客户端缺少 getLinkCounters() 错误计数能力，严格 RS232 产测未验证", RESULT_CATEGORY.STATION_NOT_READY);
    }
    const isNonNegInt = v => typeof v === "number" && Number.isInteger(v) && v >= 0;
    const checkMcuSnapshot = (res, label) => {
      const d = res?.json;
      if (!res?.ok || !d || d.rx_diag_ok !== true) {
        return `${label} 缺少有效 MCU 诊断标志 (rx_diag_ok=${String(d?.rx_diag_ok)})`;
      }
      const fields = ["rx_fe", "rx_pe", "rx_ore", "dma_ovf", "dma_err", "rx_epoch", "rx_err", "base_rx_err"];
      for (const f of fields) {
        if (!isNonNegInt(d[f])) {
          return `${label} 缺少或非法字段 ${f}=${String(d[f])}`;
        }
      }
      const sum = d.rx_fe + d.rx_pe + d.rx_ore + d.dma_ovf + d.dma_err;
      if (d.rx_err !== sum) {
        return `${label} 错误总数不一致 (rx_err=${d.rx_err}, sum=${sum})`;
      }
      if (d.rx_err < d.base_rx_err) {
        return `${label} 错误计数倒退 (rx_err=${d.rx_err} < base=${d.base_rx_err})`;
      }
      return "";
    };

    const linkBefore = this.client.getLinkCounters();
    const pcErrBefore = linkBefore?.recoverableErrors;
    const pcNoiseBefore = linkBefore?.noiseBytes;
    if (!isNonNegInt(pcErrBefore) || !isNonNegInt(pcNoiseBefore)) {
      this.setSubcheck("rs232", "baud", "fail", "PC 错误计数快照无效", guardSeq);
      throw makeClassifiedError("PC 串口错误计数快照无效，无法完成严格 RS232 核验", RESULT_CATEGORY.STATION_NOT_READY);
    }

    const rawDecoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: false }) : null;
    const canTapRx = typeof this.client?.addEventListener === "function" && typeof this.client?.removeEventListener === "function";
    let tapBuf = "";
    const onTapRx = event => {
      const bytes = event?.detail;
      if (!bytes) return;
      tapBuf += rawDecoder ? rawDecoder.decode(bytes, { stream: true }) : String.fromCharCode(...bytes);
    };
    const execCaptured = async (cmd, expectPrefix, timeoutMs = 1500) => {
      let gapAnomaly = "";
      if (canTapRx && tapBuf.trim()) {
        gapAnomaly = `命令间隙意外帧外内容:${tapBuf.trim().slice(0, 20)}`;
      }
      tapBuf = "";
      const res = await this.runner.exec(cmd, { expectPrefix, timeoutMs });
      const rawText = canTapRx ? tapBuf : "";
      if (canTapRx) tapBuf = "";
      const capturedLines = canTapRx ? rawText.split(/\r?\n/) : null;
      return { res, capturedLines, gapAnomaly };
    };

    let cap, probeBefore, ver1, rs232, snRes, ver2, probeAfter;
    let capW, pbW, v1W, rW, snW, v2W, paW;
    if (canTapRx) this.client.addEventListener("rx", onTapRx);
    try {
      capW = await execCaptured("AT+MCUCAP?", "+MCUCAP", 1500);
      cap = capW.res;
      if (guardSeq !== this.roundSeq) return;
      if (!cap.ok || !cap.json || cap.json.rx_error_counters !== true) {
        this.setSubcheck("rs232", "baud", "fail", "MCU 缺少严格错误计数能力 (rx_error_counters!==true)", guardSeq);
        throw makeClassifiedError("MCU 未上报 rx_error_counters=true，严格 RS232 产测拒绝通过", RESULT_CATEGORY.DUT_TEST_FAIL);
      }

      pbW = await execCaptured("AT+MCUBAUDPROBE?", "+MCUBAUDPROBE", 1500);
      probeBefore = pbW.res;
      if (guardSeq !== this.roundSeq) return;
      const beforeErr = checkMcuSnapshot(probeBefore, "测试前快照");
      if (beforeErr) {
        this.setSubcheck("rs232", "baud", "fail", beforeErr, guardSeq);
        throw makeClassifiedError(`RS232 诊断失败：${beforeErr}`, RESULT_CATEGORY.DUT_TEST_FAIL);
      }

      v1W = await execCaptured("AT+MCUVER?", "+MCUVER", 1500);
      rW = await execCaptured("AT+MCURS232?", "+MCURS232", 1500);
      snW = await execCaptured("AT+MCUSN?", "+MCUSN", 1500);
      v2W = await execCaptured("AT+MCUVER?", "+MCUVER", 1500);
      paW = await execCaptured("AT+MCUBAUDPROBE?", "+MCUBAUDPROBE", 1500);
      ver1 = v1W.res;
      rs232 = rW.res;
      snRes = snW.res;
      ver2 = v2W.res;
      probeAfter = paW.res;
    } finally {
      if (canTapRx) this.client.removeEventListener("rx", onTapRx);
    }
    const linkAfter = this.client.getLinkCounters();

    if (guardSeq !== this.roundSeq) return;
    if (!ver1.ok || !ver1.json || !rs232.ok || !rs232.json || !snRes.ok || !snRes.json || !ver2.ok || !ver2.json) {
      this.setSubcheck("rs232", "baud", "fail", "MCU本地AT应答不完整或JSON损坏", guardSeq);
      throw makeClassifiedError("RS232 连续 4 帧校验未通过，请检查线缆或串口接触", RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const afterErr = checkMcuSnapshot(probeAfter, "测试后快照");
    if (afterErr) {
      this.setSubcheck("rs232", "baud", "fail", afterErr, guardSeq);
      throw makeClassifiedError(`RS232 诊断失败：${afterErr}`, RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const pb = probeBefore.json;
    const pa = probeAfter.json;
    if (pa.rx_epoch !== pb.rx_epoch) {
      this.setSubcheck("rs232", "baud", "fail", `MCU 接收代次变化 (${pb.rx_epoch}->${pa.rx_epoch})`, guardSeq);
      throw makeClassifiedError(`RS232 检测到 DMA 接收异常/代次变化 (${pb.rx_epoch}->${pa.rx_epoch})`, RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    const mcuDiffs = [];
    for (const k of ["rx_fe", "rx_pe", "rx_ore", "dma_ovf", "dma_err", "rx_err"]) {
      if (pa[k] < pb[k]) mcuDiffs.push(`${k}:复位(${pb[k]}->${pa[k]})`);
      else if (pa[k] > pb[k]) mcuDiffs.push(`${k}:+${pa[k] - pb[k]}`);
    }
    if (mcuDiffs.length > 0) {
      this.setSubcheck("rs232", "baud", "fail", `MCU 接收错误异常 (${mcuDiffs.join(", ")})`, guardSeq);
      throw makeClassifiedError(`RS232 检测到 MCU 侧硬件/DMA 接收错误 (${mcuDiffs.join(", ")})`, RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const pcErrAfter = linkAfter?.recoverableErrors;
    const pcNoiseAfter = linkAfter?.noiseBytes;
    if (!isNonNegInt(pcErrAfter) || !isNonNegInt(pcNoiseAfter) || pcErrAfter < pcErrBefore || pcNoiseAfter < pcNoiseBefore) {
      this.setSubcheck("rs232", "baud", "fail", "PC 接收计数无效或发生倒退", guardSeq);
      throw makeClassifiedError("RS232 检测到 PC 接收计数无效或复位", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    const lineErrDelta = pcErrAfter - pcErrBefore;
    const noiseCounterDelta = pcNoiseAfter - pcNoiseBefore;

    const checks = [
      { cmd: "AT+MCUCAP?", pfx: "+MCUCAP", wrap: capW },
      { cmd: "AT+MCUBAUDPROBE?", pfx: "+MCUBAUDPROBE", wrap: pbW },
      { cmd: "AT+MCUVER?", pfx: "+MCUVER", wrap: v1W },
      { cmd: "AT+MCURS232?", pfx: "+MCURS232", wrap: rW },
      { cmd: "AT+MCUSN?", pfx: "+MCUSN", wrap: snW },
      { cmd: "AT+MCUVER?", pfx: "+MCUVER", wrap: v2W },
      { cmd: "AT+MCUBAUDPROBE?", pfx: "+MCUBAUDPROBE", wrap: paW }
    ];
    let rawLineAnomaly = "";
    for (const c of checks) {
      if (c.wrap.gapAnomaly) {
        rawLineAnomaly = `${c.cmd}:${c.wrap.gapAnomaly}`;
        break;
      }
      const resLines = c.wrap.res?.rawLines ?? c.wrap.res?.lines;
      if (!Array.isArray(resLines)) {
        rawLineAnomaly = `${c.cmd} 缺少原始应答记录`;
        break;
      }
      const lines = c.wrap.capturedLines && c.wrap.capturedLines.some(l => l.trim())
        ? c.wrap.capturedLines
        : resLines;
      const audit = inspectStrictAtLines(lines, c.cmd, c.pfx);
      if (!audit.clean) {
        rawLineAnomaly = `${c.cmd}:${audit.reason}`;
        break;
      }
    }
    if (lineErrDelta > 0 || noiseCounterDelta > 0 || rawLineAnomaly) {
      this.setSubcheck("rs232", "baud", "fail", `检测到线路异常 (err=${lineErrDelta}, noise=${noiseCounterDelta}${rawLineAnomaly ? `, ${rawLineAnomaly}` : ""})`, guardSeq);
      throw makeClassifiedError(
        `RS232 检测到帧错误或帧外异常内容 (lineErr=${lineErrDelta}, noiseBytes=${noiseCounterDelta}, raw=${rawLineAnomaly || "none"})`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    const expectedBaud = Number(this.client.baudRate);
    const baudOk = rs232.json.effective_baud === expectedBaud && rs232.json.format === "8N1";
    const avgRtt = Math.round((ver1.elapsedMs + rs232.elapsedMs + snRes.elapsedMs + ver2.elapsedMs) / 4);
    this.setSubcheck(
      "rs232",
      "baud",
      baudOk ? "pass" : "fail",
      `${rs232.json.effective_baud} ${rs232.json.format} · 4/4帧 OK · MCU零错误 · RTT ${avgRtt}ms`,
      guardSeq
    );
    if (!baudOk) {
      throw makeClassifiedError(
        `串口参数不匹配：期望 ${expectedBaud}/8N1，读回 ${rs232.json.effective_baud}/${rs232.json.format}`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    const rawUid1 = ver1.json.uid;
    const rawUid2 = ver2.json.uid;
    const uid1 = isValidMcuUid(rawUid1) ? rawUid1.trim().toUpperCase() : "";
    const uid2 = isValidMcuUid(rawUid2) ? rawUid2.trim().toUpperCase() : "";
    const deviceSn = String(snRes.json.sn ?? "");
    const sameIdentity =
      Boolean(uid1) &&
      Boolean(uid2) &&
      uid1 === uid2 &&
      (!this.dutFingerprint?.uid || uid1 === this.dutFingerprint.uid) &&
      ver1.json.boot_id === ver2.json.boot_id &&
      Boolean(ver1.json.fw) &&
      ver1.json.fw === ver2.json.fw;

    if (!sameIdentity) {
      const uid1Desc = uid1 || (typeof rawUid1 === "string" ? (rawUid1.trim() || "空") : JSON.stringify(rawUid1));
      const uid2Desc = uid2 || (typeof rawUid2 === "string" ? (rawUid2.trim() || "空") : JSON.stringify(rawUid2));
      this.setSubcheck("rs232", "identity", "fail", `UID/boot_id 异常 (${uid1Desc} -> ${uid2Desc})`, guardSeq);
      throw makeClassifiedError("测试期间检测到硅片 UID 非法(非24位HEX字符串)、不一致、缺失或发生复位", RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const expectedSn = String(this.expectedSn ?? "").trim();
    if (expectedSn && deviceSn !== expectedSn) {
      this.setSubcheck("rs232", "identity", "fail", `扫码 ${expectedSn} ≠ 读回 ${deviceSn || "(空)"}`, guardSeq);
      throw makeClassifiedError(
        `设备 SN 核对不一致：工单扫码 ${expectedSn}，设备读回 ${deviceSn || "(未写入)"}`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    this.summary.deviceSn = deviceSn;
    this.summary.mcuUid = uid1;
    this.summary.mcuFw = String(ver1.json.fw ?? "");
    this.summary.mcuHw = String(ver1.json.hw ?? "");

    this.setSubcheck(
      "rs232",
      "identity",
      "pass",
      `UID:${uid1.slice(-8)} · ${this.summary.mcuFw} · SN:${deviceSn || "(未写)"}`,
      guardSeq
    );
    item.status = "pass";
    item.diagnosis = "RS232 双向通信、硅片 UID 绑定及模式 0 校验通过";
  }

  async testGnss(item, guardSeq) {
    this.recordRoundEvidence("STEP", "[02] 开始定位模块 (UM220 · UART2) 当轮双向探测与定位测试");
    const pwr = await this.runner.exec("AT+MCUPWR?", { expectPrefix: "+MCUPWR", timeoutMs: 1500 });
    if (pwr.ok && pwr.json && pwr.json.gps !== 1) {
      const pwrOn = await this.runner.exec("AT+MCUPWR=GPS,1", { expectPrefix: "+MCUAPPLY", timeoutMs: 2000 });
      if (!pwrOn.ok) throw makeClassifiedError("GNSS 模块上电指令 AT+MCUPWR=GPS,1 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
      await this.sleepAbortable(1200, guardSeq);
    }

    // Step 2A-1: Live current-round $CFGSYS*1B bidirectional UART2 transaction
    const probeRes = await this.runner.exec("AT+MCUGNSS=PROBE", {
      expectPrefix: "+MCUGNSSPROBE",
      timeoutMs: 3500
    });
    const probeOk = Boolean(probeRes.ok && probeRes.json?.ok === true && probeRes.json?.reply);
    this.setSubcheck(
      "gnss",
      "uart2",
      probeOk ? "pass" : "fail",
      probeOk
        ? `当轮双向应答正常 (${probeRes.json.reply} · ${probeRes.json.rtt_ms}ms)`
        : `双向探测失败 (stage=${probeRes.json?.stage ?? "NO_REPLY"})`,
      guardSeq
    );
    if (!probeOk) {
      this.setSubcheck("gnss", "stream", "fail", "因 UART2 双向探测失败终止", guardSeq);
      this.setSubcheck("gnss", "fix", "fail", "因 UART2 双向探测失败跳过等待", guardSeq);
      throw makeClassifiedError(
        "UM220 当轮 UART2 双向握手失败（检查 GPS 供电及 PA3(TX)/PA4(RX) 焊接）",
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    // Step 2A-2: Checksum-verified navigation frame stream (nmea_ok increment)
    const g0Res = await this.runner.exec("AT+MCUGNSS?", { expectPrefix: "+MCUGNSS", timeoutMs: 1500 });
    if (!g0Res.ok || !g0Res.json) throw makeClassifiedError("读取 AT+MCUGNSS? 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
    await this.sleepAbortable(this.gnssSampleGapMs, guardSeq);
    const g1Res = await this.runner.exec("AT+MCUGNSS?", { expectPrefix: "+MCUGNSS", timeoutMs: 1500 });
    if (!g1Res.ok || !g1Res.json) throw makeClassifiedError("二次采样 AT+MCUGNSS? 失败", RESULT_CATEGORY.DUT_TEST_FAIL);

    const g0 = g0Res.json;
    const g1 = g1Res.json;
    if (!Number.isInteger(g0.nmea_ok) || !Number.isInteger(g1.nmea_ok)) {
      this.setSubcheck("gnss", "stream", "fail", "MCU固件缺少 nmea_ok 校验和统计字段", guardSeq);
      throw makeClassifiedError("当前 MCU 固件未输出 nmea_ok 字段，请烧录 V1.1+ 候选固件", RESULT_CATEGORY.STATION_NOT_READY);
    }

    const deltaNmeaOk = g1.nmea_ok - g0.nmea_ok;
    const deltaBytes = g1.rx_bytes - g0.rx_bytes;
    const deltaCrc = g1.crc_err - g0.crc_err;
    const streamOk = deltaNmeaOk >= 2 && deltaBytes > 0 && deltaCrc === 0;

    this.setSubcheck(
      "gnss",
      "stream",
      streamOk ? "pass" : "fail",
      `校验通过帧 +${deltaNmeaOk} / +${deltaBytes}B · CRC错+${deltaCrc}`,
      guardSeq
    );
    if (!streamOk) {
      this.setSubcheck("gnss", "fix", "fail", "因导航语句流异常跳过等待", guardSeq);
      throw makeClassifiedError(
        "UM220 未收到足够的校验和正确 RMC/GGA 导航帧或存在 CRC 错误",
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    const isFreshFixed = g =>
      g.valid === true &&
      Number(g.fix_quality) >= 1 &&
      Number(g.sats) >= 4 &&
      Number(g.age_ms) <= 5000 &&
      (Number(g.lat_e7) !== 0 || Number(g.lon_e7) !== 0) &&
      (Number(g.rmc_ok ?? 0) - Number(g0.rmc_ok ?? 0)) >= 1 &&
      (Number(g.gga_ok ?? 0) - Number(g0.gga_ok ?? 0)) >= 1;

    let latest = g1;
    const deadline = this.now() + this.gnssTimeoutMs;
    while (!isFreshFixed(latest) && this.now() < deadline) {
      const remSec = Math.max(1, Math.ceil((deadline - this.now()) / 1000));
      this.setSubcheck("gnss", "fix", "wait", `等待新鲜定位… sats=${latest.sats ?? 0} (剩余 ${remSec}s)`, guardSeq);
      await this.sleepAbortable(this.gnssPollIntervalMs, guardSeq);
      const poll = await this.runner.exec("AT+MCUGNSS?", { expectPrefix: "+MCUGNSS", timeoutMs: 1500 });
      if (poll.ok && poll.json) latest = poll.json;
    }

    if (guardSeq !== this.roundSeq) return;
    if (!isFreshFixed(latest)) {
      this.setSubcheck("gnss", "fix", "fail", `超时未获当轮有效定位 (sats=${latest.sats ?? 0}, valid=${latest.valid})`, guardSeq);
      item.status = "fail";
      item.failureClass = RESULT_CATEGORY.DUT_TEST_FAIL;
      item.diagnosis = "UART2 当轮双向握手与校验和帧流正常，但卫星定位超时（请检查 GNSS 天线或转发器信号）";
      return;
    }

    const lat = (latest.lat_e7 / 1e7).toFixed(5);
    const lon = (latest.lon_e7 / 1e7).toFixed(5);
    this.setSubcheck("gnss", "fix", "pass", `已定位 sats=${latest.sats} (${lat}, ${lon})`, guardSeq);
    item.status = "pass";
    item.diagnosis = "UM220 当轮 UART2 双向通信、校验和帧流与新鲜卫星定位全部通过";
  }

  async ensureNtnAwakeAndEchoOff(guardSeq) {
    const pwr = await this.runner.exec("AT+MCUPWR?", { expectPrefix: "+MCUPWR", timeoutMs: 1500 });
    if (pwr.ok && pwr.json && pwr.json.ntn !== 1) {
      const pwrOn = await this.runner.exec("AT+MCUPWR=NTN,1", { expectPrefix: "+MCUAPPLY", timeoutMs: 2500 });
      if (!pwrOn.ok) throw makeClassifiedError("NTN 模组上电指令 AT+MCUPWR=NTN,1 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
      await this.sleepAbortable(1500, guardSeq);
    }

    // Sole documented exception: 1 wakeup probe + 1 confirmation AT for sleeping modem.
    let atOk = false;
    for (let wake = 0; wake < 2 && !atOk; wake += 1) {
      try {
        const atRes = await this.runner.exec("AT", { requireMatch: false, timeoutMs: 2000 });
        atOk = atRes.ok;
      } catch (error) {
        if (error.code !== "AT_TIMEOUT" || wake === 1) {
          throw makeClassifiedError("NTN 模组 UART3 AT 握手无响应（检查 PB15 供电及 PB4/PB5 焊接）", RESULT_CATEGORY.DUT_TEST_FAIL);
        }
      }
    }
    if (!atOk) {
      throw makeClassifiedError("NTN 模组 AT 握手返回错误", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    const ate0Res = await this.runner.exec("ATE0", { requireMatch: false, timeoutMs: 1500 });
    if (!ate0Res.ok) {
      throw makeClassifiedError("NTN 模组关闭回显 (ATE0) 执行失败", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
  }

  async readRoundModemImei(guardSeq) {
    await this.ensureNtnAwakeAndEchoOff(guardSeq);
    const cgsnRes = await this.runner.exec("AT+CGSN=1", {
      lineMatcher: line => /^\+CGSN:/i.test(line) || /^\d{15}$/.test(line),
      requireMatch: false,
      timeoutMs: 3000
    });
    const imei = cgsnRes.ok ? parseModemImei(cgsnRes.lines) : null;
    if (!imei) {
      throw makeClassifiedError("读取 NTN 模组 15 位 IMEI (AT+CGSN=1) 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    if (guardSeq === this.roundSeq) {
      this.summary.ntnImei = imei;
      if (this.dutFingerprint) this.dutFingerprint.ntnImei = imei;
    }
    return imei;
  }

  async prepareNtnInstrumentRf() {
    if (this.running) throw new Error("请等待当前测试结束后再执行频点准备");
    if (!this.client.connected) {
      throw makeClassifiedError("请先连接 RS232 串口", RESULT_CATEGORY.STATION_NOT_READY);
    }
    this.runner.resetAbort();
    const cfg = this.instrumentConfig;
    const seq = this.roundSeq;
    await this.ensureMode0(seq);
    await this.ensureNtnAwakeAndEchoOff(seq);

    this.recordRoundEvidence("STEP", "显式工位射频准备：写入综测仪频段/频点并受控复位模组");
    const setB = await this.runner.exec(cfg.keepBand.apply, { requireMatch: false, timeoutMs: 3000 });
    if (!setB.ok) throw makeClassifiedError(`写入 ${cfg.keepBand.apply} 失败`, RESULT_CATEGORY.DUT_TEST_FAIL);
    const setE = await this.runner.exec(cfg.keepEarfcn.apply, { requireMatch: false, timeoutMs: 3000 });
    if (!setE.ok) throw makeClassifiedError(`写入 ${cfg.keepEarfcn.apply} 失败`, RESULT_CATEGORY.DUT_TEST_FAIL);

    const rbRes = await this.runner.exec("AT+MKRB", { requireMatch: false, timeoutMs: 3000 });
    if (!rbRes.ok) throw makeClassifiedError("模组重启指令 AT+MKRB 未被正常受理", RESULT_CATEGORY.DUT_TEST_FAIL);

    await this.sleepAbortable(3500, seq);
    await this.ensureNtnAwakeAndEchoOff(seq);

    const bandRe = await this.runner.exec(cfg.keepBand.query, {
      lineMatcher: line => line.toUpperCase().startsWith(cfg.keepBand.prefix),
      requireMatch: false,
      timeoutMs: 3000
    });
    const earfcnRe = await this.runner.exec(cfg.keepEarfcn.query, {
      lineMatcher: line => line.toUpperCase().startsWith(cfg.keepEarfcn.prefix),
      requireMatch: false,
      timeoutMs: 3000
    });
    const bandVal = bandRe.ok ? parsePrefixedValue(bandRe.lines, cfg.keepBand.prefix) : null;
    const earfcnVal = earfcnRe.ok ? parsePrefixedValue(earfcnRe.lines, cfg.keepEarfcn.prefix) : null;
    if (bandVal !== cfg.keepBand.expected || earfcnVal !== cfg.keepEarfcn.expected) {
      throw makeClassifiedError(
        `复位后回读频点仍不匹配 (BAND=${bandVal ?? "?"}, EARFCN=${earfcnVal ?? "?"})`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }
    this.recordRoundEvidence("INFO", `综测仪频点准备完成：BAND=${bandVal} / EARFCN=${earfcnVal}`);
    return { ok: true, band: bandVal, earfcn: earfcnVal };
  }

  async testNtnInstrument(item, guardSeq) {
    this.recordRoundEvidence("STEP", "[04] 开始 NTN 卫星模组 (综测仪只读频点核验与入网) 测试");
    const cfg = this.instrumentConfig;

    try {
      await this.ensureNtnAwakeAndEchoOff(guardSeq);
    } catch (err) {
      this.setSubcheck("ntn", "uart3", "fail", err.message, guardSeq);
      throw err;
    }

    const cgmrRes = await this.runner.exec("AT+CGMR", { requireMatch: false, timeoutMs: 3000 });
    const ntnFw = cgmrRes.ok ? parseModemFirmware(cgmrRes.lines) : null;
    if (!ntnFw) {
      this.setSubcheck("ntn", "uart3", "fail", "AT+CGMR 未返回有效非空固件版本", guardSeq);
      throw makeClassifiedError("读取 NTN 模组固件版本 (AT+CGMR) 失败或版本字段为空", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    this.summary.ntnFw = ntnFw;
    this.setSubcheck("ntn", "uart3", "pass", `UART3 正常 · ${ntnFw}`, guardSeq);

    const cgsnRes = await this.runner.exec("AT+CGSN=1", {
      lineMatcher: line => /^\+CGSN:/i.test(line) || /^\d{15}$/.test(line),
      requireMatch: false,
      timeoutMs: 3000
    });
    const imei = cgsnRes.ok ? parseModemImei(cgsnRes.lines) : null;
    if (!imei) {
      this.setSubcheck("ntn", "imei", "fail", "AT+CGSN=1 未返回15位IMEI", guardSeq);
      throw makeClassifiedError("读取 NTN 模组 15 位 IMEI 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    this.summary.ntnImei = imei;
    if (this.dutFingerprint) this.dutFingerprint.ntnImei = imei;

    const cpinRes = await this.runner.exec("AT+CPIN?", {
      lineMatcher: line => /^\+CPIN:/i.test(line),
      timeoutMs: 3000
    });
    const simState = cpinRes.ok ? parseExactCpinState(cpinRes.lines) : null;
    if (simState !== "READY") {
      this.setSubcheck("ntn", "imei", "fail", `IMEI:${imei} · SIM:${simState ?? "无响应"}`, guardSeq);
      const hint = simState === "SIM PIN" || simState === "SIM PUK"
        ? `已识别 SIM 卡但处于锁卡状态 (${simState})`
        : `未识别到就绪 SIM 卡 (${simState ?? "ERROR"}，请检查 SIM 卡插卡或卡座焊接)`;
      throw makeClassifiedError(hint, RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    this.setSubcheck("ntn", "imei", "pass", `IMEI:${imei} · SIM READY`, guardSeq);

    // Strictly separate: 1) query error, 2) format error, 3) valid mismatch (never auto-write/reboot in normal test!)
    const bandQ = await this.runner.exec(cfg.keepBand.query, {
      lineMatcher: line => line.toUpperCase().startsWith(cfg.keepBand.prefix),
      requireMatch: false,
      timeoutMs: 3000
    });
    const earfcnQ = await this.runner.exec(cfg.keepEarfcn.query, {
      lineMatcher: line => line.toUpperCase().startsWith(cfg.keepEarfcn.prefix),
      requireMatch: false,
      timeoutMs: 3000
    });
    if (!bandQ.ok || !earfcnQ.ok) {
      this.setSubcheck("ntn", "rf", "fail", "MKBAND?/MKEARFCN? 查询返回错误", guardSeq);
      throw makeClassifiedError(
        "查询 NTN 模组频段/频点失败（通信或指令错误，已阻断自动写参与复位）",
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    const bandVal = parsePrefixedValue(bandQ.lines, cfg.keepBand.prefix);
    const earfcnVal = parsePrefixedValue(earfcnQ.lines, cfg.keepEarfcn.prefix);
    if (!bandVal || !earfcnVal || !/^\d+(,\d+)*$/.test(bandVal) || !/^\d+(,\d+){0,2}$/.test(earfcnVal)) {
      this.setSubcheck("ntn", "rf", "fail", `响应格式错误 (BAND=${bandVal ?? "空"}, EARFCN=${earfcnVal ?? "空"})`, guardSeq);
      throw makeClassifiedError(
        `NTN 频段/频点响应格式非法 (BAND=${bandVal ?? "空"}, EARFCN=${earfcnVal ?? "空"})，未执行任何写参`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    if (bandVal !== cfg.keepBand.expected || earfcnVal !== cfg.keepEarfcn.expected) {
      this.setSubcheck("ntn", "rf", "fail", `频点不符 (读回 ${bandVal} / ${earfcnVal})`, guardSeq);
      throw makeClassifiedError(
        `模组当前频点 (BAND=${bandVal}, EARFCN=${earfcnVal}) 与综测仪要求 (${cfg.keepBand.expected} / ${cfg.keepEarfcn.expected}) 不符，请先点击“综测仪频点准备”完成配置`,
        RESULT_CATEGORY.STATION_NOT_READY
      );
    }
    this.setSubcheck("ntn", "rf", "pass", `BAND=${bandVal} / EARFCN=${earfcnVal}`, guardSeq);

    for (const step of cfg.preAttachAtSteps ?? []) {
      const stepRes = await this.runner.exec(step.cmd, {
        requireMatch: false,
        timeoutMs: step.timeoutMs ?? 3000
      });
      if (step.expectOk !== false && !stepRes.ok) {
        throw makeClassifiedError(`入网前仪表配置指令 ${step.cmd} 执行失败`, RESULT_CATEGORY.DUT_TEST_FAIL);
      }
    }

    const deadline = this.now() + (cfg.ceregTimeoutMs ?? 45_000);
    let lastStat = null;
    let registered = false;
    while (this.now() <= deadline) {
      const ceregRes = await this.runner.exec("AT+CEREG?", {
        lineMatcher: line => /^\+CEREG\s*:\s*\d+\s*,\s*\d+/i.test(line),
        timeoutMs: 3000
      });
      const parsed = ceregRes.ok ? parseCeregQueryStat(ceregRes.lines) : null;
      if (parsed) {
        lastStat = parsed.stat;
        if (parsed.stat === 1 || parsed.stat === 5) {
          registered = true;
          break;
        }
        if (parsed.stat === 3) {
          this.setSubcheck("ntn", "cereg", "fail", "注册被拒 (CEREG stat=3)", guardSeq);
          throw makeClassifiedError("综测仪拒绝终端入网注册 (CEREG=3)", RESULT_CATEGORY.DUT_TEST_FAIL);
        }
      }
      if (this.now() >= deadline) break;
      const remSec = Math.max(1, Math.ceil((deadline - this.now()) / 1000));
      this.setSubcheck("ntn", "cereg", "wait", `搜网中 stat=${lastStat ?? "?"} (剩余 ${remSec}s)`, guardSeq);
      await this.sleepAbortable(cfg.ceregPollIntervalMs ?? 2000, guardSeq);
    }

    if (!registered) {
      this.setSubcheck("ntn", "cereg", "fail", `超时未入网 (CEREG stat=${lastStat ?? "无"})`, guardSeq);
      throw makeClassifiedError(
        `综测仪入网超时 (CEREG=${lastStat ?? "?"})，请检查射频测试线或综测仪小区开关`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    for (const check of cfg.postAttachAtSteps ?? []) {
      const checkRes = await this.runner.exec(check.cmd, {
        requireMatch: false,
        timeoutMs: check.timeoutMs ?? 3000
      });
      if (!checkRes.ok || (typeof check.validator === "function" && !check.validator(checkRes.lines))) {
        this.setSubcheck("ntn", "cereg", "fail", `扩展仪表指令未通过: ${check.label ?? check.cmd}`, guardSeq);
        throw makeClassifiedError(`仪表测试项 ${check.label ?? check.cmd} 未达标`, RESULT_CATEGORY.DUT_TEST_FAIL);
      }
    }

    this.setSubcheck(
      "ntn",
      "cereg",
      "pass",
      `已入网 (CEREG stat=${lastStat}${lastStat === 5 ? " 漫游" : " 本地"})`,
      guardSeq
    );
    item.status = "pass";
    item.diagnosis = "NTN 模组 UART3、严格版本、SIM 卡、只读频点与综测仪入网验证通过";
  }

  async queryBtIdent(activePoll = false) {
    const cmd = activePoll ? "AT+MCUBTIDENT=POLL" : "AT+MCUBTIDENT?";
    const res = await this.runner.exec(cmd, {
      expectPrefix: "+MCUBTIDENT",
      timeoutMs: activePoll ? 2500 : 1500
    });
    if (!res.ok || !res.json) {
      const detail = res.json?.poll_result ? ` (${res.json.poll_result})` : "";
      throw makeClassifiedError(`读取 ${cmd} 失败${detail}`, RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    return res.json;
  }

  async testBluetooth(item, guardSeq) {
    this.recordRoundEvidence("STEP", "[03] 开始蓝牙模块 (AC6323A · UART4) 当轮IMEI绑定与跨链路随机码测试");
    const pwr = await this.runner.exec("AT+MCUPWR?", { expectPrefix: "+MCUPWR", timeoutMs: 1500 });
    if (pwr.ok && pwr.json && pwr.json.bt !== 1) {
      const pwrOn = await this.runner.exec("AT+MCUPWR=BT,1", { expectPrefix: "+MCUAPPLY", timeoutMs: 2000 });
      if (!pwrOn.ok) throw makeClassifiedError("蓝牙模块上电指令 AT+MCUPWR=BT,1 失败", RESULT_CATEGORY.DUT_TEST_FAIL);
      await this.sleepAbortable(1200, guardSeq);
    }

    let ident = await this.queryBtIdent(true);

    if (ident.mode !== "AUTO" && !this.allowManualBtName) {
      this.setSubcheck("bt", "name", "fail", `当前为手动命名 (${ident.applied || "?"})`, guardSeq);
      throw makeClassifiedError(
        "当前蓝牙处于 MANUAL 手动命名模式，量产默认工单要求 AUTO (NTN-Terminal-<15位IMEI>)",
        RESULT_CATEGORY.STATION_NOT_READY
      );
    }

    let roundImei = this.dutFingerprint?.ntnImei || this.summary.ntnImei || "";
    if (ident.mode === "AUTO" && !/^\d{15}$/.test(roundImei)) {
      // Single-step BT test before Item 04: actively read current-round 15-digit IMEI from NTN modem!
      roundImei = await this.readRoundModemImei(guardSeq);
    }

    if (ident.mode === "AUTO") {
      if (!/^\d{15}$/.test(roundImei)) {
        this.setSubcheck("bt", "name", "fail", "缺少本轮实读 15 位 NTN IMEI", guardSeq);
        throw makeClassifiedError("未能获取本轮 NTN 15 位 IMEI，禁止在 AUTO 模式下豁免蓝牙名核验", RESULT_CATEGORY.DUT_TEST_FAIL);
      }
      const expectedAutoName = `NTN-Terminal-${roundImei}`;
      if (ident.imei !== roundImei || ident.applied !== expectedAutoName || ident.state !== "APPLIED") {
        this.recordRoundEvidence("INFO", "触发 AT+MCUBTREFRESH 同步当轮 NTN IMEI 蓝牙名称至 AC6323A");
        await this.runner.exec("AT+MCUBTREFRESH", {
          expectPrefix: "+MCUBTNAME",
          timeoutMs: 2000
        });
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await this.sleepAbortable(this.btSyncSilenceMs, guardSeq);
          ident = await this.queryBtIdent(true);
          if (
            ident.link_version === 1 &&
            ident.imei === roundImei &&
            ident.applied === expectedAutoName &&
            ident.state === "APPLIED"
          ) {
            break;
          }
        }
      }
    }

    const uart4Check = validateBtActivePollIdent(ident, { maxAgeMs: 3000 });
    const uart4Ok = uart4Check.ok;
    this.setSubcheck(
      "bt",
      "uart4",
      uart4Ok ? "pass" : "fail",
      uart4Ok
        ? `在线 (age=${ident.reply_age_ms}ms · MAC ${ident.mac})`
        : `异常 (${uart4Check.reason})`,
      guardSeq
    );
    if (!uart4Ok) {
      throw makeClassifiedError(`MCU 与蓝牙芯片 UART4 (PB6/PB7) 主动 POLL 未通过：${uart4Check.reason}`, RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const cleanBtMac = uart4Check.mac;
    if (this.dutFingerprint) {
      if (this.dutFingerprint.btMac && this.dutFingerprint.btMac.toUpperCase() !== cleanBtMac) {
        throw makeClassifiedError("蓝牙 MAC 与本轮首次绑定不一致", RESULT_CATEGORY.ROUND_ABORTED);
      }
      this.dutFingerprint.btMac = cleanBtMac;
      this.dutFingerprint.btReplyId = uart4Check.replyId;
    }

    const appliedName = String(ident.applied ?? "").trim();
    const expectedName = ident.mode === "AUTO" ? `NTN-Terminal-${roundImei}` : String(ident.desired ?? "").trim();
    const nameOk =
      Boolean(appliedName) &&
      ident.state === "APPLIED" &&
      appliedName === expectedName &&
      (ident.mode !== "AUTO" || ident.imei === roundImei);

    this.summary.btName = appliedName;
    this.summary.btMac = ident.mac;
    this.setSubcheck(
      "bt",
      "name",
      nameOk ? "pass" : "fail",
      `${appliedName || "(空)"} (${ident.mode === "AUTO" ? "IMEI三方一致" : "手动工单"})`,
      guardSeq
    );
    if (!nameOk) {
      throw makeClassifiedError(
        `蓝牙广播名或缓存 IMEI 不一致：期望 ${expectedName} (IMEI=${roundImei})，实际 ${appliedName || "(空)"} (MCU缓存IMEI=${ident.imei || "空"}, state=${ident.state})`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    if (ident.connected === true || Number(ident.conn_flags ?? 0) !== 0) {
      this.setSubcheck("bt", "air", "fail", "测试前已被外部设备连接占用", guardSeq);
      throw makeClassifiedError(
        `被测蓝牙 ${appliedName} 测试前已处于连接态 (flags=${ident.conn_flags ?? 1})，请先断开外部设备后重测`,
        RESULT_CATEGORY.STATION_NOT_READY
      );
    }

    if (!this.btConnector) {
      throw makeClassifiedError("未配置蓝牙连接执行器", RESULT_CATEGORY.STATION_NOT_READY);
    }

    this.setSubcheck("bt", "air", "wait", `正在按名称 ${appliedName} 建立同板闭环验证…`, guardSeq);
    const airRes = await this.btConnector.verifyAirConnection({
      targetName: appliedName,
      targetMac: ident.mac,
      source: ident.source || ident.mode,
      strategy: this.btStrategy,
      phoneVerifyLevel: this.btStrategy === "phone_token" ? "DATA_TRANSACTION" : this.phoneVerifyLevel,
      initialAe10Hex: String(ident.ae10 ?? "").toUpperCase(),
      initialReplyId: ident.reply_id,
      requireActivePollProof: true,
      phonePollMs: this.btPhonePollMs,
      phoneTimeoutMs: this.btPhoneTimeoutMs,
      isAborted: () => this.runner.aborted || guardSeq !== this.roundSeq,
      isRoundStale: () => guardSeq !== this.roundSeq,
      sleep: ms => this.sleepAbortable(ms, guardSeq),
      now: () => this.now(),
      pollMcuIdentFresh: () => this.queryBtIdent(true),
      pollMcuIdent: () => this.queryBtIdent(false)
    });

    if (guardSeq !== this.roundSeq) return;
    if (this.dutFingerprint && parseBtReqId16(airRes.lastReplyId) !== null) {
      this.dutFingerprint.btReplyId = airRes.lastReplyId;
    }
    this.setSubcheck("bt", "air", airRes.ok ? "pass" : "fail", airRes.summary, guardSeq);
    if (!airRes.ok) {
      if (airRes.swappedMac) {
        this.sealCurrentRound("DUT_BTMAC_CHANGED");
        throw makeClassifiedError(
          airRes.error || `蓝牙空口期间检测到蓝牙 MAC 变化 (${airRes.swappedMac})：已封存旧轮次`,
          RESULT_CATEGORY.ROUND_ABORTED,
          "ROUND_SEALED"
        );
      }
      throw makeClassifiedError(
        airRes.error || airRes.summary || "蓝牙空中连接验证失败",
        airRes.failureClass ?? RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    this.summary.btVerifyLevel = airRes.verifyLevel ?? airRes.mode ?? "VERIFIED";
    item.status = "pass";
    item.diagnosis = airRes.summary;
  }

  async testFlash(item, guardSeq) {
    this.recordRoundEvidence("STEP", "[05] 开始外部 QSPI NOR Flash 几何契约与 ntn_spare 顶扇区 64B 写读 / 4096B 还原测试");
    const flashRes = await this.runner.exec("AT+MCUFLASH?", { expectPrefix: "+MCUFLASH", timeoutMs: 1500 });
    if (!flashRes.ok || !flashRes.json) {
      this.setSubcheck("flash", "jedec", "fail", "AT+MCUFLASH? 无有效应答", guardSeq);
      throw makeClassifiedError("读取外部 Flash 芯片信息失败", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    const f = flashRes.json;
    const jedecOk =
      f.sfud_ready === true &&
      f.fal_ready === true &&
      String(f.jedec ?? "").toUpperCase() === "684017" &&
      Number(f.size_bytes) === 8_388_608 &&
      Number(f.sector_bytes) === 4096;

    this.setSubcheck(
      "flash",
      "jedec",
      jedecOk ? "pass" : "fail",
      `${f.chip || "未知"} · JEDEC ${f.jedec || "无"} · ${f.size_mb ?? 0}MiB / 扇区${f.sector_bytes ?? 0}B`,
      guardSeq
    );
    if (!jedecOk) {
      throw makeClassifiedError("外部 NOR Flash 芯片型号或 8MiB 容量校验不通过（检查 QSPI 焊接）", RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    const selfRes = await this.runner.exec("AT+MCUSELFTEST?", { expectPrefix: "+MCUSELFTEST", timeoutMs: 2000 });
    const s = selfRes.ok ? selfRes.json : null;
    const falOk = s?.nor_ready === true && s?.queue_ready === true;
    this.setSubcheck(
      "flash",
      "fal",
      falOk ? "pass" : "fail",
      falOk ? "kvdb 就绪 · store_forward 就绪" : `nor_ready=${s?.nor_ready} · queue_ready=${s?.queue_ready}`,
      guardSeq
    );
    if (!falOk) {
      throw makeClassifiedError("外部 Flash 业务分区或离线存储队列初始化异常", RESULT_CATEGORY.DUT_TEST_FAIL);
    }

    if (this.mcuFactoryV2 !== true) {
      const capRes = await this.runner.exec("AT+MCUCAP?", { expectPrefix: "+MCUCAP", timeoutMs: 1500 }).catch(() => null);
      this.mcuFactoryV2 = Boolean(capRes?.ok && capRes.json?.factory_v2 === true);
    }
    if (!this.mcuFactoryV2) {
      this.setSubcheck("flash", "top64", "fail", "旧版 MCU 固件不支持安全擦写契约 (已阻断)", guardSeq);
      throw makeClassifiedError(
        "当前 MCU 固件未声明 factory_v2 能力，为防止旧固件误擦写已停测，请先升级 V1.1+ 候选固件",
        RESULT_CATEGORY.STATION_NOT_READY
      );
    }

    // Never retry on AT_TIMEOUT (handled by FactoryAtRunner); only +MCUERROR:6 pre-erase busy retries.
    const rwRes = await this.runner.exec("AT+MCUFLASHTEST=RUN", {
      expectPrefix: "+MCUFLASHTEST",
      timeoutMs: 3500
    });
    if (!rwRes.ok || !rwRes.json) {
      this.setSubcheck("flash", "top64", "fail", "AT+MCUFLASHTEST=RUN 执行失败", guardSeq);
      throw makeClassifiedError("ntn_spare 顶扇区擦写测试指令失败或被权限守卫拒绝", RESULT_CATEGORY.DUT_TEST_FAIL);
    }
    const rw = rwRes.json;
    const rwOk =
      rw.ok === true &&
      rw.part === "ntn_spare" &&
      Number(rw.offset) === 3039232 &&
      String(rw.phys_addr ?? "").toUpperCase() === "0X7FF000" &&
      Number(rw.verify_bytes) === 64 &&
      Number(rw.blank_bytes) === 4096 &&
      rw.neighbor64_ok === true &&
      rw.stage === "DONE";

    this.setSubcheck(
      "flash",
      "top64",
      rwOk ? "pass" : "fail",
      rwOk
        ? `${rw.phys_addr} (off=${rw.offset}) · 64B写读+4096B还原+邻区64B完好 (${rw.elapsed_ms}ms)`
        : `失败阶段 ${rw.stage} (addr=${rw.phys_addr}, off=${rw.offset}, err=${rw.err})`,
      guardSeq
    );
    if (!rwOk) {
      throw makeClassifiedError(
        `ntn_spare 顶扇区 (${rw.phys_addr}) 校验未通过，阶段=${rw.stage}`,
        RESULT_CATEGORY.DUT_TEST_FAIL
      );
    }

    item.status = "pass";
    item.diagnosis = "外部 8MiB NOR Flash 几何契约、分区自检及 0x7FF000 顶扇区 64B 写读 / 4096B 还原通过";
  }

  buildSnapshotReport(evidenceLogs = this.roundEvidenceLogs, opts = {}) {
    const overall = this.computeResult();
    const sealed = Boolean(opts.sealed);
    const forceNonRelease = Boolean(opts.forceNonRelease);
    const releaseEligible = !sealed && !forceNonRelease && overall.verdict === "OK" && this.signoffVerified;
    const verdict = forceNonRelease && overall.verdict === "OK" ? "SEALED_HISTORY" : overall.verdict;
    return {
      reportVersion: "2.2",
      generatedAt: new Date(this.now()).toISOString(),
      roundId: this.roundId || "UNASSIGNED",
      roundToken: this.roundToken || "",
      sealed,
      sealedReason: opts.sealedReason ?? "",
      releaseEligible,
      verdict,
      resultCategory: overall.resultCategory,
      passCount: overall.passCount,
      totalItems: overall.total,
      totalElapsedMs: this.totalElapsedMs,
      stationPolicy: {
        incomingMode: this.incomingMode,
        shippingPolicy: this.shippingPolicy,
        allowManualBtName: this.allowManualBtName,
        phoneVerifyLevel: this.phoneVerifyLevel
      },
      shippingModeStatus: this.shippingModeStatus,
      rebootLoadMode: this.rebootLoadMode,
      initialQueueSnapshot: this.initialQueueSnapshot ? { ...this.initialQueueSnapshot } : null,
      scannedSn: this.expectedSn || "",
      summary: { ...this.summary },
      items: ITEM_ORDER.map(id => {
        const item = this.items[id];
        return {
          id: item.id,
          num: item.num,
          title: item.title,
          status: item.status.toUpperCase(),
          failureClass: item.failureClass,
          elapsedMs: item.elapsedMs,
          diagnosis: item.diagnosis,
          subchecks: item.subchecks.map(sub => ({ ...sub }))
        };
      }),
      evidenceLogs: [...evidenceLogs]
    };
  }

  toReportObject(evidenceLogs = null) {
    return this.buildSnapshotReport(evidenceLogs ?? this.roundEvidenceLogs, {
      sealed: false,
      forceNonRelease: false
    });
  }

  async verifyAndExportCurrentReport(evidenceLogs = null) {
    if (this.computeResult().verdict === "OK") {
      try {
        await this.verifySameRoundAndDut("导出当前在线合格报告前复核");
      } catch (err) {
        this.signoffVerified = false;
        if (err?.code === "ROUND_SEALED") {
          this.roundCategory = RESULT_CATEGORY.ROUND_ABORTED;
          this.recordRoundEvidence("ABORT", err.message ?? "导出前复核检测到换板或复位，已封存上一轮");
        } else {
          this.roundCategory = err?.failureClass ?? RESULT_CATEGORY.DUT_TEST_FAIL;
          if (err?.message) {
            this.recordRoundEvidence("ABORT", err.message);
          }
        }
        this.onUpdate();
        throw err;
      }
    }
    return this.toReportObject(evidenceLogs);
  }

  toReportCsv(evidenceLogs = null, prebuiltReport = null) {
    const report = prebuiltReport ?? this.toReportObject(evidenceLogs);
    const esc = val => `"${String(val ?? "").replace(/"/g, '""')}"`;
    const header = [
      "生成时间", "轮次编号", "封存状态", "放行资格", "总体结论", "结果分类",
      "通过项数", "总耗时ms", "出货模式核验状态", "重启加载模式",
      "扫码SN", "设备读回SN", "硅片UID", "OTA_BuildID", "NTN_IMEI", "目标蓝牙名", "蓝牙MAC",
      "MCU固件", "NTN固件", "串口波特率",
      "RS232结果", "定位模块结果", "蓝牙模块结果", "NTN模块结果", "外部Flash结果", "失败诊断汇总"
    ];
    const itemMap = Object.fromEntries(report.items.map(i => [i.id, i]));
    const failDiag = report.items
      .filter(i => i.status !== "PASS")
      .map(i => `[${i.num}/${i.failureClass}] ${i.diagnosis || i.status}`)
      .join(" | ");
    const row = [
      report.generatedAt,
      report.roundId,
      report.sealed ? `SEALED:${report.sealedReason}` : "ACTIVE",
      report.releaseEligible ? "ELIGIBLE" : "NO_RELEASE",
      report.verdict,
      report.resultCategory,
      `${report.passCount}/${report.totalItems}`,
      report.totalElapsedMs,
      report.shippingModeStatus,
      report.rebootLoadMode ?? "UNKNOWN",
      report.scannedSn,
      report.summary.deviceSn,
      report.summary.mcuUid,
      report.summary.otaBuildId,
      report.summary.ntnImei,
      report.summary.btName,
      report.summary.btMac,
      report.summary.mcuFw,
      report.summary.ntnFw,
      report.summary.baudRate,
      itemMap.rs232?.status ?? "IDLE",
      itemMap.gnss?.status ?? "IDLE",
      itemMap.bt?.status ?? "IDLE",
      itemMap.ntn?.status ?? "IDLE",
      itemMap.flash?.status ?? "IDLE",
      failDiag
    ];
    return `\uFEFF${header.map(esc).join(",")}\r\n${row.map(esc).join(",")}\r\n`;
  }
}

export async function detectPcBluetoothAvailability(nav = globalThis.navigator) {
  if (!nav?.bluetooth || typeof nav.bluetooth.getAvailability !== "function") {
    return false;
  }
  try {
    return Boolean(await nav.bluetooth.getAvailability());
  } catch {
    return false;
  }
}

export function createBrowserBluetoothConnector(uiHooks) {
  return {
    async verifyAirConnection(ctx) {
      const forcePhone = ctx.strategy === "phone" || ctx.strategy === "phone_token";
      const hasPcBt = !forcePhone && await detectPcBluetoothAvailability();
      if (hasPcBt) {
        return this.verifyWithPcWebBluetooth(ctx);
      }
      return this.verifyWithPhoneAssist(ctx);
    },

    async requestTargetDevice(targetName) {
      return navigator.bluetooth.requestDevice({
        filters: [{ name: targetName }],
        optionalServices: [0x1800, 0xaf30, 0xae30]
      });
    },

    async verifyWithPcWebBluetooth(ctx) {
      let device = null;
      const isPcAborted = () => Boolean(ctx.isAborted?.() || ctx.isRoundStale?.());
      const makePcAbortedResult = () => ({
        ok: false,
        mode: "PC_BLE",
        failureClass: RESULT_CATEGORY.ROUND_ABORTED,
        summary: "蓝牙校验期间本轮已中止",
        error: "蓝牙校验期间测试中止或轮次失效"
      });
      try {
        try {
          device = await this.requestTargetDevice(ctx.targetName);
        } catch (err) {
          const needsGesture = err?.name === "SecurityError" || /gesture|activation/i.test(String(err?.message ?? ""));
          if (!needsGesture) throw err;
          const action = await uiHooks.promptPcBtGesture({
            targetName: ctx.targetName,
            targetMac: ctx.targetMac,
            requestDevice: () => this.requestTargetDevice(ctx.targetName)
          });
          if (action.switchToPhone) {
            return this.verifyWithPhoneAssist(ctx);
          }
          if (!action.device) {
            return {
              ok: false,
              mode: "PC_BLE",
              failureClass: RESULT_CATEGORY.STATION_NOT_READY,
              summary: "已取消本机蓝牙设备选择授权",
              error: action.error || "未在浏览器选择器中授权选择目标蓝牙设备"
            };
          }
          device = action.device;
        }

        // Evidence 1: Exact selected device name (plus 0x2A00 full readback if OS permits 0x1800)
        if (isPcAborted()) {
          return makePcAbortedResult();
        }
        if (!device || device.name !== ctx.targetName) {
          return {
            ok: false,
            mode: "PC_BLE",
            failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
            summary: `蓝牙名不匹配 (${device?.name || "空"})`,
            error: `选中的蓝牙设备名称 (${device?.name || "空"}) 与目标 ${ctx.targetName} 不一致`
          };
        }

        const server = await device.gatt.connect();
        if (isPcAborted()) {
          return makePcAbortedResult();
        }

        try {
          const gapService = await server.getPrimaryService(0x1800);
          const nameChar = await gapService.getCharacteristic(0x2a00);
          const nameBuf = await nameChar.readValue();
          const readName = new TextDecoder().decode(viewToUint8Array(nameBuf)).replace(/\0+$/g, "").trim();
          if (readName && readName !== ctx.targetName) {
            return {
              ok: false,
              mode: "PC_BLE",
              failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
              summary: `0x2A00 读回名称不符 (${readName})`,
              error: `GATT 0x2A00 名称 (${readName}) 与目标 ${ctx.targetName} 不符`
            };
          }
        } catch {
          // Windows Web Bluetooth may block Generic Access 0x1800; Evidence 2+3+4 below are strictly mandatory.
        }
        if (isPcAborted()) {
          return makePcAbortedResult();
        }

        // Evidence 2: Mandatory 0xAE10 4-byte random token write + all-4-bytes exact GATT readback
        const { bytes: tokenBytes, hex: tokenHex } = randomNonTrivial4Bytes(ctx.initialAe10Hex);
        let echoBytes;
        try {
          const transService = await server.getPrimaryService(0xae30);
          if (isPcAborted()) {
            return makePcAbortedResult();
          }
          const rwChar = await transService.getCharacteristic(0xae10);
          if (isPcAborted()) {
            return makePcAbortedResult();
          }
          if (typeof rwChar.writeValueWithResponse === "function") {
            await rwChar.writeValueWithResponse(tokenBytes);
          } else {
            await rwChar.writeValue(tokenBytes);
          }
          if (isPcAborted()) {
            return makePcAbortedResult();
          }
          const echoView = await rwChar.readValue();
          echoBytes = viewToUint8Array(echoView);
          if (isPcAborted()) {
            return makePcAbortedResult();
          }
        } catch (gattErr) {
          return {
            ok: false,
            mode: "PC_BLE",
            failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
            summary: "GATT 0xAE30/0xAE10 特征读写失败",
            error: `蓝牙 0xAE10 4字节令牌空口读写异常: ${gattErr?.message ?? gattErr}`
          };
        }

        if (
          echoBytes.length !== 4 ||
          echoBytes[0] !== tokenBytes[0] ||
          echoBytes[1] !== tokenBytes[1] ||
          echoBytes[2] !== tokenBytes[2] ||
          echoBytes[3] !== tokenBytes[3]
        ) {
          return {
            ok: false,
            mode: "PC_BLE",
            failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
            summary: `0xAE10 4B回环不一致 (写 ${tokenHex} ≠ 读 ${bytesToUpperHex(echoBytes) || "空"})`,
            error: `GATT 0xAE10 4字节回读校验失败：写入 ${tokenHex}，读回 ${bytesToUpperHex(echoBytes) || "空"}`
          };
        }

        // Evidence 3 & 4: Fresh post-write UART4 NTNL_INFO_EXT query on current RS232 DUT must show explicit ae10_supported=true, BLE bit (0x02), strict 16-bit non-zero distinct reply IDs, AND exact 4B token!
        const initReplyId = parseBtReqId16(ctx.initialReplyId);
        const pollFn = ctx.pollMcuIdentFresh ?? ctx.pollMcuIdent;
        let lastIdent = null;
        for (let i = 0; i < 3; i += 1) {
          if (isPcAborted()) {
            return makePcAbortedResult();
          }
          const ident = await pollFn();
          if (isPcAborted()) {
            return makePcAbortedResult();
          }
          lastIdent = ident;
          if (ctx.requireActivePollProof || ident.poll_ok !== undefined) {
            const proof = validateBtActivePollIdent(ident, {
              maxAgeMs: 2000,
              prevReplyId: initReplyId,
              expectedMac: ctx.targetMac
            });
            if (!proof.ok) {
              if (proof.swappedMac) {
                return {
                  ok: false,
                  mode: "PC_BLE",
                  failureClass: RESULT_CATEGORY.ROUND_ABORTED,
                  swappedMac: proof.swappedMac,
                  summary: "蓝牙校验期间检测到 MAC 变化",
                  error: `PC 蓝牙校验检测到${proof.reason}，已封存当前轮次`
                };
              }
              await ctx.sleep(300);
              continue;
            }
          }
          if (ident.ae10_supported === false) {
            return {
              ok: false,
              mode: "PC_BLE",
              failureClass: RESULT_CATEGORY.STATION_NOT_READY,
              summary: "蓝牙固件不支持跨链路令牌核验",
              error: "当前 AC63 蓝牙固件不支持 NTNL_INFO_EXT 4B 令牌回传，请烧录候选蓝牙固件"
            };
          }
          const ae10Supported = ident.ae10_supported === true;
          const flags = Number(ident.conn_flags ?? 0);
          const freshAge = isFreshBtAge(ident.reply_age_ms, 2000);
          const curReplyId = parseBtReqId16(ident.reply_id);
          const freshReq = initReplyId !== null && curReplyId !== null && curReplyId !== initReplyId;
          const bleBitActive = ident.connected === true && (flags & 0x02) !== 0;
          const mcuTokenHex = String(ident.ae10 ?? "").trim().toUpperCase();

          if (ae10Supported && bleBitActive && freshAge && freshReq && mcuTokenHex === tokenHex) {
            if (isPcAborted()) {
              return makePcAbortedResult();
            }
            return {
              ok: true,
              mode: "PC_BLE",
              verifyLevel: "PC_BLE_4B_CROSSLINK",
              lastReplyId: curReplyId,
              summary: `本机蓝牙同板四证闭环通过 (BLE flags=${flags} · 令牌 ${tokenHex})`
            };
          }
          await ctx.sleep(300);
        }

        let failDetail;
        if (lastIdent && (ctx.requireActivePollProof || lastIdent.poll_ok !== undefined)) {
          const proof = validateBtActivePollIdent(lastIdent, {
            maxAgeMs: 2000,
            prevReplyId: initReplyId,
            expectedMac: ctx.targetMac
          });
          if (!proof.ok) failDetail = proof.reason;
        }
        if (failDetail) {
          // Keep detailed active POLL rejection message.
        } else if (!lastIdent || lastIdent.ae10_supported !== true) {
          failDetail = `当前串口单板未明确上报 ae10_supported=true 能力位 (${lastIdent?.ae10_supported})，拒绝采信空口回环`;
        } else if (initReplyId === null) {
          failDetail = `起始蓝牙轮询请求编号类型或范围无效 (initialReplyId=${JSON.stringify(ctx.initialReplyId)})，要求 1..65535 整数`;
        } else if (parseBtReqId16(lastIdent.reply_id) === null || lastIdent.reply_id === initReplyId) {
          failDetail = `写令牌后串口轮询未取得有效的 1..65535 新 reply_id (init=${initReplyId}, last=${JSON.stringify(lastIdent.reply_id)})`;
        } else if (lastIdent.connected !== true || ((Number(lastIdent.conn_flags ?? 0) & 0x02) === 0)) {
          failDetail = `当前串口单板未上报 BLE 连接态 (connected=${lastIdent.connected}, flags=${lastIdent.conn_flags ?? 0})，疑似连到同名邻板`;
        } else if (!isFreshBtAge(lastIdent.reply_age_ms, 2000)) {
          failDetail = `当前串口单板蓝牙状态已过期 (reply_age_ms=${lastIdent.reply_age_ms ?? "空"})`;
        } else {
          failDetail = `跨链路令牌不匹配 (空口写入 ${tokenHex} ≠ 当前串口单板读回 ${lastIdent.ae10 || "空"})，疑似连错邻板`;
        }
        return {
          ok: false,
          mode: "PC_BLE",
          failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
          summary: "蓝牙同板跨链路校验未通过",
          error: failDetail
        };
      } catch (error) {
        if (isPcAborted()) {
          return makePcAbortedResult();
        }
        const isNotFound = error?.name === "NotFoundError";
        const msg = isNotFound
          ? `未搜索到目标蓝牙 ${ctx.targetName} 或人工取消了浏览器设备选择框`
          : `本机蓝牙连接失败: ${error?.message ?? error}`;
        return {
          ok: false,
          mode: "PC_BLE",
          failureClass: isNotFound ? RESULT_CATEGORY.STATION_NOT_READY : RESULT_CATEGORY.DUT_TEST_FAIL,
          summary: isNotFound ? "未完成目标蓝牙选择" : "本机蓝牙连接异常",
          error: msg
        };
      } finally {
        try {
          if (device?.gatt?.connected) device.gatt.disconnect();
        } catch {
          // Ignore disconnect cleanup error.
        }
      }
    },

    async verifyWithPhoneAssist(ctx) {
      let userAborted = false;
      const requireDataTx = ctx.phoneVerifyLevel === "DATA_TRANSACTION";
      let lastPollId = parseBtReqId16(ctx.initialReplyId);
      if (ctx.requireActivePollProof && lastPollId === null) {
        return {
          ok: false,
          mode: "PHONE_ASSIST",
          failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
          summary: "起始蓝牙 POLL 请求编号无效",
          error: `手机辅助前起始请求编号类型或范围无效 (initialReplyId=${JSON.stringify(ctx.initialReplyId)})，要求 1..65535 整数`
        };
      }
      const nowFn = ctx.now ?? (() => Date.now());
      const isAbortedNow = () => Boolean(userAborted || ctx.isAborted?.() || ctx.isRoundStale?.());
      const makeAbortResult = () => ({
        ok: false,
        mode: "PHONE_ASSIST",
        failureClass: RESULT_CATEGORY.ROUND_ABORTED,
        summary: "已人工中止手机蓝牙连接等待",
        error: "测试员中止了手机辅助蓝牙连接测试"
      });
      const challengeHex = randomNonTrivial4Bytes(ctx.initialAe10Hex).hex;
      uiHooks.openPhoneDialog({
        targetName: ctx.targetName,
        targetMac: ctx.targetMac,
        source: ctx.source,
        requireDataTx,
        challengeHex,
        remainingSec: Math.ceil(ctx.phoneTimeoutMs / 1000),
        onAbort: () => { userAborted = true; }
      });

      const pollFn = ctx.pollMcuIdentFresh ?? ctx.pollMcuIdent;
      const deadline = nowFn() + ctx.phoneTimeoutMs;
      try {
        while (nowFn() < deadline) {
          if (isAbortedNow()) {
            return makeAbortResult();
          }
          const remSec = Math.max(0, Math.ceil((deadline - nowFn()) / 1000));
          uiHooks.updatePhoneDialogCountdown(remSec);
          let ident;
          try {
            ident = await pollFn();
          } catch (pollErr) {
            if (isAbortedNow()) {
              return makeAbortResult();
            }
            throw pollErr;
          }
          if (isAbortedNow()) {
            return makeAbortResult();
          }
          if (nowFn() >= deadline) {
            break;
          }
          let checkedReplyId = parseBtReqId16(ident?.reply_id);
          if (ctx.requireActivePollProof || ident?.poll_ok !== undefined) {
            const proof = validateBtActivePollIdent(ident, {
              maxAgeMs: 2000,
              prevReplyId: lastPollId,
              expectedMac: ctx.targetMac
            });
            if (!proof.ok) {
              if (proof.swappedMac) {
                return {
                  ok: false,
                  mode: "PHONE_ASSIST",
                  failureClass: RESULT_CATEGORY.ROUND_ABORTED,
                  swappedMac: proof.swappedMac,
                  summary: "手机辅助等待期间检测到蓝牙 MAC 变化",
                  error: `手机辅助校验检测到${proof.reason}，已中止并封存当前轮次`
                };
              }
              return {
                ok: false,
                mode: "PHONE_ASSIST",
                failureClass: proof.failureClass,
                summary: "手机辅助主动 POLL 校验未通过",
                error: proof.reason
              };
            }
            lastPollId = proof.replyId;
            checkedReplyId = proof.replyId;
          }
          const flags = Number(ident.conn_flags ?? 0);
          const fresh = isFreshBtAge(ident.reply_age_ms, 2000);
          if (ident.connected === true && flags > 0 && fresh) {
            const proto = (flags & 1) && (flags & 2) ? "SPP+BLE" : (flags & 1) ? "SPP" : "BLE";
            if (!requireDataTx) {
              if (isAbortedNow()) {
                return makeAbortResult();
              }
              return {
                ok: true,
                mode: "PHONE_ASSIST",
                verifyLevel: "PHONE_LINK_ONLY",
                lastReplyId: checkedReplyId,
                summary: `手机蓝牙连接已确认 (${proto} 连接跳变 · 未执行空口数据事务)`
              };
            }
            const ae10Match = ident.ae10_supported === true && String(ident.ae10 ?? "").toUpperCase() === challengeHex;
            const sppMatch = String(ident.ctrl_token ?? "").toUpperCase() === challengeHex;
            if (ae10Match || sppMatch) {
              if (isAbortedNow()) {
                return makeAbortResult();
              }
              return {
                ok: true,
                mode: "PHONE_ASSIST",
                verifyLevel: "PHONE_DATA_VERIFIED",
                lastReplyId: checkedReplyId,
                summary: `手机已连接且 8 位令牌数据事务已确认 (${ae10Match ? "BLE 0xAE10" : "SPP CTRL2"} · ${challengeHex})`
              };
            }
          }
          try {
            await ctx.sleep(ctx.phonePollMs);
          } catch (sleepErr) {
            if (isAbortedNow()) {
              return makeAbortResult();
            }
            throw sleepErr;
          }
          if (isAbortedNow()) {
            return makeAbortResult();
          }
        }
        if (isAbortedNow()) {
          return makeAbortResult();
        }
        return {
          ok: false,
          mode: "PHONE_ASSIST",
          failureClass: RESULT_CATEGORY.DUT_TEST_FAIL,
          summary: requireDataTx ? "手机连接或8位令牌数据事务超时 (60s)" : "手机连接等待超时 (60s)",
          error: requireDataTx
            ? `未在规定时间内收到手机向 ${ctx.targetName} 写入的 8 位令牌 ${challengeHex}`
            : `在规定时间内未检测到手机连入 ${ctx.targetName}`
        };
      } finally {
        uiHooks.closePhoneDialog();
      }
    }
  };
}

export function initFactoryTest(bridge, initOptions = {}) {
  const { client, appendLog, appendSystem, isConsoleBusy, onEnterExclusive, onExitExclusive, syncWorkMode } = bridge;
  const slot = document.getElementById("factoryEntrySlot");
  const mainConsole = document.getElementById("mainConsoleView");
  if (!slot || !mainConsole) return null;

  if (!document.getElementById("factoryTestStylesheet")) {
    const link = document.createElement("link");
    link.id = "factoryTestStylesheet";
    link.rel = "stylesheet";
    link.href = "./src/factory-test.css";
    document.head.appendChild(link);
  }

  const getLang = () => {
    const raw = (document.getElementById("languageSelect")?.value || document.documentElement?.lang || "zh")
      .trim()
      .toLowerCase();
    return raw.startsWith("zh") ? "zh" : "en";
  };
  const ft = zh => (getLang() === "en" ? (FACTORY_EN[zh] ?? zh) : zh);
  const ftd = text => formatFactoryDisplayText(text, getLang() === "en");

  const authVerifier = globalThis.NTN_FACTORY_AUTH_VERIFIER ?? DEFAULT_AUTH_VERIFIER;
  const authGate = new FactoryAuthGate({ verifier: authVerifier });
  if (initOptions.preAuthorized) {
    authGate.markUnlocked();
  }
  let pcBtAvailable = false;
  let lockoutTimer = null;
  let idleWatchTimer = null;
  let lastOpMessageState = { raw: "", isError: false };
  let lastPhoneDialogState = null;

  for (const staleId of ["factoryAuthDialog", "factoryBtPhoneDialog", "factoryBtGestureDialog", "factoryTestView"]) {
    document.getElementById(staleId)?.remove?.();
  }

  let entryBtn = document.getElementById("factoryEntryButton");
  if (initOptions.mountEntryButton !== false) {
    slot.hidden = false;
    entryBtn = document.createElement("button");
    entryBtn.id = "factoryEntryButton";
    entryBtn.type = "button";
    entryBtn.className = "factory-entry-btn";
    entryBtn.dataset.ft = "🔒 工厂测试";
    entryBtn.textContent = ft("🔒 工厂测试");
    slot.replaceChildren(entryBtn);
  }

  const authDialog = document.createElement("dialog");
  authDialog.id = "factoryAuthDialog";
  authDialog.className = "factory-dialog";
  authDialog.innerHTML = `
    <header class="factory-dialog-head">
      <h2 data-ft="工厂测试授权验证">工厂测试授权验证</h2>
    </header>
    <form id="factoryAuthForm" class="factory-dialog-body" method="dialog">
      <p style="margin:0;font-size:14px;color:#334e68" data-ft="请输入产线工位授权密码进入工厂生产测试专页：">请输入产线工位授权密码进入工厂生产测试专页：</p>
      <label><span data-ft="工位密码">工位密码</span>
        <input id="factoryPasswordInput" type="password" autocomplete="off" placeholder="请输入授权密码">
      </label>
      <p id="factoryAuthMessage" class="connection-message error" hidden style="margin:0"></p>
      <div class="factory-dialog-actions">
        <button id="factoryAuthCancel" type="button" class="ghost" data-ft="取消">取消</button>
        <button id="factoryAuthSubmit" type="submit" class="primary" data-ft="验证并进入">验证并进入</button>
      </div>
    </form>
  `;
  document.body.appendChild(authDialog);

  const phoneDialog = document.createElement("dialog");
  phoneDialog.id = "factoryBtPhoneDialog";
  phoneDialog.className = "factory-dialog";
  phoneDialog.innerHTML = `
    <header class="factory-dialog-head">
      <h2 data-ft="电脑未检测到蓝牙适配器 —— 请使用测试手机连接">电脑未检测到蓝牙适配器 —— 请使用测试手机连接</h2>
    </header>
    <div class="factory-dialog-body">
      <p style="margin:0;font-size:14px" data-ft="请使用产线测试手机搜索并连接以下唯一匹配的被测设备蓝牙名称：">请使用产线测试手机搜索并连接以下唯一匹配的被测设备蓝牙名称：</p>
      <div class="factory-bt-target-box">
        <div id="factoryPhoneTargetName" class="factory-bt-target-name">—</div>
        <div id="factoryPhoneTargetMeta" class="factory-bt-target-meta">—</div>
        <div id="factoryPhoneChallengeBox" class="factory-bt-target-meta" hidden style="margin-top:6px;font-weight:700;color:#1e40af"></div>
      </div>
      <p id="factoryPhoneCountdown" class="connection-message info" style="margin:0;font-weight:700"></p>
      <p class="hint" style="margin:0" data-ft="手机连上后电脑将通过串口实时识别连接状态并自动判定，无需人工点击通过。">手机连上后电脑将通过串口实时识别连接状态并自动判定，无需人工点击通过。</p>
      <div class="factory-dialog-actions">
        <button id="factoryPhoneAbortBtn" type="button" class="factory-stop-btn" data-ft="中止并判失败">中止并判失败</button>
      </div>
    </div>
  `;
  document.body.appendChild(phoneDialog);

  const gestureDialog = document.createElement("dialog");
  gestureDialog.id = "factoryBtGestureDialog";
  gestureDialog.className = "factory-dialog";
  gestureDialog.innerHTML = `
    <header class="factory-dialog-head">
      <h2 data-ft="启动本机蓝牙精确匹配连接">启动本机蓝牙精确匹配连接</h2>
    </header>
    <div class="factory-dialog-body">
      <p style="margin:0;font-size:14px" data-ft="已确认被测模块唯一蓝牙名称，请点击下方按钮在浏览器设备列表中选择该设备：">已确认被测模块唯一蓝牙名称，请点击下方按钮在浏览器设备列表中选择该设备：</p>
      <div class="factory-bt-target-box">
        <div id="factoryGestureTargetName" class="factory-bt-target-name">—</div>
        <div id="factoryGestureTargetMeta" class="factory-bt-target-meta">—</div>
      </div>
      <div class="factory-dialog-actions">
        <button id="factoryGestureCancelBtn" type="button" class="ghost" data-ft="取消">取消</button>
        <button id="factoryGesturePhoneBtn" type="button" data-ft="📱 改用手机辅助连接">📱 改用手机辅助连接</button>
        <button id="factoryGestureConnectBtn" type="button" class="primary" data-ft="🔵 点击选择并验证本机蓝牙">🔵 点击选择并验证本机蓝牙</button>
      </div>
    </div>
  `;
  document.body.appendChild(gestureDialog);

  const view = document.createElement("section");
  view.id = "factoryTestView";
  view.className = "factory-shell";
  view.hidden = true;
  view.innerHTML = `
    <div class="factory-station-panel">
      <div class="factory-station-head">
        <div class="factory-station-title">
          <span id="factoryRoundTag" class="factory-tag">FACTORY TEST · V1.2</span>
          <h2 data-ft="NTN终端 工厂生产测试专页">NTN终端 工厂生产测试专页</h2>
        </div>
        <div class="factory-status-chips">
          <span id="factorySerialChip" class="f-chip">串口未连接</span>
          <span id="factoryModeChip" class="f-chip">模式0 待确认</span>
          <span id="factoryBtAdapterChip" class="f-chip">蓝牙适配器检测中…</span>
          <button id="factoryLockExitBtn" type="button" class="factory-lock-btn" data-ft="🔒 锁定并返回配置台">🔒 锁定并返回配置台</button>
        </div>
      </div>

      <div class="factory-controls-grid">
        <label><span data-ft="波特率">波特率</span>
          <select id="factoryBaudSelect">
            <option value="9600">9600</option>
            <option value="19200" selected>19200</option>
            <option value="38400">38400</option>
            <option value="57600">57600</option>
            <option value="115200">115200</option>
            <option value="128000">128000</option>
            <option value="256000">256000</option>
          </select>
        </label>
        <label><span data-ft="来料工作模式">来料工作模式</span>
          <select id="factoryIncomingMode">
            <option value="mode0" selected data-ft="已确认模式 0 / 已在维护态">已确认模式 0 / 已在维护态</option>
            <option value="mode1_maint" data-ft="已确认可维护模式 1 (+++ 无损唤醒)">已确认可维护模式 1 (+++ 无损唤醒)</option>
            <option value="unknown" data-ft="未知来料状态 (停在准备页核实)">未知来料状态 (停在准备页核实)</option>
          </select>
        </label>
        <label><span data-ft="出货模式策略">出货模式策略</span>
          <select id="factoryShippingPolicy">
            <option value="require_mode0_persisted" selected data-ft="要求模式 0 持久化出货 (量产默认)">要求模式 0 持久化出货 (量产默认)</option>
            <option value="preserve_original" data-ft="临时切模式 0 测试 (保留原出货态)">临时切模式 0 测试 (保留原出货态)</option>
          </select>
        </label>
        <label><span data-ft="扫码/工单SN (可选核对)">扫码/工单SN (可选核对)</span>
          <input id="factoryExpectedSn" type="text" placeholder="留空则仅读取不强校SN">
        </label>
        <label><span data-ft="蓝牙测试策略">蓝牙测试策略</span>
          <select id="factoryBtStrategy">
            <option value="auto" data-ft="自动检测本机蓝牙 (推荐)">自动检测本机蓝牙 (推荐)</option>
            <option value="phone" data-ft="强制手机辅助连接 (连接跳变)">强制手机辅助连接 (连接跳变)</option>
            <option value="phone_token" data-ft="强制手机辅助连接 (8位令牌事务)">强制手机辅助连接 (8位令牌事务)</option>
          </select>
        </label>
        <label><span data-ft="GNSS定位超时">GNSS定位超时</span>
          <select id="factoryGnssTimeout">
            <option value="15000">15 s</option>
            <option value="30000">30 s</option>
            <option value="60000" selected>60 s</option>
            <option value="120000">120 s</option>
          </select>
        </label>
      </div>

      <div class="factory-serial-bar">
        <button id="factoryConnectBtn" type="button" class="primary" data-ft="选择并连接串口">选择并连接串口</button>
        <button id="factoryConnectAuthBtn" type="button" class="ghost" data-ft="连接已授权串口">连接已授权串口</button>
        <button id="factoryDisconnectBtn" type="button" data-ft="断开">断开</button>
        <button id="factoryNewRoundBtn" type="button" class="ghost" data-ft="🔄 换板 / 开启新一轮">🔄 换板 / 开启新一轮</button>
        <button id="factoryPrepRfBtn" type="button" class="ghost" data-ft="⚙️ 综测仪频点准备">⚙️ 综测仪频点准备</button>
        <span id="factoryOpMessage" class="muted" role="status"></span>
      </div>

      <div class="factory-summary-strip">
        <article><span data-ft="设备读回 SN">设备读回 SN</span><strong id="fSumSn">—</strong></article>
        <article><span data-ft="硅片 UID">硅片 UID</span><strong id="fSumUid">—</strong></article>
        <article><span data-ft="MCU 固件版本">MCU 固件版本</span><strong id="fSumMcuFw">—</strong></article>
        <article><span data-ft="NTN 模组 IMEI">NTN 模组 IMEI</span><strong id="fSumImei">—</strong></article>
        <article><span data-ft="目标蓝牙名称">目标蓝牙名称</span><strong id="fSumBtName">—</strong></article>
        <article><span data-ft="蓝牙 MAC 地址">蓝牙 MAC 地址</span><strong id="fSumBtMac">—</strong></article>
      </div>

      <div class="factory-action-bar">
        <button id="factoryRunAllBtn" type="button" class="factory-start-btn" data-ft="▶ 一键开始全部测试 (自动进模式0)">▶ 一键开始全部测试 (自动进模式0)</button>
        <button id="factoryStopBtn" type="button" class="factory-stop-btn" disabled data-ft="■ 停止测试">■ 停止测试</button>
        <button id="factoryRetryFailBtn" type="button" disabled data-ft="↻ 仅重测失败项">↻ 仅重测失败项</button>
        <button id="factoryExportCsvBtn" type="button" class="ghost" data-ft="⬇ 导出当前 CSV">⬇ 导出当前 CSV</button>
        <button id="factoryExportJsonBtn" type="button" class="ghost" data-ft="⬇ 导出当前 JSON">⬇ 导出当前 JSON</button>
      </div>
    </div>

    <div id="factoryOverallBanner" class="factory-overall-banner overall-idle" role="status" aria-live="polite">
      <div class="overall-main">
        <span class="overall-eyebrow" data-ft="总体测试结果 (OVERALL RESULT)">总体测试结果 (OVERALL RESULT)</span>
        <div id="factoryOverallVerdict" class="overall-verdict">等待开始测试</div>
        <div id="factoryOverallDetail" class="overall-detail">请确认来料模式并连接 RS232 串口后点击“一键开始全部测试”。</div>
      </div>
      <div id="factoryOverallMeta" class="overall-meta">—</div>
    </div>

    <div id="factoryCardsContainer" class="factory-cards-grid"></div>

    <details class="factory-log-panel">
      <summary><span data-ft="历史封存轮次记录">历史封存轮次记录</span> (<span id="factoryHistoryCount">0</span>)</summary>
      <div id="factoryHistoryList" style="margin-top:10px;display:grid;gap:6px;font-size:13px"></div>
    </details>

    <details class="factory-log-panel" open>
      <summary data-ft="底层串口 AT 收发与蓝牙连接原始证据日志">底层串口 AT 收发与蓝牙连接原始证据日志</summary>
      <div style="margin-top:10px;display:flex;justify-content:flex-end">
        <button id="factoryClearLogBtn" type="button" class="ghost" data-ft="清空测试日志">清空测试日志</button>
      </div>
      <pre id="factoryEvidenceLog"></pre>
    </details>
  `;
  mainConsole.insertAdjacentElement("afterend", view);

  const fById = id => document.getElementById(id);

  let runner = null;
  let engine = null;

  function refreshLogDom() {
    const pre = fById("factoryEvidenceLog");
    if (pre && engine) {
      pre.textContent = engine.roundEvidenceLogs.join("\n");
      pre.scrollTop = pre.scrollHeight;
    }
  }

  let phoneAbortHandler = null;
  fById("factoryPhoneAbortBtn").addEventListener("click", () => {
    phoneAbortHandler?.();
  });

  const btConnector = createBrowserBluetoothConnector({
    openPhoneDialog({ targetName, targetMac, source, requireDataTx, challengeHex, remainingSec, onAbort }) {
      phoneAbortHandler = onAbort;
      lastPhoneDialogState = { targetName, targetMac, source, requireDataTx, challengeHex, remainingSec };
      fById("factoryPhoneTargetName").textContent = targetName;
      fById("factoryPhoneTargetMeta").textContent = ftd(`来源: ${source} · MAC: ${targetMac}`);
      const chBox = fById("factoryPhoneChallengeBox");
      if (requireDataTx) {
        chBox.hidden = false;
        chBox.textContent = ftd(`需执行数据事务：请向 BLE 0xAE10 写入 4B 十六进制 ${challengeHex}，或经 SPP CTRL2 发送 AT+MCUBTTOKEN=${challengeHex}`);
      } else {
        chBox.hidden = true;
        chBox.textContent = "";
      }
      fById("factoryPhoneCountdown").textContent = ftd(`● 正在通过串口实时检测模块蓝牙连接状态… 剩余等待: ${remainingSec} 秒`);
      if (!phoneDialog.open) phoneDialog.showModal();
    },
    updatePhoneDialogCountdown(remainingSec) {
      if (lastPhoneDialogState) lastPhoneDialogState.remainingSec = remainingSec;
      fById("factoryPhoneCountdown").textContent = ftd(`● 正在通过串口实时检测模块蓝牙连接状态… 剩余等待: ${remainingSec} 秒`);
    },
    closePhoneDialog() {
      phoneAbortHandler = null;
      lastPhoneDialogState = null;
      if (phoneDialog.open) phoneDialog.close();
    },
    promptPcBtGesture({ targetName, targetMac, requestDevice }) {
      return new Promise(resolve => {
        fById("factoryGestureTargetName").textContent = targetName;
        fById("factoryGestureTargetMeta").textContent = `MAC: ${targetMac}`;
        const cleanup = result => {
          fById("factoryGestureConnectBtn").onclick = null;
          fById("factoryGesturePhoneBtn").onclick = null;
          fById("factoryGestureCancelBtn").onclick = null;
          if (gestureDialog.open) gestureDialog.close();
          resolve(result);
        };
        fById("factoryGestureConnectBtn").onclick = async () => {
          try {
            const device = await requestDevice();
            cleanup({ device });
          } catch (error) {
            cleanup({ device: null, error: error?.message ?? String(error) });
          }
        };
        fById("factoryGesturePhoneBtn").onclick = () => cleanup({ switchToPhone: true });
        fById("factoryGestureCancelBtn").onclick = () => cleanup({ device: null, error: "已取消授权" });
        if (!gestureDialog.open) gestureDialog.showModal();
      });
    }
  });

  function ensureEngine() {
    if (!runner) {
      runner = new FactoryAtRunner(client, {
        appendLog,
        onEvidence: (tag, line) => {
          if (engine) {
            engine.roundEvidenceLogs.push(`[${new Date().toISOString().slice(11, 23)}] [${engine.roundId || "IDLE"}] ${tag.padEnd(5)} ${line}`);
            refreshLogDom();
          }
        }
      });
    }
    if (!engine) {
      engine = new FactoryTestEngine({
        client,
        runner,
        btConnector,
        syncWorkMode,
        onEvidence: () => refreshLogDom(),
        onUpdate: renderView
      });
    }
    return engine;
  }

  function renderHistory() {
    const countEl = fById("factoryHistoryCount");
    const listEl = fById("factoryHistoryList");
    if (!countEl || !listEl || !engine) return;
    countEl.textContent = String(engine.historyRounds.length);
    const rows = engine.historyRounds.slice().reverse().map(hist => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:6px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;";
      const info = document.createElement("span");
      const sealedTag = getLang() === "en" ? "Sealed" : "封存";
      info.textContent = `[${hist.roundId}] ${sealedTag}(${hist.sealedReason}) · ${hist.passCount}/${hist.totalItems} · UID:${hist.summary.mcuUid?.slice(-8) || "—"} · SN:${hist.summary.deviceSn || "—"}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ghost";
      btn.textContent = ft("导出封存JSON");
      btn.addEventListener("click", () => {
        downloadRawFile(
          JSON.stringify(hist, null, 2) + "\n",
          "application/json;charset=utf-8",
          `ntn-history-${hist.roundId}.json`
        );
      });
      row.append(info, btn);
      return row;
    });
    listEl.replaceChildren(...rows);
  }

  function renderCards() {
    const container = fById("factoryCardsContainer");
    if (!container || !engine) return;
    const cards = ITEM_ORDER.map(id => {
      const item = engine.items[id];
      const card = document.createElement("section");
      const statusClass = item.status === "pass"
        ? "is-pass"
        : item.status === "fail"
          ? "is-fail"
          : item.status === "running"
            ? "is-running"
            : "";
      card.className = `factory-card ${id === "flash" ? "span-2" : ""} ${statusClass}`.trim();

      const pillText = item.status === "pass"
        ? ft("● 通过")
        : item.status === "fail"
          ? `${ft("✕ 未通过")} (${item.failureClass})`
          : item.status === "running"
            ? ft("测试中…")
            : ft("待测试");
      const pillClass = item.status === "pass"
        ? "pill-pass"
        : item.status === "fail"
          ? "pill-fail"
          : item.status === "running"
            ? "pill-running"
            : "pill-idle";

      const subRowsHtml = item.subchecks.map(sub => {
        const tagClass = sub.status === "pass"
          ? "sub-tag-pass"
          : sub.status === "fail"
            ? "sub-tag-fail"
            : "sub-tag-wait";
        const tagLabel = sub.status === "pass"
          ? ft("正常")
          : sub.status === "fail"
            ? ft("异常")
            : ft("等待");
        return `
          <li class="subcheck-row">
            <span class="subcheck-label"></span>
            <span class="subcheck-val"><span class="sub-val-text"></span><span class="sub-tag ${tagClass}">${tagLabel}</span></span>
          </li>
        `;
      }).join("");

      card.innerHTML = `
        <div class="factory-card-head">
          <div class="factory-card-title">
            <span class="factory-card-num">${item.num}</span>
            <h3></h3>
          </div>
          <span class="factory-state-pill ${pillClass}">${pillText}</span>
        </div>
        <ul class="subcheck-list">${subRowsHtml}</ul>
        <p class="factory-card-diag" hidden></p>
        <div class="factory-card-foot">
          <span class="factory-elapsed">${item.elapsedMs ? `${(item.elapsedMs / 1000).toFixed(2)}s` : "—"}</span>
          <button type="button" class="retest-single-btn">${ft("单步重测")}</button>
        </div>
      `;

      card.querySelector("h3").textContent = ft(item.title);
      const rows = card.querySelectorAll(".subcheck-row");
      item.subchecks.forEach((sub, idx) => {
        rows[idx].querySelector(".subcheck-label").textContent = ft(sub.label);
        rows[idx].querySelector(".sub-val-text").textContent = ftd(sub.value);
      });

      const diag = card.querySelector(".factory-card-diag");
      if (item.diagnosis) {
        diag.hidden = false;
        diag.textContent = ftd(item.diagnosis);
        diag.className = `factory-card-diag ${item.status === "pass" ? "diag-pass" : "diag-fail"}`;
      }

      const retestBtn = card.querySelector(".retest-single-btn");
      retestBtn.disabled = !client.connected || engine.running;
      retestBtn.addEventListener("click", () => {
        authGate.touch();
        syncEngineInputs();
        void engine.runSingle(id).catch(err => setOpMessage(err.message, true));
      });
      return card;
    });
    container.replaceChildren(...cards);
  }

  function renderView() {
    if (view.hidden || !engine) return;
    fById("factoryRoundTag").textContent = engine.roundId
      ? `FACTORY · ${engine.roundId}`
      : "FACTORY TEST · V1.2";

    const serialChip = fById("factorySerialChip");
    if (client.connected) {
      serialChip.textContent = `${client.baudRate} bps · 8N1`;
      serialChip.className = "f-chip f-chip-ok";
    } else {
      serialChip.textContent = ft("串口未连接");
      serialChip.className = "f-chip f-chip-err";
    }

    const modeChip = fById("factoryModeChip");
    if (engine.mode0Locked && client.connected) {
      modeChip.textContent = ft("模式0 已锁定");
      modeChip.className = "f-chip f-chip-ok";
    } else {
      modeChip.textContent = ft("模式0 待确认");
      modeChip.className = "f-chip f-chip-warn";
    }

    const btChip = fById("factoryBtAdapterChip");
    btChip.textContent = pcBtAvailable ? ft("本机蓝牙: 已就绪") : ft("本机蓝牙: 未检测到 (手机辅助)");
    btChip.className = `f-chip ${pcBtAvailable ? "f-chip-ok" : "f-chip-warn"}`;

    fById("factoryConnectBtn").disabled = client.connected || !SerialClient.isSupported() || engine.running;
    fById("factoryConnectAuthBtn").disabled = client.connected || !SerialClient.isSupported() || engine.running;
    fById("factoryDisconnectBtn").disabled = !client.connected || engine.running;
    fById("factoryNewRoundBtn").disabled = engine.running;
    fById("factoryPrepRfBtn").disabled = !client.connected || engine.running;
    fById("factoryRunAllBtn").disabled = !client.connected || engine.running;
    fById("factoryStopBtn").disabled = !engine.running;
    const hasFail = ITEM_ORDER.some(id => engine.items[id].status === "fail");
    fById("factoryRetryFailBtn").disabled = !client.connected || engine.running || !hasFail || !engine.dutFingerprint;

    fById("fSumSn").textContent = engine.summary.deviceSn || "—";
    fById("fSumUid").textContent = engine.summary.mcuUid ? engine.summary.mcuUid.slice(-12) : "—";
    fById("fSumMcuFw").textContent = engine.summary.mcuFw || "—";
    fById("fSumImei").textContent = engine.summary.ntnImei || "—";
    fById("fSumBtName").textContent = engine.summary.btName || "—";
    fById("fSumBtMac").textContent = engine.summary.btMac || "—";

    const overall = engine.computeResult();
    const banner = fById("factoryOverallBanner");
    const verdictEl = fById("factoryOverallVerdict");
    const detailEl = fById("factoryOverallDetail");
    const metaEl = fById("factoryOverallMeta");

    const isEn = getLang() === "en";
    if (overall.state === "running") {
      banner.className = "factory-overall-banner overall-running";
      verdictEl.textContent = ft("正在执行工厂测试…");
      detailEl.textContent = isEn
        ? `[${engine.roundId}] Completed ${overall.passCount} / ${overall.total} items`
        : `[${engine.roundId}] 已完成 ${overall.passCount} / ${overall.total} 项`;
    } else if (overall.state === "ok") {
      banner.className = "factory-overall-banner overall-ok";
      verdictEl.textContent = `● ${ft("测试结果：OK")}`;
      const shipDesc = engine.shippingModeStatus === "VERIFIED_MODE0_PERSISTED"
        ? (isEn ? "Shipping Mode 0 persisted" : "出货模式 0 已持久化")
        : (isEn ? "Shipping mode pending (temporary RAM Mode 0)" : "出货模式待核 (临时 RAM 模式 0)");
      detailEl.textContent = isEn
        ? `5 / 5 passed · Final identity verified · ${shipDesc}`
        : `5 / 5 项当轮全部通过 · 终态身份复核一致 · ${shipDesc}`;
    } else if (overall.state === "failed") {
      banner.className = "factory-overall-banner overall-failed";
      const catLabel = overall.resultCategory === RESULT_CATEGORY.STATION_NOT_READY
        ? ft("工位未准备")
        : overall.resultCategory === RESULT_CATEGORY.ROUND_ABORTED
          ? ft("本轮已中止")
          : ft("测试结果：FAILED");
      verdictEl.textContent = `✕ ${catLabel} (${overall.resultCategory})`;
      const failedText = overall.failedTitles.map(ft).join(isEn ? ", " : "、") || (isEn ? "Pre-check / Final verification" : "前置/复核阶段");
      detailEl.textContent = isEn
        ? `${overall.passCount} / ${overall.total} passed · Failed: ${failedText}`
        : `${overall.passCount} / ${overall.total} 通过 · 未通过项：${failedText}`;
    } else {
      banner.className = "factory-overall-banner overall-idle";
      verdictEl.textContent = ft("等待开始测试");
      detailEl.textContent = overall.passCount > 0
        ? (isEn
          ? `Round [${engine.roundId}] passed ${overall.passCount} / ${overall.total} items; complete all 5 items and final verification for overall verdict`
          : `当前轮次 [${engine.roundId}] 已通过 ${overall.passCount} / ${overall.total} 项，需完成全部 5 项并终态复核后生成总判定`)
        : ft("请确认来料模式并连接 RS232 串口后点击“一键开始全部测试”。");
    }
    metaEl.textContent = engine.totalElapsedMs
      ? `${(engine.totalElapsedMs / 1000).toFixed(2)}s`
      : "—";

    renderCards();
    renderHistory();
    refreshLogDom();
  }

  function translateFactorySubtree(root) {
    if (!root || typeof document.createTreeWalker !== "function") return;
    const isEn = getLang() === "en";
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      if (node.parentElement?.closest("#factoryEvidenceLog, script, style")) continue;
      const raw = node.nodeValue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const zh = FACTORY_EN_TO_ZH[trimmed] ?? trimmed;
      const next = isEn ? (FACTORY_EN[zh] ?? trimmed) : zh;
      if (next !== trimmed) {
        node.nodeValue = raw.replace(trimmed, next);
      }
    }
    root.querySelectorAll?.("[placeholder]")?.forEach(el => {
      const zh = FACTORY_EN_TO_ZH[el.placeholder] ?? el.placeholder;
      el.placeholder = isEn ? (FACTORY_EN[zh] ?? zh) : zh;
    });
  }

  function applyStaticTranslations() {
    document.querySelectorAll("[data-ft]").forEach(el => {
      el.textContent = ft(el.dataset.ft);
    });
    const pwdInput = fById("factoryPasswordInput");
    if (pwdInput) pwdInput.placeholder = ft("请输入授权密码");
    for (const root of [view, authDialog, phoneDialog, gestureDialog]) {
      translateFactorySubtree(root);
    }
    if (lastOpMessageState.raw) {
      renderOpMessage();
    }
    if (lastPhoneDialogState && phoneDialog.open) {
      const st = lastPhoneDialogState;
      fById("factoryPhoneTargetMeta").textContent = ftd(`来源: ${st.source} · MAC: ${st.targetMac}`);
      if (st.requireDataTx) {
        fById("factoryPhoneChallengeBox").textContent = ftd(`需执行数据事务：请向 BLE 0xAE10 写入 4B 十六进制 ${st.challengeHex}，或经 SPP CTRL2 发送 AT+MCUBTTOKEN=${st.challengeHex}`);
      }
      fById("factoryPhoneCountdown").textContent = ftd(`● 正在通过串口实时检测模块蓝牙连接状态… 剩余等待: ${st.remainingSec} 秒`);
    }
    renderView();
  }

  function renderOpMessage() {
    const el = fById("factoryOpMessage");
    if (!el) return;
    el.textContent = ftd(lastOpMessageState.raw);
    el.style.color = lastOpMessageState.isError ? "#b83222" : "";
  }

  function setOpMessage(message, isError = false) {
    lastOpMessageState = { raw: String(message ?? ""), isError: Boolean(isError) };
    renderOpMessage();
  }

  function syncEngineInputs() {
    if (!engine) return;
    engine.incomingMode = fById("factoryIncomingMode").value;
    engine.shippingPolicy = fById("factoryShippingPolicy").value;
    engine.setExpectedSn(fById("factoryExpectedSn").value.trim());
    engine.btStrategy = fById("factoryBtStrategy").value;
    engine.gnssTimeoutMs = Number(fById("factoryGnssTimeout").value) || 60_000;
  }

  async function refreshBluetoothAvailability() {
    pcBtAvailable = await detectPcBluetoothAvailability();
    renderView();
  }

  function enterFactoryView() {
    if (isConsoleBusy?.()) {
      appendSystem?.("配置台正在执行串口或升级操作，请等待结束后再进入工厂测试");
      return;
    }
    ensureEngine();
    const mainBaud = document.getElementById("baudSelect")?.value;
    if (mainBaud) fById("factoryBaudSelect").value = mainBaud;
    applyStaticTranslations();
    onEnterExclusive?.();
    mainConsole.hidden = true;
    view.hidden = false;
    void refreshBluetoothAvailability();
    if (idleWatchTimer) clearInterval(idleWatchTimer);
    idleWatchTimer = setInterval(() => {
      if (!engine?.running && authGate.checkIdleExpired()) {
        lockAndExit("工厂测试空闲超过 30 分钟，已自动锁定");
      }
    }, 15_000);
    renderView();
  }

  function lockAndExit(reason = "") {
    if (idleWatchTimer) {
      clearInterval(idleWatchTimer);
      idleWatchTimer = null;
    }
    if (phoneDialog.open) phoneDialog.close();
    if (gestureDialog.open) gestureDialog.close();
    if (runner) {
      runner.dispose();
      runner = null;
    }
    engine = null;
    authGate.lock();
    initOptions.onServerLogout?.();
    view.hidden = true;
    mainConsole.hidden = false;
    onExitExclusive?.();
    if (reason) appendSystem?.(reason);
  }

  function updateAuthLockoutMessage() {
    const msgEl = fById("factoryAuthMessage");
    const submitBtn = fById("factoryAuthSubmit");
    if (!authGate.isProvisioned()) {
      msgEl.hidden = false;
      msgEl.textContent = ft("工位尚未配置授权口令");
      submitBtn.disabled = true;
      return true;
    }
    if (authGate.isLockedOut()) {
      msgEl.hidden = false;
      msgEl.textContent = `${ft("连续输错次数过多，已临时冻结")} (${authGate.remainingLockoutSeconds()}s)`;
      submitBtn.disabled = true;
      return true;
    }
    submitBtn.disabled = false;
    return false;
  }

  if (entryBtn && initOptions.mountEntryButton !== false) {
    entryBtn.addEventListener("click", () => {
      if (!view.hidden && authGate.unlocked) return;
      if (isConsoleBusy?.()) {
        window.alert("当前配置台正在执行升级或串口查询，请等待完成后再进入工厂测试。");
        return;
      }
      const pwdInput = fById("factoryPasswordInput");
      const msgEl = fById("factoryAuthMessage");
      pwdInput.value = "";
      msgEl.hidden = true;
      updateAuthLockoutMessage();
      if (lockoutTimer) clearInterval(lockoutTimer);
      lockoutTimer = setInterval(() => {
        if (!authDialog.open) {
          clearInterval(lockoutTimer);
          lockoutTimer = null;
          return;
        }
        if (!updateAuthLockoutMessage() && msgEl.textContent.includes("冻结")) {
          msgEl.hidden = true;
        }
      }, 500);
      authDialog.showModal();
      pwdInput.focus();
    });
  }

  fById("factoryAuthCancel").addEventListener("click", () => authDialog.close());
  fById("factoryAuthForm").addEventListener("submit", async event => {
    event.preventDefault();
    const pwdInput = fById("factoryPasswordInput");
    const msgEl = fById("factoryAuthMessage");
    const pwd = pwdInput.value;
    if (!pwd) {
      msgEl.hidden = false;
      msgEl.textContent = ft("密码不能为空");
      return;
    }
    try {
      const res = await authGate.verify(pwd);
      pwdInput.value = "";
      if (res.ok) {
        authDialog.close();
        enterFactoryView();
        return;
      }
      msgEl.hidden = false;
      msgEl.textContent = res.unprovisioned
        ? ft("工位尚未配置授权口令")
        : res.locked
          ? `${ft("连续输错次数过多，已临时冻结")} (${res.remainingSeconds}s)`
          : `${ft("密码错误")}（剩余尝试次数：${res.attemptsLeft}）`;
      updateAuthLockoutMessage();
    } catch (error) {
      msgEl.hidden = false;
      msgEl.textContent = error?.message ?? String(error);
    }
  });

  fById("factoryLockExitBtn").addEventListener("click", () => {
    lockAndExit("已退出并锁定工厂测试专页");
  });

  fById("factoryConnectBtn").addEventListener("click", async () => {
    authGate.touch();
    setOpMessage("");
    const baud = Number(fById("factoryBaudSelect").value);
    try {
      ensureEngine().resetAll("RECONNECT_NEW_PORT");
      await client.chooseAndConnect(baud);
      const mainBaud = document.getElementById("baudSelect");
      if (mainBaud) mainBaud.value = String(baud);
      localStorage.setItem("ntn.pc.baud", String(baud));
      renderView();
    } catch (error) {
      setOpMessage(error?.message ?? String(error), true);
    }
  });

  fById("factoryConnectAuthBtn").addEventListener("click", async () => {
    authGate.touch();
    setOpMessage("");
    const baud = Number(fById("factoryBaudSelect").value);
    try {
      ensureEngine().resetAll("RECONNECT_AUTHORIZED_PORT");
      await client.connectAuthorized(baud);
      const mainBaud = document.getElementById("baudSelect");
      if (mainBaud) mainBaud.value = String(baud);
      localStorage.setItem("ntn.pc.baud", String(baud));
      renderView();
    } catch (error) {
      setOpMessage(error?.message ?? String(error), true);
    }
  });

  fById("factoryDisconnectBtn").addEventListener("click", async () => {
    authGate.touch();
    await client.disconnect();
    engine?.invalidateConnection("MANUAL_DISCONNECT");
  });

  fById("factoryNewRoundBtn").addEventListener("click", () => {
    authGate.touch();
    setOpMessage("已封存上一轮并重置，可接入下一台被测板。");
    fById("factoryExpectedSn").value = "";
    ensureEngine().resetAll("OPERATOR_SWAP_BOARD");
  });

  fById("factoryPrepRfBtn").addEventListener("click", () => {
    authGate.touch();
    setOpMessage("正在写入综测仪频段/频点并受控重启模组…");
    ensureEngine();
    syncEngineInputs();
    void engine.prepareNtnInstrumentRf()
      .then(res => setOpMessage(`频点准备完成：BAND=${res.band} / EARFCN=${res.earfcn}`))
      .catch(err => setOpMessage(err?.message ?? String(err), true));
  });

  fById("factoryRunAllBtn").addEventListener("click", () => {
    authGate.touch();
    setOpMessage("");
    ensureEngine();
    syncEngineInputs();
    void engine.runAll().catch(err => setOpMessage(err?.message ?? String(err), true));
  });

  fById("factoryStopBtn").addEventListener("click", () => {
    authGate.touch();
    runner?.abort("人工点击停止测试");
  });

  fById("factoryRetryFailBtn").addEventListener("click", () => {
    authGate.touch();
    setOpMessage("");
    ensureEngine();
    syncEngineInputs();
    void engine.runFailedOnly().catch(err => setOpMessage(err?.message ?? String(err), true));
  });

  function downloadRawFile(content, mime, filename) {
    authGate.touch();
    const blob = new Blob([content], { type: mime });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function exportCurrent(ext) {
    authGate.touch();
    setOpMessage("");
    ensureEngine();
    try {
      const report = await engine.verifyAndExportCurrentReport();
      const tag = report.summary.ntnImei || report.summary.deviceSn || report.summary.mcuUid?.slice(-8) || "unit";
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      if (ext === "csv") {
        downloadRawFile(engine.toReportCsv(null, report), "text/csv;charset=utf-8", `ntn-factory-${report.roundId}-${tag}-${stamp}.csv`);
      } else {
        downloadRawFile(`${JSON.stringify(report, null, 2)}\n`, "application/json;charset=utf-8", `ntn-factory-${report.roundId}-${tag}-${stamp}.json`);
      }
    } catch (err) {
      setOpMessage(err?.message ?? String(err), true);
      renderView();
    }
  }

  fById("factoryExportCsvBtn").addEventListener("click", () => { void exportCurrent("csv"); });
  fById("factoryExportJsonBtn").addEventListener("click", () => { void exportCurrent("json"); });

  fById("factoryClearLogBtn").addEventListener("click", () => {
    if (engine) engine.roundEvidenceLogs.length = 0;
    fById("factoryEvidenceLog").textContent = "";
  });

  client.addEventListener("state", event => {
    if (!event.detail?.connected) {
      engine?.invalidateConnection("SERIAL_DISCONNECTED");
    }
    renderView();
  });

  function dispose() {
    if (lockoutTimer) {
      clearInterval(lockoutTimer);
      lockoutTimer = null;
    }
    if (idleWatchTimer) {
      clearInterval(idleWatchTimer);
      idleWatchTimer = null;
    }
    if (runner) {
      runner.dispose();
      runner = null;
    }
    engine = null;
    window.removeEventListener("ntn:languagechange", applyStaticTranslations);
    view.hidden = true;
    view.remove?.();
    authDialog.remove?.();
    phoneDialog.remove?.();
    gestureDialog.remove?.();
  }

  window.addEventListener("ntn:languagechange", applyStaticTranslations);
  try {
    applyStaticTranslations();
  } catch (err) {
    dispose();
    throw err;
  }
  navigator.bluetooth?.addEventListener?.("availabilitychanged", event => {
    pcBtAvailable = Boolean(event.value);
    renderView();
  });

  return {
    authGate,
    lockAndExit,
    dispose,
    isUnlocked: () => authGate.unlocked,
    unlockFromServer: () => authGate.markUnlocked(),
    openView: () => enterFactoryView()
  };
}

// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

const SUPPORTED_LANGS = ["zh", "en", "fr", "ru", "es", "ar"];
const LANG_META = {
  zh: { htmlLang: "zh-CN", dir: "ltr" },
  en: { htmlLang: "en", dir: "ltr" },
  fr: { htmlLang: "fr", dir: "ltr" },
  ru: { htmlLang: "ru", dir: "ltr" },
  es: { htmlLang: "es", dir: "ltr" },
  ar: { htmlLang: "ar", dir: "ltr" }
};

const zhToEn = {
  "NTN 升级能力": "NTN upgrade capability",
  "NTN 模组升级": "NTN module update",
  "NTN 固件": "NTN firmware",
  "E31 固件": "E31 firmware",
  "DSP 固件": "DSP firmware",
  "二级 Boot": "Secondary boot",
  "NV 配置": "NV configuration",
  "选择 E31 文件": "Select E31 file",
  "选择 DSP 文件": "Select DSP file",
  "选择二级 Boot 文件": "Select secondary boot file",
  "选择 NV 文件": "Select NV file",
  "只烧录勾选项。请选择适用于 ST1000 的原厂固件，E31 和 DSP 必须配套。跨版本升级请同时选择 E31 和 DSP。勾选 NV 会替换模组现有配置。": "Only checked components are flashed. Use firmware supplied for ST1000 and keep E31 and DSP from the same release. Select both when changing versions. Selecting NV replaces the module configuration.",
  "缓存上传": "Cache upload",
  "模组烧录与读回": "Module flash and readback",
  "等待选择 NTN 固件。": "Select NTN firmware.",
  "缓存校验通过 · READY": "Cache verified · READY",
  "正在上传固件缓存": "Uploading firmware cache",
  "正在校验所选 NTN 固件": "Checking selected NTN firmware",
  "缓存阶段中断": "Cache stage interrupted",
  "使用现有缓存": "Using existing cache",
  "只读检测，无需上传固件": "Read-only check; no firmware upload needed",
  "模式 1 请先进入维护模式。首次联调请先运行 BootROM 只读检测。": "In Mode 1, enter maintenance first. Run the read-only BootROM check for the first bench test.",
  "检测 BootROM": "Check BootROM",
  "升级 NTN 模组": "Update NTN module",
  "从缓存恢复安装": "Recover from cached firmware",
  "等待连接 NTN 终端。": "Connect the NTN terminal.",
  "MCU 固件升级": "MCU firmware update",
  "连接串口后选择签名固件包。": "Connect serial, then select a signed firmware image.",
  "选择整机 HEX 时，网页会提取签名 App，通过 RS232 安装。BL1 和 BL2 由工装通过 SWD 烧录。": "When a whole-device HEX is selected, the page extracts the signed App and installs it over RS232. BL1 and BL2 are flashed via SWD.",
  "升级 MCU": "Update MCU",
  "上电恢复": "Power-on recovery",
  "取消传输": "Cancel transfer",
  "设备自检": "Device self-test",
  "运行设备自检": "Run device self-test",
  "尚未自检": "Self-test not run",
  "连接后请先点击“运行状态”确认工作模式；模式0可直接自检，模式1请先进入维护（或用 Android App 自检）。": "After connecting, click Runtime status first: Mode 0 can run self-test directly; in Mode 1, enter maintenance first or use the Bluetooth app.",
  "模式1请先进入维护，或用 Android App 自检。": "In Mode 1, enter maintenance first or use the Bluetooth app.",
  "查询NTN入网": "Query NTN registration",
  "查询SIM状态": "Query SIM status",
  "网络状态每5秒更新": "Refresh network every 5 seconds",
  "NTN入网查询": "NTN registration query",
  "SIM状态查询": "SIM status query",
  "模式未知时网页会先自动查询运行状态；模式0下继续查询，模式1请使用蓝牙App。NOT READY不能单独证明未插卡。": "When the mode is unknown, the page queries Runtime status first. It continues in Mode 0; use Bluetooth in Mode 1. NOT READY alone does not prove the SIM is absent.",
  "显示方式": "Log view",
  "按行文本": "Text lines",
  "原始TXT / HEX": "Raw TXT / HEX",
  "MCU固件版本": "MCU firmware",
  "MCU 固件版本": "MCU firmware",
  "硬件版本": "Hardware version",
  "编译时间": "Build time",
  "查询结果": "Query result",
  "点击快捷查询查看设备应答": "Select a quick query to view the device response",
  "等待设备应答": "Waiting for device response",
  "查询成功": "Query successful",
  "设备返回错误": "Device returned an error",
  "未注册": "Not registered",
  "已注册（本地）": "Registered (home)",
  "正在搜网": "Searching",
  "注册被拒": "Registration denied",
  "网络状态未知": "Network status unknown",
  "已注册（漫游）": "Registered (roaming)",
  "已注册": "Registered",
  "SIM状态未知": "SIM status unknown",
  "使用说明": "User guide",
  "关闭说明": "Close guide",
  "说明语言": "Guide language",
  "蓝牙名称": "Bluetooth name",
  "连接后查询名称": "Connect and query the name",
  "手动名称": "Manual name",
  "保存手动名称": "Save manual name",
  "查询名称": "Query name",
  "查询身份": "Query identity",
  "恢复自动命名": "Restore AUTO",
  "刷新身份": "Refresh identity",
  "名称限1–31位字母、数字、下划线或连字符。以APPLIED和实际名称为生效依据；DEFERRED表示已保存，断开蓝牙后生效。手动名称可能重名，请按MAC识别。": "Use 1–31 ASCII letters, digits, underscore or hyphen. APPLIED confirms the actual name; DEFERRED applies after Bluetooth disconnects. Manual names may duplicate: identify devices by MAC.",
  "连接已授权串口": "Connect authorized port",
  "维护入口状态": "Maintenance entry status",
  "NTN终端 PC配置台": "NTN Terminal PC Console",
  "通过USB转RS232完成配置、状态检查、模式1维护和原始数据联调。": "Configure and inspect the terminal through USB-to-RS232, maintain Mode 1, and test raw data.",
  "检测浏览器…": "Checking browser…",
  "串口未连接": "Serial disconnected",
  "RAW/普通模式": "RAW / normal mode",
  "串口连接": "Serial connection",
  "等待用户授权串口": "Waiting for serial permission",
  "波特率": "Baud rate",
  "选择并连接串口": "Select and connect",
  "断开": "Disconnect",
  "查看已授权端口": "View authorized ports",
  "正在检查浏览器串口能力…": "Checking browser serial capability…",
  "请使用Chrome或Edge桌面版，并从本工程的本地服务打开页面。串口参数固定为8N1、无流控。": "Use desktop Chrome or Edge and open this page from the local service. Serial settings are fixed at 8N1 with no flow control.",
  "状态与快捷查询": "Status and quick queries",
  "固件版本": "Firmware version",
  "能力列表": "Capabilities",
  "运行状态": "Runtime status",
  "全部配置": "All configuration",
  "缓存队列": "Cache queue",
  "UTC时间": "UTC time",
  "UTC 时间": "UTC time",
  "接收模式": "Receive mode",
  "工作模式": "Work mode",
  "NTN状态": "NTN status",
  "Flash待发": "Flash pending",
  "最近错误": "Last error",
  "常用配置": "Common configuration",
  "以设备返回OK为成功依据": "A device OK response confirms success.",
  "模式": "Mode",
  "模式0 · AT透传": "Mode 0 · AT pass-through",
  "模式1 · RAW上行": "Mode 1 · RAW uplink",
  "模式 0 · AT 透传": "Mode 0 · AT pass-through",
  "模式 1 · 数据终端": "Mode 1 · Data terminal",
  "写入 MCUMODE": "Write MCUMODE",
  "服务器": "Server",
  "域名或IPv4": "Domain or IPv4",
  "远端端口": "Remote port",
  "本地端口": "Local port",
  "写入主机和端口": "Write host and ports",
  "网络参数": "Network",
  "由运营网络提供": "Provided by the carrier",
  "0 · QUERY": "0 · QUERY",
  "1 · URC PUSH": "1 · URC PUSH",
  "写入APN和接收模式": "Write APN and receive mode",
  "DNS": "DNS",
  "0 · 关闭": "0 · Off",
  "1 · 自动/备用": "1 · Auto / fallback",
  "2 · 强制配置": "2 · Forced",
  "主DNS": "Primary DNS",
  "备DNS": "Secondary DNS",
  "写入 DNS": "Write DNS",
  "设备身份与上报": "Device identity and reporting",
  "设备SN": "Device SN",
  "设备序列号": "Device serial number",
  "资产上报": "Asset reporting",
  "关闭": "Off",
  "开启": "On",
  "周期/秒": "Period / s",
  "写入身份和上报": "Write identity and reporting",
  "RAW分块": "RAW packetization",
  "间隔/ms": "Gap / ms",
  "块长": "Block size",
  "等待/ms": "Wait / ms",
  "写入 RAWPACK": "Write RAWPACK",
  "模式1维护": "Mode 1 maintenance",
  "执行 +++ 维护宏": "Run +++ maintenance macro",
  "退出维护": "Exit maintenance",
  "修改RS232波特率": "Change RS232 baud rate",
  "改速并自动重开": "Change speed and reopen",
  "串口终端": "Serial terminal",
  "AT/文本命令": "AT / text command",
  "行尾": "Line ending",
  "无": "None",
  "发送文本": "Send text",
  "原始HEX": "Raw HEX",
  "发送HEX": "Send HEX",
  "实时记录": "Live log",
  "清空": "Clear",
  "导出日志": "Export log",
  "等待串口连接…": "Waiting for serial connection…",
  "Web Serial可用": "Web Serial available",
  "浏览器不支持Web Serial": "Web Serial is not supported",
  "维护模式": "Maintenance mode",
  "点击“选择并连接串口”。若列表为空，请检查 USB 转 RS232 驱动、COM 口和端口占用。": "Select and connect a serial port. If the list is empty, check the USB-to-RS232 driver, COM port, and port ownership.",
  "当前浏览器不支持 Web Serial。请使用 Chrome 或 Edge 桌面版，并从本地服务地址打开页面。": "This browser does not support Web Serial. Use desktop Chrome or Edge and open the local service address.",
  "有线串口配置台": "Wired Serial Console",
  "蓝牙无线控制台": "Bluetooth Wireless Console",
  "本地安全上下文": "Local Secure Context",
  "蓝牙芯片固件升级 (AC6323A · BLE 直连)": "Bluetooth Chip Firmware Update (AC6323A · Direct BLE)",
  "BLE 未连接": "BLE disconnected",
  "步骤 1 · 连接并认证设备": "Step 1 · Connect & Authenticate",
  "步骤 2 · 查看当前版本": "Step 2 · Check Current Version",
  "步骤 3 · 升级后核验版本": "Step 3 · Verify Updated Version",
  "待连接验证": "Pending connection",
  "待升级后核验": "Pending post-update verification",
  "直接连接蓝牙设备": "Direct Connect Bluetooth Device",
  "多台设备：先扫描区分再连接": "Multi-device: Scan & Identify First",
  "识别当前串口设备蓝牙名": "Identify Wired Serial Bluetooth Name",
  "断开蓝牙": "Disconnect Bluetooth",
  "连接上方勾选的设备": "Connect Selected Device Above",
  "选择蓝牙固件包 (.ufw)": "Select Bluetooth Firmware (.ufw)",
  "选择版本清单 (.json，可选)": "Select Version Manifest (.json, optional)",
  "开始升级蓝牙固件": "Start Bluetooth Firmware Update",
  "导出验收记录": "Export Acceptance Record",
  "尚未选择 .ufw 蓝牙固件文件。": "No .ufw Bluetooth firmware selected yet.",
  "单备份升级阶段接力 / 重启核验": "Single-Backup Loader Relay / Post-Reboot Verification",
  "阶段 2：选择升级引导器 (Loader) 继续写入": "Stage 2: Select Recovery Loader to Continue",
  "升级后重连核验新版本": "Reconnect & Verify New Version",
  "BLE 固件传输进度": "BLE Firmware Transfer Progress",
  "等待选择 BLE 蓝牙芯片或导入 .ufw 固件。": "Waiting to select a BLE chip or import .ufw firmware.",
  "经典蓝牙 SPP 终端业务连接": "Classic Bluetooth SPP Business Link",
  "业务蓝牙未连接": "Business SPP disconnected",
  "连接已配对蓝牙终端 (标准 SPP)": "Connect Paired Terminal (Standard SPP)",
  "兼容模式：系统蓝牙传出 COM 口": "Compat: OS Bluetooth Outgoing COM",
  "取消握手": "Cancel Handshake",
  "断开业务蓝牙": "Disconnect Business BT",
  "未连接经典蓝牙 SPP。连接握手机制为只读查询 AT+MCUVER?（总预算 3 秒分阶段超时保护）。": "Classic Bluetooth SPP disconnected. Handshake uses read-only AT+MCUVER? (3s staged timeout).",
  "终端版本、状态与终端设备自检": "Terminal Version, Status & Self-Test",
  "查询 MCU 版本": "Query MCU Version",
  "查询运行状态": "Query Runtime Status",
  "运行终端设备自检": "Run Terminal Self-Test",
  "硬件 / Build": "Hardware / Build",
  "运行模式 / 队列": "Mode / Queue",
  "终端设备自检（范围同手机 App）": "Terminal Self-Test (Mobile App Parity)",
  "尚未执行终端自检": "Terminal self-test not run yet",
  "蓝牙名称与终端身份": "Bluetooth Name & Terminal Identity",
  "查询名称与身份": "Query Name & Identity",
  "刷新模组身份": "Refresh Module Identity",
  "连接业务蓝牙后自动读取名称与身份": "Connect Business BT to read name & identity automatically",
  "终端 GNSS 定位与 UTC 授时": "Terminal GNSS & UTC Time",
  "刷新定位与时间": "Refresh GNSS & UTC",
  "仅查 UTC 时间": "Query UTC Only",
  "每 5 秒自动刷新定位": "Auto-refresh GNSS every 5s",
  "定位状态": "Fix Status",
  "纬度 / 经度": "Latitude / Longitude",
  "海拔 / 地面速度": "Altitude / Ground Speed",
  "卫星数 / 定位质量": "Satellites / Fix Quality",
  "星座配置": "Constellations",
  "数据龄期 (GNSS / UTC)": "Data Age (GNSS / UTC)",
  "最近刷新时刻": "Last Refresh",
  "NTN 卫星入网与 SIM 状态": "NTN Satellite Registration & SIM",
  "查询 NTN 入网": "Query NTN Registration",
  "查询 SIM 状态": "Query SIM Status",
  "网络状态每 5 秒自动刷新": "Auto-refresh Network every 5s",
  "NTN 注册状态": "NTN Registration",
  "SIM 卡状态": "SIM Status",
  "终端参数设置（顺序写入并逐项回读核验）": "Terminal Settings (Sequential Write & Readback)",
  "读取终端设置": "Read Terminal Settings",
  "保存并回读核验": "Save & Verify Readback",
  "写入 RS232 波特率": "Write RS232 Baud Rate",
  "工作模式 (AT+MCUMODE)": "Work Mode (AT+MCUMODE)",
  "UDP 目标服务器 (HOST & PORT)": "UDP Target Server (HOST & PORT)",
  "有线 RS232 串口波特率": "Wired RS232 Baud Rate",
  "双目标手工 AT 调试 (CTRL2)": "Dual-Target Manual AT (CTRL2)",
  "发送至 MCU": "Send to MCU",
  "发送至 NTN 模组": "Send to NTN Module",
  "蓝牙协议帧与事件日志": "Bluetooth CTRL2 Frame & Event Log",
  "未连接": "Disconnected",
  "蓝牙未连接": "Bluetooth disconnected",
  "时间未知": "Time unknown",
  "等待蓝牙连接…": "Waiting for Bluetooth connection…",
  "等待发送 MCU 本地指令…": "Waiting to send MCU command…",
  "等待发送 NTN 模组指令…": "Waiting to send NTN module command…",
  "待重连核验新版本": "Awaiting reconnect to verify new version",
  "等待连接 Loader (阶段2)": "Waiting for Loader (Stage 2)",
  "BLE 固件升级中": "BLE firmware updating",
  "恢复引导器 (Loader) 已就绪": "Recovery Loader ready",
  "BLE 升级异常/待恢复": "BLE update error / recovery needed",
  "待人工核验目标身份": "Manual target verification pending",
  "升级后回读核验未通过": "Post-update version verification failed",
  "SPP 握手中…": "SPP handshaking…",
  "业务蓝牙 SPP 已连接": "Business Bluetooth SPP connected",
  "经典蓝牙 SPP 已断开。": "Classic Bluetooth SPP disconnected.",
  "网页会等待至少1.1秒串口静默，一次写入": "The page waits for at least 1.1 seconds of serial silence, sends",
  "，再等待1.1秒并发送": ", waits another 1.1 seconds, then sends",
  "。连续传感器流无法形成静默时请改用Android蓝牙配置。": ". Use Bluetooth configuration when a continuous sensor stream cannot form a silent interval.",
  "整机 HEX 或 App 签名 BIN": "Whole-device HEX or signed App BIN",
  "NTN终端 PC Web Serial · P0演示版 · 浏览器表单值不代表设备已保存": "NTN Terminal PC Web Serial · Browser form values are not device-saved values.",
  "此通道通过电脑自身 BLE 直接连接 AC6323A 蓝牙芯片 (服务 0xAE00 / RCSP)，不经过 MCU。实机验收请先拔掉 RS232 串口线并断开手机蓝牙；启动升级前会自动断开下方经典蓝牙 SPP 业务连接。": "This channel connects directly from the PC BLE radio to the AC6323A chip (service 0xAE00 / RCSP), bypassing the MCU. Unplug RS232 and disconnect phone Bluetooth before live acceptance; starting an update automatically disconnects Classic SPP below.",
  "当前有线串口：未连接（无法自动识别串口设备对应的蓝牙，请人工确认要连接的终端）": "Wired serial: disconnected (cannot auto-identify wired terminal Bluetooth; please confirm the target manually).",
  "只有 1 台设备可直接点【直接连接蓝牙设备】；周围有多台 NTN 设备时，点【多台设备：先扫描区分再连接】查看列表并区分当前串口板。": "With 1 device, click [Direct Connect Bluetooth Device]; with multiple NTN boards nearby, click [Multi-device: Scan & Identify First] to list and distinguish the wired board.",
  "重要：": "Important: ",
  "浏览器无法直接搜索未配对的经典蓝牙。请先在 Windows「设置 → 蓝牙和其他设备」中完成目标终端（如 NTN-Terminal-<IMEI>）的": "Browsers cannot scan for unpaired Classic Bluetooth devices. First open Windows Settings → Bluetooth & devices to ",
  "配对": "pair",
  "，再点击下方按钮连接。若标准模式弹窗显示“找不到任何兼容设备”，请确认已在 Windows 完成配对，或改用【兼容模式：系统蓝牙传出 COM 口】/ Edge / Chrome 浏览器。": " the target terminal (e.g., NTN-Terminal-<IMEI>), then connect below. If Standard SPP shows no compatible devices, verify Windows pairing or use [Compat: OS Bluetooth Outgoing COM] / Edge / Chrome.",
  "手动蓝牙名称 (1–31位字母/数字/_/-)": "Manual Bluetooth name (1–31 ASCII letters/digits/_/-)",
  "通过 CTRL2 NTN 通道发送只读 AT+CEREG? / AT+CPIN?（支持模式 0 与模式 1，单事务超时 65 秒）。": "Sends read-only AT+CEREG? / AT+CPIN? via CTRL2 NTN channel (works in Mode 0 and Mode 1, 65s timeout).",
  "尚未读取终端设置（蓝牙通道在模式 1 连续串口采集中亦可免 +++ 静默读写配置）。": "Terminal settings not read yet (Bluetooth can read/write settings in Mode 1 without +++ serial silence).",
  "注意：设备报告当前配置仅在 RAM 临时生效（persisted=false），断电重启后将恢复为 Flash 保存值！": "Warning: Device reports settings are temporary in RAM only (persisted=false) and will revert to Flash values after reboot!",
  "运行生效 (effective): — · 掉电保存 (saved): — · 持久化 (persisted): —": "Effective: — · Saved: — · Persisted: —",
  "域名或 IPv4 地址": "Domain or IPv4 address",
  "远端端口 (1–65535)": "Remote port (1–65535)",
  "本地端口 (0=自动)": "Local port (0 = auto)",
  "当前 RS232 波特率：未知": "Current RS232 baud rate: unknown",
  "目标波特率 (8N1)": "Target baud rate (8N1)",
  "MCU 本地命令 (TYPE=0x01 · 如 AT+MCUCAP? / AT+MCUAPN?)": "MCU local command (TYPE=0x01 · e.g., AT+MCUCAP? / AT+MCUAPN?)",
  "NTN 模组原始 AT 命令 (TYPE=0x03 · 如 ATI / AT+CGMR / AT+CSQ)": "NTN module raw AT command (TYPE=0x03 · e.g., ATI / AT+CGMR / AT+CSQ)",
  "电脑连接设备的蓝牙：未连接有线串口（无法自动识别当前串口设备，请人工确认要连接的蓝牙）": "PC-connected device Bluetooth: wired serial disconnected (cannot auto-identify wired board; confirm target manually).",
  "未连接有线串口。请扫描附近 NTN 蓝牙，或使用浏览器选择器人工选板。": "Wired serial disconnected. Scan nearby NTN Bluetooth devices or select manually in the browser dialog.",
  "正在准备 NTN 操作": "Preparing the NTN operation",
  "正在建立 MCU 升级会话": "Opening the MCU upgrade session",
  "正在查询 MCU 的 NTN 升级能力": "Checking MCU support for NTN updates",
  "查询 MCU 的 NTN 升级能力失败 · 未收到完整 AT+MCUNTNUPG? 回复": "Could not read a complete AT+MCUNTNUPG? response",
  "进入 MCU 的 NTN 升级会话失败 · 未收到有效的协议状态": "Could not open the MCU upgrade session: no valid protocol status",
  "等待上一条 NTN 升级会话释放": "Waiting for the previous NTN upgrade session to expire",
  "未收到完整 READY，正在用协议状态确认会话": "Incomplete READY reply; checking the upgrade protocol state",
  "使用当前串口波特率": "Using current serial baud rate",
  "MCU 解压内存不足，正在回退为原始格式": "Insufficient MCU inflate memory; falling back to raw upload",
  "升级会话已临时提速至 230400 bps": "Upgrade session temporarily boosted to 230400 bps",
  "230400 bps 链路自检未通过，正在自动回退至原波特率": "230400 bps link check did not pass; falling back to the original baud rate",
  "进入 BootROM 并检测读回": "Entering BootROM and checking readback",
  "校验或上传 NOR 缓存": "Uploading or checking NOR cache",
  "安装与读回 E31": "Writing and verifying E31",
  "安装与读回 DSP": "Writing and verifying DSP",
  "安装与读回二级 Boot": "Writing and verifying secondary boot",
  "安装与读回 NV": "Writing and verifying NV",
  "提交与读回分区表": "Committing and verifying partition table",
  "重启并查询 NTN 版本": "Rebooting and checking the NTN version",
  "BootROM B5.0 与 E31 非零地址读回通过": "BootROM B5.0 and nonzero E31 address readback passed",
  "NTN 安装完成，版本检查通过": "NTN installation complete, version check passed",
  "NTN 操作失败": "NTN operation failed",
  "配置已生效并保存至 Flash": "Settings applied and saved to flash",
  "配置已临时生效，重启后失效": "Settings applied for this session only",
  "自检未完成，请确认连接和固件支持": "Self-test incomplete; check the connection and firmware support",
  "外置 NOR": "External NOR",
  "离线存储": "Offline storage",
  "初始化或分区异常": "Initialization or partition fault",
  "可用": "Available",
  "不可用": "Unavailable",
  "检测到存储异常": "Storage issue detected",
  "存储检查通过": "Storage checks passed",
  "RS232 速率扫描": "RS232 baud scan",
  "取消自检": "Cancel self-test",
  "自检已取消": "Self-test cancelled",
  "全部 7 档": "All 7 bands",
  "标准链路自检 (4/8帧)": "Standard scan (4/8 frames)",
  "工程长测 64帧": "Long run (64 frames)",
  "工程长测 256帧": "Long run (256 frames)",
  "已取消": "Cancelled",
  "已提交，结果待回读": "Submitted; awaiting readback",
  "已恢复原速": "Restored",
  "超时自动回退原速": "Timeout reverted",
  "恢复原速失败": "Restore failed",
  "安全通道失效": "Unsafe channel",
  "无需恢复": "N/A",
  "有效": "Valid",
  "超时": "Timeout",
  "未发": "Unsent",
  "结果不明": "Unknown",
  "设备与 7 档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Device and 7 RS232 bauds passed (current cable/adapter/sample app-layer check only)",
  "指定单档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Target RS232 band check passed (current cable/adapter/sample app-layer check only)",
  "当前 MCU 固件不支持多波特率链路自检": "Current MCU firmware does not support multi-baud link self-test",
  "正在执行 7 档 RS232 速率链路自检": "Running 7-speed RS232 rate and link self-test",
  "设备与 7 档 RS232 链路自检通过": "Device and all 7 RS232 baud links passed",
  "检测到 RS232 速率或链路异常": "RS232 rate or link error detected",
  "通过": "Passed",
  "失败": "Failed",
  "检测中…": "Testing…",
  "未测试": "Untested",
  "待测试": "Pending",
  "配置": "Configuration",
  "已加载保存配置": "Saved settings loaded",
  "未加载保存配置": "Saved settings not loaded",
  "NTN 入网": "NTN registration",
  "NTN 最近错误码": "Last NTN error code",
  "外置 NOR 初始化失败，终端正尝试启动片内固件": "External NOR failed to initialize; booting the on-chip application",
  "外置 NOR 初始化失败，终端停在 BL2": "External NOR failed to initialize; terminal stopped in BL2",
  "请先在模式0下查询运行状态；模式1请使用蓝牙App": "First query Runtime status in Mode 0; use Bluetooth in Mode 1",
  "当前为模式1，请使用蓝牙App查询NTN和SIM状态": "The device is in Mode 1; use Bluetooth to query NTN and SIM status",
  "当前通道忙，请稍后查询": "Channel busy; query again later",
  "查询失败，状态未知": "Query failed; status unknown",
  "未入网": "Not registered",
  "已入网（本地）": "Registered (home)",
  "入网被拒": "Registration denied",
  "入网状态未知": "Registration unknown",
  "已入网（漫游）": "Registered (roaming)",
  "已插卡，SIM就绪": "SIM inserted and ready",
  "已插卡，需要PIN": "SIM inserted; PIN required",
  "已插卡，需要PUK": "SIM inserted; PUK required",
  "已插卡，需要PIN2": "SIM inserted; PIN2 required",
  "已插卡，需要PUK2": "SIM inserted; PUK2 required",
  "SIM未就绪（未插卡或不可用）": "SIM not ready (absent or unavailable)",
  "未插卡": "SIM absent",
  "查询超时：请检查波特率、连接和模式1维护状态": "Query timed out: check baud rate, connection and Mode 1 maintenance",
  "请等待当前查询结束": "Wait for the current query to finish",
  "查询发送失败": "Query could not be sent",
  "串口已断开，请重新连接并查询": "Serial disconnected. Reconnect and query again",
  "设备已重启，请重新查询": "Device restarted. Query again",
  "实际生效": "Effective",
  "定位有效": "Valid fix",
  "未定位": "No fix",
  "时间无效": "Invalid time",
  "名称请求失败，请检查固件支持和连接状态": "Name request failed: check firmware support and connection",
  "蓝牙名称格式无效": "Invalid Bluetooth name",
  "串口已断开，可重新连接已授权串口。": "Serial disconnected. You can reconnect the authorized port.",
  "请使用选择并连接串口，明确选择目标端口": "Use Select and connect to choose the target port explicitly",
  "维护状态未知": "Maintenance state unknown",
  "已有维护操作进行中": "A maintenance operation is already in progress",
  "维护操作未收到确认，请查询维护入口状态后重试": "Maintenance was not confirmed. Query the maintenance entry status before retrying.",
  "改速未收到确认，请核对设备实际波特率后重试": "The speed change was not confirmed. Check the device baud rate before retrying.",
  "正在请求浏览器串口权限，请在弹出的端口列表中选择 USB 转 RS232 对应的 COM 口。": "Requesting browser serial permission. Select the COM port for the USB-to-RS232 adapter in the dialog.",
  "正在请求浏览器串口权限，请在弹出的端口列表中选择 USB 转 RS232 有线串口。": "Requesting browser serial permission. Select the wired USB-to-RS232 serial port in the dialog.",
  "尚未授权串口。点击“选择并连接串口”后，在浏览器弹窗选择 USB 转 RS232 对应的 COM 口。": "No serial port is authorized yet. Select the USB-to-RS232 COM port in the browser dialog after clicking Select and connect.",
  "串口意外断开，请检查 USB 连接和 USB 转 RS232 设备。": "The serial port disconnected unexpectedly. Check the USB connection and USB-to-RS232 adapter.",
  "未选择串口，或浏览器没有发现可选端口。请确认 USB 转 RS232 已在设备管理器中显示为 COM 口。": "No serial port was selected, or the browser found no available port. Confirm that the USB-to-RS232 adapter appears as a COM port in Device Manager.",
  "浏览器阻止了串口权限。请用 Chrome/Edge 桌面版，并通过 http://127.0.0.1:18787 打开本页面。": "The browser blocked serial permission. Use desktop Chrome or Edge and open this page through http://127.0.0.1:18787.",
  "浏览器阻止了串口权限。请用 Chrome/Edge 桌面版，并通过本地安全地址打开本页面。": "The browser blocked serial permission. Use desktop Chrome or Edge and open this page via a local secure origin.",
  "串口无法打开，通常是被 VS Code 串口监视器、串口助手等程序占用。请关闭占用程序后重试。": "The serial port cannot be opened. It is usually in use by VS Code Serial Monitor, a terminal program, or another tool. Close it and retry.",
  "串口无法打开，可能涉及端口占用、驱动异常或设备状态异常。请确认已释放且无其他程序/标签页占用后重试。": "Unable to open the serial port. This may involve port occupancy, driver issues, or device state. Confirm the port is released and not held by another app or tab, then retry.",
  "串口接收异常（帧/校验/Break 错误），请检查波特率与线路；正在关闭并释放当前会话以便重连。": "Serial receive error (framing/parity/break). Check baud rate and cabling; closing and releasing the session so you can reconnect.",
  "串口接收缓冲区溢出，正在关闭并释放当前会话以便重连。": "Serial receive buffer overrun. Closing and releasing the session so you can reconnect.",
  "串口状态冲突（端口仍处于打开状态），请先完成释放后再重新连接。": "Serial port state conflict (port is still open). Release the port before reconnecting.",
  "串口关闭超时，底层端口可能仍未释放。请点击“重试释放串口”；若仍失败请关闭占用标签页并检查驱动。": "Serial port close timed out; the underlying handle may still be open. Click Retry Release; if it still fails, close the tab holding the port and check the driver.",
  "串口释放失败，底层句柄可能仍未关闭。请点击“重试释放串口”；若仍失败请关闭占用标签页并检查驱动。": "Failed to release the serial port; the underlying handle may still be open. Click Retry Release; if it still fails, close the tab holding the port and check the driver.",
  "串口读取异常中断（驱动、线路或参数异常），正在释放当前会话以便重连。": "Serial read interrupted (driver, line, or parameter error). Releasing the session so you can reconnect.",
  "串口发送异常中断，请检查连接、线路和波特率设置。": "Serial write interrupted. Check the connection, wiring, and baud rate settings.",
  "串口意外断开，已释放端口；请检查 USB 连接和波特率后重新连接。": "Serial disconnected unexpectedly and the port has been released. Check the USB connection and baud rate, then reconnect.",
  "串口读取异常中断，正在释放当前会话以便重连。": "Serial read interrupted unexpectedly; releasing the session so you can reconnect.",
  "正在打开串口": "Opening serial",
  "正在释放串口": "Releasing serial",
  "释放失败": "Release failed",
  "重试释放串口": "Retry Release",
  "蓝牙正在为当前同一终端修改 RS232 波特率，正在释放有线串口…": "Bluetooth is changing RS232 baud rate for this terminal; releasing wired serial…",
  "有线串口已安全释放，正在通过蓝牙写入并回读新 RS232 波特率…": "Wired serial released safely; writing and verifying the new RS232 baud rate over Bluetooth…",
  "蓝牙改速未确认设备当前波特率，有线串口已保持断开；请核对设备实际速率后手动重连。": "Bluetooth baud change did not confirm the active device baud rate. Wired serial remains disconnected; verify the actual device baud rate before reconnecting.",
  "有线串口存在未释放资源，请先在【有线串口配置台】完成释放后再通过蓝牙修改波特率": "Wired serial has unreleased resources. Release it in the Wired Serial Console before changing baud rate over Bluetooth.",
  "有线串口已连接但尚未核验与当前蓝牙终端为同一设备，请先断开有线串口（或读取有线设备身份核验同板）后再通过蓝牙修改波特率": "Wired serial is connected but not verified as the same terminal as Bluetooth. Disconnect wired serial (or verify identity) before changing baud rate over Bluetooth.",
  "当前有线串口正在执行升级、维护或查询任务，请等待完成后再通过蓝牙修改波特率": "Wired serial is busy with upgrade, maintenance, or query operations. Wait for completion before changing baud rate over Bluetooth.",
  "已有蓝牙改速协调事务正在进行中": "A Bluetooth baud coordination transaction is already in progress",
  "NTN 命令执行成功": "NTN command succeeded",
  "NTN 命令格式错误 (error=1)": "NTN command syntax error (error=1)",
  "NTN 通道忙 (error=6)": "NTN channel busy (error=6)",
  "NTN 模组响应超时 (error=12)": "NTN module response timed out (error=12)",
  "正在执行终端设备自检…": "Running terminal self-test…",
  "终端自检未完成，请确认蓝牙连接与固件支持": "Terminal self-test incomplete; check Bluetooth link and firmware support",
  "外置 NOR Flash": "External NOR Flash",
  "离线续传队列": "Offline queue",
  "参数持久化": "Settings persistence",
  "使用默认配置": "Using default settings",
  "GNSS 定位": "GNSS fix",
  "卫星网络注册": "Satellite network registration",
  "终端 SN": "Terminal SN",
  "尚未查询": "Not queried yet",
  "正在查询…": "Querying…",
  "定位数据异常": "Invalid GNSS data",
  "数据陈旧 (>5s)": "Stale data (>5s)",
  "数据陈旧": "Stale data",
  "质量": "Quality",
  "时间查询失败": "Time query failed",
  "已落盘": "Persisted",
  "仅 RAM 临时生效": "Volatile (RAM only)",
  "未知": "Unknown",
  "运行生效 (effective)": "Effective",
  "掉电保存 (saved)": "Saved",
  "持久化 (persisted)": "Persisted",
  "模式 0 (AT 透传)": "Mode 0 (AT pass-through)",
  "模式 1 (数据终端)": "Mode 1 (Data terminal)",
  "已同步设备真实配置": "Synced with live device settings",
  "配置已保存并回读核验通过": "Settings saved and verified by readback",
  "配置已临时生效（未持久化至 Flash）": "Settings applied temporarily (not persisted to Flash)",
  "配置已生效（持久化状态未知）": "Settings applied (persistence unknown)",
  "定位查询失败": "GNSS query failed",
  "GNSS 未配置": "GNSS not configured",
  "未上报": "Not reported",
  "（已写入蓝牙 VM，断开蓝牙连接后自动生效）": " (saved to BT VM; applies after Bluetooth disconnects)",
  "正在通过 CTRL2 发送 NTN 命令，等待模组响应…": "Sending NTN command via CTRL2, waiting for module reply…",
  "蓝牙名称状态读取失败": "Failed to read Bluetooth name status",
  "正在读取终端设置…": "Reading terminal settings…",
  "正在顺序写入并回读核验…": "Writing settings sequentially and verifying readback…",
  "部分配置已生效，后续写入失败": "Some settings applied; subsequent write failed",
  "配置读写或回读核验失败": "Settings read/write or readback verification failed",
  "正在等待 MCU 本地响应…": "Waiting for MCU local reply…",
  "正在等待 NTN 模组响应…": "Waiting for NTN module reply…",
  "正在接收 NTN 模组分段响应…": "Receiving fragmented NTN module reply…",
  "NTN 命令请求失败": "NTN command request failed",
  "MCU 命令请求失败": "MCU command request failed",
  "设置事务失败：": "Settings transaction failed: ",
  "配置名": "Configured name",
  "提示：设备响应未携带明确的持久化布尔标志，当前 Flash 持久化状态未知。": "Note: The device response did not include an explicit persistence boolean flag; Flash persistence status is unknown.",
  "查询超时": "Query timed out",
  "模组通道忙": "Modem channel busy",
  "模组返回错误": "Modem returned error",
  "查询失败": "Query failed",
  "历史读数": "Historical reading",
  "设备配置回读缺少必需字段或取值非法": "Device settings readback is missing required fields or has invalid values",
  "设备回读值与写入预期不一致，请检查终端状态": "Device readback does not match expected values; check terminal state",
  "RS232 波特率保存至外部 Flash 失败 (+MCUERROR:3)": "Failed to persist RS232 baud rate to external Flash (+MCUERROR:3)",
  "RS232 波特率已临时生效（未持久化至 Flash）": "RS232 baud rate applied temporarily (not persisted to Flash)",
  "RS232 波特率已生效（持久化状态未知）": "RS232 baud rate applied (persistence status unknown)",
  "RS232 波特率已保存并回读核验通过": "RS232 baud rate saved and verified by readback",
  "注意：新波特率": "Note: New baud rate",
  "仅在当前运行期临时生效": "applies temporarily in RAM only",
  "掉电保存值": "saved value",
  "未更新": "not updated",
  "未持久化至 Flash": "not persisted to Flash",
  "RS232 波特率": "RS232 baud rate",
  "已生效，Flash 持久化状态未知": "applied; Flash persistence status is unknown",
  "(空响应)": "(empty reply)",
  "已断开蓝牙 BLE 升级通道": "Bluetooth BLE update channel disconnected",
  "等待选择 BLE 蓝牙芯片或导入 .ufw 固件。": "Select a BLE Bluetooth chip or import a .ufw firmware file.",
  "✓ RCSP 设备双向认证通过": "✓ RCSP mutual authentication passed",
  "等待点击【升级后重连核验新版本】": "Click Reconnect & Verify Version after reboot",
  "UDP 目标服务器 (HOST & PORT)": "UDP target server (HOST & PORT)",
  "未连接经典蓝牙 SPP。连接握手机制为只读查询 AT+MCUVER?（分阶段超时保护）。": "Classic Bluetooth SPP disconnected. Handshake performs a read-only AT+MCUVER? query with staged timeouts.",
  "重要：浏览器无法直接搜索未配对的经典蓝牙。请先在系统蓝牙设置中完成目标终端的配对，再点击下方按钮连接。Windows 若已绑定虚拟串口且标准 SPP 无法打开，可改用【兼容模式：系统蓝牙传出 COM 口】。": "Important: Browsers cannot scan unpaired Classic Bluetooth devices. Pair the target terminal in system Bluetooth settings first, then click connect below. On Windows, use Outgoing COM compatibility mode if standard SPP cannot open a bound virtual COM port.",
  "浏览器无法直接搜索未配对的经典蓝牙。请先在系统蓝牙设置中完成目标终端（如 NTN-Terminal-<IMEI>）的": "Browsers cannot scan unpaired Classic Bluetooth devices. First pair the target terminal (e.g. NTN-Terminal-<IMEI>) in system Bluetooth settings: ",
  "配对": "pair",
  "，再点击下方按钮连接。若弹窗显示“找不到任何兼容设备”，请确认已完成系统配对且浏览器拥有蓝牙权限。": ", then click connect below. If the chooser shows no compatible devices, confirm the terminal is paired and the browser has Bluetooth permission.",
  "模式 1 蓝牙业务数传 (SPP · CTRL2 0x09/0x0A)": "Mode 1 Bluetooth Data Transfer (SPP · CTRL2 0x09/0x0A)",
  "连接业务蓝牙后自动查询 AT+MCUCAP? 与 AT+MCUDATASRC? 能力状态。": "Automatically queries AT+MCUCAP? and AT+MCUDATASRC? after connecting business Bluetooth.",
  "当前数传输入源：— · 桥同步：— · 蓝牙可发：— · 队列：—": "Data source: — · Bridge sync: — · BT TX ready: — · Queue: —",
  "当前数传输入源：— · 桥同步：— · 蓝牙可发：— · 队列上限：—": "Data source: — · Bridge sync: — · BT TX ready: — · Queue limit: —",
  "当前数传输入源：旧固件不支持": "Data source: unsupported by legacy firmware",
  "切换至蓝牙 SPP 数传前请先停止有线 RS232 传感器发送；蓝牙断开后不会自动切回串口，重启后默认恢复 RS232。": "Stop wired RS232 sensor transmissions before switching to Bluetooth SPP. Disconnecting Bluetooth does not auto-revert to RS232; reboot restores RS232 by default.",
  "刷新数传状态": "Refresh data source",
  "串口 RS232 数传": "Wired RS232 source",
  "蓝牙 SPP 数传 (RAM)": "Bluetooth SPP source (RAM)",
  "输入格式": "Input format",
  "文本 (UTF-8)": "Text (UTF-8)",
  "HEX 十六进制": "HEX bytes",
  "业务数传负载 (1–256 字节，仅当模式 1 且来源为 SPP 且就绪时可发)": "Payload (1–256 bytes, sendable only in Mode 1 when SPP source is active and ready)",
  "输入文本或十六进制字节（如 01 02 03 04）": "Enter text or hex bytes (e.g. 01 02 03 04)",
  "发送业务数据": "Send payload",
  "清空下行记录": "Clear downlink",
  "等待连接并切换至模式 1 蓝牙 SPP 数传。": "Connect and switch to Mode 1 Bluetooth SPP data source.",
  "NTN 下行数据接收 (CTRL2 0x06 · NTN_DOWNLINK)": "NTN Downlink Receive (CTRL2 0x06 · NTN_DOWNLINK)",
  "等待接收 NTN 下行数据…": "Waiting for NTN downlink data…",
  "浏览器无法直接搜索未配对的经典蓝牙。请先在系统蓝牙设置中完成目标终端（如 NTN-Terminal-": "Browsers cannot scan unpaired Classic Bluetooth devices. First pair the target terminal (e.g. NTN-Terminal-",
  "）的": ") in system Bluetooth settings: ",
  "等待蓝牙连接…": "Waiting for Bluetooth connection…",
  "等待蓝牙连接…\n": "Waiting for Bluetooth connection…\n",
  "SPP 数传就绪": "SPP ready",
  "SPP 未就绪": "SPP not ready",
  "当前 RS232 数传": "Active: RS232",
  "待重新确认": "Needs reconfirmation",
  "待查询能力": "Pending capability check",
  "已支持 (待查状态)": "Supported (status pending)",
  "当前设备固件 AT+MCUCAP? 未声明 bt_data_src=true，已禁用模式 1 蓝牙数传入口。": "Device firmware AT+MCUCAP? does not report bt_data_src=true; Mode 1 Bluetooth data transfer is disabled.",
  "当前数传来源尚未回读确认（发送已锁定），请点击【刷新数传状态】重新确认设备真实状态。": "Data source has not been confirmed by readback (sending locked). Click Refresh data source to recheck.",
  "正在查询或等待查询 AT+MCUCAP? / AT+MCUDATASRC? 状态。": "Querying or waiting to query AT+MCUCAP? / AT+MCUDATASRC? status.",
  "模式 1 蓝牙 SPP 数传已就绪，可发送 1–256 字节原始业务数据（单包在途，7 秒回执超时判定为结果未知，不自动重发）。": "Mode 1 Bluetooth SPP data transfer is ready (1–256 bytes, one frame in flight; 7 s ACK timeout is reported as unknown without auto-resend).",
  "当前业务数传输入源为有线 RS232（开机默认）。如需通过蓝牙发数，请先停止串口仪表发送，再点击【蓝牙 SPP 数传 (RAM)】。": "Current data source is wired RS232 (boot default). Stop RS232 sensor transmissions first, then click Bluetooth SPP source (RAM).",
  "已就绪：可输入文本或 HEX 发送 1–256 字节业务数据。": "Ready: enter text or HEX to send 1–256 bytes of payload.",
  "仅当固件支持、处于模式 1 且有效来源为 SPP 且就绪时才允许发送。": "Sending is allowed only when supported, in Mode 1, with SPP selected and ready.",
  "HEX 含非法字符": "Invalid HEX characters",
  "超限": "Limit exceeded",
  "MCU 主控固件蓝牙升级 (SPP · CTRL2 0x0B/0x0C)": "MCU Firmware Update via Bluetooth (SPP · CTRL2 0x0B/0x0C)",
  "连接业务蓝牙后自动核对 AT+MCUCAP? (bt_mcu_ota)。复用现有签名固件 (.bin / 整机 .hex)、MCUboot ECDSA-P256 验签及冻版 BL2 试启动机制，并完整保留有线 RS232 (19200) 救援通道。": "Automatically verifies AT+MCUCAP? (bt_mcu_ota) after connecting business Bluetooth. Reuses signed images (.bin / full .hex), MCUboot ECDSA-P256 verification, frozen BL2 trial boot, and preserves wired RS232 (19200) recovery.",
  "选择 MCU 签名固件 (.bin 或整机 .hex)": "Select signed MCU firmware (.bin or full .hex)",
  "查询升级状态": "Query OTA status",
  "开始蓝牙升级 MCU": "Start MCU BT update",
  "中止 / 清理会话": "Abort / clear session",
  "重连后核验新版本": "Verify version after reconnect",
  "尚未选择 MCU 固件文件（支持 app.signed.bin 或整机 .hex，自动提取并校对 NTHC 描述符与 SHA-256）。": "No MCU firmware selected (supports app.signed.bin or full .hex; extracts and verifies NTHC descriptor and SHA-256).",
  "设备状态：—": "Device status: —",
  "等待重连核验": "Pending reconnect verify",
  "升级进行中": "Update in progress",
  "待核验新版本": "Pending version check",
  "可发起升级": "Ready to update",
  "前置条件未就绪": "Prerequisites not ready",
  "当前设备固件 AT+MCUCAP? 未声明 bt_mcu_ota=true，已禁用蓝牙 MCU 升级入口（可继续使用有线 RS232 升级）。": "Device firmware AT+MCUCAP? does not report bt_mcu_ota=true; Bluetooth MCU update is disabled (wired RS232 update remains available).",
  "当前设备支持经典蓝牙 SPP 升级 MCU 固件（CTRL2 0x0B/0x0C，512 B/帧）。请选择签名固件包后点击【开始蓝牙升级 MCU】。": "Device supports Classic Bluetooth SPP MCU updates (CTRL2 0x0B/0x0C, 512 B/frame). Select a signed image and click Start MCU BT update.",
  "NTN 模组固件蓝牙升级 (SPP · CTRL2 0x0D/0x0E · NUPG v1)": "NTN Module Firmware Update via Bluetooth (SPP · CTRL2 0x0D/0x0E · NUPG v1)",
  "连接业务蓝牙后自动核对 AT+MCUCAP? (bt_ntn_ota)。复用现有 NOR 缓存、SHA-256 读回校验、BootROM 安装器与 AT+CGMR 判版；支持任意勾选 E31 / DSP / 二级 Boot / NV，并默认开启 deflate 压缩 + 2 帧窗口加速（零额外 MCU RAM/Flash），升级前需处于模式 0（AT 透传模式）。": "Automatically verifies AT+MCUCAP? (bt_ntn_ota) after connecting business Bluetooth. Reuses NOR staging, SHA-256 readback check, BootROM installer, and AT+CGMR version check. Supports any subset of E31 / DSP / Secondary Boot / NV with deflate compression and 2-frame windowing (zero extra MCU RAM/Flash); requires Mode 0 (AT transparent).",
  "连接业务蓝牙后自动核对 AT+MCUCAP? (bt_ntn_ota)。支持任意勾选 E31 / DSP / 二级 Boot / NV，默认开启 deflate 压缩 + 2 帧窗口加速，升级前需处于模式 0（AT 透传模式）。": "Automatically verifies AT+MCUCAP? (bt_ntn_ota) after connecting business Bluetooth. Supports any subset of E31 / DSP / Secondary Boot / NV with deflate compression and 2-frame windowing; requires Mode 0 (AT transparent).",
  "E31 主固件 (.bin，可选)": "E31 main firmware (.bin, optional)",
  "DSP 固件 (.bin，可选)": "DSP firmware (.bin, optional)",
  "二级 Boot (.bin，可选)": "Secondary Boot (.bin, optional)",
  "NV 参数 (.xml / .bin，可选)": "NV config (.xml / .bin, optional)",
  "查询 NTN 升级状态": "Query NTN OTA status",
  "1. 上传并校验缓存": "1. Upload & verify cache",
  "2. 确认安装到模组": "2. Confirm & install",
  "中止上传": "Abort upload",
  "核验模组版本 (AT+CGMR)": "Verify module version (AT+CGMR)",
  "尚未选择 NTN 固件文件（至少选择一项 E31 / DSP / 二级 Boot / NV，总大小不超过 3,129,344 B）。": "No NTN firmware selected (pick at least one of E31 / DSP / Secondary Boot / NV, max 3,129,344 B total).",
  "模组缓存与安装状态：—": "Module cache & install status: —",
  "模组烧录中": "Flashing module",
  "缓存/校验中": "Uploading / verifying",
  "缓存就绪可安装": "Cache ready to install",
  "安装已完成": "Install complete",
  "存在待恢复安装": "Pending recovery install",
  "支持蓝牙 NTN 升级": "BT NTN update supported",
  "当前设备固件 AT+MCUCAP? 未声明 bt_ntn_ota=true，已禁用蓝牙 NTN 升级入口（可继续使用有线 RS232 升级）。": "Device firmware AT+MCUCAP? does not report bt_ntn_ota=true; Bluetooth NTN update is disabled (wired RS232 update remains available).",
  "当前设备支持经典蓝牙 SPP 升级 NTN 模组（CTRL2 0x0D/0x0E · NUPG v1）。请确认处于模式 0 后选择 E31 / DSP / 二级 Boot / NV 固件。": "Device supports Classic Bluetooth SPP NTN module updates (CTRL2 0x0D/0x0E · NUPG v1). Ensure Mode 0 and select E31 / DSP / Secondary Boot / NV files.",
  "蓝牙已断开": "Bluetooth disconnected",
  "蓝牙未连接，尚未读取终端设置。": "Bluetooth disconnected; terminal settings not yet read.",
  "已连接有线串口，点击【读取当前串口设备蓝牙名】或直接扫描附近 NTN 蓝牙。": "Wired serial connected. Click Identify Wired Serial Bluetooth Name or scan nearby NTN devices.",
  "回读核验未通过": "Readback verification failed",
  "正在自动识别并连接目标蓝牙芯片 (BLE 0xAE00)…": "Auto-detecting and connecting target BLE chip (0xAE00)…",
  "正在扫描附近 NTN 蓝牙设备并与当前串口核对…": "Scanning nearby NTN BLE devices and matching against wired serial…",
  "待手动确认的 NTN 蓝牙": "NTN Bluetooth (confirm manually)",
  "其他Ntn蓝牙": "Other NTN Bluetooth",
  "未连接有线串口，无法自动寻找对应的蓝牙，请点击手动选择或确保目标终端已上电广播。": "Wired serial disconnected; cannot auto-match. Select manually or confirm the terminal is advertising.",
  "名称来自串口回读": "Name from wired serial",
  "名称来自 Windows 蓝牙": "Name from system Bluetooth",
  "名称来自 BLE 广播": "Name from BLE advertisement",
  "名称来自已认证的浏览器设备": "Name from authenticated browser device",
  "MAC: 浏览器未暴露": "MAC: hidden by browser",
  "本次收到 BLE 广播": "BLE advertisement received",
  "本次未收到 BLE 广播": "No BLE advertisement received",
  "当前已认证连接": "Authenticated connection",
  "本机 BLE 自动直连（免弹窗）": "Host BLE direct (no popup)",
  "浏览器已有授权": "Already authorized by browser",
  "需要浏览器确认": "Requires browser confirmation",
  "正在查询设备升级状态与安全前置条件…": "Querying device update status and safety preconditions…",
  "正在擦除外部 Flash 下载分区并建立升级会话…": "Erasing external Flash download slot and starting update session…",
  "传输完成，设备正在执行全包 SHA-256、MCUboot ECDSA-P256 验签与试启动提交…": "Transfer complete. Verifying SHA-256, MCUboot ECDSA-P256 signature, and staging trial boot…",
  "MCUboot 验签与试启动提交通过，正在通知设备重启进入 BL2 换槽…": "MCUboot verification passed. Triggering reboot for BL2 slot swap…",
  "正在核对设备 UID 与 AT+MCUOTASTAT?（等待新固件自动确认）…": "Checking device UID and AT+MCUOTASTAT? (waiting for auto-confirm)…",
  "已请求中止当前分片传输，等待当前帧返回后发送 ABORT…": "Abort requested; waiting for current chunk reply before sending ABORT…",
  "已向设备发送 ABORT 并清理蓝牙升级会话。": "Sent ABORT and cleared the Bluetooth update session.",
  "已按用户请求中止 MCU 蓝牙升级": "MCU Bluetooth update aborted by user.",
  "蓝牙 SPP 尚未连接": "Bluetooth SPP is not connected.",
  "蓝牙 SPP 尚未建立有效连接": "Bluetooth SPP has not established an active connection.",
  "请先选择有效的 MCU 签名固件文件 (.bin 或 .hex)": "Select a valid signed MCU firmware file (.bin or .hex) first.",
  "当前已有升级任务进行中": "Another update task is already in progress.",
  "MCU 蓝牙升级正在进行中": "MCU Bluetooth update is already in progress.",
  "请先重新连接重启完成后的蓝牙终端": "Reconnect the terminal over Bluetooth after reboot first.",
  "请至少选择一项 NTN 固件文件（E31 / DSP / 二级 Boot / NV）。": "Select at least one NTN firmware file (E31 / DSP / Secondary Boot / NV).",
  "请先至少选择一项 NTN 固件文件（E31 / DSP / 二级 Boot / NV）": "Select at least one NTN firmware file (E31 / DSP / Secondary Boot / NV) first.",
  "设备 NOR 存在已校验缓存 (READY)。为保证本次会话安全，请点击【1. 上传并校验缓存】执行同清单复检后再确认安装。": "Verified cache (READY) found in NOR Flash. Click 1. Upload & verify cache to re-check before installing.",
  "正在建立 NTN 蓝牙升级会话并查询缓存状态…": "Opening NTN Bluetooth update session and querying cache status…",
  "正在建立 NTN 蓝牙升级会话 (HELLO seq=1)…": "Opening NTN Bluetooth update session (HELLO seq=1)…",
  "正在核对设备 NOR 已有缓存是否与当前清单匹配…": "Checking whether existing NOR cache matches the selected package…",
  "命中同清单缓存，设备正在执行全量 SHA-256 读回校验…": "Cache manifest matched; running full SHA-256 readback verification…",
  "正在写入清单并准备 NOR 缓存区…": "Writing manifest and preparing NOR cache area…",
  "上传完成，设备正在执行后台全量 SHA-256 读回校验…": "Upload complete; running full SHA-256 readback verification in background…",
  "正在通知 MCU 启动 ST1000 BootROM 烧录安装（安装启动后请勿断电）…": "Starting ST1000 BootROM flash install (do not power off)…",
  "NTN 模组烧录返回 COMPLETE，正在核验同板 UID、AT+CGMR 与 MCU 本地通信…": "NTN flash returned COMPLETE; verifying board UID, AT+CGMR, and MCU local AT…",
  "已请求中止 NTN 固件上传，等待当前块应答后发送 ABORT…": "Abort requested; waiting for current chunk reply before sending ABORT…",
  "已按用户请求中止 NTN 固件上传": "NTN firmware upload aborted by user.",
  "已向设备发送 NUPG ABORT 并关闭上传会话。": "Sent NUPG ABORT and closed the upload session.",
  "READY 会话已接近或超过 60 秒空闲上限，请重新点击【1. 上传并校验缓存】复检缓存后再确认安装。": "READY session is near or past the 60 s idle limit. Click 1. Upload & verify cache to re-check before installing.",
  "请先完成【1. 上传并校验缓存】直至设备进入 READY 状态后再启动安装": "Complete step 1 (Upload & verify cache) until READY before starting install.",
  "设备当前处于后台校验/烧录阶段，禁止中途取消安装": "Background verification/flashing is active; cancelling install is blocked.",
  "设备后台任务运行中，禁止重复发起安装": "Background task is already running; duplicate install is blocked.",
  "当前设备固件未声明支持蓝牙 MCU 升级 (bt_mcu_ota=false)": "Device firmware does not advertise Bluetooth MCU update support (bt_mcu_ota=false).",
  "当前设备固件未声明支持蓝牙 NTN 升级 (bt_ntn_ota=false)": "Device firmware does not advertise Bluetooth NTN update support (bt_ntn_ota=false).",
  "未能读取到设备合法 24 位非零 UID，无法绑定目标板身份，已阻止 NTN 蓝牙升级": "Failed to read a valid 24-hex non-zero device UID; NTN Bluetooth update blocked.",
  "未能读取到设备合法 24 位非零 UID，已阻止发起 NTN 安装": "Failed to read a valid 24-hex non-zero device UID; NTN install blocked.",
  "未能读取到合法的 24 位十六进制设备 UID，已阻止发起升级以防重启后无法防串板核验": "Failed to read a valid 24-hex device UID; update blocked to protect post-reboot verification.",
  "新固件运行且已自动确认 (confirmed=true)": "New firmware is running and auto-confirmed (confirmed=true).",
  "MCU 本地 AT 通信复核未返回 OK": "MCU local AT check did not return OK.",
  "NTN 模组 AT+CGMR 未返回有效版本字符串，无法判定核验通过": "AT+CGMR did not return a valid version string."
};

const zhToFr = {
  "NTN终端 PC配置台": "Console PC Terminal NTN",
  "通过USB转RS232完成配置、状态检查、模式1维护和原始数据联调。": "Configuration, diagnostic, maintenance Mode 1 et tests de données brutes via USB-RS232.",
  "使用说明": "Guide d'utilisation",
  "关闭说明": "Fermer",
  "说明语言": "Langue du guide",
  "检测浏览器…": "Vérification du navigateur…",
  "Web Serial可用": "Web Serial disponible",
  "浏览器不支持Web Serial": "Web Serial non pris en charge",
  "串口未连接": "Série déconnecté",
  "RAW/普通模式": "Mode RAW / normal",
  "维护模式": "Mode maintenance",
  "有线串口配置台": "Console Série Filaire",
  "蓝牙无线控制台": "Console Bluetooth Sans Fil",
  "本地安全上下文": "Contexte local sécurisé",
  "串口连接": "Connexion série",
  "等待用户授权串口": "En attente d'autorisation série",
  "波特率": "Débit (bauds)",
  "选择并连接串口": "Sélectionner et connecter",
  "连接已授权串口": "Connecter le port autorisé",
  "断开": "Déconnecter",
  "查看已授权端口": "Ports autorisés",
  "正在检查浏览器串口能力…": "Vérification de Web Serial…",
  "请使用Chrome或Edge桌面版，并从本工程的本地服务打开页面。串口参数固定为8N1、无流控。": "Utilisez Chrome ou Edge sur ordinateur via le service local. Paramètres fixes : 8N1, sans contrôle de flux.",
  "状态与快捷查询": "État et requêtes rapides",
  "固件版本": "Version firmware",
  "能力列表": "Capacités",
  "运行状态": "État d'exécution",
  "全部配置": "Toute la config",
  "缓存队列": "File de cache",
  "UTC时间": "Heure UTC",
  "UTC 时间": "Heure UTC",
  "接收模式": "Mode de réception",
  "工作模式": "Mode de travail",
  "NTN状态": "État NTN",
  "Flash待发": "Flash en attente",
  "最近错误": "Dernière erreur",
  "查询结果": "Résultat",
  "点击快捷查询查看设备应答": "Cliquez sur une requête rapide pour voir la réponse",
  "MCU固件版本": "Firmware MCU",
  "MCU 固件版本": "Firmware MCU",
  "硬件版本": "Version matérielle",
  "编译时间": "Date de compilation",
  "常用配置": "Configuration courante",
  "以设备返回OK为成功依据": "Un retour OK de l'appareil confirme le succès.",
  "模式": "Mode",
  "模式0 · AT透传": "Mode 0 · AT transparent",
  "模式1 · RAW上行": "Mode 1 · RAW montant",
  "模式 0 · AT 透传": "Mode 0 · AT transparent",
  "模式 1 · 数据终端": "Mode 1 · Terminal données",
  "写入 MCUMODE": "Écrire MCUMODE",
  "服务器": "Serveur",
  "域名或IPv4": "Domaine ou IPv4",
  "远端端口": "Port distant",
  "本地端口": "Port local",
  "写入主机和端口": "Écrire hôte et ports",
  "网络参数": "Réseau",
  "写入APN和接收模式": "Écrire APN et réception",
  "0 · 关闭": "0 · Désactivé",
  "1 · 自动/备用": "1 · Auto / secours",
  "2 · 强制配置": "2 · Forcé",
  "主DNS": "DNS principal",
  "备DNS": "DNS secondaire",
  "写入 DNS": "Écrire DNS",
  "设备身份与上报": "Identité et rapport",
  "设备SN": "SN appareil",
  "资产上报": "Rapport d'actifs",
  "关闭": "Désactivé",
  "开启": "Activé",
  "周期/秒": "Période / s",
  "写入身份和上报": "Écrire identité et rapport",
  "RAW分块": "Paquets RAW",
  "间隔/ms": "Intervalle / ms",
  "块长": "Taille bloc",
  "等待/ms": "Attente / ms",
  "写入 RAWPACK": "Écrire RAWPACK",
  "蓝牙名称": "Nom Bluetooth",
  "连接后查询名称": "Connectez pour lire le nom",
  "手动名称": "Nom manuel",
  "保存手动名称": "Enregistrer le nom",
  "查询名称": "Lire le nom",
  "查询身份": "Lire l'identité",
  "恢复自动命名": "Rétablir AUTO",
  "刷新身份": "Actualiser l'identité",
  "设备自检": "Autodiagnostic",
  "运行设备自检": "Lancer l'autodiagnostic",
  "取消自检": "Annuler l'autodiagnostic",
  "自检已取消": "Autodiagnostic annulé",
  "标准链路自检 (4/8帧)": "Standard (4/8 trames)",
  "工程长测 64帧": "Test long 64 trames",
  "工程长测 256帧": "Test long 256 trames",
  "已取消": "Annulé",
  "已恢复原速": "Rétabli",
  "超时自动回退原速": "Repli après délai",
  "恢复原速失败": "Échec du rétablissement",
  "安全通道失效": "Canal non sûr",
  "无需恢复": "Sans objet",
  "有效": "Valides",
  "超时": "Délai",
  "未发": "Non env.",
  "全部 7 档": "Toutes les 7 vitesses",
  "已提交，结果待回读": "Soumis, lecture en attente",
  "结果不明": "Inconnu",
  "指定单档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Vérification RS232 cible réussie (câble/adaptateur/échantillon actuels uniquement)",
  "设备与 7 档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Appareil et 7 débits RS232 validés (couche applicative uniquement)",
  "尚未自检": "Non exécuté",
  "RS232 速率扫描": "Balayage débit RS232",
  "当前 MCU 固件不支持多波特率链路自检": "Le firmware MCU ne prend pas en charge l'autodiagnostic multidébit",
  "正在执行 7 档 RS232 速率链路自检": "Autodiagnostic des 7 débits RS232 en cours",
  "设备与 7 档 RS232 链路自检通过": "Appareil et 7 débits RS232 validés",
  "检测到 RS232 速率或链路异常": "Anomalie de débit ou de liaison RS232 détectée",
  "通过": "Réussi",
  "失败": "Échec",
  "检测中…": "Test en cours…",
  "未测试": "Non testé",
  "待测试": "En attente",
  "查询NTN入网": "Enregistrement NTN",
  "查询SIM状态": "État SIM",
  "网络状态每5秒更新": "Actualiser réseau / 5 s",
  "NTN入网查询": "Requête réseau NTN",
  "SIM状态查询": "Requête SIM",
  "模式1维护": "Maintenance Mode 1",
  "维护入口状态": "État maintenance",
  "执行 +++ 维护宏": "Exécuter macro +++",
  "退出维护": "Quitter la maintenance",
  "修改RS232波特率": "Changer débit RS232",
  "改速并自动重开": "Changer et rouvrir",
  "MCU 固件升级": "Mise à jour MCU",
  "升级 MCU": "Mettre à jour MCU",
  "上电恢复": "Récupération",
  "取消传输": "Annuler",
  "NTN 模组升级": "Mise à jour module NTN",
  "NTN 升级能力": "Capacité mise à jour NTN",
  "检测 BootROM": "Tester BootROM",
  "升级 NTN 模组": "Mettre à jour NTN",
  "从缓存恢复安装": "Installer depuis le cache",
  "串口终端": "Terminal série",
  "发送文本": "Envoyer texte",
  "发送HEX": "Envoyer HEX",
  "实时记录": "Journal en direct",
  "显示方式": "Affichage",
  "按行文本": "Lignes texte",
  "原始TXT / HEX": "TXT / HEX brut",
  "清空": "Effacer",
  "导出日志": "Exporter le journal",
  "蓝牙芯片固件升级 (AC6323A · BLE 直连)": "Mise à jour puce Bluetooth (AC6323A · BLE direct)",
  "BLE 未连接": "BLE déconnecté",
  "步骤 1 · 连接并认证设备": "Étape 1 · Connexion et authentification",
  "步骤 2 · 查看当前版本": "Étape 2 · Version actuelle",
  "步骤 3 · 升级后核验版本": "Étape 3 · Vérification post-MAJ",
  "待连接验证": "En attente de connexion",
  "待升级后核验": "En attente de vérification",
  "直接连接蓝牙设备": "Connecter directement en Bluetooth",
  "多台设备：先扫描区分再连接": "Multi-appareils : scanner et choisir",
  "识别当前串口设备蓝牙名": "Lire le nom BT du port série",
  "断开蓝牙": "Déconnecter Bluetooth",
  "连接上方勾选的设备": "Connecter l'appareil sélectionné",
  "选择蓝牙固件包 (.ufw)": "Choisir le firmware (.ufw)",
  "选择版本清单 (.json，可选)": "Manifeste (.json, optionnel)",
  "开始升级蓝牙固件": "Démarrer la mise à jour BT",
  "导出验收记录": "Exporter le rapport",
  "尚未选择 .ufw 蓝牙固件文件。": "Aucun fichier .ufw sélectionné.",
  "单备份升级阶段接力 / 重启核验": "Relais Loader / Vérification après redémarrage",
  "阶段 2：选择升级引导器 (Loader) 继续写入": "Étape 2 : Sélectionner le Loader pour continuer",
  "升级后重连核验新版本": "Reconnecter et vérifier la version",
  "BLE 固件传输进度": "Progression du transfert BLE",
  "等待选择 BLE 蓝牙芯片或导入 .ufw 固件。": "Sélectionnez un appareil BLE ou un fichier .ufw.",
  "经典蓝牙 SPP 终端业务连接": "Liaison métier Bluetooth Classique SPP",
  "业务蓝牙未连接": "SPP métier déconnecté",
  "连接已配对蓝牙终端 (标准 SPP)": "Connecter un terminal appairé (SPP standard)",
  "兼容模式：系统蓝牙传出 COM 口": "Mode compatible : port COM BT sortant",
  "取消握手": "Annuler",
  "断开业务蓝牙": "Déconnecter SPP",
  "终端版本、状态与终端设备自检": "Version, état et autodiagnostic terminal",
  "查询 MCU 版本": "Lire version MCU",
  "查询运行状态": "Lire état",
  "运行终端设备自检": "Lancer autodiagnostic",
  "硬件 / Build": "Matériel / Build",
  "运行模式 / 队列": "Mode / File",
  "终端设备自检（范围同手机 App）": "Autodiagnostic terminal (identique App mobile)",
  "尚未执行终端自检": "Autodiagnostic non exécuté",
  "蓝牙名称与终端身份": "Nom Bluetooth et identité",
  "查询名称与身份": "Lire nom et identité",
  "刷新模组身份": "Actualiser identité",
  "终端 GNSS 定位与 UTC 授时": "GNSS et heure UTC du terminal",
  "刷新定位与时间": "Actualiser GNSS / UTC",
  "仅查 UTC 时间": "UTC uniquement",
  "每 5 秒自动刷新定位": "Actualiser GNSS / 5 s",
  "定位状态": "État GNSS",
  "纬度 / 经度": "Latitude / Longitude",
  "海拔 / 地面速度": "Altitude / Vitesse",
  "卫星数 / 定位质量": "Satellites / Qualité",
  "星座配置": "Constellations",
  "数据龄期 (GNSS / UTC)": "Âge des données (GNSS / UTC)",
  "最近刷新时刻": "Dernière mise à jour",
  "NTN 卫星入网与 SIM 状态": "Enregistrement satellite NTN et SIM",
  "查询 NTN 入网": "Lire état NTN",
  "查询 SIM 状态": "Lire état SIM",
  "网络状态每 5 秒自动刷新": "Actualiser réseau / 5 s",
  "NTN 注册状态": "Enregistrement NTN",
  "SIM 卡状态": "État SIM",
  "终端参数设置（顺序写入并逐项回读核验）": "Paramètres terminal (écriture et relecture)",
  "读取终端设置": "Lire les paramètres",
  "保存并回读核验": "Enregistrer et vérifier",
  "写入 RS232 波特率": "Écrire débit RS232",
  "双目标手工 AT 调试 (CTRL2)": "Débogage AT manuel (MCU / NTN)",
  "发送至 MCU": "Envoyer au MCU",
  "发送至 NTN 模组": "Envoyer au module NTN",
  "蓝牙协议帧与事件日志": "Journal CTRL2 et événements Bluetooth",
  "未连接": "Déconnecté",
  "蓝牙未连接": "Bluetooth déconnecté",
  "网络状态未知": "État réseau inconnu",
  "SIM状态未知": "État SIM inconnu",
  "待重连核验新版本": "En attente de reconnexion pour vérifier la version",
  "等待连接 Loader (阶段2)": "En attente du Loader (Étape 2)",
  "BLE 固件升级中": "Mise à jour BLE en cours",
  "恢复引导器 (Loader) 已就绪": "Loader de récupération prêt",
  "BLE 升级异常/待恢复": "Erreur BLE / récupération requise",
  "待人工核验目标身份": "Vérification manuelle requise",
  "升级后回读核验未通过": "Échec de vérification post-MAJ",
  "SPP 握手中…": "Poignée de main SPP…",
  "业务蓝牙 SPP 已连接": "Bluetooth SPP métier connecté",
  "经典蓝牙 SPP 已断开。": "Bluetooth Classique SPP déconnecté."
};

const zhToRu = {
  "NTN终端 PC配置台": "ПК-консоль терминала NTN",
  "通过USB转RS232完成配置、状态检查、模式1维护和原始数据联调。": "Настройка, диагностика, обслуживание Режима 1 и отладка сырых данных через USB-RS232.",
  "使用说明": "Руководство",
  "关闭说明": "Закрыть",
  "说明语言": "Язык руководства",
  "检测浏览器…": "Проверка браузера…",
  "Web Serial可用": "Web Serial доступен",
  "浏览器不支持Web Serial": "Web Serial не поддерживается",
  "串口未连接": "Порт отключён",
  "RAW/普通模式": "RAW / обычный режим",
  "维护模式": "Режим обслуживания",
  "有线串口配置台": "Проводная консоль (RS232)",
  "蓝牙无线控制台": "Беспроводная Bluetooth-консоль",
  "本地安全上下文": "Локальный защищённый режим",
  "串口连接": "Подключение COM-порта",
  "等待用户授权串口": "Ожидание выбора порта",
  "波特率": "Скорость",
  "选择并连接串口": "Выбрать и подключить",
  "连接已授权串口": "Подключить разрешённый порт",
  "断开": "Отключить",
  "查看已授权端口": "Разрешённые порты",
  "正在检查浏览器串口能力…": "Проверка поддержки Web Serial…",
  "请使用Chrome或Edge桌面版，并从本工程的本地服务打开页面。串口参数固定为8N1、无流控。": "Используйте Chrome или Edge на ПК через локальный сервер. Параметры порта: 8N1, без управления потоком.",
  "状态与快捷查询": "Статус и быстрые запросы",
  "固件版本": "Версия прошивки",
  "能力列表": "Возможности",
  "运行状态": "Статус работы",
  "全部配置": "Вся конфигурация",
  "缓存队列": "Очередь кэша",
  "UTC时间": "Время UTC",
  "UTC 时间": "Время UTC",
  "接收模式": "Режим приёма",
  "工作模式": "Режим работы",
  "NTN状态": "Статус NTN",
  "Flash待发": "Ожидает в Flash",
  "最近错误": "Последняя ошибка",
  "查询结果": "Результат запроса",
  "点击快捷查询查看设备应答": "Нажмите быстрый запрос для просмотра ответа",
  "MCU固件版本": "Прошивка MCU",
  "MCU 固件版本": "Прошивка MCU",
  "硬件版本": "Версия железа",
  "编译时间": "Время сборки",
  "常用配置": "Основные настройки",
  "以设备返回OK为成功依据": "Ответ OK от устройства подтверждает запись.",
  "模式": "Режим",
  "模式0 · AT透传": "Режим 0 · AT прозрачный",
  "模式1 · RAW上行": "Режим 1 · RAW передача",
  "模式 0 · AT 透传": "Режим 0 · AT прозрачный",
  "模式 1 · 数据终端": "Режим 1 · Терминал данных",
  "写入 MCUMODE": "Записать MCUMODE",
  "服务器": "Сервер",
  "域名或IPv4": "Домен или IPv4",
  "远端端口": "Удалённый порт",
  "本地端口": "Локальный порт",
  "写入主机和端口": "Записать хост и порты",
  "网络参数": "Сеть",
  "写入APN和接收模式": "Записать APN и приём",
  "0 · 关闭": "0 · Выкл",
  "1 · 自动/备用": "1 · Авто / резерв",
  "2 · 强制配置": "2 · Принудительно",
  "主DNS": "Основной DNS",
  "备DNS": "Резервный DNS",
  "写入 DNS": "Записать DNS",
  "设备身份与上报": "Идентификатор и отчёты",
  "设备SN": "SN устройства",
  "资产上报": "Отчёт активов",
  "关闭": "Выкл",
  "开启": "Вкл",
  "周期/秒": "Период / с",
  "写入身份和上报": "Записать SN и отчёты",
  "RAW分块": "Пакеты RAW",
  "间隔/ms": "Интервал / мс",
  "块长": "Размер блока",
  "等待/ms": "Ожидание / мс",
  "写入 RAWPACK": "Записать RAWPACK",
  "蓝牙名称": "Имя Bluetooth",
  "连接后查询名称": "Подключите для чтения имени",
  "手动名称": "Ручное имя",
  "保存手动名称": "Сохранить имя",
  "查询名称": "Запросить имя",
  "查询身份": "Запросить ID",
  "恢复自动命名": "Сбросить на AUTO",
  "刷新身份": "Обновить ID",
  "设备自检": "Самодиагностика",
  "运行设备自检": "Запустить самодиагностику",
  "取消自检": "Отменить диагностику",
  "自检已取消": "Диагностика отменена",
  "标准链路自检 (4/8帧)": "Стандарт (4/8 кадров)",
  "工程长测 64帧": "Длинный тест 64 кадра",
  "工程长测 256帧": "Длинный тест 256 кадров",
  "已取消": "Отменено",
  "已恢复原速": "Восстановлено",
  "超时自动回退原速": "Откат по таймауту",
  "恢复原速失败": "Ошибка восстановления",
  "安全通道失效": "Небезопасный канал",
  "无需恢复": "Не требуется",
  "有效": "Валидн.",
  "超时": "Таймаут",
  "未发": "Не отпр.",
  "全部 7 档": "Все 7 скоростей",
  "已提交，结果待回读": "Отправлено, ожидание проверки",
  "结果不明": "Неизв.",
  "指定单档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Проверка выбранной скорости RS232 пройдена (только текущий кабель/адаптер/образец)",
  "设备与 7 档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Устройство и 7 скоростей RS232 проверены (только прикладной уровень)",
  "尚未自检": "Не выполнялась",
  "RS232 速率扫描": "Сканирование скоростей RS232",
  "当前 MCU 固件不支持多波特率链路自检": "Текущая прошивка MCU не поддерживает тест всех скоростей RS232",
  "正在执行 7 档 RS232 速率链路自检": "Выполняется проверка 7 скоростей RS232",
  "设备与 7 档 RS232 链路自检通过": "Устройство и 7 скоростей RS232 прошли проверку",
  "检测到 RS232 速率或链路异常": "Обнаружен сбой скорости или канала RS232",
  "通过": "Пройдено",
  "失败": "Ошибка",
  "检测中…": "Проверка…",
  "未测试": "Не тестировалось",
  "待测试": "Ожидание",
  "查询NTN入网": "Регистрация NTN",
  "查询SIM状态": "Статус SIM",
  "网络状态每5秒更新": "Обновлять сеть / 5 с",
  "NTN入网查询": "Запрос сети NTN",
  "SIM状态查询": "Запрос SIM",
  "模式1维护": "Обслуживание Режима 1",
  "维护入口状态": "Статус обслуживания",
  "执行 +++ 维护宏": "Выполнить макрос +++",
  "退出维护": "Выйти из обслуживания",
  "修改RS232波特率": "Изменить скорость RS232",
  "改速并自动重开": "Изменить и переоткрыть",
  "MCU 固件升级": "Обновление MCU",
  "升级 MCU": "Обновить MCU",
  "上电恢复": "Восстановление",
  "取消传输": "Отмена",
  "NTN 模组升级": "Обновление модуля NTN",
  "NTN 升级能力": "Поддержка обновления NTN",
  "检测 BootROM": "Проверить BootROM",
  "升级 NTN 模组": "Обновить модуль NTN",
  "从缓存恢复安装": "Установить из кэша",
  "串口终端": "Последовательный терминал",
  "发送文本": "Отправить текст",
  "发送HEX": "Отправить HEX",
  "实时记录": "Журнал в реальном времени",
  "显示方式": "Вид журнала",
  "按行文本": "Строки текста",
  "原始TXT / HEX": "Сырой TXT / HEX",
  "清空": "Очистить",
  "导出日志": "Экспорт журнала",
  "蓝牙芯片固件升级 (AC6323A · BLE 直连)": "Обновление чипа Bluetooth (AC6323A · прямой BLE)",
  "BLE 未连接": "BLE отключён",
  "步骤 1 · 连接并认证设备": "Шаг 1 · Подключение и проверка",
  "步骤 2 · 查看当前版本": "Шаг 2 · Текущая версия",
  "步骤 3 · 升级后核验版本": "Шаг 3 · Проверка новой версии",
  "待连接验证": "Ожидание подключения",
  "待升级后核验": "Ожидание проверки",
  "直接连接蓝牙设备": "Прямое подключение Bluetooth",
  "多台设备：先扫描区分再连接": "Несколько устройств: скан и выбор",
  "识别当前串口设备蓝牙名": "Узнать имя BT на COM-порту",
  "断开蓝牙": "Отключить Bluetooth",
  "连接上方勾选的设备": "Подключить выбранное устройство",
  "选择蓝牙固件包 (.ufw)": "Выбрать прошивку (.ufw)",
  "选择版本清单 (.json，可选)": "Манифест (.json, опционально)",
  "开始升级蓝牙固件": "Начать обновление BT",
  "导出验收记录": "Экспорт отчёта",
  "尚未选择 .ufw 蓝牙固件文件。": "Файл .ufw ещё не выбран.",
  "单备份升级阶段接力 / 重启核验": "Переход в Loader / Проверка после перезагрузки",
  "阶段 2：选择升级引导器 (Loader) 继续写入": "Этап 2: Выбрать Loader для продолжения",
  "升级后重连核验新版本": "Переподключить и проверить версию",
  "BLE 固件传输进度": "Прогресс передачи BLE",
  "等待选择 BLE 蓝牙芯片或导入 .ufw 固件。": "Выберите устройство BLE или файл .ufw.",
  "经典蓝牙 SPP 终端业务连接": "Бизнес-подключение Classic Bluetooth SPP",
  "业务蓝牙未连接": "SPP отключён",
  "连接已配对蓝牙终端 (标准 SPP)": "Подключить сопряжённый терминал (SPP)",
  "兼容模式：系统蓝牙传出 COM 口": "Режим совместимости: исходящий COM BT",
  "取消握手": "Отмена",
  "断开业务蓝牙": "Отключить SPP",
  "终端版本、状态与终端设备自检": "Версия, статус и самодиагностика",
  "查询 MCU 版本": "Версия MCU",
  "查询运行状态": "Статус работы",
  "运行终端设备自检": "Запустить самодиагностику",
  "硬件 / Build": "Железо / Build",
  "运行模式 / 队列": "Режим / Очередь",
  "终端设备自检（范围同手机 App）": "Самодиагностика (как в мобильном приложении)",
  "尚未执行终端自检": "Самодиагностика не запускалась",
  "蓝牙名称与终端身份": "Имя Bluetooth и ID терминала",
  "查询名称与身份": "Запросить имя и ID",
  "刷新模组身份": "Обновить ID модуля",
  "终端 GNSS 定位与 UTC 授时": "GNSS и время UTC терминала",
  "刷新定位与时间": "Обновить GNSS / UTC",
  "仅查 UTC 时间": "Только UTC",
  "每 5 秒自动刷新定位": "Обновлять GNSS / 5 с",
  "定位状态": "Статус GNSS",
  "纬度 / 经度": "Широта / Долгота",
  "海拔 / 地面速度": "Высота / Скорость",
  "卫星数 / 定位质量": "Спутники / Качество",
  "星座配置": "Системы GNSS",
  "数据龄期 (GNSS / UTC)": "Возраст данных (GNSS / UTC)",
  "最近刷新时刻": "Последнее обновление",
  "NTN 卫星入网与 SIM 状态": "Регистрация NTN и статус SIM",
  "查询 NTN 入网": "Статус NTN",
  "查询 SIM 状态": "Статус SIM",
  "网络状态每 5 秒自动刷新": "Обновлять сеть / 5 с",
  "NTN 注册状态": "Регистрация NTN",
  "SIM 卡状态": "Статус SIM",
  "终端参数设置（顺序写入并逐项回读核验）": "Настройки терминала (запись и проверка)",
  "读取终端设置": "Считать настройки",
  "保存并回读核验": "Сохранить и проверить",
  "写入 RS232 波特率": "Записать скорость RS232",
  "双目标手工 AT 调试 (CTRL2)": "Ручная отладка AT (MCU / NTN)",
  "发送至 MCU": "Отправить в MCU",
  "发送至 NTN 模组": "Отправить в NTN",
  "蓝牙协议帧与事件日志": "Журнал кадров CTRL2 и событий Bluetooth",
  "未连接": "Отключено",
  "蓝牙未连接": "Bluetooth отключён",
  "网络状态未知": "Статус сети неизвестен",
  "SIM状态未知": "Статус SIM неизвестен",
  "待重连核验新版本": "Ожидание переподключения для проверки версии",
  "等待连接 Loader (阶段2)": "Ожидание Loader (Этап 2)",
  "BLE 固件升级中": "Идёт обновление BLE",
  "恢复引导器 (Loader) 已就绪": "Загрузчик (Loader) готов",
  "BLE 升级异常/待恢复": "Ошибка BLE / требуется восстановление",
  "待人工核验目标身份": "Требуется ручная проверка цели",
  "升级后回读核验未通过": "Проверка версии после обновления не пройдена",
  "SPP 握手中…": "Рукопожатие SPP…",
  "业务蓝牙 SPP 已连接": "Бизнес Bluetooth SPP подключён",
  "经典蓝牙 SPP 已断开。": "Classic Bluetooth SPP отключён."
};

const zhToEs = {
  "NTN终端 PC配置台": "Consola PC Terminal NTN",
  "通过USB转RS232完成配置、状态检查、模式1维护和原始数据联调。": "Configuración, diagnóstico, mantenimiento Modo 1 y pruebas de datos sin procesar por USB-RS232.",
  "使用说明": "Guía de usuario",
  "关闭说明": "Cerrar guía",
  "说明语言": "Idioma de la guía",
  "检测浏览器…": "Comprobando navegador…",
  "Web Serial可用": "Web Serial disponible",
  "浏览器不支持Web Serial": "Web Serial no compatible",
  "串口未连接": "Serie desconectado",
  "RAW/普通模式": "Modo RAW / normal",
  "维护模式": "Modo mantenimiento",
  "有线串口配置台": "Consola Serie por Cable",
  "蓝牙无线控制台": "Consola Bluetooth Inalámbrica",
  "本地安全上下文": "Contexto local seguro",
  "串口连接": "Conexión serie",
  "等待用户授权串口": "Esperando permiso serie",
  "波特率": "Baudios",
  "选择并连接串口": "Seleccionar y conectar",
  "连接已授权串口": "Conectar puerto autorizado",
  "断开": "Desconectar",
  "查看已授权端口": "Ver puertos autorizados",
  "正在检查浏览器串口能力…": "Comprobando Web Serial…",
  "请使用Chrome或Edge桌面版，并从本工程的本地服务打开页面。串口参数固定为8N1、无流控。": "Use Chrome o Edge de escritorio desde el servicio local. Serie fijo: 8N1 sin control de flujo.",
  "状态与快捷查询": "Estado y consultas rápidas",
  "固件版本": "Versión de firmware",
  "能力列表": "Capacidades",
  "运行状态": "Estado de ejecución",
  "全部配置": "Toda la configuración",
  "缓存队列": "Cola de caché",
  "UTC时间": "Hora UTC",
  "UTC 时间": "Hora UTC",
  "接收模式": "Modo de recepción",
  "工作模式": "Modo de trabajo",
  "NTN状态": "Estado NTN",
  "Flash待发": "Pendiente en Flash",
  "最近错误": "Último error",
  "查询结果": "Resultado",
  "点击快捷查询查看设备应答": "Pulse una consulta rápida para ver la respuesta",
  "MCU固件版本": "Firmware MCU",
  "MCU 固件版本": "Firmware MCU",
  "硬件版本": "Versión hardware",
  "编译时间": "Fecha de compilación",
  "常用配置": "Configuración común",
  "以设备返回OK为成功依据": "Una respuesta OK confirma el guardado.",
  "模式": "Modo",
  "模式0 · AT透传": "Modo 0 · AT directo",
  "模式1 · RAW上行": "Modo 1 · RAW subida",
  "模式 0 · AT 透传": "Modo 0 · AT directo",
  "模式 1 · 数据终端": "Modo 1 · Terminal datos",
  "写入 MCUMODE": "Escribir MCUMODE",
  "服务器": "Servidor",
  "域名或IPv4": "Dominio o IPv4",
  "远端端口": "Puerto remoto",
  "本地端口": "Puerto local",
  "写入主机和端口": "Escribir host y puertos",
  "网络参数": "Red",
  "写入APN和接收模式": "Escribir APN y recepción",
  "0 · 关闭": "0 · Desactivado",
  "1 · 自动/备用": "1 · Auto / respaldo",
  "2 · 强制配置": "2 · Forzado",
  "主DNS": "DNS primario",
  "备DNS": "DNS secundario",
  "写入 DNS": "Escribir DNS",
  "设备身份与上报": "Identidad y reporte",
  "设备SN": "SN del equipo",
  "资产上报": "Reporte de activos",
  "关闭": "Desactivado",
  "开启": "Activado",
  "周期/秒": "Periodo / s",
  "写入身份和上报": "Escribir identidad y reporte",
  "RAW分块": "Paquetes RAW",
  "间隔/ms": "Intervalo / ms",
  "块长": "Tamaño bloque",
  "等待/ms": "Espera / ms",
  "写入 RAWPACK": "Escribir RAWPACK",
  "蓝牙名称": "Nombre Bluetooth",
  "连接后查询名称": "Conecte para consultar nombre",
  "手动名称": "Nombre manual",
  "保存手动名称": "Guardar nombre",
  "查询名称": "Consultar nombre",
  "查询身份": "Consultar identidad",
  "恢复自动命名": "Restaurar AUTO",
  "刷新身份": "Actualizar identidad",
  "设备自检": "Autodiagnóstico",
  "运行设备自检": "Ejecutar autodiagnóstico",
  "取消自检": "Cancelar autodiagnóstico",
  "自检已取消": "Autodiagnóstico cancelado",
  "标准链路自检 (4/8帧)": "Estándar (4/8 tramas)",
  "工程长测 64帧": "Prueba larga 64 tramas",
  "工程长测 256帧": "Prueba larga 256 tramas",
  "已取消": "Cancelado",
  "已恢复原速": "Restablecido",
  "超时自动回退原速": "Revertido por tiempo",
  "恢复原速失败": "Fallo al restablecer",
  "安全通道失效": "Canal inseguro",
  "无需恢复": "No requerido",
  "有效": "Válidas",
  "超时": "Agotado",
  "未发": "Sin env.",
  "全部 7 档": "Todas (7 tasas)",
  "已提交，结果待回读": "Enviado, esperando lectura",
  "结果不明": "Desc.",
  "指定单档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Prueba de velocidad RS232 seleccionada aprobada (solo cable/adaptador/muestra actual)",
  "设备与 7 档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "Equipo y 7 baudios RS232 superados (solo capa de aplicación)",
  "尚未自检": "Sin ejecutar",
  "RS232 速率扫描": "Escaneo de baudios RS232",
  "当前 MCU 固件不支持多波特率链路自检": "El firmware del MCU no admite la prueba multibaulio RS232",
  "正在执行 7 档 RS232 速率链路自检": "Ejecutando prueba de enlace RS232 de 7 velocidades",
  "设备与 7 档 RS232 链路自检通过": "Equipo y 7 velocidades RS232 superados",
  "检测到 RS232 速率或链路异常": "Error de velocidad o enlace RS232 detectado",
  "通过": "Aprobado",
  "失败": "Fallido",
  "检测中…": "Probando…",
  "未测试": "Sin probar",
  "待测试": "Pendiente",
  "查询NTN入网": "Registro NTN",
  "查询SIM状态": "Estado SIM",
  "网络状态每5秒更新": "Actualizar red / 5 s",
  "NTN入网查询": "Consulta red NTN",
  "SIM状态查询": "Consulta SIM",
  "模式1维护": "Mantenimiento Modo 1",
  "维护入口状态": "Estado mantenimiento",
  "执行 +++ 维护宏": "Ejecutar macro +++",
  "退出维护": "Salir de mantenimiento",
  "修改RS232波特率": "Cambiar baudios RS232",
  "改速并自动重开": "Cambiar y reabrir",
  "MCU 固件升级": "Actualización MCU",
  "升级 MCU": "Actualizar MCU",
  "上电恢复": "Recuperación",
  "取消传输": "Cancelar",
  "NTN 模组升级": "Actualización módulo NTN",
  "NTN 升级能力": "Capacidad actualización NTN",
  "检测 BootROM": "Comprobar BootROM",
  "升级 NTN 模组": "Actualizar módulo NTN",
  "从缓存恢复安装": "Instalar desde caché",
  "串口终端": "Terminal serie",
  "发送文本": "Enviar texto",
  "发送HEX": "Enviar HEX",
  "实时记录": "Registro en vivo",
  "显示方式": "Vista de registro",
  "按行文本": "Líneas de texto",
  "原始TXT / HEX": "TXT / HEX bruto",
  "清空": "Limpiar",
  "导出日志": "Exportar registro",
  "蓝牙芯片固件升级 (AC6323A · BLE 直连)": "Actualización chip Bluetooth (AC6323A · BLE directo)",
  "BLE 未连接": "BLE desconectado",
  "步骤 1 · 连接并认证设备": "Paso 1 · Conectar y autenticar",
  "步骤 2 · 查看当前版本": "Paso 2 · Ver versión actual",
  "步骤 3 · 升级后核验版本": "Paso 3 · Verificar nueva versión",
  "待连接验证": "Pendiente de conexión",
  "待升级后核验": "Pendiente de verificación",
  "直接连接蓝牙设备": "Conectar Bluetooth directamente",
  "多台设备：先扫描区分再连接": "Varios equipos: escanear y elegir",
  "识别当前串口设备蓝牙名": "Leer nombre BT del puerto serie",
  "断开蓝牙": "Desconectar Bluetooth",
  "连接上方勾选的设备": "Conectar equipo seleccionado",
  "选择蓝牙固件包 (.ufw)": "Elegir firmware (.ufw)",
  "选择版本清单 (.json，可选)": "Manifiesto (.json, opcional)",
  "开始升级蓝牙固件": "Iniciar actualización BT",
  "导出验收记录": "Exportar registro",
  "尚未选择 .ufw 蓝牙固件文件。": "Aún no se ha elegido archivo .ufw.",
  "单备份升级阶段接力 / 重启核验": "Relevo Loader / Verificación tras reinicio",
  "阶段 2：选择升级引导器 (Loader) 继续写入": "Fase 2: Seleccionar Loader para continuar",
  "升级后重连核验新版本": "Reconectar y verificar versión",
  "BLE 固件传输进度": "Progreso de transferencia BLE",
  "等待选择 BLE 蓝牙芯片或导入 .ufw 固件。": "Seleccione un equipo BLE o importe .ufw.",
  "经典蓝牙 SPP 终端业务连接": "Enlace de negocio Bluetooth Clásico SPP",
  "业务蓝牙未连接": "SPP desconectado",
  "连接已配对蓝牙终端 (标准 SPP)": "Conectar terminal emparejado (SPP estándar)",
  "兼容模式：系统蓝牙传出 COM 口": "Modo compatible: COM saliente BT",
  "取消握手": "Cancelar",
  "断开业务蓝牙": "Desconectar SPP",
  "终端版本、状态与终端设备自检": "Versión, estado y autodiagnóstico",
  "查询 MCU 版本": "Consultar versión MCU",
  "查询运行状态": "Consultar estado",
  "运行终端设备自检": "Ejecutar autodiagnóstico",
  "硬件 / Build": "Hardware / Build",
  "运行模式 / 队列": "Modo / Cola",
  "终端设备自检（范围同手机 App）": "Autodiagnóstico (igual que App móvil)",
  "尚未执行终端自检": "Autodiagnóstico sin ejecutar",
  "蓝牙名称与终端身份": "Nombre Bluetooth e identidad",
  "查询名称与身份": "Consultar nombre e identidad",
  "刷新模组身份": "Actualizar identidad",
  "终端 GNSS 定位与 UTC 授时": "GNSS y hora UTC del terminal",
  "刷新定位与时间": "Actualizar GNSS / UTC",
  "仅查 UTC 时间": "Solo UTC",
  "每 5 秒自动刷新定位": "Actualizar GNSS / 5 s",
  "定位状态": "Estado GNSS",
  "纬度 / 经度": "Latitud / Longitud",
  "海拔 / 地面速度": "Altitud / Velocidad",
  "卫星数 / 定位质量": "Satélites / Calidad",
  "星座配置": "Constelaciones",
  "数据龄期 (GNSS / UTC)": "Antigüedad (GNSS / UTC)",
  "最近刷新时刻": "Última actualización",
  "NTN 卫星入网与 SIM 状态": "Registro satelital NTN y SIM",
  "查询 NTN 入网": "Consultar NTN",
  "查询 SIM 状态": "Consultar SIM",
  "网络状态每 5 秒自动刷新": "Actualizar red / 5 s",
  "NTN 注册状态": "Registro NTN",
  "SIM 卡状态": "Estado SIM",
  "终端参数设置（顺序写入并逐项回读核验）": "Parámetros del terminal (escritura y verificación)",
  "读取终端设置": "Leer parámetros",
  "保存并回读核验": "Guardar y verificar",
  "写入 RS232 波特率": "Escribir baudios RS232",
  "双目标手工 AT 调试 (CTRL2)": "Depuración AT manual (MCU / NTN)",
  "发送至 MCU": "Enviar a MCU",
  "发送至 NTN 模组": "Enviar a módulo NTN",
  "蓝牙协议帧与事件日志": "Registro CTRL2 y eventos Bluetooth",
  "未连接": "Desconectado",
  "蓝牙未连接": "Bluetooth desconectado",
  "网络状态未知": "Estado de red desconocido",
  "SIM状态未知": "Estado SIM desconocido",
  "待重连核验新版本": "Esperando reconexión para verificar versión",
  "等待连接 Loader (阶段2)": "Esperando Loader (Fase 2)",
  "BLE 固件升级中": "Actualizando firmware BLE",
  "恢复引导器 (Loader) 已就绪": "Loader de recuperación listo",
  "BLE 升级异常/待恢复": "Error BLE / recuperación requerida",
  "待人工核验目标身份": "Verificación manual pendiente",
  "升级后回读核验未通过": "Verificación post-actualización fallida",
  "SPP 握手中…": "Negociación SPP…",
  "业务蓝牙 SPP 已连接": "Bluetooth SPP de negocio conectado",
  "经典蓝牙 SPP 已断开。": "Bluetooth Clásico SPP desconectado."
};

const zhToAr = {
  "NTN终端 PC配置台": "وحدة تحكم الكمبيوتر لطرفية NTN",
  "通过USB转RS232完成配置、状态检查、模式1维护和原始数据联调。": "الإعداد والفحص وصيانة الوضع 1 واختبار البيانات الخام عبر USB-RS232.",
  "使用说明": "دليل الاستخدام",
  "关闭说明": "إغلاق الدليل",
  "说明语言": "لغة الدليل",
  "检测浏览器…": "جارٍ فحص المتصفح…",
  "Web Serial可用": "Web Serial متاح",
  "浏览器不支持Web Serial": "Web Serial غير مدعوم",
  "串口未连接": "المنفذ التسلسلي غير متصل",
  "RAW/普通模式": "الوضع العادي / RAW",
  "维护模式": "وضع الصيانة",
  "有线串口配置台": "وحدة المنفذ التسلسلي السلكي",
  "蓝牙无线控制台": "وحدة التحكم اللاسلكي بالبلوتوث",
  "本地安全上下文": "سياق محلي آمن",
  "串口连接": "الاتصال التسلسلي",
  "等待用户授权串口": "بانتظار إذن المنفذ",
  "波特率": "سرعة البود",
  "选择并连接串口": "تحديد واتصال",
  "连接已授权串口": "اتصال بمنفذ مصرح به",
  "断开": "فصل",
  "查看已授权端口": "عرض المنافذ المصرح بها",
  "正在检查浏览器串口能力…": "جارٍ التحقق من Web Serial…",
  "请使用Chrome或Edge桌面版，并从本工程的本地服务打开页面。串口参数固定为8N1、无流控。": "استخدم Chrome أو Edge لسطح المكتب عبر الخدمة المحلية. الإعدادات الثابتة: 8N1 دون تحكم بالتدفق.",
  "状态与快捷查询": "الحالة والاستعلامات السريعة",
  "固件版本": "إصدار البرنامج الثابت",
  "能力列表": "القدرات",
  "运行状态": "حالة التشغيل",
  "全部配置": "كل الإعدادات",
  "缓存队列": "قائمة الانتظار",
  "UTC时间": "وقت UTC",
  "UTC 时间": "وقت UTC",
  "接收模式": "وضع الاستقبال",
  "工作模式": "وضع العمل",
  "NTN状态": "حالة NTN",
  "Flash待发": "معلّق في Flash",
  "最近错误": "آخر خطأ",
  "查询结果": "نتيجة الاستعلام",
  "点击快捷查询查看设备应答": "اختر استعلاماً سريعاً لعرض استجابة الجهاز",
  "MCU固件版本": "إصدار MCU",
  "MCU 固件版本": "إصدار MCU",
  "硬件版本": "إصدار العتاد",
  "编译时间": "وقت البناء",
  "常用配置": "الإعدادات الشائعة",
  "以设备返回OK为成功依据": "رد OK من الجهاز يؤكد نجاح الحفظ.",
  "模式": "الوضع",
  "模式0 · AT透传": "الوضع 0 · تمرير AT",
  "模式1 · RAW上行": "الوضع 1 · إرسال RAW",
  "模式 0 · AT 透传": "الوضع 0 · تمرير AT",
  "模式 1 · 数据终端": "الوضع 1 · طرفية بيانات",
  "写入 MCUMODE": "كتابة MCUMODE",
  "服务器": "الخادم",
  "域名或IPv4": "نطاق أو IPv4",
  "远端端口": "المنفذ البعيد",
  "本地端口": "المنفذ المحلي",
  "写入主机和端口": "كتابة الخادم والمنافذ",
  "网络参数": "الشبكة",
  "写入APN和接收模式": "كتابة APN ووضع الاستقبال",
  "0 · 关闭": "0 · إيقاف",
  "1 · 自动/备用": "1 · تلقائي / احتياطي",
  "2 · 强制配置": "2 · إجباري",
  "主DNS": "DNS الأساسي",
  "备DNS": "DNS الاحتياطي",
  "写入 DNS": "كتابة DNS",
  "设备身份与上报": "الهوية والتقارير",
  "设备SN": "الرقم التسلسلي SN",
  "资产上报": "تقرير الأصول",
  "关闭": "إيقاف",
  "开启": "تشغيل",
  "周期/秒": "الفترة / ث",
  "写入身份和上报": "كتابة الهوية والتقارير",
  "RAW分块": "تجزئة RAW",
  "间隔/ms": "الفاصل / مللي ث",
  "块长": "طول الكتلة",
  "等待/ms": "الانتظار / مللي ث",
  "写入 RAWPACK": "كتابة RAWPACK",
  "蓝牙名称": "اسم البلوتوث",
  "连接后查询名称": "اتصل للاستعلام عن الاسم",
  "手动名称": "الاسم اليدوي",
  "保存手动名称": "حفظ الاسم اليدوي",
  "查询名称": "استعلام الاسم",
  "查询身份": "استعلام الهوية",
  "恢复自动命名": "استعادة التسمية التلقائية",
  "刷新身份": "تحديث الهوية",
  "设备自检": "الفحص الذاتي",
  "运行设备自检": "تشغيل الفحص الذاتي",
  "取消自检": "إلغاء الفحص الذاتي",
  "自检已取消": "تم إلغاء الفحص",
  "标准链路自检 (4/8帧)": "قياسي (4/8 إطارات)",
  "工程长测 64帧": "اختبار طويل 64 إطاراً",
  "工程长测 256帧": "اختبار طويل 256 إطاراً",
  "已取消": "ملغى",
  "已恢复原速": "تمت الاستعادة",
  "超时自动回退原速": "تراجع بعد المهلة",
  "恢复原速失败": "فشلت الاستعادة",
  "安全通道失效": "قناة غير آمنة",
  "无需恢复": "غير مطلوب",
  "有效": "صالح",
  "超时": "مهلة",
  "未发": "غير مرسل",
  "全部 7 档": "كل السرعات (7)",
  "已提交，结果待回读": "تم الإرسال، بانتظار القراءة",
  "结果不明": "غير معروف",
  "指定单档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "نجح فحص معدل RS232 المحدد (كابل/محول/عينة حالية فقط)",
  "设备与 7 档 RS232 链路自检通过（仅证明当前线缆/转接头/样本应用层校验）": "اجتاز الجهاز 7 سرعات RS232 (تحقق طبقة التطبيق للعينة الحالية فقط)",
  "尚未自检": "لم يُنفّذ بعد",
  "RS232 速率扫描": "مسح سرعات RS232",
  "当前 MCU 固件不支持多波特率链路自检": "البرنامج الثابت لـ MCU لا يدعم الفحص متعدد السرعات",
  "正在执行 7 档 RS232 速率链路自检": "جارٍ فحص 7 سرعات لرابط RS232",
  "设备与 7 档 RS232 链路自检通过": "اجتاز الجهاز جميع سرعات RS232 السبعة",
  "检测到 RS232 速率或链路异常": "تم اكتشاف خطأ في سرعة أو رابط RS232",
  "通过": "نجاح",
  "失败": "فشل",
  "检测中…": "جارٍ الفحص…",
  "未测试": "غير مفحوص",
  "待测试": "قيد الانتظار",
  "查询NTN入网": "تسجيل NTN",
  "查询SIM状态": "حالة SIM",
  "网络状态每5秒更新": "تحديث الشبكة كل 5 ثوانٍ",
  "NTN入网查询": "استعلام تسجيل NTN",
  "SIM状态查询": "استعلام SIM",
  "模式1维护": "صيانة الوضع 1",
  "维护入口状态": "حالة الصيانة",
  "执行 +++ 维护宏": "تشغيل ماكرو +++",
  "退出维护": "الخروج من الصيانة",
  "修改RS232波特率": "تغيير سرعة RS232",
  "改速并自动重开": "تغيير وإعادة الفتح",
  "MCU 固件升级": "تحديث MCU",
  "升级 MCU": "تحديث MCU",
  "上电恢复": "استعادة عند التشغيل",
  "取消传输": "إلغاء النقل",
  "NTN 模组升级": "تحديث وحدة NTN",
  "NTN 升级能力": "قدرة تحديث NTN",
  "检测 BootROM": "فحص BootROM",
  "升级 NTN 模组": "تحديث وحدة NTN",
  "从缓存恢复安装": "التثبيت من الذاكرة المؤقتة",
  "串口终端": "الطرفية التسلسلية",
  "发送文本": "إرسال نص",
  "发送HEX": "إرسال HEX",
  "实时记录": "السجل المباشر",
  "显示方式": "عرض السجل",
  "按行文本": "أسطر نصية",
  "原始TXT / HEX": "TXT / HEX خام",
  "清空": "مسح",
  "导出日志": "تصدير السجل",
  "蓝牙芯片固件升级 (AC6323A · BLE 直连)": "تحديث شريحة البلوتوث (AC6323A · BLE مباشر)",
  "BLE 未连接": "BLE غير متصل",
  "步骤 1 · 连接并认证设备": "الخطوة 1 · الاتصال والمصادقة",
  "步骤 2 · 查看当前版本": "الخطوة 2 · عرض الإصدار الحالي",
  "步骤 3 · 升级后核验版本": "الخطوة 3 · التحقق من الإصدار الجديد",
  "待连接验证": "بانتظار الاتصال",
  "待升级后核验": "بانتظار التحقق",
  "直接连接蓝牙设备": "اتصال مباشر بجهاز البلوتوث",
  "多台设备：先扫描区分再连接": "عدة أجهزة: مسح وتمييز ثم اتصال",
  "识别当前串口设备蓝牙名": "قراءة اسم بلوتوث المنفذ السلكي",
  "断开蓝牙": "فصل البلوتوث",
  "连接上方勾选的设备": "الاتصال بالجهاز المحدد أعلاه",
  "选择蓝牙固件包 (.ufw)": "اختيار ملف التحديث (.ufw)",
  "选择版本清单 (.json，可选)": "بيان الإصدار (.json، اختياري)",
  "开始升级蓝牙固件": "بدء تحديث البلوتوث",
  "导出验收记录": "تصدير سجل التحقق",
  "尚未选择 .ufw 蓝牙固件文件。": "لم يتم اختيار ملف .ufw بعد.",
  "单备份升级阶段接力 / 重启核验": "الانتقال إلى Loader / التحقق بعد إعادة التشغيل",
  "阶段 2：选择升级引导器 (Loader) 继续写入": "المرحلة 2: اختيار Loader للمتابعة",
  "升级后重连核验新版本": "إعادة الاتصال والتحقق من الإصدار الجديد",
  "BLE 固件传输进度": "تقدم نقل برنامج BLE",
  "等待选择 BLE 蓝牙芯片或导入 .ufw 固件。": "بانتظار اختيار جهاز BLE أو استيراد ملف .ufw.",
  "经典蓝牙 SPP 终端业务连接": "اتصال الأعمال عبر البلوتوث الكلاسيكي SPP",
  "业务蓝牙未连接": "SPP غير متصل",
  "连接已配对蓝牙终端 (标准 SPP)": "الاتصال بطرفية مقترنة (SPP قياسي)",
  "兼容模式：系统蓝牙传出 COM 口": "وضع التوافق: منفذ COM الصادر للبلوتوث",
  "取消握手": "إلغاء",
  "断开业务蓝牙": "فصل بلوتوث الأعمال",
  "终端版本、状态与终端设备自检": "إصدار الطرفية وحالتها والفحص الذاتي",
  "查询 MCU 版本": "استعلام إصدار MCU",
  "查询运行状态": "استعلام الحالة",
  "运行终端设备自检": "تشغيل الفحص الذاتي",
  "硬件 / Build": "العتاد / البناء",
  "运行模式 / 队列": "الوضع / القائمة",
  "终端设备自检（范围同手机 App）": "الفحص الذاتي (مطابق لتطبيق الهاتف)",
  "尚未执行终端自检": "لم يُنفّذ الفحص الذاتي بعد",
  "蓝牙名称与终端身份": "اسم البلوتوث وهوية الطرفية",
  "查询名称与身份": "استعلام الاسم والهوية",
  "刷新模组身份": "تحديث هوية الوحدة",
  "终端 GNSS 定位与 UTC 授时": "موقع GNSS ووقت UTC للطرفية",
  "刷新定位与时间": "تحديث GNSS / UTC",
  "仅查 UTC 时间": "وقت UTC فقط",
  "每 5 秒自动刷新定位": "تحديث GNSS كل 5 ثوانٍ",
  "定位状态": "حالة GNSS",
  "纬度 / 经度": "خط العرض / خط الطول",
  "海拔 / 地面速度": "الارتفاع / السرعة",
  "卫星数 / 定位质量": "الأقمار / الجودة",
  "星座配置": "الأنظمة",
  "数据龄期 (GNSS / UTC)": "عمر البيانات (GNSS / UTC)",
  "最近刷新时刻": "آخر تحديث",
  "NTN 卫星入网与 SIM 状态": "تسجيل القمر الصناعي NTN وحالة SIM",
  "查询 NTN 入网": "استعلام NTN",
  "查询 SIM 状态": "استعلام SIM",
  "网络状态每 5 秒自动刷新": "تحديث الشبكة كل 5 ثوانٍ",
  "NTN 注册状态": "تسجيل NTN",
  "SIM 卡状态": "حالة SIM",
  "终端参数设置（顺序写入并逐项回读核验）": "إعدادات الطرفية (كتابة متسلسلة وتحقق بالقراءة)",
  "读取终端设置": "قراءة الإعدادات",
  "保存并回读核验": "حفظ والتحقق بالقراءة",
  "写入 RS232 波特率": "كتابة سرعة RS232",
  "双目标手工 AT 调试 (CTRL2)": "أوامر AT اليدوية (MCU / NTN)",
  "发送至 MCU": "إرسال إلى MCU",
  "发送至 NTN 模组": "إرسال إلى وحدة NTN",
  "蓝牙协议帧与事件日志": "سجل إطارات CTRL2 وأحداث البلوتوث",
  "未连接": "غير متصل",
  "蓝牙未连接": "البلوتوث غير متصل",
  "网络状态未知": "حالة الشبكة غير معروفة",
  "SIM状态未知": "حالة SIM غير معروفة",
  "待重连核验新版本": "بانتظار إعادة الاتصال للتحقق من الإصدار",
  "等待连接 Loader (阶段2)": "بانتظار Loader (المرحلة 2)",
  "BLE 固件升级中": "جارٍ تحديث برنامج BLE",
  "恢复引导器 (Loader) 已就绪": "محمّل الاستعادة (Loader) جاهز",
  "BLE 升级异常/待恢复": "خطأ BLE / يلزم الاستعادة",
  "待人工核验目标身份": "التحقق اليدوي من الهدف معلق",
  "升级后回读核验未通过": "فشل التحقق من الإصدار بعد التحديث",
  "SPP 握手中…": "جارٍ مصافحة SPP…",
  "业务蓝牙 SPP 已连接": "تم اتصال بلوتوث الأعمال SPP",
  "经典蓝牙 SPP 已断开。": "تم فصل البلوتوث الكلاسيكي SPP."
};

const DICTS = {
  en: zhToEn,
  fr: zhToFr,
  ru: zhToRu,
  es: zhToEs,
  ar: zhToAr
};

const W1_W2_I18N = {
  "环境与连接阶段状态": {
    en: "Environment & connection stage status",
    fr: "État de l'environnement et de la connexion",
    ru: "Статус среды и этапов подключения",
    es: "Estado del entorno y etapas de conexión",
    ar: "حالة البيئة ومراحل الاتصال"
  },
  "安全源": {
    en: "Secure origin",
    fr: "Origine sécurisée",
    ru: "Безопасный источник",
    es: "Origen seguro",
    ar: "مصدر آمن"
  },
  "授权": {
    en: "Grant",
    fr: "Autorisation",
    ru: "Разрешение",
    es: "Permiso",
    ar: "التفويض"
  },
  "端口类型": {
    en: "Port type",
    fr: "Type de port",
    ru: "Тип порта",
    es: "Tipo de puerto",
    ar: "نوع المنفذ"
  },
  "打开状态": {
    en: "Open state",
    fr: "État d'ouverture",
    ru: "Открытие",
    es: "Apertura",
    ar: "حالة الفتح"
  },
  "握手身份": {
    en: "Handshake ID",
    fr: "Identité",
    ru: "Идентификация",
    es: "Identidad",
    ar: "الهوية"
  },
  "串口": {
    en: "Serial",
    fr: "Série",
    ru: "Серийный",
    es: "Serie",
    ar: "تسلسلي"
  },
  "API暴露": {
    en: "API exposed",
    fr: "API exposée",
    ru: "API доступно",
    es: "API expuesta",
    ar: "واجهة API"
  },
  "串口暴露": {
    en: "Serial API",
    fr: "API Série",
    ru: "Serial API",
    es: "API Serie",
    ar: "Serial API"
  },
  "SPP过滤API": {
    en: "SPP Filter API",
    fr: "API Filtre SPP",
    ru: "SPP-фильтр",
    es: "API Filtro SPP",
    ar: "تصفية SPP"
  },
  "已暴露": {
    en: "Yes",
    fr: "Oui",
    ru: "Да",
    es: "Sí",
    ar: "نعم"
  },
  "未暴露": {
    en: "No",
    fr: "Non",
    ru: "Нет",
    es: "No",
    ar: "لا"
  },
  "后台恢复待重新确认": {
    en: "Resumed from background; re-confirm required",
    fr: "Reprise arrière-plan ; reconfirmation requise",
    ru: "Возврат из фона; требуется подтверждение",
    es: "Reanudado; requiere reconfirmación",
    ar: "استئناف من الخلفية؛ يلزم إعادة التأكيد"
  },
  "后台恢复·待重新确认": {
    en: "Resumed · re-confirm required",
    fr: "Reprise · reconfirmation",
    ru: "Возврат · подтвердить",
    es: "Reanudado · reconfirmar",
    ar: "استئناف · إعادة تأكيد"
  },
  "页面从后台恢复，已暂停自动轮询与旧会话回写；请重新查询版本与状态确认当前设备。": {
    en: "Page resumed from background; auto-polling and stale callbacks were paused. Re-query version and status to confirm the current device.",
    fr: "Page reprise en premier plan ; actualisation auto interrompue. Relisez la version et l'état.",
    ru: "Страница вернулась из фона; автоопрос остановлен. Повторно запросите версию и статус.",
    es: "Página reanudada; sondeo automático detenido. Vuelva a consultar versión y estado.",
    ar: "تم استئناف الصفحة من الخلفية؛ أُوقف الاستعلام التلقائي. أعد قراءة الإصدار والحالة لتأكيد الجهاز."
  },
  "安全上下文已就绪": {
    en: "Ready",
    fr: "Prêt",
    ru: "Готово",
    es: "Listo",
    ar: "جاهز"
  },
  "非安全上下文": {
    en: "Insecure context",
    fr: "Contexte non sécurisé",
    ru: "Небезопасный контекст",
    es: "Contexto inseguro",
    ar: "سياق غير آمن"
  },
  "非安全源（需 HTTPS 或 127.0.0.1）": {
    en: "Insecure (use HTTPS or 127.0.0.1)",
    fr: "Non sécurisé (HTTPS ou 127.0.0.1 requis)",
    ru: "Требуется HTTPS или 127.0.0.1",
    es: "Inseguro (use HTTPS o 127.0.0.1)",
    ar: "غير آمن (استخدم HTTPS أو 127.0.0.1)"
  },
  "未读取（可直接点击选择）": {
    en: "Not read (chooser ready)",
    fr: "Non lu (sélecteur prêt)",
    ru: "Не прочитано (выбор доступен)",
    es: "Sin leer (selector listo)",
    ar: "غير مقروء (الاختيار متاح)"
  },
  "0 个已授权（仍可点击选择器授权）": {
    en: "0 granted (chooser still available)",
    fr: "0 autorisé (sélecteur disponible)",
    ru: "0 разрешено (выбор доступен)",
    es: "0 autorizados (selector disponible)",
    ar: "0 مصرح (الاختيار متاح)"
  },
  "个已授权": {
    en: "granted",
    fr: "autorisé(s)",
    ru: "разрешено",
    es: "autorizado(s)",
    ar: "مصرح"
  },
  "待选择端口": {
    en: "Pending selection",
    fr: "Sélection en attente",
    ru: "Ожидание выбора",
    es: "Pendiente",
    ar: "بانتظار الاختيار"
  },
  "明确 USB": {
    en: "Explicit USB",
    fr: "USB explicite",
    ru: "Явный USB",
    es: "USB explícito",
    ar: "USB صريح"
  },
  "无标识串口（已人工确认）": {
    en: "Untyped port (operator confirmed)",
    fr: "Port sans ID (confirmé)",
    ru: "Порт без ID (подтверждён)",
    es: "Puerto sin ID (confirmado)",
    ar: "منفذ غير مصنف (مؤكد يدوياً)"
  },
  "已拦截蓝牙口（0 字节）": {
    en: "BT port blocked (0 B)",
    fr: "Port BT bloqué (0 o)",
    ru: "BT-порт заблокирован (0 Б)",
    es: "Puerto BT bloqueado (0 B)",
    ar: "تم حظر منفذ BT (0 بايت)"
  },
  "已拒绝未知口（0 字节）": {
    en: "Untyped port rejected (0 B)",
    fr: "Port inconnu refusé (0 o)",
    ru: "Неизвестный порт отклонён (0 Б)",
    es: "Puerto desconocido rechazado (0 B)",
    ar: "تم رفض المنفذ غير المصنف (0 بايت)"
  },
  "未打开": {
    en: "Closed",
    fr: "Fermé",
    ru: "Закрыт",
    es: "Cerrado",
    ar: "مغلق"
  },
  "正在打开": {
    en: "Opening",
    fr: "Ouverture",
    ru: "Открытие",
    es: "Abriendo",
    ar: "جارٍ الفتح"
  },
  "已打开": {
    en: "Open",
    fr: "Ouvert",
    ru: "Открыт",
    es: "Abierto",
    ar: "مفتوح"
  },
  "打开失败": {
    en: "Open failed",
    fr: "Échec d'ouverture",
    ru: "Ошибка открытия",
    es: "Error al abrir",
    ar: "فشل الفتح"
  },
  "待连接": {
    en: "Disconnected",
    fr: "Déconnecté",
    ru: "Не подключено",
    es: "Desconectado",
    ar: "غير متصل"
  },
  "身份变更已重置（需重读）": {
    en: "ID changed; reset (re-read required)",
    fr: "ID modifié ; réinitialisé",
    ru: "ID изменён; сброшено",
    es: "ID cambiado; reiniciado",
    ar: "تغيرت الهوية؛ أعد القراءة"
  },
  "身份变更·维护已失效": {
    en: "ID changed · maint invalidated",
    fr: "ID modifié · maint invalidée",
    ru: "ID изменён · обслуж. сброшено",
    es: "ID cambiado · mant. invalidado",
    ar: "تغيرت الهوية · أُلغيت الصيانة"
  },
  "模式0": { en: "Mode 0", fr: "Mode 0", ru: "Режим 0", es: "Modo 0", ar: "الوضع 0" },
  "模式1": { en: "Mode 1", fr: "Mode 1", ru: "Режим 1", es: "Modo 1", ar: "الوضع 1" },
  "UID 待查询": { en: "UID unread", fr: "UID non lu", ru: "UID не считан", es: "UID sin leer", ar: "UID غير مقروء" },
  "模式待查询": { en: "mode unread", fr: "mode non lu", ru: "режим не считан", es: "modo sin leer", ar: "الوضع غير مقروء" },
  "模式未知（0 自动 AT）": {
    en: "Mode unknown (0 auto AT)",
    fr: "Mode inconnu (0 AT auto)",
    ru: "Режим неизвестен (0 авто AT)",
    es: "Modo desconocido (0 AT auto)",
    ar: "وضع غير معروف (0 AT تلقائي)"
  },
  "已人工确认串口": {
    en: "Confirmed untyped port",
    fr: "Port sans ID confirmé",
    ru: "Подтверждённый порт",
    es: "Puerto confirmado",
    ar: "منفذ مؤكد يدوياً"
  },
  "重要：Android 请使用稳定版 Chrome (138+) 通过 HTTPS 访问。先在 Android「系统设置 → 蓝牙」配对目标终端并授予 Chrome「附近的设备」权限，再点击「连接已配对蓝牙终端 (标准 SPP)」。若系统不支持或连接受阻，请转用 Android 原生 App。": {
    en: "Important: On Android, open this page over HTTPS in stable Chrome (138+). Pair the terminal in Android Settings → Bluetooth, grant Nearby Devices permission to Chrome, then click Connect Paired Terminal (Standard SPP). If unsupported or blocked, use the native Android App.",
    fr: "Important : sur Android, ouvrez cette page en HTTPS dans Chrome stable (138+). Appairez le terminal dans Paramètres → Bluetooth, autorisez Appareils à proximité pour Chrome, puis cliquez sur Connexion SPP standard. En cas d'échec, utilisez l'application Android native.",
    ru: "Важно: на Android открывайте страницу по HTTPS в стабильном Chrome (138+). Выполните сопряжение в Настройках → Bluetooth, разрешите Chrome доступ к «Устройствам поблизости», затем нажмите «Подключить (стандартный SPP)». При недоступности используйте Android-приложение.",
    es: "Importante: en Android, abra esta página por HTTPS en Chrome estable (138+). Empareje el terminal en Ajustes → Bluetooth, conceda a Chrome el permiso Dispositivos cercanos y pulse Conectar (SPP estándar). Si no está disponible, use la app Android nativa.",
    ar: "مهم: على Android افتح الصفحة عبر HTTPS في Chrome المستقر (138+). قم بإقران الجهاز في الإعدادات ← البلوتوث وامنح Chrome إذن الأجهزة القريبة، ثم اضغط اتصال SPP القياسي. عند تعذر ذلك استخدم تطبيق Android الأصلي."
  },
  "重要：请先在 macOS「系统设置 → 蓝牙」配对目标终端，并在「隐私与安全性 → 蓝牙」允许 Google Chrome 访问蓝牙，再点击「连接已配对蓝牙终端 (标准 SPP)」。": {
    en: "Important: On macOS, pair the terminal in System Settings → Bluetooth, allow Google Chrome under Privacy & Security → Bluetooth, then click Connect Paired Terminal (Standard SPP).",
    fr: "Important : sur macOS, appairez le terminal dans Réglages Système → Bluetooth et autorisez Google Chrome dans Confidentialité et sécurité → Bluetooth avant de cliquer sur Connexion SPP standard.",
    ru: "Важно: на macOS выполните сопряжение в Системных настройках → Bluetooth и разрешите Google Chrome доступ в Конфиденциальность и безопасность → Bluetooth перед подключением SPP.",
    es: "Importante: en macOS, empareje el terminal en Ajustes del Sistema → Bluetooth y autorice Google Chrome en Privacidad y seguridad → Bluetooth antes de conectar por SPP estándar.",
    ar: "مهم: على macOS قم بإقران الجهاز من إعدادات النظام ← البلوتوث واسمح لمتصفح Google Chrome بالوصول في الخصوصية والأمان ← البلوتوث قبل اتصال SPP القياسي."
  },
  "重要：请先在 Ubuntu/Linux 系统蓝牙 (BlueZ) 配对并信任目标终端，并使用官方原生版 Chrome（非受限 Snap 沙箱），再点击「连接已配对蓝牙终端 (标准 SPP)」。": {
    en: "Important: On Ubuntu/Linux, pair and trust the terminal in system Bluetooth (BlueZ) and use native official Google Chrome (not a confined Snap sandbox), then click Connect Paired Terminal (Standard SPP).",
    fr: "Important : sur Ubuntu/Linux, appairez et approuvez le terminal via BlueZ et utilisez Google Chrome officiel natif (pas un bac à sable Snap restreint), puis cliquez sur Connexion SPP standard.",
    ru: "Важно: на Ubuntu/Linux выполните сопряжение и добавьте терминал в доверенные (BlueZ), используйте нативный официальный Chrome (не ограниченный Snap), затем нажмите подключение SPP.",
    es: "Importante: en Ubuntu/Linux, empareje y confíe en el terminal en BlueZ y use Google Chrome oficial nativo (no un Snap restringido) antes de conectar por SPP estándar.",
    ar: "مهم: على Ubuntu/Linux قم بإقران الجهاز والوثوق به عبر BlueZ واستخدم Chrome الرسمي الأصلي (وليس حزمة Snap المقيدة) قبل اتصال SPP القياسي."
  },
  "当前环境未启用本机辅助扫描服务（这不代表终端离线）。请直接点击上方【直接连接蓝牙设备】，通过浏览器选择器选取设备。": {
    en: "Host-side scan helper is not enabled in this environment (this does not mean the terminal is offline). Click Direct Connect Bluetooth Device above to pick the device in the browser chooser.",
    fr: "Le service de scan local n'est pas activé ici (cela ne signifie pas que le terminal est hors ligne). Utilisez le sélecteur direct Bluetooth ci-dessus.",
    ru: "Локальная служба сканирования не активна (это не означает, что терминал оффлайн). Нажмите прямое подключение Bluetooth выше.",
    es: "El servicio auxiliar de escaneo local no está activo (no significa que el terminal esté desconectado). Pulse Conexión directa Bluetooth arriba.",
    ar: "خدمة الفحص المحلية غير مفعلة في هذه البيئة (لا يعني ذلك أن الجهاز غير متصل). اضغط الاتصال المباشر بالبلوتوث أعلاه."
  },
  "点击“选择并连接串口”。Ubuntu/Linux 若未见端口或打开失败，可运行 ./diag-unix-serial.sh 检查 dialout 权限与浏览器沙箱。": {
    en: "Click Select and connect. On Ubuntu/Linux, if no port appears or opening fails, run ./diag-unix-serial.sh to check dialout permissions and browser sandboxing.",
    fr: "Cliquez sur Sélectionner et connecter. Sous Ubuntu/Linux, si aucun port n'apparaît ou si l'ouverture échoue, exécutez ./diag-unix-serial.sh pour vérifier le groupe dialout et le bac à sable du navigateur.",
    ru: "Нажмите «Выбрать и подключить». На Ubuntu/Linux, если порт не виден или не открывается, запустите ./diag-unix-serial.sh для проверки прав dialout и песочницы браузера.",
    es: "Pulse Seleccionar y conectar. En Ubuntu/Linux, si no aparece ningún puerto o falla la apertura, ejecute ./diag-unix-serial.sh para comprobar permisos dialout y el entorno aislado del navegador.",
    ar: "اضغط تحديد واتصال. على Ubuntu/Linux إذا لم يظهر المنفذ أو فشل الفتح، شغّل ./diag-unix-serial.sh للتحقق من صلاحيات dialout وعزل المتصفح."
  },
  "Android Chrome 已支持经典蓝牙 RFCOMM/SPP：请切换至【蓝牙无线控制台】连接已配对终端；网页原生有线 USB 串口需 Android 17 (SDK 37) 系统串口服务（更低版本请用蓝牙 SPP 或 Android 原生 App）。": {
    en: "Android Chrome supports Classic Bluetooth RFCOMM/SPP: switch to the Bluetooth Wireless Console to connect a paired terminal; native wired USB Web Serial requires Android 17 (SDK 37) (on older versions use Bluetooth SPP or the native Android App).",
    fr: "Android Chrome prend en charge le Bluetooth classique RFCOMM/SPP : passez à la Console Bluetooth Sans Fil pour connecter un terminal appairé ; le port série USB filaire natif Web Serial nécessite Android 17 (SDK 37) (sur les versions antérieures, utilisez Bluetooth SPP ou l'application Android native).",
    ru: "Android Chrome поддерживает классический Bluetooth RFCOMM/SPP: перейдите на вкладку беспроводной консоли Bluetooth для подключения сопряжённого терминала; нативный проводной USB Web Serial требует Android 17 (SDK 37) (на более ранних версиях используйте Bluetooth SPP или нативное приложение Android).",
    es: "Android Chrome admite Bluetooth clásico RFCOMM/SPP: cambie a la Consola Bluetooth Inalámbrica para conectar un terminal emparejado; el puerto serie USB por cable nativo en Web Serial requiere Android 17 (SDK 37) (en versiones anteriores use Bluetooth SPP o la app Android nativa).",
    ar: "يدعم Chrome على Android اتصال Bluetooth الكلاسيكي RFCOMM/SPP: انتقل إلى وحدة التحكم اللاسلكية بالبلوتوث لتوصيل جهاز مقترن؛ أما المنفذ التسلسلي السلكي USB عبر Web Serial الأصلي فيتطلب Android 17 (SDK 37) (في الإصدارات الأقدم استخدم بلوتوث SPP أو تطبيق Android الأصلي)."
  },
  "当前移动端浏览器不支持 Web Serial（Android 需稳定版 Chrome 138+ 且通过 HTTPS 访问；失败时请改用 Android 原生 App）。": {
    en: "This mobile browser does not support Web Serial (Android requires stable Chrome 138+ over HTTPS; otherwise use the native Android App).",
    fr: "Ce navigateur mobile ne prend pas en charge Web Serial (Android nécessite Chrome stable 138+ via HTTPS ; sinon utilisez l'application Android native).",
    ru: "Этот мобильный браузер не поддерживает Web Serial (на Android требуется стабильный Chrome 138+ по HTTPS; иначе используйте нативное приложение Android).",
    es: "Este navegador móvil no admite Web Serial (Android requiere Chrome estable 138+ por HTTPS; si no, use la app Android nativa).",
    ar: "هذا المتصفح المحمول لا يدعم Web Serial (يتطلب Android متصفح Chrome المستقر 138+ عبر HTTPS؛ وإلا استخدم تطبيق Android الأصلي)."
  },
  "未选择串口，或当前 Android 设备未向浏览器暴露有线 USB 串口。手机端请切换至【蓝牙无线控制台】使用标准 SPP 连接已配对终端，或改用 Android 原生 App。": {
    en: "No port was selected, or this Android device does not expose a wired USB serial port to the browser. Switch to the Bluetooth Wireless Console to connect via standard SPP, or use the native Android App.",
    fr: "Aucun port n'a été sélectionné, ou cet appareil Android n'expose pas de port série USB filaire au navigateur. Passez à la Console Bluetooth Sans Fil (SPP standard) ou utilisez l'application Android native.",
    ru: "Порт не выбран, либо это устройство Android не предоставляет браузеру проводной последовательный порт USB. Перейдите на консоль Bluetooth (стандартный SPP) или используйте приложение Android.",
    es: "No se seleccionó ningún puerto o este dispositivo Android no expone un puerto serie USB al navegador. Cambie a la Consola Bluetooth Inalámbrica (SPP estándar) o use la app Android nativa.",
    ar: "لم يتم تحديد منفذ، أو أن جهاز Android هذا لا يعرض منفذ USB تسلسلي سلكي للمتصفح. انتقل إلى وحدة التحكم بالبلوتوث (SPP القياسي) أو استخدم تطبيق Android الأصلي."
  },
  "未选择蓝牙端口，或当前手机无已配对的匹配终端。请先在 Android「系统设置 → 蓝牙」中配对目标终端（如 NTN-Terminal-<IMEI>），并确认已授予 Chrome「附近的设备」权限后重试；若仍不可用请转用 Android 原生 App。": {
    en: "No Bluetooth port was selected, or no matching paired terminal was found on this phone. Pair the terminal (e.g. NTN-Terminal-<IMEI>) in Android Settings → Bluetooth, confirm Chrome has Nearby Devices permission, and retry; if BLE previously downgraded the bond to LE-only, forget and re-pair the device. Otherwise use the native Android App.",
    fr: "Aucun port Bluetooth n'a été sélectionné ou aucun terminal appairé compatible n'a été trouvé. Appairez le terminal (ex. NTN-Terminal-<IMEI>) dans Paramètres Android → Bluetooth, autorisez Appareils à proximité pour Chrome et réessayez (si le BLE a basculé l'appairage en LE uniquement, oubliez puis réappairez). Sinon utilisez l'application Android native.",
    ru: "Порт Bluetooth не выбран или на устройстве нет подходящего сопряжённого терминала. Выполните сопряжение (напр. NTN-Terminal-<IMEI>) в Настройках Android → Bluetooth, выдайте Chrome разрешение «Устройства поблизости» и повторите (если BLE перевёл сопряжение в режим LE, удалите и заново сопрягите устройство). Иначе используйте приложение Android.",
    es: "No se seleccionó ningún puerto Bluetooth o no hay un terminal emparejado compatible. Empareje el terminal (p. ej. NTN-Terminal-<IMEI>) en Ajustes de Android → Bluetooth, conceda a Chrome el permiso Dispositivos cercanos y reintente (si BLE degradó el vínculo a solo LE, olvide y vuelva a emparejar). Si no, use la app Android nativa.",
    ar: "لم يتم تحديد منفذ بلوتوث أو لا يوجد جهاز مقترن متوافق. قم بإقران الجهاز (مثل NTN-Terminal-<IMEI>) من الإعدادات ← البلوتوث، وتأكد من منح Chrome إذن الأجهزة القريبة ثم أعد المحاولة (إذا خفّض BLE الإقران إلى LE فقط فألغِ الإقران وأعده). وإلا استخدم تطبيق Android الأصلي."
  },
  "AT 命令格式无效或长度超限": {
    en: "Invalid AT command format or length exceeds limit",
    fr: "Format de commande AT invalide ou longueur excessive",
    ru: "Неверный формат AT-команды или превышена длина",
    es: "Formato de comando AT inválido o longitud excesiva",
    ar: "تنسيق أمر AT غير صالح أو الطول يتجاوز الحد المسموح"
  },
  "设备忙、非模式 0 或存在冲突升级/恢复任务 (UPG_BUSY=2)": {
    en: "Device busy, not in Mode 0, conflicting update/recovery active, or BT session timed out after 60s idle (re-run step 1 to reuse NOR cache) (UPG_BUSY=2)",
    fr: "Appareil occupé, hors mode 0, tâche en conflit ou session BT expirée après 60 s (relancez l'étape 1 pour réutiliser le cache NOR) (UPG_BUSY=2)",
    ru: "Устройство занято, не в режиме 0, есть конфликт или сессия BT истекла за 60 с (повторите шаг 1 для повторного использования кэша NOR) (UPG_BUSY=2)",
    es: "Dispositivo ocupado, fuera del modo 0, tarea en conflicto o sesión BT expirada tras 60 s (repita el paso 1 para reutilizar la caché NOR) (UPG_BUSY=2)",
    ar: "الجهاز مشغول أو ليس في الوضع 0 أو توجد مهمة متعارضة أو انتهت مهلة جلسة البلوتوث بعد 60 ثانية (أعد الخطوة 1 لإعادة استخدام ذاكرة NOR) (UPG_BUSY=2)"
  },
  "请求或缓存状态不匹配 (UPG_REQUEST=1)": { en: "Request or cache state mismatch (UPG_REQUEST=1)", fr: "État de requête ou de cache incompatible (UPG_REQUEST=1)", ru: "Несоответствие запроса или состояния кэша (UPG_REQUEST=1)", es: "Solicitud o estado de caché incompatible (UPG_REQUEST=1)", ar: "عدم تطابق الطلب أو حالة الذاكرة المؤقتة (UPG_REQUEST=1)" },
  "外部 NOR 或供电状态/主槽确认不允许写入 (UPG_STORAGE=3)": { en: "External NOR, power state, or primary slot confirmation blocks write (UPG_STORAGE=3)", fr: "NOR externe, alimentation ou confirmation du slot principal bloque l'écriture (UPG_STORAGE=3)", ru: "Внешняя NOR, питание или неподтверждённый основной слот запрещают запись (UPG_STORAGE=3)", es: "NOR externa, alimentación o confirmación de ranura principal impide escribir (UPG_STORAGE=3)", ar: "ذاكرة NOR الخارجية أو الطاقة أو تأكيد الفتحة الأساسية يمنع الكتابة (UPG_STORAGE=3)" },
  "缓存 SHA-256 或清单不匹配 (UPG_IMAGE=4)": { en: "Cache SHA-256 or manifest mismatch (UPG_IMAGE=4)", fr: "Incohérence SHA-256 ou manifeste du cache (UPG_IMAGE=4)", ru: "Несовпадение SHA-256 или манифеста кэша (UPG_IMAGE=4)", es: "SHA-256 o manifiesto de caché no coincide (UPG_IMAGE=4)", ar: "عدم تطابق SHA-256 أو بيان الذاكرة المؤقتة (UPG_IMAGE=4)" },
  "USART3 正被占用 (UPG_UART=5)": { en: "USART3 is busy (UPG_UART=5)", fr: "USART3 est occupé (UPG_UART=5)", ru: "USART3 занят (UPG_UART=5)", es: "USART3 está ocupado (UPG_UART=5)", ar: "منفذ USART3 مشغول (UPG_UART=5)" },
  "ST1000 BootROM 握手失败 (UPG_ROM=6)": { en: "ST1000 BootROM handshake failed (UPG_ROM=6)", fr: "Échec du handshake BootROM ST1000 (UPG_ROM=6)", ru: "Сбой рукопожатия ST1000 BootROM (UPG_ROM=6)", es: "Fallo de handshake BootROM ST1000 (UPG_ROM=6)", ar: "فشل مصافحة ST1000 BootROM (UPG_ROM=6)" },
  "ST1000 分区表不匹配 (UPG_LAYOUT=7)": { en: "ST1000 partition layout mismatch (UPG_LAYOUT=7)", fr: "Table de partitions ST1000 incompatible (UPG_LAYOUT=7)", ru: "Несоответствие таблицы разделов ST1000 (UPG_LAYOUT=7)", es: "Tabla de particiones ST1000 incompatible (UPG_LAYOUT=7)", ar: "عدم تطابق جدول أقسام ST1000 (UPG_LAYOUT=7)" },
  "Flash 页读回超时 (UPG_READ=8)": { en: "Flash page readback timed out (UPG_READ=8)", fr: "Délai dépassé lors de la lecture Flash (UPG_READ=8)", ru: "Тайм-аут чтения страницы Flash (UPG_READ=8)", es: "Tiempo agotado al leer página Flash (UPG_READ=8)", ar: "انتهت مهلة قراءة صفحة Flash (UPG_READ=8)" },
  "Flash 擦除失败 (UPG_ERASE=9)": { en: "Flash erase failed (UPG_ERASE=9)", fr: "Échec d'effacement Flash (UPG_ERASE=9)", ru: "Ошибка стирания Flash (UPG_ERASE=9)", es: "Fallo al borrar Flash (UPG_ERASE=9)", ar: "فشل مسح Flash (UPG_ERASE=9)" },
  "Flash 写入失败 (UPG_WRITE=10)": { en: "Flash write failed (UPG_WRITE=10)", fr: "Échec d'écriture Flash (UPG_WRITE=10)", ru: "Ошибка записи Flash (UPG_WRITE=10)", es: "Fallo al escribir Flash (UPG_WRITE=10)", ar: "فشل كتابة Flash (UPG_WRITE=10)" },
  "Flash 读回内容不匹配 (UPG_COMPARE=11)": { en: "Flash readback mismatch (UPG_COMPARE=11)", fr: "Incohérence de relecture Flash (UPG_COMPARE=11)", ru: "Несовпадение при проверке Flash (UPG_COMPARE=11)", es: "La lectura Flash no coincide (UPG_COMPARE=11)", ar: "عدم تطابق قراءة التحقق من Flash (UPG_COMPARE=11)" },
  "AT+CGMR 未确认预期 NTN 版本 (UPG_START=12)": { en: "AT+CGMR did not confirm expected NTN version (UPG_START=12)", fr: "AT+CGMR n'a pas confirmé la version NTN attendue (UPG_START=12)", ru: "AT+CGMR не подтвердил ожидаемую версию NTN (UPG_START=12)", es: "AT+CGMR no confirmó la versión NTN esperada (UPG_START=12)", ar: "لم يؤكد AT+CGMR إصدار NTN المتوقع (UPG_START=12)" },
  "分区表或 NV 备份校验失败 (UPG_BACKUP=13)": { en: "Partition table or NV backup verification failed (UPG_BACKUP=13)", fr: "Échec de vérification de la sauvegarde partitions/NV (UPG_BACKUP=13)", ru: "Ошибка проверки резервной копии разделов/NV (UPG_BACKUP=13)", es: "Fallo de verificación de respaldo de particiones/NV (UPG_BACKUP=13)", ar: "فشل التحقق من النسخة الاحتياطية للأقسام أو NV (UPG_BACKUP=13)" },
  "固件版本与模组要求不匹配 (UPG_VERSION=14)": { en: "Firmware version does not match module requirements (UPG_VERSION=14)", fr: "Version firmware incompatible avec le module (UPG_VERSION=14)", ru: "Версия прошивки не соответствует требованиям модуля (UPG_VERSION=14)", es: "La versión de firmware no cumple los requisitos del módulo (UPG_VERSION=14)", ar: "إصدار البرنامج الثابت غير متوافق مع متطلبات الوحدة (UPG_VERSION=14)" },
  "MCU 内存不足 (UPG_NOMEM=15)": { en: "Insufficient MCU memory (UPG_NOMEM=15)", fr: "Mémoire MCU insuffisante (UPG_NOMEM=15)", ru: "Недостаточно памяти MCU (UPG_NOMEM=15)", es: "Memoria MCU insuficiente (UPG_NOMEM=15)", ar: "ذاكرة MCU غير كافية (UPG_NOMEM=15)" },
  "READY 会话已接近或超过 60 秒空闲上限，正在通过 REUSE_CACHE 自动续期并复检 NOR 缓存…": {
    en: "READY session is near or past the 60s idle limit; renewing via REUSE_CACHE and re-verifying NOR cache…",
    fr: "La session READY approche ou dépasse 60 s d'inactivité ; renouvellement via REUSE_CACHE et revérification du cache NOR…",
    ru: "Сессия READY близка к лимиту простоя 60 с или истекла; продление через REUSE_CACHE и повторная проверка кэша NOR…",
    es: "La sesión READY está cerca o pasó el límite de 60 s; renovando mediante REUSE_CACHE y reverificando la caché NOR…",
    ar: "جلسة READY قريبة من حد الخمول (60 ثانية) أو تجاوزته؛ جارٍ التجديد عبر REUSE_CACHE وإعادة فحص ذاكرة NOR…"
  },
  "正在重新建立 NTN 蓝牙会话并核对 NOR 缓存状态…": {
    en: "Re-establishing NTN Bluetooth session and checking NOR cache state…",
    fr: "Rétablissement de la session Bluetooth NTN et vérification du cache NOR…",
    ru: "Повторное установление сессии Bluetooth NTN и проверка состояния кэша NOR…",
    es: "Restableciendo la sesión Bluetooth NTN y comprobando la caché NOR…",
    ar: "جارٍ إعادة إنشاء جلسة بلوتوث NTN والتحقق من حالة ذاكرة NOR…"
  },
  "会话已续期，正在执行 NOR 缓存全量 SHA-256 读回校验…": {
    en: "Session renewed; running full NOR cache SHA-256 readback check…",
    fr: "Session renouvelée ; vérification SHA-256 complète du cache NOR…",
    ru: "Сессия продлена; выполняется полная проверка SHA-256 кэша NOR…",
    es: "Sesión renovada; ejecutando verificación SHA-256 completa de la caché NOR…",
    ar: "تم تجديد الجلسة؛ جارٍ تنفيذ فحص SHA-256 الكامل لذاكرة NOR…"
  },
  "READY 会话已接近或超过 60 秒空闲上限，请重新点击【1. 上传并校验缓存】复检缓存后再确认安装。": {
    en: "READY session is near or past the 60s idle limit; click 1. Upload & verify cache again before confirming install.",
    fr: "La session READY approche ou dépasse 60 s ; recliquez sur 1. Téléverser et vérifier avant de confirmer l'installation.",
    ru: "Сессия READY близка к лимиту 60 с или истекла; нажмите шаг 1 для повторной проверки кэша перед установкой.",
    es: "La sesión READY está cerca o pasó el límite de 60 s; vuelva a pulsar el paso 1 antes de confirmar la instalación.",
    ar: "جلسة READY قريبة من حد 60 ثانية أو تجاوزته؛ أعد الضغط على الخطوة 1 قبل تأكيد التثبيت."
  }
};

for (const [zh, translations] of Object.entries(W1_W2_I18N)) {
  for (const [langCode, val] of Object.entries(translations)) {
    if (DICTS[langCode] && !DICTS[langCode][zh]) {
      DICTS[langCode][zh] = val;
    }
  }
}

const CONNECTED_WORD = {
  zh: "已连接",
  en: "Connected",
  fr: "Connecté",
  ru: "Подключено",
  es: "Conectado",
  ar: "متصل"
};

const FILE_PICKER_TEXT = {
  zh: { btn: "选择文件", empty: "未选择任何文件" },
  en: { btn: "Choose file", empty: "No file chosen" },
  fr: { btn: "Choisir un fichier", empty: "Aucun fichier choisi" },
  ru: { btn: "Выбрать файл", empty: "Файл не выбран" },
  es: { btn: "Elegir archivo", empty: "Ningún archivo seleccionado" },
  ar: { btn: "اختر ملفاً", empty: "لم يتم اختيار ملف" }
};

const anyToZh = new Map();
for (const dict of Object.values(DICTS)) {
  for (const [zh, tr] of Object.entries(dict)) {
    if (!anyToZh.has(tr)) anyToZh.set(tr, zh);
  }
}

const storageKey = "ntn.pc.language";
let language = "zh";

function normalizeUiLanguage(raw) {
  const token = String(raw ?? "").trim().toLowerCase();
  if (!token) return "";
  const primary = token.split(/[-_]/)[0];
  return SUPPORTED_LANGS.includes(primary) ? primary : "";
}

function detectBrowserUiLanguage() {
  const langs = Array.isArray(navigator?.languages) && navigator.languages.length > 0
    ? navigator.languages
    : [navigator?.language];
  for (const raw of langs) {
    const matched = normalizeUiLanguage(raw);
    if (matched) return matched;
  }
  return "en";
}

function toChinese(value) {
  if (anyToZh.has(value)) return anyToZh.get(value);
  const kvMatch = value.match(/^([^:]+): (.+)$/);
  if (kvMatch) {
    const zhKey = anyToZh.get(kvMatch[1]) ?? kvMatch[1];
    const zhVal = anyToZh.get(kvMatch[2]) ?? kvMatch[2];
    if (zhKey !== kvMatch[1] || zhVal !== kvMatch[2]) {
      return `${zhKey}: ${zhVal}`;
    }
  }
  const dotMatch = value.match(/^(.+) · (.+)$/);
  if (dotMatch) {
    const zhRight = anyToZh.get(dotMatch[2]);
    if (zhRight) {
      return `${dotMatch[1]} · ${zhRight}`;
    }
  }
  return value
    .replace(/^★ PC-connected device Bluetooth: (.+)$/, "★ 电脑连接设备的蓝牙：$1")
    .replace(/^Wired serial device Bluetooth: \[(.+)\]\. Scan to confirm this board or pick another NTN device\.$/, "当前串口设备蓝牙为【$1】。扫描后可确认该设备，也可另选其他 NTN。")
    .replace(/^Origin: (.+) \(changing port requires re-authorizing browser devices\)$/, "当前安全源: $1 （端口变更后需重新授权浏览器设备）")
    .replace(/^Origine : (.+) \(changer de port nécessite une nouvelle autorisation\)$/, "当前安全源: $1 （端口变更后需重新授权浏览器设备）")
    .replace(/^Источник: (.+) \(смена порта требует повторного разрешения устройств\)$/, "当前安全源: $1 （端口变更后需重新授权浏览器设备）")
    .replace(/^Origen: (.+) \(cambiar el puerto requiere reautorizar los dispositivos\)$/, "当前安全源: $1 （端口变更后需重新授权浏览器设备）")
    .replace(/^الأصل: (.+) \(تغيير المنفذ يتطلب إعادة تفويض أجهزة المتصفح\)$/, "当前安全源: $1 （端口变更后需重新授权浏览器设备）")
    .replace(/^(\d+) · (Connected|Connecté|Подключено|Conectado|متصل)$/, "$1 · 已连接")
    .replace(/^Serial connected\. Current settings: (.+), 8N1, no flow control\.$/, "串口已连接，当前参数：$1、8N1、无流控。")
    .replace(/^Connected to (.+)\. Current serial settings: (.+), 8N1, no flow control\.$/, "已连接 $1，当前串口参数：$2、8N1、无流控。")
    .replace(/^Operation was not performed: (.*)$/, "操作未执行：$1");
}

function applyLanguage() {
  const meta = LANG_META[language] ?? LANG_META.zh;
  document.documentElement.lang = meta.htmlLang;
  document.documentElement.dir = meta.dir;
  const title = toChinese(document.title);
  document.title = language === "zh" ? title : t(title);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest("#serialLog, #rawLog, #queryResponse, #btCtrl2Log, #btNameDetailVal, #btLocalReplyBox, #btNtnReplyBox, #btSelfTestResult, #userGuideDialog, #languageSelect, .file-picker-proxy, textarea, script, style")) continue;
    const value = node.nodeValue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const zh = toChinese(trimmed);
    const next = language === "zh" ? zh : t(zh);
    if (next !== trimmed) {
      node.nodeValue = value.replace(trimmed, next);
    }
  }
  document.querySelectorAll("[placeholder]").forEach(element => {
    const zh = toChinese(element.placeholder);
    element.placeholder = language === "zh" ? zh : t(zh);
  });
  const logPlaceholderIds = ["serialLog", "btCtrl2Log", "btLocalReplyBox", "btNtnReplyBox", "btSelfTestResult", "btRawDownlinkBox"];
  for (const logId of logPlaceholderIds) {
    const el = document.getElementById?.(logId);
    if (!el || typeof el.textContent !== "string") continue;
    const trimmed = el.textContent.trim();
    const zh = toChinese(trimmed);
    if (
      zh === "等待串口连接…" ||
      zh === "等待蓝牙连接…" ||
      zh === "等待发送 MCU 本地指令…" ||
      zh === "等待发送 NTN 模组指令…" ||
      zh === "尚未执行终端自检" ||
      zh === "等待接收 NTN 下行数据…"
    ) {
      el.textContent = language === "zh" ? zh : t(zh);
    }
  }
  syncLocalizedFileInputs();
}

function syncLocalizedFileInputs() {
  if (typeof document?.querySelectorAll !== "function" || typeof document?.createElement !== "function") return;
  const labels = FILE_PICKER_TEXT[language] ?? FILE_PICKER_TEXT.en;
  document.querySelectorAll('input[type="file"]').forEach(input => {
    let proxy = input.nextElementSibling;
    if (!proxy || !proxy.classList?.contains("file-picker-proxy")) {
      input.classList.add("i18n-file-hidden");
      proxy = document.createElement("span");
      proxy.className = "file-picker-proxy";
      const btn = document.createElement("span");
      btn.className = "file-picker-btn";
      const name = document.createElement("span");
      name.className = "file-picker-name";
      proxy.append(btn, name);
      input.insertAdjacentElement("afterend", proxy);
      proxy.addEventListener("click", event => {
        if (input.disabled) {
          event.preventDefault();
          return;
        }
        // If not wrapped inside a <label>, forward click explicitly to native input
        if (!input.closest("label")) {
          input.click();
        }
      });
      input.addEventListener("change", () => {
        const cur = FILE_PICKER_TEXT[language] ?? FILE_PICKER_TEXT.en;
        const chosen = input.files?.[0]?.name || "";
        name.textContent = chosen || cur.empty;
      });
    }
    const btnEl = proxy.querySelector(".file-picker-btn");
    const nameEl = proxy.querySelector(".file-picker-name");
    if (btnEl) btnEl.textContent = labels.btn;
    if (nameEl) {
      const chosen = input.files?.[0]?.name || "";
      nameEl.textContent = chosen || labels.empty;
    }
    proxy.classList.toggle("disabled", Boolean(input.disabled));
  });
}

const languageListeners = new Set();

function notifyLanguageChange(nextLang) {
  for (const fn of languageListeners) {
    try { fn(nextLang); } catch { }
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("ntn:languagechange", { detail: { language: nextLang } }));
    } catch { }
  }
}

export function onUiLanguageChange(listener) {
  if (typeof listener !== "function") return () => {};
  languageListeners.add(listener);
  return () => languageListeners.delete(listener);
}

export function getUiLanguage() {
  return language;
}

const LANG_PICKER_OPTIONS = [
  { code: "zh", label: "中文" },
  { code: "en", label: "English" },
  { code: "fr", label: "Français" },
  { code: "ru", label: "Русский" },
  { code: "es", label: "Español" },
  { code: "ar", label: "العربية" }
];

const pickerSyncCallbacks = new Set();

function enhanceSelectWithInPageMenu(selectEl, idPrefix) {
  if (!selectEl || !selectEl.parentElement || typeof document?.createElement !== "function" || typeof document?.addEventListener !== "function") {
    return;
  }
  if (selectEl.dataset?.inPageEnhanced === "1") return;
  selectEl.dataset.inPageEnhanced = "1";
  selectEl.classList.add("i18n-select-native");

  const wrap = document.createElement("span");
  wrap.className = "lang-picker-wrap";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = `${idPrefix}Btn`;
  btn.className = "lang-picker-btn";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");

  const menu = document.createElement("div");
  menu.id = `${idPrefix}Menu`;
  menu.className = "lang-picker-menu";
  menu.setAttribute("role", "listbox");
  menu.hidden = true;

  const sync = () => {
    const cur = LANG_PICKER_OPTIONS.find(o => o.code === selectEl.value) ?? LANG_PICKER_OPTIONS[0];
    btn.textContent = `${cur.label} ▾`;
    for (const optBtn of menu.querySelectorAll("button[data-lang]")) {
      optBtn.classList.toggle("active", optBtn.dataset.lang === cur.code);
      optBtn.setAttribute("aria-selected", optBtn.dataset.lang === cur.code ? "true" : "false");
    }
  };

  const closeMenu = () => {
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  };

  for (const item of LANG_PICKER_OPTIONS) {
    const optBtn = document.createElement("button");
    optBtn.type = "button";
    optBtn.className = "lang-picker-option";
    optBtn.setAttribute("role", "option");
    optBtn.dataset.lang = item.code;
    optBtn.textContent = item.label;
    optBtn.addEventListener("click", event => {
      event.stopPropagation();
      closeMenu();
      if (selectEl.value !== item.code) {
        selectEl.value = item.code;
        if (typeof Event === "function") {
          selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      sync();
    });
    menu.appendChild(optBtn);
  }

  btn.addEventListener("click", event => {
    event.stopPropagation();
    const opening = menu.hidden;
    for (const other of document.querySelectorAll(".lang-picker-menu")) {
      if (other !== menu) other.hidden = true;
    }
    menu.hidden = !opening;
    btn.setAttribute("aria-expanded", opening ? "true" : "false");
  });

  document.addEventListener("click", event => {
    if (!menu.hidden && !wrap.contains(event.target)) {
      closeMenu();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !menu.hidden) {
      closeMenu();
    }
  });

  selectEl.addEventListener("change", sync);
  wrap.append(btn, menu);
  selectEl.insertAdjacentElement("afterend", wrap);
  sync();
  pickerSyncCallbacks.add(sync);
}

export function setUiLanguage(nextLang, { persist = true } = {}) {
  const normalized = normalizeUiLanguage(nextLang);
  if (!normalized) return language;
  const changed = normalized !== language;
  language = normalized;
  const selector = document.getElementById("languageSelect");
  if (selector && selector.value !== language) {
    selector.value = language;
  }
  if (persist) {
    localStorage.setItem(storageKey, language);
  }
  applyLanguage();
  for (const fn of pickerSyncCallbacks) {
    try { fn(); } catch { }
  }
  if (changed) {
    notifyLanguageChange(language);
  }
  return language;
}

export function initI18n() {
  const saved = normalizeUiLanguage(localStorage.getItem(storageKey));
  language = saved || detectBrowserUiLanguage();
  const selector = document.getElementById("languageSelect");
  if (selector) {
    selector.value = language;
    selector.addEventListener("change", () => {
      const next = normalizeUiLanguage(selector.value) || detectBrowserUiLanguage();
      const changed = next !== language;
      language = next;
      localStorage.setItem(storageKey, language);
      applyLanguage();
      for (const fn of pickerSyncCallbacks) {
        try { fn(); } catch { }
      }
      if (changed) {
        notifyLanguageChange(language);
      }
    });
    enhanceSelectWithInPageMenu(selector, "languagePicker");
  }
  const guideSelect = document.getElementById("userGuideLangSelect");
  if (guideSelect) {
    enhanceSelectWithInPageMenu(guideSelect, "userGuideLangPicker");
  }
  applyLanguage();
  return language;
}

function translateOtaEnums(text) {
  return String(text ?? "")
    .replaceAll("空闲 (IDLE)", "Idle (IDLE)")
    .replaceAll("接收写入中 (RECEIVING)", "Receiving (RECEIVING)")
    .replaceAll("验签与提交中 (VERIFYING)", "Verifying & committing (VERIFYING)")
    .replaceAll("已验签待重启 (READY_TO_REBOOT)", "Verified, ready to reboot (READY_TO_REBOOT)")
    .replaceAll("即将重启切换 (REBOOTING)", "Rebooting to swap (REBOOTING)")
    .replaceAll("上次失败 (FAILED)", "Last attempt failed (FAILED)")
    .replaceAll("接收缓存中 (RECEIVING)", "Staging cache (RECEIVING)")
    .replaceAll("缓存校验就绪 (READY)", "Cache ready (READY)")
    .replaceAll("模组烧录中 (INSTALLING)", "Installing module (INSTALLING)")
    .replaceAll("写入分区表 (TABLE)", "Writing partition table (TABLE)")
    .replaceAll("重启核验版本中 (VERIFYING)", "Rebooting & verifying (VERIFYING)")
    .replaceAll("安装完成 (COMPLETE)", "Install complete (COMPLETE)")
    .replaceAll("缓存失效 (INVALID)", "Cache invalid (INVALID)")
    .replaceAll("BootROM 探测", "BootROM probe")
    .replaceAll("NOR 缓存/SHA-256 校验", "NOR cache / SHA-256 verify")
    .replaceAll("写入 E31", "Write E31")
    .replaceAll("写入 DSP", "Write DSP")
    .replaceAll("写入二级 Boot", "Write secondary Boot")
    .replaceAll("写入 NV", "Write NV")
    .replaceAll("更新分区表", "Update partition table")
    .replaceAll("重启核验 AT+CGMR", "Reboot & verify AT+CGMR")
    .replaceAll("阶段=空闲", "Phase=Idle")
    .replaceAll("Phase=空闲", "Phase=Idle")
    .replaceAll("请求或缓存状态不匹配", "Request or cache state mismatch")
    .replaceAll("设备忙、非模式 0 或存在冲突升级/恢复任务", "Device busy, not in Mode 0, or conflicting OTA task")
    .replaceAll("外部 NOR 或供电状态/主槽确认不允许写入", "External NOR, power, or slot state disallows write")
    .replaceAll("缓存 SHA-256 或清单不匹配", "Cache SHA-256 or manifest mismatch")
    .replaceAll("USART3 正被占用", "USART3 is busy")
    .replaceAll("ST1000 BootROM 握手失败", "ST1000 BootROM handshake failed")
    .replaceAll("ST1000 分区表不匹配", "ST1000 partition table mismatch")
    .replaceAll("Flash 页读回超时", "Flash page readback timed out")
    .replaceAll("Flash 擦除失败", "Flash erase failed")
    .replaceAll("Flash 写入失败", "Flash write failed")
    .replaceAll("Flash 读回内容不匹配", "Flash readback mismatch")
    .replaceAll("AT+CGMR 未确认预期 NTN 版本", "AT+CGMR did not confirm expected NTN version")
    .replaceAll("分区表或 NV 备份校验失败", "Partition table or NV backup verify failed")
    .replaceAll("固件版本与模组要求不匹配", "Firmware version mismatch")
    .replaceAll("MCU 内存不足", "Insufficient MCU memory")
    .replaceAll("未知状态", "Unknown state")
    .replaceAll("状态 ", "State ")
    .replaceAll("阶段 ", "Phase ")
    .replaceAll("空闲", "Idle");
}

export function t(zh) {
  if (language === "zh") return zh;
  const dict = DICTS[language];
  if (dict && dict[zh]) return dict[zh];
  if (/^\d+ · 已连接$/.test(zh)) {
    return zh.replace("已连接", CONNECTED_WORD[language] || "Connected");
  }
  const ctrl2HandshakeMatch = zh.match(/^正在通过 (.+) 执行只读 CTRL2 握手 \(AT\+MCUVER\? \/ AT\+MCUBTIDENT\?\)，等待终态确认…$/);
  if (ctrl2HandshakeMatch) {
    const port = ctrl2HandshakeMatch[1];
    const tpl = {
      en: `Running read-only CTRL2 handshake over ${port} (AT+MCUVER? / AT+MCUBTIDENT?), waiting for confirmation…`,
      fr: `Poignée de main CTRL2 en lecture seule via ${port} (AT+MCUVER? / AT+MCUBTIDENT?), en attente de confirmation…`,
      ru: `Выполняется рукопожатие CTRL2 (только чтение) через ${port} (AT+MCUVER? / AT+MCUBTIDENT?), ожидание подтверждения…`,
      es: `Ejecutando saludo CTRL2 de solo lectura por ${port} (AT+MCUVER? / AT+MCUBTIDENT?), esperando confirmación…`,
      ar: `جارٍ تنفيذ مصافحة CTRL2 للقراءة فقط عبر ${port} (AT+MCUVER? / AT+MCUBTIDENT?)، بانتظار التأكيد…`
    };
    return tpl[language] || tpl.en;
  }
  const sppConnMatch = zh.match(/^蓝牙 SPP 已连接 \((\d+) ms 握手确认\)(.*)$/);
  if (sppConnMatch) {
    const [, ms, tail] = sppConnMatch;
    const tpl = {
      en: `Bluetooth SPP connected (${ms} ms handshake)${tail}`,
      fr: `Bluetooth SPP connecté (poignée de main ${ms} ms)${tail}`,
      ru: `Bluetooth SPP подключён (рукопожатие ${ms} мс)${tail}`,
      es: `Bluetooth SPP conectado (saludo ${ms} ms)${tail}`,
      ar: `تم اتصال بلوتوث SPP (مصافحة ${ms} مللي ثانية)${tail}`
    };
    return tpl[language] || tpl.en;
  }
  const bleAuthMatch = zh.match(/^BLE 已认证 \((.+)\)$/);
  if (bleAuthMatch) {
    const ver = bleAuthMatch[1];
    const tpl = {
      en: `BLE authenticated (${ver})`,
      fr: `BLE authentifié (${ver})`,
      ru: `BLE подтверждён (${ver})`,
      es: `BLE autenticado (${ver})`,
      ar: `تمت مصادقة BLE (${ver})`
    };
    return tpl[language] || tpl.en;
  }
  const bleReadyMatch = zh.match(/^蓝牙芯片已认证就绪 · 当前固件版本：(.+)$/);
  if (bleReadyMatch) {
    return `Bluetooth chip authenticated · Current firmware: ${bleReadyMatch[1]}`;
  }
  const bleAuthingMatch = zh.match(/^正在对 (.+) 执行 RCSP 设备双向认证…$/);
  if (bleAuthingMatch) {
    return `Running RCSP mutual authentication with ${bleAuthingMatch[1]}…`;
  }
  const bleConnDevMatch = zh.match(/^正在连接 BLE 设备 (.+)…$/);
  if (bleConnDevMatch) {
    return `Connecting to BLE device ${bleConnDevMatch[1]}…`;
  }
  const bleSigMatch = zh.match(/^信号: (-?\d+) dBm$/);
  if (bleSigMatch) {
    return `RSSI: ${bleSigMatch[1]} dBm`;
  }
  const bleScanFoundNoWired = zh.match(/^未连接有线串口，无法自动寻找对应的蓝牙；已发现 (\d+) 台 NTN 蓝牙，请人工确认选择目标。$/);
  if (bleScanFoundNoWired) {
    return `Wired serial disconnected; cannot auto-match. Found ${bleScanFoundNoWired[1]} NTN Bluetooth device(s); confirm target manually.`;
  }
  const bleMatchedWired = zh.match(/^已按地址匹配当前串口设备蓝牙【(.+)】，请确认连接后读取版本。$/);
  if (bleMatchedWired) {
    return `Matched wired serial Bluetooth [${bleMatchedWired[1]}] by address. Confirm connection to read version.`;
  }
  const bleRoleWired = zh.match(/^★ 电脑连接设备的蓝牙（(.+)）$/);
  if (bleRoleWired) {
    return `★ PC-connected device Bluetooth (${bleRoleWired[1]})`;
  }
  const singleBandOpt = zh.match(/^(\d+) bps \(单档\)$/);
  if (singleBandOpt) {
    return `${singleBandOpt[1]} bps (single)`;
  }
  const bleLoaderConnMatch = zh.match(/^已连接单备份恢复引导器 \((.+)\)，选择配套 \.ufw 后执行目标核验恢复升级$/);
  if (bleLoaderConnMatch) {
    return `Connected to recovery loader (${bleLoaderConnMatch[1]}). Select the matching .ufw package to recover.`;
  }
  const bleNormalModeMatch = zh.match(/^正常应用态 (.*)$/);
  if (bleNormalModeMatch) {
    return `Normal app mode ${bleNormalModeMatch[1].replace("未知版本", "unknown version")}`;
  }
  const bleLoaderModeMatch = zh.match(/^单备份恢复引导器 \(Mandatory Loader\)(.*)$/);
  if (bleLoaderModeMatch) {
    return `Single-bank Recovery Loader (Mandatory Loader)${bleLoaderModeMatch[1]}`;
  }
  const bleVerBadgeMatch = zh.match(/^BLE 升级已验证 \(v(.*)\)$/);
  if (bleVerBadgeMatch) return `BLE update verified (v${bleVerBadgeMatch[1]})`;
  const bleUnappBadgeMatch = zh.match(/^版本吻合·发布来源待确认 \(v(.*)\)$/);
  if (bleUnappBadgeMatch) return `Version matches · unapproved source (v${bleUnappBadgeMatch[1]})`;
  const bleSameBadgeMatch = zh.match(/^同版本重刷已回读 \(v(.*)\)$/);
  if (bleSameBadgeMatch) return `Same-version reflash read back (v${bleSameBadgeMatch[1]})`;
  const bleVerReadbackMatch = zh.match(/^✓ 已回读新版本 v(\S+) \((.+)\)$/);
  if (bleVerReadbackMatch) return `✓ Verified new version v${bleVerReadbackMatch[1]} (${bleVerReadbackMatch[2]})`;
  const bleVerUnappMatch = zh.match(/^⚠ 身份与声明版本 v(\S+) 已核验 \((.+)\)，发布来源待确认（实验记录）$/);
  if (bleVerUnappMatch) return `⚠ Identity & declared version v${bleVerUnappMatch[1]} verified (${bleVerUnappMatch[2]}), source unapproved (lab record)`;
  const bleVerSameMatch = zh.match(/^⚠ 同版本重刷 v(\S+) \((.+)\)$/);
  if (bleVerSameMatch) return `⚠ Same-version reflash v${bleVerSameMatch[1]} (${bleVerSameMatch[2]})`;
  const bleVerManualMatch = zh.match(/^⚠ 版本 v(\S+) 符合预期 \((.+)\)，无同板地址证明，待人工核验$/);
  if (bleVerManualMatch) return `⚠ Version v${bleVerManualMatch[1]} matches (${bleVerManualMatch[2]}), no same-board MAC proof; verify manually`;
  const sppNotReadyMatch = zh.match(/^当前来源为 SPP，但设备报告 bt_tx_ready=false（bridge_sync=(.+)，请确认工作模式为模式 1 且桥接已同步）。$/);
  if (sppNotReadyMatch) {
    return `Source is SPP, but device reports bt_tx_ready=false (bridge_sync=${sppNotReadyMatch[1]}; ensure Mode 1 and bridge sync).`;
  }
  const bleLoadedSummaryMatch = zh.match(/^已载入批准固件：(.+?) · 大小：(\d+) B · 目标版本：v(.+?) · 产品：(.+?) · 来源：(.+?) · SHA-256：(.+)$/);
  if (bleLoadedSummaryMatch) {
    return `Approved firmware loaded: ${bleLoadedSummaryMatch[1]} · Size: ${bleLoadedSummaryMatch[2]} B · Target: v${bleLoadedSummaryMatch[3].replace("清单绑定", "manifest")} · Product: ${bleLoadedSummaryMatch[4]} · Source: ${bleLoadedSummaryMatch[5]} · SHA-256: ${bleLoadedSummaryMatch[6]}`;
  }
  const bleLoadedShortMatch = zh.match(/^已载入批准固件 (.+?)（目标版本 v(.+?) · 产品 (.+?) · 来源 (.+?)）$/);
  if (bleLoadedShortMatch) {
    return `Approved firmware loaded: ${bleLoadedShortMatch[1]} (target v${bleLoadedShortMatch[2]} · product ${bleLoadedShortMatch[3]} · source ${bleLoadedShortMatch[4]})`;
  }
  const bleFailMatch = zh.match(/^蓝牙固件升级失败 \[(0x[0-9A-Fa-f]+)\]: ([\s\S]+?)。若设备已进入单备份恢复引导器，请保持供电，点击【选择 BLE 设备并读取蓝牙版本】重新连接该设备后再次开始升级即可恢复。$/);
  if (bleFailMatch) {
    return `Bluetooth firmware update failed [${bleFailMatch[1]}]: ${bleFailMatch[2].replace(/。$/, ".")} If the chip entered single-backup recovery Loader mode, keep power on, reconnect via BLE, and retry the update to recover.`;
  }
  if (zh.startsWith("确认开始升级 AC6323A 蓝牙芯片固件？")) {
    return zh
      .replace("确认开始升级 AC6323A 蓝牙芯片固件？", "Start AC6323A Bluetooth chip firmware update?")
      .replace("• 目标设备：", "• Target device: ")
      .replace("• 当前状态：", "• Current state: ")
      .replace("恢复引导器 (Loader)", "Recovery Loader")
      .replace("• 升级文件：", "• Firmware file: ")
      .replace("• 预期目标版本：", "• Target version: ")
      .replace("批准渠道", "approved catalog")
      .replace("未知", "unknown")
      .replace("升级期间请保持终端供电稳定，单备份模式将在阶段 1 完成后提示您点击连接升级引导器。", "Keep terminal power stable during the update; in single-backup mode, you will be prompted to reconnect to the recovery Loader after Stage 1.");
  }
  if (zh.startsWith("当前数传输入源：")) {
    return zh
      .replace("· 蓝牙可发：是", "· BT TX ready: Yes")
      .replace("· 蓝牙可发：否", "· BT TX ready: No")
      .replace("当前数传输入源：", "Data source: ")
      .replace("待重新确认（上次读值：", "needs reconfirmation (last reading: ")
      .replace("· 桥同步：", "· Bridge sync: ")
      .replace("已同步", "synced")
      .replace("未同步", "unsynced")
      .replace("· 队列上限：", "· Queue limit: ")
      .replace("· 队列：", "· Queue: ")
      .replace("队列上限 ", "Queue limit ")
      .replace("上限 ", "limit ")
      .replace(" 槽", " slots")
      .replace("· 已入队：", "· Enqueued: ")
      .replace("· 已入队 ", "· Enqueued ")
      .replace("· 拒绝：", "· Rejected: ")
      .replace("· 拒绝 ", "· Rejected ")
      .replace("(源=", "(src=")
      .replace("/忙=", "/busy=")
      .replace("/满=", "/full=")
      .replace("· 串口忽略：", "· RS232 ignored: ")
      .replace("）", ")");
  }
  if (zh.startsWith("已选固件：")) {
    return zh
      .replace("已选固件：", "Selected firmware: ")
      .replace("未命名", "unnamed")
      .replace("整机 HEX 提取", "extracted from full HEX")
      .replace("签名 BIN", "signed BIN")
      .replace("· 大小 ", "· Size ");
  }
  if (zh.startsWith("设备状态：")) {
    return translateOtaEnums(zh
      .replace("设备状态：", "Device status: ")
      .replace("=是", "=yes")
      .replace("=否", "=no")
      .replace("供电=正常", "power=OK")
      .replace("供电=欠压", "power=low")
      .replace("下载槽=就绪", "slot=ready")
      .replace("下载槽=异常", "slot=error")
      .replace("/上限=", "/max=")
      .replace("· 当前 build=", "· Current build="));
  }
  if (zh.startsWith("已选组件 [")) {
    return zh
      .replace("已选组件 [", "Selected components [")
      .replace("目标版本 ", "Target version ")
      .replace("总大小 ", "Total size ")
      .replace("deflate 压缩 ", "deflate compressed ")
      .replace("原始未压缩", "uncompressed");
  }
  if (zh.startsWith("当前选择：")) {
    return zh.replace("当前选择：", "Selected: ");
  }
  if (zh.startsWith("模组缓存与安装状态：")) {
    return translateOtaEnums(zh
      .replace("模组缓存与安装状态：", "Module cache & install status: ")
      .replace("· 阶段=", "· Phase=")
      .replace("· 后台忙=是", "· Busy=yes")
      .replace("· 后台忙=否", "· Busy=no")
      .replace("· 进度=", "· Progress=")
      .replace("· 错误=无", "· Error=none")
      .replace("· 错误=", "· Error="));
  }
  const mcuLoadedMatch = zh.match(/^已加载 MCU 固件包 (.+?)（(.+?)）$/);
  if (mcuLoadedMatch) {
    return `Loaded MCU firmware package ${mcuLoadedMatch[1]} (${mcuLoadedMatch[2]})`;
  }
  const mcuStatMatch = zh.match(/^已获取 MCU 蓝牙升级状态：(.+?)（当前 build=(.+?)）$/);
  if (mcuStatMatch) {
    return `Fetched MCU Bluetooth OTA status: ${translateOtaEnums(mcuStatMatch[1])} (current build=${mcuStatMatch[2]})`;
  }
  const mcuSessStartMatch = zh.match(/^会话 #(\d+) 已建立，开始分片写入 \((\d+) B\/帧\)…$/);
  if (mcuSessStartMatch) {
    return `Session #${mcuSessStartMatch[1]} opened; transferring chunks (${mcuSessStartMatch[2]} B/frame)…`;
  }
  const mcuRetryMatch = zh.match(/^偏移 (\d+) B 响应超时，正在执行第 (\d+\/\d+) 次幂等重传…$/);
  if (mcuRetryMatch) {
    return `Chunk offset ${mcuRetryMatch[1]} B timed out; retrying (${mcuRetryMatch[2]})…`;
  }
  const mcuRebootPendingMatch = zh.match(/^MCU 固件已验签并提交试启动重启（目标 build=(.+?)）。请等待设备完成 BL2 换槽并重启，然后重新连接蓝牙并点击【重连后核验新版本】。$/);
  if (mcuRebootPendingMatch) {
    return `MCU image verified and submitted for trial boot (target build=${mcuRebootPendingMatch[1]}). Wait for BL2 swap & reboot, reconnect Bluetooth, then click Verify version after reconnect.`;
  }
  const mcuRebootWaitMatch = zh.match(/^设备正在重启切换新固件（期望 build=(.+?)）。等待重启完成后请重新连接蓝牙 SPP，再点击【重连后核验新版本】。$/);
  if (mcuRebootWaitMatch) {
    return `Device is rebooting to switch firmware (expected build=${mcuRebootWaitMatch[1]}). Wait for boot, reconnect Bluetooth SPP, then click Verify version after reconnect.`;
  }
  const mcuVerifyPollMatch = zh.match(/^正在核验 \((\d+\/\d+)\)：build=(.+?)，confirmed=(.+?)…$/);
  if (mcuVerifyPollMatch) {
    return `Verifying (${mcuVerifyPollMatch[1]}): build=${mcuVerifyPollMatch[2]}, confirmed=${mcuVerifyPollMatch[3]}…`;
  }
  const mcuVerifyOkMatch = zh.match(/^MCU 蓝牙升级核验通过！UID=(.+?)，新固件 build=(.+?) 已运行并确认 \(confirmed=true\)。$/);
  if (mcuVerifyOkMatch) {
    return `MCU Bluetooth update verified! UID=${mcuVerifyOkMatch[1]}, build=${mcuVerifyOkMatch[2]} is running and confirmed (confirmed=true).`;
  }
  if (zh.startsWith("确认通过经典蓝牙 SPP 升级 MCU 主控固件？")) {
    return zh
      .replace("确认通过经典蓝牙 SPP 升级 MCU 主控固件？", "Start MCU firmware update over Classic Bluetooth SPP?")
      .replace("文件：", "File: ")
      .replace("大小：", "Size: ")
      .replace("目标构建：", "Target build: ")
      .replace("升级过程将校验 SHA-256 与 ECDSA-P256 签名，并以试启动模式重启切换；若新版本未确认，冻版 BL2 将自动回退。", "SHA-256 and ECDSA-P256 signatures are verified before rebooting into trial mode; unconfirmed images automatically roll back via BL2.");
  }
  if (zh.startsWith("已校验 ") && zh.includes(" 固件：")) {
    return zh
      .replace(/^已校验 /, "Validated ")
      .replace(" 固件：", " firmware: ")
      .replace("版本 ", "version ")
      .replace("，原始总大小 ", ", raw size ")
      .replace("，deflate 压缩至 ", ", deflate compressed to ")
      .replace("，原始 ", ", raw ")
      .replace(/。$/, ".");
  }
  const sppTimeoutMatch = zh.match(/^蓝牙 SPP 握手在 (\d+) ms 内超时，未收到有效 CTRL2 终态应答（停滞阶段：(.+?)）。请检查：(.+)$/);
  if (sppTimeoutMatch) {
    const stageEn = sppTimeoutMatch[2]
      .replace("打开端口", "opening port")
      .replace("查询 MCU 版本", "querying MCU version")
      .replace("查询身份", "querying identity");
    const checksEn = sppTimeoutMatch[3]
      .replace("① 系统蓝牙是否已与目标终端配对；", "(1) the terminal is paired in system Bluetooth; ")
      .replace("② 终端已上电且在有效距离内、未被其他手机或标签页占用；", "(2) the terminal is powered on, in range, and not held by another phone/tab; ")
      .replace("③ 未误选 Windows 蓝牙“传入(Incoming)”端口或其他设备。", "(3) you did not pick a Windows Incoming COM port or another device.")
      .replace("③ 若刚修改过蓝牙名称，请在系统蓝牙中取消配对后重新配对。", "(3) if the Bluetooth name changed (or BLE downgraded the Android bond to LE-only), forget and re-pair in system Bluetooth.");
    return `Bluetooth SPP handshake timed out after ${sppTimeoutMatch[1]} ms without a valid CTRL2 reply (stuck at: ${stageEn}). Check: ${checksEn}`;
  }
  const ntnStatMatch = zh.match(/^已查询 NTN 升级状态：(.+)$/);
  if (ntnStatMatch) {
    return `Queried NTN OTA status: ${translateOtaEnums(ntnStatMatch[1]).replace("（", " (").replace("）", ")")}`;
  }
  const ntnResumeMatch = zh.match(/^检测到上次 NTN 安装中断（(.+?)），已建立新会话，可直接点击【2\. 确认安装到模组】继续恢复。$/);
  if (ntnResumeMatch) {
    return `Detected interrupted NTN install (${translateOtaEnums(ntnResumeMatch[1])}). New session ready; click 2. Confirm & install to resume.`;
  }
  const ntnBusyMatch = zh.match(/^设备正在执行后台任务：(.+?)（(.+?)），期间禁止中止或重复安装，请稍候再查。$/);
  if (ntnBusyMatch) {
    return `Background task running: ${translateOtaEnums(ntnBusyMatch[1])} (${ntnBusyMatch[2]}). Abort and duplicate install are blocked; query again shortly.`;
  }
  const ntnReuseOkMatch = zh.match(/^缓存复用校验通过 \(READY\)，共 (\d+) B，等待人工确认安装。$/);
  if (ntnReuseOkMatch) {
    return `Cache reuse check passed (READY), ${ntnReuseOkMatch[1]} B total. Waiting for manual confirmation to install.`;
  }
  const ntnNoCompressMatch = zh.match(/^设备暂未启用压缩接收（err=(.+?)），已自动回退为原始镜像传输…$/);
  if (ntnNoCompressMatch) {
    return `Compression not enabled on device (err=${ntnNoCompressMatch[1]}); falling back to uncompressed transfer…`;
  }
  const ntnTransferMatch = zh.match(/^开始上传 (.+?)（(.+?)）…$/);
  if (ntnTransferMatch) {
    const modeNote = ntnTransferMatch[2]
      .replace("deflate压缩 ", "deflate ")
      .replace("原始 ", "raw ")
      .replace("B/帧", "B/frame")
      .replace(" 帧窗口", "-frame window")
      .replace("单在途", "single in-flight");
    return `Uploading ${ntnTransferMatch[1]} (${modeNote})…`;
  }
  const ntnStageOkMatch = zh.match(/^上传并校验完成 \(READY\)，(.+?) 共 (\d+) B，请确认后点击【2\. 确认安装到模组】。$/);
  if (ntnStageOkMatch) {
    return `Upload & verification complete (READY): ${ntnStageOkMatch[1]}, ${ntnStageOkMatch[2]} B total. Click 2. Confirm & install.`;
  }
  const ntnFlashingMatch = zh.match(/^模组烧录中：(.+?)（(.+?)）…$/);
  if (ntnFlashingMatch) {
    return `Flashing module: ${translateOtaEnums(ntnFlashingMatch[1])} (${ntnFlashingMatch[2]})…`;
  }
  const ntnVerifyOkMatch = zh.match(/^NTN 模组升级核验通过！同板 UID=(.+?)，COMPLETE\(error=0\)，AT\+CGMR=(.+)$/);
  if (ntnVerifyOkMatch) {
    return `NTN module update verified! Board UID=${ntnVerifyOkMatch[1]}, COMPLETE(error=0), AT+CGMR=${ntnVerifyOkMatch[2]}`;
  }
  if (zh.startsWith("核验条件不足，不能判定本次升级成功（缺少：")) {
    return translateOtaEnums(zh
      .replace("核验条件不足，不能判定本次升级成功（缺少：", "Insufficient verification criteria; cannot mark this update successful (missing: ")
      .replace("）。当前独立查询结果：", "). Live check: ")
      .replace("本次任务尚未发起安装（或安装被取消/拒绝）", "install was not started or was cancelled/rejected")
      .replace("升级前记录的 24 位目标板 UID", "pre-update 24-hex board UID")
      .replace("目标 NTN 固件版本", "target NTN firmware version")
      .replace("设备实时 COMPLETE(error=0) 安装状态", "live COMPLETE(error=0) status")
      .replace("设备当前安装状态未达 COMPLETE(error=0)", "device status is not COMPLETE(error=0)")
      .replace("、", ", ")
      .replace("、", ", ")
      .replace("、", ", ")
      .replace("（当前 ", " (current ")
      .replace("busy=是", "busy=yes")
      .replace("busy=否", "busy=no")
      .replace("缺失", "missing")
      .replaceAll("，", ", ")
      .replaceAll("）", ")"));
  }
  if (zh.startsWith("NTN 安装结束但核验未通过：")) {
    return `NTN install finished but verification failed: ${t(zh.slice("NTN 安装结束但核验未通过：".length))}`;
  }
  if (zh.startsWith("中止请求被设备拒绝：")) {
    return `Abort rejected by device: ${translateOtaEnums(zh.slice("中止请求被设备拒绝：".length))}`;
  }
  if (zh.startsWith("确认向 ST1000 NTN 模组烧录已校验缓存？")) {
    return zh
      .replace("确认向 ST1000 NTN 模组烧录已校验缓存？", "Flash the verified cache to the ST1000 NTN module?")
      .replace("目标版本：", "Target version: ")
      .replace("恢复安装", "recovery install")
      .replace("烧录期间请保持终端供电稳定；一旦开始安装，蓝牙断连不会中止设备端烧录。", "Keep terminal power stable during flashing; Bluetooth disconnect will not cancel on-device flashing once started.");
  }
  const kvZhMatch = zh.match(/^(外置 NOR|离线存储|配置|GNSS|NTN 入网|NTN 最近错误码): (.+)$/);
  if (kvZhMatch) {
    return `${t(kvZhMatch[1])}: ${t(kvZhMatch[2])}`;
  }
  const dotZhMatch = zh.match(/^(.+) · (查询成功|等待设备应答|设备返回错误|查询超时：请检查波特率、连接和模式1维护状态|查询发送失败)$/);
  if (dotZhMatch) {
    return `${dotZhMatch[1]} · ${t(dotZhMatch[2])}`;
  }
  const ntnErrMatch = zh.match(/^NTN 模组错误 \(error=(\S+)\)$/);
  if (ntnErrMatch) {
    return `NTN module error (error=${ntnErrMatch[1]})`;
  }
  const cmdFailMatch = zh.match(/^(\S+) 请求失败$/);
  if (cmdFailMatch) {
    return `${cmdFailMatch[1]} request failed`;
  }
  const settingsFailMatch = zh.match(/^设置事务失败：(.*)$/);
  if (settingsFailMatch) {
    return `Settings transaction failed: ${settingsFailMatch[1]}`;
  }
  const runtimeMatch = zh.match(/^模式 (\S+) · 注册 (\S+) · 待发队列 RAM=(\S+)\/Flash=(\S+)$/);
  if (runtimeMatch) {
    return `Mode ${runtimeMatch[1]} · Reg ${runtimeMatch[2]} · Queue RAM=${runtimeMatch[3]}/Flash=${runtimeMatch[4]}`;
  }
  const nameLineMatch = zh.match(/^期望名称: (.*) \| 当前生效: (.*) \| MAC: (.*) \| 错误码: (.*)$/);
  if (nameLineMatch) {
    return `Desired: ${nameLineMatch[1]} | Applied: ${nameLineMatch[2]} | MAC: ${nameLineMatch[3]} | Error: ${nameLineMatch[4]}`;
  }
  const identLineMatch = zh.match(/^终端 SN: (.*) \| 模组 SN: (.*) \| IMEI: (.*)$/);
  if (identLineMatch) {
    return `Terminal SN: ${identLineMatch[1]} | Modem SN: ${identLineMatch[2]} | IMEI: ${identLineMatch[3]}`;
  }
  const selfTestHeaderMatch = zh.match(/^总体结论：(存储与核心检查通过|检测到终端存储异常) \(关联设备 MAC: (.*)\)$/);
  if (selfTestHeaderMatch) {
    const verdict = selfTestHeaderMatch[1] === "存储与核心检查通过" ? "Storage & core checks passed" : "Terminal storage issue detected";
    return `Summary: ${verdict} (Device MAC: ${selfTestHeaderMatch[2]})`;
  }
  const totalFramesMatch = zh.match(/^共 (\d+) 帧$/);
  if (totalFramesMatch) {
    const n = totalFramesMatch[1];
    const tpl = { en: `Total ${n} frames`, fr: `Total ${n} trames`, ru: `Всего ${n} кадр.`, es: `Total ${n} tramas`, ar: `الإجمالي ${n} إطار` };
    return tpl[language] || tpl.en;
  }
  const rs232CurMatch = zh.match(/^当前 RS232 波特率：运行生效 (\S+) bps \/ 掉电保存 (.*) \((.*)\)$/);
  if (rs232CurMatch) {
    return `Current RS232 baud: effective ${rs232CurMatch[1]} bps / saved ${rs232CurMatch[2]} (${rs232CurMatch[3]})`;
  }
  const cfgSummaryUnset = zh.match(/^当前为 (.+) · UDP 目标服务器尚未配置$/);
  if (cfgSummaryUnset) {
    return `Current: ${cfgSummaryUnset[1]} · UDP target server not configured`;
  }
  const cfgSummarySet = zh.match(/^当前为 (.+) · 目标服务器 (.+) \(本地端口 (\S+)\)$/);
  if (cfgSummarySet) {
    return `Current: ${cfgSummarySet[1]} · Target server ${cfgSummarySet[2]} (local port ${cfgSummarySet[3]})`;
  }
  const wiredBannerMatch = zh.match(/^★ 电脑连接设备的蓝牙：(.+)$/);
  if (wiredBannerMatch) {
    return `★ PC-connected device Bluetooth: ${wiredBannerMatch[1]}`;
  }
  const wiredSummaryMatch = zh.match(/^当前串口设备蓝牙为【(.+)】。扫描后可确认该设备，也可另选其他 NTN。$/);
  if (wiredSummaryMatch) {
    return `Wired serial device Bluetooth: [${wiredSummaryMatch[1]}]. Scan to confirm this board or pick another NTN device.`;
  }
  const originHintMatch = zh.match(/^当前安全源:\s*(.+?)\s*[（(]端口变更后需重新授权浏览器设备[）)]$/);
  if (originHintMatch) {
    const origin = originHintMatch[1];
    const tpl = {
      en: `Origin: ${origin} (changing port requires re-authorizing browser devices)`,
      fr: `Origine : ${origin} (changer de port nécessite une nouvelle autorisation)`,
      ru: `Источник: ${origin} (смена порта требует повторного разрешения устройств)`,
      es: `Origen: ${origin} (cambiar el puerto requiere reautorizar los dispositivos)`,
      ar: `الأصل: ${origin} (تغيير المنفذ يتطلب إعادة تفويض أجهزة المتصفح)`
    };
    return tpl[language] || tpl.en;
  }
  const connFailMatch = zh.match(/^连接未建立：(.*)$/);
  if (connFailMatch) {
    const detail = connFailMatch[1];
    const tpl = {
      en: `Connection not established: ${detail}`,
      fr: `Connexion non établie : ${detail}`,
      ru: `Соединение не установлено: ${detail}`,
      es: `Conexión no establecida: ${detail}`,
      ar: `لم يتم إنشاء الاتصال: ${detail}`
    };
    return tpl[language] || tpl.en;
  }
  if (language !== "en" && zhToEn[zh]) {
    return zhToEn[zh];
  }
  if (/^串口已连接，当前参数：(.+)、8N1、无流控。$/.test(zh)) {
    return zh.replace(/^串口已连接，当前参数：(.+)、8N1、无流控。$/, "Serial connected. Current settings: $1, 8N1, no flow control.");
  }
  if (/^串口已连接，但波特率可能不一致（电脑 (\d+) \/ 设备 (\d+)）。$/.test(zh)) {
    return zh.replace(/^串口已连接，但波特率可能不一致（电脑 (\d+) \/ 设备 (\d+)）。$/, "Serial connected, but baud rate may mismatch (PC $1 / Device $2).");
  }
  if (/^设备 RS232 已生效为 (\d+) bps，但有线串口自动重开失败，请确认端口后以 (\d+) bps 手动重连。$/.test(zh)) {
    return zh.replace(/^设备 RS232 已生效为 (\d+) bps，但有线串口自动重开失败，请确认端口后以 (\d+) bps 手动重连。$/, "Device RS232 is active at $1 bps, but wired serial failed to reopen automatically. Confirm the port and reconnect manually at $2 bps.");
  }
  if (/^已自动按 (\d+) bps 重开有线串口并验证通过(.*)$/.test(zh)) {
    return zh.replace(/^已自动按 (\d+) bps 重开有线串口并验证通过(.*)$/, "Wired serial automatically reopened and verified at $1 bps$2");
  }
  if (/^有线串口已按 (\d+) bps 重开，但独立回读 AT\+MCURS232\? 未确认，请手动查询核对。$/.test(zh)) {
    return zh.replace(/^有线串口已按 (\d+) bps 重开，但独立回读 AT\+MCURS232\? 未确认，请手动查询核对。$/, "Wired serial reopened at $1 bps, but independent AT+MCURS232? verification was not confirmed. Query manually to verify.");
  }
  if (/^已连接 (.+)，当前串口参数：(.+)、8N1、无流控。$/.test(zh)) {
    return zh.replace(/^已连接 (.+)，当前串口参数：(.+)、8N1、无流控。$/, "Connected to $1. Current serial settings: $2, 8N1, no flow control.");
  }
  if (/^浏览器已授权串口数量：(\d+)$/.test(zh)) {
    return zh.replace(/^浏览器已授权串口数量：(\d+)$/, "Authorized browser serial ports: $1");
  }
  if (/^浏览器已授权 (\d+) 个串口；点击“选择并连接串口”可重新选择。$/.test(zh)) {
    return zh.replace(/^浏览器已授权 (\d+) 个串口；点击“选择并连接串口”可重新选择。$/, "$1 serial port(s) authorized. Select and connect to choose again.");
  }
  if (/^操作未执行：(.*)$/.test(zh)) return zh.replace(/^操作未执行：(.*)$/, "Operation was not performed: $1");
  if (/^串口操作失败：(.*)$/.test(zh)) return zh.replace(/^串口操作失败：(.*)$/, "Serial operation failed: $1");
  if (/^错误：(.*)$/.test(zh)) return zh.replace(/^错误：(.*)$/, "Error: $1");
  if (zh.startsWith("等待 MCU 升级协议响应超时")) return zh.replace("等待 MCU 升级协议响应超时", "MCU upgrade protocol response timed out");
  return zh;
}

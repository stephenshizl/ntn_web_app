// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

export const GUIDE_STORAGE_KEY = "ntn.pc.guide.language";

export const UN_GUIDE_LANGUAGES = [
  { code: "zh", htmlLang: "zh-CN", dir: "ltr", label: "中文" },
  { code: "en", htmlLang: "en", dir: "ltr", label: "English" },
  { code: "fr", htmlLang: "fr", dir: "ltr", label: "Français" },
  { code: "ru", htmlLang: "ru", dir: "ltr", label: "Русский" },
  { code: "es", htmlLang: "es", dir: "ltr", label: "Español" },
  { code: "ar", htmlLang: "ar", dir: "rtl", label: "العربية" }
];

const SUPPORTED_CODE_SET = new Set(UN_GUIDE_LANGUAGES.map(item => item.code));
const LANG_META_MAP = new Map(UN_GUIDE_LANGUAGES.map(item => [item.code, item]));

export const USER_GUIDE_CONTENT = {
  zh: {
    title: "使用说明",
    closeLabel: "关闭说明",
    langLabel: "说明语言",
    sections: [
      {
        heading: "1. 打开网页与浏览器要求",
        paragraphs: [
          "Windows 运行 start.bat / start.ps1；macOS 或 Ubuntu/Linux 运行 bash start.sh 或 ./start.sh（默认绑定 http://127.0.0.1:18787，端口冲突时直接退出不会误开其他服务）。推荐稳定版桌面 Chrome / Edge；Android 请通过受信任 HTTPS 站点使用稳定版 Chrome (138+) 访问。",
          "页面顶部可在「有线串口配置台」与「蓝牙无线控制台」之间切换。有线串口与蓝牙无线操作互斥，执行无线蓝牙升级或蓝牙业务连接前，请先断开有线串口。"
        ]
      },
      {
        heading: "2. 有线串口连接与基础通信验证",
        paragraphs: [
          "在「有线串口配置台」选择设备实际波特率（固定 8N1、无流控），点击「选择并连接串口」并选择 USB 转 RS232 端口（macOS 优先选 /dev/cu.*；Ubuntu 若无权限或被占用可运行只读脚本 bash diag-unix-serial.sh 或 ./diag-unix-serial.sh 核查 dialout 属组、ACL 与浏览器沙箱；Android 网页原生有线 USB 串口需 Android 17 (SDK 37) 系统串口服务，Android 14 即使已有 /dev/ttyUSB0 且权限 777 也不会向 Chrome Web Serial 暴露，请改用蓝牙 SPP 或 Android 原生 App）。缺少 USB VID/PID 标识的端口会弹出人工确认，确认前保持 0 字节发送。",
          "连接后先点击「固件版本」和「运行状态」，预期返回 MCU 信息及 OK。模式 0 下，在串口终端发送 ATI 或 AT（CRLF 行尾），预期返回 NTN 模组信息或 OK。网页中的「固件版本」查询的是 MCU 版本。"
        ]
      },
      {
        heading: "3. 参数配置、模式 0 / 模式 1 维护与设备自检",
        paragraphs: [
          "先读取设备已保存参数（AT+MCUHOST?、AT+MCUPORT?、AT+MCUMODE? 等），再填写实际服务器（IPv4 或域名，不含 http://）、远端 UDP 端口（1–65535）、本地端口（0 表示自动）、APN、DNS、设备 SN、资产上报和 RAW 分块。写入后请以设备返回 OK 及再次查询核对为准，浏览器输入框中的值不代表已保存到设备。",
          "模式 0 为 AT 透传，将 RS232 AT 指令转发至 NTN 模组；模式 1 为 RAW 数据上行，将 RS232 原始数据打包发送 UDP。模式 1 下配置前，需先停止连续串口输入并执行「+++ 维护宏」，等待设备确认进入维护后再读写参数，完成后点击「退出维护」。无法形成串口静默时，请使用经典蓝牙业务连接配置。",
          "点击「运行设备自检」可核查外置 NOR Flash、离线存储、配置加载、NTN 入网及 SIM 卡状态。"
        ]
      },
      {
        heading: "4. 蓝牙名称、设备身份与 GNSS 定位",
        paragraphs: [
          "在蓝牙名称区域可查询当前蓝牙名称、MAC 与模组身份，多台设备请以 MAC 地址作为唯一识别依据。手动蓝牙名称限 1–31 位 ASCII 字母、数字、下划线或连字符；返回 DEFERRED 表示已保存、将在蓝牙断开后生效。",
          "定位与 UTC 时间来自终端 GNSS 模块；室内或未接天线时无定位或时间无效属于正常现象，请勿将零坐标当作有效位置。"
        ]
      },
      {
        heading: "5. PC 网页蓝牙固件升级（B1 · BLE 直连，无需电脑配对）",
        paragraphs: [
          "B1 通过电脑自身 BLE 直接连接终端 AC6323A 蓝牙芯片（服务 0xAE00 / RCSP），不经过 MCU，也无需在 Windows 系统中提前配对。执行升级前请先拔掉 RS232 有线串口并断开手机蓝牙，保持终端独立供电稳定。",
          "选择设备：现场只有 1 台设备时，可直接点击「直接连接蓝牙设备」；周围有多台设备时，点击「多台设备：先扫描区分再连接」。若连接了有线串口，列表会明确标出「电脑连接设备的蓝牙」和「其他Ntn蓝牙」，供人工确认要升级的目标板。",
          "导入固件与清单：选择 .ufw 蓝牙固件包（如 ntn_package.ufw 或发布包 *_update.ufw）；可选导入配套的 .json 清单文件，用于校验 SHA-256 并在升级后自动核对目标版本号（未导入清单仍可刷写，但无法自动判定版本号通过；本地构建清单 approved=false 在核验通过后会标明来源待确认）。",
          "升级与核验：点击「开始升级蓝牙固件」后，单备份模式会先切入恢复引导器（Loader）态，请按页面提示点击「阶段 2：选择升级引导器 (Loader) 继续写入」完成传输；写完 100% 且蓝牙芯片重启后，等待 2–3 秒点击「升级后重连核验新版本」读取新版本号完成步骤 3 核验，最后可点击「导出验收记录」留档。"
        ]
      },
      {
        heading: "6. PC 网页经典蓝牙业务连接（B2 · 经典蓝牙 SPP，需先在电脑配对）",
        paragraphs: [
          "B2 走经典蓝牙 SPP 串口协议（CTRL2），受浏览器 Web Serial 机制限制，网页无法直接搜索未配对的经典蓝牙设备。首次使用前，必须先在系统蓝牙设置中完成目标终端（如 NTN-Terminal-<IMEI>）的配对（Windows「设置 → 蓝牙和其他设备」；macOS「系统设置 → 蓝牙」并允许 Chrome 蓝牙权限；Ubuntu/Linux BlueZ 配对信任并使用官方原生 Chrome；Android Chrome 138+ 通过 HTTPS 访问并授予「附近的设备」权限）。",
          "配对完成后回到网页 B2，点击「连接已配对蓝牙终端 (标准 SPP)」选择已配对设备。非 Windows 系统首版默认隐藏虚拟传出 COM 兼容按钮；Windows 若弹窗找不到兼容设备或标准 SPP 无法打开，可点击「兼容模式：系统蓝牙传出 COM 口」并确认其为目标终端的传出 (Outgoing) 端口。纯静态 HTTPS 站点自动跳过本机辅助扫描接口，不会把无扫描结果误判为设备离线。",
          "业务连接成功后，下方 B3–B8 面板支持查询 MCU 版本/运行状态/终端自检、蓝牙名称与身份管理、GNSS 定位与 UTC 授时、NTN 卫星入网与 SIM 状态查询、终端参数顺序写入与逐项回读核验，以及 MCU / NTN 双目标手工 AT 调试。"
        ]
      },
      {
        heading: "7. MCU 固件升级与 NTN 模组升级（有线串口）",
        paragraphs: [
          "在「有线串口配置台」可执行 MCU 固件（.hex）升级以及 NTN 模组（E31、DSP、二级 Boot、NV 配置）升级。",
          "升级 NTN 模组时只烧录勾选项，E31 与 DSP 需保持同版本配套；勾选 NV 会替换模组现有配置。首次联调建议先运行「检测 BootROM」只读确认通信正常，模式 1 下请先进入维护模式。"
        ]
      },
      {
        heading: "8. 无 SIM 测试与常见故障排查",
        paragraphs: [
          "无 SIM 卡时可正常测试有线串口连接、MCU 本地 AT、NTN 基础 AT、参数配置、PC 网页 BLE 蓝牙升级与经典蓝牙 SPP 业务连接；网络注册与卫星 UDP 上行需插卡并在有效信号或综测环境下验证。",
          "若 BLE 扫描不到终端：请确认终端已上电、手机或其他浏览器标签页未占用该 BLE 连接，必要时断电重启终端后重试。",
          "若经典蓝牙 SPP 弹窗找不到设备：请先确认已在 Windows 系统蓝牙中完成配对，且未与有线串口同时占用；必要时改用兼容模式或桌面版 Edge / Chrome。",
          "通过蓝牙修改 RS232 波特率时，若已核验蓝牙与有线连接为同一终端，系统会自动先安全释放有线串口，待蓝牙回读确认新速率后再按生效速率重开并核验；若身份未核验，请先在有线串口工作台手动断开释放后再改速。",
          "出现串口异常断线或释放失败时，请按顺序排查：先点击「断开」或「重试释放串口」完成正常释放 → 确认设备生效波特率后重新连接 → 若仍失败再关闭持有会话的浏览器标签页并检查 USB 转串口驱动，并点击「导出日志」保存原始诊断信息。打开、关闭或切换本说明语言不会发送任何串口或蓝牙数据。"
        ]
      },
      {
        heading: "9. Windows / Ubuntu / macOS / Android 部署条件与流程",
        paragraphs: [
          "部署方式：桌面本地运行推荐使用本地服务发布包（支持本机 BLE 直连桥接与本地回环安全上下文）；纯静态托管或移动端网页访问请使用静态 HTTPS 发布包（无本机启动脚本）。",
          "Windows（桌面版 Chrome / Edge）：需 Python 3 或 Node.js >= 18。建议放在任意可写英文路径目录（如 D:\\ntn-console\\ 或桌面，避免放入 C:\\Program Files\\ 受 UAC 限制）。解压后双击 start.bat（或运行 start.ps1）自动监听 http://127.0.0.1:18787/ 并启用 winrt-bt-scan.ps1 本机 BLE 直连桥接；B2 经典蓝牙先在系统设置配对，必要时切换传出 COM 兼容模式。",
          "Ubuntu / Linux（x86_64 桌面与 Ubuntu Touch）：不需要安装 Node.js，仅需 Python 3、bluez 与官方 Google Chrome（勿使用 Snap 版 Chromium）。推荐放在用户主目录下任意可写目录（如 ~/ntn-console/，避免 /usr/ 等只读或系统目录；Ubuntu Touch 根分区为只读，必须放在 /home/phablet/ 下）。首次执行 sudo usermod -aG dialout,bluetooth \"$USER\" 并重新登录；随后执行 cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh linux_bt_ble.py && ./start.sh（或 ./start.sh --no-browser 再用 google-chrome 打开 http://127.0.0.1:18787/）。linux_bt_ble.py 会自动启用 L2CAP ATT/CID=4 强制 LE 桥接，有线串口异常请跑 ./diag-unix-serial.sh。Ubuntu Touch 若遇 Wayland 弹窗残留，启动 Chrome 时加 --ozone-platform=x11。",
          "macOS：需 Python 3（或 Node.js >= 18）与官方 Chrome / Edge，并在「系统设置 → 隐私与安全性 → 蓝牙」授权浏览器。推荐放在 ~/ntn-console/（勿在只读 DMG 内直接运行）。执行 cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh && ./start.sh（若首次提示无法验证来源可先执行 xattr -cr ~/ntn-console）。有线串口优先选 /dev/cu.*，B2 经典蓝牙先在系统设置配对。",
          "Android：网页版不能拷到手机本地直接用 file:// 打开（浏览器安全策略会禁用串口与蓝牙），需部署到受信任的 HTTPS 站点根目录（如 Nginx /var/www/ntn-console/ 或云存储/CDN HTTPS 域名），再用 Android 稳定版 Chrome 138+ 访问 https://<域名>/ 并授予「附近的设备」权限；静态 HTTPS 下会自动跳过本机辅助接口。网页原生有线 USB 串口需 Android 17 (SDK 37) 系统串口服务（实测 Android 14 即使存在 /dev/ttyUSB0、chmod 777 且 SELinux 为 Permissive，Chrome 159 日志仍提示 Android Serial Service requires SDK 37，Web Serial 仅支持经典蓝牙 SPP；Android 14 有线串口请改用 Android 原生 App）。注意：部分 Android 14 设备在连接 B1 BLE 后会将双模终端的配对缓存从 [DUAL] 降级为 [LE]，导致 B2 经典蓝牙 SPP 选择框显示无兼容设备；遇到时请先在系统蓝牙中「取消配对」并重新配对恢复 [DUAL] 后再连接 B2。若需离线使用，请直接安装配套 Android App (.apk)。"
        ]
      }
    ]
  },

  en: {
    title: "User Guide",
    closeLabel: "Close guide",
    langLabel: "Guide language",
    sections: [
      {
        heading: "1. Opening the Console & Browser Requirements",
        paragraphs: [
          "Run start.bat / start.ps1 on Windows, or bash start.sh (./start.sh) on macOS / Ubuntu/Linux (binds http://127.0.0.1:18787 by default and exits cleanly on port conflict without opening another service). Use stable desktop Chrome or Edge; on Android, open a trusted HTTPS deployment in stable Chrome (138+).",
          "Use the top tabs to switch between the Wired Serial Console and the Bluetooth Wireless Console. Wired serial and Bluetooth operations are mutually exclusive—disconnect the wired serial port before running wireless Bluetooth updates or SPP business sessions."
        ]
      },
      {
        heading: "2. Wired Serial Connection & Basic Verification",
        paragraphs: [
          "In the Wired Serial Console, select the terminal's actual baud rate (fixed 8N1, no flow control), click Select and connect, and pick the USB-to-RS232 port (on macOS prefer /dev/cu.*; on Ubuntu run read-only ./diag-unix-serial.sh to check dialout group, ACLs, and browser confinement; native Android wired USB Web Serial requires Android 17 (SDK 37) — Android 14 will not expose /dev/ttyUSB0 to Chrome Web Serial even with mode 777, so use Bluetooth SPP or the native Android App). Untyped ports without USB VID/PID require explicit confirmation before opening (0 bytes sent beforehand).",
          "Click Firmware version and Runtime status first; expect MCU information and OK. In Mode 0, send ATI or AT with CRLF in the serial terminal to verify NTN module replies. The Firmware version button reads the MCU firmware version."
        ]
      },
      {
        heading: "3. Configuration, Mode 0 / Mode 1 Maintenance & Self-Test",
        paragraphs: [
          "Read saved settings first (AT+MCUHOST?, AT+MCUPORT?, AT+MCUMODE?), then enter the real server (IPv4 or domain without http://), remote UDP port (1–65535), local port (0 = auto), APN, DNS, device SN, asset reporting, and RAW packetization. Confirm every write by checking the device OK reply and reading back; form values in the browser do not represent saved device values.",
          "Mode 0 passes RS232 AT commands through to the NTN module. Mode 1 packetizes raw RS232 data for UDP uplink. Before configuring Mode 1, stop continuous serial input, run the +++ maintenance macro, wait for confirmation, make changes, and click Exit maintenance. If serial silence cannot be formed, configure over Classic Bluetooth SPP.",
          "Click Run device self-test to inspect external NOR flash, offline storage, loaded settings, NTN registration, and SIM status."
        ]
      },
      {
        heading: "4. Bluetooth Name, Identity & GNSS Location",
        paragraphs: [
          "Query the Bluetooth name, MAC address, and module identity, and always distinguish multiple units by MAC address. Manual names allow 1–31 ASCII letters, digits, underscore, or hyphen; DEFERRED means saved and applied once Bluetooth disconnects.",
          "Location and UTC time come from the terminal GNSS receiver. Indoors or without an antenna, no fix or invalid time is expected; never treat zero coordinates as a valid position."
        ]
      },
      {
        heading: "5. PC Web Bluetooth Firmware Update (B1 · Direct BLE, No OS Pairing Needed)",
        paragraphs: [
          "B1 connects directly from the PC's BLE radio to the terminal's AC6323A Bluetooth chip (service 0xAE00 / RCSP) without going through the MCU and without requiring Windows Bluetooth pairing. Before updating, unplug the RS232 serial cable, disconnect any phone Bluetooth link, and keep power stable.",
          "Selecting a device: for a single board, click Direct Connect Bluetooth Device. When multiple NTN boards are nearby, click Multi-device: Scan & Identify First; if a serial port is connected, the list clearly separates the PC-connected serial device's Bluetooth from Other NTN Bluetooth devices for manual confirmation.",
          "Firmware & manifest: select the .ufw firmware package (e.g., ntn_package.ufw or release *_update.ufw). Optionally import the companion .json manifest to verify SHA-256 and automatically check the target version after reboot (updates still work without a manifest, but automatic version pass/fail requires one; local builds with approved=false are flagged as unapproved source even when the version matches).",
          "Update & post-reboot verification: click Start Bluetooth Update. In single-backup mode, the chip reboots into the recovery Loader—follow the prompt and click Stage 2: Select Recovery Loader to Continue. After reaching 100% and rebooting, wait 2–3 seconds and click Reconnect & Verify New Version to complete Step 3, then export the acceptance record if needed."
        ]
      },
      {
        heading: "6. PC Web Classic Bluetooth Business Link (B2 · Classic SPP, Windows Pairing Required)",
        paragraphs: [
          "B2 uses Classic Bluetooth SPP (CTRL2). Due to Web Serial security limits, browsers cannot scan for unpaired Classic Bluetooth devices. Pair the terminal (e.g., NTN-Terminal-<IMEI>) in OS Bluetooth settings first (Windows Bluetooth settings; macOS System Settings → Bluetooth + Chrome privacy permission; Ubuntu/Linux BlueZ with native official Chrome; Android Chrome 138+ over HTTPS with Nearby Devices permission).",
          "Return to B2 and click Connect Paired Terminal (Standard SPP). Non-Windows platforms hide the Windows virtual outgoing COM fallback by default. On Windows, if Standard SPP cannot open or finds no device, use Compat Mode: OS Bluetooth Outgoing COM and verify the Outgoing mapping before the read-only CTRL2 handshake. Static HTTPS deployments automatically skip host helper scan APIs without treating missing host scan as device offline.",
          "Once connected, panels B3–B8 provide the same business capabilities as the mobile app: MCU version/status/self-test, Bluetooth name & identity, GNSS & UTC queries, NTN registration & SIM status, sequential parameter save with readback verification, and dual-target (MCU / NTN) manual AT debugging."
        ]
      },
      {
        heading: "7. MCU Firmware & NTN Module Updates (Wired Serial)",
        paragraphs: [
          "Use the Wired Serial Console to update MCU firmware (.hex) and NTN module components (E31, DSP, secondary Boot, and NV configuration).",
          "For NTN module updates, only checked components are flashed; keep E31 and DSP from the same release, and note that selecting NV replaces existing module configuration. Run Check BootROM (read-only) first on initial bring-up, and enter maintenance mode first when in Mode 1."
        ]
      },
      {
        heading: "8. Testing Without a SIM & Troubleshooting",
        paragraphs: [
          "Without a SIM card, you can still test wired serial links, local MCU AT, basic NTN AT, parameter storage, BLE Bluetooth firmware updates, and Classic Bluetooth SPP business links. Network registration and satellite UDP delivery require a SIM and live signal or test instrument.",
          "If BLE scan finds no terminal: verify the board is powered on and no phone or other browser tab is holding an active BLE connection; power-cycle the terminal if needed.",
          "If Classic SPP shows no device: verify the terminal is paired in Windows Bluetooth settings and not conflicting with wired serial; switch to Compat Mode or desktop Chrome/Edge if needed.",
          "When changing RS232 baud rate over Bluetooth, if wired serial is verified on the same terminal, the console safely releases the wired port first, verifies the new effective baud over Bluetooth, and then reopens and verifies the wired port; if terminal identity is unverified, disconnect wired serial first.",
          "On serial read errors or release failure, recover in order: click Disconnect or Retry Release to release the port cleanly → verify the active device baud rate and reconnect → if it still fails, close the browser tab holding the session and check the USB-to-RS232 driver, and click Export Log to preserve raw diagnostics. Opening, closing, or switching the guide language sends zero serial or Bluetooth traffic."
        ]
      },
      {
        heading: "9. Deployment Prerequisites & Steps (Windows / Ubuntu / macOS / Android)",
        paragraphs: [
          "Deployment modes: Use the local service bundle for desktop workstations (enables localhost secure context and host BLE bridges). Use the static HTTPS bundle for remote web hosting or mobile browser access.",
          "Windows (desktop Chrome / Edge): Requires Python 3 or Node.js >= 18. Extract to any writable folder (recommended: D:\\ntn-console\\ or Desktop; avoid C:\\Program Files\\ due to UAC). Double-click start.bat (or run start.ps1) to serve http://127.0.0.1:18787/ with the WinRT BLE bridge (winrt-bt-scan.ps1). Pair Classic BT in Windows Settings for B2.",
          "Ubuntu / Linux (x86_64 Desktop & Ubuntu Touch): Node.js is NOT required—only Python 3, bluez, and official Google Chrome (avoid Snap Chromium). Place the folder in a writable directory under your home path (recommended: ~/ntn-console/; avoid read-only paths such as /usr/ or Ubuntu Touch's read-only /). Run sudo usermod -aG dialout,bluetooth \"$USER\" once and re-login, then cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh linux_bt_ble.py && ./start.sh (use --no-browser and open http://127.0.0.1:18787/ in google-chrome if another browser is default). linux_bt_ble.py enables forced-LE L2CAP ATT (CID=4); run ./diag-unix-serial.sh for wired serial checks. On Ubuntu Touch Wayland, pass --ozone-platform=x11 to Chrome if popups stick.",
          "macOS: Requires Python 3 (or Node.js >= 18) and official Chrome/Edge with Bluetooth permission in System Settings → Privacy & Security. Recommended path: ~/ntn-console/ (do not run directly from a read-only DMG). Run cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh && ./start.sh (run xattr -cr ~/ntn-console first if Gatekeeper warns). Prefer /dev/cu.* for wired serial and pair in System Settings for B2 SPP.",
          "Android: Do NOT copy files locally and open via file:// (Web Serial/Bluetooth are blocked). Upload the static bundle to a trusted HTTPS web root (e.g. Nginx /var/www/ntn-console/ or an HTTPS CDN/object store), then open https://<your-domain>/ in stable Chrome 138+ with Nearby Devices permission. Native wired USB Web Serial requires Android 17 (SDK 37) (verified on Android 14 with /dev/ttyUSB0, chmod 777, and SELinux Permissive: Chrome 159 logs \"Android Serial Service requires SDK 37\" and Web Serial only exposes Classic Bluetooth SPP; use the native Android App for wired serial on Android 14). Note: on some Android 14 devices, connecting B1 BLE downgrades the dual-mode terminal's cached bond from [DUAL] to [LE], causing the B2 Classic SPP chooser to show \"No compatible devices found\"; forget and re-pair the terminal in Android Bluetooth settings to restore [DUAL] before reconnecting B2. For offline mobile use, install the companion Android App (.apk)."
        ]
      }
    ]
  },

  fr: {
    title: "Guide d'utilisation",
    closeLabel: "Fermer",
    langLabel: "Langue du guide",
    sections: [
      {
        heading: "1. Ouverture de la console et navigateur requis",
        paragraphs: [
          "Exécutez start.bat / start.ps1 (Windows) ou ./start.sh (macOS / Ubuntu/Linux, port local 18787 par défaut avec arrêt propre en cas de conflit). Sur Android, utilisez Chrome stable (138+) via un site HTTPS de confiance.",
          "Les onglets en haut permettent de basculer entre la Console Série Filaire et la Console Bluetooth Sans Fil. Les opérations filaires et sans fil sont mutuellement exclusives : déconnectez le port série avant d'utiliser le Bluetooth."
        ]
      },
      {
        heading: "2. Connexion série filaire et vérification de base",
        paragraphs: [
          "Sélectionnez le débit réel du terminal (8N1 fixe, sans contrôle de flux), cliquez sur Sélectionner et connecter puis choisissez le port COM USB-RS232. Fermez tout autre outil série si le port est déjà utilisé.",
          "Interrogez d'abord la version du firmware et l'état de fonctionnement (réponse MCU + OK attendue). En mode 0, envoyez ATI ou AT avec CRLF dans le terminal série pour vérifier le module NTN."
        ]
      },
      {
        heading: "3. Paramétrage, maintenance Mode 0 / Mode 1 et autodiagnostic",
        paragraphs: [
          "Lisez d'abord les paramètres enregistrés (AT+MCUHOST?, AT+MCUPORT?, AT+MCUMODE?), puis saisissez le serveur (IPv4 ou nom de domaine sans http://), le port UDP distant (1–65535), le port local (0 = auto), l'APN, le DNS, le SN, le rapport d'actifs et le découpage RAW. Vérifiez chaque écriture par un OK et une relecture.",
          "Le mode 0 transfère les commandes AT RS232 au module NTN. Le mode 1 encapsule les données RS232 brutes en UDP. Pour configurer le mode 1, arrêtez l'entrée série continue, lancez la macro +++ et attendez la confirmation avant de modifier les paramètres, puis quittez la maintenance. Si le silence série est impossible, utilisez la connexion Bluetooth SPP.",
          "Lancez l'autodiagnostic pour vérifier la mémoire NOR externe, le stockage hors ligne, la configuration chargée, l'enregistrement NTN et l'état SIM."
        ]
      },
      {
        heading: "4. Nom Bluetooth, identité et position GNSS",
        paragraphs: [
          "Interrogez le nom Bluetooth, l'adresse MAC et l'identité du module ; identifiez toujours les appareils par leur adresse MAC. Le nom manuel accepte 1 à 31 caractères ASCII (lettres, chiffres, _ ou -) ; DEFERRED indique un enregistrement appliqué après déconnexion Bluetooth.",
          "La position et l'heure UTC proviennent du module GNSS. En intérieur ou sans antenne, l'absence de position est normale ; ne traitez jamais des coordonnées nulles comme valides."
        ]
      },
      {
        heading: "5. Mise à jour firmware Bluetooth sur PC (B1 · BLE direct, sans appairage Windows)",
        paragraphs: [
          "B1 relie directement le BLE du PC à la puce Bluetooth AC6323A (service 0xAE00 / RCSP) sans passer par le MCU et sans nécessiter d'appairage Windows. Débranchez le câble RS232, déconnectez tout téléphone et maintenez une alimentation stable avant de commencer.",
          "Choix de l'appareil : avec une seule carte, cliquez directement sur la connexion directe Bluetooth. Avec plusieurs cartes NTN à proximité, lancez l'analyse multi-appareils : si un port série est connecté, la liste distingue clairement le Bluetooth de l'appareil connecté au PC des autres Bluetooth NTN.",
          "Firmware et manifeste : choisissez le fichier .ufw (ex. ntn_package.ufw ou *_update.ufw). Vous pouvez importer le fichier .json associé pour vérifier le SHA-256 et valider automatiquement la version cible après redémarrage (les builds locaux avec approved=false signalent que la source reste à confirmer).",
          "Procédure : lancez la mise à jour ; en mode mono-banque, la puce bascule en mode Loader. Cliquez sur l'étape 2 pour sélectionner le Loader et terminer le transfert. Après 100 % et redémarrage, patientez 2 à 3 secondes puis reconnectez pour vérifier la nouvelle version (étape 3) et exporter le rapport."
        ]
      },
      {
        heading: "6. Liaison métier Bluetooth Classique sur PC (B2 · SPP, appairage Windows requis)",
        paragraphs: [
          "B2 utilise le profil Bluetooth Classique SPP (CTRL2). Par sécurité, Web Serial ne peut pas rechercher des appareils Bluetooth Classique non appairés. Avant la première utilisation, ouvrez Paramètres Windows → Bluetooth et appareils → Ajouter un appareil → Bluetooth et appairez le terminal (ex. NTN-Terminal-<IMEI>).",
          "Revenez ensuite dans B2 et cliquez sur Connexion SPP standard. Si aucun appareil compatible n'apparaît ou si le navigateur ne prend pas en charge le filtrage SPP, utilisez le Mode compatibilité : les ports USB filaires (avec VID/PID) sont automatiquement bloqués ; pour un port COM sans type, l'opérateur vérifie le mappage sortant (Outgoing) dans les options Bluetooth Windows avant la poignée de main CTRL2 en lecture seule.",
          "Une fois connecté, les blocs B3 à B8 donnent accès aux fonctions métier équivalentes à l'application mobile : version/état/autodiagnostic MCU, nom et identité Bluetooth, GNSS/UTC, enregistrement NTN et SIM, sauvegarde séquentielle avec relecture, et commandes AT manuelles (MCU / NTN)."
        ]
      },
      {
        heading: "7. Mise à jour MCU et module NTN (série filaire)",
        paragraphs: [
          "La console série filaire permet de mettre à jour le firmware MCU (.hex) et les composants du module NTN (E31, DSP, Boot secondaire, NV).",
          "Pour le module NTN, seuls les éléments cochés sont flashés ; gardez E31 et DSP de la même version. Cocher NV remplace la configuration existante du module. Effectuez d'abord une détection BootROM en lecture seule lors de la première mise en service."
        ]
      },
      {
        heading: "8. Tests sans carte SIM et dépannage",
        paragraphs: [
          "Sans carte SIM, vous pouvez tester la liaison série, les commandes AT MCU/NTN de base, le stockage des paramètres, la mise à jour BLE et la liaison métier SPP. L'enregistrement réseau et l'envoi UDP satellite nécessitent une SIM et un signal valide.",
          "Si le scan BLE ne détecte rien : vérifiez l'alimentation du terminal et qu'aucun téléphone ou autre onglet ne maintient une connexion BLE ; redémarrez l'appareil si besoin.",
          "Si SPP n'affiche aucun appareil : vérifiez que le terminal est bien appairé dans Windows et sans conflit avec le port série filaire ; essayez le mode compatibilité ou Chrome/Edge.",
          "En cas d'ERROR ou de coupure, vérifiez alimentation, câbles, débit et occupation du port, puis exportez les journaux. L'ouverture, la fermeture ou le changement de langue du guide n'envoie aucune donnée."
        ]
      },
      {
        heading: "9. Prérequis et déploiement (Windows / Ubuntu / macOS / Android)",
        paragraphs: [
          "Modes de déploiement : paquet local pour postes bureau, ou déploiement HTTPS statique pour accès distant / mobile.",
          "Windows : dossier recommandé D:\\ntn-console\\ (évitez C:\\Program Files\\). Double-cliquez start.bat (ou start.ps1), Python 3 ou Node.js >= 18 requis.",
          "Ubuntu / Linux (sans Node.js) : dossier recommandé ~/ntn-console/ (évitez /usr/ en lecture seule ; sur Ubuntu Touch placez sous /home/phablet/). Exécutez sudo usermod -aG dialout,bluetooth \"$USER\", puis cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh linux_bt_ble.py && ./start.sh. Diagnostic série : ./diag-unix-serial.sh. Sur Ubuntu Touch, ajoutez --ozone-platform=x11 si besoin.",
          "macOS : dossier recommandé ~/ntn-console/ (hors DMG). Exécutez chmod +x start.sh diag-unix-serial.sh && ./start.sh (xattr -cr ~/ntn-console si bloqué). Préférez /dev/cu.*.",
          "Android : n'utilisez pas file:// ; publiez le paquet statique sur un serveur HTTPS (ex. /var/www/ntn-console/) et ouvrez-le dans Chrome 138+ avec l'autorisation Appareils à proximité. Le port série USB filaire Web Serial natif nécessite Android 17 (SDK 37) (sur Android 14, même avec /dev/ttyUSB0 en 777 et SELinux Permissive, Chrome Web Serial n'expose que Bluetooth SPP ; utilisez l'app Android native pour l'USB filaire). Remarque : après une connexion BLE B1 sur Android 14, le cache d'appairage peut passer de [DUAL] à [LE] et masquer le port SPP B2 ; oubliez puis réappairez le terminal dans les réglages Bluetooth pour rétablir [DUAL], ou installez l'app Android (.apk)."
        ]
      }
    ]
  },

  ru: {
    title: "Руководство пользователя",
    closeLabel: "Закрыть",
    langLabel: "Язык руководства",
    sections: [
      {
        heading: "1. Открытие консоли и требования к браузеру",
        paragraphs: [
          "Запустите start.bat / start.ps1 (Windows) или ./start.sh (macOS / Ubuntu/Linux, порт 18787 по умолчанию с выходом при конфликте). На Android используйте стабильный Chrome (138+) через доверенный HTTPS.",
          "Верхние вкладки переключают «Проводную консоль (RS232)» и «Беспроводную Bluetooth-консоль». Проводной и Bluetooth-режимы взаимоисключающие: перед работой по Bluetooth отключите проводной COM-порт."
        ]
      },
      {
        heading: "2. Проводное подключение и базовая проверка связи",
        paragraphs: [
          "Выберите фактическую скорость порта (фиксированно 8N1, без управления потоком), нажмите «Выбрать и подключить» и укажите COM-порт адаптера USB-RS232. Если порт занят другой программой, сначала закройте её.",
          "Запросите версию прошивки и статус работы (ожидаются данные MCU и OK). В режиме 0 отправьте ATI или AT с окончанием CRLF в терминале для проверки NTN-модуля."
        ]
      },
      {
        heading: "3. Настройка параметров, обслуживание Режима 0 / Режима 1 и самодиагностика",
        paragraphs: [
          "Сначала считайте сохранённые параметры (AT+MCUHOST?, AT+MCUPORT?, AT+MCUMODE?), затем укажите реальный сервер (IPv4 или домен без http://), удалённый UDP-порт (1–65535), локальный порт (0 = авто), APN, DNS, SN, отправку отчётов и упаковку RAW. Убедитесь в ответе OK и проверьте повторным чтением.",
          "Режим 0 — сквозная передача AT-команд на NTN. Режим 1 — упаковка сырых данных RS232 в UDP. Перед настройкой в режиме 1 остановите поток данных, выполните макрос +++, дождитесь подтверждения, измените параметры и выйдите из обслуживания. При невозможности паузы используйте Bluetooth SPP.",
          "Самодиагностика проверяет внешнюю NOR-память, автономное хранилище, загрузку конфигурации, регистрацию NTN и состояние SIM."
        ]
      },
      {
        heading: "4. Имя Bluetooth, идентификация и GNSS",
        paragraphs: [
          "Запросите имя Bluetooth, MAC-адрес и идентификатор модуля; при нескольких устройствах ориентируйтесь на MAC. Ручное имя допускает 1–31 символ ASCII (буквы, цифры, _ или -); DEFERRED означает сохранение с применением после отключения Bluetooth.",
          "Координаты и время UTC поступают от GNSS-приёмника. В помещении или без антенны отсутствие фиксации нормально; нулевые координаты не считаются валидной позицией."
        ]
      },
      {
        heading: "5. Обновление прошивки Bluetooth на ПК (B1 · прямой BLE, без сопряжения в Windows)",
        paragraphs: [
          "Раздел B1 подключается напрямую по BLE компьютера к чипу AC6323A (сервис 0xAE00 / RCSP) в обход MCU и не требует предварительного сопряжения в Windows. Перед обновлением отключите кабель RS232, разорвите связь с телефоном и обеспечьте стабильное питание.",
          "Выбор устройства: при одной плате нажмите прямое подключение Bluetooth. При нескольких терминалах рядом нажмите сканирование для выбора: если подключён проводной COM-порт, список чётко разделяет Bluetooth устройства на порту ПК и остальные NTN-устройства.",
          "Прошивка и манифест: выберите файл .ufw (например, ntn_package.ufw или *_update.ufw). При желании импортируйте парный .json для проверки SHA-256 и автоматической сверки новой версии после перезагрузки (для локальных сборок с approved=false источник помечается как требующий подтверждения).",
          "Процесс: после старта в однобанковом режиме чип переходит в загрузчик (Loader) — нажмите кнопку этапа 2 и выберите Loader для записи. После 100 % и перезагрузки подождите 2–3 секунды, нажмите повторное подключение для проверки новой версии (этап 3) и при необходимости экспортируйте отчёт."
        ]
      },
      {
        heading: "6. Бизнес-подключение Classic Bluetooth на ПК (B2 · SPP, требуется сопряжение в Windows)",
        paragraphs: [
          "Раздел B2 использует Classic Bluetooth SPP (CTRL2). По ограничениям Web Serial браузер не может искать несопряжённые устройства Classic Bluetooth. Перед первым использованием откройте Параметры Windows → Bluetooth и устройства → Добавить устройство → Bluetooth и выполните сопряжение с терминалом (например, NTN-Terminal-<IMEI>).",
          "Затем в B2 нажмите стандартное подключение SPP. Если список пуст или браузер не поддерживает фильтр SPP, используйте режим совместимости: порты с USB VID/PID блокируются автоматически; для COM-порта без типа оператор подтверждает исходящее (Outgoing) сопоставление в параметрах Bluetooth Windows, после чего выполняется рукопожатие CTRL2 только для чтения.",
          "После подключения панели B3–B8 дают те же функции, что и мобильное приложение: версия/статус/самодиагностика MCU, имя и идентификация Bluetooth, GNSS/UTC, регистрация NTN и SIM, последовательная запись параметров с проверкой чтения и ручная отладка AT (MCU / NTN)."
        ]
      },
      {
        heading: "7. Обновление MCU и NTN-модуля (по проводному порту)",
        paragraphs: [
          "В проводной консоли доступно обновление прошивки MCU (.hex) и компонентов NTN-модуля (E31, DSP, вторичный Boot, NV).",
          "Для NTN записываются только отмеченные компоненты; E31 и DSP должны быть из одного релиза, а выбор NV заменяет текущую конфигурацию модуля. При первом подключении рекомендуется начать с проверки BootROM (только чтение)."
        ]
      },
      {
        heading: "8. Проверка без SIM-карты и устранение неполадок",
        paragraphs: [
          "Без SIM-карты можно проверить проводную связь, локальные AT-команды MCU/NTN, сохранение параметров, BLE-обновление Bluetooth и бизнес-связь SPP. Регистрация в сети и спутниковый UDP требуют SIM и сигнал.",
          "Если BLE не находит устройство: убедитесь, что питание включено и BLE не занят телефоном или другой вкладкой браузера; при необходимости перезагрузите терминал по питанию.",
          "Если SPP не видит устройство: проверьте, что терминал сопряжён в Windows и нет конфликта с проводным портом; попробуйте режим совместимости или Chrome/Edge.",
          "При ERROR или разрыве связи проверьте питание, кабели, скорость и занятость порта, затем экспортируйте журнал. Открытие, закрытие или смена языка руководства не отправляет никаких данных."
        ]
      },
      {
        heading: "9. Условия и порядок развёртывания (Windows / Ubuntu / macOS / Android)",
        paragraphs: [
          "Режимы: локальный пакет для ПК либо статическая публикация HTTPS для мобильного/удалённого доступа.",
          "Windows: рекомендуемый каталог D:\\ntn-console\\ (не C:\\Program Files\\). Запустите start.bat (или start.ps1); нужен Python 3 или Node.js >= 18.",
          "Ubuntu / Linux (Node.js НЕ нужен): рекомендуемый каталог ~/ntn-console/ (избегайте /usr/; на Ubuntu Touch — внутри /home/phablet/). Добавьте пользователя в группы dialout и bluetooth, затем cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh linux_bt_ble.py && ./start.sh. Диагностика: ./diag-unix-serial.sh. На Ubuntu Touch используйте --ozone-platform=x11 при зависании окон.",
          "macOS: рекомендуемый каталог ~/ntn-console/ (не из DMG). Выполните chmod +x start.sh diag-unix-serial.sh && ./start.sh (при блокировке — xattr -cr ~/ntn-console). Выбирайте /dev/cu.*.",
          "Android: НЕ открывайте через file://; разместите статический пакет на HTTPS-сервере (напр. /var/www/ntn-console/) для Chrome 138+ с разрешением «Устройства поблизости». Нативный проводной USB Web Serial требует Android 17 (SDK 37) (на Android 14 даже при /dev/ttyUSB0 с правами 777 и SELinux Permissive Chrome Web Serial видит только Classic Bluetooth SPP; для проводного USB используйте нативное приложение Android). Примечание: на Android 14 после подключения B1 BLE тип сопряжения может смениться с [DUAL] на [LE], из-за чего B2 SPP не видит устройство; удалите и заново сопрягите терминал в настройках Bluetooth для возврата [DUAL], либо установите приложение Android (.apk)."
        ]
      }
    ]
  },

  es: {
    title: "Guía de usuario",
    closeLabel: "Cerrar guía",
    langLabel: "Idioma de la guía",
    sections: [
      {
        heading: "1. Apertura de la consola y requisitos del navegador",
        paragraphs: [
          "Ejecute start.bat / start.ps1 (Windows) o ./start.sh (macOS / Ubuntu/Linux, puerto 18787 por defecto con salida limpia si está ocupado). En Android, use Chrome estable (138+) mediante un sitio HTTPS de confianza.",
          "Las pestañas superiores permiten cambiar entre la Consola Serie por Cable y la Consola Bluetooth Inalámbrica. Ambas son mutuamente excluyentes: desconecte el puerto serie antes de usar Bluetooth."
        ]
      },
      {
        heading: "2. Conexión serie por cable y verificación básica",
        paragraphs: [
          "Seleccione la velocidad en baudios real del terminal (8N1 fijo, sin control de flujo), pulse Seleccionar y conectar y elija el puerto COM USB-RS232. Cierre otras herramientas serie si el puerto está ocupado.",
          "Consulte primero Versión de firmware y Estado de ejecución (se espera respuesta del MCU y OK). En Modo 0, envíe ATI o AT con CRLF en el terminal serie para comprobar el módulo NTN."
        ]
      },
      {
        heading: "3. Configuración, mantenimiento Modo 0 / Modo 1 y autodiagnóstico",
        paragraphs: [
          "Lea primero los parámetros guardados (AT+MCUHOST?, AT+MCUPORT?, AT+MCUMODE?) y luego introduzca el servidor real (IPv4 o dominio sin http://), puerto UDP remoto (1–65535), puerto local (0 = automático), APN, DNS, SN, reporte de activos y empaquetado RAW. Confirme cada escritura con OK y una lectura posterior.",
          "El Modo 0 reenvía comandos AT RS232 al módulo NTN. El Modo 1 empaqueta datos RS232 sin procesar para UDP. Antes de configurar el Modo 1, detenga el flujo continuo, ejecute la macro +++ y espere confirmación; al terminar, salga de mantenimiento. Si no puede pausar el tráfico serie, use Bluetooth SPP.",
          "Ejecute el autodiagnóstico para revisar la memoria NOR externa, el almacenamiento sin conexión, la configuración cargada, el registro NTN y el estado de la SIM."
        ]
      },
      {
        heading: "4. Nombre Bluetooth, identidad y ubicación GNSS",
        paragraphs: [
          "Consulte el nombre Bluetooth, la dirección MAC y la identidad del módulo; identifique siempre cada equipo por su MAC. El nombre manual admite 1–31 caracteres ASCII (letras, dígitos, _ o -); DEFERRED indica guardado y aplicado tras desconectar Bluetooth.",
          "La ubicación y la hora UTC provienen del módulo GNSS. En interiores o sin antena es normal no tener señal; no trate coordenadas cero como una ubicación válida."
        ]
      },
      {
        heading: "5. Actualización de firmware Bluetooth en PC (B1 · BLE directo, sin emparejar en Windows)",
        paragraphs: [
          "B1 conecta directamente el BLE del PC al chip Bluetooth AC6323A (servicio 0xAE00 / RCSP) sin pasar por el MCU y sin requerir emparejamiento previo en Windows. Desconecte el cable RS232 y el Bluetooth del teléfono, y mantenga alimentación estable.",
          "Selección de dispositivo: con un solo equipo, use la conexión directa Bluetooth. Con varios equipos NTN cerca, use el escaneo multidispositivo: si hay un puerto serie conectado, la lista distingue claramente el Bluetooth del equipo conectado al PC frente a Otros Bluetooth NTN.",
          "Firmware y manifiesto: seleccione el paquete .ufw (p. ej. ntn_package.ufw o *_update.ufw). Opcionalmente importe el archivo .json para verificar SHA-256 y validar automáticamente la versión tras reiniciar (las compilaciones locales con approved=false indican que el origen queda pendiente de confirmación).",
          "Flujo de actualización: al iniciar en modo de banco único, el chip entra en el cargador (Loader); siga el aviso del paso 2 para seleccionar el Loader y completar el envío. Al llegar al 100 % y reiniciarse, espere 2–3 segundos y reconecte para verificar la nueva versión (paso 3) y exportar el registro."
        ]
      },
      {
        heading: "6. Enlace de negocio Bluetooth Clásico en PC (B2 · SPP, requiere emparejamiento en Windows)",
        paragraphs: [
          "B2 utiliza Bluetooth Clásico SPP (CTRL2). Por seguridad de Web Serial, el navegador no puede buscar dispositivos Bluetooth Clásico sin emparejar. Antes del primer uso, abra Configuración de Windows → Bluetooth y dispositivos → Agregar dispositivo → Bluetooth y empareje el terminal (p. ej. NTN-Terminal-<IMEI>).",
          "Luego vuelva a B2 y pulse Conexión SPP estándar. Si aparece 'No se encontraron dispositivos compatibles' o el navegador no soporta el filtro SPP, use el Modo compatible: los puertos USB con VID/PID se bloquean automáticamente; para puertos COM sin tipo, el operador confirma la asignación saliente (Outgoing) en Más opciones de Bluetooth de Windows antes del saludo CTRL2 de solo lectura.",
          "Una vez conectado, los paneles B3–B8 ofrecen las mismas funciones que la app móvil: versión/estado/autodiagnóstico del MCU, nombre e identidad Bluetooth, GNSS/UTC, registro NTN y SIM, guardado secuencial con verificación por lectura y depuración AT manual (MCU / NTN)."
        ]
      },
      {
        heading: "7. Actualización de MCU y módulo NTN (serie por cable)",
        paragraphs: [
          "En la Consola Serie por Cable puede actualizar el firmware del MCU (.hex) y los componentes del módulo NTN (E31, DSP, Boot secundario y NV).",
          "En las actualizaciones NTN solo se graban los elementos marcados; mantenga E31 y DSP de la misma versión y recuerde que marcar NV reemplaza la configuración actual del módulo. Ejecute primero la comprobación de solo lectura de BootROM."
        ]
      },
      {
        heading: "8. Pruebas sin SIM y resolución de problemas",
        paragraphs: [
          "Sin tarjeta SIM puede probar conexión serie, comandos AT básicos de MCU/NTN, guardado de parámetros, actualización BLE y enlace de negocio SPP. El registro en red y el envío UDP satelital requieren SIM y señal.",
          "Si el escaneo BLE no detecta el terminal: verifique que esté encendido y que ningún teléfono ni otra pestaña mantenga una conexión BLE; reinicie la alimentación si hace falta.",
          "Si SPP no muestra dispositivos: verifique que el terminal esté emparejado en Windows y no haya conflicto con el puerto serie; pruebe el modo compatible o Chrome/Edge.",
          "Ante ERROR o desconexión, revise alimentación, cables, baudios y ocupación del puerto, y exporte el registro. Abrir, cerrar o cambiar el idioma de esta guía no envía ningún dato."
        ]
      },
      {
        heading: "9. Requisitos y despliegue (Windows / Ubuntu / macOS / Android)",
        paragraphs: [
          "Modos: paquete local para escritorio o despliegue HTTPS estático para acceso remoto y móvil.",
          "Windows: ruta recomendada D:\\ntn-console\\ (evite C:\\Program Files\\). Haga doble clic en start.bat (o start.ps1); requiere Python 3 o Node.js >= 18.",
          "Ubuntu / Linux (sin Node.js): ruta recomendada ~/ntn-console/ (evite /usr/; en Ubuntu Touch use /home/phablet/). Añada el usuario a dialout y bluetooth y ejecute cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh linux_bt_ble.py && ./start.sh. Diagnóstico: ./diag-unix-serial.sh. En Ubuntu Touch use --ozone-platform=x11 si hace falta.",
          "macOS: ruta recomendada ~/ntn-console/ (no desde DMG). Ejecute chmod +x start.sh diag-unix-serial.sh && ./start.sh (xattr -cr ~/ntn-console si Gatekeeper avisa). Use /dev/cu.*.",
          "Android: NO abra con file://; publique el paquete estático bajo un servidor HTTPS (p. ej. /var/www/ntn-console/) para Chrome 138+ con permiso Dispositivos cercanos. El puerto serie USB por cable nativo en Web Serial requiere Android 17 (SDK 37) (en Android 14, incluso con /dev/ttyUSB0 en 777 y SELinux Permissive, Chrome Web Serial solo expone Bluetooth SPP; use la app Android nativa para serie USB). Nota: en Android 14, conectar B1 BLE puede degradar el vínculo guardado de [DUAL] a [LE] y ocultar el terminal en B2 SPP; olvide y vuelva a emparejarlo en Ajustes de Bluetooth para restaurar [DUAL], o instale la app Android (.apk)."
        ]
      }
    ]
  },

  ar: {
    title: "دليل الاستخدام",
    closeLabel: "إغلاق الدليل",
    langLabel: "لغة الدليل",
    sections: [
      {
        heading: "1. فتح الصفحة ومتطلبات المتصفح",
        paragraphs: [
          "شغّل start.bat / start.ps1 على Windows أو ./start.sh على macOS وUbuntu/Linux (المنفذ المحلي 18787 افتراضياً مع إيقاف آمن عند التعارض). على Android استخدم Chrome المستقر (138+) عبر HTTPS موثوق.",
          "يمكن التبديل من الأعلى بين «وحدة المنفذ التسلسلي السلكي» و«وحدة التحكم اللاسلكي عبر البلوتوث». لا يمكن استخدام الاتصال السلكي والبلوتوث في الوقت نفسه؛ افصل المنفذ السلكي قبل استخدام البلوتوث."
        ]
      },
      {
        heading: "2. الاتصال التسلسلي السلكي والتحقق الأساسي",
        paragraphs: [
          "اختر سرعة البود الفعلية للجهاز (8N1 بدون تحكم بالتدفق)، ثم اضغط «تحديد واتصال» واختر منفذ COM الخاص بمحول USB-RS232. أغلق أي برنامج آخر يستخدم المنفذ إذا كان مشغولاً.",
          "استعلم أولاً عن إصدار البرنامج الثابت وحالة التشغيل للتحقق من استجابة MCU ورسالة OK. في الوضع 0 أرسل ATI أو AT مع CRLF للتحقق من وحدة NTN."
        ]
      },
      {
        heading: "3. ضبط الإعدادات وصيانة الوضع 0 / الوضع 1 والفحص الذاتي",
        paragraphs: [
          "اقرأ الإعدادات المحفوظة أولاً (AT+MCUHOST? وAT+MCUPORT? وAT+MCUMODE?)، ثم أدخل الخادم الفعلي (IPv4 أو نطاق بدون http://) ومنفذ UDP البعيد (1–65535) والمنفذ المحلي (0 = تلقائي) وAPN وDNS والرقم التسلسلي SN وتقارير الأصول وتجزئة RAW. تحقق دائماً من رد OK وأعد القراءة للتأكيد.",
          "الوضع 0 يمرر أوامر AT إلى وحدة NTN، والوضع 1 يجمع بيانات RS232 الخام لإرسالها عبر UDP. قبل التعديل في الوضع 1 أوقف الإدخال المستمر وشغّل ماكرو الصيانة +++ وانتظر التأكيد، ثم اخرج من الصيانة عند الانتهاء. إذا تعذر إيقاف التدفق التسلسلي، استخدم اتصال بلوتوث SPP.",
          "استخدم الفحص الذاتي للتحقق من ذاكرة NOR الخارجية والتخزين المحلي وتحميل الإعدادات وتسجيل NTN وحالة شريحة SIM."
        ]
      },
      {
        heading: "4. اسم البلوتوث وهوية الجهاز وتحديد الموقع GNSS",
        paragraphs: [
          "استعلم عن اسم البلوتوث وعنوان MAC وهوية الوحدة، وميّز بين الأجهزة دائماً عبر عنوان MAC. يقبل الاسم اليدوي من 1 إلى 31 حرفاً (أحرف إنجليزية وأرقام و_ أو -)، وتعني DEFERRED أن الاسم محفوظ وسيُطبق بعد قطع اتصال البلوتوث.",
          "تأتي بيانات الموقع ووقت UTC من وحدة GNSS؛ عدم وجود إشارة داخل المباني أو بدون هوائي أمر طبيعي، ولا تُعد الإحداثيات الصفرية موقعاً صالحاً."
        ]
      },
      {
        heading: "5. تحديث برنامج البلوتوث عبر الكمبيوتر (B1 · BLE مباشر بدون اقتران في ويندوز)",
        paragraphs: [
          "يتصل القسم B1 مباشرة عبر BLE في الكمبيوتر بشريحة البلوتوث AC6323A (الخدمة 0xAE00 / RCSP) دون المرور عبر MCU ودون الحاجة إلى اقتران مسبق في نظام ويندوز. قبل التحديث افصل كابل RS232 واقطع اتصال البلوتوث بالهاتف وحافظ على ثبات الطاقة.",
          "اختيار الجهاز: عند وجود جهاز واحد اضغط الاتصال المباشر بالبلوتوث. وعند وجود عدة أجهزة NTN قريبة اضغط المسح والتمييز أولاً؛ وإذا كان المنفذ التسلسلي متصلاً فستعرض القائمة بوضوح جهاز البلوتوث المتصل بالكمبيوتر منفصلاً عن أجهزة NTN الأخرى.",
          "ملف التحديث والبيان: اختر ملف .ufw (مثل ntn_package.ufw أو *_update.ufw)، ويمكن اختيارياً استيراد ملف .json المرافق للتحقق من بصمة SHA-256 ومطابقة الإصدار الجديد تلقائياً بعد إعادة التشغيل (الإصدارات المحلية ذات approved=false تُوسم بأن مصدرها بانتظار التأكيد).",
          "خطوات التحديث: بعد البدء في وضع النسخة الواحدة تنتقل الشريحة إلى محمّل الاستعادة (Loader)؛ اضغط زر المرحلة 2 لاختيار Loader وإكمال الإرسال. بعد الوصول إلى 100% وإعادة التشغيل، انتظر 2–3 ثوانٍ ثم أعد الاتصال للتحقق من الإصدار الجديد (المرحلة 3) وتصدير سجل التحقق."
        ]
      },
      {
        heading: "6. اتصال الأعمال عبر البلوتوث الكلاسيكي (B2 · SPP، يتطلب الاقتران في ويندوز أولاً)",
        paragraphs: [
          "يستخدم القسم B2 بروتوكول البلوتوث الكلاسيكي SPP (CTRL2). وبسبب قيود Web Serial لا يستطيع المتصفح البحث عن أجهزة بلوتوث كلاسيكي غير مقترنة. قبل أول استخدام افتح إعدادات ويندوز ← البلوتوث والأجهزة ← إضافة جهاز ← بلوتوث، وأكمل اقتران الطرفية (مثل NTN-Terminal-<IMEI>).",
          "بعد الاقتران ارجع إلى B2 واضغط اتصال SPP القياسي. إذا ظهرت رسالة عدم وجود أجهزة متوافقة أو لم يدعم المتصفح تصفية SPP، استخدم وضع التوافق: تُحظر منافذ USB التي تحمل معرّف VID/PID تلقائياً؛ وبالنسبة لمنافذ COM غير المصنفة يتحقق المشغّل يدوياً من تعيين المنفذ الصادر (Outgoing) في خيارات البلوتوث الإضافية بويندوز قبل تنفيذ مصافحة CTRL2 للقراءة فقط.",
          "بعد نجاح الاتصال توفر اللوحات B3–B8 نفس وظائف تطبيق الهاتف: إصدار MCU وحالته والفحص الذاتي، إدارة اسم وهوية البلوتوث، استعلام GNSS وUTC، حالة تسجيل NTN وSIM، حفظ الإعدادات بالتسلسل مع التحقق بالقراءة، وأوامر AT اليدوية لكل من MCU وNTN."
        ]
      },
      {
        heading: "7. تحديث MCU ووحدة NTN (عبر المنفذ السلكي)",
        paragraphs: [
          "من خلال وحدة المنفذ السلكي يمكن تحديث برنامج MCU (ملفات .hex) ومكونات وحدة NTN (E31 وDSP وBoot الثانوي وNV).",
          "عند تحديث وحدة NTN تُكتب المكونات المحددة فقط؛ حافظ على توافق إصدار E31 وDSP معاً، وانتبه إلى أن تحديد NV يستبدل الإعدادات الحالية للوحدة. يُنصح بتشغيل فحص BootROM للقراءة فقط أولاً."
        ]
      },
      {
        heading: "8. الاختبار بدون شريحة SIM واستكشاف الأخطاء",
        paragraphs: [
          "بدون شريحة SIM يمكن اختبار الاتصال السلكي وأوامر AT الأساسية وحفظ الإعدادات وتحديث بلوتوث BLE واتصال الأعمال SPP، بينما يتطلب تسجيل الشبكة وإرسال UDP الفضائي وجود شريحة SIM وإشارة صالحة.",
          "إذا لم يجد مسح BLE الجهاز: تأكد من تشغيل الطاقة وعدم اتصال هاتف أو تبويب متصفح آخر بالطرفية عبر BLE، وأعد تشغيل الطاقة عند الحاجة.",
          "إذا لم يظهر الجهاز في نافذة SPP: تأكد من إتمام الاقتران في إعدادات ويندوز وعدم وجود تعارض مع المنفذ السلكي، وجرّب وضع التوافق أو Chrome / Edge.",
          "عند ظهور ERROR أو انقطاع الاتصال تحقق من الطاقة والكابلات وسرعة البود وانشغال المنفذ ثم صدّر السجل. فتح الدليل أو إغلاقه أو تغيير لغته لا يرسل أي بيانات عبر المنفذ أو البلوتوث."
        ]
      },
      {
        heading: "9. متطلبات وخطوات النشر (Windows / Ubuntu / macOS / Android)",
        paragraphs: [
          "أوضاع النشر: الحزمة المحلية لأجهزة سطح المكتب أو النشر الثابت عبر HTTPS للوصول عن بُعد والهاتف.",
          "Windows: المسار الموصى به D:\\ntn-console\\ (تجنّب C:\\Program Files\\). شغّل start.bat أو start.ps1 (يتطلب Python 3 أو Node.js >= 18).",
          "Ubuntu / Linux (بدون Node.js): المسار الموصى به ~/ntn-console/ (تجنّب /usr/؛ وعلى Ubuntu Touch ضعه تحت /home/phablet/). أضف المستخدم إلى dialout وbluetooth ثم نفّذ cd ~/ntn-console && chmod +x start.sh diag-unix-serial.sh linux_bt_ble.py && ./start.sh. للفحص السلكي: ./diag-unix-serial.sh. على Ubuntu Touch أضف --ozone-platform=x11 عند الحاجة.",
          "macOS: المسار الموصى به ~/ntn-console/ (خارج DMG). نفّذ chmod +x start.sh diag-unix-serial.sh && ./start.sh (وxattr -cr ~/ntn-console عند تحذير الأمان). فضّل /dev/cu.*.",
          "Android: لا تفتح الملفات عبر file://؛ انشر الحزمة الثابتة على خادم HTTPS (مثل /var/www/ntn-console/) وافتحها بمتصفح Chrome 138+ مع إذن الأجهزة القريبة. يتطلب المنفذ التسلسلي السلكي USB عبر Web Serial الأصلي نظام Android 17 (SDK 37) (على Android 14 حتى مع وجود /dev/ttyUSB0 بصلاحية 777 ووضع SELinux Permissive، لا يعرض Chrome Web Serial إلا بلوتوث SPP؛ استخدم تطبيق Android الأصلي للمنفذ السلكي). ملاحظة: على Android 14 قد يؤدي اتصال B1 BLE إلى خفض حالة الإقران المخزنة من [DUAL] إلى [LE] فلا يظهر الجهاز في B2 SPP؛ ألغِ الإقران وأعده من إعدادات البلوتوث لاستعادة [DUAL]، أو ثبّت تطبيق Android (.apk)."
        ]
      }
    ]
  }
};

export function normalizeGuideLang(raw) {
  const token = String(raw ?? "").trim().toLowerCase();
  if (!token) return "";
  const primary = token.split(/[-_]/)[0];
  return SUPPORTED_CODE_SET.has(primary) ? primary : "";
}

export function detectBrowserGuideLanguage(nav = typeof navigator !== "undefined" ? navigator : null) {
  const candidates = [];
  if (Array.isArray(nav?.languages)) {
    candidates.push(...nav.languages);
  }
  if (nav?.language) {
    candidates.push(nav.language);
  }
  for (const item of candidates) {
    const matched = normalizeGuideLang(item);
    if (matched) return matched;
  }
  return "en";
}

let extraGuideSectionsProvider = null;

export function registerExtraGuideSections(provider) {
  extraGuideSectionsProvider = typeof provider === "function" ? provider : null;
}

export function renderUserGuide(doc, langCode) {
  const code = normalizeGuideLang(langCode) || "zh";
  const content = USER_GUIDE_CONTENT[code] ?? USER_GUIDE_CONTENT.zh;
  const meta = LANG_META_MAP.get(code) ?? LANG_META_MAP.get("zh");
  const extraSections = Array.isArray(extraGuideSectionsProvider?.(code))
    ? extraGuideSectionsProvider(code)
    : [];
  const allSections = [...content.sections, ...extraSections];

  const dialog = doc?.getElementById?.("userGuideDialog");
  const titleEl = doc?.getElementById?.("userGuideTitle");
  const closeEl = doc?.getElementById?.("userGuideClose");
  const langLabelEl = doc?.getElementById?.("userGuideLangLabel");
  const selectEl = doc?.getElementById?.("userGuideLangSelect");
  const bodyEl = doc?.getElementById?.("userGuideContent") ?? dialog?.querySelector?.(".guide-content");

  if (dialog) {
    dialog.lang = meta.htmlLang;
    dialog.dir = meta.dir;
  }
  if (titleEl) titleEl.textContent = content.title;
  if (closeEl) closeEl.textContent = content.closeLabel;
  if (langLabelEl) langLabelEl.textContent = content.langLabel;
  if (selectEl) selectEl.value = code;

  if (bodyEl) {
    if (typeof doc?.createElement === "function" && typeof bodyEl.replaceChildren === "function") {
      const nodes = [];
      for (const sec of allSections) {
        const h3 = doc.createElement("h3");
        h3.textContent = sec.heading;
        nodes.push(h3);
        for (const text of sec.paragraphs) {
          const p = doc.createElement("p");
          p.textContent = text;
          nodes.push(p);
        }
      }
      bodyEl.replaceChildren(...nodes);
    } else {
      bodyEl.innerHTML = allSections.map(sec => (
        `<h3>${escapeHtml(sec.heading)}</h3>` +
        sec.paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join("")
      )).join("");
    }
  }
  return code;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function initUserGuide({
  doc = typeof document !== "undefined" ? document : null,
  nav = typeof navigator !== "undefined" ? navigator : null,
  storage = typeof localStorage !== "undefined" ? localStorage : null
} = {}) {
  const saved = normalizeGuideLang(storage?.getItem?.(GUIDE_STORAGE_KEY));
  let currentLang = saved || detectBrowserGuideLanguage(nav);
  const selectEl = doc?.getElementById?.("userGuideLangSelect");

  if (selectEl) {
    selectEl.addEventListener("change", () => {
      const next = normalizeGuideLang(selectEl.value) || detectBrowserGuideLanguage(nav);
      currentLang = renderUserGuide(doc, next);
      storage?.setItem?.(GUIDE_STORAGE_KEY, currentLang);
    });
  }

  const openBtn = doc?.getElementById?.("userGuideButton");
  if (openBtn && typeof openBtn.addEventListener === "function") {
    openBtn.addEventListener("click", () => {
      currentLang = renderUserGuide(doc, currentLang);
    });
  }

  currentLang = renderUserGuide(doc, currentLang);
  return {
    getLanguage: () => currentLang,
    setLanguage(nextLang, { persist = false } = {}) {
      const normalized = normalizeGuideLang(nextLang);
      if (!normalized) return currentLang;
      currentLang = renderUserGuide(doc, normalized);
      if (persist) {
        storage?.setItem?.(GUIDE_STORAGE_KEY, currentLang);
      }
      return currentLang;
    }
  };
}

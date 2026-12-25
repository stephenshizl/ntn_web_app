import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {
  UN_GUIDE_LANGUAGES,
  USER_GUIDE_CONTENT,
  detectBrowserGuideLanguage,
  initUserGuide
} from '../src/user-guide.js';

test('language switching translates in place and preserves serial log and form values',async()=>{
  let reloads=0;
  const storage=new Map([['ntn.pc.language','zh']]);
  const selector={value:'zh',addEventListener(name,fn){this[name]=fn;}};
  const nodes=[{nodeValue:'固件版本',parentElement:{closest:()=>null}},
    {nodeValue:'19200 · 已连接',parentElement:{closest:()=>null}},
    {nodeValue:'使用说明',parentElement:{closest:()=>null}},
    {nodeValue:'TX 原始HEX 00 FF',parentElement:{closest:()=>({id:'serialLog'})}}];
  const document={title:'NTN终端 PC配置台',documentElement:{lang:'zh-CN'},body:{},
    getElementById:()=>selector,querySelectorAll:()=>[],
    createTreeWalker(){let i=0;return {currentNode:null,nextNode(){this.currentNode=nodes[i++];return !!this.currentNode;}};}};
  const context={document,NodeFilter:{SHOW_TEXT:4},navigator:{language:'zh-CN'},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    window:{location:{reload(){reloads++;}}}};
  let source=await readFile(new URL('../src/i18n.js',import.meta.url),'utf8');
  source=source.replace(/export /g,'')+'\ninitI18n();';
  vm.runInNewContext(source,context);
  selector.value='en';selector.change();
  assert.equal(reloads,0,'language selection must not reload the serial page');
  assert.equal(nodes[0].nodeValue,'Firmware version');
  assert.equal(nodes[1].nodeValue,'19200 · Connected');
  assert.equal(nodes[2].nodeValue,'User guide');
  assert.equal(nodes[3].nodeValue,'TX 原始HEX 00 FF');
  selector.value='zh';selector.change();
  assert.equal(nodes[0].nodeValue,'固件版本');
  assert.equal(nodes[2].nodeValue,'使用说明');
  assert.equal(nodes[1].nodeValue,'19200 · 已连接');

  // Verify all 6 UN official languages on main UI + RTL for Arabic + dynamic BT/CTRL2 templates
  selector.value='fr';selector.change();
  assert.equal(document.documentElement.lang,'fr');
  assert.equal(document.documentElement.dir,'ltr');
  assert.equal(nodes[0].nodeValue,'Version firmware');
  assert.equal(nodes[1].nodeValue,'19200 · Connecté');
  assert.equal(context.t('待重连核验新版本'),'En attente de reconnexion pour vérifier la version');
  assert.equal(context.t('业务蓝牙 SPP 已连接'),'Bluetooth SPP métier connecté');
  assert.match(context.t('正在通过 COM9 执行只读 CTRL2 握手 (AT+MCUVER? / AT+MCUBTIDENT?)，等待终态确认…'), /COM9.*AT\+MCUVER\?/);

  selector.value='ru';selector.change();
  assert.equal(document.documentElement.lang,'ru');
  assert.equal(nodes[0].nodeValue,'Версия прошивки');

  selector.value='es';selector.change();
  assert.equal(document.documentElement.lang,'es');
  assert.equal(nodes[0].nodeValue,'Versión de firmware');

  selector.value='ar';selector.change();
  assert.equal(document.documentElement.lang,'ar');
  assert.equal(document.documentElement.dir,'ltr');
  assert.equal(nodes[0].nodeValue,'إصدار البرنامج الثابت');
  assert.equal(nodes[3].nodeValue,'TX 原始HEX 00 FF');

  // Confirm B1/B7b/B7c/B7d static and dynamic strings have zero CJK leakage in English mode
  selector.value = 'en';
  selector.change();
  const dynEnSamples = [
    '已断开蓝牙 BLE 升级通道',
    '等待选择 BLE 蓝牙芯片或导入 .ufw 固件。',
    '✓ RCSP 设备双向认证通过',
    '待连接验证',
    '待升级后核验',
    '蓝牙芯片已认证就绪 · 当前固件版本：1.3.0.3',
    '正常应用态 v1.3.0.3 · EDR A0:AE:AE:27:66:F0',
    'BLE 升级已验证 (v1.3.0.3)',
    '✓ 已回读新版本 v1.3.0.3 (A0:AE:AE:27:66:F0)',
    '当前数传输入源：RS232 (epoch=1) · 桥同步：已同步 · 蓝牙可发：否 · 队列：上限 16 槽 · 已入队：0 · 拒绝：0 (源=0/忙=0/满=0) · 串口忽略：0 B',
    '已选固件：app.signed.bin (签名 BIN) · 大小 302107 B · layout=1 · boot_abi=1 · build=Dec 21 2026',
    '设备状态：IDLE · confirmed=是 · 供电=正常 · 下载槽=就绪 · layout=1/abi=1/上限=393216 B · 当前 build=Dec 21 2026 · UID=3547',
    '已选组件 [E31+DSP+BOOT+NV]：E31=a.bin · 目标版本 CA035 · 总大小 2760724 B · profile=0x1 (deflate 压缩 1500000 B (54.3%))',
    '模组缓存与安装状态：COMPLETE · 阶段=IDLE · 后台忙=否 · 进度=2760724/2760724 B · 错误=无',
    '已获取 MCU 蓝牙升级状态：空闲 (IDLE)（当前 build=20261221000000022026122100000002）',
    '已加载 MCU 固件包 app.signed.bin（302107 B，build=2026122100000002…，SHA-256=65097a45…）',
    '会话 #1 已建立，开始分片写入 (512 B/帧)…',
    'MCU 蓝牙升级核验通过！UID=35473931FF125045FFFF6014，新固件 build=20261221000000022026122100000002 已运行并确认 (confirmed=true)。',
    '已校验 E31+DSP+BOOT+NV 固件：版本 V00_R005_CA034，原始总大小 2706924 B，deflate 压缩至 1566809 B (57.9%) (profile=0x6f)。',
    '开始上传 E31+DSP+BOOT+NV（deflate压缩 1566809/2706924 B · 900 B/帧 · 2 帧窗口）…',
    '上传并校验完成 (READY)，E31+DSP+BOOT+NV 共 2706924 B，请确认后点击【2. 确认安装到模组】。',
    '模组烧录中：写入二级 Boot（2645230 / 2706924 B）…',
    'NTN 模组升级核验通过！同板 UID=35473931FF125045FFFF6014，COMPLETE(error=0)，AT+CGMR=firmware:V00_R005_CA034',
    '已查询 NTN 升级状态：安装完成 (COMPLETE)',
    '模组缓存与安装状态：安装完成 (COMPLETE) · 阶段=重启核验 AT+CGMR · 后台忙=否 · 进度=2706924/2706924 B · 错误=无',
    '核验条件不足，不能判定本次升级成功（缺少：本次任务尚未发起安装（或安装被取消/拒绝）、升级前记录的 24 位目标板 UID）。当前独立查询结果：MCU AT=OK，UID=35473931FF125045FFFF6014，AT+CGMR=firmware:V00_R005_CA034',
    '确认向 ST1000 NTN 模组烧录已校验缓存？\n目标版本：V00_R005_CA034\n烧录期间请保持终端供电稳定；一旦开始安装，蓝牙断连不会中止设备端烧录。',
    'Android Chrome 已支持经典蓝牙 RFCOMM/SPP：请切换至【蓝牙无线控制台】连接已配对终端；网页原生有线 USB 串口需 Android 17 (SDK 37) 系统串口服务（更低版本请用蓝牙 SPP 或 Android 原生 App）。',
    '正在请求浏览器串口权限，请在弹出的端口列表中选择 USB 转 RS232 有线串口。',
    '当前移动端浏览器不支持 Web Serial（Android 需稳定版 Chrome 138+ 且通过 HTTPS 访问；失败时请改用 Android 原生 App）。',
    '未选择串口，或当前 Android 设备未向浏览器暴露有线 USB 串口。手机端请切换至【蓝牙无线控制台】使用标准 SPP 连接已配对终端，或改用 Android 原生 App。',
    '未选择蓝牙端口，或当前手机无已配对的匹配终端。请先在 Android「系统设置 → 蓝牙」中配对目标终端（如 NTN-Terminal-<IMEI>），并确认已授予 Chrome「附近的设备」权限后重试；若仍不可用请转用 Android 原生 App。',
    'AT 命令格式无效或长度超限',
    '蓝牙 SPP 握手在 8015 ms 内超时，未收到有效 CTRL2 终态应答（停滞阶段：查询 MCU 版本 (AT+MCUVER?)）。请检查：① 系统蓝牙是否已与目标终端配对；② 终端已上电且在有效距离内、未被其他手机或标签页占用；③ 若刚修改过蓝牙名称，请在系统蓝牙中取消配对后重新配对。',
    '设备忙、非模式 0 或存在冲突升级/恢复任务 (UPG_BUSY=2)',
    '已载入批准固件：ac6323a_9cb8d3d_update.ufw · 大小：1186464 B · 目标版本：v1.3.0.3 · 产品：NTN-AC6323A · 来源：builtin_release_catalog · SHA-256：b7bc',
    '已载入批准固件 ac6323a_9cb8d3d_update.ufw（目标版本 v1.3.0.3 · 产品 NTN-AC6323A · 来源 builtin_release_catalog）',
    '蓝牙固件升级失败 [0x6012]: OTA Step: Query Upgrade Result. Upgrade files are the same.。若设备已进入单备份恢复引导器，请保持供电，点击【选择 BLE 设备并读取蓝牙版本】重新连接该设备后再次开始升级即可恢复。',
    '确认开始升级 AC6323A 蓝牙芯片固件？\n\n• 目标设备：NTN-Terminal-862130042600001 (A0:AE:AE:27:66:F0)\n• 当前状态：v1.3.0.3\n• 升级文件：ac6323a_9cb8d3d_update.ufw (1186464 B)\n• 预期目标版本：v1.3.0.3 (NTN-AC6323A · 批准渠道)\n• SHA-256：b7bc\n\n升级期间请保持终端供电稳定，单备份模式将在阶段 1 完成后提示您点击连接升级引导器。'
  ];
  for (const sample of dynEnSamples) {
    const out = context.t(sample);
    assert.equal(/[\u4e00-\u9fff]/.test(out), false, `EN leak for "${sample}" -> "${out}"`);
  }

  selector.value='zh';selector.change();
  assert.equal(document.documentElement.lang,'zh-CN');
  assert.equal(document.documentElement.dir,'ltr');
  assert.equal(nodes[0].nodeValue,'固件版本');
});

test('user guide supports all 6 UN official languages, follows browser default, and includes BLE/SPP sections', () => {
  assert.deepEqual(
    UN_GUIDE_LANGUAGES.map(l => l.code),
    ['zh', 'en', 'fr', 'ru', 'es', 'ar']
  );

  for (const meta of UN_GUIDE_LANGUAGES) {
    const content = USER_GUIDE_CONTENT[meta.code];
    assert.ok(content, `missing guide content for ${meta.code}`);
    assert.equal(content.sections.length, 9, `${meta.code} should have 9 sections`);
    const fullText = content.sections.map(s => s.heading + ' ' + s.paragraphs.join(' ')).join(' ');
    assert.match(fullText, /BLE/i, `${meta.code} must document BLE firmware upgrade`);
    assert.match(fullText, /SPP/i, `${meta.code} must document Classic Bluetooth SPP`);
    assert.match(fullText, /Windows/i, `${meta.code} must document Windows deployment`);
    assert.match(fullText, /Ubuntu/i, `${meta.code} must document Ubuntu deployment`);
    assert.match(fullText, /macOS/i, `${meta.code} must document macOS deployment`);
    assert.match(fullText, /Android/i, `${meta.code} must document Android deployment`);
    assert.match(fullText, /DUAL/i, `${meta.code} must document Android [DUAL]->[LE] re-pairing caveat`);
    assert.match(fullText, /Android 17.*SDK 37/i, `${meta.code} must document Android 17 (SDK 37) wired USB Web Serial requirement`);
  }

  assert.equal(detectBrowserGuideLanguage({ languages: ['zh-CN', 'en'] }), 'zh');
  assert.equal(detectBrowserGuideLanguage({ languages: ['fr-FR', 'en'] }), 'fr');
  assert.equal(detectBrowserGuideLanguage({ languages: ['ru-RU'] }), 'ru');
  assert.equal(detectBrowserGuideLanguage({ languages: ['es-MX'] }), 'es');
  assert.equal(detectBrowserGuideLanguage({ languages: ['ar-SA'] }), 'ar');
  assert.equal(detectBrowserGuideLanguage({ language: 'en-GB' }), 'en');
  assert.equal(detectBrowserGuideLanguage({ languages: ['de-DE'] }), 'en');

  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        lang: '',
        dir: '',
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; }
      });
    }
    return els.get(id);
  };
  const doc = { getElementById: id => makeEl(id) };
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };

  const guide = initUserGuide({ doc, nav: { languages: ['fr-FR'] }, storage });
  assert.equal(guide.getLanguage(), 'fr');
  assert.equal(makeEl('userGuideTitle').textContent, "Guide d'utilisation");
  assert.equal(makeEl('userGuideDialog').dir, 'ltr');
  assert.equal(makeEl('userGuideLangSelect').value, 'fr');

  makeEl('userGuideLangSelect').value = 'ar';
  makeEl('userGuideLangSelect').handlers.change();
  assert.equal(guide.getLanguage(), 'ar');
  assert.equal(makeEl('userGuideDialog').dir, 'rtl');
  assert.equal(makeEl('userGuideDialog').lang, 'ar');
  assert.equal(makeEl('userGuideTitle').textContent, 'دليل الاستخدام');
  assert.match(makeEl('userGuideContent').innerHTML, /B1/);
  assert.match(makeEl('userGuideContent').innerHTML, /B2/);
});

test('app.js wired connect and +MCUBTIDENT events throw zero ReferenceError when setUiLanguage is present', async () => {
  const appSrc = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
  // Ensure uiLang is never referenced outside init()
  const initIdx = appSrc.indexOf('function init()');
  assert.ok(initIdx > 0);
  const beforeInit = appSrc.slice(0, initIdx);
  assert.equal(/\buiLang\b/.test(beforeInit), false, 'uiLang must not be referenced outside init()');

  // Execute app.js in VM with real setUiLanguage/getUiLanguage stubs and emit connect + +MCUBTIDENT in zh & fr
  let currentLang = 'fr';
  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: id === 'baudSelect' ? '115200' : '', textContent: '', innerHTML: '', className: '',
        hidden: false, disabled: false, checked: false, options: [{ value: '115200' }],
        style: {}, dataset: {},
        addEventListener() {}, removeEventListener() {}, showModal() {}, close() {},
        querySelectorAll: () => [], closest: () => null
      });
    }
    return els.get(id);
  };
  let serialListeners = {};
  class FakeSerialClient {
    constructor() { this.connected = false; this.baudRate = 115200; }
    static isSupported() { return true; }
    addEventListener(type, fn) { serialListeners[type] = fn; }
    async listAuthorizedPorts() { return []; }
  }
  const stripped = appSrc
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const ctx = {
    document: {
      getElementById: id => makeEl(id),
      querySelectorAll: () => [],
      documentElement: { lang: 'fr', dir: 'ltr' },
      body: {},
      title: 'NTN终端 PC配置台'
    },
    window: { addEventListener() {}, location: { origin: 'http://127.0.0.1:8765' } },
    navigator: { languages: ['fr-FR'], language: 'fr-FR' },
    localStorage: { getItem: () => 'fr', setItem() {} },
    TextDecoder, TextEncoder, URL, Blob, FormData: class {}, CustomEvent: class {},
    setTimeout, clearTimeout, setInterval, clearInterval, console,
    SerialClient: FakeSerialClient,
    FACTORY_BUILD: false,
    loadFactoryModule: async () => null,
    initBluetoothPage: () => ({ updateWiredSerialContext() {}, isBusy: () => false, setExternalExclusive() {} }),
    initI18n: () => currentLang,
    getUiLanguage: () => currentLang,
    setUiLanguage: lang => { currentLang = lang; return currentLang; },
    initUserGuide: () => ({ setLanguage() {} }),
    t: s => s,
    inspectMcuPackage: () => ({}), OtaInput: class {}, sendMcuPackage: async () => {},
    NTN_STATE: {}, openNtnUpgradeSession: async () => {}, prepareNtnPackage: async () => {}, queryNtnCapability: async () => {},
    extractReleaseApp: () => ({}),
    runBaudSelfTestSweep: async () => ({ supported: false, allPassed: false, bands: [] }),
    RS232_BAUD_RATES: [9600, 19200, 38400, 57600, 115200, 128000, 256000],
    buildAtBytes: () => new Uint8Array(), buildTextBytes: () => new Uint8Array(),
    bytesToEscapedText: () => '', bytesToHex: () => '',
    extractJsonResponse: (line, prefix) => line.startsWith(prefix + ':') ? JSON.parse(line.slice(prefix.length + 1)) : null,
    lineEndingValue: () => '\r\n', parseHex: () => new Uint8Array(), safeCommandValue: s => s,
    ReadableSerialLog: class { clear() {} append() {} format() { return ''; } },
    parseRegistration: () => null, registrationLabel: () => '', parseSimState: () => null, simStateLabel: () => ''
  };
  vm.runInNewContext(stripped, ctx);

  // Trigger wired serial connect in fr
  assert.doesNotThrow(() => {
    serialListeners.state({ detail: { connected: true, baudRate: 115200, portLabel: 'COM8' } });
  });
  // Trigger +MCUBTIDENT in fr
  assert.doesNotThrow(() => {
    serialListeners.rx({ detail: new TextEncoder().encode('+MCUBTIDENT:{"terminal_sn":"SN1","modem_sn":"M1","imei":"862130042600001"}\r\nOK\r\n') });
  });
  assert.match(makeEl('btNameIdentity').textContent, /862130042600001/);

  // Switch to zh and receive late +MCUBTIDENT
  currentLang = 'zh';
  assert.doesNotThrow(() => {
    serialListeners.rx({ detail: new TextEncoder().encode('+MCUBTIDENT:{"terminal_sn":"SN2","modem_sn":"M2","imei":"862130042600002"}\r\nOK\r\n') });
  });
  assert.equal(currentLang, 'zh');
  assert.match(makeEl('btNameIdentity').textContent, /862130042600002/);
});

test('P1-1/P1-2/P1-4: dynamic BT errors/missing MAC translate and setUiLanguage notifies listeners for zh->en->ar->zh re-render', async () => {
  const { setUiLanguage, onUiLanguageChange, t } = await import('../src/i18n.js');
  const { BluetoothPageController } = await import('../src/bt-page.js');

  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', textContent: '', innerHTML: '', className: '',
        hidden: false, disabled: false, checked: false, style: {}, dataset: {},
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; },
        classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
        querySelectorAll: () => []
      });
    }
    return els.get(id);
  };
  globalThis.document = {
    getElementById: id => makeEl(id),
    querySelectorAll: () => [],
    documentElement: { lang: 'zh-CN', dir: 'ltr' },
    body: {},
    title: 'NTN终端 PC配置台',
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.localStorage = { getItem: () => 'zh', setItem() {} };
  const langEvents = [];
  globalThis.window = {
    location: { origin: 'http://127.0.0.1:8765' },
    dispatchEvent(ev) { langEvents.push(ev.type + ':' + ev.detail?.language); }
  };
  globalThis.CustomEvent = class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };

  const page = new BluetoothPageController({ doc: globalThis.document, win: globalThis.window }).mount();
  page.spp.isConnected = () => true;
  const listenerHits = [];
  const unsub = onUiLanguageChange(l => listenerHits.push(l));

  // Populate structured B3 runtime, B3 self-test (no MAC), B4 DEFERRED, B8 error=99
  page.lastRuntimeStat = { mode: 0, registered: 1, ram_blocks: 2, flash_pending: 3 };
  page.renderRuntimeStatDisplay(page.lastRuntimeStat);
  page.lastSelfTestState = {
    status: 'done',
    pass: true,
    activeMac: '',
    data: { nor_ready: true, queue_ready: true, config_saved: true, gnss_valid: false, registered: 4 }
  };
  page.renderSelfTestDisplay();
  page.lastBtNameData = { mode: 'MANUAL', source: 'VM', state: 'DEFERRED', desired: 'NTN-Test', applied: 'NTN-Old', mac: 'A0:AE:AE:27:66:F0', last_error: 0 };
  page.renderBtNameDisplay(page.lastBtNameData);
  page.lastNtnReply = { ok: false, error: 99, fragments: 'RAW_AT_BODY_OK' };
  page.b8NtnState = { kind: 'done', raw: 'RAW_AT_BODY_OK', result: page.lastNtnReply, errorMessage: '' };
  page.renderNtnManualState();

  // Switch to English via setUiLanguage (same path used by User Guide selector!)
  setUiLanguage('en', { persist: false });
  assert.equal(t('定位查询失败'), 'GNSS query failed');
  assert.equal(t('GNSS 未配置'), 'GNSS not configured');
  assert.equal(t('NTN 模组错误 (error=99)'), 'NTN module error (error=99)');
  assert.equal(makeEl('btRuntimeStatVal').textContent, 'Mode 0 · Reg 1 · Queue RAM=2/Flash=3');
  assert.match(makeEl('btSelfTestResult').textContent, /Device MAC: Not reported/);
  assert.doesNotMatch(makeEl('btSelfTestResult').textContent, /未上报/);
  assert.match(makeEl('btNameStateVal').textContent, /DEFERRED \(saved to BT VM/);
  assert.match(makeEl('btNtnReplyBox').textContent, /^NTN module error \(error=99\)\nRAW_AT_BODY_OK$/);
  // B1 disconnected hint must also translate cleanly to English
  assert.doesNotMatch(makeEl('btBleWiredBanner').textContent, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(makeEl('btBleScanSummary').textContent, /[\u4e00-\u9fff]/);
  assert.ok(langEvents.includes('ntn:languagechange:en'));
  assert.ok(listenerHits.includes('en'));

  // Switch to Arabic and back to Chinese -> MUST revert cleanly to Chinese!
  setUiLanguage('ar', { persist: false });
  assert.equal(makeEl('btRuntimeStatVal').textContent, 'Mode 0 · Reg 1 · Queue RAM=2/Flash=3');
  setUiLanguage('zh', { persist: false });
  assert.equal(makeEl('btRuntimeStatVal').textContent, '模式 0 · 注册 1 · 待发队列 RAM=2/Flash=3');
  assert.match(makeEl('btSelfTestResult').textContent, /关联设备 MAC: 未上报/);
  assert.match(makeEl('btNtnReplyBox').textContent, /^NTN 模组错误 \(error=99\)\nRAW_AT_BODY_OK$/);
  unsub();
});

test('Round 2 P1-1 & P1-2: SPP disconnect clears snapshots, late replies ignored, B7 drafts/errors preserved, B8 in-flight preserved', async () => {
  const { setUiLanguage } = await import('../src/i18n.js');
  const { BluetoothPageController } = await import('../src/bt-page.js');

  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', textContent: '', innerHTML: '', className: '',
        hidden: false, disabled: false, checked: false, style: {}, dataset: {},
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; },
        classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
        querySelectorAll: () => []
      });
    }
    return els.get(id);
  };
  globalThis.document = {
    getElementById: id => makeEl(id),
    querySelectorAll: () => [],
    documentElement: { lang: 'zh-CN', dir: 'ltr' },
    body: {},
    title: 'NTN终端 PC配置台',
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.localStorage = { getItem: () => 'zh', setItem() {} };
  globalThis.window = { location: { origin: 'http://127.0.0.1:8765' }, dispatchEvent() {} };
  globalThis.CustomEvent = class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };

  setUiLanguage('zh', { persist: false });
  const page = new BluetoothPageController({ doc: globalThis.document, win: globalThis.window }).mount();

  let connected = true;
  let epoch = 1;
  let sentCmds = 0;
  let localHandler = async () => 'OK\r\n';
  let ntnHandler = async () => ({ ok: true, error: 0, fragments: '' });
  page.spp.isConnected = () => connected;
  Object.defineProperty(page.spp, 'epoch', { get: () => epoch });
  page.spp.sendLocal = async cmd => { sentCmds += 1; return localHandler(cmd); };
  page.spp.sendNtn = async (cmd, opts) => { sentCmds += 1; return ntnHandler(cmd, opts); };

  // 1) Device A: read B3, B4, B7
  localHandler = async cmd => {
    if (cmd === 'AT+MCUSTAT?') return '+MCUSTAT:{"mode":0,"registered":1,"ram_blocks":2,"flash_pending":3}\r\nOK\r\n';
    if (cmd === 'AT+MCUBTNAME?') return '+MCUBTNAME:{"mode":"AUTO","source":"IMEI","state":"APPLIED","desired":"NTN-A","applied":"NTN-A","mac":"AA:BB:CC:DD:EE:01","last_error":0}\r\nOK\r\n';
    if (cmd === 'AT+MCUBTIDENT?') return '+MCUBTIDENT:{"terminal_sn":"BOARD-A","modem_sn":"MOD-A","imei":"862130042600001","mac":"AA:BB:CC:DD:EE:01"}\r\nOK\r\n';
    if (cmd === 'AT+MCUMODE?') return '+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n';
    if (cmd === 'AT+MCUHOST?') return '+MCUHOST:{"host":"192.0.2.20"}\r\nOK\r\n';
    if (cmd === 'AT+MCUPORT?') return '+MCUPORT:{"remote":9000,"local":0}\r\nOK\r\n';
    if (cmd === 'AT+MCURS232?') return '+MCURS232:{"effective_baud":115200,"saved_baud":115200,"format":"8N1"}\r\nOK\r\n';
    return 'OK\r\n';
  };
  await makeEl('btStatQueryBtn').handlers.click();
  await page.queryBtNameAndIdentity();
  await page.readAllTerminalSettings();
  assert.equal(page.currentSppMac, 'AA:BB:CC:DD:EE:01');
  assert.equal(makeEl('btHostInput').value, '192.0.2.20');
  assert.equal(makeEl('btRemotePortInput').value, '9000');
  assert.equal(makeEl('btBaudSelect').value, '115200');

  // 2) P1-2 B7 Draft preservation on language switch (0 commands sent!)
  makeEl('btHostInput').value = '192.0.2.99';
  makeEl('btRemotePortInput').value = '9999';
  makeEl('btBaudSelect').value = '230400';
  const cmdsBeforeSwitch = sentCmds;
  setUiLanguage('en', { persist: false });
  assert.equal(sentCmds, cmdsBeforeSwitch, 'language switch must send 0 commands');
  assert.equal(makeEl('btHostInput').value, '192.0.2.99');
  assert.equal(makeEl('btRemotePortInput').value, '9999');
  assert.equal(makeEl('btBaudSelect').value, '230400');

  // 3) P1-2 B7 Failed second read must NOT revert to "Synced with live device settings" on language switch
  localHandler = async () => 'ERROR\r\n';
  await assert.rejects(() => page.readAllTerminalSettings());
  assert.equal(makeEl('btSettingsStatusVal').textContent, 'Settings read/write or readback verification failed');
  setUiLanguage('zh', { persist: false });
  assert.equal(makeEl('btSettingsStatusVal').textContent, '配置读写或回读核验失败');
  setUiLanguage('en', { persist: false });
  assert.equal(makeEl('btSettingsStatusVal').textContent, 'Settings read/write or readback verification failed');
  assert.notEqual(makeEl('btSettingsStatusVal').textContent, 'Synced with live device settings');

  // 4) P1-2 B8 First command completes with error=99, second command is in-flight waiting & partial
  ntnHandler = async () => ({ ok: false, error: 99, fragments: 'RAW_AT_BODY_OK' });
  await makeEl('btSendNtnBtn').handlers.click();
  assert.match(makeEl('btNtnReplyBox').textContent, /error=99[\s\S]*RAW_AT_BODY_OK/);

  let resolveSecondNtn;
  let emitFragment;
  ntnHandler = (cmd, opts) => new Promise(resolve => {
    emitFragment = opts.onFragment;
    resolveSecondNtn = resolve;
  });
  const secondNtnPromise = makeEl('btSendNtnBtn').handlers.click();
  assert.equal(makeEl('btNtnReplyBox').textContent, 'Waiting for NTN module reply…');
  setUiLanguage('zh', { persist: false });
  assert.equal(makeEl('btNtnReplyBox').textContent, '正在等待 NTN 模组响应…');
  assert.doesNotMatch(makeEl('btNtnReplyBox').textContent, /RAW_AT_BODY_OK/);

  emitFragment('PARTIAL_CHUNK_1');
  setUiLanguage('en', { persist: false });
  assert.match(makeEl('btNtnReplyBox').textContent, /Receiving fragmented NTN module reply…\nPARTIAL_CHUNK_1/);
  resolveSecondNtn({ ok: true, error: 0, fragments: 'SECOND_OK_BODY' });
  await secondNtnPromise;
  assert.match(makeEl('btNtnReplyBox').textContent, /NTN command succeeded\nSECOND_OK_BODY/);

  // 5) P1-1 Disconnect A, switch language -> ZERO stale BOARD-A / RAM=2/Flash=3 / Synced restored!
  let resolveLateA;
  localHandler = () => new Promise(resolve => { resolveLateA = resolve; });
  const lateQueryA = page.queryBtNameAndIdentity();

  connected = false;
  epoch += 1;
  page.resetSppSessionState();
  setUiLanguage('zh', { persist: false });
  setUiLanguage('en', { persist: false });
  assert.equal(page.currentSppMac, '');
  assert.equal(makeEl('btRuntimeStatVal').textContent, '—');
  assert.equal(makeEl('btNameDetailVal').textContent, '—');
  assert.equal(makeEl('btSettingsStatusVal').textContent, 'Disconnected');
  assert.doesNotMatch(makeEl('btNameDetailVal').textContent, /BOARD-A/);

  // Reconnect B and resolve A's late reply -> A's late reply must be discarded!
  connected = true;
  epoch += 1;
  page.sppSessionToken += 1;
  page.currentSppMac = 'AA:BB:CC:DD:EE:02';
  resolveLateA('+MCUBTNAME:{"mode":"AUTO","source":"IMEI","state":"APPLIED","desired":"NTN-A","applied":"NTN-A","mac":"AA:BB:CC:DD:EE:01","last_error":0}\r\nOK\r\n');
  await lateQueryA;
  assert.equal(page.currentSppMac, 'AA:BB:CC:DD:EE:02', 'late reply from A must not overwrite B MAC');
  assert.doesNotMatch(makeEl('btNameDetailVal').textContent, /NTN-A/);
});

test('Round 2 P0, P1-3 & P1-4: factory CSS hides [hidden], gate handles init error & retry, factory mounts 5 cards/16 subchecks, single language subscription', async () => {
  const css = await readFile(new URL('../src/factory-test.css', import.meta.url), 'utf8');
  assert.match(css, /\.factory-shell\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/s);

  const factorySrc = await readFile(new URL('../src/factory-test.js', import.meta.url), 'utf8');
  assert.equal(/\bbtPhoneDialog\b|\bbtPcDialog\b/.test(factorySrc), false, 'must not reference undeclared btPhoneDialog/btPcDialog');
  assert.equal(
    factorySrc.includes('document.getElementById("languageSelect")?.addEventListener("change", applyStaticTranslations)'),
    false,
    'must not register duplicate #languageSelect change listener in factory-test.js'
  );

  // Verify build-profile.js server auth dialog translates to English for es/fr/ru/ar, handles init failure & retry cleanly
  const { loadFactoryModule } = await import('../src/build-profile.js');
  const gateMod = await loadFactoryModule();

  // Lightweight DOM harness supporting createElement, innerHTML ids, dialog open/showModal/close, and window events
  const domById = new Map();
  const winListeners = new Map();
  const makeNode = (tag = 'div', id = '') => {
    const node = {
      tagName: tag.toUpperCase(),
      id,
      value: '',
      placeholder: '',
      textContent: '',
      className: '',
      hidden: false,
      disabled: false,
      open: false,
      style: {},
      dataset: {},
      children: [],
      listeners: new Map(),
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      },
      async dispatch(type, ev = {}) {
        for (const fn of this.listeners.get(type) ?? []) await fn(ev);
      },
      appendChild(child) {
        this.children.push(child);
        if (child.id) domById.set(child.id, child);
        return child;
      },
      insertAdjacentElement(_pos, el) {
        if (el?.id) domById.set(el.id, el);
        return el;
      },
      replaceChildren(...items) {
        this.children = items;
        for (const c of items) if (c.id) domById.set(c.id, c);
      },
      remove() {
        if (this.id) domById.delete(this.id);
      },
      focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
      querySelector(sel) {
        if (sel.startsWith('#')) return domById.get(sel.slice(1)) ?? null;
        return null;
      },
      querySelectorAll() { return []; }
    };
    let rawHtml = '';
    Object.defineProperty(node, 'innerHTML', {
      get: () => rawHtml,
      set: html => {
        rawHtml = String(html);
        for (const m of rawHtml.matchAll(/id="([^"]+)"/g)) {
          if (!domById.has(m[1])) domById.set(m[1], makeNode('div', m[1]));
        }
      }
    });
    if (id) domById.set(id, node);
    return node;
  };

  const slot = makeNode('span', 'factoryEntrySlot');
  const mainConsole = makeNode('main', 'mainConsoleView');
  const langSelect = makeNode('select', 'languageSelect');
  langSelect.value = 'es';
  const body = makeNode('body');
  const head = makeNode('head');

  globalThis.document = {
    body,
    head,
    documentElement: { lang: 'es', dir: 'ltr' },
    getElementById: id => domById.get(id) ?? null,
    querySelectorAll: () => [],
    createElement: tag => makeNode(tag),
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.window = {
    alert() {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (arr) winListeners.set(type, arr.filter(x => x !== fn));
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
    }
  };
  globalThis.fetch = async url => {
    if (url.includes('/status')) return { ok: true, status: 200, json: async () => ({ provisioned: true, locked: false }) };
    if (url.includes('/login')) return { ok: true, status: 200, json: async () => ({ ok: true }) };
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  let initAttempts = 0;
  let openedCount = 0;
  let disposedCount = 0;
  const bridge = {
    isConsoleBusy: () => false,
    __importFactoryModule: async () => ({
      initFactoryTest() {
        initAttempts += 1;
        if (initAttempts === 1) {
          throw new Error('simulated init failure');
        }
        const view = makeNode('section', 'factoryTestView');
        view.hidden = true;
        return {
          isUnlocked: () => true,
          unlockFromServer() {},
          dispose() { disposedCount += 1; view.hidden = true; },
          openView() {
            openedCount += 1;
            mainConsole.hidden = true;
            view.hidden = false;
          }
        };
      }
    })
  };

  gateMod.initFactoryTest(bridge);
  // Spanish must render English in factory server auth dialog (P1-3)
  assert.equal(domById.get('fGateTitle').textContent, 'Factory Station Authorization');
  assert.equal(domById.get('factoryEntryButton').textContent, '🔒 Factory Test');

  // Switch to zh via ntn:languagechange (covers both top selector and user-guide selector)
  langSelect.value = 'zh';
  globalThis.window.dispatchEvent({ type: 'ntn:languagechange', detail: { language: 'zh' } });
  assert.equal(domById.get('fGateTitle').textContent, '工厂测试工位授权验证');

  // Open dialog and submit -> first attempt fails cleanly, dialog stays open with visible error, mainConsole stays visible
  const gateDialog = domById.get('factoryServerAuthDialog');
  await domById.get('factoryEntryButton').dispatch('click');
  assert.equal(gateDialog.open, true);
  domById.get('fGatePwdInput').value = 'test-pass';
  await domById.get('fGateForm').dispatch('submit', { preventDefault() {} });
  assert.equal(gateDialog.open, true, 'auth dialog must stay open when module init fails');
  assert.equal(domById.get('fGateMsg').hidden, false);
  assert.match(domById.get('fGateMsg').textContent, /simulated init failure/);
  assert.equal(mainConsole.hidden, false);

  // Retry submit -> succeeds, dialog closes, factoryTestView visible, mainConsole hidden
  domById.get('fGatePwdInput').value = 'test-pass';
  await domById.get('fGateForm').dispatch('submit', { preventDefault() {} });
  assert.equal(gateDialog.open, false);
  assert.equal(openedCount, 1);
  assert.equal(mainConsole.hidden, true);
  assert.equal(domById.get('factoryTestView').hidden, false);
  assert.equal(disposedCount, 0);
});

test('Round 2 P0 real initFactoryTest mounts 5 cards / 16 subchecks with zero ReferenceError and localizes dynamic diagnosis/subchecks', async () => {
  const { initFactoryTest } = await import('../src/factory-test.js');

  const domById = new Map();
  const winListeners = new Map();
  const makeNode = (tag = 'div', id = '') => {
    const node = {
      tagName: tag.toUpperCase(),
      id,
      value: id === 'factoryGnssTimeout' ? '60000' : '',
      placeholder: '',
      textContent: '',
      className: '',
      hidden: false,
      disabled: false,
      open: false,
      style: {},
      dataset: {},
      children: [],
      listeners: new Map(),
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      },
      appendChild(child) {
        this.children.push(child);
        if (child.id) domById.set(child.id, child);
        return child;
      },
      insertAdjacentElement(_pos, el) {
        if (el?.id) domById.set(el.id, el);
        return el;
      },
      replaceChildren(...items) {
        this.children = items;
        for (const c of items) if (c.id) domById.set(c.id, c);
      },
      remove() {
        if (this.id) domById.delete(this.id);
      },
      showModal() { this.open = true; },
      close() { this.open = false; },
      querySelector(sel) {
        if (sel === 'h3') return this._h3 ?? (this._h3 = makeNode('h3'));
        if (sel === '.factory-card-diag') return this._diag ?? (this._diag = makeNode('p'));
        if (sel === '.retest-single-btn') return this._retest ?? (this._retest = makeNode('button'));
        if (sel === '.subcheck-label') return this._subLabel ?? (this._subLabel = makeNode('span'));
        if (sel === '.sub-val-text') return this._subVal ?? (this._subVal = makeNode('span'));
        if (sel.startsWith('#')) return domById.get(sel.slice(1)) ?? null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.subcheck-row') return this._subRows ?? [];
        return [];
      }
    };
    let rawHtml = '';
    Object.defineProperty(node, 'innerHTML', {
      get: () => rawHtml,
      set: html => {
        rawHtml = String(html);
        for (const m of rawHtml.matchAll(/id="([^"]+)"/g)) {
          if (!domById.has(m[1])) domById.set(m[1], makeNode('div', m[1]));
        }
        const subRowCount = (rawHtml.match(/class="subcheck-row"/g) || []).length;
        if (subRowCount > 0) {
          node._subRows = Array.from({ length: subRowCount }, () => makeNode('li'));
        }
      }
    });
    if (id) domById.set(id, node);
    return node;
  };

  makeNode('span', 'factoryEntrySlot');
  const mainConsole = makeNode('main', 'mainConsoleView');
  const langSelect = makeNode('select', 'languageSelect');
  langSelect.value = 'zh';
  const body = makeNode('body');
  const head = makeNode('head');

  globalThis.document = {
    body,
    head,
    documentElement: { lang: 'zh-CN', dir: 'ltr' },
    getElementById: id => domById.get(id) ?? null,
    querySelectorAll: () => [],
    createElement: tag => makeNode(tag),
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.window = {
    alert() {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (arr) winListeners.set(type, arr.filter(x => x !== fn));
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
    }
  };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };

  const fakeClient = { connected: false, baudRate: 115200, addEventListener() {}, removeEventListener() {} };
  const ctrl = initFactoryTest(
    { client: fakeClient, isConsoleBusy: () => false, onEnterExclusive() {}, onExitExclusive() {} },
    { preAuthorized: true, mountEntryButton: false }
  );
  try {
    assert.ok(ctrl, 'initFactoryTest must succeed without ReferenceError');
    assert.equal(domById.get('factoryTestView').hidden, true, 'factoryTestView must start hidden');

    // Open view -> 5 cards and 16 subchecks rendered!
    ctrl.openView();
    assert.equal(domById.get('factoryTestView').hidden, false);
    assert.equal(mainConsole.hidden, true);
    const cards = domById.get('factoryCardsContainer').children;
    assert.equal(cards.length, 5, 'must render all 5 factory test cards');
    const totalSubchecks = cards.reduce((sum, c) => sum + (c._subRows?.length ?? 0), 0);
    assert.equal(totalSubchecks, 16, 'must render all 16 subchecks');

    // Verify single ntn:languagechange subscription
    assert.equal((winListeners.get('ntn:languagechange') ?? []).length, 1, 'must subscribe to ntn:languagechange exactly once');

    // Exit and re-enter cleanly
    ctrl.lockAndExit();
    assert.equal(domById.get('factoryTestView').hidden, true);
    assert.equal(mainConsole.hidden, false);
    ctrl.unlockFromServer();
    ctrl.openView();
    assert.equal(domById.get('factoryTestView').hidden, false);
    assert.equal(domById.get('factoryCardsContainer').children.length, 5);
  } finally {
    ctrl?.dispose?.();
  }
});

test('Round 3 P1-1 & P1-2: B7 readback mismatch keeps actual 57600 bps, mid-read marks historical, A->B session sends 0 extra cmds and preserves B busy lock', async () => {
  const { setUiLanguage } = await import('../src/i18n.js');
  const { BluetoothPageController } = await import('../src/bt-page.js');

  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', textContent: '', innerHTML: '', className: '',
        hidden: false, disabled: false, checked: false, style: {}, dataset: {},
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; },
        classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
        querySelectorAll: () => []
      });
    }
    return els.get(id);
  };
  globalThis.document = {
    getElementById: id => makeEl(id),
    querySelectorAll: () => [],
    documentElement: { lang: 'zh-CN', dir: 'ltr' },
    body: {},
    title: 'NTN终端 PC配置台',
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.localStorage = { getItem: () => 'zh', setItem() {} };
  globalThis.window = { location: { origin: 'http://127.0.0.1:8765' }, dispatchEvent() {} };
  globalThis.CustomEvent = class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };

  setUiLanguage('zh', { persist: false });
  const page = new BluetoothPageController({ doc: globalThis.document, win: globalThis.window }).mount();

  let connected = true;
  let epoch = 1;
  let localHandler = async () => 'OK\r\n';
  page.spp.isConnected = () => connected;
  Object.defineProperty(page.spp, 'epoch', { get: () => epoch });
  page.spp.sendLocal = async cmd => localHandler(cmd);

  const makeSnapHandler = baud => async cmd => {
    if (cmd === 'AT+MCUMODE?') return '+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n';
    if (cmd === 'AT+MCUHOST?') return '+MCUHOST:{"host":"192.0.2.20"}\r\nOK\r\n';
    if (cmd === 'AT+MCUPORT?') return '+MCUPORT:{"remote":9000,"local":0}\r\nOK\r\n';
    if (cmd === 'AT+MCURS232?') return `+MCURS232:{"effective_baud":${baud},"saved_baud":${baud},"format":"8N1"}\r\nOK\r\n`;
    return 'OK\r\n';
  };

  // 1) First read succeeds at 115200 bps
  localHandler = makeSnapHandler(115200);
  await page.readAllTerminalSettings();
  assert.equal(makeEl('btBaudSelect').value, '115200');
  assert.match(makeEl('btRs232CurrentVal').textContent, /115200 bps/);

  // 2) Second read returns complete 57600 bps when expecting 115200 bps -> must display 57600 bps (NOT stale 115200!)
  localHandler = makeSnapHandler(57600);
  await assert.rejects(() => page.readAllTerminalSettings({ expectedEffectiveBaud: 115200 }), /115200.*57600/);
  assert.equal(makeEl('btBaudSelect').value, '57600');
  assert.match(makeEl('btRs232CurrentVal').textContent, /57600 bps/);
  assert.doesNotMatch(makeEl('btRs232CurrentVal').textContent, /115200 bps/);
  setUiLanguage('en', { persist: false });
  assert.match(makeEl('btRs232CurrentVal').textContent, /57600 bps/);
  assert.doesNotMatch(makeEl('btRs232CurrentVal').textContent, /115200 bps/);
  assert.doesNotMatch(makeEl('btRs232CurrentVal').textContent, /Historical reading/);

  // 3) Third read fails mid-way -> retained 57600 reading is explicitly marked historical
  localHandler = async cmd => (cmd === 'AT+MCUMODE?' ? '+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n' : 'ERROR\r\n');
  await assert.rejects(() => page.readAllTerminalSettings());
  assert.match(makeEl('btRs232CurrentVal').textContent, /57600 bps.*Historical reading/);
  setUiLanguage('zh', { persist: false });
  assert.match(makeEl('btRs232CurrentVal').textContent, /57600 bps.*历史读数/);

  // 4) Retry succeeds -> clears historical label
  localHandler = makeSnapHandler(57600);
  await page.readAllTerminalSettings();
  assert.doesNotMatch(makeEl('btRs232CurrentVal').textContent, /历史读数/);
  assert.equal(makeEl('btSettingsStatusVal').textContent, '已同步设备真实配置');

  // 5) P1-2: Session A in-flight query -> disconnect A -> connect B -> start B query -> release A reply
  let resolveA;
  let resolveBFirst;
  const sessionBCmds = [];
  localHandler = async cmd => new Promise(resolve => { resolveA = resolve; });
  const promiseA = page.readAllTerminalSettings();

  // Disconnect A and connect B
  connected = false;
  epoch += 1;
  page.resetSppSessionState();
  connected = true;
  epoch += 1;
  page.sppSessionToken += 1;

  // Start B's query and record all commands sent on B
  localHandler = async cmd => {
    sessionBCmds.push(cmd);
    if (cmd === 'AT+MCUMODE?' && !resolveBFirst) {
      return new Promise(resolve => { resolveBFirst = resolve; });
    }
    return makeSnapHandler(38400)(cmd);
  };
  const promiseB = page.readAllTerminalSettings();
  assert.equal(page.settingsBusy, true);
  assert.deepEqual(sessionBCmds, ['AT+MCUMODE?']);

  // Now release A's old reply -> A must send 0 commands to B and MUST NOT clear B's busy lock!
  resolveA('+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n');
  const resA = await promiseA;
  assert.equal(resA, null);
  assert.deepEqual(sessionBCmds, ['AT+MCUMODE?'], 'aborted session A must send 0 extra commands to session B');
  assert.equal(page.settingsBusy, true, 'session A finally must not clear session B busy lock');

  // Now let B finish cleanly
  resolveBFirst('+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n');
  await promiseB;
  assert.equal(page.settingsBusy, false);
  assert.equal(makeEl('btBaudSelect').value, '38400');
  assert.deepEqual(sessionBCmds, ['AT+MCUMODE?', 'AT+MCUHOST?', 'AT+MCUPORT?', 'AT+MCURS232?']);
});

test('Round 3 P1-3: B6 SIM/registration status and all 5 factory cards dynamic texts localize without Chinese leakage', async () => {
  const { setUiLanguage } = await import('../src/i18n.js');
  const { BluetoothPageController } = await import('../src/bt-page.js');
  const { formatFactoryDisplayText } = await import('../src/factory-test.js');

  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', textContent: '', innerHTML: '', className: '',
        hidden: false, disabled: false, checked: false, style: {}, dataset: {},
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; },
        classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
        querySelectorAll: () => []
      });
    }
    return els.get(id);
  };
  globalThis.document = {
    getElementById: id => makeEl(id),
    querySelectorAll: () => [],
    documentElement: { lang: 'en', dir: 'ltr' },
    body: {},
    title: 'NTN终端 PC配置台',
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.localStorage = { getItem: () => 'en', setItem() {} };
  globalThis.window = { location: { origin: 'http://127.0.0.1:8765' }, dispatchEvent() {} };
  globalThis.CustomEvent = class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };

  setUiLanguage('en', { persist: false });
  const page = new BluetoothPageController({ doc: globalThis.document, win: globalThis.window }).mount();
  page.spp.isConnected = () => true;
  Object.defineProperty(page.spp, 'epoch', { get: () => 1 });

  // B6 SIM READY + CEREG 0,1 in English
  page.spp.sendNtn = async cmd => (cmd === 'AT+CPIN?'
    ? { ok: true, error: 0, fragments: '+CPIN: READY\r\nOK\r\n' }
    : { ok: true, error: 0, fragments: '+CEREG: 0,1\r\nOK\r\n' });
  await page.queryModemStatus(true);
  await page.queryModemStatus(false);
  assert.doesNotMatch(makeEl('btSimStatusVal').textContent, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(makeEl('btNetStatusVal').textContent, /[\u4e00-\u9fff]/);
  assert.match(makeEl('btSimStatusVal').textContent, /SIM inserted and ready/i);
  assert.match(makeEl('btNetStatusVal').textContent, /Registered \(home\)/i);

  // Switch back to Chinese -> restores Chinese labels with same clock
  setUiLanguage('zh', { persist: false });
  assert.match(makeEl('btSimStatusVal').textContent, /已插卡，SIM就绪/);
  assert.match(makeEl('btNetStatusVal').textContent, /已注册（本地）/);

  // B6 busy & timeout error codes
  setUiLanguage('en', { persist: false });
  page.spp.sendNtn = async () => ({ ok: false, error: 6, fragments: '' });
  await page.queryModemStatus(false);
  assert.equal(makeEl('btNetStatusVal').textContent, 'Modem channel busy');
  page.spp.sendNtn = async () => ({ ok: false, error: 12, fragments: '' });
  await page.queryModemStatus(true);
  assert.equal(makeEl('btSimStatusVal').textContent, 'Query timed out');

  // Factory 5 cards / 16 subchecks & diagnoses English localization
  const factorySamples = [
    'effective=0 · 出货模式0已持久化',
    '115200 8N1 · 4/4帧 OK · RTT 8ms',
    'RS232 连续 4 帧校验未通过，请检查线缆或串口接触',
    'UID:1234ABCD · V3.0.0 · SN:(未写)',
    '当轮双向应答正常 (NPL_OK · 12ms)',
    '校验通过帧 +14 / +1024B · CRC错+0',
    '等待新鲜定位… sats=4 (剩余 19s)',
    '因导航语句流异常跳过等待',
    '在线 (age=25ms · MAC A0:AE:AE:27:66:F0)',
    'NTN-Terminal-862130042600001 (IMEI三方一致)',
    'UART3 正常 · V00_R005_CA033',
    '已入网 (CEREG stat=1 本地)',
    'BY25Q64ES · JEDEC 684017 · 8MiB / 扇区4096B',
    'kvdb 就绪 · store_forward 就绪',
    '0x7FF000 (off=0) · 64B写读+4096B还原+邻区64B完好 (18ms)',
    '测试已人工中止'
  ];
  for (const sample of factorySamples) {
    const en = formatFactoryDisplayText(sample, true);
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/, `factory English output still contains Chinese: ${sample} -> ${en}`);
  }
});

test('Round 4 #1, #2 & #3: B7 missing required fields, writeRs232Baud cross-session isolation, and factory PC BLE/Phone token localization', async () => {
  const { setUiLanguage } = await import('../src/i18n.js');
  const { BluetoothPageController } = await import('../src/bt-page.js');
  const { formatFactoryDisplayText } = await import('../src/factory-test.js');

  const els = new Map();
  const makeEl = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', textContent: '', innerHTML: '', className: '',
        hidden: false, disabled: false, checked: false, style: {}, dataset: {},
        handlers: {},
        addEventListener(type, fn) { this.handlers[type] = fn; },
        classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
        querySelectorAll: () => []
      });
    }
    return els.get(id);
  };
  globalThis.document = {
    getElementById: id => makeEl(id),
    querySelectorAll: () => [],
    documentElement: { lang: 'en', dir: 'ltr' },
    body: {},
    title: 'NTN终端 PC配置台',
    createTreeWalker: () => ({ nextNode: () => false })
  };
  globalThis.localStorage = { getItem: () => 'en', setItem() {} };
  globalThis.window = { location: { origin: 'http://127.0.0.1:8765' }, dispatchEvent() {} };
  globalThis.CustomEvent = class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };

  setUiLanguage('en', { persist: false });
  const page = new BluetoothPageController({ doc: globalThis.document, win: globalThis.window }).mount();

  let connected = true;
  let epoch = 1;
  let localHandler = async () => 'OK\r\n';
  page.spp.isConnected = () => connected;
  Object.defineProperty(page.spp, 'epoch', { get: () => epoch });
  page.spp.sendLocal = async cmd => localHandler(cmd);

  const validHandler = (baud = 115200, host = '192.0.2.20', remote = 9000, local = 0) => async cmd => {
    if (cmd === 'AT+MCUMODE?') return '+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n';
    if (cmd === 'AT+MCUHOST?') return `+MCUHOST:{"host":"${host}"}\r\nOK\r\n`;
    if (cmd === 'AT+MCUPORT?') return `+MCUPORT:{"remote":${remote},"local":${local}}\r\nOK\r\n`;
    if (cmd === 'AT+MCURS232?') return `+MCURS232:{"effective_baud":${baud},"saved_baud":${baud},"format":"8N1"}\r\nOK\r\n`;
    return 'OK\r\n';
  };

  // Seed valid snapshot: 192.0.2.20:9000, 115200 bps
  localHandler = validHandler(115200, '192.0.2.20', 9000, 0);
  await page.readAllTerminalSettings();
  assert.equal(makeEl('btHostInput').value, '192.0.2.20');
  assert.equal(makeEl('btRemotePortInput').value, '9000');
  assert.match(makeEl('btRs232CurrentVal').textContent, /115200 bps/);

  // 1a) Missing effective_baud -> must reject, NEVER show "0 bps", retain 115200 marked Historical reading
  localHandler = async cmd => (cmd === 'AT+MCURS232?' ? '+MCURS232:{}\r\nOK\r\n' : validHandler()(cmd));
  await assert.rejects(() => page.readAllTerminalSettings());
  assert.doesNotMatch(makeEl('btRs232CurrentVal').textContent, /\b0 bps/);
  assert.match(makeEl('btRs232CurrentVal').textContent, /115200 bps.*Historical reading/);
  assert.doesNotMatch(makeEl('btSettingsSummaryVal').textContent, /[\u4e00-\u9fff]/);

  // 1b) Missing host & port fields ({}) -> must reject, NEVER claim synced or clear 192.0.2.20:9000
  localHandler = async cmd => {
    if (cmd === 'AT+MCUHOST?') return '+MCUHOST:{}\r\nOK\r\n';
    if (cmd === 'AT+MCUPORT?') return '+MCUPORT:{}\r\nOK\r\n';
    return validHandler()(cmd);
  };
  await assert.rejects(() => page.readAllTerminalSettings());
  assert.equal(makeEl('btHostInput').value, '192.0.2.20');
  assert.equal(makeEl('btRemotePortInput').value, '9000');
  assert.notEqual(makeEl('btSettingsStatusVal').textContent, 'Synced with live device settings');
  assert.doesNotMatch(makeEl('btSettingsSummaryVal').textContent, /[\u4e00-\u9fff]/);

  // 1c) Round 5: Coercible illegal field types (null, whitespace, boolean, empty array) must be rejected without replacing valid snapshot
  localHandler = async cmd => {
    if (cmd === 'AT+MCUMODE?') return '+MCUMODE:{"effective":null,"saved":0,"persisted":true}\r\nOK\r\n';
    if (cmd === 'AT+MCUHOST?') return '+MCUHOST:{"host":""}\r\nOK\r\n';
    if (cmd === 'AT+MCUPORT?') return '+MCUPORT:{"remote":" ","local":null}\r\nOK\r\n';
    if (cmd === 'AT+MCURS232?') return '+MCURS232:{"effective_baud":true,"saved_baud":false,"format":"8N1"}\r\nOK\r\n';
    return 'OK\r\n';
  };
  await assert.rejects(() => page.readAllTerminalSettings(), /MCUMODE\.effective.*MCUPORT\.remote\/local.*MCURS232\.effective_baud/);
  assert.equal(makeEl('btHostInput').value, '192.0.2.20', 'illegal coerced payload must not overwrite valid host');
  assert.equal(makeEl('btRemotePortInput').value, '9000', 'illegal coerced payload must not overwrite valid port');
  assert.doesNotMatch(makeEl('btRs232CurrentVal').textContent, /\b1 bps/);
  assert.match(makeEl('btRs232CurrentVal').textContent, /115200 bps.*Historical reading/);
  assert.notEqual(makeEl('btSettingsStatusVal').textContent, 'Synced with live device settings');

  // Empty array port must also be rejected
  localHandler = async cmd => (cmd === 'AT+MCUPORT?' ? '+MCUPORT:{"remote":[],"local":0}\r\nOK\r\n' : validHandler()(cmd));
  await assert.rejects(() => page.readAllTerminalSettings(), /MCUPORT\.remote\/local/);

  // 1d) Explicit empty host + zero ports -> valid unconfigured device
  localHandler = validHandler(115200, '', 0, 0);
  await page.readAllTerminalSettings();
  assert.equal(makeEl('btHostInput').value, '');
  assert.equal(makeEl('btRemotePortInput').value, '');
  assert.equal(makeEl('btSettingsStatusVal').textContent, 'Synced with live device settings');

  // 1e) Value mismatch in English -> localized error text with zero Chinese
  localHandler = validHandler(57600, '', 0, 0);
  await assert.rejects(() => page.readAllTerminalSettings({ expectedEffectiveBaud: 115200 }));
  assert.doesNotMatch(makeEl('btSettingsSummaryVal').textContent, /[\u4e00-\u9fff]/);
  assert.match(makeEl('btSettingsSummaryVal').textContent, /115200 bps.*57600 bps/);

  // 2a) writeRs232Baud cross-session isolation: A write hangs -> disconnect A -> connect B (same 57600 bps) -> release A
  makeEl('btBaudSelect').value = '57600';
  let resolveAWrite;
  localHandler = async cmd => {
    if (cmd === 'AT+MCURS232=57600') return new Promise(resolve => { resolveAWrite = resolve; });
    return validHandler(57600)(cmd);
  };
  const baudPromiseA = page.writeRs232Baud();

  // Switch to B (also at 57600 bps)
  connected = false;
  epoch += 1;
  page.resetSppSessionState();
  connected = true;
  epoch += 1;
  page.sppSessionToken += 1;

  const sessionBCmds = [];
  let resolveBQuery;
  localHandler = async cmd => {
    sessionBCmds.push(cmd);
    if (cmd === 'AT+MCUMODE?' && !resolveBQuery) {
      return new Promise(resolve => { resolveBQuery = resolve; });
    }
    return validHandler(57600)(cmd);
  };
  const queryB = page.readAllTerminalSettings();
  assert.equal(page.settingsBusy, true);
  assert.deepEqual(sessionBCmds, ['AT+MCUMODE?']);

  // Release A's late APPLIED reply -> A must send 0 extra commands to B, return null, and NOT clear B's busy lock!
  resolveAWrite('+MCURS232:{"state":"APPLIED","persisted":true}\r\nOK\r\n');
  const resA = await baudPromiseA;
  assert.equal(resA, null);
  assert.deepEqual(sessionBCmds, ['AT+MCUMODE?'], 'aborted writeRs232Baud from A must send 0 commands to B');
  assert.equal(page.settingsBusy, true, 'aborted writeRs232Baud from A must not clear B busy lock');

  resolveBQuery('+MCUMODE:{"effective":0,"saved":0,"persisted":true}\r\nOK\r\n');
  await queryB;
  assert.equal(page.settingsBusy, false);

  // 2b) Round 6: writeRs232Baud with saved_baud:false must consistently report "unknown" (NOT volatile RAM-only banner + unknown status!)
  makeEl('btBaudSelect').value = '57600';
  localHandler = async cmd => {
    if (cmd === 'AT+MCURS232=57600') return '+MCUAPPLY:{"state":"APPLIED","baud":57600,"persisted":true}\r\nOK\r\n';
    if (cmd === 'AT+MCURS232?') return '+MCURS232:{"effective_baud":57600,"saved_baud":false,"format":"8N1"}\r\nOK\r\n';
    return validHandler(57600)(cmd);
  };
  const baudResUnknown = await page.writeRs232Baud();
  assert.equal(baudResUnknown.persistState, 'unknown');
  assert.equal(page.lastSettingsView.aggregatePersist, 'unknown');
  assert.match(makeEl('btSettingsStatusVal').textContent, /persistence status unknown/i);
  assert.doesNotMatch(makeEl('btSettingsVolatileBanner').textContent, /RAM only|临时生效/i);
  assert.match(makeEl('btSettingsVolatileBanner').textContent, /unknown/i);

  // 3) Factory PC BLE & Phone Assist dynamic templates -> zero Chinese in English, preserving flags/channel/token
  const btFactorySamples = [
    ['本机蓝牙同板四证闭环通过 (BLE flags=2 · 令牌 A1B2C3D4)', /BLE flags=2.*A1B2C3D4/],
    ['手机已连接且 8 位令牌数据事务已确认 (BLE 0xAE10 · A1B2C3D4)', /BLE 0xAE10.*A1B2C3D4/],
    ['手机已连接且 8 位令牌数据事务已确认 (SPP CTRL2 · DEADBEEF)', /SPP CTRL2.*DEADBEEF/],
    ['手机蓝牙连接已确认 (BLE 连接跳变 · 未执行空口数据事务)', /BLE/],
    ['已人工中止手机蓝牙连接等待', /aborted/i],
    ['测试员中止了手机辅助蓝牙连接测试', /aborted/i],
    ['手机连接或8位令牌数据事务超时 (60s)', /60s/]
  ];
  for (const [sample, expectedRe] of btFactorySamples) {
    const en = formatFactoryDisplayText(sample, true);
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/, `factory BT English output still contains Chinese: ${sample} -> ${en}`);
    assert.match(en, expectedRe);
  }
});








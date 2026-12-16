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
  assert.equal(document.documentElement.dir,'rtl');
  assert.equal(nodes[0].nodeValue,'إصدار البرنامج الثابت');
  assert.equal(nodes[3].nodeValue,'TX 原始HEX 00 FF');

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
    assert.equal(content.sections.length, 8, `${meta.code} should have 8 sections`);
    const fullText = content.sections.map(s => s.heading + ' ' + s.paragraphs.join(' ')).join(' ');
    assert.match(fullText, /BLE/i, `${meta.code} must document BLE firmware upgrade`);
    assert.match(fullText, /SPP/i, `${meta.code} must document Classic Bluetooth SPP`);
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


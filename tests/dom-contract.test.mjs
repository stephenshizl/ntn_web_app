import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { RS232_BAUD_RATES } from "../src/protocol.js";

test("脚本引用的控件ID都存在于页面", async () => {
  const [html, script] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../src/app.js", import.meta.url), "utf8")
  ]);
  const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]));
  const usedIds = new Set([...script.matchAll(/byId\(["']([^"']+)["']\)/g)].map(match => match[1]));
  const missing = [...usedIds].filter(id => !htmlIds.has(id));
  assert.deepEqual(missing, []);
});

test("RS232 波特率下拉框与共享 7 档常量一致", async () => {
  const [html, btJs, factoryJs] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../src/bt-page.js", import.meta.url), "utf8"),
    readFile(new URL("../src/factory-test.js", import.meta.url), "utf8")
  ]);
  const expected = RS232_BAUD_RATES.map(String);
  assert.deepEqual(expected, ["9600", "19200", "38400", "57600", "115200", "128000", "256000"]);
  const extractSelectOptions = (text, id) => {
    const match = text.match(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`));
    assert.ok(match, `missing select#${id}`);
    return [...match[1].matchAll(/<option(?:\s+value="(\d+)")?(?:\s+selected)?>(?:(\d+))?<\/option>/g)]
      .map(m => m[1] || m[2]);
  };
  assert.deepEqual(extractSelectOptions(html, "baudSelect"), expected);
  assert.deepEqual(extractSelectOptions(html, "newBaudSelect"), expected);
  assert.deepEqual(extractSelectOptions(btJs, "btBaudSelect"), expected);
  assert.deepEqual(extractSelectOptions(factoryJs, "factoryBaudSelect"), expected);
});

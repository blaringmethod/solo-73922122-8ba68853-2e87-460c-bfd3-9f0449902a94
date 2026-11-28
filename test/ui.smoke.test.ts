/**
 * 网页级冒烟测试（jsdom）：
 * 在无浏览器环境下加载 vite build 产物，模拟“试排 → 改休止 → 旧样标红 → 再试排 → 恢复”完整流程。
 * 运行前需先 npm run build。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');

let dom: JSDOM;
let document: Document;
let window: Window & typeof globalThis;

function click(selector: string): void {
  const el = document.querySelector<HTMLButtonElement>(selector)!;
  assert.ok(el, `找不到按钮 ${selector}`);
  assert.equal(el.disabled, false, `${selector} 不应被禁用`);
  el.click();
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

before(() => {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const jsFile = readFileSync(join(distDir, 'assets', readAssetsJsName()), 'utf8');
  dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  window = dom.window as unknown as Window & typeof globalThis;
  document = window.document;
  window.localStorage.clear();
  // 打印方法 jsdom 未实现，打桩
  (window as unknown as { print: () => void }).print = () => {};
  window.eval(jsFile);
});

function readAssetsJsName(): string {
  const files = readdirSync(join(distDir, 'assets'));
  const name = files.find((f) => f.endsWith('.js'));
  if (!name) throw new Error('dist/assets 下未找到构建产物 JS，请先运行 npm run build');
  return name;
}

after(() => {
  dom.window.close();
});

test('首次渲染：四个区块齐全，初始无校样、无提示卡', () => {
  assert.ok(document.querySelector('h1')?.textContent?.includes('纸谱排版'));
  const cards = document.querySelectorAll('.card');
  assert.equal(cards.length, 4);
  assert.match(document.querySelector('.proof-card')?.textContent ?? '', /尚未生成校样/);
  assert.match(document.querySelector('.cue-card')?.textContent ?? '', /先试排出校样/);
  // 演奏次序默认 7 个行号 → 6 步休止输入
  assert.equal(document.querySelectorAll('.rest-table tbody tr').length, 6);
});

test('试排成功：生成 2 组校样，打印按钮可用', () => {
  click('button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);
  const spreads = document.querySelectorAll('.spread');
  assert.equal(spreads.length, 2); // 6 行、每组上限 4 → 2 组
  // 第二组仅 2 行 → 右页留空
  assert.ok(document.querySelectorAll('.page.blank').length >= 1);
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, false);
  // 跳转表：6→1 一步，需 4 拍、休止 4 拍，判定够用
  const rows = [...document.querySelectorAll('.jump-table tbody tr')].map((r) => r.textContent);
  assert.equal(rows.length, 1);
  assert.match(rows[0]!, /够用/);
});

test('把休止从 4 改成 0：旧校样保留并标红，打印被禁用', () => {
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  assert.equal(restInputs.length, 6);
  setInputValue(restInputs[5]!, '0'); // 最后一步 6→1 的休止
  const banner = document.querySelector('.proof-card .banner')?.textContent ?? '';
  assert.match(banner, /旧校样，不可打印/);
  assert.match(banner, /6 行 → 第 1 行|1 行/);
  // 跳转表对应行标红
  const failRow = document.querySelector('.jump-table tr.fail');
  assert.ok(failRow, '应有一行标红的失败跳转');
  assert.match(failRow.textContent ?? '', /来不及/);
  // 跨页上的红色提示
  assert.ok(document.querySelector('.jump-flag'));
  // 打印按钮禁用
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, true);
});

test('用新拍数重排：无解时提示且旧样保留', () => {
  click('section:nth-child(2) button.primary');
  const msg = document.querySelectorAll('.hint.error');
  assert.ok(msg.length >= 1);
  assert.match(msg[msg.length - 1]!.textContent ?? '', /无解/);
  // 旧校样仍在，仍是不可打印状态
  assert.equal(document.querySelectorAll('.spread').length, 2);
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, true);
});

test('把休止恢复为 4 并重新试排：成功后才可打印', () => {
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  setInputValue(restInputs[5]!, '4');
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, false);
  assert.equal(document.querySelector('.jump-table tr.fail'), null);
});

test('改动行数后旧样同样判定为过期', () => {
  const nInput = document.querySelector<HTMLInputElement>('.grid3 input');
  setInputValue(nInput!, '8');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /旧校样，不可打印/);
  assert.match(document.querySelector('.cue-card .banner')?.textContent ?? '', /不可打印/);
});

/* ---------------- 提示卡流程 ---------------- */

function checkbox(role: 'tagged' | 'candidate', line: number): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>(`input[data-role="${role}"][data-line="${line}"]`);
  assert.ok(el, `找不到 ${role} 第 ${line} 行勾选框`);
  return el!;
}

function cuePrintButton(): HTMLButtonElement | null {
  const body = document.querySelector('.cue-card-body');
  if (!body) return null;
  const buttons = [...body.querySelectorAll<HTMLButtonElement>('.btn-row button')];
  return buttons.find((b) => b.textContent?.includes('打印')) ?? null;
}

function cueCompute(): void {
  click('.cue-card > .cue-select button.primary');
}

test('提示卡：已贴签即可用时补签 0 枚，列出每种查法与去向，标记可打印', () => {
  // 此时校样已被上一步改行数弄旧；先恢复为 6 行并重排
  setInputValue(document.querySelector<HTMLInputElement>('.grid3 input')!, '6');
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);

  // 勾选第 2 行为已贴签；第 1 行作为候选
  checkbox('tagged', 2).click();
  checkbox('candidate', 1).click();
  assert.equal(checkbox('candidate', 2).disabled, true, '已贴签行不应再作为候选');

  cueCompute();
  const body = document.querySelector('.cue-card-body')!;
  assert.match(body.textContent ?? '', /无需补签/);
  // 每种查法的去向表
  const lookupRows = body.querySelectorAll('.cue-table tbody tr');
  assert.ok(lookupRows.length > 0);
  const text = body.textContent ?? '';
  assert.match(text, /当前行/);
  assert.match(text, /收尾/);
  assert.match(text, /无签/);
  assert.match(text, /第 1 组 · 左页/);
  // 可打印按钮存在且可用
  const printBtn = cuePrintButton();
  assert.ok(printBtn);
  assert.equal(printBtn!.disabled, false);
});

test('提示卡：补签一枚最少，并标明组号、左右页、行号', () => {
  // 改用能体现“最少补签”的演奏次序 3,6,5,5,2,3,1（6 行、每页 2 行、T=4）
  const orderInput = document.querySelector<HTMLTextAreaElement>('.order-label textarea')!;
  setInputValue(orderInput, '3,6,5,5,2,3,1');
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  assert.equal(restInputs.length, 6);
  for (const input of restInputs) setInputValue(input, '4');
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);

  // 已贴签 1、4；候选 2、3、5、6
  for (const line of [1, 4]) checkbox('tagged', line).click();
  for (const line of [2, 3, 5, 6]) checkbox('candidate', line).click();
  cueCompute();

  const body = document.querySelector('.cue-card-body')!;
  assert.match(body.textContent ?? '', /补签 1 枚/);
  const added = [...body.querySelectorAll('.added-table tbody tr')].map((r) => r.textContent);
  assert.equal(added.length, 1);
  assert.match(added[0]!, /第 5 行/);
  assert.match(added[0]!, /第 2 组/);
  assert.match(added[0]!, /左页/);
  assert.equal(cuePrintButton()!.disabled, false);
});

test('提示卡：改动选签后旧卡立即不可打印，重算后恢复', () => {
  checkbox('candidate', 6).click();
  const body = document.querySelector('.cue-card-body')!;
  assert.match(body.textContent ?? '', /不相符，不可打印/);
  assert.equal(cuePrintButton()!.disabled, true);
  // 旧卡仍保留供对照
  assert.ok(body.querySelector('.cue-table'));

  cueCompute();
  assert.equal(cuePrintButton()!.disabled, false);
});

test('提示卡无解：只用已贴签时同一查法有两个去向，指出两次演奏位置', () => {
  // 每行都顺序进行、T=4，校样必然可排；但次序 1,2,1,2 里
  // 第 2 行“无签/签 1”两个查法分别在不同位置出现两种去向，候选 1 不足以消除
  const orderInput = document.querySelector<HTMLTextAreaElement>('.order-label textarea')!;
  setInputValue(orderInput, '1,2,1,2');
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  assert.equal(restInputs.length, 3);
  for (const input of restInputs) setInputValue(input, '0');
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);

  // 清空上次的选签，只留候选第 1 行
  click('.cue-card > .cue-select .btn-row button:not(.primary)');
  checkbox('candidate', 1).click();
  cueCompute();

  const body = document.querySelector('.cue-card-body')!;
  assert.match(body.textContent ?? '', /无解/);
  const rows = [...body.querySelectorAll('.conflict-table tbody tr')];
  assert.ok(rows.length >= 1, '应列出歧义明细');
  assert.match(rows[0]!.textContent ?? '', /第 2 个行号/);
  assert.match(rows[0]!.textContent ?? '', /第 4 个行号/);
  assert.match(rows[0]!.textContent ?? '', /收尾/);
  assert.equal(cuePrintButton(), null, '无解时不应出现可打印的提示卡按钮');
});

test('提示卡：改回可解次序后重算成功，打印恢复', () => {
  click('.cue-card > .cue-select .btn-row button:not(.primary)');
  const orderInput = document.querySelector<HTMLTextAreaElement>('.order-label textarea')!;
  setInputValue(orderInput, '1,2,3,4,5,6,1');
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  for (const input of restInputs) setInputValue(input, '0');
  setInputValue(restInputs[5]!, '4');
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);

  checkbox('tagged', 2).click();
  cueCompute();
  assert.match(document.querySelector('.cue-card-body')?.textContent ?? '', /无需补签/);
  assert.equal(cuePrintButton()!.disabled, false);
});

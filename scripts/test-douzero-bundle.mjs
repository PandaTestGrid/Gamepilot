#!/usr/bin/env node
/** Evaluate the actual offline IIFE artifact; this is not browser visual verification. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const requireDesktop = createRequire(resolve(root, 'apps/desktop/package.json'));
const { JSDOM, VirtualConsole } = requireDesktop('jsdom');
const [script, css] = await Promise.all([
  readFile(resolve(root, 'extension-build/douzero/assistant.js'), 'utf8'),
  readFile(resolve(root, 'extension-build/douzero/assistant.css'), 'utf8'),
]);
assert(script.length > 1000, 'missing real React bundle');
assert(!script.includes('process.env'), 'bundle retains unbound Node environment expressions');
assert(css.includes('.gp-button') && css.includes('.gp-select') && css.includes('.gp-input'), 'shared host control styles absent');
const failures = [];
const console = new VirtualConsole();
console.on('jsdomError', error => failures.push(String(error)));
console.on('error', (...args) => failures.push(args.map(String).join(' ')));
const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
  runScripts: 'outside-only', url: 'https://extension.invalid/', pretendToBeVisual: true,
  virtualConsole: console,
  // No resources option: jsdom never fetches scripts, styles or images.
});
const { window } = dom;
const calls = [];
let contextListener = null;
let unsubscribed = false;
window.gamepilot = {
  context: { device: { id: 'test-device', name: '测试设备' } },
  invoke: async (method, params) => {
    calls.push({ method, params });
    if (method === 'storage.get') return { value: null };
    if (method === 'vision.models') return { models: [{ id: 'cards', name: '牌面模型测试', classes: ['3', '小王'] }] };
    if (method === 'storage.set') return { saved: true };
    throw new Error(`unexpected initial RPC: ${method}`);
  },
  onContextChanged: listener => { contextListener = listener; return () => { unsubscribed = true; contextListener = null; }; },
};
window.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
window.HTMLCanvasElement.prototype.getContext = function () {
  return { clearRect() {}, drawImage() {}, strokeRect() {}, fillRect() {}, fillText() {}, setLineDash() {} };
};
const wait = () => new Promise(resolveWait => setTimeout(resolveWait, 50));
try {
  assert.equal(window.process, undefined);
  assert.equal(window.require, undefined);
  window.eval(script);
  await wait(); await wait();
  const main = window.document.querySelector('#root main.douzero-assistant');
  assert(main, 'React root failed to mount actual application');
  assert(main.textContent.includes('测试设备'), 'initial host device context absent');
  const model = window.document.querySelector('select[aria-label="牌面模型"]');
  assert(model && [...model.options].some(option => option.textContent === '牌面模型测试'), 'model RPC options absent');
  assert.equal(window.document.querySelector('select[aria-label="设备"]'), null, 'extension must not duplicate host device picker');
  assert.equal(window.document.querySelector('select[aria-label="选择设备"]'), null);
  const buttons = [...main.querySelectorAll('button')];
  assert(buttons.length >= 4, 'toolbar controls missing');
  assert(buttons.every(button => button.classList.contains('gp-button')), 'a button bypasses shared host component');
  assert([...main.querySelectorAll('select')].every(select => select.classList.contains('gp-select')));
  assert([...main.querySelectorAll('input')].every(input => input.classList.contains('gp-input')));
  assert(calls.some(call => call.method === 'storage.get'));
  assert(calls.some(call => call.method === 'vision.models'));
  assert(!calls.some(call => ['vision.devices', 'vision.capture', 'vision.detect', 'model.infer'].includes(call.method)), 'unexpected auto capture/inference or device enumeration');
  assert.equal(typeof contextListener, 'function');
  contextListener({ device: { id: 'second-device', name: '切换设备' } });
  await wait();
  assert(main.textContent.includes('切换设备'), 'live host context not rendered');
  window.dispatchEvent(new window.Event('pagehide'));
  await wait();
  assert.equal(window.document.getElementById('root').children.length, 0, 'pagehide did not unmount React');
  assert(unsubscribed, 'host context subscriber not cleaned up');
  assert.deepEqual(failures, [], 'artifact emitted runtime/console errors');
  process.stdout.write(JSON.stringify({ passed: true, scriptBytes: Buffer.byteLength(script), cssBytes: Buffer.byteLength(css),
    buttons: buttons.length, calls: calls.map(call => call.method), mountedActualIife: true, pagehideCleanup: true,
    visualVerification: false }, null, 2) + '\n');
} finally {
  dom.window.close();
}

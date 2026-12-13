import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import config from './eslint.config.js';

const ruleId = 'gamepilot/no-native-dialogs';
const dialogConfig = config.find((entry) => entry.rules?.[ruleId]);
assert.ok(dialogConfig, 'native dialog guard must be registered in the shipped config');
const linter = new Linter();
const isolatedConfig = [
  { files: ['**/*.{js,jsx,ts,tsx}'], languageOptions: { parser: tseslint.parser } },
  dialogConfig,
];
function lint(code, filename = 'src/lib/dialog-guard.ts') {
  const messages = linter.verify(code, isolatedConfig, { filename });
  assert.equal(
    messages.some((message) => message.fatal),
    false,
    JSON.stringify(messages),
  );
  return messages.filter((message) => message.ruleId === ruleId);
}

for (const name of ['alert', 'confirm', 'prompt']) {
  for (const call of [
    `${name}('message')`,
    `${name}?.('message')`,
    ...['window', 'globalThis', 'self'].flatMap((root) => [
      `${root}.${name}('message')`,
      `${root}['${name}']('message')`,
      `${root}[\`${name}\`]('message')`,
      `${root}?.['${name}']?.('message')`,
      `(${root}.${name} as Function)('message')`,
      `${root}.${name}!('message')`,
    ]),
  ]) {
    test(`rejects browser call: ${call}`, () => {
      const messages = lint(call);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].messageId, 'browser');
    });
  }
}

for (const name of ['message', 'ask', 'confirm']) {
  for (const code of [
    `import { ${name} } from '@tauri-apps/plugin-dialog';`,
    `import { ${name} as nativeDialog, open } from '@tauri-apps/plugin-dialog';`,
    `import * as dialog from '@tauri-apps/plugin-dialog'; dialog.${name}('message');`,
    `import * as dialog from '@tauri-apps/plugin-dialog'; dialog['${name}']?.('message');`,
  ]) {
    test(`rejects Tauri dialog: ${code}`, () => {
      const messages = lint(code);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].messageId, 'tauri');
    });
  }
}

for (const code of [
  "import { open, save } from '@tauri-apps/plugin-dialog'; open(); save();",
  "import * as dialog from '@tauri-apps/plugin-dialog'; dialog.open(); dialog['save']();",
  "import { confirm } from './app-dialog'; confirm();",
  'const confirm = () => true; confirm();',
  'function run(alert: () => void) { alert(); }',
  'function run(window: { confirm(): boolean }) { window.confirm(); }',
  'function run(globalThis: { prompt(): string }) { globalThis.prompt(); }',
  'function run(self: { alert(): void }) { self.alert(); }',
  'const service = { confirm() {} }; service.confirm();',
  "vi.spyOn(window, 'confirm').mockReturnValue(true);",
  'window.confirm = vi.fn();',
  'const original = window.confirm;',
  "import type { message } from '@tauri-apps/plugin-dialog';",
  "import { type confirm } from '@tauri-apps/plugin-dialog';",
]) {
  test(`allows non-native calls, mocks, or file pickers: ${code}`, () => {
    assert.deepEqual(lint(code), []);
  });
}

for (const filename of [
  'src/lib/dialog.test.ts',
  'src/components/Dialog.spec.tsx',
  'src/components/Dialog.confirm.test.tsx',
  'src/__tests__/dialog.ts',
  'src/__mocks__/dialog.ts',
  'src/test/setup.ts',
  'src/tests/dialog.ts',
  'src/test-setup.ts',
]) {
  test(`allows test spy/mock and calls: ${filename}`, () => {
    assert.deepEqual(
      lint(
        "import { confirm } from '@tauri-apps/plugin-dialog'; vi.spyOn(window, 'confirm'); window.confirm(); globalThis['alert'](); prompt();",
        filename,
      ),
      [],
    );
  });
}

for (const filename of ['src/lib/dialog.ts', 'src/components/Dialog.tsx', 'src/lib/dialog.js']) {
  test(`guard applies to business source: ${filename}`, () => {
    assert.equal(lint('window.confirm()', filename).length, 1);
  });
}

test('shipped config enables the guard without replacing existing import boundaries', async () => {
  const cwd = path.dirname(fileURLToPath(import.meta.url));
  const eslint = new ESLint({ cwd });
  for (const filename of [
    'src/lib/dialog.ts',
    'src/components/Dialog.tsx',
    'src/features/device/dialog.ts',
  ]) {
    const resolved = await eslint.calculateConfigForFile(path.join(cwd, filename));
    assert.equal(resolved.rules[ruleId][0], 2);
    if (!filename.startsWith('src/lib/')) {
      assert.equal(resolved.rules['no-restricted-imports'][0], 2);
    }
  }
  const testConfig = await eslint.calculateConfigForFile(path.join(cwd, 'src/lib/dialog.test.ts'));
  assert.equal(testConfig.rules[ruleId], undefined);
});

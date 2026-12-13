/**
 * 窗口外壳默认不可选中文字：拖动面板、滑动列表、按住画面时不该变成框选。
 * 只有输入控件、代码/日志块、报警文案和显式 `select-text` 的内容能选中。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const base = css.slice(css.indexOf('@layer base'));

describe('桌面壳的文字选择', () => {
  it('窗口默认不选中文字', () => {
    expect(base).toMatch(/html,\s*body\s*\{[^}]*user-select:\s*none;/);
    expect(base).toMatch(/html,\s*body\s*\{[^}]*-webkit-user-select:\s*none;/);
  });

  it('输入控件、代码与报警文案仍可选中', () => {
    expect(base).toMatch(/\binput,[\s\S]*?\btextarea,[\s\S]*?user-select:\s*text;/);
    expect(base).toMatch(/\bpre,[\s\S]*?\bcode,[\s\S]*?user-select:\s*text;/);
    expect(base).toMatch(/\[role='alert'\]/);
  });
});

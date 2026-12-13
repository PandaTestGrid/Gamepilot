import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/features/pikafish-extension/pikafish-panel.css', 'utf8');
function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('Pikafish platform panel chrome', () => {
  it('keeps the panel edge-to-edge; the side column is gapless sections split by thin dividers', () => {
    expect(rule('.pikafish-assistant')).toContain('padding: 0;');
    expect(rule('.pikafish-assistant')).toContain('gap: 0;');
    expect(rule('.pikafish-assistant .pikafish-layout')).toContain('gap: 0;');
    expect(css).not.toContain('.pikafish-assistant .toolbar');
    expect(css).not.toContain('.pikafish-settings');
    expect(rule('.pikafish-assistant .pikafish-side')).toContain('gap: 0;');
    expect(rule('.pikafish-assistant .pikafish-side')).not.toContain('padding');
    const control = readFileSync('src/features/pikafish-extension/pikafish-control.css', 'utf8');
    const start = control.indexOf('.pikafish-assistant .pikafish-card {');
    expect(start).toBeGreaterThanOrEqual(0);
    const card = control.slice(start, control.indexOf('}', start));
    expect(card).toContain('border-bottom: 1px solid var(--border);');
    expect(card).toContain('border-radius: 0;');
  });

  it('shows a continuous one-pixel divider before hover', () => {
    expect(rule('.pikafish-assistant .pikafish-separator::before')).toContain('background: var(--pikafish-line);');
    expect(rule('.pikafish-assistant .pikafish-separator-v::before')).toContain('width: 1px;');
    expect(rule('.pikafish-assistant .pikafish-separator-h::before')).toContain('height: 1px;');
  });
});

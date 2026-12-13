import { expect, it } from 'vitest';
import { compareExtensionVersions, isNewerExtensionVersion } from './extension-version';

it('compares dotted numeric versions instead of strings', () => {
  expect(compareExtensionVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
  expect(compareExtensionVersions('1.2', '1.2.0')).toBe(0);
  expect(compareExtensionVersions('1.0.0', '1.0.0-beta.1')).toBeGreaterThan(0);
  expect(isNewerExtensionVersion('2.0.0', '1.9.9')).toBe(true);
  expect(isNewerExtensionVersion('1.0.0', '1.0.0')).toBe(false);
});

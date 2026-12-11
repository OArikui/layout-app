import { describe, expect, it } from 'vitest';
import { validatePresetName } from '../../src/renderer/presets';

describe('validatePresetName', () => {
  it.each(['CON', 'nul', 'COM1', 'lpt9.txt', 'name.', 'name. ', 'プリセット.'])(
    'rejects invalid preset name %j',
    (name) => {
      expect(validatePresetName(name)).toBeNull();
    },
  );

  it.each(['name', 'my-layout', 'preset.日本語', '日本語', 'プリセット.夜', 'COM10', 'com0'])(
    'accepts valid preset name %j',
    (name) => {
      expect(validatePresetName(name)).toBe(name);
    },
  );
});

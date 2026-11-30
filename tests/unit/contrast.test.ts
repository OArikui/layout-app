import { describe, expect, it } from 'vitest';
import { contrastRatio, meetsWcagAA } from '../../src/renderer/theme/contrast';

describe('contrast', () => {
  it('computes ratio', () => {
    const r = contrastRatio('#ffffff', '#000000');
    expect(r).toBeGreaterThan(20);
  });
  it('warns below 4.5', () => {
    expect(meetsWcagAA('#777777', '#ffffff')).toBe(false);
    expect(meetsWcagAA('#000000', '#ffffff')).toBe(true);
  });
});

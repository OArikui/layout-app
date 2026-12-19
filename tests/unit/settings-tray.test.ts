// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildAppSections } from '../../src/renderer/settings/app-sections';

describe('closeToTray setting', () => {
  it('is exposed in General with default true and ja/en text', () => {
    const general = buildAppSections(['dark']).find((section) => section.id === 'general');
    const field = general?.fields.find((candidate) => candidate.key === 'closeToTray');
    expect(field?.type).toBe('boolean');
    expect(field?.default).toBe(true);
    expect(field?.label.ja.length).toBeGreaterThan(0);
    expect(field?.label.en.length).toBeGreaterThan(0);
    expect(field?.description?.ja.length).toBeGreaterThan(0);
    expect(field?.description?.en.length).toBeGreaterThan(0);
  });
});

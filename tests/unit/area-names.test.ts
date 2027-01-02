import { describe, expect, it } from 'vitest';
import { areaDisplayNames } from '../../src/renderer/layout/area-names';

describe('areaDisplayNames', () => {
  it('keeps a single area at the module name', () => {
    expect(areaDisplayNames([{ id: 'a', baseLabel: 'メモ' }]).get('a')).toBe('メモ');
  });

  it('numbers duplicates (2), (3) in order', () => {
    const names = areaDisplayNames([
      { id: 'a', baseLabel: 'メモ' },
      { id: 'b', baseLabel: '時計' },
      { id: 'c', baseLabel: 'メモ' },
      { id: 'd', baseLabel: 'メモ' },
    ]);
    expect([...names.values()]).toEqual(['メモ', '時計', 'メモ (2)', 'メモ (3)']);
  });

  it('renumbers with no gaps after one closes', () => {
    const names = areaDisplayNames([
      { id: 'a', baseLabel: 'メモ' },
      { id: 'd', baseLabel: 'メモ' },
    ]);
    expect(names.get('d')).toBe('メモ (2)');
  });

  it('groups by displayed string across different modules', () => {
    const names = areaDisplayNames([
      { id: 'a', baseLabel: 'Note' },
      { id: 'b', baseLabel: 'Note' },
    ]);
    expect(names.get('b')).toBe('Note (2)');
  });

  it('avoids colliding with a module literally titled with a number', () => {
    const names = areaDisplayNames([
      { id: 'a', baseLabel: 'メモ (2)' },
      { id: 'b', baseLabel: 'メモ' },
      { id: 'c', baseLabel: 'メモ' },
    ]);
    expect(new Set(names.values()).size).toBe(3);
    expect(names.get('c')).toBe('メモ (3)');
  });
});

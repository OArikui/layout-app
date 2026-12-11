// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  cloneWithNewIds,
  findArea,
  flipHeader,
  joinAreas,
  revealHeader,
  setHeader,
  singleAreaRoot,
  splitArea,
  swapAreas,
} from '../../../src/renderer/layout/ops';
import { listAreas } from '../../../src/renderer/layout/geometry';
import { Store, parseState } from '../../../src/renderer/layout/store';
import type { AreaNode, HeaderMode, HeaderSide, LNode } from '../../../src/renderer/layout/types';
import { createFakeHost } from '../fake-host';

const area = (id: string, header?: HeaderMode, headerSide?: HeaderSide): AreaNode => ({
  kind: 'area',
  id,
  editor: 'note',
  state: { text: 'hi' },
  ...(header === undefined ? {} : { header }),
  ...(headerSide === undefined ? {} : { headerSide }),
});

const split = (a: LNode, b: LNode): LNode => ({
  kind: 'split',
  id: 's',
  dir: 'row',
  ratio: 0.5,
  a,
  b,
});

const onlyArea = (root: LNode): AreaNode => {
  const a = listAreas(root)[0];
  if (!a) throw new Error('no area');
  return a;
};

describe('headerSide: setHeader / revealHeader / flipHeader matrix', () => {
  it('top -> hidden -> reveal restores top', () => {
    const root = area('a', 'top');
    const hidden = setHeader(root, 'a', 'hidden');
    expect(findArea(hidden, 'a')).toMatchObject({ header: 'hidden', headerSide: 'top' });

    const shown = revealHeader(hidden, 'a');
    expect(findArea(shown, 'a')).toMatchObject({ header: 'top', headerSide: 'top' });
  });

  it('bottom -> hidden -> reveal restores bottom', () => {
    const root = area('a', 'bottom');
    const hidden = setHeader(root, 'a', 'hidden');
    expect(findArea(hidden, 'a')).toMatchObject({ header: 'hidden', headerSide: 'bottom' });

    const shown = revealHeader(hidden, 'a');
    expect(findArea(shown, 'a')).toMatchObject({ header: 'bottom', headerSide: 'bottom' });
  });

  it('a hidden header without headerSide reveals at the top (legacy data)', () => {
    const hidden = area('a', 'hidden');
    expect(findArea(hidden, 'a')?.headerSide).toBeUndefined();
    const shown = revealHeader(hidden, 'a');
    expect(findArea(shown, 'a')?.header).toBe('top');
  });

  it('hidden -> hidden is a no-op and keeps the remembered side', () => {
    const hidden = setHeader(area('a', 'bottom'), 'a', 'hidden');
    expect(setHeader(hidden, 'a', 'hidden')).toBe(hidden);
    expect(findArea(hidden, 'a')).toMatchObject({ header: 'hidden', headerSide: 'bottom' });
  });

  it('revealing a visible header is a no-op', () => {
    const shown = area('a', 'bottom', 'bottom');
    expect(revealHeader(shown, 'a')).toBe(shown);
    const top = area('a', 'top');
    expect(revealHeader(top, 'a')).toBe(top);
  });

  it('shown modes keep headerSide in sync', () => {
    const root = area('a');
    const bottom = setHeader(root, 'a', 'bottom');
    expect(findArea(bottom, 'a')).toMatchObject({ header: 'bottom', headerSide: 'bottom' });
    const top = setHeader(bottom, 'a', 'top');
    expect(findArea(top, 'a')).toMatchObject({ header: 'top', headerSide: 'top' });
    // A legacy top header without headerSide stays untouched.
    const legacyTop = area('a', 'top');
    expect(setHeader(legacyTop, 'a', 'top')).toBe(legacyTop);
  });

  it('flipping while hidden changes only the remembered side', () => {
    const hiddenBottom = setHeader(area('a', 'bottom'), 'a', 'hidden');
    const flipped = flipHeader(hiddenBottom, 'a');
    expect(findArea(flipped, 'a')).toMatchObject({ header: 'hidden', headerSide: 'top' });
    expect(findArea(flipped, 'a')?.header).toBe('hidden');
    expect(findArea(revealHeader(flipped, 'a'), 'a')?.header).toBe('top');
  });

  it('flipping a legacy hidden header chooses bottom first', () => {
    const hidden = area('a', 'hidden');
    const flipped = flipHeader(hidden, 'a');
    expect(findArea(flipped, 'a')).toMatchObject({ header: 'hidden', headerSide: 'bottom' });
    expect(findArea(revealHeader(flipped, 'a'), 'a')?.header).toBe('bottom');
  });

  it('flipping a shown header swaps the side', () => {
    const flipped = flipHeader(area('a', 'top'), 'a');
    expect(findArea(flipped, 'a')).toMatchObject({ header: 'bottom', headerSide: 'bottom' });
    const back = flipHeader(flipped, 'a');
    expect(findArea(back, 'a')).toMatchObject({ header: 'top', headerSide: 'top' });
  });
});

describe('headerSide copy sites', () => {
  it('survives split, join, swap, clone, single-window copy and snapshot', async () => {
    const hidden = area('a', 'hidden', 'bottom');
    const other = area('b', 'top');

    // split: the new area clones the source's header state.
    const splitRes = splitArea(hidden, 'a', 'row', 0.5, false);
    expect(splitRes).not.toBeNull();
    if (!splitRes) throw new Error('split failed');
    expect(
      listAreas(splitRes.root).every((x) => x.header === 'hidden' && x.headerSide === 'bottom'),
    ).toBe(true);

    // clone (used by workspace duplicate and presets).
    expect(listAreas(cloneWithNewIds(hidden)).every((x) => x.headerSide === 'bottom')).toBe(true);
    expect(singleAreaRoot(hidden).headerSide).toBe('bottom');

    // join: the kept area keeps its own header state.
    const joined = joinAreas(split(hidden, other), 'b', 'a');
    expect(joined).not.toBeNull();
    if (!joined) throw new Error('join failed');
    expect(onlyArea(joined)).toMatchObject({ header: 'hidden', headerSide: 'bottom' });

    // swap moves the area objects, so their header state moves with them.
    const swapped = swapAreas(split(hidden, other), 'a', 'b');
    expect(findArea(swapped, 'a')).toMatchObject({ header: 'hidden', headerSide: 'bottom' });

    // snapshot / undo / duplicate through the Store.
    const store = await Store.create(createFakeHost(), 'layout.header-side', {
      idFactory: (prefix) => `${prefix}${Math.random().toString(36).slice(2, 8)}`,
    });
    const id = listAreas(store.root).find((a) => a.editor === 'note')?.id;
    if (!id) throw new Error('note area not found');
    store.commit(setHeader(store.root, id, 'bottom'));
    store.commit(setHeader(store.root, id, 'hidden'));

    const snap = JSON.parse(store.snapshot()) as Array<{ root: LNode }>;
    const snapArea = listAreas(snap[0]!.root).find((x) => x.id === id);
    expect(snapArea).toMatchObject({ header: 'hidden', headerSide: 'bottom' });

    const copyId = store.duplicateWorkspace(store.active.id);
    const copy = store.state.workspaces.find((w) => w.id === copyId);
    expect(copy).toBeDefined();
    if (!copy) throw new Error('duplicate failed');
    const copyArea = listAreas(copy.root).find((x) => x.editor === 'note');
    expect(copyArea).toMatchObject({ header: 'hidden', headerSide: 'bottom' });
  });
});

describe('headerSide sanitisation and history', () => {
  it('drops an unknown headerSide but keeps the rest of the layout', () => {
    const corrupt = {
      version: 1,
      activeId: 'w',
      lang: 'ja',
      workspaces: [
        {
          id: 'w',
          name: 'W',
          root: {
            kind: 'area',
            id: 'a',
            editor: 'note',
            header: 'hidden',
            headerSide: 'left',
          },
        },
      ],
    };
    const parsed = parseState(JSON.stringify(corrupt));
    expect(parsed).not.toBeNull();
    if (!parsed) throw new Error('parse failed');
    const a = onlyArea(parsed.workspaces[0]!.root);
    expect(a.header).toBe('hidden');
    expect(a.headerSide).toBeUndefined();
    expect(a.id).toBe('a');
  });

  it('accepts a valid headerSide', () => {
    const state = {
      version: 1,
      activeId: 'w',
      lang: 'ja',
      workspaces: [{ id: 'w', name: 'W', root: area('a', 'hidden', 'bottom') }],
    };
    const parsed = parseState(JSON.stringify(state));
    expect(parsed).not.toBeNull();
    if (!parsed) throw new Error('parse failed');
    expect(onlyArea(parsed.workspaces[0]!.root).headerSide).toBe('bottom');
  });

  it('hide and reveal are single undo steps that restore header and side', async () => {
    const store = await Store.create(createFakeHost(), 'layout.header-undo', {
      idFactory: (prefix) => `${prefix}${Math.random().toString(36).slice(2, 8)}`,
    });
    const id = listAreas(store.root)[0]!.id;

    store.commit(setHeader(store.root, id, 'bottom'));
    store.commit(setHeader(store.root, id, 'hidden'));
    store.commit(revealHeader(store.root, id));
    expect(findArea(store.root, id)).toMatchObject({ header: 'bottom', headerSide: 'bottom' });

    store.undo();
    expect(findArea(store.root, id)).toMatchObject({ header: 'hidden', headerSide: 'bottom' });
    store.undo();
    expect(findArea(store.root, id)).toMatchObject({ header: 'bottom', headerSide: 'bottom' });
    store.undo();
    const initial = findArea(store.root, id);
    expect(initial?.header).toBeUndefined();
    expect(initial?.headerSide).toBeUndefined();

    store.redo();
    expect(findArea(store.root, id)).toMatchObject({ header: 'bottom', headerSide: 'bottom' });
    store.redo();
    expect(findArea(store.root, id)).toMatchObject({ header: 'hidden', headerSide: 'bottom' });
    store.redo();
    expect(findArea(store.root, id)).toMatchObject({ header: 'bottom', headerSide: 'bottom' });
  });
});

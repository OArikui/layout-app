// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerCommand } from '../../src/renderer/commands';
import { registerBuiltinEditors } from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import { createFakeHost } from './fake-host';

function hostWith(keymapText: string | null): ReturnType<typeof createFakeHost> {
  return createFakeHost({
    load: async (name) => (name === 'keymap' ? keymapText : null),
  });
}

describe('Keymap loader diagnostics', () => {
  beforeEach(() => {
    registerBuiltinEditors();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('reports missing keymap.json and keeps defaults', async () => {
    const keymap = new Keymap();
    await keymap.load(hostWith(null));
    expect(keymap.diagnostics()).toEqual({ status: 'missing', overrides: 0, issues: [] });
    expect(keymap.lookup('global', 'ctrl+,')?.command).toBe('app.settings');
  });

  it('accepts a UTF-8 BOM and CRLF and reports the override count', async () => {
    const text =
      '\uFEFF{\r\n' +
      '  "bindings": [\r\n' +
      '    { "key": "Ctrl+Alt+T", "command": "app.cycleTheme" },\r\n' +
      '    { "key": "x", "command": "refresh", "scope": "editor:info" }\r\n' +
      '  ]\r\n' +
      '}\r\n';
    const keymap = new Keymap();
    await keymap.load(hostWith(text));
    expect(keymap.diagnostics()).toEqual({ status: 'loaded', overrides: 2, issues: [] });
    expect(keymap.lookup('editor:info', 'x')?.command).toBe('refresh');
  });

  it('reports invalid JSON and wrong top-level shape, falling back to defaults', async () => {
    const broken = new Keymap();
    await broken.load(hostWith('{ not json'));
    expect(broken.diagnostics().status).toBe('invalid');
    expect(broken.diagnostics().issues[0]?.reason).toBe('json');
    expect(broken.lookup('global', 'ctrl+,')?.command).toBe('app.settings');

    const wrongShape = new Keymap();
    await wrongShape.load(hostWith('{"bindings": {}}'));
    expect(wrongShape.diagnostics().status).toBe('invalid');
    expect(wrongShape.diagnostics().issues[0]?.reason).toBe('shape');
  });

  it('reports per-entry problems and skips only those entries', async () => {
    const text = JSON.stringify({
      bindings: [
        { key: 'ctrl+shift', command: 'app.settings' },
        { key: 'z', command: 'refresh', scope: 'editor:missing' },
        { key: 'y', command: 'refresh', scope: 'window' },
        null,
        { key: 'w', command: 5 },
        { key: 'v', command: 'app.cycleTheme' },
      ],
    });
    const keymap = new Keymap();
    await keymap.load(hostWith(text));
    const diag = keymap.diagnostics();
    expect(diag.status).toBe('loaded');
    expect(diag.overrides).toBe(1);
    expect(diag.issues.map((issue) => [issue.index, issue.reason])).toEqual([
      [1, 'badKey'],
      [2, 'badScope'],
      [3, 'badScope'],
      [4, 'badEntry'],
      [5, 'badEntry'],
    ]);
    expect(keymap.lookup('global', 'v')?.command).toBe('app.cycleTheme');
    expect(keymap.lookup('global', 'ctrl+alt+t')?.command).toBe('app.cycleTheme');
  });

  it('drops unknown global/tabs commands after revalidation and keeps editor scopes', async () => {
    registerCommand({ id: 'app.testKnown', run: () => undefined });
    const text = JSON.stringify({
      bindings: [
        { key: 'a', command: 'app.testKnown' },
        { key: 'b', command: 'app.doesNotExist' },
        { key: 'c', command: 'app.doesNotExist', scope: 'tabs' },
        { key: 'c', command: 'app.doesNotExist', scope: 'editor:info' },
        { key: 'd', command: null },
      ],
    });
    const keymap = new Keymap();
    await keymap.load(hostWith(text));
    // Before command validation every structurally valid entry counts.
    expect(keymap.diagnostics().overrides).toBe(5);
    keymap.revalidateCommands();
    const diag = keymap.diagnostics();
    expect(diag.status).toBe('loaded');
    expect(diag.overrides).toBe(3);
    expect(diag.issues.map((issue) => [issue.index, issue.reason, issue.detail])).toEqual([
      [2, 'unknownCommand', 'app.doesNotExist'],
      [3, 'unknownCommand', 'app.doesNotExist'],
    ]);
    expect(keymap.lookup('global', 'a')?.command).toBe('app.testKnown');
    expect(keymap.lookup('global', 'b')).toBeUndefined();
    expect(keymap.lookup('global', 'ctrl+,')?.command).toBe('app.settings');
    expect(keymap.lookup('editor:info', 'c')?.command).toBe('app.doesNotExist');
    expect(keymap.lookup('global', 'd')).toBeUndefined();
  });
});

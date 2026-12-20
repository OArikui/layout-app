// キーマップ:既定 + エディタ宣言 + ユーザー上書き(keymap.json)
import { getCommand } from './commands';
import { editorRef, getEditor, listEditors } from './editors';
import type { HostAPI } from '../shared/host';

export interface Binding {
  key: string;
  /** null = 割り当て解除(ユーザー上書き用) */
  command: string | null;
  args?: Record<string, unknown>;
  /** 'global'(既定) または 'editor:<エディタID>' */
  scope?: string;
}

const MODS = ['ctrl', 'alt', 'shift', 'meta'] as const;
const ALIASES: Record<string, string> = {
  esc: 'escape',
  del: 'delete',
  pgup: 'pageup',
  pgdn: 'pagedown',
  pgdown: 'pagedown',
  spacebar: 'space',
  ' ': 'space',
  return: 'enter',
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'up',
  arrowdown: 'down',
  control: 'ctrl',
  cmd: 'meta',
  command: 'meta',
  option: 'alt',
};

/** 'Shift+F1' や 'ctrl+Space' を正規化('ctrl+alt+shift+meta+<key>' の順) */
export function normalizeCombo(s: string): string {
  const mods = new Set<string>();
  let key = '';
  for (const raw of s.toLowerCase().split('+')) {
    const p = raw.trim();
    if (!p) continue;
    const q = ALIASES[p] ?? p;
    if ((MODS as readonly string[]).includes(q)) mods.add(q);
    else key = q;
  }
  return [...MODS.filter((m) => mods.has(m)), key].filter(Boolean).join('+');
}

const CODE_MAP: Record<string, string> = {
  Space: 'space',
  Escape: 'escape',
  Enter: 'enter',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'delete',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Home: 'home',
  End: 'end',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  Slash: '/',
  Period: '.',
  Comma: ',',
};

function keyName(e: { code: string; key: string }): string | null {
  const { code, key } = e;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
  const mapped = CODE_MAP[code];
  if (mapped) return mapped;
  const k = key.toLowerCase();
  if (['control', 'shift', 'alt', 'meta', 'os', 'process', 'dead', 'unidentified'].includes(k)) return null;
  return ALIASES[k] ?? k;
}

export function comboFromEvent(e: {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): string | null {
  const key = keyName(e);
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  if (e.metaKey) parts.push('meta');
  parts.push(key);
  return parts.join('+');
}

/**
 * Bindings that only apply while a workspace tab has keyboard focus. The Screen looks up this
 * scope before `global`, so plain arrow keys keep working in editors and text fields.
 */
const TAB_DEFAULTS: Binding[] = [
  { key: 'left', command: 'workspace.tabFocusPrev', scope: 'tabs' },
  { key: 'right', command: 'workspace.tabFocusNext', scope: 'tabs' },
  { key: 'alt+left', command: 'workspace.tabMoveLeft', scope: 'tabs' },
  { key: 'alt+right', command: 'workspace.tabMoveRight', scope: 'tabs' },
  { key: 'shift+f10', command: 'workspace.tabMenu', scope: 'tabs' },
  { key: 'contextmenu', command: 'workspace.tabMenu', scope: 'tabs' },
];

const GLOBAL_DEFAULTS: Binding[] = [
  { key: 'ctrl+space', command: 'screen.maximizeArea' },
  { key: 'ctrl+shift+m', command: 'screen.maximizeArea' },
  { key: 'ctrl+alt+space', command: 'screen.fullscreenArea' },
  { key: 'f11', command: 'app.toggleWindowFullscreen' },
  { key: 'ctrl+z', command: 'app.undo' },
  { key: 'ctrl+shift+z', command: 'app.redo' },
  { key: 'ctrl+y', command: 'app.redo' },
  { key: 'ctrl+pageup', command: 'app.workspacePrev' },
  { key: 'ctrl+pagedown', command: 'app.workspaceNext' },
  { key: 'ctrl+shift+a', command: 'screen.areaMenu' },
  { key: 'shift+f10', command: 'screen.contextMenu' },
  { key: 'contextmenu', command: 'screen.contextMenu' },
  { key: 'ctrl+alt+h', command: 'screen.headerToggle' },
  { key: 'ctrl+alt+j', command: 'screen.headerFlip' },
  { key: 'ctrl+alt+n', command: 'screen.areaToWindow' },
  { key: 'ctrl+alt+t', command: 'app.cycleTheme' },
  { key: 'ctrl+shift+s', command: 'app.layoutDialog' },
  { key: 'ctrl+,', command: 'app.settings' },
  { key: 'ctrl+0', command: 'app.resetUiSize' },
  { key: 'ctrl+q', command: 'app.quit' },
];

export type KeymapStatus = 'missing' | 'loaded' | 'invalid';

export type KeymapIssueReason =
  | 'json'
  | 'shape'
  | 'badEntry'
  | 'badKey'
  | 'badScope'
  | 'unknownCommand';

export interface KeymapIssue {
  /** 1-based entry index in `bindings`, when the issue belongs to one entry. */
  index?: number;
  reason: KeymapIssueReason;
  detail?: string;
}

export interface KeymapDiagnostics {
  status: KeymapStatus;
  /** Number of accepted user overrides that are currently applied. */
  overrides: number;
  issues: KeymapIssue[];
}

function isValidKey(raw: string): boolean {
  const parts = raw
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;
  let keys = 0;
  for (const part of parts) {
    const token = ALIASES[part] ?? part;
    if ((MODS as readonly string[]).includes(token)) continue;
    keys += 1;
    if (
      !/^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|space|escape|enter|tab|backspace|delete|pageup|pagedown|home|end|left|right|up|down|contextmenu|[^a-z0-9])$/.test(
        token,
      )
    ) {
      return false;
    }
  }
  return keys === 1;
}

function isValidScope(scope: unknown): scope is string | undefined {
  if (scope === undefined) return true;
  if (typeof scope !== 'string') return false;
  if (scope === 'global' || scope === 'tabs') return true;
  if (!scope.startsWith('editor:')) return false;
  const id = scope.slice('editor:'.length);
  return id.length > 0 && getEditor(id) !== undefined;
}

export class Keymap {
  private defaults = new Map<string, Binding>();
  private user = new Map<string, Binding>();
  private rawUser: Array<{ binding: Binding; index: number }> = [];
  private loadedStatus: KeymapStatus = 'missing';
  private parseIssues: KeymapIssue[] = [];
  private diagnosticsState: KeymapDiagnostics = { status: 'missing', overrides: 0, issues: [] };

  private static k(scope: string, combo: string): string {
    return `${scope}|${normalizeCombo(combo)}`;
  }

  /** 既定を再構築する(エディタ/プラグインの登録後に呼ぶ) */
  rebuildDefaults(): void {
    this.defaults.clear();
    for (const b of GLOBAL_DEFAULTS) this.defaults.set(Keymap.k('global', b.key), b);
    for (const b of TAB_DEFAULTS) this.defaults.set(Keymap.k(b.scope ?? 'global', b.key), b);
    for (const def of listEditors()) {
      const editorId = editorRef(def);
      if (def.shortcut) {
        this.defaults.set(Keymap.k('global', def.shortcut), {
          key: def.shortcut,
          command: 'screen.setEditor',
          args: { editor: editorId },
        });
      }
      for (const b of def.keymap ?? []) {
        this.defaults.set(Keymap.k(`editor:${editorId}`, b.key), {
          ...b,
          scope: `editor:${editorId}`,
        });
      }
    }
  }

  setUser(bindings: Binding[]): void {
    this.user.clear();
    for (const b of bindings) this.user.set(Keymap.k(b.scope ?? 'global', b.key), b);
    this.updateDiagnostics(this.parseIssues);
  }

  /** Current state of keymap.json for the Settings > Keymap pane. */
  diagnostics(): KeymapDiagnostics {
    return {
      status: this.diagnosticsState.status,
      overrides: this.diagnosticsState.overrides,
      issues: this.diagnosticsState.issues.map((issue) => ({ ...issue })),
    };
  }

  /**
   * Validate global/tabs commands against the command registry and apply only valid
   * entries. Editor-scope commands are resolved dynamically by the active editor, so a
   * non-empty command string is accepted there without registry validation.
   */
  revalidateCommands(): void {
    const issues = [...this.parseIssues];
    const applied: Binding[] = [];
    for (const { binding, index } of this.rawUser) {
      const scope = binding.scope ?? 'global';
      if (scope !== 'global' && scope !== 'tabs') {
        applied.push(binding);
        continue;
      }
      if (binding.command === null) {
        applied.push(binding);
        continue;
      }
      if (!getCommand(binding.command)) {
        issues.push({ index, reason: 'unknownCommand', detail: binding.command });
        continue;
      }
      applied.push(binding);
    }
    this.user.clear();
    for (const binding of applied) this.user.set(Keymap.k(binding.scope ?? 'global', binding.key), binding);
    this.updateDiagnostics(issues);
    for (const issue of issues.slice(this.parseIssues.length)) {
      console.warn('keymap.json:', formatIssue(issue));
    }
  }

  private updateDiagnostics(issues: KeymapIssue[]): void {
    this.diagnosticsState = {
      status: this.loadedStatus,
      overrides: this.user.size,
      issues: issues.map((issue) => ({ ...issue })),
    };
  }

  /** ユーザー上書き → 既定 の順に探す。command が null なら未割り当て */
  lookup(scope: string, combo: string): Binding | undefined {
    const key = Keymap.k(scope, combo);
    const u = this.user.get(key);
    if (u) return u.command === null ? undefined : u;
    return this.defaults.get(key);
  }

  /** 既定のバインド一覧(設定画面や keymap.json の雛形用) */
  allDefaults(): Binding[] {
    return [...this.defaults.values()];
  }

  /** ユーザー上書き(keymap.json)の一覧。設定画面の既定/上書き表示に使う。 */
  allUser(): Binding[] {
    return [...this.user.values()];
  }

  async load(host: HostAPI): Promise<void> {
    this.rebuildDefaults();
    this.user.clear();
    this.rawUser = [];
    this.loadedStatus = 'missing';
    this.parseIssues = [];
    this.updateDiagnostics([]);
    let text: string | null;
    try {
      text = await host.load('keymap');
    } catch (err) {
      this.failLoad('json', err instanceof Error ? err.message : String(err));
      return;
    }
    if (text === null || text === undefined || text.trim().length === 0) return;
    // Strip a UTF-8 BOM (editors on Windows often add one); parse CRLF/whitespace normally.
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(clean);
    } catch (err) {
      this.failLoad('json', err instanceof Error ? err.message : String(err));
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.failLoad('shape');
      return;
    }
    const list = (parsed as { bindings?: unknown }).bindings;
    if (!Array.isArray(list)) {
      this.failLoad('shape');
      return;
    }
    const issues: KeymapIssue[] = [];
    const entries: Array<{ binding: Binding; index: number }> = [];
    list.forEach((candidate, i) => {
      const index = i + 1;
      if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
        issues.push({ index, reason: 'badEntry' });
        return;
      }
      const o = candidate as Record<string, unknown>;
      if (typeof o.key !== 'string') {
        issues.push({ index, reason: 'badKey', detail: String(o.key) });
        return;
      }
      if (!isValidKey(o.key)) {
        issues.push({ index, reason: 'badKey', detail: o.key });
        return;
      }
      if (o.command !== null && (typeof o.command !== 'string' || o.command.trim().length === 0)) {
        issues.push({ index, reason: 'badEntry', detail: 'command' });
        return;
      }
      if (!isValidScope(o.scope)) {
        issues.push({
          index,
          reason: 'badScope',
          detail: o.scope === undefined ? '' : String(o.scope),
        });
        return;
      }
      if (o.args !== undefined && (typeof o.args !== 'object' || o.args === null || Array.isArray(o.args))) {
        issues.push({ index, reason: 'badEntry', detail: 'args' });
        return;
      }
      const binding: Binding = {
        key: o.key,
        command: o.command as string | null,
      };
      if (o.args !== undefined) binding.args = o.args as Record<string, unknown>;
      if (o.scope !== undefined) binding.scope = o.scope as string;
      entries.push({ binding, index });
    });
    this.loadedStatus = 'loaded';
    this.parseIssues = issues;
    this.rawUser = entries;
    this.setUser(entries.map((entry) => entry.binding));
    for (const issue of issues) console.warn('keymap.json:', formatIssue(issue));
  }

  private failLoad(reason: 'json' | 'shape', detail?: string): void {
    this.loadedStatus = 'invalid';
    const issue: KeymapIssue = detail === undefined ? { reason } : { reason, detail };
    this.parseIssues = [issue];
    this.updateDiagnostics(this.parseIssues);
    console.warn('keymap.json:', formatIssue(issue));
  }
}

function formatIssue(issue: KeymapIssue): string {
  const where = issue.index !== undefined ? `entry ${issue.index}: ` : '';
  const detail = issue.detail !== undefined ? ` (${issue.detail})` : '';
  return `${where}${issue.reason}${detail}`;
}
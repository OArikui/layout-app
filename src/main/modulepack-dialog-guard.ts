/**
 * Shared native-dialog guard for user-chosen files (M3c-5) and folders
 * (M4c). One guard instance is shared by both controllers in production,
 * so the dialog budget is spent across `files` and `folders` together:
 * one dialog globally at a time, 10 per minute per pack, and 3
 * consecutive cancels impose a 30 s cooldown (all `rate-limited`). If
 * the pack is unloaded (`abortPack`) or `isStillValid` turns false while
 * the dialog is up, the selection is discarded (`disposed`) instead of
 * handing a handle to a pack that is no longer running.
 */

export const DIALOG_RATE_PER_MINUTE = 10;
export const DIALOG_CANCEL_LIMIT = 3;
export const DIALOG_CANCEL_COOLDOWN_MS = 30_000;
export const DIALOG_MAX_TITLE_LENGTH = 120;

/** Options handed to the injected native dialog (Electron-free shape). */
export interface ModulePackDialogOptions {
  title?: string;
  defaultPath?: string;
  properties?: string[];
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface ModulePackOpenDialogResult {
  canceled: boolean;
  filePaths: string[];
}

/**
 * Guard refusal. Callers translate it into their own failure type; the
 * reason and message never carry a path or file name.
 */
export class ModulePackDialogFailure extends Error {
  readonly reason: 'rate-limited' | 'disposed';
  constructor(reason: 'rate-limited' | 'disposed', message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * The dialog title is host-built from the manifest name; strip control
 * characters anyway and cap it so a long pack name cannot take over.
 */
export function sanitizeDialogTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const clean = [...title]
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .slice(0, DIALOG_MAX_TITLE_LENGTH)
    .trim();
  return clean.length > 0 ? clean : undefined;
}

export interface ModulePackDialogGuard {
  /**
   * Runs one native dialog under the global single-dialog rule and the
   * per-pack budget. `isCancelled` judges the result for the cancel
   * streak; `isStillValid` is re-checked after the dialog closes
   * (served + permission still held). Errors from `show` itself are
   * rethrown unchanged for the caller to translate.
   */
  run<T>(
    packId: string,
    show: () => Promise<T>,
    isCancelled: (result: T) => boolean,
    isStillValid: () => boolean,
  ): Promise<T>;
  /** Invalidates any dialog currently open for the pack (`disposed`). */
  abortPack(packId: string): void;
}

interface DialogBudget {
  /** Dialog open times inside the trailing minute. */
  times: number[];
  cancelStreak: number;
  cooldownUntil: number;
}

export function createModulePackDialogGuard(
  options: { now?: () => number } = {},
): ModulePackDialogGuard {
  const now = options.now ?? Date.now;
  const budgets = new Map<string, DialogBudget>();
  const generations = new Map<string, number>();
  let dialogOpen = false;

  function budgetFor(packId: string): DialogBudget {
    let budget = budgets.get(packId);
    if (budget === undefined) {
      budget = { times: [], cancelStreak: 0, cooldownUntil: 0 };
      budgets.set(packId, budget);
    }
    return budget;
  }

  /** Spends one dialog slot or fails `rate-limited` before any dialog. */
  function takeDialogSlot(packId: string): DialogBudget {
    if (dialogOpen) {
      throw new ModulePackDialogFailure('rate-limited', 'another file dialog is already open');
    }
    const budget = budgetFor(packId);
    const at = now();
    if (at < budget.cooldownUntil) {
      throw new ModulePackDialogFailure(
        'rate-limited',
        'file dialog cancelled too many times; wait before retrying',
      );
    }
    budget.times = budget.times.filter((time) => time > at - 60_000);
    if (budget.times.length >= DIALOG_RATE_PER_MINUTE) {
      throw new ModulePackDialogFailure(
        'rate-limited',
        'file dialog rate limit exceeded for this pack',
      );
    }
    budget.times.push(at);
    return budget;
  }

  function noteDialogOutcome(budget: DialogBudget, cancelled: boolean): void {
    if (!cancelled) {
      budget.cancelStreak = 0;
      return;
    }
    budget.cancelStreak += 1;
    if (budget.cancelStreak >= DIALOG_CANCEL_LIMIT) {
      budget.cancelStreak = 0;
      budget.cooldownUntil = now() + DIALOG_CANCEL_COOLDOWN_MS;
    }
  }

  return {
    async run(packId, show, isCancelled, isStillValid) {
      const budget = takeDialogSlot(packId);
      const generation = generations.get(packId) ?? 0;
      dialogOpen = true;
      let result: Awaited<ReturnType<typeof show>>;
      try {
        result = await show();
      } finally {
        dialogOpen = false;
      }
      noteDialogOutcome(budget, isCancelled(result));
      if ((generations.get(packId) ?? 0) !== generation || !isStillValid()) {
        throw new ModulePackDialogFailure(
          'disposed',
          'pack was unloaded while the file dialog was open',
        );
      }
      return result;
    },
    abortPack(packId) {
      generations.set(packId, (generations.get(packId) ?? 0) + 1);
    },
  };
}

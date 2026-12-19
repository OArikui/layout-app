/**
 * Main-process resource controller (T16): timers, priority, cache trimming and
 * metrics. The decisions come from the pure `resource-logic.ts`; this module only
 * executes them. Every effect is best effort and must never crash the app.
 */
import { app, session } from 'electron';
import {
  RESOURCE_DEFAULTS,
  releaseDelayMs,
  releaseMsOverrideFromEnv,
} from '../shared/resources';
import type {
  AppMetrics,
  ResourceProcessMetrics,
  ResourcesRuntimePolicy,
} from '../shared/resources';
import { decideResources } from './resource-logic';

export interface ResourceWindows {
  allHidden(): boolean;
  isReleased(): boolean;
  releaseWindows(): Promise<boolean>;
  showAll(): void;
}

export interface ResourceManagerOptions {
  readonly windows: ResourceWindows;
  readonly now: () => number;
  schedule(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
  setPriority(level: 'below' | 'normal'): void;
  trimMemory(): Promise<void>;
  /** E2E: LAYOUTAPP_RELEASE_MS (null in normal builds). */
  readonly releaseMsOverride: number | null;
  /** Release only when a tray (or another restore route) exists. */
  readonly canReleaseHidden?: () => boolean;
  readonly retryMs?: number;
}

export interface ResourceManager {
  update(policy: ResourcesRuntimePolicy): void;
  /** Call whenever hide/show/close may have changed `windows.allHidden()`. */
  visibilityChanged(): void;
  /** Show from the tray: cancel timers, restore priority, then show windows. */
  show(): void;
  dispose(): void;
}

const DEFAULT_RETRY_MS = 10_000;

function defaultPolicy(): ResourcesRuntimePolicy {
  return {
    closeToTray: false,
    releaseWhenHidden: RESOURCE_DEFAULTS.releaseWhenHidden,
    lowerPriorityWhenHidden: RESOURCE_DEFAULTS.lowerPriorityWhenHidden,
    trimMemoryWhenHidden: RESOURCE_DEFAULTS.trimMemoryWhenHidden,
    backgroundEditors: RESOURCE_DEFAULTS.backgroundEditors,
  };
}

export function createResourceManager(options: ResourceManagerOptions): ResourceManager {
  let policy = defaultPolicy();
  let hiddenSince: number | null = null;
  let timer: unknown;
  let trimmed = false;
  let releasing = false;
  let belowNormal = false;
  let disposed = false;

  function cancelTimer(): void {
    if (timer === undefined) return;
    options.cancel(timer);
    timer = undefined;
  }

  function setPriority(level: 'below' | 'normal'): void {
    if ((level === 'below') === belowNormal) return;
    belowNormal = level === 'below';
    try {
      options.setPriority(level);
    } catch (error) {
      console.warn('could not change process priority', error);
    }
  }

  function hidden(): boolean {
    return options.windows.allHidden() && !options.windows.isReleased();
  }

  function scheduleRetry(): void {
    if (disposed || timer !== undefined || !hidden()) return;
    timer = options.schedule(() => {
      timer = undefined;
      evaluate();
    }, options.retryMs ?? DEFAULT_RETRY_MS);
  }

  async function startRelease(): Promise<void> {
    if (releasing || disposed || options.windows.isReleased() || !hidden()) return;
    releasing = true;
    cancelTimer();
    try {
      const success = await options.windows.releaseWindows();
      if (disposed) return;
      if (!success) {
        // The flush failed; the windows are still there and still unsaved. Try again
        // later instead of losing data.
        scheduleRetry();
        return;
      }
      hiddenSince = null;
      trimmed = false;
      setPriority('normal');
    } catch (error) {
      console.warn('could not release hidden windows', error);
      scheduleRetry();
    } finally {
      releasing = false;
    }
  }

  function evaluate(): void {
    if (disposed) return;
    if (!hidden()) {
      cancelTimer();
      hiddenSince = null;
      trimmed = false;
      setPriority('normal');
      return;
    }

    if (hiddenSince === null) hiddenSince = options.now();
    const now = options.now();
    const decision = decideResources({
      windowsHidden: true,
      hiddenSince,
      now,
      releaseWhenHidden: policy.releaseWhenHidden,
      lowerPriorityWhenHidden: policy.lowerPriorityWhenHidden,
      releaseMsOverride: options.releaseMsOverride,
    });

    setPriority(decision.lowerPriority ? 'below' : 'normal');

    if (decision.trimMemory && policy.trimMemoryWhenHidden && !trimmed) {
      trimmed = true;
      void options.trimMemory().catch((error: unknown) => {
        console.warn('could not trim session memory', error);
      });
    }

    if (releasing) return;
    const delay = releaseDelayMs(policy.releaseWhenHidden, options.releaseMsOverride);
    if (delay === null) {
      cancelTimer();
      return;
    }
    const remaining = delay - Math.max(0, now - hiddenSince);
    if (remaining <= 0) {
      if (decision.release && (options.canReleaseHidden?.() ?? true)) void startRelease();
      return;
    }
    if (timer === undefined) {
      timer = options.schedule(() => {
        timer = undefined;
        evaluate();
      }, remaining);
    }
  }

  function policyChanged(next: ResourcesRuntimePolicy): boolean {
    return (
      next.releaseWhenHidden !== policy.releaseWhenHidden ||
      next.lowerPriorityWhenHidden !== policy.lowerPriorityWhenHidden ||
      next.trimMemoryWhenHidden !== policy.trimMemoryWhenHidden
    );
  }

  return {
    update(next: ResourcesRuntimePolicy): void {
      if (disposed) return;
      const changed = policyChanged(next);
      policy = next;
      if (changed) cancelTimer();
      evaluate();
    },

    visibilityChanged(): void {
      evaluate();
    },

    show(): void {
      cancelTimer();
      hiddenSince = null;
      trimmed = false;
      setPriority('normal');
      options.windows.showAll();
    },

    dispose(): void {
      disposed = true;
      cancelTimer();
    },
  };
}

/** Electron reports layout processes as `Tab`; users understand `Renderer`. */
function processTypeLabel(type: string): string {
  switch (type) {
    case 'Tab':
      return 'Renderer';
    case 'Browser':
    case 'GPU':
    case 'Utility':
      return type;
    default:
      return 'Other';
  }
}

function rounded(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Sanitized snapshot for the renderer monitor. `getAppMetrics` returns Node objects
 * with many fields; only plain, finite numbers cross the IPC boundary.
 */
export function collectAppMetrics(windowsReleased: boolean): AppMetrics {
  try {
    const raw = app.getAppMetrics();
    const byType = new Map<string, ResourceProcessMetrics>();
    for (const metric of raw) {
      const type = processTypeLabel(metric.type);
      const workingSetKb =
        typeof metric.memory?.workingSetSize === 'number' ? metric.memory.workingSetSize : 0;
      const cpu =
        typeof metric.cpu?.percentCPUUsage === 'number' &&
        Number.isFinite(metric.cpu.percentCPUUsage)
          ? metric.cpu.percentCPUUsage
          : 0;
      const entry = byType.get(type) ?? {
        type,
        count: 0,
        workingSetMb: 0,
        cpuPercent: 0,
      };
      entry.count += 1;
      entry.workingSetMb += workingSetKb / 1024;
      entry.cpuPercent += cpu;
      byType.set(type, entry);
    }

    const order = ['Browser', 'Renderer', 'GPU', 'Utility', 'Other'];
    const processes = [...byType.values()]
      .map((entry) => ({
        ...entry,
        workingSetMb: rounded(entry.workingSetMb),
        cpuPercent: rounded(entry.cpuPercent),
      }))
      .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));

    return {
      available: true,
      at: Date.now(),
      processes,
      totalWorkingSetMb: rounded(processes.reduce((sum, p) => sum + p.workingSetMb, 0)),
      totalCpuPercent: rounded(processes.reduce((sum, p) => sum + p.cpuPercent, 0)),
      windowsReleased,
    };
  } catch (error) {
    console.warn('could not read app metrics', error);
    return {
      available: false,
      at: 0,
      processes: [],
      totalWorkingSetMb: 0,
      totalCpuPercent: 0,
      windowsReleased,
    };
  }
}

/** Clears the HTTP/code caches. V8 has no supported low-memory API in Electron. */
export async function trimSessionCaches(): Promise<void> {
  const ses = session.defaultSession;
  await ses.clearCache();
  await ses.clearCodeCaches({});
}

export { releaseMsOverrideFromEnv };

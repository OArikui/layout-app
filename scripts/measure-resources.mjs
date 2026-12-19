#!/usr/bin/env node
/**
 * Resource measurement (T16). NOT part of CI.
 *
 * Launches the built app (`npm run build` first) for each resource preset, hides it
 * to the tray, lets `releaseWhenHidden` run through the E2E override, and prints the
 * Electron process memory / CPU. The numbers in the T16 PR and ADR-0009 come from
 * this script on the owner's Windows machine.
 *
 * Usage:
 *   node scripts/measure-resources.mjs [--sample-ms=6000]
 *
 * The preset values are duplicated from src/shared/resources.ts on purpose: this is
 * a standalone .mjs script with no TypeScript loader. Keep them in sync.
 */
import console from 'node:console';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '@playwright/test';

const KEYS = {
  mode: 'resources.mode',
  releaseWhenHidden: 'resources.releaseWhenHidden',
  hardwareAcceleration: 'resources.hardwareAcceleration',
  lowerPriorityWhenHidden: 'resources.lowerPriorityWhenHidden',
  backgroundEditors: 'resources.backgroundEditors',
  trimMemoryWhenHidden: 'resources.trimMemoryWhenHidden',
  lowMemoryMode: 'resources.lowMemoryMode',
};

const SCENARIOS = [
  {
    label: 'ready',
    mode: 'ready',
    values: {
      releaseWhenHidden: 'never',
      hardwareAcceleration: true,
      lowerPriorityWhenHidden: false,
      backgroundEditors: 'pause',
      trimMemoryWhenHidden: false,
      lowMemoryMode: false,
    },
  },
  {
    label: 'balanced',
    mode: 'balanced',
    values: {
      releaseWhenHidden: '15min',
      hardwareAcceleration: true,
      lowerPriorityWhenHidden: true,
      backgroundEditors: 'pause',
      trimMemoryWhenHidden: true,
      lowMemoryMode: false,
    },
  },
  {
    label: 'balanced + lowMemoryMode',
    mode: 'balanced',
    values: {
      releaseWhenHidden: '15min',
      hardwareAcceleration: true,
      lowerPriorityWhenHidden: true,
      backgroundEditors: 'pause',
      trimMemoryWhenHidden: true,
      lowMemoryMode: true,
    },
  },
  {
    label: 'saver',
    mode: 'saver',
    values: {
      releaseWhenHidden: '1min',
      hardwareAcceleration: false,
      lowerPriorityWhenHidden: true,
      backgroundEditors: 'pause',
      trimMemoryWhenHidden: true,
      lowMemoryMode: false,
    },
  },
];

const sampleMs = Number(
  process.argv.find((arg) => arg.startsWith('--sample-ms='))?.split('=')[1] ?? 6000,
);
const rows = [];
let failures = 0;

function childEnv(dataDir, values) {
  const env = {
    ...process.env,
    LAYOUTAPP_DATA: dataDir,
    LAYOUTAPP_E2E: '1',
    LAYOUTAPP_TRAY: '1',
  };
  // E2E-only override: a real "15 min"/"1 min" wait would make measurement useless.
  if (values.releaseWhenHidden !== 'never') env.LAYOUTAPP_RELEASE_MS = '1200';
  if (!values.hardwareAcceleration) env.LAYOUTAPP_DISABLE_GPU = '1';
  return env;
}

function writeSettings(dataDir, mode, values) {
  const dir = join(dataDir, 'settings');
  mkdirSync(dir, { recursive: true });
  const app = {
    [KEYS.mode]: mode,
    [KEYS.releaseWhenHidden]: values.releaseWhenHidden,
    [KEYS.hardwareAcceleration]: values.hardwareAcceleration,
    [KEYS.lowerPriorityWhenHidden]: values.lowerPriorityWhenHidden,
    [KEYS.backgroundEditors]: values.backgroundEditors,
    [KEYS.trimMemoryWhenHidden]: values.trimMemoryWhenHidden,
    [KEYS.lowMemoryMode]: values.lowMemoryMode,
  };
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ version: 1, app, editors: {} }));
}

async function measure(scenario, gpu) {
  const values = { ...scenario.values, hardwareAcceleration: gpu };
  const label = `${scenario.label} (${gpu ? 'GPU' : 'no GPU'})`;
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-measure-'));
  let app;
  try {
    writeSettings(dataDir, scenario.mode, values);
    app = await electron.launch({ args: ['.'], env: childEnv(dataDir, values) });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.locator('#screen [data-area-id]').first().waitFor();

    // Give the renderer an information editor (more realistic than one empty area)
    // without depending on a saved layout file.
    await page.keyboard.press('Shift+F3');
    await page.waitForTimeout(500);

    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((win) => win.getTitle() === 'Layout App');
      main?.close(); // closeToTray turns this into a hide
    });
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.hide();
    });
    await delay(sampleMs);

    const metrics = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const processes = electronApp.getAppMetrics().map((metric) => ({
        type: metric.type,
        workingSetMb:
          (typeof metric.memory?.workingSetSize === 'number' ? metric.memory.workingSetSize : 0) /
          1024,
        cpuPercent:
          typeof metric.cpu?.percentCPUUsage === 'number' ? metric.cpu.percentCPUUsage : 0,
      }));
      return {
        windows: BrowserWindow.getAllWindows().length,
        renderers: processes.filter((entry) => entry.type === 'Tab').length,
        totalMb: processes.reduce((sum, entry) => sum + entry.workingSetMb, 0),
        cpu: processes.reduce((sum, entry) => sum + entry.cpuPercent, 0),
      };
    });

    rows.push({
      label: scenario.label,
      gpu,
      mode: scenario.mode,
      lowMemoryMode: scenario.values.lowMemoryMode,
      ...metrics,
      released: metrics.windows === 0,
    });
    console.log(
      `${label.padEnd(28)} mode=${scenario.mode.padEnd(8)} windows=${metrics.windows} ` +
        `renderers=${metrics.renderers} workingSet=${metrics.totalMb.toFixed(1)} MB ` +
        `cpu=${metrics.cpu.toFixed(1)} %`,
    );
  } catch (error) {
    failures += 1;
    console.error(`${label} (${scenario.mode}) failed:`, error);
  } finally {
    if (app) {
      await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
      await app.close().catch(() => undefined);
    }
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

console.log('Resource measurement: hidden to tray, sample after', sampleMs, 'ms\n');
for (const scenario of SCENARIOS) {
  await measure(scenario, true);
  await measure(scenario, false);
}

console.log('\n| Scenario | GPU | Windows | Renderers | Working set (MB) | CPU (%) |');
console.log('|---|---|---|---|---|---|');
for (const row of rows) {
  console.log(
    `| ${row.label} | ${row.gpu ? 'on' : 'off'} | ${row.windows} | ${row.renderers} | ` +
      `${row.totalMb.toFixed(1)} | ${row.cpu.toFixed(1)} |`,
  );
}

if (failures > 0) {
  console.error(`\n${failures} scenario(s) failed`);
  process.exitCode = 1;
}

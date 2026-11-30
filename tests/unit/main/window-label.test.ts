// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  isValidExtraWindowLabel,
  isValidWindowLabel,
  requireExtraWindowLabel,
  requireWindowLabel,
  windowLabelFromArgs,
} from '../../../src/shared/window-label';
import {
  layoutDataName,
  shouldDiscardWindowLayout,
  windowLabelsFromDataNames,
} from '../../../src/main/window-logic';

describe('window labels', () => {
  it('accepts main and win- + lowercase alphanumerics (1..40)', () => {
    const valid: unknown[] = [
      'main',
      'win-a',
      'win-test1',
      `win-${'a'.repeat(40)}`,
      `win-${'9'.repeat(40)}`,
    ];
    for (const label of valid) {
      expect(isValidWindowLabel(label), String(label)).toBe(true);
      expect(requireWindowLabel(label)).toBe(label);
    }
  });

  it('rejects uppercase, extra dashes, empty suffixes, overlong and other labels', () => {
    const invalid: unknown[] = [
      '',
      'win-',
      'WIN-a',
      'win-A',
      'win-a-b',
      'win-a_b',
      'win-a.b',
      `win-${'a'.repeat(41)}`,
      'main2',
      'other',
      '../win-a',
      42,
      null,
      undefined,
    ];
    for (const label of invalid) {
      expect(isValidWindowLabel(label), String(label)).toBe(false);
      expect(() => requireWindowLabel(label), String(label)).toThrow('invalid window label');
    }
  });

  it('does not allow main to be opened as an extra window', () => {
    expect(isValidExtraWindowLabel('main')).toBe(false);
    expect(isValidExtraWindowLabel('win-a')).toBe(true);
    expect(() => requireExtraWindowLabel('main')).toThrow('invalid window label');
    expect(requireExtraWindowLabel('win-a')).toBe('win-a');
  });

  it('reads the label from additionalArguments, falling back to main', () => {
    expect(windowLabelFromArgs(['--layoutapp-window=main'])).toBe('main');
    expect(windowLabelFromArgs(['--type=renderer', '--layoutapp-window=win-abc'])).toBe('win-abc');
    expect(windowLabelFromArgs([])).toBe('main');
    expect(windowLabelFromArgs(['--layoutapp-window=WIN-BAD'])).toBe('main');
    expect(windowLabelFromArgs(['--layoutapp-window='])).toBe('main');
    expect(windowLabelFromArgs(['--layoutapp-window=win-a-b'])).toBe('main');
  });
});

describe('restoring windows from data names', () => {
  it('lists only valid layout.win-* stems, sorted', () => {
    const names = [
      'layout.win-test1',
      'layout.main',
      'layout.win-a',
      'preset.win-x',
      'layout.win-BAD',
      'layout.win-a-b',
      'layout.win-',
      'layout.win-z',
    ];
    expect(windowLabelsFromDataNames(names)).toEqual(['win-a', 'win-test1', 'win-z']);
    expect(windowLabelsFromDataNames([])).toEqual([]);
  });

  it('maps a label to its data file name', () => {
    expect(layoutDataName('win-test1')).toBe('layout.win-test1');
  });
});

describe('discarding layouts on close', () => {
  it('keeps main and keeps extra windows while quitting', () => {
    expect(shouldDiscardWindowLayout('main', false)).toBe(false);
    expect(shouldDiscardWindowLayout('win-test1', true)).toBe(false);
  });

  it('discards only an extra window closed on its own', () => {
    expect(shouldDiscardWindowLayout('win-test1', false)).toBe(true);
  });
});

// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  handleStoragePlacementWarning,
  storageWarningText,
} from '../../../src/main/storage-placement-warning';

const risk = { paths: ['/app/userdata'], acknowledged: false };

function deps(choice: number, resolveOk = true) {
  return {
    risk,
    lang: 'ja' as const,
    choose: vi.fn(async () => choice),
    acknowledge: vi.fn(async () => undefined),
    resolve: vi.fn(async () => resolveOk),
    showResolveFailed: vi.fn(async () => undefined),
  };
}

describe('storage placement warning', () => {
  it('does nothing when there is no risk or it was acknowledged', async () => {
    const none = deps(0);
    await expect(handleStoragePlacementWarning({ ...none, risk: null })).resolves.toBe('none');
    const acked = deps(0);
    await expect(
      handleStoragePlacementWarning({
        ...acked,
        risk: { paths: risk.paths, acknowledged: true },
      }),
    ).resolves.toBe('none');
    expect(none.choose).not.toHaveBeenCalled();
    expect(acked.choose).not.toHaveBeenCalled();
  });

  it('keep records the acknowledgement and does not resolve', async () => {
    const d = deps(1);
    await expect(handleStoragePlacementWarning(d)).resolves.toBe('kept');
    expect(d.acknowledge).toHaveBeenCalledOnce();
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it('resolve moves without recording an acknowledgement', async () => {
    const d = deps(0);
    await expect(handleStoragePlacementWarning(d)).resolves.toBe('resolved');
    expect(d.resolve).toHaveBeenCalledOnce();
    expect(d.acknowledge).not.toHaveBeenCalled();
  });

  it('a failed resolve reports and leaves the warning for next launch', async () => {
    const d = deps(0, false);
    await expect(handleStoragePlacementWarning(d)).resolves.toBe('resolve-failed');
    expect(d.showResolveFailed).toHaveBeenCalledOnce();
    expect(d.acknowledge).not.toHaveBeenCalled();
  });

  it('warning text names the paths and both choices in ja and en', () => {
    const ja = storageWarningText('ja', risk);
    expect(ja.message).toContain('保存先に問題');
    expect(ja.detail).toContain('/app/userdata');
    expect(ja.resolve).toContain('解決する');
    expect(ja.keep).toContain('このまま使う');
    const en = storageWarningText('en', risk);
    expect(en.detail).toContain('/app/userdata');
    expect(en.resolve).toContain('Resolve');
    expect(en.keep).toContain('Keep');
  });
});

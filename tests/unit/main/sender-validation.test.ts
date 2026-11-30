// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  createSenderPolicy,
  isTrustedSender,
  requireTrustedSender,
  runIfTrustedSender,
} from '../../../src/main/sender';
import type { IpcSenderEventLike } from '../../../src/main/sender';

const FILE_URL = 'file:///C:/apps/layout-app/resources/renderer/index.html';

function event(url: string | null | undefined): IpcSenderEventLike {
  return { senderFrame: typeof url === 'string' ? { url } : null };
}

describe('IPC sender validation', () => {
  const dev = createSenderPolicy({ devServerUrl: 'http://localhost:5173/', fileUrl: FILE_URL });

  it('accepts the exact packaged index.html file URL', () => {
    expect(isTrustedSender(event(FILE_URL), dev)).toBe(true);
    expect(() => requireTrustedSender(event(FILE_URL), dev)).not.toThrow();
  });

  it('accepts any path on the dev server origin', () => {
    for (const url of [
      'http://localhost:5173/',
      'http://localhost:5173/index.html',
      'http://localhost:5173/?win=win-a',
    ]) {
      expect(isTrustedSender(event(url), dev), url).toBe(true);
    }
  });

  it('rejects other origins, other files, and missing or malformed URLs', () => {
    for (const url of [
      'http://evil.example/',
      'http://localhost:5174/',
      'http://localhost:5173.evil.example/',
      'file:///C:/apps/layout-app/resources/renderer/other.html',
      'about:blank',
      '',
      '::::',
    ]) {
      expect(isTrustedSender(event(url), dev), url).toBe(false);
      expect(() => requireTrustedSender(event(url), dev), url).toThrow('not the app page');
    }
    expect(isTrustedSender(event(null), dev)).toBe(false);
    expect(isTrustedSender(event(undefined), dev)).toBe(false);
    expect(isTrustedSender({ senderFrame: undefined } as unknown as IpcSenderEventLike, dev)).toBe(
      false,
    );
  });

  it('only accepts the file URL when no dev server is configured', () => {
    const packaged = createSenderPolicy({ fileUrl: FILE_URL });
    expect(isTrustedSender(event(FILE_URL), packaged)).toBe(true);
    expect(isTrustedSender(event('http://localhost:5173/'), packaged)).toBe(false);
  });

  it('does not widen the policy for an invalid dev URL', () => {
    const broken = createSenderPolicy({ devServerUrl: 'not a url', fileUrl: FILE_URL });
    expect(isTrustedSender(event(FILE_URL), broken)).toBe(true);
    expect(isTrustedSender(event('http://localhost:5173/'), broken)).toBe(false);
  });
});

describe('ipcMain.on sender decision', () => {
  const policy = createSenderPolicy({ fileUrl: FILE_URL });

  it('runs the listener for the app page', () => {
    const listener = vi.fn();
    runIfTrustedSender(event(FILE_URL), policy, listener);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('silently ignores an untrusted sender without throwing or calling the listener', () => {
    const listener = vi.fn();
    expect(() => runIfTrustedSender(event('http://evil.example/'), policy, listener)).not.toThrow();
    expect(() => runIfTrustedSender(event(null), policy, listener)).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});

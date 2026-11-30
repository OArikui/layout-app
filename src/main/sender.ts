/**
 * IPC sender validation. Renderers may only call the host API from the app's own
 * page: the dev server origin in development, or exactly the packaged index.html
 * file URL. Structural event types keep this testable with fake events.
 */

export interface SenderFrameLike {
  readonly url: string;
}

export interface IpcSenderEventLike {
  readonly senderFrame: SenderFrameLike | null;
}

export interface SenderPolicy {
  /** Origin of ELECTRON_RENDERER_URL; unset in the packaged app. */
  readonly devOrigin: string | undefined;
  /** File URL of the built renderer/index.html. */
  readonly fileUrl: string;
}

export interface SenderPolicyOptions {
  readonly devServerUrl?: string | undefined;
  readonly fileUrl: string;
}

export function createSenderPolicy(options: SenderPolicyOptions): SenderPolicy {
  let devOrigin: string | undefined;
  if (options.devServerUrl) {
    try {
      devOrigin = new URL(options.devServerUrl).origin;
    } catch {
      // An invalid dev URL must not widen the policy beyond the file URL.
    }
  }
  return { devOrigin, fileUrl: options.fileUrl };
}

export function isTrustedSender(event: IpcSenderEventLike, policy: SenderPolicy): boolean {
  const url = event.senderFrame?.url;
  if (typeof url !== 'string' || url.length === 0) return false;
  if (url === policy.fileUrl) return true;
  if (policy.devOrigin === undefined) return false;
  try {
    return new URL(url).origin === policy.devOrigin;
  } catch {
    return false;
  }
}

export function requireTrustedSender(event: IpcSenderEventLike, policy: SenderPolicy): void {
  if (!isTrustedSender(event, policy)) throw new Error('IPC sender is not the app page');
}

/**
 * For `ipcMain.on` listeners. A throw there is an uncaught main-process exception
 * (Electron may show an error dialog), so an untrusted event is ignored instead;
 * rejections are only useful for `ipcMain.handle`, which uses the function above.
 */
export function runIfTrustedSender<E extends IpcSenderEventLike>(
  event: E,
  policy: SenderPolicy,
  fn: (event: E) => void,
): void {
  if (!isTrustedSender(event, policy)) return;
  fn(event);
}

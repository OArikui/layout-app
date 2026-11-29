/**
 * Types shared by the renderer and the preload bridge.
 *
 * T03 replaces the temporary bridge below with the full `HostAPI` (see docs/DESIGN.md 3.2).
 */
export interface AppInfo {
  readonly electron: string;
  readonly chrome: string;
  readonly platform: string;
}

/** Minimal preload API for the T01 scaffold; proves contextBridge wiring works. */
export interface LayoutAppBridge {
  readonly getInfo: () => AppInfo;
}

import type { HostAPI } from '../shared/host';

declare global {
  interface Window {
    /** Injected by the preload bridge; absent in a plain browser. */
    layoutHost?: HostAPI;
  }
}

export {};

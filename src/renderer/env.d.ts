import type { LayoutAppBridge } from '../shared/app';

declare global {
  interface Window {
    layoutApp?: LayoutAppBridge;
  }
}

export {};

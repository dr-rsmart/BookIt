// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  isWebPushSupported,
  getWebPushState,
  enableWebPush,
  disableWebPush,
} from '../src/utils/webPush';

type ShellWindow = Window & {
  ReactNativeWebView?: { postMessage?: (msg: string) => void };
};

describe('webPush helpers (TimeTrack parity)', () => {
  afterEach(() => {
    delete (window as unknown as ShellWindow).ReactNativeWebView;
  });

  it('is unsupported without a service worker / PushManager (jsdom)', async () => {
    expect(isWebPushSupported()).toBe(false);
    expect(await getWebPushState()).toBe('unsupported');
    expect(await enableWebPush()).toBe('unsupported');
    expect(await disableWebPush()).toBe('unsupported');
  });

  it('is unsupported inside the native shell even if browser APIs exist', () => {
    (window as unknown as ShellWindow).ReactNativeWebView = { postMessage: () => undefined };
    Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    (window as unknown as Record<string, unknown>).PushManager = function () {};
    (globalThis as Record<string, unknown>).Notification = { permission: 'default' };
    expect(isWebPushSupported()).toBe(false);
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    delete (window as unknown as Record<string, unknown>).PushManager;
    delete (globalThis as Record<string, unknown>).Notification;
  });
});
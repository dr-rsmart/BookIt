// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifyUser, isNativeShellPresent } from '../src/utils/nativeNotify';

type ShellWindow = Window & {
  ReactNativeWebView?: { postMessage?: (msg: string) => void };
};

function setShell(postMessage: (msg: string) => void): void {
  (window as unknown as ShellWindow).ReactNativeWebView = { postMessage };
}

function clearShell(): void {
  delete (window as unknown as ShellWindow).ReactNativeWebView;
}

describe('nativeNotify (TimeTrack parity)', () => {
  afterEach(() => {
    clearShell();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).Notification;
  });

  describe('isNativeShellPresent', () => {
    it('is false without the shell and true with it', () => {
      expect(isNativeShellPresent()).toBe(false);
      setShell(() => undefined);
      expect(isNativeShellPresent()).toBe(true);
    });
  });

  describe('notifyUser', () => {
    it('bridges through the native shell and never touches the Web Notification API', async () => {
      const postMessage = vi.fn();
      setShell(postMessage);
      const WebNotification = vi.fn();
      (globalThis as Record<string, unknown>).Notification = WebNotification;

      await notifyUser('Booking approved', 'Your appointment is confirmed.', {
        type: 'booking_approved',
      });

      expect(postMessage).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(postMessage.mock.calls[0][0] as string);
      expect(payload).toEqual({
        type: 'NOTIFY',
        title: 'Booking approved',
        body: 'Your appointment is confirmed.',
        data: { type: 'booking_approved' },
      });
      expect(WebNotification).not.toHaveBeenCalled();
    });

    it('falls back to the Web Notification API on desktop (no shell)', async () => {
      let captured: { title: string; options: NotificationOptions } | null = null;
      class MockNotification {
        static permission = 'granted';
        constructor(title: string, options: NotificationOptions) {
          captured = { title, options };
        }
      }
      (globalThis as Record<string, unknown>).Notification = MockNotification;

      await notifyUser('Reminder', 'Appointment tomorrow at 10:00.', {
        type: 'booking_reminder',
      });

      const result = captured as { title: string; options: NotificationOptions } | null;
      expect(result?.title).toBe('Reminder');
      expect(result?.options.body).toBe('Appointment tomorrow at 10:00.');
    });

    it('ignores empty titles/bodies', async () => {
      const postMessage = vi.fn();
      setShell(postMessage);
      await notifyUser('', 'body');
      await notifyUser('title', '');
      expect(postMessage).not.toHaveBeenCalled();
    });
  });
});
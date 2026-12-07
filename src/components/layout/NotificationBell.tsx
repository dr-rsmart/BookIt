import { useState, useEffect, useCallback, useRef } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { notificationsApi, type NotificationRecord } from '../../services/api';
import { useSSE } from '../../hooks/useSSE';
import { Button } from '../ui';
import { cn } from '../../lib/utils';
import { notifyUser as raiseNotification } from '../../utils/nativeNotify';
import {
  enableWebPush,
  disableWebPush,
  getWebPushState,
  isWebPushSupported,
  type WebPushState,
} from '../../utils/webPush';

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [webPushState, setWebPushState] = useState<WebPushState>('unsupported');

  useEffect(() => {
    if (isWebPushSupported()) {
      void getWebPushState().then(setWebPushState).catch(() => {});
    }
  }, []);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const latestIdRef = useRef<string | null>(null);

  const loadNotifications = useCallback(async (triggerAlert = false) => {
    try {
      const res = await notificationsApi.list();
      setItems(res.items);
      setUnreadCount(res.unreadCount);
      const newest = res.items[0];
      if (triggerAlert && newest && newest.id !== latestIdRef.current) {
        // Native shell bridge on phones; Web Notification fallback on desktop.
        void raiseNotification(newest.title, newest.body, { type: newest.type });
      }
      if (newest) latestIdRef.current = newest.id;
    } catch {}
  }, []);

  useEffect(() => {
    void loadNotifications(false);
  }, [loadNotifications]);

  useSSE(['notification:created', 'booking:reminder'], () => {
    void loadNotifications(true);
  });

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      try {
        const payload = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (payload?.type === 'bookit-push-token' && typeof payload.token === 'string') {
          void notificationsApi
            .registerPushToken(payload.token, payload.platform || 'unknown')
            .catch(() => {});
        }
      } catch {}
    };
    window.addEventListener('message', onMessage);
    // Ask the native Expo shell for its push token. NotificationBell only mounts
    // for authenticated users, so the register endpoint will accept the token.
    const rnWebView = (
      window as unknown as {
        ReactNativeWebView?: { postMessage?: (msg: string) => void };
      }
    ).ReactNativeWebView;
    if (rnWebView?.postMessage) {
      try {
        rnWebView.postMessage(JSON.stringify({ type: 'bookit-push-token-request' }));
      } catch {}
    }
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const markAllRead = async () => {
    try {
      await notificationsApi.markRead({ all: true });
      setUnreadCount(0);
      setItems((prev) =>
        prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })),
      );
    } catch {}
  };

  return (
    <div ref={containerRef} className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Notifications"
        onClick={() => setOpen((o) => !o)}
        className="relative"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </Button>

      {open && (
        <div className="absolute right-0 top-11 z-50 w-80 rounded-2xl border border-border bg-card p-3 shadow-xl sm:w-96">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <p className="font-display text-sm font-semibold text-foreground">Notifications</p>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" /> Mark all read
              </button>
            )}
          </div>
          {webPushState === 'off' && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-primary/5 px-3 py-2 text-xs">
              <span className="text-muted-foreground">Get push alerts even when BookIt! is closed</span>
              <button
                type="button"
                onClick={async () => setWebPushState(await enableWebPush())}
                className="shrink-0 font-semibold text-primary hover:underline"
              >
                Enable
              </button>
            </div>
          )}
          {webPushState === 'on' && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-primary/5 px-3 py-2 text-xs">
              <span className="text-muted-foreground">Browser push alerts are on</span>
              <button
                type="button"
                onClick={async () => setWebPushState(await disableWebPush())}
                className="shrink-0 font-semibold text-primary hover:underline"
              >
                Disable
              </button>
            </div>
          )}
          {webPushState === 'denied' && (
            <p className="mt-2 rounded-xl bg-secondary/60 px-3 py-2 text-xs text-muted-foreground">
              Notifications are blocked in your browser settings.
            </p>
          )}
          <div className="mt-2 max-h-80 space-y-1.5 overflow-y-auto">
            {items.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">No notifications yet.</p>
            ) : (
              items.map((n) => (
                <div
                  key={n.id}
                  onClick={async () => {
                    if (!n.read_at) {
                      await notificationsApi.markRead({ ids: [n.id] });
                      setUnreadCount((c) => Math.max(0, c - 1));
                      setItems((prev) =>
                        prev.map((i) =>
                          i.id === n.id ? { ...i, read_at: new Date().toISOString() } : i,
                        ),
                      );
                    }
                  }}
                  className={cn(
                    'cursor-pointer rounded-xl border p-2.5 text-xs transition',
                    n.read_at
                      ? 'border-transparent bg-background/50 text-muted-foreground'
                      : 'border-primary/25 bg-primary/5 text-foreground',
                  )}
                >
                  <p className="font-medium text-foreground">{n.title}</p>
                  {n.body && <p className="mt-0.5 text-muted-foreground">{n.body}</p>}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

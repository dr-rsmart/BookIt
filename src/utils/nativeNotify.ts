/**
 * Native notification facade — TimeTrack parity.
 * The single entry point for raising a phone or desktop notification from the
 * web app. Inside the React Native shell the WebView is remote content with
 * NO working Notification API (WKWebView does not implement it; Android
 * WebView returns denied), so we bridge through ReactNativeWebView.postMessage
 * and the shell raises a real OS notification via expo-notifications.
 * In a plain browser we fall back to the Web Notification API.
 */

export interface NotifyOptions {
  type?: string;
}

export function postToNativeShell(message: Record<string, unknown>): void {
  try {
    const shell = (
      window as unknown as { ReactNativeWebView?: { postMessage?: (msg: string) => void } }
    ).ReactNativeWebView;
    shell?.postMessage?.(JSON.stringify(message));
  } catch {
    /* Never let bridge failures affect the web app. */
  }
}

/** True when the BookIt! native shell is hosting this web app. */
export function isNativeShellPresent(): boolean {
  try {
    return (
      typeof (window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView !==
      'undefined'
    );
  } catch {
    return false;
  }
}

async function webNotify(title: string, body: string): Promise<void> {
  if (!('Notification' in window)) return;
  try {
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission === 'granted') {
      new Notification(title, { body, icon: '/icon.svg', tag: `${title}-${Date.now()}` });
    }
  } catch {
    // Browser notification permission/delivery is best effort.
  }
}

/** Raise a notification: native shell bridge first, browser API fallback. */
export async function notifyUser(
  title: string,
  body: string,
  options: NotifyOptions = {},
): Promise<void> {
  if (!title || !body) return;
  if (isNativeShellPresent()) {
    postToNativeShell({
      type: 'NOTIFY',
      title,
      body,
      ...(options.type ? { data: { type: options.type } } : {}),
    });
    return;
  }
  await webNotify(title, body);
}
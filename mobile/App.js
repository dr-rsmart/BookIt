/**
 * BookIt! Native Shell
 * --------------------
 * React Native / Expo shell that hosts the production BookIt! web app
 * (https://book-it.tech) in an offline-resilient
 * WebView with:
 *  - NetInfo connectivity tracking with a dedicated offline screen
 *  - Automatic reload the moment the device reconnects
 *  - Exponential backoff auto-retry (2s -> 5s -> 10s -> 30s) on WebView load errors
 *  - Visible-first WebView rendering with a thin, non-interactive top progress bar
 *  - Native handling for external schemes (tel:, mailto:, maps.google.com)
 *  - Expo push notification registration bridged into the WebView via the
 *    bookit-push-token handshake consumed by the web NotificationBell
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  SafeAreaView,
  StatusBar,
  StyleSheet,
  View,
  Text,
  Platform,
  AppState,
  Linking,
  TouchableOpacity,
} from 'react-native';
import { WebView } from 'react-native-webview';
import NetInfo from '@react-native-community/netinfo';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';

const DEFAULT_BOOKIT_URL = 'https://book-it.tech';
const RAW_ENV_URL =
  typeof process !== 'undefined' &&
  process.env &&
  typeof process.env.EXPO_PUBLIC_API_URL === 'string'
    ? process.env.EXPO_PUBLIC_API_URL.trim()
    : '';

const BOOKIT_URL =
  RAW_ENV_URL && /^https?:\/\//i.test(RAW_ENV_URL) ? RAW_ENV_URL : DEFAULT_BOOKIT_URL;

const BACKOFF_DELAYS_MS = [2000, 5000, 10000, 30000];

// Show appointment reminders even while the app is foregrounded.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

const EXPO_PROJECT_ID =
  Constants.expoConfig?.extra?.eas?.projectId || Constants.easConfig?.projectId || undefined;

async function registerForPushNotificationsAsync() {
  try {
    if (!Device.isDevice) return null; // push requires a physical device
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'BookIt! reminders',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        sound: 'default',
        lightColor: '#EE361C',
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    if (status !== 'granted') return null;
    const { data } = await Notifications.getExpoPushTokenAsync(
      EXPO_PROJECT_ID ? { projectId: EXPO_PROJECT_ID } : undefined,
    );
    return data;
  } catch {
    return null;
  }
}

// ── TimeTrack-parity push registration, bridge & deep links ──
const TOKEN_KEY = 'bookit_auth_token';
const PUSH_TOKEN_KEY = 'bookit_push_token';
const PUSH_DIAGNOSTICS_KEY = 'bookit_push_diagnostics';
const SESSION_EMAIL_KEY = 'bookit_session_email';

const ALLOWED_NOTIFY_TYPES = new Set([
  'booking_reminder',
  'booking_approved',
  'booking_cancelled',
  'booking_pending',
  'booking_confirmed',
  'booking_new',
  'booking_series_confirmed',
  'booking_cancelled_by_customer',
  'booking_rescheduled',
  'booking_rescheduled_by_customer',
  'booking_unacked',
  'review_created',
]);

const NOTIFY_DEEP_LINK_ROOTS = new Set(['/', '/my-bookings', '/dashboard', '/profile']);

function deepLinkForNotification(data) {
  const p = data && typeof data.path === 'string' ? data.path : '';
  const pRoot = p.split('?')[0];
  if (p && (NOTIFY_DEEP_LINK_ROOTS.has(pRoot) || pRoot.startsWith('/r/'))) return p;
  const type = data && typeof data.type === 'string' ? data.type : '';
  if (
    type === 'booking_reminder' ||
    type === 'booking_approved' ||
    type === 'booking_cancelled' ||
    type === 'booking_pending' ||
    type === 'booking_confirmed' ||
    type === 'booking_series_confirmed'
  )
    return '/my-bookings';
  if (type === 'booking_new' || type === 'booking_cancelled_by_customer' || type === 'review_created')
    return '/dashboard';
  return '/';
}

// Module-level bridge ref so the tap listener (registered once per process)
// can reach the live WebView.
const webviewBridgeRef = { current: null };

function navigateWebviewTo(path) {
  const root = path.split('?')[0];
  if (!NOTIFY_DEEP_LINK_ROOTS.has(root) && !root.startsWith('/r/')) return;
  if (!webviewBridgeRef.current) return;
  webviewBridgeRef.current.injectJavaScript(`
    try {
      window.dispatchEvent(new CustomEvent('bookit-native-navigate', { detail: ${JSON.stringify({ path })} }));
    } catch (_) {}
    true;
  `);
}

try {
  Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response?.notification?.request?.content?.data;
    navigateWebviewTo(deepLinkForNotification(data || {}));
  });
} catch {
  /* non-fatal in headless boot */
}

async function recordPushDiagnostic(pushRegistration) {
  try {
    await AsyncStorage.setItem(
      PUSH_DIAGNOSTICS_KEY,
      JSON.stringify({ pushRegistration, pushRegistrationAt: Date.now() }),
    );
  } catch {
    /* diagnostics are best effort */
  }
}

/** Mint + register the Expo push token directly with the server (Bearer auth). */
async function registerPushTokenWithServer() {
  try {
    const permission = await Notifications.getPermissionsAsync();
    if (permission.status !== 'granted') {
      await recordPushDiagnostic('permission-denied');
      return;
    }
    const accessToken = await AsyncStorage.getItem(TOKEN_KEY);
    if (!accessToken) {
      await recordPushDiagnostic('no-session');
      return;
    }
    const token = await registerForPushNotificationsAsync();
    if (!token) {
      await recordPushDiagnostic('token-failed');
      return;
    }
    const res = await fetch(`${BOOKIT_URL}/api/notifications/push-tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    if (!res.ok) {
      await recordPushDiagnostic(`server-${res.status}`);
      return;
    }
    await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
    await recordPushDiagnostic('registered');
  } catch {
    await recordPushDiagnostic('network');
  }
}

async function deactivatePushTokenWithServer() {
  try {
    const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    const accessToken = await AsyncStorage.getItem(TOKEN_KEY);
    if (token && accessToken) {
      await fetch(`${BOOKIT_URL}/api/notifications/push-tokens`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ token }),
      });
    }
  } catch {
    /* best effort */
  } finally {
    await AsyncStorage.multiRemove([PUSH_TOKEN_KEY, TOKEN_KEY]).catch(() => undefined);
  }
}

async function notifyLocal(title, body, data = {}) {
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: 'default',
        data: { source: 'bookit', ...(data && typeof data === 'object' ? data : {}) },
        ...(Platform.OS === 'android' ? { channelId: 'default' } : {}),
      },
      trigger: null,
    });
  } catch {
    /* best effort */
  }
}

export default function App() {
  const webviewRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryCountRef = useRef(0);

  const [isOffline, setIsOffline] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [webKey, setWebKey] = useState(0);
  const pushTokenRef = useRef(null);

  const deliverPushToken = useCallback(() => {
    if (pushTokenRef.current && webviewRef.current) {
      webviewRef.current.postMessage(
        JSON.stringify({
          type: 'bookit-push-token',
          token: pushTokenRef.current,
          platform: Platform.OS,
        }),
      );
    }
  }, []);

  useEffect(() => {
    webviewBridgeRef.current = webviewRef.current;
  });

  useEffect(() => {
    let active = true;
    void registerForPushNotificationsAsync().then((token) => {
      if (active && token) {
        pushTokenRef.current = token;
        deliverPushToken();
      }
    });
    return () => {
      active = false;
    };
  }, [deliverPushToken]);

  // The web app requests the token once its authenticated NotificationBell mounts.
  const handleWebViewMessage = useCallback(
    async (event) => {
      try {
        const payload = JSON.parse(event?.nativeEvent?.data || '{}');
        if (payload?.type === 'AUTH_TOKEN' && typeof payload.token === 'string' && payload.token.length > 0) {
          const incomingEmail = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
          const previousEmail = (await AsyncStorage.getItem(SESSION_EMAIL_KEY)) || '';
          if (incomingEmail && previousEmail && incomingEmail !== previousEmail) {
            // Shared device: deactivate the previous account's push token first.
            await deactivatePushTokenWithServer();
          }
          if (incomingEmail) await AsyncStorage.setItem(SESSION_EMAIL_KEY, incomingEmail);
          await AsyncStorage.setItem(TOKEN_KEY, payload.token);
          void registerPushTokenWithServer();
          return;
        }
        if (payload?.type === 'SIGN_OUT') {
          await deactivatePushTokenWithServer();
          await AsyncStorage.removeItem(SESSION_EMAIL_KEY).catch(() => undefined);
          return;
        }
        if (payload?.type === 'NOTIFY') {
          // WebView content is remote: require bounded strings + allowlisted type.
          const title = typeof payload.title === 'string' ? payload.title.slice(0, 120) : '';
          const body = typeof payload.body === 'string' ? payload.body.slice(0, 500) : '';
          if (!title || !body) return;
          const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
          const safeData =
            typeof data.type === 'string' && ALLOWED_NOTIFY_TYPES.has(data.type) ? { type: data.type } : {};
          void notifyLocal(title, body, safeData);
          return;
        }
        if (payload?.type === 'bookit-push-token-request') {
          if (pushTokenRef.current) {
            deliverPushToken();
          } else {
            void registerForPushNotificationsAsync().then((token) => {
              if (token) {
                pushTokenRef.current = token;
                deliverPushToken();
              }
            });
          }
        }
      } catch {}
    },
    [deliverPushToken],
  );

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const triggerReload = useCallback(() => {
    clearRetryTimer();
    setLoadError(null);
    setIsLoading(true);
    if (webviewRef.current) {
      webviewRef.current.reload();
    } else {
      setWebKey((k) => k + 1);
    }
  }, [clearRetryTimer]);

  const scheduleAutoRetry = useCallback(() => {
    clearRetryTimer();
    const attempt = retryCountRef.current;
    const delay = BACKOFF_DELAYS_MS[Math.min(attempt, BACKOFF_DELAYS_MS.length - 1)];
    retryCountRef.current = attempt + 1;
    retryTimerRef.current = setTimeout(() => {
      triggerReload();
    }, delay);
  }, [clearRetryTimer, triggerReload]);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const offline = state.isConnected === false || state.isInternetReachable === false;
      setIsOffline((prevOffline) => {
        if (prevOffline && !offline) {
          retryCountRef.current = 0;
          triggerReload();
        }
        return offline;
      });
    });
    return () => {
      unsubscribe();
      clearRetryTimer();
    };
  }, [clearRetryTimer, triggerReload]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && loadError) {
        retryCountRef.current = 0;
        triggerReload();
      }
    });
    return () => sub.remove();
  }, [loadError, triggerReload]);

  const handleShouldStartLoadWithRequest = useCallback((request) => {
    const url = request?.url || '';
    if (!url) return false;
    if (
      url.startsWith('tel:') ||
      url.startsWith('mailto:') ||
      url.startsWith('maps:') ||
      url.includes('maps.google.com')
    ) {
      Linking.openURL(url).catch(() => {});
      return false;
    }
    return true;
  }, []);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar
        barStyle="dark-content"
        backgroundColor="#FEECE8"
        translucent={false}
      />

      {isLoading && !isOffline && !loadError && (
        <View style={styles.progressBarContainer} pointerEvents="none">
          <View style={styles.progressBarFill} />
        </View>
      )}

      {isOffline || loadError ? (
        <View style={styles.fallbackContainer}>
          <View style={styles.fallbackCard}>
            <Text style={styles.brandBadge}>BookIt! South Africa</Text>
            <Text style={styles.fallbackTitle}>
              {isOffline ? 'You appear to be offline' : 'Reconnecting to BookIt!…'}
            </Text>
            <Text style={styles.fallbackSubtitle}>
              {isOffline
                ? 'Please check your mobile data or Wi-Fi connection. BookIt! will reconnect automatically as soon as your signal returns.'
                : 'We are retrying the connection to BookIt! servers automatically.'}
            </Text>
            <TouchableOpacity
              style={styles.retryButton}
              activeOpacity={0.85}
              onPress={() => {
                retryCountRef.current = 0;
                triggerReload();
              }}
            >
              <Text style={styles.retryButtonText}>Retry Now</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <WebView
          key={webKey}
          ref={webviewRef}
          source={{ uri: BOOKIT_URL }}
          style={styles.webview}
          originWhitelist={['*']}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          sharedCookiesEnabled={true}
          thirdPartyCookiesEnabled={true}
          pullToRefreshEnabled={true}
          allowsBackForwardNavigationGestures={true}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
          onLoadStart={() => {
            setIsLoading(true);
          }}
          onLoadEnd={() => {
            setIsLoading(false);
            retryCountRef.current = 0;
            deliverPushToken();
          }}
          onMessage={handleWebViewMessage}
          onError={(syntheticEvent) => {
            const { nativeEvent } = syntheticEvent;
            setIsLoading(false);
            setLoadError(nativeEvent?.description || 'Connection error');
            scheduleAutoRetry();
          }}
          onHttpError={(syntheticEvent) => {
            const { nativeEvent } = syntheticEvent;
            if (nativeEvent?.statusCode >= 502) {
              setLoadError(`Server temporarily unavailable (${nativeEvent.statusCode})`);
              scheduleAutoRetry();
            }
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFF9F7',
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight || 0 : 0,
  },
  webview: {
    flex: 1,
    backgroundColor: '#FFF9F7',
  },
  progressBarContainer: {
    height: 3,
    width: '100%',
    backgroundColor: '#FEECE8',
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    width: '65%',
    backgroundColor: '#EE361C',
  },
  fallbackContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#FFF9F7',
  },
  fallbackCard: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    padding: 28,
    borderWidth: 1,
    borderColor: '#F3DFD9',
    alignItems: 'center',
  },
  brandBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#EE361C',
    textTransform: 'uppercase',
    letterSpacing: 1.5,
    marginBottom: 12,
  },
  fallbackTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#291822',
    textAlign: 'center',
    marginBottom: 10,
  },
  fallbackSubtitle: {
    fontSize: 14,
    lineHeight: 21,
    color: '#6E5A64',
    textAlign: 'center',
    marginBottom: 22,
  },
  retryButton: {
    backgroundColor: '#EE361C',
    paddingHorizontal: 28,
    paddingVertical: 13,
    borderRadius: 999,
  },
  retryButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});

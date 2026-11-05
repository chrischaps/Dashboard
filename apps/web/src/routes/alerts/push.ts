import {
  ALERTS_KINDS_PATH,
  ALERTS_PATH,
  ALERTS_SUBSCRIBE_PATH,
  ALERTS_TEST_PATH,
  ALERTS_UNSUBSCRIBE_PATH,
  type AlertKind,
  type AlertsStatus,
} from '@signal/shared';
import { serviceWorkerUrl } from '../../ui/remote';

// The browser's half of a phone's alerts (#250): the service worker, the permission, and the
// subscription. Each of these belongs to this machine's origin, so the laptop's and the desktop's
// Signal each ask once, and neither can see the other's.

/** Why this browser can't take alerts; null when it can. */
export function pushProblem(global: typeof globalThis = globalThis): string | null {
  if (!global.isSecureContext) return 'Alerts need HTTPS, which the tailnet address has.';
  if (!('serviceWorker' in global.navigator) || !('PushManager' in global))
    return "This browser can't receive alerts while Signal is closed.";
  return null;
}

async function ask<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    const text = await res.text();
    let said = text;
    try {
      said = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      // Not JSON: the gate's plain words.
    }
    throw new Error(said);
  }
  return (await res.json()) as T;
}

const post = <T>(path: string, body?: unknown) =>
  ask<T>(path, {
    method: 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });

export const readAlerts = () => ask<AlertsStatus>(ALERTS_PATH);

export const setAlertKinds = (kinds: AlertKind[]) =>
  post<AlertsStatus>(ALERTS_KINDS_PATH, { kinds });

export const sendTestAlert = () => post<{ ok: boolean }>(ALERTS_TEST_PATH);

const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Must run from a tap: browsers only offer the permission prompt to a person's gesture. */
export async function turnOn(publicKey: string): Promise<AlertsStatus> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications are blocked for this site. Allow them in the browser’s site settings.'
        : 'Notifications weren’t allowed, so alerts are still off.',
    );
  }
  // The worker the offline page shares (#249): one URL, or each would replace the other.
  await navigator.serviceWorker.register(serviceWorkerUrl(), { updateViaCache: 'none' });
  const registration = await navigator.serviceWorker.ready;
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: fromBase64Url(publicKey),
    }));
  return post<AlertsStatus>(ALERTS_SUBSCRIBE_PATH, subscription.toJSON());
}

export async function turnOff(): Promise<AlertsStatus> {
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe();
  return post<AlertsStatus>(ALERTS_UNSUBSCRIBE_PATH);
}

/**
 * Says the browser still holds what signald thinks it does. A browser can lose a subscription, and
 * a re-pair makes a new device, so on each visit the page puts them back in step. Never prompts.
 */
export async function reconcile(status: AlertsStatus): Promise<AlertsStatus> {
  if (Notification.permission !== 'granted' || !status.publicKey) return status;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (status.subscribed) return subscription ? status : turnOn(status.publicKey);
  return subscription ? post<AlertsStatus>(ALERTS_SUBSCRIBE_PATH, subscription.toJSON()) : status;
}

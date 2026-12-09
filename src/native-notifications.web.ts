import { registerWebDevice, unregisterDevice } from './backend';

const assignmentPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const publicKey = process.env.EXPO_PUBLIC_WEB_PUSH_KEY;
const serviceWorkers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
let registration: ServiceWorkerRegistration | undefined;
let deviceUpdate: Promise<unknown> = Promise.resolve();
void serviceWorkers?.register('/sw.js').then(() => serviceWorkers.ready).then((ready) => {
  registration = ready;
}).catch(() => {
  // The app still works when the browser cannot set up background reminders.
});

type Enrollment = { token: string; disconnect?: true };
const enrollmentKey = (memberId: string) => 'chores.web-push.' + memberId;

function enrollment(memberId: string): Enrollment | null {
  const value = localStorage.getItem(enrollmentKey(memberId));
  return value ? JSON.parse(value) as Enrollment : null;
}

function publicKeyBytes(key: string) {
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
}

function permissionDenied() {
  return globalThis.Notification?.permission === 'denied';
}

function updateDevice<T>(operation: () => Promise<T>) {
  const result = deviceUpdate.then(operation);
  deviceUpdate = result.catch(() => {});
  return result;
}

async function saveSubscription(memberId: string, subscription: PushSubscription) {
  const { keys } = subscription.toJSON();
  if (!keys?.p256dh || !keys.auth) throw new Error('Your browser could not create a push subscription.');
  const previous = enrollment(memberId);
  const token = await registerWebDevice(memberId, subscription.endpoint, keys.p256dh, keys.auth);
  localStorage.setItem(enrollmentKey(memberId), JSON.stringify({ token }));
  if (previous && previous.token !== token) await unregisterDevice(previous.token);
}

export async function remindersEnabled(memberId: string) {
  const saved = enrollment(memberId);
  return !!saved && !saved.disconnect && globalThis.Notification?.permission === 'granted' &&
    !!await registration?.pushManager?.getSubscription();
}

export function syncReminderToken(memberId: string) {
  return updateDevice(async () => {
    const saved = enrollment(memberId);
    if (!saved) return;
    if (saved.disconnect || permissionDenied()) {
      await unregisterDevice(saved.token);
      localStorage.removeItem(enrollmentKey(memberId));
      return;
    }

    if (!registration?.pushManager) return;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await saveSubscription(memberId, subscription);
    else {
      await unregisterDevice(saved.token);
      localStorage.removeItem(enrollmentKey(memberId));
    }
  });
}

export async function enableReminders(memberId: string) {
  if (!publicKey) throw new Error('Web push has not been configured for this build.');
  if (!globalThis.Notification) {
    throw new Error('On iPhone, add ChoreAI to your Home Screen from Safari, then open it from its icon to enable reminders.');
  }
  if (!registration?.pushManager) throw new Error('Background reminders are unavailable. Refresh ChoreAI and try again.');
  if (permissionDenied()) return false;

  // On iPhone the subscription must start within the original tap.
  try {
    const subscription = registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: publicKeyBytes(publicKey),
    });
    await updateDevice(async () => saveSubscription(memberId, await subscription));
    return true;
  } catch (failure) {
    if (permissionDenied()) return false;
    throw failure;
  }
}

export function disableReminders(memberId: string, signal?: AbortSignal) {
  return updateDevice(async () => {
    const saved = enrollment(memberId);
    if (!saved) return;
    localStorage.setItem(enrollmentKey(memberId), JSON.stringify({ token: saved.token, disconnect: true }));
    const unsubscribe = registration?.pushManager?.getSubscription()
      .then((subscription) => subscription?.unsubscribe()).catch(() => {});
    await unregisterDevice(saved.token, signal);
    localStorage.removeItem(enrollmentKey(memberId));
    await unsubscribe;
  });
}

export function watchReminderTaps(open: (id: string) => void) {
  const url = new URL(window.location.href);
  const initial = url.searchParams.get('assignment');
  if (initial) {
    url.searchParams.delete('assignment');
    window.history.replaceState(window.history.state, '', url);
    if (assignmentPattern.test(initial)) open(initial);
  }

  const receive = (message: MessageEvent) => {
    const id = message.data?.assignmentId;
    if (typeof id === 'string' && assignmentPattern.test(id)) open(id);
  };
  serviceWorkers?.addEventListener('message', receive);
  return () => serviceWorkers?.removeEventListener('message', receive);
}

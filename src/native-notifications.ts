import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { registerDevice, unregisterDevice } from './backend';

const deviceKey = 'chores.push-device';
const channel = 'chore-reminders';
let deviceUpdate: Promise<unknown> = Promise.resolve();

function pendingDisconnectKey(memberId: string) {
  return 'chores.push-disconnect.' + memberId;
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

function allowed(settings: Notifications.NotificationPermissionsStatus) {
  return settings.granted || settings.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}

async function savedDevice() {
  const value = await AsyncStorage.getItem(deviceKey);
  return value ? JSON.parse(value) as { memberId: string; token: string } : null;
}

async function getToken() {
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) throw new Error('This build needs an Expo project ID before it can receive reminders.');
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

async function connect(memberId: string, previous: string, userRequested = false) {
  const token = await getToken();
  const pendingKey = pendingDisconnectKey(memberId);
  if (!userRequested && await AsyncStorage.getItem(pendingKey)) return;
  await registerDevice(token);
  if (previous && previous !== token) await unregisterDevice(previous);
  await AsyncStorage.setItem(deviceKey, JSON.stringify({ memberId, token }));
  if (userRequested) await AsyncStorage.removeItem(pendingKey);
}

function updateDevice<T>(operation: () => Promise<T>) {
  const result = deviceUpdate.then(operation);
  deviceUpdate = result.catch(() => {});
  return result;
}

export async function remindersEnabled(memberId: string) {
  const device = await savedDevice();
  return device?.memberId === memberId &&
    !await AsyncStorage.getItem(pendingDisconnectKey(memberId)) &&
    allowed(await Notifications.getPermissionsAsync());
}

export function syncReminderToken(memberId: string) {
  return updateDevice(async () => {
    if (await AsyncStorage.getItem(pendingDisconnectKey(memberId))) {
      await disconnect(memberId);
      return;
    }
    const device = await savedDevice();
    if (device?.memberId !== memberId) return;
    if (allowed(await Notifications.getPermissionsAsync())) await connect(memberId, device.token);
    else await disconnect(memberId);
  });
}

export function enableReminders(memberId: string) {
  return updateDevice(async () => {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(channel, {
        name: 'Chore reminders',
        importance: Notifications.AndroidImportance.HIGH,
        sound: 'default',
      });
    }
    const current = await Notifications.getPermissionsAsync();
    const permissions = allowed(current) ? current : await Notifications.requestPermissionsAsync();
    if (!allowed(permissions)) return false;
    const previous = await savedDevice();
    await connect(memberId, previous?.memberId === memberId ? previous.token : '', true);
    return true;
  });
}

async function disconnect(memberId: string, signal?: AbortSignal) {
  const pendingKey = pendingDisconnectKey(memberId);
  const pendingToken = await AsyncStorage.getItem(pendingKey);
  const current = await savedDevice();
  if (signal?.aborted) return;
  const token = current?.memberId === memberId ? current.token : pendingToken;
  if (token) await unregisterDevice(token, signal);
  if (current?.memberId === memberId) await AsyncStorage.removeItem(deviceKey);
  await AsyncStorage.removeItem(pendingKey);
}

export async function disableReminders(memberId: string, signal?: AbortSignal) {
  const current = await savedDevice();
  if (current?.memberId === memberId) {
    await AsyncStorage.setItem(pendingDisconnectKey(memberId), current.token);
  }
  await updateDevice(() => disconnect(memberId, signal));
}

export function watchReminderTaps(open: (id: string) => void) {
  const handle = (response: Notifications.NotificationResponse) => {
    const id = response.notification.request.content.data?.assignmentId;
    if (typeof id === 'string' && /^[\da-f-]{36}$/i.test(id)) open(id);
    Notifications.clearLastNotificationResponse();
  };
  const listener = Notifications.addNotificationResponseReceivedListener(handle);
  const recent = Notifications.getLastNotificationResponse();
  if (recent) handle(recent);
  return () => listener.remove();
}

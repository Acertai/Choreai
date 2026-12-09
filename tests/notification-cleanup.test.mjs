import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { mock } from 'node:test';

const appStorage = new Map();
const registrations = new Map([['household-token', 'household-member']]);
const notificationModule = new URL('../src/native-notifications.ts', import.meta.url).href;
const backendModule = new URL('../src/backend.ts', import.meta.url).href;
let member = 'household-member';
let online = false;
let lastResponse;
let notificationListener;

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './backend' && context.parentURL === notificationModule) {
      return nextResolve(backendModule, context);
    }
    return nextResolve(specifier, context);
  },
});

mock.module('@react-native-async-storage/async-storage', { exports: { default: {
  getItem: async (key) => appStorage.get(key) ?? null,
  setItem: async (key, value) => { appStorage.set(key, value); },
  removeItem: async (key) => { appStorage.delete(key); },
} } });
mock.module('expo-constants', { exports: { default: {} } });
mock.module('expo-notifications', { exports: {
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  addNotificationResponseReceivedListener: (listener) => {
    notificationListener = listener;
    return { remove: () => { notificationListener = null; } };
  },
  getLastNotificationResponse: () => lastResponse,
  clearLastNotificationResponse: () => { lastResponse = null; },
} });
mock.module('react-native', { exports: { Platform: { OS: 'ios' } } });
mock.module(backendModule, { exports: {
  registerDevice: async () => { assert.fail('Signing in again must not re-enable reminders'); },
  unregisterDevice: async (token) => {
    if (!online) throw new Error('Connection lost');
    if (registrations.get(token) === member) registrations.delete(token);
  },
} });

const { disableReminders, remindersEnabled, syncReminderToken, watchReminderTaps } = await import(notificationModule);
hooks.deregister();

test('failed notification cleanup is retried when the original account returns', async () => {
  appStorage.set('chores.push-device', JSON.stringify({ memberId: member, token: 'household-token' }));
  const { signal } = new AbortController();

  await assert.rejects(disableReminders(member, signal), /Connection lost/);
  assert.equal(await remindersEnabled(member), false);

  online = true;
  member = 'review-member';
  appStorage.set('chores.push-device', JSON.stringify({ memberId: member, token: 'review-token' }));
  registrations.set('review-token', member);

  member = 'household-member';
  await syncReminderToken(member);
  assert.deepEqual([...registrations], [['review-token', 'review-member']]);
  assert.equal(await remindersEnabled(member), false);
});

test('worker review and reminder notifications open the assignment on cold and active taps', () => {
  const response = (kind, assignmentId) => ({
    notification: { request: { content: { data: { kind, assignmentId } } } },
  });
  const kitchen = 'a4ce2d52-83ae-41f8-9daf-d5dc68282e72';
  const trash = '05ff2b2f-b604-4051-b3fc-af4a4e1abc2a';
  const opened = [];
  lastResponse = response('review', kitchen);
  const stopWatching = watchReminderTaps((id) => opened.push(id));
  notificationListener(response('reminder', trash));

  assert.deepEqual(opened, [kitchen, trash]);
  assert.equal(lastResponse, null);
  stopWatching();
  assert.equal(notificationListener, null);
});

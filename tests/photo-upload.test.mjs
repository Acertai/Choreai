import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test, { mock } from 'node:test';

process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://chores.example';
process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'fixture-key';

const backendUrl = new URL('../src/backend.ts', import.meta.url).href;
const storageUrl = new URL('../src/session-storage.ts', import.meta.url).href;
const nativeModules = new Map();
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './session-storage' && context.parentURL === backendUrl) {
      return nextResolve(storageUrl, context);
    }
    if (nativeModules.has(specifier)) return nextResolve(nativeModules.get(specifier), context);
    return nextResolve(specifier, context);
  },
});

function nativeMock(name, exports) {
  const url = `data:text/javascript,export{}//#${name}`;
  nativeModules.set(name, url);
  mock.module(url, { exports });
}

let selection = 0;
const sentBodies = [];
const rpcCalls = [];
nativeMock('expo-crypto', { randomUUID });
nativeMock('expo-image-picker', {
  launchImageLibraryAsync: async () => ({
    canceled: false,
    assets: [{ uri: `file:///selected-${++selection}.jpeg`, width: 400, height: 300 }],
  }),
});
nativeMock('expo-file-system', { File: class { exists = false; } });
nativeMock('expo-image-manipulator', {
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: { manipulate: (uri) => ({
    renderAsync: async () => ({ saveAsync: async () => ({ uri, base64: 'aGVsbG8=' }) }),
  }) },
});
nativeMock('react-native-url-polyfill/auto', {});
nativeMock('react-native', { Platform: { OS: 'ios' } });
mock.module('@react-native-async-storage/async-storage', { exports: { default: {} } });
mock.module(storageUrl, { exports: { sessionStorage: {}, removeLegacySessions: async () => {} } });
mock.module('@supabase/supabase-js', { exports: {
  FunctionsHttpError: class extends Error {},
  isAuthRetryableFetchError: () => false,
  processLock: {},
  createClient: () => ({
    rpc: async (name, args) => { rpcCalls.push([name, args]); return { data: { id: 'chore' } }; },
    functions: { invoke: async (name, { body }) => {
      assert.equal(name, 'submit-photo');
      sentBodies.push(body);
      if (sentBodies.length === 1) return { error: new Error('Connection lost') };
      return { data: { proof: { id: body.uploadId } } };
    } },
  }),
} });

const { pickProof } = await import('../src/proof.ts');
const { submitPhoto, createChore, updateChore, setFirstAssignee, finishChore, saveReminder, loadHistory } = await import(backendUrl);
hooks.deregister();

test('a retry reuses the upload UUID of the selected photo and a replacement generates a new UUID', async () => {
  const first = await pickProof(false);
  assert.match(first.uploadId, /^[a-f\d-]{36}$/i);
  await assert.rejects(submitPhoto('assignment', first), /Connection lost/);
  await submitPhoto('assignment', first);

  const replacement = await pickProof(false);
  await submitPhoto('assignment', replacement);

  assert.deepEqual(sentBodies[0], { assignmentId: 'assignment', uploadId: first.uploadId, photo: first.base64 });
  assert.deepEqual(sentBodies[1], sentBodies[0]);
  assert.notEqual(sentBodies[2].uploadId, first.uploadId);
  assert.equal(sentBodies[2].uploadId, replacement.uploadId);
});


test('chore setup, edits, reminders and completion use the saved chore and turn IDs', async () => {
  const settings = {
    title: 'Water the herbs', instructions: 'Water each pot.', checklist: ['Basil', 'Mint'],
    completion_mode: 'photo_with_approval', approvals_required: 1, timing_anchor: 'scheduled_date',
    delay_days: 1, opening_mode: 'at_handoff', default_reminder_time: '09:00', rotation_member_ids: ['c', 'a'],
  };
  await createChore(settings, 'a');
  await updateChore('chore', settings, 3);
  await setFirstAssignee('seeded-chore', 'b');
  const preference = { chore_id: 'chore', preferred_time: '08:35', repeat_minutes: 240, muted: false };
  await saveReminder({ ...preference, uses_default_time: false });
  await saveReminder({ ...preference, uses_default_time: true, muted: true });
  await finishChore('turn');
  assert.deepEqual(rpcCalls, [
    ['chore_create', { p_settings: settings, p_first_member_id: 'a' }],
    ['chore_update', { p_chore_id: 'chore', p_settings: settings, p_expected_revision: 3 }],
    ['chore_start', { p_chore_id: 'seeded-chore', p_first_member_id: 'b' }],
    ['chore_save_preferences', { p_chore_id: 'chore', p_preferred_time: '08:35', p_repeat_minutes: 240, p_muted: false }],
    ['chore_save_preferences', { p_chore_id: 'chore', p_preferred_time: null, p_repeat_minutes: 240, p_muted: true }],
    ['chore_finish', { p_assignment_id: 'turn' }],
  ]);
});

test('History asks for the next page with both cursor values', async () => {
  const start = rpcCalls.length;
  await loadHistory(null);
  await loadHistory({ completed_at: '2026-12-08T07:00:00Z', id: 'turn' });
  assert.deepEqual(rpcCalls.slice(start), [
    ['chore_history', { p_before_completed_at: null, p_before_id: null }],
    ['chore_history', { p_before_completed_at: '2026-12-08T07:00:00Z', p_before_id: 'turn' }],
  ]);
});

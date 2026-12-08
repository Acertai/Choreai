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
    functions: { invoke: async (name, { body }) => {
      assert.equal(name, 'submit-photo');
      sentBodies.push(body);
      if (sentBodies.length === 1) return { error: new Error('Connection lost') };
      return { data: { proof: { id: body.uploadId } } };
    } },
  }),
} });

const { pickProof } = await import('../src/proof.ts');
const { submitPhoto } = await import(backendUrl);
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

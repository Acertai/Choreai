import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import test, { mock } from 'node:test';

const appStorage = new Map();
const nativeKeyStore = new Map();

mock.module('@react-native-async-storage/async-storage', { exports: { default: {
  getItem: async (key) => appStorage.get(key) ?? null,
  getAllKeys: async () => [...appStorage.keys()],
  setItem: async (key, value) => { appStorage.set(key, value); },
  removeItem: async (key) => { appStorage.delete(key); },
  multiRemove: async (keys) => { for (const key of keys) appStorage.delete(key); },
} } });
mock.module('expo-secure-store', { exports: {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key) => nativeKeyStore.get(key) ?? null,
  setItemAsync: async (key, value) => { nativeKeyStore.set(key, value); },
  deleteItemAsync: async (key) => { nativeKeyStore.delete(key); },
} });
mock.module('expo-crypto', { exports: {
  AESEncryptionKey: {
    generate: async () => {
      const key = randomBytes(32);
      return { raw: key, encoded: async () => key.toString('base64') };
    },
    import: async (encoded) => ({ raw: Buffer.from(encoded, 'base64') }),
  },
  AESSealedData: { fromCombined: (encoded) => Buffer.from(encoded, 'base64') },
  aesEncryptAsync: async (value, key) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key.raw, iv);
    const body = Buffer.concat([cipher.update(value), cipher.final()]);
    return { combined: async () => Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64') };
  },
  aesDecryptAsync: async (value, key) => {
    const decipher = createDecipheriv('aes-256-gcm', key.raw, value.subarray(0, 12));
    decipher.setAuthTag(value.subarray(-16));
    return new Uint8Array(Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]));
  },
} });

const { sessionStorage, removeLegacySessions } = await import('../src/session-storage.ts');

test('session storage round-trips large Unicode sessions and only keeps ciphertext in AsyncStorage', async () => {
  const key = 'chores.auth.household';
  const value = JSON.stringify({ access_token: 'fixture-token', user: { name: '🏡'.repeat(900) } });

  await sessionStorage.setItem(key, value);

  assert.equal(await sessionStorage.getItem(key), value);
  assert.equal(appStorage.size, 1);
  assert.equal([...appStorage.values()][0].includes('fixture-token'), false);
  assert.equal(nativeKeyStore.size, 1);

  await sessionStorage.removeItem(key);
  assert.equal(await sessionStorage.getItem(key), null);
  assert.equal(nativeKeyStore.size, 0);
  assert.equal(appStorage.size, 0);
});

test('legacy cleanup removes plaintext sessions for both backends and preserves other preferences', async () => {
  appStorage.set('chores.auth.household', 'old household session');
  appStorage.set('chores.auth.review', 'old review session');
  appStorage.set('chores.auth.review-code-verifier', 'old verifier');
  appStorage.set('chores.backend-mode', 'review');

  await removeLegacySessions();

  assert.deepEqual([...appStorage], [['chores.backend-mode', 'review']]);
});

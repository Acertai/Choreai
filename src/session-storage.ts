import AsyncStorage from '@react-native-async-storage/async-storage';
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const secureOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export const sessionStorage = {
  async getItem(key: string) {
    const ciphertext = await AsyncStorage.getItem('chores.encrypted.' + key);
    if (!ciphertext) return null;

    const storedKey = await SecureStore.getItemAsync(key, secureOptions);
    if (!storedKey) return null;

    try {
      const encryptionKey = await AESEncryptionKey.import(storedKey, 'base64');
      const plaintext = await aesDecryptAsync(AESSealedData.fromCombined(ciphertext), encryptionKey);
      return new TextDecoder().decode(plaintext);
    } catch {
      // A corrupt or unrestorable session requires sign-in again.
      return null;
    }
  },

  async setItem(key: string, value: string) {
    const storedKey = await SecureStore.getItemAsync(key, secureOptions);
    const encryptionKey = storedKey
      ? await AESEncryptionKey.import(storedKey, 'base64')
      : await AESEncryptionKey.generate();
    if (!storedKey) {
      await SecureStore.setItemAsync(key, await encryptionKey.encoded('base64'), secureOptions);
    }
    const ciphertext = await aesEncryptAsync(new TextEncoder().encode(value), encryptionKey);
    await AsyncStorage.setItem('chores.encrypted.' + key, await ciphertext.combined('base64'));
  },

  async removeItem(key: string) {
    await SecureStore.deleteItemAsync(key, secureOptions);
    await AsyncStorage.removeItem('chores.encrypted.' + key);
  },
};

export async function removeLegacySessions() {
  const keys = await AsyncStorage.getAllKeys();
  const sessionKeys = keys.filter((key) =>
    key === 'chores.auth.household' || key === 'chores.auth.review' ||
    key.startsWith('chores.auth.household-') || key.startsWith('chores.auth.review-'),
  );
  if (sessionKeys.length) await AsyncStorage.multiRemove(sessionKeys);
}

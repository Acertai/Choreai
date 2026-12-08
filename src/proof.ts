import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

export type Proof = { uri: string; base64: string; uploadId: string };

export function discardProof(uri: string) {
  if (Platform.OS === 'web') {
    if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
    return;
  }
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Cache files can already have been cleared by the OS.
  }
}

export async function pickProof(fromCamera: boolean): Promise<Proof | null> {
  if (fromCamera && Platform.OS !== 'web') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('Allow camera access in phone settings, or choose a photo from your library.');
  }

  const result = await (fromCamera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync)({
    mediaTypes: ['images'],
    quality: 1,
  });
  if (result.canceled) return null;

  const source = result.assets[0];
  try {
    for (const [maxSide, compression] of [[1280, 0.72], [960, 0.56], [720, 0.48]]) {
      const image = ImageManipulator.manipulate(source.uri);
      if (Math.max(source.width, source.height) > maxSide) {
        image.resize(source.width >= source.height ? { width: maxSide } : { height: maxSide });
      }
      const rendered = await image.renderAsync();
      const { uri, base64 } = await rendered.saveAsync({ base64: true, compress: compression, format: SaveFormat.JPEG });
      if (base64 && base64.length <= 819200) return { uri, base64, uploadId: randomUUID() };
      discardProof(uri);
    }
    throw new Error('This photo is too large. Try taking a new one.');
  } finally {
    if (fromCamera) discardProof(source.uri);
  }
}

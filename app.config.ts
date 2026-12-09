import type { ExpoConfig } from 'expo/config';

const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
const androidServices = process.env.GOOGLE_SERVICES_JSON;
const applicationId = 'app.householdchores.mobile';
const appName = 'ChoreAI';

const config: ExpoConfig = {
  name: appName,
  slug: 'household-chores',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  ios: {
    bundleIdentifier: applicationId,
    supportsTablet: true,
    config: { usesNonExemptEncryption: false },
  },
  android: {
    package: applicationId,
    ...(androidServices ? { googleServicesFile: androidServices } : {}),
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#1D473D' },
  },
  web: { bundler: 'metro', output: 'single' },
  plugins: [
    'expo-secure-store',
    ['expo-image-picker', {
      photosPermission: `Allow ${appName} to select a photo as chore evidence.`,
      cameraPermission: `Allow ${appName} to take a photo as chore evidence.`,
      microphonePermission: false,
    }],
    ['expo-notifications', {
      icon: './assets/notification.png',
      color: '#1D473D',
      defaultChannel: 'chore-reminders',
    }],
  ],
  extra: projectId ? { eas: { projectId } } : {},
};

export default config;

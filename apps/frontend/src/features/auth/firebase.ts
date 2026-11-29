import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';

/**
 * Browser-side Firebase is used only to obtain a short-lived ID token. All
 * authorisation decisions happen on the API after server-side verification.
 */
const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

const INVALID_CONFIG_VALUES = new Set([
  'undefined',
  'null',
  'none',
  'placeholder',
  'changeme',
  'change-me',
  'replace-me',
  'todo',
  'xxx',
]);

function isUsableConfigValue(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase() ?? '';
  if (!normalized || INVALID_CONFIG_VALUES.has(normalized)) return false;
  return !/(placeholder|your[-_]|change[-_]?me|replace[-_]?me|example|dummy|sample)/.test(normalized);
}

export function isGoogleSignInConfigured(): boolean {
  return Object.values(config).every(isUsableConfigValue);
}

export async function getIdTokenWithGoogle(): Promise<string> {
  if (!isGoogleSignInConfigured()) {
    throw new Error('Google sign-in is not configured for this deployment');
  }

  const app = getApps().length ? getApp() : initializeApp(config);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(getAuth(app), provider);
  return credential.user.getIdToken();
}

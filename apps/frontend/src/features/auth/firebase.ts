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

function mapFirebaseAuthError(error: unknown): Error {
  const code =
    error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  switch (code) {
    case 'auth/unauthorized-domain':
      return new Error(
        `This domain (${window.location.hostname}) is not authorised for Google sign-in in Firebase Console. Add it under Authentication → Settings → Authorized domains.`,
      );
    case 'auth/operation-not-allowed':
      return new Error(
        'Google sign-in provider is disabled in Firebase Console. Enable it under Authentication → Sign-in method → Google.',
      );
    case 'auth/popup-blocked':
      return new Error('Google sign-in popup was blocked by your browser. Allow popups for this site and try again.');
    case 'auth/popup-closed-by-user':
      return new Error('Google sign-in was cancelled before completing.');
    case 'auth/network-request-failed':
      return new Error('Network error while contacting Google sign-in. Check your internet connection and retry.');
    case 'auth/invalid-api-key':
      return new Error('Firebase API key is invalid for this deployment.');
    default:
      return error instanceof Error ? error : new Error('Google sign-in failed');
  }
}

export async function getIdTokenWithGoogle(): Promise<string> {
  if (!isGoogleSignInConfigured()) {
    throw new Error('Google sign-in is not configured for this deployment');
  }

  try {
    const app = getApps().length ? getApp() : initializeApp(config);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const credential = await signInWithPopup(getAuth(app), provider);
    return await credential.user.getIdToken();
  } catch (error) {
    throw mapFirebaseAuthError(error);
  }
}

import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, googleProvider } from './firebase';

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send'];

// Configure least-privilege Gmail send scope once on the shared provider instance
let scopeAdded = false;
function ensureGmailScope() {
  if (!scopeAdded) {
    for (const scope of GMAIL_SCOPES) {
      googleProvider.addScope(scope);
    }
    scopeAdded = true;
  }
}

// Access token lives strictly in JS memory (never localStorage or sessionStorage)
let isSigningIn = false;
let cachedGmailToken: string | null = null;
let cachedGmailEmail: string | null = null;

type GmailAuthListener = (state: {
  user: User | null;
  email: string | null;
  connected: boolean;
}) => void;

const listeners = new Set<GmailAuthListener>();

function emitAuthState(user: User | null) {
  const state = {
    user,
    email: cachedGmailEmail,
    connected: Boolean(cachedGmailToken),
  };
  for (const fn of listeners) {
    fn(state);
  }
}

onAuthStateChanged(auth, (user) => {
  if (!user) {
    cachedGmailToken = null;
    cachedGmailEmail = null;
    emitAuthState(null);
  } else if (!isSigningIn && !cachedGmailToken) {
    cachedGmailEmail = user.email || null;
    emitAuthState(user);
  }
});

export function subscribeGmailAuth(listener: GmailAuthListener): () => void {
  listeners.add(listener);
  listener({
    user: auth.currentUser,
    email: cachedGmailEmail,
    connected: Boolean(cachedGmailToken),
  });
  return () => {
    listeners.delete(listener);
  };
}

export async function connectGmailAccount(): Promise<{
  email: string;
  accessToken: string;
}> {
  ensureGmailScope();
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Gmail send permission from Google.');
    }
    cachedGmailToken = credential.accessToken;
    cachedGmailEmail = result.user.email || '';
    emitAuthState(result.user);
    return {
      email: cachedGmailEmail,
      accessToken: cachedGmailToken,
    };
  } finally {
    isSigningIn = false;
  }
}

export function getCachedGmailToken(): string | null {
  return cachedGmailToken;
}

export function getConnectedGmailEmail(): string | null {
  return cachedGmailEmail;
}

export function clearCachedGmailToken(): void {
  cachedGmailToken = null;
  emitAuthState(auth.currentUser);
}

export async function disconnectGmailAccount(): Promise<void> {
  cachedGmailToken = null;
  cachedGmailEmail = null;
  await signOut(auth).catch(() => {});
  emitAuthState(null);
}

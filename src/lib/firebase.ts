import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  setPersistence,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export { firebaseConfig };

const REMEMBER_ME_PREF_KEY = 'nexgpt_remember_me_pref';

export function getSavedRememberMePreference(): boolean {
  try {
    const raw = localStorage.getItem(REMEMBER_ME_PREF_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setSavedRememberMePreference(rememberMe: boolean): void {
  try {
    localStorage.setItem(REMEMBER_ME_PREF_KEY, rememberMe ? 'true' : 'false');
  } catch {
    // Ignore storage restriction errors
  }
}

/**
 * Configures Firebase Web Authentication persistence BEFORE starting an auth flow.
 * - rememberMe = true  -> browserLocalPersistence (persists across tabs, window close, and browser restart)
 * - rememberMe = false -> browserSessionPersistence (persists only for the active browser tab/session)
 */
export async function applyAuthPersistence(rememberMe: boolean): Promise<void> {
  setSavedRememberMePreference(rememberMe);
  const mode = rememberMe ? browserLocalPersistence : browserSessionPersistence;
  await setPersistence(auth, mode);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

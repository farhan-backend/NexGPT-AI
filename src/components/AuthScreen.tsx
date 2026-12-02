import React, { useState } from 'react';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Mail,
  Moon,
  Sun,
  UserPlus,
  X,
} from 'lucide-react';
import { useTheme } from '../context/ThemeProvider';
import {
  applyAuthPersistence,
  auth,
  firebaseConfig,
  getSavedRememberMePreference,
  setSavedRememberMePreference,
} from '../lib/firebase';
import { NexGPTLogo } from './NexGPTLogo';

interface AuthScreenProps {
  onAuthenticated?: (preferredDisplayName?: string) => void;
}

/**
 * Active authentication methods rendered on the sign-in screen.
 * Structured as an extensible list so additional providers can be added back cleanly later.
 */
export type ActiveAuthMethod = 'google' | 'email-signin' | 'email-register';

export const ENABLED_AUTH_METHODS: readonly ActiveAuthMethod[] = [
  'google',
  'email-signin',
  'email-register',
] as const;

type AuthView = 'options' | 'email-signin' | 'email-register' | 'email-reset';

type LegalModalTab = 'terms' | 'privacy' | null;

function GoogleLogoIcon() {
  return (
    <svg className="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

type AuthFlowContext = 'google' | 'email-signin' | 'email-register' | 'email-reset';

function mapFirebaseAuthError(
  error: unknown,
  context: AuthFlowContext = 'email-signin'
): {
  message: string;
  setupHint?: string;
  consoleUrl?: string;
} {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const providersUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`;
  const settingsUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return { message: 'Sign-in was cancelled before completion. Please try again.' };
    case 'auth/popup-blocked':
      return {
        message: 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.',
      };
    case 'auth/invalid-email':
      return { message: 'Please enter a valid email address.' };
    case 'auth/user-disabled':
      return { message: 'This user account has been disabled.' };
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return {
        message: 'Invalid email address or password. Please check your credentials and try again.',
        setupHint:
          context === 'email-signin'
            ? "If you previously signed in using 'Continue with Google' with this Gmail address, either tap 'Continue with Google' or click 'Forgot password?' to set an email password."
            : undefined,
      };
    case 'auth/email-already-in-use':
      return {
        message: 'An account with this email already exists. Try signing in instead.',
        setupHint:
          "If this is your Gmail address and you signed in with Google before, use 'Continue with Google' or 'Forgot password?' to set an email password.",
      };
    case 'auth/weak-password':
      return { message: 'Password must be at least 6 characters long.' };
    case 'auth/too-many-requests':
      return {
        message: 'Too many authentication attempts. Please wait a few minutes before trying again.',
      };
    case 'auth/network-request-failed':
      return {
        message: 'Network error while contacting Firebase Authentication. Please check your internet connection and try again.',
      };
    case 'auth/operation-not-allowed':
    case 'auth/configuration-not-found':
      return {
        message: `Email & Password sign-in is disabled in Firebase project "${firebaseConfig.projectId}".`,
        setupHint:
          'Open Firebase Console → Authentication → Sign-in method → Email/Password, toggle Enable ON, and click Save.',
        consoleUrl: providersUrl,
      };
    case 'auth/unauthorized-domain':
      return {
        message: 'This domain is not yet authorized in Firebase Authentication.',
        setupHint: `Add "${window.location.hostname}" under Firebase Console → Authentication → Settings → Authorized domains.`,
        consoleUrl: settingsUrl,
      };
    default:
      return {
        message:
          error instanceof Error && error.message
            ? error.message.replace(/^Firebase:\s*/i, '')
            : 'Authentication failed. Please try again.',
      };
  }
}

interface RememberMeControlProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

function RememberMeControl({ checked, disabled, onChange }: RememberMeControlProps) {
  return (
    <div className="flex items-center justify-between pt-0.5">
      <label className="group inline-flex cursor-pointer items-center gap-2.5 select-none">
        <span className="relative flex h-4.5 w-4.5 items-center justify-center">
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked)}
            className="peer sr-only"
          />
          <span
            className={`flex h-4.5 w-4.5 items-center justify-center rounded-md border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)] peer-focus-visible:ring-offset-1 ${
              checked
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                : 'border-[var(--border-strong)] bg-[var(--bg-main)] group-hover:border-[var(--accent)]'
            }`}
          >
            {checked && <Check className="h-3 w-3 stroke-[2.75]" />}
          </span>
        </span>
        <span className="text-xs font-medium text-[var(--text-primary)]">
          Remember me
        </span>
      </label>
      <span className="text-[11px] text-[var(--text-secondary)]">
        {checked ? 'Stay signed in' : 'This session only'}
      </span>
    </div>
  );
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const [view, setView] = useState<AuthView>('options');
  const [rememberMe, setRememberMe] = useState<boolean>(() => getSavedRememberMePreference());
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [setupHint, setSetupHint] = useState<string | null>(null);
  const [setupConsoleUrl, setSetupConsoleUrl] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [legalModal, setLegalModal] = useState<LegalModalTab>(null);

  // Email Auth state
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleToggleRememberMe = (next: boolean) => {
    setRememberMe(next);
    setSavedRememberMePreference(next);
  };

  const clearFeedback = () => {
    setErrorMessage(null);
    setSetupHint(null);
    setSetupConsoleUrl(null);
    setStatusMessage(null);
  };

  const applyMappedError = (err: unknown, context: AuthFlowContext) => {
    const mapped = mapFirebaseAuthError(err, context);
    setErrorMessage(mapped.message);
    if (mapped.setupHint) setSetupHint(mapped.setupHint);
    if (mapped.consoleUrl) setSetupConsoleUrl(mapped.consoleUrl);
  };

  const handleGoogleSignIn = async () => {
    clearFeedback();
    setIsLoading(true);
    try {
      await applyAuthPersistence(rememberMe);
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      onAuthenticated?.(cred.user.displayName || undefined);
    } catch (err) {
      applyMappedError(err, 'google');
    } finally {
      setIsLoading(false);
    }
  };

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setIsLoading(true);
    try {
      await applyAuthPersistence(rememberMe);
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      onAuthenticated?.(cred.user.displayName || undefined);
    } catch (err) {
      applyMappedError(err, 'email-signin');
    } finally {
      setIsLoading(false);
    }
  };

  const handleEmailRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanName = fullName.trim();
    const cleanEmail = email.trim();

    if (cleanName.length < 2) {
      setErrorMessage('Please enter your full name.');
      return;
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setErrorMessage('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match. Please confirm your password.');
      return;
    }

    setIsLoading(true);
    try {
      await applyAuthPersistence(rememberMe);
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      await updateProfile(cred.user, { displayName: cleanName });
      try {
        await sendEmailVerification(cred.user);
      } catch {
        // Non-blocking if email dispatch is rate-limited
      }
      onAuthenticated?.(cleanName);
    } catch (err) {
      applyMappedError(err, 'email-register');
    } finally {
      setIsLoading(false);
    }
  };

  const handlePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMessage('Please enter the email address associated with your account.');
      return;
    }

    setIsLoading(true);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setStatusMessage(
        `Password reset instructions have been sent to ${cleanEmail}. Please check your inbox.`
      );
    } catch (err) {
      applyMappedError(err, 'email-reset');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full flex-col justify-between overflow-y-auto bg-[var(--bg-main)] text-[var(--text-primary)]">
      {/* Top Bar */}
      <header className="flex h-16 shrink-0 items-center justify-between px-5 sm:px-8">
        <div className="flex items-center gap-2.5">
          <NexGPTLogo size={26} />
          <span className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
            NexGPT AI
          </span>
        </div>

        <button
          type="button"
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          aria-label={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {resolvedTheme === 'dark' ? (
            <Sun className="h-4 w-4" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </button>
      </header>

      {/* Main Centered Sign-In Card */}
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-8">
        <div className="w-full max-w-[26rem] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-6 sm:p-8">
          <div className="text-center">
            <div className="mb-4 flex justify-center">
              <NexGPTLogo size={42} />
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              NexGPT AI
            </h1>
            <p className="mt-1 text-sm font-medium text-[var(--text-primary)]">
              Your intelligence companion.
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Sign in to continue your conversations.
            </p>
          </div>

          {/* Feedback Banners */}
          {errorMessage && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--danger-soft)] p-3 text-xs text-[var(--text-primary)]"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]" />
                <div className="space-y-1.5">
                  <p className="font-medium leading-relaxed">{errorMessage}</p>
                  {setupHint && (
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {setupHint}
                    </p>
                  )}
                  {setupConsoleUrl && (
                    <a
                      href={setupConsoleUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block text-[11px] font-medium text-[var(--accent)] underline underline-offset-2 hover:text-[var(--accent-hover)]"
                    >
                      Open Firebase Console Authentication settings
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}

          {statusMessage && (
            <div
              role="status"
              className="mt-5 flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--accent-soft)] p-3 text-xs text-[var(--text-primary)]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
              <p className="leading-relaxed">{statusMessage}</p>
            </div>
          )}

          {/* VIEW 1: PRIMARY AUTHENTICATION OPTIONS */}
          {view === 'options' && (
            <div className="mt-6 space-y-3">
              {ENABLED_AUTH_METHODS.includes('google') && (
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={handleGoogleSignIn}
                  className="flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  {isLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                  ) : (
                    <GoogleLogoIcon />
                  )}
                  <span>Continue with Google</span>
                </button>
              )}

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-[var(--border-subtle)]" />
                <span className="mx-3 shrink-0 text-[11px] text-[var(--text-secondary)] select-none">
                  or
                </span>
                <div className="flex-grow border-t border-[var(--border-subtle)]" />
              </div>

              {ENABLED_AUTH_METHODS.includes('email-signin') && (
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    clearFeedback();
                    setView('email-signin');
                  }}
                  className="flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  <Mail className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>Sign in with Email</span>
                </button>
              )}

              {ENABLED_AUTH_METHODS.includes('email-register') && (
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    clearFeedback();
                    setView('email-register');
                  }}
                  className="flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  <UserPlus className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>Create an Account</span>
                </button>
              )}

              <div className="pt-2">
                <RememberMeControl
                  checked={rememberMe}
                  disabled={isLoading}
                  onChange={handleToggleRememberMe}
                />
              </div>
            </div>
          )}

          {/* VIEW 2: EMAIL SIGN IN */}
          {view === 'email-signin' && (
            <form onSubmit={handleEmailSignIn} className="mt-6 space-y-4">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setView('options');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>All sign-in options</span>
                </button>
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Sign in with Email
                </span>
              </div>

              <div>
                <label
                  htmlFor="signin-email"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Email address
                </label>
                <input
                  id="signin-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="signin-password"
                    className="block text-xs font-medium text-[var(--text-primary)]"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      clearFeedback();
                      setView('email-reset');
                    }}
                    className="text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative mt-1.5">
                  <input
                    id="signin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    required
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-3.5 pr-10 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <RememberMeControl
                checked={rememberMe}
                disabled={isLoading}
                onChange={handleToggleRememberMe}
              />

              <button
                type="submit"
                disabled={isLoading}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Sign In</span>
              </button>

              <p className="pt-1 text-center text-xs text-[var(--text-secondary)]">
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setView('email-register');
                  }}
                  className="font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
                >
                  Create account
                </button>
              </p>
            </form>
          )}

          {/* VIEW 3: EMAIL REGISTRATION */}
          {view === 'email-register' && (
            <form onSubmit={handleEmailRegister} className="mt-6 space-y-3.5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setView('options');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>All sign-in options</span>
                </button>
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Create account
                </span>
              </div>

              <div>
                <label
                  htmlFor="register-fullname"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Full name
                </label>
                <input
                  id="register-fullname"
                  type="text"
                  autoComplete="name"
                  maxLength={80}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Mohammed Farhan"
                  required
                  className="mt-1 h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="register-email"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Email address
                </label>
                <input
                  id="register-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                  className="mt-1 h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="register-password"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Password
                </label>
                <div className="relative mt-1">
                  <input
                    id="register-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    required
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-3.5 pr-10 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="register-confirm-password"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Confirm password
                </label>
                <input
                  id="register-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  required
                  className="mt-1 h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <RememberMeControl
                checked={rememberMe}
                disabled={isLoading}
                onChange={handleToggleRememberMe}
              />

              <button
                type="submit"
                disabled={isLoading}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Create Account</span>
              </button>

              <p className="pt-1 text-center text-xs text-[var(--text-secondary)]">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setView('email-signin');
                  }}
                  className="font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
                >
                  Sign in
                </button>
              </p>
            </form>
          )}

          {/* VIEW 4: PASSWORD RESET */}
          {view === 'email-reset' && (
            <form onSubmit={handlePasswordReset} className="mt-6 space-y-4">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setView('email-signin');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to sign in</span>
                </button>
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Reset password
                </span>
              </div>

              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                Enter your account email address and we will send you a secure password reset link.
              </p>

              <div>
                <label
                  htmlFor="reset-email"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Email address
                </label>
                <input
                  id="reset-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Send Reset Link</span>
              </button>
            </form>
          )}

          {/* Terms and Privacy Footer inside Card */}
          <p className="mt-6 text-center text-[11px] leading-relaxed text-[var(--text-secondary)]">
            By continuing, you agree to our{' '}
            <button
              type="button"
              onClick={() => setLegalModal('terms')}
              className="font-medium text-[var(--text-primary)] underline underline-offset-3 hover:text-[var(--accent)]"
            >
              Terms of Service
            </button>{' '}
            and{' '}
            <button
              type="button"
              onClick={() => setLegalModal('privacy')}
              className="font-medium text-[var(--text-primary)] underline underline-offset-3 hover:text-[var(--accent)]"
            >
              Privacy Policy
            </button>
            .
          </p>
        </div>
      </main>

      {/* Subtle Copyright Footer */}
      <footer className="py-4 text-center text-xs text-[var(--text-secondary)]">
        <span>© 2026 NexGPT AI · Created with ❤️ by Mohammed Farhan.</span>
      </footer>

      {/* Terms of Service & Privacy Policy Modal */}
      {legalModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={legalModal === 'terms' ? 'Terms of Service' : 'Privacy Policy'}
        >
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setLegalModal(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 flex max-h-[82dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setLegalModal('terms')}
                  className={`text-sm font-semibold ${
                    legalModal === 'terms'
                      ? 'text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Terms of Service
                </button>
                <span aria-hidden="true" className="text-[var(--text-muted)]">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => setLegalModal('privacy')}
                  className={`text-sm font-semibold ${
                    legalModal === 'privacy'
                      ? 'text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Privacy Policy
                </button>
              </div>
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                aria-label="Close legal dialog"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="overflow-y-auto p-5 text-xs leading-relaxed text-[var(--text-secondary)] space-y-3">
              {legalModal === 'terms' ? (
                <>
                  <p className="font-medium text-[var(--text-primary)]">
                    NexGPT AI Terms of Service
                  </p>
                  <p>
                    NexGPT AI is a free-to-use conversational assistant developed by Mohammed
                    Farhan. All core conversational features are provided free of charge with no
                    paid subscriptions or billing tiers.
                  </p>
                  <p>
                    AI responses are generated for informational, educational, creative, and
                    technical assistance. Verify critical medical, legal, financial, or
                    security-sensitive decisions independently.
                  </p>
                  <p>
                    To keep the platform reliable and available for everyone, automated abuse,
                    credential harvesting, or attempts to bypass server rate limits are strictly
                    prohibited.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-medium text-[var(--text-primary)]">
                    NexGPT AI Privacy Policy
                  </p>
                  <p>
                    When you sign in with Google or Email, your account profile and conversation
                    history are stored in Cloud Firestore and isolated strictly to your
                    authenticated user ID.
                  </p>
                  <p>
                    We do not sell your conversation data or use your private conversations for
                    advertising. Note that conversations are stored in Cloud Firestore secured by
                    user-scoped access rules rather than client-side end-to-end encryption so that
                    you can seamlessly access your history across devices.
                  </p>
                  <p>
                    You may delete individual conversations, clear your entire conversation
                    history, or permanently delete your account and associated data at any time
                    from Account Settings.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

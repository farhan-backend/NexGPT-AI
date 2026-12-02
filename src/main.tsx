import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ThemeProvider } from './context/ThemeProvider.tsx';
import './index.css';

declare global {
  interface Window {
    gm_authFailure?: () => void;
  }
}

if (typeof window !== 'undefined') {
  window.gm_authFailure = () => {
    window.dispatchEvent(
      new CustomEvent('gmp-quota-exceeded', {
        detail: { reason: 'gm_authFailure' },
      })
    );
  };

  const originalConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    originalConsoleError(...args);
    try {
      const joined = args.map((a) => String(a ?? '')).join(' ');
      if (
        joined.includes('OverQuotaMapError') ||
        joined.includes('QuotaExceededError') ||
        joined.includes('RefererNotAllowedMapError')
      ) {
        window.dispatchEvent(
          new CustomEvent('gmp-quota-exceeded', {
            detail: { reason: joined.slice(0, 180) },
          })
        );
      }
    } catch {
      // Ignore diagnostic hook errors
    }
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>
);

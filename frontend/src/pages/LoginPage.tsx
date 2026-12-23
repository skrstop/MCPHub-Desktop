import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useBranding } from '@/contexts/BrandingContext';
import { getToken } from '../services/authService';
import ThemeSwitch from '@/components/ui/ThemeSwitch';
import LanguageSwitch from '@/components/ui/LanguageSwitch';
import GitHubIcon from '@/components/icons/GitHubIcon';
import DefaultPasswordWarningModal from '@/components/ui/DefaultPasswordWarningModal';
import BrandLogo from '@/components/ui/BrandLogo';


const sanitizeReturnUrl = (value: string | null): string | null => {
  if (!value) return null;
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const url = new URL(value, origin);
    if (url.origin !== origin) return null;
    const relativePath = `${url.pathname}${url.search}${url.hash}`;
    return relativePath || '/';
  } catch {
    if (value.startsWith('/') && !value.startsWith('//')) return value;
    return null;
  }
};

const LoginPage: React.FC = () => {
  const { t } = useTranslation();
  const { dashboardTitle } = useBranding();
  const { login, auth } = useAuth();
  const multiUser = auth.multiUser === true;
  // Multi-user mode (settings): no credentials prefilled — the username field
  // is editable and both fields start empty. The default single-user mode
  // keeps the fixed readonly "admin" with the seeded admin/admin prefilled.
  // 首帧不能预填 admin/admin 再靠 effect 清空——multiUser 开启时会闪现
  // 默认账密；auth.multiUser 未决（auth.loading）时按 multiUser 处理留空，
  // resolve 后 single-user 模式由下方 effect 补填。
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showDefaultPasswordWarning, setShowDefaultPasswordWarning] = useState(false);
  useEffect(() => {
    if (multiUser) {
      setUsername('');
      setPassword('');
    } else if (!auth.loading) {
      setUsername('admin');
      setPassword('admin');
    }
  }, [multiUser, auth.loading]);
  const location = useLocation();
  const navigate = useNavigate();
  const returnUrl = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return sanitizeReturnUrl(params.get('returnUrl'));
  }, [location.search]);

  const isServerUnavailableError = useCallback((message?: string) => {
    if (!message) return false;
    const normalized = message.toLowerCase();
    return (
      normalized.includes('failed to fetch') ||
      normalized.includes('networkerror') ||
      normalized.includes('network error') ||
      normalized.includes('connection refused') ||
      normalized.includes('unable to connect') ||
      normalized.includes('fetch error') ||
      normalized.includes('econnrefused') ||
      normalized.includes('http 500') ||
      normalized.includes('internal server error') ||
      normalized.includes('proxy error')
    );
  }, []);

  const buildRedirectTarget = useCallback(() => {
    if (!returnUrl) return '/';
    if (!returnUrl.startsWith('/oauth/authorize')) return returnUrl;
    const token = getToken();
    if (!token) return returnUrl;
    try {
      const origin = window.location.origin;
      const url = new URL(returnUrl, origin);
      url.searchParams.set('token', token);
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      const separator = returnUrl.includes('?') ? '&' : '?';
      return `${returnUrl}${separator}token=${encodeURIComponent(token)}`;
    }
  }, [returnUrl]);

  const redirectAfterLogin = useCallback(() => {
    if (returnUrl) {
      window.location.assign(buildRedirectTarget());
    } else {
      navigate('/');
    }
  }, [buildRedirectTarget, navigate, returnUrl]);

  useEffect(() => {
    // The default-password warning modal must gate navigation: login() flips
    // isAuthenticated in the same batch as setShowDefaultPasswordWarning, so
    // an unguarded effect would navigate away before the modal ever paints.
    if (!auth.loading && auth.isAuthenticated && !showDefaultPasswordWarning) {
      redirectAfterLogin();
    }
  }, [auth.isAuthenticated, auth.loading, showDefaultPasswordWarning, redirectAfterLogin]);



  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (!username || !password) {
        setError(t('auth.emptyFields'));
        setLoading(false);
        return;
      }
      const result = await login(username, password);
      if (result.success) {
        if (result.isUsingDefaultPassword) setShowDefaultPasswordWarning(true);
        else redirectAfterLogin();
      } else {
        const message = result.message;
        if (isServerUnavailableError(message)) {
          setError(t('auth.serverUnavailable'));
        } else if (message?.includes('Account is suspended')) {
          setError(t('users.perm.accountSuspended'));
        } else {
          setError(t('auth.loginFailed'));
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : undefined;
      setError(isServerUnavailableError(message) ? t('auth.serverUnavailable') : t('auth.loginError'));
    } finally {
      setLoading(false);
    }
  };


  const handleCloseWarning = () => {
    setShowDefaultPasswordWarning(false);
    redirectAfterLogin();
  };

  return (
    <div
      className="relative min-h-screen w-full overflow-hidden"
      style={{ background: 'var(--hub-bg)', color: 'var(--hub-ink)' }}
    >
      {/* Top-right controls */}
      <div className="absolute top-3 end-4 z-20 flex items-center gap-1">
        <a
          href="https://github.com/skrstop/mcphub-desktop"
          target="_blank"
          rel="noopener noreferrer"
          className="hub-icon-btn"
          aria-label={t('header.github')}
        >
          <GitHubIcon className="h-4 w-4" />
        </a>
        <ThemeSwitch />
        <LanguageSwitch />
      </div>

      {/* Subtle grid pattern (kept low-key, hair-line) */}
      <div className="pointer-events-none absolute inset-0 -z-10">
        <svg
          className="h-full w-full"
          style={{ opacity: 0.5 }}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path
                d="M 32 0 L 0 0 0 32"
                fill="none"
                stroke="var(--hub-line-2)"
                strokeWidth="0.5"
              />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#grid)" />
        </svg>
      </div>

      <div className="relative mx-auto flex min-h-screen w-full max-w-md items-center justify-center px-6">
        <div className="w-full space-y-8">
          {/* Brand */}
          <div className="flex flex-col items-center gap-3">
            <BrandLogo
              kind="logo"
              style={{
                width: 64,
                height: 64,
                borderRadius: 12,
              }}
            />
            <div className="text-center">
              <h1
                style={{
                  fontSize: 20,
                  fontWeight: 600,
                  letterSpacing: '-0.02em',
                  color: 'var(--hub-ink)',
                }}
              >
                {dashboardTitle}
              </h1>
              <p className="hub-sub" style={{ marginTop: 4 }}>
                {t('auth.slogan')}
              </p>
            </div>
          </div>

          {/* Login card */}
          <div
            className="hub-card"
            style={{
              padding: '22px 22px 20px',
              boxShadow: '0 1px 2px rgba(0,0,0,0.02)',
            }}
          >
            <form className="space-y-3" onSubmit={handleSubmit}>
              <div>
                <label
                  htmlFor="username"
                  className="hub-sect block"
                  style={{ marginBottom: 6 }}
                >
                  {t('auth.username')}
                </label>
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  required
                  className="hub-input"
                  placeholder={t('auth.username')}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  readOnly={!multiUser}
                  style={multiUser ? undefined : { opacity: 0.7, cursor: 'not-allowed' }}
                />
              </div>
              <div>
                <label
                  htmlFor="password"
                  className="hub-sect block"
                  style={{ marginBottom: 6 }}
                >
                  {t('auth.password')}
                </label>
                <input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  className="hub-input"
                  placeholder={t('auth.password')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              {error && (
                <div
                  className="flex items-center gap-2"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 7,
                    border: '1px solid oklch(0.85 0.1 25)',
                    background: 'oklch(0.97 0.03 25)',
                    color: 'oklch(0.4 0.18 25)',
                    fontSize: 12.5,
                  }}
                >
                  <AlertCircle size={13} className="flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="hub-btn primary w-full justify-center"
                style={{ height: 34 }}
              >
                {loading ? t('auth.loggingIn') : t('auth.login')}
              </button>
            </form>


              {!multiUser && (
              <p
                className="text-center mt-3"
                style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}
              >
                {t('auth.defaultPasswordHint', '默认账户: admin，密码: admin')}
              </p>
              )}


          </div>

          <p
            className="text-center hub-mono"
            style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
          >
            v{import.meta.env.PACKAGE_VERSION}
          </p>
        </div>
      </div>

      <DefaultPasswordWarningModal
        isOpen={showDefaultPasswordWarning}
        onClose={handleCloseWarning}
      />
    </div>
  );
};

export default LoginPage;

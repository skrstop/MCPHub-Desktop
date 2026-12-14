import { addInterceptor, removeInterceptor, type FetchInterceptor } from './fetchInterceptor';
import { isTauri } from './tauriClient';
import { getBasePath } from './runtime';

// Token key in localStorage
const TOKEN_KEY = 'mcphub_token';

// Get token from localStorage
export const getToken = (): string | null => {
  return localStorage.getItem(TOKEN_KEY);
};

// Set token in localStorage
export const setToken = (token: string): void => {
  localStorage.setItem(TOKEN_KEY, token);
};

// Remove token from localStorage
export const removeToken = (): void => {
  localStorage.removeItem(TOKEN_KEY);
};

// Auth interceptor for automatically adding authorization headers
export const authInterceptor: FetchInterceptor = {
  request: async (url: string, config: RequestInit) => {
    const headers = new Headers(config.headers);
    const language = localStorage.getItem('i18nextLng') || 'en';
    headers.set('Accept-Language', language);

    const token = getToken();
    if (token) {
      headers.set('x-auth-token', token);
    }

    return {
      url,
      config: {
        ...config,
        headers,
        credentials: config.credentials ?? 'include',
      },
    };
  },

  response: async (response: Response) => {
    // Handle unauthorized responses
    if (response.status === 401) {
      // Token might be expired or invalid: clear it AND leave the zombie
      // session — otherwise ProtectedRoute keeps the user "logged in" while
      // every request silently fails until a manual reload.
      removeToken();
      // Desktop (skipAuth guest mode) has no /login route and a tauri://
      // origin — force-redirecting there breaks the webview (review round
      // 10). ProtectedRoute handles the unauthenticated state instead.
      if (!isTauri()) {
        // basePath 感知：子路径部署下 /login 不存在（应用挂在 basePath 下），
        // 且守卫必须同样拼接，否则登录页自身的 401 会整页反复刷新。
        const base = getBasePath();
        const { pathname } = window.location;
        const onLogin = pathname === `${base}/login` || pathname.startsWith(`${base}/login/`);
        if (!onLogin) {
          window.location.assign(`${base}/login`);
        }
      }
    }

    return response;
  },

  error: async (error: Error) => {
    console.error('Auth interceptor error:', error);
    return error;
  },
};

// Install the auth interceptor
export const installAuthInterceptor = (): void => {
  addInterceptor(authInterceptor);
};

// Uninstall the auth interceptor
export const uninstallAuthInterceptor = (): void => {
  removeInterceptor(authInterceptor);
};

// Logging interceptor for development
export const loggingInterceptor: FetchInterceptor = {
  // 仅开发环境：config 可能含 Authorization 头，生产不得打印。
  request: async (url: string, config: RequestInit) => {
    if (import.meta.env.DEV) console.log('🚀 Request', { method: config.method || 'GET', url, config });
    return { url, config };
  },

  response: async (response: Response) => {
    if (import.meta.env.DEV) console.log(`✅ [${response.status}] ${response.url}`);
    return response;
  },

  error: async (error: Error) => {
    console.error('❌ Fetch error', { error });
    return error;
  },
};

// Install the logging interceptor (only in development)
export const installLoggingInterceptor = (): void => {
  if (import.meta.env.DEV) {
    addInterceptor(loggingInterceptor);
  }
};

// Uninstall the logging interceptor
export const uninstallLoggingInterceptor = (): void => {
  removeInterceptor(loggingInterceptor);
};

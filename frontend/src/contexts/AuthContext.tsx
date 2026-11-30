import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthState } from '../types';
import * as authService from '../services/authService';
import { getPublicConfig } from '../services/configService';
import { apiPut } from '../utils/fetchInterceptor';

// Initial auth state
const initialState: AuthState = {
  isAuthenticated: false,
  loading: true,
  user: null,
  error: null,
};

// Create auth context
const AuthContext = createContext<{
  auth: AuthState;
  login: (
    username: string,
    password: string,
  ) => Promise<{ success: boolean; isUsingDefaultPassword?: boolean; message?: string }>;
  register: (username: string, password: string, isAdmin?: boolean) => Promise<boolean>;
  logout: () => void;
  /** Exit guest mode: disable `skipAuth` server-side so the dashboard requires
   *  login again. No-op outside guest mode (falls back to normal `logout`).
   *  `skipServerUpdate`: skip the `PUT /system-config { routing:{skipAuth:false} }`
   *  call — use when the caller has already persisted that change (e.g. the
   *  Settings page toggle writes via `updateRoutingConfig` first). Either way
   *  local auth state is cleared. */
  exitGuestMode: (opts?: { skipServerUpdate?: boolean }) => Promise<void>;
  reloadAuth: () => Promise<void>;
}>({
  auth: initialState,
  login: async () => ({ success: false }),
  register: async () => false,
  logout: () => {},
  exitGuestMode: async () => {},
  reloadAuth: async () => {},
});

// Auth provider component
export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [auth, setAuth] = useState<AuthState>(initialState);
  const { t } = useTranslation();

  const loadUser = useCallback(async () => {
    try {
      setAuth((prev) => ({ ...prev, loading: true }));
      // First check if authentication should be skipped
      const { skipAuth, multiUser, permissions } = await getPublicConfig();

      if (skipAuth) {
        // If authentication is disabled, set user as authenticated with a dummy user
        setAuth({
          isAuthenticated: true,
          loading: false,
          skipAuth: true,
          multiUser: false,
          user: {
            // i18n: this name renders in UserProfileMenu — never hardcode
            // locale-specific text here.
            username: t('auth.skipAuthGuestName'),
            isAdmin: true,
            permissions,
          },
          error: null,
        });
        return;
      }

      // Normal authentication flow
      const token = authService.getToken();

      if (!token) {
        // No token yet (login page): keep the multiUser flag — the login form
        // needs it to decide whether the username field is editable.
        setAuth({
          ...initialState,
          loading: false,
          multiUser,
        });
        return;
      }

      try {
        const response = await authService.getCurrentUser();

        if (response.success && response.user) {
          setAuth({
            isAuthenticated: true,
            loading: false,
            multiUser,
            user: response.user,
            error: null,
          });
        } else {
          authService.removeToken();
          setAuth((prev) => ({
            ...initialState,
            loading: false,
            multiUser: prev.multiUser,
          }));
        }
      } catch (error) {
        authService.removeToken();
        setAuth((prev) => ({
          ...initialState,
          loading: false,
          multiUser: prev.multiUser,
        }));
      }
    } catch (outerError) {
      // Safety net: ensure loading is always cleared even if unexpected error occurs
      console.error('Unexpected error in loadUser:', outerError);
      setAuth((prev) => ({ ...initialState, loading: false, multiUser: prev.multiUser }));
    }
  }, [t]);

  // Load user if token exists
  useEffect(() => {
    loadUser();
  }, [loadUser]);

  // Login function
  const login = async (
    username: string,
    password: string,
  ): Promise<{ success: boolean; isUsingDefaultPassword?: boolean; message?: string }> => {
    try {
      const response = await authService.login({ username, password });

      if (response.success && response.token && response.user) {
        // login 响应已携带 permissions（LoginResponse）——直接使用；仅在缺失时
        // 回退拉一次完整档案，避免二次请求失败导致菜单全隐藏。
        let loggedInUser = response.user;
        if (!loggedInUser.domainPermissions) {
          try {
            const full = await authService.getCurrentUser();
            if (full.success && full.user) loggedInUser = full.user;
          } catch {
            // fallback: login 响应的精简 user（无权限表 → 按域门控视为无授权）
          }
        }
        setAuth((prev) => ({
          isAuthenticated: true,
          loading: false,
          multiUser: prev.multiUser,
          user: loggedInUser,
          error: null,
        }));
        return {
          success: true,
          isUsingDefaultPassword: response.isUsingDefaultPassword,
        };
      } else {
        setAuth((prev) => ({
          ...initialState,
          loading: false,
          // Keep the multiUser flag: the login form stays editable after a
          // failed attempt (a blind reset would freeze the username readonly).
          multiUser: prev.multiUser,
          error: response.message || 'Authentication failed',
        }));
        return { success: false, message: response.message };
      }
    } catch (error) {
      setAuth((prev) => ({
        ...initialState,
        loading: false,
        multiUser: prev.multiUser,
        error: 'Authentication failed',
      }));
      return { success: false, message: error instanceof Error ? error.message : undefined };
    }
  };

  // Register function
  const register = async (
    username: string,
    password: string,
    isAdmin = false,
  ): Promise<boolean> => {
    try {
      const response = await authService.register({ username, password, isAdmin });

      if (response.success && response.token && response.user) {
        setAuth({
          isAuthenticated: true,
          loading: false,
          user: response.user,
          error: null,
        });
        return true;
      } else {
        setAuth((prev) => ({
          ...initialState,
          loading: false,
          multiUser: prev.multiUser,
          error: response.message || 'Registration failed',
        }));
        return false;
      }
    } catch (error) {
      setAuth((prev) => ({
        ...initialState,
        loading: false,
        multiUser: prev.multiUser,
        error: 'Registration failed',
      }));
      return false;
    }
  };

  // Logout function
  const logout = (): void => {
    authService.logout();
    // Re-run loadUser instead of resetting to initialState: the login page
    // needs the fresh `multiUser` flag from public config to decide whether
    // the username field is editable (a blind reset would freeze it readonly
    // after toggling multi-user mode + logging out).
    void loadUser();
  };

  // Exit guest mode: disable `skipAuth` on the server so the dashboard
  // requires a real login again, then clear local auth state.
  //
  // `skipServerUpdate`: skip the PUT /system-config call (caller already did it).
  const exitGuestMode = useCallback(
    async (opts?: { skipServerUpdate?: boolean }): Promise<void> => {
      if (!opts?.skipServerUpdate) {
        try {
          await apiPut('/system-config', { routing: { skipAuth: false } });
        } catch (error) {
          // R37: a failed skipAuth write must NOT silently log out — the
          // server would still have skipAuth=true and loadUser would rebuild
          // the guest admin session on refresh, while the user believes
          // authentication is now enforced. Surface the error and stay put.
          console.debug('Failed to disable skipAuth on exit', { error });
          setAuth((prev) => ({
            ...prev,
            loading: false,
            error: t('errors.failedToUpdateSystemConfig'),
          }));
          return;
        }
      }
      await authService.logout();
      // Same rationale as logout(): re-derive auth (incl. multiUser) from
      // public config instead of a blind initialState reset.
      await loadUser();
    },
    [t, loadUser],
  );

  return (
    <AuthContext.Provider
      value={{ auth, login, register, logout, exitGuestMode, reloadAuth: loadUser }}
    >
      {children}
    </AuthContext.Provider>
  );
};

// Custom hook to use auth context
export const useAuth = () => useContext(AuthContext);

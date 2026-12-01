import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { User, ApiResponse, UserFormData, UserUpdateData } from '@/types';
import { apiDelete, apiGet, apiPost, apiPut } from '../utils/fetchInterceptor';
import { setToken } from '../services/authService';
import { mapUserError } from '../utils/userErrors';

export const useUserData = () => {
  const { t } = useTranslation();
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const fetchUsers = useCallback(async () => {
    try {
      setLoading(true);
      const data: ApiResponse<User[]> = await apiGet('/users');
      if (!data.success) {
        setError(data.message || t('users.fetchError'));
        return;
      }

      if (data && data.success && Array.isArray(data.data)) {
        setUsers(data.data);
      } else {
        console.error('Invalid user data format:', data);
        setUsers([]);
      }

      setError(null);
    } catch (err) {
      console.error('Error fetching users:', err);
      setError(err instanceof Error ? err.message : 'Failed to fetch users');
      setUsers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // Trigger a refresh of the users data
  const triggerRefresh = useCallback(() => {
    setRefreshKey((prev) => prev + 1);
  }, []);

  // Create a new user
  const createUser = async (userData: UserFormData) => {
    try {
      const result: ApiResponse<User> = await apiPost('/users', userData);
      triggerRefresh();
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
      return null;
    }
  };

  // Update an existing user
  const updateUser = async (username: string, data: UserUpdateData) => {
    try {
      const result: ApiResponse<User> & { token?: string } = await apiPut(
        `/users/${encodeURIComponent(username)}`,
        data,
      );
      // Self-rename: the backend re-issued the session token (session_version
      // embeds the username) — swap it in or every later call 401s.
      if (result?.success && result.token) {
        setToken(result.token);
      }
      triggerRefresh();
      return result || null;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
      return null;
    }
  };

  // Delete a user
  const deleteUser = async (username: string) => {
    try {
      const result = await apiDelete(`/users/${encodeURIComponent(username)}`);
      if (!result?.success) {
        setError(mapUserError(result?.message, t) || t('users.deleteError'));
        return result;
      }

      triggerRefresh();
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user');
      return false;
    }
  };

  // Reversibly suspend / unsuspend a user (origin #1588 parity)
  const setUserSuspended = async (
    username: string,
    suspended: boolean,
    suspendedUntil?: string | null,
  ) => {
    try {
      const result: ApiResponse<User> = await apiPut(
        `/users/${encodeURIComponent(username)}`,
        { suspended, ...(suspended ? { suspendedUntil: suspendedUntil ?? null } : {}) },
      );
      if (!result?.success) {
        setError(mapUserError(result?.message, t) || t('users.suspendError'));
        return result;
      }
      triggerRefresh();
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('users.suspendError'));
      return null;
    }
  };

  // Fetch users when the component mounts or refreshKey changes
  useEffect(() => {
    fetchUsers();
  }, [fetchUsers, refreshKey]);

  return {
    users,
    loading,
    error,
    setError,
    triggerRefresh,
    createUser,
    updateUser,
    deleteUser,
    setUserSuspended,
  };
};

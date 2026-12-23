import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserData } from '@/hooks/useUserData';
import { useAuth } from '@/contexts/AuthContext';
import { User, UserUpdateData } from '@/types';
import { mapUserError } from '@/utils/userErrors';
import UserGroupSelection from '@/components/UserGroupSelection';
import { useUserGroupOptions } from '@/hooks/useUserGroupOptions';

interface EditUserFormProps {
  user: User;
  onEdit: () => void;
  onCancel: () => void;
}

const EditUserForm = ({ user, onEdit, onCancel }: EditUserFormProps) => {
  const { t } = useTranslation();
  const { updateUser } = useUserData();
  const { auth, reloadAuth } = useAuth();
  const { options: userGroupOptions } = useUserGroupOptions();
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [formData, setFormData] = useState({
    username: user.username,
    isAdmin: user.isAdmin,
    email: user.email || '',
    allowUserSkillImport: (user as User & { allowUserSkillImport?: boolean }).allowUserSkillImport ?? false,
    allowStdioInstall: (user as User & { allowStdioInstall?: boolean }).allowStdioInstall ?? false,
    userGroups: user.userGroups ?? [],
    newPassword: '',
    confirmPassword: '',
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Validate passwords match if changing password
    if (formData.newPassword && formData.newPassword !== formData.confirmPassword) {
      setError(t('users.passwordMismatch'));
      return;
    }

    if (formData.newPassword && formData.newPassword.length < 6) {
      setError(t('users.passwordTooShort'));
      return;
    }

    setIsSubmitting(true);

    try {
      const updateData: UserUpdateData = {
        isAdmin: formData.isAdmin,
        email: formData.email,
        allowUserSkillImport: formData.allowUserSkillImport,
        allowStdioInstall: formData.allowStdioInstall,
        // #1777：名字数组全量发送（与原值相同则服务层幂等）
        userGroups: formData.userGroups,
        // 改名：与原用户名不同才携带（后端校验唯一/保留名；自改名返回重签 token）
        newUsername:
          formData.username.trim() && formData.username.trim() !== user.username
            ? formData.username.trim()
            : undefined,
      };

      if (formData.newPassword) {
        updateData.newPassword = formData.newPassword;
      }

      const result = await updateUser(user.username, updateData);
      if (result?.success) {
        // 自编辑（改自己的角色/用户名）后 auth.user 停留在旧值：域权限
        // 门控、技能归属判断、knownTools 存储键全部派生自它——必须重载。
        if (user.username === auth?.user?.username) {
          await reloadAuth?.();
        }
        onEdit();
      } else {
        setError(mapUserError(result?.message, t) || t('users.updateError'));
      }
    } catch (err) {
      setError(mapUserError(err instanceof Error ? err.message : undefined, t) || t('users.updateError'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 p-8 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700">
        <form onSubmit={handleSubmit}>
          <h2 className="text-xl font-bold text-gray-900 mb-6">
            {t('users.edit')} - <span className="text-blue-600">{user.username}</span>
          </h2>

          {error && (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-4 mb-6 rounded-md">
              <p className="text-sm font-medium">{error}</p>
            </div>
          )}

          <div className="space-y-5">
            <div>
              <label htmlFor="edit-username" className="block text-sm font-medium text-gray-700 mb-1">
                {t('users.username')}
                <span className="text-red-500"> *</span>
                {user.username === 'admin' && (
                  <span className="ml-2 text-xs text-gray-400">{t('users.adminRenameLocked')}</span>
                )}
              </label>
              <input
                type="text"
                id="edit-username"
                name="username"
                autoComplete="off"
                value={formData.username}
                onChange={handleInputChange}
                placeholder={t('users.usernamePlaceholder')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent form-input transition-all duration-200"
                disabled={isSubmitting || user.username === 'admin'}
                readOnly={user.username === 'admin'}
                style={user.username === 'admin' ? { opacity: 0.7, cursor: 'not-allowed' } : undefined}
              />
            </div>

            {user.username !== 'admin' && (
            <div className="flex items-center pt-2">
              <input
                type="checkbox"
                id="isAdmin"
                name="isAdmin"
                checked={formData.isAdmin}
                onChange={handleInputChange}
                className="h-5 w-5 text-blue-600 focus:ring-blue-500 border-gray-300 rounded transition-colors duration-200"
                disabled={isSubmitting}
              />
              <label
                htmlFor="isAdmin"
                className="ml-3 block text-sm font-medium text-gray-700 cursor-pointer select-none"
              >
                {t('users.adminRole')}
              </label>
            </div>
            )}

            {user.username !== 'admin' && (
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
                {t('users.email')}
              </label>
              <input
                type="email"
                id="email"
                name="email"
                value={formData.email}
                onChange={handleInputChange}
                placeholder={t('users.emailPlaceholder')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent form-input transition-all duration-200"
                disabled={isSubmitting}
              />
            </div>
            )}

            <div className="border-t border-gray-100 dark:border-gray-700 pt-4 mt-2">
              <p className="text-xs text-gray-500 uppercase font-semibold tracking-wider mb-3">
                {t('users.changePassword')}
              </p>

              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="newPassword"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    {t('users.newPassword')}
                  </label>
                  <input
                    type="password"
                    id="newPassword"
                    name="newPassword"
                    autoComplete="new-password"
                    value={formData.newPassword}
                    onChange={handleInputChange}
                    placeholder={t('users.newPasswordPlaceholder')}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent form-input transition-all duration-200"
                    disabled={isSubmitting}
                  />
                </div>

                {formData.newPassword && (
                  <div className="animate-fadeIn">
                    <label
                      htmlFor="confirmPassword"
                      className="block text-sm font-medium text-gray-700 mb-1"
                    >
                      {t('users.confirmPassword')}
                    </label>
                    <input
                      type="password"
                      id="confirmPassword"
                      name="confirmPassword"
                      autoComplete="new-password"
                      value={formData.confirmPassword}
                      onChange={handleInputChange}
                      placeholder={t('users.confirmPasswordPlaceholder')}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent form-input transition-all duration-200"
                      disabled={isSubmitting}
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="border-t border-gray-100 dark:border-gray-700 pt-4 mt-2">
              <UserGroupSelection
              options={userGroupOptions}
              selected={formData.userGroups ?? []}
              onChange={(groups) => setFormData((prev) => ({ ...prev, userGroups: groups }))}
              hint={t('users.userGroupsHint')}
              disabled={isSubmitting}
            />

            <p className="text-xs text-gray-500 uppercase font-semibold tracking-wider mb-3">
                {t('users.permissions', '权限')}
              </p>
            {user.username !== 'admin' && (
            <div className="flex items-center pt-2">
              <input
                type="checkbox"
                id="allowUserSkillImport"
                name="allowUserSkillImport"
                checked={formData.allowUserSkillImport}
                onChange={handleInputChange}
                className="h-5 w-5 text-blue-600 focus:ring-blue-500 border-gray-300 rounded transition-colors duration-200"
                disabled={isSubmitting}
              />
              <label
                htmlFor="allowUserSkillImport"
                className="ml-3 block text-sm font-medium text-gray-700 cursor-pointer select-none"
              >
                {t('users.allowSkillImport')}
              </label>
            </div>
            )}

            {/* 上游语义：admin 账号恒有该权限——照常展示（勾选且禁用）并
                附说明，而不是整块隐藏（隐藏导致用户找不到开关）。 */}
            <div className="flex items-start pt-2">
              <input
                type="checkbox"
                id="allowStdioInstall"
                name="allowStdioInstall"
                checked={user.username === 'admin' || formData.allowStdioInstall}
                onChange={handleInputChange}
                className="h-5 w-5 text-blue-600 focus:ring-blue-500 border-gray-300 rounded transition-colors duration-200 mt-0.5"
                disabled={isSubmitting || user.username === 'admin'}
              />
              <div className="ml-3 min-w-0">
                <label
                  htmlFor="allowStdioInstall"
                  className="block text-sm font-medium text-gray-700 cursor-pointer select-none"
                >
                  {t('users.allowStdioInstall')}
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {user.username === 'admin'
                    ? t('users.allowStdioInstallAdminNote')
                    : t('users.allowStdioInstallHint')}
                </p>
              </div>
            </div>
            </div>
          </div>

          <div className="flex justify-end space-x-2 mt-6">
            <button
              type="button"
              onClick={onCancel}
              className="hub-btn"
              disabled={isSubmitting}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="hub-btn primary"
              disabled={isSubmitting}
            >
              {isSubmitting && (
                <svg
                  className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
              )}
              {isSubmitting ? t('common.updating') : t('users.update')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EditUserForm;

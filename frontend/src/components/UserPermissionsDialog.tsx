import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { User } from '@/types';
import { useUserData } from '@/hooks/useUserData';
import UserPermissionEditor, { PermissionPoints } from '@/components/UserPermissionEditor';
import { PERMISSION_PRESETS, PRESET_STANDARD } from '@/utils/domainAccess';

interface UserPermissionsDialogProps {
  user: User;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * 独立的用户权限设置弹框：预设一键按钮（普通用户/高级用户/运维/全选/清空）
 * + 按功能菜单点 checkbox 自定义勾选。管理员不进入此弹框（admin 隐式全权）。
 */
const UserPermissionsDialog: React.FC<UserPermissionsDialogProps> = ({ user, onClose, onSaved }) => {
  const { t } = useTranslation();
  const { updateUser } = useUserData();
  // 无任何授权（新建/清空过）时默认套用「标准用户」预设
  const [perms, setPerms] = useState<PermissionPoints>(
    user.permissions && user.permissions.length > 0 ? user.permissions : PRESET_STANDARD,
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const applyPreset = (points: string[]) => setPerms([...points]);

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      const result = await updateUser(user.username, { permissions: perms });
      if (result?.success) {
        onSaved();
      } else {
        setError(result?.message || t('users.perm.saveError'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('users.perm.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div
        className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full border border-gray-100 dark:border-gray-700 flex flex-col"
        style={{ maxWidth: 620, maxHeight: '85vh' }}
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <h2 className="text-lg font-bold text-gray-900">
            {t('users.perm.dialogTitle')} -{' '}
            <span className="text-blue-600">{user.username}</span>
          </h2>
          <button className="hub-icon-btn sm" onClick={onClose} aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </div>

        <div className="px-6 pb-4 overflow-y-auto">
          {error && (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-3 mb-4 rounded-md">
              <p className="text-sm font-medium">{error}</p>
            </div>
          )}

          {/* 预设一键按钮（可再自定义微调） */}
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <span className="text-xs text-gray-500 mr-auto">{t('users.perm.bulkLabel')}</span>
            {PERMISSION_PRESETS.map(({ key, labelKey, points }) => (
              <button
                key={key}
                className="hub-btn sm"
                onClick={() => applyPreset(points)}
                disabled={saving}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>

          <UserPermissionEditor value={perms} onChange={setPerms} disabled={saving} />
        </div>

        <div className="flex justify-end gap-2 px-6 py-4 border-t border-gray-100 dark:border-gray-700">
          <button className="hub-btn" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </button>
          <button className="hub-btn primary" onClick={handleSave} disabled={saving}>
            {saving ? t('common.updating') : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default UserPermissionsDialog;

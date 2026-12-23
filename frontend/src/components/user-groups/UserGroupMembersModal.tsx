import { useTranslation } from 'react-i18next';
import type { User, UserGroupSummary, UserGroupMemberSummary } from '@/types';

interface UserGroupMembersModalProps {
  open: boolean;
  group: UserGroupSummary | null;
  users: User[];
  memberSummaries: UserGroupMemberSummary[];
  selectedManualUsers: string[];
  onToggle(u: string): void;
  onSave(): Promise<void>;
  onCancel(): void;
  loading: boolean;
  saving: boolean;
}

const UserGroupMembersModal = ({
  open,
  group,
  users,
  memberSummaries,
  selectedManualUsers,
  onToggle,
  onSave,
  onCancel,
  loading,
  saving,
}: UserGroupMembersModalProps) => {
  const { t } = useTranslation();
  if (!open || !group) return null;
  // 非 manual 来源的成员：只读 badge + checkbox 禁用（桌面当前恒不出现，保留渲染逻辑）
  const externalSources = (username: string): string[] =>
    memberSummaries
      .filter((m) => m.username === username)
      .flatMap((m) => m.sources)
      .filter((s) => s !== 'manual');
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="hub-card w-full max-w-md p-6">
        <h2 className="hub-h2 mb-1">{t('userGroups.membersModalTitle', { name: group.name })}</h2>
        <p className="text-xs mb-4" style={{ color: 'var(--hub-ink-3)' }}>
          {t('userGroups.membersModalHint')}
        </p>
        {loading ? (
          <div className="p-6 text-center" style={{ color: 'var(--hub-ink-3)' }}>
            {t('app.loading')}
          </div>
        ) : (
          <div className="max-h-72 overflow-y-auto mb-4">
            {users.map((user) => {
              const external = externalSources(user.username);
              const locked = external.length > 0;
              return (
                <label
                  key={user.username}
                  className="flex items-center gap-2 py-1 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={selectedManualUsers.includes(user.username)}
                    onChange={() => onToggle(user.username)}
                    disabled={saving || locked}
                  />
                  <span className="hub-mono">{user.username}</span>
                  {user.suspended && (
                    <span className="hub-tag" style={{ fontSize: 10, color: 'var(--hub-err)' }}>
                      {t('users.suspendedTag')}
                    </span>
                  )}
                  {locked && (
                    <span className="hub-tag" style={{ fontSize: 10 }}>
                      {external.join('/')}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="hub-btn" onClick={onCancel} disabled={saving}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="hub-btn primary"
            onClick={() => void onSave()}
            disabled={saving || loading}
          >
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default UserGroupMembersModal;

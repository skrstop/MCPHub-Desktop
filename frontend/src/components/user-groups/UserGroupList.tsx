import { useTranslation } from 'react-i18next';
import { Users, Edit3, Trash2 } from 'lucide-react';
import type { UserGroupSummary } from '@/types';

interface UserGroupListProps {
  groups: UserGroupSummary[];
  onEdit(g: UserGroupSummary): void;
  onDelete(g: UserGroupSummary): void;
  onManageMembers(g: UserGroupSummary): void;
}

const UserGroupList = ({ groups, onEdit, onDelete, onManageMembers }: UserGroupListProps) => {
  const { t } = useTranslation();
  return (
    <div className="hub-card @container overflow-hidden">
      <div className="hub-row head hub-mono hub-grid-groups">
        <div>{t('userGroups.name')}</div>
        <div className="hidden @[700px]:block">{t('userGroups.description')}</div>
        <div>{t('userGroups.members')}</div>
        <div className="text-right">{t('users.actions')}</div>
      </div>
      {groups.map((group) => (
        <div key={group.name} className="hub-row hover hub-grid-groups">
          <div className="flex items-center min-w-0">
            <span className="hub-mono truncate" style={{ fontSize: 13, color: 'var(--hub-ink)' }}>
              {group.name}
            </span>
          </div>
          <div className="hidden @[700px]:flex items-center min-w-0">
            <span
              className="truncate"
              style={{ fontSize: 13, color: group.description ? 'var(--hub-ink)' : 'var(--hub-ink-3)' }}
            >
              {group.description || '—'}
            </span>
          </div>
          <div>
            <span className="hub-num">{group.memberCount}</span>
          </div>
          <div className="flex justify-end gap-1">
            <button
              type="button"
              className="hub-icon-btn sm"
              title={t('userGroups.manageMembers')}
              aria-label={t('userGroups.manageMembers')}
              onClick={(e) => {
                e.stopPropagation();
                onManageMembers(group);
              }}
            >
              <Users size={13} />
            </button>
            <button
              type="button"
              className="hub-icon-btn sm"
              title={t('common.edit')}
              aria-label={t('common.edit')}
              onClick={(e) => {
                e.stopPropagation();
                onEdit(group);
              }}
            >
              <Edit3 size={13} />
            </button>
            <button
              type="button"
              className="hub-icon-btn sm danger"
              title={t('common.delete')}
              aria-label={t('common.delete')}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(group);
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

export default UserGroupList;

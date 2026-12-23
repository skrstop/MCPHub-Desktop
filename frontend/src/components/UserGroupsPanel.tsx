import React from 'react';
import { useTranslation } from 'react-i18next';
import { Users as UsersIcon, AlertCircle, X, Plus } from 'lucide-react';
import type { User } from '@/types';
import { useUserGroups } from '@/hooks/useUserGroups';
import UserGroupList from '@/components/user-groups/UserGroupList';
import UserGroupFormModal from '@/components/user-groups/UserGroupFormModal';
import UserGroupMembersModal from '@/components/user-groups/UserGroupMembersModal';
import DeleteDialog from '@/components/ui/DeleteDialog';

interface UserGroupsPanelProps {
  users: User[];
  refreshSignal?: number;
  createSignal?: number;
  onCountChange?: (count: number) => void;
  onMembershipChanged?: () => void;
}

const UserGroupsPanel: React.FC<UserGroupsPanelProps> = ({
  users,
  refreshSignal = 0,
  createSignal = 0,
  onCountChange,
  onMembershipChanged,
}) => {
  const { t } = useTranslation();
  const h = useUserGroups({ users, refreshSignal, createSignal, onCountChange, onMembershipChanged });
  return (
    <>
      {h.error && (
        <div
          className="hub-card flex items-center justify-between gap-3 mb-4"
          style={{
            padding: '10px 14px',
            borderColor: 'oklch(0.85 0.1 25)',
            background: 'oklch(0.97 0.03 25)',
            color: 'oklch(0.4 0.18 25)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={14} className="flex-shrink-0" />
            <span className="truncate text-[13px]">{t(h.error)}</span>
          </div>
          <button className="hub-icon-btn sm" onClick={h.clearError}>
            <X size={13} />
          </button>
        </div>
      )}

      {h.loading ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('app.loading')}
        </div>
      ) : h.groups.length === 0 ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          <div className="flex flex-col items-center gap-3">
            <div
              className="grid place-items-center"
              style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                border: '1px solid var(--hub-line)',
                background: 'var(--hub-bg-2)',
              }}
            >
              <UsersIcon size={18} />
            </div>
            <div className="font-medium" style={{ color: 'var(--hub-ink-2)', fontSize: 13 }}>
              {t('userGroups.empty')}
            </div>
            <button onClick={h.openCreate} className="hub-btn ghost sm" style={{ color: 'var(--hub-accent)' }}>
              <Plus size={13} /> {t('userGroups.add')}
            </button>
          </div>
        </div>
      ) : (
        <UserGroupList
          groups={h.groups}
          onEdit={h.openEdit}
          onDelete={h.askDelete}
          onManageMembers={(g) => void h.openMembers(g)}
        />
      )}

      <UserGroupFormModal
        open={h.modal === 'form'}
        editing={h.editing}
        name={h.formName}
        description={h.formDescription}
        onNameChange={h.setFormName}
        onDescriptionChange={h.setFormDescription}
        onSubmit={(e) => void h.saveGroup(e)}
        onCancel={h.closeModal}
        saving={h.saving}
        error={h.error}
      />
      {h.modal === 'delete' && (
        <DeleteDialog
          isOpen
          serverName={h.pendingDelete?.name ?? ''}
          isUserGroup
          onClose={h.closeModal}
          onConfirm={() => void h.confirmDelete()}
        />
      )}
      <UserGroupMembersModal
        open={h.modal === 'members'}
        group={h.membersGroup}
        users={users}
        memberSummaries={h.memberSummaries}
        selectedManualUsers={h.selectedManualUsers}
        onToggle={h.toggleManualUser}
        onSave={h.saveMembers}
        onCancel={h.closeModal}
        loading={h.membersLoading}
        saving={h.savingMembers}
      />
    </>
  );
};

export default UserGroupsPanel;

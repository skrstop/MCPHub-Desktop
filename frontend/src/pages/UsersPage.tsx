import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { User } from '@/types';
import { useUserData } from '@/hooks/useUserData';
import { useAuth } from '@/contexts/AuthContext';
import AddUserForm from '@/components/AddUserForm';
import EditUserForm from '@/components/EditUserForm';
import UserPermissionsDialog from '@/components/UserPermissionsDialog';
import { mapUserError } from '@/utils/userErrors';
import { Edit3, Trash2, User as UserIcon, Plus, AlertCircle, X, RefreshCw, Ban, CircleCheck, Shield } from 'lucide-react';
import DeleteDialog from '@/components/ui/DeleteDialog';
import InputDialog from '@/components/ui/InputDialog';
import { StatusDot } from '@/components/ui/StatusDot';

const UsersPage: React.FC = () => {
  const { t } = useTranslation();
  const { auth, reloadAuth } = useAuth();
  const currentUser = auth.user;
  const {
    users,
    loading: usersLoading,
    error: userError,
    setError: setUserError,
    deleteUser,
    setUserSuspended,
    triggerRefresh,
  } = useUserData();

  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [permUser, setPermUser] = useState<User | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [userToDelete, setUserToDelete] = useState<string | null>(null);
  const [suspendUser, setSuspendUser] = useState<User | null>(null);
  const doSetSuspended = async (u: User, until: string | null) => {
    const result = await setUserSuspended(u.username, !u.suspended, until);
    if (!result?.success) {
      setUserError(mapUserError(result?.message, t) || t('users.suspendError'));
    }
  };

  const handleSuspendUntil = (choice: string) => {
    const u = suspendUser;
    setSuspendUser(null);
    if (!u) return;
    const trimmed = choice.trim();
    let until: string | null = null;
    if (trimmed) {
      const days = Number(trimmed);
      if (Number.isFinite(days) && days > 0) {
        until = new Date(Date.now() + days * 86_400_000).toISOString();
      } else {
        const parsed = new Date(trimmed);
        if (Number.isNaN(parsed.getTime())) {
          setUserError(t('users.suspendUntilInvalid'));
          return;
        }
        until = parsed.toISOString();
      }
    }
    void doSetSuspended(u, until);
  };


  if (!currentUser?.isAdmin) {
    return (
      <div className="hub-card p-6 text-center" style={{ color: 'var(--hub-err)' }}>
        {t('users.adminRequired')}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="hub-h1">{t('pages.users.title')}</h1>
          <p className="hub-sub">
            <span className="hub-num">{users.length}</span> {t('nav.users').toLowerCase()}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            className="hub-btn"
            onClick={() => triggerRefresh()}
            aria-label={t('common.refresh')}
          >
            <RefreshCw size={13} /> {t('common.refresh')}
          </button>
          <button className="hub-btn primary" onClick={() => setShowAddForm(true)}>
            <Plus size={13} /> {t('users.add')}
          </button>
        </div>
      </div>

      {userError && (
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
            <span className="truncate text-[13px]">{userError}</span>
          </div>
          <button className="hub-icon-btn sm" onClick={() => setUserError(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {usersLoading ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('app.loading')}
        </div>
      ) : users.length === 0 ? (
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
              <UserIcon size={18} />
            </div>
            <div className="font-medium" style={{ color: 'var(--hub-ink-2)', fontSize: 13 }}>
              {t('users.noUsers')}
            </div>
            <button
              onClick={() => setShowAddForm(true)}
              className="hub-btn ghost sm"
              style={{ color: 'var(--hub-accent)' }}
            >
              {t('users.addFirst')}
            </button>
          </div>
        </div>
      ) : (
        <div className="hub-card overflow-hidden">
          <div
            className="hub-row head hub-mono"
            style={{ gridTemplateColumns: '1.6fr 1.2fr 100px 130px' }}
          >
            <div>{t('users.username')}</div>
            <div>{t('users.email')}</div>
            <div>{t('users.role')}</div>
            <div className="text-right">{t('users.actions')}</div>
          </div>
          {users.map((user) => {
            const isCurrentUser = currentUser?.username === user.username;
            return (
              <div
                key={user.username}
                className="hub-row hover"
                style={{ gridTemplateColumns: '1.6fr 1.2fr 100px 130px' }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="grid place-items-center flex-shrink-0 hub-mono"
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 7,
                      background: 'var(--hub-bg-2)',
                      border: '1px solid var(--hub-line)',
                      color: 'var(--hub-ink-2)',
                      fontWeight: 600,
                      fontSize: 12,
                    }}
                  >
                    {user.username.charAt(0).toUpperCase()}
                  </div>
                  <span
                    className="hub-mono truncate"
                    style={{ fontSize: 13, color: 'var(--hub-ink)' }}
                  >
                    {user.username}
                  </span>
                  {isCurrentUser && (
                    <span className="hub-tag accent" style={{ fontSize: 10 }}>
                      {t('users.currentUser')}
                    </span>
                  )}
                  {user.suspended && (
                    <span
                      className="hub-tag"
                      style={{ fontSize: 10, color: 'var(--hub-err)', borderColor: 'var(--hub-err)' }}
                      title={user.suspendedUntil || undefined}
                    >
                      {t('users.suspendedTag')}
                      {user.suspendedUntil
                        ? ` · ${new Date(user.suspendedUntil).toLocaleDateString()}`
                        : ''}
                    </span>
                  )}
                </div>
                <div className="flex items-center min-w-0">
                  <span
                    className="truncate"
                    style={{ fontSize: 13, color: user.email ? 'var(--hub-ink)' : 'var(--hub-ink-3)' }}
                  >
                    {user.email || '—'}
                  </span>
                </div>
                <div>
                  <StatusDot
                    kind={user.isAdmin ? 'ok' : 'muted'}
                    label={user.isAdmin ? t('users.admin') : t('users.user')}
                  />
                </div>
                <div className="flex justify-end gap-1">
                  {!user.isAdmin && (
                    <button
                      onClick={() => setPermUser(user)}
                      className="hub-icon-btn sm"
                      title={t('users.perm.dialogTitle')}
                    >
                      <Shield size={13} />
                    </button>
                  )}
                  {!isCurrentUser && (
                    <button
                      onClick={async () => {
                        // suspended 增强：封禁时可选择截止时间（永久/7天/30天）
                        if (!user.suspended) {
                          setSuspendUser(user);
                          return;
                        }
                        await doSetSuspended(user, null);
                      }}
                      className="hub-icon-btn sm"
                      title={user.suspended ? t('users.unsuspend') : t('users.suspend')}
                      style={user.suspended ? { color: 'var(--hub-ok)' } : { color: 'var(--hub-warn)' }}
                    >
                      {user.suspended ? <CircleCheck size={13} /> : <Ban size={13} />}
                    </button>
                  )}
                  <button
                    onClick={() => setEditingUser(user)}
                    className="hub-icon-btn sm"
                    title={t('users.edit')}
                  >
                    <Edit3 size={13} />
                  </button>
                  {!isCurrentUser && (
                    <button
                      onClick={() => setUserToDelete(user.username)}
                      className="hub-icon-btn sm"
                      title={t('users.delete')}
                      style={{ color: 'var(--hub-err)' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showAddForm && (
        <AddUserForm
          onAdd={() => {
            setShowAddForm(false);
            triggerRefresh();
          }}
          onCancel={() => setShowAddForm(false)}
        />
      )}

      {editingUser && (
        <EditUserForm
          user={editingUser}
          onEdit={() => {
            setEditingUser(null);
            triggerRefresh();
          }}
          onCancel={() => setEditingUser(null)}
        />
      )}

      {permUser && (
        <UserPermissionsDialog
          user={permUser}
          onClose={() => setPermUser(null)}
          onSaved={() => {
            setPermUser(null);
            triggerRefresh();
            // 编辑的是当前登录用户自己 → 立即刷新档案，菜单显隐实时生效
            if (permUser.username === currentUser?.username) void reloadAuth();
          }}
        />
      )}

      <DeleteDialog
        isOpen={!!userToDelete}
        onClose={() => setUserToDelete(null)}
        onConfirm={async () => {
          if (userToDelete) {
            const result = await deleteUser(userToDelete);
            if (!result?.success) {
              setUserError(mapUserError(result?.message, t) || t('users.deleteError'));
            }
            setUserToDelete(null);
          }
        }}
        serverName={userToDelete || ''}
        isGroup={false}
        isUser={true}
      />
      <InputDialog
        isOpen={suspendUser !== null}
        title={t('users.suspend')}
        message={t('users.suspendUntilPrompt')}
        onConfirm={handleSuspendUntil}
        onClose={() => setSuspendUser(null)}
      />
    </div>
  );
};

export default UsersPage;

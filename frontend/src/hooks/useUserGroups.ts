// #1777 用户组面板单一状态机：loading/error/防双击/signal 驱动刷新；
// 弹窗开关与草稿全在 hook，子组件纯受控。error 存 i18n 键（Panel 渲染 t(h.error)）。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  listUserGroups,
  createUserGroup,
  updateUserGroup,
  deleteUserGroup,
  listUserGroupMembers,
  setUserGroupMembers,
} from '@/services/userGroupService';
import type { User, UserGroupSummary, UserGroupMemberSummary } from '@/types';

export type PanelModal = 'none' | 'form' | 'members' | 'delete';

export function useUserGroups(opts: {
  users: User[];
  refreshSignal?: number;
  createSignal?: number;
  onCountChange?: (count: number) => void;
  onMembershipChanged?: () => void;
}): {
  groups: UserGroupSummary[];
  loading: boolean;
  error: string | null;
  clearError(): void;
  modal: PanelModal;
  editing: UserGroupSummary | null;
  openCreate(): void;
  openEdit(g: UserGroupSummary): void;
  closeModal(): void;
  formName: string;
  formDescription: string;
  setFormName(v: string): void;
  setFormDescription(v: string): void;
  saveGroup(e: FormEvent): Promise<void>;
  saving: boolean;
  pendingDelete: UserGroupSummary | null;
  askDelete(g: UserGroupSummary): void;
  confirmDelete(): Promise<void>;
  deleting: boolean;
  membersGroup: UserGroupSummary | null;
  memberSummaries: UserGroupMemberSummary[];
  selectedManualUsers: string[];
  toggleManualUser(u: string): void;
  openMembers(g: UserGroupSummary): void;
  membersLoading: boolean;
  saveMembers(): Promise<void>;
  savingMembers: boolean;
} {
  const { users, refreshSignal = 0, createSignal = 0, onCountChange, onMembershipChanged } = opts;
  const [groups, setGroups] = useState<UserGroupSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<PanelModal>('none');
  const [editing, setEditing] = useState<UserGroupSummary | null>(null);
  const [formName, setFormName] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [saving, setSaving] = useState(false);
  // 防双击硬闸：saving 期间再触发直接忽略（按钮 disabled 之外的第二道保险）
  const savingRef = useRef(false);
  const [pendingDelete, setPendingDelete] = useState<UserGroupSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [membersGroup, setMembersGroup] = useState<UserGroupSummary | null>(null);
  const [memberSummaries, setMemberSummaries] = useState<UserGroupMemberSummary[]>([]);
  const [selectedManualUsers, setSelectedManualUsers] = useState<string[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [savingMembers, setSavingMembers] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listUserGroups();
      if (r?.success && Array.isArray(r.data)) {
        setGroups(r.data);
        onCountChange?.(r.data.length);
      } else {
        setError('userGroups.fetchError');
      }
    } catch {
      setError('userGroups.fetchError');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void reload();
  }, [refreshSignal, reload]);

  useEffect(() => {
    if (createSignal > 0) openCreate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSignal]);

  const clearError = useCallback(() => setError(null), []);

  const openCreate = useCallback(() => {
    setEditing(null);
    setFormName('');
    setFormDescription('');
    setModal('form');
  }, []);

  const openEdit = useCallback((g: UserGroupSummary) => {
    setEditing(g);
    setFormName(g.name);
    setFormDescription(g.description ?? '');
    setModal('form');
  }, []);

  const closeModal = useCallback(() => {
    setModal('none');
    setEditing(null);
    setPendingDelete(null);
    setMembersGroup(null);
  }, []);

  const saveGroup = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (formName.trim() === '') return; // nameRequired 由 FormModal 自己显示
      if (savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      try {
        const payload = {
          name: formName.trim(),
          description: formDescription.trim() || undefined,
        };
        const r = editing
          ? await updateUserGroup(editing.name, payload)
          : await createUserGroup(payload);
        if (r?.success) {
          closeModal();
          await reload();
        } else {
          setError('userGroups.saveError');
        }
      } catch {
        setError('userGroups.saveError');
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [formName, formDescription, editing, closeModal, reload],
  );

  const askDelete = useCallback((g: UserGroupSummary) => {
    setPendingDelete(g);
    setModal('delete');
  }, []);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const r = await deleteUserGroup(pendingDelete.name);
      if (r?.success) {
        closeModal();
        await reload();
        onMembershipChanged?.();
      } else {
        setError('userGroups.deleteError');
      }
    } catch {
      setError('userGroups.deleteError');
    } finally {
      setDeleting(false);
    }
  }, [pendingDelete, closeModal, reload, onMembershipChanged]);

  const openMembers = useCallback(async (g: UserGroupSummary) => {
    setMembersGroup(g);
    setModal('members');
    setMembersLoading(true);
    try {
      const r = await listUserGroupMembers(g.name);
      if (r?.success) {
        const rows = r.data ?? [];
        setMemberSummaries(rows);
        setSelectedManualUsers(
          rows.filter((m) => m.sources.includes('manual')).map((m) => m.username),
        );
      } else {
        setError('userGroups.membersFetchError');
      }
    } catch {
      setError('userGroups.membersFetchError');
    } finally {
      setMembersLoading(false);
    }
  }, []);

  const toggleManualUser = useCallback((u: string) => {
    setSelectedManualUsers((prev) =>
      prev.includes(u) ? prev.filter((x) => x !== u) : [...prev, u],
    );
  }, []);

  const saveMembers = useCallback(async () => {
    if (!membersGroup) return;
    setSavingMembers(true);
    try {
      const r = await setUserGroupMembers(membersGroup.name, selectedManualUsers);
      if (r?.success) {
        closeModal();
        await reload();
        onMembershipChanged?.();
      } else {
        setError('userGroups.membersSaveError');
      }
    } catch {
      setError('userGroups.membersSaveError');
    } finally {
      setSavingMembers(false);
    }
  }, [membersGroup, selectedManualUsers, closeModal, reload, onMembershipChanged]);

  return {
    groups,
    loading,
    error,
    clearError,
    modal,
    editing,
    openCreate,
    openEdit,
    closeModal,
    formName,
    formDescription,
    setFormName,
    setFormDescription,
    saveGroup,
    saving,
    pendingDelete,
    askDelete,
    confirmDelete,
    deleting,
    membersGroup,
    memberSummaries,
    selectedManualUsers,
    toggleManualUser,
    openMembers,
    membersLoading,
    saveMembers,
    savingMembers,
  };
}

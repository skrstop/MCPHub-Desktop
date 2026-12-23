import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { UserGroupSummary } from '@/types';

interface UserGroupFormModalProps {
  open: boolean;
  editing: UserGroupSummary | null;
  name: string;
  description: string;
  onNameChange(v: string): void;
  onDescriptionChange(v: string): void;
  onSubmit(e: FormEvent): void;
  onCancel(): void;
  saving: boolean;
  error: string | null;
}

const UserGroupFormModal = ({
  open,
  editing,
  name,
  description,
  onNameChange,
  onDescriptionChange,
  onSubmit,
  onCancel,
  saving,
  error,
}: UserGroupFormModalProps) => {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="hub-card w-full max-w-md p-6">
        <h2 className="hub-h2 mb-4">
          {editing ? t('userGroups.editTitle') : t('userGroups.createTitle')}
        </h2>
        <form onSubmit={onSubmit}>
          <div className="mb-4">
            <label htmlFor="user-group-name" className="block text-sm font-medium mb-1">
              {t('userGroups.name')} <span className="text-red-500">*</span>
            </label>
            <input
              id="user-group-name"
              type="text"
              maxLength={120}
              required
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 form-input"
              disabled={saving}
            />
            {name.trim() === '' && (
              <p className="text-xs mt-1" style={{ color: 'var(--hub-err)' }}>
                {t('userGroups.nameRequired')}
              </p>
            )}
          </div>
          <div className="mb-4">
            <label htmlFor="user-group-description" className="block text-sm font-medium mb-1">
              {t('userGroups.description')}
            </label>
            <textarea
              id="user-group-description"
              maxLength={500}
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 form-input"
              rows={3}
              disabled={saving}
            />
          </div>
          {error && (
            <p className="text-xs mb-3" style={{ color: 'var(--hub-err)' }}>
              {t(error)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="hub-btn" onClick={onCancel} disabled={saving}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="hub-btn primary" disabled={saving || name.trim() === ''}>
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default UserGroupFormModal;

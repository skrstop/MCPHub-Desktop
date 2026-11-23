import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@/components/ui/ToggleGroup';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { SimpleSelect } from '@/components/ui/SimpleSelect';
import { Copy, Check, Edit, Trash2, X } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { copyText } from '@/components/ui/EndpointCopy';
import type { BearerKey } from '@/types';

import { apiDelete, apiGet, apiPost, apiPut } from '@/utils/fetchInterceptor';
import {
  filterBearerKeysByScopeFilter,
  getBearerKeyScopeFilterOptions,
  type BearerKeyScopeFilterValue,
} from '@/utils/bearerKeyScopeFilter';

interface BearerKeyRowProps {
  keyData: BearerKey;
  loading: boolean;
  availableServers: { value: string; label: string }[];
  availableGroups: { value: string; label: string }[];
  groupSearchFn: (searchKey: string, page: number, pageSize: number) => Promise<{ items: { value: string; label: string }[]; total: number }>;
  isAdmin: boolean;
  onSave: (
    id: string,
    payload: {
      name: string;
      enabled: boolean;
      accessType: 'all' | 'groups' | 'servers' | 'custom' | 'exclude';
      allowedGroups: string;
      allowedServers: string;
      excludedGroups: string;
      excludedServers: string;
    },
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

const BearerKeyRow: React.FC<BearerKeyRowProps> = ({
  keyData,
  loading,
  availableServers,
  availableGroups,
  groupSearchFn,
  isAdmin,
  onSave,
  onDelete,
}) => {
  const { t } = useTranslation();
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState(keyData.name);
  const [enabled, setEnabled] = useState<boolean>(keyData.enabled);
  const [accessType, setAccessType] = useState<'all' | 'groups' | 'servers' | 'custom' | 'exclude'>(
    keyData.accessType || 'all',
  );
  const [selectedGroups, setSelectedGroups] = useState<string[]>(keyData.allowedGroups || []);
  const [selectedServers, setSelectedServers] = useState<string[]>(keyData.allowedServers || []);
  const [excludedGroups, setExcludedGroups] = useState<string[]>(keyData.excludedGroups || []);
  const [excludedServers, setExcludedServers] = useState<string[]>(keyData.excludedServers || []);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!isEditing) {
      setName(keyData.name);
      setEnabled(keyData.enabled);
      setAccessType(keyData.accessType || 'all');
      setSelectedGroups(keyData.allowedGroups || []);
      setSelectedServers(keyData.allowedServers || []);
      setExcludedGroups(keyData.excludedGroups || []);
      setExcludedServers(keyData.excludedServers || []);
    }
  }, [keyData, isEditing]);

  const { showToast } = useToast();
  const isSystemKey = (keyData.kind ?? 'system') === 'system';

  const handleSave = async () => {
    if (isSystemKey && accessType === 'groups' && selectedGroups.length === 0) {
      showToast(t('settings.selectAtLeastOneGroup') || 'Please select at least one group', 'error');
      return;
    }
    if (isSystemKey && accessType === 'servers' && selectedServers.length === 0) {
      showToast(
        t('settings.selectAtLeastOneServer') || 'Please select at least one server',
        'error',
      );
      return;
    }
    if (isSystemKey && accessType === 'custom' && selectedGroups.length === 0 && selectedServers.length === 0) {
      showToast(
        t('settings.selectAtLeastOneGroupOrServer') || 'Please select at least one group or server',
        'error',
      );
      return;
    }
    if (isSystemKey && accessType === 'exclude' && excludedGroups.length === 0 && excludedServers.length === 0) {
      showToast(
        t('settings.selectAtLeastOneExcludedGroupOrServer') ||
          'Please select at least one group or server to exclude',
        'error',
      );
      return;
    }

    setSaving(true);
    try {
      await onSave(keyData.id, {
        name,
        enabled,
        accessType,
        allowedGroups: selectedGroups.join(', '),
        allowedServers: selectedServers.join(', '),
        excludedGroups: excludedGroups.join(', '),
        excludedServers: excludedServers.join(', '),
      });
      setIsEditing(false);
    } catch {
      // handleSaveExistingBearerKey throws on failure to KEEP the editor open;
      // the error toast is already shown by the hook — swallow the rejection
      // here so the click handler doesn't raise an unhandled rejection.
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(t('settings.deleteBearerKeyConfirm') || 'Delete this key?')) {
      return;
    }
    setDeleting(true);
    try {
      await onDelete(keyData.id);
    } finally {
      setDeleting(false);
    }
  };

  const isGroupsMode = accessType === 'groups';
  const isCustomMode = accessType === 'custom';
  const isExcludeMode = accessType === 'exclude';

  // Helper function to format access type display text
  const formatAccessTypeDisplay = (key: BearerKey): string => {
    if ((key.kind ?? 'system') === 'user') {
      return `${t('settings.bearerKeyAccessUserVisibility') || 'User visibility'}${key.owner ? ` · ${key.owner}` : ''}`;
    }
    if (key.accessType === 'all') {
      return t('settings.bearerKeyAccessAll') || 'All Resources';
    }
    if (key.accessType === 'groups') {
      return `${t('settings.bearerKeyAccessGroups') || 'Groups'}: ${key.allowedGroups}`;
    }
    if (key.accessType === 'servers') {
      return `${t('settings.bearerKeyAccessServers') || 'Servers'}: ${key.allowedServers}`;
    }
    if (key.accessType === 'custom') {
      const parts: string[] = [];
      if (key.allowedGroups && key.allowedGroups.length > 0) {
        parts.push(`${t('settings.bearerKeyAccessGroups') || 'Groups'}: ${key.allowedGroups}`);
      }
      if (key.allowedServers && key.allowedServers.length > 0) {
        parts.push(`${t('settings.bearerKeyAccessServers') || 'Servers'}: ${key.allowedServers}`);
      }
      return `${t('settings.bearerKeyAccessCustom') || 'Custom'}: ${parts.join('; ')}`;
    }
    if (key.accessType === 'exclude') {
      const parts: string[] = [];
      if (key.excludedGroups && key.excludedGroups.length > 0) {
        parts.push(
          `${t('settings.bearerKeyExcludedGroups') || 'Excluded groups'}: ${key.excludedGroups}`,
        );
      }
      if (key.excludedServers && key.excludedServers.length > 0) {
        parts.push(
          `${t('settings.bearerKeyExcludedServers') || 'Excluded servers'}: ${key.excludedServers}`,
        );
      }
      return `${t('settings.bearerKeyAccessExclude') || 'All except'}: ${parts.join('; ')}`;
    }
    return '';
  };

  const editForm = isEditing ? (
      <tr>
        <td colSpan={5} className="p-0 border-b border-gray-200 dark:border-gray-700">
          <div className="bg-gray-50 dark:bg-[var(--hub-item)] p-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 mb-4">
              <div className="md:col-span-3">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t('settings.bearerKeyName') || 'Name'}
                </label>
                <input
                  type="text"
                  className="block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input transition-shadow duration-200"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={loading}
                />
              </div>
              <div className="md:col-span-9">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t('settings.bearerKeyToken') || 'Token'}
                </label>
                <div className="py-2 px-3 text-sm font-mono text-gray-500">{keyData.token}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <div className="w-40">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t('settings.bearerKeyEnabled') || 'Status'}
                </label>
                <div className="flex items-center h-[38px] px-3 bg-white dark:bg-[var(--hub-item)] border border-gray-300 rounded-md">
                  <span
                    className={`text-sm mr-3 ${enabled ? 'text-green-600 font-medium' : 'text-gray-500'}`}
                  >
                    {enabled ? t('common.active') || 'Active' : t('common.inactive') || 'Inactive'}
                  </span>
                  <Switch
                    disabled={loading}
                    checked={enabled}
                    onCheckedChange={(checked) => setEnabled(checked)}
                  />
                </div>
              </div>

              {isAdmin && isSystemKey && <div className="w-48">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t('settings.bearerKeyAccessType') || 'Access scope'}
                </label>
                <SimpleSelect
                  className="w-full"
                  ariaLabel={t('settings.bearerKeyAccessType') || 'Access scope'}
                  value={accessType}
                  onChange={(v) =>
                    setAccessType(v as 'all' | 'groups' | 'servers' | 'custom' | 'exclude')
                  }
                  disabled={loading}
                  options={[
                    { value: 'all', label: t('settings.bearerKeyAccessAll') || 'All Resources' },
                    { value: 'groups', label: t('settings.bearerKeyAccessGroups') || 'Specific Groups' },
                    { value: 'servers', label: t('settings.bearerKeyAccessServers') || 'Specific Servers' },
                    { value: 'custom', label: t('settings.bearerKeyAccessCustom') || 'Custom (Groups & Servers)' },
                    { value: 'exclude', label: t('settings.bearerKeyAccessExclude') || 'All except selected groups/servers' },
                  ]}
                />
              </div>}

              {/* Show single selector for groups or servers mode */}
              {isAdmin && isSystemKey && !isCustomMode && !isExcludeMode && accessType !== 'all' && (
                <div className="flex-1 min-w-[200px]">
                  <label
                    className="block text-sm font-medium mb-1 text-gray-700"
                  >
                    {isGroupsMode
                      ? t('settings.bearerKeyAllowedGroups') || 'Allowed groups'
                      : t('settings.bearerKeyAllowedServers') || 'Allowed servers'}
                  </label>
                  <MultiSelect
                    options={isGroupsMode ? availableGroups : availableServers}
                    selected={isGroupsMode ? selectedGroups : selectedServers}
                    onChange={isGroupsMode ? setSelectedGroups : setSelectedServers}
                    searchFn={isGroupsMode ? groupSearchFn : undefined}
                    placeholder={
                      isGroupsMode
                        ? t('settings.selectGroups') || 'Select groups...'
                        : t('settings.selectServers') || 'Select servers...'
                    }
                    disabled={loading}
                  />
                </div>
              )}

              {/* Show both selectors for custom mode */}
              {isAdmin && isSystemKey && isCustomMode && (
                <>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t('settings.bearerKeyAllowedGroups') || 'Allowed groups'}
                    </label>
                    <MultiSelect
                      options={availableGroups}
                      selected={selectedGroups}
                      onChange={setSelectedGroups}
                      searchFn={groupSearchFn}
                      placeholder={t('settings.selectGroups') || 'Select groups...'}
                      disabled={loading}
                    />
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t('settings.bearerKeyAllowedServers') || 'Allowed servers'}
                    </label>
                    <MultiSelect
                      options={availableServers}
                      selected={selectedServers}
                      onChange={setSelectedServers}
                      placeholder={t('settings.selectServers') || 'Select servers...'}
                      disabled={loading}
                    />
                  </div>
                </>
              )}

              {/* Show both selectors for exclude mode */}
              {isAdmin && isSystemKey && isExcludeMode && (
                <>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t('settings.bearerKeyExcludedGroups') || 'Excluded groups'}
                    </label>
                    <MultiSelect
                      options={availableGroups}
                      selected={excludedGroups}
                      onChange={setExcludedGroups}
                      searchFn={groupSearchFn}
                      placeholder={t('settings.selectGroups') || 'Select groups...'}
                      disabled={loading}
                    />
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t('settings.bearerKeyExcludedServers') || 'Excluded servers'}
                    </label>
                    <MultiSelect
                      options={availableServers}
                      selected={excludedServers}
                      onChange={setExcludedServers}
                      placeholder={t('settings.selectServers') || 'Select servers...'}
                      disabled={loading}
                    />
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="hub-btn"
                >
                  {t('common.cancel') || 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={loading || saving}
                  className="hub-btn primary"
                >
                  {saving ? t('common.saving') || 'Saving...' : t('common.save') || 'Save'}
                </button>
              </div>
            </div>
          </div>
        </td>
      </tr>
  ) : null;

  return (
    <>
    <tr className="hover:bg-gray-50 dark:bg-[var(--hub-item)] dark:hover:bg-[var(--hub-item-hover)]">
      <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
        {keyData.name}
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 font-mono">
        <div className="flex items-center gap-2">
          <span title={keyData.token}>
            {keyData.token.length > 12
              ? `${keyData.token.substring(0, 8)}...${keyData.token.substring(keyData.token.length - 4)}`
              : keyData.token}
          </span>
          <button
            type="button"
            onClick={async (e) => {
              e.stopPropagation();
              const ok = await copyText(keyData.token);
              showToast(
                ok ? t('common.copySuccess') || 'Copied to clipboard' : t('common.copyFailed') || 'Copy failed',
                ok ? 'success' : 'error',
              );
            }}
            className="hub-icon-btn sm"
            title={t('common.copy') || 'Copy'}
            aria-label={t('common.copy') || 'Copy'}
          >
            <Copy size={13} />
          </button>
        </div>
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-sm">
        <span className={`hub-status ${keyData.enabled ? 'ok' : 'muted'}`}>
          <span className="hub-dot" />
          {keyData.enabled ? t('common.active') || 'Active' : t('common.inactive') || 'Inactive'}
        </span>
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
        {formatAccessTypeDisplay(keyData)}
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
        <button
          onClick={() => setIsEditing((editing) => !editing)}
          disabled={loading || saving}
          aria-expanded={isEditing}
          aria-label={t(isEditing ? 'common.cancel' : 'common.edit')}
          className="text-blue-600 hover:text-blue-900 mr-4 inline-flex items-center"
          title={t(isEditing ? 'common.cancel' : 'common.edit')}
        >
          {isEditing ? <X className="h-4 w-4" /> : <Edit className="h-4 w-4" />}
        </button>
        <button
          onClick={handleDelete}
          disabled={loading || saving || deleting}
          className="text-red-600 hover:text-red-900 inline-flex items-center"
          title={t('common.delete') || 'Delete'}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </td>
    </tr>
    {editForm}
    </>
  );
};

export default BearerKeyRow;

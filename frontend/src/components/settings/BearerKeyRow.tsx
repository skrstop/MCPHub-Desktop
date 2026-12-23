import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@/components/ui/ToggleGroup';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { SimpleSelect } from '@/components/ui/SimpleSelect';
import { AlertTriangle, Copy, Edit, Trash2, X } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { copyText } from '@/components/ui/EndpointCopy';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import {
  BEARER_KEY_MAX_EXPIRES_IN_DAYS,
  BEARER_KEY_MIN_EXPIRES_IN_DAYS,
  formatBearerKeyLastUsed,
  getBearerKeyExpiryState,
  validateExpiresInDaysInput,
} from '@/utils/bearerKeyExpiry';
import type { BearerKey } from '@/types';




// #1704：key 名称行内校验（与后端 bearer_key_service::validate_key_name 同规则；
// 改规则必须两处同步）。返回 i18n 键名或 null。
const KEY_NAME_MAX_LEN = 64;
type KeyNameError = 'settings.bearerKeyNameRequired' | 'settings.bearerKeyNameInvalid';
const validateBearerKeyName = (value: string): KeyNameError | null => {
  const trimmed = value.trim();
  if (trimmed.length === 0) return 'settings.bearerKeyNameRequired';
  // 控制字符 = Unicode Cc（与 Rust char::is_control 同定义：U+0000-001F / U+007F-009F）
  // 长度按码点计（与 Rust chars().count() 一致，非 UTF-16 单元）
  if (/[\u0000-\u001F\u007F-\u009F]/.test(trimmed) || [...trimmed].length > KEY_NAME_MAX_LEN) {
    return 'settings.bearerKeyNameInvalid';
  }
  return null;
};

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
      expiresInDays?: number | null;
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
  // Origin #1580: edit-form expiry mode. 'keep' round-trips the stored value,
  // 'set' resolves a day count from now, 'clear' removes the expiry.
  const [expiryMode, setExpiryMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [expiryDaysInput, setExpiryDaysInput] = useState('30');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const expiryState = useMemo(() => getBearerKeyExpiryState(keyData), [keyData]);
  const lastUsedDisplay = useMemo(
    () => formatBearerKeyLastUsed(keyData.lastUsedAt, t),
    [keyData.lastUsedAt, t],
  );

  const expiryLabel = useMemo(() => {
    if (expiryState.expired) {
      return t('settings.bearerKeyExpired');
    }
    if (expiryState.daysRemaining === null) {
      return t('settings.bearerKeyExpirationNever');
    }
    if (expiryState.daysRemaining === 1) {
      return t('settings.bearerKeyExpiresInOneDay');
    }
    return t('settings.bearerKeyExpiresInDays', { count: expiryState.daysRemaining });
  }, [expiryState.daysRemaining, expiryState.expired, t]);

  const expiryTooltip = keyData.expiresAt
    ? new Date(keyData.expiresAt).toLocaleString()
    : undefined;
  const lastUsedTooltip = keyData.lastUsedAt
    ? new Date(keyData.lastUsedAt).toLocaleString()
    : undefined;

  useEffect(() => {
    if (!isEditing) {
      setName(keyData.name);
      setEnabled(keyData.enabled);
      setAccessType(keyData.accessType || 'all');
      setSelectedGroups(keyData.allowedGroups || []);
      setSelectedServers(keyData.allowedServers || []);
      setExcludedGroups(keyData.excludedGroups || []);
      setExcludedServers(keyData.excludedServers || []);
      setExpiryMode('keep');
      setExpiryDaysInput('30');
    }
  }, [keyData, isEditing]);

  const { showToast } = useToast();
  const nameError = validateBearerKeyName(name);
  const isSystemKey = (keyData.kind ?? 'system') === 'system';

  const handleSave = async () => {
    if (nameError) {
      showToast(t(nameError), 'error');
      return;
    }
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
      let expiresInDays: number | null | undefined = undefined;
      if (expiryMode === 'clear') {
        expiresInDays = null;
      } else if (expiryMode === 'set') {
        const parsedDays = validateExpiresInDaysInput(expiryDaysInput);
        if (parsedDays === null || Number.isNaN(parsedDays)) {
          showToast(t('settings.bearerKeyInvalidExpiresInDays'), 'error');
          return;
        }
        expiresInDays = parsedDays;
      }
      await onSave(keyData.id, {
        name,
        enabled,
        accessType,
        allowedGroups: selectedGroups.join(', '),
        allowedServers: selectedServers.join(', '),
        excludedGroups: excludedGroups.join(', '),
        excludedServers: excludedServers.join(', '),
        ...(expiresInDays !== undefined ? { expiresInDays } : {}),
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

  const [confirmDelete, setConfirmDelete] = useState(false);

  const handleDelete = async () => {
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
        <td colSpan={7} className="p-0 border-b border-gray-200 dark:border-gray-700">
          <div className="bg-gray-50 dark:bg-[var(--hub-item)] p-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 mb-4">
              <div className="md:col-span-3">
                <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
                  {t('settings.bearerKeyName') || 'Name'}
                </label>
                <input
                  type="text"
                  className="block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input transition-shadow duration-200"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={loading}
                />
                {nameError && (
                  <p className="mt-1 text-xs text-[var(--hub-err)]">{t(nameError)}</p>
                )}
              </div>
              <div className="md:col-span-9">
                <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
                  {t('settings.bearerKeyToken') || 'Token'}
                </label>
                <div className="py-2 px-3 text-sm font-mono text-gray-500">{keyData.token}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <div className="w-40">
                <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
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
                <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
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

              {isAdmin && isSystemKey && (
                <>
                  <div className="w-44">
                    <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
                      {t('settings.bearerKeyExpiration')}
                    </label>
                    <SimpleSelect
                      className="w-full"
                      ariaLabel={t('settings.bearerKeyExpiration') || 'Expiration'}
                      value={expiryMode}
                      onChange={(v) => setExpiryMode(v as typeof expiryMode)}
                      disabled={loading || saving}
                      options={[
                        {
                          value: 'keep',
                          label: `${t('settings.bearerKeyExpirationKeep')} (${expiryLabel})`,
                        },
                        { value: 'set', label: t('settings.bearerKeyExpirationSet') },
                        ...(keyData.expiresAt
                          ? [{ value: 'clear', label: t('settings.bearerKeyExpirationClear') }]
                          : []),
                      ]}
                    />
                  </div>
                  {expiryMode === 'set' && (
                    <div className="w-32">
                      <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
                        {t('settings.bearerKeyExpirationDaysLabel')}
                      </label>
                      <input
                        type="number"
                        min={BEARER_KEY_MIN_EXPIRES_IN_DAYS}
                        max={BEARER_KEY_MAX_EXPIRES_IN_DAYS}
                        step={1}
                        className="block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        value={expiryDaysInput}
                        onChange={(e) => setExpiryDaysInput(e.target.value)}
                        disabled={loading || saving}
                      />
                    </div>
                  )}
                </>
              )}

              {/* Show single selector for groups or servers mode */}
              {isAdmin && isSystemKey && !isCustomMode && !isExcludeMode && accessType !== 'all' && (
                <div className="flex-1 min-w-[200px]">
                  <label
                    className="block text-sm font-medium mb-1 text-[var(--hub-ink-2)]"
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
                    <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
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
                    <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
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
                    <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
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
                    <label className="block text-sm font-medium text-[var(--hub-ink-2)] mb-1">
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
                  disabled={loading || saving || !!nameError}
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
      <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-[var(--hub-ink)]">
        {keyData.name}
        {keyData.kind === 'user' && (
          <span
            className="ml-2 inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-blue-700 dark:border-blue-700/60 dark:bg-blue-900/20 dark:text-blue-300"
            title={keyData.owner ? `${t('settings.bearerKeyOwner')}: ${keyData.owner}` : undefined}
          >
            {t('settings.bearerKeyPersonal')}
          </span>
        )}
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
      <td className="px-6 py-4 whitespace-nowrap text-xs" title={expiryTooltip}>
        {expiryState.expired ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hub-err-soft,rgba(239,68,68,0.12))] px-2 py-0.5 text-[11px] font-medium text-[var(--hub-err)]">
            <AlertTriangle size={11} aria-hidden="true" />
            {t('settings.bearerKeyExpired')}
          </span>
        ) : expiryState.expiringSoon ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
            <AlertTriangle size={11} aria-hidden="true" />
            {expiryLabel}
          </span>
        ) : (
          <span className="text-[11px] text-[var(--hub-ink-3)]">{expiryLabel}</span>
        )}
      </td>
      <td
        className="px-6 py-4 whitespace-nowrap text-xs text-[var(--hub-ink-2)]"
        title={lastUsedTooltip}
      >
        {lastUsedDisplay}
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
          onClick={() => setConfirmDelete(true)}
          disabled={loading || saving || deleting}
          className="hub-icon-btn sm danger"
          title={t('common.delete') || 'Delete'}
          aria-label={t('common.delete') || 'Delete'}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </td>
    </tr>
    {editForm}
    <ConfirmDialog
      isOpen={confirmDelete}
      onClose={() => setConfirmDelete(false)}
      onConfirm={() => {
        setConfirmDelete(false);
        void handleDelete();
      }}
      title={t('common.delete')}
      message={t('settings.deleteBearerKeyConfirm') || 'Delete this key?'}
      variant="danger"
    />
    </>
  );
};

export default BearerKeyRow;

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Key } from 'lucide-react';
import { Switch } from '@/components/ui/ToggleGroup';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { SimpleSelect } from '@/components/ui/SimpleSelect';
import BearerKeyRow from '@/components/settings/BearerKeyRow';
import { useToast } from '@/contexts/ToastContext';
import {
  filterBearerKeysByScopeFilter,
  getBearerKeyScopeFilterOptions,
  type BearerKeyScopeFilterValue,
} from '@/utils/bearerKeyScopeFilter';
import {
  BEARER_KEY_MAX_EXPIRES_IN_DAYS,
  BEARER_KEY_MIN_EXPIRES_IN_DAYS,
  validateExpiresInDaysInput,
} from '@/utils/bearerKeyExpiry';
import type { BearerKey, User } from '@/types';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface BearerKeysSectionProps {
  isAdmin: boolean;
  loading: boolean;
  expanded: boolean;
  onToggle: () => void;
  bearerKeys: BearerKey[];
  routingConfig: { enableBearerAuth: boolean };
  tempRoutingConfig: { bearerAuthHeaderName: string };
  onRoutingConfigChange: (
    key: 'enableBearerAuth' | 'bearerAuthHeaderName',
    value: boolean | string,
  ) => Promise<unknown> | unknown;
  onTempRoutingConfigChange: (key: 'bearerAuthHeaderName', value: string) => void;
  availableServers: { value: string; label: string }[];
  availableGroups: { value: string; label: string }[];
  groupSearchFn: (searchKey: string, page: number, pageSize: number) => Promise<{ items: { value: string; label: string }[]; total: number }>;
  createBearerKey: (payload: any) => Promise<unknown>;
  updateBearerKey: (id: string, payload: any) => Promise<unknown>;
  deleteBearerKey: (id: string) => Promise<unknown>;
  refreshBearerKeys: () => Promise<unknown>;
  users: User[];
}

const parseCommaSeparated = (value: string): string[] | undefined => {
  const parts = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return parts.length > 0 ? parts : undefined;
};

/** Bearer 密钥管理分区：开关/请求头配置 + 密钥列表（搜索/范围筛选/增删改）。 */
const BearerKeysSection: React.FC<BearerKeysSectionProps> = ({
  isAdmin,
  loading,
  expanded,
  onToggle,
  bearerKeys,
  routingConfig,
  tempRoutingConfig,
  onRoutingConfigChange,
  onTempRoutingConfigChange,
  availableServers,
  availableGroups,
  groupSearchFn,
  createBearerKey,
  updateBearerKey,
  deleteBearerKey,
  refreshBearerKeys,
  users,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [bearerKeyScopeFilter, setBearerKeyScopeFilter] = useState<BearerKeyScopeFilterValue>('all');
  const [bearerKeySearch, setBearerKeySearch] = useState('');
  const [showAddBearerKeyForm, setShowAddBearerKeyForm] = useState(false);
  const bearerKeyScopeFilterOptions = useMemo(
    () => getBearerKeyScopeFilterOptions(t, bearerKeys, users),
    [t, bearerKeys, users],
  );

  const filteredBearerKeys = useMemo(() => {
    let filtered = filterBearerKeysByScopeFilter(bearerKeys, bearerKeyScopeFilter);
    if (bearerKeySearch.trim()) {
      const query = bearerKeySearch.trim().toLowerCase();
      filtered = filtered.filter((key) =>
        key.name.toLowerCase().includes(query) ||
        key.token.toLowerCase().includes(query)
      );
    }
    return filtered;
  }, [bearerKeys, bearerKeyScopeFilter, bearerKeySearch]);

  useEffect(() => {
    if (!bearerKeyScopeFilterOptions.some((option) => option.value === bearerKeyScopeFilter)) {
      setBearerKeyScopeFilter('all');
    }
  }, [bearerKeyScopeFilter, bearerKeyScopeFilterOptions]);

  const [newBearerKey, setNewBearerKey] = useState<{
    name: string;
    enabled: boolean;
    accessType: 'all' | 'groups' | 'servers' | 'custom' | 'exclude';
    allowedGroups: string;
    allowedServers: string;
    excludedGroups: string;
    excludedServers: string;
  }>({
    name: '',
    enabled: true,
    accessType: 'all',
    allowedGroups: '',
    allowedServers: '',
    excludedGroups: '',
    excludedServers: '',
  });

  const [newSelectedGroups, setNewSelectedGroups] = useState<string[]>([]);
  // R46: in-flight guard — a double click on "Create Key" would otherwise
  // POST twice and mint two identical credentials.
  const [creatingKey, setCreatingKey] = useState(false);
  const [newSelectedServers, setNewSelectedServers] = useState<string[]>([]);
  const [newSelectedExcludedGroups, setNewSelectedExcludedGroups] = useState<string[]>([]);
  const [newSelectedExcludedServers, setNewSelectedExcludedServers] = useState<string[]>([]);
  // Origin #1580: create-form expiry preset. 'custom' reveals a day-count input.
  const [newExpiryPreset, setNewExpiryPreset] = useState<'none' | '7' | '30' | '90' | '365' | 'custom'>('none');
  const [newExpiryDaysInput, setNewExpiryDaysInput] = useState('30');

  // Reset selected arrays when accessType changes
  useEffect(() => {
    if (newBearerKey.accessType !== 'groups' && newBearerKey.accessType !== 'custom') {
      setNewSelectedGroups([]);
    }
    if (newBearerKey.accessType !== 'servers' && newBearerKey.accessType !== 'custom') {
      setNewSelectedServers([]);
    }
    // Symmetric exclude clearing: without this, selections made in exclude
    // mode silently reappear when the user switches away and back (review
    // finding). Clear them on any non-exclude mode.
    if (newBearerKey.accessType !== 'exclude') {
      setNewSelectedExcludedGroups([]);
      setNewSelectedExcludedServers([]);
    }
  }, [newBearerKey.accessType]);

  const handleCreateBearerKey = async () => {
    if (creatingKey) return;
    if (!newBearerKey.name) {
      showToast(t('settings.bearerKeyNameRequired') || 'Name is required', 'error');
      return;
    }

    if (newBearerKey.accessType === 'groups' && newSelectedGroups.length === 0) {
      showToast(t('settings.selectAtLeastOneGroup') || 'Please select at least one group', 'error');
      return;
    }
    if (newBearerKey.accessType === 'servers' && newSelectedServers.length === 0) {
      showToast(
        t('settings.selectAtLeastOneServer') || 'Please select at least one server',
        'error',
      );
      return;
    }
    if (
      newBearerKey.accessType === 'custom' &&
      newSelectedGroups.length === 0 &&
      newSelectedServers.length === 0
    ) {
      showToast(
        t('settings.selectAtLeastOneGroupOrServer') || 'Please select at least one group or server',
        'error',
      );
      return;
    }
    if (
      newBearerKey.accessType === 'exclude' &&
      newSelectedExcludedGroups.length === 0 &&
      newSelectedExcludedServers.length === 0
    ) {
      showToast(
        t('settings.selectAtLeastOneExcludedGroupOrServer') ||
          'Please select at least one group or server to exclude',
        'error',
      );
      return;
    }

    const expiryDays = (() => {
      if (newExpiryPreset === 'none') return undefined;
      if (newExpiryPreset !== 'custom') return Number(newExpiryPreset);
      const parsed = validateExpiresInDaysInput(newExpiryDaysInput);
      if (parsed === null || Number.isNaN(parsed)) {
        showToast(t('settings.bearerKeyInvalidExpiresInDays'), 'error');
        return Number.NaN;
      }
      return parsed;
    })();
    if (Number.isNaN(expiryDays)) return;

    setCreatingKey(true);
    try {
    const created = await createBearerKey({
      name: newBearerKey.name,
      enabled: newBearerKey.enabled,
      accessType: newBearerKey.accessType,
      ...(expiryDays !== undefined ? { expiresInDays: expiryDays } : {}),
      allowedGroups:
        (newBearerKey.accessType === 'groups' || newBearerKey.accessType === 'custom') &&
        newSelectedGroups.length > 0
          ? newSelectedGroups
          : undefined,
      allowedServers:
        (newBearerKey.accessType === 'servers' || newBearerKey.accessType === 'custom') &&
        newSelectedServers.length > 0
          ? newSelectedServers
          : undefined,
      excludedGroups:
        newBearerKey.accessType === 'exclude' && newSelectedExcludedGroups.length > 0
          ? newSelectedExcludedGroups
          : undefined,
      excludedServers:
        newBearerKey.accessType === 'exclude' && newSelectedExcludedServers.length > 0
          ? newSelectedExcludedServers
          : undefined,
    } as any);
    if (!created) return;
    // The new key now appears in the list (with a per-row copy button), so we
    // don't need a one-time token banner — close the add form so the "Add
    // bearer key" button reappears for the next key.
    setShowAddBearerKeyForm(false);

    setNewBearerKey({
      name: '',
      enabled: true,
      accessType: 'all',
      allowedGroups: '',
      allowedServers: '',
      excludedGroups: '',
      excludedServers: '',
    });
    setNewSelectedGroups([]);
    setNewSelectedServers([]);
    setNewSelectedExcludedGroups([]);
    setNewSelectedExcludedServers([]);
    setNewExpiryPreset('none');
    setNewExpiryDaysInput('30');
    await refreshBearerKeys();
    } finally {
      setCreatingKey(false);
    }
  };

  const handleSaveExistingBearerKey = async (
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
  ) => {
    // Propagate failure: BearerKeyRow only closes the editor on success —
    // swallowing here collapsed the row and silently discarded user input.
    const ok = await updateBearerKey(id, {
      name: payload.name,
      enabled: payload.enabled,
      accessType: payload.accessType,
      allowedGroups: parseCommaSeparated(payload.allowedGroups),
      allowedServers: parseCommaSeparated(payload.allowedServers),
      excludedGroups: parseCommaSeparated(payload.excludedGroups),
      excludedServers: parseCommaSeparated(payload.excludedServers),
      ...(payload.expiresInDays !== undefined ? { expiresInDays: payload.expiresInDays } : {}),
    } as any);
    if (ok === null) {
      throw new Error(t('errors.failedToUpdateBearerKey') || 'Failed to update bearer key');
    }
    await refreshBearerKeys();
  };

  const handleDeleteExistingBearerKey = async (id: string) => {
    await deleteBearerKey(id);
    await refreshBearerKeys();
  };

  return (
    <>
      {/* Bearer Keys Settings */}
        <div className="hub-card mb-6 overflow-visible">
          <div
            className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] rounded-t-[9px] py-3 px-5"
            onClick={() => onToggle()}
          >
            <div className="flex items-center gap-2.5">
              <Key size={15} className="text-[var(--hub-ink-2)]" />
              <h2 className="font-medium text-[var(--hub-ink)]">
                <SectionTitle text={t('settings.bearerKeysSectionTitle') || 'Bearer authentication keys'} />
              </h2>
            </div>
            <span className="text-[var(--hub-ink-3)]">
              {expanded ? '−' : '+'}
            </span>
          </div>

          {expanded && (
            <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
              {isAdmin && <>
              <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div>
                  <h3 className="font-medium text-gray-700">
                    {t('settings.enableBearerAuth') || 'Enable Bearer Authentication'}
                  </h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.enableBearerAuthDescription') ||
                      'Require bearer token authentication for MCP requests'}
                  </p>
                </div>
                <Switch
                  disabled={loading}
                  checked={routingConfig.enableBearerAuth}
                  onCheckedChange={(checked) =>
                    onRoutingConfigChange('enableBearerAuth', checked)
                  }
                />
              </div>
              </>}

              {isAdmin && <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.bearerAuthHeaderName')}
                  </h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.bearerAuthHeaderNameDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="text"
                    value={tempRoutingConfig.bearerAuthHeaderName}
                    onChange={(e) =>
                      onTempRoutingConfigChange('bearerAuthHeaderName', e.target.value)
                    }
                    placeholder={t('settings.bearerAuthHeaderNamePlaceholder')}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  <button
                    onClick={() =>
                      onRoutingConfigChange(
                        'bearerAuthHeaderName',
                        tempRoutingConfig.bearerAuthHeaderName,
                      )
                    }
                    disabled={loading}
                    className="hub-btn primary"
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>}

              <div className="flex flex-wrap justify-between items-center gap-3">
                <p className="text-sm text-gray-600">
                  {t('settings.bearerKeysSectionDescription') ||
                    'Manage multiple bearer authentication keys with different access scopes.'}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  {bearerKeys.length > 0 && (
                    <input
                      type="text"
                      placeholder={t('common.search') || 'Search...'}
                      value={bearerKeySearch}
                      onChange={(e) => setBearerKeySearch(e.target.value)}
                      className="block w-40 py-2 px-3 border border-gray-300 bg-white dark:bg-[var(--hub-item)] rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    />
                  )}
                  {bearerKeys.length > 0 && bearerKeyScopeFilterOptions.length > 1 && (
                    <div className="flex items-center gap-2">
                      <label className="text-sm text-gray-600 whitespace-nowrap">
                        {t('settings.bearerKeyScopeFilter') || 'Filter by scope'}
                      </label>
                      <SimpleSelect
                        className="w-full"
                        ariaLabel={t('settings.bearerKeyScopeFilter') || 'Filter by scope'}
                        value={bearerKeyScopeFilter}
                        onChange={(v) => setBearerKeyScopeFilter(v as BearerKeyScopeFilterValue)}
                        options={bearerKeyScopeFilterOptions}
                      />
                    </div>
                  )}
                  {!showAddBearerKeyForm && (
                    <button
                      type="button"
                      onClick={() => setShowAddBearerKeyForm(true)}
                      className="flex items-center text-blue-600 hover:text-blue-800 font-medium transition-colors duration-200"
                    >
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        className="h-5 w-5 mr-1"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                      >
                        <path
                          fillRule="evenodd"
                          d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z"
                          clipRule="evenodd"
                        />
                      </svg>
                      {t('settings.addBearerKey') || 'Add bearer key'}
                    </button>
                  )}
                </div>
              </div>

              {/* Existing keys */}
              {bearerKeys.length === 0 ? (
                <p className="text-sm text-gray-500">
                  {t('settings.noBearerKeys') || 'No bearer keys configured yet.'}
                </p>
              ) : (
                <div className="mt-2 overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 border border-gray-200 dark:border-gray-700 rounded-lg">
                    <thead className="bg-gray-50 dark:bg-[var(--hub-item)]">
                      <tr>
                        <th
                          scope="col"
                          className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('settings.bearerKeyName') || 'Name'}
                        </th>
                        <th
                          scope="col"
                          className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('settings.bearerKeyToken') || 'Token'}
                        </th>
                        <th
                          scope="col"
                          className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('settings.bearerKeyEnabled') || 'Status'}
                        </th>
                        <th
                          scope="col"
                          className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('settings.bearerKeyAccessType') || 'Access Scope'}
                        </th>
                        <th
                          scope="col"
                          className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('settings.bearerKeyExpiration') || 'Expiration'}
                        </th>
                        <th
                          scope="col"
                          className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('settings.bearerKeyLastUsed') || 'Last Used'}
                        </th>
                        <th
                          scope="col"
                          className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider"
                        >
                          {t('common.actions') || 'Actions'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white dark:bg-[var(--hub-item)] divide-y divide-gray-200 dark:divide-gray-700">
                      {filteredBearerKeys.map((key) => (
                        <BearerKeyRow
                          key={key.id}
                          keyData={key}
                          loading={loading}
                          availableServers={availableServers}
                          availableGroups={availableGroups}
                          groupSearchFn={groupSearchFn}
                          isAdmin={isAdmin}
                          onSave={handleSaveExistingBearerKey}
                          onDelete={handleDeleteExistingBearerKey}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* New key form */}
              {showAddBearerKeyForm && (
                <div className="mt-6 border-t border-gray-200 dark:border-gray-700 pt-6">
                  <div className="bg-gray-50 dark:bg-[var(--hub-item)] rounded-lg p-5 border border-gray-200 dark:border-gray-700">
                    <h3 className="font-medium text-gray-900 mb-4 flex items-center gap-2">
                      <span className="bg-blue-100 text-blue-600 p-1 rounded">
                        <svg
                          xmlns="http://www.w3.org/2000/svg"
                          className="h-4 w-4"
                          viewBox="0 0 20 20"
                          fill="currentColor"
                        >
                          <path
                            fillRule="evenodd"
                            d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z"
                            clipRule="evenodd"
                          />
                        </svg>
                      </span>
                      {t('settings.addBearerKey') || 'Add bearer key'}
                    </h3>

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 mb-4">
                      <div className="md:col-span-4">
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          {t('settings.bearerKeyName') || 'Name'}
                        </label>
                        <input
                          type="text"
                          className="block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input transition-shadow duration-200"
                          placeholder={t('settings.bearerKeyNamePlaceholder')}
                          value={newBearerKey.name}
                          onChange={(e) =>
                            setNewBearerKey((prev) => ({ ...prev, name: e.target.value }))
                          }
                          disabled={loading}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-end gap-4 mb-2">
                      <div className="w-40">
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          {t('settings.bearerKeyEnabled') || 'Status'}
                        </label>
                        <div className="flex items-center h-[38px] px-3 bg-white dark:bg-[var(--hub-item)] border border-gray-300 rounded-md">
                          <span
                            className={`text-sm mr-3 ${newBearerKey.enabled ? 'text-green-600 font-medium' : 'text-gray-500'}`}
                          >
                            {newBearerKey.enabled
                              ? t('common.active') || 'Active'
                              : t('common.inactive') || 'Inactive'}
                          </span>
                          <Switch
                            disabled={loading}
                            checked={newBearerKey.enabled}
                            onCheckedChange={(checked) =>
                              setNewBearerKey((prev) => ({ ...prev, enabled: checked }))
                            }
                          />
                        </div>
                      </div>

                      {isAdmin && (
                        <div className="w-48">
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          {t('settings.bearerKeyAccessType') || 'Access scope'}
                        </label>
                      <SimpleSelect
                        className="w-full"
                        ariaLabel={t('settings.bearerKeyAccessType') || 'Access scope'}
                        value={newBearerKey.accessType}
                        onChange={(v) =>
                          setNewBearerKey((prev) => ({
                            ...prev,
                            accessType: v as 'all' | 'groups' | 'servers' | 'custom' | 'exclude',
                          }))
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
                    </div>
                  )}

                      {isAdmin &&
                        newBearerKey.accessType !== 'all' &&
                        newBearerKey.accessType !== 'custom' &&
                        newBearerKey.accessType !== 'exclude' && (
                        <div className="flex-1 min-w-[200px]">
                          <label
                            className="block text-sm font-medium mb-1 text-gray-700"
                          >
                            {newBearerKey.accessType === 'groups'
                              ? t('settings.bearerKeyAllowedGroups') || 'Allowed groups'
                              : t('settings.bearerKeyAllowedServers') || 'Allowed servers'}
                          </label>
                          <MultiSelect
                            options={
                              newBearerKey.accessType === 'groups'
                                ? availableGroups
                                : availableServers
                            }
                            selected={
                              newBearerKey.accessType === 'groups'
                                ? newSelectedGroups
                                : newSelectedServers
                            }
                            onChange={
                              newBearerKey.accessType === 'groups'
                                ? setNewSelectedGroups
                                : setNewSelectedServers
                            }
                            placeholder={
                              newBearerKey.accessType === 'groups'
                                ? t('settings.selectGroups') || 'Select groups...'
                                : t('settings.selectServers') || 'Select servers...'
                            }
                            disabled={loading}
                          />
                        </div>
                      )}

                      {isAdmin && newBearerKey.accessType === 'custom' && (
                        <>
                          <div className="flex-1 min-w-[200px]">
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              {t('settings.bearerKeyAllowedGroups') || 'Allowed groups'}
                            </label>
                            <MultiSelect
                              options={availableGroups}
                              selected={newSelectedGroups}
                              onChange={setNewSelectedGroups}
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
                              selected={newSelectedServers}
                              onChange={setNewSelectedServers}
                              placeholder={t('settings.selectServers') || 'Select servers...'}
                              disabled={loading}
                            />
                          </div>
                        </>
                      )}

                      {isAdmin && newBearerKey.accessType === 'exclude' && (
                        <>
                          <div className="flex-1 min-w-[200px]">
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              {t('settings.bearerKeyExcludedGroups') || 'Excluded groups'}
                            </label>
                            <MultiSelect
                              options={availableGroups}
                              selected={newSelectedExcludedGroups}
                              onChange={setNewSelectedExcludedGroups}
                              placeholder={t('settings.selectGroups') || 'Select groups...'}
                              disabled={loading}
                              searchFn={groupSearchFn}
                            />
                          </div>
                          <div className="flex-1 min-w-[200px]">
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              {t('settings.bearerKeyExcludedServers') || 'Excluded servers'}
                            </label>
                            <MultiSelect
                              options={availableServers}
                              selected={newSelectedExcludedServers}
                              onChange={setNewSelectedExcludedServers}
                              placeholder={t('settings.selectServers') || 'Select servers...'}
                              disabled={loading}
                            />
                          </div>
                        </>
                      )}

                      <div className="w-44">
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          {t('settings.bearerKeyExpiration')}
                        </label>
                        <SimpleSelect
                          className="w-full"
                          ariaLabel={t('settings.bearerKeyExpiration') || 'Expiration'}
                          value={newExpiryPreset}
                          onChange={(v) => setNewExpiryPreset(v as typeof newExpiryPreset)}
                          disabled={loading}
                          options={[
                            { value: 'none', label: t('settings.bearerKeyExpirationNever') || 'Never expires' },
                            { value: '7', label: t('settings.bearerKeyExpirationDays', { count: 7 }) },
                            { value: '30', label: t('settings.bearerKeyExpirationDays', { count: 30 }) },
                            { value: '90', label: t('settings.bearerKeyExpirationDays', { count: 90 }) },
                            { value: '365', label: t('settings.bearerKeyExpirationDays', { count: 365 }) },
                            { value: 'custom', label: t('settings.bearerKeyExpirationCustom') || 'Custom…' },
                          ]}
                        />
                      </div>
                      {newExpiryPreset === 'custom' && (
                        <div className="w-32">
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            {t('settings.bearerKeyExpirationDaysLabel')}
                          </label>
                          <input
                            type="number"
                            min={BEARER_KEY_MIN_EXPIRES_IN_DAYS}
                            max={BEARER_KEY_MAX_EXPIRES_IN_DAYS}
                            step={1}
                            className="block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                            value={newExpiryDaysInput}
                            onChange={(e) => setNewExpiryDaysInput(e.target.value)}
                            disabled={loading}
                          />
                        </div>
                      )}

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowAddBearerKeyForm(false)}
                          className="px-4 py-2 bg-white dark:bg-[var(--hub-item)] border border-gray-300 text-gray-700 rounded-md text-sm font-medium hover:bg-gray-50 dark:hover:bg-[var(--hub-item-hover)] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 h-[38px]"
                        >
                          {t('common.cancel') || 'Cancel'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCreateBearerKey}
                          disabled={loading || creatingKey}
                          className="hub-btn primary"
                        >
                          {t('settings.addBearerKeyButton') || 'Create Key'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
    </>
  );
};

export default BearerKeysSection;

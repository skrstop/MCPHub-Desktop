import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ServerFormData } from '@/types';
import UserGroupSelection from '../UserGroupSelection';
import type { ServerType } from '../../utils/serverFormUi';
import {
  FORM_CONTROL_CLASS,
  SectionCard,
} from './FormPrimitives';

interface AccessSectionProps {
  formData: ServerFormData;
  setFormData: React.Dispatch<React.SetStateAction<ServerFormData>>;
  serverType: ServerType;
  isEdit: boolean;
  shareUserGroups: string[];
  shareCandidatesLoading: boolean;
  shareCandidatesError: boolean;
  selectableShareUsers: string[];
  filteredShareUsers: string[];
  selectedShareUsers: Set<string>;
  shareUserSearch: string;
  setShareUserSearch: React.Dispatch<React.SetStateAction<string>>;
  allFilteredShareUsersSelected: boolean;
  noFilteredShareUsersSelected: boolean;
  onToggleSharedUser: (username: string) => void;
  onSelectFilteredShareUsers: () => void;
  onDeselectFilteredShareUsers: () => void;
  onFieldMutated: () => void;
}

export const AccessSection: React.FC<AccessSectionProps> = ({
  formData,
  setFormData,
  serverType,
  isEdit,
  shareUserGroups,
  shareCandidatesLoading,
  shareCandidatesError,
  selectableShareUsers,
  filteredShareUsers,
  selectedShareUsers,
  shareUserSearch,
  setShareUserSearch,
  allFilteredShareUsersSelected,
  noFilteredShareUsersSelected,
  onToggleSharedUser,
  onSelectFilteredShareUsers,
  onDeselectFilteredShareUsers,
  onFieldMutated,
}) => {
  const { t } = useTranslation();
  const hasUserGroups =
    shareUserGroups.length > 0 || (formData.sharedWithUserGroups?.length ?? 0) > 0;

  return (
    <div className="space-y-4">
      <SectionCard
        title={t('server.visibility', 'Visibility')}
        description={t(
          'server.visibilityDescription',
          'Controls which non-admin users can discover and call this server. Admins always have access.',
        )}
      >
        <div>
          <select
            id="visibility"
            name="visibility"
            aria-label={t('server.visibility', 'Visibility')}
            value={formData.visibility || 'private'}
            onChange={(e) => {
              onFieldMutated();
              setFormData((prev) => ({
                ...prev,
                visibility: e.target.value as 'private' | 'group' | 'public',
              }));
            }}
            className={FORM_CONTROL_CLASS}
          >
            <option value="private">
              {t('server.visibilityPrivate', 'Private — only the owner and admins')}
            </option>
            <option value="group">
              {t('server.visibilityGroup', 'Shared — selected users only')}
            </option>
            <option value="public">
              {t('server.visibilityPublic', 'Public — every authenticated user')}
            </option>
          </select>
        </div>

        {formData.visibility === 'group' && (
          <div
            className="rounded-lg p-3.5 space-y-4"
            style={{
              border: '1px solid var(--hub-line)',
              background: 'var(--hub-bg-2)',
            }}
          >
            {!isEdit ? (
              <p className="text-xs text-[var(--hub-ink-2)]">
                {t('server.shareAfterCreate', 'Save the server before selecting users.')}
              </p>
            ) : (
              <>
                {hasUserGroups && (
                  <div className="pb-3 border-b border-[var(--hub-line-2)]">
                    <UserGroupSelection
                      options={shareUserGroups}
                      selected={formData.sharedWithUserGroups || []}
                      disabled={shareCandidatesLoading || shareCandidatesError}
                      onChange={(sharedWithUserGroups) => {
                        onFieldMutated();
                        setFormData((previous) => ({ ...previous, sharedWithUserGroups }));
                      }}
                    />
                  </div>
                )}

                <div>
                  <div className="text-[13px] font-medium text-[var(--hub-ink)]">
                    {t('server.shareWithUsers', 'Share with users')}
                  </div>
                  <p className="text-xs text-[var(--hub-ink-3)] mt-0.5 mb-3">
                    {t(
                      'server.shareWithUsersDescription',
                      'Selected users can discover and call this server, but cannot manage its configuration.',
                    )}
                  </p>

                  {shareCandidatesLoading && (
                    <p className="text-xs text-[var(--hub-ink-3)]">
                      {t('server.shareCandidatesLoading', 'Loading users...')}
                    </p>
                  )}
                  {shareCandidatesError && (
                    <p className="text-xs text-[var(--hub-err)]">
                      {t('server.shareCandidatesError', 'Failed to load users.')}
                    </p>
                  )}
                  {!shareCandidatesLoading &&
                    !shareCandidatesError &&
                    selectableShareUsers.length === 0 && (
                      <p className="text-xs text-[var(--hub-ink-3)]">
                        {t('server.noShareCandidates', 'No other users are available.')}
                      </p>
                    )}

                  {selectableShareUsers.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id="share-user-search"
                          type="search"
                          aria-label={t('server.shareUserSearchLabel', 'Search users')}
                          value={shareUserSearch}
                          onChange={(event) => setShareUserSearch(event.target.value)}
                          placeholder={t(
                            'server.shareUserSearchPlaceholder',
                            'Search usernames...',
                          )}
                          className={`${FORM_CONTROL_CLASS} flex-1 min-w-[180px]`}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            onFieldMutated();
                            onSelectFilteredShareUsers();
                          }}
                          disabled={allFilteredShareUsersSelected}
                          className="hub-btn sm"
                        >
                          {t('server.selectAllShareUsers', 'Select all')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onFieldMutated();
                            onDeselectFilteredShareUsers();
                          }}
                          disabled={noFilteredShareUsersSelected}
                          className="hub-btn sm"
                        >
                          {t('server.deselectAllShareUsers', 'Deselect all')}
                        </button>
                      </div>

                      {filteredShareUsers.length === 0 ? (
                        <p className="text-xs text-[var(--hub-ink-3)]">
                          {t('server.noMatchingShareUsers', 'No users match your search.')}
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-0.5">
                          {filteredShareUsers.map((username) => (
                            <label
                              key={username}
                              className="flex items-center gap-2 rounded-md px-3 py-2 text-xs text-[var(--hub-ink)] cursor-pointer transition-colors"
                              style={{
                                border: '1px solid var(--hub-line)',
                                background: 'var(--hub-surface)',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedShareUsers.has(username)}
                                onChange={() => {
                                  onFieldMutated();
                                  onToggleSharedUser(username);
                                }}
                              />
                              <span className="truncate">{username}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </SectionCard>
    </div>
  );
};

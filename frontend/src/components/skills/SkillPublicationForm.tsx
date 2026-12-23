import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import VisibilityLabel from '@/components/ui/VisibilityLabel';
import { Select } from '@/components/ui/Select';
import UserGroupSelection from '@/components/UserGroupSelection';
import type { Group, Skill } from '@/types';
import { getSkillShareCandidates } from '@/services/skillService';
import { getSmartRoutingPath } from '@/utils/runtime';
import {
  buildSkillPublicationUpdate,
  normalizeGroupIds,
  skillDeliveryLabels,
  skillPublicationStatus,
  skillPublicationTone,
  type SkillVisibility,
} from '@/utils/skillPublication';
import type { SkillPublicationUpdate } from '@/services/skillService';

type Draft = {
  global: boolean;
  groupIds: string[];
  visibility: SkillVisibility;
  sharedWithUsers: string[];
  sharedWithUserGroups: string[];
};

const sameStringSet = (a: string[], b: string[]) => {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
};

interface SkillPublicationFormProps {
  skill: Skill;
  groups: Group[];
  groupsLoading: boolean;
  groupsError: string | null;
  globalRoute: boolean;
  isAdmin: boolean;
  currentUsername?: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (publication: SkillPublicationUpdate) => Promise<boolean>;
}

/**
 * 技能发布范围 + 可见性表单（上游 SkillPublicationForm 全量镜像）：
 * 状态徽标 / 可见性（private|group|public）/ 组共享候选勾选 /
 * 发布目标（全局端点 + 分组路由、投递方式标签）/ 暂停恢复。
 */
export default function SkillPublicationForm({
  skill,
  groups,
  groupsLoading,
  groupsError,
  globalRoute,
  isAdmin,
  currentUsername,
  busy,
  error,
  onClose,
  onSave,
}: SkillPublicationFormProps) {
  const { t } = useTranslation();
  const mutableGroups = useMemo(
    () => (isAdmin ? groups : groups.filter((group) => group.owner === currentUsername)),
    [groups, isAdmin, currentUsername],
  );
  const mutableGroupIds = useMemo(
    () => new Set(mutableGroups.map((group) => group.id)),
    [mutableGroups],
  );
  const savedDraft: Draft = useMemo(
    () => ({
      global: skill.global ?? false,
      // 归一化 id/name 双形态关联（后端两种形态都收）：name 形态的可管理
      // 关联必须保留，否则任何一次保存都会把它们静默解绑。
      groupIds: normalizeGroupIds(skill.groupIds, groups).filter((id) =>
        mutableGroupIds.has(id),
      ),
      visibility: skill.visibility ?? 'private',
      sharedWithUsers: skill.sharedWithUsers ?? [],
      sharedWithUserGroups: skill.sharedWithUserGroups ?? [],
    }),
    [skill, groups, mutableGroupIds],
  );
  const [draft, setDraft] = useState<Draft | null>(null);
  const scope = draft ?? savedDraft;

  const [shareUsers, setShareUsers] = useState<string[]>([]);
  const [shareUserGroups, setShareUserGroups] = useState<string[]>([]);
  const [shareSearch, setShareSearch] = useState('');
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState(false);

  useEffect(() => {
    if (scope.visibility !== 'group') return;
    let cancelled = false;
    setShareLoading(true);
    setShareError(false);
    getSkillShareCandidates(skill.id)
      .then(({ users, userGroups }) => {
        if (cancelled) return;
        setShareUsers(users);
        setShareUserGroups(userGroups);
      })
      .catch(() => {
        if (!cancelled) setShareError(true);
      })
      .finally(() => {
        if (!cancelled) setShareLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [skill.id, scope.visibility]);

  const status = skillPublicationStatus(skill, groups);
  const effectiveGroupIds = [
    ...new Set([
      ...scope.groupIds,
      ...normalizeGroupIds(skill.groupIds, groups).filter((id) => !mutableGroupIds.has(id)),
    ]),
  ];
  const next = skillPublicationStatus(
    { global: isAdmin ? scope.global : skill.global, groupIds: effectiveGroupIds, enabled: true },
    groups,
  );
  const scopeDirty =
    (isAdmin && scope.global !== savedDraft.global) ||
    !sameStringSet(scope.groupIds, savedDraft.groupIds);
  const accessDirty =
    scope.visibility !== savedDraft.visibility ||
    (scope.visibility === 'group' &&
      (!sameStringSet(scope.sharedWithUsers, savedDraft.sharedWithUsers) ||
        !sameStringSet(scope.sharedWithUserGroups, savedDraft.sharedWithUserGroups)));
  const dirty = scopeDirty || accessDirty;
  const disabled = busy || groupsLoading || !!groupsError;

  const savedIds = new Set(savedDraft.groupIds);
  const currentIds = new Set(scope.groupIds);
  const changeLabel = (selected: boolean, saved: boolean) =>
    selected === saved ? null : t(selected ? 'skills.targetAdded' : 'skills.targetRemoved');
  const added =
    scope.groupIds.filter((id) => !savedIds.has(id)).length +
    Number(isAdmin && scope.global && !savedDraft.global);
  const removed =
    savedDraft.groupIds.filter((id) => !currentIds.has(id)).length +
    Number(isAdmin && !scope.global && savedDraft.global);

  const selectedUsers = new Set(scope.sharedWithUsers);
  const candidates = [...new Set([...shareUsers, ...scope.sharedWithUsers])]
    .sort()
    .filter((username) => username.toLowerCase().includes(shareSearch.toLowerCase()));
  const allCandidatesSelected =
    candidates.length > 0 && candidates.every((username) => selectedUsers.has(username));
  const noCandidatesSelected =
    candidates.length === 0 || candidates.every((username) => !selectedUsers.has(username));

  const patchDraft = (patch: Partial<Draft>) => setDraft({ ...scope, ...patch });

  const toggleSharedUser = (username: string) => {
    const nextSelected = new Set(scope.sharedWithUsers);
    if (nextSelected.has(username)) nextSelected.delete(username);
    else nextSelected.add(username);
    patchDraft({ sharedWithUsers: Array.from(nextSelected) });
  };

  const save = async (enabled: boolean, destination: Draft, preserveEnabled = false) => {
    const payload = buildSkillPublicationUpdate({
      // 关联 id/name 双形态归一化后再算「保留的不可管理关联」，否则 name
      // 形态会被误判为不可管理关联。
      skill: { ...skill, groupIds: normalizeGroupIds(skill.groupIds, groups) },
      destination,
      mutableGroupIds,
      isAdmin,
      enabled,
      preserveEnabled,
    });
    if (await onSave(payload)) {
      setDraft(null);
    }
  };

  return (
    <form
      className="min-w-0 space-y-4 text-sm"
      aria-labelledby="skill-publication-title"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && dirty) {
          const nextEnabled = scopeDirty ? (skill.enabled ?? true) || !status.configured : skill.enabled ?? true;
          void save(nextEnabled, scope, !scopeDirty);
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold" id="skill-publication-title">
          {t('skills.publication')}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`hub-status ${groupsLoading ? 'muted' : skillPublicationTone(status.label)}`}
            role="status"
          >
            {groupsLoading
              ? t('common.loading')
              : t(status.label, {
                  count: status.label === 'skills.paused' ? status.configured : status.available,
                })}
          </span>
        </div>
      </div>

      <fieldset disabled={disabled} className="min-w-0 space-y-3">
        <legend className="hub-sect">{t('server.visibility')}</legend>
        <div>
          <label htmlFor="skill-visibility" className="sr-only">
            {t('server.visibility')}
          </label>
          <Select
            id="skill-visibility"
            className="w-full"
            value={scope.visibility}
            onChange={(nextValue) =>
              patchDraft({ visibility: nextValue as SkillVisibility })
            }
            options={[
              { value: 'private', label: t('server.visibilityPrivate') },
              { value: 'group', label: t('server.visibilityGroup') },
              { value: 'public', label: t('server.visibilityPublic') },
            ]}
          />
          <p className="hub-sub mt-1">{t('skills.visibilityDescription')}</p>
        </div>

        {scope.visibility === 'group' && (
          <div className="rounded border border-[var(--hub-line)] p-3">
            <UserGroupSelection
              options={shareUserGroups}
              selected={scope.sharedWithUserGroups}
              disabled={disabled || shareLoading || shareError}
              onChange={(sharedWithUserGroups) => patchDraft({ sharedWithUserGroups })}
            />
            <div className="text-sm font-medium text-[var(--hub-ink-2)]">
              {t('server.shareWithUsers')}
            </div>
            <p className="mt-1 mb-3 text-xs text-[var(--hub-ink-3)]">
              {t('skills.shareWithUsersDescription')}
            </p>
            {shareLoading && (
              <p className="text-sm text-[var(--hub-ink-3)]">
                {t('server.shareCandidatesLoading')}
              </p>
            )}
            {shareError && (
              <p role="alert" className="text-sm text-[var(--hub-err)]">
                {t('server.shareCandidatesError')}
              </p>
            )}
            {!shareLoading && !shareError && candidates.length === 0 && (
              <p className="text-sm text-[var(--hub-ink-3)]">
                {shareSearch ? t('server.noMatchingShareUsers') : t('server.noShareCandidates')}
              </p>
            )}
            {candidates.length > 0 && (
              <>
                <div className="mb-3 space-y-2">
                  <label
                    htmlFor="skill-share-search"
                    className="block text-xs font-medium text-[var(--hub-ink-2)]"
                  >
                    {t('server.shareUserSearchLabel')}
                  </label>
                  <input
                    id="skill-share-search"
                    type="search"
                    value={shareSearch}
                    onChange={(event) => setShareSearch(event.target.value)}
                    placeholder={t('server.shareUserSearchPlaceholder')}
                    className="hub-input w-full text-sm"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        patchDraft({
                          sharedWithUsers: [...new Set([...scope.sharedWithUsers, ...candidates])],
                        })
                      }
                      disabled={allCandidatesSelected}
                      className="hub-btn text-sm"
                    >
                      {t('server.selectAllShareUsers')}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patchDraft({
                          sharedWithUsers: scope.sharedWithUsers.filter(
                            (name) => !candidates.includes(name),
                          ),
                        })
                      }
                      disabled={noCandidatesSelected}
                      className="hub-btn text-sm"
                    >
                      {t('server.deselectAllShareUsers')}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {candidates.map((username) => (
                    <label
                      key={username}
                      className="flex items-center gap-2 rounded border border-[var(--hub-line)] px-3 py-2 text-sm text-[var(--hub-ink-2)]"
                    >
                      <input
                        type="checkbox"
                        checked={selectedUsers.has(username)}
                        onChange={() => toggleSharedUser(username)}
                      />
                      <span>{username}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0">
        <legend className="hub-sect">{t('skills.publishTo')}</legend>
        {/* #1688① 发布即授权：常驻提示 + 私有发布黄条警示（保存前可见） */}
        <p className="hub-sub mt-1">{t('skills.publishGrantHint')}</p>
        {scope.visibility !== 'public'
          && (added > 0 || (draft !== null && scope.groupIds.length > 0)) && (
          <p role="alert" className="mt-2 rounded border border-amber-400 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t('skills.publishGrantWarning')}
          </p>
        )}
        <div className="divide-y divide-[var(--hub-line-2)] [&_input]:accent-[var(--hub-ink-2)]">
          {isAdmin && (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
              <input
                type="checkbox"
                name="global"
                checked={scope.global}
                onChange={(event) => patchDraft({ global: event.target.checked })}
              />
              <span className="min-w-0 grow">
                <span className="block font-medium">{t('skills.global')}</span>
                <code className="hub-sub">
                  {globalRoute ? '/mcp' : `/mcp/${getSmartRoutingPath()}`}
                </code>
                {scope.global !== savedDraft.global && (
                  <span className="hub-sub block">
                    {changeLabel(scope.global, savedDraft.global)}
                  </span>
                )}
              </span>
              <span className="flex max-w-[55%] shrink-0 flex-col items-end gap-1 text-right">
                <span className="hub-tag whitespace-normal!">{t(skillDeliveryLabels.native)}</span>
                {!globalRoute && <span className="hub-sub">{t('skills.globalRouteDisabled')}</span>}
              </span>
            </label>
          )}
          {!isAdmin && mutableGroups.length === 0 && (
            <p className="hub-sub py-2">{t('skills.noMutableGroups')}</p>
          )}
          {mutableGroups.map((group) => (
            <label key={group.id} className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
              <input
                type="checkbox"
                name="group"
                value={group.id}
                checked={currentIds.has(group.id)}
                onChange={(event) =>
                  patchDraft({
                    groupIds: event.target.checked
                      ? [...scope.groupIds, group.id]
                      : scope.groupIds.filter((id) => id !== group.id),
                  })
                }
              />
              <span className="min-w-0 grow break-words">
                <span className="block font-medium">{group.name}</span>
                <code className="hub-sub">/mcp/{group.name}</code>
                {currentIds.has(group.id) !== savedIds.has(group.id) && (
                  <span className="hub-sub block">
                    {changeLabel(currentIds.has(group.id), savedIds.has(group.id))}
                  </span>
                )}
              </span>
              <span className="flex max-w-[55%] shrink-0 flex-col items-end gap-1 text-right">
                <span className="hub-tag whitespace-normal!">
                  {t(skillDeliveryLabels[(group.skillsDelivery as keyof typeof skillDeliveryLabels) ?? 'native'])}
                </span>
                {group.visibility && (
                  <VisibilityLabel visibility={group.visibility} className="hub-sub" />
                )}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {groupsError && (
        <p role="alert" className="text-[var(--hub-err)]">
          {groupsError}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[var(--hub-err)]">
          {error}
        </p>
      )}
      {scopeDirty && (
        <p className="hub-sub" aria-live="polite">
          {t('skills.scopeChanges', { added, removed })}{' '}
          {!next.configured
            ? t('skills.unpublishOnSave')
            : skill.enabled === false && status.configured
              ? t('skills.pauseRetained')
              : t('skills.endpointsOnSave', { count: next.available })}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {dirty && (
          <button type="button" className="hub-btn" disabled={busy} onClick={() => setDraft(null)}>
            {t('common.cancel')}
          </button>
        )}
        {!dirty && status.configured > 0 && (
          <button
            type="button"
            className="hub-btn"
            disabled={disabled || (skill.enabled === false && !status.available)}
            onClick={() => void save(!(skill.enabled === false), savedDraft)}
          >
            {t(skill.enabled === false ? 'skills.resumePublication' : 'skills.pausePublication')}
          </button>
        )}
        <button type="submit" className="hub-btn primary" disabled={disabled || !dirty}>
          {busy
            ? t('common.saving')
            : !scopeDirty && accessDirty
              ? t('common.save')
              : t(status.configured ? 'skills.saveScope' : 'skills.publishSkill')}
        </button>
      </div>
    </form>
  );
}

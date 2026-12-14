import { useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, GroupFormData, Server, IGroupServerConfig, Skill } from '@/types';
import { useGroupData } from '@/hooks/useGroupData';
import { useServerData } from '@/hooks/useServerData';
import { useCostData } from '@/hooks/useCostData';
import { useSkillData } from '@/hooks/useSkillData';
import { updateGroupSkills } from '@/services/groupService';
import { ServerToolConfig } from './ServerToolConfig';

interface EditGroupFormProps {
  group: Group;
  onEdit: () => void;
  onCancel: () => void;
}

// Drop legacy members whose every capability selection is empty — the panel
// would render them as phantom entries and the card as "0 tools".
function sanitizeGroupMembers(
  servers: NonNullable<Group['servers']>,
): NonNullable<Group['servers']> {
  return servers.filter(
    (s) =>
      typeof s === 'string' ||
      ['tools', 'prompts', 'resources'].some((k) => {
        const sel = (s as IGroupServerConfig)[k as keyof IGroupServerConfig];
        return sel === 'all' || (Array.isArray(sel) && sel.length > 0);
      }),
  ) as NonNullable<Group['servers']>;
}

const DELIVERY_MODES = ['native', 'tools', 'both', 'off'] as const;
type DeliveryMode = (typeof DELIVERY_MODES)[number];

/// 自定义下拉：每项两行（标题 + 小字描述），选中项的小字显示在 select 下方。
function DeliveryModeSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: DeliveryMode) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const label = (m: DeliveryMode) =>
    t(`groups.skillsDelivery${m.charAt(0).toUpperCase()}${m.slice(1)}`);
  const desc = (m: DeliveryMode) => t(`groups.skillsDelivery${m.charAt(0).toUpperCase()}${m.slice(1)}Desc`);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        id="group-skills-delivery"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] focus:outline-none focus:border-[var(--hub-ink-2)]"
      >
        <span>{label(value as DeliveryMode)}</span>
        <svg
          className={`w-4 h-4 text-[var(--hub-ink-3)] transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <ul
          role="listbox"
          className="absolute z-20 mt-1 w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md shadow-lg overflow-hidden"
        >
          {DELIVERY_MODES.map((m) => (
            <li
              key={m}
              role="option"
              aria-selected={m === value}
              onClick={() => {
                onChange(m);
                setOpen(false);
              }}
              className={`px-3 py-2 cursor-pointer hover:bg-[var(--hub-bg-2)] ${
                m === value ? 'bg-[var(--hub-bg-2)]' : ''
              }`}
            >
              <div className="text-sm text-[var(--hub-ink)]">{label(m)}</div>
              <div className="text-xs text-[var(--hub-ink-3)] mt-0.5">{desc(m)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const EditGroupForm = ({ group, onEdit, onCancel }: EditGroupFormProps) => {
  const { t } = useTranslation();
  const { updateGroup } = useGroupData();
  const { allServers } = useServerData();
  const { serverCosts } = useCostData();
  const [availableServers, setAvailableServers] = useState<Server[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 上游 GroupSkillSelection 镜像：技能勾选（发布到本分组）。selection 记录
  // 与存量 linked 状态的差量；保存时对变更技能逐个调 update_skill_sharing。
  const { skills: allSkills, triggerRefresh: refreshSkills } = useSkillData();
  const [skillSelection, setSkillSelection] = useState<Record<string, boolean>>({});
  const [skillSearch, setSkillSearch] = useState('');
  const [skillSaveError, setSkillSaveError] = useState<string | null>(null);
  // group.skills 后端从未填充（Group 模型没有该字段）；关联状态从技能侧
  // skill.groupIds 反推（上游 GroupSkillSelection 同款语义，id||name 兼容）。
  const linkedSkillIds = useMemo(
    () =>
      new Set(
        allSkills
          .filter((s) => (s.groupIds ?? []).some((gid) => gid === group.id || gid === group.name))
          .map((s) => s.id),
      ),
    [allSkills, group.id, group.name],
  );
  const skillChanges = useMemo(() => {
    const add: string[] = [];
    const remove: string[] = [];
    for (const skill of allSkills) {
      const linked = linkedSkillIds.has(skill.id);
      const selected = skillSelection[skill.id] ?? linked;
      if (selected !== linked) (selected ? add : remove).push(skill.id);
    }
    return { add, remove };
  }, [allSkills, linkedSkillIds, skillSelection]);
  const skillsChanged = skillChanges.add.length + skillChanges.remove.length > 0;

  // 上游 #1547 同款分段导航（分组表单镜像 #12）：基本/服务器/技能三页签。
  const [section, setSection] = useState<'general' | 'servers' | 'skills'>('general');
  const [formData, setFormData] = useState<GroupFormData>(() => ({
    name: group.name,
    description: group.description || '',
    instructions: group.instructions || '',
    servers: sanitizeGroupMembers(group.servers || []),
    visibility: group.visibility ?? 'private',
    sharedWithUsers: group.sharedWithUsers ?? [],
    sharedWithUserGroups: group.sharedWithUserGroups ?? [],
    skillsDelivery: group.skillsDelivery ?? 'native',
  }));

  useEffect(() => {
    // Filter available servers (enabled only)
    setAvailableServers(allServers);
  }, [allServers]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    setSkillSaveError(null);
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);

    try {
      if (!formData.name.trim()) {
        setError(t('groups.nameRequired'));
        setIsSubmitting(false);
        return;
      }

      const result = await updateGroup(group.id, {
        name: formData.name,
        description: formData.description,
        instructions: formData.instructions,
        // Drop members whose every capability selection is empty: a member
        // contributing nothing would otherwise linger on the group card as
        // "0 tools" (legacy data path; the panel already auto-removes these
        // on interaction).
        servers: sanitizeGroupMembers(
          formData.servers as NonNullable<Group['servers']>,
        ),
        visibility: formData.visibility,
        sharedWithUsers: formData.sharedWithUsers,
        sharedWithUserGroups: formData.sharedWithUserGroups,
        skillsDelivery: formData.skillsDelivery,
      });

      if (!result || !result.success) {
        setError(result?.message || t('groups.updateError'));
        setIsSubmitting(false);
        return;
      }

      // 上游 saveSkills 镜像（PATCH /groups/:id/skills）：一次性提交关联/
      // 取消——分组管理权限门（非 admin 也能关联可查看的技能，而非技能
      // 归属门）；失败保持弹窗打开并展示原因，不静默吞错。
      if (skillsChanged) {
        try {
          await updateGroupSkills(group.id, skillChanges.add, skillChanges.remove);
          // 关联变更写 skills.group_ids——共享技能库（GroupsPage chips /
          // 下次打开本表单的勾选态数据源）必须同步刷新。
          refreshSkills();
        } catch (err) {
          setSkillSaveError(err instanceof Error ? err.message : String(err));
          setIsSubmitting(false);
          return;
        }
      }

      onEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="hub-card shadow-lg max-w-3xl w-full h-[80vh] flex flex-col">
        <div className="p-6 flex-shrink-0">
          <h2 className="text-xl font-semibold text-[var(--hub-ink)] mb-4">{t('groups.edit')}</h2>

          {error && (
            <div className="mb-4 p-3 bg-red-100 text-red-700 rounded-md border border-[var(--hub-line)]">
              {error}
            </div>
          )}
          {/* 技能保存失败必须全局可见：Save 按钮跨页签共享，用户在技能页
              勾选后切到其他页签保存时，错误只渲染在技能页会完全不可见。 */}
          {skillSaveError && (
            <div className="mb-4 p-3 bg-red-100 text-red-700 rounded-md border border-[var(--hub-line)]" role="alert">
              {skillSaveError}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto px-6">
            <div className="flex gap-1 mb-4 border-b border-[var(--hub-line-2)]" role="tablist">
              {([
                ['general', 'groups.tabGeneral'],
                ['servers', 'groups.tabServers'],
                ['skills', 'skills.title'],
              ] as const).map(([id, labelKey]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={section === id}
                  onClick={() => setSection(id)}
                  className="px-3 py-1.5 text-[13px] font-medium rounded-t-md transition-colors"
                  style={{
                    color: section === id ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                    borderBottom: section === id ? '2px solid var(--hub-accent)' : '2px solid transparent',
                    background: section === id ? 'var(--hub-surface-hover)' : 'transparent',
                  }}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
            <div className="space-y-4">
              {section === 'general' && (
              <>
              <div>
                <label className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2" htmlFor="name">
                  {t('groups.name')} *
                </label>
                <input
                  type="text"
                  id="name"
                  name="name"
                  value={formData.name}
                  onChange={handleChange}
                  className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] placeholder:text-[var(--hub-ink-3)] focus:outline-none focus:border-[var(--hub-ink-2)]"
                  placeholder={t('groups.namePlaceholder')}
                  required
                />
              </div>

              <div>
                <label
                  className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2"
                  htmlFor="group-visibility"
                >
                  {t('server.visibility')}
                </label>
                <select
                  id="group-visibility"
                  value={formData.visibility ?? 'private'}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      visibility: e.target.value as 'private' | 'group' | 'public',
                    }))
                  }
                  className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] focus:outline-none focus:border-[var(--hub-ink-2)]"
                >
                  <option value="private">{t('server.visibilityPrivate')}</option>
                  <option value="group">{t('server.visibilityGroup')}</option>
                  <option value="public">{t('server.visibilityPublic')}</option>
                </select>
                <p className="mt-1 text-xs text-[var(--hub-ink-3)]">{t('server.visibilityHint')}</p>
              </div>

{formData.visibility === 'group' && (
                <>
                  <div>
                    <label
                      className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2"
                      htmlFor="group-shared-users"
                    >
                      {t('server.sharedUsers')}
                    </label>
                    <input
                      type="text"
                      id="group-shared-users"
                      value={(formData.sharedWithUsers ?? []).join(', ')}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          sharedWithUsers: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                        }))
                      }
                      className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] placeholder:text-[var(--hub-ink-3)] focus:outline-none focus:border-[var(--hub-ink-2)]"
                      placeholder={t('server.sharedUsersPlaceholder')}
                    />
                  </div>
                  <div>
                    <label
                      className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2"
                      htmlFor="group-shared-groups"
                    >
                      {t('server.sharedUserGroups')}
                    </label>
                    <input
                      type="text"
                      id="group-shared-groups"
                      value={(formData.sharedWithUserGroups ?? []).join(', ')}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          sharedWithUserGroups: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                        }))
                      }
                      className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] placeholder:text-[var(--hub-ink-3)] focus:outline-none focus:border-[var(--hub-ink-2)]"
                      placeholder={t('server.sharedUserGroupsPlaceholder')}
                    />
                  </div>
                </>
              )}
              <div>
                <label
                  className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2"
                  htmlFor="instructions"
                >
                  {t('groups.instructions')}
                </label>
                <textarea
                  id="instructions"
                  name="instructions"
                  value={formData.instructions}
                  onChange={handleChange}
                  rows={3}
                  className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] placeholder:text-[var(--hub-ink-3)] focus:outline-none focus:border-[var(--hub-ink-2)]"
                  placeholder={t('groups.instructionsPlaceholder')}
                />
                <p className="text-xs text-[var(--hub-ink-3)] mt-1">{t('groups.instructionsHelp')}</p>
              </div>

              </>
              )}

              {section === 'skills' && (
              <>
              <div>
                <label
                  className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2"
                  htmlFor="group-skills-delivery"
                >
                  {t('groups.skillsDelivery')}
                </label>
                <DeliveryModeSelect
                  value={formData.skillsDelivery ?? 'native'}
                  onChange={(v) =>
                    setFormData((prev) => ({ ...prev, skillsDelivery: v }))
                  }
                />
                <p className="mt-1 text-xs text-[var(--hub-ink-3)] italic">
                  {t(
                    formData.skillsDelivery === 'tools'
                      ? 'groups.skillsDeliveryToolsDesc'
                      : formData.skillsDelivery === 'both'
                        ? 'groups.skillsDeliveryBothDesc'
                        : formData.skillsDelivery === 'off'
                          ? 'groups.skillsDeliveryOffDesc'
                          : 'groups.skillsDeliveryNativeDesc',
                  )}
                </p>
              </div>

              {/* 上游 GroupSkillSelection 镜像：勾选发布到本分组的技能 */}
              <div>
                <label className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2">
                  {t('groups.skillSelection')}
                </label>
                {allSkills.length > 0 ? (
                  <>
                    <input
                      type="search"
                      className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] focus:outline-none focus:border-[var(--hub-ink-2)] mb-2"
                      placeholder={t('skills.searchInstalled')}
                      value={skillSearch}
                      onChange={(e) => setSkillSearch(e.target.value)}
                    />
                    <div className="max-h-56 overflow-y-auto border border-[var(--hub-line)] rounded-md divide-y divide-[var(--hub-line-2)]">
                      {allSkills
                        .filter((s) => {
                          const q = skillSearch.trim().toLowerCase();
                          return (
                            !q ||
                            (s.name ?? '').toLowerCase().includes(q) ||
                            (s.description ?? '').toLowerCase().includes(q)
                          );
                        })
                        .sort((a, b) => {
                          const la = linkedSkillIds.has(a.id) ? 0 : 1;
                          const lb = linkedSkillIds.has(b.id) ? 0 : 1;
                          return la - lb || (a.name ?? '').localeCompare(b.name ?? '');
                        })
                        .map((skill) => {
                          const linked = linkedSkillIds.has(skill.id);
                          const checked = skillSelection[skill.id] ?? linked;
                          return (
                            <label
                              key={skill.id}
                              className="flex items-center gap-2 px-3 py-2 text-[13px] cursor-pointer hover:bg-[var(--hub-surface-hover)]"
                              style={{ color: 'var(--hub-ink-2)' }}
                            >
                              <input
                                type="checkbox"
                                className="hub-checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSkillSelection((prev) => ({
                                    ...prev,
                                    [skill.id]: e.target.checked,
                                  }))
                                }
                              />
                              <span className="truncate">{skill.name ?? skill.dirName}</span>
                            </label>
                          );
                        })}
                    </div>
                    {skillSaveError && (
                      <p className="mt-1 text-xs" style={{ color: 'var(--hub-err)' }} role="alert">
                        {skillSaveError}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-[var(--hub-ink-3)]">{t('skills.empty')}</p>
                )}
              </div>
              </>
              )}
              {section === 'servers' && (
              <div>
                <label className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2">
                  {t('groups.configureCapabilities')}
                </label>
                <ServerToolConfig
                  servers={availableServers}
                  value={formData.servers as IGroupServerConfig[]}
                  onChange={(servers) => setFormData((prev) => ({ ...prev, servers }))}
                  className="border border-[var(--hub-line)] rounded-lg p-4 bg-[var(--hub-bg-2)]"
                  serverCosts={serverCosts}

                />
              </div>
              )}
            </div>
          </div>

          <div className="flex justify-end space-x-2 p-5 pt-3 border-t border-[var(--hub-line-2)] flex-shrink-0">
            <button
              type="button"
              onClick={onCancel}
              className="hub-btn"
              disabled={isSubmitting}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="hub-btn primary"
              disabled={isSubmitting}
            >
              {isSubmitting ? t('common.submitting') : t('common.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EditGroupForm;

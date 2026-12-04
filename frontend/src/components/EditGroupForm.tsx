import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, GroupFormData, Server, IGroupServerConfig } from '@/types';
import { useGroupData } from '@/hooks/useGroupData';
import { useServerData } from '@/hooks/useServerData';
import { useCostData } from '@/hooks/useCostData';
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

const EditGroupForm = ({ group, onEdit, onCancel }: EditGroupFormProps) => {
  const { t } = useTranslation();
  const { updateGroup } = useGroupData();
  const { allServers } = useServerData();
  const { serverCosts } = useCostData();
  const [availableServers, setAvailableServers] = useState<Server[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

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

      onEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="hub-card shadow-lg max-w-3xl w-full max-h-[90vh] flex flex-col">
        <div className="p-6 flex-shrink-0">
          <h2 className="text-xl font-semibold text-[var(--hub-ink)] mb-4">{t('groups.edit')}</h2>

          {error && (
            <div className="mb-4 p-3 bg-red-100 text-red-700 rounded-md border border-[var(--hub-line)]">
              {error}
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
              <div>
                <label
                  className="block text-[var(--hub-ink-2)] text-sm font-bold mb-2"
                  htmlFor="group-skills-delivery"
                >
                  {t('groups.skillsDelivery')}
                </label>
                <select
                  id="group-skills-delivery"
                  value={formData.skillsDelivery ?? 'native'}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      skillsDelivery: e.target.value,
                    }))
                  }
                  className="w-full border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md px-3 py-2 text-[var(--hub-ink)] focus:outline-none focus:border-[var(--hub-ink-2)]"
                >
                  <option value="native">{t('groups.skillsDeliveryNative')}</option>
                  <option value="tools">{t('groups.skillsDeliveryTools')}</option>
                  <option value="both">{t('groups.skillsDeliveryBoth')}</option>
                  <option value="off">{t('groups.skillsDeliveryOff')}</option>
                </select>
                <p className="mt-1 text-xs text-[var(--hub-ink-3)]">{t('groups.skillsDeliveryHint')}</p>
              </div>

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

import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Download, Upload, AlertCircle, X, RefreshCw } from 'lucide-react';
import { Group } from '@/types';
import { isTauri } from '@/utils/tauriClient';
import { useAuth } from '@/contexts/AuthContext';
import { canManageGroup, isNotFoundOrNoAccess } from '@/utils/serverPermissions';
import { useGroupData } from '@/hooks/useGroupData';
import { useServerData } from '@/hooks/useServerData';
import AddGroupForm from '@/components/AddGroupForm';
import EditGroupForm from '@/components/EditGroupForm';
import GroupCard from '@/components/GroupCard';
import GroupImportForm from '@/components/GroupImportForm';
import TemplateExportForm from '@/components/TemplateExportForm';
import TemplateImportForm from '@/components/TemplateImportForm';
import { useCostData } from '@/hooks/useCostData';
import { serverCostRevision } from '@/utils/costRevision';
import { useDomainAccess } from '@/utils/domainAccess';
import { conflictingPluginNames, marketplacePluginName } from '@/utils/marketplaceBase';
import { useSkillData } from '@/hooks/useSkillData';
import { useBuiltinPromptData } from '@/hooks/useBuiltinPromptData';
import { useBuiltinResourceData } from '@/hooks/useBuiltinResourceData';

const GroupsPage: React.FC = () => {
  const { t } = useTranslation();
  const {
    groups,
    loading: groupsLoading,
    error: groupError,
    setError: setGroupError,
    deleteGroup,
    triggerRefresh,
  } = useGroupData({ refreshOnMount: true });
  const { allServers } = useServerData({ refreshOnMount: true });
  // Memoized: see ServersPage — per-render re-serialization is O(full catalog).
  const costRevision = useMemo(
    () => JSON.stringify([groups, serverCostRevision(allServers)]),
    [groups, allServers],
  );
  const { groupCosts } = useCostData(costRevision);
  // T16.3：派生插件名冲突集合（冲突分组不提供市场入口）。
  const conflicts = useMemo(() => conflictingPluginNames(groups), [groups]);
  const { canWrite: canWriteGroups } = useDomainAccess('groups.manage');
  const { auth } = useAuth();
  // 分组卡片镜像（上游 GroupsPage）：技能按 groupIds 过滤后下发，
  // 内置 prompts/resources 目录原样下发（卡片内按归属过滤）。
  const { skills } = useSkillData();
  const { prompts } = useBuiltinPromptData();
  const { resources } = useBuiltinResourceData();

  const [editingGroup, setEditingGroup] = useState<Group | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showImportForm, setShowImportForm] = useState(false);
  const [showTemplateExport, setShowTemplateExport] = useState(false);
  const [showTemplateImport, setShowTemplateImport] = useState(false);

  // 顶部「刷新」按钮（同服务器页）。
  const [isRefreshing, setIsRefreshing] = useState(false);
  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    triggerRefresh();
    setTimeout(() => setIsRefreshing(false), 600);
  };

  const handleDeleteGroup = async (groupId: string) => {
    const result = await deleteGroup(groupId);
    if (!result || !result.success) {
      setGroupError(
        isNotFoundOrNoAccess(result?.message)
          ? t('groups.notFoundOrNoAccess')
          : result?.message || t('groups.deleteError'),
      );
    }
  };

  return (
    <div>
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="hub-h1">{t('pages.groups.title')}</h1>
          <p className="hub-sub">
            <span className="hub-num">{groups.length}</span> {t('common.countGroup', { count: groups.length })}
          </p>
        </div>
        <div className="flex gap-2">
          {canWriteGroups && (
            <button className="hub-btn" onClick={() => setShowImportForm(true)}>
              <Upload size={13} /> {t('groupImport.button')}
            </button>
          )}
          {/* R39: /templates/* is a stub in desktop mode — hide the buttons
              instead of letting users walk the whole flow into a failure. */}
          {!isTauri() && canWriteGroups && (
            <>
              <button className="hub-btn" onClick={() => setShowTemplateExport(true)}>
                <Download size={13} /> {t('template.exportButton')}
              </button>
              <button className="hub-btn" onClick={() => setShowTemplateImport(true)}>
                <Upload size={13} /> {t('template.importButton')}
              </button>
            </>
          )}
          {canWriteGroups && (
            <button className="hub-btn primary" onClick={() => setShowAddForm(true)}>
              <Plus size={13} /> {t('groups.add')}
            </button>
          )}
          <button className="hub-btn" onClick={handleRefresh} disabled={isRefreshing} aria-label={t('common.refresh')}>
            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            {t('common.refresh')}
          </button>
        </div>
      </div>

      {groupError && (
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
            <span className="truncate text-[13px]">{groupError}</span>
          </div>
          <button className="hub-icon-btn sm" onClick={() => setGroupError(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {groupsLoading ? (
        <div className="hub-card p-6 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('app.loading')}
        </div>
      ) : groups.length === 0 ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('groups.noGroups')}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {groups.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              servers={allServers}
              onEdit={canWriteGroups && canManageGroup(group, auth.user) ? setEditingGroup : undefined}
              onDelete={canWriteGroups && canManageGroup(group, auth.user) ? handleDeleteGroup : undefined}
              cost={groupCosts.find((c) => c.id === group.id)}
              skills={skills.filter((skill) =>
                skill.groupIds?.some((gid) => gid === group.id || gid === group.name),
              )}
              prompts={prompts}
              resources={resources}
              pluginName={
                conflicts.has(marketplacePluginName(group)) ? '' : marketplacePluginName(group)
              }
            />
          ))}
          {canWriteGroups && (
          <button
            onClick={() => setShowAddForm(true)}
            className="flex items-center justify-center text-[var(--hub-ink-3)] hover:text-[var(--hub-ink-2)] transition-colors"
            style={{
              border: '1px dashed var(--hub-line)',
              borderRadius: 10,
              minHeight: 200,
              background: 'transparent',
              cursor: 'pointer',
            }}
          >
            <div className="text-center">
              <div
                className="grid place-items-center mx-auto mb-2"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  border: '1px solid var(--hub-line)',
                }}
              >
                <Plus size={16} />
              </div>
              <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--hub-ink-2)' }}>
                {t('groups.add')}
              </div>
              <div style={{ fontSize: 12, marginTop: 2 }}>{t('groups.addNew')}</div>
            </div>
          </button>
          )}
        </div>
      )}

      {showAddForm && (
        <AddGroupForm
          onAdd={() => {
            setShowAddForm(false);
            triggerRefresh();
          }}
          onCancel={() => setShowAddForm(false)}
        />
      )}

      {showImportForm && (
        <GroupImportForm
          onSuccess={() => {
            setShowImportForm(false);
            triggerRefresh();
          }}
          onCancel={() => setShowImportForm(false)}
        />
      )}

      {editingGroup && (
        <EditGroupForm
          group={editingGroup}
          onEdit={() => {
            setEditingGroup(null);
            triggerRefresh();
          }}
          onCancel={() => setEditingGroup(null)}
        />
      )}

      {showTemplateExport && (
        <TemplateExportForm groups={groups} onCancel={() => setShowTemplateExport(false)} />
      )}

      {showTemplateImport && (
        <TemplateImportForm
          onSuccess={() => {
            // #2038：仅刷新列表；关闭由表单自管（无失败/缺变量时自动关闭，
            // 有需关注项时保持打开供用户查看）。
            triggerRefresh();
          }}
          onCancel={() => setShowTemplateImport(false)}
        />
      )}

    </div>
  );
};

export default GroupsPage;

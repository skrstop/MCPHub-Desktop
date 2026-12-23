import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { apiGet, apiPost, apiPut } from '@/utils/fetchInterceptor';
import { useToast } from '@/contexts/ToastContext';
import {
  emitQueryCacheChange,
  onQueryCacheChange,
  type QueryCacheConfig,
} from '@/utils/queryCacheSync';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface DataCleanupConfig {
  appLogRetentionDays: number;
  activityLogRetentionDays: number;
  decisionHistoryRetentionDays: number;
  cleanupIntervalHours: number;
  mcpTaskRetentionMinutes: number;
}

interface OAuthLifetimeConfig {
  accessTokenLifetime: number;
  refreshTokenLifetime: number;
  authorizationCodeLifetime: number;
  dynamicRegistrationClientTtl: number;
}

interface CleanupResult {
  appLogDeleted: number;
  activityLogDeleted: number;
  decisionHistoryDeleted?: number;
  vacuumDone: boolean;
  sizeBefore: number;
  sizeAfter: number;
}

interface DataCleanupSectionProps {
  loading: boolean;
  expanded: boolean;
  onToggle: () => void;
}

const DEFAULTS: DataCleanupConfig = {
  appLogRetentionDays: 15,
  activityLogRetentionDays: 15,
  decisionHistoryRetentionDays: 15,
  cleanupIntervalHours: 6,
  mcpTaskRetentionMinutes: 5,
};

const OAUTH_DEFAULTS: OAuthLifetimeConfig = {
  accessTokenLifetime: 3600,
  refreshTokenLifetime: 1209600,
  authorizationCodeLifetime: 60,
  dynamicRegistrationClientTtl: 0,
};

const formatSize = (bytes: number) => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
};

/** 标题旁的最近清理时间：取 manual/periodic 里最新的一次（原先固定偏好
 *  manual，定时清理跑得再勤也被旧的手动时间盖住）；都没有 → 从未执行。 */
const formatLastCleanup = (
  runs: { periodic?: { finishedAt: string } | null; manual?: { finishedAt: string } | null } | null,
): string => {
  const candidates = [runs?.manual?.finishedAt, runs?.periodic?.finishedAt].filter(
    (v): v is string => !!v,
  );
  const latest = candidates
    .map((v) => ({ v, t: new Date(v).getTime() }))
    .filter((x) => !Number.isNaN(x.t))
    .sort((a, b) => a.t - b.t)
    .pop()?.v;
  if (!latest) return '-';
  const d = new Date(latest);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** 数据清理分区：日志/决策历史保留天数、清理间隔、RAG 历史留存 + 立即清理。 */
const DataCleanupSection: React.FC<DataCleanupSectionProps> = ({
  loading,
  expanded,
  onToggle,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [config, setConfig] = useState<DataCleanupConfig>(DEFAULTS);
  const [temp, setTemp] = useState<DataCleanupConfig>(DEFAULTS);
  // RAG 文档历史留存：与 RAG 设置页共用同一后端配置，此处为冗余入口。
  const [ragRetention, setRagRetention] = useState<number | null>(null);
  const [tempRagRetention, setTempRagRetention] = useState<number>(3);
  // 技能历史版本留存数：与技能页「技能设置」共用同一后端配置
  // （system-config.skillRevisionRetention），此处为冗余入口，数据联动。
  const [skillRetention, setSkillRetention] = useState<number | null>(null);
  const [tempSkillRetention, setTempSkillRetention] = useState<number>(5);
  // OAuth 令牌有效期/清理 TTL：与 OAuth 服务设置共用同一配置，此处为冗余入口。
  const [oauth, setOauth] = useState<OAuthLifetimeConfig>(OAUTH_DEFAULTS);
  const [tempOauth, setTempOauth] = useState<OAuthLifetimeConfig>(OAUTH_DEFAULTS);
  // 查询向量缓存 TTL：与【向量模型】卡共用同一配置（mv.queryEmbeddingCache），
  // 此处为冗余入口，仅在缓存开启时显示；两处经 queryCacheSync 实时联动。
  const [qCache, setQCache] = useState<QueryCacheConfig>({ enabled: false, ttlSecs: 300 });
  const [tempQCache, setTempQCache] = useState<QueryCacheConfig>({ enabled: false, ttlSecs: 300 });
  // /settings 拉取成功才允许把 mv.queryEmbeddingCache 写回——拉取失败时
  // 状态停在默认值，无条件写回会把已开启的查询缓存静默关掉。
  const [qCacheLoaded, setQCacheLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  // 最近一次清理执行时间（periodic=定时任务 / manual=手动「立即清理」）。
  const [lastCleanup, setLastCleanup] = useState<{
    periodic?: { finishedAt: string; summary?: string } | null;
    manual?: { finishedAt: string; summary?: string } | null;
  } | null>(null);

  const loadLastCleanup = () => {
    apiGet<{ success: boolean; data?: { periodic: { finishedAt: string } | null; manual: { finishedAt: string } | null } }>(
      '/logs/last-cleanup',
    )
      .then((data) => {
        if (data?.success && data.data) setLastCleanup(data.data);
      })
      .catch(() => {
        /* 显示为「从未执行」即可 */
      });
  };

  useEffect(() => {
    if (loading) return;
    loadLastCleanup();
  }, [loading]);

  // 联动：【向量模型】卡改动同一配置时同步本入口（反之亦然，双向）。
  useEffect(() => onQueryCacheChange((d) => {
    setQCache(d);
    setTempQCache(d);
  }), []);

  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    apiGet('/settings')
      .then((data) => {
        if (cancelled || !data?.success || !data.data?.systemConfig) return;
        const dc = data.data.systemConfig.dataCleanup || {};
        const next: DataCleanupConfig = {
          appLogRetentionDays: Number(dc.appLogRetentionDays) || DEFAULTS.appLogRetentionDays,
          activityLogRetentionDays:
            Number(dc.activityLogRetentionDays) || DEFAULTS.activityLogRetentionDays,
          decisionHistoryRetentionDays:
            Number(dc.decisionHistoryRetentionDays) || DEFAULTS.decisionHistoryRetentionDays,
          cleanupIntervalHours: Number(dc.cleanupIntervalHours) || DEFAULTS.cleanupIntervalHours,
          mcpTaskRetentionMinutes:
            Number(dc.mcpTaskRetentionMinutes) || DEFAULTS.mcpTaskRetentionMinutes,
        };
        setConfig(next);
        setTemp(next);
        const os = data.data.systemConfig.oauthServer || {};
        const o: OAuthLifetimeConfig = {
          accessTokenLifetime: Number(os.accessTokenLifetime) || OAUTH_DEFAULTS.accessTokenLifetime,
          refreshTokenLifetime:
            Number(os.refreshTokenLifetime) || OAUTH_DEFAULTS.refreshTokenLifetime,
          authorizationCodeLifetime:
            Number(os.authorizationCodeLifetime) || OAUTH_DEFAULTS.authorizationCodeLifetime,
          dynamicRegistrationClientTtl: Number(os.dynamicRegistration?.clientTtl) || 0,
        };
        setOauth(o);
        setTempOauth(o);
        const qc = data.data.systemConfig.mv?.queryEmbeddingCache || {};
        const q: QueryCacheConfig = {
          enabled: qc.enabled === true,
          ttlSecs: Number(qc.ttlSecs) > 0 ? Number(qc.ttlSecs) : 300,
        };
        setQCache(q);
        setTempQCache(q);
        setQCacheLoaded(true);
      })
      .catch(() => {});
    // RAG 留存数量存在独立的 rag settings 存储中，单独读取。
    apiGet('/rag/settings')
      .then((data) => {
        if (cancelled || !data?.success || !data.data) return;
        const r = Number(data.data.historyRetention) || 3;
        setRagRetention(r);
        setTempRagRetention(r);
      })
      .catch(() => {});
    // 技能历史版本留存数在 system-config 顶层（与技能页「技能设置」同源）。
    apiGet('/system-config')
      .then((data) => {
        if (cancelled || !data?.success || !data.data) return;
        const v = Number(data.data.skillRevisionRetention);
        const loaded = Number.isFinite(v) && v >= 1 ? v : 5;
        setSkillRetention(loaded);
        setTempSkillRetention(loaded);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [loading]);

  const save = async () => {
    setSaving(true);
    try {
      const patch: DataCleanupConfig = {
        appLogRetentionDays:
          Math.floor(Number(temp.appLogRetentionDays)) || DEFAULTS.appLogRetentionDays,
        activityLogRetentionDays:
          Math.floor(Number(temp.activityLogRetentionDays)) || DEFAULTS.activityLogRetentionDays,
        decisionHistoryRetentionDays:
          Math.floor(Number(temp.decisionHistoryRetentionDays)) ||
          DEFAULTS.decisionHistoryRetentionDays,
        cleanupIntervalHours:
          Math.floor(Number(temp.cleanupIntervalHours)) || DEFAULTS.cleanupIntervalHours,
        mcpTaskRetentionMinutes:
          Math.floor(Number(temp.mcpTaskRetentionMinutes)) || DEFAULTS.mcpTaskRetentionMinutes,
      };
      const result = await apiPut('/system-config', {
        dataCleanup: patch,
        // OAuth 有效期冗余项：与 OAuth 服务设置同一存储（deep-merge 合并）。
        oauthServer: {
          accessTokenLifetime: Math.floor(Number(tempOauth.accessTokenLifetime)) || OAUTH_DEFAULTS.accessTokenLifetime,
          refreshTokenLifetime:
            Math.floor(Number(tempOauth.refreshTokenLifetime)) || OAUTH_DEFAULTS.refreshTokenLifetime,
          authorizationCodeLifetime:
            Math.floor(Number(tempOauth.authorizationCodeLifetime)) ||
            OAUTH_DEFAULTS.authorizationCodeLifetime,
          dynamicRegistration: {
            clientTtl: Math.max(0, Math.floor(Number(tempOauth.dynamicRegistrationClientTtl) || 0)),
          },
        },
        // 查询向量缓存冗余项：与【向量模型】卡同一存储（deep-merge 合并，
        // enabled 保持不变），改后广播让另一入口实时联动。仅在配置成功
        // 加载后写回，防止拉取失败时用默认值覆盖真实配置。
        ...(qCacheLoaded && {
          mv: {
            queryEmbeddingCache: {
              enabled: tempQCache.enabled,
              ttlSecs: Math.min(3600, Math.max(10, Math.floor(Number(tempQCache.ttlSecs) || 300))),
            },
          },
        }),
      });
      if (!result.success) throw new Error(result.message || result.error);
      setConfig(patch);
      setTemp(patch);
      setOauth(tempOauth);
      const savedQCache: QueryCacheConfig = {
        enabled: tempQCache.enabled,
        ttlSecs: Math.min(3600, Math.max(10, Math.floor(Number(tempQCache.ttlSecs) || 300))),
      };
      setQCache(savedQCache);
      setTempQCache(savedQCache);
      emitQueryCacheChange(savedQCache);
      // RAG 留存有改动时，合并回 rag settings 全量保存（与 RAG 设置页同一通道）。
      if (ragRetention !== null && tempRagRetention !== ragRetention) {
        const current = await apiGet<{ success: boolean; data?: Record<string, unknown> }>(
          '/rag/settings',
        );
        const ragRes = await apiPut('/rag/settings', {
          ...(current?.data ?? {}),
          historyRetention: Math.max(1, Math.min(100, Math.floor(Number(tempRagRetention) || 3))),
        });
        if (!ragRes.success) throw new Error('rag settings save failed');
        setRagRetention(tempRagRetention);
      }
      // 技能留存数有改动时，写回 system-config（与技能页「技能设置」同一通道）。
      if (skillRetention !== null && tempSkillRetention !== skillRetention) {
        const scRes = await apiPut('/system-config', {
          skillRevisionRetention: Math.max(1, Math.min(100, Math.floor(Number(tempSkillRetention) || 5))),
        });
        if (!scRes.success) throw new Error('system-config save failed');
        setSkillRetention(tempSkillRetention);
      }
      showToast(t('settings.systemConfigUpdated'));
    } catch {
      showToast(t('settings.dataCleanup.saveFailed'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const cleanupNow = async () => {
    setCleaning(true);
    try {
      const result = await apiPost<{ success: boolean; data?: CleanupResult }>('/logs/cleanup');
      if (!result.success || !result.data) throw new Error('cleanup failed');
      const d = result.data;
      loadLastCleanup();
      showToast(
        t('settings.dataCleanup.cleanupDone', {
          appLog: d.appLogDeleted,
          activityLog: d.activityLogDeleted,
          decisionHistory: d.decisionHistoryDeleted ?? 0,
          sizeBefore: formatSize(d.sizeBefore),
          sizeAfter: formatSize(d.sizeAfter),
        }),
      );
    } catch {
      showToast(t('settings.dataCleanup.cleanupFailed'), 'error');
    } finally {
      setCleaning(false);
    }
  };

  const dirty =
    temp.appLogRetentionDays !== config.appLogRetentionDays ||
    temp.activityLogRetentionDays !== config.activityLogRetentionDays ||
    temp.decisionHistoryRetentionDays !== config.decisionHistoryRetentionDays ||
    temp.cleanupIntervalHours !== config.cleanupIntervalHours ||
    temp.mcpTaskRetentionMinutes !== config.mcpTaskRetentionMinutes ||
    JSON.stringify(tempOauth) !== JSON.stringify(oauth) ||
    JSON.stringify(tempQCache) !== JSON.stringify(qCache) ||
    (ragRetention !== null && tempRagRetention !== ragRetention) ||
    (skillRetention !== null && tempSkillRetention !== skillRetention);

  const numberField = (
    id: string,
    labelKey: string,
    descKey: string,
    value: number,
    onChange: (v: number) => void,
    max = 365,
    unitKey = 'settings.dataCleanup.days',
  ) => (
    <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
      <label htmlFor={id} className="block font-medium text-gray-700">
        {t(labelKey)}
      </label>
      <p id={`${id}-description`} className="text-sm text-gray-500 mb-2">
        {t(descKey)}
      </p>
      <div className="flex items-center gap-3">
        <input
          id={id}
          aria-describedby={`${id}-description`}
          type="number"
          min={1}
          max={max}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          disabled={saving}
          className="w-64 py-2 px-3 border border-gray-300 rounded-md form-input"
        />
        <span className="text-sm text-gray-500">{t(unitKey)}</span>
      </div>
    </div>
  );

  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_SYSTEM_CONFIG}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <Trash2 size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]">
              <SectionTitle text={t('settings.dataCleanup.title')} />
            </h2>
            <span className="text-xs text-[var(--hub-ink-3)]">
              {t('settings.dataCleanup.lastCleanup', {
                time: formatLastCleanup(lastCleanup),
              })}
            </span>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
            <p className="text-sm text-gray-500">
              {t('settings.dataCleanup.description')}
            </p>
            {numberField(
              'data-cleanup-interval',
              'settings.dataCleanup.cleanupIntervalHours',
              'settings.dataCleanup.cleanupIntervalHoursDescription',
              temp.cleanupIntervalHours,
              (v) => setTemp((prev) => ({ ...prev, cleanupIntervalHours: v })),
              168,
              'settings.dataCleanup.hours',
            )}
            {numberField(
              'data-cleanup-app-log-retention',
              'settings.dataCleanup.appLogRetentionDays',
              'settings.dataCleanup.appLogRetentionDaysDescription',
              temp.appLogRetentionDays,
              (v) => setTemp((prev) => ({ ...prev, appLogRetentionDays: v })),
            )}
            {numberField(
              'data-cleanup-activity-log-retention',
              'settings.dataCleanup.activityLogRetentionDays',
              'settings.dataCleanup.activityLogRetentionDaysDescription',
              temp.activityLogRetentionDays,
              (v) => setTemp((prev) => ({ ...prev, activityLogRetentionDays: v })),
            )}
            {numberField(
              'data-cleanup-decision-retention',
              'settings.dataCleanup.decisionHistoryRetentionDays',
              'settings.dataCleanup.decisionHistoryRetentionDaysDescription',
              temp.decisionHistoryRetentionDays,
              (v) => setTemp((prev) => ({ ...prev, decisionHistoryRetentionDays: v })),
              // R31: match the backend clamp ([1, 3650]) — the default 365
              // silently blocked 366–3650-day retention the backend supports.
              3650,
            )}
            {numberField(
              'data-cleanup-rag-retention',
              'settings.dataCleanup.ragHistoryRetention',
              'settings.dataCleanup.ragHistoryRetentionDescription',
              tempRagRetention,
              setTempRagRetention,
              100,
            )}
            {/* 技能历史版本留存数（与技能页「技能设置」同源联动）。 */}
            {numberField(
              'data-cleanup-skill-retention',
              'settings.skillConfig.revisionRetention',
              'settings.skillConfig.revisionRetentionDescription',
              tempSkillRetention,
              setTempSkillRetention,
              100,
            )}
            {numberField(
              'data-cleanup-mcp-task-retention',
              'settings.dataCleanup.mcpTaskRetentionMinutes',
              'settings.dataCleanup.mcpTaskRetentionMinutesDescription',
              temp.mcpTaskRetentionMinutes,
              (v) => setTemp((prev) => ({ ...prev, mcpTaskRetentionMinutes: v })),
              1440,
              'settings.dataCleanup.minutes',
            )}
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <h3 className="font-medium text-gray-700 mb-1">
                {t('settings.dataCleanup.oauthLifetimes')}
              </h3>
              <p className="text-sm text-gray-500 mb-3">
                {t('settings.dataCleanup.oauthLifetimesDescription')}
              </p>
              <div className="space-y-3">
                {numberField(
                  'data-cleanup-oauth-access',
                  'settings.dataCleanup.oauthAccessTokenLifetime',
                  'settings.dataCleanup.oauthAccessTokenLifetimeDescription',
                  tempOauth.accessTokenLifetime,
                  (v) => setTempOauth((prev) => ({ ...prev, accessTokenLifetime: v })),
                  31536000,
                  'settings.dataCleanup.seconds',
                )}
                {numberField(
                  'data-cleanup-oauth-refresh',
                  'settings.dataCleanup.oauthRefreshTokenLifetime',
                  'settings.dataCleanup.oauthRefreshTokenLifetimeDescription',
                  tempOauth.refreshTokenLifetime,
                  (v) => setTempOauth((prev) => ({ ...prev, refreshTokenLifetime: v })),
                  31536000,
                  'settings.dataCleanup.seconds',
                )}
                {numberField(
                  'data-cleanup-oauth-code',
                  'settings.dataCleanup.oauthAuthorizationCodeLifetime',
                  'settings.dataCleanup.oauthAuthorizationCodeLifetimeDescription',
                  tempOauth.authorizationCodeLifetime,
                  (v) => setTempOauth((prev) => ({ ...prev, authorizationCodeLifetime: v })),
                  3600,
                  'settings.dataCleanup.seconds',
                )}
                {numberField(
                  'data-cleanup-oauth-client-ttl',
                  'settings.dataCleanup.oauthDynamicClientTtl',
                  'settings.dataCleanup.oauthDynamicClientTtlDescription',
                  tempOauth.dynamicRegistrationClientTtl,
                  (v) => setTempOauth((prev) => ({ ...prev, dynamicRegistrationClientTtl: v })),
                  31536000,
                  'settings.dataCleanup.seconds',
                )}
              </div>
            </div>
            {/* 查询向量缓存冗余入口（仅缓存开启时显示）：与【向量模型】卡
                共用 mv.queryEmbeddingCache 配置，双向实时联动。 */}
            {qCache.enabled && (
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <h3 className="font-medium text-gray-700 mb-1">
                  {t('settings.dataCleanup.queryEmbeddingCache')}
                </h3>
                <p className="text-sm text-gray-500 mb-3">
                  {t('settings.dataCleanup.queryEmbeddingCacheDescription')}
                </p>
                <div className="space-y-3">
                  {numberField(
                    'data-cleanup-query-cache-ttl',
                    'settings.dataCleanup.queryEmbeddingCacheTtl',
                    'settings.dataCleanup.queryEmbeddingCacheTtlDescription',
                    tempQCache.ttlSecs,
                    (v) => setTempQCache((prev) => ({ ...prev, ttlSecs: v })),
                    3600,
                    'settings.dataCleanup.seconds',
                  )}
                </div>
              </div>
            )}
            <div className="flex items-center gap-3">
              <button onClick={save} disabled={saving || !dirty} className="hub-btn primary">
                {t('common.save')}
              </button>
              <button onClick={cleanupNow} disabled={cleaning} className="hub-btn">
                {cleaning ? t('settings.dataCleanup.cleaning') : t('settings.dataCleanup.cleanupNow')}
              </button>
            </div>
          </div>
        )}
      </div>
    </PermissionChecker>
  );
};

export default DataCleanupSection;

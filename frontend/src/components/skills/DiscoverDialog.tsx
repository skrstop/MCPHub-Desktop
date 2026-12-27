import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Search, ArrowUpRight, Loader2, Globe, HelpCircle } from 'lucide-react';
import { SkillSearchResult, ScannedSkill } from '@/types';
import { useToast } from '@/contexts/ToastContext';
import Markdown from '@/components/ui/Markdown';
import { openExternal } from '@/utils/externalLink';
import {
  discoverSkills,
  getSkillDetail,
  type SkillDetailInfo,
  installRemoteSkill,
  cleanupRemoteSkill,
  importSkills,
  listSkills,
} from '@/services/skillService';
import type { Skill } from '@/types';

interface Props {
  onClose: () => void;
  onImported: (count: number) => void;
}

/**
 * 发现技能（P4-1）：镜像上游「发现」页签设计——搜索栏 + 卡片网格
 * （名称↗ / 来源 / 安装量 / 导入技能按钮），弹框内展示。导入走
 * installRemoteSkill → 扫描 → import_skills（与本地导入同路径）。
 */
const DiscoverDialog: React.FC<Props> = ({ onClose, onImported }) => {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SkillSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [importedUrls, setImportedUrls] = useState<Set<string>>(new Set());
  // 已安装状态以技能库为持久记录：命中已存在的技能 → 显示「重新导入」
  const [librarySkills, setLibrarySkills] = useState<Skill[]>([]);
  const refreshLibrary = useCallback(() => {
    void listSkills()
      .then((list) => setLibrarySkills(Array.isArray(list) ? list : []))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    refreshLibrary();
  }, [refreshLibrary]);
  const matchLibrary = (r: SkillSearchResult): Skill | undefined => {
    const skillId = r.url.split('/').pop() ?? '';
    // 与后端 alreadyImported 判定同口径：仅按 dirName 精确匹配。
    // 名称宽松匹配会把同名不同源的本地技能误标为"重新导入"。
    return librarySkills.find((sk) => sk.dirName === skillId);
  };
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [detailTarget, setDetailTarget] = useState<{ source: string; skillId: string; name: string } | null>(null);
  const reqIdRef = useRef(0);

  const search = async (q: string) => {
    const id = ++reqIdRef.current;
    setSearching(true);
    setSearchError('');
    // 新搜索开始即清除上一次导入的错误横幅（跨搜索残留会误导用户）。
    setInstallError(null);
    try {
      const res = await discoverSkills(q);
      if (id === reqIdRef.current) setResults(res);
    } catch (e) {
      if (id === reqIdRef.current) {
        setResults([]);
        setSearchError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (id === reqIdRef.current) setSearching(false);
    }
  };

  // 打开即加载热门列表；输入防抖 300ms 实时搜索（镜像旧版 + 上游体验）。
  // 挂载即搜由下方 [query] 防抖 effect 覆盖（首次立即执行），不再单独发起，
  // 避免每次打开弹窗重复请求两次。
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const id = ++reqIdRef.current;
    const timer = setTimeout(() => {
      void search(query.trim());
    }, 300);
    debounceRef.current = timer;
    return () => clearTimeout(timer);
  }, [query]);

  const handleImport = async (url: string, existing?: Skill) => {
    if (busyUrl) return;
    setBusyUrl(url);
    setInstallError(null);
    try {
      const scanned: ScannedSkill[] = await installRemoteSkill(url);
      // 重新导入时忽略 alreadyImported 过滤（覆盖旧副本）
      const importable = scanned.filter((s) => !s.isSymlink && (existing ? true : !s.alreadyImported));
      if (importable.length === 0) {
        const msg = t('skills.discoverNothingToInstall');
        setInstallError(msg);
        showToast(msg, 'error');
        return;
      }
      const items = importable.map((s) => ({
        agentId: '__manual__',
        dirName: s.dirName,
        path: s.path,
        // 重新导入：后端原子替换（备份→复制→换回），失败自动恢复旧副本，
        // 不再前端先删后导（删除不可恢复）。
        replaceExisting: Boolean(existing && s.dirName === existing.dirName),
      }));
      const result = await importSkills(items);
      const count = result?.successCount ?? 0;
      if (count > 0) {
        // 部分失败：失败条目数透出，不让失败原因静默丢失。
        const failed = (result?.results ?? []).filter((r) => !r.success).length;
        if (failed > 0) {
          showToast(t('skills.importPartialFailure', { count: failed }), 'error');
        }
        // 仅导入成功才标记已导入并刷新列表（成功 toast 由父级 onImported 统一弹出）
        setImportedUrls((prev) => new Set(prev).add(url));
        onImported(count);
        refreshLibrary();
      } else {
        const detail = (result?.results ?? [])
          .filter((r) => !r.success && r.message)
          .map((r) => r.message)
          .join('; ');
        const msg = detail || t('skills.importError');
        setInstallError(msg);
        showToast(msg, 'error');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setInstallError(msg);
      showToast(msg, 'error');
    } finally {
      void cleanupRemoteSkill().catch(() => undefined);
      setBusyUrl(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="hub-card flex flex-col"
        style={{ width: 960, maxWidth: '100%', maxHeight: '85vh', padding: 0 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between"
          style={{ padding: '14px 18px', borderBottom: '1px solid var(--hub-line-2)' }}
        >
          <div className="flex items-center gap-2">
            <Globe size={15} style={{ color: 'var(--hub-accent)' }} />
            <span className="font-medium" style={{ fontSize: 14 }}>
              {t('skills.discoverTitle')}
            </span>
          </div>
          <button className="hub-icon-btn sm" onClick={onClose} aria-label="close">
            <X size={14} />
          </button>
        </div>

        {/* 搜索栏（镜像上游 skill-toolbar） */}
        <form
          className="flex flex-wrap items-end gap-3"
          style={{ padding: '14px 18px 4px' }}
          onSubmit={(e) => {
            e.preventDefault();
            // 立即搜索：清掉未触发的防抖，避免同一查询双发。
            if (debounceRef.current !== null) {
              clearTimeout(debounceRef.current);
              debounceRef.current = null;
            }
            void search(query.trim());
          }}
        >
          <label className="flex min-w-0 grow flex-col gap-1" style={{ flex: '1 1 224px' }}>
            <span className="hub-sect">{t('skills.searchCatalog')}</span>
            <span className="relative flex items-center" style={{ color: 'var(--hub-ink-2)' }}>
              <Search
                size={14}
                className="pointer-events-none absolute"
                style={{ left: 10 }}
                aria-hidden="true"
              />
              <input
                className="hub-input w-full"
                type="search"
                maxLength={100}
                value={query}
                style={{ paddingLeft: 32 }}
                onChange={(e) => setQuery(e.target.value)}
              />
            </span>
          </label>
          <button type="submit" className="hub-btn" disabled={searching || query.trim().length === 1}>
            {t('common.search')}
          </button>
        </form>

        <div className="flex-1 overflow-y-auto" style={{ padding: '10px 18px 16px' }}>
          {/* #1908：已有结果时再次搜索不重复显示 loading（上游 SkillsPage 同款去重）。 */}
          {searching && !results?.length && (
            <div className="flex items-center gap-2 text-[13px] py-6 justify-center" style={{ color: 'var(--hub-ink-3)' }}>
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </div>
          )}
          {searchError && (
            <p className="text-[13px]" style={{ color: 'var(--hub-err)' }} role="alert">
              {searchError}
            </p>
          )}
          {!searching && results?.length === 0 && !searchError && (
            <p className="text-[13px] py-6 text-center" style={{ color: 'var(--hub-ink-3)' }}>
              {t('skills.noResults')}
            </p>
          )}
          {!!results?.length && (
            <div
              className="grid gap-3"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 265px), 1fr))' }}
            >
              {results.map((r) => {
                const existing = matchLibrary(r);
                const imported = importedUrls.has(r.url) || !!existing;
                return (
                  <div
                    key={r.url}
                    title={imported ? t('skills.replaceHelp') : undefined}
                    className="hub-card flex flex-col justify-between gap-3 cursor-pointer transition-colors hover:border-[var(--hub-accent)]"
                    style={{ padding: 16, minHeight: 128 }}
                    onClick={() => setDetailTarget({ source: r.source, skillId: r.url.split('/').pop() ?? '', name: r.name })}
                  >
                    <div className="min-w-0">
                      <a
                        className="inline-flex items-center gap-1 font-semibold hover:underline"
                        style={{ fontSize: 14, color: 'var(--hub-ink)', overflowWrap: 'anywhere' }}
                        href={r.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void openExternal(r.url);
                        }}
                      >
                        {r.name}
                        <ArrowUpRight size={13} className="flex-shrink-0" aria-hidden="true" />
                      </a>
                      <p
                        className="truncate"
                        style={{ fontSize: 12, color: 'var(--hub-ink-3)', marginTop: 2 }}
                        title={r.source}
                      >
                        {r.source}
                      </p>
                    </div>
                    <div
                      className="flex flex-wrap items-center justify-between gap-2"
                      style={{ borderTop: '1px solid var(--hub-line-2)', paddingTop: 10 }}
                    >
                      {r.installs != null && (
                        <span className="tabular-nums" style={{ fontSize: 11, color: 'var(--hub-ink-2)' }}>
                          {t('skills.installCount', {
                            count: r.installs,
                            formatted: r.installs.toLocaleString(i18n.language),
                          })}
                        </span>
                      )}
                      <button
                        type="button"
                        className="hub-btn sm ms-auto"
                        disabled={busyUrl !== null}
                        aria-label={`${t(imported ? 'skills.reimport' : 'skills.import')} ${r.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleImport(r.url, existing);
                        }}
                      >
                        {busyUrl === r.url ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : null}
                        {t(imported ? 'skills.reimport' : 'skills.import')}
                        {imported && (
                          <HelpCircle
                            size={12}
                            aria-hidden="true"
                            style={{ color: 'var(--hub-ink-3)' }}
                          />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {installError && (
            <p className="mt-3 text-[12.5px]" style={{ color: 'var(--hub-err)' }} role="alert">
              {installError}
            </p>
          )}
        </div>
      </div>
      {detailTarget && (
        <SkillDetailDialog target={detailTarget} onClose={() => setDetailTarget(null)} />
      )}
    </div>
  );
};

/** 详情弹窗：摘要 + SKILL.md 正文（纯文本渲染，保留换行）。 */
const SkillDetailDialog: React.FC<{
  target: { source: string; skillId: string; name: string };
  onClose: () => void;
}> = ({ target, onClose }) => {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<SkillDetailInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getSkillDetail(target.source, target.skillId)
      .then((d) => {
        if (alive) setDetail(d);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [target.source, target.skillId]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }}
      onClick={(e) => {
        // 阻断冒泡：详情层渲染在外层 DiscoverDialog overlay 内部，
        // 不阻断会连带关闭整个发现弹窗（搜索结果丢失）。
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="hub-card flex flex-col"
        style={{ width: 720, maxWidth: '100%', maxHeight: '85vh', padding: 0 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between gap-3"
          style={{ padding: '14px 18px', borderBottom: '1px solid var(--hub-line-2)' }}
        >
          <div className="min-w-0">
            <div className="font-semibold truncate" style={{ fontSize: 15, color: 'var(--hub-ink)' }}>
              {target.name}
            </div>
            <div className="hub-mono truncate" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
              {target.source}/{target.skillId}
            </div>
          </div>
          <button className="hub-icon-btn sm flex-shrink-0" onClick={onClose} aria-label="close">
            <X size={14} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto" style={{ padding: '16px 18px' }}>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </div>
          ) : error ? (
            <p className="text-[13px]" style={{ color: 'var(--hub-err)' }} role="alert">{error}</p>
          ) : (
            <>
              {detail?.description && (
                <p
                  className="mb-4"
                  style={{ fontSize: 13, color: 'var(--hub-ink-2)', lineHeight: 1.6 }}
                >
                  {detail.description}
                </p>
              )}
              {/* SKILL.md 正文按 Markdown 渲染（标题/列表/代码块），纯文本太累 */}
              <Markdown className="text-[12.5px]" >
                {detail?.content || t('skills.noResults')}
              </Markdown>
            </>
          )}
        </div>
        <div
          className="flex justify-end gap-2"
          style={{ padding: '12px 18px', borderTop: '1px solid var(--hub-line-2)' }}
        >
          <a
            className="hub-btn"
            href={`https://skills.sh/${target.source}/${target.skillId}`}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void openExternal(`https://skills.sh/${target.source}/${target.skillId}`);
            }}
          >
            {t('skills.viewOnSkillsSh')}
          </a>
          <button className="hub-btn primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default DiscoverDialog;

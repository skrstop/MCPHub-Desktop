import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { GitBranch, Upload } from 'lucide-react';
import { apiDelete, apiGet, apiPost, apiPut } from '@/utils/fetchInterceptor';

interface GitMarketplaceTarget {
  repository: string;
  branch: string;
  username: string;
  revision: string;
  commit?: string;
}

interface Result {
  success: boolean;
  data: GitMarketplaceTarget | null;
  code?: string;
  message?: string;
}

/** #1929：结构化错误码 → i18n 键（上游 ERROR_KEYS parity）。 */
const ERROR_KEYS: Record<string, string> = {
  pluginName: 'pluginNameHint',
  branchExists: 'gitBranchExists',
  conflict: 'gitConflict',
  invalid: 'gitInvalid',
  marketplaceUrl: 'gitMarketplaceUrl',
  bearerAuthDisabled: 'gitBearerAuthDisabled',
  invalidGitPath: 'gitInvalidPath',
  limitExceeded: 'gitLimitExceeded',
  unavailable: 'gitUnavailable',
};

/**
 * T16.3（上游 #1883 + #1909/#1908/#1929 修订）：分组 Git 插件市场
 * 读/存/发/删。桌面经 Tauri 命令映射（fetchInterceptor REST→invoke）。
 */
export function GitMarketplace({
  groupId,
  ready,
  children,
}: {
  groupId: string;
  ready: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const path = '/groups/' + encodeURIComponent(groupId) + '/marketplace/git';
  const [target, setTarget] = useState<GitMarketplaceTarget | null>(null);
  const [editing, setEditing] = useState(false);
  // #1908：初次读取（loading）与操作（busy）分离，避免冗余 loading 文案。
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState(false);
  // #1929：草稿态驱动 branchLinked / token 复用语义。
  const [draftRepository, setDraftRepository] = useState('');
  const [draftBranch, setDraftBranch] = useState('main');
  const sameRepository = Boolean(target && draftRepository === target.repository);
  const branchLinked = Boolean(
    sameRepository && target?.commit && draftBranch === target.branch,
  );

  useEffect(() => {
    let active = true;
    apiGet<Result>(path).then((result) => {
      if (!active) return;
      if (result.success) setTarget(result.data);
      else setError('gitFailure');
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [path]);

  const change = async (action: 'publish' | 'delete' | FormData) => {
    setBusy(true);
    setError('');
    setNotice('');
    const revision = target?.revision;
    const result =
      action instanceof FormData
        ? await apiPut<Result>(path, { ...Object.fromEntries(action), revision })
        : action === 'publish'
          ? await apiPost<Result>(path + '/publish', { revision })
          : await apiDelete<Result>(path, {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ revision }),
            });
    setBusy(false);
    setConfirm(false);
    if (!result.success) {
      setError((result.code && ERROR_KEYS[result.code]) || 'gitFailure');
      return;
    }
    setTarget(result.data);
    setEditing(false);
    if (action === 'publish')
      setNotice(result.data?.commit === target?.commit ? 'gitUnchanged' : 'gitPublished');
  };

  return (
    <section className="rounded-md border border-[var(--hub-line)] p-3 space-y-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 mr-auto font-medium text-[13px]">
          <GitBranch size={14} />
          Git · Claude Code &amp; Codex
        </h3>
        {!editing && (
          <button
            type="button"
            className="hub-btn sm"
            disabled={loading || busy}
            onClick={() => {
              setEditing(true);
              setDraftRepository(target?.repository ?? '');
              setDraftBranch(target?.branch ?? 'main');
              setNotice('');
              setError('');
            }}
          >
            {t('groups.configureTools') || t('groups.edit')}
          </button>
        )}
        {!editing && target && (
          <button
            type="button"
            className="hub-btn sm primary"
            disabled={loading || busy || !ready}
            onClick={() => change('publish')}
          >
            <Upload size={13} />
            {t('skills.publishSkill')}
          </button>
        )}
      </div>
      {editing ? (
        <form
          className="space-y-2"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void change(new FormData(event.currentTarget));
          }}
        >
          <label className="block">
            {t('server.repositoryUrl')}
            <input
              className="hub-input w-full"
              type="url"
              name="repository"
              required
              autoComplete="off"
              placeholder="https://github.com/org/plugins.git"
              value={draftRepository}
              onChange={(event) => setDraftRepository(event.target.value)}
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label>
              {t('clientConfig.gitBranch')}
              <input
                className="hub-input w-full"
                name="branch"
                required
                autoComplete="off"
                value={draftBranch}
                onChange={(event) => setDraftBranch(event.target.value)}
              />
            </label>
            <label>
              {t('auth.username')}
              <input
                className="hub-input w-full"
                name="username"
                autoComplete="off"
                required
                defaultValue={target?.username}
              />
            </label>
            <label>
              Git {t('server.oauth.accessToken')}
              <input
                className="hub-input w-full"
                name="token"
                type="password"
                autoComplete="new-password"
                placeholder={sameRepository ? t('clientConfig.gitTokenSaved') : undefined}
                required={!sameRepository}
              />
            </label>
          </div>
          <p className="text-[var(--hub-ink-3)]">{t('clientConfig.gitHint')}</p>
          {branchLinked && target?.commit ? (
            <p className="text-[var(--hub-ink-2)]">
              {t('clientConfig.gitBranchLinked', { commit: target.commit.slice(0, 8) })}
            </p>
          ) : (
            <label className="flex items-start gap-2 text-[var(--hub-ink-2)]">
              <input type="checkbox" name="adoptExisting" className="mt-0.5" />
              <span>{t('clientConfig.gitAdoptExisting')}</span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {target && (
              <button
                className="hub-btn sm danger"
                type="button"
                disabled={busy}
                onClick={() => (confirm ? change('delete') : setConfirm(true))}
              >
                {confirm ? t('clientConfig.gitForget') : t('common.remove')}
              </button>
            )}
            <button
              type="button"
              className="hub-btn sm ml-auto"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setConfirm(false);
                setError('');
              }}
            >
              {t('common.cancel')}
            </button>
            <button type="submit" className="hub-btn sm primary" disabled={loading || busy}>
              {t('common.save')}
            </button>
          </div>
        </form>
      ) : (
        <>
          {target && (
            <p className="break-all font-mono">
              {target.repository} · {target.branch}{' '}
              {target.commit && <span title={target.commit}>· {target.commit.slice(0, 8)}</span>}
            </p>
          )}
          <p className="text-[var(--hub-ink-3)]">{t('clientConfig.gitExportHint')}</p>
          {children}
        </>
      )}
      {loading && <p role="status">{t('common.loading')}</p>}
      {notice && <p role="status">{t(`clientConfig.${notice}`)}</p>}
      {error && (
        <p role="alert" className="text-red-600">
          {t(`clientConfig.${error}`)}
        </p>
      )}
    </section>
  );
}

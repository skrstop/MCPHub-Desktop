import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, X, Download, Loader2, Globe } from 'lucide-react';
import { SkillSearchResult, ScannedSkill } from '@/types';
import {
  discoverSkills,
  installRemoteSkill,
  cleanupRemoteSkill,
  importSkills,
} from '@/services/skillService';

interface Props {
  onClose: () => void;
  onImported: (count: number) => void;
}

/**
 * P4-1: search the skills.sh catalog and install remote skills (GitHub tree
 * URL or skills.sh URL). Downloaded skills are scanned and imported into the
 * library via the same import_skills path as local imports.
 */
const DiscoverDialog: React.FC<Props> = ({ onClose, onImported }) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SkillSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installingUrl, setInstallingUrl] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const id = ++reqIdRef.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await discoverSkills(query.trim());
        if (id === reqIdRef.current) {
          setResults(res);
          setError(null);
        }
      } catch (e) {
        if (id === reqIdRef.current) {
          setResults([]);
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (id === reqIdRef.current) setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const handleInstall = async (url: string) => {
    setInstallingUrl(url);
    setInstallError(null);
    try {
      const scanned: ScannedSkill[] = await installRemoteSkill(url);
      const importable = scanned.filter((s) => !s.isSymlink && !s.alreadyImported);
      if (importable.length === 0) {
        setInstallError(t('skills.discoverNothingToInstall'));
        return;
      }
      const items = importable.map((s) => ({
        agentId: '__manual__',
        dirName: s.dirName,
        path: s.path,
      }));
      const result = await importSkills(items);
      const count = result.successCount ?? 0;
      onImported(count);
      onClose();
    } catch (e) {
      setInstallError(e instanceof Error ? e.message : String(e));
    } finally {
      void cleanupRemoteSkill().catch(() => undefined);
      setInstallingUrl(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="hub-card flex flex-col"
        style={{ width: 640, maxHeight: '80vh', padding: 0 }}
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

        <div style={{ padding: '12px 18px' }}>
          <div
            className="hub-card flex items-center gap-2 px-2.5"
            style={{ height: 32, background: 'var(--hub-bg-2)' }}
          >
            <Search size={13} style={{ color: 'var(--hub-ink-3)' }} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="flex-1 bg-transparent outline-none text-[13px]"
              style={{ color: 'var(--hub-ink)' }}
              placeholder={t('skills.discoverSearchPlaceholder')}
            />
            {searching && <Loader2 size={13} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />}
          </div>
          {error && (
            <div className="mt-2 text-[12px]" style={{ color: 'var(--hub-err)' }}>
              {error}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto" style={{ padding: '0 18px 12px' }}>
          {!searching && results.length === 0 && !error && (
            <div className="p-8 text-center text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('common.noResults')}
            </div>
          )}
          <div className="hub-card overflow-hidden">
            {results.map((r, idx) => (
              <div
                key={r.url}
                className="flex items-center justify-between gap-3"
                style={{
                  padding: '10px 14px',
                  borderTop: idx === 0 ? 0 : '1px solid var(--hub-line-2)',
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="font-medium truncate"
                      style={{ fontSize: 13, color: 'var(--hub-ink)' }}
                      title={r.name}
                    >
                      {r.name}
                    </span>
                    <span
                      className="hub-mono truncate"
                      style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
                      title={r.source}
                    >
                      {r.source}
                    </span>
                  </div>
                  {r.installs != null && (
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                      {t('skills.discoverInstalls', { count: r.installs })}
                    </div>
                  )}
                </div>
                <button
                  className="hub-btn sm primary flex-shrink-0"
                  disabled={installingUrl !== null}
                  onClick={() => handleInstall(r.url)}
                >
                  {installingUrl === r.url ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Download size={12} />
                  )}
                  {t('skills.discoverInstall')}
                </button>
              </div>
            ))}
          </div>
          {installError && (
            <div className="mt-2 text-[12px]" style={{ color: 'var(--hub-err)' }}>
              {installError}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DiscoverDialog;

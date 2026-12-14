import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Download, FolderOpen, Loader2 } from 'lucide-react';
import type { RagModelInfo } from '@/types';

/** Format a byte count as B/KB/MB (mirrors the RagPage helper). */
const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

/** Format a duration in seconds as "Mm Ss" (>60s) or "Ss" (compact ETA). */
const formatEta = (secs: number): string => {
  if (secs <= 0) return '--';
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s.toString().padStart(2, '0')}s`;
};

export interface ModelDownloadProgress {
  size: string;
  /** Which model kind tree this download targets ("embedding" | "decision").
   *  Absent on payloads from before the field existed (treat as embedding). */
  kind?: string;
  phase: string;
  downloaded: number;
  total: number;
  percent: number;
  speed: number;
  eta: number;
  /** Per-file progress readout (multi-file downloads only; the Rust
   *  payload does not carry these today — optional + guarded render). */
  fileCurrent?: number;
  fileTotal?: number;
  message?: string;
}

/** Local embedding model selector dropdown (used by the Settings "模型和向量"
 *  section). Lists every model size; each row carries its own actions:
 *  ready -> 使用 (disabled for the current model) + 重新下载; downloadable ->
 *  使用 (disabled until downloaded) + 下载 / 取消 (while downloading), with a
 *  rich progress bar under the downloading row driven by
 *  `rag://model-download` events handled by the parent. */
const ModelSelector: React.FC<{
  models: RagModelInfo[];
  currentModel: string | null;
  modelDownload: ModelDownloadProgress | null;
  disabled: boolean;
  onSelect: (size: string) => void;
  onDownload: (size: string, source?: string) => void;
  onCancel: (size: string) => void;
  onOpenFolder?: (size: string) => void;
  onRefresh: () => void;
}> = ({ models, currentModel, modelDownload, disabled, onSelect, onDownload, onCancel, onOpenFolder, onRefresh }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // 下载源下拉：记录触发按钮的视口矩形，用 portal 渲染到 body（fixed 定位），
  // 避免被模型面板的 overflow 滚动容器裁剪/遮挡。
  const [sourceFor, setSourceFor] = useState<{ size: string; rect: DOMRect } | null>(null);
  const sourceMenuRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // Per-model selected download source (size -> source name). Picking a source
  // does NOT start the download; the 下载/重新下载 button uses this selection
  // (falling back to the first/default source).
  const [selectedSources, setSelectedSources] = useState<Record<string, string>>({});

  const openSourcePicker = (m: RagModelInfo, btn: HTMLElement) => {
    setSourceFor({ size: m.size, rect: btn.getBoundingClientRect() });
  };

  // Close the panel on click-outside; the source dropdown follows the panel.
  useEffect(() => {
    if (!open) {
      setSourceFor(null);
      return;
    }
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      // The source-picker menu is portal'd to body (outside wrapRef); clicks
      // inside it must not close the panel, or the menu unmounts on mousedown
      // and the item's click event never fires.
      if (
        wrapRef.current &&
        !wrapRef.current.contains(t) &&
        !(sourceMenuRef.current && sourceMenuRef.current.contains(t))
      )
        setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Source menu (portal): close on outside click / scroll / resize so the
  // floating menu never detaches from its trigger.
  useEffect(() => {
    if (!sourceFor) return;
    const onDown = (e: MouseEvent) => {
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(e.target as Node)) {
        setSourceFor(null);
      }
    };
    const close = () => setSourceFor(null);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [sourceFor]);

  if (models.length === 0) {
    return (
      <button type="button" onClick={onRefresh} className="hub-icon-btn sm" title={t('pages.rag.refresh')}>
        <Loader2 size={12} />
      </button>
    );
  }

  // Match by the unique "<family>/<size>" key first; fall back to the bare
  // size for legacy persisted selections (pre-key config values).
  const modelKey = (m: RagModelInfo) => m.key || m.size;
  const isCurrentModel = (m: RagModelInfo) =>
    modelKey(m) === currentModel || m.size === currentModel;
  const current = models.find(isCurrentModel);
  const triggerLabel = current ? current.label : t('pages.rag.modelSelect');

  return (
    <div className="relative min-w-[150px] shrink" ref={wrapRef}>
      {/* Trigger button: current model + chevron. Disabled only while the
          runtime is initializing/switching (the parent decides availability). */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="hub-input flex items-center gap-1.5"
        style={{
          height: 28,
          fontSize: 12,
          padding: '0 6px',
          background: 'var(--hub-surface)',
          color: 'var(--hub-ink)',
          cursor: disabled ? 'not-allowed' : 'pointer',
          minWidth: 160,
        }}
        title={t('pages.rag.modelSelect')}
      >
        <span className="truncate flex-1 text-left">{triggerLabel}</span>
        <ChevronDown size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
      </button>

      {open && (
        <div
          className="absolute z-50 mt-1 rounded-lg shadow-2xl border overflow-hidden"
          style={{
            background: 'var(--hub-surface)',
            borderColor: 'var(--hub-line-2)',
            // Explicit width (not min-width): shrink-to-fit let the long
            // per-model description text widen the panel past the viewport,
            // producing a page-level horizontal scrollbar. With a definite
            // width the rows' `truncate` actually kicks in.
            width: 'max(374px, 100%)',
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 400,
            overflowY: 'auto',
          }}
        >
          {models.map((m) => {
            const isCurrent = isCurrentModel(m);
            const dl = modelDownload && modelDownload.size === m.size ? modelDownload : null;
            const downloading = !!dl && dl.phase === 'downloading';
            const fmtBadge =
              m.format === 'gguf' ? t('pages.rag.modelFormatGguf') : '';
            return (
              <div
                key={m.size}
                className="border-b last:border-b-0"
                style={{ borderColor: 'var(--hub-line)' }}
              >
                <div
                  className="flex items-center justify-between gap-2 px-2.5"
                  style={{ padding: '6px 10px' }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="truncate text-[12.5px]"
                        style={{ color: 'var(--hub-ink)', fontWeight: isCurrent ? 600 : 400 }}
                      >
                        {m.label}
                      </span>
                      {fmtBadge && (
                        <span
                          className="hub-tag"
                          style={{ fontSize: 10, padding: '0 4px', flexShrink: 0 }}
                        >
                          {fmtBadge}
                        </span>
                      )}
                      {isCurrent && (
                        <Check size={12} style={{ color: 'var(--hub-accent)', flexShrink: 0 }} />
                      )}
                    </div>
                    <div
                      className="flex items-center gap-2 hub-mono"
                      style={{ fontSize: 10.5, color: 'var(--hub-ink-3)' }}
                    >
                      <span style={{ flexShrink: 0 }}>
                        {m.ready
                          ? m.fileSize
                            ? formatSize(m.fileSize)
                            : t('pages.rag.modelSizeUnknown')
                          : m.downloadable
                          ? t('pages.rag.modelDownloadable')
                          : t('pages.rag.modelSizeUnknown')}
                      </span>
                      {m.description && (
                        <span
                          /* Wrap long descriptions instead of truncating —
                             the panel has a definite width now, so wrapped
                             lines stay inside it. */
                          className="break-words whitespace-normal"
                          style={{ minWidth: 0, flex: 1, color: 'var(--hub-ink-3)' }}
                          title={m.description}
                        >
                          {m.description}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right actions (per item): ready -> 使用 + 重新下载;
                      downloadable -> 使用(置灰) + 下载; downloading -> 取消. */}
                  {m.ready ? (
                    <div className="flex items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={disabled || isCurrent}
                        onClick={() => {
                          if (!isCurrent) onSelect(modelKey(m));
                          setOpen(false);
                        }}
                        className="hub-btn sm"
                        style={{
                          height: 24,
                          fontSize: 11,
                          opacity: isCurrent ? 0.4 : 1,
                          cursor: isCurrent ? 'not-allowed' : undefined,
                        }}
                        title={isCurrent ? t('pages.rag.modelCurrent') : t('pages.rag.modelSelect')}
                      >
                        {isCurrent ? t('pages.rag.modelCurrent') : t('pages.rag.modelUse')}
                      </button>
                      {downloading ? (
                        <button
                          type="button"
                          onClick={() => onCancel(m.size)}
                          className="hub-btn sm"
                          style={{ height: 24, fontSize: 11 }}
                          title={t('settings.mvDownloadCancel')}
                        >
                          {t('settings.mvDownloadCancel')}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => onDownload(m.size, selectedSources[m.size])}
                            className="hub-btn sm"
                            style={{ height: 24, fontSize: 11 }}
                            title={
                              selectedSources[m.size]
                                ? `${t('settings.mvRedownloadHint')} (${selectedSources[m.size]})`
                                : t('settings.mvRedownloadHint')
                            }
                          >
                            <Download size={11} />
                            {t('settings.mvRedownload')}
                          </button>
                          {(m.downloadSources?.length ?? 0) > 1 && (
                            <button
                              type="button"
                              onClick={(e) => openSourcePicker(m, e.currentTarget)}
                              className="hub-btn sm"
                              style={{ height: 24, paddingLeft: 4, paddingRight: 4 }}
                              title={t('pages.rag.modelSelectSource')}
                            >
                              <ChevronDown size={10} style={{ opacity: 0.6 }} />
                            </button>
                          )}
                          {onOpenFolder && (
                            <button
                              type="button"
                              onClick={() => onOpenFolder(m.size)}
                              className="hub-btn sm"
                              style={{ height: 24, paddingLeft: 4, paddingRight: 4 }}
                              title={t('pages.rag.openModelDirHint')}
                            >
                              <FolderOpen size={11} style={{ opacity: 0.7 }} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  ) : m.downloadable ? (
                    <div className="flex items-center gap-1.5 relative" style={{ flexShrink: 0 }}>
                      {/* 未下载的模型不可选用：使用按钮置灰（下载完成后可用）。 */}
                      <button
                        type="button"
                        disabled
                        className="hub-btn sm"
                        style={{ height: 24, fontSize: 11, opacity: 0.4, cursor: 'not-allowed' }}
                        title={t('pages.rag.modelNotReadyHint')}
                      >
                        {t('pages.rag.modelUse')}
                      </button>
                      {downloading ? (
                        <button
                          type="button"
                          onClick={() => onCancel(m.size)}
                          className="hub-btn sm"
                          style={{ height: 24, fontSize: 11 }}
                          title={t('settings.mvDownloadCancel')}
                        >
                          {t('settings.mvDownloadCancel')}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => onDownload(m.size, selectedSources[m.size])}
                            className="hub-btn sm"
                            style={{ height: 24, fontSize: 11 }}
                            title={
                              selectedSources[m.size]
                                ? t('pages.rag.modelDownloadHint', { name: m.label }) + ` (${selectedSources[m.size]})`
                                : t('pages.rag.modelDownloadHint', { name: m.label })
                            }
                          >
                            <Download size={11} />
                            {t('pages.rag.modelDownload')}
                          </button>
                          {(m.downloadSources?.length ?? 0) > 1 && (
                            <button
                              type="button"
                              onClick={(e) => openSourcePicker(m, e.currentTarget)}
                              className="hub-btn sm"
                              style={{ height: 24, paddingLeft: 4, paddingRight: 4 }}
                              title={t('pages.rag.modelSelectSource')}
                            >
                              <ChevronDown size={10} style={{ opacity: 0.6 }} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Rich progress bar under a downloading row: %, speed, ETA,
                    file index/total. */}
                {downloading && dl && (
                  <div style={{ padding: '0 10px 8px' }}>
                    <div
                      className="rounded-full overflow-hidden"
                      style={{ height: 6, background: 'var(--hub-line)' }}
                    >
                      <div
                        style={{
                          width: `${dl.percent}%`,
                          height: '100%',
                          background: 'var(--hub-accent)',
                          transition: 'width 0.2s',
                        }}
                      />
                    </div>
                    <div
                      className="flex items-center gap-2 mt-1 hub-mono"
                      style={{ fontSize: 10, color: 'var(--hub-ink-3)' }}
                    >
                      <span style={{ color: 'var(--hub-ink)' }}>{dl.percent}%</span>
                      {dl.speed > 0 && <span>{formatSize(dl.speed)}/s</span>}
                      {dl.eta > 0 && (
                        <span>
                          {formatEta(dl.eta)} {t('pages.rag.modelLeft')}
                        </span>
                      )}
                      {(dl.fileTotal ?? 0) > 0 && (
                        <span>
                          {dl.fileCurrent ?? 0}/{dl.fileTotal} {t('pages.rag.modelFiles')}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 下载源下拉弹框：portal 渲染到 body（fixed 定位 + 高 z-index），
          避免被模型面板的 overflow 滚动容器裁剪或被其他浮层遮挡。 */}
      {sourceFor &&
        createPortal(
          <div
            ref={sourceMenuRef}
            className="fixed z-[9999] rounded-md shadow-2xl border overflow-hidden"
            style={{
              top: sourceFor.rect.bottom + 4,
              left: Math.max(8, sourceFor.rect.right - 200),
              minWidth: 200,
              background: 'var(--hub-surface)',
              borderColor: 'var(--hub-line-2)',
            }}
          >
            <div className="px-2.5 pt-1.5 pb-1" style={{ fontSize: 10, color: 'var(--hub-ink-3)' }}>
              {t('pages.rag.modelSelectSource')}
            </div>
            {(models.find((m) => modelKey(m) === sourceFor.size || m.size === sourceFor.size)?.downloadSources ?? []).map((s, i) => {
              const selected = selectedSources[sourceFor.size] === s;
              return (
                <button
                  key={s}
                  type="button"
                  className="w-full text-left px-2.5 py-1.5 flex items-center gap-1.5 hover:opacity-80"
                  style={{
                    fontSize: 11,
                    color: selected ? 'var(--hub-primary, #2563eb)' : 'var(--hub-ink)',
                    fontWeight: selected ? 600 : 400,
                    borderTop: '1px solid var(--hub-line)',
                  }}
                  title={t('pages.rag.modelSelectSource')}
                  onClick={() => {
                    // Selection only — the download starts from the
                    // 下载/重新下载 button.
                    setSelectedSources((prev) => ({ ...prev, [sourceFor.size]: s }));
                    setSourceFor(null);
                  }}
                >
                  {selected && <Check size={11} style={{ flexShrink: 0 }} />}
                  <span className="truncate flex-1">{s}</span>
                  {i === 0 && (
                    <span
                      className="rounded px-1"
                      style={{ fontSize: 9, background: 'var(--hub-line)', color: 'var(--hub-ink-3)', flexShrink: 0 }}
                    >
                      {t('pages.rag.modelDefaultSource')}
                    </span>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
};

export default ModelSelector;

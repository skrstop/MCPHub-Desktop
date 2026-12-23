import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Cpu, X } from 'lucide-react';
import { getSystemResourceUsage, type SystemResourceUsage } from '@/services/modelMasterService';

const fmtBytes = (n: number) => {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
};

/** 复合进度条：底层浅色 = 整机占用，上层 accent = 本应用占用（叠加可见）。 */
const CompositeBar: React.FC<{
  label: string;
  systemPercent: number;
  appPercent: number;
  systemText: string;
  appText: string;
}> = ({ label, systemPercent, appPercent, systemText, appText }) => (
  <div>
    <div className="flex items-center justify-between mb-1 gap-2">
      <span className="text-[13px] font-medium truncate" style={{ color: 'var(--hub-ink)' }}>
        {label}
      </span>
      <span className="hub-mono text-[12px] flex-shrink-0" style={{ color: 'var(--hub-ink-2)' }}>
        <span style={{ color: 'var(--hub-accent)' }}>{appText}</span>
        <span style={{ color: 'var(--hub-ink-3)' }}> / {systemText}</span>
      </span>
    </div>
    <div className="relative h-2.5 w-full rounded-full overflow-hidden" style={{ background: 'var(--hub-bg-2)' }}>
      {/* 底层：整机占用（灰） */}
      <div
        className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500"
        style={{ width: `${Math.min(100, systemPercent)}%`, background: 'var(--hub-line)' }}
      />
      {/* 上层：本应用占用（accent，叠在整机之上） */}
      <div
        className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500"
        style={{ width: `${Math.min(100, appPercent)}%`, background: 'var(--hub-accent)' }}
      />
    </div>
  </div>
);

/** 系统资源占用弹框（用户直接指令 2026-12-21）：应用进程实际 CPU%/内存 +
 * 系统全局内存对照，3s 轮询。入口：Header 右上角按钮 + 侧栏「系统」分类。 */
const SystemResourceDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const [usage, setUsage] = useState<SystemResourceUsage | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const u = await getSystemResourceUsage();
        if (alive && u) {
          setUsage(u);
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    void tick();
    const timer = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="rounded-lg shadow-2xl border w-[420px] max-w-[90vw]"
        style={{ background: 'var(--hub-surface)', borderColor: 'var(--hub-line-2)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3" style={{ borderBottom: '1px solid var(--hub-line-2)' }}>
          <div className="flex items-center gap-2">
            <Cpu size={14} className="text-[var(--hub-ink-2)]" />
            <h3 className="text-sm font-medium" style={{ color: 'var(--hub-ink)' }}>
              {t('settings.resourceUsageTitle')}
            </h3>
          </div>
          <button onClick={onClose} className="hub-icon-btn sm" aria-label={t('common.close')}>
            <X size={14} />
          </button>
        </div>
        <div className="px-5 py-4 space-y-4">
          {usage ? (
            <>
              {/* 复合进度条：底层浅色=整机占用，上层 accent=本应用占用。 */}
              <CompositeBar
                label={t('settings.resourceProcessCpu')}
                systemPercent={Math.min(100, usage.systemCpuPercent)}
                appPercent={Math.min(100, usage.processCpuPercent)}
                systemText={`${usage.systemCpuPercent.toFixed(1)}%`}
                appText={`${usage.processCpuPercent.toFixed(1)}%`}
              />
              <CompositeBar
                label={t('settings.resourceProcessMemory')}
                systemPercent={
                  usage.systemMemoryTotalBytes > 0
                    ? (usage.systemMemoryUsedBytes / usage.systemMemoryTotalBytes) * 100
                    : 0
                }
                appPercent={
                  usage.systemMemoryTotalBytes > 0
                    ? (usage.processMemoryBytes / usage.systemMemoryTotalBytes) * 100
                    : 0
                }
                systemText={`${fmtBytes(usage.systemMemoryUsedBytes)} / ${fmtBytes(usage.systemMemoryTotalBytes)}`}
                appText={fmtBytes(usage.processMemoryBytes)}
              />
              {usage.gpu && (
                <CompositeBar
                  label={`${t('settings.resourceGpuMemory')} · ${usage.gpu.name}`}
                  systemPercent={
                    usage.gpu.memoryTotalBytes > 0
                      ? (usage.gpu.systemMemoryUsedBytes / usage.gpu.memoryTotalBytes) * 100
                      : 0
                  }
                  appPercent={
                    usage.gpu.memoryTotalBytes > 0
                      ? (usage.gpu.memoryUsedBytes / usage.gpu.memoryTotalBytes) * 100
                      : 0
                  }
                  systemText={`${fmtBytes(usage.gpu.systemMemoryUsedBytes)} / ${fmtBytes(usage.gpu.memoryTotalBytes)}${
                    usage.gpu.utilPercent != null ? ` · ${usage.gpu.utilPercent.toFixed(0)}%` : ''
                  }`}
                  appText={fmtBytes(usage.gpu.memoryUsedBytes)}
                />
              )}
            </>
          ) : (
            <p style={{ fontSize: 12.5, color: failed ? 'var(--hub-err)' : 'var(--hub-ink-3)' }}>
              {failed ? t('settings.resourceUsageFailed') : t('common.loading')}
            </p>
          )}
          <p className="mt-1" style={{ fontSize: 11.5, color: 'var(--hub-ink-3)' }}>
            {t('settings.resourceUsageHint')}
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default SystemResourceDialog;

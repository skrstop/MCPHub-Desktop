import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Loader2, Play } from 'lucide-react';
import { decideDecision } from '@/services/decisionService';
import { decisionTypeLabelKey, formatProbability, formatScore } from '@/utils/decisionFormat';

/**
 * 决策模拟调用弹框：手动构造 decision_decide 请求（类型/上下文/问题/候选选项）
 * 并调用本地决策模型，结果（各选项分数与概率）就地展示。请求以 source "ui"
 * 记入请求历史，与页面重放同路径。
 */

interface DecisionOutput {
  decisionType?: string;
  scores?: number[];
  probabilities?: number[];
  index?: number;
  option?: string;
}

export const DecisionSimulateDialog: React.FC<{
  onClose: () => void;
  enabled?: boolean | null;
}> = ({ onClose, enabled }) => {
  const { t } = useTranslation();
  const [decisionType, setDecisionType] = useState('choice');
  const [state, setState] = useState('');
  const [question, setQuestion] = useState('');
  const [optionsRaw, setOptionsRaw] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<DecisionOutput | null>(null);
  const [ranOptions, setRanOptions] = useState<string[]>([]);

  // Escape 关闭顶层弹框（仓库既有 dialog 模式：document 级监听）
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const options = optionsRaw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const canRun =
    !running && state.trim().length > 0 && question.trim().length > 0 && options.length >= 2;

  const run = async () => {
    if (!canRun) return;
    setRunning(true);
    setError('');
    setResult(null);
    try {
      const out = (await decideDecision({
        decisionType,
        state: state.trim(),
        question: question.trim(),
        options,
      })) as DecisionOutput | null;
      setRanOptions(options);
      setResult(out ?? {});
    } catch (e) {
      setError(e instanceof Error ? e.message : t('pages.decision.simulateFailed'));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('pages.decision.simulateTitle')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {enabled === false && (
            <p className="text-[12px] font-medium" style={{ color: 'var(--hub-warn, #d97706)' }}>
              {t('pages.decision.simulateDisabledHint')}
            </p>
          )}
          <div>
            <label className="block text-[12px] font-medium mb-1" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.decision.fieldType')}
            </label>
            <select
              className="hub-input w-full"
              value={decisionType}
              onChange={(e) => setDecisionType(e.target.value)}
            >
              {['choice', 'score', 'noul'].map((ty) => (
                <option key={ty} value={ty}>
                  {t(decisionTypeLabelKey(ty))}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[12px] font-medium mb-1" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.decision.fieldState')}
            </label>
            <textarea
              className="hub-input w-full"
              rows={2}
              value={state}
              onChange={(e) => setState(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-[12px] font-medium mb-1" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.decision.fieldQuestion')}
            </label>
            <textarea
              className="hub-input w-full"
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-[12px] font-medium mb-1" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.decision.fieldOptions')}
            </label>
            <textarea
              className="hub-input w-full"
              rows={4}
              placeholder={t('pages.decision.optionsPerLine')}
              value={optionsRaw}
              onChange={(e) => setOptionsRaw(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="hub-btn sm"
            disabled={!canRun}
            onClick={() => void run()}
          >
            {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
            {running ? t('pages.decision.simRunning') : t('pages.decision.simulateRun')}
          </button>
          {error && (
            <div className="text-[13px]" style={{ color: 'var(--hub-err)' }}>
              {error}
            </div>
          )}
          {result && (
            <div className="hub-card" style={{ padding: '12px 14px', background: 'var(--hub-surface)' }}>
              <div className="text-[13px] font-medium mb-2" style={{ color: 'var(--hub-ink)' }}>
                {t('pages.decision.resultTitle')}
              </div>
              <div className="text-[13px] mb-2" style={{ color: 'var(--hub-ink-2)' }}>
                {t('pages.decision.selected')}:{' '}
                <span className="font-medium" style={{ color: 'var(--hub-ok)' }}>
                  {result.option ?? ranOptions[result.index ?? -1] ?? '—'}
                </span>
                {result.probabilities && result.index != null && (
                  <span className="ml-2">
                    {t('pages.decision.probability')}:{' '}
                    {formatProbability(result.probabilities[result.index] ?? 0)}
                  </span>
                )}
              </div>
              {ranOptions.length > 0 && (
                <div className="space-y-1">
                  {ranOptions.map((opt, i) => (
                    <div key={`${opt}-${i}`} className="flex items-center gap-2 text-[12px]">
                      <span
                        className="hub-mono w-6 text-right"
                        style={{ color: i === result.index ? 'var(--hub-ok)' : 'var(--hub-ink-3)' }}
                      >
                        {i === result.index ? '✓' : ''}
                      </span>
                      <span className="flex-1 truncate" style={{ color: 'var(--hub-ink)' }}>
                        {opt}
                      </span>
                      <span className="hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
                        {result.scores?.[i] != null ? formatScore(result.scores[i]) : '—'}
                      </span>
                      <span className="hub-mono w-14 text-right" style={{ color: 'var(--hub-ink-3)' }}>
                        {result.probabilities?.[i] != null
                          ? formatProbability(result.probabilities[i])
                          : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DecisionSimulateDialog;

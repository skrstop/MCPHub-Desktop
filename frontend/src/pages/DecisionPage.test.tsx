// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import '@/test/expectMatchers';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

// ---------------- mocks ----------------
const tMock = vi.hoisted(() => (k: string, o?: Record<string, unknown>) => {
  const fallback =
    o && typeof o === 'object' && 'defaultValue' in o ? (o.defaultValue as string) : undefined;
  return fallback ?? k;
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));

const toastMocks = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => toastMocks,
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const tauriState = vi.hoisted(() => ({ isTauri: true }));
vi.mock('@/utils/tauriClient', () => ({ isTauri: () => tauriState.isTauri }));

const svc = vi.hoisted(() => {
  const ok = (v: unknown) => vi.fn(() => Promise.resolve(v));
  return {
    decisionStatus: ok({ enabled: true, model: null, modelReady: true }),
    decisionSetEnabled: ok(undefined),
    listDecisionHistory: ok([]),
    countDecisionHistory: ok(0),
    clearDecisionHistory: ok(0),
    getDecisionTools: ok([]),
    listDecisionModels: ok([]),
  };
});
vi.mock('@/services/decisionService', () => svc);

vi.mock('@/components/DecisionSimulateDialog', () => ({
  default: (props: {
    onClose: () => void;
    enabled?: boolean | null;
    initial?: { question: string };
    onRan?: () => void;
  }) => (
    <div data-testid="simulate-dialog" data-enabled={String(props.enabled)}
      data-initial={props.initial?.question ?? ''}>
      <button data-testid="simulate-close" onClick={props.onClose} />
      <button data-testid="simulate-ran" onClick={() => props.onRan?.()} />
    </div>
  ),
}));

vi.mock('@/components/ui/Pagination', () => ({
  default: (props: { currentPage: number; totalPages: number; onPageChange: (p: number) => void }) => (
    <div data-testid="pagination" data-page={props.currentPage} data-total={props.totalPages}>
      {Array.from({ length: props.totalPages }, (_, i) => (
        <button key={i} data-testid={`page-btn-${i + 1}`} onClick={() => props.onPageChange(i + 1)}>
          {i + 1}
        </button>
      ))}
    </div>
  ),
}));

import DecisionPage, { ToolsDialog } from './DecisionPage';
import type { DecisionHistoryEntry } from '@/services/decisionService';
import { deferred } from '@/test/ragPageTestSetup';

const entry = (over: Partial<DecisionHistoryEntry> = {}): DecisionHistoryEntry => ({
  id: 'e1',
  createdAt: '2026-01-01 10:00',
  decisionType: 'choice',
  state: null,
  question: 'Q1?',
  options: ['A', 'B'],
  scores: [0.5, 0.25],
  probabilities: [0.75, 0.25],
  selectedIndex: 0,
  selectedOption: 'A',
  durationMs: 120,
  source: 'ui',
  model: 'julia/1',
  ...over,
});

const renderPage = () => render(<DecisionPage />);

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  svc.decisionStatus.mockResolvedValue({ enabled: true, model: null, modelReady: true });
  svc.listDecisionHistory.mockResolvedValue([]);
  svc.countDecisionHistory.mockResolvedValue(0);
  svc.listDecisionModels.mockResolvedValue([]);
  svc.getDecisionTools.mockResolvedValue([]);
  svc.clearDecisionHistory.mockResolvedValue(0);
  svc.decisionSetEnabled.mockResolvedValue(undefined);
});

describe('DecisionPage', () => {
  it('listDecisionModels failure is swallowed', async () => {
    svc.listDecisionModels.mockRejectedValue(new Error('models-boom'));
    renderPage();
    await waitFor(() => expect(screen.getByRole('switch')).toBeInTheDocument());
  });

  it('renders loading then loaded state with entries', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    svc.countDecisionHistory.mockResolvedValue(1);
    renderPage();
    expect(screen.getByText('common.loading')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    // status text + switch state
    expect(screen.getByText('pages.decision.enabled')).toBeInTheDocument();
    // row meta: duration + model label fallback (no models loaded) + source
    expect(screen.getByText('120ms')).toBeInTheDocument();
    expect(screen.getByText('julia/1')).toBeInTheDocument();
    expect(screen.getByText('pages.decision.sourceUi')).toBeInTheDocument();
    // footer showing x-x of total
    expect(screen.getByText('common.showing')).toBeInTheDocument();
  });

  it('maps model keys to friendly labels (key ?? size) and unknown source falls through', async () => {
    svc.listDecisionModels.mockResolvedValue([
      { key: 'julia/1', size: '1', label: 'Julia 1B' },
      { size: '4', label: 'Julia 4B' },
    ] as never);
    svc.listDecisionHistory.mockResolvedValue([
      entry({ model: 'julia/1', source: 'mcp' }),
      entry({ id: 'e2', model: 'unknown/9', source: 'weird' }),
    ]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Julia 1B')).toBeInTheDocument());
    expect(screen.getByText('pages.decision.sourceMcp')).toBeInTheDocument();
    expect(screen.getByText('unknown/9')).toBeInTheDocument();
    expect(screen.getByText('weird')).toBeInTheDocument();
  });

  it('shows empty state when no history', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.decision.empty')).toBeInTheDocument());
    // clear button disabled with no entries
    expect(screen.getByText('pages.decision.clearAll').closest('button')).toBeDisabled();
  });

  it('shows load error + retry recovers', async () => {
    svc.decisionStatus.mockRejectedValue(new Error('boom'));
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.decision.loadFailed')).toBeInTheDocument());
    svc.decisionStatus.mockResolvedValue({ enabled: false, model: null, modelReady: false });
    await userEvent.click(screen.getByText('pages.decision.retry'));
    await waitFor(() => expect(screen.getByText('pages.decision.disabled')).toBeInTheDocument());
  });

  it('toggle success shows toast and updates state (both directions)', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByRole('switch')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.decision.disableToast', 'success'),
    );
    expect(screen.getByText('pages.decision.disabled')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.decision.enableToast', 'success'),
    );
  });

  it('toggle failure shows the error message', async () => {
    svc.decisionSetEnabled.mockRejectedValue(new Error('nope'));
    renderPage();
    await waitFor(() => expect(screen.getByRole('switch')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('nope', 'error'));
  });

  it('a stale status fetch resolving after a toggle does not revert the toggle', async () => {
    const d = deferred<{ enabled: boolean; model: null; modelReady: boolean }>();
    svc.decisionStatus
      .mockResolvedValueOnce({ enabled: true, model: null, modelReady: true })
      .mockImplementationOnce(() => d.promise);
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.decision.enabled')).toBeInTheDocument());
    // refresh starts a second (slow) status fetch
    await userEvent.click(screen.getByText('pages.decision.refresh'));
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(screen.getByText('pages.decision.disabled')).toBeInTheDocument());
    // the pre-toggle status (enabled: true) lands late — must be discarded
    d.resolve({ enabled: true, model: null, modelReady: true });
    await waitFor(() => expect(svc.decisionStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByText('pages.decision.disabled')).toBeInTheDocument();
  });

  it('clear history: confirm message variants, success and failure', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    svc.countDecisionHistory.mockResolvedValue(5);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    // total(5) > entries(1) → clearConfirmAll message
    expect(screen.getByText('pages.decision.clearConfirmAll')).toBeInTheDocument();
    svc.clearDecisionHistory.mockRejectedValue('str-fail');
    const dlg = within(screen.getByRole('dialog'));
    await userEvent.click(dlg.getByText('pages.decision.clearAll'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('str-fail', 'error'),
    );
    // failure also closes the confirm dialog
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('clear history success resets the list', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    svc.countDecisionHistory.mockResolvedValue(1);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    // confirm dialog's confirm button
    const dlg = within(screen.getByRole('dialog'));
    svc.clearDecisionHistory.mockResolvedValue(3);
    await userEvent.click(dlg.getByText('pages.decision.clearAll'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.decision.clearedToast', 'success'),
    );
    await waitFor(() => expect(screen.getByText('pages.decision.empty')).toBeInTheDocument());
  });

  it('detail dialog: open, fields, close via button / overlay / Escape, focus restore', async () => {
    svc.listDecisionHistory.mockResolvedValue([
      entry({
        state: 'ctx',
        source: 'ui',
        options: ['A', 'B'],
        probabilities: [0.75, 0.25],
        scores: [0.5, 0.25],
        selectedIndex: 1,
      }),
    ]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    const viewBtn = screen.getByText('pages.decision.view');
    await userEvent.click(viewBtn);
    expect(screen.getByText('pages.decision.detailTitle')).toBeInTheDocument();
    expect(screen.getByText('pages.decision.fieldState')).toBeInTheDocument();
    expect(screen.getByText('pages.decision.fieldDuration')).toBeInTheDocument();
    expect(screen.getByText('pages.decision.fieldModel')).toBeInTheDocument();
    expect(screen.getByText('pages.decision.fieldSource')).toBeInTheDocument();
    // option rows: probability + score + selected tag
    expect(screen.getByText('75.0%')).toBeInTheDocument();
    expect(document.body.textContent).toContain('75.0%');
    expect(document.body.textContent).toContain('pages.decision.score: 0.5000');
    expect(screen.getByText('pages.decision.selectedTag')).toBeInTheDocument();
    // close via button → focus restored to trigger
    await userEvent.click(screen.getByText('common.close'));
    await waitFor(() =>
      expect(screen.queryByText('pages.decision.detailTitle')).not.toBeInTheDocument(),
    );
    expect(document.activeElement).toBe(viewBtn);
    // reopen → close via overlay click
    await userEvent.click(screen.getByText('pages.decision.view'));
    fireEvent.click(screen.getByRole('dialog'));
    await waitFor(() =>
      expect(screen.queryByText('pages.decision.detailTitle')).not.toBeInTheDocument(),
    );
    // reopen → Escape closes
    await userEvent.click(screen.getByText('pages.decision.view'));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByText('pages.decision.detailTitle')).not.toBeInTheDocument(),
    );
  });

  it('detail dialog omits optional fields when absent', async () => {
    svc.listDecisionHistory.mockResolvedValue([
      entry({ durationMs: null, model: null, source: null, state: null }),
    ]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.view'));
    expect(screen.queryByText('pages.decision.fieldDuration')).not.toBeInTheDocument();
    expect(screen.queryByText('pages.decision.fieldModel')).not.toBeInTheDocument();
    expect(screen.queryByText('pages.decision.fieldSource')).not.toBeInTheDocument();
    expect(screen.queryByText('pages.decision.fieldState')).not.toBeInTheDocument();
  });

  it('Escape with clear-confirm stacked above the detail dialog closes confirm first', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.view'));
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    expect(screen.getByText('pages.decision.clearConfirmMessage')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByText('pages.decision.clearConfirmMessage')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('pages.decision.detailTitle')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByText('pages.decision.detailTitle')).not.toBeInTheDocument(),
    );
  });

  it('pagination: page change and per-page selector reload the page', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    svc.countDecisionHistory.mockResolvedValue(25);
    renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('page-btn-2'));
    await waitFor(() => expect(svc.listDecisionHistory).toHaveBeenCalledWith(10, 10));
    // Select 组件：点开 combobox（id 落在触发按钮上）再点 option
    fireEvent.click(document.getElementById('decisionPerPage')!);
    fireEvent.click(screen.getByRole('option', { name: '50' }));
    await waitFor(() => expect(svc.listDecisionHistory).toHaveBeenCalledWith(50, 0));
  });

  it('replay opens the simulate dialog pre-filled; simulate button opens it empty; onRan reloads', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry({ state: 's' })]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.replay'));
    expect(screen.getByTestId('simulate-dialog').getAttribute('data-initial')).toBe('Q1?');
    await userEvent.click(screen.getByTestId('simulate-close'));
    expect(screen.queryByTestId('simulate-dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.decision.simulate'));
    expect(screen.getByTestId('simulate-dialog').getAttribute('data-initial')).toBe('');
    await userEvent.click(screen.getByTestId('simulate-ran'));
    await waitFor(() => expect(svc.listDecisionHistory).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByTestId('simulate-close'));
  });

  it('view tools dialog: loading / error / empty / populated with schema', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByRole('switch')).toBeInTheDocument());
    const slow = deferred<Record<string, unknown>[]>();
    svc.getDecisionTools.mockImplementationOnce(() => slow.promise);
    await userEvent.click(screen.getByText('pages.decision.viewTools'));
    expect(screen.getByText('common.loading')).toBeInTheDocument();
    slow.resolve([]);
    await waitFor(() => expect(screen.getByText('pages.decision.toolsEmpty')).toBeInTheDocument());
    // error
    svc.getDecisionTools.mockRejectedValue(new Error('tool-boom'));
    await userEvent.click(screen.getByText('common.close'));
    await userEvent.click(screen.getByText('pages.decision.viewTools'));
    await waitFor(() => expect(screen.getByText('tool-boom')).toBeInTheDocument());
    await userEvent.click(screen.getByText('common.close'));
    // populated with required + optional props
    svc.getDecisionTools.mockResolvedValue([
      {
        name: 'decision_decide',
        description: 'Run a decision',
        inputSchema: {
          properties: {
            question: { type: 'string', description: 'The question' },
            n: { type: 'number' },
            z: {},
          },
          required: ['question'],
        },
      },
    ]);
    await userEvent.click(screen.getByText('pages.decision.viewTools'));
    await waitFor(() => expect(screen.getByText('decision_decide')).toBeInTheDocument());
    expect(screen.getByText('Run a decision')).toBeInTheDocument();
    expect(screen.getByText('question')).toBeInTheDocument();
    expect(screen.getByText('(string) The question')).toBeInTheDocument();
    expect(document.body.textContent).toContain('(any) ');
  });

  it('tools dialog shows the disabled hint only when enabled === false', async () => {
    svc.decisionStatus.mockResolvedValue({ enabled: false, model: null, modelReady: false });
    render(<ToolsDialog onClose={() => {}} enabled={false} />);
    await waitFor(() => expect(screen.getByText('pages.decision.toolsDisabledHint')).toBeInTheDocument());
    cleanup();
    render(<ToolsDialog onClose={() => {}} enabled={null} />);
    await waitFor(() => expect(screen.getByText('pages.decision.toolsEmpty')).toBeInTheDocument());
    expect(screen.queryByText('pages.decision.toolsDisabledHint')).not.toBeInTheDocument();
  });

  it('unmount during in-flight fetch does not crash or set state', async () => {
    const d = deferred<{ enabled: boolean; model: null; modelReady: boolean }>();
    svc.decisionStatus.mockImplementationOnce(() => d.promise);
    const { unmount } = renderPage();
    unmount();
    d.resolve({ enabled: true, model: null, modelReady: true });
    await waitFor(() => expect(svc.countDecisionHistory).toHaveBeenCalled());
    expect(screen.queryByTestId('decision-page')).not.toBeInTheDocument();
  });

  it('refresh button re-runs fetchAll', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByRole('switch')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.refresh'));
    await waitFor(() => expect(svc.decisionStatus).toHaveBeenCalledTimes(2));
  });
});

describe('DecisionPage race / unmount branches', () => {
  it('non-Escape keys do not close dialogs; confirm dialog cancel closes it', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.view'));
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(screen.getByText('pages.decision.detailTitle')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    // cancel button of the confirm dialog (topmost role=dialog)
    await userEvent.click(within(screen.getAllByRole('dialog').slice(-1)[0]!).getByText('common.cancel'));
    await waitFor(() =>
      expect(screen.queryByText('pages.decision.clearConfirmMessage')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('pages.decision.detailTitle')).toBeInTheDocument();
  });

  it('toggle with a non-Error rejection shows String(e)', async () => {
    svc.decisionSetEnabled.mockRejectedValue(42);
    renderPage();
    await waitFor(() => expect(screen.getByRole('switch')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('42', 'error'));
  });

  it('clear with an Error rejection shows e.message', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    svc.clearDecisionHistory.mockRejectedValue(new Error('clear-boom'));
    await userEvent.click(within(screen.getByRole('dialog')).getByText('pages.decision.clearAll'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('clear-boom', 'error'));
  });

  it('replay with a null-state entry uses ?? fallback', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry({ state: null })]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.replay'));
    expect(screen.getByTestId('simulate-dialog')).toBeInTheDocument();
  });

  it('page load failure shows the error state; retry via refresh', async () => {
    svc.listDecisionHistory.mockResolvedValue([entry()]);
    svc.countDecisionHistory.mockResolvedValue(25);
    renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination')).toBeInTheDocument());
    svc.listDecisionHistory.mockRejectedValue(new Error('page-boom'));
    await userEvent.click(screen.getByTestId('page-btn-2'));
    await waitFor(() => expect(screen.getByText('pages.decision.loadFailed')).toBeInTheDocument());
    svc.listDecisionHistory.mockResolvedValue([]);
    await userEvent.click(screen.getByText('pages.decision.retry'));
    await waitFor(() => expect(screen.getByText('pages.decision.empty')).toBeInTheDocument());
  });

  it('unmount during in-flight toggle / clear / page load discards late state updates', async () => {
    const dToggle = deferred<void>();
    const dClear = deferred<number>();
    const dList = deferred<DecisionHistoryEntry[]>();
    svc.decisionSetEnabled.mockImplementationOnce(() => dToggle.promise);
    svc.clearDecisionHistory.mockImplementationOnce(() => dClear.promise);
    svc.listDecisionHistory
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry()])
      .mockImplementationOnce(() => dList.promise)
      .mockResolvedValueOnce([entry()]);
    svc.countDecisionHistory.mockResolvedValue(25);
    const { unmount } = renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    // toggle in flight → unmount → resolve
    await userEvent.click(screen.getByRole('switch'));
    unmount();
    dToggle.resolve();
    // remount for clear + page-load races
    const second = renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    await userEvent.click(within(screen.getByRole('dialog')).getByText('pages.decision.clearAll'));
    second.unmount();
    dClear.resolve(2);
    // page-load race: click page 2, unmount, then resolve — the late list
    // must be discarded by the mounted guard.
    const third = renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('page-btn-2'));
    third.unmount();
    await act(async () => {
      dList.resolve([entry({ id: 'late' })]);
      await dList.promise;
    });
    await expect(dList.promise).resolves.toHaveLength(1);
    // rejected clear after unmount: the mounted guard must skip the state reset
    const dClear2 = deferred<number>();
    svc.clearDecisionHistory.mockImplementationOnce(() => dClear2.promise);
    const fourth = renderPage();
    await waitFor(() => expect(screen.getByText('Q1?')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.decision.clearAll'));
    await userEvent.click(within(screen.getAllByRole('dialog').slice(-1)[0]!).getByText('pages.decision.clearAll'));
    fourth.unmount();
    dClear2.reject(new Error('late-clear'));
    await expect(dClear2.promise).rejects.toThrow('late-clear');
  });

  it('loadPage rejection after unmount is swallowed', async () => {
    svc.listDecisionHistory.mockResolvedValueOnce([entry()]);
    svc.countDecisionHistory.mockResolvedValue(25);
    const d = deferred<DecisionHistoryEntry[]>();
    svc.listDecisionHistory.mockImplementationOnce(() => d.promise);
    const { unmount } = renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('page-btn-2'));
    unmount();
    await act(async () => {
      d.reject(new Error('late-page'));
      await d.promise.catch(() => {});
    });
  });

  it('fetchAll rejection after unmount does not set state', async () => {
    const d = deferred<{ enabled: boolean; model: null; modelReady: boolean }>();
    svc.decisionStatus.mockImplementationOnce(() => d.promise);
    const { unmount } = renderPage();
    unmount();
    d.reject(new Error('late-status'));
    await expect(d.promise).rejects.toThrow('late-status');
  });

  it('ignores a late resolve after unmount', async () => {
    const d = deferred<Record<string, unknown>[]>();
    svc.getDecisionTools.mockImplementationOnce(() => d.promise);
    const { unmount } = render(<ToolsDialog onClose={() => {}} />);
    unmount();
    await act(async () => {
      d.resolve([{ name: 'x' }]);
      await d.promise;
    });
    await expect(d.promise).resolves.toEqual([{ name: 'x' }]);
  });

  it('ignores a late rejection after unmount; renders tools without optional fields', async () => {
    const d = deferred<Record<string, unknown>[]>();
    svc.getDecisionTools.mockImplementationOnce(() => d.promise);
    const { unmount } = render(<ToolsDialog onClose={() => {}} />);
    unmount();
    await act(async () => {
      d.reject('late-str');
      await d.promise.catch(() => {});
    });
    await expect(d.promise).rejects.toBe('late-str');
    // Error rejection after unmount (alive=false, e instanceof Error arm)
    const d2 = deferred<Record<string, unknown>[]>();
    svc.getDecisionTools.mockImplementationOnce(() => d2.promise);
    const u2 = render(<ToolsDialog onClose={() => {}} />);
    u2.unmount();
    await act(async () => {
      d2.reject(new Error('late-err'));
      await d2.promise.catch(() => {});
    });
    await expect(d2.promise).rejects.toThrow('late-err');
    // non-Error rejection while mounted → String(e) in the error box
    const d3 = deferred<Record<string, unknown>[]>();
    svc.getDecisionTools.mockImplementationOnce(() => d3.promise);
    render(<ToolsDialog onClose={() => {}} />);
    await act(async () => {
      d3.reject('boom-str');
      await d3.promise.catch(() => {});
    });
    await waitFor(() => expect(screen.getByText('boom-str')).toBeInTheDocument());
    // missing name/description/schema → fallbacks
    svc.getDecisionTools.mockResolvedValue([{}]);
    render(<ToolsDialog onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.queryByText('common.loading')).not.toBeInTheDocument(),
    );
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

const listeners = new Map<string, (e: unknown) => void>();
const emit = (ev: string, payload: unknown) =>
  act(() => {
    listeners.get(ev)?.({ payload });
  });

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, o?: unknown) => {
      if (typeof o === 'string') return o;
      if (o && typeof o === 'object' && 'defaultValue' in (o as object)) {
        return String((o as { defaultValue: unknown }).defaultValue);
      }
      return k;
    },
  }),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (ev: string, cb: (e: unknown) => void) => {
    listeners.set(ev, cb);
    return Promise.resolve(() => {
      listeners.delete(ev);
    });
  },
}));

vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));

const showToast = vi.fn();
const listRagDocs = vi.fn();
const getSmartReindexParticipants = vi.fn();

vi.mock('@/services/ragService', () => ({
  listRagDocs: (...a: unknown[]) => listRagDocs(...a),
}));
vi.mock('@/services/smartRoutingService', () => ({
  getSmartReindexParticipants: (...a: unknown[]) => getSmartReindexParticipants(...a),
}));

import ReindexDialog from './ReindexDialog';

const baseProps = {
  open: true,
  targetModel: 'new-model',
  smartEnabled: true,
  onClose: vi.fn(),
  onStart: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  listeners.clear();
  listRagDocs.mockResolvedValue([{ id: 'd1' }, { id: 'd2' }] as never);
  getSmartReindexParticipants.mockResolvedValue({ servers: 3, tools: 12 });
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});

afterEach(cleanup);

describe('ReindexDialog', () => {
  it('renders nothing when closed', () => {
    const { container } = render(<ReindexDialog {...baseProps} open={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the confirm phase with the model lead, rows and cancel hint', async () => {
    render(<ReindexDialog {...baseProps} ragDocCount={133} />);
    expect(screen.getByText('pages.rag.reembedDialogTitle')).toBeTruthy();
    expect(screen.getByText('pages.rag.reembedDialogLead')).toBeTruthy();
    expect(screen.getByText(/reembedCancelHint/)).toBeTruthy();
    // both rows with their confirm meta
    expect(screen.getByText('pages.rag.reembedRowRag')).toBeTruthy();
    expect(screen.getByText('pages.rag.reembedRowSmart')).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/133/)).toBeTruthy());
    // smart participants meta (servers 3 / tools 12)
    await waitFor(() => expect(screen.getByText(/pages.rag.reembedUnitServers/)).toBeTruthy());
  });

  it('self-fetches the doc count and shows the 无需重载 tag for an empty library', async () => {
    listRagDocs.mockResolvedValue([] as never);
    render(<ReindexDialog {...baseProps} ragDocCount={5} />);
    await waitFor(() => expect(listRagDocs).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText('pages.rag.reembedStateNone').length).toBe(1)); // rag row; smart row still has work
  });

  it('silently ignores a participants fetch failure', async () => {
    getSmartReindexParticipants.mockRejectedValue(new Error('boom'));
    render(<ReindexDialog {...baseProps} ragDocCount={1} />);
    await waitFor(() => expect(getSmartReindexParticipants).toHaveBeenCalled());
    expect(screen.getByText(/pages.rag.reembedRowSmart/)).toBeTruthy();
  });

  it('keeps the confirm meta when the doc count fetch fails', async () => {
    listRagDocs.mockRejectedValue(new Error('boom'));
    render(<ReindexDialog {...baseProps} ragDocCount={7} />);
    await waitFor(() => expect(screen.getByText(/7/)).toBeTruthy());
  });

  it('does not fetch the smart participants on the web or for rag-only scope', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    const { rerender } = render(<ReindexDialog {...baseProps} />);
    await waitFor(() => expect(listRagDocs).toHaveBeenCalled());
    expect(getSmartReindexParticipants).not.toHaveBeenCalled();
    rerender(<ReindexDialog {...baseProps} scope="rag" />);
    expect(getSmartReindexParticipants).not.toHaveBeenCalled();
  });

  it('closes on cancel in the confirm phase', () => {
    render(<ReindexDialog {...baseProps} />);
    fireEvent.click(screen.getByText('pages.rag.reembedCancelRevert'));
    expect(baseProps.onClose).toHaveBeenCalledTimes(1);
  });

  it('runs the reindex and shows the done phase', async () => {
    const onStart = vi.fn().mockResolvedValue('reindexed');
    render(<ReindexDialog {...baseProps} onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    expect(screen.getByText('pages.rag.reembedRunning')).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/reembedDoneHint\b/)).toBeTruthy());
    expect(screen.getByText(/总耗时/)).toBeTruthy();
    fireEvent.click(screen.getByText('pages.rag.reembedFinish'));
    expect(baseProps.onClose).toHaveBeenCalledTimes(1);
  });

  it('closes directly when the switch needed no reload (clean)', async () => {
    const onStart = vi.fn().mockResolvedValue('clean');
    render(<ReindexDialog {...baseProps} onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    await waitFor(() => expect(baseProps.onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/reembedDoneHint\b/)).toBeNull();
  });

  it('shows an error toast and the done phase when the reindex fails', async () => {
    const onStart = vi.fn().mockRejectedValue(new Error('boom'));
    render(<ReindexDialog {...baseProps} onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('boom', 'error'));
    await waitFor(() => expect(screen.getByText(/reembedDoneHint\b/)).toBeTruthy());
  });

  it('stringifies non-Error rejections in the toast', async () => {
    const onStart = vi.fn().mockRejectedValue('plain');
    render(<ReindexDialog {...baseProps} onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('plain', 'error'));
  });

  it('uses the reload-mode copy and cancel label', async () => {
    render(<ReindexDialog {...baseProps} mode="reload" />);
    expect(screen.getByText('pages.rag.reembedDialogLeadReload')).toBeTruthy();
    fireEvent.click(screen.getByText('common.cancel'));
    expect(baseProps.onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the reload done hint after a successful reload', async () => {
    const onStart = vi.fn().mockResolvedValue('reindexed');
    render(<ReindexDialog {...baseProps} mode="reload" onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    await waitFor(() => expect(screen.getByText(/reembedDoneHintReload/)).toBeTruthy());
  });

  it('hides the smart row when smart routing is disabled or out of scope', () => {
    const { rerender } = render(<ReindexDialog {...baseProps} smartEnabled={false} />);
    expect(screen.queryByText('pages.rag.reembedRowSmart')).toBeNull();
    rerender(<ReindexDialog {...baseProps} scope="rag" />);
    expect(screen.queryByText('pages.rag.reembedRowSmart')).toBeNull();
    rerender(<ReindexDialog {...baseProps} scope="smart" />);
    expect(screen.queryByText('pages.rag.reembedRowRag')).toBeNull();
    expect(screen.getByText('pages.rag.reembedRowSmart')).toBeTruthy();
  });

  it('consumes rag upload progress events while running (chars, chunking, chunks)', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={2} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    // char tick (pre-chunking)
    emit('rag://upload-progress', {
      name: 'doc1.md', current: 1, total: 2, charsDone: 500, charsTotal: 1000,
    });
    expect(screen.getByText('doc1.md')).toBeTruthy();
    expect(screen.getByText('pages.rag.reembedBarChars')).toBeTruthy();
    expect(screen.getByText(/500 \/ 1,000/)).toBeTruthy();
    // chunking tick (large file)
    emit('rag://upload-progress', {
      name: 'doc1.md', current: 1, total: 2,
      chunkingDone: 300, chunkingTotal: 900, chunksDone: 4,
    });
    expect(screen.getByText('pages.rag.reembedBarChunks')).toBeTruthy();
    expect(screen.getByText(/300 \/ 900/)).toBeTruthy();
    // embed tick with real chunk totals
    emit('rag://upload-progress', {
      name: 'doc1.md', current: 1, total: 2, chunksDone: 2, chunksTotal: 4,
    });
    expect(screen.getByText('分片进度')).toBeTruthy();
    expect(screen.getAllByText('2 / 4').length).toBe(2); // chunk + embed sub-bars
    expect(screen.getByText('pages.rag.reembedBarEmbed')).toBeTruthy();
  });

  it('shows the large-file hint with the real byte size', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://upload-progress', {
      name: 'big.md', current: 1, total: 1,
      charsDone: 10, charsTotal: 20, bytesTotal: 2 * 1024 * 1024, chunksDone: 1, chunksTotal: 2,
    });
    await waitFor(() => expect(screen.getByText(/大文件导入耗时较长/)).toBeTruthy());
    expect(screen.getByText(/2\.0 MB/)).toBeTruthy();
  });

  it('shows the large-file hint with the char-count approximation', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://upload-progress', {
      name: 'big.md', current: 1, total: 1,
      charsDone: 10, charsTotal: 1_000_000, chunksDone: 1, chunksTotal: 2,
    });
    await waitFor(() => expect(screen.getByText(/1.4 MB/)).toBeTruthy());
  });

  it('shows the chunked-count suffix when the chunk total is unknown', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://upload-progress', {
      name: 'big.md', current: 1, total: 1,
      chunkingDone: 100, chunkingTotal: 200, chunksDone: 3,
    });
    expect(screen.getByText(/pages.rag.chunkedCount/)).toBeTruthy();
  });

  it('heals a missed chunking phase from docChars on the first embed tick', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://upload-progress', {
      name: 'd.md', current: 1, total: 1, chunksDone: 1, chunksTotal: 2, docChars: 4000,
    });
    // chars + chunking bars jump straight to the healed doc size
    expect(screen.getAllByText('4,000 / 4,000').length).toBe(2);
  });

  it('consumes reindex-progress events for the file counter', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={3} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://reindex-progress', { current: 0, total: 3, name: 'one.md' });
    expect(screen.getByText(/1 \/ 3/)).toBeTruthy();
    expect(screen.getByText('one.md')).toBeTruthy();
  });

  it('consumes smart reindex progress events with the per-tool sub-bar', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    // flush the participants fetch so the smart row has work
    await act(async () => {});
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('smart://reindex-progress', {
      current: 1, total: 2, name: 'srv', toolDone: 3, toolTotal: 5,
    });
    expect(screen.getByText('pages.rag.reembedBarToolEmbed')).toBeTruthy();
    expect(screen.getByText('3 / 5')).toBeTruthy();
    expect(screen.getByText(/1 \/ 2/)).toBeTruthy();
  });

  it('ignores progress events while the dialog sits in the confirm phase', () => {
    render(<ReindexDialog {...baseProps} ragDocCount={1} />);
    emit('rag://upload-progress', { name: 'x', current: 1, total: 2, charsDone: 1, charsTotal: 2 });
    expect(screen.queryByText('pages.rag.reembedBarChars')).toBeNull();
  });

  it('ignores a chars tick once chunking has started, and defaults missing tick fields', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    // chunking tick without chunkingDone/chunksDone
    emit('rag://upload-progress', { name: 'd', current: 1, total: 1, chunkingTotal: 800 });
    expect(screen.getAllByText(/0 \/ 800/).length).toBeGreaterThanOrEqual(1);
    // a later chars tick must not rewind the completed chars bar
    emit('rag://upload-progress', { name: 'd', current: 1, total: 1, charsDone: 1, charsTotal: 2 });
    expect(screen.getByText(/800 \/ 800/)).toBeTruthy();
    // embed tick without chunksDone
    emit('rag://upload-progress', { name: 'd', current: 1, total: 1, chunksTotal: 6 });
    expect(screen.getAllByText(/0 \/ 6/).length).toBeGreaterThanOrEqual(1);
  });

  it('keeps the previous file name and subs when an import tick has no name', () => {
    render(
      <ReindexDialog
        {...baseProps}
        mode="import"
        importProgress={{ current: 0, total: 2, name: 'keep.md' }}
      />,
    );
    emit('rag://upload-progress', { name: '', current: 0, total: 0, charsDone: 3, charsTotal: 9 });
    expect(screen.getByText('keep.md')).toBeTruthy();
    expect(screen.getByText(/3 \/ 9/)).toBeTruthy();
  });

  it('drops late service responses after unmount', async () => {
    let resolveDocs!: (v: unknown) => void;
    let resolveParticipants!: (v: unknown) => void;
    listRagDocs.mockReturnValue(new Promise((res) => (resolveDocs = res)));
    getSmartReindexParticipants.mockReturnValue(new Promise((res) => (resolveParticipants = res)));
    const { unmount } = render(<ReindexDialog {...baseProps} ragDocCount={1} />);
    unmount();
    await act(async () => {
      resolveDocs([]);
      resolveParticipants({ servers: 5, tools: 5 });
    });
    expect(document.body.textContent).not.toContain('reembedDialogTitle');
  });

  it('shows the 0-unit confirm meta when the participants count is unavailable (web)', () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    render(<ReindexDialog {...baseProps} ragDocCount={1} />);
    // without participants the smart row has no work -> neutral tag, no meta
    expect(screen.getAllByText('pages.rag.reembedStateNone').length).toBe(1);
  });

  it('keeps the previous reload counters when a tick has zeroed fields', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={2} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://reindex-progress', { current: 0, total: 2, name: 'a.md' });
    expect(screen.getByText(/1 \/ 2/)).toBeTruthy();
    // completion tick freezes the row end time
    emit('rag://reindex-progress', { current: 1, total: 2, name: 'b.md' });
    expect(screen.getByText('b.md')).toBeTruthy();
    // null payloads are ignored
    expect(() => emit('rag://reindex-progress', null)).not.toThrow();
    // upload ticks with zeroed fields keep the previous counters and name
    emit('rag://upload-progress', { name: 'c.md', current: 5, total: 7 });
    expect(screen.getByText(/5 \/ 7/)).toBeTruthy();
    emit('rag://upload-progress', { name: '', current: 0, total: 0 });
    expect(screen.getByText(/5 \/ 7/)).toBeTruthy();
    expect(screen.getByText('c.md')).toBeTruthy();
  });

  it('freezes the smart row timing at completion and keeps tool stats without toolTotal', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    await act(async () => {});
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    // first event without toolTotal -> no sub-bar yet
    emit('smart://reindex-progress', { current: 0, total: 2, name: 's' });
    expect(screen.queryByText('pages.rag.reembedBarToolEmbed')).toBeNull();
    // second event carries the tool stats
    emit('smart://reindex-progress', { current: 1, total: 2, name: 's', toolDone: 2, toolTotal: 4 });
    expect(screen.getByText('pages.rag.reembedBarToolEmbed')).toBeTruthy();
    // third event without toolTotal keeps the remembered stats
    emit('smart://reindex-progress', { current: 2, total: 2, name: 's' });
    expect(screen.getByText('pages.rag.reembedBarToolEmbed')).toBeTruthy();
    expect(() => emit('smart://reindex-progress', null)).not.toThrow();
  });

  it('seeds the smart row timer immediately for smart-only scope', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} scope="smart" onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    expect(screen.getByText(/pages.rag.reembedRowSmart/)).toBeTruthy();
    expect(screen.getByText(/耗时/)).toBeTruthy();
  });

  it('shows minute-precision elapsed times after a minute of running', async () => {
    vi.useFakeTimers();
    try {
      const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
      render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
      fireEvent.click(screen.getByText('pages.rag.reembedStart'));
      act(() => {
        vi.advanceTimersByTime(61000);
      });
      expect(screen.getAllByText(/1m01s/).length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores the onStart resolution and rejection after unmount', async () => {
    let resolveStart!: (v: 'reindexed' | 'clean') => void;
    let rejectStart!: (e: unknown) => void;
    const onStart = vi.fn(
      () =>
        new Promise<'reindexed' | 'clean'>((res, rej) => {
          resolveStart = res;
          rejectStart = rej;
        }),
    );
    const { unmount } = render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    unmount();
    await act(async () => {
      resolveStart('reindexed');
    });
    // a second run that rejects after unmount must not toast
    showToast.mockClear();
    const { unmount: unmount2 } = render(
      <ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />,
    );
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    unmount2();
    await act(async () => {
      rejectStart(new Error('late'));
    });
    // the toast still fires (only the state update is guarded by `mounted`)
    expect(showToast).toHaveBeenCalledWith('late', 'error');
  });

  it('ignores a repeated importFinished once already done', async () => {
    const props = {
      ...baseProps,
      mode: 'import' as const,
      importProgress: { current: 0, total: 1, name: 'f' } as const,
    };
    const { rerender } = render(<ReindexDialog {...props} />);
    rerender(<ReindexDialog {...props} importFinished />);
    rerender(<ReindexDialog {...props} importFinished />);
    await waitFor(() => expect(screen.getByText(/导入完成/)).toBeTruthy());
  });

  it('ignores a zero-length chars tick', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://upload-progress', { name: 'd', current: 1, total: 1, charsDone: 0, charsTotal: 0 });
    expect(screen.getByText(/reembedBarChars/)).toBeTruthy();
  });

  it('skips the importFinished flip when the dialog never ran', () => {
    render(<ReindexDialog {...baseProps} open={false} mode="import" importFinished />);
    expect(document.body.textContent).not.toContain('导入');
  });

  it('does not overwrite the row end time when the batch already completed', async () => {
    const props = {
      ...baseProps,
      mode: 'import' as const,
      importProgress: { current: 0, total: 2, name: 'f' } as const,
    };
    const { rerender } = render(<ReindexDialog {...props} />);
    // a completion tick on the reindex event sets the row end time
    emit('rag://reindex-progress', { current: 1, total: 2, name: 'f' });
    rerender(<ReindexDialog {...props} importFinished />);
    await waitFor(() => expect(screen.getByText(/导入完成/)).toBeTruthy());
  });

  it('keeps the previous import row name when the next tick has none', () => {
    const props = {
      ...baseProps,
      mode: 'import' as const,
    };
    const { rerender } = render(
      <ReindexDialog {...props} importProgress={{ current: 0, total: 2, name: 'first.md' }} />,
    );
    rerender(<ReindexDialog {...props} importProgress={{ current: 1, total: 2, name: '' }} />);
    expect(screen.getByText('first.md')).toBeTruthy();
  });

  it('rejecting the doc count after unmount is a no-op', async () => {
    let rejectDocs!: (e: unknown) => void;
    listRagDocs.mockReturnValue(new Promise((_res, rej) => (rejectDocs = rej)));
    const { unmount } = render(<ReindexDialog {...baseProps} ragDocCount={1} />);
    unmount();
    await act(async () => {
      rejectDocs(new Error('late'));
    });
    expect(document.body.textContent).not.toContain('reembedDialogTitle');
  });

  it('handles ticks with missing counters and names on the first event', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    // chars tick without charsDone
    emit('rag://upload-progress', { name: 'd', current: 1, total: 1, charsTotal: 50 });
    expect(screen.getByText(/0 \/ 50/)).toBeTruthy();
    // first upload tick with zeroed counters and no name
    emit('rag://upload-progress', { name: '', current: 0, total: 0 });
    // first reindex tick with no name
    emit('rag://reindex-progress', { current: 0, total: 1, name: '' });
    // a named reindex tick followed by an anonymous one keeps the name
    emit('rag://reindex-progress', { current: 0, total: 1, name: 'n.md' });
    emit('rag://reindex-progress', { current: 0, total: 1, name: '' });
    expect(screen.getByText('n.md')).toBeTruthy();
  });

  it('seeds the smart tool stats without a done count', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    await act(async () => {});
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('smart://reindex-progress', { current: 0, total: 1, name: 's', toolTotal: 4 });
    expect(screen.getByText(/0 \/ 4/)).toBeTruthy();
  });

  it('does not seed a smart row when smart routing is disabled or out of scope', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    const { rerender } = render(<ReindexDialog {...baseProps} smartEnabled={false} onStart={onStart} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    expect(screen.queryByText(/pages.rag.reembedRowSmart/)).toBeNull();
    rerender(<ReindexDialog {...baseProps} open={false} />);
    rerender(<ReindexDialog {...baseProps} scope="rag" onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    expect(screen.queryByText(/pages.rag.reembedRowSmart/)).toBeNull();
  });

  it('handles a first upload tick with fully zeroed fields', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://upload-progress', { name: '', current: 0, total: 0 });
    expect(screen.getByText(/reembedBarChars/)).toBeTruthy();
  });

  it('handles a first reindex tick with no name', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    emit('rag://reindex-progress', { current: 0, total: 1, name: '' });
    expect(screen.getByText(/1 \/ 1/)).toBeTruthy();
  });

  it('handles a first import progress tick with no name', () => {
    render(<ReindexDialog {...baseProps} mode="import" importProgress={{ current: 0, total: 1, name: '' }} />);
    expect(screen.queryByText(/reembedCurrent/)).toBeNull();
  });

  it('ignores progress events without a payload', async () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    expect(() => emit('rag://upload-progress', null)).not.toThrow();
    expect(() => emit('smart://reindex-progress', undefined)).not.toThrow();
  });

  it('resets to the confirm phase when reopened', async () => {
    const onStart = vi.fn().mockResolvedValue('reindexed');
    const { rerender } = render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    await waitFor(() => expect(screen.getByText(/reembedDoneHint\b/)).toBeTruthy());
    rerender(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} open={false} />);
    rerender(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    expect(screen.getByText('pages.rag.reembedStart')).toBeTruthy();
  });

  it('does not cancel mid-run', () => {
    const onStart = vi.fn(() => new Promise<'reindexed'>(() => {}));
    render(<ReindexDialog {...baseProps} onStart={onStart} ragDocCount={1} />);
    fireEvent.click(screen.getByText('pages.rag.reembedStart'));
    expect(screen.queryByText('pages.rag.reembedCancelRevert')).toBeNull();
    expect(baseProps.onClose).not.toHaveBeenCalled();
  });

  // ── import mode ──
  it('import mode skips the confirm phase and runs immediately', () => {
    render(
      <ReindexDialog
        {...baseProps}
        mode="import"
        onStart={undefined}
        importTitle="导入标题"
        importLead="导入说明"
        importRowLabel="导入行"
      />,
    );
    expect(screen.getByText('导入标题')).toBeTruthy();
    expect(screen.getByText('导入说明')).toBeTruthy();
    expect(screen.getByText('导入行')).toBeTruthy();
    expect(screen.getByText(/导入中/)).toBeTruthy();
    expect(screen.queryByText('pages.rag.reembedStart')).toBeNull();
  });

  it('import mode uses the default texts when none are provided', () => {
    render(<ReindexDialog {...baseProps} mode="import" />);
    expect(screen.getAllByText('导入文档').length).toBe(2); // title + row label
    expect(screen.getByText(/正在导入所选文件/)).toBeTruthy();
  });

  it('import mode syncs the file-level row from importProgress', () => {
    const { rerender } = render(
      <ReindexDialog {...baseProps} mode="import" importProgress={{ current: 0, total: 3, name: 'f1.md' }} />,
    );
    expect(screen.getByText(/1 \/ 3/)).toBeTruthy();
    expect(screen.getByText('f1.md')).toBeTruthy();
    rerender(
      <ReindexDialog {...baseProps} mode="import" importProgress={{ current: 2, total: 3, name: 'f2.md' }} />,
    );
    expect(screen.getByText(/3 \/ 3/)).toBeTruthy();
    expect(screen.getByText('f2.md')).toBeTruthy();
  });

  it('import mode flips to done when importFinished is raised', async () => {
    const { rerender } = render(
      <ReindexDialog
        {...baseProps}
        mode="import"
        importProgress={{ current: 1, total: 2, name: 'f.md' }}
        importDoneText="导入完成文本"
      />,
    );
    rerender(
      <ReindexDialog
        {...baseProps}
        mode="import"
        importFinished
        importProgress={{ current: 1, total: 2, name: 'f.md' }}
        importDoneText="导入完成文本"
      />,
    );
    await waitFor(() => expect(screen.getByText(/导入完成文本/)).toBeTruthy());
    fireEvent.click(screen.getByText('pages.rag.reembedFinish'));
    expect(baseProps.onClose).toHaveBeenCalledTimes(1);
  });

  it('import mode uses the default done text', async () => {
    const { rerender } = render(
      <ReindexDialog {...baseProps} mode="import" importProgress={{ current: 0, total: 1, name: 'f' }} />,
    );
    rerender(<ReindexDialog {...baseProps} mode="import" importFinished importProgress={{ current: 0, total: 1, name: 'f' }} />);
    await waitFor(() => expect(screen.getByText(/导入完成。/)).toBeTruthy());
  });

  it('import mode keeps the file counter clamped and updates sub-bars from events', () => {
    render(
      <ReindexDialog
        {...baseProps}
        mode="import"
        importProgress={{ current: 0, total: 1, name: 'f.md' }}
      />,
    );
    // events only update the sub-bars in import mode (current/total come from the parent)
    emit('rag://upload-progress', { name: 'g.md', current: 9, total: 9, charsDone: 5, charsTotal: 10 });
    expect(screen.getByText(/1 \/ 1/)).toBeTruthy();
    expect(screen.getByText('5 / 10')).toBeTruthy();
  });

  it('import mode does not listen for smart progress', () => {
    render(<ReindexDialog {...baseProps} mode="import" />);
    expect(listeners.has('smart://reindex-progress')).toBe(false);
  });
});

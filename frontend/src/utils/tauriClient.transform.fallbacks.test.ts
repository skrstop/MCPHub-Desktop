import { describe, expect, it } from 'vitest';
import { transformTauriResponse } from './tauriClient';

describe('transformTauriResponse: remaining fallback branches', () => {
  it('treats falsy non-null results for Option commands as not-found', () => {
    expect(transformTauriResponse('get_server', 0)).toEqual({ success: false, message: 'Server not found' });
  });

  it('applies activity-stats defaults for missing fields', () => {
    expect(transformTauriResponse('get_activity_stats', {})).toEqual({
      success: true,
      data: { totalCalls: 0, successCount: 0, errorCount: 0, avgDuration: 0 },
    });
  });

  it('applies cleanup defaults for missing fields', () => {
    expect(transformTauriResponse('cleanup_activity_logs', {})).toEqual({
      success: true,
      data: { deletedCount: 0, cutoffDate: '' },
    });
  });

  it('applies tool-activity defaults for missing data/pageSize', () => {
    const r = transformTauriResponse('get_tool_activities', { page: 1, total: 0 }) as {
      data: unknown[];
      pagination: Record<string, unknown>;
    };
    expect(r.data).toEqual([]);
    expect(r.pagination.totalPages).toBe(1);
  });

  it('applies filter-option defaults for missing fields', () => {
    expect(transformTauriResponse('get_activity_filter_options', {})).toEqual({
      success: true,
      data: { options: [], total: 0, page: 1, pageSize: 50 },
    });
  });

  it('passes arrays through get_activity_filters', () => {
    expect(transformTauriResponse('get_activity_filters', ['a'])).toEqual({
      success: true,
      data: ['a'],
    });
  });

  it('skips non-string primitive content items when extracting errors', () => {
    const r = transformTauriResponse('call_tool', {
      isError: true,
      content: [42, { type: 'text', text: 'real' }],
    }) as { message: string };
    expect(r.message).toBe('real');
  });

  it('derives search_servers defaults from the mapped items', () => {
    const r = transformTauriResponse('search_servers', {
      items: [{ config: { name: 's' }, status: {} }],
    }) as Record<string, unknown>;
    expect(r).toMatchObject({ total: 1, page: 1, pageSize: 1 });
  });
});

describe('transformTauriResponse: void server commands with results', () => {
  it('returns bare success for non-null results', () => {
    expect(transformTauriResponse('delete_server', 'ok')).toEqual({ success: true });
    expect(transformTauriResponse('toggle_server', 'ok')).toEqual({ success: true });
    expect(transformTauriResponse('reload_server', 'ok')).toEqual({ success: true });
  });
});

describe('transformTauriResponse: more field fallbacks', () => {
  it('derives an empty name when neither config nor status provide one', () => {
    const [srv] = (transformTauriResponse('list_servers', [{ config: {}, status: {} }]) as {
      data: Array<Record<string, unknown>>;
    }).data;
    expect(srv.name).toBe('');
  });

  it('stringifies non-string activity input/output and defaults duration', () => {
    const r = transformTauriResponse('get_tool_activities', {
      data: [{ id: '1', input: 'raw-in', output: { b: 2 } }],
      page: 1,
      pageSize: 1,
      total: 1,
    }) as { data: Array<Record<string, unknown>> };
    expect(r.data[0]).toMatchObject({ input: 'raw-in', output: '{"b":2}', duration: 0 });
  });
});

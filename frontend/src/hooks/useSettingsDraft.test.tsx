// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSettingsDraft } from './useSettingsDraft';

type Cfg = { apiKey: string; baseUrl: string; limit: number };

const remote: Cfg = { apiKey: 'k1', baseUrl: 'http://a', limit: 5 };

describe('useSettingsDraft', () => {
  it('初始 values 等于远端值，非 dirty', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    expect(result.current.values).toEqual(remote);
    expect(result.current.dirty).toBe(false);
    expect(result.current.dirtyFields).toEqual({});
  });

  it('setField 更新草稿并标记 dirty', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => result.current.setField('apiKey', 'k2'));
    expect(result.current.values.apiKey).toBe('k2');
    expect(result.current.values.baseUrl).toBe('http://a');
    expect(result.current.dirty).toBe(true);
    expect(result.current.dirtyFields).toEqual({ apiKey: 'k2' });
  });

  it('远端刷新不冲掉草稿（values = remote + draft 覆盖）', () => {
    const { result, rerender } = renderHook(
      ({ r }: { r: Cfg }) => useSettingsDraft<Cfg>(r),
      { initialProps: { r: remote } },
    );
    act(() => result.current.setField('apiKey', 'draft-key'));
    rerender({ r: { ...remote, baseUrl: 'http://b', limit: 9 } });
    expect(result.current.values).toEqual({
      apiKey: 'draft-key', // 草稿保留
      baseUrl: 'http://b', // 远端新值透出
      limit: 9,
    });
  });

  it('编辑回原值后 dirty 归零（Object.is 逐字段比较）', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => result.current.setField('apiKey', 'x'));
    expect(result.current.dirty).toBe(true);
    act(() => result.current.setField('apiKey', 'k1'));
    expect(result.current.dirty).toBe(false);
    expect(result.current.dirtyFields).toEqual({});
  });

  it('commit 清空全部草稿，远端新值经 props 透出', () => {
    const { result, rerender } = renderHook(
      ({ r }: { r: Cfg }) => useSettingsDraft<Cfg>(r),
      { initialProps: { r: remote } },
    );
    act(() => {
      result.current.setField('apiKey', 'k2');
      result.current.setField('limit', 7);
    });
    // 保存成功：context 更新远端值并 commit
    const saved: Cfg = { apiKey: 'k2', baseUrl: 'http://a', limit: 7 };
    act(() => result.current.commit(saved));
    rerender({ r: saved });
    expect(result.current.dirty).toBe(false);
    expect(result.current.values).toEqual(saved);
  });

  it('commitFields 只清指定字段，其余草稿保留', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => {
      result.current.setField('apiKey', 'k2');
      result.current.setField('baseUrl', 'http://draft');
    });
    act(() => result.current.commitFields(['apiKey']));
    expect(result.current.values.apiKey).toBe('k1'); // 已保存字段回到远端值
    expect(result.current.values.baseUrl).toBe('http://draft'); // 未保存草稿保留
    expect(result.current.dirty).toBe(true);
  });

  it('epoch 守卫：保存 in-flight 期间的新编辑不被 commit 冲掉', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => result.current.setField('apiKey', 'saved'));
    const epoch = result.current.beginSave();
    // 保存 in-flight 期间用户继续键入
    act(() => result.current.setField('apiKey', 'typed-during-save'));
    act(() => result.current.commit({ ...remote, apiKey: 'saved' }, epoch));
    expect(result.current.values.apiKey).toBe('typed-during-save');
    expect(result.current.dirty).toBe(true);
  });

  it('epoch 未变时 commit 正常清空', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => result.current.setField('apiKey', 'k2'));
    const epoch = result.current.beginSave();
    act(() => result.current.commit({ ...remote, apiKey: 'k2' }, epoch));
    expect(result.current.dirty).toBe(false);
  });

  it('epoch 守卫同样作用于 commitFields', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => result.current.setField('apiKey', 'k2'));
    const epoch = result.current.beginSave();
    act(() => result.current.setField('apiKey', 'k3'));
    act(() => result.current.commitFields(['apiKey'], epoch));
    expect(result.current.values.apiKey).toBe('k3');
  });

  it('discard 放弃全部草稿', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => {
      result.current.setField('apiKey', 'k2');
      result.current.setField('limit', 7);
    });
    act(() => result.current.discard());
    expect(result.current.values).toEqual(remote);
    expect(result.current.dirty).toBe(false);
  });

  it('patchFields 原子更新多个字段', () => {
    const { result } = renderHook(() => useSettingsDraft<Cfg>(remote));
    act(() => result.current.patchFields({ apiKey: 'k2', limit: 8 }));
    expect(result.current.values).toEqual({ apiKey: 'k2', baseUrl: 'http://a', limit: 8 });
    expect(result.current.dirtyFields).toEqual({ apiKey: 'k2', limit: 8 });
  });
});

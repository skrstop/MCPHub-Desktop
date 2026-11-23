import { useCallback, useMemo, useRef, useState } from 'react';

/**
 * 设置草稿机制（桌面自有实现，采纳 origin #1521 的想法、未镜像其代码）。
 *
 * 解决的问题：表单值直接绑定远端配置时，同一分区内一个「即时保存」型开关
 * 触发远端刷新，会把用户尚未保存的文本输入整体冲掉。
 *
 * 机制：本地草稿只记录用户显式编辑过的字段；显示值 = 远端最新值 + 草稿覆盖。
 * 远端刷新只更新底下的远端值，草稿字段不受影响；dirty 表示有未保存更改。
 */

export interface SettingsDraftController<T extends Record<string, unknown>> {
  /** 当前生效的表单值：用户草稿合并到远端最新值之上。 */
  values: T;
  /** 是否存在与远端不同的未保存编辑。 */
  dirty: boolean;
  /** 与远端实际不同的草稿字段。 */
  dirtyFields: Partial<T>;
  /** 更新单个草稿字段。 */
  setField: <K extends keyof T>(key: K, value: T[K]) => void;
  /** 原子更新多个草稿字段。 */
  patchFields: (patch: Partial<T>) => void;
  /** 放弃全部本地编辑，回到远端最新值。 */
  discard: () => void;
  /** 保存成功后调用：清空全部草稿。传入 beginSave() 纪元可守卫 in-flight 编辑。 */
  commit: (remote: T, epoch?: number) => void;
  /** 字段级保存成功后调用：仅清除指定字段的草稿（其余字段未保存编辑保留）。
   *  传入 beginSave() 返回的纪元可守卫：保存 in-flight 期间有新编辑则不清。 */
  commitFields: (keys: Array<keyof T>, epoch?: number) => void;
  /** 保存发起前调用：记录当前编辑纪元，供 commit/commitFields 守卫。 */
  beginSave: () => number;
}

export function useSettingsDraft<T extends Record<string, unknown>>(
  remote: T,
): SettingsDraftController<T> {
  const [draft, setDraft] = useState<Partial<T>>({});

  // 显示值 = 远端最新值 + 草稿覆盖。base 不单独持有：远端刷新始终透出，
  // 只有用户显式编辑过的字段（draft）覆盖在其上——远端更新永不冲掉草稿。
  const values = useMemo(() => ({ ...remote, ...draft }), [remote, draft]);

  const dirtyFields = useMemo(() => {
    const dirty: Partial<T> = {};
    for (const key of Object.keys(draft) as Array<keyof T>) {
      if (!Object.is(draft[key], remote[key])) {
        dirty[key] = draft[key];
      }
    }
    return dirty;
  }, [draft, remote]);

  // 编辑纪元：每次草稿编辑递增。保存发起时记录，成功后仅当纪元未变
  // （保存 in-flight 期间无新键入）才清草稿——否则 in-flight 击键会被冲掉。
  const editEpochRef = useRef(0);

  const setField = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
    editEpochRef.current += 1;
    setDraft((prev) => ({ ...prev, [key]: value }));
  }, []);

  const patchFields = useCallback((patch: Partial<T>) => {
    editEpochRef.current += 1;
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const beginSave = useCallback(() => editEpochRef.current, []);

  const discard = useCallback(() => {
    setDraft({});
  }, []);

  const commit = useCallback((_remote: T, epoch?: number) => {
    if (epoch !== undefined && editEpochRef.current !== epoch) return;
    setDraft({});
  }, []);

  const commitFields = useCallback((keys: Array<keyof T>, epoch?: number) => {
    if (epoch !== undefined && editEpochRef.current !== epoch) return;
    setDraft((prev) => {
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  }, []);

  return {
    values,
    dirty: Object.keys(dirtyFields).length > 0,
    dirtyFields,
    setField,
    patchFields,
    discard,
    commit,
    commitFields,
    beginSave,
  };
}

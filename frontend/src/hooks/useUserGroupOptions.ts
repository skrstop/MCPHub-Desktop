// #1777 候选用户组名加载（Add/Edit 用户表单与 ServerForm 三处共用，禁复制 fetch）。
import { useCallback, useEffect, useState } from 'react';
import { listUserGroups } from '@/services/userGroupService';

export function useUserGroupOptions(): {
  options: string[];
  loading: boolean;
  error: boolean;
  reload: () => void;
} {
  const [options, setOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(false);
      try {
        const r = await listUserGroups();
        if (cancelled) return;
        if (r?.success && Array.isArray(r.data)) {
          setOptions(r.data.map((g) => g.name));
        } else {
          setError(true);
        }
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { options, loading, error, reload };
}

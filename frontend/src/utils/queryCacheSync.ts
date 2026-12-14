/**
 * Cross-section sync for the query-embedding-cache config
 * (`systemConfig.mv.queryEmbeddingCache`): the 【向量模型】card and the
 * 【数据清理】redundant entry edit the SAME config and must stay in sync even
 * when both sections are mounted at once (settings page keeps them rendered
 * together), without re-fetching the whole config on every keystroke.
 */
export interface QueryCacheConfig {
  enabled: boolean;
  ttlSecs: number;
}

const EVENT = 'mv-query-cache-config-changed';

export function emitQueryCacheChange(detail: QueryCacheConfig): void {
  window.dispatchEvent(new CustomEvent<QueryCacheConfig>(EVENT, { detail }));
}

/** Subscribe to config changes made by the other section; returns the unsubscribe. */
export function onQueryCacheChange(handler: (detail: QueryCacheConfig) => void): () => void {
  const listener = (e: Event) => {
    const d = (e as CustomEvent<QueryCacheConfig>).detail;
    if (d && typeof d.enabled === 'boolean' && typeof d.ttlSecs === 'number') handler(d);
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

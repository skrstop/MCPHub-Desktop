/** T15.9（上游 #1882）：marketplace base URL 归一（前端镜像 Rust 版）。
 *
 * 桌面适配：上游仅接受 https；桌面 Tauri 模式 base 为
 * `http://localhost:<port>`，故对回环主机放行 http，其余主机仍强制 https，
 * 并拒绝 userinfo / `?#$` / 链路本地 / 元数据主机。
 */
export function marketplaceBase(raw?: string): string | undefined {
  if (!raw || /[?#$]/.test(raw)) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.username || url.password) return undefined;
  const host = url.hostname;
  const isLoopback =
    host === 'localhost' ||
    host === '[::1]' ||
    /^127\./.test(host) ||
    host === '::1';
  if (url.protocol === 'https:') {
    // fallthrough — link-local/metadata hosts still rejected below
  } else if (url.protocol === 'http:' && isLoopback) {
    // desktop local-first allowance
  } else {
    return undefined;
  }
  if (
    host.startsWith('169.254.') ||
    host === 'metadata.google.internal' ||
    /^fe[89ab]/.test(host.replace(/^\[|\]$/g, ''))
  ) {
    return undefined;
  }
  return url.href.replace(/\/+$/, '');
}

// ── T16.3（上游 #1883 marketplaceBase.ts 扩展）──────────────────────────────

/** 插件发布名合法性：≤48、小写字母/数字/单词间单连词符、Windows 保留名拒。 */
export function validPluginName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 48 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value)
  );
}

type MarketplaceGroup = { name: string; pluginName?: string };

/** 分组发布名：显式 pluginName 优先；否则分组名 NFKD → 去音符 → 小写 →
 * 非字母数字折叠为 '-' → 截 48 → 去尾 '-'。非法返回空串。 */
export function marketplacePluginName(group: MarketplaceGroup): string {
  if (group.pluginName !== undefined) {
    return validPluginName(group.pluginName) ? group.pluginName : '';
  }
  const nfkd = group.name.normalize('NFKD');
  // 去 \p{M}（组合音符标记）。
  const stripped = nfkd.replace(/\p{M}/gu, '');
  const folded = stripped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 48)
    .replace(/-$/, '');
  return validPluginName(folded) ? folded : '';
}

/** 派生名冲突集合（同名 → 均不发布）。 */
export function conflictingPluginNames(groups: readonly MarketplaceGroup[]): Set<string> {
  const seen = new Set<string>();
  const conflicts = new Set<string>();
  for (const group of groups) {
    const name = marketplacePluginName(group);
    if (seen.has(name)) conflicts.add(name);
    seen.add(name);
  }
  return conflicts;
}

/** #1930：生成插件无预注册客户端——authorization 头 + OAuth 开 +
 * 动态注册开 + 免鉴权 → 客户端应走 OAuth（省略静态凭据头）。 */
export function usesMarketplaceOAuth(
  header: string,
  oauth: {
    enabled?: boolean;
    dynamicRegistration?: { enabled?: boolean; requiresAuthentication?: boolean };
  },
): boolean {
  const registration = oauth.dynamicRegistration;
  return (
    header.trim().toLowerCase() === 'authorization' &&
    oauth.enabled === true &&
    registration?.enabled === true &&
    !registration.requiresAuthentication
  );
}

/** #1711：jsonBodyLimit 语法与范围（与 Rust `parse_body_limit_value` / 保存校验三方同步；
 *  改语法必须三处同改）。UI 比 Rust 略严（拒指数/带符号/省略整数位），定案可接受。 */

/** 语法正则（导出供组件复用做即时校验提示）。 */
export const JSON_BODY_LIMIT_PATTERN = /^(\d+(\.\d+)?)\s*(b|kb|mb|gb)?$/i;

/** 边界常量（字节）。与 Rust `BODY_LIMIT_MIN_BYTES` / `BODY_LIMIT_MAX_BYTES` 同值。 */
export const JSON_BODY_LIMIT_MIN_BYTES = 1024; // 1kb
export const JSON_BODY_LIMIT_MAX_BYTES = 100 * 1024 * 1024; // 100mb

/** 单位表：长后缀在前（防 "b" 抢配 "kb"）；加单位 = 加一行。 */
const UNITS: ReadonlyArray<readonly [string, number]> = [
  ['gb', 1024 * 1024 * 1024],
  ['mb', 1024 * 1024],
  ['kb', 1024],
  ['b', 1],
];

/**
 * 解析为字节数（语法不符 / 非有限 / 负数 / 超界 → null）。
 * 小数按字节向下取整，与 Rust `bytes as usize` 同口径。
 */
export function parseJsonBodyLimitBytes(input: string): number | null {
  const m = JSON_BODY_LIMIT_PATTERN.exec(input.trim());
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const suffix = (m[3] ?? 'b').toLowerCase(); // 无后缀按 "b"
  const unit = UNITS.find(([s]) => s === suffix);
  if (!unit) return null;
  const bytes = Math.floor(num * unit[1]);
  // 超界一律 null（不 saturate、不静默 clamp）
  if (bytes > Number.MAX_SAFE_INTEGER) return null;
  return bytes;
}

/** 保存端前置校验：语法合法且落在 1kb–100mb 之间。空串也拒。 */
export function isValidJsonBodyLimit(input: string): boolean {
  const bytes = parseJsonBodyLimitBytes(input);
  return (
    bytes !== null &&
    bytes >= JSON_BODY_LIMIT_MIN_BYTES &&
    bytes <= JSON_BODY_LIMIT_MAX_BYTES
  );
}

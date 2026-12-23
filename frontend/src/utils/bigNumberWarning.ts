/**
 * 扫描 JSON 文本中绝对值 > 2^53 的整数字面量（JSON.parse 会静默丢精度）。
 * 先剥掉字符串字面量内容，再按数字 token 逐个 BigInt 比较；
 * 小数/指数的组成数段不算整数字面量：前邻 '.' 或前邻 'e'/'E'（指数尾，如 1e9007199254740993
 * 的 9007199254740993）排除，后邻 '.'/'e'/'E'（如 1.5 的 1、1e3 的 1）也排除。
 * 阈值 = 2^53（恰 2^53 不命中；2^53+1 命中）；负字面量按绝对值比较。
 * 返回命中的字面量文本列表（空 = 无警告；保留原文含负号）。
 */
export const findUnsafeIntegerLiterals = (jsonText: string): string[] => {
  const stripped = jsonText.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const out: string[] = [];
  const LIMIT = 2n ** 53n;
  for (const m of stripped.matchAll(/(?<![\d."eE])(-?\d+)(?![\d.eE])/g)) {
    const v = BigInt(m[0]);
    const abs = v < 0n ? -v : v;
    if (abs > LIMIT) out.push(m[0]);
  }
  return out;
};

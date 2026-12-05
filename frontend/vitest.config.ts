import { defineConfig } from 'vitest/config';
import path from 'path';

// 全量测试稳健化：满载/外部负载下个别重型用例会超出默认 5s 超时，
// 统一提高到 60s（100 轮验证中 4 轮因机器外部负载尖峰导致 20s 超时
// 误报——RagPage 系重型文件在减速 2-16x 时需要更大余量；真挂起仍在
// 60s 被抓）。worker 数上限收敛以降低资源竞争。
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 60000,
    hookTimeout: 60000,
    maxWorkers: 8,
    minWorkers: 2,
  },
});

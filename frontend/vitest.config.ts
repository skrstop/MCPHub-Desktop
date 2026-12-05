import { defineConfig } from 'vitest/config';
import path from 'path';

// 全量测试稳健化：满载/外部负载下个别重型用例会超出默认 5s 超时，
// 统一提高到 20s；worker 数上限收敛以降低资源竞争（50 轮串行全量验证）。
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 20000,
    hookTimeout: 20000,
    maxWorkers: 8,
    minWorkers: 2,
  },
});

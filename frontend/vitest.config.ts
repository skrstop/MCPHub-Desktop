import { defineConfig } from 'vitest/config';
import path from 'path';

// 全量测试稳健化：满载/外部负载下个别重型用例会超出默认 5s 超时，
// 统一提高到 60s（100 轮验证中 4 轮因机器外部负载尖峰导致 20s 超时
// 误报——RagPage 系重型文件在减速 2-16x 时需要更大余量；真挂起仍在
// 60s 被抓）。worker 数上限收敛以降低资源竞争。
// 50 轮验证第 29 轮：负载尖峰（减速 17x）下 8 workers 与外部负载争抢，
// 连 5s waitFor 都撞穿——maxWorkers 8→4 降低争抢敏感度。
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
    maxWorkers: 4,
    minWorkers: 2,
    // waitFor 默认 1000ms 超时对含 250ms 防抖/1000ms 轮询的组件链太紧
    // （100 轮第 16/27 轮根因）。全局放宽到 5s，个别文件无需各自 configure。
    setupFiles: ['./src/test/waitForTimeout.ts'],
  },
});

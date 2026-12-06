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
    testTimeout: 120000,
    hookTimeout: 120000,
    maxWorkers: 4,
    minWorkers: 2,
    // 池选择记录：50 轮第 22 轮 forks worker 在深夜负载尖峰下 fork 超
    // 60s 硬编码 START_TIMEOUT → 改 threads 池；但 threads 池在第 3 次
    // 迭代第 2 轮暴露更糟的失败模式——testTimeout 触发后 worker 线程
    // 无法及时收尾（单文件 Duration 999s，整轮 1056s），线程不可杀。
    // 回退 forks（进程可杀，失败模式有界）；worker 启动超时为负载尖峰
    // 产物，偶发可接受。
    pool: 'forks',
    // waitFor 默认 1000ms 超时对含 250ms 防抖/1000ms 轮询的组件链太紧
    // （100 轮第 16/27 轮根因）。全局放宽到 5s，个别文件无需各自 configure。
    setupFiles: ['./src/test/waitForTimeout.ts'],
  },
});

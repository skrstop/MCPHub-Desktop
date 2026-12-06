// 全局 waitFor 超时：默认 1000ms 对含 250ms 防抖 / 1000ms 轮询的组件链
// 太紧，满载下整链可超 1s（100 轮第 16/27 轮根因）。统一放宽到 5s。
// 50 轮第 29 轮：负载尖峰（减速 17x）下 5s 也撞穿——放宽到 15s。
import { configure } from '@testing-library/react';

configure({ asyncUtilTimeout: 30000 });

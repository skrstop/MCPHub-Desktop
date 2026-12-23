import { apiGet, apiPut } from '../utils/fetchInterceptor';
import type { ApiResponse } from '@/types';

/** 向量/决策模型总开关状态。 */
export interface MvMasterStatus {
  vectorMaster: boolean;
  decisionMaster: boolean;
}

/** 系统资源占用（实际使用口径，非理论/分配值）。 */
export interface SystemResourceUsage {
  /** 本应用进程 CPU 占用%（多核口径可 >100）。 */
  processCpuPercent: number;
  /** 整机 CPU 占用%（复合条底层）。 */
  systemCpuPercent: number;
  /** 本应用进程实际内存占用（字节，RSS）。 */
  processMemoryBytes: number;
  /** 整机已用内存（字节，复合条底层）。 */
  systemMemoryUsedBytes: number;
  /** 系统内存总量（字节）。 */
  systemMemoryTotalBytes: number;
  /** 本应用 GPU 占用（无 NVIDIA 环境为 null）。 */
  gpu: {
    name: string;
    /** 本应用进程显存占用（字节）。 */
    memoryUsedBytes: number;
    /** 整机已用显存（字节，复合条底层）。 */
    systemMemoryUsedBytes: number;
    /** 显存总量（字节）。 */
    memoryTotalBytes: number;
    utilPercent: number | null;
  } | null;
}

export const getMvMasterStatus = async (): Promise<MvMasterStatus | null> => {
  const response: ApiResponse<MvMasterStatus> = await apiGet('/mv/master');
  return response.success ? (response.data ?? null) : null;
};

export const setVectorMaster = async (enabled: boolean): Promise<boolean> => {
  const response: ApiResponse<unknown> = await apiPut('/mv/master/vector', { enabled });
  return response.success;
};

export const setDecisionMaster = async (enabled: boolean): Promise<boolean> => {
  const response: ApiResponse<unknown> = await apiPut('/mv/master/decision', { enabled });
  return response.success;
};

export const getSystemResourceUsage = async (): Promise<SystemResourceUsage | null> => {
  const response: ApiResponse<SystemResourceUsage> = await apiGet('/system/resource-usage');
  return response.success ? (response.data ?? null) : null;
};

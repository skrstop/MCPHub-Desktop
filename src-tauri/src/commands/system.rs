//! 系统资源占用查询（用户直接指令 2026-12-21）：**仅本应用进程**的实际
//! CPU%/内存占用（口径为实际使用，非理论/分配值）。GPU 面为尽力而为：
//! Windows/Linux 有 NVIDIA 驱动时经 `nvidia-smi` 查询本进程显存占用与
//! GPU 利用率；无 NVIDIA（AMD/Intel/macOS 统一内存）时该面为 None，
//! 前端不渲染。**仅在前端弹框打开时被调用**（3s 轮询），无后台常驻采样。

use serde::Serialize;
use std::sync::Mutex;
use sysinfo::{Pid, System};
use tauri::State;

use crate::commands::auth::SessionState;

static SYS: Mutex<Option<System>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuUsage {
    /// GPU 名称（如 "NVIDIA GeForce RTX 4070"）。
    pub name: String,
    /// 本应用进程占用的显存（字节；nvidia-smi compute-apps 按 PID 过滤）。
    pub memory_used_bytes: u64,
    /// 整机已用显存（字节，含其他进程——复合条底层）。
    pub system_memory_used_bytes: u64,
    /// 显存总量（字节）。
    pub memory_total_bytes: u64,
    /// GPU 利用率%（整机口径，nvidia-smi 无按进程利用率）。
    pub util_percent: Option<f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemResourceUsage {
    /// 本应用进程 CPU 占用%（sysinfo 多核口径可 >100）。
    pub process_cpu_percent: f32,
    /// 整机 CPU 占用%（复合条底层）。
    pub system_cpu_percent: f32,
    /// 本应用进程实际内存占用（字节，RSS）。
    pub process_memory_bytes: u64,
    /// 整机已用内存（字节，复合条底层）。
    pub system_memory_used_bytes: u64,
    /// 系统内存总量（字节）。
    pub system_memory_total_bytes: u64,
    /// 本应用 GPU 占用（无 NVIDIA 环境为 None）。
    pub gpu: Option<GpuUsage>,
}

/// 尽力而为的 NVIDIA 查询：nvidia-smi 不存在/失败 → None（不报错）。
/// 命令参数数组直调（禁 shell 拼接）；仅在本命令被调用时执行。
fn probe_nvidia_gpu(pid: u32) -> Option<GpuUsage> {
    let out = std::process::Command::new("nvidia-smi")
        .args(["--query-gpu=name,memory.total,memory.used,utilization.gpu", "--format=csv,noheader,nounits"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    // 首行：name, total MiB, used MiB, util %
    let first = text.lines().next()?;
    let mut parts = first.split(',');
    let name = parts.next()?.trim().to_string();
    let total_mib: u64 = parts.next()?.trim().parse().ok()?;
    let sys_used_mib: u64 = parts.next()?.trim().parse().ok()?;
    let util: Option<f32> = parts.next().and_then(|s| s.trim().parse().ok());

    // 本进程显存：compute-apps 按 PID 过滤（无行 = 本应用未用 GPU → 0）。
    let used_mib = std::process::Command::new("nvidia-smi")
        .args(["--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .find_map(|line| {
                    let mut it = line.split(',');
                    let p: u32 = it.next()?.trim().parse().ok()?;
                    let mib: u64 = it.next()?.trim().parse().ok()?;
                    (p == pid).then_some(mib)
                })
        })
        .unwrap_or(0);

    Some(GpuUsage {
        name,
        memory_used_bytes: used_mib.saturating_mul(1024 * 1024),
        system_memory_used_bytes: sys_used_mib.saturating_mul(1024 * 1024),
        memory_total_bytes: total_mib.saturating_mul(1024 * 1024),
        util_percent: util,
    })
}

#[tauri::command]
pub async fn system_resource_usage(_session: State<'_, SessionState>) -> Result<SystemResourceUsage, String> {
    // 阻塞采样放 blocking 线程池（sysinfo 刷新 + nvidia-smi 子进程均为同步调用）。
    tauri::async_runtime::spawn_blocking(|| {
        let mut guard = SYS.lock().map_err(|e| e.to_string())?;
        let sys = guard.get_or_insert_with(System::new);
        // CPU% 需要距上次刷新的间隔；MINIMUM_CPU_UPDATE_INTERVAL 由 sysinfo 内部
        // 保证（过近的重复刷新返回上次值）。
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let pid = Pid::from_u32(std::process::id());
        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        let (cpu, mem) = sys
            .process(pid)
            .map(|p| (p.cpu_usage(), p.memory()))
            .unwrap_or((0.0, 0));
        let total = sys.total_memory();
        let sys_used = sys.used_memory();
        let sys_cpu = sys.global_cpu_usage();
        // GPU 探测与 sysinfo 无共享状态；失败静默为 None。
        let gpu = probe_nvidia_gpu(std::process::id());
        Ok(SystemResourceUsage {
            process_cpu_percent: cpu,
            system_cpu_percent: sys_cpu,
            process_memory_bytes: mem,
            system_memory_used_bytes: sys_used,
            system_memory_total_bytes: total,
            gpu,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

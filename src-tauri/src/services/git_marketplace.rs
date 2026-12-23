//! T16.3（上游 #1883 + #1909/#1929 修订）：Git 插件市场目标存储与发布器。
//!
//! 桌面适配（相对上游）：
//! - 凭据存储：桌面无 credentialBindingService（先例：bearer key token 明文
//!   入 sqlite），token 以 0600 JSON 存 `<app_data_dir>/git-marketplaces/`。
//! - 代理：桌面无 server proxy 概念（#1908 gitMarketplaceProxy 不移植），
//!   git 子进程继承本机环境。
//! - SSRF：复用 `ssrf_guard::assert_safe_url`（network.allowedCidrs 同源），
//!   解析地址经 `http.curloptResolve` 钉住，凭据只走 env 注入的 extraHeader，
//!   不进 argv / 仓库 URL / 配置文件。
//! - 发布语义：init 裸仓 → ls-remote 校验远端 ref == 上次 commit（乐观锁）
//!   → 只 `hash-object`/`write-tree`/`commit-tree`/`push` 建分支，绝不
//!   checkout 远端文件。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::services::plugin_marketplace::marketplace_group_id_ok;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitMarketplaceTarget {
    pub repository: String,
    pub branch: String,
    pub username: String,
    pub revision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedTarget {
    #[serde(flatten)]
    pub target: GitMarketplaceTarget,
    /// 明文 token（0600 文件，桌面口径——见模块注释）。
    token: String,
}

#[derive(Debug)]
pub enum GitMarketplaceError {
    /// 远端分支/本地记录变化（乐观锁冲突）→ 409 conflict。
    Conflict,
    /// 目标形态非法（URL/分支/用户名/token）→ 400 invalid。
    Invalid,
    /// 新建分支已存在且未勾选采纳 → 409 branchExists。
    BranchExists,
    Io(String),
}

impl std::fmt::Display for GitMarketplaceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict => write!(f, "conflict"),
            Self::Invalid => write!(f, "invalid"),
            Self::BranchExists => write!(f, "branchExists"),
            Self::Io(m) => write!(f, "{m}"),
        }
    }
}

fn directory(app: &tauri::AppHandle) -> Result<PathBuf, GitMarketplaceError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| GitMarketplaceError::Io(e.to_string()))?
        .join("git-marketplaces");
    Ok(dir)
}

fn file_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, GitMarketplaceError> {
    if !marketplace_group_id_ok(id) {
        return Err(GitMarketplaceError::Invalid);
    }
    Ok(directory(app)?.join(format!("{id}.json")))
}

pub fn read_target(app: &tauri::AppHandle, id: &str) -> Result<Option<SavedTarget>, GitMarketplaceError> {
    let path = file_path(app, id)?;
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| GitMarketplaceError::Io(e.to_string())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(GitMarketplaceError::Io(e.to_string())),
    }
}

/// 对外形态（不含 token）。
pub fn public_target(saved: Option<&SavedTarget>) -> Option<GitMarketplaceTarget> {
    saved.map(|s| GitMarketplaceTarget {
        repository: s.target.repository.clone(),
        branch: s.target.branch.clone(),
        username: s.target.username.clone(),
        revision: s.target.revision.clone(),
        commit: s.target.commit.clone(),
    })
}

fn store(app: &tauri::AppHandle, id: &str, target: &SavedTarget) -> Result<(), GitMarketplaceError> {
    let path = file_path(app, id)?;
    std::fs::create_dir_all(directory(app)?).map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec(target).map_err(|e| GitMarketplaceError::Io(e.to_string()))?)
        .map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &path).map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
    Ok(())
}

pub fn remove_target(app: &tauri::AppHandle, id: &str) {
    if let Ok(path) = file_path(app, id) {
        let _ = std::fs::remove_file(path);
    }
}

/// 目标形态校验（上游 validateTarget parity）。
pub fn validate_target(t: &GitMarketplaceTarget) -> Result<(), GitMarketplaceError> {
    let repo_ok = t.repository.len() <= 512
        && t.repository.starts_with("https://")
        && url::Url::parse(&t.repository).is_ok()
        && t.repository
            .split('/')
            .all(|p| p != "." && p != "..");
    let host_path = t.repository.strip_prefix("https://").unwrap_or("");
    let path_segments = host_path
        .split('/')
        .skip(1) // 跳过 host
        .filter(|s| !s.is_empty())
        .count();
    let username_ok = !t.username.is_empty()
        && t.username.len() <= 128
        && t.username
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'+' | b'@' | b'-'));
    let branch_ok = !t.branch.is_empty()
        && t.branch.len() <= 200
        && !t.branch.contains("..")
        && !t.branch.ends_with('.')
        && t.branch.bytes().next().map(|b| b.is_ascii_alphanumeric() || b == b'_').unwrap_or(false)
        && t.branch
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b'-'))
        && t.branch.split('/').all(|p| {
            !p.is_empty() && !p.starts_with('.') && !p.ends_with(".lock")
        });
    if repo_ok && path_segments >= 2 && username_ok && branch_ok {
        Ok(())
    } else {
        Err(GitMarketplaceError::Invalid)
    }
}

fn validate_token(token: &str) -> Result<(), GitMarketplaceError> {
    if token.is_empty() || token.len() > 4096 || token.chars().any(char::is_whitespace) {
        return Err(GitMarketplaceError::Invalid);
    }
    Ok(())
}

/// 逐组 busy 去重（同组并发变更 → conflict）。
fn busy_lock() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static BUSY: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    BUSY.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

fn with_busy<T>(id: &str, f: impl FnOnce() -> Result<T, GitMarketplaceError>) -> Result<T, GitMarketplaceError> {
    let mut set = busy_lock().lock().unwrap();
    if set.contains(id) {
        return Err(GitMarketplaceError::Conflict);
    }
    set.insert(id.to_string());
    let result = f();
    set.remove(id);
    result
}

/// 变更入口（上游 changeTarget parity）：save / delete / publish。
/// `before_change` 在不可回滚写之前执行（桌面：审计日志）。
pub fn change_target(
    app: &tauri::AppHandle,
    id: &str,
    action: &str,
    input: &GitTargetInput,
    address: &str,
    before_change: impl Fn(),
) -> Result<Option<GitMarketplaceTarget>, GitMarketplaceError> {
    with_busy(id, || {
        let current = read_target(app, id)?;
        if current.as_ref().map(|c| c.target.revision.as_str()) != Some(input.revision.as_str()) {
            return Err(GitMarketplaceError::Conflict);
        }
        if action == "delete" {
            before_change();
            remove_target(app, id);
            return Ok(None);
        }
        if action == "save" {
            let repository = input.repository.clone().unwrap_or_default();
            let branch = input.branch.clone().unwrap_or_default();
            let username = input.username.clone().unwrap_or_default();
            let same_repository = current
                .as_ref()
                .map(|c| c.target.repository == repository)
                .unwrap_or(false);
            let same = same_repository && current.as_ref().map(|c| c.target.branch == branch).unwrap_or(false);
            let target = GitMarketplaceTarget {
                repository,
                branch,
                username,
                revision: uuid::Uuid::new_v4().to_string(),
                commit: if same { current.as_ref().and_then(|c| c.target.commit.clone()) } else { None },
            };
            validate_target(&target)?;
            // #1929：同仓库且 token 留空 → 复用已存 token。
            let effective_token = match input.token.as_deref() {
                None | Some("") if same_repository && current.is_some() => {
                    current.unwrap().token.clone()
                }
                Some(t) => {
                    validate_token(t)?;
                    t.to_string()
                }
                _ => return Err(GitMarketplaceError::Invalid),
            };
            let commit = run_git_marketplace(&target, &effective_token, None, input.adopt_existing.unwrap_or(false), address)?;
            before_change();
            let saved = SavedTarget {
                target: GitMarketplaceTarget { commit: Some(commit.clone()), ..target },
                token: effective_token,
            };
            store(app, id, &saved)?;
            return Ok(public_target(Some(&saved)));
        }
        // publish
        let Some(current) = current else {
            return Err(GitMarketplaceError::Conflict);
        };
        let files = input.files.as_ref().ok_or(GitMarketplaceError::Conflict)?;
        before_change();
        let commit = run_git_marketplace(
            &current.target,
            &current.token,
            Some(files),
            false,
            address,
        )?;
        if Some(&commit) == current.target.commit.as_ref() {
            return Ok(public_target(Some(&current)));
        }
        let saved = SavedTarget {
            target: GitMarketplaceTarget {
                commit: Some(commit),
                revision: uuid::Uuid::new_v4().to_string(),
                ..current.target.clone()
            },
            token: current.token.clone(),
        };
        store(app, id, &saved)?;
        Ok(public_target(Some(&saved)))
    })
}

/// 保存期输入（命令层反序列化）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTargetInput {
    #[serde(default)]
    pub repository: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub token: Option<String>,
    /// #1909：新建分支已存在时采纳其 HEAD（仅 save 且无文件时生效）。
    #[serde(default)]
    pub adopt_existing: Option<bool>,
    /// publish 时由命令层注入（不来自调用方）。
    #[serde(skip)]
    pub files: Option<BTreeMap<String, Vec<u8>>>,
    /// 乐观锁 revision（必填）。
    #[serde(default)]
    pub revision: String,
}

type GitResult = Result<String, GitMarketplaceError>;

/// 运行一次 git 命令（阻塞；调用方包 spawn_blocking）。
fn run_git(cmd: &mut Command, args: &[&str]) -> GitResult {
    let out = cmd
        .args(args)
        .output()
        .map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
    if !out.status.success() {
        // 永不外传 stderr（可能含凭据/远端信息）。
        return Err(GitMarketplaceError::Io("git command failed".to_string()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 发布器（上游 publishers/git.ts parity）。
pub fn publish_tree(
    dir: &std::path::Path,
    remote_url: &str,
    auth_header: &str,
    resolve: &str,
    target: &GitMarketplaceTarget,
    files: Option<&BTreeMap<String, Vec<u8>>>,
    adopt_existing: bool,
) -> GitResult {
    let ref_name = format!("refs/heads/{}", target.branch);
    let previous = target.commit.clone().unwrap_or_default();
    let base = || {
        let mut cmd = Command::new("git");
        cmd.current_dir(dir)
            .env("HOME", dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ALLOW_PROTOCOL", "https")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env(
                "GIT_CEILING_DIRECTORIES",
                dir.parent().unwrap_or(dir).to_string_lossy().to_string(),
            );
        cmd
    };
    let configured = |mut cmd: Command| {
        cmd.env("GIT_CONFIG_COUNT", "4")
            .env("GIT_CONFIG_KEY_0", "user.name")
            .env("GIT_CONFIG_VALUE_0", "MCPHub")
            .env("GIT_CONFIG_KEY_1", "user.email")
            .env("GIT_CONFIG_VALUE_1", "mcphub@localhost")
            .env("GIT_CONFIG_KEY_2", "remote.origin.url")
            .env("GIT_CONFIG_VALUE_2", remote_url)
            .env("GIT_CONFIG_KEY_3", "http.extraHeader")
            .env("GIT_CONFIG_VALUE_3", auth_header);
        cmd
    };
    run_git(&mut base(), &["init", "--quiet", "--template="])?;
    let head = run_git(
        &mut configured(base()).env("http.curloptResolve", resolve),
        &["ls-remote", "--refs", "origin", &ref_name],
    )?;
    if previous.is_empty() {
        if !head.is_empty() {
            // #1909：无本地 commit 且勾选采纳 → 采纳远端分支 HEAD。
            if adopt_existing && files.is_none() {
                let commit = head.split('\t').next().unwrap_or("").to_string();
                if commit.len() < 40 || !commit.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(GitMarketplaceError::Conflict);
                }
                return Ok(commit);
            }
            return Err(GitMarketplaceError::BranchExists);
        }
        if files.is_none() {
            return Ok(String::new());
        }
    } else if head != format!("{previous}\t{ref_name}") {
        return Err(GitMarketplaceError::Conflict);
    }
    let Some(files) = files else {
        return Ok(previous);
    };
    for (path, bytes) in files {
        let file = dir.join(path);
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
        }
        // wx：同内容重发布时文件已存在 → 跳过写（内容相同）。
        if !file.exists() {
            std::fs::write(&file, bytes).map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
        }
    }
    run_git(&mut configured(base()), &["add", "--force", "--", "."])?;
    let tree = run_git(&mut configured(base()), &["write-tree"])?;
    if !previous.is_empty() {
        run_git(
            &mut configured(base()).env("http.curloptResolve", resolve),
            &["fetch", "--depth=1", "--no-tags", "--no-recurse-submodules", "origin", &ref_name],
        )?;
        let fetched = run_git(&mut configured(base()), &["rev-parse", "FETCH_HEAD"])?;
        if fetched != previous {
            return Err(GitMarketplaceError::Conflict);
        }
        let fetched_tree = run_git(&mut configured(base()), &["rev-parse", "FETCH_HEAD^{tree}"])?;
        if fetched_tree == tree {
            return Ok(previous);
        }
    }
    let mut commit_args: Vec<String> = vec!["commit-tree".into(), tree.clone()];
    if !previous.is_empty() {
        commit_args.push("-p".into());
        commit_args.push(previous.clone());
    }
    commit_args.push("-m".into());
    commit_args.push("Publish MCPHub marketplace".into());
    let arg_refs: Vec<&str> = commit_args.iter().map(String::as_str).collect();
    let commit = run_git(&mut configured(base()), &arg_refs)?;
    let lease = format!("--force-with-lease={ref_name}:{previous}");
    let push_spec = format!("{commit}:{ref_name}");
    run_git(
        &mut configured(base()).env("http.curloptResolve", resolve),
        &["push", &lease, "origin", &push_spec],
    )?;
    Ok(commit)
}

/// SSRF 校验 + 临时目录 + git 发布（上游 runGitMarketplace parity）。
/// `address` 由调用方先经 `ssrf_guard::assert_safe_url` 解析校验后传入
/// （本函数为阻塞体，不做异步 DNS）。
pub fn run_git_marketplace(
    target: &GitMarketplaceTarget,
    token: &str,
    files: Option<&BTreeMap<String, Vec<u8>>>,
    adopt_existing: bool,
    address: &str,
) -> GitResult {
    validate_target(target)?;
    let url = url::Url::parse(&target.repository).map_err(|_| GitMarketplaceError::Invalid)?;
    let port = url.port_or_known_default().unwrap_or(443).to_string();
    let auth_header = format!(
        "Authorization: Basic {}",
        use_base64(&format!("{}:{}", target.username, token))
    );
    let resolve = format!(
        "{}:{}:{}",
        url.host_str().unwrap_or_default(),
        port,
        if address.contains(':') { format!("[{address}]") } else { address.to_string() }
    );
    let dir = tempfile_dir()?;
    let result = publish_tree(&dir, &target.repository, &auth_header, &resolve, target, files, adopt_existing);
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// network.allowedCidrs（与 graphql executor 同源口径）。
pub async fn ssrf_allowed_cidrs() -> Vec<String> {
    crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| {
            c.get("network")
                .and_then(|n| n.get("allowedCidrs"))
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect::<Vec<_>>()
                })
        })
        .unwrap_or_default()
}

fn use_base64(s: &str) -> String {
    // 手写 base64（标准字母表 + padding），避免新增依赖。
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in s.as_bytes().chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TBL[(n >> 18) as usize & 63] as char);
        out.push(TBL[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TBL[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TBL[n as usize & 63] as char } else { '=' });
    }
    out
}

fn tempfile_dir() -> Result<PathBuf, GitMarketplaceError> {
    let base = std::env::temp_dir();
    let dir = base.join(format!("mcphub-git-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).map_err(|e| GitMarketplaceError::Io(e.to_string()))?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(repo: &str, branch: &str, username: &str) -> GitMarketplaceTarget {
        GitMarketplaceTarget {
            repository: repo.to_string(),
            branch: branch.to_string(),
            username: username.to_string(),
            revision: "r".to_string(),
            commit: None,
        }
    }

    #[test]
    fn validate_target_accepts_https_repo() {
        assert!(validate_target(&target(
            "https://github.com/org/plugins.git",
            "main",
            "user@example.com"
        ))
        .is_ok());
    }

    #[test]
    fn validate_target_rejects_bad_shapes() {
        assert!(validate_target(&target("http://github.com/o/p", "main", "u")).is_err());
        assert!(validate_target(&target("https://github.com/o", "main", "u")).is_err());
        assert!(validate_target(&target("https://github.com/../etc", "main", "u")).is_err());
        assert!(validate_target(&target("https://github.com/o/p", "../evil", "u")).is_err());
        assert!(validate_target(&target("https://github.com/o/p", "a..b", "u")).is_err());
        assert!(validate_target(&target("https://github.com/o/p", "main.lock", "u")).is_err());
        assert!(validate_target(&target("https://github.com/o/p", "main", "u p")).is_err());
        assert!(validate_target(&target("https://github.com/o/p", "main", "u")).is_ok());
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(use_base64("user:tok"), "dXNlcjp0b2s=");
        assert_eq!(use_base64("a"), "YQ==");
        assert_eq!(use_base64("ab"), "YWI=");
        assert_eq!(use_base64("abc"), "YWJj");
    }

}

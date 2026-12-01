//! 技能发现与远程安装（P4-1，上游 hostedSkillImport parity）。
//!
//! - 搜索：skills.sh 目录 API（`/api/search?q=` / `/api/skills/all-time/0`）。
//! - 安装：GitHub 目录 URL（`https://github.com/OWNER/REPO/tree/REF/DIR`）
//!   或 skills.sh 技能 URL（`https://skills.sh/OWNER/REPO/SKILL`）→ 下载
//!   仓库 tarball → 抽取目标目录到临时区 → 复用本地 import_skills 落库。

use anyhow::anyhow;
use serde::{Deserialize, Serialize};

const CATALOG_ORIGIN: &str = "https://skills.sh";
const UA: &str = "Mozilla/5.0 (MCPHub-Desktop) skills-discover";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSearchResult {
    pub source: String,
    pub name: String,
    pub installs: Option<i64>,
    pub url: String,
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(UA)
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())
}

/// 搜索 skills.sh 目录（空 query = 热门榜）。
pub async fn search_catalog(query: &str) -> Result<Vec<SkillSearchResult>, String> {
    let q = query.trim();
    if q.len() == 1 || q.len() > 100 {
        return Err("search query must be 2-100 characters".to_string());
    }
    let url = if q.is_empty() {
        format!("{CATALOG_ORIGIN}/api/skills/all-time/0")
    } else {
        format!("{CATALOG_ORIGIN}/api/search?q={}&limit=20", urlencode(q))
    };
    let client = http_client()?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|_| "could not load the skills.sh catalog".to_string())?;
    let body = resp.bytes().await.map_err(|e| e.to_string())?;
    #[derive(Deserialize)]
    struct Payload {
        skills: Option<Vec<serde_json::Value>>,
    }
    let payload: Payload = serde_json::from_slice(&body).map_err(|_| "invalid skills.sh response".to_string())?;
    let mut out: Vec<SkillSearchResult> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in payload.skills.unwrap_or_default() {
        let source = item.get("source").and_then(|v| v.as_str()).unwrap_or("");
        let skill_id = item.get("skillId").and_then(|v| v.as_str()).unwrap_or("");
        if source.is_empty() || skill_id.is_empty() {
            continue;
        }
        // source 形如 OWNER/REPO；skillId 为 slug
        if source.split('/').count() != 2 || skill_id.contains('/') {
            continue;
        }
        let url = format!("{CATALOG_ORIGIN}/{source}/{skill_id}");
        if !seen.insert(url.clone()) {
            continue;
        }
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.chars().take(120).collect::<String>())
            .unwrap_or_else(|| skill_id.to_string());
        let installs = item.get("installs").and_then(|v| v.as_i64()).filter(|n| *n >= 0);
        out.push(SkillSearchResult { source: source.to_string(), name, installs, url });
        if out.len() >= 20 {
            break;
        }
    }
    Ok(out)
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 解析远程技能 URL → (owner, repo, ref, directory)。
fn parse_remote_url(input: &str) -> Result<(String, String, String, String), String> {
    let url = url::Url::parse(input).map_err(|_| "enter a GitHub directory or skills.sh Skill URL".to_string())?;
    let segments: Vec<String> = url
        .path()
        .trim_end_matches('/')
        .trim_start_matches('/')
        .split('/')
        .map(|s| decode_percent(s))
        .collect();
    if url.host_str() == Some("skills.sh") || url.host_str() == Some("www.skills.sh") {
        if segments.len() != 3 {
            return Err("use https://skills.sh/OWNER/REPO/SKILL".to_string());
        }
        return Ok((segments[0].clone(), segments[1].clone(), "HEAD".to_string(), segments[2].clone()));
    }
    if url.host_str() == Some("github.com") {
        if segments.len() < 5 || segments[2] != "tree" {
            return Err("use https://github.com/OWNER/REPO/tree/REF/DIRECTORY".to_string());
        }
        let dir = segments[4..].join("/");
        if dir.is_empty() || dir.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
            return Err("invalid GitHub directory".to_string());
        }
        return Ok((segments[0].clone(), segments[1].clone(), segments[3].clone(), dir));
    }
    Err("enter a GitHub directory or skills.sh Skill URL".to_string())
}

fn decode_percent(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() + 1 && i + 2 < bytes.len() + 1 {
            if let (Some(h), Some(l)) = (bytes.get(i + 1), bytes.get(i + 2)) {
                if let (Ok(h), Ok(l)) = (
                    u8::from_str_radix(&String::from_utf8_lossy(&[*h]), 16),
                    u8::from_str_radix(&String::from_utf8_lossy(&[*l]), 16),
                ) {
                    out.push(h * 16 + l);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 下载 GitHub 目录到本地临时目录，返回解压后的技能目录路径（调用方负责
/// 后续 import 与清理）。
pub async fn download_remote_skill(
    input: &str,
    dest_root: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let (owner, repo, git_ref, directory) = parse_remote_url(input)?;
    let client = http_client()?;
    // codeload tarball：ref=HEAD → 用仓库默认分支接口不可行，直接试 HEAD；
    // codeload 支持 refs/heads/{branch} 与 SHA；HEAD 用 DEFAULT 分支名需先查
    // API。这里先按原样试 git_ref，失败再查 API 取默认分支。
    let refs = if git_ref == "HEAD" {
        let api = format!("https://api.github.com/repos/{owner}/{repo}");
        let default_branch = match client.get(&api).header("User-Agent", UA).send().await {
            Ok(r) => match r.json::<serde_json::Value>().await {
                Ok(v) => v
                    .get("default_branch")
                    .and_then(|b| b.as_str())
                    .unwrap_or("main")
                    .to_string(),
                Err(_) => "main".to_string(),
            },
            Err(_) => "main".to_string(),
        };
        vec![default_branch, "main".to_string(), "master".to_string()]
    } else {
        vec![git_ref.clone()]
    };
    let mut last_err = String::from("download failed");
    for r in &refs {
        let tar_url = format!("https://codeload.github.com/{owner}/{repo}/tar.gz/refs/heads/{r}");
        let resp = match client.get(&tar_url).header("User-Agent", UA).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = format!("github returned {}", r.status());
                continue;
            }
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        let gz = resp.bytes().await.map_err(|e| e.to_string())?;
        let gz_reader = std::io::Cursor::new(gz);
        let decoder = flate2::read::GzDecoder::new(gz_reader);
        let mut archive = tar::Archive::new(decoder);
        let prefix = format!("{repo}-{r}");
        let dest = dest_root.join(format!("{owner}-{repo}-{r}"));
        std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
        let mut found = false;
        for entry in archive.entries().map_err(|e| e.to_string())? {
            let mut entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path().map_err(|e| e.to_string())?.to_path_buf();
            let Ok(rel) = path.strip_prefix(&prefix) else { continue };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if !rel_str.starts_with(&format!("{directory}/")) && rel_str != directory {
                continue;
            }
            let tail = rel.strip_prefix(&directory).unwrap_or(rel).to_path_buf();
            if tail.as_os_str().is_empty() {
                continue;
            }
            let out_path = dest.join(tail);
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            // 目录条目跳过写文件；符号链接拒绝（防逃逸）
            if entry.header().entry_type().is_symlink() {
                return Err("refusing symlink entries in remote skill".to_string());
            }
            if entry.header().entry_type().is_dir() {
                std::fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
            } else {
                let mut out = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            }
            found = true;
        }
        if found {
            return Ok(dest.join(&directory));
        }
        last_err = format!("directory '{directory}' not found in {owner}/{repo}@{r}");
    }
    Err(last_err)
}

pub fn cleanup_download_dir(path: &std::path::Path) {
    if let Some(root) = path.ancestors().nth(1) {
        let _ = std::fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_urls() {
        let (o, r, ref_, d) =
            parse_remote_url("https://github.com/anthropics/skills/tree/main/skill-creator").unwrap();
        assert_eq!((o.as_str(), r.as_str(), ref_.as_str(), d.as_str()), ("anthropics", "skills", "main", "skill-creator"));
        let (o, r, ref_, d) = parse_remote_url("https://skills.sh/anthropics/skills/skill-creator").unwrap();
        assert_eq!((o.as_str(), r.as_str(), ref_.as_str(), d.as_str()), ("anthropics", "skills", "HEAD", "skill-creator"));
        assert!(parse_remote_url("https://evil.com/a/b/c").is_err());
        assert!(parse_remote_url("https://github.com/o/r/tree/main/../..").is_err());
    }

    #[test]
    fn mask_urlencode() {
        assert_eq!(urlencode("a b&c"), "a%20b%26c");
    }
}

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

#[derive(Debug, Clone, serde::Serialize)]
pub struct SkillDetail {
    pub description: String,
    pub content: String,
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

/// 技能详情（发现卡片点击）：抓取 skills.sh 详情页，提取 og:description
/// 摘要与渲染后的 SKILL.md 正文（去标签转纯文本）。失败返回空正文，
/// 前端降级为仅显示摘要/链接。
pub async fn skill_detail(source: &str, skill_id: &str) -> Result<SkillDetail, String> {
    let valid = !source.is_empty()
        && !skill_id.is_empty()
        && source.split('/').count() == 2
        && !skill_id.contains('/')
        && skill_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.');
    if !valid {
        return Err("invalid skill coordinates".to_string());
    }
    // source 是已校验的 `owner/repo` 两段坐标：分隔 `/` 必须原样保留
    //（urlencode 会把 `/` 编成 %2F，skills.sh 不识别），逐段校验字符集。
    for seg in source.split('/') {
        if seg.is_empty()
            || !seg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        {
            return Err("invalid skill coordinates".to_string());
        }
    }
    let url = format!("{CATALOG_ORIGIN}/{source}/{}", urlencode(skill_id));
    let client = http_client()?;
    // 详情页抓取失败只降级（空 description / 空 HTML 兜底正文），仍继续走
    // fetch_skill_markdown 快路径取原始 SKILL.md——文档语义「失败返回空正文」。
    let html: String = match client.get(&url).send().await {
        Ok(resp) => resp
            .bytes()
            .await
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .unwrap_or_default(),
        Err(_) => String::new(),
    };

    let description = html
        .find("og:description\" content=\"")
        .and_then(|i| {
            let rest = &html[i + "og:description\" content=\"".len()..];
            rest.find('"').map(|j| rest[..j].to_string())
        })
        .unwrap_or_default();

    // 正文优先取原始 SKILL.md（详情页 HTML 是 "Show more" 截断的预览、且
    // 代码块不以 <pre> 呈现，压平后样式尽失）；拿不到时降级为 HTML 抽取。
    let mut content = match fetch_skill_markdown(source, skill_id).await {
        Some(md) => strip_frontmatter(&md),
        None => String::new(),
    };
    if content.trim().is_empty() {
        content = (|| -> Option<String> {
        const MARKER: &str = "prose-pre:rounded-md";
        let i = html.find(MARKER)?;
        let start = html[i..].find('>')? + i + 1;
        // 只取正文：「Related skills」等推荐区块从第一个 <section 开始
        let section_cut = html[start..].find("<section").map(|j| start + j);
        let end = ["</article>", "</main>"]
            .iter()
            .filter_map(|m| html[start..].find(m).map(|j| start + j))
            .chain(section_cut)
            .min()?;
        let segment = &html[start..end];
        // 结构保留：HTML → Markdown 文本（标题/列表/代码块/加粗），前端按
        // Markdown 渲染出层级样式（纯文本压平会变成一大段，见任务记录）。
        let md = html_to_markdown(segment);
        // 上限 20k 字节（字符边界截断，防极端长文撑爆前端）
        Some(truncate_bytes(md, 20_000))
    })()
    .unwrap_or_default();
    }
    // 统一上限，防止极端长文撑爆前端
    content = truncate_bytes(content, 20_000);

    Ok(SkillDetail { description, content })
}

/// 按 UTF-8 字符边界做字节上限截断——直接 `s[..n]` 遇多字节字符跨界会
/// panic，release `panic = "abort"` 下整个应用崩掉（点开技能详情即触发）。
fn truncate_bytes(s: String, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

/// 取技能原始 SKILL.md 文本。
/// 快路径：raw.githubusercontent 常见布局（根目录 / skills/ 子目录）；
/// 兜底：codeload tarball + find_skill_root（任意嵌套）。
async fn fetch_skill_markdown(source: &str, skill_id: &str) -> Option<String> {
    let mut parts = source.splitn(2, '/');
    let owner = parts.next()?;
    let repo = parts.next()?;
    let client = http_client().ok()?;
    // 快路径（raw 支持 HEAD 指默认分支）
    for dir in ["", "skills/"] {
        let url = format!(
            "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{dir}{skill_id}/SKILL.md"
        );
        if let Ok(resp) = client.get(&url).header("User-Agent", UA).send().await {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    if !text.trim().is_empty() {
                        return Some(text);
                    }
                }
            }
        }
    }
    // 兜底：整仓库 tarball 里按目录名递归找
    let unique = format!(
        "mcphub-skill-detail-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let tmp = std::env::temp_dir().join(unique);
    let _ = std::fs::create_dir_all(&tmp);
    let url = format!("https://skills.sh/{source}/{skill_id}");
    let md = download_remote_skill(&url, &tmp).await.ok().and_then(|dir| {
        std::fs::read_to_string(dir.join("SKILL.md")).ok()
    });
    let _ = std::fs::remove_dir_all(&tmp);
    md
}

/// 去掉 YAML frontmatter（--- 开头的元数据块）。
fn strip_frontmatter(md: &str) -> String {
    let t = md.trim_start();
    if !t.starts_with("---") {
        return md.to_string();
    }
    let rest = &t[3..];
    match rest.find("\n---") {
        Some(j) => rest[j + 4..].trim_start_matches('\n').to_string(),
        None => md.to_string(),
    }
}

/// HTML 片段 → Markdown 文本：保留标题/列表/代码块/加粗等结构。
/// 输入是 skills.sh 详情页里渲染后的 SKILL.md HTML。
fn html_to_markdown(segment: &str) -> String {
    let mut out = String::new();
    let mut chars = segment.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '<' {
            let mut tag = String::new();
            for c in chars.by_ref() {
                if c == '>' {
                    break;
                }
                tag.push(c);
            }
            let closing = tag.trim_start().starts_with('/');
            let name: String = tag
                .trim_start_matches('/')
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_ascii_lowercase();
            match (name.as_str(), closing) {
                ("h1", false) => out.push_str("\n\n# "),
                ("h2", false) => out.push_str("\n\n## "),
                ("h3", false) => out.push_str("\n\n### "),
                ("h4" | "h5" | "h6", false) => out.push_str("\n\n#### "),
                ("h1" | "h2" | "h3" | "h4" | "h5" | "h6", true) => out.push('\n'),
                ("li", false) => out.push_str("\n- "),
                // </li> 不加换行：下一个 <li> 的 "\n- " 负责换行，避免列表项
                // 之间出现空行（会被规整成段落级间隔）
                ("li", true) => {}
                ("br", _) => out.push('\n'),
                ("p" | "div" | "section" | "article" | "blockquote" | "tr" | "table", _) => {
                    out.push('\n')
                }
                ("pre", false) => out.push_str("\n\n```\n"),
                ("pre", true) => out.push_str("\n```\n\n"),
                ("strong" | "b", _) => out.push_str("**"),
                ("em" | "i", _) => out.push('*'),
                ("code", _) => out.push('`'),
                ("td" | "th", false) => out.push_str(" | "),
                ("hr", _) => out.push_str("\n\n---\n\n"),
                _ => {}
            }
            continue;
        }
        out.push(ch);
    }
    // 解码常见实体（含空格实体）
    let text = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#39;", "'");
    // 逐行规整：去行尾空白、空行最多保留 1 个（连续 2 个换行）
    let mut norm = String::new();
    let mut blank = 0usize;
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            blank += 1;
            if blank <= 1 {
                norm.push('\n');
            }
        } else {
            blank = 0;
            norm.push_str(t);
            norm.push('\n');
        }
    }
    norm.trim().to_string()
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
    // 坐标字符集校验（与 skill_detail 同规则）：`%2F` 解码出的 `/`、`..`
    // 等会改写 api/codeload 路径语义，抽取非预期仓库/目录。
    let valid_seg = |seg: &str| {
        !seg.is_empty()
            && seg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
            && seg != "."
            && seg != ".."
    };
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
        if !segments.iter().all(|seg| valid_seg(seg)) {
            return Err("invalid skill coordinates".to_string());
        }
        return Ok((segments[0].clone(), segments[1].clone(), "HEAD".to_string(), segments[2].clone()));
    }
    if url.host_str() == Some("github.com") {
        if segments.len() < 5 || segments[2] != "tree" {
            return Err("use https://github.com/OWNER/REPO/tree/REF/DIRECTORY".to_string());
        }
        if !valid_seg(&segments[0]) || !valid_seg(&segments[1]) {
            return Err("invalid skill coordinates".to_string());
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
        // 体积上限：tarball 全量入内存，无上限时超大仓库 OOM（panic=abort）。
        const MAX_TARBALL_BYTES: usize = 64 * 1024 * 1024;
        if let Some(len) = resp.content_length() {
            if len as usize > MAX_TARBALL_BYTES {
                return Err("skill repository tarball too large".to_string());
            }
        }
        let gz = resp.bytes().await.map_err(|e| e.to_string())?;
        if gz.len() > MAX_TARBALL_BYTES {
            return Err("skill repository tarball too large".to_string());
        }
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
            // 路径穿越守卫：拒绝 `..`/根目录/盘符前缀组件（防恶意 tar 条目
            // 如 `x/<slug>/../../..` 逃逸到 dest 之外；符号链接在下方单独拒绝）。
            if rel_str.split('/').any(|c| c == ".." || c.starts_with('/'))
                || rel.components().any(|c| {
                    matches!(
                        c,
                        std::path::Component::ParentDir
                            | std::path::Component::RootDir
                            | std::path::Component::Prefix(_)
                    )
                })
            {
                return Err("refusing path traversal entries in remote skill".to_string());
            }
            // 精确目录（GitHub tree URL 语义）或任意层级下的同名目录段
            //（skills.sh 的 skillId 是 slug，仓库里可能嵌套，如 skills/<slug>/）。
            let exact = rel_str == directory || rel_str.starts_with(&format!("{directory}/"));
            let nested = rel_str.contains(&format!("/{directory}/"));
            if !exact && !nested {
                continue;
            }
            // 保留相对路径写入（嵌套场景下后续定位技能根目录）
            let out_path = dest.join(&rel);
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
            if dest.join(&directory).join("SKILL.md").exists() {
                return Ok(dest.join(&directory));
            }
            // 嵌套目录：找 <...>/{directory}/SKILL.md
            if let Some(root) = find_skill_root(&dest, &directory) {
                return Ok(root);
            }
            last_err = format!("SKILL.md not found under '{directory}' in {owner}/{repo}@{r}");
            continue;
        }
        last_err = format!("directory '{directory}' not found in {owner}/{repo}@{r}");
    }
    Err(last_err)
}

/// 递归找 <...>/{name}/SKILL.md 的父目录（skills.sh 的技能可能嵌套存放）。
fn find_skill_root(root: &std::path::Path, name: &str) -> Option<std::path::PathBuf> {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let candidate = dir.join(name);
        if candidate.join("SKILL.md").exists() {
            return Some(candidate);
        }
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    stack.push(p);
                }
            }
        }
    }
    None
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
    fn strip_frontmatter_removes_yaml() {
        let md = "---\nname: x\ndescription: y\n---\n# Title\nbody";
        assert_eq!(strip_frontmatter(md), "# Title\nbody");
        assert_eq!(strip_frontmatter("# No fm"), "# No fm");
    }

    #[test]
    fn html_to_markdown_keeps_structure() {
        let html = "<h1>Title</h1><p>Hello <strong>world</strong></p><ul><li>a</li><li>b</li></ul><pre>code here</pre>";
        let md = html_to_markdown(html);
        assert!(md.contains("# Title"), "{md}");
        assert!(md.contains("Hello **world**"), "{md}");
        assert!(md.contains("- a\n- b"), "{md}");
        assert!(md.contains("```\ncode here\n```"), "{md}");
    }

    #[test]
    fn mask_urlencode() {
        assert_eq!(urlencode("a b&c"), "a%20b%26c");
    }

    /// 实测原始 SKILL.md 获取（详情弹窗路径）。
    #[tokio::test]
    #[ignore = "network"]
    async fn fetch_skill_markdown_real() {
        // vercel-labs/skills：技能嵌套在 skills/ 目录
        let md = fetch_skill_markdown("vercel-labs/skills", "find-skills").await.expect("markdown");
        assert!(md.contains("# ") || md.contains("skill"), "md looks wrong: {}", &md[..200.min(md.len())]);
        // anthropics/skills：skill-creator 在根目录
        let md2 = fetch_skill_markdown("anthropics/skills", "skill-creator").await.expect("markdown2");
        assert!(md2.contains("skill"), "md2: {}", &md2[..200.min(md2.len())]);
        // 前言剥离
        let stripped = strip_frontmatter(&md2);
        assert!(!stripped.trim_start().starts_with("---"));
    }

    /// 实测 skills.sh URL 下载链路（发现页「导入」按钮走的同一条路径）。
    /// 需联网，平时跳过：cargo test download_real -- --ignored
    #[tokio::test]
    #[ignore = "network"]
    async fn download_real_skills_sh_url() {
        let tmp = std::env::temp_dir().join(format!("sd-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let p = download_remote_skill("https://skills.sh/vercel-labs/skills/find-skills", &tmp)
            .await
            .unwrap();
        let md = p.join("SKILL.md");
        assert!(md.exists(), "no SKILL.md in {p:?}");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn truncate_bytes_keeps_char_boundaries() {
        // 回归：字节下标切片跨界 panic（release panic=abort → 点开技能
        // 详情崩应用）。CJK 3 字节字符跨 20000 边界。
        let s = "技能测试".repeat(6000); // 72000 bytes
        let out = super::truncate_bytes(s.clone(), 20_000);
        assert!(out.len() <= 20_000);
        assert!(out.chars().count() * 3 == out.len(), "必须整字符截断");
        assert!(s.starts_with(&out));
        // ASCII 精确截断 + 不超限不截
        assert_eq!(super::truncate_bytes("abc".into(), 2), "ab");
        assert_eq!(super::truncate_bytes("abc".into(), 5), "abc");
    }
}

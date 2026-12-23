//! 技能 zip 归档解包与校验（上游 23ac2550 hostedSkillArchive.ts parity 裁剪）。
//! 校验先行再实写；单顶层目录剥离；zip-slip / 符号链接 / 绝对路径拒绝。

use std::path::{Path, PathBuf};

use crate::services::zip_util::{safe_entry_path, ZipEntryError, MAX_ENTRY_NAME_BYTES};

/// 校验错误（类型化）；Display = "invalid skill archive: {reason}"，UI 直显不落键。
#[derive(Debug, PartialEq, Eq)]
pub enum SkillArchiveError {
    NotAZip,
    TooManyEntries,
    TooManyFiles,
    TooLarge,
    UnsafeEntry(ZipEntryError),
    NoSkillMd,
    Io(String),
}

impl std::fmt::Display for SkillArchiveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "invalid skill archive: ")?;
        match self {
            Self::NotAZip => write!(f, "not a zip file"),
            Self::TooManyEntries => write!(f, "too many archive entries (limit 4096)"),
            Self::TooManyFiles => write!(f, "too many files (limit 512)"),
            Self::TooLarge => write!(f, "uncompressed size exceeds 16 MiB"),
            Self::UnsafeEntry(e) => write!(f, "unsafe entry '{e:?}'"),
            Self::NoSkillMd => write!(f, "no SKILL.md found"),
            Self::Io(msg) => write!(f, "{msg}"),
        }
    }
}

// 上限常量表（魔法数字常量化）。
pub const MAX_SKILL_FILES: usize = 512; // 普通文件上限
pub const MAX_SKILL_BYTES: u64 = 16 * 1024 * 1024; // 解压后总字节上限
pub const MAX_ARCHIVE_ENTRIES: usize = 4096; // 含目录记录的总条目上限

/// 解包 + 校验（校验先行再实写；返回剥离单顶层目录后的 staging 根路径）。
/// 校验顺序（固定）：① 打开 zip ② 逐条目校验（名称/逃逸/符号链接/上限）
/// ③ 单顶层目录剥离（该顶层段须被证明是目录）④ 实写解压 ⑤ 根须有 SKILL.md。
pub fn unpack_skill_archive(zip_path: &Path, staging_dir: &Path) -> Result<PathBuf, SkillArchiveError> {
    // ① 打开：std::fs::File 同时满足 Read + Seek
    let file = std::fs::File::open(zip_path).map_err(|e| SkillArchiveError::Io(e.to_string()))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| SkillArchiveError::NotAZip)?;

    // ② 预检（校验先行，零实写）
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err(SkillArchiveError::TooManyEntries);
    }
    let mut file_count = 0usize;
    let mut total_bytes: u64 = 0;
    let mut roots: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    // 首段被证明是「目录」的根（显式目录条目，或该条目在根之下还有更深一层）
    let mut dir_roots: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for i in 0..archive.len() {
        // by_index 独占借用 archive —— 每次迭代重新取，禁把 ZipFile 存进 Vec
        let entry = archive
            .by_index(i)
            .map_err(|e| SkillArchiveError::Io(e.to_string()))?;
        let raw_name = entry.name().to_string();
        if raw_name.len() > MAX_ENTRY_NAME_BYTES {
            return Err(SkillArchiveError::UnsafeEntry(ZipEntryError::NameTooLong));
        }
        // 符号链接 / 非普通文件：zip 8 的 is_symlink()/is_file() 内部即 unix_mode() 判定
        let is_dir = entry.is_dir();
        if entry.is_symlink() || (!is_dir && !entry.is_file()) {
            return Err(SkillArchiveError::UnsafeEntry(ZipEntryError::NotRegular));
        }
        // 名称安全（纯函数，单点）：绝对路径 / `..` 逃逸在此拒绝
        let rel = safe_entry_path(&raw_name).map_err(SkillArchiveError::UnsafeEntry)?;
        // 二次防线：zip 自带 enclosed_name()，逃逸/绝对路径返回 None
        if entry.enclosed_name().is_none() {
            return Err(SkillArchiveError::UnsafeEntry(ZipEntryError::Escapes));
        }
        if !is_dir {
            file_count += 1;
            if file_count > MAX_SKILL_FILES {
                return Err(SkillArchiveError::TooManyFiles);
            }
            total_bytes = total_bytes.saturating_add(entry.size()); // u64，uncompressed
            if total_bytes > MAX_SKILL_BYTES {
                return Err(SkillArchiveError::TooLarge);
            }
        }
        if let Some(first) = rel.components().next() {
            let first = first.as_os_str().to_string_lossy().into_owned();
            if is_dir || rel.components().count() > 1 {
                dir_roots.insert(first.clone());
            }
            roots.insert(first);
        }
    }
    // ③ 单顶层目录剥离：roots.len() == 1 且该首段被证明是目录 → 剥掉该层。
    //    归档根只有一个文件 SKILL.md（无顶层目录）时不剥离，否则 strip_prefix 得空路径。
    let strip_root = if roots.len() == 1 {
        roots
            .iter()
            .next()
            .cloned()
            .filter(|r| dir_roots.contains(r))
    } else {
        None
    };

    // ④ 实写（第二遍 by_index；实写累计字节再核一次 16 MiB，双保险）
    std::fs::create_dir_all(staging_dir).map_err(|e| SkillArchiveError::Io(e.to_string()))?;
    let mut written: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| SkillArchiveError::Io(e.to_string()))?;
        let rel = safe_entry_path(entry.name()).map_err(SkillArchiveError::UnsafeEntry)?;
        // 实写保留原始相对路径（内容落在 staging/<顶层>/…），返回值指向含 SKILL.md 的那层。
        let dst = staging_dir.join(&rel); // rel 已由 safe_entry_path 保证相对且无 ..
        if entry.is_dir() {
            std::fs::create_dir_all(&dst).map_err(|e| SkillArchiveError::Io(e.to_string()))?;
            continue;
        }
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| SkillArchiveError::Io(e.to_string()))?;
        }
        let mut out =
            std::fs::File::create(&dst).map_err(|e| SkillArchiveError::Io(e.to_string()))?;
        written = written.saturating_add(
            std::io::copy(&mut entry, &mut out).map_err(|e| SkillArchiveError::Io(e.to_string()))?,
        );
        if written > MAX_SKILL_BYTES {
            return Err(SkillArchiveError::TooLarge);
        }
    }

    // ⑤ staging 根须有 SKILL.md
    let root = match &strip_root {
        Some(r) => staging_dir.join(r),
        None => staging_dir.to_path_buf(),
    };
    if !root.join("SKILL.md").is_file() {
        return Err(SkillArchiveError::NoSkillMd);
    }
    Ok(root) // 返回含 SKILL.md 的那层（import_skill_archive_from_zip 直接当 ImportItem.path）
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;
    use std::path::Path;

    /// 写一个 .zip 到 `path`（条目 = (name, content)）。
    fn build_zip(path: &Path, entries: &[(&str, &[u8])]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let file = std::fs::File::create(path).unwrap();
        let mut w = zip::ZipWriter::new(file);
        let opts: zip::write::SimpleFileOptions = Default::default();
        for (name, content) in entries {
            w.start_file(*name, opts).unwrap();
            w.write_all(content).unwrap();
        }
        w.finish().unwrap();
    }

    /// 符号链接条目（zip 8.6 的 unix_permissions 会丢弃高位，须用 add_symlink）。
    fn build_zip_with_symlink(path: &Path, link_name: &str, target: &str) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let file = std::fs::File::create(path).unwrap();
        let mut w = zip::ZipWriter::new(file);
        let opts: zip::write::SimpleFileOptions = Default::default();
        w.add_symlink(link_name, target, opts).unwrap();
        w.finish().unwrap();
    }

    /// 临时目录（随测试清理）。
    fn temp_base(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "skill-archive-test-{}-{tag}-{nanos}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn unpack_rejects_zip_slip_entry() {
        let base = temp_base("zipslip");
        let zip = base.join("a.zip");
        build_zip(&zip, &[("../evil.txt", b"x" as &[u8])]);
        let staging = base.join("staging");
        assert_eq!(
            unpack_skill_archive(&zip, &staging),
            Err(SkillArchiveError::UnsafeEntry(ZipEntryError::Escapes))
        );
        build_zip(&zip, &[("/etc/x", b"x")]);
        assert_eq!(
            unpack_skill_archive(&zip, &staging),
            Err(SkillArchiveError::UnsafeEntry(ZipEntryError::Absolute))
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_rejects_symlink_entry() {
        let base = temp_base("symlink");
        let zip = base.join("a.zip");
        build_zip_with_symlink(&zip, "link", "/etc/passwd");
        let staging = base.join("staging");
        assert_eq!(
            unpack_skill_archive(&zip, &staging),
            Err(SkillArchiveError::UnsafeEntry(ZipEntryError::NotRegular))
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_rejects_too_many_files() {
        let base = temp_base("toomany");
        let zip = base.join("a.zip");
        // 512 边界内通过（511 个普通文件 + SKILL.md）
        let mut entries: Vec<(String, Vec<u8>)> = (0..MAX_SKILL_FILES - 1)
            .map(|i| (format!("f{i}.txt"), b"x".to_vec()))
            .collect();
        entries.push(("SKILL.md".to_string(), b"# s".to_vec()));
        let refs: Vec<(&str, &[u8])> = entries.iter().map(|(n, c)| (n.as_str(), c.as_slice())).collect();
        build_zip(&zip, &refs);
        let staging = base.join("staging");
        assert!(unpack_skill_archive(&zip, &staging).is_ok());
        // 513 个 → TooManyFiles
        let mut entries: Vec<(String, Vec<u8>)> = (0..MAX_SKILL_FILES)
            .map(|i| (format!("f{i}.txt"), b"x".to_vec()))
            .collect();
        entries.push(("SKILL.md".to_string(), b"# s".to_vec()));
        let refs: Vec<(&str, &[u8])> = entries.iter().map(|(n, c)| (n.as_str(), c.as_slice())).collect();
        build_zip(&zip, &refs);
        assert_eq!(unpack_skill_archive(&zip, &staging), Err(SkillArchiveError::TooManyFiles));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_rejects_too_large() {
        let base = temp_base("toolarge");
        let zip = base.join("a.zip");
        // 两个 10 MiB 稀释内容条目 → 累计 > 16 MiB（预检即拒，staging 不落盘）
        let big = vec![0u8; 10 * 1024 * 1024];
        build_zip(
            &zip,
            &[("SKILL.md", b"# x"), ("big1.bin", &big), ("big2.bin", &big)],
        );
        let staging = base.join("staging");
        assert_eq!(unpack_skill_archive(&zip, &staging), Err(SkillArchiveError::TooLarge));
        assert!(!staging.exists(), "precheck must reject before any write");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_strips_single_top_level_dir() {
        let base = temp_base("strip");
        let zip = base.join("a.zip");
        build_zip(
            &zip,
            &[("skill/SKILL.md", b"# skill"), ("skill/a.txt", b"a")],
        );
        let staging = base.join("staging");
        let root = unpack_skill_archive(&zip, &staging).expect("unpack");
        assert_eq!(root, staging.join("skill"));
        assert!(root.join("SKILL.md").is_file());
        assert!(root.join("a.txt").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_accepts_root_skill_md_both_shapes() {
        let base = temp_base("bothshapes");
        // 形态一：根 SKILL.md（无顶层目录）
        let zip = base.join("a.zip");
        build_zip(&zip, &[("SKILL.md", b"# root")]);
        let staging = base.join("staging1");
        let root = unpack_skill_archive(&zip, &staging).expect("root shape");
        assert!(root.join("SKILL.md").is_file());
        // 形态二：单顶层目录
        let zip2 = base.join("b.zip");
        build_zip(&zip2, &[("pkg/SKILL.md", b"# pkg")]);
        let staging2 = base.join("staging2");
        let root2 = unpack_skill_archive(&zip2, &staging2).expect("dir shape");
        assert!(root2.join("SKILL.md").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_single_root_file_is_not_stripped() {
        let base = temp_base("singlefile");
        let zip = base.join("a.zip");
        build_zip(&zip, &[("SKILL.md", b"# only")]);
        let staging = base.join("staging");
        let root = unpack_skill_archive(&zip, &staging).expect("unpack");
        // 不剥离：返回 staging 根、SKILL.md 可读（剥离会得空路径 → Io 而非成功）
        assert_eq!(root, staging);
        assert!(root.join("SKILL.md").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unpack_rejects_missing_skill_md() {
        let base = temp_base("noskillmd");
        let zip = base.join("a.zip");
        build_zip(&zip, &[("readme.txt", b"no skill here")]);
        let staging = base.join("staging");
        assert_eq!(unpack_skill_archive(&zip, &staging), Err(SkillArchiveError::NoSkillMd));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn skill_archive_error_display_prefix() {
        assert!(SkillArchiveError::NotAZip.to_string().starts_with("invalid skill archive: "));
        assert!(SkillArchiveError::NotAZip.to_string().contains("not a zip file"));
        assert!(SkillArchiveError::TooManyFiles.to_string().contains("too many files (limit 512)"));
        assert!(SkillArchiveError::TooLarge.to_string().contains("uncompressed size exceeds 16 MiB"));
        assert!(SkillArchiveError::UnsafeEntry(ZipEntryError::Escapes)
            .to_string()
            .contains("unsafe entry '"));
        assert!(SkillArchiveError::NoSkillMd.to_string().contains("no SKILL.md found"));
    }
}

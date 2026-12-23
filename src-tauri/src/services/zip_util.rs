//! zip 条目名安全判定（共享纯函数；与 mcpb_service R4 的 zip-slip 语义一致，
//! mcpb 既有实现不重构，新代码统一走本模块）。

/// zip 条目名安全判定错误（类型化）。
#[derive(Debug, PartialEq, Eq)]
pub enum ZipEntryError {
    Absolute,
    Escapes,
    NotRegular,
    NameTooLong,
}

/// 条目名长度上限（字节）。与 `skill_archive::MAX_ENTRY_NAME_BYTES` 同值，
/// 放在本模块避免 `zip_util` ← `skill_archive` 反向依赖。
pub const MAX_ENTRY_NAME_BYTES: usize = 4096;

/// 校验并转换条目名为相对安全路径。
/// 返回值保证无 `..`、无根，调用方（`unpack_skill_archive`）可直接 `staging_dir.join(rel)`。
/// 符号链接/非普通文件由调用方按 `ZipFile::is_symlink()/is_file()` 判
/// （本函数只看名字，拿不到 unix_mode），故 `NotRegular` 在此仅表示「名字不可用」。
pub fn safe_entry_path(name: &str) -> Result<std::path::PathBuf, ZipEntryError> {
    use std::path::Component;
    if name.len() > MAX_ENTRY_NAME_BYTES {
        return Err(ZipEntryError::NameTooLong);
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return Err(ZipEntryError::Absolute);
    }
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return Err(ZipEntryError::Absolute); // C:\ / C:foo
    }
    let mut out = std::path::PathBuf::new();
    for comp in std::path::Path::new(name).components() {
        match comp {
            Component::ParentDir => return Err(ZipEntryError::Escapes),
            Component::RootDir | Component::Prefix(_) => return Err(ZipEntryError::Absolute),
            Component::CurDir => continue,
            Component::Normal(seg) => out.push(seg),
        }
    }
    if out.as_os_str().is_empty() {
        return Err(ZipEntryError::NotRegular);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_entry_path_table() {
        assert_eq!(safe_entry_path("a/b.txt"), Ok(std::path::PathBuf::from("a/b.txt")));
        assert_eq!(safe_entry_path("./a/./b"), Ok(std::path::PathBuf::from("a/b")));
        assert_eq!(safe_entry_path("../evil"), Err(ZipEntryError::Escapes));
        assert_eq!(safe_entry_path("/etc/x"), Err(ZipEntryError::Absolute));
        assert_eq!(safe_entry_path("\\win"), Err(ZipEntryError::Absolute));
        assert_eq!(safe_entry_path("C:\\x"), Err(ZipEntryError::Absolute));
        assert_eq!(safe_entry_path(""), Err(ZipEntryError::NotRegular));
        assert_eq!(safe_entry_path("."), Err(ZipEntryError::NotRegular));
        assert_eq!(safe_entry_path("///"), Err(ZipEntryError::Absolute));
        let long = "a".repeat(MAX_ENTRY_NAME_BYTES + 1);
        assert_eq!(safe_entry_path(&long), Err(ZipEntryError::NameTooLong));
    }
}

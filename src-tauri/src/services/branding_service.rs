//! 上游 #1840 BrandingAssetDao 的桌面 service 层：branding_assets 表
//! （v64）CRUD。字节落 DB，禁文件系统散文件。

use anyhow::Result;
use sqlx::Row;

use crate::models::branding::{BrandingAssetKind, BrandingAssetMetadata};

/// 上传/覆盖（校验先行，由命令层完成校验后调用）。
pub async fn upsert(
    kind: BrandingAssetKind,
    mime_type: &str,
    sha256: &str,
    width: Option<i64>,
    height: Option<i64>,
    data: &[u8],
) -> Result<BrandingAssetMetadata> {
    let db = crate::db::pool();
    sqlx::query(
        "INSERT INTO branding_assets (kind, mime_type, sha256, size_bytes, width, height, data, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(kind) DO UPDATE SET mime_type=excluded.mime_type, sha256=excluded.sha256,
           size_bytes=excluded.size_bytes, width=excluded.width, height=excluded.height,
           data=excluded.data, updated_at=datetime('now')",
    )
    .bind(kind.as_str())
    .bind(mime_type)
    .bind(sha256)
    .bind(data.len() as i64)
    .bind(width)
    .bind(height)
    .bind(data)
    .execute(db)
    .await?;
    get_metadata(kind)
        .await?
        .ok_or_else(|| anyhow::anyhow!("branding asset '{}' missing after upsert", kind.as_str()))
}

/// 元数据（不含字节）。
pub async fn get_metadata(kind: BrandingAssetKind) -> Result<Option<BrandingAssetMetadata>> {
    let db = crate::db::pool();
    let row = sqlx::query(
        "SELECT kind, mime_type, sha256, size_bytes, width, height, updated_at
         FROM branding_assets WHERE kind = ?",
    )
    .bind(kind.as_str())
    .fetch_optional(db)
    .await?;
    Ok(row.map(|r| BrandingAssetMetadata {
        kind: r.get::<String, _>("kind"),
        mime_type: r.get::<String, _>("mime_type"),
        sha256: r.get::<String, _>("sha256"),
        size_bytes: r.get::<i64, _>("size_bytes"),
        width: r.get::<Option<i64>, _>("width"),
        height: r.get::<Option<i64>, _>("height"),
        updated_at: r.get::<String, _>("updated_at"),
    }))
}

/// 字节（公共资产端点用）。
pub async fn get_data(kind: BrandingAssetKind) -> Result<Option<(String, Vec<u8>)>> {
    let db = crate::db::pool();
    let row = sqlx::query("SELECT mime_type, data FROM branding_assets WHERE kind = ?")
        .bind(kind.as_str())
        .fetch_optional(db)
        .await?;
    Ok(row.map(|r| (r.get::<String, _>("mime_type"), r.get::<Vec<u8>, _>("data"))))
}

/// 重置回默认（删除行）。
pub async fn delete(kind: BrandingAssetKind) -> Result<bool> {
    let db = crate::db::pool();
    let result = sqlx::query("DELETE FROM branding_assets WHERE kind = ?")
        .bind(kind.as_str())
        .execute(db)
        .await?;
    Ok(result.rows_affected() > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn upsert_get_delete_round_trip() {
        crate::db::ensure_test_pool().await;
        let kind = BrandingAssetKind::Logo;
        // 清理残留
        let _ = delete(kind).await;
        assert!(get_metadata(kind).await.unwrap().is_none());
        let meta = upsert(kind, "image/png", "abc123", Some(64), Some(64), &[1, 2, 3])
            .await
            .unwrap();
        assert_eq!(meta.sha256, "abc123");
        assert_eq!(meta.size_bytes, 3);
        let (mime, data) = get_data(kind).await.unwrap().unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(data, vec![1, 2, 3]);
        // 覆盖
        upsert(kind, "image/png", "def456", None, None, &[9]).await.unwrap();
        let meta2 = get_metadata(kind).await.unwrap().unwrap();
        assert_eq!(meta2.sha256, "def456");
        assert!(delete(kind).await.unwrap());
        assert!(get_metadata(kind).await.unwrap().is_none());
    }
}

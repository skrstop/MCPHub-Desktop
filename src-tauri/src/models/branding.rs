//! 上游 #1840：品牌自定义资产（logo/favicon）。字节落 DB（branding_assets
//! 表，v64），禁文件系统散文件。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BrandingAssetKind {
    Logo,
    Favicon,
}

impl BrandingAssetKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Logo => "logo",
            Self::Favicon => "favicon",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "logo" => Some(Self::Logo),
            "favicon" => Some(Self::Favicon),
            _ => None,
        }
    }
}

/// 元数据（不含字节）——公共配置与列表用。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrandingAssetMetadata {
    pub kind: String,
    pub mime_type: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub updated_at: String,
}

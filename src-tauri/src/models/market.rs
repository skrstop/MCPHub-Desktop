use serde::{Deserialize, Serialize};

/// A single market server entry matching the servers.json schema.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketServer {
    pub name: String,
    pub display_name: Option<String>,
    pub description: Option<String>,
    pub repository: Option<serde_json::Value>,
    pub homepage: Option<String>,
    pub author: Option<serde_json::Value>,
    pub license: Option<String>,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub examples: Option<Vec<serde_json::Value>>,
    pub installations: Option<serde_json::Value>,
    pub arguments: Option<serde_json::Value>,
    pub tools: Option<Vec<serde_json::Value>>,
    pub is_official: Option<bool>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// T3.6 数据批：bundled servers.json 必须整体可解析（解析失败 = 市场页静默清空），
    /// 且 schedurly / taskade / revenuescout / eventtia / a7s-analytics 五条新增在库、既有 floo 未被覆盖。
    /// T11.1 增量五：追加 improvado / testmu-embody 两条（#1825/#1843）。
    /// T13.1 增量七：追加 alphaosint 一条（#1859）。
    #[test]
    fn bundled_servers_json_parses_with_new_entries() {
        let raw = include_str!(concat!(env!("OUT_DIR"), "/servers.json"));
        let map: HashMap<String, MarketServer> =
            serde_json::from_str(raw).expect("bundled servers.json must parse");
        for key in [
            "schedurly",
            "taskade",
            "revenuescout",
            "eventtia",
            "a7s-analytics",
            "floo",
            "improvado",
            "testmu-embody",
            "alphaosint",
        ] {
            let entry = map
                .get(key)
                .unwrap_or_else(|| panic!("servers.json missing entry '{key}'"));
            assert_eq!(entry.name, key, "'{key}': name field must equal its map key");
        }
    }
}

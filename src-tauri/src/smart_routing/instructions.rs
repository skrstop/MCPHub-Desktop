//! $smart initialize 内置提示（上游 ed67be88 smartRoutingInstructions.ts parity）。
use crate::smart_routing::models::SmartRoutingSettings;

/// search 提示分支（表驱动：加分支 = enum 加变体 + tool_i18n 表加行）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchHintVariant {
    Progressive,
    FullSchemaTopN,
    Standard,
}

pub fn search_hint_variant(settings: &SmartRoutingSettings) -> SearchHintVariant {
    if settings.progressive_disclosure {
        return SearchHintVariant::Progressive;
    }
    if settings.full_schema_top_n.is_some() {
        return SearchHintVariant::FullSchemaTopN;
    }
    SearchHintVariant::Standard
}

/// 内置提示（search 段 + code mode 段，"\n\n" 连接）。Smart 关闭 → None。
/// `lang` 由调用方给（生产用 `tool_i18n::current_tool_language()`，测试直传 6 语）。
pub fn smart_routing_instructions(settings: &SmartRoutingSettings, lang: &str) -> Option<String> {
    if !settings.enabled {
        return None;
    }
    let search = crate::services::tool_i18n::smart_instructions_search_hint(
        search_hint_variant(settings),
        lang,
    );
    let code_mode = settings.code_mode.as_ref().filter(|cm| cm.enabled).map(|cm| {
        crate::services::tool_i18n::smart_instructions_code_mode_hint(
            cm.read_only_variant_enabled,
            lang,
        )
    });
    Some(
        [Some(search), code_mode]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n\n"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::smart_routing::code_mode::CodeModeSettings;
    use crate::smart_routing::models::SmartRoutingSettings;

    fn settings(enabled: bool, progressive: bool, top_n: Option<u32>) -> SmartRoutingSettings {
        SmartRoutingSettings {
            enabled,
            progressive_disclosure: progressive,
            full_schema_top_n: top_n,
            ..Default::default()
        }
    }

    #[test]
    fn search_hint_variant_three_branches() {
        assert_eq!(search_hint_variant(&settings(true, true, None)), SearchHintVariant::Progressive);
        assert_eq!(
            search_hint_variant(&settings(true, true, Some(3))),
            SearchHintVariant::Progressive,
            "progressive 优先"
        );
        assert_eq!(search_hint_variant(&settings(true, false, Some(3))), SearchHintVariant::FullSchemaTopN);
        assert_eq!(search_hint_variant(&settings(true, false, None)), SearchHintVariant::Standard);
    }

    /// Smart 关闭 → None（不注入）；code_mode 关 → 仅 search 段。
    #[test]
    fn smart_routing_instructions_disabled_returns_none() {
        assert!(smart_routing_instructions(&settings(false, false, None), "en").is_none());
        let base = settings(true, false, None);
        let only_search = smart_routing_instructions(&base, "en").expect("enabled must inject");
        assert!(!only_search.contains("execute_code"), "code_mode off must not emit the code-mode hint");
        let mut cm_off = base.clone();
        cm_off.code_mode = Some(CodeModeSettings { enabled: false, ..Default::default() });
        assert_eq!(smart_routing_instructions(&cm_off, "en").as_deref(), Some(only_search.as_str()));
    }

    /// 组成与顺序：search 段在前、code mode 段在后，"\n\n" 连接；read_only 追加只读句。
    #[test]
    fn smart_routing_instructions_composition_and_order() {
        let mut s = settings(true, false, None);
        s.code_mode = Some(CodeModeSettings { enabled: true, read_only_variant_enabled: true, ..Default::default() });
        let text = smart_routing_instructions(&s, "en").expect("enabled must inject");
        let (head, tail) = text.split_once("\n\n").expect("two segments joined by \\n\\n");
        assert!(head.starts_with("This server exposes tools"), "search segment must come first: {head}");
        assert!(tail.starts_with("Prefer execute_code"), "code-mode segment must come second: {tail}");
        assert!(tail.contains("execute_code_read"), "read_only_variant_enabled=true must append the read-only sentence");
        let mut s2 = s.clone();
        s2.code_mode = Some(CodeModeSettings { enabled: true, read_only_variant_enabled: false, ..Default::default() });
        let text2 = smart_routing_instructions(&s2, "en").expect("enabled");
        assert!(!text2.contains("execute_code_read"));
        let zh = smart_routing_instructions(&s, "zh").expect("enabled");
        assert!(zh.starts_with("该服务器通过搜索聚合了众多 MCP 服务器的工具"), "zh prefix first: {zh}");
    }
}

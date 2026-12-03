//! MCP Apps (origin #1600): `io.modelcontextprotocol/ui` extension constants
//! and capability detection.
//!
//! Origin parity: the ui extension is advertised under BOTH `extensions`
//! (SEP-1724 standard map) and `experimental` (legacy key) — some hosts only
//! read one of the two, so dual-key advertising keeps app-only tools visible
//! to every client. Detection (`has_mcp_apps_capability`) reads both keys.

use rmcp::model::{ClientCapabilities, ExperimentalCapabilities, ExtensionCapabilities};
use serde_json::json;
use std::collections::BTreeMap;

pub const MCP_APPS_EXTENSION_ID: &str = "io.modelcontextprotocol/ui";
pub const MCP_APPS_MIME_TYPE: &str = "text/html;profile=mcp-app";

/// The ui extension settings object: the app-only tool UI MIME type.
pub fn ui_extension_settings() -> serde_json::Value {
    json!({ "mimeTypes": [MCP_APPS_MIME_TYPE] })
}

fn ui_settings_object() -> rmcp::model::JsonObject {
    serde_json::from_value(ui_extension_settings()).expect("ui settings is a valid JsonObject")
}

/// Insert the ui extension into an extensions map (SEP-1724 standard key).
pub fn insert_ui_extension(extensions: &mut ExtensionCapabilities) {
    extensions.insert(MCP_APPS_EXTENSION_ID.to_string(), ui_settings_object());
}

/// Insert the ui extension into an experimental map (legacy key).
pub fn insert_ui_experimental(experimental: &mut ExperimentalCapabilities) {
    experimental.insert(MCP_APPS_EXTENSION_ID.to_string(), ui_settings_object());
}

fn scope_declares_ui(scope: Option<&BTreeMap<String, rmcp::model::JsonObject>>) -> bool {
    scope
        .and_then(|m| m.get(MCP_APPS_EXTENSION_ID))
        .and_then(|v| v.get("mimeTypes"))
        .and_then(|v| v.as_array())
        .is_some_and(|a| a.iter().any(|m| m.as_str() == Some(MCP_APPS_MIME_TYPE)))
}

/// Detection parity (origin #1600 `hasMcpAppsCapability`): the peer declared
/// ui support when the extension appears under EITHER key with the app MIME
/// type in its mimeTypes list.
pub fn has_mcp_apps_capability(capabilities: Option<&ClientCapabilities>) -> bool {
    let Some(caps) = capabilities else {
        return false;
    };
    scope_declares_ui(caps.experimental.as_ref())
        || scope_declares_ui(caps.extensions.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rmcp::model::ClientCapabilities;

    #[test]
    fn detects_ui_under_extensions() {
        let mut caps = ClientCapabilities::default();
        let mut extensions = ExtensionCapabilities::new();
        insert_ui_extension(&mut extensions);
        caps.extensions = Some(extensions);
        assert!(has_mcp_apps_capability(Some(&caps)));
    }

    #[test]
    fn detects_ui_under_experimental() {
        let mut caps = ClientCapabilities::default();
        let mut experimental = ExperimentalCapabilities::new();
        insert_ui_experimental(&mut experimental);
        caps.experimental = Some(experimental);
        assert!(has_mcp_apps_capability(Some(&caps)));
    }

    #[test]
    fn rejects_missing_or_wrong_mime_type() {
        assert!(!has_mcp_apps_capability(None));
        assert!(!has_mcp_apps_capability(Some(&ClientCapabilities::default())));
        // Extension present but mimeTypes lacks the app profile → not ui.
        let mut caps = ClientCapabilities::default();
        let mut extensions = ExtensionCapabilities::new();
        extensions.insert(
            MCP_APPS_EXTENSION_ID.to_string(),
            serde_json::from_value(json!({ "mimeTypes": ["text/plain"] }))
                .expect("valid JsonObject"),
        );
        caps.extensions = Some(extensions);
        assert!(!has_mcp_apps_capability(Some(&caps)));
    }
}

//! tools/call arguments 形状校验（MCP 规范：arguments 必须为对象；缺失补 {}）。

/// 校验错误（类型化）；边界转 Err(String)/400。
#[derive(Debug, PartialEq, Eq)]
pub enum CallArgsError {
    NotAnObject,
}

impl std::fmt::Display for CallArgsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotAnObject => write!(f, "arguments must be a JSON object"),
        }
    }
}

/// 缺失/Null → 空对象；对象 → 透传；数组/标量 → Err(NotAnObject)。
pub fn validate_call_arguments(
    args: Option<serde_json::Value>,
) -> Result<serde_json::Value, CallArgsError> {
    match args {
        None | Some(serde_json::Value::Null) => Ok(serde_json::json!({})),
        Some(v) if v.is_object() => Ok(v),
        Some(_) => Err(CallArgsError::NotAnObject),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_call_arguments_three_states() {
        // 缺失 / Null → 空对象
        assert_eq!(validate_call_arguments(None), Ok(serde_json::json!({})));
        assert_eq!(validate_call_arguments(Some(serde_json::Value::Null)), Ok(serde_json::json!({})));
        // 对象透传
        let obj = serde_json::json!({"a": 1});
        assert_eq!(validate_call_arguments(Some(obj.clone())), Ok(obj));
        // 数组 / 字符串 / 数字 → Err 且 Display 文案
        for bad in [
            serde_json::json!([1, 2]),
            serde_json::json!("x"),
            serde_json::json!(42),
        ] {
            let e = validate_call_arguments(Some(bad)).unwrap_err();
            assert_eq!(e, CallArgsError::NotAnObject);
            assert_eq!(e.to_string(), "arguments must be a JSON object");
        }
    }
}

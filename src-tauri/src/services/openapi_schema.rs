//! OpenAPI 3.0 schema conversion for the hand-written `/api/openapi.json`
//! generator (mirror of origin #1447: `openApiSchema.ts` +
//! `resolveEffectiveSchema` from `parameterConversion.ts`).
//!
//! MCP tool input schemas are JSON Schema; the generated documents declare
//! OpenAPI 3.0.3, where `type` must be a string and nullability is expressed
//! with `nullable`. This module rewrites schema fragments accordingly.

use serde_json::{json, Map, Value};

/// JSON Pointer token escape（RFC 6901）：`~`→`~0`、`/`→`~1`。
fn escape_pointer_token(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

/// `decodeURIComponent` 等价：坏百分号编码（`%` 后不足两位十六进制）或
/// 解码结果非 UTF-8 → None（对齐上游 localPointer 的 URIError → None）。
fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            let hi = (hex[0] as char).to_digit(16)?;
            let lo = (hex[1] as char).to_digit(16)?;
            out.push((hi * 16 + lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 上游 `localPointer` 语义：仅处理 `#` 开头的本地引用，返回 decode 后的
/// 完整 pointer（如 `#/$defs/a~1b`）；非 `#` 前缀或坏百分号编码 → None。
fn local_pointer(r#ref: &str) -> Option<String> {
    if !r#ref.starts_with('#') {
        return None;
    }
    percent_decode(r#ref)
}

fn is_null_schema(member: &Value) -> bool {
    member.get("type").and_then(|t| t.as_str()) == Some("null")
}

/// Collect the local definitions of a tool input schema, keyed by JSON
/// Pointer（`#/<container>/<escaped token>`）——含 `~`/`/` 的定义名转义后
/// 与 `$ref` 全串精确匹配，两容器互不串。
pub fn collect_definitions(root_schema: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    for key in ["definitions", "$defs"] {
        if let Some(Value::Object(defs)) = root_schema.get(key) {
            for (k, v) in defs {
                out.insert(
                    format!("#/{}/{}", key, escape_pointer_token(k)),
                    v.clone(),
                );
            }
        }
    }
    out
}

/// Rewrite a schema for OpenAPI 3.0:
/// - `type: [..., 'null']` and `anyOf`/`oneOf` members of `{ type: 'null' }` become `nullable: true`
/// - other `type` lists become an `anyOf`
/// - `const` becomes a single-value `enum`
/// - local `$ref`s to `$defs`/`definitions` are inlined, since the root definitions are not part
///   of the generated document. A reference to a definition that is already being inlined
///   (a recursive schema) becomes an empty schema, which accepts any value.
pub fn to_openapi_schema(schema: &Value, definitions: &Map<String, Value>) -> Value {
    let mut resolving = Vec::new();
    walk(schema, definitions, &mut resolving, 0)
}

/// R25: depth cap for `walk`. The `resolving` set only catches CYCLES; an
/// acyclic $ref chain (A→B→C→…, each def one level deep) recurses once per
/// link with no bound — a malicious server-supplied input_schema with tens of
/// thousands of chained defs would overflow the stack. Same ceiling as
/// `from_openapi_schema` (FROM_OPENAPI_MAX_DEPTH); beyond it we emit an empty
/// schema (accepts anything), matching the recursive-ref fallback.
const TO_OPENAPI_MAX_DEPTH: usize = 128;

fn walk(
    schema: &Value,
    definitions: &Map<String, Value>,
    resolving: &mut Vec<String>,
    depth: usize,
) -> Value {
    if depth > TO_OPENAPI_MAX_DEPTH {
        return Value::Object(Map::new());
    }
    if let Value::Array(items) = schema {
        return Value::Array(
            items
                .iter()
                .map(|item| walk(item, definitions, resolving, depth + 1))
                .collect(),
        );
    }
    if !schema.is_object() {
        return schema.clone();
    }

    let obj = schema.as_object().unwrap();
    let r#ref = obj.get("$ref").cloned();
    let rest: Map<String, Value> = obj
        .iter()
        .filter(|(k, _)| k.as_str() != "$ref" && k.as_str() != "$defs" && k.as_str() != "definitions")
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let node = convert_children(&Value::Object(rest), definitions, resolving, depth + 1);

    if let Some(Value::String(r#ref)) = r#ref {
        if let Some(pointer) = local_pointer(&r#ref) {
            if let Some(target) = definitions.get(&pointer) {
                let converted = if resolving.iter().any(|r| r == &pointer) {
                    // Recursive reference: an empty schema accepts any value.
                    Value::Object(Map::new())
                } else {
                    resolving.push(pointer.clone());
                    let out = walk(target, definitions, resolving, depth + 1);
                    resolving.pop();
                    out
                };
                return normalize_nullability(&merge_shallow(&converted, &node));
            }
        }
        // Not a reference this converter can resolve; keep it as written.
        let mut out = Map::new();
        out.insert("$ref".to_string(), Value::String(r#ref));
        if let Value::Object(m) = node {
            for (k, v) in m {
                out.insert(k, v);
            }
        }
        return Value::Object(out);
    }

    normalize_nullability(&node)
}

/// Shallow merge where `b`'s keys win (origin `{ ...target, ...node }`).
fn merge_shallow(a: &Value, b: &Value) -> Value {
    let mut out = match a {
        Value::Object(m) => m.clone(),
        _ => Map::new(),
    };
    if let Value::Object(m) = b {
        for (k, v) in m {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

fn convert_children(
    node: &Value,
    definitions: &Map<String, Value>,
    resolving: &mut Vec<String>,
    depth: usize,
) -> Value {
    let obj = match node.as_object() {
        Some(o) => o,
        None => return node.clone(),
    };
    let mut converted = Map::new();
    for (key, value) in obj {
        if key == "properties" && value.is_object() {
            let props: Map<String, Value> = value
                .as_object()
                .unwrap()
                .iter()
                .map(|(name, prop)| (name.clone(), walk(prop, definitions, resolving, depth + 1)))
                .collect();
            converted.insert(key.clone(), Value::Object(props));
        } else if ["items", "additionalProperties", "not"].contains(&key.as_str()) {
            converted.insert(key.clone(), walk(value, definitions, resolving, depth + 1));
        } else if ["allOf", "anyOf", "oneOf"].contains(&key.as_str()) && value.is_array() {
            converted.insert(
                key.clone(),
                Value::Array(
                    value
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|item| walk(item, definitions, resolving, depth + 1))
                        .collect(),
                ),
            );
        } else {
            converted.insert(key.clone(), value.clone());
        }
    }
    Value::Object(converted)
}

fn normalize_nullability(node: &Value) -> Value {
    let mut result = match node {
        Value::Object(m) => m.clone(),
        _ => return node.clone(),
    };
    let mut nullable = false;

    if let Some(c) = result.get("const").cloned() {
        if result.get("enum").is_none() {
            result.insert("enum".to_string(), Value::Array(vec![c]));
            result.remove("const");
        }
    }

    if let Some(Value::Array(types)) = result.get("type").cloned().as_ref() {
        let types: Vec<&Value> = types.iter().filter(|t| t.as_str() != Some("null")).collect();
        let accepts_null = types.len() != result["type"].as_array().unwrap().len();
        if types.is_empty() {
            result.remove("type");
        } else if types.len() == 1 {
            result.insert("type".to_string(), types[0].clone());
            if accepts_null {
                nullable = true;
            }
        } else {
            result.remove("type");
            let mut members: Vec<Value> = types
                .iter()
                .map(|t| json!({ "type": (**t).clone() }))
                .collect();
            if accepts_null {
                members[0] = mark_nullable(&members[0], false);
            }
            if result.get("anyOf").is_none() {
                result.insert("anyOf".to_string(), Value::Array(members));
            } else {
                let all_of = result.get("allOf").and_then(|a| a.as_array()).cloned();
                let mut list = all_of.unwrap_or_default();
                list.push(json!({ "anyOf": members }));
                result.insert("allOf".to_string(), Value::Array(list));
            }
        }
    }

    for key in ["anyOf", "oneOf"] {
        let Some(Value::Array(members)) = result.get(key).cloned() else {
            continue;
        };
        if !members.iter().any(is_null_schema) {
            continue;
        }
        let kept: Vec<Value> = members.iter().filter(|m| !is_null_schema(m)).cloned().collect();
        result.remove(key);
        if kept.len() == 1 {
            // The node's own keywords (description, default, ...) take priority over the member's.
            let merged = merge_shallow(&kept[0], &Value::Object(result.clone()));
            result = merged.as_object().cloned().unwrap_or_default();
            nullable = true;
        } else if !kept.is_empty() {
            // `nullable` must sit next to a `type`, so it goes on the first member that has one. One
            // member is enough for anyOf, and for oneOf null has to match exactly one member.
            let typed = kept
                .iter()
                .position(|m| m.get("type").map(|t| t.is_string()).unwrap_or(false));
            let mut kept = kept;
            if let Some(idx) = typed {
                kept[idx] = mark_nullable(&kept[idx], true);
            } else {
                nullable = true;
            }
            result.insert(key.to_string(), Value::Array(kept));
        } else {
            nullable = true;
        }
    }

    if nullable {
        mark_nullable(&Value::Object(result), true)
    } else {
        Value::Object(result)
    }
}

/// Make a schema accept null in OpenAPI 3.0. `nullable` only counts next to a `type`, and an
/// `enum` accepts null only when it lists it. `extend_enum` is false when the schema's own enum
/// is meant to keep excluding null.
fn mark_nullable(schema: &Value, extend_enum: bool) -> Value {
    let mut marked = match schema {
        Value::Object(m) => m.clone(),
        _ => return schema.clone(),
    };
    let has_enum = marked.get("enum").map(|e| e.is_array()).unwrap_or(false);
    if has_enum && extend_enum {
        let includes_null = marked["enum"]
            .as_array()
            .map(|e| e.iter().any(|v| v.is_null()))
            .unwrap_or(false);
        if !includes_null {
            let mut e = marked["enum"].as_array().unwrap().clone();
            e.push(Value::Null);
            marked.insert("enum".to_string(), Value::Array(e));
        }
    }
    let type_is_string = marked.get("type").map(|t| t.is_string()).unwrap_or(false);
    if type_is_string || !has_enum {
        marked.insert("nullable".to_string(), Value::Bool(true));
    }
    Value::Object(marked)
}

/// Resolve the schema that decides how a value is converted. A `type` list or an
/// `anyOf`/`oneOf` union that has exactly one non-null member (the usual encoding of a
/// nullable parameter) is treated as that member; anything more ambiguous is left alone.
pub fn resolve_effective_schema(prop_def: &Value) -> Value {
    let obj = match prop_def.as_object() {
        Some(o) => o,
        None => return prop_def.clone(),
    };
    if let Some(Value::Array(types)) = obj.get("type") {
        let non_null: Vec<&Value> = types.iter().filter(|t| t.as_str() != Some("null")).collect();
        if non_null.len() == 1 {
            let mut out = obj.clone();
            out.insert("type".to_string(), non_null[0].clone());
            return Value::Object(out);
        }
        return prop_def.clone();
    }
    if obj.get("type").is_none() {
        for key in ["anyOf", "oneOf"] {
            let Some(Value::Array(members)) = obj.get(key) else {
                continue;
            };
            // #1905：成员含布尔 true（accept-everything schema）时跳过类型
            // 收敛，coerce 可能改写已合法的输入（如 "007" → 7）。
            if members.iter().any(|m| m == &Value::Bool(true)) {
                return prop_def.clone();
            }
            let non_null: Vec<&Value> = members
                .iter()
                .filter(|m| m.is_object() && m.get("type").and_then(|t| t.as_str()) != Some("null"))
                .collect();
            if non_null.len() == 1 {
                let mut rest = obj.clone();
                rest.remove(key);
                let merged = merge_shallow(&Value::Object(rest), non_null[0]);
                return resolve_effective_schema(&merged);
            }
        }
    }
    prop_def.clone()
}

/// Mirror of origin #1482 `fromOpenApiSchema`: convert an OpenAPI 3.0 input
/// schema back to JSON Schema form. `nullable: true` combined with a string
/// `type` becomes `type: [T, "null"]` (or `["null"]` for `type: "null"`), the
/// `nullable` keyword is stripped, and child schemas are converted recursively.
/// Schema-shaped data under `example`/`default`/`enum` is left untouched.
pub fn from_openapi_schema(schema: &Value) -> Value {
    from_openapi_schema_depth(schema, 0)
}

/// Recursion depth cap: a hostile/deeply-nested spec must not overflow the
/// native stack (Rust stack overflow aborts the process, unlike origin's JS
/// RangeError which is catchable). Beyond the cap the fragment is returned
/// unchanged — degraded but safe.
const FROM_OPENAPI_MAX_DEPTH: usize = 128;

fn from_openapi_schema_depth(schema: &Value, depth: usize) -> Value {
    if depth > FROM_OPENAPI_MAX_DEPTH {
        return schema.clone();
    }
    let Some(obj) = schema.as_object() else {
        return schema.clone();
    };
    let nullable = obj.get("nullable").and_then(|n| n.as_bool()) == Some(true);
    let mut result = obj.clone();
    result.remove("nullable");
    if nullable {
        if let Some(Value::String(t)) = result.get("type").cloned() {
            let new_type = if t == "null" {
                json!(["null"])
            } else {
                json!([t, "null"])
            };
            result.insert("type".to_string(), new_type);
        }
    }
    // Origin #2004: OpenAPI 3.0 exclusive bounds are booleans on
    // minimum/maximum; JSON Schema holds the bound. `exclusiveMinimum: true`
    // + `minimum: 1` becomes `exclusiveMinimum: 1` (bound moved, old
    // minimum removed); a lone boolean (no numeric bound) is dropped — the
    // frontend validator would otherwise ignore the constraint entirely.
    for (exclusive, bound) in [("exclusiveMinimum", "minimum"), ("exclusiveMaximum", "maximum")] {
        let is_true = matches!(result.get(exclusive), Some(Value::Bool(true)));
        if is_true {
            if let Some(Value::Number(bound_num)) = result.get(bound).cloned() {
                result.insert(exclusive.to_string(), Value::Number(bound_num));
                result.remove(bound);
            } else {
                result.remove(exclusive);
            }
        } else if matches!(result.get(exclusive), Some(Value::Bool(false))) {
            // `exclusiveX: false` (non-exclusive) is a 3.0-only keyword —
            // drop it; numeric 3.1-style bounds pass through untouched.
            result.remove(exclusive);
        }
    }
    for (key, value) in result.iter_mut() {
        match key.as_str() {
            "properties" => {
                if let Some(props) = value.as_object() {
                    let converted: Map<String, Value> = props
                        .iter()
                        .map(|(name, prop)| (name.clone(), from_openapi_schema_depth(prop, depth + 1)))
                        .collect();
                    *value = Value::Object(converted);
                }
            }
            "items" | "additionalProperties" | "not" => {
                *value = from_openapi_schema_depth(value, depth + 1);
            }
            "allOf" | "anyOf" | "oneOf" => {
                if let Some(members) = value.as_array() {
                    *value = Value::Array(
                        members
                            .iter()
                            .map(|m| from_openapi_schema_depth(m, depth + 1))
                            .collect(),
                    );
                }
            }
            _ => {}
        }
    }
    Value::Object(result)
}

/// Recursively normalize every schema node in a full OpenAPI/Swagger document
/// (mirror of origin #1482 applied at spec-import time). rmcp-openapi 0.32
/// validates tool-call arguments against the RAW spec schema with the
/// jsonschema crate, where OpenAPI's `nullable` is an unknown keyword — so a
/// client passing null to a nullable parameter is rejected at call time even
/// though list_tools advertises it. Converting `nullable` to `type: [T,
/// "null"]` in the spec itself makes advertisement and call-time validation
/// consistent (rmcp-openapi handles type arrays natively).
pub fn normalize_spec_nullable(value: &mut Value) {
    normalize_spec_nullable_depth(value, 0)
}

/// Depth cap mirrors `from_openapi_schema_depth`: serde_json's 128-level
/// parse limit already bounds real specs, but the walk must never be the
/// deepest recursion in the process (native stack overflow aborts).
const NORMALIZE_SPEC_MAX_DEPTH: usize = 128;

fn normalize_spec_nullable_depth(value: &mut Value, depth: usize) {
    if depth > NORMALIZE_SPEC_MAX_DEPTH {
        return;
    }
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                match key.as_str() {
                    // Parameter/request-body schema nodes.
                    "schema" => *child = from_openapi_schema_depth(child, depth + 1),
                    // Named schema registries: each entry is a schema itself.
                    "schemas" | "definitions" => {
                        if let Some(registry) = child.as_object_mut() {
                            for schema in registry.values_mut() {
                                *schema = from_openapi_schema_depth(schema, depth + 1);
                            }
                        }
                    }
                    // Example/default payloads and object-form enum/const
                    // values are data, not schema — a key literally named
                    // "schema" inside them must not be rewritten (recurring
                    // reviewer finding R10/R12/R19/R25/R27/R28).
                    "example" | "examples" | "default" | "enum" | "const" => {}
                    _ => normalize_spec_nullable_depth(child, depth + 1),
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                normalize_spec_nullable_depth(item, depth + 1);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn to_oapi(v: Value) -> Value {
        to_openapi_schema(&v, &Map::new())
    }

    // ── type lists ──

    #[test]
    fn type_list_with_null_becomes_nullable() {
        assert_eq!(
            to_oapi(json!({"type": ["string", "null"]})),
            json!({"type": "string", "nullable": true})
        );
    }

    #[test]
    fn multi_type_list_with_null_becomes_any_of() {
        assert_eq!(
            to_oapi(json!({"type": ["string", "integer", "null"]})),
            json!({"anyOf": [
                {"type": "string", "nullable": true},
                {"type": "integer"}
            ]})
        );
    }

    #[test]
    fn multi_type_list_without_null_becomes_any_of() {
        assert_eq!(
            to_oapi(json!({"type": ["string", "integer"]})),
            json!({"anyOf": [{"type": "string"}, {"type": "integer"}]})
        );
    }

    #[test]
    fn null_only_type_list_drops_type() {
        assert_eq!(to_oapi(json!({"type": ["null"]})), json!({}));
    }

    // ── const / enum ──

    #[test]
    fn const_becomes_single_value_enum() {
        assert_eq!(
            to_oapi(json!({"const": "a"})),
            json!({"enum": ["a"]})
        );
    }

    #[test]
    fn nullable_type_list_extends_enum_with_null() {
        assert_eq!(
            to_oapi(json!({"type": ["string", "null"], "enum": ["a", "b"]})),
            json!({"type": "string", "enum": ["a", "b", null], "nullable": true})
        );
    }

    #[test]
    fn nullable_type_list_keeps_enum_that_already_has_null() {
        assert_eq!(
            to_oapi(json!({"type": ["string", "null"], "enum": ["a", null]})),
            json!({"type": "string", "enum": ["a", null], "nullable": true})
        );
    }

    #[test]
    fn non_nullable_enum_does_not_accept_null() {
        assert_eq!(
            to_oapi(json!({"type": "string", "enum": ["a"]})),
            json!({"type": "string", "enum": ["a"]})
        );
    }

    // ── anyOf / oneOf with null members ──

    #[test]
    fn any_of_single_member_with_null_merges_member() {
        assert_eq!(
            to_oapi(json!({"anyOf": [{"type": "string", "enum": ["a"]}, {"type": "null"}]})),
            json!({"type": "string", "enum": ["a", null], "nullable": true})
        );
    }

    #[test]
    fn any_of_const_member_with_null() {
        assert_eq!(
            to_oapi(json!({"anyOf": [{"const": "a"}, {"type": "null"}]})),
            json!({"enum": ["a", null]})
        );
    }

    #[test]
    fn any_of_several_members_nullable_on_first_typed() {
        assert_eq!(
            to_oapi(json!({"anyOf": [{"type": "string"}, {"type": "integer"}, {"type": "null"}]})),
            json!({"anyOf": [{"type": "string", "nullable": true}, {"type": "integer"}]})
        );
    }

    #[test]
    fn one_of_several_members_nullable_on_first_typed() {
        assert_eq!(
            to_oapi(json!({"oneOf": [{"type": "string"}, {"type": "integer"}, {"type": "null"}]})),
            json!({"oneOf": [{"type": "string", "nullable": true}, {"type": "integer"}]})
        );
    }

    #[test]
    fn any_of_only_null_members_becomes_nullable() {
        assert_eq!(
            to_oapi(json!({"anyOf": [{"type": "null"}]})),
            json!({"nullable": true})
        );
    }

    #[test]
    fn own_keywords_take_priority_over_merged_member() {
        assert_eq!(
            to_oapi(json!({"anyOf": [{"type": "string"}, {"type": "null"}], "description": "d"})),
            json!({"type": "string", "nullable": true, "description": "d"})
        );
    }

    // ── nested structures ──

    #[test]
    fn nullable_properties_and_array_items_are_converted() {
        assert_eq!(
            to_oapi(json!({
                "type": "object",
                "properties": {
                    "x": {"type": ["string", "integer", "null"]},
                    "y": {"anyOf": [{"type": "boolean"}, {"type": "null"}]}
                }
            })),
            json!({
                "type": "object",
                "properties": {
                    "x": {"anyOf": [{"type": "string", "nullable": true}, {"type": "integer"}]},
                    "y": {"type": "boolean", "nullable": true}
                }
            })
        );
        assert_eq!(
            to_oapi(json!({"type": "array", "items": {"type": ["integer", "null"]}})),
            json!({"type": "array", "items": {"type": "integer", "nullable": true}})
        );
    }

    #[test]
    fn arrays_and_scalars_pass_through() {
        assert_eq!(to_oapi(json!([{"type": ["string", "null"]}])), json!([{"type": "string", "nullable": true}]));
        assert_eq!(to_oapi(json!("plain")), json!("plain"));
        assert_eq!(to_oapi(json!(42)), json!(42));
        assert_eq!(to_oapi(json!(null)), json!(null));
    }

    // ── definitions / $ref ──

    #[test]
    fn collect_definitions_merges_both_keys() {
        let defs = collect_definitions(&json!({
            "$defs": {"A": {"type": "string"}},
            "definitions": {"B": {"type": "number"}}
        }));
        assert_eq!(defs.len(), 2);
        assert_eq!(defs.get("#/$defs/A"), Some(&json!({"type": "string"})));
        assert_eq!(defs.get("#/definitions/B"), Some(&json!({"type": "number"})));
    }

    #[test]
    fn unresolvable_ref_is_kept() {
        assert_eq!(
            to_oapi(json!({"$ref": "#/$defs/Missing"})),
            json!({"$ref": "#/$defs/Missing"})
        );
        assert_eq!(
            to_oapi(json!({"$ref": "https://example.com/schema.json"})),
            json!({"$ref": "https://example.com/schema.json"})
        );
    }

    #[test]
    fn resolvable_ref_is_inlined_with_nullable_conversion() {
        let mut defs = Map::new();
        defs.insert("#/$defs/Limit".to_string(), json!({"type": ["integer", "null"], "minimum": 1}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/Limit"}), &defs),
            json!({"type": "integer", "nullable": true, "minimum": 1})
        );
    }

    #[test]
    fn recursive_ref_becomes_empty_schema() {
        let mut defs = Map::new();
        defs.insert(
            "#/$defs/Node".to_string(),
            json!({"type": "object", "properties": {"child": {"$ref": "#/$defs/Node"}}}),
        );
        let out = to_openapi_schema(&json!({"$ref": "#/$defs/Node"}), &defs);
        // Outer node inlines; the inner recursive reference collapses to {}.
        assert_eq!(out, json!({"type": "object", "properties": {"child": {}}}));
    }

    #[test]
    fn ref_sibling_keywords_win_over_definition() {
        let mut defs = Map::new();
        defs.insert("#/$defs/A".to_string(), json!({"type": "string", "description": "from def"}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/A", "description": "own"}), &defs),
            json!({"type": "string", "description": "own"})
        );
    }

    // ── resolve_effective_schema ──

    #[test]
    fn type_list_resolves_to_single_non_null() {
        assert_eq!(
            resolve_effective_schema(&json!({"type": ["integer", "null"]})),
            json!({"type": "integer"})
        );
    }

    #[test]
    fn ambiguous_type_list_is_left_alone() {
        let def = json!({"type": ["string", "integer"]});
        assert_eq!(resolve_effective_schema(&def), def);
    }

    #[test]
    fn any_of_single_non_null_member_resolves() {
        assert_eq!(
            resolve_effective_schema(&json!({"anyOf": [{"type": "integer"}, {"type": "null"}], "description": "d"})),
            json!({"type": "integer", "description": "d"})
        );
    }

    #[test]
    fn one_of_single_non_null_member_resolves_recursively() {
        assert_eq!(
            resolve_effective_schema(&json!({"oneOf": [{"anyOf": [{"type": "boolean"}, {"type": "null"}]}]})),
            json!({"type": "boolean"})
        );
    }

    #[test]
    fn ambiguous_union_is_left_alone() {
        let def = json!({"anyOf": [{"type": "string"}, {"type": "integer"}]});
        assert_eq!(resolve_effective_schema(&def), def);
    }

    #[test]
    fn definitions_prefix_ref_is_inlined() {
        let mut defs = Map::new();
        defs.insert("#/definitions/A".to_string(), json!({"type": ["string", "null"]}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/definitions/A"}), &defs),
            json!({"type": "string", "nullable": true})
        );
    }

    // ── T9.1（#1814）：转义定义名按 pointer 键解析 ──

    /// `localPointer` 纯函数表：decode 命中 / 坏编码拒绝 / 非 `#` 前缀拒绝。
    #[test]
    fn local_pointer_decodes_and_rejects_bad_encoding() {
        const CASES: &[(&str, Option<&str>)] = &[
            ("#/$defs/a~0b", Some("#/$defs/a~0b")), // 无百分号 → 原样
            ("#/$defs/a%2Fb", Some("#/$defs/a/b")), // %2F → '/'
            ("#/$defs/price%20~01", Some("#/$defs/price ~01")),
            ("#/$defs/100%", None),   // 坏编码：'%' 后无两位十六进制
            ("#/$defs/a%2", None),    // 坏编码：截断
            ("#/$defs/a%ZZ", None),   // 坏编码：非十六进制
            ("https://example.com/x", None), // 非 `#` 前缀
        ];
        for (input, expected) in CASES {
            assert_eq!(local_pointer(input), expected.map(|s| s.to_string()), "input={input}");
        }
    }

    /// 转义名 / %2F ref / 环 / 坏编码 / 跨容器未命中（卡表 1–5、7 行）。
    #[test]
    fn escaped_definition_names_resolve_by_pointer_key() {
        // 1: `~`→`~0` 转义键命中
        let defs = collect_definitions(&json!({"$defs": {"a~b": {"type": "string"}}}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/a~0b"}), &defs),
            json!({"type": "string"})
        );
        // 2: `/`→`~1` 转义键命中
        let defs = collect_definitions(&json!({"$defs": {"a/b": {"type": "number"}}}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/a~1b"}), &defs),
            json!({"type": "number"})
        );
        // 3: %2F ref decode 后与转义键不对齐 → 保留原样
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/a%2Fb"}), &defs),
            json!({"$ref": "#/$defs/a%2Fb"})
        );
        // 4: 环——外层内联、环点 {}
        let defs = collect_definitions(&json!(
            {"$defs": {"Node": {"type": "object", "properties": {"child": {"$ref": "#/$defs/Node"}}}}}
        ));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/Node"}), &defs),
            json!({"type": "object", "properties": {"child": {}}})
        );
        // 5: 坏编码 → 不查表，保留原样
        let defs = collect_definitions(&json!({"$defs": {"100%": {"type": "integer"}}}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/100%"}), &defs),
            json!({"$ref": "#/$defs/100%"})
        );
        // 7: 跨容器未命中 → 保留原样
        let defs = collect_definitions(&json!({"$defs": {"x/y": {"type": "string"}}}));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/definitions/x~1y"}), &defs),
            json!({"$ref": "#/definitions/x~1y"})
        );
    }

    /// 卡表第 6 行：双容器同名定义各内联各自容器侧，互不串。
    #[test]
    fn definition_containers_resolve_independently() {
        let defs = collect_definitions(&json!({
            "$defs": {"B": {"type": "boolean"}},
            "definitions": {"B": {"type": "number"}}
        }));
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/definitions/B"}), &defs),
            json!({"type": "number"})
        );
        assert_eq!(
            to_openapi_schema(&json!({"$ref": "#/$defs/B"}), &defs),
            json!({"type": "boolean"})
        );
    }

    #[test]
    fn additional_properties_and_not_are_converted() {
        assert_eq!(
            to_oapi(json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}})),
            json!({"type": "object", "additionalProperties": {"type": "string", "nullable": true}})
        );
        assert_eq!(
            to_oapi(json!({"not": {"type": ["string", "null"]}})),
            json!({"not": {"type": "string", "nullable": true}})
        );
    }

    #[test]
    fn all_of_members_are_converted() {
        assert_eq!(
            to_oapi(json!({"allOf": [{"type": ["string", "null"]}]})),
            json!({"allOf": [{"type": "string", "nullable": true}]})
        );
    }

    #[test]
    fn const_is_kept_when_enum_already_exists() {
        assert_eq!(
            to_oapi(json!({"const": "a", "enum": ["a", "b"]})),
            json!({"const": "a", "enum": ["a", "b"]})
        );
    }

    #[test]
    fn type_list_with_existing_any_of_merges_via_all_of() {
        assert_eq!(
            to_oapi(json!({"type": ["string", "integer", "null"], "anyOf": [{"type": "boolean"}]})),
            json!({"anyOf": [{"type": "boolean"}], "allOf": [
                {"anyOf": [{"type": "string", "nullable": true}, {"type": "integer"}]}
            ]})
        );
    }

    #[test]
    fn resolve_null_only_type_list_is_left_alone() {
        let def = json!({"type": ["null"]});
        assert_eq!(resolve_effective_schema(&def), def);
    }

    #[test]
    fn resolve_all_null_union_is_left_alone() {
        let def = json!({"anyOf": [{"type": "null"}]});
        assert_eq!(resolve_effective_schema(&def), def);
    }

    /// #1905：anyOf/oneOf 成员含布尔 true（accept-everything schema）时跳过
    /// 类型收敛，防已合法输入被 coerce 改写。
    #[test]
    fn resolve_union_with_true_schema_is_left_alone() {
        let def = json!({"anyOf": [{"type": "integer"}, true]});
        assert_eq!(resolve_effective_schema(&def), def);
        let def = json!({"oneOf": [true, {"type": "string"}]});
        assert_eq!(resolve_effective_schema(&def), def);
        // 无 true 的 union 仍正常收敛。
        let merged = json!({"type": "integer"});
        assert_eq!(
            resolve_effective_schema(&json!({"anyOf": [{"type": "integer"}, {"type": "null"}]})),
            merged
        );
    }

    #[test]
    fn non_string_ref_is_dropped_like_origin() {
        // Origin destructures $ref out of rest regardless of type; a non-string
        // $ref never enters the reference branch and is not kept.
        assert_eq!(to_oapi(json!({"$ref": 1})), json!({}));
    }

    #[test]
    fn plain_schema_passes_through() {
        let def = json!({"type": "string"});
        assert_eq!(resolve_effective_schema(&def), def);
        assert_eq!(resolve_effective_schema(&json!("x")), json!("x"));
    }

    // ---- from_openapi_schema (origin #1482 parity) ----

    #[test]
    fn from_oapi_nullable_string_type_becomes_type_list() {
        assert_eq!(
            from_openapi_schema(&json!({"type": "integer", "format": "int64", "nullable": true})),
            json!({"type": ["integer", "null"], "format": "int64"})
        );
    }

    #[test]
    fn from_oapi_nullable_null_type_becomes_null_only_list() {
        assert_eq!(
            from_openapi_schema(&json!({"type": "null", "nullable": true})),
            json!({"type": ["null"]})
        );
    }

    #[test]
    fn from_oapi_nullable_false_or_missing_type_is_untouched() {
        assert_eq!(
            from_openapi_schema(&json!({"type": "integer", "nullable": false})),
            json!({"type": "integer"})
        );
        // nullable without a string type: keyword stripped, no type inferred.
        assert_eq!(
            from_openapi_schema(&json!({"nullable": true, "enum": ["a"]})),
            json!({"enum": ["a"]})
        );
    }

    #[test]
    fn from_oapi_recurses_into_child_schemas() {
        let schema = json!({
            "type": "object",
            "properties": {
                "value": {"type": "integer", "nullable": true},
                "labels": {"type": "array", "nullable": true, "items": {"type": "string", "nullable": true}}
            },
            "additionalProperties": {"type": "string", "nullable": true},
            "not": {"type": "string", "nullable": true},
            "allOf": [{"type": "string", "nullable": true}],
            "anyOf": [{"type": "string", "nullable": true}, {"type": "integer"}],
            "oneOf": [{"type": "string", "nullable": true}]
        });
        let out = from_openapi_schema(&schema);
        assert!(json!(out).to_string().find("nullable").is_none());
        assert_eq!(out["properties"]["value"]["type"], json!(["integer", "null"]));
        assert_eq!(out["properties"]["labels"]["type"], json!(["array", "null"]));
        assert_eq!(out["properties"]["labels"]["items"]["type"], json!(["string", "null"]));
        assert_eq!(out["additionalProperties"]["type"], json!(["string", "null"]));
        assert_eq!(out["not"]["type"], json!(["string", "null"]));
        assert_eq!(out["allOf"][0]["type"], json!(["string", "null"]));
        assert_eq!(out["anyOf"][0]["type"], json!(["string", "null"]));
        assert_eq!(out["anyOf"][1], json!({"type": "integer"}));
        assert_eq!(out["oneOf"][0]["type"], json!(["string", "null"]));
    }

    #[test]
    fn from_oapi_does_not_rewrite_schema_shaped_data() {
        let data = json!({"type": "string", "nullable": true});
        let out = from_openapi_schema(&json!({
            "type": "object",
            "properties": {"nullable": data.clone()},
            "example": data.clone(),
            "default": data.clone(),
            "enum": [data.clone()]
        }));
        assert_eq!(out["properties"]["nullable"], json!({"type": ["string", "null"]}));
        assert_eq!(out["example"], data);
        assert_eq!(out["default"], data);
        assert_eq!(out["enum"], json!([data]));
    }

    #[test]
    fn from_oapi_non_objects_pass_through() {
        assert_eq!(from_openapi_schema(&json!(null)), json!(null));
        assert_eq!(from_openapi_schema(&json!("x")), json!("x"));
        assert_eq!(from_openapi_schema(&json!([1, 2])), json!([1, 2]));
        assert_eq!(from_openapi_schema(&json!(false)), json!(false));
    }


    #[test]
    fn spec_normalization_covers_parameters_body_and_components() {
        let mut spec = json!({
            "openapi": "3.0.0",
            "paths": {
                "/stories": {
                    "patch": {
                        "parameters": [
                            {"name": "q", "in": "query", "schema": {"type": "integer", "nullable": true}}
                        ],
                        "requestBody": {
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "parent": {"type": "string", "nullable": true},
                                            "labels": {"type": "array", "nullable": true, "items": {"type": "string", "nullable": true}}
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            "components": {
                "schemas": {
                    "Story": {"type": "object", "properties": {"id": {"type": "integer", "nullable": true}}}
                }
            },
            "info": {"title": "t", "version": "1", "description": null}
        });
        normalize_spec_nullable(&mut spec);
        let params = &spec["paths"]["/stories"]["patch"]["parameters"][0]["schema"];
        assert_eq!(params["type"], json!(["integer", "null"]));
        let body = &spec["paths"]["/stories"]["patch"]["requestBody"]["content"]["application/json"]["schema"];
        assert_eq!(body["properties"]["parent"]["type"], json!(["string", "null"]));
        assert_eq!(body["properties"]["labels"]["items"]["type"], json!(["string", "null"]));
        let comp = &spec["components"]["schemas"]["Story"]["properties"]["id"];
        assert_eq!(comp["type"], json!(["integer", "null"]));
        // Non-schema document fields are untouched.
        assert_eq!(spec["info"]["description"], json!(null));
        assert!(spec["paths"]["/stories"]["patch"]["requestBody"]["content"]["application/json"]["schema"]["properties"]["parent"]
            .get("nullable").is_none());
    }

    #[test]
    fn spec_normalization_handles_swagger_definitions_and_arrays() {
        let mut spec = json!({
            "swagger": "2.0",
            "definitions": {"Pet": {"type": "string", "nullable": true}},
            "paths": {
                "/a": {"get": {"parameters": [
                    {"name": "b", "in": "body", "schema": {"type": "integer", "nullable": false}}
                ]}}
            },
            "tags": [{"name": "x"}]
        });
        normalize_spec_nullable(&mut spec);
        assert_eq!(spec["definitions"]["Pet"]["type"], json!(["string", "null"]));
        // nullable:false keeps the plain string type.
        assert_eq!(spec["paths"]["/a"]["get"]["parameters"][0]["schema"]["type"], json!("integer"));
        assert_eq!(spec["tags"][0]["name"], json!("x"));
    }

    #[test]
    fn from_oapi_deep_nesting_is_bounded_not_abort() {        // A hostile spec nested far beyond the cap must not overflow the
        // native stack (abort); beyond the cap fragments pass through intact.
        let mut schema = json!({"type": "string", "nullable": true});
        for _ in 0..(FROM_OPENAPI_MAX_DEPTH + 16) {
            schema = json!({ "items": schema });
        }
        let out = from_openapi_schema(&schema);
        // Walk back down: the whole chain survives, but the innermost region
        // past the cap is the unconverted clone (nullable keyword preserved).
        let mut node = &out;
        let mut depth = 0;
        while let Some(items) = node.get("items") {
            node = items;
            depth += 1;
        }
        assert_eq!(depth, FROM_OPENAPI_MAX_DEPTH + 16);
        assert_eq!(node, &json!({"type": "string", "nullable": true}));
    }
}

#[cfg(test)]
mod r25_depth_tests {
    use super::*;

    #[test]
    fn to_openapi_schema_acyclic_ref_chain_is_depth_capped() {
        // R25: an acyclic $ref chain longer than TO_OPENAPI_MAX_DEPTH must
        // not overflow the stack — walk stops at the cap and emits an empty
        // (accept-anything) schema for the tail.
        let mut defs = Map::new();
        let chain_len = TO_OPENAPI_MAX_DEPTH + 64;
        for i in 0..chain_len {
            let next = format!("#/definitions/D{}", i + 1);
            defs.insert(
                format!("#/definitions/D{}", i),
                serde_json::Value::Object(
                    serde_json::json!({ "$ref": next }).as_object().unwrap().clone(),
                ),
            );
        }
        defs.insert(
            format!("#/definitions/D{}", chain_len),
            serde_json::Value::Object(
                serde_json::json!({ "type": "string" }).as_object().unwrap().clone(),
            ),
        );
        let schema = serde_json::json!({ "$ref": "#/definitions/D0" });
        // Must return (no stack overflow / abort).
        let out = to_openapi_schema(&schema, &defs);
        assert!(out.is_object());
    }
}

#[cfg(test)]
mod t21_exclusive_bounds_tests {
    use super::from_openapi_schema;
    use serde_json::json;

    /// T21.5（origin #2004）：OpenAPI 3.0 布尔 exclusive 边界 → JSON Schema 数值边界。
    #[test]
    fn boolean_exclusive_bounds_convert_to_numeric() {
        let got = from_openapi_schema(&json!({
            "type": "integer",
            "minimum": 1,
            "exclusiveMinimum": true,
            "maximum": 10,
            "exclusiveMaximum": true
        }));
        assert_eq!(got["exclusiveMinimum"], json!(1));
        assert!(got.get("minimum").is_none(), "old bound must be removed");
        assert_eq!(got["exclusiveMaximum"], json!(10));
        assert!(got.get("maximum").is_none());
    }

    #[test]
    fn lone_boolean_exclusive_is_dropped() {
        let got = from_openapi_schema(&json!({ "type": "integer", "exclusiveMinimum": true }));
        assert!(got.get("exclusiveMinimum").is_none());
        // false 形态同样移除（3.0 专属关键字）。
        let got = from_openapi_schema(&json!({ "type": "integer", "exclusiveMaximum": false }));
        assert!(got.get("exclusiveMaximum").is_none());
    }

    #[test]
    fn numeric_31_bounds_pass_through() {
        // 3.1 数值形态原样保留（上游只动布尔形态）。
        let got = from_openapi_schema(&json!({ "type": "integer", "exclusiveMinimum": 5 }));
        assert_eq!(got["exclusiveMinimum"], json!(5));
    }

    #[test]
    fn nested_properties_converted_recursively() {
        let got = from_openapi_schema(&json!({
            "type": "object",
            "properties": {
                "page": { "type": "integer", "minimum": 0, "exclusiveMinimum": true }
            }
        }));
        assert_eq!(got["properties"]["page"]["exclusiveMinimum"], json!(0));
        assert!(got["properties"]["page"].get("minimum").is_none());
    }
}

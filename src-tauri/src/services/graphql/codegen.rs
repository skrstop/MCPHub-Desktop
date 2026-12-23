//! Variables → JSON Schema derivation (upstream `buildInputSchema` /
//! `nullableTypeToJsonSchema` / `typeToJsonSchema` / `namedTypeToJsonSchema` /
//! `enumToJsonSchema` / `inputObjectToJsonSchema` parity).
//!
//! Table-driven: adding a built-in scalar = one row in [`SCALAR_JSON_TYPES`];
//! unknown custom scalars fall back to `{"type":"string"}` + a warning.

use apollo_compiler::ast::Type;
use apollo_compiler::executable::{ExecutableDocument, Operation};
use apollo_compiler::schema::{EnumType, InputObjectType, Schema};
use apollo_compiler::validation::Valid;

/// Extension point: add a custom scalar = add a row here; unknown custom
/// scalars fall back to `{"type":"string"}` + warning.
pub const SCALAR_JSON_TYPES: &[(&str, &str)] = &[
    ("String", "string"),
    ("ID", "string"),
    ("Int", "integer"),
    ("Float", "number"),
    ("Boolean", "boolean"),
];

/// Derive the tool inputSchema from the operation's variable definitions.
pub fn build_input_schema(
    schema: &Valid<Schema>,
    _document: &ExecutableDocument,
    operation: &Operation,
    warnings: &mut Vec<String>,
) -> serde_json::Value {
    let mut properties = serde_json::Map::new();
    let mut required: Vec<serde_json::Value> = Vec::new();

    for variable in &operation.variables {
        let variable_name = variable.name.to_string();
        let mut property = nullable_type_to_json_schema(
            schema,
            &variable.ty,
            warnings,
            &format!("Variable ${variable_name}"),
            &mut Vec::new(),
        );
        // apollo-compiler exposes no comment/docstring surface for variable
        // definitions — descriptions are omitted rather than fabricated.
        if let Some(default) = &variable.default_value {
            if let Ok(v) = serde_json::to_value(default.as_ref()) {
                property["default"] = v;
            }
        }
        let is_non_null = is_non_null_type(&variable.ty);
        let has_default = variable.default_value.is_some();
        properties.insert(variable_name.clone(), property);
        if is_non_null && !has_default {
            required.push(serde_json::Value::String(variable_name));
        }
    }

    let mut out = serde_json::Map::new();
    out.insert("type".to_string(), serde_json::Value::String("object".to_string()));
    out.insert("properties".to_string(), serde_json::Value::Object(properties));
    if !required.is_empty() {
        out.insert("required".to_string(), serde_json::Value::Array(required));
    }
    serde_json::Value::Object(out)
}

fn is_non_null_type(ty: &Type) -> bool {
    matches!(ty, Type::NonNullNamed(_) | Type::NonNullList(_))
}

/// Nullable type → `anyOf: [T, null]` (strict function-calling modes accept
/// `anyOf`; a nullable enum/input object needs a member to pair with null).
fn nullable_type_to_json_schema(
    schema: &Valid<Schema>,
    ty: &Type,
    warnings: &mut Vec<String>,
    context: &str,
    resolving: &mut Vec<String>,
) -> serde_json::Value {
    if is_non_null_type(ty) {
        return type_to_json_schema(schema, ty, warnings, context, resolving);
    }
    serde_json::json!({
        "anyOf": [
            type_to_json_schema(schema, ty, warnings, context, resolving),
            { "type": "null" }
        ]
    })
}

fn type_to_json_schema(
    schema: &Valid<Schema>,
    ty: &Type,
    warnings: &mut Vec<String>,
    context: &str,
    resolving: &mut Vec<String>,
) -> serde_json::Value {
    match ty {
        Type::List(inner) | Type::NonNullList(inner) => serde_json::json!({
            "type": "array",
            "items": nullable_type_to_json_schema(schema, inner, warnings, context, resolving),
        }),
        Type::Named(_) | Type::NonNullNamed(_) => {
            named_type_to_json_schema(schema, ty, warnings, context, resolving)
        }
    }
}

fn named_type_to_json_schema(
    schema: &Valid<Schema>,
    ty: &Type,
    warnings: &mut Vec<String>,
    context: &str,
    resolving: &mut Vec<String>,
) -> serde_json::Value {
    let name = match ty {
        Type::Named(n) | Type::NonNullNamed(n) => n.to_string(),
        Type::List(_) | Type::NonNullList(_) => {
            return type_to_json_schema(schema, ty, warnings, context, resolving)
        }
    };

    // Built-in scalars: table lookup.
    if let Some((_, json_type)) = SCALAR_JSON_TYPES.iter().find(|(n, _)| *n == name) {
        return serde_json::json!({ "type": json_type });
    }

    match schema.types.get(name.as_str()) {
        Some(apollo_compiler::schema::ExtendedType::Enum(en)) => enum_to_json_schema(en),
        Some(apollo_compiler::schema::ExtendedType::InputObject(input)) => {
            // Named types are inlined rather than referenced: a tool schema is
            // handed to clients that do not resolve `#/$defs`.
            if resolving.contains(&name) {
                // A recursive input type cannot be expanded finitely; an
                // unconstrained schema accepts any value.
                return serde_json::json!({});
            }
            resolving.push(name);
            let out = input_object_to_json_schema(input, schema, warnings, context, resolving);
            resolving.pop();
            out
        }
        _ => {
            // Custom scalar (or a non-input type the validator already
            // rejected): no JSON Schema representation — accept any value via
            // the string fallback + warning.
            warnings.push(format!("{context} uses custom scalar '{name}', which has no JSON Schema representation; the generated schema accepts any value."));
            serde_json::json!({ "type": "string" })
        }
    }
}

fn enum_to_json_schema(en: &EnumType) -> serde_json::Value {
    let values: Vec<serde_json::Value> = en
        .values
        .keys()
        .map(|v| serde_json::Value::String(v.to_string()))
        .collect();
    let value_lines: Vec<String> = en.values.keys().map(|v| v.to_string()).collect();
    let description = match &en.description {
        Some(d) => format!("{}\n\nValues:\n{}", d, value_lines.join("\n")),
        None => format!("Values:\n{}", value_lines.join("\n")),
    };
    serde_json::json!({
        "type": "string",
        "enum": values,
        "description": description,
    })
}

fn input_object_to_json_schema(
    input: &InputObjectType,
    schema: &Valid<Schema>,
    warnings: &mut Vec<String>,
    _context: &str,
    resolving: &mut Vec<String>,
) -> serde_json::Value {
    let mut properties = serde_json::Map::new();
    let mut required: Vec<serde_json::Value> = Vec::new();

    for (field_name, field) in input.fields.iter() {
        let field_context = format!("Input field {}.{}", input.name, field_name);
        let mut property = nullable_type_to_json_schema(
            schema,
            field.ty.as_ref(),
            warnings,
            &field_context,
            resolving,
        );
        if let Some(default) = &field.default_value {
            if let Ok(v) = serde_json::to_value(default.as_ref()) {
                property["default"] = v;
            }
        }
        let is_non_null = is_non_null_type(field.ty.as_ref());
        properties.insert(field_name.to_string(), property);
        if is_non_null && field.default_value.is_none() {
            required.push(serde_json::Value::String(field_name.to_string()));
        }
    }

    let mut out = serde_json::Map::new();
    out.insert("type".to_string(), serde_json::Value::String("object".to_string()));
    if let Some(d) = &input.description {
        out.insert("description".to_string(), serde_json::Value::String(d.to_string()));
    }
    out.insert("properties".to_string(), serde_json::Value::Object(properties));
    if !required.is_empty() {
        out.insert("required".to_string(), serde_json::Value::Array(required));
    }
    serde_json::Value::Object(out)
}

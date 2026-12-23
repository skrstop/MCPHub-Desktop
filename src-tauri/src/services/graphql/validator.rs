//! Read-only enforcement, spec validation and tool-description resolution
//! (upstream `buildOperationTool` validation half).

use apollo_compiler::executable::{ExecutableDocument, Operation};
use apollo_compiler::validation::Valid;

use super::GraphqlError;

/// Only queries are exposed as tools; mutations and subscriptions are
/// rejected (upstream: `Operation must be a query; <kind> is not supported`).
pub fn enforce_read_only(operation: &Operation) -> Result<(), GraphqlError> {
    if !operation.operation_type.is_query() {
        let kind = if operation.operation_type.is_mutation() {
            "mutation"
        } else {
            "subscription"
        };
        return Err(GraphqlError::NotQuery(kind.to_string()));
    }
    Ok(())
}

/// The operation must be named (the name becomes the tool name).
pub fn require_named(operation: &Operation) -> Result<String, GraphqlError> {
    operation
        .name
        .as_ref()
        .map(|n| n.to_string())
        .ok_or(GraphqlError::Unnamed)
}

/// Full spec validation of the operation against the schema (consume-style).
/// Multiple errors are joined with `; `.
pub fn validate_against_schema(
    schema: &Valid<apollo_compiler::schema::Schema>,
    document: ExecutableDocument,
    op_name: &str,
) -> Result<ExecutableDocument, GraphqlError> {
    document
        .validate(schema)
        .map_err(|e| GraphqlError::SchemaInvalid(op_name.to_string(), e.to_string()))
        .map(Valid::into_inner)
}

/// Tool description priority (two tiers only — the executable AST has no
/// description field on operations, so no "operation description" middle tier
/// and no schema-derived tier): override > fixed fallback.
pub fn resolve_tool_description(operation: &Operation, override_desc: Option<String>) -> String {
    if let Some(desc) = override_desc.filter(|d| !d.trim().is_empty()) {
        return desc;
    }
    format!("GraphQL query {}", operation.name.as_ref().map(|n| n.to_string()).unwrap_or_default()).trim().to_string()
}

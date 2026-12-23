//! Document parsing (upstream `parseDocument` / `singleOperation` /
//! `withoutDescriptions` parity, via apollo-compiler 1.34).

use apollo_compiler::executable::{ExecutableDocument, Operation};
use apollo_compiler::schema::Schema;
use apollo_compiler::validation::Valid;

use super::GraphqlError;

/// Parse (syntax) then validate (spec) a schema document into `Valid<Schema>`.
pub fn parse_schema(sdl: &str) -> Result<Valid<Schema>, GraphqlError> {
    Schema::parse(sdl, "schema.graphql")
        .map_err(|e| GraphqlError::SchemaInvalid("<schema>".to_string(), e.to_string()))?
        .validate()
        .map_err(|e| GraphqlError::SchemaInvalid("<schema>".to_string(), e.to_string()))
}

/// Parse an operation document against a validated schema (syntax only; spec
/// validation lives in [`super::validator`]).
pub fn parse_document(
    schema: &Valid<Schema>,
    source: &str,
) -> Result<ExecutableDocument, GraphqlError> {
    ExecutableDocument::parse(schema, source, "operation.graphql")
        .map_err(|e| GraphqlError::Parse(e.to_string()))
}

/// The document must contain exactly one operation definition.
pub fn single_operation(document: &ExecutableDocument) -> Result<&Operation, GraphqlError> {
    let count = usize::from(document.operations.anonymous.is_some()) + document.operations.named.len();
    if count != 1 {
        return Err(GraphqlError::NotSingleOperation(count));
    }
    if let Some(op) = document.operations.anonymous.as_ref() {
        return Ok(op);
    }
    // Exactly one named operation (count == 1 guarantees a next()).
    Ok(document
        .operations
        .named
        .values()
        .next()
        .ok_or(GraphqlError::NotSingleOperation(0))?)
}

/// The executable AST (apollo-compiler 1.34) has no description fields on
/// operations/variable definitions/fragments, so the serialized document is
/// naturally description-free — there is nothing to strip.
pub fn without_descriptions(document: &ExecutableDocument) -> String {
    document.serialize().to_string()
}

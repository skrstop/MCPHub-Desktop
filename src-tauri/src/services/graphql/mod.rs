//! GraphQL server type service layer (upstream #1663).
//!
//! Module split by responsibility (T0.0⑧: one responsibility per file):
//! - [`parser`] — document parsing (schema + operation), single-operation check
//! - [`validator`] — read-only enforcement, spec validation, description resolution
//! - [`codegen`] — variables → JSON Schema (table-driven scalar map)
//! - [`executor`] — HTTP execution (SSRF double-check, no redirects, oauth2)
//!
//! `mod.rs` holds the shared contract: [`OperationSource`] strategy enum,
//! [`SchemaProvider`], the typed [`GraphqlError`] and the top-level
//! [`build_operation_tool`] orchestration (no business logic).

pub mod codegen;
pub mod executor;
pub mod parser;
pub mod validator;

#[cfg(test)]
mod tests;

use std::path::Path;

use apollo_compiler::executable::ExecutableDocument;
use apollo_compiler::schema::Schema;
use apollo_compiler::validation::Valid;

/// Document source strategy enum (Inline/Path two-state; the
/// "document|path exactly one" rule is enforced on construction AND read).
#[derive(Debug, Clone)]
pub enum OperationSource {
    Inline(String),
    Path { path: String },
}

/// Schema document provider: inline SDL, or a file inside the root boundary
/// (the File implementation shares [`read_document`]'s lexical + realpath
/// double check).
pub trait SchemaProvider {
    fn schema_document(&self) -> Result<String, GraphqlError>;
}

/// Security context for local file reads (upstream `GraphQLSourceContext`).
#[derive(Debug, Clone, Default)]
pub struct FileSourceContext {
    pub root: Option<String>,
    pub allow_local_files: bool,
}

/// Typed error enum — every failure path goes through here (no bare Strings).
#[derive(Debug, thiserror::Error)]
pub enum GraphqlError {
    #[error("Failed to parse operation: {0}")]
    Parse(String),
    #[error("Document must contain exactly one operation, found {0}")]
    NotSingleOperation(usize),
    #[error("Operation must be a query; {0} is not supported")]
    NotQuery(String),
    #[error("Operation must be named")]
    Unnamed,
    #[error("Operation '{0}' is invalid against the schema: {1}")]
    SchemaInvalid(String, String),
    #[error("GraphQL {0} must specify exactly one of inline document or path")]
    SourceAmbiguous(String),
    #[error("GraphQL {0} path requires an admin-owned server")]
    LocalFilesDenied(String),
    #[error("GraphQL {0} path requires graphql.root to define the allowed directory")]
    RootMissing(String),
    #[error("GraphQL {0} path resolves outside graphql.root")]
    OutsideRoot(String),
    #[error("Duplicate GraphQL operation name '{0}'")]
    DuplicateToolName(String),
    #[error("GraphQL request failed: {0}")]
    ExecHttp(u16),
    #[error("GraphQL request redirected; redirects are not followed")]
    ExecRedirect,
}

/// One predefined GraphQL operation exposed as an MCP tool.
#[derive(Debug, Clone)]
pub struct OperationTool {
    /// Tool name = operation name
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
    /// Printable document sent upstream (executable AST has no description
    /// nodes, so serialize output is already description-free).
    pub document: String,
    pub warnings: Vec<String>,
}

/// Per-operation config overrides.
#[derive(Debug, Clone, Default)]
pub struct OperationOverrides {
    pub description: Option<String>,
}

/// Top-level orchestration: parser → validator → codegen, no business logic.
pub fn build_operation_tool(
    schema: &dyn SchemaProvider,
    source: &OperationSource,
    ov: OperationOverrides,
) -> Result<OperationTool, GraphqlError> {
    let sdl = schema.schema_document()?;
    let valid_schema = parser::parse_schema(&sdl)?;
    let op_source = match source {
        OperationSource::Inline(text) => text.clone(),
        // Path sources are resolved by the caller (executor) before reaching
        // this pure pipeline; reaching here with a Path is a contract breach.
        OperationSource::Path { .. } => {
            return Err(GraphqlError::SourceAmbiguous("operation".to_string()))
        }
    };
    let document = parser::parse_document(&valid_schema, &op_source)?;
    let operation = parser::single_operation(&document)?.clone();
    validator::enforce_read_only(&operation)?;
    let op_name = validator::require_named(&operation)?.to_string();
    let description = validator::resolve_tool_description(&operation, ov.description);
    let validated = validator::validate_against_schema(&valid_schema, document, &op_name)?;
    let mut warnings = Vec::new();
    let input_schema =
        codegen::build_input_schema(&valid_schema, &validated, &operation, &mut warnings);
    let document_text = parser::without_descriptions(&validated);
    Ok(OperationTool {
        name: op_name,
        description,
        input_schema,
        document: document_text,
        warnings,
    })
}

/// Read a document from its source (inline or root-bounded path). Semantics
/// mirror upstream `utils/graphqlSources.ts`: inline and path are
/// exactly-one; path requires an admin-owned server and a configured root;
/// the lexical path is checked BEFORE touching the filesystem (no ENOENT side
/// channel), then realpath is re-checked (symlink escape).
pub fn read_document(
    source: &OperationSource,
    ctx: &FileSourceContext,
    label: &str,
) -> Result<String, GraphqlError> {
    match source {
        OperationSource::Inline(text) => Ok(text.clone()),
        OperationSource::Path { path } => {
            let trimmed = path.trim();
            if trimmed.is_empty() {
                return Err(GraphqlError::SourceAmbiguous(label.to_string()));
            }
            if !ctx.allow_local_files {
                return Err(GraphqlError::LocalFilesDenied(label.to_string()));
            }
            let root = ctx
                .root
                .as_deref()
                .filter(|r| !r.trim().is_empty())
                .ok_or_else(|| GraphqlError::RootMissing(label.to_string()))?;
            let root_real = std::fs::canonicalize(root)
                .map_err(|_| GraphqlError::RootMissing(label.to_string()))?;
            let target = root_real.join(trimmed);
            // Lexical check before touching the filesystem.
            if !is_inside(&root_real, &target) {
                return Err(GraphqlError::OutsideRoot(label.to_string()));
            }
            let target_real = std::fs::canonicalize(&target)
                .map_err(|_| GraphqlError::OutsideRoot(label.to_string()))?;
            if !is_inside(&root_real, &target_real) {
                return Err(GraphqlError::OutsideRoot(label.to_string()));
            }
            std::fs::read_to_string(&target_real)
                .map_err(|_| GraphqlError::OutsideRoot(label.to_string()))
        }
    }
}

/// `path.relative(root, target)` does not start with `..` and is not absolute.
fn is_inside(root: &Path, target: &Path) -> bool {
    if target == root {
        return true;
    }
    target.strip_prefix(root).is_ok()
}

/// Inline-SDL schema provider.
pub struct InlineSchemaProvider {
    pub sdl: String,
}

impl SchemaProvider for InlineSchemaProvider {
    fn schema_document(&self) -> Result<String, GraphqlError> {
        Ok(self.sdl.clone())
    }
}

/// File-backed schema provider (schemaPath inside root).
pub struct FileSchemaProvider {
    pub source: OperationSource,
    pub ctx: FileSourceContext,
}

impl SchemaProvider for FileSchemaProvider {
    fn schema_document(&self) -> Result<String, GraphqlError> {
        read_document(&self.source, &self.ctx, "schema")
    }
}

/// Parse a schema document into a validated schema (shared by tests).
pub fn parse_valid_schema(sdl: &str) -> Result<Valid<Schema>, GraphqlError> {
    parser::parse_schema(sdl)
}

/// Parse an operation document against a validated schema (shared by tests).
pub fn parse_valid_document(
    schema: &Valid<Schema>,
    source: &str,
) -> Result<ExecutableDocument, GraphqlError> {
    parser::parse_document(schema, source)
}

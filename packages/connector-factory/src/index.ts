// @connectai/connector-factory barrel. The harness and the privacy lint are the two importable
// surfaces a connector package consumes; the templates/ directory (codegen + spec template) is read
// by the /buildConnector pipeline, not imported as code.

export * from "./privacy-lint.js";
export * from "./harness.js";

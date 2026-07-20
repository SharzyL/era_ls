// Public library API for embedding era_ls.
//
// era_ls ships as an LSP server + CLI checker (see `cli` / `server` build
// entries), but its parser and project model are also consumable as a library.
// The `era_rt` runtime imports this surface as its compiler front-end: scan +
// parse + index a game, then lower the resulting AST to an executable image.
//
// Only additive changes here — downstream (era_rt) depends on this contract.

// Core: parsing, AST, positions, diagnostics.
export * from "./core/parse.js";
export * from "./core/ast.js";
export * from "./core/text.js";
export * from "./core/diagnostics.js";

// Project model: cross-file index, CSV name families, dispatch analysis.
export * from "./project/index.js";
export * from "./project/csv.js";
export * from "./project/scanner.js";
export * from "./project/dispatch.js";

// Builtin catalog (commands, methods, variables, event/system functions).
export * from "./builtins/index.js";

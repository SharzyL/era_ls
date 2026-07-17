{ lib, tree-sitter, nodejs, jq }:

# Compiles the tree-sitter-era grammar into a loadable shared object.
# `generate = true` regenerates src/parser.c from grammar.js (which reads the
# committed src/commands.json), then compiles it together with src/scanner.c.
tree-sitter.buildGrammar {
  language = "era";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ./tree-sitter-era;
    fileset = lib.fileset.unions [
      ./tree-sitter-era/grammar.js
      ./tree-sitter-era/tree-sitter.json
      ./tree-sitter-era/src
      ./tree-sitter-era/queries
    ];
  };
  generate = true;
  nativeBuildInputs = [ nodejs jq tree-sitter ];

  meta = {
    description = "Tree-sitter grammar for ERA (Emuera Basic)";
    license = lib.licenses.mit;
    platforms = lib.platforms.all;
  };
}

# era_ls

A language server and static checker for **ERB** — the scripting language of the
[Emuera](https://ja.osdn.net/projects/emuera/) game engine (targeting the
Emuera 1824+v18 dialect). It parses ERB the way Emuera does and reports the
same kinds of errors, both from the command line (for CI) and live in an editor.

Written in TypeScript; ships a single `era-ls` binary that is both a CLI checker
(`era-ls check`) and an LSP server (`era-ls lsp`).

## Capabilities

### Static checker (CLI)

```
era-ls check <gamedir> [--format pretty|short|json] [--min-severity error|warning|info|hint]
```

- Scans every `*.ERB` / `*.ERH` under `<gamedir>/ERB` plus the `*.csv`
  definitions under `<gamedir>/CSV`, builds a project-wide index, and reports
  syntax **and** cross-file diagnostics.
- **Encoding-aware**: auto-detects UTF-8 (BOM), UTF-16 (LE/BE, BOM), and
  Shift_JIS / CP932 per file. Handles CRLF and full-width identifiers.
- **Compiler-style output** (`pretty`, default): a source snippet with a caret
  underline, aligned correctly under full-width Japanese/CJK text and tabs.
  `short` is a one-line-per-diagnostic format for grepping; `json` is a stable
  machine format.
- **Exit codes** for CI: `0` clean, `1` errors found, `2` usage error.
- Fast: a full several-hundred-file game checks in well under a second.

```
error[ERA200]: CALL target @HELPER is not defined
  --> ERB/SHOP/SHOP.ERB:42:7
   |
42 | 	CALL HELPER, ARG
   | 	     ^^^^^^
```

### Batch CSV rename (for translation)

```
era-ls rename-csv <gamedir> <renames.csv> [--apply] [--strings] [--format pretty|json]
```

Renames CSV constants in bulk from a `type,orig,after` table — where `type` is
the CSV family (its filename without `.csv`, e.g. `CFLAG`, `TALENT`, `PALAM`; a
variable name like `UP` or `STR` is also accepted and resolved to its family):

```csv
; family,original,translated
CFLAG,優先順位,priority
EXP,Ｖ経験,V_experience
```

For each row it rewrites the `.csv` row **and every `VAR:name` subscript use
across the project**, family-scoped (a `PALAM` rename touches `UP:`, `DOWN:`,
`JUEL:`, … alike). It **dry-runs by default**; `--apply` writes the changes
**preserving each file's original encoding and BOM** (UTF-8-BOM / Shift_JIS /
UTF-16). String literals equal to `orig` (e.g. `GETNUM(EXP, "Ｖ経験")`) are
reported as **possible dynamic references** and left alone unless you pass
`--strings`. Unknown families, missing names, and name collisions are reported;
exits non-zero if any row failed.

A `@FUNC`-typed row renames a **SELECTCASE dispatch key** instead — the
`CASE "orig"` branch of `@FUNC` plus every literal `FUNC("orig")` caller
(precisely, not by coincidental string value):

```csv
; @dispatcher,original-key,new-key
@COND,昼,daytime
```

The new key may be any string (spaces / full-width allowed). Because a key
passed through a variable or a `TRYCALLFORM FUNC{…}` can't be found statically,
a dispatch rename is **skipped with a warning** whenever a caller could reach
the key that way — renaming only the visible sites would leave the `CASE` no
longer matching the old runtime value. Pass **`--force`** to rename the findable
sites anyway (the `CASE` plus every literal caller) and report the call sites it
couldn't update, so you can fix those by hand.

### Language server (LSP, stdio)

`era-ls lsp` speaks LSP over stdio (works with Neovim's built-in client, VS
Code, etc.). Capabilities:

| Feature | Notes |
| --- | --- |
| **Diagnostics** | Syntax + cross-file, pushed on open/change; all open buffers are revalidated on a change so cross-file resolution stays current. |
| **Go-to-definition** | `CALL`/`JUMP`/`CALLF` target & expression funcall → the `@function`; `GOTO` → the `$label`; a variable → its function-local `#DIM`/`#DIMS`/`VARI`/`VARS` declaration, else ERH global, else `#DEFINE` (correct per-function scoping and shadowing); a CSV subscript name (e.g. `CFLAG:優先順位`) → the row in the `.csv` file; a **string-literal argument** of a call → the `CASE "arg"` branch of the callee, when it dispatches on that argument with a `SELECTCASE` (e.g. `COND("昼")` → the matching `CASE` in `@COND`), incl. calls inside FORM strings. |
| **References** | Function call sites project-wide; `$label` and local-variable uses within a function (including uses as subscripts); CSV-constant subscript uses project-wide; a `CASE "key"` of an argument-dispatching `SELECTCASE` → every caller passing that string. |
| **Rename** | Functions (declaration + every static call site), `$labels`, local variables, **CSV constants** (the `.csv` row plus every `VAR:name` subscript use across the project, family-scoped), and **SELECTCASE dispatch keys** (the `CASE "key"` branch plus every literal caller passing it, editing the string's inner text so the quotes are kept). A dispatch key whose value some caller could reach through a non-literal **dispatched argument** is *unsafe* to rename — a bare variable could hold any key; a FORM string like `@"初期%…%"` can only reach keys sharing its static prefix, so only those are unsafe (a variable in an *unrelated* argument position is ignored). Renaming an unsafe key **prompts a confirmation** (`window/showMessageRequest`) citing the concrete offending calls, e.g. `…/FUNCTION.ERB:1087 SIF COND(ARGS, LCOUNT)`; on *Rename anyway* it rewrites the findable sites and reports how many dynamic callers were left untouched. Builtins and unknowns are refused with an explanatory `ResponseError`; dynamically-constructed calls (`CALLFORM …{expr}…`) can't be found statically and are not touched. |
| **Hover** | Plain-English behavior (curated docs, and for the PRINT family derived from flags — "prints a formatted string, appends a newline, then waits for a keypress"), builtin method arg-count/return type, builtin variable type/dimensions/CSV source, CSV constant → its index, user-function signature with where it's defined (plus the `;` comment block written above the `@function` as its documentation, shown on both the definition and call sites cross-file), and local `#DIM` details. |
| **Completion** | Context-aware: commands at line start, functions after `CALL`, a variable's CSV names after `VAR:`, and builtins + user functions + locals in expressions. |
| **Document symbols** | Functions (with their `$labels` nested) and ERH `#DEFINE` / `#DIM`. |
| **Workspace symbols** | Function search across the whole project. |
| **Semantic tokens** | Full syntax highlighting from the parse: keywords, functions/methods, variables, parameters, `$labels`, CSV constant names, numbers, strings, comments, and `#`-directives — with `declaration` / `defaultLibrary` modifiers. |

The server locates the game root by ascending to the directory containing
`ERB/` and `CSV/`, indexes it from disk at startup, and overlays editor buffers
incrementally as they change.

## Diagnostics

Syntax diagnostics are `ERA1xx`; cross-file (project-level) diagnostics are
`ERA2xx`. All cross-file checks are conservative — on the reference game they
produce **zero false positives** while surfacing genuinely undefined-function
calls that Emuera's config silently ignores.

**Cross-file (`ERA2xx`)**

| Code | Severity | Meaning |
| --- | --- | --- |
| `ERA200` | error (hint for `TRY*`) | `CALL`/`JUMP` target function is not defined (FORM/dynamic targets are skipped) |
| `ERA201` | warning | duplicate non-event function definition |
| `ERA202` | error | unknown CSV subscript name for a variable (e.g. `CFLAG:typo`) |
| `ERA203` | error (hint for `TRY*`) | `GOTO` to a `$label` not defined in the function |
| `ERA204` | warning | unknown identifier (not a variable, constant, or macro) |
| `ERA205` | hint (opt-in) | function with no static caller (see below) |
| `ERA206` | hint (opt-in) | `CASE "key"` of an argument-dispatching `SELECTCASE` that no caller reaches |

**Unused-code hints (`ERA205`/`ERA206`, opt-in)** are off by default — enable
with `era-ls check … --unused`, or `initializationOptions.unusedChecks: true`
in the LSP client. Era dispatches heavily through `TRYCALLFORM PREFIX{expr}`
and variable arguments that static analysis can't follow, so these are
suppressed wherever the analysis is defeated: a function reachable through a
dynamic `*FORM` prefix (e.g. `@COM_ABLE7` via `TRYCALLFORM COM_ABLE{n}`) or an
engine event/system entry point is never flagged, and a CASE key is flagged
only when no caller could reach it: no literal caller passes it, and no caller
passes a value that could produce it **in the dispatched argument** — a bare
variable (any key) or a FORM string whose static prefix the key shares. A
variable in another argument position, and a FORM string with a non-matching
prefix, are both ignored, and the function must not be dynamically reachable. On
the reference game this cuts the raw candidate sets by ~94% (to ~64 uncalled
functions and ~247 dead CASEs); residual engine naming conventions mean the
result is a review aid, hence a hint.

**Syntax (`ERA1xx`)** — 34 checks in two groups:

- *Lines / lexing* (`ERA100`–`ERA119`): uninterpretable lines, invalid
  function declarations, misplaced/unknown `#` attributes, duplicate locals,
  attribute conflicts, preprocessor errors, duplicate labels, expression and
  string/interpolation syntax, missing separator after a command, invalid
  assignment, line-continuation misuse, argument syntax.
- *Blocks / structure* (`ERA120`–`ERA133`): unmatched or mismatched
  openers/closers (`IF`/`ENDIF`, `SELECTCASE`/`ENDSELECT`, loops, `TRYC…`,
  `PRINTDATA`/`DATALIST`, `NOSKIP`, …), statements outside a `CASE` branch,
  illegal `SIF` targets, `BREAK`/`CONTINUE` outside a loop, `PRINTDATA`/`SIF`
  edge cases, event functions with parameters.

`--min-severity` filters what is printed; the exit code still reflects whether
any errors exist.

## Language coverage

- Line-oriented parse with per-line error recovery (a bad line never cascades).
- Full expression grammar: Emuera operator precedence, ternary `? #`, variable
  subscript chains (`CFLAG:ACTOR:交流確率`), function calls, numeric/hex/binary
  literals.
- FORM strings: `%expr%` and `{expr}` interpolation and `\@cond?a#b\@`
  conditionals, in PRINT-family args, `@"..."` literals, and `CALLFORM` targets.
- All block/nesting constructs, `SIF` next-line semantics, `[SKIPSTART]`
  regions, `{ }` line continuation, `;` / `;!;` / `;#;` comments.
- Builtins for the 1824+v18 dialect, extracted from the Emuera source:
  **436 commands, 167 expression functions, 153 variables**, plus event/system
  function names. CSV name families (`CFLAG`, `TALENT`, `ABL`, …) are validated
  against the actual `.csv` files.

## Install

With Nix (flake):

```sh
nix build .#era_ls      # -> result/bin/era-ls
nix profile install .#era_ls
```

The flake also provides a dev shell (`nix develop`) with Node, pnpm, and biome.

From source (Node ≥ 20, pnpm):

```sh
pnpm install
pnpm build              # -> dist/cli.js (bin: era-ls)
```

## Editor setup

### Neovim (0.11+, built-in LSP)

ERB files use the `.ERB`/`.ERH` extensions, which collide with Ruby's eRuby;
detect the Emuera dialect and point the client at `era-ls`:

```lua
-- disambiguate .erb by content; .erh is always Emuera
vim.filetype.add({
  pattern = {
    ['.*%.[eE][rR][hH]'] = 'era',
    ['.*%.[eE][rR][bB]'] = function(_, buf)
      for _, l in ipairs(vim.api.nvim_buf_get_lines(buf, 0, 50, false)) do
        if l:find('<%', 1, true) then return 'eruby' end
      end
      return 'era'
    end,
  },
})

vim.lsp.config('era_ls', {
  cmd = { 'era-ls', 'lsp' },
  filetypes = { 'era' },
  root_markers = { 'CSV', '.git' },
})
vim.lsp.enable('era_ls')
```

### Highlighting: tree-sitter + LSP semantic tokens

Highlighting comes from two complementary layers:

- **Tree-sitter** (`tree-sitter-era/`) — a full grammar for ERA. It gives
  instant, offline structural highlighting plus folding, indentation, and text
  objects, and works in contexts where the LSP isn't attached (Telescope /
  quickfix previews, files outside a game root, `bat`/`delta`, …). It parses the
  whole reference game with zero error nodes.
- **LSP semantic tokens** — refine the colors with project knowledge the
  grammar cannot have (builtin-method vs user-function, CSV enum members,
  variable types), layered on top via the standard `@lsp.type.*` groups.

The grammar is deliberately coarser than the LSP: it cannot resolve names
across files, so it leaves that to the semantic-token layer.

#### tree-sitter (Neovim)

The parser is named `era`, matching the filetype, so it wires up with no alias.
With nvim-treesitter, register the local grammar and install it:

```lua
require('nvim-treesitter.parsers').get_parser_configs().era = {
  install_info = {
    url = '~/ws/dev/proj/era_ls/tree-sitter-era',
    files = { 'src/parser.c', 'src/scanner.c' },
  },
  filetype = 'era',
}
-- :TSInstall era
```

Queries (`highlights`, `folds`, `indents`, `textobjects`, `context`) live in
`tree-sitter-era/queries/`. With Nix, `nix build .#tree-sitter-era` compiles the
grammar to `result/parser`; symlink it onto the runtimepath as `parser/era.so`
and the `queries/` into `queries/era/`.

#### nvim-treesitter-context

[`nvim-treesitter/nvim-treesitter-context`](https://github.com/nvim-treesitter/nvim-treesitter-context)
shows the enclosing headers (function / block / branch) sticky at the top as you
scroll. It reads a `queries/era/context.scm` off the runtimepath; the grammar
ships one (`tree-sitter-era/queries/context.scm`) that captures every construct
with `@context`, so its header line becomes context — nested like `@Fn` →
`SELECTCASE` → `CASE` → `FOR` → `IF` / `ELSEIF` when deep in a branch. It's
installed by the same step as the other queries (symlink `tree-sitter-era/
queries/` onto the runtimepath as `queries/era/`); no plugin config is needed.

## Development

```sh
pnpm typecheck && pnpm lint && pnpm test
```

Tests are unit (per module), fixture-based, and a full stdio JSON-RPC LSP
contract test. Pointing `ERA_LS_CORPUS` at a real game directory enables a
corpus regression gate that parses every file, asserts zero false positives,
and pins the real findings by name:

```sh
ERA_LS_CORPUS=/path/to/game pnpm test
```

### tree-sitter grammar

The grammar in `tree-sitter-era/` is hand-written; only the per-arg-class
command keyword lists (`src/commands.json`) and the builtin highlight
predicates (`queries/highlights.scm`) are generated from the LSP builtin
tables, so they stay in sync. Regenerate and rebuild in the dev shell
(`nix develop`, which provides the `tree-sitter` CLI and a C compiler):

```sh
cd tree-sitter-era
node scripts/gen-grammar-data.mts   # -> src/commands.json
node scripts/gen-queries.mts        # -> queries/highlights.scm
tree-sitter generate                # -> src/parser.c
tree-sitter test                    # unit trees in test/corpus/
```

`tests/tree-sitter/sync.test.ts` fails if `commands.json` or the block-keyword
set drifts from the builtin tables; the `ERA_LS_CORPUS` gate also parses every
game file with the grammar and asserts zero error nodes.

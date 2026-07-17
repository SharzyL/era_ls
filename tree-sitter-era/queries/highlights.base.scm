; Tree-sitter highlight queries for ERA (Emuera Basic) — hand-written base.
; The final queries/highlights.scm is this file plus a generated tail
; (scripts/gen-queries.mts) that classifies builtin command/method/variable
; names via #any-of? predicates from the era_ls builtin tables. Do not edit
; highlights.scm directly.
;
; tree-sitter applies the LAST matching pattern, so the generated builtin
; refinements are appended after these general rules.

; --- comments ---------------------------------------------------------------
[
  (comment)
  (skip_region)
] @comment

; --- control-flow keywords --------------------------------------------------
(control_keyword) @keyword

; --- directives / preprocessor ----------------------------------------------
(directive_name) @keyword.directive
(dim_keyword) @type.qualifier
(preproc) @keyword.directive
(preproc token: (identifier) @keyword.directive)

; --- function declarations, parameters, labels ------------------------------
(function_header name: (identifier) @function)
(parameter target: (variable name: (identifier) @variable.parameter))
(label name: (identifier) @label)

; --- command statements -----------------------------------------------------
(command) @keyword.function
(call_target name: (identifier) @function)

; --- function calls ---------------------------------------------------------
(funcall name: (identifier) @function.call)

; --- variables and CSV subscript names --------------------------------------
(variable name: (identifier) @variable)
(subscript_name) @property

; --- literals ---------------------------------------------------------------
(number) @number
[
  (string)
  (form_string)
  (form_text)
  (quoted_literal)
  (macro_body)
  (raw_text)
] @string

; --- operators and punctuation ----------------------------------------------
[
  (operator)
  (assign_operator)
] @operator

"@" @punctuation.special
"$" @punctuation.special
"#" @punctuation.delimiter

[
  "("
  ")"
  "["
  "]"
] @punctuation.bracket

[
  ","
  ":"
] @punctuation.delimiter

(percent_interp "%" @punctuation.special)
(brace_interp ["{" "}"] @punctuation.special)
(form_literal ["@\"" "\""] @string)
(yenat ["\\@" "?" "#"] @punctuation.special)

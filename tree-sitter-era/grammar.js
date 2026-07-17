// Tree-sitter grammar for ERA (Emuera Basic). Mirrors the hand-written parser
// in era_ls/src/core/ (the reference). The grammar is hand-written; only the
// per-arg-class command keyword lists (src/commands.json) are generated from
// the LSP builtin tables (scripts/gen-grammar-data.mts) so they stay in sync.

const DATA = require("./src/commands.json");
const CMD = DATA.commands;

// Identifier terminator set — exactly Emuera's LexicalAnalyzer.cs:396 (see
// src/core/lexer.ts). Everything else (incl. all CJK/full-width chars except
// U+3000) is an identifier char. An identifier may not start with a digit.
const TERMS = " \\t\\u3000\\uFEFF\\n\\r.+\\-*/%=!<>|&^~?#)}\\],:({\\[$\\\\'\"@;";
const IDENT = new RegExp("[^0-9" + TERMS + "][^" + TERMS + "]*");

/** Build a case-insensitive regex for a keyword (Emuera is case-folding). */
function ci(word) {
  return new RegExp(
    word
      .split("")
      .map((ch) =>
        /[a-zA-Z]/.test(ch)
          ? "[" + ch.toLowerCase() + ch.toUpperCase() + "]"
          : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join(""),
  );
}

/** A keyword token for one word. */
function kw(word) {
  return token(ci(word));
}

/** A keyword token matching any of a group of command names. */
function kwGroup(names) {
  return token(choice(...names.map(ci)));
}

const DIM_KEYWORDS = [
  "DYNAMIC", "STATIC", "GLOBAL", "SAVEDATA", "CHARADATA", "CONST", "REF",
];

// Control keywords that appear as standalone (control_keyword) nodes via ck().
// (TRYC*, PRINTDATA*, DATA/DATAFORM/STRDATA, TRY*LIST use kwGroup tokens.)
const CK_WORDS = [
  "IF", "ELSEIF", "ELSE", "ENDIF",
  "SELECTCASE", "CASE", "CASEELSE", "ENDSELECT", "TO", "IS",
  "REPEAT", "REND", "FOR", "NEXT", "WHILE", "WEND", "DO", "LOOP",
  "CATCH", "ENDCATCH",
  "ENDDATA", "DATALIST", "ENDLIST",
  "ENDFUNC", "FUNC", "NOSKIP", "ENDNOSKIP", "SIF",
];

const grammarRules = {
  // Top-level: leading lines (ERH #DEFINE/#DIM, [SKIPSTART], directives before
  // the first function) then functions. Everything after the first @ lives in a
  // function body, so a body line is never ambiguous with a top-level line.
  source_file: ($) => seq(optional($._newline), repeat($._line), repeat($.function)),

  // A function: header @Name(...) followed by its body up to the next @ / EOF.
  function: ($) => seq($.function_header, repeat($._line)),
  function_header: ($) =>
    seq(
      "@",
      field("name", $.identifier),
      optional($._func_params),
      $._eol,
    ),
  _func_params: ($) =>
    choice(
      seq(",", optional($._param_list)),
      seq("(", optional($._param_list), ")"),
    ),
  _param_list: ($) => sep1(",", $.parameter),
  parameter: ($) =>
    seq(field("target", $.variable), optional(seq("=", field("default", $._expression)))),

  // ---- Lines -------------------------------------------------------------

  _line: ($) => choice($._simple_line, $._block),

  _simple_line: ($) =>
    seq(
      choice(seq($._statement, optional($.comment)), $.comment, $.skip_region),
      $._newline,
    ),

  _eol: ($) => seq(optional($.comment), $._newline),

  comment: ($) => $._line_comment,

  skip_region: ($) => $._skip_region,

  _statement: ($) =>
    choice(
      $.label,
      $.directive,
      $.preproc,
      $.command_stmt,
      $.assignment,
      $.incdec,
    ),

  // ---- Labels / directives / preprocessor --------------------------------

  label: ($) => seq("$", field("name", $.identifier)),

  preproc: ($) =>
    seq(
      "[",
      field("token", $.identifier),
      optional(field("arg", $.identifier)),
      "]",
    ),

  directive: ($) =>
    choice(
      $._dim_directive,
      $._define_directive,
      $._size_directive,
      $._flag_directive,
    ),
  _dim_directive: ($) =>
    seq(
      field("name", alias(token(choice(seq("#", ci("DIMS")), seq("#", ci("DIM")))), $.directive_name)),
      repeat($.dim_keyword),
      field("variable", $.identifier),
      optional(seq(",", $.arguments)),
      optional(seq("=", field("init", $._expression))),
    ),
  dim_keyword: ($) => alias(kwGroup(DIM_KEYWORDS), $.keyword),
  _define_directive: ($) =>
    seq(
      field("name", alias(token(seq("#", ci("DEFINE"))), $.directive_name)),
      field("macro", $.identifier),
      optional(alias($._raw_arg, $.macro_body)),
    ),
  _size_directive: ($) =>
    seq(
      field(
        "name",
        alias(token(choice(seq("#", ci("LOCALSSIZE")), seq("#", ci("LOCALSIZE")))), $.directive_name),
      ),
      field("size", $._expression),
    ),
  _flag_directive: ($) =>
    field(
      "name",
      alias(
        token(
          seq(
            "#",
            choice(ci("FUNCTIONS"), ci("FUNCTION"), ci("SINGLE"), ci("LATER"), ci("PRI"), ci("ONLY")),
          ),
        ),
        $.directive_name,
      ),
    ),

  // ---- Command statements (arg-class-aware) ------------------------------

  command_stmt: ($) =>
    choice(
      $._text_command,
      $._form_command,
      $._call_command,
      $._callform_command,
      $._generic_command,
    ),

  _text_command: ($) =>
    seq(
      field("name", alias(kwGroup(CMD.text), $.command)),
      optional(alias($._raw_arg, $.raw_text)),
    ),
  _form_command: ($) =>
    seq(field("name", alias(kwGroup(CMD.form), $.command)), optional($._form_eol_string)),
  _call_command: ($) =>
    seq(
      field("name", alias(kwGroup(CMD.call), $.command)),
      optional(seq(field("target", $.call_target), optional($._call_tail))),
    ),
  _callform_command: ($) =>
    seq(
      field("name", alias(kwGroup(CMD.callform), $.command)),
      optional(field("target", $._form_commaparen_string)),
      optional($._call_tail),
    ),
  _generic_command: ($) => seq(field("name", $.identifier), optional($.arguments)),

  call_target: ($) => field("name", $.identifier),
  _call_tail: ($) =>
    choice(seq("(", optional($.arguments), ")"), seq(",", $.arguments)),

  // ---- Assignment / increment --------------------------------------------

  // `=` / `'=` / `==` are type-ambiguous (int expr vs string FORM). Since the
  // grammar has no variable types, and string-var FORM assignments (with `[`,
  // `/`, arbitrary text) are common, these parse the RHS as a FORM string
  // (interpolations are still parsed/highlighted; plain int expressions render
  // coarsely — the LSP semantic-token layer refines them). Compound operators
  // (`+=`, etc.) are int-only, so their RHS is a real expression list.
  assignment: ($) =>
    choice(
      seq(
        field("target", $.variable),
        field("operator", alias(choice("'=", "==", "="), $.assign_operator)),
        optional(field("right", $._form_eol_string)),
      ),
      seq(
        field("target", $.variable),
        field(
          "operator",
          alias(choice("<<=", ">>=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^="), $.assign_operator),
        ),
        optional(field("right", $.arguments)),
      ),
    ),

  incdec: ($) =>
    choice(
      seq(field("operator", alias(choice("++", "--"), $.assign_operator)), field("target", $.variable)),
      seq(field("target", $.variable), field("operator", alias(choice("++", "--"), $.assign_operator))),
    ),

  // ---- Expressions -------------------------------------------------------

  // Two parallel expression hierarchies: the normal one, and a "no-percent"
  // one used inside %...% interpolation, where `%` is the closing delimiter
  // rather than the modulo operator (mirrors Emuera's LexEndWith.Percent).
  // Nested parens/calls inside an interpolation use the full expression again,
  // so `%` modulo is only forbidden at the interpolation's own top level.
  _expression: ($) => choice($._binary_expr, $.ternary_expr),
  _expr_no_pct: ($) => choice($._binary_no_pct, $.ternary_no_pct),

  ternary_expr: ($) => ternary($, $._binary_expr, $._expression),
  ternary_no_pct: ($) => ternary($, $._binary_no_pct, $._expr_no_pct),

  _binary_expr: ($) => choice($._unary_expr, $.binary_expr),
  _binary_no_pct: ($) => choice($._unary_expr, $.binary_no_pct),
  binary_expr: ($) => binaryTiers($, $._binary_expr, choice("*", "/", "%")),
  binary_no_pct: ($) => binaryTiers($, $._binary_no_pct, choice("*", "/")),

  _unary_expr: ($) => choice($._primary, $.unary_expr),
  unary_expr: ($) =>
    prec.right(9, seq(field("operator", alias(choice("!", "~", "+", "-"), $.operator)), $._unary_expr)),

  _primary: ($) =>
    choice(
      $.number,
      $.string,
      $.form_literal,
      $.percent_interp,
      $.brace_interp,
      $.yenat,
      $.parenthesized,
      $.funcall,
      $.variable,
    ),

  parenthesized: ($) => seq("(", $._expression, ")"),

  funcall: ($) => seq(field("name", $.identifier), "(", optional($.arguments), ")"),

  variable: ($) => prec.right(seq(field("name", $.identifier), repeat($.subscript))),
  subscript: ($) => seq(":", field("index", $._subscript_term)),
  _subscript_term: ($) =>
    choice(
      $.number,
      $.string,
      $.form_literal,
      $.parenthesized,
      $.funcall,
      alias($.identifier, $.subscript_name),
    ),

  arguments: ($) => repeat1(choice($._expression, $.quoted_literal, ",")),
  quoted_literal: ($) => token(seq("'", /[^,\n\r]*/)),

  // ---- Strings / numbers / forms -----------------------------------------

  // Emuera integer literals (hex/bin/exponent); a trailing decimal is accepted
  // for the fixed-point multiplier of TIMES (e.g. `TIMES X, 1.50`).
  number: ($) =>
    token(prec(1, /(0[xX][0-9a-fA-F]+|0[bB][01]+|[0-9]+(\.[0-9]+)?([pPeE][0-9]+)?)/)),

  string: ($) => token(/"([^"\\\n\r]|\\.)*"/),

  form_literal: ($) => seq('@"', repeat($._form_seg_quote), '"'),

  _form_eol_string: ($) => alias($._form_body_eol, $.form_string),
  _form_commaparen_string: ($) => alias($._form_body_commaparen, $.form_string),

  _form_body_eol: ($) => repeat1($._form_seg_eol),
  _form_body_commaparen: ($) => repeat1($._form_seg_commaparen),

  _form_seg_eol: ($) =>
    choice(alias($._form_eol, $.form_text), $.percent_interp, $.brace_interp, $.yenat),
  _form_seg_quote: ($) =>
    choice(alias($._form_quote, $.form_text), $.percent_interp, $.brace_interp, $.yenat),
  _form_seg_comma: ($) =>
    choice(alias($._form_comma, $.form_text), $.percent_interp, $.brace_interp, $.yenat),
  _form_seg_commaparen: ($) =>
    choice(alias($._form_commaparen, $.form_text), $.percent_interp, $.brace_interp, $.yenat),
  // In \@then#else\@ branches, a bare \@ terminates the branch (Emuera
  // FormStrEndWith sharp/yenat) — branches do NOT contain nested \@ conditionals.
  _form_seg_sharp: ($) => choice(alias($._form_sharp, $.form_text), $.percent_interp, $.brace_interp),
  _form_seg_yenat: ($) => choice(alias($._form_yenat, $.form_text), $.percent_interp, $.brace_interp),

  // %expr[,width[,align]]% / {expr[,width[,align]]} — width/align parsed as
  // expressions (align is a LEFT/RIGHT identifier).
  // The scanner only stops form text at `%` when a matching `%` exists (a
  // paired interpolation), so an unpaired `%` never reaches this rule.
  percent_interp: ($) =>
    seq("%", field("expr", $._expr_no_pct), repeat(seq(",", $._expr_no_pct)), "%"),
  brace_interp: ($) =>
    seq("{", field("expr", $._expression), repeat(seq(",", $._expression)), "}"),

  yenat: ($) =>
    seq(
      "\\@",
      field("condition", $._binary_expr),
      "?",
      field("consequence", repeat($._form_seg_sharp)),
      optional(seq("#", field("alternative", repeat($._form_seg_yenat)))),
      "\\@",
    ),

  identifier: ($) => token(prec(-1, IDENT)),
};

// Dedicated hidden token rules for each control-flow keyword, so identical
// tokens are shared (not re-created per use) and can be aliased to a common
// (control_keyword) node for highlighting.
for (const w of CK_WORDS) {
  grammarRules["_kw_" + w] = () => kw(w);
}

/** control keyword node: alias($._kw_IF, $.control_keyword) */
function ck($, w) {
  return alias($["_kw_" + w], $.control_keyword);
}

/** seq(a, repeat(seq(sep, a))) */
function sep1(sep, a) {
  return seq(a, repeat(seq(sep, a)));
}

/** The binary-operator precedence tiers (mirrors BINARY_POWER in expression.ts). */
function binaryTiers($, self, mulOps) {
  const tiers = [
    [8, mulOps],
    [7, choice("+", "-")],
    [6, choice("<<", ">>")],
    [5, choice("<=", ">=", "<", ">")],
    [4, choice("==", "!=")],
    [3, choice("&", "|", "^")],
    [2, choice("&&", "||", "^^", "!&", "!|")],
  ];
  return choice(
    ...tiers.map(([p, ops]) =>
      prec.left(
        p,
        seq(field("left", self), field("operator", alias(ops, $.operator)), field("right", self)),
      ),
    ),
  );
}

/** cond ? then # else  (Emuera ternary; else binds looser -> right assoc). */
function ternary($, bin, full) {
  return prec.right(
    1,
    seq(field("condition", bin), "?", field("consequence", bin), "#", field("alternative", full)),
  );
}

// ---- Block rules (added to grammarRules) ---------------------------------

Object.assign(grammarRules, {
  _block: ($) =>
    choice(
      $.if_block,
      $.selectcase_block,
      $.repeat_block,
      $.for_block,
      $.while_block,
      $.do_block,
      $.trycatch_block,
      $.data_block,
      $.trylist_block,
      $.noskip_block,
      $.sif_block,
    ),

  if_block: ($) =>
    seq($.if_clause, repeat($.elseif_clause), optional($.else_clause), ck($, "ENDIF"), $._eol),
  if_clause: ($) => seq(ck($, "IF"), field("condition", $._expression), $._eol, repeat($._line)),
  elseif_clause: ($) => seq(ck($, "ELSEIF"), field("condition", $._expression), $._eol, repeat($._line)),
  else_clause: ($) => seq(ck($, "ELSE"), $._eol, repeat($._line)),

  selectcase_block: ($) =>
    seq(
      ck($, "SELECTCASE"),
      field("expr", $._expression),
      $._eol,
      repeat($._line),
      repeat($.case_clause),
      optional($.caseelse_clause),
      ck($, "ENDSELECT"),
      $._eol,
    ),
  case_clause: ($) => seq(ck($, "CASE"), $.case_conditions, $._eol, repeat($._line)),
  caseelse_clause: ($) => seq(ck($, "CASEELSE"), $._eol, repeat($._line)),
  case_conditions: ($) => seq(sep1(",", $.case_condition), optional(",")),
  case_condition: ($) =>
    choice(
      seq($._expression, ck($, "TO"), $._expression),
      seq(ck($, "IS"), alias(choice("<=", ">=", "<", ">", "==", "!="), $.operator), $._expression),
      $._expression,
    ),

  repeat_block: ($) =>
    seq(ck($, "REPEAT"), optional($._expression), $._eol, repeat($._line), ck($, "REND"), $._eol),
  for_block: ($) =>
    seq(ck($, "FOR"), $.arguments, $._eol, repeat($._line), ck($, "NEXT"), $._eol),
  while_block: ($) =>
    seq(ck($, "WHILE"), field("condition", $._expression), $._eol, repeat($._line), ck($, "WEND"), $._eol),
  do_block: ($) =>
    seq(ck($, "DO"), $._eol, repeat($._line), ck($, "LOOP"), optional($._expression), $._eol),

  trycatch_block: ($) =>
    seq($._tryc_open, repeat($._line), ck($, "CATCH"), $._eol, repeat($._line), ck($, "ENDCATCH"), $._eol),
  _tryc_open: ($) =>
    choice(
      // call-like: TRYCGOTO / TRYCJUMP / TRYCCALL — name target (+ args)
      seq(
        alias(kwGroup(["TRYCGOTO", "TRYCJUMP", "TRYCCALL"]), $.control_keyword),
        optional(seq(field("target", $.identifier), optional($._call_tail))),
        $._eol,
      ),
      // form-like: TRYCGOTOFORM / TRYCJUMPFORM / TRYCCALLFORM — dynamic target
      seq(
        alias(kwGroup(["TRYCGOTOFORM", "TRYCJUMPFORM", "TRYCCALLFORM"]), $.control_keyword),
        optional(alias($._raw_arg, $.raw_text)),
        $._eol,
      ),
    ),

  data_block: ($) =>
    seq(
      alias(kwGroup(CMD_PRINTDATA), $.control_keyword),
      $._eol,
      repeat($._data_line),
      ck($, "ENDDATA"),
      $._eol,
    ),
  _data_line: ($) => choice($.data_item, $.datalist_block, $._line),
  data_item: ($) =>
    seq(
      alias(kwGroup(["DATAFORM", "DATA", "STRDATA"]), $.control_keyword),
      optional(alias($._raw_arg, $.raw_text)),
      $._eol,
    ),
  datalist_block: ($) =>
    seq(ck($, "DATALIST"), $._eol, repeat($._data_line), ck($, "ENDLIST"), $._eol),

  trylist_block: ($) =>
    seq(
      alias(kwGroup(["TRYCALLLIST", "TRYJUMPLIST", "TRYGOTOLIST"]), $.control_keyword),
      $._eol,
      repeat(choice($.func_entry, $._line)),
      ck($, "ENDFUNC"),
      $._eol,
    ),
  func_entry: ($) =>
    seq(ck($, "FUNC"), optional(seq(field("target", $.identifier), optional($._call_tail))), $._eol),

  noskip_block: ($) =>
    seq(ck($, "NOSKIP"), $._eol, repeat($._line), ck($, "ENDNOSKIP"), $._eol),

  sif_block: ($) => seq(ck($, "SIF"), field("condition", $._expression), $._eol, $._line),
});

const CMD_PRINTDATA = [
  "PRINTDATAKW", "PRINTDATAKL", "PRINTDATAK", "PRINTDATADW", "PRINTDATADL",
  "PRINTDATAD", "PRINTDATAW", "PRINTDATAL", "PRINTDATA",
];

module.exports = grammar({
  name: "era",

  word: ($) => $.identifier,

  extras: ($) => [/[ \t　﻿]/],

  externals: ($) => [
    $._newline,
    $._line_comment,
    $._skip_region,
    $._form_eol,
    $._form_quote,
    $._form_comma,
    $._form_commaparen,
    $._form_sharp,
    $._form_yenat,
    $._raw_arg,
    $._error_sentinel,
  ],

  conflicts: ($) => [[$.funcall, $._subscript_term]],

  rules: grammarRules,
});

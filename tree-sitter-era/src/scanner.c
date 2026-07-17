#include "tree_sitter/parser.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// External scanner for ERA (Emuera Basic). Handles the context-sensitive parts
// that a context-free grammar + regex lexer cannot express: line breaks with
// {}-concatenation-free newlines, comments with the ;!;/;#; exception, opaque
// [SKIPSTART]..[SKIPEND] regions, the six context-dependent FORM-text runs
// (mirroring src/core/parser/form.ts FormEnd), and raw PRINT-style arguments.
//
// The token order MUST match the `externals` array in grammar.js.
enum TokenType {
  NEWLINE,
  LINE_COMMENT,
  SKIP_REGION,
  FORM_EOL,
  FORM_QUOTE,
  FORM_COMMA,
  FORM_COMMAPAREN,
  FORM_SHARP,
  FORM_YENAT,
  RAW_ARG,
  ERROR_SENTINEL,
};

void *tree_sitter_era_external_scanner_create(void) { return NULL; }
void tree_sitter_era_external_scanner_destroy(void *payload) { (void)payload; }

unsigned tree_sitter_era_external_scanner_serialize(void *payload, char *buffer) {
  (void)payload;
  (void)buffer;
  return 0;
}

void tree_sitter_era_external_scanner_deserialize(void *payload, const char *buffer,
                                                  unsigned length) {
  (void)payload;
  (void)buffer;
  (void)length;
}

static inline void advance(TSLexer *lexer) { lexer->advance(lexer, false); }
static inline void skip(TSLexer *lexer) { lexer->advance(lexer, true); }

static inline bool is_ascii_space(int32_t c) { return c == ' ' || c == '\t'; }
static inline bool is_inline_space(int32_t c) {
  return c == ' ' || c == '\t' || c == 0x3000 || c == 0xFEFF;
}
static inline bool is_eol(int32_t c) { return c == 0 || c == '\n' || c == '\r'; }

// FORM-text run: a maximal run of literal characters up to (but not including)
// an interpolation start (% {), a \@ conditional marker, EOL, or the current
// context's end char(s). Escapes (\s \S \t \n \x) are consumed as text. Emits
// nothing (returns false) if no text precedes the boundary, so the grammar can
// match the interpolation/marker directly.
static bool scan_form_text(TSLexer *lexer, const bool *valid_symbols) {
  bool quote = valid_symbols[FORM_QUOTE];
  bool comma = valid_symbols[FORM_COMMA];
  bool commaparen = valid_symbols[FORM_COMMAPAREN];
  bool sharp = valid_symbols[FORM_SHARP];

  // Leading half-width spaces after a command/marker are separators, not text
  // (Emuera SkipHalfSpace); a full-width space IS content, so keep it.
  while (is_ascii_space(lexer->lookahead)) {
    skip(lexer);
  }

  bool consumed = false;
  for (;;) {
    int32_t c = lexer->lookahead;
    if (is_eol(c)) break;
    if (c == '{') break; // brace interpolation start
    if (c == '%') {
      // `%` is overloaded: interpolation delimiter vs. the modulo operator (in
      // an int expression mis-routed to FORM). Treat it as an interpolation
      // start only if a matching `%` exists before the next boundary; otherwise
      // it is literal text (Emuera never has an unbalanced interpolation `%`).
      advance(lexer); // past the first `%`
      bool paired = false;
      bool in_str = false;
      int paren = 0;
      for (;;) {
        int32_t d = lexer->lookahead;
        if (is_eol(d)) break;
        if (in_str) {
          if (d == '\\') {
            advance(lexer);
            if (is_eol(lexer->lookahead)) break;
          } else if (d == '"') {
            in_str = false;
          }
          advance(lexer);
          continue;
        }
        if (d == '{') break;
        if (d == '"') {
          in_str = true;
          advance(lexer);
          continue;
        }
        if (d == '\\') {
          // Escape (\s, \@ of a nested \@...\@ conditional, ...): skip both
          // chars and keep scanning for the matching `%`. A \@ inside %...% is
          // part of the interpolated expression, not a boundary.
          advance(lexer);
          if (is_eol(lexer->lookahead)) break;
          advance(lexer);
          continue;
        }
        if (d == '(') {
          paren++;
          advance(lexer);
          continue;
        }
        if (d == ')') {
          if (paren == 0) break; // unbalanced -> the `%` was modulo, not interp
          paren--;
          advance(lexer);
          continue;
        }
        if (d == '%' && paren == 0) {
          paired = true;
          break;
        }
        advance(lexer);
      }
      if (paired) break;   // stop before the `%`; the grammar parses %...%
      consumed = true;     // unpaired `%`: literal text up to the boundary
      lexer->mark_end(lexer);
      break;
    }
    if (c == '\\') {
      advance(lexer); // tentatively consume '\'
      int32_t n = lexer->lookahead;
      if (n == '@') break; // \@ conditional marker (token ends before '\')
      if (is_eol(n)) {     // stray '\' at end of line: keep it as text
        consumed = true;
        lexer->mark_end(lexer);
        break;
      }
      advance(lexer); // escaped char is part of the text
      consumed = true;
      lexer->mark_end(lexer);
      continue;
    }
    if (quote && c == '"') break;
    if ((comma || commaparen) && c == ',') break;
    if (commaparen && (c == '(' || c == '[' || c == ';')) break;
    if (sharp && c == '#') break;
    advance(lexer);
    consumed = true;
    lexer->mark_end(lexer);
  }
  if (!consumed) return false;
  lexer->result_symbol = valid_symbols[FORM_EOL]      ? FORM_EOL
                         : quote                      ? FORM_QUOTE
                         : comma                      ? FORM_COMMA
                         : commaparen                 ? FORM_COMMAPAREN
                         : sharp                      ? FORM_SHARP
                                                      : FORM_YENAT;
  return true;
}

// RAW_ARG: the rest of the line verbatim (PRINT / KEYWORD args). ';' is NOT a
// comment here. Leading half-width spaces are dropped (separator).
static bool scan_raw_arg(TSLexer *lexer) {
  while (is_ascii_space(lexer->lookahead)) {
    skip(lexer);
  }
  bool consumed = false;
  while (!is_eol(lexer->lookahead)) {
    advance(lexer);
    consumed = true;
  }
  if (!consumed) return false;
  lexer->mark_end(lexer);
  lexer->result_symbol = RAW_ARG;
  return true;
}

// Read a bracketed preprocessor word starting at '[' into `out` (uppercased),
// returning its length. Does not consume input past a reset; caller relies on
// tree-sitter resetting position when the scan returns false.
static int peek_bracket_word(TSLexer *lexer, char *out, int cap) {
  advance(lexer); // '['
  int len = 0;
  while (!is_eol(lexer->lookahead) && lexer->lookahead != ']' &&
         !is_inline_space(lexer->lookahead)) {
    int32_t c = lexer->lookahead;
    if (c >= 'a' && c <= 'z') c -= 32;
    if (len < cap - 1 && c < 128) out[len++] = (char)c;
    advance(lexer);
  }
  out[len] = '\0';
  return len;
}

static bool str_eq(const char *a, const char *b) {
  while (*a && *b) {
    if (*a != *b) return false;
    a++;
    b++;
  }
  return *a == *b;
}

// SKIP_REGION: an opaque [SKIPSTART] .. [SKIPEND] span (nestable), consumed as
// one token. Returns false (resetting position) unless it actually starts one.
static bool scan_skip_region(TSLexer *lexer) {
  char word[16];
  peek_bracket_word(lexer, word, sizeof(word));
  if (!str_eq(word, "SKIPSTART")) return false;

  int depth = 1;
  for (;;) {
    if (lexer->eof(lexer)) break;
    if (lexer->lookahead == '[') {
      char w[16];
      peek_bracket_word(lexer, w, sizeof(w));
      if (str_eq(w, "SKIPSTART")) {
        depth++;
      } else if (str_eq(w, "SKIPEND")) {
        depth--;
        if (depth == 0) {
          // consume up to and including the closing ']'
          while (!is_eol(lexer->lookahead) && lexer->lookahead != ']') {
            advance(lexer);
          }
          if (lexer->lookahead == ']') advance(lexer);
          break;
        }
      }
    } else {
      advance(lexer);
    }
  }
  lexer->mark_end(lexer);
  lexer->result_symbol = SKIP_REGION;
  return true;
}

bool tree_sitter_era_external_scanner_scan(void *payload, TSLexer *lexer,
                                           const bool *valid_symbols) {
  (void)payload;

  if (valid_symbols[ERROR_SENTINEL]) {
    // In error recovery tree-sitter marks every external symbol valid. Do not
    // fabricate anything; let the normal lexer recover.
    return false;
  }

  // FORM-text and RAW args keep their internal whitespace, so scan them before
  // the generic whitespace skip below.
  if (valid_symbols[FORM_EOL] || valid_symbols[FORM_QUOTE] ||
      valid_symbols[FORM_COMMA] || valid_symbols[FORM_COMMAPAREN] ||
      valid_symbols[FORM_SHARP] || valid_symbols[FORM_YENAT]) {
    if (scan_form_text(lexer, valid_symbols)) return true;
  }
  if (valid_symbols[RAW_ARG]) {
    if (scan_raw_arg(lexer)) return true;
  }

  // Structural tokens: skip all inline whitespace first (it is `extras`, and
  // tree-sitter calls us at the raw position before extras are consumed).
  while (is_inline_space(lexer->lookahead)) {
    skip(lexer);
  }

  if (valid_symbols[SKIP_REGION] && lexer->lookahead == '[') {
    if (scan_skip_region(lexer)) return true;
    return false; // a '[' that is not [SKIPSTART]: let the grammar parse it
  }

  // LINE_COMMENT: ';' to end of line, EXCEPT ;!; and ;#; which act as
  // whitespace (Emuera compat). We treat those as an inline separator: skip
  // and continue looking for a real comment / newline.
  if (valid_symbols[LINE_COMMENT]) {
    while (lexer->lookahead == ';') {
      advance(lexer);
      if (lexer->lookahead == '!' || lexer->lookahead == '#') {
        advance(lexer);
        if (lexer->lookahead == ';') {
          advance(lexer); // ;!; / ;#; — skip as whitespace, keep scanning
          while (is_inline_space(lexer->lookahead)) skip(lexer);
          continue;
        }
        // ';' then '!'/'#' but not ';' — a real comment; fall through
      }
      while (!is_eol(lexer->lookahead)) advance(lexer);
      lexer->mark_end(lexer);
      lexer->result_symbol = LINE_COMMENT;
      return true;
    }
  }

  // NEWLINE: one or more physical breaks (collapsing blank lines and lone
  // `{`/`}` line-concatenation punctuation), or a synthetic zero-width newline
  // at EOF so the last line needs no trailing \n.
  if (valid_symbols[NEWLINE]) {
    bool saw = false;
    for (;;) {
      if (lexer->lookahead == '\n' || lexer->lookahead == '\r') {
        saw = true;
        advance(lexer);
        lexer->mark_end(lexer);
        continue;
      }
      if (saw && is_inline_space(lexer->lookahead)) {
        advance(lexer);
        continue;
      }
      // A lone `{` / `}` line is Emuera {}-concatenation punctuation. Absorb it
      // like a blank line (the enclosed lines are not structurally joined but
      // still parse leniently as separate statements). Only if truly alone.
      if (saw && (lexer->lookahead == '{' || lexer->lookahead == '}')) {
        advance(lexer);
        while (is_inline_space(lexer->lookahead)) advance(lexer);
        if (lexer->lookahead == '\n' || lexer->lookahead == '\r') {
          continue; // its trailing newline extends the token next iteration
        }
        if (lexer->eof(lexer)) {
          lexer->mark_end(lexer);
          break;
        }
        break; // not lone: leave the token ending before the brace
      }
      break;
    }
    if (saw) {
      lexer->mark_end(lexer);
      lexer->result_symbol = NEWLINE;
      return true;
    }
    if (lexer->eof(lexer)) {
      lexer->result_symbol = NEWLINE;
      return true;
    }
  }

  return false;
}

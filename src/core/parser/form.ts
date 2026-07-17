import type { Expr, FormExpr, FormPart } from "../ast.js";
import type { DiagnosticSink } from "../diagnostics.js";
import type { Scanner } from "../lexer.js";
import { errorExpr, parseExpression } from "./expression.js";

/**
 * Where a FORM string ends (Emuera FormStrEndWith):
 * - "eol": command FORM argument / string assignment RHS
 * - "quote": @"..." literal (ends at `"`)
 * - "commaParen": CALLFORM target (ends at `,` `(` `[` `;`)
 * - "comma": FORM_STR_ANY list element (ends at `,`)
 * - "sharp": \@cond? THEN #ELSE\@ first branch (ends at `#` or `\@`)
 * - "yenat": \@ branch (ends at `\@`)
 */
export type FormEnd = "eol" | "quote" | "commaParen" | "comma" | "sharp" | "yenat";

/**
 * Parse a FORM string with %expr%, {expr} interpolation and \@?#\@
 * conditionals. The terminator character is NOT consumed. In FORM text,
 * `;` is literal (comments do not apply inside string content).
 */
export function parseFormString(sc: Scanner, sink: DiagnosticSink, end: FormEnd, lenient = false): FormExpr {
  const start = sc.pos;
  const parts: FormPart[] = [];
  let text = "";
  let textStart = sc.pos;

  const flushText = () => {
    if (text.length > 0) {
      parts.push({ kind: "text", text, range: sc.ll.range(textStart, sc.pos) });
      text = "";
    }
    textStart = sc.pos;
  };

  loop: for (;;) {
    const c = sc.cur;
    if (c === "") break;
    switch (c) {
      case '"':
        if (end === "quote") break loop;
        break;
      case ",":
        if (end === "comma" || end === "commaParen") break loop;
        break;
      case "(":
      case "[":
      case ";":
        if (end === "commaParen") break loop;
        break;
      case "#":
        if (end === "sharp") break loop;
        break;
      case "\\": {
        if (sc.peek() === "@") {
          if (end === "sharp" || end === "yenat") break loop;
          flushText();
          parts.push(parseYenAt(sc, sink, lenient));
          textStart = sc.pos;
          continue;
        }
        sc.jump(1);
        const e = sc.cur;
        if (e === "") {
          if (!lenient) sink.add("unterminatedString", sc.ll.range(start, sc.pos), "escape character at end of line");
          break loop;
        }
        text += e === "s" ? " " : e === "S" ? "　" : e === "t" ? "\t" : e === "n" ? "\n" : e;
        sc.jump(1);
        continue;
      }
      case "%": {
        flushText();
        parts.push(parseInterpolation(sc, sink, lenient, "%"));
        textStart = sc.pos;
        continue;
      }
      case "{": {
        flushText();
        parts.push(parseInterpolation(sc, sink, lenient, "}"));
        textStart = sc.pos;
        continue;
      }
      default:
        break;
    }
    text += c;
    sc.jump(1);
  }
  flushText();
  return { kind: "form", parts, range: sc.ll.range(start, sc.pos) };
}

/** %expr[,width[,align]]% or {expr[,width[,align]]}. */
function parseInterpolation(sc: Scanner, sink: DiagnosticSink, lenient: boolean, close: "%" | "}"): FormPart {
  const start = sc.pos;
  sc.jump(1); // % or {
  // Inside %...% the closing % terminates lexing flat (LexEndWith.Percent);
  // `}` is not an operator so {...} needs no stop character.
  const prevStops = sc.stops;
  if (close === "%") sc.stops = `${prevStops}%`;
  const expr = parseExpression(sc, sink, lenient);
  sc.skipWs();
  // optional ,width[,alignment]
  while (sc.is(",")) {
    sc.jump(1);
    sc.skipWs();
    if (sc.raw === close) break;
    parseExpression(sc, sink, true); // width / LEFT / RIGHT keyword
    sc.skipWs();
  }
  sc.stops = prevStops;
  if (sc.is(close)) {
    sc.jump(1);
  } else if (!lenient) {
    const what = close === "%" ? "%...%" : "{...}";
    sink.add("unterminatedInterpolation", sc.ll.range(start, sc.pos), `unterminated ${what} interpolation`);
  }
  const kind = close === "%" ? "percent" : "brace";
  return { kind, expr, range: sc.ll.range(start, sc.pos) };
}

/** \@cond?then#else\@ as an expression term (e.g. a function argument). */
export function parseYenAtExpr(sc: Scanner, sink: DiagnosticSink, lenient: boolean): FormExpr {
  const start = sc.pos;
  const part = parseYenAt(sc, sink, lenient);
  return { kind: "form", parts: [part], range: sc.ll.range(start, sc.pos) };
}

/** \@ cond ? then # else \@  (else branch optional). */
function parseYenAt(sc: Scanner, sink: DiagnosticSink, lenient: boolean): FormPart {
  const start = sc.pos;
  sc.jump(2); // \@
  // The condition ends at the first `?` (LexEndWith.Question), flat. The
  // branches are FORM strings read char-wise, free of enclosing stops.
  const prevStops = sc.stops;
  sc.stops = "?";
  const cond = parseExpression(sc, sink, lenient);
  sc.skipWs();
  sc.stops = "";
  let then: FormExpr;
  let els: FormExpr | null = null;
  if (sc.cur === "?") {
    sc.jump(1);
    then = parseFormString(sc, sink, "sharp", lenient);
    if (sc.is("#")) {
      sc.jump(1);
      els = parseFormString(sc, sink, "yenat", lenient);
    }
  } else {
    if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, sc.pos), "\\@ conditional without '?'");
    then = { kind: "form", parts: [], range: sc.ll.range(sc.pos, sc.pos) };
  }
  if (sc.cur === "\\" && sc.peek() === "@") {
    sc.jump(2);
  } else if (!lenient) {
    sink.add("unterminatedInterpolation", sc.ll.range(start, sc.pos), "\\@ conditional without closing \\@");
  }
  sc.stops = prevStops;
  return { kind: "yenat", cond: ensureExpr(cond, sc), then, else: els, range: sc.ll.range(start, sc.pos) };
}

function ensureExpr(e: Expr | null, sc: Scanner): Expr {
  return e ?? errorExpr(sc, sc.pos);
}

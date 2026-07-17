import type { ArgKind, CommandDef } from "../src/builtins/types.js";
import type { ParsedFile } from "../src/core/ast.js";
import { type ParseOptions, parseSource } from "../src/core/parse.js";

function cmd(name: string, arg: ArgKind, extra: Partial<CommandDef> = {}): CommandDef {
  return { name, arg, ...extra };
}

/** Minimal command table so unit tests do not depend on the extracted builtins. */
const TEST_COMMANDS: CommandDef[] = [
  cmd("PRINT", "raw"),
  cmd("PRINTL", "raw"),
  cmd("PRINTW", "raw"),
  cmd("PRINTFORM", "form"),
  cmd("PRINTFORML", "form"),
  cmd("PRINTFORMW", "form"),
  cmd("PRINTV", "exprList", { sp: "SP_PRINTV" }),
  cmd("PRINTS", "strExpr"),
  cmd("IF", "intExpr"),
  cmd("ELSEIF", "intExpr"),
  cmd("ELSE", "void"),
  cmd("ENDIF", "void"),
  cmd("SIF", "intExpr"),
  cmd("SELECTCASE", "expr"),
  cmd("CASE", "case"),
  cmd("CASEELSE", "void"),
  cmd("ENDSELECT", "void"),
  cmd("FOR", "forNext", { sp: "SP_FOR_NEXT" }),
  cmd("NEXT", "void"),
  cmd("WHILE", "intExpr"),
  cmd("WEND", "void"),
  cmd("REPEAT", "intExpr"),
  cmd("REND", "void"),
  cmd("DO", "void"),
  cmd("LOOP", "intExpr"),
  cmd("BREAK", "void"),
  cmd("CONTINUE", "void"),
  cmd("CALL", "call", { sp: "SP_CALL" }),
  cmd("TRYCALL", "call", { sp: "SP_CALL" }),
  cmd("CALLF", "call", { sp: "SP_CALLF" }),
  cmd("JUMP", "call", { sp: "SP_CALL" }),
  cmd("TRYJUMP", "call", { sp: "SP_CALL" }),
  cmd("GOTO", "call", { sp: "SP_CALL" }),
  cmd("TRYGOTO", "call", { sp: "SP_CALL" }),
  cmd("CALLFORM", "callform", { sp: "SP_CALLFORM" }),
  cmd("TRYCALLFORM", "callform", { sp: "SP_CALLFORM" }),
  cmd("RETURN", "exprList", { argOptional: true }),
  cmd("RETURNF", "expr", { argOptional: true }),
  cmd("WAIT", "void"),
  cmd("DRAWLINE", "void"),
  cmd("VARSET", "special", { sp: "SP_VAR_SET" }),
  cmd("TIMES", "special", { sp: "SP_TIMES" }),
  cmd("PRINTDATA", "expr", { argOptional: true }),
  cmd("PRINTDATAL", "expr", { argOptional: true }),
  cmd("DATA", "raw"),
  cmd("DATAFORM", "form"),
  cmd("DATALIST", "void"),
  cmd("ENDLIST", "void"),
  cmd("ENDDATA", "void"),
  cmd("STRDATA", "var"),
  cmd("TRYCALLLIST", "void"),
  cmd("FUNC", "call", { sp: "SP_CALL" }),
  cmd("ENDFUNC", "void"),
  cmd("NOSKIP", "void"),
  cmd("ENDNOSKIP", "void"),
  cmd("TRYCGOTO", "call", { sp: "SP_CALL" }),
  cmd("TRYCCALL", "call", { sp: "SP_CALL" }),
  cmd("CATCH", "void"),
  cmd("ENDCATCH", "void"),
];

const TEST_COMMAND_MAP = new Map(TEST_COMMANDS.map((c) => [c.name, c]));

const TEST_VAR_TYPES: Record<string, "int" | "str"> = {
  A: "int",
  X: "int",
  Y: "int",
  COUNT: "int",
  FLAG: "int",
  CFLAG: "int",
  TALENT: "int",
  TARGET: "int",
  RESULT: "int",
  ARG: "int",
  LOCAL: "int",
  RESULTS: "str",
  ARGS: "str",
  LOCALS: "str",
  SAVESTR: "str",
  CSTR: "str",
  STR: "str",
};

const TEST_EVENTS = new Set(["EVENTFIRST", "EVENTTRAIN", "EVENTTURNEND", "EVENTCOM", "EVENTCOMEND", "EVENTEND", "EVENTSHOP", "EVENTBUY", "EVENTLOAD"]);
const TEST_SYSTEM = new Set(["SHOW_STATUS", "SHOW_USERCOM", "USERCOM", "SOURCE_CHECK", "CALLTRAINEND"]);

export function parse(text: string, options: ParseOptions = {}): ParsedFile {
  return parseSource(text, {
    lookupCommand: (n) => TEST_COMMAND_MAP.get(n),
    lookupBuiltinVarType: (n) => TEST_VAR_TYPES[n],
    isEventName: (n) => TEST_EVENTS.has(n),
    isSystemName: (n) => TEST_SYSTEM.has(n),
    ...options,
  });
}

/** Diagnostics as compact strings: "CODE@line:col message". */
export function diags(file: ParsedFile): string[] {
  return file.diagnostics.map(
    (d) => `${d.code}@${d.range.start.line}:${d.range.start.character} ${d.message}`,
  );
}

export function codes(file: ParsedFile): string[] {
  return file.diagnostics.map((d) => d.code);
}

import type { FuncSym, LineNode, StmtLine } from "../ast.js";
import type { DiagnosticSink, Range } from "../diagnostics.js";
import { normalizeName } from "../text.js";

/**
 * Nesting rules mirror Emuera's ErbLoader.nestCheck: blocks never cross
 * function boundaries; each opener must be closed before the function ends.
 */

const LOOP_OPENERS = new Set(["REPEAT", "FOR", "WHILE", "DO"]);

const PAIR: Record<string, string> = {
  REPEAT: "REND",
  FOR: "NEXT",
  WHILE: "WEND",
  DO: "LOOP",
};

const CLOSER_TO_OPENER: Record<string, string> = {
  REND: "REPEAT",
  NEXT: "FOR",
  WEND: "WHILE",
  LOOP: "DO",
};

const PRINTDATA = new Set([
  "PRINTDATA",
  "PRINTDATAL",
  "PRINTDATAW",
  "PRINTDATAD",
  "PRINTDATADL",
  "PRINTDATADW",
  "PRINTDATAK",
  "PRINTDATAKL",
  "PRINTDATAKW",
]);

const TRYC = new Set(["TRYCGOTO", "TRYCJUMP", "TRYCCALL", "TRYCGOTOFORM", "TRYCJUMPFORM", "TRYCCALLFORM"]);

const TRYLIST = new Set(["TRYCALLLIST", "TRYJUMPLIST", "TRYGOTOLIST"]);

/**
 * Commands with Emuera's PARTIAL flag: structural pieces of a flow block.
 * A SIF may not be followed by any of these.
 */
const PARTIAL = new Set([
  "SIF",
  "IF",
  "ELSEIF",
  "ELSE",
  "ENDIF",
  "REPEAT",
  "REND",
  "FOR",
  "NEXT",
  "WHILE",
  "WEND",
  "DO",
  "LOOP",
  "SELECTCASE",
  "CASE",
  "CASEELSE",
  "ENDSELECT",
  "CATCH",
  "ENDCATCH",
  ...PRINTDATA,
  "STRDATA",
  "DATA",
  "DATAFORM",
  "DATALIST",
  "ENDLIST",
  "ENDDATA",
  ...TRYLIST,
  "FUNC",
  "ENDFUNC",
  "NOSKIP",
  "ENDNOSKIP",
]);

/**
 * Every command that is a structural piece of a flow block (PARTIAL pieces
 * plus the TRYC openers). The tree-sitter grammar hard-codes these as block
 * rules; its sync test asserts its list matches this set.
 */
export const BLOCK_STRUCTURAL_COMMANDS: ReadonlySet<string> = new Set([...PARTIAL, ...TRYC]);

interface Frame {
  name: string;
  range: Range;
  /** For IF/SELECTCASE: branch keywords seen so far. */
  branches: string[];
}

function stmtName(node: LineNode): string | null {
  return node.kind === "stmt" ? normalizeName(node.command.name) : null;
}

function nameRange(node: StmtLine): Range {
  return node.nameRange;
}

export function checkBlocks(func: FuncSym, sink: DiagnosticSink): void {
  const stack: Frame[] = [];
  const top = () => stack[stack.length - 1];
  const body = func.body;

  for (let i = 0; i < body.length; i++) {
    const node = body[i];

    // Restrictions imposed by an enclosing data-block context.
    const frame = top();
    if (node.kind === "label") {
      if (frame && (PRINTDATA.has(frame.name) || ["STRDATA", "DATALIST", ...TRYLIST].includes(frame.name))) {
        sink.add("labelInDataBlock", node.nameRange, `$labels are not allowed inside ${frame.name} blocks`);
      }
      continue;
    }
    if (node.kind !== "stmt") continue;
    const name = normalizeName(node.command.name);
    const range = nameRange(node);

    if (frame) {
      if (PRINTDATA.has(frame.name) || frame.name === "STRDATA") {
        if (!["DATA", "DATAFORM", "DATALIST", "ENDLIST", "ENDDATA"].includes(name)) {
          sink.add("stmtNotAllowedInData", range, `${name} is not allowed inside a ${frame.name} block`);
          continue;
        }
      } else if (frame.name === "DATALIST") {
        if (!["DATA", "DATAFORM", "ENDLIST"].includes(name)) {
          sink.add("stmtNotAllowedInData", range, `${name} is not allowed inside a DATALIST block`);
          continue;
        }
      } else if (TRYLIST.has(frame.name)) {
        if (!["FUNC", "ENDFUNC"].includes(name)) {
          sink.add("stmtNotAllowedInData", range, `${name} is not allowed inside a ${frame.name} block`);
          continue;
        }
      } else if (frame.name === "SELECTCASE" && frame.branches.length === 0) {
        if (!["CASE", "CASEELSE", "ENDSELECT"].includes(name)) {
          sink.add("stmtOutsideBranch", range, `statement between SELECTCASE and its first CASE`);
          continue;
        }
      }
    }

    switch (true) {
      case name === "SIF": {
        checkSifTarget(body, i, node, sink);
        break;
      }
      case name === "IF": {
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "ELSEIF":
      case name === "ELSE": {
        const f = top();
        if (f?.name !== "IF") {
          sink.add("closerWithoutOpener", range, `${name} outside of IF...ENDIF`);
          break;
        }
        if (f.branches[f.branches.length - 1] === "ELSE") {
          sink.add("branchAfterElse", range, `${name} after ELSE`);
        }
        f.branches.push(name);
        break;
      }
      case name === "ENDIF": {
        const f = top();
        if (f?.name !== "IF") {
          sink.add("closerWithoutOpener", range, "ENDIF without a matching IF");
          break;
        }
        stack.pop();
        break;
      }
      case name === "SELECTCASE": {
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "CASE":
      case name === "CASEELSE": {
        const f = top();
        if (f?.name !== "SELECTCASE") {
          sink.add("closerWithoutOpener", range, `${name} outside of SELECTCASE...ENDSELECT`);
          break;
        }
        if (f.branches[f.branches.length - 1] === "CASEELSE") {
          sink.add("branchAfterElse", range, `${name} after CASEELSE`);
        }
        f.branches.push(name);
        break;
      }
      case name === "ENDSELECT": {
        const f = top();
        if (f?.name !== "SELECTCASE") {
          sink.add("closerWithoutOpener", range, "ENDSELECT without a matching SELECTCASE");
          break;
        }
        stack.pop();
        break;
      }
      case name === "REPEAT": {
        if (stack.some((s) => s.name === "REPEAT")) {
          sink.add("nestedRepeat", range, "REPEAT nested inside REPEAT (COUNT is shared; possible infinite loop)");
        }
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "FOR" || name === "WHILE" || name === "DO": {
        stack.push({ name, range, branches: [] });
        break;
      }
      case name in CLOSER_TO_OPENER: {
        const opener = CLOSER_TO_OPENER[name];
        const f = top();
        if (!f || f.name !== opener) {
          sink.add("closerWithoutOpener", range, `${name} without a matching ${opener}`);
          break;
        }
        stack.pop();
        break;
      }
      case name === "BREAK" || name === "CONTINUE": {
        if (!stack.some((s) => LOOP_OPENERS.has(s.name))) {
          sink.add("breakOutsideLoop", range, `${name} outside of REPEAT/FOR/WHILE/DO`);
        }
        break;
      }
      case TRYC.has(name): {
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "CATCH": {
        const f = top();
        if (!f || !TRYC.has(f.name)) {
          sink.add("closerWithoutOpener", range, "CATCH without a matching TRYC command");
          break;
        }
        stack.pop();
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "ENDCATCH": {
        const f = top();
        if (f?.name !== "CATCH") {
          sink.add("closerWithoutOpener", range, "ENDCATCH without a matching CATCH");
          break;
        }
        stack.pop();
        break;
      }
      case PRINTDATA.has(name) || name === "STRDATA": {
        if (stack.some((s) => PRINTDATA.has(s.name) || s.name === "STRDATA")) {
          sink.add("nestedDataBlock", range, "PRINTDATA/STRDATA blocks cannot be nested");
          break;
        }
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "DATALIST": {
        const f = top();
        if (!f || (!PRINTDATA.has(f.name) && f.name !== "STRDATA")) {
          sink.add("closerWithoutOpener", range, "DATALIST without an enclosing PRINTDATA/STRDATA");
          break;
        }
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "ENDLIST": {
        const f = top();
        if (f?.name !== "DATALIST") {
          sink.add("closerWithoutOpener", range, "ENDLIST without a matching DATALIST");
          break;
        }
        stack.pop();
        break;
      }
      case name === "DATA" || name === "DATAFORM": {
        const f = top();
        if (!f || (!PRINTDATA.has(f.name) && f.name !== "STRDATA" && f.name !== "DATALIST")) {
          sink.add("closerWithoutOpener", range, `${name} without an enclosing PRINTDATA/STRDATA`);
        }
        break;
      }
      case name === "ENDDATA": {
        const f = top();
        if (!f || (!PRINTDATA.has(f.name) && f.name !== "STRDATA")) {
          if (f?.name === "DATALIST") sink.add("openerWithoutCloser", f.range, "DATALIST is not closed by ENDLIST");
          else sink.add("closerWithoutOpener", range, "ENDDATA without a matching PRINTDATA/STRDATA");
          break;
        }
        stack.pop();
        break;
      }
      case TRYLIST.has(name): {
        if (stack.some((s) => TRYLIST.has(s.name))) {
          sink.add("nestedDataBlock", range, "TRYCALLLIST-family blocks cannot be nested");
          break;
        }
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "FUNC": {
        const f = top();
        if (!f || !TRYLIST.has(f.name)) {
          sink.add("closerWithoutOpener", range, "FUNC without an enclosing TRYCALLLIST-family block");
        }
        break;
      }
      case name === "ENDFUNC": {
        const f = top();
        if (!f || !TRYLIST.has(f.name)) {
          sink.add("closerWithoutOpener", range, "ENDFUNC without a matching TRYCALLLIST-family command");
          break;
        }
        stack.pop();
        break;
      }
      case name === "NOSKIP": {
        if (stack.some((s) => s.name === "NOSKIP")) {
          sink.add("nestedDataBlock", range, "NOSKIP blocks cannot be nested");
          break;
        }
        stack.push({ name, range, branches: [] });
        break;
      }
      case name === "ENDNOSKIP": {
        const f = top();
        if (f?.name !== "NOSKIP") {
          sink.add("closerWithoutOpener", range, "ENDNOSKIP without a matching NOSKIP");
          break;
        }
        stack.pop();
        break;
      }
      default:
        break;
    }
  }

  for (const f of stack) {
    const closer =
      PAIR[f.name] ??
      (f.name === "IF"
        ? "ENDIF"
        : f.name === "SELECTCASE"
          ? "ENDSELECT"
          : TRYC.has(f.name)
            ? "CATCH"
            : f.name === "CATCH"
              ? "ENDCATCH"
              : f.name === "DATALIST"
                ? "ENDLIST"
                : PRINTDATA.has(f.name) || f.name === "STRDATA"
                  ? "ENDDATA"
                  : TRYLIST.has(f.name)
                    ? "ENDFUNC"
                    : f.name === "NOSKIP"
                      ? "ENDNOSKIP"
                      : "closer");
    sink.add("openerWithoutCloser", f.range, `${f.name} is not closed by ${closer} before the function ends`);
  }
}

/** SIF applies to the next line; Emuera restricts what that line can be. */
function checkSifTarget(body: LineNode[], index: number, sif: StmtLine, sink: DiagnosticSink): void {
  const next = body[index + 1];
  if (!next) {
    sink.add("badSifTarget", sif.nameRange, "SIF has no following line in this function");
    return;
  }
  if (next.kind === "label") {
    sink.add("badSifTarget", sif.nameRange, "the line after SIF cannot be a $label");
    return;
  }
  const name = stmtName(next);
  if (name && PARTIAL.has(name)) {
    sink.add("badSifTarget", sif.nameRange, `the line after SIF cannot be ${name}`);
    return;
  }
  const sifEnd = sif.ll.segments[sif.ll.segments.length - 1].line;
  if (next.line !== sifEnd + 1) {
    sink.add("sifEmptyNextLine", sif.nameRange, "the line after SIF is blank or a comment (SIF has no effect in eramaker)");
  }
}

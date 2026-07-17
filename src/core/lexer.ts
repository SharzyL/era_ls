import type { LogicalLine } from "./text.js";

/**
 * Characters that terminate an identifier — the exact set from Emuera's
 * LexicalAnalyzer.ReadSingleIdentifierROS (LexicalAnalyzer.cs:396).
 * Everything else (including all Japanese / full-width characters except
 * the full-width space) is a valid identifier character.
 */
const IDENT_TERMINATORS = new Set([..." 　.+-*/%=!<>|&^~?#)}],:({[$\\'\"@;", "\t"]);

export function isIdentChar(ch: string): boolean {
  return ch !== "" && !IDENT_TERMINATORS.has(ch);
}

export function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

/**
 * Character scanner over one logical line. Mirrors Emuera's CharStream +
 * the comment conventions of SkipWhiteSpace: `;` starts a to-end-of-line
 * comment, except the markers `;!;` and `;#;` which act as whitespace.
 */
export class Scanner {
  pos = 0;

  /**
   * Characters that act as end-of-line for the expression layer, mirroring
   * Emuera's LexEndWith.Percent / LexEndWith.Question: inside `%...%` the
   * closing `%` terminates lexing flat (even inside parens), and in a
   * `\@cond?` conditional the `?` does. String-literal readers use `raw`
   * to see through this.
   */
  stops = "";

  constructor(readonly ll: LogicalLine) {}

  get text(): string {
    return this.ll.text;
  }

  get eos(): boolean {
    if (this.pos >= this.ll.text.length) return true;
    const c = this.ll.text[this.pos];
    return this.stops.length > 0 && this.stops.includes(c);
  }

  /** Current character, or "" at end of line / at a stop character. */
  get cur(): string {
    const c = this.ll.text[this.pos] ?? "";
    if (c !== "" && this.stops.length > 0 && this.stops.includes(c)) return "";
    return c;
  }

  /** Current character ignoring stop characters (for string literals). */
  get raw(): string {
    return this.ll.text[this.pos] ?? "";
  }

  peek(n = 1): string {
    return this.ll.text[this.pos + n] ?? "";
  }

  /** Equality check that sidesteps TS narrowing on the `cur` getter. */
  is(ch: string): boolean {
    return this.cur === ch;
  }

  startsWith(s: string): boolean {
    return this.ll.text.startsWith(s, this.pos);
  }

  next(): void {
    this.pos++;
  }

  jump(n: number): void {
    this.pos += n;
  }

  /** Move to end of line (used when a comment consumes the rest). */
  seekEnd(): void {
    this.pos = this.ll.text.length;
  }

  slice(start: number, end: number): string {
    return this.ll.text.slice(start, end);
  }

  /**
   * Skip spaces / tabs / full-width spaces and handle `;` comments:
   * `;!;` and `;#;` are skipped as whitespace, any other `;` comments out
   * the rest of the line.
   */
  skipWs(): void {
    for (;;) {
      const c = this.cur;
      if (c === " " || c === "\t" || c === "　" || c === "﻿") {
        this.pos++;
        continue;
      }
      if (c === ";") {
        if (this.startsWith(";!;") || this.startsWith(";#;")) {
          this.pos += 3;
          continue;
        }
        this.seekEnd();
      }
      return;
    }
  }

  /** Skip only half-width spaces (Emuera SkipHalfSpace). */
  skipHalfSpace(): void {
    while (this.cur === " ") this.pos++;
  }

  /** Read an identifier run; returns "" if the current char is a terminator. */
  readIdentifier(): string {
    const start = this.pos;
    while (!this.eos && isIdentChar(this.cur)) this.pos++;
    return this.slice(start, this.pos);
  }

  /**
   * Read an integer literal: decimal, 0x hex, 0b binary, and the
   * `<digits>p<exp>` / `<digits>e<exp>` forms Emuera accepts.
   * Assumes the current char is a digit.
   */
  readNumber(): { value: bigint; bad?: boolean } {
    const start = this.pos;
    if (this.cur === "0" && (this.peek() === "x" || this.peek() === "X")) {
      this.pos += 2;
      const hs = this.pos;
      while (/[0-9a-fA-F]/.test(this.cur)) this.pos++;
      if (this.pos === hs) return { value: 0n, bad: true };
      return { value: BigInt(`0x${this.slice(hs, this.pos)}`) };
    }
    if (this.cur === "0" && (this.peek() === "b" || this.peek() === "B")) {
      this.pos += 2;
      const bs = this.pos;
      while (this.cur === "0" || this.cur === "1") this.pos++;
      if (this.pos === bs) return { value: 0n, bad: true };
      return { value: BigInt(`0b${this.slice(bs, this.pos)}`) };
    }
    while (isDigit(this.cur)) this.pos++;
    let mantissa: bigint;
    try {
      mantissa = BigInt(this.slice(start, this.pos));
    } catch {
      return { value: 0n, bad: true };
    }
    const expChar = this.cur;
    if ((expChar === "p" || expChar === "P" || expChar === "e" || expChar === "E") && isDigit(this.peek())) {
      this.pos++;
      const es = this.pos;
      while (isDigit(this.cur)) this.pos++;
      const exp = Number(this.slice(es, this.pos));
      const base = expChar === "p" || expChar === "P" ? 2n : 10n;
      let v = mantissa;
      for (let i = 0; i < exp; i++) v *= base;
      return { value: v };
    }
    return { value: mantissa };
  }
}

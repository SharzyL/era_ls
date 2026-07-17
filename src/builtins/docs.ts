/**
 * One-line documentation for common Emuera builtins, keyed by UPPERCASE name.
 * The extracted tables carry no prose, so this is a curated, conservative set
 * covering the most-used commands/functions/variables. Extend freely — hover
 * falls back to flag-derived behaviour and structural info when a name is
 * absent here.
 */
export const BUILTIN_DOCS: Readonly<Record<string, string>> = {
  // --- calls / flow ---
  CALL: "Call a user-defined function.",
  CALLF: "Call an expression function (#FUNCTION) as a statement.",
  CALLFORM: "Call a function whose name is built from a formatted string.",
  JUMP: "Transfer to another function without returning to the caller.",
  GOTO: "Jump to a $label in the current function.",
  RETURN: "Return from the function, setting RESULT to the given value(s).",
  RETURNF: "Return a value from a #FUNCTION / #FUNCTIONS.",
  RESTART: "Restart the current function from the top.",
  SIF: "Run the next single line only if the condition is non-zero.",
  QUIT: "Quit the game immediately.",
  BEGIN: "Switch to a system flow (e.g. BEGIN TITLE, BEGIN SHOP).",
  THROW: "Raise an error with a formatted message.",

  // --- loops / branch (also block openers) ---
  REPEAT: "Loop the body; COUNT runs from 0 to arg-1.",
  WHILE: "Loop the body while the condition is non-zero.",
  FOR: "Loop a counter variable from start to end (exclusive).",
  DO: "Loop the body at least once (until LOOP's condition is zero).",
  SELECTCASE: "Branch on a value using CASE / CASEELSE clauses.",

  // --- input ---
  INPUT: "Wait for the user to enter a number (stored in RESULT).",
  INPUTS: "Wait for the user to enter a string (stored in RESULTS).",
  ONEINPUT: "Read a single-digit number from the user.",
  WAIT: "Wait for the user to press a key.",
  FORCEWAIT: "Wait for a key, ignoring skip mode.",
  TWAIT: "Wait for a number of frames (or until a key, in skip mode).",

  // --- assignment-ish statement commands ---
  TIMES: "Multiply a numeric variable by a real (floating-point) number.",
  VARSET: "Set every element of an array (or a range) to a value.",
  CVARSET: "Set a character-variable range to a value.",
  SWAP: "Swap the values of two variables.",
  SETBIT: "Set the given bits of a variable to 1.",
  CLEARBIT: "Clear the given bits of a variable to 0.",
  INVERTBIT: "Toggle the given bits of a variable.",
  SPLIT: "Split a string by a separator into a string array.",

  // --- display ---
  BAR: "Render a text gauge bar for value/max over a width.",
  SETCOLOR: "Set the text foreground color.",
  RESETCOLOR: "Reset the text color to the default.",
  DRAWLINE: "Draw a horizontal divider line across the console.",
  CLEARLINE: "Erase the last N printed lines.",
  REDRAW: "Control whether the console redraws.",

  // --- character management ---
  ADDCHARA: "Register a character by CSV number.",
  DELCHARA: "Remove a registered character.",
  SWAPCHARA: "Swap two registered characters' positions.",
  SORTCHARA: "Sort registered characters by a variable (FORWARD/BACK).",
  FINDCHARA: "Index of the first registered character matching a value, or -1.",

  // --- expression functions ---
  RAND: "Random integer: RAND(n) → 0..n-1; RAND(a,b) → a..b-1.",
  ABS: "Absolute value.",
  MAX: "The largest of the arguments.",
  MIN: "The smallest of the arguments.",
  LIMIT: "Clamp a value between a low and high bound: LIMIT(v, lo, hi).",
  POWER: "Exponentiation: base to the given power.",
  SIGN: "Sign of a number: -1, 0, or 1.",
  SQRT: "Integer square root.",
  GETBIT: "The value (0 or 1) of a specific bit.",
  TOSTR: "Convert a number to a string (optionally formatted).",
  TOINT: "Parse a string into an integer.",
  STRLEN: "Length of a string in half-width units (full-width counts as 2).",
  STRLENS: "Length of a string in half-width units (form-string variant).",
  SUBSTRING: "Substring by start offset and length.",
  STRFIND: "Index of a substring, or -1 if not found.",
  REPLACE: "Replace matches of a pattern in a string.",
  TOUPPER: "Upper-case a string.",
  TOLOWER: "Lower-case a string.",
  BARSTR: "Return a text gauge bar as a string.",
  ISNUMERIC: "1 if the string is a valid number, else 0.",

  // --- builtin variables ---
  RESULT: "Default integer output register (set by RETURN, INPUT, many functions).",
  RESULTS: "Default string output register (set by INPUTS, string functions).",
  ARG: "Integer arguments passed to the current function.",
  ARGS: "String arguments passed to the current function.",
  LOCAL: "Function-scoped scratch integer array.",
  LOCALS: "Function-scoped scratch string array.",
  COUNT: "Loop counter used by REPEAT.",
  TARGET: "The current interaction target character number.",
  MASTER: "The master (player) character number.",
  ASSI: "The assistant character number.",
  PLAYER: "The player character number.",
  SELECTCOM: "The command the user selected.",
};

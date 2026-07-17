// Builtin tables extracted from the Emuera C# source; see the individual
// files for the exact source locations.

import { COMMANDS } from "./commands.js";
import { EVENT_FUNCTIONS, SYSTEM_FUNCTIONS } from "./events.js";
import { METHODS } from "./methods.js";
import type { CommandDef, MethodDef, VariableDef } from "./types.js";
import { VARIABLES } from "./variables.js";

export type { ArgKind, CommandDef, MethodDef, VariableDef } from "./types.js";
export { COMMANDS } from "./commands.js";
export { EVENT_FUNCTIONS, SYSTEM_FUNCTIONS } from "./events.js";
export { METHODS } from "./methods.js";
export { VARIABLES } from "./variables.js";

export const COMMAND_MAP: ReadonlyMap<string, CommandDef> = new Map(
  COMMANDS.map((c) => [c.name.toUpperCase(), c]),
);

export const METHOD_MAP: ReadonlyMap<string, MethodDef> = new Map(
  METHODS.map((m) => [m.name.toUpperCase(), m]),
);

export const VARIABLE_MAP: ReadonlyMap<string, VariableDef> = new Map(
  VARIABLES.map((v) => [v.name.toUpperCase(), v]),
);

export const EVENT_SET: ReadonlySet<string> = new Set(
  EVENT_FUNCTIONS.map((n) => n.toUpperCase()),
);

export const SYSTEM_FUNC_SET: ReadonlySet<string> = new Set(
  SYSTEM_FUNCTIONS.map((n) => n.toUpperCase()),
);

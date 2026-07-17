// Generated from the Emuera C# source (~/ws/dev/contrib/emuera):
//   Runtime/Script/Data/IdentifierDictionary.cs
//   (IsEventLabelName lines 50-66, IsSystemLabelName lines 67-105)
// Note: IsSystemLabelName additionally matches COM\d+, COM_ABLE\d+ and
// ABLUP\d+ label names via regexes; those are not enumerable here.

export const EVENT_FUNCTIONS: readonly string[] = [
  "EVENTFIRST",
  "EVENTTRAIN",
  "EVENTSHOP",
  "EVENTBUY",
  "EVENTCOM",
  "EVENTTURNEND",
  "EVENTCOMEND",
  "EVENTEND",
  "EVENTLOAD",
];

export const SYSTEM_FUNCTIONS: readonly string[] = [
  "EVENTFIRST",
  "EVENTTRAIN",
  "EVENTSHOP",
  "EVENTBUY",
  "EVENTCOM",
  "EVENTTURNEND",
  "EVENTCOMEND",
  "EVENTEND",
  "SHOW_STATUS",
  "SHOW_USERCOM",
  "USERCOM",
  "SOURCE_CHECK",
  "CALLTRAINEND",
  "SHOW_JUEL",
  "SHOW_ABLUP_SELECT",
  "USERABLUP",
  "SHOW_SHOP",
  "SAVEINFO",
  "USERSHOP",
  "EVENTLOAD",
  "TITLE_LOADGAME",
  "SYSTEM_AUTOSAVE",
  "SYSTEM_TITLE",
  "SYSTEM_LOADEND",
];

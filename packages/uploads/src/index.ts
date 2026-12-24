// @wow/uploads: files the game saved and people send (ADR-008, ADR-015). The
// strict reader for the game's Lua, item links, size limits, one-time links and
// the count of what is being read, and the PCs that send files by themselves
// (ADR-016). A section brings its own table, limits and format; nothing here
// knows any of them.

export { FileRefused, UploadInterrupted, UploadNotStarted } from "./errors.js";
export { readItemString, type ItemString } from "./item-string.js";
export { LuaReader, type Key, type LuaEvents, type LuaReaderOptions, type StringUse, type Value } from "./lua-reader.js";
export { Pacer } from "./pacer.js";
export { readFileInto, type FileLimits } from "./read-file.js";
export { UploadDesk, uploadStatus, withDeadline, type Log, type UploadRules, type UploadVia } from "./desk.js";
export {
  addPc,
  claimPcCode,
  cleanPcName,
  findPc,
  findPcCode,
  listPcs,
  notePcSent,
  notePcVersion,
  PC_LIMITS,
  PC_SCRIPT_VERSION,
  pcOwners,
  removePc,
  type AddPcResult,
  type Pc,
  type PcKey,
} from "./pcs.js";
export { installedCommand, INSTALLED_SCRIPT, SCRIPT_DEFAULT_SITE, SCRIPT_PATH, setupCommand, updateCommand } from "./setup-command.js";

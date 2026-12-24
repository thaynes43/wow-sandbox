// @wow/gear: what people's characters wear and own (ADR-015). Its tables live
// in the `gear` Postgres schema. It names items through @wow/auctions; nothing
// site-wide imports it, and neither does the auction house.

export { GEAR_LIMITS, LEDGER_FORMAT } from "./limits.js";
export { LEDGER_FILE, readLedger, SPEC_GROUPS, type SpecGroup, type TalentTree } from "./ledger/read-ledger.js";
export { containerName, EQUIPMENT_SLOTS, PLACES, SLOT_FILTERS, slotName, type Place, type SlotFilter } from "./slots.js";
export * from "./characters.js";
export type { GearItem, Named } from "./describe.js";
export { getSetGear, getSpecGear, type GearPiece, type Whereabouts, type WornGear } from "./spec-gear.js";
export * from "./owned.js";
export * from "./uploads.js";

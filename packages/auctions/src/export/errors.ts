import { FileRefused } from "@wow/uploads";

// Why an export was not stored: the shared FileRefused with this section's own
// codes, beside those of the shared reader ("empty", "zip", "too_large",
// "broken", "cut_short", "too_deep").

export type RefusalCode =
  | "empty"
  | "wrong_file"
  | "wrong_version"
  | "broken"
  | "too_many_listings"
  | "bad_listings"
  | "no_full_scan"
  | "too_few_listings"
  | "bad_time"
  | "wrong_market"
  | "neutral_house"
  | "old_partial";

export const ExportRefused: new (code: RefusalCode, message: string) => FileRefused = FileRefused;
export type ExportRefused = FileRefused;

/** The file's prices don't look like the chosen market's. Not stored. */
export class ExportHeld extends FileRefused {
  constructor(message: string) {
    super("market_mismatch", message, "held");
  }
}

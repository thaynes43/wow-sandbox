// Why an export was not stored. `code` goes to the log and the upload's row;
// `message` is shown to the uploader. Neither ever carries anything read from
// the file except its format version.

export type RefusalCode =
  | "empty"
  | "zip"
  | "too_large"
  | "wrong_file"
  | "wrong_version"
  | "broken"
  | "cut_short"
  | "too_deep"
  | "too_many_listings"
  | "bad_listings"
  | "no_full_scan"
  | "too_few_listings"
  | "bad_time"
  | "wrong_market"
  | "neutral_house"
  | "old_partial";

export class ExportRefused extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "ExportRefused";
  }
}

/** The file's prices don't look like the chosen market's. Not stored. */
export class ExportHeld extends Error {
  readonly code = "market_mismatch";
  constructor(message: string) {
    super(message);
    this.name = "ExportHeld";
  }
}

/**
 * Why a file was not stored. `code` goes to the log and the upload's row;
 * `message` is shown to the uploader and says what to do. Neither ever carries
 * anything read from the file except its format version.
 */
export class FileRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** What the upload's row says. A section may have more than `refused`. */
    readonly status: string = "refused",
  ) {
    super(message);
    this.name = "FileRefused";
  }
}

/** Why an upload could not start. Nothing was read and a link is not spent. */
export class UploadNotStarted extends Error {
  constructor(
    /** `busy`, `too_many` and `bad_link`, or a section's own word for something wrong with the request. */
    readonly code: string,
    message: string,
    /** False for a link this site never made: its sender is a stranger. */
    readonly known = true,
  ) {
    super(message);
    this.name = "UploadNotStarted";
  }
}

/** The file stopped arriving before its end. */
export class UploadInterrupted extends Error {}

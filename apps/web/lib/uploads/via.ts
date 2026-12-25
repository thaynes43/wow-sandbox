import type { UploadVia } from "@wow/uploads";

/** Which way an upload came, for the lists on the upload pages. Null for the page itself. */
export function sentFrom(upload: { via: UploadVia; pcName: string | null }): string | null {
  if (upload.via === "pc") return `Sent by ${upload.pcName ?? "a PC you removed"}`;
  return upload.via === "link" ? "Sent by an agent" : null;
}

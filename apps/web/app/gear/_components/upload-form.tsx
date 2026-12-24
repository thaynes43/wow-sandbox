"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { pack, send } from "@/lib/uploads/send-file";
import { UploadResult, type GearUploadView } from "./upload-result";

/** Takes the addon's file, sends it and says what came of it. `hint` is off where the steps above already say it. */
export function UploadForm({ hint }: { hint: boolean }) {
  const id = useId();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<GearUploadView | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file || progress) return;
    setResult(null);
    setError(null);
    setProgress("Uploading…");
    try {
      const answer = (await send("/gear/upload/send", await pack(file), (percent) => setProgress(percent < 100 ? `Uploading ${percent}%` : "Reading the file…"))) as
        | GearUploadView
        | { error: string; message: string };
      if ("error" in answer) setError(answer.message);
      else {
        setResult(answer);
        router.refresh();
      }
    } catch {
      setError("The upload did not get through. Check your connection and try again.");
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={upload} className="rounded-lg border border-line bg-surface p-4">
        <label htmlFor={id} className="text-sm font-medium">
          GearLedger.lua
        </label>
        <input
          id={id}
          type="file"
          required
          accept=".lua,.gz"
          disabled={progress !== null}
          aria-describedby={`${id}-path`}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setResult(null);
            setError(null);
          }}
          className="mt-1 block h-11 w-full max-w-xl rounded-md border border-line bg-surface px-3 py-2 text-base text-fg file:mr-3 file:rounded file:border-0 file:bg-surface-2 file:px-2 file:py-0.5 file:text-sm file:text-fg sm:h-10 sm:text-sm"
        />
        <p id={`${id}-path`} className="mt-3 break-words text-xs text-fg-3">
          <span className="font-mono">World of Warcraft\_forever_\WTF\Account\…\SavedVariables</span>
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            type="submit"
            disabled={progress !== null || !file}
            className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Upload
          </button>
          <p role="status" className="text-sm text-fg-2">
            {progress ?? (hint ? "Log out or type /reload first. The game writes the file only then." : null)}
          </p>
        </div>
      </form>

      <div aria-live="polite">
        {error ? <p className="rounded-lg border border-line bg-surface p-4 text-sm text-danger">{error}</p> : null}
        {result ? (
          <UploadResult upload={result}>
            <Link href="/gear">See your gear</Link>
          </UploadResult>
        ) : null}
      </div>
    </div>
  );
}

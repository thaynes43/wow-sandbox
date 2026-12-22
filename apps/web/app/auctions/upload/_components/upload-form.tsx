"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { UploadSummary, type UploadView } from "./upload-summary";

type Phase = { step: "idle" } | { step: "packing" } | { step: "sending"; percent: number } | { step: "reading" };

/** The game's text shrinks about eight times, which keeps large scans under the 100 MB a request may have. */
async function pack(file: File): Promise<Blob> {
  if (typeof CompressionStream === "undefined") return file;
  return new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
}

/** XMLHttpRequest, because fetch does not report upload progress. */
function send(url: string, body: Blob, onProgress: (percent: number) => void): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.setRequestHeader("content-type", "application/octet-stream");
    request.responseType = "json";
    request.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    request.onload = () => (request.response ? resolve(request.response) : reject(new Error("no answer")));
    request.onerror = () => reject(new Error("network"));
    request.send(body);
  });
}

export function UploadForm({ markets, preselected }: { markets: { slug: string; label: string }[]; preselected: string | null }) {
  const id = useId();
  const router = useRouter();
  const [market, setMarket] = useState(preselected ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  const [result, setResult] = useState<UploadView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = phase.step !== "idle";
  const label = markets.find((m) => m.slug === market)?.label;

  async function upload(event: React.FormEvent) {
    event.preventDefault();
    if (!file || !market || busy) return;
    setResult(null);
    setError(null);
    try {
      setPhase({ step: "packing" });
      const body = await pack(file);
      setPhase({ step: "sending", percent: 0 });
      const answer = (await send(`/auctions/upload/send?market=${encodeURIComponent(market)}`, body, (percent) =>
        setPhase(percent < 100 ? { step: "sending", percent } : { step: "reading" }),
      )) as UploadView | { error: string; message: string };
      if ("error" in answer) setError(answer.message);
      else {
        setResult(answer);
        router.refresh();
      }
    } catch {
      setError("The upload did not get through. Check your connection and try again.");
    } finally {
      setPhase({ step: "idle" });
    }
  }

  const progress =
    phase.step === "packing"
      ? "Compressing…"
      : phase.step === "sending"
        ? `Uploading ${phase.percent}%`
        : phase.step === "reading"
          ? "Reading the scan…"
          : null;
  const field = "mt-1 block h-11 w-full rounded-md border border-line bg-surface px-3 py-2 text-base text-fg sm:h-10 sm:text-sm";

  return (
    <div className="space-y-4">
      <form onSubmit={upload} className="rounded-lg border border-line bg-surface p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-market`} className="text-sm font-medium">
              Market you scanned
            </label>
            <select id={`${id}-market`} required value={market} onChange={(e) => setMarket(e.target.value)} disabled={busy} className={field}>
              <option value="" disabled>
                Choose
              </option>
              {markets.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={`${id}-file`} className="text-sm font-medium">
              Auc-ScanData.lua
            </label>
            <input
              id={`${id}-file`}
              type="file"
              required
              accept=".lua,.gz"
              disabled={busy}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setResult(null);
                setError(null);
              }}
              className={`${field} file:mr-3 file:rounded file:border-0 file:bg-surface-2 file:px-2 file:py-0.5 file:text-sm file:text-fg`}
            />
          </div>
        </div>
        <p className="mt-3 break-words text-xs text-fg-3">
          <span className="font-mono">World of Warcraft\_forever_\WTF\Account\…\SavedVariables</span>
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            type="submit"
            disabled={busy || !file || !market}
            className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {label ? `Upload to ${label}` : "Upload"}
          </button>
          <p role="status" className="text-sm text-fg-2">
            {progress ?? "Upload right after a full scan for the best result."}
          </p>
        </div>
      </form>

      <div aria-live="polite">
        {error ? <p className="rounded-lg border border-line bg-surface p-4 text-sm text-danger">{error}</p> : null}
        {result ? <UploadSummary upload={result} /> : null}
      </div>
    </div>
  );
}

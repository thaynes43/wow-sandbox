"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useState, type ReactNode } from "react";
import { startPcSetup } from "../actions";
import { CopyCommand } from "./copy-command";

const CHECK_EVERY_MS = 4000;

interface Props {
  markets: { slug: string; label: string }[];
  preselected: string;
  name: string;
  /** The PCs that are set up. */
  ready: string[];
  /** What the command does, shown while someone is about to run it. */
  children: ReactNode;
}

/** Asks for a name and a market, gives the command, and notices when the PC has used it. */
export function AddPc({ markets, preselected, name, ready, children }: Props) {
  const id = useId();
  const router = useRouter();
  const [{ error, added }, start, busy] = useActionState(startPcSetup, { error: null, added: null });
  const [open, setOpen] = useState(ready.length === 0);
  /** The command that is of no use any more, because a PC used it or it ran out. */
  const [spent, setSpent] = useState<{ id: string; ranOut: boolean } | null>(null);
  const done = added !== null && ready.includes(added.id);
  const waiting = added !== null && !done && spent?.id !== added.id;

  useEffect(() => {
    if (!added || !waiting) return;
    const timer = setInterval(() => {
      if (Date.now() > Date.parse(added.expiresAt)) setSpent({ id: added.id, ranOut: true });
      else if (document.visibilityState === "visible") router.refresh();
    }, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [added, waiting, router]);
  // Once it is set up the form has done its work; the next one starts afresh.
  useEffect(() => {
    if (!added || !done) return;
    setSpent({ id: added.id, ranOut: false });
    setOpen(false);
  }, [added, done]);

  if (!open && ready.length > 0) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <button type="button" onClick={() => setOpen(true)} className="rounded-md border border-line bg-surface px-3 py-1.5 text-fg-2 hover:bg-surface-2 hover:text-fg">
          Add another PC
        </button>
        <p role="status" className="min-w-0 text-fg-2 [overflow-wrap:anywhere]">
          {done ? `${added.name} is set up. Its files come by themselves from now on.` : null}
        </p>
      </div>
    );
  }

  const field = "mt-1 block h-11 w-full rounded-md border border-line bg-surface px-3 py-2 text-base text-fg sm:h-10 sm:text-sm";
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4 rounded-lg border border-line bg-surface p-4 text-sm">
      <h2 id={`${id}-title`} className="text-base font-medium">
        {ready.length === 0 ? "Set up your PC" : "Add another PC"}
      </h2>
      {waiting ? (
        <div className="space-y-3">
          <ol className="list-decimal space-y-3 pl-5 marker:text-fg-3">
            <li>On that PC, open Windows PowerShell from the Start menu. Not as administrator.</li>
            <li className="space-y-2">
              <p>Paste this and press Enter:</p>
              <CopyCommand command={added.command} label="Setup command" />
            </li>
          </ol>
          <p role="status" className="text-fg-2">
            Waiting for the PC. The command works once, for 15 minutes. Don&apos;t share it.
          </p>
        </div>
      ) : (
        <form action={start} className="space-y-4">
          {spent?.ranOut ? <p role="status">The command ran out before the PC used it. Get a new one.</p> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={`${id}-name`} className="font-medium">
                Name of the PC
              </label>
              <input id={`${id}-name`} name="name" required maxLength={40} defaultValue={name} autoComplete="off" className={field} />
            </div>
            <div>
              <label htmlFor={`${id}-market`} className="font-medium">
                Market you scan
              </label>
              <select id={`${id}-market`} name="market" required defaultValue={preselected} className={field}>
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
          </div>
          <button type="submit" disabled={busy} className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
            Get the setup command
          </button>
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : null}
        </form>
      )}
      {children}
    </section>
  );
}

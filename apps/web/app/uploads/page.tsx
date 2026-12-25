import type { Metadata } from "next";
import Link from "next/link";
import { DEFAULT_MARKET_SLUG, findUploadMarket, lastUploadMarket, listLastPcUploads, UPLOAD_MARKETS } from "@wow/auctions";
import { db } from "@wow/db";
import { listLastPcGearUploads } from "@wow/gear";
import { siteUrl } from "@wow/site";
import { installedCommand, listPcs, SCRIPT_PATH, updateCommand, type Pc } from "@wow/uploads";
import { formatDate } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { uploadLabel } from "../auctions/upload/_components/upload-summary";
import { Ago } from "../gear/_components/ago";
import { UPLOAD_LABELS } from "../gear/_components/upload-result";
import { AddPc } from "./_components/add-pc";
import { CopyCommand } from "./_components/copy-command";
import { RemovePc } from "./_components/remove-pc";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Automatic uploads" };

const SOURCE = "https://github.com/thaynes43/wow-sandbox/blob/main/apps/web/public/uploads/pc.ps1";
const card = "rounded-lg border border-line bg-surface";

export default async function AutomaticUploadsPage() {
  const { userId } = await requireViewer("/uploads");
  const [pcs, last, scans, gear] = await Promise.all([listPcs(db, userId), lastUploadMarket(db, userId), listLastPcUploads(db, userId), listLastPcGearUploads(db, userId)]);
  // The site's main market first; the person's last choice is preselected.
  const markets = [...UPLOAD_MARKETS].sort((a, b) => Number(b.slug === DEFAULT_MARKET_SLUG) - Number(a.slug === DEFAULT_MARKET_SLUG));

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Automatic uploads</h1>
        <p className="max-w-prose text-sm text-fg-2">
          Your Windows PC can send your <Link href="/gear/upload">gear</Link> and your <Link href="/auctions/upload">auction scans</Link> by itself, every time you log out of the game or type /reload.
        </p>
      </div>

      {pcs.length > 0 ? (
        <section aria-labelledby="pcs" className="space-y-2">
          <h2 id="pcs" className="text-base font-medium">
            Your PCs
          </h2>
          <ul className={`${card} divide-y divide-line`}>
            {pcs.map((pc) => (
              <PcRow key={pc.id} pc={pc} gear={gear.find((u) => u.pcId === pc.id)} scan={scans.find((u) => u.pcId === pc.id)} />
            ))}
          </ul>
        </section>
      ) : null}

      <AddPc
        markets={markets.map((m) => ({ slug: m.slug, label: m.label }))}
        preselected={last && findUploadMarket(last) ? last : ""}
        name={pcs.length === 0 ? "My PC" : `My PC ${pcs.length + 1}`}
        ready={pcs.map((pc) => pc.id)}
      >
        <div className="border-t border-line pt-3 text-fg-2">
          <h3 className="font-medium text-fg">What the command does</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5 marker:text-fg-3">
            <li>
              It fetches one script from this site and runs it. Read it <a href={SCRIPT_PATH}>here</a> or{" "}
              <a href={SOURCE} target="_blank" rel="noreferrer">
                on GitHub
              </a>
              .
            </li>
            <li>The script adds a task to Windows that runs unseen while you are signed in. When the game has written GearLedger.lua or Auc-ScanData.lua, it sends that file here.</li>
            <li>It needs no administrator rights, changes nothing in the game&apos;s folder, and one command takes it off the PC again.</li>
          </ul>
        </div>
      </AddPc>

      {/* Also without a PC in the list: the script may still be on one that was removed here. */}
      <details className={`${card} text-sm`}>
        <summary className="cursor-pointer rounded-lg px-4 py-3 hover:bg-surface-2">Commands for a PC that is set up</summary>
        <div className="space-y-3 border-t border-line p-4">
          <p className="text-fg-2">Paste them into Windows PowerShell on that PC.</p>
          {(
            [
              ["See how it goes", "status"],
              ["Send both files now", "send"],
              ["Take everything off the PC", "remove"],
            ] as const
          ).map(([label, command]) => (
            <div key={command} className="space-y-1">
              <p>{label}</p>
              <CopyCommand command={installedCommand(command)} label={label} />
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

type LastGear = Awaited<ReturnType<typeof listLastPcGearUploads>>[number];
type LastScan = Awaited<ReturnType<typeof listLastPcUploads>>[number];

function PcRow({ pc, gear, scan }: { pc: Pc; gear: LastGear | undefined; scan: LastScan | undefined }) {
  const lines = [
    { what: "Gear", none: "Nothing lately", at: gear?.createdAt, result: gear && UPLOAD_LABELS[gear.status], message: gear && gear.status !== "unchanged" ? gear.message : null },
    { what: "Auction scan", none: "Nothing yet", at: scan?.createdAt, result: scan && uploadLabel(scan), message: scan && scan.status !== "duplicate" && scan.status !== "stored" ? scan.message : null },
  ];
  return (
    <li className="space-y-2 p-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium [overflow-wrap:anywhere]">{pc.name}</p>
          <p className="text-xs text-fg-3">
            Scans go to {findUploadMarket(pc.marketSlug)?.label ?? pc.marketSlug}. Set up {formatDate(pc.setUpAt)}.
          </p>
        </div>
        <RemovePc id={pc.id} name={pc.name} />
      </div>
      {pc.lastSentAt ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {lines.map((line) => (
            <div key={line.what} className="contents">
              <dt className="text-fg-3">{line.what}</dt>
              <dd className="min-w-0">
                {line.at ? (
                  <>
                    {line.result}
                    <span className="text-fg-2">
                      , <Ago at={line.at} />
                    </span>
                    {line.message ? <span className="block text-xs text-fg-3 [overflow-wrap:anywhere]">{line.message}</span> : null}
                  </>
                ) : (
                  <span className="text-fg-3">{line.none}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-fg-2">Nothing sent yet. Play, then log out or type /reload.</p>
      )}
      {pc.outdated ? (
        <div className="space-y-1">
          <p className="text-fg-2">There is a new version of the script. To install it, paste this into Windows PowerShell on the PC:</p>
          <CopyCommand command={updateCommand(siteUrl())} label="Update command" />
        </div>
      ) : null}
    </li>
  );
}

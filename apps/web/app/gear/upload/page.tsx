import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@wow/db";
import { listGearUploads } from "@wow/gear";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { sentFrom } from "@/lib/uploads/via";
import { Ago } from "../_components/ago";
import { GearHead } from "../_components/gear-head";
import { UploadForm } from "../_components/upload-form";
import { UPLOAD_LABELS } from "../_components/upload-result";
import { resolveCharacter } from "../_lib/character";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Upload your gear" };

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2 align-top";

export default async function UploadPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { c } = await searchParams;
  const { userId } = await requireViewer("/gear/upload");
  const [{ all, character }, uploads] = await Promise.all([resolveCharacter(userId, c), listGearUploads(db, userId, 5)]);
  const isNew = all.length === 0;
  return (
    <div className="space-y-5">
      <GearHead current="upload" all={all} character={character} />
      {isNew ? (
        <section aria-labelledby="start" className="space-y-3 rounded-lg border border-line bg-surface p-4 text-sm">
          <h2 id="start" className="text-base font-medium">
            See your gear, bags and bank here
          </h2>
          <Steps />
        </section>
      ) : null}
      <UploadForm hint={!isNew} />
      <p className="text-sm">
        <Link href="/uploads">Let your Windows PC send the file by itself</Link>
      </p>
      {isNew ? null : (
        <details className="rounded-lg border border-line bg-surface text-sm">
          <summary className="cursor-pointer rounded-lg px-4 py-3 hover:bg-surface-2">How to get the file</summary>
          <div className="border-t border-line p-4">
            <Steps />
          </div>
        </details>
      )}
      {uploads.length > 0 ? (
        <section aria-labelledby="yours" className="space-y-2">
          <h2 id="yours" className="text-base font-medium">
            Your last uploads
          </h2>
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="border-b border-line">
                <tr>
                  <th scope="col" className={th}>
                    Uploaded
                  </th>
                  <th scope="col" className={th}>
                    Result
                  </th>
                  <th scope="col" className={`${th} hidden text-right sm:table-cell`}>
                    Characters
                  </th>
                  <th scope="col" className={`${th} hidden text-right sm:table-cell`}>
                    Items
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {uploads.map((u) => (
                  <tr key={u.id}>
                    <td className={`${td} whitespace-nowrap text-fg-2`}>
                      <Ago at={u.createdAt} />
                    </td>
                    <td className={td}>
                      {UPLOAD_LABELS[u.status]}
                      {u.message && u.status !== "unchanged" ? <span className="mt-0.5 block text-xs text-fg-3 [overflow-wrap:anywhere]">{u.message}</span> : null}
                      {sentFrom(u) ? <span className="mt-0.5 block text-xs text-fg-3 [overflow-wrap:anywhere]">{sentFrom(u)}</span> : null}
                    </td>
                    <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{u.characters === null ? "—" : formatCount(u.characters)}</td>
                    <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{u.items === null ? "—" : formatCount(u.items)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

const ADDON = "https://github.com/thaynes43/wow-sandbox/tree/main/addons/GearLedger";
const ZIP = "https://github.com/thaynes43/wow-sandbox/archive/refs/heads/main.zip";

function Steps() {
  const path = "break-words font-mono text-xs";
  return (
    <ol className="list-decimal space-y-2 pl-5 text-fg-2 marker:text-fg-3">
      <li>
        Download <a href={ZIP}>the ZIP with the GearLedger addon</a> (
        <a href={ADDON} target="_blank" rel="noreferrer">
          see it on GitHub
        </a>
        ). Copy the folder <span className={path}>addons\GearLedger</span> in it to <span className={path}>World of Warcraft\_forever_\Interface\AddOns</span>.
      </li>
      <li>Play with it on, and open your bank once.</li>
      <li>Log out or type /reload. The game writes the file only then.</li>
      <li>
        Upload <span className={path}>GearLedger.lua</span> below.
      </li>
    </ol>
  );
}

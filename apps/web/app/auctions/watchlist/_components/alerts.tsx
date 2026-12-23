import { getSettings, listDevices } from "@wow/alerts";
import { ALERT_ON_USUAL_PRICE_DEALS } from "@wow/auctions";
import { db } from "@wow/db";
import { publicPushKey } from "@/alerts";
import { formatAge, formatDate } from "@/lib/format";
import { AlertsPanel } from "./alerts-panel";

/** The viewer's devices and when they want to be left alone (ADR-012). With nothing watched it only shows to turn devices off. */
export async function Alerts({ userId, watching }: { userId: string; watching: boolean }) {
  const [devices, settings, publicKey] = await Promise.all([listDevices(db, userId), getSettings(db, userId), publicPushKey()]);
  if (!publicKey || (!watching && devices.length === 0)) return null;
  return (
    <AlertsPanel
      devices={devices.map(({ id, label, createdAt, lastSentAt, fingerprint }) => ({
        id,
        label,
        fingerprint,
        about: `since ${formatDate(createdAt)}${lastSentAt ? ` · last alert ${formatAge(lastSentAt)}` : ""}`,
      }))}
      settings={settings}
      publicKey={publicKey}
      notYet={ALERT_ON_USUAL_PRICE_DEALS ? null : "Deals compared with a usual price don't send alerts yet."}
    />
  );
}

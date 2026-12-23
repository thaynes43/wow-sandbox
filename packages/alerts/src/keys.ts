import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { generatePushKeys, type PushKeys } from "./encrypt.js";

// The site's own key pair (ADR-012). It is made once, by the first process that
// needs it, and kept in the database. The private half is encrypted with a key
// derived from AUTH_SECRET, so the other roles, which share the database login
// but not that secret, cannot use it, and neither can a copy of the database.

const LOCK = 7322;

const keyFrom = (secret: string): Buffer => Buffer.from(hkdfSync("sha256", secret, "", "wow-sandbox alerts: private push key", 32));

function seal(secret: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  return Buffer.concat([iv, cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function unseal(secret: string, sealed: string): string | null {
  const bytes = Buffer.from(sealed, "base64url");
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

async function read(db: Pick<Database, "execute">, secret: string): Promise<PushKeys | "none" | "unreadable"> {
  const row = (await db.execute(sql`SELECT public_key, private_key FROM alert_keys`)).rows[0];
  if (!row) return "none";
  const privateKey = unseal(secret, String(row.private_key));
  return privateKey === null ? "unreadable" : { publicKey: String(row.public_key), privateKey };
}

/**
 * The key pair, made if there is none. When AUTH_SECRET was changed the stored
 * one cannot be read any more. Browsers accept messages only from the key they
 * subscribed with, so a new pair also ends every device's alerts.
 */
export async function getPushKeys(db: Database, secret: string): Promise<PushKeys> {
  const known = await read(db, secret);
  if (typeof known === "object") return known;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK})`);
    const now = await read(tx, secret);
    if (typeof now === "object") return now;
    const keys = generatePushKeys();
    if (now === "unreadable") {
      await tx.execute(sql`DELETE FROM alert_devices`);
      await tx.execute(sql`DELETE FROM alert_keys`);
    }
    await tx.execute(sql`INSERT INTO alert_keys (public_key, private_key) VALUES (${keys.publicKey}, ${seal(secret, keys.privateKey)})`);
    return keys;
  });
}

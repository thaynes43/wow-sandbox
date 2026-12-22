"use server";

import { redirect } from "next/navigation";
import { db } from "@wow/db";
import { denyConsent, grantConsent, OAuthError } from "@wow/oauth";
import { requireViewer } from "@/lib/session";

// Approve or deny an MCP client's request. The user comes from the session,
// and the transaction must belong to that user (checked in @wow/oauth).

async function decide(formData: FormData, approve: boolean): Promise<never> {
  const txn = String(formData.get("txn") ?? "");
  const viewer = await requireViewer(`/oauth/consent?txn=${encodeURIComponent(txn)}`);
  let target: string;
  try {
    target = (approve ? await grantConsent(db, txn, viewer.userId) : await denyConsent(db, txn, viewer.userId)).redirectUrl;
  } catch (error) {
    if (error instanceof OAuthError) redirect(`/oauth/consent?txn=${encodeURIComponent(txn)}&expired=1`);
    throw error;
  }
  redirect(target);
}

export async function approveConsent(formData: FormData): Promise<void> {
  await decide(formData, true);
}

export async function denyConsentAction(formData: FormData): Promise<void> {
  await decide(formData, false);
}

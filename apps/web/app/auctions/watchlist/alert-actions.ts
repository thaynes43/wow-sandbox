"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { DAILY_LIMIT_MAX, deviceLabel, DEVICES_MAX, parseMinute, removeDevice, saveDevice, saveSettings, type TestResult } from "@wow/alerts";
import { db } from "@wow/db";
import { sendTestAlert } from "@/alerts";
import { requireViewer } from "@/lib/session";

// Alerts on the viewer's own devices. Whose they are comes from the session;
// what a browser sends about itself is checked before it is stored.

const PATH = "/auctions/watchlist";

export interface TurnedOn {
  id: string | null;
  error: string | null;
}

export async function turnOnAlerts(input: { endpoint: string; p256dh: string; auth: string; timeZone: string }): Promise<TurnedOn> {
  const viewer = await requireViewer(PATH);
  const { endpoint, p256dh, auth, timeZone } = input ?? {};
  const result = await saveDevice(db, {
    userId: viewer.userId,
    subscription: { endpoint, p256dh, auth },
    label: deviceLabel((await headers()).get("user-agent")),
    timeZone,
  });
  if (result.status === "full") return { id: null, error: `Alerts are on for ${DEVICES_MAX} devices already. Turn one off first.` };
  if (result.status !== "saved") return { id: null, error: "This browser's push service is not one the site knows." };
  revalidatePath(PATH);
  return { id: result.id, error: null };
}

export async function turnOffAlerts(id: string): Promise<void> {
  const viewer = await requireViewer(PATH);
  if (typeof id === "string") await removeDevice(db, { userId: viewer.userId, id });
  revalidatePath(PATH);
}

const TEST_ANSWERS: Record<TestResult, string> = {
  sent: "Test alert sent.",
  too_soon: "Wait ten seconds between tests.",
  not_yours: "Alerts are off for this device.",
  gone: "This device no longer takes alerts. Turn them on again there.",
  failed: "The push service did not take it. Try again in a minute.",
};

/** A message to one of the viewer's devices, now. Answers with what to tell them. */
export async function testAlert(id: string): Promise<string> {
  const viewer = await requireViewer(PATH);
  const result = await sendTestAlert({
    userId: viewer.userId,
    id: typeof id === "string" ? id : "",
    content: { title: "Alerts are on", body: "You hear from here when something you watch can be bought.", url: PATH },
  });
  if (result === "gone" || result === "not_yours") revalidatePath(PATH);
  return TEST_ANSWERS[result];
}

export interface SavedSettings {
  message: string | null;
  failed: boolean;
}

export async function saveAlertSettings(_before: SavedSettings, form: FormData): Promise<SavedSettings> {
  const viewer = await requireViewer(PATH);
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const dailyLimit = /^\d{1,2}$/.test(text("limit").trim()) ? Number(text("limit")) : NaN;
  const saved = await saveSettings(db, viewer.userId, {
    timeZone: text("zone"),
    quietFrom: parseMinute(text("from")) ?? NaN,
    quietTo: parseMinute(text("to")) ?? NaN,
    dailyLimit,
  });
  if (!saved) return { message: `Write times like 23:00 and a number from 1 to ${DAILY_LIMIT_MAX}.`, failed: true };
  revalidatePath(PATH);
  return { message: "Saved.", failed: false };
}

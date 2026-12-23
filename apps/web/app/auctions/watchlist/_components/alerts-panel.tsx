"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { DAILY_LIMIT_MAX, minuteText, type AlertSettings } from "@wow/alerts/times";
import { findThisDevice, pushSupport, subscribe, unsubscribe, type Support } from "@/lib/push-device";
import { saveAlertSettings, testAlert, turnOffAlerts, turnOnAlerts } from "../alert-actions";

export interface PanelDevice {
  id: string;
  label: string;
  /** "since Dec 22, 2026 · last alert 2 h ago" */
  about: string;
  fingerprint: string;
}

const button = "rounded-md border border-line px-2.5 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-60";
const field = "rounded-md border border-line bg-surface px-2.5 py-1.5 text-base text-fg sm:text-sm";

const LIMITS: Record<Exclude<Support, "ready">, string> = {
  home_screen_first: "On an iPhone, alerts need this site on the Home Screen: tap Share, then Add to Home Screen.",
  blocked: "Alerts are blocked for this site in this device's settings.",
  none: "This browser can't show alerts.",
};

/** Alerts for this device and the person's others. What this browser can do is only known in the browser, so it settles after the page shows. */
export function AlertsPanel({ devices, settings, publicKey, notYet }: { devices: PanelDevice[]; settings: AlertSettings; publicKey: string; notYet: string | null }) {
  const [support, setSupport] = useState<Support | null>(null);
  /** This browser's fingerprint while alerts are on for it. */
  const [here, setHere] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const known = devices.map((device) => device.fingerprint).join(" ");

  useEffect(() => {
    let gone = false;
    void (async () => {
      const can = pushSupport();
      const own = can === "none" || can === "home_screen_first" ? null : await findThisDevice(known.split(" ")).catch(() => null);
      if (gone) return;
      setSupport(can);
      setHere(own);
    })();
    return () => {
      gone = true;
    };
    // Once: later changes come from the buttons below, which know what they did.
  }, []);

  async function act(what: () => Promise<string | null>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await what());
    } catch {
      setMessage("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const turnOn = () =>
    act(async () => {
      const subscription = await subscribe(publicKey);
      if (!subscription) {
        setSupport(pushSupport());
        return "This device didn't allow alerts.";
      }
      const { fingerprint, ...keys } = subscription;
      const { id, error } = await turnOnAlerts({ ...keys, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (!id) {
        await unsubscribe();
        return error;
      }
      setHere(fingerprint);
      // So that they see it work at once.
      return testAlert(id);
    });

  const turnOff = (device: PanelDevice) =>
    act(async () => {
      await turnOffAlerts(device.id);
      if (device.fingerprint === here) {
        await unsubscribe();
        setHere(null);
      }
      return null;
    });

  const onHere = here !== null && devices.some((device) => device.fingerprint === here);
  const ordered = [...devices].sort((a, b) => Number(b.fingerprint === here) - Number(a.fingerprint === here));

  return (
    <section aria-labelledby="alerts" className="space-y-3 rounded-lg border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="alerts" className="text-base font-medium">
          Alerts
        </h2>
        {support === "ready" && !onHere ? (
          <button type="button" onClick={() => void turnOn()} disabled={busy} className={`${button} inline-flex items-center gap-1.5`}>
            <Bell />
            Turn on for this device
          </button>
        ) : null}
        {support !== null && support !== "ready" ? <p className="text-sm text-fg-2">{LIMITS[support]}</p> : null}
        <p role="status" className="text-sm text-fg-2 empty:hidden">
          {message}
        </p>
      </div>
      {ordered.length > 0 ? (
        <ul className="divide-y divide-line border-y border-line text-sm">
          {ordered.map((device) => (
            <li key={device.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2">
              <span className="min-w-0">
                {device.label}
                {device.fingerprint === here ? <span className="text-fg-2"> (this device)</span> : null}
                <span className="block text-xs text-fg-3">{device.about}</span>
              </span>
              <span className="flex gap-2">
                <button type="button" onClick={() => void act(() => testAlert(device.id))} disabled={busy} aria-label={`Send a test alert to ${device.label}`} className={button}>
                  Test
                </button>
                <button type="button" onClick={() => void turnOff(device)} disabled={busy} aria-label={`Turn off alerts for ${device.label}`} className={button}>
                  Turn off
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {devices.length > 0 ? <SettingsForm settings={settings} /> : null}
      {devices.length > 0 && notYet ? <p className="text-xs text-fg-3">{notYet}</p> : null}
    </section>
  );
}

function SettingsForm({ settings }: { settings: AlertSettings }) {
  const id = useId();
  const [state, save, saving] = useActionState(saveAlertSettings, { message: null, failed: false });
  const [zone, setZone] = useState(settings.timeZone);
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => setHere(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  const place = (name: string) => name.split("/").at(-1)!.replaceAll("_", " ");

  return (
    <form action={save} className="flex flex-wrap items-end gap-x-4 gap-y-3 text-sm">
      <input type="hidden" name="zone" value={zone} />
      <fieldset>
        <legend className="mb-1 text-xs text-fg-3">Quiet hours, {place(zone)} time</legend>
        <span className="flex items-center gap-2">
          <input type="time" name="from" required aria-label="Quiet from" defaultValue={minuteText(settings.quietFrom)} className={field} />
          <span className="text-fg-2">to</span>
          <input type="time" name="to" required aria-label="Quiet until" defaultValue={minuteText(settings.quietTo)} className={field} />
        </span>
      </fieldset>
      <div>
        <label htmlFor={id} className="mb-1 block text-xs text-fg-3">
          A day, at most
        </label>
        <input id={id} type="number" name="limit" required min={1} max={DAILY_LIMIT_MAX} defaultValue={settings.dailyLimit} className={`${field} w-20`} />
      </div>
      <button type="submit" disabled={saving} className={button}>
        Save
      </button>
      {here && here !== zone ? (
        <button type="button" onClick={() => setZone(here)} className={button}>
          Use {place(here)} time
        </button>
      ) : null}
      {state.message ? (
        <p role={state.failed ? "alert" : "status"} className={state.failed ? "text-danger" : "text-fg-2"}>
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

function Bell() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round">
      <path d="M8 1.75a4 4 0 0 0-4 4v2.500L2.750 11.500h10.500L12 8.250v-2.500a4 4 0 0 0-4-4ZM6.500 13.750a1.600 1.600 0 0 0 3 0" />
    </svg>
  );
}

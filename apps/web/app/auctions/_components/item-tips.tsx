"use client";

import { usePathname } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ItemDetailsResult } from "@wow/auctions";
import { placeCard } from "../_lib/place";
import { ItemCard } from "./item-card";

// The floating item card. One of these sits in a section's layout and listens
// for the marks of item-tip.tsx anywhere on the page; details are fetched when
// a card is first wanted, so pages stay as small as they were.
//
// Pointing at a name or tabbing to its link shows the card as a tooltip.
// Pressing a mark made for it opens the card as a small dialog and moves focus
// in, which is what a phone and a screen reader use. Escape closes both.

type By = "hover" | "focus" | "press";
interface Tip {
  id: number;
  bonus: boolean;
  /** The marked element. */
  mark: HTMLElement;
  by: By;
}
type Answer = ItemDetailsResult | { status: "failed" };

const HOVER_DELAY_MS = 120;
/** Long enough to cross the gap between the name and the card. */
const LEAVE_DELAY_MS = 200;

const known = new Map<number, ItemDetailsResult>();

async function load(id: number): Promise<Answer> {
  const seen = known.get(id);
  if (seen) return seen;
  try {
    const res = await fetch(`/auctions/items/${id}/details`);
    if (!res.ok) return { status: "failed" };
    const answer = (await res.json()) as ItemDetailsResult;
    if (answer.status !== "not_yet") known.set(id, answer);
    return answer;
  } catch {
    return { status: "failed" };
  }
}

/** What the card points at: the element itself, or a tick box's whole row. */
const anchorOf = (mark: HTMLElement): Element => (mark instanceof HTMLInputElement && mark.labels?.[0]) || mark;

export function ItemTips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [answer, setAnswer] = useState<{ id: number; value: Answer } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const close = useRef<() => void>(() => {});
  const cardId = useId();
  const pathname = usePathname();

  useEffect(() => {
    let current: Tip | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointer = { x: -1, y: -1 };
    let returningFocus = false;

    const show = (next: Tip | null) => {
      clearTimeout(timer);
      current = next;
      setTip(next);
    };
    close.current = () => show(null);
    const later = (next: Tip | null, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => show(next), ms);
    };
    const inCard = (target: EventTarget | null) => target instanceof Node && cardRef.current?.contains(target) === true;
    const markAt = (target: EventTarget | null, selector = "[data-tip]") =>
      target instanceof Element ? target.closest<HTMLElement>(selector) : null;
    const tipFor = (mark: HTMLElement, by: By): Tip => ({ id: Number(mark.dataset.tip), bonus: mark.dataset.tipBonus !== undefined, mark, by });
    /** Closes a pressed card and puts focus back where it came from. */
    const goBack = () => {
      const from = current;
      show(null);
      if (from?.by !== "press") return;
      returningFocus = true;
      from.mark.focus({ preventScroll: true });
      returningFocus = false;
    };

    const onPointerOver = (e: PointerEvent) => {
      // A list scrolling under a resting mouse also sends this event; only a mouse that moved counts.
      const moved = e.clientX !== pointer.x || e.clientY !== pointer.y;
      if (e.pointerType === "touch" || !moved || current?.by === "press") return;
      const mark = markAt(e.target);
      if (inCard(e.target) || (mark && mark === current?.mark)) clearTimeout(timer);
      else if (mark) later(tipFor(mark, "hover"), HOVER_DELAY_MS);
      else if (current?.by === "hover") later(null, LEAVE_DELAY_MS);
      else clearTimeout(timer);
    };
    const onPointerMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
    };
    const onPointerDown = (e: PointerEvent) => {
      if (current?.by === "press" && !inCard(e.target) && !markAt(e.target, "[data-tip-open]")) show(null);
    };
    const onClick = (e: MouseEvent) => {
      const mark = markAt(e.target, "[data-tip-open]");
      if (mark) show(current?.by === "press" && current.mark === mark ? null : tipFor(mark, "press"));
      else if (!inCard(e.target)) show(null);
    };
    const onFocusIn = (e: FocusEvent) => {
      if (returningFocus || inCard(e.target)) return;
      const mark = markAt(e.target);
      if (mark && mark === e.target && mark.matches(":focus-visible")) show(tipFor(mark, "focus"));
      else if (current && current.by !== "hover") show(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        goBack();
      } else if (e.key === "Tab" && inCard(document.activeElement)) {
        const links = [...cardRef.current!.querySelectorAll("a")];
        const more = e.shiftKey ? links.indexOf(document.activeElement as HTMLAnchorElement) > 0 : links.length > 0 && document.activeElement !== links.at(-1);
        // Leaving the card: go on from the mark, not from the end of the page where the card sits.
        if (!more) goBack();
      }
    };
    const onScroll = (e: Event) => {
      if (current?.by === "hover" && !inCard(e.target)) show(null);
    };

    const listeners = [
      ["pointerover", onPointerOver],
      ["pointermove", onPointerMove],
      ["pointerdown", onPointerDown],
      ["click", onClick],
      ["focusin", onFocusIn],
      ["keydown", onKeyDown],
      ["scroll", onScroll],
    ] as [string, EventListener][];
    for (const [type, listener] of listeners) document.addEventListener(type, listener, { capture: true, passive: type !== "keydown" });
    return () => {
      clearTimeout(timer);
      for (const [type, listener] of listeners) document.removeEventListener(type, listener, { capture: true });
    };
  }, []);

  useEffect(() => close.current(), [pathname]);

  const id = tip?.id;
  useEffect(() => {
    if (id === undefined) return;
    let stale = false;
    void load(id).then((value) => {
      if (!stale) setAnswer({ id, value });
    });
    return () => {
      stale = true;
    };
  }, [id]);

  // Keep the card beside its name, and close it when the name goes out of sight.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!tip || !card) return;
    const { mark, by } = tip;
    const place = () => {
      const view = { width: document.documentElement.clientWidth, height: window.innerHeight };
      const { left, top } = placeCard(anchorOf(mark).getBoundingClientRect(), { width: card.offsetWidth, height: card.offsetHeight }, view);
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(card);
    const seen = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) close.current();
    });
    seen.observe(mark);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    if (by === "press") card.focus({ preventScroll: true });
    return () => {
      resized.disconnect();
      seen.disconnect();
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [tip]);

  const value = tip && answer?.id === tip.id ? answer.value : null;
  // The description waits for its text, so a screen reader does not read "Loading".
  useEffect(() => {
    if (!tip || tip.by === "press" || !value) return;
    tip.mark.setAttribute("aria-describedby", cardId);
    return () => tip.mark.removeAttribute("aria-describedby");
  }, [tip, value, cardId]);

  if (!tip) return null;
  return (
    <div
      ref={cardRef}
      id={cardId}
      role={tip.by === "press" ? "dialog" : "tooltip"}
      aria-label={tip.by === "press" ? "Item details" : undefined}
      tabIndex={-1}
      className="item-card fixed left-0 top-0 z-50 max-h-[calc(100dvh-1rem)] w-max max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain p-3 text-sm shadow-lg outline-none"
    >
      {value === null ? (
        <p className="text-fg-2">Loading…</p>
      ) : value.status === "failed" ? (
        <p className="text-fg-2">The details did not load.</p>
      ) : (
        <ItemCard id={tip.id} result={value} bonus={tip.bonus} />
      )}
    </div>
  );
}

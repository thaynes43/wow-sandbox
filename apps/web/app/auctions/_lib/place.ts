// Where an item's card goes: beside the name, so the names below it stay free
// to point at; under or over it where there is no room beside, and always on a
// phone, where beside would cover the row it is about.
// Always wholly inside the window.

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Size {
  width: number;
  height: number;
}

const GAP = 8;
const EDGE = 8;
const PHONE = 640;

export function placeCard(anchor: Box, card: Size, view: Size): { left: number; top: number } {
  const inside = (at: number, size: number, room: number) => Math.max(EDGE, Math.min(at, room - EDGE - size));
  const top = inside(anchor.top, card.height, view.height);
  if (view.width >= PHONE) {
    if (anchor.right + GAP + card.width <= view.width - EDGE) return { left: anchor.right + GAP, top };
    if (anchor.left - GAP - card.width >= EDGE) return { left: anchor.left - GAP - card.width, top };
  }

  const left = inside(anchor.left, card.width, view.width);
  const below = view.height - anchor.bottom;
  const fitsBelow = GAP + card.height + EDGE <= below;
  const under = fitsBelow || below >= anchor.top;
  return { left, top: inside(under ? anchor.bottom + GAP : anchor.top - GAP - card.height, card.height, view.height) };
}

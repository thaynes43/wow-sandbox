import type { ReactNode } from "react";
import { ItemTips } from "./_components/item-tips";

export default function AuctionsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ItemTips />
    </>
  );
}

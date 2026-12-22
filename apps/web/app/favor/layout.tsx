import type { ReactNode } from "react";
import { ItemTips } from "../auctions/_components/item-tips";

export default function FavorLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ItemTips />
    </>
  );
}

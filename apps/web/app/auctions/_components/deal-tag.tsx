import Link from "next/link";
import { DEAL_RULE, type StoredDeal } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { Money } from "./money";

/** A quiet mark that an item is among the deals. */
export function DealTag({ href }: { href?: string }) {
  const className = "mx-1.5 inline-block rounded border border-line px-1.5 text-xs text-(--fall) first:ml-0";
  return href ? (
    <Link href={href} className={`${className} no-underline hover:underline`}>
      Deal
    </Link>
  ) : (
    <span className={className}>Deal</span>
  );
}

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** What a deal is measured against and how much history that rests on, in one line. */
export function DealReason({ deal }: { deal: StoredDeal }) {
  const vendor =
    deal.vendorPays !== null && deal.kind !== "vendor" ? (
      <>
        {" "}
        · a vendor pays <Money copper={deal.vendorPays} pad={false} />
      </>
    ) : null;
  if (deal.kind === "vendor") {
    return (
      <>
        A vendor pays <Money copper={deal.worth} pad={false} />
      </>
    );
  }
  if (deal.kind === "usual") {
    return (
      <>
        Usually <Money copper={deal.usual} pad={false} /> over {days(deal.days)}
        {vendor}
      </>
    );
  }
  return (
    <>
      Others ask <Money copper={deal.worth} pad={false} /> or more · {deal.days === 0 ? "no price history yet" : `${days(deal.days)} of prices, ${DEAL_RULE.minDays} needed`}
      {vendor}
    </>
  );
}

/** "3 for 6g 30s". */
export function LotCost({ units, cost }: { units: number; cost: number }) {
  return (
    <>
      <span className="num">{formatCount(units)}</span> for <Money copper={cost} pad={false} />
    </>
  );
}

/** What a lot leaves, always with its sign. */
export function Gain({ copper }: { copper: number }) {
  return (
    <span className="whitespace-nowrap">
      <span aria-hidden>+</span>
      <Money copper={copper} pad={false} />
    </span>
  );
}

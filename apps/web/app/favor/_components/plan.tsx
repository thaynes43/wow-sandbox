import type { ReactNode } from "react";
import { CAMPS, PLAN_LIMITS, SIMPLE_RULE, type Faction, type FavorPlan, type Npc, type PlanPurchase, type PlanView } from "@wow/favor";
import { formatCount } from "@/lib/format";
import { BlizzardSource, SampleBadge, ScanAge } from "../../auctions/_components/badges";
import { ItemName } from "../../auctions/_components/item-name";
import { ItemTip, tip, TipButton } from "../../auctions/_components/item-tip";
import { Money } from "../../auctions/_components/money";
import { Unconfirmed } from "./unconfirmed";

// The plan as a list to follow in the game: buy, fill, hand in, spend. The tick
// boxes are for the reader only and keep nothing.

const card = "rounded-lg border border-line bg-surface";
const row = "flex cursor-pointer items-start gap-3 px-4 py-2.5 text-sm hover:bg-surface-2 has-[:checked]:opacity-50";

const place = (npc: Npc) => `${npc.at[0].toFixed(1)}, ${npc.at[1].toFixed(1)}`;
const crates = (n: number) => `${formatCount(n)} ${n === 1 ? "crate" : "crates"}`;

export function Plan({ result, faction, marketLabel }: { result: FavorPlan; faction: Faction; marketLabel: string }) {
  const { status, plan } = result;
  if (status === "nothing_chosen") return <p className="text-sm text-fg-2">Choose rewards to see what to buy.</p>;
  if (status === "too_much") {
    return <p className="text-sm text-fg-2">That is more than {formatCount(PLAN_LIMITS.favor)} favor to earn. Choose less.</p>;
  }

  return (
    <section aria-labelledby="plan" className="space-y-4">
      <h2 id="plan" className="sr-only">
        Plan
      </h2>
      {status === "covered" ? <Notice>You have enough favor for this.</Notice> : null}
      {status === "no_prices" ? <Notice>No auction prices for crates in {marketLabel} yet.</Notice> : null}
      {status === "short" ? (
        <Notice>
          {result.moreMayBeListed ? "The cheapest listings cover only" : "The auction house only has enough for"} {formatCount(result.favorReachable)} of{" "}
          {formatCount(result.favorToEarn)} favor.{result.moreMayBeListed ? " There may be dearer ones we did not read." : ""}
        </Notice>
      ) : null}

      {plan ? <Summary result={result} plan={plan} /> : null}
      <ol className="space-y-4">
        {plan ? <CrateSteps plan={plan} faction={faction} /> : null}
        {result.rewards.length > 0 ? <Spend result={result} faction={faction} number={plan ? 4 : null} /> : null}
      </ol>
      {result.cheapest ? <Cheapest result={result} plan={result.cheapest} /> : null}
    </section>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-note-line bg-note px-4 py-3 text-sm text-note-fg">{children}</p>;
}

function Summary({ result, plan }: { result: FavorPlan; plan: PlanView }) {
  const favor = plan.favorFromCrates + plan.favorFromFirstCrates;
  return (
    <div className={`${card} p-4`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-2xl font-semibold tracking-tight">
          <Money copper={plan.cost} pad={false} />
        </span>
        <span className="text-sm text-fg-2">
          {crates(plan.crateCount)} for {formatCount(favor)} favor
          {plan.favorLeft > 0 ? `, ${formatCount(plan.favorLeft)} left over` : ""}
          {plan.days ? `, ${plan.days} ${plan.days === 1 ? "day" : "days"}` : ""}
        </span>
      </div>
      <p className="mt-1.5 text-xs text-fg-3">
        {SIMPLE_RULE}
        {result.extraCost > 0 ? (
          <>
            {" "}
            This one costs <Money copper={result.extraCost} pad={false} /> more.
          </>
        ) : null}
      </p>
      <PriceNote result={result} oldest={plan.oldestPrice} />
      <LeftOut names={result.notListed.map((c) => c.name.replace("Waylaid Crate: ", ""))} />
      <UnconfirmedFavor names={plan.crates.filter((c) => !c.favorConfirmed).map((c) => c.name.replace("Waylaid Crate: ", ""))} />
    </div>
  );
}

function PriceNote({ result, oldest }: { result: FavorPlan; oldest: Date | null }) {
  if (!oldest) return null;
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-3">
      <span>
        Asking prices from <ScanAge at={oldest} prefix="" />. They can be gone when you get there.
      </span>
      {result.priceSources.includes("blizzard") ? <BlizzardSource /> : null}
      {result.priceSources.includes("seed") ? <SampleBadge /> : null}
    </p>
  );
}

function UnconfirmedFavor({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <p className="mt-3 rounded-md border border-note-line bg-note px-3 py-2 text-sm text-note-fg">
      Favor for {names.join(", ")} is unconfirmed. Hand in one before you buy the rest.
    </p>
  );
}

const LEFT_OUT_SHOWN = 6;

/** Crates that did not take part because they, or all that fills them, have no price. */
function LeftOut({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  const more = names.length - LEFT_OUT_SHOWN;
  return (
    <p className="mt-1.5 text-xs text-fg-3">
      Left out, nobody lists them or what fills them: {names.slice(0, LEFT_OUT_SHOWN).join(", ")}
      {more > 0 ? ` and ${more} more` : ""}.
    </p>
  );
}

function StepCard({ number, title, aside, children }: { number: number | null; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <li className={card}>
      <h3 className="flex flex-wrap items-baseline gap-x-2 px-4 py-3 text-base font-medium">
        {number ? <span className="num text-fg-3">{number}</span> : null}
        {title}
        {aside}
      </h3>
      <ul className="divide-y divide-line border-t border-line">{children}</ul>
    </li>
  );
}

function Place({ children }: { children: ReactNode }) {
  return <span className="w-full text-sm font-normal text-fg-2 sm:ml-auto sm:w-auto">{children}</span>;
}

/** A row to tick off. `item` is what its card is about. */
function Row({ item, children }: { item?: { itemId: number; name: string }; children: ReactNode }) {
  return (
    <li className="relative">
      <label className={`${row} ${item ? "any-pointer-coarse:pr-11" : ""}`}>
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-(--button)" {...(item ? tip(item.itemId) : {})} />
        {children}
      </label>
      {item ? <TipButton id={item.itemId} name={item.name} className="absolute right-2 top-1" /> : null}
    </li>
  );
}

function UnitPrice({ purchase: p }: { purchase: PlanPurchase }) {
  if (p.unitFrom === null || p.unitTo === null || p.bought === 1) return null;
  return (
    <span className="block text-xs text-fg-3">
      <Money copper={p.unitFrom} pad={false} />
      {p.unitTo !== p.unitFrom ? (
        <>
          {" to "}
          <Money copper={p.unitTo} pad={false} />
        </>
      ) : null}{" "}
      each
    </span>
  );
}

function CrateSteps({ plan, faction }: { plan: PlanView; faction: Faction }) {
  const camp = CAMPS[faction];
  const buy = plan.purchases.filter((p) => p.bought > 0);
  return (
    <>
      <StepCard number={1} title={buy.length > 0 ? "Buy at the auction house" : "Nothing to buy"} aside={buy.length > 0 ? <Money copper={plan.cost} pad={false} className="ml-auto text-sm font-normal text-fg-2" /> : null}>
        {plan.purchases.map((p) => (
          <Row key={`${p.itemId}:${p.needed}:${p.owned}`} item={p}>
            <span className="min-w-0 flex-1">
              <span className="num font-medium">{formatCount(p.bought > 0 ? p.bought : p.owned)}</span> <ItemName name={p.name} quality={p.quality} tip={p.itemId} className="font-medium" />
              {p.owned > 0 ? <span className="block text-xs text-fg-3">{p.bought > 0 ? `plus ${formatCount(p.owned)} you have` : "you have these"}</span> : null}
            </span>
            {p.bought > 0 ? (
              <span className="shrink-0 text-right">
                <Money copper={p.cost} />
                <UnitPrice purchase={p} />
              </span>
            ) : null}
          </Row>
        ))}
      </StepCard>

      <StepCard number={2} title="Fill the crates">
        {plan.crates.flatMap((c) =>
          c.fills.map((f) => (
            <Row key={`${c.itemId}:${f.itemId}:${f.crates}`} item={c}>
              <span className="min-w-0 flex-1">
                <span className="num font-medium">{formatCount(f.crates)}</span> <ItemName name={c.name} quality={c.quality} tip={c.itemId} className="font-medium" />
                <span className="block text-fg-2">
                  {f.crates === 1 ? "with" : "each with"} <span className="num">{f.perCrate}</span> <ItemName name={f.name} quality={f.quality} tip={f.itemId} />
                </span>
              </span>
            </Row>
          )),
        )}
      </StepCard>

      <StepCard number={3} title={`Hand them in to ${camp.handIn.name}`} aside={<Place>{`${camp.place}, ${camp.zone} (${place(camp.handIn)})`}</Place>}>
        {plan.handIn.map((h) => (
          <Row key={`${h.itemId}:${h.count}`} item={h}>
            <span className="min-w-0 flex-1">
              <span className="num font-medium">{formatCount(h.count)}</span> <ItemName name={h.count === 1 ? h.name : `${h.name}s`} quality={h.quality} tip={h.itemId} className="font-medium" />
              {h.favorConfirmed ? null : (
                <>
                  {" "}
                  <Unconfirmed title="Our sources do not settle this amount yet." />
                </>
              )}
            </span>
            <span className="num shrink-0 text-fg-2">{formatCount(h.favor)} favor</span>
          </Row>
        ))}
        {plan.favorFromFirstCrates > 0 ? (
          <Row>
            <span className="min-w-0 flex-1">
              Quests from your first crates: Shipping Label{plan.favorFromFirstCrates > 50 ? " and You're Hired!" : ""}
            </span>
            <span className="num shrink-0 text-fg-2">{formatCount(plan.favorFromFirstCrates)} favor</span>
          </Row>
        ) : null}
      </StepCard>
    </>
  );
}

function Spend({ result, faction, number }: { result: FavorPlan; faction: Faction; number: number | null }) {
  const camp = CAMPS[faction];
  return (
    <StepCard number={number} title="Spend the favor" aside={<Place>{`${camp.place}, ${camp.zone}`}</Place>}>
      {result.rewards.map(({ reward, name, itemId, quantity, favor, vendor, onAuctionHouse }) => (
        <Row key={`${itemId}:${quantity}`} item={{ itemId, name }}>
          <span className="min-w-0 flex-1">
            {quantity > 1 ? <span className="num font-medium">{quantity} </span> : null}
            <ItemName name={name} quality={reward.quality} tip={itemId} className="font-medium" />
            {reward.status === "unconfirmed" ? (
              <>
                {" "}
                <Unconfirmed />
              </>
            ) : null}
            <span className="block text-xs text-fg-3">
              {vendor.name} ({place(vendor)})
              {reward.standing ? ` · needs ${reward.standing}` : ""}
              {reward.skill ? ` · needs skill ${reward.skill}` : ""}
            </span>
            {reward.note ? <span className="block text-xs text-fg-3">{reward.note}</span> : null}
            {onAuctionHouse ? (
              <span className="block text-xs text-fg-2">
                Also on the auction house for <Money copper={onAuctionHouse.cost} pad={false} />
              </span>
            ) : null}
          </span>
          <span className="num shrink-0 text-right text-fg-2">
            {formatCount(favor)} favor
            {reward.copper ? (
              <span className="block text-xs">
                + <Money copper={reward.copper * quantity} pad={false} />
              </span>
            ) : null}
          </span>
        </Row>
      ))}
    </StepCard>
  );
}

function Cheapest({ result, plan }: { result: FavorPlan; plan: PlanView }) {
  return (
    <details className={card}>
      <summary className="cursor-pointer rounded-lg px-4 py-3 text-sm hover:bg-surface-2">
        <span className="font-medium">Cheapest plan:</span> <Money copper={plan.cost} pad={false} />, saves <Money copper={result.extraCost} pad={false} /> with{" "}
        {plan.crates.length === 1 ? "one kind" : `${plan.crates.length} kinds`} of crate
      </summary>
      <div className="grid gap-x-6 border-t border-line px-4 py-3 text-sm sm:grid-cols-2">
        <div>
          <h4 className="text-xs text-fg-3">Buy</h4>
          <ul className="mt-1 space-y-1">
            {plan.purchases
              .filter((p) => p.bought > 0)
              .map((p) => (
                <li key={p.itemId} className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0">
                    <span className="num">{formatCount(p.bought)}</span> <ItemTip id={p.itemId} name={p.name} quality={p.quality} />
                  </span>
                  <Money copper={p.cost} className="shrink-0" />
                </li>
              ))}
          </ul>
        </div>
        <div className="mt-3 sm:mt-0">
          <h4 className="text-xs text-fg-3">Fill</h4>
          <ul className="mt-1 space-y-1">
            {plan.crates.flatMap((c) =>
              c.fills.map((f) => (
                <li key={`${c.itemId}:${f.itemId}`}>
                  <span className="num">{formatCount(f.crates)}</span> <ItemTip id={c.itemId} name={c.name.replace("Waylaid Crate: ", "")} quality={c.quality} /> with{" "}
                  <span className="num">{f.perCrate}</span> <ItemTip id={f.itemId} name={f.name} quality={f.quality} />
                </li>
              )),
            )}
          </ul>
        </div>
      </div>
    </details>
  );
}

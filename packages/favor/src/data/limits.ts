/**
 * How much one plan may ask for. The page, its form and the MCP tool all use
 * these, so nobody can ask for a search larger than the ones measured.
 */
export const PLAN_LIMITS = {
  rewards: 100,
  rewardQuantity: 99,
  /** Favor still to earn, after what is held. */
  favor: 20_000,
  /** The largest number anyone may enter, for favor wanted or held. */
  amount: 1_000_000,
  owned: 60,
  ownedQuantity: 100_000,
  levelMin: 10,
  levelMax: 60,
} as const;

import { exampleLedger, type FakeCharacter, type FakeItem, type FakeLedger } from "./ledger-file.js";

// Made-up characters for `pnpm dev`, for looking at pages and for tests: what
// real ones will have, and the odd cases. The items, enchants and suffixes are
// the game's, so that they have names; who wears and owns them is invented.

const DAY = 86_400;
const HOUR = 3_600;
const OF_THE_EAGLE = 12718;

const trees = (...points: [string, number][]) => points;
const inOrder = (items: (FakeItem | number)[], from = 1) => Object.fromEntries(items.map((item, i) => [from + i, item]));

/** Trade goods, consumables, recipes, odds and ends, armor and weapons. */
const HOARD = [
  729, 785, 814, 1705, 2296, 2321, 2450, 2589, 2604, 2775, 2842, 2880, 2924, 2932, 3172, 3356, 3358, 3372, 3466, 3576, 3667, 3864, 4236, 4289, 4342, 4375, 4404, 4461, 4589, 5082, 5467, 5468, 5469, 5637, 6261, 6361, 7070, 7081, 7082, 7911, 7971,
  7973, 7974, 8153, 8838, 8846, 9060, 9210, 10939, 10978, 11082, 11291, 12184, 12360, 12800, 12809, 13467, 14048, 14227, 15414, 16000, 16006, 17012, 18240, 19726, 19767, 19768, 20381, 20424, 21024, 1176, 1251, 2287, 2862, 3384, 4265, 4367, 4374, 4419,
  4481, 4542, 4546, 5206, 5350, 5526, 6183, 6811, 6842, 6851, 6887, 8548, 9036, 9206, 9318, 9681, 10646, 12645, 13151, 13930, 13934, 14530, 14542, 15564, 16895, 18662, 19013, 19068, 19301, 19307, 20002, 20065, 20066, 20231, 21023, 21038, 1243, 3678,
  5543, 5721, 6068, 6375, 7362, 8859, 11165, 12240, 13287, 13520, 13522, 14499, 14509, 14627, 16214, 16329, 18650, 19769, 19778, 20547, 20753, 21730, 21731, 1688, 4867, 5121, 5335, 5654, 5741, 5839, 6355, 8589, 8629, 11568, 13325, 17028, 17037, 18241,
  18598, 20460, 21037, 21227, 21562, 21590, 22349, 22356, 22363, 22727, 9662, 11469, 11910, 13866, 14108, 14864, 16415, 16422, 16494, 16544, 16558, 18168, 18447, 19523, 19540, 19579, 19827, 20109, 21690, 22478, 22497, 22699, 22700, 22725, 22758, 9651,
  10508, 11308, 16007, 16345, 16769, 18608, 18830, 18847, 18869, 19101, 19106, 19118, 19166, 19324, 19566, 20648, 22688,
];
/** Trade goods come in stacks; every third thing is bound. */
const hoard = (from: number, to: number): FakeItem[] => HOARD.slice(from, to).map((id, i) => ({ id, count: from + i < 70 ? 1 + ((id * 7) % 20) : 1, bound: (from + i) % 3 === 2 }));

/** Two specs with a lot in common, off-spec pieces in every place, equipment sets, and more than 200 items in the bank. */
function paladin(at: number): FakeCharacter {
  const [helm, helmOff] = [{ id: 272783, enchant: 7614 }, 12640];
  const [chest, chestOff] = [{ id: 272782, enchant: 1127 }, { id: 272739, enchant: 1057 }];
  const [shoulder, cloak, belt, legs, boots] = [227148, { id: 272698, enchant: 122 }, 272779, 272784, { id: 272781, enchant: 911 }];
  const [gloves, glovesBefore] = [{ id: 272780, enchant: 1127 }, { id: 272780, enchant: 930 }];
  const [bracers, bracersOff] = [{ id: 272778, enchant: 441 }, { id: 10377, enchant: 357, bonuses: [OF_THE_EAGLE] }];
  const [signet, emerald, smokingHeart] = [234968, 19065, 11811];
  const [mace, shield, twoHander] = [{ id: 12781, enchant: 1900 }, 274418, { id: 12784, enchant: 1900 }];
  const holy = { 1: helm, 2: 21700, 3: shoulder, 4: 221316, 5: chest, 6: belt, 7: legs, 8: boots, 9: bracers, 10: gloves, 11: signet, 12: emerald, 13: 19957, 14: smokingHeart, 15: cloak, 16: mace, 17: shield, 18: 22402, 19: 22999 };
  return {
    guid: "Player-9999-0A0B0C01",
    name: "Madeup",
    surname: "Example",
    seenAt: at,
    specs: {
      1: { trees: trees(["Holy", 31], ["Protection", 20], ["Retribution", 0]), wornAt: at - 600, worn: holy },
      // Rings and trinkets the other way round, gloves from before they were enchanted anew, a trinket that is gone since.
      2: {
        trees: trees(["Holy", 0], ["Protection", 11], ["Retribution", 40]),
        wornAt: at - 3 * DAY,
        worn: { 1: helmOff, 2: 18404, 3: shoulder, 5: chestOff, 6: belt, 7: legs, 8: boots, 9: bracersOff, 10: glovesBefore, 11: emerald, 12: signet, 13: smokingHeart, 14: 272437, 15: cloak, 16: twoHander, 18: 23203 },
      },
    },
    equipped: { at, items: holy },
    bags: {
      at,
      containers: {
        [-1]: { slots: 12, items: { 1: { id: 13704, bound: true } } },
        0: { slots: 16, items: { 1: { id: 6948, bound: true }, 2: { id: 18404, bound: true }, 3: { id: 13446, count: 5 }, 4: { id: 14047, count: 20 }, 7: { id: 21177, count: 100 } } },
        1: { slots: 14, bag: 14046, items: { 2: { ...bracersOff, bound: true }, 5: { id: 14047, count: 7 } } },
        2: { slots: 16, bag: 14155, items: {} },
      },
    },
    bank: {
      at: at - 2 * DAY,
      containers: {
        6: { slots: 98, items: { 1: { ...twoHander, bound: true }, 2: { id: helmOff, bound: true }, 3: { ...chestOff, bound: true }, ...inOrder(hoard(0, 95), 4) } },
        7: { slots: 98, items: inOrder(hoard(95, 193)) },
        8: { slots: 98, items: { 1: { id: 13446, count: 20 }, 2: { id: 14047, count: 20 }, ...inOrder(hoard(193, HOARD.length), 3) } },
      },
    },
    sets: {
      at,
      list: [
        { id: 0, name: "Tank", items: { 1: helm, 5: chest, 6: belt, 7: legs, 8: boots, 16: mace, 17: shield }, ignored: [4, 13, 14, 19] },
        { id: 1, name: "Fire resistance for the long evenings", items: { 1: helmOff, 5: chestOff, 11: signet, 16: mace, 17: -274418 }, ignored: [4, 19] },
      ],
    },
  };
}

/** A name as long as they get, an off spec that was not played yet, and a bank that is empty. */
function warrior(at: number): FakeCharacter {
  const worn = { 1: 7915, 3: 7913, 5: 7914, 8: 7916, 10: 7917, 16: 7960 };
  return {
    guid: "Player-9999-0A0B0C02",
    name: "Wherewithall",
    surname: "Longerthanthelongest",
    class: "WARRIOR",
    race: "NightElf",
    level: 47,
    seenAt: at,
    specs: { 1: { trees: trees(["Arms", 31], ["Fury", 7], ["Protection", 0]), wornAt: at, worn }, 2: { trees: trees(["Arms", 0], ["Fury", 0], ["Protection", 38]) } },
    equipped: { at, items: worn },
    bags: { at, containers: { 0: { slots: 16, items: { 1: { id: 6948, bound: true }, 2: { id: 4589, count: 3 } } } } },
    bank: { at, containers: { 6: { slots: 24 } } },
  };
}

/** Keeps things for the others and wears next to nothing. */
const banker = (at: number): FakeCharacter => ({
  guid: "Player-9999-0A0B0C03",
  name: "Keepsake",
  surname: null,
  class: "MAGE",
  level: 4,
  specCount: 1,
  seenAt: at,
  specs: { 1: { trees: trees(["Arcane", 0], ["Fire", 0], ["Frost", 0]), wornAt: at, worn: { 16: 7005 } } },
  equipped: { at, items: { 16: 7005 } },
  bags: { at, containers: { 0: { slots: 16, items: inOrder(hoard(0, 14)) } } },
  bank: { at, containers: { 6: { slots: 98, items: inOrder(hoard(20, 60)) } } },
});

/** Just made: the addon has not seen a spec's gear or a bag yet. */
const beginner = (at: number): FakeCharacter => ({ guid: "Player-9999-0A0B0C04", name: "Justmade", surname: "Example", class: "PRIEST", level: 1, seenAt: at, specs: { 1: {}, 2: {} } });

/** One spec, and no bank was ever open on this account. */
const hunter = (at: number): FakeCharacter => {
  const worn = { 0: 2512, 5: 6584, 6: 6581, 7: 6587, 8: 6582, 9: { id: 6583, bonuses: [OF_THE_EAGLE] }, 15: 6585, 16: 3195, 18: 3021 };
  return {
    guid: "Player-9999-0A0B0D01",
    name: "Bankless",
    surname: "Example",
    class: "HUNTER",
    level: 23,
    specCount: 1,
    seenAt: at,
    specs: { 1: { trees: trees(["Beast Mastery", 14], ["Marksmanship", 0], ["Survival", 0]), wornAt: at, worn } },
    equipped: { at, items: worn },
    bags: { at, containers: { 0: { slots: 16, items: { 1: { id: 6948, bound: true } } }, 1: { slots: 6, bag: 2101, items: { 1: { id: 2512, count: 200 }, 2: { id: 2512, count: 140 } } } } },
  };
};

/** What one person might send: `account` with four characters, `newAccount` with one whose bank was never open, and the plain example. `at` is in Unix seconds. */
export const MADE_UP: Record<"account" | "newAccount" | "example", (at: number) => FakeLedger> = {
  account: (at) => ({
    characters: [paladin(at), warrior(at - 5 * HOUR), banker(at - 9 * DAY), beginner(at - 40 * DAY)],
    accountBank: { at: at - 2 * DAY, containers: { 15: { slots: 98, items: { 1: { id: 14047, count: 200 }, 2: { id: 23203, bound: true }, 3: { id: 12359, count: 40 } } }, 16: { slots: 98, items: { 5: { id: 14047, count: 12 } } } } },
  }),
  newAccount: (at) => ({ characters: [hunter(at - DAY)] }),
  example: exampleLedger,
};

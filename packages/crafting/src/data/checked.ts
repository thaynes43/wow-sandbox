// Corrections by hand to what the import finds. AllTheThings gives the skill a
// trainer asks for, but where nobody recorded it, it falls back to the skill at
// which the recipe turns yellow, which can be higher. Checked on 2026-12-22.

/** Skills read from a trainer's window in Forever (recorded by players of the ProfessionsForever addon). */
export const TRAINER_SKILLS: Record<number, number> = {
  12072: 190, // Black Mageweave Headband
  12073: 190, // Black Mageweave Boots
  12074: 190, // Black Mageweave Shoulders
  12077: 195, // Simple Black Dress
  12079: 195, // Red Mageweave Bag
  12088: 200, // Cindercloth Boots
  12092: 205, // Dreamweave Circlet
  18401: 205, // Bolt of Runecloth
  18402: 210, // Runecloth Belt
};

/** AllTheThings gives the yellow skill or more, another list gives less, and nobody recorded the trainer. */
export const UNSURE_SKILLS: ReadonlySet<number> = new Set([
  9954, // Truesilver Gauntlets
  9972, // Ornate Mithril Breastplate
  9974, // Truesilver Breastplate
  9979, // Ornate Mithril Boots
  9980, // Ornate Mithril Helm
  10003, // The Shatterer
  10007, // Phantom Blade
  10011, // Blight
  10015, // Truesilver Champion
  10619, // Dragonscale Gauntlets
  10621, // Wolfshead Helm
  10630, // Gauntlets of the Sea
  10632, // Helm of Fire
  10647, // Feathered Breastplate
  10650, // Dragonscale Breastplate
  12071, // Shadoweave Gloves
  12076, // Shadoweave Shoulders
  12082, // Shadoweave Boots
  23486, // Dimensional Ripper - Everlook
  23489, // Ultrasafe Transporter - Gadgetzan
  24654, // Blue Dragonscale Leggings
  24655, // Green Dragonscale Gauntlets
  26086, // Felcloth Bag
  1244645, // Lesser Discolored Healing Potion
  1244646, // Discolored Healing Potion
  1244647, // Greater Discolored Healing Potion
  1244648, // Superior Discolored Healing Potion
]);

/**
 * Grams in one household measure of common Australian foods that have none of their own in
 * AFCD. The weights are the edible portions printed in Table 9 of the USDA's "Nutritive
 * Value of Foods" (Home and Garden Bulletin 72, 2002, public domain), so a cup is a US cup
 * of 237 ml and a piece is the medium size there. A food takes the first line that fits.
 */
const TABLE = [
  // Bread and baked goods
  [/^Bread, (from white flour(, commercial)?|from wholemeal flour), toasted$/, { slice: 25 }],
  [/^Bread, from wholemeal flour$/, { slice: 28 }],
  [/^Bread, mixed grain$/, { slice: 26 }],
  [/^Bread, mixed grain, toasted$/, { slice: 24 }],
  [/^Bread, banana, (commercial|homemade)$/, { slice: 60 }],
  [/^Bread, flat \(pita or Lebanese\)/, { piece: 60 }],
  [/^Bread roll, (from white flour|from wholemeal flour|mixed grain)$/, { piece: 43 }],
  [/^Muffin, English style, from white flour$/, { piece: 57 }],
  [/^Muffin, English style, from white flour, toasted$/, { piece: 52 }],
  [/^Croissant, plain$/, { piece: 57 }],
  // Cereals, pasta and grains
  [/^Porridge, rolled oats, prepared with water$/, { cup: 234 }],
  [/^Pasta, .*boiled/, { cup: 140 }],
  [/^Couscous, uncooked$/, { cup: 173 }],
  [/^Couscous, boiled/, { cup: 157 }],
  // Fruit
  [/^Apple, .*unpeeled, raw$/, { piece: 138 }],
  [/^Apricot, raw$/, { piece: 35 }],
  [/^Blackberry, raw$/, { cup: 144 }],
  [/^Blueberry, raw$/, { cup: 145 }],
  [/^Grape, .*raw$/, { cup: 160, piece: 5 }],
  [/^Kiwifruit, .*raw$/, { piece: 76 }],
  [/^Lemon, peeled, raw$/, { piece: 58 }],
  [/^Mandarin, peeled, raw$/, { piece: 84 }],
  [/^Mango, peeled, raw$/, { cup: 165, piece: 207 }],
  [/^Melon, honey dew, .*raw$/, { cup: 170 }],
  [/^Melon, rockmelon, peeled, raw$/, { cup: 160 }],
  [/^Melon, watermelon, peeled, raw$/, { cup: 152 }],
  [/^Nectarine, .*raw$/, { piece: 136 }],
  [/^Orange, .*peeled, raw$/, { piece: 131, cup: 180 }],
  [/^(Pawpaw \(papaya\)|Papaya, (red|yellow)), peeled, raw$/, { cup: 140 }],
  [/^Peach, (white|yellow), unpeeled, raw$/, { piece: 98, cup: 170 }],
  [/^Pear, (Packham's triumph|William Bartlett|green skin|brown skin), unpeeled, raw$/, { piece: 166 }],
  [/^Pineapple, peeled, raw$/, { cup: 155 }],
  [/^Plum, unpeeled, raw$/, { piece: 66 }],
  [/^Raspberry, raw$/, { cup: 123 }],
  [/^Strawberry, raw$/, { piece: 18, cup: 166 }],
  // Vegetables
  [/^Asparagus, green, boiled, drained$/, { cup: 180, piece: 15 }],
  [/^Bean, green, fresh, boiled, drained$/, { cup: 125 }],
  [/^Bean, green, frozen, boiled, drained$/, { cup: 135 }],
  [/^Beetroot, (fresh, purple, peeled, boiled|canned in brine), drained$/, { cup: 170 }],
  [/^Broccoli, fresh, raw$/, { cup: 88 }],
  [/^Broccoli, fresh, (boiled, drained|microwaved)$/, { cup: 156 }],
  [/^Brussels sprout, fresh, boiled, drained$/, { cup: 156 }],
  [/^Cabbage, (red|savoy|white), raw$/, { cup: 70 }],
  [/^Cabbage, (red|savoy|white), boiled, drained$/, { cup: 150 }],
  [/^Capsicum, (green|red|yellow), fresh, raw$/, { cup: 149, piece: 119 }],
  [/^Carrot, baby, peeled, fresh, raw$/, { piece: 10 }],
  [/^Carrot, mature, peeled, fresh, raw$/, { piece: 72, cup: 110 }],
  [/^Carrot, mature, peeled, fresh, boiled, drained$/, { cup: 156 }],
  [/^Cauliflower, fresh, raw$/, { cup: 100 }],
  [/^Cauliflower, fresh, boiled, drained$/, { cup: 124 }],
  [/^Celery, fresh, raw$/, { piece: 40, cup: 120 }],
  [/^Cucumber, common, peeled, raw$/, { cup: 119 }],
  [/^Cucumber, (common|telegraph|Lebanese), unpeeled, raw$/, { cup: 104 }],
  [/^Garlic, peeled, fresh, raw$/, { piece: 3 }],
  [/^Leek, fresh, boiled, drained$/, { cup: 104 }],
  [/^Lettuce, (cos|mignonette), raw$/, { cup: 56 }],
  [/^Lettuce, iceberg, raw$/, { cup: 55 }],
  [/^Mushroom, common, (vitamin D enhanced, )?fresh, raw$/, { cup: 70 }],
  [/^Onion, mature, .*raw$/, { piece: 110, cup: 160, slice: 14 }],
  [/^Onion, spring, fresh, raw$/, { piece: 15, cup: 100 }],
  [/^Pea, green, (fresh|frozen), boiled, drained$/, { cup: 160 }],
  // New potatoes are small, so no weight for one.
  [/^Potato, new, peeled, boiled, drained$/, { cup: 156 }],
  [/^Potato, (?!new).*peeled, boiled, drained$/, { piece: 135, cup: 156 }],
  [/^Potato, (?!new).*peeled, baked, no added fat$/, { piece: 156 }],
  [/^Snow pea, fresh, boiled, drained$/, { cup: 160 }],
  [/^Spinach, (baby|Mature English), fresh, raw$/, { cup: 30 }],
  [/^Spinach, Mature English, fresh, boiled, drained$/, { cup: 180 }],
  [/^Sweet potato, orange flesh, peeled, fresh, baked, no added fat$/, { piece: 146 }],
  [/^Sweet potato, orange flesh, peeled, fresh, boiled, drained$/, { piece: 156 }],
  [/^Tomato, cherry, raw$/, { piece: 17 }],
  [/^Tomato, common, raw$/, { piece: 123, slice: 20, cup: 180 }],
  [/^Zucchini, .*raw$/, { cup: 113 }],
  [/^Zucchini, .*boiled, drained$/, { cup: 180 }],
  // Dairy and soy
  // The same as the regular fat milk and natural yoghurt that build-foods.mjs gives a cup.
  [/^Milk, cow, fluid, (regular fat|reduced fat|skim|lactose free)/, { cup: 244, tbsp: 15 }],
  [/^Yoghurt, (flavoured|vanilla flavoured)/, { cup: 245 }],
  [/^Cheese, cottage$/, { cup: 225 }],
  [/^Cheese, cream, plain$/, { tbsp: 15 }],
  [/^Cheese, ricotta$/, { cup: 246 }],
  [/^Soy beverage, /, { cup: 245 }],
  // Eggs, whole: the same large egg as the raw and boiled ones
  [/^Egg, chicken, whole, poached$/, { piece: 50 }],
  // Nuts, seeds and spreads
  [/^Nut, almond, with skin, /, { piece: 1.2 }],
  [/^Nut, cashew, roasted, salted$/, { cup: 130 }],
  [/^Nut, peanut, .*roasted, with oil, /, { cup: 144 }],
  [/^Nut, walnut, raw, unsalted$/, { cup: 120 }],
  [/^Seed, sunflower$/, { cup: 128 }],
  [/^Peanut butter, /, { tbsp: 16 }],
  [/^Dip, hummus \(hommus\), commercial$/, { tbsp: 14 }],
  [/^Margarine spread, .*>65% fat/, { tbsp: 14, tsp: 5 }],
  // Sugars
  [/^Honey$/, { tbsp: 21, cup: 339 }],
  [/^Jam, /, { tbsp: 20 }],
  [/^Sugar, white, granulated or lump$/, { tsp: 4, cup: 200 }],
  [/^Sugar, brown$/, { tbsp: 9, cup: 220 }],
  [/^Syrup, maple, pure$/, { tbsp: 20 }],
];

/**
 * Puts the measures on the Australian foods that have none, and returns how many got some.
 * A line that fits no food stops the build, so a renamed food is noticed.
 */
export function addHouseholdMeasures(foods) {
  const used = new Set();
  let added = 0;
  for (const food of foods) {
    if (!food.id.startsWith("afcd:")) continue;
    const line = TABLE.find(([fits]) => fits.test(food.name));
    if (!line) continue;
    used.add(line);
    if (food.units) continue;
    food.units = { ...line[1] };
    added += 1;
  }
  const unused = TABLE.filter((line) => !used.has(line)).map(([fits]) => String(fits));
  if (unused.length) throw new Error(`Household measures: no food fits ${unused.join(", ")}`);
  return added;
}

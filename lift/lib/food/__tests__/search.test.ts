import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FoodFile } from "../types";
import { searchFoods } from "../search";

const list = (...names: string[]) => names.map((name) => ({ name }));
const find = (names: string[], query: string) => searchFoods(list(...names), query).map((f) => f.name);

const boiled = "Rice, white, boiled or rice cooker, no added salt";

describe("searchFoods", () => {
  it("needs every word, in any order and any case", () => {
    const names = [boiled, "Rice, brown, raw", "Bread, white"];
    expect(find(names, "BOILED rice")).toEqual([boiled]);
    expect(find(names, "white, rice")).toEqual([boiled]);
    expect(find(names, "rice tofu")).toEqual([]);
  });

  it("finds nothing for an empty query", () => {
    expect(find([boiled], "")).toEqual([]);
    expect(find([boiled], " , ")).toEqual([]);
  });

  it("ranks whole words, then start of name, then the cooked form, then shorter names", () => {
    const names = ["Liquorice", "Ricecake, plain", "Flour, rice", boiled, "Rice, brown, raw"];
    expect(find(names, "rice")).toEqual([
      boiled,
      "Rice, brown, raw",
      "Flour, rice",
      "Ricecake, plain",
      "Liquorice",
    ]);
  });

  it("orders equal matches of equal length by name", () => {
    expect(find(["Rice, red", "Rice, fat"], "rice")).toEqual(["Rice, fat", "Rice, red"]);
  });

  it("matches the start of a word while it is being typed", () => {
    expect(find(["Chickpea, canned", "Pea, green"], "chick")).toEqual(["Chickpea, canned"]);
  });

  it("finds singular names from plurals", () => {
    const names = ["Egg, chicken, whole", "Tomato, raw", "Cherry, raw", "Bean, black"];
    expect(find(names, "eggs")).toEqual(["Egg, chicken, whole"]);
    expect(find(names, "tomatoes")).toEqual(["Tomato, raw"]);
    expect(find(names, "cherries")).toEqual(["Cherry, raw"]);
    expect(find(names, "black beans")).toEqual(["Bean, black"]);
  });

  it("ignores accents and apostrophes", () => {
    expect(find(["Jalape\u00f1o, raw"], "jalapeno")).toEqual(["Jalape\u00f1o, raw"]);
    expect(find(["Shepherd's pie"], "shepherds pie")).toEqual(["Shepherd's pie"]);
  });

  it("returns the caller's own objects and leaves the list alone", () => {
    const foods = list("Rice, white", "Rice");
    const found = searchFoods(foods, "rice");
    expect(found[0]).toBe(foods[1]);
    expect(foods.map((f) => f.name)).toEqual(["Rice, white", "Rice"]);
  });

  it("puts cooked before raw for foods eaten cooked, unless raw is typed", () => {
    const names = ["Chicken, breast, raw", "Chicken, breast, baked, no added fat"];
    expect(find(names, "chicken breast")).toEqual([names[1], names[0]]);
    expect(find(names, "cooked chicken breast")).toEqual([names[1], names[0]]);
    expect(find(names, "raw chicken breast")).toEqual([names[0]]);
    // Fruit and vegetables stay as they were.
    expect(find(["Capsicum, red, fried", "Capsicum, red, raw"], "capsicum")[0]).toBe("Capsicum, red, raw");
  });

  it("puts the plain food before dishes, powders and dried forms", () => {
    expect(find(["Egg roll", "Egg, chicken, hard-boiled"], "eggs")[0]).toBe("Egg, chicken, hard-boiled");
    expect(find(["Milk, powder", "Milk, cow, fluid, regular fat"], "milk")[0]).toBe("Milk, cow, fluid, regular fat");
    expect(find(["Milk, powder", "Milk, cow, fluid"], "milk powder")).toEqual(["Milk, powder"]);
    expect(find(["Rice, fried", boiled], "rice")[0]).toBe(boiled);
  });

  it("puts foods with a household measure first among equals", () => {
    const foods = [{ name: "Milk, skim" }, { name: "Milk, regular fat", units: { cup: 244 } }];
    expect(searchFoods(foods, "milk")[0]).toBe(foods[1]);
  });

  it("knows other words for a food", () => {
    const names = ["Yoghurt, natural", "Cereal (Sanitarium Weet Bix)", "Capsicum, red", "Beef, mince"];
    expect(["greek yogurt", "weetbix", "Weet-Bix", "bell peppers", "ground beef"].map((q) => find(names, q)[0])).toEqual([names[0], names[1], names[1], names[2], names[3]]);
  });

  it("forgives a typing mistake only when the word is found nowhere", () => {
    const names = ["Chicken, breast", "Broccoli, raw", "Bean, black"];
    expect(["chiken", "chikcen brest", "brocolli"].map((q) => find(names, q)[0])).toEqual([names[0], names[0], names[1]]);
    expect(find(names, "qwerty")).toEqual([]);
    expect(find(names, "chicken broccoli")).toEqual([]);
  });

  it("finds the usual food in the real database", () => {
    const { foods } = JSON.parse(readFileSync("public/foods.json", "utf8")) as FoodFile;
    const first = (q: string) => searchFoods(foods, q)[0]?.name;
    expect(first("chicken breast")).toContain("baked");
    expect(first("rice")).toMatch(/^Rice, .*boiled/);
    expect(first("flat white")).toMatch(/^Coffee, flat white/);
    expect(first("eggs")).toMatch(/^Egg, chicken, whole, (hard-boiled|poached)$/);
    expect(first("milk")).toBe("Milk, cow, fluid, regular fat (~3.5%)");
    expect(first("skim milk")).toMatch(/^Milk, cow, fluid, skim/);
    expect(first("tofu")).toContain("firm");
    expect(first("greek yoghurt")).toBe("Yoghurt, natural, regular fat (~3%)");
    expect(first("chiken")).toMatch(/^Chicken/);
    expect(first("bread")).toMatch(/^Bread, mixed grain/);
    expect(first("peanut butter")).toMatch(/^Peanut butter/);
  });

  it("finds everyday foods in the real database by the words people type", () => {
    const { foods } = JSON.parse(readFileSync("public/foods.json", "utf8")) as FoodFile;
    const first = (q: string) => searchFoods(foods, q)[0]?.name;
    for (const q of ["donut", "Donuts", "doughnut"]) expect(first(q), q).toMatch(/^Doughnut/);
    for (const q of ["butter cookies", "butter cookie", "butter biscuit", "danish butter cookies"]) expect(first(q), q).toMatch(/^Butter cookie, Danish style/);
    expect(first("sugar cookies")).toBe("Cookie, butter or sugar");
    expect(first("peanut butter cookies")).toBe("Cookie, peanut butter");
    expect(first("biscuit")).toBe("Biscuit, sweet, plain");
    expect(first("fries")).toMatch(/^Potato, french fries/);
    expect(first("ketchup")).toMatch(/^Sauce,.*tomato/);
    expect(first("mac and cheese")).toMatch(/^Macaroni & cheese/);
    for (const q of ["cookies", "brownie", "waffles", "big mac", "cheeseburger", "hot dog", "pretzels", "candy", "granola bar", "milkshake", "hot chocolate", "nuggets", "cheesecake", "margarita"])
      expect(first(q), q).toBeDefined();
  });

  it("puts the Australian food before an American one that fits as well", () => {
    const foods = [
      { id: "usda:1", name: "Bread, nut" },
      { id: "afcd:1", name: "Bread, mixed grain" },
    ];
    expect(searchFoods(foods, "bread").map((f) => f.id)).toEqual(["afcd:1", "usda:1"]);
  });
});

import { describe, expect, it } from "vitest";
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

  it("ranks whole words, then start of name, then shorter names", () => {
    const names = ["Liquorice", "Ricecake, plain", "Flour, rice", boiled, "Rice, brown, raw"];
    expect(find(names, "rice")).toEqual([
      "Rice, brown, raw",
      boiled,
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
});

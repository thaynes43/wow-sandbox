import { describe, expect, it } from "vitest";
import { DEAL_SORT_KEYS, filterCount, NO_FILTERS, pagerNumbers, parseView, viewQuery } from "./browse";

describe("the view in the URL", () => {
  it("reads every filter and writes the same URL back", () => {
    const query =
      "?m=us-normal-alliance&q=night%20cloth&cat=7.9&quality=2,3&minlevel=20&maxlevel=30&minprice=50s&maxprice=5g&minlisted=20&minchange=10&sort=-gap&page=3";
    const params = Object.fromEntries(new URLSearchParams(query));
    const view = parseView(params);
    expect(view).toEqual({
      q: "night cloth",
      category: { classId: 7, subclassId: 9 },
      qualities: [2, 3],
      minLevel: 20,
      maxLevel: 30,
      minPrice: 5_000,
      maxPrice: 50_000,
      minListed: 20,
      minChange: 10,
      kind: null,
      minGain: null,
      maxCost: null,
      sort: { by: "gap", descending: true },
      page: 3,
    });
    expect(viewQuery(view, "us-normal-alliance")).toBe(query);
    expect(filterCount(view)).toBe(6);
  });

  it("reads the deals' own filters and orders, and only on their page", () => {
    const query = "?q=ring&kind=vendor&mingain=5g&maxcost=20g&sort=-gain";
    const params = Object.fromEntries(new URLSearchParams(query));
    const view = parseView(params, DEAL_SORT_KEYS);
    expect(view).toMatchObject({ kind: "vendor", minGain: 50_000, maxCost: 200_000, sort: { by: "gain", descending: true } });
    expect(viewQuery(view)).toBe(query);
    expect(filterCount(view)).toBe(3);
    expect(parseView(params).sort).toBeNull();
    expect(parseView({ sort: "gap", kind: "steal", mingain: "0", maxcost: "much" }, DEAL_SORT_KEYS)).toMatchObject({ sort: null, kind: null, minGain: null, maxCost: null });
  });

  it("is empty for the plain page", () => {
    const view = parseView({});
    expect(view.sort).toBeNull();
    expect(viewQuery(view)).toBe("");
    expect(filterCount(view)).toBe(0);
    expect(viewQuery({ ...parseView({ q: "ore", cat: "0", minchange: "5" }), ...NO_FILTERS })).toBe("?q=ore");
  });

  it("takes what the form sends without script: empty fields and repeated qualities", () => {
    const view = parseView({ q: "", cat: "", quality: ["3", "2", "3"], minlevel: "", maxlevel: "0", minprice: "", maxprice: "2", minlisted: "0", sort: "price" });
    expect(viewQuery(view)).toBe("?quality=2,3&maxlevel=0&maxprice=2g&sort=price");
  });

  it("drops what makes no sense instead of failing", () => {
    const view = parseView({ cat: "seven", quality: "9,x,-1", minlevel: "-4", minprice: "lots", maxprice: ["1g", "2g"], minchange: "1e9", sort: "sideways", page: "0" });
    expect(viewQuery(view)).toBe("");
    expect(parseView({ cat: "none" }).category).toBe("none");
    expect(parseView({ cat: "0" }).category).toEqual({ classId: 0, subclassId: null });
    expect(parseView({ page: "99999" }).page).toBe(1000);
  });
});

describe("the pager", () => {
  it("shows the ends and the neighbours, and no gap for a single page", () => {
    expect(pagerNumbers(1, 1)).toEqual([1]);
    expect(pagerNumbers(1, 9)).toEqual([1, 2, null, 9]);
    expect(pagerNumbers(5, 9)).toEqual([1, null, 4, 5, 6, null, 9]);
    expect(pagerNumbers(4, 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(pagerNumbers(9, 9)).toEqual([1, null, 8, 9]);
  });
});

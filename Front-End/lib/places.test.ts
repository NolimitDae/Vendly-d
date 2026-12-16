import { buildPlaceIndex, indexable, parsePlace, placeLinksFor, priceText, slugify, summarise, type PlaceListing } from "./places";

const listing = (id: string, over: Partial<PlaceListing> = {}): PlaceListing => ({
  id,
  title: `Package ${id}`,
  price: 100,
  price_unit: "hour",
  location: "Smyrna, DE",
  category: { id: "photo", name: "Photography & Video" },
  vendor: { id: "v1", name: "Sam", vendorProfile: { business_name: "XQshots" } },
  ...over,
});

describe("places", () => {
  it("reads the city and state from the ways locations are written", () => {
    expect(parsePlace("Smyrna, DE")).toEqual({ city: "Smyrna", state: "DE" });
    expect(parsePlace("smyrna, de")).toEqual({ city: "Smyrna", state: "DE" });
    expect(parsePlace("Smyrna, Kent County, DE")).toEqual({ city: "Smyrna", state: "DE" });
    expect(parsePlace("527 Red Maple Rd, Smyrna, DE 19977")).toEqual({ city: "Smyrna", state: "DE" });
    expect(parsePlace("Atlanta, Georgia")).toEqual({ city: "Atlanta", state: "GA" });
    expect(parsePlace("Smyrna")).toBeNull();
    expect(parsePlace("London, UK")).toBeNull();
    expect(parsePlace(null)).toBeNull();
  });

  it("makes clean addresses", () => {
    expect(slugify("Photography & Video")).toBe("photography-video");
    expect(slugify("St. Mary's")).toBe("st-mary-s");
  });

  it("groups live packages by city and kind of service, leaving test vendors out", () => {
    const cities = buildPlaceIndex([
      listing("a"),
      listing("b", { price: 350, price_unit: "fixed" }),
      listing("c", { category: { id: "dj", name: "Music & Entertainment" } }),
      listing("d", { location: "Dover, DE" }),
      listing("t", { is_test: true }),
      listing("u", { vendor: { id: "v9", is_test: true } }),
      listing("x", { location: "nowhere" }),
    ]);
    expect(cities.map((c) => [c.label, c.path, c.listings.length])).toEqual([
      ["Smyrna, DE", "/services/de/smyrna", 3],
      ["Dover, DE", "/services/de/dover", 1],
    ]);
    expect(cities[0].categories.map((k) => [k.name, k.path, k.listings.length])).toEqual([
      ["Photography & Video", "/services/de/smyrna/photography-video", 2],
      ["Music & Entertainment", "/services/de/smyrna/music-entertainment", 1],
    ]);
    // only pages with enough packages are offered to search engines
    expect(indexable(cities[0].categories[0].listings)).toBe(true);
    expect(indexable(cities[1].listings)).toBe(false);
  });

  it("writes real numbers about a set of packages", () => {
    const text = summarise([listing("a", { avg_rating: 5 }), listing("b", { price: 350, price_unit: "fixed", vendor: { id: "v2" } })], "photography & video", "Smyrna, DE");
    expect(text).toBe("2 packages for photography & video in Smyrna, DE from 2 vendors. Prices start at $100 / hour and go up to $350. Rated packages average 5.0 out of 5 from customers who booked them.");
    expect(priceText(listing("a", { price: 1500, price_unit: "fixed" }))).toBe("$1,500");
  });

  it("links a package to its city pages", () => {
    expect(placeLinksFor(listing("a"))).toEqual({
      city: { label: "Smyrna, DE", path: "/services/de/smyrna" },
      category: { name: "Photography & Video", path: "/services/de/smyrna/photography-video" },
    });
    expect(placeLinksFor(listing("a", { location: "somewhere" }))).toBeNull();
  });
});

import { AppConfig } from "@/config/app.config";

/**
 * City pages ("Photography & Video in Smyrna, DE"): built from the live packages on Vendly, grouped by the
 * city and state in their location. A page is offered to search engines only once it has at least
 * MIN_LISTINGS live packages; thinner pages are still shown to people but marked noindex.
 */

export const MIN_LISTINGS = 2;

export const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
const STATE_BY_NAME: Record<string, string> = Object.fromEntries(Object.entries(STATES).map(([abbr, name]) => [name.toLowerCase(), abbr]));

export interface PlaceListing {
  id: string;
  title: string;
  description?: string | null;
  price?: number | string | null;
  price_unit?: string | null;
  images?: string[] | null;
  location?: string | null;
  avg_rating?: number | null;
  is_test?: boolean;
  category?: { id: string; name: string } | null;
  vendor?: { id: string; name?: string | null; is_test?: boolean; vendorProfile?: { business_name?: string | null } | null } | null;
}

export interface CategoryGroup {
  id: string;
  name: string;
  slug: string;
  path: string;
  listings: PlaceListing[];
}

export interface CityGroup {
  city: string;
  citySlug: string;
  state: string;
  stateName: string;
  stateSlug: string;
  /** "Smyrna, DE" */
  label: string;
  path: string;
  listings: PlaceListing[];
  categories: CategoryGroup[];
}

/** "Photography & Video" -> "photography-video" */
export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * The city and state of a package's location: "Smyrna, DE", "Smyrna, Kent County, DE", "12 Main St, Smyrna, DE 19977"
 * and "Smyrna, Delaware" all give Smyrna, DE. Null when there's no recognisable US state.
 */
export function parsePlace(location?: string | null): { city: string; state: string } | null {
  const parts = (location ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1].replace(/\s+\d{5}(-\d{4})?$/, "").trim();
  const state = /^[A-Za-z]{2}$/.test(last) && STATES[last.toUpperCase()] ? last.toUpperCase() : STATE_BY_NAME[last.toLowerCase()];
  if (!state) return null;
  // the part just before the state, skipping a county ("Kent County") and street addresses ("12 Main St")
  const before = parts.slice(0, -1).filter((p) => !/county$/i.test(p) && !/^\d/.test(p));
  const city = before[before.length - 1];
  if (!city) return null;
  return { city: titleCase(city), state };
}

export const cityPath = (stateSlug: string, citySlug: string) => `/services/${stateSlug}/${citySlug}`;

/** Live packages grouped by city, then by kind of service, busiest first. Test vendors' packages are left out. */
export function buildPlaceIndex(listings: PlaceListing[]): CityGroup[] {
  const cities = new Map<string, CityGroup>();
  for (const l of listings) {
    if (l.is_test || l.vendor?.is_test) continue;
    const place = parsePlace(l.location);
    if (!place) continue;
    const stateSlug = place.state.toLowerCase();
    const citySlug = slugify(place.city);
    const key = `${stateSlug}/${citySlug}`;
    let city = cities.get(key);
    if (!city) {
      city = {
        city: place.city,
        citySlug,
        state: place.state,
        stateName: STATES[place.state],
        stateSlug,
        label: `${place.city}, ${place.state}`,
        path: cityPath(stateSlug, citySlug),
        listings: [],
        categories: [],
      };
      cities.set(key, city);
    }
    city.listings.push(l);
    if (l.category?.id) {
      let cat = city.categories.find((c) => c.id === l.category!.id);
      if (!cat) {
        const slug = slugify(l.category.name);
        cat = { id: l.category.id, name: l.category.name, slug, path: `${city.path}/${slug}`, listings: [] };
        city.categories.push(cat);
      }
      cat.listings.push(l);
    }
  }
  const all = [...cities.values()];
  for (const c of all) c.categories.sort((a, b) => b.listings.length - a.listings.length || a.name.localeCompare(b.name));
  return all.sort((a, b) => b.listings.length - a.listings.length || a.label.localeCompare(b.label));
}

/** Whether a page has enough live packages to be offered to search engines. */
export const indexable = (listings: unknown[]) => listings.length >= MIN_LISTINGS;

export const vendorNameOf = (l: PlaceListing) => l.vendor?.vendorProfile?.business_name || l.vendor?.name || null;

/** "$100 / hour" or "$350" */
export function priceText(l: PlaceListing) {
  if (l.price == null) return null;
  const amount = `$${Number(l.price).toLocaleString("en-US")}`;
  return l.price_unit && l.price_unit !== "fixed" ? `${amount} / ${l.price_unit}` : amount;
}

/** A few sentences of real numbers about a set of packages: how many, from how many vendors, prices and ratings. */
export function summarise(listings: PlaceListing[], what: string, where: string) {
  const vendors = new Set(listings.map((l) => l.vendor?.id).filter(Boolean)).size;
  const prices = listings.filter((l) => l.price != null).sort((a, b) => Number(a.price) - Number(b.price));
  const rated = listings.filter((l) => l.avg_rating);
  const n = listings.length;
  const parts = [`${n} ${n === 1 ? "package" : "packages"} for ${what} in ${where}${vendors ? ` from ${vendors} ${vendors === 1 ? "vendor" : "vendors"}` : ""}.`];
  if (prices.length) {
    const low = priceText(prices[0]);
    const high = priceText(prices[prices.length - 1]);
    parts.push(prices.length > 1 && low !== high ? `Prices start at ${low} and go up to ${high}.` : `Prices start at ${low}.`);
  }
  if (rated.length) {
    const avg = rated.reduce((s, l) => s + Number(l.avg_rating), 0) / rated.length;
    parts.push(`Rated packages average ${avg.toFixed(1)} out of 5 from customers who booked them.`);
  }
  return parts.join(" ");
}

/** Every live package from the API (re-read at most once an hour); an API that's down gives what was read so far. */
export async function loadListings(): Promise<PlaceListing[]> {
  const rows: PlaceListing[] = [];
  for (let page = 1; page <= 25; page++) {
    try {
      const res = await fetch(`${AppConfig().app.apiUrl}/marketplace/listings?page=${page}&limit=200`, { next: { revalidate: 3600 } });
      if (!res.ok) break;
      const body = await res.json();
      const data: PlaceListing[] = Array.isArray(body?.data) ? body.data : [];
      rows.push(...data);
      const last = body?.meta?.last_page ?? body?.meta?.totalPages;
      if (data.length < 200 || (last && page >= last)) break;
    } catch {
      break;
    }
  }
  return rows;
}

export const loadPlaceIndex = async () => buildPlaceIndex(await loadListings());

/** The city pages a package belongs to (for links and breadcrumbs from the package page). */
export function placeLinksFor(l: Pick<PlaceListing, "location" | "category">) {
  const place = parsePlace(l.location);
  if (!place) return null;
  const city = { label: `${place.city}, ${place.state}`, path: cityPath(place.state.toLowerCase(), slugify(place.city)) };
  const category = l.category?.name ? { name: l.category.name, path: `${city.path}/${slugify(l.category.name)}` } : null;
  return { city, category };
}

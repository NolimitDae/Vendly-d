import type { Metadata } from "next";
import Link from "next/link";
import { loadPlaceIndex } from "@/lib/places";
import { pageMetadata } from "@/lib/seo";

// made when it's asked for, never while the site is being built (the API can't be reached then); the
// packages it reads are cached for an hour
export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Event vendors by city",
  description: "Find event vendors near you on Vendly: photographers, DJs, caterers, decor, rentals and more, by city. Compare packages, prices and reviews.",
  path: "/services",
});

/** Every city with live packages, and the kinds of service there: a way in to the city pages. */
export default async function ServicesIndex() {
  const cities = await loadPlaceIndex();
  const byState = new Map<string, typeof cities>();
  for (const c of cities) byState.set(c.stateName, [...(byState.get(c.stateName) ?? []), c]);
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8 px-4 md:px-8">
      <div className="max-w-5xl mx-auto space-y-8">
        <header className="space-y-2">
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 dark:text-white">Event vendors by city</h1>
          <p className="text-gray-600 dark:text-gray-300">Where you can book on Vendly today. More cities appear as vendors join.</p>
        </header>
        {cities.length === 0 ? (
          <p className="text-gray-500 dark:text-gray-400">
            No cities yet. <Link href="/marketplace" className="text-primary hover:underline">Browse every service</Link>.
          </p>
        ) : (
          [...byState].map(([state, list]) => (
            <section key={state} aria-labelledby={`state-${state}`} className="space-y-4">
              <h2 id={`state-${state}`} className="text-xl font-semibold text-gray-900 dark:text-white">{state}</h2>
              <ul className="grid gap-4 sm:grid-cols-2">
                {list.map((c) => (
                  <li key={c.path} className="rounded-2xl border border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 space-y-3">
                    <Link href={c.path} className="text-lg font-semibold text-gray-900 dark:text-white hover:text-primary">
                      {c.label}
                    </Link>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      {c.listings.length} {c.listings.length === 1 ? "package" : "packages"}
                    </p>
                    <ul className="flex flex-wrap gap-2">
                      {c.categories.map((k) => (
                        <li key={k.id}>
                          <Link href={k.path} className="inline-block rounded-full bg-gray-100 dark:bg-gray-700 px-3 py-1 text-sm text-gray-700 dark:text-gray-200 hover:text-primary">
                            {k.name}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

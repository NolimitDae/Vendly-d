import Link from "next/link";
import Image from "next/image";
import { MapPin, Star, Store } from "lucide-react";
import { JsonLd, SITE_URL } from "@/lib/seo";
import { priceText, summarise, vendorNameOf, type CategoryGroup, type CityGroup, type PlaceListing } from "@/lib/places";

/**
 * A city page ("Photography & Video in Smyrna, DE", or every service in the city): real numbers about the
 * packages there, the packages themselves (drawn on the server, so search engines read them), links to the
 * city's other services and to the same service elsewhere, and a short how-it-works. Structured data: the
 * breadcrumb trail and the list of packages (no combined star rating: packages are from different vendors).
 */
export default function PlacePage({ city, category, cities }: { city: CityGroup; category?: CategoryGroup; cities: CityGroup[] }) {
  const listings = category ? category.listings : city.listings;
  const what = category ? category.name : "event services";
  const heading = category ? `${category.name} in ${city.label}` : `Event vendors in ${city.label}`;
  const path = category ? category.path : city.path;
  // the same kind of service in other cities
  const elsewhere = category
    ? cities.filter((c) => c.path !== city.path).flatMap((c) => c.categories.filter((k) => k.id === category.id).map((k) => ({ label: `${k.name} in ${c.label}`, path: k.path })))
    : [];
  const otherServices = city.categories.filter((k) => k.id !== category?.id);

  const crumbs = [
    { name: "Vendly", path: "/" },
    { name: "Services by city", path: "/services" },
    { name: city.label, path: city.path },
    ...(category ? [{ name: category.name, path: category.path }] : []),
  ];

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8 px-4 md:px-8">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: crumbs.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: `${SITE_URL}${c.path}` })),
          },
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            name: heading,
            url: `${SITE_URL}${path}`,
            numberOfItems: listings.length,
            itemListElement: listings.map((l, i) => ({ "@type": "ListItem", position: i + 1, url: `${SITE_URL}/marketplace/${l.id}`, name: l.title })),
          },
        ]}
      />
      <div className="max-w-6xl mx-auto space-y-8">
        <nav aria-label="Breadcrumb" className="text-sm text-gray-500 dark:text-gray-400">
          <ol className="flex flex-wrap items-center gap-1.5">
            {crumbs.map((c, i) => (
              <li key={c.path} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden="true">/</span>}
                {i === crumbs.length - 1 ? (
                  <span aria-current="page" className="text-gray-700 dark:text-gray-200">{c.name}</span>
                ) : (
                  <Link href={c.path} className="hover:text-primary">{c.name}</Link>
                )}
              </li>
            ))}
          </ol>
        </nav>

        <header className="space-y-3">
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 dark:text-white">{heading}</h1>
          <p className="max-w-3xl text-gray-600 dark:text-gray-300">{summarise(listings, what, city.label)}</p>
          <Link
            href={category ? `/marketplace?category_id=${category.id}` : "/marketplace"}
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Check dates and book
          </Link>
        </header>

        <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {listings.map((l) => (
            <ListingCard key={l.id} listing={l} />
          ))}
        </ul>

        {otherServices.length > 0 && (
          <section aria-labelledby="more-here" className="space-y-3">
            <h2 id="more-here" className="text-xl font-semibold text-gray-900 dark:text-white">
              {category ? `More event services in ${city.label}` : `Services in ${city.label}`}
            </h2>
            <ul className="flex flex-wrap gap-2">
              {otherServices.map((k) => (
                <li key={k.id}>
                  <Link href={k.path} className="inline-block rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:border-primary hover:text-primary">
                    {k.name} ({k.listings.length})
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {elsewhere.length > 0 && (
          <section aria-labelledby="elsewhere" className="space-y-3">
            <h2 id="elsewhere" className="text-xl font-semibold text-gray-900 dark:text-white">{category!.name} in other cities</h2>
            <ul className="flex flex-wrap gap-2">
              {elsewhere.map((e) => (
                <li key={e.path}>
                  <Link href={e.path} className="inline-block rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:border-primary hover:text-primary">
                    {e.label}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="how" className="rounded-2xl border border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 p-6 space-y-3">
          <h2 id="how" className="text-xl font-semibold text-gray-900 dark:text-white">Booking {what} in {city.label} on Vendly</h2>
          <ul className="list-disc pl-5 space-y-1.5 text-gray-600 dark:text-gray-300">
            <li>Compare packages, prices and reviews, and message vendors before you book.</li>
            <li>Every booking comes with a contract, signed in the app or on the website.</li>
            <li>Pay in full or with a deposit. Vendly holds your payment until the job is done.</li>
            <li>If something goes wrong, report a problem and your money stays held while it&apos;s sorted out.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}

function ListingCard({ listing: l }: { listing: PlaceListing }) {
  const vendor = vendorNameOf(l);
  const price = priceText(l);
  return (
    <li>
      <Link href={`/marketplace/${l.id}`} className="group block overflow-hidden rounded-2xl border border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm hover:shadow-md transition">
        <div className="relative h-44 bg-gray-100 dark:bg-gray-700">
          {l.images?.[0] ? (
            <Image src={l.images[0]} alt={l.title} fill sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw" className="object-cover transition duration-300 group-hover:scale-105" />
          ) : (
            <div className="absolute inset-0 grid place-items-center"><Store className="w-10 h-10 text-gray-300" aria-hidden="true" /></div>
          )}
        </div>
        <div className="p-4 space-y-1.5">
          <h3 className="font-semibold text-gray-900 dark:text-white line-clamp-2">{l.title}</h3>
          {vendor && <p className="text-sm text-gray-500 dark:text-gray-400">{vendor}</p>}
          <div className="flex items-center justify-between gap-2 text-sm">
            {price && <span className="font-semibold text-gray-900 dark:text-white">{price}</span>}
            {l.avg_rating ? (
              <span className="inline-flex items-center gap-1 text-gray-600 dark:text-gray-300">
                <Star className="w-4 h-4 fill-yellow-400 text-yellow-400" aria-hidden="true" />
                {Number(l.avg_rating).toFixed(1)}
              </span>
            ) : null}
          </div>
          {l.location && (
            <p className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
              <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
              {l.location}
            </p>
          )}
        </div>
      </Link>
    </li>
  );
}

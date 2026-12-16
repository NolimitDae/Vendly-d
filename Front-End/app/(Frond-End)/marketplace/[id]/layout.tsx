import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd, missingMetadata, pageMetadata, publicData, ratingOf, SITE_URL, snippet } from "@/lib/seo";
import { placeLinksFor } from "@/lib/places";

// Next 16: route params arrive as a Promise.
type Props = { params: Promise<{ id: string }>; children: React.ReactNode };

const listing = async (params: Props["params"]) => publicData(`/marketplace/listings/${encodeURIComponent((await params).id)}`);
const vendorName = (l: any) => l?.vendor?.vendorProfile?.business_name || l?.vendor?.name;

/** Search results and link previews (iMessage, WhatsApp, socials) show the package's title, vendor, price and photo. */
export async function generateMetadata({ params }: Omit<Props, "children">): Promise<Metadata> {
  const data = await listing(params);
  if (data === null) return missingMetadata("Service not found");
  if (!data) return {};
  const title = data.title || "A service on Vendly";
  const vendor = vendorName(data);
  const price = data.price != null ? `From $${Number(data.price).toLocaleString("en-US")}` : null;
  return pageMetadata({
    title: vendor ? `${title} by ${vendor}` : title,
    description: snippet([vendor && `By ${vendor}`, price, data.description].filter(Boolean).join(" · ")),
    path: `/marketplace/${data.id}`,
    image: data.images?.[0],
  });
}

/** The package as a product with its price and star rating, for Google's rich results. */
export default async function ListingLayout({ params, children }: Props) {
  const data = await listing(params);
  // its city pages: the breadcrumb trail search results show, and links to more of the same nearby
  const place = data ? placeLinksFor(data) : null;
  return (
    <>
      {data && place && (
        <JsonLd
          data={{
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: place.city.label, item: `${SITE_URL}${place.city.path}` },
              ...(place.category ? [{ "@type": "ListItem", position: 2, name: place.category.name, item: `${SITE_URL}${place.category.path}` }] : []),
              { "@type": "ListItem", position: place.category ? 3 : 2, name: data.title, item: `${SITE_URL}/marketplace/${data.id}` },
            ],
          }}
        />
      )}
      {data && (
        <JsonLd
          data={{
            "@context": "https://schema.org",
            "@type": "Product",
            name: data.title,
            ...(data.description ? { description: snippet(data.description, 500) } : {}),
            ...(data.images?.length ? { image: data.images.slice(0, 5) } : {}),
            ...(data.category?.name ? { category: data.category.name } : {}),
            ...(vendorName(data) ? { brand: { "@type": "Brand", name: vendorName(data) } } : {}),
            url: `${SITE_URL}/marketplace/${data.id}`,
            ...(data.price != null
              ? { offers: { "@type": "Offer", price: Number(data.price), priceCurrency: "USD", availability: "https://schema.org/InStock", url: `${SITE_URL}/marketplace/${data.id}` } }
              : {}),
            ...ratingOf(data.avg_rating, data._count?.reviews),
          }}
        />
      )}
      {children}
      {place && (
        <nav aria-label="More nearby" className="bg-gray-50 dark:bg-gray-900 px-4 md:px-8 pb-10">
          <div className="max-w-6xl mx-auto flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {place.category && (
              <Link href={place.category.path} className="text-primary hover:underline">
                More {place.category.name.toLowerCase()} in {place.city.label}
              </Link>
            )}
            <Link href={place.city.path} className="text-primary hover:underline">
              All event vendors in {place.city.label}
            </Link>
          </div>
        </nav>
      )}
    </>
  );
}

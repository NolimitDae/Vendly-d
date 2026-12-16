import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PlacePage from "@/components/places/PlacePage";
import { indexable, loadPlaceIndex, priceText } from "@/lib/places";
import { pageMetadata } from "@/lib/seo";

// rebuilt at most once an hour from the live packages
export const revalidate = 3600;

type Props = { params: Promise<{ state: string; city: string; category: string }> };

const find = async (params: Props["params"]) => {
  const { state, city: citySlug, category: categorySlug } = await params;
  const cities = await loadPlaceIndex();
  const city = cities.find((c) => c.stateSlug === state && c.citySlug === citySlug);
  return { cities, city, category: city?.categories.find((k) => k.slug === categorySlug) };
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city, category } = await find(params);
  if (!city || !category) return { title: "Not found", robots: { index: false } };
  const cheapest = [...category.listings].filter((l) => l.price != null).sort((a, b) => Number(a.price) - Number(b.price))[0];
  return {
    ...pageMetadata({
      title: `${category.name} in ${city.label}`,
      description: `${category.listings.length} ${category.name.toLowerCase()} ${category.listings.length === 1 ? "package" : "packages"} in ${city.label}${
        cheapest ? `, from ${priceText(cheapest)}` : ""
      }. Compare prices and reviews, sign a contract and pay securely on Vendly.`,
      path: category.path,
    }),
    // too few packages: not offered to search engines yet
    ...(indexable(category.listings) ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function CityCategoryPage({ params }: Props) {
  const { city, category, cities } = await find(params);
  if (!city || !category) notFound();
  return <PlacePage city={city} category={category} cities={cities} />;
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PlacePage from "@/components/places/PlacePage";
import { indexable, loadPlaceIndex } from "@/lib/places";
import { pageMetadata } from "@/lib/seo";

// rebuilt at most once an hour from the live packages
export const revalidate = 3600;

type Props = { params: Promise<{ state: string; city: string }> };

const find = async (params: Props["params"]) => {
  const { state, city } = await params;
  const cities = await loadPlaceIndex();
  return { cities, city: cities.find((c) => c.stateSlug === state && c.citySlug === city) };
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city } = await find(params);
  if (!city) return { title: "Not found", robots: { index: false } };
  const kinds = city.categories.slice(0, 3).map((k) => k.name.toLowerCase()).join(", ");
  return {
    ...pageMetadata({
      title: `Event vendors in ${city.label}`,
      description: `Book event vendors in ${city.label}${kinds ? `: ${kinds} and more` : ""}. Compare packages, prices and reviews, sign a contract and pay securely on Vendly.`,
      path: city.path,
    }),
    // a city with too few packages isn't offered to search engines yet
    ...(indexable(city.listings) ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function CityPage({ params }: Props) {
  const { city, cities } = await find(params);
  if (!city) notFound();
  return <PlacePage city={city} cities={cities} />;
}

import { milesBetween } from 'src/modules/geo/geo';

/** How far from a package's base we show a request when the vendor hasn't set a travel radius. */
export const DEFAULT_REACH_MILES = 50;
/** Never narrower than this, so a vendor with a tiny radius still sees requests in their own town. */
export const MIN_REACH_MILES = 25;

type Point = { lat: number | null; lng: number | null };
type ListingSpot = Point & { location: string | null; service_radius_miles: number | null };
type RequestSpot = Point & { location: string };

/** The town part of "Austin, TX 78701" → "austin". */
export function townOf(text: string | null | undefined) {
  return (text ?? '').split(',')[0].replace(/\d+/g, '').trim().toLowerCase();
}

/** Whether a package can serve an event at this place: by distance when both are on the map, else by town name. */
export function listingServes(listing: ListingSpot, request: RequestSpot) {
  if (listing.lat != null && listing.lng != null && request.lat != null && request.lng != null) {
    const reach = Math.max(listing.service_radius_miles ?? DEFAULT_REACH_MILES, MIN_REACH_MILES);
    return milesBetween({ lat: listing.lat, lng: listing.lng }, { lat: request.lat, lng: request.lng }) <= reach;
  }
  const town = townOf(request.location);
  return town.length >= 3 && (listing.location ?? '').toLowerCase().includes(town);
}

import { api } from './api';
import type { AddOn } from './addons.service';
import type { Customization } from '../utils/packageOptions';
import type { WorkingHours } from '../utils/workingHours';
import type { SocialLinksData } from '../components/SocialLinks';

export interface Listing {
  id: string;
  title: string;
  description: string;
  price: number;
  price_unit: string;
  /** per person / hour / day packages: fewest and most guests, hours or days */
  min_quantity?: number | null;
  max_quantity?: number | null;
  /** extras the customer can pick when booking, in the vendor's order */
  add_ons?: AddOn[];
  /** fees the vendor may request after the service (only with the customer's approval) */
  fees?: AddOn[];
  /** dropdowns the customer answers when booking ("Style": Knotless…), some with an upcharge */
  customizations?: Customization[];
  /** the vendor's instructions for using the equipment */
  dos?: string[] | null;
  donts?: string[] | null;
  /** from the vendor's contract for this package */
  cancellation_policy?: { key: string; label: string; text: string } | null;
  /** the payment plan a booking would use (deposit plans keep the deposit when the customer cancels) */
  effective_payment_plan?: string | null;
  /** the same in words, with a package's own deposit numbers */
  payment_plan_label?: string | null;
  /** "What's included" lines, and how many hours ahead it must be booked */
  included_items?: string[] | null;
  min_notice_hours?: number | null;
  /** false for venues and packages at the vendor's place: no service address is asked when booking */
  needs_service_address?: boolean;
  /** venues, or where the vendor asks for it: a guest count is needed to book */
  needs_guest_count?: boolean;
  /** the vendor comes to the customer, but lets them come to the vendor instead (pickup, drop-off) */
  customer_can_come?: boolean;
  /** false: the vendor sets how long it runs (service_duration_minutes) and the customer picks only a start time */
  customer_sets_duration?: boolean;
  service_duration_minutes?: number | null;
  /** the delivery / travel fee rates (null: none), worked out per booking from the customer's address */
  travel_fee?: { free_miles: number; per_mile: number; base_fee: number; round_trip: boolean; text: string } | null;
  /** the vendor's weekly hours (null = any day, any time) and a short line like "Mon–Fri 9am–5pm" */
  working_hours?: WorkingHours | null;
  working_hours_summary?: string | null;
  images: string[];
  location?: string | null;
  /** set when searching near a point */
  distance_miles?: number | null;
  /** how far the vendor travels from `location` */
  service_radius_miles?: number | null;
  delivery_time?: number | null;
  tags?: string[];
  avg_rating?: number | null;
  review_count?: number;
  _count?: { reviews: number; bookings?: number };
  category?: { id: string; name: string } | null;
  sub_category?: { id: string; name: string } | null;
  vendor: {
    id: string;
    name: string;
    avatar_url?: string | null;
    created_at?: string;
    vendorProfile?: { business_name?: string | null; about_me?: string | null; license_status?: string } | null;
  };
  reviews?: { id: string; rating: number; comment?: string | null; created_at: string; author?: { id: string; name: string; avatar_url?: string | null } | null }[];
  /** a test vendor's package (Admin → Settings → Test vendors): shown with a "Test" badge */
  is_test?: boolean;
  /** ID checked by Vendly, and how fast the vendor usually replies */
  trust?: VendorTrust | null;
}

export interface VendorTrust {
  id_verified?: boolean;
  reply_minutes?: number | null;
  reply_rate?: number | null;
  /** "within an hour", "within a few hours", ... */
  reply_time_label?: string | null;
}

export interface Category {
  id: string;
  name: string;
  sub_categories?: { id: string; name: string }[];
  _count?: { vendor_listings: number };
}

export interface VendorProfile {
  id: string;
  name: string;
  avatar_url?: string | null;
  handle?: string | null;
  banner_url?: string | null;
  logo_url?: string | null;
  bio?: string | null;
  location?: string | null;
  created_at: string;
  vendorProfile?: { business_name?: string | null; about_me?: string | null; license_status?: string } | null;
  vendorListings: Listing[];
  avg_rating?: number | null;
  /** a test vendor (Admin → Settings → Test vendors) */
  is_test?: boolean;
  /** social accounts as full links */
  socials?: SocialLinksData | null;
  _count?: { vendorListings: number; receivedReviews: number };
  /** ID checked by Vendly, and how fast the vendor usually replies */
  trust?: VendorTrust | null;
}

export interface SearchParams {
  q?: string;
  category_id?: string;
  sub_category_id?: string;
  location?: string;
  min_price?: number;
  max_price?: number;
  sort?: 'rating' | 'price_asc' | 'price_desc' | 'newest' | 'distance';
  near_lat?: number;
  near_lng?: number;
  radius_miles?: number;
  /** yyyy-MM-dd: leave out packages the vendor blocked that day */
  date?: string;
  min_rating?: number;
  page?: number;
  limit?: number;
}

export const vendorName = (v?: Listing['vendor'] | null) => v?.vendorProfile?.business_name || v?.name || '';

/** What GET /marketplace/suggest?q=… offers under a search box */
export interface Suggestions {
  categories: { id: string; name: string }[];
  services: { id: string; title: string; image: string | null; category: string | null }[];
  vendors: VendorHit[];
}

/** A vendor found by search (GET /marketplace/vendors?q=…) */
export interface VendorHit {
  id: string;
  name: string | null;
  business_name: string | null;
  handle: string | null;
  location: string | null;
  is_test: boolean;
  logo_url: string | null;
  avatar_url: string | null;
  avg_rating: number | null;
  review_count: number;
  listing_count: number;
}

export const MarketplaceService = {
  // The API has no /marketplace/search; listings takes the same filters.
  search: (params?: SearchParams) =>
    api.get<{ success: boolean; data: Listing[]; meta: any }>('/marketplace/listings', { params }),

  /** suggestions while typing in a search box */
  suggest: (q: string) => api.get<{ success: boolean; data: Suggestions }>('/marketplace/suggest', { params: { q } }),

  /** vendors whose name, business name or shop handle matches what was typed */
  searchVendors: (q: string) => api.get<{ success: boolean; data: VendorHit[] }>('/marketplace/vendors', { params: { q } }),

  getCategories: () => api.get<{ success: boolean; data: Category[] }>('/marketplace/categories'),

  getListing: (id: string) => api.get<{ success: boolean; data: Listing }>(`/marketplace/listings/${id}`),

  getVendor: (id: string) => api.get<{ success: boolean; data: VendorProfile }>(`/marketplace/vendors/${id}`),

  getBlockedDates: (listingId: string) =>
    api.get<{
      success: boolean;
      data: { id: string; start_date: string; end_date: string; reason?: string | null }[];
      /** the vendor's weekly hours (null = any day, any time) */
      working_hours?: WorkingHours | null;
      working_hours_summary?: string | null;
    }>(`/marketplace/listings/${listingId}/availability`),

  savedIds: () => api.get<{ success: boolean; data: string[] }>('/saved-listings/ids'),
  save: (listingId: string) => api.post(`/saved-listings/${listingId}`),
  unsave: (listingId: string) => api.delete(`/saved-listings/${listingId}`),
  /** saved packages still on the marketplace, newest first (Favorites → Services) */
  savedListings: () => api.get<{ success: boolean; data: SavedListing[] }>('/saved-listings'),

  savedVendorIds: () => api.get<{ success: boolean; data: string[] }>('/saved-vendors/ids'),
  saveVendor: (vendorId: string) => api.post(`/saved-vendors/${encodeURIComponent(vendorId)}`),
  unsaveVendor: (vendorId: string) => api.delete(`/saved-vendors/${encodeURIComponent(vendorId)}`),
  /** saved vendors still on the marketplace, newest first (Favorites → Vendors) */
  savedVendors: () => api.get<{ success: boolean; data: SavedVendor[] }>('/saved-vendors'),
};

export interface SavedListing {
  id: string;
  created_at: string;
  listing: Pick<Listing, 'id' | 'title' | 'price' | 'price_unit' | 'images' | 'location' | 'category' | 'avg_rating' | '_count'> & {
    vendor?: { id: string; name: string; vendorProfile?: { business_name?: string | null } | null } | null;
  };
}

/** A saved vendor as Favorites shows it (no contact details or business address). */
export interface SavedVendor {
  id: string;
  created_at: string;
  vendor: {
    id: string;
    name: string;
    business_name?: string | null;
    handle?: string | null;
    avatar_url?: string | null;
    logo_url?: string | null;
    location?: string | null;
    categories: string[];
    listing_count: number;
    avg_rating?: number | null;
    review_count: number;
    is_test?: boolean;
  };
}

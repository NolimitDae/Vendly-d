import { CookieHelper } from "../../helper/cookie.helper";
import { Fetch } from "../../lib/Fetch";

const authHeaders = () => ({
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${CookieHelper.get({ key: "token" })}`,
  },
});

export const MarketplaceService = {
  searchListings: async (params: {
    q?: string;
    category_id?: string;
    sub_category_id?: string;
    location?: string;
    min_price?: number;
    max_price?: number;
    page?: number;
    limit?: number;
    sort?: string;
    /** yyyy-MM-dd: only packages free that day */
    date?: string;
    /** "near me": only listings within radius_miles of this point */
    near_lat?: number;
    near_lng?: number;
    radius_miles?: number;
  }) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== "") query.set(k, String(v));
    });
    return Fetch.get(`/marketplace/listings?${query.toString()}`);
  },

  getFeaturedListings: async () => Fetch.get("/marketplace/listings/featured"),

  getListing: async (id: string) => Fetch.get(`/marketplace/listings/${id}`),

  getVendorProfile: async (vendorId: string) =>
    Fetch.get(`/marketplace/vendors/${vendorId}`),

  getCategories: async () => Fetch.get("/marketplace/categories"),

  /** suggestions while typing in a search box: kinds of service, packages and vendors */
  suggest: async (q: string) => Fetch.get(`/marketplace/suggest?q=${encodeURIComponent(q)}`),

  getBlockedDates: async (listingId: string) =>
    Fetch.get(`/marketplace/listings/${listingId}/availability`),
};

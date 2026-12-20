import { CookieHelper } from "../../helper/cookie.helper";
import { Fetch } from "../../lib/Fetch";

const authHeaders = () => ({
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${CookieHelper.get({ key: "token" })}`,
  },
});

export interface EventRequestBase {
  id: string;
  created_at: string;
  category_id: string;
  category: string | null;
  location: string;
  event_date: string;
  budget: number | null;
  guests: number | null;
  details: string;
  status: "OPEN" | "CLOSED";
}

/** A customer's request with the quotes vendors sent. */
export interface MyEventRequest extends EventRequestBase {
  responses: {
    id: string;
    created_at: string;
    conversation_id: string;
    vendor: { id: string; name: string; logo: string | null };
    quote: { id: string; title: string; amount: number; status: string } | null;
  }[];
}

/** A request as a vendor sees it: first name only, and which of their packages fit. */
export interface VendorEventRequest extends EventRequestBase {
  customer_first_name: string;
  responses: number;
  responded: boolean;
  listings: { id: string; title: string; price: number }[];
}

export interface NewEventRequest {
  category_id: string;
  location: string;
  event_date: string;
  budget?: number;
  guests?: number;
  details: string;
}

/** Event requests: customers ask once, vendors who serve that area send free quotes. */
export const EventRequestsService = {
  create: async (body: NewEventRequest) => Fetch.post("/event-requests", body, authHeaders()),
  mine: async () => Fetch.get("/event-requests/mine", authHeaders()),
  close: async (id: string) => Fetch.post(`/event-requests/${encodeURIComponent(id)}/close`, {}, authHeaders()),
  forVendor: async () => Fetch.get("/event-requests/for-vendor", authHeaders()),
  respond: async (id: string, body: { listing_id: string; amount: number; message: string }) =>
    Fetch.post(`/event-requests/${encodeURIComponent(id)}/respond`, body, authHeaders()),
};


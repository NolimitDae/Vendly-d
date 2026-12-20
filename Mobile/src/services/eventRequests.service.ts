import { api } from './api';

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
  status: 'OPEN' | 'CLOSED';
}

/** A customer's request with the quotes vendors sent. */
export interface MyEventRequest extends EventRequestBase {
  responses: {
    id: string;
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

/** Event requests: customers ask once, vendors who serve the area send free quotes. */
export const EventRequestsService = {
  create: (body: { category_id: string; location: string; event_date: string; budget?: number; guests?: number; details: string }) =>
    api.post('/event-requests', body),
  mine: () => api.get<{ success: boolean; data: MyEventRequest[] }>('/event-requests/mine'),
  close: (id: string) => api.post(`/event-requests/${encodeURIComponent(id)}/close`, {}),
  forVendor: () => api.get<{ success: boolean; data: VendorEventRequest[]; has_listings: boolean }>('/event-requests/for-vendor'),
  respond: (id: string, body: { listing_id: string; amount: number; message: string }) =>
    api.post<{ success: boolean; data: { id: string; conversation_id: string } }>(`/event-requests/${encodeURIComponent(id)}/respond`, body),
};

/** "Sat, Mar 14, 2027": event dates are calendar days, so read them in UTC. */
export function eventDay(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "react-toastify";
import { CheckCircle, Loader2, Megaphone } from "lucide-react";
import { EventRequestsService, type VendorEventRequest } from "@/service/eventRequests/eventRequests.service";
import { errorMessage } from "@/service/rentals/rentals.service";
import LoadFailed from "@/components/shared/LoadFailed";
import { eventDay, usd } from "./format";

const input =
  "w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2.5 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/40";

/** Customers' event requests that fit the vendor's live packages. Answering one is free. */
export default function VendorRequestsPage() {
  const [rows, setRows] = useState<VendorEventRequest[] | null>(null);
  const [hasListings, setHasListings] = useState(true);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => {
    EventRequestsService.forVendor()
      .then((r) => {
        setRows(r.data?.data ?? []);
        setHasListings(r.data?.has_listings !== false);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <Megaphone className="w-6 h-6 text-primary" aria-hidden />
          Quote requests
        </h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          Customers near you looking for what you offer. Seeing and answering requests is free: no lead fees, ever.
        </p>
      </div>

      {failed && !rows ? (
        <LoadFailed what="the requests near you" onRetry={load} />
      ) : rows === null ? (
        <div className="flex justify-center py-10">
          <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
        </div>
      ) : !hasListings ? (
        <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 shadow-sm text-sm text-gray-600 dark:text-gray-300">
          Publish a package to see requests for it.{" "}
          <Link href="/vendor/listings" className="text-primary hover:underline">
            Go to packages
          </Link>
        </div>
      ) : rows.length === 0 ? (
        <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 shadow-sm text-sm text-gray-600 dark:text-gray-300">
          No requests in your area right now. We&apos;ll send you a notification when one comes in.
        </div>
      ) : (
        rows.map((r) => (
          <div key={r.id} className="bg-white dark:bg-gray-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-gray-900 dark:text-white">
                  {r.category ?? "Service"} · {eventDay(r.event_date)}
                </p>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {r.customer_first_name} · {r.location}
                  {r.budget != null && ` · budget ${usd(r.budget)}`}
                  {r.guests != null && ` · ${r.guests} guests`}
                </p>
              </div>
              <span className="text-xs text-gray-400 shrink-0">
                {r.responses} {r.responses === 1 ? "quote" : "quotes"}
              </span>
            </div>
            <p className="text-sm text-gray-700 dark:text-gray-300 mt-2 whitespace-pre-line">{r.details}</p>
            {r.responded ? (
              <p className="mt-3 text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                <CheckCircle className="w-4 h-4" aria-hidden /> You sent a quote. Find it in your messages.
              </p>
            ) : open === r.id ? (
              <RespondForm request={r} onCancel={() => setOpen(null)} onSent={load} />
            ) : (
              <button
                onClick={() => setOpen(r.id)}
                className="mt-3 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition"
              >
                Send a quote
              </button>
            )}
          </div>
        ))
      )}
    </div>
  );
}

function RespondForm({ request, onCancel, onSent }: { request: VendorEventRequest; onCancel: () => void; onSent: () => void }) {
  const router = useRouter();
  const first = request.listings[0];
  const [listingId, setListingId] = useState(first?.id ?? "");
  const [amount, setAmount] = useState(first ? String(first.price) : "");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (message.trim().length < 10) return toast.error("Add a short note for the customer.");
    setSending(true);
    try {
      const res = await EventRequestsService.respond(request.id, { listing_id: listingId, amount: Number(amount), message: message.trim() });
      toast.success("Quote sent.");
      onSent();
      const conv = res.data?.data?.conversation_id;
      if (conv) router.push(`/chat/${conv}`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not send the quote. Please try again."));
    } finally {
      setSending(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 space-y-3 border-t border-gray-100 dark:border-gray-700 pt-4">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block text-sm">
          <span className="font-medium text-gray-700 dark:text-gray-300">Package</span>
          <select
            value={listingId}
            onChange={(e) => {
              setListingId(e.target.value);
              const l = request.listings.find((x) => x.id === e.target.value);
              if (l) setAmount(String(l.price));
            }}
            className={`${input} mt-1`}
          >
            {request.listings.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="font-medium text-gray-700 dark:text-gray-300">Your price ($)</span>
          <input required type="number" min={1} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${input} mt-1`} />
        </label>
      </div>
      <label className="block text-sm">
        <span className="font-medium text-gray-700 dark:text-gray-300">Note for {request.customer_first_name}</span>
        <textarea
          required
          minLength={10}
          maxLength={2000}
          rows={3}
          placeholder="What's included, and why you're a good fit"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className={`${input} mt-1`}
        />
      </label>
      <p className="text-xs text-gray-500 dark:text-gray-400">The quote goes to your chat with the customer and stays open for 14 days.</p>
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-xl border border-gray-200 dark:border-gray-700 text-sm text-gray-700 dark:text-gray-300">
          Cancel
        </button>
        <button
          type="submit"
          disabled={sending || !listingId}
          className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition disabled:opacity-60 flex items-center gap-2"
        >
          {sending && <Loader2 className="w-4 h-4 animate-spin" />}
          Send quote
        </button>
      </div>
    </form>
  );
}

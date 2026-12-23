"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { toast } from "react-toastify";
import { Loader2, Megaphone, MessageSquare } from "lucide-react";
import { MarketplaceService } from "@/service/marketplace/marketplace.service";
import { EventRequestsService, type MyEventRequest } from "@/service/eventRequests/eventRequests.service";
import { errorMessage } from "@/service/rentals/rentals.service";
import { isLoggedIn } from "@/lib/session";
import LoadFailed from "@/components/shared/LoadFailed";
import { eventDay, tomorrowInput, usd } from "./format";

const input =
  "w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2.5 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/40";
const empty = { category_id: "", location: "", event_date: "", budget: "", guests: "", details: "" };

/** Customers describe their event once; vendors who serve it send free quotes into chat. */
export default function EventRequestsPage() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [requests, setRequests] = useState<MyEventRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    EventRequestsService.mine()
      .then((r) => {
        setRequests(r.data?.data ?? []);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    const on = isLoggedIn();
    setSignedIn(on);
    MarketplaceService.getCategories()
      .then((r) => setCategories(r.data?.data ?? []))
      .catch(() => setCategories([]));
    if (on) load();
  }, [load]);

  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.category_id) return toast.error("Pick what kind of vendor you need.");
    if (form.details.trim().length < 10) return toast.error("Tell vendors a little more about your event.");
    setSaving(true);
    try {
      await EventRequestsService.create({
        category_id: form.category_id,
        location: form.location.trim(),
        event_date: form.event_date,
        details: form.details.trim(),
        ...(form.budget ? { budget: Number(form.budget) } : {}),
        ...(form.guests ? { guests: Number(form.guests) } : {}),
      });
      toast.success("Request sent. Vendors near you will send quotes to your messages.");
      setForm(empty);
      load();
    } catch (err) {
      toast.error(errorMessage(err, "Could not send your request. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  const close = async (id: string) => {
    try {
      await EventRequestsService.close(id);
      load();
    } catch (err) {
      toast.error(errorMessage(err, "Could not close the request."));
    }
  };

  return (
    <div className="min-h-screen py-8 px-4">
      <div className="max-w-3xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Megaphone className="w-6 h-6 text-primary" aria-hidden />
            Get quotes from vendors
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Tell us about your event once. Vendors who serve your area send you a price in your messages, and you pick the one you like. It&apos;s free.
          </p>
        </div>

        {signedIn === false ? (
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 shadow-sm text-center">
            <p className="text-gray-700 dark:text-gray-300">Log in to ask vendors for quotes.</p>
            <Link href="/login" className="inline-block mt-4 bg-primary text-primary-foreground px-5 py-2.5 rounded-xl font-semibold">
              Log in
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="bg-white dark:bg-gray-800 rounded-2xl p-6 shadow-sm space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <label className="block text-sm">
                <span className="font-medium text-gray-700 dark:text-gray-300">What do you need?</span>
                <select required value={form.category_id} onChange={set("category_id")} className={`${input} mt-1`}>
                  <option value="">Choose a service</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="font-medium text-gray-700 dark:text-gray-300">Event date</span>
                <input required type="date" min={tomorrowInput()} value={form.event_date} onChange={set("event_date")} className={`${input} mt-1`} />
              </label>
              <label className="block text-sm sm:col-span-2">
                <span className="font-medium text-gray-700 dark:text-gray-300">Where is it?</span>
                <input required minLength={2} maxLength={255} placeholder="City, or the venue's address" value={form.location} onChange={set("location")} className={`${input} mt-1`} />
              </label>
              <label className="block text-sm">
                <span className="font-medium text-gray-700 dark:text-gray-300">Budget (optional)</span>
                <input type="number" min={1} step="1" inputMode="numeric" placeholder="$" value={form.budget} onChange={set("budget")} className={`${input} mt-1`} />
              </label>
              <label className="block text-sm">
                <span className="font-medium text-gray-700 dark:text-gray-300">Guests (optional)</span>
                <input type="number" min={1} step="1" inputMode="numeric" value={form.guests} onChange={set("guests")} className={`${input} mt-1`} />
              </label>
            </div>
            <label className="block text-sm">
              <span className="font-medium text-gray-700 dark:text-gray-300">Tell vendors about your event</span>
              <textarea
                required
                minLength={10}
                maxLength={2000}
                rows={4}
                placeholder="What kind of event, the times, the style you like, anything vendors should know"
                value={form.details}
                onChange={set("details")}
                className={`${input} mt-1`}
              />
            </label>
            <p className="text-xs text-gray-500 dark:text-gray-400">Vendors see your first name, the area and these details. Your contact details stay private.</p>
            <button
              type="submit"
              disabled={saving}
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Ask for quotes
            </button>
          </form>
        )}

        {signedIn && (
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Your requests</h2>
            {failed && !requests ? (
              <LoadFailed what="your requests" onRetry={load} />
            ) : requests === null ? (
              <div className="flex justify-center py-6">
                <Loader2 className="w-5 h-5 animate-spin text-gray-400" />
              </div>
            ) : requests.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">No requests yet.</p>
            ) : (
              requests.map((r) => (
                <div key={r.id} className="bg-white dark:bg-gray-800 rounded-2xl p-5 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-900 dark:text-white">
                        {r.category ?? "Service"} · {eventDay(r.event_date)}
                      </p>
                      <p className="text-sm text-gray-500 dark:text-gray-400">
                        {r.location}
                        {r.budget != null && ` · budget ${usd(r.budget)}`}
                        {r.guests != null && ` · ${r.guests} guests`}
                      </p>
                    </div>
                    {r.status === "OPEN" ? (
                      <button onClick={() => close(r.id)} className="text-xs text-gray-500 hover:text-red-600 shrink-0">
                        Close
                      </button>
                    ) : (
                      <span className="text-xs text-gray-400 shrink-0">Closed</span>
                    )}
                  </div>
                  <p className="text-sm text-gray-600 dark:text-gray-300 mt-2 line-clamp-2">{r.details}</p>
                  <div className="mt-3 border-t border-gray-100 dark:border-gray-700 pt-3 space-y-2">
                    {r.responses.length === 0 ? (
                      <p className="text-sm text-gray-500 dark:text-gray-400">
                        {r.status === "OPEN" ? "Waiting for quotes. We told vendors in your area." : "No quotes."}
                      </p>
                    ) : (
                      r.responses.map((x) => (
                        <Link
                          key={x.id}
                          href={`/chat/${x.conversation_id}`}
                          className="flex items-center gap-3 rounded-xl p-2 -mx-2 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                        >
                          {x.vendor.logo ? (
                            <Image src={x.vendor.logo} alt="" width={36} height={36} className="rounded-full object-cover w-9 h-9" />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-primary/15 text-primary flex items-center justify-center font-semibold">
                              {x.vendor.name?.[0]?.toUpperCase()}
                            </div>
                          )}
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-gray-900 dark:text-white truncate">{x.vendor.name}</p>
                            {x.quote && (
                              <p className="text-xs text-gray-500 dark:text-gray-400">
                                {usd(x.quote.amount)}
                                {x.quote.status !== "PENDING" && ` · ${x.quote.status.toLowerCase()}`}
                              </p>
                            )}
                          </div>
                          <span className="text-xs text-primary flex items-center gap-1 shrink-0">
                            <MessageSquare className="w-3.5 h-3.5" aria-hidden /> Open chat
                          </span>
                        </Link>
                      ))
                    )}
                  </div>
                </div>
              ))
            )}
          </section>
        )}
      </div>
    </div>
  );
}

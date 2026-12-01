"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Circle, Lightbulb, Loader2, Plus, Store } from "lucide-react";
import { toast } from "react-toastify";
import { cn } from "@/lib/utils";
import { availabilityLabel, groupByPriority, money, PRIORITY_LABEL } from "@/lib/plan";
import { EventsService } from "@/service/events/events.service";
import { PlanningService, type Plan, type PlanItem } from "@/service/planning/planning.service";
import { errorMessage } from "@/service/rentals/rentals.service";
import { BookBy, FindVendorsLink } from "./PlanResults";

const COVERED_LABEL: Record<NonNullable<PlanItem["covered_by"]>, string> = {
  booking: "Booked",
  budget: "In budget",
  outside: "Booked elsewhere",
  venue: "Venue set",
};

/** The note on a line for a vendor booked outside Vendly (the vendor's name after the colon). */
const OUTSIDE_NOTE = "Booked outside Vendly";
const outsideVendor = (note?: string | null) => (note?.startsWith(OUTSIDE_NOTE) ? note.slice(OUTSIDE_NOTE.length).replace(/^:\s*/, "") : "");

/**
 * Planner event page: the services this kind of event usually needs. "Add" puts one on the planner's
 * list, then asks whether they already booked one (vendor and price) or want to find a vendor on
 * Vendly; booked services (on Vendly or elsewhere) are ticked off.
 */
export default function SuggestedServicesCard({
  eventId,
  readOnly = false,
  refreshKey,
  onBudgetChanged,
}: {
  eventId: string;
  readOnly?: boolean;
  /** reloads when this changes (e.g. after the event is edited) */
  refreshKey?: unknown;
  /** the planner's list is the event's budget lines: called when one is added or changed */
  onBudgetChanged?: () => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  // the service whose "already booked?" form is open
  const [asking, setAsking] = useState<PlanItem | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setFailed(false);
    PlanningService.eventPlan(eventId)
      .then((r) => live && (r.data?.success ? setPlan(r.data.data) : setFailed(true)))
      .catch(() => live && setFailed(true))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [eventId, refreshKey, reload]);

  // on the list first (no amount yet), then ask how it's being covered
  const addToList = async (item: PlanItem) => {
    setAdding(item.category.id);
    try {
      const res = await EventsService.addBudgetItem(eventId, { category: item.category.name, allocated: 0, note: "To book" });
      if (!res.data?.success) throw new Error(res.data?.message);
      const line = res.data.data;
      const listed = { ...item, on_list: true, list_item: { id: line.id, category: line.category, allocated: 0, spent: 0, note: "To book" } };
      setPlan((p) => (p ? { ...p, items: p.items.map((i) => (i.category.id === item.category.id ? listed : i)) } : p));
      onBudgetChanged?.();
      setAsking(listed);
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't add it to your list"));
    } finally {
      setAdding(null);
    }
  };

  const saved = () => {
    setAsking(null);
    setReload((n) => n + 1);
    onBudgetChanged?.();
  };

  return (
    <section aria-labelledby="suggested-services" className="rounded-2xl border border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 p-6 shadow-sm">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="suggested-services" className="text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
          Suggested services
        </h2>
        {plan?.summary && plan.summary.total > 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {plan.summary.covered} of {plan.summary.total} covered
          </p>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="w-5 h-5 animate-spin text-primary" aria-label="Loading suggestions" />
        </div>
      ) : failed || !plan ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">Suggestions aren&apos;t available right now.</p>
      ) : plan.items.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">No suggestions for this event yet.</p>
      ) : (
        <div className="space-y-5">
          {(!plan.event?.type_set || plan.budget == null) && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {!plan.event?.type_set && "Set the event type for a list made for it. "}
              {plan.budget == null && "Add a total budget to see a suggested split."}
            </p>
          )}
          {groupByPriority(plan.items).map((group) => (
            <div key={group.priority}>
              <h3 className="mb-2 text-xs font-semibold text-gray-400">{PRIORITY_LABEL[group.priority]}</h3>
              <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                {group.items.map((item) => (
                  <li key={item.category.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      {item.covered ? (
                        <CheckCircle2 className="mt-0.5 w-5 h-5 flex-shrink-0 text-green-600" aria-hidden="true" />
                      ) : (
                        <Circle className="mt-0.5 w-5 h-5 flex-shrink-0 text-gray-300 dark:text-gray-600" aria-hidden="true" />
                      )}
                      <div className="min-w-0 space-y-1">
                        <p className="font-medium text-gray-900 dark:text-white">
                          {item.category.name}
                          <span
                            className={cn(
                              "ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold",
                              item.covered
                                ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                                : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300",
                            )}
                          >
                            {item.covered && item.covered_by ? `✓ ${COVERED_LABEL[item.covered_by]}` : item.on_list ? "On your list" : "To do"}
                          </span>
                        </p>
                        <p className="text-sm text-gray-500 dark:text-gray-400">{item.why}</p>
                        {item.tip && (
                          <p className="flex items-start gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                            <Lightbulb className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-primary" aria-hidden="true" />
                            {item.tip}
                          </p>
                        )}
                        {item.covered_by === "outside" && item.list_item && (
                          <p className="text-sm text-gray-600 dark:text-gray-300">
                            {[outsideVendor(item.list_item.note), money(item.list_item.spent)].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        {!item.covered && item.suggested_budget != null && (
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Typical: about {money(item.suggested_budget)} ({item.share_percent}% of your budget)
                          </p>
                        )}
                        {!item.covered && (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <BookBy item={item} />
                            <span className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                              <Store className="w-3.5 h-3.5" aria-hidden="true" />
                              {availabilityLabel(item)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-shrink-0 flex-wrap items-center gap-2 pl-8 sm:pl-0">
                      {!readOnly && !item.covered && (
                        <>
                          {item.on_list ? (
                            <button
                              type="button"
                              onClick={() => setAsking(item)}
                              aria-label={`Booked elsewhere: ${item.category.name}`}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-gray-200 dark:border-gray-600 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
                            >
                              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                              Booked elsewhere
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => addToList(item)}
                              disabled={adding === item.category.id}
                              aria-label={`Add to your list: ${item.category.name}`}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-gray-200 dark:border-gray-600 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-60"
                            >
                              {adding === item.category.id ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
                              Add
                            </button>
                          )}
                          <FindVendorsLink item={item} eventId={eventId} />
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {asking && <BookedElsewhereDialog eventId={eventId} item={asking} onClose={() => setAsking(null)} onSaved={saved} />}
    </section>
  );
}

/**
 * After Add (or "Booked elsewhere"): did they already book one outside Vendly? The vendor's name and
 * the price go on their list, and the service is ticked off. Or they find a vendor on Vendly.
 */
function BookedElsewhereDialog({ eventId, item, onClose, onSaved }: { eventId: string; item: PlanItem; onClose: () => void; onSaved: () => void }) {
  const [vendor, setVendor] = useState("");
  const [price, setPrice] = useState("");
  const [saving, setSaving] = useState(false);
  const [booked, setBooked] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !saving && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, onClose]);

  const amount = Number(price.replace(/[$,\s]/g, ""));
  const valid = price.trim() !== "" && Number.isFinite(amount) && amount >= 0;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !item.list_item) return;
    setSaving(true);
    try {
      await EventsService.updateBudgetItem(eventId, item.list_item.id, {
        allocated: amount,
        spent: amount,
        note: vendor.trim() ? `${OUTSIDE_NOTE}: ${vendor.trim()}` : OUTSIDE_NOTE,
      });
      toast.success(`${item.category.name} marked as booked`);
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save it. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const field = "w-full rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2.5 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={`${item.category.name} on your list`} className="w-full max-w-md rounded-2xl bg-white dark:bg-gray-800 p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{item.category.name} is on your list</h3>
        {!booked ? (
          <div className="mt-4 space-y-2">
            <p className="text-sm text-gray-500 dark:text-gray-400">Have you already booked one?</p>
            <button type="button" onClick={() => setBooked(true)} className="w-full rounded-xl border border-gray-200 dark:border-gray-600 px-4 py-3 text-left text-sm font-medium text-gray-900 dark:text-white hover:bg-gray-50 dark:hover:bg-gray-700">
              Yes, I booked one outside Vendly
            </button>
            <FindVendorsLink item={item} eventId={eventId} className="w-full" />
            <button type="button" onClick={onClose} className="w-full px-4 py-2 text-sm font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400">
              Not yet, keep it on my list
            </button>
          </div>
        ) : (
          <form onSubmit={save} className="mt-4 space-y-3">
            <label className="block text-sm text-gray-700 dark:text-gray-300">
              Vendor (optional)
              <input value={vendor} onChange={(e) => setVendor(e.target.value)} maxLength={80} className={`mt-1 ${field}`} placeholder="e.g. Lens & Light Studio" />
            </label>
            <label className="block text-sm text-gray-700 dark:text-gray-300">
              Price
              <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" className={`mt-1 ${field}`} placeholder="$0" required />
            </label>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setBooked(false)} disabled={saving} className="flex-1 rounded-xl border border-gray-200 dark:border-gray-600 px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-200">
                Back
              </button>
              <button type="submit" disabled={!valid || saving} className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}Save
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

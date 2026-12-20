"use client";

import { BookingProtection } from "@/components/marketplace/TrustBadges";
import { useEffect, useState } from "react";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import { X, Calendar, MessageSquare, Loader2, CheckCircle, MapPin, Users, Clock, Minus, Plus } from "lucide-react";
import { BookingService } from "@/service/booking/booking.service";
import {
  ContractsService,
  SignaturePayload,
  apiError,
  browserTimezone,
} from "@/service/contracts/contracts.service";
import SignContractPanel from "@/components/contracts/SignContractPanel";
import SavedCards from "@/components/payments/SavedCards";
import LocationField from "@/components/listing/LocationField";
import TravelFeeQuote from "@/components/marketplace/TravelFeeQuote";
import type { TravelQuote } from "@/lib/travel-fee";
import { InspirationPhotosPicker } from "@/components/bookings/InspirationPhotos";
import { BANK_CLEARING_TEXT, depositRuleText, feeRuleText, isDepositPlan, planText, wholeMoney, type PaymentPlan, type ScheduleLine } from "@/service/payments/payments.service";
import { usePaymentSettings } from "@/hooks/usePaymentSettings";
import { EventToolsService, type EventPayment } from "@/service/events/eventTools.service";
import { toast } from "react-toastify";
import type { AddOn } from "@/service/add-ons/add-ons.service";
import { packagePriceText, perUnit, quantityRangeText } from "@/lib/addons";
import { firstBookableDay, noticeLine, tooSoonMessage } from "@/lib/package-details";
import { choicesPayload, missingChoice, togglePick as toggleChoice, type ChosenCustomization, type Customization, type Picks } from "@/lib/package-options";
import { lengthText } from "@/components/addons/ServiceLengthFields";
import { dayKeyOf, endTimesOn, formatTime, hoursMessage, isOpenDay, otherZone, startTimesOn, summariseHours, withZone, type WorkingHours } from "@/lib/working-hours";

interface Props {
  listing: {
    id: string;
    title: string;
    price: number;
    price_unit: string;
    /** per person / hour / day packages: fewest and most guests, hours or days */
    min_quantity?: number | null;
    max_quantity?: number | null;
    add_ons?: AddOn[];
    fees?: AddOn[];
    /** dropdowns the customer answers ("Style": Knotless…), some with an upcharge */
    customizations?: Customization[];
    vendor?: { id: string; name: string };
    /** the vendor's weekly hours: closed days can't be picked and times stay inside the day's hours */
    working_hours?: WorkingHours | null;
    /** how many hours ahead it must be booked: earlier days can't be picked */
    min_notice_hours?: number | null;
    /** false for venues and packages at the vendor's place: the customer goes to them, so no address is asked */
    needs_service_address?: boolean;
    /** venues, or packages where the vendor asks for it: a guest count is needed to book */
    needs_guest_count?: boolean;
    /** the vendor comes to the customer, but lets them come to the vendor instead (pickup, drop-off) */
    customer_can_come?: boolean;
    /** the package's delivery / travel fee rates (null: none); the fee is worked out from the address */
    travel_fee?: { text: string } | null;
    /** false: the vendor sets how long it runs (service_duration_minutes); the customer picks only a start time */
    customer_sets_duration?: boolean;
    service_duration_minutes?: number | null;
  };
  /** Planner bookings: attach to this event (pre-fills venue and guest count). */
  eventId?: string;
  /** A vendor's quote from chat: the booking is at the quoted price. */
  quote?: { id: string; title: string; amount: number };
  onClose: () => void;
  onBookingCreated?: (bookingId: string) => void;
}

type Step = "details" | "contract" | "sent";

interface Preview {
  title: string;
  body: string;
  content_sha256: string;
  preview_token: string;
  source_pdf_url: string | null;
  consent_text: string;
  missing_message: string | null;
  pricing: {
    price: number;
    service_fee: number;
    total: number;
    plan?: PaymentPlan;
    /** the plan in words, with a package's own deposit numbers */
    plan_label?: string | null;
    schedule?: ScheduleLine[];
    discount?: number;
    promo_code?: string | null;
    quote?: { id: string; title: string; amount: number } | null;
    package?: { label: string; unit: string; quantity: number; unit_price: number; amount: number } | null;
    add_ons?: { add_on_id: string; name: string; label: string; quantity: number; unit_price: number; amount: number }[];
    /** the customizations picked, priced by the server */
    options?: ChosenCustomization[];
    /** the travel fee worked out on the server (null: none applies) */
    travel?: TravelQuote | null;
    /** large bookings (Admin → Settings): 48 hours to fix a failed payment, and a bank account can pay */
    large?: boolean;
    bank_allowed?: boolean;
    payment_due_hours?: number;
    fee_maximum?: number | null;
  };
}

const inputCls =
  "w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white";

/** Combines a date (YYYY-MM-DD) and time (HH:mm) in the browser's time zone into an ISO string. */
const money = (n: number | string) => "$" + Number(n).toFixed(2);

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The next calendar day (YYYY-MM-DD). A calendar day, not 24 hours: clocks-change days are 23 or 25 hours long. */
export function nextDay(date: string) {
  const d = new Date(`${date}T00:00`);
  d.setDate(d.getDate() + 1);
  return ymd(d);
}

export function toIso(date: string, time?: string) {
  if (!date) return undefined;
  // a vendor open until midnight: 24:00 is 00:00 the next day
  if (time === "24:00") return new Date(`${nextDay(date)}T00:00`).toISOString();
  return new Date(`${date}T${time || "00:00"}`).toISOString();
}

export default function BookingModal({ listing, eventId, quote, onClose, onBookingCreated }: Props) {
  const [step, setStep] = useState<Step>("details");
  const [bookingId, setBookingId] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [venue, setVenue] = useState("");
  // the customer comes to the vendor instead (where the package allows it): no address then
  const [comes, setComes] = useState(false);
  const [guests, setGuests] = useState("");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [card, setCard] = useState<string | null>(null);
  const payment = usePaymentSettings();
  // booking for a planner's event their client pays for: the client's card is used, not one picked here
  const [eventPay, setEventPay] = useState<EventPayment | null>(null);
  useEffect(() => {
    if (!eventId) return;
    EventToolsService.overview(eventId)
      .then((r) => setEventPay(r.data?.data?.payment ?? null))
      .catch(() => setEventPay(null));
  }, [eventId]);
  const clientPays = !!eventPay?.client_pays;
  const [promo, setPromo] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  // add-on id -> quantity (1 unless priced "each")
  const [picked, setPicked] = useState<Record<string, number>>({});
  const addOns = listing.add_ons ?? [];
  const fees = listing.fees ?? [];
  const customizations = listing.customizations ?? [];
  const [choices, setChoices] = useState<Picks>({});
  // a quote is the agreed price, so the package isn't counted out by guests or hours
  const unit = quote ? null : perUnit(listing.price_unit);
  const minQ = listing.min_quantity && listing.min_quantity > 0 ? listing.min_quantity : null;
  const maxQ = listing.max_quantity && listing.max_quantity > 0 ? listing.max_quantity : null;
  const range = quote ? null : quantityRangeText(listing.price_unit, minQ, maxQ);
  // the vendor's weekly hours (null = any day, any time)
  const hours = listing.working_hours ?? null;
  const summary = summariseHours(hours);
  // "(Chicago time)" when the vendor's hours are in another zone than the customer's
  const hoursText = summary && withZone(summary, hours);
  // the vendor sets how long it runs (never on hourly packages): the customer picks only a start time
  const vendorLength = unit !== "hour" && listing.customer_sets_duration === false && listing.service_duration_minutes ? listing.service_duration_minutes : null;
  // hourly packages: the booking has to fit the fewest hours inside the day, and not run past the most
  const minMinutes = vendorLength ?? (unit === "hour" && minQ ? minQ * 60 : 30);
  const startOptions = startTimesOn(hours, date, 30, minMinutes);
  const endOptions = endTimesOn(hours, date, startTime)?.filter((t) => {
    if (unit !== "hour" || !startTime) return true;
    const length = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) - (Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3, 5)));
    return length >= minMinutes && (!maxQ || length <= maxQ * 60);
  });
  const [dateError, setDateError] = useState<string | null>(null);
  // minimum notice (quotes too: a quote agrees the price, not the date)
  const notice = listing.min_notice_hours ?? null;
  const firstDay = firstBookableDay(notice);
  // venues and packages at the vendor's place happen there, and so does a booking where the customer comes over: no address to give
  const canCome = listing.needs_service_address !== false && !!listing.customer_can_come;
  const asksAddress = listing.needs_service_address !== false && !(canCome && comes);
  // guests are needed by venues and per person prices (an event's own count counts for venues)
  const guestsRequired = unit === "person" || (!!listing.needs_guest_count && !eventId);

  const pickDate = (value: string) => {
    if (value && hours && !isOpenDay(hours, value)) {
      setDateError(`${hoursMessage(hours, dayKeyOf(value))} Please pick another day.`);
      setDate("");
    } else {
      setDateError(null);
      setDate(value);
    }
    // times are picked again for the new day's hours
    if (hours) {
      setStartTime("");
      setEndTime("");
    }
  };
  const pickStart = (value: string) => {
    setStartTime(value);
    // an end that no longer fits after the new start is cleared
    if (hours && endTime && value && endTime <= value) setEndTime("");
  };

  const togglePick = (a: AddOn) =>
    setPicked((p) => {
      const next = { ...p };
      if (next[a.id]) delete next[a.id];
      else next[a.id] = 1;
      return next;
    });
  const setQty = (a: AddOn, q: number) => {
    const cap = a.max_quantity && a.max_quantity > 0 ? a.max_quantity : 1000;
    setPicked((p) => ({ ...p, [a.id]: Math.max(1, Math.min(cap, q)) }));
  };
  // listing order, so the preview and the request always send the same list
  const pickedList = () =>
    addOns
      .filter((a) => picked[a.id])
      .map((a) => (a.price_unit === "PER_ITEM" ? { add_on_id: a.id, quantity: picked[a.id] } : { add_on_id: a.id }));

  const fields = () => {
    // an end time earlier than the start means the event runs past midnight: it ends the next day
    const pastMidnight = !!endTime && !!startTime && endTime < startTime;
    const endFixed = vendorLength
      ? startTime
        ? new Date(new Date(toIso(date, startTime)!).getTime() + vendorLength * 60_000).toISOString()
        : undefined
      : endTime
        ? toIso(pastMidnight ? nextDay(date) : date, endTime)
        : undefined;
    return {
      listing_id: listing.id,
      vendor_id: listing.vendor!.id,
      scheduled_at: toIso(date, startTime),
      event_start_at: startTime ? toIso(date, startTime) : undefined,
      event_end_at: endFixed,
      venue_address: asksAddress ? venue.trim() || undefined : undefined,
      customer_comes: canCome && comes ? true : undefined,
      guest_count: guests ? Number(guests) : undefined,
      message: message.trim() || undefined,
      event_id: eventId,
      timezone: browserTimezone(),
      payment_method_id: card ?? undefined,
      promo_code: promo.trim() || undefined,
      quote_id: quote?.id,
      add_ons: pickedList().length ? pickedList() : undefined,
      options: choicesPayload(customizations, choices).length ? choicesPayload(customizations, choices) : undefined,
    };
  };

  /** What the package and the picked add-ons need before the contract can be priced. */
  const missingForPrice = (): string | null => {
    const g = guests ? Number(guests) : 0;
    const chosen = addOns.filter((a) => picked[a.id]);
    if (listing.needs_guest_count && !eventId && !(g >= 1)) return "Enter how many guests are coming. The vendor needs a guest count to take the booking.";
    if (unit === "person" || chosen.some((a) => a.price_unit === "PER_PERSON")) {
      if (!(g >= 1)) return unit === "person" ? "Enter how many guests are coming. This package is priced per person." : "Enter how many guests are coming.";
    }
    if (unit === "person" && minQ && g < minQ) return `This package is for at least ${minQ} guests.`;
    if (unit === "person" && maxQ && g > maxQ) return `This package is for up to ${maxQ} guests. Message the vendor about a bigger event.`;
    if (unit === "hour" || chosen.some((a) => a.price_unit === "PER_HOUR")) {
      if (vendorLength && !startTime) return "Add a start time for the add-ons priced by the hour.";
      if (!vendorLength && (!startTime || !endTime)) return unit === "hour" ? "Add a start and end time. This package is priced by the hour." : "Add a start and end time for the add-ons priced by the hour.";
    }
    return null;
  };

  const loadContract = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!listing.vendor) return;
    if (!date) return toast.error("Choose the event date");
    // with working hours, the request has to say when it starts so it can fit the vendor's day
    if (hours && !startTime) return toast.error("Choose a start time within the vendor's hours");
    const tooSoon = tooSoonMessage(notice, new Date(toIso(date, startTime)!));
    if (tooSoon) return toast.error(tooSoon);
    const missing = missingForPrice() ?? missingChoice(customizations, choices);
    if (missing) return toast.error(missing);
    if (clientPays && eventPay?.needs_card) return toast.error("Your client pays the vendors for this event. They need to open the invite and add a card before you can book.");
    if (!card && !clientPays) return toast.error("Add a card first. It is only charged once the vendor accepts.");
    setLoading(true);
    try {
      const res = await ContractsService.bookingPreview(fields());
      const data: Preview = res.data.data;
      if (data.missing_message) {
        toast.error(data.missing_message);
        return;
      }
      setPreview(data);
      setStep("contract");
    } catch (err) {
      toast.error(apiError(err, "Couldn't load the contract"));
    } finally {
      setLoading(false);
    }
  };

  const signAndSend = async (signature: SignaturePayload) => {
    if (!preview) return;
    setLoading(true);
    try {
      const res = await BookingService.create({ ...fields(), preview_token: preview.preview_token, signature }, photos);
      const id: string = res.data.data.id;
      setBookingId(id);
      onBookingCreated?.(id);
      setStep("sent");
    } catch (err: any) {
      const status = err?.response?.status;
      const code = err?.response?.data?.error;
      if (status === 409 && code === "CONTRACT_CHANGED") {
        toast.info("The contract was updated. Please review it again.");
        await loadContract();
      } else if (status === 409 && /already sent/i.test(apiError(err, ""))) {
        // the first try went through (e.g. its answer was lost): signing again would send a second request
        setStep("sent");
      } else if (code === "DATE_UNAVAILABLE" || code === "OUTSIDE_WORKING_HOURS") {
        // the date or time no longer works: back to the details to pick another
        toast.error(apiError(err, "Please pick another time."));
        setPreview(null);
        setStep("details");
      } else {
        toast.error(apiError(err, "Failed to send the booking request"));
      }
    } finally {
      setLoading(false);
    }
  };

  const titles: Record<Step, string> = {
    details: "Book Service",
    contract: "Review & Sign Contract",
    sent: "Request Sent",
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        className={`relative bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full ${
          step === "contract" ? "max-w-2xl" : "max-w-md"
        } max-h-[92vh] overflow-y-auto p-6 z-10`}
      >
        <div className="flex items-start justify-between mb-5">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">{titles[step]}</h2>
            <p className="text-sm text-gray-500 mt-0.5 dark:text-gray-400">{listing.title}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 transition">
            <X className="w-5 h-5" />
          </button>
        </div>

        {step === "details" && (
          <div className="mb-5 p-4 bg-primary/5 rounded-xl">
            <div className="flex justify-between text-sm">
              <span className="text-gray-600 dark:text-gray-300">{quote ? `Quote: ${quote.title}` : "Service price"}</span>
              <span className="font-bold text-gray-900 dark:text-white">
                {quote ? `$${quote.amount.toFixed(2)}` : unit ? packagePriceText(listing.price, listing.price_unit) : <>${Number(listing.price).toFixed(2)}{listing.price_unit && listing.price_unit !== "fixed" ? ` / ${listing.price_unit}` : ""}</>}
              </span>
            </div>
            {range && <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">{range}</p>}
            <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">A Vendly Protection fee ({feeRuleText(payment)}) is added. You&apos;ll see the total in the contract.</p>
          </div>
        )}
        {step === "contract" && preview?.pricing && (
          <div className="mb-4 p-4 bg-primary/5 rounded-xl text-sm space-y-1">
            {preview.pricing.package && (
              <div className="flex justify-between gap-3 text-gray-700 dark:text-gray-300">
                <span>{preview.pricing.package.unit === "fixed" && !preview.pricing.quote ? "Package" : preview.pricing.package.label}</span>
                <span>{money(preview.pricing.package.amount)}</span>
              </div>
            )}
            {preview.pricing.options?.map((g) => (
              <div key={g.group_id} className="flex justify-between gap-3 text-gray-700 dark:text-gray-300">
                <span>
                  {g.title}: {g.options.map((o) => o.label).join(", ")}
                </span>
                <span>{g.amount > 0 ? `+${money(g.amount)}` : "Included"}</span>
              </div>
            ))}
            {preview.pricing.add_ons?.map((a) => (
              <div key={a.add_on_id} className="flex justify-between gap-3 text-gray-700 dark:text-gray-300">
                <span>{a.label}</span>
                <span>{money(a.amount)}</span>
              </div>
            ))}
            {preview.pricing.travel && (
              <div className="flex justify-between gap-3 text-gray-700 dark:text-gray-300" data-testid="travel-line">
                <span>Travel fee{preview.pricing.travel.fee != null ? ` (${preview.pricing.travel.label})` : ""}</span>
                <span>{preview.pricing.travel.fee != null ? money(preview.pricing.travel.fee) : "Not worked out yet"}</span>
              </div>
            )}
            {preview.pricing.travel?.message && <p className="text-xs text-amber-700 dark:text-amber-300">{preview.pricing.travel.message}</p>}
            {!!preview.pricing.discount && <div className="flex justify-between text-green-600"><span>Promo {preview.pricing.promo_code}</span><span>-{money(preview.pricing.discount)}</span></div>}
            <div className="flex justify-between"><span>Vendor price</span><span>{money(preview.pricing.price)}</span></div>
            <div className="flex justify-between"><span>Vendly Protection fee</span><span>{money(preview.pricing.service_fee)}</span></div>
            <div className="flex justify-between font-bold"><span>Total</span><span>{money(preview.pricing.total)}</span></div>
            {preview.pricing.plan && <p className="text-xs text-primary pt-2">{planText(preview.pricing.plan, preview.pricing.plan_label)}</p>}
            {preview.pricing.schedule?.map((line, i) => (
              <div key={i} className="flex justify-between text-xs text-gray-600 dark:text-gray-300">
                <span>{line.label} · {i === 0 && !line.capture_manually ? "when the vendor accepts" : line.after_service ? "after the service, when you confirm the work" : new Date(line.due_at).toLocaleDateString()}</span>
                <span>{money(line.amount)}</span>
              </div>
            ))}
            <p className="text-xs text-gray-500 pt-1 dark:text-gray-400">You pay after the vendor accepts and signs. Vendly holds the money until the service is done.</p>
            {isDepositPlan(preview.pricing.plan) && <p className="text-xs text-amber-700 dark:text-amber-300" data-testid="deposit-rule">{depositRuleText(payment.large_payment_threshold)}</p>}
            {preview.pricing.bank_allowed && !clientPays && (
              <div className="pt-3 space-y-2 border-t border-primary/10 mt-2" data-testid="bank-option">
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  This booking is {wholeMoney(payment.large_payment_threshold ?? 5000)} or more, so you can pay from a bank account instead of a card. Bank payments take {BANK_CLEARING_TEXT} to clear and show as Processing until then.
                </p>
                <SavedCards selected={card} onSelect={setCard} allowBank />
              </div>
            )}
          </div>
        )}

        {step === "details" && (
          <form onSubmit={loadContract} className="space-y-4">
            <div>
              <label htmlFor="event-date" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                <Calendar className="w-4 h-4 inline mr-1" />
                Event date
              </label>
              {hours ? (
                <DatePicker
                  id="event-date"
                  selected={date ? new Date(`${date}T12:00:00`) : null}
                  onChange={(d: Date | null) => pickDate(d ? ymd(d) : "")}
                  // the vendor's closed days can't be picked
                  filterDate={(d: Date) => isOpenDay(hours, d)}
                  minDate={firstDay}
                  dateFormat="yyyy-MM-dd"
                  placeholderText="Pick a day the vendor works"
                  required
                  autoComplete="off"
                  ariaDescribedBy="event-date-hours"
                  wrapperClassName="w-full"
                  className={inputCls}
                />
              ) : (
                <input
                  id="event-date"
                  type="date"
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  min={ymd(firstDay)}
                  className={inputCls}
                />
              )}
              {hoursText && (
                <p id="event-date-hours" className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Works {hoursText}
                </p>
              )}
              {noticeLine(notice) && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{noticeLine(notice)}</p>}
              {dateError && (
                <p role="alert" className="text-xs text-red-600 mt-1">
                  {dateError}
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="start-time" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  <Clock className="w-4 h-4 inline mr-1" />
                  Start time
                </label>
                {startOptions ? (
                  <select id="start-time" value={startTime} onChange={(e) => pickStart(e.target.value)} className={inputCls}>
                    <option value="">{startOptions.length ? "Choose" : "Pick a date first"}</option>
                    {startOptions.map((t) => (
                      <option key={t} value={t}>{formatTime(t)}</option>
                    ))}
                  </select>
                ) : (
                  <input id="start-time" type="time" value={startTime} disabled={!!hours && !date} onChange={(e) => setStartTime(e.target.value)} className={inputCls} />
                )}
              </div>
              {vendorLength ? (
                <div>
                  <p className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">Length</p>
                  <p className="text-sm text-gray-700 dark:text-gray-300 py-2.5" data-testid="vendor-length">
                    {lengthText(vendorLength)}, set by the vendor{startTime ? ` (ends ${new Date(new Date(toIso(date || "2000-01-01", startTime)!).getTime() + vendorLength * 60_000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})` : ""}
                  </p>
                </div>
              ) : (
              <div>
                <label htmlFor="end-time" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  End time
                </label>
                {endOptions ? (
                  <select id="end-time" value={endTime} aria-required={unit === "hour"} disabled={!startTime} onChange={(e) => setEndTime(e.target.value)} className={inputCls}>
                    <option value="">{startTime ? "Choose" : "Pick a start first"}</option>
                    {endOptions.map((t) => (
                      <option key={t} value={t}>{formatTime(t)}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="end-time"
                    type="time"
                    value={endTime}
                    aria-required={unit === "hour"}
                    disabled={!!hours && !date}
                    onChange={(e) => setEndTime(e.target.value)}
                    className={inputCls}
                  />
                )}
              </div>
              )}
              {hours && date && (otherZone(hours) ? isOpenDay(hours, date) : hours[dayKeyOf(date)]) && (
                <p className="col-span-2 text-xs text-gray-500 dark:text-gray-400 -mt-1">{hoursMessage(hours, dayKeyOf(date))}</p>
              )}
              {unit === "hour" && (
                <p className="col-span-2 text-xs text-gray-500 dark:text-gray-400 -mt-1">
                  Priced by the hour, so add start and end times{range ? ` (${range})` : ""}.
                </p>
              )}
            </div>
            {canCome && (
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={comes}
                  onChange={(e) => setComes(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                />
                <span className="text-sm">
                  <span className="block font-medium text-gray-700 dark:text-gray-300">I&apos;ll come to the vendor</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">For a pickup or drop-off. No address needed: you&apos;ll see where to go once they accept.</span>
                </span>
              </label>
            )}
            {asksAddress ? (
              <div>
                <label htmlFor="venue" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  <MapPin className="w-4 h-4 inline mr-1" />
                  Venue address{eventId ? " (defaults to your event's venue)" : ""}
                </label>
                <LocationField value={{ label: venue }} onChange={(p) => setVenue(p.label)} inputId="venue" maxLength={500} street />
                {listing.travel_fee && <TravelFeeQuote listingId={listing.id} address={venue} termsText={listing.travel_fee.text} />}
              </div>
            ) : (
              <p className="flex gap-2 text-sm text-gray-600 dark:text-gray-300 rounded-xl bg-gray-50 dark:bg-gray-900/40 px-3 py-2.5">
                <MapPin className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden />
                <span>
                  {comes ? "You're going to" : "This happens at"} {listing.vendor?.name ?? "the vendor"}&apos;s place, so there&apos;s no address to add. You&apos;ll see the full address once they accept.
                </span>
              </p>
            )}
            <div>
              <label htmlFor="guests" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                <Users className="w-4 h-4 inline mr-1" />
                Guest count{guestsRequired ? " (required)" : ""}
              </label>
              <input
                id="guests"
                type="number"
                min={1}
                aria-required={guestsRequired}
                aria-describedby={unit === "person" && range ? "guests-hint" : undefined}
                value={guests}
                onChange={(e) => setGuests(e.target.value)}
                className={inputCls}
              />
              {unit === "person" && range && <p id="guests-hint" className="text-xs text-gray-500 dark:text-gray-400 mt-1">This package is for {range}.</p>}
            </div>
            {customizations.map((g) => {
              const picked = choices[g.id] ?? [];
              const id = `custom-${g.id}`;
              return g.max_select <= 1 ? (
                <div key={g.id}>
                  <label htmlFor={id} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    {g.title}
                    {g.required ? " (required)" : " (optional)"}
                  </label>
                  <select
                    id={id}
                    aria-required={g.required}
                    value={picked[0] ?? ""}
                    onChange={(e) => setChoices((c) => ({ ...c, [g.id]: e.target.value ? [e.target.value] : [] }))}
                    className={inputCls}
                  >
                    <option value="">{g.required ? "Choose one" : "No preference"}</option>
                    {g.options.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                        {o.price_text ? ` (${o.price_text})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <fieldset key={g.id} className="space-y-2" aria-required={g.required}>
                  <legend className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    {g.title} · Pick up to {g.max_select}
                    {g.required ? " (required)" : " (optional)"}
                  </legend>
                  {g.options.map((o) => {
                    const on = picked.includes(o.id);
                    const full = !on && picked.length >= g.max_select;
                    return (
                      <label key={o.id} className={`flex items-center gap-3 p-2.5 rounded-xl border text-sm ${on ? "border-primary bg-primary/5" : "border-gray-200 dark:border-gray-700"} ${full ? "opacity-50" : "cursor-pointer"}`}>
                        <input type="checkbox" checked={on} disabled={full} onChange={() => setChoices((c) => toggleChoice(c, g, o.id))} className="w-4 h-4 accent-primary" />
                        <span className="flex-1 text-gray-900 dark:text-white">{o.label}</span>
                        {o.price_text && <span className="text-gray-600 dark:text-gray-300 whitespace-nowrap">{o.price_text}</span>}
                      </label>
                    );
                  })}
                </fieldset>
              );
            })}
            {addOns.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">Add-ons (optional)</legend>
                {addOns.map((a) => {
                  const on = !!picked[a.id];
                  const cap = a.max_quantity && a.max_quantity > 0 ? a.max_quantity : 1000;
                  return (
                    <div key={a.id} className={`p-3 rounded-xl border ${on ? "border-primary bg-primary/5" : "border-gray-200 dark:border-gray-700"}`}>
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input type="checkbox" checked={on} onChange={() => togglePick(a)} className="w-4 h-4 mt-0.5 accent-primary" />
                        <span className="flex-1 min-w-0">
                          <span className="flex justify-between gap-2 text-sm">
                            <span className="font-medium text-gray-900 dark:text-white">{a.name}</span>
                            <span className="text-gray-600 dark:text-gray-300 whitespace-nowrap">{a.price_text}</span>
                          </span>
                          {a.description && <span className="block text-xs text-gray-500 dark:text-gray-400">{a.description}</span>}
                        </span>
                      </label>
                      {on && a.price_unit === "PER_ITEM" && (
                        <div className="flex items-center gap-3 mt-2 ml-7" role="group" aria-label={`How many ${a.name}`}>
                          <button type="button" aria-label={`Fewer ${a.name}`} disabled={picked[a.id] <= 1} onClick={() => setQty(a, picked[a.id] - 1)} className="w-8 h-8 rounded-full border border-gray-200 dark:border-gray-700 flex items-center justify-center disabled:opacity-40">
                            <Minus className="w-4 h-4" />
                          </button>
                          <span aria-live="polite" className="min-w-6 text-center text-sm font-semibold text-gray-900 dark:text-white">{picked[a.id]}</span>
                          <button type="button" aria-label={`More ${a.name}`} disabled={picked[a.id] >= cap} onClick={() => setQty(a, picked[a.id] + 1)} className="w-8 h-8 rounded-full border border-gray-200 dark:border-gray-700 flex items-center justify-center disabled:opacity-40">
                            <Plus className="w-4 h-4" />
                          </button>
                          {a.max_quantity ? <span className="text-xs text-gray-500 dark:text-gray-400">up to {a.max_quantity}</span> : null}
                        </div>
                      )}
                    </div>
                  );
                })}
              </fieldset>
            )}
            {fees.length > 0 && (
              <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/40 text-xs text-gray-600 dark:text-gray-300">
                <p className="font-medium text-gray-700 dark:text-gray-200">Possible fees after the service</p>
                <p>{fees.map((f) => `${f.name} (${f.price_text})`).join(" · ")}</p>
                <p className="mt-1 text-gray-500 dark:text-gray-400">Only charged if they apply, and only after you approve each one.</p>
              </div>
            )}
            <div>
              <label htmlFor="comments" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                <MessageSquare className="w-4 h-4 inline mr-1" />
                Booking comments (allergies, special requests)
              </label>
              <textarea
                id="comments"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                maxLength={5000}
                placeholder="These are included in the contract."
                className={`${inputCls} resize-none`}
              />
            </div>
            <InspirationPhotosPicker onChange={setPhotos} />
            <div>
              <label htmlFor="promo" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">Promo code (optional)</label>
              <input id="promo" value={promo} onChange={(e) => setPromo(e.target.value.toUpperCase())} maxLength={50} className={inputCls} />
            </div>
            <div>
              <p className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">Payment method</p>
              {clientPays ? (
                <p className="rounded-xl border border-primary/20 bg-primary/5 px-3 py-2.5 text-sm text-gray-700 dark:text-gray-200" data-testid="client-pays">
                  {eventPay?.needs_card
                    ? "Your client pays the vendors for this event, but hasn't added a card yet. You can send this request once they have."
                    : `Your client pays for this event: their ${eventPay?.client_card ?? "card"} is charged when the vendor accepts.`}
                </p>
              ) : (
                <SavedCards selected={card} onSelect={setCard} />
              )}
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Next you&apos;ll review and sign the vendor&apos;s contract. Your card is charged only after the vendor accepts and signs.
            </p>
            <BookingProtection />

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 px-4 py-3 rounded-xl bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                Review contract
              </button>
            </div>
          </form>
        )}

        {step === "contract" && preview && (
          <SignContractPanel
            title={preview.title}
            body={preview.body}
            contentSha256={preview.content_sha256}
            consentText={preview.consent_text}
            sourcePdfUrl={preview.source_pdf_url}
            submitLabel="Sign & send request"
            busy={loading}
            onSubmit={signAndSend}
            onCancel={() => setStep("details")}
          />
        )}

        {step === "sent" && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-3 bg-green-50 dark:bg-green-900/20 rounded-xl text-green-700 dark:text-green-400 text-sm">
              <CheckCircle className="w-5 h-5 flex-shrink-0" />
              <span>Contract signed and request sent. The vendor will review it and Accept &amp; Sign.</span>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Once the vendor signs, your saved card is charged under the payment plan and you&apos;ll see each payment on the booking page.
            </p>
            <div className="flex gap-3 pt-2">
              {bookingId && (
                <a
                  href={`/bookings/${bookingId}`}
                  className="flex-1 px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 text-center font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition"
                >
                  View contract
                </a>
              )}
              <button onClick={onClose} className="flex-1 px-4 py-3 rounded-xl bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition">
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

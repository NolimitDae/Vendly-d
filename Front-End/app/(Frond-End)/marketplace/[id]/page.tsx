"use client";

import { BookingProtection, TrustBadges, type VendorTrust } from "@/components/marketplace/TrustBadges";
import { isLoggedIn as hasSession } from "@/lib/session";
import { signUpToBook } from "@/lib/returnTo";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { MarketplaceService } from "@/service/marketplace/marketplace.service";
import Image from "next/image";
import Link from "next/link";
import {
  Star,
  MapPin,
  Clock,
  Calendar,
  CheckCircle,
  ChevronLeft,
  Store,
  Heart,
  CalendarPlus,
  X,
  Loader2,
} from "lucide-react";
import BookingModal from "@/components/marketplace/BookingModal";
import { ChatService } from "@/service/chat/chat.service";
import ReviewList from "@/components/marketplace/ReviewList";
import { SavedListingsService } from "@/service/savedListings/savedListings.service";
import { AuthService } from "@/service/auth/auth.service";
import { EventsService } from "@/service/events/events.service";
import { toast } from "react-toastify";
import { cn } from "@/lib/utils";
import { perUnit, quantityRangeText } from "@/lib/addons";
import type { AddOn } from "@/service/add-ons/add-ons.service";
import { summariseHours, withZone, type WorkingHours } from "@/lib/working-hours";
import { noticeLine } from "@/lib/package-details";
import { dateOnly } from "@/lib/date-only";
import { depositRuleText, isDepositPlan } from "@/service/payments/payments.service";
import { usePaymentSettings } from "@/hooks/usePaymentSettings";
import TestBadge from "@/components/marketplace/TestBadge";
import ShareButton from "@/components/marketplace/ShareButton";
import DosDontsList from "@/components/listing/DosDontsList";
import type { Customization } from "@/lib/package-options";
import { ListingPageSkeleton } from "@/components/marketplace/PageSkeletons";
import PhotoViewer from "@/components/shared/PhotoViewer";
import MessageButton from "@/components/chat/MessageButton";

interface Listing {
  id: string;
  title: string;
  description: string;
  price: number;
  price_unit: string;
  /** per person / hour / day packages: fewest and most guests, hours or days */
  min_quantity?: number | null;
  max_quantity?: number | null;
  add_ons?: AddOn[];
  fees?: AddOn[];
  /** dropdowns customers answer when booking ("Style": Knotless…) */
  customizations?: Customization[];
  /** the vendor's instructions for using the equipment */
  dos?: string[] | null;
  donts?: string[] | null;
  /** from the vendor's contract for this package */
  cancellation_policy?: { key: string; label: string; text: string } | null;
  /** the payment plan a booking would use (deposit plans keep the deposit when the customer cancels) */
  effective_payment_plan?: string | null;
  /** the plan in words, with a package's own deposit numbers */
  payment_plan_label?: string | null;
  /** "What's included" lines, and how many hours ahead it must be booked */
  included_items?: string[] | null;
  min_notice_hours?: number | null;
  images: string[];
  tags: string[];
  location?: string;
  service_radius_miles?: number | null;
  /** the delivery / travel fee rates (null: none), worked out per booking from the customer's address */
  travel_fee?: { free_miles: number; per_mile: number; base_fee: number; round_trip: boolean; text: string } | null;
  availability?: string;
  /** the vendor's weekly hours (null = any day, any time) and a short line like "Mon–Fri 9am–5pm" */
  working_hours?: WorkingHours | null;
  working_hours_summary?: string | null;
  delivery_time?: number;
  avg_rating?: number;
  category?: { id: string; name: string };
  sub_category?: { id: string; name: string };
  vendor?: {
    id: string;
    name: string;
    avatar_url?: string;
    created_at: string;
    vendorProfile?: { business_name?: string; about_me?: string; license_status?: string };
  };
  reviews?: unknown[];
  _count?: { reviews: number; bookings: number };
  /** ID check and usual reply time */
  trust?: VendorTrust | null;
  /** a test vendor's package (Admin → Settings → Test vendors) */
  is_test?: boolean;
}

interface EventOption {
  id: string;
  name: string;
  date?: string;
  status: string;
}

interface BlockedDate {
  id: string;
  start_date: string;
  end_date: string;
  reason?: string;
}

export default function ListingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const paymentSettings = usePaymentSettings();
  const [activeImage, setActiveImage] = useState(0);
  // the photo shown full size (tap the main photo)
  const [viewing, setViewing] = useState(false);
  const [showBooking, setShowBooking] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [savingToggle, setSavingToggle] = useState(false);
  const [blockedDates, setBlockedDates] = useState<BlockedDate[]>([]);
  const isLoggedIn = hasSession();

  // back from signing up or logging in to book: open the booking form they were after, once
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("book") !== "1") return;
    q.delete("book");
    window.history.replaceState(null, "", window.location.pathname + (q.size ? `?${q}` : ""));
    if (hasSession()) setShowBooking(true);
  }, []);

  // Event planner state
  const [userType, setUserType] = useState<string | null>(null);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [showAddToEvent, setShowAddToEvent] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState("");
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [pendingBookingId, setPendingBookingId] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ id: string; title: string; amount: number } | null>(null);

  // Accepting a vendor's quote in chat lands here with ?quote=ID: open the booking at that price
  useEffect(() => {
    const quoteId = new URLSearchParams(window.location.search).get("quote");
    if (!quoteId) return;
    ChatService.getQuote(quoteId)
      .then((res) => {
        const q = res.data?.data;
        if (!q || q.listing?.id !== id) return;
        if (q.status !== "PENDING") return toast.info("That quote is no longer open.");
        setQuote({ id: q.id, title: q.title, amount: q.amount });
        if (q.event_id) setSelectedEventId(q.event_id);
        setShowBooking(true);
      })
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    if (!id) return;
    MarketplaceService.getListing(id)
      .then((res) => {
        if (res.data?.success) setListing(res.data.data);
      })
      .finally(() => setLoading(false));
    MarketplaceService.getBlockedDates(id)
      .then((res) => {
        if (res.data?.success) setBlockedDates(res.data.data ?? []);
      })
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    if (!isLoggedIn || !id) return;
    SavedListingsService.getSavedIds()
      .then((res) => {
        if (res.data?.success && Array.isArray(res.data.data)) {
          setIsSaved(res.data.data.includes(id));
        }
      })
      .catch(() => {});
  }, [id, isLoggedIn]);

  // Load user type once
  useEffect(() => {
    if (!isLoggedIn) return;
    AuthService.me()
      .then((res) => {
        if (res.data?.success) setUserType(res.data.data.type);
      })
      .catch(() => {});
  }, [isLoggedIn]);

  // Fetch events when EP opens the modal
  const openAddToEventModal = async () => {
    setShowAddToEvent(true);
    if (events.length > 0) return;
    setLoadingEvents(true);
    try {
      const res = await EventsService.list({ limit: 50 });
      if (res.data?.success) {
        const active = (res.data.data as EventOption[]).filter(
          (e) => !["COMPLETED", "CANCELLED"].includes(e.status),
        );
        setEvents(active);
        // arriving from "Find vendors" on an event's suggested services (?event=ID): that event first
        const fromLink = new URLSearchParams(window.location.search).get("event");
        const preferred = active.find((e) => e.id === fromLink) ?? active[0];
        if (preferred) setSelectedEventId(preferred.id);
      }
    } catch {
      toast.error("Failed to load events");
    } finally {
      setLoadingEvents(false);
    }
  };

  // The booking is attached to the selected event when the signed request is created
  const handleBookingCreated = () => {
    setPendingBookingId("linked");
  };

  const handleBookingModalClose = () => {
    setShowBooking(false);
    if (pendingBookingId && selectedEventId) toast.success("Vendor added to your event!");
    setPendingBookingId(null);
    setSelectedEventId("");
    setShowAddToEvent(false);
  };

  const toggleSave = async () => {
    if (!isLoggedIn) { toast.info("Log in to save listings"); return; }
    setSavingToggle(true);
    const wasSaved = isSaved;
    setIsSaved(!wasSaved);
    try {
      if (wasSaved) {
        await SavedListingsService.remove(id);
        toast.success("Removed from saved listings");
      } else {
        await SavedListingsService.save(id);
        toast.success("Saved to your favourites");
      }
    } catch {
      setIsSaved(wasSaved);
      toast.error("Failed to update saved listings");
    } finally {
      setSavingToggle(false);
    }
  };

  if (loading) return <ListingPageSkeleton />;

  if (!listing) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center text-gray-400">
        <p className="text-xl font-medium">Listing not found</p>
        <Link href="/marketplace" className="mt-4 text-primary hover:underline">
          Back to marketplace
        </Link>
      </div>
    );
  }

  const isEventPlanner = isLoggedIn && userType === "EVENT_PLANNER";

  return (
    <div className="min-h-screen py-8 px-4 md:px-8">
      <div className="max-w-6xl mx-auto">
        {/* Back */}
        <button
          onClick={() => router.back()}
          className="flex items-center gap-1 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 mb-6 transition dark:text-gray-400"
        >
          <ChevronLeft className="w-4 h-4" />
          Back
        </button>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left column: images + details */}
          <div className="lg:col-span-2 space-y-6">
            {/* Image gallery */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl overflow-hidden">
              <div className="relative h-80 md:h-96 bg-gray-100 dark:bg-gray-700">
                {listing.images?.[activeImage] ? (
                  <button type="button" onClick={() => setViewing(true)} className="absolute inset-0 cursor-zoom-in" aria-label="View the photo full size">
                    <Image
                      src={listing.images[activeImage]}
                      alt={listing.title}
                      fill
                      className="object-cover"
                    />
                  </button>
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-6xl">🖼️</div>
                )}
              </div>
              {viewing && (
                <PhotoViewer photos={listing.images} index={activeImage} onIndex={setActiveImage} onClose={() => setViewing(false)} title={listing.title} />
              )}
              {listing.images.length > 1 && (
                <div className="flex gap-2 p-3 overflow-x-auto">
                  {listing.images.map((img, i) => (
                    <button
                      key={i}
                      onClick={() => setActiveImage(i)}
                      className={`relative flex-shrink-0 w-16 h-16 rounded-lg overflow-hidden border-2 transition ${
                        activeImage === i ? "border-primary" : "border-transparent"
                      }`}
                    >
                      <Image src={img} alt="" fill className="object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Title + meta */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl p-6">
              <div className="flex flex-wrap gap-2 mb-3">
                {listing.category && (
                  <span className="text-xs bg-primary/10 text-primary px-3 py-1 rounded-full">
                    {listing.category.name}
                  </span>
                )}
                {listing.sub_category && (
                  <span className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 px-3 py-1 rounded-full">
                    {listing.sub_category.name}
                  </span>
                )}
              </div>

              <div className="flex items-start justify-between gap-3">
                <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
                  {listing.title}
                  {listing.is_test && <TestBadge className="ml-2 align-middle" />}
                </h1>
                <div className="flex items-center gap-2 flex-shrink-0">
                <ShareButton
                  icon
                  path={`/marketplace/${listing.id}`}
                  title={listing.title}
                  text={`${listing.title} on Vendly`}
                  label="Share this service"
                />
                <button
                  onClick={toggleSave}
                  disabled={savingToggle}
                  aria-label={isSaved ? "Remove from saved" : "Save listing"}
                  className={cn(
                    "flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center transition border",
                    isSaved
                      ? "bg-red-500 border-red-500 text-white"
                      : "border-gray-200 dark:border-gray-700 text-gray-400 hover:border-red-400 hover:text-red-500",
                  )}
                >
                  <Heart className={cn("w-5 h-5", isSaved && "fill-current")} />
                </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 mt-3 text-sm text-gray-500 dark:text-gray-400">
                {listing.avg_rating && (
                  <div className="flex items-center gap-1 text-amber-500">
                    <Star className="w-4 h-4 fill-current" />
                    <span className="font-medium">{listing.avg_rating.toFixed(1)}</span>
                    <span className="text-gray-400">({listing._count?.reviews} reviews)</span>
                  </div>
                )}
                {listing.location && (
                  <div className="flex items-center gap-1">
                    <MapPin className="w-4 h-4" />
                    {listing.location}
                    {listing.service_radius_miles ? ` · travels up to ${listing.service_radius_miles} mi` : ""}
                  </div>
                )}
                {listing.delivery_time && (
                  <div className="flex items-center gap-1">
                    <Clock className="w-4 h-4" />
                    {listing.delivery_time} day{listing.delivery_time !== 1 ? "s" : ""} delivery
                  </div>
                )}
              </div>

              <p className="mt-4 text-gray-600 dark:text-gray-300 leading-relaxed whitespace-pre-wrap">
                {listing.description}
              </p>

              {!!listing.included_items?.length && (
                <div className="mt-4">
                  <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-2">What&apos;s included</h3>
                  <ul className="space-y-1.5">
                    {listing.included_items.map((item, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm text-gray-600 dark:text-gray-300">
                        <CheckCircle className="w-4 h-4 text-primary mt-0.5 shrink-0" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {listing.travel_fee && (
                <p className="mt-4 flex items-start gap-2 text-sm text-gray-600 dark:text-gray-300" data-testid="travel-fee-terms">
                  <MapPin className="w-4 h-4 mt-0.5 text-primary flex-shrink-0" />
                  <span>Travel fee: {listing.travel_fee.text}. You&apos;ll see yours when you enter the address.</span>
                </p>
              )}

              {noticeLine(listing.min_notice_hours) && (
                <p className="mt-4 flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
                  <Calendar className="w-4 h-4 text-primary" />
                  {noticeLine(listing.min_notice_hours)}
                </p>
              )}

              {listing.tags?.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-4">
                  {listing.tags.map((tag) => (
                    <span key={tag} className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 px-2 py-1 rounded-full">
                      #{tag}
                    </span>
                  ))}
                </div>
              )}

              {listing.working_hours && (
                <div className="mt-4 p-4 bg-primary/5 rounded-xl">
                  <div className="flex items-center gap-2 text-gray-900 dark:text-white text-sm font-medium mb-1">
                    <Clock className="w-4 h-4 text-primary" />
                    Working hours
                  </div>
                  <p className="text-sm text-gray-600 dark:text-gray-300">Works {withZone(listing.working_hours_summary ?? summariseHours(listing.working_hours) ?? "", listing.working_hours)}</p>
                </div>
              )}

              {listing.availability && (
                <div className="mt-4 p-4 bg-green-50 dark:bg-green-900/20 rounded-xl">
                  <div className="flex items-center gap-2 text-green-700 dark:text-green-400 text-sm font-medium mb-1">
                    <Calendar className="w-4 h-4" />
                    Availability
                  </div>
                  <p className="text-sm text-green-600 dark:text-green-300">{listing.availability}</p>
                </div>
              )}
            </div>

            {/* Customizations: the customer answers these when booking */}
            {!!listing.customizations?.length && (
              <section aria-labelledby="customizations-heading" className="bg-white dark:bg-gray-800 rounded-2xl p-6">
                <h3 id="customizations-heading" className="font-semibold text-gray-900 dark:text-white">Customizations available</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">You choose these when you book.</p>
                <div className="space-y-4">
                  {listing.customizations.map((g) => (
                    <div key={g.id}>
                      <p className="text-sm font-medium text-gray-900 dark:text-white">
                        {g.title}
                        <span className="ml-2 text-xs font-normal text-gray-500 dark:text-gray-400">
                          {g.max_select > 1 ? `Pick up to ${g.max_select}` : "Pick one"}
                          {g.required ? " · Required" : ""}
                        </span>
                      </p>
                      <ul className="mt-1 divide-y divide-gray-100 dark:divide-gray-700">
                        {g.options.map((o) => (
                          <li key={o.id} className="py-1.5 flex justify-between gap-3 text-sm text-gray-600 dark:text-gray-300">
                            <span>{o.label}</span>
                            {o.price_text && <span className="whitespace-nowrap">{o.price_text}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {(!!listing.dos?.length || !!listing.donts?.length) && (
              <div className="bg-white dark:bg-gray-800 rounded-2xl p-6">
                <DosDontsList dos={listing.dos} donts={listing.donts} />
              </div>
            )}

            {/* Add-ons and fees */}
            {(!!listing.add_ons?.length || !!listing.fees?.length) && (
              <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 space-y-5">
                {!!listing.add_ons?.length && (
                  <section aria-labelledby="addons-heading">
                    <h3 id="addons-heading" className="font-semibold text-gray-900 dark:text-white">Add-ons</h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">Pick any of these when you book.</p>
                    <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                      {listing.add_ons.map((a) => (
                        <li key={a.id} className="py-2.5 flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium text-gray-900 dark:text-white">{a.name}</p>
                            {a.description && <p className="text-xs text-gray-500 dark:text-gray-400">{a.description}</p>}
                          </div>
                          <span className="text-sm text-gray-700 dark:text-gray-300 whitespace-nowrap">{a.price_text}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {!!listing.fees?.length && (
                  <section aria-labelledby="fees-heading">
                    <h3 id="fees-heading" className="font-semibold text-gray-900 dark:text-white">Possible fees after the service</h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                      These are only charged if they apply. The vendor sends each one with a reason, and you approve it before you pay.
                    </p>
                    <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                      {listing.fees.map((f) => (
                        <li key={f.id} className="py-2.5 flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium text-gray-900 dark:text-white">{f.name}</p>
                            {f.description && <p className="text-xs text-gray-500 dark:text-gray-400">{f.description}</p>}
                          </div>
                          <span className="text-sm text-gray-700 dark:text-gray-300 whitespace-nowrap">{f.price_text}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )}
            {listing.cancellation_policy && (
              <section aria-labelledby="policy-heading" className="space-y-1">
                <h3 id="policy-heading" className="font-semibold text-gray-900 dark:text-white">
                  Cancellation policy: {listing.cancellation_policy.label}
                </h3>
                <p className="text-sm text-gray-600 dark:text-gray-300">{listing.cancellation_policy.text}</p>
                {listing.effective_payment_plan === "DEPOSIT_CUSTOM" && listing.payment_plan_label && <p className="text-sm text-gray-600 dark:text-gray-300">How you pay: {listing.payment_plan_label}.</p>}
                {isDepositPlan(listing.effective_payment_plan) && <p className="text-sm text-amber-700 dark:text-amber-300" data-testid="deposit-rule">{depositRuleText(paymentSettings.large_payment_threshold)}</p>}
                <p className="text-xs text-gray-500 dark:text-gray-400">The Vendly Protection fee isn’t refunded when you cancel. If the vendor cancels, you get everything back.</p>
              </section>
            )}

            {/* Blocked dates */}
            {blockedDates.length > 0 && (
              <div className="bg-white dark:bg-gray-800 rounded-2xl p-6">
                <div className="flex items-center gap-2 mb-3">
                  <Calendar className="w-5 h-5 text-red-500" />
                  <h3 className="font-semibold text-gray-900 dark:text-white">Unavailable Dates</h3>
                </div>
                <div className="space-y-2">
                  {blockedDates.map((b) => (
                    <div key={b.id} className="flex items-center justify-between text-sm px-3 py-2 bg-red-50 dark:bg-red-900/20 rounded-lg">
                      <span className="text-red-700 dark:text-red-300 font-medium">
                        {dateOnly(b.start_date).toLocaleDateString()} – {dateOnly(b.end_date).toLocaleDateString()}
                      </span>
                      {b.reason && <span className="text-red-500 text-xs">{b.reason}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Reviews */}
            {listing.id && <ReviewList listingId={listing.id} />}
          </div>

          {/* Right column: pricing + vendor */}
          <div className="space-y-4">
            {/* Pricing card */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 shadow-sm sticky top-24">
              <div className="text-3xl font-bold text-gray-900 dark:text-white">
                ${Number(listing.price).toFixed(2)}
                {listing.price_unit && listing.price_unit !== "fixed" && (
                  <span className="text-base font-normal text-gray-400 ml-1">/ {listing.price_unit}</span>
                )}
              </div>
              {quantityRangeText(listing.price_unit, listing.min_quantity, listing.max_quantity) && (
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  {quantityRangeText(listing.price_unit, listing.min_quantity, listing.max_quantity)}
                </p>
              )}
              {perUnit(listing.price_unit) && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {listing.price_unit === "person" ? "Priced per guest." : listing.price_unit === "hour" ? "Priced by the hour." : "Priced by the day."} You&apos;ll see the total before you sign.
                </p>
              )}

              <div className="mt-4 space-y-2 text-sm text-gray-500 dark:text-gray-400">
                {listing._count?.bookings !== undefined && (
                  <div className="flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-green-500" />
                    {listing._count.bookings} bookings completed
                  </div>
                )}
              </div>

              {isLoggedIn ? (
                <div className="mt-5 space-y-2">
                  <button
                    onClick={() => setShowBooking(true)}
                    className="w-full bg-primary text-primary-foreground py-3 rounded-xl font-semibold hover:bg-primary/90 transition"
                  >
                    Book Now
                  </button>

                  {isEventPlanner && (
                    <button
                      onClick={openAddToEventModal}
                      className="w-full flex items-center justify-center gap-2 border-2 border-primary text-primary py-3 rounded-xl font-semibold hover:bg-primary/5 transition disabled:opacity-60"
                    >
                      <CalendarPlus className="w-4 h-4" />
                      Add to Event
                    </button>
                  )}
                </div>
              ) : (
                <Link
                  href={signUpToBook(`/marketplace/${id}?book=1`)}
                  className="block w-full mt-5 bg-primary text-primary-foreground py-3 rounded-xl font-semibold text-center hover:bg-primary/90 transition"
                >
                  Book Now
                </Link>
              )}
              <BookingProtection className="mt-4" />
            </div>

            {/* Vendor card */}
            {listing.vendor && (
              <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 shadow-sm">
                <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3 dark:text-gray-400">
                  About the Vendor
                </h3>
                <div className="flex items-center gap-3">
                  {listing.vendor.avatar_url ? (
                    <Image
                      src={listing.vendor.avatar_url}
                      alt={listing.vendor.name}
                      width={48}
                      height={48}
                      className="rounded-full object-cover"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold text-lg">
                      {listing.vendor.name?.[0]?.toUpperCase()}
                    </div>
                  )}
                  <div>
                    <p className="font-semibold text-gray-900 dark:text-white">
                      {listing.vendor.vendorProfile?.business_name || listing.vendor.name}
                    </p>
                    <p className="text-xs text-gray-400">
                      Member since {new Date(listing.vendor.created_at).getFullYear()}
                    </p>
                  </div>
                </div>
                <TrustBadges trust={listing.trust} className="mt-3" />

                {listing.vendor.vendorProfile?.about_me && (
                  <p className="mt-3 text-sm text-gray-600 dark:text-gray-300 line-clamp-3">
                    {listing.vendor.vendorProfile.about_me}
                  </p>
                )}

                {/* questions before booking go to the vendor's messages */}
                <MessageButton userId={listing.vendor.id} name={listing.vendor.vendorProfile?.business_name || listing.vendor.name} label="Message vendor" className="mt-4" />
                <Link
                  href={`/marketplace/vendors/${listing.vendor.id}`}
                  className="flex items-center gap-1 mt-3 text-sm text-primary hover:underline"
                >
                  <Store className="w-4 h-4" />
                  View full profile
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Booking modal */}
      {showBooking && listing && (
        <BookingModal
          listing={listing}
          eventId={selectedEventId || undefined}
          quote={quote ?? undefined}
          onClose={handleBookingModalClose}
          onBookingCreated={selectedEventId ? handleBookingCreated : undefined}
        />
      )}

      {/* Add to Event modal */}
      {showAddToEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 glass-overlay">
          <div className="glass-panel rounded-2xl w-full max-w-sm p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                <CalendarPlus className="w-4 h-4 text-primary" />
                Add to Event
              </h3>
              <button
                onClick={() => { setShowAddToEvent(false); setSelectedEventId(""); }}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              Select an event, then book {listing.title} — it will be linked automatically.
            </p>

            {loadingEvents ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
              </div>
            ) : events.length === 0 ? (
              <div className="text-center py-6">
                <p className="text-sm text-gray-400 mb-3">No active events found.</p>
                <Link
                  href="/event-planner/events/new"
                  className="text-sm text-primary hover:underline"
                >
                  Create your first event →
                </Link>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    Select Event
                  </label>
                  <select
                    value={selectedEventId}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex gap-3">
                  <button
                    onClick={() => { setShowAddToEvent(false); setSelectedEventId(""); }}
                    className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={!selectedEventId}
                    onClick={() => { setShowAddToEvent(false); setShowBooking(true); }}
                    className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition disabled:opacity-60"
                  >
                    Continue to Book
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

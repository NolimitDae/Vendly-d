import { BadgeCheck, Clock, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/** From the API (marketplace vendor-trust.ts): ID checked by Vendly, and how fast the vendor usually replies. */
export interface VendorTrust {
  id_verified?: boolean;
  reply_minutes?: number | null;
  reply_rate?: number | null;
  reply_time_label?: string | null;
}

/** "ID verified" and "Usually replies within an hour". Renders nothing when there's nothing to show. */
export function TrustBadges({ trust, className }: { trust?: VendorTrust | null; className?: string }) {
  if (!trust || (!trust.id_verified && !trust.reply_time_label)) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {trust.id_verified && (
        <span
          title="Vendly checked this vendor's government ID."
          className="inline-flex items-center gap-1 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200 px-2.5 py-1 text-xs font-medium"
        >
          <BadgeCheck className="w-3.5 h-3.5" aria-hidden />
          ID verified
        </span>
      )}
      {trust.reply_time_label && (
        <span
          title="Based on how fast they answered new messages over the last 90 days."
          className="inline-flex items-center gap-1 rounded-full bg-sky-50 text-sky-700 dark:bg-sky-900/40 dark:text-sky-200 px-2.5 py-1 text-xs font-medium"
        >
          <Clock className="w-3.5 h-3.5" aria-hidden />
          Usually replies {trust.reply_time_label}
        </span>
      )}
    </div>
  );
}

/** How Vendly protects a customer's payment. Matches the real flow: the payment is held until the booking is done. */
export function BookingProtection({ className }: { className?: string }) {
  return (
    <div className={cn("flex gap-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-900/20 p-3 text-xs text-gray-600 dark:text-gray-300", className)}>
      <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-300 mt-0.5" aria-hidden />
      <p>
        <span className="font-semibold text-gray-900 dark:text-white">Booking protection.</span> Vendly holds your payment and only pays the
        vendor once your booking is done. If the vendor cancels or doesn&apos;t show up, you get your money back.
      </p>
    </div>
  );
}

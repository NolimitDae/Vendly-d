import { eventDays } from 'src/modules/calendar-sync/busy-days';
import { VENDOR_UNAVAILABLE, vendorIsActive } from 'src/common/helper/active-vendor';
import { hoursZone, outsideWorkingHours, readWorkingHours } from 'src/modules/vendor/working-hours';
import { tooSoonMessage, vendorSetEnd } from 'src/modules/vendor/listing/package-details';
import { assertNotCancelled, CANCELLED_NO_BOOKINGS } from 'src/modules/events/event-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { withJobLock } from 'src/common/helper/job-lock';
import { PaymentPlan, QuoteStatus } from 'prisma/generated/enums';
import { buildSchedule, depositContractSentence, depositTermsOf, eventLinkedDueAt, planLabel, rebasedAmounts, securityHoldAt } from 'src/modules/payments/payment-schedule';
import { platformServiceFee } from 'src/modules/platform/platform-settings.service';
import { feeMaximum, isLargeTotal } from 'src/modules/platform/fee-config';
import { BANK, bankNotAllowedReason, isBank, paymentMethodType } from 'src/modules/payments/bank-payments';
import { paymentDueRules } from 'src/modules/payments/payment-due';
import { PromoScope, PromoService } from 'src/modules/platform/promo.service';
import { checkRequestPhotos, removeRequestPhotos, storeRequestPhotos } from 'src/modules/booking/request-photos';
import { CustomerCantComeError, customerComesFor, GUEST_COUNT_NEEDED, needsGuestCount, needsServiceAddress, requiredBookingFields, vendorPlaceVenueText } from 'src/modules/booking/booking-place';
import { GeocodeService } from 'src/modules/geo/geocode.service';
import { currentTravelFee, Point, priceTravel, readTravel, repriceTravel, TravelListing, travelOrigin, TravelQuote, travelFeeApplies, TravelRequest, travelSummary, UNPRICED_TEXT } from 'src/modules/booking/travel-fee';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import * as JSZip from 'jszip';
import {
  AddOnKind,
  BookingContractStatus,
  BookingExtraStatus,
  BookingStatus,
  ContractAuditAction,
  ContractSignerRole,
  ListingStatus,
  Prisma,
  UserType,
  VendorContractStatus,
} from 'prisma/generated/client';
import appConfig from 'src/config/app.config';
import { MailService } from 'src/mail/mail.service';
import { PushService } from 'src/modules/push/push.service';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  MergeData,
  buildMergeData,
  buildPricingSchedule,
  contentHash,
  fieldLabel,
  missingFields,
  missingFieldsMessage,
  renderTemplate,
  serviceFeeFor,
  sha256,
} from './contract-merge';
import {
  CertificateSigner,
  PdfValidationError,
  buildDraftPdf,
  buildExecutedPdf,
  decodeSignatureImage,
} from './contract-pdf';
import { CONSENT_TEXT, CONSENT_TEXT_VERSION } from './contract-templates';
import { PrivateStorage, SignedUrl } from './private-storage';
import { ResolvedVendorContract, VendorContractsService } from './vendor-contracts.service';
import { AddOnsService } from 'src/modules/add-ons/add-ons.service';
import { PackageLine, PricingError, eventDayCount, eventHours, packageUnit, priceForPackage, round2 } from 'src/modules/add-ons/pricing';
import { PackageOptionsService } from 'src/modules/add-ons/package-options.service';
import { ChosenGroup, optionScheduleLines, UnitBasis } from 'src/modules/add-ons/package-options';
import { isProposal } from './request-changes';
import { readCustomPlan } from 'src/modules/payments/custom-plan';
import { replaceUnpaidCharges } from 'src/modules/payments/custom-plan-charges';
import { PaymentsService } from 'src/modules/payments/payments.service';
import { BookingExtrasService } from 'src/modules/add-ons/booking-extras.service';
import { readPlanChange } from './payment-plan-change';
import {
  AmendmentChangesDto,
  AmendmentPreviewDto,
  AmendmentRequestDto,
  BookingContractFieldsDto,
  SignatureDto,
  SignedBookingRequestDto,
} from './dto/contracts.dto';

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuthUser {
  userId: string;
  type?: string;
}

type Tx = Prisma.TransactionClient;
const dollars = (n: number) => `$${n.toFixed(2)}`;

/** Why the price can't be amended once money has moved on the booking. */
export const PRICE_LOCKED =
  'Part of this booking has already been paid, so its price can’t be changed with an amendment. To lower it, use Give money back on the booking; to charge more, add an add-on.';

const PENDING_STATUSES: BookingContractStatus[] = [
  BookingContractStatus.DRAFT,
  BookingContractStatus.AWAITING_CUSTOMER,
  BookingContractStatus.AWAITING_CLIENT,
  BookingContractStatus.AWAITING_VENDOR,
];

/** Sent when a signature arrives with a typed name but no drawn signature. */
export const DRAW_SIGNATURE_MESSAGE = 'Please draw your signature to sign.';

/** Accept & Sign while the vendor's suggested changes wait for the customer. */
export const CHANGES_WAITING_MESSAGE =
  'Your suggested changes are waiting for the customer. Withdraw them first if you want to accept the original request.';

/** Signing or declining suggested changes goes through the booking, not the contract endpoints. */
const PROPOSAL_ON_BOOKING = 'These are suggested changes to a booking request. Open the booking to approve or decline them.';

/** Feature flag for the planner's client co-signing contracts (off unless an admin turns it on). */
export const CLIENT_COSIGN_FLAG = 'client_cosign';

const PREVIEW_TTL_MS = 2 * 60 * 60 * 1000;
const HOUR = 3600 * 1000;

const vendorSelect = {
  id: true,
  name: true,
  email: true,
  // no phone: contracts are previewed before a booking exists, and phones are only shared once it's accepted
  vendorProfile: { select: { business_name: true, address: true, saved_signature_key: true } },
} as const;

function tokenSecret() {
  const s = process.env.JWT_SECRET || process.env.APP_KEY;
  if (!s) throw new Error('JWT_SECRET is required');
  return s;
}

/**
 * The service address's map position as the preview found it (null: it couldn't be placed). Carried in the
 * signed preview token so the request is priced on the same position the customer reviewed, without asking
 * the geocoder again (an answer that changed in between would otherwise change the contract).
 */
interface TravelPointClaim {
  a: string;
  p: Point | null;
}

function signPreview(claims: { bid: string; lid: string; uid: string; tp?: TravelPointClaim }) {
  const payload = Buffer.from(JSON.stringify({ ...claims, exp: Date.now() + PREVIEW_TTL_MS, p: 'contract-preview' })).toString('base64url');
  return `${payload}.${createHmac('sha256', tokenSecret()).update(payload).digest('base64url')}`;
}

function verifyPreview(token: string): { bid: string; lid: string; uid: string; tp?: TravelPointClaim } | null {
  const [payload, sig] = (token ?? '').split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return c.p === 'contract-preview' && c.exp > Date.now() ? c : null;
  } catch {
    return null;
  }
}

export function verificationCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}


/** A planner booking for an event their client pays for, before the client has added a card. */
export const CLIENT_CARD_NEEDED = 'Your client pays the vendors for this event. They need to open the invite and add a card before you can book.';
@Injectable()
export class BookingContractsService {
  private readonly logger = new Logger(BookingContractsService.name);

  constructor(
    private prisma: PrismaService,
    private vendorContracts: VendorContractsService,
    private mail: MailService,
    private push: PushService,
    private promos: PromoService,
    private addOns: AddOnsService,
    // a changed venue is put back on the booking map in the background (missing in tests that don't load it)
    @Optional() private geocoder?: GeocodeService,
    // optional only so unit tests can leave it out; Nest always provides it
    @Optional() private packageOptions?: PackageOptionsService,
    // settle a travel fee that changed with the address after payments started (given back, or charged as a fee)
    @Optional() private payments?: PaymentsService,
    @Optional() private extras?: BookingExtrasService,
  ) {}

  // ─── Audit ──────────────────────────────────────────────────────────────

  audit(
    db: Tx | PrismaService,
    e: {
      booking_contract_id?: string | null;
      vendor_contract_id?: string | null;
      actor_id?: string | null;
      actor_role?: string | null;
      action: ContractAuditAction;
      meta?: RequestMeta;
      details?: Prisma.InputJsonValue;
    },
  ) {
    return db.contractAuditEvent.create({
      data: {
        booking_contract_id: e.booking_contract_id ?? null,
        vendor_contract_id: e.vendor_contract_id ?? null,
        actor_id: e.actor_id ?? null,
        actor_role: e.actor_role ?? null,
        action: e.action,
        ip_address: e.meta?.ip ?? null,
        user_agent: e.meta?.userAgent?.slice(0, 1000) ?? null,
        details: e.details,
      },
    });
  }

  // ─── Building contracts ─────────────────────────────────────────────────

  private serviceFee(price: unknown, categoryId?: string | null) {
    return platformServiceFee(price, categoryId);
  }

  /** Listing price after an optional promo code. Throws a friendly 400 for a bad code (or one this customer can't use). */
  private async priceAfterPromo(price: unknown, promoCode: string | null | undefined, customerId: string, scope: PromoScope) {
    const base = Number(price ?? 0);
    if (!promoCode?.trim()) return { price: base, discount: 0, code: null as string | null };
    // a vendor's own code works only on their packages
    const q = await this.promos.quote(promoCode, base, customerId, new Date(), scope);
    return { price: Math.round((base - q.discount) * 100) / 100, discount: q.discount, code: q.code };
  }

  private async loadBookingContext(userId: string, dto: BookingContractFieldsDto) {
    const listing = await this.prisma.vendorListing.findFirst({
      where: { id: dto.listing_id, status: ListingStatus.ACTIVE, deleted_at: null },
      // the category decides what the request asks for (venues: guests, not an address)
      include: { vendor: { select: { ...vendorSelect, status: true, deleted_at: true } }, category: { select: { name: true } } },
    });
    if (!listing) throw new NotFoundException('Listing not found or not active');
    if (listing.vendor_id !== dto.vendor_id) throw new BadRequestException('Vendor ID does not match listing');
    // a suspended vendor can't sign in to answer, so the request would only wait and expire
    if (!vendorIsActive(listing.vendor)) throw new BadRequestException(VENDOR_UNAVAILABLE);
    if (listing.vendor_id === userId) throw new BadRequestException('You cannot book your own listing');

    const customer = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, type: true },
    });
    if (!customer) throw new NotFoundException('User not found');

    let event: {
      id: string; name: string; venue: string | null; guest_count: number | null; client_email: string | null; status: string | null;
      client_pays: boolean; client_payer_id: string | null; client_payment_method_id: string | null;
    } | null = null;
    if (dto.event_id) {
      event = await this.prisma.event.findFirst({
        where: { id: dto.event_id, event_planner_id: userId },
        select: { id: true, name: true, venue: true, guest_count: true, client_email: true, status: true, client_pays: true, client_payer_id: true, client_payment_method_id: true },
      });
      if (!event) throw new ForbiddenException('Event not found');
      // no new vendor bookings for a cancelled event
      assertNotCancelled(event, CANCELLED_NO_BOOKINGS);
      // the client pays: booking waits for their card
      if (event.client_pays && (!event.client_payer_id || !event.client_payment_method_id)) throw new BadRequestException(CLIENT_CARD_NEEDED);
    }

    let vc = await this.vendorContracts.resolveForListing(listing.vendor_id, listing.id);
    if (!vc) {
      // vendors without a contract get the Vendly default; they review it when they Accept & Sign
      await this.vendorContracts.createDefaultFromProfile(listing.vendor_id);
      vc = await this.vendorContracts.resolveForListing(listing.vendor_id, listing.id);
    }
    if (!vc) throw new BadRequestException('This vendor has no contract available.');
    return { listing, customer, event, vc };
  }

  renderFor(
    vc: ResolvedVendorContract,
    data: MergeData,
  ) {
    const source = this.vendorContracts.contractSource(vc);
    const rendered = renderTemplate(source.body, data);
    // Schedule A (price details, add-ons, fees) is part of what both sides sign
    const body = data.pricing_schedule ? `${rendered}\n\n${data.pricing_schedule}` : rendered;
    return {
      title: source.title,
      body,
      required: source.required,
      content_sha256: contentHash(body, vc.file_sha256),
    };
  }

  /** An open quote for this customer, vendor and package; its amount replaces the package price. */
  private async quoteFor(userId: string, dto: BookingContractFieldsDto) {
    if (!dto.quote_id) return null;
    const q = await this.prisma.quote.findUnique({ where: { id: dto.quote_id } });
    if (!q || q.customer_id !== userId) throw new NotFoundException('Quote not found');
    if (q.listing_id !== dto.listing_id || q.vendor_id !== dto.vendor_id) throw new BadRequestException('This quote is for a different package.');
    if (q.status !== QuoteStatus.PENDING) throw new BadRequestException('This quote is no longer open.');
    if (q.expires_at < new Date()) throw new BadRequestException('This quote has expired. Ask the vendor for a new one.');
    return q;
  }

  /**
   * Refuses a date the vendor has blocked for this package, or that their own calendar shows as busy.
   * The apps already grey these days out; this stops a request slipping through anyway (an old app,
   * a calendar that synced since the page loaded). Days are the customer's local days. The vendor's
   * weekly working hours are checked the same way (only for new requests: changes to bookings already
   * made don't come through here).
   */
  private async assertDateOpen(listingId: string, vendorId: string, dto: BookingContractFieldsDto) {
    const start = dto.event_start_at ?? dto.scheduled_at;
    if (!start) return;
    const { first, last } = eventDays(new Date(start), dto.event_end_at ? new Date(dto.event_end_at) : null, dto.timezone);
    const overlaps = { start_date: { lte: last }, end_date: { gte: first } };
    const [blocked, busy, profile] = await Promise.all([
      this.prisma.listingAvailability.findFirst({ where: { listing_id: listingId, ...overlaps }, select: { id: true } }),
      this.prisma.calendarBusyBlock.findFirst({ where: { user_id: vendorId, ...overlaps }, select: { id: true } }),
      this.prisma.vendorProfile.findUnique({ where: { user_id: vendorId }, select: { working_hours: true } }),
    ]);
    if (blocked || busy) {
      throw new ConflictException({
        message: 'The vendor isn’t available on that date. Please pick another day.',
        error: 'DATE_UNAVAILABLE',
      });
    }
    // weekly hours, when the vendor set them: a closed day, or a start/end outside that day's hours,
    // in the vendor's time zone (or, for hours saved before it was kept, a real one from the customer)
    const hours = readWorkingHours(profile?.working_hours);
    if (!hours) return;
    const where = hoursZone(hours, dto.timezone);
    if ('error' in where) throw new BadRequestException({ message: where.error, error: 'UNKNOWN_TIMEZONE' });
    const outside = outsideWorkingHours(
      hours,
      new Date(start),
      dto.event_end_at ? new Date(dto.event_end_at) : null,
      where.zone,
      where.differs ? where.zone : null,
    );
    if (outside) throw new ConflictException({ message: outside, error: 'OUTSIDE_WORKING_HOURS' });
  }

  /**
   * The travel fee for a request (booking/travel-fee.ts), or null when none applies. The address is placed
   * on the map by the server; `known` is where the preview placed it (from its signed token).
   */
  private async travelFor(listing: TravelListing & { vendor_id: string; lat?: number | null; lng?: number | null }, request: TravelRequest, known?: TravelPointClaim) {
    if (!travelFeeApplies(listing, request)) return null;
    const address = request.venue_address?.trim() ?? '';
    const point = known && known.a === address ? known.p : address ? ((await this.geocoder?.point(address)) ?? null) : null;
    return { quote: priceTravel(listing, await this.vendorOrigin(listing.vendor_id, listing), point), point: { a: address, p: point } satisfies TravelPointClaim };
  }

  /**
   * A new address on a booking with a travel fee: the fee worked out again on the rates the booking was
   * priced on, or null when it doesn't change. An address that can't be placed on the map keeps the fee
   * as it was (the vendor can still amend the price).
   */
  private async travelChangeFor(b: { vendor_id: string; customer_comes: boolean; travel_fee: unknown; travel_details: unknown; listing?: { lat?: number | null; lng?: number | null; service_radius_miles?: number | null } | null }, address: string) {
    const stored = readTravel(b.travel_details);
    if (!stored || b.customer_comes) return null;
    const to = (await this.geocoder?.point(address.trim())) ?? null;
    const quote = repriceTravel(stored, await this.vendorOrigin(b.vendor_id, b.listing), to, b.listing?.service_radius_miles);
    // what the customer pays for travel now (the fee in the price, or one already settled for an earlier address)
    const before = currentTravelFee(stored, b.travel_fee);
    if (quote.status !== 'PRICED' || quote.fee === before) return null;
    return { quote, before, fee: quote.fee!, delta: round2(quote.fee! - before) };
  }

  /**
   * How a new travel fee is applied: 'reprice' while nothing is paid and the charges can be re-spread (the
   * price changes); else 'settle': the price keeps its fee and the difference is charged as a fee or given back.
   */
  private async travelMode(db: Tx | PrismaService, bookingId: string): Promise<'reprice' | 'settle'> {
    const locked = await this.assertPriceChangeable(db, bookingId).then(
      () => false,
      () => true,
    );
    if (locked) return 'settle';
    const b = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { payment_plan: true, amount: true, service_fee: true, deposit_percent: true, balance_due_days: true, balance_after_service: true, installments: { where: { kind: 'charge' }, select: { id: true } } } });
    // a custom payment plan's charges can't be re-spread
    const n = b.installments.length;
    if (n && !rebasedAmounts({ plan: b.payment_plan, count: n, price: Number(b.amount ?? 0), serviceFee: Number(b.service_fee ?? 0), terms: b })) return 'settle';
    return 'reprice';
  }

  /** Where the vendor sets off from: their business address, else the package's location. */
  private async vendorOrigin(vendorId: string, listing?: { lat?: number | null; lng?: number | null } | null) {
    const p = await this.prisma.vendorProfile.findUnique({ where: { user_id: vendorId }, select: { business_lat: true, business_lng: true } });
    return travelOrigin(p ? { lat: p.business_lat, lng: p.business_lng } : null, listing);
  }

  /** The live travel fee while a customer types the service address (the request prices it again on its own). */
  async travelQuote(listingId: string, address?: string) {
    const listing = await this.prisma.vendorListing.findFirst({
      where: { id: listingId, status: ListingStatus.ACTIVE, deleted_at: null },
      include: { category: { select: { name: true } } },
    });
    if (!listing) throw new NotFoundException('Listing not found or not active');
    const travel = await this.travelFor(listing, { venue_address: address });
    if (!travel) return { success: true, data: { applies: false } };
    const q = travel.quote;
    return {
      success: true,
      data: {
        applies: true,
        ...q,
        terms_text: travelSummary(listing)?.text ?? null,
        // no address yet is not a failure: the apps just show the rates
        message: !address?.trim() ? null : q.status === 'UNPRICED' ? UNPRICED_TEXT : q.outside_area ? 'This address is further than the vendor usually travels. They may decline or suggest changes.' : null,
      },
    };
  }

  private async prepareForBooking(userId: string, dto: BookingContractFieldsDto, bookingId: string, knownPoint?: TravelPointClaim) {
    const ctx = await this.loadBookingContext(userId, dto);
    // the vendor sets how long the service runs on this package: the request ends that long after it starts
    const setEnd = vendorSetEnd(ctx.listing, dto.event_start_at ?? dto.scheduled_at);
    if (setEnd) dto.event_end_at = new Date(setEnd);
    // the customer comes to the vendor instead, where the package allows it: no service address then
    let customerComes: boolean;
    try {
      customerComes = customerComesFor(ctx.listing, dto.customer_comes);
    } catch (e) {
      if (e instanceof CustomerCantComeError) throw new BadRequestException({ message: e.message, error: 'CUSTOMER_CANT_COME' });
      throw e;
    }
    // a venue takes its booking on how many guests are coming (an event's own count does too)
    if (needsGuestCount(ctx.listing) && !(Number(dto.guest_count ?? ctx.event?.guest_count ?? 0) >= 1)) {
      throw new BadRequestException({ message: GUEST_COUNT_NEEDED, error: 'GUEST_COUNT_REQUIRED' });
    }
    await this.assertDateOpen(ctx.listing.id, ctx.listing.vendor_id, dto);
    // the package's minimum notice (quotes too: a quote agrees the price, not the date)
    const tooSoon = tooSoonMessage(ctx.listing.min_notice_hours, dto.event_start_at ?? dto.scheduled_at);
    if (tooSoon) throw new BadRequestException({ message: tooSoon, error: 'TOO_SOON' });
    const quote = await this.quoteFor(userId, dto);
    // a quote is the agreed price for the package; otherwise per person / hour / day packages are counted out
    let pkg: PackageLine;
    try {
      pkg = quote
        ? { unit: 'fixed', unit_price: Number(quote.amount), quantity: 1, amount: round2(Number(quote.amount)), label: `Quote: ${quote.title}` }
        : priceForPackage(ctx.listing, dto);
    } catch (e) {
      if (e instanceof PricingError) throw new BadRequestException(e.message);
      throw e;
    }
    const { lines: addOnLines, fees } = await this.addOns.priceSelection(ctx.listing.id, dto.add_ons, dto);
    // customizations: per unit upcharges count the package's guests, hours or days (a quote's too)
    const options = await this.packageOptions!.priceChoices(ctx.listing.id, dto.options, quote ? this.unitBasis(ctx.listing, dto) : { unit: pkg.unit, quantity: pkg.quantity });
    // the travel fee is part of the vendor price (Vendly Protection fee, payments, refunds), worked out to the
    // address the contract names: the one given, or the planner's event venue. Promo codes never discount it.
    const travel = await this.travelFor(ctx.listing, { venue_address: dto.venue_address?.trim() || ctx.event?.venue, customer_comes: customerComes }, knownPoint);
    const subtotal = round2(pkg.amount + addOnLines.reduce((s, l) => s + l.amount, 0) + options.amount);
    const promoted = await this.priceAfterPromo(subtotal, dto.promo_code, userId, { vendorId: ctx.listing.vendor_id, listingId: ctx.listing.id });
    const priced = { ...promoted, price: round2(promoted.price + (travel?.quote.fee ?? 0)) };
    const data = buildMergeData({
      booking: {
        id: bookingId,
        scheduled_at: dto.scheduled_at ?? dto.event_start_at,
        event_start_at: dto.event_start_at,
        event_end_at: dto.event_end_at,
        // venues and packages at the vendor's place: the customer gives no address and the contract names the
        // vendor's place by its public town only (the full address is shown once the vendor accepts)
        venue_address: needsServiceAddress(ctx.listing, customerComes) ? dto.venue_address : vendorPlaceVenueText(ctx.listing.location),
        guest_count: dto.guest_count,
        message: dto.message,
        amount: priced.price,
        service_fee: this.serviceFee(priced.price, ctx.listing.category_id),
        currency: 'usd',
      },
      listing: ctx.listing,
      vendor: ctx.listing.vendor,
      customer: ctx.customer,
      event: ctx.event,
      fieldValues: ctx.vc.field_values as Record<string, unknown>,
      additionalTerms: ctx.vc.additional_terms,
      contractVersion: 1,
      timezone: dto.timezone,
    });
    // a package's own deposit: the contract says when the deposit and the balance are charged
    const depositTerms = depositTermsOf(ctx.listing.payment_plan, ctx.listing);
    if (depositTerms) data.payment_schedule = depositContractSentence(depositTerms);
    // the package's own travel fee replaces the contract's general travel fee term for this booking
    if (travel) data.travel_fee = `${travelSummary(ctx.listing)?.text ?? 'Set on the package'}. This booking's travel fee is in Schedule A.`;
    data.pricing_schedule = buildPricingSchedule({
      packageLabel: quote || pkg.unit !== 'fixed' ? pkg.label : null,
      packageAmount: pkg.amount,
      addOns: addOnLines.map((l) => ({ label: l.label, amount: l.amount, description: l.description })),
      options: optionScheduleLines(options.groups),
      travel: travel ? { label: travel.quote.label, amount: travel.quote.fee } : null,
      discount: priced.discount,
      promoCode: priced.code,
      vendorPrice: priced.price,
      fees: fees.map((f) => ({ name: f.name, price_text: f.price_text, description: f.description })),
      customerRoleLabel: data.customer_role_label,
    });
    const rendered = this.renderFor(ctx.vc, data);
    return { ...ctx, customerComes, quote, pkg, addOnLines, options, travel, fees, priced, data, rendered, missing: missingFields(requiredBookingFields(rendered.required, ctx.listing), data) };
  }

  /**
   * What per unit upcharges are counted on when a quote sets the price: the guests, hours or days the
   * customer gave, without the package's own minimum or maximum (the quote replaces those). When they're
   * missing, picking a per unit upcharge asks for them instead of counting it once.
   */
  unitBasis(listing: Parameters<typeof priceForPackage>[0], dto: BookingContractFieldsDto): UnitBasis {
    const unit = packageUnit(listing.price_unit);
    if (unit === 'person') {
      const guests = Number(dto.guest_count ?? 0);
      return guests >= 1 ? { unit, quantity: guests } : { unit, quantity: null, missing: 'Enter how many guests are coming. Some of your choices are priced per person.' };
    }
    if (unit === 'hour') {
      const hours = eventHours(dto.event_start_at, dto.event_end_at);
      return hours != null ? { unit, quantity: hours } : { unit, quantity: null, missing: 'Add an end time. Some of your choices are priced by the hour.' };
    }
    if (unit === 'day') return { unit, quantity: eventDayCount(dto.event_start_at, dto.event_end_at) };
    return { unit: 'fixed', quantity: 1 };
  }

  private consentInfo() {
    return { consent_text: CONSENT_TEXT, consent_text_version: CONSENT_TEXT_VERSION };
  }

  /** Numbers (not the formatted strings the contract uses) plus the charge schedule the customer will be on. */
  private async pricingFor(listingId: string, price: number, eventStart?: Date | string | null, promo?: { discount: number; code: string | null }, lines?: { pkg: PackageLine; addOns: { add_on_id: string; name: string; label: string; quantity: number; unit_price: number; amount: number }[]; options?: { groups: ChosenGroup[]; amount: number }; travel?: TravelQuote | null; fees: unknown[] }) {
    const l = await this.prisma.vendorListing.findUnique({ where: { id: listingId }, select: { payment_plan: true, deposit_percent: true, balance_due_days: true, balance_after_service: true, category_id: true, category: { select: { default_payment_plan: true } } } });
    const fee = this.serviceFee(price, l?.category_id);
    const plan = l?.payment_plan ?? l?.category?.default_payment_plan ?? PaymentPlan.FULL_ON_ACCEPT;
    const terms = depositTermsOf(plan, l);
    const schedule = buildSchedule({ plan, price, serviceFee: fee, eventStart: eventStart ? new Date(eventStart) : null, terms }).map((i) => ({
      label: i.label, amount: i.amount, due_at: i.due_at, capture_manually: i.capture_manually,
      // charged once the customer confirms the work, not on a date
      after_service: !!i.after_service,
    }));
    const total = Math.round((price + fee) * 100) / 100;
    return {
      price, service_fee: fee, total, plan, schedule,
      // the plan in words (a custom deposit with its own numbers), and those numbers
      plan_label: planLabel(plan, terms),
      deposit_terms: terms, discount: promo?.discount ?? 0, promo_code: promo?.code ?? null,
      // the fee's cap (null when there is none), and the large booking rules: 48 hours to fix a failed payment, bank payments
      fee_maximum: feeMaximum() || null,
      large: isLargeTotal(total),
      payment_due_hours: paymentDueRules(isLargeTotal(total)).dueHours,
      bank_allowed: !bankNotAllowedReason({ total, plan }),
      // how the price was reached, for the summary screen
      package: lines ? { label: lines.pkg.label, unit: lines.pkg.unit, quantity: lines.pkg.quantity, unit_price: lines.pkg.unit_price, amount: lines.pkg.amount } : null,
      add_ons: lines?.addOns.map((a) => ({ add_on_id: a.add_on_id, name: a.name, label: a.label, quantity: a.quantity, unit_price: a.unit_price, amount: a.amount })) ?? [],
      // the customizations picked, priced by the server
      options: lines?.options?.groups ?? [],
      options_amount: lines?.options?.amount ?? 0,
      // the travel fee worked out on the server (null when none applies), with what to say when it couldn't be
      travel: lines?.travel ? { ...lines.travel, message: lines.travel.status === 'UNPRICED' ? UNPRICED_TEXT : null } : null,
      fees: lines?.fees ?? [],
    };
  }

  /** Step 1 of a booking request: the filled contract for the customer to review. */
  async previewForBooking(userId: string, dto: BookingContractFieldsDto) {
    const bookingId = randomUUID();
    const p = await this.prepareForBooking(userId, dto, bookingId);
    return {
      success: true,
      data: {
        title: p.rendered.title,
        body: p.rendered.body,
        content_sha256: p.rendered.content_sha256,
        contract_type: p.vc.type,
        vendor_contract_version: p.vc.version,
        missing_fields: p.missing,
        missing_message: p.missing.length ? missingFieldsMessage(p.missing) : null,
        pricing: { ...(await this.pricingFor(dto.listing_id, p.priced.price, dto.event_start_at, p.priced, { pkg: p.pkg, addOns: p.addOnLines, options: p.options, travel: p.travel?.quote, fees: p.fees })), quote: p.quote ? { id: p.quote.id, title: p.quote.title, amount: Number(p.quote.amount) } : null },
        preview_token: signPreview({ bid: bookingId, lid: dto.listing_id, uid: userId, ...(p.travel ? { tp: p.travel.point } : {}) }),
        source_pdf_url: p.vc.file_key
          ? this.vendorContracts.downloadUrl(p.vc.file_key, userId, p.vc.id, p.vc.file_name || 'contract.pdf')
          : null,
        ...this.consentInfo(),
      },
    };
  }

  private signerRoleFor(userType?: string | null): ContractSignerRole {
    return userType === UserType.EVENT_PLANNER ? ContractSignerRole.PLANNER : ContractSignerRole.CUSTOMER;
  }

  /** The booking's customer signs as the planner when the booking belongs to one of their events. */
  async customerSignerRole(bookingId: string, userType?: string | null): Promise<ContractSignerRole> {
    const forEvent = await this.prisma.eventBooking.findFirst({ where: { booking_id: bookingId }, select: { event_id: true } });
    return forEvent ? ContractSignerRole.PLANNER : this.signerRoleFor(userType);
  }

  /**
   * Stores the drawn signature. Every signature needs one (owner's rule, Nov 2026): a typed name
   * alone is refused. Vendors may use their saved one instead (resolveVendorSignatureImage).
   */
  async storeSignatureImage(dataUrl: string | undefined, folder: string) {
    let buf: Buffer | null;
    try {
      buf = decodeSignatureImage(dataUrl);
    } catch (err) {
      if (err instanceof PdfValidationError) throw new BadRequestException(err.message);
      throw err;
    }
    if (!buf) throw new BadRequestException(DRAW_SIGNATURE_MESSAGE);
    const key = PrivateStorage.newKey(folder, 'png');
    await PrivateStorage.put(key, buf);
    return key;
  }

  signatureRow(
    contractId: string,
    userId: string,
    role: ContractSignerRole,
    sig: SignatureDto,
    contentSha: string,
    imageKey: string | null,
    email: string | null | undefined,
    meta: RequestMeta,
    signedAt = new Date(),
  ): Prisma.ContractSignatureUncheckedCreateInput {
    return {
      booking_contract_id: contractId,
      user_id: userId,
      role,
      legal_name: sig.legal_name.trim(),
      signer_email: email ?? null,
      signature_image_key: imageKey,
      consent_text_version: CONSENT_TEXT_VERSION,
      ip_address: meta.ip ?? null,
      user_agent: meta.userAgent?.slice(0, 1000) ?? null,
      app_version: sig.app_version ?? null,
      device_platform: sig.device_platform ?? null,
      document_sha256: contentSha,
      signed_at: signedAt,
    };
  }

  /**
   * Step 2: the customer signs and sends the request. Creates the booking, the frozen
   * contract snapshot and the customer's signature in one transaction.
   */
  async createSignedBooking(userId: string, dto: SignedBookingRequestDto, meta: RequestMeta, photos: { buffer: Buffer; size?: number }[] = []) {
    const claims = verifyPreview(dto.preview_token);
    if (!claims || claims.uid !== userId || claims.lid !== dto.listing_id) {
      throw new BadRequestException('The contract preview has expired. Please review the contract again.');
    }
    const photoExts = checkRequestPhotos(photos);
    if (await this.prisma.booking.findUnique({ where: { id: claims.bid }, select: { id: true } })) {
      throw new ConflictException('This booking request was already sent.');
    }

    const p = await this.prepareForBooking(userId, dto, claims.bid, claims.tp);
    if (p.missing.length) throw new BadRequestException(missingFieldsMessage(p.missing));
    if (p.rendered.content_sha256 !== dto.signature.content_sha256) {
      throw new ConflictException({
        message: 'The contract changed since you reviewed it. Please review and sign again.',
        error: 'CONTRACT_CHANGED',
      });
    }

    // a planner's client paying for the event's vendors: their card, whatever was picked here
    const clientPays = !!(p.event?.client_pays && p.event.client_payer_id && p.event.client_payment_method_id);
    const paymentMethodId = clientPays ? p.event!.client_payment_method_id! : dto.payment_method_id;
    // a bank account pays only for large bookings that don't need a card hold (payments/bank-payments.ts)
    // fail closed: when Stripe can't tell what the payment method is, a bank account could slip through as a card
    const methodType = paymentMethodId ? await paymentMethodType(paymentMethodId) : null;
    if (paymentMethodId && !methodType) throw new ServiceUnavailableException('We couldn’t check your payment method just now. Please try again in a moment.');
    if (isBank(methodType)) {
      const pricing = await this.pricingFor(p.listing.id, p.priced.price, dto.event_start_at);
      const why = bankNotAllowedReason({ total: pricing.total, plan: pricing.plan });
      if (why) throw new BadRequestException(why);
    }

    const imageKey = await this.storeSignatureImage(dto.signature.signature_image, `signatures/${userId}`);
    // booking for one of their events means they sign as the planner, whichever role they're using now
    const role = p.event ? ContractSignerRole.PLANNER : this.signerRoleFor(p.customer.type);
    // A planner booking for an event with a client: with co-signing on, the client signs before the vendor.
    const clientEmail =
      role === ContractSignerRole.PLANNER && p.event?.client_email && (await this.clientCosignOn())
        ? p.event.client_email.trim().toLowerCase()
        : null;

    // inspiration photos are stored first and removed again if the booking isn't created
    const photoKeys = photos.length ? await storeRequestPhotos(claims.bid, photos, photoExts) : [];
    const booking = await this.prisma.$transaction(async (tx) => {
      const b = await tx.booking.create({
        data: {
          id: claims.bid,
          customer_id: userId,
          vendor_id: p.listing.vendor_id,
          listing_id: p.listing.id,
          scheduled_at: dto.scheduled_at ?? dto.event_start_at,
          event_start_at: dto.event_start_at,
          event_end_at: dto.event_end_at,
          // at the vendor's place: the package's public location (an address the customer sent anyway isn't used)
          venue_address: needsServiceAddress(p.listing, p.customerComes) ? dto.venue_address : p.listing.location ?? null,
          customer_comes: p.customerComes,
          guest_count: dto.guest_count,
          message: dto.message,
          amount: p.priced.price,
          service_fee: this.serviceFee(p.priced.price, p.listing.category_id),
          currency: 'usd',
          payment_method_id: paymentMethodId,
          payment_method_type: isBank(methodType) ? BANK : null,
          ...(clientPays && { payer_id: p.event!.client_payer_id }),
          promo_code: p.priced.code,
          discount: p.priced.discount || null,
          request_photos: photoKeys,
          // the customizations as they were chosen, frozen with the booking (their price is already in amount)
          ...(p.options.groups.length ? { chosen_options: p.options.groups as unknown as Prisma.InputJsonValue, options_amount: p.options.amount } : {}),
          // the travel fee (already in amount) and how it was worked out; not worked out: the vendor can add it
          ...(p.travel ? { travel_fee: p.travel.quote.fee, travel_details: p.travel.quote as unknown as Prisma.InputJsonValue } : {}),
          // a package's own deposit as the contract the customer signs states it: the vendor editing the package later
          // doesn't change it (taken when the vendor accepts, if the package is still on a custom deposit)
          ...(depositTermsOf(p.listing.payment_plan, p.listing) ?? {}),
          status: BookingStatus.PENDING,
        },
      });
      if (p.event) await tx.eventBooking.create({ data: { event_id: p.event.id, booking_id: b.id } });
      // the add-ons picked, frozen with the booking (their price is already in the booking amount)
      if (p.addOnLines.length) {
        await tx.bookingExtra.createMany({
          data: p.addOnLines.map((l) => ({
            booking_id: b.id,
            add_on_id: l.add_on_id,
            kind: AddOnKind.ADD_ON,
            name: l.name,
            description: l.description,
            unit_price: l.unit_price,
            price_unit: l.price_unit,
            quantity: l.quantity,
            amount: l.amount,
            status: BookingExtraStatus.INCLUDED,
          })),
        });
      }
      if (p.priced.code) await this.promos.redeem(tx, p.priced.code, { customerId: userId, bookingId: b.id });
      if (p.quote) {
        // claim the quote: two requests can't both use it
        const claimed = await tx.quote.updateMany({ where: { id: p.quote.id, status: QuoteStatus.PENDING }, data: { status: QuoteStatus.ACCEPTED, booking_id: b.id } });
        if (claimed.count !== 1) throw new BadRequestException('This quote is no longer open.');
      }

      const contract = await tx.bookingContract.create({
        data: {
          booking_id: b.id,
          vendor_contract_id: p.vc.id,
          version: 1,
          status: clientEmail ? BookingContractStatus.AWAITING_CLIENT : BookingContractStatus.AWAITING_VENDOR,
          client_email: clientEmail,
          title: p.rendered.title,
          rendered_body: p.rendered.body,
          // the package line as requested, kept for suggested changes (request-changes.ts): the listing can change later
          merge_data: {
            ...p.data,
            package_terms: {
              unit: p.quote ? 'fixed' : p.pkg.unit,
              unit_price: p.pkg.unit_price,
              quantity: p.pkg.quantity,
              amount: p.pkg.amount,
              label: p.pkg.label,
              min_quantity: p.quote ? null : p.listing.min_quantity ?? null,
              basis_unit: packageUnit(p.listing.price_unit),
            },
          },
          source_pdf_key: p.vc.file_key,
          source_pdf_sha256: p.vc.file_sha256,
          content_sha256: p.rendered.content_sha256,
          verification_code: verificationCode(),
        },
      });
      await this.audit(tx, { booking_contract_id: contract.id, actor_id: userId, actor_role: role, action: ContractAuditAction.CREATED, meta });
      await tx.contractSignature.create({
        data: this.signatureRow(contract.id, userId, role, dto.signature, p.rendered.content_sha256, imageKey, p.customer.email, meta),
      });
      await this.audit(tx, { booking_contract_id: contract.id, actor_id: userId, actor_role: role, action: ContractAuditAction.SIGNED, meta });
      return b;
    }).catch(async (err) => {
      await removeRequestPhotos(photoKeys);
      throw err;
    });

    return Object.assign(booking, { awaiting_client: !!clientEmail });
  }

  async clientCosignOn() {
    const flag = await this.prisma.featureFlag.findUnique({ where: { key: CLIENT_COSIGN_FLAG }, select: { enabled: true } });
    return flag?.enabled === true;
  }

  /**
   * The planner's client co-signs (logged in with the email the planner invited). Moves the contract
   * on to the vendor, whose Accept & Sign then executes it as usual.
   */
  async clientSign(contractId: string, user: AuthUser, sig: SignatureDto, meta: RequestMeta) {
    const contract = await this.prisma.bookingContract.findUnique({
      where: { id: contractId },
      select: { id: true, booking_id: true, status: true, client_email: true, content_sha256: true, booking: { select: { vendor_id: true, customer_id: true } } },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    const me = await this.prisma.user.findUnique({ where: { id: user.userId }, select: { id: true, email: true } });
    const isClient = !!me?.email && !!contract.client_email && me.email.toLowerCase() === contract.client_email.toLowerCase();
    if (!isClient || contract.booking.vendor_id === user.userId || contract.booking.customer_id === user.userId) {
      throw new ForbiddenException('Only the client this contract was sent to can co-sign it.');
    }
    if (contract.status !== BookingContractStatus.AWAITING_CLIENT) {
      throw new BadRequestException('This contract isn’t waiting for your signature.');
    }
    if (sig.content_sha256 !== contract.content_sha256) {
      throw new ConflictException('The contract you reviewed does not match. Please reload and sign again.');
    }
    const imageKey = await this.storeSignatureImage(sig.signature_image, `signatures/${user.userId}`);

    await this.prisma.$transaction(async (tx) => {
      // the status guard stops two signatures racing
      const moved = await tx.bookingContract.updateMany({
        where: { id: contract.id, status: BookingContractStatus.AWAITING_CLIENT },
        // the vendor's 24-hour reminder starts from here
        data: { status: BookingContractStatus.AWAITING_VENDOR, last_reminder_at: null },
      });
      if (moved.count !== 1) throw new ConflictException('This contract was already signed.');
      await tx.contractSignature.create({
        data: this.signatureRow(contract.id, user.userId, ContractSignerRole.CLIENT, sig, contract.content_sha256, imageKey, me!.email, meta),
      });
      // the vendor can answer from now on, so the request's 72-hour clock starts here
      await tx.booking.updateMany({ where: { id: contract.booking_id, status: BookingStatus.PENDING }, data: { request_opened_at: new Date() } });
      await this.audit(tx, { booking_contract_id: contract.id, actor_id: user.userId, actor_role: ContractSignerRole.CLIENT, action: ContractAuditAction.SIGNED, meta });
    });

    await this.notifyClientSigned(contract.booking_id);
    return { success: true, message: 'Signed. The vendor can now accept the booking.' };
  }

  /** POST /contracts/:id/sign: the client's co-signature, or a party signing an amendment. */
  async signAsParty(contractId: string, user: AuthUser, sig: SignatureDto, meta: RequestMeta) {
    const c = await this.prisma.bookingContract.findUnique({ where: { id: contractId }, select: { status: true, merge_data: true } });
    if (c?.status === BookingContractStatus.AWAITING_CLIENT) return this.clientSign(contractId, user, sig, meta);
    if (c && isProposal(c)) throw new BadRequestException(PROPOSAL_ON_BOOKING);
    return this.signAmendment(contractId, user, sig, meta);
  }

  /** Contracts on an event, for the planner's client (matched by the login's email). */
  async clientEventContracts(eventId: string, user: AuthUser) {
    const [event, me] = await Promise.all([
      this.prisma.event.findUnique({ where: { id: eventId }, select: { id: true, client_email: true } }),
      this.prisma.user.findUnique({ where: { id: user.userId }, select: { email: true } }),
    ]);
    if (!event || !event.client_email || !me?.email || event.client_email.toLowerCase() !== me.email.toLowerCase()) {
      throw new ForbiddenException('Access denied');
    }
    const contracts = await this.prisma.bookingContract.findMany({
      where: {
        booking: { event_bookings: { some: { event_id: eventId } } },
        // only contracts this client was asked to co-sign (others aren't theirs to see)
        client_email: { equals: me.email, mode: 'insensitive' },
        status: { not: BookingContractStatus.SUPERSEDED },
      },
      include: {
        signatures: { select: { role: true, legal_name: true, signed_at: true } },
        booking: { select: { id: true, listing: { select: { title: true } }, vendor: { select: { name: true, vendorProfile: { select: { business_name: true } } } } } },
      },
      orderBy: { created_at: 'desc' },
    });
    return {
      success: true,
      data: contracts.map((c) => ({
        ...this.summary(c, 'CLIENT'),
        listing_title: c.booking.listing?.title ?? null,
        vendor_name: c.booking.vendor?.vendorProfile?.business_name || c.booking.vendor?.name || null,
      })),
    };
  }

  // ─── Vendor countersign / execute ───────────────────────────────────────

  async resolveVendorSignatureImage(vendorId: string, sig: SignatureDto) {
    const profile = await this.prisma.vendorProfile.findUnique({
      where: { user_id: vendorId },
      select: { saved_signature_key: true },
    });
    if (sig.use_saved_signature) {
      if (!profile?.saved_signature_key) throw new BadRequestException('You have no saved signature yet.');
      return profile.saved_signature_key;
    }
    const key = await this.storeSignatureImage(sig.signature_image, `signatures/${vendorId}`);
    if (sig.save_signature) {
      await this.prisma.vendorProfile.upsert({
        where: { user_id: vendorId },
        create: { user_id: vendorId, saved_signature_key: key },
        update: { saved_signature_key: key },
      });
    }
    return key;
  }

  /**
   * Accept & Sign. Returns null for legacy bookings created before contracts existed,
   * so they can still be confirmed.
   */
  async countersignForBooking(
    bookingId: string,
    vendorId: string,
    sig: SignatureDto | undefined,
    meta: RequestMeta,
    onExecuted: (tx: Tx) => Promise<unknown>,
  ) {
    const contracts = await this.prisma.bookingContract.findMany({
      where: { booking_id: bookingId },
      orderBy: { version: 'desc' },
    });
    if (!contracts.length) return null;
    // the vendor's own suggested changes are waiting for the customer: the old terms can't be accepted meanwhile
    if (contracts.some((c) => c.status === BookingContractStatus.AWAITING_CUSTOMER && isProposal(c))) {
      throw new ConflictException({ message: CHANGES_WAITING_MESSAGE, error: 'CHANGES_WAITING' });
    }
    // the request's contract, or the suggested changes the customer approved (request-changes.ts)
    const current = contracts.find((c) => c.status === BookingContractStatus.AWAITING_VENDOR && (!c.supersedes_id || isProposal(c)));
    if (!current && contracts.some((c) => c.status === BookingContractStatus.AWAITING_CLIENT)) {
      throw new BadRequestException('The planner’s client hasn’t co-signed the contract yet. You can accept once they sign.');
    }
    if (!current) throw new BadRequestException('There is no contract waiting for your signature on this booking.');
    if (!sig) throw new BadRequestException('Accept & Sign requires your signature on the contract.');
    if (sig.content_sha256 !== current.content_sha256) {
      throw new ConflictException('The contract you reviewed does not match. Please reload and sign again.');
    }
    const imageKey = await this.resolveVendorSignatureImage(vendorId, sig);
    return this.execute(current.id, vendorId, ContractSignerRole.VENDOR, sig, imageKey, meta, async (tx) => {
      await onExecuted(tx);
      // suggested changes sent while this was being signed can't wait on a confirmed booking (they'd block amendments)
      await tx.bookingContract.updateMany({
        where: { booking_id: bookingId, status: BookingContractStatus.AWAITING_CUSTOMER, supersedes_id: { not: null } },
        data: { status: BookingContractStatus.VOID, voided_at: new Date(), void_reason: 'The vendor accepted the request' },
      });
    });
  }

  private async certificateSigners(contractId: string, extra?: Prisma.ContractSignatureUncheckedCreateInput) {
    const sigs = await this.prisma.contractSignature.findMany({
      where: { booking_contract_id: contractId },
      orderBy: { signed_at: 'asc' },
    });
    const all: Array<Omit<CertificateSigner, 'signatureImage'> & { signature_image_key?: string | null }> = [
      ...sigs,
      ...(extra ? [{ ...extra, signed_at: extra.signed_at as Date }] : []),
    ].map((s: any) => ({
      role: s.role,
      legal_name: s.legal_name,
      email: s.signer_email,
      signed_at: new Date(s.signed_at),
      ip_address: s.ip_address,
      device_platform: s.device_platform,
      app_version: s.app_version,
      user_agent: s.user_agent,
      document_sha256: s.document_sha256,
      signature_image_key: s.signature_image_key,
    }));
    return Promise.all(
      all.map(async (s) => ({
        ...s,
        signatureImage: s.signature_image_key ? await PrivateStorage.get(s.signature_image_key).catch(() => null) : null,
      })),
    );
  }

  private verifyUrl(code: string) {
    return `${appConfig().app.client_app_url}/contracts/verify?code=${code}`;
  }

  /** Records the final signature, renders and stores the executed PDF, and marks it executed. */
  private async execute(
    contractId: string,
    signerId: string,
    role: ContractSignerRole,
    sig: SignatureDto,
    imageKey: string | null,
    meta: RequestMeta,
    onExecuted: (tx: Tx) => Promise<unknown>,
  ) {
    const contract = await this.prisma.bookingContract.findUniqueOrThrow({ where: { id: contractId } });
    const signer = await this.prisma.user.findUnique({ where: { id: signerId }, select: { email: true } });
    const executedAt = new Date();
    const row = this.signatureRow(contract.id, signerId, role, sig, contract.content_sha256, imageKey, signer?.email, meta, executedAt);

    const sourcePdf = contract.source_pdf_key ? await PrivateStorage.get(contract.source_pdf_key) : null;
    const pdf = await buildExecutedPdf({
      title: contract.title,
      renderedBody: contract.rendered_body,
      sourcePdf,
      certificate: {
        bookingId: contract.booking_id,
        verificationCode: contract.verification_code,
        contractVersion: contract.version,
        contentSha256: contract.content_sha256,
        timezone: (contract.merge_data as MergeData)?.timezone || 'UTC',
        executedAt,
        signers: await this.certificateSigners(contract.id, row),
        verifyUrl: this.verifyUrl(contract.verification_code),
      },
    });
    const pdfHash = sha256(pdf);
    const key = PrivateStorage.newKey(`contracts/${contract.booking_id}`, 'pdf');
    await PrivateStorage.put(key, pdf);

    const executed = await this.prisma.$transaction(async (tx) => {
      // the status guard in the WHERE prevents a double execution race
      const res = await tx.bookingContract.updateMany({
        where: { id: contract.id, status: contract.status },
        data: {
          status: BookingContractStatus.EXECUTED,
          executed_at: executedAt,
          executed_pdf_key: key,
          executed_pdf_sha256: pdfHash,
        },
      });
      if (res.count !== 1) throw new ConflictException('This contract was already signed.');
      await tx.contractSignature.create({ data: row });
      await this.audit(tx, {
        booking_contract_id: contract.id,
        actor_id: signerId,
        actor_role: role,
        action: role === ContractSignerRole.VENDOR ? ContractAuditAction.COUNTERSIGNED : ContractAuditAction.SIGNED,
        meta,
      });
      await this.audit(tx, {
        booking_contract_id: contract.id,
        actor_id: signerId,
        actor_role: role,
        action: ContractAuditAction.EXECUTED,
        meta,
        details: { executed_pdf_sha256: pdfHash },
      });
      await onExecuted(tx);
      return tx.bookingContract.findUniqueOrThrow({ where: { id: contract.id } });
    });

    void this.notifyExecuted(executed.id).catch((err) =>
      this.logger.warn(`Executed-contract notification failed: ${(err as Error).message}`),
    );
    return executed;
  }

  // ─── Voiding ────────────────────────────────────────────────────────────

  async voidPendingForBooking(bookingId: string, reason: string, actorId: string | null, meta: RequestMeta = {}) {
    const pending = await this.prisma.bookingContract.findMany({
      where: { booking_id: bookingId, status: { in: PENDING_STATUSES } },
      select: { id: true },
    });
    for (const c of pending) {
      await this.prisma.$transaction(async (tx) => {
        await tx.bookingContract.update({
          where: { id: c.id },
          data: { status: BookingContractStatus.VOID, voided_at: new Date(), void_reason: reason },
        });
        await this.audit(tx, { booking_contract_id: c.id, actor_id: actorId, action: ContractAuditAction.VOIDED, meta, details: { reason } });
      });
    }
    return pending.length;
  }

  // ─── Access ─────────────────────────────────────────────────────────────

  /** Confirms admin status in the database; tokens don't expire, so their role claim can be stale. */
  private async isAdmin(user: AuthUser) {
    if (user.type !== UserType.ADMIN) return false;
    const row = await this.prisma.user.findUnique({ where: { id: user.userId }, select: { type: true, deleted_at: true } });
    return row?.type === UserType.ADMIN && !row.deleted_at;
  }

  private async partyRole(booking: { id: string; customer_id: string; vendor_id: string }, userId: string) {
    if (booking.vendor_id === userId) return 'VENDOR';
    if (booking.customer_id === userId) return 'CUSTOMER';
    const planner = await this.prisma.eventBooking.findFirst({
      where: { booking_id: booking.id, event: { event_planner_id: userId } },
      select: { event_id: true },
    });
    if (planner) return 'PLANNER';
    // the planner's client asked to co-sign, matched by the login's email
    const me = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!me?.email) return null;
    const asClient = await this.prisma.bookingContract.findFirst({
      where: { booking_id: booking.id, client_email: { equals: me.email, mode: 'insensitive' } },
      select: { id: true },
    });
    return asClient ? 'CLIENT' : null;
  }

  private async assertBookingAccess(bookingId: string, user: AuthUser) {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId },
      select: { id: true, customer_id: true, vendor_id: true, status: true },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    const role = await this.partyRole(booking, user.userId);
    if (!role && !(await this.isAdmin(user))) throw new ForbiddenException('Access denied');
    return { booking, role: role ?? 'ADMIN' };
  }

  private async contractForUser(contractId: string, user: AuthUser) {
    const contract = await this.prisma.bookingContract.findUnique({
      where: { id: contractId },
      include: {
        booking: { select: { id: true, customer_id: true, vendor_id: true, status: true, listing: { select: { title: true } } } },
        signatures: { select: { role: true, legal_name: true, signed_at: true, user_id: true } },
      },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    const role = await this.partyRole(contract.booking, user.userId);
    if (!role && !(await this.isAdmin(user))) throw new ForbiddenException('Access denied');
    return { contract, role: role ?? 'ADMIN' };
  }

  private awaitingRole(status: BookingContractStatus) {
    if (status === BookingContractStatus.AWAITING_VENDOR) return 'VENDOR';
    if (status === BookingContractStatus.AWAITING_CUSTOMER) return 'CUSTOMER';
    if (status === BookingContractStatus.AWAITING_CLIENT) return 'CLIENT';
    return null;
  }

  private summary(c: any, myRole: string) {
    const awaiting = this.awaitingRole(c.status);
    const md = (c.merge_data ?? {}) as Record<string, unknown>;
    return {
      id: c.id,
      booking_id: c.booking_id,
      version: c.version,
      status: c.status,
      title: c.title,
      verification_code: c.verification_code,
      content_sha256: c.content_sha256,
      executed_at: c.executed_at,
      executed_pdf_sha256: c.executed_pdf_sha256,
      voided_at: c.voided_at,
      void_reason: c.void_reason,
      created_at: c.created_at,
      // suggested changes to a request are a new version too, but not an amendment of a signed contract
      is_amendment: !!c.supersedes_id && !isProposal(c),
      is_proposal: isProposal(c),
      supersedes_id: c.supersedes_id,
      amendment_changes: md.amendment_changes ?? null,
      has_source_pdf: !!c.source_pdf_key,
      awaiting_role: awaiting,
      my_role: myRole,
      can_sign: !!awaiting && (awaiting === myRole || (awaiting === 'CUSTOMER' && myRole === 'PLANNER')),
      signatures: (c.signatures ?? []).map((s: any) => ({ role: s.role, legal_name: s.legal_name, signed_at: s.signed_at })),
    };
  }

  async listForBooking(bookingId: string, user: AuthUser) {
    const { role } = await this.assertBookingAccess(bookingId, user);
    const contracts = await this.prisma.bookingContract.findMany({
      where: { booking_id: bookingId },
      include: { signatures: { select: { role: true, legal_name: true, signed_at: true } } },
      orderBy: { version: 'desc' },
    });
    const current =
      contracts.find((c) => c.status === BookingContractStatus.EXECUTED) ??
      contracts.find((c) => PENDING_STATUSES.includes(c.status)) ??
      contracts[0] ?? null;
    return {
      success: true,
      data: {
        current_id: current?.id ?? null,
        contracts: contracts.map((c) => this.summary(c, role)),
        ...this.consentInfo(),
      },
    };
  }

  async getOne(contractId: string, user: AuthUser, meta: RequestMeta) {
    const { contract, role } = await this.contractForUser(contractId, user);
    await this.audit(this.prisma, {
      booking_contract_id: contract.id,
      actor_id: user.userId,
      actor_role: role,
      action: role === 'ADMIN' ? ContractAuditAction.ADMIN_VIEWED : ContractAuditAction.VIEWED,
      meta,
    });
    return {
      success: true,
      data: {
        ...this.summary(contract, role),
        body: contract.rendered_body,
        listing_title: contract.booking.listing?.title ?? null,
        ...this.consentInfo(),
      },
    };
  }

  async downloadLink(contractId: string, user: AuthUser, kind: 'executed' | 'source' | 'draft') {
    const { contract } = await this.contractForUser(contractId, user);
    let key: string;
    let name: string;
    if (kind === 'executed') {
      if (!contract.executed_pdf_key) throw new BadRequestException('This contract has not been executed yet.');
      key = contract.executed_pdf_key;
      name = `vendly-contract-${contract.booking_id}-v${contract.version}.pdf`;
    } else if (kind === 'source') {
      if (!contract.source_pdf_key) throw new BadRequestException("This contract has no vendor PDF.");
      key = contract.source_pdf_key;
      name = `vendor-contract-${contract.booking_id}.pdf`;
    } else {
      key = `draft:${contract.id}`;
      name = `vendly-contract-${contract.booking_id}-v${contract.version}-draft.pdf`;
    }
    return { success: true, data: { url: this.vendorContracts.downloadUrl(key, user.userId, contract.id, name) } };
  }

  /** Serves a file for a short-lived signed link. */
  async resolveFile(token: string, meta: RequestMeta) {
    const claims = SignedUrl.verify(token);
    if (!claims) throw new ForbiddenException('This download link has expired.');

    if (claims.key.startsWith('draft:')) {
      const c = await this.prisma.bookingContract.findUniqueOrThrow({ where: { id: claims.key.slice(6) } });
      const src = c.source_pdf_key ? await PrivateStorage.get(c.source_pdf_key) : null;
      return { buffer: Buffer.from(await buildDraftPdf(c.title, c.rendered_body, src)), name: claims.name, type: 'application/pdf' };
    }
    if (claims.key.startsWith('zip:')) {
      return { buffer: await this.buildEventZip(claims.key.slice(4)), name: claims.name, type: 'application/zip' };
    }

    const buffer = await PrivateStorage.get(claims.key).catch(() => {
      throw new NotFoundException('File not found');
    });
    const c = await this.prisma.bookingContract.findFirst({
      where: { id: claims.cid, executed_pdf_key: claims.key },
      select: { id: true },
    });
    if (c) {
      await this.audit(this.prisma, { booking_contract_id: c.id, actor_id: claims.uid, action: ContractAuditAction.DOWNLOADED, meta });
    }
    return { buffer, name: claims.name, type: 'application/pdf' };
  }

  // ─── Verification ───────────────────────────────────────────────────────

  async verifyFile(buffer: Buffer | undefined, meta: RequestMeta) {
    if (!buffer?.length) throw new BadRequestException('Upload the PDF to verify.');
    const hash = sha256(buffer);
    const c = await this.prisma.bookingContract.findFirst({ where: { executed_pdf_sha256: hash } });
    if (!c) return { success: true, data: { valid: false, sha256: hash } };
    await this.audit(this.prisma, { booking_contract_id: c.id, action: ContractAuditAction.VERIFIED, meta, details: { sha256: hash } });
    return {
      success: true,
      data: {
        valid: true,
        sha256: hash,
        booking_id: c.booking_id,
        version: c.version,
        status: c.status,
        executed_at: c.executed_at,
        verification_code: c.verification_code,
      },
    };
  }

  async verifyCode(code: string) {
    const c = await this.prisma.bookingContract.findUnique({ where: { verification_code: (code ?? '').toUpperCase() } });
    if (!c) throw new NotFoundException('No contract matches this verification code.');
    return {
      success: true,
      data: {
        booking_id: c.booking_id,
        version: c.version,
        status: c.status,
        executed_at: c.executed_at,
        executed_pdf_sha256: c.executed_pdf_sha256,
      },
    };
  }

  // ─── Amendments ─────────────────────────────────────────────────────────

  /**
   * A price amendment re-prices the booking's charges, so it is only possible while none of them has
   * been taken (or started). After that the money is changed with Give money back or an add-on.
   */
  private async assertPriceChangeable(db: Tx | PrismaService, bookingId: string) {
    const b = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { paid_at: true, installments: { where: { kind: 'charge' }, select: { status: true } } } });
    const started = b.installments.some((i) => i.status !== 'SCHEDULED' && i.status !== 'FAILED');
    // no installments but paid: a booking paid in one go through Checkout
    if (started || (!b.installments.length && b.paid_at)) throw new BadRequestException(PRICE_LOCKED);
  }

  /**
   * Brings the unpaid charges in line with an executed amendment, inside its transaction: a new
   * price is spread over the existing charges (nothing was paid, assertPriceChangeable), and a new
   * event date moves the charges that follow it (balance, pay-after-service charge, rental deposit hold).
   */
  private async applyAmendmentToCharges(tx: Tx, bookingId: string, price: { amount: number; service_fee: number } | null, dateChanged: boolean) {
    const b = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { payment_plan: true, custom_payment_plan: true, event_start_at: true, scheduled_at: true, payment_due_kind: true, deposit_percent: true, balance_due_days: true, balance_after_service: true, installments: { orderBy: { sequence: 'asc' } } },
    });
    const charges = b.installments.filter((i) => i.kind === 'charge');
    if (price && charges.length) {
      const amounts = rebasedAmounts({ plan: b.payment_plan, count: charges.length, price: price.amount, serviceFee: price.service_fee, terms: b });
      if (!amounts) throw new BadRequestException(PRICE_LOCKED);
      for (const [k, i] of charges.entries()) {
        // only while still unpaid: a charge that started meanwhile keeps the amendment from executing
        const done = await tx.bookingInstallment.updateMany({
          where: { id: i.id, status: { in: ['SCHEDULED', 'FAILED'] }, amount: i.amount },
          data: { amount: amounts[k].amount, fee_amount: amounts[k].fee_amount },
        });
        if (done.count !== 1) throw new ConflictException('A payment on this booking just started. Please try again in a minute.');
      }
    }
    const start = b.event_start_at ?? b.scheduled_at;
    if (dateChanged && start) {
      const now = new Date();
      for (const [k, i] of charges.entries()) {
        const due = eventLinkedDueAt(b.payment_plan, k, start, now, b);
        // a missed balance whose due date moves later is no longer pending: it is charged on the new date
        if (due && k === 1 && b.payment_due_kind === 'balance' && due > now && (i.status === 'SCHEDULED' || i.status === 'FAILED')) {
          await tx.bookingInstallment.updateMany({ where: { id: i.id, status: { in: ['SCHEDULED', 'FAILED'] } }, data: { due_at: due, status: 'SCHEDULED', attempts: 0, next_attempt_at: null, last_error: null } });
          await tx.booking.update({ where: { id: bookingId }, data: { payment_due_by: null, payment_due_kind: null, payment_due_reminded_at: null } });
          continue;
        }
        if (due && i.status === 'SCHEDULED') await tx.bookingInstallment.updateMany({ where: { id: i.id, status: 'SCHEDULED' }, data: { due_at: due } });
      }
      // a custom plan keeps its agreed dates, but none falls after an event that moved earlier (custom-plan.ts)
      if (b.payment_plan === PaymentPlan.CUSTOM && !readCustomPlan(b.custom_payment_plan)?.pay_after) {
        for (const i of charges.filter((x) => x.status === 'SCHEDULED' && x.due_at > start)) {
          await tx.bookingInstallment.updateMany({ where: { id: i.id, status: 'SCHEDULED' }, data: { due_at: start > now ? start : now } });
        }
      }
      for (const i of b.installments.filter((x) => x.kind === 'security_deposit' && x.status === 'SCHEDULED')) {
        await tx.bookingInstallment.updateMany({ where: { id: i.id, status: 'SCHEDULED' }, data: { due_at: securityHoldAt(start, now) } });
      }
    }
  }

  private async amendmentContext(bookingId: string, user: AuthUser, dto: AmendmentPreviewDto) {
    const { booking, role } = await this.assertBookingAccess(bookingId, user);
    // the planner's client co-signs the original contract but doesn't amend it; changes go through the planner
    if (role === 'ADMIN' || role === 'CLIENT') throw new ForbiddenException('Only the booking parties can amend a contract.');
    if (([BookingStatus.COMPLETED, BookingStatus.CANCELLED, BookingStatus.REJECTED] as BookingStatus[]).includes(booking.status)) {
      throw new BadRequestException(`A ${booking.status.toLowerCase()} booking can't be amended.`);
    }
    const contracts = await this.prisma.bookingContract.findMany({
      where: { booking_id: bookingId },
      include: { vendor_contract: { include: { template: true } } },
      orderBy: { version: 'desc' },
    });
    const current = contracts.find((c) => c.status === BookingContractStatus.EXECUTED);
    if (!current) throw new BadRequestException('Only an executed contract can be amended.');
    if (contracts.some((c) => c.supersedes_id && !isProposal(c) && PENDING_STATUSES.includes(c.status))) {
      throw new ConflictException('An amendment is already waiting for a signature.');
    }

    const changes = Object.fromEntries(
      Object.entries(dto.changes ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ) as AmendmentChangesDto;
    if (role !== 'VENDOR' && (changes.amount !== undefined || changes.cancellation_policy !== undefined)) {
      throw new ForbiddenException('Only the vendor can change the price or cancellation terms.');
    }
    if (!Object.keys(changes).length) throw new BadRequestException('Nothing to change.');
    if (changes.amount !== undefined) await this.assertPriceChangeable(this.prisma, bookingId);

    const full = await this.prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: {
        listing: { include: { category: { select: { name: true } } } },
        vendor: { select: vendorSelect },
        customer: { select: { id: true, name: true, email: true, type: true } },
        event_bookings: { include: { event: { select: { id: true, name: true, venue: true, guest_count: true } } } },
      },
    });
    const prevData = current.merge_data as MergeData;
    // a venue / package at the vendor's place keeps its contract venue line ("At the Vendor's place in …"),
    // even when the package has no location (the booking row then has no venue)
    const placeVenue = needsServiceAddress(full.listing, full.customer_comes) ? null : prevData?.venue_address || vendorPlaceVenueText(full.listing?.location);
    // a new address: the travel fee is worked out again, and the price moves with it
    const travel = changes.venue_address ? await this.travelChangeFor(full, changes.venue_address) : null;
    const mode = travel ? await this.travelMode(this.prisma, bookingId) : null;
    // a price the vendor types is the final price (the new travel fee is shown, not added on top)
    const amount = changes.amount !== undefined ? changes.amount : travel && mode === 'reprice' ? round2(Number(full.amount) + travel.delta) : full.amount;
    const nextBooking = {
      id: full.id,
      scheduled_at: changes.scheduled_at ?? changes.event_start_at ?? full.scheduled_at,
      event_start_at: changes.event_start_at ?? full.event_start_at,
      event_end_at: changes.event_end_at ?? full.event_end_at,
      venue_address: changes.venue_address ?? placeVenue ?? full.venue_address,
      guest_count: changes.guest_count ?? full.guest_count,
      message: full.message,
      amount,
      // after payments started the Vendly Protection fee stays as paid; the travel fee difference is settled on its own
      service_fee: changes.amount !== undefined || mode === 'reprice' ? this.serviceFee(amount, full.listing?.category_id) : full.service_fee,
      currency: full.currency,
    };
    const vc = current.vendor_contract as ResolvedVendorContract;
    const fieldValues = {
      ...(vc.field_values as Record<string, unknown>),
      ...(changes.cancellation_policy ? { cancellation_policy: changes.cancellation_policy } : {}),
    };
    const version = contracts[0].version + 1;
    const data = buildMergeData({
      booking: nextBooking,
      listing: full.listing,
      vendor: full.vendor,
      customer: full.customer,
      event: full.event_bookings[0]?.event ?? null,
      fieldValues,
      additionalTerms: vc.additional_terms,
      contractVersion: version,
      timezone: dto.timezone || prevData?.timezone,
    });
    // a custom deposit's payment sentence stays as the booking's terms say (the package's until the vendor accepts)
    const depositTerms = full.payment_plan ? depositTermsOf(full.payment_plan, full) : depositTermsOf(full.listing?.payment_plan, full.deposit_percent != null ? full : full.listing);
    if (depositTerms) data.payment_schedule = depositContractSentence(depositTerms);
    // Schedule A (how the price was reached at booking, add-ons, fees) carries over unchanged
    if (prevData?.pricing_schedule) data.pricing_schedule = prevData.pricing_schedule;
    // so does the package's travel fee term the booking was priced on (not the vendor's general one)
    if (full.travel_details && prevData?.travel_fee) data.travel_fee = prevData.travel_fee;
    const changed = [...Object.keys(changes).map(fieldLabel), ...(travel ? ['travel fee'] : [])];
    const rendered = this.renderFor(vc, data);
    const settle = mode === 'reprice'
      ? ` The price is now ${dollars(Number(amount))}${changes.amount !== undefined ? ', as set by the Vendor (travel fee included)' : ''}.`
      : travel && travel.delta > 0
        ? ` The difference, ${dollars(travel.delta)}, is charged as a travel fee change once both parties sign.`
        : travel
          ? ` The difference, ${dollars(-travel.delta)}, is given back once both parties sign: it comes off what is still owed, else it is refunded.`
          : '';
    const travelNote = travel ? `\n\nTravel fee for the new address: ${dollars(travel.fee)} (${travel.quote.label}), was ${dollars(travel.before)}.${settle}` : '';
    const body = `${rendered.body}\n\n## Amendment\nThis version replaces contract version ${current.version} (verification ${current.verification_code}). Changed: ${changed.join(', ')}. Until both parties sign this amendment, version ${current.version} remains in force.${travelNote}`;
    const content = contentHash(body, vc.file_sha256);
    const missing = missingFields(requiredBookingFields(rendered.required, full.listing), data);
    const serialisedChanges = Object.fromEntries(
      Object.entries(changes).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
    );
    const amendmentTravel = travel ? { fee: travel.fee, delta: travel.delta, details: travel.quote, mode } : undefined;
    return { role, current, vc, version, data: { ...data, amendment_changes: serialisedChanges, ...(amendmentTravel ? { amendment_travel: amendmentTravel } : {}) } as any, title: rendered.title, body, content, missing, full, changed };
  }

  async previewAmendment(bookingId: string, user: AuthUser, dto: AmendmentPreviewDto) {
    const a = await this.amendmentContext(bookingId, user, dto);
    return {
      success: true,
      data: {
        title: a.title,
        body: a.body,
        content_sha256: a.content,
        version: a.version,
        changes: a.data.amendment_changes,
        missing_fields: a.missing,
        missing_message: a.missing.length ? missingFieldsMessage(a.missing) : null,
        ...this.consentInfo(),
      },
    };
  }

  async requestAmendment(bookingId: string, user: AuthUser, dto: AmendmentRequestDto, meta: RequestMeta) {
    const a = await this.amendmentContext(bookingId, user, dto);
    if (a.missing.length) throw new BadRequestException(missingFieldsMessage(a.missing));
    if (a.content !== dto.signature.content_sha256) {
      throw new ConflictException('The amendment changed since you reviewed it. Please review and sign again.');
    }
    const isVendor = a.role === 'VENDOR';
    const role = isVendor ? ContractSignerRole.VENDOR : await this.customerSignerRole(bookingId, a.full.customer.type);
    const imageKey = isVendor
      ? await this.resolveVendorSignatureImage(user.userId, dto.signature)
      : await this.storeSignatureImage(dto.signature.signature_image, `signatures/${user.userId}`);
    const signer = isVendor ? a.full.vendor : a.full.customer;

    const created = await this.prisma.$transaction(async (tx) => {
      const c = await tx.bookingContract.create({
        data: {
          booking_id: bookingId,
          vendor_contract_id: a.vc.id,
          version: a.version,
          status: isVendor ? BookingContractStatus.AWAITING_CUSTOMER : BookingContractStatus.AWAITING_VENDOR,
          title: a.title,
          rendered_body: a.body,
          merge_data: a.data,
          source_pdf_key: a.current.source_pdf_key,
          source_pdf_sha256: a.current.source_pdf_sha256,
          content_sha256: a.content,
          verification_code: verificationCode(),
          supersedes_id: a.current.id,
        },
      });
      await this.audit(tx, { booking_contract_id: c.id, actor_id: user.userId, actor_role: role, action: ContractAuditAction.CREATED, meta, details: { amends: a.current.id, changes: a.data.amendment_changes } });
      await tx.contractSignature.create({
        data: this.signatureRow(c.id, user.userId, role, dto.signature, a.content, imageKey, signer.email, meta),
      });
      await this.audit(tx, { booking_contract_id: c.id, actor_id: user.userId, actor_role: role, action: ContractAuditAction.SIGNED, meta });
      return c;
    });

    const other = isVendor ? a.full.customer : a.full.vendor;
    void this.notify(other.id, other.email, other.name, {
      subject: `Amendment ready to sign: ${a.full.listing?.title ?? 'your booking'}`,
      message: `${signer.name ?? 'The other party'} proposed changes to your contract (${a.changed.join(', ')}) and signed them. Please review and sign. The current contract stays in force until you do.`,
      bookingId,
      contractId: created.id,
      listingTitle: a.full.listing?.title,
    });
    return { success: true, data: this.summary({ ...created, signatures: [] }, a.role) };
  }

  /** Counterparty signs a pending amendment, which executes it and supersedes the old version. */
  async signAmendment(contractId: string, user: AuthUser, dto: SignatureDto, meta: RequestMeta) {
    const { contract, role } = await this.contractForUser(contractId, user);
    if (!contract.supersedes_id) {
      throw new BadRequestException('Use Accept & Sign on the booking to countersign this contract.');
    }
    if (isProposal(contract)) throw new BadRequestException(PROPOSAL_ON_BOOKING);
    const awaiting = this.awaitingRole(contract.status);
    const allowed = awaiting === role || (awaiting === 'CUSTOMER' && role === 'PLANNER');
    if (!awaiting || !allowed) throw new ForbiddenException('This contract is not waiting for your signature.');
    if (dto.content_sha256 !== contract.content_sha256) {
      throw new ConflictException('The contract you reviewed does not match. Please reload and sign again.');
    }
    const isVendor = role === 'VENDOR';
    const customer = await this.prisma.user.findUnique({ where: { id: contract.booking.customer_id }, select: { type: true } });
    const signerRole = isVendor ? ContractSignerRole.VENDOR : await this.customerSignerRole(contract.booking_id, customer?.type);
    const imageKey = isVendor
      ? await this.resolveVendorSignatureImage(user.userId, dto)
      : await this.storeSignatureImage(dto.signature_image, `signatures/${user.userId}`);
    const changes = ((contract as any).merge_data?.amendment_changes ?? {}) as Record<string, any>;
    // a payment plan the vendor proposed (contracts/payment-plans.service.ts): agreed only on a confirmed booking
    const planChange = readPlanChange(contract.merge_data);
    if (planChange && contract.booking.status !== BookingStatus.CONFIRMED) throw new BadRequestException('A payment plan can only be agreed while the booking is confirmed.');
    // a payment may have been taken since the amendment was proposed
    if (changes.amount !== undefined) await this.assertPriceChangeable(this.prisma, contract.booking_id);
    // the travel fee worked out for the new address (as signed): only on a booking still under way, without an
    // open dispute, and applied the way it was agreed (the payments may have moved on since it was proposed)
    const travel = (contract as any).merge_data?.amendment_travel as { fee: number; delta: number; details: TravelQuote; mode: 'reprice' | 'settle' } | undefined;
    const now = travel
      ? await this.prisma.booking.findUniqueOrThrow({ where: { id: contract.booking_id }, select: { status: true, vendor_id: true, dispute_opened_at: true, dispute_resolved_at: true, travel_details: true } })
      : null;
    if (travel && now) {
      if (!([BookingStatus.CONFIRMED, BookingStatus.IN_PROGRESS] as BookingStatus[]).includes(now.status)) throw new BadRequestException('This booking is no longer under way, so its address and travel fee can’t change.');
      if (now.dispute_opened_at && !now.dispute_resolved_at) throw new BadRequestException('This booking has an open dispute. Vendly will settle the money when it is resolved.');
      if ((await this.travelMode(this.prisma, contract.booking_id)) !== travel.mode) {
        throw new ConflictException('The payments on this booking changed since this address change was proposed. Propose it again so the travel fee is settled the right way.');
      }
    }
    const listing = changes.amount !== undefined || travel
      ? await this.prisma.booking.findUnique({ where: { id: contract.booking_id }, select: { listing: { select: { category_id: true } } } })
      : null;

    const executed = await this.execute(contract.id, user.userId, signerRole, dto, imageKey, meta, async (tx) => {
      await tx.bookingContract.update({
        where: { id: contract.supersedes_id! },
        data: { status: BookingContractStatus.SUPERSEDED },
      });
      await this.audit(tx, { booking_contract_id: contract.supersedes_id, actor_id: user.userId, action: ContractAuditAction.SUPERSEDED, meta, details: { by: contract.id } });
      const bookingUpdate: Prisma.BookingUpdateInput = {};
      if (changes.scheduled_at) bookingUpdate.scheduled_at = new Date(changes.scheduled_at);
      if (changes.event_start_at) {
        bookingUpdate.event_start_at = new Date(changes.event_start_at);
        if (!changes.scheduled_at) bookingUpdate.scheduled_at = new Date(changes.event_start_at);
      }
      if (changes.event_end_at) bookingUpdate.event_end_at = new Date(changes.event_end_at);
      if (changes.venue_address) {
        bookingUpdate.venue_address = changes.venue_address;
        // the old map position no longer applies; geocoded again below (or by the hourly backfill)
        Object.assign(bookingUpdate, { venue_lat: null, venue_lng: null, venue_geocoded_at: null });
      }
      if (changes.guest_count) bookingUpdate.guest_count = Number(changes.guest_count);
      // a new price re-prices the unpaid charges (and the fee, at the package's category rate)
      let price: { amount: number; service_fee: number } | null = null;
      if (changes.amount !== undefined) {
        price = { amount: Number(changes.amount), service_fee: this.serviceFee(changes.amount, listing?.listing?.category_id) };
        bookingUpdate.amount = price.amount;
        bookingUpdate.service_fee = price.service_fee;
      }
      if (travel?.mode === 'reprice') {
        // nothing paid yet: the new price is spread over the charges like any price change
        const b = await tx.booking.findUniqueOrThrow({ where: { id: contract.booking_id }, select: { amount: true } });
        // the vendor's own new price is final; otherwise the price moves with the fee
        const amount = price ? price.amount : round2(Number(b.amount) + travel.delta);
        price = { amount, service_fee: this.serviceFee(amount, listing?.listing?.category_id) };
        Object.assign(bookingUpdate, { amount, service_fee: price.service_fee, travel_fee: travel.fee, travel_details: travel.details as unknown as Prisma.InputJsonValue });
      } else if (travel) {
        // payments started: the price keeps its fee; the new address's fee is noted and the difference settled below
        const stored = readTravel(now?.travel_details) ?? travel.details;
        bookingUpdate.travel_details = { ...stored, now: { fee: travel.fee, label: travel.details.label, miles: travel.details.miles } } as unknown as Prisma.InputJsonValue;
      }
      if (Object.keys(bookingUpdate).length) {
        await tx.booking.update({ where: { id: contract.booking_id }, data: bookingUpdate });
      }
      if (price) await this.assertPriceChangeable(tx, contract.booking_id);
      await this.applyAmendmentToCharges(tx, contract.booking_id, price, !!(changes.event_start_at || changes.scheduled_at));
      // the unpaid charges become the agreed plan's payments; paid ones stay as they are
      if (planChange) await replaceUnpaidCharges(tx, contract.booking_id, planChange);
    });
    if (executed && changes.venue_address) void this.geocoder?.booking(contract.booking_id);
    // the travel fee difference, through the usual paths: charged as an agreed fee, or given back (lowering what's
    // still owed first, then refunding; taken back from the vendor's balance if they were already paid)
    if (executed && travel?.mode === 'settle' && now) {
      const settled = travel.delta > 0
        ? this.extras?.chargeAgreedFee(contract.booking_id, { name: 'Travel fee change', amount: travel.delta, note: `New address: ${travel.details.label}` })
        : this.payments?.giveBack(contract.booking_id, now.vendor_id, { amount: -travel.delta, reason: 'the travel fee is lower for the new address' });
      await settled?.catch((e) => this.logger.error(`travel fee change ${contract.booking_id}`, e));
    }
    return { success: true, data: this.summary({ ...executed, signatures: [] }, role) };
  }

  async declineAmendment(contractId: string, user: AuthUser, meta: RequestMeta) {
    const { contract, role } = await this.contractForUser(contractId, user);
    if (!contract.supersedes_id || !PENDING_STATUSES.includes(contract.status)) {
      throw new BadRequestException('Only a pending amendment can be declined or withdrawn.');
    }
    if (isProposal(contract)) throw new BadRequestException(PROPOSAL_ON_BOOKING);
    if (role === 'ADMIN' || role === 'CLIENT') throw new ForbiddenException('Access denied');
    await this.prisma.$transaction(async (tx) => {
      await tx.bookingContract.update({
        where: { id: contract.id },
        data: { status: BookingContractStatus.VOID, voided_at: new Date(), void_reason: `Declined by ${role.toLowerCase()}` },
      });
      await this.audit(tx, { booking_contract_id: contract.id, actor_id: user.userId, actor_role: role, action: ContractAuditAction.VOIDED, meta, details: { reason: 'declined' } });
    });
    return { success: true };
  }

  // ─── Event planners ─────────────────────────────────────────────────────

  private async assertEventOwner(eventId: string, user: AuthUser) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId }, select: { id: true, name: true, event_planner_id: true } });
    if (!event) throw new NotFoundException('Event not found');
    if (event.event_planner_id !== user.userId && !(await this.isAdmin(user))) throw new ForbiddenException('Access denied');
    return event;
  }

  async eventContracts(eventId: string, user: AuthUser) {
    await this.assertEventOwner(eventId, user);
    const links = await this.prisma.eventBooking.findMany({
      where: { event_id: eventId },
      include: {
        booking: {
          select: {
            id: true,
            status: true,
            listing: { select: { title: true } },
            vendor: { select: { id: true, name: true, vendorProfile: { select: { business_name: true } } } },
            contracts: { orderBy: { version: 'desc' }, select: { id: true, status: true, version: true, executed_at: true, supersedes_id: true, merge_data: true } },
          },
        },
      },
    });
    const data = links.map(({ booking }) => {
      const current =
        booking.contracts.find((c) => c.status === BookingContractStatus.EXECUTED) ??
        booking.contracts.find((c) => PENDING_STATUSES.includes(c.status)) ??
        booking.contracts[0] ?? null;
      return {
        booking_id: booking.id,
        booking_status: booking.status,
        listing_title: booking.listing?.title ?? null,
        vendor_name: booking.vendor.vendorProfile?.business_name || booking.vendor.name,
        contract: current && { id: current.id, status: current.status, version: current.version, executed_at: current.executed_at, supersedes_id: current.supersedes_id },
        pending_amendment: booking.contracts.some((c) => c.supersedes_id && !isProposal(c) && PENDING_STATUSES.includes(c.status)),
      };
    });
    return { success: true, data, executed_count: data.filter((d) => d.contract?.status === BookingContractStatus.EXECUTED).length };
  }

  async eventZipLink(eventId: string, user: AuthUser) {
    const event = await this.assertEventOwner(eventId, user);
    const count = await this.prisma.bookingContract.count({
      where: { status: BookingContractStatus.EXECUTED, booking: { event_bookings: { some: { event_id: eventId } } } },
    });
    if (!count) throw new BadRequestException('No executed contracts for this event yet.');
    const name = `${event.name.replace(/[^\w-]+/g, '-').slice(0, 60) || 'event'}-contracts.zip`;
    return { success: true, data: { url: this.vendorContracts.downloadUrl(`zip:${eventId}`, user.userId, eventId, name) } };
  }

  async buildEventZip(eventId: string) {
    const contracts = await this.prisma.bookingContract.findMany({
      where: { status: BookingContractStatus.EXECUTED, booking: { event_bookings: { some: { event_id: eventId } } } },
      include: { booking: { select: { vendor: { select: { name: true, vendorProfile: { select: { business_name: true } } } } } } },
    });
    const zip = new JSZip();
    for (const c of contracts) {
      if (!c.executed_pdf_key) continue;
      const vendor = (c.booking.vendor.vendorProfile?.business_name || c.booking.vendor.name || 'vendor').replace(/[^\w-]+/g, '-');
      zip.file(`${vendor}-${c.booking_id.slice(0, 8)}-v${c.version}.pdf`, await PrivateStorage.get(c.executed_pdf_key));
    }
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  // ─── Admin ──────────────────────────────────────────────────────────────

  async adminBookingContracts(bookingId: string, adminId: string, meta: RequestMeta) {
    const contracts = await this.prisma.bookingContract.findMany({
      where: { booking_id: bookingId },
      include: {
        signatures: true,
        auditEvents: { orderBy: { created_at: 'asc' }, include: { actor: { select: { id: true, name: true, email: true } } } },
        vendor_contract: { select: { id: true, type: true, version: true, status: true } },
      },
      orderBy: { version: 'desc' },
    });
    if (!contracts.length) throw new NotFoundException('No contracts for this booking.');
    for (const c of contracts) {
      await this.audit(this.prisma, { booking_contract_id: c.id, actor_id: adminId, actor_role: 'ADMIN', action: ContractAuditAction.ADMIN_VIEWED, meta });
    }
    return {
      success: true,
      data: contracts.map((c) => ({
        ...c,
        signatures: c.signatures.map(({ signature_image_key, ...s }) => ({ ...s, has_signature_image: !!signature_image_key })),
      })),
    };
  }

  async adminDisableVendorContract(id: string, adminId: string, reason: string, meta: RequestMeta) {
    const vc = await this.prisma.vendorContract.findUnique({
      where: { id },
      include: { listings: true, vendor: { select: { id: true, name: true, email: true } } },
    });
    if (!vc) throw new NotFoundException('Vendor contract not found');
    if (vc.status === VendorContractStatus.DISABLED) throw new BadRequestException('Already disabled.');

    await this.prisma.$transaction(async (tx) => {
      await tx.vendorContract.update({
        where: { id },
        data: { status: VendorContractStatus.DISABLED, disabled_reason: reason, disabled_at: new Date(), disabled_by_id: adminId },
      });
      await this.audit(tx, { vendor_contract_id: id, actor_id: adminId, actor_role: 'ADMIN', action: ContractAuditAction.VENDOR_CONTRACT_DISABLED, meta, details: { reason } });
    });
    // move the vendor to the Vendly default for the same listings and categories
    await this.vendorContracts.createDefaultFromProfile(
      vc.vendor_id,
      vc.applies_to_all ? [] : vc.listings.map((l) => l.listing_id),
      vc.applies_to_all ? [] : vc.category_ids ?? [],
    );
    void this.notify(vc.vendor.id, vc.vendor.email, vc.vendor.name, {
      subject: 'Your uploaded contract was disabled',
      message: `An administrator disabled your uploaded contract. Reason: ${reason}. New bookings now use the Vendly default contract. You can review or update it in Contracts.`,
      ctaPath: '/vendor/contracts',
    });
    return { success: true };
  }

  // ─── Notifications ──────────────────────────────────────────────────────

  async notify(
    userId: string,
    email: string | null | undefined,
    name: string | null | undefined,
    n: {
      subject: string;
      message: string;
      bookingId?: string;
      contractId?: string;
      listingTitle?: string | null;
      ctaPath?: string;
      /** what tapping the push opens in the app (defaults to the booking) */
      pushData?: Record<string, unknown>;
    },
  ) {
    try {
      await this.push.sendToUser(userId, {
        title: n.subject,
        body: n.message.slice(0, 180),
        data: n.pushData ?? { type: 'contract', bookingId: n.bookingId, contractId: n.contractId },
      });
      if (email) {
        const path = n.ctaPath ?? (n.contractId ? `/contracts/${n.contractId}` : '/bookings');
        await this.mail.sendBookingNotification({
          to: email,
          recipientName: name ?? '',
          subject: n.subject,
          message: n.message,
          status: 'CONTRACT',
          listingTitle: n.listingTitle ?? 'Your booking',
          ctaUrl: `${appConfig().app.client_app_url}${path}`,
        });
      }
    } catch (err) {
      this.logger.warn(`Contract notification to ${userId} failed: ${(err as Error).message}`);
    }
  }

  async notifyCustomerSigned(bookingId: string) {
    const c = await this.prisma.bookingContract.findFirst({
      where: { booking_id: bookingId, status: BookingContractStatus.AWAITING_VENDOR },
      include: { booking: { include: { vendor: true, customer: true, listing: true } } },
    });
    if (!c) return;
    await this.notify(c.booking.vendor_id, c.booking.vendor.email, c.booking.vendor.name, {
      subject: `Signed request: ${c.booking.listing?.title ?? 'new booking'}`,
      message: `${c.booking.customer.name ?? 'A customer'} signed the contract and sent a booking request. Review it and tap Accept & Sign to confirm.`,
      bookingId,
      contractId: c.id,
      listingTitle: c.booking.listing?.title,
      ctaPath: `/vendor/bookings/${bookingId}`,
    });
  }

  /** Asks the planner's client to co-sign (push if they have an account, and email). */
  async notifyClientToSign(bookingId: string) {
    const c = await this.prisma.bookingContract.findFirst({
      where: { booking_id: bookingId, status: BookingContractStatus.AWAITING_CLIENT },
      include: { booking: { include: { customer: true, listing: true } } },
    });
    if (!c?.client_email) return;
    const client = await this.prisma.user.findFirst({ where: { email: { equals: c.client_email, mode: 'insensitive' }, deleted_at: null }, select: { id: true, name: true } });
    const link = await this.prisma.eventBooking.findFirst({ where: { booking_id: bookingId }, select: { event_id: true } });
    const n = {
      subject: `Please co-sign: ${c.booking.listing?.title ?? 'a booking for your event'}`,
      message: `${c.booking.customer.name ?? 'Your planner'} booked ${c.booking.listing?.title ?? 'a vendor'} for your event and asked you to co-sign the contract. Sign in to Vendly with this email to review and sign it.`,
      bookingId,
      contractId: c.id,
      listingTitle: c.booking.listing?.title,
      ctaPath: `/contracts/${c.id}`,
      // the client can't open the booking itself; the push opens the event's Contracts tab
      pushData: { type: 'cosign', eventId: link?.event_id, contractId: c.id },
    };
    if (client) return this.notify(client.id, c.client_email, client.name, n);
    await this.mail
      .sendBookingNotification({
        to: c.client_email,
        recipientName: '',
        subject: n.subject,
        message: n.message,
        status: 'CONTRACT',
        listingTitle: n.listingTitle ?? 'Your booking',
        ctaUrl: `${appConfig().app.client_app_url}${n.ctaPath}`,
      })
      .catch((err) => this.logger.warn(`Client co-sign email failed: ${(err as Error).message}`));
  }

  /** The client co-signed: the vendor can now accept, and the planner hears about it. */
  private async notifyClientSigned(bookingId: string) {
    const c = await this.prisma.bookingContract.findFirst({
      where: { booking_id: bookingId, status: BookingContractStatus.AWAITING_VENDOR },
      include: { booking: { include: { vendor: true, customer: true, listing: true } } },
    });
    if (!c) return;
    const title = c.booking.listing?.title ?? 'a booking';
    await this.notify(c.booking.vendor_id, c.booking.vendor.email, c.booking.vendor.name, {
      subject: `Ready to accept: ${title}`,
      message: `The client co-signed the contract for ${title}. Review it and tap Accept & Sign to confirm.`,
      bookingId,
      contractId: c.id,
      listingTitle: title,
      ctaPath: `/vendor/bookings/${bookingId}`,
    });
    await this.notify(c.booking.customer_id, c.booking.customer.email, c.booking.customer.name, {
      subject: `Your client signed: ${title}`,
      message: `Your client co-signed the contract for ${title}. It now goes to the vendor to accept.`,
      bookingId,
      contractId: c.id,
      listingTitle: title,
    });
  }

  private async notifyExecuted(contractId: string) {
    const c = await this.prisma.bookingContract.findUniqueOrThrow({
      where: { id: contractId },
      include: { booking: { include: { vendor: true, customer: true, listing: true } } },
    });
    const parties: { id: string; email: string | null; name: string | null }[] = [c.booking.customer, c.booking.vendor];
    // a client who co-signed gets the signed copy too
    const clientSig = await this.prisma.contractSignature.findFirst({
      where: { booking_contract_id: c.id, role: ContractSignerRole.CLIENT, user_id: { not: null } },
      select: { user: { select: { id: true, email: true, name: true } } },
    });
    if (clientSig?.user) parties.push(clientSig.user);
    for (const p of parties) {
      await this.notify(p.id, p.email, p.name, {
        subject: `Contract signed: ${c.booking.listing?.title ?? 'your booking'}`,
        message: `The contract for booking ${c.booking_id} is now executed (version ${c.version}, verification ${c.verification_code}). Download the signed PDF from the booking.`,
        bookingId: c.booking_id,
        contractId: c.id,
        listingTitle: c.booking.listing?.title,
      });
      await this.audit(this.prisma, { booking_contract_id: c.id, action: ContractAuditAction.EMAILED, details: { to: p.id } });
    }
  }

  /** 24h reminders for unsigned contracts; 48h notice to both sides for stalled amendments. */
  @Cron(CronExpression.EVERY_HOUR)
  cronReminders() {
    return withJobLock(this.prisma, 'contract-reminders', () => this.sendReminders());
  }

  async sendReminders(now = new Date()) {
    const pending = await this.prisma.bookingContract.findMany({
      where: {
        status: { in: [BookingContractStatus.AWAITING_CUSTOMER, BookingContractStatus.AWAITING_CLIENT, BookingContractStatus.AWAITING_VENDOR] },
        created_at: { lte: new Date(now.getTime() - 24 * HOUR) },
        // the request's contract while the vendor's suggested changes wait for the customer: the vendor can't sign it now
        NOT: { status: BookingContractStatus.AWAITING_VENDOR, booking: { contracts: { some: { status: BookingContractStatus.AWAITING_CUSTOMER } } } },
      },
      include: { booking: { include: { vendor: true, customer: true, listing: true } } },
      take: 200,
    });
    let sent = 0;
    for (const c of pending) {
      const age = now.getTime() - c.created_at.getTime();
      const last = c.last_reminder_at?.getTime() ?? 0;
      const signer = c.status === BookingContractStatus.AWAITING_VENDOR ? c.booking.vendor : c.booking.customer;
      const title = c.booking.listing?.title ?? 'your booking';

      const proposal = isProposal(c);
      const amendmentNoticeDue = !!c.supersedes_id && !proposal && age >= 48 * HOUR && last < c.created_at.getTime() + 48 * HOUR;
      if (proposal && !c.last_reminder_at && c.status === BookingContractStatus.AWAITING_CUSTOMER) {
        // the vendor's suggested changes, still waiting for the customer (the request waits with them)
        await this.notify(c.booking.customer_id, c.booking.customer.email, c.booking.customer.name, {
          subject: `Suggested changes waiting for you: ${title}`,
          message: `${c.booking.vendor.name ?? 'The vendor'} suggested changes to your request a day ago. Review them on the booking, then approve or decline.`,
          bookingId: c.booking_id,
          listingTitle: title,
          ctaPath: `/bookings/${c.booking_id}`,
          pushData: { type: 'booking', bookingId: c.booking_id },
        });
      } else if (amendmentNoticeDue) {
        for (const p of [c.booking.vendor, c.booking.customer]) {
          await this.notify(p.id, p.email, p.name, {
            subject: `Amendment still unsigned: ${title}`,
            message: 'A contract amendment has been waiting for a signature for 48 hours. The original contract remains in force until the amendment is signed.',
            bookingId: c.booking_id,
            contractId: c.id,
            listingTitle: title,
          });
        }
      } else if (!c.last_reminder_at && c.status === BookingContractStatus.AWAITING_CLIENT) {
        await this.notifyClientToSign(c.booking_id);
      } else if (!c.last_reminder_at) {
        // waiting for the vendor since it last changed hands (a client's co-signature, or the customer's answer
        // to suggested changes), not since the version was made
        if (c.status === BookingContractStatus.AWAITING_VENDOR && now.getTime() - c.updated_at.getTime() < 24 * HOUR) continue;
        await this.notify(signer.id, signer.email, signer.name, {
          subject: `Contract waiting for your signature: ${title}`,
          message: 'A contract has been waiting for your signature for over 24 hours.',
          bookingId: c.booking_id,
          contractId: c.id,
          listingTitle: title,
          ctaPath: c.status === BookingContractStatus.AWAITING_VENDOR && (!c.supersedes_id || proposal) ? `/vendor/bookings/${c.booking_id}` : undefined,
        });
      } else {
        continue;
      }
      await this.prisma.bookingContract.update({ where: { id: c.id }, data: { last_reminder_at: now } });
      sent++;
    }
    return sent;
  }
}

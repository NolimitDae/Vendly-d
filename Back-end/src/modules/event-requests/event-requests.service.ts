import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ListingStatus } from 'prisma/generated/enums';
import { geocode } from 'src/modules/geo/geo';
import { ChatExtrasService } from 'src/modules/chat/extras/chat-extras.service';
import { assertCanMessage, blockSets } from 'src/modules/chat/safety/block';
import { PushService } from 'src/modules/push/push.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { listingServes } from './match';

const DAY = 24 * 3600 * 1000;
/** Open requests one customer can have at once. */
export const MAX_OPEN_PER_CUSTOMER = 5;
/** Quotes one request takes before it stops showing to vendors. */
export const MAX_RESPONSES = 10;
/** Requests from suspended or deleted customers aren't shown: they can't sign in to answer a quote. */
const ACTIVE_CUSTOMER = { deleted_at: null, OR: [{ status: null }, { status: { not: 0 } }] };
/** Vendors told about one new request. */
const MAX_PUSHES = 100;

export type CreateEventRequest = { category_id: string; location: string; event_date: string; budget?: number | null; guests?: number | null; details: string };
export type RespondToRequest = { listing_id: string; amount: number; message: string };

const money = (v: unknown) => (v == null ? null : Number(v));
const shortDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * Event requests: a customer describes their event once, and vendors who serve that kind of
 * service in that area send a free quote into a chat. Vendors pay nothing to see or answer one.
 */
@Injectable()
export class EventRequestsService {
  constructor(
    private prisma: PrismaService,
    private chat: ChatExtrasService,
    private push: PushService,
  ) {}

  private async place(text: string) {
    try {
      return await geocode(text, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(2500) }));
    } catch {
      return null;
    }
  }

  async create(customerId: string, dto: CreateEventRequest, now = new Date()) {
    const details = dto.details?.trim() ?? '';
    const location = dto.location?.trim() ?? '';
    if (details.length < 10) throw new BadRequestException('Tell vendors a little more about your event (at least 10 characters).');
    if (details.length > 2000) throw new BadRequestException('Keep the details under 2000 characters.');
    if (location.length < 2) throw new BadRequestException('Add where the event is.');
    const date = new Date(dto.event_date);
    if (Number.isNaN(date.getTime()) || date.getTime() < now.getTime() - DAY) throw new BadRequestException('Pick an event date in the future.');
    if (date.getTime() > now.getTime() + 2 * 365 * DAY) throw new BadRequestException('Pick a date within the next two years.');
    const budget = dto.budget == null ? null : Math.round(Number(dto.budget) * 100) / 100;
    if (budget != null && !(budget >= 1 && budget <= 1_000_000)) throw new BadRequestException('Budget must be between $1 and $1,000,000.');
    const guests = dto.guests == null ? null : Math.round(Number(dto.guests));
    if (guests != null && !(guests >= 1 && guests <= 100_000)) throw new BadRequestException('Guest count must be at least 1.');

    const category = await this.prisma.serviceCategory.findUnique({ where: { id: dto.category_id }, select: { id: true, name: true } });
    if (!category) throw new BadRequestException('Pick what kind of vendor you need.');
    // requests for events already past don't count against the limit
    const open = await this.prisma.eventRequest.count({ where: { customer_id: customerId, status: 'OPEN', event_date: { gte: new Date(now.getTime() - DAY) } } });
    if (open >= MAX_OPEN_PER_CUSTOMER) throw new BadRequestException(`You can have ${MAX_OPEN_PER_CUSTOMER} open requests at once. Close one first.`);

    const spot = await this.place(location);
    const request = await this.prisma.eventRequest.create({
      data: { customer_id: customerId, category_id: category.id, location, lat: spot?.lat ?? null, lng: spot?.lng ?? null, event_date: date, budget, guests, details },
    });

    void this.notifyVendors(request, category.name, customerId).catch(() => undefined);
    return { success: true, data: this.format(request, category.name) };
  }

  /** Push the vendors whose live packages in this category reach the event. */
  private async notifyVendors(request: { id: string; category_id: string; location: string; lat: number | null; lng: number | null; event_date: Date }, categoryName: string, customerId: string) {
    const listings = await this.prisma.vendorListing.findMany({
      where: { category_id: request.category_id, status: ListingStatus.ACTIVE, deleted_at: null, vendor_id: { not: customerId } },
      select: { vendor_id: true, location: true, lat: true, lng: true, service_radius_miles: true },
    });
    // nobody the customer blocked, or who blocked them, hears about it
    const { blockedByMe, blockedMe } = await blockSets(this.prisma, customerId);
    const vendors = [...new Set(listings.filter((l) => listingServes(l, request)).map((l) => l.vendor_id))]
      .filter((v) => !blockedByMe.has(v) && !blockedMe.has(v))
      .slice(0, MAX_PUSHES);
    for (const vendorId of vendors) {
      void this.push.sendToUser(
        vendorId,
        { title: 'New event request near you', body: `${categoryName} for ${shortDate(request.event_date)} in ${request.location}. Send a free quote.`, data: { type: 'event_request', requestId: request.id } },
        'booking_updates',
      );
    }
    return vendors.length;
  }

  private format(r: { id: string; created_at: Date; location: string; event_date: Date; budget: unknown; guests: number | null; details: string; status: string; category_id: string }, categoryName?: string) {
    return {
      id: r.id,
      created_at: r.created_at,
      category_id: r.category_id,
      category: categoryName ?? null,
      location: r.location,
      event_date: r.event_date,
      budget: money(r.budget),
      guests: r.guests,
      details: r.details,
      status: r.status,
    };
  }

  /** The customer's requests, newest first, with the quotes vendors sent. */
  async mine(customerId: string) {
    const rows = await this.prisma.eventRequest.findMany({
      where: { customer_id: customerId },
      orderBy: { created_at: 'desc' },
      take: 50,
      include: {
        category: { select: { name: true } },
        responses: {
          orderBy: { created_at: 'asc' },
          select: {
            id: true,
            created_at: true,
            conversation_id: true,
            quote_id: true,
            vendor: { select: { id: true, first_name: true, last_name: true, vendorProfile: { select: { business_name: true, logo: true } } } },
          },
        },
      },
    });
    const quoteIds = rows.flatMap((r) => r.responses.map((x) => x.quote_id)).filter((x): x is string => !!x);
    const quotes = quoteIds.length ? await this.prisma.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, amount: true, status: true, title: true } }) : [];
    const byId = new Map(quotes.map((q) => [q.id, q]));
    return {
      success: true,
      data: rows.map((r) => ({
        ...this.format(r, r.category?.name),
        responses: r.responses.map((x) => {
          const q = x.quote_id ? byId.get(x.quote_id) : undefined;
          return {
            id: x.id,
            created_at: x.created_at,
            conversation_id: x.conversation_id,
            vendor: {
              id: x.vendor.id,
              name: x.vendor.vendorProfile?.business_name || [x.vendor.first_name, x.vendor.last_name].filter(Boolean).join(' '),
              logo: x.vendor.vendorProfile?.logo ?? null,
            },
            quote: q ? { id: q.id, title: q.title, amount: Number(q.amount), status: q.status } : null,
          };
        }),
      })),
    };
  }

  async close(customerId: string, id: string) {
    const done = await this.prisma.eventRequest.updateMany({ where: { id, customer_id: customerId, status: 'OPEN' }, data: { status: 'CLOSED' } });
    if (done.count !== 1) throw new NotFoundException('Request not found or already closed');
    return { success: true, data: { id, status: 'CLOSED' } };
  }

  /** Open requests a vendor can quote: their live packages' categories, within reach, event still ahead. */
  async forVendor(vendorId: string, now = new Date()) {
    const listings = await this.prisma.vendorListing.findMany({
      where: { vendor_id: vendorId, status: ListingStatus.ACTIVE, deleted_at: null, category_id: { not: null } },
      select: { id: true, title: true, price: true, category_id: true, location: true, lat: true, lng: true, service_radius_miles: true },
    });
    const categories = [...new Set(listings.map((l) => l.category_id!))];
    if (!categories.length) return { success: true, data: [], has_listings: false };

    const rows = await this.prisma.eventRequest.findMany({
      where: { status: 'OPEN', category_id: { in: categories }, event_date: { gte: new Date(now.getTime() - DAY) }, customer_id: { not: vendorId }, customer: ACTIVE_CUSTOMER },
      orderBy: { created_at: 'desc' },
      take: 200,
      include: {
        category: { select: { name: true } },
        customer: { select: { first_name: true } },
        responses: { select: { vendor_id: true } },
      },
    });
    // requests from anyone the vendor blocked, or who blocked the vendor, stay hidden
    const { blockedByMe, blockedMe } = await blockSets(this.prisma, vendorId);
    const data = rows
      .filter((r) => !blockedByMe.has(r.customer_id) && !blockedMe.has(r.customer_id))
      .map((r) => {
        const mine = listings.filter((l) => l.category_id === r.category_id && listingServes(l, r));
        if (!mine.length) return null;
        const responded = r.responses.some((x) => x.vendor_id === vendorId);
        if (!responded && r.responses.length >= MAX_RESPONSES) return null;
        return {
          ...this.format(r, r.category?.name),
          customer_first_name: r.customer?.first_name ?? 'A customer',
          responses: r.responses.length,
          responded,
          listings: mine.map((l) => ({ id: l.id, title: l.title, price: Number(l.price) })),
        };
      })
      .filter(Boolean);
    return { success: true, data, has_listings: true };
  }

  /** A vendor answers a request with a quote in a 1:1 chat with the customer. */
  async respond(vendorId: string, id: string, dto: RespondToRequest) {
    const request = await this.prisma.eventRequest.findUnique({
      where: { id },
      include: { category: { select: { name: true } }, customer: { select: { status: true, deleted_at: true } }, responses: { select: { vendor_id: true } } },
    });
    if (!request) throw new NotFoundException('Request not found');
    if (request.status !== 'OPEN' || request.customer.status === 0 || request.customer.deleted_at) throw new BadRequestException('This request is closed.');
    if (request.customer_id === vendorId) throw new ForbiddenException('This is your own request.');
    if (request.responses.some((x) => x.vendor_id === vendorId)) throw new BadRequestException('You already sent a quote for this request.');
    if (request.responses.length >= MAX_RESPONSES) throw new BadRequestException('This request already has enough quotes.');
    const message = dto.message?.trim() ?? '';
    if (message.length < 10) throw new BadRequestException('Add a short note for the customer (at least 10 characters).');
    if (message.length > 2000) throw new BadRequestException('Keep the note under 2000 characters.');

    const listing = await this.prisma.vendorListing.findFirst({
      where: { id: dto.listing_id, vendor_id: vendorId, status: ListingStatus.ACTIVE, deleted_at: null },
      select: { id: true, category_id: true },
    });
    if (!listing) throw new BadRequestException('Pick one of your live packages for this quote.');
    if (listing.category_id !== request.category_id) throw new BadRequestException(`Pick a ${request.category?.name ?? 'matching'} package for this request.`);
    await assertCanMessage(this.prisma, vendorId, request.customer_id);

    let conv = await this.prisma.conversation.findFirst({
      where: { is_group: false, AND: [{ participants: { some: { userId: vendorId } } }, { participants: { some: { userId: request.customer_id } } }] },
      select: { id: true },
    });
    if (!conv) conv = await this.prisma.conversation.create({ data: { participants: { create: [{ userId: vendorId }, { userId: request.customer_id }] } }, select: { id: true } });
    // the customer asked for quotes, so the vendor's answer counts as a reply (lifts the first-message limit)
    await this.prisma.conversation.updateMany({ where: { id: conv.id, vendor_replied_at: null }, data: { vendor_replied_at: new Date() } });

    // claim the slot first so two quick taps can't send two quotes
    let response: { id: string };
    try {
      response = await this.prisma.eventRequestResponse.create({ data: { request_id: request.id, vendor_id: vendorId, conversation_id: conv.id }, select: { id: true } });
    } catch (e: any) {
      if (e?.code === 'P2002') throw new BadRequestException('You already sent a quote for this request.');
      throw e;
    }
    const title = `${request.category?.name ?? 'Your event'} for ${shortDate(request.event_date)}`;
    try {
      const sent = await this.chat.createQuote(conv.id, vendorId, { listing_id: listing.id, title, description: message, amount: dto.amount, expires_in_days: 14 });
      const quoteId = (sent.data as { quote?: { id?: string } | null })?.quote?.id ?? null;
      if (quoteId) await this.prisma.eventRequestResponse.update({ where: { id: response.id }, data: { quote_id: quoteId } });
    } catch (e) {
      await this.prisma.eventRequestResponse.delete({ where: { id: response.id } }).catch(() => undefined);
      throw e;
    }
    return { success: true, data: { id: response.id, conversation_id: conv.id } };
  }
}

import { BadRequestException } from '@nestjs/common';
import { EventRequestsService, MAX_OPEN_PER_CUSTOMER } from './event-requests.service';

jest.mock('src/modules/geo/geo', () => ({ ...jest.requireActual('src/modules/geo/geo'), geocode: jest.fn().mockResolvedValue(null) }));
jest.mock('src/modules/chat/safety/block', () => ({ ...jest.requireActual('src/modules/chat/safety/block'), assertCanMessage: jest.fn().mockResolvedValue(undefined) }));

const NOW = new Date('2027-01-01T12:00:00Z');
const IN_A_MONTH = '2027-02-01T00:00:00Z';

function setup() {
  const prisma: any = {
    serviceCategory: { findUnique: jest.fn().mockResolvedValue({ id: 'cat', name: 'DJ' }) },
    eventRequest: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation(({ data }) => ({ id: 'r1', created_at: NOW, status: 'OPEN', ...data })),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    vendorListing: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    conversation: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }), create: jest.fn(), updateMany: jest.fn() },
    userBlock: { findMany: jest.fn().mockResolvedValue([]) },
    eventRequestResponse: { create: jest.fn().mockResolvedValue({ id: 'resp1' }), update: jest.fn(), delete: jest.fn().mockResolvedValue({}) },
  };
  const chat: any = { createQuote: jest.fn().mockResolvedValue({ success: true, data: { quote: { id: 'q1' } } }) };
  const push: any = { sendToUser: jest.fn().mockResolvedValue(undefined) };
  return { prisma, chat, push, service: new EventRequestsService(prisma, chat, push) };
}

const valid = { category_id: 'cat', location: 'Austin, TX', event_date: IN_A_MONTH, details: 'Wedding reception, 4 hours of music' };

describe('EventRequestsService.create', () => {
  it('saves a valid request', async () => {
    const { service, prisma } = setup();
    const res = await service.create('cust', { ...valid, budget: 800, guests: 120 }, NOW);
    expect(res.data).toMatchObject({ category: 'DJ', budget: 800, guests: 120, status: 'OPEN' });
    expect(prisma.eventRequest.create).toHaveBeenCalled();
  });

  it('rejects past dates, short details and too many open requests', async () => {
    const { service, prisma } = setup();
    await expect(service.create('cust', { ...valid, event_date: '2026-06-01' }, NOW)).rejects.toThrow(BadRequestException);
    await expect(service.create('cust', { ...valid, details: 'short' }, NOW)).rejects.toThrow(BadRequestException);
    prisma.eventRequest.count.mockResolvedValue(MAX_OPEN_PER_CUSTOMER);
    await expect(service.create('cust', valid, NOW)).rejects.toThrow(/open requests/);
  });

  it('tells matching vendors, not the customer', async () => {
    const { service, prisma, push } = setup();
    prisma.vendorListing.findMany.mockResolvedValue([
      { vendor_id: 'v1', location: 'Austin, TX', lat: null, lng: null, service_radius_miles: null },
      { vendor_id: 'v1', location: 'Austin', lat: null, lng: null, service_radius_miles: null },
      { vendor_id: 'v2', location: 'Houston, TX', lat: null, lng: null, service_radius_miles: null },
    ]);
    await service.create('cust', valid, NOW);
    await new Promise((r) => setImmediate(r));
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
    expect(push.sendToUser.mock.calls[0][0]).toBe('v1');
  });
});

describe('EventRequestsService blocks', () => {
  it('does not tell a vendor the customer blocked', async () => {
    const { service, prisma, push } = setup();
    prisma.userBlock.findMany.mockResolvedValue([{ blocker_id: 'cust', blocked_id: 'v1' }]);
    prisma.vendorListing.findMany.mockResolvedValue([
      { vendor_id: 'v1', location: 'Austin, TX', lat: null, lng: null, service_radius_miles: null },
      { vendor_id: 'v2', location: 'Austin, TX', lat: null, lng: null, service_radius_miles: null },
    ]);
    await service.create('cust', valid, NOW);
    await new Promise((r) => setImmediate(r));
    expect(push.sendToUser.mock.calls.map((c: any[]) => c[0])).toEqual(['v2']);
  });

  it('hides requests from a customer who blocked the vendor', async () => {
    const { service, prisma } = setup();
    prisma.userBlock.findMany.mockResolvedValue([{ blocker_id: 'cust', blocked_id: 'v1' }]);
    prisma.vendorListing.findMany.mockResolvedValue([{ id: 'l1', title: 'DJ night', price: 500, category_id: 'cat', location: 'Austin, TX', lat: null, lng: null, service_radius_miles: null }]);
    prisma.eventRequest.findMany.mockResolvedValue([
      { id: 'r1', customer_id: 'cust', created_at: NOW, category_id: 'cat', location: 'Austin', lat: null, lng: null, event_date: new Date(IN_A_MONTH), budget: null, guests: null, details: 'x'.repeat(20), status: 'OPEN', category: { name: 'DJ' }, customer: { first_name: 'Sam' }, responses: [] },
    ]);
    expect((await service.forVendor('v1', NOW)).data).toEqual([]);
  });
});

describe('EventRequestsService.respond', () => {
  const request = { id: 'r1', status: 'OPEN', customer_id: 'cust', category_id: 'cat', event_date: new Date(IN_A_MONTH), category: { name: 'DJ' }, customer: { status: 1, deleted_at: null as Date | null }, responses: [] as { vendor_id: string }[] };
  const dto = { listing_id: 'l1', amount: 650, message: 'Happy to play your reception!' };

  it('sends a quote into the 1:1 chat and records it', async () => {
    const { service, prisma, chat } = setup();
    prisma.eventRequest.findUnique.mockResolvedValue(request);
    prisma.vendorListing.findFirst.mockResolvedValue({ id: 'l1', category_id: 'cat' });
    const res = await service.respond('v1', 'r1', dto);
    expect(res.data).toEqual({ id: 'resp1', conversation_id: 'c1' });
    expect(chat.createQuote).toHaveBeenCalledWith('c1', 'v1', expect.objectContaining({ listing_id: 'l1', amount: 650, expires_in_days: 14 }));
    expect(prisma.eventRequestResponse.update).toHaveBeenCalledWith({ where: { id: 'resp1' }, data: { quote_id: 'q1' } });
  });

  it('refuses a second quote, a closed request and a package in another category', async () => {
    const { service, prisma } = setup();
    prisma.eventRequest.findUnique.mockResolvedValue({ ...request, responses: [{ vendor_id: 'v1' }] });
    await expect(service.respond('v1', 'r1', dto)).rejects.toThrow(/already sent/);
    prisma.eventRequest.findUnique.mockResolvedValue({ ...request, status: 'CLOSED' });
    await expect(service.respond('v1', 'r1', dto)).rejects.toThrow(/closed/);
    // a customer who was suspended or deleted their account can't answer a quote
    prisma.eventRequest.findUnique.mockResolvedValue({ ...request, customer: { status: 0, deleted_at: null } });
    await expect(service.respond('v1', 'r1', dto)).rejects.toThrow(/closed/);
    prisma.eventRequest.findUnique.mockResolvedValue({ ...request, customer: { status: 0, deleted_at: new Date() } });
    await expect(service.respond('v1', 'r1', dto)).rejects.toThrow(/closed/);
    prisma.eventRequest.findUnique.mockResolvedValue(request);
    prisma.vendorListing.findFirst.mockResolvedValue({ id: 'l1', category_id: 'other' });
    await expect(service.respond('v1', 'r1', dto)).rejects.toThrow(/DJ package/);
  });

  it('frees the slot when the quote fails', async () => {
    const { service, prisma, chat } = setup();
    prisma.eventRequest.findUnique.mockResolvedValue(request);
    prisma.vendorListing.findFirst.mockResolvedValue({ id: 'l1', category_id: 'cat' });
    chat.createQuote.mockRejectedValue(new BadRequestException('blocked'));
    await expect(service.respond('v1', 'r1', dto)).rejects.toThrow('blocked');
    expect(prisma.eventRequestResponse.delete).toHaveBeenCalledWith({ where: { id: 'resp1' } });
  });
});

describe('EventRequestsService.forVendor', () => {
  it('shows only requests the vendor can serve, with first names', async () => {
    const { service, prisma } = setup();
    prisma.vendorListing.findMany.mockResolvedValue([{ id: 'l1', title: 'DJ night', price: 500, category_id: 'cat', location: 'Austin, TX', lat: null, lng: null, service_radius_miles: null }]);
    prisma.eventRequest.findMany.mockResolvedValue([
      { id: 'r1', customer_id: 'cust', created_at: NOW, category_id: 'cat', location: 'Austin', lat: null, lng: null, event_date: new Date(IN_A_MONTH), budget: null, guests: null, details: 'x'.repeat(20), status: 'OPEN', category: { name: 'DJ' }, customer: { first_name: 'Sam' }, responses: [] },
      { id: 'r2', customer_id: 'c2', created_at: NOW, category_id: 'cat', location: 'Houston', lat: null, lng: null, event_date: new Date(IN_A_MONTH), budget: null, guests: null, details: 'x'.repeat(20), status: 'OPEN', category: { name: 'DJ' }, customer: { first_name: 'Al' }, responses: [] },
    ]);
    const res = await service.forVendor('v1', NOW);
    expect(res.data).toHaveLength(1);
    expect(res.data[0]).toMatchObject({ id: 'r1', customer_first_name: 'Sam', responded: false, listings: [{ id: 'l1', title: 'DJ night', price: 500 }] });
  });

  it('says so when the vendor has no live packages', async () => {
    const { service } = setup();
    expect(await service.forVendor('v1', NOW)).toEqual({ success: true, data: [], has_listings: false });
  });
});

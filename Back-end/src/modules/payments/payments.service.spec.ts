import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { BookingStatus, InstallmentStatus, PaymentPlan } from 'prisma/generated/enums';
import { StripePayment } from 'src/common/lib/Payment/stripe/StripePayment';
import { MailService } from 'src/mail/mail.service';
import { PushService } from 'src/modules/push/push.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaymentsService, EARLY_RELEASE_OWING, CHARGEBACK_HOLD } from './payments.service';
import { __setFeeCache } from 'src/modules/platform/platform-settings.service';

jest.mock('src/common/lib/Payment/stripe/StripePayment', () => ({
  StripePayment: {
    retrieveTransfer: jest.fn(),
    reverseTransfer: jest.fn(),
    createCustomer: jest.fn(),
    createSetupIntent: jest.fn(),
    listCards: jest.fn(),
    getCustomerByID: jest.fn(),
    retrievePaymentMethod: jest.fn(),
    detachPaymentMethod: jest.fn(),
    setCustomerDefaultPaymentMethodId: jest.fn(),
    chargeSavedCard: jest.fn(),
    capturePaymentIntent: jest.fn(),
    cancelPaymentIntent: jest.fn(),
    transferForBooking: jest.fn(),
    chargeOf: jest.fn(),
    retrievePaymentIntent: jest.fn(),
    refundPaymentIntent: jest.fn(),
    retrieveCheckoutSession: jest.fn(),
  },
}));
jest.mock('src/config/app.config', () => ({ __esModule: true, default: () => ({ app: { client_app_url: 'https://app.test' }, support: { email: 'support@vendlymarketplace.com' } }) }));

const DAY = 24 * 3600 * 1000;

const prisma = {

  chargeback: { count: jest.fn().mockResolvedValue(0) },
  user: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn().mockResolvedValue([{ id: 'admin1' }]) },
  booking: { findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn(), findMany: jest.fn() },
  bookingInstallment: { findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  bookingProof: { findFirst: jest.fn() },
  paymentTransaction: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn(), count: jest.fn().mockResolvedValue(0), aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }) },
  vendorListing: { findUnique: jest.fn() },
  rentalReservation: { count: jest.fn().mockResolvedValue(0) },
  bookingExtra: { updateMany: jest.fn().mockResolvedValue({ count: 0 }), findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
  $transaction: jest.fn(),
  $queryRaw: jest.fn().mockResolvedValue([]),
};
const mail = { sendBookingNotification: jest.fn().mockResolvedValue(undefined) };
const push = { sendToUser: jest.fn().mockResolvedValue(undefined) };

const bookingRef = {
  id: 'b1',
  customer_id: 'c1',
  payment_method_id: 'pm_1',
  status: BookingStatus.CONFIRMED,
  listing: { title: 'Bridal Glam' },
  customer: { email: 'amara@x.com', name: 'Amara', billing_id: 'cus_1' },
};
const installment = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  booking_id: 'b1',
  sequence: 1,
  label: '50% deposit',
  amount: 247.5,
  fee_amount: 22.5,
  currency: 'usd',
  due_at: new Date(),
  status: InstallmentStatus.SCHEDULED,
  capture_manually: false,
  payment_intent_id: null,
  attempts: 0,
  next_attempt_at: null,
  last_error: null,
  paid_at: null,
  refunded_amount: 0,
  kind: 'charge',
  booking: bookingRef,
  ...over,
});

describe('PaymentsService', () => {
  let service: PaymentsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((fn: any) => (typeof fn === 'function' ? fn(prisma) : Promise.all(fn)));
    prisma.bookingInstallment.updateMany.mockResolvedValue({ count: 1 });
    prisma.bookingInstallment.update.mockImplementation(({ data }: any) => Promise.resolve({ ...installment(), ...data }));
    prisma.bookingInstallment.findUniqueOrThrow.mockImplementation(({ where }: any) => Promise.resolve(installment({ id: where.id, status: InstallmentStatus.PAID, payment_intent_id: 'pi_1' })));
    prisma.booking.updateMany.mockResolvedValue({ count: 1 });
    prisma.booking.findUnique.mockResolvedValue({ customer_id: 'c1' });
    const module = await Test.createTestingModule({
      providers: [PaymentsService, { provide: PrismaService, useValue: prisma }, { provide: MailService, useValue: mail }, { provide: PushService, useValue: push }],
    }).compile();
    service = module.get(PaymentsService);
  });

  describe('chargeInstallment', () => {
    it('charges the saved card off-session and marks the installment paid', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment());
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_1', status: 'succeeded' });

      await service.chargeInstallment('i1');

      expect(StripePayment.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ amount: 247.5, customerId: 'cus_1', paymentMethodId: 'pm_1', captureManually: false, idempotencyKey: 'inst-i1-1-0' }));
      // guarded: only a call that actually moves it to PAID counts
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'i1', status: { not: InstallmentStatus.PAID } }, data: expect.objectContaining({ status: InstallmentStatus.PAID, payment_intent_id: 'pi_1' }) }));
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({ where: { id: 'b1', paid_at: null }, data: { paid_at: expect.any(Date) } });
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'booking_installment', status: 'succeeded', amount: 247.5 }) }));
    });

    it("charges a planner's client's card on the client's own Stripe customer", async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...bookingRef, payer_id: 'client-1', payer: { billing_id: 'cus_client' }, payment_method_id: 'pm_client' } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_1', status: 'succeeded' });
      await service.chargeInstallment('i1');
      expect(StripePayment.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'cus_client', paymentMethodId: 'pm_client' }));
    });

    it('charges a card picked for one payment on whoever owns it', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...bookingRef, payer_id: 'client-1', payer: { billing_id: 'cus_client' } } }));
      (StripePayment.retrievePaymentMethod as jest.Mock).mockResolvedValue({ customer: 'cus_planner' });
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_1', status: 'succeeded' });
      await service.chargeInstallment('i1', 'pm_planner');
      expect(StripePayment.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'cus_planner', paymentMethodId: 'pm_planner' }));
    });

    it('keeps a declined installment scheduled for a retry in 24 hours and tells the customer', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment());
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'card_declined', raw: { message: 'Your card was declined.' } });

      const before = Date.now();
      await service.chargeInstallment('i1');

      const data = prisma.bookingInstallment.update.mock.calls[0][0].data;
      expect(data.status).toBe(InstallmentStatus.SCHEDULED);
      expect(data.attempts).toBe(1);
      expect(data.next_attempt_at.getTime()).toBeGreaterThanOrEqual(before + DAY - 1000);
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'amara@x.com', status: 'PAYMENT_FAILED' }));
      expect(push.sendToUser).toHaveBeenCalledWith('c1', expect.objectContaining({ title: 'Payment problem' }), 'payments');
    });

    it('gives up after the third attempt', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ attempts: 2 }));
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'card_declined', raw: { message: 'Declined' } });

      await service.chargeInstallment('i1');

      expect(StripePayment.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'inst-i1-3-0' }));
      expect(prisma.bookingInstallment.update.mock.calls[0][0].data).toMatchObject({ status: InstallmentStatus.FAILED, attempts: 3, next_attempt_at: null });
    });

    it('fails straight away when the bank wants the customer present', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment());
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'authentication_required', raw: { message: 'Authentication required', payment_intent: { id: 'pi_x' } } });

      await service.chargeInstallment('i1');

      expect(prisma.bookingInstallment.update.mock.calls[0][0].data).toMatchObject({ status: InstallmentStatus.FAILED, payment_intent_id: 'pi_x' });
    });

    it('holds (does not capture) a pay-after-service charge', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ capture_manually: true }));
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_h', status: 'requires_capture' });

      await service.chargeInstallment('i1');

      expect(StripePayment.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ captureManually: true }));
      expect(prisma.bookingInstallment.update.mock.calls[0][0].data).toMatchObject({ status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_h' });
      expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    });

    it('cancels instead of charging when the booking was cancelled', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...bookingRef, status: BookingStatus.CANCELLED } }));
      await service.chargeInstallment('i1');
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();
      expect(prisma.bookingInstallment.update).toHaveBeenCalledWith({ where: { id: 'i1' }, data: { status: InstallmentStatus.CANCELLED } });
    });

    it('does not double charge when another worker already claimed the attempt', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment());
      prisma.bookingInstallment.updateMany.mockResolvedValue({ count: 0 });
      await service.chargeInstallment('i1');
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();
    });
  });

  it('never marks a payment failed that Stripe took while our call timed out', async () => {
    const gone = Object.assign(new Error('No record'), { code: 'P2025' });
    const loaded = installment();
    prisma.bookingInstallment.update.mockRejectedValueOnce(gone);
    const res = await (service as any).recordFailure('i1', 1, 'Timed out', bookingRef, loaded);
    expect(res).toBeNull();
    expect(prisma.bookingInstallment.update.mock.calls[0][0].where).toEqual({ id: 'i1', status: { notIn: ['PAID', 'REFUNDED', 'CANCELLED'] } });
    // nobody is told, and no deadline to pay starts
    expect(mail.sendBookingNotification).not.toHaveBeenCalled();
    prisma.bookingInstallment.update.mockRejectedValueOnce(gone);
    await (service as any).recordMissedDeposit('i1', 1, 'Timed out', { ...bookingRef, payment_due_by: null }, loaded, 'deposit', undefined, false);
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    expect(mail.sendBookingNotification).not.toHaveBeenCalled();
  });

  describe('deposit plans: 12 hours to pay a missed deposit or balance', () => {
    const HOUR = 3600 * 1000;
    const depositBooking = { ...bookingRef, vendor_id: 'v1', payment_plan: PaymentPlan.DEPOSIT_50, deposit_rules: true, payment_due_by: null as Date | null, vendor: { email: 'glam@x.com', name: 'Glam Co' } };
    const dueClaim = () => prisma.booking.updateMany.mock.calls.map((c: any) => c[0]).find((a: any) => a.data?.payment_due_kind);

    it('a declined deposit starts the 12-hour clock, retries once 6 hours in, and tells both sides', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: depositBooking }));
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'card_declined', raw: { message: 'Your card was declined.' } });
      const before = Date.now();

      await service.chargeInstallment('i1');

      const claim = dueClaim();
      expect(claim.where).toEqual({ id: 'b1', payment_due_by: null });
      expect(claim.data.payment_due_kind).toBe('deposit');
      expect(claim.data.payment_due_by.getTime()).toBeGreaterThanOrEqual(before + 12 * HOUR);
      expect(claim.data.payment_due_by.getTime()).toBeLessThan(before + 12 * HOUR + 60_000);
      const data = prisma.bookingInstallment.update.mock.calls[0][0].data;
      expect(data.status).toBe(InstallmentStatus.SCHEDULED);
      expect(data.next_attempt_at.getTime()).toBeGreaterThanOrEqual(before + 6 * HOUR);
      expect(data.next_attempt_at.getTime()).toBeLessThan(before + 6 * HOUR + 60_000);
      const toCustomer = mail.sendBookingNotification.mock.calls.find((c: any) => c[0].to === 'amara@x.com')[0];
      expect(toCustomer.subject).toMatch(/^Payment needed by /);
      expect(toCustomer.message).toContain("We couldn't take the $247.50 deposit for Bridal Glam");
      expect(toCustomer.message).toContain('the booking is cancelled');
      expect(toCustomer.ctaUrl).toBe('https://app.test/bookings/b1?pay=1');
      expect(toCustomer.lines).toEqual([{ label: 'Pay by', value: expect.stringMatching(/^\d{1,2}:\d{2} [AP]M /) }]);
      expect(push.sendToUser).toHaveBeenCalledWith('c1', expect.objectContaining({ title: 'Pending deposit' }), 'payments');
      expect(push.sendToUser).toHaveBeenCalledWith('v1', expect.objectContaining({ title: 'Pending deposit', body: expect.stringContaining('(12 hours) to pay') }), 'booking_updates');
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'glam@x.com', subject: 'Payment pending — Bridal Glam' }));
    });

    it('a second failure waits for the customer, and the deadline and the vendor notice are not repeated', async () => {
      const dueBy = new Date(Date.now() + 6 * HOUR);
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ attempts: 1, label: 'Balance', sequence: 2, booking: { ...depositBooking, payment_due_by: dueBy } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'card_declined', raw: { message: 'Declined' } });

      await service.chargeInstallment('i1');

      expect(prisma.bookingInstallment.update.mock.calls[0][0].data).toMatchObject({ status: InstallmentStatus.FAILED, attempts: 2, next_attempt_at: null });
      expect(dueClaim()).toBeUndefined();
      expect(push.sendToUser).toHaveBeenCalledWith('c1', expect.objectContaining({ title: 'Pending balance' }), 'payments');
      expect(push.sendToUser).not.toHaveBeenCalledWith('v1', expect.anything(), expect.anything());
    });

    it('no automatic retry when the bank needs the customer', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: depositBooking }));
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'authentication_required', raw: { message: 'Authentication required' } });
      await service.chargeInstallment('i1');
      expect(prisma.bookingInstallment.update.mock.calls[0][0].data).toMatchObject({ status: InstallmentStatus.FAILED, next_attempt_at: null });
      expect(dueClaim()).toBeDefined();
    });

    it('a booking made before the rules keeps the 24-hour retries', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...depositBooking, deposit_rules: false } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockRejectedValue({ code: 'card_declined', raw: { message: 'Declined' } });
      const before = Date.now();
      await service.chargeInstallment('i1');
      expect(dueClaim()).toBeUndefined();
      expect(prisma.bookingInstallment.update.mock.calls[0][0].data.next_attempt_at.getTime()).toBeGreaterThanOrEqual(before + DAY - 1000);
    });

    it('paying the missed deposit clears the pending state', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...depositBooking, payment_due_by: new Date() } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_1', status: 'succeeded' });
      await service.chargeInstallment('i1');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({ where: { id: 'b1', payment_due_kind: 'deposit' }, data: { payment_due_by: null, payment_due_kind: null, payment_due_reminded_at: null } });
    });
  });

  describe('scheduleForBooking', () => {
    it('snapshots the plan into installments and charges the deposit immediately', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce({ id: 'b1', amount: 450, service_fee: 22.5, currency: 'usd', event_start_at: new Date(Date.now() + 30 * DAY), scheduled_at: null, payment_plan: null, listing_id: 'l1', paid_at: null, installments: [] });
      prisma.vendorListing.findUnique.mockResolvedValue({ payment_plan: PaymentPlan.DEPOSIT_50, category: null });
      let seq = 0;
      prisma.bookingInstallment.create.mockImplementation(({ data }: any) => Promise.resolve({ id: `i${++seq}`, ...data }));
      const charge = jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);

      const rows = await service.scheduleForBooking('b1');

      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { payment_plan: PaymentPlan.DEPOSIT_50, deposit_percent: null, balance_due_days: null, balance_after_service: false } });
      expect(rows).toHaveLength(2);
      expect(charge).toHaveBeenCalledTimes(1);
      expect(charge).toHaveBeenCalledWith('i1');
    });

    it('is a no-op for a booking that already has installments', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce({ id: 'b1', installments: [{ id: 'x' }], paid_at: null });
      expect(await service.scheduleForBooking('b1')).toEqual([]);
      expect(prisma.bookingInstallment.create).not.toHaveBeenCalled();
    });
  });

  describe('a package\'s own deposit (DEPOSIT_CUSTOM)', () => {
    const accepted = (over: Record<string, unknown> = {}) => ({ id: 'b1', amount: 1000, service_fee: 50, currency: 'usd', event_start_at: new Date(Date.now() + 30 * DAY), scheduled_at: null, payment_plan: null, listing_id: 'l1', paid_at: null, installments: [], ...over });
    const created = () => {
      let seq = 0;
      prisma.bookingInstallment.create.mockImplementation(({ data }: any) => Promise.resolve({ id: `i${++seq}`, ...data }));
    };

    it('keeps the package\'s numbers on the booking and charges only the deposit when the balance is after the service', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(accepted());
      prisma.vendorListing.findUnique.mockResolvedValue({ payment_plan: PaymentPlan.DEPOSIT_CUSTOM, deposit_percent: 30, balance_due_days: null, balance_after_service: true, category: null });
      created();
      const charge = jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);

      const rows = await service.scheduleForBooking('b1');

      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { payment_plan: PaymentPlan.DEPOSIT_CUSTOM, deposit_percent: 30, balance_due_days: null, balance_after_service: true } });
      expect(rows.map((r: any) => [r.amount, r.after_service])).toEqual([[350, false], [700, true]]);
      expect(charge).toHaveBeenCalledTimes(1);
      expect(charge).toHaveBeenCalledWith('i1');
    });

    it('never charges an after-service balance from the due-charges sweep', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([]);
      await service.runDueCharges(new Date());
      expect(prisma.bookingInstallment.findMany.mock.calls[0][0].where.OR[0]).toMatchObject({ attempts: 0, after_service: false });
    });

    it('charges the balance when the customer confirms the work, before paying the vendor', async () => {
      const order: string[] = [];
      prisma.booking.findUnique
        .mockResolvedValueOnce({ customer_id: 'c1', status: BookingStatus.COMPLETED, released_at: null, dispute_opened_at: null, dispute_resolved_at: null })
        .mockResolvedValueOnce({ status: BookingStatus.COMPLETED, dispute_opened_at: null, dispute_resolved_at: null, dispute_resolution: null, installments: [{ id: 'i2' }] });
      prisma.booking.update.mockResolvedValue({});
      jest.spyOn(service, 'chargeInstallment').mockImplementation(async (id: string) => (order.push(`charge ${id}`), null));
      jest.spyOn(service, 'releaseBooking').mockImplementation(async () => (order.push('release'), null));

      await service.approveBooking('b1', 'c1');

      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i2', status: InstallmentStatus.SCHEDULED, attempts: 0 }, data: { due_at: expect.any(Date) } });
      expect(order).toEqual(['charge i2', 'release']);
    });

    it('charges the balance when the time to report a problem ends without one', async () => {
      prisma.booking.findMany.mockResolvedValue([{ id: 'b1' }]);
      prisma.booking.findUnique.mockResolvedValueOnce({ status: BookingStatus.COMPLETED, dispute_opened_at: null, dispute_resolved_at: null, dispute_resolution: null, installments: [{ id: 'i2' }] });
      const charge = jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);
      const release = jest.spyOn(service, 'releaseBooking').mockResolvedValue(null);

      await service.runReleases(new Date());

      expect(charge).toHaveBeenCalledWith('i2');
      expect(charge.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0]);
    });

    it('waits while a problem report is open, and never charges a booking refunded in full', async () => {
      const charge = jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);
      prisma.booking.findUnique.mockResolvedValueOnce({ status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, dispute_resolution: null, installments: [{ id: 'i2' }] });
      expect(await service.chargeAfterServiceBalance('b1')).toBe(0);
      prisma.booking.findUnique.mockResolvedValueOnce({ status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: new Date(), dispute_resolution: 'refund', installments: [{ id: 'i2' }] });
      expect(await service.chargeAfterServiceBalance('b1')).toBe(0);
      expect(charge).not.toHaveBeenCalled();
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['i2'] }, status: InstallmentStatus.SCHEDULED }, data: { status: InstallmentStatus.CANCELLED } });
    });

    it('charges the held balance when Vendly decides a reported problem for the vendor', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce({
        id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, vendor_id: 'v1', customer_id: 'c1', currency: 'usd', early_released_amount: 0,
        amount: 1000, service_fee: 50, paid_at: new Date(), payment_transaction_id: null, listing: { title: 'Bar' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { email: 'v@x.com', name: 'V' },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 350, fee_amount: 50, payment_intent_id: 'pi_1' }), installment({ id: 'i2', sequence: 2, amount: 700, fee_amount: 0, after_service: true })],
      });
      prisma.booking.update.mockResolvedValue({});
      const after = jest.spyOn(service, 'chargeAfterServiceBalance').mockResolvedValue(1);
      const release = jest.spyOn(service, 'releaseBooking').mockResolvedValue(null);

      await service.resolveDispute('b1', 'admin', { action: 'release', note: 'Work was done' });

      expect(after).toHaveBeenCalledWith('b1');
      expect(after.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0]);
    });

    it('keeps the balance after the service when a reported problem ends in a partial refund', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([
        installment({ id: 'i2', sequence: 2, amount: 700, fee_amount: 0, after_service: true }),
        installment({ status: InstallmentStatus.PAID, amount: 350, fee_amount: 50, payment_intent_id: 'pi_1' }),
      ]);
      (StripePayment.refundPaymentIntent as jest.Mock).mockResolvedValue({ id: 're_1' });

      await service.refundBooking('b1', 50, 'dispute-b1', { keepFees: true, keepAfterService: true });

      expect(prisma.bookingInstallment.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'i2' }, data: { status: InstallmentStatus.CANCELLED } }));
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_1', expect.any(String), 50);
    });

    it('won\'t let the customer pay the balance after the service before confirming the work', async () => {
      prisma.bookingInstallment.findFirst.mockResolvedValue({ ...installment({ id: 'i2', sequence: 2, amount: 700, after_service: true }), booking: { customer_id: 'c1', status: BookingStatus.CONFIRMED, dispute_resolution: null, amount: 1000, service_fee: 50, payment_plan: PaymentPlan.DEPOSIT_CUSTOM, security_deposit: null } });
      const charge = jest.spyOn(service, 'chargeInstallment');
      await expect(service.retryInstallment('b1', 'i2', 'c1')).rejects.toThrow('once you confirm the work');
      expect(charge).not.toHaveBeenCalled();
    });

    it('uses the numbers the customer signed for when requesting, even if the package changed since', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(accepted({ deposit_percent: 30, balance_due_days: null, balance_after_service: true }));
      prisma.vendorListing.findUnique.mockResolvedValue({ payment_plan: PaymentPlan.DEPOSIT_CUSTOM, deposit_percent: 80, balance_due_days: 3, balance_after_service: false, category: null });
      created();
      jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);

      const rows = await service.scheduleForBooking('b1');

      expect(rows.map((r: any) => [r.amount, r.after_service])).toEqual([[350, false], [700, true]]);
    });

    it('lets the vendor release a custom deposit early, like the 25% and 50% ones', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        vendor_id: 'v1', status: BookingStatus.CONFIRMED, currency: 'usd', payment_plan: PaymentPlan.DEPOSIT_CUSTOM, early_released_amount: 0, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1', balance: 0 }, contracts: [{ id: 'k1' }],
        installments: [installment({ status: InstallmentStatus.PAID, amount: 350, fee_amount: 50 }), installment({ id: 'i2', sequence: 2, amount: 700, fee_amount: 0, after_service: true })],
      });
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseDepositEarly('b1', 'v1');
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 300 }));
    });
  });

  describe('rental security deposit', () => {
    it('adds a refundable hold the day before pickup when the booking has a security deposit', async () => {
      const start = new Date(Date.now() + 10 * DAY);
      prisma.booking.findUnique.mockResolvedValueOnce({ id: 'b1', amount: 300, service_fee: 15, security_deposit: 80, currency: 'usd', event_start_at: start, scheduled_at: start, payment_plan: PaymentPlan.FULL_ON_ACCEPT, listing_id: null, paid_at: null, installments: [] });
      let seq = 0;
      prisma.bookingInstallment.create.mockImplementation(({ data }: any) => Promise.resolve({ id: `i${++seq}`, ...data }));
      const charge = jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);

      const rows = await service.scheduleForBooking('b1');

      expect(rows).toHaveLength(2);
      const hold = rows[1] as any;
      expect(hold).toMatchObject({ kind: 'security_deposit', amount: 80, fee_amount: 0, capture_manually: true });
      expect(hold.due_at.getTime()).toBe(start.getTime() - DAY);
      expect(charge).toHaveBeenCalledTimes(1); // only the rental price now; the hold waits until the day before
    });

    it('does not capture the deposit hold when the booking is completed', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([]);
      prisma.bookingProof.findFirst.mockResolvedValue(null);
      await service.onBookingCompleted('b1');
      expect(prisma.bookingInstallment.findMany).toHaveBeenCalledWith({ where: expect.objectContaining({ kind: { not: 'security_deposit' } }) });
    });

    it('voids the hold when the items come back with no fees', async () => {
      prisma.bookingInstallment.findFirst.mockResolvedValueOnce(installment({ kind: 'security_deposit', amount: 80, capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_hold' }));
      (StripePayment.cancelPaymentIntent as jest.Mock).mockResolvedValue({ id: 'pi_hold' });
      const out = await service.settleSecurityDeposit('b1', 0);
      expect(StripePayment.cancelPaymentIntent).toHaveBeenCalledWith('pi_hold');
      expect(StripePayment.capturePaymentIntent).not.toHaveBeenCalled();
      expect(out).toMatchObject({ captured_from_deposit: 0, charged_extra: 0, deposit_released: true });
    });

    it('captures part of the hold for fees and releases the rest', async () => {
      prisma.bookingInstallment.findFirst.mockResolvedValueOnce(installment({ kind: 'security_deposit', amount: 80, capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_hold' }));
      const out = await service.settleSecurityDeposit('b1', 30);
      expect(StripePayment.capturePaymentIntent).toHaveBeenCalledWith('pi_hold', 'deposit-i1', 30);
      expect(prisma.bookingInstallment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ amount: 30 }) }));
      expect(out).toMatchObject({ captured_from_deposit: 30, charged_extra: 0 });
    });

    it('sends fees above the hold to the customer to approve instead of charging them', async () => {
      prisma.bookingInstallment.findFirst.mockResolvedValueOnce(installment({ kind: 'security_deposit', amount: 80, capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_hold' }));
      prisma.bookingExtra.create.mockImplementation(({ data }: any) => Promise.resolve({ id: 'x1', ...data }));
      const charge = jest.spyOn(service, 'chargeInstallment').mockResolvedValue(null);
      const out = await service.settleSecurityDeposit('b1', 120);
      expect(StripePayment.capturePaymentIntent).toHaveBeenCalledWith('pi_hold', 'deposit-i1', 80);
      expect(prisma.bookingExtra.create).toHaveBeenCalledWith({ data: expect.objectContaining({ booking_id: 'b1', kind: 'FEE', amount: 40, fee_amount: 0, status: 'PENDING' }) });
      expect(prisma.bookingInstallment.create).not.toHaveBeenCalled();
      expect(charge).not.toHaveBeenCalled();
      expect(out).toMatchObject({ captured_from_deposit: 80, charged_extra: 0, awaiting_approval: 40, fee_request_id: 'x1' });
    });

    it('holds the vendor payout until rented items are returned', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), dispute_opened_at: null, installments: [] });
      prisma.rentalReservation.count.mockResolvedValueOnce(2);
      expect(await service.releaseBooking('b1')).toBeNull();
      expect(prisma.booking.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ released_at: expect.any(Date) }) }));
    });
  });

  describe('Phase C money tools', () => {
    afterEach(() => __setFeeCache(null));
    const completed = (over: Record<string, unknown> = {}) => ({
      id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 100, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null, early_released_amount: 0,
      vendor: { stripe_connect_id: 'acct_1', balance: 0 },
      installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })],
      ...over,
    });

    it('takes the Vendly commission before paying the vendor', async () => {
      __setFeeCache({ percent: 5, minimum: 3, commission: 10, categories: new Map() });
      prisma.booking.findUnique.mockResolvedValue(completed());
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ commission_amount: 10 }) }));
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 90 }));
    });

    it('subtracts an early-released deposit from the final payout', async () => {
      prisma.booking.findUnique.mockResolvedValue(completed({ early_released_amount: 40 }));
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 60 }));
    });

    it('recovers what the vendor owes from this payout first', async () => {
      prisma.booking.findUnique.mockResolvedValue(completed({ vendor: { stripe_connect_id: 'acct_1', balance: -30 } }));
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: 30 } } });
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 70 }));
    });

    it('releases a paid deposit early and records it against the booking', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        vendor_id: 'v1', status: BookingStatus.CONFIRMED, currency: 'usd', payment_plan: PaymentPlan.DEPOSIT_50, early_released_amount: 0, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1' }, contracts: [{ id: 'c1' }],
        installments: [installment({ status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5 }), installment({ id: 'i2', sequence: 2, status: InstallmentStatus.SCHEDULED })],
      });
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_early' });
      const res = await service.releaseDepositEarly('b1', 'v1');
      expect(res.data.amount).toBe(225);
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({ where: { id: 'b1', early_released_amount: 0 }, data: { early_released_amount: 225 } });
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 225, idempotencyKey: 'early-b1' }));
    });

    it("sends an early deposit from the customer's own charge, so it works before the charge settles", async () => {
      prisma.booking.findUnique.mockResolvedValue({
        vendor_id: 'v1', status: BookingStatus.CONFIRMED, currency: 'usd', payment_plan: PaymentPlan.DEPOSIT_50, early_released_amount: 0, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1' }, contracts: [{ id: 'c1' }],
        installments: [installment({ status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5, payment_intent_id: 'pi_dep' }), installment({ id: 'i2', sequence: 2, status: InstallmentStatus.SCHEDULED })],
      });
      (StripePayment.chargeOf as jest.Mock).mockResolvedValue('ch_dep');
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_early' });
      await service.releaseDepositEarly('b1', 'v1');
      expect(StripePayment.chargeOf).toHaveBeenCalledWith('pi_dep');
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 225, sourceTransaction: 'ch_dep' }));

      // the charge can't be looked up: the transfer still goes, from Vendly's balance
      prisma.booking.updateMany.mockResolvedValue({ count: 1 });
      (StripePayment.chargeOf as jest.Mock).mockRejectedValueOnce(new Error('stripe down'));
      (StripePayment.transferForBooking as jest.Mock).mockClear();
      await service.releaseDepositEarly('b1', 'v1');
      expect((StripePayment.transferForBooking as jest.Mock).mock.calls[0][0]).not.toHaveProperty('sourceTransaction');
    });

    it('will not release a deposit early while the vendor owes Vendly money', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        vendor_id: 'v1', status: BookingStatus.CONFIRMED, currency: 'usd', payment_plan: PaymentPlan.DEPOSIT_50, early_released_amount: 0, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1', balance: -500 }, contracts: [{ id: 'c1' }],
        installments: [installment({ status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5 }), installment({ id: 'i2', sequence: 2, status: InstallmentStatus.SCHEDULED })],
      });
      await expect(service.releaseDepositEarly('b1', 'v1')).rejects.toThrow(EARLY_RELEASE_OWING);
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
    });

    it('will not release a deposit before the contract is signed', async () => {
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1', status: BookingStatus.CONFIRMED, early_released_amount: 0, vendor: { stripe_connect_id: 'acct_1' }, contracts: [], installments: [] });
      await expect(service.releaseDepositEarly('b1', 'v1')).rejects.toThrow(BadRequestException);
    });

    it('resolves a dispute with a full refund and claws back an early release', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, vendor_id: 'v1', currency: 'usd', early_released_amount: 50,
        listing: { title: 'Glam' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { email: 'v@x.com', name: 'V' },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })],
      });
      const refund = jest.spyOn(service, 'refundBooking').mockResolvedValue(105);
      const res = await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'No-show confirmed' });
      expect(refund).toHaveBeenCalledWith('b1', 105, 'dispute-b1');
      expect(res.data.refunded).toBe(105);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: -50 } } });
      expect(mail.sendBookingNotification).toHaveBeenCalledTimes(2);
    });

    it('a full refund takes the early-released deposit back from the vendor’s Stripe account when it is still there', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, vendor_id: 'v1', currency: 'usd', early_released_amount: 50,
        listing: { title: 'Glam' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { email: 'v@x.com', name: 'V' },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })],
      });
      jest.spyOn(service, 'refundBooking').mockResolvedValue(105);
      prisma.paymentTransaction.findMany.mockResolvedValueOnce([{ reference_number: 'tr_early' }]);
      (StripePayment.retrieveTransfer as jest.Mock).mockResolvedValue({ id: 'tr_early', amount: 5000, amount_reversed: 0 });
      (StripePayment.reverseTransfer as jest.Mock).mockResolvedValue({ id: 'trr_1' });
      await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'No-show confirmed' });
      expect(StripePayment.reverseTransfer).toHaveBeenCalledWith('tr_early', 50, 'dispute-refund-b1-tr_early');
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'payout_reversal', reference_number: 'trr_1', amount: -50 }) });
      // nothing left owed from their Vendly balance
      expect(prisma.user.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { balance: { increment: -50 } } }));
    });

    it('owes from the Vendly balance whatever Stripe can’t take back (already paid out to the bank)', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, vendor_id: 'v1', currency: 'usd', early_released_amount: 50,
        listing: { title: 'Glam' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { email: 'v@x.com', name: 'V' },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })],
      });
      jest.spyOn(service, 'refundBooking').mockResolvedValue(105);
      prisma.paymentTransaction.findMany.mockResolvedValueOnce([{ reference_number: 'tr_early' }]);
      (StripePayment.retrieveTransfer as jest.Mock).mockResolvedValue({ id: 'tr_early', amount: 5000, amount_reversed: 0 });
      (StripePayment.reverseTransfer as jest.Mock).mockRejectedValue(Object.assign(new Error('insufficient funds'), { raw: { message: 'Insufficient funds in the connected account' } }));
      await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'No-show confirmed' });
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: -50 } } });
    });

    it('takes it back from another of the booking’s payouts when one can’t be reversed', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, vendor_id: 'v1', currency: 'usd', early_released_amount: 50,
        listing: { title: 'Glam' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { email: 'v@x.com', name: 'V' },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })],
      });
      jest.spyOn(service, 'refundBooking').mockResolvedValue(105);
      prisma.paymentTransaction.findMany.mockResolvedValueOnce([{ reference_number: 'tr_new' }, { reference_number: 'tr_old' }]);
      (StripePayment.retrieveTransfer as jest.Mock).mockImplementation(async (id: string) => ({ id, amount: 5000, amount_reversed: 0 }));
      (StripePayment.reverseTransfer as jest.Mock).mockImplementation(async (id: string) => {
        if (id === 'tr_new') throw Object.assign(new Error('insufficient funds'), { raw: { message: 'Already paid out' } });
        return { id: 'trr_1' };
      });
      await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'No-show confirmed' });
      expect(StripePayment.reverseTransfer).toHaveBeenCalledWith('tr_old', 50, expect.any(String));
      expect(prisma.user.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { balance: { increment: -50 } } }));
    });

    it('rejects a partial refund that is the whole amount', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, installments: [installment({ status: InstallmentStatus.PAID, amount: 105 })] });
      await expect(service.resolveDispute('b1', 'admin', { action: 'partial_refund', amount: 105, note: 'split' })).rejects.toThrow(BadRequestException);
    });
  });

  describe('release', () => {
    it('transfers the vendor share (paid minus fee minus refunds) to their Connect account', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 450, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1' },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5 }), installment({ id: 'i2', status: InstallmentStatus.PAID, amount: 225, fee_amount: 0, refunded_amount: 25 })],
      });
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });

      await service.releaseBooking('b1');

      // no customer charge on record: sent from Vendly's settled balance
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 425, accountId: 'acct_1', idempotencyKey: 'release-b1-rest' }));
      expect((StripePayment.transferForBooking as jest.Mock).mock.calls[0][0].sourceTransaction).toBeUndefined();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('sends the payout from the customer’s own charges, so it goes through the day they paid', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 450, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1' },
        installments: [
          installment({ id: 'i1', sequence: 1, status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5, payment_intent_id: 'pi_dep' }),
          installment({ id: 'i2', sequence: 2, status: InstallmentStatus.PAID, amount: 225, fee_amount: 0, refunded_amount: 25, payment_intent_id: 'pi_bal' }),
        ],
      });
      (StripePayment.chargeOf as jest.Mock).mockImplementation(async (pi: string) => (pi === 'pi_dep' ? 'ch_dep' : 'ch_bal'));
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValueOnce({ id: 'tr_a' }).mockResolvedValueOnce({ id: 'tr_b' });

      expect(await service.releaseBooking('b1')).toBe('tr_a');

      // 425 to send: 247.50 from the deposit charge (the larger), the other 177.50 from the balance charge
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 247.5, sourceTransaction: 'ch_dep', idempotencyKey: 'release-b1-ch_dep' }));
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 177.5, sourceTransaction: 'ch_bal', idempotencyKey: 'release-b1-ch_bal' }));
      const payouts = prisma.paymentTransaction.create.mock.calls.filter((c: any) => c[0].data.type === 'booking_payout').map((c: any) => [c[0].data.reference_number, c[0].data.amount]);
      expect(payouts).toEqual([['tr_a', 247.5], ['tr_b', 177.5]]);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('leaves out of a deposit charge what was already sent early, and falls back to the balance if Stripe refuses one', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 200, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null, early_released_amount: 100,
        vendor: { stripe_connect_id: 'acct_1', balance: 0 },
        installments: [
          installment({ id: 'i1', sequence: 1, status: InstallmentStatus.PAID, amount: 100, fee_amount: 0, payment_intent_id: 'pi_dep' }),
          installment({ id: 'i2', sequence: 2, status: InstallmentStatus.PAID, amount: 100, fee_amount: 0, payment_intent_id: 'pi_bal' }),
        ],
      });
      (StripePayment.chargeOf as jest.Mock).mockImplementation(async (pi: string) => (pi === 'pi_dep' ? 'ch_dep' : 'ch_bal'));
      (StripePayment.transferForBooking as jest.Mock).mockRejectedValueOnce(new Error('source charge not usable')).mockResolvedValueOnce({ id: 'tr_rest' });

      await service.releaseBooking('b1');

      const calls = (StripePayment.transferForBooking as jest.Mock).mock.calls.map((c) => c[0]);
      // the deposit charge's 100 went out early, so nothing more is taken from it
      expect(calls.some((c) => c.sourceTransaction === 'ch_dep')).toBe(false);
      const share = calls[0].amount;
      expect(calls[0]).toEqual(expect.objectContaining({ sourceTransaction: 'ch_bal' }));
      expect(calls[1]).toEqual(expect.objectContaining({ amount: share, idempotencyKey: 'release-b1-rest' }));
      expect(calls[1].sourceTransaction).toBeUndefined();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('a payment arriving after completion is paid out through the usual release once its time has come', async () => {
      const release = jest.spyOn(service, 'releaseBooking').mockResolvedValue('tr_1');
      prisma.booking.findUnique.mockResolvedValueOnce({ status: BookingStatus.COMPLETED, release_at: new Date(Date.now() + 3600e3), released_at: null });
      expect(await service.onPaidAfterCompletion('b1')).toBeNull();
      expect(release).not.toHaveBeenCalled();
      prisma.booking.findUnique.mockResolvedValueOnce({ status: BookingStatus.COMPLETED, release_at: new Date(Date.now() - 1000), released_at: null });
      expect(await service.onPaidAfterCompletion('b1')).toBe('tr_1');
      prisma.booking.findUnique.mockResolvedValueOnce({ status: BookingStatus.COMPLETED, release_at: null, released_at: null });
      await service.onPaidAfterCompletion('b1');
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { release_at: expect.any(Date) } });
      expect(release).toHaveBeenCalledTimes(2);
    });

    it('credits the Vendly balance when the vendor has no Connect account', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 100, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null, vendor: { stripe_connect_id: null }, installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })] });
      await service.releaseBooking('b1');
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: 100 } } });
    });

    it('holds the money while a dispute is open', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: null, vendor_id: 'v1', dispute_opened_at: new Date(), dispute_resolved_at: null, vendor: { stripe_connect_id: 'acct_1' }, installments: [] });
      expect(await service.releaseBooking('b1')).toBeNull();
      expect(prisma.booking.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ released_at: expect.any(Date) }) }));
    });

    it('sets the release clock to 48h after the vendor\'s proof when that is sooner than the 3-day auto-approve', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([]);
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1' });
      const completedAt = new Date('2026-10-14T12:00:00Z');
      prisma.bookingProof.findFirst.mockResolvedValue({ created_at: new Date('2026-10-14T13:00:00Z') });
      await service.onBookingCompleted('b1', completedAt);
      expect(prisma.bookingProof.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { booking_id: 'b1', uploader_id: 'v1' } }));
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({ where: { id: 'b1', released_at: null }, data: { release_at: new Date('2026-10-16T13:00:00Z') } });
    });

    it('never releases sooner than 48h after completion, however early the proof was uploaded', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([]);
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1' });
      const completedAt = new Date('2026-11-10T18:10:00Z');
      prisma.bookingProof.findFirst.mockResolvedValue({ created_at: new Date('2026-11-01T12:00:00Z') });
      await service.onBookingCompleted('b1', completedAt);
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({ where: { id: 'b1', released_at: null }, data: { release_at: new Date('2026-11-12T18:10:00Z') } });
    });

    it('refuses approval while a dispute is open', async () => {
      prisma.booking.findUnique.mockResolvedValue({ customer_id: 'c1', status: BookingStatus.COMPLETED, released_at: null, dispute_opened_at: new Date(), dispute_resolved_at: null });
      await expect(service.approveBooking('b1', 'c1')).rejects.toThrow(BadRequestException);
    });
  });

  describe('refundBooking', () => {
    it('refunds newest installment first and voids uncaptured holds', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([
        installment({ id: 'i2', sequence: 2, status: InstallmentStatus.PAID, amount: 225, fee_amount: 0, payment_intent_id: 'pi_2' }),
        installment({ id: 'i1', sequence: 1, status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5, payment_intent_id: 'pi_1' }),
      ]);
      (StripePayment.refundPaymentIntent as jest.Mock).mockImplementation((_pi: string, key: string) => Promise.resolve({ id: `re_${key}` }));

      const refunded = await service.refundBooking('b1', 300, 'cancel-b1');

      expect(refunded).toBe(300);
      expect(StripePayment.refundPaymentIntent).toHaveBeenNthCalledWith(1, 'pi_2', 'cancel-b1-i2', 225);
      expect(StripePayment.refundPaymentIntent).toHaveBeenNthCalledWith(2, 'pi_1', 'cancel-b1-i1', 75);
    });

    it('voids a pay-after hold rather than refunding it', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([installment({ capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_h' })]);
      (StripePayment.cancelPaymentIntent as jest.Mock).mockResolvedValue({ id: 'pi_h', status: 'canceled' });
      expect(await service.refundBooking('b1', 100, 'cancel-b1')).toBe(0);
      expect(StripePayment.cancelPaymentIntent).toHaveBeenCalledWith('pi_h');
      expect(StripePayment.refundPaymentIntent).not.toHaveBeenCalled();
    });
  });

  describe('release maths', () => {
    it('never lets an installment refunded past the vendor part count as minus', async () => {
      // i1 was refunded in full (fee included); i2 is a $100 add-on paid later
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 200, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null, early_released_amount: 0,
        vendor: { stripe_connect_id: 'acct_1', balance: 0 },
        installments: [
          installment({ id: 'i1', status: InstallmentStatus.REFUNDED, amount: 105, fee_amount: 5, refunded_amount: 105 }),
          installment({ id: 'i2', status: InstallmentStatus.PAID, amount: 105, fee_amount: 5, refunded_amount: 0 }),
        ],
      });
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    });

    it('marks what it paid out and records the gross for later refunds', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 100, payout_credited_at: null, dispute_opened_at: null, dispute_resolved_at: null, early_released_amount: 0,
        vendor: { stripe_connect_id: null, balance: 0 },
        installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })],
      });
      await service.releaseBooking('b1');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ released_gross: 100 }) }));
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['i1'] }, paid_out_at: null }, data: { paid_out_at: expect.any(Date) } });
    });

    it('takes the money lock so payouts, refunds and captures never overlap, and lets it go', async () => {
      prisma.booking.findUnique.mockResolvedValue(null);
      await service.releaseBooking('b1');
      expect(prisma.booking.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ id: 'b1' }), data: expect.objectContaining({ money_lock_token: expect.any(String) }) }));
      // the lock is let go (the final-invoice claim that follows runs outside it)
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { money_lock_until: null, money_lock_token: null } }));
    });
  });

  describe('captures and charges', () => {
    it('captures the installment amount (lower than the hold when the vendor gave money off)', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([installment({ capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_h', amount: 180 })]);
      prisma.bookingProof.findFirst.mockResolvedValue(null);
      (StripePayment.capturePaymentIntent as jest.Mock).mockResolvedValue({ id: 'pi_h' });
      await service.onBookingCompleted('b1');
      expect(StripePayment.capturePaymentIntent).toHaveBeenCalledWith('pi_h', 'capture-i1', 180);
    });

    it('only claims a charge at the amount it read, so a lowered balance is never charged at the old price', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment());
      prisma.bookingInstallment.updateMany.mockResolvedValueOnce({ count: 0 });
      await service.chargeInstallment('i1');
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ amount: 247.5 }) }));
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();
    });

    it('releases holds and calls off unpaid charges on a cancelled booking', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([
        installment({ id: 'h', capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_h' }),
        installment({ id: 's', status: InstallmentStatus.SCHEDULED }),
        installment({ id: 'p', status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_live', capture_manually: false }),
      ]);
      (StripePayment.cancelPaymentIntent as jest.Mock).mockResolvedValue({});
      await service.voidOpenCharges('b1');
      expect(StripePayment.cancelPaymentIntent).toHaveBeenCalledTimes(1);
      expect(StripePayment.cancelPaymentIntent).toHaveBeenCalledWith('pi_h');
      const cancelled = prisma.bookingInstallment.updateMany.mock.calls.map((c: any) => c[0].where.id);
      expect(cancelled).toEqual(['h', 's']);
    });
  });

  describe('refunds that keep the Vendly Protection fee', () => {
    it('refunds only the vendor part of each installment', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([installment({ status: InstallmentStatus.PAID, amount: 247.5, fee_amount: 22.5, payment_intent_id: 'pi_1' })]);
      (StripePayment.refundPaymentIntent as jest.Mock).mockResolvedValue({ id: 're_1' });
      expect(await service.refundBooking('b1', 500, 'k', { keepFees: true })).toBe(225);
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_1', 'k-i1', 225);
      // the installment keeps its fee, so it stays PAID rather than REFUNDED
      expect(prisma.bookingInstallment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: InstallmentStatus.PAID }) }));
    });
  });

  describe('vendor gives money back', () => {
    const booking = (over: Record<string, unknown> = {}) => ({
      id: 'b1', vendor_id: 'v1', customer_id: 'c1', status: BookingStatus.CONFIRMED, currency: 'usd', released_at: null, commission_amount: null, released_gross: null, dispute_opened_at: null, dispute_resolved_at: null,
      installments: [
        installment({ id: 'i1', sequence: 1, status: InstallmentStatus.PAID, amount: 300, fee_amount: 50, payment_intent_id: 'pi_1' }),
        installment({ id: 'i2', sequence: 2, status: InstallmentStatus.SCHEDULED, amount: 750, fee_amount: 0 }),
      ],
      ...over,
    });
    beforeEach(() => {
      (StripePayment.refundPaymentIntent as jest.Mock).mockResolvedValue({ id: 're_1' });
      prisma.booking.findUnique.mockReset();
    });

    it('takes it off what the customer still owes first', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(booking()).mockResolvedValueOnce({ listing: { title: 'Catering' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { name: 'V' } });
      const res = await service.giveBack('b1', 'v1', { amount: 100, reason: 'Started late' });
      expect(res.data).toMatchObject({ amount: 100, lowered: 100, refunded: 0 });
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i2', status: InstallmentStatus.SCHEDULED, amount: 750 }, data: { amount: 650 } });
      expect(StripePayment.refundPaymentIntent).not.toHaveBeenCalled();
      expect(push.sendToUser).toHaveBeenCalledWith('c1', expect.objectContaining({ title: 'Money back from your vendor' }), 'payments');
    });

    it('refunds the vendor part of what was paid when nothing is left to pay, keeping the fee', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(booking({ status: BookingStatus.COMPLETED, installments: [installment({ id: 'i1', status: InstallmentStatus.PAID, amount: 1050, fee_amount: 50, payment_intent_id: 'pi_1' })] })).mockResolvedValueOnce(null);
      prisma.bookingInstallment.findMany.mockResolvedValue([installment({ id: 'i1', status: InstallmentStatus.PAID, amount: 1050, fee_amount: 50, payment_intent_id: 'pi_1' })]);
      const res = await service.giveBack('b1', 'v1', { amount: 200, reason: 'Fewer guests came' });
      expect(res.data).toMatchObject({ refunded: 200, lowered: 0, recovered_from_balance: 0 });
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_1', 'giveback-i1-0', 200);
    });

    it('after the payout, takes it back from the vendor balance less the commission Vendly took', async () => {
      const paidOut = installment({ id: 'i1', status: InstallmentStatus.PAID, amount: 1050, fee_amount: 50, payment_intent_id: 'pi_1', paid_out_at: new Date() });
      prisma.booking.findUnique.mockResolvedValueOnce(booking({ status: BookingStatus.COMPLETED, released_at: new Date(), commission_amount: 100, released_gross: 1000, installments: [paidOut] })).mockResolvedValueOnce(null);
      prisma.bookingInstallment.findMany.mockResolvedValue([paidOut]);
      prisma.user.findUnique.mockResolvedValueOnce({ balance: 500 });
      const res = await service.giveBack('b1', 'v1', { amount: 200, reason: 'Sorry' });
      expect(res.data.recovered_from_balance).toBe(180);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: -180 } } });
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'vendly_commission', amount: -20 }) });
    });

    it('gives back paid-out money only as far as the vendor balance covers it, so Vendly never funds it', async () => {
      const paidOut = installment({ id: 'i1', status: InstallmentStatus.PAID, amount: 1050, fee_amount: 50, payment_intent_id: 'pi_1', paid_out_at: new Date() });
      const done = booking({ status: BookingStatus.COMPLETED, released_at: new Date(), commission_amount: 100, released_gross: 1000, installments: [paidOut] });
      // nothing in the balance: nothing can be given back
      prisma.booking.findUnique.mockResolvedValueOnce(done);
      prisma.user.findUnique.mockResolvedValueOnce({ balance: 0 });
      await expect(service.giveBack('b1', 'v1', { amount: 200, reason: 'Sorry' })).rejects.toThrow(/already been paid out to you/);
      // $90 in the balance covers $100 of refund ($90 back from the vendor plus Vendly's $10 commission)
      prisma.booking.findUnique.mockResolvedValueOnce(done);
      prisma.user.findUnique.mockResolvedValueOnce({ balance: 90 });
      await expect(service.giveBack('b1', 'v1', { amount: 150, reason: 'Sorry' })).rejects.toThrow(/up to \$100\.00 on this booking\. The rest has already been paid out/);
      expect(StripePayment.refundPaymentIntent).not.toHaveBeenCalled();
    });

    it('refunds money Vendly still holds before money already paid out', async () => {
      const held = installment({ id: 'i2', sequence: 1, status: InstallmentStatus.PAID, amount: 100, fee_amount: 0, payment_intent_id: 'pi_2' });
      const out = installment({ id: 'i1', sequence: 2, status: InstallmentStatus.PAID, amount: 1050, fee_amount: 50, payment_intent_id: 'pi_1', paid_out_at: new Date() });
      prisma.booking.findUnique.mockResolvedValueOnce(booking({ status: BookingStatus.COMPLETED, released_at: new Date(), installments: [out, held] })).mockResolvedValueOnce(null);
      prisma.bookingInstallment.findMany.mockResolvedValue([out, held]);
      prisma.user.findUnique.mockResolvedValueOnce({ balance: 0 });
      const res = await service.giveBack('b1', 'v1', { amount: 100, reason: 'Sorry' });
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledTimes(1);
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_2', expect.any(String), 100);
      expect(res.data.recovered_from_balance).toBe(0);
    });

    it('cancels a balance given back in full, and never leaves less than Stripe can charge', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(booking()).mockResolvedValueOnce(null);
      await service.giveBack('b1', 'v1', { amount: 750, reason: 'On the house' });
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i2', status: InstallmentStatus.SCHEDULED, amount: 750 }, data: { amount: 0, status: InstallmentStatus.CANCELLED } });

      prisma.bookingInstallment.updateMany.mockClear();
      prisma.booking.findUnique.mockResolvedValueOnce(booking()).mockResolvedValueOnce(null);
      prisma.bookingInstallment.findMany.mockResolvedValue([installment({ id: 'i1', status: InstallmentStatus.PAID, amount: 300, fee_amount: 50, payment_intent_id: 'pi_1' })]);
      const res = await service.giveBack('b1', 'v1', { amount: 749.8, reason: 'Nearly all' });
      // $0.20 would be left: it stops at $0.50 and refunds the other $0.30 instead
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i2', status: InstallmentStatus.SCHEDULED, amount: 750 }, data: { amount: 0.5 } });
      expect(res.data).toMatchObject({ lowered: 749.5, refunded: 0.3 });
    });

    it('lets go of a pay-after-service hold given back in full', async () => {
      const hold = installment({ id: 'h', sequence: 1, status: InstallmentStatus.PROCESSING, capture_manually: true, amount: 500, fee_amount: 0, payment_intent_id: 'pi_h' });
      prisma.booking.findUnique.mockResolvedValueOnce(booking({ installments: [hold] })).mockResolvedValueOnce(null);
      await service.giveBack('b1', 'v1', { amount: 500, reason: 'Cancelled the extras' });
      expect(StripePayment.cancelPaymentIntent).toHaveBeenCalledWith('pi_h');
    });

    it('never gives back more than the vendor part', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(booking());
      await expect(service.giveBack('b1', 'v1', { amount: 1001, reason: 'x' })).rejects.toThrow('up to $1000.00');
    });

    it('is only for the booking vendor, and not during a dispute', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(booking());
      await expect(service.giveBack('b1', 'someone', { amount: 10, reason: 'x' })).rejects.toThrow('Access denied');
      prisma.booking.findUnique.mockResolvedValueOnce(booking({ dispute_opened_at: new Date() }));
      await expect(service.giveBack('b1', 'v1', { amount: 10, reason: 'x' })).rejects.toThrow('open dispute');
    });
  });

  describe('a charge that lands after the booking ended', () => {
    it('is refunded straight away on a cancelled booking', async () => {
      prisma.bookingInstallment.findUnique
        .mockResolvedValueOnce(installment({ status: InstallmentStatus.PROCESSING }))
        .mockResolvedValueOnce(installment({ status: InstallmentStatus.PAID, payment_intent_id: 'pi_late', amount: 100, booking: { status: BookingStatus.CANCELLED, dispute_resolution: null } }));
      (StripePayment.refundPaymentIntent as jest.Mock).mockResolvedValue({ id: 're_late' });
      await service.reconcilePaymentIntent({ id: 'pi_late', status: 'succeeded', metadata: { installment_id: 'i1' } });
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_late', 'ended-i1', 100);
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'i1', status: InstallmentStatus.PAID }), data: expect.objectContaining({ status: InstallmentStatus.REFUNDED }) }));
    });

    it('is kept on a booking that is still going', async () => {
      prisma.bookingInstallment.findUnique
        .mockResolvedValueOnce(installment({ status: InstallmentStatus.PROCESSING }))
        .mockResolvedValueOnce(installment({ status: InstallmentStatus.PAID, payment_intent_id: 'pi_ok', booking: { status: BookingStatus.CONFIRMED, dispute_resolution: null } }));
      await service.reconcilePaymentIntent({ id: 'pi_ok', status: 'succeeded', metadata: { installment_id: 'i1' } });
      expect(StripePayment.refundPaymentIntent).not.toHaveBeenCalled();
    });
  });

  describe('add-ons that add time', () => {
    const start = new Date('2026-12-01T18:00:00Z');
    const end = new Date('2026-12-01T22:00:00Z');
    const extraInstallment = () => installment({ id: 'ix', kind: 'extra', status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_x' });
    beforeEach(() => {
      prisma.bookingInstallment.findUniqueOrThrow.mockImplementation(() => Promise.resolve({ ...extraInstallment(), status: InstallmentStatus.PAID }));
      prisma.bookingExtra.findFirst.mockResolvedValue({ kind: 'ADD_ON', extends_minutes: 120, booking_id: 'b1' });
      prisma.booking.findUnique.mockResolvedValue({ customer_id: 'c1', status: BookingStatus.CONFIRMED, event_start_at: start, event_end_at: end });
    });

    it('moves the booking end when the add-on’s installment is paid', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(extraInstallment());
      await service.reconcilePaymentIntent({ id: 'pi_x', status: 'succeeded', metadata: { installment_id: 'ix' } });
      expect(prisma.bookingExtra.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { installment_id: 'ix' } }));
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { event_end_at: new Date('2026-12-02T00:00:00Z') } });
    });

    it('a booking with only a start ends that long after it starts', async () => {
      prisma.booking.findUnique.mockResolvedValue({ customer_id: 'c1', status: BookingStatus.CONFIRMED, event_start_at: start, event_end_at: null });
      prisma.bookingInstallment.findUnique.mockResolvedValue(extraInstallment());
      await service.reconcilePaymentIntent({ id: 'pi_x', status: 'succeeded', metadata: { installment_id: 'ix' } });
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { event_end_at: new Date('2026-12-01T20:00:00Z') } });
    });

    it('moves it once even when the charge call and the webhook both mark it paid', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(extraInstallment());
      // the charge call wins the PAID transition; the webhook racing it finds it already PAID
      prisma.bookingInstallment.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
      await Promise.all([
        service.reconcilePaymentIntent({ id: 'pi_x', status: 'succeeded', metadata: { installment_id: 'ix' } }),
        service.reconcilePaymentIntent({ id: 'pi_x', status: 'succeeded', metadata: { installment_id: 'ix' } }),
      ]);
      const moves = prisma.booking.update.mock.calls.filter((c: any) => c[0].data?.event_end_at);
      expect(moves).toHaveLength(1);
      // and the payment is recorded once
      expect(prisma.paymentTransaction.create.mock.calls.filter((c: any) => c[0].data.type === 'booking_installment')).toHaveLength(1);
    });

    it('leaves the end alone while the add-on is only authorized, and for fees', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue({ ...extraInstallment(), status: InstallmentStatus.SCHEDULED });
      await service.reconcilePaymentIntent({ id: 'pi_x', status: 'requires_capture', metadata: { installment_id: 'ix' } });
      prisma.bookingExtra.findFirst.mockResolvedValue({ kind: 'FEE', extends_minutes: null, booking_id: 'b1' });
      prisma.bookingInstallment.findUnique.mockResolvedValue(extraInstallment());
      await service.reconcilePaymentIntent({ id: 'pi_x', status: 'succeeded', metadata: { installment_id: 'ix' } });
      expect(prisma.booking.update.mock.calls.filter((c: any) => c[0].data?.event_end_at)).toHaveLength(0);
    });
  });

  describe('what the vendor keeps after a cancellation', () => {
    it('goes to their Stripe account from the customer’s payment, after what they owe Vendly', async () => {
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1', currency: 'usd', payment_transaction_id: 'pi_co', early_released_amount: 0, vendor: { stripe_connect_id: 'acct_1', balance: -20 }, installments: [] });
      (StripePayment.chargeOf as jest.Mock).mockResolvedValue('ch_co');
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_keep' });
      expect(await (service as any).payOutCancellation('b1', 100)).toBe('tr_keep');
      // the 20 owed is settled first, the other 80 is sent from the customer's charge
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: 20 } } });
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 80, sourceTransaction: 'ch_co', idempotencyKey: 'cancel-keep-b1-ch_co' }));
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'booking_payout', reference_number: 'tr_keep', amount: 80 }) });
    });

    it('waits in the Vendly balance when the vendor has no payout account', async () => {
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1', currency: 'usd', payment_transaction_id: null, early_released_amount: 0, vendor: { stripe_connect_id: null, balance: 0 }, installments: [] });
      expect(await (service as any).payOutCancellation('b1', 50)).toBe('balance');
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: 50 } } });
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'booking_cancellation_earning', amount: 50 }) });
    });
  });

  describe('settling a cancelled booking', () => {
    const cancelled = (over: Record<string, unknown> = {}) => ({ vendor_id: 'v1', currency: 'usd', payment_transaction_id: null, early_released_amount: 0, payout_credited_at: null, vendor: { stripe_connect_id: null, balance: 0 }, installments: [], ...over });
    const txs = () => prisma.paymentTransaction.create.mock.calls.map((c: any) => [c[0].data.type, c[0].data.amount]);
    beforeEach(() => {
      (prisma as any).chargeback = { count: jest.fn().mockResolvedValue(0), findUnique: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn() };
      prisma.$transaction.mockImplementation((f: any) => f(prisma));
      prisma.booking.updateMany.mockResolvedValue({ count: 1 });
    });

    it('takes the commission (Admin > Settings) off what the vendor keeps and pays out the rest, once', async () => {
      prisma.booking.findUnique.mockResolvedValue(cancelled());
      expect(await service.settleCancellation('b1', 225)).toBe('balance');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({ where: { id: 'b1', payout_credited_at: null }, data: { payout_credited_at: expect.any(Date), commission_amount: 22.5, released_gross: 225 } });
      expect(txs()).toEqual([['vendly_commission', 22.5], ['booking_cancellation_earning', 202.5]]);

      prisma.paymentTransaction.create.mockClear();
      prisma.booking.updateMany.mockResolvedValue({ count: 0 });
      expect(await service.settleCancellation('b1', 225)).toBeNull();
      expect(txs()).toEqual([]);
    });

    it('a deposit paid out early that the vendor no longer keeps is owed back', async () => {
      prisma.booking.findUnique.mockResolvedValue(cancelled({ early_released_amount: 90 }));
      await service.settleCancellation('b1', 0);
      expect(txs()).toEqual([['payout_recovery', -90]]);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { balance: { increment: -90 } } });
    });

    it("waits while the customer's bank reviews a payment", async () => {
      (prisma as any).chargeback.count.mockResolvedValue(1);
      prisma.booking.findUnique.mockResolvedValue(cancelled());
      expect(await service.settleCancellation('b1', 225)).toBe('held');
      expect(txs()).toEqual([['cancellation_share_held', 225]]);
      expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    });

    const closed = (status: string) => ({ id: 'du_1', amount: 24750, currency: 'usd', status, payment_intent: 'pi_dep' });
    it.each([
      // won: the whole share; lost: the bank took the whole deposit, so nothing is paid out
      ['won', 0, [['vendly_commission', 22.5], ['booking_cancellation_earning', 202.5]]],
      ['won', 125, [['vendly_commission', 10], ['booking_cancellation_earning', 90]]],
      ['lost', 247.5, [['chargeback_lost', -247.5]]],
    ])('pays the waiting share when the dispute closes (%s, %s taken back)', async (status, taken, expected) => {
      const row = installment({ status: InstallmentStatus.PAID, kind: 'charge' });
      (prisma as any).chargeback.findUnique.mockResolvedValue({ id: 'du_1', booking_id: 'b1', installment_id: 'i1', closed_at: null });
      prisma.bookingInstallment.findUnique.mockResolvedValue(row);
      prisma.bookingInstallment.findMany.mockResolvedValue([{ ...row, refunded_amount: taken }]);
      prisma.booking.findUnique.mockResolvedValue(cancelled({ id: 'b1', status: BookingStatus.CANCELLED, released_gross: null, commission_amount: null, listing: { title: 'Bridal Glam' }, rental_reservations: [], installments: [row], vendor: { stripe_connect_id: null, balance: 0, email: null, name: 'Vee' } }));
      prisma.paymentTransaction.findFirst.mockResolvedValueOnce({ id: 'tx_held', amount: 225 });
      await service.chargebackClosed(closed(status) as any);
      expect(txs()).toEqual(expected);
      expect(prisma.paymentTransaction.update).toHaveBeenCalledWith({ where: { id: 'tx_held' }, data: { status: 'succeeded' } });
    });

    it('a dispute lost after the share was paid takes back only what the vendor got from it', async () => {
      // paid $247.50 ($225 to the vendor); $125 was refunded, so they kept $100 ($90 after commission)
      const row = installment({ status: InstallmentStatus.PAID, kind: 'charge', refunded_amount: 125 });
      (prisma as any).chargeback.findUnique.mockResolvedValue({ id: 'du_1', booking_id: 'b1', installment_id: 'i1', closed_at: null });
      prisma.bookingInstallment.findUnique.mockResolvedValue(row);
      prisma.paymentTransaction.findMany.mockResolvedValue([]);
      prisma.booking.findUnique.mockResolvedValue(cancelled({ id: 'b1', status: BookingStatus.CANCELLED, payout_credited_at: new Date(), released_gross: 100, commission_amount: 10, listing: { title: 'Bridal Glam' }, rental_reservations: [], installments: [row], vendor: { email: null, name: 'Vee' } }));
      const res = await service.chargebackClosed(closed('lost') as any);
      expect(res?.recovered).toBe(90);
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { released_gross: 0, commission_amount: 0 } });
      expect(txs()).toEqual(expect.arrayContaining([['payout_recovery', -90], ['vendly_commission', -10]]));
    });
  });

  describe('extras paid after the payout', () => {
    it('pays the vendor their share at the booking commission rate', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: new Date(), vendor_id: 'v1', currency: 'usd', commission_amount: 50, released_gross: 500, dispute_opened_at: null, dispute_resolved_at: null, vendor: { stripe_connect_id: 'acct_1', balance: 0 } });
      prisma.bookingInstallment.findMany.mockResolvedValue([installment({ id: 'x1', kind: 'extra', status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })]);
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_x' });
      expect(await service.payOutLateFor('b1')).toBe('tr_x');
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['x1'] }, paid_out_at: null }, data: { paid_out_at: expect.any(Date) } });
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 90, idempotencyKey: expect.stringMatching(/^extras-[0-9a-f]{32}-rest$/) }));
    });

    it('never pays out on a booking Vendly refunded in full', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: new Date(), dispute_resolution: 'refund ($100.00 refunded) by admin a: no show', vendor: {} });
      expect(await service.payOutLateFor('b1')).toBeNull();
    });

    it('waits until the booking itself is paid out', async () => {
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: null, vendor: {} });
      expect(await service.payOutLateFor('b1')).toBeNull();
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
    });
  });

  describe('disputes reach the vendor', () => {
    it('tells the vendor (push and email) and Vendly admins when a customer opens one', async () => {
      prisma.booking.findUnique
        .mockResolvedValueOnce({ customer_id: 'c1', status: BookingStatus.COMPLETED, released_at: null, dispute_opened_at: null })
        .mockResolvedValueOnce({ vendor_id: 'v1', listing: { title: 'Wedding buffet' }, customer: { name: 'Amara' }, vendor: { email: 'v@x.com', name: 'Vee' } });
      await service.openDispute('b1', 'c1', 'The food arrived two hours late and cold');
      expect(push.sendToUser).toHaveBeenCalledWith('v1', expect.objectContaining({ title: 'A customer reported a problem', body: expect.stringContaining('held') }));
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'v@x.com', status: 'DISPUTED' }));
      expect(push.sendToUser).toHaveBeenCalledWith('admin1', expect.objectContaining({ title: 'New dispute' }));
    });

    it('lets the vendor give their side while the dispute is open', async () => {
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1', dispute_opened_at: new Date(), dispute_resolved_at: null, listing: { title: 'Buffet' } });
      const res = await service.replyToDispute('b1', 'v1', '  We arrived on time; photos are in the proof tab.  ');
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { dispute_vendor_reply: 'We arrived on time; photos are in the proof tab.', dispute_vendor_replied_at: expect.any(Date) } });
      expect(res.data.dispute_vendor_reply).toContain('arrived on time');
    });

    it('refuses a reply from anyone else, or once the dispute is settled', async () => {
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1', dispute_opened_at: new Date(), dispute_resolved_at: null });
      await expect(service.replyToDispute('b1', 'c1', 'not my booking at all')).rejects.toThrow('Access denied');
      prisma.booking.findUnique.mockResolvedValue({ vendor_id: 'v1', dispute_opened_at: new Date(), dispute_resolved_at: new Date() });
      await expect(service.replyToDispute('b1', 'v1', 'too late for this one')).rejects.toThrow('no open dispute');
    });
  });

  describe('saved cards', () => {
    it('creates a Stripe customer on first setup', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'c1', email: 'a@x.com', name: 'Amara', billing_id: null });
      (StripePayment.createCustomer as jest.Mock).mockResolvedValue({ id: 'cus_new' });
      (StripePayment.createSetupIntent as jest.Mock).mockResolvedValue({ client_secret: 'seti_secret' });
      const res = await service.createSetupIntent('c1');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { billing_id: 'cus_new' } });
      expect(res.data.client_secret).toBe('seti_secret');
    });

    it('replaces a billing profile Stripe no longer has (e.g. made with other Stripe keys)', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'c1', email: 'a@x.com', name: 'Amara', billing_id: 'cus_old' });
      (StripePayment.getCustomerByID as jest.Mock).mockRejectedValue({ code: 'resource_missing' });
      (StripePayment.createCustomer as jest.Mock).mockResolvedValue({ id: 'cus_new' });
      (StripePayment.createSetupIntent as jest.Mock).mockResolvedValue({ client_secret: 'seti_secret' });
      await service.createSetupIntent('c1');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { billing_id: 'cus_new' } });
      expect(StripePayment.createSetupIntent).toHaveBeenCalledWith('cus_new');
    });

    it('keeps a live billing profile, and passes other Stripe errors on', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'c1', email: 'a@x.com', name: 'Amara', billing_id: 'cus_live' });
      (StripePayment.getCustomerByID as jest.Mock).mockResolvedValue({ id: 'cus_live' });
      (StripePayment.createSetupIntent as jest.Mock).mockResolvedValue({ client_secret: 'seti_secret' });
      await service.createSetupIntent('c1');
      expect(StripePayment.createCustomer).not.toHaveBeenCalled();
      expect(StripePayment.createSetupIntent).toHaveBeenCalledWith('cus_live');

      (StripePayment.getCustomerByID as jest.Mock).mockRejectedValue(new Error('Stripe is down'));
      await expect(service.createSetupIntent('c1')).rejects.toThrow('Stripe is down');
    });

    it('lists no cards for a billing profile Stripe no longer has', async () => {
      prisma.user.findUnique.mockResolvedValue({ billing_id: 'cus_old' });
      (StripePayment.listCards as jest.Mock).mockRejectedValue({ raw: { code: 'resource_missing' } });
      (StripePayment.getCustomerByID as jest.Mock).mockRejectedValue({ raw: { code: 'resource_missing' } });
      expect(await service.listCards('c1')).toEqual({ success: true, data: [] });
    });

    it('will not remove a card an active booking still needs', async () => {
      prisma.user.findUnique.mockResolvedValue({ billing_id: 'cus_1' });
      (StripePayment.retrievePaymentMethod as jest.Mock).mockResolvedValue({ customer: 'cus_1' });
      prisma.booking.count.mockResolvedValue(1);
      await expect(service.removeCard('c1', 'pm_1')).rejects.toThrow(BadRequestException);
      expect(StripePayment.detachPaymentMethod).not.toHaveBeenCalled();
    });
  });

  describe('money that must move once, or not at all', () => {
    const released = (over: Record<string, unknown> = {}) => ({
      id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), payment_transaction_id: null, currency: 'usd', vendor_id: 'v1', amount: 1000, payout_credited_at: null,
      dispute_opened_at: null, dispute_resolved_at: null, early_released_amount: 0, vendor: { stripe_connect_id: 'acct_1', balance: 0 },
      ...over,
    });
    const isReleaseClaim = (c: any) => c[0]?.data?.released_at instanceof Date;

    it('releases nothing (and stays unreleased) when the only charge failed', async () => {
      prisma.booking.findUnique.mockResolvedValue(released({ paid_at: null, installments: [installment({ status: InstallmentStatus.FAILED, amount: 1050, fee_amount: 50 })] }));
      expect(await service.releaseBooking('b1')).toBeNull();
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
      expect(prisma.booking.updateMany.mock.calls.some(isReleaseClaim)).toBe(false);
    });

    it('pays only the paid charges, and the balance paid later once (late payout)', async () => {
      prisma.booking.findUnique.mockResolvedValue(released({
        installments: [installment({ status: InstallmentStatus.PAID, amount: 525, fee_amount: 50 }), installment({ id: 'i2', sequence: 2, status: InstallmentStatus.FAILED, amount: 525, fee_amount: 0 })],
      }));
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 475 })); // no commission set
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['i1'] }, paid_out_at: null }, data: { paid_out_at: expect.any(Date) } });

      // the customer pays the balance later: only that one is paid out
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: new Date(), vendor_id: 'v1', currency: 'usd', commission_amount: 0, released_gross: 475, dispute_opened_at: null, dispute_resolved_at: null, dispute_resolution: null, vendor: { stripe_connect_id: 'acct_1', balance: 0 } });
      prisma.bookingInstallment.findMany.mockResolvedValueOnce([installment({ id: 'i2', status: InstallmentStatus.PAID, amount: 525, fee_amount: 0, paid_out_at: null })]);
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_2' });
      await service.payOutLateFor('b1');
      expect((StripePayment.transferForBooking as jest.Mock).mock.calls.map((c) => c[0].amount)).toEqual([475, 525]);
    });

    it('never pays an installment out again at release', async () => {
      prisma.booking.findUnique.mockResolvedValue(released({ amount: 100, installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5, paid_out_at: new Date() })] }));
      await service.releaseBooking('b1');
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
    });

    it('pays a legacy checkout booking (no installments) its price once, only when it was paid', async () => {
      prisma.booking.findUnique.mockResolvedValue(released({ amount: 100, installments: [] }));
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));

      jest.clearAllMocks();
      prisma.booking.updateMany.mockResolvedValue({ count: 1 });
      prisma.booking.findUnique.mockResolvedValue(released({ amount: 100, paid_at: null, installments: [] }));
      expect(await service.releaseBooking('b1')).toBeNull();
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
    });

    it('pays a legacy booking with a paid add-on its price only when the checkout payment is on record', async () => {
      const extra = installment({ kind: 'extra', status: InstallmentStatus.PAID, amount: 50, fee_amount: 0 });
      prisma.booking.findUnique.mockResolvedValue(released({ amount: 100, payment_transaction_id: 'cs_1', installments: [extra] }));
      prisma.paymentTransaction.count.mockResolvedValueOnce(1);
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      await service.releaseBooking('b1');
      expect(prisma.paymentTransaction.count).toHaveBeenCalledWith({ where: { reference_number: 'cs_1', type: 'booking_payment', status: 'succeeded' } });
      expect(StripePayment.transferForBooking).toHaveBeenCalledWith(expect.objectContaining({ amount: 150 }));
    });

    it('only sweeps paid bookings with nothing rented still out, oldest first', async () => {
      prisma.booking.findMany.mockResolvedValue([]);
      await service.runReleases(new Date('2026-10-20T00:00:00Z'));
      expect(prisma.booking.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ paid_at: { not: null }, rental_reservations: { none: { status: 'ACTIVE' } } }),
        orderBy: [{ release_at: 'asc' }, { id: 'asc' }],
      }));
    });

    it('charges due installments oldest first', async () => {
      prisma.bookingInstallment.findMany.mockResolvedValue([]);
      await service.runDueCharges(new Date('2026-10-20T00:00:00Z'));
      expect(prisma.bookingInstallment.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ due_at: 'asc' }, { id: 'asc' }] }));
    });

    it('a booking without a card fails the installment once and waits for the customer', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...bookingRef, payment_method_id: null } }));
      const r: any = await service.chargeInstallment('i1');
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();
      expect(prisma.bookingInstallment.update.mock.calls[0][0].data).toMatchObject({ status: InstallmentStatus.FAILED, attempts: 1, next_attempt_at: null });
      expect(r.status).toBe(InstallmentStatus.FAILED);
    });

    it('takes a pay-after-service payment straight away when the job is already complete', async () => {
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ capture_manually: true, booking: { ...bookingRef, status: BookingStatus.COMPLETED } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_n', status: 'succeeded' });
      await service.chargeInstallment('i1');
      expect(StripePayment.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ captureManually: false }));
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: InstallmentStatus.PAID }) }));
    });

    it('captures a hold that landed after the job was completed', async () => {
      // the booking was completed while the hold was being placed
      prisma.bookingInstallment.findUnique
        .mockResolvedValueOnce(installment({ capture_manually: true }))
        .mockResolvedValueOnce(installment({ capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_h', booking: { status: BookingStatus.CONFIRMED } }))
        .mockResolvedValueOnce(installment({ capture_manually: true, status: InstallmentStatus.PROCESSING, payment_intent_id: 'pi_h', booking: { status: BookingStatus.COMPLETED } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_h', status: 'requires_capture' });
      (StripePayment.capturePaymentIntent as jest.Mock).mockResolvedValue({ id: 'pi_h' });
      await service.chargeInstallment('i1');
      expect(StripePayment.capturePaymentIntent).toHaveBeenCalledWith('pi_h', 'capture-i1', 247.5);
    });

    it('will not retry a payment on a cancelled booking', async () => {
      prisma.bookingInstallment.findFirst.mockResolvedValue(installment({ status: InstallmentStatus.FAILED, booking: { customer_id: 'c1', status: BookingStatus.CANCELLED, dispute_resolution: null } }));
      await expect(service.retryInstallment('b1', 'i1', 'c1')).rejects.toThrow('This booking has ended');
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();
      expect(prisma.bookingInstallment.update).not.toHaveBeenCalled();
    });

    it('a customer’s Pay now racing the sweep or the automatic retry never charges twice', async () => {
      const waiting = installment({ status: InstallmentStatus.SCHEDULED, attempts: 1, booking: { customer_id: 'c1', status: BookingStatus.CONFIRMED, dispute_resolution: null } });
      prisma.bookingInstallment.findFirst.mockResolvedValue(waiting);
      // the sweep claimed the row (PROCESSING, attempts 2) after Pay now read it
      prisma.bookingInstallment.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.retryInstallment('b1', 'i1', 'c1')).rejects.toThrow(new ConflictException('A payment is already going through.'));
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i1', status: InstallmentStatus.SCHEDULED, attempts: 1 }, data: { status: InstallmentStatus.SCHEDULED, attempts: 0, next_attempt_at: null } });
      expect(prisma.bookingInstallment.update).not.toHaveBeenCalled();
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();

      // nobody else on it: the counter starts over and the card is charged
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ booking: { ...bookingRef, deposit_rules: false } }));
      (StripePayment.chargeSavedCard as jest.Mock).mockResolvedValue({ id: 'pi_r', status: 'succeeded' });
      const res = await service.retryInstallment('b1', 'i1', 'c1');
      expect(res.success).toBe(true);
      expect(StripePayment.chargeSavedCard).toHaveBeenCalledTimes(1);
    });

    it('releases a deposit early only on a deposit plan', async () => {
      const base = { vendor_id: 'v1', status: BookingStatus.CONFIRMED, currency: 'usd', early_released_amount: 0, dispute_opened_at: null, dispute_resolved_at: null, vendor: { stripe_connect_id: 'acct_1' }, contracts: [{ id: 'c1' }] };
      // a full payment plus a later add-on is not a deposit
      prisma.booking.findUnique.mockResolvedValue({ ...base, payment_plan: PaymentPlan.FULL_ON_ACCEPT, installments: [installment({ status: InstallmentStatus.PAID }), installment({ id: 'x', sequence: 2, kind: 'extra' })] });
      await expect(service.releaseDepositEarly('b1', 'v1')).rejects.toThrow('There is no paid deposit');
      // nor is a deposit plan's deposit followed only by an add-on (the balance was merged in)
      prisma.booking.findUnique.mockResolvedValue({ ...base, payment_plan: PaymentPlan.DEPOSIT_50, installments: [installment({ status: InstallmentStatus.PAID }), installment({ id: 'x', sequence: 2, kind: 'extra' })] });
      await expect(service.releaseDepositEarly('b1', 'v1')).rejects.toThrow('There is no paid deposit');
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
    });

    it('reports bookings whose money stopped half-way, without moving any', async () => {
      prisma.booking.findMany
        .mockResolvedValueOnce([
          { id: 'r1', released_gross: 100, commission_amount: 10, early_released_amount: 0 },
          { id: 'r2', released_gross: 100, commission_amount: 10, early_released_amount: 0 },
          // nothing was owed: no record expected
          { id: 'r3', released_gross: 100, commission_amount: 10, early_released_amount: 90 },
        ])
        .mockResolvedValueOnce([{ id: 'c1' }, { id: 'c2' }]);
      prisma.paymentTransaction.findMany.mockResolvedValue([
        { type: 'booking_payout', order_id: 'r2', reference_number: 'tr_1' },
        { type: 'booking_refund', order_id: 'c2', reference_number: 're_1' },
      ]);
      prisma.user.findMany.mockResolvedValueOnce([{ id: 'admin1', email: 'admin@x.com', name: 'Ada' }]);
      const res = await service.runMoneyCheck(new Date('2026-10-20T12:00:00Z'));
      expect(res).toEqual({ unpaid_releases: ['r1'], unsettled_cancellations: ['c1'] });
      expect(push.sendToUser).toHaveBeenCalledWith('admin1', expect.objectContaining({ title: 'Bookings need a money check' }));
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@x.com', subject: 'Bookings need a money check' }));
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
      expect(StripePayment.refundPaymentIntent).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('no-shows and bookings paid through Checkout', () => {
    const disputed = (over: Record<string, unknown> = {}) => ({
      id: 'b1', status: BookingStatus.COMPLETED, dispute_opened_at: new Date(), dispute_resolved_at: null, released_at: null, vendor_id: 'v1', customer_id: 'c1', currency: 'usd', early_released_amount: 0,
      listing: { title: 'Glam' }, customer: { email: 'c@x.com', name: 'C' }, vendor: { email: 'v@x.com', name: 'V' }, installments: [],
      ...over,
    });
    // paid in one go through Checkout: $400 + $20 fee, no installments
    const checkout = { amount: 400, service_fee: 20, paid_at: new Date('2025-06-01'), payment_transaction_id: 'cs_1' };

    beforeEach(() => {
      prisma.bookingInstallment.findMany.mockResolvedValue([]);
      (StripePayment.retrieveCheckoutSession as jest.Mock).mockResolvedValue({ payment_intent: 'pi_co' });
      (StripePayment.refundPaymentIntent as jest.Mock).mockResolvedValue({ id: 're_co' });
    });

    it('a full refund of a Checkout-paid booking refunds the Checkout payment, fee included, and says so', async () => {
      prisma.booking.findUnique.mockResolvedValue(disputed(checkout));
      const res = await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'Vendor never came' });
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_co', 'dispute-b1-checkout-42000', 420);
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'booking_refund', order_id: 'b1', status: 'refunded', amount: 420, reference_number: 're_co' }) });
      expect(res.data.refunded).toBe(420);
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('refunded $420.00') }));
    });

    it('a partial refund comes out of the Checkout payment’s vendor part, less earlier refunds', async () => {
      prisma.booking.findUnique.mockResolvedValue(disputed({ ...checkout, status: BookingStatus.IN_PROGRESS }));
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: 100 } });
      // vendor part left: 400 − 100 = 300
      await expect(service.resolveDispute('b1', 'admin', { action: 'partial_refund', amount: 300, note: 'split' })).rejects.toThrow('less than $300.00');
      const res = await service.resolveDispute('b1', 'admin', { action: 'partial_refund', amount: 120, note: 'Late by two hours' });
      expect(StripePayment.refundPaymentIntent).toHaveBeenCalledWith('pi_co', 'dispute-b1-checkout-12000', 120);
      expect(res.data.refunded).toBe(120);
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: null } });
    });

    it('refuses (and moves nothing) when the Checkout payment can’t be found', async () => {
      prisma.booking.findUnique.mockResolvedValue(disputed({ ...checkout, payment_transaction_id: null }));
      await expect(service.resolveDispute('b1', 'admin', { action: 'refund', note: 'Vendor never came' })).rejects.toThrow('could not be found');
      expect(StripePayment.refundPaymentIntent).not.toHaveBeenCalled();
      expect(prisma.booking.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ dispute_resolved_at: expect.any(Date) }) }));
    });

    it('pays the vendor only what is left of a Checkout payment after a partial refund', async () => {
      prisma.booking.findUnique.mockResolvedValue({
        id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), currency: 'usd', vendor_id: 'v1', amount: 400, service_fee: 20, payout_credited_at: null,
        dispute_opened_at: new Date(), dispute_resolved_at: new Date(), early_released_amount: 0, vendor: { stripe_connect_id: 'acct_1', balance: 0 }, installments: [],
      });
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: 120 } });
      (StripePayment.transferForBooking as jest.Mock).mockResolvedValue({ id: 'tr_1' });
      jest.spyOn(service, 'sendFinalInvoice').mockResolvedValue(true);
      await service.releaseBooking('b1');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ released_gross: 280 }) }));
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: null } });
    });

    it('a full refund of a confirmed booking that never started (a no-show) cancels it', async () => {
      prisma.booking.findUnique.mockResolvedValue(disputed({ status: BookingStatus.CONFIRMED, paid_at: new Date(), installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })] }));
      jest.spyOn(service, 'refundBooking').mockResolvedValue(105);
      await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'No-show confirmed' });
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({
        where: { id: 'b1', status: BookingStatus.CONFIRMED },
        data: { status: BookingStatus.CANCELLED, cancelled_at: expect.any(Date), cancel_reason: expect.stringContaining('Refunded in full'), cancelled_by: 'ADMIN', payment_due_by: null, payment_due_kind: null },
      });
    });

    it('a full refund that cancels a confirmed booking calls off what is still to charge and lets card holds go', async () => {
      prisma.booking.findUnique.mockResolvedValue(disputed({ status: BookingStatus.CONFIRMED, paid_at: new Date(), installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })] }));
      jest.spyOn(service, 'refundBooking').mockResolvedValue(105);
      (StripePayment.cancelPaymentIntent as jest.Mock).mockResolvedValue({ id: 'pi_hold', status: 'canceled' });
      // still open once the refund is done: the balance, and a rental deposit hold
      prisma.bookingInstallment.findMany.mockResolvedValue([
        installment({ id: 'i2', sequence: 2, status: InstallmentStatus.SCHEDULED }),
        installment({ id: 'i3', kind: 'security_deposit', status: InstallmentStatus.PROCESSING, capture_manually: true, payment_intent_id: 'pi_hold' }),
      ]);
      await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'No-show confirmed' });
      expect(StripePayment.cancelPaymentIntent).toHaveBeenCalledWith('pi_hold');
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i2', status: InstallmentStatus.SCHEDULED }, data: { status: InstallmentStatus.CANCELLED } });
      expect(prisma.bookingInstallment.updateMany).toHaveBeenCalledWith({ where: { id: 'i3', status: InstallmentStatus.PROCESSING }, data: { status: InstallmentStatus.CANCELLED } });

      // a completed booking isn't cancelled, so nothing is called off here
      jest.clearAllMocks();
      prisma.booking.findUnique.mockResolvedValue(disputed({ paid_at: new Date(), installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })] }));
      await service.resolveDispute('b1', 'admin', { action: 'refund', note: 'Not as agreed' });
      expect(StripePayment.cancelPaymentIntent).not.toHaveBeenCalled();
    });

    it('tells cancellations what was refunded from a Checkout payment', async () => {
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: 100 } });
      expect(await service.checkoutPart('b1', { ...checkout, installments: [] })).toEqual({ paid: 320, vendorPaid: 300, refunded: 100 });
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: null } });
    });

    it('deciding for the vendor on a booking not complete yet keeps the money held until they complete it', async () => {
      prisma.booking.findUnique.mockResolvedValue(disputed({ status: BookingStatus.CONFIRMED, paid_at: new Date(), installments: [installment({ status: InstallmentStatus.PAID, amount: 105, fee_amount: 5 })] }));
      const release = jest.spyOn(service, 'releaseBooking');
      const res = await service.resolveDispute('b1', 'admin', { action: 'release', note: 'The vendor was there, the customer missed them' });
      expect(res.data.refunded).toBe(0);
      expect(release).not.toHaveBeenCalled();
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { dispute_resolved_at: expect.any(Date), dispute_resolution: expect.stringContaining('release') } });
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('paid once they mark the booking complete') }));
      // never cancelled: the vendor can still start and complete it, and the release clock runs then
      expect(prisma.booking.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: BookingStatus.CANCELLED }) }));
    });

    it('flags confirmed bookings still not started 2 hours after their start, once, to the vendor and admins', async () => {
      prisma.booking.findMany.mockResolvedValueOnce([{ id: 'b9', vendor_id: 'v1', listing: { title: 'DJ set' }, customer: { name: 'Ada' }, vendor: { email: 'v@x.com', name: 'Vee' } }]);
      const ids = await service.flagNotStarted(new Date('2026-10-24T12:00:30Z'));
      expect(ids).toEqual(['b9']);
      const where = prisma.booking.findMany.mock.calls[0][0].where;
      // the whole hour of starts 2 to 3 hours before this run's hour: each booking in one run only
      const window = { gte: new Date('2026-10-24T09:00:00Z'), lt: new Date('2026-10-24T10:00:00Z') };
      expect(where).toMatchObject({ status: BookingStatus.CONFIRMED, dispute_opened_at: null, rental_reservations: { none: {} }, OR: [{ event_start_at: window }, { event_start_at: null, scheduled_at: window }] });
      expect(push.sendToUser).toHaveBeenCalledWith('v1', expect.objectContaining({ title: 'Booking not started', body: expect.stringContaining('Start work') }), 'booking_updates');
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'v@x.com', ctaUrl: 'https://app.test/vendor/bookings/b9' }));
      expect(push.sendToUser).toHaveBeenCalledWith('admin1', expect.objectContaining({ title: 'Bookings not started', body: expect.stringContaining('DJ set (b9)') }));
    });

    it('the timeline tells the customer when they can report a problem, and the partial-refund limit', async () => {
      const past = new Date(Date.now() - 3 * 3600 * 1000);
      prisma.booking.findUnique.mockResolvedValue({
        customer_id: 'c1', vendor_id: 'v1', status: BookingStatus.CONFIRMED, amount: 200, service_fee: 10, currency: 'usd', paid_at: new Date(), release_at: null, released_at: null, dispute_opened_at: null, event_start_at: past, scheduled_at: null,
        installments: [installment({ status: InstallmentStatus.PAID, amount: 210, fee_amount: 10 })],
      });
      prisma.paymentTransaction.aggregate.mockResolvedValue({ _sum: { amount: null } });
      const res: any = await service.timeline('b1', 'c1');
      expect(res.data).toMatchObject({ can_dispute: true, not_started: true, vendor_paid: 200 });
      // the vendor never gets the customer's actions
      const vendorView: any = await service.timeline('b1', 'v1');
      expect(vendorView.data.can_dispute).toBe(false);
    });
  });
  describe('chargebacks (customer bank disputes)', () => {
    const dispute = (over: Record<string, unknown> = {}) => ({ id: 'du_1', amount: 24750, currency: 'usd', reason: 'fraudulent', status: 'needs_response', payment_intent: 'pi_dep', evidence_details: { due_by: 1_800_000_000 }, ...over });
    const vendorBooking = { id: 'b1', vendor_id: 'v1', listing: { title: 'Bridal Glam' }, rental_reservations: [], vendor: { email: 'vee@x.com', name: 'Vee' } };
    beforeEach(() => {
      (prisma as any).chargeback = { count: jest.fn().mockResolvedValue(0), findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn() };
      prisma.bookingInstallment.findFirst.mockResolvedValue({ id: 'i1', booking_id: 'b1' });
      prisma.booking.findUnique.mockResolvedValue(vendorBooking);
    });

    it('records the dispute against the payment, tells the vendor their payout is on hold and tells Vendly to respond', async () => {
      const res = await service.chargebackOpened(dispute());
      expect(res).toEqual({ bookingId: 'b1', held: true });
      expect((prisma as any).chargeback.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ id: 'du_1', booking_id: 'b1', installment_id: 'i1', amount: 247.5, status: 'needs_response' }) }));
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'vee@x.com', subject: 'Payout on hold — Bridal Glam' }));
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'support@vendlymarketplace.com', subject: 'Chargeback opened', message: expect.stringContaining('Respond in Stripe') }));
      expect(push.sendToUser).toHaveBeenCalledWith('admin1', expect.objectContaining({ title: 'Chargeback opened' }));

      // Stripe sends it again: nothing new is sent
      jest.clearAllMocks();
      (prisma as any).chargeback.findUnique.mockResolvedValue({ id: 'du_1' });
      await service.chargebackOpened(dispute());
      expect(mail.sendBookingNotification).not.toHaveBeenCalled();
    });

    it("holds the booking's payout and an early deposit release while the dispute is open", async () => {
      (prisma as any).chargeback.count.mockResolvedValue(1);
      prisma.booking.findUnique.mockResolvedValue({ id: 'b1', status: BookingStatus.COMPLETED, released_at: null, paid_at: new Date(), vendor_id: 'v1', currency: 'usd', vendor: { stripe_connect_id: 'acct_1', balance: 0 }, installments: [installment({ status: InstallmentStatus.PAID })] });
      expect(await service.releaseBooking('b1')).toBeNull();
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();

      prisma.booking.findUnique.mockResolvedValue({
        vendor_id: 'v1', status: BookingStatus.CONFIRMED, currency: 'usd', payment_plan: PaymentPlan.DEPOSIT_50, early_released_amount: 0, dispute_opened_at: null, dispute_resolved_at: null,
        vendor: { stripe_connect_id: 'acct_1' }, contracts: [{ id: 'c1' }],
        installments: [installment({ status: InstallmentStatus.PAID }), installment({ id: 'i2', sequence: 2, status: InstallmentStatus.SCHEDULED })],
      });
      await expect(service.releaseDepositEarly('b1', 'v1')).rejects.toThrow(CHARGEBACK_HOLD);
      expect(StripePayment.transferForBooking).not.toHaveBeenCalled();
    });

    it('a won dispute lets the payout go ahead and changes nothing on the payment', async () => {
      (prisma as any).chargeback.findUnique.mockResolvedValue({ id: 'du_1', booking_id: 'b1', installment_id: 'i1', closed_at: null });
      const res = await service.chargebackClosed(dispute({ status: 'won' }));
      expect(res).toEqual({ lost: false, recovered: 0, manual: false });
      expect((prisma as any).chargeback.updateMany).toHaveBeenCalledWith({ where: { id: 'du_1', closed_at: null }, data: { status: 'won', closed_at: expect.any(Date) } });
      expect(prisma.bookingInstallment.update).not.toHaveBeenCalled();
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'vee@x.com', subject: 'Payout released from hold — Bridal Glam' }));
    });

    it("a lost dispute counts the money as refunded, so the vendor isn't paid for it, and the customer isn't charged again", async () => {
      (prisma as any).chargeback.findUnique.mockResolvedValue({ id: 'du_1', booking_id: 'b1', installment_id: 'i1', closed_at: null });
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ status: InstallmentStatus.PAID, paid_out_at: null }));
      prisma.booking.findUnique.mockResolvedValueOnce({ vendor_id: 'v1', early_released_amount: 0, released_gross: null, commission_amount: null }).mockResolvedValue(vendorBooking);
      const res = await service.chargebackClosed(dispute({ status: 'lost' }));
      expect(res).toEqual({ lost: true, recovered: 0, manual: false });
      expect(prisma.bookingInstallment.update).toHaveBeenCalledWith({ where: { id: 'i1' }, data: { refunded_amount: { increment: 247.5 } } });
      expect(prisma.paymentTransaction.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'chargeback_lost', amount: -247.5 }) }));
      expect(StripePayment.chargeSavedCard).not.toHaveBeenCalled();
      expect(StripePayment.reverseTransfer).not.toHaveBeenCalled();
    });

    it('a lost dispute on a deposit already paid out early takes it back from the vendor', async () => {
      (prisma as any).chargeback.findUnique.mockResolvedValue({ id: 'du_1', booking_id: 'b1', installment_id: 'i1', closed_at: null });
      prisma.bookingInstallment.findUnique.mockResolvedValue(installment({ status: InstallmentStatus.PAID, paid_out_at: null }));
      prisma.booking.findUnique.mockResolvedValueOnce({ vendor_id: 'v1', early_released_amount: 225, released_gross: null, commission_amount: null }).mockResolvedValue(vendorBooking);
      prisma.paymentTransaction.findMany.mockResolvedValue([{ reference_number: 'tr_early' }]);
      (StripePayment.retrieveTransfer as jest.Mock).mockResolvedValue({ amount: 22500, amount_reversed: 0 });
      (StripePayment.reverseTransfer as jest.Mock).mockResolvedValue({ id: 'trr_1' });
      const res = await service.chargebackClosed(dispute({ status: 'lost' }));
      expect(res?.recovered).toBe(225);
      expect(prisma.booking.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { early_released_amount: { decrement: 225 } } });
      expect(StripePayment.reverseTransfer).toHaveBeenCalledWith('tr_early', 225, 'chargeback-du_1-tr_early');
    });

    it('a dispute on a payment that is not a booking (a wallet top-up) only alerts Vendly', async () => {
      prisma.bookingInstallment.findFirst.mockResolvedValue(null);
      (StripePayment.retrievePaymentIntent as jest.Mock).mockResolvedValue({ metadata: { type: 'deposit' } });
      const res = await service.chargebackOpened(dispute({ payment_intent: 'pi_topup' }));
      expect(res).toEqual({ bookingId: null, held: false });
      expect(mail.sendBookingNotification).toHaveBeenCalledTimes(1);
      expect(mail.sendBookingNotification).toHaveBeenCalledWith(expect.objectContaining({ to: 'support@vendlymarketplace.com', message: expect.stringContaining('not linked to a booking') }));
    });
  });
});

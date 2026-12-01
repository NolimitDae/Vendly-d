-- A planner's client can pay for the vendors booked for an event
ALTER TABLE "events" ADD COLUMN "client_pays" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "events" ADD COLUMN "client_payer_id" TEXT;
ALTER TABLE "events" ADD COLUMN "client_payment_method_id" TEXT;

-- whose card pays a booking when it isn't the customer's
ALTER TABLE "bookings" ADD COLUMN "payer_id" TEXT;
CREATE INDEX "bookings_payer_id_idx" ON "bookings"("payer_id");
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

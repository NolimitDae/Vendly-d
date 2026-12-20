-- customers post an event; vendors nearby answer with a quote (free)
CREATE TABLE "event_requests" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "customer_id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "location" VARCHAR(255) NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "event_date" TIMESTAMP(3) NOT NULL,
    "budget" DECIMAL(10,2),
    "guests" INTEGER,
    "details" TEXT NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    CONSTRAINT "event_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "event_request_responses" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "request_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "quote_id" TEXT,
    CONSTRAINT "event_request_responses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "event_requests_category_id_status_idx" ON "event_requests"("category_id", "status");
CREATE INDEX "event_requests_customer_id_idx" ON "event_requests"("customer_id");
CREATE UNIQUE INDEX "event_request_responses_request_id_vendor_id_key" ON "event_request_responses"("request_id", "vendor_id");
CREATE INDEX "event_request_responses_vendor_id_idx" ON "event_request_responses"("vendor_id");

ALTER TABLE "event_requests" ADD CONSTRAINT "event_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_requests" ADD CONSTRAINT "event_requests_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "service_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "event_request_responses" ADD CONSTRAINT "event_request_responses_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "event_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_request_responses" ADD CONSTRAINT "event_request_responses_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

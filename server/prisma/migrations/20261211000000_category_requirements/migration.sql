-- Category requirements: capacity/seat pooling, business buffers, resources,
-- terminology, venue events & open play.
--
-- ADDITIVE ONLY and IDEMPOTENT (IF NOT EXISTS / guarded constraints): databases
-- that were previously synced with `prisma db push` may already contain some or
-- all of these objects, so this migration must be safe to re-apply.

-- AlterTable
ALTER TABLE "Provider" ADD COLUMN IF NOT EXISTS "addons" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN IF NOT EXISTS "bookingBufferMinutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "dailyVehicleLimit" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "dropOffWindowEnd" TEXT DEFAULT '11:00',
ADD COLUMN IF NOT EXISTS "dropOffWindowStart" TEXT DEFAULT '09:00',
ADD COLUMN IF NOT EXISTS "intakeOptions" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN IF NOT EXISTS "menuPdfUrl" TEXT DEFAULT '',
ADD COLUMN IF NOT EXISTS "reservationDurationMinutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN IF NOT EXISTS "resources" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN IF NOT EXISTS "resourcesEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "seatingAreas" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN IF NOT EXISTS "terminology" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "Service" ADD COLUMN IF NOT EXISTS "capacity" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'private';

-- AlterTable
ALTER TABLE "Slot" ADD COLUMN IF NOT EXISTS "capacity" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN IF NOT EXISTS "seatsBooked" INTEGER NOT NULL DEFAULT 0;

-- AlterTable (default only — existing review rows keep their current status)
ALTER TABLE "Review" ALTER COLUMN "status" SET DEFAULT 'pending';

-- CreateTable
CREATE TABLE IF NOT EXISTS "VenueEvent" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "courtIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "courtLabels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "capacity" INTEGER NOT NULL DEFAULT 20,
    "price" DECIMAL(10,2),
    "notes" TEXT DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'published',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VenueEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EventSignup" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT,
    "customerName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "bookingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventSignup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "VenueEvent_providerId_date_idx" ON "VenueEvent"("providerId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EventSignup_eventId_idx" ON "EventSignup"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EventSignup_eventId_email_key" ON "EventSignup"("eventId", "email");

-- AddForeignKey (guarded: Postgres has no ADD CONSTRAINT IF NOT EXISTS)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VenueEvent_providerId_fkey') THEN
    ALTER TABLE "VenueEvent" ADD CONSTRAINT "VenueEvent_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EventSignup_eventId_fkey') THEN
    ALTER TABLE "EventSignup" ADD CONSTRAINT "EventSignup_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "VenueEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

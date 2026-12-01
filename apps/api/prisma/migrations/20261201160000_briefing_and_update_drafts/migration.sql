-- The day of a workspace's last morning briefing, and the customer updates Harbour drafts by itself.
ALTER TABLE "OrganisationSettings" ADD COLUMN "lastBriefingOn" TEXT;

CREATE TYPE "UpdateDraftReason" AS ENUM ('STATUS_CHANGE', 'PREDICTED_LATE');
CREATE TYPE "UpdateDraftState" AS ENUM ('PENDING', 'SENT', 'DISMISSED');

CREATE TABLE "CustomerUpdateDraft" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "importJobId" TEXT NOT NULL,
    "reason" "UpdateDraftReason" NOT NULL,
    "state" "UpdateDraftState" NOT NULL DEFAULT 'PENDING',
    "body" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,

    CONSTRAINT "CustomerUpdateDraft_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CustomerUpdateDraft_importJobId_dedupeKey_key" ON "CustomerUpdateDraft"("importJobId", "dedupeKey");
CREATE INDEX "CustomerUpdateDraft_organisationId_state_idx" ON "CustomerUpdateDraft"("organisationId", "state");

ALTER TABLE "CustomerUpdateDraft" ADD CONSTRAINT "CustomerUpdateDraft_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CustomerUpdateDraft" ADD CONSTRAINT "CustomerUpdateDraft_importJobId_fkey" FOREIGN KEY ("importJobId") REFERENCES "ImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CustomerUpdateDraft" ADD CONSTRAINT "CustomerUpdateDraft_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

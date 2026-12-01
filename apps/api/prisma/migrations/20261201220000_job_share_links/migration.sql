-- A public link to follow one job, with no account.
CREATE TABLE "JobShareLink" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "importJobId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "allowIndexing" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "JobShareLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JobShareLink_importJobId_key" ON "JobShareLink"("importJobId");
CREATE UNIQUE INDEX "JobShareLink_token_key" ON "JobShareLink"("token");
CREATE INDEX "JobShareLink_organisationId_idx" ON "JobShareLink"("organisationId");

ALTER TABLE "JobShareLink" ADD CONSTRAINT "JobShareLink_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobShareLink" ADD CONSTRAINT "JobShareLink_importJobId_fkey" FOREIGN KEY ("importJobId") REFERENCES "ImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What the document reader proposed for a document. Staff confirm before anything is saved.
CREATE TYPE "DocumentReadingStatus" AS ENUM ('READ', 'UNREADABLE');

CREATE TABLE "DocumentReading" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "status" "DocumentReadingStatus" NOT NULL,
    "proposedType" "DocumentType",
    "fields" JSONB NOT NULL DEFAULT '[]',
    "readById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),

    CONSTRAINT "DocumentReading_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DocumentReading_documentId_key" ON "DocumentReading"("documentId");
CREATE INDEX "DocumentReading_organisationId_idx" ON "DocumentReading"("organisationId");

ALTER TABLE "DocumentReading" ADD CONSTRAINT "DocumentReading_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DocumentReading" ADD CONSTRAINT "DocumentReading_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DocumentReading" ADD CONSTRAINT "DocumentReading_readById_fkey" FOREIGN KEY ("readById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

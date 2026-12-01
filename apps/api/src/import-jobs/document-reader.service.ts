import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  VEHICLE_READING_FIELDS,
  tidyVin,
  type DocumentType,
  type ProposedField,
  type ReadingWarning,
} from '@vip/shared';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../integrations/storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { AiAssistService } from '../tenancy/ai-assist.service';
import {
  canRead,
  READER_SCHEMA,
  READER_SCHEMA_HINT,
  READER_SYSTEM,
  readingWarnings,
  toReading,
  type Reading,
} from './document-reader';
import type { ConfirmReadingDto } from './dto/document-reading.dto';

/** What the screen is told about one document's reading. */
export type ReadingView =
  | {
      /** The reader could not be asked. Nothing was read or stored. */
      status: 'UNAVAILABLE';
      reason: string;
    }
  | { status: 'UNREADABLE' }
  | {
      status: 'READ';
      proposedType: DocumentType;
      fields: ProposedField[];
      warnings: ReadingWarning[];
      appliedAt: Date | null;
    };

const WRONG_TYPE = 'Harbour can read PDF, JPEG, PNG and WebP files.';
const SWITCHED_OFF =
  'AI assistance is off for this workspace. An Admin can turn it on from the Workspace page.';
const CAP_REACHED =
  "This workspace has used this month's AI requests. Reading starts again next month.";

/**
 * Reads an uploaded document with the model and proposes its type and the
 * vehicle details in it. A reading is a proposal: nothing reaches the vehicle
 * or the document's type until staff confirm it.
 */
@Injectable()
export class DocumentReaderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly assist: AiAssistService,
    private readonly audit: AuditService,
  ) {}

  /** Reads a file that is not stored, to fill in a new job's form. */
  async preview(
    user: AuthUser,
    file: { buffer: Buffer; mimetype: string },
  ): Promise<ReadingView> {
    const asked = await this.ask(
      user.organisationId,
      file.buffer,
      file.mimetype,
    );
    if ('reason' in asked) return asked;
    return this.view(asked, readingWarnings(fieldsOf(asked), {}), null);
  }

  /** Reads a job's document and keeps the proposal. Reading again replaces it. */
  async read(
    user: AuthUser,
    jobId: string,
    documentId: string,
  ): Promise<ReadingView> {
    const document = await this.requireDocument(user, jobId, documentId);
    if (!canRead(document.mimeType)) {
      return { status: 'UNAVAILABLE', reason: WRONG_TYPE };
    }
    const bytes = await this.storage.read(
      document.storageKey,
      user.organisationId,
    );
    const asked = await this.ask(user.organisationId, bytes, document.mimeType);
    if ('reason' in asked) return asked;

    const data = {
      status: asked.status,
      proposedType: asked.status === 'READ' ? asked.proposedType : null,
      fields: fieldsOf(asked) as unknown as Prisma.InputJsonValue,
      readById: user.id,
      appliedAt: null,
      createdAt: new Date(),
    };
    await this.prisma.documentReading.upsert({
      where: { documentId },
      update: data,
      create: { ...data, documentId, organisationId: user.organisationId },
    });
    void this.audit.record(user, {
      action: 'DOCUMENT_READ',
      entityType: 'Document',
      entityId: documentId,
      // The field names only. The values stay in the reading.
      metadata: {
        importJobId: jobId,
        status: asked.status,
        fields: fieldsOf(asked).map((field) => field.key),
      },
    });
    return this.view(
      asked,
      await this.warnings(user, jobId, documentId, fieldsOf(asked)),
      null,
    );
  }

  /** The kept proposal for a document, or null when it has not been read. */
  async get(
    user: AuthUser,
    jobId: string,
    documentId: string,
  ): Promise<ReadingView | null> {
    await this.requireDocument(user, jobId, documentId);
    const reading = await this.prisma.documentReading.findUnique({
      where: { documentId },
    });
    if (!reading) return null;
    if (reading.status === 'UNREADABLE') return { status: 'UNREADABLE' };
    const fields = reading.fields as unknown as ProposedField[];
    return {
      status: 'READ',
      proposedType: reading.proposedType ?? 'OTHER',
      fields,
      warnings: await this.warnings(user, jobId, documentId, fields),
      appliedAt: reading.appliedAt,
    };
  }

  /**
   * Saves what staff confirmed: the document's type and the vehicle fields they
   * sent, which may differ from the proposal where they corrected it.
   */
  async confirm(
    user: AuthUser,
    jobId: string,
    documentId: string,
    dto: ConfirmReadingDto,
  ) {
    await this.requireDocument(user, jobId, documentId);
    const job = await this.prisma.importJob.findFirstOrThrow({
      where: { id: jobId, organisationId: user.organisationId },
      select: { vehicleId: true },
    });
    const vehicle: Prisma.VehicleUpdateInput = {};
    for (const key of VEHICLE_READING_FIELDS) {
      const value = dto.vehicle?.[key];
      if (value === undefined || value === '') continue;
      Object.assign(vehicle, {
        [key]:
          key === 'vin' && typeof value === 'string'
            ? tidyVin(value)
            : key === 'firstRegistrationDate'
              ? new Date(`${value}T00:00:00Z`)
              : value,
      });
    }
    const saved = Object.keys(vehicle);
    const cost = dto.cost;

    await this.prisma.$transaction(async (tx) => {
      // Only a reading that found something can be confirmed, and only once
      // per reading, so the same proposal is not saved twice by two people.
      const { count } = await tx.documentReading.updateMany({
        where: {
          documentId,
          organisationId: user.organisationId,
          status: 'READ',
          appliedAt: null,
        },
        data: { appliedAt: new Date() },
      });
      if (count === 0) {
        throw new ConflictException(
          'This reading was already confirmed, or the document has not been read. Read the document again to confirm new details.',
        );
      }
      if (dto.type) {
        await tx.document.update({
          where: { id: documentId },
          data: { type: dto.type },
        });
      }
      if (saved.length > 0) {
        await tx.vehicle.update({
          where: { id: job.vehicleId },
          data: vehicle,
        });
      }
      if (cost) {
        // The purchase price from the invoice, as a cost line staff can edit in Money.
        await tx.cost.create({
          data: {
            organisationId: user.organisationId,
            importJobId: jobId,
            category: 'OTHER',
            description: 'Vehicle purchase',
            amount: cost.amount,
            currency: (cost.currency ?? 'EUR').toUpperCase(),
            supplier: cost.supplier?.trim() || null,
          },
        });
      }
    });
    void this.audit.record(user, {
      action: 'DOCUMENT_READING_CONFIRMED',
      entityType: 'Document',
      entityId: documentId,
      // What was saved, by name. The amount is in the Money tab, not the log.
      metadata: {
        importJobId: jobId,
        type: dto.type ?? null,
        fields: saved,
        costAdded: Boolean(cost),
      },
    });
    return { type: dto.type ?? null, fields: saved, costAdded: Boolean(cost) };
  }

  /** Sends the file, and nothing else about the job, to the model. */
  private async ask(
    organisationId: string,
    bytes: Buffer,
    mimeType: string,
  ): Promise<Reading | { status: 'UNAVAILABLE'; reason: string }> {
    if (!canRead(mimeType)) {
      return { status: 'UNAVAILABLE', reason: WRONG_TYPE };
    }
    if (!(await this.assist.enabled(organisationId))) {
      return { status: 'UNAVAILABLE', reason: SWITCHED_OFF };
    }
    const answer = await this.assist.completeJson<Record<string, unknown>>(
      organisationId,
      {
        system: READER_SYSTEM,
        user: 'Read the attached document and report its type and the fields it shows.',
        schemaHint: READER_SCHEMA_HINT,
        schema: READER_SCHEMA,
        attachments: [{ mediaType: mimeType, data: bytes }],
        // Comes back only when the monthly cap stopped the request.
        logFallback: { capReached: true },
      },
    );
    if (answer.capReached === true) {
      return { status: 'UNAVAILABLE', reason: CAP_REACHED };
    }
    return toReading(answer);
  }

  private view(
    reading: Reading,
    warnings: ReadingWarning[],
    appliedAt: Date | null,
  ): ReadingView {
    if (reading.status === 'UNREADABLE') return { status: 'UNREADABLE' };
    return { ...reading, warnings, appliedAt };
  }

  /** Compares a proposed VIN with the vehicle's and with the job's other readings. */
  private async warnings(
    user: AuthUser,
    jobId: string,
    documentId: string,
    fields: ProposedField[],
  ): Promise<ReadingWarning[]> {
    const [job, others] = await Promise.all([
      this.prisma.importJob.findFirst({
        where: { id: jobId, organisationId: user.organisationId },
        select: { vehicle: { select: { vin: true } } },
      }),
      this.prisma.documentReading.findMany({
        where: {
          organisationId: user.organisationId,
          status: 'READ',
          documentId: { not: documentId },
          document: { importJobId: jobId },
        },
        select: { fields: true },
      }),
    ]);
    return readingWarnings(fields, {
      vehicleVin: job?.vehicle?.vin,
      otherVins: others.flatMap((other) =>
        (other.fields as unknown as ProposedField[])
          .filter((field) => field.key === 'vin')
          .map((field) => field.value),
      ),
    });
  }

  private async requireDocument(
    user: AuthUser,
    jobId: string,
    documentId: string,
  ) {
    const document = await this.prisma.document.findFirst({
      where: {
        id: documentId,
        importJobId: jobId,
        organisationId: user.organisationId,
      },
      select: { id: true, mimeType: true, storageKey: true },
    });
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }
}

const fieldsOf = (reading: Reading): ProposedField[] =>
  reading.status === 'READ' ? reading.fields : [];

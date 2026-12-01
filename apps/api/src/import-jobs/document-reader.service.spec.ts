/** The document reader with the model, the database and the files all faked. */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { DocumentReaderService } from './document-reader.service';

const user = { id: 'u1', organisationId: 'org1' } as never;

const V5C = {
  readable: true,
  documentType: 'V5C',
  fields: [
    { key: 'ukRegistration', value: 'KN19 XPL', source: 'A' },
    { key: 'vin', value: 'WBA8E9C50KK416532', source: 'E' },
    { key: 'make', value: 'BMW', source: 'D.1' },
    { key: 'year', value: '2019', source: 'B' },
  ],
};
const INVOICE = {
  readable: true,
  documentType: 'PURCHASE_INVOICE',
  fields: [
    { key: 'seller', value: 'Northgate Motors Ltd', source: 'Letterhead' },
    { key: 'price', value: '18450.00', source: 'Total' },
    { key: 'vin', value: 'WBA8E9C50KK416539', source: 'Vehicle details' },
  ],
};
const UNREADABLE = { readable: false, documentType: 'OTHER', fields: [] };

function make(options: {
  answer?: unknown;
  enabled?: boolean;
  mimeType?: string;
  document?: boolean;
  vehicleVin?: string | null;
  otherReadings?: Array<{ fields: unknown }>;
  confirmable?: number;
}) {
  const asked: Array<{ organisationId: string; input: any }> = [];
  const assist = {
    enabled: jest.fn().mockResolvedValue(options.enabled ?? true),
    completeJson: jest.fn((organisationId: string, input: any) => {
      asked.push({ organisationId, input });
      return Promise.resolve(options.answer ?? input.logFallback);
    }),
  };
  const tx = {
    documentReading: {
      updateMany: jest
        .fn()
        .mockResolvedValue({ count: options.confirmable ?? 1 }),
    },
    document: { update: jest.fn() },
    vehicle: { update: jest.fn() },
    cost: { create: jest.fn() },
  };
  const prisma = {
    document: {
      findFirst: jest.fn().mockResolvedValue(
        options.document === false
          ? null
          : {
              id: 'd1',
              mimeType: options.mimeType ?? 'application/pdf',
              storageKey: 'org1/jobs/j1/documents/d1.pdf',
            },
      ),
    },
    importJob: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ vehicle: { vin: options.vehicleVin ?? null } }),
      findFirstOrThrow: jest.fn().mockResolvedValue({ vehicleId: 'v1' }),
    },
    documentReading: {
      upsert: jest.fn(),
      findMany: jest.fn().mockResolvedValue(options.otherReadings ?? []),
      findUnique: jest.fn(),
    },
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
  };
  const storage = { read: jest.fn().mockResolvedValue(Buffer.from('%PDF')) };
  const audit = { record: jest.fn() };
  const service = new DocumentReaderService(
    prisma as never,
    storage as never,
    assist as never,
    audit as never,
  );
  return { service, prisma, tx, storage, assist, audit, asked };
}

describe('reading a document on a job', () => {
  it('proposes a V5C and its fields, keeps the proposal and changes no vehicle', async () => {
    const { service, prisma, tx, audit } = make({ answer: V5C });
    await expect(service.read(user, 'j1', 'd1')).resolves.toEqual({
      status: 'READ',
      proposedType: 'V5C',
      fields: V5C.fields,
      warnings: [],
      appliedAt: null,
    });
    expect(prisma.documentReading.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'd1' },
        create: expect.objectContaining({
          status: 'READ',
          proposedType: 'V5C',
          organisationId: 'org1',
          appliedAt: null,
        }),
      }),
    );
    expect(tx.vehicle.update).not.toHaveBeenCalled();
    expect(tx.document.update).not.toHaveBeenCalled();
    // The audit entry names the fields and holds none of their values.
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('KN19');
  });

  it('proposes an invoice, and flags a VIN that differs from the vehicle and the V5C', async () => {
    const { service } = make({
      answer: INVOICE,
      vehicleVin: 'WBA8E9C50KK416532',
      otherReadings: [{ fields: V5C.fields }],
    });
    const reading = await service.read(user, 'j1', 'd1');
    expect(reading).toMatchObject({
      status: 'READ',
      proposedType: 'PURCHASE_INVOICE',
      warnings: [
        {
          field: 'vin',
          message:
            'This differs from the VIN on the vehicle, WBA8E9C50KK416532.',
        },
      ],
    });
  });

  it('says so when the file cannot be read, and changes nothing', async () => {
    const { service, prisma, tx } = make({ answer: UNREADABLE });
    await expect(service.read(user, 'j1', 'd1')).resolves.toEqual({
      status: 'UNREADABLE',
    });
    expect(prisma.documentReading.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: 'UNREADABLE', fields: [] }),
      }),
    );
    expect(tx.vehicle.update).not.toHaveBeenCalled();
  });

  it('sends the file and nothing about the job, the customer or the money', async () => {
    const { service, asked } = make({ answer: V5C });
    await service.read(user, 'j1', 'd1');
    expect(asked).toHaveLength(1);
    expect(asked[0].organisationId).toBe('org1');
    expect(Object.keys(asked[0].input).sort()).toEqual([
      'attachments',
      'logFallback',
      'schema',
      'schemaHint',
      'system',
      'user',
    ]);
    expect(asked[0].input.user).toBe(
      'Read the attached document and report its type and the fields it shows.',
    );
    expect(asked[0].input.attachments).toEqual([
      { mediaType: 'application/pdf', data: Buffer.from('%PDF') },
    ]);
  });

  it('does not open the file or ask the model while AI assistance is off', async () => {
    const { service, assist, prisma } = make({ enabled: false });
    await expect(service.read(user, 'j1', 'd1')).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      reason: expect.stringContaining('AI assistance is off'),
    });
    expect(assist.completeJson).not.toHaveBeenCalled();
    expect(prisma.documentReading.upsert).not.toHaveBeenCalled();
  });

  it('says when the monthly cap stopped the reading, and stores nothing', async () => {
    // With no answer set, the fake returns the fallback, as the gate does at the cap.
    const { service, prisma } = make({});
    await expect(service.read(user, 'j1', 'd1')).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      reason: expect.stringContaining("this month's AI requests"),
    });
    expect(prisma.documentReading.upsert).not.toHaveBeenCalled();
  });

  it('does not send a Word file', async () => {
    const { service, storage, assist } = make({
      mimeType: 'application/msword',
    });
    await expect(service.read(user, 'j1', 'd1')).resolves.toMatchObject({
      status: 'UNAVAILABLE',
    });
    expect(storage.read).not.toHaveBeenCalled();
    expect(assist.completeJson).not.toHaveBeenCalled();
  });

  it("refuses another workspace's document", async () => {
    const { service, prisma } = make({ document: false });
    await expect(service.read(user, 'j1', 'd1')).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'd1', importJobId: 'j1', organisationId: 'org1' },
      }),
    );
  });
});

describe('confirming a reading', () => {
  it('saves the type and only the vehicle fields staff sent, tidying the VIN', async () => {
    const { service, tx, audit } = make({});
    await expect(
      service.confirm(user, 'j1', 'd1', {
        type: 'V5C',
        vehicle: {
          vin: 'wba8e9c50kk416532',
          make: 'BMW',
          year: 2019,
          colour: '',
        },
      }),
    ).resolves.toEqual({
      type: 'V5C',
      fields: ['vin', 'make', 'year'],
      costAdded: false,
    });
    expect(tx.document.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { type: 'V5C' },
    });
    expect(tx.vehicle.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { vin: 'WBA8E9C50KK416532', make: 'BMW', year: 2019 },
    });
    expect(audit.record).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        action: 'DOCUMENT_READING_CONFIRMED',
        metadata: {
          importJobId: 'j1',
          type: 'V5C',
          fields: ['vin', 'make', 'year'],
          costAdded: false,
        },
      }),
    );
  });

  it('saves the first registration date as a date', async () => {
    const { service, tx } = make({});
    await service.confirm(user, 'j1', 'd1', {
      vehicle: { firstRegistrationDate: '2019-03-01' },
    });
    expect(tx.vehicle.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { firstRegistrationDate: new Date('2019-03-01T00:00:00Z') },
    });
    expect(tx.cost.create).not.toHaveBeenCalled();
  });

  it('adds the price as a cost line only when staff confirm it, and keeps the amount out of the log', async () => {
    const { service, tx, audit } = make({});
    await expect(
      service.confirm(user, 'j1', 'd1', {
        type: 'PURCHASE_INVOICE',
        vehicle: {},
        cost: {
          amount: 18450.5,
          currency: 'gbp',
          supplier: ' Northgate Motors Ltd ',
        },
      }),
    ).resolves.toEqual({
      type: 'PURCHASE_INVOICE',
      fields: [],
      costAdded: true,
    });
    expect(tx.cost.create).toHaveBeenCalledWith({
      data: {
        organisationId: 'org1',
        importJobId: 'j1',
        category: 'OTHER',
        description: 'Vehicle purchase',
        amount: 18450.5,
        currency: 'GBP',
        supplier: 'Northgate Motors Ltd',
      },
    });
    expect(tx.vehicle.update).not.toHaveBeenCalled();
    expect(JSON.stringify(audit.record.mock.calls)).not.toMatch(
      /18450|Northgate/,
    );
  });

  it('refuses a reading that was already confirmed or never made', async () => {
    const { service, tx } = make({ confirmable: 0 });
    await expect(
      service.confirm(user, 'j1', 'd1', { vehicle: { make: 'BMW' } }),
    ).rejects.toThrow(ConflictException);
    expect(tx.vehicle.update).not.toHaveBeenCalled();
  });
});

describe('reading a file for a new job', () => {
  it('proposes the fields and stores nothing', async () => {
    const { service, prisma, storage } = make({ answer: V5C });
    await expect(
      service.preview(user, {
        buffer: Buffer.from('%PDF'),
        mimetype: 'application/pdf',
      }),
    ).resolves.toMatchObject({ status: 'READ', proposedType: 'V5C' });
    expect(prisma.documentReading.upsert).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
  });
});

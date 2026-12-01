import { vinCheckDigitMatches, vinProblem } from '@vip/shared';
import { canRead, readingWarnings, toReading } from './document-reader';

const field = (key: string, value: string, source = 'Box') => ({
  key,
  value,
  source,
});

describe('toReading', () => {
  it('keeps a V5C: its type and each field with where it came from', () => {
    expect(
      toReading({
        readable: true,
        documentType: 'V5C',
        fields: [
          field('ukRegistration', 'kn19 xpl', 'A Registration number'),
          field('vin', 'wba-8e9c50 kk416532', 'E VIN/Chassis/Frame No.'),
          field('make', 'BMW', 'D.1 Make'),
          field('year', '2019', 'B Date of first registration'),
          field('firstRegistrationDate', '2019-03-01', 'B'),
          field('mileage', '41,250', 'Not printed'),
        ],
      }),
    ).toEqual({
      status: 'READ',
      proposedType: 'V5C',
      fields: [
        field('ukRegistration', 'KN19 XPL', 'A Registration number'),
        field('vin', 'WBA8E9C50KK416532', 'E VIN/Chassis/Frame No.'),
        field('make', 'BMW', 'D.1 Make'),
        field('year', '2019', 'B Date of first registration'),
        field('firstRegistrationDate', '2019-03-01', 'B'),
        field('mileage', '41250', 'Not printed'),
      ],
    });
  });

  it('keeps an invoice: seller, price and currency', () => {
    const reading = toReading({
      readable: true,
      documentType: 'PURCHASE_INVOICE',
      fields: [
        field('seller', 'Northgate Motors Ltd', 'Letterhead'),
        field('price', '18,450.00', 'Total'),
        field('currency', 'gbp', 'Total'),
        field('documentDate', '2026-11-02', 'Invoice date'),
      ],
    });
    expect(reading).toMatchObject({
      status: 'READ',
      proposedType: 'PURCHASE_INVOICE',
    });
    expect(
      reading.status === 'READ' && reading.fields.map((f) => f.value),
    ).toEqual(['Northgate Motors Ltd', '18450.00', 'GBP', '2026-11-02']);
  });

  it('is unreadable when the model says so, sends nothing, or sends nonsense', () => {
    for (const answer of [
      { readable: false, documentType: 'OTHER', fields: [] },
      { readable: true, documentType: 'V5C', fields: [] },
      {},
      null,
      'a string',
      { readable: true, fields: 'none' },
    ]) {
      expect(toReading(answer)).toEqual({ status: 'UNREADABLE' });
    }
  });

  it('drops unknown fields, repeats and values of the wrong shape', () => {
    expect(
      toReading({
        readable: true,
        documentType: 'A_NEW_TYPE',
        fields: [
          field('keeperAddress', '1 High Street'),
          field('make', 'Toyota'),
          field('make', 'Honda'),
          field('year', 'nineteen'),
          field('price', 'about 5k'),
          field('documentDate', '02/11/2026'),
          field('colour', '   '),
          null,
        ],
      }),
    ).toEqual({
      status: 'READ',
      proposedType: 'OTHER',
      fields: [field('make', 'Toyota')],
    });
  });
});

describe('a VIN', () => {
  it('passes its check digit, and fails with one character changed', () => {
    expect(vinCheckDigitMatches('1M8GDM9AXKP042788')).toBe(true);
    expect(vinCheckDigitMatches('1M8GDM9AXKP042789')).toBe(false);
  });

  it('is flagged when a North American VIN fails its check digit', () => {
    expect(vinProblem('1M8GDM9AXKP042788')).toBeNull();
    expect(vinProblem('1M8GDM9AXKP042789')).toMatch(/check digit/);
  });

  it('is not held to a check digit where none is required', () => {
    // A European VIN: position 9 is not a check digit.
    expect(vinProblem('WBA8E9C50KK416532')).toBeNull();
  });

  it('is flagged for I, O or Q, and for the wrong length', () => {
    expect(vinProblem('WBA8E9C5OKK416532')).toMatch(/I, O or Q/);
    expect(vinProblem('ZZT231-0012345')).toMatch(/13 characters/);
  });
});

describe('readingWarnings', () => {
  const vin = [
    { key: 'vin' as const, value: 'WBA8E9C50KK416532', source: 'E' },
  ];

  it('says nothing when the VIN agrees with everything known', () => {
    expect(
      readingWarnings(vin, {
        vehicleVin: 'wba8e9c50kk416532',
        otherVins: ['WBA8E9C50KK416532'],
      }),
    ).toEqual([]);
  });

  it('flags a VIN that differs from the vehicle and from another document', () => {
    const warnings = readingWarnings(vin, {
      vehicleVin: 'WBA8E9C50KK416533',
      otherVins: ['WBA8E9C50KK416534'],
    });
    expect(warnings.map((warning) => warning.message)).toEqual([
      'This differs from the VIN on the vehicle, WBA8E9C50KK416533.',
      'Another document on this job shows a different VIN: WBA8E9C50KK416534.',
    ]);
  });

  it('has nothing to say without a VIN', () => {
    expect(readingWarnings([], { vehicleVin: 'X' })).toEqual([]);
  });
});

describe('canRead', () => {
  it('reads PDFs and common images, and not Word files or HEIC photos', () => {
    expect(canRead('application/pdf')).toBe(true);
    expect(canRead('image/jpeg')).toBe(true);
    expect(canRead('application/msword')).toBe(false);
    expect(canRead('image/heic')).toBe(false);
  });
});

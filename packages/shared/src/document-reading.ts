/**
 * What Harbour proposes after reading an uploaded document. A proposal changes
 * nothing: staff confirm or correct each field before it is saved.
 */

/** The fields a reading can propose for the vehicle. Staff can save these. */
export const VEHICLE_READING_FIELDS = [
  'vin',
  'ukRegistration',
  'make',
  'model',
  'variant',
  'colour',
  'year',
  'mileage',
  'fuelType',
  'engineSize',
  'bodyType',
  'firstRegistrationDate',
] as const;
export type VehicleReadingField = (typeof VEHICLE_READING_FIELDS)[number];

/**
 * Fields that are not on the vehicle. The price, its currency and the seller
 * can be saved together as a cost line on the job. The document's date is
 * shown for staff to read.
 */
export const REFERENCE_READING_FIELDS = [
  'documentDate',
  'seller',
  'price',
  'currency',
] as const;
export type ReferenceReadingField = (typeof REFERENCE_READING_FIELDS)[number];

export const READING_FIELDS = [
  ...VEHICLE_READING_FIELDS,
  ...REFERENCE_READING_FIELDS,
] as const;
export type ReadingField = (typeof READING_FIELDS)[number];

export const READING_FIELD_LABELS: Record<ReadingField, string> = {
  vin: 'VIN',
  ukRegistration: 'UK registration',
  make: 'Make',
  model: 'Model',
  variant: 'Variant',
  colour: 'Colour',
  year: 'Year',
  mileage: 'Mileage',
  fuelType: 'Fuel',
  engineSize: 'Engine size',
  bodyType: 'Body type',
  firstRegistrationDate: 'First registered (YYYY-MM-DD)',
  documentDate: 'Document date',
  seller: 'Seller',
  price: 'Price',
  currency: 'Currency',
};

export type ProposedField = {
  key: ReadingField;
  value: string;
  /** Where in the document the value was found, in the reader's words. */
  source: string;
};

export type ReadingWarning = {
  field: ReadingField;
  message: string;
};

export const READING_STATUSES = ['READ', 'UNREADABLE'] as const;
export type ReadingStatus = (typeof READING_STATUSES)[number];

const VIN_VALUES: Record<string, number> = {
  A: 1,
  B: 2,
  C: 3,
  D: 4,
  E: 5,
  F: 6,
  G: 7,
  H: 8,
  J: 1,
  K: 2,
  L: 3,
  M: 4,
  N: 5,
  P: 7,
  R: 9,
  S: 2,
  T: 3,
  U: 4,
  V: 5,
  W: 6,
  X: 7,
  Y: 8,
  Z: 9,
};
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

/** Letters and digits only, in capitals. */
export const tidyVin = (vin: string) =>
  vin.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Whether position 9 is the check digit the other 16 characters call for. */
export function vinCheckDigitMatches(vin: string): boolean {
  const tidy = tidyVin(vin);
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(tidy)) return false;
  const sum = [...tidy].reduce(
    (total, character, index) =>
      total +
      (/\d/.test(character) ? Number(character) : VIN_VALUES[character]) *
        VIN_WEIGHTS[index],
    0,
  );
  const expected = sum % 11 === 10 ? 'X' : String(sum % 11);
  return tidy[8] === expected;
}

/**
 * What looks wrong with a VIN, or null. A 17-character VIN never holds I, O or
 * Q. The check digit is required only on vehicles built for North America and
 * China, whose VINs start with 1 to 5 or L, so it is tested only for those.
 * A shorter value is reported as a possible chassis number, as on a Japanese
 * import, and not as an error.
 */
export function vinProblem(vin: string): string | null {
  const tidy = tidyVin(vin);
  if (!tidy) return null;
  if (tidy.length !== 17) {
    return `This has ${tidy.length} characters. A VIN has 17, so it may be a chassis number or a misread.`;
  }
  if (/[IOQ]/.test(tidy)) {
    return 'A VIN never contains the letters I, O or Q. Check it against the document.';
  }
  if (/^[1-5L]/.test(tidy) && !vinCheckDigitMatches(tidy)) {
    return 'The check digit does not match the rest of the VIN. One character is probably wrong.';
  }
  return null;
}

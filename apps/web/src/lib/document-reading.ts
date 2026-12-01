import {
  VEHICLE_READING_FIELDS,
  type DocumentType,
  type ProposedField,
  type ReadingField,
  type ReadingWarning,
  type VehicleLookupResult,
  type VehicleReadingField,
} from '@vip/shared';

/** What the API says about a document's reading. */
export type ReadingView =
  | { status: 'UNAVAILABLE'; reason: string }
  | { status: 'UNREADABLE' }
  | { status: 'READ'; proposedType: DocumentType; fields: ProposedField[]; warnings: ReadingWarning[]; appliedAt: string | null };

export type AiAssistView = { available: boolean; enabled: boolean; used: number; cap: number };

const isVehicleField = (key: ReadingField): key is VehicleReadingField => (VEHICLE_READING_FIELDS as readonly string[]).includes(key);

/** The proposed fields Harbour can save on the vehicle, and those it only shows. */
export function splitFields(fields: ProposedField[]) {
  return {
    vehicle: fields.filter((field): field is ProposedField & { key: VehicleReadingField } => isVehicleField(field.key)),
    reference: fields.filter((field) => !isVehicleField(field.key)),
  };
}

const NUMBERS: ReadonlySet<string> = new Set(['year', 'mileage']);

/**
 * The body that confirms a reading: only the ticked fields, with what staff
 * typed. A year or mileage that is not a whole number is left out, so a typo
 * cannot be saved as a number.
 */
export function confirmedVehicle(values: Partial<Record<VehicleReadingField, string>>, ticked: ReadonlySet<string>) {
  const vehicle: Partial<Record<VehicleReadingField, string | number>> = {};
  for (const key of VEHICLE_READING_FIELDS) {
    const value = values[key]?.trim();
    if (!value || !ticked.has(key)) continue;
    if (NUMBERS.has(key)) {
      if (/^\d+$/.test(value)) vehicle[key] = Number(value);
    } else {
      vehicle[key] = value;
    }
  }
  return vehicle;
}

/**
 * Several readings as one: for each detail, the first document that shows it
 * wins. Every different VIN found is kept, so a mismatch between two documents
 * can be shown before a job is made from them.
 */
export function mergeReadings(readings: ProposedField[][]): { fields: ProposedField[]; vins: string[] } {
  const fields: ProposedField[] = [];
  const vins: string[] = [];
  for (const field of readings.flat()) {
    if (field.key === 'vin' && !vins.includes(field.value)) vins.push(field.value);
    if (!fields.some((kept) => kept.key === field.key)) fields.push(field);
  }
  return { fields, vins };
}

/**
 * A reading as the vehicle a new job starts from, or null when the document
 * shows neither a UK registration nor a VIN. A vehicle with only a VIN or a
 * chassis number, as on a Japanese export certificate, has no registration yet.
 */
export function lookupFromReading(fields: ProposedField[]): VehicleLookupResult | null {
  const value = (key: ReadingField) => fields.find((field) => field.key === key)?.value ?? null;
  const registration = value('ukRegistration');
  if (!registration && !value('vin')) return null;
  const number = (key: ReadingField) => (/^\d+$/.test(value(key) ?? '') ? Number(value(key)) : null);
  return {
    registration: registration ?? '',
    vin: value('vin'),
    make: value('make'),
    model: value('model'),
    variant: value('variant'),
    year: number('year'),
    colour: value('colour'),
    fuelType: value('fuelType'),
    engineSize: value('engineSize'),
    bodyType: value('bodyType'),
    mileage: number('mileage'),
    countryOfRegistration: registration ? 'GB' : null,
    source: 'the uploaded documents',
  };
}

/** The price, currency and seller a reading found, as text for the cost line's inputs. */
export function costFromReading(fields: ProposedField[]): { amount: string; currency: string; supplier: string } | null {
  const value = (key: ReadingField) => fields.find((field) => field.key === key)?.value ?? '';
  if (!value('price')) return null;
  return { amount: value('price'), currency: value('currency'), supplier: value('seller') };
}

/**
 * The cost line to save, or null when the amount is not a number of 0 or more
 * with at most two decimal places. A currency that is not three letters is
 * left out, so the workspace's default applies.
 */
export function confirmedCost(cost: { amount: string; currency: string; supplier: string }) {
  const amount = cost.amount.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) return null;
  const currency = cost.currency.trim().toUpperCase();
  const supplier = cost.supplier.trim();
  return { amount: Number(amount), ...(/^[A-Z]{3}$/.test(currency) ? { currency } : {}), ...(supplier ? { supplier } : {}) };
}

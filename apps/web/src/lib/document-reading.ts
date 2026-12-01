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
 * A reading as the vehicle a new job starts from, or null when the document
 * shows no UK registration, which a new job needs.
 */
export function lookupFromReading(fields: ProposedField[]): VehicleLookupResult | null {
  const value = (key: ReadingField) => fields.find((field) => field.key === key)?.value ?? null;
  const registration = value('ukRegistration');
  if (!registration) return null;
  const number = (key: ReadingField) => (/^\d+$/.test(value(key) ?? '') ? Number(value(key)) : null);
  return {
    registration,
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
    countryOfRegistration: 'GB',
    source: 'the uploaded document',
  };
}

import { describe, expect, it } from 'vitest';
import { confirmedVehicle, lookupFromReading, splitFields } from './document-reading';

const field = (key: string, value: string) => ({ key, value, source: 'Box' }) as never;

describe('splitFields', () => {
  it('separates what can be saved on the vehicle from what is only shown', () => {
    const split = splitFields([field('vin', 'X'), field('seller', 'Northgate'), field('make', 'BMW'), field('price', '100')]);
    expect(split.vehicle.map((f) => f.key)).toEqual(['vin', 'make']);
    expect(split.reference.map((f) => f.key)).toEqual(['seller', 'price']);
  });
});

describe('confirmedVehicle', () => {
  it('sends only ticked fields, with the corrected text and whole numbers', () => {
    expect(
      confirmedVehicle(
        { vin: ' WBA8E9C50KK416532 ', make: 'BMW', colour: 'Blue', year: '2019', mileage: '41k' },
        new Set(['vin', 'colour', 'year', 'mileage']),
      ),
    ).toEqual({ vin: 'WBA8E9C50KK416532', colour: 'Blue', year: 2019 });
  });

  it('sends nothing when nothing is ticked', () => {
    expect(confirmedVehicle({ make: 'BMW' }, new Set())).toEqual({});
  });
});

describe('lookupFromReading', () => {
  it('builds the vehicle a new job starts from', () => {
    expect(lookupFromReading([field('ukRegistration', 'KN19 XPL'), field('make', 'BMW'), field('year', '2019'), field('seller', 'Northgate')])).toMatchObject({
      registration: 'KN19 XPL',
      make: 'BMW',
      year: 2019,
      vin: null,
      source: 'the uploaded document',
    });
  });

  it('is null without a UK registration', () => {
    expect(lookupFromReading([field('vin', 'WBA8E9C50KK416532')])).toBeNull();
  });
});

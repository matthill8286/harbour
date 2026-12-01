import { describe, expect, it } from 'vitest';
import { confirmedCost, confirmedVehicle, costFromReading, lookupFromReading, mergeReadings, splitFields } from './document-reading';

const field = (key: string, value: string) => ({ key, value, source: 'Box' }) as never;

describe('splitFields', () => {
  it('separates what can be saved on the vehicle from what is only shown', () => {
    const split = splitFields([
      field('vin', 'X'),
      field('seller', 'Northgate'),
      field('make', 'BMW'),
      field('price', '100'),
      field('firstRegistrationDate', '2019-03-01'),
    ]);
    expect(split.vehicle.map((f) => f.key)).toEqual(['vin', 'make', 'firstRegistrationDate']);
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
      countryOfRegistration: 'GB',
      source: 'the uploaded documents',
    });
  });

  it('starts a job from a VIN alone, with no registration or country', () => {
    expect(lookupFromReading([field('vin', 'ZZT231-0012345'), field('make', 'Toyota')])).toMatchObject({
      registration: '',
      vin: 'ZZT231-0012345',
      make: 'Toyota',
      countryOfRegistration: null,
    });
  });

  it('is null with neither a registration nor a VIN', () => {
    expect(lookupFromReading([field('make', 'BMW')])).toBeNull();
  });
});

describe('mergeReadings', () => {
  it('takes each detail from the first document that shows it', () => {
    const merged = mergeReadings([
      [field('ukRegistration', 'KN19 XPL'), field('vin', 'WBA8E9C50KK416532'), field('make', 'BMW')],
      [field('make', 'B.M.W.'), field('model', '320d'), field('vin', 'WBA8E9C50KK416532')],
    ]);
    expect(merged.fields.map((f) => [f.key, f.value])).toEqual([
      ['ukRegistration', 'KN19 XPL'],
      ['vin', 'WBA8E9C50KK416532'],
      ['make', 'BMW'],
      ['model', '320d'],
    ]);
    expect(merged.vins).toEqual(['WBA8E9C50KK416532']);
  });

  it('keeps every different VIN, so a mismatch can be shown', () => {
    expect(mergeReadings([[field('vin', 'A')], [field('vin', 'B')], [field('vin', 'A')]]).vins).toEqual(['A', 'B']);
    expect(mergeReadings([]).fields).toEqual([]);
  });
});

describe('the cost line from an invoice', () => {
  it('is offered only when the reading found a price', () => {
    expect(costFromReading([field('seller', 'Northgate')])).toBeNull();
    expect(costFromReading([field('price', '18450.00'), field('currency', 'GBP'), field('seller', 'Northgate')])).toEqual({
      amount: '18450.00',
      currency: 'GBP',
      supplier: 'Northgate',
    });
  });

  it('is saved as a number, with a three-letter currency and the seller', () => {
    expect(confirmedCost({ amount: ' 18,450.50 ', currency: 'gbp', supplier: ' Northgate ' })).toEqual({
      amount: 18450.5,
      currency: 'GBP',
      supplier: 'Northgate',
    });
    expect(confirmedCost({ amount: '100', currency: 'pounds', supplier: '' })).toEqual({ amount: 100 });
  });

  it('is not saved when the amount is not a plain amount', () => {
    for (const amount of ['', 'about 5k', '-5', '1.234']) {
      expect(confirmedCost({ amount, currency: 'GBP', supplier: '' })).toBeNull();
    }
  });
});

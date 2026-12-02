export const SIMULATED_GPS_PROVIDERS = ['generic', 'sim', 'demo'] as const;

/**
 * The provider of a demo car's tracker. Its car is moved on a timer so a demo's public tracking
 * link always looks live. The other simulated providers only move when someone asks.
 */
export const DEMO_GPS_PROVIDER = 'demo';

/** A tracker added without a provider is a real unit, so nothing is invented for it. */
export const DEFAULT_GPS_PROVIDER = 'flespi';

const SIMULATED = new Set<string>(SIMULATED_GPS_PROVIDERS);

/** Only a provider named as simulated is one. A missing provider is not. */
export function isSimulatedGpsProvider(provider?: string | null) {
  return SIMULATED.has((provider ?? '').trim().toLowerCase());
}

/**
 * What a workspace has chosen to show its customers in the portal, kept in
 * `OrganisationSettings.customerPortalSettings`. Everything is off until an
 * Admin turns it on.
 */
export type PortalSettings = { showPredictedDelivery?: boolean };

const read = (value: unknown): PortalSettings =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** Whether customers see the predicted delivery date. Off by default. */
export const portalShowsPrediction = (value: unknown): boolean =>
  read(value).showPredictedDelivery === true;

/** The settings with the predicted date switched on or off, keeping the rest. */
export const withPrediction = (
  value: unknown,
  show: boolean,
): PortalSettings => ({
  ...read(value),
  showPredictedDelivery: show,
});

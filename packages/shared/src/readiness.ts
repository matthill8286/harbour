/**
 * What a job needs before it moves into a route stage. Each stage lists the
 * document types and the details it requires. The check is plain rules, with
 * no model involved, so it gives the same answer every time.
 */
import {
  isTerminalStatus,
  type RouteWorkflow,
  type WorkflowStageDef,
} from './workflow';

/** The job and vehicle details a stage can require. */
export const READINESS_FIELDS = [
  'vin',
  'ukRegistration',
  'make',
  'model',
  'colour',
  'year',
  'registrationCountry',
  'expectedDeliveryDate',
] as const;
export type ReadinessField = (typeof READINESS_FIELDS)[number];

export const READINESS_FIELD_LABELS: Record<ReadinessField, string> = {
  vin: 'VIN',
  ukRegistration: 'UK registration',
  make: 'Make',
  model: 'Model',
  colour: 'Colour',
  year: 'Year',
  registrationCountry: 'Registration country',
  expectedDeliveryDate: 'Expected delivery date',
};

/** Kept here so the API and the web app name a document type the same way. */
export const READINESS_DOCUMENT_LABELS: Record<string, string> = {
  V5C: 'V5C',
  PURCHASE_INVOICE: 'Purchase invoice',
  TRANSPORT: 'Transport document',
  IMPORT: 'Import document',
  REGISTRATION: 'Registration document',
  CUSTOMS: 'Customs document',
  CUSTOMER: 'Customer document',
  INSPECTION: 'Inspection report',
  OTHER: 'Other document',
};

export type MissingItem = {
  kind: 'document' | 'field';
  key: string;
  label: string;
};

export type StageReadiness = {
  /** The stage the job moves into next, or null when it is in its last stage. */
  nextStage: { id: string; name: string } | null;
  ready: boolean;
  missing: MissingItem[];
  /** True when the job's next move takes it into the next stage. */
  atStageEnd: boolean;
};

/** What the check reads from a job. Nothing here is shown to a customer. */
export type ReadinessFacts = {
  status: string;
  documentTypes: readonly string[];
  values: Partial<Record<ReadinessField, unknown>>;
};

const present = (value: unknown) =>
  value !== null && value !== undefined && String(value).trim() !== '';

/** The stage after the one holding this status, or null. */
export function stageAfter(
  route: Pick<RouteWorkflow, 'stages'>,
  status: string,
): { current: WorkflowStageDef; next: WorkflowStageDef | null } | null {
  const at = route.stages.findIndex((stage) =>
    stage.statuses.some((item) => item.code === status),
  );
  if (at < 0) return null;
  return { current: route.stages[at], next: route.stages[at + 1] ?? null };
}

/**
 * Whether a job has what its next stage requires. A finished or cancelled job,
 * a job in its last stage, and a job whose status is not on the route are all
 * ready, because there is nothing ahead to check.
 */
export function stageReadiness(
  route: Pick<RouteWorkflow, 'stages'>,
  facts: ReadinessFacts,
): StageReadiness {
  const nothing: StageReadiness = {
    nextStage: null,
    ready: true,
    missing: [],
    atStageEnd: false,
  };
  if (isTerminalStatus(facts.status)) return nothing;
  const place = stageAfter(route, facts.status);
  if (!place?.next) return nothing;
  const { current, next } = place;
  const held = new Set(facts.documentTypes);
  const missing: MissingItem[] = [
    ...(next.requiredDocuments ?? [])
      .filter((type) => !held.has(type))
      .map((type) => ({
        kind: 'document' as const,
        key: type,
        label: READINESS_DOCUMENT_LABELS[type] ?? type,
      })),
    ...((next.requiredFields ?? []) as ReadinessField[])
      .filter((field) => !present(facts.values[field]))
      .map((field) => ({
        kind: 'field' as const,
        key: field,
        label: READINESS_FIELD_LABELS[field] ?? field,
      })),
  ];
  return {
    nextStage: { id: next.id, name: next.name },
    ready: missing.length === 0,
    missing,
    atStageEnd: current.statuses.at(-1)?.code === facts.status,
  };
}

/** One sentence for a list: "Needs a V5C and the VIN before Registration." */
export function readinessSummary(readiness: StageReadiness): string {
  if (!readiness.nextStage) return 'Nothing more is needed.';
  if (readiness.ready) return `Ready for ${readiness.nextStage.name}.`;
  const labels = readiness.missing.map((item) => item.label);
  const list =
    labels.length > 1
      ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
      : labels[0];
  return `Needs ${list} before ${readiness.nextStage.name}.`;
}

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Checkbox, Dialog, Select, Text, TextInput } from '@atomic-ui/ui-react';
import { DOCUMENT_TYPES, READING_FIELD_LABELS, type VehicleReadingField } from '@vip/shared';
import { api } from '../../lib/api';
import { formatCategory } from '../../lib/format';
import { confirmedVehicle, splitFields, type ReadingView } from '../../lib/document-reading';

const TYPE_OPTIONS = DOCUMENT_TYPES.map((value) => ({ value, label: formatCategory(value) }));
const failure = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');

/**
 * Reads one document with AI assistance and shows what it found. Nothing is
 * saved until staff press the save button, and only the ticked fields are.
 */
export function ReadDocumentDialog({ jobId, document, onClose }: { jobId: string; document: { id: string; name: string; type: string }; onClose: () => void }) {
  const queryClient = useQueryClient();
  const base = `/import-jobs/${jobId}/documents/${document.id}/reading`;
  const [type, setType] = useState(document.type);
  const [values, setValues] = useState<Partial<Record<VehicleReadingField, string>>>({});
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  const read = useMutation({
    mutationFn: () => api<ReadingView>(base, { method: 'POST' }),
    onSuccess: (reading) => {
      if (reading.status !== 'READ') return;
      const { vehicle } = splitFields(reading.fields);
      setType(reading.proposedType);
      setValues(Object.fromEntries(vehicle.map((field) => [field.key, field.value])));
      setTicked(new Set(vehicle.map((field) => field.key)));
    },
  });
  const save = useMutation({
    mutationFn: () => api(`${base}/confirm`, { method: 'POST', body: JSON.stringify({ type, vehicle: confirmedVehicle(values, ticked) }) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['job', jobId] });
      onClose();
    },
  });

  const reading = read.data;
  const split = reading?.status === 'READ' ? splitFields(reading.fields) : null;
  const toggle = (key: string, on: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  return (
    <Dialog open heading={`Read ${document.name}`} onClose={onClose}>
      <div className="job-dialog">
        {read.isIdle ? (
          <Text>
            Harbour sends this file to Anthropic's Claude to read it, and proposes the document type and the vehicle details it finds. Nothing is saved until
            you confirm.
          </Text>
        ) : null}
        {read.isPending ? <Text tone="muted">Reading the document. This can take up to a minute.</Text> : null}
        {read.isError ? (
          <Alert tone="danger" heading="The document was not read">
            {failure(read.error)}
          </Alert>
        ) : null}
        {reading?.status === 'UNAVAILABLE' ? (
          <Alert tone="warning" heading="Harbour cannot read this document">
            {reading.reason}
          </Alert>
        ) : null}
        {reading?.status === 'UNREADABLE' ? (
          <Alert tone="warning" heading="Nothing could be read from this document">
            It may not be a vehicle document, or the scan may be too faint. Nothing was changed.
          </Alert>
        ) : null}

        {reading?.status === 'READ' && split ? (
          <>
            <Text size="sm" tone="muted">
              Check each detail against the document. Only the ticked details are saved to the vehicle, and nothing is saved until you press Save.
            </Text>
            {reading.warnings.map((warning) => (
              <Alert key={warning.message} tone="warning" heading={`Check the ${READING_FIELD_LABELS[warning.field]}`}>
                {warning.message}
              </Alert>
            ))}
            <Select label="Document type" options={TYPE_OPTIONS} value={type} onChange={(e) => setType(e.detail.value)} />
            {split.vehicle.map((field) => (
              <div key={field.key} className="job-reading-field">
                <Checkbox
                  label={`Save ${READING_FIELD_LABELS[field.key]}`}
                  checked={ticked.has(field.key)}
                  onChange={(event) => toggle(field.key, Boolean(event.detail.value))}
                />
                <TextInput
                  label={READING_FIELD_LABELS[field.key]}
                  description={field.source ? `From: ${field.source}` : undefined}
                  value={values[field.key] ?? ''}
                  onChange={(e) => setValues((current) => ({ ...current, [field.key]: e.detail.value }))}
                />
              </div>
            ))}
            {split.reference.length > 0 ? (
              <div className="job-reading-reference">
                <Text size="sm" tone="muted">
                  Also found. These are shown for you to copy and are not saved.
                </Text>
                <dl>
                  {split.reference.map((field) => (
                    <div key={field.key}>
                      <dt>{READING_FIELD_LABELS[field.key]}</dt>
                      <dd>
                        {field.value}
                        {field.source ? <span className="job-reading-source">{` (${field.source})`}</span> : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}
          </>
        ) : null}

        {save.isError ? (
          <Alert tone="danger" heading="The details were not saved">
            {failure(save.error)}
          </Alert>
        ) : null}
        <div className="job-dialog-actions">
          <Button variant="secondary" onClick={onClose}>
            {reading?.status === 'READ' ? 'Cancel' : 'Close'}
          </Button>
          {read.isIdle || read.isPending || read.isError ? (
            <Button busy={read.isPending} busyLabel="Reading" onClick={() => read.mutate()}>
              {read.isError ? 'Try again' : 'Read document'}
            </Button>
          ) : null}
          {reading?.status === 'READ' ? (
            <Button busy={save.isPending} busyLabel="Saving" onClick={() => save.mutate()}>
              Save confirmed details
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

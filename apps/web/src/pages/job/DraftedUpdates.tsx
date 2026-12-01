import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Badge, Button, Card, Heading, Text, Textarea } from '@atomic-ui/ui-react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';

type Draft = { id: string; reason: 'STATUS_CHANGE' | 'PREDICTED_LATE'; body: string; source: string; createdAt: string };

const REASON: Record<Draft['reason'], string> = {
  STATUS_CHANGE: 'The job changed status',
  PREDICTED_LATE: 'The job is predicted to be late',
};
const failure = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');

/**
 * The customer updates Harbour drafted for this job by itself. Each waits here:
 * staff read it, change the wording if they wish, and send it or dismiss it.
 */
export function DraftedUpdates({ jobId }: { jobId: string }) {
  const queryClient = useQueryClient();
  const key = ['job', jobId, 'update-drafts'];
  const drafts = useQuery({ queryKey: key, queryFn: () => api<Draft[]>(`/import-jobs/${jobId}/update-drafts`) });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const settled = async () => {
    await queryClient.invalidateQueries({ queryKey: ['job', jobId] });
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const send = useMutation({
    mutationFn: (draft: Draft) =>
      api(`/import-jobs/${jobId}/update-drafts/${draft.id}/send`, {
        method: 'POST',
        body: JSON.stringify(edits[draft.id] !== undefined && edits[draft.id].trim() !== draft.body ? { body: edits[draft.id].trim() } : {}),
      }),
    onSuccess: settled,
  });
  const dismiss = useMutation({
    mutationFn: (draft: Draft) => api(`/import-jobs/${jobId}/update-drafts/${draft.id}/dismiss`, { method: 'POST' }),
    onSuccess: settled,
  });
  if (!drafts.data?.length) return null;

  return (
    <Card className="job-card">
      <div className="job-card-head">
        <Heading level={2} size="md">
          Drafted for the customer
        </Heading>
        <Badge tone="solid">{`${drafts.data.length} waiting`}</Badge>
      </div>
      <Text size="sm" tone="muted">
        Harbour drafted this from the details on the job. Nothing has been sent. Read it, change the wording if you wish, then send it or dismiss it.
      </Text>
      {drafts.data.map((draft) => {
        const text = edits[draft.id] ?? draft.body;
        return (
          <div key={draft.id} className="job-notes-drafted">
            <Textarea
              label={`${REASON[draft.reason]} · drafted ${formatDate(draft.createdAt)} ${draft.source === 'log' ? "from the job's details" : 'by AI'}`}
              rows={4}
              value={text}
              onChange={(e) => {
                const value = e.detail.value;
                setEdits((current) => ({ ...current, [draft.id]: value }));
              }}
            />
            <div className="job-notes-draft-row">
              <Button
                variant="secondary"
                busy={dismiss.isPending && dismiss.variables?.id === draft.id}
                busyLabel="Dismissing"
                onClick={() => dismiss.mutate(draft)}
              >
                Dismiss
              </Button>
              <Button disabled={!text.trim()} busy={send.isPending && send.variables?.id === draft.id} busyLabel="Sending" onClick={() => send.mutate(draft)}>
                Send to customer
              </Button>
            </div>
          </div>
        );
      })}
      {send.isError || dismiss.isError ? (
        <Alert tone="danger" heading={send.isError ? 'The update was not sent' : 'The draft was not dismissed'}>
          {failure(send.error ?? dismiss.error)}
        </Alert>
      ) : null}
    </Card>
  );
}

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, Heading, Switch, Text } from '@atomic-ui/ui-react';
import { api } from '../../lib/api';

type ShareLink = { url: string; allowIndexing: boolean; createdAt: string };
const failure = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');

/**
 * The job's public tracking link. Anyone with it can follow the vehicle with no
 * account, and see its journey, its status and its position to within about a
 * kilometre. Nothing on the page names the owner or the registration.
 */
export function ShareLinkCard({ jobId, editable }: { jobId: string; editable: boolean }) {
  const queryClient = useQueryClient();
  const key = ['job', jobId, 'share-link'];
  const link = useQuery({ queryKey: key, queryFn: () => api<{ link: ShareLink | null }>(`/import-jobs/${jobId}/share-link`) });
  const [copied, setCopied] = useState(false);
  const saved = (result: { link: ShareLink | null }) => queryClient.setQueryData(key, result);
  const create = useMutation({ mutationFn: () => api<{ link: ShareLink }>(`/import-jobs/${jobId}/share-link`, { method: 'POST' }), onSuccess: saved });
  const indexing = useMutation({
    mutationFn: (allowIndexing: boolean) =>
      api<{ link: ShareLink }>(`/import-jobs/${jobId}/share-link`, { method: 'PATCH', body: JSON.stringify({ allowIndexing }) }),
    onSuccess: saved,
  });
  const revoke = useMutation({ mutationFn: () => api<{ link: null }>(`/import-jobs/${jobId}/share-link`, { method: 'DELETE' }), onSuccess: saved });
  const current = link.data?.link ?? null;
  const error = create.error ?? indexing.error ?? revoke.error;

  return (
    <Card className="job-card">
      <Heading level={2} size="md">
        Public tracking link
      </Heading>
      <Text size="sm" tone="muted">
        Anyone with the link can follow this vehicle with no account. They see its make and model, its status and journey, and its position to within about a
        kilometre. They never see the owner, the registration, costs, notes or documents.
      </Text>
      {current ? (
        <>
          <code className="job-share-url">{current.url}</code>
          <div className="job-dialog-actions">
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(current.url).then(() => setCopied(true));
              }}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            {editable ? (
              <Button variant="danger" busy={revoke.isPending} busyLabel="Turning off" onClick={() => revoke.mutate()}>
                Turn off link
              </Button>
            ) : null}
          </div>
          {editable ? (
            <Switch
              label="Let search engines list this page"
              description="Off: search engines are asked not to list it, so only people with the link find it."
              checked={current.allowIndexing}
              onChange={(event) => indexing.mutate(event.detail.checked)}
            />
          ) : null}
        </>
      ) : editable ? (
        <div className="job-dialog-actions">
          <Button busy={create.isPending} busyLabel="Making the link" onClick={() => create.mutate()}>
            Make a public link
          </Button>
        </div>
      ) : (
        <Text size="sm">This job has no public link.</Text>
      )}
      {error ? (
        <Alert tone="danger" heading="The link was not changed">
          {failure(error)}
        </Alert>
      ) : null}
    </Card>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Badge, Button, Card, Heading, Text } from '@atomic-ui/ui-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';

type AiAssistView = {
  /** False when the server has no model provider. */
  available: boolean;
  enabled: boolean;
  used: number;
  cap: number;
};

const message = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');

/**
 * Whether Harbour may send job details to Anthropic's Claude to draft and read
 * for staff. It is off until an Admin turns it on.
 */
export function AiAssistSettings() {
  const queryClient = useQueryClient();
  const isAdmin = useAuth((state) => state.user?.role === 'ADMIN');
  const status = useQuery({ queryKey: ['ai-assist'], queryFn: () => api<AiAssistView>('/organisation/ai-assist') });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api<AiAssistView>('/organisation/ai-assist', { method: 'PATCH', body: JSON.stringify({ enabled }) }),
    onSuccess: (view) => queryClient.setQueryData(['ai-assist'], view),
  });
  const view = status.data;
  if (!view) return null;

  return (
    <Card className="account-card">
      <div className="account-card-head">
        <Heading level={2} size="md">
          AI assistance
        </Heading>
        <Badge tone={view.enabled && view.available ? 'solid' : 'neutral'}>{view.enabled ? 'On' : 'Off'}</Badge>
      </div>
      <Text size="sm" tone="muted">
        When this is on, Harbour sends the details of a job to Anthropic, the maker of Claude, to draft customer updates, write triage notes and suggest a
        route. Harbour's own records of costs, charges and internal notes are not sent. A document that staff ask Harbour to read is sent whole, including any
        names, addresses and prices printed on it. Staff check every draft and every detail before it is saved or sent. Anthropic is on the sub-processor list
        below.
      </Text>
      {view.available ? (
        <Text size="sm">
          {view.used} of {view.cap} AI requests used this month.
        </Text>
      ) : (
        <Text size="sm">AI assistance is not available on this server yet.</Text>
      )}
      {isAdmin ? (
        <div className="account-actions">
          <Button variant={view.enabled ? 'secondary' : 'primary'} busy={toggle.isPending} busyLabel="Saving" onClick={() => toggle.mutate(!view.enabled)}>
            {view.enabled ? 'Turn AI assistance off' : 'Turn AI assistance on'}
          </Button>
        </div>
      ) : (
        <Text size="sm" tone="muted">
          An Admin can turn this on or off.
        </Text>
      )}
      {toggle.isError ? (
        <Alert tone="danger" heading="The setting was not saved">
          {message(toggle.error)}
        </Alert>
      ) : null}
    </Card>
  );
}

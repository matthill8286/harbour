import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Badge, Card, Heading, Text } from '@atomic-ui/ui-react';
import type { CustomerStep, GeoPoint, MapConfig } from '@vip/shared';
import { api } from '../lib/api';
import { formatDateTime, relativeTime } from '../lib/format';
import { FALLBACK_MAP } from '../lib/tracking';
import { JourneyMap } from '../components/JourneyMap';
import { JourneySteps } from './portal/JourneySteps';
import './portal/Portal.css';

type Point = { latitude: number; longitude: number; recordedAt: string };
type PublicTrack = {
  brandName: string;
  vehicle: { make: string | null; model: string | null };
  statusLabel: string;
  journey: CustomerStep[];
  routeLabel: string;
  closed: boolean;
  tracking: { map: MapConfig; current: Point | null; trail: Point[]; plannedRoute: GeoPoint[]; live: boolean } | null;
  allowIndexing: boolean;
  trackedWithHarbour: boolean;
};

const point = (p: Point) => ({ ...p, accuracy: null, speed: null, heading: null });

/**
 * /track/:token, a page anyone with the link can open. It follows one vehicle
 * on its journey: the status, the steps and a map accurate to about a
 * kilometre. Nothing on it names the owner or the vehicle's registration.
 */
export function PublicTrackPage() {
  const { token = '' } = useParams();
  const track = useQuery({
    queryKey: ['public-track', token],
    queryFn: () => api<PublicTrack>(`/public/track/${encodeURIComponent(token)}`),
    refetchInterval: (query) => (query.state.data?.closed ? false : 30_000),
    retry: false,
  });
  const data = track.data;

  // Search engines are asked not to list the page unless the business chose otherwise.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = data?.allowIndexing ? 'index' : 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, [data?.allowIndexing]);

  if (track.isLoading) return <Text className="public-track">Loading the journey…</Text>;
  if (!data) {
    return (
      <div className="public-track">
        <Alert tone="warning" heading="This tracking link is not active">
          The business may have turned it off. Ask them for a new link.
        </Alert>
      </div>
    );
  }

  const name = [data.vehicle.make, data.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  const current = data.tracking?.current ?? null;
  return (
    <div className="public-track">
      <Text size="sm" tone="muted">
        {data.brandName}
      </Text>
      <Heading level={1} size="3xl">
        {name}
      </Heading>
      <div className="public-track-status">
        <Badge tone="solid">{data.statusLabel}</Badge>
        <Text size="sm" tone="muted">
          {data.routeLabel}
        </Text>
      </div>

      <Card className="portal-card">
        <Heading level={2} size="md">
          The journey
        </Heading>
        <JourneySteps steps={data.journey} marks />
      </Card>

      {data.tracking ? (
        <Card className="portal-card">
          <div className="portal-card-head">
            <Heading level={2} size="md">
              Where it is now
            </Heading>
            {data.tracking.live && current ? <Badge tone="solid">Live</Badge> : null}
          </div>
          {current ? (
            <div className="portal-map">
              <JourneyMap
                map={data.tracking.map ?? FALLBACK_MAP}
                trail={data.tracking.trail.map(point)}
                markers={[{ id: 'vehicle', latitude: current.latitude, longitude: current.longitude, label: name, sublabel: data.statusLabel }]}
                plannedRoutes={data.tracking.plannedRoute.length > 1 ? [data.tracking.plannedRoute] : []}
              />
            </div>
          ) : (
            <p className="portal-where-panel">The position will appear once the vehicle is on the road.</p>
          )}
          {current ? (
            <Text size="sm" tone="muted">
              {data.tracking.live
                ? `Shown to within about a kilometre, updated ${relativeTime(current.recordedAt)}.`
                : `Last known position, to within about a kilometre, recorded ${formatDateTime(current.recordedAt)}.`}
            </Text>
          ) : null}
        </Card>
      ) : (
        <Card className="portal-card">
          <Text>This journey is complete.</Text>
        </Card>
      )}

      {data.trackedWithHarbour ? (
        <Text size="sm" tone="muted" className="public-track-credit">
          Tracked with <a href="https://weareimpakt.com">Harbour</a>
        </Text>
      ) : null}
    </div>
  );
}

'use client';

import { deleteRoute, pauseDestination, resumeDestination, revokeApiKey } from '@/lib/actions';
import { ConfirmButton } from './confirm-button';

export function PauseResume({
  id,
  name,
  paused,
}: Readonly<{ id: string; name: string; paused: boolean }>) {
  // The keys give each question its own state, so an old error does not carry over.
  return paused ? (
    <ConfirmButton
      key="resume"
      label="Resume"
      accessibleLabel={`Resume ${name}`}
      title={`Resume ${name}?`}
      description={
        'Delivery starts again and the circuit is closed. Every pending delivery of ' +
        'this destination gets a new 72 hours before it expires.'
      }
      confirmLabel="Resume destination"
      action={() => resumeDestination(id)}
    />
  ) : (
    <ConfirmButton
      key="pause"
      label="Pause"
      accessibleLabel={`Pause ${name}`}
      title={`Pause ${name}?`}
      description={
        'No new attempt starts. Attempts already in progress finish. New events still ' +
        'create deliveries, which wait and do not expire while paused.'
      }
      confirmLabel="Pause destination"
      action={() => pauseDestination(id)}
    />
  );
}

export function DeleteRoute({
  id,
  source,
  destination,
}: Readonly<{ id: string; source: string; destination: string }>) {
  return (
    <ConfirmButton
      label="Delete"
      accessibleLabel={`Delete the route from ${source} to ${destination}`}
      title="Delete this route?"
      description={
        `New events from ${source} will no longer be delivered to ${destination}. ` +
        'Deliveries that already exist are not changed.'
      }
      confirmLabel="Delete route"
      action={() => deleteRoute(id)}
    />
  );
}

export function RevokeApiKey({
  id,
  name,
  prefix,
}: Readonly<{ id: string; name: string; prefix: string }>) {
  return (
    <ConfirmButton
      label="Revoke"
      // Names need not be unique, so the start of the key is said too.
      accessibleLabel={`Revoke the key ${name} (${prefix})`}
      title={`Revoke ${name}?`}
      description={
        `The key that starts with ${prefix} stops working at its next request. ` +
        'This cannot be undone.'
      }
      confirmLabel="Revoke key"
      action={() => revokeApiKey(id)}
    />
  );
}

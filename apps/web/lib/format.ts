import type { Destination } from '@hookline/shared/api';
import { visible } from './untrusted';

/**
 * Times are shown in UTC. The server renders them and does not know the browser's time
 * zone.
 */
export const formatTime = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;

/** A name looked up by ID, or the start of the ID if there is none. */
export function nameLookup(rows: readonly { id: string; name: string }[]) {
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return (id: string) => visible(names.get(id) ?? id.slice(0, 8));
}

export interface Health {
  label: string;
  tone: 'ok' | 'warning' | 'stopped';
}

/** A pause overrides every circuit state. */
export function destinationHealth({ circuit }: Pick<Destination, 'circuit'>): Health {
  if (circuit.pausedAt !== null) return { label: 'Paused', tone: 'stopped' };
  switch (circuit.state) {
    case 'open':
      return { label: 'Circuit open', tone: 'stopped' };
    case 'half_open':
      return { label: 'Probing', tone: 'warning' };
    case 'closed':
      return circuit.consecutiveFailures > 0
        ? { label: 'Failing', tone: 'warning' }
        : { label: 'Healthy', tone: 'ok' };
  }
}

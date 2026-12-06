/**
 * Fee collections of an Orca Whirlpool position (ADR-0008): the `collect`
 * events of {@link readPositionEvents}.
 */

import type { CollectReading, PositionReading } from '../../positions/index.js';
import type { SolanaHistoryPort } from './history-port.js';
import { readPositionEvents } from './read-position-events.js';

/**
 * Every fee collection of the position in `reading`, oldest first. Reads the
 * whole history, so it refuses what {@link readPositionEvents} refuses
 * (including a reposition, which changes the fees' accounting too).
 */
export async function readCollects(
  port: SolanaHistoryPort,
  reading: PositionReading,
): Promise<readonly CollectReading[]> {
  const events = await readPositionEvents(port, reading);
  return events
    .filter((e) => e.kind === 'collect')
    .map(({ source, signature, slot, unixTimeSeconds, amounts }) => ({
      source,
      signature,
      slot,
      unixTimeSeconds,
      amounts,
    }));
}

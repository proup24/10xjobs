import type { LocationsByArrangement } from '../types';
import { LOCATION_ARRANGEMENTS } from '../types';

/** True when at least one arrangement lists a location. */
export function hasLocation(locations: LocationsByArrangement): boolean {
  return LOCATION_ARRANGEMENTS.some(
    (arrangement) => (locations[arrangement]?.length ?? 0) > 0,
  );
}

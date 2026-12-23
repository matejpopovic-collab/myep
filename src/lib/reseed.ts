/* ============================================================================
   MOVE THE SAMPLE DATA TO TODAY
   ----------------------------------------------------------------------------
   One place for the re-seed that "Move to today" performs, so Account settings
   and the Staffing page's stale-seed empty state cannot drift apart. See
   src/data/clock.ts for why the seed is pinned and why moving it means
   discarding the records made in this browser.

   Ends in a HARD page load: SHIFT_DAYS is a module-level constant the seed was
   already shifted against, so a client-side route change shows the old dates.
   ========================================================================== */

import * as WOF from '@/lib/wof';
import * as ROLES from '@/lib/roles';
import * as NOTIFICATIONS from '@/lib/notifications';
import * as PU from '@/lib/portalusers';
import * as CLIENT_HISTORY from '@/lib/clienthistory';
import * as JOB_FILES from '@/lib/jobfiles';
import * as PREFS from '@/lib/prefs';
import { reanchor } from '@/data/clock';

function clearStores(): void {
  WOF.reset();
  ROLES.resetAll();
  NOTIFICATIONS.resetNotifications();
  PU.resetPortalUsers();
  CLIENT_HISTORY.resetClientHistory();
  JOB_FILES.resetJobFiles();
}

/** Re-seed around today, keeping display and notification preferences. */
export function moveSampleDataToToday(returnTo?: string): void {
  clearStores();
  reanchor();
  window.location.assign(returnTo ?? `${import.meta.env.BASE_URL || '/'}`);
}

/** The same, plus preferences: a fresh install. */
export function resetEverything(): void {
  clearStores();
  PREFS.reset();
  reanchor();
  window.location.assign(`${import.meta.env.BASE_URL || '/'}`);
}

/** Copy for the confirm dialog, shared so both entry points say the same thing. */
export const MOVE_TO_TODAY_MESSAGE =
  'The demo jobs move forward in whole weeks, so festivals stay on their Friday and race days stay on their Saturday. Everything you have changed in this browser is discarded in the process — the seed can move or your records can stay, not both. Your display and notification preferences are kept.';

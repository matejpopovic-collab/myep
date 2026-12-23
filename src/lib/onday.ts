/* ============================================================================
   EPROSTA — ON THE DAY
   ----------------------------------------------------------------------------
   Who is coming to work, who is on their way, who is here.

   Three stores hold a piece of that answer, and none of them may import the
   others the wrong way round:

     events    — the assignment: confirmed, on standby, a no-show; on their way
     checkins  — the clock: in, out, and what goes to approval
     portal    — applications, which an accept or a reject settles

   The acts below touch more than one, so they live here and every screen calls
   them. Nothing new is stored: the board is derived from those three.

   A CHECK-OUT IS WHAT REACHES APPROVAL
   ------------------------------------
   Checking somebody in creates the row; checking them out completes it and puts
   it in the same approval queue as every other timesheet. Nobody is paid from
   this screen. A no-show goes to the same queue, because it costs the worker's
   rating and somebody should look before it does.
   ========================================================================== */

import { employee as employeeById } from '@/data/db';
import type {
  Assignment, CheckIn, ConfirmationState, Employee, EpEvent, Shift, Split,
} from '@/data/types';
import * as CHECKINS from './checkins';
import * as EV from './events';
import * as PORTAL from './portal';
import { isOn } from './coverage';
import { countLabel } from './format';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** How long before the start somebody can be checked in. */
export const EARLY_IN_H = 4;
/** How long after the end the clock still works; after that it is a timesheet correction. */
export const LATE_OUT_H = 12;

const stamp = (d: Date): string => `${EV.local(d)}:00`;

/** The role group's own window where it has one, else the shift's. */
function windowOf(sh: Shift, sp: Split): { start: string; end: string } {
  if (!sp.start && !sp.end) return { start: sh.start, end: sh.end };
  const day = sh.start.slice(0, 10);
  const at = (t: string | undefined, fallback: string): string =>
    !t ? fallback : t.includes('T') ? t : `${day}T${t.length === 5 ? `${t}:00` : t}`;
  const start = at(sp.start, sh.start);
  let end = at(sp.end, sh.end);
  // A window that crosses midnight ends the next day.
  if (new Date(end) <= new Date(start)) end = stamp(new Date(+new Date(end) + 24 * HOUR));
  return { start, end };
}

/* ------------------------------------------------------------------ board */

export type Presence = 'expected' | 'late' | 'in' | 'out' | 'no-show' | 'off';

export interface BoardRow {
  key: string;
  emp: Employee;
  shift: Shift;
  split: Split;
  a: Assignment;
  start: string;
  end: string;
  clock: CheckIn | null;
  presence: Presence;
  /** Minutes past the start with no check-in. Zero unless `late`. */
  lateBy: number;
  /** Whether the clock buttons mean anything at this moment. */
  canClock: boolean;
}

function presenceOf(a: Assignment, clock: CheckIn | null, start: string, now: Date): Presence {
  if (a.confirmation === 'no-show' || (clock && !clock.actualIn)) return 'no-show';
  if (clock?.actualIn) return clock.actualOut || !CHECKINS.stillOnSite(clock) ? 'out' : 'in';
  // Hours settled before anybody was checked in here: they came, whatever the clock says.
  if (a.checkIn === 'approved') return 'out';
  if (!isOn(a) || a.confirmation === 'standby') return 'off';
  return now > new Date(start) ? 'late' : 'expected';
}

/** Everybody on, or held for, one day of an event. Cancelled and declined are left out. */
export function board(ev: EpEvent, day: string, now: Date = new Date()): BoardRow[] {
  const rows: BoardRow[] = [];
  ev.shifts
    .filter((sh) => sh.start.slice(0, 10) === day)
    .forEach((sh) =>
      sh.splits.forEach((sp) =>
        sp.assignments.forEach((a) => {
          const emp = employeeById(a.employeeId);
          if (!emp || !(isOn(a) || a.confirmation === 'no-show')) return;
          const { start, end } = windowOf(sh, sp);
          const clock = CHECKINS.clockFor(ev.id, sh.id, emp.id);
          const presence = presenceOf(a, clock, start, now);
          rows.push({
            key: `${sp.id}:${emp.id}`,
            emp, shift: sh, split: sp, a, start, end, clock, presence,
            lateBy: presence === 'late' ? Math.floor((+now - +new Date(start)) / MIN) : 0,
            canClock:
              +now >= +new Date(start) - EARLY_IN_H * HOUR && +now <= +new Date(end) + LATE_OUT_H * HOUR,
          });
        }),
      ),
    );
  return rows.sort((x, y) => +new Date(x.start) - +new Date(y.start) || x.emp.name.localeCompare(y.emp.name));
}

/** The days this event runs, and the one the board should open on: today, else the next, else the last. */
export function days(ev: EpEvent, now: Date = new Date()): { all: string[]; open: string } {
  const all = [...new Set(ev.shifts.map((s) => s.start.slice(0, 10)))].sort();
  // A night shift that started yesterday and is still running is today's work.
  const running = ev.shifts.find((s) => new Date(s.start) <= now && now <= new Date(s.end));
  const today = EV.local(now).slice(0, 10);
  const open =
    (all.includes(today) ? today : running?.start.slice(0, 10)) ||
    all.find((d) => d >= today) ||
    all[all.length - 1] ||
    '';
  return { all, open };
}

export interface Totals {
  expected: number;
  unconfirmed: number;
  onRoute: number;
  late: number;
  in: number;
  out: number;
  noShow: number;
  standby: number;
}

export function totals(rows: BoardRow[]): Totals {
  const n = (f: (r: BoardRow) => boolean) => rows.filter(f).length;
  return {
    expected: n((r) => r.a.confirmation === 'confirmed' || r.a.confirmation === 'no-show'),
    unconfirmed: n((r) => r.a.confirmation === 'awaiting'),
    onRoute: n((r) => r.a.onRoute === 'yes' && (r.presence === 'expected' || r.presence === 'late')),
    late: n((r) => r.presence === 'late' && r.a.confirmation === 'confirmed'),
    in: n((r) => r.presence === 'in'),
    out: n((r) => r.presence === 'out'),
    noShow: n((r) => r.presence === 'no-show'),
    standby: n((r) => r.a.confirmation === 'standby'),
  };
}

/** Confirmed, not here, and not known to be on their way — who a reminder is for. */
export const needsReminder = (r: BoardRow): boolean =>
  r.a.confirmation === 'confirmed' &&
  r.a.onRoute !== 'yes' &&
  (r.presence === 'expected' || r.presence === 'late');

/* ------------------------------------------------------------------- acts */

/**
 * Capture what an act is about to change for these people. The result undoes it.
 *
 * Scoped to the people, not the event. A row of check-ins leaves a row of Undo
 * buttons on screen, and taking back the first must not take back the rest.
 */
export function snapshot(eventId: string, employeeIds: string[]): () => void {
  const places = EV.placesOf(eventId, employeeIds);
  const clocks = CHECKINS.clocksOf(eventId, employeeIds);
  const apps = PORTAL.applications().filter(
    (a) => a.eventId === eventId && employeeIds.includes(a.employeeId),
  );
  return () => {
    EV.restorePlaces(eventId, employeeIds, places);
    CHECKINS.restoreClocks(eventId, employeeIds, clocks);
    PORTAL.restoreApplications(eventId, employeeIds, apps);
  };
}

const clockId = (r: Pick<BoardRow, 'split' | 'emp'>): string => `cl-${r.split.id}-${r.emp.id}`;

const baseRow = (ev: EpEvent, r: BoardRow): CheckIn => ({
  id: clockId(r),
  employeeId: r.emp.id,
  eventId: ev.id,
  shiftId: r.shift.id,
  role: r.split.role,
  scheduledIn: r.start,
  scheduledOut: r.end,
  actualIn: null,
  actualOut: null,
  flag: null,
});

/** Check somebody in. Standing on site is also a confirmation. */
export function checkIn(ev: EpEvent, r: BoardRow, at: Date = new Date()): boolean {
  if (r.clock?.actualIn || !r.canClock) return false;
  if (!CHECKINS.saveClock({ ...baseRow(ev, r), actualIn: stamp(at) })) return false;
  if (r.a.confirmation !== 'confirmed') EV.setStateOn(ev.id, [r.split.id], [r.emp.id], 'confirmed');
  return true;
}

/** What an approver should look at, in the words the queue already uses. */
function flagFor(c: CheckIn): string | null {
  const mins = (a: string, b: string) => Math.round((+new Date(a) - +new Date(b)) / MIN);
  const late = mins(c.actualIn!, c.scheduledIn);
  const out = mins(c.actualOut!, c.scheduledOut);
  if (late >= 10) return `Late in by ${late} min`;
  if (out >= 30) return `Overtime ${Math.floor(out / 60)}h ${String(out % 60).padStart(2, '0')}m`;
  if (out <= -10) return `Left ${countLabel(-out, 'minute')} early`;
  return null;
}

/** Check somebody out, which sends the hours for approval. */
export function checkOut(ev: EpEvent, r: BoardRow, at: Date = new Date()): boolean {
  if (r.presence !== 'in' || !r.clock) return false;
  const done: CheckIn = { ...r.clock, actualOut: stamp(at) };
  if (!CHECKINS.saveClock({ ...done, flag: flagFor(done) })) return false;
  EV.setCheckInState(ev.id, r.split.id, r.emp.id, 'pending');
  return true;
}

export interface StatusChange {
  splitIds: string[];
  employeeIds: string[];
  state: ConfirmationState;
  reason?: string;
}

/** Why this person cannot be moved to this state on this shift, or null. */
function refusal(ev: EpEvent, sh: Shift, sp: Split, empId: string, state: ConfirmationState, now: Date): string | null {
  const clock = CHECKINS.clockFor(ev.id, sh.id, empId);
  if (clock?.actualIn && state !== 'confirmed') return 'already checked in';
  const a = sp.assignments.find((x) => x.employeeId === empId);
  if (a?.checkIn === 'approved' || (clock && CHECKINS.decisionFor(clock.id))) return 'hours already settled';
  if (state === 'no-show' && now < new Date(windowOf(sh, sp).start)) return 'the shift has not started';
  return null;
}

/**
 * Change where people stand, on exactly the role groups named.
 *
 * Refused person by person with the reason, like `EV.assign`, rather than as a
 * silent zero.
 */
export function setStatus(
  ev: EpEvent,
  change: StatusChange,
  now: Date = new Date(),
): { changed: number; refused: { employeeId: string; reason: string }[] } {
  const refused: { employeeId: string; reason: string }[] = [];
  let changed = 0;
  ev.shifts.forEach((sh) =>
    sh.splits.forEach((sp) => {
      if (!change.splitIds.includes(sp.id)) return;
      sp.assignments
        .filter((a) => change.employeeIds.includes(a.employeeId))
        .forEach((a) => {
          const why = refusal(ev, sh, sp, a.employeeId, change.state, now);
          if (why) {
            refused.push({ employeeId: a.employeeId, reason: why });
            return;
          }
          const emp = employeeById(a.employeeId);
          if (!emp) return;
          const { start, end } = windowOf(sh, sp);
          const id = clockId({ split: sp, emp });
          if (change.state === 'no-show') {
            CHECKINS.saveClock({
              id, employeeId: emp.id, eventId: ev.id, shiftId: sh.id, role: sp.role,
              scheduledIn: start, scheduledOut: end, actualIn: null, actualOut: null,
              flag: 'No show — marked on the day',
            });
          } else if (a.confirmation === 'no-show') {
            CHECKINS.dropClock(id);
          }
          changed += EV.setStateOn(ev.id, [sp.id], [emp.id], change.state, change.reason);
        });
    }),
  );
  return { changed, refused };
}

/* ------------------------------------------------------------ applicants */

export interface AcceptResult {
  /** Shift assignments made. */
  shifts: number;
  /** Applicants who could not be placed on anything, with why. They stay applicants. */
  refused: { name: string; reason: string }[];
}

/**
 * Put applicants on the role they asked for, across the whole run.
 *
 * Somebody who cannot be placed — on leave, or the job is not released yet —
 * stays an applicant. Clearing them regardless is how an application used to
 * vanish with nobody on the shift to show for it.
 */
export function acceptApplicants(ev: EpEvent, picks: { employeeId: string; role: string }[]): AcceptResult {
  const out: AcceptResult = { shifts: 0, refused: [] };
  const lock = EV.assignLock(ev.id);
  picks.forEach(({ employeeId, role }) => {
    const name = employeeById(employeeId)?.name || 'Worker';
    if (lock) {
      out.refused.push({ name, reason: lock });
      return;
    }
    const r = EV.assignRole(ev.id, role, [employeeId]);
    if (!r.assigned && r.refused.length) {
      out.refused.push({ name, reason: r.refused[0].reason });
      return;
    }
    out.shifts += r.assigned;
    PORTAL.acceptApplication(ev.id, employeeId, role);
  });
  return out;
}

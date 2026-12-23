/* ============================================================================
   EPROSTA — verification harness for applicants, statuses and the day itself
   ----------------------------------------------------------------------------
     1. AN APPLICANT CAN BE TURNED DOWN, is told, and is not re-offered the role.
     2. ACCEPTING IS HONEST. Somebody who cannot be placed stays an applicant.
     3. ONLY CONFIRMED COUNTS AS FILLED, whatever the other statuses.
     4. A CHECK-OUT REACHES APPROVAL, and somebody still on site does not.
     5. A NO-SHOW is only possible once the shift has started, and only reaches
        the worker's record when it is approved.
     6. EVERY ACT CAN BE UNDONE, and everything survives a reload.

   Run:  node onday-tests.mjs
   ========================================================================== */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

/* --------------------------------------------------------- localStorage --- */
/* Kept across "reloads" on purpose — that is what makes them reloads.        */

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

/* ---------------------------------------------------------------- bundle --- */

const work = mkdtempSync(join(tmpdir(), 'eprosta-onday-'));
const p = (rel) => join(ROOT, rel).replace(/\\/g, '/');

let generation = 0;

/** Bundle and import a fresh copy of the modules — i.e. reload the tab. */
async function boot() {
  generation += 1;
  const entry = join(work, `entry-${generation}.ts`);
  const out = join(work, `bundle-${generation}.mjs`);
  writeFileSync(
    entry,
    `export * as DB from '${p('src/data/db')}';\n` +
      `export * as CLOCK from '${p('src/data/clock')}';\n` +
      `export * as COV from '${p('src/lib/coverage')}';\n` +
      `export * as EV from '${p('src/lib/events')}';\n` +
      `export * as CI from '${p('src/lib/checkins')}';\n` +
      `export * as NT from '${p('src/lib/notifications')}';\n` +
      `export * as W from '${p('src/lib/wof')}';\n` +
      `export * as P from '${p('src/lib/portal')}';\n` +
      `export * as OD from '${p('src/lib/onday')}';\n` +
      `export * as AV from '${p('src/lib/availability')}';\n`,
  );
  try {
    execFileSync(
      'npx',
      ['--yes', 'esbuild', entry, '--bundle', '--format=esm', `--outfile=${out}`,
        `--alias:@=${join(ROOT, 'src')}`, '--log-level=error'],
      { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] },
    );
  } catch {
    console.error('\nCould not bundle. esbuild is fetched via npx and needs network on first run.\n');
    process.exit(2);
  }
  return import(pathToFileURL(out).href);
}

/* ------------------------------------------------------------------ tiny --- */

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass++;
    console.log(`  ok    ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ''}`);
  }
};
const group = (t) => console.log(`\n${t}`);

const DAY = 86400000;

let { DB, EV, W, P, OD, CI, COV } = await boot();

/* An event running right now: started two hours ago, six to go, and a day after. */
const HOUR = 3_600_000;
const at = (h) => EV.local(new Date(Date.now() + h * HOUR));
const free = () => DB.EMPLOYEES.filter((e) => e.status !== 'flagged').map((e) => e.id);
const EVID = EV.createEvent({
  name: 'ONDAY', clientId: DB.CLIENTS[0].id, office: 'Head Office',
  start: at(-2), end: at(30), allDay: false, requiresAccreditation: false,
}).event.id;
const live = () => DB.event(EVID);
const addDay = (label, from, to) => {
  const s = EV.addShift(EVID, { label, start: at(from), end: at(to) }).shift;
  EV.addSplit(EVID, s.id, { role: 'Event Steward', required: 3, pickupTime: '', office: 'Head Office', uniform: 'White shirt', travel: 'Own transport', tags: [] });
  return s.id;
};
const D1 = addDay('Today', -2, 4);
const D2 = addDay('Tomorrow', 24, 30);
const sh = (id) => live().shifts.find((s) => s.id === id);
const sp = (id) => sh(id).splits[0];
const find = (id, who) => sp(id).assignments.find((a) => a.employeeId === who);
const people = free().filter((id) => {
  const r = EV.assignRole(EVID, 'Event Steward', [id]);
  EV.unassignRole(EVID, 'Event Steward', [id]);
  return r.assigned === 2;
});
const [a1, a2, a3, a4, a5] = people;
ok('enough free workers to test with', people.length >= 5, String(people.length));

const applyAs = (who) => {
  const rows = [D1, D2].map((d, i) => ({
    id: `t-${who}-${i}`, groupId: `t-${who}`, employeeId: who, eventId: EVID, shiftId: d, splitId: sp(d).id,
    role: 'Event Steward', start: sh(d).start, end: sh(d).end, note: '', appliedAt: new Date().toISOString(), status: 'applied',
  }));
  P.restoreApplications(EVID, [who], rows);
};
const apps = (who) => P.applications().filter((a) => a.eventId === EVID && a.employeeId === who);

group('1. An applicant can be turned down');
applyAs(a1);
let undo = OD.snapshot(EVID, [a1]);
ok('every day of it goes', P.rejectApplication(EVID, a1, 'Event Steward', ' Full ') === 2);
ok('  · kept, so the worker is told', apps(a1).length === 2 && apps(a1).every((a) => a.status === 'rejected'));
ok('  · with the reason', apps(a1)[0].rejectReason === 'Full');
ok('  · and nobody was put on the shift', sp(D1).assignments.length === 0);
ok('rejecting twice does nothing', P.rejectApplication(EVID, a1, 'Event Steward') === 0);
undo();
ok('undo brings the application back', apps(a1).length === 2 && apps(a1).every((a) => a.status === 'applied'));

group('2. Accepting is honest');
undo = OD.snapshot(EVID, [a1]);
let r = OD.acceptApplicants(live(), [{ employeeId: a1, role: 'Event Steward' }]);
ok('placed on every day', r.shifts === 2 && !!find(D1, a1) && !!find(D2, a1));
ok('  · invited, not confirmed for them', find(D1, a1).confirmation === 'awaiting');
ok('  · and no longer an applicant', apps(a1).length === 0);
undo();
ok('undo restores both halves', !find(D1, a1) && apps(a1).length === 2);
{
  EV.registerAssignGuard(() => 'Not released yet');
  r = OD.acceptApplicants(live(), [{ employeeId: a1, role: 'Event Steward' }]);
  ok('a locked job places nobody', r.shifts === 0 && r.refused[0]?.reason === 'Not released yet');
  ok('  · and the application is still there', apps(a1).length === 2);
  EV.registerAssignGuard((id) => W.allocationBlock(W.byEvent(id)));
}

group('3. Only confirmed counts as filled');
EV.assignRole(EVID, 'Event Steward', [a1, a2, a3, a4]);
const set = (state, who, ids = [sp(D1).id], reason = '') =>
  OD.setStatus(live(), { splitIds: ids, employeeIds: [].concat(who), state, reason });
set('confirmed', [a1, a2, a3]);
ok('three confirmed fill three', COV.splitCoverage(sp(D1)).gap === 0);
ok('  · on that shift only', COV.splitCoverage(sp(D2)).filled === 0);
set('standby', a4);
ok('standby fills nothing', COV.splitCoverage(sp(D1)).filled === 3 && COV.isOn(find(D1, a4)));
set('cancelled', a3, undefined, 'Overstaffed');
ok('cancelled by us opens the place again', COV.splitCoverage(sp(D1)).gap === 1);
ok('  · is not a decline', !find(D1, a3).declinedFrom && find(D1, a3).declineReason === 'Overstaffed');
ok('  · and they cannot answer it back on', EV.respond(EVID, sp(D1).id, a3, 'confirmed') === null);
EV.respond(EVID, sp(D1).id, a2, 'declined');
ok('dropping out after confirming is remembered as that', find(D1, a2).declinedFrom === 'confirmed');
({ DB, EV, W, P, OD, CI, COV } = await boot());
ok('all of it survives a reload',
  find(D1, a4).confirmation === 'standby' && find(D1, a3).confirmation === 'cancelled' &&
    find(D1, a3).declineReason === 'Overstaffed');
EV.assign(EVID, sp(D1).id, [a3]);
ok('somebody we cancelled can be asked again', find(D1, a3).confirmation === 'awaiting' && !find(D1, a3).declineReason);

group('4. Check in, check out, approve');
const row = (who, d = D1) => OD.board(live(), sh(d).start.slice(0, 10)).find((x) => x.emp.id === who && x.shift.id === d);
ok('somebody confirmed and not here is late', row(a1).presence === 'late' && row(a1).lateBy >= 119);
const before = CI.pendingCount(EVID);
undo = OD.snapshot(EVID, [a1]);
ok('checks in', OD.checkIn(live(), row(a1)) && row(a1).presence === 'in');
ok('  · and is not waiting for approval while on site', CI.pendingCount(EVID) === before);
ok('  · cannot be checked in twice', OD.checkIn(live(), row(a1)) === false);
ok('  · nor marked a no-show', set('no-show', a1).refused[0]?.reason === 'already checked in');
undo();
ok('undo takes the check-in back', row(a1).presence === 'late');
OD.checkIn(live(), row(a1));
({ DB, EV, W, P, OD, CI, COV } = await boot());
ok('the check-in survives a reload', row(a1).presence === 'in');
undo = OD.snapshot(EVID, [a1]);
ok('checks out', OD.checkOut(live(), row(a1)) && row(a1).presence === 'out');
ok('  · and the hours are waiting for approval', CI.pendingCount(EVID) === before + 1);
undo();
ok('undo puts them back on site', row(a1).presence === 'in' && CI.pendingCount(EVID) === before);
OD.checkOut(live(), row(a1));
const mine = CI.pending(EVID).find((c) => c.employeeId === a1);
ok('  · flagged late', /^Late in by/.test(mine.flag || ''), mine.flag);
ok('  · and approves like any other', CI.approve(mine.id).ok && find(D1, a1).checkIn === 'approved');
ok('  · without touching the other day', find(D2, a1).checkIn === null && find(D2, a1).confirmation === 'awaiting');
ok('settled hours cannot be moved', set('cancelled', a1).refused.length === 1);
ok('standby checked in becomes confirmed',
  OD.checkIn(live(), row(a4)) && find(D1, a4).confirmation === 'confirmed');
ok('nobody checks in for tomorrow', row(a1, D2) ? OD.checkIn(live(), row(a1, D2)) === false : false);

{
  // Two check-ins, then the first is taken back.
  const evening = addDay('Late', -1, 3);
  EV.assign(EVID, sp(evening).id, [a2, a5]);
  set('confirmed', [a2, a5], [sp(evening).id]);
  const undoFirst = OD.snapshot(EVID, [a2]);
  OD.checkIn(live(), row(a2, evening));
  OD.checkIn(live(), row(a5, evening));
  undoFirst();
  ok('undoing one check-in leaves the others alone',
    row(a2, evening).presence === 'late' && row(a5, evening).presence === 'in');
}

group('5. No show');
set('confirmed', a3);
ok('refused before the shift starts', set('no-show', a1, [sp(D2).id]).refused[0]?.reason === 'the shift has not started');
const rated = DB.ATTENDANCE.length;
ok('marked once it has', set('no-show', a3).changed === 1 && row(a3).presence === 'no-show');
ok('  · opens the place', find(D1, a3).confirmation === 'no-show' && !COV.isOn(find(D1, a3)));
ok('  · their record is untouched until approved', DB.ATTENDANCE.length === rated);
set('confirmed', a3);
ok('changing our mind takes it out of the queue', !CI.pending(EVID).some((c) => c.employeeId === a3) && row(a3).presence === 'late');
set('no-show', a3);
const ns = CI.pending(EVID).find((c) => c.employeeId === a3);
ok('approving it writes a no-show', CI.approve(ns.id).outcome === 'no-show');
ok('  · and does not mark them as having come', find(D1, a3).confirmation === 'no-show');

group('6. On their way');
set('confirmed', a2);
ok('a reminder is only for those not yet here or on route', OD.needsReminder(row(a2)) && !OD.needsReminder(row(a1)));
EV.setOnRoute(EVID, sp(D1).id, [a2], 'yes');
ok('saying so counts', OD.totals(OD.board(live(), sh(D1).start.slice(0, 10))).onRoute === 1);
EV.setOnRoute(EVID, sp(D1).id, [a2], 'asked');
ok('asking again does not undo it', find(D1, a2).onRoute === 'yes');
({ DB, EV, W, P, OD, CI, COV } = await boot());
ok('and it survives a reload', find(D1, a2).onRoute === 'yes');

rmSync(work, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);

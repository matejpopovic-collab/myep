/* ============================================================================
   EPROSTA — verification harness for the nine steps a WOF is shown at
   ----------------------------------------------------------------------------
     1. EVERY STAGE BELONGS TO EXACTLY ONE STEP, numbered 1 to 9 in order.
     2. EVERY WOF HAS ITS EVENT. Either it was there first, or raising the WOF
        put it on the calendar, provisional until the order.
     3. A FINISHED JOB WITH ITS HOURS IN IS AT DEBRIEF, not timesheets.

   Run:  node steps-tests.mjs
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

const work = mkdtempSync(join(tmpdir(), 'eprosta-steps-'));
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
const ok = (name, cond) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? '✓' : '✗'} ${name}`);
};

const { DB, EV, W } = await boot();

console.log('\n1. The list');
ok('nine steps, numbered in order', W.STEPS.map((s) => s.n).join() === '1,2,3,4,5,6,7,8,9');
ok('every stage is in exactly one', W.STAGES.every((s) => W.STEPS.filter((x) => x.stages.includes(s.id)).length === 1));
ok("a stage carries its step's number", W.STAGES.every((s) => W.STEPS.find((x) => x.stages.includes(s.id)).n === s.n));

console.log('\n2. Event created');
const day = (n) => new Date(+DB.NOW + n * 864e5).toISOString().slice(0, 10);
const base = {
  title: 'Steps test', clientId: DB.CLIENTS[0].id, jobTypeId: DB.JOB_TYPES[0].id,
  start: `${day(40)}T09:00`, end: `${day(41)}T18:00`, ownerId: DB.MANAGERS[0].id, venue: 'Somewhere',
};
const bare = W.create(base);
ok('a WOF raised directly has its event at once', W.stepDone(bare, 'event'));
ok('  · really on the calendar, once', W.calendarRows().filter((r) => r.wof?.id === bare.id).length === 1);
ok('  · as provisional', W.eventDetail(bare) === 'On the events calendar, provisional.');
ok('  · and sits at step 2', W.stepOf(bare).n === 2);

const row = W.calendarRows().find((r) => !r.wof && r.scheduleId);
ok('there is a scheduled date with no WOF', !!row);
const sched = W.create({ ...base, scheduleId: row.scheduleId });
ok('a WOF raised from a scheduled date ticks it at once', W.stepDone(sched, 'event'));
ok('  · while still at step 2', W.stepOf(sched).n === 2);
ok('  · and the date leaves the first column', !W.calendarRows().some((r) => !r.wof && r.scheduleId === row.scheduleId));

const built = EV.duplicateEvent(DB.EVENTS[0].id).event;
const adopted = W.create({ ...base, clientId: built.clientId });
W.ensureStaffingEvent(adopted, { adopt: built.id });
ok('a WOF linked to an event built in Staffing names its shifts', /provisional\. \d+ shifts? in Staffing/.test(W.eventDetail(adopted)));
ok('  · and is on the calendar once', W.calendarRows().filter((r) => r.event?.id === built.id).length === 1);
const ordered = W.all().find((w) => w.stage === 'documents');
ok('an ordered job reads confirmed', /confirmed/.test(W.eventDetail(ordered)));

console.log('\n3. Debrief');
const j = W.all().find((w) => w.stage === 'job' && w.eventId);
const ev = DB.event(j.eventId);
const after = new Date(+new Date(ev.end) + 864e5);
const before = new Date(+new Date(ev.end) - 36e5);
const people = ev.shifts.flatMap((s) => s.splits).flatMap((s) => s.assignments);
ok('not before the job is over', W.stepOf(j, before).id === 'job');
people.forEach((a) => {
  if (a.checkIn === 'pending') a.checkIn = 'approved';
});
const kept = j.timesheets;
j.timesheets = [{ employeeId: people[0].employeeId, date: ev.start.slice(0, 10), role: 'Steward', hours: 8, outcome: 'worked' }];
ok('at debrief once it is over and its hours are in', W.stepOf(j, after).id === 'debrief');
people[0].checkIn = 'pending';
ok('back at timesheets while a check-in waits', W.stepOf(j, after).id === 'job');
j.timesheets = kept;

console.log('\n4. Done while the job is still on it');
const f = W.create(base, { by: 'm-colin', name: 'Colin Harding' });
ok('raised by whoever raised it', f.raisedBy === 'm-colin' && f.history[0].byName === 'Colin Harding');
ok('a new WOF is not done: it is not priced or sent', !W.stepDone(f, 'wof'));
const quoted = W.all().find((w) => w.quotedAt && !W.quoteDrift(w));
ok('a sent quote makes the WOF step done', !!quoted && W.stepDone(quoted, 'wof'));
ok('approval is not done until signed', !W.stepDone(f, 'signoff'));
f.signoff = { signedBy: 'A', signedAt: day(0), method: 'portal', ref: 'S1' };
ok('  · and is as soon as it is', W.stepDone(f, 'signoff'));
ok('documents are not done with some outstanding', !W.stepDone(f, 'documents'));
f.documents.forEach((d) => { d.status = 'approved'; });
ok('  · and are once all are approved', W.stepDone(f, 'documents'));
ok('picking is done when the kit is loaded', !W.stepDone(f, 'picking') && W.stepDone(f, 'picking', true));

rmSync(work, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);

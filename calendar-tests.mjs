/* ============================================================================
   EPROSTA — verification harness for what the calendar knows about
   ----------------------------------------------------------------------------
     1. AN EVENT BUILT IN STAFFING IS ON THE CALENDAR, once, as "No WOF".
     2. RAISING ITS WOF LINKS THE TWO rather than leaving a duplicate.
     3. ORDERING THAT WOF KEEPS THE EVENT'S OWN SHIFTS.
     4. DELETING THAT WOF GIVES THE EVENT BACK. It existed first.
     5. A DEBRIEF SURVIVES A RELOAD, and is not copied to a duplicate.

   Run:  node calendar-tests.mjs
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

const work = mkdtempSync(join(tmpdir(), 'eprosta-calendar-'));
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

let { DB, EV, W } = await boot();

const at = (days, h) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(h, 0, 0, 0);
  return EV.local(d);
};
const make = (name, from, to) =>
  EV.createEvent({
    name, clientId: DB.CLIENTS[0].id, office: 'Head Office',
    start: at(from, 9), end: at(to, 18), allDay: false, requiresAccreditation: false,
  }).event;
const rowsFor = (id) => W.calendarRows().filter((r) => r.event?.id === id);

group('1. An event built in Staffing is on the calendar');
ok('no job is listed twice',
  new Set(W.calendarRows().map((r) => r.event?.id).filter(Boolean)).size ===
    W.calendarRows().filter((r) => r.event).length);
const soon = make('CAL soon', 5, 6);
const far = make('CAL far', 90, 91);
const gone = make('CAL gone', -10, -9);
ok('it appears once', rowsFor(soon.id).length === 1);
ok('  · as No WOF', rowsFor(soon.id)[0].status.id === 'no-wof');
ok('  · overdue inside 30 days', rowsFor(soon.id)[0].wofOverdue === true);
ok('  · not overdue months out', rowsFor(far.id)[0].wofOverdue === false);
ok('  · and a finished one is not chased', rowsFor(gone.id)[0].wofOverdue === false);
ok('  · with its headcount', rowsFor(soon.id)[0].coverage !== null);

group('2. Raising its WOF links the two');
const w = W.create({ title: soon.name, clientId: soon.clientId, jobTypeId: 'sports', start: soon.start, end: soon.end });
ok('the event is adopted', W.ensureStaffingEvent(w, { adopt: soon.id })?.id === soon.id);
ok('still one row', rowsFor(soon.id).length === 1);
ok('  · now carrying the WOF', rowsFor(soon.id)[0].wof?.id === w.id);
ok('  · with a headcount', rowsFor(soon.id)[0].coverage !== null);
ok('the trail does not claim the client can see a booking yet',
  !w.history.some((x) => /client portal/.test(x.note)));
({ DB, EV, W } = await boot());
ok('the link survives a reload', rowsFor(soon.id).length === 1 && rowsFor(soon.id)[0].wof?.id === w.id);

group('3. Ordering keeps the event it has');
{
  const live = W.byId(w.id);
  W.addLine(live, 'ch-st-event', { qty: 4, units: 8 });
  W.advance(live, { to: 'order', force: true });
  ok('no second event is seeded', live.eventId === soon.id && !DB.event(`ev-wof-${w.id.replace('wof-', '')}`));
}

group('4. Deleting the WOF gives the event back');
{
  const live = W.byId(w.id);
  const says = W.deletable(live).destroys.join(' | ');
  ok('the warning says the event stays', /the event, its shifts and its staff all stay/.test(says), says);
  ok('it deletes', W.remove(live));
  ok('the event is still there', !!DB.event(soon.id));
  ok('  · back on the calendar as No WOF', rowsFor(soon.id)[0]?.status.id === 'no-wof');
}

group('5. Debrief');
const blank = { extras: '', scheduleChanges: '', charges: '', overall: '', client: '' };
EV.setDebrief(soon.id, { ...blank, overall: '  Went well  ' }, 'Colin');
({ DB, EV, W } = await boot());
ok('survives a reload, trimmed', DB.event(soon.id).debrief?.overall === 'Went well');
ok('  · with who saved it', DB.event(soon.id).debrief?.savedBy === 'Colin');
ok('not copied to a duplicate', !EV.duplicateEvent(soon.id).event.debrief);
EV.setDebrief(soon.id, blank, 'Colin');
ok('clearing every answer removes it', !DB.event(soon.id).debrief);

rmSync(work, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);

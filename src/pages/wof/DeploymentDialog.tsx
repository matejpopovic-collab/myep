/* ============================================================================
   ADD A DEPLOYMENT — one place, the windows worked there, and who stands there
   ----------------------------------------------------------------------------
   The Add-a-line dialog asks for one charge, a quantity and a pair of numbers.
   On a real festival quote that is the wrong unit of work: the Reading sheet
   puts Car Park Steward on 38 rows across 12 windows and 16 location labels,
   and typing that one line at a time is 60 trips through a modal.

   So this dialog's unit is a DEPLOYMENT: a place, the shift patterns worked
   there, the roles standing in them, and a headcount per day for each.

   Three decisions worth not re-litigating:

     - PATTERNS ARE PICKED, NOT TYPED. Twelve named windows cover 70% of the
       Reading sheet. A pair of time inputs per pass is what this replaces.

     - A BLANK CELL IS AN ANSWER. It means "this role does not work that window
       here" - a supervisor on days but not nights is one empty cell, not a
       second trip through the dialog.

     - DAYS BELONG TO THE COLUMN. At Lilley Farm the early cover starts in the
       build and the nights stop before the last event day. One shared day strip
       would flatten that silently.
   ========================================================================== */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '@/components/Modal';
import { CatalogueBrowser } from './CatalogueBrowser';

import { Icon } from '@/components/Icon';
import { useToast } from '@/components/Toast';
import { TONE_BG, TONE_HEX, TONE_LINE } from '@/lib/status';
import { countLabel, money } from '@/lib/format';
import { charge as chargeById, client as clientById, DEFAULT_CARD, NOW, tieredCharge } from '@/data/db';
import * as RATES from '@/lib/rates';
import * as WAGES from '@/lib/wages';
import * as W from '@/lib/wof';
import * as ROLES from '@/lib/roles';
import * as CHARGES_LIB from '@/lib/charges';
import * as HOP from '@/lib/hop';
import type { Charge, ChargeKind } from '@/data/types';

const NEW_PLACE = ' new';
/* Same sentinel, different picker. The area is free text on the model, but
   it is the client document's grouping key (`quotedoc.ts` bands area first),
   so two spellings of one band silently split it on the printed quote. The
   list is the job's own areas; naming a new one is a deliberate step. */
const NEW_AREA = ' new';

/** How an item's hire window is chosen. `custom` reveals two day numbers. */
type ItemWhen = 'deployed' | 'build' | 'event' | 'break' | 'whole' | 'custom';

/* The three things a place can be sold: the people standing in it, the kit
   sitting in it, and the services bought for it. One picker, because that is
   one question - "what is at this car park" - and asking it in two dialogs is
   what had operators adding stewards here and their radios somewhere else. */
const TABS: { kind: ChargeKind; label: string; hint: string }[] = [
  { kind: 'staff', label: 'Staff', hint: 'Charged per person per hour, against the windows above.' },
  { kind: 'kit', label: 'Kit', hint: 'Charged per item per day, on hire for the days this place is worked.' },
  { kind: 'service', label: 'Services', hint: 'Charged once, or per day - no shift and no headcount.' },
];

/** The day squares under a pattern's column header. */
function DayDots({ w, days, onToggle }: { w: W.Wof; days: number[]; onToggle: (d: number) => void }) {
  const total = W.eventDays(w);
  const windows = W.spanWindowsOf(w.start, w.end);
  return (
    <div className="flex gap-[2px] justify-center">
      {Array.from({ length: total }, (_, i) => i + 1).map((d) => {
        const on = days.includes(d);
        const kind = W.dayKind(w, d);
        const date = windows[d - 1]?.start;
        const label = date
          ? date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
          : `Day ${d}`;
        return (
          <button
            key={d}
            type="button"
            aria-pressed={on}
            aria-label={`${label}, ${kind} day`}
            title={`${label} - ${kind}`}
            onClick={() => onToggle(d)}
            className="rounded-[2px] border transition-colors"
            style={{
              width: 11,
              height: 15,
              padding: 0,
              background: on
                ? kind === 'build'
                  ? TONE_HEX.atRisk
                  : kind === 'break'
                    ? 'var(--ink-3)'
                    : 'var(--accent)'
                : 'var(--well)',
              borderColor: on ? 'transparent' : 'var(--surface-line)',
            }}
          />
        );
      })}
    </div>
  );
}

/** The old entry point, kept for the dialog-rendering test harnesses. */
export function DeploymentDialog({ w, onClose }: { w: W.Wof; onClose: () => void }) {
  return <DeploymentBuilder w={w} onClose={onClose} layout="dialog" />;
}

/**
 * The deployment builder. One component, two layouts: the page at
 * `/wofs/:id/deployments/new` (what the app opens), and the dialog it used to
 * be (still rendered by the test harnesses). State, arithmetic and the commit
 * are shared, so the two cannot price a deployment differently.
 */
export function DeploymentBuilder({
  w, onClose, onDone, layout = 'dialog', onDirty, replaceLineIds, editKey, onOpenExisting, autoOpen = false, onStartNew,
}: {
  /**
   * An existing deployment (`DeploymentView.key`) to reopen. Everything it
   * already has is filled in; saving replaces it as a whole
   * (`W.replaceDeployment`).
   */
  editKey?: string;
  /**
   * Offered when the place picked already has a deployment: go and edit that
   * one instead. `auto` is true when the builder opened it by itself, before
   * anything was picked, so there is nothing to ask about leaving.
   */
  onOpenExisting?: (key: string, auto?: boolean) => void;
  /**
   * Open a matching deployment straight away instead of offering it — but only
   * while nothing has been picked, so a half-built deployment is never swapped
   * out from under the operator.
   */
  autoOpen?: boolean;
  /** Editing: start a separate, blank deployment instead. */
  onStartNew?: () => void;
  w: W.Wof;
  /** Cancel. On the page this may ask before throwing picks away. */
  onClose: () => void;
  /**
   * After a successful add. Separate from `onClose` so a finished deployment
   * can never be mistaken for a cancelled one and asked "discard this?".
   * Defaults to `onClose` (the dialog has nothing to ask).
   */
  onDone?: () => void;
  layout?: 'dialog' | 'page';
  /**
   * Old-style staff lines (a bare quantity of hours, no place or days) this
   * deployment takes over. Usually several at once: one place and window with
   * stewards, supervisors and hosts together is ONE deployment, not three.
   * Their roles start ticked and their headcounts fill the first window
   * chosen; on save, every line whose role is still in the deployment is
   * removed. A role unticked here leaves its line where it was.
   */
  replaceLineIds?: string[];
  /** The page asks before leaving when something has been filled in. */
  onDirty?: (dirty: boolean) => void;
}) {
  const toast = useToast();
  const isVar = !!w.signoff;
  const during = isVar && new Date(w.start) <= NOW && NOW <= new Date(w.end);

  const library = W.ensureShiftPatterns(w);
  const places = w.places || [];
  const areas = [...new Set((w.patterns || []).map((p) => p.area))].filter(Boolean);
  const eventDays = Array.from({ length: W.eventDays(w) }, (_, i) => i + 1)
    .filter((d) => W.dayKind(w, d) === 'event');
  const source: W.LineSource = isVar ? 'variation' : 'quote';

  /* EDITING: the deployment as it stands, read ONCE at mount. The builder has
     one headcount per role per pattern, applied to every day of that pattern;
     a line whose days differ is shown at its most common figure, and the
     banner says so rather than letting the save flatten it quietly. */
  const [init] = useState(() => {
    if (!editKey) return null;
    const v = W.deployments(w, source).find((x) => x.key === editKey);
    if (!v) return null;
    const cols = [...new Set(v.columns.map((c) => c.pattern.shiftPatternId))];
    const days: Record<string, number[]> = {};
    v.columns.forEach((c) => {
      days[c.pattern.shiftPatternId] = c.pattern.days.slice();
    });
    // An over-long window kept whole keeps its reason, so saving an unrelated
    // edit is not refused for a decision already made.
    const keep: Record<string, string> = {};
    v.columns.forEach((c) => {
      if (c.pattern.longShift) keep[c.pattern.shiftPatternId] = c.pattern.longShift.reason;
    });
    const roles = [...new Set(v.lines.map((l) => l.chargeId))];
    const counts: Record<string, string> = {};
    let uneven = false;
    v.columns.forEach((c) =>
      c.lines.forEach((l) => {
        const pd = l.perDay || [];
        const on = pd.filter((n) => n > 0);
        if (!on.length) return;
        if (new Set(pd).size > 1) uneven = true;
        const tally = new Map<number, number>();
        on.forEach((n) => tally.set(n, (tally.get(n) || 0) + 1));
        const common = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
        counts[`${c.pattern.shiftPatternId}|${l.chargeId}`] = String(common);
      }),
    );
    const span = W.itemHire(w, v.columns.map((c) => ({ days: c.pattern.days })));
    const things = [...new Set(v.items.map((l) => l.chargeId))];
    const qtys: Record<string, string> = {};
    const subHire: Record<string, boolean> = {};
    const when: Record<string, ItemWhen> = {};
    const range: Record<string, { from: string; to: string }> = {};
    v.items.forEach((l) => {
      qtys[l.chargeId] = String(l.qty);
      if (l.subHire) subHire[l.chargeId] = true;
      const hw = W.hireWindow(w, l);
      const same = span ? hw.from === span.from && hw.to === span.to : hw.from === 1 && hw.to === W.eventDays(w);
      if (!same && l.kind === 'kit') {
        when[l.chargeId] = 'custom';
        range[l.chargeId] = { from: String(hw.from), to: String(hw.to) };
      }
    });
    const knownArea = areas.includes(v.area);
    return {
      view: v, uneven, cols, days, roles, counts, things, qtys, subHire, when, range, keep,
      area: knownArea ? v.area : NEW_AREA,
      newArea: knownArea ? '' : v.area,
      placeId: v.placeId ?? '',
    };
  });

  /* Both dropdowns open on "+ New ..." every time, with their name boxes
     waiting side by side - the existing areas and places are one pick away in
     the list. Left blank, the area saves as "Unassigned" and the place as
     "across the site" (see spec / commit), so the default never forces a name. */
  const [area, setArea] = useState(init?.area ?? NEW_AREA);
  const [newArea, setNewArea] = useState(init?.newArea ?? '');
  const [placeId, setPlaceId] = useState(init?.placeId ?? NEW_PLACE);
  /** True until the Place dropdown is touched - while both boxes open at mount,
      the area box keeps the focus (it is the first thing to fill in). */
  const placeBoxAtMount = useRef(true);
  const [newPlace, setNewPlace] = useState('');
  const [cols, setCols] = useState<string[]>(init?.cols ?? []);
  const [days, setDays] = useState<Record<string, number[]>>(init?.days ?? {});
  const replacing = (replaceLineIds || [])
    .map((id) => w.lines.find((l) => l.id === id && l.kind === 'staff' && !l.patternId))
    .filter((l): l is W.LineItem => !!l);
  /** Headcount each replaced role was sold at, summed when a role has two lines. */
  const seedCount: Record<string, number> = {};
  replacing.forEach((l) => (seedCount[l.chargeId] = (seedCount[l.chargeId] || 0) + l.qty));
  const [roles, setRoles] = useState<string[]>(() => init?.roles ?? [...new Set(replacing.map((l) => l.chargeId))]);
  const [counts, setCounts] = useState<Record<string, string>>(init?.counts ?? {});
  const [filter, setFilter] = useState('');
  const [custom, setCustom] = useState<{ start: string; end: string } | null>(null);
  /**
   * The 15-hour cap. A window over it is never a column of its own unless it
   * was kept whole on purpose: picking it puts its two halves in the matrix
   * instead. `splits` remembers, per long window, where it was cut and which
   * columns the cut ADDED - a half the operator had already picked is theirs,
   * and undoing the split must not take it away. `keep` is the reason a long
   * window stays one person's shift.
   */
  const [splits, setSplits] = useState<Record<string, { at: string; halves: [string, string]; added: string[] }>>({});
  const [keep, setKeep] = useState<Record<string, string>>(init?.keep ?? {});
  /** The long window whose "keep as one shift" reason is being typed. */
  const [keeping, setKeeping] = useState<{ id: string; reason: string } | null>(null);
  const [tab, setTab] = useState<ChargeKind>('staff');
  /** Kit and services picked here, by charge id, with the quantity as typed. */
  const [things, setThings] = useState<string[]>(init?.things ?? []);
  const [qtys, setQtys] = useState<Record<string, string>>(init?.qtys ?? {});
  const [subHire, setSubHire] = useState<Record<string, boolean>>(init?.subHire ?? {});
  /**
   * Which days each item is wanted, as a phase rather than two numbers.
   * `deployed` - the default - means the days this place is worked, which is
   * right for the kit the stewards are holding and wrong for everything that
   * goes out with the build crew.
   */
  const [when, setWhen] = useState<Record<string, ItemWhen>>(init?.when ?? {});
  const [range, setRange] = useState<Record<string, { from: string; to: string }>>(init?.range ?? {});

  // `quotable()`, not `CHARGES` - a retired rate is still on every job that
  // used it and still resolves everywhere it is read, but it is not offered on
  // anything new. Replacement charges are kept off for the reason `hop.ts`
  // gives: they price kit that did not come back, not kit you can hire.
  // The cancellation charge is off for the reason ChargePicker gives: its
  // amount is computed, never quoted by hand.
  // Staff are the roles on THIS job's wage framework card: the four cards do
  // not list the same roles, and a role is paid and charged per framework.
  const offered = CHARGES_LIB.quotable().filter(
    (c) =>
      !HOP.isReplacementCharge(c.id) &&
      c.id !== W.CANCELLATION_CHARGE_ID &&
      RATES.offeredUnder(c.id, W.wageFramework(w)),
  );
  const cardRow = (c: Charge) => (c.kind === 'staff' ? RATES.labourFor(c.id, W.wageFramework(w)) : null);
  const shown = offered
    .filter((c) => c.kind === tab && c.name.toLowerCase().includes(filter.trim().toLowerCase()))
    // The rate card's order: by category, most senior first.
    .sort((a, b) => (cardRow(a)?.category ?? 99) - (cardRow(b)?.category ?? 99));
  const fwCur = WAGES.currencyOf(W.wageFramework(w));
  const cellKey = (sp: string, ch: string) => `${sp}|${ch}`;
  const countOf = (sp: string, ch: string) => Number(counts[cellKey(sp, ch)]) || 0;

  const toggleCol = (id: string) =>
    setCols((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      // A new column defaults to the event days. Build and breakdown cover is
      // the exception on every quote in the book, and defaulting to the whole
      // span would have an operator un-ticking two days on every pattern.
      setDays((d) => (d[id] ? d : { ...d, [id]: eventDays }));
      // Moving old lines: the first window picked for a role takes the
      // headcount it was sold at, so nobody retypes 34 stewards.
      if (replacing.length)
        setCounts((c) => {
          const n = { ...c };
          Object.entries(seedCount).forEach(([ch, qty]) => {
            const already = Object.keys(n).some((k) => k.endsWith(`|${ch}`) && Number(n[k]) > 0);
            if (!already) n[cellKey(id, ch)] = String(qty);
          });
          return n;
        });
      return [...prev, id];
    });

  const toggleDay = (spId: string, day: number) =>
    setDays((prev) => {
      const cur = prev[spId] || [];
      return {
        ...prev,
        [spId]: cur.includes(day) ? cur.filter((x) => x !== day) : [...cur, day].sort((a, b) => a - b),
      };
    });

  /* ---------------------------------------------- splitting a long window */
  const spOf = (id: string) => library.find((s) => s.id === id);
  const canKeepLong = ROLES.can('wof.approve');

  /**
   * Cut a long window at `at`. The cover moves with it: the days and every
   * role's headcount go to BOTH halves, because the same posts are stood all
   * day - one person until the cut, another after it. Re-cutting carries each
   * half's figures to the new half in the same position.
   */
  const splitCol = (longId: string, at: string) => {
    const sp = spOf(longId);
    if (!sp) return;
    const prev = splits[longId];
    const [a, b] = W.splitPattern(w, sp, at);
    const from: [string, string] = prev ? prev.halves : [longId, longId];
    const base = cols.filter((id) => id !== longId && !(prev?.added || []).includes(id));
    const added = [a.id, b.id].filter((id, i, all) => !base.includes(id) && all.indexOf(id) === i);
    setCols([...base, ...added]);
    setDays((d) => {
      const n = { ...d };
      [a.id, b.id].forEach((id, i) => {
        if (added.includes(id)) n[id] = (d[from[i]] || d[longId] || eventDays).slice();
      });
      return n;
    });
    setCounts((c) => {
      const n = { ...c };
      [a.id, b.id].forEach((id, i) => {
        if (!added.includes(id)) return;
        roles.forEach((ch) => {
          const v = c[cellKey(from[i], ch)];
          if (v) n[cellKey(id, ch)] = v;
        });
      });
      return n;
    });
    setSplits((x) => ({ ...x, [longId]: { at, halves: [a.id, b.id], added } }));
    setKeep(({ [longId]: _gone, ...rest }) => rest);
    setKeeping(null);
  };

  /** Unpick a split window: its added halves go, a half picked separately stays. */
  const unsplit = (longId: string) => {
    const prev = splits[longId];
    if (prev) setCols((c) => c.filter((id) => !prev.added.includes(id)));
    setSplits(({ [longId]: _gone, ...rest }) => rest);
    setKeeping(null);
  };

  /** Keep a long window as one person's shift - the first half's cover comes back to it. */
  const keepWhole = (longId: string, reason: string) => {
    const prev = splits[longId];
    const first = prev ? prev.halves[0] : longId;
    setCols((c) => [...c.filter((id) => id !== longId && !(prev?.added || []).includes(id)), longId]);
    setDays((d) => ({ ...d, [longId]: (d[first] || d[longId] || eventDays).slice() }));
    if (prev)
      setCounts((c) => {
        const n = { ...c };
        roles.forEach((ch) => {
          const v = c[cellKey(first, ch)];
          if (v) n[cellKey(longId, ch)] = v;
        });
        return n;
      });
    setSplits(({ [longId]: _gone, ...rest }) => rest);
    setKeep((k) => ({ ...k, [longId]: reason.trim() }));
    setKeeping(null);
  };

  /** A chip press. A long window is split as it is picked, never added whole. */
  const pickPattern = (id: string) => {
    const sp = spOf(id);
    if (!sp || !W.overLong(sp)) return toggleCol(id);
    if (splits[id]) return unsplit(id);
    if (cols.includes(id)) {
      setCols((c) => c.filter((x) => x !== id));
      setKeep(({ [id]: _gone, ...rest }) => rest);
      return;
    }
    const at = W.suggestSplit(w, sp);
    if (at) splitCol(id, at);
    else toggleCol(id);
  };

  const toggleRole = (chargeId: string) =>
    setRoles((prev) =>
      prev.includes(chargeId) ? prev.filter((x) => x !== chargeId) : [...prev, chargeId],
    );

  // Kit and services are picked from the same list and land in a different
  // place, because they are priced differently. A radio has no window to sit
  // in and no headcount to carry - it has a quantity and a number of days.
  const toggleThing = (chargeId: string) =>
    setThings((prev) =>
      prev.includes(chargeId) ? prev.filter((x) => x !== chargeId) : [...prev, chargeId],
    );
  const isPicked = (c: { id: string; kind: ChargeKind }) =>
    c.kind === 'staff' ? roles.includes(c.id) : things.includes(c.id);
  const togglePicked = (c: { id: string; kind: ChargeKind }) =>
    c.kind === 'staff' ? toggleRole(c.id) : toggleThing(c.id);
  const pickedIn = (kind: ChargeKind) =>
    kind === 'staff'
      ? roles.length
      : things.filter((id) => chargeById(id)?.kind === kind).length;
  const qtyOf = (id: string) => Number(qtys[id]) || 0;

  const hire = W.itemHire(w, cols.map((id) => ({ days: days[id] || [] })));
  const allDays = W.eventDays(w);

  /* The window each item is actually wanted for. The deployment's own span is
     the default and the right answer for the kit the stewards are holding;
     everything that goes out with the build crew or comes off at breakdown
     says so here, so the warehouse is told rather than guessing. */
  const windowFor = (id: string): { from: number; to: number } => {
    const choice = when[id] || 'deployed';
    if (choice === 'custom') {
      const r = range[id] || { from: '', to: '' };
      const from = Math.min(Math.max(Number(r.from) || 1, 1), allDays);
      const to = Math.min(Math.max(Number(r.to) || from, from), allDays);
      return { from, to };
    }
    if (choice !== 'deployed') {
      return W.phaseWindow(w, choice === 'whole' ? 'whole' : choice) || { from: 1, to: allDays };
    }
    return hire || { from: 1, to: allDays };
  };


  /** The band as it will be stored: the one picked, or the one being named. */
  const areaName = (area === NEW_AREA ? newArea : area).trim();

  /* The spec the module will be handed, rebuilt on every keystroke so the
     matrix totals and the refusal message can never disagree with what the
     button is about to commit. */
  const spec: W.DeploymentSpec = useMemo(
    () => ({
      area: areaName || 'Unassigned',
      placeId: placeId === NEW_PLACE ? null : placeId || null,
      columns: cols.map((id) => ({
        shiftPatternId: id,
        days: days[id] || [],
        ...(keep[id] ? { keepLong: keep[id] } : {}),
      })),
      cells: cols.flatMap((id) =>
        roles.map((ch) => ({
          shiftPatternId: id,
          chargeId: ch,
          perDay: (days[id] || []).map(() => countOf(id, ch)),
        })),
      ),
      items: things.map((id) => ({
        chargeId: id,
        qty: qtyOf(id),
        hire: windowFor(id),
        ...(subHire[id] ? { subHire: true } : {}),
      })),
    }),
    [areaName, placeId, cols, days, roles, counts, things, qtys, subHire, when, range, keep],
  );

  const block = W.deploymentBlock(w, spec);

  /* Totals, per role and overall. The same arithmetic the module runs, done
     here so the operator can check the multiplication they used to do in their
     head before the numbers become a quote. */
  /* Every price on this screen is what THIS ACCOUNT pays — their agreed price,
     their card, or the published rate, in that order, exactly as `W.line()`
     will resolve it when the button is pressed. Priced from `rateAt` the
     preview would total one figure and the quote another, and the operator
     would find out on the document. */
  const priced = (id: string) => RATES.rateFor(id, w.clientId, NOW, W.wageFramework(w), w.start, W.jobCardId(w));
  const basisOf = (id: string) => priced(id)?.basis || 'standard';

  /* Said once, under the list, rather than on every row. The rows carry the
     figure; this says whose figure it is — because "£17.39" with no owner is
     the number an operator later swears the rate card does not have. */
  const agreedCount = RATES.clientPrices(w.clientId, W.wageFramework(w)).length;
  const clientRateNote = (() => {
    const card = W.jobCard(w);
    const who = clientById(w.clientId)?.name || 'this client';
    const cardPart =
      card.id === DEFAULT_CARD
        ? `Prices are what ${who} pays: the published rate`
        : `Prices are what ${who} pays: the ${card.label} card`;
    const fw = W.wageFramework(w);
    const fwPart = fw === 'nlw' ? '' : ` Staff are priced for the ${WAGES.framework(fw).label}.`;
    return agreedCount
      ? `${cardPart}, with ${countLabel(agreedCount, 'line')} at a rate agreed with them.${fwPart}`
      : `${cardPart}.${fwPart}`;
  })();

  const rows = roles.map((ch) => {
    const c = chargeById(ch)!;
    const rate = priced(ch);
    let shifts = 0;
    let hours = 0;
    let value = 0;
    cols.forEach((id) => {
      const n = countOf(id, ch);
      if (!n) return;
      const sp = library.find((s) => s.id === id);
      const sh = n * (days[id] || []).length;
      shifts += sh;
      hours += sh * W.patternHours(sp);
      value += sh * W.patternHours(sp) * tieredCharge(rate, sh);
    });
    return { charge: c, shifts, hours, value };
  });
  const staffTotals = rows.reduce(
    (a, r) => ({ shifts: a.shifts + r.shifts, hours: a.hours + r.hours, value: a.value + r.value }),
    { shifts: 0, hours: 0, value: 0 },
  );

  /* Kit and services. The days come from the windows worked here - the first
     day anybody is on this car park to the last - because that is how long the
     barriers are standing in it. An `each` charge bills once however long the
     job runs: a traffic management plan is written one time. */
  const itemRows = things.map((id) => {
    const c = chargeById(id)!;
    const rate = priced(id);
    const qty = qtyOf(id);
    const win = windowFor(id);
    const units = c.unit === 'each' ? 1 : win.to - win.from + 1;
    return {
      charge: c,
      qty,
      units,
      win,
      sub: !!subHire[id],
      value: qty * units * tieredCharge(rate, qty),
    };
  });
  const itemValue = itemRows.reduce((s, r) => s + r.value, 0);
  const totals = { ...staffTotals, value: staffTotals.value + itemValue };
  const lineCount =
    cols.reduce((n, id) => n + roles.filter((ch) => countOf(id, ch) > 0).length, 0) +
    itemRows.filter((r) => r.qty > 0).length;

  /* ------------------------------------------------------------ the shelf ---
     The same rule the add-line dialog runs, for the same reason: the Order gate
     checks the yard once, on the way into Order, and a deployment added to a
     signed job passes it from behind. Past Order this refuses; before it, it
     says the same sentence and lets the operator carry on pricing.
     Sub-hire clears it - that line is somebody else's stock. -------------- */
  const shortfalls = itemRows
    .filter((r) => r.charge.kind === 'kit' && r.qty > 0 && !r.sub)
    .map((r) => HOP.prospectiveShortfall(w, r.charge.id, r.qty))
    .filter((s): s is NonNullable<typeof s> => !!s);
  const committed = W.atLeast(w, 'order') && !W.isTerminal(w.stage) && w.active;
  const stockBlock =
    committed && shortfalls.length
      ? `Not enough ${shortfalls[0].name} in stock - ${HOP.describeShortfall(shortfalls[0], { name: false })}`
      : null;

  const commit = () => {
    if (block || stockBlock) return;
    let pid = spec.placeId;
    if (placeId === NEW_PLACE && newPlace.trim()) pid = W.addPlace(w, newPlace).id;
    const made = init
      ? W.replaceDeployment(w, init.view.key, { ...spec, placeId: pid }, ROLES.actingActor())
      : W.addDeployment(w, { ...spec, placeId: pid }, ROLES.actingActor());
    if (!made) {
      toast('That deployment could not be added.', { tone: 'critical' });
      return;
    }
    // Only lines whose role made it into the deployment; an unticked role
    // keeps its old line rather than silently vanishing from the quote.
    const moved = replacing.filter((l) => cols.some((id) => countOf(id, l.chargeId) > 0));
    const kept = replacing.length - moved.length;
    moved.forEach((l) => W.removeLine(w, l.id, ROLES.actingActor()));
    const was = moved.reduce((n, l) => n + W.lineValue(l), 0);
    onDirty?.(false);
    (onDone || onClose)();
    toast(
      init
        ? `${init.view.area} · ${init.view.placeName} updated - ${money(init.view.value, { pence: false })} → ${money(totals.value, { pence: false })}.`
        : moved.length
        ? `${moved.length === 1 ? moved[0].description : countLabel(moved.length, 'line')} moved onto the grid - ${countLabel(totals.shifts, 'shift')}, ${money(totals.value, { pence: false })} (was ${money(was, { pence: false })}).${kept ? ` ${countLabel(kept, 'line')} left where ${kept === 1 ? 'it was' : 'they were'}.` : ''}`
        : `${countLabel(made.length, 'line')} added - ${countLabel(totals.shifts, 'shift')}, ${money(totals.value, { pence: false })}.`,
      { tone: 'healthy' },
    );

  };

  /** The price as this client pays it, with where it came from when that is not the published card. */
  const priceTag = (c: Charge) => (
    <span
      className={`text-[12px] tabular-nums whitespace-nowrap ${basisOf(c.id) === 'standard' ? 'text-ink-3' : 'tip'}`}
      tabIndex={basisOf(c.id) === 'standard' ? undefined : 0}
      data-tip={
        basisOf(c.id) === 'standard'
          ? undefined
          : `${basisOf(c.id) === 'client' ? 'Agreed with this client' : `${W.jobCard(w).label} card`} — published ${money(priced(c.id)?.listCharge ?? c.charge, { currency: priced(c.id)?.currency })}`
      }
      style={basisOf(c.id) === 'standard' ? undefined : { color: TONE_HEX.info }}
    >
      {money(priced(c.id)?.charge ?? c.charge, { currency: priced(c.id)?.currency })}/{c.unit}
    </span>
  );

  // Editing: unsaved means changed from what was loaded, not merely non-empty.
  const sig = (x: unknown[]) => JSON.stringify(x);
  const [initSig] = useState(() =>
    init
      ? sig([init.area, init.newArea, init.placeId, '', init.cols, init.days, init.roles, init.counts,
          init.things, init.qtys, init.subHire, init.when, init.range, init.keep])
      : '',
  );
  const dirty = init
    ? sig([area, newArea, placeId, newPlace, cols, days, roles, counts, things, qtys, subHire, when, range, keep]) !== initSig
    : !!(cols.length || roles.length || things.length || newArea.trim() || newPlace.trim());
  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty]);

  /* Adding, and the place picked already has a deployment: say so, and offer
     to open it, rather than quietly starting a second block for the same spot. */
  // A new place being named is not "across the site", even though it has no id
  // until the deployment is saved.
  const namingPlace = placeId === NEW_PLACE && !!newPlace.trim();
  const existing =
    !init && onOpenExisting && !namingPlace
      ? W.deployments(w, source).find(
          (x) => x.area === (areaName || 'Unassigned') && (x.placeId || null) === spec.placeId && x.columns.length,
        )
      : undefined;

  /* Picking (or starting on) a spot that already has a deployment opens it,
     with everything it had, rather than starting a second one beside it.
     Not while an area name is being typed — "White" is on its way to
     "White - Maple Durham", and jumping away mid-word would be a bug. */
  const typingArea = area === NEW_AREA && !!newArea.trim();
  const pickedNothing = !cols.length && !roles.length && !things.length;
  useEffect(() => {
    if (existing && autoOpen && pickedNothing && !typingArea && !replacing.length) onOpenExisting!(existing.key, true);
  }, [existing?.key]);

  const body = (
    <>
      {init ? (
        <div className="rounded-[10px] p-3.5 mb-6 flex items-center gap-2.5" style={{ background: TONE_BG.info }}>
          <span style={{ color: TONE_HEX.info }}>
            <Icon name="edit" decorative className="icon-sm" />
          </span>
          <p className="flex-1 text-[13px] text-ink-2 leading-relaxed">
            Editing <strong className="text-ink">{init.view.area} · {init.view.placeName}</strong>, currently{' '}
            {countLabel(init.view.lines.length + init.view.items.length, 'line')},{' '}
            {money(init.view.value, { pence: false })}. Everything it has is filled in below: add patterns,
            roles or kit, change headcounts, or untick what should go. Saving replaces it as a whole.
            {init.uneven ? (
              <>
                {' '}
                <strong className="text-ink">Some headcounts differed day to day</strong>; they show at their most
                common figure and will be saved that way on every day of the pattern.
              </>
            ) : null}
          </p>
          {onStartNew ? (
            <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={onStartNew}>
              <Icon name="plus" decorative className="icon-sm" /> Start a new one instead
            </button>
          ) : null}
        </div>
      ) : null}
      {existing ? (
        <div className="rounded-[10px] p-3.5 mb-6 flex items-center gap-2.5" style={{ background: TONE_BG.atRisk }}>
          <span style={{ color: TONE_HEX.atRisk }}>
            <Icon name="info" decorative className="icon-sm" />
          </span>
          <p className="flex-1 text-[13px] text-ink-2 leading-relaxed">
            <strong className="text-ink">{existing.area} · {existing.placeName}</strong> already has a deployment
            ({countLabel(existing.lines.length, 'staff line')}, {money(existing.value, { pence: false })}). Adding here
            starts a second one beside it. To add to it, open it instead.
          </p>
          <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => onOpenExisting!(existing.key)}>
            <Icon name="edit" decorative className="icon-sm" /> Open it
          </button>
        </div>
      ) : null}
      {replacing.length ? (
        <div className="rounded-[10px] p-3.5 mb-6 flex gap-2.5" style={{ background: TONE_BG.info }}>
          <span style={{ color: TONE_HEX.info }}>
            <Icon name="info" decorative className="icon-sm" />
          </span>
          <div className="text-[13px] text-ink-2 leading-relaxed">
            {replacing.length === 1 ? (
              <p>
                Moving <strong className="text-ink">{replacing[0].description}</strong> onto the grid. It is priced
                as {replacing[0].qty} × {replacing[0].units} hours (
                {money(W.lineValue(replacing[0]), { pence: false })}) with no place, shift or days.
              </p>
            ) : (
              <>
                <p>
                  Moving {countLabel(replacing.length, 'line')} onto the grid as one deployment (
                  {money(replacing.reduce((n, l) => n + W.lineValue(l), 0), { pence: false })}):
                </p>
                <ul className="mt-1 mb-1">
                  {replacing.map((l) => (
                    <li key={l.id}>
                      · <strong className="text-ink font-medium">{l.description}</strong> — {l.qty} × {l.units} hours
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="mt-1">
              Pick where they stand and the windows; each role starts at the headcount it was sold at. When you
              add this deployment the old {replacing.length === 1 ? 'line is' : 'lines are'} removed from the{' '}
              {replacing[0].source === 'variation' ? 'variations' : 'quote'}
              {replacing.length > 1 ? ' — untick a role to leave its line where it is' : ''}.
            </p>
          </div>
        </div>
      ) : null}
      {isVar ? (
        <p className="text-[13px] text-ink-2 leading-relaxed mb-4">
          The client has already signed, so this is billed on top of the agreed quote.{' '}
          {during ? (
            <>
              <strong className="text-ink">This event is running right now</strong> - the lines will be
              marked as added during the event so they are easy to justify on the invoice.
            </>
          ) : null}
        </p>
      ) : null}

      <div className="space-y-8">
        {/* 1 - WHERE ------------------------------------------------------ */}
        <Step n={1} title="Where">
          {/* Each "+ New ..." box sits INSIDE its own column, directly under the
              dropdown that opened it. They used to be stacked full-width below
              the pair, so with both open there were two identical fields and
              nothing but their order to say which was the area and which the
              place — and their order is not visible. Position is the label
              here; `aria-label` says the same thing to a screen reader, which
              cannot see the column at all. */}
          <div className="grid grid-cols-2 gap-3 items-start">
            <div>
              <label className="block">
                <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Area</span>
                <select className="field" value={area} onChange={(e) => setArea(e.target.value)}>
                  {areas.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                  <option value={NEW_AREA}>+ New area...</option>
                </select>
              </label>
              {area === NEW_AREA ? (
                <input
                  className="field mt-2"
                  autoFocus
                  aria-label="Name the new area"
                  placeholder="Name the area, e.g. White - Maple Durham"
                  value={newArea}
                  onChange={(e) => setNewArea(e.target.value)}
                />
              ) : null}
            </div>
            <div>
              <label className="block">
                <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Place</span>
                <select className="field" value={placeId} onChange={(e) => {
                    placeBoxAtMount.current = false;
                    setPlaceId(e.target.value);
                  }}
                >
                  {places.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {pl.name}
                    </option>
                  ))}
                  <option value="">Across the site (no one place)</option>
                  <option value={NEW_PLACE}>+ New place...</option>
                </select>
              </label>
              {placeId === NEW_PLACE ? (
                <input
                  className="field mt-2"
                  autoFocus={!(placeBoxAtMount.current && area === NEW_AREA)}
                  aria-label="Name the new place"
                  placeholder="Name the place, e.g. Alley Farm"
                  value={newPlace}
                  onChange={(e) => setNewPlace(e.target.value)}
                />
              ) : null}
            </div>
          </div>
        </Step>

        {/* 2 - SHIFT PATTERNS --------------------------------------------- */}
        <Step n={2} title="Shift patterns">
          <div className="flex flex-wrap gap-1.5">
            {library.map((sp) => {
              const long = W.overLong(sp);
              const on = cols.includes(sp.id) || !!splits[sp.id];
              return (
                <button
                  key={sp.id}
                  type="button"
                  className="chip"
                  aria-pressed={on}
                  title={
                    long
                      ? `Over ${W.MAX_SHIFT_HOURS}h for one person. Picking it splits it into two shifts.`
                      : undefined
                  }
                  style={
                    long
                      ? on
                        ? { background: TONE_BG.atRisk, borderColor: TONE_HEX.atRisk }
                        : { borderColor: TONE_LINE.atRisk }
                      : undefined
                  }
                  onClick={() => pickPattern(sp.id)}
                >
                  {long ? (
                    <span style={{ color: TONE_HEX.atRisk }}>
                      <Icon name="alert" decorative className="icon-sm" />
                    </span>
                  ) : null}
                  <span className="font-semibold">{sp.name}</span>
                  <span
                    className="tabular-nums text-[11px] text-ink-3"
                    style={long ? { color: TONE_HEX.atRisk } : undefined}
                  >
                    {sp.start}-{sp.end} · {W.patternHours(sp)}h
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              className="chip border-dashed"
              onClick={() => setCustom(custom ? null : { start: '08:00', end: '17:00' })}
            >
              <Icon name="plus" decorative className="icon-sm" /> Custom
            </button>
          </div>

          {custom ? (
            <div className="well p-3 mt-2.5 flex items-end gap-2.5 flex-wrap">
              <label className="block">
                <span className="block text-[11.5px] text-ink-3 mb-1">From</span>
                <input
                  type="time"
                  className="field tabular-nums"
                  style={{ width: 110 }}
                  value={custom.start}
                  onChange={(e) => setCustom({ ...custom, start: e.target.value })}
                />
              </label>
              <label className="block">
                <span className="block text-[11.5px] text-ink-3 mb-1">To</span>
                <input
                  type="time"
                  className="field tabular-nums"
                  style={{ width: 110 }}
                  value={custom.end}
                  onChange={(e) => setCustom({ ...custom, end: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const sp = W.addJobPattern(w, '', custom.start, custom.end);
                  // Through the chip's own door, so a 16h custom window is split too.
                  if (!cols.includes(sp.id) && !splits[sp.id]) pickPattern(sp.id);
                  setCustom(null);
                }}
              >
                Add to this job
              </button>
              <p className="text-[11.5px] text-ink-3 basis-full">
                Saved against this quote only, and offered alongside the standard patterns for the rest of it.
              </p>
            </div>
          ) : null}

          {/* The 15-hour cap: one panel per long window picked, split or kept. */}
          {library
            .filter((sp) => W.overLong(sp) && (splits[sp.id] || cols.includes(sp.id)))
            .map((sp) => {
              const h = W.patternHours(sp);
              const cut = splits[sp.id];
              const halves = cut ? cut.halves.map((id) => spOf(id)).filter((x): x is W.ShiftPattern => !!x) : [];
              const perDay = cut
                ? roles.reduce((n, ch) => n + cut.halves.reduce((m, id) => m + countOf(id, ch), 0), 0)
                : 0;
              const label = (x: W.ShiftPattern) =>
                x.name === `${x.start}–${x.end}` ? `${x.start}-${x.end}` : `${x.name} ${x.start}-${x.end}`;
              const typing = keeping?.id === sp.id;
              return (
                <div
                  key={`long-${sp.id}`}
                  className="rounded-[10px] p-3 mt-2.5 flex gap-2.5"
                  style={{ background: TONE_BG.atRisk, border: `1px solid ${TONE_LINE.atRisk}` }}
                  role="status"
                >
                  <span style={{ color: TONE_HEX.atRisk }} className="pt-0.5">
                    <Icon name={cut ? 'split' : 'alert'} decorative className="icon-sm" />
                  </span>
                  <div className="flex-1 text-[13px] text-ink-2 leading-relaxed">
                    {cut ? (
                      <>
                        <p>
                          <strong className="text-ink">
                            {sp.start}-{sp.end} is {h}h, over the {W.MAX_SHIFT_HOURS}-hour maximum for one person
                          </strong>
                          , so it is split into two shifts:{' '}
                          {halves.map((x, i) => (
                            <span key={x.id}>
                              {i ? ' + ' : ''}
                              <strong className="text-ink tabular-nums">
                                {label(x)} · {W.patternHours(x)}h
                              </strong>
                            </span>
                          ))}
                          .
                        </p>
                        <p className="text-[12px] text-ink-3 mt-1">
                          Each shift takes the headcount you set in step 3, so every post needs two people a day.
                          The same {h} hours are billed.
                          {perDay ? ` ${countLabel(perDay, 'person', 'people')} a day across the two shifts.` : ''}
                        </p>
                      </>
                    ) : keep[sp.id] ? (
                      <p>
                        <strong className="text-ink">
                          Kept as one {h}h shift
                        </strong>{' '}
                        - over the {W.MAX_SHIFT_HOURS}-hour maximum. Reason: "{keep[sp.id]}"
                      </p>
                    ) : (
                      <p>
                        <strong className="text-ink">
                          {sp.start}-{sp.end} is {h}h, over the {W.MAX_SHIFT_HOURS}-hour maximum for one person.
                        </strong>{' '}
                        It was saved before the limit. Split it into two shifts, or keep it as one with a reason, to
                        save this deployment.
                      </p>
                    )}

                    {typing ? (
                      <div className="flex items-end gap-2 mt-2 flex-wrap">
                        <label className="block flex-1" style={{ minWidth: 220 }}>
                          <span className="block text-[11.5px] text-ink-3 mb-1">
                            Why one person works all {h} hours
                          </span>
                          <input
                            className="field"
                            autoFocus
                            placeholder="e.g. Client asked for one named supervisor across changeover"
                            value={keeping!.reason}
                            onChange={(e) => setKeeping({ id: sp.id, reason: e.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!keeping!.reason.trim()}
                          onClick={() => keepWhole(sp.id, keeping!.reason)}
                        >
                          Keep as one shift
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setKeeping(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 mt-2 flex-wrap">
                        {cut ? (
                          <label className="flex items-center gap-1.5 text-[12px] text-ink-3">
                            Split at
                            <select
                              className="field tabular-nums"
                              style={{ width: 92, paddingTop: 3, paddingBottom: 3 }}
                              value={cut.at}
                              onChange={(e) => splitCol(sp.id, e.target.value)}
                            >
                              {W.splitPoints(sp).map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              const at = W.suggestSplit(w, sp);
                              if (at) splitCol(sp.id, at);
                            }}
                          >
                            <Icon name="split" decorative className="icon-sm" /> Split into two shifts
                          </button>
                        )}
                        {cut ? (
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => unsplit(sp.id)}>
                            Remove
                          </button>
                        ) : null}
                        {!keep[sp.id] ? (
                          canKeepLong ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setKeeping({ id: sp.id, reason: '' })}
                            >
                              Keep as one {h}h shift...
                            </button>
                          ) : (
                            <span className="text-[11.5px] text-ink-3">
                              Only someone who can approve quotes can keep it as one shift.
                            </span>
                          )
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

          <p className="text-[11.5px] text-ink-3 mt-2">
            Twelve patterns cover about 70% of a festival quote. Pick them rather than retyping the times.
          </p>
        </Step>

        {/* 3 - WHO AND WHAT ----------------------------------------------- */}
        <Step n={3} title="Who and what">
          <div className="rounded-[10px] border overflow-hidden" style={{ borderColor: 'var(--surface-line)' }}>
            <div
              className="flex items-stretch border-b"
              style={{ background: 'var(--surface-high)', borderColor: 'var(--surface-line)' }}
              role="tablist"
              aria-label="What is at this place"
            >
              {TABS.map((t) => {
                const on = tab === t.kind;
                const n = pickedIn(t.kind);
                return (
                  <button
                    key={t.kind}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => { setTab(t.kind); setFilter(''); }}
                    className="flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-semibold border-0 cursor-pointer"
                    style={{
                      background: on ? 'var(--surface)' : 'transparent',
                      color: on ? 'var(--ink)' : 'var(--ink-3)',
                      borderBottom: `2px solid ${on ? 'var(--accent)' : 'transparent'}`,
                    }}
                  >
                    {t.label}
                    {n ? (
                      <span
                        className="pill tabular-nums"
                        style={{ background: TONE_BG.info, color: TONE_HEX.info, padding: '0 5px', fontSize: 10.5 }}
                      >
                        {n}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {tab !== 'staff' ? (
              <CatalogueBrowser
                key={tab}
                kind={tab}
                offered={offered.filter((c) => c.kind === tab)}
                query={filter}
                onQuery={setFilter}
                isPicked={isPicked}
                onToggle={togglePicked}
                price={priceTag}
              />
            ) : (
            <>
            <div
              className="flex items-center gap-2 px-2.5 py-1.5 border-b"
              style={{ background: 'var(--surface-high)', borderColor: 'var(--surface-line)' }}
            >
              <span className="text-ink-3">
                <Icon name="search" decorative className="icon-sm" />
              </span>
              <input
                className="flex-1 bg-transparent border-0 outline-none text-[13px] text-ink"
                placeholder={tab === 'staff' ? 'Filter roles' : 'Filter the rate card'}
                aria-label={tab === 'staff' ? 'Filter roles' : 'Filter the rate card'}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
            {/* No inner scroll: every role shows, the dialog itself scrolls. */}
            <div>
              {/* The four columns of the labour rate card, then what the client pays. */}
              <div
                className="flex items-center gap-2.5 px-2.5 py-1.5 border-b text-[11px] font-bold uppercase tracking-wider text-ink-3"
                style={{ borderColor: 'var(--surface-line-soft)' }}
              >
                <span style={{ width: 13 }} />
                <span className="flex-1">Role</span>
                <span className="w-16 text-right">Category</span>
                <span className="w-28 text-right">{new Date(w.start).getFullYear()} {WAGES.framework(W.wageFramework(w)).short} applied</span>
                <span className="w-24 text-right">{new Date(w.start).getFullYear()} pay rate</span>
                <span className="w-24 text-right">Charge</span>
              </div>
              {shown.map((c) => {
                const on = isPicked(c);
                const row = cardRow(c);
                return (
                  <label
                    key={c.id}
                    className="flex items-center gap-2.5 px-2.5 py-1.5 cursor-pointer border-b last:border-b-0"
                    style={{
                      borderColor: 'var(--surface-line-soft)',
                      background: on ? 'var(--accent-soft)' : undefined,
                    }}
                  >
                    <input type="checkbox" checked={on} onChange={() => togglePicked(c)} />
                    <span className="flex-1 text-[13.5px] text-ink">{c.name}</span>
                    <span className="w-16 text-right text-[12.5px] tabular-nums text-ink-2">{row ? row.category : '—'}</span>
                    <span className="w-28 text-right text-[12.5px] tabular-nums text-ink-2">
                      {row && row.uplift != null ? `+${money(row.uplift, { currency: fwCur })}` : '—'}
                    </span>
                    <span className="w-24 text-right text-[12.5px] tabular-nums text-ink">
                      {row ? `${money(row.pay, { currency: fwCur })}/hr` : '—'}
                    </span>
                    <span className="w-24 text-right">{priceTag(c)}</span>
                  </label>
                );
              })}
              {!shown.length ? (
                <p className="text-[13px] text-ink-3 px-2.5 py-3">
                  {filter.trim() ? 'Nothing on the rate card matches that.' : 'Nothing on the rate card to offer here.'}
                </p>
              ) : null}
            </div>
            </>
            )}
          </div>
          <p className="text-[11.5px] text-ink-3 mt-2">
            {TABS.find((t) => t.kind === tab)?.hint}{' '}
            {clientRateNote}
          </p>
        </Step>

        {/* 4 - THE MATRIX ------------------------------------------------- */}
        <Step n={4} title="How many, and on which days">
          {!cols.length && !things.length ? (
            <div className="well p-4 text-center">
              <p className="text-[13px] text-ink-3">Pick the shift patterns worked at this place.</p>
            </div>
          ) : null}
          {cols.length > 0 && !roles.length && !things.length ? (
            <div className="well p-4 text-center">
              <p className="text-[13px] text-ink-3">
                Tick the roles standing here, or the kit that sits here.
              </p>
            </div>
          ) : null}
          {cols.length > 0 && roles.length > 0 ? (
            <>
              <div className="overflow-x-auto rounded-[10px] border" style={{ borderColor: 'var(--surface-line)' }}>
                <table className="w-full text-[12.5px]" style={{ borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: 'var(--surface-high)' }}>
                      <th className="text-left px-2.5 py-2 text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold">
                        Role
                      </th>
                      {cols.map((id) => {
                        const sp = library.find((s) => s.id === id)!;
                        return (
                          <th key={id} className="px-2 py-1.5 align-bottom" style={{ minWidth: 96 }}>
                            <div className="flex flex-col gap-1 items-center">
                              <span className="text-[11.5px] font-semibold text-ink">{sp.name}</span>
                              <span className="text-[10px] text-ink-3 tabular-nums">
                                {sp.start}-{sp.end}
                              </span>
                              <DayDots w={w} days={days[id] || []} onToggle={(d) => toggleDay(id, d)} />
                            </div>
                          </th>
                        );
                      })}
                      {['Shifts', 'Hours', 'Value'].map((h) => (
                        <th
                          key={h}
                          className="text-right px-2.5 py-2 text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold"
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.charge.id} style={{ borderTop: '1px solid var(--surface-line-soft)' }}>
                        <td className="px-2.5 py-1.5 text-ink whitespace-nowrap">{r.charge.name}</td>
                        {cols.map((id) => (
                          <td key={id} className="px-2 py-1.5 text-center">
                            <input
                              type="text"
                              inputMode="numeric"
                              className="field text-center tabular-nums"
                              style={{ width: 46, padding: '4px 0' }}
                              placeholder="-"
                              aria-label={`${r.charge.name}, ${library.find((s) => s.id === id)?.name}`}
                              value={counts[cellKey(id, r.charge.id)] ?? ''}
                              onChange={(e) =>
                                setCounts({
                                  ...counts,
                                  [cellKey(id, r.charge.id)]: e.target.value.replace(/[^0-9]/g, ''),
                                })
                              }
                            />
                          </td>
                        ))}
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-ink-2">{r.shifts || '-'}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-ink-2">
                          {r.hours ? Math.round(r.hours * 10) / 10 : '-'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-ink font-semibold">
                          {r.value ? money(r.value, { pence: false }) : '-'}
                        </td>
                      </tr>
                    ))}
                    <tr style={{ background: 'var(--surface-high)', borderTop: '1px solid var(--surface-line)' }}>
                      <td
                        className="px-2.5 py-2 text-right text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold"
                        colSpan={cols.length + 1}
                      >
                        {/* Named for what this table actually adds up. With kit
                            below it, "Deployment" against the staff subtotal
                            would be a figure the operator could not reconcile
                            with the button. */}
                        {things.length ? 'Staff' : 'Deployment'}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-ink">
                        {staffTotals.shifts}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-ink">
                        {Math.round(staffTotals.hours * 10) / 10}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-ink">
                        {money(staffTotals.value, { pence: false })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-[11.5px] text-ink-3 mt-2">
                A blank cell means that role does not work that pattern here. Click a day square to add or
                remove a day from that pattern.
              </p>
            </>
          ) : null}
          {things.length > 0 ? <ItemTable
              w={w}
              rows={itemRows}
              qtys={qtys}
              setQtys={setQtys}
              subHire={subHire}
              setSubHire={setSubHire}
              hire={hire}
              when={when}
              setWhen={setWhen}
              range={range}
              setRange={setRange}
            /> : null}
        </Step>

        {shortfalls.length ? (
          <div
            className="rounded-[10px] p-3"
            style={{ background: stockBlock ? TONE_BG.critical : TONE_BG.atRisk }}
            role="alert"
          >
            <div className="flex gap-2">
              <span style={{ color: stockBlock ? TONE_HEX.critical : TONE_HEX.atRisk }}>
                <Icon name="alert" decorative className="icon-sm" />
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-[13px] text-ink font-semibold mb-1">
                  Not enough {shortfalls[0].name} in stock
                </p>
                <p className="text-[13px] text-ink-2 leading-relaxed">
                  {HOP.describeShortfall(shortfalls[0], { name: false })}{' '}
                  {stockBlock
                    ? 'This job is already ordered, so the line is a promise rather than a price. Reduce the quantity, or tick sub-hired.'
                    : 'You can still quote it - the shelf is checked again when the job goes to Order.'}
                </p>
                {shortfalls.length > 1 ? (
                  <p className="text-[12px] text-ink-3 mt-1">
                    {countLabel(shortfalls.length - 1, 'other line')} on this deployment{' '}
                    {shortfalls.length === 2 ? 'is' : 'are'} short too.
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {block && (cols.length || roles.length || things.length) ? (
          <div className="rounded-[10px] p-3" style={{ background: TONE_BG.critical }} role="alert">
            <div className="flex gap-2">
              <span style={{ color: TONE_HEX.critical }}>
                <Icon name="alert" decorative className="icon-sm" />
              </span>
              <p className="text-[13px] text-ink-2 leading-relaxed">{block}</p>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );

  if (layout === 'dialog') {
    return (
      <Modal
        title={isVar ? 'Add a deployment as a variation' : 'Add a deployment'}
        width={1080}
        spacious
        onClose={onClose}
        footer={
          <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!!block || !!stockBlock}
            title={block || stockBlock || undefined}
            onClick={commit}
          >
            {lineCount
              ? `${init ? 'Save changes' : `Add ${countLabel(lineCount, 'line')}`} - ${money(totals.value, { pence: false })}`
              : 'Add lines'}
          </button>
          </>
        }
      >
        {body}
      </Modal>
    );
  }

  /* ---------------------------------------------------------- page layout ---
     The steps on the left at full width; on the right a summary that stays in
     view while you scroll; a bar along the bottom with the button and the
     total, so the commit is never a scroll away. */
  const placeLabel =
    placeId === NEW_PLACE ? newPlace.trim() || 'Across the site' : places.find((p) => p.id === placeId)?.name || 'Across the site';
  const kitValue = itemRows.filter((r) => r.charge.kind === 'kit').reduce((n, r) => n + r.value, 0);
  const svcValue = itemValue - kitValue;
  return (
    <div className="pb-4">
      <div className="grid gap-6 items-start" style={{ gridTemplateColumns: 'minmax(0, 1fr) 320px' }}>
        <div className="card p-7">{body}</div>

        <aside className="card p-5 sticky top-4" aria-label="Deployment summary">
          <h2 className="text-[10.5px] uppercase tracking-[0.13em] text-ink-2 font-semibold mb-3">Summary</h2>
          <dl className="space-y-3 text-[13px]">
            <div>
              <dt className="text-[11.5px] text-ink-3">Where</dt>
              <dd className="text-ink font-medium">
                {areaName || 'Unassigned'} <span className="text-ink-3 font-normal">· {placeLabel}</span>
              </dd>
            </div>
            <div>
              <dt className="text-[11.5px] text-ink-3">Shift patterns</dt>
              <dd>
                {cols.length ? (
                  <ul className="mt-1 space-y-0.5">
                    {cols.map((id) => {
                      const sp = library.find((x) => x.id === id);
                      return (
                        <li key={id} className="flex justify-between gap-2">
                          <span className="text-ink">{sp?.name}</span>
                          <span className="text-ink-3 tabular-nums text-[12px]">
                            {sp?.start}-{sp?.end} · {countLabel((days[id] || []).length, 'day')}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <span className="text-ink-3">None picked yet</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-[11.5px] text-ink-3">Staff</dt>
              <dd>
                {rows.length ? (
                  <ul className="mt-1 space-y-0.5">
                    {rows.map((r) => (
                      <li key={r.charge.id} className="flex justify-between gap-2">
                        <span className="text-ink truncate">{r.charge.name}</span>
                        <span className="text-ink-3 tabular-nums text-[12px] whitespace-nowrap">
                          {r.shifts ? `${countLabel(r.shifts, 'shift')} · ${money(r.value, { pence: false })}` : 'no headcount'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-ink-3">No roles ticked</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-[11.5px] text-ink-3">Kit & services</dt>
              <dd>
                {itemRows.length ? (
                  <ul className="mt-1 space-y-0.5">
                    {itemRows.map((r) => (
                      <li key={r.charge.id} className="flex justify-between gap-2">
                        <span className="text-ink truncate">
                          {r.qty ? `${r.qty} × ` : ''}
                          {r.charge.name}
                        </span>
                        <span className="text-ink-3 tabular-nums text-[12px] whitespace-nowrap">
                          {r.qty ? money(r.value, { pence: false }) : 'no qty'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-ink-3">Nothing picked</span>
                )}
              </dd>
            </div>
          </dl>

          <div className="border-t mt-4 pt-3 space-y-1 text-[12.5px]" style={{ borderColor: 'var(--surface-line)' }}>
            <div className="flex justify-between text-ink-2">
              <span>Staff · {countLabel(staffTotals.shifts, 'shift')}, {Math.round(staffTotals.hours * 10) / 10}h</span>
              <span className="tabular-nums">{money(staffTotals.value, { pence: false })}</span>
            </div>
            <div className="flex justify-between text-ink-2">
              <span>Kit</span>
              <span className="tabular-nums">{money(kitValue, { pence: false })}</span>
            </div>
            <div className="flex justify-between text-ink-2">
              <span>Services</span>
              <span className="tabular-nums">{money(svcValue, { pence: false })}</span>
            </div>
            <div className="flex justify-between items-baseline pt-1.5">
              <span className="text-ink font-semibold">This deployment</span>
              <span className="text-[20px] font-bold text-ink tabular-nums">{money(totals.value, { pence: false })}</span>
            </div>
            {init ? (
              <div className="flex justify-between text-ink-3">
                <span>Was</span>
                <span className="tabular-nums">{money(init.view.value, { pence: false })}</span>
              </div>
            ) : null}
          </div>

          {stockBlock || shortfalls.length ? (
            <p
              className="mt-3 text-[12px] rounded-md px-2.5 py-1.5"
              style={{ background: stockBlock ? TONE_BG.critical : TONE_BG.atRisk, color: 'var(--ink-2)' }}
            >
              {countLabel(shortfalls.length, 'kit line')} short on stock{stockBlock ? ' - cannot be added past Order.' : '.'}
            </p>
          ) : null}
        </aside>
      </div>

      <div
        className="sticky bottom-0 z-10 mt-6 -mx-1 px-5 py-3.5 flex items-center justify-end gap-3 rounded-[12px] border"
        style={{ background: 'var(--surface)', borderColor: 'var(--surface-line)', boxShadow: '0 -8px 24px -12px rgba(21, 32, 58, 0.18)' }}
      >
        <span className="mr-auto text-[12.5px] text-ink-3">
          {block && dirty ? block : init ? `Editing ${init.view.area} · ${init.view.placeName} - was ${money(init.view.value, { pence: false })}, now ${money(totals.value, { pence: false })}.` : lineCount ? `${countLabel(lineCount, 'line')} ready to add to the ${isVar ? 'variations' : 'quote'}.` : 'Pick a place, the patterns worked there, and who or what is in it.'}
        </span>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!!block || !!stockBlock}
            title={block || stockBlock || undefined}
            onClick={commit}
          >
            {lineCount
              ? `${init ? 'Save changes' : `Add ${countLabel(lineCount, 'line')}`} - ${money(totals.value, { pence: false })}`
              : 'Add lines'}
          </button>
      </div>
    </div>
  );
}

interface ItemRow {
  charge: Charge;
  qty: number;
  units: number;
  /** The days this item is wanted for, resolved from its phase choice. */
  win: { from: number; to: number };
  sub: boolean;
  value: number;
}

/* ------------------------------------------------------------- when picker ---
   Phases, not two day numbers. "The radios go out with the build crew" is the
   sentence the warehouse already says, and a phase keeps saying it correctly
   after the dates move - two numbers typed today would still read 1-2 when the
   build grows to three days.                                             --- */
function WhenPicker({
  w, id, name, when, setWhen, range, setRange, deployed, win,
}: {
  w: W.Wof;
  id: string;
  name: string;
  when: ItemWhen;
  setWhen: (v: ItemWhen) => void;
  range: { from: string; to: string } | undefined;
  setRange: (v: { from: string; to: string }) => void;
  deployed: { from: number; to: number } | null;
  win: { from: number; to: number };
}) {
  const allDays = W.eventDays(w);
  const dep = deployed || { from: 1, to: allDays };
  const say = (r: { from: number; to: number } | null) =>
    r ? (r.from === r.to ? `day ${r.from}` : `days ${r.from}-${r.to}`) : '';

  // A phase the job does not have is not offered. A one-day job has no build,
  // and an option that resolves to the whole span is a lie in a dropdown.
  const opts: { value: ItemWhen; label: string }[] = [
    { value: 'deployed', label: `As deployed (${say(dep)})` },
    ...(W.phaseWindow(w, 'build')
      ? [{ value: 'build' as ItemWhen, label: `Build (${say(W.phaseWindow(w, 'build'))})` }] : []),
    { value: 'event', label: `Event (${say(W.phaseWindow(w, 'event'))})` },
    ...(W.phaseWindow(w, 'break')
      ? [{ value: 'break' as ItemWhen, label: `Break (${say(W.phaseWindow(w, 'break'))})` }] : []),
    { value: 'whole', label: `Whole job (${say({ from: 1, to: allDays })})` },
    { value: 'custom', label: 'Custom days...' },
  ];

  return (
    <>
      <select
        className="field"
        style={{ minWidth: 178 }}
        aria-label={`When ${name} is wanted`}
        value={when}
        onChange={(e) => setWhen(e.target.value as ItemWhen)}
      >
        {opts.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      {when === 'custom' ? (
        <span className="flex items-center gap-1 mt-1 text-[11px] text-ink-3">
          day
          <input
            type="text"
            inputMode="numeric"
            className="field text-center tabular-nums"
            style={{ width: 40, padding: '2px 0' }}
            aria-label={`${name}, first day`}
            value={range?.from ?? String(win.from)}
            onChange={(e) =>
              setRange({ from: e.target.value.replace(/[^0-9]/g, ''), to: range?.to ?? String(win.to) })
            }
          />
          to
          <input
            type="text"
            inputMode="numeric"
            className="field text-center tabular-nums"
            style={{ width: 40, padding: '2px 0' }}
            aria-label={`${name}, last day`}
            value={range?.to ?? String(win.to)}
            onChange={(e) =>
              setRange({ from: range?.from ?? String(win.from), to: e.target.value.replace(/[^0-9]/g, '') })
            }
          />
        </span>
      ) : null}
      <span className="sr-only" data-item={id} />
    </>
  );
}

/* ------------------------------------------------------ kit and services ---
   The matrix above is people against windows. This is not that table with
   different rows: kit has no window and no headcount, and pretending it does
   is how a radio ends up billed by the hour. One quantity, the days this place
   is worked, and the price that falls out of the two.                    --- */
function ItemTable({
  w,
  rows,
  qtys,
  setQtys,
  subHire,
  setSubHire,
  hire,
  when,
  setWhen,
  range,
  setRange,
}: {
  w: W.Wof;
  rows: ItemRow[];
  qtys: Record<string, string>;
  setQtys: (v: Record<string, string>) => void;
  subHire: Record<string, boolean>;
  setSubHire: (v: Record<string, boolean>) => void;
  hire: { from: number; to: number } | null;
  when: Record<string, ItemWhen>;
  setWhen: (v: Record<string, ItemWhen>) => void;
  range: Record<string, { from: string; to: string }>;
  setRange: (v: Record<string, { from: string; to: string }>) => void;
}) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <div className="mt-3">
      <div className="overflow-x-auto rounded-[10px] border" style={{ borderColor: 'var(--surface-line)' }}>
        <table className="w-full text-[12.5px]" style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: 'var(--surface-high)' }}>
              {['Kit and services here', 'Quantity', 'Wanted', 'Billed', 'Value'].map((h, i) => (
                <th
                  key={h}
                  className={`px-2.5 py-2 text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold ${
                    i === 0 ? 'text-left' : i === 1 ? 'text-center' : 'text-right'
                  }`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.charge.id} style={{ borderTop: '1px solid var(--surface-line-soft)' }}>
                <td className="px-2.5 py-1.5">
                  <span className="block text-ink">{r.charge.name}</span>
                  {r.charge.kind === 'kit' ? (
                    <label className="flex items-center gap-1.5 mt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={r.sub}
                        onChange={(e) => setSubHire({ ...subHire, [r.charge.id]: e.target.checked })}
                      />
                      <span
                        className="text-[11px] text-ink-3 tip"
                        data-tip="Supplied by a third party, so it draws nothing from the yard and can never be short"
                      >
                        Sub-hired - not from the yard
                      </span>
                    </label>
                  ) : null}
                </td>
                <td className="px-2 py-1.5 text-center">
                  <input
                    type="text"
                    inputMode="numeric"
                    className="field text-center tabular-nums"
                    style={{ width: 56, padding: '4px 0' }}
                    placeholder="-"
                    aria-label={`${r.charge.name}, quantity`}
                    value={qtys[r.charge.id] ?? ''}
                    onChange={(e) =>
                      setQtys({ ...qtys, [r.charge.id]: e.target.value.replace(/[^0-9]/g, '') })
                    }
                  />
                </td>
                <td className="px-2 py-1.5">
                  <WhenPicker
                    w={w}
                    id={r.charge.id}
                    name={r.charge.name}
                    when={when[r.charge.id] || 'deployed'}
                    setWhen={(v) => setWhen({ ...when, [r.charge.id]: v })}
                    range={range[r.charge.id]}
                    setRange={(v) => setRange({ ...range, [r.charge.id]: v })}
                    deployed={hire}
                    win={r.win}
                  />
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums text-ink-2">
                  {r.charge.unit === 'each'
                    ? 'once'
                    : `${r.units} ${r.charge.unit}${r.units === 1 ? '' : 's'}`}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums text-ink font-semibold">
                  {r.value ? money(r.value, { pence: false }) : '-'}
                </td>
              </tr>
            ))}
            <tr style={{ background: 'var(--surface-high)', borderTop: '1px solid var(--surface-line)' }}>
              <td
                className="px-2.5 py-2 text-right text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold"
                colSpan={4}
              >
                Kit and services
              </td>
              <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-ink">
                {money(total, { pence: false })}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-[11.5px] text-ink-3 mt-2">
        {hire
          ? `"As deployed" is days ${hire.from} to ${hire.to} - the days this place is worked.`
          : `"As deployed" is the whole ${countLabel(W.eventDays(w), 'day')} of the job.`}{' '}
        Say when each item is wanted and the warehouse picks it in that wave, rather than pulling
        everything on the first day.
      </p>
    </div>
  );
}

/** A numbered step. The number is the order of work, not decoration. */
function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="flex items-center gap-2 mb-3.5">
        <span
          className="grid place-items-center text-[10.5px] font-semibold text-white rounded-[4px]"
          style={{ width: 17, height: 17, background: 'var(--accent)' }}
          aria-hidden="true"
        >
          {n}
        </span>
        <h3 className="text-[10.5px] uppercase tracking-[0.13em] text-ink-2 font-semibold">{title}</h3>
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------ copy to places ---
   The strongest repetition on a real quote is one pattern across many car
   parks: `06:00-15:00` appears at twelve different places on the Reading
   sheet.

   Copy AFTER verify, deliberately. Making step 1 of the builder a multi-select
   of places would generate a places x windows x roles matrix full of cells
   that were never real, and deleting seven wrong lines is worse work than
   adding eleven right ones. Here the operator duplicates a block they have
   already checked.                                                      --- */

export function CopyDeploymentDialog({
  w,
  deploymentKey,
  onClose,
}: {
  w: W.Wof;
  deploymentKey: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const view = W.deployments(w).find((d) => d.key === deploymentKey);
  const [area, setArea] = useState(view?.area ?? '');
  const [newArea, setNewArea] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [newPlace, setNewPlace] = useState('');

  useEffect(() => {
    if (!view) onClose();
  }, [view, onClose]);

  if (!view) return null;

  /* '' stands for "across the site", which has no place of its own. */
  const sourcePlace = view.placeId || '';
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const all = W.deployments(w);
  const areas = [...new Set([view.area, ...all.map((d) => d.area)])];
  // Typed over an area the job already has: use that one, so a capital letter
  // does not split the band in two on the client's document.
  const typedArea = areas.find((a) => same(a, newArea)) ?? newArea.trim();
  const toArea = area === NEW_AREA ? typedArea : area;
  const sameArea = toArea === view.area;

  // Only the block being copied is ruled out, and only in its own area.
  const places = [
    ...(sourcePlace ? [] : [{ id: '', name: view.placeName }]),
    ...(w.places || []),
  ].filter((pl) => !(sameArea && pl.id === sourcePlace));
  const here = (placeId: string) => all.find((d) => d.area === toArea && (d.placeId || '') === placeId);

  const typedPlace = newPlace.trim() ? (w.places || []).find((pl) => same(pl.name, newPlace)) : undefined;
  const typedIsSource = sameArea && !!typedPlace && typedPlace.id === sourcePlace;
  const ticked = places.filter((pl) => picked.includes(pl.id));
  /* Kit the place already has is not copied again, so each target is worth
     what it will really gain. */
  const target = (name: string, placeId: string | null) => {
    const items = toArea ? W.itemsToCopy(w, view, toArea, placeId) : view.items;
    return {
      name,
      skipped: view.items.length - items.length,
      value: view.staffValue + items.reduce((n, l) => n + W.lineValue(l), 0),
    };
  };
  const targets = [
    ...ticked.map((pl) => target(pl.name, pl.id || null)),
    ...(newPlace.trim() && !typedIsSource && !ticked.some((pl) => pl.id === typedPlace?.id)
      ? [typedPlace ? target(typedPlace.name, typedPlace.id) : { name: newPlace.trim(), skipped: 0, value: view.value }]
      : []),
  ];
  const names = targets.map((t) => t.name);
  const total = targets.reduce((n, t) => n + t.value, 0);

  const toggle = (id: string) =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /* Another area usually means the same place in it, so that is ticked - until
     the operator has picked something themselves. */
  const pickArea = (next: string) => {
    setArea(next);
    if (next === view.area) setPicked((prev) => prev.filter((id) => id !== sourcePlace));
    else if (!picked.length && !newPlace.trim()) setPicked([sourcePlace]);
  };

  const block = !toArea
    ? 'Name the new area.'
    : typedIsSource
      ? 'That is the place you are copying from. Name another place, or choose another area.'
      : !names.length
        ? 'Choose at least one place.'
        : null;

  const commit = () => {
    if (block) return;
    const ids: (string | null)[] = ticked.map((pl) => pl.id || null);
    if (newPlace.trim()) ids.push(W.addPlace(w, newPlace).id);
    const made = W.copyDeploymentToPlaces(w, deploymentKey, ids, ROLES.actingActor(), toArea);
    onClose();
    toast(
      made.length
        ? `Copied to ${toArea}: ${names.join(', ')}. ${countLabel(made.length, 'line')} added.`
        : 'Nothing was copied.',
      { tone: made.length ? 'healthy' : 'critical' },
    );
  };

  return (
    <Modal
      title="Copy this deployment"
      width={520}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!!block} title={block || undefined} onClick={commit}>
            {names.length ? `Copy - ${money(total, { pence: false })}` : 'Copy'}
          </button>
        </>
      }
    >
      <div className="well p-3 mb-4">
        <dl className="grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-3">From area</dt>
            <dd className="text-[13.5px] font-semibold text-ink break-words">{view.area}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Place</dt>
            <dd className="text-[13.5px] font-semibold text-ink break-words">{view.placeName}</dd>
          </div>
        </dl>
        <p className="text-[12px] text-ink-3 mt-2">
          {countLabel(view.columns.length, 'shift pattern')} · {countLabel(view.lines.length, 'staff line')} ·{' '}
          {countLabel(view.shifts, 'shift')} ·{' '}
          {view.items.length
            ? `staff ${money(view.staffValue, { pence: false })} + kit and services ${money(view.itemValue, { pence: false })}`
            : money(view.value, { pence: false })}
        </p>
      </div>

      <label className="block">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Copy into area</span>
        <select className="field" value={area} onChange={(e) => pickArea(e.target.value)}>
          {areas.map((a) => (
            <option key={a} value={a}>
              {a}
              {a === view.area ? ' (same area)' : ''}
            </option>
          ))}
          <option value={NEW_AREA}>+ New area...</option>
        </select>
      </label>
      {area === NEW_AREA ? (
        <input
          className="field mt-2"
          aria-label="Name the new area"
          placeholder="Name the area, e.g. White car parks"
          autoFocus
          value={newArea}
          onChange={(e) => setNewArea(e.target.value)}
        />
      ) : null}

      <fieldset className="min-w-0 mt-4">
        <legend className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
          {places.length ? 'At which places?' : 'At which place?'}
        </legend>
        {places.length ? (
          <div
            className="rounded-[10px] border overflow-hidden mb-2"
            style={{ borderColor: 'var(--surface-line)' }}
          >
            {places.map((pl) => (
              <label
                key={pl.id}
                className="flex items-center gap-2.5 px-3 py-2 cursor-pointer border-b last:border-b-0"
                style={{
                  borderColor: 'var(--surface-line-soft)',
                  background: picked.includes(pl.id) ? 'var(--accent-soft)' : undefined,
                }}
              >
                <input type="checkbox" checked={picked.includes(pl.id)} onChange={() => toggle(pl.id)} />
                <span className="flex-1 min-w-0 text-[13.5px] text-ink break-words">{pl.name}</span>
                {here(pl.id) ? (
                  <span className="text-[12px] text-ink-3 text-right">
                    {here(pl.id)!.lines.length ? 'already has staff, adds to them' : 'already has kit'}
                  </span>
                ) : null}
              </label>
            ))}
          </div>
        ) : null}
        <input
          className="field"
          aria-label="New place"
          placeholder={`${places.length ? 'Or a new place' : 'New place'}, e.g. Gravel Track`}
          value={newPlace}
          onChange={(e) => setNewPlace(e.target.value)}
        />
      </fieldset>

      {names.length && toArea ? (
        <div className="well p-3 mt-4" aria-live="polite">
          <div className="text-[12px] text-ink-3 mb-1">Will be added to the quote as</div>
          {targets.map((t) => (
            <div key={t.name} className="text-[13px] text-ink break-words">
              {toArea} <span className="text-ink-3">›</span> <strong>{t.name}</strong>
              {t.skipped ? (
                <div className="text-[12px] text-ink-2">
                  {t.skipped === view.items.length ? 'Staff only: its' : 'Some'} kit and services are already there
                  and will not be copied again.
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className={`text-[12px] mt-2 ${typedIsSource ? 'text-status-critical' : 'text-ink-3'}`}>
          {typedIsSource
            ? block
            : 'Same patterns, roles, days, headcounts and kit. You can change the counts in the quote afterwards.'}
        </p>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------- clone last year ---
   Reading 2026 is Reading 2025 with new dates and adjusted counts. This is the
   largest single saving in the whole model, and it is one dialog with a list in
   it.                                                                     --- */

export function CloneDeploymentsDialog({ w, onClose }: { w: W.Wof; onClose: () => void }) {
  const toast = useToast();
  const sources = W.cloneSources(w);
  const [fromId, setFromId] = useState(sources[0]?.id || '');
  const from = sources.find((x) => x.id === fromId);

  /* What it would land as, worked out before the operator commits. Days are
     remapped through their PHASE, so a shorter run genuinely loses days rather
     than folding two of them onto one. */
  const preview = from
    ? (() => {
        let kept = 0;
        let dropped = 0;
        (from.patterns || []).forEach((pat) =>
          pat.days.forEach((d) => (W.remapDay(from, w, d) === null ? dropped++ : kept++)),
        );
        return { blocks: W.deployments(from).length, kept, dropped };
      })()
    : null;

  return (
    <Modal
      title="Start from a previous job"
      width={560}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!from}
            onClick={() => {
              if (!from) return;
              const r = W.cloneDeployments(from, w, ROLES.actingActor());
              onClose();
              toast(
                r.lines
                  ? `Copied ${countLabel(r.lines, 'line')} from ${from.ref} - ${money(r.value, { pence: false })}.` +
                    (r.droppedDays ? ` ${countLabel(r.droppedDays, 'day')} had nowhere to land on this run.` : '')
                  : 'Nothing was copied.',
                { tone: r.lines ? 'healthy' : 'critical' },
              );
            }}
          >
            Copy the deployments
          </button>
        </>
      }
    >
      {!sources.length ? (
        <p className="text-[13px] text-ink-2 leading-relaxed">
          This client has no earlier job with deployments on it. Build the first one and next year starts from
          this quote.
        </p>
      ) : (
        <>
          <p className="text-[13px] text-ink-2 leading-relaxed mb-4">
            Areas, places, shift patterns, roles and headcounts, copied across.{' '}
            <strong className="text-ink">Priced at today&rsquo;s rate card</strong>, not last year&rsquo;s, and
            days are matched by phase - build stays build, event day 3 stays event day 3.
          </p>

          <label className="block mb-3">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Copy from</span>
            <select className="field" value={fromId} onChange={(e) => setFromId(e.target.value)}>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.ref} - {s.title}
                </option>
              ))}
            </select>
          </label>

          {from && preview ? (
            <div className="well p-3">
              <p className="text-[13px] text-ink">
                {countLabel(preview.blocks, 'deployment')} · {countLabel(preview.kept, 'day')} of cover lands
                on this run
              </p>
              <p className="text-[12px] text-ink-3 mt-0.5">
                {from.title} runs {W.phaseSummary(from) || countLabel(W.eventDays(from), 'day')}; this job runs{' '}
                {W.phaseSummary(w) || countLabel(W.eventDays(w), 'day')}.
              </p>
              {preview.dropped ? (
                <p className="text-[12px] mt-1.5" style={{ color: TONE_HEX.atRisk }}>
                  {countLabel(preview.dropped, 'day')} of cover has nowhere to land and will be dropped. Check
                  those blocks afterwards.
                </p>
              ) : null}
            </div>
          ) : null}

          {W.deployments(w).length ? (
            <p className="text-[12px] text-ink-3 mt-3">
              This quote already has {countLabel(W.deployments(w).length, 'deployment')}. Copying adds to them
              rather than replacing them.
            </p>
          ) : null}
        </>
      )}
    </Modal>
  );
}

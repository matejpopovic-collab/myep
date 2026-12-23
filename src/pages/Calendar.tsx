/* ============================================================================
   EVENT CALENDAR — bidirectional with the WOF
   ----------------------------------------------------------------------------
   Briefing §2.3 and §3. The two requirements that make this screen different
   from an ordinary calendar:

     1. "Events appear before a WOF exists." The calendar is driven by the EVENT
        SCHEDULES reference dataset, not by WOFs. A known recurring event is on
        here whether or not anyone has raised paperwork — and if the lead time
        on its trigger rule has passed with no WOF, it is flagged.

     2. "When a WOF is raised and progresses, the calendar entry updates
        automatically." Status is derived from the WOF stage, never stored
        twice: no WOF / in progress / quote sent / confirmed / complete.

   Filterable by manager, per the briefing.

   AND ONE MORE, ADDED LATER
   -------------------------
   The calendar is the only work-order-shaped screen a warehouse role keeps, so
   it is also the screen where a withheld capability could be handed back by
   accident. Everything on here that is really the WORK ORDER — its status, its
   reference, its documents, its value, the link that opens it and the button
   that raises one — is behind `wof.view`. What is left without it is the thing
   the warehouse actually came for: what is on, where, and when. `showWof` is
   threaded down rather than re-asked per component so there is one answer per
   render and the month, the list and the day dialog cannot disagree.
   ========================================================================== */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Icon } from '@/components/Icon';
import {
  CoverageBar, EmptyState, Kpi, PageHeader, Pill, Provenance, SearchField, Segmented,
} from '@/components/primitives';
import { DataTable, type Column } from '@/components/DataTable';
import { ClientLink, DocChip, ManagerChip, StagePill } from '@/components/wof-ui';
import { Modal } from '@/components/Modal';
import { useToast } from '@/components/Toast';
import * as SD from '@/lib/standarddocs';
import { TONE_BG, TONE_HEX, TONE_LINE } from '@/lib/status';
import { countLabel, dayDiff, fmtDate, fmtDateFull, fmtRange, money, timing } from '@/lib/format';
import { coverageTone } from '@/lib/coverage';
import { JOB_TYPES, MANAGERS, NOW, client as clientById, jobType } from '@/data/db';
import type { Tone } from '@/data/types';
import * as ROLES from '@/lib/roles';
import * as W from '@/lib/wof';
import * as WINDOW from '@/lib/wofwindow';
import { useEventsVersion, useRolesVersion, useSchedulesVersion, useWofVersion } from '@/lib/useStore';

type View = 'month' | 'list';

/** What the acting role may open from here. Read once per render, passed down. */
interface Access {
  showWof: boolean;
  showStaffing: boolean;
}

/**
 * Can this role open anything about this entry?
 *
 * Every entry opens the same summary, which names the WOF and the staffing
 * event side by side. The click used to pick a page itself — the event if there
 * was one, else the WOF — so two chips that looked alike led to two different
 * screens and the reader had no way to tell which.
 */
const canOpen = (a: Access): boolean => a.showWof || a.showStaffing;

/** Carried on links out of the calendar so the menu and breadcrumb stay on it. */
const FROM_CALENDAR = { from: 'calendar' };

const rowKey = (r: W.CalendarRow): string => r.scheduleId || r.wof?.id || r.event?.id || r.name;

/** Short of people, and not over yet — nobody can fill a shift that has been. */
const isUnderstaffed = (r: W.CalendarRow): boolean =>
  !!r.coverage && r.coverage.gap > 0 && new Date(r.end) >= NOW;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const LEGEND: [string, Tone, string][] = [
  ['No WOF', 'critical', 'A known event with no paperwork raised. The calendar shows it anyway — that is the point.'],
  ['In progress', 'atRisk', 'A WOF exists and is being worked up. Not yet priced or sent.'],
  ['Quote sent', 'info', 'Priced and with the client. Awaiting a digital signature.'],
  ['Confirmed', 'healthy', 'Signed and ordered. Shifts now exist in the staffing tool.'],
  ['Complete', 'neutral', 'Delivered and invoiced.'],
];

export default function CalendarPage() {
  const navigate = useNavigate();
  useWofVersion();
  // The register drives this screen, so a new entry has to redraw the month.
  useSchedulesVersion();
  // Events built in Staffing are on here too, and so are their headcounts.
  useEventsVersion();
  // …and switching who you are acting as has to redraw it too, or the screen
  // keeps the last person's permissions until something else happens to change.
  useRolesVersion();

  const showWof = ROLES.can('wof.view');
  const access: Access = { showWof, showStaffing: ROLES.can('staffing.view') };

  const [view, setView] = useState<View>(() => {
    try {
      return (localStorage.getItem('eprosta.cal.view') as View) || 'month';
    } catch {
      return 'month';
    }
  });
  // Opens on the month you are actually in. This was pinned to August 2026,
  // which was fine while the clock was frozen there and wrong the moment it
  // became real: the calendar opened on a grid a month adrift of its own data.
  const [month, setMonth] = useState(() => new Date(NOW.getFullYear(), NOW.getMonth(), 1));
  const [owner, setOwner] = useState('all');
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const [clientId, setClientId] = useState('all');
  const [shortOnly, setShortOnly] = useState(false);
  const [raising, setRaising] = useState<W.CalendarRow | null>(null);
  const [opened, setOpened] = useState<W.CalendarRow | null>(null);
  const peek = usePeek();
  const [day, setDay] = useState<{ day: Date; events: W.CalendarRow[] } | null>(null);

  const q = query.trim().toLowerCase();
  const allRows = W.calendarRows();
  // Only clients with something on the calendar: the full account list is
  // mostly names that would filter to an empty month.
  const clients = [...new Set(allRows.map((r) => r.clientId))]
    .map((id) => clientById(id))
    .filter((c): c is NonNullable<typeof c> => !!c)
    .sort((a, b) => a.name.localeCompare(b.name));
  const matching = allRows.filter((r) => {
    if (clientId !== 'all' && r.clientId !== clientId) return false;
    if (owner !== 'all' && r.ownerId !== owner) return false;
    if (status !== 'all' && r.status.id !== status) return false;
    if (q) {
      const c = clientById(r.clientId);
      if (!`${r.name} ${c ? c.name : ''} ${r.venue}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });
  const shortCount = matching.filter(isUnderstaffed).length;
  const rows = shortOnly ? matching.filter(isUnderstaffed) : matching;

  const noWof = rows.filter((r) => !r.wof);
  const overdue = rows.filter((r) => r.wofOverdue);
  const confirmed = rows.filter((r) => r.status.id === 'confirmed');
  const confirmedValue = confirmed.reduce((s, r) => s + (r.value || 0), 0);
  // The "when" summary for a role that gets no pipeline figures: an event is in
  // the next week if it starts within seven days or is already running.
  const soon = rows.filter((r) => dayDiff(NOW, r.end) >= 0 && dayDiff(NOW, r.start) <= 7);

  const openRaise = (r: W.CalendarRow) => setRaising(r);

  return (
    <>
      <PageHeader
        title="Event calendar"
        subtitle={
          showWof
            ? 'Every known event, whether or not a WOF exists for it. Status comes from the WOF, so this view and the pipeline can never disagree.'
            : 'Every known event, with its dates and venue. The work order behind a job is the office\u2019s screen; this one answers what is on and when.'
        }
        actions={
          <>
            {ROLES.can('schedules.view') ? (
              <Link className="btn btn-secondary" to="/schedules">
                <Icon name="settings" decorative /> Schedule event
              </Link>
            ) : null}
            {showWof ? (
              <button type="button" className="btn btn-primary" onClick={() => navigate('/wofs')}>
                <Icon name="plus" decorative /> Raise WOF
              </button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap gap-3 mb-5">
        {showWof ? (
          <>
              <Kpi
                label="Events with no WOF"
                value={String(noWof.length)}
                sub={overdue.length ? `${overdue.length} past their trigger lead time` : 'All within lead time'}
                tone={overdue.length ? 'critical' : noWof.length ? 'atRisk' : 'healthy'}
              />
              <Kpi
                label="Confirmed"
                value={String(confirmed.length)}
                sub={`${money(confirmedValue, { compact: true })} of confirmed work`}
                tone="healthy"
              />
              <Kpi
                label="Awaiting signature"
                value={String(rows.filter((r) => r.status.id === 'quote-sent').length)}
                sub="Quoted, not yet signed"
                tone="info"
              />
              <Kpi label="On the calendar" value={String(rows.length)} sub="Scheduled events in the register" tone="neutral" />
          </>
        ) : (
          <>
            <Kpi label="On the calendar" value={String(rows.length)} sub="Scheduled events in the register" tone="neutral" />
            <Kpi
              label="On in the next 7 days"
              value={String(soon.length)}
              sub="Running now or starting within a week"
              tone={soon.length ? 'info' : 'neutral'}
            />
          </>
        )}
      </div>

      {showWof && overdue.length ? (
        <div className="card p-3.5 mb-5" style={{ background: TONE_BG.critical, borderColor: TONE_LINE.critical }}>
          <div className="flex items-start gap-2.5">
            <span style={{ color: TONE_HEX.critical, marginTop: 1 }}>
              <Icon name="alert" decorative />
            </span>
            <div className="flex-1">
              <div className="text-[13px] font-semibold text-ink mb-1">
                {overdue.length} event{overdue.length > 1 ? 's have' : ' has'} passed the lead time on its
                trigger rule with no WOF raised
              </div>
              <div className="text-[13px] text-ink-2 leading-relaxed">
                {overdue.map((r, i) => (
                  <span key={rowKey(r)}>
                    {i ? ' · ' : ''}
                    <button
                      type="button"
                      className="text-accent no-underline hover:underline bg-transparent border-0 p-0 cursor-pointer font-inherit"
                      onClick={() => openRaise(r)}
                    >
                      {r.name}
                    </button>{' '}
                    <span className="text-ink-3">
                      ({fmtDate(r.start)}, WOF was due {r.wofDueBy ? fmtDate(r.wofDueBy) : '—'})
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2.5 mb-5">
        <SearchField value={query} onChange={setQuery} placeholder="Filter events…" ariaLabel="Filter calendar" />

        <label className="sr-only" htmlFor="client">
          Filter by client
        </label>
        <select
          className="field w-auto max-w-[210px]"
          id="client"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
        >
          <option value="all">All clients</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <label className="sr-only" htmlFor="owner">
          Filter by manager
        </label>
        <select className="field w-auto" id="owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="all">All managers</option>
          {MANAGERS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>

        {showWof ? (
          <>
            <label className="sr-only" htmlFor="status">
              Filter by WOF status
            </label>
            <select className="field w-auto" id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              {[
                ['no-wof', 'No WOF'],
                ['in-progress', 'In progress'],
                ['quote-sent', 'Quote sent'],
                ['confirmed', 'Confirmed'],
                ['complete', 'Complete'],
              ].map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </>
        ) : null}

        <button
          type="button"
          className={`btn ${shortOnly ? 'btn-primary' : 'btn-secondary'}`}
          aria-pressed={shortOnly}
          title="Show only jobs that still need people. Finished jobs are left out."
          onClick={() => setShortOnly((v) => !v)}
        >
          <Icon name="users" decorative /> Understaffed · {shortCount}
        </button>

        <div className="flex-1" />

        {view === 'month' ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="btn btn-secondary btn-sm mr-1"
              onClick={() => {
                // Read at the click, not from NOW: a tab left open overnight
                // should still land on the right month.
                const t = new Date();
                setMonth(new Date(t.getFullYear(), t.getMonth(), 1));
              }}
            >
              Today
            </button>
            <button
              type="button"
              className="btn-icon"
              aria-label="Previous month"
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
            >
              <Icon name="chevronLeft" decorative />
            </button>
            <span className="text-[13.5px] font-semibold text-ink w-32 text-center">
              {MONTH_NAMES[month.getMonth()]} {month.getFullYear()}
            </span>
            <button
              type="button"
              className="btn-icon"
              aria-label="Next month"
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
            >
              <Icon name="chevronRight" decorative />
            </button>
          </div>
        ) : null}

        <Segmented<View>
          ariaLabel="Calendar view"
          value={view}
          onChange={(v) => {
            setView(v);
            try {
              localStorage.setItem('eprosta.cal.view', v);
            } catch {
              /* private mode */
            }
          }}
          options={[
            ['month', 'Month'],
            ['list', 'List'],
          ]}
        />
      </div>

      {view === 'month' ? (
        <MonthView
          rows={rows}
          month={month}
          access={access}
          peek={peek}
          onRaise={openRaise}
          onDay={(day, events) => setDay({ day, events })}
        />
      ) : (
        <ListView rows={rows} access={access} onOpen={setOpened} onRaise={openRaise} />
      )}

      <div className="card p-4 mt-5">
        {/* No status colour on the chips means no status legend: a key to a
            scale that is not on the screen is worse than no key. Build and
            break days stay for everyone — that is a "when", and it is the
            difference between a van loaded on the right morning and the wrong
            one. */}
        {showWof ? (
          <>
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-2.5">Status legend</div>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {LEGEND.map(([l, t, hint]) => (
                <span key={l} className="inline-flex items-center gap-2 tip" tabIndex={0} data-tip={hint}>
                  <Pill label={l} tone={t} hint={false} />
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-2 mt-3 text-[12px] text-ink-2">
              <span className="inline-flex items-center gap-1.5">
                <Icon name="fileText" decorative className="icon-sm" /> Has a WOF
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Icon name="users" decorative className="icon-sm" /> Has staffing
              </span>
            </div>
          </>
        ) : null}

        {/* Phase sits under status rather than beside it: they are two
            different questions about the same chip, and one row of eight
            reads as one scale with eight steps. */}
        <div
          className={`text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-2.5 ${showWof ? 'mt-4' : ''}`}
        >
          Build &amp; break days
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-[12px] text-ink-2">
          <span className="inline-flex items-center gap-2">
            <span
              className="rounded px-1.5 py-0.5 text-[11px]"
              style={{ background: TONE_BG.healthy, color: TONE_HEX.healthy }}
            >
              Event day
            </span>
            <span className="text-ink-3">Filled — the event itself.</span>
          </span>
          <span className="inline-flex items-center gap-2">
            <span
              className="rounded px-1.5 py-0.5 text-[11px]"
              style={{
                color: TONE_HEX.healthy,
                boxShadow: `inset 0 0 0 1px ${TONE_LINE.healthy}`,
              }}
            >
              ▲ Build day
            </span>
            <span className="text-ink-3">Outlined — before the event.</span>
          </span>
          <span className="inline-flex items-center gap-2">
            <span
              className="rounded px-1.5 py-0.5 text-[11px]"
              style={{
                color: TONE_HEX.healthy,
                boxShadow: `inset 0 0 0 1px ${TONE_LINE.healthy}`,
              }}
            >
              ▼ Break day
            </span>
            <span className="text-ink-3">Outlined — breaking down after.</span>
          </span>
          <span className="text-ink-3">
            {showWof
              ? 'Set on the WOF. A job with no build or break days is all event days.'
              : 'Set by the office. A job with no build or break days is all event days.'}
          </span>
        </div>
      </div>

      {peek.at ? (
        <PeekCard
          key={rowKey(peek.at.row)}
          at={peek.at}
          peek={peek}
          access={access}
          onRaise={(r) => {
            peek.close();
            openRaise(r);
          }}
        />
      ) : null}
      {opened ? (
        <EntryDialog
          r={opened}
          access={access}
          onClose={() => setOpened(null)}
          onRaise={(r) => {
            setOpened(null);
            openRaise(r);
          }}
        />
      ) : null}
      {raising ? <RaiseDialog r={raising} onClose={() => setRaising(null)} /> : null}
      {day ? (
        <DayDialog
          day={day.day}
          events={day.events}
          access={access}
          onClose={() => setDay(null)}
          onOpen={(r) => {
            setDay(null);
            setOpened(r);
          }}
        />
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------- day kind --
   A job's span is not all the same kind of day. A festival sold 4 -> 10 Sep is
   two build days, four event days and one breakdown day, and a calendar that
   paints all seven the same is the reason an operator books a crew for a day
   nobody is on site.

   Phase is drawn as a TEXTURE, not a colour. Colour on this screen already
   means WOF status and has a legend saying so; a second colour system on the
   same chip would leave a green build day and a green event day arguing about
   which green means what. So the status tone still fills the chip and the
   phase changes its edge: event days solid, build and break days hollowed out
   and marked, which also reads on a greyscale print and to anyone who does not
   separate the tones. ------------------------------------------------------ */

const PHASE_MARK: Record<W.DayKind, string> = { build: '▲', event: '', break: '▼' };
const PHASE_WORD: Record<W.DayKind, string> = {
  build: 'Build day',
  event: 'Event day',
  break: 'Break day',
};

/** The chip for one job on one day, phase included. */
function DayChip({
  row,
  kind,
  access,
  offerRaise,
  peek,
  onRaise,
}: {
  row: W.CalendarRow;
  kind: W.DayKind | null;
  access: Access;
  /** Whether this is the one chip of the run that carries the + WOF button. */
  offerRaise: boolean;
  peek: Peek;
  onRaise: (r: W.CalendarRow) => void;
}) {
  const { showWof } = access;
  // Colour on this chip means WOF status. Without the capability there is no
  // status to mean, so the chip goes neutral rather than keeping a colour whose
  // key has been taken off the screen.
  const tone = showWof ? row.status.tone : 'neutral';
  const off = kind === 'build' || kind === 'break';

  // A build or break day keeps the status colour but loses the fill, so the
  // event days of a run are the ones that read as solid blocks at a glance.
  const style = off
    ? {
        background: 'transparent',
        color: TONE_HEX[tone],
        boxShadow: `inset 0 0 0 1px ${TONE_LINE[tone]}`,
      }
    : { background: TONE_BG[tone], color: TONE_HEX[tone] };

  const staffed =
    row.coverage && row.coverage.required > 0
      ? ` · ${row.coverage.filled}/${row.coverage.required} staffed`
      : '';
  const tip = showWof
    ? `${row.name} — ${row.status.label}` +
      (kind ? ` · ${PHASE_WORD[kind]}` : '') +
      staffed
    : `${row.name}${kind ? ` · ${PHASE_WORD[kind]}` : ''}${row.venue ? ` · ${row.venue}` : ''}`;

  const body = (
    <>
      <span className="flex-1 min-w-0 truncate">
        {kind && PHASE_MARK[kind] ? (
          <span aria-hidden="true" className="mr-1 opacity-70">
            {PHASE_MARK[kind]}
          </span>
        ) : null}
        {row.name}
        {/* The mark is decorative, so the words carry the meaning for a screen
            reader rather than a triangle it would read as punctuation. */}
        {off ? <span className="sr-only"> — {PHASE_WORD[kind!]}</span> : null}
      </span>
      {/* What exists behind this entry, said on the entry. */}
      {showWof && row.wof ? (
        <span className="shrink-0 inline-flex opacity-75">
          <Icon name="fileText" decorative className="w-3 h-3" />
          <span className="sr-only"> Has a WOF.</span>
        </span>
      ) : null}
      {showWof && row.event ? (
        <span className="shrink-0 inline-flex opacity-75">
          <Icon name="users" decorative className="w-3 h-3" />
          <span className="sr-only"> Has staffing.</span>
        </span>
      ) : null}
    </>
  );

  const cls =
    'flex items-center gap-1 w-full text-left rounded px-1.5 py-1 text-[11px] leading-tight tip';

  // Nothing this role may open: the chip is a label, not a control,
  // and rendering it as one keeps it out of the tab order instead of offering a
  // click that would bounce off the route guard.
  if (!canOpen(access)) {
    return (
      <span className={cls} tabIndex={0} data-tip={tip} style={style}>
        {body}
      </span>
    );
  }

  const chip = (
    <button
      type="button"
      // No tooltip here: the card says everything it did, and two things
      // appearing on one hover would sit on top of each other.
      className={`${cls.replace(' tip', '')} border-0 cursor-pointer`}
      style={style}
      aria-haspopup="dialog"
      onPointerEnter={(e) => {
        // Touch fires this too, just before the tap; the tap opens it.
        if (e.pointerType === 'mouse') peek.hover(row, kind, e.currentTarget);
      }}
      onPointerLeave={peek.leave}
      onClick={(e) => peek.pin(row, kind, e.currentTarget)}
    >
      {body}
    </button>
  );

  if (!offerRaise) return chip;
  return (
    <div>
      {chip}
      <button
        type="button"
        className="mt-0.5 px-1.5 py-0.5 text-[11px] font-semibold text-accent hover:underline bg-transparent border-0 cursor-pointer"
        aria-label={`Raise a WOF for ${row.name}`}
        onClick={() => onRaise(row)}
      >
        + WOF
      </button>
    </div>
  );
}

/* ---------------------------------------------------------- month view -- */

function MonthView({
  rows,
  month,
  access,
  peek,
  onRaise,
  onDay,
}: {
  rows: W.CalendarRow[];
  month: Date;
  access: Access;
  peek: Peek;
  onRaise: (r: W.CalendarRow) => void;
  onDay: (day: Date, events: W.CalendarRow[]) => void;
}) {
  const y = month.getFullYear();
  const m = month.getMonth();
  const first = new Date(y, m, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday-first
  const gridStart = new Date(y, m, 1 - startOffset);

  const cells = Array.from({ length: 42 }, (_, i) => {
    const day = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const dayEnd = new Date(day);
    dayEnd.setHours(23, 59, 59);
    return {
      day,
      inMonth: day.getMonth() === m,
      events: rows.filter((r) => new Date(r.start) <= dayEnd && new Date(r.end) >= day),
      isToday: dayDiff(day, NOW) === 0,
    };
  });

  // + WOF goes on ONE chip per job, not on every day it runs: a sixteen-day
  // job is one piece of missing paperwork, not sixteen. The first day of it
  // that is actually drawn, preferring the month being looked at.
  const raiseAt = new Map<string, number>();
  if (access.showWof) {
    [true, false].forEach((inMonth) =>
      cells.forEach((c, i) => {
        if (c.inMonth !== inMonth) return;
        c.events.slice(0, 3).forEach((r) => {
          if (!r.wof && !raiseAt.has(rowKey(r))) raiseAt.set(rowKey(r), i);
        });
      }),
    );
  }

  return (
    <div className="card overflow-hidden">
      <div className="grid grid-cols-7 border-b border-surface-line">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="px-2 py-2 text-[11px] font-bold uppercase tracking-wider text-ink-3 text-center">
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((c, i) => (
          <div
            key={i}
            className={`min-h-[104px] p-1.5 border-b border-r border-surface-line-soft ${
              i % 7 === 6 ? 'border-r-0' : ''
            } ${c.inMonth ? '' : 'opacity-40'}`}
            style={c.isToday ? { background: 'var(--accent-soft)' } : undefined}
          >
            <div className={`text-[11.5px] font-semibold mb-1 ${c.isToday ? 'text-accent' : 'text-ink-3'}`}>
              {c.day.getDate()}
              {c.isToday ? ' · today' : ''}
            </div>
            <div className="space-y-1">
              {c.events.slice(0, 3).map((r) => (
                <DayChip
                  key={rowKey(r)}
                  row={r}
                  // Only a raised WOF knows its build and break days. A schedule
                  // entry with no paperwork has dates and nothing else, and
                  // guessing a build day for it would be inventing one.
                  kind={r.wof ? W.dayKindOn(r.wof, c.day) : null}
                  access={access}
                  offerRaise={raiseAt.get(rowKey(r)) === i}
                  peek={peek}
                  onRaise={onRaise}
                />
              ))}
              {c.events.length > 3 ? (
                <button
                  type="button"
                  className="text-[10.5px] text-ink-3 px-1.5 hover:text-accent hover:underline bg-transparent border-0 cursor-pointer w-full text-left"
                  onClick={() => onDay(c.day, c.events)}
                >
                  +{c.events.length - 3} more
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- list view -- */

function ListView({
  rows,
  access,
  onOpen,
  onRaise,
}: {
  rows: W.CalendarRow[];
  access: Access;
  onOpen: (r: W.CalendarRow) => void;
  onRaise: (r: W.CalendarRow) => void;
}) {
  const { showWof } = access;
  if (!rows.length) {
    return (
      <div className="card">
        <EmptyState
          iconName="calendar"
          title="Nothing on the calendar"
          body="No events match the current filters."
        />
      </div>
    );
  }

  const columns: Column<W.CalendarRow>[] = [
    {
      key: 'date', label: 'Date', nowrap: true,
      cell: (r) => (
        <>
          <div className="text-[13px] text-ink">{fmtDate(r.start)}</div>
          <div className="text-[11.5px] text-ink-3">{timing(r.start, r.end).label}</div>
        </>
      ),
    },
    {
      key: 'name', label: 'Event',
      cell: (r) => (
        <>
          {canOpen(access) ? (
            <button
              type="button"
              className="text-[13.5px] text-ink font-medium text-left hover:text-accent hover:underline bg-transparent border-0 p-0 cursor-pointer"
              aria-haspopup="dialog"
              onClick={() => onOpen(r)}
            >
              {r.name}
            </button>
          ) : (
            <div className="text-[13.5px] text-ink font-medium">{r.name}</div>
          )}
          <div className="text-[11.5px] text-ink-3">{r.venue || ''}</div>
        </>
      ),
    },
    { key: 'client', label: 'Client', cell: (r) => <ClientLink id={r.clientId} /> },
    ...(!showWof ? [] : [{
      key: 'status', label: 'WOF status', nowrap: true,
      cell: (r) => (
        <>
          <Pill status={r.status.id} label={r.status.label} tone={r.status.tone} hint={false} />
          {r.wof ? (
            <div className="text-[11px] mt-0.5 font-mono">
              <Link to={`/wofs/${r.wof.id}`} state={FROM_CALENDAR} className="text-accent no-underline hover:underline">
                {r.wof.ref}
              </Link>
            </div>
          ) : null}
          {r.wofOverdue && r.wofDueBy ? (
            <div className="text-[11px] mt-0.5" style={{ color: TONE_HEX.critical }}>
              WOF was due {fmtDate(r.wofDueBy)}
            </div>
          ) : null}
        </>
      ),
    } as Column<W.CalendarRow>]),
    {
      key: 'staffing', label: 'Staffing', nowrap: true,
      cell: (r) => {
        if (!r.coverage)
          return (
            <span className="text-[12.5px] text-ink-3">
              {r.wof && W.atLeast(r.wof, 'order') ? 'No shifts' : '—'}
            </span>
          );
        const tone = coverageTone(r.coverage, r.start, r.end);
        return (
          <div className="w-28">
            <div className="flex items-baseline justify-between text-[11.5px] mb-1">
              <span className="tabular-nums font-semibold text-ink-2">
                {r.coverage.filled}/{r.coverage.required}
              </span>
              {r.coverage.gap ? <span style={{ color: TONE_HEX[tone] }}>{r.coverage.gap} short</span> : null}
            </div>
            <CoverageBar cov={r.coverage} tone={tone} height={5} />
          </div>
        );
      },
    },
    ...(!showWof ? [] : [{
      key: 'docs', label: 'Documents', nowrap: true,
      cell: (r) => (r.wof ? <DocChip wof={r.wof} /> : <span className="text-[12.5px] text-ink-3">—</span>),
    } as Column<W.CalendarRow>]),
    { key: 'owner', label: 'Manager', nowrap: true, cell: (r) => <ManagerChip id={r.ownerId} /> },
    // Value, the WOF reference, the document chip and the raise button are the
    // work order showing through the calendar. Withheld together, because
    // leaving any one of them turns "no access to the pipeline" into "no access
    // to the pipeline page".
    ...(!showWof ? [] : [{
      key: 'value', label: 'Value', align: 'right', nowrap: true,
      cell: (r) =>
        r.value != null ? (
          <span className="tabular-nums text-ink">{money(r.value, { pence: false })}</span>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onRaise(r)}>
            Raise WOF
          </button>
        ),
    } as Column<W.CalendarRow>]),
  ];

  return (
    <>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={rowKey}
        footer={
          showWof
            ? {
                name: `${rows.length} event${rows.length === 1 ? '' : 's'}`,
                value: money(rows.reduce((s, r) => s + (r.value || 0), 0), { pence: false }),
              }
            : { name: `${rows.length} event${rows.length === 1 ? '' : 's'}` }
        }
      />
      <Provenance>
        Rows come from Schedule event, the WOF pipeline and Staffing. A row with no WOF is not an error — it is a
        known event waiting for paperwork, and it turns red once its 30-day window to open the WOF has closed.
      </Provenance>
    </>
  );
}

/* ------------------------------------------------------------- day view -- */

/**
 * Everything on one date.
 *
 * A month cell fits three rows; on a festival week it was hiding the rest
 * behind "+2 more" that could not be opened. A count you cannot expand is worse
 * than no count — it tells you something is there and then refuses to say what.
 */
function DayDialog({
  day,
  events,
  access,
  onClose,
  onOpen,
}: {
  day: Date;
  events: W.CalendarRow[];
  access: Access;
  onClose: () => void;
  onOpen: (r: W.CalendarRow) => void;
}) {
  const { showWof } = access;
  return (
    <Modal title={fmtDateFull(day)} width={560} onClose={onClose}>
      <p className="text-[12.5px] text-ink-3 mb-3">
        {countLabel(events.length, 'event')} on this date, running or in build.
      </p>
      <div className="grid gap-1.5">
        {events.map((r) => {
          // Named in full here rather than marked, because this dialog has the
          // room the month cell does not.
          const kind = r.wof ? W.dayKindOn(r.wof, day) : null;
          const body = (
            <>
              <span className="flex-1 min-w-0">
                <span className="block text-[13.5px] text-ink truncate">{r.name}</span>
                <span className="block text-[11.5px] text-ink-3 truncate">
                  {clientById(r.clientId)?.name ?? ''}
                  {r.venue ? ` · ${r.venue}` : ''}
                </span>
                <span className="block text-[11.5px] text-ink-3">
                  {kind ? `${PHASE_WORD[kind]} · ` : ''}
                  {fmtRange(r.start, r.end)}
                </span>
              </span>
              <span className="shrink-0 flex flex-col items-end gap-1">
                {showWof ? (
                  <Pill status={r.status.id} label={r.status.label} tone={r.status.tone} hint={false} />
                ) : null}
                {r.coverage && r.coverage.required > 0 ? (
                  <span className="text-[11.5px] text-ink-3 tabular-nums">
                    {r.coverage.filled}/{r.coverage.required} staffed
                  </span>
                ) : null}
              </span>
            </>
          );

          const cls =
            'flex items-start gap-3 px-3 py-2.5 rounded-lg bg-surface-raised border border-surface-line-soft no-underline hover:border-surface-line text-left w-full';

          return canOpen(access) ? (
            <button key={rowKey(r)} type="button" className={`${cls} cursor-pointer`} onClick={() => onOpen(r)}>
              {body}
            </button>
          ) : (
            <div key={rowKey(r)} className={cls}>
              {body}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/* --------------------------------------------------------- one entry -- */

/* The month view shows this on hover, beside the chip, so reaching either page
   is one click. Clicking the chip opens the same card and moves focus into it,
   which is how it works on a touch screen or from the keyboard. */

const HOVER_OPEN_MS = 250; // long enough that crossing the grid opens nothing
const HOVER_CLOSE_MS = 200; // long enough to travel from the chip to the card

interface PeekAt {
  row: W.CalendarRow;
  kind: W.DayKind | null;
  anchor: HTMLElement;
  /** Opened on purpose, so it stays until dismissed. */
  pinned: boolean;
}

interface Peek {
  at: PeekAt | null;
  hover: (row: W.CalendarRow, kind: W.DayKind | null, anchor: HTMLElement) => void;
  leave: () => void;
  hold: () => void;
  pin: (row: W.CalendarRow, kind: W.DayKind | null, anchor: HTMLElement) => void;
  close: () => void;
}

function usePeek(): Peek {
  const [at, setAt] = useState<PeekAt | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const hold = () => window.clearTimeout(timer.current);
  const after = (ms: number, fn: () => void) => {
    hold();
    timer.current = window.setTimeout(fn, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return {
    at,
    hold,
    hover: (row, kind, anchor) => {
      if (at?.anchor === anchor) hold();
      else if (!at?.pinned) after(HOVER_OPEN_MS, () => setAt({ row, kind, anchor, pinned: false }));
    },
    leave: () => after(HOVER_CLOSE_MS, () => setAt((p) => (p?.pinned ? p : null))),
    pin: (row, kind, anchor) => {
      hold();
      setAt({ row, kind, anchor, pinned: true });
    },
    close: () => {
      hold();
      setAt(null);
    },
  };
}

function PeekCard({
  at,
  peek,
  access,
  onRaise,
}: {
  at: PeekAt;
  peek: Peek;
  access: Access;
  onRaise: (r: W.CalendarRow) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // Beside the chip rather than under it, so the other jobs that day can still
  // be read and hovered. Flips to the left at the right-hand edge.
  useLayoutEffect(() => {
    const card = ref.current!.getBoundingClientRect();
    const chip = at.anchor.getBoundingClientRect();
    const gap = 6;
    const edge = 8;
    let left = chip.right + gap;
    if (left + card.width > window.innerWidth - edge) left = chip.left - gap - card.width;
    setPos({
      left: Math.max(edge, Math.min(left, window.innerWidth - card.width - edge)),
      top: Math.max(edge, Math.min(chip.top - 8, window.innerHeight - card.height - edge)),
    });
  }, [at.anchor]);

  const placed = pos !== null;
  useEffect(() => {
    if (at.pinned && placed) ref.current?.querySelector<HTMLElement>('a,button')?.focus();
  }, [at.pinned, placed]);

  const { close } = peek;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (ref.current?.contains(document.activeElement)) at.anchor.focus();
      close();
    };
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !at.anchor.contains(t)) close();
    };
    // The card is fixed to the window, so scrolling would leave it behind.
    const scroll = () => close();
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', down);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', scroll);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', down);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', scroll);
    };
  });

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={at.row.name}
      className="card p-3.5 fixed z-50 w-[360px] max-w-[calc(100vw-16px)]"
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: placed ? 'visible' : 'hidden',
        boxShadow: '0 12px 32px rgba(20, 24, 50, 0.2)',
      }}
      onPointerEnter={peek.hold}
      onPointerLeave={peek.leave}
      onBlur={(e) => {
        // Tabbed out of it. A null target is the window losing focus, not that.
        const to = e.relatedTarget as Node | null;
        if (to && !e.currentTarget.contains(to)) close();
      }}
    >
      <div className="text-[14px] font-semibold text-ink leading-snug mb-1">{at.row.name}</div>
      <EntryBody r={at.row} kind={at.kind} compact access={access} onRaise={onRaise} />
    </div>,
    document.body,
  );
}

/**
 * The job's two halves, side by side.
 *
 * The WOF is the paperwork (client, price, documents). The staffing event is
 * the rota. Either can exist without the other, so both are always listed and
 * a missing one says so, with what brings it into being.
 */
function EntryBody({
  r,
  kind = null,
  compact = false,
  access,
  onRaise,
}: {
  r: W.CalendarRow;
  kind?: W.DayKind | null;
  compact?: boolean;
  access: Access;
  onRaise: (r: W.CalendarRow) => void;
}) {
  const cov = r.coverage;
  const closed = r.status.id === 'complete' || r.status.id === 'cancelled';
  const staffing = r.event
    ? cov && cov.required > 0
      ? `${cov.filled} of ${cov.required} places filled${cov.gap ? ` · ${cov.gap} short` : ''}`
      : 'No role groups added yet'
    : closed
      ? 'This job has no rota.'
      : r.wof && W.atLeast(r.wof, 'order')
        ? 'None yet. It can be created from the WOF.'
        : 'None yet. It is created from the WOF once the client signs.';

  const btn = `shrink-0 btn${compact ? ' btn-sm' : ''}`;
  const half = `flex items-center gap-3 ${compact ? 'px-3 py-2.5' : 'px-3.5 py-3'} rounded-lg border border-surface-line-soft bg-surface-raised`;

  return (
    <>
      <p className={`text-ink-2 leading-relaxed ${compact ? 'text-[12.5px] mb-3' : 'text-[13px] mb-4'}`}>
        {[clientById(r.clientId)?.name, r.venue].filter(Boolean).join(' · ')}
        <br />
        {fmtRange(r.start, r.end)}
        {kind && kind !== 'event' ? ` · ${PHASE_WORD[kind]}` : ''}
      </p>
      <div className="grid gap-2">
        {access.showWof ? (
          <div className={half}>
            <span className="text-ink-3">
              <Icon name="fileText" decorative />
            </span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap text-[13.5px] font-semibold text-ink">
                WOF {r.wof ? <StagePill wof={r.wof} /> : null}
              </div>
              <div className="text-[12.5px] text-ink-2 mt-0.5">
                {r.wof
                  ? r.wof.ref
                  : `Not raised${r.wofDueBy ? ` · ${r.wofOverdue ? 'was due' : 'due by'} ${fmtDate(r.wofDueBy)}` : ''}`}
              </div>
            </div>
            {r.wof ? (
              <Link className={`${btn} btn-secondary`} to={`/wofs/${r.wof.id}`} state={FROM_CALENDAR}>
                Open WOF
              </Link>
            ) : (
              <button type="button" className={`${btn} btn-primary`} onClick={() => onRaise(r)}>
                Raise WOF
              </button>
            )}
          </div>
        ) : null}
        <div className={half}>
          <span className="text-ink-3">
            <Icon name="users" decorative />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13.5px] font-semibold text-ink">Staffing</div>
            <div className="text-[12.5px] text-ink-2 mt-0.5">{staffing}</div>
          </div>
          {r.event && access.showStaffing ? (
            <Link className={`${btn} btn-secondary`} to={`/events/${r.event.id}`} state={FROM_CALENDAR}>
              Open staffing
            </Link>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** The same thing as a dialog, for the list and the "+more" day view. */
function EntryDialog({
  r,
  access,
  onClose,
  onRaise,
}: {
  r: W.CalendarRow;
  access: Access;
  onClose: () => void;
  onRaise: (r: W.CalendarRow) => void;
}) {
  return (
    <Modal title={r.name} width={520} onClose={onClose}>
      <EntryBody r={r} access={access} onRaise={onRaise} />
    </Modal>
  );
}

/* -------------------------------------------------- raise from calendar -- */

function RaiseDialog({ r, onClose }: { r: W.CalendarRow; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const s = r.schedule;
  // The register already knows the job type and manager. An event built in
  // Staffing carries neither, and the type fixes the document checklist and
  // cannot be changed afterwards, so it is asked for rather than guessed.
  const [typeId, setTypeId] = useState(s ? s.type : '');
  const [ownerId, setOwnerId] = useState(
    s ? s.ownerId : (MANAGERS.find((m) => m.id === ROLES.actingActor().by) ?? MANAGERS[0]).id,
  );
  const jt = typeId ? jobType(typeId) : undefined;

  const kv = (k: string, v: string) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-surface-line-soft last:border-0">
      <span className="text-[12.5px] text-ink-3">{k}</span>
      <span className="text-[13px] text-ink-2 text-right">{v}</span>
    </div>
  );

  const raise = () => {
    // Re-checked at the click: somebody may have linked the event since.
    if (r.event && W.byEvent(r.event.id)) {
      toast('A WOF has already been raised for this event.', { tone: 'atRisk' });
      onClose();
      return;
    }
    const w = W.create({
      scheduleId: r.scheduleId, title: r.name, clientId: r.clientId, jobTypeId: typeId,
      start: r.start, end: r.end, ownerId, venue: r.venue,
      ...(r.event ? { office: r.event.office } : {}),
    });
    if (r.event) W.ensureStaffingEvent(w, { adopt: r.event.id }, ROLES.actingActor());
    SD.attachAllTo(w).then((a) => {
      const m = SD.describe(a);
      if (m) toast(m, { tone: a.expired.length ? 'atRisk' : 'healthy' });
    });
    onClose();
    navigate(`/wofs/${w.id}`);
  };

  return (
    <Modal
      title={`Raise a WOF for ${r.name}`}
      width={520}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!typeId} onClick={raise}>
            Raise WOF
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 leading-relaxed mb-4">
        {s
          ? 'This event is already on the calendar from Schedule event. Raising a WOF links the two: from now on the calendar entry takes its status from the WOF.'
          : 'This event was built in Staffing. Raising a WOF links the two. The event keeps its shifts and staff, and staff added to the quote will not create more shifts on it.'}
      </p>
      <div className="space-y-1 mb-4">
        {kv('Client', clientById(r.clientId)?.name || '—')}
        {kv('Venue', r.venue || '—')}
        {kv('Dates', fmtRange(r.start, r.end))}
        {s ? kv('Recurrence', s.recurrence) : null}
        {s ? kv('Open WOF by', `${fmtDate(WINDOW.wofDueBy(s))} — ${WINDOW.dueReason(s)}`) : null}
        {s ? kv('Job type', jt?.label || s.type) : null}
      </div>
      {s ? null : (
        <div className="grid grid-cols-2 gap-3 mb-4">
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
              Job type <span className="text-status-critical">*</span>
            </span>
            <select className="field" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
              <option value="">Choose…</option>
              {JOB_TYPES.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Manager</span>
            <select className="field" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              {MANAGERS.filter((m) => m.id !== 'm-fd').map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <p className="text-[12.5px] text-ink-3 leading-relaxed">
        {jt
          ? `A document checklist of ${jt.docs.length} items will be created from the job type, with due dates worked back from the event date.`
          : 'The job type sets the document checklist and cannot be changed once the WOF is raised.'}
      </p>
    </Modal>
  );
}

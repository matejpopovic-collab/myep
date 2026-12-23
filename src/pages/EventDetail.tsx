/* ============================================================================
   EVENT DETAIL — the screen the product lives or dies on
   ----------------------------------------------------------------------------
   Rebuilt against the critique's priority list:

   HEADER
     · `Name: Wilderness Festival` label-value dump      -> real H1 + metadata line
     · no way back to the list                          -> breadcrumb
     · no staffing summary on the screen where you fix it -> coverage in header
     · two date formats in one product                  -> one format, no 00:00
     · no event status                                  -> Live / Upcoming / Complete

   ACTION BAR
     · nine peer buttons in five colours                -> 2 primaries + overflow
     · Delete Event inline at equal weight              -> overflow + typed confirm
     · four different "Tagging" concepts                -> renamed by outcome, deduped

   SHIFTS
     · one-shift-at-a-time dropdown on an 8-day festival -> day strip, coverage per day
     · `Split #130015` as the primary label              -> "Car Park Steward · 15 needed"
     · `14/1` badge that reconciled with nothing         -> single derived source of truth
     · `Assign Employee` vs `Fill Shift`                 -> "Assign manually" vs "Send callout"

   ASSIGNED STAFF
     · Applicant/Recipient/Employee/Staff drift          -> "Assigned staff", one term
     · Status + Confirmation always agreeing             -> merged, real distinction shown
     · 30 buttons in the Actions column                  -> overflow menu per row

   STRUCTURE
     · one unbroken scroll, no anchors                   -> sticky sub-nav
   ========================================================================== */

import { Fragment, createContext, useContext, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Icon } from '@/components/Icon';
import {
  Avatar, Breadcrumb, CoverageBar, EmptyState, Fact, Facts, Kpi, PageHeader, Pill, Rating, TagPill,
} from '@/components/primitives';
import { BandPill, RatingCriteria } from '@/components/rating';
import { ConfirmDestructive, MenuButton, Modal, type MenuEntry } from '@/components/Modal';
import { DocChip, ManagerChip, StagePill, TierTrigger, tierMenuItems } from '@/components/wof-ui';
import { useToast } from '@/components/Toast';
import { TONE_BG, TONE_HEX, TONE_LINE, assignmentMeta, statusMeta } from '@/lib/status';
import { coverageTone, eventCoverage, eventDayCount, eventRoles, isOn, pct, shiftCoverage, splitCoverage, type EventRole } from '@/lib/coverage';
import { countLabel, fmtDate, fmtDuration, fmtRange, fmtTime, money, timing } from '@/lib/format';
import {
  CLIENTS, EMPLOYEES, JOB_ROLES, OFFICES, TAGS,
  client as clientById, employee as employeeById, event as eventById,
} from '@/data/db';
import type {
  Assignment, CheckIn, ConfirmationState, EpEvent, EventLocation, Shift, Split,
} from '@/data/types';
import * as RATING from '@/lib/rating';
import * as PORTAL from '@/lib/portal';
import * as W from '@/lib/wof';
import * as EV from '@/lib/events';
import * as ROLES from '@/lib/roles';
import * as C from '@/lib/classification';
import * as CHECKINS from '@/lib/checkins';
import * as ONDAY from '@/lib/onday';
import * as PAYRATES from '@/lib/payrates';
import * as NOTIFY from '@/lib/notifications';
import * as ALLOC from '@/lib/allocation';
import { useCheckInsVersion, useEventsVersion, usePortalVersion, useRolesVersion, useWofVersion } from '@/lib/useStore';

/* ==========================================================================
   THE EVENT IN SCOPE
   --------------------------------------------------------------------------
   Every mutation on this screen needs the event id, and the components that
   fire them are four levels down — page → shifts tab → role group row →
   assigned staff panel. Threading `eventId` through as a prop would mean
   touching every signature in the file to carry a value that never changes
   while the screen is mounted, and would leave the next person free to forget
   it on a new component.
   ========================================================================== */

const EventCtx = createContext<EpEvent | null>(null);

/** The event this screen is showing. Throws rather than silently mutating the
    wrong record, which is the failure this screen's own guard exists to stop. */
function useEvent(): EpEvent {
  const ev = useContext(EventCtx);
  if (!ev) throw new Error('useEvent outside an EventCtx provider');
  return ev;
}

type Tab = 'shifts' | 'staff' | 'onday' | 'checkins' | 'details';
const PER_PAGE = 25;

type Dialog =
  | { kind: 'callout'; split?: Split | null; role?: EventRole | null }
  | { kind: 'assign'; split?: Split | null; role?: EventRole | null }
  | { kind: 'criteria' }
  | { kind: 'requirements'; split: Split | null; scope?: 'location' }
  | { kind: 'editEvent' }
  | { kind: 'shift'; shift?: Shift }
  | { kind: 'split'; shiftId: string; split?: Split }
  | { kind: 'notify'; ids: string[] }
  | { kind: 'deleteEvent' }
  | { kind: 'deleteShift'; shift: Shift }
  | { kind: 'deleteSplit'; split: Split }
  | { kind: 'removeSelected'; ids: string[] }
  | { kind: 'removeOne'; empId: string; splitId: string }
  | { kind: 'location'; loc?: EventLocation }
  | { kind: 'deleteLocation'; loc: EventLocation }
  | { kind: 'info' }
  | { kind: 'status'; ids: string[]; split: Split }
  | { kind: 'reject'; empId: string; role: string }
  | { kind: 'debrief' }
  | { kind: 'note'; empId: string; splitId: string }
  | null;

/**
 * Guard, then render.
 *
 * This used to fall back to `EVENTS[0]` for an unknown id, which meant a stale
 * or mistyped link silently showed somebody a different client's festival and
 * let them act on it. Showing nothing is not a worse experience than showing
 * the wrong thing confidently — it is the only safe one.
 */
export default function EventDetailPage() {
  const { id } = useParams();
  useWofVersion();
  useRolesVersion();
  // Every coverage number on this screen is derived from assignments, so the
  // page has to re-render on any mutation in the events store — including ones
  // made from another screen in the same session.
  useEventsVersion();

  const ev = eventById(id);
  if (!ev) return <EventNotFound id={id} />;
  return (
    <EventCtx.Provider value={ev}>
      <EventDetail ev={ev} />
    </EventCtx.Provider>
  );
}

function EventNotFound({ id }: { id?: string }) {
  // A WOF may still point here — if it does, say so and offer the way back.
  const owner = W.all().find((w) => w.eventId === id);
  return (
    <>
      <Breadcrumb trail={[{ label: 'Staffing', to: '/events' }, { label: 'Not found' }]} />
      <EmptyState
        iconName="events"
        title="That event is not here"
        body={
          owner
            ? `The work order ${owner.ref} refers to this event, but no such event exists. That normally means the job has no staffing on it — a kit-only hire creates no shifts to fill.`
            : 'It may have been deleted, or the link may be out of date. Nothing has been changed.'
        }
        action={
          <div className="flex gap-2">
            <Link className="btn btn-primary" to="/events">
              Back to staffing
            </Link>
            {owner ? (
              <Link className="btn btn-secondary" to={`/wofs/${owner.id}`}>
                Open {owner.ref}
              </Link>
            ) : null}
          </div>
        }
      />
    </>
  );
}

function EventDetail({ ev }: { ev: EpEvent }) {
  const toast = useToast();
  const navigate = useNavigate();
  const fromCalendar = useLocation().state?.from === 'calendar';
  const client = clientById(ev.clientId)!;

  const [tab, setTab] = useState<Tab>('shifts');
  const [shiftId, setShiftId] = useState(ev.shifts[0]?.id);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [dialog, openDialog] = useState<Dialog>(null);

  // Until operations release the allocation, nobody is put on this event and
  // nobody is called out to it. Enforced in `EV.assign` as well; checked here
  // so the button says why instead of opening a dialog that will refuse.
  const allocLock = EV.assignLock(ev.id);
  const setDialog = (d: Dialog) => {
    if (allocLock && d && (d.kind === 'callout' || d.kind === 'assign')) {
      toast(allocLock, { tone: 'atRisk' });
      return;
    }
    openDialog(d);
  };

  const shift = ev.shifts.find((s) => s.id === shiftId) || ev.shifts[0];
  const activeSplit =
    (splitId && shift?.splits.find((s) => s.id === splitId)) || shift?.splits[0] || null;

  const cov = eventCoverage(ev);
  const tone = coverageTone(cov, ev.start, ev.end);
  // Auto-classified from peak-day staff/kit, matching the Master Calendar's
  // Classification Key — see lib/classification.ts. A hand-set override wins,
  // and `TierControl` below is the one place it can be set or cleared.
  const t = timing(ev.start, ev.end);
  /**
   * Days worked, not hours elapsed.
   *
   * `fmtDuration` measures the gap between two instants, so a 14 Sep 09:00 →
   * 30 Sep 18:00 job came out as "16 days" while the staffing section beneath
   * it counted seventeen. Both were right about different things and the
   * screen looked wrong. The roster count wins here, because every other
   * number on this page is expressed against days worked. Single-day events
   * keep the hours, which is the useful reading of a nine-hour job.
   */
  const evDays = eventDayCount(ev);
  const dur = evDays > 1 ? countLabel(evDays, 'day') : fmtDuration(ev.start, ev.end);
  const pendingCheckIns = CHECKINS.pendingCount(ev.id);
  const wof = W.byEvent(ev.id);

  const allAssignments = ev.shifts.flatMap((sh) =>
    sh.splits.flatMap((sp) =>
      sp.assignments
        .map((a) => ({ a, emp: employeeById(a.employeeId), sh, sp }))
        .filter((r) => r.emp),
    ),
  );

  const moreMenu: MenuEntry[] = [
    { label: 'Edit event', icon: 'edit', onSelect: () => setDialog({ kind: 'editEvent' }) },
    {
      label: 'Duplicate event',
      icon: 'copy',
      hint: 'Copies the shifts and role groups. Staff are not copied across.',
      onSelect: () => {
        const r = EV.duplicateEvent(ev.id);
        if (!r.ok || !r.event) return;
        const copy = r.event;
        toast(`${copy.name} created — ${countLabel(copy.shifts.length, 'shift')} copied, staff not.`, {
          tone: 'healthy',
          action: { label: 'Open', onSelect: () => navigate(`/events/${copy.id}`) },
        });
      },
    },
    '-',
    { label: "Who's coming", icon: 'users', onSelect: () => setTab('onday') },
    { label: 'Locations & requirements', icon: 'mapPin', onSelect: () => setTab('details') },
    { label: 'Additional information', icon: 'fileText', onSelect: () => setTab('details') },
    { label: ev.debrief ? 'Edit debrief' : 'Debrief', icon: 'edit', onSelect: () => setDialog({ kind: 'debrief' }) },
    '-',
    { label: 'Delete event', icon: 'trash', danger: true, onSelect: () => setDialog({ kind: 'deleteEvent' }) },
  ];

  const tabs: { k: Tab; label: string; badge?: number }[] = [
    { k: 'shifts', label: 'Shifts & staffing' },
    { k: 'staff', label: 'All assigned staff', badge: allAssignments.length },
    { k: 'onday', label: "Who's coming" },
    { k: 'checkins', label: 'Check-ins', badge: pendingCheckIns },
    { k: 'details', label: 'Details & locations' },
  ];

  return (
    <>
      {/* The same header as the work order: title, labelled facts, and the one
          primary button last. The two pages are read back to back. */}
      <PageHeader
        // Back to where you came from. "Staffing" because that is what the menu
        // calls this section; it used to say "Events", which is on no menu.
        crumbs={[
          fromCalendar ? { label: 'Event calendar', to: '/calendar' } : { label: 'Staffing', to: '/events' },
          { label: ev.name },
        ]}
        title={ev.name}
        badges={
          <>
            <Pill
              status={t.phase === 'live' ? 'live' : t.phase === 'past' ? 'complete' : 'upcoming'}
              label={t.phase === 'live' ? 'Live now' : t.label}
              tone={t.tone}
            />
            {wof ? <StagePill wof={wof} /> : null}
            {wof && (W.docState(wof).outstanding || W.docState(wof).late) ? <DocChip wof={wof} /> : null}
          </>
        }
        facts={
          <Facts>
            <Fact label="Reference">
              {wof ? (
                ROLES.can('wof.view') ? (
                  <Link to={`/wofs/${wof.id}`} className="font-mono text-[13px] text-accent no-underline hover:underline">
                    {wof.ref}
                  </Link>
                ) : (
                  <span className="font-mono text-[13px]">{wof.ref}</span>
                )
              ) : (
                <span className="text-ink-3">No WOF raised</span>
              )}
            </Fact>
            <Fact label="Client" icon="building">
              {ROLES.can('clients.view') ? (
                <Link to={`/clients/${client.id}`} className="text-ink no-underline hover:text-accent hover:underline">
                  {client.name}
                </Link>
              ) : (
                client.name
              )}
            </Fact>
            <Fact label="Venue" icon="mapPin">
              {ev.locations.length ? ev.locations[0].name : <span className="text-ink-3">Not set</span>}
              {ev.locations.length > 1 ? <span className="text-ink-3">+{ev.locations.length - 1}</span> : null}
            </Fact>
            <Fact label="When" icon="calendar">
              {fmtRange(ev.start, ev.end, ev.allDay)}
              {dur ? <span className="text-ink-3 font-normal">· {dur}</span> : null}
            </Fact>
            {wof ? (
              <Fact label="Manager">
                <ManagerChip id={wof.ownerId} />
              </Fact>
            ) : null}
            <Fact label="Tier">
              <TierControl ev={ev} />
            </Fact>
          </Facts>
        }
        actions={
          <>
            <MenuButton className="btn btn-secondary" label="More event actions" items={moreMenu} />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!allocLock}
              title={allocLock || undefined}
              onClick={() => setDialog({ kind: 'callout', split: null })}
            >
              <Icon name="megaphone" decorative /> Send callout{cov.gap ? ` · ${cov.gap}` : ''}
            </button>
          </>
        }
      />

      {/* The job behind this event has been stopped. Said here, first and
          plainly, because everything below is a rota for work that is not
          happening — and the callout and assign buttons are still right there.
          Read off the WOF rather than a flag on the event: one fact, one home,
          so the banner cannot come to disagree with the pipeline. */}
      {wof && W.eventStoodDown(ev.id) ? (
        <div
          className="card p-3.5 mb-4"
          style={{ background: TONE_BG.critical, borderColor: TONE_LINE.critical }}
        >
          <div className="flex items-start gap-3">
            <span style={{ color: TONE_HEX.critical, marginTop: 1 }}>
              <Icon name="alert" decorative />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-[13px] font-semibold text-ink mb-0.5">
                {W.TERMINAL[wof.stage as W.TerminalId]?.label || 'Stopped'} — this event is not going ahead
              </div>
              <div className="text-[12.5px] text-ink-2 leading-relaxed">
                {wof.cancellation ? `“${wof.cancellation.reason}”` : 'The work order behind it has been closed.'}{' '}
                Everyone who was assigned has been released and told. Do not staff it.{' '}
                <Link to={`/wofs/${wof.id}`} className="text-accent">
                  Open {wof.ref}
                </Link>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Not allocated yet. The rota below shows the SOLD numbers, which are
          not what operations will ask for — so it is said before anybody
          starts filling them. */}
      {wof && allocLock && !W.eventStoodDown(ev.id) ? (
        <div className="card p-3.5 mb-4" style={{ background: TONE_BG.atRisk, borderColor: TONE_LINE.atRisk }}>
          <div className="flex items-start gap-3">
            <span style={{ color: TONE_HEX.atRisk, marginTop: 1 }}>
              <Icon name="split" decorative />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-[13px] font-semibold text-ink mb-0.5">Not ready to staff</div>
              <div className="text-[12.5px] text-ink-2 leading-relaxed">
                {allocLock} The headcounts below are what was sold and may change.{' '}
                {ROLES.can('wof.view') ? (
                  <Link to={`/wofs/${wof.id}#allocation`} className="text-accent">
                    Open the allocation
                  </Link>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Coverage: present on the screen where the gap actually gets closed */}
      <div className="card p-4 mb-5">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="min-w-[140px]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-1.5">Staffing</div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-[30px] font-bold leading-none tabular-nums" style={{ color: TONE_HEX[tone] }}>
                {cov.filled}
              </span>
              <span className="text-[16px] font-semibold text-ink-3 tabular-nums">/ {cov.required}</span>
            </div>
            <div className="text-[12px] mt-1" style={{ color: cov.gap ? TONE_HEX[tone] : TONE_HEX.healthy }}>
              {cov.gap ? `${cov.gap.toLocaleString()} unfilled` : 'Fully staffed'}
            </div>
          </div>

          <div className="flex-1 min-w-[220px]">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
                Coverage across all shifts
              </span>
              <span className="text-[13px] font-semibold tabular-nums" style={{ color: TONE_HEX[tone] }}>
                {pct(cov)}%
              </span>
            </div>
            <CoverageBar cov={cov} tone={tone} height={10} />
            <div className="flex items-center gap-4 mt-2 text-[11.5px] text-ink-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full" style={{ background: TONE_HEX[tone] }} />
                {cov.filled} confirmed
              </span>
              {cov.awaiting ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ background: TONE_HEX.atRisk }} />
                  {cov.awaiting} accepted, awaiting confirmation
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-surface-line" />
                {cov.gap} unfilled
              </span>
            </div>
          </div>

          {/* The settings TOGGLE has moved out of the action row (settings are
              not actions) into this context bar, and says it saves at once. */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              className={`btn btn-secondary btn-sm ${ev.accreditationExportReady ? '' : 'tip'}`}
              disabled={!ev.accreditationExportReady}
              data-tip={ev.accreditationExportReady ? undefined : ev.accreditationBlockedReason}
              onClick={() => {
                const rows = downloadAccreditation(ev);
                toast(`Accreditation list downloaded — ${countLabel(rows, 'worker')}.`, {
                  tone: 'healthy',
                });
              }}
            >
              <Icon name="download" decorative /> Export accreditation
            </button>
            <label className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-surface-line bg-surface-raised cursor-pointer">
              <input
                type="checkbox"
                checked={ev.requiresAccreditation}
                onChange={(e) => {
                  // Written straight through. The old version kept this in
                  // component state, so the toast said "saved", the box stayed
                  // ticked, and navigating away lost it.
                  EV.setEventRequirements(ev.id, e.target.checked ? ['accredited'] : []);
                  toast(
                    `Accreditation ${e.target.checked ? 'now required' : 'no longer required'} for this event.`,
                    { tone: e.target.checked ? 'info' : 'neutral' },
                  );
                }}
              />
              <span className="text-[12.5px] text-ink-2">Requires accreditation</span>
            </label>
          </div>
        </div>
      </div>

      {/* Sticky sub-nav, so the shift being edited never scrolls out of context */}
      <div className="sticky-sub">
        <div className="flex items-center gap-4">
          <div className="tabs flex-1 border-b-0" role="tablist" aria-label="Event sections">
            {tabs.map((tb) => (
              <button
                key={tb.k}
                type="button"
                className="tab"
                role="tab"
                aria-selected={tab === tb.k}
                onClick={() => {
                  setTab(tb.k);
                  setSelected(new Set());
                }}
              >
                {tb.label}
                {tb.badge ? (
                  <span
                    className="pill ml-1.5"
                    style={{ background: TONE_BG.neutral, color: TONE_HEX.neutral, padding: '0 6px' }}
                  >
                    {tb.badge}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          {/* The Refresh button that sat here has gone. Every number on this
              screen is derived from the events store and re-renders on any
              mutation, so a control offering to fetch again was offering to do
              nothing — and its presence implied the figures might be stale. */}
        </div>
      </div>

      <div className="pt-5">
        {tab === 'shifts' && shift ? (
          <ShiftsTab
            ev={ev}
            shift={shift}
            activeSplit={activeSplit}
            query={query}
            statusFilter={statusFilter}
            selected={selected}
            page={page}
            onShift={(sid) => {
              setShiftId(sid);
              setSplitId(null);
              setSelected(new Set());
              setPage(1);
            }}
            onSplit={(spid) => {
              setSplitId(spid);
              setSelected(new Set());
              setPage(1);
            }}
            onQuery={(q) => {
              setQuery(q);
              setPage(1);
            }}
            onStatusFilter={(s) => {
              setStatusFilter(s);
              setPage(1);
            }}
            onSelected={setSelected}
            onPage={setPage}
            onDialog={setDialog}
          />
        ) : null}

        {/* An event created by hand starts with no shifts, and one seeded from a
            kit-only WOF never gets any. Without this the staffing tab renders
            nothing at all — the operator is told to add a shift by a button that
            is not on the screen. */}
        {tab === 'shifts' && !shift ? (
          <div className="card">
            <EmptyState
              iconName="calendar"
              title="No shifts yet"
              body={
                <>
                  Nobody can be rostered until this event has a shift. Add one for each day or
                  period you need staff, then add a role group to it for every role and headcount
                  {wof ? ' — the quantities on the quote are the numbers to match.' : '.'}
                </>
              }
              action={
                <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'shift' })}>
                  <Icon name="plus" decorative className="icon-sm" /> Add shift
                </button>
              }
            />
          </div>
        ) : null}

        {tab === 'staff' ? <AllStaffTab ev={ev} query={query} onQuery={setQuery} onDialog={setDialog} /> : null}

        {tab === 'onday' ? <OnDayTab ev={ev} /> : null}

        {tab === 'checkins' ? <CheckInsTab ev={ev} /> : null}

        {tab === 'details' ? <DetailsTab ev={ev} onDialog={setDialog} /> : null}
      </div>

      {/* ---------------------------------------------------------- dialogs */}
      {dialog?.kind === 'callout' ? (
        <CalloutDialog
          ev={ev}
          split={dialog.split}
          role={dialog.role}
          onCriteria={() => setDialog({ kind: 'criteria' })}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'assign' ? (
        <AssignDialog
          split={dialog.split}
          role={dialog.role}
          onCriteria={() => setDialog({ kind: 'criteria' })}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'criteria' ? (
        <Modal
          title="How a rating is earned"
          width={560}
          onClose={() => setDialog(null)}
          footer={
            <button type="button" className="btn btn-secondary" data-close onClick={() => setDialog(null)}>
              Close
            </button>
          }
        >
          <RatingCriteria />
        </Modal>
      ) : null}

      {dialog?.kind === 'requirements' ? (
        <RequirementsDialog
          ev={ev}
          split={dialog.split}
          scope={dialog.scope}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'editEvent' ? (
        <EventFieldsDialog
          ev={ev}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            toast('Event updated.', { tone: 'healthy' });
          }}
        />
      ) : null}

      {dialog?.kind === 'shift' ? (
        <ShiftDialog
          shift={dialog.shift}
          onClose={() => setDialog(null)}
          onSaved={(s, created) => {
            setDialog(null);
            setShiftId(s.id);
            toast(created ? `${s.label} added.` : `${s.label} updated.`, { tone: 'healthy' });
          }}
        />
      ) : null}

      {dialog?.kind === 'split' ? (
        <SplitDialog
          shiftId={dialog.shiftId}
          split={dialog.split}
          onClose={() => setDialog(null)}
          onSaved={(s, created) => {
            setDialog(null);
            setSplitId(s.id);
            toast(created ? `${s.role} added — ${s.required} needed.` : `${s.role} updated.`, {
              tone: 'healthy',
            });
          }}
        />
      ) : null}

      {dialog?.kind === 'notify' && shift ? (
        <NotifyDialog
          ids={dialog.ids}
          shift={shift}
          onClose={() => setDialog(null)}
          onSent={(message) => {
            const ids = dialog.ids;
            NOTIFY.workersNotified({
              eventId: ev.id,
              shiftLabel: shift.label,
              employeeIds: ids,
              message,
            });
            setSelected(new Set());
            setDialog(null);
            toast(`Message to ${countLabel(ids.length, 'worker')} recorded.`, {
              tone: 'healthy',
              action: { label: 'View', onSelect: () => navigate('/notifications') },
            });
          }}
        />
      ) : null}

      {dialog?.kind === 'note' ? (
        <NoteDialog
          empId={dialog.empId}
          splitId={dialog.splitId}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            toast('Note saved against the assignment.', { tone: 'healthy' });
          }}
        />
      ) : null}

      {dialog?.kind === 'location' ? (
        <LocationDialog
          loc={dialog.loc}
          onClose={() => setDialog(null)}
          onSaved={(name, created) => {
            setDialog(null);
            toast(created ? `${name} added.` : `${name} updated.`, { tone: 'healthy' });
          }}
        />
      ) : null}

      {dialog?.kind === 'info' ? (
        <InfoDialog
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            toast('Additional information saved.', { tone: 'healthy' });
          }}
        />
      ) : null}

      {dialog?.kind === 'status' ? (
        <StatusDialog
          ids={dialog.ids}
          split={dialog.split}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setSelected(new Set());
            setDialog(null);
          }}
        />
      ) : null}

      {dialog?.kind === 'reject' ? (
        <RejectApplicantDialog empId={dialog.empId} role={dialog.role} onClose={() => setDialog(null)} />
      ) : null}

      {dialog?.kind === 'debrief' ? (
        <DebriefDialog
          onClose={() => setDialog(null)}
          onSaved={(kept) => {
            setDialog(null);
            setTab('details');
            toast(kept ? 'Debrief saved.' : 'Debrief cleared.', { tone: kept ? 'healthy' : 'neutral' });
          }}
        />
      ) : null}

      {dialog?.kind === 'deleteEvent' ? (
        <ConfirmDestructive
          title={`Delete “${ev.name}”?`}
          confirmLabel="Delete event"
          typeToConfirm={ev.name}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const restore = structuredClone(ev);
            EV.removeEvent(ev.id);
            navigate('/events');
            toast(`${ev.name} deleted.`, {
              tone: 'critical',
              action: {
                label: 'Undo',
                onSelect: () => {
                  EV.restoreEvent(restore);
                  navigate(`/events/${restore.id}`);
                },
              },
            });
          }}
          message={
            <>
              This removes the event, its {countLabel(ev.shifts.length, 'shift')} and{' '}
              <strong>{countLabel(cov.assigned, 'staff assignment')}</strong>.{' '}
              {cov.filled ? (
                <>
                  <strong>{cov.filled} workers have already confirmed</strong> and will be told their shift is
                  cancelled.{' '}
                </>
              ) : null}
              {wof ? (
                <>
                  {wof.ref} will be left with no staffing record.{' '}
                </>
              ) : null}
              You will have a few seconds to undo it.
            </>
          }
        />
      ) : null}

      {dialog?.kind === 'deleteShift' ? (
        <ConfirmDestructive
          title={`Delete “${dialog.shift.label}”?`}
          confirmLabel="Delete shift"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const gone = dialog.shift;
            const restore = structuredClone(ev);
            EV.removeShift(ev.id, gone.id);
            setShiftId(ev.shifts[0]?.id);
            setDialog(null);
            toast(`${gone.label} deleted.`, {
              tone: 'critical',
              action: { label: 'Undo', onSelect: () => EV.restoreEvent(restore) },
            });
          }}
          message={
            <>
              This removes {countLabel(dialog.shift.splits.length, 'role group')} and unassigns{' '}
              <strong>
                {countLabel(
                  dialog.shift.splits.reduce((n, s) => n + s.assignments.length, 0),
                  'worker',
                )}
              </strong>
              .
            </>
          }
        />
      ) : null}

      {dialog?.kind === 'deleteSplit' && shift ? (
        <ConfirmDestructive
          title={`Delete “${dialog.split.role}” role group?`}
          confirmLabel="Delete role group"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const gone = dialog.split;
            const restore = structuredClone(ev);
            EV.removeSplit(ev.id, shift.id, gone.id);
            setSplitId(null);
            setDialog(null);
            toast(`${gone.role} deleted.`, {
              tone: 'critical',
              action: { label: 'Undo', onSelect: () => EV.restoreEvent(restore) },
            });
          }}
          message={
            <>
              This removes the role group and unassigns{' '}
              <strong>{countLabel(dialog.split.assignments.length, 'worker')}</strong>.{' '}
              {dialog.split.assignments.filter((a) => a.confirmation === 'confirmed').length
                ? 'Anyone already confirmed loses a shift they had accepted.'
                : null}
            </>
          }
        />
      ) : null}

      {dialog?.kind === 'deleteLocation' ? (
        <ConfirmDestructive
          title={`Remove “${dialog.loc.name}”?`}
          confirmLabel="Remove location"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const gone = dialog.loc;
            EV.removeLocation(ev.id, gone.id);
            setDialog(null);
            toast(`${gone.name} removed.`, { tone: 'info' });
          }}
          message={
            <>
              Workers will no longer see this as a meeting point for {ev.name}. No shift is changed.
            </>
          }
        />
      ) : null}

      {dialog?.kind === 'removeSelected' ? (
        <ConfirmDestructive
          title={`Remove ${countLabel(dialog.ids.length, 'worker')} from ${activeSplit ? activeSplit.role : 'event'}?`}
          confirmLabel={`Remove ${dialog.ids.length}`}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const ids = dialog.ids;
            const restore = structuredClone(ev);
            const roleName = activeSplit ? activeSplit.role : undefined;
            const n = roleName
              ? EV.unassignRole(ev.id, roleName, ids)
              : shift
                ? EV.unassignFromShift(ev.id, shift.id, ids)
                : 0;
            setSelected(new Set());
            setDialog(null);
            toast(`${countLabel(ids.length, 'worker')} removed (${countLabel(n, 'shift assignment')} removed).`, {
              tone: 'critical',
              action: { label: 'Undo', onSelect: () => EV.restoreEvent(restore) },
            });
          }}
          message={
            <>
              They will be unassigned from {activeSplit ? `all days of ${activeSplit.role}` : 'the event'}.
            </>
          }
        />
      ) : null}

      {dialog?.kind === 'removeOne' ? (
        <ConfirmDestructive
          title={`Remove ${employeeById(dialog.empId)?.name} from ${activeSplit ? activeSplit.role : 'event'}?`}
          confirmLabel="Remove worker"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const name = employeeById(dialog.empId)?.name || 'Worker';
            const restore = structuredClone(ev);
            const roleName = activeSplit ? activeSplit.role : undefined;
            const n = roleName
              ? EV.unassignRole(ev.id, roleName, [dialog.empId])
              : EV.unassign(ev.id, dialog.splitId, [dialog.empId]);
            setDialog(null);
            toast(`${name} removed (${countLabel(n, 'shift assignment')} removed).`, {
              tone: 'critical',
              action: { label: 'Undo', onSelect: () => EV.restoreEvent(restore) },
            });
          }}
          message={
            <>
              {employeeById(dialog.empId)?.name} will be unassigned from {activeSplit ? `all days of ${activeSplit.role}` : 'the shift'}.
            </>
          }
        />
      ) : null}
    </>
  );
}

/* ==========================================================================
   TAB: Shifts & staffing
   ========================================================================== */

function ShiftsTab({
  ev, shift, activeSplit, query, statusFilter, selected, page,
  onShift, onSplit, onQuery, onStatusFilter, onSelected, onPage, onDialog,
}: {
  ev: EpEvent;
  shift: Shift;
  activeSplit: Split | null;
  query: string;
  statusFilter: string;
  selected: Set<string>;
  page: number;
  onShift: (id: string) => void;
  onSplit: (id: string) => void;
  onQuery: (q: string) => void;
  onStatusFilter: (s: string) => void;
  onSelected: (s: Set<string>) => void;
  onPage: (p: number) => void;
  onDialog: (d: Dialog) => void;
}) {
  const shCov = shiftCoverage(shift);
  const shTone = coverageTone(shCov, shift.start, shift.end);
  const roles = eventRoles(ev);
  const accept = useAcceptApplicants(ev);
  usePortalVersion();
  // The role whose card is open. An open card lists every day that role
  // works, below the cards, in place of the single selected shift.
  const [openRoleName, setOpenRoleName] = useState<string | null>(null);
  const openRole = roles.find((r) => r.role === openRoleName) ?? null;
  const toggleRole = (role: string) => setOpenRoleName((cur) => (cur === role ? null : role));

  const eventApps = PORTAL.applications().filter((a) => a.eventId === ev.id && a.status === 'applied');
  const uniqueApplicants = Array.from(
    new Set(eventApps.map((a) => `${a.employeeId}:${a.role}`)),
  ).map((key) => {
    const [empId, roleName] = key.split(':');
    const emp = employeeById(empId);
    return { empId, roleName, empName: emp?.name || 'Worker' };
  });

  return (
    <>
      <div className="mb-5">
        {uniqueApplicants.length > 0 ? (
          <div className="card p-3.5 mb-4 bg-surface-raised border border-accent-soft flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="pill" style={{ background: TONE_BG.info, color: TONE_HEX.info }}>
                {countLabel(uniqueApplicants.length, 'applicant')}
              </span>
              <span className="text-[13.5px] text-ink">
                <strong>{uniqueApplicants.map((u) => `${u.empName} (${u.roleName})`).join(', ')}</strong> applied for shifts on this event.
              </span>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!!EV.assignLock(ev.id)}
              onClick={() => accept(uniqueApplicants.map((u) => ({ employeeId: u.empId, role: u.roleName })))}
            >
              <Icon name="checkCircle" decorative className="icon-sm" /> Accept & assign all applicants
            </button>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 mb-2.5">
          <h2 className="text-[15px] font-semibold text-ink">
            Staffing{' '}
            <span className="text-ink-3 font-normal">
              · {countLabel(roles.length, 'role')} across {countLabel(eventDayCount(ev), 'day')}
            </span>
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!!EV.assignLock(ev.id)} onClick={() => onDialog({ kind: 'assign', split: null, role: null })}
            >
              <Icon name="userPlus" decorative className="icon-sm" /> Assign manually for event
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onDialog({ kind: 'shift' })}>
              <Icon name="plus" decorative className="icon-sm" /> Add shift
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {roles.map((r) => {
            const tn = coverageTone(r, r.start, r.end);
            const roleApplicants = Array.from(
              new Set(eventApps.filter((a) => a.role === r.role).map((a) => a.employeeId)),
            ).map((id) => employeeById(id)).filter((e): e is NonNullable<typeof e> => !!e);

            const open = openRoleName === r.role;
            return (
              <div
                key={r.role}
                role="button"
                tabIndex={0}
                aria-expanded={open}
                aria-label={`${r.role} — ${open ? 'hide' : 'show'} every day`}
                onClick={(e) => {
                  // The buttons inside the card keep their own jobs.
                  if ((e.target as HTMLElement).closest('button')) return;
                  toggleRole(r.role);
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleRole(r.role);
                  }
                }}
                className={`card p-3.5 flex flex-col justify-between cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  open ? 'border-accent ring-1 ring-accent' : 'hover:border-surface-line'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <h3 className="text-[14.5px] font-semibold text-ink leading-snug truncate flex items-center gap-1">
                        {r.role}
                        <Icon
                          name={open ? 'chevronUp' : 'chevronDown'}
                          decorative
                          className="icon-sm text-ink-3 shrink-0"
                        />
                      </h3>
                      <p className="text-[12px] text-ink-3 mt-0.5">
                        {fmtRange(r.start, r.end)} · {countLabel(r.days, 'day')}
                        {r.groups > r.days ? ` · ${countLabel(r.groups, 'role group')}` : ''}
                      </p>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-[16px] font-bold leading-none" style={{ color: TONE_HEX[tn] }}>
                        {r.filled}
                        <span className="text-[12px] text-ink-3">/{r.required}</span>
                      </div>
                      <div className="text-[11px] font-medium text-ink-3 mt-0.5">
                        {r.gap ? `${r.gap} short` : 'Filled'}
                      </div>
                    </div>
                  </div>

                  <div className="my-2.5">
                    <CoverageBar cov={r} tone={tn} height={4} />
                  </div>

                  {roleApplicants.length ? (
                    <div className="flex items-center justify-between gap-2 p-2 bg-surface-hover rounded-lg mb-2.5 text-[11.5px]">
                      <button
                        type="button"
                        className="flex items-center gap-1.5 min-w-0 text-left hover:opacity-80 transition cursor-pointer"
                        title="Click to select and assign specific applicants"
                        disabled={!!EV.assignLock(ev.id)} onClick={() => onDialog({ kind: 'assign', role: r })}
                      >
                        <span className="pill shrink-0" style={{ background: TONE_BG.info, color: TONE_HEX.info }}>
                          {countLabel(roleApplicants.length, 'applicant')}
                        </span>
                        <span className="text-ink font-semibold break-words">
                          {roleApplicants.map((e) => e.name).join(', ')}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs shrink-0"
                        title="Accept and assign all applicants at once"
                        disabled={!!EV.assignLock(ev.id)}
                        onClick={() => accept(roleApplicants.map((e) => ({ employeeId: e.id, role: r.role })))}
                      >
                        Accept all
                      </button>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {r.parts.map((part) => {
                      const c = splitCoverage(part.split);
                      const tp = coverageTone(c, part.shift.start, part.shift.end);
                      const sameDay = r.parts.filter(
                        (o) => fmtDate(o.shift.start) === fmtDate(part.shift.start),
                      );
                      const label =
                        sameDay.length > 1
                          ? `${fmtDate(part.shift.start)} ${fmtTime(part.shift.start)}`
                          : fmtDate(part.shift.start);
                      const active = activeSplit?.id === part.split.id;
                      return (
                        <button
                          key={part.split.id}
                          type="button"
                          title={`${part.shift.label} · ${fmtDate(part.shift.start)} — ${c.filled} of ${c.required}${
                            c.gap ? `, ${c.gap} short` : ', fully staffed'
                          }`}
                          onClick={() => {
                            onShift(part.shift.id);
                            onSplit(part.split.id);
                            setOpenRoleName(r.role);
                          }}
                          className={`text-left px-2 py-1 rounded-md border text-[11.5px] transition flex items-center gap-1.5 ${
                            active
                              ? 'bg-accent-soft border-accent ring-1 ring-accent font-medium text-ink'
                              : 'bg-surface border-surface-line-soft hover:border-surface-line text-ink-2'
                          }`}
                        >
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ background: TONE_HEX[tp] }}
                          />
                          <span>{label}</span>
                          <span className="font-semibold tabular-nums" style={{ color: TONE_HEX[tp] }}>
                            {c.filled}/{c.required}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2.5 border-t border-surface-line-soft mt-auto">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm flex-1 justify-center"
                    disabled={!!EV.assignLock(ev.id)} onClick={() => onDialog({ kind: 'assign', role: r })}
                  >
                    <Icon name="userPlus" decorative className="icon-sm" /> Assign
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm flex-1 justify-center"
                    disabled={!r.gap || !!EV.assignLock(ev.id)}
                    onClick={() => onDialog({ kind: 'callout', role: r })}
                  >
                    <Icon name="megaphone" decorative className="icon-sm" /> Callout
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {openRole ? (
        <RoleDaysPanel
          role={openRole}
          activeSplit={activeSplit}
          onSelect={(shiftId, splitId) => {
            onShift(shiftId);
            onSplit(splitId);
          }}
          onClose={() => setOpenRoleName(null)}
          onDialog={onDialog}
        />
      ) : (
      /* Selected shift -------------------------------------------------- */
      <section className="card mb-5" aria-label={shift.label}>
        {/* The header is tinted and the rows are not. Both sat on plain white
            with a hairline between them, and since the header's type was one
            step off the role name's, four bands of equal weight read as four
            peer rows — the shift and the roles inside it looked like the same
            kind of thing. */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 bg-surface-raised border-b border-surface-line rounded-t-[13px] border-l-4 border-l-accent">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold font-mono tracking-wider text-accent uppercase px-1.5 py-0.5 rounded bg-accent-soft border border-accent/20">
                SHIFT
              </span>
              <h3 className="text-[15px] font-bold text-ink">{shift.label}</h3>
            </div>
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              {fmtRange(shift.start, shift.end)} · {fmtDuration(shift.start, shift.end)} ·{' '}
              {countLabel(shift.splits.length, 'role group')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="text-right mr-1">
              <div className="text-[17px] font-bold tabular-nums leading-none" style={{ color: TONE_HEX[shTone] }}>
                {shCov.filled}
                <span className="text-[13px] text-ink-3">/{shCov.required}</span>
              </div>
              <div className="text-[11px] text-ink-3 mt-0.5">this shift</div>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onDialog({ kind: 'split', shiftId: shift.id })}
            >
              <Icon name="plus" decorative className="icon-sm" /> Add role group
            </button>
            <MenuButton
              label={`More actions for ${shift.label}`}
              items={[
                { label: 'Edit shift', icon: 'edit', onSelect: () => onDialog({ kind: 'shift', shift }) },
                '-',
                {
                  label: 'Delete shift',
                  icon: 'trash',
                  danger: true,
                  onSelect: () => onDialog({ kind: 'deleteShift', shift }),
                },
              ]}
            />
          </div>
        </div>

        {/* Role groups: full-width rows with coverage visible without
            expanding. Named by what they are; the database ID is small print. */}
        <div>
          {shift.splits.map((sp, i) => (
            <SplitRow
              key={sp.id}
              sp={sp}
              shift={shift}
              active={activeSplit?.id === sp.id}
              isLast={i === shift.splits.length - 1}
              onSelect={() => onSplit(sp.id)}
              onDialog={onDialog}
            />
          ))}
        </div>
      </section>
      )}

      {activeSplit ? (
        <AssignedStaffPanel
          sp={activeSplit}
          shift={shift}
          query={query}
          statusFilter={statusFilter}
          selected={selected}
          page={page}
          onQuery={onQuery}
          onStatusFilter={onStatusFilter}
          onSelected={onSelected}
          onPage={onPage}
          onDialog={onDialog}
        />
      ) : null}
    </>
  );
}

/**
 * Every day one role works, opened from its card. One block per shift (a day
 * can hold more than one), each with that role's groups as ordinary SplitRows,
 * so assigning, calling out and editing work exactly as on the shift view.
 * Picking a row drives the staff list underneath, as before.
 */
function RoleDaysPanel({
  role, activeSplit, onSelect, onClose, onDialog,
}: {
  role: EventRole;
  activeSplit: Split | null;
  onSelect: (shiftId: string, splitId: string) => void;
  onClose: () => void;
  onDialog: (d: Dialog) => void;
}) {
  const shifts: { shift: Shift; splits: Split[] }[] = [];
  role.parts.forEach(({ shift, split }) => {
    const last = shifts[shifts.length - 1];
    if (last && last.shift.id === shift.id) last.splits.push(split);
    else shifts.push({ shift, splits: [split] });
  });
  const tn = coverageTone(role, role.start, role.end);

  return (
    <section className="card mb-5" aria-label={`${role.role} — every day`}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 bg-surface-raised border-b border-surface-line rounded-t-[13px] border-l-4 border-l-accent">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold font-mono tracking-wider text-accent uppercase px-1.5 py-0.5 rounded bg-accent-soft border border-accent/20">
              ROLE
            </span>
            <h3 className="text-[15px] font-bold text-ink">{role.role}</h3>
          </div>
          <p className="text-[12.5px] text-ink-2 mt-0.5">
            {fmtRange(role.start, role.end)} · {countLabel(role.days, 'day')}
            {role.groups > role.days ? ` · ${countLabel(role.groups, 'role group')}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-right mr-1">
            <div className="text-[17px] font-bold tabular-nums leading-none" style={{ color: TONE_HEX[tn] }}>
              {role.filled}
              <span className="text-[13px] text-ink-3">/{role.required}</span>
            </div>
            <div className="text-[11px] text-ink-3 mt-0.5">{role.gap ? `${role.gap} short` : 'all days'}</div>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            <Icon name="chevronUp" decorative className="icon-sm" /> Close
          </button>
        </div>
      </div>

      {shifts.map(({ shift, splits }, si) => {
        const c = splits.map(splitCoverage).reduce(
          (a, b) => ({ filled: a.filled + b.filled, required: a.required + b.required }),
          { filled: 0, required: 0 },
        );
        return (
          <div key={shift.id} className={si === shifts.length - 1 ? '' : 'border-b border-surface-line'}>
            <div className="flex items-center justify-between gap-3 px-4 py-2 bg-surface-hover border-b border-surface-line-soft">
              <div className="text-[12.5px] text-ink">
                <span className="font-semibold">{fmtDate(shift.start)}</span>
                <span className="text-ink-3">
                  {' '}· {shift.label} · {fmtTime(shift.start)}–{fmtTime(shift.end)}
                </span>
              </div>
              <span className="text-[12px] tabular-nums text-ink-3">
                {c.filled}/{c.required} this day
              </span>
            </div>
            {splits.map((sp, i) => (
              <SplitRow
                key={sp.id}
                sp={sp}
                shift={shift}
                active={activeSplit?.id === sp.id}
                isLast={i === splits.length - 1}
                onSelect={() => onSelect(shift.id, sp.id)}
                onDialog={onDialog}
              />
            ))}
          </div>
        );
      })}
    </section>
  );
}

function SplitRow({
  sp, shift, active, isLast, onSelect, onDialog,
}: {
  sp: Split;
  shift: Shift;
  active: boolean;
  isLast: boolean;
  onSelect: () => void;
  onDialog: (d: Dialog) => void;
}) {
  const toast = useToast();
  const ev = useEvent();
  const c = splitCoverage(sp);
  const tn = coverageTone(c, shift.start, shift.end);

  return (
    <div
      className={`px-4 py-3.5 ${isLast ? '' : 'border-b border-surface-line-soft'} ${
        active ? 'bg-accent-soft' : ''
      } transition pl-6 border-l-2 ${
        active ? 'border-l-accent' : 'border-l-surface-line-soft hover:border-l-ink-3'
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <button type="button" className="flex-1 min-w-[260px] text-left group" aria-pressed={active} onClick={onSelect}>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[10px] font-semibold text-ink-3 uppercase tracking-wider px-1.5 py-0.5 rounded bg-surface-hover border border-surface-line-soft">
              ROLE GROUP
            </span>
            <span className="text-[14px] font-semibold text-ink group-hover:text-accent">{sp.role}</span>
            <span className="text-[12.5px] text-ink-3">· {c.required} needed</span>
          </div>
          <div className="flex items-center gap-x-3.5 gap-y-1 flex-wrap text-[11.5px] text-ink-3">
            <span>Pickup {sp.pickupTime ? sp.pickupTime : <span className="italic">not set</span>}</span>
            {/* Allocated pools replace the single office: "12 London + 5 Midlands"
                is the instruction staffing are working to. */}
            <span title={sp.pools?.length ? 'Pools set by operations in the allocation (WOA)' : undefined}>
              {sp.pools?.length ? ALLOC.describePools(sp.pools) : sp.office}
            </span>
            <span>{sp.uniform}</span>
            <span>{sp.travel}</span>
            <span className="opacity-60 font-mono">#{sp.id}</span>
          </div>
          {sp.tags.length ? (
            <div className="flex gap-1.5 mt-1.5">
              {sp.tags.map((t) => (
                <TagPill key={t} tagId={t} />
              ))}
            </div>
          ) : null}
        </button>

        <div className="w-40 shrink-0">
          <div className="flex items-baseline justify-between mb-1">
            <span className="text-[16px] font-bold tabular-nums" style={{ color: TONE_HEX[tn] }}>
              {c.filled}
              <span className="text-[12px] text-ink-3">/{c.required}</span>
            </span>
            <span className="text-[11px]" style={{ color: c.gap ? TONE_HEX[tn] : TONE_HEX.healthy }}>
              {c.gap ? `${c.gap} short` : 'covered'}
            </span>
          </div>
          <CoverageBar cov={c} tone={tn} height={5} />
          {c.awaiting ? <div className="text-[11px] text-status-at-risk mt-1">{c.awaiting} unconfirmed</div> : null}
        </div>

        {/* Two clearly different verbs. "Assign Employee" and "Fill Shift"
            sounded like the same action and nobody could predict which. */}
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" className="btn btn-secondary btn-sm" disabled={!!EV.assignLock(ev.id)} onClick={() => onDialog({ kind: 'assign', split: sp })}>
            <Icon name="userPlus" decorative className="icon-sm" /> Assign manually
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!c.gap || !!EV.assignLock(ev.id)}
            onClick={() => onDialog({ kind: 'callout', split: sp })}
          >
            <Icon name="megaphone" decorative className="icon-sm" /> Send callout
          </button>
          <MenuButton
            label={`More actions for ${sp.role}`}
            items={[
              {
                label: 'Edit role group',
                icon: 'edit',
                onSelect: () => onDialog({ kind: 'split', shiftId: shift.id, split: sp }),
              },
              { label: 'Who can work this', icon: 'tagging', onSelect: () => onDialog({ kind: 'requirements', split: sp }) },
              {
                label: 'Duplicate role group',
                icon: 'copy',
                hint: 'Copies the role, headcount and requirements. Staff are not copied across.',
                onSelect: () => {
                  const copy = EV.duplicateSplit(ev.id, shift.id, sp.id);
                  if (copy) toast(`${copy.role} duplicated — ${copy.required} needed, nobody assigned.`, { tone: 'healthy' });
                },
              },
              '-',
              { label: 'Delete role group', icon: 'trash', danger: true, onSelect: () => onDialog({ kind: 'deleteSplit', split: sp }) },
            ]}
          />
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- tier control -- */

/**
 * The Master Calendar's classification, and where it is set by hand after the
 * order.
 *
 * The band list itself is `tierMenuItems` in wof-ui, shared with the work-order
 * control: the same six bands in the same order, whichever screen you are on.
 * What differs, and is passed in, is the store it writes to and the figures it
 * falls back to — here the staffing plan, which is what will actually be
 * crewed. An override stops the event tracking that plan, which is the point of
 * setting one and why the menu says so.
 */
function TierControl({ ev }: { ev: EpEvent }) {
  const toast = useToast();
  const scale = C.eventScale(ev);
  const manual = C.manualScale(ev);
  const auto = C.assessScale(ev);

  const items = tierMenuItems({
    manual,
    computed: auto.auto,
    computedHint: `Peak ${auto.peakStaff} staff${
      auto.peakKitVolume ? `, ${auto.peakKitVolume.toFixed(2)} vehicle-equivalents of kit` : ''
    } on any one day`,
    denial: ROLES.denial('staffing.assign'),
    onPick: (next) => {
      EV.setScaleOverride(ev.id, next);
      toast(
        next
          ? `Tier set by hand to ${C.SCALE_LABEL[next]}.`
          : `Tier back to the computed figure — ${C.SCALE_LABEL[auto.auto]}.`,
        { tone: 'healthy' },
      );
    },
  });

  return (
    <TierTrigger
      scale={scale}
      label={`Tier: ${C.SCALE_LABEL[scale]}. Change how this event is classified.`}
      items={items}
    />
  );
}

/* ------------------------------------------------- assigned staff panel -- */

function AssignedStaffPanel({
  sp, shift, query, statusFilter, selected, page,
  onQuery, onStatusFilter, onSelected, onPage, onDialog,
}: {
  sp: Split;
  shift: Shift;
  query: string;
  statusFilter: string;
  selected: Set<string>;
  page: number;
  onQuery: (q: string) => void;
  onStatusFilter: (s: string) => void;
  onSelected: (s: Set<string>) => void;
  onPage: (p: number) => void;
  onDialog: (d: Dialog) => void;
}) {
  const toast = useToast();
  const ev = useEvent();
  const c = splitCoverage(sp);

  const rows = sp.assignments
    .map((a) => ({ a, emp: employeeById(a.employeeId)! }))
    .filter((r) => r.emp)
    .filter((r) => statusFilter === 'all' || r.a.confirmation === statusFilter)
    .filter((r) => !query || r.emp.name.toLowerCase().includes(query.toLowerCase()));

  const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * PER_PAGE, current * PER_PAGE);
  const sel = selected.size;

  // People who have asked for this role group and are not on it. Listed with the
  // staff rather than on another tab, because this is where the gap is filled.
  const accept = useAcceptApplicants(ev);
  usePortalVersion();
  const applicants = PORTAL.applications()
    .filter((x) => x.splitId === sp.id && x.status === 'applied')
    .filter((x) => !sp.assignments.some((a) => a.employeeId === x.employeeId && isOn(a)))
    .map((x) => ({ app: x, emp: employeeById(x.employeeId)! }))
    .filter((r) => r.emp && (statusFilter === 'all' || statusFilter === 'applied'))
    .filter((r) => !query || r.emp.name.toLowerCase().includes(query.toLowerCase()));
  const standby = sp.assignments.filter((a) => a.confirmation === 'standby').length;

  /** Group by confirmation, with a subtle group row — not the brightest band. */
  const order = ['confirmed', 'awaiting', 'standby', 'no-show', 'declined', 'cancelled'];
  const groups: Record<string, typeof pageRows> = {};
  pageRows.forEach((r) => {
    (groups[r.a.confirmation] ||= []).push(r);
  });

  return (
    <section className="card" aria-label="Assigned staff">
      <div className="px-4 py-3.5 border-b border-surface-line-soft">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">Assigned staff</h3>
            {/* One term, one counter. Was "Applicants" (heading), "Recipients
                in view: 15  Selected in view: 0  Total selected: 0". */}
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              {sp.role} · {countLabel(rows.length, 'worker')}
              {standby ? ` · ${standby} on standby` : ''}
              {applicants.length ? ` · ${countLabel(applicants.length, 'applicant')}` : ''}
              {sel ? (
                <>
                  {' · '}
                  <span className="text-accent font-semibold">{sel} selected</span>
                </>
              ) : null}
              {c.gap ? (
                <>
                  {' · '}
                  <span style={{ color: TONE_HEX.critical }}>{c.gap} still needed</span>
                </>
              ) : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-56">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none">
                <Icon name="search" decorative className="icon-sm" />
              </span>
              <input
                className="field pl-8 py-1.5 text-[13px]"
                type="search"
                value={query}
                placeholder="Filter by name…"
                aria-label="Filter assigned staff by name"
                onChange={(e) => onQuery(e.target.value)}
              />
            </div>
            <label className="sr-only" htmlFor="staff-status">
              Filter by status
            </label>
            <select
              className="field w-auto py-1.5 text-[13px]"
              id="staff-status"
              value={statusFilter}
              onChange={(e) => onStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="confirmed">Confirmed</option>
              <option value="awaiting">Awaiting confirmation</option>
              <option value="standby">On standby</option>
              <option value="applied">Applicants</option>
              <option value="no-show">No show</option>
              <option value="declined">Declined or cancelled by staff</option>
              <option value="cancelled">Cancelled by management</option>
            </select>
          </div>
        </div>

        {/* Selection toolbar: attached to its table, and only present once
            something is selected. */}
        {sel ? (
          <div className="flex items-center gap-2 mt-3 pt-3 border-t border-surface-line-soft">
            <span className="text-[13px] text-ink-2">{countLabel(sel, 'worker')} selected</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onDialog({ kind: 'notify', ids: [...selected] })}
            >
              <Icon name="bell" decorative className="icon-sm" /> Notify selected
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onDialog({ kind: 'status', ids: [...selected], split: sp })}
            >
              Change status
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSelected(new Set())}>
              Clear selection
            </button>
            <div className="flex-1" />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ color: 'var(--danger)' }}
              onClick={() => onDialog({ kind: 'removeSelected', ids: [...selected] })}
            >
              <Icon name="trash" decorative className="icon-sm" /> Remove from role
            </button>
          </div>
        ) : null}
      </div>

      {rows.length || applicants.length ? (
        <>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th style={{ width: 38 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all staff in view"
                      checked={sel === rows.length && rows.length > 0}
                      onChange={(e) => onSelected(e.target.checked ? new Set(rows.map((r) => r.emp.id)) : new Set())}
                    />
                    <span className="sr-only">Select</span>
                  </th>
                  <th>Worker</th>
                  <th>Office</th>
                  <th>Rating</th>
                  <th>Status</th>
                  <th>Check-in</th>
                  <th style={{ width: 52 }}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {order
                  .filter((k) => groups[k])
                  .map((k) => (
                    <Fragment key={`g-${k}`}>
                      <tr className="group-row">
                        <td colSpan={7}>
                          {k === 'declined'
                            ? 'Declined or cancelled by staff'
                            : assignmentMeta({ confirmation: k }).label}{' '}
                          · {groups[k].length}
                        </td>
                      </tr>
                      {groups[k].map((r) => (
                        <StaffRow
                          key={r.emp.id}
                          a={r.a}
                          emp={r.emp}
                          selected={selected.has(r.emp.id)}
                          onSelect={(on) => {
                            const next = new Set(selected);
                            if (on) next.add(r.emp.id);
                            else next.delete(r.emp.id);
                            onSelected(next);
                          }}
                          onRemove={() => onDialog({ kind: 'removeOne', empId: r.emp.id, splitId: sp.id })}
                          onNote={() => onDialog({ kind: 'note', empId: r.emp.id, splitId: sp.id })}
                          onChangeStatus={() => onDialog({ kind: 'status', ids: [r.emp.id], split: sp })}
                          onStatus={(next) => {
                            const restore = structuredClone(ev);
                            const n = EV.setConfirmationEvent(ev.id, [r.emp.id], next, sp.role);
                            toast(
                              `${r.emp.name} marked as ${statusMeta(next).label.toLowerCase()} across all days of ${sp.role} (${countLabel(n, 'shift assignment')} updated).`,
                              {
                                tone: next === 'declined' ? 'atRisk' : 'healthy',
                                action: { label: 'Undo', onSelect: () => EV.restoreEvent(restore) },
                              },
                            );
                          }}
                        />
                      ))}
                    </Fragment>
                  ))}
                {applicants.length && current === pages ? (
                  <>
                    <tr className="group-row">
                      <td colSpan={7}>Applicants · {applicants.length}</td>
                    </tr>
                    {applicants.map(({ app, emp }) => (
                      <tr key={app.id}>
                        <td />
                        <td>
                          <Link to={`/staff/${emp.id}`} className="flex items-center gap-2.5 no-underline group">
                            <Avatar hue={emp.hue} initials={emp.initials} size={28} />
                            <span className="min-w-0">
                              <span className="block text-[13.5px] text-ink group-hover:text-accent truncate">
                                {emp.name}
                              </span>
                              {app.note ? (
                                <span className="block text-[11.5px] text-ink-3 truncate">{app.note}</span>
                              ) : null}
                            </span>
                          </Link>
                        </td>
                        <td className="text-ink-2 text-[13px]">{emp.office}</td>
                        <td>
                          <Rating emp={emp} />
                        </td>
                        <td>
                          <Pill label="Applied" tone="info" hint="Asked for this role through the staff portal" />
                          <div className="text-[11px] text-ink-3 mt-0.5">{fmtDate(app.appliedAt)}</div>
                        </td>
                        <td colSpan={2}>
                          <ApplicantButtons
                            ev={ev}
                            onAccept={() => accept([{ employeeId: emp.id, role: app.role }])}
                            onReject={() => onDialog({ kind: 'reject', empId: emp.id, role: app.role })}
                          />
                        </td>
                      </tr>
                    ))}
                  </>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-surface-line-soft">
            <span className="text-[12.5px] text-ink-3">
              {rows.length
                ? `Showing ${(current - 1) * PER_PAGE + 1}–${Math.min(current * PER_PAGE, rows.length)} of ${countLabel(rows.length, 'worker')}`
                : 'Nobody assigned yet'}
            </span>
            {pages > 1 ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="btn-icon"
                  disabled={current === 1}
                  aria-label="Previous page"
                  onClick={() => onPage(current - 1)}
                >
                  <Icon name="chevronLeft" decorative />
                </button>
                <span className="text-[12.5px] text-ink-2 px-2 tabular-nums">
                  Page {current} of {pages}
                </span>
                <button
                  type="button"
                  className="btn-icon"
                  disabled={current === pages}
                  aria-label="Next page"
                  onClick={() => onPage(current + 1)}
                >
                  <Icon name="chevronRight" decorative />
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <EmptyState
          iconName="users"
          title={query || statusFilter !== 'all' ? 'No staff match these filters' : 'Nobody assigned yet'}
          body={
            query || statusFilter !== 'all' ? (
              'Clear the filters above to see everyone on this role group.'
            ) : (
              <>
                This role group needs <strong>{c.required}</strong> {c.required === 1 ? 'worker' : 'workers'}.
                Send a callout to invite available staff, or assign someone directly.
              </>
            )
          }
          action={
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary" disabled={!!EV.assignLock(ev.id)} onClick={() => onDialog({ kind: 'callout', split: sp })}>
                <Icon name="megaphone" decorative /> Send callout
              </button>
              <button type="button" className="btn btn-secondary" disabled={!!EV.assignLock(ev.id)} onClick={() => onDialog({ kind: 'assign', split: sp })}>
                <Icon name="userPlus" decorative /> Assign manually
              </button>
            </div>
          }
        />
      )}
      <span className="sr-only">{shift.label}</span>
    </section>
  );
}

function StaffRow({
  a,
  emp,
  selected,
  onSelect,
  onRemove,
  onNote,
  onChangeStatus,
  onStatus,
}: {
  a: Assignment;
  emp: ReturnType<typeof employeeById> & object;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onRemove: () => void;
  onNote: () => void;
  onChangeStatus: () => void;
  onStatus: (next: ConfirmationState) => void;
}) {
  const navigate = useNavigate();
  const ci = a.checkIn;

  return (
    <tr className={selected ? 'is-selected' : undefined}>
      <td>
        <input
          type="checkbox"
          checked={selected}
          aria-label={`Select ${emp.name}`}
          onChange={(e) => onSelect(e.target.checked)}
        />
      </td>
      <td>
        <Link to={`/staff/${emp.id}`} className="flex items-center gap-2.5 no-underline group">
          <Avatar hue={emp.hue} initials={emp.initials} size={28} />
          <span className="min-w-0">
            <span className="block text-[13.5px] text-ink group-hover:text-accent truncate">{emp.name}</span>
            {a.note ? <span className="block text-[11.5px] text-status-at-risk truncate">{a.note}</span> : null}
          </span>
        </Link>
      </td>
      <td className="text-ink-2 text-[13px]">{emp.office}</td>
      <td>
        <Rating emp={emp} />
      </td>
      {/* Status and Confirmation were adjacent columns that always agreed.
          Merged: the pill is the confirmation state, the sub-line explains the
          response that produced it. */}
      <td>
        <Pill
          status={a.confirmation}
          label={assignmentMeta(a).label}
          tone={assignmentMeta(a).tone}
          hint={assignmentMeta(a).hint}
        />
        <div className="text-[11px] text-ink-3 mt-0.5">
          {a.declineReason || `Responded: ${statusMeta(a.status).label}`}
        </div>
      </td>
      <td>
        {ci === 'approved' ? (
          <Pill status="worked" label="Approved" />
        ) : ci === 'pending' ? (
          <Pill status="pending" label="Awaiting approval" />
        ) : (
          <span className="text-ink-3 text-[13px]">—</span>
        )}
      </td>
      {/* One overflow per row instead of two live buttons × 15 rows, one of
          them a one-click destructive Remove. */}
      <td>
        <MenuButton
          label={`Actions for ${emp.name}`}
          items={[
            { label: 'View profile', icon: 'staff', onSelect: () => navigate(`/staff/${emp.id}`) },
            '-',
            // Confirming is the everyday one, so it stays one click. The rest
            // need a scope and sometimes a reason, which is a dialog's job.
            ...(isOn(a) && a.confirmation !== 'confirmed'
              ? [{ label: 'Mark confirmed (all days)', icon: 'checkCircle', onSelect: () => onStatus('confirmed' as const) }]
              : []),
            { label: 'Change status…', icon: 'edit', onSelect: onChangeStatus },
            '-' as const,
            { label: a.note ? 'Edit note' : 'Add a note', icon: 'fileText', onSelect: onNote },
            { label: 'Remove from shift', icon: 'trash', danger: true, onSelect: onRemove },
          ]}
        />
      </td>
    </tr>
  );
}

/* ==========================================================================
   TAB: All assigned staff (across every shift)
   ========================================================================== */

function AllStaffTab({
  ev,
  query,
  onQuery,
  onDialog,
}: {
  ev: EpEvent;
  query: string;
  onQuery: (q: string) => void;
  onDialog: (d: Dialog) => void;
}) {
  const toast = useToast();
  const accept = useAcceptApplicants(ev);
  usePortalVersion();

  const eventApps = PORTAL.applications().filter((a) => a.eventId === ev.id && a.status === 'applied');
  const applicantGroups = Array.from(
    new Set(eventApps.map((a) => `${a.employeeId}:${a.role}`)),
  )
    .map((key) => {
      const [empId, roleName] = key.split(':');
      const emp = employeeById(empId)!;
      return { emp, roleName };
    })
    .filter((x) => x.emp && (!query || x.emp.name.toLowerCase().includes(query.toLowerCase())));

  const rows = ev.shifts.flatMap((sh) =>
    sh.splits.flatMap((sp) =>
      sp.assignments
        .map((a) => ({ a, emp: employeeById(a.employeeId)!, sh, sp }))
        .filter((r) => r.emp)
        .filter((r) => !query || r.emp.name.toLowerCase().includes(query.toLowerCase())),
    ),
  );

  // Roll up per person: who is on this event, and how many shifts each.
  const byPerson = new Map<
    string,
    { emp: (typeof rows)[number]['emp']; shifts: typeof rows; confirmed: number; awaiting: number }
  >();
  rows.forEach((r) => {
    if (!byPerson.has(r.emp.id)) byPerson.set(r.emp.id, { emp: r.emp, shifts: [], confirmed: 0, awaiting: 0 });
    const p = byPerson.get(r.emp.id)!;
    p.shifts.push(r);
    if (r.a.confirmation === 'confirmed') p.confirmed++;
    if (r.a.confirmation === 'awaiting') p.awaiting++;
  });
  const people = [...byPerson.values()].sort((a, b) => a.emp.name.localeCompare(b.emp.name));

  return (
    <>
      {applicantGroups.length ? (
        <div className="card mb-4 border border-accent-soft p-3.5">
          <div className="flex items-center justify-between gap-3 mb-2.5">
            <div>
              <h4 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                <span className="pill" style={{ background: TONE_BG.info, color: TONE_HEX.info }}>
                  {applicantGroups.length}
                </span>
                Applicants awaiting decision
              </h4>
              <p className="text-[12px] text-ink-3">Workers who applied for roles on this event via the Staff Portal</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Office</th>
                  <th>Applied Role</th>
                  <th>Rating</th>
                  <th style={{ width: 170 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {applicantGroups.map(({ emp, roleName }) => (
                  <tr key={`${emp.id}-${roleName}`}>
                    <td>
                      <Link to={`/staff/${emp.id}`} className="flex items-center gap-2.5 no-underline group">
                        <Avatar hue={emp.hue} initials={emp.initials} size={28} />
                        <span className="text-[13.5px] text-ink group-hover:text-accent font-medium">{emp.name}</span>
                      </Link>
                    </td>
                    <td className="text-ink-2 text-[13px]">{emp.office}</td>
                    <td className="text-ink text-[13px] font-medium">{roleName}</td>
                    <td>
                      <Rating emp={emp} />
                    </td>
                    <td>
                      <ApplicantButtons
                        ev={ev}
                        onAccept={() => accept([{ employeeId: emp.id, role: roleName }])}
                        onReject={() => onDialog({ kind: 'reject', empId: emp.id, role: roleName })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <section className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 border-b border-surface-line-soft">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">Everyone on this event</h3>
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              {countLabel(people.length, 'worker')} across {countLabel(ev.shifts.length, 'shift')} · {rows.length}{' '}
              total assignments
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-56">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none">
                <Icon name="search" decorative className="icon-sm" />
              </span>
              <input
                className="field pl-8 py-1.5 text-[13px]"
                type="search"
                value={query}
                placeholder="Filter by name…"
                aria-label="Filter workers by name"
                onChange={(e) => onQuery(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!people.length}
              onClick={() => {
                const n = downloadWhosComing(ev);
                toast(`Downloaded — ${countLabel(n, 'worker')} across ${countLabel(ev.shifts.length, 'shift')}.`, {
                  tone: 'healthy',
                });
              }}
            >
              <Icon name="download" decorative className="icon-sm" /> Download list
            </button>
          </div>
        </div>

        {people.length ? (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Office</th>
                  <th>Rating</th>
                  <th>Shifts on this event</th>
                  <th>Confirmed</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.emp.id}>
                    <td>
                      <Link to={`/staff/${p.emp.id}`} className="flex items-center gap-2.5 no-underline group">
                        <Avatar hue={p.emp.hue} initials={p.emp.initials} size={28} />
                        <span className="text-[13.5px] text-ink group-hover:text-accent">{p.emp.name}</span>
                      </Link>
                    </td>
                    <td className="text-ink-2 text-[13px]">{p.emp.office}</td>
                    <td>
                      <Rating emp={p.emp} />
                    </td>
                    <td className="text-[13px] text-ink-2">
                      {Array.from(new Set(p.shifts.map((s) => s.sh.label))).join(', ')}
                    </td>
                    <td>
                      <Pill
                        status={p.awaiting ? 'awaiting' : 'confirmed'}
                        label={`${p.confirmed}/${p.shifts.length} confirmed`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            iconName="users"
            title="No workers assigned yet"
            body="Assign staff to a role group, or send a callout to invite available workers."
          />
        )}
      </section>
    </>
  );
}

/* ------------------------------------------------ applicants + status -- */

/** Accept applicants and say what happened, including anyone who could not be placed. */
function useAcceptApplicants(ev: EpEvent) {
  const toast = useToast();
  return (picks: { employeeId: string; role: string }[]) => {
    const undo = ONDAY.snapshot(ev.id, picks.map((p) => p.employeeId));
    const r = ONDAY.acceptApplicants(ev, picks);
    const placed = picks.length - r.refused.length;
    if (r.refused.length)
      toast(
        `Not assigned — ${r.refused.map((x) => `${x.name}: ${x.reason}`).join('; ')}. Still listed as ${
          r.refused.length === 1 ? 'an applicant' : 'applicants'
        }.`,
        { tone: 'critical' },
      );
    if (placed) {
      const who =
        placed === 1 && picks.length === 1
          ? employeeById(picks[0].employeeId)?.name || 'Applicant'
          : countLabel(placed, 'applicant');
      toast(`${who} accepted, on ${countLabel(r.shifts, 'shift')}, and asked to confirm.`, {
        tone: 'healthy',
        action: { label: 'Undo', onSelect: undo },
      });
    }
  };
}

function ApplicantButtons({
  ev,
  onAccept,
  onReject,
}: {
  ev: EpEvent;
  onAccept: () => void;
  onReject: () => void;
}) {
  const lock = EV.assignLock(ev.id);
  const why = ROLES.denial('staffing.assign');
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        className="btn btn-primary btn-xs"
        disabled={!!lock || !!why}
        title={lock || why || undefined}
        onClick={onAccept}
      >
        Accept
      </button>
      <button
        type="button"
        className="btn btn-secondary btn-xs"
        disabled={!!why}
        title={why || undefined}
        onClick={onReject}
      >
        Reject
      </button>
    </div>
  );
}

function RejectApplicantDialog({ empId, role, onClose }: { empId: string; role: string; onClose: () => void }) {
  const ev = useEvent();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const name = employeeById(empId)?.name || 'Applicant';

  return (
    <Modal
      title={`Reject ${name}?`}
      width={480}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              const undo = ONDAY.snapshot(ev.id, [empId]);
              PORTAL.rejectApplication(ev.id, empId, role, reason);
              onClose();
              toast(`${name}'s application was rejected.`, {
                tone: 'neutral',
                action: { label: 'Undo', onSelect: undo },
              });
            }}
          >
            Reject application
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 leading-relaxed mb-4">
        This turns down their application for every day of <strong className="text-ink">{role}</strong> on {ev.name}.
        They will see “Not selected” in My shifts. You can still assign them later.
      </p>
      <label className="block">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
          Reason <span className="font-normal text-ink-3">Optional — the worker sees this</span>
        </span>
        <input
          className="field"
          placeholder="e.g. All places on this role are filled"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
    </Modal>
  );
}

const STATES: { k: ConfirmationState; label: string; hint: string }[] = [
  { k: 'confirmed', label: 'Confirmed', hint: 'Coming. The only status that counts as filled.' },
  { k: 'awaiting', label: 'Awaiting confirmation', hint: 'Asked, and has not answered yet.' },
  { k: 'standby', label: 'On standby', hint: 'In reserve. Keeps the day free but fills no place.' },
  { k: 'declined', label: 'Declined or cancelled by staff', hint: 'Their decision.' },
  { k: 'cancelled', label: 'Cancelled by management', hint: 'Your decision. Not held against them.' },
  { k: 'no-show', label: 'No show', hint: 'Did not turn up. Goes to Check-ins for approval before it affects their rating.' },
];

function StatusDialog({
  ids,
  split,
  onClose,
  onSaved,
}: {
  ids: string[];
  split: Split;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ev = useEvent();
  const toast = useToast();
  const one = ids.length === 1 ? split.assignments.find((a) => a.employeeId === ids[0]) : undefined;
  const [state, setStateValue] = useState<ConfirmationState>(one?.confirmation ?? 'confirmed');
  const [scope, setScope] = useState<'one' | 'rest'>('one');
  const [reason, setReason] = useState(one?.declineReason ?? '');

  const shift = shiftOf(ev, split.id)!;
  const started = new Date() >= new Date(shift.start);
  // The days still to come for this role. Yesterday is a record, not a plan.
  const rest = ev.shifts
    .filter((sh) => sh.id === shift.id || new Date(sh.end) >= new Date())
    .flatMap((sh) => sh.splits)
    .filter((p) => p.role === split.role && p.assignments.some((a) => ids.includes(a.employeeId)))
    .map((p) => p.id);
  const canSpread = rest.length > 1 && state !== 'no-show';
  const wantsReason = state === 'declined' || state === 'cancelled' || state === 'no-show';
  const who = ids.length === 1 ? employeeById(ids[0])?.name || 'Worker' : countLabel(ids.length, 'worker');

  const save = () => {
    const undo = ONDAY.snapshot(ev.id, ids);
    const r = ONDAY.setStatus(ev, {
      splitIds: canSpread && scope === 'rest' ? rest : [split.id],
      employeeIds: ids,
      state,
      reason: wantsReason ? reason : '',
    });
    if (r.refused.length)
      toast(
        `Not changed — ${[...new Set(r.refused.map((x) => `${employeeById(x.employeeId)?.name}: ${x.reason}`))].join('; ')}.`,
        { tone: 'critical' },
      );
    if (r.changed)
      toast(`${who} — ${STATES.find((x) => x.k === state)!.label.toLowerCase()}, ${countLabel(r.changed, 'shift')}.`, {
        tone: state === 'confirmed' ? 'healthy' : 'neutral',
        action: { label: 'Undo', onSelect: undo },
      });
    onSaved();
  };

  return (
    <Modal
      title={`Change status · ${who}`}
      width={520}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={save}>
            Save status
          </button>
        </>
      }
    >
      <p className="text-[13px] text-ink-2 mb-3">
        {split.role} · {fmtRange(shift.start, shift.end)}
      </p>
      <fieldset className="border-0 p-0 m-0 grid gap-1.5">
        <legend className="sr-only">Status</legend>
        {STATES.map((s) => {
          const off = s.k === 'no-show' && !started;
          return (
            <label
              key={s.k}
              className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border ${
                state === s.k ? 'border-accent bg-surface-raised' : 'border-surface-line-soft'
              } ${off ? 'opacity-55' : 'cursor-pointer'}`}
            >
              <input
                type="radio"
                name="status"
                className="mt-1"
                checked={state === s.k}
                disabled={off}
                onChange={() => setStateValue(s.k)}
              />
              <span>
                <span className="block text-[13.5px] text-ink">{s.label}</span>
                <span className="block text-[12px] text-ink-3">
                  {off ? 'Available once the shift has started.' : s.hint}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>

      {wantsReason ? (
        <label className="block mt-3.5">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
            Reason <span className="font-normal text-ink-3">Optional</span>
          </span>
          <input
            className="field"
            placeholder="e.g. Rang in sick at 06:15"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      ) : null}

      {canSpread ? (
        <label className="block mt-3.5">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Apply to</span>
          <select className="field" value={scope} onChange={(e) => setScope(e.target.value as 'one' | 'rest')}>
            <option value="one">This shift only</option>
            <option value="rest">All remaining {split.role} shifts ({rest.length})</option>
          </select>
        </label>
      ) : null}
    </Modal>
  );
}

/* ==========================================================================
   TAB: Who's coming
   ==========================================================================

   The screen for the morning of the job. Everything on it is one of three
   questions: have they confirmed, are they on their way, are they here. */

function OnDayTab({ ev }: { ev: EpEvent }) {
  const toast = useToast();
  useCheckInsVersion();
  const { all: dayList, open } = ONDAY.days(ev);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusOf, setStatusOf] = useState<ONDAY.BoardRow | null>(null);
  const [, tick] = useState(0);

  // "12 min late" goes stale while somebody is looking at it.
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);

  if (!dayList.length)
    return (
      <div className="card">
        <EmptyState iconName="calendar" title="No shifts yet" body="Add a shift and assign staff, and they appear here on the day." />
      </div>
    );

  const day = picked && dayList.includes(picked) ? picked : open;
  const rows = ONDAY.board(ev, day);
  const shown = rows.filter((r) => !query || r.emp.name.toLowerCase().includes(query.toLowerCase()));
  const t = ONDAY.totals(rows);
  const toRemind = rows.filter(ONDAY.needsReminder);
  const why = ROLES.denial('staffing.assign');
  const over = rows.length > 0 && rows.every((r) => !r.canClock && new Date(r.end) < new Date());

  const remind = (list: ONDAY.BoardRow[]) => {
    const bySplit = new Map<string, string[]>();
    list.forEach((r) => bySplit.set(r.split.id, [...(bySplit.get(r.split.id) || []), r.emp.id]));
    bySplit.forEach((who, splitId) => EV.setOnRoute(ev.id, splitId, who, 'asked'));
    NOTIFY.workersNotified({
      eventId: ev.id,
      shiftLabel: fmtDate(day),
      employeeIds: [...new Set(list.map((r) => r.emp.id))],
      message: 'Are you on your way? Please confirm in My shifts.',
    });
    toast(
      `Reminder recorded for ${list.length === 1 ? list[0].emp.name : countLabel(list.length, 'worker')}. They can answer in My shifts.`,
      { tone: 'info' },
    );
  };

  const act = (done: boolean, undo: () => void, msg: string) =>
    done
      ? toast(msg, { tone: 'healthy', action: { label: 'Undo', onSelect: undo } })
      : toast('That could not be recorded. The hours may already be settled.', { tone: 'critical' });

  const now = () => fmtTime(`${EV.local(new Date())}:00`);
  const doIn = (r: ONDAY.BoardRow) => {
    const undo = ONDAY.snapshot(ev.id, [r.emp.id]);
    act(ONDAY.checkIn(ev, r), undo, `${r.emp.name} checked in at ${now()}.`);
  };
  const doOut = (r: ONDAY.BoardRow) => {
    const undo = ONDAY.snapshot(ev.id, [r.emp.id]);
    act(ONDAY.checkOut(ev, r), undo, `${r.emp.name} checked out at ${now()}. The hours are in Check-ins for approval.`);
  };

  return (
    <>
      {dayList.length > 1 ? (
        <div className="flex flex-wrap gap-1.5 mb-4" role="group" aria-label="Day">
          {dayList.map((d) => (
            <button
              key={d}
              type="button"
              className={`btn btn-sm ${d === day ? 'btn-primary' : 'btn-secondary'}`}
              aria-pressed={d === day}
              onClick={() => setPicked(d)}
            >
              {fmtDate(d)}
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3 mb-5">
        <Kpi label="Confirmed" value={t.expected} sub={t.unconfirmed ? `${t.unconfirmed} still to answer` : 'Everyone has answered'} tone="neutral" />
        <Kpi label="On their way" value={t.onRoute} sub="Said they have set off" tone="info" />
        <Kpi label="Here now" value={t.in} sub={t.out ? `${t.out} finished and checked out` : 'Checked in'} tone="healthy" />
        <Kpi label="Late" value={t.late} sub="Started, not checked in" tone={t.late ? 'critical' : 'neutral'} />
        <Kpi label="No show" value={t.noShow} sub={`${t.standby} on standby`} tone={t.noShow ? 'critical' : 'neutral'} />
      </div>

      <section className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 border-b border-surface-line-soft">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">Who's coming · {fmtDate(day)}</h3>
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              {over
                ? 'This day is over. Correct any hours in Check-ins or Timesheets.'
                : `Check-in opens ${ONDAY.EARLY_IN_H} hours before each shift. Checking out sends the hours for approval.`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              className="field w-52 py-1.5 text-[13px]"
              type="search"
              value={query}
              placeholder="Filter by name…"
              aria-label="Filter by name"
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!toRemind.length || over || !!why}
              title={why || 'Asks everyone confirmed who has not said they are on their way'}
              onClick={() => remind(toRemind)}
            >
              <Icon name="bell" decorative className="icon-sm" /> Send reminders · {over ? 0 : toRemind.length}
            </button>
          </div>
        </div>

        {shown.length ? (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Contact</th>
                  <th>Role and time</th>
                  <th>Status</th>
                  <th>On their way</th>
                  <th>On site</th>
                  <th style={{ width: 160 }}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const m = assignmentMeta(r.a);
                  const waiting = r.presence === 'expected' || r.presence === 'late';
                  const standby = r.a.confirmation === 'standby';
                  return (
                    <tr key={r.key}>
                      <td>
                        <Link to={`/staff/${r.emp.id}`} className="flex items-center gap-2.5 no-underline group">
                          <Avatar hue={r.emp.hue} initials={r.emp.initials} size={28} />
                          <span className="text-[13.5px] text-ink group-hover:text-accent">{r.emp.name}</span>
                        </Link>
                      </td>
                      <td className="text-[12.5px]">
                        <a href={`tel:${r.emp.phone.replace(/\s+/g, '')}`} className="block text-ink-2 no-underline hover:text-accent whitespace-nowrap">
                          {r.emp.phone}
                        </a>
                        <a href={`mailto:${r.emp.email}`} className="block text-ink-3 no-underline hover:text-accent">
                          {r.emp.email}
                        </a>
                      </td>
                      <td>
                        <div className="text-[13px] text-ink">{r.split.role}</div>
                        <div className="text-[12px] text-ink-3 tabular-nums">
                          {fmtTime(r.start)}–{fmtTime(r.end)}
                        </div>
                      </td>
                      <td>
                        <Pill status={r.a.confirmation} label={m.label} tone={m.tone} hint={m.hint} />
                      </td>
                      <td className="text-[12.5px] text-ink-2">
                        {r.a.onRoute === 'yes' ? (
                          <>
                            <Pill label="Yes" tone="healthy" hint={false} />
                            <div className="text-[11px] text-ink-3 mt-0.5">{fmtTime(r.a.onRouteAt || '')}</div>
                          </>
                        ) : r.a.onRoute === 'asked' && waiting ? (
                          <>
                            <Pill label="Asked" tone="atRisk" hint={false} />
                            <div className="text-[11px] text-ink-3 mt-0.5">{fmtTime(r.a.onRouteAt || '')}</div>
                          </>
                        ) : (
                          <span className="text-ink-3">—</span>
                        )}
                      </td>
                      <td className="text-[13px] tabular-nums">
                        {r.presence === 'in' ? (
                          <Pill label={`In ${fmtTime(r.clock!.actualIn!)}`} tone="healthy" hint={false} />
                        ) : r.presence === 'out' ? (
                          <span className="text-ink-2">
                            {r.clock?.actualIn
                              ? `${fmtTime(r.clock.actualIn)}–${r.clock.actualOut ? fmtTime(r.clock.actualOut) : 'no clock-out'}`
                              : 'Worked, hours approved'}
                          </span>
                        ) : r.presence === 'late' ? (
                          over ? (
                            <span className="text-ink-3">No check-in</span>
                          ) : (
                            <Pill label={lateLabel(r.lateBy)} tone={r.lateBy >= 10 ? 'critical' : 'atRisk'} hint={false} />
                          )
                        ) : r.presence === 'no-show' ? (
                          <span className="text-ink-3">Did not arrive</span>
                        ) : (
                          <span className="text-ink-3">—</span>
                        )}
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1.5">
                          {r.presence === 'in' ? (
                            <button type="button" className="btn btn-secondary btn-sm" disabled={!!why} title={why || undefined} onClick={() => doOut(r)}>
                              Check out
                            </button>
                          ) : waiting || standby ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={!r.canClock || !!why}
                              title={why || (r.canClock ? undefined : 'Not open for check-in at this time')}
                              onClick={() => doIn(r)}
                            >
                              Check in
                            </button>
                          ) : null}
                          <MenuButton
                            label={`More for ${r.emp.name}`}
                            items={[
                              ...(waiting && r.a.confirmation === 'confirmed' && r.a.onRoute !== 'yes' && !over
                                ? [
                                    {
                                      label: 'Mark on their way',
                                      icon: 'checkCircle',
                                      onSelect: () => {
                                        EV.setOnRoute(ev.id, r.split.id, [r.emp.id], 'yes');
                                      },
                                    },
                                    { label: 'Send reminder', icon: 'bell', onSelect: () => remind([r]) },
                                  ]
                                : []),
                              { label: 'Change status…', icon: 'edit', onSelect: () => setStatusOf(r) },
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            iconName="users"
            title={query ? 'Nobody matches that name' : 'Nobody assigned to this day'}
            body={query ? 'Clear the filter to see everyone.' : 'Assign staff in Shifts & staffing and they appear here.'}
          />
        )}
      </section>

      {statusOf ? (
        <StatusDialog
          ids={[statusOf.emp.id]}
          split={statusOf.split}
          onClose={() => setStatusOf(null)}
          onSaved={() => setStatusOf(null)}
        />
      ) : null}
    </>
  );
}

const lateLabel = (mins: number): string =>
  mins < 60 ? `${mins} min late` : `${Math.floor(mins / 60)}h ${mins % 60}m late`;

/* ==========================================================================
   TAB: Check-ins
   ========================================================================== */

function CheckInsTab({ ev }: { ev: EpEvent }) {
  const toast = useToast();
  useCheckInsVersion();
  const [adjusting, setAdjusting] = useState<CheckIn | null>(null);
  const [rejecting, setRejecting] = useState<CheckIn | null>(null);
  const rows = CHECKINS.pending(ev.id);
  const value = CHECKINS.queueValue(ev.id);

  return (
    <section className="card">
      <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-surface-line-soft">
        <div>
          <h3 className="text-[15px] font-semibold text-ink">Check-ins awaiting approval</h3>
          {/* The queue's size was the only thing stated. Its *value* is what
              makes it urgent — these are hours somebody has worked and not been
              paid for. */}
          <p className="text-[12.5px] text-ink-2 mt-0.5">
            {countLabel(value.rows, 'row')} · {value.hours} unpaid hours
            {value.flagged ? (
              <>
                {' · '}
                <span className="text-status-at-risk">{value.flagged} flagged</span>
              </>
            ) : null}
          </p>
        </div>
        {rows.filter((c) => !c.flag).length ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              const r = CHECKINS.approveClean(ev.id);
              toast(
                `${countLabel(r.count, 'clean timesheet')} approved — ${r.hours} hours released to payroll.${
                  value.flagged ? ` ${value.flagged} flagged ${value.flagged === 1 ? 'row' : 'rows'} still need review.` : ''
                }`,
                { tone: 'healthy' },
              );
            }}
          >
            <Icon name="check" decorative className="icon-sm" /> Approve all clean rows
          </button>
        ) : null}
      </div>

      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead>
              <tr>
                <th>Worker</th>
                <th>Role</th>
                <th>Scheduled</th>
                <th>Actual</th>
                <th>Flag</th>
                <th style={{ width: 150 }}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const emp = employeeById(c.employeeId)!;
                return (
                  <tr key={c.id}>
                    <td>
                      <span className="flex items-center gap-2.5">
                        <Avatar hue={emp.hue} initials={emp.initials} size={26} />
                        <span className="text-[13.5px] text-ink">{emp.name}</span>
                      </span>
                    </td>
                    <td className="text-ink-2 text-[13px]">{c.role}</td>
                    <td className="text-ink-2 text-[13px] tabular-nums">
                      {fmtTime(c.scheduledIn)}–{fmtTime(c.scheduledOut)}
                    </td>
                    <td className={`text-[13px] tabular-nums ${c.flag ? 'text-status-at-risk' : 'text-ink-2'}`}>
                      {c.actualIn ? fmtTime(c.actualIn) : '—'}–{c.actualOut ? fmtTime(c.actualOut) : '—'}
                    </td>
                    <td>
                      {c.flag ? (
                        <Pill
                          label={c.flag}
                          tone={c.flag.includes('No show') ? 'critical' : 'atRisk'}
                          hint={false}
                        />
                      ) : (
                        <Pill status="worked" label="Clean" hint={false} />
                      )}
                    </td>
                    <td>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            const r = CHECKINS.approve(c.id, { by: ROLES.actingActor().by });
                            if (!r.ok) return;
                            toast(
                              ROLES.can('pay.view')
                                ? `${emp.name} approved — ${r.hours} hours at ${money(
                                    CHECKINS.payFor(c, r.hours, W.payFloorFor(c.eventId, c.actualIn || c.scheduledIn)),
                                  )} gross.`
                                : `${emp.name} approved — ${r.hours} hours.`,
                              {
                                tone: 'healthy',
                                action: { label: 'Undo', onSelect: () => CHECKINS.reopen(c.id) },
                              },
                            );
                          }}
                        >
                          Approve
                        </button>
                        <MenuButton
                          label={`More actions for ${emp.name}'s check-in`}
                          items={[
                            {
                              label: 'Adjust times and approve',
                              icon: 'clock',
                              hint: c.flag
                                ? 'The usual fix for a flagged row'
                                : 'Correct the clock times before releasing to payroll',
                              onSelect: () => setAdjusting(c),
                            },
                            '-',
                            {
                              label: 'Reject check-in',
                              icon: 'ban',
                              danger: true,
                              hint: 'No attendance row is written and no hours are paid',
                              onSelect: () => setRejecting(c),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          iconName="checkCircle"
          title="All caught up"
          body="Every check-in for this event has been approved. New rows appear here as workers clock out."
          action={
            <Link className="btn btn-secondary" to="/timesheets">
              View timesheets
            </Link>
          }
        />
      )}

      {adjusting ? (
        <AdjustCheckInDialog
          c={adjusting}
          onClose={() => setAdjusting(null)}
          onApproved={(hours, gross) => {
            const name = employeeById(adjusting.employeeId)?.name;
            setAdjusting(null);
            toast(`${name} approved at ${hours} hours — ${money(gross)} gross.`, { tone: 'healthy' });
          }}
        />
      ) : null}

      {rejecting ? (
        <RejectCheckInDialog
          c={rejecting}
          onClose={() => setRejecting(null)}
          onRejected={() => {
            const name = employeeById(rejecting.employeeId)?.name;
            setRejecting(null);
            toast(`${name}'s check-in rejected — no hours paid.`, { tone: 'critical' });
          }}
        />
      ) : null}
    </section>
  );
}

/* ==========================================================================
   TAB: Details & locations
   --------------------------------------------------------------------------
   "Add Location" and "Event Location Tagging" were two separate actions with an
   unclear relationship. Merged into one Locations section.
   ========================================================================== */

function DetailsTab({ ev, onDialog }: { ev: EpEvent; onDialog: (d: Dialog) => void }) {
  const client = clientById(ev.clientId)!;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="card">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-surface-line-soft">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">Locations</h3>
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              Where staff report, and what each location requires.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onDialog({ kind: 'location' })}>
            <Icon name="plus" decorative className="icon-sm" /> Add location
          </button>
        </div>
        {ev.locations.length ? (
          <div>
            {ev.locations.map((l, i) => (
              <div key={l.id} className={`flex items-start gap-3 px-4 py-3 ${i ? 'border-t border-surface-line-soft' : ''}`}>
                <span className="text-ink-3 mt-0.5">
                  <Icon name="mapPin" decorative />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13.5px] text-ink">{l.name}</div>
                  {l.note ? <div className="text-[12px] text-ink-3 mt-0.5">{l.note}</div> : null}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onDialog({ kind: 'requirements', split: null, scope: 'location' })}
                >
                  Requirements
                </button>
                <MenuButton
                  label={`Actions for ${l.name}`}
                  items={[
                    { label: 'Edit location', icon: 'edit', onSelect: () => onDialog({ kind: 'location', loc: l }) },
                    '-',
                    {
                      label: 'Remove location',
                      icon: 'trash',
                      danger: true,
                      onSelect: () => onDialog({ kind: 'deleteLocation', loc: l }),
                    },
                  ]}
                />
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            iconName="mapPin"
            title="No locations set"
            body="Add the places staff should report to so they appear in shift confirmations."
          />
        )}
      </section>

      <section className="card">
        <div className="px-4 py-3.5 border-b border-surface-line-soft">
          <h3 className="text-[15px] font-semibold text-ink">Additional information</h3>
          <p className="text-[12.5px] text-ink-2 mt-0.5">Sent to every worker with their shift confirmation.</p>
        </div>
        <div className="px-4 py-3.5">
          {ev.additionalInfo ? (
            <p className="text-[13.5px] text-ink-2 leading-relaxed">{ev.additionalInfo}</p>
          ) : (
            <p className="text-[13.5px] text-ink-3 italic">Nothing added yet.</p>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm mt-3.5"
            onClick={() => onDialog({ kind: 'info' })}
          >
            <Icon name="edit" decorative className="icon-sm" />{' '}
            {ev.additionalInfo ? 'Edit information' : 'Add information'}
          </button>
        </div>
      </section>

      <section className="card lg:col-span-2">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-surface-line-soft">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">Debrief</h3>
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              {ev.debrief
                ? `Last saved ${fmtDate(ev.debrief.savedAt)}${ev.debrief.savedBy ? ` by ${ev.debrief.savedBy}` : ''}.`
                : 'What changed on the day, and what to charge or do differently next time.'}
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onDialog({ kind: 'debrief' })}>
            <Icon name={ev.debrief ? 'edit' : 'plus'} decorative className="icon-sm" />{' '}
            {ev.debrief ? 'Edit debrief' : 'Add debrief'}
          </button>
        </div>
        <div className="px-4 py-3.5">
          {ev.debrief ? (
            <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3.5">
              {DEBRIEF_FIELDS.filter((f) => ev.debrief![f.key]).map((f) => (
                <div key={f.key}>
                  <dt className="text-[12.5px] font-medium text-ink-3">{f.label}</dt>
                  <dd className="text-[13.5px] text-ink-2 leading-relaxed whitespace-pre-line mt-0.5">
                    {ev.debrief![f.key]}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-[13.5px] text-ink-3 italic">No debrief yet.</p>
          )}
        </div>
      </section>

      <section className="card lg:col-span-2">
        <div className="px-4 py-3.5 border-b border-surface-line-soft">
          <h3 className="text-[15px] font-semibold text-ink">Who can work this event</h3>
          {/* The four-way "Tagging" ambiguity, resolved. All three event-level
              tagging entry points live here, named by outcome. */}
          <p className="text-[12.5px] text-ink-2 mt-0.5">
            Requirements decide which staff are eligible. Client defaults apply to every event for{' '}
            {client.name}; event requirements apply here only.
          </p>
        </div>
        <div className="grid sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-surface-line-soft">
          <div className="px-4 py-3.5">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[13px] font-semibold text-ink">Client defaults</span>
              <Link className="btn btn-ghost btn-sm" to={`/clients?id=${client.id}`}>
                Manage
              </Link>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {client.tags.length ? (
                client.tags.map((t) => <TagPill key={t} tagId={t} />)
              ) : (
                <span className="text-[12.5px] text-ink-3 italic">No client defaults</span>
              )}
            </div>
          </div>
          <div className="px-4 py-3.5">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[13px] font-semibold text-ink">This event</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onDialog({ kind: 'requirements', split: null })}
              >
                Manage
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ev.requiresAccreditation ? (
                <span className="pill" style={{ background: TONE_BG.info, color: TONE_HEX.info }}>
                  Accreditation required
                </span>
              ) : (
                <span className="text-[12.5px] text-ink-3 italic">No event-specific requirements</span>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/* ==========================================================================
   DIALOGS
   ========================================================================== */

function CalloutDialog({
  ev,
  split,
  role,
  onCriteria,
  onClose,
}: {
  ev: EpEvent;
  split?: Split | null;
  role?: EventRole | null;
  onCriteria: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const [to, setTo] = useState('tiered');
  const roleName = split ? split.role : role ? role.role : null;
  const gap = split ? splitCoverage(split).gap : role ? role.gap : eventCoverage(ev).gap;
  const pool = EMPLOYEES.filter((e) => e.status === 'verified' && e.available);
  const eligible = pool.length;
  // The reward, in its most concrete form: a head start measured in hours.
  const trusted = pool.filter((e) => RATING.score(e).band.id === 'trusted').length;
  const reliable = pool.filter((e) => RATING.score(e).band.id === 'reliable').length;

  return (
    <Modal
      title={roleName ? `Send callout · ${roleName}` : 'Send callout'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              const audience =
                to === 'tiered'
                  ? `${trusted} Trusted first, then ${reliable} Reliable, then the remaining ${eligible - trusted - reliable}`
                  : to === 'office'
                    ? `everyone in ${ev.office}`
                    : to === 'client'
                      ? `staff who have worked for ${clientById(ev.clientId)?.name}`
                      : `all ${eligible} eligible and available`;
              const recipients = to === 'tiered' || to === 'all' ? eligible : pool.length;

              NOTIFY.callout({
                eventId: ev.id,
                eventName: ev.name,
                role: roleName,
                gap,
                audience,
                recipients,
              });
              onClose();
              toast(
                `Callout sent for ${gap} unfilled ${gap === 1 ? 'role' : 'roles'} — ${audience}.`,
                {
                  tone: 'healthy',
                  action: { label: 'View', onSelect: () => navigate('/notifications') },
                },
              );
            }}
          >
            Send callout
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 leading-relaxed mb-4">
        Broadcasts the {roleName ? `“${roleName}” role` : 'event'} to available staff who meet the requirements. Workers
        accept on a first-come basis until the gap is closed — so who receives it first is what a rating
        buys.
      </p>
      <div className="grid gap-3 mb-4">
        <div className="flex items-center justify-between px-3 py-2.5 rounded-lg bg-surface-raised border border-surface-line-soft">
          <span className="text-[13px] text-ink-2">Roles to fill</span>
          <span className="text-[15px] font-bold" style={{ color: TONE_HEX.critical }}>
            {gap}
          </span>
        </div>
        <div className="flex items-center justify-between px-3 py-2.5 rounded-lg bg-surface-raised border border-surface-line-soft">
          <span className="text-[13px] text-ink-2">Eligible and available staff</span>
          <span className="text-[15px] font-bold text-ink">{eligible}</span>
        </div>
      </div>
      <label className="block mb-3">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Send to</span>
        <select className="field" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="tiered">
            Best-rated first, then everyone ({trusted} Trusted, {reliable} Reliable)
          </option>
          <option value="all">Eligible and available staff, all at once ({eligible})</option>
          <option value="office">Everyone in {ev.office}</option>
          <option value="client">Previously worked this client</option>
        </select>
      </label>
      {to === 'tiered' ? (
        <div className="well p-3 mb-3">
          <p className="text-[12.5px] text-ink-2 leading-relaxed">
            Trusted workers get the callout <strong className="text-ink">four hours</strong> before Reliable,
            who get it four hours before everybody else. On a first-come shift that head start is the reward
            — and it is the one thing a worker can earn purely by turning up.{' '}
            <button type="button" className="text-accent underline" onClick={onCriteria}>
              How it is earned
            </button>
          </p>
        </div>
      ) : null}
      <label className="flex items-center gap-2.5">
        <input type="checkbox" defaultChecked />
        <span className="text-[13px] text-ink-2">Close the callout automatically once filled</span>
      </label>
    </Modal>
  );
}

/**
 * The staffing queue — where the rating is actually cashed in.
 *
 * The list used to be a flat `sort(b.rating - a.rating)` over an unexplained
 * number, which is the same as no order at all: nobody could say why the fifth
 * name was fifth. It is now ordered by BAND, then by an outstanding
 * application, then by score, with the reason written next to each name.
 */
function AssignDialog({
  split,
  role,
  onCriteria,
  onClose,
}: {
  split?: Split | null;
  role?: EventRole | null;
  onCriteria: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const ev = useEvent();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [onlyApplicants, setOnlyApplicants] = useState(false);
  const [poolFilter, setPoolFilter] = useState<string>('allocated');

  const allRoles = eventRoles(ev);
  const [targetRole, setTargetRole] = useState<string>(
    split ? split.role : role ? role.role : 'all',
  );

  const activeRoleObj = allRoles.find((r) => r.role === targetRole);
  const roleName = split ? split.role : targetRole === 'all' ? 'whole event' : targetRole;
  const gap = split
    ? splitCoverage(split).gap
    : targetRole === 'all'
      ? eventCoverage(ev).gap
      : activeRoleObj
        ? activeRoleObj.gap
        : 0;
  const daysCount = split ? 1 : activeRoleObj ? activeRoleObj.days : ev.shifts.length;

  const already = new Set(
    split
      ? split.assignments.map((a) => a.employeeId)
      : targetRole === 'all'
        ? allRoles.flatMap((r) => r.parts.flatMap((p) => p.split.assignments.map((a) => a.employeeId)))
        : activeRoleObj
          ? activeRoleObj.parts.flatMap((p) => p.split.assignments.map((a) => a.employeeId))
          : [],
  );

  const splitIds = split
    ? [split.id]
    : targetRole === 'all'
      ? allRoles.flatMap((r) => r.parts.map((p) => p.split.id))
      : activeRoleObj
        ? activeRoleObj.parts.map((p) => p.split.id)
        : [];

  const applied = new Set(
    PORTAL.applications()
      .filter((a) => splitIds.includes(a.splitId) && a.status === 'applied')
      .map((a) => a.employeeId),
  );

  // The pools operations allocated these groups to, and how far each is
  // filled. Summed across the targeted groups, so "Car Park Steward, 3 days"
  // reads as one target per pool rather than three.
  const targetSplits = ev.shifts.flatMap((sh) => sh.splits).filter((sp) => splitIds.includes(sp.id));
  const poolTargets = new Map<string, { want: number; have: number }>();
  let outsidePools = 0;
  targetSplits.forEach((sp) => {
    const have = ALLOC.filledByPool(sp, (id) => employeeById(id)?.office);
    if (sp.pools?.length) outsidePools += have.get('Other') || 0;
    (sp.pools || []).forEach((p) => {
      const t = poolTargets.get(p.pool) || { want: 0, have: 0 };
      t.want += p.count;
      t.have += have.get(p.pool) || 0;
      poolTargets.set(p.pool, t);
    });
  });
  const allocatedPools = [...poolTargets.keys()];
  const inAllocated = (office: string) => allocatedPools.some((p) => ALLOC.inPool(office, p));

  const pool = EMPLOYEES.filter((e) => !already.has(e.id) && e.status !== 'flagged');
  const ranked = RATING.queue(pool, { applied })
    .filter((r) => r.emp.name.toLowerCase().includes(q.toLowerCase()))
    .filter((r) =>
      poolFilter === 'any'
        ? true
        : poolFilter === 'allocated'
          ? !allocatedPools.length || inAllocated(r.emp.office)
          : ALLOC.inPool(r.emp.office, poolFilter),
    );
  const displayedRanked = onlyApplicants ? ranked.filter((r) => r.applied) : ranked;

  return (
    <Modal
      title={
        split
          ? `Assign manually · ${split.role}`
          : role
            ? `Assign manually · ${role.role} (${countLabel(daysCount, 'day')})`
            : `Assign manually · ${ev.name} (${countLabel(daysCount, 'day')})`
      }
      width={640}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!picked.size}
            onClick={() => {
              const restore = structuredClone(ev);
              const { assigned: n, refused } = split
                ? EV.assign(ev.id, split.id, [...picked])
                : EV.assignEvent(ev.id, [...picked], targetRole === 'all' ? null : targetRole);

              picked.forEach((id) => {
                if (split) {
                  PORTAL.acceptApplication(ev.id, id, split.role);
                } else if (targetRole !== 'all') {
                  PORTAL.acceptApplication(ev.id, id, targetRole);
                } else {
                  allRoles.forEach((r) => PORTAL.acceptApplication(ev.id, id, r.role));
                }
              });

              NOTIFY.assignmentsMade({ eventId: ev.id, role: roleName, count: n });
              onClose();

              if (refused.length) {
                const uniqueRefused = Array.from(
                  new Set(refused.map((r) => `${employeeById(r.employeeId)?.name || 'Worker'}: ${r.reason}`)),
                );
                toast(
                  `${countLabel(uniqueRefused.length, 'worker refusal')} — ${uniqueRefused.join('; ')}.`,
                  { tone: 'critical' },
                );
              }

              if (n) {
                toast(
                  !split
                    ? `${countLabel(picked.size, 'worker')} assigned to ${roleName} across ${countLabel(daysCount, 'day')} (${countLabel(n, 'shift assignment')} made) and asked to confirm.`
                    : `${countLabel(n, 'worker')} assigned to ${roleName} and asked to confirm.`,
                  {
                    tone: 'healthy',
                    action: { label: 'Undo', onSelect: () => EV.restoreEvent(restore) },
                  },
                );
              }
            }}
          >
            {picked.size
              ? !split
                ? `Assign ${picked.size} across ${countLabel(daysCount, 'day')}`
                : `Assign ${picked.size}`
              : 'Assign selected'}
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 mb-3">
        Places workers directly onto {!split ? `all ${daysCount} days of ${ev.name}` : 'the shift'} without a callout. They are notified and asked to confirm.{' '}
        <strong>{gap}</strong> unfilled shift {gap === 1 ? 'slot' : 'slots'} still needed.
      </p>

      {!split && allRoles.length > 1 ? (
        <label className="block mb-3">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1">Target role for event</span>
          <select
            className="field"
            value={targetRole}
            onChange={(e) => setTargetRole(e.target.value)}
          >
            <option value="all">All roles across the event ({eventCoverage(ev).gap} unfilled slots)</option>
            {allRoles.map((r) => (
              <option key={r.role} value={r.role}>
                {r.role} ({r.gap} unfilled slots across {countLabel(r.days, 'day')})
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="well p-3 mb-3.5 flex items-start gap-2.5">
        <span className="text-ink-3 mt-px">
          <Icon name="star" decorative className="icon-sm" />
        </span>
        <p className="text-[12.5px] text-ink-2 leading-relaxed flex-1">
          Ordered by applicants first, then by rating band. Rating is earned from the
          attendance record — the reward for turning up is being offered work first.{' '}
          <button type="button" className="text-accent underline" onClick={onCriteria}>
            How it is earned
          </button>
        </p>
      </div>
      {allocatedPools.length ? (
        <div className="well p-3 mb-3.5">
          <div className="flex items-center justify-between gap-3 mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
              Operations allocated
            </span>
            <select
              className="field"
              style={{ width: 'auto', padding: '3px 8px', fontSize: 12.5 }}
              aria-label="Show staff from"
              value={poolFilter}
              onChange={(e) => setPoolFilter(e.target.value)}
            >
              <option value="allocated">Allocated pools only</option>
              {allocatedPools.map((p) => (
                <option key={p} value={p}>
                  {p} only
                </option>
              ))}
              <option value="any">Anyone</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-2">
            {[...poolTargets].map(([p, t]) => (
              <span key={p} className="tabular-nums">
                <strong className="text-ink">{p}</strong> {t.have}/{t.want}
                {t.have >= t.want ? <span style={{ color: TONE_HEX.healthy }}> ✓</span> : null}
              </span>
            ))}
            {/* People already on the group from somewhere else — usually put
                there before the allocation existed. Counted, not hidden, so
                the pool figures above add up to what the rota says. */}
            {outsidePools ? (
              <span className="tabular-nums text-ink-3">Outside these pools {outsidePools}</span>
            ) : null}
          </div>
        </div>
      ) : null}
      <input
        className="field mb-3"
        placeholder="Search staff…"
        aria-label="Search staff to assign"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />

      {applied.size > 0 ? (
        <div className="flex items-center justify-between gap-2 mb-3 bg-surface-hover p-2 rounded-lg">
          <div className="flex items-center gap-1.5 text-[12px]">
            <button
              type="button"
              className={`px-2.5 py-1 rounded-md text-[12px] transition ${
                !onlyApplicants
                  ? 'bg-surface border border-surface-line font-semibold text-ink shadow-xs'
                  : 'text-ink-2 hover:text-ink font-medium'
              }`}
              onClick={() => setOnlyApplicants(false)}
            >
              All staff ({ranked.length})
            </button>
            <button
              type="button"
              className={`px-2.5 py-1 rounded-md text-[12px] transition flex items-center gap-1.5 ${
                onlyApplicants
                  ? 'bg-accent text-accent-on font-semibold shadow-xs'
                  : 'bg-accent-soft text-accent hover:bg-surface-hover font-medium'
              }`}
              onClick={() => setOnlyApplicants(true)}
            >
              <span className="w-2 h-2 rounded-full bg-current opacity-80" />
              Applicants only ({applied.size})
            </button>
          </div>
          <button
            type="button"
            className="text-[12px] text-accent hover:underline font-medium pr-1"
            onClick={() => {
              const appEmpIds = ranked.filter((r) => r.applied).map((r) => r.emp.id);
              setPicked((s) => new Set([...s, ...appEmpIds]));
            }}
          >
            Select all {applied.size} applicants
          </button>
        </div>
      ) : null}

      <div className="border border-surface-line-soft rounded-xl overflow-hidden max-h-72 overflow-y-auto">
        {displayedRanked.length ? (
          displayedRanked.map((r, i) => (
            <label
              key={r.emp.id}
              className={`flex items-center gap-3 px-3 py-2.5 cursor-pointer transition ${
                r.applied
                  ? 'bg-accent-soft hover:bg-surface-hover border-l-4 border-l-accent'
                  : 'hover:bg-surface-hover'
              } ${
                i ? 'border-t border-surface-line-soft' : ''
              }`}
            >
              <input
                type="checkbox"
                checked={picked.has(r.emp.id)}
                onChange={(e) =>
                  setPicked((s) => {
                    const next = new Set(s);
                    if (e.target.checked) next.add(r.emp.id);
                    else next.delete(r.emp.id);
                    return next;
                  })
                }
              />
              <span className="w-6 shrink-0 text-[12px] tabular-nums text-ink-3 text-right">{r.position}</span>
              <Avatar hue={r.emp.hue} initials={r.emp.initials} size={30} />
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[13.5px] text-ink truncate">{r.emp.name}</span>
                  <BandPill emp={r.emp} />
                  {r.applied ? (
                    <Pill label="Applied" tone="info" hint="Asked for this shift through the staff portal" />
                  ) : null}
                </span>
                <span className="block text-[11.5px] text-ink-3 truncate">
                  {r.emp.office} · {r.emp.department}
                  {r.emp.available ? '' : ' · unavailable'}
                </span>
                <span className="block text-[11.5px] text-ink-3 truncate">{r.reason}</span>
              </span>
              <Rating emp={r.emp} />
            </label>
          ))
        ) : (
          <div className="px-3 py-6 text-center text-[13px] text-ink-3">No staff match that search.</div>
        )}
      </div>
    </Modal>
  );
}

function RequirementsDialog({
  ev,
  split,
  scope,
  onClose,
}: {
  ev: EpEvent;
  split: Split | null;
  scope?: 'location';
  onClose: () => void;
}) {
  const toast = useToast();
  const client = clientById(ev.clientId)!;
  const initial = new Set(split ? split.tags : ev.requiresAccreditation ? ['accredited'] : []);
  const [current, setCurrent] = useState<Set<string>>(initial);

  const title = split
    ? `Who can work “${split.role}”`
    : scope === 'location'
      ? 'Location requirements'
      : 'Event requirements';

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              const tags = [...current];
              if (split) EV.setSplitRequirements(ev.id, shiftOf(ev, split.id)!.id, split.id, tags);
              else EV.setEventRequirements(ev.id, tags);
              onClose();
              toast(
                tags.length
                  ? `Requirements saved — ${tags.length} must be held to work ${split ? split.role : 'this event'}.`
                  : 'Requirements cleared — anyone eligible can be assigned.',
                { tone: 'healthy' },
              );
            }}
          >
            Save requirements
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 mb-4 leading-relaxed">
        Only staff holding every selected requirement can be assigned or receive a callout. Client defaults
        for <strong>{client.name}</strong> apply on top of these.
      </p>
      <div className="grid gap-1.5">
        {TAGS.map((t) => (
          <label
            key={t.id}
            className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-surface-hover cursor-pointer"
          >
            <input
              type="checkbox"
              checked={current.has(t.id)}
              onChange={(e) =>
                setCurrent((s) => {
                  const next = new Set(s);
                  if (e.target.checked) next.add(t.id);
                  else next.delete(t.id);
                  return next;
                })
              }
            />
            <span className="text-[13.5px] text-ink">{t.label}</span>
            {client.tags.includes(t.id) ? (
              <span className="pill ml-auto" style={{ background: TONE_BG.neutral, color: TONE_HEX.neutral }}>
                client default
              </span>
            ) : null}
          </label>
        ))}
      </div>
    </Modal>
  );
}

/** Shows a validation message under a field, or nothing. */
function Err({ msg }: { msg?: string }) {
  return msg ? <span className="block text-[11.5px] text-status-critical mt-1">{msg}</span> : null;
}

/** Which shift a role group belongs to. */
function shiftOf(ev: EpEvent, splitId: string): Shift | undefined {
  return ev.shifts.find((s) => s.splits.some((p) => p.id === splitId));
}

/* --------------------------------------------------------- event fields -- */

function EventFieldsDialog({
  ev,
  onClose,
  onSaved,
}: {
  ev: EpEvent;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(ev.name);
  const [clientId, setClientId] = useState(ev.clientId);
  const office = ev.office;
  const [start, setStart] = useState(EV.local(new Date(ev.start)));
  const [end, setEnd] = useState(EV.local(new Date(ev.end)));
  const [allDay, setAllDay] = useState(ev.allDay);
  const [touched, setTouched] = useState(false);

  const input = (): EV.EventInput => ({
    name, clientId, office, start, end, allDay, requiresAccreditation: ev.requiresAccreditation,
  });
  const errors = touched ? EV.validateEvent(input(), ev.id) : {};

  const submit = () => {
    setTouched(true);
    if (EV.hasErrors(EV.validateEvent(input(), ev.id))) return;
    if (EV.updateEvent(ev.id, input()).ok) onSaved();
  };

  return (
    <Modal
      title="Edit event"
      width={560}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            Save changes
          </button>
        </>
      }
    >
      <div className="grid gap-3.5">
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Event name</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
          <Err msg={errors.name} />
        </label>
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Client</span>
          <select className="field" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            {[...CLIENTS]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <Err msg={errors.clientId} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Starts</span>
            <input className="field" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
            <Err msg={errors.start} />
          </label>
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Ends</span>
            <input className="field" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
            <Err msg={errors.end} />
          </label>
        </div>
        <label className="flex items-center gap-2.5">
          <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
          <span className="text-[13px] text-ink-2">All day — hide the start and end times</span>
        </label>
        {ev.shifts.length ? (
          <p className="text-[12px] text-ink-3 leading-relaxed border-t border-surface-line-soft pt-3">
            Moving the event does not move its {countLabel(ev.shifts.length, 'shift')}. Shift times are
            edited on the shift itself, because a festival's build day and its show days do not move
            together.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------------- shift -- */

function ShiftDialog({
  shift,
  onClose,
  onSaved,
}: {
  shift?: Shift;
  onClose: () => void;
  onSaved: (s: Shift, created: boolean) => void;
}) {
  const ev = useEvent();
  const defaults = EV.defaultShiftTimes(ev.id);

  const [label, setLabel] = useState(shift?.label ?? `Day ${ev.shifts.length + 1} — Day shift`);
  const [start, setStart] = useState(shift ? EV.local(new Date(shift.start)) : defaults.start);
  const [end, setEnd] = useState(shift ? EV.local(new Date(shift.end)) : defaults.end);
  const [touched, setTouched] = useState(false);

  const input = (): EV.ShiftInput => ({ label, start, end });
  const errors = touched ? EV.validateShift(input()) : {};
  const hours = start && end ? fmtDuration(start, end) : '';

  const submit = () => {
    setTouched(true);
    if (EV.hasErrors(EV.validateShift(input()))) return;
    const r = shift ? EV.updateShift(ev.id, shift.id, input()) : EV.addShift(ev.id, input());
    if (r.ok && r.shift) onSaved(r.shift, !shift);
  };

  return (
    <Modal
      title={shift ? 'Edit shift' : 'Add shift'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            {shift ? 'Save changes' : 'Add shift'}
          </button>
        </>
      }
    >
      <div className="grid gap-3.5">
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
            Shift name <span className="text-status-critical">*</span>
          </span>
          <input
            className="field"
            placeholder="e.g. Day 8 — Day shift"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <Err msg={errors.label} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
              Starts <span className="text-status-critical">*</span>
            </span>
            <input className="field" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
            <Err msg={errors.start} />
          </label>
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
              Ends <span className="text-status-critical">*</span>
            </span>
            <input className="field" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
            <Err msg={errors.end} />
          </label>
        </div>
        {/* The length, as it is typed. A shift's duration is what the operator
            is actually deciding, and it is the thing an overnight shift gets
            wrong — 19:00 to 07:00 on the same date is minus twelve hours. */}
        {hours && !errors.end ? (
          <p className="text-[12px] text-ink-3 -mt-1">
            {hours} long{new Date(end).getDate() !== new Date(start).getDate() ? ', crossing midnight' : ''}.
          </p>
        ) : null}
        {!shift ? (
          <p className="text-[12px] text-ink-3 leading-relaxed border-t border-surface-line-soft pt-3">
            Added with no role groups, so it will show 0 / 0. Add a role group to say who is needed.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/* ----------------------------------------------------------- role group -- */

const TRAVEL = ['Own transport', 'Office', 'Coach', 'Minibus'];

function SplitDialog({
  shiftId,
  split,
  onClose,
  onSaved,
}: {
  shiftId: string;
  split?: Split;
  onClose: () => void;
  onSaved: (s: Split, created: boolean) => void;
}) {
  const ev = useEvent();

  const [role, setRole] = useState(split?.role ?? JOB_ROLES[0]);
  const [required, setRequired] = useState(String(split?.required ?? 10));
  const [pickupTime, setPickupTime] = useState(split?.pickupTime ?? '');
  const [office, setOffice] = useState(split?.office ?? ev.office);
  const [uniform, setUniform] = useState(split?.uniform ?? 'White shirt');
  const [travel, setTravel] = useState(split?.travel ?? TRAVEL[0]);
  const [tags, setTags] = useState<Set<string>>(new Set(split?.tags ?? []));
  const [touched, setTouched] = useState(false);

  const input = (): EV.SplitInput => ({
    role,
    required: Number(required),
    pickupTime: pickupTime || null,
    office,
    uniform,
    travel,
    tags: [...tags],
  });
  const errors = touched ? EV.validateSplit(input()) : {};

  const assigned = split?.assignments.length ?? 0;
  const shrinking = split && Number(required) < assigned;

  const submit = () => {
    setTouched(true);
    if (EV.hasErrors(EV.validateSplit(input()))) return;
    const r = split
      ? EV.updateSplit(ev.id, shiftId, split.id, input())
      : EV.addSplit(ev.id, shiftId, input());
    if (r.ok && r.split) onSaved(r.split, !split);
  };

  return (
    <Modal
      title={split ? 'Edit role group' : 'Add role group'}
      width={560}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            {split ? 'Save changes' : 'Add role group'}
          </button>
        </>
      }
    >
      <div className="grid gap-3.5">
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Job role</span>
          <select className="field" value={role} onChange={(e) => setRole(e.target.value)}>
            {JOB_ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <Err msg={errors.role} />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
              How many needed <span className="text-status-critical">*</span>
            </span>
            <input
              className="field tabular-nums"
              type="number"
              min={1}
              max={500}
              value={required}
              onChange={(e) => setRequired(e.target.value)}
            />
            <Err msg={errors.required} />
          </label>
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
              Pickup time <span className="font-normal text-ink-3">Optional</span>
            </span>
            <input
              className="field"
              type="time"
              value={pickupTime}
              onChange={(e) => setPickupTime(e.target.value)}
            />
            {/* Left blank the row reads "not set", which is honest. The live
                app rendered an unset pickup as 00:00 — a real-looking midnight. */}
            <span className="block text-[11.5px] text-ink-3 mt-1">
              {pickupTime ? 'Shown to workers on the shift.' : 'Shows as “not set”.'}
            </span>
          </label>
        </div>

        {/* Reducing the headcount below the people already on it is allowed,
            but it is a decision, not a typo, so it is named before it is made. */}
        {shrinking ? (
          <div className="well p-3 flex items-start gap-2.5">
            <span className="text-status-at-risk mt-px">
              <Icon name="alert" decorative className="icon-sm" />
            </span>
            <p className="text-[12.5px] text-ink-2 leading-relaxed flex-1">
              {countLabel(assigned, 'worker')} {assigned === 1 ? 'is' : 'are'} already on this group. Saving{' '}
              {required} leaves it over-filled — nobody is removed, and the extra{' '}
              {assigned - Number(required)} will show as over establishment until you unassign them.
            </p>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Uniform</span>
            <input className="field" value={uniform} onChange={(e) => setUniform(e.target.value)} />
          </label>
          <label className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Travel</span>
            <select className="field" value={travel} onChange={(e) => setTravel(e.target.value)}>
              {TRAVEL.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Reporting office</span>
          <select className="field" value={office} onChange={(e) => setOffice(e.target.value)}>
            {OFFICES.slice(1).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>

        <div>
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
            Who can work this <span className="font-normal text-ink-3">Optional</span>
          </span>
          <div className="flex flex-wrap gap-1.5">
            {TAGS.map((t) => (
              <button
                key={t.id}
                type="button"
                className="chip"
                aria-pressed={tags.has(t.id)}
                onClick={() =>
                  setTags((s) => {
                    const next = new Set(s);
                    if (next.has(t.id)) next.delete(t.id);
                    else next.add(t.id);
                    return next;
                  })
                }
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className="block text-[11.5px] text-ink-3 mt-1.5">
            {tags.size
              ? 'Only staff holding every selected requirement can be assigned or receive a callout.'
              : 'No requirements — anyone eligible for the event can be assigned.'}
          </span>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------- location -- */

function LocationDialog({
  loc,
  onClose,
  onSaved,
}: {
  loc?: EventLocation;
  onClose: () => void;
  onSaved: (name: string, created: boolean) => void;
}) {
  const ev = useEvent();
  const [name, setName] = useState(loc?.name ?? '');
  const [note, setNote] = useState(loc?.note ?? '');
  const [touched, setTouched] = useState(false);
  const error = touched && !name.trim() ? 'Give the location a name.' : undefined;

  const submit = () => {
    setTouched(true);
    if (!name.trim()) return;
    if (loc) EV.updateLocation(ev.id, loc.id, name, note);
    else EV.addLocation(ev.id, name, note);
    onSaved(name.trim(), !loc);
  };

  return (
    <Modal
      title={loc ? 'Edit location' : 'Add location'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            {loc ? 'Save changes' : 'Add location'}
          </button>
        </>
      }
    >
      <div className="grid gap-3.5">
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
            Location name <span className="text-status-critical">*</span>
          </span>
          <input
            className="field"
            placeholder="e.g. Gate C — Staff Entrance"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Err msg={error} />
        </label>
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
            Note for workers <span className="font-normal text-ink-3">Optional</span>
          </span>
          <textarea
            className="field"
            rows={3}
            placeholder="Where exactly to report, what to bring, who to ask for."
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <span className="block text-[11.5px] text-ink-3 mt-1">
            Appears on the worker's shift card, so write it for somebody who has never been here.
          </span>
        </label>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------- additional info + note */

function InfoDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const ev = useEvent();
  const [text, setText] = useState(ev.additionalInfo);

  return (
    <Modal
      title="Additional information"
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
            onClick={() => {
              EV.setAdditionalInfo(ev.id, text.trim());
              onSaved();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <label className="block">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
          Sent to every worker with their shift confirmation
        </span>
        <textarea
          className="field"
          rows={7}
          placeholder="Parking, access, what to bring, who to ask for on arrival."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <span className="block text-[11.5px] text-ink-3 mt-1">
          {text.trim().length} characters. Everyone assigned to this event sees this, on every shift.
        </span>
      </label>
    </Modal>
  );
}

/** The live form's five questions, in its order. */
const DEBRIEF_FIELDS: { key: keyof EV.DebriefAnswers; label: string }[] = [
  { key: 'extras', label: 'Additional equipment or service sent' },
  { key: 'scheduleChanges', label: 'Changes to confirmed schedule' },
  { key: 'charges', label: 'Additional charges' },
  { key: 'overall', label: 'Overall feedback' },
  { key: 'client', label: 'Client feedback' },
];

function DebriefDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (kept: boolean) => void }) {
  const ev = useEvent();
  const [answers, setAnswers] = useState<EV.DebriefAnswers>({
    extras: ev.debrief?.extras ?? '',
    scheduleChanges: ev.debrief?.scheduleChanges ?? '',
    charges: ev.debrief?.charges ?? '',
    overall: ev.debrief?.overall ?? '',
    client: ev.debrief?.client ?? '',
  });
  const any = Object.values(answers).some((v) => v.trim());

  return (
    <Modal
      title="Event debrief"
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
            disabled={!any && !ev.debrief}
            onClick={() => {
              EV.setDebrief(ev.id, answers, ROLES.actingActor().name);
              onSaved(any);
            }}
          >
            Save debrief
          </button>
        </>
      }
    >
      <div className="grid gap-3.5">
        {DEBRIEF_FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">{f.label}</span>
            <textarea
              className="field"
              rows={2}
              value={answers[f.key]}
              onChange={(e) => setAnswers({ ...answers, [f.key]: e.target.value })}
            />
            {f.key === 'charges' ? (
              <span className="block text-[11.5px] text-ink-3 mt-1">
                A note only. To bill it, add it to the WOF as a variation.
              </span>
            ) : null}
          </label>
        ))}
      </div>
    </Modal>
  );
}

function NoteDialog({
  empId,
  splitId,
  onClose,
  onSaved,
}: {
  empId: string;
  splitId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ev = useEvent();
  const emp = employeeById(empId);
  const existing =
    shiftOf(ev, splitId)
      ?.splits.find((p) => p.id === splitId)
      ?.assignments.find((a) => a.employeeId === empId)?.note ?? '';
  const [note, setNote] = useState(existing);

  return (
    <Modal
      title={`Note · ${emp?.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              EV.setAssignmentNote(ev.id, splitId, empId, note.trim());
              onSaved();
            }}
          >
            Save note
          </button>
        </>
      }
    >
      <label className="block">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
          Internal note on this assignment
        </span>
        <textarea
          className="field"
          rows={4}
          placeholder="e.g. Arriving late — cleared with the client."
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <span className="block text-[11.5px] text-ink-3 mt-1">
          Shown under their name on the staff list. Not sent to the worker.
        </span>
      </label>
    </Modal>
  );
}

/* -------------------------------------------------------- check-in review */

function AdjustCheckInDialog({
  c,
  onClose,
  onApproved,
}: {
  c: CheckIn;
  onClose: () => void;
  onApproved: (hours: number, gross: number) => void;
}) {
  const emp = employeeById(c.employeeId);
  const [actualIn, setActualIn] = useState(c.actualIn ? EV.local(new Date(c.actualIn)) : '');
  const [actualOut, setActualOut] = useState(c.actualOut ? EV.local(new Date(c.actualOut)) : '');

  const hours =
    actualIn && actualOut
      ? Math.round(((+new Date(actualOut) - +new Date(actualIn)) / 3_600_000) * 10) / 10
      : 0;
  // The rate in force on the day of the shift, which a custom rate can move.
  const hourly = emp ? PAYRATES.rateOn(emp, actualIn || c.scheduledIn, W.payFloorFor(c.eventId, actualIn || c.scheduledIn)) : 0;
  const gross = Math.round(hourly * hours * 100) / 100;
  const invalid = !actualIn || !actualOut || hours <= 0;
  const canSeePay = ROLES.can('pay.view');

  return (
    <Modal
      title={`Adjust and approve · ${emp?.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={invalid}
            onClick={() => {
              const r = CHECKINS.approve(c.id, {
                actualIn: actualIn ? new Date(actualIn).toISOString() : null,
                actualOut: actualOut ? new Date(actualOut).toISOString() : null,
                by: ROLES.actingActor().by,
              });
              if (r.ok) onApproved(r.hours, gross);
            }}
          >
            Approve {hours} hours
          </button>
        </>
      }
    >
      {c.flag ? (
        <div className="well p-3 mb-3.5 flex items-start gap-2.5">
          <span className="text-status-at-risk mt-px">
            <Icon name="alert" decorative className="icon-sm" />
          </span>
          <p className="text-[12.5px] text-ink-2 leading-relaxed flex-1">
            Flagged: <strong className="text-ink">{c.flag}</strong>. Correct the times to what was actually
            worked — the worker's own submission is kept alongside what you approve.
          </p>
        </div>
      ) : null}

      <div className="grid gap-3 mb-3.5">
        <div className="flex items-center justify-between px-3 py-2.5 rounded-lg bg-surface-raised border border-surface-line-soft">
          <span className="text-[13px] text-ink-2">Scheduled</span>
          <span className="text-[13px] text-ink tabular-nums">
            {fmtTime(c.scheduledIn)}–{fmtTime(c.scheduledOut)}
          </span>
        </div>
        <div className="flex items-center justify-between px-3 py-2.5 rounded-lg bg-surface-raised border border-surface-line-soft">
          <span className="text-[13px] text-ink-2">Worker clocked</span>
          <span className="text-[13px] text-ink tabular-nums">
            {c.actualIn ? fmtTime(c.actualIn) : '—'}–{c.actualOut ? fmtTime(c.actualOut) : '—'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Approve in</span>
          <input
            className="field"
            type="datetime-local"
            value={actualIn}
            onChange={(e) => setActualIn(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Approve out</span>
          <input
            className="field"
            type="datetime-local"
            value={actualOut}
            onChange={(e) => setActualOut(e.target.value)}
          />
        </label>
      </div>

      {/* What the approval costs, before it is made. This is the number the
          approval actually commits EP to, and it was nowhere on the screen. */}
      <div className="well p-3 mt-3.5">
        <div className="flex items-center justify-between">
          <span className="text-[13px] text-ink-2">Payable</span>
          <span className="text-[15px] font-bold text-ink tabular-nums">
            {invalid ? '—' : canSeePay ? `${hours} hrs · ${money(gross)} gross` : `${hours} hrs`}
          </span>
        </div>
        {invalid ? (
          <p className="text-[12px] text-status-critical mt-1">
            {!actualIn || !actualOut ? 'Enter both in and out times.' : 'The out time must be after the in time.'}
          </p>
        ) : canSeePay ? (
          <p className="text-[12px] text-ink-3 mt-1">
            At {money(hourly)}/hr including uplift.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function RejectCheckInDialog({
  c,
  onClose,
  onRejected,
}: {
  c: CheckIn;
  onClose: () => void;
  onRejected: () => void;
}) {
  const emp = employeeById(c.employeeId);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const error = touched && !note.trim() ? 'A rejection needs a reason.' : undefined;

  return (
    <Modal
      title={`Reject check-in · ${emp?.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              setTouched(true);
              if (!note.trim()) return;
              if (CHECKINS.reject(c.id, note.trim())) onRejected();
            }}
          >
            Reject check-in
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 leading-relaxed mb-3.5">
        No attendance row is written and <strong className="text-ink">no hours are paid</strong> for this
        shift. The reason is recorded against the assignment, so anyone looking at why this worker was not
        paid can see it.
      </p>
      <label className="block">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
          Reason <span className="text-status-critical">*</span>
        </span>
        <textarea
          className="field"
          rows={3}
          placeholder="e.g. Did not attend — cover arranged from the standby list."
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Err msg={error} />
      </label>
    </Modal>
  );
}

/* ==========================================================================
   CSV EXPORTS
   --------------------------------------------------------------------------
   "Export" fired a toast reading "Exporting the attendance sheet" and produced
   no file. These produce a real one. There is no server, so the file is built
   in the browser and handed to the download manager — which is all the old
   toast was ever claiming to do anyway.
   ========================================================================== */

/** RFC 4180 quoting. A venue called `Gate C, North` breaks a naive join. */
function csv(rows: (string | number)[][]): string {
  return rows
    .map((r) =>
      r
        .map((cell) => {
          const s = String(cell ?? '');
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .join('\r\n');
}

function download(filename: string, body: string): void {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const slug = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** Everyone on the event, one row per assignment. Returns the worker count. */
function downloadWhosComing(ev: EpEvent): number {
  const rows: (string | number)[][] = [
    ['Worker', 'Email', 'Phone', 'Office', 'Department', 'Shift', 'Date', 'Start', 'End', 'Role', 'Status', 'Note'],
  ];
  const people = new Set<string>();

  ev.shifts.forEach((sh) =>
    sh.splits.forEach((sp) =>
      sp.assignments.forEach((a) => {
        const emp = employeeById(a.employeeId);
        if (!emp) return;
        people.add(emp.id);
        rows.push([
          emp.name, emp.email, emp.phone, emp.office, emp.department,
          sh.label, fmtDate(sh.start), fmtTime(sh.start) ?? '', fmtTime(sh.end) ?? '',
          sp.role, assignmentMeta(a).label, a.note,
        ]);
      }),
    ),
  );

  download(`${slug(ev.name)}-whos-coming.csv`, csv(rows));
  return people.size;
}

/**
 * The accreditation list: one row per person, not per assignment.
 *
 * Venues want a pass list, and a name appearing four times because somebody
 * works four days is how you get four passes printed for one person.
 */
function downloadAccreditation(ev: EpEvent): number {
  const seen = new Map<string, { name: string; role: string; days: Set<string> }>();

  ev.shifts.forEach((sh) =>
    sh.splits.forEach((sp) =>
      sp.assignments
        .filter((a) => a.confirmation === 'confirmed')
        .forEach((a) => {
          const emp = employeeById(a.employeeId);
          if (!emp) return;
          const e = seen.get(emp.id) || { name: emp.name, role: sp.role, days: new Set<string>() };
          e.days.add(fmtDate(sh.start));
          seen.set(emp.id, e);
        }),
    ),
  );

  const rows: (string | number)[][] = [['Name', 'Role', 'Days on site', 'Dates']];
  [...seen.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach((p) => rows.push([p.name, p.role, p.days.size, [...p.days].join('; ')]));

  download(`${slug(ev.name)}-accreditation.csv`, csv(rows));
  return seen.size;
}

function NotifyDialog({
  ids,
  shift,
  onClose,
  onSent,
}: {
  ids: string[];
  shift: Shift;
  onClose: () => void;
  onSent: (message: string) => void;
}) {
  const n = ids.length;
  const [message, setMessage] = useState(
    `Reminder: your shift on ${shift.label} starts at ${fmtTime(shift.start)}. Please confirm you are attending.`,
  );

  return (
    <Modal
      title={`Notify ${countLabel(n, 'worker')}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!message.trim()}
            onClick={() => onSent(message.trim())}
          >
            Send to {n}
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 mb-3.5">
        Goes to the {n} selected {n === 1 ? 'worker' : 'workers'} on <strong>{shift.label}</strong>.
      </p>
      <label className="block mb-3">
        <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Message</span>
        <textarea className="field" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      {/* Says what actually happens. There is no SMS gateway behind this, and
          the old copy promised "a push notification and SMS" — a claim the
          operator would only discover was false when nobody turned up. */}
      <p className="text-[12px] text-ink-3 leading-relaxed">
        Recorded against the event and listed in Notifications. Delivery to workers' phones needs the
        messaging service, which is not connected in this build.
      </p>
    </Modal>
  );
}

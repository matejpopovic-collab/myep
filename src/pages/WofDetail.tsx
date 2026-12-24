/* ============================================================================
   WOF DETAIL — the central document of the business
   ----------------------------------------------------------------------------
   One record, seven tabs, one stage rail across the top. Every stage of the
   briefing's §2.2 lifecycle is driveable from here, and every action writes to
   the history so there is an audit trail of who moved what and past which
   warning.

   The tabs deliberately mirror the lifecycle rather than the database:
     Overview   — where is this job and what is holding it up
     Quote      — pricing from the table of charges, plus variations
     Documents  — the configurable checklist for this job type
     Picking    — kit to the warehouse via EP HOP, staff via the staffing tool
     Timesheets — hours worked, which is both payroll input and actual cost
     Invoice    — billed net of deposit
     History    — the audit trail
   ========================================================================== */

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Icon } from '@/components/Icon';
import {
  DayGridCols, DayGridFrame, DayGridHead, dayName, dayRule, gridDays, phaseBg, tailCell, type GridDay,
} from '@/components/DayGrid';
import {
  Avatar, CoverageBar, EmptyState, Fact, Facts, Kpi, PageHeader, Pill, Provenance, Section, Segmented, StatStripe,
} from '@/components/primitives';
import { DataTable, type Column } from '@/components/DataTable';
import { ConfirmDestructive, MenuButton, Modal, type MenuEntry } from '@/components/Modal';
import { GateBanner, ManagerChip, STAGE_TONE, StageRail, WofTierControl } from '@/components/wof-ui';
import { useToast } from '@/components/Toast';
import { StatusBar } from '@/components/StatusBar';
import { TONE_BG, TONE_HEX, TONE_LINE } from '@/lib/status';
import { coverageTone, eventCoverage } from '@/lib/coverage';
import { addDays, countLabel, fmtDate, fmtDateFull, fmtRange, fmtTime, money, round2, timing } from '@/lib/format';
import {
  NOW, charge as chargeById, client as clientById, employee as employeeById,
  event as eventById, jobType, manager as managerById, schedule as scheduleById,
} from '@/data/db';
import type { Tone } from '@/data/types';
import * as W from '@/lib/wof';
import * as DOC from '@/lib/quotedoc';
import * as ROLES from '@/lib/roles';
import * as HOP from '@/lib/hop';
import { useJobFilesVersion, useRolesVersion, useWofVersion } from '@/lib/useStore';
import {
  AddLineDialog, AdvanceDialog, CancelWofDialog, DeclineAskDialog, DeclineCancellationDialog,
  DeleteWofDialog, DepositDialog, EventInfoDialog, QuoteApprovalDialog,
  ReinstateWofDialog, RevertStageDialog, SignDialog, StaffingEventDialog,
} from './wof/dialogs';
import {
  CloneDeploymentsDialog, CopyDeploymentDialog, DeploymentDialog,
} from './wof/DeploymentDialog';
import AllocationTab from './wof/AllocationTab';
import { XeroBillingCard } from './wof/XeroBilling';
import { DocActions, DocFileLine, SendBackDialog, UploadJobDocDialog } from './wof/DocFiles';
import * as JF from '@/lib/jobfiles';
import EventInfoTab from './wof/EventInfoTab';
import { WageFrameworkRow } from './wof/WageFramework';
import { RateCardRow } from './wof/RateCard';
import * as WAGES from '@/lib/wages';
import * as A from '@/lib/allocation';

type TabId = 'overview' | 'event' | 'quote' | 'allocation' | 'documents' | 'picking' | 'timesheets' | 'invoice' | 'history';

const TABS: { id: TabId; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'quote', label: 'Quote & variations' },
  { id: 'allocation', label: 'Allocation (WOA)' },
  { id: 'documents', label: 'Documents' },
  { id: 'picking', label: 'Picking & packing' },
  { id: 'timesheets', label: 'Timesheets' },
  { id: 'invoice', label: 'Invoice' },
  { id: 'history', label: 'History' },
  { id: 'event', label: 'Event info' },
];

type Dialog =
  | { kind: 'advance' }
  | { kind: 'revert' }
  | { kind: 'addLine'; source: 'quote' | 'variation'; prefill?: string; askId?: string }
  | { kind: 'declineAsk'; askId: string }
  | { kind: 'addDeployment' }
  | { kind: 'copyDeployment'; deploymentKey: string }
  /** Not a dialog: the page navigates to the builder. Kept in this union so tables stay router-free. */
  | { kind: 'editDeployment'; deploymentKey: string }
  | { kind: 'cloneDeployments' }
  | { kind: 'eventInfo' }
  | { kind: 'sign' }
  | { kind: 'deposit' }
  /** `all`: every identical line the row stands for, when it is more than one. */
  | { kind: 'removeLine'; line: W.LineItem; all?: W.LineItem[] }
  | { kind: 'removeDeployment'; deploymentKey: string; source: W.LineSource }
  | { kind: 'hireWindow'; line: W.LineItem }
  | { kind: 'staffingEvent' }
  | { kind: 'quoteApproval'; mode: 'request' | 'approve' | 'refuse'; override?: boolean }
  | { kind: 'delete' }
  | { kind: 'cancel' }
  | { kind: 'reinstate' }
  | { kind: 'declineCancellation' }
  | null;

/**
 * Which permission the NEXT stage needs. Named stages only — everything else on
 * the pipeline is ordinary delivery work and takes `wof.edit`, so adding a
 * stage cannot accidentally create an ungated commercial decision.
 */
function stageCap(next: string): ROLES.Capability {
  if (next === 'cancelled' || next === 'lost') return 'wof.cancel';
  if (next === 'quote' || next === 'signoff') return 'wof.quote';
  if (next === 'order') return 'wof.confirm';
  return 'wof.edit';
}

/* Shared little row used by several cards. */
/* Card header: a tinted icon badge in the card's tone, then the title. The
   tone is the same one the card's top stripe uses, so colour means something:
   green is fine, amber wants attention, blue and navy are plain information. */
const TONE_HUE: Record<Tone, string> = {
  healthy: 'green', atRisk: 'yellow', critical: 'red', info: 'blue', neutral: 'navy',
};

function CardHead({
  icon,
  title,
  tone = 'neutral',
  action,
}: {
  icon: string;
  title: string;
  tone?: Tone;
  action?: ReactNode;
}) {
  const hue = TONE_HUE[tone];
  return (
    <div className="flex items-center justify-between gap-2 mb-3">
      <div className="flex items-center gap-2.5">
        <span
          className="inline-flex items-center justify-center rounded-lg flex-none"
          style={{ width: 30, height: 30, background: `var(--hue-${hue}-bg)`, color: `var(--hue-${hue}-fg)` }}
        >
          <Icon name={icon} decorative className="icon-sm" />
        </span>
        <span className="text-[11px] font-bold uppercase tracking-wider text-ink-2">{title}</span>
      </div>
      {action}
    </div>
  );
}

function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 border-b border-surface-line-soft last:border-0">
      <span className="text-[12.5px] text-ink-3 flex-none">{label}</span>
      {/* min-w-0 lets the value shrink instead of forcing the row (and the whole
          page) wider; break-words wraps long unbroken values like emails. */}
      <span className="text-[13px] text-ink-2 text-right min-w-0 break-words">{value}</span>
    </div>
  );
}

function TotalRow({
  label,
  value,
  tone,
  bold,
  pence = false,
}: {
  label: string;
  value: number;
  tone?: Tone | null;
  bold?: boolean;
  /** To the penny, for figures that have to match an invoice. */
  pence?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-8">
      <span className={`text-[12.5px] ${bold ? 'text-ink font-semibold' : 'text-ink-3'}`}>{label}</span>
      <span
        className={`tabular-nums ${bold ? 'text-[15px] font-bold' : 'text-[13px]'}`}
        style={{ color: tone ? TONE_HEX[tone] : 'var(--ink)' }}
      >
        {money(value, { pence })}
      </span>
    </div>
  );
}

const marginTone = (p: number): Tone => (p >= 30 ? 'healthy' : p >= 15 ? 'atRisk' : 'critical');

export default function WofDetailPage() {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const fromCalendar = location.state?.from === 'calendar';
  const toast = useToast();
  useWofVersion();
  // The approval card asks who is signed in and what their role may do, so a
  // persona switch has to redraw this page as well as the sidebar.
  useRolesVersion();

  const w = W.byId(id);
  const hashTab = (): TabId => {
    const h = location.hash.replace('#', '');
    return (TABS.some((t) => t.id === h) ? h : 'overview') as TabId;
  };
  const [tab, setTab] = useState<TabId>(hashTab);
  const [dialog, setDialogRaw] = useState<Dialog>(null);
  const setDialog = (d: Dialog) =>
    d?.kind === 'editDeployment' && w
      ? navigate(`/wofs/${w.id}/deployments/new?edit=${encodeURIComponent(d.deploymentKey)}`)
      : setDialogRaw(d);
  // Sync tab on job switch OR hash navigation (e.g. clicking a deep link to #invoice).
  useEffect(() => {
    const h = location.hash.replace('#', '');
    if (TABS.some((t) => t.id === h)) {
      setTab(h as TabId);
    } else {
      setTab('overview');
    }
  }, [id, location.hash]);

  if (!w) {
    return (
      <EmptyState
        iconName="fileText"
        title="Work order not found"
        body="That reference does not exist, or the demo data has been reset."
        action={
          <Link className="btn btn-primary" to="/wofs">
            Back to the pipeline
          </Link>
        }
      />
    );
  }

  const client = clientById(w.clientId)!;
  const g = W.gate(w);
  const next = W.nextStage(w);
  const t = timing(w.start, w.end);
  const ds = W.docState(w);
  const dep = W.deposit(w);
  const revert = W.revertPreview(w);
  const revertTo = revert ? (W.stage(revert.to)?.label ?? revert.to) : null;
  const del = W.deletable(w);
  const cancelled = w.stage === 'cancelled' || w.stage === 'lost';
  const cancelBlock = W.cancelBlock(w);
  const cancelDenial = ROLES.denial('wof.cancel');

  const moreItems: MenuEntry[] = [
    {
      label: 'Record deposit received', icon: 'checkCircle',
      disabled: dep.due <= 0 || dep.received > 0,
      hint: dep.due <= 0 ? 'No deposit due on this job' : dep.received > 0 ? 'Already received' : '',
      onSelect: () => setDialog({ kind: 'deposit' }),
    },
    {
      label: 'Record client signature', icon: 'edit',
      disabled: !!w.signoff,
      hint: w.signoff ? `Signed by ${w.signoff.signedBy}` : '',
      onSelect: () => setDialog({ kind: 'sign' }),
    },
    {
      label: w.picking ? 'Re-send kit list to EP HOP' : 'Send kit list to EP HOP',
      icon: 'externalLink',
      /* Same rule as the Picking tab: no kit, or no released allocation, and
         nothing goes. */
      disabled: !!W.sendBlock(w),
      hint:
        W.sendBlock(w) ||
        (w.picking
          ? `Keeps reference ${w.picking.epHopRef} and raises its version`
          : 'Assigns an EP HOP reference and puts the job in the warehouse queue'),
      onSelect: () => {
        const first = !w.picking;
        const n = W.kitChangesSincePush(w).length;
        const p = W.sendToHop(w);
        if (!p) return;
        toast(
          first
            ? `Kit list sent to EP HOP as ${p.epHopRef}.`
            : `${p.epHopRef} updated to v${p.version}${n ? ` — ${countLabel(n, 'change')} sent.` : ' — unchanged.'}`,
          { tone: 'healthy' },
        );
      },
    },
    {
      /* Only offered once the job is committed work, and only while the link is
         missing. Before Order there is nothing to staff; after it, an unlinked
         event is a job the client cannot see. */
      label: 'Create staffing event',
      icon: 'events',
      disabled: !W.atLeast(w, 'order') || !!w.eventId,
      hint: w.eventId
        ? 'Already linked to a staffing event'
        : !W.atLeast(w, 'order')
          ? 'Confirm the order first — nothing is committed to staff yet'
          : `${client?.name || 'The client'} cannot see this job until it has one`,
      onSelect: () => setDialog({ kind: 'staffingEvent' }),
    },
    '-',
    {
      /* Cancelling sits with Step back and Delete, below the separator, away
         from the delivery actions: it is a decision about whether the job
         happens at all, not a step in making it happen. A cancelled job shows
         the way back in the same slot rather than a second entry that is
         disabled nine times out of ten. */
      label: cancelled
        ? 'Reinstate this job'
        : W.cancelPreview(w).target === 'lost'
          ? 'Mark this job lost'
          : 'Cancel this job',
      icon: cancelled ? 'chevronLeft' : 'alert',
      danger: !cancelled,
      disabled: cancelled ? !w.cancellation || !!cancelDenial : !!cancelBlock || !!cancelDenial,
      hint:
        cancelDenial ||
        (cancelled
          ? w.cancellation
            ? `Puts it back at ${W.stage(w.cancellation.fromStage)?.label ?? w.cancellation.fromStage}. The staffing does not come back.`
            : 'There is no cancellation on file to undo.'
          : cancelBlock || 'Stops the job, releases the staff and works out what it costs.'),
      onSelect: () => setDialog({ kind: cancelled ? 'reinstate' : 'cancel' }),
    },
    {
      label: revertTo ? `Step back to ${revertTo}` : 'Step back a stage',
      icon: 'chevronLeft',
      disabled: !revertTo,
      hint: revertTo
        ? 'Correct a stage that was moved by mistake. Requires a reason.'
        : 'This WOF is at the first stage — there is nowhere to step back to.',
      onSelect: () => setDialog({ kind: 'revert' }),
    },
    {
      /* Deleting is gated on `wof.cancel` — the same permission as taking a job
         out of the pipeline, because it is the same decision taken further. It
         sits below the separator with Step back, away from the delivery actions
         above it, and it is the only red thing in the menu. */
      label: 'Delete this job',
      icon: 'trash',
      danger: true,
      disabled: !del.ok || !!ROLES.denial('wof.cancel'),
      hint: ROLES.denial('wof.cancel') || (del.ok
        ? 'Removes the job and everything it owns. No undo.'
        : del.reason),
      onSelect: () => setDialog({ kind: 'delete' }),
    },
  ];

  const badge = (tabId: TabId) => {
    if (tabId === 'allocation') {
      const st = A.state(w);
      if (st !== 'ready' && st !== 'draft' && st !== 'revising') return null;
      const t: Tone = st === 'revising' ? 'info' : 'atRisk';
      return (
        <span
          className="pill ml-1"
          style={{ background: TONE_BG[t], color: TONE_HEX[t], padding: '0 6px', fontSize: 10.5 }}
          title={A.STATE_META[st].label}
        >
          {st === 'revising' ? '•' : '!'}
        </span>
      );
    }
    if (tabId === 'documents' && ds.outstanding) {
      return (
        <span
          className="pill ml-1"
          style={{ background: TONE_BG[ds.tone], color: TONE_HEX[ds.tone], padding: '0 6px', fontSize: 10.5 }}
        >
          {ds.outstanding}
        </span>
      );
    }
    if (tabId === 'quote' && W.variationLines(w).length) {
      return (
        <span
          className="pill ml-1"
          style={{ background: TONE_BG.atRisk, color: TONE_HEX.atRisk, padding: '0 6px', fontSize: 10.5 }}
        >
          +{W.variationLines(w).length}
        </span>
      );
    }
    return null;
  };

  return (
    <>
      <PageHeader
        crumbs={[
          fromCalendar ? { label: 'Event calendar', to: '/calendar' } : { label: 'WOF pipeline', to: '/wofs' },
          { label: w.ref },
        ]}
        title={w.title}
        subtitle={<WofFacts w={w} />}
        actions={
          <>
            {w.eventId ? (
              <Link className="btn btn-secondary" to={`/events/${w.eventId}`}>
                <Icon name="events" decorative /> Open staffing
              </Link>
            ) : null}
            <MenuButton className="btn btn-secondary" label="More actions for this work order" items={moreItems} />
            {next ? (
              (() => {
                /* Advancing a WOF is not one permission — the stages it passes
                   through are different people's jobs. Pricing and issuing the
                   quote is the client manager's; turning a signed quote into
                   committed work is a commercial decision; cancelling a job with
                   staff on it is neither. So the gate is chosen by the stage
                   being entered, and the existing data gate (`g.block`) still
                   wins when it applies — a missing deposit is a better reason to
                   refuse than a missing permission. */
                const cap = stageCap(next);
                const why = ROLES.denial(cap);
                return (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={g.block.length > 0 || !!why}
                    title={g.block.length ? g.block[0] : why || undefined}
                    onClick={() => setDialog({ kind: 'advance' })}
                  >
                    <Icon name="chevronRight" decorative /> Move to{' '}
                    {W.stage(next)?.label || W.TERMINAL[next as W.TerminalId]?.label || next}
                  </button>
                );
              })()
            ) : null}
          </>
        }
      />

      <div className="card p-4 mb-4">
        <StageRail wof={w} details={stageDetail(w)} />
      </div>

      <GateBanner wof={w} />

      <CancellationCard w={w} onDialog={setDialog} />
      <AsksCard w={w} onDialog={setDialog} />

      <div className="flex flex-wrap gap-3 mb-5">
        <Kpi
          label="Contract value"
          value={money(W.contractValue(w), { pence: false })}
          sub={
            W.variationValue(w)
              ? `Quote ${money(W.quoteValue(w), { pence: false })} + ${money(W.variationValue(w), { pence: false })} in variations`
              : 'No variations raised'
          }
          tone="info"
        />
        <Kpi
          label="Cost to deliver"
          value={money(W.actualCost(w), { pence: false })}
          sub={
            W.timesheets(w).length
              ? `Staff at actual hours (${W.timesheets(w).length} timesheets), kit at cost price`
              : !W.hasStaffWork(w)
                ? 'Kit and services at cost price — no staff on this job'
                : 'Planned — no timesheets approved yet'
          }
          tone="neutral"
        />
        <Kpi
          label="Margin"
          value={money(W.margin(w), { pence: false })}
          sub={`${W.marginPct(w)}% of contract value`}
          tone={marginTone(W.marginPct(w))}
          to="/reports/costing"
          hint="Opens job costing across all jobs"
        />
        <Kpi label="Timing" value={t.label} sub={fmtRange(w.start, w.end)} tone={t.tone} />
      </div>

      <div className="sticky-sub mb-5">
        <div className="tabs" role="tablist">
          {TABS.map((x) => (
            <button
              key={x.id}
              type="button"
              className="tab"
              role="tab"
              aria-selected={tab === x.id}
              onClick={() => {
                setTab(x.id);
                window.history.replaceState({}, '', `#${x.id}`);
              }}
            >
              {x.label}
              {badge(x.id)}
            </button>
          ))}
        </div>
      </div>

      <div role="tabpanel">
        {tab === 'overview' ? (
          <OverviewTab
            w={w}
            onDialog={setDialog}
            onTab={(t) => {
              setTab(t);
              window.history.replaceState({}, '', `#${t}`);
            }}
          />
        ) : null}
        {tab === 'event' ? (
          <EventInfoTab
            key={w.id}
            w={w}
            onAdvance={() => setDialog({ kind: 'advance' })}
            onCancel={() => setDialog({ kind: 'cancel' })}
          />
        ) : null}
        {tab === 'quote' ? <QuoteTab w={w} onDialog={setDialog} /> : null}
        {tab === 'allocation' ? (
          <AllocationTab w={w} onDeposit={() => setDialog({ kind: 'deposit' })} />
        ) : null}
        {tab === 'documents' ? <DocumentsTab w={w} /> : null}
        {tab === 'picking' ? <PickingTab w={w} /> : null}
        {tab === 'timesheets' ? <TimesheetsTab w={w} /> : null}
        {tab === 'invoice' ? <InvoiceTab w={w} /> : null}
        {tab === 'history' ? <HistoryTab w={w} /> : null}
      </div>

      {dialog?.kind === 'advance' ? <AdvanceDialog w={w} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'revert' ? <RevertStageDialog w={w} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'addLine' ? (
        <AddLineDialog
          w={w}
          kind={dialog.source}
          prefill={dialog.prefill}
          onAddDeployment={() => navigate(`/wofs/${w.id}/deployments/new`)}
          onAdded={
            dialog.askId
              ? (line) => W.askPriced(w, dialog.askId!, line.id, ROLES.actingActor())
              : undefined
          }
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'declineAsk' ? (
        <DeclineAskDialog w={w} askId={dialog.askId} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'addDeployment' ? (
        <DeploymentDialog w={w} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'cloneDeployments' ? (
        <CloneDeploymentsDialog w={w} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'copyDeployment' ? (
        <CopyDeploymentDialog
          w={w}
          deploymentKey={dialog.deploymentKey}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'eventInfo' ? <EventInfoDialog w={w} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'sign' ? <SignDialog w={w} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'quoteApproval' ? (
        <QuoteApprovalDialog
          w={w}
          mode={dialog.mode}
          override={dialog.override}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'deposit' ? <DepositDialog w={w} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'staffingEvent' ? (
        <StaffingEventDialog w={w} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'delete' ? (
        /* Navigating away is the dialog's caller's job, not the dialog's: the
           list page deletes a row and stays put, this page is looking at a
           record that no longer exists and has to leave. */
        <DeleteWofDialog w={w} onClose={() => setDialog(null)} onDeleted={() => navigate('/wofs')} />
      ) : null}
      {dialog?.kind === 'cancel' ? <CancelWofDialog w={w} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'declineCancellation' ? (
        <DeclineCancellationDialog w={w} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'reinstate' ? (
        <ReinstateWofDialog w={w} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'hireWindow' ? (
        <HireWindowDialog w={w} line={dialog.line} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'removeLine' ? (
        <RemoveLineDialog w={w} line={dialog.line} all={dialog.all} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'removeDeployment' ? (
        <RemoveDeploymentDialog
          w={w}
          deploymentKey={dialog.deploymentKey}
          source={dialog.source}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}

/* ========================================================================== */
/* REMOVING                                                                   */
/* ========================================================================== */

/** "4 staff lines and 2 kit and service lines". */
const deploymentParts = (g: W.DeploymentView) =>
  [
    g.lines.length ? countLabel(g.lines.length, 'staff line') : '',
    g.items.length ? countLabel(g.items.length, 'kit and service line') : '',
  ]
    .filter(Boolean)
    .join(' and ');

export function RemoveLineDialog({
  w, line, all, onClose,
}: { w: W.Wof; line: W.LineItem; all?: W.LineItem[]; onClose: () => void }) {
  const toast = useToast();
  const lines = all?.length ? all : [line];
  // The last person at a place takes the place off the grid. Its kit would
  // stay on the quote with nothing on the grid to say why, so ask.
  const stranded = W.strandsKit(w, line);
  const [withKit, setWithKit] = useState(true);
  return (
    <ConfirmDestructive
      title={lines.length > 1 ? 'Remove lines' : 'Remove line'}
      confirmLabel="Remove"
      onClose={onClose}
      onConfirm={() => {
        if (stranded && withKit) {
          W.removeDeployment(w, stranded.key, ROLES.actingActor(), line.source);
          toast(`${stranded.placeName} cleared, with its kit and services.`);
          return;
        }
        lines.forEach((l) => W.removeLine(w, l.id, ROLES.actingActor()));
        toast(lines.length > 1 ? `${lines.length} lines removed.` : 'Line removed.');
      }}
      message={
        <>
          Remove {lines.length > 1 ? `all ${lines.length} of ` : ''}“{line.description}” worth{' '}
          {money(sumValue(lines))} from this WOF?
          {stranded ? (
            <label className="well p-3 mt-3 flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-1"
                checked={withKit}
                onChange={(e) => setWithKit(e.target.checked)}
              />
              <span>
                Also remove the {countLabel(stranded.items.length, 'kit and service line')} at {stranded.placeName}{' '}
                ({money(stranded.itemValue)}). This is the last staff line there.
              </span>
            </label>
          ) : null}
        </>
      }
    />
  );
}

export function RemoveDeploymentDialog({
  w, deploymentKey, source, onClose,
}: { w: W.Wof; deploymentKey: string; source: W.LineSource; onClose: () => void }) {
  const toast = useToast();
  const g = W.deployments(w, source).find((d) => d.key === deploymentKey);
  if (!g) return null;
  return (
    <ConfirmDestructive
      title="Remove deployment"
      confirmLabel="Remove deployment"
      onClose={onClose}
      onConfirm={() => {
        W.removeDeployment(w, deploymentKey, ROLES.actingActor(), source);
        toast(`${g.area} · ${g.placeName} removed.`);
      }}
      message={`Remove everything at ${g.area} · ${g.placeName}? That is ${deploymentParts(g)}, worth ${money(g.value)}.`}
    />
  );
}

/* ========================================================================== */
/* HIRE WINDOW                                                                */
/* ========================================================================== */

/**
 * Which days of the job a kit line is actually out.
 *
 * Days rather than dates, because that is what the line stores and what
 * `remapDay` understands — and because an operator reading a build-and-
 * breakdown schedule is already thinking in "day 3", not in the 16th. The
 * calendar date is shown beside each one so nobody has to count.
 *
 * Clearing is a first-class action, not an edge case: "the whole job" is the
 * default and the commonest answer, and making somebody re-derive the last day
 * number to get back to it would be a trap.
 */
export function HireWindowDialog({
  w, line, onClose,
}: { w: W.Wof; line: W.LineItem; onClose: () => void }) {
  const toast = useToast();
  const current = W.hireWindow(w, line);
  const [from, setFrom] = useState(current.from);
  const [to, setTo] = useState(current.to);

  const days = current.days;
  const span = Array.from({ length: days }, (_, i) => i + 1);
  const dateOf = (n: number) => fmtDate(addDays(w.start, n - 1));
  const chosen = Math.max(0, Math.min(to, days) - Math.max(from, 1) + 1);
  const whole = from === 1 && to === days;

  const apply = (window: { from: number; to: number } | null) => {
    W.setHire(w, line.id, window, ROLES.actingActor());
    toast(
      window && !(window.from === 1 && window.to === days)
        ? `${line.description} is on hire for ${countLabel(chosen, 'day')} — days ${window.from}–${window.to}.`
        : `${line.description} is on hire for the whole job.`,
      { tone: 'info' },
    );
    onClose();
  };

  return (
    <Modal
      title="Hire window"
      width={560}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={whole}
            title={whole ? 'Already the whole job' : undefined}
            onClick={() => apply(null)}
          >
            The whole job
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => apply({ from, to })}>
            Save
          </button>
        </>
      }
    >
      <p className="text-[13px] text-ink-2 leading-relaxed mb-3">
        <strong className="text-ink">{line.description}</strong> — which days of this {days}-day job the
        item is actually out. Charged per day, so this sets the number of days on the line as well as
        what the warehouse holds.
      </p>

      <div className="grid grid-cols-2 gap-3 mb-3">
        {([['From', from, setFrom], ['To', to, setTo]] as const).map(([label, value, set]) => (
          <label key={label} className="block">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">{label}</span>
            <select
              className="field"
              value={value}
              onChange={(e) => {
                const n = Number(e.target.value);
                set(n);
                // Never let the window invert: an operator dragging the start
                // past the end means to move the window, not to empty it.
                if (label === 'From' && n > to) setTo(n);
                if (label === 'To' && n < from) setFrom(n);
              }}
            >
              {span.map((n) => (
                <option key={n} value={n}>
                  Day {n} — {dateOf(n)} ({W.dayKind(w, n)})
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div
        className="rounded-lg p-3"
        style={{ background: TONE_BG.info, border: `1px solid ${TONE_LINE.info}` }}
      >
        <div className="text-[12.5px] text-ink">
          {countLabel(chosen, 'day')} on hire
          {whole ? ' — the whole job, which is the same as clearing the window' : ''}.
        </div>
        <div className="text-[11.5px] text-ink-3 mt-0.5 leading-relaxed">
          {line.qty.toLocaleString()} × {chosen} day{chosen === 1 ? '' : 's'} at{' '}
          {money(W.lineRate(line))} = {money(line.qty * chosen * W.lineRate(line), { pence: false })}.
        </div>
      </div>
    </Modal>
  );
}

/* ========================================================================== */
/* OVERVIEW                                                                   */
/* ========================================================================== */

function OverviewTab({
  w,
  onTab,
}: {
  w: W.Wof;
  onDialog: (d: Dialog) => void;
  onTab: (t: TabId) => void;
}) {
  const toast = useToast();
  const client = clientById(w.clientId)!;
  const dep = W.deposit(w);
  const ev = w.eventId ? eventById(w.eventId) : null;
  const cov = ev ? eventCoverage(ev) : null;
  const sch = w.scheduleId ? scheduleById(w.scheduleId) : null;
  const jt = jobType(w.jobTypeId);
  const payTone: Tone = dep.due > 0 && !dep.received ? 'atRisk' : 'healthy';

  return (
    <div className="space-y-4">
        {w.notes ? (
          <div className="card p-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-2">Notes</div>
            <p className="text-[13.5px] text-ink-2 leading-relaxed">{w.notes}</p>
          </div>
        ) : null}

        <AllocationCallout w={w} onOpen={() => onTab('allocation')} />

        <XeroBillingCard w={w} onOpenInvoices={() => onTab('invoice')} />

      {/* 2 x 2: the job, who it is for, the money, and the switches ----------- */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="card p-4 relative overflow-hidden">
          <StatStripe tone="info" />
          <CardHead
            icon="calendar"
            title="Event info"
            tone="info"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => onTab('event')}>
                Edit
              </button>
            }
          />
          <Row
            label="Job code"
            value={<span className="font-mono text-[12.5px] text-ink">{w.jobCode || w.ref}</span>}
          />
          <Row label="Manager" value={<ManagerChip id={w.ownerId} />} />
          <Row label="Department" value={w.departmentId || '—'} />
          {W.phaseSummary(w) ? <Row label="Event days" value={W.phaseSummary(w)!} /> : null}
          <Row label="Job type" value={jt ? jt.label : w.jobTypeId} />
          <Row label="Office" value={w.office} />
          <Row label="Venue" value={w.venue || '—'} />
          <Row
            label="Post code"
            value={
              w.postcode ? (
                <span className="font-mono text-[12.5px]">{w.postcode}</span>
              ) : (
                <span className="text-ink-3">Not set</span>
              )
            }
          />
          <Row
            label="Staff meeting point"
            value={w.staffMeetingPoint || <span className="text-ink-3">Not set</span>}
          />
          <Row label="Raised" value={fmtDateFull(w.raisedAt)} />
          {sch ? (
            <Row
              label="Schedule entry"
              value={
                <Link className="text-accent no-underline hover:underline" to={`/schedules?id=${sch.id}`}>
                  {sch.name}
                </Link>
              }
            />
          ) : null}
        </div>
        <div className="card p-4 flex flex-col relative overflow-hidden">
          <StatStripe tone="neutral" />
          <CardHead icon="building" title="Client" tone="neutral" />
          <div className="text-[14px] font-semibold text-ink mb-0.5">{client.name}</div>
          <div className="text-[12.5px] text-ink-3 mb-3">
            {client.contact || 'No named contact'}
            {client.contactRole ? ` · ${client.contactRole}` : ''}
          </div>
          <Row label="Payment terms" value={`${client.termsDays} days`} />
          <Row label="Deposit policy" value={`${dep.pct}%`} />
          <Row label="Wage framework" value={WAGES.framework(W.wageFramework(w)).label} />
          <Row label="Rate card" value={W.jobCard(w).label} />
          <Row label="Agreement" value={client.agreement || '—'} />
          <Row
            label="Billing email"
            value={client.billingEmail || <span className="text-ink-3">Not set</span>}
          />
          <div className="flex-1 min-h-3" />
          <Link className="btn btn-secondary btn-sm w-full mt-3" to={`/clients?id=${client.id}`}>
            Open client record
          </Link>
        </div>
        <div className="card p-4 flex flex-col relative overflow-hidden">
          <StatStripe tone={payTone} />
          <CardHead icon="trendUp" title="Payments" tone={payTone} />
          <Row label="Quote" value={money(W.quoteValue(w), { pence: false })} />
          {W.variationValue(w) ? (
            <Row
              label="Variations"
              value={<span className="text-status-at-risk">+{money(W.variationValue(w), { pence: false })}</span>}
            />
          ) : null}
          <Row
            label="Contract value"
            value={<strong className="text-ink">{money(W.contractValue(w), { pence: false })}</strong>}
          />
          {dep.due > 0 ? (
            <Row
              label={`Deposit (${dep.pct}%)`}
              value={
                dep.received ? (
                  <span className="text-status-healthy">{money(dep.received, { pence: false })} received</span>
                ) : (
                  <span className="text-status-at-risk">{money(dep.due, { pence: false })} outstanding</span>
                )
              }
            />
          ) : null}
          <Row label="Balance" value={money(W.finalBalance(w), { pence: false })} />
          <div className="flex-1 min-h-3" />
          <Link className="btn btn-secondary btn-sm w-full mt-3" to="/reports/cashflow">
            Cash flow forecast
          </Link>
        </div>
        <VisibilityCard w={w} onChanged={toast} />
      </div>

        {!W.hasStaffWork(w) ? (
          <div className="card p-4 relative overflow-hidden">
            <StatStripe tone="neutral" />
            <CardHead icon="users" title="Staffing" tone="neutral" />
            <p className="text-[13px] text-ink-2 leading-relaxed">
              <strong className="text-ink">No staff on this job.</strong> Nothing on the quote needs people,
              so no shifts were created and there is no rota to fill.
            </p>
          </div>
        ) : ev && cov ? (
          <div className="card p-4 relative overflow-hidden">
            <StatStripe tone={coverageTone(cov, w.start, w.end)} />
            <CardHead
              icon="users"
              title="Staffing"
              tone={coverageTone(cov, w.start, w.end)}
              action={
                <Link className="btn btn-secondary btn-sm" to={`/events/${ev.id}`}>
                  Open staffing
                </Link>
              }
            />
            <p className="text-[12.5px] text-ink-3 leading-snug mb-3">
              Shifts were seeded into the staff allocation tool when this WOF became an order.
            </p>
            <div className="flex items-baseline justify-between mb-1.5">
              <span
                className="text-[24px] font-bold tabular-nums"
                style={{ color: TONE_HEX[coverageTone(cov, w.start, w.end)] }}
              >
                {cov.filled}
                <span className="text-ink-3 text-[17px]">/{cov.required}</span>
              </span>
              <span className="text-[13px] text-ink-2">
                {cov.gap ? `${cov.gap} roles unfilled` : 'Fully covered'}
              </span>
            </div>
            <CoverageBar cov={cov} tone={coverageTone(cov, w.start, w.end)} height={8} />
          </div>
        ) : (
          <div className="card p-4 relative overflow-hidden">
            <StatStripe tone="neutral" />
            <CardHead icon="users" title="Staffing" tone="neutral" />
            <p className="text-[13px] text-ink-2 leading-relaxed">
              No shifts exist yet. A WOF seeds the event calendar and creates shifts in the staff allocation
              tool at the <strong className="text-ink">Order</strong> stage — that is, once the client has
              signed.
            </p>
          </div>
        )}
    </div>
  );
}

/**
 * Worker visibility, stated as a sentence rather than a toggle.
 *
 * The live system pairs a "Hide from Staff Calendar" label with a control
 * reading "Visible" — a double negative an operator has to decode. Here the
 * card says what is actually true right now and why, because whether workers
 * can see a job is the thing that decides whether it gets staffed.
 */
/**
 * The allocation is waiting. Said on the Overview because that is the tab a
 * job opens on, and a job silently held at "nobody can staff this" is exactly
 * the gap this whole screen exists to make visible.
 */
function AllocationCallout({ w, onOpen }: { w: W.Wof; onOpen: () => void }) {
  const st = A.state(w);
  if (st !== 'ready' && st !== 'draft' && st !== 'deposit') return null;
  const tone: Tone = st === 'deposit' ? 'neutral' : 'atRisk';
  return (
    <div className="card p-4" style={{ background: TONE_BG[tone], borderColor: TONE_LINE[tone] }}>
      <div className="flex items-start gap-3">
        <span style={{ color: TONE_HEX[tone], marginTop: 1 }}>
          <Icon name={st === 'deposit' ? 'clock' : 'split'} decorative />
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold text-ink mb-0.5">
            {st === 'deposit' ? 'Allocation opens when the deposit is in' : 'Operations need to allocate this job'}
          </div>
          <p className="text-[12.5px] text-ink-2 leading-relaxed">
            {W.allocationBlock(w)}{' '}
            {st !== 'deposit' ? (
              <button type="button" className="text-accent underline" onClick={onOpen}>
                Open the allocation
              </button>
            ) : null}
          </p>
        </div>
      </div>
    </div>
  );
}

function VisibilityCard({
  w,
  onChanged,
}: {
  w: W.Wof;
  onChanged: (m: string, o?: { tone?: Tone }) => void;
}) {
  const v = W.visibleToWorkers(w);
  const tone: Tone = v.visible ? 'healthy' : 'atRisk';
  const onHold = w.active === false;

  const statusTone: Tone = onHold ? 'atRisk' : 'healthy';

  return (
    <div className="card p-4 relative overflow-hidden">
      <StatStripe tone={statusTone} />
      {/* 1. Is the job on at all? ------------------------------------------ */}
      <CardHead icon="flag" title="Job status" tone={statusTone} />
      <Segmented
        ariaLabel="Job status"
        options={[['active', 'Active'], ['hold', 'On hold']]}
        value={onHold ? 'hold' : 'active'}
        onChange={(x) => {
          w.active = x === 'active';
          W.save();
          onChanged(
            x === 'active' ? 'Job is active again.' : 'Job on hold. Nothing is advertised to staff and its kit is released.',
            { tone: x === 'active' ? 'healthy' : 'atRisk' },
          );
        }}
      />
      <p className="text-[11.5px] text-ink-3 mt-2 leading-relaxed">
        {onHold
          ? 'Nothing is advertised to staff and its kit is released in EP HOP. Staff already booked keep their shifts. Set it back to Active to carry on.'
          : 'Put a job on hold when it is in doubt but not called off. If it is off, cancel it instead.'}
      </p>

      {/* 2. Can staff find it and apply? ----------------------------------- */}
      <div className="border-t border-surface-line-soft mt-4 pt-3">
        <div className="flex items-center gap-2 mb-2">
          <span style={{ color: TONE_HEX[tone] }}>
            <Icon name="megaphone" decorative className="icon-sm" />
          </span>
          <span className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Staff app</span>
        </div>
        <label className="flex items-start gap-2.5 py-1.5" style={onHold ? { opacity: 0.55 } : undefined}>
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={onHold}
            checked={w.staffCalendarVisible !== false}
            onChange={(e) => {
              w.staffCalendarVisible = e.target.checked;
              W.save();
              onChanged(
                e.target.checked
                  ? 'Open shifts will be advertised in the staff app once this is an order.'
                  : 'Not advertised. Staff by direct assignment only.',
                { tone: 'info' },
              );
            }}
          />
          <span>
            <span className="block text-[13px] text-ink-2">Advertise shifts to staff</span>
            <span className="block text-[11px] text-ink-3 leading-snug">
              Open shifts appear in the staff app so staff can apply. Leave off to staff by direct assignment only.
            </span>
          </span>
        </label>
        <div className="flex items-start gap-2.5 mt-2 pt-2 border-t border-surface-line-soft">
          <span style={{ color: TONE_HEX[tone], marginTop: 1 }}>
            <Icon name={v.visible ? 'checkCircle' : 'ban'} decorative />
          </span>
          <div className="flex-1">
            <div className="text-[13px] font-semibold text-ink">
              {v.visible ? 'Advertised to staff now' : 'Not advertised to staff'}
            </div>
            <div className="text-[12px] text-ink-2 leading-snug">{v.reason}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Per-stage "is this done, and if not what is missing" list. */
/** One line per lifecycle stage, shown under each tile of the stage rail. */
function stageDetail(w: W.Wof): (sid: W.StepId) => string {
  const dep = W.deposit(w);
  const ds = W.docState(w);

  const ev = w.eventId ? eventById(w.eventId) : null;
  const lines = W.quoteLines(w).length;
  const quoted = (): string =>
    w.quotedAt
      ? `Quote of ${money(W.quoteValue(w), { pence: false })} across ${countLabel(lines, 'line')}, sent ${fmtDate(w.quotedAt)}.`
      : lines
        ? `${countLabel(lines, 'line')} priced, not yet sent.`
        : 'Not priced yet.';

  const detail = (sid: W.StepId): string => {
    switch (sid) {
      case 'event':
        return W.eventDetail(w);
      case 'debrief':
        return ev?.debrief
          ? `Saved ${fmtDate(ev.debrief.savedAt)}${ev.debrief.savedBy ? ` by ${ev.debrief.savedBy}` : ''}.`
          : ev
            ? 'Not yet debriefed.'
            : W.atLeast(w, 'invoice')
              ? 'None recorded.'
              : 'Written once the job is over.';
      case 'wof':
        return `Raised ${fmtDate(w.raisedAt)} by ${ROLES.member(w.raisedBy)?.name || managerById(w.raisedBy)?.name || '—'}. ${quoted()}`;
      case 'signoff':
        return w.signoff
          ? `Signed by ${w.signoff.signedBy} on ${fmtDate(w.signoff.signedAt)} via ${w.signoff.method} (${w.signoff.ref}).`
          : "Awaiting the client's digital signature.";
      case 'order':
        return w.orderedAt
          ? `Confirmed ${fmtDate(w.orderedAt)}. ${
              dep.due > 0
                ? dep.received
                  ? `Deposit ${money(dep.received, { pence: false })} received.`
                  : `Deposit ${money(dep.due, { pence: false })} ${
                      W.billingDoc(w, 'deposit') ? 'invoiced, not yet paid' : 'not yet invoiced'
                    }.`
                : "No deposit required under this client's terms."
            }`
          : 'Not yet confirmed as an order.';
      case 'documents':
        return ds.total
          ? `${ds.approved} of ${ds.total} approved${ds.outstanding ? `, ${ds.outstanding} not received${ds.blocking ? ` (${ds.blocking} mandatory)` : ''}` : ''}${ds.awaitingReview ? `, ${ds.awaitingReview} with us to check` : ''}.`
          : 'No checklist configured for this job type.';
      case 'picking':
        if (!w.picking)
          return w.kitPrep
            ? `${countLabel(w.kitPrep.manifest.length, 'kit line')} prepared on confirmation, not yet sent to EP HOP.`
            : 'Kit list not yet sent to the warehouse.';
        const pending = W.kitChangesSincePush(w).length;
        {
          // The live prep, not `picking.status` — that string was written when
          // the record was created and nothing could ever change it, so a job
          // nobody had touched still read "Picking in progress".
          const pr = HOP.prep(w.id);
          const where = pr
            ? `${HOP.PREP_META[pr.state].label.toLowerCase()}${HOP.isShort(pr) ? ', short on at least one line' : ''}`
            : 'with the warehouse';
          return `EP HOP ${w.picking.epHopRef}${(w.picking.version ?? 1) > 1 ? ` v${w.picking.version}` : ''} — ${where}, last synced ${fmtDate(w.picking.lastSyncAt)}.${pending ? ` ${countLabel(pending, 'change')} not yet re-sent.` : ''}`;
        }
      case 'job': {
        const ts = W.timesheets(w);
        return ts.length
          ? `${ts.length} timesheets approved, ${ts.reduce((s, x) => s + x.hours, 0).toFixed(1)} hours.`
          : 'No timesheets approved yet.';
      }
      case 'invoice':
        return w.invoice
          ? `${w.invoice.number} raised ${fmtDate(w.invoice.issuedAt)}, due ${fmtDate(w.invoice.dueAt)}${w.invoice.paidAt ? `, paid ${fmtDate(w.invoice.paidAt)}` : ''}.`
          : 'Not yet invoiced.';
      default:
        return '';
    }
  };

  return (sid) => detail(sid) || W.STEPS.find((s) => s.id === sid)?.blurb || '';
}

/* ========================================================================== */
/* QUOTE                                                                      */
/* ========================================================================== */

/**
 * Where a high-value quote has got to with its approval.
 *
 * Above the "who can see this" card rather than inside it, because until this
 * is settled the question of what the client can see has one answer — nothing
 * — and burying that inside the send box is how a quote sits unnoticed for a
 * week waiting on a manager nobody told.
 */
function ApprovalCard({ w, onDialog }: { w: W.Wof; onDialog: (d: Dialog) => void }) {
  const state = W.quoteApprovalState(w);
  if (state === 'not-required') return null;

  const value = W.quoteValue(w);
  const actor = ROLES.actingActor();
  const approval = w.quoteApproval;
  const req = w.quoteApprovalRequest;
  const refusal = w.quoteApprovalRefusal;
  const client = clientById(w.clientId)?.name || 'the client';

  // Two different questions, deliberately kept apart: whether this person's
  // ROLE can approve, and whether this person can approve THIS quote. Someone
  // who priced it holds the capability and still cannot use it here.
  // "Can this role approve" now includes "a quote this big" — each role has an
  // approval limit (£15k, £25k or any amount).
  const held = ROLES.canApprove(value);
  const tooBig = ROLES.can('wof.approve') && !held ? ROLES.approvalDenial(value) : null;
  const block = W.approveQuoteBlock(w, actor);
  const canDecide = held && !block;
  // Asked twice: if setting the four-eyes rule aside clears the block, this is
  // a person whose only problem is that they touched the quote — and with no
  // eligible approver on the team that is a job with no move available. They
  // get the same two buttons, labelled as what they are, and the decision is
  // stamped as an override. A blocker the override cannot clear (under the
  // threshold, already approved, job closed) still shows no buttons, because
  // no amount of authority makes those into decisions.
  const overrideable = held && !!block && !W.approveQuoteBlock(w, actor, { override: true });
  const others = ROLES.approvers(value).filter(
    (m) => m.id !== actor.by && !W.quotePricedBy(w).includes(m.id),
  );
  const names = others.map((m) => m.name).join(' or ');

  const tone: Tone = state === 'approved' ? 'healthy' : state === 'refused' ? 'critical' : 'atRisk';
  const icon =
    state === 'approved' ? 'checkCircle' : state === 'requested' ? 'clock' : state === 'refused' ? 'ban' : 'alert';

  const title =
    state === 'approved'
      ? `Approved by ${approval!.byName} — ${money(approval!.value, { pence: false })}`
      : state === 'requested'
        ? `Sent for approval by ${req!.byName}`
        : state === 'lapsed'
          ? 'Approval lapsed — the quote has gone up since'
          : state === 'refused'
            ? `Sent back by ${refusal!.byName}`
            : 'Needs approval before it can be sent';

  return (
    <div className="card p-3.5 mb-4" style={{ background: TONE_BG[tone], borderColor: TONE_LINE[tone] }}>
      <div className="flex items-start gap-3">
        <span style={{ color: TONE_HEX[tone], marginTop: 1 }}>
          <Icon name={icon} decorative />
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold text-ink mb-1">{title}</div>
          <div className="text-[12.5px] text-ink-2 leading-relaxed">
            {state === 'approved' ? (
              <>
                Approved {fmtDate(approval!.at)}
                {approval!.note ? ` — “${approval!.note}”` : ''}. Take the quote above{' '}
                {money(approval!.value, { pence: false })} and it comes back for approval.
                {approval!.override
                  ? ' Approved by somebody who priced it — the four-eyes rule was overridden, and that is on the record.'
                  : ''}
              </>
            ) : state === 'requested' ? (
              <>
                {money(req!.value, { pence: false })}, sent up {fmtDate(req!.at)}
                {req!.note ? ` — “${req!.note}”` : ''}.{' '}
                {canDecide
                  ? 'You can approve it or send it back.'
                  : overrideable
                    ? // The buttons are right there, so "waiting on somebody else"
                      // would be the card arguing with itself. It still names who
                      // could decide it cleanly, because that is the better move
                      // when that person is available.
                      names
                      ? `${names} can sign it off cleanly, or you can decide it yourself.`
                      : 'Nobody else is left to approve it, so it is yours to decide.'
                    : names
                      ? `Waiting on ${names}. ${client} cannot see the job until it is approved.`
                      : `${client} cannot see the job until it is approved.`}
              </>
            ) : state === 'lapsed' ? (
              <>
                {approval!.byName} approved {money(approval!.value, { pence: false })} on{' '}
                {fmtDate(approval!.at)}. It now comes to {money(value, { pence: false })}, so the figure has
                to be approved again before it goes out.
              </>
            ) : state === 'refused' ? (
              <>
                “{refusal!.reason}” — {refusal!.byName}, {fmtDate(refusal!.at)}. Put it right and send it up
                again.
              </>
            ) : (
              <>
                {money(value, { pence: false })} is over the{' '}
                {money(W.QUOTE_APPROVAL_THRESHOLD, { pence: false })} approval threshold. Someone whose approval limit covers it, and who did not price it, has to
                approve the figure — {client} cannot see the job until they do.
                {names ? ` That is ${names}.` : ''}
              </>
            )}
          </div>
          {tooBig && state !== 'approved' ? (
            <div className="text-[11.5px] text-ink-3 mt-1.5">{tooBig}</div>
          ) : null}
          {held && block && state !== 'approved' ? (
            <div className="text-[11.5px] text-ink-3 mt-1.5">
              {block}
              {overrideable
                ? ' Approving it yourself is allowed and recorded as an override, so the job is never stuck.'
                : ''}
            </div>
          ) : null}
        </div>

        <div className="shrink-0 flex items-center gap-2">
          {canDecide || overrideable ? (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onDialog({ kind: 'quoteApproval', mode: 'refuse', override: overrideable })}
              >
                Send back
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onDialog({ kind: 'quoteApproval', mode: 'approve', override: overrideable })}
              >
                <Icon name="checkCircle" decorative className="icon-sm" />{' '}
                {overrideable ? 'Approve anyway' : `Approve ${money(value, { pence: false })}`}
              </button>
            </>
          ) : state !== 'approved' && state !== 'requested' ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              {...ROLES.gate('wof.quote')}
              onClick={() => onDialog({ kind: 'quoteApproval', mode: 'request' })}
            >
              <Icon name="mail" decorative className="icon-sm" />{' '}
              {state === 'required' ? 'Send for approval' : 'Send for approval again'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * The client has come back on the quote they were sent.
 *
 * Their words, verbatim, above everything else on the tab — a paraphrase in a
 * history entry is what turns "we said 80, not 100" into an argument nobody
 * can settle. It clears itself when EP Team issues them something newer.
 *
 * What they say is MISSING is listed separately from what they say is wrong,
 * and each item carries the button that prices it. A complaint is answered by
 * reading the lines that are there; a request cannot be, because the thing it
 * names is not on the page — so the card puts the one action it needs next to
 * it rather than leaving somebody to re-read the paragraph and remember.
 *
 * Nothing is ticked off. There is no "done" flag on a request, on purpose: the
 * document going out is what answers them, and a request marked handled on a
 * quote that was never re-sent is a lie the operator told themselves.
 */

/**
 * The cancellation, or the client's ask for one.
 *
 * Page level rather than inside a tab: whether this job is going ahead is the
 * first thing anybody opening it needs to know, and it is not a fact about the
 * quote, the documents or the kit. Modelled on `ObjectionCard` — the same
 * shape answers the same question one layer up.
 */
function CancellationCard({ w, onDialog }: { w: W.Wof; onDialog: (d: Dialog) => void }) {
  const c = w.cancellation;
  const req = W.openCancellationRequest(w);
  const declined = w.cancellationRequest?.declined || null;
  const client = clientById(w.clientId);
  if (!c && !req && !declined) return null;

  if (c) {
    const who = c.initiator === 'client' ? client?.name || 'The client' : 'EP Team';
    const back = W.stage(c.fromStage)?.label ?? c.fromStage;
    return (
      <div className="card p-3.5 mb-4" style={{ background: TONE_BG.neutral, borderColor: TONE_LINE.neutral }}>
        <div className="flex items-start gap-3">
          <span style={{ color: TONE_HEX.neutral, marginTop: 1 }}>
            <Icon name="alert" decorative />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold text-ink mb-1">
              {W.TERMINAL[w.stage as W.TerminalId]?.label || 'Stopped'} at {back}, by {who}
            </div>
            <div className="text-[13px] text-ink-2 leading-relaxed mb-1.5">“{c.reason}”</div>
            <div className="text-[11.5px] text-ink-3">
              {c.byName} · {fmtDateFull(c.at)}
              {c.released.assignments
                ? ` · ${countLabel(c.released.assignments, 'worker')} released across ${countLabel(c.released.shifts, 'shift')}`
                : ' · nobody was assigned'}
            </div>
            <div className="text-[12.5px] text-ink-2 leading-relaxed mt-2">
              {c.chargeAmount > 0 ? (
                <>
                  Cancellation charge <strong className="text-ink">{money(c.chargeAmount)}</strong> at{' '}
                  {c.chargePct}%, raised as a variation on the quote.
                </>
              ) : (
                'Nothing was charged.'
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (req) {
    const p = W.cancelPreview(w, { initiator: 'client' });
    return (
      <div className="card p-3.5 mb-4" style={{ background: TONE_BG.critical, borderColor: TONE_LINE.critical }}>
        <div className="flex items-start gap-3">
          <span style={{ color: TONE_HEX.critical, marginTop: 1 }}>
            <Icon name="alert" decorative />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold text-ink mb-1">
              {client?.name || 'The client'} has asked us to cancel this job
            </div>
            <div className="text-[13px] text-ink-2 leading-relaxed mb-1.5">“{req.reason}”</div>
            <div className="text-[11.5px] text-ink-3">
              {req.byName} · {fmtDateFull(req.at)} ·{' '}
              {p.band.daysNotice < 0
                ? 'the job has already started'
                : `${countLabel(p.band.daysNotice, 'day')} of notice`}
            </div>
            <div className="text-[12.5px] text-ink-2 leading-relaxed mt-2">
              Nothing has been cancelled. On today's notice this would be{' '}
              <strong className="text-ink">{p.band.chargePct}%</strong> — {money(p.charge)} — and the
              band moves as the date gets closer.
            </div>
            <div className="flex gap-2 mt-2.5">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!!ROLES.denial('wof.cancel') || !!W.cancelBlock(w)}
                title={ROLES.denial('wof.cancel') || W.cancelBlock(w) || undefined}
                onClick={() => onDialog({ kind: 'cancel' })}
              >
                Cancel the job
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!!ROLES.denial('wof.cancel')}
                title={ROLES.denial('wof.cancel') || undefined}
                onClick={() => onDialog({ kind: 'declineCancellation' })}
              >
                Decline
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="card p-3.5 mb-4">
      <div className="text-[13px] font-semibold text-ink mb-1">
        A cancellation request was declined
      </div>
      <div className="text-[13px] text-ink-2 leading-relaxed">“{declined!.note}”</div>
      <div className="text-[11.5px] text-ink-3 mt-1.5">
        {declined!.byName} · {fmtDateFull(declined!.at)} · they asked on{' '}
        {fmtDate(w.cancellationRequest!.at)}
      </div>
    </div>
  );
}

/**
 * What the client has asked for since signing, still unanswered.
 *
 * Page level, beside the cancellation card: it arrives from the portal at any
 * point after the deposit and does not belong to one tab. Each ask is answered
 * once — priced as a variation, raised as a separate job, or declined — and
 * the card goes quiet when all of them are. The answered ones live on in the
 * history and on the client's own page.
 */
function AsksCard({ w, onDialog }: { w: W.Wof; onDialog: (d: Dialog) => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const asks = W.openAsks(w);
  if (!asks.length) return null;
  const client = clientById(w.clientId);
  const denied = ROLES.denial('wof.edit');

  return (
    <div className="card p-3.5 mb-4" style={{ background: TONE_BG.atRisk, borderColor: TONE_LINE.atRisk }}>
      <div className="flex items-start gap-3">
        <span style={{ color: TONE_HEX.atRisk, marginTop: 1 }}>
          <Icon name="plus" decorative />
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold text-ink mb-2">
            {client?.name || 'The client'} has asked for more
            {asks.length > 1 ? ` (${asks.length})` : ''}
          </div>
          <div className="flex flex-col gap-2.5">
            {asks.map((a) => (
              <div key={a.id} className="flex flex-wrap items-start gap-2">
                <div className="flex-1 min-w-[240px]">
                  <div className="text-[13px] text-ink-2 leading-relaxed">
                    <span className="font-medium text-ink">{W.ASK_KIND_LABEL[a.kind]}:</span> “{a.text}”
                  </div>
                  <div className="text-[11.5px] text-ink-3">
                    {a.when ? `${a.when} · ` : ''}
                    {a.byName} · {fmtDateFull(a.at)}
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  {a.kind === 'quote' ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!!denied}
                      title={denied || undefined}
                      onClick={() => {
                        const nw = W.raiseQuoteFromAsk(w, a.id, ROLES.actingActor());
                        if (!nw) return;
                        toast(`${nw.jobCode || nw.ref} raised from the client's ask. Set the dates and price it.`, {
                          tone: 'healthy',
                        });
                        navigate(`/wofs/${nw.id}#event`);
                      }}
                    >
                      <Icon name="plus" decorative className="icon-sm" /> Raise the quote
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!!denied || !!W.askBlock(w, a.kind)}
                      title={denied || W.askBlock(w, a.kind) || undefined}
                      onClick={() =>
                        onDialog({
                          kind: 'addLine',
                          source: 'variation',
                          prefill: a.when ? `${a.text} (${a.when})` : a.text,
                          askId: a.id,
                        })
                      }
                    >
                      <Icon name="plus" decorative className="icon-sm" /> Price it
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!!denied}
                    title={denied || undefined}
                    onClick={() => onDialog({ kind: 'declineAsk', askId: a.id })}
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="text-[12.5px] text-ink-2 leading-relaxed mt-2.5">
            A priced ask becomes a variation — send it from the Quote tab and the client approves the price
            before it is invoiced. Staff a deployment can describe better? Add the deployment, then price
            the ask against it.
          </div>
        </div>
      </div>
    </div>
  );
}

function ObjectionCard({ w, onDialog }: { w: W.Wof; onDialog: (d: Dialog) => void }) {
  const raised = W.openObjection(w);
  if (!raised) return null;
  const { version, objection } = raised;
  const requests = W.objectionRequests(objection);
  const locked = !!w.signoff;

  return (
    <div className="card p-3.5 mb-4" style={{ background: TONE_BG.atRisk, borderColor: TONE_LINE.atRisk }}>
      <div className="flex items-start gap-3">
        <span style={{ color: TONE_HEX.atRisk, marginTop: 1 }}>
          <Icon name="alert" decorative />
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold text-ink mb-1">
            {clientById(w.clientId)?.name || 'The client'} sent {version.label} back
          </div>
          {objection.note ? (
            <div className="text-[13px] text-ink-2 leading-relaxed mb-1.5">“{objection.note}”</div>
          ) : null}
          <div className="text-[11.5px] text-ink-3">
            {objection.byName} · {fmtDateFull(objection.at)} · on the quote at{' '}
            {money(version.value, { pence: false })}
          </div>

          {requests.length ? (
            <div className="mt-2.5">
              <div className="text-[11.5px] font-bold uppercase tracking-wider text-ink-3 mb-1.5">
                {requests.length === 1 ? 'They say this is missing' : 'They say these are missing'}
              </div>
              <div className="flex flex-col gap-1.5">
                {requests.map((r) => (
                  <div key={r.id} className="flex items-start gap-2">
                    <span className="text-[13px] text-ink-2 leading-relaxed flex-1 min-w-0">
                      “{r.text}”
                    </span>
                    {!locked ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm shrink-0"
                        onClick={() => onDialog({ kind: 'addLine', source: 'quote', prefill: r.text })}
                      >
                        <Icon name="plus" decorative className="icon-sm" /> Price it
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="text-[12.5px] text-ink-2 leading-relaxed mt-2.5">
            Amend the lines{requests.length ? ', price what they have asked for' : ''} and send it again.
            The query closes itself when they have a newer version — it does not need answering here.
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Whether the variations on this job are with the client, and the button that
 * puts them there.
 *
 * The same distinction the quote makes, one stage later: pricing is not
 * publishing. An extra steward typed at 4pm while somebody is still working
 * out whether it is chargeable is a working note, and it should not appear in
 * the client's portal as a change awaiting their approval.
 */
function VariationSendCard({ w }: { w: W.Wof }) {
  const toast = useToast();
  const vars = W.variationLines(w);
  if (!vars.length) return null;

  const unsent = W.unsentVariations(w);
  const withClient = W.clientVariations(w);
  const issued = W.latestIssued(w, 'variation');
  const block = W.variationSendBlock(w);

  const send = () => {
    const count = unsent.length;
    if (!W.sendVariations(w, ROLES.actingActor())) {
      toast(W.variationSendBlock(w) || 'The variations could not be sent.', { tone: 'critical' });
      return;
    }
    toast(
      `${countLabel(count, 'variation')} sent to ${clientById(w.clientId)?.name || 'the client'}. They can now accept or query ${count === 1 ? 'it' : 'them'}.`,
      { tone: 'healthy' },
    );
  };

  return (
    <div
      className="card p-3.5 mb-3"
      style={
        unsent.length
          ? { background: TONE_BG.atRisk, borderColor: TONE_LINE.atRisk }
          : { background: TONE_BG.healthy, borderColor: TONE_LINE.healthy }
      }
    >
      <div className="flex items-start gap-3">
        <span
          style={{ color: unsent.length ? TONE_HEX.atRisk : TONE_HEX.healthy, marginTop: 1 }}
        >
          <Icon name={unsent.length ? 'edit' : 'checkCircle'} decorative />
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold text-ink mb-1">
            {unsent.length
              ? `${countLabel(unsent.length, 'variation')} not sent — only EP Team can see ${unsent.length === 1 ? 'it' : 'them'}`
              : `All variations are with the client${issued?.issuedAt ? ` — sent ${fmtDate(issued.issuedAt)}` : ''}`}
          </div>
          <div className="text-[12.5px] text-ink-2 leading-relaxed">
            {unsent.length ? (
              <>
                {unsent.map((l) => l.description).join(', ')} —{' '}
                {money(unsent.reduce((s, l) => s + W.lineValue(l), 0), { pence: false })}. Add as many as
                you need; nothing reaches {clientById(w.clientId)?.name || 'the client'} until you send.
                {withClient.length
                  ? ` ${countLabel(withClient.length, 'variation')} already with them.`
                  : ''}
              </>
            ) : (
              <>
                {clientById(w.clientId)?.name || 'The client'} can accept or query each line. Anything you
                add from here is held until you send again.
              </>
            )}
          </div>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          {issued ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => DOC.openQuoteDocument(w, issued, { audience: 'ep' })}
            >
              <Icon name="download" decorative className="icon-sm" /> {issued.label}
            </button>
          ) : null}
          {unsent.length ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!!block || !!ROLES.denial('wof.quote')}
              title={block || ROLES.denial('wof.quote') || undefined}
              onClick={send}
            >
              <Icon name="mail" decorative className="icon-sm" /> Send to client
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------- quote status bar ---
   The one place this tab says where the quote stands and what happens next.
   It replaces three cards that each answered part of it (who can see this,
   amended since sent, signed and locked) and repeated each other's copy.

   State on the left as a solid pill, one supporting sentence, the figure the
   client is looking at, and on the right at most ONE primary action — the
   next step. Anything that needs more than a sentence (an approval, a client
   query, stale rates) gets its own card directly beneath, and the bar names
   it rather than repeating it. ------------------------------------------- */

type QuoteStatus = {
  tone: Tone;
  label: string;
  line: ReactNode;
};

function quoteStatus(w: W.Wof): QuoteStatus {
  const client = clientById(w.clientId)?.name || 'The client';
  const versions = W.issuedVersions(w);
  const last = versions[versions.length - 1];
  const priced = W.quoteLines(w).length > 0;
  const approval = W.quoteApprovalState(w);
  const drift = W.quoteDrift(w);
  const objection = W.openObjection(w);

  if (w.signoff)
    return {
      tone: 'healthy',
      label: `Signed${last ? ` ${last.label}` : ''}`,
      line: (
        <>
          {client} signed on {fmtDate(w.signoff.signedAt)}. The quote is locked — anything added now is a
          variation, invoiced on top.
        </>
      ),
    };
  if (objection)
    return {
      tone: 'atRisk',
      label: 'Queried by client',
      line: (
        <>
          {client} sent {objection.version.label} back — their points are below. Re-send to answer, changed or
          not.
        </>
      ),
    };
  if (priced && (approval === 'required' || approval === 'lapsed' || approval === 'refused' || approval === 'requested'))
    return {
      tone: approval === 'refused' ? 'critical' : approval === 'requested' ? 'info' : 'atRisk',
      label:
        approval === 'requested'
          ? 'Awaiting approval'
          : approval === 'lapsed'
            ? 'Approval lapsed'
            : approval === 'refused'
              ? 'Approval refused'
              : 'Needs approval',
      line: <>{client} cannot see {W.quoteSent(w) ? 'these changes' : 'this job'} until the figure is approved.</>,
    };
  if (drift)
    return {
      tone: 'atRisk',
      label: 'Unsent changes',
      line: (
        <>
          {client} is still looking at {last ? `${last.label}, ` : ''}
          {money(drift.sentValue, { pence: false })}
          {(() => {
            const what = [
              drift.added.length ? countLabel(drift.added.length, 'line') + ' added' : '',
              drift.removed ? countLabel(drift.removed, 'line') + ' removed' : '',
              drift.repriced ? 'repriced' : '',
            ].filter(Boolean);
            return what.length ? ` — ${what.join(', ')} since` : '';
          })()}
          . Send the new version so they sign what you are quoting.
        </>
      ),
    };
  if (W.quoteSent(w))
    return {
      tone: 'info',
      label: `Sent${last ? ` ${last.label}` : ''} · awaiting signature`,
      line: (
        <>
          {client} can see this job and sign it. Sent {fmtDate(w.quotedAt!)}.
        </>
      ),
    };
  return {
    tone: 'neutral',
    label: 'Draft',
    line: priced ? (
      <>Only EP Team can see this. {client} sees nothing — not even the job — until you send it.</>
    ) : (
      <>Only EP Team can see this job.</>
    ),
  };
}

function QuoteStatusBar({ w, onDialog }: { w: W.Wof; onDialog: (d: Dialog) => void }) {
  const toast = useToast();
  const status = quoteStatus(w);
  const locked = !!w.signoff;
  const sent = W.quoteSent(w);
  const priced = W.quoteLines(w).length > 0;
  const sendBlock = W.quoteSendBlock(w);
  const drift = W.quoteDrift(w);
  const objection = W.openObjection(w);
  const next = `v${W.issuedVersions(w).length + 1}`;
  const shown = locked || sent ? (w.quotedValue ?? W.quoteValue(w)) : W.quoteValue(w);

  const send = () => {
    const resend = sent;
    if (!W.sendQuote(w)) {
      toast(W.quoteSendBlock(w) || 'The quote could not be sent.', { tone: 'critical' });
      return;
    }
    toast(
      resend
        ? `Re-sent to the client — they now see ${money(W.quoteValue(w), { pence: false })}.`
        : `Sent to the client. ${clientById(w.clientId)?.name || 'They'} can now see this job.`,
      { tone: 'healthy' },
    );
  };
  const withdraw = () => {
    if (!W.unsendQuote(w)) return;
    toast('Quote withdrawn. This job is no longer visible to the client.', { tone: 'info' });
  };

  // ONE primary action — the next step — decided by the state, never two
  // filled buttons side by side.
  let actions: ReactNode = null;
  if (locked) {
    actions = null;
  } else if (objection || drift) {
    actions = (
      <>
        <button type="button" className="btn btn-secondary btn-sm" onClick={withdraw}>
          Withdraw
        </button>
        {/* Blocked (an approval is outstanding) → not the primary: the card
            beneath holds the real next step. */}
        <button
          type="button"
          className={`btn btn-sm ${sendBlock ? 'btn-secondary' : 'btn-primary'}`}
          disabled={!!sendBlock}
          title={sendBlock || undefined}
          onClick={send}
        >
          <Icon name="mail" decorative className="icon-sm" /> Send {next}
        </button>
      </>
    );
  } else if (sent) {
    actions = (
      <>
        <button type="button" className="btn btn-secondary btn-sm" onClick={withdraw}>
          Withdraw
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => onDialog({ kind: 'sign' })}>
          <Icon name="edit" decorative className="icon-sm" /> Record client signature
        </button>
      </>
    );
  } else {
    // A draft. Primary only once there is something to send that may be sent;
    // on an empty quote the next step is Add deployment, below.
    const ready = priced && !sendBlock;
    actions = (
      <button
        type="button"
        className={`btn btn-sm ${ready ? 'btn-primary' : 'btn-secondary'}`}
        disabled={!ready}
        title={sendBlock || undefined}
        onClick={send}
      >
        <Icon name="mail" decorative className="icon-sm" /> Send to client
      </button>
    );
  }

  return (
    <StatusBar
      label={status.label}
      tone={status.tone}
      line={status.line}
      figures={
        priced
          ? [
              {
                label: locked ? 'Signed for' : sent && !drift ? 'Client sees' : 'Quote total',
                value: money(shown, { pence: false }),
              },
            ]
          : []
      }
      actions={actions}
    />
  );
}

function QuoteTab({ w, onDialog }: { w: W.Wof; onDialog: (d: Dialog) => void }) {
  const navigate = useNavigate();
  // Patterned lines are shown by `DeploymentTable`, grouped as the client's own
  // sheet groups them. Everything else lands here in one list: kit, services
  // and anything quoted before deployments shipped. Kit is bought across the
  // whole event even when it was ordered for a particular car park, so it is
  // listed once here with the place as a caption, rather than banded inside
  // that car park's block where the same radios read as four separate orders.
  /* Lines with no shift pattern. Kit and services belong in the flat list;
     STAFF here are old-style lines (a bare quantity of hours, no place or
     days) and get their own block, so a steward never reads as "across the
     whole event" next to the radios. */
  const flatQuote = W.quoteLines(w).filter(W.isFlatLine);
  const flatVars = W.variationLines(w).filter(W.isFlatLine);
  const quote = flatQuote.filter((l) => l.kind !== 'staff');
  const vars = flatVars.filter((l) => l.kind !== 'staff');
  const looseQuote = flatQuote.filter((l) => l.kind === 'staff');
  const looseVars = flatVars.filter((l) => l.kind === 'staff');
  // Every staff line on each side — deployed and loose — for the section heads.
  const quoteStaff = W.quoteLines(w).filter((l) => l.kind === 'staff');
  const varStaff = W.variationLines(w).filter((l) => l.kind === 'staff');
  const deployed = W.deployments(w).length;
  const stale = w.lines.filter(W.lineIsStale);
  const locked = !!w.signoff;
  const dep = W.deposit(w);

  const client = clientById(w.clientId)?.name || 'the client';
  const hasVars = flatVars.length > 0 || W.deployments(w, 'variation').length > 0;
  const priced = W.quoteLines(w).length > 0 || hasVars;
  const contract = W.contractValue(w);
  const credit = W.depositCredit(w);

  return (
    <>
      {/* WHERE IT STANDS ------------------------------------------------
          One status bar — state, one sentence, the figure, the next step —
          then a card only for what needs more than a sentence. */}
      <QuoteStatusBar w={w} onDialog={onDialog} />
      <ObjectionCard w={w} onDialog={onDialog} />
      {!locked ? <ApprovalCard w={w} onDialog={onDialog} /> : null}

      {stale.length ? (
        <div className="card p-3.5 mb-4" style={{ background: TONE_BG.atRisk, borderColor: TONE_LINE.atRisk }}>
          <div className="flex items-start gap-2.5">
            <span style={{ color: TONE_HEX.atRisk, marginTop: 1 }}>
              <Icon name="alert" decorative />
            </span>
            <div className="flex-1">
              <p className="text-[13px] text-ink-2 leading-relaxed">
                {stale.length} line{stale.length > 1 ? 's were' : ' was'} priced on a rate that has since been
                superseded in the table of charges. They are deliberately{' '}
                <strong className="text-ink">held at the rate agreed with the client</strong> — a rate change
                never rewrites an existing job. Re-price a line only if you have agreed it, and it will be
                recorded in the history.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <WageFrameworkRow w={w} />
      <RateCardRow w={w} />

      <Section
        title="Quote"
        right={
          locked ? undefined : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onDialog({ kind: 'addLine', source: 'quote' })}
              >
                <Icon name="plus" decorative className="icon-sm" /> Add line
              </button>
              {/* Staff are sold by the deployment, not the line: a place, the
                  windows worked there, and a headcount per day. Primary of the
                  two because on a festival it is most of the quote. */}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => navigate(`/wofs/${w.id}/deployments/new`)}
              >
                <Icon name="users" decorative className="icon-sm" /> Add deployment
              </button>
              {/* Offered only where there is something to copy. A button that
                  opens a dialog saying "nothing to copy" is a button that
                  wasted the click. */}
              {W.cloneSources(w).length ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onDialog({ kind: 'cloneDeployments' })}
                  title="Copy the areas, places, patterns and headcounts from an earlier job for this client"
                >
                  <Icon name="copy" decorative className="icon-sm" /> Start from last year
                </button>
              ) : null}
            </div>
          )
        }
      />
      {quoteStaff.length ? (
        <QuoteGroupHead
          kind="staff"
          count={countLabel(new Set(quoteStaff.map((l) => l.chargeId)).size, 'role')}
          meta={`${countLabel(quoteStaff.reduce((n, l) => n + l.qty * l.units, 0), 'hour')} sold`}
          total={sumValue(quoteStaff)}
          first
        />
      ) : null}
      <DeploymentTable w={w} source="quote" onDialog={onDialog} />
      <LooseStaff w={w} lines={looseQuote} movable={!locked} onDialog={onDialog} />
      {quoteStaff.length || quote.length ? (
        <QuoteGroupHead
          kind="kit"
          count={countLabel(W.groupSameLines(quote).length, 'item')}
          meta="hired across the whole event"
          total={sumValue(quote)}
          first={!quoteStaff.length}
        />
      ) : null}
      <LineTable
        w={w}
        lines={quote}
        locked={locked}
        emptyMsg={
          deployed
            ? 'No other lines. Kit, services and anything a deployment cannot describe lands here.'
            : 'No lines priced yet. Add a deployment for staff, or a line from the table of charges.'
        }
        onDialog={onDialog}
      />

      {/* VARIATIONS -----------------------------------------------------
          Only possible after a signature, so before one the section is a
          single muted line rather than a heading and an empty card. */}
      {locked || hasVars ? (
        <>
          <Section
            title={`Variations${flatVars.length ? ` (${flatVars.length})` : ''}`}
            right={
              locked ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onDialog({ kind: 'addLine', source: 'variation' })}
                  >
                    <Icon name="plus" decorative className="icon-sm" /> Add variation
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => navigate(`/wofs/${w.id}/deployments/new`)}
                  >
                    <Icon name="users" decorative className="icon-sm" /> Add deployment
                  </button>
                </div>
              ) : undefined
            }
          />
          {hasVars ? (
            <>
              <VariationSendCard w={w} />
              {varStaff.length ? (
                <QuoteGroupHead
                  kind="staff"
                  count={countLabel(new Set(varStaff.map((l) => l.chargeId)).size, 'role')}
                  meta={`${countLabel(varStaff.reduce((n, l) => n + l.qty * l.units, 0), 'hour')} added`}
                  total={sumValue(varStaff)}
                  first
                />
              ) : null}
              <DeploymentTable w={w} source="variation" onDialog={onDialog} />
              <LooseStaff w={w} lines={looseVars} movable onDialog={onDialog} />
              {vars.length ? (
                <QuoteGroupHead
                  kind="kit"
                  count={countLabel(vars.length, 'item')}
                  meta="hired across the whole event"
                  total={sumValue(vars)}
                  first={!varStaff.length}
                />
              ) : null}
              {vars.length ? (
                <LineTable
                  w={w}
                  lines={vars}
                  locked={false}
                  emptyMsg=""
                  onDialog={onDialog}
                />
              ) : null}
            </>
          ) : (
            <div className="card p-4">
              <p className="text-[13px] text-ink-3 leading-relaxed">
                No variations yet. Extra kit, extra staff or a late request on site is added here and invoiced
                with the job.
              </p>
            </div>
          )}
        </>
      ) : (
        <p className="text-[12.5px] text-ink-3 mt-6 flex items-center gap-1.5">
          <Icon name="info" decorative className="icon-sm" />
          Variations open once {client} signs the quote — anything added after that is priced here and
          invoiced on top.
        </p>
      )}

      {/* TOTALS ---------------------------------------------------------
          What the client pays on the left; what it costs EP Team, which the
          client never sees, set apart on the right. Hidden until there is
          something to add up — a column of £0s is not information. */}
      {priced ? (
        <div className="card p-4 mt-6">
          <div className="flex flex-wrap items-stretch justify-between gap-6">
            <div className="space-y-1.5 min-w-[260px] flex-1 max-w-[380px]">
              <TotalRow label="Quote" value={W.quoteValue(w)} />
              {quoteStaff.length && quote.length ? (
                <div className="text-[11.5px] text-ink-3 tabular-nums -mt-1">
                  Staff {money(sumValue(quoteStaff), { pence: false })} · Kit &amp; services{' '}
                  {money(sumValue(quote), { pence: false })}
                </div>
              ) : null}
              {hasVars ? <TotalRow label="Variations" value={W.variationValue(w)} /> : null}
              <div className="h-px bg-surface-line my-1" />
              <TotalRow label="Contract value" value={contract} bold />
              {credit.amount > 0 ? <TotalRow label={`Less deposit (${dep.pct}%)`} value={-credit.amount} /> : null}
              {credit.amount > 0 ? <TotalRow label="Balance on invoice" value={W.finalBalance(w)} bold /> : null}
            </div>
            <div className="well p-3 min-w-[260px] space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-1">
                Internal — not shown to client
              </div>
              <TotalRow label="Cost of sale" value={W.actualCost(w)} />
              {contract > 0 ? (
                <>
                  <TotalRow label="Margin" value={W.margin(w)} tone={marginTone(W.marginPct(w))} bold />
                  <div className="text-[11.5px] text-ink-3 text-right">{W.marginPct(w)}% of contract value</div>
                </>
              ) : (
                <div className="flex items-baseline justify-between gap-8">
                  <span className="text-[12.5px] text-ink font-semibold">Margin</span>
                  <span className="text-[15px] font-bold text-ink-3">—</span>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}


/* ------------------------------------------------- staff not on the grid ---
   Staff priced the old way: a role, a quantity and a number of hours, with no
   place, shift or days. They bill correctly but cannot be staffed, rostered
   or shown on the grid, so they are set apart and each one offers the way
   out: "Move to a deployment" opens the builder with the role ticked and
   removes this line once the deployment is added.

   On a signed quote the line is part of what the client agreed, so it is not
   moved from here; a change goes through a variation. --------------------- */
function LooseStaff({
  w, lines, movable, onDialog,
}: {
  w: W.Wof;
  lines: W.LineItem[];
  movable: boolean;
  onDialog: (d: Dialog) => void;
}) {
  const navigate = useNavigate();
  if (!lines.length) return null;
  const total = lines.reduce((n, l) => n + W.lineValue(l), 0);
  const moveTo = (ls: W.LineItem[]) =>
    navigate(`/wofs/${w.id}/deployments/new?replace=${ls.map((l) => encodeURIComponent(l.id)).join(',')}`);
  return (
    <div className="card mb-4 overflow-hidden" style={{ borderColor: TONE_LINE.atRisk }}>
      <div className="px-4 py-3 flex items-start gap-2.5 border-b" style={{ background: TONE_BG.atRisk, borderColor: 'var(--surface-line)' }}>
        <span className="mt-0.5" style={{ color: TONE_HEX.atRisk }}>
          <Icon name="alert" decorative className="icon-sm" />
        </span>
        <div className="flex-1 min-w-0">
          <h3 className="text-[13.5px] font-semibold text-ink">
            Staff not on a deployment{' '}
            <span className="font-normal text-ink-3">· {countLabel(lines.length, 'line')} · {money(total, { pence: false })}</span>
          </h3>
          <p className="text-[12.5px] text-ink-2 leading-relaxed mt-0.5">
            Priced as a number of hours with no place, shift or days, so they cannot be staffed, rostered or
            shown on the grid above.{' '}
            {movable
              ? lines.length > 1
                ? 'Roles that work the same place and window belong in one deployment; move a single line from its menu.'
                : 'Move it into a deployment.'
              : 'This quote is signed, so they stay as agreed; any change goes through a variation.'}
          </p>
        </div>
        {/* ONE way to fix the block. A deployment is a place and a window
            with several roles, so the common move takes every line at once. */}
        {movable ? (
          <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => moveTo(lines)}>
            <Icon name="users" decorative className="icon-sm" />{' '}
            {lines.length > 1 ? 'Move all into a deployment' : 'Move into a deployment'}
          </button>
        ) : null}
      </div>
      <table className="w-full text-[13px]" style={{ borderCollapse: 'collapse' }}>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id} style={{ borderTop: '1px solid var(--surface-line-soft)' }}>
              <td className="px-4 py-2.5">
                <div className="text-ink">{l.description}</div>
                <div className="text-[11.5px] text-ink-3">{chargeById(l.chargeId)?.name || l.chargeId}</div>
              </td>
              <td className="px-4 py-2.5 text-right tabular-nums text-ink-2 whitespace-nowrap">
                {l.qty} × {l.units} hours
              </td>
              <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-ink whitespace-nowrap">
                {money(W.lineValue(l), { pence: false })}
              </td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap" style={{ width: 1 }}>
                {movable ? (
                  <MenuButton
                    label={`Actions for ${l.description}`}
                    items={[
                      ...(lines.length > 1
                        ? [
                            { label: 'Move just this line to a deployment', icon: 'users', onSelect: () => moveTo([l]) },
                            '-' as const,
                          ]
                        : []),
                      {
                        label: 'Remove line',
                        icon: 'trash',
                        danger: true,
                        onSelect: () => onDialog({ kind: 'removeLine', line: l }),
                      },
                    ]}
                  />
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------------------------------------- deployments ---
   The quote's staff lines, grouped the way the client's own spreadsheet is:
   area, then place, then window. Days across, counts in the cells, and the
   sold totals on the right.

   Deliberately a different table from `LineTable`. A deployment is a
   two-dimensional fact - roles against windows, over days - and flattening it
   back into one row per line is what made the spreadsheet unreadable in the
   first place.                                                          --- */

export function DeploymentTable({
  w,
  source,
  onDialog,
}: {
  w: W.Wof;
  source: W.LineSource;
  onDialog: (d: Dialog) => void;
}) {
  // Kit is listed below, across the whole event, so a place that has kit and
  // nobody rostered to it has nothing to draw here. Filtered rather than
  // rendered empty: a band with a heading, no rows and a subtotal of nothing
  // is a place the reader goes looking for people at.
  const groups = W.deployments(w, source).filter((g) => g.columns.length);
  const locked = !!w.signoff && source === 'quote';
  if (!groups.length) return null;

  const days = gridDays(w);
  const dayNos = days.map((d) => d.no);
  const byArea: { area: string; groups: W.DeploymentView[] }[] = [];
  groups.forEach((g) => {
    const bucket = byArea.find((b) => b.area === g.area);
    if (bucket) bucket.groups.push(g);
    else byArea.push({ area: g.area, groups: [g] });
  });
  const pin = (i: number) => tailCell(QUOTE_TAIL, i);

  return (
    <div className="card mb-4">
      <DayGridFrame days={days.length} tail={QUOTE_TAIL}>
      <table className="text-[12.5px]">
        <DayGridCols days={days} tail={QUOTE_TAIL} />
        <DayGridHead
          days={days}
          tail={QUOTE_TAIL}
          tailLabels={['Shifts', 'Hours', 'Value', null]}
          titleFor={(d) =>
            d.date
              ? `${d.date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} - ${d.kind}`
              : `Day ${d.no}`
          }
        />
        <tbody>
          {byArea.map((bucket) => (
            <Fragment key={bucket.area}>
              <tr>
                <td
                  colSpan={dayNos.length + 5}
                  className="px-3 py-1.5 text-[9.5px] uppercase tracking-[0.14em] font-semibold"
                  style={{ background: 'var(--surface-high)', color: 'var(--ink-2)' }}
                >
                  <span className="dg-pin">{bucket.area}</span>
                </td>
              </tr>
              {bucket.groups.map((g) => (
                <Fragment key={g.key}>
                  {g.columns.map((col) => (
                    <Fragment key={col.pattern.id}>
                      <tr className="dg-window">
                        <td
                          className="dg-role px-3 py-1"
                          title={`${g.placeName}${
                            col.window ? ` · ${col.window.start}-${col.window.end}` : ' · no window'
                          }`}
                        >
                          <div className="text-[11.5px] text-ink font-medium truncate">{g.placeName}</div>
                          <div className="text-[10px] text-ink-3 tabular-nums truncate">
                            {col.window
                              ? `${col.window.start}-${col.window.end} · ${W.patternHours(col.window)}h`
                              : 'no window'}
                            {col.window && col.window.end <= col.window.start ? (
                              <Pill label="Nights" tone="info" hint="This window closes the following morning" />
                            ) : null}
                          </div>
                        </td>
                        {days.map((day) => (
                          <DayToggle
                            key={day.no}
                            w={w}
                            pattern={col.pattern}
                            day={day}
                            place={g.placeName}
                            windowName={col.window?.name || 'window'}
                            editable={!locked}
                          />
                        ))}
                        {/* The totals belong to the role rows under this one,
                            so the four columns are empty here - but still
                            pinned, or the day cells scroll out over them. */}
                        {QUOTE_TAIL.map((_x, i) => (
                          <td key={i} className={pin(i).className} style={pin(i).style} />
                        ))}
                      </tr>
                      {col.lines.map((l) => (
                        <tr key={l.id} className="dg-line">
                          <td className="dg-role pl-6 pr-3 py-1.5 text-ink truncate" title={l.description}>
                            {l.description}
                          </td>
                          {days.map((day) => (
                            <HeadcountCell key={day.no} w={w} line={l} day={day} editable={!locked} />
                          ))}
                          <td
                            className={`${pin(0).className} px-3 py-1.5 text-right tabular-nums text-ink-2`}
                            style={pin(0).style}
                          >
                            {W.lineShifts(w, l)}
                          </td>
                          <td
                            className={`${pin(1).className} px-3 py-1.5 text-right tabular-nums text-ink-2`}
                            style={pin(1).style}
                          >
                            {W.lineHours(w, l)}
                          </td>
                          <td
                            className={`${pin(2).className} px-3 py-1.5 text-right tabular-nums text-ink font-semibold`}
                            style={pin(2).style}
                          >
                            {money(W.lineValue(l), { pence: false })}
                          </td>
                          <td className={`${pin(3).className} px-2 py-1.5 text-right`} style={pin(3).style}>
                            {!locked ? (
                              <button
                                type="button"
                                className="icon-btn"
                                aria-label={`Remove ${l.description}`}
                                onClick={() => onDialog({ kind: 'removeLine', line: l })}
                              >
                                <Icon name="trash" decorative className="icon-sm" />
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                  <tr className="dg-sum">
                    <td
                      colSpan={dayNos.length + 1}
                      className="px-3 py-1.5 text-right text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold"
                    >
                      <span className="dg-pin-r">{g.placeName}</span>
                    </td>
                    <td
                      className={`${pin(0).className} px-3 py-1.5 text-right tabular-nums font-semibold text-ink`}
                      style={pin(0).style}
                    >
                      {g.shifts}
                    </td>
                    <td
                      className={`${pin(1).className} px-3 py-1.5 text-right tabular-nums font-semibold text-ink`}
                      style={pin(1).style}
                    >
                      {g.hours}
                    </td>
                    <td
                      className={`${pin(2).className} px-3 py-1.5 text-right tabular-nums font-semibold text-ink`}
                      style={pin(2).style}
                      title={
                        g.itemValue
                          ? `Staff at ${g.placeName}. The kit ordered for it is listed once below, across the whole event.`
                          : undefined
                      }
                    >
                      {money(g.staffValue, { pence: false })}
                    </td>
                    <td className={`${pin(3).className} px-2 py-1.5 text-right whitespace-nowrap`} style={pin(3).style}>
                      {!locked ? (
                        <button
                          type="button"
                          className="icon-btn mr-1"
                          aria-label={`Edit the deployment at ${g.placeName}`}
                          title="Edit this deployment: add patterns, roles or kit, or change headcounts"
                          onClick={() => onDialog({ kind: 'editDeployment', deploymentKey: g.key })}
                        >
                          <Icon name="edit" decorative className="icon-sm" />
                        </button>
                      ) : null}
                      {!locked ? (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Copy ${g.placeName} to other places`}
                          title="Copy this deployment to other places"
                          onClick={() => onDialog({ kind: 'copyDeployment', deploymentKey: g.key })}
                        >
                          <Icon name="copy" decorative className="icon-sm" />
                        </button>
                      ) : null}
                      {!locked ? (
                        <button
                          type="button"
                          className="icon-btn ml-1"
                          aria-label={`Remove the deployment at ${g.placeName}`}
                          title="Remove this deployment, with its kit and services"
                          onClick={() => onDialog({ kind: 'removeDeployment', deploymentKey: g.key, source })}
                        >
                          <Icon name="trash" decorative className="icon-sm" />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                </Fragment>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      </DayGridFrame>
      <div
        className="px-3 py-2 flex items-center gap-4 flex-wrap"
        style={{ borderTop: '1px solid var(--surface-line)' }}
      >
        <p className="text-[11.5px] text-ink-3">
          {countLabel(groups.reduce((n, g) => n + g.lines.length, 0), 'deployed line')} ·{' '}
          {countLabel(groups.reduce((n, g) => n + g.shifts, 0), 'shift')} ·{' '}
          {countLabel(groups.reduce((n, g) => n + g.hours, 0), 'hour')} sold
        </p>
        <p className="text-[11.5px] text-ink-3 flex items-center gap-3 flex-wrap">
          {(
            [
              ['build', 'Build'],
              ['event', 'Event'],
              ['break', 'Break'],
            ] as const
          )
            .filter(([k]) => dayNos.some((d) => W.dayKind(w, d) === k))
            .map(([k, label]) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="inline-block rounded-[3px]"
                  style={{ width: 12, height: 12, background: phaseBg(k) }}
                />
                {label}
              </span>
            ))}
          <span>· means no staff that day.</span>
        </p>
        {!locked ? (
          <p className="text-[11.5px] text-ink-3">
            Click a day on a place row to put that window on or off it; type over a headcount to change it.
          </p>
        ) : null}
      </div>
    </div>
  );
}


/**
 * The columns right of the days in the operator's grid, in pixels: shifts,
 * hours, value, and the row's buttons. Fixed, so the day columns can be given
 * exactly what is left - see `DayGridFrame`.
 */
const QUOTE_TAIL = [64, 68, 92, 104];

/**
 * One day of one shift window: on the job, or not.
 *
 * It used to be a 9px square in a strip beside the place name, floating free
 * of the columns it governs. Two things were wrong with that. Nobody could
 * tell it was a control - it read as a legend, which is what it looked like -
 * and on a long job the fourteenth square of thirty-one had no relationship to
 * the fourteenth column below it, so the one thing the strip is for, seeing
 * which days a window runs, needed counting.
 *
 * So it sits in the day column now, directly above the headcounts it decides,
 * and fills it: the whole cell is the hit area. An unworked day is drawn as an
 * empty slot rather than left blank, because blank reads as nothing to do
 * here, and a dashed outline reads as somewhere a mark could go.
 */
function DayToggle({
  w,
  pattern,
  day,
  place,
  windowName,
  editable,
}: {
  w: W.Wof;
  pattern: W.LinePattern;
  day: GridDay;
  place: string;
  windowName: string;
  editable: boolean;
}) {
  const on = pattern.days.includes(day.no);
  const colour =
    day.kind === 'build' ? TONE_HEX.atRisk : day.kind === 'break' ? 'var(--ink-3)' : 'var(--accent)';
  const mark = (
    <span className="dg-mark" data-on={on || undefined} style={on ? { background: colour } : undefined} />
  );
  const cell = `dg-slot px-0 py-1${dayRule(day)}`;

  // A signed quote still has to SHOW which days the window runs - it is how
  // the grid reads - so the marks stay and only the buttons go.
  if (!editable) {
    return (
      <td className={cell} style={{ background: phaseBg(day.kind) }} title={dayName(day)}>
        {mark}
      </td>
    );
  }

  return (
    <td className={cell} style={{ background: phaseBg(day.kind) }}>
      <button
        type="button"
        className="dg-toggle"
        aria-pressed={on}
        aria-label={`${dayName(day)} at ${place}, ${windowName}`}
        title={`${dayName(day)} - ${day.kind}. Click to ${on ? 'take this window off' : 'put this window on'}.`}
        onClick={() =>
          W.setPatternDays(
            w,
            pattern.id,
            on ? pattern.days.filter((x) => x !== day.no) : [...pattern.days, day.no],
            ROLES.actingActor(),
          )
        }
      >
        {mark}
      </button>
    </td>
  );
}

/**
 * One editable headcount in the quote grid.
 *
 * Committed on blur or Enter, never on keystroke: each commit writes a history
 * entry and a quote version, and versioning every digit of "12" would bury the
 * one that mattered. Escape puts the old number back.
 */
function HeadcountCell({
  w,
  line,
  day: gridDay,
  editable,
}: {
  w: W.Wof;
  line: W.LineItem;
  day: GridDay;
  editable: boolean;
}) {
  const day = gridDay.no;
  const pat = W.linePattern(w, line);
  const covered = !!pat && pat.days.includes(day);
  const n = covered ? W.headcountOn(w, line, day) : 0;
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const shade = phaseBg(gridDay.kind);
  const rule = dayRule(gridDay);

  if (!covered || !editable) {
    return (
      <td
        className={`px-0 py-1.5 text-center tabular-nums${rule}`}
        style={{
          color: n ? 'var(--ink)' : 'var(--ink-3)',
          fontWeight: n ? 600 : 400,
          background: shade,
        }}
      >
        {covered && n ? n : '·'}
      </td>
    );
  }

  // Escape blurs the field, and a blur commits — so cancelling has to be
  // recorded somewhere `commit` can still see it. `setDraft(null)` cannot be:
  // the blur handler runs from inside the keydown, with the closure of the
  // render that is still on screen, and reads the draft it was about to throw
  // away. A ref is the same tick. Without this, Escape SAVED.
  const commit = () => {
    const typed = cancelled.current ? null : draft;
    cancelled.current = false;
    setDraft(null);
    if (typed !== null && typed !== String(n)) {
      W.setHeadcount(w, line.id, day, Number(typed) || 0, ROLES.actingActor());
    }
  };

  return (
    <td className={`px-0.5 py-1 text-center${rule}`} style={{ background: shade }}>
      <input
        type="text"
        inputMode="numeric"
        aria-label={`${line.description}, day ${day}`}
        title={dayName(gridDay)}
        className="tabular-nums text-center block mx-auto"
        style={{
          // As wide as the column lets it be: a month-long job closes the
          // columns up, and a fixed 30px field would hold them open.
          width: '100%',
          maxWidth: 40,
          padding: '2px 0',
          border: '1px solid transparent',
          borderRadius: 5,
          background: 'transparent',
          color: n ? 'var(--ink)' : 'var(--ink-3)',
          fontWeight: n ? 600 : 400,
          fontSize: 12.5,
        }}
        value={draft ?? (n || '')}
        placeholder="·"
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === 'Escape') {
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
      />
    </td>
  );
}

/**
 * The quantity on a kit or services line, editable where it is read.
 *
 * The staff grid has had an editable cell since the day it shipped and the
 * things standing next to the people did not: forty barriers became
 * thirty-eight by deleting the line and adding it again, losing the hire
 * window, the sub-hire flag and the place along with it. Same commit rules as
 * `HeadcountCell` - blur or Enter, never a keystroke, Escape puts the old
 * number back - because every commit writes a history entry and a note for the
 * next document, and versioning each digit of "100" would bury the one that
 * mattered.
 *
 * The shelf is checked on the way in, the way the add-line dialog checks it:
 * past Order a quantity the yard cannot cover is REFUSED, before Order it is
 * quoted with the same sentence and a warning. An edit was the third road into
 * that arithmetic and the only one that never met it - a signed job is already
 * past the Order gate, so typing 1,000 cones against 900 on the shelf reached
 * the client's signature with nothing said.
 */
function QtyField({ w, line, editable }: { w: W.Wof; line: W.LineItem; editable: boolean }) {
  const toast = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  // See `HeadcountCell`: Escape blurs, and a blur commits.
  const cancelled = useRef(false);

  if (!editable) return <span className="tabular-nums">{line.qty.toLocaleString()}</span>;

  const commit = () => {
    const typed = cancelled.current ? null : draft;
    cancelled.current = false;
    setDraft(null);
    if (typed === null || typed === '' || Number(typed) === line.qty) return;
    const next = Number(typed);

    // Nought is a line that is not there. Offered as a removal rather than
    // done silently: the line carries a window, a place and possibly a
    // sub-hire arrangement, and none of that comes back.
    if (!(next > 0)) {
      toast('A quantity of nought is a line that is not there — remove it instead.', {
        tone: 'critical',
      });
      return;
    }

    const short = HOP.qtyShortfall(w, line, next);
    const committed = W.atLeast(w, 'order') && !W.isTerminal(w.stage) && w.active;
    if (short && committed) {
      toast(
        `Not enough ${short.name} in stock — ${HOP.describeShortfall(short, { name: false })} ` +
          'This job is already ordered, so this is a promise rather than a price. ' +
          'Reduce it, narrow the hire window, or mark it sub-hire.',
        { tone: 'critical' },
      );
      return;
    }

    if (!W.setQty(w, line.id, next, ROLES.actingActor())) return;
    if (short) {
      toast(
        `Quoted at ${next}, but the yard is short — ${HOP.describeShortfall(short, { name: false })} ` +
          'The shelf is checked again when the job goes to Order.',
        { tone: 'atRisk' },
      );
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label={`Quantity of ${line.description}`}
      className="tabular-nums text-right"
      style={{
        width: 52,
        padding: '2px 4px',
        border: '1px solid var(--surface-line)',
        borderRadius: 5,
        background: 'var(--well)',
        color: 'var(--ink)',
        fontWeight: 600,
        fontSize: 12.5,
      }}
      value={draft ?? String(line.qty)}
      onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === 'Escape') {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/* ---------------------------------------------------------------------------
   The quote reads as two halves — the people and the things — so each gets a
   head that says which it is, how much of it there is, and what it comes to.
   The grid and the list under it were otherwise two tables of numbers with
   nothing to tell the reader where one kind of charge stopped and the other
   began.
   ------------------------------------------------------------------------- */
const sumValue = (ls: W.LineItem[]): number => round2(ls.reduce((s, l) => s + W.lineValue(l), 0));

const GROUP_HEAD = {
  staff: { title: 'Staff', icon: 'users', tone: 'info' },
  kit: { title: 'Kit & services', icon: 'inbox', tone: 'neutral' },
} as const;

function QuoteGroupHead({
  kind,
  count,
  meta,
  total,
  first,
}: {
  kind: keyof typeof GROUP_HEAD;
  count: string;
  meta: string;
  total: number;
  first?: boolean;
}) {
  const g = GROUP_HEAD[kind];
  return (
    <div
      className={`flex items-center gap-3 mb-2.5 ${first ? 'mt-1' : 'mt-7'}`}
      data-quote-group={kind}
    >
      <span
        aria-hidden
        className="inline-flex items-center justify-center rounded-lg shrink-0"
        style={{ width: 30, height: 30, background: TONE_BG[g.tone], color: TONE_HEX[g.tone] }}
      >
        <Icon name={g.icon} decorative className="icon-sm" />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-[14px] font-semibold text-ink leading-tight">{g.title}</h3>
        <p className="text-[12px] text-ink-3 leading-tight mt-0.5">
          {count} · {meta}
        </p>
      </div>
      <div className="text-right shrink-0">
        <div className="text-[10px] uppercase tracking-wider text-ink-3 font-semibold">{g.title} total</div>
        <div className="text-[15px] font-bold text-ink tabular-nums">{money(total, { pence: false })}</div>
      </div>
    </div>
  );
}

export function LineTable({
  w,
  lines,
  emptyMsg,
  locked,
  caption,
  onDialog,
}: {
  w: W.Wof;
  lines: W.LineItem[];
  emptyMsg: string;
  /** Signed quote lines are read-only; a variation never is. */
  locked: boolean;
  /**
   * A heading over the table, for when it sits under the deployment grid and
   * the reader needs telling that this half is not per-place.
   */
  caption?: string;
  onDialog: (d: Dialog) => void;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const quoteDenial = ROLES.denial('wof.quote');
  const lockHint = locked ? 'Signed quote lines are locked — add a variation instead' : quoteDenial || '';

  const head = caption ? (
    <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-2 mt-4">{caption}</div>
  ) : null;

  if (!lines.length) {
    return (
      <>
        {head}
        <div className="card p-4">
          <p className="text-[13px] text-ink-3">{emptyMsg}</p>
        </div>
      </>
    );
  }

  /* Identical lines are one row with their quantities added up. The first
     stands for the rest; `all` is every line the row is. */
  const rows = W.groupSameLines(lines);
  const all = (l: W.LineItem) => rows.find((g) => g[0].id === l.id) || [l];
  const merged = (l: W.LineItem) => all(l).length > 1;
  const mergedHint = 'Combine these identical lines into one first';

  const columns: Column<W.LineItem>[] = [
    {
      key: 'kind', label: '', nowrap: true,
      cell: (l) => (
        <span className="text-ink-3 tip" tabIndex={0} data-tip={l.kind}>
          <Icon name={l.kind === 'staff' ? 'users' : l.kind === 'kit' ? 'inbox' : 'settings'} decorative />
        </span>
      ),
    },
    {
      key: 'description', label: 'Line',
      cell: (l) => (
        <>
          <div className="text-[13.5px] text-ink">{l.description}</div>
          {/* Ordered because of a particular car park, but bought across the
              whole event - so the place is a caption here, not a band up in
              the grid. See `W.placementLabel`. */}
          {W.placementLabel(w, l) ? (
            <div className="text-[11.5px] text-ink-2">for {W.placementLabel(w, l)}</div>
          ) : null}
          <div className="text-[11.5px] text-ink-3">
            {chargeById(l.chargeId)?.code || ''} · rate card {l.snap ? fmtDate(l.snap.rateVersion) : '—'}
            {W.lineIsStale(l) ? (
              <>
                {' · '}
                <span style={{ color: TONE_HEX.atRisk }}>superseded</span>
              </>
            ) : null}
            {l.duringEvent ? (
              <>
                {' · '}
                <span style={{ color: TONE_HEX.atRisk }}>added during the event</span>
              </>
            ) : null}
            {/* Kit is out for the whole job unless somebody narrowed it, and
                the narrowed case is the one worth saying out loud — it is what
                the stock register is reading. */}
            {l.kind === 'kit' && l.hire ? (
              <>
                {' · '}
                <span className="text-ink-2">
                  on hire days {W.hireWindow(w, l).from}–{W.hireWindow(w, l).to}
                </span>
              </>
            ) : null}
            {l.subHire ? (
              <>
                {' · '}
                <span className="text-ink-2">sub-hire</span>
              </>
            ) : null}
          </div>
          {l.note ? <div className="text-[11.5px] text-ink-2 mt-0.5 italic">{l.note}</div> : null}
          {merged(l) ? (
            <div className="text-[11.5px] text-ink-2 mt-0.5">Added {all(l).length} times, shown as one row</div>
          ) : null}
          {/* Not enough of it on the shelf. A FLAG, not a block: quoting is
              speculative and a warehouse constraint that stopped an operator
              pricing a job is how people go back to the spreadsheet. The
              refusal comes at Order, in `gate()`. */}
          {(() => {
            const sf = HOP.lineShortfall(w, l);
            return sf ? (
              <div className="mt-1">
                <Pill
                  label={`${sf.short} short`}
                  tone="atRisk"
                  hint={HOP.describeShortfall(sf, { name: false })}
                />
              </div>
            ) : null;
          })()}
          {/* A variation is extra money on a signed job, so where the client
              has got to with it belongs on the operator's line too. */}
          {l.source === 'variation' ? (
            <div className="mt-1">
              {!W.variationSent(w, l) ? (
                <Pill
                  label="Not sent"
                  tone="neutral"
                  hint="Priced but not yet sent — the client cannot see this line"
                />
              ) : l.clientApproval === 'accepted' ? (
                <Pill label="Client approved" tone="healthy" hint="Approved in the client portal" />
              ) : l.clientApproval === 'queried' ? (
                <Pill
                  label="Client queried"
                  tone="atRisk"
                  hint={l.clientNote || 'The client has questioned this line'}
                />
              ) : (
                <Pill label="With the client" tone="info" hint="Sent for approval, no answer yet" />
              )}
              {l.clientNote ? (
                <div className="text-[11.5px] text-ink-2 mt-0.5 italic">“{l.clientNote}”</div>
              ) : null}
            </div>
          ) : null}
        </>
      ),
    },
    {
      // Editable for kit and services, read-only for staff: a staffed line's
      // qty is its shift count, derived from the grid, and typing over it
      // would last until the next re-cut. See `W.setQty`.
      key: 'qty', label: 'Qty', align: 'right', nowrap: true,
      cell: (l) =>
        merged(l) ? (
          <span className="tabular-nums">{all(l).reduce((n, x) => n + x.qty, 0).toLocaleString()}</span>
        ) : (
          <QtyField w={w} line={l} editable={!locked && l.kind !== 'staff'} />
        ),
    },
    {
      key: 'units', label: 'Units', align: 'right', nowrap: true,
      cell: (l) => (
        <span className="tabular-nums text-ink-2">
          {l.units} {l.unitLabel}
          {l.units === 1 ? '' : 's'}
        </span>
      ),
    },
    {
      key: 'rate', label: 'Rate', align: 'right', nowrap: true,
      cell: (l) => {
        const base = l.snap?.charge ?? 0;
        const applied = W.lineRate(l);
        return (
          <>
            <span className="tabular-nums">{money(applied)}</span>
            {applied !== base ? (
              <div className="text-[11px] tabular-nums" style={{ color: TONE_HEX.healthy }}>
                tier from {money(base)}
              </div>
            ) : null}
          </>
        );
      },
    },
    {
      key: 'cost', label: 'Cost', align: 'right', nowrap: true,
      cell: (l) => <span className="tabular-nums text-ink-3">{money(all(l).reduce((n, x) => n + W.lineCost(x), 0), { pence: false })}</span>,
    },
    {
      key: 'value', label: 'Value', align: 'right', nowrap: true,
      cell: (l) => (
        <span className="tabular-nums font-semibold text-ink">{money(sumValue(all(l)), { pence: false })}</span>
      ),
    },
    {
      key: 'act', label: '', align: 'right', nowrap: true,
      cell: (l) => (
        <MenuButton
          label={`Actions for ${l.description}`}
          items={[
            ...(merged(l)
              ? [
                  {
                    label: `Combine ${all(l).length} lines into one`, icon: 'layers',
                    disabled: locked || !!quoteDenial,
                    hint: lockHint || 'One line with the quantities added up, which you can then edit',
                    onSelect: () => {
                      if (W.mergeLines(w, all(l).map((x) => x.id), ROLES.actingActor()))
                        toast('Combined into one line. You can now change its quantity.', { tone: 'info' });
                    },
                  },
                ]
              : []),
            {
              label: 'Re-price to current rate card', icon: 'refresh',
              disabled: locked || !!quoteDenial || merged(l) || !W.lineIsStale(l),
              hint: lockHint || (merged(l) ? mergedHint : W.lineIsStale(l)
                ? 'The rate card has moved since this line was priced'
                : 'This line is already on the current rate'),
              onSelect: () => {
                W.repriceLine(w, l.id, ROLES.actingActor());
                toast('Line re-priced. The change is in the history.', { tone: 'info' });
              },
            },
            ...(ROLES.can('charges.view')
              ? [{ label: 'Open table of charges', icon: 'fileText', onSelect: () => navigate('/charges') }]
              : []),
            ...(l.kind === 'kit'
              ? [
                  '-' as const,
                  {
                    label: l.hire ? 'Change hire window' : 'Narrow the hire window',
                    icon: 'calendar',
                    disabled: locked || !!quoteDenial || merged(l),
                    hint: lockHint || (merged(l) ? mergedHint : l.hire
                      ? `Out on days ${W.hireWindow(w, l).from}–${W.hireWindow(w, l).to} of ${W.hireWindow(w, l).days}`
                      : 'Out for the whole job. Narrow it if the item is only wanted on some days.'),
                    onSelect: () => onDialog({ kind: 'hireWindow', line: l }),
                  },
                  {
                    label: l.subHire ? 'Back onto EP stock' : 'Mark as sub-hire',
                    icon: 'externalLink',
                    disabled: locked || !!quoteDenial || merged(l),
                    hint: lockHint || (merged(l) ? mergedHint : l.subHire
                      ? 'Draw this from EP’s own stock again'
                      : 'Supplied by a third party — draws no EP stock and can never be short'),
                    onSelect: () => {
                      W.setSubHire(w, l.id, !l.subHire, ROLES.actingActor());
                      toast(
                        l.subHire
                          ? `${l.description} is back on EP stock.`
                          : `${l.description} marked sub-hire — it no longer draws on the warehouse.`,
                        { tone: 'info' },
                      );
                    },
                  },
                ]
              : []),
            '-',
            {
              label: merged(l) ? `Remove all ${all(l).length} lines` : 'Remove line', icon: 'trash', danger: true,
              disabled: locked || !!quoteDenial,
              hint: lockHint || undefined,
              onSelect: () => onDialog({ kind: 'removeLine', line: l, all: all(l) }),
            },
          ]}
        />
      ),
    },
  ];

  return (
    <>
      {head}
      <DataTable
        columns={columns}
        rows={rows.map((g) => g[0])}
        rowKey={(l) => l.id}
        footer={{
          description: `${rows.length} line${rows.length === 1 ? '' : 's'}`,
          cost: money(lines.reduce((s, l) => s + W.lineCost(l), 0), { pence: false }),
          value: money(lines.reduce((s, l) => s + W.lineValue(l), 0), { pence: false }),
        }}
      />
    </>
  );
}

/* ========================================================================== */
/* DOCUMENTS                                                                  */
/* ========================================================================== */

function DocumentsTab({ w }: { w: W.Wof }) {
  useJobFilesVersion();
  const [dialog, setDialog] = useState<{ kind: 'upload' | 'sendBack'; d: W.WofDocView } | null>(null);
  const ds = W.docState(w);
  const jt = jobType(w.jobTypeId);

  const columns: Column<W.WofDocView>[] = [
    {
      key: 'label', label: 'Document',
      cell: (d) => (
        <>
          <div className="text-[13.5px] text-ink">{d.label}</div>
          {d.blocking ? <div className="text-[11px] text-ink-3">Mandatory for this job type</div> : null}
          {/* The row note, unless it is the send-back (shown with the file) or the
              note that came with the latest file (shown under it). */}
          {d.note && !d.note.startsWith('Sent back:') && d.note !== JF.latest(w.id, d.docId)?.note ? (
            <div className="text-[11.5px] text-ink-2 italic mt-0.5">{d.note}</div>
          ) : null}
          <DocFileLine w={w} d={d} />
        </>
      ),
    },
    {
      key: 'owner', label: 'Responsible', nowrap: true,
      cell: (d) => <span className="text-[13px] text-ink-2">{d.owner}</span>,
    },
    {
      key: 'due', label: 'Due', nowrap: true,
      cell: (d) => (
        <>
          <div className={`text-[13px] ${d.overdue ? 'text-status-critical font-semibold' : 'text-ink-2'}`}>
            {fmtDate(d.dueDate)}
          </div>
          <div className="text-[11.5px] text-ink-3">{timing(d.dueDate, d.dueDate).label}</div>
        </>
      ),
    },
    {
      key: 'status', label: 'Status', nowrap: true,
      cell: (d) => {
        const meta = W.docStatusMeta(d);
        const f = JF.latest(w.id, d.docId);
        if (d.status === 'required' && f?.review?.decision === 'returned') {
          return (
            <Pill
              label={d.overdue ? 'Sent back · late' : 'Sent back'}
              tone={d.overdue ? 'critical' : 'atRisk'}
              hint="Waiting on a new version — the reason is under the document name"
            />
          );
        }
        return (
          <Pill
            status={d.effectiveStatus}
            label={meta.label}
            tone={meta.tone}
            hint={
              d.status === 'submitted'
                ? d.overdue
                  ? 'Received, past its due date, waiting on our check'
                  : 'Received, waiting on our check'
                : d.overdue
                  ? 'Never received — past the date we needed it'
                  : false
            }
          />
        );
      },
    },
    {
      key: 'act', label: '', align: 'right', nowrap: true,
      cell: (d) => (
        <DocActions
          w={w}
          d={d}
          onUpload={() => setDialog({ kind: 'upload', d })}
          onSendBack={() => setDialog({ kind: 'sendBack', d })}
        />
      ),
    },
  ];

  return (
    <>
      <div className="flex flex-wrap gap-3 mb-4">
        <Kpi
          label="Approved"
          value={`${ds.approved}/${ds.total}`}
          tone={ds.complete ? 'healthy' : 'info'}
          sub={ds.complete ? 'Checklist complete' : `${ds.total - ds.approved} still to approve`}
        />
        <Kpi
          label="Not received"
          value={String(ds.outstanding)}
          tone={ds.outstanding ? 'atRisk' : 'healthy'}
          sub={ds.outstanding ? 'Past their due date — chase the owner' : 'Nothing missing past its date'}
        />
        <Kpi
          label="With us to check"
          value={String(ds.awaitingReview)}
          tone={ds.awaitingReview ? 'info' : 'healthy'}
          sub={ds.awaitingReview ? 'Received, waiting on our approval' : 'Nothing waiting on us'}
        />
        <Kpi
          label="Mandatory missing"
          value={String(ds.blocking)}
          tone={ds.blocking ? 'critical' : 'healthy'}
          sub={ds.blocking ? 'Flagged, but progression is not hard-blocked' : 'None'}
        />
      </div>

      <div className="card p-3.5 mb-4" style={{ background: TONE_BG.info, borderColor: TONE_LINE.info }}>
        <div className="flex items-start gap-2.5">
          <span style={{ color: TONE_HEX.info, marginTop: 1 }}>
            <Icon name="info" decorative />
          </span>
          <p className="text-[13px] text-ink-2 leading-relaxed flex-1">
            This checklist came from the <strong className="text-ink">{jt ? jt.label : w.jobTypeId}</strong>{' '}
            job type, which is editable in Reference data without a developer. Due dates are derived from each
            document's lead time before the event date. Current policy is to{' '}
            <strong className="text-ink">warn rather than block</strong>: a missing mandatory document is
            flagged everywhere, and moving past it records an override against your name. A document that has
            been sent in reads as <em>Submitted</em> whether or not it arrived on time — lateness is shown on
            the due date, not by overwriting where the document is.
          </p>
        </div>
      </div>

      <DataTable columns={columns} rows={ds.docs} rowKey={(d) => d.docId} />

      {dialog?.kind === 'upload' ? <UploadJobDocDialog w={w} d={dialog.d} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'sendBack' ? <SendBackDialog w={w} d={dialog.d} onClose={() => setDialog(null)} /> : null}

      <Provenance>
        The same rows appear on the cross-job Document checklist report, and the roll-up drives the document
        pill on the WOF pipeline and the event calendar.
      </Provenance>
    </>
  );
}

/* ========================================================================== */
/* PICKING                                                                    */
/* ========================================================================== */

function PickingTab({ w }: { w: W.Wof }) {
  const toast = useToast();
  const kit = w.lines.filter((l) => l.kind === 'kit');
  const services = w.lines.filter((l) => l.kind === 'service');
  const staff = w.lines.filter((l) => l.kind === 'staff');
  const ev = w.eventId ? eventById(w.eventId) : null;
  const cov = ev ? eventCoverage(ev) : null;

  const changes = W.kitChangesSincePush(w);
  const prepDrift = W.kitChangesSincePrep(w);

  /* The reference is issued once and never reissued, so the first send has to
     have something to pick. No kit lines quoted means there is no list — the
     button stays dead rather than burning the reference on an empty job. A
     re-send is different: emptying the kit is itself an amendment the
     warehouse needs to see. */
  const noKit = kit.length === 0;
  // One rule, from the work order: no kit, or no released allocation, and
  // nothing goes to the yard. See `W.sendBlock`.
  const sendBlock = W.sendBlock(w) || '';
  const going = kit.reduce((s, l) => s + W.kitQty(w, l), 0);

  const push = () => {
    const first = !w.picking;
    const n = changes.length;
    const p = W.sendToHop(w);
    if (!p) {
      toast(W.sendBlock(w) || 'The kit list could not be sent.', { tone: 'critical' });
      return;
    }
    toast(
      first
        ? `Kit list sent to EP HOP as ${p.epHopRef}. It is in the warehouse queue now.`
        : n
          ? `${p.epHopRef} updated to v${p.version} — ${n} change${n > 1 ? 's' : ''} sent. Same reference, so the warehouse knows it supersedes the last one.`
          : `${p.epHopRef} re-sent unchanged (v${p.version}).`,
      { tone: 'healthy' },
    );
  };

  const kitColumns: Column<W.LineItem>[] = [
    {
      key: 'desc', label: 'Item',
      cell: (l) => (
        <>
          <div className="text-[13.5px] text-ink">{l.description}</div>
          <div className="text-[11.5px] text-ink-3">
            Warehouse code {chargeById(l.chargeId)?.hireHopCode || '—'}
          </div>
        </>
      ),
    },
    {
      key: 'qty', label: 'Quantity', align: 'right', nowrap: true,
      // What is going, which the allocation may have changed. The sold figure
      // is shown beneath only when it differs — it is what the client bought,
      // and the warehouse has no use for it.
      cell: (l) => {
        const q = W.kitQty(w, l);
        return (
          <>
            <span className="tabular-nums text-[15px] font-semibold text-ink">{q.toLocaleString()}</span>
            {q !== l.qty ? (
              <div className="text-[11.5px] text-ink-3 tabular-nums" title="Changed by the allocation (WOA)">
                sold {l.qty.toLocaleString()}
              </div>
            ) : null}
          </>
        );
      },
    },
    {
      key: 'days', label: 'On hire', align: 'right', nowrap: true,
      cell: (l) => (
        <span className="tabular-nums text-ink-2">
          {l.units} {l.unitLabel}
          {l.units === 1 ? '' : 's'}
        </span>
      ),
    },
    {
      key: 'src', label: 'Source', nowrap: true,
      cell: (l) =>
        l.source === 'variation' ? (
          <Pill
            label={l.duringEvent ? 'Added on site' : 'Variation'}
            tone="atRisk"
            hint={l.note || false}
          />
        ) : (
          <span className="text-[12.5px] text-ink-3">Quote</span>
        ),
    },
    {
      key: 'value', label: 'Charged', align: 'right', nowrap: true,
      cell: (l) => <span className="tabular-nums text-ink-2">{money(W.lineValue(l), { pence: false })}</span>,
    },
  ];

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2 mb-4">
        <div className="card p-4">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-1">
                Kit — warehouse
              </div>
              <p className="text-[12.5px] text-ink-3 leading-snug">
                Prepared when the client confirmed; sent to EP HOP so Pete's team pick against one
                list — and so this screen can say where they have got to.
              </p>
            </div>
            <Icon name="inbox" decorative className="icon-lg" />
          </div>
          {w.picking ? (
            <>
              <div className="space-y-1">
                <Row
                  label="Reference"
                  value={
                    <span className="inline-flex items-center gap-1.5">
                      <span className="font-mono text-[12.5px]">{w.picking.epHopRef}</span>
                      {(w.picking.version ?? 1) > 1 ? (
                        <span
                          className="pill"
                          style={{ background: TONE_BG.neutral, color: TONE_HEX.neutral }}
                          title="Amended since the original send. Same reference — this supersedes it."
                        >
                          v{w.picking.version}
                        </span>
                      ) : null}
                    </span>
                  }
                />
                {/* The live prep. `picking.status` was a string written when
                    the record was created and changed by nothing — a job
                    nobody had opened still read "Picking in progress". This
                    reads what the warehouse has actually done. */}
                {(() => {
                  const pr = HOP.prep(w.id);
                  if (!pr) return <Row label="Status" value="With the warehouse" />;
                  const prog = HOP.prepProgress(pr);
                  return (
                    <>
                      <Row
                        label="Warehouse"
                        value={
                          <span className="inline-flex items-center gap-1.5">
                            <Pill
                              label={HOP.PREP_META[pr.state].label}
                              tone={HOP.PREP_META[pr.state].tone}
                              hint={HOP.PREP_META[pr.state].blurb}
                            />
                            {HOP.isShort(pr) ? (
                              <Pill
                                label="Short"
                                tone="atRisk"
                                hint="At least one line could not be picked in full."
                              />
                            ) : null}
                          </span>
                        }
                      />
                      <Row
                        label="Picked"
                        value={`${prog.picked.toLocaleString()} of ${prog.wanted.toLocaleString()} items`}
                      />
                      {pr.heldBy ? (
                        <Row label="With" value={ROLES.member(pr.heldBy)?.name || pr.heldBy} />
                      ) : null}
                    </>
                  );
                })()}
                <Row label="First sent" value={fmtDateFull(w.picking.pushedAt)} />
                <Row label="Last sync" value={fmtDateFull(w.picking.lastSyncAt)} />
              </div>

              {/* Sent once and then amended is worse than never sent: the
                  warehouse is confidently picking a list that is out of date. */}
              {changes.length ? (
                <div
                  className="rounded-lg p-3 mt-3"
                  style={{ background: TONE_BG.atRisk, border: `1px solid ${TONE_LINE.atRisk}` }}
                >
                  <div className="flex items-start gap-2">
                    <span style={{ color: TONE_HEX.atRisk, marginTop: 1 }}>
                      <Icon name="alert" decorative className="icon-sm" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[12.5px] font-semibold text-ink mb-1">
                        {countLabel(changes.length, 'change')} the warehouse has not seen
                      </div>
                      <ul className="text-[12px] text-ink-2 leading-relaxed space-y-0.5">
                        {changes.map((c, i) => (
                          <li key={i}>
                            ·{' '}
                            {c.kind === 'added'
                              ? `Added ${c.description}`
                              : c.kind === 'removed'
                                ? `Removed ${c.description}`
                                : `${c.description}: ${c.from} → ${c.to}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              ) : null}

              <button
                type="button"
                className={`btn btn-sm w-full mt-3 ${changes.length ? 'btn-primary' : 'btn-secondary'}`}
                disabled={!!sendBlock}
                title={sendBlock || undefined}
                onClick={push}
              >
                {changes.length ? 'Re-send amended kit list' : 'Re-send kit list to EP HOP'}
              </button>
              <p className="text-[11.5px] text-ink-3 mt-2 leading-relaxed">
                Re-sending keeps {w.picking.epHopRef} and raises its version, so the warehouse has one
                reference for this job rather than two competing lists.
              </p>
            </>
          ) : (
            <>
              {w.kitPrep ? (
                <>
                  <div className="space-y-1">
                    <Row
                      label="Status"
                      value={
                        <span className="inline-flex items-center gap-1.5">
                          <Pill label="Prepared, not sent" tone="info" />
                        </span>
                      }
                    />
                    <Row
                      label={w.kitPrep.source === 'confirmation' ? 'Built on confirmation' : 'Prepared'}
                      value={fmtDateFull(w.kitPrep.preparedAt)}
                    />
                    <Row label="Lines held" value={`${w.kitPrep.manifest.length}`} />
                  </div>

                  {/* Prepared and then changed is not an error — nothing has
                      been sent, so this is still free to fix. It is shown
                      because the office should know the job it confirmed and
                      the job it is about to pick are not the same job. */}
                  {prepDrift.length ? (
                    <div
                      className="rounded-lg p-3 mt-3"
                      style={{ background: TONE_BG.info, border: `1px solid ${TONE_LINE.info}` }}
                    >
                      <div className="text-[12.5px] font-semibold text-ink mb-1">
                        {countLabel(prepDrift.length, 'change')} since the list was prepared
                      </div>
                      <ul className="text-[12px] text-ink-2 leading-relaxed space-y-0.5">
                        {prepDrift.map((c, i) => (
                          <li key={i}>
                            ·{' '}
                            {c.kind === 'added'
                              ? `Added ${c.description}`
                              : c.kind === 'removed'
                                ? `Removed ${c.description}`
                                : `${c.description}: ${c.from} → ${c.to}`}
                          </li>
                        ))}
                      </ul>
                      <p className="text-[11.5px] text-ink-3 mt-1.5 leading-relaxed">
                        Nothing has gone to the warehouse yet, so sending now sends the current list.
                      </p>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    className="btn btn-primary btn-sm w-full mt-3"
                    disabled={!!sendBlock}
                    title={sendBlock || undefined}
                    onClick={push}
                  >
                    Send kit list to EP HOP
                  </button>
                  <p className="text-[11.5px] text-ink-3 mt-2 leading-relaxed">
                    {sendBlock ? (
                      sendBlock
                    ) : (
                      <>
                        {countLabel(kit.length, 'line')},{' '}
                        {going.toLocaleString()} items. Sending assigns the
                        EP HOP reference — once, and it is never reissued.
                      </>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-[13px] text-ink-2 leading-relaxed mb-3">
                    {noKit ? (
                      <>Nothing to send. No kit has been quoted on this job yet.</>
                    ) : (
                      <>
                        Nothing sent yet. {countLabel(kit.length, 'kit line')} totalling{' '}
                        {going.toLocaleString()} items are ready to go.
                      </>
                    )}
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm w-full"
                    disabled={!!sendBlock}
                    title={sendBlock || undefined}
                    onClick={push}
                  >
                    Send kit list to EP HOP
                  </button>
                  {sendBlock ? (
                    <p className="text-[11.5px] text-ink-3 mt-2 leading-relaxed">{sendBlock}</p>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>

        <div className="card p-4">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-1">
                Staff — allocation tool
              </div>
              <p className="text-[12.5px] text-ink-3 leading-snug">
                {ev
                  ? 'Shifts seeded from this WOF when it became an order.'
                  : 'No shifts until this WOF becomes an order.'}
              </p>
            </div>
            <Icon name="users" decorative className="icon-lg" />
          </div>
          {!W.hasStaffWork(w) ? (
            // Kit-only hire. There is no rota to fill, so there is nothing to
            // report as covered.
            <p className="text-[13px] text-ink-2 leading-relaxed">
              <strong className="text-ink">No staff on this job.</strong> It is kit and services only, so
              there are no shifts to fill and no check-ins to approve.
            </p>
          ) : cov && ev ? (
            <>
              <div className="flex items-baseline justify-between mb-1.5">
                <span className="text-[24px] font-bold text-ink tabular-nums">
                  {cov.filled}
                  <span className="text-ink-3 text-[17px]">/{cov.required}</span>
                </span>
                <span className="text-[13px] text-ink-2">{cov.gap ? `${cov.gap} unfilled` : 'Fully covered'}</span>
              </div>
              <CoverageBar cov={cov} tone={coverageTone(cov, w.start, w.end)} height={8} />
              {ROLES.can('staffing.view') ? (
                <Link className="btn btn-secondary btn-sm w-full mt-3" to={`/events/${ev.id}`}>
                  Open in the staffing tool
                </Link>
              ) : null}
            </>
          ) : (
            <p className="text-[13px] text-ink-2 leading-relaxed">
              {staff.length} staff lines are priced on the quote and will become shifts automatically at the
              PO + deposit invoice stage.
            </p>
          )}
        </div>
      </div>

      <Section title="Kit to pick" />
      {kit.length ? (
        <DataTable
          columns={kitColumns}
          rows={kit}
          rowKey={(l) => l.id}
          footer={{
            desc: `${kit.length} ${kit.length === 1 ? 'line' : 'lines'}`,
            qty: kit.reduce((s, l) => s + W.kitQty(w, l), 0).toLocaleString(),
            value: money(kit.reduce((s, l) => s + W.lineValue(l), 0), { pence: false }),
          }}
        />
      ) : (
        <div className="card p-4">
          <p className="text-[13px] text-ink-3">No kit on this job.</p>
        </div>
      )}

      {services.length ? (
        <>
          <Section title="Services" />
          <DataTable
            columns={[
              { key: 'desc', label: 'Service', cell: (l) => <span className="text-[13.5px] text-ink">{l.description}</span> },
              { key: 'qty', label: 'Qty', align: 'right', cell: (l) => <span className="tabular-nums">{l.qty}</span> },
              {
                key: 'value', label: 'Charged', align: 'right', nowrap: true,
                cell: (l) => <span className="tabular-nums text-ink-2">{money(W.lineValue(l), { pence: false })}</span>,
              },
            ]}
            rows={services}
            rowKey={(l) => l.id}
          />
        </>
      ) : null}

      <Provenance>
        Quantities come straight from the priced lines, so what the warehouse picks and what the client is
        charged cannot drift apart. Variations added during the event appear here as soon as they are entered.
      </Provenance>
    </>
  );
}

/* ========================================================================== */
/* TIMESHEETS                                                                 */
/* ========================================================================== */

interface PersonRow {
  employeeId: string;
  name: string;
  employmentType: string;
  payRate: number;
  hours: number;
  gross: number;
  shifts: number;
  roles: Set<string>;
}


/* ------------------------------------------------------------- variance ---
   Sold against worked, which is the question this whole model exists to make
   answerable. Before deployments a timesheet could say who worked and when but
   never which line it was worked against, so "we sold 48 hours of Alley Farm
   nights and paid for 51" could not be asked at any price.                --- */

function VarianceCard({ w }: { w: W.Wof }) {
  const toast = useToast();
  const groups = W.deploymentVariance(w);
  const claims = W.overtimeClaims(w);
  if (!groups.length) return null;

  const sold = groups.reduce((s, g) => s + g.soldHours, 0);
  const worked = groups.reduce((s, g) => s + g.workedHours, 0);
  const delta = Math.round((worked - sold) * 100) / 100;
  const owed = claims.reduce((s, c) => s + c.value, 0);

  return (
    <>
      <Section title="Sold against worked" />
      <div className="card p-4 mb-4">
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2 mb-3">
          <Stat label="Sold" value={`${sold}h`} />
          <Stat label="Worked" value={`${worked}h`} />
          <Stat
            label="Difference"
            value={`${delta > 0 ? '+' : ''}${delta}h`}
            tone={delta > 0 ? 'atRisk' : delta < 0 ? 'healthy' : 'neutral'}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]" style={{ borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                {['Where', 'Sold', 'Worked', 'Difference'].map((x, i) => (
                  <th
                    key={x}
                    className="px-2 py-1.5 text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold"
                    style={{ textAlign: i ? 'right' : 'left' }}
                  >
                    {x}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key} style={{ borderTop: '1px solid var(--surface-line-soft)' }}>
                  <td className="px-2 py-1.5 text-ink">
                    {g.place}
                    <span className="text-ink-3"> · {g.area}</span>
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-ink-2">{g.soldHours}h</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-ink-2">{g.workedHours}h</td>
                  <td
                    className="px-2 py-1.5 text-right tabular-nums font-semibold"
                    style={{
                      color:
                        g.hoursDelta > 0
                          ? TONE_HEX.atRisk
                          : g.hoursDelta < 0
                            ? TONE_HEX.healthy
                            : 'var(--ink-3)',
                    }}
                  >
                    {g.hoursDelta > 0 ? '+' : ''}
                    {g.hoursDelta}h
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {claims.length ? (
        <div className="card p-4 mb-4" style={{ background: TONE_BG.atRisk }}>
          <div className="flex items-start gap-3">
            <span style={{ color: TONE_HEX.atRisk, marginTop: 1 }}>
              <Icon name="alert" decorative />
            </span>
            <div className="flex-1">
              <p className="text-[13.5px] text-ink font-semibold mb-1">
                {money(owed, { pence: false })} worked and never billed
              </p>
              <p className="text-[13px] text-ink-2 leading-relaxed mb-3">
                These hours were paid for and are not on the quote. Raising a variation prices them at the
                rate already agreed and carries the timesheet rows with it, so the invoice can be justified
                rather than argued.
              </p>
              {claims.map((c) => (
                <div
                  key={c.line.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-2"
                  style={{ borderTop: '1px solid var(--surface-line)' }}
                >
                  <div>
                    <div className="text-[13px] text-ink">
                      {c.line.description} · {c.place}
                    </div>
                    <div className="text-[11.5px] text-ink-3">
                      {c.window} · {countLabel(c.extraHours, 'hour')} over ·{' '}
                      {c.workers
                        .slice(0, 2)
                        .map((x) => `${x.name} ${x.hours}h`)
                        .join(', ')}
                      {c.workers.length > 2 ? ` +${c.workers.length - 2} more` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[14px] font-bold text-ink tabular-nums">
                      {money(c.value, { pence: false })}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const made = W.raiseOvertimeVariation(w, c, ROLES.actingActor());
                        toast(
                          made
                            ? `Variation raised — ${money(W.lineValue(made), { pence: false })}. It is on the quote tab, ready to send.`
                            : 'That claim could not be raised.',
                          { tone: made ? 'healthy' : 'critical' },
                        );
                      }}
                    >
                      Raise variation
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** One number with its label, for the variance strip. */
function Stat({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div>
      <div className="text-[9.5px] uppercase tracking-[0.11em] text-ink-3 font-semibold">{label}</div>
      <div
        className="text-[19px] font-bold tabular-nums"
        style={{ color: tone && tone !== 'neutral' ? TONE_HEX[tone] : 'var(--ink)' }}
      >
        {value}
      </div>
    </div>
  );
}

function TimesheetsTab({ w }: { w: W.Wof }) {
  const ts = W.timesheets(w);

  if (!ts.length) {
    // Three different empty states, because "no timesheets" has three very
    // different meanings and only one of them is something to act on.
    const staffed = W.hasStaffWork(w);
    const notRunYet = new Date(w.start) > NOW;

    if (!staffed) {
      return (
        <EmptyState
          iconName="inbox"
          title="No staff on this job"
          body="This is a kit and services hire — nobody is rostered, so there are no check-ins to approve and no timesheets to arrive. Cost to deliver stays at the kit cost price."
          action={
            <Link className="btn btn-secondary" to={`/wofs/${w.id}#picking`}>
              See what is on hire
            </Link>
          }
        />
      );
    }

    return (
      <EmptyState
        iconName="clock"
        title={notRunYet ? 'This job has not run yet' : 'No timesheets approved yet'}
        body={
          notRunYet
            ? `It runs on ${fmtDate(w.start)}. Timesheets arrive after that, from check-ins approved in the staff allocation tool — they are the single source for both payroll and the actual staff cost.`
            : 'Timesheets arrive from approved check-ins in the staff allocation tool. They are the single source for both payroll and the actual staff cost on this job.'
        }
        action={
          notRunYet && w.eventId ? (
            <Link className="btn btn-secondary" to={`/events/${w.eventId}`}>
              Open staffing
            </Link>
          ) : w.eventId ? (
            <Link className="btn btn-secondary" to="/check-in-approvals">
              Open check-in approvals
            </Link>
          ) : undefined
        }
      />
    );
  }

  const canSeePay = ROLES.can('pay.view');
  const byEmp = new Map<string, PersonRow & { rates: Set<number> }>();
  ts.forEach((t) => {
    const e =
      byEmp.get(t.employeeId) ||
      {
        employeeId: t.employeeId, name: t.employeeName, employmentType: t.employmentType,
        payRate: t.payRate, rates: new Set<number>(), hours: 0, gross: 0, shifts: 0, roles: new Set<string>(),
      };
    e.hours = round2(e.hours + t.hours);
    e.gross = round2(e.gross + t.gross);
    e.shifts++;
    e.roles.add(t.role);
    e.rates.add(t.payRate);
    byEmp.set(t.employeeId, e);
  });

  const people = [...byEmp.values()].sort((a, b) => b.gross - a.gross);
  const totalHours = Math.round(ts.reduce((s, t) => s + t.hours, 0) * 10) / 10;
  const totalGross = W.actualStaffCost(w);
  const planned = W.plannedStaffCost(w);
  const variance = round2(totalGross - planned);

  const columns: Column<PersonRow & { rates: Set<number> }>[] = [
    {
      key: 'name', label: 'Worker',
      cell: (p) => {
        const emp = employeeById(p.employeeId);
        return (
          <div className="flex items-center gap-2.5">
            {emp ? <Avatar hue={emp.hue} initials={emp.initials} size={28} /> : null}
            <div>
              <div className="text-[13.5px] text-ink">{p.name}</div>
              <div className="text-[11.5px] text-ink-3">{[...p.roles].join(', ')}</div>
            </div>
          </div>
        );
      },
    },
    {
      key: 'type', label: 'Employment', nowrap: true,
      cell: (p) => <span className="text-[12.5px] text-ink-2">{p.employmentType}</span>,
    },
    { key: 'shifts', label: 'Shifts', align: 'right', cell: (p) => <span className="tabular-nums">{p.shifts}</span> },
    {
      key: 'hours', label: 'Hours', align: 'right',
      cell: (p) => <span className="tabular-nums">{p.hours.toFixed(1)}</span>,
    },
    {
      key: 'rate', label: 'Pay rate', align: 'right', nowrap: true,
      cell: (p) => {
        if (!canSeePay) {
          return (
            <span className="text-ink-3 tip" tabIndex={0} data-tip={ROLES.denial('pay.view') || ''}>
              Hidden
            </span>
          );
        }
        const rs = [...p.rates].sort((a, b) => a - b);
        const label = rs.length > 1 ? `${money(rs[0])}–${money(rs[rs.length - 1])}/hr` : `${money(p.payRate)}/hr`;
        return <span className="tabular-nums text-ink-2">{label}</span>;
      },
    },
    {
      key: 'gross', label: 'Gross', align: 'right', nowrap: true,
      cell: (p) =>
        canSeePay ? (
          <span className="tabular-nums font-semibold text-ink">{money(p.gross)}</span>
        ) : (
          <span className="text-ink-3">Hidden</span>
        ),
    },
  ];

  return (
    <>
      <div className="flex flex-wrap gap-3 mb-4">
        <Kpi
          label="Hours worked"
          value={totalHours.toLocaleString()}
          sub={`${ts.length} approved timesheets across ${people.length} people`}
          tone="info"
        />
        <Kpi
          label="Gross pay"
          value={canSeePay ? money(totalGross, { pence: false }) : 'Hidden'}
          sub={canSeePay ? 'Hours × pay rate, including role uplifts' : 'Requires pay-rate permission'}
          tone="neutral"
          to={ROLES.can('report.payroll') ? '/reports/payroll' : undefined}
          hint={ROLES.can('report.payroll') ? 'Opens the payroll output report' : undefined}
        />
        <Kpi
          label="Planned staff cost"
          value={money(planned, { pence: false })}
          sub="From the cost prices on the quote"
          tone="neutral"
        />
        <Kpi
          label="Variance"
          value={money(variance, { pence: false })}
          sub={variance > 0 ? 'Over what was planned' : 'Under what was planned'}
          tone={variance > planned * 0.1 ? 'critical' : variance > 0 ? 'atRisk' : 'healthy'}
        />
      </div>

      {/* Money against the plan is above; this is HOURS against what was sold,
          broken down to the place and window they were sold for. The four KPIs
          say the job is over; this says which car park, on which shift. */}
      <VarianceCard w={w} />

      <DataTable
        columns={columns}
        rows={people}
        rowKey={(p) => p.employeeId}
        rowHref={(p) => `/staff/${p.employeeId}`}
        footer={{
          name: `${people.length} people`,
          hours: totalHours.toFixed(1),
          gross: money(totalGross, { pence: false }),
        }}
      />

      <Provenance>
        These rows are approved check-ins from the staff allocation tool. The gross figure is what the Payroll
        output report pays and what Job costing books as actual staff cost — one number, two reports.
      </Provenance>
    </>
  );
}

/* ========================================================================== */
/* INVOICE                                                                    */
/* ========================================================================== */

function InvoiceTab({ w }: { w: W.Wof }) {
  const toast = useToast();
  const [confirmingPaid, setConfirmingPaid] = useState(false);
  const cf = W.cashflow(w);
  const contract = W.contractValue(w);
  const credit = W.depositCredit(w);
  const balance = W.finalBalance(w);
  const client = clientById(w.clientId)!;

  if (!w.invoice) {
    return (
      <>
        <div className="mb-4">
          <XeroBillingCard w={w} />
        </div>
        <EmptyState
          iconName="download"
          title="Not yet invoiced"
          body={
            <>
              Invoicing follows job completion. When this WOF reaches the Balance invoice stage an invoice is raised
              for <strong>{money(balance, { pence: false })}</strong> — the contract value of{' '}
              {money(contract, { pence: false })} net of the{' '}
              {credit.amount > 0
                ? `deposit of ${money(credit.amount, { pence: false })}`
                : 'deposit (none on this job)'}
              , plus VAT{' '}
              — due {client.termsDays} days from issue under this client's terms.
            </>
          }
        />
        <div className="card p-4 mt-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-3">Draft position</div>
          <div className="max-w-sm space-y-1.5">
            <TotalRow pence label="Quote" value={W.quoteValue(w)} />
            <TotalRow pence label="Variations" value={W.variationValue(w)} tone={W.variationValue(w) ? 'atRisk' : null} />
            <TotalRow pence label="Contract value" value={contract} bold />
            {credit.amount > 0 ? (
              <TotalRow
                pence
                label={
                  credit.state === 'received'
                    ? 'Less deposit received'
                    : credit.state === 'invoiced'
                      ? 'Less deposit invoiced, not yet paid'
                      : 'Less deposit, not yet invoiced'
                }
                value={-credit.amount}
                tone={credit.state === 'received' ? 'healthy' : 'atRisk'}
              />
            ) : null}
            <TotalRow pence label="Balance before VAT" value={balance} />
            <TotalRow pence label={`VAT at ${W.VAT_RATE * 100}%`} value={round2(balance * W.VAT_RATE)} />
            <div className="h-px bg-surface-line my-1" />
            <TotalRow pence label="Total to invoice" value={round2(balance + round2(balance * W.VAT_RATE))} bold />
          </div>
          <Provenance>
            Both invoices are raised in Xero, and the client pays on the invoice Xero sends. Payments come back
            from Xero on their own; record one by hand only when the money reached EP Team some other way.
          </Provenance>
        </div>
      </>
    );
  }

  const overdue = !w.invoice.paidAt && new Date(w.invoice.dueAt) < NOW;

  // Read off the document that was issued, so this table and the invoice the
  // client is holding cannot disagree.
  const doc = w.stage !== 'cancelled' ? W.billingDoc(w, 'invoice') : null;
  const lines: W.BillingLine[] = doc
    ? [...doc.lines]
    : [
        { label: 'Contract value', detail: '', value: contract },
        ...(credit.amount > 0 ? [{ label: 'Less deposit', detail: '', value: -credit.amount }] : []),
      ];
  if (doc && !lines.some((l) => l.label === 'Variations'))
    lines.splice(1, 0, { label: 'Variations', detail: 'None', value: 0 });
  const vatRate = doc?.vatRate ?? W.VAT_RATE;
  const vat = round2(balance * vatRate);
  const gross = round2(balance + vat);

  return (
    <>
    <div className="mb-4">
      <XeroBillingCard w={w} />
    </div>
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="lg:col-span-2 card p-5">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-1">Invoice</div>
            <div className="text-[20px] font-bold text-ink">{w.invoice.number}</div>
            {W.billingDoc(w, 'invoice') ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm mt-2"
                onClick={() => {
                  if (!DOC.openBillingDocument(w, W.billingDoc(w, 'invoice')!, { audience: 'ep' }))
                    toast('Your browser blocked the document window. Allow pop-ups for this site and try again.', {
                      tone: 'critical',
                    });
                }}
              >
                <Icon name="download" decorative className="icon-sm" /> Invoice document
              </button>
            ) : null}
          </div>
          <Pill
            label={w.invoice.paidAt ? 'Paid' : overdue ? 'Overdue' : 'Awaiting payment'}
            tone={w.invoice.paidAt ? 'healthy' : overdue ? 'critical' : 'atRisk'}
            hint={false}
          />
        </div>
        <table className="tbl">
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="text-ink-2">
                  {l.label}
                  {l.detail ? <span className="block text-[11.5px] text-ink-3">{l.detail}</span> : null}
                </td>
                <td style={{ textAlign: 'right' }} className="tabular-nums">
                  {l.value < 0 ? `−${money(-l.value)}` : money(l.value)}
                </td>
              </tr>
            ))}
            <tr>
              <td className="text-ink-2">Total before VAT</td>
              <td style={{ textAlign: 'right' }} className="tabular-nums">
                {money(balance)}
              </td>
            </tr>
            <tr>
              <td className="text-ink-2">VAT at {vatRate * 100}%</td>
              <td style={{ textAlign: 'right' }} className="tabular-nums">
                {money(vat)}
              </td>
            </tr>
            <tr>
              <td className="text-ink font-semibold">Invoice total</td>
              <td style={{ textAlign: 'right' }} className="tabular-nums font-bold text-[15px]">
                {money(gross)}
              </td>
            </tr>
          </tbody>
        </table>
        <div className="grid grid-cols-2 gap-4 mt-4">
          <div>
            <Row label="Issued" value={fmtDateFull(w.invoice.issuedAt)} />
            <Row
              label="Due"
              value={
                <span className={overdue ? 'text-status-critical font-semibold' : ''}>
                  {fmtDateFull(w.invoice.dueAt)}
                </span>
              }
            />
          </div>
          <div>
            <Row label="Terms" value={`${client.termsDays} days`} />
            <Row
              label="Paid"
              value={w.invoice.paidAt ? fmtDateFull(w.invoice.paidAt) : <span className="text-ink-3">Not yet</span>}
            />
          </div>
        </div>
        {!w.invoice.paidAt ? (
          <button
            type="button"
            className="btn btn-primary mt-4"
            {...ROLES.gate('wof.edit')}
            onClick={() => setConfirmingPaid(true)}
          >
            <Icon name="check" decorative /> Record payment received manually
          </button>
        ) : null}
        {confirmingPaid ? (
          <ConfirmDestructive
            title={`Mark ${w.invoice.number} as paid?`}
            confirmLabel="Mark paid"
            message={`This records ${money(gross)} including VAT as received against ${w.invoice.number}, updates the cash flow forecast, and closes the invoice.`}
            onClose={() => setConfirmingPaid(false)}
            onConfirm={() => {
              W.markInvoicePaid(w);
              toast('Payment recorded. The cash flow forecast now shows this as received.', { tone: 'healthy' });
            }}
          />
        ) : null}
      </div>

      <div className="card p-4">
        <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-3">Cash flow position</div>
        {cf.rows.map((r, i) => (
          <div key={i} className="py-2 border-b border-surface-line-soft last:border-0">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[13px] text-ink">{r.label}</span>
              <span className="tabular-nums text-[13px] font-semibold">{money(r.amount, { pence: false })}</span>
            </div>
            <div className="flex items-center justify-between gap-3 mt-1">
              <span className="text-[11.5px] text-ink-3">Due {fmtDate(r.dueAt)}</span>
              <Pill
                label={r.received ? 'Received' : new Date(r.dueAt) < NOW ? 'Overdue' : 'Expected'}
                tone={r.received ? 'healthy' : new Date(r.dueAt) < NOW ? 'critical' : 'info'}
                hint={false}
              />
            </div>
          </div>
        ))}
        <Link className="btn btn-secondary btn-sm w-full mt-3" to="/reports/cashflow">
          Full cash flow forecast
        </Link>
      </div>
    </div>
    </>
  );
}

/* ========================================================================== */
/* HISTORY                                                                    */
/* ========================================================================== */

/**
 * The quote's paper trail: every document the client was sent.
 *
 * At the top of the history rather than mixed into it, because these are the
 * entries somebody will come looking for — "send me what we agreed" is a
 * question about documents, and hunting for them among forty stage changes is
 * how people end up emailing the wrong figure.
 *
 * Only sends appear here. Edits made since the last one are shown at the
 * bottom as what they are: work in the office that nobody has published.
 */
function DocumentsCard({ w }: { w: W.Wof }) {
  const toast = useToast();
  const quote = W.quoteVersions(w);
  const vars = W.variationVersions(w);
  const pendingQuote = W.pendingChanges(w, 'quote');
  const pendingVars = W.pendingChanges(w, 'variation');
  const bills = W.billingDocs(w);
  if (!quote.length && !vars.length && !pendingQuote.length && !pendingVars.length && !bills.length)
    return null;

  /* What has changed since the last document, and cannot be opened because it
     is not a document. Named against the version it will supersede, so the
     operator can see at a glance whether the client is reading the same
     numbers they are. */
  const unsent = (changes: W.PendingChange[], last: W.QuoteVersion | null, what: string) =>
    changes.length ? (
      <div className="mt-4 rounded-md border border-dashed border-surface-line p-3">
        <div className="text-[12.5px] font-semibold text-ink">
          {countLabel(changes.length, 'change')} since {last ? last.label : 'the last document'} — not sent
        </div>
        <ul className="mt-1.5 space-y-1">
          {changes.map((c, i) => (
            <li key={i} className="text-[12.5px] text-ink-2 leading-relaxed">
              {c.text}
              <span className="text-ink-3"> · {c.byName}</span>
            </li>
          ))}
        </ul>
        <div className="text-[11.5px] text-ink-3 mt-2">
          The client is still reading {last ? last.label : 'nothing'}. {what}
        </div>
      </div>
    ) : null;

  const open = (v: W.QuoteVersion) => {
    if (!DOC.openQuoteDocument(w, v, { audience: 'ep' })) {
      toast('Your browser blocked the document window. Allow pop-ups for this site and try again.', {
        tone: 'critical',
      });
    }
  };

  const openBill = (d: W.BillingDoc) => {
    if (!DOC.openBillingDocument(w, d, { audience: 'ep' })) {
      toast('Your browser blocked the document window. Allow pop-ups for this site and try again.', {
        tone: 'critical',
      });
    }
  };

  /* A deposit or final invoice. Issued once, never re-sent; payment is stamped
     on the row rather than written as another document. */
  const billRow = (d: W.BillingDoc) => {
    const overdue = !d.paidAt && !!d.dueAt && new Date(d.dueAt) < NOW;
    const tone: Tone = d.paidAt ? 'healthy' : overdue ? 'critical' : 'atRisk';
    const label = d.paidAt ? 'Paid' : overdue ? 'Overdue' : 'Awaiting payment';
    const gross = W.billingGross(d);
    return (
      <li key={d.number} className="flex items-start gap-3 py-3 border-t border-surface-line">
        <span className="text-[13px] font-bold text-ink w-[52px] shrink-0 pt-0.5">
          {d.kind === 'deposit' ? 'Deposit' : 'Invoice'}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-[13px] text-ink font-medium">{money(gross)}</span>
            <Pill label={label} tone={tone} hint={false} />
            <span className="text-[11.5px] text-ink-3">
              {d.number} · issued {fmtDateFull(d.at)} · {d.byName}
            </span>
          </div>
          <div className="text-[12.5px] text-ink-2 leading-relaxed mt-0.5">
            {d.kind === 'deposit'
              ? `Deposit against ${d.against} — ${money(d.net)} + VAT`
              : d.lines.map((l) => `${l.label} ${l.value < 0 ? '−' : ''}${money(Math.abs(l.value))}`).join(' · ') +
                ` → ${money(d.net)} + VAT`}
          </div>
          <div className="text-[12px] text-ink-3 leading-relaxed mt-0.5">
            {d.paidAt
              ? `Paid ${fmtDateFull(d.paidAt)}${d.paidRef ? ` · ${d.paidRef}` : ''}${
                  d.paidByName ? ` · recorded by ${d.paidByName}` : ''
                }`
              : d.dueAt
                ? `Due ${fmtDateFull(d.dueAt)}`
                : 'Due on receipt'}
            {d.backfilled ? ' · recorded from the job as it stood when billing documents began' : ''}
          </div>
        </div>
        <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => openBill(d)}>
          <Icon name="download" decorative className="icon-sm" /> Document
        </button>
      </li>
    );
  };

  const row = (v: W.QuoteVersion) => {
    const tone: Tone = v.signedAt ? 'info' : v.objection ? 'atRisk' : 'healthy';
    const label = v.signedAt ? 'Signed' : v.objection ? 'Queried' : 'Sent';

    return (
      <li key={`${v.kind}-${v.no}`} className="flex items-start gap-3 py-3 border-t border-surface-line">
        <span className="text-[13px] font-bold text-ink tabular-nums w-[52px] shrink-0 pt-0.5">
          {v.label}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-[13px] text-ink font-medium">{money(v.value, { pence: false })}</span>
            <Pill label={label} tone={tone} hint={false} />
            <span className="text-[11.5px] text-ink-3">
              {fmtDateFull(v.at)} · {v.byName}
            </span>
          </div>
          <div className="text-[12.5px] text-ink-2 leading-relaxed mt-0.5">{v.change}</div>
          {v.changes.length > 1 ? (
            <ul className="mt-1 space-y-0.5">
              {v.changes.map((c, i) => (
                <li key={i} className="text-[12px] text-ink-3 leading-relaxed">
                  · {c.text}
                </li>
              ))}
            </ul>
          ) : null}
          {(v.answers || []).map((a, i) => (
            <div key={i} className="text-[12px] text-ink-2 leading-relaxed mt-1">
              {a.byName} {a.approval === 'accepted' ? 'accepted' : 'queried'} {a.description}
              {a.note ? `: “${a.note}”` : ''}
            </div>
          ))}
          {v.objection ? (
            <div className="text-[12px] leading-relaxed mt-1" style={{ color: TONE_HEX.atRisk }}>
              {v.objection.byName} sent this back: {W.objectionSummary(v.objection)}
            </div>
          ) : null}
        </div>
        <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => open(v)}>
          <Icon name="download" decorative className="icon-sm" /> Document
        </button>
      </li>
    );
  };

  return (
    <div className="card p-5 mb-4">
      <div className="flex items-baseline justify-between gap-4 mb-1">
        <h3 className="text-[14px] font-semibold text-ink">Documents</h3>
        <span className="text-[11.5px] text-ink-3">
          {countLabel(quote.length, 'version')}
          {vars.length ? ` · ${countLabel(vars.length, 'variation schedule')}` : ''}
          {bills.length ? ` · ${countLabel(bills.length, 'invoice')}` : ''}
        </span>
      </div>
      <p className="text-[12.5px] text-ink-3 leading-relaxed mb-2">
        Sending the quote writes a version and keeps the document it produced. Opening one prints
        exactly what it said at the time, not what the job says now. Amendments made since the last
        send are listed below it, and the client cannot see them.
      </p>
      {quote.length ? <ul className="mt-2">{quote.map(row)}</ul> : null}
      {unsent(pendingQuote, W.currentVersion(w, 'quote'), 'Send the quote to put these in front of them.')}
      {vars.length || pendingVars.length ? (
        <>
          <div className="text-[11.5px] uppercase tracking-wide text-ink-3 font-semibold mt-5 mb-1">
            Variation schedule
          </div>
          <ul>{vars.map(row)}</ul>
          {unsent(
            pendingVars,
            W.currentVersion(w, 'variation'),
            'Send the variations to put these in front of them.',
          )}
        </>
      ) : null}
      {bills.length ? (
        <>
          <div className="text-[11.5px] uppercase tracking-wide text-ink-3 font-semibold mt-5 mb-1">
            Deposit and invoice
          </div>
          <p className="text-[12px] text-ink-3 leading-relaxed mb-1">
            The deposit invoice is written when the deposit lands and is issued paid. The final invoice is
            written when the job is invoiced and bills the contract less the deposit, by number. Payment is
            stamped on the document it settles.
          </p>
          <ul>{bills.map(billRow)}</ul>
        </>
      ) : null}
    </div>
  );
}

function HistoryTab({ w }: { w: W.Wof }) {
  const h = (w.history || []).slice().reverse();
  if (!h.length) {
    return <EmptyState title="No history" body="Nothing has happened to this WOF yet." />;
  }

  return (
    <>
    <DocumentsCard w={w} />
    <div className="card p-5">
      <ol className="relative border-l border-surface-line ml-2 space-y-5">
        {h.map((e, i) => {
          const st = W.stage(e.stage) || W.TERMINAL[e.stage as W.TerminalId] || { label: e.stage };
          // `by` is a manager id for operator actions and `client` for anything
          // done in the client portal, where the name comes from `byName`.
          const who = managerById(e.by)?.name || e.byName;
          const fromClient = e.by === 'client';
          return (
            <li key={i} className="pl-5 relative">
              <span
                className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full"
                style={{ background: TONE_HEX[STAGE_TONE[e.stage] || 'neutral'] }}
              />
              <div className="flex flex-wrap items-baseline gap-2 mb-0.5">
                <span className="text-[13.5px] font-semibold text-ink">{st.label}</span>
                <span className="text-[11.5px] text-ink-3">
                  {fmtDateFull(e.at)}
                  {fmtTime(e.at) ? ` · ${fmtTime(e.at)}` : ''}
                </span>
                {who ? <span className="text-[11.5px] text-ink-3">· {who}</span> : null}
                {fromClient ? (
                  <span className="pill" style={{ background: TONE_BG.info, color: TONE_HEX.info }}>
                    <Icon name="building" decorative className="icon-sm" />
                    Client portal
                  </span>
                ) : null}
              </div>
              <div className="text-[13px] text-ink-2 leading-relaxed">{e.note}</div>
              {e.overrides ? (
                <div className="mt-1.5 text-[12px] leading-relaxed" style={{ color: TONE_HEX.atRisk }}>
                  Continued past {e.overrides.length} warning{e.overrides.length > 1 ? 's' : ''}:{' '}
                  {e.overrides.join(' ')}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
    </>
  );
}


/* ------------------------------------------------------------- header facts */

/**
 * The job at a glance, under its title: reference, client, venue, when, who
 * runs it and its tier — each one labelled. It used to be a single grey line
 * joined by dots, which read as one blur of text; an ops manager scanning for
 * "where and when" should not have to parse a sentence to find it.
 *
 * The tier sits here rather than among the action buttons: it is what this job
 * IS, not something you do to it — the same control as on the staffing screen.
 */
function WofFacts({ w }: { w: W.Wof }) {
  const client = clientById(w.clientId);
  const fact = (label: string, value: ReactNode, icon?: string) => (
    <Fact label={label} icon={icon}>{value}</Fact>
  );

  return (
    <Facts className="mt-2.5">
      {fact('Reference', <span className="font-mono text-[13px] text-accent">{w.ref}</span>)}
      {fact(
        'Client',
        client ? (
          ROLES.can('clients.view') ? (
            <Link to={`/clients/${client.id}`} className="text-ink no-underline hover:text-accent hover:underline truncate">
              {client.name}
            </Link>
          ) : (
            <span className="truncate">{client.name}</span>
          )
        ) : (
          <span className="text-ink-3 font-normal italic">Not set</span>
        ),
        'building',
      )}
      {fact(
        'Venue',
        w.venue ? (
          <span className="truncate">{w.venue}</span>
        ) : (
          <span className="font-normal italic" style={{ color: TONE_HEX.atRisk }}>Venue not set</span>
        ),
        'mapPin',
      )}
      {fact('When', <span className="tabular-nums whitespace-nowrap">{fmtRange(w.start, w.end)}</span>, 'calendar')}
      {fact('Manager', <ManagerChip id={w.ownerId} />)}
      {fact('Tier', <WofTierControl wof={w} />)}
    </Facts>
  );
}

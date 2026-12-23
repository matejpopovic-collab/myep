/* ============================================================================
   RAISE A WOF FOR SOMETHING ALREADY ON THE CALENDAR
   ----------------------------------------------------------------------------
   The short form, for a date somebody has scheduled or an event built in
   Staffing. Shared by the calendar and the pipeline's first column so the same
   entry is raised the same way from both.
   ========================================================================== */

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Modal } from '@/components/Modal';
import { useToast } from '@/components/Toast';
import { JOB_TYPES, MANAGERS, client as clientById, jobType } from '@/data/db';
import { fmtDate, fmtRange } from '@/lib/format';
import * as ROLES from '@/lib/roles';
import * as SD from '@/lib/standarddocs';
import * as W from '@/lib/wof';
import * as WINDOW from '@/lib/wofwindow';

export function RaiseWofDialog({ r, onClose }: { r: W.CalendarRow; onClose: () => void }) {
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
    }, ROLES.actingActor());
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

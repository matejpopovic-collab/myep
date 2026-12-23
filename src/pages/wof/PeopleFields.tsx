/* ============================================================================
   RESPONSIBLE PEOPLE — asked for when a work order is raised
   ----------------------------------------------------------------------------
   The same six slots, under the same names, as the Event info tab. Shared by
   both raise dialogs so a job started from the calendar is not raised with
   fewer people on it than one started from the pipeline. Only the owner is
   required; the rest can be filled in later on Event info.
   ========================================================================== */

import { MANAGERS, TEAM, TEAM_BANDS } from '@/data/db';
import * as W from '@/lib/wof';

export function PeopleFields({
  ownerId,
  onOwner,
  people,
  onPeople,
}: {
  ownerId: string;
  onOwner: (id: string) => void;
  people: W.ResponsiblePeople;
  onPeople: (next: W.ResponsiblePeople) => void;
}) {
  return (
    <fieldset className="min-w-0 rounded-lg border border-surface-line px-4 pt-3 pb-4">
      <legend className="px-1.5 -ml-1.5 text-[13px] font-semibold text-ink">Responsible people</legend>
      <p className="text-[11.5px] text-ink-3 mb-3">
        Who owns the job and who to call for each part of it. You can fill in the rest later on Event info.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">
            WOF owner <span className="text-status-critical">*</span>
          </span>
          <select className="field" value={ownerId} onChange={(e) => onOwner(e.target.value)}>
            {MANAGERS.filter((m) => m.id !== 'm-fd' || m.id === ownerId).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} — {m.role}
              </option>
            ))}
          </select>
        </label>
        {W.RESPONSIBLE_ROLES.map((r) => (
          <label key={r.key} className="block min-w-0">
            <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">{r.label}</span>
            <select
              className="field"
              value={people[r.key] || ''}
              onChange={(e) => onPeople({ ...people, [r.key]: e.target.value || null })}
            >
              <option value="">— Not assigned —</option>
              {TEAM_BANDS.map((band) => (
                <optgroup key={band} label={band}>
                  {TEAM.filter((t) => t.band === band && (t.active || t.id === people[r.key])).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} — {t.role}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

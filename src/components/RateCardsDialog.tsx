/* ==========================================================================
   Edit the rate cards' percentages.

   A card is a markup on cost, and every account on it is priced from that one
   number — so this dialog is gated on `charges.edit` (the published table),
   never `clients.rates`. It says, per card, how many accounts move and what a
   worked example costs before and after, because "+10% → +12%" on its own
   does not tell anyone what they are about to charge.

   Nothing already quoted moves: each line froze its rate when it was priced.
   ========================================================================== */

import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { useToast } from '@/components/Toast';
import { CHARGES, RATE_CARDS, pctText } from '@/data/db';
import { countLabel, fmtDate, money } from '@/lib/format';
import { CARD_HUE, hue } from '@/lib/hues';
import { CARD_COLUMN } from '@/data/labour';
import * as RATES from '@/lib/rates';

/** A labour role to show the arithmetic on — the first live one on the card. */
function exampleCharge() {
  return CHARGES.find((c) => !c.retired && c.kind === 'staff' && c.labour) || null;
}

export function RateCardsDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(RATE_CARDS.map((c) => [c.id, pctText(c.markup)])),
  );
  const ex = exampleCharge();
  const exRow = ex ? RATES.labourFor(ex.id, 'nlw') : null;
  const exCost = exRow?.cost ?? null;
  /* What the example role would charge on this card at `pct` — the sheet's own
     typed figure while the card holds the sheet's markup, as pricing does. */
  const exCharge = (cardId: string, pct: number): number =>
    exRow && Math.abs(pct / 100 - RATES.sheetMarkup(cardId)) < 1e-9
      ? exRow[CARD_COLUMN[cardId] || 'a']
      : Math.round((exCost ?? 0) * (1 + pct / 100) * 100) / 100;

  const parsed = Object.fromEntries(
    RATE_CARDS.map((c) => [c.id, draft[c.id].trim() === '' ? NaN : Number(draft[c.id])]),
  ) as Record<string, number>;
  const problems = Object.fromEntries(RATE_CARDS.map((c) => [c.id, RATES.markupProblem(parsed[c.id])]));
  const moved = RATE_CARDS.filter((c) => !problems[c.id] && Math.abs(parsed[c.id] / 100 - c.markup) > 1e-9);
  const anyProblem = RATE_CARDS.some((c) => problems[c.id]);
  const order = RATE_CARDS.map((c) => parsed[c.id]);
  const outOfOrder = !anyProblem && order.some((v, i) => i > 0 && v < order[i - 1]);
  const anyOffSheet = RATE_CARDS.some((c) => RATES.cardEdited(c.id));
  const last = RATES.cardChanges()[0];

  const save = () => {
    const r = RATES.setCardMarkups(Object.fromEntries(moved.map((c) => [c.id, parsed[c.id]])));
    if (!r.ok) return toast(r.reason || 'That did not work.', { tone: 'critical' });
    toast(
      moved.length === 1
        ? `${moved[0].label} is now cost plus ${pctText(parsed[moved[0].id] / 100)}%.`
        : `${moved.length} rate cards updated.`,
      { tone: 'healthy' },
    );
    onClose();
  };

  const reset = () => {
    setDraft(Object.fromEntries(RATE_CARDS.map((c) => [c.id, pctText(RATES.sheetMarkup(c.id))])));
  };

  return (
    <Modal
      title="Edit rate card percentages"
      width={600}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!moved.length || anyProblem} onClick={save}>
            {moved.length ? `Save ${countLabel(moved.length, 'card')}` : 'Save'}
          </button>
        </>
      }
    >
      <p className="text-[13px] text-ink-2 leading-relaxed mb-4">
        Each card is a markup on cost. Changing one re-prices every line on it that has not been separately
        agreed — for every account on that card, from the next quote. Jobs already quoted keep the rate they
        were quoted at, and will offer a re-price line by line.
      </p>

      <div className="flex flex-col gap-2.5">
        {RATE_CARDS.map((rc) => {
          const h = hue(CARD_HUE[rc.id] ?? 'navy');
          const v = parsed[rc.id];
          const bad = problems[rc.id];
          const changed = moved.includes(rc);
          const accounts = RATES.accountsOnCard(rc.id);
          return (
            <div key={rc.id} className="card overflow-hidden">
              <span aria-hidden className="block h-1 w-full" style={{ background: h.bar }} />
              <div className="p-3 grid gap-3 items-center" style={{ gridTemplateColumns: '1fr 120px' }}>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold" style={{ color: h.fg }}>{rc.label}</div>
                  <div className="text-[11.5px] text-ink-3 mt-0.5">
                    {countLabel(accounts, 'account')} priced from it
                    {` · sheet: +${pctText(RATES.sheetMarkup(rc.id))}%`}
                    {changed ? (
                      <>
                        {' · '}
                        <strong className="text-ink-2">
                          +{pctText(rc.markup)}% → +{pctText(v / 100)}%
                        </strong>
                      </>
                    ) : null}
                  </div>
                  {ex && exCost != null && !bad ? (
                    <div className="text-[11.5px] text-ink-3 mt-0.5 tabular-nums">
                      {ex.name}: {money(exCost)} cost →{' '}
                      <span className="text-ink-2 font-medium">{money(exCharge(rc.id, v))}</span>
                      {' '}per {ex.unit}
                    </div>
                  ) : null}
                </div>
                <label className="block">
                  <span className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Markup %</span>
                  <input
                    className="field tabular-nums"
                    type="number"
                    inputMode="decimal"
                    step="0.5"
                    min={RATES.MARKUP_MIN * 100}
                    max={RATES.MARKUP_MAX * 100}
                    aria-invalid={!!bad}
                    aria-label={`${rc.label} markup on cost, percent`}
                    value={draft[rc.id]}
                    onChange={(e) => setDraft((d) => ({ ...d, [rc.id]: e.target.value }))}
                  />
                </label>
              </div>
              {bad ? <p className="text-[11.5px] text-status-critical px-3 pb-2.5 -mt-1">{bad}</p> : null}
            </div>
          );
        })}
      </div>

      {outOfOrder ? (
        <p className="text-[11.5px] text-ink-3 mt-3 leading-relaxed">
          Caution: the cards are no longer in ascending order — a card further right now charges less than
          the one before it. That is allowed, but check it is what you meant.
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-3 mt-4">
        <p className="text-[11.5px] text-ink-3 leading-relaxed">
          {last
            ? `Last changed ${fmtDate(last.at)} by ${last.by}: ${RATE_CARDS.find((c) => c.id === last.cardId)?.label} +${pctText(last.from)}% → +${pctText(last.to)}%.`
            : 'All three cards are on the 2027 labour sheet’s percentages.'}
        </p>
        {anyOffSheet ? (
          <button type="button" className="btn btn-secondary btn-sm whitespace-nowrap" onClick={reset}>
            Back to sheet
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

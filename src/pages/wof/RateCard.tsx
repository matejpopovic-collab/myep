/* ============================================================================
   WOF — RATE CARD
   ----------------------------------------------------------------------------
   Which of the three cards this job is priced from. It starts on the client's
   own card and can be moved for this job alone — a short-notice one-off goes
   out on Premium without touching anything else the account has.

   The three cards are all on show, each with what THIS quote comes to on it,
   because that is the question being asked. A menu and an Apply button would
   hide both the choices and the answer. Picking one opens the line-by-line
   before anything moves.

   Fixed once the client signs, like the wage framework above it.
   ========================================================================== */

import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Modal } from '@/components/Modal';
import { useToast } from '@/components/Toast';
import { CARD_RATE_NAME } from '@/data/labour';
import { RATE_CARDS, client as clientById, markupLabel, pctText, rateCard } from '@/data/db';
import { countLabel, money } from '@/lib/format';
import { CARD_HUE, hue } from '@/lib/hues';
import * as RATES from '@/lib/rates';
import * as ROLES from '@/lib/roles';
import * as W from '@/lib/wof';
import * as WAGES from '@/lib/wages';

const signed = (n: number, currency: 'GBP' | 'EUR') =>
  `${n >= 0 ? '+' : '−'}${money(Math.abs(n), { currency })}`;

export function RateCardRow({ w }: { w: W.Wof }) {
  const toast = useToast();
  const [moving, setMoving] = useState<string | null>(null);
  const card = W.jobCard(w);
  const h = hue(CARD_HUE[card.id] ?? 'navy');
  const usual = RATES.clientCard(w.clientId);
  const client = clientById(w.clientId)?.name || 'this client';
  const currency = WAGES.currencyOf(W.wageFramework(w));

  const fixed = W.rateCardBlock(w);
  // Two capabilities: pricing the quote, and deciding which card somebody is on.
  const denial = ROLES.denial('wof.quote') || ROLES.denial('clients.rates');
  const block = fixed || denial;

  const priced = W.quoteLines(w).length > 0;
  const total = W.quoteValue(w);
  const strays = W.rateCardPreview(w, card.id);

  return (
    <section
      className="card mb-4 overflow-hidden"
      style={{ borderLeft: `4px solid ${h.solid}` }}
      aria-label="Rate card"
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
        {/* Which card */}
        <div className="flex items-center gap-3 min-w-0 flex-1" style={{ minWidth: 240 }}>
          <span
            className="inline-flex items-center justify-center shrink-0 rounded-lg"
            style={{ width: 40, height: 40, background: h.chip, color: h.fg }}
          >
            <Icon name="tagging" decorative />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Rate card</div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-[16px] font-bold text-ink leading-tight">{card.label}</span>
              <span
                className="text-[11px] font-bold rounded-[4px] px-1.5 py-0.5 whitespace-nowrap"
                style={{ background: h.chip, color: h.fg }}
              >
                {CARD_RATE_NAME[card.id]}
              </span>
            </div>
            <div className="text-[12px] text-ink-3 mt-0.5">
              Cost plus {pctText(card.markup)}% ·{' '}
              {card.id === usual.id ? `${client}’s usual card` : `this job only, ${client} is usually ${usual.label}`}
            </div>
          </div>
        </div>

        {/* The three cards, and what this quote comes to on each */}
        {fixed ? (
          <p className="text-[12px] text-ink-3 leading-snug" style={{ maxWidth: 260 }}>{fixed}</p>
        ) : (
          <div className="w-full lg:w-auto">
            <div role="group" aria-label="Rate card for this job" className="grid grid-cols-3 gap-2">
              {RATE_CARDS.map((rc) => {
                const on = rc.id === card.id;
                const c = hue(CARD_HUE[rc.id] ?? 'navy');
                const value = on ? total : W.quoteValueOnCard(w, rc.id);
                return (
                  <button
                    key={rc.id}
                    type="button"
                    aria-pressed={on}
                    disabled={!!block && !on}
                    title={block || undefined}
                    onClick={() => (on || block ? undefined : setMoving(rc.id))}
                    className={`rounded-lg px-2.5 sm:px-3 py-2 text-left align-top transition-colors lg:min-w-[136px] ${
                      on ? 'cursor-default' : block ? 'cursor-not-allowed opacity-60' : 'hover:bg-surface-hover'
                    }`}
                    style={{
                      border: `1px solid ${on ? c.solid : 'var(--surface-line)'}`,
                      background: on ? c.bg : undefined,
                      boxShadow: on ? `0 0 0 1px ${c.solid}` : undefined,
                    }}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold" style={{ color: on ? c.fg : 'var(--ink)' }}>
                        {rc.label}
                      </span>
                      {on ? (
                        <span className="hidden sm:inline-flex" style={{ color: c.fg }}>
                          <Icon name="check" decorative className="icon-sm" />
                        </span>
                      ) : null}
                    </span>
                    <span className="flex flex-wrap gap-x-2 text-[12px] text-ink-3 tabular-nums mt-0.5">
                      <span>{markupLabel(rc)}</span>
                      {priced ? (
                        <span className="font-semibold text-ink-2">{money(value, { pence: false, currency })}</span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
            {denial ? <p className="text-[11.5px] text-ink-3 mt-1.5 leading-snug">{denial}</p> : null}
          </div>
        )}
      </div>

      {/* Lines priced before the client or the job moved card. Said, never
          silently corrected — moving them moves the price. */}
      {strays.length ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 border-t"
          style={{ borderColor: 'var(--surface-line)' }}
        >
          <span className="text-[12.5px] text-ink-2">
            {countLabel(strays.length, 'line')} on this quote {strays.length === 1 ? 'was' : 'were'} priced from
            another card.
          </span>
          {block ? null : (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMoving(card.id)}>
              Review and move to {card.label}
            </button>
          )}
        </div>
      ) : null}

      {moving ? (
        <MoveCard
          w={w}
          to={moving}
          onClose={() => setMoving(null)}
          onDone={(msg, tone) => {
            setMoving(null);
            toast(msg, { tone });
          }}
        />
      ) : null}
    </section>
  );
}

function MoveCard({
  w,
  to,
  onClose,
  onDone,
}: {
  w: W.Wof;
  to: string;
  onClose: () => void;
  onDone: (msg: string, tone: 'healthy' | 'critical') => void;
}) {
  const target = rateCard(to);
  const currency = WAGES.currencyOf(W.wageFramework(w));
  const plan = W.rateCardPreview(w, to);
  const before = W.quoteValue(w);
  const after = W.quoteValueOnCard(w, to);
  const held = W.quoteLines(w).filter((l) => l.snap?.basis === 'client').length;
  const client = clientById(w.clientId)?.name || 'this client';

  return (
    <Modal
      title={`Price this job on the ${target.label} card?`}
      width={540}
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
              const r = W.setJobCard(w, to);
              if (!r.ok) return onDone(r.reason || 'The rate card could not be changed.', 'critical');
              onDone(
                `${w.ref} is priced on the ${target.label} card${
                  r.moved ? `. ${countLabel(r.moved, 'line')} re-priced, ${signed(r.delta || 0, currency)}` : ''
                }.`,
                'healthy',
              );
            }}
          >
            Use {target.label}
          </button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-2 leading-relaxed mb-3">
        {CARD_RATE_NAME[to]}, cost plus {pctText(target.markup)}%. This changes {w.ref} only; {client}’s own card and
        their other jobs stay as they are.
      </p>

      {plan.length ? (
        <>
          <div className="well p-3 mb-3" style={{ maxHeight: 240, overflowY: 'auto' }}>
            {plan.map((p) => (
              <div key={p.line.id} className="flex items-baseline justify-between gap-3 py-0.5">
                <span className="text-[12.5px] text-ink-2 truncate">{p.line.description}</span>
                <span className="text-[12.5px] tabular-nums text-ink-2 whitespace-nowrap">
                  {money(p.before, { currency })} → <strong className="text-ink">{money(p.after, { currency })}</strong>
                </span>
              </div>
            ))}
          </div>
          <div className="well p-3 mb-3 flex items-center justify-between gap-3">
            <span className="text-[13px] text-ink-2">Quote total</span>
            <span className="text-right">
              <span className="block text-[15px] font-bold text-ink tabular-nums">
                {money(before, { currency })} → {money(after, { currency })}
              </span>
              <span className="block text-[12px] text-ink-3 tabular-nums">{signed(after - before, currency)}</span>
            </span>
          </div>
        </>
      ) : (
        <p className="text-[12.5px] text-ink-3 mb-3">
          No price on this quote moves. Lines added from now on are priced on the {target.label} card.
        </p>
      )}

      {held || W.quoteSent(w) ? (
        <p className="text-[12px] text-ink-3 leading-relaxed">
          {held ? `${countLabel(held, 'line')} at a rate agreed with ${client} ${held === 1 ? 'stays' : 'stay'} put. ` : ''}
          {W.quoteSent(w) ? 'The client has been sent this quote, so it will show as amended until you re-send it.' : ''}
        </p>
      ) : null}
    </Modal>
  );
}

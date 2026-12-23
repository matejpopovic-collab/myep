/* ============================================================================
   CLIENT RECORD — the account, on a page of its own
   ----------------------------------------------------------------------------
   Clicking a client used to open a 580px modal with three tabs in it. That was
   fine while a client was a name, a code and a list of tags. It stopped being
   fine the moment the account started carrying things you have to READ against
   each other — what they pay, what they have signed, what expires next month,
   what they have on with us right now. A modal is a place to answer one
   question and leave; this is a place to look something up.

   So it is a route, `/clients/:id`, which also buys the three things a modal
   structurally cannot:

     · a URL. "Send me the Jockey Club's record" is now a link, not a
       description of which list to scroll.
     · a back button that means what it says.
     · room for the rate table, which is 40 rows wide and was never going to
       fit beside a postcode field.

   The register still deep-links in with `?id=`; that now redirects here rather
   than opening a dialog over the list, so there is one way to see a client and
   not two that drift.
   ========================================================================== */

import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Icon } from '@/components/Icon';
import { Breadcrumb, EmptyState, Fact, Facts, Kpi, Pill } from '@/components/primitives';
import { ConfirmDestructive, MenuButton, Modal } from '@/components/Modal';
import { ManagerChip, StagePill } from '@/components/wof-ui';
import { useToast } from '@/components/Toast';
import { TONE_BG, TONE_HEX } from '@/lib/status';
import { countLabel, fmtRange, money } from '@/lib/format';
import { coverageTone, eventCoverage } from '@/lib/coverage';
import {
  CLIENT_DEPARTMENTS, CLIENT_REGIONS, CLIENT_TYPES, EMPLOYEES, EVENTS, LEGAL_STRUCTURES, MANAGERS,
  PAYMENT_METHODS, SERVICE_TYPES, TAGS, client as clientById, manager as managerById,
  markupLabel,
} from '@/data/db';
import type { Client } from '@/data/types';
import * as CLIENT_STORE from '@/lib/clients';
import * as FILES from '@/lib/clientfiles';
import * as RATES from '@/lib/rates';
import * as ROLES from '@/lib/roles';
import * as W from '@/lib/wof';
import {
  useClientDocsVersion, useClientsVersion, usePortalUsersVersion, useRatesVersion, useWofVersion,
} from '@/lib/useStore';
import RatesTab from './client/RatesTab';
import DocumentsTab from './client/DocumentsTab';
import PortalTab from './client/PortalTab';
import HistoryTab from './client/HistoryTab';
import * as PU from '@/lib/portalusers';

type Tab = 'details' | 'requirements' | 'rates' | 'documents' | 'work' | 'portal' | 'history';

const TAB_IDS: Tab[] = (
  ['details', 'requirements', 'rates', 'documents', 'work', 'portal', 'history'] as Tab[]
).filter((t) => t !== 'requirements' || CLIENT_STORE.CLIENT_REQUIREMENTS_VISIBLE);

export default function ClientDetailPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  useClientsVersion();
  useRatesVersion();
  useClientDocsVersion();
  useWofVersion();
  usePortalUsersVersion();

  const asked = params.get('tab') as Tab | null;
  const [tab, setTab] = useState<Tab>(asked && TAB_IDS.includes(asked) ? asked : 'details');
  const [deleting, setDeleting] = useState(false);

  const c = clientById(id);
  // A deleted or mistyped id is a dead end, not a blank page pretending to be
  // a record. Back to the register, which can at least be searched.
  if (!c) return <Navigate to="/clients" replace />;

  const jobs = W.all().filter((w) => w.clientId === c.id);
  const live = jobs.filter((w) => !W.isTerminal(w.stage));
  const events = EVENTS.filter((e) => e.clientId === c.id);
  const docs = FILES.forClient(c.id);
  const chase = FILES.needsAttention(c.id);
  const card = RATES.clientCard(c.id);
  const agreed = RATES.clientPrices(c.id).length;
  const stale = RATES.staleAgreements(c.id).length;
  const owner = managerById(c.clientManagerId);
  const codeIssue = CLIENT_STORE.codeIssue(c);
  const portal = PU.summary(c.id);

  const go = (t: Tab) => {
    setTab(t);
    // The tab is in the URL so a link can point at the rates, not just at the
    // client. Replaced rather than pushed: five tabs should not mean five
    // presses of Back to leave one screen.
    setParams(t === 'details' ? {} : { tab: t }, { replace: true });
  };

  return (
    <>
      <Breadcrumb trail={[{ label: 'Clients', to: '/clients' }, { label: c.name }]} />

      {/* The account at a glance. A monogram so a page of forms has a face, the
          legal name under the trading one (they differ more often than not), and
          the facts every tab leans on as labelled fields rather than a sentence. */}
      <section className="card mb-5 overflow-hidden">
        <div className="h-1" style={{ background: c.status === 'active' ? TONE_HEX.healthy : TONE_HEX.neutral }} />
        <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-4 pb-4">
          <div className="flex items-center gap-4 min-w-0">
            <span
              className="avatar"
              aria-hidden="true"
              style={{ '--av-hue': `${monogramHue(c.id)}deg`, width: 56, height: 56, borderRadius: 14, fontSize: 20 } as React.CSSProperties}
            >
              {monogram(c.name)}
            </span>
            <div className="min-w-0">
              <h1 className="text-[24px] font-bold text-ink leading-tight tracking-tight flex flex-wrap items-center gap-2.5">
                {c.name}
                <Pill status={c.status} />
              </h1>
              <div className="text-[13px] text-ink-3 mt-0.5 truncate">
                {c.legalName && c.legalName !== c.name ? c.legalName : c.legalStructure || 'Client account'}
              </div>
            </div>
          </div>

        <div className="flex items-center gap-2">
          {ROLES.can('staffing.view') ? (
            <button type="button" className="btn btn-secondary" onClick={() => navigate(`/events?client=${c.id}`)}>
              <Icon name="events" decorative /> Their events
            </button>
          ) : null}
          <MenuButton
            label={`Actions for ${c.name}`}
            items={[
              { label: 'Agree a rate', icon: 'trendUp', onSelect: () => go('rates') },
              { label: 'File a document', icon: 'fileText', onSelect: () => go('documents') },
              '-',
              {
                label: c.status === 'active' ? 'Deactivate client' : 'Reactivate client',
                icon: c.status === 'active' ? 'ban' : 'checkCircle',
                disabled: !ROLES.can('clients.edit'),
                hint: ROLES.denial('clients.edit') || undefined,
                onSelect: () => {
                  const to = c.status === 'active' ? 'inactive' : 'active';
                  const r = CLIENT_STORE.updateClient(c.id, { status: to });
                  if (r.ok)
                    toast(`${c.name} ${to === 'active' ? 'reactivated' : 'deactivated'}.`, {
                      tone: to === 'active' ? 'healthy' : 'neutral',
                    });
                },
              },
              {
                label: 'Delete client',
                icon: 'trash',
                danger: true,
                disabled: !ROLES.can('clients.edit'),
                hint: ROLES.denial('clients.edit') || undefined,
                onSelect: () => setDeleting(true),
              },
            ]}
          />
        </div>
        </div>

        <div className="px-5 py-3.5 border-t border-surface-line-soft" style={{ background: 'var(--surface-high)' }}>
          <Facts>
            <Fact label="Code">
              <span className="font-mono text-[13px]">{c.code || 'No code'}</span>
              {/* The register flags junk codes inline; the record has to say the
                  same thing, or opening the account is how you lose the warning. */}
              {codeIssue ? (
                <span
                  className="pill tip"
                  tabIndex={0}
                  data-tip={codeIssue}
                  style={{ background: TONE_BG.atRisk, color: TONE_HEX.atRisk }}
                >
                  check
                </span>
              ) : null}
            </Fact>
            <Fact label="Event Type">
              {c.clientType ? c.clientType : <span className="text-ink-3 font-normal italic">Not set</span>}
            </Fact>
            <Fact label="EP Company Account">
              {c.department ? c.department : <span className="text-ink-3 font-normal italic">Not set</span>}
            </Fact>
            <Fact label="Client manager">
              {owner ? (
                <ManagerChip id={owner.id} />
              ) : (
                <span className="font-normal italic" style={{ color: TONE_HEX.atRisk }}>Unassigned</span>
              )}
            </Fact>
            <Fact label="Email" icon="mail">
              {c.email ? (
                <a href={`mailto:${c.email}`} className="text-accent no-underline hover:underline truncate">
                  {c.email}
                </a>
              ) : (
                <span className="text-ink-3 font-normal italic">Not set</span>
              )}
            </Fact>
            <Fact label="Portal">
              {/* Whether the client can get in at all, without opening the tab. */}
              <button
                type="button"
                className="no-underline hover:underline font-medium"
                style={{ color: portal.active ? undefined : TONE_HEX.atRisk }}
                onClick={() => go('portal')}
              >
                {portal.active
                  ? `${portal.active} user${portal.active === 1 ? '' : 's'}${portal.pending ? `, ${portal.pending} pending` : ''}`
                  : portal.pending
                    ? `${portal.pending} invite${portal.pending === 1 ? '' : 's'} pending`
                    : 'No access'}
              </button>
            </Fact>
          </Facts>
        </div>
      </section>

      <div className="flex flex-wrap gap-3 mb-5">
        <Kpi
          label="Live work"
          value={String(live.length)}
          sub={live.length ? money(live.reduce((s, w) => s + W.contractValue(w), 0)) : 'nothing on'}
          tone={live.length ? 'info' : 'neutral'}
        />
        <Kpi label="Events booked" value={String(events.length)} sub="in the staffing tool" tone="neutral" />
        <Kpi
          label="Rate card"
          value={card.label}
          sub={agreed ? `${countLabel(agreed, 'price')} agreed on top` : 'no agreed prices'}
          tone={stale ? 'atRisk' : 'neutral'}
        />
        <Kpi
          label="Documents"
          value={String(docs.length)}
          sub={chase.length ? `${chase.length} need attention` : docs.length ? 'all in date' : 'none filed'}
          tone={chase.length ? 'atRisk' : docs.length ? 'healthy' : 'neutral'}
        />
      </div>

      <div className="tabs mb-5" role="tablist">
        {(
          [
            ['details', 'Details'],
            ['requirements', `Requirements${c.tags.length ? ` (${c.tags.length})` : ''}`],
            ['rates', `Rates${agreed ? ` (${agreed})` : ''}`],
            ['documents', `Documents${docs.length ? ` (${docs.length})` : ''}`],
            ['work', `Work & events (${jobs.length + events.filter((ev) => !jobs.some((w) => w.eventId === ev.id)).length})`],
            ['portal', `Portal access${portal.total ? ` (${portal.active + portal.pending})` : ''}`],
            ['history', 'History'],
          ] as [Tab, string][]
        ).filter(([k]) => TAB_IDS.includes(k)).map(([k, l]) => (
          <button
            key={k}
            type="button"
            className="tab"
            role="tab"
            aria-selected={tab === k}
            onClick={() => go(k)}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'details' ? <DetailsTab key={c.id} c={c} /> : null}
      {tab === 'requirements' && CLIENT_STORE.CLIENT_REQUIREMENTS_VISIBLE ? <RequirementsTab key={c.id} c={c} /> : null}
      {tab === 'rates' ? <RatesTab c={c} onSaved={() => undefined} /> : null}
      {tab === 'documents' ? <DocumentsTab c={c} /> : null}
      {tab === 'work' ? <WorkTab c={c} /> : null}
      {tab === 'portal' ? <PortalTab c={c} /> : null}
      {tab === 'history' ? <HistoryTab c={c} /> : null}

      {deleting ? (
        <DeleteClient
          c={c}
          onClose={() => setDeleting(false)}
          onConfirm={() => {
            const name = c.name;
            PU.removeAllFor(c.id);
            CLIENT_STORE.removeClient(c.id);
            navigate('/clients');
            toast(`${name} deleted.`, { tone: 'neutral' });
          }}
        />
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ details */

function DetailsTab({ c }: { c: Client }) {
  const toast = useToast();

  /* Company */
  const [legalName, setLegalName] = useState(c.legalName ?? '');
  const [name, setName] = useState(c.name);
  const [companyNumber, setCompanyNumber] = useState(c.companyNumber ?? '');
  const [legalStructure, setLegalStructure] = useState<string>(c.legalStructure ?? '');

  /* Account (how EP runs the account — read across the app) */
  const [code, setCode] = useState(c.code);
  const [status, setStatus] = useState(c.status);
  const [email, setEmail] = useState(c.email);
  const [managerId, setManagerId] = useState(c.clientManagerId ?? '');
  const [department, setDepartment] = useState(c.department ?? '');
  const [clientType, setClientType] = useState(c.clientType ?? '');
  const [services, setServices] = useState<string[]>(c.serviceTypes ?? []);

  /* Registered address */
  const [regAddress, setRegAddress] = useState(c.regAddress ?? '');
  const [regAddress2, setRegAddress2] = useState(c.regAddress2 ?? '');
  const [regCity, setRegCity] = useState(c.regCity ?? '');
  const [regPostcode, setRegPostcode] = useState(c.regPostcode ?? '');

  /* Trading / operational address */
  const tradingMatches =
    !!c.regAddress &&
    (c.address ?? '') === (c.regAddress ?? '') &&
    (c.address2 ?? '') === (c.regAddress2 ?? '') &&
    (c.city ?? '') === (c.regCity ?? '') &&
    (c.postcode ?? '') === (c.regPostcode ?? '');
  const [tradingSame, setTradingSame] = useState(tradingMatches);
  const [address, setAddress] = useState(c.address ?? '');
  const [address2, setAddress2] = useState(c.address2 ?? '');
  const [city, setCity] = useState(c.city ?? '');
  const [region, setRegion] = useState(c.region ?? '');
  const [postcode, setPostcode] = useState(c.postcode ?? '');

  /* Billing */
  const [billingSameAs, setBillingSameAs] = useState<'registered' | 'trading' | 'other'>(c.billingSameAs ?? 'other');
  const [billAddress, setBillAddress] = useState(c.billAddress ?? '');
  const [billAddress2, setBillAddress2] = useState(c.billAddress2 ?? '');
  const [billCity, setBillCity] = useState(c.billCity ?? '');
  const [billPostcode, setBillPostcode] = useState(c.billPostcode ?? '');
  const [vatNumber, setVatNumber] = useState(c.vatNumber ?? '');
  const [termsDays, setTermsDays] = useState(String(c.termsDays ?? 30));
  const [creditLimit, setCreditLimit] = useState(String(c.creditLimit ?? 0));
  const [deposit, setDeposit] = useState(String(c.depositPolicy ?? 0));
  const [invoiceName, setInvoiceName] = useState(c.invoiceContactName ?? '');
  const [invoiceEmail, setInvoiceEmail] = useState(c.billingEmail ?? '');
  const [invoicePhone, setInvoicePhone] = useState(c.invoiceContactPhone ?? '');
  const [paymentMethod, setPaymentMethod] = useState<string>(c.paymentMethod ?? '');

  /* Bank */
  const [bankAccountName, setBankAccountName] = useState(c.bankAccountName ?? '');
  const [bankAccountNumber, setBankAccountNumber] = useState(c.bankAccountNumber ?? '');
  const [bankSortCode, setBankSortCode] = useState(c.bankSortCode ?? '');
  const [bankName, setBankName] = useState(c.bankName ?? '');
  const [bankBranch, setBankBranch] = useState(c.bankBranch ?? '');
  const [iban, setIban] = useState(c.iban ?? '');
  const [swift, setSwift] = useState(c.swift ?? '');

  const [notes, setNotes] = useState(c.notes ?? '');
  const [touched, setTouched] = useState(false);

  const S = CLIENT_STORE;
  const v = <T,>(x: T) => (touched ? x : null);
  const nameError = v(S.validateName(name, c.id));
  const codeError = v(S.validateCode(code, c.id));
  // An account that predates the required-email rule is not made unsaveable by
  // it; an edit only has to leave what is there valid.
  const emailError = v(S.validateEmail(email));
  const companyNumberError = v(S.validateCompanyNumber(companyNumber));
  const regPostcodeError = v(S.validatePostcode(regPostcode));
  const postcodeError = v(tradingSame ? null : S.validatePostcode(postcode));
  const billPostcodeError = v(billingSameAs === 'other' ? S.validatePostcode(billPostcode) : null);
  const vatError = v(S.validateVat(vatNumber));
  const invoiceEmailError = v(S.validateEmail(invoiceEmail));
  const sortCodeError = v(S.validateSortCode(bankSortCode));
  const accountNumberError = v(S.validateAccountNumber(bankAccountNumber));
  const ibanError = v(S.validateIban(iban));
  const swiftError = v(S.validateSwift(swift));
  const num = (s: string, min: number, max: number) => {
    const n = Number(s);
    return s.trim() !== '' && Number.isFinite(n) && n >= min && n <= max ? null : `${min}–${max.toLocaleString('en-GB')}`;
  };
  const termsError = v(num(termsDays, 0, 180));
  const creditError = v(num(creditLimit, 0, 10_000_000));
  const depositError = v(num(deposit, 0, 100));
  const issue = S.codeIssue(c);

  const save = () => {
    setTouched(true);
    if (num(termsDays, 0, 180) || num(creditLimit, 0, 10_000_000) || num(deposit, 0, 100)) {
      toast('Nothing was saved — the fields marked in red need fixing first.', { tone: 'critical' });
      return;
    }
    const t = (x: string) => x.trim() || null;
    const r = S.updateClient(c.id, {
      legalName: t(legalName),
      name,
      companyNumber: t(companyNumber),
      legalStructure: (legalStructure || null) as Client['legalStructure'],

      code, status, email,
      clientManagerId: managerId || null,
      department: department || null,
      clientType: clientType || null,
      serviceTypes: services,

      regAddress: t(regAddress),
      regAddress2: t(regAddress2),
      regCity: t(regCity),
      regPostcode: t(regPostcode),

      // "Same as registered" is stored as a copy, not a pointer: quotes print
      // the trading address, and they should not change under a sent document
      // because someone later corrected the registered office.
      address: tradingSame ? t(regAddress) : t(address),
      address2: tradingSame ? t(regAddress2) : t(address2),
      city: tradingSame ? t(regCity) : t(city),
      region: region || null,
      postcode: tradingSame ? t(regPostcode) : t(postcode),

      billingSameAs: billingSameAs === 'other' ? null : billingSameAs,
      billAddress: t(billAddress),
      billAddress2: t(billAddress2),
      billCity: t(billCity),
      billPostcode: t(billPostcode),
      vatNumber: t(vatNumber),
      termsDays: Math.round(Number(termsDays)),
      creditLimit: Number(creditLimit),
      depositPolicy: Number(deposit),
      invoiceContactName: t(invoiceName),
      billingEmail: t(invoiceEmail),
      invoiceContactPhone: t(invoicePhone),
      paymentMethod: (paymentMethod || null) as Client['paymentMethod'],

      bankAccountName: t(bankAccountName),
      bankAccountNumber: t(bankAccountNumber),
      bankSortCode: t(bankSortCode),
      bankName: t(bankName),
      bankBranch: t(bankBranch),
      iban: t(iban),
      swift: t(swift),

      notes: t(notes),
    });
    toast(
      r.ok ? `${name} saved.` : 'Nothing was saved — the fields marked in red need fixing first.',
      { tone: r.ok ? 'healthy' : 'critical' },
    );
  };

  /* The side panel reads the form as typed, so it answers "what will this
     account look like if I save" — not what was true before the edit. */
  const card = RATES.clientCard(c.id);
  const exposure = W.all()
    .filter((w) => w.clientId === c.id && !W.isTerminal(w.stage))
    .reduce((sum, w) => sum + W.contractValue(w), 0);
  const limitN = Number(creditLimit) || 0;
  const used = limitN > 0 ? exposure / limitN : exposure > 0 ? Infinity : 0;
  const usedTone = used > 1 ? 'critical' : used > 0.8 ? 'atRisk' : 'healthy';
  const checklist: { label: string; done: boolean; at: string }[] = [
    { label: 'Full legal name', done: !!legalName.trim(), at: 'cd-company' },
    { label: 'Company number', done: !!companyNumber.trim(), at: 'cd-company' },
    { label: 'Registered address', done: !!regAddress.trim() && !!regPostcode.trim(), at: 'cd-registered' },
    { label: 'VAT number', done: !!vatNumber.trim(), at: 'cd-billing' },
    { label: 'Invoice contact email', done: !!invoiceEmail.trim(), at: 'cd-billing' },
    { label: 'Payment method', done: !!paymentMethod, at: 'cd-billing' },
    { label: 'Bank details', done: (!!bankAccountNumber.trim() && !!bankSortCode.trim()) || !!iban.trim(), at: 'cd-bank' },
    { label: 'Client manager', done: !!managerId, at: 'cd-account' },
  ];
  const doneCount = checklist.filter((x) => x.done).length;
  const pct = Math.round((doneCount / checklist.length) * 100);
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="flex flex-wrap items-start gap-5">
    <div className="card p-6 flex-1 min-w-0" style={{ flexBasis: 520 }}>
      <div className="grid gap-3.5">
        {/* ------------------------------------------------------- company */}
        <Section title="Company" first icon="building" id="cd-company" />
        <div className="grid grid-cols-2 gap-3">
          <F label="Full legal name" hint="Company or individual — who the contract is with.">
            <input className="field" placeholder="e.g. Festival Republic Ltd" value={legalName} onChange={(e) => setLegalName(e.target.value)} />
          </F>
          <F label="Trading name" hint="If different. This is the name shown across EP Hub." error={nameError}>
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
          </F>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <F label="Registered company number" hint="Companies House." error={companyNumberError}>
            <input
              className="field font-mono"
              placeholder="Not set"
              value={companyNumber}
              maxLength={10}
              onChange={(e) => setCompanyNumber(e.target.value.toUpperCase())}
            />
          </F>
          <F label="Legal structure">
            <select className="field" value={legalStructure} onChange={(e) => setLegalStructure(e.target.value)}>
              <option value="">Not set</option>
              {LEGAL_STRUCTURES.map((x) => (
                <option key={x} value={x}>{x}</option>
              ))}
            </select>
          </F>
        </div>

        {/* ------------------------------------------------------ addresses */}
        <Section title="Registered address" hint="For legal notices." icon="mapPin" id="cd-registered" />
        <AddressFields
          line1={regAddress} setLine1={setRegAddress}
          line2={regAddress2} setLine2={setRegAddress2}
          city={regCity} setCity={setRegCity}
          postcode={regPostcode} setPostcode={setRegPostcode}
          postcodeError={regPostcodeError}
        />

        <Section title="Trading / operational address" hint="Printed on quotes." icon="mapPin" id="cd-trading" />
        <label className="flex items-center gap-2.5 text-[13px] text-ink cursor-pointer -mt-1">
          <input type="checkbox" checked={tradingSame} onChange={(e) => setTradingSame(e.target.checked)} />
          Same as registered address
        </label>
        {tradingSame ? null : (
          <AddressFields
            line1={address} setLine1={setAddress}
            line2={address2} setLine2={setAddress2}
            city={city} setCity={setCity}
            postcode={postcode} setPostcode={setPostcode}
            postcodeError={postcodeError}
          />
        )}
        <div className="grid grid-cols-2 gap-3">
          <F label="Province/Region">
            <select className="field" value={region} onChange={(e) => setRegion(e.target.value)}>
              <option value="">Not set</option>
              {CLIENT_REGIONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </F>
        </div>

        {/* -------------------------------------------------------- billing */}
        <Section title="Billing" icon="fileText" id="cd-billing" />
        <F label="Billing address">
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-ink">
            {(
              [
                ['registered', 'Same as registered'],
                ['trading', 'Same as trading'],
                ['other', 'Different address'],
              ] as const
            ).map(([k, l]) => (
              <label key={k} className="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="billingSameAs" checked={billingSameAs === k} onChange={() => setBillingSameAs(k)} />
                {l}
              </label>
            ))}
          </div>
        </F>
        {billingSameAs === 'other' ? (
          <AddressFields
            line1={billAddress} setLine1={setBillAddress}
            line2={billAddress2} setLine2={setBillAddress2}
            city={billCity} setCity={setBillCity}
            postcode={billPostcode} setPostcode={setBillPostcode}
            postcodeError={billPostcodeError}
          />
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <F label="VAT number" error={vatError}>
            <input className="field font-mono" placeholder="e.g. GB123456789" value={vatNumber} onChange={(e) => setVatNumber(e.target.value.toUpperCase())} />
          </F>
          <F label="Preferred payment method">
            <select className="field" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
              <option value="">Not set</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </F>
        </div>

        <div className="text-[12.5px] font-medium text-ink-2 -mb-1.5">Credit terms</div>
        <div className="grid grid-cols-3 gap-3">
          <F label="Payment terms (days)" error={termsError} small>
            <input className="field tabular-nums" inputMode="numeric" value={termsDays} onChange={(e) => setTermsDays(e.target.value)} />
          </F>
          <F label="Credit limit (£)" error={creditError} small>
            <input className="field tabular-nums" inputMode="numeric" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
          </F>
          <F label="Deposit on signing (%)" error={depositError} small>
            <input className="field tabular-nums" inputMode="numeric" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
          </F>
        </div>

        <div className="text-[12.5px] font-medium text-ink-2 -mb-1.5">Invoice contact</div>
        <div className="grid grid-cols-3 gap-3">
          <F label="Name" small>
            <input className="field" placeholder="Not set" value={invoiceName} onChange={(e) => setInvoiceName(e.target.value)} />
          </F>
          <F label="Email" error={invoiceEmailError} small>
            <input className="field" type="email" placeholder="Not set" value={invoiceEmail} onChange={(e) => setInvoiceEmail(e.target.value)} />
          </F>
          <F label="Phone" small>
            <input className="field" type="tel" placeholder="Not set" value={invoicePhone} onChange={(e) => setInvoicePhone(e.target.value)} />
          </F>
        </div>

        {/* ----------------------------------------------------------- bank */}
        <Section title="Bank details" icon="layers" id="cd-bank" />
        <F label="Bank account name">
          <input className="field" placeholder="As it appears on the account" value={bankAccountName} onChange={(e) => setBankAccountName(e.target.value)} />
        </F>
        <div className="grid grid-cols-2 gap-3">
          <F label="Account number" error={accountNumberError}>
            <input className="field font-mono" inputMode="numeric" maxLength={10} placeholder="8 digits" value={bankAccountNumber} onChange={(e) => setBankAccountNumber(e.target.value)} />
          </F>
          <F label="Sort code" error={sortCodeError}>
            <input className="field font-mono" inputMode="numeric" maxLength={8} placeholder="00-00-00" value={bankSortCode} onChange={(e) => setBankSortCode(e.target.value)} />
          </F>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <F label="Bank name">
            <input className="field" placeholder="Not set" value={bankName} onChange={(e) => setBankName(e.target.value)} />
          </F>
          <F label="Branch">
            <input className="field" placeholder="Not set" value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} />
          </F>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <F label="IBAN" hint="If international." error={ibanError}>
            <input className="field font-mono" placeholder="Not set" value={iban} onChange={(e) => setIban(e.target.value.toUpperCase())} />
          </F>
          <F label="SWIFT / BIC" hint="If international." error={swiftError}>
            <input className="field font-mono" maxLength={11} placeholder="Not set" value={swift} onChange={(e) => setSwift(e.target.value.toUpperCase())} />
          </F>
        </div>

        {/* -------------------------------------------------------- account */}
        <Section title="Account" hint="How EP runs this client." icon="users" id="cd-account" />
        <div className="grid grid-cols-2 gap-3">
          <F label="Code" error={codeError} hint={codeError ? undefined : issue ?? '2–5 uppercase letters, unique.'} hintTone={issue ? 'atRisk' : undefined}>
            <input className="field font-mono" value={code} maxLength={5} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          </F>
          <F label="Status">
            <select className="field" value={status} onChange={(e) => setStatus(e.target.value as Client['status'])}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </F>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <F label="Client manager">
            <select className="field" value={managerId} onChange={(e) => setManagerId(e.target.value)}>
              <option value="">Unassigned</option>
              {MANAGERS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} — {m.role}
                </option>
              ))}
            </select>
          </F>
          <F label="General email" error={emailError}>
            <input className="field" type="email" value={email} placeholder="Not set" onChange={(e) => setEmail(e.target.value)} />
          </F>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <F label="EP Company Account">
            <select className="field" value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="">Not set</option>
              {CLIENT_DEPARTMENTS.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </F>
          <F label="Event Type">
            <select className="field" value={clientType} onChange={(e) => setClientType(e.target.value)}>
              <option value="">Not set</option>
              {CLIENT_TYPES.map((x) => (
                <option key={x} value={x}>{x}</option>
              ))}
            </select>
          </F>
        </div>
        <div>
          <div className="block text-[12.5px] font-medium text-ink-2 mb-1.5">Service types</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
            {SERVICE_TYPES.map((s) => (
              <label
                key={s.id}
                className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-surface-hover cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={services.includes(s.id)}
                  onChange={(e) =>
                    setServices((list) => (e.target.checked ? [...list, s.id] : list.filter((x) => x !== s.id)))
                  }
                />
                <span className="text-[13px] text-ink">{s.label}</span>
              </label>
            ))}
          </div>
        </div>

        <F label="Notes">
          <textarea className="field" rows={3} placeholder="Not set" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </F>

        <div className="flex justify-end pt-1">
          <button type="button" className="btn btn-primary" {...ROLES.gate('clients.edit')} onClick={save}>
            Save changes
          </button>
        </div>
      </div>
    </div>

    {/* ------------------------------------------------------- side panel */}
    <aside className="grid gap-4 shrink-0 sticky top-4" style={{ width: 320 }}>
      <div className="card p-4">
        <div className="flex items-baseline justify-between">
          <div className="text-[13.5px] font-semibold text-ink">Account profile</div>
          <div className="text-[13px] font-bold tabular-nums" style={{ color: TONE_HEX[pct === 100 ? 'healthy' : pct >= 60 ? 'info' : 'atRisk'] }}>
            {pct}%
          </div>
        </div>
        <div className="h-1.5 rounded-full mt-2 overflow-hidden" style={{ background: 'var(--surface-line-soft)' }}>
          <div
            className="h-full rounded-full"
            style={{ width: `${pct}%`, background: TONE_HEX[pct === 100 ? 'healthy' : pct >= 60 ? 'info' : 'atRisk'] }}
          />
        </div>
        <div className="text-[12px] text-ink-3 mt-1.5">
          {doneCount === checklist.length
            ? 'Everything finance needs to invoice is on file.'
            : `${checklist.length - doneCount} thing${checklist.length - doneCount === 1 ? '' : 's'} missing before finance can invoice cleanly.`}
        </div>
        <ul className="mt-3 grid gap-0.5">
          {checklist.map((x) => (
            <li key={x.label}>
              <button
                type="button"
                className="w-full flex items-center gap-2 px-1.5 py-1 rounded-md text-left hover:bg-surface-hover"
                onClick={() => jump(x.at)}
              >
                <span
                  className="inline-flex items-center justify-center rounded-full shrink-0"
                  style={{
                    width: 16, height: 16,
                    background: x.done ? TONE_BG.healthy : 'transparent',
                    color: x.done ? TONE_HEX.healthy : TONE_HEX.atRisk,
                    border: x.done ? 'none' : `1.5px solid ${TONE_HEX.atRisk}`,
                  }}
                >
                  {x.done ? <Icon name="check" decorative className="icon-sm" /> : null}
                </span>
                <span className={`text-[12.5px] ${x.done ? 'text-ink-3' : 'text-ink font-medium'}`}>{x.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="card p-4">
        <div className="text-[13.5px] font-semibold text-ink mb-3">Commercial terms</div>
        <div className="grid grid-cols-3 gap-2 text-center">
          {(
            [
              ['Terms', `${termsDays || '—'}`, 'days'],
              ['Deposit', `${deposit || '0'}%`, 'on signing'],
              ['Rate card', card.label, markupLabel(card)],
            ] as const
          ).map(([l, v2, sub]) => (
            <div key={l} className="well px-2 py-2">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-ink-3">{l}</div>
              <div className="text-[15px] font-bold text-ink tabular-nums mt-0.5 truncate">{v2}</div>
              <div className="text-[11px] text-ink-3">{sub}</div>
            </div>
          ))}
        </div>

        <div className="mt-4">
          <div className="text-[12px] font-medium text-ink-2">Credit used by live work</div>
          <div className="text-[12.5px] tabular-nums text-ink-3 mt-0.5">
            <strong className="text-ink">{money(exposure)}</strong> of {limitN ? money(limitN) : 'no limit set'}
          </div>
          <div className="h-2 rounded-full mt-1.5 overflow-hidden" style={{ background: 'var(--surface-line-soft)' }}>
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.min(100, Math.round((Number.isFinite(used) ? used : 1) * 100))}%`, background: TONE_HEX[usedTone] }}
            />
          </div>
          {used > 1 ? (
            <div className="text-[12px] mt-1.5 font-medium" style={{ color: TONE_HEX.critical }}>
              Over the limit by {money(exposure - limitN)}.
            </div>
          ) : used > 0.8 ? (
            <div className="text-[12px] mt-1.5 font-medium" style={{ color: TONE_HEX.atRisk }}>
              Close to the limit — {money(limitN - exposure)} left.
            </div>
          ) : null}
        </div>
      </div>

      <div className="card p-4">
        <div className="text-[13.5px] font-semibold text-ink mb-2.5">Invoice contact</div>
        {invoiceName.trim() || invoiceEmail.trim() || invoicePhone.trim() ? (
          <div className="grid gap-1.5 text-[13px]">
            {invoiceName.trim() ? <div className="font-medium text-ink">{invoiceName}</div> : null}
            {invoiceEmail.trim() ? (
              <a href={`mailto:${invoiceEmail}`} className="flex items-center gap-1.5 text-accent no-underline hover:underline min-w-0">
                <Icon name="mail" decorative className="icon-sm shrink-0" />
                <span className="truncate">{invoiceEmail}</span>
              </a>
            ) : null}
            {invoicePhone.trim() ? (
              <a href={`tel:${invoicePhone}`} className="flex items-center gap-1.5 text-ink-2 no-underline hover:underline">
                <Icon name="phone" decorative className="icon-sm shrink-0" />
                {invoicePhone}
              </a>
            ) : null}
          </div>
        ) : (
          <button type="button" className="text-[12.5px] text-accent hover:underline" onClick={() => jump('cd-billing')}>
            Add who receives the invoices
          </button>
        )}
      </div>
    </aside>
    </div>
  );
}

/* Small layout pieces for the details form — one label/hint/error pattern so
   thirty-odd fields cannot drift into five slightly different ones. */

function Section({ title, hint, first, icon, id }: { title: string; hint?: string; first?: boolean; icon?: string; id?: string }) {
  return (
    <div id={id} className={`scroll-mt-4 ${first ? '' : 'border-t border-surface-line-soft pt-5 mt-3'}`}>
      <div className="flex items-center gap-2.5">
        {icon ? (
          <span
            className="inline-flex items-center justify-center rounded-md shrink-0"
            style={{ width: 26, height: 26, background: TONE_BG.info, color: TONE_HEX.info }}
          >
            <Icon name={icon} decorative className="icon-sm" />
          </span>
        ) : null}
        <div className="text-[13.5px] font-semibold text-ink">
          {title}
          {hint ? <span className="text-[12px] font-normal text-ink-3 ml-2">{hint}</span> : null}
        </div>
      </div>
    </div>
  );
}

function F({
  label, hint, error, hintTone, small, children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  hintTone?: 'atRisk';
  small?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className={`block font-medium text-ink-2 mb-1.5 ${small ? 'text-[12px]' : 'text-[12.5px]'}`}>{label}</span>
      {children}
      {error ? (
        <span className="block text-[11.5px] text-status-critical mt-1">{error}</span>
      ) : hint ? (
        <span className="block text-[11.5px] text-ink-3 mt-1" style={hintTone ? { color: TONE_HEX[hintTone] } : undefined}>
          {hint}
        </span>
      ) : null}
    </label>
  );
}

function AddressFields(p: {
  line1: string; setLine1: (v: string) => void;
  line2: string; setLine2: (v: string) => void;
  city: string; setCity: (v: string) => void;
  postcode: string; setPostcode: (v: string) => void;
  postcodeError: string | null;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <F label="Address line 1">
          <input className="field" placeholder="Building and street" value={p.line1} onChange={(e) => p.setLine1(e.target.value)} />
        </F>
        <F label="Address line 2">
          <input className="field" value={p.line2} onChange={(e) => p.setLine2(e.target.value)} />
        </F>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <F label="Town / city">
          <input className="field" value={p.city} onChange={(e) => p.setCity(e.target.value)} />
        </F>
        <F label="Postcode" error={p.postcodeError}>
          <input className="field" value={p.postcode} onChange={(e) => p.setPostcode(e.target.value.toUpperCase())} />
        </F>
      </div>
    </>
  );
}

/* ------------------------------------------------------------- requirements */

function RequirementsTab({ c }: { c: Client }) {
  const toast = useToast();
  const [tags, setTags] = useState<string[]>(c.tags);
  const dirty = tags.length !== c.tags.length || tags.some((t) => !c.tags.includes(t));

  return (
    <div className="card p-5" style={{ maxWidth: 720 }}>
      <p className="text-[13.5px] text-ink-2 leading-relaxed mb-4">
        Default requirements apply to <strong>every event {c.name} books</strong>. Only staff holding all of
        them can be assigned or receive a callout. Individual events can add more on top.
      </p>
      <div className="grid gap-1.5">
        {TAGS.map((t) => (
          <label
            key={t.id}
            className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-surface-hover cursor-pointer"
          >
            <input
              type="checkbox"
              checked={tags.includes(t.id)}
              onChange={(e) =>
                setTags((list) => (e.target.checked ? [...list, t.id] : list.filter((x) => x !== t.id)))
              }
            />
            <span className="text-[13.5px] text-ink flex-1">{t.label}</span>
            <span className="text-[11.5px] text-ink-3">
              {EMPLOYEES.filter((e) => e.tags.includes(t.id)).length} staff hold this
            </span>
          </label>
        ))}
      </div>
      <div className="flex justify-end pt-4">
        <button
          type="button"
          className="btn btn-primary"
          {...ROLES.gate('clients.edit')}
          disabled={!dirty || !ROLES.can('clients.edit')}
          onClick={() => {
            const r = CLIENT_STORE.updateClient(c.id, { tags });
            if (r.ok) toast(`Requirements saved for ${c.name}.`, { tone: 'healthy' });
          }}
        >
          Save requirements
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- the work */

function WorkTab({ c }: { c: Client }) {
  const jobs = W.all()
    .filter((w) => w.clientId === c.id)
    .sort((a, b) => +new Date(b.start) - +new Date(a.start));
  const events = EVENTS.filter((e) => e.clientId === c.id);

  return (
    <>
      <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-2">Work orders</div>
      {jobs.length ? (
        <table className="tbl mb-6">
          <thead>
            <tr>
              <th>Job</th>
              <th>Stage</th>
              <th>Dates</th>
              <th style={{ textAlign: 'right' }}>Contract value</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((w) => (
              <tr key={w.id}>
                <td>
                  <Link to={`/wofs/${w.id}`} className="text-[13.5px] text-ink no-underline hover:underline">
                    {w.title}
                  </Link>
                  <div className="text-[11.5px] text-ink-3 font-mono">{w.ref || w.id}</div>
                </td>
                <td>
                  <StagePill wof={w} />
                </td>
                <td className="text-[12.5px] text-ink-2">{fmtRange(w.start, w.end)}</td>
                <td style={{ textAlign: 'right' }} className="tabular-nums text-ink">
                  {money(W.contractValue(w))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="mb-6">
          <EmptyState title="No work orders" body="Nothing has been quoted for this account yet." />
        </div>
      )}

      <div className="text-[11px] font-bold uppercase tracking-wider text-ink-3 mb-2">Events</div>
      {events.length ? (
        <div className="grid gap-1.5">
          {events.map((e) => {
            const cov = eventCoverage(e);
            const tone = coverageTone(cov, e.start, e.end);
            return (
              <Link
                key={e.id}
                to={`/events/${e.id}`}
                className="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-surface-raised border border-surface-line-soft no-underline hover:border-surface-line"
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-[13.5px] text-ink truncate">{e.name}</span>
                  <span className="block text-[11.5px] text-ink-3">
                    {fmtRange(e.start, e.end, e.allDay)}
                  </span>
                </span>
                <span className="text-[13px] font-bold tabular-nums" style={{ color: TONE_HEX[tone] }}>
                  {cov.filled}/{cov.required}
                </span>
              </Link>
            );
          })}
        </div>
      ) : (
        <EmptyState title="No events booked" body="Nothing for this client is in the staffing tool." />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ delete */
/*
   Unchanged in substance from the register's version, and deliberately so: the
   rule that live work cannot be orphaned belongs to the act, not to the screen
   the act was started from.
*/

function DeleteClient({ c, onClose, onConfirm }: { c: Client; onClose: () => void; onConfirm: () => void }) {
  const { events, wofs, live } = CLIENT_STORE.clientCommitments(c.id);

  if (live > 0) {
    return (
      <Modal
        title={`Cannot delete “${c.name}”`}
        onClose={onClose}
        footer={
          <button type="button" className="btn btn-secondary" data-close onClick={onClose}>
            Close
          </button>
        }
      >
        <p className="text-[13.5px] text-ink-2 leading-relaxed">
          They have <strong className="text-ink">{countLabel(live, 'live work order')}</strong> on the go
          {events ? ` and ${countLabel(events, 'event')} in the staffing tool` : ''}. Deleting the account
          would leave that work pointing at nothing.
        </p>
        <p className="text-[13px] text-ink-2 leading-relaxed mt-3">
          Close or complete the jobs first. If you only want to stop new work coming in, set the account to{' '}
          <strong className="text-ink">Inactive</strong> instead — it keeps the history and takes them out of
          the client picker.
        </p>
      </Modal>
    );
  }

  return (
    <ConfirmDestructive
      title={`Delete “${c.name}”?`}
      confirmLabel="Delete client"
      typeToConfirm={c.name}
      onClose={onClose}
      onConfirm={onConfirm}
      message={
        wofs ? (
          <>
            This client has <strong>{countLabel(wofs, 'closed work order')}</strong> on record. Deleting
            removes the account; the history stays but will no longer name them. This cannot be undone.
          </>
        ) : (
          'This permanently removes the client record, its rate agreements and its documents. This cannot be undone.'
        )
      }
    />
  );
}

/* ----------------------------------------------------------------- monogram */

/** "All England Club" -> "AE"; "AELTC" -> "AE"; one word -> its first two letters. */
function monogram(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] ?? '?').slice(0, 2).toUpperCase();
}

/** A stable hue per account, so the same client always wears the same colour. */
function monogramHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return h;
}

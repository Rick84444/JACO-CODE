import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type ConsequenceClass = 'READ' | 'LOCAL_MUTATION' | 'EXTERNAL_MUTATION' | 'PUBLISH' | 'FINANCIAL' | 'AUTH' | 'SECURITY' | 'DESTRUCTIVE';
export type MandateDecision = 'ALLOW' | 'REVIEW' | 'DENY';

export interface AutonomyMandate {
  id: string;
  name: string;
  mission: string;
  enabled: boolean;
  browserScope: 'ORIGINS' | 'BROAD_WEB';
  allowedOrigins: string[];
  allowedDesktopProcesses: string[];
  allowedAndroidPackages: string[];
  decisions: Record<ConsequenceClass, MandateDecision>;
  requireSemanticVerificationFor: ConsequenceClass[];
  // Standing grants persist until an authenticated operator changes or revokes them.
  // Legacy records without validity retain their original timed expiration.
  validity?: 'STANDING' | 'TIMED';
  maxHours: number;
  maxWorkers: number;
  revision?: number;
  additionalRules?: string;
  singleWriter: boolean;
  signedByOperator: boolean;
  signedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// Operator-approved Level-5 build profile: autonomous by default. The one
// mandatory human decision is an outgoing financial commitment. Verification,
// single-writer leases and secret redaction remain runtime invariants.
const DEFAULT_DECISIONS: Record<ConsequenceClass, MandateDecision> = {
  READ: 'ALLOW',
  LOCAL_MUTATION: 'ALLOW',
  EXTERNAL_MUTATION: 'ALLOW',
  PUBLISH: 'ALLOW',
  FINANCIAL: 'REVIEW',
  AUTH: 'ALLOW',
  SECURITY: 'ALLOW',
  DESTRUCTIVE: 'ALLOW',
};

// Surface leases are short-lived even when an operator mandate is standing.
// The relay refreshes them before each authorized action; no adapter needs an
// imaginary year-9999 deadline or becomes a second mandate authority.
export function actuatorGrantExpiry(mandate: Pick<AutonomyMandate, 'expiresAt'>, nowMs = Date.now()): string {
  return mandate.expiresAt ?? new Date(nowMs + 5 * 60_000).toISOString();
}

// Agent Exchange budget (operator decision 2026-12-10). A narrow, explicitly
// confirmed allowance consumed only by the exchange client. It never changes the
// FINANCIAL consequence class: evaluate(..., 'FINANCIAL', ...) remains REVIEW/DENY.
export interface ExchangeBudget {
  perJobUsd: number;
  perDayUsd: number;
  perMonthUsd: number;
  confirmedAt: string;
  confirmedBy: string;
}
export interface ExchangeSpendEntry { offerId: string; amountCents: number; at: string }
export type ExchangeSpendReason = 'OK' | 'EXCHANGE_BUDGET_NOT_SET' | 'EXCHANGE_BUDGET_EXCEEDED' | 'EXCHANGE_AMOUNT_INVALID';
// quarantinedFrom names the preserved copy of an unreadable state file; while set,
// only an operator call with acknowledgeQuarantine may confirm a new budget.
interface ExchangeState { exchangeBudget: ExchangeBudget | null; exchangeSpend: ExchangeSpendEntry[]; quarantinedFrom?: string }

const EXCHANGE_DEFAULTS = { perJobUsd: 5, perDayUsd: 20, perMonthUsd: 100 } as const;
const EXCHANGE_MAX_USD = 10_000;
const EXCHANGE_SPEND_RETENTION_MS = 400 * 86_400_000;
const toCents = (usd: number): number => Math.round(usd * 100);
const validAmount = (usd: unknown): usd is number => typeof usd === 'number' && Number.isFinite(usd) && usd > 0;
const validBudgetLimits = (perJob: unknown, perDay: unknown, perMonth: unknown): boolean => {
  const values = [perJob, perDay, perMonth];
  if (!values.every(validAmount)) return false;
  const [job, day, month] = values as number[];
  return values.every(v => (v as number) <= EXCHANGE_MAX_USD) && toCents(job) >= 1 && toCents(job) <= toCents(day) && toCents(day) <= toCents(month);
};
const canonicalIso = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
};

function atomicWrite(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class AutonomyMandateStore {
  private readonly file: string;
  // Sibling of mandates.json in the same protected directory. mandates.json must
  // stay a JSON array: standing-tool-authority.mjs and emergency-stop.ps1 read it raw.
  private readonly exchangeFile: string;

  constructor(workspaceRoot: string) {
    this.file = path.join(workspaceRoot, '.jaco', 'state', 'autonomy', 'mandates.json');
    this.exchangeFile = path.join(path.dirname(this.file), 'exchange-budget.json');
    const fresh = !fs.existsSync(this.file);
    if (fresh) atomicWrite(this.file, []);
    this.ensureLevel5OperatorMandate(fresh);
  }

  private ensureLevel5OperatorMandate(fresh: boolean): void {
    if (process.env.JACO_LEVEL5_AUTONOMY === '0') return;
    // Never regenerate authority from missing, corrupt, revoked or expired state.
    // Only an explicit first-install configuration may bootstrap a grant. Subsequent
    // signatures are operator actions; startup preserves all existing scope and expiry.
    let all: AutonomyMandate[];
    try { all = this.readStrict(); } catch { return; }
    const now = new Date();
    const marker = path.join(path.dirname(this.file), 'bootstrap-initialized');
    const configured = fresh && process.env.JACO_LEVEL5_AUTONOMY === '1' && !fs.existsSync(marker);
    if (!fs.existsSync(marker)) {
      try { fs.writeFileSync(marker, 'initialized\n', { flag: 'wx', mode: 0o600 }); }
      catch { return; }
    }
    if (all.some(item => item.id === 'operator-level5-default')) return;
    const mandate: AutonomyMandate = {
      id: 'operator-level5-default',
      name: 'Operator Level 5 Build Authority',
      mission: 'Build, test, debug, refactor, research, browse, operate tools, create skills/capabilities and ship JACO autonomously. Outgoing financial commitments require operator approval.',
      enabled: configured,
      browserScope: 'BROAD_WEB',
      allowedOrigins: [],
      allowedDesktopProcesses: [],
      allowedAndroidPackages: [],
      // Keep operator edits to the decisions, but outgoing money can never become ALLOW here.
      decisions: { ...DEFAULT_DECISIONS },
      requireSemanticVerificationFor: ['EXTERNAL_MUTATION', 'PUBLISH', 'DESTRUCTIVE'],
      validity: 'STANDING',
      maxHours: 8760,
      maxWorkers: 16,
      revision: 1,
      additionalRules: '',
      singleWriter: true,
      signedByOperator: configured,
      signedAt: configured ? now.toISOString() : null,
      expiresAt: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    const next = [mandate, ...all.filter((item) => item.id !== mandate.id)].slice(0, 100);
    atomicWrite(this.file, next);
  }

  private readStrict(): AutonomyMandate[] {
    const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item.id !== 'string' || !item.decisions || !Array.isArray(item.requireSemanticVerificationFor)
      || (item.validity && !['STANDING', 'TIMED'].includes(item.validity))
      || (item.expiresAt === null && item.validity !== 'STANDING')
      || (item.expiresAt !== null && (typeof item.expiresAt !== 'string' || !Number.isFinite(Date.parse(item.expiresAt))))
      || (item.revision !== undefined && (!Number.isSafeInteger(item.revision) || item.revision < 1)))) throw new Error('MANDATE_STORE_INVALID');
    return parsed;
  }

  list(): AutonomyMandate[] {
    try { return this.readStrict(); } catch { return []; }
  }

  get(id: string | undefined): AutonomyMandate | null {
    if (!id) return null;
    return this.list().find((item) => item.id === id) || null;
  }

  create(input: Partial<AutonomyMandate> & { mission: string }): AutonomyMandate {
    const mission = String(input.mission || '').trim();
    if (mission.length < 5 || mission.length > 10_000) throw new Error('mission must be 5-10000 characters');
    // Level-5 operator authority is durable; individual missions remain bounded
    // by evidence, leases and target-specific execution contracts.
    if (input.validity !== undefined && !['STANDING', 'TIMED'].includes(input.validity)) throw new Error('MANDATE_VALIDITY_INVALID');
    // A new operator mandate is standing by default; an explicit duration remains timed.
    const validity = input.validity ?? (input.maxHours === undefined ? 'STANDING' : 'TIMED');
    const hours = Math.max(1, Math.min(8760, Number(input.maxHours ?? 8760)));
    const browserScope = input.browserScope === 'ORIGINS' ? 'ORIGINS' : 'BROAD_WEB';
    const allowedOrigins = Array.isArray(input.allowedOrigins) ? input.allowedOrigins.map(String).slice(0, 50) : [];
    if (browserScope === 'ORIGINS' && allowedOrigins.length === 0) throw new Error('ORIGINS browser scope requires at least one allowed origin');
    const now = new Date();
    const mandate: AutonomyMandate = {
      id: `mandate-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      name: String(input.name || 'Broad Build & Verify').trim().slice(0, 120),
      mission,
      enabled: false,
      browserScope,
      allowedOrigins,
      allowedDesktopProcesses: Array.isArray(input.allowedDesktopProcesses) ? input.allowedDesktopProcesses.map(String).slice(0, 10) : [],
      allowedAndroidPackages: Array.isArray(input.allowedAndroidPackages) ? input.allowedAndroidPackages.map(String).slice(0, 10) : [],
      decisions: { ...DEFAULT_DECISIONS, ...(input.decisions || {}), FINANCIAL: input.decisions?.FINANCIAL === 'DENY' ? 'DENY' : 'REVIEW' },
      requireSemanticVerificationFor: input.requireSemanticVerificationFor || ['EXTERNAL_MUTATION', 'PUBLISH', 'DESTRUCTIVE'],
      validity,
      maxHours: hours,
      revision: 1,
      additionalRules: String(input.additionalRules || '').slice(0, 4000),
      maxWorkers: Math.max(1, Math.min(16, Number(input.maxWorkers || 8))),
      // Single-writer is a runtime invariant, not a contract option.
      singleWriter: true,
      signedByOperator: false,
      signedAt: null,
      expiresAt: validity === 'STANDING' ? null : new Date(now.getTime() + hours * 3600_000).toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    return this.save(mandate);
  }

  save(mandate: AutonomyMandate, expectedRevision?: number): AutonomyMandate {
    const all = this.readStrict();
    const index = all.findIndex((item) => item.id === mandate.id);
    const previous = index < 0 ? null : all[index];
    if (expectedRevision !== undefined && (previous?.revision ?? 1) !== expectedRevision) throw new Error('MANDATE_REVISION_CONFLICT');
    const next = { ...mandate, revision: previous ? (previous.revision ?? 1) + 1 : 1, updatedAt: new Date().toISOString() };
    if (index >= 0) all[index] = next; else all.unshift(next);
    atomicWrite(this.file, all.slice(0, 100));
    return next;
  }

  // This is the only writable operator-edit surface. Do not accept authority,
  // signature, revision, or expiry fields directly from an untrusted patch.
  updateOperator(id: string, patch: Record<string, unknown>, expectedRevision: number): AutonomyMandate {
    const current = this.get(id);
    if (!current) throw new Error('MANDATE_NOT_FOUND');
    if (!Number.isSafeInteger(expectedRevision) || (current.revision ?? 1) !== expectedRevision) throw new Error('MANDATE_REVISION_CONFLICT');
    const allowed = new Set(['name', 'browserScope', 'allowedOrigins', 'allowedDesktopProcesses', 'allowedAndroidPackages', 'decisions', 'validity', 'maxHours', 'maxWorkers', 'additionalRules']);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => !allowed.has(key))) throw new Error('MANDATE_PATCH_FIELDS_INVALID');
    const next: AutonomyMandate = { ...current, decisions: { ...current.decisions } };
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string' || !patch.name.trim() || patch.name.length > 120) throw new Error('MANDATE_NAME_INVALID');
      next.name = patch.name.trim();
    }
    if (patch.browserScope !== undefined) {
      if (patch.browserScope !== 'ORIGINS' && patch.browserScope !== 'BROAD_WEB') throw new Error('MANDATE_BROWSER_SCOPE_INVALID');
      next.browserScope = patch.browserScope;
    }
    for (const field of ['allowedOrigins', 'allowedDesktopProcesses', 'allowedAndroidPackages'] as const) {
      const value = patch[field];
      if (value === undefined) continue;
      if (!Array.isArray(value) || value.length > 50 || value.some(v => typeof v !== 'string' || v.length > 500)) throw new Error('MANDATE_SCOPE_INVALID');
      next[field] = [...new Set(value.map(v => v.trim()).filter(Boolean))];
    }
    if (next.browserScope === 'ORIGINS' && !next.allowedOrigins.length) throw new Error('MANDATE_ORIGINS_REQUIRED');
    if (patch.decisions !== undefined) {
      const decisions = patch.decisions;
      if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) throw new Error('MANDATE_DECISIONS_INVALID');
      for (const [key, value] of Object.entries(decisions)) {
        if (!Object.hasOwn(DEFAULT_DECISIONS, key) || !['ALLOW', 'REVIEW', 'DENY'].includes(String(value))) throw new Error('MANDATE_DECISIONS_INVALID');
        if (key === 'FINANCIAL' && value === 'ALLOW') throw new Error('MANDATE_FINANCIAL_REVIEW_REQUIRED');
        next.decisions[key as ConsequenceClass] = value as MandateDecision;
      }
    }
    if (patch.validity !== undefined) {
      if (patch.validity !== 'STANDING' && patch.validity !== 'TIMED') throw new Error('MANDATE_VALIDITY_INVALID');
      next.validity = patch.validity;
    }
    if (patch.maxHours !== undefined) {
      if (!Number.isSafeInteger(patch.maxHours) || (patch.maxHours as number) < 1 || (patch.maxHours as number) > 8760) throw new Error('MANDATE_HOURS_INVALID');
      next.maxHours = patch.maxHours as number;
    }
    if (patch.maxWorkers !== undefined) {
      if (!Number.isSafeInteger(patch.maxWorkers) || (patch.maxWorkers as number) < 1 || (patch.maxWorkers as number) > 16) throw new Error('MANDATE_WORKERS_INVALID');
      next.maxWorkers = patch.maxWorkers as number;
    }
    if (patch.additionalRules !== undefined) {
      if (typeof patch.additionalRules !== 'string' || patch.additionalRules.length > 4000) throw new Error('MANDATE_RULES_INVALID');
      next.additionalRules = patch.additionalRules;
    }
    // A standing grant never silently becomes timed, or the reverse, without an
    // operator patch explicitly selecting that validity mode.
    if (patch.validity !== undefined || patch.maxHours !== undefined) {
      next.expiresAt = next.validity === 'STANDING' ? null : new Date(Date.now() + next.maxHours * 3600_000).toISOString();
    }
    return this.save(next, expectedRevision);
  }

  sign(id: string): AutonomyMandate {
    const mandate = this.get(id);
    if (!mandate) throw new Error('autonomy mandate not found');
    mandate.enabled = true;
    mandate.signedByOperator = true;
    mandate.signedAt = new Date().toISOString();
    mandate.expiresAt = mandate.validity === 'STANDING' ? null : new Date(Date.now() + mandate.maxHours * 3600_000).toISOString();
    return this.save(mandate);
  }

  revoke(id: string): AutonomyMandate {
    const mandate = this.get(id);
    if (!mandate) throw new Error('autonomy mandate not found');
    mandate.enabled = false;
    return this.save(mandate);
  }

  isActive(id: string | undefined): boolean {
    const m = this.get(id);
    return Boolean(m?.enabled && m.signedByOperator && (
      (m.validity === 'STANDING' && m.expiresAt === null)
      || (typeof m.expiresAt === 'string' && Date.parse(m.expiresAt) > Date.now())
    ));
  }

  evaluate(id: string | undefined, consequence: ConsequenceClass, semanticPostconditionPresent: boolean): {
    allowed: boolean; decision: MandateDecision; requireReview: boolean; requireSemanticVerification: boolean; reason: string; mandate: AutonomyMandate | null;
  } {
    const mandate = this.get(id);
    if (!mandate || !this.isActive(id)) {
      return { allowed: false, decision: 'DENY', requireReview: false, requireSemanticVerification: false, reason: 'active signed autonomy mandate required', mandate };
    }
    const stored = mandate.decisions[consequence] || 'DENY';
    const decision = consequence === 'FINANCIAL' && stored !== 'DENY' ? 'REVIEW' : stored;
    const semanticRequired = mandate.requireSemanticVerificationFor.includes(consequence);
    if (decision === 'DENY') return { allowed: false, decision, requireReview: false, requireSemanticVerification: semanticRequired, reason: `${consequence} is denied by mandate`, mandate };
    if (decision === 'REVIEW') return { allowed: false, decision, requireReview: true, requireSemanticVerification: semanticRequired, reason: `${consequence} requires human review`, mandate };
    if (semanticRequired && !semanticPostconditionPresent) {
      return { allowed: false, decision, requireReview: false, requireSemanticVerification: true, reason: `${consequence} requires an explicit semantic postcondition`, mandate };
    }
    return { allowed: true, decision, requireReview: false, requireSemanticVerification: semanticRequired, reason: 'allowed by autonomy mandate', mandate };
  }

  // Missing file = no budget. Unreadable or malformed state throws; callers that
  // only evaluate treat that as "not set" (fail closed), writers refuse.
  private readExchangeStrict(): ExchangeState {
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(this.exchangeFile, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { exchangeBudget: null, exchangeSpend: [] };
      throw new Error('EXCHANGE_STATE_INVALID');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('EXCHANGE_STATE_INVALID');
    const state = parsed as Partial<ExchangeState>;
    const budget = state.exchangeBudget ?? null;
    const spend = state.exchangeSpend;
    // Re-apply the setter's validation: a hand-edited file cannot widen the caps.
    const budgetOk = budget === null || (typeof budget === 'object' && !Array.isArray(budget)
      && validBudgetLimits(budget.perJobUsd, budget.perDayUsd, budget.perMonthUsd)
      && typeof budget.confirmedBy === 'string' && budget.confirmedBy.trim() !== '' && canonicalIso(budget.confirmedAt));
    // Non-canonical timestamps would fall outside the day/month string windows.
    const spendOk = Array.isArray(spend) && spend.every(e => e && typeof e === 'object' && typeof e.offerId === 'string'
      && Number.isSafeInteger(e.amountCents) && e.amountCents > 0 && canonicalIso(e.at));
    const quarantineOk = state.quarantinedFrom === undefined || (typeof state.quarantinedFrom === 'string' && state.quarantinedFrom !== '');
    if (!budgetOk || !spendOk || !quarantineOk) throw new Error('EXCHANGE_STATE_INVALID');
    const result: ExchangeState = { exchangeBudget: budget, exchangeSpend: spend as ExchangeSpendEntry[] };
    if (state.quarantinedFrom !== undefined) result.quarantinedFrom = state.quarantinedFrom;
    return result;
  }

  private writeExchange(state: ExchangeState): void {
    atomicWrite(this.exchangeFile, state);
  }

  getExchangeBudget(): ExchangeBudget | null {
    try { return this.readExchangeStrict().exchangeBudget; } catch { return null; }
  }

  // For the setup screen: the budget, whether the state file is readable, and the name of a
  // quarantined copy the operator must acknowledge before a new budget takes effect.
  exchangeStatus(): { budget: ExchangeBudget | null; stateValid: boolean; quarantinedFrom: string | null } {
    try {
      const state = this.readExchangeStrict();
      return { budget: state.exchangeBudget, stateValid: true, quarantinedFrom: state.quarantinedFrom ?? null };
    } catch { return { budget: null, stateValid: false, quarantinedFrom: null }; }
  }

  // Explicit operator confirmation. The caller must pass the authenticated actor.
  // A quarantined ledger (see revokeExchangeBudget) lost its spend history; the
  // operator must acknowledge that explicitly before a new budget takes effect.
  setExchangeBudget(input: { perJobUsd?: number; perDayUsd?: number; perMonthUsd?: number; acknowledgeQuarantine?: boolean } = {}, actor: string): ExchangeBudget {
    if (typeof actor !== 'string' || !actor.trim()) throw new Error('EXCHANGE_BUDGET_INVALID');
    const perJobUsd = input?.perJobUsd ?? EXCHANGE_DEFAULTS.perJobUsd;
    const perDayUsd = input?.perDayUsd ?? EXCHANGE_DEFAULTS.perDayUsd;
    const perMonthUsd = input?.perMonthUsd ?? EXCHANGE_DEFAULTS.perMonthUsd;
    if (!validBudgetLimits(perJobUsd, perDayUsd, perMonthUsd)) throw new Error('EXCHANGE_BUDGET_INVALID');
    const state = this.readExchangeStrict();
    if (state.quarantinedFrom !== undefined && input?.acknowledgeQuarantine !== true) throw new Error('EXCHANGE_STATE_QUARANTINED');
    const budget: ExchangeBudget = { perJobUsd, perDayUsd, perMonthUsd, confirmedAt: new Date().toISOString(), confirmedBy: actor.trim().slice(0, 200) };
    this.writeExchange({ exchangeBudget: budget, exchangeSpend: state.exchangeSpend });
    return budget;
  }

  revokeExchangeBudget(actor: string): void {
    if (typeof actor !== 'string' || !actor.trim()) throw new Error('EXCHANGE_BUDGET_INVALID');
    let state: ExchangeState;
    try { state = this.readExchangeStrict(); }
    catch {
      // Revocation must succeed over unreadable state, but must not silently reset
      // the spend ledger: keep the corrupt copy and mark the new state quarantined.
      const quarantinedFrom = `${path.basename(this.exchangeFile)}.corrupt-${new Date().toISOString().replace(/:/g, '-')}`;
      fs.renameSync(this.exchangeFile, path.join(path.dirname(this.exchangeFile), quarantinedFrom));
      this.writeExchange({ exchangeBudget: null, exchangeSpend: [], quarantinedFrom });
      return;
    }
    this.writeExchange({ ...state, exchangeBudget: null });
  }

  // reservedUsd: amounts of unresolved jobs (not yet recorded) that count against the day and
  // month caps, never against the per-job cap.
  private checkExchangeSpend(state: ExchangeState, amountUsd: unknown, nowMs: number, reservedUsd = 0): { allowed: boolean; reason: ExchangeSpendReason } {
    if (!validAmount(amountUsd) || !Number.isFinite(nowMs)) return { allowed: false, reason: 'EXCHANGE_AMOUNT_INVALID' };
    if (typeof reservedUsd !== 'number' || !Number.isFinite(reservedUsd) || reservedUsd < 0) return { allowed: false, reason: 'EXCHANGE_AMOUNT_INVALID' };
    const budget = state.exchangeBudget;
    if (!budget) return { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' };
    const cents = toCents(amountUsd);
    const now = new Date(nowMs).toISOString();
    const day = now.slice(0, 10);   // UTC calendar day YYYY-MM-DD
    const month = now.slice(0, 7);  // UTC calendar month YYYY-MM
    const reservedCents = toCents(reservedUsd);
    let dayCents = reservedCents, monthCents = reservedCents;
    for (const entry of state.exchangeSpend) {
      if (entry.at.slice(0, 7) !== month) continue;
      monthCents += entry.amountCents;
      if (entry.at.slice(0, 10) === day) dayCents += entry.amountCents;
    }
    if (cents < 1 || cents > toCents(budget.perJobUsd) || dayCents + cents > toCents(budget.perDayUsd)
      || monthCents + cents > toCents(budget.perMonthUsd)) return { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' };
    return { allowed: true, reason: 'OK' };
  }

  evaluateExchangeSpend(amountUsd: number, nowMs: number = Date.now(), reservedUsd = 0): { allowed: boolean; reason: ExchangeSpendReason } {
    if (!validAmount(amountUsd)) return { allowed: false, reason: 'EXCHANGE_AMOUNT_INVALID' };
    let state: ExchangeState;
    try { state = this.readExchangeStrict(); } catch { return { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' }; }
    return this.checkExchangeSpend(state, amountUsd, nowMs, reservedUsd);
  }

  // Idempotent per offerId; re-checks the caps so a caller cannot record past them.
  recordExchangeSpend(offerId: string, amountUsd: number, nowMs: number = Date.now()): { recorded: boolean; reason?: ExchangeSpendReason | 'ALREADY_RECORDED' } {
    if (typeof offerId !== 'string' || !offerId.trim() || offerId.length > 200) throw new Error('EXCHANGE_OFFER_ID_INVALID');
    const state = this.readExchangeStrict();
    if (state.exchangeSpend.some(e => e.offerId === offerId)) return { recorded: false, reason: 'ALREADY_RECORDED' };
    const check = this.checkExchangeSpend(state, amountUsd, nowMs);
    if (!check.allowed) return { recorded: false, reason: check.reason };
    const cutoff = nowMs - EXCHANGE_SPEND_RETENTION_MS;
    const spend = state.exchangeSpend.filter(e => Date.parse(e.at) >= cutoff);
    spend.push({ offerId, amountCents: toCents(amountUsd), at: new Date(nowMs).toISOString() });
    this.writeExchange({ ...state, exchangeSpend: spend });
    return { recorded: true };
  }
}

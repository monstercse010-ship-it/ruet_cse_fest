import { EVENT_TYPES, MONEY_TYPES } from './keywords.js';
import type {
  AgeBand,
  BankEvent,
  CustomerSegment,
  EntryMode,
  EventType,
  Rail,
  SessionState,
  Verdict,
} from './types.js';

const RAILS = new Set<Rail>(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const ENTRY_MODES = new Set<EntryMode>(['ONLINE', 'POS']);
const VERDICTS = new Set<Verdict>(['FRAUD', 'LEGIT']);
const SEGMENTS = new Set<CustomerSegment>([
  'STUDENT',
  'SALARIED',
  'BUSINESS',
  'ELDERLY',
  'EXPAT_FAMILY',
  'GENERAL',
]);
const AGE_BANDS = new Set<AgeBand>(['18-25', '26-35', '36-45', '46-59', '60+']);
const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const FRAUD_REASONS = new Set([
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
]);

export class ValidationError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Parses YYYY-MM-DDTHH:MM:SS+06:00 strictly into UTC epoch milliseconds.
 * Returns null if malformed or invalid calendar date/time.
 */
export function parseDhakaTimestamp(ts: unknown): number | null {
  if (typeof ts !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/.exec(ts);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day ||
    utcCheck.getUTCHours() !== hour ||
    utcCheck.getUTCMinutes() !== minute ||
    utcCheck.getUTCSeconds() !== second
  ) {
    return null;
  }
  return Date.UTC(year, month - 1, day, hour - 6, minute, second);
}

/**
 * Validates YYYY-MM-DD strictly. Returns UTC midnight ms for calendar day arithmetic.
 */
export function parseCalendarDate(d: unknown): number | null {
  if (typeof d !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return utc.getTime();
}

function requirePresent(obj: Record<string, unknown>, field: string): unknown {
  if (!(field in obj) || obj[field] === undefined || obj[field] === null) {
    throw new ValidationError(400, 'MISSING_FIELD');
  }
  return obj[field];
}

function requireKey(obj: Record<string, unknown>, field: string): unknown {
  if (!(field in obj) || obj[field] === undefined) {
    throw new ValidationError(400, 'MISSING_FIELD');
  }
  return obj[field];
}

function requireNonEmptyString(obj: Record<string, unknown>, field: string): string {
  const v = requirePresent(obj, field);
  if (typeof v !== 'string' || v.length === 0) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  return v;
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const v = requirePresent(obj, field);
  if (typeof v !== 'string') {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  return v;
}

function requireInt(
  obj: Record<string, unknown>,
  field: string,
  min = Number.MIN_SAFE_INTEGER
): number {
  const v = requirePresent(obj, field);
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  return v;
}

function requireBoolean(obj: Record<string, unknown>, field: string): boolean {
  const v = requirePresent(obj, field);
  if (typeof v !== 'boolean') {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  return v;
}

function requireTimestamp(obj: Record<string, unknown>, field: string): number {
  const v = requirePresent(obj, field);
  const ms = parseDhakaTimestamp(v);
  if (ms === null) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  return ms;
}

function validateCustomer(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireNonEmptyString(raw, 'id');
  const segment = requireString(raw, 'segment');
  if (!SEGMENTS.has(segment as CustomerSegment)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  const ageBand = requireString(raw, 'age_band');
  if (!AGE_BANDS.has(ageBand as AgeBand)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireInt(raw, 'account_age_days', 0);
  requireInt(raw, 'last_active_days', 0);
  requireInt(raw, 'avg_monthly_out', 0);
  requireString(raw, 'home_geo');
}

function validateCounterparty(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireNonEmptyString(raw, 'account_id');
  requireString(raw, 'bank');
  requireString(raw, 'name');
  const firstSeen = requireKey(raw, 'first_seen');
  if (firstSeen !== null && parseCalendarDate(firstSeen) === null) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
}

function validateBeneficiary(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireNonEmptyString(raw, 'account_id');
  requireString(raw, 'bank');
  requireString(raw, 'name');
}

function validateMerchant(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireNonEmptyString(raw, 'id');
  requireString(raw, 'category');
  requireString(raw, 'country');
}

function validateRuleset(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireString(raw, 'version');
  const def = requirePresent(raw, 'default');
  if (!isPlainObject(def)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  const defDecision = requireString(def, 'decision');
  if (!DECISIONS.has(defDecision)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  const defReason = requireString(def, 'reason');
  if (!FRAUD_REASONS.has(defReason)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  const rules = requirePresent(raw, 'rules');
  if (!Array.isArray(rules)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  for (const r of rules) {
    if (!isPlainObject(r)) {
      throw new ValidationError(400, 'INVALID_FIELD');
    }
    requireNonEmptyString(r, 'id');
    requireInt(r, 'priority');
    requireBoolean(r, 'enabled');
    requireString(r, 'text');
  }
}

function validateConfig(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  requireTimestamp(raw, 'night_start');
  requireTimestamp(raw, 'night_end');
  requireInt(raw, 'hold_capacity_per_hour', 0);
  requireInt(raw, 'gap_timeout_ms', 0);
  const accounts = requirePresent(raw, 'accounts');
  if (!Array.isArray(accounts)) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  for (const a of accounts) {
    if (!isPlainObject(a)) {
      throw new ValidationError(400, 'INVALID_FIELD');
    }
    requireNonEmptyString(a, 'account_id');
    requireNonEmptyString(a, 'customer_id');
    requireInt(a, 'balance', 0);
  }
  const rules = requirePresent(raw, 'rules');
  validateRuleset(rules);
}

function validateOptionalMemo(obj: Record<string, unknown>): void {
  if ('memo' in obj && obj.memo !== undefined && obj.memo !== null) {
    if (typeof obj.memo !== 'string') {
      throw new ValidationError(400, 'INVALID_FIELD');
    }
  }
}

export function parseAndValidateEventStructure(rawBody: string): {
  event: BankEvent;
  tsMs: number;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new ValidationError(400, 'MALFORMED_JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new ValidationError(400, 'MALFORMED_JSON');
  }

  requireNonEmptyString(parsed, 'session_id');
  requireInt(parsed, 'seq', 1);
  const rawType = requirePresent(parsed, 'type');
  if (typeof rawType !== 'string') {
    throw new ValidationError(400, 'INVALID_FIELD');
  }
  if (!EVENT_TYPES.has(rawType as EventType)) {
    throw new ValidationError(400, 'UNKNOWN_TYPE');
  }
  const tsMs = requireTimestamp(parsed, 'ts');
  const receivedMs = requireTimestamp(parsed, 'received_at');
  if (receivedMs < tsMs) {
    throw new ValidationError(400, 'INVALID_FIELD');
  }

  const eventType = rawType as EventType;

  switch (eventType) {
    case 'SESSION_START': {
      if ((parsed.seq as number) !== 1) {
        throw new ValidationError(400, 'INVALID_FIELD');
      }
      const cfg = requirePresent(parsed, 'config');
      validateConfig(cfg);
      break;
    }
    case 'SESSION_END': {
      break;
    }
    case 'RULES_UPDATE': {
      const rules = requirePresent(parsed, 'rules');
      validateRuleset(rules);
      break;
    }
    case 'ANALYST_VERDICT': {
      requireInt(parsed, 'ref_seq', 1);
      const verdict = requireString(parsed, 'verdict');
      if (!VERDICTS.has(verdict as Verdict)) {
        throw new ValidationError(400, 'INVALID_FIELD');
      }
      break;
    }
    case 'BENEFICIARY_ADD': {
      validateCustomer(requirePresent(parsed, 'customer'));
      validateBeneficiary(requirePresent(parsed, 'beneficiary'));
      break;
    }
    case 'BILL_PAY': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'account_id');
      requireInt(parsed, 'amount', 1);
      requireNonEmptyString(parsed, 'biller_category');
      break;
    }
    case 'CARD_TXN': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'account_id');
      requireInt(parsed, 'amount', 1);
      requireNonEmptyString(parsed, 'card_id');
      validateMerchant(requirePresent(parsed, 'merchant'));
      const entryMode = requireString(parsed, 'entry_mode');
      if (!ENTRY_MODES.has(entryMode as EntryMode)) {
        throw new ValidationError(400, 'INVALID_FIELD');
      }
      break;
    }
    case 'DEVICE_CHANGE': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'old_device_id');
      requireNonEmptyString(parsed, 'new_device_id');
      break;
    }
    case 'LOGIN': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'device_id');
      requireNonEmptyString(parsed, 'geo');
      requireBoolean(parsed, 'success');
      break;
    }
    case 'MFS_CASHOUT': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'account_id');
      requireInt(parsed, 'amount', 1);
      requireNonEmptyString(parsed, 'agent_id');
      requireNonEmptyString(parsed, 'geo');
      validateOptionalMemo(parsed);
      break;
    }
    case 'PASSWORD_RESET': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'device_id');
      requireNonEmptyString(parsed, 'method');
      break;
    }
    case 'REMITTANCE_IN': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'account_id');
      requireInt(parsed, 'amount', 1);
      requireNonEmptyString(parsed, 'source_country');
      break;
    }
    case 'SALARY_CREDIT': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'account_id');
      requireInt(parsed, 'amount', 1);
      requireNonEmptyString(parsed, 'source');
      break;
    }
    case 'SIM_SWAP': {
      validateCustomer(requirePresent(parsed, 'customer'));
      break;
    }
    case 'TRANSFER': {
      validateCustomer(requirePresent(parsed, 'customer'));
      requireNonEmptyString(parsed, 'account_id');
      requireInt(parsed, 'amount', 1);
      const rail = requireString(parsed, 'rail');
      if (!RAILS.has(rail as Rail)) {
        throw new ValidationError(400, 'INVALID_FIELD');
      }
      requireNonEmptyString(parsed, 'device_id');
      requireNonEmptyString(parsed, 'geo');
      validateCounterparty(requirePresent(parsed, 'counterparty'));
      validateOptionalMemo(parsed);
      break;
    }
  }

  return { event: parsed as BankEvent, tsMs };
}

export function validateEventAgainstSession(event: BankEvent, state: SessionState): void {
  if (MONEY_TYPES.has(event.type)) {
    const accountId = event.account_id!;
    if (!(accountId in state.accounts)) {
      throw new ValidationError(400, 'UNKNOWN_ACCOUNT');
    }
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      const cpAccountId = event.counterparty!.account_id;
      if (!(cpAccountId in state.accounts)) {
        throw new ValidationError(400, 'UNKNOWN_ACCOUNT');
      }
    }
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    '{' +
    keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') +
    '}'
  );
}

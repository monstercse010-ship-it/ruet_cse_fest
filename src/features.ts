import {
  BUILTIN_FACT_KEYWORDS,
  EVENT_FIELD_KEYWORDS,
  FEATURE_KEYWORDS,
  MONEY_OUT_TYPES,
} from './keywords.js';
import type { BankEvent, SessionState, StoredHistoryEvent } from './types.js';
import { parseCalendarDate } from './validation.js';

export type FactValue = string | number | boolean | null;

const OUTGOING_TYPES = MONEY_OUT_TYPES;

function getDottedPath(obj: unknown, path: string): FactValue {
  const parts = path.split('.');
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || Array.isArray(cur)) {
      return null;
    }
    cur = (cur as Record<string, unknown>)[p];
  }
  if (cur === undefined || cur === null) return null;
  if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean') {
    return cur;
  }
  return null;
}

function getEventField(event: BankEvent, keyword: string): FactValue {
  if (!EVENT_FIELD_KEYWORDS.has(keyword)) return null;
  const subPath = keyword.slice('event.'.length);
  return getDottedPath(event, subPath);
}

function getBuiltinFact(
  keyword: string,
  event: BankEvent,
  tsMs: number,
  state: SessionState
): FactValue {
  if (!BUILTIN_FACT_KEYWORDS.has(keyword)) return null;
  const isMoneyOut = MONEY_OUT_TYPES.has(event.type);

  switch (keyword) {
    case 'account.balance': {
      if (!isMoneyOut || !event.account_id) return null;
      return state.accounts[event.account_id]?.balance ?? null;
    }
    case 'txn.hour': {
      if (!isMoneyOut) return null;
      return Number(event.ts.slice(11, 13));
    }
    case 'txn.geo_is_home': {
      if (!isMoneyOut) return null;
      if (event.geo === undefined || event.geo === null) return null;
      if (!event.customer?.home_geo) return null;
      return event.geo === event.customer.home_geo;
    }
    case 'txn.amount_pct_of_monthly_avg': {
      if (!isMoneyOut || event.amount === undefined || !event.customer) return null;
      const denom = BigInt(Math.max(1, event.customer.avg_monthly_out));
      const pct = (BigInt(event.amount) * 100n) / denom;
      return Number(pct);
    }
    case 'counterparty.is_new': {
      if (event.type !== 'TRANSFER' || !event.counterparty) return null;
      return event.counterparty.first_seen === null;
    }
    case 'counterparty.first_seen_days': {
      if (event.type !== 'TRANSFER' || !event.counterparty) return null;
      if (event.counterparty.first_seen === null) return null;
      const fsMs = parseCalendarDate(event.counterparty.first_seen);
      const tsDateMs = parseCalendarDate(event.ts.slice(0, 10));
      if (fsMs === null || tsDateMs === null) return null;
      return Math.round((tsDateMs - fsMs) / 86400000);
    }
    case 'counterparty.confirmed_fraud': {
      if (event.type !== 'TRANSFER' || !event.counterparty) return null;
      return Boolean(state.confirmed_fraud_payees[event.counterparty.account_id]);
    }
    case 'counterparty.mins_since_beneficiary_add': {
      if (event.type !== 'TRANSFER' || !event.counterparty || !event.customer) return null;
      const custId = event.customer.id;
      const cpAcc = event.counterparty.account_id;
      for (let i = state.history.length - 1; i >= 0; i--) {
        const h = state.history[i];
        if (
          h.event.type === 'BENEFICIARY_ADD' &&
          h.event.customer?.id === custId &&
          h.event.beneficiary?.account_id === cpAcc
        ) {
          return Math.floor((tsMs - h.tsMs) / 60000);
        }
      }
      return null;
    }
    default:
      return null;
  }
}

function sameKey(a: unknown, b: unknown): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  return typeof a === typeof b && a === b;
}

function distinctValueKey(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  return `${typeof v}:${String(v)}`;
}

function getFeature(
  keyword: string,
  event: BankEvent,
  tsMs: number,
  state: SessionState
): FactValue {
  if (!FEATURE_KEYWORDS.has(keyword)) return null;

  const history = state.history;
  const curAccount = event.account_id ?? null;
  const curCustomer = event.customer?.id ?? null;
  const curCard = event.card_id ?? null;
  const curDevice = event.device_id ?? null;
  const curCpAccount = event.counterparty?.account_id ?? null;

  const inWindow = (h: StoredHistoryEvent, mins: number): boolean => {
    const startMs = tsMs - mins * 60000;
    return h.tsMs >= startMs && h.tsMs <= tsMs;
  };

  const countMatching = (
    keyVal: string | null,
    getPastKey: (e: BankEvent) => unknown,
    mins: number,
    predicate: (e: BankEvent) => boolean
  ): FactValue => {
    if (keyVal === null) return null;
    let count = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (h.tsMs < tsMs - mins * 60000) break;
      if (inWindow(h, mins) && sameKey(getPastKey(h.event), keyVal) && predicate(h.event)) {
        count++;
      }
    }
    return count;
  };

  const sumAmountMatching = (
    keyVal: string | null,
    getPastKey: (e: BankEvent) => unknown,
    mins: number,
    predicate: (e: BankEvent) => boolean,
    includeCurrent = false
  ): FactValue => {
    if (keyVal === null) return null;
    let sum = 0n;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (h.tsMs < tsMs - mins * 60000) break;
      if (
        inWindow(h, mins) &&
        sameKey(getPastKey(h.event), keyVal) &&
        predicate(h.event) &&
        typeof h.event.amount === 'number'
      ) {
        sum += BigInt(h.event.amount);
      }
    }
    if (
      includeCurrent &&
      sameKey(getPastKey(event), keyVal) &&
      predicate(event) &&
      typeof event.amount === 'number'
    ) {
      sum += BigInt(event.amount);
    }
    return Number(sum);
  };

  const maxAmountMatching = (
    keyVal: string | null,
    getPastKey: (e: BankEvent) => unknown,
    mins: number,
    predicate: (e: BankEvent) => boolean,
    includeCurrent = false
  ): FactValue => {
    if (keyVal === null) return null;
    let maxVal: number | null = null;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (h.tsMs < tsMs - mins * 60000) break;
      if (
        inWindow(h, mins) &&
        sameKey(getPastKey(h.event), keyVal) &&
        predicate(h.event) &&
        typeof h.event.amount === 'number'
      ) {
        if (maxVal === null || h.event.amount > maxVal) {
          maxVal = h.event.amount;
        }
      }
    }
    if (
      includeCurrent &&
      sameKey(getPastKey(event), keyVal) &&
      predicate(event) &&
      typeof event.amount === 'number'
    ) {
      if (maxVal === null || event.amount > maxVal) {
        maxVal = event.amount;
      }
    }
    return maxVal;
  };

  const distinctMatching = (
    keyVal: string | null,
    getPastKey: (e: BankEvent) => unknown,
    getTargetVal: (e: BankEvent) => unknown,
    mins: number,
    predicate: (e: BankEvent) => boolean,
    includeCurrent = false
  ): FactValue => {
    if (keyVal === null) return null;
    const seen = new Set<string>();
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (h.tsMs < tsMs - mins * 60000) break;
      if (inWindow(h, mins) && sameKey(getPastKey(h.event), keyVal) && predicate(h.event)) {
        const dk = distinctValueKey(getTargetVal(h.event));
        if (dk !== null) seen.add(dk);
      }
    }
    if (includeCurrent && sameKey(getPastKey(event), keyVal) && predicate(event)) {
      const dk = distinctValueKey(getTargetVal(event));
      if (dk !== null) seen.add(dk);
    }
    return seen.size;
  };

  const minsSinceLatest = (
    keyVal: string | null,
    getPastKey: (e: BankEvent) => unknown,
    predicate: (e: BankEvent) => boolean
  ): FactValue => {
    if (keyVal === null) return null;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (sameKey(getPastKey(h.event), keyVal) && predicate(h.event)) {
        return Math.floor((tsMs - h.tsMs) / 60000);
      }
    }
    return null;
  };

  const latestValue = (
    keyVal: string | null,
    getPastKey: (e: BankEvent) => unknown,
    predicate: (e: BankEvent) => boolean,
    getValue: (e: BankEvent) => FactValue
  ): FactValue => {
    if (keyVal === null) return null;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (sameKey(getPastKey(h.event), keyVal) && predicate(h.event)) {
        return getValue(h.event);
      }
    }
    return null;
  };

  switch (keyword) {
    case 'f.agents_90m':
      return distinctMatching(
        curAccount,
        (e) => e.account_id,
        (e) => e.agent_id,
        90,
        (e) => e.type === 'MFS_CASHOUT',
        true
      );
    case 'f.bills_20m':
      return countMatching(curAccount, (e) => e.account_id, 20, (e) => e.type === 'BILL_PAY');
    case 'f.card_30m':
      return countMatching(curCard, (e) => e.card_id, 30, (e) => e.type === 'CARD_TXN');
    case 'f.card_cnt_5m':
      return countMatching(curCard, (e) => e.card_id, 5, (e) => e.type === 'CARD_TXN');
    case 'f.card_count_10m':
      return countMatching(curCard, (e) => e.card_id, 10, (e) => e.type === 'CARD_TXN');
    case 'f.card_max_120m':
      return maxAmountMatching(curCard, (e) => e.card_id, 120, (e) => e.type === 'CARD_TXN', true);
    case 'f.card_max_30m':
      return maxAmountMatching(curCard, (e) => e.card_id, 30, (e) => e.type === 'CARD_TXN', false);
    case 'f.card_txn_15m':
      return countMatching(curCard, (e) => e.card_id, 15, (e) => e.type === 'CARD_TXN');
    case 'f.cash_count_60m':
      return countMatching(
        curCustomer,
        (e) => e.customer?.id,
        60,
        (e) => e.type === 'MFS_CASHOUT'
      );
    case 'f.cash_max_45m':
      return maxAmountMatching(
        curAccount,
        (e) => e.account_id,
        45,
        (e) => e.type === 'MFS_CASHOUT',
        false
      );
    case 'f.cashouts_10m':
      return countMatching(
        curAccount,
        (e) => e.account_id,
        10,
        (e) => e.type === 'MFS_CASHOUT'
      );
    case 'f.cp_senders_30m':
      return distinctMatching(
        curCpAccount,
        (e) => e.counterparty?.account_id,
        (e) => e.account_id,
        30,
        (e) => e.type === 'TRANSFER',
        true
      );
    case 'f.cust_amt_60m':
      return sumAmountMatching(
        curCustomer,
        (e) => e.customer?.id,
        60,
        (e) => e.type === 'TRANSFER' || e.type === 'LOGIN',
        false
      );
    case 'f.dev_big_60m':
      return countMatching(
        curDevice,
        (e) => e.device_id,
        60,
        (e) =>
          (e.type === 'TRANSFER' || e.type === 'MFS_CASHOUT') &&
          typeof e.amount === 'number' &&
          e.amount >= 10000
      );
    case 'f.dev_fail_30m':
      return countMatching(
        curDevice,
        (e) => e.device_id,
        30,
        (e) => e.type === 'LOGIN' && e.success === false
      );
    case 'f.dev_people_60m':
      return distinctMatching(
        curDevice,
        (e) => e.device_id,
        (e) => e.customer?.id,
        60,
        (e) => e.type === 'LOGIN' || e.type === 'TRANSFER',
        false
      );
    case 'f.devices_60m':
      return distinctMatching(
        curCustomer,
        (e) => e.customer?.id,
        (e) => e.device_id,
        60,
        (e) => e.type === 'LOGIN',
        false
      );
    case 'f.failed_25m':
      return countMatching(
        curCustomer,
        (e) => e.customer?.id,
        25,
        (e) => e.type === 'LOGIN' && e.success === false
      );
    case 'f.failed_logins_20m':
    case 'f.failed_logins_30m':
    case 'f.failed_logins_45m':
    case 'f.failed_logins_60m': {
      const mins = Number(keyword.slice('f.failed_logins_'.length, -1));
      return countMatching(
        curCustomer,
        (e) => e.customer?.id,
        mins,
        (e) => e.type === 'LOGIN' && e.success === false
      );
    }
    case 'f.last_memo':
      return latestValue(
        curAccount,
        (e) => e.account_id,
        (e) => e.type === 'TRANSFER',
        (e) => (typeof e.memo === 'string' ? e.memo : null)
      );
    case 'f.last_out_memo':
      return latestValue(
        curAccount,
        (e) => e.account_id,
        (e) => e.type === 'TRANSFER' || e.type === 'MFS_CASHOUT',
        (e) => (typeof e.memo === 'string' ? e.memo : null)
      );
    case 'f.last_reset_method':
      return latestValue(
        curCustomer,
        (e) => e.customer?.id,
        (e) => e.type === 'PASSWORD_RESET',
        (e) => (typeof e.method === 'string' ? e.method : null)
      );
    case 'f.mins_since_device_change':
      return minsSinceLatest(curCustomer, (e) => e.customer?.id, (e) => e.type === 'DEVICE_CHANGE');
    case 'f.mins_since_fail':
      return minsSinceLatest(
        curCustomer,
        (e) => e.customer?.id,
        (e) => e.type === 'LOGIN' && e.success === false
      );
    case 'f.mins_since_login':
      return minsSinceLatest(
        curCustomer,
        (e) => e.customer?.id,
        (e) => e.type === 'LOGIN' && e.success === true
      );
    case 'f.mins_since_out':
      return minsSinceLatest(curAccount, (e) => e.account_id, (e) => OUTGOING_TYPES.has(e.type));
    case 'f.mins_since_reset':
      return minsSinceLatest(curCustomer, (e) => e.customer?.id, (e) => e.type === 'PASSWORD_RESET');
    case 'f.mins_since_sim_swap':
      return minsSinceLatest(curCustomer, (e) => e.customer?.id, (e) => e.type === 'SIM_SWAP');
    case 'f.new_device':
      return latestValue(
        curCustomer,
        (e) => e.customer?.id,
        (e) => e.type === 'DEVICE_CHANGE',
        (e) => (typeof e.new_device_id === 'string' ? e.new_device_id : null)
      );
    case 'f.out_cnt_60m':
      return countMatching(curAccount, (e) => e.account_id, 60, (e) => OUTGOING_TYPES.has(e.type));
    case 'f.out_count_10m':
    case 'f.out_count_15m':
    case 'f.out_count_20m':
    case 'f.out_count_25m':
    case 'f.out_count_30m': {
      const mins = Number(keyword.slice('f.out_count_'.length, -1));
      return countMatching(curAccount, (e) => e.account_id, mins, (e) => OUTGOING_TYPES.has(e.type));
    }
    case 'f.out_new_sum_90m':
      return sumAmountMatching(
        curAccount,
        (e) => e.account_id,
        90,
        (e) =>
          e.type === 'TRANSFER' &&
          (e.counterparty?.first_seen === null || e.counterparty?.first_seen === undefined),
        false
      );
    case 'f.out_sum_30m_inc':
      return sumAmountMatching(
        curAccount,
        (e) => e.account_id,
        30,
        (e) => OUTGOING_TYPES.has(e.type),
        true
      );
    case 'f.out_sum_15m':
    case 'f.out_sum_30m':
    case 'f.out_sum_60m':
    case 'f.out_sum_90m': {
      const mins = Number(keyword.slice('f.out_sum_'.length, -1));
      return sumAmountMatching(
        curAccount,
        (e) => e.account_id,
        mins,
        (e) => OUTGOING_TYPES.has(e.type),
        false
      );
    }
    case 'f.payers_60m':
      return distinctMatching(
        curCpAccount,
        (e) => e.counterparty?.account_id,
        (e) => e.account_id,
        60,
        (e) => e.type === 'TRANSFER',
        false
      );
    case 'f.senders_15m':
      return distinctMatching(
        curCpAccount,
        (e) => e.counterparty?.account_id,
        (e) => e.account_id,
        15,
        (e) => e.type === 'TRANSFER',
        true
      );
    case 'f.senders_to_cp_60m':
      return distinctMatching(
        curCpAccount,
        (e) => e.counterparty?.account_id,
        (e) => e.account_id,
        60,
        (e) => e.type === 'TRANSFER',
        true
      );
    case 'f.small_card_10m':
      return countMatching(
        curCard,
        (e) => e.card_id,
        10,
        (e) => e.type === 'CARD_TXN' && typeof e.amount === 'number' && e.amount <= 100
      );
    case 'f.tr_max_60m':
      return maxAmountMatching(
        curAccount,
        (e) => e.account_id,
        60,
        (e) => e.type === 'TRANSFER',
        false
      );
    default:
      return null;
  }
}

export function resolveFact(
  keyword: string,
  event: BankEvent,
  tsMs: number,
  state: SessionState
): FactValue {
  if (keyword.startsWith('event.')) {
    return getEventField(event, keyword);
  }
  if (BUILTIN_FACT_KEYWORDS.has(keyword)) {
    return getBuiltinFact(keyword, event, tsMs, state);
  }
  if (FEATURE_KEYWORDS.has(keyword)) {
    return getFeature(keyword, event, tsMs, state);
  }
  return null;
}

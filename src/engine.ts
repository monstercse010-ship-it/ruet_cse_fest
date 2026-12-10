import { COMPUTED_FACT_KEYWORDS, MONEY_IN_TYPES, MONEY_OUT_TYPES } from './keywords.js';
import { type FactValue, resolveFact } from './features.js';
import type {
  BankEvent,
  CompiledRule,
  CompiledRuleset,
  Condition,
  Decision,
  DecisionResponse,
  FreezeAction,
  ReasonCode,
  SessionState,
} from './types.js';

export function collectRuleFacts(ruleset: CompiledRuleset): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  function walk(cond: Condition): void {
    if ('all' in cond) {
      for (const c of cond.all) walk(c);
    } else if ('any' in cond) {
      for (const c of cond.any) walk(c);
    } else if ('not' in cond) {
      walk(cond.not);
    } else if ('fact' in cond) {
      if (COMPUTED_FACT_KEYWORDS.has(cond.fact) && !seen.has(cond.fact)) {
        seen.add(cond.fact);
        out.push(cond.fact);
      }
    }
  }

  for (const r of ruleset.rules) {
    if (r.enabled) {
      walk(r.when);
    }
  }
  return out;
}

export function evalCondition(
  cond: Condition,
  getFact: (name: string) => FactValue
): boolean {
  if ('all' in cond) {
    return cond.all.every((c) => evalCondition(c, getFact));
  }
  if ('any' in cond) {
    return cond.any.some((c) => evalCondition(c, getFact));
  }
  if ('not' in cond) {
    return !evalCondition(cond.not, getFact);
  }

  const factVal = getFact(cond.fact);
  const op = cond.op;
  const val = cond.value;

  if (op === 'is_missing') {
    return factVal === null || factVal === undefined;
  }

  // For every operator except is_missing, missing/null fact is false.
  if (factVal === null || factVal === undefined) {
    return false;
  }

  switch (op) {
    case 'eq':
      return typeof factVal === typeof val && factVal === val;
    case 'neq':
      return typeof factVal === typeof val && factVal !== val;
    case 'gt':
      return typeof factVal === 'number' && typeof val === 'number' && factVal > val;
    case 'gte':
      return typeof factVal === 'number' && typeof val === 'number' && factVal >= val;
    case 'lt':
      return typeof factVal === 'number' && typeof val === 'number' && factVal < val;
    case 'lte':
      return typeof factVal === 'number' && typeof val === 'number' && factVal <= val;
    case 'in': {
      if (!Array.isArray(val)) return false;
      return val.some((el) => typeof el === typeof factVal && el === factVal);
    }
    case 'not_in': {
      if (!Array.isArray(val)) return false;
      return !val.some((el) => typeof el === typeof factVal && el === factVal);
    }
    case 'contains_any': {
      if (typeof factVal !== 'string' || !Array.isArray(val)) return false;
      const hay = factVal.normalize('NFC').toLowerCase();
      return val.some(
        (el) => typeof el === 'string' && hay.includes(el.normalize('NFC').toLowerCase())
      );
    }
    default:
      return false;
  }
}

function sortEnabledRules(rules: CompiledRule[]): CompiledRule[] {
  return rules
    .filter((r) => r.enabled)
    .slice()
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });
}

function formatFactsSummary(facts: Record<string, FactValue>): string {
  const entries = Object.entries(facts);
  if (entries.length === 0) return 'none';
  return entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
}

export function processValidatedEvent(
  event: BankEvent,
  tsMs: number,
  state: SessionState
): DecisionResponse {
  // Non-money events
  if (!MONEY_IN_TYPES.has(event.type) && !MONEY_OUT_TYPES.has(event.type)) {
    if (event.type === 'ANALYST_VERDICT' && event.ref_seq !== undefined && event.verdict) {
      const hold = state.open_holds[event.ref_seq];
      if (hold && !hold.resolved) {
        if (event.verdict === 'FRAUD') {
          if (state.accounts[hold.account_id]) {
            state.accounts[hold.account_id].balance += hold.amount;
          }
          hold.resolved = 'FRAUD';
        } else if (event.verdict === 'LEGIT') {
          if (hold.isInternalTransfer && hold.receiverAccountId && state.accounts[hold.receiverAccountId]) {
            state.accounts[hold.receiverAccountId].balance += hold.amount;
          }
          hold.resolved = 'LEGIT';
        }
      }
      if (event.verdict === 'FRAUD') {
        const target = state.history.find((h) => h.seq === event.ref_seq);
        if (target && target.event.type === 'TRANSFER' && target.event.counterparty?.account_id) {
          state.confirmed_fraud_payees[target.event.counterparty.account_id] = true;
        }
      }
    }

    state.history.push({ seq: event.seq, tsMs, event });
    return {
      decision: 'ACK',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
    };
  }

  const accountId = event.account_id!;
  const amount = event.amount!;
  const account = state.accounts[accountId];

  // Step 1: Money coming in
  if (MONEY_IN_TYPES.has(event.type)) {
    account.balance += amount;
    state.history.push({ seq: event.seq, tsMs, event });
    return {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `APPROVE incoming ${event.type} of ${amount} Taka; balance_after=${account.balance}.`,
    };
  }

  // Step 2: Frozen account
  if (account.frozen) {
    state.history.push({ seq: event.seq, tsMs, event });
    return {
      decision: 'DECLINE',
      reason_codes: ['ACCOUNT_FROZEN'],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `DECLINE (ACCOUNT_FROZEN) because account ${accountId} is frozen.`,
    };
  }

  // Step 3: Insufficient funds
  if (account.balance < amount) {
    state.history.push({ seq: event.seq, tsMs, event });
    return {
      decision: 'DECLINE',
      reason_codes: ['INSUFFICIENT_FUNDS'],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `DECLINE (INSUFFICIENT_FUNDS): balance=${account.balance} < amount=${amount}.`,
    };
  }

  // Step 4: Rule engine
  const factNames = collectRuleFacts(state.ruleset);
  const factCache = new Map<string, FactValue>();
  const factsObj: Record<string, FactValue> = {};

  for (const name of factNames) {
    const val = resolveFact(name, event, tsMs, state);
    factCache.set(name, val);
    factsObj[name] = val;
  }

  const getFact = (name: string): FactValue => {
    if (factCache.has(name)) {
      return factCache.get(name)!;
    }
    const val = resolveFact(name, event, tsMs, state);
    factCache.set(name, val);
    return val;
  };

  const orderedRules = sortEnabledRules(state.ruleset.rules);
  const matchedRules: CompiledRule[] = [];

  for (const rule of orderedRules) {
    if (evalCondition(rule.when, getFact)) {
      matchedRules.push(rule);
      if (rule.stop) break;
    }
  }

  let decision: Decision;
  let reasonCodes: ReasonCode[];
  let shouldFreeze = false;

  if (matchedRules.length === 0) {
    decision = state.ruleset.default.decision;
    reasonCodes = [state.ruleset.default.reason];
  } else {
    const hasDecline = matchedRules.some((r) => r.then.decision === 'DECLINE');
    const hasHold = matchedRules.some((r) => r.then.decision === 'HOLD');
    decision = hasDecline ? 'DECLINE' : hasHold ? 'HOLD' : 'APPROVE';

    const nonNone: ReasonCode[] = [];
    const seenReasons = new Set<ReasonCode>();
    for (const r of matchedRules) {
      if (r.then.reason !== 'NONE' && !seenReasons.has(r.then.reason)) {
        seenReasons.add(r.then.reason);
        nonNone.push(r.then.reason);
      }
    }
    reasonCodes = nonNone.length > 0 ? nonNone : ['NONE'];
    shouldFreeze =
      decision === 'DECLINE' &&
      matchedRules.some((r) => r.then.decision === 'DECLINE' && r.then.freeze === true);
  }

  // Step 5: Hold capacity
  if (decision === 'HOLD') {
    const hour = Number(event.ts.slice(11, 13));
    const used = state.holds_by_hour[hour] ?? 0;
    if (used >= state.config.hold_capacity_per_hour) {
      decision = 'APPROVE';
      reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
    } else {
      state.holds_by_hour[hour] = used + 1;
    }
  }

  // Step 6: Freeze
  const actions: FreezeAction[] = [];
  if (decision === 'DECLINE' && shouldFreeze) {
    actions.push({ type: 'FREEZE', account_id: accountId });
    account.frozen = true;
  }

  // Step 7: Apply and store
  if (decision === 'APPROVE') {
    account.balance -= amount;
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL' && event.counterparty) {
      const recv = state.accounts[event.counterparty.account_id];
      if (recv) recv.balance += amount;
    }
  } else if (decision === 'HOLD') {
    account.balance -= amount;
    state.open_holds[event.seq] = {
      seq: event.seq,
      account_id: accountId,
      amount,
      isInternalTransfer: event.type === 'TRANSFER' && event.rail === 'INTERNAL',
      receiverAccountId: event.counterparty?.account_id,
    };
  }

  const matchedRuleIds = matchedRules.map((r) => r.id);
  const balanceAfter = account.balance;

  state.history.push({ seq: event.seq, tsMs, event });

  const explanation =
    matchedRuleIds.length > 0
      ? `${decision} by ${matchedRuleIds.join(', ')} (${reasonCodes.join(', ')}); facts: ${formatFactsSummary(factsObj)}.`
      : `${decision} by default (${reasonCodes.join(', ')}); facts: ${formatFactsSummary(factsObj)}.`;

  return {
    decision,
    reason_codes: reasonCodes,
    matched_rules: matchedRuleIds,
    actions,
    balance_after: balanceAfter,
    facts: factsObj,
    explanation,
  };
}

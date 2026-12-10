import { ALL_VALID_FACT_KEYWORDS } from './keywords.js';
import type {
  CompiledRule,
  CompiledRuleset,
  Condition,
  Decision,
  FraudReason,
  Operator,
  RawRule,
  RawRuleset,
} from './types.js';

export class CompilationError extends Error {
  constructor(message: string) {
    super(message);
  }
}

interface OutcomeResult {
  decision: Decision;
  reason: FraudReason;
  freeze: boolean;
  stop: boolean;
  conditionText: string;
}

const VALID_OPERATORS = new Set<Operator>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains_any',
  'is_missing',
]);

const DECISION_SET = new Set<Decision>(['APPROVE', 'HOLD', 'DECLINE']);
const REASON_SET = new Set<FraudReason>([
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
]);

/**
 * Extracts decision, reason, freeze, stop, and isolates the condition text.
 * Based on Rule Language §1.7 outcome conventions.
 */
export function extractOutcomeAndCondition(text: string): OutcomeResult {
  const trimmed = text.trim();

  let decision: Decision = 'HOLD';
  if (/\bdecline(?:\s+it)?\b/i.test(trimmed)) decision = 'DECLINE';
  else if (/\bhold(?:\s+it)?\b/i.test(trimmed)) decision = 'HOLD';
  else if (/\bapprove(?:\s+it)?\b/i.test(trimmed)) decision = 'APPROVE';
  else throw new CompilationError(`Missing decision in rule: ${text}`);

  let reason: FraudReason = 'NONE';
  if (/account takeover/i.test(trimmed)) reason = 'ACCOUNT_TAKEOVER';
  else if (/mule activity/i.test(trimmed)) reason = 'MULE_ACTIVITY';
  else if (/social engineering scam/i.test(trimmed)) reason = 'SOCIAL_ENGINEERING_SCAM';
  else if (/card testing/i.test(trimmed)) reason = 'CARD_TESTING';
  else if (/dormant reactivation/i.test(trimmed)) reason = 'DORMANT_REACTIVATION';
  else if (/no fraud reason/i.test(trimmed)) reason = 'NONE';

  const freeze = decision === 'DECLINE' && /\bfreeze the account\b/i.test(trimmed);

  let stop = false;
  if (/\b(?:don't|do not) check any further rules\b/i.test(trimmed)) {
    stop = true;
  } else if (/\bkeep checking the rest\b/i.test(trimmed)) {
    stop = false;
  } else {
    throw new CompilationError(`Missing stop clause in rule: ${text}`);
  }

  // Isolate condition text
  let cond = trimmed;

  // Case 1: Outcome at end: "If <cond>, then <outcome>." or "When <cond>, <outcome>."
  const thenIdx = cond.search(/,\s*then\s+(?:approve|hold|decline)\b/i);
  if (thenIdx !== -1) {
    cond = cond.slice(0, thenIdx).replace(/^(?:if|when|whenever)\s+/i, '').trim();
  } else {
    // Remove trailing stop sentence like "Once that matches, don't check any further rules."
    cond = cond
      .replace(
        /[.;]\s*(?:once that matches|if it matches|when that matches|when it matches)?,?\s*(?:and\s+)?(?:don't|do not) check any further rules\.?$/i,
        ''
      )
      .replace(
        /[.;]\s*(?:once that matches|if it matches|when that matches|when it matches)?,?\s*(?:and\s+)?keep checking the rest\.?$/i,
        ''
      )
      .replace(
        /,?\s*and\s+(?:don't|do not) check any further rules\.?$/i,
        ''
      )
      .replace(/,?\s*and\s+keep checking the rest\.?$/i, '')
      .trim();

    // Case 2: Outcome at start: "Decline it ... when <cond>" or "Hold it ... if <cond>"
    const startOutcomeMatch =
      /^(?:approve|hold|decline)\b[\s\S]*?\b(?:when|if|whenever)\s+([\s\S]+)$/i.exec(cond);
    if (startOutcomeMatch) {
      cond = startOutcomeMatch[1].trim();
    } else {
      // Case 3: "<cond>. Approve/Hold/Decline it ..."
      const endOutcomeMatch =
        /^([\s\S]+?)[.,]\s*(?:then\s+)?(?:approve|hold|decline)\s+it\b[\s\S]*$/i.exec(cond);
      if (endOutcomeMatch) {
        cond = endOutcomeMatch[1].replace(/^(?:if|when|whenever)\s+/i, '').trim();
      }
    }
  }

  cond = cond.replace(/\.+$/, '').trim();
  return { decision, reason, freeze, stop, conditionText: cond };
}

interface TokenizedQuotes {
  text: string;
  quotes: string[];
}

function maskQuotes(input: string): TokenizedQuotes {
  const quotes: string[] = [];
  let out = '';
  let i = 0;
  while (i < input.length) {
    if (input[i] === '"') {
      let j = i + 1;
      let val = '';
      while (j < input.length) {
        if (input[j] === '\\' && j + 1 < input.length) {
          val += input[j + 1];
          j += 2;
        } else if (input[j] === '"') {
          break;
        } else {
          val += input[j];
          j++;
        }
      }
      const idx = quotes.length;
      quotes.push(val);
      out += `__Q${idx}__`;
      i = j + 1;
    } else {
      out += input[i];
      i++;
    }
  }
  return { text: out, quotes };
}

function unmaskQuote(token: string, quotes: string[]): string | null {
  const m = /^__Q(\d+)__$/.exec(token.trim());
  if (!m) return null;
  return quotes[Number(m[1])] ?? null;
}

function splitTopLevelList(s: string): string[] {
  // Split condition list items separated by ";", or "," when NOT inside parens or a value list (like `"A", "B"`)
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  let i = 0;
  let inValueList = false;

  while (i < s.length) {
    const ch = s[i];
    if (ch === '(') {
      depth++;
      cur += ch;
      i++;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth--;
      cur += ch;
      i++;
      continue;
    }

    if (depth === 0) {
      const prefixLow = cur.toLowerCase();
      if (
        /\b(?:is (?:one|none) of(?:\s+(?:these|the following))?|contains any of (?:these|the following),?\s*ignoring case)\s*:?\s*[^;]*$/i.test(
          prefixLow
        )
      ) {
        inValueList = true;
      }

      if (ch === ';') {
        inValueList = false;
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
        i++;
        continue;
      }

      if (ch === ',') {
        const after = s.slice(i + 1).trim();
        if (inValueList) {
          // End value list if next token starts with connector + clause or a new clause verb/subject
          if (/^(?:and|or)\s+(?:the|it|it's|its|a|an|this|either|both|all|any|it is)\b/i.test(after)) {
            inValueList = false;
            if (cur.trim()) parts.push(cur.trim());
            cur = '';
            i++;
            continue;
          }
          // Still inside value list (e.g., __Q0__, __Q1__)
          cur += ch;
          i++;
          continue;
        } else {
          // Avoid splitting right before "ignoring case:" or "which is never true"
          if (/^(?:ignoring case|which is (?:never|always) true)\b/i.test(after)) {
            cur += ch;
            i++;
            continue;
          }
          if (cur.trim()) parts.push(cur.trim());
          cur = '';
          i++;
          continue;
        }
      }
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function splitByConnector(s: string, connector: 'and' | 'or'): string[] | null {
  // Split at depth 0 on ", <connector> " or " <connector> " (excluding parenthetical lists like "(transfers, MFS cash-outs, card payments or bill payments)")
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  const regex = new RegExp(`^(?:,\\s*)?\\b${connector}\\b\\s+`, 'i');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;

    if (depth === 0) {
      const slice = s.slice(i);
      const m = regex.exec(slice);
      if (m && (i === 0 || /[\s,;]/.test(s[i - 1]))) {
        // Don't split "X or more" / "X or less" / "missing or null" / "either ... or ..." inner mismatches
        const after = slice.slice(m[0].length);
        const beforeTrim = cur.trim().toLowerCase();
        if (
          connector === 'or' &&
          (/^(?:more|less|fewer|null)\b/i.test(after) || /\bmissing$/i.test(beforeTrim))
        ) {
          cur += ch;
          i++;
          continue;
        }
        // Don't split "both ... and ..." if cur starts with "both " without closing
        if (cur.trim()) {
          parts.push(cur.trim());
        }
        cur = '';
        i += m[0].length;
        continue;
      }
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.length > 1 ? parts : null;
}

function parseTypedLiteral(raw: string, quotes: string[]): unknown {
  const t = raw.trim().replace(/\.+$/, '').trim();
  const strOverride = /^the string\s+(__Q\d+__)$/i.exec(t);
  if (strOverride) {
    return unmaskQuote(strOverride[1], quotes);
  }
  const numOverride = /^the number\s+(-?\d+)$/i.exec(t);
  if (numOverride) {
    return Number(numOverride[1]);
  }
  const q = unmaskQuote(t, quotes);
  if (q !== null) return q;
  if (/^true$/i.test(t)) return true;
  if (/^false$/i.test(t)) return false;
  if (/^null$/i.test(t)) return null;
  if (/^-?\d+$/.test(t)) return Number(t);

  // Enum plain names
  const low = t.toLowerCase();
  if (/\bnpsb\b/.test(low)) return 'NPSB';
  if (/\bbeftn\b/.test(low)) return 'BEFTN';
  if (/\brtgs\b/.test(low)) return 'RTGS';
  if (/\binternal\b/.test(low)) return 'INTERNAL';
  if (/\bonline\b/.test(low)) return 'ONLINE';
  if (/\bpos\b|point of sale/.test(low)) return 'POS';
  if (/\bstudent\b/.test(low)) return 'STUDENT';
  if (/\bsalaried\b/.test(low)) return 'SALARIED';
  if (/\bbusiness\b/.test(low)) return 'BUSINESS';
  if (/\belderly\b/.test(low)) return 'ELDERLY';
  if (/\bexpat\s*family\b|expat_family/.test(low)) return 'EXPAT_FAMILY';
  if (/\bgeneral\b/.test(low)) return 'GENERAL';
  if (/60\+|aged 60 or more/.test(low)) return '60+';
  const ageMatch = /\b(18-25|26-35|36-45|46-59)\b/.exec(low);
  if (ageMatch) return ageMatch[1];
  if (/\bfraud\b/.test(low)) return 'FRAUD';
  if (/\blegit\b/.test(low)) return 'LEGIT';
  if (/\btransfer\b/.test(low)) return 'TRANSFER';
  if (/\bmfs cash-?out\b/.test(low)) return 'MFS_CASHOUT';
  if (/\bcard payment\b/.test(low)) return 'CARD_TXN';
  if (/\bbill payment\b/.test(low)) return 'BILL_PAY';
  if (/\blogin\b/.test(low)) return 'LOGIN';
  if (/\bdevice change\b/.test(low)) return 'DEVICE_CHANGE';
  if (/\bsim swap\b/.test(low)) return 'SIM_SWAP';
  if (/\bpassword reset\b/.test(low)) return 'PASSWORD_RESET';
  if (/\bbeneficiary add\b/.test(low)) return 'BENEFICIARY_ADD';
  if (/\bsalary credit\b/.test(low)) return 'SALARY_CREDIT';
  if (/\bincoming remittance\b/.test(low)) return 'REMITTANCE_IN';
  if (/\banalyst verdict\b/.test(low)) return 'ANALYST_VERDICT';

  return t;
}

function parseListValues(rawList: string, quotes: string[]): unknown[] {
  const cleaned = rawList.trim().replace(/^:/, '').trim();
  if (/empty list/i.test(cleaned)) return [];
  // Split by comma or "or"/"and" outside quotes (quotes are masked as __Q0__)
  const rawItems = cleaned
    .split(/\s*,\s*|\s+(?:or|and)\s+/i)
    .map((x) => x.trim())
    .filter(Boolean);
  return rawItems.map((item) => parseTypedLiteral(item, quotes));
}

function matchFactKeyword(clause: string): { fact: string; confident: boolean } {
  // Strip parenthetical definition of outgoing payments so inner "card payment", "MFS cash-out", "bill payment" don't falsely match
  const cleaned = clause
    .replace(/\((?:a\s+)?transfers?,\s*mfs\s+cash-outs?,\s*card\s+payments?\s+or\s+bill\s+payments?\)/gi, '')
    .trim();
  const low = cleaned.toLowerCase();

  // Direct keyword mentions just in case
  for (const kw of ALL_VALID_FACT_KEYWORDS) {
    if (low.includes(kw.toLowerCase())) {
      return { fact: kw, confident: true };
    }
  }

  // Outgoing payments aggregate features first (before card/cashout/bill specific features)
  if (/sum.*transfers?.*never\s+paid\s+before|new\s+payees?.*90\s*minutes/i.test(low)) {
    return { fact: 'f.out_new_sum_90m', confident: true };
  }
  if (/(?:total|sum).*outgoing\s+payments?.*including\s+(?:this|the\s+current).*30\s*minutes/i.test(low)) {
    return { fact: 'f.out_sum_30m_inc', confident: true };
  }
  const outSumN = /(?:total|sum).*outgoing\s+payments?.*?\b(\d+)\s*minutes/i.exec(low)
    || /\b(\d+)\s*minutes.*?(?:total|sum).*outgoing\s+payments?/i.exec(low);
  if (outSumN) {
    const cand = `f.out_sum_${outSumN[1]}m`;
    if (ALL_VALID_FACT_KEYWORDS.has(cand)) return { fact: cand, confident: true };
    return { fact: `unknown.out_sum_${outSumN[1]}m`, confident: true };
  }
  if (/outgoing\s+payments?.*60\s*minutes/i.test(low)) {
    return { fact: 'f.out_cnt_60m', confident: true };
  }
  const outCntN = /outgoing\s+payments?.*?\b(\d+)\s*minutes/i.exec(low)
    || /\b(\d+)\s*minutes.*?outgoing\s+payments?/i.exec(low);
  if (outCntN) {
    const cand = `f.out_count_${outCntN[1]}m`;
    if (ALL_VALID_FACT_KEYWORDS.has(cand)) return { fact: cand, confident: true };
    return { fact: `unknown.out_count_${outCntN[1]}m`, confident: true };
  }

  // Specific features (ordered from most specific to general)
  if (/different\s+(?:mfs\s+)?agents?|agent\s+ids?.*90\s*minutes/i.test(low)) {
    return { fact: 'f.agents_90m', confident: true };
  }
  if (/bill\s+payments?.*20\s*minutes/i.test(low)) {
    return { fact: 'f.bills_20m', confident: true };
  }
  if (/card\s+payments?.*30\s*minutes.*(?:number|count|how many|times)|number of.*card\s+payments?.*30\s*minutes/i.test(low)) {
    return { fact: 'f.card_30m', confident: true };
  }
  if (/largest.*card\s+payment.*120\s*minutes|card.*120\s*minutes.*largest/i.test(low)) {
    return { fact: 'f.card_max_120m', confident: true };
  }
  if (/largest.*card\s+payment.*30\s*minutes|card.*30\s*minutes.*largest/i.test(low)) {
    return { fact: 'f.card_max_30m', confident: true };
  }
  if (/card\s+payments?.*15\s*minutes/i.test(low)) {
    return { fact: 'f.card_txn_15m', confident: true };
  }
  if (/card\s+payments?.*(?:at most 100|100 taka or less|no more than 100).*10\s*minutes|card\s+payments?.*10\s*minutes.*(?:at most 100|100 taka or less|no more than 100)|small\s+card\s+payments?.*10\s*minutes/i.test(low)) {
    return { fact: 'f.small_card_10m', confident: true };
  }
  if (/card\s+payments?.*10\s*minutes/i.test(low)) {
    return { fact: 'f.card_count_10m', confident: true };
  }
  if (/card\s+payments?.*5\s*minutes/i.test(low)) {
    return { fact: 'f.card_cnt_5m', confident: true };
  }
  if (/mfs\s+cash-?outs?.*(?:same\s+)?customer.*60\s*minutes|60\s*minutes.*mfs\s+cash-?outs?.*customer/i.test(low)) {
    return { fact: 'f.cash_count_60m', confident: true };
  }
  if (/largest.*mfs\s+cash-?out.*45\s*minutes/i.test(low)) {
    return { fact: 'f.cash_max_45m', confident: true };
  }
  if (/mfs\s+cash-?outs?.*10\s*minutes/i.test(low)) {
    return { fact: 'f.cashouts_10m', confident: true };
  }
  if (/different\s+(?:accounts?|senders?|payers?).*same\s+payee.*30\s*minutes|senders?.*30\s*minutes.*payee/i.test(low)) {
    return { fact: 'f.cp_senders_30m', confident: true };
  }
  if (/different\s+(?:accounts?|senders?|payers?).*same\s+payee.*15\s*minutes|senders?.*15\s*minutes.*payee/i.test(low)) {
    return { fact: 'f.senders_15m', confident: true };
  }
  if (/different\s+(?:accounts?|senders?|payers?).*same\s+payee.*60\s*minutes/i.test(low)) {
    if (/current\s+event\s+(?:does\s+not|doesn't)\s+count|earlier\s+transfers/i.test(low) && !/also\s+counts/i.test(low)) {
      return { fact: 'f.payers_60m', confident: true };
    }
    return { fact: 'f.senders_to_cp_60m', confident: true };
  }
  if (/sum.*(?:transfers?\s+or\s+logins?|logins?\s+or\s+transfers?).*60\s*minutes|total\s+amount.*(?:transfers?\s+or\s+logins?).*60\s*minutes/i.test(low)) {
    return { fact: 'f.cust_amt_60m', confident: true };
  }
  if (/(?:transfers?\s+or\s+mfs\s+cash-?outs?).*same\s+device.*10000.*60\s*minutes/i.test(low)) {
    return { fact: 'f.dev_big_60m', confident: true };
  }
  if (/failed\s+logins?.*same\s+device.*30\s*minutes|same\s+device.*failed.*login.*30\s*minutes/i.test(low)) {
    return { fact: 'f.dev_fail_30m', confident: true };
  }
  if (/different\s+customers?.*(?:logins?\s+or\s+transfers?).*same\s+device.*60\s*minutes/i.test(low)) {
    return { fact: 'f.dev_people_60m', confident: true };
  }
  if (/different\s+devices?.*same\s+customer.*60\s*minutes|devices?.*logged\s+in.*60\s*minutes/i.test(low)) {
    return { fact: 'f.devices_60m', confident: true };
  }
  if (/(?:failed\s+(?:to\s+)?log\s*ins?|unsuccessful\s+logins?).*25\s*minutes/i.test(low)) {
    return { fact: 'f.failed_25m', confident: true };
  }
  const failLoginN = /(?:failed\s+(?:to\s+)?log\s*ins?|unsuccessful\s+logins?).*?\b(\d+)\s*minutes/i.exec(low)
    || /\b(\d+)\s*minutes.*?(?:failed\s+(?:to\s+)?log\s*ins?|unsuccessful\s+logins?)/i.exec(low);
  if (failLoginN) {
    const n = failLoginN[1];
    const cand = `f.failed_logins_${n}m`;
    if (ALL_VALID_FACT_KEYWORDS.has(cand)) {
      return { fact: cand, confident: true };
    }
    return { fact: `unknown.failed_logins_${n}m`, confident: true };
  }
  if (/(?:latest|last).*(?:transfer\s+or\s+mfs\s+cash-?out|outgoing).*memo/i.test(low)) {
    return { fact: 'f.last_out_memo', confident: true };
  }
  if (/(?:latest|last).*transfer.*memo|memo.*(?:latest|last).*transfer/i.test(low)) {
    return { fact: 'f.last_memo', confident: true };
  }
  if (/(?:latest|last).*password\s+reset.*method|method.*(?:latest|last).*password\s+reset/i.test(low)) {
    return { fact: 'f.last_reset_method', confident: true };
  }
  if (/new\s+device.*(?:latest|last).*device\s+change|device\s+after.*(?:latest|last).*device\s+change/i.test(low)) {
    return { fact: 'f.new_device', confident: true };
  }
  if (/(?:sim\s+(?:was\s+)?swap|sim\s+card\s+(?:was\s+)?replaced)/i.test(low)) {
    return { fact: 'f.mins_since_sim_swap', confident: true };
  }
  if (/device\s+(?:was\s+)?changed|minutes.*device\s+change/i.test(low)) {
    return { fact: 'f.mins_since_device_change', confident: true };
  }
  if (/password\s+(?:was\s+)?reset|minutes.*password\s+reset/i.test(low)) {
    return { fact: 'f.mins_since_reset', confident: true };
  }
  if (/minutes.*failed\s+login|last\s+failed\s+login.*minutes/i.test(low)) {
    return { fact: 'f.mins_since_fail', confident: true };
  }
  if (/minutes.*successful\s+login|last\s+login.*minutes/i.test(low)) {
    return { fact: 'f.mins_since_login', confident: true };
  }
  if (/minutes.*(?:outgoing\s+payment|last\s+outgoing)/i.test(low) && !/\b\d+\s*minutes\s+before\b/i.test(low)) {
    return { fact: 'f.mins_since_out', confident: true };
  }
  if (/largest.*transfer.*60\s*minutes/i.test(low)) {
    return { fact: 'f.tr_max_60m', confident: true };
  }

  // Built-in facts
  if (/available\s+balance|balance\s+(?:just\s+)?before/i.test(low)) {
    return { fact: 'account.balance', confident: true };
  }
  if (/dhaka.*hour|hour.*dhaka|hour\s+when\s+the\s+event/i.test(low)) {
    return { fact: 'txn.hour', confident: true };
  }
  if (/home\s+(?:city|district|geo)|home_geo|usual\s+(?:city|district)|made\s+from.*home/i.test(low)) {
    if (/customer(?:'s)?\s+(?:usual\s+(?:city|district)|home)|customer\.home_geo/i.test(low) && !/same\s+as|matches|equals|is\s+exactly/i.test(low)) {
      return { fact: 'event.customer.home_geo', confident: true };
    }
    return { fact: 'txn.geo_is_home', confident: true };
  }
  if (/percent(?:age)?\s+of.*monthly\s+(?:average|outgoing)|monthly\s+average\s+outgoing.*percent|avg_monthly_out/i.test(low)) {
    return { fact: 'txn.amount_pct_of_monthly_avg', confident: true };
  }
  if (/minutes\s+(?:that\s+had\s+)?passed.*beneficiary|since.*added.*beneficiary/i.test(low)) {
    return { fact: 'counterparty.mins_since_beneficiary_add', confident: true };
  }
  if (/confirmed.*fraud(?:ster)?|analysts?.*confirmed.*payee/i.test(low)) {
    return { fact: 'counterparty.confirmed_fraud', confident: true };
  }
  if (/days\s+ago.*first\s+paid|first\s+paid.*days\s+ago/i.test(low)) {
    return { fact: 'counterparty.first_seen_days', confident: true };
  }
  if (/(?:payee|counterparty).*never\s+paid\s+before|whether\s+the\s+payee\s+is\s+new|payee\s+is\s+new/i.test(low)) {
    return { fact: 'counterparty.is_new', confident: true };
  }

  // Event fields
  if (/average\s+monthly\s+outgoing/i.test(low)) return { fact: 'event.customer.avg_monthly_out', confident: true };
  if (/account\s+age|days\s+since.*account\s+was\s+opened/i.test(low)) return { fact: 'event.customer.account_age_days', confident: true };
  if (/last\s+active\s+days|days\s+since.*last\s+active/i.test(low)) return { fact: 'event.customer.last_active_days', confident: true };
  if (/customer(?:'s)?\s+segment|elderly\s+customer|salaried\s+customer|student\s+customer|business\s+customer/i.test(low)) return { fact: 'event.customer.segment', confident: true };
  if (/age\s+band|aged\s+60|customer(?:'s)?\s+age/i.test(low)) return { fact: 'event.customer.age_band', confident: true };
  if (/customer\s+id/i.test(low)) return { fact: 'event.customer.id', confident: true };
  if (/merchant(?:'s)?\s+category|what\s+the\s+merchant\s+sells/i.test(low)) return { fact: 'event.merchant.category', confident: true };
  if (/merchant(?:'s)?\s+country/i.test(low)) return { fact: 'event.merchant.country', confident: true };
  if (/merchant(?:'s)?\s+id/i.test(low)) return { fact: 'event.merchant.id', confident: true };
  if (/entry\s+mode|how\s+the\s+card\s+was\s+used/i.test(low)) return { fact: 'event.entry_mode', confident: true };
  if (/biller\s+category|kind\s+of\s+bill/i.test(low)) return { fact: 'event.biller_category', confident: true };
  if (/source\s+country|where\s+the\s+remittance\s+came\s+from/i.test(low)) return { fact: 'event.source_country', confident: true };
  if (/salary\s+source|who\s+paid\s+the\s+salary/i.test(low)) return { fact: 'event.source', confident: true };
  if (/payee(?:'s)?\s+bank/i.test(low)) return { fact: 'event.counterparty.bank', confident: true };
  if (/payee(?:'s)?\s+name/i.test(low)) return { fact: 'event.counterparty.name', confident: true };
  if (/payee(?:'s)?\s+account/i.test(low)) return { fact: 'event.counterparty.account_id', confident: true };
  if (/first\s+seen\s+date/i.test(low)) return { fact: 'event.counterparty.first_seen', confident: true };
  if (/rail|sent\s+by\s+(?:npsb|beftn|rtgs|internal)/i.test(low)) return { fact: 'event.rail', confident: true };
  if (/memo/i.test(low)) return { fact: 'event.memo', confident: true };
  if (/agent\s+id/i.test(low)) return { fact: 'event.agent_id', confident: true };
  if (/card\s+id/i.test(low)) return { fact: 'event.card_id', confident: true };
  if (/device\s+id/i.test(low)) return { fact: 'event.device_id', confident: true };
  if (/\bgeo\b|city\s+or\s+district/i.test(low)) return { fact: 'event.geo', confident: true };
  if (/amount/i.test(low)) return { fact: 'event.amount', confident: true };
  if (/account\s+id/i.test(low)) return { fact: 'event.account_id', confident: true };
  if (/event\s+type|transaction\s+type/i.test(low)) return { fact: 'event.type', confident: true };

  return { fact: 'unknown.fact', confident: false };
}

function parseLeaf(
  clause: string,
  quotes: string[]
): { cond: Condition; confident: boolean } {
  const trimmed = clause.trim().replace(/\.+$/, '').trim();
  const low = trimmed.toLowerCase();

  // Empty list of conditions
  if (/all of an empty list of conditions/i.test(low)) {
    return { cond: { all: [] }, confident: true };
  }
  if (/any(?: one)? of an empty list of conditions/i.test(low)) {
    return { cond: { any: [] }, confident: true };
  }

  // Shortcut: "it's a transfer to a payee they/this customer have/has never paid before"
  if (/transfer to a payee (?:they|this customer|the customer) (?:have|has) never paid before/i.test(low)) {
    return { cond: { fact: 'counterparty.is_new', op: 'eq', value: true }, confident: true };
  }

  // Shortcut: "sent by RTGS/NPSB/BEFTN/INTERNAL"
  const sentRail = /\b(?:sent by|over|via)\s+(npsb|beftn|rtgs|internal)\b/i.exec(low);
  if (sentRail) {
    return {
      cond: { fact: 'event.rail', op: 'eq', value: sentRail[1].toUpperCase() },
      confident: true,
    };
  }

  // Shortcut: "elderly customers", "the customer is elderly", "aged 60 or more"
  const segMatch = /^(?:the customer is )?(?:an? )?(student|salaried|business|elderly|expat family|general)(?:\s+customers?)?$/i.exec(low)
    || /^(?:an? )?(student|salaried|business|elderly|expat family|general)\s+customers?$/i.exec(low);
  if (segMatch) {
    return {
      cond: {
        fact: 'event.customer.segment',
        op: 'eq',
        value: segMatch[1].toUpperCase().replace(/\s+/g, '_'),
      },
      confident: true,
    };
  }
  if (/aged 60 or more/i.test(low)) {
    return { cond: { fact: 'event.customer.age_band', op: 'eq', value: '60+' }, confident: true };
  }

  // Shortcut: "event is a <type>"
  const eventTypeEq = /^(?:it(?:'s| is)\s+(?:a|an)\s+|the\s+event\s+is\s+(?:a|an)\s+)(transfer|mfs cash-?out|card payment|bill payment|login|sim swap|device change|password reset|beneficiary add|salary credit|incoming remittance|analyst verdict)$/i.exec(low);
  if (eventTypeEq) {
    return {
      cond: {
        fact: 'event.type',
        op: 'eq',
        value: parseTypedLiteral(eventTypeEq[1], quotes) as string,
      },
      confident: true,
    };
  }

  // "is missing or null"
  if (/is missing or null\s*$/i.test(low)) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'is_missing' }, confident };
  }

  // "contains any of these, ignoring case: ..."
  const containsM = /\bcontains any of (?:these|the following),?\s*ignoring case\s*:?\s*([\s\S]+)$/i.exec(trimmed);
  if (containsM) {
    const left = trimmed.slice(0, containsM.index);
    const { fact, confident } = matchFactKeyword(left);
    const vals = parseListValues(containsM[1], quotes).map((v) => String(v));
    return { cond: { fact, op: 'contains_any', value: vals }, confident };
  }

  // "is one of ..." / "is none of ..."
  const listM = /\bis (one|none) of(?:\s+(?:these|the following))?\s*:?\s*([\s\S]+)$/i.exec(trimmed);
  if (listM) {
    const op: Operator = listM[1].toLowerCase() === 'one' ? 'in' : 'not_in';
    const left = trimmed.slice(0, listM.index);
    const { fact, confident } = matchFactKeyword(left);
    const vals = parseListValues(listM[2], quotes);
    return { cond: { fact, op, value: vals }, confident };
  }

  // "is not equal to ..." / "is something other than ..."
  const neqM = /\b(?:is not equal to|is something other than|does not equal)\s+([\s\S]+)$/i.exec(trimmed);
  if (neqM) {
    const left = trimmed.slice(0, neqM.index);
    const { fact, confident } = matchFactKeyword(left);
    const val = parseTypedLiteral(neqM[1], quotes);
    return { cond: { fact, op: 'neq', value: val }, confident };
  }

  // Numeric comparisons (§1.7 exact boundary phrases)
  // gte: "X or more", "at least X"
  // lte: "X or less", "no more than X", "at most X"
  // gt: "more than X", "greater than X"
  // lt: "less than X", "fewer than X"
  const gtePost = /(-?\d+)\s+(?:taka\s+|minutes?\s+(?:ago\s+)?)?or\s+more\b/i.exec(trimmed);
  if (gtePost) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'gte', value: Number(gtePost[1]) }, confident };
  }
  const ltePost = /(-?\d+)\s+(?:taka\s+|minutes?\s+(?:ago\s+)?)?or\s+less\b/i.exec(trimmed);
  if (ltePost) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'lte', value: Number(ltePost[1]) }, confident };
  }
  const gtePre = /\bat\s+least\s+(-?\d+)\b/i.exec(trimmed);
  if (gtePre) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'gte', value: Number(gtePre[1]) }, confident };
  }
  const ltePre = /\b(?:no\s+more\s+than|at\s+most)\s+(-?\d+)\b/i.exec(trimmed);
  if (ltePre) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'lte', value: Number(ltePre[1]) }, confident };
  }
  const gtPre = /\b(?:more|greater)\s+than\s+(-?\d+)\b/i.exec(trimmed);
  if (gtPre) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'gt', value: Number(gtPre[1]) }, confident };
  }
  const ltPre = /\b(?:less|fewer)\s+than\s+(-?\d+)\b/i.exec(trimmed);
  if (ltPre) {
    const { fact, confident } = matchFactKeyword(trimmed);
    return { cond: { fact, op: 'lt', value: Number(ltPre[1]) }, confident };
  }

  // Equality: "is equal to X" / "equals X" BEFORE bare "is X"
  const eqExplicit = /\b(?:is equal to|equals)\s+([\s\S]+)$/i.exec(trimmed);
  if (eqExplicit) {
    const left = trimmed.slice(0, eqExplicit.index);
    const { fact, confident } = matchFactKeyword(left);
    const val = parseTypedLiteral(eqExplicit[1], quotes);
    return { cond: { fact, op: 'eq', value: val }, confident };
  }

  // Boolean fact shorthand when no explicit "equals" / "is X" value
  if (/\bconfirmed\s+(?:as\s+)?(?:a\s+)?fraud(?:ster)?\s*$/i.test(low)) {
    return { cond: { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true }, confident: true };
  }
  if (/\b(?:payee|counterparty)\s+is\s+new\s*$/i.test(low)) {
    return { cond: { fact: 'counterparty.is_new', op: 'eq', value: true }, confident: true };
  }
  if (/\bgeo\s+is\s+home\s*$/i.test(low) || /\bfrom\s+(?:the\s+)?home\s+(?:city|district|geo)\s*$/i.test(low)) {
    return { cond: { fact: 'txn.geo_is_home', op: 'eq', value: true }, confident: true };
  }

  // Fallback bare "is X"
  const eqM = /\bis\s+([\s\S]+)$/i.exec(trimmed);
  if (eqM) {
    const left = trimmed.slice(0, eqM.index);
    const { fact, confident } = matchFactKeyword(left);
    const val = parseTypedLiteral(eqM[1], quotes);
    return { cond: { fact, op: 'eq', value: val }, confident };
  }

  const { fact } = matchFactKeyword(trimmed);
  return { cond: { fact, op: 'eq', value: true }, confident: false };
}

function parseConditionExpr(
  raw: string,
  quotes: string[]
): { cond: Condition; confident: boolean } {
  let s = raw.trim().replace(/\.+$/, '').trim();
  // Strip outer redundant parens if balanced
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < s.length - 1; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      if (depth === 0) {
        balanced = false;
        break;
      }
    }
    if (balanced) s = s.slice(1, -1).trim();
    else break;
  }

  // Spoken list prefix: "three things come together: ..." / "all of these: ..." / "any one of these: ..."
  const allColon = /^(?:all of (?:these|the following)|(?:two|three|four|five|six|\d+)\s+things(?:\s+come\s+together)?)\s*:\s*([\s\S]+)$/i.exec(s);
  if (allColon) {
    const items = splitTopLevelList(allColon[1]);
    // Also handle last item having "and ..."
    const expanded: string[] = [];
    for (let idx = 0; idx < items.length; idx++) {
      if (idx === items.length - 1) {
        const sub = splitByConnector(items[idx].replace(/^and\s+/i, ''), 'and');
        if (sub && items.length === 1) expanded.push(...sub);
        else expanded.push(items[idx].replace(/^and\s+/i, ''));
      } else {
        expanded.push(items[idx]);
      }
    }
    const parsed = expanded.map((item) => parseConditionExpr(item, quotes));
    return {
      cond: { all: parsed.map((p) => p.cond) },
      confident: parsed.every((p) => p.confident),
    };
  }

  const anyColon = /^(?:any(?: one)? of (?:these|the following)|at least one of (?:these|the following))\s*:\s*([\s\S]+)$/i.exec(s);
  if (anyColon) {
    const items = splitTopLevelList(anyColon[1]).map((item) =>
      item.replace(/^(?:or|and)\s+/i, '')
    );
    const parsed = items.map((item) => parseConditionExpr(item, quotes));
    return {
      cond: { any: parsed.map((p) => p.cond) },
      confident: parsed.every((p) => p.confident),
    };
  }

  // Negation: "it is not the case that ..."
  const notM = /^it is not the case that\s+([\s\S]+)$/i.exec(s);
  if (notM) {
    const inner = parseConditionExpr(notM[1], quotes);
    return { cond: { not: inner.cond }, confident: inner.confident };
  }

  // "on top of both of those ..." / "both ... and ..."
  // Handle top-level "and" connector first (splitting carefully outside either/both/parens)
  const andParts = splitTopLevelLogical(s, 'and');
  if (andParts && andParts.length > 1) {
    const parsed = andParts.map((p) => {
      const cleaned = p.replace(/^(?:both|on top of (?:both|all) of those,?)\s+/i, '').trim();
      return parseConditionExpr(cleaned, quotes);
    });
    return {
      cond: { all: parsed.map((p) => p.cond) },
      confident: parsed.every((p) => p.confident),
    };
  }

  // Strip "both " prefix if it wasn't split
  if (/^both\s+/i.test(s)) {
    const stripped = s.replace(/^both\s+/i, '').trim();
    const parts = splitTopLevelLogical(stripped, 'and');
    if (parts && parts.length > 1) {
      const parsed = parts.map((p) => parseConditionExpr(p, quotes));
      return {
        cond: { all: parsed.map((p) => p.cond) },
        confident: parsed.every((p) => p.confident),
      };
    }
  }

  // Strip "either " prefix and split on "or"
  const eitherStripped = s.replace(/^(?:on top of (?:both|all) of those,?\s+)?either\s+/i, '').trim();
  const orParts = splitTopLevelLogical(eitherStripped, 'or');
  if (orParts && orParts.length > 1) {
    const parsed = orParts.map((p) => parseConditionExpr(p, quotes));
    return {
      cond: { any: parsed.map((p) => p.cond) },
      confident: parsed.every((p) => p.confident),
    };
  }

  return parseLeaf(s, quotes);
}

/**
 * Splits a condition string at top level respecting "either ... or ...", "both ... and ...",
 * "all of these: ...", "any one of these: ...", and parentheses.
 */
function splitTopLevelLogical(s: string, target: 'and' | 'or'): string[] | null {
  const parts: string[] = [];
  let parenDepth = 0;
  let eitherDepth = 0;
  let bothDepth = 0;
  let cur = '';
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    if (ch === '(') {
      parenDepth++;
      cur += ch;
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      cur += ch;
      i++;
      continue;
    }

    if (parenDepth === 0 && (i === 0 || /[\s,;]/.test(s[i - 1]))) {
      const slice = s.slice(i);

      if (/^either\b\s+/i.test(slice)) {
        eitherDepth++;
        cur += slice.slice(0, 6);
        i += 6;
        continue;
      }
      if (/^both\b\s+/i.test(slice)) {
        bothDepth++;
        cur += slice.slice(0, 4);
        i += 4;
        continue;
      }

      if (target === 'and' && eitherDepth === 0 && bothDepth === 0) {
        const m = /^(?:,\s*)?(?:and\s+on\s+top\s+of\s+(?:both|all)\s+of\s+those\s+|and\s+)/i.exec(slice);
        if (m) {
          if (cur.trim()) parts.push(cur.trim());
          cur = '';
          i += m[0].length;
          continue;
        }
      }

      if (target === 'and' && bothDepth > 0) {
        const m = /^(?:,\s*)?and\s+/i.exec(slice);
        if (m) {
          bothDepth--;
          if (cur.trim()) parts.push(cur.trim());
          cur = '';
          i += m[0].length;
          continue;
        }
      }

      if (target === 'or' && eitherDepth > 0) {
        const m = /^(?:,\s*)?or\s+/i.exec(slice);
        if (m) {
          const after = slice.slice(m[0].length);
          if (!/^(?:more|less|fewer|null)\b/i.test(after)) {
            eitherDepth--;
            if (cur.trim()) parts.push(cur.trim());
            cur = '';
            i += m[0].length;
            continue;
          }
        }
      }

      if (target === 'or' && eitherDepth === 0 && bothDepth === 0) {
        const m = /^(?:,\s*)?or\s+/i.exec(slice);
        if (m) {
          const after = slice.slice(m[0].length);
          const beforeTrim = cur.trim().toLowerCase();
          if (!/^(?:more|less|fewer|null)\b/i.test(after) && !/\bmissing$/i.test(beforeTrim)) {
            if (cur.trim()) parts.push(cur.trim());
            cur = '';
            i += m[0].length;
            continue;
          }
        }
      }
    }

    cur += ch;
    i++;
  }

  if (cur.trim()) parts.push(cur.trim());
  return parts.length > 1 ? parts : null;
}

export function deterministicCompileRule(raw: RawRule): {
  rule: CompiledRule;
  confident: boolean;
} {
  const { decision, reason, freeze, stop, conditionText } = extractOutcomeAndCondition(raw.text);
  const { text: masked, quotes } = maskQuotes(conditionText);
  const { cond, confident } = parseConditionExpr(masked, quotes);

  return {
    rule: {
      id: raw.id,
      priority: raw.priority,
      enabled: raw.enabled,
      when: cond,
      then: freeze ? { decision, reason, freeze: true } : { decision, reason },
      stop,
    },
    confident,
  };
}

function validateConditionShape(cond: unknown, depth = 0): cond is Condition {
  if (depth > 8 || typeof cond !== 'object' || cond === null || Array.isArray(cond)) {
    return false;
  }
  const obj = cond as Record<string, unknown>;
  if ('all' in obj && Array.isArray(obj.all)) {
    return obj.all.every((c) => validateConditionShape(c, depth + 1));
  }
  if ('any' in obj && Array.isArray(obj.any)) {
    return obj.any.every((c) => validateConditionShape(c, depth + 1));
  }
  if ('not' in obj) {
    return validateConditionShape(obj.not, depth + 1);
  }
  if ('fact' in obj && typeof obj.fact === 'string' && 'op' in obj && typeof obj.op === 'string') {
    return VALID_OPERATORS.has(obj.op as Operator);
  }
  return false;
}

const LLM_SYSTEM_PROMPT = `You compile English bank fraud rules (Rule Language §1.7) into exact JSON ASTs.
Given a JSON array of {"id": string, "text": string}, return a JSON object:
{"rules": [{"id": string, "when": <condition>, "then": {"decision": "APPROVE"|"HOLD"|"DECLINE", "reason": <reason>, "freeze": boolean}, "stop": boolean}, ...]}

Condition schema (no other keys):
- {"fact": string, "op": "eq"|"neq"|"gt"|"gte"|"lt"|"lte"|"in"|"not_in"|"contains_any"|"is_missing", "value": any} (omit "value" or set null for "is_missing")
- {"all": [<condition>, ...]}
- {"any": [<condition>, ...]}
- {"not": <condition>}

Reasons: "ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING", "DORMANT_REACTIVATION", "NONE".
"freeze" is true ONLY when decision is "DECLINE" and text says "freeze the account" (otherwise false).
"stop" is true when text says "don't check any further rules", false when "keep checking the rest".

Conventions (§1.7):
- Preserve exact quoted string casing, spacing, and Bangla characters.
- Preserve exact types: "the number 1" -> 1 (number), "the string \\"7000\\"" -> "7000" (string), true/false -> boolean, null -> null.
- Boundaries: "X or more"/"at least X" -> gte; "X or less"/"no more than X" -> lte; "more than X" -> gt; "less than X" -> lt.
- "is not equal to"/"is something other than" -> neq; "it is not the case that ..." -> {"not": ...}; "is missing or null" -> is_missing.
- "is one of" -> in (array); "is none of" -> not_in (array); "contains any of these, ignoring case:" -> contains_any (array of strings); empty list -> [].
- "it's a transfer to a payee they/this customer have/has never paid before" -> {"fact": "counterparty.is_new", "op": "eq", "value": true}.
- Match the EXACT time window in minutes (15m vs 30m vs 60m etc.) and whether the current event counts!
- If a rule mentions a concept, metric, or time window NOT defined in the Keyword Table below (e.g. a risk score or failed logins over 10 minutes), use "unknown.<short_snake_name>" as "fact". NEVER invent a feature name not in the table!

Complete Keyword Table (§2):
Event types (for event.type): LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT.
Event fields:
- event.type, event.amount, event.account_id, event.customer.id
- event.customer.segment (STUDENT|SALARIED|BUSINESS|ELDERLY|EXPAT_FAMILY|GENERAL)
- event.customer.age_band (18-25|26-35|36-45|46-59|60+)
- event.customer.account_age_days, event.customer.last_active_days, event.customer.avg_monthly_out, event.customer.home_geo
- event.geo, event.device_id, event.rail (NPSB|BEFTN|RTGS|INTERNAL), event.memo
- event.counterparty.account_id, event.counterparty.bank, event.counterparty.name, event.counterparty.first_seen
- event.agent_id, event.card_id, event.merchant.id, event.merchant.category, event.merchant.country, event.entry_mode (ONLINE|POS)
- event.biller_category, event.source, event.source_country, event.success
- event.old_device_id, event.new_device_id, event.method
- event.beneficiary.account_id, event.beneficiary.bank, event.beneficiary.name, event.ref_seq, event.verdict (FRAUD|LEGIT)
Built-in facts:
- account.balance (available balance just before this event; money-out only)
- txn.hour (Dhaka hour 0-23; money-out only)
- txn.geo_is_home (geo == customer.home_geo; money-out with geo only)
- txn.amount_pct_of_monthly_avg (floor(amount*100/max(1,avg_monthly_out)); money-out only)
- counterparty.is_new (first_seen is null; TRANSFER only)
- counterparty.first_seen_days (Dhaka calendar days since first_seen; TRANSFER only)
- counterparty.confirmed_fraud (payee confirmed fraudster by analyst FRAUD verdict; TRANSFER only)
- counterparty.mins_since_beneficiary_add (full mins since customer added payee as beneficiary; TRANSFER only)
Features (exact names only):
- f.agents_90m: distinct agent_id in MFS_CASHOUT of same account_id in 90m (current counts)
- f.bills_20m: count BILL_PAY of same account_id in 20m (current does not count)
- f.card_30m: count CARD_TXN of same card_id in 30m (current does not count)
- f.card_cnt_5m: count CARD_TXN of same card_id in 5m (current does not count)
- f.card_count_10m: count CARD_TXN of same card_id in 10m (current does not count)
- f.card_max_120m: max amount of CARD_TXN of same card_id in 120m (current counts)
- f.card_max_30m: max amount of CARD_TXN of same card_id in 30m (current does not count)
- f.card_txn_15m: count CARD_TXN of same card_id in 15m (current does not count)
- f.cash_count_60m: count MFS_CASHOUT of same customer.id in 60m (current does not count)
- f.cash_max_45m: max amount of MFS_CASHOUT of same account_id in 45m (current does not count)
- f.cashouts_10m: count MFS_CASHOUT of same account_id in 10m (current does not count)
- f.cp_senders_30m: distinct account_id in TRANSFER to same counterparty.account_id in 30m (current counts)
- f.cust_amt_60m: sum amount over TRANSFER/LOGIN of same customer.id in 60m (current does not count)
- f.dev_big_60m: count TRANSFER/MFS_CASHOUT of same device_id with amount >= 10000 in 60m (current does not count)
- f.dev_fail_30m: count failed LOGIN of same device_id in 30m (current does not count)
- f.dev_people_60m: distinct customer.id in LOGIN/TRANSFER of same device_id in 60m (current does not count)
- f.devices_60m: distinct device_id in LOGIN of same customer.id in 60m (current does not count)
- f.failed_25m: count failed LOGIN of same customer.id in 25m (current does not count)
- f.failed_logins_20m, f.failed_logins_30m, f.failed_logins_45m, f.failed_logins_60m: count failed LOGIN of same customer.id in N min (ONLY N=20,30,45,60 exist)
- f.last_memo: memo of latest earlier TRANSFER of same account_id
- f.last_out_memo: memo of latest earlier TRANSFER or MFS_CASHOUT of same account_id
- f.last_reset_method: method of latest earlier PASSWORD_RESET of same customer.id
- f.mins_since_device_change: mins since latest DEVICE_CHANGE of same customer.id
- f.mins_since_fail: mins since latest failed LOGIN of same customer.id
- f.mins_since_login: mins since latest successful LOGIN of same customer.id
- f.mins_since_out: mins since latest outgoing payment (TRANSFER/MFS_CASHOUT/CARD_TXN/BILL_PAY) of same account_id
- f.mins_since_reset: mins since latest PASSWORD_RESET of same customer.id
- f.mins_since_sim_swap: mins since latest SIM_SWAP of same customer.id
- f.new_device: new_device_id of latest DEVICE_CHANGE of same customer.id
- f.out_cnt_60m: count outgoing payments (TRANSFER/MFS_CASHOUT/CARD_TXN/BILL_PAY) of same account_id in 60m (current does not count)
- f.out_count_10m, f.out_count_15m, f.out_count_20m, f.out_count_25m, f.out_count_30m: count outgoing payments of same account_id in N min (ONLY N=10,15,20,25,30 exist)
- f.out_new_sum_90m: sum amount of earlier TRANSFER of same account_id with first_seen null/missing in 90m (current does not count)
- f.out_sum_30m_inc: sum amount of outgoing payments of same account_id in 30m (current counts)
- f.out_sum_15m, f.out_sum_30m, f.out_sum_60m, f.out_sum_90m: sum amount of outgoing payments of same account_id in N min (ONLY N=15,30,60,90 exist; current does not count)
- f.payers_60m: distinct account_id in earlier TRANSFER to same counterparty.account_id in 60m (current does not count)
- f.senders_15m: distinct account_id in TRANSFER to same counterparty.account_id in 15m (current counts)
- f.senders_to_cp_60m: distinct account_id in TRANSFER to same counterparty.account_id in 60m (current counts)
- f.small_card_10m: count earlier CARD_TXN of same card_id with amount <= 100 in 10m
- f.tr_max_60m: max amount of earlier TRANSFER of same account_id in 60m`;

const LLM_TOTAL_BUDGET_MS = 6000;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getGeminiModelCascade(): string[] {
  const primary = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  const fallback1 = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
  const fallback2 = 'gemini-3.6-flash';
  return Array.from(new Set([primary, fallback1, fallback2]));
}

async function callGeminiBatch(
  rules: Array<{ id: string; text: string }>,
  model: string,
  geminiKey: string,
  timeoutMs: number
): Promise<{ status: number; rules?: Array<Record<string, unknown>> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: LLM_SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(rules) }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
            ...(model.includes('gemini-3.') ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {}),
          },
        }),
      }
    );
    if (!resp.ok) {
      return { status: resp.status };
    }
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const jsonText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    if (!jsonText) return { status: 502 };
    const parsed = JSON.parse(jsonText) as
      | { rules?: Array<Record<string, unknown>> }
      | Array<Record<string, unknown>>;
    const arr = Array.isArray(parsed) ? parsed : parsed.rules;
    if (!Array.isArray(arr)) return { status: 502 };
    return { status: 200, rules: arr };
  } catch {
    return { status: 408 };
  } finally {
    clearTimeout(timer);
  }
}

async function compileChunkWithLLM(
  chunk: RawRule[],
  geminiKey: string | undefined,
  openaiKey: string | undefined,
  deadline: number
): Promise<Map<string, CompiledRule> | null> {
  if (chunk.length === 0) return new Map();
  const payload = chunk.map((r) => ({ id: r.id, text: r.text }));

  if (geminiKey) {
    const cascade = getGeminiModelCascade();
    // Retry primary once on 429/timeout, then try fallback models, all within 6s budget
    const attempts = [cascade[0], cascade[1] ?? cascade[0], cascade[2] ?? cascade[0], cascade[0]];
    for (let i = 0; i < attempts.length; i++) {
      const remaining = deadline - Date.now();
      if (remaining < 400) break;
      const model = attempts[i];
      const attemptTimeout = Math.min(i === 0 ? 3800 : 2100, remaining - 50);
      const res = await callGeminiBatch(payload, model, geminiKey, attemptTimeout);
      if (process.env.DEBUG_COMPILER) {
        console.error('[DEBUG_COMPILER]', model, 'chunk=', chunk.length, 'status=', res.status, 'count=', res.rules?.length);
      }

      if (res.status === 200 && res.rules) {
        const out = new Map<string, CompiledRule>();
        const byId = new Map<string, Record<string, unknown>>();
        for (const item of res.rules) {
          if (item && typeof item.id === 'string') {
            byId.set(item.id, item);
          }
        }
        let allValid = true;
        for (const raw of chunk) {
          const item = byId.get(raw.id);
          if (!item || !validateConditionShape(item.when)) {
            if (process.env.DEBUG_COMPILER) console.error('[DEBUG_COMPILER] bad when for', raw.id, item);
            allValid = false;
            break;
          }
          const thenObj = item.then as Record<string, unknown> | undefined;
          if (!thenObj || !DECISION_SET.has(thenObj.decision as Decision)) {
            if (process.env.DEBUG_COMPILER) console.error('[DEBUG_COMPILER] bad decision for', raw.id, item.then);
            allValid = false;
            break;
          }
          if (!REASON_SET.has(thenObj.reason as FraudReason)) {
            if (process.env.DEBUG_COMPILER) console.error('[DEBUG_COMPILER] bad reason for', raw.id, item.then);
            allValid = false;
            break;
          }
          if (typeof item.stop !== 'boolean') {
            if (process.env.DEBUG_COMPILER) console.error('[DEBUG_COMPILER] bad stop for', raw.id, item.stop);
            allValid = false;
            break;
          }
          const det = extractOutcomeAndCondition(raw.text);
          out.set(raw.id, {
            id: raw.id,
            priority: raw.priority,
            enabled: raw.enabled,
            when: item.when,
            then: det.freeze
              ? { decision: det.decision, reason: det.reason, freeze: true }
              : { decision: det.decision, reason: det.reason },
            stop: det.stop,
          });
        }
        if (allValid && out.size === chunk.length) {
          return out;
        }
      }

      // Brief backoff on 429 or 503 if time remains in the 6s budget
      if ((res.status === 429 || res.status === 503) && i + 1 < attempts.length) {
        const waitLeft = deadline - Date.now();
        if (waitLeft > 600) {
          await sleepMs(150);
        }
      }
    }
  } else if (openaiKey) {
    const remaining = deadline - Date.now();
    if (remaining < 400) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: LLM_SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(payload) },
          ],
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const jsonText = data.choices?.[0]?.message?.content ?? '';
        const parsed = JSON.parse(jsonText) as { rules?: Array<Record<string, unknown>> };
        if (Array.isArray(parsed.rules)) {
          const out = new Map<string, CompiledRule>();
          const byId = new Map<string, Record<string, unknown>>();
          for (const item of parsed.rules) {
            if (item && typeof item.id === 'string') byId.set(item.id, item);
          }
          let allValid = true;
          for (const raw of chunk) {
            const item = byId.get(raw.id);
            if (!item || !validateConditionShape(item.when)) {
              allValid = false;
              break;
            }
            const det = extractOutcomeAndCondition(raw.text);
            out.set(raw.id, {
              id: raw.id,
              priority: raw.priority,
              enabled: raw.enabled,
              when: item.when,
              then: det.freeze
                ? { decision: det.decision, reason: det.reason, freeze: true }
                : { decision: det.decision, reason: det.reason },
              stop: det.stop,
            });
          }
          if (allValid && out.size === chunk.length) return out;
        }
      }
    } catch {
      // fall through to deterministic fallback
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function compileBatchWithLLM(
  enabledRules: RawRule[]
): Promise<Map<string, CompiledRule> | null> {
  if (enabledRules.length === 0) return new Map();

  const geminiKey = process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  if (!geminiKey && !openaiKey) return null;

  const deadline = Date.now() + LLM_TOTAL_BUDGET_MS;
  const chunkSize = 5;
  const chunks: RawRule[][] = [];
  for (let i = 0; i < enabledRules.length; i += chunkSize) {
    chunks.push(enabledRules.slice(i, i + chunkSize));
  }

  const chunkMaps = await Promise.all(
    chunks.map((c) => compileChunkWithLLM(c, geminiKey, openaiKey, deadline))
  );
  const merged = new Map<string, CompiledRule>();
  for (const m of chunkMaps) {
    if (m) {
      for (const [k, v] of m.entries()) {
        merged.set(k, v);
      }
    }
  }
  return merged;
}

export async function compileRule(raw: RawRule): Promise<CompiledRule> {
  if (!raw.enabled) {
    const det = extractOutcomeAndCondition(raw.text);
    return {
      id: raw.id,
      priority: raw.priority,
      enabled: false,
      when: { all: [] },
      then: det.freeze
        ? { decision: det.decision, reason: det.reason, freeze: true }
        : { decision: det.decision, reason: det.reason },
      stop: det.stop,
    };
  }
  const batch = await compileBatchWithLLM([raw]);
  const llmRule = batch?.get(raw.id);
  if (llmRule) {
    return llmRule;
  }
  return deterministicCompileRule(raw).rule;
}

export async function compileRuleset(raw: RawRuleset): Promise<CompiledRuleset> {
  const enabledRules = raw.rules.filter((r) => r.enabled);
  const llmMap = await compileBatchWithLLM(enabledRules);

  const compiledRules: CompiledRule[] = raw.rules.map((r) => {
    if (!r.enabled) {
      const det = extractOutcomeAndCondition(r.text);
      return {
        id: r.id,
        priority: r.priority,
        enabled: false,
        when: { all: [] },
        then: det.freeze
          ? { decision: det.decision, reason: det.reason, freeze: true }
          : { decision: det.decision, reason: det.reason },
        stop: det.stop,
      };
    }
    const fromLlm = llmMap?.get(r.id);
    if (fromLlm) return fromLlm;
    return deterministicCompileRule(r).rule;
  });

  return {
    version: raw.version,
    default: {
      decision: raw.default.decision,
      reason: raw.default.reason,
    },
    rules: compiledRules,
  };
}

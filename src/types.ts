export type EventType =
  | 'SESSION_START'
  | 'SESSION_END'
  | 'RULES_UPDATE'
  | 'LOGIN'
  | 'DEVICE_CHANGE'
  | 'SIM_SWAP'
  | 'PASSWORD_RESET'
  | 'BENEFICIARY_ADD'
  | 'TRANSFER'
  | 'MFS_CASHOUT'
  | 'CARD_TXN'
  | 'BILL_PAY'
  | 'SALARY_CREDIT'
  | 'REMITTANCE_IN'
  | 'ANALYST_VERDICT';

export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE';
export type ResponseDecision = Decision | 'ACK';

export type FraudReason =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';

export type SystemReason =
  | 'ACCOUNT_FROZEN'
  | 'INSUFFICIENT_FUNDS'
  | 'HOLD_CAPACITY_EXCEEDED';

export type ReasonCode = FraudReason | SystemReason;

export type Rail = 'NPSB' | 'BEFTN' | 'RTGS' | 'INTERNAL';
export type EntryMode = 'ONLINE' | 'POS';
export type Verdict = 'FRAUD' | 'LEGIT';
export type CustomerSegment =
  | 'STUDENT'
  | 'SALARIED'
  | 'BUSINESS'
  | 'ELDERLY'
  | 'EXPAT_FAMILY'
  | 'GENERAL';
export type AgeBand = '18-25' | '26-35' | '36-45' | '46-59' | '60+';

export interface CustomerBlock {
  id: string;
  segment: CustomerSegment;
  age_band: AgeBand;
  account_age_days: number;
  last_active_days: number;
  avg_monthly_out: number;
  home_geo: string;
}

export interface CounterpartyBlock {
  account_id: string;
  bank: string;
  name: string;
  first_seen: string | null;
}

export interface BeneficiaryBlock {
  account_id: string;
  bank: string;
  name: string;
}

export interface MerchantBlock {
  id: string;
  category: string;
  country: string;
}

export interface AccountConfig {
  account_id: string;
  customer_id: string;
  balance: number;
}

export interface RawRule {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
}

export interface RawRuleset {
  version: string;
  default: {
    decision: Decision;
    reason: FraudReason;
  };
  rules: RawRule[];
}

export interface SessionConfig {
  night_start: string;
  night_end: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: AccountConfig[];
  rules: RawRuleset;
}

export interface BankEvent {
  session_id: string;
  seq: number;
  type: EventType;
  ts: string;
  received_at: string;
  customer?: CustomerBlock;
  account_id?: string;
  amount?: number;
  rail?: Rail;
  device_id?: string;
  geo?: string;
  memo?: string | null;
  counterparty?: CounterpartyBlock;
  agent_id?: string;
  card_id?: string;
  merchant?: MerchantBlock;
  entry_mode?: EntryMode;
  biller_category?: string;
  source?: string;
  source_country?: string;
  success?: boolean;
  old_device_id?: string;
  new_device_id?: string;
  method?: string;
  beneficiary?: BeneficiaryBlock;
  ref_seq?: number;
  verdict?: Verdict;
  config?: SessionConfig;
  rules?: RawRuleset;
  [key: string]: unknown;
}

export type Operator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains_any'
  | 'is_missing';

export type Condition =
  | { fact: string; op: Operator; value?: unknown }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Condition;
  then: {
    decision: Decision;
    reason: FraudReason;
    freeze?: boolean;
  };
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: {
    decision: Decision;
    reason: FraudReason;
  };
  rules: CompiledRule[];
}

export interface FreezeAction {
  type: 'FREEZE';
  account_id: string;
}

export interface DecisionResponse {
  decision: ResponseDecision;
  reason_codes: ReasonCode[];
  matched_rules: string[];
  actions: FreezeAction[];
  balance_after?: number;
  facts?: Record<string, string | number | boolean | null>;
  explanation?: string;
}

export interface ErrorResponse {
  error: string;
}

export interface StoredResult {
  status: number;
  body: DecisionResponse | ErrorResponse;
  payloadCanonical: string;
}

export interface StoredHistoryEvent {
  seq: number;
  tsMs: number;
  event: BankEvent;
}

export interface OpenHold {
  seq: number;
  account_id: string;
  amount: number;
  isInternalTransfer: boolean;
  receiverAccountId?: string;
  resolved?: Verdict;
}

export interface SessionState {
  session_id: string;
  config: {
    night_start: string;
    night_end: string;
    hold_capacity_per_hour: number;
    gap_timeout_ms: number;
  };
  next_expected_seq: number;
  gap_wait_seq: number | null;
  gap_wait_until_ms: number | null;
  waiting_seqs: number[];
  ruleset: CompiledRuleset;
  accounts: Record<
    string,
    {
      account_id: string;
      customer_id: string;
      balance: number;
      frozen: boolean;
    }
  >;
  holds_by_hour: Record<number, number>; // Dhaka hour (0-23) -> count
  open_holds: Record<number, OpenHold>; // seq -> OpenHold
  confirmed_fraud_payees: Record<string, boolean>; // counterparty.account_id -> true
  history: StoredHistoryEvent[]; // valid non-duplicate events processed in seq order
  responses: Record<number, StoredResult>; // seq -> StoredResult
}

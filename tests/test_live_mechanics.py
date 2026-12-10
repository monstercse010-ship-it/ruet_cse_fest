import json
import random
import string
import sys
import time
import urllib.error
import urllib.request

BASE_URL = "https://night-watch-ruet.vercel.app"


def rand_sid(prefix: str) -> str:
    suffix = "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
    return f"{prefix}-{int(time.time() * 1000)}-{suffix}"


def post(payload: dict):
    data = json.dumps(payload).encode("utf-8")
    t0 = time.perf_counter()
    req = urllib.request.Request(
        BASE_URL + "/decide",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status = resp.status
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        status = e.code
        body = json.loads(e.read().decode("utf-8"))
    return status, body, (time.perf_counter() - t0) * 1000.0


def cust(cid="C-1", segment="ELDERLY", age_band="60+", avg_out=10000, home_geo="Dhaka"):
    return {
        "id": cid,
        "segment": segment,
        "age_band": age_band,
        "account_age_days": 500,
        "last_active_days": 2,
        "avg_monthly_out": avg_out,
        "home_geo": home_geo,
    }


def main():
    failures = []

    def check(cond: bool, msg: str):
        if not cond:
            failures.append(msg)

    # =========================================================================
    # PART A: Send all 10 NEW §1.7 rules to LIVE service and test each one!
    # =========================================================================
    sid_a = rand_sid("rules10")
    ten_rules = {
        "version": "R-NEW-10",
        "default": {"decision": "APPROVE", "reason": "NONE"},
        "rules": [
            {
                "id": "R-NEW-01",
                "priority": 10,
                "enabled": True,
                "text": "If it is not the case that both whether geo is exactly home_geo equals true and the amount is less than 20000 Taka, then hold it for the analysts as an account takeover, and keep checking the rest.",
            },
            {
                "id": "R-NEW-02",
                "priority": 20,
                "enabled": True,
                "text": "Decline it as mule activity and freeze the account when all of these: the number of different accounts that sent transfers to the same payee account in the 60 minutes before this event (current event also counts) is 3 or more, and either the payee is confirmed as a fraudster or the available balance just before this event is 100000 Taka or more. Once that matches, don't check any further rules.",
            },
            {
                "id": "R-NEW-03",
                "priority": 30,
                "enabled": True,
                "text": "If the memo is missing or null and the transfer rail is sent by RTGS, then hold it for the analysts with no fraud reason, and keep checking the rest.",
            },
            {
                "id": "R-NEW-04",
                "priority": 40,
                "enabled": True,
                "text": 'If the memo contains any of these, ignoring case: "জরুরি", "ক্যাশ", "লটারি" and the customer is an elderly customer, then hold it for the analysts as a social engineering scam, and keep checking the rest.',
            },
            {
                "id": "R-NEW-05",
                "priority": 50,
                "enabled": True,
                "text": 'If the merchant\'s category is one of: "CRYPTO", "GAMBLING", then decline it as card testing, and don\'t check any further rules.',
            },
            {
                "id": "R-NEW-06",
                "priority": 60,
                "enabled": True,
                "text": 'If the merchant\'s country is none of these: "BD" and how the card was used is ONLINE, then hold it for the analysts as card testing, and keep checking the rest.',
            },
            {
                "id": "R-NEW-07",
                "priority": 70,
                "enabled": True,
                "text": 'If the amount equals the string "7000", then decline it as card testing, and keep checking the rest.',
            },
            {
                "id": "R-NEW-08",
                "priority": 80,
                "enabled": True,
                "text": "If the customer's internal risk score is more than 80, then hold it for the analysts as dormant reactivation, and keep checking the rest.",
            },
            {
                "id": "R-NEW-09",
                "priority": 90,
                "enabled": True,
                "text": "If full minutes passed since the customer last added this payee as a beneficiary is 15 or less, and floor(amount * 100 / max(1, avg_monthly_out)) is 200 or more, and the Dhaka hour is no more than 5, then decline it as dormant reactivation, freeze the account, and don't check any further rules.",
            },
            {
                "id": "R-NEW-10",
                "priority": 100,
                "enabled": True,
                "text": "If the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is at least 3 and the largest amount among card payments of the same card in the 120 minutes before this event (current event also counts) is more than 5000, then decline it as card testing, freeze the account, and don't check any further rules.",
            },
        ],
    }
    st, body, ms = post({
        "session_id": sid_a,
        "seq": 1,
        "ts": "2026-12-10T22:00:00+06:00",
        "received_at": "2026-12-10T22:00:00+06:00",
        "type": "SESSION_START",
        "config": {
            "night_start": "2026-12-10T22:00:00+06:00",
            "night_end": "2026-12-11T04:00:00+06:00",
            "hold_capacity_per_hour": 10,
            "gap_timeout_ms": 1500,
            "accounts": [
                {"account_id": "A-1", "customer_id": "C-1", "balance": 120000},
                {"account_id": "A-2", "customer_id": "C-2", "balance": 120000},
                {"account_id": "A-3", "customer_id": "C-3", "balance": 120000},
                {"account_id": "A-4", "customer_id": "C-4", "balance": 120000},
            ],
            "rules": ten_rules,
        },
    })
    print(f"A1 SESSION_START (10 new rules): status={st} ({ms:.0f}ms)")
    check(st == 200 and body.get("decision") == "ACK", f"A1 failed: {st} {body}")

    # seq 2: amount=7000 (number) -> R-NEW-07 MUST NOT match (string "7000"); R-NEW-01 MUST NOT match (home=true & 7000 < 20000); R-NEW-08 MUST NOT match (undefined) -> APPROVE!
    st, body, _ = post({
        "session_id": sid_a, "seq": 2,
        "ts": "2026-12-10T22:05:00+06:00", "received_at": "2026-12-10T22:05:00+06:00",
        "type": "TRANSFER", "customer": cust("C-1", "SALARIED", "26-35", 10000, "Dhaka"),
        "account_id": "A-1", "amount": 7000, "rail": "NPSB", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "X-1", "bank": "Bank", "name": "Payee", "first_seen": "2026-10-01"},
        "memo": "rent",
    })
    check(st == 200 and body["decision"] == "APPROVE" and body["matched_rules"] == [], f"A2 R-NEW-07/08 test failed: {body}")

    # seq 3: R-NEW-03 (memo missing + RTGS) & R-NEW-01 (amount=25000 >= 20000 so NOT(home & <20000) is TRUE!) -> HOLD with R-NEW-01, R-NEW-03
    st, body, _ = post({
        "session_id": sid_a, "seq": 3,
        "ts": "2026-12-10T22:06:00+06:00", "received_at": "2026-12-10T22:06:00+06:00",
        "type": "TRANSFER", "customer": cust("C-1", "SALARIED", "26-35", 30000, "Dhaka"),
        "account_id": "A-1", "amount": 25000, "rail": "RTGS", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "X-2", "bank": "Bank", "name": "Payee2", "first_seen": "2026-10-01"},
    })
    check(st == 200 and body["decision"] == "HOLD" and body["matched_rules"] == ["R-NEW-01", "R-NEW-03"], f"A3 R-NEW-01/03 failed: {body}")

    # seq 4: R-NEW-04 (Bangla contains_any "জরুরি" + ELDERLY) with geo=Dhaka & amount=5000
    st, body, _ = post({
        "session_id": sid_a, "seq": 4,
        "ts": "2026-12-10T22:07:00+06:00", "received_at": "2026-12-10T22:07:00+06:00",
        "type": "TRANSFER", "customer": cust("C-2", "ELDERLY", "60+", 10000, "Dhaka"),
        "account_id": "A-2", "amount": 5000, "rail": "NPSB", "device_id": "D-2", "geo": "Dhaka",
        "counterparty": {"account_id": "X-3", "bank": "Bank", "name": "Payee3", "first_seen": "2026-10-01"},
        "memo": "খুব জরুরি টাকা",
    })
    check(st == 200 and body["decision"] == "HOLD" and body["matched_rules"] == ["R-NEW-04"] and body["reason_codes"] == ["SOCIAL_ENGINEERING_SCAM"], f"A4 Bangla R-NEW-04 failed: {body}")

    # seq 5: R-NEW-05 (merchant.category in ["CRYPTO","GAMBLING"]) -> note on CARD_TXN txn.geo_is_home is missing, so R-NEW-01 NOT(false & true)=TRUE too! R-NEW-01 (p=10, stop=false) + R-NEW-05 (p=50, stop=true) -> DECLINE
    st, body, _ = post({
        "session_id": sid_a, "seq": 5,
        "ts": "2026-12-10T22:08:00+06:00", "received_at": "2026-12-10T22:08:00+06:00",
        "type": "CARD_TXN", "customer": cust("C-2", "SALARIED", "26-35", 10000, "Dhaka"),
        "account_id": "A-2", "amount": 2000, "card_id": "CARD-1",
        "merchant": {"id": "M-1", "category": "CRYPTO", "country": "SG"}, "entry_mode": "ONLINE",
    })
    check(st == 200 and body["decision"] == "DECLINE" and body["matched_rules"] == ["R-NEW-01", "R-NEW-05"], f"A5 R-NEW-05 failed: {body}")

    # seq 6: R-NEW-06 (merchant.country not_in ["BD"] + ONLINE) with category GROCERY
    st, body, _ = post({
        "session_id": sid_a, "seq": 6,
        "ts": "2026-12-10T22:09:00+06:00", "received_at": "2026-12-10T22:09:00+06:00",
        "type": "CARD_TXN", "customer": cust("C-2", "SALARIED", "26-35", 10000, "Dhaka"),
        "account_id": "A-2", "amount": 1000, "card_id": "CARD-1",
        "merchant": {"id": "M-2", "category": "GROCERY", "country": "US"}, "entry_mode": "ONLINE",
    })
    check(st == 200 and body["decision"] == "HOLD" and "R-NEW-06" in body["matched_rules"], f"A6 R-NEW-06 failed: {body}")

    # seq 7..9: 3 small card txns (<=100), then seq 10 big card txn (6000) -> R-NEW-10 (DECLINE + FREEZE)
    for s in [7, 8, 9]:
        st, body, _ = post({
            "session_id": sid_a, "seq": s,
            "ts": f"2026-12-10T22:1{s-6}:00+06:00", "received_at": f"2026-12-10T22:1{s-6}:00+06:00",
            "type": "CARD_TXN", "customer": cust("C-3", "SALARIED", "26-35", 10000, "Dhaka"),
            "account_id": "A-3", "amount": 50, "card_id": "CARD-TEST",
            "merchant": {"id": "M-3", "category": "GROCERY", "country": "BD"}, "entry_mode": "POS",
        })
        check(st == 200, f"A{s} small card failed: {st} {body}")
    st, body, _ = post({
        "session_id": sid_a, "seq": 10,
        "ts": "2026-12-10T22:15:00+06:00", "received_at": "2026-12-10T22:15:00+06:00",
        "type": "CARD_TXN", "customer": cust("C-3", "SALARIED", "26-35", 10000, "Dhaka"),
        "account_id": "A-3", "amount": 6000, "card_id": "CARD-TEST",
        "merchant": {"id": "M-3", "category": "GROCERY", "country": "BD"}, "entry_mode": "POS",
    })
    check(
        st == 200 and body["decision"] == "DECLINE" and "R-NEW-10" in body["matched_rules"]
        and body["actions"] == [{"type": "FREEZE", "account_id": "A-3"}]
        and body["facts"].get("f.small_card_10m") == 3
        and body["facts"].get("f.card_max_120m") == 6000,
        f"A10 R-NEW-10 failed: {body}",
    )

    # seq 11..12: BENEFICIARY_ADD then R-NEW-09 at 02:00 Dhaka hour (<=5) with avg_monthly_out=10000, amount=20000 (200%)
    st, _, _ = post({
        "session_id": sid_a, "seq": 11,
        "ts": "2026-12-11T01:50:00+06:00", "received_at": "2026-12-11T01:50:00+06:00",
        "type": "BENEFICIARY_ADD", "customer": cust("C-4", "SALARIED", "26-35", 10000, "Dhaka"),
        "beneficiary": {"account_id": "X-NEW", "bank": "Bank", "name": "NewBen"},
    })
    check(st == 200, "A11 BENEFICIARY_ADD failed")
    st, body, _ = post({
        "session_id": sid_a, "seq": 12,
        "ts": "2026-12-11T02:00:00+06:00", "received_at": "2026-12-11T02:00:00+06:00",
        "type": "TRANSFER", "customer": cust("C-4", "SALARIED", "26-35", 10000, "Dhaka"),
        "account_id": "A-4", "amount": 20000, "rail": "NPSB", "device_id": "D-4", "geo": "Dhaka",
        "counterparty": {"account_id": "X-NEW", "bank": "Bank", "name": "NewBen", "first_seen": None},
        "memo": "ok",
    })
    check(
        st == 200 and body["decision"] == "DECLINE" and "R-NEW-09" in body["matched_rules"]
        and body["actions"] == [{"type": "FREEZE", "account_id": "A-4"}]
        and body["facts"].get("counterparty.mins_since_beneficiary_add") == 10
        and body["facts"].get("txn.amount_pct_of_monthly_avg") == 200
        and body["facts"].get("txn.hour") == 2,
        f"A12 R-NEW-09 failed: {body}",
    )

    # =========================================================================
    # PART B: Test analyst verdict, hold capacity, freeze, insufficient funds, INTERNAL transfer on LIVE service!
    # =========================================================================
    sid_b = rand_sid("mech")
    mech_rules = {
        "version": "R-MECH",
        "default": {"decision": "APPROVE", "reason": "NONE"},
        "rules": [
            {
                "id": "R-H",
                "priority": 10,
                "enabled": True,
                "text": 'If the memo equals "holdme", then hold it for the analysts as mule activity, and keep checking the rest.',
            },
            {
                "id": "R-CF",
                "priority": 20,
                "enabled": True,
                "text": "If the payee is confirmed as a fraudster, then decline it as mule activity, freeze the account, and don't check any further rules.",
            },
        ],
    }
    st, body, _ = post({
        "session_id": sid_b, "seq": 1,
        "ts": "2026-12-10T22:00:00+06:00", "received_at": "2026-12-10T22:00:00+06:00",
        "type": "SESSION_START",
        "config": {
            "night_start": "2026-12-10T22:00:00+06:00",
            "night_end": "2026-12-11T04:00:00+06:00",
            "hold_capacity_per_hour": 2,
            "gap_timeout_ms": 1500,
            "accounts": [
                {"account_id": "A-10", "customer_id": "C-10", "balance": 50000},
                {"account_id": "A-20", "customer_id": "C-20", "balance": 10000},
            ],
            "rules": mech_rules,
        },
    })
    check(st == 200, f"B1 start failed: {st} {body}")

    # seq 2: Approved INTERNAL transfer 5000 from A-10 -> A-20 (immediate credit: A-10=45000, A-20=15000)
    st, body, _ = post({
        "session_id": sid_b, "seq": 2,
        "ts": "2026-12-10T22:05:00+06:00", "received_at": "2026-12-10T22:05:00+06:00",
        "type": "TRANSFER", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 5000, "rail": "INTERNAL", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "A-20", "bank": "Byte City", "name": "Rec", "first_seen": "2026-10-01"},
        "memo": "ok",
    })
    check(st == 200 and body["decision"] == "APPROVE" and body["balance_after"] == 45000, f"B2 INTERNAL approve failed: {body}")

    # seq 3: Held INTERNAL transfer 10000 from A-10 -> A-20 (uses hold slot 1/2 in hour 22; A-10=35000, A-20 still 15000!)
    st, body, _ = post({
        "session_id": sid_b, "seq": 3,
        "ts": "2026-12-10T22:10:00+06:00", "received_at": "2026-12-10T22:10:00+06:00",
        "type": "TRANSFER", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 10000, "rail": "INTERNAL", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "A-20", "bank": "Byte City", "name": "Rec", "first_seen": "2026-10-01"},
        "memo": "holdme",
    })
    check(st == 200 and body["decision"] == "HOLD" and body["balance_after"] == 35000, f"B3 INTERNAL hold failed: {body}")

    # seq 4: Held external transfer 8000 to X-BAD (uses hold slot 2/2 in hour 22; A-10=27000)
    st, body, _ = post({
        "session_id": sid_b, "seq": 4,
        "ts": "2026-12-10T22:15:00+06:00", "received_at": "2026-12-10T22:15:00+06:00",
        "type": "TRANSFER", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 8000, "rail": "NPSB", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "X-BAD", "bank": "Other", "name": "Bad", "first_seen": None},
        "memo": "holdme",
    })
    check(st == 200 and body["decision"] == "HOLD" and body["balance_after"] == 27000, f"B4 hold 2 failed: {body}")

    # seq 5: 3rd hold in hour 22 -> HOLD_CAPACITY_EXCEEDED -> APPROVE (A-10=25000)
    st, body, _ = post({
        "session_id": sid_b, "seq": 5,
        "ts": "2026-12-10T22:20:00+06:00", "received_at": "2026-12-10T22:20:00+06:00",
        "type": "TRANSFER", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 2000, "rail": "NPSB", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "X-OK", "bank": "Other", "name": "Ok", "first_seen": None},
        "memo": "holdme",
    })
    check(
        st == 200 and body["decision"] == "APPROVE"
        and body["reason_codes"] == ["HOLD_CAPACITY_EXCEEDED"]
        and body["matched_rules"] == ["R-H"]
        and body["balance_after"] == 25000,
        f"B5 hold capacity failed: {body}",
    )

    # seq 6: ANALYST_VERDICT LEGIT on seq 3 -> captures hold and credits A-20 (15000 + 10000 = 25000)!
    st, _, _ = post({
        "session_id": sid_b, "seq": 6,
        "ts": "2026-12-10T22:22:00+06:00", "received_at": "2026-12-10T22:22:00+06:00",
        "type": "ANALYST_VERDICT", "ref_seq": 3, "verdict": "LEGIT",
    })
    check(st == 200, "B6 verdict LEGIT failed")

    # seq 7: Verify A-20 balance is 25000 by spending 25000? Let's spend 5000 from A-20 -> 20000!
    st, body, _ = post({
        "session_id": sid_b, "seq": 7,
        "ts": "2026-12-10T22:23:00+06:00", "received_at": "2026-12-10T22:23:00+06:00",
        "type": "BILL_PAY", "customer": cust("C-20"),
        "account_id": "A-20", "amount": 5000, "biller_category": "GAS",
    })
    check(st == 200 and body["balance_after"] == 20000, f"B7 A-20 balance after INTERNAL LEGIT failed: {body}")

    # seq 8: ANALYST_VERDICT FRAUD on seq 4 -> releases 8000 back to A-10 (25000 + 8000 = 33000) & marks X-BAD confirmed_fraud
    st, _, _ = post({
        "session_id": sid_b, "seq": 8,
        "ts": "2026-12-10T22:24:00+06:00", "received_at": "2026-12-10T22:24:00+06:00",
        "type": "ANALYST_VERDICT", "ref_seq": 4, "verdict": "FRAUD",
    })
    check(st == 200, "B8 verdict FRAUD failed")

    # seq 9: INSUFFICIENT_FUNDS on A-10 (balance=33000, try 40000) -> DECLINE INSUFFICIENT_FUNDS, balance still 33000
    st, body, _ = post({
        "session_id": sid_b, "seq": 9,
        "ts": "2026-12-10T22:25:00+06:00", "received_at": "2026-12-10T22:25:00+06:00",
        "type": "BILL_PAY", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 40000, "biller_category": "GAS",
    })
    check(
        st == 200 and body["decision"] == "DECLINE"
        and body["reason_codes"] == ["INSUFFICIENT_FUNDS"]
        and body["balance_after"] == 33000
        and "facts" not in body,
        f"B9 INSUFFICIENT_FUNDS failed: {body}",
    )

    # seq 10: Transfer to confirmed fraudster X-BAD -> DECLINE + FREEZE A-10
    st, body, _ = post({
        "session_id": sid_b, "seq": 10,
        "ts": "2026-12-10T22:26:00+06:00", "received_at": "2026-12-10T22:26:00+06:00",
        "type": "TRANSFER", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 1000, "rail": "NPSB", "device_id": "D-1", "geo": "Dhaka",
        "counterparty": {"account_id": "X-BAD", "bank": "Other", "name": "Bad", "first_seen": None},
        "memo": "ok",
    })
    check(
        st == 200 and body["decision"] == "DECLINE"
        and body["actions"] == [{"type": "FREEZE", "account_id": "A-10"}]
        and body["balance_after"] == 33000,
        f"B10 confirmed_fraud freeze failed: {body}",
    )

    # seq 11: Money-out on frozen A-10 -> ACCOUNT_FROZEN
    st, body, _ = post({
        "session_id": sid_b, "seq": 11,
        "ts": "2026-12-10T22:27:00+06:00", "received_at": "2026-12-10T22:27:00+06:00",
        "type": "BILL_PAY", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 500, "biller_category": "GAS",
    })
    check(
        st == 200 and body["decision"] == "DECLINE"
        and body["reason_codes"] == ["ACCOUNT_FROZEN"]
        and "facts" not in body,
        f"B11 ACCOUNT_FROZEN failed: {body}",
    )

    # seq 12: SALARY_CREDIT into frozen A-10 still credits (33000 + 7000 = 40000)
    st, body, _ = post({
        "session_id": sid_b, "seq": 12,
        "ts": "2026-12-10T22:28:00+06:00", "received_at": "2026-12-10T22:28:00+06:00",
        "type": "SALARY_CREDIT", "customer": cust("C-10"),
        "account_id": "A-10", "amount": 7000, "source": "ACME",
    })
    check(st == 200 and body["decision"] == "APPROVE" and body["balance_after"] == 40000, f"B12 SALARY_CREDIT into frozen failed: {body}")

    # seq 13: Next Dhaka hour (23:xx) resets hold capacity (hold slot 1/2 succeeds on A-20!)
    st, body, _ = post({
        "session_id": sid_b, "seq": 13,
        "ts": "2026-12-10T23:01:00+06:00", "received_at": "2026-12-10T23:01:00+06:00",
        "type": "TRANSFER", "customer": cust("C-20"),
        "account_id": "A-20", "amount": 1000, "rail": "NPSB", "device_id": "D-2", "geo": "Dhaka",
        "counterparty": {"account_id": "X-OK", "bank": "Other", "name": "Ok", "first_seen": None},
        "memo": "holdme",
    })
    check(st == 200 and body["decision"] == "HOLD" and body["balance_after"] == 19000, f"B13 next hour hold reset failed: {body}")

    if failures:
        print(f"FAILURES ({len(failures)}):")
        for f in failures:
            print("  -", f)
        return 1
    print("ALL 10 NEW RULES + ANALYST VERDICT + HOLD CAPACITY + FREEZE + INSUFFICIENT FUNDS + INTERNAL TRANSFER PASSED 100% ON LIVE SERVICE!")
    return 0


if __name__ == "__main__":
    sys.exit(main())

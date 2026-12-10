import copy
import json
import random
import string
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE_URL = "https://night-watch-ruet.vercel.app"

NIGHT_0 = {
    "night": "P-03",
    "path": "main",
    "waves": [{"kind": "ooo", "order": [4, 3]}],
    "deliveries": [
        {
            "event": {
                "session_id": "S-014",
                "seq": 1,
                "received_at": "2026-12-10T22:30:00+06:00",
                "ts": "2026-12-10T22:30:00+06:00",
                "type": "SESSION_START",
                "config": {
                    "night_start": "2026-12-10T22:30:00+06:00",
                    "night_end": "2026-12-11T04:00:00+06:00",
                    "hold_capacity_per_hour": 5,
                    "gap_timeout_ms": 1500,
                    "accounts": [{"account_id": "A-113", "customer_id": "C-113", "balance": 80000}],
                    "rules": {
                        "version": "R-1",
                        "default": {"decision": "APPROVE", "reason": "NONE"},
                        "rules": [
                            {
                                "id": "R-ATO-02",
                                "priority": 10,
                                "enabled": True,
                                "text": "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
                            }
                        ],
                    },
                },
            },
            "wave": "seq",
            "status": 200,
            "body": {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []},
        },
        {
            "event": {
                "session_id": "S-014",
                "seq": 2,
                "received_at": "2026-12-10T22:40:02+06:00",
                "ts": "2026-12-10T22:40:00+06:00",
                "type": "LOGIN",
                "customer": {
                    "id": "C-113",
                    "segment": "SALARIED",
                    "age_band": "26-35",
                    "avg_monthly_out": 30000,
                    "home_geo": "Rajshahi",
                    "account_age_days": 1460,
                    "last_active_days": 1,
                },
                "device_id": "D-ff02",
                "geo": "Dhaka",
                "success": False,
            },
            "wave": "seq",
            "status": 200,
            "body": {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []},
        },
        {
            "event": {
                "session_id": "S-014",
                "seq": 3,
                "received_at": "2026-12-10T23:06:10+06:00",
                "ts": "2026-12-10T23:03:00+06:00",
                "type": "LOGIN",
                "customer": {
                    "id": "C-113",
                    "segment": "SALARIED",
                    "age_band": "26-35",
                    "avg_monthly_out": 30000,
                    "home_geo": "Rajshahi",
                    "account_age_days": 1460,
                    "last_active_days": 1,
                },
                "device_id": "D-ff02",
                "geo": "Dhaka",
                "success": False,
            },
            "wave": "ooo",
            "block": 0,
            "status": 200,
            "body": {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []},
        },
        {
            "event": {
                "session_id": "S-014",
                "seq": 4,
                "received_at": "2026-12-10T23:05:04+06:00",
                "ts": "2026-12-10T23:05:00+06:00",
                "type": "SIM_SWAP",
                "customer": {
                    "id": "C-113",
                    "segment": "SALARIED",
                    "age_band": "26-35",
                    "avg_monthly_out": 30000,
                    "home_geo": "Rajshahi",
                    "account_age_days": 1460,
                    "last_active_days": 1,
                },
            },
            "wave": "ooo",
            "block": 0,
            "status": 200,
            "body": {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []},
        },
        {
            "event": {
                "session_id": "S-014",
                "seq": 5,
                "received_at": "2026-12-10T23:10:00+06:00",
                "ts": "2026-12-10T23:10:00+06:00",
                "type": "RULES_UPDATE",
                "rules": {
                    "version": "R-2",
                    "default": {"decision": "APPROVE", "reason": "NONE"},
                    "rules": [
                        {
                            "id": "R-ATO-02",
                            "priority": 10,
                            "enabled": True,
                            "text": "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
                        },
                        {
                            "id": "R-ATO-03",
                            "priority": 20,
                            "enabled": True,
                            "text": "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
                        },
                    ],
                },
            },
            "wave": "seq",
            "status": 200,
            "body": {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []},
        },
        {
            "event": {
                "session_id": "S-014",
                "seq": 6,
                "received_at": "2026-12-10T23:20:03+06:00",
                "ts": "2026-12-10T23:20:00+06:00",
                "type": "TRANSFER",
                "customer": {
                    "id": "C-113",
                    "segment": "SALARIED",
                    "age_band": "26-35",
                    "avg_monthly_out": 30000,
                    "home_geo": "Rajshahi",
                    "account_age_days": 1460,
                    "last_active_days": 1,
                },
                "account_id": "A-113",
                "rail": "NPSB",
                "device_id": "D-ff02",
                "geo": "Dhaka",
                "counterparty": {
                    "account_id": "X-771",
                    "bank": "Eastern Bank",
                    "name": "Rakib Traders",
                    "first_seen": None,
                },
                "amount": 15000,
                "memo": "invest bonus",
            },
            "wave": "seq",
            "status": 200,
            "body": {
                "decision": "HOLD",
                "reason_codes": ["ACCOUNT_TAKEOVER"],
                "matched_rules": ["R-ATO-03"],
                "actions": [],
                "balance_after": 65000,
                "facts": {
                    "f.mins_since_sim_swap": 15,
                    "counterparty.is_new": True,
                    "f.out_count_10m": 0,
                    "f.failed_logins_45m": 2,
                },
                "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2.",
            },
        },
        {
            "event": {
                "session_id": "S-014",
                "seq": 7,
                "received_at": "2026-12-10T23:30:00+06:00",
                "ts": "2026-12-10T23:30:00+06:00",
                "type": "SESSION_END",
            },
            "wave": "seq",
            "status": 200,
            "body": {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []},
        },
    ],
}


def rand_sid(prefix: str) -> str:
    suffix = "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
    return f"{prefix}-{int(time.time() * 1000)}-{suffix}"


def http_get(path: str, latencies: list, label: str):
    t0 = time.perf_counter()
    req = urllib.request.Request(BASE_URL + path, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status = resp.status
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        status = e.code
        body = json.loads(e.read().decode("utf-8"))
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    latencies.append((elapsed_ms, label))
    return status, body, elapsed_ms


def http_post(payload: dict, latencies: list, label: str):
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
        raw = e.read().decode("utf-8")
        try:
            body = json.loads(raw)
        except Exception:
            body = {"raw": raw}
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    latencies.append((elapsed_ms, label))
    return status, body, elapsed_ms


def strip_explanation(body: dict) -> dict:
    out = dict(body)
    out.pop("explanation", None)
    return out


def make_customer(cid="C-1"):
    return {
        "id": cid,
        "segment": "SALARIED",
        "age_band": "26-35",
        "account_age_days": 500,
        "last_active_days": 1,
        "avg_monthly_out": 30000,
        "home_geo": "Dhaka",
    }


def make_session_start(sid: str, balance: int = 80000, rules=None):
    return {
        "session_id": sid,
        "seq": 1,
        "ts": "2026-12-10T22:00:00+06:00",
        "received_at": "2026-12-10T22:00:00+06:00",
        "type": "SESSION_START",
        "config": {
            "night_start": "2026-12-10T22:00:00+06:00",
            "night_end": "2026-12-11T04:00:00+06:00",
            "hold_capacity_per_hour": 5,
            "gap_timeout_ms": 1500,
            "accounts": [{"account_id": "A-1", "customer_id": "C-1", "balance": balance}],
            "rules": rules
            or {
                "version": "R-1",
                "default": {"decision": "APPROVE", "reason": "NONE"},
                "rules": [],
            },
        },
    }


def make_transfer(sid: str, seq: int, amount: int = 1000, hhmmss: str = None):
    if hhmmss is None:
        m = seq // 60
        s = seq % 60
        hhmmss = f"22:{m:02d}:{s:02d}"
    return {
        "session_id": sid,
        "seq": seq,
        "ts": f"2026-12-10T{hhmmss}+06:00",
        "received_at": f"2026-12-10T{hhmmss}+06:00",
        "type": "TRANSFER",
        "customer": make_customer("C-1"),
        "account_id": "A-1",
        "amount": amount,
        "rail": "NPSB",
        "device_id": "D-1",
        "geo": "Dhaka",
        "counterparty": {
            "account_id": "X-100",
            "bank": "BRAC Bank",
            "name": "Test Payee",
            "first_seen": "2026-11-01",
        },
        "memo": f"t-{seq}",
    }


def run_all():
    failures = []
    latencies = []

    def check(cond: bool, msg: str):
        if not cond:
            failures.append(msg)

    # 1. GET /health
    st, body, _ = http_get("/health", latencies, "GET /health")
    check(st == 200 and body == {"status": "ok"}, f"1. /health failed: {st} {body}")

    # 2. Replay Night_Watch_Night_0.json (seq 4 before seq 3 concurrently)
    sid_n0 = rand_sid("n0")
    deliveries = copy.deepcopy(NIGHT_0["deliveries"])
    for d in deliveries:
        d["event"]["session_id"] = sid_n0

    def send_n0(idx: int):
        d = deliveries[idx]
        s, b, _ = http_post(d["event"], latencies, f"Night0 seq {d['event']['seq']}")
        check(s == d["status"], f"2. Night0 seq {d['event']['seq']} status {s} != {d['status']}: {b}")
        if s == 200:
            actual = strip_explanation(b)
            expected = strip_explanation(d["body"])
            check(actual == expected, f"2. Night0 seq {d['event']['seq']} body mismatch:\n  got: {actual}\n  exp: {expected}")
        return s, b

    send_n0(0)  # seq 1
    send_n0(1)  # seq 2
    with ThreadPoolExecutor(max_workers=2) as ex:
        f4 = ex.submit(send_n0, 3)  # seq 4 first
        time.sleep(0.06)
        f3 = ex.submit(send_n0, 2)  # seq 3 second
        f4.result()
        f3.result()
    send_n0(4)  # seq 5
    _, b6 = send_n0(5)  # seq 6
    send_n0(6)  # seq 7

    # 3. Duplicate, changed payload with same seq, and missing field
    d6_ev = deliveries[5]["event"]
    st_dup, b_dup, _ = http_post(d6_ev, latencies, "3. Duplicate seq 6")
    check(st_dup == 200 and b_dup == b6, f"3a. Duplicate seq 6 mismatch: {st_dup} {b_dup}")

    d6_mod = copy.deepcopy(d6_ev)
    d6_mod["amount"] = 16000
    st_mis, b_mis, _ = http_post(d6_mod, latencies, "3. Payload mismatch seq 6")
    check(
        st_mis == 409 and b_mis == {"error": "PAYLOAD_MISMATCH"},
        f"3b. Expected 409 PAYLOAD_MISMATCH, got {st_mis} {b_mis}",
    )

    bad_missing = copy.deepcopy(d6_ev)
    bad_missing["seq"] = 8
    del bad_missing["amount"]
    st_miss, b_miss, _ = http_post(bad_missing, latencies, "3. Missing field")
    check(
        st_miss == 400 and b_miss == {"error": "MISSING_FIELD"},
        f"3c. Expected 400 MISSING_FIELD, got {st_miss} {b_miss}",
    )

    # 4. Dropped seq (1500ms gap) then late copy
    sid_gap = rand_sid("gap")
    st, b, _ = http_post(make_session_start(sid_gap, 50000), latencies, "4. Gap start")
    check(st == 200, f"4a. Gap SESSION_START failed: {st} {b}")

    # Skip seq 2, send seq 3
    st3, b3, ms3 = http_post(make_transfer(sid_gap, 3, 1000), latencies, "4. Gap seq 3 (wait 1500ms)")
    check(st3 == 200, f"4b. Gap seq 3 failed: {st3} {b3}")
    check(ms3 >= 1400, f"4b. Gap seq 3 did not wait ~1500ms: {ms3:.1f}ms")

    # Send late seq 2 -> 409 STALE_SEQ
    st2_late, b2_late, _ = http_post(make_transfer(sid_gap, 2, 1000), latencies, "4. Late seq 2")
    check(
        st2_late == 409 and b2_late == {"error": "STALE_SEQ"},
        f"4c. Expected 409 STALE_SEQ, got {st2_late} {b2_late}",
    )

    # 5. 30 concurrent transfers on one account and check final balance
    sid_rush = rand_sid("rush")
    st, b, _ = http_post(make_session_start(sid_rush, 100000), latencies, "5. Rush start")
    check(st == 200, f"5a. Rush SESSION_START failed: {st} {b}")

    seqs = list(range(2, 32))
    random.shuffle(seqs)
    with ThreadPoolExecutor(max_workers=30) as ex:
        futs = [
            ex.submit(http_post, make_transfer(sid_rush, s, 1000), latencies, f"5. Rush seq {s}")
            for s in seqs
        ]
        rush_res = [(s, f.result()) for s, f in zip(seqs, futs)]

    for s, (st_r, b_r, ms_r) in rush_res:
        check(st_r == 200, f"5b. Rush seq {s} failed ({ms_r:.0f}ms): {st_r} {b_r}")
        if st_r == 200:
            exp_bal = 100000 - (s - 1) * 1000
            check(
                b_r.get("balance_after") == exp_bal,
                f"5b. Rush seq {s} balance_after {b_r.get('balance_after')} != {exp_bal}",
            )

    # 6. Run 5 sessions in parallel
    def run_parallel_session(idx: int):
        psid = rand_sid(f"p{idx}")
        start_bal = 50000 + idx * 10000
        s1, b1, _ = http_post(make_session_start(psid, start_bal), latencies, f"6. P{idx} seq 1")
        check(s1 == 200, f"6. P{idx} seq 1 failed: {s1} {b1}")
        cur_bal = start_bal
        for q in range(2, 6):
            amt = 1500 * q
            cur_bal -= amt
            sq, bq, _ = http_post(make_transfer(psid, q, amt), latencies, f"6. P{idx} seq {q}")
            check(sq == 200, f"6. P{idx} seq {q} failed: {sq} {bq}")
            if sq == 200:
                check(
                    bq.get("balance_after") == cur_bal,
                    f"6. P{idx} seq {q} bal {bq.get('balance_after')} != {cur_bal}",
                )
        se, be, _ = http_post(
            {
                "session_id": psid,
                "seq": 6,
                "ts": "2026-12-10T22:10:00+06:00",
                "received_at": "2026-12-10T22:10:00+06:00",
                "type": "SESSION_END",
            },
            latencies,
            f"6. P{idx} seq 6",
        )
        check(se == 200, f"6. P{idx} seq 6 failed: {se} {be}")

    with ThreadPoolExecutor(max_workers=5) as ex:
        pfuts = [ex.submit(run_parallel_session, i) for i in range(5)]
        for f in pfuts:
            f.result()

    slowest_ms, slowest_label = max(latencies, key=lambda x: x[0])
    print(f"Total requests: {len(latencies)}")
    print(f"Slowest response: {slowest_ms:.1f} ms ({slowest_label})")
    if failures:
        print(f"FAILURES ({len(failures)}):")
        for fail in failures:
            print("  -", fail)
        return 1
    else:
        print("ALL CHECKS PASSED (0 failures)!")
        return 0


if __name__ == "__main__":
    sys.exit(run_all())

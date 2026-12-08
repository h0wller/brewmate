"""Validate complete R1 primary ledger. No file IO, no inference, no claim of independence."""
import re
import hashlib
import hmac

SCHEDULE = (("O1", "N1", "O2", "N2"), ("N1", "O1", "N2", "O2"), ("O1", "N1", "N2", "O2"))
INITIAL = (("A1", "A3"), ("B1", "A2"), ("B1", "A2"))
STOP_REASONS = frozenset({"scale-unavailable", "annotation-unavailable", "repeated-reversal", "repeated-false-direction", "coverage-failure", "safety", "interrupted"})
FAILURES = frozenset({"geometry", "scale-check", "resolution", "focus", "lighting", "density", "ambiguity", "count", "resource", "evidence", "corrupt", "capture"})


def _id(x):
    return isinstance(x, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", x) is not None


def _digest(x):
    return isinstance(x, str) and re.fullmatch(r"[0-9a-f]{64}", x) is not None


def validate(data):
    """Return deterministic errors; [] means structural consistency, not verified evidence.

    This is the primary-attempt ledger, not the full private acquisition manifest.
    'pass' means the acquisition check made before inference, not model success.
    """
    errors = []
    if not isinstance(data, dict) or data.get("protocol") != "2.0":
        return ["protocol"]
    sessions, dev = data.get("sessions"), data.get("development")
    if not isinstance(sessions, list) or len(sessions) != 3 or not isinstance(dev, list) or len(dev) > 10000:
        return ["ledger-shape"]
    stop_reason=data.get("stop_reason")
    if stop_reason is not None and (not isinstance(stop_reason,str) or stop_reason not in STOP_REASONS): errors.append("stop-reason")
    stopped=False
    hashes, session_ids, batch_ids = set(), set(), set()
    dev_sessions, dev_batches = set(), set()
    for i, item in enumerate(dev):
        if not isinstance(item, dict):
            errors.append(f"dev/{i}:shape"); continue
        s,b,h = item.get("session_id"),item.get("batch_ids"),item.get("sha256")
        if not _id(s) or not isinstance(b,list) or not b or len(b)>100 or not all(_id(x) for x in b) or not _digest(h):
            errors.append(f"dev/{i}:fields"); continue
        if h in hashes: errors.append(f"dev/{i}:duplicate-hash")
        hashes.add(h);dev_sessions.add(s);dev_batches.update(b)
    for i, session in enumerate(sessions):
        prefix = f"S{i+1}"
        if not isinstance(session, dict): errors.append(prefix+":shape");continue
        sid, batches, shots = session.get("id"), session.get("batches"), session.get("shots")
        if sid != prefix or session.get("split") != "r1": errors.append(prefix+":session-id-or-split")
        if prefix in dev_sessions or prefix in session_ids: errors.append(prefix+":session-leakage")
        session_ids.add(prefix)
        if not isinstance(batches,dict) or set(batches)!={"A","B"} or not all(_id(v) for v in batches.values()):
            errors.append(prefix+":batches")
        else:
            for b in batches.values():
                if b in batch_ids or b in dev_batches: errors.append(prefix+":batch-reuse-or-leakage")
                batch_ids.add(b)
        if not isinstance(shots,list) or len(shots)!=4:
            errors.append(prefix+":missing-slots"); continue
        for expected,shot in zip(SCHEDULE[i],shots):
            path=prefix+"/"+expected
            if not isinstance(shot,dict) or shot.get("slot")!=expected:
                errors.append(path+":slot-order");continue
            pair=("A1","B1") if expected[0]=="O" else ("A2","A3")
            left=INITIAL[i][0 if expected[0]=="O" else 1]
            right=next(a for a in pair if a!=left)
            if expected[1]=="2": left,right=right,left
            if (shot.get("left"),shot.get("right"))!=(left,right): errors.append(path+":side-or-swap")
            attempts=shot.get("attempts")
            if attempts == [] and shot.get("not_run")=="stopped":
                if stop_reason is None: errors.append(path+":unexplained-stop")
                stopped=True
                continue
            if stopped or shot.get("not_run") is not None: errors.append(path+":attempt-after-stop-or-invalid-marker")
            if not isinstance(attempts,list) or len(attempts) not in (1,2):
                errors.append(path+":attempt-count");continue
            for j,a in enumerate(attempts,1):
                ap=path+f"/{j}"
                if not isinstance(a,dict): errors.append(ap+":shape");continue
                if type(a.get("number")) is not int or a["number"]!=j: errors.append(ap+":attempt-order")
                h=a.get("sha256")
                status,reason=a.get("status"),a.get("reason")
                if h is None and status=="fail" and reason=="capture": pass
                elif not _digest(h): errors.append(ap+":hash")
                elif h in hashes: errors.append(ap+":duplicate-or-leaked-hash")
                else: hashes.add(h)
                if status=="pass":
                    if reason is not None: errors.append(ap+":pass-reason")
                    if j<len(attempts): errors.append(ap+":retry-after-pass")
                elif status=="fail":
                    if not isinstance(reason,str) or reason not in FAILURES: errors.append(ap+":failure-reason")
                else: errors.append(ap+":status")
    if stop_reason is not None and not stopped: errors.append("stop-without-skipped-slots")
    return errors


def verify_bytes(raw, expected):
    """Check supplied local bytes against declared SHA-256 (no provenance inference)."""
    return isinstance(raw,bytes) and _digest(expected) and hmac.compare_digest(hashlib.sha256(raw).hexdigest(),expected)


def selected_attempts(data):
    """Select first acquisition-pass attempt per slot, never model-based retries."""
    errors=validate(data)
    if errors: raise ValueError("Invalid primary ledger: "+", ".join(errors))
    return {s['id']+'/'+shot['slot']: next((a['sha256'] for a in shot['attempts'] if a['status']=='pass'),None)
            for s in data['sessions'] for shot in s['shots']}

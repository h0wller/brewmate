import copy, hashlib, json, unittest
from pathlib import Path
from test_capture import fixture
from src.capture import evidence_digest
from src.binding import plan_digest, audit

ROOT=Path(__file__).resolve().parents[1]

def scenario(blur=False):
    ledger=json.loads((ROOT/'example.synthetic.json').read_text())
    raw,ev=fixture(blur=blur)
    h=hashlib.sha256(raw).hexdigest()
    shot=ledger['sessions'][0]['shots'][0]
    shot['attempts']=[{'number':1,'sha256':h,'status':'pass','reason':None}]
    ledger['stop_reason']='interrupted'
    for i,s in enumerate(ledger['sessions']):
        for j,q in enumerate(s['shots']):
            if i or j: q.update(attempts=[],not_run='stopped')
    index={h:evidence_digest(h,ev)}
    return ledger,index,{h:(raw,ev)}

def run(l,i,a,**kw):
    return audit(l,i,kw.pop('expected',plan_digest(l,i)),a,**kw)

class BindingTests(unittest.TestCase):
    def test_selected_verified_synthetic_and_all_slots_retained(self):
        l,i,a=scenario();r=run(l,i,a,synthetic=True)
        self.assertTrue(r['verified'],r);self.assertEqual(len(r['selected']),12)
        self.assertEqual(r['selected']['S1/O1'],next(iter(i)))
        self.assertEqual(sum(v is None for v in r['selected'].values()),11)
        self.assertTrue(r['synthetic'])
    def test_cannot_treat_synthetic_as_physical(self):
        l,i,a=scenario();self.assertFalse(run(l,i,a)['verified'])
    def test_plan_tampering(self):
        l,i,a=scenario();d=plan_digest(l,i);l['sessions'][0]['shots'][0]['attempts'][0].update(status='fail',reason='focus')
        self.assertFalse(run(l,i,a,expected=d,synthetic=True)['verified'])
    def test_evidence_tampering(self):
        l,i,a=scenario();next(iter(a.values()))[1]['sides'][0]['coverage']=.19
        self.assertFalse(run(l,i,a,synthetic=True)['verified'])
    def test_wrong_bytes(self):
        l,i,a=scenario();h=next(iter(a));a[h]=(b'wrong',a[h][1]);self.assertFalse(run(l,i,a,synthetic=True)['verified'])
    def test_missing_and_extra_artifacts(self):
        l,i,a=scenario();self.assertFalse(run(l,i,{},synthetic=True)['verified'])
        a['0'*64]=next(iter(a.values()));self.assertFalse(run(l,i,a,synthetic=True)['verified'])
    def test_missing_evidence_digest(self):
        l,i,a=scenario();self.assertFalse(run(l,{},a,synthetic=True)['verified'])
    def test_blurry_recorded_pass_refused_no_rescue(self):
        l,i,a=scenario(True);r=run(l,i,a,synthetic=True)
        self.assertFalse(r['verified']);self.assertIsNone(r['selected']['S1/O1'])
    def test_blurry_recorded_failure_verified(self):
        l,i,a=scenario(True);l['sessions'][0]['shots'][0]['attempts'][0].update(status='fail',reason='focus')
        r=run(l,i,a,synthetic=True);self.assertTrue(r['verified'],r);self.assertIsNone(r['selected']['S1/O1'])
    def test_failure_reason_mismatch(self):
        l,i,a=scenario(True);l['sessions'][0]['shots'][0]['attempts'][0].update(status='fail',reason='density')
        self.assertFalse(run(l,i,a,synthetic=True)['verified'])
    def test_no_file_failure_preserved_as_declaration(self):
        l,i,a=scenario();l['sessions'][0]['shots'][0]['attempts'][0].update(sha256=None,status='fail',reason='capture')
        r=run(l,{}, {},synthetic=True);self.assertTrue(r['verified'],r);self.assertEqual(r['unverifiable_no_file'],['S1/O1/1']);self.assertIsNone(r['selected']['S1/O1'])
    def test_replay_deterministic_and_no_mutation(self):
        l,i,a=scenario();before=copy.deepcopy((l,i,a));self.assertEqual(run(l,i,a,synthetic=True),run(l,i,a,synthetic=True));self.assertEqual((l,i,a),before)
    def test_malformed_ledger(self):
        l,i,a=scenario();l['sessions'][0]['shots'][0]['attempts'][0]['number']=2
        self.assertFalse(run(l,i,a,synthetic=True)['verified'])
    def test_invalid_frozen_digest(self):
        l,i,a=scenario();self.assertFalse(run(l,i,a,expected='bad',synthetic=True)['verified'])
    def test_fail_closed_all_selection_if_integrity_error(self):
        l,i,a=scenario();r=run(l,i,{},synthetic=True);self.assertFalse(r['verified']);self.assertTrue(all(v is None for v in r['selected'].values()))
    def test_verified_retry_after_recorded_focus_failure(self):
        l,i,a=scenario(True);bad=next(iter(i));raw,ev=fixture();good=hashlib.sha256(raw).hexdigest()
        i[good]=evidence_digest(good,ev);a[good]=(raw,ev)
        q=l['sessions'][0]['shots'][0];q['attempts'][0].update(status='fail',reason='focus')
        q['attempts'].append({'number':2,'sha256':good,'status':'pass','reason':None})
        r=run(l,i,a,synthetic=True);self.assertTrue(r['verified'],r);self.assertEqual(r['selected']['S1/O1'],good)
        self.assertIn('focus',r['attempts']['S1/O1/1']['reasons'])
    def test_unsupported_format_is_capture_failure(self):
        l,i,a=scenario();raw,ev=next(iter(a.values()));l['synthetic']=False
        l['sessions'][0]['shots'][0]['attempts'][0].update(status='fail',reason='capture')
        r=run(l,i,a);self.assertTrue(r['verified'],r);self.assertEqual(r['attempts']['S1/O1/1']['reasons'],['format'])
    def test_hash_failure_cannot_be_logged_as_capture_failure(self):
        l,i,a=scenario();l['sessions'][0]['shots'][0]['attempts'][0].update(status='fail',reason='capture');h=next(iter(a));a[h]=(b'wrong',a[h][1])
        self.assertFalse(run(l,i,a,synthetic=True)['verified'])

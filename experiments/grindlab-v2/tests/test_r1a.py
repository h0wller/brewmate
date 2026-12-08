import copy
import math
import unittest
from src.manifest import validate, selected_attempts, verify_bytes
from src.quality import evaluate, edge_width


def evidence():
    # Synthetic orthographic target: 60x40 mm, 30 px/mm.
    return dict(width=1900,height=1300,target_mm=[60,40],
                anchors_px=[[40,40],[1840,40],[1840,1240],[40,1240]],
                zones_mm=[[2,5,25,25],[33,5,25,25]],
                checks=[dict(side=side,axis=axis,a_px=a,b_px=b,length_mm=10)
                        for side,axis,a,b in [(0,'x',[100,100],[400,100]),(0,'y',[100,100],[100,400]),(1,'x',[1060,100],[1360,100]),(1,'y',[1060,100],[1060,400])]],
                sides=[dict(coverage=.12,uncertain_fraction=.05,resolved_count=80,
                            profiles_x=[[30,30,30,220,220,220]],profiles_y=[[220,220,220,30,30,30]],
                            no_glare=True,no_visible_defocus=True,coplanar_confirmed=True) for _ in range(2)])


def ledger():
    schedule=[['O1','N1','O2','N2'],['N1','O1','N2','O2'],['O1','N1','N2','O2']]
    lefts=[{'O1':'A1','N1':'A3'},{'O1':'B1','N1':'A2'},{'O1':'B1','N1':'A2'}]
    sessions=[]
    for i,slots in enumerate(schedule,1):
        batches={'A':f's{i}-a','B':f's{i}-b'}
        shots=[]
        for j,slot in enumerate(slots):
            pair=('A1','B1') if slot[0]=='O' else ('A2','A3')
            left=lefts[i-1][slot[0]+'1']; right=next(a for a in pair if a!=left)
            if slot[1]=='2': left,right=right,left
            shots.append(dict(slot=slot,left=left,right=right,attempts=[dict(number=1,sha256=f'{i*100+j:064x}',status='pass',reason=None)]))
        sessions.append(dict(id=f'S{i}',split='r1',batches=batches,shots=shots))
    return dict(protocol='2.0',sessions=sessions,development=[])


class QualityTest(unittest.TestCase):
    def test_clean(self):
        r=evaluate(evidence()); self.assertTrue(r['eligible'],r); self.assertAlmostEqual(r['min_px_per_mm'],30)
    def test_edge(self):
        self.assertAlmostEqual(edge_width([30,30,30,220,220,220]),.8)
        self.assertAlmostEqual(edge_width([220,220,220,30,30,30]),.8)
    def test_missing_check(self):
        d=evidence();d['checks'].pop(); self.assertIn('scale-check',evaluate(d)['reasons'])
    def test_bad_check(self):
        d=evidence();d['checks'][0]['length_mm']=11;self.assertIn('scale-check',evaluate(d)['reasons'])
    def test_crossed_anchors(self):
        d=evidence();d['anchors_px'][1],d['anchors_px'][2]=d['anchors_px'][2],d['anchors_px'][1];self.assertIn('geometry',evaluate(d)['reasons'])
    def test_nan(self):
        d=evidence();d['anchors_px'][0][0]=float('nan');self.assertFalse(evaluate(d)['eligible'])
    def test_no_extrapolation(self):
        d=evidence();d['zones_mm'][1][0]=45;self.assertIn('geometry',evaluate(d)['reasons'])
    def test_low_sampling(self):
        d=evidence();d['anchors_px']=[[40,40],[1540,40],[1540,1040],[40,1040]];self.assertIn('resolution',evaluate(d)['reasons'])
    def test_anisotropy(self):
        d=evidence();d['anchors_px'][2][0]=1700;self.assertIn('geometry',evaluate(d)['reasons'])
    def test_defocus(self):
        d=evidence();d['sides'][1]['profiles_y']=[[30,30,65,100,135,170,205,220,220]];self.assertIn('focus',evaluate(d)['reasons'])
    def test_missing_profile(self):
        d=evidence();d['sides'][0]['profiles_x']=[];self.assertIn('focus',evaluate(d)['reasons'])
    def test_flat_profile(self):
        self.assertIsNone(edge_width([100]*6))
    def test_density(self):
        d=evidence();d['sides'][0]['coverage']=.21;self.assertIn('density',evaluate(d)['reasons'])
    def test_uncertainty(self):
        d=evidence();d['sides'][1]['uncertain_fraction']=.11;self.assertIn('ambiguity',evaluate(d)['reasons'])
    def test_count(self):
        d=evidence();d['sides'][0]['resolved_count']=49;self.assertIn('count',evaluate(d)['reasons'])
    def test_no_assumption_coplanar(self):
        d=evidence();del d['sides'][0]['coplanar_confirmed'];self.assertIn('evidence',evaluate(d)['reasons'])
    def test_resource_limit(self):
        d=evidence();d['width']=100000;self.assertIn('resource',evaluate(d)['reasons'])
    def test_wrong_type(self): self.assertFalse(evaluate(None)['eligible'])
    def test_huge_integer(self):
        d=evidence();d['target_mm'][0]=10**1000;self.assertFalse(evaluate(d)['eligible'])
    def test_duplicate_reference_check(self):
        d=evidence();d['checks'][1].update(a_px=d['checks'][0]['a_px'],b_px=d['checks'][0]['b_px']);self.assertIn('scale-check',evaluate(d)['reasons'])
    def test_clipped_reference(self): self.assertIsNone(edge_width([0,0,0,255,255,255]))
    def test_coverage_inclusive(self):
        d=evidence();d['sides'][0].update(coverage=.03,uncertain_fraction=.10,resolved_count=50);d['sides'][1]['coverage']=.20;self.assertTrue(evaluate(d)['eligible'])
    def test_calibration_exact_boundary(self):
        d=evidence();d['anchors_px']=[[40,40],[1660,40],[1660,1120],[40,1120]]
        for c in d['checks']:
            for k in ('a_px','b_px'): c[k]=[40+(v-40)*.9 for v in c[k]]
        r=evaluate(d); self.assertTrue(r['eligible'],r);self.assertAlmostEqual(r['min_px_per_mm'],27)
    def test_evidence_no_measurement_output(self):
        r=evaluate(evidence());self.assertNotIn('d50',r);self.assertNotIn('psd',r)


class ManifestTest(unittest.TestCase):
    def test_valid(self): self.assertEqual(validate(ledger()),[]); self.assertEqual(len(selected_attempts(ledger())),12)
    def test_missing_slot(self):
        d=ledger();d['sessions'][0]['shots'].pop();self.assertTrue(validate(d))
    def test_duplicate_batch(self):
        d=ledger();d['sessions'][1]['batches']['A']=d['sessions'][0]['batches']['A'];self.assertTrue(validate(d))
    def test_duplicate_image(self):
        d=ledger();d['sessions'][0]['shots'][1]['attempts'][0]['sha256']=d['sessions'][0]['shots'][0]['attempts'][0]['sha256'];self.assertTrue(validate(d))
    def test_leakage(self):
        d=ledger();d['development']=[dict(session_id='old',batch_ids=['oldbatch'],sha256=d['sessions'][0]['shots'][0]['attempts'][0]['sha256'])];self.assertTrue(validate(d))
    def test_bad_swap(self):
        d=ledger();shot=d['sessions'][0]['shots'][2];shot['left'],shot['right']=shot['right'],shot['left'];self.assertTrue(validate(d))
    def test_retry_after_pass(self):
        d=ledger();d['sessions'][0]['shots'][0]['attempts'].append(dict(number=2,sha256='f'*64,status='pass',reason=None));self.assertTrue(validate(d))
    def test_retry_after_failure(self):
        d=ledger();a=d['sessions'][0]['shots'][0]['attempts'];a[0].update(status='fail',reason='focus');a.append(dict(number=2,sha256='f'*64,status='pass',reason=None));self.assertEqual(validate(d),[]);self.assertEqual(selected_attempts(d)['S1/O1'],'f'*64)
    def test_both_fail(self):
        d=ledger();a=d['sessions'][0]['shots'][0]['attempts'];a[0].update(status='fail',reason='focus');a.append(dict(number=2,sha256='f'*64,status='fail',reason='focus'));self.assertEqual(validate(d),[]);self.assertIsNone(selected_attempts(d)['S1/O1'])
    def test_failed_attempt_reason_required(self):
        d=ledger();d['sessions'][0]['shots'][0]['attempts'][0]['status']='fail';self.assertTrue(validate(d))
    def test_bad_protocol(self):
        d=ledger();d['protocol']='1.0';self.assertTrue(validate(d))
    def test_stopped_slots_explicit(self):
        d=ledger();d['stop_reason']='scale-unavailable';d['sessions'][2]['shots'][2]['attempts']=[];d['sessions'][2]['shots'][2]['not_run']='stopped';d['sessions'][2]['shots'][3]['attempts']=[];d['sessions'][2]['shots'][3]['not_run']='stopped';self.assertEqual(validate(d),[]);self.assertIsNone(selected_attempts(d)['S3/N2'])
    def test_stop_cannot_hide_attempt(self):
        d=ledger();d['stop_reason']='scale-unavailable';d['sessions'][0]['shots'][0].update(attempts=[],not_run='stopped');self.assertTrue(validate(d))
    def test_unexplained_missing_attempt(self):
        d=ledger();d['sessions'][0]['shots'][0].update(attempts=[],not_run='stopped');self.assertTrue(validate(d))
    def test_stop_reason_without_skips_rejected(self):
        d=ledger();d['stop_reason']='scale-unavailable';self.assertTrue(validate(d))
    def test_failed_capture_without_file(self):
        d=ledger();d['sessions'][0]['shots'][0]['attempts'][0].update(status='fail',reason='capture',sha256=None);self.assertEqual(validate(d),[]);self.assertIsNone(selected_attempts(d)['S1/O1'])
    def test_pass_requires_hash(self):
        d=ledger();d['sessions'][0]['shots'][0]['attempts'][0]['sha256']=None;self.assertTrue(validate(d))
    def test_actual_bytes_hash(self):
        import hashlib
        raw=b'synthetic-test-fixture';h=hashlib.sha256(raw).hexdigest();self.assertTrue(verify_bytes(raw,h));self.assertFalse(verify_bytes(raw+b'!',h));self.assertFalse(verify_bytes(raw,None))
    def test_invalid_refuses_selection(self):
        d=ledger();d['sessions'].pop();self.assertRaises(ValueError,selected_attempts,d)

if __name__=='__main__': unittest.main()

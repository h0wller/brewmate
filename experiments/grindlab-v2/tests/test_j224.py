"""Independent Judge J224 regressions; synthetic only."""
import copy
import unittest
from test_annotation_audit import setup, bundle, rehash
from src import binding, tiles
from src.annotation_audit import evaluate_audited_b0, annotation_plan_digest


def evaluate(a, expected=None, ledger_digest=None):
    l, ei, arts, ix, it = a
    ld = ledger_digest or binding.plan_digest(l, ei)
    return evaluate_audited_b0(l, ei, ld, arts, ix,
        expected or annotation_plan_digest(ld, ix), it, synthetic=True)


def retry():
    a=setup(True);l,ei,arts,ix,it=a
    bad=next(iter(arts));good,art,d,item,idx=bundle()
    l['sessions'][0]['shots'][0]['attempts'].append({'number':2,'sha256':good,'status':'pass','reason':None})
    ei[good]=d;arts[good]=art;ix[good]=idx;it[good]=item
    return a,bad,good


class JudgeAdmissionTests(unittest.TestCase):
    def assert_diagnostic(self,r):
        self.assertEqual(r['status'],'diagnostic-scored',r.get('reason'))
        self.assertIsNone(r['benchmark'])
        self.assertIsNone(r['admitted_benchmark'])
        self.assertFalse(r['r1_gate_passed'])
        self.assertEqual(r['diagnostic_benchmark']['kind'],'diagnostic-only')
        self.assertEqual(r['diagnostic_benchmark']['status'],'diagnostic-scored')
        self.assertFalse(r['diagnostic_benchmark']['reference_admitted'])
        self.assertFalse(r['reference_admission']['admitted'])

    def test_j224_01_size_failure_is_only_diagnostic(self):
        a=setup();h=next(iter(a[4]));obj=a[4][h]['b'][0]['objects'][0]
        obj['runs']=[[p,9] for p,n in obj['runs']];rehash(a,'b')
        r=evaluate(a);self.assert_diagnostic(r)
        sides=r['annotation_audit']['frames'][h]['sides']
        self.assertGreater(sides[0]['median_symmetric_relative_ecd_difference'],.10)
        self.assertFalse(sides[0]['reference_admission']['nominal_gate_passed'])
        self.assertTrue(sides[1]['reference_admission']['nominal_gate_passed'])
        self.assertIn('nominal-agreement-failed',sides[0]['reference_admission']['reasons'])
        self.assertFalse(r['reference_admission']['frames'][h]['admitted'])
        self.assertFalse(r['reference_admission']['frames'][h]['nominal_gate_passed'])
        self.assertFalse(r['reference_admission']['sessions']['S1']['nominal_gate_passed'])
        self.assertEqual(r['diagnostic_benchmark']['frames'][h]['sides'][0]['metrics']['tp'],1)

    def test_j224_01_empty_match_never_admitted(self):
        a=setup();h=next(iter(a[4]));a[4][h]['b'][0]['objects']=[];rehash(a,'b')
        r=evaluate(a);self.assert_diagnostic(r)
        side=r['annotation_audit']['frames'][h]['sides'][0]
        self.assertEqual(side['nominal_ecd_matches'],0)
        self.assertFalse(side['reference_admission']['admitted'])
        self.assertIn('nominal-agreement-failed',side['reference_admission']['reasons'])

    def test_equal_but_tiny_reference_not_admitted(self):
        a=setup();h=next(iter(a[4]));r=evaluate(a);self.assert_diagnostic(r)
        for side in r['annotation_audit']['frames'][h]['sides']:
            self.assertTrue(side['nominal_agreement_gate_passed'])
            self.assertFalse(side['reference_admission']['admitted'])
            self.assertIn('insufficient-matched-labels',side['reference_admission']['reasons'])
            self.assertEqual(side['reference_admission']['minimum_matched_labels_proposal'],50)
        self.assertEqual(len(r['reference_admission']['sessions']),3)

    def test_mutual_exclusions_explicit(self):
        a=setup();h=next(iter(a[4]));d=a[4][h]['a'][0];obj=copy.deepcopy(d['objects'][0]);obj['id']='other';obj['runs']=[[p-60,n] for p,n in obj['runs']];d['objects'].append(obj);rehash(a,'a')
        e=copy.deepcopy(obj);e['class']='ambiguous';a[4][h]['b'][0]['objects'].append(e);rehash(a,'b')
        r=evaluate(a);self.assert_diagnostic(r);s=r['annotation_audit']['frames'][h]['sides'][0]
        self.assertTrue(s['nominal_agreement_gate_passed']);self.assertIn('mutual-resolvability-exclusions',s['reference_admission']['reasons'])
        self.assertEqual(s['reference_admission']['a_clear_retained_fraction'],.5)


class JudgeJournalTests(unittest.TestCase):
    def test_j224_02_invalid_layout_retains_verified_retry_and_slots(self):
        a,bad,good=retry();l,ei,arts,ix,it=a
        it[bad]['paper_rects']=[[0,0,1,1],[0,0,1,1]]
        ix[bad]['layout_sha256']=tiles.capture_layout_digest(bad,ei[bad],it[bad]['paper_rects'])
        r=evaluate(a);self.assertEqual(r['status'],'refused');self.assertIsNone(r['diagnostic_benchmark'])
        q=r['annotation_audit'];self.assertTrue(q['ledger_verified']);self.assertEqual(len(q['slots']),12)
        rows=q['slots']['S1/O1'];self.assertEqual([x['source_sha256'] for x in rows],[bad,good]);self.assertEqual(rows[0]['acquisition_reason'],'focus');self.assertEqual(rows[0]['annotation_status'],'layout-unavailable');self.assertTrue(rows[1]['selected']);self.assertEqual(rows[1]['annotation_status'],'labeled-eligible');self.assertEqual(q['frames'],{})
        self.assertIn('layout-unavailable',r['reference_admission']['frames'][bad]['reasons'])
        self.assertFalse(r['reference_admission']['frames'][good]['nominal_gate_passed'])
        self.assertEqual(q['slot_status']['S1/N1'],'stopped');self.assertEqual(q['stop_reason'],'interrupted')

    def test_unknown_unavailability_cannot_be_accepted(self):
        a,bad,good=retry();a[3][bad]=None;a[4][bad]=None
        r=evaluate(a);self.assertEqual(r['status'],'refused');self.assertEqual(len(r['annotation_audit']['slots']),12)
        rows=r['annotation_audit']['slots']['S1/O1'];self.assertEqual(rows[0]['annotation_status'],'annotation-refused');self.assertTrue(rows[1]['selected']);self.assertIsNone(r['diagnostic_benchmark'])

    def test_raw_hash_failure_preserves_only_verified_records(self):
        a,bad,good=retry();a[2][bad]=(b'wrong',a[2][bad][1]);r=evaluate(a)
        q=r['annotation_audit'];self.assertFalse(q['ledger_verified']);self.assertEqual(len(q['slots']),12);self.assertEqual([x['source_sha256'] for x in q['slots']['S1/O1']],[good]);self.assertFalse(q['slots']['S1/O1'][0]['selected']);self.assertIn('S1/O1/1:source-hash',q['ledger_errors']);self.assertIsNone(r['diagnostic_benchmark'])

    def test_annotation_hash_error_keeps_acquisition_receipts(self):
        a=setup();l,ei,arts,ix,it=a;ld=binding.plan_digest(l,ei);d=annotation_plan_digest(ld,ix);h=next(iter(ix));it[h]['consensus'][0]['objects']=[];rehash(a,'consensus')
        r=evaluate(a,d);q=r['annotation_audit'];self.assertEqual(r['reason'],'annotation-plan-hash');self.assertTrue(q['ledger_verified']);self.assertEqual(len(q['slots']),12);self.assertEqual(q['slots']['S1/O1'][0]['source_sha256'],h);self.assertIsNone(r['diagnostic_benchmark'])

    def test_unverified_ledger_hash_no_declared_history(self):
        r=evaluate(setup(),ledger_digest='0'*64);q=r['annotation_audit'];self.assertFalse(q['ledger_verified']);self.assertEqual(q['slots'],{});self.assertIsNone(r['diagnostic_benchmark'])

    def test_missing_annotation_set_retains_journal(self):
        a=setup();a[4].clear();r=evaluate(a);q=r['annotation_audit'];self.assertEqual(r['reason'],'annotation-artifact-set');self.assertEqual(len(q['slots']),12);self.assertEqual(len(q['slots']['S1/O1']),1)

    def test_no_mutation_and_deterministic_digest(self):
        a=setup();before=copy.deepcopy(a);r=evaluate(a);s=evaluate(a);self.assertEqual(r,s);self.assertEqual(a,before)

    def test_hash_bound_invalid_layout_on_eligible_capture_is_contract_failure(self):
        a=setup();h=next(iter(a[4]));a[4][h]['paper_rects']=[[0,0,1,1],[0,0,1,1]]
        a[3][h]['layout_sha256']=tiles.capture_layout_digest(h,a[1][h],a[4][h]['paper_rects'])
        r=evaluate(a);self.assertEqual(r['status'],'refused');q=r['annotation_audit']
        self.assertEqual(q['slots']['S1/O1'][0]['annotation_status'],'annotation-refused')
        self.assertFalse(r['reference_admission']['frames'][h]['admitted'])

    def test_changed_layout_without_new_digest_not_unavailable(self):
        a,bad,good=retry();a[4][bad]['paper_rects']=[[0,0,1,1],[0,0,1,1]]
        r=evaluate(a);self.assertEqual(r['status'],'refused')
        self.assertEqual(r['annotation_audit']['slots']['S1/O1'][0]['annotation_status'],'annotation-refused')

    def test_no_file_receipt_remains_declared_not_verified(self):
        a=setup();l,ei,arts,ix,it=a;l['sessions'][0]['shots'][0]['attempts'][0].update(sha256=None,status='fail',reason='capture')
        r=evaluate((l,{},{},{},{}));q=r['annotation_audit'];self.assertEqual(q['no_file_attempts'],['S1/O1/1'])
        self.assertEqual(q['slots']['S1/O1'][0]['verification'],'declared-no-file')
        self.assertEqual(q['slots']['S1/O1'][0]['annotation_status'],'no-file')
        self.assertFalse(q['slots']['S1/O1'][0]['selected'])

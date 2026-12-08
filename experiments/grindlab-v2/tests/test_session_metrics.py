import copy
import json
from pathlib import Path
import unittest
from src.manifest import selected_attempts
from src.session_metrics import evaluate_primary


def fixture():
    ledger=json.loads((Path(__file__).resolve().parents[1]/'example.synthetic.json').read_text())
    values={}
    for session in ledger['sessions']:
        for shot in session['shots']:
            h=shot['attempts'][0]['sha256']
            values[h]={'status':'ok','left_ecd_mm':[1.4 if shot['left']=='B1' else 1.0]*50,
                       'right_ecd_mm':[1.4 if shot['right']=='B1' else 1.0]*50}
    return ledger,values


def result_for(ledger,values,slot):
    return values[selected_attempts(ledger)[slot]]


class SessionMetricsTest(unittest.TestCase):
    def test_correct_directions_despite_side_swaps(self):
        ledger,values=fixture();r=evaluate_primary(ledger,values)
        self.assertEqual(r['counts'],{'correct':6,'reverse':0,'indistinguishable':6,'false_direction':0,'incomparable':0})
        self.assertEqual(r['ordered_sessions_correct'],3)
        self.assertTrue(r['directional_gate_passed']);self.assertTrue(r['synthetic_declared'])
        self.assertEqual(r['usable_primary_slots'],12)
        self.assertEqual(len(r['slots']),12)
        self.assertNotIn('release_ready',r)

    def test_exact_deadband_is_indistinguishable_both_orientations(self):
        ledger,values=fixture()
        for session in ledger['sessions']:
            for shot in session['shots']:
                x=values[shot['attempts'][0]['sha256']]
                x['left_ecd_mm']=[1.1 if shot['left']=='B1' else 1.0]*50
                x['right_ecd_mm']=[1.1 if shot['right']=='B1' else 1.0]*50
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['counts']['indistinguishable'],12)
        self.assertFalse(r['directional_gate_passed'])

    def test_number_median_not_mean_or_area_weighted(self):
        ledger,values=fixture();x=result_for(ledger,values,'S1/O1')
        x['left_ecd_mm']=[.5]*26+[8.0]*24
        x['right_ecd_mm']=[.8]*50
        r=evaluate_primary(ledger,values);s=r['slots']['S1/O1']
        self.assertEqual(s['d50_A_mm'],.5);self.assertEqual(s['d50_B_mm'],.8);self.assertEqual(s['outcome'],'correct')

    def test_two_usable_negative_refusals_do_not_erase_planned_slots(self):
        ledger,values=fixture()
        for slot in ('S1/N1','S2/N1'):
            values[selected_attempts(ledger)[slot]]={'status':'incomparable','reason':'resource'}
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['usable_primary_slots'],10);self.assertTrue(r['directional_gate_passed'])
        self.assertEqual(r['counts']['incomparable'],2)

    def test_two_refusals_in_same_session_fail_negative_coverage(self):
        ledger,values=fixture()
        for slot in ('S1/N1','S1/N2'):
            values[selected_attempts(ledger)[slot]]={'status':'incomparable','reason':'resource'}
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['usable_primary_slots'],10);self.assertFalse(r['directional_gate_passed'])

    def test_one_reverse_fails_gate_even_when_other_swap_correct(self):
        ledger,values=fixture();x=result_for(ledger,values,'S1/O1')
        x['left_ecd_mm'],x['right_ecd_mm']=x['right_ecd_mm'],x['left_ecd_mm']
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['counts']['reverse'],1);self.assertEqual(r['ordered_sessions_correct'],2)
        self.assertFalse(r['directional_gate_passed']);self.assertFalse(r['repeated_direction_failure'])

    def test_false_direction_two_distinct_sessions_triggers_stop(self):
        ledger,values=fixture()
        for slot in ('S1/N1','S2/N2'):result_for(ledger,values,slot)['left_ecd_mm']=[1.4]*50
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['counts']['false_direction'],2)
        self.assertTrue(r['repeated_direction_failure']);self.assertFalse(r['directional_gate_passed'])

    def test_two_bad_captures_same_session_not_two_independent_failures(self):
        ledger,values=fixture()
        for slot in ('S1/N1','S1/N2'):result_for(ledger,values,slot)['left_ecd_mm']=[1.4]*50
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['counts']['false_direction'],2);self.assertFalse(r['repeated_direction_failure'])

    def test_missing_and_extra_candidate_results_fail_closed(self):
        ledger,values=fixture();h=next(iter(values));v=values.pop(h)
        with self.assertRaises(ValueError):evaluate_primary(ledger,values)
        values[h]=v;values['f'*64]=v
        with self.assertRaises(ValueError):evaluate_primary(ledger,values)

    def test_nonselected_retry_cannot_be_substituted(self):
        ledger,values=fixture();shot=ledger['sessions'][0]['shots'][0]
        good=shot['attempts'][0];bad={'number':1,'sha256':'f'*64,'status':'fail','reason':'focus'}
        good['number']=2;shot['attempts']=[bad,good]
        r=evaluate_primary(ledger,values);self.assertEqual(r['first_attempt_acquisition_passes'],11)
        values[bad['sha256']]=values.pop(good['sha256'])
        with self.assertRaises(ValueError):evaluate_primary(ledger,values)

    def test_failed_acquisition_retained_in_denominator(self):
        ledger,values=fixture();shot=ledger['sessions'][0]['shots'][0]
        a=shot['attempts'][0];values.pop(a['sha256']);a.update(status='fail',reason='focus')
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['slots']['S1/O1']['reason'],'acquisition-failed')
        self.assertEqual(r['usable_primary_slots'],11);self.assertFalse(r['directional_gate_passed'])

    def test_stopped_slots_are_retained(self):
        ledger,values=fixture();ledger['stop_reason']='interrupted'
        for shot in ledger['sessions'][2]['shots']:
            values.pop(shot['attempts'][0]['sha256']);shot['attempts']=[];shot['not_run']='stopped'
        r=evaluate_primary(ledger,values)
        self.assertEqual(len(r['slots']),12);self.assertEqual(r['counts']['incomparable'],4)
        self.assertEqual(r['slots']['S3/O1']['reason'],'stopped');self.assertFalse(r['directional_gate_passed'])

    def test_count_floor_is_refusal_not_direction(self):
        ledger,values=fixture();result_for(ledger,values,'S1/O1')['left_ecd_mm']=[1.0]*49
        r=evaluate_primary(ledger,values);s=r['slots']['S1/O1']
        self.assertEqual(s['outcome'],'incomparable');self.assertEqual(s['reason'],'count');self.assertIsNone(s['d50_A_mm'])

    def test_invalid_values_rejected_even_when_count_insufficient(self):
        for value in (float('nan'),float('inf'),True,'1.0',.29,0,-1):
            ledger,values=fixture();result_for(ledger,values,'S1/O1')['left_ecd_mm']=[value]
            with self.subTest(value=value),self.assertRaises(ValueError):evaluate_primary(ledger,values)

    def test_incomparable_may_not_carry_numeric_output(self):
        ledger,values=fixture();x=result_for(ledger,values,'S1/O1');x.update(status='incomparable',reason='focus')
        with self.assertRaises(ValueError):evaluate_primary(ledger,values)

    def test_resource_limit(self):
        ledger,values=fixture();result_for(ledger,values,'S1/O1')['left_ecd_mm']=[1.0]*513
        with self.assertRaises(ValueError):evaluate_primary(ledger,values)

    def test_explicit_stop_reason_retained_and_gate_blocked(self):
        ledger,values=fixture();ledger['stop_reason']='interrupted'
        shot=ledger['sessions'][2]['shots'][-1]
        # The frozen order ends with ordered O2. Preserve stop provenance.
        values.pop(shot['attempts'][0]['sha256']);shot['attempts']=[];shot['not_run']='stopped'
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['stop_reason'],'interrupted');self.assertFalse(r['directional_gate_passed'])

    def test_rates_keep_ordered_and_same_material_denominators_separate(self):
        ledger,values=fixture();x=result_for(ledger,values,'S1/O1')
        x['left_ecd_mm'],x['right_ecd_mm']=x['right_ecd_mm'],x['left_ecd_mm']
        result_for(ledger,values,'S2/N1')['left_ecd_mm']=[1.4]*50
        values[selected_attempts(ledger)['S3/O1']]={'status':'incomparable','reason':'resource'}
        r=evaluate_primary(ledger,values)
        self.assertEqual(r['ordered_counts'],{'correct':4,'reverse':1,'indistinguishable':0,'incomparable':1})
        self.assertEqual(r['same_material_counts'],{'false_direction':1,'indistinguishable':5,'incomparable':0})
        self.assertEqual(r['rates']['ordered_correct_all'],4/6)
        self.assertEqual(r['rates']['reverse_among_directional'],1/5)
        self.assertEqual(r['rates']['false_direction_all_same_material'],1/6)

    def test_deterministic_without_mutating_inputs(self):
        ledger,values=fixture();a,b=copy.deepcopy(ledger),copy.deepcopy(values)
        self.assertEqual(evaluate_primary(ledger,values),evaluate_primary(ledger,dict(reversed(list(values.items())))))
        self.assertEqual(ledger,a);self.assertEqual(values,b)


if __name__=='__main__':unittest.main()

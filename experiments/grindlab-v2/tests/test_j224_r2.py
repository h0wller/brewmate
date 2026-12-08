"""Round 2 artifact-set regression: no score rescue and no lost verified siblings."""
import copy
import unittest
from test_j224 import retry, evaluate
from src import binding


class ArtifactSetJournalTests(unittest.TestCase):
    def assert_blocked(self, result):
        self.assertEqual(result['status'], 'refused')
        self.assertEqual(result['reason'], 'ledger-integrity')
        for k in ('benchmark', 'admitted_benchmark', 'diagnostic_benchmark'):
            self.assertIsNone(result[k])
        self.assertFalse(result['r1_gate_passed'])
        q = result['annotation_audit']
        self.assertTrue(q['ledger_plan_verified'])
        self.assertFalse(q['ledger_verified'])
        self.assertEqual(len(q['slots']), 12)
        self.assertIn('artifact-set', q['ledger_errors'])
        self.assertFalse(any(row['selected'] for rows in q['slots'].values() for row in rows))
        self.assertEqual(q['frames'], {})
        return q

    def test_missing_first_retains_verified_retry(self):
        a, bad, good = retry()
        del a[2][bad]
        q = self.assert_blocked(evaluate(a))
        self.assertEqual([r['source_sha256'] for r in q['slots']['S1/O1']], [good])
        self.assertEqual(q['slots']['S1/O1'][0]['verification'], 'capture-verified')
        self.assertIn('S1/O1/1:artifact-missing', q['ledger_errors'])

    def test_extra_preserves_both_expected_attempts(self):
        a, bad, good = retry()
        a[2]['0'*64] = (b'extra', None)
        q = self.assert_blocked(evaluate(a))
        self.assertEqual([r['source_sha256'] for r in q['slots']['S1/O1']], [bad, good])
        self.assertTrue(all(r['verification'] == 'capture-verified' for r in q['slots']['S1/O1']))
        self.assertNotIn('0'*64, q['frames'])

    def test_missing_extra_and_corrupt_sibling(self):
        a, bad, good = retry()
        del a[2][bad]
        a[2][good] = (b'corrupt', a[2][good][1])
        a[2]['0'*64] = (b'extra', None)
        q = self.assert_blocked(evaluate(a))
        self.assertEqual(q['slots']['S1/O1'], [])
        self.assertIn('S1/O1/1:artifact-missing', q['ledger_errors'])
        self.assertIn('S1/O1/2:source-hash', q['ledger_errors'])

    def test_bad_plan_cannot_publish_receipts(self):
        a, bad, good = retry()
        del a[2][bad]
        r = evaluate(a, ledger_digest='0'*64)
        self.assertEqual(r['annotation_audit']['slots'], {})
        self.assertFalse(r['annotation_audit']['ledger_plan_verified'])

    def test_binding_mismatch_deterministic_no_selection_or_mutation(self):
        a, bad, good = retry()
        l, ei, arts, _, _ = a
        del arts[bad]
        before = copy.deepcopy(a)
        digest = binding.plan_digest(l, ei)
        r = binding.audit(l, ei, digest, arts, synthetic=True)
        self.assertEqual(r, binding.audit(l, ei, digest, arts, synthetic=True))
        self.assertEqual(a, before)
        self.assertFalse(r['verified'])
        self.assertTrue(all(v is None for v in r['selected'].values()))
        self.assertEqual(set(r['attempts']), {'S1/O1/2'})

    def test_missing_retry_preserves_original_refusal(self):
        a, bad, good = retry()
        del a[2][good]
        q = self.assert_blocked(evaluate(a))
        self.assertEqual([r['source_sha256'] for r in q['slots']['S1/O1']], [bad])
        self.assertEqual(q['slots']['S1/O1'][0]['acquisition_reason'], 'focus')
        self.assertIn('S1/O1/2:artifact-missing', q['ledger_errors'])

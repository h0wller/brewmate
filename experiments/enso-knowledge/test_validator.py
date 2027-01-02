"""Negative contract checks; in memory only, independent of application code."""
import copy
import unittest
import validate as v


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.r=v.read_json(v.HERE/'registry.json')
        self.fixtures=v.read_json(v.HERE/'fixtures.json')
        exact=next(c for c in self.fixtures['cases'] if c['name']=='known-comparable-worse')
        self.comp=copy.deepcopy(exact['input']);self.adapter=copy.deepcopy(exact['trustedAdapter'])

    def test_duplicates_rejected(self):
        with self.assertRaisesRegex(ValueError,'duplicate JSON key'):
            v.unique_pairs([('goal','unknown'),('goal','less_strength')])

    def test_reject_unsupported_version(self):
        for ver in (1,2,4):
            mutated=copy.deepcopy(self.r);mutated['schemaVersion']=ver
            with self.assertRaises(ValueError): v.validate_registry(mutated)

    def test_claims_fail_closed(self):
        def source(r): r['claims'][0]['refs'][0]['source']='unknown'
        def authority(r): r['claims'][0]['recipeAuthority']='auto-adjust'
        def duplicate(r): r['claims'].append(copy.deepcopy(r['claims'][0]))
        def unknown_rule(r): r['claims'][0]['ruleIds']=['EK-UNKNOWN']
        def unsafe_url(r): r['sources']['wcr-varieties']['url']='http://example.test/'
        def noncanonical_url(r): r['sources']['wcr-varieties']['url']='https:example.test'
        def invalid_date(r):r['sources']['wcr-varieties']['checkedAt']='2026-99-99'
        def invalid_methods(r):r['claims'][0]['methods']=['all','v60']
        for mutate in (source,authority,duplicate,unknown_rule,unsafe_url,noncanonical_url,invalid_date,invalid_methods):
            with self.subTest(mutation=mutate.__name__):
                r=copy.deepcopy(self.r);mutate(r)
                with self.assertRaises(ValueError): v.validate_registry(r)

    def test_reject_w05_without_every_essential_gate(self):
        w=next(c for c in self.r['rules'] if c['id']=='EK-W05')
        for gate in w['when']:
            with self.subTest(gate=gate):
                mutated=copy.deepcopy(self.r)
                next(c for c in mutated['rules'] if c['id']=='EK-W05')['when'].remove(gate)
                with self.assertRaisesRegex(ValueError,'trial guard|comparable units'): v.validate_registry(mutated)

    def test_reject_w05_non_v60(self):
        next(c for c in self.r['rules'] if c['id']=='EK-W05')['methods'].append('moccamaster')
        with self.assertRaisesRegex(ValueError,'water trial scope'): v.validate_registry(self.r)

    def test_reject_automatic_write_action(self):
        self.r['rules'][0]['allowed']['action']='save_recipe'
        with self.assertRaises(ValueError): v.validate_registry(self.r)

    def test_rules_fixture_unchanged_and_deterministic(self):
        r0, f0=copy.deepcopy(self.r),copy.deepcopy(self.fixtures)
        a=v.run_benchmarks(self.r,self.fixtures['cases']); b=v.run_benchmarks(self.r,self.fixtures['cases'])
        self.assertEqual(a,b); self.assertEqual(r0,self.r); self.assertEqual(f0,self.fixtures)

    def test_absence_skip_unknown(self):
        case=dict(self.comp);case.pop('verdict')
        a=v.evaluate(self.r,case,trusted_adapter=self.adapter);self.assertEqual(a['action'],'ask_verdict');self.assertNotIn('reportedVerdict',a)
        s=v.evaluate(self.r,dict(case,verdict='skip'),trusted_adapter=self.adapter);self.assertEqual(s['action'],'silence');self.assertIsNone(s['message']);self.assertNotIn('reportedVerdict',s)
        u=v.evaluate(self.r,dict(case,verdict='unknown'),trusted_adapter=self.adapter);self.assertEqual(u['reportedVerdict'],'unknown');self.assertTrue(u['message'])

    def test_concrete_distinct_user_messages(self):
        out=[v.evaluate(self.r,dict(self.comp,verdict=w),trusted_adapter=self.adapter) for w in ('better','worse','same','unknown')];self.assertEqual(len({x['message'] for x in out}),4); self.assertTrue(all(x['action']=='describe_user_verdict' and x['variable'] is None for x in out))

    def test_compare_rule_gate_mutations_rejected(self):
        for rule_id in ('EK-C02','EK-C03'):
            for field in ('comparisonGate','verdict'):
                mutated=copy.deepcopy(self.r);rule=next(c for c in mutated['rules'] if c['id']==rule_id);rule['when']=[g for g in rule['when'] if g.get('field')!=field]
                with self.subTest(rule=rule_id,field=field):
                    with self.assertRaisesRegex(ValueError,'comparison gate|verdict gate'): v.validate_registry(mutated)

    def test_equipment_gate_mutations_rejected(self):
        for rule_id in ('EK-W01','EK-W01U'):
            for field in ('waterRequestKind','equipment'):
                mutated=copy.deepcopy(self.r);rule=next(c for c in mutated['rules'] if c['id']==rule_id);rule['when']=[g for g in rule['when'] if g.get('field')!=field]
                with self.subTest(rule=rule_id,field=field):
                    with self.assertRaisesRegex(ValueError,'prospective/compatibility guard'): v.validate_registry(mutated)

    def test_user_label_cannot_access_trusted_seam(self):
        self.assertEqual(v.evaluate(self.r,self.comp)['action'],'abstain_comparison')
        for key in ('comparisonGate','trustedAdapter'):
            with self.assertRaisesRegex(ValueError,'unknown input field'): v.evaluate(self.r,dict(self.comp,**{key:'verified'}))
        actual=v.evaluate(self.r,self.comp,trusted_adapter=self.adapter);self.assertEqual(actual['reportedVerdict'],'worse')
        for key in ('sourceMethod','childMethod','sourceGoal','childGoal','actualComparable','status','sourceAnchor','childAnchor'):
            ad=copy.deepcopy(self.adapter)
            if 'Method' in key: ad[key]='hario-switch'
            elif 'Goal' in key: ad[key]='less_strength'
            elif key=='status': ad[key]='stale'
            elif key=='actualComparable': ad[key]=False
            else: ad[key]['startedAt']='2026-01-01T22:00:00Z'
            with self.subTest(key=key): self.assertEqual(v.evaluate(self.r,self.comp,trusted_adapter=ad)['action'],'abstain_comparison')

    def test_silence_no_message(self):
        for case in ({'task':'goal','goal':'less_strength'}, {'task':'goal','goal':'pleasant_acidity'}, {'task':'descriptor','descriptorOrigin':'user_report'}, {'task':'compare','comparisonOptIn':'skip'}):
            out=v.evaluate(self.r,case); self.assertEqual(out['action'],'silence'); self.assertIsNone(out['message']); self.assertIsNone(out['variable'])

if __name__=='__main__': unittest.main()

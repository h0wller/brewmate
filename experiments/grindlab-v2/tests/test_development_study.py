import copy
import hashlib
import unittest
from unittest.mock import patch

from src import annotation_metrics as am, binding, capture, manifest, qa_integration, tiles
from src import development_study as dev
from test_qa_integration import prepared, ROSTER, CODEBOOK
from test_phase_receipts import seal
from test_capture import fixture


def study():
    sessions=[]
    for i, pairs in enumerate(dev.SCHEDULE, 1):
        sid=f'DEV-test-D{i}'
        sessions.append({'id':sid,'split':'development','batches':{k:sid+'-'+k for k in ('F','M','C')},
                         'shots':[{'slot':slot,'left':left,'right':right,'attempts':[],'not_run':'stopped'} for slot,left,right in pairs]})
    return {'protocol':dev.PROTOCOL,'study_id':'DEV-test','synthetic':True,'sessions':sessions,'stop_reason':'interrupted'}


def example(n_right=50):
    old,ei,arts,ix,it=prepared(n_right=n_right)
    ledger=study();q=ledger['sessions'][0]['shots'][0];h=next(iter(arts));q['not_run']=None
    q['attempts']=[{'number':1,'sha256':h,'status':'pass','reason':None}]
    layouts={h:{'layout_sha256':ix[h]['layout_sha256'],'paper_rects':it[h]['paper_rects']}}
    ld=dev.plan_digest(ledger,ei)
    return ledger,ei,ld,arts,layouts,it


def package(a):
    ledger,ei,ld,arts,layouts,it=a
    p=dev.prelabel(ledger,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)
    scope=p['scope']; docs={cid:{r:it[ctx['source_sha256']][r][ctx['side']] for r in ('a','b','consensus')} for cid,ctx in scope['contexts'].items()}
    log={cid:[{'members':{role:[obj['id']] for role in ('a','b','consensus')},'reviewer_id':ROSTER['consensus'],'kind':'unchanged','reason':'synthetic known identical outline'} for obj in d['a']['objects']] for cid,d in docs.items()}
    receipts,anchors=seal(scope,docs,log)
    qa={'version':'qa-development-journal-v1','ledger_sha256':ld,'codebook_sha256':CODEBOOK,'roster':dict(ROSTER),'anchors':anchors}
    return docs,log,receipts,qa,am.digest(qa)


def evaluate(a,p):
    l,ei,ld,arts,layouts,_=a;docs,log,receipts,qa,qh=p
    return dev.evaluate(l,ei,ld,arts,layouts,docs,log,receipts,qa_record=qa,expected_qa_sha256=qh,synthetic=True)


class DevelopmentTests(unittest.TestCase):
    def test_six_slots_distinct_from_r1(self):
        l=study();self.assertEqual(dev.validate(l),[]);self.assertTrue(manifest.validate(l))
        self.assertNotEqual(dev.plan_digest(l,{}),binding.plan_digest(l,{}))
        self.assertEqual(len(dev.slots(l['study_id'])),6)
        self.assertEqual(sum(len(s['batches']) for s in l['sessions']),9)
    def test_reject_r1_or_wrong_side_or_reused_batch(self):
        for change in (lambda l:l.update(protocol='2.0'),lambda l:l['sessions'][0].update(split='r1'),
                       lambda l:l['sessions'][0]['shots'][0].update(left='M1',right='F1'),
                       lambda l:l['sessions'][1]['batches'].update(F=l['sessions'][0]['batches']['F'])):
            l=study();change(l);self.assertTrue(dev.validate(l))
    def test_stop_suffix_no_retry_after_pass_and_no_duplicates(self):
        l=study();p={'number':1,'sha256':'a'*64,'status':'pass','reason':None}
        q=l['sessions'][0]['shots'][0];q.update(attempts=[p,{**p,'number':2}],not_run=None)
        self.assertTrue(dev.validate(l));q['attempts']=[p]
        l['sessions'][1]['shots'][0].update(attempts=[p],not_run=None)
        self.assertTrue(dev.validate(l))
    def test_prelabel_without_annotation_or_candidate(self):
        l,ei,ld,arts,layouts,it=example()
        with patch('src.annotation_metrics._read',side_effect=AssertionError('labels')),patch('src.b0.propose',side_effect=AssertionError('candidate')):
            r=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)
        self.assertEqual(len(r['scope']['contexts']),2);self.assertEqual(len(r['disposition']['slots']),6)
        self.assertNotIn('documents',r);self.assertNotIn('geometry',r)
    def test_partial_inventory_keeps_verified_sibling(self):
        l,ei,ld,arts,layouts,it=example();h=next(iter(arts));raw,ev=fixture(blur=True);bad=hashlib.sha256(raw).hexdigest();ei[bad]=capture.evidence_digest(bad,ev);arts[bad]=(raw,ev)
        q=l['sessions'][0]['shots'][0];q['attempts'].insert(0,{'number':1,'sha256':bad,'status':'fail','reason':'focus'});q['attempts'][1]['number']=2
        ld=dev.plan_digest(l,ei);del arts[bad]
        r=dev.acquisition_report(l,ei,ld,arts,synthetic=True)
        self.assertFalse(r['verified']);self.assertEqual(len(r['slots']),6)
        rows=r['slots']['DEV-test-D1/FM'];self.assertEqual([x['source_sha256'] for x in rows],[h]);self.assertFalse(rows[0]['selected']);self.assertIn('artifact-set',r['errors']);self.assertIn('DEV-test-D1/FM/1:artifact-missing',r['errors'])
        x=dev.acquisition_report(l,ei,'f'*64,arts,synthetic=True);self.assertFalse(x['plan_verified']);self.assertEqual(x['slots'],{})
    def test_full_scope_chain_and_descriptive_report(self):
        a=example();p=package(a)
        with patch('src.b0.propose',side_effect=AssertionError('candidate')):r=evaluate(a,p)
        self.assertTrue(r['receipt_chain_consistent'],r['reason']);self.assertFalse(r['r1_gate_passed']);self.assertFalse(r['reference_admitted']);self.assertFalse(r['independence_verified'])
        self.assertEqual(len(r['slots']),6);self.assertEqual(len(r['side_reports']),12)
        self.assertEqual([v['status'] for v in r['side_reports'][:2]],['coverage-pass','coverage-pass'])
        self.assertEqual(r['by_fraction']['F']['planned'],6);self.assertEqual(r['by_fraction']['F']['coverage-pass'],1);self.assertEqual(r['by_fraction']['F']['not-run'],5)
        self.assertEqual(r['by_fraction']['M']['planned'],3);self.assertEqual(r['by_fraction']['C']['planned'],3)
        self.assertFalse(r['all_planned_frames_covered']);self.assertIsNone(r['admitted_benchmark'])
    def test_49_not_compensated(self):
        a=example(49);r=evaluate(a,package(a));self.assertTrue(r['receipt_chain_consistent']);self.assertEqual([v['status'] for v in r['side_reports'][:2]],['coverage-pass','coverage-fail'])
        self.assertEqual(r['by_fraction']['M']['coverage-fail'],1);self.assertFalse(r['all_planned_frames_covered'])
    def test_missing_context_and_untrusted_anchor_no_coverage(self):
        a=example();p=package(a);p[0].pop(next(iter(p[0])));r=evaluate(a,p)
        self.assertFalse(r['receipt_chain_consistent']);self.assertEqual(r['coverage'],{});self.assertEqual(len(r['slots']),6)
        a=example();p=list(package(a));p[4]='f'*64;r=evaluate(a,p)
        self.assertFalse(r['receipt_chain_consistent']);self.assertEqual(r['coverage'],{});self.assertEqual(r['reason'],'qa-journal-hash')
    def test_no_file_retained_no_scores(self):
        l=study();l['sessions'][0]['shots'][0].update(attempts=[{'number':1,'sha256':None,'status':'fail','reason':'capture'}],not_run=None)
        ld=dev.plan_digest(l,{})
        r=dev.acquisition_report(l,{},ld,{},synthetic=True);self.assertTrue(r['verified']);self.assertEqual(r['slots']['DEV-test-D1/FM'][0]['verification'],'declared-no-file')
    def test_development_exclusion_export(self):
        l,ei,ld,arts,layouts,it=example();r=dev.exclusions(l,ei,ld,arts,synthetic=True)
        self.assertEqual(len(r['entries']),1);self.assertEqual(r['entries'][0]['sha256'],next(iter(ei)));self.assertEqual(len(r['reserved_batch_ids']),9)
        self.assertEqual(len(r['reserved_session_ids']),3)
        with self.assertRaises(ValueError):dev.exclusions(l,ei,'f'*64,arts,synthetic=True)

    def test_completed_six_frame_study_keeps_fraction_denominators(self):
        import io
        from PIL import Image
        l,ei,ld,arts,layouts,it=example();original=next(iter(arts));raw,ev=arts[original]
        allslots=[q for s in l['sessions'] for q in s['shots']]
        # Distinct synthetic source bytes, not independent physical batches.
        for k,q in enumerate(allslots[1:],1):
            with Image.open(io.BytesIO(raw)) as im:
                im.putpixel((0,0),(k,0,0));buf=io.BytesIO();im.save(buf,format='PNG');data=buf.getvalue()
            h=hashlib.sha256(data).hexdigest();e=capture.evidence_digest(h,ev)
            item=copy.deepcopy(it[original]);layout=tiles.capture_layout_digest(h,e,item['paper_rects'])
            for role in ('a','b','consensus'):
                for doc in item[role]:doc['context'].update(source_sha256=h,evidence_sha256=e,layout_sha256=layout)
            arts[h]=(data,ev);ei[h]=e;it[h]=item;layouts[h]={'layout_sha256':layout,'paper_rects':item['paper_rects']}
            q.update(attempts=[{'number':1,'sha256':h,'status':'pass','reason':None}],not_run=None)
        l['stop_reason']=None;ld=dev.plan_digest(l,ei);a=(l,ei,ld,arts,layouts,it)
        p=package(a);r=evaluate(a,p)
        self.assertTrue(r['all_planned_frames_covered'],r['reason']);self.assertTrue(r['receipt_chain_consistent'])
        self.assertEqual(len(r['coverage']),6);self.assertEqual(len(r['side_reports']),12)
        self.assertEqual({k:v['coverage-pass'] for k,v in r['by_fraction'].items()},{'F':6,'M':3,'C':3})
        self.assertFalse(r['r1_gate_passed']);self.assertIsNone(r['admitted_benchmark'])

    def test_wrong_mode_and_unexpected_artifact(self):
        l,ei,ld,arts,layouts,it=example()
        self.assertEqual(dev.acquisition_report(l,ei,ld,arts)['slots'],{})
        with patch('src.capture.inspect_capture',wraps=capture.inspect_capture) as spy:
            h=next(iter(arts));r=dev.acquisition_report(l,ei,ld,{**arts,'f'*64:arts[h]},synthetic=True)
        self.assertFalse(r['verified']);self.assertEqual(spy.call_count,1)
        self.assertEqual(len(r['slots']['DEV-test-D1/FM']),1);self.assertFalse(r['slots']['DEV-test-D1/FM'][0]['selected'])

    def test_invalid_refused_layout_keeps_retry_and_no_invented_context(self):
        l,ei,ld,arts,layouts,it=example();raw,ev=fixture(blur=True);h=hashlib.sha256(raw).hexdigest();e=capture.evidence_digest(h,ev)
        rects=[[0,0,1,1],[0,0,1,1]];layout=tiles.capture_layout_digest(h,e,rects)
        arts[h]=(raw,ev);ei[h]=e;layouts[h]={'layout_sha256':layout,'paper_rects':rects}
        q=l['sessions'][0]['shots'][0];q['attempts'][0]['number']=2;q['attempts'].insert(0,{'number':1,'sha256':h,'status':'fail','reason':'focus'})
        ld=dev.plan_digest(l,ei);a=(l,ei,ld,arts,layouts,it)
        r=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)
        rows=r['disposition']['slots']['DEV-test-D1/FM'];self.assertEqual(rows[0]['status'],'layout-unavailable');self.assertEqual(rows[0]['contexts'],[])
        self.assertEqual(len(rows[1]['contexts']),2);self.assertEqual(len(r['scope']['contexts']),2)
        result=evaluate(a,package(a));self.assertTrue(result['receipt_chain_consistent']);self.assertEqual(result['side_reports'][0]['status'],'coverage-pass');self.assertEqual(len(result['slots']['DEV-test-D1/FM']),2);self.assertFalse(result['r1_gate_passed'])

    def test_changed_layout_cannot_reuse_prelabel_commitment(self):
        a=example();p=package(a);h=next(iter(a[4]));a[4][h]['paper_rects'][0][0]+=1
        a[4][h]['layout_sha256']=tiles.capture_layout_digest(h,a[1][h],a[4][h]['paper_rects'])
        r=evaluate(a,p);self.assertFalse(r['receipt_chain_consistent']);self.assertEqual(r['reason'],'scope-hash');self.assertEqual(r['coverage'],{})

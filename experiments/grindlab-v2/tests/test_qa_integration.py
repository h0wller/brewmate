import copy
import hashlib
import io
import unittest
from PIL import Image, ImageDraw
from src import annotation_metrics as am, annotation_audit as aa, binding, capture, tiles
from src.qa_integration import derive_scope, evaluate_qa_b0
from test_annotation_audit import setup, bundle
from test_capture import fixture
from test_phase_receipts import seal
from test_benchmark import PAPERS

ROSTER={'a':'reader-a','b':'reader-b','consensus':'reviewer-c','qa':'custodian'}
CODEBOOK='2'*64


def prepared(n_left=50,n_right=50):
    raw,ev=fixture(); im=Image.open(io.BytesIO(raw)).convert('RGB'); draw=ImageDraw.Draw(im)
    _,zones,_,boxes=tiles._layout(ev,*im.size,PAPERS)
    h0=(1900,1300)
    # Synthetic distinct square particles, inside central zones, not real labels.
    objects=[]
    for i,n in enumerate((n_left,n_right)):
        x,y,u,v=boxes[i];rw=u-x;data=[]
        for k in range(n):
            px=(150 if i==0 else 1090)+50*(k%10);py=300+50*(k//10)
            draw.rectangle((px,py,px+19,py+19),fill=(45,45,45))
            data.append({'id':f'p{k}','class':'isolated','runs':[[(j-y)*rw+px-x,20] for j in range(py,py+20)]})
        objects.append(data)
    buf=io.BytesIO();im.save(buf,format='PNG');raw=buf.getvalue();h=hashlib.sha256(raw).hexdigest();d=capture.evidence_digest(h,ev);ld=tiles.capture_layout_digest(h,d,PAPERS)
    a=setup();ledger=a[0];ledger['sessions'][0]['shots'][0]['attempts'][0]['sha256']=h
    item={'paper_rects':copy.deepcopy(PAPERS)}
    for role in ('a','b','consensus'):
        item[role]=[{'version':'annotation-v1','context':{'source_sha256':h,'evidence_sha256':d,'layout_sha256':ld,'native_size':list(h0),'box':list(boxes[i]),'side':i},'annotator_id':ROSTER[role],'exhaustive':True,'objects':copy.deepcopy(objects[i]),'ignore_runs':[]} for i in range(2)]
    index={'layout_sha256':ld,**{r:[am.digest(doc) for doc in item[r]] for r in ('a','b','consensus')}}
    return ledger,{h:d},{h:(raw,ev)},{h:index},{h:item}


def package(a):
    l,ei,arts,index,items=a;ld=binding.plan_digest(l,ei);ad=aa.annotation_plan_digest(ld,index)
    derived=derive_scope(l,ei,ld,arts,index,items,ROSTER,CODEBOOK,synthetic=True)
    s=derived['scope'];docs=derived['documents'];log={}
    for key,doc in docs.items():
        log[key]=[{'members':{role:[obj['id']] for role in ('a','b','consensus')},'reviewer_id':ROSTER['consensus'],'kind':'unchanged','reason':'synthetic known identical outline'} for obj in doc['a']['objects']]
    rr,anchors=seal(s,docs,log)
    qa={'version':'qa-journal-v1','ledger_sha256':ld,'annotation_plan_sha256':ad,'codebook_sha256':CODEBOOK,'roster':dict(ROSTER),'anchors':anchors}
    return ld,ad,qa,am.digest(qa),rr,log


def run(a,p):
    l,ei,arts,ix,it=a;ld,ad,qa,qh,rr,log=p
    return evaluate_qa_b0(l,ei,ld,arts,ix,ad,it,rr,log,qa_record=qa,expected_qa_sha256=qh,synthetic=True)


class QATests(unittest.TestCase):
    def assert_no_admission(self,r):
        self.assertFalse(r['r1_gate_passed']);self.assertFalse(r['independence_verified']);self.assertIsNone(r['admitted_benchmark']);self.assertIsNone(r['benchmark']);self.assertEqual(len(r['annotation_audit']['slots']),12)
    def test_complete_source_bound_synthetic_chain(self):
        a=prepared();r=run(a,package(a));self.assert_no_admission(r);self.assertTrue(r['qa']['receipt_chain_consistent'],r['qa']);self.assertTrue(r['qa']['selected_coverage_passed'],r['qa']);self.assertTrue(r['qa']['structural_checks_passed']);self.assertIsNotNone(r['diagnostic_benchmark']);h=next(iter(a[2]));self.assertEqual(r['diagnostic_benchmark']['frames'][h]['sides'][0]['annotation_sha256'],a[3][h]['consensus'][0]);self.assertEqual(r['qa']['coverage'][h][0]['matches'],50)
    def test_one_side_below_threshold_no_rescue(self):
        a=prepared(n_right=49);r=run(a,package(a));self.assert_no_admission(r);self.assertTrue(r['qa']['receipt_chain_consistent']);self.assertFalse(r['qa']['selected_coverage_passed']);h=next(iter(a[2]));self.assertTrue(r['qa']['coverage'][h][0]['passed']);self.assertFalse(r['qa']['coverage'][h][1]['passed']);self.assertFalse(r['qa']['structural_checks_passed'])
    def test_missing_context_even_with_resealed_candidate(self):
        a=setup();p=package(a);ld,ad,qa,qh,rr,log=p;key=next(iter(log));del log[key];r=run(a,p);self.assert_no_admission(r);self.assertFalse(r['qa']['receipt_chain_consistent']);self.assertIsNotNone(r['diagnostic_benchmark'])
    def test_resealed_candidate_cannot_replace_qa_record(self):
        a=setup();p=package(a);p[2]['anchors']['a']='f'*64;r=run(a,p);self.assert_no_admission(r);self.assertEqual(r['qa']['reason'],'qa-journal-hash');self.assertFalse(r['qa']['receipt_chain_consistent'])
    def test_missing_qa_anchor(self):
        a=setup();p=list(package(a));p[3]=None;r=run(a,p);self.assert_no_admission(r);self.assertFalse(r['qa']['receipt_chain_consistent'])
    def test_consensus_changed_after_freeze(self):
        a=setup();p=package(a);h=next(iter(a[2]));a[4][h]['consensus'][0]['objects']=[];a[3][h]['consensus'][0]=am.digest(a[4][h]['consensus'][0]);p=list(p);p[1]=aa.annotation_plan_digest(p[0],a[3]);r=run(a,p);self.assert_no_admission(r);self.assertFalse(r['qa']['receipt_chain_consistent']);self.assertEqual(r['qa']['reason'],'qa-journal-scope')
    def test_invalid_layout_disposition_is_derived_not_fabricated(self):
        a=setup(True);l,ei,arts,ix,it=a;h=next(iter(arts));it[h]['paper_rects']=[[0,0,1,1],[0,0,1,1]];ix[h]['layout_sha256']=tiles.capture_layout_digest(h,ei[h],it[h]['paper_rects'])
        for role in ('a','b','consensus'):it[h][role]=[];ix[h][role]=[]
        h2,art,d,item,idx=bundle();l['sessions'][0]['shots'][0]['attempts'].append({'number':2,'sha256':h2,'status':'pass','reason':None});arts[h2]=art;ei[h2]=d;ix[h2]=idx;it[h2]=item
        ld=binding.plan_digest(l,ei);derived=derive_scope(l,ei,ld,arts,ix,it,ROSTER,CODEBOOK,synthetic=True);self.assertEqual(len(derived['scope']['contexts']),2);self.assertEqual(derived['disposition']['slots']['S1/O1'][0]['status'],'layout-unavailable');self.assertEqual(derived['disposition']['slots']['S1/O1'][0]['layout_failure'],'paper');r=run(a,package(a));self.assert_no_admission(r);self.assertTrue(r['qa']['receipt_chain_consistent']);self.assertFalse(r['qa']['structural_checks_passed']);self.assertIsNone(r['diagnostic_benchmark'])
    def test_wrong_ledger_never_creates_receipts(self):
        a=setup();p=list(package(a));p[0]='0'*64;r=run(a,p);self.assertFalse(r['qa']['receipt_chain_consistent']);self.assertEqual(r['annotation_audit']['slots'],{});self.assertIsNone(r['admitted_benchmark'])
    def test_incomplete_scope_cannot_pass_even_resealed(self):
        a=setup();ld,ad,qa,qh,rr,log=package(a);derived=derive_scope(a[0],a[1],ld,a[2],a[3],a[4],ROSTER,CODEBOOK,synthetic=True)
        scope=derived['scope'];docs=derived['documents'];missing=next(iter(docs));del scope['contexts'][missing];del docs[missing];del log[missing]
        # Even if the QA record had erroneously anchored the incomplete declared
        # inventory, the verifier derives the complete inventory from the ledger.
        rr,anchors=seal(scope,docs,log);qa['anchors']=anchors;r=run(a,(ld,ad,qa,am.digest(qa),rr,log));self.assert_no_admission(r);self.assertEqual(r['qa']['reason'],'scope-hash')
    def test_refused_layout_cannot_have_fabricated_masks(self):
        a=setup(True);l,ei,arts,ix,it=a;h=next(iter(arts));it[h]['paper_rects']=[[0,0,1,1],[0,0,1,1]];ix[h]['layout_sha256']=tiles.capture_layout_digest(h,ei[h],it[h]['paper_rects'])
        with self.assertRaisesRegex(ValueError,'unavailable-layout-invented-labels'):
            derive_scope(l,ei,binding.plan_digest(l,ei),arts,ix,it,ROSTER,CODEBOOK,synthetic=True)
    def test_undecodable_and_nofile_disposition(self):
        a=setup();l,ei,arts,ix,it=a;h=next(iter(arts));raw,ev=arts.pop(h);ei.pop(h);ix.pop(h);it.pop(h);bad=b'not an image';n=hashlib.sha256(bad).hexdigest();ei[n]=capture.evidence_digest(n,ev);arts[n]=(bad,ev);ix[n]=it[n]=None
        q=l['sessions'][0]['shots'][0];q['attempts']=[{'number':1,'sha256':n,'status':'fail','reason':'corrupt'},{'number':2,'sha256':None,'status':'fail','reason':'capture'}]
        derived=derive_scope(l,ei,binding.plan_digest(l,ei),arts,ix,it,ROSTER,CODEBOOK,synthetic=True);self.assertEqual(derived['scope']['contexts'],{});self.assertEqual([x['status'] for x in derived['disposition']['slots']['S1/O1']],['no-native-decode','declared-no-file']);self.assertEqual(len(derived['disposition']['slots']),12)

    def test_non_synthetic_route_is_structural_only(self):
        # Scripted labels exercise the mode contract, not physical evidence.
        from test_phase_receipts import fixture as phase_fixture
        from src import phase_receipts as pr
        scope,docs,log=phase_fixture();scope['synthetic']=False;rr,anchors=seal(scope,docs,log)
        x=pr._verify_chain(scope,docs,log,rr,anchors,synthetic=False)
        self.assertEqual(x['status'],'structurally-verified');self.assertFalse(x['reference_admitted']);self.assertFalse(x['independence_verified']);self.assertFalse(x['r1_gate_passed'])
        self.assertEqual(pr.verify_dry_run(scope,docs,log,rr,anchors)['status'],'refused')

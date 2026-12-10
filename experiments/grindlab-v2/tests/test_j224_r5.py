"""J224-R5-01: no irreversible A/B record before source-bound geometry."""
import copy
import tempfile
import unittest
from pathlib import Path

from src import (annotation_metrics as am, blind_exchange as bx, capture,
                 development_custody as dc, development_study as dev,
                 manual_label as ml, tiles)
from test_development_study import example, evaluate
from test_qa_integration import ROSTER, CODEBOOK


class EarlyGeometryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture=example()
        cls.scope,cls.maps,cls.exchange=cls.prepare(cls.fixture)

    @staticmethod
    def prepare(fixture):
        l,ei,ld,arts,layouts,_=fixture
        scope=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)['scope']
        exchange=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,am.digest(scope),synthetic=True)
        return scope,exchange['private'],exchange

    def setUp(self):
        td=tempfile.TemporaryDirectory();self.addCleanup(td.cleanup)
        self.root=Path(td.name)/'qa'
        self.pin=dc.initialize(self.root,self.scope,am.digest(self.scope),self.maps,{r:am.digest(m) for r,m in self.maps.items()})
        self.c=dc.Custody(self.root,self.pin,acquisition=self.fixture[:5])

    def sub(self,role='a',consensus=False):
        m=self.maps[role];it=self.fixture[-1];docs={}
        for alias,row in m['mapping'].items():
            c=self.scope['contexts'][row['context_id']];doc=it[c['source_sha256']]['consensus' if consensus else role][c['side']]
            docs[alias]={'crop_sha256':row['crop_sha256'],'exhaustive':True,'objects':copy.deepcopy(doc['objects']),'ignore_runs':copy.deepcopy(doc['ignore_runs'])}
        return {'version':'blind-submission-v1','manifest_sha256':m['manifest_sha256'],'annotations':docs}

    def edited(self,role,cls,points):
        sub=self.sub(role);alias=next(iter(sub['annotations']));draft=copy.deepcopy(sub);draft['version']='blind-draft-v1'
        draft['annotations'][alias]['objects'].pop(0)
        e=ml.Editor(self.exchange['readers'][role],sub['manifest_sha256'],draft=draft)
        obj=e.add_polygon(alias,cls,points);e.complete(alias)
        return e.export(),alias,obj

    def test_subfloor_editor_refused_before_a_commit_and_corrected_retry(self):
        b_pin=self.c.commit_reader('b',self.sub('b'));b_path=self.root/'reader-b.json';before=b_path.read_bytes()
        bad,alias,obj=self.edited('a','isolated',[(60,70),(61,70),(61,71),(60,71)])
        with self.assertRaisesRegex(ValueError,rf'{alias}.*{obj}.*below-native-width'):
            self.c.commit_reader('a',bad)
        self.assertFalse((self.root/'reader-a.json').exists())
        self.assertEqual(before,b_path.read_bytes())
        with self.assertRaises((ValueError,FileNotFoundError)):self.c.reveal({'a':'f'*64,'b':b_pin})
        self.assertFalse((self.root/'reveal.json').exists())
        a_pin=self.c.commit_reader('a',self.sub('a'))
        _,rh=self.c.reveal({'a':a_pin,'b':b_pin});con=self.sub('a',True)
        log={alias:[{'members':{r:[o['id']] for r in ('a','b','consensus')},'reviewer_id':ROSTER['consensus'],'kind':'unchanged','reason':'synthetic known outline'} for o in row['objects']] for alias,row in con['annotations'].items()}
        final=self.c.finalize(rh,con,log);p=self.c.candidate(final);qa,qh=self.c.qa_record(final)
        r=evaluate(self.fixture,(p['documents'],p['decisions'],p['receipts'],qa,qh))
        self.assertTrue(r['receipt_chain_consistent'],r['reason']);self.assertTrue(r['coverage']);self.assertFalse(r['r1_gate_passed']);self.assertIsNone(r['admitted_benchmark'])
        self.assertEqual(before,b_path.read_bytes())

    def test_guard_and_centroid_are_not_just_crop_bounds(self):
        l,ei,ld,arts,layouts,it=copy.deepcopy(self.fixture);h=next(iter(arts));raw,ev=arts[h]
        # Valid mild shear makes the axis-aligned crop extend outside the guard.
        ev['anchors_px'][2][0]+=12;ev['anchors_px'][3][0]+=12
        ei[h]=capture.evidence_digest(h,ev);layouts[h]['layout_sha256']=tiles.capture_layout_digest(h,ei[h],layouts[h]['paper_rects']);ld=dev.plan_digest(l,ei)
        fixture=(l,ei,ld,arts,layouts,it);scope,maps,exchange=self.prepare(fixture)
        root=self.root.parent/'guard';pin=dc.initialize(root,scope,am.digest(scope),maps,{r:am.digest(m) for r,m in maps.items()});c=dc.Custody(root,pin,acquisition=fixture[:5])
        for role,points,reason in [('a',[(1,600),(20,600),(20,619),(1,619)],'guard-boundary'),('b',[(15,100),(24,100),(24,119),(15,119)],'centroid-outside')]:
            e=ml.Editor(exchange['readers'][role],maps[role]['manifest_sha256']);alias=next(a for a,r in maps[role]['mapping'].items() if scope['contexts'][r['context_id']]['side']==0)
            obj=e.add_polygon(alias,'isolated',points)
            for a in e.rows:e.complete(a)
            with self.subTest(role=role),self.assertRaisesRegex(ValueError,rf'{alias}.*{obj}.*{reason}'):c.commit_reader(role,e.export())
            self.assertFalse((root/f'reader-{role}.json').exists())

    def test_excluded_class_is_not_measured(self):
        sub,alias,obj=self.edited('a','below-floor',[(60,70),(61,70),(61,71),(60,71)])
        pin=self.c.commit_reader('a',sub);row=ml.read_json(self.root/'reader-a.json')
        self.assertEqual(pin,am.digest(row));cid=self.maps['a']['mapping'][alias]['context_id']
        self.assertEqual(next(o for o in row['documents'][cid]['objects'] if o['id']==obj)['class'],'below-floor')

    def test_ecd_floor_and_valid_native_eight_pixel_square(self):
        # Diamond: native caliper >=8 px but projected area below ECD floor.
        bad,alias,obj=self.edited('a','isolated',[(60,70),(65,65),(70,70),(65,75)])
        with self.assertRaisesRegex(dc.ReaderGeometryError,rf'{alias}.*{obj}.*below-ecd'):
            self.c.commit_reader('a',bad)
        self.assertFalse((self.root/'reader-a.json').exists())
        good,alias,obj=self.edited('a','isolated',[(60,70),(67,70),(67,77),(60,77)])
        self.assertEqual(self.c.commit_reader('a',good),am.digest(ml.read_json(self.root/'reader-a.json')))

    def test_no_geometry_bypass_on_reopened_store(self):
        c=dc.Custody(self.root,self.pin)
        with self.assertRaisesRegex(ValueError,'verified-acquisition-required'):
            c.commit_reader('a',self.sub('a'))
        self.assertFalse((self.root/'reader-a.json').exists())

    def test_changed_source_and_evidence_fail_before_commit(self):
        for mode in ('source','evidence'):
            l,ei,ld,arts,layouts=copy.deepcopy(self.fixture[:5]);h=next(iter(arts));raw,ev=arts[h]
            if mode=='source':arts[h]=(raw+b'changed',ev)
            else:ev['sides'][0]['coverage']=.19
            c=dc.Custody(self.root,self.pin,acquisition=(l,ei,ld,arts,layouts))
            with self.subTest(mode=mode),self.assertRaisesRegex(ValueError,'ledger-integrity'):
                c.commit_reader('a',self.sub('a'))
            self.assertFalse((self.root/'reader-a.json').exists())

    def test_resealed_layout_cannot_replace_frozen_task(self):
        l,ei,ld,arts,layouts=copy.deepcopy(self.fixture[:5]);h=next(iter(arts));layout=layouts[h]
        # Different but valid reference-paper rectangle; new digest alone is
        # insufficient because the expected QA scope has already been frozen.
        layout['paper_rects'][0]=[x+1 if i%2==0 else x for i,x in enumerate(layout['paper_rects'][0])]
        layout['layout_sha256']=tiles.capture_layout_digest(h,ei[h],layout['paper_rects'])
        c=dc.Custody(self.root,self.pin,acquisition=(l,ei,ld,arts,layouts))
        with self.assertRaisesRegex(ValueError,'acquisition-scope-hash'):
            c.commit_reader('a',self.sub('a'))
        self.assertFalse((self.root/'reader-a.json').exists())

import copy
import tempfile
import unittest
from pathlib import Path
from src import annotation_metrics as am, blind_exchange as bx, development_study as dev, manual_label as ml
from src import development_custody as dc
from test_development_study import example, package, evaluate
from test_qa_integration import ROSTER, CODEBOOK


class CustodyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture=example(); l,ei,ld,arts,layouts,it=cls.fixture
        cls.scope=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)['scope']
        cls.scope_hash=am.digest(cls.scope)
        cls.exchange=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,cls.scope_hash,synthetic=True)
        cls.maps=cls.exchange['private']; cls.map_hashes={r:am.digest(m) for r,m in cls.maps.items()}

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)/'qa'
        self.anchor=dc.initialize(self.root,self.scope,self.scope_hash,self.maps,self.map_hashes)
        self.c=dc.Custody(self.root,self.anchor,acquisition=self.fixture[:5])

    def sub(self,role='a',consensus=False):
        m=self.maps[role];it=self.fixture[-1];docs={}
        for alias,row in m['mapping'].items():
            c=self.scope['contexts'][row['context_id']];doc=it[c['source_sha256']]['consensus' if consensus else role][c['side']]
            docs[alias]={'crop_sha256':row['crop_sha256'],'exhaustive':True,'objects':copy.deepcopy(doc['objects']),'ignore_runs':copy.deepcopy(doc['ignore_runs'])}
        return {'version':'blind-submission-v1','manifest_sha256':m['manifest_sha256'],'annotations':docs}

    def prior(self):
        return {r:self.c.commit_reader(r,self.sub(r)) for r in ('a','b')}

    def decisions(self):
        return {alias:[{'members':{role:[obj['id']] for role in ('a','b','consensus')},'reviewer_id':ROSTER['consensus'],'kind':'unchanged','reason':'synthetic known identical outline'} for obj in row['objects']] for alias,row in self.sub('a',True)['annotations'].items()}

    def final(self):
        pins=self.prior(); packet,reveal_hash=self.c.reveal(pins)
        return self.c.finalize(reveal_hash,self.sub('a',True),self.decisions())

    def test_roundtrip_reopen_and_report(self):
        pins=self.prior();self.c=dc.Custody(self.root,self.anchor)
        packet,reveal=self.c.reveal(pins)
        self.assertEqual(set(packet),{'version','manifest_sha256','annotations'})
        self.assertEqual(set(packet['annotations']),set(self.maps['a']['mapping']))
        for a,p in packet['annotations'].items():
            self.assertEqual(set(p),{'a','b'})
            for row in p.values():self.assertEqual(set(row),{'crop_sha256','exhaustive','objects','ignore_runs'})
        self.c=dc.Custody(self.root,self.anchor)
        final=self.c.finalize(reveal,self.sub('a',True),self.decisions());candidate=self.c.candidate(final);qa,qh=self.c.qa_record(final)
        expected=package(self.fixture)
        self.assertEqual(candidate['documents'],expected[0]);self.assertEqual(candidate['decisions'],expected[1]);self.assertEqual(candidate['receipts'],expected[2]);self.assertEqual(qa,expected[3]);self.assertEqual(qh,expected[4])
        report=evaluate(self.fixture,(candidate['documents'],candidate['decisions'],candidate['receipts'],qa,qh))
        self.assertTrue(report['receipt_chain_consistent'],report['reason']);self.assertFalse(report['r1_gate_passed']);self.assertFalse(report['independence_verified']);self.assertIsNone(report['admitted_benchmark'])
        self.assertEqual([v['status'] for v in report['side_reports'][:2]],['coverage-pass']*2)

    def test_no_reveal_or_finalize_before_both_commits(self):
        a=self.c.commit_reader('a',self.sub());
        with self.assertRaises((ValueError,FileNotFoundError)):self.c.reveal({'a':a,'b':'f'*64})
        with self.assertRaises((ValueError,FileNotFoundError)):self.c.finalize('f'*64,self.sub('a',True),self.decisions())
        with self.assertRaises((ValueError,FileNotFoundError)):self.c.candidate('f'*64)
        self.assertFalse((self.root/'reveal.json').exists())

    def test_no_overwrites(self):
        pins=self.prior();raw=(self.root/'reader-a.json').read_bytes()
        with self.assertRaises(FileExistsError):self.c.commit_reader('a',self.sub())
        self.assertEqual((self.root/'reader-a.json').read_bytes(),raw)
        _,rh=self.c.reveal(pins)
        with self.assertRaises(FileExistsError):self.c.reveal(pins)
        final=self.c.finalize(rh,self.sub('a',True),self.decisions())
        with self.assertRaises(FileExistsError):self.c.finalize(rh,self.sub('a',True),self.decisions())
        self.assertTrue(self.c.candidate(final)['documents'])

    def test_wrong_anchor_and_cross_role_refused(self):
        with self.assertRaises(ValueError):dc.Custody(self.root,'f'*64)
        with self.assertRaises(ValueError):self.c.commit_reader('a',self.sub('b'))
        s=self.sub();s['annotations'].pop(next(iter(s['annotations'])))
        with self.assertRaises(ValueError):self.c.commit_reader('a',s)
        self.assertFalse((self.root/'reader-a.json').exists())

    def test_reader_resealed_after_commit_refused(self):
        pins=self.prior();path=self.root/'reader-a.json';doc=ml.read_json(path)
        cid=next(iter(doc['documents']));doc['documents'][cid]['objects'].pop();doc['receipt']['documents'][cid]=am.digest(doc['documents'][cid]);path.unlink();ml.save_new(path,doc)
        with self.assertRaisesRegex(ValueError,'reader-record-hash'):self.c.reveal(pins)
        self.assertFalse((self.root/'reveal.json').exists())

    def test_reveal_tamper_and_missing_decision(self):
        _,rh=self.c.reveal(self.prior());log=self.decisions();next(iter(log.values())).pop()
        with self.assertRaisesRegex(ValueError,'incomplete-decisions'):self.c.finalize(rh,self.sub('a',True),log)
        self.assertFalse((self.root/'final.json').exists())
        path=self.root/'reveal.json';d=ml.read_json(path);d['packet']['version']='changed';path.unlink();ml.save_new(path,d)
        with self.assertRaisesRegex(ValueError,'reveal-hash'):self.c.finalize(rh,self.sub('a',True),self.decisions())

    def test_final_pinned_separately_and_mutation_refused(self):
        final=self.final();self.assertNotIn('qa_record',self.c.candidate(final))
        p=self.root/'final.json';d=ml.read_json(p);d['decisions'][next(iter(d['decisions']))][0]['reason']='changed';p.unlink();ml.save_new(p,d)
        with self.assertRaisesRegex(ValueError,'final-hash'):self.c.candidate(final)
        with self.assertRaisesRegex(ValueError,'final-hash'):self.c.qa_record(final)

    def test_mapping_pins_required_and_role_mismatch(self):
        bad=copy.deepcopy(self.maps);bad['a']=bad['b']
        with self.assertRaises(ValueError):dc.initialize(Path(self.temp.name)/'bad',self.scope,self.scope_hash,bad,self.map_hashes)
        with self.assertRaises(ValueError):dc.initialize(Path(self.temp.name)/'bad2',self.scope,'f'*64,self.maps,self.map_hashes)

    def test_unrelated_consensus_package_refused(self):
        _,rh=self.c.reveal(self.prior())
        with self.assertRaises(ValueError):self.c.finalize(rh,self.sub('b',True),self.decisions())
        self.assertFalse((self.root/'final.json').exists())

    def test_pinned_cross_reader_crop_and_alias_consistency(self):
        for mode in ('crop','alias'):
            maps=copy.deepcopy(self.maps);b=maps['b']['mapping'];k=next(iter(b))
            if mode=='crop':b[k]['crop_sha256']='f'*64
            else:b[next(iter(maps['a']['mapping']))]=b.pop(k)
            with self.subTest(mode=mode),self.assertRaises(ValueError):
                dc.initialize(Path(self.temp.name)/mode,self.scope,self.scope_hash,maps,{r:am.digest(m) for r,m in maps.items()})

    def test_task_pin_preserves_original_scope_on_reopen(self):
        p=self.root/'task.json';d=ml.read_json(p);d['scope']['codebook_sha256']='f'*64;p.unlink();ml.save_new(p,d)
        with self.assertRaisesRegex(ValueError,'task-hash'):dc.Custody(self.root,self.anchor)
        with self.assertRaisesRegex(ValueError,'task-hash'):self.c.commit_reader('a',self.sub())


class SixFrameCustodyTests(unittest.TestCase):
    def test_six_frame_development_rehearsal(self):
        import hashlib,io
        from PIL import Image
        from src import capture,tiles
        l,ei,ld,arts,layouts,it=example();original=next(iter(arts));raw,ev=arts[original]
        for k,q in enumerate([q for s in l['sessions'] for q in s['shots']][1:],1):
            with Image.open(io.BytesIO(raw)) as im:
                im.putpixel((0,0),(k,0,0));buf=io.BytesIO();im.save(buf,format='PNG');data=buf.getvalue()
            h=hashlib.sha256(data).hexdigest();e=capture.evidence_digest(h,ev)
            item=copy.deepcopy(it[original]);layout=tiles.capture_layout_digest(h,e,item['paper_rects'])
            for role in ('a','b','consensus'):
                for doc in item[role]:doc['context'].update(source_sha256=h,evidence_sha256=e,layout_sha256=layout)
            arts[h]=(data,ev);ei[h]=e;it[h]=item;layouts[h]={'layout_sha256':layout,'paper_rects':item['paper_rects']}
            q.update(attempts=[{'number':1,'sha256':h,'status':'pass','reason':None}],not_run=None)
        l['stop_reason']=None;ld=dev.plan_digest(l,ei);fixture=(l,ei,ld,arts,layouts,it)
        scope=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)['scope'];sh=am.digest(scope)
        exchange=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,sh,synthetic=True)
        maps=exchange['private']; mh={r:am.digest(m) for r,m in maps.items()}
        def sub(role,consensus=False):
            m=maps[role];docs={}
            for alias,row in m['mapping'].items():
                c=scope['contexts'][row['context_id']];doc=it[c['source_sha256']]['consensus' if consensus else role][c['side']]
                docs[alias]={'crop_sha256':row['crop_sha256'],'exhaustive':True,'objects':copy.deepcopy(doc['objects']),'ignore_runs':copy.deepcopy(doc['ignore_runs'])}
            return {'version':'blind-submission-v1','manifest_sha256':m['manifest_sha256'],'annotations':docs}
        with tempfile.TemporaryDirectory() as td:
            root=Path(td)/'qa';pin=dc.initialize(root,scope,sh,maps,mh);c=dc.Custody(root,pin,acquisition=fixture[:5])
            pins={r:c.commit_reader(r,sub(r)) for r in ('a','b')}
            packet,rh=c.reveal(pins);self.assertEqual(len(packet['annotations']),12)
            con=sub('a',True);log={alias:[{'members':{role:[obj['id']] for role in ('a','b','consensus')},'reviewer_id':ROSTER['consensus'],'kind':'unchanged','reason':'synthetic known identical outline'} for obj in row['objects']] for alias,row in con['annotations'].items()}
            pin=c.finalize(rh,con,log);candidate=c.candidate(pin);qa,qh=c.qa_record(pin)
            report=evaluate(fixture,(candidate['documents'],candidate['decisions'],candidate['receipts'],qa,qh))
        self.assertTrue(report['all_planned_frames_covered'],report['reason']);self.assertTrue(report['receipt_chain_consistent']);self.assertEqual(len(report['coverage']),6);self.assertEqual(len(report['side_reports']),12)
        self.assertEqual({k:v['coverage-pass'] for k,v in report['by_fraction'].items()},{'F':6,'M':3,'C':3})
        self.assertFalse(report['r1_gate_passed']);self.assertFalse(report['independence_verified']);self.assertFalse(report['reference_admitted']);self.assertIsNone(report['admitted_benchmark'])

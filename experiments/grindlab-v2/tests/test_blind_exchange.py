import copy
import hashlib
import io
import unittest
from unittest.mock import patch
from PIL import Image, ImageOps
from src import annotation_metrics as am, blind_exchange as bx, development_study as dev
from test_development_study import example, package, evaluate
from test_qa_integration import ROSTER, CODEBOOK


class BlindExchangeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture=example(); l,ei,ld,arts,layouts,it=cls.fixture
        cls.scope=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True)['scope']
        cls.scope_hash=am.digest(cls.scope)
        cls.exchange=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,cls.scope_hash,synthetic=True)

    def submission(self,role='a'):
        m=self.exchange['private'][role];p=self.exchange['readers'][role]['manifest'];it=self.fixture[-1]
        docs={}
        for alias,row in m['mapping'].items():
            c=self.scope['contexts'][row['context_id']];doc=it[c['source_sha256']][role][c['side']]
            docs[alias]={'crop_sha256':row['crop_sha256'],'exhaustive':True,'objects':copy.deepcopy(doc['objects']),'ignore_runs':copy.deepcopy(doc['ignore_runs'])}
        return {'version':'blind-submission-v1','manifest_sha256':am.digest(p),'annotations':docs}

    def bind(self,submission,role='a',mapping=None):
        m=self.exchange['private'][role];return bx.bind_submission(self.scope,self.scope_hash,mapping if mapping is not None else m,am.digest(m),submission)

    def test_exact_native_rgb_and_no_metadata(self):
        for role,public in self.exchange['readers'].items():
            m=self.exchange['private'][role]
            self.assertTrue(bx.verify_package(public, m['manifest_sha256']))
            for row in public['manifest']['items']:
                alias=row['alias'];private=m['mapping'][alias];ctx=self.scope['contexts'][private['context_id']]
                raw,_=self.fixture[3][ctx['source_sha256']]
                with Image.open(io.BytesIO(raw)) as src, Image.open(io.BytesIO(public['images'][alias])) as out:
                    with ImageOps.exif_transpose(src) as ori:
                        self.assertEqual(out.tobytes(),ori.convert('RGB').crop(tuple(ctx['box'])).tobytes())
                    self.assertEqual(out.mode,'RGB');self.assertEqual(out.info,{});self.assertEqual(len(out.getexif()),0)

    def test_role_specific_opaque_aliases_and_manifest(self):
        a,b=[self.exchange['readers'][role] for role in ('a','b')]
        self.assertEqual(len(a['images']),2);self.assertFalse(set(a['images'])&set(b['images']))
        for public in (a,b):
            self.assertEqual(set(public),{'manifest','images'})
            self.assertEqual(set(public['manifest']),{'version','codebook_sha256','items'})
            for row in public['manifest']['items']:
                self.assertEqual(set(row),{'alias','crop_sha256','size','calibration'})
                self.assertRegex(row['alias'],r'^[a-f0-9]{32}$')
                self.assertEqual(set(row['calibration']),{'kind','crop_corners_zone_mm','zone_size_mm','optically_eligible'})
                self.assertEqual(row['calibration']['zone_size_mm'],[25,25])
                self.assertTrue(row['calibration']['optically_eligible'])
                self.assertNotIn(row['alias'],self.scope['contexts'])

    def test_wrong_expected_scope_refused(self):
        l,ei,ld,arts,layouts,_=self.fixture
        with self.assertRaises(ValueError):bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,'f'*64,synthetic=True)

    def test_public_package_tampering_refused(self):
        p=copy.deepcopy(self.exchange['readers']['a']);h=am.digest(p['manifest']);alias=next(iter(p['images']))
        p['images'][alias]+=b'x';self.assertFalse(bx.verify_package(p,h))
        p=copy.deepcopy(self.exchange['readers']['a']);p['manifest']['items'].reverse();self.assertFalse(bx.verify_package(p,h))
        p=copy.deepcopy(self.exchange['readers']['a']);del p['images'][alias];self.assertFalse(bx.verify_package(p,h))

    def test_binding_roundtrip_preserves_native_masks(self):
        for role in ('a','b'):
            docs=self.bind(self.submission(role),role)
            for cid,doc in docs.items():
                ctx=self.scope['contexts'][cid];self.assertEqual(doc,self.fixture[-1][ctx['source_sha256']][role][ctx['side']])

    def test_cross_role_missing_extra_and_wrong_crop(self):
        with self.assertRaises(ValueError):self.bind(self.submission('b'))
        for mode in ('missing','extra','crop','injected-context','invalid-mask'):
            s=self.submission();alias=next(iter(s['annotations']));r=s['annotations'][alias]
            if mode=='missing':del s['annotations'][alias]
            elif mode=='extra':s['annotations']['f'*32]=r
            elif mode=='crop':r['crop_sha256']='f'*64
            elif mode=='injected-context':r['context']={}
            else:r['objects'][0]['runs']=[[0,0]]
            with self.subTest(mode=mode),self.assertRaises(ValueError):self.bind(s)

    def test_mapping_cannot_be_resealed_by_reader(self):
        m=copy.deepcopy(self.exchange['private']['a']);v=list(m['mapping'].values());v[0]['context_id']=v[1]['context_id']
        with self.assertRaises(ValueError):self.bind(self.submission(),mapping=m)

    def test_complete_existing_development_chain(self):
        p=list(package(self.fixture));docs=p[0]
        for role in ('a','b'):
            for cid,doc in self.bind(self.submission(role),role).items():docs[cid][role]=doc
        r=evaluate(self.fixture,p)
        self.assertTrue(r['receipt_chain_consistent'],r['reason']);self.assertFalse(r['r1_gate_passed']);self.assertIsNone(r['admitted_benchmark'])

    def test_no_candidate_or_annotation_during_export(self):
        l,ei,ld,arts,layouts,_=self.fixture
        with patch('src.b0.propose',side_effect=AssertionError('candidate')),patch('src.annotation_metrics._read',side_effect=AssertionError('labels')):
            p=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,self.scope_hash,synthetic=True)
        self.assertEqual(len(p['readers']['a']['images']),2)

    def test_refused_capture_keeps_crops_without_eligibility(self):
        from src import capture, tiles
        from test_capture import fixture
        l,ei,ld,arts,layouts,_=example();raw,ev=fixture(blur=True,orientation=6)
        h=hashlib.sha256(raw).hexdigest();e=capture.evidence_digest(h,ev)
        rects=next(iter(layouts.values()))['paper_rects']
        arts[h]=(raw,ev);ei[h]=e;layouts[h]={'layout_sha256':tiles.capture_layout_digest(h,e,rects),'paper_rects':rects}
        q=l['sessions'][0]['shots'][0];q['attempts'][0]['number']=2;q['attempts'].insert(0,{'number':1,'sha256':h,'status':'fail','reason':'focus'})
        ld=dev.plan_digest(l,ei);p=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True);s=p['scope']
        exchange=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,am.digest(s),synthetic=True)
        for role,public in exchange['readers'].items():
            self.assertEqual(len(public['images']),4)
            self.assertEqual(sum(not x['calibration']['optically_eligible'] for x in public['manifest']['items']),2)
            for row in public['manifest']['items']:
                ctx=s['contexts'][exchange['private'][role]['mapping'][row['alias']]['context_id']]
                if ctx['source_sha256']!=h:continue
                with Image.open(io.BytesIO(raw)) as im, ImageOps.exif_transpose(im) as oriented, Image.open(io.BytesIO(public['images'][row['alias']])) as png:
                    self.assertEqual(oriented.convert('RGB').crop(tuple(ctx['box'])).tobytes(),png.tobytes());self.assertEqual(png.info,{})

    def test_invalid_refused_layout_no_fabricated_crop(self):
        from src import capture, tiles
        from test_capture import fixture
        l,ei,ld,arts,layouts,_=example();raw,ev=fixture(blur=True);h=hashlib.sha256(raw).hexdigest();e=capture.evidence_digest(h,ev)
        rects=[[0,0,1,1],[0,0,1,1]];arts[h]=(raw,ev);ei[h]=e;layouts[h]={'layout_sha256':tiles.capture_layout_digest(h,e,rects),'paper_rects':rects}
        q=l['sessions'][0]['shots'][0];q['attempts'][0]['number']=2;q['attempts'].insert(0,{'number':1,'sha256':h,'status':'fail','reason':'focus'})
        ld=dev.plan_digest(l,ei);p=dev.prelabel(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,synthetic=True);s=p['scope']
        self.assertEqual(p['disposition']['slots']['DEV-test-D1/FM'][0]['status'],'layout-unavailable')
        ex=bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,am.digest(s),synthetic=True)
        for role,m in ex['private'].items():
            self.assertEqual(len(m['mapping']),2);self.assertTrue(all(s['contexts'][r['context_id']]['source_sha256']!=h for r in m['mapping'].values()))

    def test_export_resource_and_alias_collision_fail_closed(self):
        l,ei,ld,arts,layouts,_=self.fixture
        with patch('src.blind_exchange.MAX_EXCHANGE_BYTES',1),self.assertRaisesRegex(ValueError,'crop-exchange-resource'):
            bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,self.scope_hash,synthetic=True)
        with patch('src.blind_exchange.secrets.token_hex',return_value='0'*32),self.assertRaisesRegex(ValueError,'alias-collision'):
            bx.prepare_development(l,ei,ld,arts,layouts,ROSTER,CODEBOOK,self.scope_hash,synthetic=True)

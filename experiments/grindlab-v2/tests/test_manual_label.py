import copy
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from PIL import Image
from src import annotation_metrics as am, manual_label as ml


def package():
    buf=io.BytesIO();Image.new('RGB',(32,24),(230,220,210)).save(buf,format='PNG');raw=buf.getvalue()
    items=[{'alias':a*32,'size':[32,24],'crop_sha256':hashlib.sha256(raw).hexdigest(),
            'calibration':{'kind':'nominal-local-projective-not-physical-uncertainty','crop_corners_zone_mm':[[0,0],[1,0],[1,1],[0,1]],'zone_size_mm':[25,25],'optically_eligible':True}} for a in ('a','b')]
    return {'manifest':{'version':'blind-crops-v1','codebook_sha256':'c'*64,'items':items},'images':{r['alias']:raw for r in items}}


class EditorTests(unittest.TestCase):
    def setUp(self):
        self.p=package();self.h=am.digest(self.p['manifest']);self.e=ml.Editor(self.p,self.h);self.a='a'*32;self.b='b'*32
    def add(self,alias=None,cls='isolated'):
        return self.e.add_polygon(alias or self.a,cls,[(3,4),(5,4),(5,6),(3,6)])
    def test_native_polygon_and_zoom(self):
        self.assertEqual(ml.native_point(19.9,24,4,32,24),(4,6));self.assertIsNone(ml.native_point(128,0,4,32,24))
        self.assertEqual(self.add(), 'p1');self.assertEqual(self.e.annotation(self.a)['objects'][0]['runs'],[[131,3],[163,3],[195,3]])
    def test_explicit_completion_and_edit_invalidates(self):
        self.add();self.e.complete(self.a);self.e.complete(self.b)
        self.assertTrue(self.e.export()['annotations'][self.b]['exhaustive'])
        self.e.remove_last(self.a)
        with self.assertRaises(ValueError):self.e.export()
    def test_overlap_atomic_and_clear_boundary(self):
        self.add();before=self.e.draft()
        for cls,points in [('ambiguous',[(4,4),(7,4),(7,7)]),('isolated',[(0,1),(3,1),(3,3)])]:
            with self.assertRaises(ValueError):self.e.add_polygon(self.a,cls,points)
            self.assertEqual(before,self.e.draft())
    def test_ignore_and_excluded_classes(self):
        self.add(cls='below-floor');self.e.add_polygon(self.a,'unclassified-ignore',[(10,10),(12,10),(12,12)])
        self.assertEqual(self.e.annotation(self.a)['objects'][0]['class'],'below-floor')
        self.assertTrue(self.e.annotation(self.a)['ignore_runs']);self.e.clear_ignore(self.a);self.assertEqual(self.e.annotation(self.a)['ignore_runs'],[])
    def test_wrong_hash_and_bad_png(self):
        with self.assertRaises(ValueError):ml.Editor(self.p,'f'*64)
        p=copy.deepcopy(self.p);p['manifest']['items'][0]['size']=[31,24]
        with self.assertRaises(ValueError):ml.Editor(p,am.digest(p['manifest']))
    def test_invalid_polygon(self):
        for pts in ([(1,1),(2,2),(3,3)],[(1,1),(2,1),(32,4)],[(1.5,1),(3,1),(3,4)]):
            with self.subTest(pts=pts),self.assertRaises(ValueError):self.e.add_polygon(self.a,'isolated',pts)
    def test_draft_restore_and_wrong_task(self):
        self.add();self.e.complete(self.a);draft=self.e.draft();other=ml.Editor(self.p,self.h,draft=draft)
        self.assertEqual(other.draft(),draft);other.complete(self.b);self.assertEqual(other.export()['manifest_sha256'],self.h)
        draft['manifest_sha256']='f'*64
        with self.assertRaises(ValueError):ml.Editor(self.p,self.h,draft=draft)
    def test_no_mutation_and_copy(self):
        before=copy.deepcopy(self.p);self.add();a=self.e.annotation(self.a);a['objects'].clear();self.assertEqual(len(self.e.annotation(self.a)['objects']),1);self.assertEqual(self.p,before)
    def test_disk_roundtrip_no_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d);(path/'manifest.json').write_text(json.dumps(self.p['manifest']))
            for k,v in self.p['images'].items():(path/(k+'.png')).write_bytes(v)
            self.assertEqual(ml.load_package(path,self.h),self.p)
            dest=path/'draft.json';ml.save_new(dest,self.e.draft());self.assertEqual(ml.read_json(dest),self.e.draft())
            with self.assertRaises(FileExistsError):ml.save_new(dest,{'other':True})
            self.assertEqual(ml.read_json(dest),self.e.draft())
    def test_public_package_delivery_exclusive(self):
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)/'reader-a'
            with self.assertRaises(ValueError):ml.write_public_package(folder,self.p,'f'*64)
            self.assertFalse(folder.exists())
            ml.write_public_package(folder,self.p,self.h)
            self.assertEqual(ml.load_package(folder,self.h),self.p)
            with self.assertRaises(FileExistsError):ml.write_public_package(folder,self.p,self.h)
            self.assertEqual(ml.load_package(folder,self.h),self.p)
    def test_private_data_refused_at_delivery(self):
        p=copy.deepcopy(self.p);p['private']={'role':'a'}
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)/'reader-a'
            with self.assertRaises(ValueError):ml.write_public_package(folder,p,self.h)
            self.assertFalse(folder.exists())
    def test_duplicate_json_keys(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'x.json';p.write_text('{"a":1,"a":2}')
            with self.assertRaises(ValueError):ml.read_json(p)
    def test_binding_roundtrip_with_existing_exchange(self):
        from test_blind_exchange import BlindExchangeTests
        from src import blind_exchange as bx
        BlindExchangeTests.setUpClass();fixture=BlindExchangeTests
        p=fixture.exchange['readers']['a'];m=fixture.exchange['private']['a'];e=ml.Editor(p,m['manifest_sha256'])
        for item in p['manifest']['items']:
            e.add_polygon(item['alias'],'ambiguous',[(3,3),(5,3),(5,5),(3,5)]);e.complete(item['alias'])
        result=bx.bind_submission(fixture.scope,fixture.scope_hash,m,am.digest(m),e.export())
        self.assertEqual(set(result),set(fixture.scope['contexts']))
        self.assertTrue(all(d['objects'][0]['class']=='ambiguous' for d in result.values()))

import copy, hashlib, io, unittest
from unittest.mock import patch
from PIL import Image, ImageDraw
from src.tiles import stitch, capture_layout_digest, run_capture, rectangles
from src.capture import evidence_digest
from src.metrics import score_instances
from test_capture import fixture


def paper(): return Image.new('RGB',(16,16),(220,220,220))
def scene(w=900,h=64): return Image.new('RGB',(w,h),(220,220,220))
def draw(im,box,color=(80,60,40)): ImageDraw.Draw(im).rectangle(box,fill=color)
def pixels(w,x,y,a,b): return {j*w+i for j in range(y,b) for i in range(x,a)}

class TileTests(unittest.TestCase):
    def test_fixed_native_tiles_cover_end_without_resampling(self):
        self.assertEqual(rectangles(900,64),[(0,0,768,64),(640,0,900,64)])
        self.assertEqual(rectangles(768,768),[(0,0,768,768)])
        self.assertEqual(rectangles(769,769),[(0,0,768,768),(640,0,769,768),(0,640,768,769),(640,640,769,769)])
    def test_duplicate_complete_object_counted_once(self):
        im=scene();draw(im,(680,20,691,31));r=stitch(im,paper())
        self.assertEqual(r['status'],'ok');self.assertEqual(len(r['candidates']),1)
        self.assertEqual(set(r['candidates'][0]['pixels']),pixels(900,680,20,692,32))
        self.assertEqual(r['candidates'][0]['tile_ids'],[0,1]);self.assertEqual(r['definite_foreground_pixels'],144)
        self.assertEqual(r['pixel_index_space'],'region-native')
    def test_four_overlapping_views_have_one_identity(self):
        im=scene(800,800);draw(im,(680,680,691,691));r=stitch(im,paper())
        self.assertEqual(len(r['tiles']),4);self.assertEqual(len(r['candidates']),1)
        self.assertEqual(r['candidates'][0]['tile_ids'],[0,1,2,3]);self.assertEqual(r['definite_foreground_pixels'],144)
        self.assertEqual(set(r['candidates'][0]['pixels']),pixels(800,680,680,692,692))
    def test_partial_border_view_not_extra_object(self):
        im=scene();draw(im,(634,20,649,31));r=stitch(im,paper())
        self.assertEqual(len(r['candidates']),1);self.assertEqual(r['candidates'][0]['tile_ids'],[0]);self.assertEqual(r['excluded'],[])
    def test_other_side_complete_view(self):
        im=scene();draw(im,(760,20,779,31));r=stitch(im,paper())
        self.assertEqual(len(r['candidates']),1);self.assertEqual(r['candidates'][0]['tile_ids'],[1])
    def test_never_make_instance_from_two_partial_views(self):
        im=scene();draw(im,(630,20,780,29));r=stitch(im,paper())
        self.assertEqual(r['status'],'no-candidates');self.assertEqual(len(r['excluded']),1)
        self.assertEqual(r['excluded'][0]['reason'],'seam-unresolved');self.assertEqual(len(r['excluded'][0]['pixels']),1510)
    def test_uncertain_pixels_not_double_counted(self):
        im=scene();draw(im,(680,20,682,22),(178,178,178));r=stitch(im,paper())
        self.assertEqual(set(r['uncertain_pixels']),pixels(900,680,20,683,23));self.assertEqual(len(r['uncertain_pixels']),9)
    def test_excluded_complete_mask_has_single_identity(self):
        im=scene();draw(im,(680,20,683,23));r=stitch(im,paper())
        self.assertEqual(len(r['excluded']),1);self.assertEqual(r['excluded'][0]['reason'],'below-native-width')
    def test_blank_not_a_success(self): self.assertEqual(stitch(scene(),paper())['status'],'no-candidates')
    def test_one_refused_tile_prevents_partial_success(self):
        im=scene();draw(im,(20,20,29,29));draw(im,(800,0,899,63));r=stitch(im,paper())
        self.assertEqual(r['status'],'refused');self.assertEqual(r['reason'],'tile-refused');self.assertEqual(r['candidates'],[])
        self.assertEqual(len(r['tiles']),2);self.assertEqual(r['tiles'][1]['reason'],'crowded-tile')
        self.assertIsNone(r['definite_foreground_pixels'])
    def test_replay_deterministic_without_mutation(self):
        im=scene();draw(im,(680,20,691,31));p=paper();before=(im.tobytes(),p.tobytes())
        self.assertEqual(stitch(im,p),stitch(im,p));self.assertEqual(before,(im.tobytes(),p.tobytes()))
    def test_region_resource_guard(self):
        r=stitch(Image.new('RGB',(4096,1025)),paper());self.assertEqual(r['reason'],'resource')
    def test_region_foreground_resource_refusal_has_no_partial_masks(self):
        im=scene();draw(im,(20,20,39,39))
        with patch('src.tiles.MAX_REGION_FOREGROUND',399): r=stitch(im,paper())
        self.assertEqual(r['reason'],'resource');self.assertEqual(r['candidates'],[])
        self.assertIsNone(r['definite_foreground_pixels'])
    def test_inconsistent_overlap_fails_closed(self):
        from src.b0 import propose
        im=scene();draw(im,(680,20,691,31));n=0
        def inconsistent(tile,p):
            nonlocal n
            n+=1
            return propose(tile,p) if n==1 else propose(Image.new('RGB',tile.size,(220,220,220)),p)
        with patch('src.tiles.b0.propose',side_effect=inconsistent): r=stitch(im,paper())
        self.assertEqual(r['reason'],'overlap-conflict');self.assertEqual(r['candidates'],[])
    def test_no_double_count_in_independent_matcher(self):
        im=scene();draw(im,(680,20,691,31));r=stitch(im,paper())
        s=score_instances({a['id']:set(a['pixels']) for a in r['candidates']},{'truth':pixels(900,680,20,692,32)},900*64)
        self.assertEqual((s['tp'],s['fp'],s['fn']),(1,0,0))

# Entire frame from the prior native capture fixture, never owner photos.
def frame():
    raw,ev=fixture()
    with Image.open(io.BytesIO(raw)) as im: rgb=im.convert('RGB')
    # left object in overlap, second outside central zone but within its guard
    draw(rgb,(780,350,791,361));draw(rgb,(67,350,78,361));draw(rgb,(1400,350,1411,361))
    # keep focus lines and reference paper intact
    out=io.BytesIO();rgb.save(out,format='PNG');return out.getvalue(),ev

class CaptureTileTests(unittest.TestCase):
    def run_frame(self,raw,ev,layout=None,**kwargs):
        layout=layout if layout is not None else [[200,100,216,116],[1150,100,1166,116]]
        h=hashlib.sha256(raw).hexdigest();d=evidence_digest(h,ev)
        return run_capture(raw,h,ev,d,layout,kwargs.pop('expected_layout_sha256',capture_layout_digest(h,d,layout)),synthetic=True,**kwargs)
    def test_source_and_layout_bound_native_coordinates(self):
        raw,ev=frame();r=self.run_frame(raw,ev)
        self.assertEqual(r['status'],'ok',r['reason']);self.assertTrue(r['synthetic']);self.assertEqual(r['native_size'],[1900,1300])
        self.assertEqual([len(s['candidates']) for s in r['sides']],[1,1]);self.assertEqual(set(r['sides'][0]['candidates'][0]['pixels']),pixels(1900,780,350,792,362))
        self.assertEqual(set(r['sides'][1]['candidates'][0]['pixels']),pixels(1900,1400,350,1412,362))
        self.assertIn('outside-zone',[a['reason'] for a in r['sides'][0]['excluded']]);self.assertEqual(r['sides'][0]['zone_definite_pixels'],144)
        self.assertGreater(r['sides'][0]['zone_native_pixels'],0);self.assertNotIn('d50',r)
        self.assertEqual(r['sides'][0]['pixel_index_space'],'source-native')
        self.assertEqual(r['sides'][0]['source_native_size'],[1900,1300]);self.assertNotIn('native_size',r['sides'][0])
    def test_changed_layout_hash_refused_before_inference(self):
        raw,ev=frame();r=self.run_frame(raw,ev,expected_layout_sha256='0'*64)
        self.assertEqual(r['reason'],'layout-hash');self.assertEqual(r['sides'],[])
    def test_paper_inside_sample_refused(self):
        raw,ev=frame();r=self.run_frame(raw,ev,[[200,400,216,416],[1150,100,1166,116]])
        self.assertEqual(r['reason'],'layout')
    def test_reference_from_wrong_side_refused(self):
        raw,ev=frame();r=self.run_frame(raw,ev,[[1150,100,1166,116],[200,100,216,116]])
        self.assertEqual(r['reason'],'layout')
    def test_source_hash_mismatch_never_reaches_b0(self):
        raw,ev=frame();h=hashlib.sha256(raw).hexdigest();d=evidence_digest(h,ev);layout=[[200,100,216,116],[1150,100,1166,116]]
        with patch('src.tiles.b0.propose') as proposal:
            r=run_capture(raw+b'x',h,ev,d,layout,capture_layout_digest(h,d,layout),synthetic=True)
        self.assertEqual(r['reason'],'capture-refused');self.assertIn('source-hash',r['capture']['reasons']);proposal.assert_not_called()
    def test_existing_capture_failure_blocks_both_sides(self):
        raw,ev=fixture(blur=True);r=self.run_frame(raw,ev)
        self.assertEqual(r['reason'],'capture-refused');self.assertIn('focus',r['capture']['reasons']);self.assertEqual(r['sides'],[])
    def test_no_fake_positive_from_manual_count(self):
        raw,ev=fixture();r=self.run_frame(raw,ev)
        self.assertEqual(r['status'],'no-candidates');self.assertEqual([len(s['candidates']) for s in r['sides']],[0,0]);self.assertNotIn('particle_count',r)
    def test_guard_clipped_object_not_accepted(self):
        raw,ev=fixture();im=Image.open(io.BytesIO(raw)).convert('RGB');draw(im,(52,350,130,361));out=io.BytesIO();im.save(out,format='PNG');r=self.run_frame(out.getvalue(),ev)
        self.assertEqual(r['sides'][0]['candidates'],[]);self.assertTrue(r['sides'][0]['excluded'])

if __name__=='__main__': unittest.main()

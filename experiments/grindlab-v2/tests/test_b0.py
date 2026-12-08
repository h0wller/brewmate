import unittest
from PIL import Image, ImageDraw
from src.b0 import propose


def scene():
    return Image.new('RGB',(128,128),(220,220,220))


def paper():
    return Image.new('RGB',(16,16),(220,220,220))


def box(im, coords, color=(90,65,45)):
    ImageDraw.Draw(im).rectangle(coords,fill=color)


class BaselineTests(unittest.TestCase):
    def test_isolated_regions_preserve_exact_native_pixels(self):
        im=scene();box(im,(20,20,29,29));box(im,(80,80,91,91))
        r=propose(im,paper());self.assertEqual(r['status'],'ok')
        self.assertEqual([len(x['pixels']) for x in r['candidates']],[100,144])
        self.assertEqual(r['candidates'][0]['pixels'],[y*128+x for y in range(20,30) for x in range(20,30)])
        self.assertEqual(r['candidates'][0]['kind'],'unverified-visible-region')
    def test_blank_is_not_successful_measurement(self):
        r=propose(scene(),paper());self.assertEqual(r['status'],'no-candidates');self.assertEqual(r['candidates'],[])
    def test_lobed_contact_not_split(self):
        im=scene();box(im,(20,20,31,31));box(im,(39,20,50,31));box(im,(32,25,38,26))
        r=propose(im,paper());self.assertEqual(r['candidates'],[]);self.assertEqual(r['excluded'][0]['reason'],'shape-ambiguous')
    def test_diagonal_contacts_not_two_successes(self):
        im=scene();box(im,(20,20,29,29));box(im,(30,30,39,39))
        r=propose(im,paper());self.assertEqual(r['candidates'],[]);self.assertEqual(len(r['excluded']),1)
    def test_clipped_and_small_retained_as_exclusions(self):
        im=scene();box(im,(0,20,9,29));box(im,(60,60,63,63))
        r=propose(im,paper());self.assertEqual([x['reason'] for x in r['excluded']],['border','below-native-width'])
        self.assertEqual(sum(len(x['pixels']) for x in r['excluded']),116)
    def test_uncertain_bridge_never_becomes_two_candidates(self):
        im=scene();box(im,(20,20,29,29));box(im,(32,20,41,29));box(im,(30,24,31,25),(178,178,178))
        r=propose(im,paper());self.assertFalse(r['candidates']);self.assertEqual(len(r['uncertain_pixels']),4)
        self.assertEqual([x['reason'] for x in r['excluded']],['uncertain-neighbor','uncertain-neighbor'])
    def test_uniform_gain_normalization(self):
        im=scene();box(im,(20,20,29,29));a=propose(im,paper())
        f=lambda v:round(v*.75)
        b=propose(im.point(f),paper().point(f));self.assertEqual(a['candidates'],b['candidates'])
    def test_background_color_normalization(self):
        im=Image.new('RGB',(128,128),(220,180,160));box(im,(20,20,29,29),(100,75,60))
        r=propose(im,Image.new('RGB',(16,16),(220,180,160)));self.assertEqual(len(r['candidates']),1)
    def test_nonuniform_reference_refused(self):
        ref=paper();box(ref,(0,0,7,15),(60,60,60));r=propose(scene(),ref);self.assertEqual(r['reason'],'paper-reference')
    def test_invalid_dark_reference_refused(self):
        self.assertEqual(propose(scene(),Image.new('RGB',(16,16),(20,20,20)))['reason'],'paper-reference')
    def test_invalid_input_and_resource_refuse(self):
        self.assertEqual(propose(Image.new('L',(128,128)),paper())['reason'],'input')
        self.assertEqual(propose(Image.new('RGB',(1025,1025)),paper())['reason'],'resource')
    def test_reference_too_small_refused(self):
        self.assertEqual(propose(scene(),Image.new('RGB',(4,4),(220,220,220)))['reason'],'paper-reference')
    def test_no_mutation_and_repeatability(self):
        im=scene();box(im,(20,20,29,29));ref=paper();before=(im.tobytes(),ref.tobytes());self.assertEqual(propose(im,ref),propose(im,ref));self.assertEqual(before,(im.tobytes(),ref.tobytes()))
    def test_unidentifiable_touching_rectangles_are_explicit_limitation(self):
        # Same pixels as one rectangular grain; no algorithm can infer hidden identities.
        im=scene();box(im,(20,20,29,29));box(im,(30,20,39,29))
        r=propose(im,paper());self.assertEqual(len(r['candidates']),1);self.assertEqual(r['candidates'][0]['kind'],'unverified-visible-region')
        self.assertNotIn('particle_count',r)
    def test_foreground_accounting(self):
        im=scene();box(im,(20,20,29,29));box(im,(0,20,9,29));box(im,(60,60,63,63));box(im,(80,80,82,82),(178,178,178))
        r=propose(im,paper());self.assertEqual(r['definite_foreground_pixels'],216)
        self.assertEqual(sum(len(x['pixels']) for x in r['candidates']+r['excluded']),216)
        self.assertEqual(len(r['uncertain_pixels']),9)
    def test_excess_foreground_fails_closed(self):
        im=scene();box(im,(0,0,127,127));r=propose(im,paper());self.assertEqual(r['reason'],'crowded-tile');self.assertEqual(r['definite_foreground_pixels'],16384);self.assertFalse(r['candidates'])

    def test_scoring_independent_truth_for_separated_objects(self):
        from src.metrics import score_instances
        im=scene();box(im,(20,20,29,29));box(im,(80,80,91,91))
        truth={'a':{y*128+x for y in range(20,30) for x in range(20,30)},'b':{y*128+x for y in range(80,92) for x in range(80,92)}}
        proposals=propose(im,paper())['candidates']
        r=score_instances({p['id']:set(p['pixels']) for p in proposals},truth,128**2)
        self.assertEqual((r['tp'],r['fp'],r['fn']),(2,0,0))
    def test_compact_merge_is_penalized_by_benchmark(self):
        from src.metrics import score_instances
        im=scene();box(im,(20,20,29,29));box(im,(30,20,39,29))
        truth={'a':{y*128+x for y in range(20,30) for x in range(20,30)},'b':{y*128+x for y in range(20,30) for x in range(30,40)}}
        r=score_instances({p['id']:set(p['pixels']) for p in propose(im,paper())['candidates']},truth,128**2)
        self.assertEqual((r['tp'],r['fp'],r['fn']),(1,0,1));self.assertEqual(r['recall'],.5)
    def test_shadow_false_positive_characterization(self):
        # A local dark neutral patch can mimic a coffee footprint; preserve failure.
        from src.metrics import score_instances
        im=scene();box(im,(20,20,29,29),(100,100,100))
        r=score_instances({p['id']:set(p['pixels']) for p in propose(im,paper())['candidates']},{},128**2)
        self.assertEqual((r['tp'],r['fp'],r['fn']),(0,1,0))
    def test_uncertain_real_boundary_characterization(self):
        im=scene();box(im,(19,19,30,30),(178,178,178));box(im,(20,20,29,29))
        r=propose(im,paper());self.assertEqual(r['status'],'no-candidates');self.assertEqual(r['excluded'][0]['reason'],'uncertain-neighbor')

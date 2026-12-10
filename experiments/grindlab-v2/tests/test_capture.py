import copy, hashlib, io, json, unittest
from pathlib import Path
from PIL import Image
from src.capture import inspect_capture, evidence_digest

ROOT=Path(__file__).resolve().parents[1]

def fixture(blur=False, orientation=1, fmt='PNG'):
    ev=json.loads((ROOT/'quality.synthetic.json').read_text())
    for key in ('synthetic','width','height'): ev.pop(key)
    im=Image.new('L',(1900,1300),180)
    for i,x in enumerate((220,1150)):
        y=160
        # disjoint profiles in the fixed paper margin just above each zone
        for k,v in enumerate([30,30,30,220,220,220] if not blur else [30,30,70,120,180,220,220,220]):
            im.putpixel((x+k,y),v)
        for k,v in enumerate([220,220,220,30,30,30]): im.putpixel((x+30,y+k),v)
        s=ev['sides'][i];s.pop('profiles_x');s.pop('profiles_y')
        s['lines_x']=[{'start':[x,y],'end':[x+(7 if blur else 5),y]}]
        s['lines_y']=[{'start':[x+30,y],'end':[x+30,y+5]}]
    if orientation==6: im=im.transpose(Image.Transpose.ROTATE_90)
    exif=Image.Exif();exif[274]=orientation
    out=io.BytesIO();im.save(out,format=fmt,exif=exif,quality=100,subsampling=0)
    raw=out.getvalue();return raw,ev

def run(raw,ev,**kwargs):
    h=kwargs.pop('expected_sha256',hashlib.sha256(raw).hexdigest())
    return inspect_capture(raw,h,ev,evidence_digest(h,ev),synthetic=kwargs.pop('synthetic',True),**kwargs)

class CaptureTests(unittest.TestCase):
    def test_native_pixels_pass_and_are_reported(self):
        raw,ev=fixture();r=run(raw,ev)
        self.assertTrue(r['eligible'],r);self.assertEqual(r['native_size'],[1900,1300]);self.assertAlmostEqual(r['edge_widths'][0]['x'][0],.8);self.assertAlmostEqual(r['min_px_per_mm'],30)
    def test_blur_fails_even_with_manual_focus_confirmation(self):
        raw,ev=fixture(blur=True);r=run(raw,ev);self.assertFalse(r['eligible']);self.assertIn('focus',r['reasons'])
    def test_wrong_source_hash_refused(self):
        raw,ev=fixture();self.assertIn('source-hash',run(raw,ev,expected_sha256='0'*64)['reasons'])
    def test_metadata_tampering_refused(self):
        raw,ev=fixture();h=hashlib.sha256(raw).hexdigest();d=evidence_digest(h,ev);ev['sides'][0]['coverage']=.19
        self.assertIn('evidence-hash',inspect_capture(raw,h,ev,d,synthetic=True)['reasons'])
    def test_exif_rotation_preserves_native_coordinates(self):
        raw,ev=fixture(orientation=6);r=run(raw,ev);self.assertTrue(r['eligible'],r);self.assertEqual(r['native_size'],[1900,1300]);self.assertEqual(r['orientation'],6)
    def test_cannot_inject_profile_values(self):
        raw,ev=fixture();ev['sides'][0]['profiles_x']=[[30,30,30,220,220,220]];self.assertIn('evidence',run(raw,ev)['reasons'])
    def test_wrong_side_reference_refused(self):
        raw,ev=fixture();ev['sides'][0]['lines_x']=copy.deepcopy(ev['sides'][1]['lines_x']);self.assertIn('focus',run(raw,ev)['reasons'])
    def test_sample_zone_reference_refused(self):
        raw,ev=fixture();ev['sides'][0]['lines_x']=[{'start':[220,400],'end':[225,400]}];self.assertIn('focus',run(raw,ev)['reasons'])
    def test_non_axis_aligned_refused(self):
        raw,ev=fixture();ev['sides'][0]['lines_x'][0]['end'][1]+=1;self.assertIn('focus',run(raw,ev)['reasons'])
    def test_out_of_bounds_refused(self):
        raw,ev=fixture();ev['sides'][0]['lines_x']=[{'start':[-1,160],'end':[4,160]}];self.assertIn('focus',run(raw,ev)['reasons'])
    def test_corrupt_and_truncated_refused(self):
        raw,ev=fixture();self.assertIn('corrupt',run(b'not an image',ev)['reasons']);self.assertFalse(run(raw[:len(raw)//2],ev)['eligible'])
    def test_synthetic_png_without_exif(self):
        raw,ev=fixture()
        with Image.open(io.BytesIO(raw)) as im:
            # New pixel image, deliberately no copied metadata.
            clean=Image.frombytes('L',im.size,im.tobytes())
        out=io.BytesIO();clean.save(out,format='PNG');r=run(out.getvalue(),ev)
        self.assertTrue(r['eligible'],r);self.assertEqual(r['orientation'],1)
    def test_png_not_physical_capture(self):
        raw,ev=fixture();self.assertIn('format',run(raw,ev,synthetic=False)['reasons'])
    def test_jpeg_native_decode(self):
        raw,ev=fixture(fmt='JPEG');r=run(raw,ev,synthetic=False);self.assertEqual(r['native_size'],[1900,1300]);self.assertEqual(r['format'],'JPEG');self.assertNotIn('corrupt',r['reasons'])
    def test_invalid_manual_values_still_refuse(self):
        raw,ev=fixture();ev['sides'][0]['resolved_count']=49;self.assertIn('count',run(raw,ev)['reasons'])
    def test_no_fake_dimensions(self):
        raw,ev=fixture();ev['width']=1900;self.assertIn('evidence',run(raw,ev)['reasons'])
    def test_duplicate_reference_lines_refused(self):
        raw,ev=fixture();ev['sides'][0]['lines_x']*=2;self.assertIn('focus',run(raw,ev)['reasons'])
    def test_explicit_synthetic_provenance(self):
        raw,ev=fixture();self.assertIs(run(raw,ev)['synthetic'],True)
        raw,ev=fixture(fmt='JPEG');self.assertIs(run(raw,ev,synthetic=False)['synthetic'],False)
    def test_no_mutation(self):
        raw,ev=fixture();before=copy.deepcopy(ev);run(raw,ev);self.assertEqual(ev,before)
    def test_invalid_orientation_refused(self):
        raw,ev=fixture(orientation=9);self.assertIn('corrupt',run(raw,ev)['reasons'])
    def test_remote_reference_refused(self):
        raw,ev=fixture();ev['sides'][0]['lines_x']=[{'start':[890,160],'end':[895,160]}];self.assertIn('focus',run(raw,ev)['reasons'])
    def test_replay_deterministic(self):
        raw,ev=fixture();self.assertEqual(run(raw,ev),run(raw,ev))

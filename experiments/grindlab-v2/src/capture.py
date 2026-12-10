"""Local JPEG/native reference sampling adapter, research only.

Manual reference geometry and observations remain unverified. Hashes bind bytes,
not their provenance or correctness. No model or automatic target detector.
"""
import hashlib
import hmac
import io
import json
import math
import warnings
from PIL import Image, ImageOps
from . import quality
from .manifest import verify_bytes, _digest

MAX_BYTES = 64 * 1024 * 1024
MAX_REFERENCE_DISTANCE_MM = 5.0  # provisional implementation choice, review before R1


def evidence_digest(source_sha256, evidence):
    """Versioned canonical JSON evidence digest. Store separately before inspection."""
    if not _digest(source_sha256): raise ValueError('source digest')
    # Reject non-JSON input, including NaN; do not silently stringify arbitrary objects.
    raw = json.dumps({'version':'capture-evidence-v1','source_sha256':source_sha256,
                      'evidence':evidence}, sort_keys=True, separators=(',', ':'),
                     ensure_ascii=True, allow_nan=False).encode('ascii')
    if len(raw)>1_000_000: raise ValueError('evidence too large')
    return hashlib.sha256(raw).hexdigest()


def _base():
    return {'eligible':False,'reasons':[],'min_px_per_mm':None,'max_px_per_mm':None,
            'native_size':None,'format':None,'orientation':None,'edge_widths':None,
            'source_sha256':None,'evidence_sha256':None,'evidence_kind':'manual-geometry-and-observations/native-edge-profiles'}


def _fail(r,reason):
    r['eligible']=False;r['reasons']=[reason];return r


def _points(line,axis,w,h):
    if not isinstance(line,dict) or set(line)!={'start','end'}: raise ValueError('line')
    a,b=line['start'],line['end']
    if not all(isinstance(p,list) and len(p)==2 and all(type(v) is int for v in p)
               and 0<=p[0]<w and 0<=p[1]<h for p in (a,b)): raise ValueError('coordinates')
    k=0 if axis=='x' else 1
    if a[1-k]!=b[1-k]: raise ValueError('axis')
    n=abs(b[k]-a[k])+1
    if not 6<=n<=256: raise ValueError('length')
    step=1 if b[k]>=a[k] else -1
    return [(v,a[1]) if k==0 else (a[0],v) for v in range(a[k],b[k]+step,step)]


def _profile_lines(ev,gray):
    w,h=gray.size;tw,th=ev['target_mm'];zones=ev['zones_mm']
    inverse=quality._homography([(x/w,y/h) for x,y in ev['anchors_px']],[(0,0),(1,0),(1,1),(0,1)])
    occupied=set();edges=[]
    for i,side in enumerate(ev['sides']):
        widths={}
        for axis in ('x','y'):
            lines=side.pop('lines_'+axis,None)
            if not isinstance(lines,list) or not 1<=len(lines)<=64: raise ValueError('lines')
            profiles=[]
            for line in lines:
                points=_points(line,axis,w,h)
                if occupied.intersection(points): raise ValueError('duplicate/overlap')
                occupied.update(points)
                for x,y in points:
                    u,v=quality._map(inverse,x/w,y/h);u*=tw;v*=th
                    if not (0<=u<=tw and 0<=v<=th): raise ValueError('outside target')
                    if any(a<=u<=a+c and b<=v<=b+d for a,b,c,d in zones): raise ValueError('sample zone')
                    distances=[math.hypot(max(a-u,0,u-a-c),max(b-v,0,v-b-d)) for a,b,c,d in zones]
                    if distances[i]>MAX_REFERENCE_DISTANCE_MM or distances[i]>=distances[1-i]: raise ValueError('wrong side/remote')
                profiles.append([gray.getpixel(p) for p in points])
            side['profiles_'+axis]=profiles
            widths[axis]=[quality.edge_width(p) for p in profiles]
        edges.append(widths)
    return edges


def inspect_capture(raw, expected_sha256, evidence, expected_evidence_sha256, *, synthetic=False):
    """Return fail-closed report. JPEG only for real acquisition; PNG for tests.

    Coordinates in *EXIF-oriented native pixels*, no resize. Manual metadata
    required; no inference of ground truth, coplanarity or local coffee focus.
    Caller must independently freeze and verify both expected digests.
    """
    r=_base()
    r['synthetic']=synthetic is True
    if type(synthetic) is not bool: return _fail(r,'evidence')
    if not isinstance(raw,bytes) or not 0<len(raw)<=MAX_BYTES: return _fail(r,'resource')
    if not verify_bytes(raw,expected_sha256): return _fail(r,'source-hash')
    r['source_sha256']=expected_sha256
    try:
        d=evidence_digest(expected_sha256,evidence)
        if not _digest(expected_evidence_sha256) or not hmac.compare_digest(d,expected_evidence_sha256): return _fail(r,'evidence-hash')
        ev=json.loads(json.dumps(evidence,allow_nan=False))
        if not isinstance(ev,dict) or set(ev)!={'target_mm','anchors_px','zones_mm','checks','sides'}: return _fail(r,'evidence')
        if not isinstance(ev['sides'],list) or len(ev['sides'])!=2 or any(not isinstance(s,dict) or set(s)!={'coverage','uncertain_fraction','resolved_count','no_glare','no_visible_defocus','coplanar_confirmed','lines_x','lines_y'} for s in ev['sides']): return _fail(r,'evidence')
    except (TypeError,ValueError,OverflowError,RecursionError): return _fail(r,'evidence')
    r['evidence_sha256']=d
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error',Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as im:
                fmt=im.format
                if fmt not in (('JPEG','PNG') if synthetic is True else ('JPEG',)): return _fail(r,'format')
                w,h=im.size
                if not (1<=w<=quality.MAX_DIM and 1<=h<=quality.MAX_DIM and w*h<=quality.MAX_PIXELS): return _fail(r,'resource')
                if getattr(im,'n_frames',1)!=1: return _fail(r,'format')
                # Some PNG EXIF lookups load the pixels. Verify before any metadata
                # access that can invalidate the verifier's initial file position.
                im.verify()
            with Image.open(io.BytesIO(raw)) as im:
                orientation=im.getexif().get(274,1)
                if type(orientation) is not int or orientation not in range(1,9): return _fail(r,'corrupt')
                im.load()
                with ImageOps.exif_transpose(im) as oriented:
                    gray=oriented.convert('L')
    except (Image.DecompressionBombError,Image.DecompressionBombWarning,MemoryError): return _fail(r,'resource')
    except (OSError,ValueError,TypeError,SyntaxError,IndexError,OverflowError,RuntimeError): return _fail(r,'corrupt')
    with gray:
        r.update(native_size=list(gray.size),format=fmt,orientation=orientation)
        ev['width'],ev['height']=gray.size
        # First use geometry-only result; missing profiles necessarily produce focus failure.
        preliminary=quality.evaluate(ev)
        if 'geometry' in preliminary['reasons'] and preliminary['min_px_per_mm'] is None:
            return _fail(r,'geometry')
        try: r['edge_widths']=_profile_lines(ev,gray)
        except (ValueError,TypeError,ArithmeticError,IndexError,KeyError): return _fail(r,'focus')
        r.update(quality.evaluate(ev))
    return r

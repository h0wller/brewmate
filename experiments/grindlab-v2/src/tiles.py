"""Native B0 tile coordination; proposals only, never calibrated particle truth.

Identical paper normalization across tiles allows exact foreground consistency
checks. Reconcile connected foreground globally for accounting, but accept a
mask only if an entire identical proposal exists in at least one tile. Do not
turn two partial views into an instance or apply this identity rule to SAM.
"""
import hashlib
import hmac
import io
import json
import math
from PIL import Image, ImageOps
from . import b0, capture, manifest, quality
from .footprint import _corners, _polygon_moments

TILE=768
OVERLAP=128
MAX_REGION_PIXELS=4_000_000
MAX_REGION_DIM=4096
MAX_TILES=49
MAX_REGION_FOREGROUND=400_000
MAX_REGION_COMPONENTS=2048
GUARD_MM=1.5  # provisional finite margin, review before candidate freeze


def rectangles(w,h):
    """Fixed row-major half-open native tiles, no pad or resize."""
    if (type(w) is not int or type(h) is not int or not
        (0<w<=MAX_REGION_DIM and 0<h<=MAX_REGION_DIM and w*h<=MAX_REGION_PIXELS)):
        raise ValueError('resource')
    def starts(n):
        s=[0]
        while s[-1]+TILE<n: s.append(s[-1]+TILE-OVERLAP)
        return s
    out=[(x,y,min(x+TILE,w),min(y+TILE,h)) for y in starts(h) for x in starts(w)]
    if len(out)>MAX_TILES: raise ValueError('resource')
    return out


def _base():
    return {'status':'refused','reason':None,'native_size':None,'tiles':[],
            'candidates':[],'excluded':[],'uncertain_pixels':[],
            'definite_foreground_pixels':None,'pixel_index_space':'region-native',
            'tile_rect_space':'region-native','kind':'B0-stitched-proposals-v0'}


def stitch(region,paper):
    """Stitch an explicitly supplied native RGB rectangle using a single paper patch.

    Masks use flattened indices in this rectangle. A failed tile withholds the
    whole region; successful tile diagnostics stay visible. Counts on accepted
    runs describe foreground pixels, not verified particle count.
    """
    r=_base()
    def fail(reason): r['reason']=reason;return r
    if not isinstance(region,Image.Image) or region.mode!='RGB': return fail('input')
    w,h=region.size;r['native_size']=[w,h]
    try: rects=rectangles(w,h)
    except ValueError: return fail('resource')
    state=bytearray(b'\xff')*(w*h);complete={};excluded={};bg=None
    failed=False;conflict=False;malformed=False;unique_foreground=0
    try:
        for tile_id,rect in enumerate(rects):
            x,y,x1,y1=rect;tw,th=x1-x,y1-y
            with region.crop(rect) as tile: result=b0.propose(tile,paper)
            status=result['status']
            r['tiles'].append({'id':tile_id,'rect':list(rect),'status':status,'reason':result['reason'],
                'definite_foreground_pixels':result['definite_foreground_pixels'],
                'candidate_count':len(result['candidates']),'excluded_count':len(result['excluded'])})
            if status=='refused': failed=True;continue
            if status not in ('ok','no-candidates') or result['native_size']!=[tw,th]: malformed=True;continue
            if bg is None: bg=result['background_rgb']
            elif bg!=result['background_rgb']: conflict=True
            local=bytearray(tw*th);fg_count=0
            # Verify disjoint foreground accounting before using any region masks.
            for field in ('candidates','excluded'):
                for item in result[field]:
                    pts=item['pixels'];glob=[]
                    if not pts: raise ValueError('empty mask')
                    for p in pts:
                        if type(p) is not int or not 0<=p<tw*th or local[p]: raise ValueError('mask')
                        local[p]=1;fg_count+=1;glob.append((y+p//tw)*w+x+p%tw)
                    key=tuple(sorted(glob))
                    if field=='candidates':
                        # Complete masks may not reach the tile boundary.
                        if any(p%tw in (0,tw-1) or p//tw in (0,th-1) for p in pts): raise ValueError('border candidate')
                        complete.setdefault(key,[]).append(tile_id)
                    else: excluded.setdefault(key,set()).add(item['reason'])
            for p in result['uncertain_pixels']:
                if type(p) is not int or not 0<=p<tw*th or local[p]: raise ValueError('uncertain')
                local[p]=2
            if fg_count!=result['definite_foreground_pixels']: raise ValueError('accounting')
            for j in range(th):
                start=(y+j)*w+x;old=state[start:start+tw];new=local[j*tw:(j+1)*tw]
                if any(a!=255 and a!=b for a,b in zip(old,new)): conflict=True
                unique_foreground+=sum(a==255 and b!=0 for a,b in zip(old,new))
                state[start:start+tw]=new
            if unique_foreground>MAX_REGION_FOREGROUND: return fail('resource')
        if malformed: return fail('tile-contract')
        if failed: return fail('tile-refused')
        if conflict or 255 in state: return fail('overlap-conflict')
        n=state.count(1);nu=state.count(2)
        if n+nu>MAX_REGION_FOREGROUND: return fail('resource')
        fg={i for i,v in enumerate(state) if v==1};unc=[i for i,v in enumerate(state) if v==2]
        candidates=[];reject=[]
        for k,component in enumerate(b0._components(fg,w,h)):
            if k>=MAX_REGION_COMPONENTS: return fail('component-limit')
            key=tuple(component);record={'id':f'B0G-{k:04d}','pixels':component}
            if key in complete:
                # Identical complete masks dedup; conflicting full rejection is conservative.
                if key in excluded and excluded[key]!={'border'}:
                    reject.append(dict(record,reason='complete-view-conflict'));continue
                candidates.append(dict(record,kind='unverified-visible-region',tile_ids=complete[key]))
            else:
                reasons=excluded.get(key,set())
                nonborder=reasons-{'border'}
                reason=(sorted(nonborder)[0] if len(nonborder)==1 else 'complete-view-conflict') if nonborder else (
                    'border' if any(p%w in (0,w-1) or p//w in (0,h-1) for p in component) else 'seam-unresolved')
                reject.append(dict(record,reason=reason))
        r.update(status='ok' if candidates else 'no-candidates',candidates=candidates,excluded=reject,
                 definite_foreground_pixels=n,uncertain_pixels=unc)
        return r
    except (ValueError,TypeError,KeyError,IndexError,ArithmeticError,OSError,MemoryError): return fail('tile-contract-or-resource')


def capture_layout_digest(source_sha256,evidence_sha256,paper_rects):
    """Canonical layout digest stored independently of the inputs before inference."""
    if not manifest._digest(source_sha256) or not manifest._digest(evidence_sha256): raise ValueError('digest')
    data=json.dumps({'version':'b0-capture-layout-v0','source':source_sha256,'evidence':evidence_sha256,
                     'paper_rects':paper_rects},sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
    if len(data)>4096: raise ValueError('layout resource')
    return hashlib.sha256(data).hexdigest()


def _contains(rect,x,y,strict=False):
    a,b,c,d=rect
    return a<x<c and b<y<d if strict else a<=x<c and b<=y<d


def _intersect(a,b):
    return a[0]<=b[2] and b[0]<=a[2] and a[1]<=b[3] and b[1]<=a[3]


def _layout(ev,w,h,papers):
    tw,th=ev['target_mm'];anchors=[(x/w,y/h) for x,y in ev['anchors_px']]
    unit=[(0,0),(1,0),(1,1),(0,1)]
    inv=quality._homography(anchors,unit);fwd=quality._homography(unit,anchors)
    def plane(x,y):
        a,b=quality._map(inv,x/w,y/h);return a*tw,b*th
    def native(x,y):
        a,b=quality._map(fwd,x/tw,y/th);return a*w,b*h
    zones=[(x,y,x+a,y+b) for x,y,a,b in ev['zones_mm']]
    guards=[(a-GUARD_MM,b-GUARD_MM,c+GUARD_MM,d+GUARD_MM) for a,b,c,d in zones]
    if any(not (0<a<c<tw and 0<b<d<th) for a,b,c,d in guards) or _intersect(*guards): raise ValueError('guard')
    boxes=[]
    for a,b,c,d in guards:
        corners=[native(x,y) for x in (a,c) for y in (b,d)]
        x0=math.floor(min(x for x,y in corners));y0=math.floor(min(y for x,y in corners))
        x1=math.ceil(max(x for x,y in corners))+1;y1=math.ceil(max(y for x,y in corners))+1
        if not (0<x0<x1<w and 0<y0<y1<h): raise ValueError('bounds')
        rectangles(x1-x0,y1-y0);boxes.append((x0,y0,x1,y1))
    # Conservative: overlapping native bounding boxes cannot be scored as separate sides.
    if _intersect(*boxes): raise ValueError('box overlap')
    if not isinstance(papers,list) or len(papers)!=2: raise ValueError('paper')
    for i,rec in enumerate(papers):
        if not isinstance(rec,list) or len(rec)!=4 or any(type(v) is not int for v in rec): raise ValueError('paper')
        a,b,c,d=rec
        if not (0<=a<c<=w and 0<=b<d<=h and 8<=c-a<=128 and 8<=d-b<=128): raise ValueError('paper')
        if any(_intersect(rec,box) for box in boxes): raise ValueError('paper in sample crop')
        points=[plane(x,y) for x in (a-.5,c-.5) for y in (b-.5,d-.5)]
        for x,y in points:
            if not (0<x<tw and 0<y<th): raise ValueError('paper outside target')
            dist=[math.hypot(max(z[0]-x,0,x-z[2]),max(z[1]-y,0,y-z[3])) for z in zones]
            if dist[i]>capture.MAX_REFERENCE_DISTANCE_MM or dist[i]>=dist[1-i]: raise ValueError('paper wrong side or far')
        # Do not let a paper reference include a known focus line or scale-check endpoint.
        for s in ev['sides']:
            for k in ('lines_x','lines_y'):
                for line in s[k]:
                    x,y=line['start'];u,v=line['end']
                    if _intersect(rec,(min(x,u),min(y,v),max(x,u),max(y,v))): raise ValueError('paper overlaps focus line')
        for ck in ev['checks']:
            if any(_contains(rec,*ck[k]) for k in ('a_px','b_px')): raise ValueError('paper overlaps check')
    if _intersect(*papers): raise ValueError('paper overlap')
    return plane,zones,guards,boxes


def _side(rgb,side,plane,zone,guard,box,paper):
    with rgb.crop(box) as roi, rgb.crop(paper) as ref: r=stitch(roi,ref)
    w,h=rgb.size;left,top,right,bottom=box;rw=right-left
    r['region_native_size']=r.pop('native_size')
    r.update(side=side,pixel_index_space='source-native',source_rect=list(box),zone_mm=list(zone),guard_mm=list(guard),
             source_native_size=[w,h],zone_native_pixels=None,zone_definite_pixels=None,
             zone_uncertain_pixels=None,zone_excluded_definite_pixels=None,zone_coverage_px=None)
    if r['status']=='refused': return r
    def global_index(p): return (top+p//rw)*w+left+p%rw
    # Count each native pixel centre once. This is pixel occupancy, not calibrated area.
    def inside(p): return _contains(zone,*plane(p%w,p//w))
    def in_zone(seq): return sum(inside(p) for p in seq)
    for item in r['candidates']+r['excluded']: item['pixels']=[global_index(p) for p in item['pixels']]
    r['uncertain_pixels']=[global_index(p) for p in r['uncertain_pixels']]
    new=[]
    for item in r['candidates']:
        # Map actual pixel cells to determine the projected-area centroid and full guard containment.
        moments=[];reason=None
        for p in item['pixels']:
            poly=[plane(x,y) for x,y in _corners(p%w,p//w)]
            if not all(_contains(guard,x,y,strict=True) for x,y in poly): reason='guard-boundary';break
            moments.append(_polygon_moments(poly))
        if reason is None:
            area=math.fsum(a for a,x,y in moments)
            cx=math.fsum(a*x for a,x,y in moments)/area;cy=math.fsum(a*y for a,x,y in moments)/area
            if not _contains(zone,cx,cy): reason='outside-zone'
        if reason:
            r['excluded'].append({'id':item['id'],'pixels':item['pixels'],'reason':reason})
        else: new.append(item)
    r['candidates']=new;r['excluded'].sort(key=lambda p:p['pixels'][0]);r['status']='ok' if new else 'no-candidates'
    n=sum(_contains(zone,*plane(x,y)) for y in range(top,bottom) for x in range(left,right))
    if not n: raise ValueError('empty zone')
    ex=sum(in_zone(a['pixels']) for a in r['excluded']);accepted=sum(in_zone(a['pixels']) for a in new);unc=in_zone(r['uncertain_pixels'])
    r.update(zone_native_pixels=n,zone_definite_pixels=accepted+ex,zone_uncertain_pixels=unc,
             zone_excluded_definite_pixels=ex,zone_coverage_px=(accepted+ex+unc)/n)
    return r


def run_capture(raw,source_sha256,evidence,evidence_sha256,paper_rects,expected_layout_sha256,*,synthetic=False):
    """Bound source-native two-zone B0 proposals; no direction, size, or truth output.

    Expected source, evidence, and layout digests must have been frozen outside
    this call. This is not a ledger/annotation audit or proof of manual evidence.
    """
    r={'status':'refused','reason':None,'kind':'B0-bound-capture-proposals-v0','synthetic':synthetic is True,
       'source_sha256':source_sha256,'layout_sha256':None,'native_size':None,'capture':None,'sides':[]}
    def fail(reason): r['reason']=reason;return r
    try:
        actual=capture_layout_digest(source_sha256,evidence_sha256,paper_rects)
        if not manifest._digest(expected_layout_sha256) or not hmac.compare_digest(actual,expected_layout_sha256): return fail('layout-hash')
    except (ValueError,TypeError,OverflowError,RecursionError): return fail('layout')
    r['layout_sha256']=actual
    report=capture.inspect_capture(raw,source_sha256,evidence,evidence_sha256,synthetic=synthetic)
    r['capture']=report;r['native_size']=report['native_size']
    if not report['eligible']: return fail('capture-refused')
    try:
        w,h=report['native_size'];plane,zones,guards,boxes=_layout(evidence,w,h,paper_rects)
    except (ValueError,TypeError,KeyError,ArithmeticError,IndexError): return fail('layout')
    try:
        # Prior capture inspection verifies the exact immutable bytes and resource limits.
        with Image.open(io.BytesIO(raw)) as im:
            im.load()
            with ImageOps.exif_transpose(im) as oriented, oriented.convert('RGB') as rgb:
                if rgb.size!=(w,h): return fail('decode')
                sides=[_side(rgb,i,plane,zones[i],guards[i],boxes[i],paper_rects[i]) for i in range(2)]
        r['sides']=sides
        if any(s['status']=='refused' for s in sides): return fail('side-refused')
        r['status']='ok' if all(s['candidates'] for s in sides) else 'no-candidates'
        return r
    except (ValueError,TypeError,KeyError,ArithmeticError,IndexError,OSError,MemoryError): return fail('decode-or-resource')

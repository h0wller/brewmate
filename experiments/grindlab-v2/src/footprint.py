"""Projected *visible-mask* geometry, not a physical particle measurement.

Only for research on independently classified masks and manual optical evidence.
The caller must bind the evidence/mask to verified capture bytes separately.
No inference of hidden contours, depth, volume, mass or unresolved particles.
"""
import math
from . import quality

MAX_MASK_PIXELS=16384
MAX_HULL=1024


def _cross(a,b,c):
    return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])


def _hull(points):
    pts=sorted(set(points));lo=[];hi=[]
    for p in pts:
        while len(lo)>=2 and _cross(lo[-2],lo[-1],p)<=0: lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(hi)>=2 and _cross(hi[-2],hi[-1],p)<=0: hi.pop()
        hi.append(p)
    return lo[:-1]+hi[:-1]


def _feret(hull):
    if len(hull)<3 or len(hull)>MAX_HULL: raise ValueError('hull limit')
    widest=0.;narrowest=math.inf
    for i,a in enumerate(hull):
        b=hull[(i+1)%len(hull)];length=math.dist(a,b)
        if length<=0: raise ValueError('degenerate')
        narrowest=min(narrowest,max(abs(_cross(a,b,p))/length for p in hull))
        widest=max(widest,max(math.dist(a,p) for p in hull))
    return narrowest,widest


def _connected(points):
    seen={next(iter(points))};todo=list(seen)
    while todo:
        x,y=todo.pop()
        for dx in (-1,0,1):
            for dy in (-1,0,1):
                q=(x+dx,y+dy)
                if q in points and q not in seen: seen.add(q);todo.append(q)
    return len(seen)==len(points)


def _corners(x,y):
    return [(x-.5,y-.5),(x+.5,y-.5),(x+.5,y+.5),(x-.5,y+.5)]


def _polygon_moments(q):
    # Translate locally to avoid cancellation in tiny cells far from origin.
    ox,oy=q[0];p=[(x-ox,y-oy) for x,y in q];a=cx=cy=0.
    for (x,y),(u,v) in zip(p,p[1:]+p[:1]):
        k=x*v-y*u;a+=k;cx+=(x+u)*k;cy+=(y+v)*k
    if not math.isfinite(a) or a<=0: raise ValueError('cell geometry')
    return a/2,ox+cx/(3*a),oy+cy/(3*a)


def measure(mask,evidence,side,*,classification):
    """Return nominal projected ECD/Feret only for resolved eligible footprints.

    Mask is a set of indices in the EXIF-oriented native image, each pixel a
    unit cell centered at the integer coordinate. Holes count as background.
    Manual labels ('isolated' or 'touching-clear') are required, not inferred.
    This primitive does not authenticate evidence or connect masks to a file.
    """
    r={'resolved':False,'reason':None,'area_mm2':None,'ecd_mm':None,
       'feret_min_mm':None,'feret_max_mm':None,'feret_min_px':None,
       'kind':'nominal-projected-visible-footprint'}
    def fail(reason): r['reason']=reason;return r
    if classification not in ('isolated','touching-clear'): return fail('classification')
    if type(side) is not int or side not in (0,1): return fail('side')
    try:
        if not quality.evaluate(evidence)['eligible']: return fail('quality')
        w,h=evidence['width'],evidence['height'];tw,th=evidence['target_mm'];zones=evidence['zones_mm']
        if not isinstance(mask,(set,frozenset)) or not 1<=len(mask)<=MAX_MASK_PIXELS or any(type(p) is not int or not 0<=p<w*h for p in mask): return fail('mask')
        pts={(p%w,p//w) for p in mask}
        if any(x in (0,w-1) or y in (0,h-1) for x,y in pts): return fail('clipped')
        if not _connected(pts): return fail('disconnected')
        inverse=quality._homography([(x/w,y/h) for x,y in evidence['anchors_px']],[(0,0),(1,0),(1,1),(0,1)])
        def project(p):
            u,v=quality._map(inverse,p[0]/w,p[1]/h)
            if not (0<u<1 and 0<v<1): raise ValueError('outside guarded target')
            return u*tw,v*th
        # Native convex hull suffices for calipers; projective map preserves convexity within target.
        hull=_hull(p for x,y in pts for p in _corners(x,y))
        native_min,_=_feret(hull)
        if native_min<8-1e-10: return fail('below-native-width')
        mapped=[project(p) for p in hull]
        areas=[];xs=[];ys=[]
        for x,y in sorted(pts):
            a,cx,cy=_polygon_moments([project(p) for p in _corners(x,y)])
            areas.append(a);xs.append(a*cx);ys.append(a*cy)
        area=math.fsum(areas);cx=math.fsum(xs)/area;cy=math.fsum(ys)/area
        zx,zy,zw,zh=zones[side]
        if not (zx<=cx<zx+zw and zy<=cy<zy+zh): return fail('centroid-outside')
        # Reject footprint reaching another zone even if its own centroid is valid.
        # Conservative bounding rectangle; may abstain on a valid irregular footprint.
        ox,oy,ow,oh=zones[1-side]
        if min(x for x,y in mapped)<=ox+ow and max(x for x,y in mapped)>=ox and min(y for x,y in mapped)<=oy+oh and max(y for x,y in mapped)>=oy: return fail('other-zone')
        ecd=2*math.sqrt(area/math.pi)
        if ecd<.30-1e-10: return fail('below-ecd')
        mn,mx=_feret(mapped)
        r.update(resolved=True,area_mm2=area,ecd_mm=ecd,feret_min_mm=mn,feret_max_mm=mx,feret_min_px=native_min)
        return r
    except (ValueError,TypeError,ArithmeticError,IndexError,KeyError,AttributeError): return fail('geometry-or-resource')

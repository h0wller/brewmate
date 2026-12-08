"""Nominal planar area diagnostics, not calibrated physical PSD or uncertainty.

The caller must validate the source, masks and projective layout. A pixel is a
unit square centred on its native coordinate. Clip its mapped quadrilateral to
the fixed central zone before adding its area. No extrapolation of fines.
"""
import math
from . import footprint, annotation_metrics as am

MAX_PIXELS=400_000
REFERENCE_CLASSES={'resolved','below-floor','clipped','ambiguous','unclassified-ignore','noncoffee-chaff'}


def _clip(poly,axis,bound,sign):
    if not poly: return []
    out=[];a=poly[-1];inside=sign*(a[axis]-bound)>=0
    for b in poly:
        new_inside=sign*(b[axis]-bound)>=0
        if inside!=new_inside:
            t=(bound-a[axis])/(b[axis]-a[axis]);p=[a[j]+t*(b[j]-a[j]) for j in (0,1)];p[axis]=bound;out.append(tuple(p))
        if new_inside:out.append(b)
        a,inside=b,new_inside
    return out


def _area(poly):
    if len(poly)<3:return 0.
    x,y=poly[0];p=[(a-x,b-y) for a,b in poly]
    return math.fsum(a*d-b*c for (a,b),(c,d) in zip(p,p[1:]+p[:1]))/2


def _zone_area(zone):
    if len(zone)!=4 or not all(type(v) in (float,int) and math.isfinite(v) for v in zone):raise ValueError('zone')
    a,b,c,d=zone;area=(c-a)*(d-b)
    if not (a<c and b<d and math.isfinite(area) and area>0):raise ValueError('zone')
    return area


def projected_area(mask,w,h,plane,zone):
    za=_zone_area(zone)
    if type(w) is not int or type(h) is not int or not (1<=w<=16384 and 1<=h<=16384 and w*h<=32_000_000):raise ValueError('native size')
    if not isinstance(mask,(set,frozenset)) or len(mask)>MAX_PIXELS:raise ValueError('mask budget')
    if any(type(p) is not int or not 0<=p<w*h for p in mask):raise ValueError('pixel index')
    a,b,c,d=zone;areas=[]
    for p in sorted(mask):
        poly=[plane(x,y) for x,y in footprint._corners(p%w,p//w)]
        if any(not math.isfinite(v) for xy in poly for v in xy):raise ValueError('projection')
        area=_area(poly)
        if not math.isfinite(area) or area<=0:raise ValueError('projection orientation or degenerate cell')
        if all(a<=x<=c and b<=y<=d for x,y in poly):areas.append(area);continue
        for axis,bound,sign in ((0,a,1),(0,c,-1),(1,b,1),(1,d,-1)):
            poly=_clip(poly,axis,bound,sign)
        area=_area(poly)
        if not math.isfinite(area) or area< -1e-12:raise ValueError('clipped area')
        areas.append(max(0.,area))
    result=math.fsum(areas)
    if result>za+1e-8*za:raise ValueError('area exceeds zone')
    return result


def partition_areas(groups,w,h,plane,zone):
    used=set();areas={}
    for k,m in groups.items():
        if not isinstance(m,(set,frozenset)) or used&m or len(used)+len(m)>MAX_PIXELS:raise ValueError('overlap or membership budget')
        areas[k]=projected_area(m,w,h,plane,zone);used.update(m)
    if math.fsum(areas.values())>_zone_area(zone)*(1+1e-8):raise ValueError('partition exceeds zone')
    return areas


def reference_summary(areas,zone_area,resolved_count):
    if set(areas)!=REFERENCE_CLASSES or type(resolved_count) is not int or resolved_count<0:raise ValueError('reference summary contract')
    if type(zone_area) not in (int,float) or not math.isfinite(zone_area) or zone_area<=0:raise ValueError('zone area')
    if any(type(v) not in (int,float) or not math.isfinite(v) or v<0 for v in areas.values()) or math.fsum(areas.values())>zone_area*(1+1e-8):raise ValueError('area partition')
    known=math.fsum(areas[k] for k in ('resolved','below-floor','clipped'))
    possible=math.fsum(areas[k] for k in ('ambiguous','unclassified-ignore'))
    upper=known+possible
    ambiguous=(possible+areas['clipped'])/upper if upper else None
    low,high=known/zone_area,upper/zone_area
    density=low>=.03 and high<=.20;ambiguity=ambiguous is not None and ambiguous<=.10;count=resolved_count>=50
    return {'areas_mm2':dict(areas),'zone_area_mm2':zone_area,'coffee_coverage_lower':low,'coffee_coverage_upper':high,
        'uncertain_fraction_upper':ambiguous,'resolved_count':resolved_count,'below_floor_area_fraction_of_known_coffee':areas['below-floor']/known if known else None,
        'physical_missing_particle_count':None,'density_gate_passed':density,'ambiguity_gate_passed':ambiguity,'count_gate_passed':count,
        'provisional_gate_passed':density and ambiguity and count,'kind':'declared-reference-nominal-area-diagnostic'}


def reference(annotation,expected,context,plane,zone):
    truth,_,_,_=am._read(annotation,expected,context,True)
    x,y,u,v=context['box'];w,h=context['native_size'];rw=u-x;n=rw*(v-y)
    def glob(m):return {(y+p//rw)*w+x+p%rw for p in m}
    groups={k:set() for k in REFERENCE_CLASSES};groups['unclassified-ignore']=glob(am._rle(annotation['ignore_runs'],n))
    for obj in annotation['objects']:
        k='resolved' if obj['class'] in am.CLEAR else obj['class']
        groups[k].update(glob(am._rle(obj['runs'],n)))
    return reference_summary(partition_areas(groups,w,h,plane,zone),_zone_area(zone),len(truth))


def candidate(side,geometry,plane,zone,w,h):
    groups={k:set() for k in ('resolved','unresolved-geometry','excluded','uncertain')};used=set()
    for field in ('candidates','excluded'):
        for item in side[field]:
            seq=item['pixels'];m=set(seq)
            if len(m)!=len(seq) or used&m:raise ValueError('duplicate candidate pixels')
            used.update(m)
            k='excluded' if field=='excluded' else 'resolved' if geometry[item['id']]['resolved'] else 'unresolved-geometry'
            groups[k].update(m)
    groups['uncertain']=set(side['uncertain_pixels'])
    if len(groups['uncertain'])!=len(side['uncertain_pixels']):raise ValueError('duplicate uncertain pixels')
    areas=partition_areas(groups,w,h,plane,zone);za=_zone_area(zone)
    definite=math.fsum(areas[k] for k in ('resolved','unresolved-geometry','excluded'))
    return {'areas_mm2':areas,'zone_area_mm2':za,'definite_area_fraction':definite/za,
        'definite_plus_uncertain_area_fraction':(definite+areas['uncertain'])/za,
        'excluded_fraction_of_definite':(areas['excluded']+areas['unresolved-geometry'])/definite if definite else None,
        'kind':'B0-proposal-nominal-area-not-reference'}


def calibration_diagnostics(evidence,plane):
    checks=[]
    for c in evidence['checks']:
        measured=math.dist(plane(*c['a_px']),plane(*c['b_px']));nominal=c['length_mm']
        checks.append({'side':c['side'],'axis':c['axis'],'reference_length_mm':nominal,'projected_length_mm':measured,
                       'relative_length_residual':measured/nominal-1})
    return {'checks':checks,'max_abs_relative_length_residual':max(abs(c['relative_length_residual']) for c in checks),
            'expanded_uncertainty_mm':None,'kind':'reference-consistency-not-uncertainty-estimate'}

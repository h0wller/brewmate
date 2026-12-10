"""Conservative native-tile B0 proposal generator, not particle truth.

Inputs are manually cropped RGB sample and separately selected blank paper
reference from the same capture. No resizing, forced splitting, physical sizes
or claims of independently verified particles. Fixed engineering hypotheses;
review/freeze before R1. A compact merged pair can be indistinguishable from
one fragment. Keep this failure visible in benchmark rather than infer identity.
"""
from statistics import median
from PIL import Image
from .footprint import _hull, _corners, _feret, _polygon_moments, MAX_MASK_PIXELS

MAX_TILE_PIXELS=1024**2
MAX_FOREGROUND_PIXELS=250_000
MAX_COMPONENTS=512
DEFINITE_DEFICIT=.25
UNCERTAIN_DEFICIT=.12
MIN_SOLIDITY=.80
MAX_TILE_COVERAGE=.35


def _neighbors(p,w,h):
    x,y=p%w,p//w
    for v in range(max(0,y-1),min(h,y+2)):
        for u in range(max(0,x-1),min(w,x+2)):
            if (u,v)!=(x,y): yield v*w+u


def _components(foreground,w,h):
    unseen=set(foreground)
    for seed in sorted(foreground):
        if seed not in unseen: continue
        unseen.remove(seed);queue=[seed];region=[seed]
        while queue:
            for q in _neighbors(queue.pop(),w,h):
                if q in unseen:
                    unseen.remove(q);queue.append(q);region.append(q)
        yield sorted(region)


def _multiple_cores(pixels,w,h):
    # One 3x3 erosion only, never partition the original mask.
    region=set(pixels)
    core={p for p in pixels if all(q in region for q in _neighbors(p,w,h))}
    if not core: return True
    return sum(1 for _ in _components(core,w,h))!=1


def propose(tile, paper):
    """Return deterministic pixel-index masks in native tile coordinates.

    'ok' means at least one proposal, not quality/measurement acceptance.
    Unknown area/objects are explicit; a refused tile is not an empty success.
    """
    r={'status':'refused','reason':None,'candidates':[],'excluded':[],
       'uncertain_pixels':[],'definite_foreground_pixels':None,
       'background_rgb':None,'native_size':None,'kind':'B0-proposal-only-v0'}
    def fail(reason): r['reason']=reason;return r
    if not isinstance(tile,Image.Image) or not isinstance(paper,Image.Image) or tile.mode!='RGB' or paper.mode!='RGB': return fail('input')
    w,h=tile.size;rw,rh=paper.size
    if not (1<=w<=1024 and 1<=h<=1024 and w*h<=MAX_TILE_PIXELS): return fail('resource')
    r['native_size']=[w,h]
    if not (8<=rw<=128 and 8<=rh<=128): return fail('paper-reference')
    try:
        channels=list(zip(*paper.get_flattened_data()))
        bg=[]
        for channel in channels:
            a=sorted(channel);m=median(a);n=len(a)
            if not 100<=m<=250 or a[(n-1)*9//10]-a[(n-1)//10]>12: return fail('paper-reference')
            bg.append(m)
        r['background_rgb']=bg
        foreground=set();uncertain=set()
        for p,(red,green,blue) in enumerate(tile.get_flattened_data()):
            deficit=1-median((red/bg[0],green/bg[1],blue/bg[2]))
            if deficit>=DEFINITE_DEFICIT: foreground.add(p)
            elif deficit>=UNCERTAIN_DEFICIT: uncertain.add(p)
        r['definite_foreground_pixels']=len(foreground)
        r['uncertain_pixels']=sorted(uncertain)
        if (len(foreground)+len(uncertain))/(w*h)>MAX_TILE_COVERAGE: return fail('crowded-tile')
        if len(foreground)+len(uncertain)>MAX_FOREGROUND_PIXELS: return fail('resource')
        for i,pixels in enumerate(_components(foreground,w,h)):
            if i>=MAX_COMPONENTS:
                r['candidates']=[];r['excluded']=[];return fail('component-limit')
            pts=[(p%w,p//w) for p in pixels];reason=None
            if any(x<1 or y<1 or x>=w-1 or y>=h-1 for x,y in pts): reason='border'
            elif len(pixels)>MAX_MASK_PIXELS: reason='component-size'
            elif any(q in uncertain for p in pixels for q in _neighbors(p,w,h)): reason='uncertain-neighbor'
            else:
                hull=_hull(c for x,y in pts for c in _corners(x,y))
                area,_,_=_polygon_moments(hull)
                if len(pixels)/area<MIN_SOLIDITY or _multiple_cores(pixels,w,h): reason='shape-ambiguous'
                else:
                    try: width,_=_feret(hull)
                    except ValueError: reason='component-size'
                    else:
                        if width<8-1e-10: reason='below-native-width'
            record={'id':f'B0-{i:04d}','pixels':pixels}
            if reason: r['excluded'].append(dict(record,reason=reason))
            else: r['candidates'].append(dict(record,kind='unverified-visible-region'))
        r['status']='ok' if r['candidates'] else 'no-candidates'
        return r
    except (ValueError,TypeError,ArithmeticError,OSError,MemoryError):
        r['candidates']=[];r['excluded']=[];return fail('input-or-resource')

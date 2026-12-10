"""R1a research-only gate on manually supplied native-image evidence.

Not automatic optical detection. No image decoding, particle measurement, or PSD.
All scale values are nominal/projected; manual labels and edge profiles must be verified.
"""
import math

MAX_PIXELS=32_000_000  # explicit prototype resource ceiling, not optical limit
MAX_DIM=16384


def _num(v):
    try: return type(v) in (int,float) and math.isfinite(v)
    except OverflowError: return False
def _vec(v,n): return isinstance(v,(list,tuple)) and len(v)==n and all(_num(x) for x in v)


def edge_width(profile):
    """10–90% interpolated rise on a single native 1px-spaced straight profile.

    Conservative exploratory contrast floor of 64 gray levels, no clipping,
    monotonicity (no edge mixing); profiles must be supplied at correct locations.
    """
    if not isinstance(profile,(list,tuple)) or not 6<=len(profile)<=256 or not all(_num(v) and 0<=v<=255 for v in profile): return None
    p=list(profile)
    if p[0]>p[-1]: p.reverse()
    lo=(p[0]+p[1])/2; hi=(p[-1]+p[-2])/2
    if hi-lo<64 or min(p)<=0 or max(p)>=255 or any(a>b for a,b in zip(p,p[1:])): return None
    def cross(t):
        for i,(a,b) in enumerate(zip(p,p[1:])):
            if a<t<=b: return i+(t-a)/(b-a)
        return None
    a,b=cross(lo+.1*(hi-lo)),cross(lo+.9*(hi-lo))
    if a is None or b is None: return None
    return b-a


def _solve(a,b):
    # Normalized coordinates; partial pivoting with singularity guard.
    m=[list(row)+[v] for row,v in zip(a,b)]; n=len(b)
    for i in range(n):
        j=max(range(i,n),key=lambda j:abs(m[j][i]))
        if abs(m[j][i])<1e-10: raise ValueError('degenerate')
        m[i],m[j]=m[j],m[i];q=m[i][i];m[i]=[v/q for v in m[i]]
        for j in range(n):
            if i==j: continue
            q=m[j][i];m[j]=[x-q*y for x,y in zip(m[j],m[i])]
    return [row[-1] for row in m]


def _homography(src,dst):
    a=[];b=[]
    for (x,y),(u,v) in zip(src,dst):
        a.extend([[x,y,1,0,0,0,-u*x,-u*y],[0,0,0,x,y,1,-v*x,-v*y]])
        b.extend([u,v])
    return _solve(a,b)


def _map(h,x,y):
    a,b,c,d,e,f,g,k=h;z=g*x+k*y+1
    if z<=1e-9: raise ValueError('projection-horizon')
    return ((a*x+b*y+c)/z,(d*x+e*y+f)/z)


def _bounds(h,zone,tw,th,w,hh):
    """Conservative local singular-value bounds over a rectangular zone.

    For each Jacobian entry J=N(y or x)/z², bound numerator and denominator
    by rectangle extrema. Bound spectral perturbation from center using the
    Frobenius norm of entrywise intervals. This can reject valid perspective.
    """
    a,b,c,d,e,f,g,k=h;x,y,zw,zh=zone
    x0,x1=x/tw,(x+zw)/tw;y0,y1=y/th,(y+zh)/th
    corners=[(xx,yy) for xx in (x0,x1) for yy in (y0,y1)]
    z=[1+g*xx+k*yy for xx,yy in corners]
    if min(z)<=1e-9: raise ValueError('horizon')
    def numer(xx,yy):
        return [w/tw*((a*k-b*g)*yy+a-c*g),w/th*((b*g-a*k)*xx+b-c*k),
                hh/tw*((d*k-e*g)*yy+d-f*g),hh/th*((e*g-d*k)*xx+e-f*k)]
    xc,yc=(x0+x1)/2,(y0+y1)/2;zc=1+g*xc+k*yc
    center=[v/zc**2 for v in numer(xc,yc)]
    nums=list(zip(*(numer(xx,yy) for xx,yy in corners)))
    deviations=[]
    for q,mid in zip(nums,center):
        values=[p/zv**2 for p in (min(q),max(q)) for zv in (min(z),max(z))]
        deviations.append(max(abs(v-mid) for v in values))
    error=math.sqrt(sum(v*v for v in deviations))
    p,q,r,s=center
    frob=p*p+q*q+r*r+s*s;det=abs(p*s-q*r)
    upper=math.sqrt((frob+math.sqrt(max(0,frob*frob-4*det*det)))/2)
    lower=det/upper if upper else 0
    return max(0,lower-error),upper+error


def evaluate(evidence):
    """Fail-closed, return reasons + scale bounds, not a physical measurement."""
    reasons=[]; result={'eligible':False,'reasons':reasons,'min_px_per_mm':None,'max_px_per_mm':None}
    if not isinstance(evidence,dict): reasons.append('evidence');return result
    w,hh=evidence.get('width'),evidence.get('height')
    if type(w) is not int or type(hh) is not int or not (1<=w<=MAX_DIM and 1<=hh<=MAX_DIM and w*hh<=MAX_PIXELS):
        reasons.append('resource');return result
    try:
        dims=evidence.get('target_mm'); anchors=evidence.get('anchors_px'); zones=evidence.get('zones_mm')
        if not _vec(dims,2) or not all(25<v<=1000 for v in dims): raise ValueError()
        tw,th=dims
        if not isinstance(anchors,list) or len(anchors)!=4 or not all(_vec(p,2) and 0<=p[0]<w and 0<=p[1]<hh for p in anchors): raise ValueError()
        turns=[]
        for i in range(4):
            x,y=anchors[i];u,v=anchors[(i+1)%4];r,s=anchors[(i+2)%4]
            turns.append((u-x)*(s-v)-(v-y)*(r-u))
        if not all(t>1 for t in turns): raise ValueError()
        if not isinstance(zones,list) or len(zones)!=2 or not all(_vec(q,4) and q[2:]==[25,25] and q[0]>0 and q[1]>0 and q[0]+25<tw and q[1]+25<th for q in zones): raise ValueError()
        x,y,_,_=zones[0];u,v,_,_=zones[1]
        if not (x+25<u or u+25<x or y+25<v or v+25<y): raise ValueError()
        norm=[(p[0]/w,p[1]/hh) for p in anchors]; square=[(0,0),(1,0),(1,1),(0,1)]
        h=_homography(square,norm);inverse=_homography(norm,square)
        for p,q in zip(square,norm):
            if math.dist(_map(h,*p),q)>1e-7: raise ValueError()
        bounds=[_bounds(h,q,tw,th,w,hh) for q in zones]
        lo=min(x[0] for x in bounds);hi=max(x[1] for x in bounds)
        if not all(math.isfinite(x) for x in (lo,hi)) or lo<=0: raise ValueError()
        result.update(min_px_per_mm=lo,max_px_per_mm=hi)
        if lo<27-1e-8: reasons.append('resolution')
        if hi/lo>1.05+1e-10: reasons.append('geometry')
    except (ValueError,TypeError,ArithmeticError,IndexError):
        reasons.append('geometry'); return result
    checks=evidence.get('checks');seen=set(); segments=set()
    valid=isinstance(checks,list) and len(checks)==4
    if valid:
        try:
            for item in checks:
                side,axis=item['side'],item['axis']; p,q=item['a_px'],item['b_px'];length=item['length_mm']
                if type(side) is not int or side not in (0,1) or axis not in ('x','y') or (side,axis) in seen or not _num(length) or length<=0: raise ValueError()
                if not all(_vec(v,2) and 0<=v[0]<w and 0<=v[1]<hh for v in (p,q)): raise ValueError()
                seg=tuple(sorted((tuple(p),tuple(q))))
                if seg in segments or any(tuple(v)==tuple(a) for v in (p,q) for a in anchors): raise ValueError()
                seen.add((side,axis));segments.add(seg)
                uv=[_map(inverse,v[0]/w,v[1]/hh) for v in (p,q)]
                if not all(0<=a<=1 and 0<=b<=1 for a,b in uv): raise ValueError()
                phys=[(a*tw,b*th) for a,b in uv]; dx,dy=(phys[1][j]-phys[0][j] for j in (0,1))
                distance=math.hypot(dx,dy)
                # Checks must belong to their side, near its zone; not proof of independence.
                mid=((phys[0][0]+phys[1][0])/2,(phys[0][1]+phys[1][1])/2)
                centers=[(z[0]+12.5,z[1]+12.5) for z in zones]
                if math.dist(mid,centers[side])>=math.dist(mid,centers[1-side]): raise ValueError()
                if abs(distance/length-1)>.03+1e-10 or abs(dy if axis=='x' else dx)>length*.03: raise ValueError()
        except (KeyError,TypeError,ValueError,ArithmeticError,IndexError): valid=False
    if not valid or len(seen)!=4: reasons.append('scale-check')
    sides=evidence.get('sides')
    if not isinstance(sides,list) or len(sides)!=2: reasons.append('evidence');return result
    for s in sides:
        if not isinstance(s,dict): reasons.append('evidence');continue
        if s.get('coplanar_confirmed') is not True: reasons.append('evidence')
        if s.get('no_glare') is not True: reasons.append('lighting')
        if s.get('no_visible_defocus') is not True: reasons.append('focus')
        for field in ('profiles_x','profiles_y'):
            profiles=s.get(field)
            if not isinstance(profiles,list) or not 1<=len(profiles)<=64: reasons.append('focus');continue
            if any((v:=edge_width(p)) is None or v>2+1e-10 for p in profiles): reasons.append('focus')
        cov,unc,n=s.get('coverage'),s.get('uncertain_fraction'),s.get('resolved_count')
        if not _num(cov) or not .03<=cov<=.20: reasons.append('density')
        if not _num(unc) or not 0<=unc<=.10: reasons.append('ambiguity')
        if type(n) is not int or n<50 or n>w*hh: reasons.append('count')
    result['reasons']=list(dict.fromkeys(reasons));result['eligible']=not reasons
    return result

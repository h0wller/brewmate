"""Deterministic, research-only instance matching on a common native pixel grid.

No geometry or size inference: pixel metrics are not physical particle measurements.
Inputs are binary pixel-index sets (after native-coordinate mapping), not overlays.
"""
from collections import Counter, deque
from fractions import Fraction

MAX_PIXELS=1_048_576
MAX_INSTANCES=512
MAX_MASK_MEMBERSHIPS=4*MAX_PIXELS


def _pixels(mask,n):
    if not isinstance(mask,(set,frozenset)) or len(mask)>n or any(type(p) is not int or p<0 or p>=n for p in mask):
        raise ValueError('invalid native pixel mask')
    return set(mask)


def _masks(items,n):
    if not isinstance(items,dict) or len(items)>MAX_INSTANCES or any(not isinstance(k,str) or not 1<=len(k)<=64 for k in items):
        raise ValueError('invalid or oversized instance collection')
    total=0; out={}
    for key in sorted(items):
        mask=_pixels(items[key],n)
        if not mask: raise ValueError('empty instance mask')
        total+=len(mask)
        if total>MAX_MASK_MEMBERSHIPS: raise ValueError('mask membership budget exceeded')
        out[key]=mask
    return out


def _match(pids,tids,weights):
    """Successive shortest augmenting paths; exact rational costs, fixed traversal.

    Augment to maximum cardinality, minimizing negative IoU for each flow size.
    No greedy selection or float tie instability. Resource refusal is explicit.
    """
    n=len(pids);m=len(tids);source=0;sink=n+m+1
    graph=[[] for _ in range(sink+1)]; links=[]
    def add(u,v,cost):
        a=[v,len(graph[v]),1,cost];b=[u,len(graph[u]),0,-cost]
        graph[u].append(a);graph[v].append(b);return a
    zero=Fraction(0)
    for i in range(n): add(source,1+i,zero)
    for j in range(m): add(1+n+j,sink,zero)
    for (i,j),weight in sorted(weights.items()):
        edge=add(1+i,1+n+j,-weight);links.append((i,j,weight,edge))
    # SPFA on bounded residual graph. No negative cycles under optimal flow;
    # an explicit relaxation budget avoids an unbounded pathological run.
    work=0
    while True:
        dist=[None]*len(graph);parent=[None]*len(graph);dist[source]=zero
        queue=deque([source]);queued={source}
        while queue:
            u=queue.popleft();queued.remove(u)
            if u==sink: continue
            for k,e in enumerate(graph[u]):
                v,_,cap,cost=e
                work+=1
                if work>8_000_000: raise ValueError('matching work budget exceeded')
                if not cap or v==source: continue
                candidate=dist[u]+cost
                if dist[v] is None or candidate<dist[v]:
                    dist[v]=candidate;parent[v]=(u,k)
                    if v not in queued:queue.append(v);queued.add(v)
        if parent[sink] is None: break
        v=sink;steps=0
        while v!=source:
            u,k=parent[v];edge=graph[u][k];edge[2]=0;graph[v][edge[1]][2]=1;v=u
            steps+=1
            if steps>len(graph): raise ValueError('invalid residual path')
    return [(pids[i],tids[j],float(weight)) for i,j,weight,edge in links if edge[2]==0]


def _ratio(a,b): return a/b if b else None


def score_instances(predictions,truth,pixel_count,ignore=frozenset()):
    """Match one-to-one at IoU >= .5 on nonignored native pixels.

    Truth must be disjoint after ignore masking. Predictions may overlap or
    duplicate; these are not silently deduplicated. >50% ignored predictions
    are reported separately for instance metrics, but their known pixels
    remain in the foreground metrics. This provisional ignore policy requires
    freeze before scored R1. Empty denominators yield None, not perfect scores.
    Malformed/resource-limited inputs raise ValueError, not partial scores.
    """
    if type(pixel_count) is not int or not 1<=pixel_count<=MAX_PIXELS: raise ValueError('invalid pixel grid')
    ignore=_pixels(ignore,pixel_count)
    predictions=_masks(predictions,pixel_count);truth=_masks(truth,pixel_count)
    known_truth={k:v-ignore for k,v in truth.items()}; owner={}
    tids=list(known_truth)
    for j,key in enumerate(tids):
        mask=known_truth[key]
        if not mask: raise ValueError('truth has no known pixels')
        for p in mask:
            if p in owner: raise ValueError('overlapping truth masks')
            owner[p]=j
    known_pred={}; ignored=[]; foreground=set()
    for key,mask in predictions.items():
        known=mask-ignore; foreground.update(known)
        if 2*(len(mask)-len(known))>len(mask): ignored.append(key)
        else: known_pred[key]=known
    pids=list(known_pred);weights={}; overlaps=[]
    for i,key in enumerate(pids):
        mask=known_pred[key]
        counts=Counter(owner[p] for p in mask if p in owner)
        for j,count in sorted(counts.items()):
            denom=len(mask)+len(known_truth[tids[j]])-count
            if 2*count>=denom: weights[i,j]=Fraction(count,denom)
            overlaps.append((key,tids[j],count))
    matches=_match(pids,tids,weights);tp=len(matches);fp=len(pids)-tp;fn=len(tids)-tp
    truth_fg=set(owner);p_tp=len(foreground&truth_fg);p_fp=len(foreground-truth_fg);p_fn=len(truth_fg-foreground)
    return {'matches':matches,'tp':tp,'fp':fp,'fn':fn,'precision':_ratio(tp,tp+fp),'recall':_ratio(tp,tp+fn),
            'ignored_predictions':ignored,'ignored_pixels':len(ignore),'predicted_instances_total':len(predictions),'truth_instances':len(truth),
            'foreground_tp_pixels':p_tp,'foreground_fp_pixels':p_fp,'foreground_fn_pixels':p_fn,
            'foreground_precision':_ratio(p_tp,p_tp+p_fp),'foreground_recall':_ratio(p_tp,p_tp+p_fn),
            'foreground_iou':_ratio(p_tp,p_tp+p_fp+p_fn),'overlap_pixels':overlaps}

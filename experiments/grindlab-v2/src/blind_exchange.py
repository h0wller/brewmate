"""Development-only crop exchange. Structural binding, NOT independent custody.

The QA caller holds the pre-label scope and mapping commitments separately from
readers. Return only each reader's public package to that reader. Never send
private mapping, original capture, ledger, or other reader's submissions.
"""
import copy
import hashlib
import io
import math
import re
import secrets
from PIL import Image, ImageOps
from . import annotation_metrics as am, development_study as dev, manifest, phase_receipts as pr, tiles

ALIAS = re.compile(r'[a-f0-9]{32}')
MAX_EXCHANGE_BYTES = 192_000_000  # shared across two reader packages; provisional


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _alias(value):
    return isinstance(value,str) and ALIAS.fullmatch(value) is not None


def _calibration(plane,zone,box,eligible):
    x,y,u,v=box; a,b,c,d=zone
    # Pixel centers, matching the native coordinate convention; use the four
    # crop corner centers as correspondences. Express all mm relative to zone.
    corners=[]
    for px,py in ((x,y),(u-1,y),(u-1,v-1),(x,v-1)):
        m,n=plane(px,py);corners.append([m-a,n-b])
    pr._require(all(math.isfinite(z) for p in corners for z in p),'crop-calibration')
    return {'kind':'nominal-local-projective-not-physical-uncertainty',
            'crop_corners_zone_mm':corners,'zone_size_mm':[c-a,d-b],
            'optically_eligible':eligible}


def prepare_development(ledger,index,ledger_sha256,artifacts,layouts,roster,codebook_sha256,expected_scope_sha256,*,synthetic=False):
    """Replay acquisition and deliver exact EXIF-oriented native RGB crops.

    Return {readers:{a,b},private:{a,b}}. QA must retain the private mappings
    and independently freeze their digests BEFORE delivering the packages.
    No path I/O, no candidate access, no annotation input. Random aliases and
    independently shuffled orders conceal explicit allocation, not visual cues.
    """
    derived=dev.prelabel(ledger,index,ledger_sha256,artifacts,layouts,roster,codebook_sha256,synthetic=synthetic)
    scope=derived['scope'];pr._hash(scope,expected_scope_sha256,'scope-hash')
    contexts=scope['contexts']
    pr._require(0<len(contexts)<=pr.MAX_TILES,'crop-inventory')
    status={cid:r['status'] for rows in derived['disposition']['slots'].values() for r in rows for cid in r['contexts']}
    pr._keys(status,contexts,'crop-status-inventory')
    groups={}
    for cid,ctx in contexts.items():
        am._context(ctx);groups.setdefault(ctx['source_sha256'],[]).append((cid,ctx))
    crops={};total=0
    for h,group in groups.items():
        raw,ev=artifacts[h];pr._require(type(raw) is bytes and _sha(raw)==h,'crop-source-hash')
        w,height=group[0][1]['native_size']
        plane,zones,_,boxes=tiles._layout(ev,w,height,layouts[h]['paper_rects'])
        with Image.open(io.BytesIO(raw)) as im:
            im.load()
            with ImageOps.exif_transpose(im) as oriented, oriented.convert('RGB') as rgb:
                pr._require(rgb.size==(w,height),'crop-native-size')
                for cid,ctx in group:
                    side=ctx['side'];box=ctx['box'];size=am._context(ctx)
                    pr._require(list(boxes[side])==box and ctx['native_size']==[w,height],'crop-context')
                    # Fresh image discards EXIF, ICC, comments, DPI and filename.
                    # Pixel values are identical to the existing native RGB path.
                    with rgb.crop(tuple(box)) as crop, Image.frombytes('RGB',size,crop.tobytes()) as clean:
                        buf=io.BytesIO();clean.save(buf,format='PNG');data=buf.getvalue()
                    total+=2*len(data);pr._require(total<=MAX_EXCHANGE_BYTES,'crop-exchange-resource')
                    pr._require(status[cid] in ('labeled-eligible','labeled-capture-refused'),'crop-status')
                    crops[cid]=(data,{'crop_sha256':_sha(data),'size':list(size),'calibration':_calibration(plane,zones[side],box,status[cid]=='labeled-eligible')})
    readers={};private={};used=set()
    for role in ('a','b'):
        order=list(contexts);secrets.SystemRandom().shuffle(order)
        images={};mapping={};items=[]
        for cid in order:
            alias=secrets.token_hex(16)
            pr._require(alias not in used,'alias-collision');used.add(alias)
            data,record=crops[cid];items.append({'alias':alias,**copy.deepcopy(record)})
            images[alias]=data;mapping[alias]={'context_id':cid,'crop_sha256':record['crop_sha256']}
        public={'version':'blind-crops-v1','codebook_sha256':codebook_sha256,'items':items}
        readers[role]={'manifest':public,'images':images}
        private[role]={'version':'qa-blind-map-v1','scope_sha256':expected_scope_sha256,'role':role,
                       'manifest_sha256':am.digest(public),'mapping':mapping}
    return {'readers':readers,'private':private}


def verify_package(package,expected_manifest_sha256):
    """Verify exact public manifest and PNG bytes against QA's pinned digest."""
    try:
        pr._keys(package,('manifest','images'),'crop-package');doc=package['manifest']
        pr._hash(doc,expected_manifest_sha256,'crop-manifest-hash')
        pr._keys(doc,('version','codebook_sha256','items'),'crop-manifest')
        pr._require(doc['version']=='blind-crops-v1' and manifest._digest(doc['codebook_sha256']),'crop-manifest')
        items=doc['items'];pr._require(isinstance(items,list) and 0<len(items)<=pr.MAX_TILES,'crop-inventory')
        seen=set();total=0
        for row in items:
            pr._keys(row,('alias','crop_sha256','size','calibration'),'crop-item');a=row['alias']
            pr._require(_alias(a) and a not in seen,'crop-alias');seen.add(a)
            raw=package['images'][a];pr._require(type(raw) is bytes,'crop-bytes')
            total+=len(raw);pr._require(total<=MAX_EXCHANGE_BYTES,'crop-exchange-resource')
            pr._require(manifest._digest(row['crop_sha256']) and _sha(raw)==row['crop_sha256'],'crop-hash')
        pr._keys(package['images'],seen,'crop-image-inventory')
        return True
    except (ValueError,TypeError,KeyError,AttributeError,ArithmeticError,RecursionError):
        return False


def bind_submission(scope,expected_scope_sha256,mapping,expected_mapping_sha256,submission):
    """QA imports a role's exact alias set, pinned mapping and crop hashes.

    Rebuild canonical native annotations without moving any mask pixels. The
    caller must independently retain the expected mapping digest, and commit
    returned documents before disclosure. This does not authenticate the reader.
    """
    pr._hash(scope,expected_scope_sha256,'scope-hash');pr._hash(mapping,expected_mapping_sha256,'blind-map-hash')
    pr._keys(mapping,('version','scope_sha256','role','manifest_sha256','mapping'),'blind-map-contract')
    role=mapping['role'];contexts=scope['contexts'];entries=mapping['mapping']
    pr._require(mapping['version']=='qa-blind-map-v1' and mapping['scope_sha256']==expected_scope_sha256 and role in ('a','b') and manifest._digest(mapping['manifest_sha256']),'blind-map-scope')
    pr._require(isinstance(entries,dict) and len(entries)==len(contexts) and 0<len(entries)<=pr.MAX_TILES,'blind-map-inventory')
    pr._keys(submission,('version','manifest_sha256','annotations'),'blind-submission-contract')
    pr._require(submission['version']=='blind-submission-v1' and submission['manifest_sha256']==mapping['manifest_sha256'],'blind-submission-manifest')
    pr._keys(submission['annotations'],entries,'blind-submission-inventory');out={}
    for alias,row in entries.items():
        pr._keys(row,('context_id','crop_sha256'),'blind-map-item');cid=row['context_id']
        pr._require(_alias(alias) and cid in contexts and cid not in out and manifest._digest(row['crop_sha256']),'blind-map-item')
        ann=submission['annotations'][alias];pr._keys(ann,('crop_sha256','exhaustive','objects','ignore_runs'),'blind-label-contract')
        pr._require(ann['crop_sha256']==row['crop_sha256'],'blind-label-crop')
        ctx=contexts[cid];doc={'version':'annotation-v1','context':copy.deepcopy(ctx),'annotator_id':scope['roster'][role],
                             **copy.deepcopy({k:ann[k] for k in ('exhaustive','objects','ignore_runs')})}
        am._read(doc,am.digest(doc),ctx,True);out[cid]=doc
    pr._keys(out,contexts,'blind-context-inventory')
    return out

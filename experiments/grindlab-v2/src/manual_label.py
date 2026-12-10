"""Offline reader-side annotation editor, not evidence of independence.

Only the public blind crop package and independently received manifest digest
are inputs. No QA-private data, models, measurements or network access.
"""
import argparse
import copy
import io
import json
import math
import os
from pathlib import Path
import tempfile
from PIL import Image, ImageDraw
from . import annotation_metrics as am, blind_exchange as bx, metrics

CLASSES = ('isolated', 'touching-clear', 'ambiguous', 'below-floor', 'clipped',
           'noncoffee-chaff', 'unclassified-ignore')
COLORS = dict(zip(CLASSES, ('#25e575', '#00d7ff', '#ffbc00', '#f981ff', '#ff544e', '#e6e6e6', '#9369ff')))
MAX_VERTICES = 2048


def native_point(x,y,scale,w,h):
    """Map canvas coordinates (including scroll origin) to native pixel index."""
    if scale not in (1,2,4,8) or not math.isfinite(x) or not math.isfinite(y):
        raise ValueError('invalid display coordinates')
    x,y=math.floor(x/scale),math.floor(y/scale)
    return (x,y) if 0<=x<w and 0<=y<h else None


def _runs(pixels):
    out=[]
    for p in sorted(pixels):
        if out and sum(out[-1])==p:out[-1][1]+=1
        else:out.append([p,1])
    return out


def polygon_runs(points,w,h):
    """Pillow integer pixel-center vertices; inclusive rasterized boundary.

    This is manual polygon fill, not contour estimation. Preview and export
    use the same rasterized mask. No physical sizing or subpixel inference.
    """
    if not isinstance(points,(tuple,list)) or not 3<=len(points)<=MAX_VERTICES:
        raise ValueError('polygon requires 3–2048 vertices')
    if any(not isinstance(p,(tuple,list)) or len(p)!=2 or
           any(type(z) is not int for z in p) or not (0<=p[0]<w and 0<=p[1]<h) for p in points):
        raise ValueError('polygon vertices must be native pixels inside crop')
    pts=[tuple(p) for p in points]
    if len(set(pts))!=len(pts) or sum(x*v-y*u for (x,y),(u,v) in zip(pts,pts[1:]+pts[:1]))==0:
        raise ValueError('duplicate or degenerate polygon')
    with Image.new('1',(w,h)) as mask:
        ImageDraw.Draw(mask).polygon(pts,fill=1)
        return _runs(i for i,v in enumerate(mask.get_flattened_data()) if v)


def _validate_annotation(row,item):
    """Reuse the exact native RLE/class validator with a local-only context.

    The synthetic context below is never exported and never stands for an
    original source identity. QA binds the true context at import.
    """
    if not isinstance(row,dict) or set(row)!={'crop_sha256','exhaustive','objects','ignore_runs'} or row['crop_sha256']!=item['crop_sha256'] or type(row['exhaustive']) is not bool:
        raise ValueError('reader draft annotation contract')
    w,h=item['size'];ctx={'source_sha256':item['crop_sha256'],'evidence_sha256':'0'*64,
        'layout_sha256':'0'*64,'native_size':[w,h],'box':[0,0,w,h],'side':0}
    doc={'version':'annotation-v1','context':ctx,'annotator_id':'local-reader',
         'objects':row['objects'],'ignore_runs':row['ignore_runs'],'exhaustive':True}
    am._read(doc,am.digest(doc),ctx,True)


def _unique_keys(pairs):
    result={}
    for k,v in pairs:
        if k in result:raise ValueError('duplicate JSON key')
        result[k]=v
    return result


def read_json(path):
    with Path(path).open('rb') as f:raw=f.read(am.MAX_BYTES+1)
    if len(raw)>am.MAX_BYTES:raise ValueError('JSON resource limit')
    return json.loads(raw,object_pairs_hook=_unique_keys)


def save_new(path,doc):
    """Publish a complete file exclusively, never replace a saved draft.

    Requires local filesystem hard-link support; failure leaves the existing
    file unchanged. This is not authenticated or independent QA storage.
    """
    am.digest(doc);raw=json.dumps(doc,ensure_ascii=True,sort_keys=True,separators=(',',':'),allow_nan=False).encode('ascii')
    path=Path(path);tmp=None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
            tmp=f.name;f.write(raw);f.flush();os.fsync(f.fileno())
        os.link(tmp,path)
    finally:
        if tmp is not None:os.unlink(tmp)


def load_package(folder,expected_manifest_sha256):
    folder=Path(folder);manifest=read_json(folder/'manifest.json')
    # Check manifest commitment before trusting paths. Alias syntax excludes
    # traversal and public inventory excludes unexpected private documents.
    if am.digest(manifest)!=expected_manifest_sha256:raise ValueError('crop manifest hash')
    items=manifest.get('items') if isinstance(manifest,dict) else None
    if not isinstance(items,list) or not 0<len(items)<=48:raise ValueError('crop inventory')
    aliases=[r.get('alias') if isinstance(r,dict) else None for r in items]
    if not all(bx._alias(a) for a in aliases) or len(set(aliases))!=len(aliases):raise ValueError('crop alias')
    names={'manifest.json',*(a+'.png' for a in aliases)}
    if {p.name for p in folder.iterdir()}!=names:raise ValueError('public directory inventory')
    images={};total=0
    for a in aliases:
        p=folder/(a+'.png')
        with p.open('rb') as f:raw=f.read(bx.MAX_EXCHANGE_BYTES-total+1)
        total+=len(raw)
        if total>bx.MAX_EXCHANGE_BYTES:raise ValueError('crop resource limit')
        images[a]=raw
    p={'manifest':manifest,'images':images}
    if not bx.verify_package(p,expected_manifest_sha256):raise ValueError('public package integrity')
    return p


def write_public_package(folder,package,expected_manifest_sha256):
    """QA exports ONE public package to a new directory, without private data.

    This is filesystem delivery only, not a custody or access-control system.
    An I/O failure leaves an incomplete directory; never silently reuse it.
    """
    Editor(package,expected_manifest_sha256)  # checks the exact public PNGs
    folder=Path(folder);folder.mkdir(exist_ok=False)
    save_new(folder/'manifest.json',package['manifest'])
    for alias,raw in package['images'].items():
        with (folder/(alias+'.png')).open('xb') as f:f.write(raw)


class Editor:
    def __init__(self,package,expected_manifest_sha256,*,draft=None):
        if not bx.verify_package(package,expected_manifest_sha256):raise ValueError('public package integrity')
        self.manifest_sha256=expected_manifest_sha256
        self.items={r['alias']:copy.deepcopy(r) for r in package['manifest']['items']}
        self.images=dict(package['images']);self.rows={}
        for a,item in self.items.items():
            size=item['size']
            if not isinstance(size,list) or len(size)!=2 or not all(type(v) is int and 1<=v<=16384 for v in size) or math.prod(size)>metrics.MAX_PIXELS:
                raise ValueError('native crop dimensions')
            try:
                with Image.open(io.BytesIO(self.images[a])) as im:
                    if im.format!='PNG' or im.mode!='RGB' or list(im.size)!=size or getattr(im,'n_frames',1)!=1:
                        raise ValueError('crop PNG contract')
                    im.load()
            except (OSError,Image.DecompressionBombError) as e:raise ValueError('crop PNG decode') from e
            self.rows[a]={'crop_sha256':item['crop_sha256'],'exhaustive':False,'objects':[],'ignore_runs':[]}
        if draft is not None:
            if not isinstance(draft,dict) or set(draft)!={'version','manifest_sha256','annotations'} or draft['version']!='blind-draft-v1' or draft['manifest_sha256']!=self.manifest_sha256 or not isinstance(draft['annotations'],dict) or set(draft['annotations'])!=set(self.rows):
                raise ValueError('draft task mismatch')
            for a,row in draft['annotations'].items():_validate_annotation(row,self.items[a])
            self.rows=copy.deepcopy(draft['annotations'])

    def annotation(self,alias):return copy.deepcopy(self.rows[alias])

    def _replace(self,alias,row):
        _validate_annotation(row,self.items[alias]);self.rows[alias]=row

    def add_polygon(self,alias,cls,points):
        if cls not in CLASSES:raise ValueError('unknown annotation class')
        w,h=self.items[alias]['size'];runs=polygon_runs(points,w,h)
        row=self.annotation(alias);row['exhaustive']=False
        if cls=='unclassified-ignore':
            row['ignore_runs']=_runs(am._rle(row['ignore_runs'],w*h)|am._rle(runs,w*h));key=None
        else:
            used={o['id'] for o in row['objects']};i=1
            while f'p{i}' in used:i+=1
            key=f'p{i}';row['objects'].append({'id':key,'class':cls,'runs':runs})
        self._replace(alias,row);return key

    def remove_last(self,alias):
        row=self.annotation(alias)
        if not row['objects']:raise ValueError('no object to remove')
        row['objects'].pop();row['exhaustive']=False;self._replace(alias,row)

    def clear_ignore(self,alias):
        row=self.annotation(alias);row['ignore_runs']=[];row['exhaustive']=False;self._replace(alias,row)

    def complete(self,alias):
        row=self.annotation(alias);row['exhaustive']=True;self._replace(alias,row)

    def draft(self):
        doc={'version':'blind-draft-v1','manifest_sha256':self.manifest_sha256,'annotations':copy.deepcopy(self.rows)}
        am.digest(doc);return doc

    def export(self):
        if any(not row['exhaustive'] for row in self.rows.values()):raise ValueError('explicitly review every crop before export')
        doc=self.draft();doc['version']='blind-submission-v1';return doc


def build_window(editor):
    """Construct the local Tk window; caller runs its event loop."""
    import tkinter as tk
    from tkinter import ttk, filedialog, messagebox
    from PIL import ImageTk
    root=tk.Tk();root.title('Grind Lab — blind reader');root.geometry('1100x780')
    aliases=list(editor.items);index=0;points=[];scale=1;photo=None
    status=tk.StringVar();cls=tk.StringVar(value=CLASSES[0]);zoom=tk.StringVar(value='1')
    header=ttk.Label(root,textvariable=status,wraplength=1050);header.pack(fill='x',padx=8,pady=6)
    frame=ttk.Frame(root);frame.pack(fill='both',expand=True)
    canvas=tk.Canvas(frame,background='#222222',highlightthickness=0);canvas.grid(row=0,column=0,sticky='nsew')
    sy=ttk.Scrollbar(frame,orient='vertical',command=canvas.yview);sy.grid(row=0,column=1,sticky='ns')
    sx=ttk.Scrollbar(frame,orient='horizontal',command=canvas.xview);sx.grid(row=1,column=0,sticky='ew')
    canvas.configure(xscrollcommand=sx.set,yscrollcommand=sy.set);frame.rowconfigure(0,weight=1);frame.columnconfigure(0,weight=1)
    bar=ttk.Frame(root);bar.pack(fill='x',padx=8,pady=4)
    actions=ttk.Frame(root);actions.pack(fill='x',padx=8,pady=4)
    def current():return aliases[index]
    def guarded(fn):
        def run(*args):
            try:fn(*args)
            except (ValueError,OSError) as exc:messagebox.showerror('Cannot complete action',str(exc),parent=root)
        return run
    def redraw(reset=False):
        nonlocal photo,scale
        a=current();row=editor.annotation(a);w,h=editor.items[a]['size'];scale=int(zoom.get())
        # Avoid allocating a huge zoomed bitmap; display at most 16M pixels.
        if w*h*scale*scale>16_000_000:zoom.set('1');scale=1
        with Image.open(io.BytesIO(editor.images[a])) as im:
            with im.convert('RGB') as view:
                overlay=ImageDraw.Draw(view,'RGBA')
                for color,runs in [(COLORS[o['class']],o['runs']) for o in row['objects']]+[(COLORS['unclassified-ignore'],row['ignore_runs'])]:
                    rgb=tuple(int(color[i:i+2],16) for i in (1,3,5))+(115,)
                    for p,n in runs:
                        while n:
                            x,y=p%w,p//w;k=min(n,w-x);overlay.line((x,y,x+k-1,y),fill=rgb);p+=k;n-=k
                with view.resize((w*scale,h*scale),Image.Resampling.NEAREST) as shown:photo=ImageTk.PhotoImage(shown)
        canvas.delete('all');canvas.create_image(0,0,image=photo,anchor='nw');canvas.configure(scrollregion=(0,0,w*scale,h*scale))
        if reset:canvas.xview_moveto(0);canvas.yview_moveto(0)
        if points:
            coords=[v*scale+scale/2 for p in points for v in p]
            if len(points)>1:canvas.create_line(*coords,fill='#ffffff',width=2)
            for x,y in points:canvas.create_rectangle(x*scale,y*scale,x*scale+scale,y*scale+scale,outline='#fff')
        eligible=editor.items[a]['calibration'].get('optically_eligible') is True
        status.set(f'Crop {index+1}/{len(aliases)} | {len(row["objects"])} objects | '+('reviewed' if row['exhaustive'] else 'not reviewed')+(' | optical refusal: label visible regions only' if not eligible else '')+f' | vertices {len(points)}')
    def click(event):
        w,h=editor.items[current()]['size'];p=native_point(canvas.canvasx(event.x),canvas.canvasy(event.y),scale,w,h)
        if p is not None and p not in points and len(points)<MAX_VERTICES:
            x,y=p
            if points:
                u,v=points[-1];canvas.create_line(u*scale+scale/2,v*scale+scale/2,x*scale+scale/2,y*scale+scale/2,fill='#ffffff',width=2)
            points.append(p);canvas.create_rectangle(x*scale,y*scale,x*scale+scale,y*scale+scale,outline='#fff')
            status.set(status.get().rsplit(' | vertices ',1)[0]+f' | vertices {len(points)}')
    def pending():
        if points:raise ValueError('Finish or cancel the current polygon first')
    def navigate(delta):
        nonlocal index
        pending();index=max(0,min(len(aliases)-1,index+delta));redraw(True)
    def finish():
        editor.add_polygon(current(),cls.get(),points);points.clear();redraw()
    def cancel():points.clear();redraw()
    def remove():
        pending()
        if messagebox.askyesno('Remove','Remove last object?',parent=root):editor.remove_last(current());redraw()
    def clear():
        pending()
        if messagebox.askyesno('Remove','Clear all unclassified ignore regions?',parent=root):editor.clear_ignore(current());redraw()
    def complete():
        pending()
        if messagebox.askyesno('Review complete','I reviewed this entire crop under the assigned codebook, including ambiguous regions. Mark exhaustive?',parent=root):editor.complete(current());redraw()
    def save(final):
        pending();doc=editor.export() if final else editor.draft()
        p=filedialog.asksaveasfilename(parent=root,defaultextension='.json',initialfile='submission.json' if final else 'draft.json')
        if p:save_new(p,doc);messagebox.showinfo('Saved','New file saved. Existing files are never overwritten.',parent=root)
    def close():
        if messagebox.askyesno('Close','Close editor? Unsaved edits will be lost.',parent=root):root.destroy()
    canvas.bind('<Button-1>',guarded(click));root.protocol('WM_DELETE_WINDOW',close)
    ttk.Label(bar,text='Class:').pack(side='left');ttk.Combobox(bar,textvariable=cls,values=CLASSES,state='readonly',width=22).pack(side='left')
    ttk.Label(bar,text='Zoom:').pack(side='left',padx=(8,0));z=ttk.Combobox(bar,textvariable=zoom,values=('1','2','4','8'),state='readonly',width=4);z.pack(side='left');z.bind('<<ComboboxSelected>>',guarded(lambda _:redraw()))
    for label,fn in [('Finish polygon',finish),('Cancel polygon',cancel),('Remove last',remove),('Clear ignore',clear)]:ttk.Button(bar,text=label,command=guarded(fn)).pack(side='left',padx=2)
    for label,fn in [('Previous',lambda:navigate(-1)),('Next',lambda:navigate(1)),('Mark reviewed',complete),('Save new draft',lambda:save(False)),('Export submission',lambda:save(True))]:ttk.Button(actions,text=label,command=guarded(fn)).pack(side='left',padx=2)
    ttk.Label(root,text='Manual visible contours only. Follow QA codebook; do not infer hidden particles. Save a draft before closing.',wraplength=1050).pack(fill='x',padx=8,pady=5)
    redraw(True);return root


def launch(editor):
    build_window(editor).mainloop()


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('folder');p.add_argument('--manifest-sha256',required=True,help='expected commitment received separately from QA');p.add_argument('--draft');args=p.parse_args()
    editor=Editor(load_package(args.folder,args.manifest_sha256),args.manifest_sha256,draft=read_json(args.draft) if args.draft else None);launch(editor)


if __name__=='__main__':main()

import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { adjustCrop, type CropGesture, fullLabelCrop, validLabelCrop, minCropFraction, type LabelCrop } from '../ai/labelCrop'

export function LabelCropEditor({ src, crop, en, onCancel, onRead, experimental }: {
  src: string; crop?: LabelCrop; en: boolean
  onCancel: () => void; onRead: (crop: LabelCrop, titleOnly?: boolean) => void
  experimental?: { label: string; onRead: (crop: LabelCrop) => void }
}) {
  const id = useId()
  const stage = useRef<HTMLDivElement>(null)
  const dragging = useRef<{pointer:number;mode:CropGesture;start:{x:number;y:number};previous:LabelCrop} | null>(null)
  const [selection,setSelection] = useState(crop ?? fullLabelCrop)
  const [keyboardUsed,setKeyboardUsed] = useState(false)
  const [aspect,setAspect] = useState(1)
  const ratio = aspect * selection.w / selection.h
  const latest = useRef(selection)
  useEffect(()=>{stage.current?.focus()},[])
  const set = (next:LabelCrop) => { latest.current=next;setSelection(next) }
  const point = (e:PointerEvent<HTMLDivElement>) => {
    const r=e.currentTarget.getBoundingClientRect()
    return {x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height}
  }
  return <section className="label-crop-editor" aria-labelledby={id}>
    <h3 id={id}>{en ? 'Select the label' : 'Выдели этикетку'}</h3>
    <p className="small">{en ? 'Drag to select. Move the frame or pull its corners.' : 'Обведи текст. Потяни за угол, чтобы изменить размер, или за середину, чтобы сдвинуть рамку.'}</p>
    <div className="label-crop-stage" ref={stage} tabIndex={0} aria-label={en ? 'Photo crop area' : 'Область обрезки фото'} aria-describedby={id + '-keyboard'}
      onPointerDown={e=>{
        if(e.button!==0 || dragging.current) return
        e.currentTarget.setPointerCapture(e.pointerId)
        const at=point(e)
        const corner = (e.target as HTMLElement).dataset.corner as CropGesture | undefined
        const previous = latest.current
        const {x,y,w,h} = previous
        const inside = (w < 1 || h < 1) && at.x >= x && at.x <= x+w && at.y >= y && at.y <= y+h
        const mode = corner ?? (inside ? 'move' : 'draw')
        dragging.current={pointer:e.pointerId,start:at,previous,mode}
      }}
      onPointerMove={e=>{
        const d=dragging.current
        if(d?.pointer===e.pointerId) set(adjustCrop(d.previous,d.mode,d.start,point(e)))
      }}
      onPointerUp={e=>{
        const d=dragging.current
        if(d?.pointer!==e.pointerId)return
        const next=adjustCrop(d.previous,d.mode,d.start,point(e))
        dragging.current=null
        set(validLabelCrop(next)?next:d.previous)
      }}
      onPointerCancel={e=>{
        const d=dragging.current
        if(d?.pointer===e.pointerId){dragging.current=null;set(d.previous)}
      }}
      onKeyDown={e=>{
        const delta=e.key==='ArrowLeft'?[-1,0]:e.key==='ArrowRight'?[1,0]:e.key==='ArrowUp'?[0,-1]:e.key==='ArrowDown'?[0,1]:null
        if(e.key==='Home'){e.preventDefault();setKeyboardUsed(true);set(fullLabelCrop);return}
        if(!delta)return
        e.preventDefault()
        setKeyboardUsed(true)
        const {x,y,w,h}=latest.current, step=0.025
        if(e.shiftKey){
          set({x,y,w:Math.min(1-x,Math.max(minCropFraction,w+delta[0]*step)),h:Math.min(1-y,Math.max(minCropFraction,h+delta[1]*step))})
        }else{
          set({x:Math.min(1-w,Math.max(0,x+delta[0]*step)),y:Math.min(1-h,Math.max(0,y+delta[1]*step)),w,h})
        }
      }}>
      <img src={src} onLoad={e=>setAspect(e.currentTarget.naturalWidth/e.currentTarget.naturalHeight)} alt={en ? 'Selected photo' : 'Фото для обрезки'} draggable={false}/>
      <span className="label-crop-selection" aria-hidden="true" style={{left:selection.x*100+'%',top:selection.y*100+'%',width:selection.w*100+'%',height:selection.h*100+'%'}}>
        {['nw','ne','se','sw'].map(corner => <span key={corner} data-corner={corner}/>)}
      </span>
    </div>
    {validLabelCrop(selection) && selection.w < 0.9 && <div className="crop-detail" aria-hidden="true"
      style={{width:`min(100%, ${ratio*110}px)`,aspectRatio:ratio}}>
      <img src={src} alt="" style={{width:100/selection.w+'%',height:100/selection.h+'%',
        left:-100*selection.x/selection.w+'%',top:-100*selection.y/selection.h+'%'}}/>
    </div>}
    <p id={id + '-keyboard'} className={keyboardUsed ? 'label-crop-keyboard small shown' : 'label-crop-keyboard small'}>{en ? 'Keyboard: arrows move, Shift + arrows resize, Home resets.' : 'Клавиатура: стрелки — двигать, Shift + стрелки — менять размер, Home — сброс.'}</p>
    <button type="button" className="btn" disabled={!validLabelCrop(selection)} onClick={()=>onRead(selection)}>{en ? 'Read selected area' : 'Прочитать выделенное'}</button>
    <button type="button" className="btn secondary" disabled={!validLabelCrop(selection)} onClick={()=>onRead(selection,true)}>
      {en ? 'Read one line as the name' : 'Прочитать строку как название'}
    </button>
    {experimental && <button type="button" className="btn secondary" disabled={!validLabelCrop(selection)} onClick={()=>experimental.onRead(selection)}>{experimental.label}</button>}
    <div className="compact-bag-inline">
      <button type="button" className="linkBtn" onClick={()=>set(fullLabelCrop)}>{en ? 'Whole photo' : 'Всё фото'}</button>
      <button type="button" className="linkBtn" onClick={onCancel}>{en ? 'Back' : 'Назад'}</button>
    </div>
  </section>
}

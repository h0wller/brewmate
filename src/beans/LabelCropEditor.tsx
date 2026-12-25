import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { cropFromPoints, fullLabelCrop, validLabelCrop, minCropFraction, type LabelCrop } from '../ai/labelCrop'

export function LabelCropEditor({ src, crop, en, onCancel, onRead }: {
  src: string; crop?: LabelCrop; en: boolean
  onCancel: () => void; onRead: (crop: LabelCrop) => void
}) {
  const id = useId()
  const stage = useRef<HTMLDivElement>(null)
  const dragging = useRef<{pointer:number;start:{x:number;y:number};previous:LabelCrop} | null>(null)
  const [selection,setSelection] = useState(crop ?? fullLabelCrop)
  const [keyboardUsed,setKeyboardUsed] = useState(false)
  const latest = useRef(selection)
  useEffect(()=>{stage.current?.focus()},[])
  const set = (next:LabelCrop) => { latest.current=next;setSelection(next) }
  const point = (e:PointerEvent<HTMLDivElement>) => {
    const r=e.currentTarget.getBoundingClientRect()
    return {x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height}
  }
  return <section className="label-crop-editor" aria-labelledby={id}>
    <h3 id={id}>{en ? 'Select the label' : 'Выдели этикетку'}</h3>
    <p className="small">{en ? 'Drag around the text you want to read.' : 'Проведи рамкой вокруг нужного текста.'}</p>
    <div className="label-crop-stage" ref={stage} tabIndex={0} aria-label={en ? 'Photo crop area' : 'Область обрезки фото'} aria-describedby={id + '-keyboard'}
      onPointerDown={e=>{
        if(e.button!==0 || dragging.current) return
        e.currentTarget.setPointerCapture(e.pointerId)
        const at=point(e)
        dragging.current={pointer:e.pointerId,start:at,previous:latest.current}
        set(cropFromPoints(at,at))
      }}
      onPointerMove={e=>{
        const d=dragging.current
        if(d?.pointer===e.pointerId) set(cropFromPoints(d.start,point(e)))
      }}
      onPointerUp={e=>{
        const d=dragging.current
        if(d?.pointer!==e.pointerId)return
        const next=cropFromPoints(d.start,point(e))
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
      <img src={src} alt={en ? 'Selected photo' : 'Фото для обрезки'} draggable={false}/>
      <span className="label-crop-selection" aria-hidden="true" style={{left:selection.x*100+'%',top:selection.y*100+'%',width:selection.w*100+'%',height:selection.h*100+'%'}} />
    </div>
    <p id={id + '-keyboard'} className={keyboardUsed ? 'label-crop-keyboard small shown' : 'label-crop-keyboard small'}>{en ? 'Keyboard: arrows move, Shift + arrows resize, Home resets.' : 'Клавиатура: стрелки — двигать, Shift + стрелки — менять размер, Home — сброс.'}</p>
    <button type="button" className="btn" disabled={!validLabelCrop(selection)} onClick={()=>onRead(selection)}>{en ? 'Read selected area' : 'Прочитать выделенное'}</button>
    <div className="compact-bag-inline">
      <button type="button" className="linkBtn" onClick={()=>set(fullLabelCrop)}>{en ? 'Whole photo' : 'Всё фото'}</button>
      <button type="button" className="linkBtn" onClick={onCancel}>{en ? 'Back' : 'Назад'}</button>
    </div>
  </section>
}

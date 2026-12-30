import {useId,useState} from 'react'
import {compareEspressoTrial,type EspressoTrial,type EspressoTrialComparison,type EspressoTrialInput} from './comparison'

const format=(n:number,digits=1)=>n.toFixed(digits).replace('.',',')
const fields=[['dose','Доза второй чашки, г'],['beverage','Выход второй чашки, г'],['seconds','Время второй чашки, с'],['tds','TDS второй чашки, %']] as const
const sharpness=[['less','Меньше'],['same','Так же'],['more','Больше'],['unknown','Не знаю']] as const
const pleasant=[['preserved','Сохранились'],['lost','Стали хуже'],['unknown','Не знаю']] as const

export function EspressoTrialComparisonForm({baseline}:{baseline:EspressoTrial}){
  const id=useId()
  const [values,setValues]=useState<Omit<EspressoTrialInput,'now'>>({dose:'',beverage:'',seconds:'',tds:'',conditions:false,sharpness:null,pleasant:null})
  const [result,setResult]=useState<EspressoTrialComparison|null>(null)
  function change<K extends keyof typeof values>(key:K,value:typeof values[K]){
    const facts=key==='dose'||key==='beverage'||key==='seconds'||key==='tds'
    setValues(previous=>({...previous,[key]:value,...(facts?{conditions:false,sharpness:null,pleasant:null}:{})}))
    setResult(null)
  }
  return <details className="card espresso-result espresso-compare">
    <summary>Сравнить пробную чашку</summary>
    <form className="espresso-form espresso-compare-form" aria-labelledby={id+'-heading'} onSubmit={event=>{event.preventDefault();setResult(compareEspressoTrial(baseline,{...values,now:Date.now()}))}}>
      <h2 id={id+'-heading'}>Пробная чашка</h2>
      <p className="small">Исходная: {format(baseline.doseG)} г кофе → {format(baseline.baselineG)} г напитка. Предложенная проба: {format(baseline.targetG)} г выхода. Введи фактический результат. Для этой пробы выход должен быть больше исходного, не выше предложенного.</p>
      {fields.map(([key,label])=><div className="espresso-field" key={key}>
        <label htmlFor={id+key}>{label}</label>
        <input id={id+key} className="input" type="text" inputMode="decimal" name={key} autoComplete="off" required={key==='dose'||key==='beverage'} value={values[key]} onChange={event=>change(key,event.target.value)}/>
      </div>)}
      <label className="espresso-check" htmlFor={id+'-conditions'}><input id={id+'-conditions'} type="checkbox" name="conditions" aria-describedby={id+'-conditions-hint'} checked={values.conditions} onChange={event=>change('conditions',event.target.checked)}/>Условия сопоставимы</label>
      <p className="small" id={id+'-conditions-hint'}>То же зерно, вода, доза, помол, оборудование, давление, температура и подготовка. Сравнил вкус при похожей температуре чашек.</p>
      <fieldset className="espresso-choices">
        <legend>Неприятная резкость второй чашки</legend>
        {sharpness.map(([value,label])=><label key={value} className="espresso-check"><input type="radio" name={id+'-sharpness'} value={value} checked={values.sharpness===value} onChange={()=>change('sharpness',value)}/>{label}</label>)}
      </fieldset>
      <fieldset className="espresso-choices">
        <legend>Приятные свойства исходной чашки</legend>
        {pleasant.map(([value,label])=><label key={value} className="espresso-check"><input type="radio" name={id+'-pleasant'} value={value} checked={values.pleasant===value} onChange={()=>change('pleasant',value)}/>{label}</label>)}
      </fieldset>
      <button className="btn" type="submit">Оценить пробу</button>
    </form>
    <div role="status" aria-label="Результат сравнения">
      {result&&<>
        {result.actualOutputG!==null&&<dl className="espresso-facts">
          <dt>Фактический выход</dt><dd>{format(baseline.baselineG)} → {format(result.actualOutputG)} г</dd>
          {baseline.tds!==null&&result.tds!==null&&<><dt>TDS</dt><dd>{format(baseline.tds,2)} → {format(result.tds,2)} %</dd></>}
          {baseline.ey!==null&&result.ey!==null&&<><dt>Расчётный EY</dt><dd>{format(baseline.ey)} → {format(result.ey)} %</dd></>}
          {baseline.seconds!==null&&result.seconds!==null&&<><dt>Время</dt><dd>{format(baseline.seconds)} → {format(result.seconds)} с</dd></>}
        </dl>}
        <p>{result.message}</p>
        <p className="small">Пока оценка временная. В журнал и память ничего не записано.</p>
      </>}
    </div>
  </details>
}

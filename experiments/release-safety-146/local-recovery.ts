// #146 disposable recovery-only bootstrap. Deliberately no writable App
// import or positive activation path. A marker cannot establish authority
// over a concurrently writable legacy profile; this is NOT a migration.
import { downloadText } from './download'

const keys=['brewmate.recipes.v1','brewmate.logs.v1','brewmate.deleted.v1','brewmate.extraction-records.v1'] as const
const protectedKeys=keys.map(key=>'qa146.protected.'+key)
const marker='qa146.protected.admission-v1'
function readRecovery(){
  const legacy=Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)]))
  const protectedCopy=Object.fromEntries(protectedKeys.map(key=>[key,localStorage.getItem(key)]))
  return {format:'qa146-raw-recovery-v1',legacy,protected:protectedCopy,admission:localStorage.getItem(marker)}
}

export function mountRecoveryOnly():void{
  const root=document.getElementById('root')
  if(!root)throw Error('Missing recovery mount')
  const main=document.createElement('main')
  main.className='card'
  const heading=document.createElement('h1')
  heading.textContent='Защищённое хранилище не готово'
  const reason=document.createElement('p')
  try{
    const snapshot=readRecovery()
    const present=Object.values(snapshot.protected).filter(value=>value!==null).length
    reason.textContent=present!==protectedKeys.length
      ? 'Защищённая копия отсутствует или неполна. Исходные данные не изменены.'
      : 'Подтверждённая активация отсутствует. Один маркер не подтверждает целостность исходного состояния.'
  }catch{
    reason.textContent='Не удалось прочитать хранилище. Запись отключена.'
  }
  const note=document.createElement('p')
  note.textContent='Это экспериментальный режим восстановления. Запись отключена до проверки активации. Выгрузка содержит исходные строки четырёх коллекций обеих копий, а не полную резервную копию. Данные не объединяются автоматически.'
  const button=document.createElement('button')
  button.type='button'
  button.className='btn secondary'
  button.textContent='Скачать исходные данные'
  const status=document.createElement('p')
  status.setAttribute('role','status')
  button.addEventListener('click',()=>{
    try{
      // Read fresh raw strings only from the fixed allowlist. No credentials,
      // implicit parsing, defaults, repairs, writes or token export.
      const snapshot=readRecovery()
      downloadText('brewmate-qa146-raw-recovery.json',JSON.stringify(snapshot))
      status.textContent='Выгрузка исходных данных подготовлена.'
    }catch{
      status.textContent='Не удалось выгрузить исходные данные. Сохраните этот профиль; запись остаётся отключённой.'
    }
  })
  main.append(heading,reason,note,button,status)
  root.replaceChildren(main)
}

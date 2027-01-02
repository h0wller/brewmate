import {append,type Action} from "../../src/bagLedger"
export {append,recover,replay} from "../../src/bagLedger"
export function commit(db:IDBDatabase, action:Action|null):Promise<void>{
  if(action===null)return Promise.resolve()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('history','readwrite')
    const store=tx.objectStore('history')
    const read=store.get('all')
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error??Error('Inventory conflict'))
    read.onsuccess=()=>{
      try{
        const before=read.result===undefined?[]:read.result
        const after=append(before,action)
        if(after!==before)store.put(after,'all')
      }catch{tx.abort()}
    }
  })
}

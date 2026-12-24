import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { mkdtemp, writeFile, rm, readFile, utimes } from 'node:fs/promises'
import { createPairingFileStore } from './pairingFileStore'
import { createPairingService } from './pairing'
const fail = vi.hoisted(() => ({ session: '', enabled: false, afterLink: false }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, async writeFile(path: Parameters<typeof actual.writeFile>[0], ...args: [Parameters<typeof actual.writeFile>[1], Parameters<typeof actual.writeFile>[2]]) {
    if (fail.enabled && typeof path === 'string' && (path === fail.session ||
      (dirname(path) === dirname(fail.session) && basename(path).startsWith('.' + basename(fail.session, '.json') + '.')))) {
      // Model a real partial file left by a write error, not merely a failed call.
      await actual.writeFile(path, 'partial', args[1])
      throw Object.assign(new Error('simulated ENOSPC'), { code: 'ENOSPC' })
    }
    return actual.writeFile(path, ...args)
  }, async link(oldPath: Parameters<typeof actual.link>[0], newPath: Parameters<typeof actual.link>[1]) {
    await actual.link(oldPath, newPath)
    if (fail.afterLink && newPath === fail.session) throw new Error('simulated loss after durable publication')
  } }
})
const dirs: string[] = []
afterEach(async () => { fail.enabled=false; fail.afterLink=false; for(const dir of dirs.splice(0)) await rm(dir,{recursive:true,force:true}) })
const admission = 'a'.repeat(32), id = 'b'.repeat(32), host = 'c'.repeat(32)
const digest = createHash('sha256').update(admission).digest('hex')
const t = 1000000, updated_at = new Date(t).toISOString()
const body = {id,data:{recipes:[]},updated_at}
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(),'bm431-probe-')); dirs.push(dir)
  await writeFile(join(dir,'.admissions.json'), JSON.stringify({[digest]:{usedAt:null}}))
  const create = (clock=t) => createPairingService({store:createPairingFileStore({dir,now:()=>clock}),now:()=>clock})
  return {dir,create}
}
it('does not burn admission if actual session write fails', async()=>{
  const {dir,create}=await fixture()
  fail.session=join(dir,id+'.json'); fail.enabled=true
  await expect(create().publish(host,admission,body)).rejects.toThrow('simulated ENOSPC')
  fail.enabled=false
  expect(await create().read(id,host)).toMatchObject({status:404})
  expect(JSON.parse(await readFile(join(dir,'.admissions.json'),'utf8'))[digest].usedAt).toBeNull()
  expect((await create().publish(host,admission,body)).status).toBe(201)
})
it('does not report 201 for an expired exact replay',async()=>{
  const {create}=await fixture()
  expect((await create().publish(host,admission,body)).status).toBe(201)
  expect((await create(t+86400000).publish(host,admission,body)).status).not.toBe(201)
})
it('does not accept an altered current snapshot as original replay',async()=>{
  const {create}=await fixture(), svc=create()
  expect((await svc.publish(host,admission,body)).status).toBe(201)
  const altered={id,data:{recipes:[{id:'new'}]},updated_at:new Date(t+1).toISOString()}
  expect((await svc.update(id,host,altered,updated_at)).status).toBe(200)
  expect((await svc.publish(host,admission,altered)).status).toBe(409)
})

it('keeps consumption after replacement, restart and TTL sweep without retaining the snapshot', async()=>{
  const {create,dir}=await fixture()
  expect((await create().publish(host,admission,body)).status).toBe(201)
  const altered={id,data:{recipes:[{id:'new'}]},updated_at:new Date(t+1).toISOString()}
  expect((await create().update(id,host,altered,updated_at)).status).toBe(200)
  const store=createPairingFileStore({dir,now:()=>t+86400001})
  expect(await store.sweep()).toBe(1)
  expect(await store.read(id)).toBeNull()
  expect((await create(t+86400002).publish(host,admission,{...body,id:'d'.repeat(32)})).status).toBe(403)
})

it('an interruption after the exclusive publication is recoverable, not a second admission', async()=>{
  const {create,dir}=await fixture()
  fail.session=join(dir,id+'.json'); fail.afterLink=true
  await expect(create().publish(host,admission,body)).rejects.toThrow('simulated loss after durable publication')
  fail.afterLink=false
  const restarted=create()
  expect((await restarted.read(id,host)).status).toBe(200)
  expect((await restarted.publish(host,admission,body)).status).toBe(201)
  expect((await restarted.publish(host,admission,{...body,id:'d'.repeat(32)})).status).toBe(403)
})

it('does not re-enable unknown consumption after sweeping a corrupt old witness', async()=>{
  const {create,dir}=await fixture()
  const corrupt=join(dir,'f'.repeat(32)+'.json')
  await writeFile(corrupt,'partial')
  await utimes(corrupt,new Date(0),new Date(0))
  const store=createPairingFileStore({dir,now:()=>t+86400001})
  expect(await store.sweep()).toBe(1)
  expect((await create(t+86400002).publish(host,admission,body)).status).toBe(403)
})

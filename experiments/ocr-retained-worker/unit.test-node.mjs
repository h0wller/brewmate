import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRetainedReader} from './retained.mjs'
const deferred=()=>Promise.withResolvers();
const fake=(text=x=>x)=>({
 configure:async()=>{},
 recognize:async x=>({data:{text:text(x)}}),
 term:0, terminate(){this.term++;return Promise.resolve()}
});
const tick=()=>new Promise(r=>setTimeout(r,0));
test('reuse exactly one sequential handle, exact current results, dispose once',async()=>{
 const w=fake(),r=createRetainedReader({factory:async()=>w});
 assert.equal((await r.read('A')).text,'A');
 const b=await r.read('B');assert.equal(b.text,'B');assert(b.reused);assert.equal(r.status().created,1);
 assert.equal((await r.read('A')).text,'A');
 await r.dispose();await r.dispose();assert.equal(w.term,1);await assert.rejects(r.read('A'),/CLOSED/)
});
test('concurrency BUSY cannot attach to or cancel active request',async()=>{
 const gate=deferred(),started=deferred(),w=fake();w.recognize=()=>{started.resolve();return gate.promise}
 const r=createRetainedReader({factory:async()=>w});const a=r.read('A');await started.promise;
 await assert.rejects(r.read('B'),/BUSY/);gate.resolve({data:{text:'A'}});assert.equal((await a).text,'A');
 assert.equal(r.status().created,1);await r.dispose()
});
test('already aborted signal creates no worker',async()=>{
 const c=new AbortController();c.abort();let n=0;const r=createRetainedReader({factory:async()=>{n++;return fake()}});
 await assert.rejects(r.read('A',c.signal),{name:'AbortError'});assert.equal(n,0)
});
test('abort during unresolved init; late handle terminated, new generation healthy',async()=>{
 const gate=deferred(),old=fake(),fresh=fake();let n=0;
 const r=createRetainedReader({factory:()=>++n===1?gate.promise:Promise.resolve(fresh)});
 const c=new AbortController(),a=r.read('old',c.signal);c.abort();
 await assert.rejects(a,{name:'AbortError'});assert.equal(r.status().current,null);
 assert.deepEqual(r.status().pendingRetired,[1]);
 const x=await r.read('fresh');assert.equal(x.text,'fresh');assert.equal(x.generation,2);
 gate.resolve(old);await tick();assert.equal(old.term,1);assert.equal(fresh.term,0);
 assert.equal(r.status().current,2);assert.deepEqual(r.status().pendingRetired,[]);
 await r.dispose();assert.equal(fresh.term,1)
});
test('abort after configure sent but unresolved terminates, stale completion cannot publish',async()=>{
 const gate=deferred(),s=deferred(),old=fake(),fresh=fake();old.configure=()=>{s.resolve();return gate.promise}
 let n=0;const r=createRetainedReader({factory:async()=>++n===1?old:fresh});
 const c=new AbortController(),a=r.read('old',c.signal);await s.promise;c.abort();
 await assert.rejects(a,{name:'AbortError'});assert.equal(old.term,1);
 assert.equal((await r.read('fresh')).text,'fresh');
 gate.resolve();await tick();assert.equal(old.term,1);assert.equal(r.status().current,2);await r.dispose()
});
test('abort actual recognize promise; late result rejected, retry gets fresh handle',async()=>{
 const gate=deferred(),s=deferred(),old=fake(),fresh=fake();old.recognize=()=>{s.resolve();return gate.promise}
 let n=0;const r=createRetainedReader({factory:async()=>++n===1?old:fresh});
 const c=new AbortController(),a=r.read('old',c.signal);await s.promise;c.abort();
 await assert.rejects(a,{name:'AbortError'});assert.equal(old.term,1);assert.equal((await r.read('fresh')).text,'fresh');
 gate.resolve({data:{text:'WRONG'}});await tick();assert.equal((await r.read('third')).text,'third');await r.dispose()
});
test('deadline timeout destroys loaded worker; next healthy',async()=>{
 const old=fake(),fresh=fake();old.recognize=()=>new Promise(()=>{});
 let n=0;const r=createRetainedReader({factory:async()=>++n===1?old:fresh,timeoutMs:20});
 const keep=setTimeout(()=>{},250);
 try{await assert.rejects(r.read('old'),{name:'TimeoutError'});assert.equal(old.term,1);assert.equal((await r.read('fresh')).text,'fresh')}
 finally{clearTimeout(keep);await r.dispose()}
});
test('action error callback invalidates current; old callback cannot affect next',async()=>{
 const callbacks=[],old=fake(),fresh=fake(),gate=deferred(),s=deferred();
 old.recognize=()=>{s.resolve();return gate.promise};
 const r=createRetainedReader({factory:async cb=>{callbacks.push(cb);return callbacks.length===1?old:fresh}});
 const a=r.read('old');await s.promise;callbacks[0]('WORKER_ERROR');
 await assert.rejects(a,/WORKER_ERROR/);assert.equal(old.term,1);assert.equal((await r.read('fresh')).text,'fresh');
 callbacks[0]('OLD_LATE_ERROR');assert.equal((await r.read('again')).text,'again');assert.equal(fresh.term,0);await r.dispose()
});
test('idle native failure retires current and detaches listener; next healthy',async()=>{
 const old=fake(),fresh=fake();let native,detached=0,n=0;
 old.subscribeFailure=cb=>{native=cb;return()=>detached++}
 const r=createRetainedReader({factory:async()=>++n===1?old:fresh});
 await r.read('A');native('NATIVE');await tick();assert.equal(old.term,1);assert.equal(detached,1);
 assert.equal((await r.read('B')).text,'B');assert.equal(r.status().created,2);await r.dispose()
});
test('recognize rejection invalidates worker, next fresh',async()=>{
 const old=fake(),fresh=fake();old.recognize=async()=>{throw Error('BAD IMAGE')};let n=0;
 const r=createRetainedReader({factory:async()=>++n===1?old:fresh});
 await assert.rejects(r.read('A'),/BAD IMAGE/);assert.equal(old.term,1);assert.equal((await r.read('B')).text,'B');await r.dispose()
});
test('dispose while active cancels and permanently closes reader',async()=>{
 const old=fake(),s=deferred();old.recognize=()=>{s.resolve();return new Promise(()=>{})};
 const r=createRetainedReader({factory:async()=>old});const a=r.read('A');await s.promise;
 const rejection=assert.rejects(a,/DISPOSED/);await r.dispose();await rejection;assert.equal(old.term,1);await assert.rejects(r.read('B'),/CLOSED/)
});
test('init rejection retires generation; next fresh',async()=>{
 let n=0;const r=createRetainedReader({factory:async()=>{if(++n===1)throw Error('INIT');return fake()}});
 await assert.rejects(r.read('A'),/INIT/);assert.equal(r.status().current,null);assert.equal((await r.read('B')).text,'B');await r.dispose()
});
test('failed termination closes controller; never reuse an uncertain handle',async()=>{
 const old=fake(),s=deferred();old.recognize=()=>{s.resolve();return new Promise(()=>{})};
 old.terminate=async()=>{throw Error('terminate failed')};
 const r=createRetainedReader({factory:async()=>old});
 const c=new AbortController(),a=r.read('A',c.signal);await s.promise;c.abort();
 await assert.rejects(a,{name:'AbortError'});assert.equal(r.status().terminateFailed,1);
 await assert.rejects(r.read('B'),/CLOSED/)
});
test('bounded retired initialization: permit one replacement, refuse third opaque in-flight worker',async()=>{
 const gates=[deferred(),deferred()],old=[fake(),fake()],fresh=fake();let n=0;
 const r=createRetainedReader({factory:()=>++n<=2?gates[n-1].promise:Promise.resolve(fresh)});
 for(let i=0;i<2;i++){const c=new AbortController(),p=r.read('retired',c.signal);c.abort();await assert.rejects(p,{name:'AbortError'});}
 assert.equal(n,2);assert.deepEqual(r.status().pendingRetired,[1,2]);
 await assert.rejects(r.read('refused'),/CLEANUP_PENDING/);assert.equal(n,2);
 gates[0].resolve(old[0]);await tick();assert.equal(old[0].term,1);assert.deepEqual(r.status().pendingRetired,[2]);
 assert.equal((await r.read('fresh')).text,'fresh');assert.equal(n,3);
 gates[1].resolve(old[1]);await tick();assert.equal(old[1].term,1);assert.deepEqual(r.status().pendingRetired,[]);
 await r.dispose();assert.equal(fresh.term,1);
});
test('opaque factory failures cannot trigger unbounded hidden initializations',async()=>{
 let n=0;const r=createRetainedReader({factory:async()=>{n++;throw Error('INIT FAILURE')}});
 await assert.rejects(r.read('A'),/INIT FAILURE/);await assert.rejects(r.read('B'),/INIT FAILURE/);
 assert.equal(r.status().opaqueInitFailures,2);await assert.rejects(r.read('C'),/CLEANUP_PENDING/);assert.equal(n,2);
});

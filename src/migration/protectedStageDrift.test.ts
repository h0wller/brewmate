import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DATA_KEYS } from '../storage'
import { activeBrewSessionKey } from '../brewlog/activeSession'
import { captureLegacySource } from './legacyPreflight'
import { encodeProtectedCapture, inspectProtectedSource } from './protectedStage'

const LOG = 'brewmate.logs.v1'
function fixture(initial: [string, string][] = []) {
  const values = new Map(initial)
  const reads: string[] = []
  const source = {
    get length() { return values.size },
    key(index: number) { return [...values.keys()][index] ?? null },
    getItem(key: string) { reads.push(key); return values.get(key) ?? null },
  }
  return { values, reads, source }
}
function stage(source: ReturnType<typeof fixture>['source']) {
  const capture = captureLegacySource(source)
  if (capture.status !== 'captured') throw new Error('test capture failed')
  const result = encodeProtectedCapture(capture, 10)
  if (result.status !== 'encoded') throw new Error('test encoding failed')
  return result.raw
}

describe('B2b3a observed legacy source drift', () => {
  it('observes exact unchanged bytes and never reads unrelated values', () => {
    const f = fixture([[LOG,' [ {"id":"cup","opaque":{"v":999}} ] '], ['brewmate.sync.v1','synthetic secret']])
    const raw = stage(f.source)
    f.reads.length = 0
    const original = [...f.values]
    expect(inspectProtectedSource(raw, f.source)).toEqual({status:'observed_source_match'})
    expect(f.reads).toEqual([...DATA_KEYS,...DATA_KEYS])
    expect([...f.values]).toEqual(original)
  })
  it('refuses missing/corrupt or previously blocked stages without reading source', () => {
    const f = fixture()
    expect(inspectProtectedSource(null,f.source)).toEqual({status:'absent'})
    expect(inspectProtectedSource('{broken',f.source)).toEqual({status:'corrupt'})
    const ambiguous = fixture([[LOG,'[{"id":"a"},{"id":"a"}]']])
    expect(inspectProtectedSource(stage(ambiguous.source),f.source))
      .toMatchObject({status:'blocked',reason:'legacy_conflicts'})
    expect(f.reads).toEqual([])
  })
  it('detects a later valid edit and never replaces either version', () => {
    const f = fixture([[LOG,'[{"id":"a"}]']])
    const raw = stage(f.source)
    f.values.set(LOG,'[{"id":"b"}]')
    expect(inspectProtectedSource(raw,f.source)).toEqual({status:'blocked',reason:'source_changed'})
    expect(f.values.get(LOG)).toBe('[{"id":"b"}]')
    expect(JSON.parse(raw).entries.find((entry:{key:string})=>entry.key===LOG).raw).toBe('[{"id":"a"}]')
  })
  it('distinguishes missing from stored empty arrays and formatting-only changes', () => {
    const f = fixture()
    const raw = stage(f.source)
    f.values.set(LOG,'[]')
    expect(inspectProtectedSource(raw,f.source)).toEqual({status:'blocked',reason:'source_changed'})
    const second = stage(f.source)
    f.values.set(LOG,' [ ] ')
    expect(inspectProtectedSource(second,f.source)).toEqual({status:'blocked',reason:'source_changed'})
    f.values.delete(LOG)
    expect(inspectProtectedSource(second,f.source)).toEqual({status:'blocked',reason:'source_changed'})
  })
  it('distinguishes a stored JSON null in an otherwise valid source from a missing value', () => {
    const f = fixture()
    const raw = stage(f.source)
    f.values.set('brewmate.grinder.v1','null')
    expect(inspectProtectedSource(raw,f.source)).toEqual({status:'blocked',reason:'source_changed'})
  })
  it('refuses a newly started or corrupt active session without reading its contents', () => {
    const f = fixture()
    const raw = stage(f.source)
    f.reads.length=0
    const key=activeBrewSessionKey('orphan')
    f.values.set(key,'broken private draft')
    expect(inspectProtectedSource(raw,f.source)).toEqual({status:'blocked',reason:'active_session'})
    expect(f.reads).toEqual([])
    expect(f.values.get(key)).toBe('broken private draft')
  })
  it('refuses read failures and malformed source without exposing raw input', () => {
    const f = fixture()
    const raw = stage(f.source)
    expect(inspectProtectedSource(raw,{...f.source,getItem(){throw new Error('private data')}}))
      .toEqual({status:'blocked',reason:'read_failed'})
    f.values.set(LOG,'{private malformed')
    expect(inspectProtectedSource(raw,f.source)).toEqual({status:'blocked',reason:'invalid_json'})
  })
  it('refuses observed drift between the two read passes', () => {
    const f=fixture([[LOG,'[]']])
    const raw=stage(f.source)
    const changing={
      get length(){return f.source.length},
      key:f.source.key,
      getItem(key:string){
        const previous=f.source.getItem(key)
        if(key===LOG)f.values.set(key,'[{"id":"new"}]')
        return previous
      },
    }
    expect(inspectProtectedSource(raw,changing)).toEqual({status:'blocked',reason:'source_changed'})
  })
  it('property: byte comparison detects whitespace differences even when parsed values match',()=>{
    fc.assert(fc.property(fc.integer({min:1,max:50}),n=>{
      const f=fixture([[LOG,'[]']])
      const raw=stage(f.source)
      f.values.set(LOG,' '.repeat(n)+'[]')
      expect(inspectProtectedSource(raw,f.source)).toEqual({status:'blocked',reason:'source_changed'})
    }),{numRuns:100})
  })
})

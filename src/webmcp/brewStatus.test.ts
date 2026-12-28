import { afterEach, describe, expect, it, vi } from 'vitest'
import { getWebMcpContext, registerBrewStatusTool, summarizeBrewStatus, webMcpBuildEnabled, type BrewStatusSnapshot, type BrewStatusTool } from './brewStatus'

const initial: BrewStatusSnapshot = {status:'run',elapsed:45.7,total:150,stepEnd:90,canRead:true,durationUnconfirmed:false}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('WebMCP timer read', () => {
  it('is build-off by default and treats absence, policy errors and frames as unsupported', () => {
    const context = {registerTool:vi.fn()}
    const top = {isSecureContext:true,top:null as unknown}
    top.top = top
    vi.stubGlobal('window', top)
    vi.stubGlobal('document', {modelContext:context})
    vi.stubEnv('VITE_BM_WEBMCP', undefined)
    expect(webMcpBuildEnabled()).toBe(false)
    expect(getWebMcpContext()).toBeUndefined()
    vi.stubEnv('VITE_BM_WEBMCP','0')
    expect(webMcpBuildEnabled()).toBe(false)
    expect(getWebMcpContext()).toBeUndefined()
    vi.stubEnv('VITE_BM_WEBMCP','1')
    expect(getWebMcpContext()).toBe(context)
    vi.stubGlobal('document', {})
    expect(getWebMcpContext()).toBeUndefined()
    vi.stubGlobal('document', {get modelContext() { throw new Error('policy') }})
    expect(getWebMcpContext()).toBeUndefined()
    vi.stubGlobal('document', {modelContext:context})
    top.top = {}
    expect(getWebMcpContext()).toBeUndefined()
    top.top = top
    top.isSecureContext = false
    expect(getWebMcpContext()).toBeUndefined()
    expect(context.registerTool).not.toHaveBeenCalled()
  })

  it('shares only committed timer numbers, never infers a physical finish or unconfirmed duration', () => {
    expect(summarizeBrewStatus(initial)).toEqual({status:'running',elapsedSeconds:45,planRemainingSeconds:105,stepRemainingSeconds:45})
    expect(summarizeBrewStatus({...initial,elapsed:154})).toEqual({status:'running',elapsedSeconds:154,planRemainingSeconds:0,stepRemainingSeconds:0})
    expect(summarizeBrewStatus({...initial,status:'done'})).toEqual({status:'finished',elapsedSeconds:45,planRemainingSeconds:null,stepRemainingSeconds:null})
    for (const patch of [{canRead:false},{durationUnconfirmed:true},{elapsed:NaN},{total:Infinity}]) {
      const result = summarizeBrewStatus({...initial,...patch})
      expect(result).toMatchObject({elapsedSeconds:null,planRemainingSeconds:null,stepRemainingSeconds:null})
    }
  })

  it('strictly validates empty input and refuses cancelled, revoked, or stale calls before reading', async () => {
    let captured!: BrewStatusTool
    let signal!: AbortSignal
    const read = vi.fn(() => initial)
    const allowed = vi.fn(() => true)
    const onFailure = vi.fn()
    const cleanup = registerBrewStatusTool({registerTool(tool, options) { captured=tool; signal=options.signal }}, read, allowed, onFailure)
    expect(captured.annotations.readOnlyHint).toBe(true)
    for (const input of [null,undefined,[],42,'{}',{recipeId:'secret'},new Date(),Object.create({secret:true})])
      await expect(captured.execute(input)).rejects.toThrow('Expected an empty object')
    expect(read).not.toHaveBeenCalled()
    const caller = new AbortController()
    caller.abort()
    await expect(captured.execute({}, {signal:caller.signal})).rejects.toMatchObject({name:'AbortError'})
    allowed.mockReturnValue(false)
    await expect(captured.execute({})).rejects.toMatchObject({name:'AbortError'})
    expect(read).not.toHaveBeenCalled()
    allowed.mockReturnValue(true)
    expect(await captured.execute({})).toEqual(summarizeBrewStatus(initial))
    expect(read).toHaveBeenCalledTimes(1)
    cleanup()
    expect(signal.aborted).toBe(true)
    await expect(captured.execute({})).rejects.toMatchObject({name:'AbortError'})
    expect(read).toHaveBeenCalledTimes(1)
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('contains sync and async registration failures and ignores a late rejection after cleanup', async () => {
    const onFailure = vi.fn()
    const read = vi.fn(() => initial)
    registerBrewStatusTool({registerTool() { throw new Error('policy') }}, read, () => true, onFailure)
    expect(onFailure).toHaveBeenCalledTimes(1)
    registerBrewStatusTool({registerTool:() => Promise.reject(new Error('policy'))}, read, () => true, onFailure)
    await Promise.resolve()
    expect(onFailure).toHaveBeenCalledTimes(2)
    let reject!: (reason: Error) => void
    const cleanup = registerBrewStatusTool({registerTool:() => new Promise((_res, rej) => { reject=rej })},read,() => true,onFailure)
    cleanup()
    reject(new Error('late'))
    await Promise.resolve()
    expect(onFailure).toHaveBeenCalledTimes(2)
    expect(read).not.toHaveBeenCalled()
  })
})

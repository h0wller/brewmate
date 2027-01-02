import { describe, expect, it } from 'vitest'
import { evidenceNames, evidenceOrigins, evidenceText, recordLabelRead } from './labelScanEvidence'

describe('same-label OCR enhancement evidence', () => {
  const first = recordLabelRead([], 'Region?\nNARINO, COLOMBIA.\nTima', ['Tima'], false)
  it('keeps literal earlier evidence after a poorer enhanced reading', () => {
    const next = recordLabelRead(first, 'SHED VERSE\nUESACO', ['UESACO'], true)
    expect(evidenceOrigins(next).map(x=>x.value)).toEqual(['NARINO, COLOMBIA'])
    expect(evidenceNames(next)).toEqual(['UESACO'])
    expect(evidenceText(next,false)).toContain('NARINO, COLOMBIA')
    expect(evidenceText(next,false)).toContain('SHED VERSE')
  })
  it('replaces evidence for a normal read or new selection', () => {
    const next = recordLabelRead(first, 'RWANDA', [], false)
    expect(evidenceOrigins(next).map(x=>x.value)).toEqual(['RWANDA'])
    expect(evidenceNames(next)).toEqual([])
    expect(evidenceText(next,false)).toBe('RWANDA')
  })
  it('does not combine an origin heading and a different pass into one apparent source', () => {
    const next = recordLabelRead(recordLabelRead([], 'Region?', [], false), 'NARINO, COLOMBIA', [], true)
    expect(evidenceOrigins(next)).toEqual([])
  })
  it('deduplicates unchanged evidence', () => {
    const next = recordLabelRead(first, first[0].text, first[0].names, true)
    expect(next).toBe(first)
  })
})

it('bounds repeat evidence while retaining the original reading', () => {
  let reads = recordLabelRead([], 'COLOMBIA', [], false)
  for (const text of ['one','two','three','four','five']) reads=recordLabelRead(reads,text,[],true)
  expect(reads.map(read=>read.text)).toEqual(['COLOMBIA','three','four','five'])
  expect(evidenceOrigins(reads).map(x=>x.value)).toEqual(['COLOMBIA'])
})

it('an A → B → A re-read displays the latest names without repeating raw text', () => {
  const a=recordLabelRead([], 'COLOMBIA', ['Tima'], false)
  const b=recordLabelRead(a, 'Rwanda', ['noise'], true)
  const again=recordLabelRead(b,'COLOMBIA',['Tima'],true)
  expect(evidenceNames(again)).toEqual(['Tima'])
  expect(evidenceText(again,false).match(/COLOMBIA/g)).toHaveLength(1)
})

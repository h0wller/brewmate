import { expect,test } from 'vitest'
import { descriptiveRoomSummary, parseDescriptiveBallots } from './cuppingRoomDescription'
const one = {tagGroupsReviewed:[true,false,true,false],intensity:[0,1,2,3,4,5,6],tags:[['Ягоды','Цветочный'],[],['Кислый'],[]]}
const two = {tagGroupsReviewed:[true,true,true,false],intensity:[8,1,2,3,4,5,6],tags:[['Ягоды'],['Кислый'],[],[]]}
test('canonicalizes known group selections, preserving zero and removing unshared notes',() => {
  expect(parseDescriptiveBallots([{...one,descriptiveNotes:'private'}],1)).toEqual([
    {intensity:one.intensity,tagGroupsReviewed:one.tagGroupsReviewed,tags:[['Цветочный','Ягоды'],[],['Кислый'],[]]},
  ])
  expect(parseDescriptiveBallots([{...one,intensity:[null,1,2,3,4,5,6]}],1)).toBeNull()
  expect(parseDescriptiveBallots([{...one,tags:[['Кислый','Кислый'],[],[],[]]}],1)).toBeNull()
  expect(parseDescriptiveBallots([{...one,tags:[[],[],['Ягоды'],[]]}],1)).toBeNull()
})
test('keeps lot-specific response counts and distinguishable descriptor groups without a total quality score',() => {
  const [present,empty] = descriptiveRoomSummary(['Кения','Руанда'],[[one],[two]])
  expect(present.intensity[0]).toEqual({section:'Аромат сухого кофе',count:2,mean:4,range:{min:0,max:8}})
  expect(empty.intensity[0]).toMatchObject({count:0,mean:null,range:null})
  expect(descriptiveRoomSummary(['Кения'],[[one]])[0].intensity[0]).toMatchObject({count:1,mean:0,range:null})
  expect(present.intensity[1].range).toEqual({min:1,max:1})
  expect(present.tags[0]).toMatchObject({denominator:2,frequencies:[{label:'Цветочный',count:1},{label:'Ягоды',count:2}]})
  expect(present.tags[1].denominator).toBe(1)
  expect(present.tags[2].denominator).toBe(2)
  expect(present.tags[3].denominator).toBe(0)
  expect(present.tags[1].frequencies).toEqual([{label:'Кислый',count:1}])
  expect(present.tags[2].frequencies).toEqual([{label:'Кислый',count:1}])
  expect(present).not.toHaveProperty('score')
  expect(present).not.toHaveProperty('total')
})

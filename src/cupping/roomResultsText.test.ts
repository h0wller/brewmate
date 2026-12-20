import { expect,test } from 'vitest'
import type { LobbyView } from './roomClient'
import { roomResultsCoverage, roomResultsText } from './roomResultsText'

const view:LobbyView = {
  phase:'running',method:'sca-104-2024',lots:['Лот'],target:2,joined:2,clock:null,revealed:true,
  results:[{name:'Кения\nмытой обработки',count:1,mean:0,spread:null}],
  participantResults:[{number:979,count:1,mean:18}],
}

test('exports disclosed quality aggregates without inventing spread or including individual cards',() => {
  expect(roomResultsText(view)).toContain('Кения мытой обработки · карточек: 1 из 2 · среднее: 0')
  expect(roomResultsText(view)).not.toMatch(/разброс|979|18/)
  expect(roomResultsText({...view,revealed:false})).toBeNull()
  expect(roomResultsText({...view,results:undefined})).toBeNull()
})

test('exports descriptive intensities and group-specific denominators, not an overall quality score',() => {
  const report = roomResultsText({...view,method:'sca-103-2024',descriptiveResults:[{
    name:'Кения',count:2,
    intensity:[{section:'Сухой аромат',count:2,mean:4,range:{min:0,max:8}}],
    tags:[{title:'Дескрипторы',denominator:1,frequencies:[{label:'Ягоды',count:1}]}],
  }]})
  expect(report).toContain('Лот 1: Кения · карточек: 2 из 2')
  expect(report).toContain('Сухой аромат: среднее 4 · ответов: 2 · от 0 до 8')
  expect(report).toContain('Ягоды: 1 из 1')
  expect(report).not.toContain('Оценка качества.')
})

test('counts actual opened cards across lots and omits the total for uneven coverage',() => {
  expect(roomResultsCoverage(view)).toEqual({included:1,joined:2})
  expect(roomResultsText(view)).toContain('В итогах 1 из 2 карточек.')
  expect(roomResultsCoverage({...view,results:[...view.results!,{name:'Второй',count:0,mean:null,spread:null}]})).toBeNull()
  expect(roomResultsCoverage({...view,revealed:false})).toBeNull()
})

test('reports coverage per lot without counting unsubmitted cards as zero scores',() => {
  const report = roomResultsText({...view,target:4,results:[
    {name:'А',count:1,mean:0,spread:null},
    {name:'Б',count:0,mean:null,spread:null},
    {name:'В',count:2,mean:80,spread:0},
  ]})
  expect(report).toContain('Лот 1: А · карточек: 1 из 2 · среднее: 0')
  expect(report).toContain('Лот 2: Б · карточек: 0 из 2 · среднее: нет данных')
  expect(report).toContain('Лот 3: В · карточек: 2 из 2 · среднее: 80 · разброс: 0')
  expect(report).not.toContain('из 4')
})

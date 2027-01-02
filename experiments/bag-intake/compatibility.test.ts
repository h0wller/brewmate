import {expect,test} from 'vitest'
import {parseOutcomeBackupJson} from '../../src/brewlog/backupTemperatureOutcomes'

const app='brewmate-measurements-backup'
const data={app:'brewmate',version:1,recipes:[],logs:[],beans:[]}
const bagLedgers=[{version:1,bagId:'a'}]
test('compatibility blocker: V1 unwrap loses a sibling ledger section',()=>{
 const parsed=parseOutcomeBackupJson(JSON.stringify({app,version:1,data,bagLedgers}))
 expect(parsed.core).toEqual(data)
 expect(parsed.core).not.toHaveProperty('bagLedgers')
})

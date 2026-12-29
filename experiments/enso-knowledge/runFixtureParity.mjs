// Run only with Node type stripping. Never imported by application code.
import {fixtureReport} from './fixtureParity.ts'
console.log(JSON.stringify(fixtureReport(),null,2))

// CI-only JWT for PostgREST: node qa/pairing/make-token.mjs <role>
import { createHmac } from 'node:crypto'

const secret = process.env.PGRST_JWT_SECRET
if (!secret) throw new Error('PGRST_JWT_SECRET is required')
const role = process.argv[2]
if (!role) throw new Error('role is required')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const head = encode({ alg: 'HS256', typ: 'JWT' })
const payload = encode({ role, aud: role, exp: Math.floor(Date.now() / 1000) + 3600 })
const input = head + '.' + payload
console.log(input + '.' + createHmac('sha256', secret).update(input).digest('base64url'))

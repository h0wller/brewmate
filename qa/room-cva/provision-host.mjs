// Temporary GoTrue only. The local signing secret never reaches Vite or the browsers.
import { createHmac } from 'node:crypto'

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const header = encode({alg:'HS256',typ:'JWT'})
const claims = encode({role:'service_role',exp:Math.floor(Date.now()/1000)+60})
const payload = header + '.' + claims
const signature = createHmac('sha256',process.env.BM_TEST_SECRET).update(payload).digest('base64url')

for (const name of ['host','denied']) {
  const result = await fetch('http://127.0.0.1:54991/admin/users',{
    method:'POST',redirect:'error',
    headers:{authorization:'Bearer '+payload+'.'+signature,'content-type':'application/json'},
    body:JSON.stringify({email:name+'@example.test',password:'local-qa-only',email_confirm:true}),
  })
  if (!result.ok) throw new Error('Local Auth admin failed with HTTP '+result.status)
  const user = await result.json()
  if (!user.email_confirmed_at || !/^[a-f0-9-]{36}$/.test(user.id)) throw new Error('Unconfirmed user')
  if (name === 'host') console.log(user.id)
}

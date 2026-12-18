import { cuppingDeployment } from '../server/cuppingDeployment.js'

const endpoint = cuppingDeployment(process.env)
export default { fetch(request:Request) { return endpoint(request) } }

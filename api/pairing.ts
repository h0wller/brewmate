import { pairingDeployment } from '../server/pairingDeployment.js'

const endpoint = pairingDeployment(process.env)
export default { fetch(request: Request) { return endpoint(request) } }

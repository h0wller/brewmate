// Local runner ports are explicit; existing fixed-port callers keep 4173.
export function parsePwaPort(value) {
  if (value === undefined) return 4173
  if (typeof value !== 'string' || !/^[1-9]\d{0,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535) {
    throw new Error('Invalid PWA E2E port; expected a decimal port from 1024 to 65535')
  }
  return Number(value)
}

export function nativePwaPort(value) {
  const port = parsePwaPort(value)
  if (port === 4174) throw new Error('PWA E2E port 4174 is reserved for the legacy/vision runner')
  return port
}

export function serverPwaPort(args) {
  if (args.length === 0) return parsePwaPort(undefined)
  if (args.length !== 1 || !args[0].startsWith('--port=')) throw new Error('Expected only --port=<number>')
  return parsePwaPort(args[0].slice('--port='.length))
}

export const pwaOrigin = port => `http://127.0.0.1:${port}`

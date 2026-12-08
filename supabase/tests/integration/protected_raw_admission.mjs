// #221 C2b RED baseline, disposable read-only experiment only.
// Intentionally does not enforce local byte or fidelity admission yet.
export async function admitRawRequest(input, trustedForward) {
  const response = await trustedForward(Buffer.from(input))
  return response.body
}

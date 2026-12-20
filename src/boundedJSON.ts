export async function boundedJSON(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('No JSON body')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, text = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return JSON.parse(text + decoder.decode())
      bytes += chunk.value.length
      if (bytes > maxBytes) throw new Error('JSON exceeds limit')
      text += decoder.decode(chunk.value, { stream: true })
    }
  } finally { void reader.cancel().catch(() => undefined) }
}

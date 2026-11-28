const extensions = new Map([
  ['audio/webm', 'webm'],
  ['audio/mp4', 'm4a'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
])
export const audioLimit = 16 * 1024 * 1024

export async function transcribe(provider, bytes, mime, signal) {
  const type = mime.split(';')[0].toLowerCase()
  const ext = extensions.get(type)
  if (!ext || !bytes.length) throw Error('invalid_recording')
  const body = new FormData()
  body.set('file', new Blob([bytes], { type }), 'recording.' + ext)
  body.set('model', provider.model)
  body.set('response_format', 'json')
  const url = provider.url.endsWith('/audio/transcriptions')
    ? provider.url
    : provider.url + '/audio/transcriptions'
  const res = await fetch(url, {
    method: 'POST',
    body,
    redirect: 'error',
    headers: { authorization: 'Bearer ' + provider.apiKey },
    signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
  })
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw Error('invalid_key')
    if (res.status === 413) throw Error('recording_too_large')
    if (res.status === 404) throw Error('transcription_endpoint')
    throw Error('transcription_failed')
  }
  const result = await res.json()
  if (typeof result.text !== 'string' || !result.text.trim()) throw Error('no_speech')
  return result.text.trim()
}

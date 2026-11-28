'use client'

import { usePascalI18n } from '@pascal-app/core'
import { Mic, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { assistantError, translatePersonal } from '@/lib/personal-language'
import { SECONDARY_PILL } from './app-shell'

export function VoiceInput({
  append,
  onActive,
}: {
  append: (text: string) => void
  onActive: (active: boolean) => void
}) {
  const t = translatePersonal(usePascalI18n().getLocale())
  const [state, setState] = useState<'idle' | 'opening' | 'recording' | 'sending'>('idle')
  const [error, setError] = useState('')
  const cancel = useRef<AbortController | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const release = useRef<() => void>(() => {})
  useEffect(
    () => () => {
      cancel.current?.abort()
      release.current()
      onActive(false)
    },
    [onActive],
  )

  async function start() {
    if (cancel.current) return
    setError('')
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone access requires HTTPS and a supported browser.')
      return
    }
    const session = new AbortController()
    cancel.current = session
    setState('opening')
    onActive(true)
    let stream: MediaStream | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(timer)
      if (recorder.current?.state === 'recording') recorder.current.stop()
      stream?.getTracks().forEach((track) => track.stop())
    }
    release.current = cleanup
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (session.signal.aborted) return
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(
        (type) => MediaRecorder.isTypeSupported(type),
      )
      if (!mimeType) throw Error('unsupported_recording')
      const rec = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 })
      recorder.current = rec
      const chunks: Blob[] = []
      const stopped = new Promise<void>((resolve, reject) => {
        rec.ondataavailable = (event) => {
          if (event.data.size) chunks.push(event.data)
        }
        rec.onstop = () => resolve()
        rec.onerror = () => reject(Error('invalid_recording'))
      })
      rec.start(500)
      setState('recording')
      timer = setTimeout(() => {
        if (rec.state === 'recording') rec.stop()
      }, 120000)
      await stopped
      cleanup()
      if (session.signal.aborted) return
      const audio = new Blob(chunks, { type: mimeType })
      if (!audio.size) throw Error('invalid_recording')
      setState('sending')
      const response = await fetch('/api/assistant/transcribe', {
        method: 'POST',
        headers: { 'content-type': mimeType, 'x-pascal-audio': '1' },
        body: audio,
        signal: session.signal,
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.error || 'transcription_failed')
      if (!session.signal.aborted) append(result.text)
    } catch (err) {
      if (!session.signal.aborted) {
        const cause = err as Error
        setError(
          cause.name === 'NotAllowedError'
            ? 'Allow microphone access in your browser.'
            : cause.name === 'NotFoundError'
              ? 'No microphone was found.'
              : assistantError(cause.message),
        )
      }
    } finally {
      cleanup()
      if (cancel.current === session) {
        cancel.current = null
        recorder.current = null
        if (!session.signal.aborted) {
          setState('idle')
          onActive(false)
        }
      }
    }
  }

  return (
    <div>
      <button
        type="button"
        className={SECONDARY_PILL}
        disabled={state === 'opening' || state === 'sending'}
        onClick={() => (state === 'recording' ? recorder.current?.stop() : start())}
      >
        {state === 'recording' ? <Square size={15} /> : <Mic size={15} />}
        {t(
          {
            idle: 'Dictate',
            opening: 'Opening microphone…',
            recording: 'Finish recording',
            sending: 'Transcribing…',
          }[state],
        )}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-destructive">
          {t(error)}
        </p>
      )}
    </div>
  )
}

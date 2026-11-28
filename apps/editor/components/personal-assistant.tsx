'use client'

import { usePascalI18n } from '@pascal-app/core'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { assistantError, translatePersonal } from '@/lib/personal-language'
import { VoiceInput } from './voice-input'
import { PRIMARY_PILL, SECONDARY_PILL } from './app-shell'

type Message = { role: 'user' | 'assistant' | 'status'; text: string }
type Frame = { text?: string; done?: boolean; error?: string }

async function post(action: string, data: unknown, signal?: AbortSignal) {
  const response = await fetch('/api/assistant/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  })
  if (!response.ok) throw Error((await response.json()).error || 'service_error')
  return response
}

async function readFrames(response: Response, update: (text: string) => void) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw Error('service_error')
      buffer += value
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        const frame: Frame = JSON.parse(line)
        if (frame.error) throw Error(frame.error)
        if (frame.done) return
        if (frame.text !== undefined) update(frame.text)
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export function ModelSettings({ enabled }: { enabled: boolean }) {
  const locale = usePascalI18n().getLocale()
  const t = translatePersonal(locale)
  const field = 'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm'
  return (
    <div className="grid gap-5">
      <label className="grid gap-2">
        {t('Language')}
        <select
          className={field}
          value={locale}
          onChange={(event) => {
            document.cookie =
              'pascal-language=' + event.target.value + '; Path=/; SameSite=Lax; Max-Age=31536000'
            const next = new URL(location.href)
            next.searchParams.delete('lang')
            location.assign(next)
          }}
        >
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </label>
      {enabled && (
        <>
          <ProviderFields action="settings" />
          <ProviderFields action="speech" />
        </>
      )}
    </div>
  )
}
function ProviderFields({ action }: { action: 'settings' | 'speech' }) {
  const locale = usePascalI18n().getLocale()
  const t = translatePersonal(locale)
  const [url, setUrl] = useState('')
  const [apiKey, setKey] = useState('')
  const [model, setModel] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => {
    fetch('/api/assistant/' + action)
      .then(async (r) => {
        if (!r.ok) throw Error()
        const saved = await r.json()
        setUrl(saved.url)
        setModel(saved.model)
        setHasKey(saved.hasKey)
      })
      .catch(() => setStatus('The service is unavailable.'))
  }, [action])
  async function submit(operation: 'test' | 'save') {
    setBusy(true)
    setStatus('')
    try {
      const res = await post(operation === 'test' ? 'test' : action, { url, apiKey, model, locale })
      if (operation === 'test') {
        await readFrames(res, () => {})
        setStatus('Tool call succeeded')
      } else {
        setKey('')
        setHasKey(true)
        setStatus('Saved')
      }
    } catch (error) {
      setStatus(assistantError((error as Error).message))
    } finally {
      setBusy(false)
    }
  }
  const field = 'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm'
  return (
    <fieldset disabled={busy} className="grid gap-3 rounded-xl border border-border p-4">
      <legend>{t(action === 'speech' ? 'Speech to text' : 'AI model')}</legend>
      <label>
        {t('API base URL')}
        <input
          type="url"
          className={field}
          value={url}
          placeholder="https://llm.example/v1"
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <label>
        {t('API key')}
        <input
          type="password"
          autoComplete="new-password"
          className={field}
          value={apiKey}
          placeholder={hasKey ? '••••••••' : ''}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <label>
        {t('Model ID')}
        <input className={field} value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={PRIMARY_PILL} onClick={() => submit('save')}>
          {t('Save')}
        </button>
        {action === 'settings' && (
          <button type="button" className={SECONDARY_PILL} onClick={() => submit('test')}>
            {t('Test connection')}
          </button>
        )}
      </div>
      <p role="status" className="text-sm">
        {t(busy ? 'Checking…' : status)}
      </p>
    </fieldset>
  )
}

export function ProjectAssistant({
  scene,
  prepare,
}: {
  scene: string
  prepare: () => Promise<number>
}) {
  const locale = usePascalI18n().getLocale()
  const t = translatePersonal(locale)
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [prompt, setPrompt] = useState('')
  const [dictating, setDictating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!open) return
    const read = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      if (controller.current) return
      try {
        const res = await fetch('/api/assistant/history?scene=' + encodeURIComponent(scene), {
          signal: read.signal,
        })
        if (!res.ok) throw Error()
        const data = await res.json()
        if (!read.signal.aborted && !controller.current) {
          setMessages(data.messages)
          setBusy(data.busy)
          if (data.busy) timer = setTimeout(load, 500)
        }
      } catch {
        if (!read.signal.aborted) setStatus('The service is unavailable.')
      }
    }
    void load()
    return () => {
      read.abort()
      clearTimeout(timer)
    }
  }, [scene, open])
  async function send() {
    if (controller.current || busy || dictating || !prompt.trim()) return
    const run = new AbortController()
    controller.current = run
    setBusy(true)
    setStatus('')
    try {
      const version = await prepare()
      const response = await post('chat', { scene, version, prompt, locale }, run.signal)
      setMessages((items) => [
        ...items,
        { role: 'user', text: prompt },
        { role: 'assistant', text: '' },
      ])
      setPrompt('')
      await readFrames(response, (text) =>
        setMessages((items) => [...items.slice(0, -1), { role: 'assistant', text }]),
      )
    } catch (error) {
      setStatus(assistantError((error as Error).message))
    } finally {
      controller.current = null
      setBusy(false)
    }
  }
  return (
    <div onKeyDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={SECONDARY_PILL}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t('Assistant')}
      </button>
      {open && (
        <aside className="absolute top-12 right-2 z-50 flex max-h-[75dvh] w-96 max-w-[95vw] flex-col gap-3 rounded-xl border border-border bg-popover p-4 text-sm shadow-xl">
          <div className="flex justify-between">
            <strong>{t('Assistant')}</strong>
            <Link href="/settings">{t('Settings')}</Link>
          </div>
          <div className="min-h-10 overflow-y-auto" aria-live="polite">
            {messages
              .filter((m) => m.text)
              .map((m, i) => (
                <p className="mb-3 whitespace-pre-wrap break-words" key={i}>
                  {m.role === 'status' ? (
                    t(assistantError(m.text))
                  ) : (
                    <>
                      <b>{t(m.role === 'user' ? 'You' : 'Assistant')}</b>
                      <br />
                      {m.text}
                    </>
                  )}
                </p>
              ))}
          </div>
          <textarea
            className="rounded-lg border border-input bg-background p-2"
            rows={3}
            value={prompt}
            placeholder={t('Describe a change to this project')}
            onChange={(e) => setPrompt(e.target.value)}
          />
          {!busy && (
            <VoiceInput
              onActive={setDictating}
              append={(text) =>
                setPrompt((current) => (current ? current.trimEnd() + ' ' + text : text))
              }
            />
          )}
          {busy ? (
            <button
              type="button"
              className={SECONDARY_PILL}
              onClick={() =>
                post('stop', { scene }).catch(() => setStatus('The service is unavailable.'))
              }
            >
              {t('Stop')}
            </button>
          ) : (
            <button
              type="button"
              className={PRIMARY_PILL}
              disabled={dictating || !prompt.trim()}
              onClick={send}
            >
              {t('Send')}
            </button>
          )}
          <p role="status">{t(status || (busy ? 'Working…' : ''))}</p>
        </aside>
      )}
    </div>
  )
}

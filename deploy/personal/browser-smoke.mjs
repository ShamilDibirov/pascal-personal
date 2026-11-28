import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'

// Optional end-to-end path for a production build. Reuses the isolated worker and model fixture.
export async function checkBrowser({ settings, env, workerURL, port, ready }) {
  const base = 'http://127.0.0.1:' + port
  const app = spawn(
    process.execPath,
    [
      resolve('node_modules/next/dist/bin/next'),
      'start',
      '--hostname',
      '127.0.0.1',
      '-p',
      String(port),
    ],
    {
      cwd: resolve('apps/editor'),
      env: {
        ...env,
        ASSISTANT_URL: workerURL,
        PASCAL_ADMIN_PASSWORD: 'ui-fixture',
        PASCAL_PUBLIC_URL: base,
      },
      stdio: 'inherit',
    },
  )
  let browser
  try {
    await ready(base + '/api/health')
    browser = await chromium.launch({
      executablePath: process.env.PASCAL_CHROMIUM,
      headless: true,
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--use-angle=swiftshader',
      ],
    })
    const page = await browser.newPage({
      locale: 'en-US',
      permissions: ['microphone'],
      viewport: { width: 1400, height: 900 },
    })
    page.setDefaultTimeout(45000)
    await page.goto(base)
    await page.getByLabel('Пароль', { exact: true }).fill('ui-fixture')
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.getByRole('link', { name: 'Настройки' }).click()
    const llm = page.getByRole('group', { name: 'AI-модель' })
    const speech = page.getByRole('group', { name: 'Распознавание речи' })
    await llm.getByLabel('Базовый URL API').fill(settings.url)
    await llm.getByLabel('API-ключ').fill(settings.apiKey)
    await llm.getByLabel('ID модели').fill(settings.model)
    await page.getByRole('button', { name: 'Проверить подключение' }).click()
    await page.getByText('Модель успешно вызвала инструмент Pascal').waitFor()
    await llm.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await page.getByText('Сохранено', { exact: true }).waitFor()
    await speech.getByLabel('Базовый URL API').fill(settings.url.replace('/v1', '/speech/v1'))
    await speech.getByLabel('API-ключ').fill('speech-' + settings.apiKey)
    await speech.getByLabel('ID модели').fill('voice-fixture')
    await speech.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await speech.getByText('Сохранено', { exact: true }).waitFor()
    await page.getByLabel('Язык').selectOption('en')
    await page.getByText('AI model', { exact: true }).waitFor()
    await page.reload()
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    await page.getByLabel('Language').selectOption('ru')
    await page.getByRole('link', { name: 'Все проекты' }).click()
    await page.getByRole('button', { name: 'Новый проект' }).first().click()
    await page.waitForURL(/\/project\//)
    await page.getByRole('button', { name: 'Ассистент', exact: true }).click()
    const draft = page.getByPlaceholder('Что изменить в этом проекте?')
    await draft.fill('Пожалуйста,')
    await page.getByRole('button', { name: 'Надиктовать' }).click()
    await page.getByRole('button', { name: 'Завершить запись' }).waitFor()
    await new Promise((resolve) => setTimeout(resolve, 800))
    await page.getByRole('button', { name: 'Завершить запись' }).click()
    await page.waitForFunction(() =>
      document.querySelector('aside textarea')?.value.includes('добавь дверь'),
    )
    assert.equal(await draft.inputValue(), 'Пожалуйста, Создай комнату 4 × 5 м и добавь дверь')
    assert.equal(await page.locator('aside').getByText('Вы', { exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Отправить', exact: true }).click()
    await page.locator('aside').getByText('OK', { exact: false }).waitFor()
    const id = new URL(page.url()).pathname.split('/').pop()
    const scene = await (await page.request.get(base + '/api/scenes/' + id)).json()
    assert.equal(Object.values(scene.graph.nodes).filter((n) => n.type === 'door').length, 1)
    await page.reload()
    await page.getByRole('button', { name: 'Ассистент', exact: true }).click()
    await page.locator('aside').getByText('OK', { exact: false }).waitFor()
    console.log(
      'PASS: browser login, default Russian, persistent English, provider test, microphone → independent STT → editable draft, project chat, scene and history after reload.',
    )
  } finally {
    await browser?.close()
    app.kill()
    if (app.exitCode === null && !app.signalCode) await once(app, 'exit')
  }
}

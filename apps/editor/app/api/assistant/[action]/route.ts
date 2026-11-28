import { sessionPrincipal } from '@/lib/self-host-auth'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ action: string }> }

async function forward(request: Request, { params }: Context) {
  const base = process.env.ASSISTANT_URL
  const token = process.env.ASSISTANT_TOKEN
  if (!base || !token) return Response.json({ error: 'not_configured' }, { status: 503 })
  if (!sessionPrincipal(request)) return Response.json({ error: 'unauthorized' }, { status: 401 })
  const { action } = await params
  const read = request.method === 'GET'
  if (!(read ? ['settings', 'history'] : ['settings', 'test', 'chat', 'stop']).includes(action)) {
    return new Response(null, { status: 404 })
  }
  if (!read && !request.headers.get('content-type')?.startsWith('application/json')) {
    return new Response(null, { status: 415 })
  }
  const target = new URL('/' + action, base)
  target.search = new URL(request.url).search
  try {
    const response = await fetch(target, {
      method: request.method,
      cache: 'no-store',
      signal: request.signal,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: read ? undefined : await request.text(),
    })
    return new Response(response.body, {
      status: response.status,
      headers: {
        'content-type': response.headers.get('content-type') || 'application/json',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      },
    })
  } catch {
    return Response.json({ error: 'service_error' }, { status: 502 })
  }
}
export { forward as GET, forward as POST }

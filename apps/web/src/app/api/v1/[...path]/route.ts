import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const INTERNAL_API_ORIGIN = (
  process.env.API_INTERNAL_ORIGIN ?? 'http://127.0.0.1:4000'
).replace(/\/$/, '');

async function proxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await context.params;
  const targetUrl = new URL(`/api/v1/${path.join('/')}`, INTERNAL_API_ORIGIN);
  targetUrl.search = req.nextUrl.search;

  const forwardHeaders = new Headers();
  for (const name of [
    'authorization',
    'content-type',
    'accept',
    'idempotency-key',
    'x-correlation-id',
    'x-request-id',
    'x-fhir-signature',
  ]) {
    const val = req.headers.get(name);
    if (val) forwardHeaders.set(name, val);
  }

  const method = req.method.toUpperCase();
  const body =
    method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer();

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body,
      redirect: 'manual',
    });

    const respHeaders = new Headers();
    for (const name of [
      'content-type',
      'cache-control',
      'x-correlation-id',
      'connection',
    ]) {
      const val = upstream.headers.get(name);
      if (val) respHeaders.set(name, val);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  } catch {
    return new Response(
      JSON.stringify({
        error: {
          code: 'UPSTREAM_API_UNAVAILABLE',
          message: 'Core MediCore API is unreachable from web proxy.',
        },
      }),
      { status: 502, headers: { 'content-type': 'application/json' } }
    );
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;

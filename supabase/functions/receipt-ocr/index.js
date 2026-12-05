import { parseClovaReceiptResponse } from '../../../receipt-ocr-clova.mjs';

const maxImageBytes = 5 * 1024 * 1024;
const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '');
const clovaUrl = Deno.env.get('CLOVA_OCR_URL') || '';
const clovaSecret = Deno.env.get('CLOVA_OCR_SECRET') || '';
const requestsByAddress = new Map();

function response(request, status, value) {
  const origin = request.headers.get('origin') || '';
  const allowed = origin === 'https://namugica.github.io' || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
  return new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(allowed ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Vary': 'Origin'
      } : {})
    }
  });
}

function isAllowedOrigin(request) {
  const origin = request.headers.get('origin');
  return !origin || origin === 'https://namugica.github.io' || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
}

function consumeRateLimit(request) {
  const address = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const now = Date.now();
  const previous = requestsByAddress.get(address);
  if (!previous || now - previous.start >= 60_000) {
    requestsByAddress.set(address, { start: now, count: 1 });
    return true;
  }
  if (previous.count >= 20) return false;
  previous.count++;
  return true;
}

function toBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

async function authorizeTrip(request, form, tripId, apiKey) {
  if (!supabaseUrl || !apiKey) return false;
  const account = form.get('account') === 'true';
  const path = account ? '/rest/v1/rpc/moa_account_api' : '/rest/v1/rpc/moa_api';
  const body = { action: 'get', trip_id: tripId, payload: {} };
  const headers = { apikey: apiKey, 'Content-Type': 'application/json' };

  if (account) {
    const authorization = request.headers.get('authorization') || '';
    if (!/^Bearer\s+\S+$/i.test(authorization)) return false;
    headers.Authorization = authorization;
  } else {
    const token = String(form.get('session_token') || '');
    if (!/^[a-f0-9]{64}$/.test(token)) return false;
    body.session_token = token;
  }

  try {
    const result = await fetch(`${supabaseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000)
    });
    if (!result.ok) return false;
    const snapshot = await result.json();
    return !snapshot?._status && snapshot?.trip?.id === tripId;
  } catch {
    return false;
  }
}

Deno.serve(async request => {
  if (!isAllowedOrigin(request)) return response(request, 403, { error: 'ORIGIN_NOT_ALLOWED' });
  if (request.method === 'OPTIONS') return response(request, 204, {});

  const url = new URL(request.url);
  if (request.method === 'GET' && url.searchParams.has('health')) {
    return response(request, 200, { configured: Boolean(supabaseUrl && clovaUrl && clovaSecret) });
  }
  if (request.method !== 'POST') return response(request, 405, { error: 'METHOD_NOT_ALLOWED' });
  if (!clovaUrl || !clovaSecret || !supabaseUrl) return response(request, 503, { error: 'OCR_NOT_CONFIGURED' });
  if (!consumeRateLimit(request)) return response(request, 429, { error: 'RATE_LIMITED' });

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maxImageBytes + 64_000) return response(request, 413, { error: 'IMAGE_TOO_LARGE' });

  try {
    const form = await request.formData();
    const file = form.get('file');
    const tripId = String(form.get('trip_id') || '');
    const apiKey = request.headers.get('apikey') || '';
    if (!(file instanceof File) || !['image/jpeg', 'image/png'].includes(file.type) || file.size === 0 || file.size > maxImageBytes) {
      return response(request, 400, { error: 'INVALID_IMAGE' });
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tripId)) {
      return response(request, 400, { error: 'INVALID_TRIP' });
    }
    if (!await authorizeTrip(request, form, tripId, apiKey)) return response(request, 403, { error: 'TRIP_ACCESS_DENIED' });

    const image = new Uint8Array(await file.arrayBuffer());
    const payload = {
      version: 'V2',
      requestId: crypto.randomUUID(),
      timestamp: Date.now(),
      images: [{ format: file.type === 'image/png' ? 'png' : 'jpg', name: 'moa-receipt', data: toBase64(image) }]
    };
    let clovaResponse;
    try {
      clovaResponse = await fetch(clovaUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OCR-SECRET': clovaSecret },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25_000)
      });
    } catch {
      return response(request, 502, { error: 'OCR_PROVIDER_UNAVAILABLE' });
    }
    if (!clovaResponse.ok) return response(request, 502, { error: 'OCR_PROVIDER_FAILED' });
    const parsed = parseClovaReceiptResponse(await clovaResponse.json());
    return response(request, 200, parsed);
  } catch {
    return response(request, 400, { error: 'INVALID_REQUEST' });
  }
});

import { getDefaultStore, type SessionStore } from './store.js';
import { ValidationError, parseAndValidateEventStructure } from './validation.js';

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

export async function handleHealth(): Promise<Response> {
  return jsonResponse(200, { status: 'ok' });
}

export async function handleDecideRaw(
  rawBody: string,
  store: SessionStore = getDefaultStore()
): Promise<{ status: number; body: unknown }> {
  try {
    const { event, tsMs } = parseAndValidateEventStructure(rawBody);
    const res = await store.handleEvent(event, tsMs);
    return res;
  } catch (err) {
    if (err instanceof ValidationError) {
      return { status: err.status, body: { error: err.code } };
    }
    console.error('Unhandled /decide error:', err);
    return { status: 500, body: { error: 'INTERNAL_ERROR' } };
  }
}

export async function handleDecide(
  request: Request,
  store: SessionStore = getDefaultStore()
): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse(400, { error: 'MALFORMED_JSON' });
  }
  const { status, body } = await handleDecideRaw(rawBody, store);
  return jsonResponse(status, body);
}

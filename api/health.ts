import { handleHealth } from '../src/handler.js';

export async function GET(): Promise<Response> {
  return handleHealth();
}

import { handleDecide } from '../src/handler.js';

export async function POST(request: Request): Promise<Response> {
  return handleDecide(request);
}

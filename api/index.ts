export async function GET(): Promise<Response> {
  return new Response(
    JSON.stringify({
      service: 'Night Watch — Real-Time Fraud Rule Engine',
      status: 'ok',
      endpoints: {
        health: 'GET /health',
        decide: 'POST /decide',
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }
  );
}

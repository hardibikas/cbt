import { sweep_ } from '../lib/cbt.js';

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  const swept = await sweep_(null, 100);
  return Response.json({ ok: true, swept });
}
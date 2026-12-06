import { adminRequest } from '../lib/cbt.js';

export async function POST(request) {
  try {
    const { pin, action, payload } = await request.json();
    const data = await adminRequest(pin, action, payload);
    return Response.json({ ok: true, data });
  } catch (e) {
    return Response.json({ ok: false, error: e.message || 'Server error' }, { status: e.user ? 400 : 500 });
  }
}
import { studentRequest } from '../lib/cbt.js';

export async function POST(request) {
  try {
    const { action, payload } = await request.json();
    const data = await studentRequest(action, payload);
    return Response.json({ ok: true, data });
  } catch (e) {
    return Response.json({ ok: false, error: e.message || 'Server error' }, { status: e.user ? 400 : 500 });
  }
}
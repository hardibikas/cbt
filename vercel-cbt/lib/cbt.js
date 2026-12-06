import crypto from 'node:crypto';

const Q_TYPES_ = ['pg', 'mcma', 'tf', 'matching', 'short', 'essay'];
const LOG_TYPES_ = ['tab_hidden', 'blur', 'fullscreen_exit', 'devtools', 'copy', 'paste', 'cut',
  'contextmenu', 'keyboard', 'print', 'resize', 'reload', 'other'];
const COUNTED_ = { tab_hidden: 1, blur: 1, fullscreen_exit: 1, devtools: 1 };
const SESS_FIELDS_ = 'id,exam_id,student_id,status,started_at,deadline_at,violations,locked_reason,q_order,opt_order,finished_at,total_score,essay_pending';
const FAIL_MEM = new Map();

/* ===================== UTILITAS ===================== */
function fail_(msg, code) {
  const e = new Error(code ? code + '|' + msg : msg);
  e.user = true;
  throw e;
}
function cfg_(k) {
  const v = process.env[k];
  if (!v || !v.trim()) throw new Error(`Environment Variable "${k}" belum diisi di Vercel.`);
  return v.trim();
}
function id_(v) { const n = Number(v); if (!Number.isInteger(n) || n <= 0) fail_('ID tidak valid'); return n; }
function sid_(v) { const s = String(v || ''); if (!/^[A-Za-z0-9-]{6,64}$/.test(s)) fail_('ID sesi tidak valid'); return s; }
function idsIn_(arr) {
  if (!Array.isArray(arr) || !arr.length) fail_('Tidak ada data yang dipilih');
  if (arr.length > 2000) fail_('Terlalu banyak data dipilih');
  return '(' + arr.map(id_).join(',') + ')';
}
function str_(v, max, req, label) {
  const s = String(v == null ? '' : v).trim();
  if (req && !s) fail_((label || 'Data') + ' wajib diisi');
  if (s.length > max) fail_((label || 'Data') + ' terlalu panjang (maks ' + max + ' karakter)');
  return s;
}
function num_(v, min, max, def) { const n = Number(v); return isFinite(n) ? Math.min(max, Math.max(min, n)) : def; }
function bool_(v) { return v === true || v === 'true' || v === 1; }
function dt_(v) { if (!v) return null; const d = new Date(v); if (isNaN(d.getTime())) fail_('Format tanggal/jam tidak valid'); return d.toISOString(); }
const nowIso_ = () => new Date().toISOString();
const round2_ = n => Math.round(n * 100) / 100;
const norm_ = s => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
function chunk_(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }
function shuffle_(a) {
  const r = a.slice();
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}
const sha256_ = s => crypto.createHash('sha256').update(String(s), 'utf8').digest('base64');
const pinHash_ = pin => sha256_('cbt-admin-pin:' + pin);
const hashPw_ = (pw, salt) => sha256_(salt + ':' + pw);
const token_ = () => crypto.randomBytes(32).toString('hex');
function rand_(len) {
  const cs = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += cs[buf[i] % cs.length];
  return s;
}
function hasAns_(v) {
  if (v == null || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).some(k => v[k] != null && v[k] !== '');
  return true;
}
function classOk_(exam, stu) {
  const list = String(exam.class_names || '').split(',').map(norm_).filter(Boolean);
  return !list.length || list.indexOf(norm_(stu.class_name)) >= 0;
}

/* ===================== SUPABASE ===================== */
const sbBase_ = () => cfg_('SUPABASE_URL').replace(/\/+$/, '');
function sbHeaders_(extra) {
  const key = cfg_('SUPABASE_SERVICE_KEY');
  const h = Object.assign({ apikey: key, 'Content-Type': 'application/json' }, extra || {});
  if (!key.startsWith('sb_secret_')) h.Authorization = 'Bearer ' + key;
  return h;
}
async function sb_(endpoint, method = 'GET', payload = null, extra = {}) {
  const opts = { method: method.toUpperCase(), headers: sbHeaders_(extra) };
  if (payload !== null && payload !== undefined) opts.body = JSON.stringify(payload);
  const res = await fetch(sbBase_() + '/rest/v1/' + endpoint, opts);
  const txt = await res.text();
  if (!res.ok) {
    console.error('SB', res.status, method, endpoint, txt);
    throw new Error(`Kesalahan database (${res.status}): ${txt.slice(0, 160)}`);
  }
  return txt ? JSON.parse(txt) : [];
}
async function one_(endpoint) {
  const r = await sb_(endpoint + (endpoint.includes('?') ? '&' : '?') + 'limit=1');
  return r.length ? r[0] : null;
}
async function sbAll_(endpoint) {
  let out = [], off = 0;
  for (;;) {
    const rows = await sb_(endpoint + (endpoint.includes('?') ? '&' : '?') + 'limit=1000&offset=' + off);
    out = out.concat(rows);
    if (rows.length < 1000 || off >= 100000) break;
    off += 1000;
  }
  return out;
}
async function sbMany_(reqs) {
  for (const group of chunk_(reqs, 40)) {
    const rs = await Promise.all(group.map(r => fetch(sbBase_() + '/rest/v1/' + r.endpoint, {
      method: (r.method || 'PATCH').toUpperCase(),
      headers: sbHeaders_(r.extra),
      body: r.body !== undefined ? JSON.stringify(r.body) : undefined
    })));
    for (const res of rs) {
      if (!res.ok) throw new Error(`Kesalahan database (${res.status})`);
    }
  }
}
async function getSetting_(key) {
  const r = await one_('app_settings?select=value&key=eq.' + encodeURIComponent(key));
  return r ? r.value : null;
}
async function setSetting_(key, value) {
  await sb_('app_settings?on_conflict=key', 'POST', { key, value: String(value ?? '') }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
}
async function schoolName_() {
  return (await getSetting_('school_name')) || process.env.SCHOOL_NAME || 'CBT Online';
}
async function logAdmin_(action, detail) {
  try { await sb_('admin_logs', 'POST', { action, detail: String(detail || '').slice(0, 500) }, { Prefer: 'return=minimal' }); } catch {}
}

/* ===================== PENILAIAN ===================== */
function gradeOne_(q, a) {
  const c = q.correct_answer;
  switch (q.q_type) {
    case 'pg': return a != null && String(a).trim().toUpperCase() === String(c).trim().toUpperCase() ? 1 : 0;
    case 'tf': {
      if (c && typeof c === 'object' && !Array.isArray(c)) {
        const ids = Object.keys(c); if (!ids.length) return 0;
        let ok = 0;
        ids.forEach(i => { if (a && typeof a === 'object' && String(a[i] || '').trim().toUpperCase() === String(c[i]).trim().toUpperCase()) ok++; });
        return ok / ids.length;
      }
      return a != null && String(a).trim().toUpperCase() === String(c).trim().toUpperCase() ? 1 : 0;
    }
    case 'mcma': {
      const key = (Array.isArray(c) ? c : String(c || '').split(',')).map(x => String(x).trim().toUpperCase()).filter(Boolean);
      const ans = (Array.isArray(a) ? a : []).map(x => String(x).trim().toUpperCase()).filter(Boolean);
      if (!key.length) return 0;
      const ks = new Set(key), as = new Set(ans);
      return ks.size === as.size && key.every(k => as.has(k)) ? 1 : 0;
    }
    case 'matching': {
      if (!c || typeof c !== 'object') return 0;
      const ids = Object.keys(c); if (!ids.length) return 0;
      let ok = 0; ids.forEach(i => { if (a && typeof a === 'object' && a[i] === c[i]) ok++; });
      return ok / ids.length;
    }
    case 'short': {
      const acc = (Array.isArray(c) ? c : String(c || '').split('|')).map(norm_).filter(Boolean);
      return a != null && acc.includes(norm_(a)) ? 1 : 0;
    }
  }
  return 0;
}
function grade_(questions, order, answers) {
  const byId = Object.fromEntries(questions.map(q => [q.id, q]));
  let auto = 0, max = 0;
  const detail = {}, essayIds = [];
  (order || []).forEach(id => {
    const q = byId[id]; if (!q) return;
    const pts = Number(q.points) || 0; max += pts;
    if (q.q_type === 'essay') { essayIds.push(q.id); return; }
    const frac = gradeOne_(q, (answers || {})[id]);
    detail[id] = frac; auto += pts * frac;
  });
  return { auto: round2_(auto), max: round2_(max), detail, essayIds };
}
const orderOf_ = (sess, qs) => (sess.q_order && sess.q_order.length) ? sess.q_order : qs.map(q => q.id);
function essaySum_(qs, order, manual) {
  if (!manual) return 0;
  const byId = Object.fromEntries(qs.map(q => [q.id, q]));
  let sum = 0;
  (order || []).forEach(id => { const q = byId[id]; if (q && q.q_type === 'essay') sum += Math.min(Number(q.points) || 0, Math.max(0, Number(manual[id]) || 0)); });
  return round2_(sum);
}
async function finalize_(sess, exam, ansOverride, reason) {
  const qs = await sbAll_('questions?select=id,q_type,options,correct_answer,points&exam_id=eq.' + sess.exam_id);
  let ans = ansOverride;
  if (!ans) { const r = await one_('exam_sessions?select=answers&id=eq.' + sess.id); ans = (r && r.answers) || {}; }
  const g = grade_(qs, orderOf_(sess, qs), ans);
  const patch = {
    status: 'completed', finished_at: nowIso_(), answers: ans, auto_points: g.auto, max_points: g.max, essay_points: 0,
    total_score: g.max ? round2_(g.auto / g.max * 100) : 0, essay_pending: g.essayIds.length > 0, item_scores: g.detail,
    finish_reason: reason, locked_reason: null
  };
  const rows = await sb_('exam_sessions?id=eq.' + sess.id + '&status=in.(in_progress,locked)&select=' + SESS_FIELDS_, 'PATCH', patch, { Prefer: 'return=representation' });
  return rows.length ? rows[0] : await one_('exam_sessions?select=' + SESS_FIELDS_ + '&id=eq.' + sess.id);
}
export async function sweep_(examId = null, limit = 30) {
  const cutoff = encodeURIComponent(new Date(Date.now() - 5000).toISOString());
  let q = `exam_sessions?select=${SESS_FIELDS_}&status=in.(in_progress,locked)&deadline_at=lt.${cutoff}&limit=${limit}`;
  if (examId) q += '&exam_id=eq.' + examId;
  const list = await sb_(q);
  const exams = {}; let n = 0;
  for (const s of list) {
    const ex = exams[s.exam_id] || (exams[s.exam_id] = await one_('exams?id=eq.' + s.exam_id));
    if (ex) { await finalize_(s, ex, null, 'timeout'); n++; }
  }
  return n;
}

/* ===================== VALIDASI SOAL ===================== */
function validateQ_(q, examId) {
  const t = String(q.q_type || '').trim().toLowerCase();
  if (!Q_TYPES_.includes(t)) fail_('Tipe soal tidak dikenal: "' + t + '"');
  const out = { exam_id: examId, q_type: t, question_text: str_(q.question_text, 5000, true, 'Pertanyaan'), media_type: null, media_url: null, options: null, correct_answer: null, points: num_(q.points, 0, 100, 1) };
  if (out.points <= 0) fail_('Bobot harus lebih dari 0');
  const url = str_(q.media_url, 500);
  if (url) {
    if (!/^https:\/\//i.test(url)) fail_('URL media harus diawali https://');
    out.media_url = url; out.media_type = String(q.media_type || 'image').toLowerCase() === 'audio' ? 'audio' : 'image';
  }
  const keyOf = v => String(v == null ? '' : v).trim().toUpperCase();
  if (t === 'pg' || t === 'mcma') {
    const opts = (Array.isArray(q.options) ? q.options : []).map(o => ({ key: keyOf(o && o.key), text: str_(o && o.text, 1000, true, 'Teks opsi') }));
    if (opts.length < 2 || opts.length > 5) fail_('Jumlah opsi harus 2–5');
    const keys = opts.map(o => o.key);
    if (keys.some(k => !/^[A-E]$/.test(k)) || new Set(keys).size !== keys.length) fail_('Kunci opsi harus unik (A–E)');
    out.options = opts;
    if (t === 'pg') { const c = keyOf(q.correct_answer); if (!keys.includes(c)) fail_('Kunci jawaban tidak ada di opsi'); out.correct_answer = c; }
    else { const arr = (Array.isArray(q.correct_answer) ? q.correct_answer : String(q.correct_answer || '').split(',')).map(keyOf).filter(Boolean); if (!arr.length || arr.some(k => !keys.includes(k))) fail_('Kunci PG kompleks tidak valid'); out.correct_answer = [...new Set(arr)]; }
  } else if (t === 'tf') {
    if (Array.isArray(q.options) && q.options.length && q.options[0] && q.options[0].id != null) {
      const stmts = q.options.map(x => ({ id: str_(x.id, 10, true, 'ID pernyataan'), text: str_(x.text, 1000, true, 'Teks pernyataan') }));
      if (stmts.length < 1 || stmts.length > 12) fail_('Benar/Salah butuh 1–12 pernyataan');
      const c = q.correct_answer && typeof q.correct_answer === 'object' && !Array.isArray(q.correct_answer) ? q.correct_answer : {};
      const cleanC = {};
      stmts.forEach(x => {
        const val = keyOf(c[x.id]);
        const mapped = ['T', 'B', 'BENAR', 'TRUE'].includes(val) ? 'T' : ['F', 'S', 'SALAH', 'FALSE'].includes(val) ? 'F' : '';
        if (!mapped) fail_('Kunci untuk "' + x.text + '" harus Benar (B/T) atau Salah (S/F)');
        cleanC[x.id] = mapped;
      });
      out.options = stmts; out.correct_answer = cleanC;
    } else {
      const val = keyOf(q.correct_answer);
      const c = ['T', 'B', 'BENAR', 'TRUE'].includes(val) ? 'T' : ['F', 'S', 'SALAH', 'FALSE'].includes(val) ? 'F' : '';
      if (!c) fail_('Kunci Benar/Salah harus B/T atau S/F');
      out.options = [{ key: 'T', text: 'Benar' }, { key: 'F', text: 'Salah' }]; out.correct_answer = c;
    }
  } else if (t === 'matching') {
    const o = q.options || {};
    const L = (Array.isArray(o.left) ? o.left : []).map(x => ({ id: str_(x && x.id, 10, true, 'ID kiri'), text: str_(x && x.text, 500, true, 'Teks kiri') }));
    const R = (Array.isArray(o.right) ? o.right : []).map(x => ({ id: str_(x && x.id, 10, true, 'ID kanan'), text: str_(x && x.text, 500, true, 'Teks kanan') }));
    if (L.length < 2 || L.length > 12) fail_('Menjodohkan butuh 2–12 pasangan');
    const rIds = R.map(x => x.id); const c = q.correct_answer && typeof q.correct_answer === 'object' ? q.correct_answer : {};
    L.forEach(x => { if (!rIds.includes(c[x.id])) fail_('Pasangan untuk "' + x.text + '" tidak valid'); });
    out.options = { left: L, right: R }; out.correct_answer = c;
  } else if (t === 'short') {
    const arr = (Array.isArray(q.correct_answer) ? q.correct_answer : String(q.correct_answer || '').split('|')).map(s => str_(s, 200)).filter(Boolean);
    if (!arr.length) fail_('Isian singkat butuh minimal satu jawaban benar');
    out.correct_answer = arr;
  } else { out.correct_answer = str_(q.correct_answer, 2000); }
  return out;
}

/* ===================== ADMIN ===================== */
async function checkPin_(pin) {
  const envPin = String(process.env.ADMIN_PIN || '123456').trim();
  const envHash = pinHash_(envPin);
  if ((await getSetting_('admin_pin_code_last')) !== envHash) {
    await setSetting_('admin_pin_hash', envHash);
    await setSetting_('admin_pin_code_last', envHash);
  }
  const activeHash = (await getSetting_('admin_pin_hash')) || envHash;
  const f = FAIL_MEM.get('pin') || { n: 0, exp: 0 };
  if (f.n >= 5 && Date.now() < f.exp) fail_('Terlalu banyak percobaan. Coba lagi nanti.');
  if (pinHash_(String(pin || '')) !== activeHash) {
    FAIL_MEM.set('pin', { n: f.n + 1, exp: Date.now() + 600000 });
    fail_('PIN Admin salah!');
  }
  FAIL_MEM.delete('pin');
}

export async function adminRequest(pin, action, payload = {}) {
  await checkPin_(pin);
  const fn = ADMIN_[action];
  if (!fn) fail_('Aksi tidak dikenal');
  return await fn(payload || {});
}

const ADMIN_ = {
  async getDashboard() {
    const [exams, rawStudents, sess, school_name] = await Promise.all([
      sbAll_('exams?order=id.asc'),
      sbAll_('students?select=id,nis,name,class_name,pass_hash,created_at&order=class_name.asc,name.asc'),
      sbAll_('exam_sessions?select=status,exam_id,total_score'),
      schoolName_()
    ]);
    const students = rawStudents.map(s => ({ id: s.id, nis: s.nis, name: s.name, class_name: s.class_name, created_at: s.created_at, has_password: !!s.pass_hash }));
    const stats = { students: students.length, exams: exams.length, active_exams: exams.filter(e => e.is_active).length, in_progress: 0, locked: 0, completed: 0 };
    const exam_stats = {};
    sess.forEach(s => {
      if (stats[s.status] !== undefined) stats[s.status]++;
      if (s.status === 'completed') {
        const e = exam_stats[s.exam_id] || (exam_stats[s.exam_id] = { n: 0, sum: 0 });
        e.n++; e.sum += Number(s.total_score) || 0;
      }
    });
    Object.keys(exam_stats).forEach(k => { exam_stats[k].avg = round2_(exam_stats[k].sum / exam_stats[k].n); delete exam_stats[k].sum; });
    return { exams, students, stats, exam_stats, school_name };
  },
  async getSettings() { return { school_name: await schoolName_() }; },
  async saveSettings(p) { await setSetting_('school_name', str_(p.school_name, 100, false)); await logAdmin_('saveSettings', p.school_name); return { ok: true }; },
  async changePin(p) {
    const pin = String(p.new_pin || '');
    if (pin.length < 6 || pin.length > 64) fail_('PIN baru minimal 6 karakter');
    await setSetting_('admin_pin_hash', pinHash_(pin)); await logAdmin_('changePin', ''); return { ok: true };
  },
  async getAdminLogs(p) { return sb_('admin_logs?select=*&order=id.desc&limit=' + Math.round(num_(p.limit, 1, 500, 100))); },
  async exportBackup() {
    const [exams, questions, students, sessions] = await Promise.all([
      sbAll_('exams?order=id.asc'), sbAll_('questions?order=id.asc'),
      sbAll_('students?select=id,nis,name,class_name,created_at&order=id.asc'), sbAll_('exam_sessions?order=created_at.asc')
    ]);
    return { exported_at: nowIso_(), exams, questions, students, sessions };
  },
  async saveExam(p) {
    const row = {
      title: str_(p.title, 150, true, 'Judul ujian'),
      token: str_(p.token, 20, true, 'Token').toUpperCase().replace(/[^A-Z0-9]/g, ''),
      subject: str_(p.subject, 100), class_names: str_(p.class_names, 300),
      duration_minutes: Math.round(num_(p.duration_minutes, 1, 600, 60)), max_violations: Math.round(num_(p.max_violations, 0, 50, 3)),
      kkm: num_(p.kkm, 0, 100, 70), question_count: Math.round(num_(p.question_count, 0, 1000, 0)),
      start_at: dt_(p.start_at), end_at: dt_(p.end_at), is_active: bool_(p.is_active),
      shuffle_questions: bool_(p.shuffle_questions), shuffle_options: bool_(p.shuffle_options), show_result: bool_(p.show_result)
    };
    if (!row.token) fail_('Token hanya boleh huruf dan angka');
    if (row.start_at && row.end_at && new Date(row.end_at) <= new Date(row.start_at)) fail_('Jam selesai harus setelah jam mulai');
    const res = p.id ? await sb_('exams?id=eq.' + id_(p.id), 'PATCH', row, { Prefer: 'return=representation' }) : await sb_('exams', 'POST', row, { Prefer: 'return=representation' });
    await logAdmin_('saveExam', row.title); return res;
  },
  async deleteExam(p) {
    const id = id_(p.id);
    await sb_('violation_logs?exam_id=eq.' + id, 'DELETE'); await sb_('exam_sessions?exam_id=eq.' + id, 'DELETE');
    await sb_('questions?exam_id=eq.' + id, 'DELETE'); await sb_('exams?id=eq.' + id, 'DELETE');
    await logAdmin_('deleteExam', 'id ' + id); return { ok: true };
  },
  async duplicateExam(p) {
    const ex = await one_('exams?id=eq.' + id_(p.id)); if (!ex) fail_('Ujian tidak ditemukan');
    const copy = { ...ex }; delete copy.id; delete copy.created_at;
    copy.title = (ex.title + ' (Salinan)').slice(0, 150); copy.token = rand_(6); copy.is_active = false;
    const [created] = await sb_('exams', 'POST', copy, { Prefer: 'return=representation' });
    const qs = (await sbAll_('questions?exam_id=eq.' + ex.id + '&order=sort_order.asc,id.asc')).map(q => { const c = { ...q }; delete c.id; delete c.created_at; c.exam_id = created.id; return c; });
    for (const g of chunk_(qs, 200)) await sb_('questions', 'POST', g, { Prefer: 'return=minimal' });
    await logAdmin_('duplicateExam', ex.title); return [created];
  },
  async saveStudents(rows) {
    if (!Array.isArray(rows) || !rows.length) fail_('Tidak ada data siswa');
    if (rows.length > 2000) fail_('Maksimal 2000 siswa per import');
    const seen = {}, clean = [], errs = [];
    rows.forEach((r, i) => {
      try { const nis = str_(r.nis, 30, true, 'NIS'); if (seen[nis]) return; seen[nis] = 1; clean.push({ nis, name: str_(r.name, 100, true, 'Nama'), class_name: str_(r.class_name, 50), password: str_(r.password, 50) }); }
      catch (e) { errs.push(`Baris ${i + 1}: ${e.message}`); }
    });
    if (errs.length) fail_(errs.slice(0, 5).join('; '));
    const existing = {}; (await sbAll_('students?select=nis')).forEach(s => { existing[s.nis] = 1; });
    const A = [], B = [], C = [], created = [];
    clean.forEach(c => {
      const base = { nis: c.nis, name: c.name, class_name: c.class_name };
      if (existing[c.nis]) {
        if (c.password) { const salt = token_().slice(0, 16); C.push({ ...base, pass_salt: salt, pass_hash: hashPw_(c.password, salt) }); } else A.push(base);
      } else {
        const pw = c.password || rand_(6), salt = token_().slice(0, 16);
        B.push({ ...base, pass_salt: salt, pass_hash: hashPw_(pw, salt) });
        created.push({ nis: c.nis, name: c.name, class_name: c.class_name, password: pw });
      }
    });
    for (const g of [A, B, C]) for (const part of chunk_(g, 500)) await sb_('students?on_conflict=nis', 'POST', part, { Prefer: 'resolution=merge-duplicates,return=minimal' });
    await logAdmin_('saveStudents', `${clean.length} siswa (${created.length} baru)`);
    return { saved: clean.length, created };
  },
  async updateStudent(p) {
    const id = id_(p.id);
    const row = { nis: str_(p.nis, 30, true, 'NIS'), name: str_(p.name, 100, true, 'Nama'), class_name: str_(p.class_name, 50) };
    if (await one_('students?select=id&nis=eq.' + encodeURIComponent(row.nis) + '&id=neq.' + id)) fail_('NIS sudah dipakai siswa lain');
    const pw = str_(p.password, 50);
    if (pw) { const salt = token_().slice(0, 16); row.pass_salt = salt; row.pass_hash = hashPw_(pw, salt); row.session_token = null; }
    await sb_('students?id=eq.' + id, 'PATCH', row, { Prefer: 'return=minimal' }); return { ok: true };
  },
  async deleteStudent(p) { return ADMIN_.deleteStudents({ ids: [p.id] }); },
  async deleteStudents(p) {
    const list = idsIn_(p.ids);
    await sb_('violation_logs?student_id=in.' + list, 'DELETE'); await sb_('exam_sessions?student_id=in.' + list, 'DELETE'); await sb_('students?id=in.' + list, 'DELETE');
    await logAdmin_('deleteStudents', list); return { ok: true };
  },
  async resetPasswords(p) {
    let q = 'students?select=id,nis,name,class_name';
    if (Array.isArray(p.ids) && p.ids.length) q += '&id=in.' + idsIn_(p.ids);
    else if (p.class_name) q += '&class_name=eq.' + encodeURIComponent(str_(p.class_name, 50));
    else if (!p.all) fail_('Pilih siswa atau kelas');
    const list = await sbAll_(q); if (!list.length) fail_('Tidak ada siswa yang cocok');
    const cards = [], rows = [];
    list.forEach(s => {
      const pw = rand_(6), salt = token_().slice(0, 16);
      rows.push({ nis: s.nis, name: s.name, class_name: s.class_name, pass_salt: salt, pass_hash: hashPw_(pw, salt), session_token: null });
      cards.push({ nis: s.nis, name: s.name, class_name: s.class_name, password: pw });
    });
    for (const part of chunk_(rows, 500)) await sb_('students?on_conflict=nis', 'POST', part, { Prefer: 'resolution=merge-duplicates,return=minimal' });
    await logAdmin_('resetPasswords', list.length + ' siswa'); return cards;
  },
  async unlockStudent(p) { await sb_('students?id=eq.' + id_(p.id), 'PATCH', { session_token: null, last_seen: null }, { Prefer: 'return=minimal' }); return { ok: true }; },
  async getQuestions(p) { return sbAll_('questions?exam_id=eq.' + id_(p.examId) + '&order=sort_order.asc,id.asc'); },
  async saveQuestions(arr) {
    if (!Array.isArray(arr) || !arr.length) fail_('Tidak ada soal');
    if (arr.length > 500) fail_('Maksimal 500 soal per penyimpanan');
    const rows = [], errs = [], counters = {};
    for (let i = 0; i < arr.length; i++) {
      try {
        const examId = id_(arr[i].exam_id);
        if (counters[examId] === undefined) {
          const last = await one_('questions?select=sort_order&exam_id=eq.' + examId + '&order=sort_order.desc');
          counters[examId] = last ? (Number(last.sort_order) || 0) : 0;
        }
        const row = validateQ_(arr[i], examId); row.sort_order = ++counters[examId]; rows.push(row);
      } catch (e) { errs.push(`Soal #${i + 1}: ${e.message}`); }
    }
    if (errs.length) fail_('Tidak ada soal disimpan. ' + errs.slice(0, 6).join(' | '));
    for (const g of chunk_(rows, 100)) await sb_('questions', 'POST', g, { Prefer: 'return=minimal' });
    await logAdmin_('saveQuestions', rows.length + ' soal'); return { saved: rows.length };
  },
  async updateQuestion(p) {
    const old = await one_('questions?select=id,exam_id&id=eq.' + id_(p.id)); if (!old) fail_('Soal tidak ditemukan');
    const row = validateQ_(p, old.exam_id); delete row.exam_id;
    await sb_('questions?id=eq.' + old.id, 'PATCH', row, { Prefer: 'return=minimal' }); return { ok: true };
  },
  async duplicateQuestion(p) {
    const q = await one_('questions?id=eq.' + id_(p.id)); if (!q) fail_('Soal tidak ditemukan');
    const last = await one_('questions?select=sort_order&exam_id=eq.' + q.exam_id + '&order=sort_order.desc');
    const c = { ...q }; delete c.id; delete c.created_at; c.sort_order = (last ? Number(last.sort_order) || 0 : 0) + 1;
    await sb_('questions', 'POST', c, { Prefer: 'return=minimal' }); return { ok: true };
  },
  async deleteQuestion(p) { return ADMIN_.deleteQuestions({ ids: [p.id] }); },
  async deleteQuestions(p) { await sb_('questions?id=in.' + idsIn_(p.ids), 'DELETE'); return { ok: true }; },
  async reorderQuestions(p) {
    const examId = id_(p.examId); if (!Array.isArray(p.ids) || !p.ids.length) fail_('Urutan kosong');
    await sbMany_(p.ids.map((id, i) => ({ endpoint: `questions?id=eq.${id_(id)}&exam_id=eq.${examId}`, method: 'PATCH', body: { sort_order: i + 1 }, extra: { Prefer: 'return=minimal' } })));
    return { ok: true };
  },
  async uploadMedia(p) {
    const mime = String(p.mimeType || '').toLowerCase();
    if (!/^(image\/(png|jpe?g|gif|webp)|audio\/(mpeg|mp3|ogg|wav|x-wav|mp4|aac|webm))$/.test(mime)) fail_('Hanya gambar atau audio yang diizinkan');
    const bytes = Buffer.from(String(p.base64 || ''), 'base64');
    if (!bytes.length || bytes.length > 3 * 1024 * 1024) fail_('Ukuran file maksimal 3 MB untuk upload langsung.');
    const safe = String(p.filename || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-60);
    const path = `${Date.now()}_${safe}`; const url = sbBase_();
    const hdr = { apikey: cfg_('SUPABASE_SERVICE_KEY'), 'Content-Type': mime };
    if (!hdr.apikey.startsWith('sb_secret_')) hdr.Authorization = 'Bearer ' + hdr.apikey;
    const res = await fetch(`${url}/storage/v1/object/cbt-media/${path}`, { method: 'POST', headers: hdr, body: bytes });
    if (!res.ok) throw new Error(`Upload gagal (${res.status}). Pastikan bucket "cbt-media" ada & Public.`);
    return { url: `${url}/storage/v1/object/public/cbt-media/${path}` };
  },
  async getMonitor(p) {
    const examId = id_(p.examId); await sweep_(examId, 30);
    const [exam, sess, students] = await Promise.all([
      one_('exams?id=eq.' + examId),
      sbAll_('exam_sessions?select=id,status,violations,answers,q_order,deadline_at,last_seen,started_at,locked_reason,total_score,students(id,nis,name,class_name)&exam_id=eq.' + examId),
      sbAll_('students?select=id,nis,name,class_name&order=class_name.asc,name.asc')
    ]);
    if (!exam) fail_('Ujian tidak ditemukan');
    const eligible = students.filter(s => classOk_(exam, s)), started = {};
    sess.forEach(s => { if (s.students) started[s.students.id] = 1; });
    return {
      serverNow: Date.now(), exam: { id: exam.id, title: exam.title, duration_minutes: exam.duration_minutes }, eligible: eligible.length,
      sessions: sess.map(s => ({
        id: s.id, status: s.status, violations: s.violations, locked_reason: s.locked_reason,
        nis: s.students?.nis, name: s.students?.name, class_name: s.students?.class_name,
        answered: Object.keys(s.answers || {}).filter(k => hasAns_(s.answers[k])).length, total: (s.q_order || []).length,
        deadline_at: s.deadline_at, last_seen: s.last_seen, total_score: s.total_score
      })),
      not_started: eligible.filter(s => !started[s.id]).slice(0, 500)
    };
  },
  async unlockSession(p) {
    const id = sid_(p.id), patch = { status: 'in_progress', locked_reason: null }, add = Math.round(num_(p.add_minutes, 0, 120, 0));
    if (add) { const s = await one_('exam_sessions?select=deadline_at&id=eq.' + id); if (s?.deadline_at) patch.deadline_at = new Date(new Date(s.deadline_at).getTime() + add * 60000).toISOString(); }
    const r = await sb_('exam_sessions?id=eq.' + id + '&status=eq.locked', 'PATCH', patch, { Prefer: 'return=representation' });
    if (!r.length) fail_('Sesi tidak dalam status terkunci'); await logAdmin_('unlockSession', id); return { ok: true };
  },
  async blockSession(p) { await sb_('exam_sessions?id=eq.' + sid_(p.id) + '&status=eq.in_progress', 'PATCH', { status: 'locked', locked_reason: 'Diblokir pengawas' }, { Prefer: 'return=minimal' }); return { ok: true }; },
  async addTime(p) {
    const id = sid_(p.id), add = Math.round(num_(p.minutes, 1, 120, 0)); if (!add) fail_('Isi menit tambahan (1–120)');
    const s = await one_('exam_sessions?select=deadline_at,status&id=eq.' + id);
    if (!s || s.status === 'completed') fail_('Sesi sudah selesai');
    await sb_('exam_sessions?id=eq.' + id, 'PATCH', { deadline_at: new Date(new Date(s.deadline_at).getTime() + add * 60000).toISOString() }, { Prefer: 'return=minimal' });
    return { ok: true };
  },
  async forceSubmit(p) {
    const sess = await one_('exam_sessions?select=' + SESS_FIELDS_ + '&id=eq.' + sid_(p.id)); if (!sess) fail_('Sesi tidak ditemukan');
    if (sess.status === 'completed') return { ok: true };
    await finalize_(sess, await one_('exams?id=eq.' + sess.exam_id), null, 'admin'); return { ok: true };
  },
  async deleteSession(p) {
    const id = sid_(p.id); await sb_('violation_logs?session_id=eq.' + id, 'DELETE'); await sb_('exam_sessions?id=eq.' + id, 'DELETE');
    await logAdmin_('deleteSession', id); return { ok: true };
  },
  async getViolationLogs(p) { return sbAll_('violation_logs?session_id=eq.' + sid_(p.sessionId) + '&order=id.asc'); },
  async getResults(p) {
    const examId = id_(p.examId); await sweep_(examId, 30);
    const [sessions, questions, exam] = await Promise.all([
      sbAll_('exam_sessions?select=id,exam_id,status,violations,total_score,auto_points,max_points,essay_points,essay_pending,answers,manual_scores,q_order,started_at,finished_at,finish_reason,locked_reason,students(nis,name,class_name)&exam_id=eq.' + examId + '&order=total_score.desc'),
      sbAll_('questions?exam_id=eq.' + examId + '&order=sort_order.asc,id.asc'),
      one_('exams?id=eq.' + examId)
    ]);
    sessions.forEach(s => { const ord = orderOf_(s, questions); s.essay_qids = questions.filter(q => q.q_type === 'essay' && ord.includes(q.id)).map(q => q.id); });
    return { sessions, questions, exam };
  },
  async gradeEssay(p) {
    const sid = sid_(p.sessionId), s = await one_('exam_sessions?select=id,exam_id,status,q_order,auto_points,max_points&id=eq.' + sid);
    if (!s || s.status !== 'completed') fail_('Sesi belum selesai');
    const qs = await sbAll_('questions?select=id,q_type,points&exam_id=eq.' + s.exam_id), byId = Object.fromEntries(qs.map(q => [q.id, q])), manual = {};
    Object.keys(p.manualScores || {}).forEach(k => { const q = byId[Number(k)]; if (q && q.q_type === 'essay') manual[k] = Math.min(Number(q.points) || 0, Math.max(0, Number(p.manualScores[k]) || 0)); });
    const essay = essaySum_(qs, s.q_order, manual), max = Number(s.max_points) || 0, total = max ? round2_((Number(s.auto_points) + essay) / max * 100) : 0;
    await sb_('exam_sessions?id=eq.' + sid, 'PATCH', { manual_scores: manual, essay_points: essay, total_score: total, essay_pending: false }, { Prefer: 'return=minimal' });
    return { total_score: total };
  },
  async regradeExam(p) {
    const examId = id_(p.examId);
    const [qs, sessions] = await Promise.all([
      sbAll_('questions?select=id,q_type,options,correct_answer,points&exam_id=eq.' + examId),
      sbAll_('exam_sessions?select=id,q_order,answers,manual_scores&exam_id=eq.' + examId + '&status=eq.completed')
    ]);
    const reqs = sessions.map(s => {
      const ord = orderOf_(s, qs), g = grade_(qs, ord, s.answers || {}), essay = essaySum_(qs, ord, s.manual_scores);
      return { endpoint: 'exam_sessions?id=eq.' + s.id, method: 'PATCH', extra: { Prefer: 'return=minimal' },
        body: { auto_points: g.auto, max_points: g.max, essay_points: essay, item_scores: g.detail, total_score: g.max ? round2_((g.auto + essay) / g.max * 100) : 0, essay_pending: g.essayIds.length > 0 && !s.manual_scores } };
    });
    if (reqs.length) await sbMany_(reqs);
    return { regraded: reqs.length };
  },
  async getAnalysis(p) {
    const examId = id_(p.examId);
    const [qs, sess] = await Promise.all([
      sbAll_('questions?exam_id=eq.' + examId + '&order=sort_order.asc,id.asc'),
      sbAll_('exam_sessions?select=id,answers,item_scores,total_score,q_order&exam_id=eq.' + examId + '&status=eq.completed&order=total_score.desc')
    ]);
    const n = sess.length, grp = Math.max(1, Math.ceil(n * 0.27)), upper = sess.slice(0, grp), lower = sess.slice(n - grp);
    const questions = qs.map(q => {
      const taken = sess.filter(s => orderOf_(s, qs).includes(q.id));
      const row = { id: q.id, q_type: q.q_type, question_text: q.question_text, answered_by: taken.length, difficulty: null, discrimination: null, distribution: null };
      if (q.q_type === 'essay' || !taken.length) return row;
      const sc = s => (s.item_scores && s.item_scores[q.id] != null) ? Number(s.item_scores[q.id]) : gradeOne_(q, (s.answers || {})[q.id]);
      row.difficulty = round2_(taken.reduce((a, s) => a + sc(s), 0) / taken.length);
      if (n >= 6) {
        const avg = arr => { const t = arr.filter(s => orderOf_(s, qs).includes(q.id)); return t.length ? t.reduce((a, s) => a + sc(s), 0) / t.length : 0; };
        row.discrimination = round2_(avg(upper) - avg(lower));
      }
      if (q.q_type === 'pg' || (q.q_type === 'tf' && typeof q.correct_answer === 'string') || q.q_type === 'mcma') {
        const d = {}; taken.forEach(s => { const a = (s.answers || {})[q.id]; (Array.isArray(a) ? a : (a ? [a] : [])).forEach(k => { d[k] = (d[k] || 0) + 1; }); });
        row.distribution = d;
      }
      return row;
    });
    return { n, questions };
  }
};

/* ===================== SISWA ===================== */
async function authStudent_(token) {
  token = String(token || '');
  if (!/^[a-f0-9]{32,80}$/.test(token)) fail_('Sesi login tidak valid. Silakan login ulang.', 'AUTH');
  const r = await one_('students?select=id,nis,name,class_name&session_token=eq.' + token);
  if (!r) fail_('Sesi login berakhir atau akun dipakai di perangkat lain.', 'AUTH');
  sb_('students?id=eq.' + r.id, 'PATCH', { last_seen: nowIso_() }, { Prefer: 'return=minimal' }).catch(() => {});
  return { id: r.id, nis: r.nis, name: r.name, class_name: r.class_name || '' };
}
async function ownSess_(stu, sid) {
  const s = await one_('exam_sessions?select=' + SESS_FIELDS_ + '&id=eq.' + sid_(sid));
  if (!s || Number(s.student_id) !== Number(stu.id)) fail_('Sesi ujian tidak ditemukan.', 'NOSESSION');
  return s;
}
function cleanQ_(q, order) {
  const o = { id: q.id, q_type: q.q_type, question_text: q.question_text, media_type: q.media_type, media_url: q.media_url, points: q.points, options: null };
  if (q.q_type === 'pg' || q.q_type === 'mcma' || q.q_type === 'tf') {
    let opts = Array.isArray(q.options) ? q.options : [];
    if (Array.isArray(order)) {
      const m = Object.fromEntries(opts.map(x => [x.key, x]));
      const ord = order.map(k => m[k]).filter(Boolean);
      if (ord.length === opts.length) opts = ord;
    }
    o.options = opts;
  } else if (q.q_type === 'matching' && q.options) {
    let right = q.options.right || [];
    if (Array.isArray(order)) {
      const m = Object.fromEntries(right.map(x => [x.id, x]));
      const ord = order.map(k => m[k]).filter(Boolean);
      if (ord.length === right.length) right = ord;
    }
    o.options = { left: q.options.left || [], right };
  }
  return o;
}
function cleanAnswers_(ans, order) {
  const out = {}; if (!ans || typeof ans !== 'object') return out;
  const allowed = new Set(order || []);
  Object.keys(ans).forEach(k => {
    if (!allowed.has(Number(k)) && !allowed.has(k)) return;
    const v = ans[k];
    if (typeof v === 'string') out[k] = v.slice(0, 5000);
    else if (Array.isArray(v)) out[k] = v.slice(0, 10).map(x => String(x).slice(0, 50));
    else if (v && typeof v === 'object') { const o = {}; Object.keys(v).slice(0, 30).forEach(kk => { o[String(kk).slice(0, 20)] = String(v[kk]).slice(0, 20); }); out[k] = o; }
  });
  return out;
}
function resultFor_(sess, exam) {
  if (sess.status !== 'completed') return null;
  if (!exam.show_result) return { shown: false };
  const sc = Number(sess.total_score) || 0;
  return { shown: true, score: sc, kkm: Number(exam.kkm) || 0, passed: sc >= (Number(exam.kkm) || 0), pending: !!sess.essay_pending };
}
async function stPayload_(stu, sess, exam) {
  if ((sess.status === 'in_progress' || sess.status === 'locked') && Date.now() > new Date(sess.deadline_at).getTime() + 3000) {
    sess = await finalize_(sess, exam, null, 'timeout');
  }
  const pub = await sbAll_('questions?select=id,q_type,question_text,media_type,media_url,options,points&exam_id=eq.' + sess.exam_id + '&order=sort_order.asc,id.asc');
  const byId = Object.fromEntries(pub.map(q => [q.id, q])), oo = sess.opt_order || {};
  const questions = sess.status === 'completed' ? [] : (sess.q_order || []).map(id => byId[id]).filter(Boolean).map(q => cleanQ_(q, oo[q.id]));
  const full = sess.status === 'completed' ? null : await one_('exam_sessions?select=answers&id=eq.' + sess.id);
  return {
    session: { id: sess.id, status: sess.status, deadline_at: sess.deadline_at, violations: sess.violations || 0, locked_reason: sess.locked_reason },
    exam: { id: exam.id, title: exam.title, duration_minutes: exam.duration_minutes, max_violations: exam.max_violations, show_result: !!exam.show_result },
    serverNow: Date.now(), questions, answers: (full && full.answers) || {}, result: resultFor_(sess, exam)
  };
}

export async function studentRequest(action, payload = {}) {
  if (action === 'info') return { school_name: await schoolName_(), serverNow: Date.now() };
  if (action === 'login') {
    const nis = str_(payload.nis, 30, true, 'NIS'), pw = String(payload.password || '').slice(0, 100);
    const f = FAIL_MEM.get('lf_' + nis) || { n: 0, exp: 0 };
    if (f.n >= 5 && Date.now() < f.exp) fail_('Terlalu banyak percobaan. Coba lagi nanti.');
    const s = await one_('students?select=id,nis,name,class_name,pass_hash,pass_salt,session_token,last_seen&nis=eq.' + encodeURIComponent(nis));
    if (!s || !s.pass_hash || hashPw_(pw, s.pass_salt) !== s.pass_hash) {
      FAIL_MEM.set('lf_' + nis, { n: f.n + 1, exp: Date.now() + 300000 });
      fail_('NIS atau password salah.');
    }
    FAIL_MEM.delete('lf_' + nis);
    if (s.session_token && s.last_seen && (Date.now() - new Date(s.last_seen).getTime() < 120000)) {
      fail_('Akun ini sedang aktif di perangkat lain. Tunggu 2 menit atau minta pengawas mereset login.');
    }
    const tok = token_();
    await sb_('students?id=eq.' + s.id, 'PATCH', { session_token: tok, last_seen: nowIso_() }, { Prefer: 'return=minimal' });
    return { token: tok, student: { id: s.id, nis: s.nis, name: s.name, class_name: s.class_name || '' }, school_name: await schoolName_(), serverNow: Date.now() };
  }

  const stu = await authStudent_(payload.token);
  if (action === 'logout') {
    await sb_(`students?id=eq.${stu.id}&session_token=eq.${payload.token}`, 'PATCH', { session_token: null, last_seen: null }, { Prefer: 'return=minimal' });
    return { ok: true };
  }
  if (action === 'listExams') {
    const [exams, sess] = await Promise.all([
      sb_('exams?select=id,title,subject,duration_minutes,start_at,end_at,class_names,show_result,kkm&is_active=eq.true&order=id.desc'),
      sb_('exam_sessions?select=exam_id,status,total_score,essay_pending&student_id=eq.' + stu.id)
    ]);
    const sBy = Object.fromEntries(sess.map(s => [s.exam_id, s])), now = Date.now();
    const list = exams.filter(e => classOk_(e, stu)).map(e => {
      const s = sBy[e.id];
      let state = 'open';
      if (e.start_at && now < new Date(e.start_at).getTime()) state = 'upcoming';
      else if (e.end_at && now > new Date(e.end_at).getTime()) state = 'ended';
      const o = { id: e.id, title: e.title, subject: e.subject, duration_minutes: e.duration_minutes, start_at: e.start_at, end_at: e.end_at, state, session_status: s ? s.status : 'none' };
      if (s && s.status === 'completed' && e.show_result) o.score = Number(s.total_score) || 0;
      return o;
    });
    return { exams: list, serverNow: now, student: stu };
  }
  if (action === 'startExam') {
    const examId = id_(payload.examId), exam = await one_('exams?id=eq.' + examId);
    if (!exam || !exam.is_active) fail_('Ujian tidak tersedia.');
    if (!classOk_(exam, stu)) fail_('Ujian ini tidak ditujukan untuk kelas Anda.');
    const existing = await one_(`exam_sessions?select=${SESS_FIELDS_}&exam_id=eq.${examId}&student_id=eq.${stu.id}`);
    if (existing) { if (existing.status === 'completed') fail_('Anda sudah menyelesaikan ujian ini.'); return stPayload_(stu, existing, exam); }
    if (norm_(payload.examToken) !== norm_(exam.token)) fail_('Token ujian salah.');
    const now = Date.now();
    if (exam.start_at && now < new Date(exam.start_at).getTime()) fail_('Ujian belum dimulai.');
    if (exam.end_at && now > new Date(exam.end_at).getTime()) fail_('Waktu ujian sudah berakhir.');
    const qs = await sbAll_('questions?select=id,q_type,options&exam_id=eq.' + examId + '&order=sort_order.asc,id.asc');
    if (!qs.length) fail_('Belum ada soal pada ujian ini.');
    const byId = Object.fromEntries(qs.map(q => [q.id, q]));
    let ids = qs.map(q => q.id);
    const cnt = Number(exam.question_count) || 0;
    if (cnt > 0 && cnt < ids.length) { const pick = new Set(shuffle_(ids).slice(0, cnt)); ids = ids.filter(i => pick.has(i)); }
    if (exam.shuffle_questions) ids = shuffle_(ids);
    const optOrder = {};
    ids.forEach(id => {
      const q = byId[id];
      if ((q.q_type === 'pg' || q.q_type === 'mcma') && exam.shuffle_options && Array.isArray(q.options)) optOrder[id] = shuffle_(q.options.map(o => o.key));
      if (q.q_type === 'matching' && q.options && Array.isArray(q.options.right)) optOrder[id] = shuffle_(q.options.right.map(o => o.id));
    });
    let deadline = now + (Number(exam.duration_minutes) || 60) * 60000;
    if (exam.end_at) deadline = Math.min(deadline, new Date(exam.end_at).getTime());
    const row = { exam_id: examId, student_id: stu.id, status: 'in_progress', started_at: new Date(now).toISOString(), deadline_at: new Date(deadline).toISOString(), q_order: ids, opt_order: optOrder, answers: {}, violations: 0, total_score: 0, last_seen: new Date(now).toISOString() };
    const ins = await sb_('exam_sessions?on_conflict=exam_id,student_id&select=' + SESS_FIELDS_, 'POST', row, { Prefer: 'return=representation,resolution=ignore-duplicates' });
    const sess = ins[0] || await one_(`exam_sessions?select=${SESS_FIELDS_}&exam_id=eq.${examId}&student_id=eq.${stu.id}`);
    return stPayload_(stu, sess, exam);
  }
  if (action === 'sync') {
    const sess = await ownSess_(stu, payload.sessionId);
    if (sess.status === 'completed') return { status: 'completed', serverNow: Date.now() };
    if (Date.now() > new Date(sess.deadline_at).getTime() + 3000) {
      const fin = await finalize_(sess, await one_('exams?id=eq.' + sess.exam_id), null, 'timeout');
      return { status: fin.status, serverNow: Date.now() };
    }
    if (sess.status === 'locked') return { status: sess.status, locked_reason: sess.locked_reason, deadline_at: sess.deadline_at, violations: sess.violations, serverNow: Date.now() };
    const clean = cleanAnswers_(payload.answers, sess.q_order);
    const r = await sb_(`exam_sessions?id=eq.${sess.id}&status=eq.in_progress&select=status,deadline_at,violations`, 'PATCH', { answers: clean, last_seen: nowIso_() }, { Prefer: 'return=representation' });
    if (!r.length) {
      const f = await one_('exam_sessions?select=' + SESS_FIELDS_ + '&id=eq.' + sess.id);
      return { status: f.status, locked_reason: f.locked_reason, deadline_at: f.deadline_at, violations: f.violations, serverNow: Date.now() };
    }
    return { status: 'in_progress', deadline_at: r[0].deadline_at, violations: r[0].violations, serverNow: Date.now() };
  }
  if (action === 'violation') {
    const sess = await ownSess_(stu, payload.sessionId);
    if (sess.status !== 'in_progress') return { status: sess.status, violations: sess.violations || 0 };
    const type = LOG_TYPES_.includes(payload.type) ? payload.type : 'other';
    await sb_('violation_logs', 'POST', { session_id: sess.id, exam_id: sess.exam_id, student_id: stu.id, type, detail: String(payload.detail || '').slice(0, 200), counted: !!COUNTED_[type] }, { Prefer: 'return=minimal' });
    if (!COUNTED_[type]) return { status: 'in_progress', violations: sess.violations || 0, counted: false };
    const n = (await sb_(`violation_logs?select=id&session_id=eq.${sess.id}&counted=eq.true`)).length;
    const exam = await one_('exams?select=max_violations&id=eq.' + sess.exam_id);
    const max = Number(exam && exam.max_violations) || 0, lock = max > 0 && n >= max;
    const patch = { violations: n }; if (lock) { patch.status = 'locked'; patch.locked_reason = `Melebihi batas pelanggaran (${n})`; }
    await sb_(`exam_sessions?id=eq.${sess.id}&status=eq.in_progress`, 'PATCH', patch, { Prefer: 'return=minimal' });
    return { status: lock ? 'locked' : 'in_progress', violations: n, max, counted: true };
  }
  if (action === 'submit') {
    const sess = await ownSess_(stu, payload.sessionId), exam = await one_('exams?id=eq.' + sess.exam_id);
    if (sess.status === 'completed') return { status: 'completed', result: resultFor_(sess, exam) };
    if (sess.status === 'locked') fail_('Ujian terkunci. Hubungi pengawas.', 'LOCKED');
    let ans = null; if (payload.answers && Date.now() <= new Date(sess.deadline_at).getTime() + 10000) ans = cleanAnswers_(payload.answers, sess.q_order);
    const fin = await finalize_(sess, exam, ans, Date.now() > new Date(sess.deadline_at).getTime() ? 'timeout' : 'submit');
    return { status: 'completed', result: resultFor_(fin, exam) };
  }
  fail_('Aksi tidak dikenal');
}
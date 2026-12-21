'use strict';
/* Sổ hành động — app riêng tư, mã hóa đầu-cuối.
   Dữ liệu chỉ rời máy ở dạng đã mã hóa AES-256-GCM, lên một thư mục Google Drive của chính bạn. */
{
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const pymd = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const addD = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const ddiff = (a, b) => Math.round((a - b) / 864e5);
const dmy = s => { const d = pymd(s); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(); };
const WD = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const dayNo = d => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
const md = (a, n) => ((a % n) + n) % n;
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const show = (id, on) => { $(id).hidden = !on; };

/* ================= Mã hóa ================= */
const te = new TextEncoder(), td = new TextDecoder();
const AAD = te.encode('sohanhdong-vault-v1');
const PW_ITER = 600000, RC_ITER = 200000;
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const b64 = u => { const b = new Uint8Array(u); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const ub64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64u = u => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ub64u = s => ub64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
async function pbkdf(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(pass.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function hkdfKey(ikm, salt) {
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('sohanhdong-kek-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function wrap(kek, raw) { const iv = rnd(12); return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kek, raw)) }; }
async function unwrap(kek, w) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub64(w.iv) }, kek, ub64(w.ct))); }
const importDek = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
const RCA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genRC = () => { const r = rnd(24); let s = ''; for (let i = 0; i < 24; i++) s += RCA[r[i] & 31]; return s.match(/.{4}/g).join('-'); };
const normRC = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
async function rcKek(code, salt, iter) { return pbkdf(normRC(code), salt, iter); }

/* ================= Lưu trữ trên máy (chỉ dữ liệu đã mã hóa) ================= */
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => { const r = indexedDB.open('sohanhdong', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('kv', mode); const r = fn(t.objectStore('kv')); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)) };
})();

/* ================= Trạng thái ================= */
let env = null;      // phong bì đã mã hóa (giống hệt file trên Drive)
let meta = {};       // fileId, folderId, folderName, remoteMod, dirty
let KR = null;       // keyring đang dùng
let V = null;        // sổ đã giải mã, chỉ nằm trong bộ nhớ khi đang mở khóa
let dek = null, dekRaw = null;
let rev = 0, pendingMerge = null, viaRecovery = false;
let QP = { version: '', tags: {}, motifs: [], quotes: [] };
const VNAME = 'sohanhdong.vault.json';
const DEF_FOLDER = 'Sổ hành động - dữ liệu mã hóa';

const newVault = () => ({ v: 1, entries: {}, quotes: {}, settings: { phases: [], pin: null, numFirst: true, aiKey: '', aiModel: 'claude-sonnet-5-5', lock: 5, updated: Date.now() }, draft: null });
function normV(v) { const n = newVault(); v = v || {}; return { ...n, ...v, entries: v.entries || {}, quotes: v.quotes || {}, settings: { ...n.settings, ...(v.settings || {}) } }; }
async function seal() {
  const iv = rnd(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, dek, te.encode(JSON.stringify(V)));
  return { app: 'sohanhdong', v: 1, kid: KR.kid, keyring: KR, iv: b64(iv), ct: b64(ct), at: Date.now() };
}
async function openWith(key, e) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub64(e.iv), additionalData: AAD }, key, ub64(e.ct));
  return normV(JSON.parse(td.decode(pt)));
}
const saveMeta = () => idb.set('meta', meta);
let saveQ = Promise.resolve();
function saveLocal() {
  rev++; meta.dirty = true;
  saveQ = saveQ.then(async () => { if (!V) return; env = await seal(); await idb.set('env', env); await saveMeta(); }).catch(e => console.error(e));
  scheduleSync();
  setSyncUI();
  return saveQ;
}
function mergeMap(a, b) { const o = { ...a }; for (const [id, x] of Object.entries(b || {})) { const l = o[id]; if (!l || (x.updated || 0) > (l.updated || 0)) o[id] = x; } return o; }
function mergeV(a, b) {
  return { ...a, entries: mergeMap(a.entries, b.entries), quotes: mergeMap(a.quotes, b.quotes),
    settings: (b.settings.updated || 0) > (a.settings.updated || 0) ? b.settings : a.settings, draft: a.draft };
}
function mergeKR(a, b) {
  const pick = (x, y) => !x ? y : !y ? x : ((y.updated || 0) > (x.updated || 0) ? y : x);
  const pk = new Map(); [...(a.pk || []), ...(b.pk || [])].forEach(p => { const o = pk.get(p.id); if (!o || (p.updated || 0) > (o.updated || 0)) pk.set(p.id, p); });
  return { ...a, pw: pick(a.pw, b.pw), rc: pick(a.rc, b.rc), pk: [...pk.values()] };
}

/* ================= Google Drive ================= */
const CID = () => (window.SHD_CONFIG && window.SHD_CONFIG.googleClientId) || localStorage.getItem('shd_cid') || '';
const REDIR = location.origin + location.pathname.replace(/index\.html$/, '');
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let tok = null;
try { tok = JSON.parse(sessionStorage.getItem('shd_tok') || 'null'); } catch (e) { tok = null; }
const tokenOk = () => !!(tok && tok.exp > Date.now() + 60e3);
function authUrl(prompt) {
  const st = b64u(rnd(16)); localStorage.setItem('shd_state', st);
  const p = new URLSearchParams({ client_id: CID(), redirect_uri: REDIR, response_type: 'token', scope: 'https://www.googleapis.com/auth/drive.file', include_granted_scopes: 'true', state: st });
  if (prompt) p.set('prompt', prompt);
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
}
function connectGoogle() {
  if (!CID()) { toast('Chưa có Google Client ID.'); return; }
  const url = authUrl();
  if (isIOS) { location.href = url; return; }
  localStorage.setItem('shd_popup', localStorage.getItem('shd_state'));
  const w = window.open(url, 'shd_oauth', 'width=520,height=680');
  if (!w) { localStorage.removeItem('shd_popup'); location.href = url; }
}
async function keepDraft() { if (!V) return; const d = readForm(); if (d['f-title'] || d['f-body'] || d['f-step']) { V.draft = { tab, editId, form: d }; await saveLocal(); } await saveQ; }
function handleHash(h) {
  const p = new URLSearchParams(String(h).replace(/^#/, ''));
  if (!p.has('access_token') && !p.has('error')) return false;
  const st = localStorage.getItem('shd_state'); localStorage.removeItem('shd_state');
  if (!st || p.get('state') !== st) { toast('Phiên đăng nhập Google không hợp lệ, hãy thử lại.'); return true; }
  if (p.has('error')) { if (!/interaction_required|login_required|consent_required/.test(p.get('error'))) toast('Google từ chối kết nối: ' + p.get('error')); return true; }
  tok = { t: p.get('access_token'), exp: Date.now() + (+p.get('expires_in') || 3600) * 1000 };
  sessionStorage.setItem('shd_tok', JSON.stringify(tok));
  return true;
}
const DAPI = 'https://www.googleapis.com/drive/v3/files', UAPI = 'https://www.googleapis.com/upload/drive/v3/files';
async function g(url, opt = {}) {
  if (!tokenOk()) throw Object.assign(new Error('auth'), { status: 401 });
  const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + tok.t } });
  if (r.status === 401) { tok = null; sessionStorage.removeItem('shd_tok'); }
  if (!r.ok) throw Object.assign(new Error('drive ' + r.status), { status: r.status });
  return r;
}
const dFind = async () => (await (await g(DAPI + '?q=' + encodeURIComponent("name='" + VNAME + "' and trashed=false") + '&fields=files(id,modifiedTime,parents)&orderBy=modifiedTime%20desc&pageSize=10&spaces=drive')).json()).files || [];
const dFolder = async name => (await (await g(DAPI + '?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }) })).json()).id;
async function dCreate(folder, e) {
  const B = 'shd' + b64u(rnd(9));
  const body = `--${B}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: VNAME, parents: [folder], mimeType: 'application/json' })}\r\n--${B}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(e)}\r\n--${B}--`;
  return (await g(UAPI + '?uploadType=multipart&fields=id,modifiedTime', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + B }, body })).json();
}
const dPut = async (id, e) => (await g(UAPI + '/' + id + '?uploadType=media&fields=id,modifiedTime', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(e) })).json();
const dMeta = async id => (await g(DAPI + '/' + id + '?fields=id,modifiedTime,trashed,parents')).json();
const dGet = async id => (await g(DAPI + '/' + id + '?alt=media')).json();
const dInfo = async id => (await g(DAPI + '/' + id + '?fields=name,webViewLink')).json();

/* ================= Đồng bộ ================= */
let syncing = false, syncT = null, syncState = 'ok';
function scheduleSync() { clearTimeout(syncT); syncT = setTimeout(sync, 1500); }
function setSyncUI(s) {
  if (s) syncState = s;
  let st = syncState;
  if (st === 'ok' && meta.dirty) st = 'local';
  const T = { ok: 'Đã lưu lên Drive', busy: 'Đang đồng bộ…', local: 'Đã lưu trên máy, chờ đồng bộ', auth: 'Cần kết nối lại Google', err: 'Chưa đồng bộ được, sẽ thử lại', gone: 'Không thấy file sổ trên Drive', off: 'Ngoại tuyến, đã lưu trên máy' };
  $('#sync').dataset.s = st; $('#synct').textContent = T[st] || ''; $('#bauth').hidden = st !== 'auth';
}
async function sync() {
  if (!V || syncing) return;
  if (!navigator.onLine) { setSyncUI('off'); return; }
  if (!tokenOk()) { setSyncUI('auth'); return; }
  syncing = true; setSyncUI('busy');
  try {
    await saveQ;
    if (!meta.fileId) {
      if (!meta.folderId) { meta.folderId = await dFolder(meta.folderName || DEF_FOLDER); await saveMeta(); }
      const r0 = rev, e = await seal(), r = await dCreate(meta.folderId, e);
      meta.fileId = r.id; meta.remoteMod = r.modifiedTime; if (rev === r0) meta.dirty = false;
      env = e; await idb.set('env', e); await saveMeta();
    } else {
      const m = await dMeta(meta.fileId);
      if (m.trashed) { setSyncUI('gone'); return; }
      if (m.modifiedTime !== meta.remoteMod) {
        const remote = await dGet(meta.fileId);
        if (remote.kid !== KR.kid) {
          if ((remote.keyring.rot || 0) > (KR.rot || 0)) { pendingMerge = V; lockNow('Sổ vừa được đổi khóa mã hóa trên thiết bị khác. Mở lại bằng mật khẩu mới.', remote, m.modifiedTime); return; }
          meta.dirty = true; // bản trên Drive dùng khóa cũ hơn: ghi đè bằng bản mới
        } else {
          const rv = await openWith(dek, remote);
          KR = mergeKR(KR, remote.keyring);
          if (meta.dirty) { V = mergeV(V, rv); }
          else { const dr = V.draft; V = mergeV(rv, V); V.draft = dr; env = remote; await idb.set('env', remote); }
          meta.remoteMod = m.modifiedTime;
          renderAll();
        }
      }
      if (meta.dirty) {
        const r0 = rev, e = await seal(), r = await dPut(meta.fileId, e);
        meta.remoteMod = r.modifiedTime; if (rev === r0) meta.dirty = false;
        env = e; await idb.set('env', e);
      }
      await saveMeta();
    }
    setSyncUI('ok');
    if (meta.dirty) scheduleSync();
  } catch (err) {
    console.error(err);
    if (err.status === 401) setSyncUI('auth');
    else if (err.status === 404) setSyncUI('gone');
    else { setSyncUI('err'); clearTimeout(syncT); syncT = setTimeout(sync, 30000); }
  } finally { syncing = false; }
}
addEventListener('online', () => sync());
addEventListener('offline', () => setSyncUI('off'));
setInterval(() => { if (V && !document.hidden) sync(); }, 60000);

/* ================= Passkey / Face ID (WebAuthn PRF) ================= */
const hasWebAuthn = () => !!(window.PublicKeyCredential && navigator.credentials);
async function prfEval(ids, salt) {
  const a = await navigator.credentials.get({ publicKey: { challenge: rnd(32), rpId: location.hostname, allowCredentials: ids.map(id => ({ type: 'public-key', id: ub64u(id) })), userVerification: 'required', timeout: 60000, extensions: { prf: { eval: { first: salt } } } } });
  const out = a.getClientExtensionResults().prf?.results?.first;
  if (!out) throw Object.assign(new Error('noprf'), { code: 'noprf' });
  return { id: b64u(a.rawId), out: new Uint8Array(out) };
}
async function addPasskey(label) {
  const salt = ub64u(KR.pkSalt);
  const c = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Sổ hành động', id: location.hostname },
    user: { id: rnd(16), name: 'so-hanh-dong', displayName: 'Sổ hành động (' + label + ')' },
    challenge: rnd(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    timeout: 60000, extensions: { prf: { eval: { first: salt } } } } });
  const ext = c.getClientExtensionResults().prf;
  if (!ext || (ext.enabled === false && !ext.results)) throw Object.assign(new Error('noprf'), { code: 'noprf' });
  const id = b64u(c.rawId);
  let out = ext.results?.first ? new Uint8Array(ext.results.first) : (await prfEval([id], salt)).out;
  const kek = await hkdfKey(out, salt); out.fill(0);
  KR.pk = (KR.pk || []).filter(p => p.id !== id).concat({ id, label, w: await wrap(kek, dekRaw), created: Date.now(), updated: Date.now() });
}

/* ================= Mở khóa / khóa ================= */
async function finishUnlock(raw, e) {
  const key = await importDek(raw);
  const v = await openWith(key, e);
  dekRaw = raw; dek = key; KR = e.keyring; env = e; V = v;
  if (pendingMerge) { V = mergeV(V, pendingMerge); pendingMerge = null; meta.dirty = true; }
  await idb.set('env', env); await saveMeta();
  $('#lpw').value = ''; $('#lrc').value = ''; $('#lkerr').textContent = '';
  enterApp();
  if (meta.dirty) saveLocal(); else sync();
}
let tries = 0;
async function slowFail(msg) { tries++; await new Promise(r => setTimeout(r, Math.min(8000, 400 * 2 ** tries))); $('#lkerr').textContent = msg; }
$('#fpw').addEventListener('submit', async ev => {
  ev.preventDefault(); const pw = $('#lpw').value; if (!pw) return;
  $('#bpw').disabled = true; $('#lkerr').textContent = 'Đang mở…';
  try { const k = env.keyring.pw; const raw = await unwrap(await pbkdf(pw, ub64(k.salt), k.iter), k.w); tries = 0; viaRecovery = false; await finishUnlock(raw, env); }
  catch (e) { console.error(e); await slowFail('Mật khẩu không đúng.'); }
  finally { $('#bpw').disabled = false; }
});
$('#frc').addEventListener('submit', async ev => {
  ev.preventDefault(); const code = $('#lrc').value; if (!code.trim()) return;
  $('#lkerr').textContent = 'Đang mở…';
  try { const k = env.keyring.rc; const raw = await unwrap(await rcKek(code, ub64(k.salt), k.iter), k.w); tries = 0; viaRecovery = true; await finishUnlock(raw, env); }
  catch (e) { console.error(e); await slowFail('Mã khôi phục không đúng.'); }
});
$('#bfid').onclick = async () => {
  $('#lkerr').textContent = '';
  try {
    const pks = (env.keyring.pk || []).filter(p => !p.removed);
    const r = await prfEval(pks.map(p => p.id), ub64u(env.keyring.pkSalt));
    const p = pks.find(x => x.id === r.id); if (!p) throw new Error('unknown');
    const raw = await unwrap(await hkdfKey(r.out, ub64u(env.keyring.pkSalt)), p.w); r.out.fill(0);
    viaRecovery = false; await finishUnlock(raw, env);
  } catch (e) {
    console.error(e);
    $('#lkerr').textContent = e.code === 'noprf' ? 'Thiết bị này chưa hỗ trợ mở khóa mã hóa bằng Face ID. Dùng mật khẩu.' : e.name === 'NotAllowedError' ? 'Đã hủy hoặc không nhận ra Face ID. Thử lại hoặc dùng mật khẩu.' : 'Không mở được bằng Face ID. Dùng mật khẩu.';
  }
};
function showLock(msg) {
  ['#boot', '#setup', '#appv'].forEach(s => show(s, false)); show('#lock', true);
  $('#lkmsg').textContent = msg || 'Sổ đang khóa. Dữ liệu được mã hóa trên máy này và trên Drive.';
  $('#bfid').hidden = !(hasWebAuthn() && (env.keyring.pk || []).some(p => !p.removed));
  $('#bpw').className = $('#bfid').hidden ? 'save' : '';
  setTimeout(() => { if ($('#bfid').hidden) $('#lpw').focus(); }, 50);
  refreshLocked();
}
async function refreshLocked() {
  if (V || !tokenOk() || !meta.fileId || meta.dirty) return;
  try {
    const m = await dMeta(meta.fileId); if (m.trashed || m.modifiedTime === meta.remoteMod) return;
    const e = await dGet(meta.fileId); if (V || !e || e.app !== 'sohanhdong') return;
    env = e; meta.remoteMod = m.modifiedTime; await idb.set('env', e); await saveMeta();
    $('#bfid').hidden = !(hasWebAuthn() && (env.keyring.pk || []).some(p => !p.removed));
  } catch (e) { console.error(e); }
}
async function lockNow(msg, newEnv, newMod) {
  if (V) {
    const d = readForm(); const has = d['f-title'] || d['f-body'] || d['f-step'] || d['f-c6'] || d['f-c1'] || d['f-c3'];
    if (has && !newEnv) { V.draft = { tab, editId, form: d }; await saveLocal(); }
    await saveQ;
  }
  V = null; if (dekRaw) dekRaw.fill(0); dekRaw = null; dek = null;
  if (newEnv) { env = newEnv; KR = newEnv.keyring; meta.remoteMod = newMod; await idb.set('env', newEnv); await saveMeta(); }
  $('#list').innerHTML = ''; $('#pend').innerHTML = ''; $('#cql').innerHTML = ''; $('#s-aikey').value = '';
  fillForm({}); tstop();
  showLock(msg);
}
$('#block').onclick = () => lockNow();
let idleT = null, hiddenAt = 0;
const lockMs = () => ((V && V.settings.lock) || 5) * 60000;
function poke() { clearTimeout(idleT); if (V) idleT = setTimeout(() => lockNow('Sổ đã tự khóa sau thời gian không dùng.'), lockMs()); }
['pointerdown', 'keydown', 'scroll'].forEach(t => addEventListener(t, poke, { passive: true, capture: true }));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); if (V) saveQ.then(() => idb.set('env', env)); }
  else { if (V && hiddenAt && Date.now() - hiddenAt > lockMs()) lockNow('Sổ đã tự khóa sau thời gian không dùng.'); else if (V) { poke(); sync(); } }
});

/* ================= Thiết lập lần đầu ================= */
let newRC = '';
async function showSetup() {
  ['#boot', '#lock', '#appv'].forEach(s => show(s, false)); show('#setup', true);
  $('#cidw').hidden = !!(window.SHD_CONFIG && window.SHD_CONFIG.googleClientId);
  $('#cid').value = localStorage.getItem('shd_cid') || '';
  if (tokenOk()) await afterConnect();
}
$('#bgo').onclick = () => {
  if (!$('#cidw').hidden) { const v = $('#cid').value.trim(); if (!/\.apps\.googleusercontent\.com$/.test(v)) { $('#st1m').textContent = 'Client ID phải có đuôi .apps.googleusercontent.com'; return; } localStorage.setItem('shd_cid', v); }
  connectGoogle();
};
async function afterConnect() {
  $('#st1m').textContent = 'Đã kết nối. Đang tìm sổ trên Drive…'; $('#bgo').hidden = true; $('#cidw').hidden = true;
  try {
    const f = await dFind();
    if (f.length) {
      const e = await dGet(f[0].id);
      if (e.app !== 'sohanhdong') throw new Error('bad');
      meta = { fileId: f[0].id, folderId: (f[0].parents || [])[0], remoteMod: f[0].modifiedTime, dirty: false };
      env = e; await idb.set('env', e); await saveMeta();
      showLock('Đã tìm thấy sổ của bạn trên Drive. Mở khóa để dùng trên thiết bị này.');
    } else { $('#st1m').innerHTML = '<span class="ok">Đã kết nối Google Drive.</span> Chưa có sổ nào, hãy tạo sổ mới.'; show('#st2', true); $('#npw1').focus(); }
  } catch (e) { console.error(e); $('#st1m').textContent = 'Chưa đọc được Drive. Kiểm tra kết nối rồi thử lại.'; $('#bgo').hidden = false; }
}
$('#fnew').addEventListener('submit', async ev => {
  ev.preventDefault();
  const p1 = $('#npw1').value, p2 = $('#npw2').value, fold = $('#nfold').value.trim() || DEF_FOLDER;
  if (p1.length < 10) { $('#st2m').textContent = 'Mật khẩu cần ít nhất 10 ký tự.'; return; }
  if (p1 !== p2) { $('#st2m').textContent = 'Hai lần nhập mật khẩu chưa khớp.'; return; }
  $('#bnew').disabled = true; $('#st2m').textContent = 'Đang tạo khóa mã hóa…';
  try {
    dekRaw = rnd(32); dek = await importDek(dekRaw); newRC = genRC();
    const ps = rnd(16), rs = rnd(16), now = Date.now();
    KR = { kid: b64u(rnd(9)), rot: now, pkSalt: b64u(rnd(32)),
      pw: { salt: b64(ps), iter: PW_ITER, w: await wrap(await pbkdf(p1, ps, PW_ITER), dekRaw), updated: now },
      rc: { salt: b64(rs), iter: RC_ITER, w: await wrap(await rcKek(newRC, rs, RC_ITER), dekRaw), updated: now }, pk: [] };
    V = newVault(); meta = { folderName: fold, dirty: true };
    $('#npw1').value = ''; $('#npw2').value = ''; $('#st2m').textContent = '';
    show('#st2', false); show('#st3', true); $('#rcode').textContent = newRC;
  } catch (e) { console.error(e); $('#st2m').textContent = 'Không tạo được sổ trên trình duyệt này.'; }
  finally { $('#bnew').disabled = false; }
});
$('#bcopyrc').onclick = async () => { try { await navigator.clipboard.writeText(newRC); toast('Đã sao chép mã khôi phục.'); } catch (e) { toast('Hãy chép tay mã này.'); } };
$('#rcok').onchange = e => { $('#bfin').disabled = !e.target.checked; };
$('#bfin').onclick = async () => { newRC = ''; $('#rcode').textContent = ''; await saveLocal(); enterApp(); sync(); };

/* ================= Minh họa ================= */
const W = '#fff', K = '#151413', Y = '#ffd23f', G = '#1f6b3a', G2 = '#2f8a4e';
const tx = (x, y, s, o = '') => `<text x="${x}" y="${y}" ${o}>${esc(s)}</text>`;
const fig = (x, y, c = K) => `<g stroke="${c}" stroke-width="6" stroke-linecap="round" fill="none"><path d="M${x} ${y}V${y - 24}M${x} ${y}l-8 -1M${x} ${y - 14}l10 -10"/></g><circle cx="${x}" cy="${y - 34}" r="9" fill="${c}"/>`;
const M = {
gauge() { const cx = 200, cy = 225, r = 140, pt = (p, rr = r) => { const a = Math.PI * (1 - p / 100); return [cx + rr * Math.cos(a), cy - rr * Math.sin(a)]; };
  const arc = (a, b, c) => { const [x0, y0] = pt(a), [x1, y1] = pt(b); return `<path d="M${x0} ${y0}A${r} ${r} 0 0 1 ${x1} ${y1}" stroke="${c}" stroke-width="36" fill="none"/>`; };
  const [nx, ny] = pt(58, r - 34), [a1, b1] = pt(40, r + 34), [a2, b2] = pt(70, r + 34);
  return arc(0, 39.6, 'rgba(21,20,19,.4)') + arc(40, 69.6, Y) + arc(70, 100, W) + `<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="${K}" stroke-width="9" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="15" fill="${K}"/>` +
  tx(a1, b1, '40%', 'text-anchor="middle" font-weight="700" font-size="20"') + tx(a2, b2, '70%', 'text-anchor="middle" font-weight="700" font-size="20"') +
  tx(70, 272, 'đừng quyết', 'text-anchor="middle"') + tx(200, 272, 'vùng quyết', 'text-anchor="middle" font-weight="700"') + tx(330, 272, 'đừng chờ', 'text-anchor="middle"'); },
timeline() { const b = [[70, 55, '6 tháng', .55], [170, 115, '1 năm', .78], [270, 195, '3 năm', 1]];
  return `<line x1="40" y1="250" x2="370" y2="250" stroke="${W}" stroke-width="4"/>` + b.map(([x, h, l, o]) => `<rect x="${x}" y="${250 - h}" width="64" height="${h}" rx="6" fill="${K}" fill-opacity="${o}"/><rect x="${x}" y="${250 - h}" width="64" height="6" rx="3" fill="${W}" fill-opacity=".5"/>` + tx(x + 32, 276, l, 'text-anchor="middle" font-weight="700"')).join('') +
  `<path d="M102 180L202 120L302 40" stroke="${Y}" stroke-width="5" stroke-dasharray="10 8" fill="none"/><circle cx="302" cy="40" r="9" fill="${Y}"/>` + tx(40, 40, 'Cái giá của việc không làm', 'font-weight="700"') + tx(40, 62, 'tăng theo thời gian'); },
watch(a) { a = { l: '2:00', u: 'phút', f: .33, ...a }; const cx = 200, cy = 168, r = 108, f = Math.max(.02, Math.min(1, +a.f || .33)), an = f * 2 * Math.PI, ri = r - 16, x = cx + ri * Math.sin(an), y = cy - ri * Math.cos(an); const l = String(a.l);
  const pie = f >= 1 ? `<circle cx="${cx}" cy="${cy}" r="${ri}" fill="${Y}"/>` : `<path d="M${cx} ${cy}L${cx} ${cy - ri}A${ri} ${ri} 0 ${f > .5 ? 1 : 0} 1 ${x} ${y}Z" fill="${Y}"/>`;
  return `<ellipse cx="200" cy="288" rx="110" ry="9" fill="${K}" fill-opacity=".25"/><rect x="186" y="34" width="28" height="26" rx="5" fill="${K}"/><rect x="270" y="58" width="22" height="18" rx="4" fill="${K}" transform="rotate(40 281 67)"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${W}" stroke="${K}" stroke-width="12"/>` + pie +
  `<circle cx="${cx}" cy="${cy}" r="62" fill="${W}"/>` + tx(cx, cy + 18, l, `text-anchor="middle" font-size="${l.length > 3 ? 36 : l.length > 2 ? 46 : 64}" font-weight="700" fill="${K}"`) + tx(cx, cy + 46, a.u, `text-anchor="middle" fill="${K}"`); },
calendar() { let gg = ''; for (let i = 0; i < 28; i++) { const c = i % 7, r = Math.floor(i / 7), x = 84 + c * 34, y = 112 + r * 34;
    gg += i === 19 ? `<rect x="${x - 3}" y="${y - 3}" width="34" height="34" rx="8" fill="${Y}" stroke="${K}" stroke-width="3"/>` + tx(x + 14, y + 19, 'Quyết', `text-anchor="middle" font-size="10" font-weight="700" fill="${K}"`)
    : `<rect x="${x}" y="${y}" width="28" height="28" rx="6" fill="${K}" fill-opacity="${i < 19 ? .2 : .07}"/>` + (i < 19 && i > 14 ? `<path d="M${x + 7} ${y + 7}l14 14M${x + 21} ${y + 7}l-14 14" stroke="${K}" stroke-width="2.5"/>` : ''); }
  return `<rect x="66" y="56" width="268" height="210" rx="16" fill="${W}"/><rect x="66" y="56" width="268" height="44" rx="16" fill="${K}"/><rect x="66" y="84" width="268" height="16" fill="${K}"/><rect x="120" y="42" width="12" height="30" rx="6" fill="${W}" stroke="${K}" stroke-width="3"/><rect x="268" y="42" width="12" height="30" rx="6" fill="${W}" stroke="${K}" stroke-width="3"/>` +
  tx(200, 85, 'Hạn chót suy nghĩ', 'text-anchor="middle" font-weight="700"') + gg + tx(200, 292, 'Đến hạn là quyết, đủ dữ kiện hay chưa', 'text-anchor="middle"'); },
stairs() { return `<path d="M30 270V232H96V194H162V156H228V118H294V80H360V270Z" fill="${W}"/><path d="M30 232H96M96 194H162M162 156H228M228 118H294M294 80H360" stroke="${K}" stroke-opacity=".18" stroke-width="10"/>` + fig(62, 232) +
  `<line x1="336" y1="80" x2="336" y2="30" stroke="${K}" stroke-width="5"/><path d="M336 30L372 42L336 54Z" fill="${Y}"/>` + tx(63, 258, 'bước 1', `text-anchor="middle" font-weight="700" fill="${K}"`) + tx(30, 40, 'Không cần thấy cả cầu thang', 'font-weight="700"'); },
road() { return `<rect x="0" y="0" width="400" height="140" fill="${K}" fill-opacity=".25"/><path d="M60 300L186 140H214L340 300Z" fill="${K}"/><path d="M200 156V172M200 196V218M200 246V280" stroke="${Y}" stroke-width="6"/>` +
  `<path d="M150 300L188 176H200Z" fill="${Y}" fill-opacity=".5"/><path d="M250 300L212 176H200Z" fill="${Y}" fill-opacity=".5"/>` +
  [70, 105, 138].map((y, i) => `<rect x="${-20 + i * 30}" y="${y}" width="${440 - i * 40}" height="26" rx="13" fill="${W}" fill-opacity="${.38 - i * .08}"/>`).join('') +
  tx(200, 40, 'Chỉ cần thấy đoạn đường trước mặt', 'text-anchor="middle" font-weight="700"') + tx(200, 62, 'rồi đi tiếp', 'text-anchor="middle"'); },
tree() { return `<ellipse cx="200" cy="272" rx="190" ry="14" fill="${K}" fill-opacity=".25"/><rect x="108" y="160" width="24" height="112" rx="6" fill="${K}"/><circle cx="82" cy="160" r="44" fill="${G}"/><circle cx="160" cy="158" r="46" fill="${G}"/><circle cx="120" cy="118" r="62" fill="${G2}"/><circle cx="104" cy="98" r="22" fill="${W}" fill-opacity=".18"/>` +
  `<path d="M300 272V222" stroke="${K}" stroke-width="5"/><ellipse cx="286" cy="222" rx="16" ry="8" fill="${G2}" transform="rotate(-25 286 222)"/><ellipse cx="314" cy="210" rx="16" ry="8" fill="${G2}" transform="rotate(25 314 210)"/>` +
  tx(120, 40, 'đã trồng từ trước', 'text-anchor="middle" font-weight="700"') + tx(300, 180, 'bây giờ', 'text-anchor="middle" font-weight="700"'); },
door() { const d = (x, c, lab, sub, ar) => `<rect x="${x}" y="64" width="118" height="190" rx="8" fill="${c}" stroke="${K}" stroke-width="5"/><rect x="${x + 16}" y="82" width="86" height="70" rx="4" fill="none" stroke="${K}" stroke-opacity=".25" stroke-width="3"/><circle cx="${x + 98}" cy="166" r="7" fill="${K}"/>` + ar + tx(x + 59, 280, lab, 'text-anchor="middle" font-weight="700"') + tx(x + 59, 300, sub, 'text-anchor="middle"');
  return d(52, W, 'Một chiều', 'nghĩ kỹ', `<path d="M80 200H140" stroke="${K}" stroke-width="6"/><path d="M140 188L158 200L140 212Z" fill="${K}"/>`) +
  d(230, Y, 'Hai chiều', 'quyết nhanh', `<path d="M268 196H320M268 216H320" stroke="${K}" stroke-width="6"/><path d="M320 184L336 196L320 208Z" fill="${K}"/><path d="M268 204L252 216L268 228Z" fill="${K}"/>`) + tx(200, 36, 'Phần lớn quyết định là cửa hai chiều', 'text-anchor="middle" font-weight="700"'); },
loop() { const L = [['Quan sát', 200, 48], ['Định hướng', 338, 170], ['Quyết định', 200, 292], ['Hành động', 62, 170]];
  return `<circle cx="200" cy="165" r="96" fill="none" stroke="${W}" stroke-width="16"/><path d="M286 118L306 96L310 128Z" fill="${W}"/><path d="M114 212L94 234L90 202Z" fill="${W}"/>` +
  [[200, 69], [296, 165], [200, 261], [104, 165]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13" fill="${Y}" stroke="${K}" stroke-width="3"/>`).join('') +
  L.map(([t, x, y]) => tx(x, y, t, 'text-anchor="middle" font-weight="700"')).join('') + tx(200, 160, 'vòng nhanh', 'text-anchor="middle" font-size="22" font-weight="700"') + tx(200, 186, 'thắng vòng chậm', 'text-anchor="middle"'); },
dots() { const P = [[40, 220], [80, 170], [130, 200], [170, 130], [205, 150]], F = [[250, 90], [290, 200], [330, 120], [360, 230], [270, 260]];
  return `<path d="M${P.map(p => p.join(' ')).join('L')}" stroke="${W}" stroke-width="5" fill="none"/>` + P.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="11" fill="${W}"/>`).join('') +
  F.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="11" fill="${Y}"/>`).join('') + `<line x1="225" y1="60" x2="225" y2="280" stroke="${K}" stroke-width="4" stroke-dasharray="8 8"/>` +
  tx(225, 50, 'hôm nay', 'text-anchor="middle" font-weight="700"') + tx(110, 268, 'nhìn lại: nối được', 'text-anchor="middle"') + tx(312, 40, 'phía trước: chưa nối', 'text-anchor="middle"'); },
shadow() { return `<path d="M150 272C110 200 120 80 210 50C290 26 340 110 316 196C304 240 286 266 270 272Z" fill="${K}" fill-opacity=".55"/><circle cx="222" cy="120" r="9" fill="${W}" fill-opacity=".7"/><circle cx="262" cy="116" r="9" fill="${W}" fill-opacity=".7"/>` +
  `<rect x="40" y="272" width="330" height="8" rx="4" fill="${K}" fill-opacity=".35"/>` + fig(120, 272, W) + tx(240, 200, 'tưởng tượng', 'text-anchor="middle" font-weight="700"') + tx(120, 300, 'thực tế', 'text-anchor="middle" font-weight="700"'); },
pond() { return `<defs><linearGradient id="pg" x1="0" x2="1"><stop offset="0" stop-color="#8fd3ee"/><stop offset="1" stop-color="#7a5a34"/></linearGradient></defs><ellipse cx="200" cy="210" rx="170" ry="62" fill="url(#pg)"/><ellipse cx="200" cy="210" rx="170" ry="62" fill="none" stroke="${K}" stroke-width="4"/>` +
  [[110, 200, 30], [130, 222, 18], [290, 205, 26]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${r / 3}" fill="none" stroke="${W}" stroke-opacity=".7" stroke-width="3"/>`).join('') +
  tx(110, 118, 'đến sớm', 'text-anchor="middle" font-weight="700"') + tx(110, 140, 'nước trong', 'text-anchor="middle"') + tx(300, 118, 'đến muộn', 'text-anchor="middle" font-weight="700"') + tx(300, 140, 'nước đục', 'text-anchor="middle"'); },
circles() { return `<circle cx="200" cy="160" r="128" fill="${W}" fill-opacity=".16" stroke="${W}" stroke-width="4" stroke-dasharray="10 9"/><circle cx="200" cy="160" r="62" fill="${Y}" stroke="${K}" stroke-width="4"/>` +
  tx(200, 156, 'việc của', `text-anchor="middle" font-weight="700" fill="${K}"`) + tx(200, 178, 'mình', `text-anchor="middle" font-weight="700" fill="${K}"`) +
  tx(200, 62, 'thị trường', 'text-anchor="middle"') + tx(110, 248, 'người khác', 'text-anchor="middle"') + tx(292, 248, 'tương lai', 'text-anchor="middle"') + tx(200, 312, 'Dồn sức vào vòng trong', 'text-anchor="middle" font-weight="700"'); },
think() { const c = (x, n, ok) => `<circle cx="${x}" cy="150" r="50" fill="${ok ? W : K}" fill-opacity="${ok ? 1 : .3}"/>` + tx(x, 168, n, `text-anchor="middle" font-size="48" font-weight="700" fill="${ok ? K : W}"`) + (ok ? '' : `<path d="M${x - 44} 196L${x + 44} 104" stroke="${Y}" stroke-width="9" stroke-linecap="round"/>`);
  return c(80, '1', 1) + c(200, '2', 1) + c(320, '3', 0) + tx(140, 240, 'nghĩ hai lần', 'text-anchor="middle" font-weight="700"') + tx(320, 240, 'lần ba: làm', 'text-anchor="middle" font-weight="700"'); },
ratio(a) { a = { a: 50, b: 50, la: '', lb: '', ...a }; const tot = (+a.a || 0) + (+a.b || 0) || 100, w1 = 320 * (+a.a || 0) / tot;
  return `<rect x="40" y="110" width="320" height="90" rx="14" fill="${W}"/><rect x="40" y="110" width="${w1}" height="90" rx="14" fill="${K}"/><rect x="${40 + w1 - 14}" y="110" width="14" height="90" fill="${K}"/>` +
  `<rect x="40" y="208" width="320" height="10" rx="5" fill="${K}" fill-opacity=".25"/>` +
  tx(40 + w1 / 2, 166, a.a + (String(a.a).match(/^\d+$/) ? '%' : ''), `text-anchor="middle" font-size="30" font-weight="700" fill="${W}"`) + tx(40 + w1 + (320 - w1) / 2, 166, a.b + (String(a.b).match(/^\d+$/) ? '%' : ''), `text-anchor="middle" font-size="30" font-weight="700" fill="${K}"`) +
  tx(40 + w1 / 2, 250, a.la, 'text-anchor="middle" font-weight="700"') + tx(40 + w1 + (320 - w1) / 2, 250, a.lb, 'text-anchor="middle" font-weight="700"'); },
target(a) { a = { l: '', ...a };
  return `<circle cx="200" cy="165" r="120" fill="${W}"/><circle cx="200" cy="165" r="88" fill="${K}" fill-opacity=".85"/><circle cx="200" cy="165" r="56" fill="${W}"/><circle cx="200" cy="165" r="26" fill="${Y}" stroke="${K}" stroke-width="4"/>` +
  `<path d="M360 40L212 156" stroke="${K}" stroke-width="7" stroke-linecap="round"/><path d="M360 40L338 36L356 58Z" fill="${Y}"/>` + (a.l ? tx(200, 312, a.l, 'text-anchor="middle" font-size="24" font-weight="700"') : ''); },
battery() { return `<rect x="60" y="100" width="260" height="120" rx="18" fill="${W}" stroke="${K}" stroke-width="8"/><rect x="320" y="134" width="22" height="52" rx="6" fill="${K}"/><rect x="76" y="116" width="${228 * .4}" height="88" rx="10" fill="${Y}"/>` +
  tx(120, 172, '40%', `text-anchor="middle" font-size="30" font-weight="700" fill="${K}"`) + tx(250, 172, 'còn 60%', `text-anchor="middle" font-size="22" font-weight="700" fill="${K}"`) + tx(200, 70, 'Lúc tưởng đã cạn sức', 'text-anchor="middle" font-weight="700"') + tx(200, 262, 'bạn vẫn còn nhiều hơn mình nghĩ', 'text-anchor="middle"'); },
boat() { return `<rect x="0" y="200" width="400" height="120" fill="${K}" fill-opacity=".35"/><path d="M0 200Q50 188 100 200T200 200T300 200T400 200" fill="none" stroke="${W}" stroke-width="4"/>` +
  `<g transform="rotate(18 110 210)"><path d="M50 200H170L150 236H70Z" fill="${W}" fill-opacity=".8"/><path d="M110 200V150" stroke="${W}" stroke-width="4"/></g>` +
  `<path d="M240 196V150M240 150L280 162L240 174" stroke="${K}" stroke-width="5" fill="${Y}"/>` + fig(300, 196, K) + fig(330, 196, K) + fig(360, 196, K) +
  tx(110, 290, 'đường lui đã cắt', 'text-anchor="middle" font-weight="700"') + tx(320, 120, 'chỉ còn tiến', 'text-anchor="middle" font-weight="700"'); },
mountain() { return `<path d="M20 280L150 90L230 200L280 140L380 280Z" fill="${W}"/><path d="M150 90L120 134L150 124L172 140Z" fill="${K}" fill-opacity=".2"/><path d="M60 280C120 250 160 260 200 230S280 200 330 180" fill="none" stroke="${Y}" stroke-width="6" stroke-dasharray="4 10" stroke-linecap="round"/>` +
  fig(200, 232, K) + tx(200, 50, 'Đi đều, không dừng', 'text-anchor="middle" font-weight="700"') + tx(200, 306, 'mỗi ngày một đoạn', 'text-anchor="middle"'); }
};
const MOTIFS = Object.keys(M);
const svg = q => `<svg viewBox="0 0 400 320" role="img" aria-label="Minh họa cho câu nói của ${esc(q.a)}" font-family="BVP, system-ui, sans-serif" font-size="15" fill="#fff">${(M[q.m] || M.stairs)(q.g || {})}</svg>`;

/* ================= Câu nói ================= */
const FALLBACK = [{ id: 'q4070', tags: ['con-so', 'hanh-dong'], m: 'gauge', t: 'Dưới 40% thông tin thì đừng quyết. Trên 70% thì đừng chờ thêm.', a: 'Colin Powell', s: 'Quy tắc 40–70', p: 'Chọn một việc đang treo. Bạn có bao nhiêu % thông tin?' }];
async function loadQuotes() {
  try { const r = await fetch('quotes.json', { cache: 'no-cache' }); if (r.ok) { const j = await r.json(); if (Array.isArray(j.quotes)) { QP = j; try { localStorage.setItem('shd_qp', JSON.stringify(j)); } catch (e) {} return; } } } catch (e) {}
  try { const j = JSON.parse(localStorage.getItem('shd_qp') || 'null'); if (j && Array.isArray(j.quotes)) { QP = j; return; } } catch (e) {}
  QP = { version: '', tags: { 'con-so': 'Quy tắc có con số' }, quotes: FALLBACK };
}
const TAGS = () => QP.tags || {};
const allQuotes = () => [...QP.quotes, ...(V ? Object.values(V.quotes).filter(q => !q.deleted) : [])];
function activePhase() {
  if (!V) return null; const ps = V.settings.phases || [];
  if (V.settings.pin) { const p = ps.find(x => x.id === V.settings.pin); if (p) return p; }
  const t = ymd(today());
  return ps.filter(p => p.from && p.from <= t && (!p.to || p.to >= t)).sort((a, b) => b.from.localeCompare(a.from))[0] || null;
}
function pools() {
  const Q = allQuotes(), ph = activePhase(), num = V ? V.settings.numFirst !== false : true;
  const isNum = q => (q.tags || []).includes('con-so');
  let A = ph ? Q.filter(q => q.phase === ph.id || (q.tags || []).some(t => (ph.tags || []).includes(t))) : [];
  let B;
  if (A.length) B = num ? Q.filter(q => isNum(q) && !A.includes(q)) : Q.filter(q => !A.includes(q));
  else { A = num ? Q.filter(isNum) : Q; B = Q.filter(q => !A.includes(q)); }
  if (!A.length) A = Q; if (!B.length) B = Q.filter(q => !A.includes(q)); if (!B.length) B = A;
  return [A, B, ph];
}
const quoteFor = n => { const [A, B] = pools(), k = Math.floor(n / 3), r = md(n, 3); return r < 2 ? A[md(k * 2 + r, A.length)] : B[md(k, B.length)]; };
let shift = 0, pick = null, cur = null;
function showQuote() {
  const n = dayNo(today()) + shift; const Q = allQuotes();
  cur = (pick && Q.find(q => q.id === pick)) || quoteFor(n);
  const ph = activePhase();
  $('#qlbl').textContent = pick ? 'Câu bạn chọn' : shift === 0 ? 'Câu nói hôm nay' : 'Câu nói ngày ' + dmy(ymd(addD(today(), shift)));
  $('#qtag').hidden = !(cur.tags || []).includes('con-so');
  $('#qph').hidden = !ph; $('#qph').textContent = ph ? 'Giai đoạn: ' + ph.name : '';
  $('#qt').textContent = '“' + cur.t + '”';
  $('#qa').innerHTML = '— ' + esc(cur.a) + (cur.s ? ' <span>· ' + esc(cur.s) + '</span>' : '') + (cur.src === 'ai' ? ' <span>· AI gợi ý</span>' : '');
  $('#qp').innerHTML = '<b>Việc nhỏ hôm nay:</b> ' + esc(cur.p || 'Làm một bước nhỏ theo câu nói này.');
  $('#art').innerHTML = svg(cur);
  $('#bnow').hidden = shift === 0 && !pick;
}
$('#bprev').onclick = () => { pick = null; shift--; showQuote(); };
$('#bnow').onclick = () => { pick = null; shift = 0; showQuote(); };
$('#brand').onclick = () => { const Q = allQuotes(); if (Q.length < 2) return; let q; do { q = Q[Math.floor(Math.random() * Q.length)]; } while (cur && q.id === cur.id); pick = q.id; showQuote(); };
let libF = 'con-so';
function renderLib() {
  const T = TAGS(), Q = allQuotes();
  $('#libf').innerHTML = [['*', 'Tất cả'], ...Object.entries(T)].map(([k, l]) => `<button data-l="${esc(k)}" aria-pressed="${k === libF}">${esc(l)}</button>`).join('');
  const L = libF === '*' ? Q : Q.filter(q => (q.tags || []).includes(libF));
  $('#libh').textContent = L.length + ' câu. Bấm Xem để đưa một câu lên đầu trang.';
  $('#qg').innerHTML = L.map(q => `<div class="qc">${(q.tags || []).includes('con-so') ? '<span class="tag">Có con số</span>' : ''}<p class="t">“${esc(q.t)}”</p><p class="a">${esc(q.a)}${q.s ? ' · ' + esc(q.s) : ''}${q.src === 'ai' ? ' · AI gợi ý' : q.src === 'me' ? ' · của bạn' : ''}</p><button data-v="${esc(q.id)}">Xem</button></div>`).join('');
}
$('#libf').onclick = e => { const b = e.target.closest('button'); if (!b) return; libF = b.dataset.l; renderLib(); };
$('#qg').onclick = e => { const b = e.target.closest('button[data-v]'); if (!b) return; pick = b.dataset.v; showQuote(); $('.hero').scrollIntoView({ behavior: 'smooth' }); };

/* ================= Hẹn giờ ================= */
let tmI = null;
const tshow = (v, u) => { $('#tmv').textContent = v; $('#tmu').textContent = u; };
const tstop = () => { clearInterval(tmI); tmI = null; };
$('#b5').onclick = () => { tstop(); let n = 5; tshow(n, 'giây… chuẩn bị'); tmI = setInterval(() => { n--; if (n > 0) tshow(n, 'giây'); else { tstop(); tshow('Làm!', 'ngay bây giờ'); } }, 1000); };
$('#b2').onclick = () => { tstop(); const end = Date.now() + 120000; const tick = () => { const ms = end - Date.now(); if (ms <= 0) { tstop(); tshow('Xong', 'Hết 2 phút. Làm tiếp hoặc ghi lại.'); return; } const s = Math.ceil(ms / 1000); tshow(Math.floor(s / 60) + ':' + pad(s % 60), 'còn lại, cứ làm đi'); }; tick(); tmI = setInterval(tick, 250); };
$('#bx').onclick = () => { tstop(); tshow('0:00', 'Đã dừng'); };

/* ================= Sổ: dữ liệu ================= */
const live = () => V ? Object.values(V.entries).filter(e => !e.deleted) : [];
const getE = id => { const e = V && V.entries[id]; return e && !e.deleted ? e : null; };
function putE(e) { V.entries[e.id] = e; renderList(); return saveLocal(); }
function delE(id) { const e = getE(id); V.entries[id] = { id, deleted: true, updated: Date.now() }; renderList(); saveLocal(); return e; }

/* ================= Quyết định ================= */
const verdict = p => p < 40 ? 'Chưa đủ 40%: tìm thêm dữ kiện, nhưng trong hạn chót.' : p <= 70 ? 'Vùng 40–70%: đủ để quyết. Chọn đi.' : 'Trên 70%: đừng chờ thêm, quyết ngay hôm nay.';
const dlText = s => { if (!s) return ['Chưa đặt hạn chót', 0]; const n = ddiff(pymd(s), today()); return n > 1 ? ['Còn ' + n + ' ngày suy nghĩ', 0] : n === 1 ? ['Mai là hạn chót', 0] : n === 0 ? ['Hôm nay là hạn chót: quyết', 1] : ['Quá hạn ' + (-n) + ' ngày: quyết hôm nay', 1]; };
function upInfo() {
  const p = +$('#f-info').value; $('#f-infov').textContent = p + '%'; $('#zi').style.left = p + '%';
  $('#verd').textContent = verdict(p) + ($('#f-door2').checked ? ' Cửa hai chiều: sai thì quay lại được.' : ' Cửa một chiều: nghĩ kỹ, nhưng vẫn giữ hạn chót.');
  $('#dlh').textContent = $('#f-dl').value ? dlText($('#f-dl').value)[0] + '. Đến hạn là quyết.' : 'Đến hạn là quyết, đủ dữ kiện hay chưa.';
}
['#f-info', '#f-door1', '#f-door2', '#f-dl'].forEach(s => { $(s).addEventListener('input', upInfo); $(s).addEventListener('change', upInfo); });

/* ================= Trình soạn ================= */
let tab = 'journal', editId = null, psel = '';
const BL = { journal: 'Hôm nay mình đã bước bước nào? Điều gì làm mình do dự?', note: 'Nội dung', decision: 'Đang cân nhắc điều gì? Có những phương án nào?', idea: 'Ý tưởng mới là gì? Có thể mang đến điều gì? Khung cách làm là gì?', issue: 'Mô tả vấn đề, nguyên nhân, hướng xử lý', project: 'Mục tiêu, hiện trạng, người liên quan, các mốc chính' };
const TL = { journal: 'Tiêu đề (không bắt buộc)', note: 'Tiêu đề', decision: 'Quyết định cần đưa ra', idea: 'Ý tưởng (một dòng)', issue: 'Việc cần làm / vấn đề cần xử lý', project: 'Tên dự án' };
const TN = { journal: 'Nhật ký', note: 'Ghi chú', decision: 'Quyết định', idea: 'Ý tưởng', issue: 'Việc cần làm', project: 'Dự án' };
const PS = { active: 'Đang chạy', paused: 'Tạm dừng', done: 'Đã xong' }, PR = { 1: 'Ưu tiên cao', 2: 'Ưu tiên vừa', 3: 'Ưu tiên thấp' };
const HASPJ = ['idea', 'issue', 'decision', 'note'];
const IS = { new: 'Mới nảy ra', try: 'Đang thử', done: 'Đã làm', drop: 'Tạm gác' };
const projEnt = n => live().find(e => e.type === 'project' && e.title === n);
const projList = () => [...new Set(live().map(e => e.type === 'project' ? e.title : e.proj).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'));
function renderPick() {
  const L = projList(); if (psel && psel !== '__new' && !L.includes(psel)) L.push(psel);
  $('#pjpick').innerHTML = [['', 'Không theo dự án'], ...L.map(p => [p, p]), ['__new', '+ Dự án mới']].map(([v, l]) => `<button type="button" role="radio" data-p="${esc(v)}" aria-checked="${v === psel}"${v === '__new' ? ' class="nw"' : ''}>${esc(l)}</button>`).join('');
  $('#f-proj').hidden = psel !== '__new';
}
$('#pjpick').onclick = e => { const b = e.target.closest('[data-p]'); if (!b) return; psel = b.dataset.p; renderPick(); if (psel === '__new') $('#f-proj').focus(); };
function setTab(t) {
  tab = t; $$('.tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
  $$('[data-for]').forEach(d => { d.hidden = !d.dataset.for.split(' ').includes(t); });
  $('#l-body').textContent = BL[t]; $('#l-title').textContent = TL[t];
  if (t === 'decision' && !$('#f-dl').value) $('#f-dl').value = ymd(addD(today(), 3));
  upInfo();
}
$('.tabs').onclick = e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.t); };
const F = ['f-title', 'f-date', 'f-body', 'f-step', 'f-tags', 'f-info', 'f-c6', 'f-c1', 'f-c3', 'f-dl', 'f-status', 'f-dstep', 'f-proj', 'f-istat', 'f-prio', 'f-due', 'f-pstat', 'f-pdue'];
function readForm() { const o = {}; F.forEach(i => { o[i] = $('#' + i).value; }); o['f-done'] = $('#f-done').checked; o['f-idone'] = $('#f-idone').checked; o.door = $('#f-door1').checked ? 1 : 2; o.psel = psel; return o; }
function fillForm(o) {
  F.forEach(i => { $('#' + i).value = o[i] ?? ''; });
  $('#f-done').checked = !!o['f-done']; $('#f-idone').checked = !!o['f-idone']; $('#f-door1').checked = o.door == 1; $('#f-door2').checked = o.door != 1;
  if (!$('#f-date').value) $('#f-date').value = ymd(today());
  if (!$('#f-info').value) $('#f-info').value = 50;
  if (!$('#f-status').value) $('#f-status').value = 'thinking';
  if (!$('#f-istat').value) $('#f-istat').value = 'new';
  if (!$('#f-prio').value) $('#f-prio').value = '2';
  if (!$('#f-pstat').value) $('#f-pstat').value = 'active';
  psel = o.psel ?? ''; renderPick();
}
function resetForm() { editId = null; fillForm({}); $('#edh').textContent = 'Viết mới'; $('#bsave').textContent = 'Lưu'; $('#ferr').hidden = true; setTab(tab); }
$('#bcancel').onclick = resetForm;
const ferr = (m, f) => { $('#ferr').textContent = m; $('#ferr').hidden = false; if (f) $(f).focus(); };
function toEntry(o) {
  return { type: tab, title: o['f-title'].trim(), date: o['f-date'] || ymd(today()), body: o['f-body'].trim(), step: o['f-step'].trim(), done: o['f-done'], tags: o['f-tags'].trim(),
    info: +o['f-info'], door: o.door, c6: o['f-c6'].trim(), c1: o['f-c1'].trim(), c3: o['f-c3'].trim(), deadline: o['f-dl'], status: o['f-status'] || 'thinking', dstep: o['f-dstep'].trim(),
    proj: !HASPJ.includes(tab) ? '' : o.psel === '__new' ? o['f-proj'].trim().replace(/\s+/g, ' ') : o.psel, istat: o['f-istat'] || 'new',
    prio: +o['f-prio'] || 2, due: o['f-due'], idone: !!o['f-idone'], pstat: o['f-pstat'] || 'active', pdue: o['f-pdue'] };
}
$('#fm').addEventListener('submit', async e => {
  e.preventDefault(); if (!V) return;
  const v = toEntry(readForm());
  if (tab === 'decision' && !v.title) return ferr('Hãy đặt tên cho quyết định.', '#f-title');
  if (HASPJ.includes(tab) && psel === '__new') { if (!v.proj) return ferr('Điền tên dự án mới, hoặc tích một dự án đã có.', '#f-proj'); const same = projList().find(p => p.toLowerCase() === v.proj.toLowerCase()); if (same) v.proj = same; }
  if (tab === 'project') { v.title = v.title.replace(/\s+/g, ' '); if (!v.title) return ferr('Đặt tên cho dự án.', '#f-title'); const dup = live().find(e => e.type === 'project' && e.id !== editId && e.title.toLowerCase() === v.title.toLowerCase()); if (dup) return ferr('Đã có dự án tên này. Mở dự án đó để sửa.', '#f-title'); }
  if (tab === 'issue' && !v.title) return ferr('Ghi việc cần làm trong một dòng.', '#f-title');
  if (tab === 'idea' && !v.title && !v.body) return ferr('Viết ý tưởng của bạn.', '#f-title');
  if (tab !== 'decision' && tab !== 'idea' && !v.title && !v.body && !v.step) return ferr('Viết ít nhất một dòng.', '#f-body');
  if (tab === 'journal' && !v.title) v.title = 'Nhật ký ' + dmy(v.date);
  const old = editId && getE(editId), now = Date.now();
  if (tab === 'project') {
    const prev = old ? old.title : projList().find(p => p.toLowerCase() === v.title.toLowerCase());
    if (prev && prev !== v.title) live().filter(e => e.type !== 'project' && e.proj === prev).forEach(e => { V.entries[e.id] = { ...e, proj: v.title, updated: now }; });
    if (pjFocus && pjFocus === prev) pjFocus = v.title;
  }
  await putE({ ...v, id: old ? old.id : uid('e'), created: old ? old.created : now, updated: now });
  toast(old ? 'Đã cập nhật.' : 'Đã lưu vào sổ.'); V.draft = null; resetForm();
});
function edit(id) {
  const x = getE(id); if (!x) return; editId = id; tab = x.type;
  fillForm({ 'f-title': x.title, 'f-date': x.date, 'f-body': x.body, 'f-step': x.step, 'f-done': x.done, 'f-tags': x.tags, 'f-info': x.info ?? 50, door: x.door, 'f-c6': x.c6, 'f-c1': x.c1, 'f-c3': x.c3, 'f-dl': x.deadline, 'f-status': x.status, 'f-dstep': x.dstep, 'f-proj': '', psel: x.proj || '', 'f-istat': x.istat, 'f-prio': x.prio || 2, 'f-due': x.due, 'f-idone': x.idone, 'f-pstat': x.pstat || 'active', 'f-pdue': x.pdue });
  setTab(x.type); $('#edh').textContent = 'Sửa ' + TN[x.type].toLowerCase(); $('#bsave').textContent = 'Cập nhật';
  $('#ed').scrollIntoView({ behavior: 'smooth' }); $('#f-title').focus({ preventScroll: true });
}
$('#bjot').onclick = () => {
  if (editId) resetForm(); setTab('journal'); const b = $('#f-body');
  b.value = (b.value ? b.value + '\n\n' : '') + 'Câu nói: “' + cur.t + '” — ' + cur.a + '\nViệc nhỏ: ' + (cur.p || '') + '\n\n';
  $('#ed').scrollIntoView({ behavior: 'smooth' }); b.focus({ preventScroll: true }); b.setSelectionRange(b.value.length, b.value.length);
};

/* ================= Danh sách ================= */
let pjFocus = null, pjf = '*', filt = 'all', qs = '', lastDel = null, tT = null;
function toast(m, undo) { $('#tmsg').textContent = m; $('#tundo').hidden = !undo; $('#toast').hidden = false; clearTimeout(tT); tT = setTimeout(() => { $('#toast').hidden = true; lastDel = null; }, 6000); }
$('#tundo').onclick = async () => { if (lastDel && V) { await putE({ ...lastDel, updated: Date.now() }); lastDel = null; $('#toast').hidden = true; } };
const zoneHtml = p => `<div class="zone" aria-hidden="true"><i style="left:${+p || 0}%"></i></div>`;
function streak() { const s = new Set(live().filter(e => e.type === 'journal').map(e => e.date)); let d = today(); if (!s.has(ymd(d))) d = addD(d, -1); let n = 0; while (s.has(ymd(d))) { n++; d = addD(d, -1); } return n; }
function itemHtml(e) {
  let x = '';
  if (e.type === 'decision') {
    const [dt, od] = e.status === 'thinking' ? dlText(e.deadline) : ['', 0];
    x = zoneHtml(e.info ?? 50) + `<p class="meta"><span>${esc(e.info ?? 50)}% thông tin</span><span>${e.door == 1 ? 'Cửa một chiều' : 'Cửa hai chiều'}</span><span>${esc({ thinking: 'Đang nghĩ', decided: 'Đã quyết', done: 'Đã làm' }[e.status] || '')}</span>${dt ? `<span class="${od ? 'over' : ''}">${esc(dt)}</span>` : ''}</p>` +
      ((e.c6 || e.c1 || e.c3) ? `<p class="ex">Không làm thì: ${[['6 tháng', e.c6], ['1 năm', e.c1], ['3 năm', e.c3]].filter(a => a[1]).map(a => '<b>' + a[0] + '</b> ' + esc(a[1])).join(' · ')}</p>` : '') +
      (e.dstep ? `<p class="ex">Bước 2 phút: ${esc(e.dstep)}</p>` : '');
  }
  if (e.type === 'journal' && e.step) x = `<label class="ck" style="margin:0"><input type="checkbox" data-done="${esc(e.id)}" ${e.done ? 'checked' : ''}> ${esc(e.step)}</label>`;
  if (e.type === 'idea') x = `<p class="meta"><span class="ist">${esc(IS[e.istat] || IS.new)}</span><span>${e.proj ? 'Dự án: ' + esc(e.proj) : 'Không theo dự án'}</span></p>`;
  if (e.type === 'note' && e.tags) x = `<p class="meta">${esc(e.tags)}</p>`;
  if (e.type === 'issue') { const [dt, od] = e.idone ? ['', 0] : dueText(e.due); x = `<label class="ck" style="margin:0"><input type="checkbox" data-idone="${esc(e.id)}" ${e.idone ? 'checked' : ''}> ${e.idone ? 'Đã xử lý' : 'Đánh dấu đã xử lý'}</label><p class="meta"><span class="${e.prio == 1 ? 'p1' : ''}">${esc(PR[e.prio] || PR[2])}</span>${dt ? `<span class="${od ? 'over' : ''}">${esc(dt)}</span>` : ''}</p>`; }
  if (e.type === 'project') { const s = projStats(e.title); x = `<p class="meta"><span class="st-${esc(e.pstat || 'active')}">${esc(PS[e.pstat] || PS.active)}</span>${e.pdue ? `<span>Hạn ${esc(dmy(e.pdue))}</span>` : ''}<span>${s.open} việc mở · ${s.dec} quyết định treo · ${s.idea} ý tưởng</span></p>`; }
  if (e.proj && e.type !== 'idea' && e.type !== 'project') x += `<p class="meta"><span>Dự án: ${esc(e.proj)}</span></p>`;
  const body = e.body ? `<p class="ex">${esc(e.body.length > 220 ? e.body.slice(0, 220) + '…' : e.body)}</p>` : '';
  return `<article class="it"><p class="meta"><span class="chip">${esc(TN[e.type] || '')}</span><span>${esc(dmy(e.date))}</span></p><h3><button data-ed="${esc(e.id)}">${esc(e.title || '(không tiêu đề)')}</button></h3>${body}${x}<div class="ia"><button data-ed="${esc(e.id)}">Sửa</button><button data-del="${esc(e.id)}">Xóa</button></div></article>`;
}
function rows() {
  const q = qs.toLowerCase();
  return live().filter(e => (filt === 'all' || e.type === filt) && (filt !== 'idea' || pjf === '*' || (e.proj || '') === pjf) && (!q || [e.title, e.body, e.step, e.tags, e.proj, e.c6, e.c1, e.c3, e.dstep].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.updated || 0) - (a.updated || 0));
}
function renderList() {
  if (!V) return;
  $('#streak').textContent = streak();
  const pend = live().filter(e => e.type === 'decision' && e.status === 'thinking').sort((a, b) => (a.deadline || '9').localeCompare(b.deadline || '9'));
  $('#npend').textContent = pend.length;
  $('#pend').innerHTML = '<h3>Quyết định đang treo</h3>' + (pend.length ? pend.map(e => { const [t, o] = dlText(e.deadline); return `<div class="pr" data-ed="${esc(e.id)}" tabindex="0" role="button"><span><b>${esc(e.title)}</b> · ${esc(e.info ?? 50)}%</span><span class="${o ? 'over' : ''}">${esc(t)}</span></div>`; }).join('') : '<p class="ex" style="margin:0">Không có quyết định nào đang treo.</p>');
  const todo = live().filter(e => e.type === 'issue' && !e.idone).sort((a, b) => (a.prio || 2) - (b.prio || 2) || (a.due || '9').localeCompare(b.due || '9'));
  $('#nissue').textContent = todo.length;
  $('#todo').innerHTML = '<h3>Việc cần làm</h3>' + (todo.length ? todo.slice(0, 8).map(e => { const [t, o] = dueText(e.due); return `<div class="tdr"><input type="checkbox" data-idone="${esc(e.id)}" aria-label="Đã xử lý ${esc(e.title)}"><div><button data-ed="${esc(e.id)}">${esc(e.title)}</button><p class="meta"><span class="${e.prio == 1 ? 'p1' : ''}">${esc(PR[e.prio] || PR[2])}</span>${e.proj ? `<span>${esc(e.proj)}</span>` : ''}${t ? `<span class="${o ? 'over' : ''}">${esc(t)}</span>` : ''}</p></div></div>`; }).join('') + (todo.length > 8 ? `<p class="meta">và ${todo.length - 8} việc khác, xem ở bộ lọc Việc cần làm</p>` : '') : '<p class="ex" style="margin:0">Không có việc nào đang chờ.</p>');
  const ideas = live().filter(e => e.type === 'idea'); $('#nidea').textContent = ideas.length;
  const cnt = {}; ideas.forEach(e => { const k = e.proj || ''; cnt[k] = (cnt[k] || 0) + 1; });
  const pjs = Object.keys(cnt).filter(Boolean).sort((a, b) => a.localeCompare(b, 'vi'));
  renderPick();
  if (pjf !== '*' && !(pjf in cnt)) pjf = '*';
  $('#pj').hidden = filt !== 'idea';
  if (filt === 'idea') $('#pj').innerHTML = [['*', 'Tất cả dự án', ideas.length], ...pjs.map(p => [p, p, cnt[p]]), ...(cnt[''] ? [['', 'Không theo dự án', cnt['']]] : [])].map(([v, l, n]) => `<button data-pj="${esc(v)}" aria-pressed="${v === pjf}">${esc(l)} · ${n}</button>`).join('');
  if (filt === 'project') { renderProjects(); return; }
  const r = rows();
  if (filt === 'idea' && r.length) {
    const keys = [...new Set(r.map(e => e.proj || ''))].sort((a, b) => a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'vi'));
    $('#list').innerHTML = keys.map(k => `<div class="grp"><h3>${k ? esc(k) : 'Không theo dự án'}</h3><button data-newidea="${esc(k)}">Thêm ý tưởng</button></div>` + r.filter(e => (e.proj || '') === k).map(itemHtml).join('')).join('');
    return;
  }
  $('#list').innerHTML = r.length ? r.map(itemHtml).join('') : `<div class="empty">${live().length ? 'Không có mục nào khớp.' : filt === 'idea' ? 'Chưa có ý tưởng nào. Mở thẻ Ý tưởng để ghi ý đầu tiên.' : 'Sổ còn trống. Viết dòng đầu tiên: hôm nay bạn đã bước bước nào? Hoặc mở một thẻ Quyết định cho việc đang treo.'}</div>`;
}
$('#q').addEventListener('input', e => { qs = e.target.value; renderList(); });
$('#fl').onclick = e => { const b = e.target.closest('button'); if (!b) return; filt = b.dataset.f; pjf = '*'; pjFocus = null; $$('#fl button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderList(); };
$('#pj').onclick = e => { const b = e.target.closest('[data-pj]'); if (!b) return; pjf = b.dataset.pj; renderList(); };
const LS = document.querySelector('.ls');
LS.addEventListener('click', e => {
  const ni = e.target.closest('[data-newidea]'); if (ni) { newIn('idea', ni.dataset.newidea); return; }
  const nn = e.target.closest('[data-newin]'); if (nn) { const [t, ...p] = nn.dataset.newin.split('|'); newIn(t, p.join('|')); return; }
  const po = e.target.closest('[data-pjopen]'); if (po) { pjFocus = po.dataset.pjopen; renderList(); $('.ls').scrollIntoView({ behavior: 'smooth' }); return; }
  if (e.target.closest('[data-pjback]')) { pjFocus = null; renderList(); return; }
  const pm = e.target.closest('[data-pjmk]'); if (pm) { if (editId) resetForm(); setTab('project'); $('#f-title').value = pm.dataset.pjmk; $('#ed').scrollIntoView({ behavior: 'smooth' }); $('#f-body').focus({ preventScroll: true }); return; }
  if (e.target.closest('[data-pjnew]')) { if (editId) resetForm(); setTab('project'); $('#ed').scrollIntoView({ behavior: 'smooth' }); $('#f-title').focus({ preventScroll: true }); return; }
  const d = e.target.closest('[data-del]'), ed = e.target.closest('[data-ed]');
  if (d && V) { const x = getE(d.dataset.del); if (!x) return; if (editId === x.id) resetForm(); lastDel = delE(x.id); toast('Đã xóa “' + (x.title || 'mục') + '”.', 1); return; }
  if (ed) edit(ed.dataset.ed);
});
LS.addEventListener('keydown', e => { const p = e.target.closest('.pr'); if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); edit(p.dataset.ed); } });
LS.addEventListener('change', e => {
  if (!V) return;
  const c = e.target.closest('[data-done]'); if (c) { const x = getE(c.dataset.done); if (x) putE({ ...x, done: c.checked, updated: Date.now() }); return; }
  const d = e.target.closest('[data-idone]'); if (d) { const x = getE(d.dataset.idone); if (x) { putE({ ...x, idone: d.checked, updated: Date.now() }); if (d.checked) toast('Đã xử lý: ' + x.title); } }
});
function newIn(t, proj) { if (editId) resetForm(); setTab(t); psel = proj || ''; renderPick(); $('#ed').scrollIntoView({ behavior: 'smooth' }); $('#f-title').focus({ preventScroll: true }); }
const dueText = s => { if (!s) return ['', 0]; const n = ddiff(pymd(s), today()); return n > 1 ? ['Còn ' + n + ' ngày', 0] : n === 1 ? ['Hạn ngày mai', 0] : n === 0 ? ['Hạn hôm nay', 1] : ['Quá hạn ' + (-n) + ' ngày', 1]; };
function projStats(name) {
  const it = live().filter(e => e.type !== 'project' && e.proj === name), is = it.filter(e => e.type === 'issue');
  return { items: it, open: is.filter(e => !e.idone).length, done: is.filter(e => e.idone).length, total: is.length, dec: it.filter(e => e.type === 'decision' && e.status === 'thinking').length, idea: it.filter(e => e.type === 'idea').length,
    over: is.filter(e => !e.idone && e.due && e.due < ymd(today())).length };
}
function renderProjects() {
  const names = projList(), q = qs.toLowerCase();
  if (pjFocus && names.includes(pjFocus)) {
    const n = pjFocus, p = projEnt(n), s = projStats(n);
    const grp = (t, l, L) => L.length ? `<div class="grp"><h3>${l} · ${L.length}</h3><button data-newin="${t}|${esc(n)}">Thêm</button></div>` + L.map(itemHtml).join('') : '';
    const by = t => s.items.filter(e => e.type === t);
    const iss = by('issue').sort((a, b) => (a.idone ? 1 : 0) - (b.idone ? 1 : 0) || (a.prio || 2) - (b.prio || 2) || (a.due || '9').localeCompare(b.due || '9'));
    $('#list').innerHTML = `<div class="ph"><div class="ia"><button data-pjback="1">Tất cả dự án</button></div><h3>${esc(n)}</h3>
      <p class="meta">${p ? `<span class="st-${esc(p.pstat || 'active')}">${esc(PS[p.pstat] || PS.active)}</span>` : ''}${p && p.pdue ? `<span>Hạn ${esc(dmy(p.pdue))}</span>` : ''}<span>${s.done}/${s.total} việc đã xử lý</span>${s.over ? `<span class="over">${s.over} việc quá hạn</span>` : ''}</p>
      ${s.total ? `<div class="bar"><i style="width:${Math.round(100 * s.done / s.total)}%"></i></div>` : ''}
      ${p && p.body ? `<p class="ex">${esc(p.body)}</p>` : ''}
      <div class="ia">${p ? `<button data-ed="${esc(p.id)}">Sửa tổng quan</button>` : `<button data-pjmk="${esc(n)}">Tạo tổng quan dự án</button>`}<button data-newin="issue|${esc(n)}">Thêm việc cần làm</button><button data-newin="decision|${esc(n)}">Thêm quyết định</button><button data-newin="idea|${esc(n)}">Thêm ý tưởng</button><button data-newin="note|${esc(n)}">Thêm ghi chú</button></div></div>` +
      (grp('issue', 'Việc cần làm', iss) + grp('decision', 'Quyết định', by('decision')) + grp('idea', 'Ý tưởng', by('idea')) + grp('note', 'Ghi chú', by('note')) || '<div class="empty">Dự án chưa có mục nào. Thêm việc cần làm đầu tiên bằng nút ở trên.</div>');
    return;
  }
  pjFocus = null;
  const ord = { active: 0, paused: 1, done: 2 };
  const L = names.filter(n => !q || n.toLowerCase().includes(q)).map(n => ({ n, p: projEnt(n), s: projStats(n) }))
    .sort((a, b) => (ord[a.p?.pstat || 'active'] - ord[b.p?.pstat || 'active']) || (a.p?.pdue || '9').localeCompare(b.p?.pdue || '9') || a.n.localeCompare(b.n, 'vi'));
  $('#list').innerHTML = `<div class="pcs">` + L.map(({ n, p, s }) => `<button class="pcd" data-pjopen="${esc(n)}"><b>${esc(n)}</b>
    <span class="meta">${p ? `<span class="st-${esc(p.pstat || 'active')}">${esc(PS[p.pstat] || PS.active)}</span>` : '<span>Chưa có tổng quan</span>'}${p && p.pdue ? `<span>Hạn ${esc(dmy(p.pdue))}</span>` : ''}</span>
    ${s.total ? `<span class="bar"><i style="width:${Math.round(100 * s.done / s.total)}%"></i></span>` : ''}
    <span class="meta"><span>${s.open} việc mở</span>${s.over ? `<span class="over">${s.over} quá hạn</span>` : ''}<span>${s.dec} quyết định treo</span><span>${s.idea} ý tưởng</span></span></button>`).join('') +
    `<button class="pcd pnew" data-pjnew="1">+ Dự án mới</button></div>`;
}

/* ================= Cài đặt ================= */
const touchS = () => { V.settings.updated = Date.now(); return saveLocal(); };
$('#bset').onclick = () => { show('#mainv', false); show('#setv', true); renderSettings(); scrollTo(0, 0); };
$('#bback').onclick = () => { show('#setv', false); show('#mainv', true); showQuote(); renderLib(); renderList(); scrollTo(0, 0); };
function stab(s) { $$('.stabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === s)); $$('[data-sp]').forEach(p => { p.hidden = p.dataset.sp !== s; }); if (s === 'dat') renderData(); }
$('.stabs').onclick = e => { const b = e.target.closest('button'); if (b) stab(b.dataset.s); };
const tagChips = (sel, set) => { $(sel).innerHTML = Object.entries(TAGS()).map(([k, l]) => `<button type="button" data-tg="${esc(k)}" aria-pressed="${set.has(k)}">${esc(l)}</button>`).join(''); };
let phEdit = null, phTags = new Set(), cqTags = new Set();
function renderSettings() {
  const S = V.settings;
  $('#s-num').checked = S.numFirst !== false; $('#s-lock').value = String(S.lock || 5);
  $('#s-aikey').value = S.aiKey || ''; $('#s-aimodel').value = S.aiModel || 'claude-sonnet-5-5';
  const ap = activePhase();
  $('#phl').innerHTML = (S.phases || []).length ? S.phases.map(p => `<div class="li"><p><b>${esc(p.name)}</b> ${ap && ap.id === p.id ? '<span class="on">Đang áp dụng</span>' : ''} ${S.pin === p.id ? '<span class="tag">Đã ghim</span>' : ''}</p>
    <p class="hint">${p.from ? 'Từ ' + esc(dmy(p.from)) : ''}${p.to ? ' đến ' + esc(dmy(p.to)) : p.from ? ', không hạn kết thúc' : 'Chưa đặt ngày'} · ${(p.tags || []).map(t => esc(TAGS()[t] || t)).join(', ') || 'chưa chọn định hướng'} · ${Object.values(V.quotes).filter(q => !q.deleted && q.phase === p.id).length} câu AI</p>
    ${p.note ? `<p class="ex">${esc(p.note)}</p>` : ''}
    <div class="ia"><button data-pin="${esc(p.id)}">${S.pin === p.id ? 'Bỏ ghim' : 'Áp dụng ngay'}</button><button data-ped="${esc(p.id)}">Sửa</button><button data-pai="${esc(p.id)}">Tạo câu nói bằng AI</button><button data-pdel="${esc(p.id)}">Xóa</button></div></div>`).join('') : '<p class="hint">Chưa có giai đoạn nào. Thêm giai đoạn đầu tiên bên dưới.</p>';
  if (!phEdit) { $('#phh').textContent = 'Thêm giai đoạn'; }
  tagChips('#ph-tags', phTags); tagChips('#cq-tags', cqTags);
  $('#qinfo').textContent = 'Gói câu nói' + (QP.version ? ' phiên bản ' + QP.version : '') + ': ' + QP.quotes.length + ' câu, ' + Object.keys(TAGS()).length + ' nhãn định hướng. Câu của bạn và AI: ' + Object.values(V.quotes).filter(q => !q.deleted).length + '.';
  const my = Object.values(V.quotes).filter(q => !q.deleted).sort((a, b) => (b.created || 0) - (a.created || 0));
  $('#cql').innerHTML = my.length ? my.map(q => `<div class="li"><p><b>“${esc(q.t)}”</b></p><p class="hint">${esc(q.a)}${q.s ? ' · ' + esc(q.s) : ''} · ${q.src === 'ai' ? 'AI gợi ý, nên kiểm tra nguồn' : 'của bạn'}${q.phase ? ' · ' + esc((S.phases.find(p => p.id === q.phase) || {}).name || '') : ''}</p><div class="ia"><button data-qv="${esc(q.id)}">Xem</button><button data-qdel="${esc(q.id)}">Xóa</button></div></div>`).join('') : '<p class="hint">Chưa có câu nào.</p>';
  $('#pk-name').value = $('#pk-name').value || (isIOS ? 'iPhone' : /Windows/.test(navigator.userAgent) ? 'Máy tính Windows' : 'Thiết bị này');
  const pks = (KR.pk || []).filter(p => !p.removed);
  $('#pkl').innerHTML = pks.length ? pks.map(p => `<div class="li"><p><b>${esc(p.label)}</b></p><p class="hint">Thêm ngày ${esc(dmy(ymd(new Date(p.created))))}</p><div class="ia"><button data-pkdel="${esc(p.id)}">Gỡ</button></div></div>`).join('') : '<p class="hint">Chưa thêm Face ID trên thiết bị nào.</p>';
  $('#bpk').disabled = !hasWebAuthn();
  $('#rcwarn').hidden = !viaRecovery;
}
['#ph-tags', '#cq-tags'].forEach(sel => $(sel).addEventListener('click', e => { const b = e.target.closest('[data-tg]'); if (!b) return; const set = sel === '#ph-tags' ? phTags : cqTags; const k = b.dataset.tg; set.has(k) ? set.delete(k) : set.add(k); b.setAttribute('aria-pressed', set.has(k)); }));
$('#s-num').onchange = e => { V.settings.numFirst = e.target.checked; touchS(); };
$('#s-lock').onchange = e => { V.settings.lock = +e.target.value; touchS(); poke(); };
function phReset() { phEdit = null; phTags = new Set(); ['#ph-name', '#ph-from', '#ph-to', '#ph-note'].forEach(s => { $(s).value = ''; }); $('#ph-from').value = ymd(today()); $('#pherr').hidden = true; $('#phh').textContent = 'Thêm giai đoạn'; tagChips('#ph-tags', phTags); }
$('#bphcancel').onclick = phReset;
$('#bphsave').onclick = () => {
  const name = $('#ph-name').value.trim();
  if (!name) { $('#pherr').textContent = 'Đặt tên cho giai đoạn.'; $('#pherr').hidden = false; return; }
  if (!phTags.size && !$('#ph-note').value.trim()) { $('#pherr').textContent = 'Chọn ít nhất một định hướng hoặc viết mô tả.'; $('#pherr').hidden = false; return; }
  const p = { id: phEdit || uid('p'), name, from: $('#ph-from').value, to: $('#ph-to').value, tags: [...phTags], note: $('#ph-note').value.trim() };
  if (p.to && p.from && p.to < p.from) { $('#pherr').textContent = 'Ngày kết thúc phải sau ngày bắt đầu.'; $('#pherr').hidden = false; return; }
  const ps = V.settings.phases || []; const i = ps.findIndex(x => x.id === p.id);
  if (i >= 0) ps[i] = p; else ps.push(p); V.settings.phases = ps;
  touchS(); phReset(); renderSettings(); toast('Đã lưu giai đoạn.');
};
$('#phl').onclick = e => {
  const b = e.target.closest('button'); if (!b) return; const S = V.settings;
  if (b.dataset.pin) { S.pin = S.pin === b.dataset.pin ? null : b.dataset.pin; touchS(); renderSettings(); }
  else if (b.dataset.ped) { const p = S.phases.find(x => x.id === b.dataset.ped); if (!p) return; phEdit = p.id; phTags = new Set(p.tags || []); $('#ph-name').value = p.name; $('#ph-from').value = p.from || ''; $('#ph-to').value = p.to || ''; $('#ph-note').value = p.note || ''; $('#phh').textContent = 'Sửa giai đoạn'; tagChips('#ph-tags', phTags); $('#ph-name').focus(); }
  else if (b.dataset.pdel) { if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để xóa'; return; } S.phases = S.phases.filter(x => x.id !== b.dataset.pdel); if (S.pin === b.dataset.pdel) S.pin = null; touchS(); renderSettings(); }
  else if (b.dataset.pai) aiPrepare(b.dataset.pai);
};
/* AI */
$('#baisave').onclick = () => { V.settings.aiKey = $('#s-aikey').value.trim(); V.settings.aiModel = $('#s-aimodel').value; touchS(); toast('Đã lưu cài đặt AI, key được mã hóa cùng sổ.'); };
let aiPh = null;
function aiPrompt(ph) {
  const T = TAGS(), exist = allQuotes().map(q => '- ' + q.a + ': ' + q.t.slice(0, 60)).join('\n');
  return `Bạn là biên tập viên tuyển chọn câu nói và nguyên tắc tư duy cho một app nhật ký tiếng Việt.
Giai đoạn hiện tại của người dùng: "${ph.name}".
Định hướng: ${(ph.tags || []).map(t => T[t] || t).join(', ') || '(không chọn)'}.
Mô tả: ${ph.note || '(không có)'}

Hãy chọn 10 câu nói hoặc nguyên tắc CÓ THẬT, từ sách hoặc người nổi tiếng (Đông và Tây, cổ và kim), hợp với định hướng này. Ưu tiên câu có con số hoặc quy tắc định lượng cụ thể.
Yêu cầu:
- Chỉ dùng câu được ghi nhận rõ ràng. Nếu nguồn gốc không chắc chắn, ghi "Thường được gán cho" trong trường s. Không bịa câu nói.
- Viết bằng tiếng Việt tự nhiên, ngắn gọn (dưới 40 từ), dịch hoặc diễn giải, không trích dài nguyên văn.
- Không trùng các câu đã có ở cuối.
- Mỗi câu kèm một việc nhỏ làm được trong hôm nay (trường p).
- m chọn một trong: ${MOTIFS.join(', ')}.
- tags chọn trong: ${Object.keys(T).join(', ')}.
Chỉ trả về một mảng JSON, không giải thích: [{"t":"...","a":"tác giả","s":"nguồn","p":"việc nhỏ hôm nay","m":"...","tags":["..."]}]

Các câu đã có:
${exist}`;
}
function aiPrepare(pid) {
  const ph = V.settings.phases.find(x => x.id === pid); if (!ph) return;
  stab('quo');
  if (!V.settings.aiKey) { toast('Dán Claude API key và bấm Lưu cài đặt AI trước.'); $('#s-aikey').focus(); return; }
  aiPh = ph; $('#aipre').value = aiPrompt(ph); $('#aimsg').textContent = ''; show('#aibox', true); $('#aibox').scrollIntoView({ behavior: 'smooth' });
}
$('#baicancel').onclick = () => { show('#aibox', false); aiPh = null; };
$('#baisend').onclick = async () => {
  if (!aiPh) return; const ph = aiPh; $('#baisend').disabled = true; $('#aimsg').textContent = 'Đang tạo câu nói…';
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': V.settings.aiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: V.settings.aiModel || 'claude-sonnet-5-5', max_tokens: 4000, messages: [{ role: 'user', content: $('#aipre').value }] }) });
    if (!r.ok) { const t = await r.text(); throw new Error(r.status === 401 ? 'API key không hợp lệ.' : 'Lỗi ' + r.status + ': ' + t.slice(0, 160)); }
    const j = await r.json(); const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
    const T = TAGS(), have = new Set(allQuotes().map(q => q.t.toLowerCase().replace(/\W/g, '')));
    let n = 0;
    for (const x of arr) {
      if (!x || typeof x.t !== 'string' || !x.t.trim()) continue;
      const k = x.t.toLowerCase().replace(/\W/g, ''); if (have.has(k)) continue; have.add(k);
      const id = uid('ai'); const now = Date.now();
      V.quotes[id] = { id, src: 'ai', phase: ph.id, t: x.t.trim().slice(0, 400), a: String(x.a || 'Không rõ').slice(0, 120), s: String(x.s || '').slice(0, 160), p: String(x.p || '').slice(0, 240),
        m: MOTIFS.includes(x.m) ? x.m : 'stairs', tags: (Array.isArray(x.tags) ? x.tags : []).filter(t => t in T), created: now, updated: now };
      n++;
    }
    await saveLocal(); $('#aimsg').textContent = 'Đã thêm ' + n + ' câu cho giai đoạn “' + ph.name + '”. Nên đọc lại và xóa câu nào không chắc nguồn.';
    renderSettings();
  } catch (e) { console.error(e); $('#aimsg').textContent = 'Chưa tạo được: ' + (e.message || 'lỗi không rõ'); }
  finally { $('#baisend').disabled = false; }
};
$('#bcq').onclick = () => {
  const t = $('#cq-t').value.trim(), a = $('#cq-a').value.trim();
  if (!t || !a) { $('#cqerr').textContent = 'Điền câu nói và tác giả.'; $('#cqerr').hidden = false; return; }
  const id = uid('me'), now = Date.now();
  V.quotes[id] = { id, src: 'me', t, a, s: $('#cq-s').value.trim(), p: $('#cq-p').value.trim(), m: [...cqTags].includes('con-so') ? 'target' : 'stairs', tags: [...cqTags], created: now, updated: now };
  ['#cq-t', '#cq-a', '#cq-s', '#cq-p'].forEach(s => { $(s).value = ''; }); cqTags = new Set(); $('#cqerr').hidden = true;
  saveLocal(); renderSettings(); toast('Đã thêm câu nói.');
};
$('#cql').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.qv) { pick = b.dataset.qv; $('#bback').click(); }
  if (b.dataset.qdel) { const q = V.quotes[b.dataset.qdel]; if (q) { V.quotes[q.id] = { id: q.id, deleted: true, updated: Date.now() }; saveLocal(); renderSettings(); } }
};
/* Bảo mật */
$('#bpk').onclick = async () => {
  $('#pkmsg').textContent = 'Làm theo yêu cầu Face ID trên màn hình…';
  try { await addPasskey($('#pk-name').value.trim() || 'Thiết bị'); await saveLocal(); $('#pkmsg').textContent = 'Đã thêm. Lần sau mở sổ bằng Face ID.'; renderSettings(); }
  catch (e) { console.error(e); $('#pkmsg').textContent = e.code === 'noprf' ? 'Trình duyệt hoặc thiết bị này chưa hỗ trợ khóa mã hóa bằng Face ID (cần iOS 18 trở lên, hoặc Chrome/Edge mới). Bạn vẫn dùng mật khẩu bình thường.' : e.name === 'NotAllowedError' ? 'Đã hủy.' : 'Không thêm được: ' + (e.message || e.name); }
};
$('#pkl').onclick = e => { const b = e.target.closest('[data-pkdel]'); if (!b) return; KR.pk = KR.pk.map(p => p.id === b.dataset.pkdel ? { id: p.id, removed: true, updated: Date.now() } : p); saveLocal(); renderSettings(); toast('Đã gỡ Face ID của thiết bị này khỏi sổ.'); };
$('#bnp').onclick = async () => {
  const a = $('#np1').value, b = $('#np2').value, rot = $('#nrot').checked;
  if (a.length < 10) { $('#npmsg').textContent = 'Mật khẩu cần ít nhất 10 ký tự.'; return; }
  if (a !== b) { $('#npmsg').textContent = 'Hai lần nhập chưa khớp.'; return; }
  $('#bnp').disabled = true; $('#npmsg').textContent = 'Đang đổi…';
  try {
    if (rot) { await sync(); dekRaw.fill(0); dekRaw = rnd(32); dek = await importDek(dekRaw); }
    const ps = rnd(16), now = Date.now(); const pw = { salt: b64(ps), iter: PW_ITER, w: await wrap(await pbkdf(a, ps, PW_ITER), dekRaw), updated: now };
    if (rot) {
      const code = genRC(), rs = rnd(16);
      KR = { kid: b64u(rnd(9)), rot: now, pkSalt: b64u(rnd(32)), pw, rc: { salt: b64(rs), iter: RC_ITER, w: await wrap(await rcKek(code, rs, RC_ITER), dekRaw), updated: now }, pk: [] };
      $('#rcshow').textContent = code; $('#rcshow').hidden = false;
      $('#npmsg').textContent = 'Đã đổi mật khẩu và khóa mã hóa. Mã khôi phục mới ở mục Mã khôi phục bên dưới: lưu lại ngay. Hãy thêm lại Face ID trên từng thiết bị.';
    } else { KR = { ...KR, pw }; $('#npmsg').textContent = 'Đã đổi mật khẩu. Các thiết bị khác sẽ dùng mật khẩu mới sau lần đồng bộ tới.'; }
    $('#np1').value = ''; $('#np2').value = ''; $('#nrot').checked = false; viaRecovery = false;
    await saveLocal(); renderSettings(); sync();
  } catch (e) { console.error(e); $('#npmsg').textContent = 'Không đổi được mật khẩu.'; }
  finally { $('#bnp').disabled = false; }
};
$('#brc').onclick = async () => {
  const code = genRC(), rs = rnd(16);
  KR = { ...KR, rc: { salt: b64(rs), iter: RC_ITER, w: await wrap(await rcKek(code, rs, RC_ITER), dekRaw), updated: Date.now() } };
  $('#rcshow').textContent = code; $('#rcshow').hidden = false; await saveLocal(); toast('Mã khôi phục cũ đã hết hiệu lực. Lưu mã mới ngay.');
};
/* Dữ liệu */
async function renderData() {
  $('#dinfo').textContent = 'Đang kiểm tra…';
  let s = meta.fileId ? 'Sổ đã có trên Drive. ' : 'Sổ chưa được tạo trên Drive. ';
  if (tokenOk() && meta.folderId) { try { const f = await dInfo(meta.folderId); $('#dinfo').innerHTML = esc(s) + 'Thư mục: <a href="' + (String(f.webViewLink).startsWith('https://') ? esc(f.webViewLink) : '#') + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>. File trong đó là <b>' + VNAME + '</b>, chỉ chứa dữ liệu đã mã hóa.'; return; } catch (e) {} }
  $('#dinfo').textContent = s + (tokenOk() ? '' : 'Chưa kết nối Google trong phiên này.');
}
$('#bsyncnow').onclick = () => sync();
$('#breauth').onclick = async () => { await keepDraft(); connectGoogle(); };
$('#bauth').onclick = async () => { await keepDraft(); connectGoogle(); };
$('#bimp').onclick = async () => {
  try {
    const d = JSON.parse($('#imp').value); const arr = Array.isArray(d) ? d : d.entries;
    if (!Array.isArray(arr)) throw new Error('bad');
    let n = 0;
    for (const e of arr) {
      if (!e || typeof e.id !== 'string' || !TN[e.type]) continue;
      const c = V.entries[e.id]; if (!c || (e.updated || 0) > (c.updated || 0)) { V.entries[e.id] = { ...e }; n++; }
    }
    await saveLocal(); $('#imp').value = ''; $('#impmsg').textContent = 'Đã nhập ' + n + ' mục.'; renderList();
  } catch (e) { $('#impmsg').textContent = 'Không đọc được dữ liệu. Hãy dán đúng đoạn văn bản đã xuất từ sổ cũ.'; }
};
$('#bbak').onclick = async () => {
  await saveQ; const blob = new Blob([JSON.stringify(env)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'so-hanh-dong-sao-luu-ma-hoa-' + ymd(today()) + '.json';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
};
$('#bforget').onclick = async e => {
  const b = e.target;
  if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để gỡ'; return; }
  await saveQ; if (meta.dirty) await sync();
  if (meta.dirty) { b.textContent = 'Còn thay đổi chưa lên Drive, hãy đồng bộ trước'; b.dataset.armed = ''; return; }
  await idb.del('env'); await idb.del('meta'); sessionStorage.clear(); location.reload();
};

/* ================= Vào app ================= */
function renderAll() { if (!V) return; showQuote(); renderLib(); renderList(); if (!$('#setv').hidden) renderSettings(); }
function enterApp() {
  ['#boot', '#lock', '#setup'].forEach(s => show(s, false)); show('#appv', true); show('#setv', false); show('#mainv', true);
  const t0 = today(); $('#today').textContent = WD[t0.getDay()] + ', ' + dmy(ymd(t0));
  shift = 0; pick = null; filt = 'all'; pjf = '*'; qs = ''; $('#q').value = '';
  $$('#fl button').forEach(x => x.setAttribute('aria-pressed', x.dataset.f === 'all'));
  if (V.draft) { tab = V.draft.tab || 'journal'; fillForm(V.draft.form || {}); editId = V.draft.editId || null; setTab(tab); if (editId) { $('#edh').textContent = 'Đang sửa'; $('#bsave').textContent = 'Cập nhật'; } V.draft = null; }
  else { tab = 'journal'; resetForm(); }
  phReset(); renderAll(); setSyncUI(); poke();
  if (viaRecovery) { $('#bset').click(); stab('sec'); }
}

/* ================= Khởi động ================= */
async function boot() {
  if (location.hash && /access_token|error=/.test(location.hash)) {
    const st = new URLSearchParams(location.hash.slice(1)).get('state');
    if (st && st === localStorage.getItem('shd_popup')) {
      localStorage.removeItem('shd_popup'); localStorage.setItem('shd_tokmsg', location.hash);
      $('#boot').innerHTML = '<p>Đã kết nối Google Drive. Bạn có thể đóng cửa sổ này.</p>';
      history.replaceState(null, '', location.pathname); setTimeout(() => window.close(), 300); return;
    }
    handleHash(location.hash);
    history.replaceState(null, '', location.pathname + location.search);
  }
  addEventListener('storage', e => {
    if (e.key !== 'shd_tokmsg' || !e.newValue) return;
    const h = e.newValue; localStorage.removeItem('shd_tokmsg');
    if (handleHash(h) && tokenOk()) { if (!$('#setup').hidden) afterConnect(); else if (V) { setSyncUI('ok'); sync(); } else refreshLocked(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
  if (!window.crypto || !crypto.subtle) { $('#boot').innerHTML = '<p>Trình duyệt này không hỗ trợ mã hóa. Hãy mở app qua địa chỉ https.</p>'; return; }
  await loadQuotes();
  try { env = await idb.get('env'); meta = (await idb.get('meta')) || {}; } catch (e) { env = null; meta = {}; }
  if (env && meta.fileId && !tokenOk() && navigator.onLine && CID() && !sessionStorage.getItem('shd_silent')) {
    sessionStorage.setItem('shd_silent', '1'); location.replace(authUrl('none')); return; // kết nối lại Google trong im lặng, không hiện gì nếu đã cho phép từ trước
  }
  if (env && env.app === 'sohanhdong') showLock(); else showSetup();
}
boot();
}

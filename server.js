#!/usr/bin/env node
/* =====================================================================
   GHOSTSHOP — servidor (Node 18+, zero dependências)
   ---------------------------------------------------------------------
   Roda:  node server.js
   Env vars (opcionais):
     PORT         porta (padrão 3000)
     VEXO_CI      chave "ci" da VexoPay (API Keys no painel)
     VEXO_CS      chave "cs" da VexoPay (API Keys no painel)
     VEXO_BASE    URL base da API (padrão https://api.vexopay.com.br)
     VEXO_PIX_PATH caminho do endpoint de criar cobrança PIX
     ADMIN_PIN    PIN do admin para /api/admin/orders (vazio = aberto)
   No painel VexoPay, aponte o WEBHOOK para:  https://SEUDOMINIO/api/webhook/vexo
   ===================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA_FILE = path.join(__dirname, 'data', 'db.json');
const INDEX_FILE = path.join(__dirname, 'index.html');

/* ---------- VexoPay ----------
   O site oficial confirma: 1 chamada cria a cobrança PIX, auth por
   headers `ci` e `cs`, e o webhook confirma o pagamento em tempo real.
   Os NOMES exatos dos campos do payload variam com a versão da doc
   (disponível na sua conta / Discord). Todos os campos ajustáveis
   estão AQUI, num lugar só: */
const VEXO_BASE = process.env.VEXO_BASE || 'https://api.vexopay.com.br';
const VEXO_CI = process.env.VEXO_CI || '';
const VEXO_CS = process.env.VEXO_CS || '';
const VEXO_PIX_PATH = process.env.VEXO_PIX_PATH || '/pix/create';
const VEXO_ENABLED = !!(VEXO_CI && VEXO_CS);
const ADMIN_PIN = process.env.ADMIN_PIN || '';

/* ---------- persistência (JSON em disco) ---------- */
function loadDB(){ try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return { users: [], orders: [] }; } }
let db = loadDB();
function saveDB(){
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
  } catch (e) { console.error('saveDB falhou:', e.message); }
}

/* ---------- helpers ---------- */
function json(res, code, obj){
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req){
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 1e6) { reject(new Error('body muito grande')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function parseCookies(req){
  const h = req.headers.cookie || ''; const out = {};
  h.split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function getUser(req){
  const t = parseCookies(req).gs_token;
  if (!t) return null;
  return db.users.find(u => u.token === t) || null;
}
function setToken(res, user){
  const tok = crypto.randomBytes(24).toString('hex');
  user.token = tok;
  res.setHeader('Set-Cookie', `gs_token=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`);
}
function hashPw(pw){
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function checkPw(pw, stored){
  const [salt, h] = stored.split(':');
  const t = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), t);
}
function newOrderCode(){
  return 'GS-' + Date.now().toString(36).toUpperCase().slice(-4) + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}
function pubOrder(o){
  return {
    code: o.code, date: o.createdAt, status: o.status, total: o.total, paidAt: o.paidAt,
    items: o.items.map(i => ({ nome: i.nome, qty: i.qty, preco: i.preco, link: o.status === 'PAID' ? i.link : '' }))
  };
}
function markPaid(order){
  if (order.status === 'PAID') return;
  order.status = 'PAID';
  order.paidAt = new Date().toISOString();
  saveDB();
}

/* ---------- chamada VexoPay (AJUSTE AQUI conforme doc oficial) ---------- */
async function vexoCreatePix(order, user){
  const body = {
    value: order.total,                                  // se a doc pedir em centavos: Math.round(order.total*100)
    identifier: order.code,                              // nosso código do pedido -> usado p/ casar no webhook
    description: 'GHOSTSHOP ' + order.code,
    customer: { name: user.nome, email: user.email }     // se a doc pedir outros campos do pagador, acrescente
  };
  const r = await fetch(VEXO_BASE + VEXO_PIX_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ci: VEXO_CI, cs: VEXO_CS },
    body: JSON.stringify(body)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('vexo ' + r.status + ' ' + JSON.stringify(data));
  return {
    pixCode: data.pixCode || data.qrCode || data.brcode || data.copiaEcola || '',
    pixImage: data.qrBase64 || data.qrCodeBase64 || (typeof data.qr === 'string' && data.qr.startsWith('data:') ? data.qr : '') ,
    txid: data.txid || data.id || data.transactionId || ''
  };
}

/* ---------- server ---------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    /* estático */
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(INDEX_FILE).pipe(res);
    }

    /* saúde */
    if (p === '/api/health' && req.method === 'GET') {
      return json(res, 200, { ok: true, vexo: VEXO_ENABLED, demo: !VEXO_ENABLED });
    }

    /* ---------- conta ---------- */
    if (p === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      const nome = String(b.nome || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const senha = String(b.senha || '');
      if (!nome || !email.includes('@')) return json(res, 400, { error: 'apelido e um e-mail válido são obrigatórios' });
      if (senha.length < 4) return json(res, 400, { error: 'senha muito curta (mínimo 4)' });
      if (db.users.some(x => x.email === email)) return json(res, 409, { error: 'esse e-mail já está cadastrado' });
      const user = { id: crypto.randomUUID(), nome, email, senha: hashPw(senha), token: null, createdAt: new Date().toISOString() };
      db.users.push(user); saveDB(); setToken(res, user);
      return json(res, 201, { ok: true, nome: user.nome, email: user.email });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const user = db.users.find(x => x.email === email);
      if (!user || !checkPw(String(b.senha || ''), user.senha)) return json(res, 401, { error: 'e-mail ou senha incorretos' });
      setToken(res, user);
      return json(res, 200, { ok: true, nome: user.nome, email: user.email });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const user = getUser(req);
      if (user) user.token = null;
      saveDB();
      res.setHeader('Set-Cookie', 'gs_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return json(res, 200, { ok: true });
    }
    if (p === '/api/me' && req.method === 'GET') {
      const user = getUser(req);
      return json(res, 200, { user: user ? { nome: user.nome, email: user.email } : null });
    }
    if (p === '/api/mine' && req.method === 'GET') {
      const user = getUser(req);
      if (!user) return json(res, 200, { orders: [] });
      const rows = db.orders.filter(o => o.userId === user.id).slice().reverse().map(o => pubOrder(o));
      return json(res, 200, { orders: rows });
    }

    /* ---------- checkout ---------- */
    if (p === '/api/checkout' && req.method === 'POST') {
      const user = getUser(req);
      if (!user) return json(res, 401, { error: 'entre ou crie uma conta para transmitir o pedido' });
      const b = await readBody(req);
      const items = (Array.isArray(b.items) ? b.items : []).map(it => ({
        id: String(it.id || ''),
        nome: String(it.nome || '').slice(0, 120),
        preco: Math.max(0, parseFloat(it.preco) || 0),
        qty: Math.min(99, Math.max(1, parseInt(it.qty) || 1)),
        link: String(it.link || '').slice(0, 500)
      })).filter(it => it.nome);
      if (!items.length) return json(res, 400, { error: 'carrinho vazio' });
      const total = +items.reduce((s, i) => s + i.preco * i.qty, 0).toFixed(2);
      const order = { code: newOrderCode(), userId: user.id, user: user.email, items, total, status: 'PENDING', createdAt: new Date().toISOString(), paidAt: null, vexoTxid: null };
      db.orders.push(order);

      if (VEXO_ENABLED) {
        try {
          const v = await vexoCreatePix(order, user);
          order.vexoTxid = v.txid; saveDB();
          return json(res, 201, { mode: 'vexo', code: order.code, total, pixCode: v.pixCode, pixImage: v.pixImage });
        } catch (e) {
          console.error('erro VexoPay:', e.message);
          order.status = 'ERROR'; saveDB();
          return json(res, 502, { error: 'falha ao gerar cobrança na VexoPay: ' + e.message });
        }
      }
      saveDB();
      return json(res, 201, {
        mode: 'demo', code: order.code, total,
        pixCode: '00020126580014br.gov.bcb.pix0136' + order.code + '520400005303986540' + total.toFixed(2) + '5802BR5909GHOSTSHOP6009SAO PAULO62070503***6304DEMO',
        pixImage: ''
      });
    }

    if (req.method === 'GET' && p.startsWith('/api/order/')) {
      const user = getUser(req);
      if (!user) return json(res, 401, { error: 'autentique-se' });
      const code = p.slice('/api/order/'.length);
      const order = db.orders.find(o => o.code === code && o.userId === user.id);
      if (!order) return json(res, 404, { error: 'pedido não encontrado' });
      return json(res, 200, { order: pubOrder(order) });
    }

    /* simulação de pagamento (só em modo demo) */
    if (req.method === 'POST' && p.startsWith('/api/demo/approve/')) {
      if (VEXO_ENABLED) return json(res, 400, { error: 'modo demo desativado (VexoPay ativo)' });
      const code = p.split('/').pop();
      const order = db.orders.find(o => o.code === code);
      if (!order) return json(res, 404, { error: 'pedido não encontrado' });
      markPaid(order);
      return json(res, 200, { ok: true, order: pubOrder(order) });
    }

    /* ---------- webhook VexoPay ----------
       A API oficial da VexoPay (payload exato) chega via conta/Discord.
       Este handler é PERMISSIVO: aceita os nomes de campo mais comuns.
       Todo payload recebido é logado no console — na primeira
       transação real, confira o log e fixe os campos aqui. */
    if (p === '/api/webhook/vexo' && req.method === 'POST') {
      const b = await readBody(req);
      console.log('[webhook vexo] payload:', JSON.stringify(b));
      const txid = b.txid || b.txId || b.id || (b.payment && b.payment.txid) || '';
      const code = b.identifier || b.reference || b.code || (b.order && b.order.code) || '';
      const status = String(b.status || (b.payment && b.payment.status) || (b.transaction && b.transaction.status) || '').toLowerCase();
      const paid = ['pago', 'paid', 'approved', 'completed', 'concluida', 'concluido', 'success', 'settl', 'done'].includes(status);
      const order = db.orders.find(o => (txid && o.vexoTxid === txid) || (code && o.code === code));
      if (!order) return json(res, 404, { error: 'pedido não encontrado' });
      if (paid) markPaid(order);
      console.log('[webhook vexo] pedido ' + order.code + ' -> ' + order.status);
      return json(res, 200, { ok: true });
    }

    /* ---------- admin ---------- */
    if (p === '/api/admin/orders' && req.method === 'GET') {
      if (ADMIN_PIN) {
        const pin = req.headers['x-admin-pin'] || u.searchParams.get('pin') || '';
        if (pin !== ADMIN_PIN) return json(res, 401, { error: 'PIN do admin incorreto' });
      }
      const rows = db.orders.slice().reverse().map(o => ({
        code: o.code, date: o.createdAt, email: o.user, status: o.status, total: o.total,
        items: o.items.map(i => i.nome + ' x' + i.qty)
      }));
      return json(res, 200, { orders: rows });
    }

    return json(res, 404, { error: 'não encontrado' });
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: 'erro interno: ' + e.message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('GHOSTSHOP server em http://0.0.0.0:' + PORT);
  console.log('VexoPay: ' + (VEXO_ENABLED ? 'ATIVO' : 'modo DEMO (defina VEXO_CI e VEXO_CS para ativar)'));
  console.log('ADMIN_PIN: ' + (ADMIN_PIN ? 'definido' : 'aberto (modo dev)'));
});

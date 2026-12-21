'use strict';

/*
 * Bolso em Dia — controle financeiro pessoal.
 * Padrão: dados só neste telefone (localStorage), sem conta e sem internet.
 * Opcional: salvar também num repositório privado do GitHub, com token fino
 * limitado somente àquele repositório, configurado neste aparelho.
 * Começa vazio: nenhuma categoria vem pronta; quem usa cria as suas.
 */

const CONFIG_KEY = 'bolso.config.v1';
const CACHE_KEY = 'bolso.cache.v1';
const PENDING_KEY = 'bolso.pending.v1';
const API_BASE = 'https://api.github.com';
const COLLECTIONS = ['categories', 'transactions', 'debts', 'budgets'];
const PAYMENT_METHODS = ['Pix', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Transferência', 'Boleto', 'Outro'];

/* Sugestões de um toque ao criar categoria. Nada é criado sozinho. */
const CATEGORY_SUGGESTIONS = {
  receita: ['Salário CLT', 'Serviços de TI', 'Uber', '99', 'Vendas', 'Outros'],
  despesa: ['Filho', 'Carro', 'Casa e contas', 'Mercado', 'Cartão e dívidas', 'Saúde', 'Lazer', 'Outros']
};

function emptyData() {
  return { version: 1, updatedAt: null, categories: [], transactions: [], debts: [], budgets: [] };
}

function toNumber(value) {
  if (value === '' || value == null) return null;
  const n = Number(String(value).replace(/\./g, '').replace(',', '.'));
  const plain = Number(String(value).replace(',', '.'));
  if (Number.isFinite(plain) && !String(value).includes(',')) return plain;
  return Number.isFinite(n) ? n : (Number.isFinite(plain) ? plain : null);
}

function normalizeData(input) {
  const base = emptyData();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  base.version = Number(input.version) || 1;
  base.updatedAt = input.updatedAt || null;
  COLLECTIONS.forEach((key) => {
    base[key] = Array.isArray(input[key])
      ? input[key].filter((item) => item && typeof item === 'object' && !Array.isArray(item)).map((item) => ({ ...item }))
      : [];
  });
  base.categories.forEach((c) => { if (c.tipo !== 'receita') c.tipo = 'despesa'; c.nome = String(c.nome || ''); });
  base.transactions.forEach((t) => {
    if (t.tipo !== 'receita') t.tipo = 'despesa';
    t.valor = Math.abs(toNumber(t.valor) || 0);
    if (t.status !== 'pendente') t.status = 'pago';
  });
  base.debts.forEach((d) => {
    d.valor = Math.abs(toNumber(d.valor) || 0);
    d.recorrente = Boolean(d.recorrente);
    d.encerrada = Boolean(d.encerrada);
    d.lancarDespesa = d.lancarDespesa !== false;
    if (!Array.isArray(d.pagamentos)) d.pagamentos = [];
    const totalParc = Math.floor(toNumber(d.totalParcelas) || 0);
    d.totalParcelas = totalParc > 0 ? totalParc : null;
    d.parcelasPagas = Math.max(0, Math.floor(toNumber(d.parcelasPagas) || 0));
    if (d.totalParcelas) d.parcelasPagas = Math.min(d.parcelasPagas, d.totalParcelas);
  });
  base.budgets.forEach((b) => { b.limite = Math.abs(toNumber(b.limite) || 0); });
  return base;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Utf8(base64) {
  const binary = atob(String(base64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function isConflictStatus(status) { return status === 409 || status === 422; }

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function makeId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function todayISO() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function formatDate(value) {
  if (!value) return '';
  const parts = String(value).slice(0, 10).split('-');
  if (parts.length !== 3) return String(value);
  return parts[2] + '/' + parts[1] + '/' + parts[0];
}

function formatMoney(value) {
  return (Number(value) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function daysBetween(fromISO, toISO) {
  const a = new Date(String(fromISO).slice(0, 10) + 'T00:00:00');
  const b = new Date(String(toISO).slice(0, 10) + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

/* Avança uma data ISO em meses, respeitando o fim do mês (31/jan -> 28/fev). */
function addMonthsISO(iso, months) {
  const parts = String(iso).slice(0, 10).split('-').map(Number);
  const day = parts[2];
  const target = new Date(parts[0], parts[1] - 1 + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  const local = new Date(target.getTime() - target.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

const state = {
  view: 'home',
  data: emptyData(),
  sha: null,
  config: null,
  syncStatus: 'not-configured',
  syncMessage: 'Configurar',
  pending: null,
  conflict: null,
  saving: false,
  saveQueued: false,
  txFilter: 'all',
  txSearch: '',
  report: { start: '', end: '', preset: 'month', type: 'all' }
};

function storageGet(key) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
  catch (_) { return null; }
}

function storageSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch (_) { /* continua em memória */ }
}

function cloudEnabled() {
  return Boolean(state.config && state.config.cloudEnabled && state.config.owner && state.config.repo && state.config.token);
}

function loadLocalState() {
  state.config = storageGet(CONFIG_KEY);
  const cache = storageGet(CACHE_KEY);
  if (cache && cache.data) { state.data = normalizeData(cache.data); state.sha = cache.sha || null; }
  state.pending = storageGet(PENDING_KEY);
  if (state.pending && state.pending.data) {
    state.data = normalizeData(state.pending.data);
    state.sha = state.pending.baseSha || state.sha;
  }
  if (!cloudEnabled()) {
    state.syncStatus = 'local'; state.syncMessage = 'Só neste telefone';
    state.pending = null;
  } else if (state.pending) {
    state.syncStatus = 'pending'; state.syncMessage = 'Nuvem pendente';
  } else {
    state.syncStatus = 'idle'; state.syncMessage = 'Nuvem ativa';
  }
}

function saveCache() {
  storageSet(CACHE_KEY, { data: state.data, sha: state.sha, savedAt: new Date().toISOString() });
}
function savePending() { storageSet(PENDING_KEY, state.pending || null); }

function setSync(status, message) {
  state.syncStatus = status; state.syncMessage = message;
  renderSyncButton(); renderBanner();
}

function apiUrl() {
  const cfg = state.config;
  const path = String(cfg.path || 'dados.json').split('/').map(encodeURIComponent).join('/');
  return API_BASE + '/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) + '/contents/' + path;
}

async function githubRequest(method, body, requestOptions) {
  const cfg = state.config;
  const opts = requestOptions || {};
  const url = opts.url || (apiUrl() + (method === 'GET' ? '?ref=' + encodeURIComponent(cfg.branch || 'main') : ''));
  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + cfg.token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  let payload = null;
  const text = await response.text();
  if (text) { try { payload = JSON.parse(text); } catch (_) { payload = null; } }
  if (!response.ok) {
    const error = new Error((payload && payload.message) || ('Erro ' + response.status));
    error.status = response.status;
    throw error;
  }
  return payload;
}

function friendlyError(error) {
  if (!navigator.onLine) return 'Sem conexão com a internet. As alterações ficaram guardadas neste aparelho.';
  if (error && error.status === 401) return 'O token foi recusado ou expirou. Gere um novo token limitado e atualize a configuração.';
  if (error && error.status === 403) return 'O GitHub recusou o acesso. Confira se o token é fino, está válido e tem Contents: Read and write somente no repositório de dados.';
  if (error && error.status === 404) return 'Repositório, branch ou arquivo não encontrado. Confira usuário, repositório privado, branch e caminho.';
  return 'Não foi possível sincronizar agora. As alterações ficaram guardadas neste aparelho.';
}

async function fetchRemote() {
  const payload = await githubRequest('GET');
  if (!payload || !payload.sha) throw new Error('Resposta inesperada do GitHub.');
  let content = payload.content;
  if (typeof content !== 'string' || !content) {
    const cfg = state.config;
    const blobUrl = API_BASE + '/repos/' + encodeURIComponent(cfg.owner) + '/' +
      encodeURIComponent(cfg.repo) + '/git/blobs/' + encodeURIComponent(payload.sha);
    const blob = await githubRequest('GET', null, { url: blobUrl });
    content = blob && blob.content;
  }
  if (typeof content !== 'string' || !content) throw new Error('O GitHub não retornou o conteúdo do arquivo de dados.');
  return { data: normalizeData(JSON.parse(decodeBase64Utf8(content))), sha: payload.sha || null };
}

async function createInitialRemote() {
  const initial = normalizeData(state.data);
  initial.updatedAt = new Date().toISOString();
  const payload = await githubRequest('PUT', {
    message: 'Bolso em Dia: criar arquivo inicial de dados',
    content: encodeBase64Utf8(JSON.stringify(initial, null, 2) + '\n'),
    branch: state.config.branch || 'main'
  });
  return { data: initial, sha: payload && payload.content ? payload.content.sha : null };
}

async function loadRemote(options) {
  const opts = options || {};
  if (!cloudEnabled()) { setSync('local', 'Só neste telefone'); return false; }
  if (state.pending && !opts.force) { setSync('pending', 'Nuvem pendente'); return false; }
  setSync('syncing', 'Sincronizando…');
  try {
    let remote;
    try { remote = await fetchRemote(); }
    catch (error) {
      if (error.status !== 404) throw error;
      remote = await createInitialRemote();
    }
    state.data = remote.data; state.sha = remote.sha;
    state.pending = null; state.conflict = null;
    saveCache(); savePending();
    setSync('ok', 'Nuvem sincronizada');
    render();
    checkNotifications();
    return true;
  } catch (error) {
    setSync('error', 'Erro ao sincronizar');
    if (!opts.silent) showToast(friendlyError(error));
    renderBanner(error);
    return false;
  }
}

async function saveRemote(explicitOverwrite) {
  if (!cloudEnabled()) {
    state.pending = null; savePending(); saveCache();
    setSync('local', 'Só neste telefone');
    return false;
  }
  if (state.saving) { state.saveQueued = true; return false; }
  state.saving = true;
  state.data.updatedAt = new Date().toISOString();
  state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
  savePending(); saveCache();
  setSync('syncing', 'Salvando…');
  try {
    const body = {
      message: 'Bolso em Dia: atualizar registros (' + (state.config.recorderName || 'aparelho') + ')',
      content: encodeBase64Utf8(JSON.stringify(state.data, null, 2) + '\n'),
      branch: state.config.branch || 'main'
    };
    if (state.sha) body.sha = state.sha;
    const payload = await githubRequest('PUT', body);
    state.sha = payload && payload.content ? payload.content.sha : state.sha;
    state.pending = null; state.conflict = null;
    savePending(); saveCache();
    setSync('ok', 'Nuvem sincronizada');
    if (explicitOverwrite) showToast('Suas alterações foram salvas.');
    checkNotifications();
    return true;
  } catch (error) {
    if (isConflictStatus(error.status)) {
      try {
        const remote = await fetchRemote();
        state.conflict = {
          localData: clone(state.data), serverData: remote.data,
          serverSha: remote.sha, detectedAt: new Date().toISOString()
        };
        setSync('conflict', 'Conflito');
        renderBanner();
        showToast('Outra alteração foi salva antes. Nada foi sobrescrito.');
      } catch (_) {
        setSync('pending', 'Nuvem pendente'); renderBanner(error);
      }
    } else {
      setSync('pending', 'Nuvem pendente'); renderBanner(error); showToast(friendlyError(error));
    }
    return false;
  } finally {
    state.saving = false;
    if (state.saveQueued && !state.conflict) { state.saveQueued = false; saveRemote(false); }
  }
}

function checkNotifications() {
  if (typeof window !== 'undefined' && window.AppPrefs) window.AppPrefs.checkNow();
}

function markChanged() {
  state.data.updatedAt = new Date().toISOString();
  saveCache(); render();
  checkNotifications();
  if (cloudEnabled()) {
    state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
    savePending(); saveRemote(false);
  }
}

async function resolveConflictUseServer() {
  if (!state.conflict) return;
  state.data = normalizeData(state.conflict.serverData);
  state.sha = state.conflict.serverSha;
  state.pending = null; state.conflict = null;
  savePending(); saveCache();
  setSync('ok', 'Nuvem sincronizada'); render();
  showToast('Versão mais recente do GitHub carregada.');
}

async function resolveConflictKeepLocal() {
  if (!state.conflict) return;
  state.data = normalizeData(state.conflict.localData);
  state.sha = state.conflict.serverSha;
  state.conflict = null;
  renderBanner();
  await saveRemote(true);
  render();
}

function el(id) { return document.getElementById(id); }

let toastTimer = null;
function showToast(message) {
  const toast = el('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function renderSyncButton() {
  const button = el('syncButton');
  if (!button) return;
  button.textContent = state.syncMessage;
  button.className = 'sync-button' +
    (state.syncStatus === 'ok' ? ' ok' :
     state.syncStatus === 'pending' || state.syncStatus === 'conflict' ? ' warn' :
     state.syncStatus === 'error' ? ' error' : '');
}

function renderBanner(error) {
  const banner = el('statusBanner');
  if (!banner) return;
  if (state.conflict) {
    banner.className = 'status-banner';
    banner.innerHTML = '<strong>Conflito de sincronização.</strong> Outra versão foi salva no GitHub antes da sua. ' +
      'Nada foi sobrescrito. Escolha qual versão fica:' +
      '<div class="banner-actions">' +
      '<button type="button" class="btn small" data-action="conflict-server">Usar versão do GitHub</button>' +
      '<button type="button" class="btn small secondary" data-action="conflict-local">Manter minhas alterações</button></div>';
    banner.hidden = false;
    return;
  }
  if (state.syncStatus === 'pending' || state.syncStatus === 'error') {
    banner.className = 'status-banner' + (state.syncStatus === 'error' ? ' error' : '');
    banner.innerHTML = '<strong>Alterações pendentes neste aparelho.</strong> ' +
      escapeHtml(error ? friendlyError(error) : 'Elas serão enviadas quando a sincronização funcionar.') +
      '<div class="banner-actions"><button type="button" class="btn small" data-action="retry-sync">Tentar novamente</button></div>';
    banner.hidden = false;
    return;
  }
  banner.hidden = true;
  banner.innerHTML = '';
}

/* ---------- Domínio ---------- */

function categoryById(id) { return state.data.categories.find((c) => c.id === id) || null; }
function categoriesOf(tipo) {
  return state.data.categories.filter((c) => c.tipo === tipo)
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}
function categoryName(id) {
  const c = categoryById(id);
  return c ? c.nome : 'Sem categoria';
}
function childCategory() {
  return state.data.categories.find((c) => c.tipo === 'despesa' && /filho/i.test(c.nome)) || null;
}

function sortedTransactions(list) {
  return [...list].sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')) ||
    String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

function sumTx(list) { return list.reduce((sum, t) => sum + (Number(t.valor) || 0), 0); }

function monthKey(iso) { return String(iso || '').slice(0, 7); }

function txInMonth(tipo, status, key) {
  return state.data.transactions.filter((t) =>
    t.tipo === tipo && t.status === status && monthKey(t.data) === key);
}

/* Situação de uma dívida fixa: paga/encerrada, vencida, vence logo ou pendente. */
function debtStatus(debt, today) {
  const ref = today || todayISO();
  if (debt.encerrada) return { level: 'paid', label: 'Encerrada' };
  if (!debt.vencimento) return { level: 'pending', label: 'Pendente' };
  const days = daysBetween(ref, debt.vencimento);
  if (days < 0) return { level: 'overdue', label: 'Vencida há ' + Math.abs(days) + (Math.abs(days) === 1 ? ' dia' : ' dias'), days };
  if (days === 0) return { level: 'soon', label: 'Vence hoje', days };
  if (days <= 3) return { level: 'soon', label: 'Vence em ' + days + (days === 1 ? ' dia' : ' dias'), days };
  return { level: 'pending', label: 'Pendente', days };
}

/* Parcelas de uma dívida (opcional): total, já pagas e restantes. */
function debtInstallments(debt) {
  const total = Math.floor(toNumber(debt && debt.totalParcelas) || 0);
  if (!total) return null;
  const pagas = Math.min(total, Math.max(0, Math.floor(toNumber(debt.parcelasPagas) || 0)));
  return { total, pagas, faltam: total - pagas };
}

function activeDebts() {
  return state.data.debts.filter((d) => !d.encerrada)
    .sort((a, b) => String(a.vencimento || '9999').localeCompare(String(b.vencimento || '9999')));
}

/*
 * Avisos de dívidas: vencendo em até 3 dias avisa uma vez por vencimento;
 * vencida repete no máximo uma vez por dia. Sem servidor push: a
 * verificação acontece ao abrir/voltar ao aplicativo (ver prefs.js).
 */
function bolsoAlerts() {
  const today = todayISO();
  const alerts = [];
  activeDebts().forEach((debt) => {
    const st = debtStatus(debt, today);
    if (st.level !== 'overdue' && st.level !== 'soon') return;
    const key = st.level === 'overdue'
      ? 'divida-vencida-' + debt.id + '-' + debt.vencimento + '-' + today
      : 'divida-vencendo-' + debt.id + '-' + debt.vencimento;
    alerts.push({
      key,
      title: st.level === 'overdue' ? 'Dívida vencida no Bolso em Dia' : 'Dívida vencendo no Bolso em Dia',
      body: debt.nome + ' — ' + formatMoney(debt.valor) + ' · ' + st.label.toLowerCase() +
        ' (' + formatDate(debt.vencimento) + ').'
    });
  });
  return alerts;
}

function budgetFor(categoryId) {
  return state.data.budgets.find((b) => b.categoriaId === categoryId) || null;
}

function spentInCategoryMonth(categoryId, key) {
  return sumTx(state.data.transactions.filter((t) =>
    t.tipo === 'despesa' && t.status === 'pago' && t.categoriaId === categoryId && monthKey(t.data) === key));
}

function emptyState(title, text) {
  return '<div class="empty"><strong>' + escapeHtml(title) + '</strong>' + escapeHtml(text) + '</div>';
}

function txCard(t) {
  const sign = t.tipo === 'receita' ? '+' : '−';
  const cls = t.status === 'pendente' ? 'pending' : (t.tipo === 'receita' ? 'pos' : 'neg');
  return '<article class="record-card"><div class="record-head"><h3>' +
    escapeHtml(t.descricao || categoryName(t.categoriaId)) + '</h3>' +
    '<span class="amount ' + cls + '">' + sign + ' ' + formatMoney(t.valor) + '</span></div>' +
    '<div class="record-meta">' + escapeHtml(categoryName(t.categoriaId)) + ' · ' + formatDate(t.data) +
    (t.formaPagamento ? ' · ' + escapeHtml(t.formaPagamento) : '') +
    (t.status === 'pendente' ? ' · <span class="badge soon">' + (t.tipo === 'receita' ? 'A receber' : 'A pagar') + '</span>' : '') +
    '</div>' +
    (t.observacoes ? '<div class="record-notes">' + escapeHtml(t.observacoes) + '</div>' : '') +
    '<div class="record-actions">' +
    (t.status === 'pendente'
      ? '<button type="button" class="btn small" data-action="tx-settle" data-id="' + escapeHtml(t.id) + '">' +
        (t.tipo === 'receita' ? 'Marcar recebido' : 'Marcar pago') + '</button>'
      : '') +
    '<button type="button" class="btn small secondary" data-action="edit-tx" data-id="' + escapeHtml(t.id) + '">Editar</button>' +
    '<button type="button" class="btn small danger" data-action="delete-tx" data-id="' + escapeHtml(t.id) + '">Excluir</button>' +
    '</div></article>';
}

function installHtml(debt) {
  const inst = debtInstallments(debt);
  if (!inst) return '';
  const pct = Math.round((inst.pagas / inst.total) * 100);
  const texto = inst.faltam === 0
    ? 'Todas as ' + inst.total + ' parcelas pagas'
    : 'Faltam ' + inst.faltam + ' de ' + inst.total + ' parcelas · ' + inst.pagas +
      (inst.pagas === 1 ? ' paga' : ' pagas');
  return '<div class="record-meta"><strong>' + texto + '</strong></div>' +
    '<div class="progress" aria-hidden="true"><div style="width:' + pct + '%"></div></div>';
}

function debtCard(debt) {
  const st = debtStatus(debt);
  const badgeCls = st.level === 'overdue' ? 'badge overdue' : st.level === 'soon' ? 'badge soon' :
    st.level === 'paid' ? 'badge paid' : 'badge';
  const last = debt.pagamentos && debt.pagamentos.length
    ? debt.pagamentos[debt.pagamentos.length - 1] : null;
  return '<article class="record-card"><div class="record-head"><h3>' + escapeHtml(debt.nome) + '</h3>' +
    '<span class="amount neg">' + formatMoney(debt.valor) + '</span></div>' +
    '<div class="record-meta"><span class="' + badgeCls + '">' + escapeHtml(st.label) + '</span> ' +
    (debt.encerrada ? '' : 'Vencimento: ' + formatDate(debt.vencimento)) +
    (debt.recorrente ? ' · Todo mês' : ' · Única') +
    (debt.categoriaId ? ' · ' + escapeHtml(categoryName(debt.categoriaId)) : '') +
    (debt.formaPagamento ? ' · ' + escapeHtml(debt.formaPagamento) : '') + '</div>' +
    installHtml(debt) +
    (last ? '<div class="record-meta">Último pagamento: ' + formatDate(last.pagoEm) +
      ' (' + formatMoney(last.valor) + ')</div>' : '') +
    (debt.observacoes ? '<div class="record-notes">' + escapeHtml(debt.observacoes) + '</div>' : '') +
    '<div class="record-actions">' +
    (!debt.encerrada
      ? '<button type="button" class="btn small" data-action="debt-pay" data-id="' + escapeHtml(debt.id) + '">Marcar paga</button>'
      : '') +
    (last
      ? '<button type="button" class="btn small ghost" data-action="debt-undo" data-id="' + escapeHtml(debt.id) + '">Desfazer pagamento</button>'
      : '') +
    '<button type="button" class="btn small secondary" data-action="edit-debt" data-id="' + escapeHtml(debt.id) + '">Editar</button>' +
    '<button type="button" class="btn small danger" data-action="delete-debt" data-id="' + escapeHtml(debt.id) + '">Excluir</button>' +
    '</div></article>';
}

/* ---------- Telas ---------- */

function renderHome() {
  const today = todayISO();
  const key = monthKey(today);
  const received = sumTx(txInMonth('receita', 'pago', key));
  const spent = sumTx(txInMonth('despesa', 'pago', key));
  const balance = received - spent;
  const toReceive = sumTx(state.data.transactions.filter((t) => t.tipo === 'receita' && t.status === 'pendente'));
  const toPay = sumTx(state.data.transactions.filter((t) => t.tipo === 'despesa' && t.status === 'pendente'));
  const debts = activeDebts();
  const urgentDebts = debts.filter((d) => ['overdue', 'soon'].includes(debtStatus(d, today).level));
  const monthName = new Date(today + 'T00:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const hasCategories = state.data.categories.length > 0;

  let html = '<section class="hero"><h2>' + (hasCategories ? 'Saldo de ' + escapeHtml(monthName) : 'Bem-vindo ao Bolso em Dia') + '</h2>';
  if (!hasCategories) {
    html += '<p>Primeiro passo: cadastre suas categorias de renda e despesa, do seu jeito. ' +
      'Nada vem pronto — assim o aplicativo serve para você e para quem você quiser compartilhar.</p>' +
      '<div class="hero-actions"><button type="button" class="btn light" data-action="goto-categories">Cadastrar minhas categorias</button></div>';
  } else {
    html += '<div class="hero-balance">' + formatMoney(balance) + '</div>' +
      '<div class="stat-inline">' +
      '<div><strong>' + formatMoney(received) + '</strong><span>Entrou no mês</span></div>' +
      '<div><strong>' + formatMoney(spent) + '</strong><span>Saiu no mês</span></div>' +
      (toReceive ? '<div><strong>' + formatMoney(toReceive) + '</strong><span>A receber</span></div>' : '') +
      (toPay ? '<div><strong>' + formatMoney(toPay) + '</strong><span>A pagar</span></div>' : '') +
      '</div>' +
      '<div class="hero-actions">' +
      '<button type="button" class="btn light" data-action="new-tx" data-tipo="receita">+ Nova receita</button>' +
      '<button type="button" class="btn light" data-action="new-tx" data-tipo="despesa">− Nova despesa</button>' +
      '</div>';
  }
  html += '</section>';

  if (urgentDebts.length) {
    html += '<section class="card alert-card' + (urgentDebts.some((d) => debtStatus(d, today).level === 'overdue') ? ' overdue' : '') + '">' +
      '<h3>Dívidas precisando de atenção</h3>' +
      urgentDebts.map((d) => {
        const st = debtStatus(d, today);
        return '<p><strong>' + escapeHtml(d.nome) + '</strong> — ' + formatMoney(d.valor) +
          ' · ' + escapeHtml(st.label) + ' (' + formatDate(d.vencimento) + ')</p>';
      }).join('') +
      '<div class="form-actions"><button type="button" class="btn small" data-action="goto-debts">Ver dívidas</button></div></section>';
  }

  const overBudget = categoriesOf('despesa').filter((c) => {
    const b = budgetFor(c.id);
    return b && b.limite > 0 && spentInCategoryMonth(c.id, key) > b.limite;
  });
  if (overBudget.length) {
    html += '<section class="card alert-card overdue"><h3>Orçamento estourado neste mês</h3>' +
      overBudget.map((c) => '<p><strong>' + escapeHtml(c.nome) + '</strong>: ' +
        formatMoney(spentInCategoryMonth(c.id, key)) + ' de ' + formatMoney(budgetFor(c.id).limite) + '</p>').join('') +
      '</section>';
  }

  if (debts.length) {
    html += '<div class="section-title"><div><h2>Próximas dívidas</h2></div>' +
      '<button type="button" class="btn small secondary" data-action="goto-debts">Ver todas</button></div>' +
      '<div class="record-list">' + debts.slice(0, 3).map(debtCard).join('') + '</div>';
  }

  const recent = sortedTransactions(state.data.transactions).slice(0, 5);
  html += '<div class="section-title"><div><h2>Últimos lançamentos</h2></div>' +
    (recent.length ? '<button type="button" class="btn small secondary" data-action="goto-transactions">Ver todos</button>' : '') + '</div>';
  html += recent.length
    ? '<div class="record-list">' + recent.map(txCard).join('') + '</div>'
    : emptyState('Nenhum lançamento ainda', hasCategories
        ? 'Registre a renda mais recente que entrou, escolhendo a categoria dela.'
        : 'Depois de cadastrar as categorias, registre aqui suas receitas e despesas.');
  return html;
}

function renderTransactions() {
  const filters = [
    ['all', 'Tudo'], ['receita', 'Receitas'], ['despesa', 'Despesas'], ['pendente', 'Pendentes']
  ];
  let list = sortedTransactions(state.data.transactions);
  if (state.txFilter === 'receita' || state.txFilter === 'despesa') {
    list = list.filter((t) => t.tipo === state.txFilter);
  } else if (state.txFilter === 'pendente') {
    list = list.filter((t) => t.status === 'pendente');
  }
  const q = state.txSearch.trim().toLowerCase();
  if (q) {
    list = list.filter((t) => (t.descricao || '').toLowerCase().includes(q) ||
      categoryName(t.categoriaId).toLowerCase().includes(q));
  }
  let html = '<div class="page-title"><h2>Lançamentos</h2><p>Receitas e despesas, pagas ou pendentes.</p></div>' +
    '<div class="form-actions">' +
    '<button type="button" class="btn" data-action="new-tx" data-tipo="receita">+ Nova receita</button>' +
    '<button type="button" class="btn secondary" data-action="new-tx" data-tipo="despesa">− Nova despesa</button></div>' +
    '<div class="filter-row">' + filters.map(([key, label]) =>
      '<button type="button" class="tag' + (state.txFilter === key ? ' selected' : '') +
      '" data-action="tx-filter" data-filter="' + key + '">' + label + '</button>').join('') + '</div>' +
    '<input class="search-input" id="txSearch" type="search" placeholder="Buscar por descrição ou categoria" value="' +
    escapeHtml(state.txSearch) + '" aria-label="Buscar lançamentos">';
  html += list.length
    ? '<div class="record-list" style="margin-top:14px">' + list.map(txCard).join('') + '</div>'
    : emptyState('Nada por aqui', state.data.transactions.length
        ? 'Nenhum lançamento combina com esse filtro/busca.'
        : 'Registre sua primeira receita ou despesa.');
  return html;
}

function renderDebts() {
  const active = activeDebts();
  const closed = state.data.debts.filter((d) => d.encerrada);
  const totalMonth = active.reduce((sum, d) => sum + (Number(d.valor) || 0), 0);
  let html = '<div class="page-title"><h2>Dívidas fixas</h2>' +
    '<p>Parcela do carro, aluguel, assinaturas: cadastre uma vez, marque paga todo mês.</p></div>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="new-debt">+ Nova dívida fixa</button></div>';
  if (active.length) {
    html += '<section class="card"><h3>Compromisso mensal</h3><p class="notice">Somando as dívidas ativas: <strong>' +
      formatMoney(totalMonth) + '</strong> por ciclo de vencimento.</p></section>';
  }
  html += active.length
    ? '<div class="record-list">' + active.map(debtCard).join('') + '</div>'
    : emptyState('Nenhuma dívida fixa', 'Cadastre a parcela do carro ou outra conta que se repete.');
  if (closed.length) {
    html += '<div class="section-title"><div><h2>Encerradas</h2></div></div>' +
      '<div class="record-list">' + closed.map(debtCard).join('') + '</div>';
  }
  return html;
}

function reportRange() {
  const r = state.report;
  const today = todayISO();
  if (r.preset === 'month') return { start: today.slice(0, 8) + '01', end: today };
  if (r.preset === 'lastMonth') {
    const first = addMonthsISO(today.slice(0, 8) + '01', -1);
    const prevEnd = new Date(new Date(today.slice(0, 8) + '01T00:00:00').getTime() - 86400000);
    const local = new Date(prevEnd.getTime() - prevEnd.getTimezoneOffset() * 60000);
    return { start: first, end: local.toISOString().slice(0, 10) };
  }
  if (r.preset === 'year') return { start: today.slice(0, 5) + '01-01', end: today };
  if (r.preset === 'all') return { start: '', end: '' };
  return { start: r.start || '', end: r.end || '' };
}

function renderReports() {
  const r = state.report;
  const range = reportRange();
  const child = childCategory();
  const inRange = (t) => (!range.start || t.data >= range.start) && (!range.end || t.data <= range.end);
  const paid = state.data.transactions.filter((t) => t.status === 'pago' && inRange(t));
  const incomes = paid.filter((t) => t.tipo === 'receita');
  const expenses = paid.filter((t) => t.tipo === 'despesa');
  const childExpenses = child ? expenses.filter((t) => t.categoriaId === child.id) : [];
  const showIncome = r.type === 'all' || r.type === 'receita';
  const showExpense = r.type === 'all' || r.type === 'despesa';
  const showChild = r.type === 'filho' && child;

  const presetBtn = (key, label) => '<button type="button" class="tag' + (r.preset === key ? ' selected' : '') +
    '" data-action="report-preset" data-preset="' + key + '">' + label + '</button>';
  const typeBtn = (key, label) => '<button type="button" class="tag' + (r.type === key ? ' selected' : '') +
    '" data-action="report-type" data-type="' + key + '">' + label + '</button>';

  let html = '<div class="page-title"><h2>Relatórios</h2><p>Para onde foi o dinheiro e de onde ele veio. Só lançamentos pagos/recebidos.</p></div>' +
    '<section class="card"><h3>Período</h3><div class="filter-row">' +
    presetBtn('month', 'Este mês') + presetBtn('lastMonth', 'Mês passado') +
    presetBtn('year', 'Este ano') + presetBtn('all', 'Tudo') + presetBtn('custom', 'Personalizado') +
    '</div>' +
    (r.preset === 'custom'
      ? '<form id="reportForm" class="form-grid">' +
        fieldHtml('start', 'Data inicial', 'date', false, null, r.start) +
        fieldHtml('end', 'Data final', 'date', false, null, r.end) +
        '<div class="form-actions"><button type="submit" class="btn">Aplicar filtro</button></div></form>'
      : '') +
    '<h3>O que ver</h3><div class="filter-row">' +
    typeBtn('all', 'Tudo') + typeBtn('receita', 'Só receitas') + typeBtn('despesa', 'Só despesas') +
    (child ? typeBtn('filho', 'Só gastos com o filho') : '') +
    '</div></section>';

  const totalIn = sumTx(incomes);
  const totalOut = sumTx(expenses);
  html += '<div class="stats-grid">' +
    (showIncome ? '<div class="stat-card"><strong>' + formatMoney(totalIn) + '</strong><span>Receitas no período</span></div>' : '') +
    (showExpense ? '<div class="stat-card"><strong>' + formatMoney(totalOut) + '</strong><span>Despesas no período</span></div>' : '') +
    (showChild ? '<div class="stat-card"><strong>' + formatMoney(sumTx(childExpenses)) + '</strong><span>Gastos com o filho</span></div>' : '') +
    (r.type === 'all' ? '<div class="stat-card"><strong>' + formatMoney(totalIn - totalOut) + '</strong><span>Saldo do período</span></div>' : '') +
    '</div>';

  const byCategory = (list) => {
    const map = {};
    list.forEach((t) => { map[t.categoriaId] = (map[t.categoriaId] || 0) + (Number(t.valor) || 0); });
    return Object.keys(map).map((id) => ({ id, total: map[id] })).sort((a, b) => b.total - a.total);
  };
  const categoryBars = (title, list) => {
    const rows = byCategory(list);
    const total = sumTx(list);
    if (!rows.length) return '';
    const max = rows[0].total || 1;
    return '<section class="card"><h3>' + title + '</h3>' + rows.map((row) =>
      '<div class="month-row"><span>' + escapeHtml(categoryName(row.id)) + '</span>' +
      '<span class="month-value">' + formatMoney(row.total) +
      (total ? ' (' + Math.round(row.total / total * 100) + '%)' : '') + '</span></div>' +
      '<div class="progress"><div style="width:' + Math.max(2, Math.round(row.total / max * 100)) + '%"></div></div>'
    ).join('') + '</section>';
  };

  if (showChild) {
    // Detalhe legível: lista os lançamentos da categoria do filho
    // (remédio, alimentação, fraldas etc. vão na descrição).
    html += childExpenses.length
      ? '<div class="section-title"><div><h2>Lançamentos com o filho</h2></div></div>' +
        '<div class="record-list">' + sortedTransactions(childExpenses).map(txCard).join('') + '</div>'
      : emptyState('Nenhum gasto com o filho no período', 'Lançamentos na categoria "' + child.nome + '" aparecem aqui.');
  } else {
    if (showIncome) html += categoryBars('De onde veio o dinheiro', incomes);
    if (showExpense) html += categoryBars('Para onde foi o dinheiro', expenses);
  }

  // Evolução dos últimos 6 meses (receitas x despesas pagas).
  const today = todayISO();
  const months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const key = monthKey(addMonthsISO(today.slice(0, 8) + '01', -i));
    months.push({
      key,
      label: new Date(key + '-15T00:00:00').toLocaleDateString('pt-BR', { month: 'short' }),
      in: sumTx(txInMonth('receita', 'pago', key)),
      out: sumTx(txInMonth('despesa', 'pago', key))
    });
  }
  const maxMonth = Math.max(1, ...months.map((m) => Math.max(m.in, m.out)));
  html += '<section class="card"><h3>Últimos 6 meses</h3>' + months.map((m) =>
    '<div class="month-row"><span>' + escapeHtml(m.label) + '</span>' +
    '<span class="month-value"><span class="amount pos">+ ' + formatMoney(m.in) + '</span> · ' +
    '<span class="amount neg">− ' + formatMoney(m.out) + '</span></span></div>' +
    '<div class="progress"><div style="width:' + Math.round(m.in / maxMonth * 100) + '%"></div></div>' +
    '<div class="progress"><div class="over" style="width:' + Math.round(m.out / maxMonth * 100) + '%"></div></div>'
  ).join('') + '<p class="muted">Barra verde: entrou. Barra vermelha: saiu.</p></section>';

  if (!paid.length) {
    html += emptyState('Sem lançamentos pagos no período', 'Registre receitas e despesas para o relatório ganhar vida.');
  }
  return html;
}

function categoryListHtml(tipo) {
  const list = categoriesOf(tipo);
  if (!list.length) return emptyState('Nenhuma categoria de ' + tipo, 'Crie a primeira tocando em "Nova categoria".');
  return '<div class="record-list">' + list.map((c) => {
    const used = state.data.transactions.filter((t) => t.categoriaId === c.id).length +
      state.data.debts.filter((d) => d.categoriaId === c.id).length;
    return '<article class="record-card"><div class="record-head"><h3>' + escapeHtml(c.nome) + '</h3>' +
      '<span class="badge">' + used + (used === 1 ? ' uso' : ' usos') + '</span></div>' +
      '<div class="record-actions">' +
      '<button type="button" class="btn small secondary" data-action="edit-category" data-id="' + escapeHtml(c.id) + '">Renomear</button>' +
      '<button type="button" class="btn small danger" data-action="delete-category" data-id="' + escapeHtml(c.id) + '">Excluir</button>' +
      '</div></article>';
  }).join('') + '</div>';
}

function renderMore() {
  const key = monthKey(todayISO());
  let html = '<div class="page-title"><h2>Mais</h2><p>Categorias, orçamento, aparência, notificações, sincronização e backup.</p></div>';

  html += '<div class="section-title" id="categorias"><div><h2>Minhas categorias de renda</h2>' +
    '<p>Você cria as suas: Uber, 99, salário, serviços…</p></div>' +
    '<button type="button" class="btn small" data-action="new-category" data-tipo="receita">Nova categoria</button></div>' +
    categoryListHtml('receita');
  html += '<div class="section-title"><div><h2>Minhas categorias de despesa</h2></div>' +
    '<button type="button" class="btn small" data-action="new-category" data-tipo="despesa">Nova categoria</button></div>' +
    categoryListHtml('despesa');

  const expenseCats = categoriesOf('despesa');
  html += '<div class="section-title"><div><h2>Orçamento mensal</h2>' +
    '<p>Limite por categoria de despesa. O aplicativo avisa quando passar.</p></div></div>';
  html += expenseCats.length
    ? '<section class="card">' + expenseCats.map((c) => {
        const b = budgetFor(c.id);
        const spent = spentInCategoryMonth(c.id, key);
        const pct = b && b.limite > 0 ? Math.min(100, Math.round(spent / b.limite * 100)) : 0;
        const cls = b && spent > b.limite ? 'over' : pct >= 80 ? 'near' : '';
        return '<div class="month-row"><span><strong>' + escapeHtml(c.nome) + '</strong></span>' +
          '<span class="month-value">' + formatMoney(spent) + (b ? ' de ' + formatMoney(b.limite) : ' · sem limite') + '</span></div>' +
          (b ? '<div class="progress"><div class="' + cls + '" style="width:' + pct + '%"></div></div>' : '') +
          '<div class="form-actions"><button type="button" class="btn small ghost" data-action="edit-budget" data-id="' +
          escapeHtml(c.id) + '">' + (b ? 'Alterar limite' : 'Definir limite') + '</button></div>';
      }).join('') + '</section>'
    : emptyState('Sem categorias de despesa', 'Crie uma categoria de despesa para definir limites.');

  if (typeof window !== 'undefined' && window.AppPrefs) html += window.AppPrefs.settingsHtml();

  const cfg = state.config || {};
  html += '<div class="section-title"><div><h2>Sincronização e backup</h2>' +
    '<p>Por padrão, os dados ficam só neste telefone e o aplicativo funciona sem conta e sem internet. A nuvem no GitHub é opcional.</p></div></div>' +
    '<section class="card"><h3>Nuvem (opcional)</h3>' +
    '<p class="notice">' + (cloudEnabled()
      ? 'Nuvem ativada: os dados também são salvos no repositório privado do GitHub.'
      : 'Dados salvos só neste telefone. Nada sai do aparelho.') + '</p>' +
    '<form id="settingsForm" class="form-grid settings-form">' +
    '<div class="field"><label><input type="checkbox" name="cloudEnabled" value="1"' +
    (cfg.cloudEnabled ? ' checked' : '') + '> Salvar também na nuvem (GitHub)</label>' +
    '<div class="hint">Desligado por padrão. Ao ativar, preencha os campos abaixo. Ao desativar, volta a salvar só neste telefone, sem apagar dados.</div></div>' +
    fieldHtml('owner', 'Usuário do GitHub (owner)', 'text', true, null, cfg.owner || '', 'Dono do repositório privado de dados.') +
    fieldHtml('repo', 'Repositório privado de dados', 'text', true, null, cfg.repo || 'bolso-em-dia-dados', '') +
    fieldHtml('branch', 'Branch', 'text', false, null, cfg.branch || 'main', '') +
    fieldHtml('path', 'Arquivo de dados', 'text', false, null, cfg.path || 'dados.json', '') +
    fieldHtml('recorderName', 'Nome de quem registra neste aparelho', 'text', false, null, cfg.recorderName || '', '') +
    '<div class="field"><label for="field-token">Token fino do GitHub</label>' +
    '<input id="field-token" name="token" type="password" autocomplete="off" placeholder="' +
    (cfg.token ? 'Token já configurado — deixe vazio para manter' : 'Cole o token fino aqui') + '">' +
    '<div class="hint">Token fino com acesso somente ao repositório de dados e permissão Contents: Read and write. Nunca envie o token por mensagem.</div></div>' +
    '<div class="form-actions"><button type="submit" class="btn">Salvar configuração</button>' +
    (cfg.token ? '<button type="button" class="btn danger" data-action="remove-token">Remover token deste aparelho</button>' : '') +
    '</div></form></section>';

  html += '<section class="card"><h3>Backup em arquivo</h3>' +
    '<p class="muted">Exporte um JSON sem token para guardar fora do GitHub, ou importe um backup para substituir os dados atuais. ' +
    'Se os dados vivem só neste telefone, desinstalar o aplicativo ou limpar os dados do navegador pode apagá-los — o backup protege você.</p>' +
    '<div class="form-actions">' +
    '<button type="button" class="btn secondary" data-action="export">Exportar registros</button>' +
    '<button type="button" class="btn ghost" data-action="import">Importar backup</button>' +
    '<input id="importFile" type="file" accept="application/json,.json" hidden>' +
    '</div></section>';
  return html;
}

function navigate(view) {
  state.view = view;
  render();
  window.scrollTo({ top: 0 });
}

function render() {
  const app = el('app');
  if (!app) return;
  document.querySelectorAll('.bottom-nav button').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.view);
  });
  if (state.view === 'transactions') app.innerHTML = renderTransactions();
  else if (state.view === 'debts') app.innerHTML = renderDebts();
  else if (state.view === 'reports') app.innerHTML = renderReports();
  else if (state.view === 'more') app.innerHTML = renderMore();
  else app.innerHTML = renderHome();
  renderSyncButton();
  renderBanner();
}

/* ---------- Formulários ---------- */

function openModal(title, description, bodyHtml) {
  el('modalRoot').innerHTML =
    '<div class="modal-backdrop" data-action="backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="' + escapeHtml(title) + '">' +
    '<div class="modal-head"><div><h2>' + escapeHtml(title) + '</h2>' +
    (description ? '<p>' + escapeHtml(description) + '</p>' : '') + '</div>' +
    '<button type="button" class="close-button" data-action="close-modal" aria-label="Fechar">×</button></div>' +
    bodyHtml + '</div></div>';
  const first = el('modalRoot').querySelector('input, select, textarea, button:not(.close-button)');
  // No celular, focar automaticamente abre o teclado e desloca a folha do
  // formulário; o toque seguinte pode cair no fundo e fechar a tela.
  // Só foca sozinho onde há mouse/teclado físico.
  if (first && window.matchMedia && window.matchMedia('(pointer: fine)').matches) first.focus();
}

function closeModal() { el('modalRoot').innerHTML = ''; }

function formShell(formId, fieldsHtml, submitLabel, extraAttrs) {
  return '<form id="' + formId + '" class="form-grid" ' + (extraAttrs || '') + '>' + fieldsHtml +
    '<div class="form-actions"><button type="submit" class="btn">' + escapeHtml(submitLabel) + '</button>' +
    '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div></form>';
}

function fieldHtml(name, label, type, required, options, value, hint) {
  const id = 'field-' + name;
  let control;
  if (type === 'textarea') {
    control = '<textarea id="' + id + '" name="' + name + '"' + (required ? ' required' : '') + '>' + escapeHtml(value || '') + '</textarea>';
  } else if (type === 'select') {
    control = '<select id="' + id + '" name="' + name + '">' + (options || []).map((opt) => {
      const val = typeof opt === 'object' ? opt.value : opt;
      const lab = typeof opt === 'object' ? opt.label : opt;
      return '<option value="' + escapeHtml(val) + '"' + (String(value == null ? '' : value) === String(val) ? ' selected' : '') + '>' + escapeHtml(lab) + '</option>';
    }).join('') + '</select>';
  } else if (type === 'checkbox') {
    return '<div class="field"><label><input type="checkbox" name="' + name + '" value="1"' +
      (value ? ' checked' : '') + '> ' + escapeHtml(label) + '</label>' +
      (hint ? '<div class="hint">' + escapeHtml(hint) + '</div>' : '') + '</div>';
  } else {
    const step = type === 'number' ? ' step="0.01" min="0" inputmode="decimal"' : '';
    control = '<input id="' + id + '" name="' + name + '" type="' + type + '"' + step +
      ' value="' + escapeHtml(value == null ? '' : value) + '"' + (required ? ' required' : '') + '>';
  }
  return '<div class="field"><label for="' + id + '">' + escapeHtml(label) + '</label>' + control +
    (hint ? '<div class="hint">' + escapeHtml(hint) + '</div>' : '') + '</div>';
}

function categoryOptions(tipo, selectedId, allowNone) {
  const opts = categoriesOf(tipo).map((c) => ({ value: c.id, label: c.nome }));
  if (allowNone) opts.unshift({ value: '', label: 'Sem categoria' });
  return opts;
}

function openCategoryForm(tipo, category) {
  const c = category || {};
  const suggestions = category ? '' :
    '<div class="tag-group"><strong>Sugestões de um toque</strong><div class="tag-list">' +
    CATEGORY_SUGGESTIONS[tipo].map((name) =>
      '<button type="button" class="tag" data-action="suggest-category" data-name="' + escapeHtml(name) + '">' +
      escapeHtml(name) + '</button>').join('') + '</div>' +
    '<div class="hint">Toque numa sugestão ou escreva o nome que quiser. Nada é criado sem você salvar.</div></div>';
  openModal(category ? 'Renomear categoria' : 'Nova categoria de ' + (tipo === 'receita' ? 'renda' : 'despesa'),
    category ? 'Os lançamentos dessa categoria acompanham o novo nome.' : '',
    formShell('categoryForm',
      fieldHtml('nome', 'Nome da categoria', 'text', true, null, c.nome || '',
        tipo === 'receita' ? 'Ex.: Uber, 99, Salário CLT, Serviços de TI.' : 'Ex.: Filho, Carro, Mercado, Casa e contas.') +
      suggestions,
      'Salvar categoria',
      'data-id="' + escapeHtml(c.id || '') + '" data-tipo="' + escapeHtml(tipo) + '"'));
}

function openTxForm(tipo, tx) {
  const t = tx || {};
  const cats = categoriesOf(tipo);
  if (!cats.length && !tx) {
    openModal('Primeiro, uma categoria', '',
      '<p>Você ainda não tem categoria de ' + (tipo === 'receita' ? 'renda' : 'despesa') +
      '. Crie a primeira do seu jeito — depois o lançamento fica fácil.</p>' +
      '<div class="form-actions"><button type="button" class="btn" data-action="new-category" data-tipo="' + tipo +
      '">Criar categoria de ' + (tipo === 'receita' ? 'renda' : 'despesa') + '</button>' +
      '<button type="button" class="btn ghost" data-action="close-modal">Agora não</button></div>');
    return;
  }
  openModal(tx ? 'Editar lançamento' : (tipo === 'receita' ? 'Nova receita' : 'Nova despesa'), '',
    formShell('txForm',
      fieldHtml('descricao', 'Descrição', 'text', true, null, t.descricao || '',
        tipo === 'despesa' ? 'Ex.: fraldas, remédio, combustível, mercado da semana.' : 'Ex.: corridas da semana, salário do mês.') +
      fieldHtml('valor', 'Valor (R$)', 'number', true, null, t.valor == null ? '' : t.valor) +
      fieldHtml('categoriaId', 'Categoria', 'select', true, categoryOptions(tipo, t.categoriaId), t.categoriaId || (cats[0] && cats[0].id) || '') +
      fieldHtml('novaCategoria', '…ou crie uma categoria nova', 'text', false, null, '',
        'Se preencher, a categoria é criada e usada neste lançamento.') +
      fieldHtml('data', 'Data', 'date', true, null, t.data || todayISO()) +
      fieldHtml('formaPagamento', 'Forma de pagamento', 'select', false, PAYMENT_METHODS, t.formaPagamento || 'Pix') +
      fieldHtml('status', 'Situação', 'select', true, [
        { value: 'pago', label: tipo === 'receita' ? 'Já recebi' : 'Já paguei' },
        { value: 'pendente', label: tipo === 'receita' ? 'Vou receber (pendente)' : 'Vou pagar (pendente)' }
      ], t.status || 'pago') +
      fieldHtml('observacoes', 'Observações', 'textarea', false, null, t.observacoes || ''),
      'Salvar lançamento',
      'data-id="' + escapeHtml(t.id || '') + '" data-tipo="' + escapeHtml(tipo) + '"'));
}

function openDebtForm(debt) {
  const d = debt || {};
  openModal(debt ? 'Editar dívida fixa' : 'Nova dívida fixa',
    'Ex.: parcela do carro, aluguel, plano de saúde.',
    formShell('debtForm',
      fieldHtml('nome', 'Nome da dívida', 'text', true, null, d.nome || '', 'Ex.: Parcela do carro.') +
      fieldHtml('valor', 'Valor (R$)', 'number', true, null, d.valor == null ? '' : d.valor) +
      fieldHtml('vencimento', 'Próximo vencimento', 'date', true, null, d.vencimento || todayISO()) +
      fieldHtml('recorrente', 'Repete todo mês', 'checkbox', false, null, debt ? d.recorrente : true,
        'Ao marcar paga, o vencimento avança um mês sozinho.') +
      fieldHtml('totalParcelas', 'Total de parcelas (opcional)', 'number', false, null,
        d.totalParcelas == null ? '' : d.totalParcelas,
        'Ex.: 48. Deixe vazio se a dívida não tem número de parcelas.') +
      fieldHtml('parcelasPagas', 'Parcelas já pagas', 'number', false, null,
        d.parcelasPagas == null ? '' : d.parcelasPagas,
        'Quantas parcelas você já pagou. O aplicativo mostra quantas faltam.') +
      fieldHtml('categoriaId', 'Categoria da despesa', 'select', false,
        categoryOptions('despesa', d.categoriaId, true), d.categoriaId || '') +
      fieldHtml('lancarDespesa', 'Ao marcar paga, lançar como despesa', 'checkbox', false, null,
        debt ? d.lancarDespesa : true,
        'Precisa de uma categoria escolhida acima para entrar nos relatórios.') +
      fieldHtml('formaPagamento', 'Forma de pagamento', 'select', false, PAYMENT_METHODS, d.formaPagamento || 'Boleto') +
      fieldHtml('observacoes', 'Observações', 'textarea', false, null, d.observacoes || ''),
      'Salvar dívida',
      'data-id="' + escapeHtml(d.id || '') + '"'));
}

function openBudgetForm(category) {
  const b = budgetFor(category.id);
  openModal('Limite mensal — ' + category.nome,
    'Quanto você quer gastar no máximo por mês nessa categoria. Deixe vazio ou zero para tirar o limite.',
    formShell('budgetForm',
      fieldHtml('limite', 'Limite mensal (R$)', 'number', false, null, b ? b.limite : ''),
      'Salvar limite', 'data-id="' + escapeHtml(category.id) + '"'));
}

function confirmDelete(title, text, action, id) {
  openModal(title, text,
    '<div class="form-actions"><button type="button" class="btn danger" data-action="' + action + '" data-id="' + escapeHtml(id) + '">Excluir</button>' +
    '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div>');
}

function upsert(collection, id, values) {
  const now = new Date().toISOString();
  if (id) {
    const item = state.data[collection].find((x) => x.id === id);
    if (item) { Object.assign(item, values, { updatedAt: now }); return item; }
  }
  const item = { id: makeId(), createdAt: now, updatedAt: now, ...values };
  if (state.config && state.config.recorderName) item.createdBy = state.config.recorderName;
  state.data[collection].push(item);
  return item;
}

/* ---------- Ações ---------- */

function payDebt(debt) {
  const today = todayISO();
  const inst = debtInstallments(debt);
  const payment = { vencimento: debt.vencimento, pagoEm: today, valor: debt.valor, transacaoId: null,
    parcela: inst ? inst.pagas + 1 : null };
  if (debt.lancarDespesa && debt.categoriaId) {
    const tx = upsert('transactions', null, {
      tipo: 'despesa', categoriaId: debt.categoriaId, descricao: debt.nome,
      valor: debt.valor, data: today, formaPagamento: debt.formaPagamento || '',
      status: 'pago', observacoes: 'Dívida fixa paga (vencimento ' + formatDate(debt.vencimento) + ').'
    });
    payment.transacaoId = tx.id;
  }
  debt.pagamentos.push(payment);
  if (inst) debt.parcelasPagas = Math.min(inst.total, inst.pagas + 1);
  if (inst && debt.parcelasPagas >= inst.total) {
    debt.encerrada = true;
    showToast(debt.nome + ': última parcela paga e dívida encerrada.');
  } else if (debt.recorrente || inst) {
    debt.vencimento = addMonthsISO(debt.vencimento || today, 1);
    showToast(debt.nome + ' paga.' + (inst
      ? ' Faltam ' + (inst.total - debt.parcelasPagas) + ' de ' + inst.total + ' parcelas.'
      : '') + ' Próximo vencimento: ' + formatDate(debt.vencimento) + '.');
  } else {
    debt.encerrada = true;
    showToast(debt.nome + ' paga e encerrada.');
  }
  debt.updatedAt = new Date().toISOString();
  markChanged();
}

function undoDebtPayment(debt) {
  const payment = debt.pagamentos.pop();
  if (!payment) return;
  if (payment.transacaoId) {
    state.data.transactions = state.data.transactions.filter((t) => t.id !== payment.transacaoId);
  }
  debt.encerrada = false;
  if (debtInstallments(debt)) {
    debt.parcelasPagas = Math.max(0, (Math.floor(toNumber(debt.parcelasPagas) || 0)) - 1);
  }
  debt.vencimento = payment.vencimento || debt.vencimento;
  debt.updatedAt = new Date().toISOString();
  showToast('Pagamento desfeito. ' + debt.nome + ' voltou a ficar pendente.');
  markChanged();
}

function handleAction(action, target) {
  const id = target.dataset.id;
  if (typeof window !== 'undefined' && window.AppPrefs && window.AppPrefs.handleAction(action, target)) return;
  switch (action) {
    case 'backdrop':
    case 'close-modal': closeModal(); break;
    case 'conflict-server': resolveConflictUseServer(); break;
    case 'conflict-local': resolveConflictKeepLocal(); break;
    case 'retry-sync':
      if (state.pending) saveRemote(false); else loadRemote({ force: true });
      break;
    case 'goto-categories':
      navigate('more');
      setTimeout(() => { const s = el('categorias'); if (s) s.scrollIntoView({ behavior: 'smooth' }); }, 50);
      break;
    case 'goto-debts': navigate('debts'); break;
    case 'goto-transactions': navigate('transactions'); break;
    case 'new-category': openCategoryForm(target.dataset.tipo || 'receita'); break;
    case 'edit-category': {
      const c = categoryById(id);
      if (c) openCategoryForm(c.tipo, c);
      break;
    }
    case 'suggest-category': {
      const input = el('field-nome');
      if (input) input.value = target.dataset.name || '';
      break;
    }
    case 'delete-category': {
      const c = categoryById(id);
      if (!c) break;
      const used = state.data.transactions.filter((t) => t.categoriaId === id).length +
        state.data.debts.filter((d) => d.categoriaId === id).length;
      if (used) {
        showToast('Essa categoria está em uso em ' + used + ' registro(s). Renomeie ou exclua os registros antes.');
      } else {
        confirmDelete('Excluir categoria?', '"' + c.nome + '" será apagada.', 'confirm-delete-category', id);
      }
      break;
    }
    case 'confirm-delete-category':
      state.data.categories = state.data.categories.filter((c) => c.id !== id);
      state.data.budgets = state.data.budgets.filter((b) => b.categoriaId !== id);
      closeModal(); markChanged(); showToast('Categoria excluída.');
      break;
    case 'new-tx': openTxForm(target.dataset.tipo || 'despesa'); break;
    case 'edit-tx': {
      const t = state.data.transactions.find((x) => x.id === id);
      if (t) openTxForm(t.tipo, t);
      break;
    }
    case 'tx-settle': {
      const t = state.data.transactions.find((x) => x.id === id);
      if (t) {
        t.status = 'pago'; t.data = todayISO(); t.updatedAt = new Date().toISOString();
        markChanged();
        showToast(t.tipo === 'receita' ? 'Receita marcada como recebida.' : 'Despesa marcada como paga.');
      }
      break;
    }
    case 'delete-tx': {
      const t = state.data.transactions.find((x) => x.id === id);
      if (t) confirmDelete('Excluir lançamento?', '"' + (t.descricao || categoryName(t.categoriaId)) + '" (' + formatMoney(t.valor) + ') será apagado.', 'confirm-delete-tx', id);
      break;
    }
    case 'confirm-delete-tx':
      state.data.transactions = state.data.transactions.filter((t) => t.id !== id);
      closeModal(); markChanged(); showToast('Lançamento excluído.');
      break;
    case 'tx-filter': state.txFilter = target.dataset.filter || 'all'; render(); break;
    case 'new-debt': openDebtForm(null); break;
    case 'edit-debt': {
      const d = state.data.debts.find((x) => x.id === id);
      if (d) openDebtForm(d);
      break;
    }
    case 'debt-pay': {
      const d = state.data.debts.find((x) => x.id === id);
      if (d) payDebt(d);
      break;
    }
    case 'debt-undo': {
      const d = state.data.debts.find((x) => x.id === id);
      if (d) undoDebtPayment(d);
      break;
    }
    case 'delete-debt': {
      const d = state.data.debts.find((x) => x.id === id);
      if (d) confirmDelete('Excluir dívida?', '"' + d.nome + '" e seu histórico de pagamentos serão apagados. Lançamentos já criados continuam.', 'confirm-delete-debt', id);
      break;
    }
    case 'confirm-delete-debt':
      state.data.debts = state.data.debts.filter((d) => d.id !== id);
      closeModal(); markChanged(); showToast('Dívida excluída.');
      break;
    case 'edit-budget': {
      const c = categoryById(id);
      if (c) openBudgetForm(c);
      break;
    }
    case 'report-preset': state.report.preset = target.dataset.preset || 'month'; render(); break;
    case 'report-type': state.report.type = target.dataset.type || 'all'; render(); break;
    case 'export': exportBackup(); break;
    case 'import': { const input = el('importFile'); if (input) input.click(); break; }
    case 'remove-token':
      if (state.config) {
        state.config.token = ''; state.config.cloudEnabled = false;
        storageSet(CONFIG_KEY, state.config);
      }
      state.pending = null; savePending();
      setSync('local', 'Só neste telefone'); render();
      showToast('Token removido deste aparelho. Dados continuam aqui.');
      break;
    default: break;
  }
}

function exportBackup() {
  const data = normalizeData(clone(state.data));
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'bolso-em-dia-backup-' + todayISO() + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Backup exportado (sem token).');
}

function handleSubmit(event) {
  const form = event.target;
  if (!form || !form.id) return;
  event.preventDefault();
  const values = {};
  new FormData(form).forEach((value, key) => { values[key] = String(value).trim(); });

  if (form.id === 'categoryForm') {
    const tipo = form.dataset.tipo || 'receita';
    const nome = values.nome || '';
    if (!nome) { showToast('Escreva o nome da categoria.'); return; }
    const duplicate = state.data.categories.some((c) =>
      c.tipo === tipo && c.id !== form.dataset.id &&
      c.nome.trim().toLowerCase() === nome.toLowerCase());
    if (duplicate) { showToast('Já existe uma categoria de ' + tipo + ' com esse nome.'); return; }
    upsert('categories', form.dataset.id || null, { tipo, nome });
    closeModal(); markChanged();
    showToast(form.dataset.id ? 'Categoria renomeada.' : 'Categoria "' + nome + '" criada.');
  } else if (form.id === 'txForm') {
    const tipo = form.dataset.tipo || 'despesa';
    const valor = Math.abs(toNumber(values.valor) || 0);
    if (!valor) { showToast('Informe um valor maior que zero.'); return; }
    let categoriaId = values.categoriaId || '';
    if (values.novaCategoria) {
      const existing = state.data.categories.find((c) => c.tipo === tipo &&
        c.nome.trim().toLowerCase() === values.novaCategoria.toLowerCase());
      categoriaId = existing ? existing.id
        : upsert('categories', null, { tipo, nome: values.novaCategoria }).id;
    }
    if (!categoriaId) { showToast('Escolha ou crie uma categoria.'); return; }
    upsert('transactions', form.dataset.id || null, {
      tipo, categoriaId, descricao: values.descricao || '', valor,
      data: values.data || todayISO(), formaPagamento: values.formaPagamento || '',
      status: values.status === 'pendente' ? 'pendente' : 'pago',
      observacoes: values.observacoes || ''
    });
    closeModal(); markChanged();
    showToast(tipo === 'receita' ? 'Receita salva.' : 'Despesa salva.');
  } else if (form.id === 'debtForm') {
    const valor = Math.abs(toNumber(values.valor) || 0);
    if (!valor) { showToast('Informe um valor maior que zero.'); return; }
    const existing = form.dataset.id
      ? state.data.debts.find((d) => d.id === form.dataset.id) : null;
    const totalParc = Math.floor(toNumber(values.totalParcelas) || 0);
    const totalParcelas = totalParc > 0 ? totalParc : null;
    let parcelasPagas = Math.max(0, Math.floor(toNumber(values.parcelasPagas) || 0));
    if (totalParcelas && parcelasPagas > totalParcelas) {
      showToast('Parcelas já pagas não pode ser maior que o total de parcelas.'); return;
    }
    if (!totalParcelas) parcelasPagas = 0;
    upsert('debts', form.dataset.id || null, {
      nome: values.nome || '', valor, vencimento: values.vencimento || todayISO(),
      recorrente: Boolean(form.querySelector('input[name="recorrente"]') &&
        form.querySelector('input[name="recorrente"]').checked),
      categoriaId: values.categoriaId || '',
      lancarDespesa: Boolean(form.querySelector('input[name="lancarDespesa"]') &&
        form.querySelector('input[name="lancarDespesa"]').checked),
      formaPagamento: values.formaPagamento || '',
      observacoes: values.observacoes || '',
      totalParcelas, parcelasPagas,
      encerrada: totalParcelas ? parcelasPagas >= totalParcelas
        : (existing ? existing.encerrada : false),
      pagamentos: existing ? existing.pagamentos : []
    });
    closeModal(); markChanged(); showToast('Dívida fixa salva.');
  } else if (form.id === 'budgetForm') {
    const limite = Math.abs(toNumber(values.limite) || 0);
    const categoriaId = form.dataset.id;
    const existing = budgetFor(categoriaId);
    if (!limite) {
      state.data.budgets = state.data.budgets.filter((b) => b.categoriaId !== categoriaId);
      showToast('Limite removido.');
    } else {
      upsert('budgets', existing ? existing.id : null, { categoriaId, limite });
      showToast('Limite mensal salvo.');
    }
    closeModal(); markChanged();
  } else if (form.id === 'reportForm') {
    state.report.start = values.start || '';
    state.report.end = values.end || '';
    state.report.preset = 'custom';
    render();
  } else if (form.id === 'settingsForm') {
    const previous = state.config || {};
    const enableCloud = Boolean(form.querySelector('input[name="cloudEnabled"]') &&
      form.querySelector('input[name="cloudEnabled"]').checked);
    state.config = {
      owner: values.owner || previous.owner || '',
      repo: values.repo || previous.repo || 'bolso-em-dia-dados',
      branch: values.branch || 'main',
      path: values.path || 'dados.json',
      recorderName: values.recorderName || '',
      token: values.token || previous.token || '',
      cloudEnabled: enableCloud
    };
    storageSet(CONFIG_KEY, state.config);
    if (!enableCloud) {
      state.pending = null; savePending(); saveCache();
      setSync('local', 'Só neste telefone');
      render();
      showToast('Dados salvos só neste telefone.');
    } else if (!state.config.owner || !state.config.repo || !state.config.token) {
      showToast('Para ativar a nuvem, preencha usuário, repositório e token.');
      render();
    } else {
      const localEmpty = !state.data.categories.length && !state.data.transactions.length &&
        !state.data.debts.length && !state.data.budgets.length;
      if (localEmpty && !state.sha) {
        loadRemote({ force: true }).then(() => render());
      } else {
        state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
        savePending();
        saveRemote(false).then(() => render());
      }
      showToast('Nuvem ativada. Sincronizando com o GitHub…');
    }
  }
}

function handleImportFile(file) {
  if (!file) return;
  file.text().then((text) => {
    const imported = normalizeData(JSON.parse(text));
    openModal('Importar backup?', 'Os dados atuais serão substituídos pelos do arquivo: ' +
      imported.categories.length + ' categoria(s), ' + imported.transactions.length +
      ' lançamento(s), ' + imported.debts.length + ' dívida(s) e ' + imported.budgets.length + ' limite(s).',
      '<div class="form-actions"><button type="button" class="btn" id="confirmImport">Importar e substituir</button>' +
      '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div>');
    el('confirmImport').addEventListener('click', () => {
      state.data = imported;
      closeModal(); markChanged(); showToast('Backup importado.');
    });
  }).catch(() => showToast('Não consegui ler esse arquivo. Confira se é um backup JSON do Bolso em Dia.'));
}

function init() {
  loadLocalState();
  render();
  document.querySelectorAll('.bottom-nav button').forEach((button) => {
    button.addEventListener('click', () => navigate(button.dataset.view));
  });
  el('syncButton').addEventListener('click', () => {
    if (cloudEnabled()) {
      if (state.pending) saveRemote(false); else loadRemote({ force: true });
    } else {
      navigate('more');
    }
  });
  // O fundo do formulário só fecha quando o toque começa e termina nele.
  // Se o toque começou num campo e o teclado deslocou a tela, o clique final
  // pode cair no fundo — isso não pode fechar o formulário.
  let pointerDownOnBackdrop = false;
  document.addEventListener('pointerdown', (event) => {
    pointerDownOnBackdrop = !!(event.target.classList &&
      event.target.classList.contains('modal-backdrop'));
  });
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (target.dataset.action === 'backdrop' &&
        (event.target !== target || !pointerDownOnBackdrop)) return;
    handleAction(target.dataset.action, target);
  });
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('input', (event) => {
    if (event.target && event.target.id === 'txSearch') {
      state.txSearch = event.target.value;
      const pos = event.target.selectionStart;
      render();
      const input = el('txSearch');
      if (input) { input.focus(); try { input.setSelectionRange(pos, pos); } catch (_) { /* ok */ } }
    }
  });
  document.addEventListener('change', (event) => {
    if (event.target && event.target.id === 'importFile') {
      handleImportFile(event.target.files && event.target.files[0]);
      event.target.value = '';
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });
  window.addEventListener('online', () => {
    if (cloudEnabled() && state.pending) saveRemote(false);
    checkNotifications();
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline opcional */ });
  }
  if (window.AppPrefs) {
    window.AppPrefs.init({
      getAlerts: () => bolsoAlerts(),
      onChange: () => render(),
      toast: showToast
    });
  }
  if (cloudEnabled()) {
    if (state.pending) saveRemote(false);
    else loadRemote({ silent: true });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeData, emptyData, encodeBase64Utf8, decodeBase64Utf8, escapeHtml,
    isConflictStatus, debtStatus, debtInstallments, bolsoAlerts, addMonthsISO, toNumber, state
  };
}

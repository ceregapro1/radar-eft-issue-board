import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const STATUS = {
  new: 'Новый', under_review: 'На рассмотрении', approved: 'Одобрено',
  rejected: 'Отклонено', in_progress: 'В работе', fixed: 'Исправлено', not_fixed: 'Не исправлено'
};
const KIND = { bug: 'Баг / ошибка', feature: 'Предложение' };
const PRIORITY = { low: 'Низкий', normal: 'Обычный', high: 'Высокий', critical: 'Критичный' };
const STATUS_ICON = { new: '○', under_review: '◷', approved: '✓', rejected: '×', in_progress: '↗', fixed: '✓', not_fixed: '×' };
let supabase = null;
const state = { session: null, user: null, profile: null, reports: [], currentReport: null, editingId: null, busy: false, existingAttachments: [], selectedImages: [] };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function fmtDate(value, withTime = true) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', withTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' }).format(date);
}
function initials(name) {
  const bits = String(name || 'U').trim().split(/[\s@._-]+/).filter(Boolean);
  return (bits.length > 1 ? bits[0][0] + bits[1][0] : bits[0].slice(0, 2)).toUpperCase();
}
function isOwner() { return state.profile?.role === 'owner'; }
function canEdit(report) { return isOwner() || (report?.created_by === state.user?.id && report.status === 'new'); }
function show(el, visible = true) { el?.classList.toggle('hidden', !visible); }
function openModal(id) { show(document.getElementById(id)); document.body.style.overflow = 'hidden'; }
function closeModal(id) {
  show(document.getElementById(id), false);
  if ($$('.modal-backdrop:not(.hidden)').length === 0) document.body.style.overflow = '';
}
function showToast(message, error = false) {
  const toast = $('#toast');
  $('#toastText').textContent = message;
  $('#toastIcon').textContent = error ? '!' : '✓';
  toast.classList.toggle('error', error);
  show(toast);
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => show(toast, false), 3500);
}
function setBusy(button, busy, label) {
  if (!button) return;
  button.disabled = busy;
  if (label) button.dataset.originalLabel ??= button.innerHTML;
  button.innerHTML = busy ? 'Сохраняем…' : (button.dataset.originalLabel || label || button.innerHTML);
}
function statusBadge(status) {
  return `<span class="status-badge status-${esc(status)}">${esc(STATUS[status] || status)}</span>`;
}
function kindBadge(kind) {
  return `<span class="type-badge ${kind === 'feature' ? 'feature' : 'bug'}">${kind === 'feature' ? '✦' : '⚑'} ${esc(KIND[kind] || kind)}</span>`;
}
function priorityBadge(priority) {
  const urgent = ['high', 'critical'].includes(priority);
  return `<span class="priority-badge ${urgent ? 'priority-' + esc(priority) : ''}">${priority === 'critical' ? '‼ ' : priority === 'high' ? '↑ ' : ''}${esc(PRIORITY[priority] || priority)}</span>`;
}
function reportIndex(id) { return state.reports.find((report) => report.id === id); }

function setLoginMessage(message = '', type = 'error') {
  const error = $('#loginError');
  error.textContent = message;
  show(error, Boolean(message));
  error.classList.toggle('form-error', type === 'error');
}
function showLogin() {
  show($('#loginView'));
  show($('#appView'), false);
  show($('#userChip'), false);
  show($('#accessDenied'), false);
  show($('#loginForm'));
  setLoginMessage('');
}
async function handleSession(session) {
  state.session = session;
  state.user = session?.user ?? null;
  state.profile = null;
  if (!session) {
    showLogin();
    return;
  }
  show($('#loginView'), false);
  show($('#setupNotice'), false);
  const { data: profile, error } = await supabase
    .from('app_users').select('user_id, role, display_name').eq('user_id', session.user.id).maybeSingle();
  if (error || !profile) {
    show($('#loginView'));
    show($('#loginForm'), false);
    show($('#accessDenied'));
    show($('#appView'), false);
    show($('#userChip'), false);
    return;
  }
  state.profile = profile;
  $('#userName').textContent = profile.display_name || session.user.email || 'Пользователь';
  $('#userInitial').textContent = initials(profile.display_name || session.user.email);
  show($('#userChip'));
  show($('#loginView'), false);
  show($('#appView'));
  show($('#loadingState'));
  await loadReports();
}

async function login(event) {
  event.preventDefault();
  if (!supabase) return;
  const button = $('#loginBtn');
  const email = $('#loginEmail').value.trim();
  const password = $('#loginPassword').value;
  setLoginMessage('');
  button.disabled = true;
  button.innerHTML = 'Входим…';
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  button.disabled = false;
  button.innerHTML = 'Войти <span>→</span>';
  if (error) setLoginMessage('Не удалось войти: проверь почту и пароль.');
}

async function loadReports() {
  show($('#loadError'), false);
  show($('#loadingState'));
  show($('#emptyState'), false);
  $('#reportsList').innerHTML = '';
  const button = $('#refreshBtn');
  button?.classList.add('spinning');
  const { data, error } = await supabase
    .from('reports')
    .select('*, author:app_users!reports_created_by_fkey(display_name, role)')
    .order('updated_at', { ascending: false });
  button?.classList.remove('spinning');
  show($('#loadingState'), false);
  if (error) {
    const message = 'Не удалось загрузить список. Проверь настройки SQL и политики доступа Supabase. ' + error.message;
    $('#loadError').textContent = message;
    show($('#loadError'));
    state.reports = [];
    renderStats();
    return;
  }
  state.reports = data || [];
  renderStats();
  renderList();
}

function renderStats() {
  const reports = state.reports;
  $('#statTotal').textContent = reports.length;
  $('#statPending').textContent = reports.filter((r) => ['new', 'under_review'].includes(r.status)).length;
  $('#statWorking').textContent = reports.filter((r) => ['approved', 'in_progress'].includes(r.status)).length;
  $('#statFixed').textContent = reports.filter((r) => r.status === 'fixed').length;
}

function renderList() {
  const query = $('#searchInput').value.trim().toLocaleLowerCase('ru');
  const kind = $('#typeFilter').value;
  const status = $('#statusFilter').value;
  const filtered = state.reports.filter((r) => {
    const searchText = [r.title, r.description, r.author?.display_name, r.game_version].join(' ').toLocaleLowerCase('ru');
    return (!query || searchText.includes(query)) && (kind === 'all' || r.kind === kind) && (status === 'all' || r.status === status);
  });
  $('#visibleCount').textContent = filtered.length;
  const list = $('#reportsList');
  list.innerHTML = filtered.map((r) => {
    const idShort = r.id.slice(0, 8).toUpperCase();
    const authorName = r.author?.display_name || 'Участник';
    const snippet = (r.description || '').trim();
    return `<article class="report-row" data-report-id="${esc(r.id)}" tabindex="0" role="button" aria-label="Открыть отчёт ${esc(r.title)}">
      <div class="report-main"><div class="report-badges">${kindBadge(r.kind)}${statusBadge(r.status)}${priorityBadge(r.priority)}</div>
        <h3 class="report-title">${esc(r.title)}</h3><p class="report-excerpt">${esc(snippet)}</p>
        <div class="report-meta"><span><b class="meta-symbol">♙</b>${esc(authorName)}</span><span><b class="meta-symbol">◷</b>${esc(fmtDate(r.created_at))}</span>${r.game_version ? `<span><b class="meta-symbol">⌘</b>${esc(r.game_version)}</span>` : ''}</div>
      </div><div class="report-side"><span class="report-id">#${esc(idShort)}</span><span class="report-arrow">→</span></div>
    </article>`;
  }).join('');
  show($('#emptyState'), filtered.length === 0 && state.reports.length === 0);
  if (filtered.length === 0 && state.reports.length > 0) {
    list.innerHTML = '<div class="state-panel"><b>Ничего не найдено</b><small>Измени поиск или фильтры.</small></div>';
  }
  if (state.reports.length === 0) show($('#emptyState'));
}

function setFormValue(id, value) { $('#' + id).value = value ?? ''; }
function openCreate() {
  state.editingId = null;
  $('#reportForm').reset();
  state.existingAttachments = []; state.selectedImages = []; renderSelectedImages();
  $('#reportModalTitle').textContent = 'Создать отчёт';
  $('#saveReportBtn').innerHTML = 'Отправить отчёт <span>→</span>';
  show($('#editStatusFields'), false);
  show($('#reportFormError'), false);
  updateKindFields();
  openModal('reportModal');
}
function openEdit(report) {
  if (!canEdit(report)) return;
  state.editingId = report.id;
  $('#reportModalTitle').textContent = 'Редактировать отчёт';
  $('#saveReportBtn').innerHTML = 'Сохранить изменения <span>→</span>';
  setFormValue('reportKind', report.kind);
  setFormValue('reportPriority', report.priority || 'normal');
  setFormValue('reportTitle', report.title);
  setFormValue('reportVersion', report.game_version);
  setFormValue('reportDescription', report.description);
  setFormValue('reportSteps', report.steps_to_reproduce);
  setFormValue('reportExpected', report.expected_result);
  setFormValue('reportActual', report.actual_result);
  state.existingAttachments = Array.isArray(report.attachments) ? [...report.attachments] : []; state.selectedImages = []; $('#reportImages').value = ''; renderSelectedImages();
  show($('#editStatusFields'), isOwner());
  if (isOwner()) setFormValue('reportEditStatus', report.status);
  show($('#reportFormError'), false);
  updateKindFields();
  closeModal('detailModal');
  openModal('reportModal');
}
function updateKindFields() {
  const showBugFields = $('#reportKind').value === 'bug';
  show($('#bugExtraFields'), showBugFields);
}

function renderSelectedImages() {
  const box = $('#imageSelection');
  if (!box) return;
  const existing = state.existingAttachments.map((path, i) => `<span class="image-file">Прикреплено ${i + 1}<button type="button" data-remove-existing="${i}" aria-label="Убрать изображение">×</button></span>`).join('');
  const selected = state.selectedImages.map((file, i) => `<span class="image-file">${esc(file.name)}<button type="button" data-remove-selected="${i}" aria-label="Убрать файл">×</button></span>`).join('');
  box.innerHTML = existing + selected;
}

async function uploadSelectedImages(reportId) {
  if (!state.selectedImages.length) return [...state.existingAttachments];
  const paths = [...state.existingAttachments];
  for (const file of state.selectedImages) {
    const ext = (file.name.split('.').pop() || 'img').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'img';
    const path = `${reportId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await supabase.storage.from('report-attachments').upload(path, file, { contentType: file.type, upsert: false });
    if (error) throw new Error(`Не удалось загрузить ${file.name}: ${error.message}`);
    paths.push(path);
  }
  return paths;
}

async function saveReport(event) {
  event.preventDefault();
  const button = $('#saveReportBtn');
  const errorNode = $('#reportFormError');
  show(errorNode, false);
  const title = $('#reportTitle').value.trim();
  const description = $('#reportDescription').value.trim();
  if (!title || !description) {
    errorNode.textContent = 'Заполни название и описание.';
    show(errorNode);
    return;
  }
  if (state.selectedImages.length + state.existingAttachments.length > 8) {
    errorNode.textContent = 'Можно прикрепить не более 8 изображений к одному отчёту.';
    show(errorNode); return;
  }
  const payload = {
    kind: $('#reportKind').value,
    title,
    priority: $('#reportPriority').value,
    game_version: $('#reportVersion').value.trim() || null,
    description,
    steps_to_reproduce: $('#reportSteps').value.trim() || null,
    expected_result: $('#reportExpected').value.trim() || null,
    actual_result: $('#reportActual').value.trim() || null,
  };
  if (!state.editingId) {
    payload.created_by = state.user.id;
    payload.status_note = null;
  } else if (isOwner()) {
    payload.status = $('#reportEditStatus').value;
  }
  button.disabled = true;
  button.textContent = 'Сохраняем…';
  try {
    let reportId = state.editingId;
    if (state.editingId) {
      const { error } = await supabase.from('reports').update(payload).eq('id', state.editingId);
      if (error) throw error;
    } else {
      const { data, error } = await supabase.from('reports').insert(payload).select('id').single();
      if (error) throw error;
      reportId = data.id;
    }
    const paths = await uploadSelectedImages(reportId);
    if (paths.length || state.selectedImages.length) {
      const { error } = await supabase.from('reports').update({ attachments: paths }).eq('id', reportId);
      if (error) throw error;
    }
    closeModal('reportModal');
    await loadReports();
    showToast(state.editingId ? 'Изменения сохранены' : 'Отчёт добавлен на общую доску');
    state.editingId = null; state.existingAttachments = []; state.selectedImages = [];
  } catch (error) {
    errorNode.textContent = 'Не удалось сохранить: ' + (error.message || 'неизвестная ошибка');
    show(errorNode);
  } finally {
    button.disabled = false;
    button.innerHTML = state.editingId ? 'Сохранить изменения <span>→</span>' : 'Отправить отчёт <span>→</span>';
  }
}

async function openDetail(id) {
  const report = reportIndex(id);
  if (!report) return;
  state.currentReport = report;
  $('#detailTitle').textContent = report.title;
  $('#detailSubtitle').textContent = `#${report.id.slice(0, 8).toUpperCase()} · создан ${fmtDate(report.created_at)}`;
  $('#detailBadges').innerHTML = `${kindBadge(report.kind)}${statusBadge(report.status)}${priorityBadge(report.priority)}`;
  $('#detailMeta').innerHTML = [
    ['Автор', report.author?.display_name || 'Участник'],
    ['Дата создания', fmtDate(report.created_at)],
    ['Последнее изменение', fmtDate(report.updated_at)],
    ['Версия', report.game_version || 'Не указана'],
    ['Решение', report.reviewed_at ? fmtDate(report.reviewed_at) : 'Ещё не принято'],
    ['Результат фикса', report.resolved_at ? fmtDate(report.resolved_at) : 'Ещё не отмечен'],
    ['Приоритет', PRIORITY[report.priority] || 'Обычный'],
    ['ID', '#' + report.id.slice(0, 8).toUpperCase()]
  ].map(([label, value]) => `<div class="detail-meta"><small>${esc(label)}</small><b>${esc(value)}</b></div>`).join('');
  $('#detailDescription').textContent = report.description || 'Описание не добавлено.';
  const attachmentPaths = Array.isArray(report.attachments) ? report.attachments : [];
  const attachmentBox = $('#detailAttachments');
  attachmentBox.innerHTML = '';
  show($('#detailAttachmentsSection'), attachmentPaths.length > 0);
  for (const path of attachmentPaths) {
    const { data } = await supabase.storage.from('report-attachments').createSignedUrl(path, 3600);
    if (data?.signedUrl) {
      const link = document.createElement('a'); link.href = data.signedUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.className = 'attachment-link';
      const img = document.createElement('img'); img.src = data.signedUrl; img.alt = 'Изображение к отчёту'; img.loading = 'lazy';
      link.appendChild(img); attachmentBox.appendChild(link);
    }
  }
  $('#detailSteps').textContent = report.steps_to_reproduce || 'Не указано.';
  $('#detailExpected').textContent = report.expected_result || 'Не указано.';
  $('#detailActual').textContent = report.actual_result || 'Не указано.';
  show($('#detailBugInfo'), report.kind === 'bug');
  show($('#ownerControls'), isOwner());
  show($('#editReportBtn'), canEdit(report));
  if (isOwner()) {
    setFormValue('detailStatus', report.status);
    setFormValue('detailStatusNote', report.status_note || '');
  }
  $('#detailUpdated').textContent = `Обновлено: ${fmtDate(report.updated_at)}`;
  $('#historyList').innerHTML = '<div class="history-loading"><span class="spinner small-spinner"></span> Загружаем историю…</div>';
  openModal('detailModal');
  const { data, error } = await supabase
    .from('report_history')
    .select('id, event_type, from_status, to_status, message, created_at, editor:app_users!report_history_changed_by_fkey(display_name)')
    .eq('report_id', id).order('created_at', { ascending: true });
  if (state.currentReport?.id !== id) return;
  if (error) {
    $('#historyList').innerHTML = `<p class="muted">Не удалось загрузить историю: ${esc(error.message)}</p>`;
    return;
  }
  renderHistory(data || []);
}

function renderHistory(events) {
  const list = $('#historyList');
  if (events.length === 0) {
    list.innerHTML = '<p class="muted">История пока пуста.</p>';
    return;
  }
  list.innerHTML = events.map((event) => {
    let title = 'Данные отчёта изменены';
    let markClass = '';
    let mark = '✎';
    if (event.event_type === 'created') { title = 'Отчёт создан'; markClass = 'created'; mark = '+'; }
    if (event.event_type === 'status_changed') {
      title = `Статус изменён: ${STATUS[event.from_status] || event.from_status || '—'} → ${STATUS[event.to_status] || event.to_status || '—'}`;
      markClass = ['fixed', 'not_fixed'].includes(event.to_status) ? 'fixed' : 'status';
      mark = STATUS_ICON[event.to_status] || '↻';
    }
    if (event.event_type === 'note_updated') { title = 'Комментарий обновлён'; markClass = 'status'; mark = '✎'; }
    const editor = event.editor?.display_name || 'Система';
    return `<div class="timeline-item"><div class="timeline-mark ${markClass}">${esc(mark)}</div><div class="timeline-content"><div class="timeline-title"><b>${esc(title)}</b><time>${esc(fmtDate(event.created_at))}</time></div><p>${esc(editor)}${event.message ? ' · ' + esc(event.message) : ''}</p></div></div>`;
  }).join('');
}

async function saveStatus() {
  const report = state.currentReport;
  if (!report || !isOwner()) return;
  const button = $('#saveStatusBtn');
  const errorNode = $('#statusError');
  show(errorNode, false);
  button.disabled = true;
  button.textContent = 'Сохраняем…';
  const status = $('#detailStatus').value;
  const status_note = $('#detailStatusNote').value.trim() || null;
  const { error } = await supabase.from('reports').update({ status, status_note }).eq('id', report.id);
  button.disabled = false;
  button.innerHTML = 'Сохранить решение <span>→</span>';
  if (error) {
    errorNode.textContent = 'Не удалось изменить статус: ' + error.message;
    show(errorNode);
    return;
  }
  await loadReports();
  await openDetail(report.id);
  showToast('Статус и дата обновлены');
}

async function deleteCurrentReport() {
  const report = state.currentReport;
  if (!report || !isOwner()) return;
  if (!window.confirm(`Удалить отчёт «${report.title}» и его историю? Это действие нельзя отменить.`)) return;
  const { error } = await supabase.from('reports').delete().eq('id', report.id);
  if (error) { showToast('Не удалось удалить: ' + error.message, true); return; }
  closeModal('detailModal');
  state.currentReport = null;
  await loadReports();
  showToast('Отчёт удалён');
}

function bindEvents() {
  $('#loginForm').addEventListener('submit', login);
  $('#signOutBtn').addEventListener('click', () => supabase?.auth.signOut());
  $('#deniedSignOutBtn').addEventListener('click', () => supabase?.auth.signOut());
  $('#createReportBtn').addEventListener('click', openCreate);
  $('#emptyCreateBtn').addEventListener('click', openCreate);
  $('#refreshBtn').addEventListener('click', loadReports);
  $('#searchInput').addEventListener('input', renderList);
  $('#typeFilter').addEventListener('change', renderList);
  $('#statusFilter').addEventListener('change', renderList);
  $('#reportKind').addEventListener('change', updateKindFields);
  $('#reportForm').addEventListener('submit', saveReport);
  $('#reportImages').addEventListener('change', (event) => {
    const files = [...(event.target.files || [])];
    const valid = files.filter((file) => file.type.startsWith('image/') && file.size <= 20 * 1024 * 1024);
    if (valid.length !== files.length) showToast('Принимаются только изображения до 20 МБ каждое.', true);
    const room = Math.max(0, 8 - state.existingAttachments.length - state.selectedImages.length);
    state.selectedImages.push(...valid.slice(0, room));
    if (valid.length > room) showToast('Можно прикрепить максимум 8 изображений.', true);
    event.target.value = ''; renderSelectedImages();
  });
  $('#imageSelection').addEventListener('click', (event) => {
    const existing = event.target.closest('[data-remove-existing]');
    const selected = event.target.closest('[data-remove-selected]');
    if (existing) state.existingAttachments.splice(Number(existing.dataset.removeExisting), 1);
    if (selected) state.selectedImages.splice(Number(selected.dataset.removeSelected), 1);
    renderSelectedImages();
  });
  $('#editReportBtn').addEventListener('click', () => state.currentReport && openEdit(state.currentReport));
  $('#saveStatusBtn').addEventListener('click', saveStatus);
  $('#deleteReportBtn').addEventListener('click', deleteCurrentReport);
  $('#reportsList').addEventListener('click', (event) => {
    const row = event.target.closest('[data-report-id]');
    if (row) openDetail(row.dataset.reportId);
  });
  $('#reportsList').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('[data-report-id]');
    if (row) { event.preventDefault(); openDetail(row.dataset.reportId); }
  });
  $$('[data-close]').forEach((button) => button.addEventListener('click', () => closeModal(button.dataset.close)));
  $$('.modal-backdrop').forEach((backdrop) => backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closeModal(backdrop.id);
  }));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') $$('.modal-backdrop:not(.hidden)').forEach((modal) => closeModal(modal.id));
  });
}

async function init() {
  bindEvents();
  const invalidConfig = !SUPABASE_URL || SUPABASE_URL.includes('YOUR-PROJECT') || !SUPABASE_ANON_KEY || SUPABASE_ANON_KEY.includes('YOUR_SUPABASE');
  if (invalidConfig) {
    show($('#setupNotice'));
    show($('#loginView'));
    show($('#loginForm'), false);
    $('#loginCardSetupFallback');
    const intro = $('#loginView .login-card');
    if (intro) {
      const message = document.createElement('div');
      message.className = 'access-denied';
      message.innerHTML = '<b>Настройка ещё не завершена</b><span>Скопируй URL и публичный ключ из Supabase в файл <code>config.js</code>, затем обнови страницу.</span>';
      intro.insertBefore(message, $('#loginView .login-foot'));
    }
    return;
  }
  supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const { data } = await supabase.auth.getSession();
  await handleSession(data.session);
  supabase.auth.onAuthStateChange((_event, session) => {
    // Avoid re-entrant auth callbacks while Supabase is handling token refresh.
    queueMicrotask(() => handleSession(session));
  });
}

init().catch((error) => {
  console.error(error);
  show($('#loginView'));
  setLoginMessage('Ошибка инициализации страницы. Проверь конфигурацию Supabase и подключение к интернету.');
});

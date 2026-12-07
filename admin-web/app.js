const FIREBASE_SDK_VERSION = '13.1.0';
const API_ROOT = '/api/v1/admin/catalog';
const { createAuthSessionCoordinator } = globalThis.OXIWAuthSessionCoordinator;
const PERMISSION_LABELS = Object.freeze({
  'catalog.admin.read': 'مشاهدهٔ مدیریتی',
  'catalog.metadata.write': 'ویرایش فراداده',
  'catalog.content.approve': 'تأیید یا رد محتوا',
  'catalog.content.publish': 'انتشار و بایگانی',
  'catalog.categories.manage': 'مدیریت دسته‌بندی‌ها',
  'catalog.taxonomies.manage': 'مدیریت کشور و ژانر',
});
const STATUS_LABELS = Object.freeze({
  pending: 'در انتظار', approved: 'تأییدشده', rejected: 'ردشده', unknown: 'نامشخص',
  draft: 'پیش‌نویس', published: 'منتشرشده', archived: 'بایگانی',
});

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const elements = Object.fromEntries([
  'bootScreen', 'bootMessage', 'missingConfig', 'bootRetry', 'loginScreen', 'loginMessage',
  'noAccessScreen', 'noAccessMessage', 'noAccessEmail', 'noAccessUid', 'dashboard',
  'globalMessage', 'contentRows', 'contentCount', 'contentPage', 'contentPrev', 'contentNext', 'contentSourceWarning',
  'contentSearch', 'contentKind', 'contentApproval', 'contentPublication', 'contentCountry', 'contentGenre', 'contentCategory', 'statsGrid',
  'contentDialog', 'dialogMessage', 'metadataForm', 'metadataSave', 'metadataCountries',
  'metadataGenres', 'metadataCategories', 'toast', 'categoryList', 'categoryForm', 'countryList', 'genreList',
  'countrySeedPlanButton', 'countrySeedApplyButton', 'countrySeedPlanOutput',
  'paymentRows', 'paymentStatus', 'paymentReport', 'paymentRefresh',
  'receiptDialog', 'receiptPreview', 'receiptClose',
  'legacyCountryMigrationButton', 'legacyCountryMigrationOutput',
  'reconciliationButton', 'reconciliationOutput',
  'countryForm', 'genreForm', 'auditRows', 'auditPage', 'auditPrev', 'auditNext',
  'managerNav', 'managerNew', 'managerRefresh', 'managerMessage', 'managerForm',
  'managerCancel', 'managerEmail', 'managerRoles', 'managerSave', 'managerRows',
].map((name) => [
  name,
  document.getElementById(name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)),
]));

let auth;
let signOutCurrentUser;
let currentUser = null;
let session = null;
let firebaseConfig = null;
let contentPage = 1;
let auditPage = 1;
let contentTotal = 0;
let auditHasMore = false;
let contentStats = null;
let contentFilterOptionsLoaded = false;
let currentItems = [];
let registeredEpisodes = [];
let registeredSeasons = [];
let selectedEpisodeSource = null;
const selectedContentIds = new Set();
let selectedItem = null;
let selectedMetadata = null;
let selectedSource = null;
let creatingSourceKind = null;
let selectedEtag = null;
let countryTerms = [];
let countrySeedPlanHash = null;
let countrySeedPlanReport = null;
let genreTerms = [];
let categoryTerms = [];
let selectedTaxonomy = { type: null, id: null, etag: null };
let selectedCategory = { id: null, etag: null };
let toastTimer;
let authSessionCoordinator;
let managerAccessAllowed = false;
const managerEmailById = new Map();

function setText(element, value) {
  if (element) element.textContent = value == null ? '' : String(value);
}

function setGlobalMessage(message, { requestId, tone = 'error' } = {}) {
  elements.globalMessage.replaceChildren();
  const text = document.createElement('span');
  text.textContent = message;
  elements.globalMessage.append(text);
  if (requestId) {
    const reference = document.createElement('code');
    reference.textContent = `شناسهٔ پیگیری: ${requestId}`;
    elements.globalMessage.append(reference);
  }
  elements.globalMessage.dataset.tone = tone;
  elements.globalMessage.hidden = false;
}

function clearGlobalMessage() {
  elements.globalMessage.hidden = true;
  elements.globalMessage.replaceChildren();
}

function showToast(message, tone = 'success') {
  setText(elements.toast, message);
  elements.toast.dataset.tone = tone;
  elements.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 3600);
}

function showLogin(message = 'ورود موفق به‌تنهایی دسترسی مدیریتی ایجاد نمی‌کند.') {
  elements.bootScreen.hidden = true;
  elements.noAccessScreen.hidden = true;
  elements.dashboard.hidden = true;
  elements.loginScreen.hidden = false;
  setManagerAccessVisible(false);
  setText(elements.loginMessage, message);
}

function showNoAccess(user, message) {
  elements.bootScreen.hidden = true;
  elements.loginScreen.hidden = true;
  elements.dashboard.hidden = true;
  elements.noAccessScreen.hidden = false;
  setManagerAccessVisible(false);
  setText(elements.noAccessMessage, message || 'حساب شما احراز شد، اما نقش فعال و مجاز برای پنل پیدا نشد.');
  setText(elements.noAccessEmail, user?.email || 'ایمیل در دسترس نیست');
  setText(elements.noAccessUid, user?.uid || '');
}

function showDashboard() {
  elements.bootScreen.hidden = true;
  elements.loginScreen.hidden = true;
  elements.noAccessScreen.hidden = true;
  elements.dashboard.hidden = false;
  setManagerAccessVisible(false);
  setText($('#top-email'), currentUser?.email || 'ایمیل در دسترس نیست');
  setText($('#top-role'), session?.roles?.map(roleLabel).join('، ') || 'بدون نقش');
  setText($('#account-email'), currentUser?.email || 'ایمیل در دسترس نیست');
  setText($('#account-uid'), session?.subjectId || '');
  renderPermissionAccess();
  renderAccountAccess();
}

function setManagerAccessVisible(visible) {
  managerAccessAllowed = Boolean(visible);
  if (elements.managerNav) elements.managerNav.hidden = false;
  if (elements.managerSave) elements.managerSave.disabled = !managerAccessAllowed;
  if (elements.managerRoles) {
    Array.from(elements.managerRoles.querySelectorAll('input')).forEach((control) => { control.disabled = !managerAccessAllowed; });
  }
  Array.from(elements.managerRows.querySelectorAll('button, input')).forEach((control) => {
    control.disabled = !managerAccessAllowed;
  });
  if (!managerAccessAllowed && elements.managerMessage) {
    setManagerMessage('ثبت و لغو دسترسی تا تأیید مالک در سمت سرور غیرفعال است.');
  }
}

function roleLabel(role) {
  const labels = {
    observer: 'ناظر', editor: 'ویرایشگر', approver: 'تأییدکننده', publisher: 'ناشر',
    taxonomy_manager: 'مدیر دسته‌ها', administrator: 'مدیر سامانه',
  };
  return labels[role] || 'نقش نامعتبر';
}

function messageForError(error) {
  const messages = {
    INVALID_INPUT: 'داده‌های واردشده معتبر نیستند.',
    SEED_CONFLICTS: 'تعارض داده وجود دارد؛ هیچ تغییری اعمال نشد.',
    SEED_PLAN_STALE: 'داده‌ها پس از پیش‌نمایش تغییر کرده‌اند؛ Dry Run تازه اجرا کنید.',
    INVALID_FILTER: 'فیلتر یا جست‌وجو معتبر نیست.',
    INVALID_PAGINATION: 'صفحه‌بندی معتبر نیست.',
    UNAUTHENTICATED: 'نشست معتبر نیست؛ دوباره وارد شوید.',
    FORBIDDEN: 'مجوز لازم برای این عملیات را ندارید.',
    NOT_FOUND: 'رکورد پیدا نشد.',
    ALREADY_EXISTS: 'کد سیستم جدید از قبل ثبت شده است.',
    CONFLICT: 'عملیات با داده‌های موجود سازگار نیست.',
    APPROVAL_REQUIRED: 'برای انتشار، محتوا باید ابتدا تأیید شود.',
    PRECONDITION_REQUIRED: 'نسخهٔ رکورد لازم است؛ داده را دوباره دریافت کنید.',
    PRECONDITION_FAILED: 'داده پس از آخرین بارخوانی تغییر کرده است.',
    LAST_ADMINISTRATOR: 'این تغییر آخرین مدیر فعال را حذف می‌کند و مجاز نیست.',
    NO_CHANGE: 'نقش‌های انتخاب‌شده با وضعیت فعلی تفاوتی ندارند.',
    OWNER_ADMIN_REQUIRED: 'دسترسی مدیریتی حساب مالک از این بخش قابل لغو نیست.',
    AUTHENTICATION_UNAVAILABLE: 'بررسی هویت موقتاً در دسترس نیست.',
    ROLE_RESOLUTION_UNAVAILABLE: 'بررسی نقش‌ها موقتاً در دسترس نیست.',
    AUTHORIZATION_UNAVAILABLE: 'بررسی مجوز موقتاً در دسترس نیست.',
    OWNER_REQUIRED: 'این بخش فقط برای مالک مجاز است.',
    OWNER_AUTH_NOT_CONFIGURED: 'احراز هویت مالک برای این بخش پیکربندی نشده است.',
    OWNER_AUTH_UNAVAILABLE: 'احراز هویت مالک موقتاً در دسترس نیست.',
    ADMIN_ROLE_MANAGEMENT_NOT_CONFIGURED: 'مدیریت مدیران هنوز به منبع مورداعتماد متصل نشده است.',
    EPISODE_REGISTRATION_UNAVAILABLE: 'ثبت قسمت سریال هنوز به منبع شیت متصل نشده است.',
    EPISODE_LIST_UNAVAILABLE: 'فهرست قسمت‌های ثبت‌شده موقتاً در دسترس نیست.',
    SEASON_LIST_UNAVAILABLE: 'فهرست فصل‌ها موقتاً در دسترس نیست.',
    SOURCE_DELETE_UNAVAILABLE: 'حذف ردیف از شیت در دسترس نیست یا ساختار شیت با رکورد سازگار نیست.',
    DELETE_ROLLBACK_FAILED: 'حذف منبع کامل نشد و بازیابی فراداده هم ناموفق بود؛ با پشتیبانی تماس بگیرید.',
    SOURCE_COLUMN_UNAVAILABLE: 'ستون‌های لازم برای ثبت قسمت در شیت سریال موجود نیستند.',
    INVALID_EPISODE_REQUEST: 'اطلاعات واردشده برای ثبت قسمت معتبر نیست.',
    EPISODE_DUPLICATE: 'این قسمت قبلاً ثبت شده است.',
    PARENT_SERIES_NOT_FOUND: 'سریال مادر با این کد در شیت پیدا نشد؛ کد سریال را بررسی کنید.',
    TARGET_INVALID: 'حساب هدف معتبر نیست.',
    INVALID_TARGET: 'حساب هدف معتبر نیست.',
    LAST_ADMINISTRATOR: 'لغو این دسترسی آخرین مدیر فعال را حذف می‌کند.',
    INTERNAL_ERROR: 'سرویس نتوانست درخواست را انجام دهد.',
  };
  return messages[error?.body?.error?.code] || 'درخواست انجام نشد؛ وضعیت سرویس را دوباره بررسی کنید.';
}

class ApiError extends Error {
  constructor(status, body) {
    super(messageForError({ body }));
    this.status = status;
    this.body = body;
    this.requestId = body?.error?.requestId;
    this.code = body?.error?.code;
  }
}

async function parseResponse(response) {
  let body;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok) throw new ApiError(response.status, body);
  return { body, etag: response.headers.get('etag') };
}

async function api(path, options = {}, allowRefresh = true) {
  if (!currentUser) throw new ApiError(401, { error: { code: 'UNAUTHENTICATED' } });
  let token;
  try { token = await currentUser.getIdToken(); } catch {
    throw new ApiError(401, { error: { code: 'UNAUTHENTICATED' } });
  }
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  let response;
  try {
    response = await fetch(path, { ...options, headers, cache: 'no-store' });
  } catch {
    throw new ApiError(503, { error: { code: 'INTERNAL_ERROR' } });
  }
  if (response.status === 401 && allowRefresh) {
    try { await currentUser.getIdToken(true); } catch { /* handled as a safe 401 below */ }
    return api(path, options, false);
  }
  return parseResponse(response);
}

async function apiBlob(path, allowRefresh = true) {
  if (!currentUser) throw new ApiError(401, { error: { code: 'UNAUTHENTICATED' } });
  let token;
  try { token = await currentUser.getIdToken(); } catch {
    throw new ApiError(401, { error: { code: 'UNAUTHENTICATED' } });
  }
  let response;
  try {
    response = await fetch(path, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(503, { error: { code: 'INTERNAL_ERROR' } });
  }
  if (response.status === 401 && allowRefresh) {
    try { await currentUser.getIdToken(true); } catch { /* handled as a safe 401 below */ }
    return apiBlob(path, false);
  }
  if (!response.ok) {
    let payload = {};
    try { payload = await response.json(); } catch { /* non-JSON error response */ }
    throw new ApiError(response.status, payload);
  }
  return response.blob();
}

function reportApiError(error, fallback = 'درخواست انجام نشد.') {
  if (error.status === 401) {
    showToast('نشست شما معتبر نیست؛ وضعیت ورود را دوباره بررسی کنید.', 'error');
    void signOutCurrentUser?.();
    return;
  }
  setGlobalMessage(error.message || fallback, { requestId: error.requestId });
}

function hasPermission(permission) {
  return Array.isArray(session?.permissions) && session.permissions.includes(permission);
}

function renderPermissionAccess() {
  $$('[data-permission]').forEach((item) => {
    item.hidden = !hasPermission(item.dataset.permission);
  });
  $$('.permission-action').forEach((item) => {
    item.hidden = !hasPermission(item.dataset.permission);
  });
}

function renderAccountAccess() {
  const roles = $('#account-roles');
  const permissions = $('#account-permissions');
  roles.replaceChildren();
  permissions.replaceChildren();
  (session?.roles || []).forEach((role) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = roleLabel(role);
    roles.append(chip);
  });
  (session?.permissions || []).forEach((permission) => {
    const row = document.createElement('div');
    row.className = 'permission-row';
    const name = document.createElement('span');
    name.textContent = PERMISSION_LABELS[permission] || 'مجوز نامشخص';
    const code = document.createElement('code');
    code.textContent = permission;
    row.append(name, code);
    permissions.append(row);
  });
}

function selectView(view, kind) {
  if (view === "content" && kind) elements.contentKind.value = kind;
  if (view === "content") setText($("#view-content h1"), kind === "series" ? "سریال‌ها" : "فیلم‌ها");
  $$('.view').forEach((section) => section.classList.toggle('active-view', section.id === `view-${view}`));
  $$('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === view && (!button.dataset.kind || button.dataset.kind === elements.contentKind.value)));
  clearGlobalMessage();
  const loaders = {
    overview: loadOverview,
    content: loadContent,
    episodes: loadEpisodes,
    seasons: loadSeasons,
    categories: loadCategories,
    countries: () => loadTaxonomy('country'),
    genres: () => loadTaxonomy('genre'),
    audit: loadAudit,
    payments: loadPayments,
    managers: loadManagers,
  };
  if (loaders[view]) void loaders[view]();
}

function setManagerMessage(message, tone = 'error') {
  if (!elements.managerMessage) return;
  setText(elements.managerMessage, message);
  elements.managerMessage.dataset.tone = tone;
  elements.managerMessage.hidden = false;
}

function clearManagerMessage() {
  if (!elements.managerMessage) return;
  elements.managerMessage.hidden = true;
  elements.managerMessage.replaceChildren();
}

function managerEtag(subjectId, version) {
  const encoded = btoa(`manager:${subjectId}`)
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `"catalog-v1.${encoded}.v${version}"`;
}

const MANAGER_ROLE_OPTIONS = Object.freeze([
  { value: 'observer', label: 'ناظر' },
  { value: 'editor', label: 'ویرایشگر' },
  { value: 'approver', label: 'تأییدکننده' },
  { value: 'publisher', label: 'ناشر' },
  { value: 'taxonomy_manager', label: 'مدیر دسته‌ها' },
  { value: 'administrator', label: 'مدیر سامانه' },
]);

function renderManagerRoleSummary(assignment, cell) {
  cell.replaceChildren();
  const wrapper = document.createElement('div');
  wrapper.className = 'manager-role-summary';
  const summary = document.createElement('span');
  summary.textContent = (assignment.roles || []).map(roleLabel).join('، ') || '—';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'button button-small button-secondary';
  edit.textContent = 'ویرایش نقش';
  edit.disabled = !managerAccessAllowed;
  edit.addEventListener('click', () => openManagerRoleEditor(assignment, cell));
  wrapper.append(summary, edit);
  cell.append(wrapper);
}

function openManagerRoleEditor(assignment, cell) {
  cell.replaceChildren();
  const form = document.createElement('form');
  form.className = 'manager-role-editor';
  const heading = document.createElement('strong');
  heading.textContent = 'نقش‌های فعال';
  form.append(heading);

  MANAGER_ROLE_OPTIONS.forEach(({ value, label }) => {
    const option = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'roles';
    checkbox.value = value;
    checkbox.checked = assignment.roles.includes(value);
    option.append(checkbox, document.createTextNode(label));
    form.append(option);
  });

  const actions = document.createElement('div');
  actions.className = 'form-actions';
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'button button-small button-primary';
  save.textContent = 'ذخیره نقش‌ها';
  save.disabled = !managerAccessAllowed;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'button button-small button-secondary';
  cancel.textContent = 'انصراف';
  cancel.addEventListener('click', () => renderManagerRoleSummary(assignment, cell));
  actions.append(save, cancel);
  form.append(actions);
  form.addEventListener('submit', (event) => void updateManagerRoles(event, assignment, form));
  cell.append(form);
}

async function updateManagerRoles(event, assignment, form) {
  event.preventDefault();
  if (!managerAccessAllowed) {
    setManagerMessage('تغییر نقش‌ها فقط برای مالک مجاز است.');
    return;
  }
  const roles = [...form.querySelectorAll('input[name="roles"]:checked')].map((input) => input.value);
  if (roles.length === 0) {
    setManagerMessage('هر مدیر فعال باید دست‌کم یک نقش داشته باشد.');
    return;
  }
  if (!window.confirm('نقش‌های این مدیر با انتخاب جدید جایگزین شوند؟')) return;
  const save = form.querySelector('button[type="submit"]');
  setBusy(save, true);
  setManagerMessage('در حال ذخیرهٔ نقش‌ها…', 'neutral');
  try {
    await api(`${API_ROOT}/managers/${encodeURIComponent(assignment.subjectId)}`, {
      method: 'PATCH',
      headers: { 'If-Match': managerEtag(assignment.subjectId, assignment.version) },
      body: JSON.stringify({ roles }),
    });
    showToast('نقش‌های مدیر به‌روزرسانی شد.');
    await loadManagers();
  } catch (error) {
    if (error.status === 403) setManagerAccessVisible(false);
    setManagerMessage(error.message || 'تغییر نقش‌ها انجام نشد.');
    if (error.status === 401) reportApiError(error);
  } finally {
    setBusy(save, false);
  }
}

function renderManagers(assignments) {
  elements.managerRows.replaceChildren();
  if (!assignments.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 6;
    cell.className = 'empty-message';
    cell.textContent = 'مدیر فعالی ثبت نشده است.';
    row.append(cell);
    elements.managerRows.append(row);
    return;
  }
  assignments.forEach((assignment) => {
    const row = document.createElement('tr');
    const email = document.createElement('td');
    email.textContent = assignment.email || managerEmailById.get(assignment.subjectId) || 'ایمیل در دسترس نیست';
    const subject = document.createElement('td');
    subject.className = 'mono';
    subject.textContent = assignment.subjectId;
    const roles = document.createElement('td');
    renderManagerRoleSummary(assignment, roles);
    const status = document.createElement('td');
    status.textContent = assignment.active ? 'فعال' : 'غیرفعال';
    const version = document.createElement('td');
    version.textContent = String(assignment.version ?? '—');
    const action = document.createElement('td');
    const actions = document.createElement('div');
    actions.className = 'manager-role-actions';
    const revoke = document.createElement('button');
    revoke.type = 'button';
    revoke.className = 'button button-small button-danger';
    revoke.textContent = 'لغو دسترسی';
    revoke.disabled = !managerAccessAllowed;
    revoke.addEventListener('click', () => void revokeManager(assignment));
    actions.append(revoke);
    action.append(actions);
    row.append(email, subject, roles, status, version, action);
    elements.managerRows.append(row);
  });
}

async function loadManagers({ probe = false } = {}) {
  try {
    const { body } = await api(`${API_ROOT}/managers`);
    if (!currentUser || !session) return;
    const assignments = Array.isArray(body?.data) ? body.data : [];
    setManagerAccessVisible(true);
    renderManagers(assignments);
    if (!probe) clearManagerMessage();
  } catch (error) {
    setManagerAccessVisible(false);
    if (error.status === 403 || error.code === 'OWNER_REQUIRED') {
      if (!probe) setManagerMessage('این بخش فقط برای مالک مجاز است.');
      return;
    }
    if (!probe) {
      setManagerMessage(error.message || 'فهرست مدیران در دسترس نیست.');
      if (error.status === 401) reportApiError(error);
    }
  }
}

async function addManager(event) {
  event.preventDefault();
  if (!managerAccessAllowed) {
    setManagerMessage('ثبت مدیر تا تأیید مالک در سمت سرور غیرفعال است.');
    return;
  }
  if (!elements.managerForm.checkValidity()) return;
  const email = elements.managerEmail.value.trim();
  const roles = Array.from(elements.managerRoles.querySelectorAll('input[name="manager-new-role"]:checked')).map((input) => input.value);
  if (roles.length === 0) {
    setManagerMessage('برای مدیر جدید دست‌کم یک نقش انتخاب کنید.');
    return;
  }
  if (!window.confirm('این حساب با نقش‌های انتخاب‌شده به فهرست مدیران اضافه شود؟')) return;
  setBusy(elements.managerSave, true);
  clearManagerMessage();
  try {
    const { body } = await api(`${API_ROOT}/managers`, {
      method: 'POST',
      body: JSON.stringify({ email, roles }),
    });
    const assignment = body?.data;
    if (assignment?.subjectId) managerEmailById.set(assignment.subjectId, email);
    elements.managerForm.reset();
    elements.managerForm.hidden = true;
    showToast(assignment?.reactivated
      ? 'مدیر دوباره فعال شد؛ نقش‌های قبلی حفظ شدند.'
      : 'مدیر با نقش‌های انتخاب‌شده اضافه شد.');
    await loadManagers();
  } catch (error) {
    if (error.status === 403) setManagerAccessVisible(false);
    setManagerMessage(error.message || 'افزودن مدیر انجام نشد.');
    if (error.status === 401) reportApiError(error);
  } finally { setBusy(elements.managerSave, false); }
}

async function revokeManager(assignment) {
  if (!managerAccessAllowed || !window.confirm('دسترسی این مدیر لغو شود؟')) return;
  const subjectId = assignment.subjectId;
  setManagerMessage('در حال لغو دسترسی…', 'neutral');
  try {
    await api(`${API_ROOT}/managers/${encodeURIComponent(subjectId)}`, {
      method: 'DELETE',
      headers: { 'If-Match': managerEtag(subjectId, assignment.version) },
    });
    showToast('دسترسی مدیر لغو شد.');
    await loadManagers();
  } catch (error) {
    if (error.status === 403) setManagerAccessVisible(false);
    setManagerMessage(error.message || 'لغو دسترسی انجام نشد.');
    if (error.status === 401) reportApiError(error);
  }
}

function setBusy(button, busy) {
  if (!button) return;
  if (busy) {
    button.dataset.previousText = button.textContent;
    button.disabled = true;
  } else {
    button.disabled = false;
    if (button.dataset.previousText) button.textContent = button.dataset.previousText;
    delete button.dataset.previousText;
  }
}

function renderStats(stats) {
  const labels = [
    ['total', 'کل محتوا'], ['movies', 'فیلم سینمایی'], ['series', 'سریال'],
    ['pending', 'در انتظار تأیید'], ['approved', 'تأییدشده'], ['published', 'منتشرشده'],
    ['draft', 'پیش‌نویس'], ['missingMetadata', 'فاقد فراداده'],
  ];
  elements.statsGrid.replaceChildren();
  labels.forEach(([key, label], index) => {
    const card = document.createElement('article');
    card.className = `stat-card stat-${index % 4}`;
    const number = document.createElement('strong');
    number.textContent = Number(stats?.[key] || 0).toLocaleString('fa-IR');
    const caption = document.createElement('span');
    caption.textContent = label;
    card.append(number, caption);
    elements.statsGrid.append(card);
  });
}

async function loadOverview() {
  try {
    const { body } = await api(`${API_ROOT}/items?page=1&pageSize=1`);
    contentStats = body.meta.stats;
    renderStats(contentStats);
    clearGlobalMessage();
  } catch (error) { reportApiError(error); }
}

function yearLabel(item) {
  if (item.kind === 'movie') return item.releaseYear ?? '—';
  const series = item.seriesMetadata || {};
  const start = series.startYear ?? '—';
  const end = series.isOngoing ? 'در حال پخش' : (series.endYear ?? '—');
  return `${start} – ${end}`;
}

function statusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `badge badge-${status || 'unknown'}`;
  badge.textContent = STATUS_LABELS[status] || 'نامشخص';
  return badge;
}

function renderContentRows(items) {
  elements.contentRows.replaceChildren();
  items.forEach((item) => {
    const row = document.createElement('tr');
    const selection = document.createElement('td');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'content-row-select';
    checkbox.checked = selectedContentIds.has(item.id);
    checkbox.setAttribute('aria-label', `انتخاب ${item.title}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedContentIds.add(item.id);
      else selectedContentIds.delete(item.id);
      updateBulkControls();
    });
    selection.append(checkbox);
    const title = document.createElement('td');
    title.textContent = item.title;
    const kind = document.createElement('td');
    kind.textContent = item.kind === 'movie' ? 'سینمایی' : 'سریال';
    const code = document.createElement('td');
    code.className = 'mono';
    code.textContent = item.systemCode;
    const year = document.createElement('td');
    year.textContent = yearLabel(item);
    const approval = document.createElement('td');
    approval.append(statusBadge(item.approvalStatus));
    const publication = document.createElement('td');
    publication.append(statusBadge(item.publicationStatus));
    const metadata = document.createElement('td');
    metadata.append(statusBadge(item.hasMetadata ? 'approved' : 'unknown'));
    metadata.lastChild.textContent = item.hasMetadata ? 'ثبت‌شده' : 'نیازمند فراداده';
    const action = document.createElement('td');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'button button-small button-secondary';
    open.textContent = 'مدیریت';
    open.addEventListener('click', () => void openContent(item));
    action.append(open);
    row.append(selection, title, kind, code, year, approval, publication, metadata, action);
    elements.contentRows.append(row);
  });
}

function updateBulkControls() {
  const count = selectedContentIds.size;
  const bar = $('#content-bulk-actions');
  if (bar) bar.hidden = count === 0;
  setText($('#content-selected-count'), `${count.toLocaleString('fa-IR')} مورد انتخاب شده`);
  const all = $('#content-select-all');
  if (all) {
    const visible = currentItems.map((item) => item.id);
    all.checked = visible.length > 0 && visible.every((id) => selectedContentIds.has(id));
    all.indeterminate = visible.some((id) => selectedContentIds.has(id)) && !all.checked;
  }
  $('#bulk-approve').disabled = !hasPermission('catalog.content.approve') || count === 0;
  $('#bulk-publish').disabled = !hasPermission('catalog.content.publish') || count === 0;
}

async function runBulkStatus(kind, status) {
  const ids = [...selectedContentIds];
  if (!ids.length) return;
  const label = kind === 'approval' ? 'تأیید' : 'انتشار';
  if (!window.confirm(`${ids.length} عنوان انتخاب‌شده برای عملیات «${label}» پردازش شوند؟\nانتشار فقط برای موارد تأییدشده امکان‌پذیر است.`)) return;
  const button = kind === 'approval' ? $('#bulk-approve') : $('#bulk-publish');
  setBusy(button, true);
  try {
    const field = kind === 'approval' ? 'approvalStatus' : 'publicationStatus';
    const { body } = await api(`${API_ROOT}/items/bulk/${kind}`, {
      method: 'POST',
      body: JSON.stringify({ contentIds: ids, [field]: status }),
    });
    const succeeded = body.meta?.succeeded || 0;
    const failed = body.meta?.failed || 0;
    body.data.filter((item) => item.success).forEach((item) => selectedContentIds.delete(item.contentId));
    await loadContent();
    updateBulkControls();
    showToast(`${succeeded} مورد موفق، ${failed} مورد ناموفق. جزئیات موارد ناموفق در پیام زیر نمایش داده می‌شود.`, failed ? 'error' : 'success');
    const failures = body.data.filter((item) => !item.success);
    if (failures.length) {
      const reasons = failures.slice(0, 8).map((item) => {
        const reason = item.code === 'APPROVAL_REQUIRED' ? 'ابتدا باید تأیید شود'
          : item.code === 'METADATA_REQUIRED' ? 'فرادادهٔ پایه ثبت نشده'
            : item.code === 'PRECONDITION_FAILED' ? 'هم‌زمان تغییر کرده'
              : 'خطای ذخیره‌سازی';
        return `${item.contentId}: ${reason}`;
      });
      setGlobalMessage(reasons.join(' · '), { tone: 'warning' });
    }
  } catch (error) { reportApiError(error); }
  finally { setBusy(button, false); }
}

function contentQuery() {
  const params = new URLSearchParams({ page: String(contentPage), pageSize: '20' });
  const q = elements.contentSearch.value.trim();
  if (q) params.set('q', q);
  if (elements.contentKind.value) params.set('kind', elements.contentKind.value);
  if (elements.contentApproval.value) params.set('approvalStatus', elements.contentApproval.value);
  if (elements.contentPublication.value) params.set('publicationStatus', elements.contentPublication.value);
  if (elements.contentCountry.value) params.set('countryId', elements.contentCountry.value);
  if (elements.contentGenre.value) params.set('genreId', elements.contentGenre.value);
  if (elements.contentCategory.value) params.set('categoryId', elements.contentCategory.value);
  return params;
}

function populateFilterSelect(select, terms, labelFor) {
  const current = select.value;
  select.replaceChildren(new Option('همه', ''));
  terms.filter((term) => term.enabled).forEach((term) => {
    select.append(new Option(labelFor(term), term.id));
  });
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

async function loadContentFilterOptions() {
  const [countriesResult, genresResult, categoriesResult] = await Promise.all([
    api(`${API_ROOT}/taxonomies/country`),
    api(`${API_ROOT}/taxonomies/genre`),
    api(`${API_ROOT}/categories`),
  ]);
  countryTerms = countriesResult.body.data;
  genreTerms = genresResult.body.data;
  categoryTerms = categoriesResult.body.data;
  populateFilterSelect(elements.contentCountry, countryTerms, (term) => term.labelFa);
  populateFilterSelect(elements.contentGenre, genreTerms, (term) => term.labelFa);
  populateFilterSelect(elements.contentCategory, categoryTerms, (term) =>
    term.localizedTitle?.fa || term.slug || term.id);
}

function renderRegisteredEpisodes() {
  const tbody = $('#episodes-rows');
  if (!tbody) return;
  tbody.replaceChildren();

  const query = ($('#episodes-search')?.value || '').trim().toLocaleLowerCase();
  const filtered = registeredEpisodes.filter((item) => [
    item.seriesTitle, item.seriesCode, item.episodeTitle, item.episodeCode,
    String(item.season), String(item.episode),
  ].some((value) => String(value ?? '').toLocaleLowerCase().includes(query)));

  if (!filtered.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 8;
    cell.className = 'empty-message';
    cell.textContent = query ? 'موردی با این عبارت پیدا نشد.' : 'هنوز قسمتی ثبت نشده است.';
    row.append(cell);
    tbody.append(row);
  } else {
    filtered.forEach((episode) => {
      const row = document.createElement('tr');
      const values = [
        episode.seriesTitle || 'سریال بدون عنوان',
        episode.seriesCode || '—',
        Number(episode.season).toLocaleString('fa-IR'),
        Number(episode.episode).toLocaleString('fa-IR'),
        episode.episodeTitle || 'بدون عنوان',
        episode.episodeCode || '—',
        episode.hasTelegramFile ? 'دارد' : 'ندارد',
      ];
      values.forEach((value, index) => {
        const cell = document.createElement('td');
        cell.textContent = String(value);
        if ([1, 5].includes(index)) cell.className = 'mono';
        if (index === 6) cell.className = episode.hasTelegramFile ? 'badge-published' : 'badge-pending';
        row.append(cell);
      });

      const actions = document.createElement('td');
      actions.className = 'form-actions episode-row-actions';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'button button-small button-secondary';
      edit.textContent = 'ویرایش';
      edit.disabled = !hasPermission('catalog.metadata.write');
      edit.addEventListener('click', () => void openEpisodeEditor(episode));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'button button-small button-danger';
      remove.textContent = 'حذف';
      remove.disabled = !hasPermission('catalog.metadata.write');
      remove.addEventListener('click', () => void deleteRegisteredEpisode(episode));
      actions.append(edit, remove);
      row.append(actions);
      tbody.append(row);
    });
  }

  const countText = filtered.length === registeredEpisodes.length
    ? `${registeredEpisodes.length.toLocaleString('fa-IR')} قسمت`
    : `${filtered.length.toLocaleString('fa-IR')} از ${registeredEpisodes.length.toLocaleString('fa-IR')} قسمت`;
  setText($('#episodes-count'), countText);
}

async function loadEpisodes() {
  const button = $('[data-refresh="episodes"]');
  setBusy(button, true);
  try {
    const { body } = await api(`${API_ROOT}/episodes`);
    registeredEpisodes = Array.isArray(body.data) ? body.data : [];
    const invalidRows = Number(body.meta?.invalidRows) || 0;
    const warning = $('#episodes-warning');
    warning.hidden = invalidRows === 0;
    setText(warning, invalidRows
      ? `هشدار: ${invalidRows.toLocaleString('fa-IR')} ردیف قسمت با اطلاعات ناقص در شیت وجود دارد و در فهرست نمایش داده نشده است.`
      : '');
    renderRegisteredEpisodes();
    void loadSeasons();
  } catch (error) {
    reportApiError(error, 'فهرست قسمت‌های ثبت‌شده بارگذاری نشد.');
  } finally {
    setBusy(button, false);
  }
}

function renderRegisteredSeasons() {
  const tbody = $('#seasons-rows');
  if (!tbody) return;
  tbody.replaceChildren();
  if (!registeredSeasons.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 6;
    cell.className = 'empty-message';
    cell.textContent = 'هنوز فصلی با قسمت ثبت‌شده وجود ندارد.';
    row.append(cell);
    tbody.append(row);
  } else {
    registeredSeasons.forEach((season) => {
      const row = document.createElement('tr');
      const values = [
        season.seriesTitle || 'سریال بدون عنوان',
        season.seriesCode || '—',
        Number(season.season).toLocaleString('fa-IR'),
        Number(season.episodeCount).toLocaleString('fa-IR'),
        `${Number(season.firstEpisode).toLocaleString('fa-IR')} تا ${Number(season.lastEpisode).toLocaleString('fa-IR')}`,
      ];
      values.forEach((value, index) => {
        const cell = document.createElement('td');
        cell.textContent = String(value);
        if (index === 1) cell.className = 'mono';
        row.append(cell);
      });
      const actions = document.createElement('td');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'button button-small button-danger';
      remove.textContent = 'حذف فصل';
      remove.disabled = !hasPermission('catalog.metadata.write');
      remove.addEventListener('click', () => void deleteRegisteredSeason(season));
      actions.append(remove);
      row.append(actions);
      tbody.append(row);
    });
  }
  setText($('#seasons-count'), `${registeredSeasons.length.toLocaleString('fa-IR')} فصل`);
}

async function loadSeasons() {
  const button = $('[data-refresh="seasons"]');
  setBusy(button, true);
  try {
    const { body } = await api(`${API_ROOT}/seasons`);
    registeredSeasons = Array.isArray(body.data) ? body.data : [];
    const invalidRows = Number(body.meta?.invalidRows) || 0;
    const warning = $('#seasons-warning');
    warning.hidden = invalidRows === 0;
    setText(warning, invalidRows
      ? `هشدار: ${invalidRows.toLocaleString('fa-IR')} ردیف قسمت ناقص است و در شمارش فصل‌ها لحاظ نشده است.`
      : '');
    renderRegisteredSeasons();
  } catch (error) {
    reportApiError(error, 'فهرست فصل‌ها بارگذاری نشد.');
  } finally {
    setBusy(button, false);
  }
}

async function deleteRegisteredSeason(season) {
  if (!hasPermission('catalog.metadata.write')) return;
  const title = `فصل ${season.season} از سریال «${season.seriesTitle}»`;
  if (!window.confirm(`${title} و تمام ${season.episodeCount} قسمت آن به‌طور کامل حذف شوند؟ این عملیات قابل بازگشت خودکار نیست.`)) return;
  try {
    const path = `${API_ROOT}/seasons/${encodeURIComponent(season.seriesCode)}/${encodeURIComponent(season.season)}`;
    const { body } = await api(path, {
      method: 'DELETE',
      body: JSON.stringify({ sourceVersion: season.sourceVersion }),
    });
    await loadEpisodes();
    await loadSeasons();
    showToast(`فصل حذف شد؛ ${Number(body.data.deletedEpisodes || 0).toLocaleString('fa-IR')} قسمت حذف شدند.`);
  } catch (error) {
    reportApiError(error, 'حذف فصل انجام نشد.');
  }
}

async function openEpisodeEditor(episode) {
  if (!hasPermission('catalog.metadata.write')) return;
  try {
    const { body } = await api(`${API_ROOT}/episodes/${encodeURIComponent(episode.episodeCode)}`);
    selectedEpisodeSource = body.data;
    setText($('#episode-edit-code'), selectedEpisodeSource.episodeCode);
    setText($('#episode-edit-parent'), `${selectedEpisodeSource.seriesTitle} · کد سریال: ${selectedEpisodeSource.seriesCode} · فصل ${selectedEpisodeSource.season}، قسمت ${selectedEpisodeSource.episode}`);
    $('#episode-edit-title').value = selectedEpisodeSource.fields.title || '';
    $('#episode-edit-country').value = selectedEpisodeSource.fields.country || '';
    $('#episode-edit-file-id').value = selectedEpisodeSource.fields.telegramFileId || '';
    setText($('#episode-edit-message'), '');
    $('#episode-edit-dialog').showModal();
  } catch (error) {
    reportApiError(error, 'اطلاعات قسمت برای ویرایش بارگذاری نشد.');
  }
}

async function saveEpisodeEdit(event) {
  event.preventDefault();
  if (!selectedEpisodeSource || !hasPermission('catalog.metadata.write')) return;
  const button = $('#episode-edit-save');
  setBusy(button, true);
  setText($('#episode-edit-message'), 'در حال ذخیرهٔ تغییرات…');
  try {
    const { body } = await api(`${API_ROOT}/episodes/${encodeURIComponent(selectedEpisodeSource.episodeCode)}`, {
      method: 'PUT',
      body: JSON.stringify({
        sourceVersion: selectedEpisodeSource.sourceVersion,
        title: $('#episode-edit-title').value.trim(),
        country: $('#episode-edit-country').value,
        telegramFileId: $('#episode-edit-file-id').value.trim(),
      }),
    });
    selectedEpisodeSource = body.data;
    $('#episode-edit-dialog').close();
    await loadEpisodes();
    showToast('مشخصات قسمت به‌روزرسانی شد.');
  } catch (error) {
    if (error.status === 412) {
      setText($('#episode-edit-message'), 'اطلاعات قسمت هم‌زمان تغییر کرده است؛ پنجره را ببند و دوباره باز کن.');
    } else setText($('#episode-edit-message'), error.message || 'ذخیرهٔ تغییرات انجام نشد.');
  } finally {
    setBusy(button, false);
  }
}

async function deleteRegisteredEpisode(episode) {
  if (!hasPermission('catalog.metadata.write')) return;
  const title = episode.episodeTitle || episode.episodeCode;
  if (!window.confirm(`قسمت «${title}» از سریال «${episode.seriesTitle}» به‌طور کامل حذف شود؟ این عملیات قابل بازگشت خودکار نیست.`)) return;
  try {
    await api(`${API_ROOT}/episodes/${encodeURIComponent(episode.episodeCode)}`, {
      method: 'DELETE',
      body: JSON.stringify({ sourceVersion: episode.sourceVersion }),
    });
    await loadEpisodes();
    showToast('قسمت حذف شد.');
  } catch (error) {
    reportApiError(error, 'حذف قسمت انجام نشد.');
  }
}

async function deleteEpisodeFromEditor() {
  if (!selectedEpisodeSource || !hasPermission('catalog.metadata.write')) return;
  const title = selectedEpisodeSource.episodeTitle || selectedEpisodeSource.episodeCode;
  if (!window.confirm(`قسمت «${title}» به‌طور کامل حذف شود؟`)) return;
  const button = $('#episode-edit-delete');
  setBusy(button, true);
  try {
    await api(`${API_ROOT}/episodes/${encodeURIComponent(selectedEpisodeSource.episodeCode)}`, {
      method: 'DELETE',
      body: JSON.stringify({ sourceVersion: selectedEpisodeSource.sourceVersion }),
    });
    $('#episode-edit-dialog').close();
    selectedEpisodeSource = null;
    await loadEpisodes();
    showToast('قسمت حذف شد.');
  } catch (error) {
    setText($('#episode-edit-message'), error.message || 'حذف قسمت انجام نشد.');
  } finally {
    setBusy(button, false);
  }
}

async function loadReconciliationReport() {
  const button = elements.reconciliationButton;
  const output = elements.reconciliationOutput;
  const previousText = button.textContent;
  button.disabled = true;
  button.textContent = 'در حال تطبیق Sheets و Firestore…';
  output.hidden = false;
  output.textContent = 'گزارش در حال آماده‌سازی است…';

  const fa = (value) => Number(value || 0).toLocaleString('fa-IR');
  const appendSamples = (lines, title, samples, formatter) => {
    if (!Array.isArray(samples) || samples.length === 0) return;
    lines.push('', `${title}:`);
    samples.forEach((sample) => lines.push(`• ${formatter(sample)}`));
  };

  try {
    const { body } = await api(`${API_ROOT}/diagnostics/reconciliation`);
    const summary = body.summary || {};
    const sheets = body.sheets || {};
    const metadata = body.metadata || {};
    const taxonomy = body.taxonomy || {};
    const issues = body.issues || {};
    const lines = [
      'گزارش تطبیق داده‌ها · فقط‌خواندنی',
      `زمان اجرا: ${body.generatedAt ? new Date(body.generatedAt).toLocaleString('fa-IR') : 'نامشخص'}`,
      '',
      'منبع Sheets',
      `ردیف‌های خوانده‌شده: ${fa(summary.sourceRows)}`,
      `ردیف‌های معتبرِ نگاشت‌شده: ${fa(summary.mappedSourceRows)}`,
      `رکوردهای یکتای منبع: ${fa(summary.uniqueSourceRecords)}`,
      `ردیف‌های خالیِ نادیده‌گرفته‌شده: ${fa(summary.blankRowsIgnored)}`,
      `ردیف‌های قسمت که جداگانه بررسی می‌شوند: ${fa(summary.episodeRowsExcluded)}`,
      `ردیف‌های ناقص: ${fa(summary.invalidSourceRows)}`,
      `شناسه‌های تکراری: ${fa(summary.duplicateSourceIds)}`,
      '',
      'فرادادهٔ Firestore',
      `کل اسناد معتبر: ${fa(summary.metadataRecords)}`,
      `دارای تطبیق با منبع: ${fa(summary.matchedMetadata)}`,
      `محتواهای فاقد فراداده: ${fa(summary.missingMetadata)}`,
      `فراداده‌های بدون محتوای متناظر: ${fa(summary.orphanedMetadata)}`,
      `اعتبارسنجی ساختار فراداده: ${metadata.validation === 'passed' ? 'موفق' : 'نامشخص'}`,
      '',
      'ارجاع‌ها و وضعیت انتشار',
      `ارجاع‌های نامعتبر taxonomy: ${fa(summary.taxonomyReferenceIssues)}`,
      `مورد منتشرشده بدون تأیید: ${fa(summary.inconsistentPublication)}`,
      `کل یافته‌ها: ${fa(summary.totalFindings)}`,
      `دسته‌بندی‌ها: ${fa(taxonomy.categories)} · کشورها: ${fa(taxonomy.countries)} · ژانرها: ${fa(taxonomy.genres)}`,
      '',
      'تفکیک شیت‌ها',
    ];

    Object.entries(sheets).forEach(([name, stats]) => {
      lines.push(
        `${name}: ${fa(stats.mappedRows)} معتبر، ${fa(stats.invalidRows)} ناقص، ${fa(stats.duplicateIdentityRows)} تکراری، ${fa(stats.blankRowsIgnored)} خالی، ${fa(stats.episodeRowsExcluded)} قسمت`,
      );
    });

    appendSamples(lines, 'ردیف‌های ناقص منبع', issues.invalidSourceRows, (sample) =>
      `${sample.sheetName}، ردیف ${fa(sample.rowNumber)}، ${sample.fieldName || sample.validationIssue}`);
    appendSamples(lines, 'شناسه‌های تکراری منبع', issues.duplicateSourceIds, (sample) =>
      `${sample.contentId} · ${sample.sheetName}، ردیف ${fa(sample.rowNumber)}`);
    appendSamples(lines, 'محتواهای فاقد فراداده', issues.missingMetadata, (sample) =>
      `${sample.contentId} · ${sample.sheetName}، ردیف ${fa(sample.rowNumber)}`);
    appendSamples(lines, 'فراداده‌های سرگردان', issues.orphanedMetadata, (sample) =>
      sample.contentId);
    appendSamples(lines, 'ارجاع‌های نامعتبر taxonomy', issues.taxonomyReferences, (sample) =>
      `${sample.contentId} · ${sample.taxonomyType}:${sample.termId} · ${sample.reason}`);
    appendSamples(lines, 'انتشار ناسازگار', issues.inconsistentPublication, (sample) =>
      `${sample.contentId} · تأیید: ${sample.approvalStatus} · انتشار: ${sample.publicationStatus}`);

    const truncated = Object.values(body.samplesTruncated || {}).some(Boolean);
    if (truncated) lines.push('', 'توجه: نمونه‌ها برای هر گروه حداکثر به ۲۵ مورد محدود شده‌اند؛ شمارنده‌ها کامل هستند.');
    lines.push('', 'این گزارش هیچ ردیف یا سندی را ایجاد، ویرایش یا حذف نمی‌کند.');
    output.textContent = lines.join('\n');
    button.textContent = 'به‌روزرسانی گزارش';
    clearGlobalMessage();
  } catch (error) {
    reportApiError(error, 'گزارش تطبیق داده‌ها در دسترس نیست.');
    output.textContent = error.message || 'گزارش تطبیق انجام نشد.';
    button.textContent = 'تلاش دوباره';
  } finally {
    button.disabled = false;
    if (!output.textContent) button.textContent = previousText;
  }
}

async function loadSourceDiagnostics(output, button) {
  setBusy(button, true);
  button.textContent = 'در حال بررسی شیت‌ها…';
  try {
    const { body } = await api(`${API_ROOT}/diagnostics/source-rows`);
    const rows = Array.isArray(body.data) ? body.data : [];
    const meta = body.meta || {};
    const lines = [
      `تعداد کل ردیف‌های نامعتبر: ${Number(meta.total || 0).toLocaleString('fa-IR')}`,
      `سینمایی: ${Number(meta.bySheet?.['سینمایی'] || 0).toLocaleString('fa-IR')} · سریال: ${Number(meta.bySheet?.['سریال'] || 0).toLocaleString('fa-IR')}`,
      'شناسه‌های جایگزین فقط برای بررسی نمایش داده می‌شوند؛ این گزارش هیچ داده‌ای را تغییر نمی‌دهد.',
    ];
    rows.forEach((row) => {
      const candidates = Object.entries(row.codeCandidates || {})
        .map(([field, value]) => `${field}=${value}`)
        .join(' | ') || 'هیچ شناسهٔ جایگزینی پیدا نشد';
      const present = row.otherContentFieldsPresent?.join('، ') || '—';
      lines.push(`• ${row.sheetName} · ردیف ${row.rowNumber} · ${row.fieldName || row.validationIssue} · عنوان: ${row.titlePresent ? 'دارد' : 'خالی'} · ${candidates} · فیلدهای دیگر: ${present}`);
    });
    if (meta.truncated) lines.push('گزارش به ۵۰۰ ردیف محدود شده است.');
    output.textContent = lines.join('\n');
    output.hidden = false;
    button.textContent = 'به‌روزرسانی گزارش';
  } catch (error) {
    reportApiError(error);
    button.textContent = 'تلاش دوباره';
  } finally {
    setBusy(button, false);
  }
}

async function loadContent() {
  const button = $('#content-search-button');
  setBusy(button, true);
  try {
    if (!contentFilterOptionsLoaded) {
      await loadContentFilterOptions();
      contentFilterOptionsLoaded = true;
    }
    const { body } = await api(`${API_ROOT}/items?${contentQuery()}`);
    currentItems = body.data;
    const visibleIds = new Set(currentItems.map((item) => item.id));
    for (const id of selectedContentIds) if (!visibleIds.has(id)) selectedContentIds.delete(id);
    contentTotal = body.meta.total;
    contentStats = body.meta.stats;
    const invalidSourceRows = Number(body.meta.invalidSourceRows) || 0;
    elements.contentSourceWarning.replaceChildren();
    elements.contentSourceWarning.hidden = invalidSourceRows === 0;
    if (invalidSourceRows > 0) {
      const message = document.createElement('span');
      message.textContent = `هشدار: ${invalidSourceRows.toLocaleString('fa-IR')} ردیف نامعتبر از شیت نادیده گرفته شد. شناسه‌های جایگزین را در گزارش زیر بررسی کن.`;
      const detailsButton = document.createElement('button');
      detailsButton.type = 'button';
      detailsButton.className = 'button button-small button-secondary';
      detailsButton.textContent = 'مشاهدهٔ جزئیات ردیف‌ها';
      const output = document.createElement('pre');
      output.className = 'fine-print';
      output.hidden = true;
      detailsButton.addEventListener('click', () => void loadSourceDiagnostics(output, detailsButton));
      elements.contentSourceWarning.append(message, detailsButton, output);
    }
    renderContentRows(currentItems);
    updateBulkControls();
    setText(elements.contentCount, `${contentTotal.toLocaleString('fa-IR')} مورد`);
    setText(elements.contentPage, `صفحهٔ ${body.meta.page.toLocaleString('fa-IR')}`);
    elements.contentPrev.disabled = contentPage <= 1;
    elements.contentNext.disabled = contentPage * 20 >= contentTotal;
    clearGlobalMessage();
  } catch (error) { reportApiError(error); }
  finally { setBusy(button, false); }
}

function selectedValues(select) {
  return [...select.selectedOptions].map((option) => option.value);
}

function populateMultiSelect(select, terms, selected = []) {
  select.replaceChildren();
  terms.filter((term) => term.enabled || selected.includes(term.id)).forEach((term) => {
    const option = document.createElement('option');
    option.value = term.id;
    option.textContent = term.enabled ? term.labelFa : `${term.labelFa} (غیرفعال)`;
    option.selected = selected.includes(term.id);
    select.append(option);
  });
}

function setDialogMessage(message, tone = 'neutral') {
  setText(elements.dialogMessage, message);
  elements.dialogMessage.dataset.tone = tone;
  elements.dialogMessage.hidden = false;
}

function permissionControls() {
  elements.metadataSave.hidden = !hasPermission('catalog.metadata.write');
  $('#approval-actions').hidden = !hasPermission('catalog.content.approve');
  $('#publication-actions').hidden = !hasPermission('catalog.content.publish');
}

function splitSourceMultiValue(value) {
  return [...new Set(String(value ?? '').normalize('NFC').split(/[،,;؛|\n]+/).map((part) => part.trim()).filter(Boolean))];
}

function renderSheetFields(container, headers, record = {}, { create = false, fieldOptions = {} } = {}) {
  container.replaceChildren();
  headers.forEach((header) => {
    const normalizedHeader = String(header).normalize('NFC').trim();
    const value = record[header] == null ? '' : String(record[header]);
    const configuredOptions = Array.isArray(fieldOptions[header]) ? fieldOptions[header] : null;
    const label = document.createElement('label');
    label.textContent = header;
    if (normalizedHeader === 'ژانر') {
      const selected = splitSourceMultiValue(value);
      const options = [...new Set([...(configuredOptions || []), ...selected]
        .map((option) => String(option).trim()).filter(Boolean))];
      const group = document.createElement('fieldset');
      group.className = 'source-genre-options';
      group.dataset.sourceHeader = header;
      group.setAttribute('aria-label', header);
      options.forEach((optionValue) => {
        const optionLabel = document.createElement('label');
        optionLabel.className = 'check-label';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = optionValue;
        checkbox.checked = selected.includes(optionValue);
        checkbox.dataset.genreOption = 'true';
        optionLabel.append(checkbox, document.createTextNode(optionValue));
        group.append(optionLabel);
      });
      label.append(group);
      container.append(label);
      return;
    }
    const dropdownField = /^(نوع|سازنده|زبان|پیشنهادی)$/.test(normalizedHeader);
    const options = dropdownField
      ? (configuredOptions || (normalizedHeader === 'نوع' ? ['سینمایی', 'سریال'] : normalizedHeader === 'سازنده'
        ? ['ایران', 'آمریکا', 'کره جنوبی', 'ژاپن', 'هند', 'مصر', 'اسپانیا'] : []))
      : [];
    let control;
    if (dropdownField) {
      control = document.createElement('select');
      control.append(new Option('انتخاب کنید', ''));
      const values = [...new Set(options.map((option) => String(option).trim()).filter(Boolean))];
      if (value && !values.includes(value)) values.unshift(value);
      values.forEach((optionValue) => control.append(new Option(optionValue, optionValue)));
      control.value = value;
    } else {
      const longField = value.length > 120 || /خلاصه|توضیح|شرح|بازیگران|توضیحات|داستان/i.test(header);
      control = document.createElement(longField ? 'textarea' : 'input');
      if (longField) control.rows = 4;
      else control.type = 'text';
      control.value = value;
    }
    control.maxLength = 20000;
    control.dataset.sourceHeader = header;
    control.setAttribute('aria-label', header);
    if (['کد سیستم', 'کد سریال', 'اسم فیلم'].includes(normalizedHeader) ||
        (create && normalizedHeader === 'سازنده')) control.required = true;
    if (/Telegram|File ID|URL|لینک|شناسه|کد/i.test(header)) control.dir = 'ltr';
    label.append(control);
    container.append(label);
  });
}

function readSheetFields(container, { create = false } = {}) {
  const fields = {};
  container.querySelectorAll('[data-source-header]').forEach((control) => {
    const header = control.dataset.sourceHeader;
    if (control.matches('fieldset.source-genre-options')) {
      fields[header] = [...control.querySelectorAll('input[data-genre-option]:checked')]
        .map((checkbox) => checkbox.value).join('، ');
    } else {
      fields[header] = control.value;
    }
  });
  return fields;
}

function renderSourceForm(source) {
  selectedSource = source || null;
  const form = $('#source-form');
  if (!source || !hasPermission('catalog.metadata.write')) {
    form.hidden = true;
    return;
  }
  renderSheetFields($('#source-fields'), source.headers, source.record, { fieldOptions: source.fieldOptions || {} });
  $('#source-delete').hidden = !hasPermission('catalog.metadata.write');
  $('#source-delete').textContent = selectedItem?.kind === 'series'
    ? 'حذف کامل سریال و تمام قسمت‌ها' : 'حذف کامل عنوان';
  form.hidden = false;
}

async function deleteSelectedContentSource() {
  if (!selectedItem || !selectedSource || !hasPermission('catalog.metadata.write')) return;
  const item = selectedItem;
  const seriesWarning = item.kind === 'series'
    ? '\nتمام قسمت‌های ثبت‌شده برای این سریال نیز حذف خواهند شد.'
    : '';
  if (!window.confirm(`عنوان «${item.title}» به‌طور کامل از شیت حذف شود؟${seriesWarning}\nوضعیت و فرادادهٔ وابسته نیز حذف می‌شود. این عملیات قابل بازگشت خودکار نیست.`)) return;

  const button = $('#source-delete');
  setBusy(button, true);
  try {
    const { body } = await api(`${API_ROOT}/items/${encodeURIComponent(item.id)}/source`, {
      method: 'DELETE',
      body: JSON.stringify({ sourceVersion: selectedSource.sourceVersion }),
    });
    elements.contentDialog.close();
    selectedContentIds.delete(item.id);
    selectedItem = null;
    selectedSource = null;
    await loadContent();
    void loadOverview();
    void loadEpisodes();
    showToast(item.kind === 'series'
      ? `سریال و ${Number(body.data.deletedEpisodes || 0).toLocaleString('fa-IR')} قسمت وابسته حذف شدند.`
      : 'عنوان سینمایی به‌طور کامل حذف شد.');
  } catch (error) {
    reportApiError(error, 'حذف کامل عنوان انجام نشد.');
  } finally {
    setBusy(button, false);
  }
}

async function saveSourceItem(event) {
  event.preventDefault();
  if (!selectedItem || !selectedSource || !hasPermission('catalog.metadata.write')) return;
  const fields = readSheetFields($('#source-fields'));
  const button = $('#source-save');
  setBusy(button, true);
  try {
    const result = await api(API_ROOT + '/items/' + encodeURIComponent(selectedItem.id) + '/source', {
      method: 'PUT',
      body: JSON.stringify({ sourceVersion: selectedSource.sourceVersion, fields }),
    });
    const previousId = selectedItem.id;
    selectedSource = result.body.data;
    if (selectedSource.id !== previousId) {
      elements.contentDialog.close();
      selectedItem = null;
      selectedSource = null;
      await loadContent();
      const updatedItem = currentItems.find((item) => item.id === result.body.data.id);
      if (updatedItem) await openContent(updatedItem);
      showToast('کد سیستم تغییر کرد و وضعیت و فرادادهٔ قبلی حفظ شد.');
    } else {
      renderSourceForm(selectedSource);
      await loadContent();
      showToast('تمام ستون‌های ویرایش‌شده در Google Sheets ذخیره شدند.');
    }
  } catch (error) {
    if (error.status === 412) {
      await refreshSelectedContent('ردیف در Google Sheets تغییر کرده است؛ اطلاعات تازه بارگذاری شد و تغییر شما ذخیره نشد.');
      showToast('تعارض نسخه؛ اطلاعات را بازبینی و دوباره ذخیره کنید.', 'error');
    } else reportApiError(error);
  } finally { setBusy(button, false); }
}

async function openSourceCreate(kind) {
  if (!hasPermission('catalog.metadata.write')) return;
  creatingSourceKind = kind;
  const title = kind === 'movie' ? 'افزودن فیلم سینمایی' : 'افزودن سریال';
  setText($('#source-create-title'), title);
  try {
    const { body } = await api(`${API_ROOT}/source-schema/${kind}`);
    renderSheetFields($('#source-create-fields'), body.data.headers, {}, { create: true, fieldOptions: body.data.fieldOptions || {} });
    $('#source-create-dialog').showModal();
  } catch (error) { reportApiError(error); }
}

async function createSourceItem(event) {
  event.preventDefault();
  if (!creatingSourceKind || !hasPermission('catalog.metadata.write')) return;
  const fields = readSheetFields($('#source-create-fields'), { create: true });
  const button = $('#source-create-save');
  setBusy(button, true);
  try {
    const { body } = await api(`${API_ROOT}/items/source`, {
      method: 'POST',
      body: JSON.stringify({ kind: creatingSourceKind, fields }),
    });
    $('#source-create-dialog').close();
    creatingSourceKind = null;
    let metadataReady = true;
    try {
      await api(`${API_ROOT}/items/${encodeURIComponent(body.data.id)}/metadata`, {
        method: 'PUT',
        headers: { 'If-None-Match': '*' },
        body: JSON.stringify({
          contentId: body.data.id, approvalStatus: 'pending', publicationStatus: 'draft',
          countryIds: [], genreIds: [],
        }),
      });
    } catch (metadataError) {
      metadataReady = false;
      reportApiError(metadataError, 'رکورد در شیت ثبت شد، اما ایجاد فرادادهٔ اولیه انجام نشد.');
    }
    contentPage = 1;
    elements.contentKind.value = body.data.kind;
    await loadContent();
    showToast(metadataReady
      ? 'عنوان در شیت و فهرست مدیریتی ثبت شد؛ وضعیت اولیه در انتظار تأیید و پیش‌نویس است.'
      : 'عنوان در شیت ثبت شد؛ فرادادهٔ اولیه را از پنجرهٔ مدیریت تکمیل کنید.',
      metadataReady ? 'success' : 'error');
    const created = currentItems.find((item) => item.id === body.data.id);
    if (created) await openContent(created);
  } catch (error) {
    if (error.status === 409) setGlobalMessage('کد سیستم تکراری است؛ یک شناسهٔ یکتا وارد کنید.');
    else reportApiError(error);
  } finally { setBusy(button, false); }
}

function renderSelectedContent() {
  if (!selectedItem) return;
  setText($('#dialog-kind'), selectedItem.kind === 'movie' ? 'سینمایی' : 'سریال');
  setText($('#dialog-title'), selectedItem.title);
  setText($('#dialog-code'), selectedItem.systemCode);
  setText($('#dialog-year'), yearLabel(selectedItem));
  setText($('#dialog-approval'), STATUS_LABELS[selectedMetadata?.approvalStatus] || 'نامشخص');
  setText($('#dialog-publication'), STATUS_LABELS[selectedMetadata?.publicationStatus] || 'نامشخص');
  const series = selectedItem.seriesMetadata || {};
  setText($('#dialog-series'), selectedItem.kind === 'series'
    ? `فصل و قسمت: ${series.seasonsAndEpisodes || 'ثبت نشده'}${series.isOngoing ? ' · در حال پخش' : ''}`
    : '');
  setText($('#dialog-synopsis'), selectedItem.synopsis || 'خلاصه‌ای ثبت نشده است.');
  setText($('#dialog-cast'), selectedItem.cast ? `بازیگران: ${selectedItem.cast}` : '');
  populateMultiSelect(elements.metadataCountries, countryTerms, selectedMetadata?.countryIds || []);
  populateMultiSelect(elements.metadataGenres, genreTerms, selectedMetadata?.genreIds || []);
  populateMultiSelect(elements.metadataCategories, categoryTerms, selectedMetadata?.categoryIds || []);
  permissionControls();
  if (selectedSource) renderSourceForm(selectedSource);
}

async function openContent(item, notice) {
  selectedItem = item;
  selectedSource = null;
  selectedMetadata = {
    contentId: item.id,
    approvalStatus: 'pending',
    publicationStatus: 'draft',
    countryIds: [],
    genreIds: [],
  };
  selectedEtag = null;
  elements.dialogMessage.hidden = true;
  try {
    const [metadataResult, countriesResult, genresResult, categoriesResult, sourceResult] = await Promise.all([
      api(`${API_ROOT}/items/${encodeURIComponent(item.id)}/metadata`),
      api(`${API_ROOT}/taxonomies/country`),
      api(`${API_ROOT}/taxonomies/genre`),
      api(`${API_ROOT}/categories`),
      hasPermission('catalog.metadata.write') ? api(`${API_ROOT}/items/${encodeURIComponent(item.id)}/source`) : Promise.resolve(null),
    ]);
    selectedMetadata = metadataResult.body.data;
    selectedEtag = metadataResult.etag;
    countryTerms = countriesResult.body.data;
    genreTerms = genresResult.body.data;
    categoryTerms = categoriesResult.body.data;
    selectedSource = sourceResult?.body?.data || null;
  } catch (error) {
    if (error.status === 404) {
      try {
        const [countriesResult, genresResult, categoriesResult] = await Promise.all([
          api(`${API_ROOT}/taxonomies/country`), api(`${API_ROOT}/taxonomies/genre`),
          api(`${API_ROOT}/categories`),
        ]);
        countryTerms = countriesResult.body.data;
        genreTerms = genresResult.body.data;
        categoryTerms = categoriesResult.body.data;
        if (hasPermission('catalog.metadata.write')) {
          try {
            const sourceResult = await api(`${API_ROOT}/items/${encodeURIComponent(item.id)}/source`);
            selectedSource = sourceResult.body.data;
          } catch (sourceError) { reportApiError(sourceError); }
        }
      } catch (taxonomyError) { reportApiError(taxonomyError); return; }
      if (notice) setDialogMessage(notice, 'warning');
    } else { reportApiError(error); return; }
  }
  renderSelectedContent();
  elements.contentDialog.showModal();
}

async function refreshSelectedContent(message) {
  const item = selectedItem;
  if (!item) return;
  await openContent(item, message);
}

async function saveContentMetadata(event) {
  event.preventDefault();
  if (!selectedItem || !hasPermission('catalog.metadata.write')) return;
  const button = elements.metadataSave;
  const body = {
    contentId: selectedItem.id,
    approvalStatus: selectedMetadata.approvalStatus || 'pending',
    publicationStatus: selectedMetadata.publicationStatus || 'draft',
    countryIds: selectedValues(elements.metadataCountries),
    genreIds: selectedValues(elements.metadataGenres),
    categoryIds: selectedValues(elements.metadataCategories),
  };
  if (body.categoryIds.length > 20) {
    setDialogMessage('حداکثر ۲۰ دسته‌بندی مستقیم قابل انتخاب است.', 'error');
    return;
  }
  setBusy(button, true);
  try {
    const result = await api(`${API_ROOT}/items/${encodeURIComponent(selectedItem.id)}/metadata`, {
      method: 'PUT',
      headers: selectedEtag ? { 'If-Match': selectedEtag } : { 'If-None-Match': '*' },
      body: JSON.stringify(body),
    });
    selectedMetadata = result.body.data;
    selectedEtag = result.etag;
    showToast('فراداده ذخیره شد.');
    await refreshSelectedContent();
    await loadContent();
  } catch (error) {
    if (error.status === 412) {
      await refreshSelectedContent('نسخه تغییر کرده بود. دادهٔ تازه بارگذاری شد؛ تغییر خودکار انجام نشد.');
      showToast('تعارض نسخه؛ داده را بازبینی و دوباره ذخیره کنید.', 'error');
    } else reportApiError(error);
  } finally { setBusy(button, false); }
}

async function updateItemStatus(kind, value) {
  if (!selectedItem || !selectedEtag) {
    setDialogMessage('ابتدا فرادادهٔ پایه را ذخیره کنید.', 'warning');
    return;
  }
  const permission = kind === 'approval' ? 'catalog.content.approve' : 'catalog.content.publish';
  if (!hasPermission(permission)) return;
  const verb = kind === 'approval' ? 'تغییر وضعیت تأیید' : 'تغییر وضعیت انتشار';
  if (!window.confirm(`${verb} برای «${selectedItem.title}» انجام شود؟`)) return;
  const group = $(`#${kind}-actions`);
  $$('.button', group).forEach((button) => { button.disabled = true; });
  try {
    const result = await api(`${API_ROOT}/items/${encodeURIComponent(selectedItem.id)}/${kind}`, {
      method: 'PATCH',
      headers: { 'If-Match': selectedEtag },
      body: JSON.stringify({ [`${kind}Status`]: value }),
    });
    selectedMetadata = result.body.data;
    selectedEtag = result.etag;
    renderSelectedContent();
    showToast('وضعیت ذخیره شد.');
    await loadContent();
  } catch (error) {
    if (error.status === 412) {
      await refreshSelectedContent('نسخه تغییر کرده بود. رکورد تازه بارگذاری شد؛ عملیات تکرار نشد.');
      showToast('تعارض نسخه؛ وضعیت تازه را بررسی کنید.', 'error');
    } else reportApiError(error);
  } finally { $$('.button', group).forEach((button) => { button.disabled = false; }); }
}

function makeRecordButton(primary, secondary, onClick, onDelete) {
  const record = document.createElement('div');
  record.className = 'record-button';
  const details = document.createElement('div');
  details.className = 'record-details';
  const title = document.createElement('strong');
  title.textContent = primary;
  const detail = document.createElement('span');
  detail.textContent = secondary;
  details.append(title, detail);
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'button button-small button-secondary record-edit';
  edit.textContent = 'ویرایش';
  edit.addEventListener('click', onClick);
  record.append(details, edit);
  if (typeof onDelete === 'function') {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-small button-danger record-delete';
    remove.textContent = 'حذف';
    remove.addEventListener('click', onDelete);
    record.append(remove);
  }
  return record;
}

async function loadCategories() {
  try {
    const { body } = await api(`${API_ROOT}/categories`);
    categoryTerms = Array.isArray(body.data) ? body.data : [];
    const list = elements.categoryList;
    list.replaceChildren();
    if (!body.data.length) {
      list.append(emptyMessage('دسته‌ای وجود ندارد. برای ساخت، دکمهٔ دستهٔ جدید را بزنید.'));
      return;
    }
    body.data.forEach((category) => {
      list.append(makeRecordButton(
        category.localizedTitle.fa || category.slug,
        `${category.slug} · ${category.enabled ? 'فعال' : 'غیرفعال'}`,
        () => void editCategory(category.id),
        () => void deleteCategory(category.id),
      ));
    });
    clearGlobalMessage();
  } catch (error) { reportApiError(error); }
}

function emptyMessage(message) {
  const paragraph = document.createElement('p');
  paragraph.className = 'empty-message';
  paragraph.textContent = message;
  return paragraph;
}

function clearCategoryForm() {
  elements.categoryForm.reset();
  selectedCategory = { id: null, etag: null };
  $('#category-id').disabled = false;
  $('#category-form-title').textContent = 'دستهٔ جدید';
  $('#category-enabled').checked = true;
  $('#category-sort').value = '0';
  $('#category-mode').value = 'dynamic';
  $('#filter-conditions').replaceChildren();
  $('#category-other-titles').replaceChildren();
  $('#category-filter-json').value = '';
  $('#category-advanced').hidden = true;
  $('#category-filter-warning').hidden = true;
}

function addLocalizedTitle(locale = '', title = '') {
  const row = document.createElement('div');
  row.className = 'localized-row';
  const localeInput = document.createElement('input');
  localeInput.value = locale;
  localeInput.maxLength = 5;
  localeInput.pattern = '[a-z]{2}(-[A-Z]{2})?';
  localeInput.placeholder = 'مثلاً tr یا en-US';
  localeInput.dir = 'ltr';
  localeInput.setAttribute('aria-label', 'کد زبان');
  const titleInput = document.createElement('input');
  titleInput.value = title;
  titleInput.maxLength = 160;
  titleInput.placeholder = 'عنوان ترجمه‌شده';
  titleInput.setAttribute('aria-label', 'عنوان ترجمه‌شده');
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-button';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'حذف ترجمه');
  remove.addEventListener('click', () => row.remove());
  row.append(localeInput, titleInput, remove);
  $('#category-other-titles').append(row);
  return row;
}

function openNewCategory() {
  clearCategoryForm();
  elements.categoryForm.hidden = false;
  void loadTaxonomyOptions();
}

async function editCategory(id) {
  try {
    const result = await api(`${API_ROOT}/categories/${encodeURIComponent(id)}`);
    const category = result.body.data;
    selectedCategory = { id, etag: result.etag };
    elements.categoryForm.reset();
    elements.categoryForm.hidden = false;
    $('#category-id').value = id;
    $('#category-id').disabled = true;
    $('#category-title-fa').value = category.localizedTitle.fa || '';
    $('#category-title-en').value = category.localizedTitle.en || '';
    $('#category-other-titles').replaceChildren();
    Object.entries(category.localizedTitle)
      .filter(([locale]) => !['fa', 'en'].includes(locale))
      .forEach(([locale, title]) => addLocalizedTitle(locale, title));
    $('#category-slug').value = category.slug;
    $('#category-sort').value = String(category.sortOrder ?? 0);
    $('#category-mode').value = category.mode || 'dynamic';
    $('#category-enabled').checked = category.enabled;
    $('#category-form-title').textContent = `ویرایش ${category.localizedTitle.fa || category.slug}`;
    await loadTaxonomyOptions();
    if (category.filters) setCategoryFilter(category.filters);
  } catch (error) { reportApiError(error); }
}

async function loadTaxonomyOptions() {
  try {
    const [countries, genres] = await Promise.all([
      api(`${API_ROOT}/taxonomies/country`), api(`${API_ROOT}/taxonomies/genre`),
    ]);
    countryTerms = countries.body.data;
    genreTerms = genres.body.data;
  } catch (error) { reportApiError(error); }
}

function addFilterCondition(condition = {}) {
  const row = document.createElement('div');
  row.className = 'filter-row';
  const field = document.createElement('select');
  field.setAttribute('aria-label', 'فیلد فیلتر');
  [['kind', 'نوع محتوا'], ['countryIds', 'کشور'], ['genreIds', 'ژانر'], ['releaseYear', 'سال انتشار']]
    .forEach(([value, label]) => field.add(new Option(label, value)));
  field.value = condition.field || 'kind';
  const operator = document.createElement('select');
  operator.setAttribute('aria-label', 'عملگر فیلتر');
  const value = document.createElement('select');
  value.setAttribute('aria-label', 'مقدار فیلتر');
  const number = document.createElement('input');
  number.type = 'number';
  number.min = '1800';
  number.max = '3000';
  number.placeholder = 'سال';
  number.setAttribute('aria-label', 'سال فیلتر');
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-button';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'حذف شرط');
  remove.addEventListener('click', () => row.remove());

  function refreshOptions() {
    operator.replaceChildren();
    value.replaceChildren();
    const options = field.value === 'kind'
      ? [['eq', '=']]
      : field.value === 'countryIds' || field.value === 'genreIds'
        ? [['contains', 'شامل']]
        : [['eq', '='], ['gte', 'بزرگ‌تر/مساوی'], ['lte', 'کوچک‌تر/مساوی']];
    options.forEach(([v, label]) => operator.add(new Option(label, v)));
    if (field.value === 'kind') {
      value.add(new Option('سینمایی', 'movie'));
      value.add(new Option('سریال', 'series'));
    } else if (field.value === 'countryIds' || field.value === 'genreIds') {
      const terms = field.value === 'countryIds' ? countryTerms : genreTerms;
      terms.filter((term) => term.enabled).forEach((term) => value.add(new Option(term.labelFa, term.id)));
    }
    value.hidden = field.value === 'releaseYear';
    number.hidden = field.value !== 'releaseYear';
    operator.value = condition.op || operator.options[0]?.value;
    if (field.value === 'releaseYear') number.value = condition.value ?? '';
    else if (condition.value !== undefined) value.value = String(condition.value);
  }
  field.addEventListener('change', () => { condition = {}; refreshOptions(); });
  refreshOptions();
  row.append(field, operator, value, number, remove);
  row.readCondition = () => ({
    field: field.value,
    op: operator.value,
    value: field.value === 'releaseYear' ? Number(number.value) : value.value,
  });
  $('#filter-conditions').append(row);
}

function getSimpleConditions(filter) {
  if (!filter) return [];
  const expressions = Array.isArray(filter.all) && Object.keys(filter).length === 1 ? filter.all : [filter];
  if (expressions.some((item) => !item || typeof item !== 'object' || Array.isArray(item) ||
      Object.hasOwn(item, 'all') || Object.hasOwn(item, 'any'))) return null;
  return expressions;
}

function setCategoryFilter(filter) {
  const conditions = getSimpleConditions(filter);
  $('#filter-conditions').replaceChildren();
  if (conditions) {
    conditions.forEach((condition) => addFilterCondition(condition));
    return;
  }
  $('#category-advanced').hidden = false;
  $('#category-filter-warning').hidden = false;
  $('#category-filter-json').value = JSON.stringify(filter, null, 2);
}

function categoryFilters() {
  if (!$('#category-advanced').hidden) {
    const value = JSON.parse($('#category-filter-json').value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('فیلتر JSON باید یک شیء باشد.');
    return value;
  }
  const conditions = $$('.filter-row', $('#filter-conditions')).map((row) => row.readCondition());
  if (conditions.some((item) => item.field === 'releaseYear' && !Number.isInteger(item.value))) {
    throw new Error('سال فیلتر را وارد کنید.');
  }
  return conditions.length === 0 ? undefined : conditions.length === 1 ? conditions[0] : { all: conditions };
}

async function saveCategory(event) {
  event.preventDefault();
  if (!hasPermission('catalog.categories.manage')) return;
  const id = $('#category-id').value.trim();
  const localizedTitle = { fa: $('#category-title-fa').value.trim() };
  if ($('#category-title-en').value.trim()) localizedTitle.en = $('#category-title-en').value.trim();
  const otherTitles = $$('.localized-row', $('#category-other-titles'));
  for (const row of otherTitles) {
    const locale = $('input[aria-label="کد زبان"]', row).value.trim();
    const title = $('input[aria-label="عنوان ترجمه‌شده"]', row).value.trim();
    if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(locale) || !title || Object.hasOwn(localizedTitle, locale)) {
      setGlobalMessage('کد زبان باید یکتا و از قالب دوحرفی مجاز پیروی کند و عنوان خالی نباشد.');
      return;
    }
    localizedTitle[locale] = title;
  }
  const body = {
    slug: $('#category-slug').value.trim(),
    localizedTitle,
    enabled: $('#category-enabled').checked,
    sortOrder: Number($('#category-sort').value),
    mode: $('#category-mode').value,
  };
  try {
    const filters = categoryFilters();
    if (filters !== undefined) body.filters = filters;
  } catch (error) {
    setGlobalMessage(error.message);
    return;
  }
  const button = $('button[type="submit"]', elements.categoryForm);
  setBusy(button, true);
  try {
    await api(`${API_ROOT}/categories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: selectedCategory.etag ? { 'If-Match': selectedCategory.etag } : { 'If-None-Match': '*' },
      body: JSON.stringify(body),
    });
    elements.categoryForm.hidden = true;
    await loadCategories();
    showToast('دسته‌بندی ذخیره شد.');
  } catch (error) {
    if (error.status === 412) {
      showToast('تعارض نسخه؛ دسته را دوباره باز و بررسی کنید.', 'error');
      await loadCategories();
    } else reportApiError(error);
  } finally { setBusy(button, false); }
}

async function deleteCategory(id) {
  if (!hasPermission('catalog.categories.manage')) return;
  if (!window.confirm(`دسته‌بندی «${id}» برای همیشه حذف شود؟ اگر به محتوایی اختصاص داشته باشد، حذف انجام نمی‌شود.`)) return;
  try {
    const current = await api(`${API_ROOT}/categories/${encodeURIComponent(id)}`);
    await api(`${API_ROOT}/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { 'If-Match': current.etag },
    });
    elements.categoryForm.hidden = true;
    await loadCategories();
    showToast('دسته‌بندی حذف شد.');
  } catch (error) {
    if (error.status === 409) showToast('این دسته‌بندی هنوز به محتوا متصل است و حذف نشد.', 'error');
    else if (error.status === 412) showToast('دسته‌بندی هم‌زمان تغییر کرده؛ فهرست را تازه‌سازی کنید.', 'error');
    else reportApiError(error);
  }
}

function renderCountryTaxonomySeedPlan(report) {
  const counts = report?.counts || {};
  countrySeedPlanHash = typeof report?.planHash === 'string' ? report.planHash : null;
  countrySeedPlanReport = report || null;
  const lines = [
    'وضعیت: پیش‌نمایش فقط‌خواندنی؛ هیچ داده‌ای تغییر نکرده است.',
    `کشورها: ${counts.createTerms || 0} ایجاد · ${counts.updateTerms || 0} اصلاح · ${counts.alreadyPresentTerms || 0} بدون تغییر`,
    `دسته‌ها: ${counts.createCategories || 0} ایجاد · ${counts.updateCategories || 0} اصلاح · ${counts.alreadyPresentCategories || 0} بدون تغییر`,
    `تعارض‌ها: ${counts.conflicts || 0}`,
    `موارد خارج از مجموعهٔ canonical که حفظ می‌شوند: ${counts.additionalCountryTerms || 0} کشور و ${counts.additionalCategories || 0} دسته`,
  ];
  const append = (heading, entries, format) => {
    if (!Array.isArray(entries) || entries.length === 0) return;
    lines.push('', heading);
    entries.forEach((entry) => lines.push(`• ${format(entry)}`));
  };
  append('کشورهای پیشنهادی برای ایجاد', report.createTerms, (term) => `${term.id} — ${term.labelFa}`);
  append('کشورهای پیشنهادی برای اصلاح', report.updateTerms, (term) =>
    `${term.id} — ${term.previousLabelFa} ← ${term.labelFa}`);
  append('دسته‌های پیشنهادی برای ایجاد', report.createCategories, (category) =>
    `${category.slug} — ${category.titleFa}`);
  append('دسته‌های پیشنهادی برای اصلاح', report.updateCategories, (category) =>
    `${category.slug} — ${category.previousTitleFa} ← ${category.titleFa}`);
  append('تعارض‌هایی که Apply را متوقف می‌کنند', report.conflicts, (conflict) => {
    const owners = Array.isArray(conflict.conflictingTerms) && conflict.conflictingTerms.length
      ? ` · مالک فعلی برچسب: ${conflict.conflictingTerms.map((term) => `${term.id} (${term.labelFa})`).join('، ')}`
      : '';
    return `${conflict.entity || 'item'} · ${conflict.id || conflict.slug || 'بدون شناسه'} · ${conflict.reason || 'نیازمند بررسی'}${owners}`;
  });
  elements.countrySeedPlanOutput.textContent = lines.join('\n');
  elements.countrySeedPlanOutput.hidden = false;
  const changeCount = (counts.createTerms || 0) + (counts.updateTerms || 0) +
    (counts.createCategories || 0) + (counts.updateCategories || 0);
  const canApply = hasPermission('catalog.taxonomies.manage') &&
    hasPermission('catalog.categories.manage') &&
    Boolean(countrySeedPlanHash) && (counts.conflicts || 0) === 0 && changeCount > 0;
  elements.countrySeedApplyButton.hidden = !canApply;
  elements.countrySeedApplyButton.disabled = !canApply;
}

async function loadCountryTaxonomySeedPlan() {
  countrySeedPlanHash = null;
  countrySeedPlanReport = null;
  elements.countrySeedApplyButton.hidden = true;
  elements.countrySeedApplyButton.disabled = true;
  setBusy(elements.countrySeedPlanButton, true);
  elements.countrySeedPlanButton.textContent = 'در حال خواندن Firestore…';
  try {
    const { body } = await api(`${API_ROOT}/maintenance/country-taxonomy/seed-plan`);
    renderCountryTaxonomySeedPlan(body.data);
    showToast('پیش‌نمایش از داده‌های فعلی Firestore دریافت شد.');
  } catch (error) {
    reportApiError(error);
  } finally {
    setBusy(elements.countrySeedPlanButton, false);
  }
}

async function applyCountryTaxonomySeedPlan() {
  if (!hasPermission('catalog.taxonomies.manage') ||
      !hasPermission('catalog.categories.manage') ||
      !countrySeedPlanHash || !countrySeedPlanReport) return;

  const counts = countrySeedPlanReport.counts || {};
  const createCount = (counts.createTerms || 0) + (counts.createCategories || 0);
  const updateCount = (counts.updateTerms || 0) + (counts.updateCategories || 0);
  if ((counts.conflicts || 0) > 0 || createCount + updateCount === 0) return;

  const confirmation = [
    'همسان‌سازی کشورها و چهار دستهٔ وابسته در Firestore اجرا شود؟',
    `ایجاد: ${createCount} رکورد`,
    `اصلاح: ${updateCount} رکورد`,
    'موارد اضافی و سفارشی حذف نمی‌شوند.',
    'پیش از نوشتن، سرور دوباره تعارض و تازگی گزارش را بررسی می‌کند.',
  ].join('\n');
  if (!window.confirm(confirmation)) return;

  const planHash = countrySeedPlanHash;
  setBusy(elements.countrySeedApplyButton, true);
  elements.countrySeedApplyButton.textContent = 'در حال اعمال…';
  try {
    const { body } = await api(`${API_ROOT}/maintenance/country-taxonomy/seed-apply`, {
      method: 'POST',
      body: JSON.stringify({
        confirmation: 'APPLY_COUNTRY_TAXONOMY_SEED',
        planHash,
      }),
    });
    const result = body.data;
    const appliedCount = (result.counts?.createdTerms || 0) +
      (result.counts?.updatedTerms || 0) +
      (result.counts?.createdCategories || 0) +
      (result.counts?.updatedCategories || 0);
    showToast(`همسان‌سازی انجام شد؛ ${appliedCount} تغییر ثبت شد.`);
    await loadCountryTaxonomySeedPlan();
  } catch (error) {
    reportApiError(error);
    if (error.status === 409) await loadCountryTaxonomySeedPlan();
  } finally {
    setBusy(elements.countrySeedApplyButton, false);
    if (!elements.countrySeedApplyButton.hidden) {
      elements.countrySeedApplyButton.textContent = 'اعمال همسان‌سازی';
    }
  }
}

async function runLegacyCountryMigration() {
  const formatNumber = (value) => Number(value || 0).toLocaleString('fa-IR');
  const button = elements.legacyCountryMigrationButton;
  const output = elements.legacyCountryMigrationOutput;
  if (!session?.roles?.includes('administrator')) {
    showToast('این عملیات فقط برای مالک سامانه مجاز است.', 'error');
    return;
  }

  setBusy(button, true);
  button.textContent = 'در حال بررسی Firestore…';
  output.hidden = false;
  output.textContent = 'در حال تهیهٔ پیش‌نمایش فقط‌خواندنی…';
  try {
    const preview = await api(`${API_ROOT}/maintenance/country-taxonomy/legacy-ko-plan`);
    const report = preview.body.data;
    const counts = report.counts || {};
    const lines = [
      'پیش‌نمایش فقط‌خواندنی؛ هنوز هیچ داده‌ای تغییر نکرده است.',
      `ارجاعات محتوایی نیازمند اصلاح: ${formatNumber(counts.contentUpdates || 0)}`,
      `فیلترهای دسته‌بندی نیازمند اصلاح: ${formatNumber(counts.categoryUpdates || 0)}`,
      `ایجاد شناسهٔ KR: ${formatNumber(counts.createCanonical || 0)}`,
      `حذف شناسهٔ KO: ${formatNumber(counts.deleteLegacy || 0)}`,
      `تعارض‌ها: ${formatNumber(counts.conflicts || 0)}`,
    ];
    if (Array.isArray(report.conflicts) && report.conflicts.length) {
      report.conflicts.forEach((item) => lines.push(`• ${item.reason || 'تعارض نامشخص'}`));
    }
    output.textContent = lines.join('\n');

    if ((counts.conflicts || 0) > 0) {
      showToast('مهاجرت به دلیل تعارض متوقف شد؛ هیچ Apply انجام نشد.', 'error');
      return;
    }
    const changeCount = (counts.contentUpdates || 0) + (counts.categoryUpdates || 0) +
      (counts.createCanonical || 0) + (counts.deleteLegacy || 0);
    if (changeCount === 0) {
      showToast('مهاجرتی باقی نمانده است؛ وضعیت از قبل استاندارد است.');
      return;
    }

    button.textContent = 'در حال اجرای مهاجرت…';
    output.textContent += '\n\nپیش‌نمایش بدون تعارض بود؛ Apply با همان planHash و کنترل تازگی سمت سرور آغاز شد.';
    const applied = await api(`${API_ROOT}/maintenance/country-taxonomy/legacy-ko-apply`, {
      method: 'POST',
      body: JSON.stringify({
        confirmation: 'MIGRATE_LEGACY_COUNTRY_KO_TO_KR',
        planHash: report.planHash,
      }),
    });
    const result = applied.body.data;
    output.textContent += [
      '',
      'نتیجهٔ Apply:',
      `محتواهای اصلاح‌شده: ${formatNumber(result.counts?.updatedContent || 0)}`,
      `فیلترهای اصلاح‌شده: ${formatNumber(result.counts?.updatedCategories || 0)}`,
      `KR ایجاد شد: ${result.createdCanonical ? 'بله' : 'خیر'}`,
      `KO حذف شد: ${result.deletedLegacy ? 'بله' : 'خیر'}`,
    ].join('\n');
    showToast('مهاجرت KO به KR با موفقیت اجرا شد.');
    const verification = await api(`${API_ROOT}/maintenance/country-taxonomy/legacy-ko-plan`);
    const finalCounts = verification.body.data.counts || {};
    output.textContent += [
      '',
      'بازبینی پس از مهاجرت:',
      `ارجاعات محتوایی باقی‌مانده: ${formatNumber(finalCounts.contentUpdates || 0)}`,
      `فیلترهای باقی‌مانده: ${formatNumber(finalCounts.categoryUpdates || 0)}`,
      `تعارض‌ها: ${formatNumber(finalCounts.conflicts || 0)}`,
      `KO باقی‌مانده: ${verification.body.data.legacyExists ? 'بله' : 'خیر'}`,
    ].join('\n');
    if ((finalCounts.contentUpdates || 0) || (finalCounts.categoryUpdates || 0) ||
        (finalCounts.conflicts || 0) || verification.body.data.legacyExists) {
      showToast('مهاجرت کامل نیست؛ گزارش بازبینی را بررسی کنید.', 'error');
    }
    await loadTaxonomy('country');
  } catch (error) {
    output.textContent += `\n\nعملیات متوقف شد: ${error.message || 'خطای نامشخص'}`;
    reportApiError(error);
  } finally {
    setBusy(button, false);
    button.textContent = 'بررسی و اجرای مهاجرت';
  }
}

async function loadTaxonomy(type) {
  const list = type === 'country' ? elements.countryList : elements.genreList;
  try {
    const { body } = await api(`${API_ROOT}/taxonomies/${type}`);
    if (type === 'country') countryTerms = body.data;
    else genreTerms = body.data;
    list.replaceChildren();
    if (!body.data.length) list.append(emptyMessage('موردی ثبت نشده است. برای افزودن، دکمهٔ جدید را بزنید.'));
    body.data.forEach((term) => {
      if (type === 'country') {
        const record = document.createElement('div');
        record.className = 'record-button';
        const details = document.createElement('div');
        details.className = 'record-details';
        const title = document.createElement('strong');
        title.textContent = term.labelFa;
        const detail = document.createElement('span');
        detail.textContent = `${term.id} · مقدار ثابت ستون «سازنده»`;
        details.append(title, detail);
        record.append(details);
        list.append(record);
        return;
      }
      list.append(makeRecordButton(
        term.labelFa,
        `${term.id} · ${term.enabled ? 'فعال' : 'غیرفعال'}`,
        () => void editTaxonomy(type, term.id),
        () => void deleteTaxonomy(type, term.id),
      ));
    });
    clearGlobalMessage();
  } catch (error) { reportApiError(error); }
}

async function deleteTaxonomy(type, id) {
  if (!hasPermission('catalog.taxonomies.manage')) return;
  const label = type === 'country' ? 'کشور' : 'ژانر';
  if (!window.confirm(`${label} «${id}» برای همیشه حذف شود؟ اگر در فرادادهٔ محتوایی استفاده شده باشد، حذف انجام نمی‌شود.`)) return;
  try {
    const current = await api(`${API_ROOT}/taxonomies/${type}/${encodeURIComponent(id)}`);
    await api(`${API_ROOT}/taxonomies/${type}/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { 'If-Match': current.etag },
    });
    taxonomyElements(type).form.hidden = true;
    await loadTaxonomy(type);
    showToast(`${label} حذف شد.`);
  } catch (error) {
    if (error.status === 409) showToast(`این ${label} هنوز در اطلاعات محتوا استفاده می‌شود و حذف نشد.`, 'error');
    else if (error.status === 412) showToast(`${label} هم‌زمان تغییر کرده؛ فهرست را تازه‌سازی کنید.`, 'error');
    else reportApiError(error);
  }
}

function taxonomyElements(type) {
  const prefix = type === 'country' ? 'country' : 'genre';
  return {
    form: elements[`${prefix}Form`],
    id: $(`#${prefix}-id`),
    label: $(`#${prefix}-label`),
    sort: $(`#${prefix}-sort`),
    enabled: $(`#${prefix}-enabled`),
    title: $(`#${prefix}-form-title`),
  };
}

function newTaxonomy(type) {
  const ui = taxonomyElements(type);
  ui.form.reset();
  ui.form.hidden = false;
  selectedTaxonomy = { type, id: null, etag: null };
  ui.id.disabled = false;
  ui.title.textContent = type === 'country' ? 'کشور جدید' : 'ژانر جدید';
  ui.sort.value = '0';
  ui.enabled.checked = true;
}

async function editTaxonomy(type, id) {
  try {
    const result = await api(`${API_ROOT}/taxonomies/${type}/${encodeURIComponent(id)}`);
    const term = result.body.data;
    const ui = taxonomyElements(type);
    selectedTaxonomy = { type, id, etag: result.etag };
    ui.form.hidden = false;
    ui.id.value = id;
    ui.id.disabled = true;
    ui.label.value = term.labelFa;
    ui.sort.value = String(term.sortOrder ?? 0);
    ui.enabled.checked = term.enabled;
    ui.title.textContent = `ویرایش ${term.labelFa}`;
  } catch (error) { reportApiError(error); }
}

async function saveTaxonomy(event, type) {
  event.preventDefault();
  if (!hasPermission('catalog.taxonomies.manage')) return;
  const ui = taxonomyElements(type);
  const id = ui.id.value.trim();
  const body = {
    labelFa: ui.label.value.trim(),
    enabled: ui.enabled.checked,
    sortOrder: Number(ui.sort.value),
  };
  const button = $('button[type="submit"]', ui.form);
  setBusy(button, true);
  try {
    await api(`${API_ROOT}/taxonomies/${type}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: selectedTaxonomy.etag ? { 'If-Match': selectedTaxonomy.etag } : { 'If-None-Match': '*' },
      body: JSON.stringify(body),
    });
    ui.form.hidden = true;
    await loadTaxonomy(type);
    showToast(type === 'country' ? 'کشور ذخیره شد.' : 'ژانر ذخیره شد.');
  } catch (error) {
    if (error.status === 412) {
      showToast('تعارض نسخه؛ رکورد تازه را بازبینی کنید.', 'error');
      await loadTaxonomy(type);
    } else reportApiError(error);
  } finally { setBusy(button, false); }
}

function renderAudit(events) {
  elements.auditRows.replaceChildren();
  events.forEach((event) => {
    const row = document.createElement('tr');
    const values = [
      new Date(event.occurredAt).toLocaleString('fa-IR'),
      event.operation,
      event.entityType,
      event.entityId,
      event.actorId || '—',
      `${event.previousVersion} ← ${event.version}`,
      event.changedFields.join('، '),
    ];
    values.forEach((value, index) => {
      const cell = document.createElement('td');
      if (index === 3 || index === 4) cell.className = 'mono';
      cell.textContent = String(value);
      row.append(cell);
    });
    elements.auditRows.append(row);
  });
  if (!events.length) elements.auditRows.append(emptyRow('رویدادی برای نمایش وجود ندارد.'));
}

function emptyRow(message) {
  const row = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = 7;
  cell.className = 'empty-message';
  cell.textContent = message;
  row.append(cell);
  return row;
}

function paymentNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString('fa-IR') : '—';
}

function renderPaymentReport(report) {
  elements.paymentReport.replaceChildren();
  const cards = [
    ['در انتظار بررسی', report?.pendingReviewCount],
    ['درخواست‌های تأییدشده', report?.approvedCount],
    ['مبلغ تأییدشده (تومان)', report?.approvedRevenue],
    ['توکن شارژشده', report?.approvedTokens],
    ['تراکنش‌های مغایر', report?.mismatchedTransactions?.length || 0],
    ['تراکنش‌های بدون درخواست', report?.orphanLedgerTransactions?.length || 0],
  ];
  cards.forEach(([label, value], index) => {
    const card = document.createElement('article');
    card.className = `stat-card stat-${index % 4}`;
    const number = document.createElement('strong');
    number.textContent = paymentNumber(value);
    const caption = document.createElement('span');
    caption.textContent = label;
    card.append(number, caption);
    elements.paymentReport.append(card);
  });
  const reconciliation = document.createElement('p');
  reconciliation.className = report?.reconciliationClean ? 'notice notice-success' : 'notice notice-warning';
  reconciliation.textContent = report?.reconciliationClean
    ? 'تطبیق درخواست‌ها و تراکنش‌های مالی بدون مغایرت است.'
    : 'هشدار: مغایرت مالی وجود دارد؛ پیش از تأیید درخواست‌های جدید، گزارش تطبیق بررسی شود.';
  elements.paymentReport.append(reconciliation);
}

let receiptObjectUrl = null;

async function showPaymentReceipt(request) {
  try {
    const blob = await apiBlob(`${API_ROOT}/payments/${request.rowNumber}/receipt`);
    if (receiptObjectUrl) URL.revokeObjectURL(receiptObjectUrl);
    receiptObjectUrl = URL.createObjectURL(blob);
    elements.receiptPreview.src = receiptObjectUrl;
    elements.receiptDialog.showModal();
  } catch (error) {
    if (error.status === 403) {
      showToast('فقط مالک سامانه می‌تواند رسید را مشاهده کند.', 'error');
    } else {
      showToast(error.message || 'نمایش رسید ناموفق بود.', 'error');
    }
  }
}

function renderPaymentRows(requests) {
  elements.paymentRows.replaceChildren();
  if (!requests.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 9;
    cell.className = 'empty-message';
    cell.textContent = 'درخواستی برای نمایش وجود ندارد.';
    row.append(cell);
    elements.paymentRows.append(row);
    return;
  }

  requests.forEach((request) => {
    const row = document.createElement('tr');
    const values = [
      paymentNumber(request.rowNumber),
      String(request.requestedAt || '—'),
      `${request.name || 'بدون نام'} · ${request.telegramId || '—'}`,
      String(request.packageName || '—'),
      paymentNumber(request.amount),
      paymentNumber(request.tokenAmount),
    ];
    values.forEach((value) => {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    });

    const receiptCell = document.createElement('td');
    if (request.receiptFileId) {
      const receipt = document.createElement('code');
      receipt.className = 'mono';
      receipt.textContent = request.receiptFileId.length > 18
        ? request.receiptFileId.slice(0, 18) + '…'
        : request.receiptFileId;
      receipt.title = request.receiptFileId;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'button button-small button-secondary';
      copy.textContent = 'کپی شناسه';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(request.receiptFileId);
          showToast('شناسهٔ رسید کپی شد.', 'success');
        } catch {
          showToast('کپی شناسهٔ رسید در این مرورگر پشتیبانی نمی‌شود.', 'error');
        }
      });
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'button button-small button-secondary';
      preview.textContent = 'نمایش تصویر';
      preview.addEventListener('click', () => void showPaymentReceipt(request));
      receiptCell.append(receipt, copy, preview);
    } else {
      receiptCell.textContent = 'ثبت نشده';
    }
    row.append(receiptCell);

    const statusCell = document.createElement('td');
    const status = document.createElement('span');
    status.className = 'badge';
    status.textContent = request.status || 'نامشخص';
    statusCell.append(status);
    row.append(statusCell);

    const actions = document.createElement('td');
    if (request.status === 'در انتظار بررسی') {
      const approve = document.createElement('button');
      approve.type = 'button';
      approve.className = 'button button-small button-primary';
      approve.textContent = 'تأیید';
      approve.addEventListener('click', () => void approvePayment(request));
      const reject = document.createElement('button');
      reject.type = 'button';
      reject.className = 'button button-small button-danger';
      reject.textContent = 'رد';
      reject.addEventListener('click', () => void rejectPayment(request));
      actions.append(approve, reject);
    } else {
      actions.textContent = String(request.reviewedAt || request.notes || '—');
    }
    row.append(actions);
    elements.paymentRows.append(row);
  });
}

async function loadPayments() {
  setBusy(elements.paymentRefresh, true);
  try {
    const status = encodeURIComponent(elements.paymentStatus.value || 'pending');
    const [listResult, reportResult] = await Promise.all([
      api(`${API_ROOT}/payments?status=${status}`),
      api(`${API_ROOT}/payments/report`),
    ]);
    renderPaymentRows(listResult.body.data.requests || []);
    renderPaymentReport(reportResult.body.data);
    clearGlobalMessage();
  } catch (error) {
    if (error.status === 403) {
      setGlobalMessage('مشاهده و مدیریت درخواست‌های مالی فقط برای مالک سامانه مجاز است.');
    } else {
      reportApiError(error, 'اطلاعات پرداخت‌ها بارگذاری نشد.');
    }
  } finally {
    setBusy(elements.paymentRefresh, false);
  }
}

async function approvePayment(request) {
  const message = `درخواست ${request.rowNumber} برای ${request.name || request.telegramId} با مبلغ ${paymentNumber(request.amount)} تومان و ${paymentNumber(request.tokenAmount)} توکن تأیید شود؟`;
  if (!window.confirm(message)) return;
  try {
    await api(`${API_ROOT}/payments/${request.rowNumber}/approve`, { method: 'POST' });
    showToast('درخواست تأیید و کیف پول شارژ شد.', 'success');
    await loadPayments();
  } catch (error) {
    if (error.status === 403) setGlobalMessage('فقط مالک سامانه می‌تواند پرداخت را تأیید کند.');
    else reportApiError(error, 'تأیید پرداخت انجام نشد.');
  }
}

async function rejectPayment(request) {
  if (!window.confirm(`درخواست پرداخت ردیف ${request.rowNumber} رد شود؟`)) return;
  try {
    await api(`${API_ROOT}/payments/${request.rowNumber}/reject`, { method: 'POST' });
    showToast('درخواست پرداخت رد شد.', 'success');
    await loadPayments();
  } catch (error) {
    if (error.status === 403) setGlobalMessage('فقط مالک سامانه می‌تواند پرداخت را رد کند.');
    else reportApiError(error, 'رد درخواست پرداخت انجام نشد.');
  }
}

async function loadAudit() {
  try {
    const { body } = await api(`${API_ROOT}/audit?page=${auditPage}&pageSize=20`);
    renderAudit(body.data);
    auditHasMore = body.meta.hasMore;
    setText(elements.auditPage, `صفحهٔ ${auditPage.toLocaleString('fa-IR')}`);
    elements.auditPrev.disabled = auditPage <= 1;
    elements.auditNext.disabled = !auditHasMore;
    clearGlobalMessage();
  } catch (error) { reportApiError(error); }
}

function renderSession(user, data) {
  currentUser = user;
  session = data;
  showDashboard();
  selectView('overview');
  void loadManagers({ probe: true });
}

async function handleAuthState(user) {
  authSessionCoordinator.transition(user);
}

authSessionCoordinator = createAuthSessionCoordinator({
  loadSession: async ({ signal }) => {
    const { body } = await api(`${API_ROOT}/me`, { signal });
    return body.data;
  },
  onAuthenticated: (user) => {
    currentUser = user;
    session = null;
    managerEmailById.clear();
  },
  onUnauthenticated: () => {
    currentUser = null;
    session = null;
    managerEmailById.clear();
    setManagerAccessVisible(false);
    showLogin();
  },
  onSession: (user, data) => renderSession(user, data),
  onError: (error, user) => {
    if (error.status === 403) {
      session = null;
      managerEmailById.clear();
      setManagerAccessVisible(false);
      showNoAccess(user);
      return;
    }
    if (error.status === 401) {
      session = null;
      managerEmailById.clear();
      setManagerAccessVisible(false);
      void signOutCurrentUser?.();
      showLogin('نشست Firebase معتبر نیست؛ دوباره وارد شوید.');
      return;
    }
    elements.bootScreen.hidden = true;
    elements.loginScreen.hidden = true;
    elements.noAccessScreen.hidden = true;
    elements.dashboard.hidden = false;
    setGlobalMessage(error.message || 'بررسی دسترسی در دسترس نیست.', { requestId: error.requestId });
    setText($('#top-email'), user.email || 'ایمیل در دسترس نیست');
    $$('.nav-item').forEach((item) => { item.hidden = true; });
  },
});

async function startFirebase() {
  elements.bootMessage.textContent = 'پیکربندی Firebase دریافت می‌شود…';
  elements.missingConfig.hidden = true;
  elements.bootRetry.hidden = true;
  try {
    const response = await fetch('/admin/config.json', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok || !payload?.data) {
      const missing = payload?.error?.missing || [];
      elements.bootMessage.textContent = payload?.error?.message || 'پیکربندی Firebase پنل در دسترس نیست.';
      elements.missingConfig.replaceChildren();
      missing.forEach((name) => {
        const item = document.createElement('li');
        item.textContent = name;
        elements.missingConfig.append(item);
      });
      elements.missingConfig.hidden = missing.length === 0;
      elements.bootRetry.hidden = false;
      return;
    }
    firebaseConfig = payload.data;
    const [appModule, authModule] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js`),
    ]);
    const app = appModule.initializeApp(firebaseConfig);
    // Do not restore a browser-persistent Firebase session. Auth state is kept
    // only in memory and must be re-established after a page reload.
    auth = authModule.initializeAuth(app, {
      persistence: authModule.inMemoryPersistence,
      popupRedirectResolver: authModule.browserPopupRedirectResolver,
    });
    signOutCurrentUser = () => {
      authSessionCoordinator.invalidate();
      return authModule.signOut(auth);
    };
    authModule.onAuthStateChanged(auth, (user) => { void handleAuthState(user); });
    $('#sign-in').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      setBusy(button, true);
      setText(elements.loginMessage, 'در حال بازکردن ورود Google…');
      try {
        await authModule.signInWithPopup(auth, new authModule.GoogleAuthProvider());
      } catch (error) {
        const messages = {
          'auth/popup-blocked': 'مرورگر پنجره ورود را مسدود کرد؛ اجازهٔ بازشدن پنجره‌ها را برای این سایت فعال کنید.',
          'auth/popup-closed-by-user': 'پنجرهٔ ورود پیش از تکمیل تأیید هویت بسته شد؛ دوباره تلاش کنید. اگر پس از انتخاب حساب این پیام تکرار شد، اتصال به سرویس Google یا تنظیمات پنجرهٔ ورود را بررسی می‌کنیم.',
          'auth/cancelled-popup-request': 'درخواست ورود دیگری هم‌زمان فعال است؛ چند لحظه صبر کنید و دوباره تلاش کنید.',
          'auth/network-request-failed': 'ارتباط با سرویس احراز هویت Google برقرار نشد؛ اتصال شبکه یا محدودیت دسترسی به سرویس‌های Google را بررسی کنید.',
          'auth/internal-error': 'سرویس احراز هویت پاسخ معتبر نداد؛ چند لحظه بعد دوباره تلاش کنید.',
          'auth/timeout': 'مهلت ارتباط با سرویس احراز هویت تمام شد؛ اتصال شبکه را بررسی و دوباره تلاش کنید.',
          'auth/unauthorized-domain': 'دامنهٔ این سرویس در Firebase مجاز نشده است.',
          'auth/operation-not-allowed': 'ورود Google در Firebase فعال نشده است.',
        };
        setText(elements.loginMessage, messages[error?.code] || 'ورود انجام نشد؛ تنظیمات Authentication و اتصال شبکه را بررسی کنید.');
      } finally { setBusy(button, false); }
    });
    $('#sign-out').addEventListener('click', () => void signOutCurrentUser());
    $('#no-access-sign-out').addEventListener('click', () => void signOutCurrentUser());
  } catch {
    elements.bootMessage.textContent = 'راه‌اندازی Firebase انجام نشد؛ تنظیمات Web App و دسترسی مرورگر را بررسی کنید.';
    elements.bootRetry.hidden = false;
  }
}

function wireUi() {
  elements.bootRetry.addEventListener('click', () => void startFirebase());
  $$('[data-settings-view]').forEach((button) => button.addEventListener('click', () => {
    const target = button.dataset.settingsView;
    $$('.settings-pane').forEach((pane) => { pane.hidden = pane.id !== `settings-${target}`; });
    if (target === 'countries') void loadTaxonomy('country');
    if (target === 'genres') void loadTaxonomy('genre');
    if (target === 'categories') void loadCategories();
  }));
  $$('.nav-item').forEach((button) => button.addEventListener('click', () => selectView(button.dataset.view, button.dataset.kind)));
  $$('.refresh-button').forEach((button) => button.addEventListener('click', () => {
    const action = button.dataset.refresh;
    if (action === 'overview') void loadOverview();
    else if (action === 'content') void loadContent();
    else if (action === 'episodes') void loadEpisodes();
    else if (action === 'seasons') void loadSeasons();
    else if (action === 'categories') void loadCategories();
    else if (action === 'countries') void loadTaxonomy('country');
    else if (action === 'genres') void loadTaxonomy('genre');
    else if (action === 'audit') void loadAudit();
    else if (action === 'payments') void loadPayments();
    else if (action === 'managers') void loadManagers();
  }));
  elements.managerNew.addEventListener('click', () => {
    elements.managerForm.hidden = false;
    if (!managerAccessAllowed) setManagerMessage('فرم آماده است؛ ثبت مدیر پس از تأیید مالک فعال می‌شود.');
    elements.managerEmail.focus();
  });
  elements.managerRefresh.addEventListener('click', () => void loadManagers());
  elements.paymentRefresh.addEventListener('click', () => void loadPayments());
  elements.paymentStatus.addEventListener('change', () => void loadPayments());
  elements.receiptClose.addEventListener('click', () => elements.receiptDialog.close());
  elements.receiptDialog.addEventListener('close', () => {
    elements.receiptPreview.removeAttribute('src');
    if (receiptObjectUrl) URL.revokeObjectURL(receiptObjectUrl);
    receiptObjectUrl = null;
  });
  elements.managerCancel.addEventListener('click', () => { elements.managerForm.hidden = true; });
  $$('[data-manager-cancel]').forEach((button) => button.addEventListener('click', () => {
    elements.managerForm.hidden = true;
  }));
  elements.managerForm.addEventListener('submit', (event) => void addManager(event));
  $('#content-select-all').addEventListener('change', (event) => {
    currentItems.forEach((item) => {
      if (event.currentTarget.checked) selectedContentIds.add(item.id);
      else selectedContentIds.delete(item.id);
    });
    renderContentRows(currentItems);
    updateBulkControls();
  });
  $('#bulk-approve').addEventListener('click', () => void runBulkStatus('approval', 'approved'));
  $('#bulk-publish').addEventListener('click', () => void runBulkStatus('publication', 'published'));
  $('#content-clear-selection').addEventListener('click', () => {
    selectedContentIds.clear();
    renderContentRows(currentItems);
    updateBulkControls();
  });
  $('#content-search-button').addEventListener('click', () => { contentPage = 1; void loadContent(); });
  $('#content-filter-reset').addEventListener('click', () => {
    [elements.contentSearch, elements.contentApproval, elements.contentPublication, elements.contentCountry, elements.contentGenre, elements.contentCategory].forEach((control) => { control.value = ''; });
    contentPage = 1;
    void loadContent();
  });
  elements.contentSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { contentPage = 1; void loadContent(); }
  });
  [elements.contentKind, elements.contentApproval, elements.contentPublication, elements.contentCountry, elements.contentGenre, elements.contentCategory].forEach((select) => {
    select.addEventListener('change', () => { contentPage = 1; void loadContent(); });
  });
  elements.contentPrev.addEventListener('click', () => { if (contentPage > 1) { contentPage -= 1; void loadContent(); } });
  elements.contentNext.addEventListener('click', () => { if (contentPage * 20 < contentTotal) { contentPage += 1; void loadContent(); } });
  $('#dialog-close').addEventListener('click', () => elements.contentDialog.close());
  elements.contentDialog.addEventListener('click', (event) => {
    if (event.target === elements.contentDialog) elements.contentDialog.close();
  });
  $('#season-add-episode').addEventListener('click', () => {
    selectView('episodes');
    $('#episode-registration-form').reset();
    setText($('#episode-registration-message'), '');
    $('#episode-registration-dialog').showModal();
    $('#episode-series-code').focus();
  });
  $('#episode-new').addEventListener('click', () => {
    setText($('#episode-registration-message'), '');
    $('#episode-registration-dialog').showModal();
    $('#episode-series-code').focus();
  });
  $('#episode-registration-close').addEventListener('click', () => $('#episode-registration-dialog').close());
  $('#episode-registration-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  $('#episodes-search').addEventListener('input', renderRegisteredEpisodes);
  $('#episode-edit-close').addEventListener('click', () => $('#episode-edit-dialog').close());
  $('#episode-edit-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  $('#episode-edit-form').addEventListener('submit', (event) => void saveEpisodeEdit(event));
  $('#episode-edit-delete').addEventListener('click', () => void deleteEpisodeFromEditor());
  $('#source-delete').addEventListener('click', () => void deleteSelectedContentSource());
  $('#episode-registration-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = $('#episode-registration-submit');
    setBusy(submit, true);
    setText($('#episode-registration-message'), 'در حال ثبت قسمت…');
    const payload = {
      seriesCode: $('#episode-series-code').value.trim(),
      season: Number($('#episode-season').value),
      episode: Number($('#episode-number').value),
      title: $('#episode-title').value.trim(),
      country: $('#episode-country').value,
      telegramFileId: $('#episode-file-id').value.trim(),
    };
    try {
      const { body } = await api(`${API_ROOT}/episode-registration`, { method: 'POST', body: JSON.stringify(payload) });
      setText($('#episode-registration-message'), `ثبت شد: ${body.data.episodeCode}`);
      showToast('قسمت با موفقیت ثبت شد.');
      event.currentTarget.reset();
      $('#episode-registration-dialog').close();
      void loadEpisodes();
    } catch (error) {
      setText($('#episode-registration-message'), error.message || 'ثبت قسمت انجام نشد.');
    } finally { setBusy(submit, false); }
  });
  elements.metadataForm.addEventListener('submit', (event) => void saveContentMetadata(event));
  $('#source-form').addEventListener('submit', (event) => void saveSourceItem(event));
  $('#source-create-form').addEventListener('submit', (event) => void createSourceItem(event));
  $('#source-create-close').addEventListener('click', () => $('#source-create-dialog').close());
  $('#content-new-movie').addEventListener('click', () => void openSourceCreate('movie'));
  $('#content-new-series').addEventListener('click', () => void openSourceCreate('series'));
  $$('[data-approval]').forEach((button) => button.addEventListener('click', () => void updateItemStatus('approval', button.dataset.approval)));
  $$('[data-publication]').forEach((button) => button.addEventListener('click', () => void updateItemStatus('publication', button.dataset.publication)));
  $('#category-new').addEventListener('click', openNewCategory);
  $('#category-form').addEventListener('submit', (event) => void saveCategory(event));
  $('#add-filter').addEventListener('click', () => addFilterCondition());
  $('#add-localized-title').addEventListener('click', () => addLocalizedTitle());
  $$('.taxonomy-new').forEach((button) => button.addEventListener('click', () => newTaxonomy(button.dataset.type)));
  elements.countrySeedPlanButton.addEventListener('click', () => void loadCountryTaxonomySeedPlan());
  elements.legacyCountryMigrationButton.addEventListener('click', () => void runLegacyCountryMigration());
  elements.reconciliationButton.addEventListener('click', () => void loadReconciliationReport());
  elements.countrySeedApplyButton.addEventListener('click', () => void applyCountryTaxonomySeedPlan());
  elements.countryForm.addEventListener('submit', (event) => void saveTaxonomy(event, 'country'));
  elements.genreForm.addEventListener('submit', (event) => void saveTaxonomy(event, 'genre'));
  $$('[data-close-form]').forEach((button) => button.addEventListener('click', () => {
    if (button.dataset.closeForm === 'category') elements.categoryForm.hidden = true;
    if (button.dataset.closeForm === 'country') elements.countryForm.hidden = true;
    if (button.dataset.closeForm === 'genre') elements.genreForm.hidden = true;
  }));
  elements.auditPrev.addEventListener('click', () => { if (auditPage > 1) { auditPage -= 1; void loadAudit(); } });
  elements.auditNext.addEventListener('click', () => { if (auditHasMore) { auditPage += 1; void loadAudit(); } });
}

wireUi();
void startFirebase();

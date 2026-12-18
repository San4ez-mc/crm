// Тонкий fetch-wrapper — той самий патерн, що platform/apps/admin/src/api/client.js.
// tenantId підставляється автоматично з authStore (SSO-сесія скоупиться по вибраному магазину).
import { useAuthStore } from '../stores/authStore';
import { toast } from '../components/common/Toast';

function withTenant(path) {
  const tenantId = useAuthStore.getState().currentTenantId;
  if (!tenantId) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}tenantId=${encodeURIComponent(tenantId)}`;
}

// Сповіщення справа знизу після змін (Toast.jsx): успіх — «Збережено/Створено/Видалено», помилка — червоним. GET мовчить.
// Тихі запити (службові, не дія користувача) — SILENT.
const SILENT = [/^\/tours/, /^\/billing\/(checkout|payments)/, /^\/billing\/status/];
const DONE_TEXT = [
  [/^\/orders\/[^/]+\/restore/, 'Замовлення відновлено'],
  [/^\/orders\/[^/]+$/, { DELETE: 'Замовлення видалено', default: 'Замовлення збережено' }],
  [/^\/orders\/[^/]+\/ttn-refresh/, 'Статус Нової пошти оновлено'],
  [/^\/orders(\?|$)/, 'Замовлення створено'],
];
function doneText(method, path) {
  const clean = path.split('?')[0];
  for (const [re, text] of DONE_TEXT) {
    if (re.test(clean)) return typeof text === 'string' ? text : (text[method] || text.default);
  }
  return method === 'POST' ? 'Створено' : method === 'DELETE' ? 'Видалено' : 'Збережено';
}
const isMutation = (method) => method !== 'GET';

async function req(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${withTenant(path)}`, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (isMutation(method)) toast.error('Немає зʼєднання із сервером. Зміни не збережено.');
    throw e;
  }
  const json = await res.json().catch(() => ({ ok: false, error: { message: 'Invalid JSON response' } }));
  const quiet = SILENT.some((re) => re.test(path));
  if (!json.ok) {
    const err = new Error(json.error?.message || `HTTP ${res.status}`);
    err.code = json.error?.code;
    err.context = json.error?.context;
    if (isMutation(method) && !quiet) toast.error(err.message);
    throw err;
  }
  if (isMutation(method) && !quiet) toast.success(doneText(method, path));
  return json;
}

async function uploadFile(file) {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api${withTenant('/uploads')}`, { method: 'POST', credentials: 'include', body: form });
  const json = await res.json().catch(() => ({ ok: false, error: { message: 'Invalid JSON response' } }));
  if (!json.ok) throw new Error(json.error?.message || `HTTP ${res.status}`);
  return json.data.url;
}

// Скачування файлу (Excel зі списку замовлень): ім'я бере із Content-Disposition, помилку показує текстом з відповіді.
async function downloadFile(path, fallbackName) {
  const res = await fetch(`/api${withTenant(path)}`, { credentials: 'include' });
  if (!res.ok) {
    const j = await res.json().catch(() => null);
    throw new Error(j?.error?.message || `HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const name = ((res.headers.get('Content-Disposition') || '').match(/filename="?([^";]+)"?/) || [])[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const get = (path) => req('GET', path);
const post = (path, body) => req('POST', path, body);
const patch = (path, body) => req('PATCH', path, body);
const put = (path, body) => req('PUT', path, body);
const del = (path) => req('DELETE', path);

export const api = {
  // Каталог
  listCategories: () => get('/categories'),
  createCategory: (data) => post('/categories', data),
  updateCategory: (id, data) => patch(`/categories/${id}`, data),
  deleteCategory: (id) => del(`/categories/${id}`),

  listSuppliers: () => get('/suppliers'),
  createSupplier: (data) => post('/suppliers', data),
  updateSupplier: (id, data) => patch(`/suppliers/${id}`, data),
  deleteSupplier: (id) => del(`/suppliers/${id}`),

  listFops: () => get('/fops'),
  createFop: (data) => post('/fops', data),
  updateFop: (id, data) => patch(`/fops/${id}`, data),
  deleteFop: (id) => del(`/fops/${id}`),
  activateFop: (id) => post(`/fops/${id}/activate`),

  listSecrets: () => get('/secrets'),
  getSecret: (id) => get(`/secrets/${id}`),
  createSecret: (data) => post('/secrets', data),
  updateSecret: (id, data) => patch(`/secrets/${id}`, data),
  deleteSecret: (id) => del(`/secrets/${id}`),
  syncSecretsToFunnel: (dryRun = false) => post('/secrets/sync-to-funnel', { dryRun }),

  listProducts: (params = {}) => get(`/products?${new URLSearchParams(params)}`),
  getProduct: (id) => get(`/products/${id}`),
  createProduct: (data) => post('/products', data),
  updateProduct: (id, data) => patch(`/products/${id}`, data),
  getProductChangeLog: (id) => get(`/products/${id}/changelog`),
  deleteProduct: (id) => del(`/products/${id}`),
  setSetComponents: (id, components) => put(`/products/${id}/set-components`, { components }),
  createOffer: (productId, data) => post(`/products/${productId}/offers`, data),
  updateOffer: (id, data) => patch(`/offers/${id}`, data),
  deleteOffer: (id) => del(`/offers/${id}`),

  // Продажі
  listBuyers: (params = {}) => get(`/buyers?${new URLSearchParams(params)}`),
  getBuyer: (id) => get(`/buyers/${id}`),
  updateBuyer: (id, data) => patch(`/buyers/${id}`, data),

  listPipelines: () => get('/pipelines'),
  createPipeline: (data) => post('/pipelines', data),
  updatePipeline: (id, data) => patch(`/pipelines/${id}`, data),
  createStage: (pipelineId, data) => post(`/pipelines/${pipelineId}/stages`, data),
  updateStage: (id, data) => patch(`/stages/${id}`, data),
  deleteStage: (id) => del(`/stages/${id}`),

  listOrders: (params = {}) => get(`/orders?${new URLSearchParams(params)}`),
  ordersSummary: (params = {}) => get(`/orders/summary?${new URLSearchParams(params)}`),
  downloadOrdersXlsx: (params = {}) => downloadFile(`/orders/export.xlsx?${new URLSearchParams(params)}`, 'orders.xlsx'),
  getOrder: (id) => get(`/orders/${id}`),
  createOrder: (data) => post('/orders', data),
  updateOrder: (id, data) => patch(`/orders/${id}`, data),
  setOrderAttribution: (id, data) => patch(`/orders/${id}/attribution`, data),
  replaceOrderItems: (id, items) => put(`/orders/${id}/items`, { items }),
  restoreOrder: (id) => post(`/orders/${id}/restore`),
  refreshOrderTtn: (id) => post(`/orders/${id}/ttn-refresh`),
  deleteOrder: (id) => del(`/orders/${id}`),

  listReturns: () => get('/returns?take=2000'),
  bulkDeleteReturns: (data) => post('/returns/bulk-delete', data),
  createReturn: (data) => post('/returns', data),
  updateReturn: (id, data) => patch(`/returns/${id}`, data),

  listPayments: () => get('/payments'),

  // Реклама/фінанси
  listAds: (params = {}) => get(`/ads?${new URLSearchParams(params)}`),
  listAdAccounts: () => get('/ads/accounts'),
  createAd: (data) => post('/ads', data),
  updateAd: (id, data) => patch(`/ads/${id}`, data),
  listAdSpend: (params = {}) => get(`/ad-spend?${new URLSearchParams(params)}`),
  syncAdSpendNow: (adAccountIds) => post('/ad-spend/sync-now', adAccountIds?.length ? { adAccountIds } : undefined),
  getAdSpendSummary: (params = {}) => get(`/ads/spend-summary?${new URLSearchParams(params)}`),
  getAdDetail: (id, params = {}) => get(`/ads/${id}/detail?${new URLSearchParams(params)}`),

  listFunnelSlugs: () => get('/funnel-events/funnels'),
  getFunnelSummary: (params = {}) => get(`/funnel-events/summary?${new URLSearchParams(params)}`),
  getFunnelStuck: (params = {}) => get(`/funnel-events/stuck?${new URLSearchParams(params)}`),

  getShowcase: () => get('/showcase'),
  saveShowcase: (productIds) => put('/showcase', { productIds }),
  listProductExpenses: (params = {}) => get(`/product-expenses?${new URLSearchParams(params)}`),
  updateProductExpense: (productId, data) => put(`/product-expenses/${productId}`, data),

  // Аналітика
  analyticsTopProducts: (params = {}) => get(`/analytics/top-products?${new URLSearchParams(params)}`),
  analyticsAdsConversion: (params = {}) => get(`/analytics/ads-conversion?${new URLSearchParams(params)}`),
  analyticsMargin: (params = {}) => get(`/analytics/margin?${new URLSearchParams(params)}`),
  analyticsManagers: (params = {}) => get(`/analytics/managers?${new URLSearchParams(params)}`),
  analyticsUpsells: (params = {}) => get(`/analytics/upsells?${new URLSearchParams(params)}`),
  analyticsTimeToPurchase: (params = {}) => get(`/analytics/time-to-purchase?${new URLSearchParams(params)}`),
  analyticsPlacedBy: () => get('/analytics/placed-by'),
  dailyLayout: () => get('/analytics/daily-layout'),
  saveDailyLayout: (layout) => put('/analytics/daily-layout', { layout }),
  saveDailyTemplate: (name, layout) => post('/analytics/daily-templates', { name, layout }),
  deleteDailyTemplate: (id) => del(`/analytics/daily-templates/${encodeURIComponent(id)}`),
  setDayCustomValue: (data) => put('/analytics/daily-custom-values', data),
  analyticsDaily: (params = {}) => get(`/analytics/daily?${new URLSearchParams(params)}`),
  analyticsDailyOrders: (params = {}) => get(`/analytics/daily-orders?${new URLSearchParams(params)}`),
  setDayForecast: (data) => req('PUT', '/analytics/daily-forecast', data),
  analyticsProductDaily: (params = {}) => get(`/analytics/product-daily?${new URLSearchParams(params)}`),

  // База знань
  getKnowledgeProfile: () => get('/knowledge/profile'),
  updateKnowledgeProfile: (data) => put('/knowledge/profile', data),
  listKnowledge: (params = {}) => get(`/knowledge?${new URLSearchParams(params)}`),
  createKnowledge: (data) => post('/knowledge', data),
  updateKnowledge: (id, data) => patch(`/knowledge/${id}`, data),
  deleteKnowledge: (id) => del(`/knowledge/${id}`),
  copyKnowledge: (id, targets) => post(`/knowledge/${id}/copy`, { targets }),
  promoteKnowledge: (id) => post(`/knowledge/${id}/promote`, {}),
  searchKnowledge: (params = {}) => get(`/knowledge/search?${new URLSearchParams(params)}`),
  importKnowledge: (data) => post('/knowledge/import', data),

  // «Перевірити в CRM» — тікети для менеджера (вкладка бази знань)
  listCrmChecks: (params = {}) => get(`/crm-checks?${new URLSearchParams(params)}`),
  createCrmCheck: (data) => post('/crm-checks', data),
  updateCrmCheck: (id, data) => patch(`/crm-checks/${id}`, data),

  // Налаштування
  // Тариф, оплата (WayForPay), підказки-тури
  billingStatus: () => get('/billing/status'),
  billingCheckout: (data) => post('/billing/checkout', data),
  billingPayment: (ref) => get(`/billing/payments/${encodeURIComponent(ref)}`),
  toursSeen: () => get('/tours'),
  tourMarkSeen: (key) => post(`/tours/${encodeURIComponent(key)}/seen`),

  getTenantSettings: () => get('/tenant'),
  getStaff: () => get('/staff'), // люди з доступом до CRM магазину (SSO) — «Хто оформив»
  updateTenantSettings: (data) => patch('/tenant', data),
  regenerateApiKey: () => post('/tenant/regenerate-key'),
  regeneratePublicKey: () => post('/tenant/regenerate-public-key'),
  refreshExchangeRate: () => post('/tenant/refresh-exchange-rate'),
  catalogSync: () => get('/tenant/catalog-sync'),
  saveCatalogSync: (data) => put('/tenant/catalog-sync', data),
  runCatalogSync: (dryRun) => post('/tenant/catalog-sync/run', { dryRun: !!dryRun }),
  zernioStatus: () => get('/integrations/zernio-status'),
  uploadFile,
};

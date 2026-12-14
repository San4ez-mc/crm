// «Популярні товари»: який список бачить сайт магазину. Магазин-приймач дзеркального каталогу (CatalogSync) без власного
// списку бере список джерела — товари ведуть у джерелі (goverla_shop), а сайт читає приймач (goverla_landing).
const { db } = require('@crm/db');
const { ValidationError } = require('@crm/errors');

const SHOWCASE_MAX = 24;

/** Map(productId магазину tenantId → номер у списку, з 1). Порожня — список не заповнено. */
async function showcasePositions(tenantId) {
  const own = await db.showcaseItem.findMany({ where: { tenantId }, orderBy: { position: 'asc' }, select: { productId: true } });
  if (own.length) return new Map(own.map((x, i) => [x.productId, i + 1]));
  const sync = await db.catalogSync.findUnique({ where: { tenantId }, select: { sourceTenantId: true, enabled: true } });
  if (!sync || !sync.enabled) return new Map();
  const src = await db.showcaseItem.findMany({ where: { tenantId: sync.sourceTenantId }, orderBy: { position: 'asc' }, select: { productId: true } });
  if (!src.length) return new Map();
  const mirrored = await db.product.findMany({ where: { tenantId, syncSourceId: { in: src.map((x) => x.productId) } }, select: { id: true, syncSourceId: true } });
  const bySource = new Map(mirrored.map((p) => [p.syncSourceId, p.id]));
  return new Map(src.map((x, i) => [bySource.get(x.productId), i + 1]).filter(([id]) => id));
}

/** Власний список магазину по порядку (для CRM і MCP). */
async function listShowcase(tenantId) {
  const rows = await db.showcaseItem.findMany({
    where: { tenantId },
    orderBy: { position: 'asc' },
    include: { product: { select: { id: true, name: true, sku: true, price: true, thumbnailUrl: true, images: true, outOfStock: true } } },
  });
  return rows.map(({ product: p }) => ({ productId: p.id, name: p.name, sku: p.sku, price: Number(p.price), thumbnail: p.thumbnailUrl || p.images[0] || null, outOfStock: p.outOfStock }));
}

/** Замінює список цілком; порядок масиву = порядок на сайті. */
async function saveShowcase(tenantId, ids) {
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !x)) throw new ValidationError('productIds — масив id товарів');
  if (new Set(ids).size !== ids.length) throw new ValidationError('Товар у списку повторюється');
  if (ids.length > SHOWCASE_MAX) throw new ValidationError(`У списку не більше ${SHOWCASE_MAX} товарів`);
  const own = await db.product.count({ where: { tenantId, id: { in: ids } } });
  if (own !== ids.length) throw new ValidationError('У списку є товар, якого немає в цьому магазині');
  await db.$transaction([
    db.showcaseItem.deleteMany({ where: { tenantId } }),
    db.showcaseItem.createMany({ data: ids.map((productId, position) => ({ tenantId, productId, position })) }),
  ]);
  return listShowcase(tenantId);
}

module.exports = { SHOWCASE_MAX, showcasePositions, listShowcase, saveShowcase };

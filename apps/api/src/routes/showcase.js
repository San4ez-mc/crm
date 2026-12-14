// «Популярні товари» (2026-12-14): впорядкований список товарів, який сайт магазину показує в блоці популярних.
const express = require('express');
const { db } = require('@crm/db');
const asyncHandler = require('../middleware/asyncHandler');
const { SHOWCASE_MAX, listShowcase, saveShowcase } = require('../lib/showcase');

const router = express.Router();

// Звʼязок із дзеркальним каталогом: звідки цей магазин бере список і де він ще показується.
async function links(tenantId) {
  const name = async (id) => (await db.tenant.findUnique({ where: { id }, select: { name: true } }))?.name || '';
  const incoming = await db.catalogSync.findUnique({ where: { tenantId }, select: { sourceTenantId: true, enabled: true } });
  const outgoing = await db.catalogSync.findMany({ where: { sourceTenantId: tenantId, enabled: true }, select: { tenantId: true } });
  const receivers = await Promise.all(outgoing.map(async (r) => ({ name: await name(r.tenantId), hasOwnList: (await db.showcaseItem.count({ where: { tenantId: r.tenantId } })) > 0 })));
  return { source: incoming?.enabled ? await name(incoming.sourceTenantId) : null, receivers, max: SHOWCASE_MAX };
}

router.get('/showcase', asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await listShowcase(req.tenant.id), meta: await links(req.tenant.id) });
}));

// PUT /showcase { productIds: [...] } — замінює список цілком; порядок масиву = порядок на сайті.
router.put('/showcase', asyncHandler(async (req, res) => {
  const data = await saveShowcase(req.tenant.id, req.body?.productIds);
  res.json({ ok: true, data, meta: await links(req.tenant.id) });
}));

module.exports = router;

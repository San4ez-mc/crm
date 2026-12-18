// §4.11 Return (повернення/обмін) — §9.11.
const express = require('express');
const { db } = require('@crm/db');
const asyncHandler = require('../middleware/asyncHandler');
const { ValidationError, NotFoundError } = require('@crm/errors');

const router = express.Router();

// details від бота — лише відомі поля, короткі рядки (підтверджена клієнтом заявка).
function cleanDetails(d) {
  if (d === undefined) return undefined;
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return null;
  const s = (v, n) => (v == null || v === '' ? undefined : String(v).slice(0, n));
  const del = d.delivery && typeof d.delivery === 'object' ? { name: s(d.delivery.name, 120), phone: s(d.delivery.phone, 40), place: s(d.delivery.place, 240) } : undefined;
  return { itemLine: s(d.itemLine, 200), oldSize: s(d.oldSize, 40), newSize: s(d.newSize, 80), receivedTtn: s(d.receivedTtn, 20), returnTtn: s(d.returnTtn, 20), refundCard: s(d.refundCard, 24), delivery: del, confirmedAt: s(d.confirmedAt, 40), confirmedBy: s(d.confirmedBy, 20) };
}

const CONFIRMED = ['confirmed', 'completed'];
// Статус «new» = бот лише зафіксував БАЖАННЯ клієнта (18.12, Edits Олексія про ЗП: клієнти часто передумують) — нічого не змінюємо.
// Картку переносимо на стадію «Повернення»/«Обмін» лише коли менеджер підтвердив (confirmed|completed).
async function moveToReturnStage(order, type) {
  // Клієнт відмовився на пошті (Нова пошта: «Відмова від отримання») — це «Не забрав на пошті» і % відмов, а не повернення товару:
  // запис лишається в журналі, а замовлення з дошки у «Повернення» не переносимо (Edits Олексія, 31.10).
  if (!order || !order.stage || !order.stage.pipelineId || /відмов/i.test(String(order.ttnStatus || ''))) return;
  // 17.11 (Олексій: «сюди тільки повернення»; обміни він у CRM новим замовленням не вносить): повернення → стадія «Повернення» (стара назва
  // «Повернення/обмін»), обмін → власна стадія «Обмін», а якщо її нема — картку не рухаємо.
  const stage = await db.stage.findFirst({ where: { pipelineId: order.stage.pipelineId, name: { in: type === 'exchange' ? ['Обмін'] : ['Повернення', 'Повернення/обмін'] } } });
  if (stage && stage.id !== order.stageId) await db.order.update({ where: { id: order.id }, data: { stageId: stage.id } }).catch(() => {});
}

router.get('/returns', asyncHandler(async (req, res) => {
  const { take = '50', skip = '0' } = req.query;
  const [items, total] = await Promise.all([
    db.return.findMany({
      where: { tenantId: req.tenant.id },
      include: { order: { include: { buyer: true, stage: { select: { name: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: Number(take),
      skip: Number(skip),
    }),
    db.return.count({ where: { tenantId: req.tenant.id } }),
  ]);
  res.json({ ok: true, data: items, meta: { total, take: Number(take), skip: Number(skip) } });
}));

router.post('/returns', asyncHandler(async (req, res) => {
  const { type, reason, status, ttn, exchangeFor, source, funnelSessionId, igUsername, senderName } = req.body || {};
  const detailsN = cleanDetails((req.body || {}).details);
  let { orderId } = req.body || {};
  if (!['return', 'exchange'].includes(type)) throw new ValidationError('type: return | exchange');
  if (status && !['new', ...CONFIRMED].includes(status)) throw new ValidationError('status: new | confirmed | completed');
  // Без orderId — за розмовою воронки (2026-10-14): замовлення, оформлені менеджером у чаті, у CRM не потрапляли, тож бот не мав
  // до чого привʼязати обмін/повернення — розділ «Повернення/обміни» був порожній (9 справжніх обмінів/повернень за 11–13.10).
  // Привʼязуємо до картки цієї розмови (є на кожну розмову бота); нема — створюємо картку з нікнеймом. Без покупця картка —
  // не «замовлення» в аналітиці (lib/margin ORDER_PLACED_WHERE), тож продажі не спотворюються.
  if (!orderId && funnelSessionId) {
    let card = await db.order.findFirst({ where: { tenantId: req.tenant.id, funnelSessionId: String(funnelSessionId) }, select: { id: true } });
    if (!card) card = await db.order.create({ data: { tenantId: req.tenant.id, funnelSessionId: String(funnelSessionId), sourceName: 'Instagram', lastClientAt: new Date(), ...(senderName ? { contactName: String(senderName).slice(0, 120) } : {}), ...(igUsername ? { contactIg: String(igUsername).slice(0, 120) } : {}) }, select: { id: true } });
    orderId = card.id;
  }
  if (!orderId) throw new ValidationError('orderId або funnelSessionId обовʼязковий');
  const order = await db.order.findFirst({ where: { id: orderId, tenantId: req.tenant.id }, include: { stage: { select: { pipelineId: true } } } });
  if (!order) throw new NotFoundError('Order', orderId);
  const ret = await db.return.create({
    data: { tenantId: req.tenant.id, orderId, type, reason: reason || null, status: status || 'new', ttn: ttn ? String(ttn).replace(/\D/g, '') || null : null, exchangeFor: exchangeFor || null, source: source || null, ...(detailsN ? { details: detailsN } : {}) },
  });
  // Стадія — лише для підтвердженого запису (раніше бот переносив картку на слові «хочу повернути»; 18.12).
  if (CONFIRMED.includes(ret.status)) await moveToReturnStage(order, type);
  res.status(201).json({ ok: true, data: ret });
}));

router.patch('/returns/:id', asyncHandler(async (req, res) => {
  const existing = await db.return.findFirst({ where: { id: req.params.id, tenantId: req.tenant.id } });
  if (!existing) throw new NotFoundError('Return', req.params.id);
  const { status, reason, ttn, exchangeFor } = req.body || {};
  const detailsN = cleanDetails((req.body || {}).details);
  if (status && !['new', 'confirmed', 'completed'].includes(status)) throw new ValidationError('status: new | confirmed | completed');
  const ret = await db.return.update({
    where: { id: existing.id },
    data: { ...(status !== undefined ? { status } : {}), ...(reason !== undefined ? { reason } : {}), ...(ttn !== undefined ? { ttn: ttn ? String(ttn).replace(/\D/g, '') || null : null } : {}), ...(exchangeFor !== undefined ? { exchangeFor: exchangeFor || null } : {}), ...(detailsN !== undefined ? { details: detailsN === null ? require('@prisma/client').Prisma.DbNull : detailsN } : {}) },
  });
  // Менеджер підтвердив (у CRM або кнопкою в Telegram) — лише тепер картка йде на стадію «Повернення»/«Обмін».
  if (!CONFIRMED.includes(existing.status) && CONFIRMED.includes(ret.status)) {
    const order = await db.order.findFirst({ where: { id: ret.orderId, tenantId: req.tenant.id }, include: { stage: { select: { pipelineId: true } } } });
    await moveToReturnStage(order, ret.type);
  }
  res.json({ ok: true, data: ret });
}));

// Масове видалення записів (18.12, Олексій: «видалити усі обміни та помилково подані ботом повернення — тоді порахую ЗП»).
// Видаляється ЛИШЕ журнал Return; стадія картки не змінюється (повернене/продаж у звітах визначає стадія — lib/margin.js).
// body: { ids: [...] } АБО { scope: 'exchanges' | 'unconfirmed' }. Що саме видалено — у журналі pm2 (для відновлення).
router.post('/returns/bulk-delete', asyncHandler(async (req, res) => {
  const { ids, scope } = req.body || {};
  let where;
  if (Array.isArray(ids) && ids.length) where = { id: { in: ids.map(String).slice(0, 2000) } };
  else if (scope === 'exchanges') where = { type: 'exchange' };
  else if (scope === 'unconfirmed') where = { status: 'new' };
  else throw new ValidationError('ids: [..] або scope: exchanges | unconfirmed');
  const rows = await db.return.findMany({ where: { tenantId: req.tenant.id, ...where } });
  if (!rows.length) return res.json({ ok: true, data: { deleted: 0 } });
  console.info('[returns] bulk-delete', JSON.stringify({ tenant: req.tenant.id, scope: scope || 'ids', rows: rows.map((r) => ({ id: r.id, orderId: r.orderId, type: r.type, status: r.status, source: r.source, ttn: r.ttn, reason: r.reason, exchangeFor: r.exchangeFor, createdAt: r.createdAt })) }));
  const del = await db.return.deleteMany({ where: { tenantId: req.tenant.id, id: { in: rows.map((r) => r.id) } } });
  res.json({ ok: true, data: { deleted: del.count } });
}));

router.delete('/returns/:id', asyncHandler(async (req, res) => {
  const existing = await db.return.findFirst({ where: { id: req.params.id, tenantId: req.tenant.id } });
  if (!existing) throw new NotFoundError('Return', req.params.id);
  console.info('[returns] delete', JSON.stringify({ tenant: req.tenant.id, id: existing.id, orderId: existing.orderId, type: existing.type, status: existing.status, source: existing.source }));
  await db.return.delete({ where: { id: existing.id } });
  res.json({ ok: true, data: { deleted: 1 } });
}));

module.exports = router;

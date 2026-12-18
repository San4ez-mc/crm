// §6 Аналітика — 5 звітів, кожен з фільтром період (+ товар/реклама де доречно).
// Скрізь виключаємо замовлення, на які є Return (щоб маржа/конверсія не завищувались, §4.11).
// Органічні звернення (без реклами) мають порожні firstTouchAdId/lastTouchAdId — виключаються
// з розрахунків по рекламі природно (§2, "AdClick для органічних звернень").
const express = require('express');
const { db } = require('@crm/db');
const asyncHandler = require('../middleware/asyncHandler');
const { parseFrom, parseTo, kyivDayKey, dayRange } = require('../lib/dateRange');
const { loadExpenseMap, marginPerOrderItem, cogsAt, itemUnit, itemPieces, REAL_SALE_ORDER_WHERE, ORDER_PLACED_WHERE, LEAD_WHERE, placedAtOf, isReturnedOrder } = require('../lib/margin');
const { ensureFreshUsdRate, rowToUAH, adSpendUAHByProduct } = require('../lib/currency');
const { unlinkedRow } = require('../lib/unlinkedRow');
const { ValidationError } = require('@crm/errors');

const router = express.Router();

// Прогноз «Щоденної аналітики», %: так воно в goverla (20% відмов на пошті + 3% повернень), поки власник не вписав свої.
const DEFAULT_FORECAST_REFUSAL = 20;
const DEFAULT_FORECAST_RETURN = 3;

function periodWhere(from, to) {
  if (!from && !to) return {};
  return { createdAt: { ...(from ? { gte: parseFrom(from) } : {}), ...(to ? { lte: parseTo(to) } : {}) } };
}
// Оформлені замовлення — за датою оформлення (lib/margin placedAtOf); periodWhere — для карток розмов і повернень.
// placedBy — фільтр «хто оформив» (Edits 1a01e6dd: менеджери хочуть бачити свої цифри за день); порожньо — усі.
function placedWhere(from, to, placedBy) {
  const by = placedBy ? { placedBy: String(placedBy).trim() } : {};
  if (!from && !to) return by;
  return { placedAt: { ...(from ? { gte: parseFrom(from) } : {}), ...(to ? { lte: parseTo(to) } : {}) }, ...by };
}

// Хто оформляв замовлення (для випадаючого списку «Менеджер» у звітах): імена з Order.placedBy, найактивніші зверху.
router.get('/analytics/placed-by', asyncHandler(async (req, res) => {
  const rows = await db.order.groupBy({ by: ['placedBy'], where: { tenantId: req.tenant.id, ...ORDER_PLACED_WHERE, placedBy: { not: null } }, _count: { _all: true } });
  res.json({ ok: true, data: rows.filter((r) => String(r.placedBy || '').trim()).map((r) => ({ name: r.placedBy, orders: r._count._all })).sort((a, b) => b.orders - a.orders) });
}));

// ── §6.1 Топ товарів за продажами ────────────────────────────────────────
router.get('/analytics/top-products', asyncHandler(async (req, res) => {
  const { from, to, includeUpsells } = req.query;
  const items = await db.orderItem.findMany({
    where: {
      order: { tenantId: req.tenant.id, ...placedWhere(from, to, req.query.placedBy), ...REAL_SALE_ORDER_WHERE },
      ...(includeUpsells === 'true' ? {} : { isUpsell: false }),
    },
    include: { product: { select: { id: true, name: true, sku: true } } },
  });
  const byProduct = new Map();
  for (const it of items) {
    const key = it.productId || `unlinked:${it.name}`;
    const row = byProduct.get(key) || { productId: it.productId, name: it.product?.name || it.name, sku: it.product?.sku || null, quantity: 0, revenue: 0 };
    row.quantity += it.quantity;
    row.revenue += Number(it.price) * it.quantity;
    byProduct.set(key, row);
  }
  const data = [...byProduct.values()].sort((a, b) => b.revenue - a.revenue);
  res.json({ ok: true, data });
}));

// ── §6.2 Реклама: кліки → покупки (first-touch і last-touch окремо) ──────
// Два різних "кліки": AdClick — наші власні (перехід у діалог з реклами), AdSpendDaily.clicks/
// impressions — платформні метрики Meta (для CTR/CPC/CPM). revenueFirstTouch/roas — дохід із
// замовлень, де це оголошення було first-touch (без Return), ROAS = дохід/витрата.
router.get('/analytics/ads-conversion', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const tenant = await ensureFreshUsdRate(req.tenant);
  const usdRate = Number(tenant.usdExchangeRate || 0);
  // Витрати — колонка-дата (день Ads Manager): межі — київські календарні дні, не моменти часу (dateRange.dayRange, Edit ca88ee28).
  const spendDateWhere = from || to ? { date: dayRange(from, to) } : {};
  // Варіанти Advantage+ («_Group_1») не показуємо окремо — їхні дотики зараховано справжньому оголошенню (lib/adVariants.js).
  const ads = await db.ad.findMany({ where: { tenantId: req.tenant.id, variantOfAdId: null }, include: { product: { select: { id: true, name: true } } } });

  // 2026-10-05: раніше — 6 запитів на КОЖНЕ оголошення одночасно (Promise.all по ~1700 рекламах ≈ 10 000 запитів при пулі
  // з 9 з'єднань): пул вичерпувався, сторінка «Аналітика» падала й тягнула за собою весь CRM (тайм-аути в інших запитах).
  // Тепер — по одному агрегованому запиту на показник для всіх оголошень, далі зводимо в памʼяті. Результат той самий.
  const tenantAds = { tenantId: req.tenant.id };
  const orderWhere = { tenantId: req.tenant.id, ...placedWhere(from, to, req.query.placedBy), ...REAL_SALE_ORDER_WHERE };
  const [clickRows, spendRows, firstRows, lastRows, revenueOrders] = await Promise.all([
    // «Кліки» (наші) = розмови, які почались із цієї реклами (картки воронки з firstTouchAdId). Раніше — порожня таблиця AdClick.
    db.order.groupBy({ by: ['firstTouchAdId'], where: { tenantId: req.tenant.id, ...periodWhere(from, to), ...LEAD_WHERE, firstTouchAdId: { not: null } }, _count: { _all: true } }).then((rows) => rows.map((r) => ({ adId: r.firstTouchAdId, _count: r._count }))),
    // Реклама в Meta йде в $, решта показників (виручка/маржа) — у грн; без конвертації
    // ROAS/CPC/CPM порівнювали б несумісні валюти (2026-09-07, фідбек власника).
    db.adSpendDaily.groupBy({ by: ['adId', 'currency'], where: { ad: tenantAds, ...spendDateWhere }, _sum: { amount: true, impressions: true, clicks: true } }),
    db.order.groupBy({ by: ['firstTouchAdId'], where: { ...orderWhere, firstTouchAdId: { not: null } }, _count: { _all: true } }),
    db.order.groupBy({ by: ['lastTouchAdId'], where: { ...orderWhere, lastTouchAdId: { not: null } }, _count: { _all: true } }),
    db.order.findMany({ where: { ...orderWhere, firstTouchAdId: { not: null } }, select: { firstTouchAdId: true, items: { select: { price: true, quantity: true } } } }),
  ]);
  const clicksBy = new Map(clickRows.map((r) => [r.adId, r._count._all]));
  const spendBy = new Map();
  for (const r of spendRows) {
    const s = spendBy.get(r.adId) || { spend: 0, impressions: 0, clicks: 0 };
    s.spend += rowToUAH(r._sum.amount, r.currency, usdRate);
    s.impressions += Number(r._sum.impressions || 0); s.clicks += Number(r._sum.clicks || 0);
    spendBy.set(r.adId, s);
  }
  const firstBy = new Map(firstRows.map((r) => [r.firstTouchAdId, r._count._all]));
  const lastBy = new Map(lastRows.map((r) => [r.lastTouchAdId, r._count._all]));
  const revenueBy = new Map();
  for (const o of revenueOrders) revenueBy.set(o.firstTouchAdId, (revenueBy.get(o.firstTouchAdId) || 0) + o.items.reduce((s, it) => s + Number(it.price) * it.quantity, 0));

  const data = ads.map((ad) => {
    const clicks = clicksBy.get(ad.id) || 0;
    const sp = spendBy.get(ad.id) || { spend: 0, impressions: 0, clicks: 0 };
    const spend = sp.spend;
    const impressions = sp.impressions;
    const platformClicks = sp.clicks;
    const firstTouchOrders = firstBy.get(ad.id) || 0;
    const lastTouchOrders = lastBy.get(ad.id) || 0;
    const revenueFirstTouch = revenueBy.get(ad.id) || 0;
    return {
      adId: ad.id,
      name: ad.name || ad.externalId || ad.id,
      productId: ad.productId,
      productName: ad.product?.name || null,
      clicks,
      purchasesFirstTouch: firstTouchOrders,
      purchasesLastTouch: lastTouchOrders,
      impressions: impressions || null,
      platformClicks: platformClicks || null,
      ctr: impressions > 0 ? (platformClicks / impressions) * 100 : null,
      cpc: platformClicks > 0 ? spend / platformClicks : null,
      cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
      conversionFirstTouch: clicks > 0 ? firstTouchOrders / clicks : null,
      conversionLastTouch: clicks > 0 ? lastTouchOrders / clicks : null,
      spend,
      costPerPurchase: firstTouchOrders > 0 ? spend / firstTouchOrders : null,
      revenueFirstTouch,
      roas: spend > 0 ? revenueFirstTouch / spend : null,
    };
  });
  res.json({ ok: true, data: data.sort((a, b) => b.spend - a.spend) });
}));

// ── §6.3 Маржа по товару (дохід − ProductExpense за період) ─────────────
router.get('/analytics/margin', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const fromDate = parseFrom(from);
  const toDate = parseTo(to);
  const tenant = await ensureFreshUsdRate(req.tenant);
  const usdRate = Number(tenant.usdExchangeRate || 0);

  const products = await db.product.findMany({
    where: { tenantId: req.tenant.id },
    include: {
      productExpense: true,
      orderItems: { where: { order: { ...REAL_SALE_ORDER_WHERE, ...placedWhere(from, to, req.query.placedBy) } }, include: { order: { select: { isRefused: true, createdAt: true, placedAt: true } } } },
    },
  });
  const expenseByProduct = await loadExpenseMap(req.tenant.id);
  // Витрати на рекламу — один агрегований запит на всі товари (раніше — окремий запит на кожен товар одночасно,
  // це разом з ads-conversion вичерпувало пул зʼєднань, 2026-10-05). Реклама в Meta йде в $ — конвертуємо в грн (2026-09-07).
  const adSpendByProduct = await adSpendUAHByProduct(req.tenant.id, fromDate || toDate ? { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } : null, usdRate);

  const data = products.map((p) => {
    const qty = p.orderItems.reduce((s, it) => s + it.quantity, 0);
    const revenue = p.orderItems.reduce((s, it) => s + Number(it.price) * it.quantity, 0);
    const adSpend = adSpendByProduct.get(p.id) || 0;
    // Собівартість за ціною постачальника, що діяла на дату КОЖНОГО замовлення (не поточною) —
    // той самий принцип, що marginPerOrderItem, щоб managerCost-residual нижче був коректним.
    // Комплект: ціна постачальника = сума по речах усередині (lib/margin itemUnit), а не власний (порожній) рядок витрат комплекту.
    const cogsTotal = p.orderItems.reduce((s, it) => s + itemUnit(it, expenseByProduct, placedAtOf(it.order)).cogs * it.quantity, 0);
    // ЗП менеджера — per-item через спільну формулу (10% від націнки, 0 за відмову),
    // не флет-формула по всій виручці товару (2026-09-05, правило власника).
    const marginBeforeAdSpend = p.orderItems.reduce((s, it) => s + marginPerOrderItem(it, expenseByProduct, it.order.isRefused, placedAtOf(it.order)), 0);
    const managerCost = revenue - cogsTotal - marginBeforeAdSpend;
    const margin = marginBeforeAdSpend - adSpend;
    return { productId: p.id, name: p.name, sku: p.sku, revenue, qty, adSpend, cogs: cogsTotal, managerCost, margin, marginPercent: revenue > 0 ? (margin / revenue) * 100 : null };
  });
  const rows = data.filter((r) => r.qty > 0).sort((a, b) => b.margin - a.margin);
  // Позиції без товару й реклама без товару — окремим рядком, щоб Σ по товарах збігалась із «Щоденною» (аудит 09.11).
  const un = await unlinkedRow(req.tenant.id, { placedWhereObj: placedWhere(from, to, req.query.placedBy), adRange: fromDate || toDate ? { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } : null, usdRate, expenseByProduct, adSpendByProduct });
  if (un) rows.push(un);
  res.json({ ok: true, data: rows });
}));

// ── Менеджери: хто скільки оформив, % відмов, маржа, ЗП за формулою (31.10) ─────────────────────────────────────────────
// Edits Олексія (27–31.10): «роблю в статистиці фільтр по менеджеру — дивлюсь, скільки в неї було замовлень, % відмов, загальна маржа — і
// рахую зарплату». Групуємо оформлені замовлення за «Хто оформив» (Order.placedBy) за ДАТОЮ ОФОРМЛЕННЯ. Оформлено = усі з покупцем, крім
// скасованих (відмови входять — це знаменник «% відмов»). Виручка/маржа/ЗП — лише з фактичних продажів (не відмова, без повернення), маржа
// до витрат на рекламу (її на менеджера не розкласти). ЗП = managerCost за формулою товару (marginPerOrderItem: фікс + % від націнки).
router.get('/analytics/managers', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const expenseByProduct = await loadExpenseMap(req.tenant.id);
  const orders = await db.order.findMany({
    where: { tenantId: req.tenant.id, ...ORDER_PLACED_WHERE, ...placedWhere(from, to, req.query.placedBy) },
    select: { placedBy: true, isRefused: true, placedAt: true, createdAt: true, returns: { select: { id: true, type: true, status: true } }, stage: { select: { name: true } }, items: { select: { productId: true, price: true, quantity: true, components: true } } },
  });
  const rows = new Map();
  for (const o of orders) {
    const key = (o.placedBy && o.placedBy.trim()) || 'не вказано';
    const r = rows.get(key) || { manager: key, orders: 0, refused: 0, returned: 0, revenue: 0, margin: 0, managerPay: 0 };
    r.orders++;
    if (o.isRefused) r.refused++;
    else if (isReturnedOrder(o)) r.returned++;
    else {
      const at = placedAtOf(o);
      for (const it of o.items) {
        const revenue = Number(it.price) * it.quantity;
        const cogs = itemUnit(it, expenseByProduct, at).cogs * it.quantity;
        const margin = marginPerOrderItem(it, expenseByProduct, false, at);
        r.revenue += revenue; r.margin += margin; r.managerPay += revenue - cogs - margin;
      }
    }
    rows.set(key, r);
  }
  const data = [...rows.values()].map((r) => ({ ...r, refusedPct: r.orders ? (r.refused / r.orders) * 100 : 0 })).sort((a, b) => b.orders - a.orders);
  res.json({ ok: true, data });
}));

// ── §6.4 Допродажі ────────────────────────────────────────────────────────
// Примітка: модель не фіксує «запропоновано, але відхилено» — acceptanceRate тут це
// частка появи товару як допродажу серед усіх його появ у замовленнях (наближення з наявних даних).
router.get('/analytics/upsells', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const orders = await db.order.findMany({
    where: { tenantId: req.tenant.id, ...placedWhere(from, to, req.query.placedBy), ...REAL_SALE_ORDER_WHERE },
    include: { items: { include: { product: { select: { id: true, name: true } } } } },
  });

  const pairCounts = new Map(); // "mainId|upsellId" -> {mainName, upsellName, count}
  const appearances = new Map(); // productId -> {name, total, asUpsell}

  for (const order of orders) {
    const mains = order.items.filter((it) => !it.isUpsell && it.productId);
    const upsells = order.items.filter((it) => it.isUpsell && it.productId);
    for (const it of order.items) {
      if (!it.productId) continue;
      const row = appearances.get(it.productId) || { productId: it.productId, name: it.product?.name || it.name, total: 0, asUpsell: 0 };
      row.total += 1;
      if (it.isUpsell) row.asUpsell += 1;
      appearances.set(it.productId, row);
    }
    for (const main of mains) {
      for (const up of upsells) {
        const key = `${main.productId}|${up.productId}`;
        const row = pairCounts.get(key) || { mainProductId: main.productId, mainName: main.product?.name || main.name, upsellProductId: up.productId, upsellName: up.product?.name || up.name, count: 0 };
        row.count += 1;
        pairCounts.set(key, row);
      }
    }
  }

  const topPairs = [...pairCounts.values()].sort((a, b) => b.count - a.count).slice(0, 50);
  const acceptance = [...appearances.values()]
    .filter((r) => r.asUpsell > 0)
    .map((r) => ({ ...r, acceptanceRate: r.total > 0 ? (r.asUpsell / r.total) * 100 : 0 }))
    .sort((a, b) => b.acceptanceRate - a.acceptanceRate);

  res.json({ ok: true, data: { topPairs, acceptance } });
}));

// ── §6.5 Середній час від кліку до покупки ───────────────────────────────
router.get('/analytics/time-to-purchase', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const orders = await db.order.findMany({
    where: { tenantId: req.tenant.id, firstTouchAt: { not: null }, ...placedWhere(from, to, req.query.placedBy), ...REAL_SALE_ORDER_WHERE },
    select: { id: true, createdAt: true, placedAt: true, firstTouchAt: true, firstTouchAdId: true, items: { select: { productId: true }, take: 1 } },
  });
  const diffsMinutes = orders.map((o) => (placedAtOf(o).getTime() - o.firstTouchAt.getTime()) / 60000);
  const overall = summarize(diffsMinutes);

  const byAd = groupSummarize(orders.map((o) => ({ key: o.firstTouchAdId, minutes: (placedAtOf(o).getTime() - o.firstTouchAt.getTime()) / 60000 })));
  const byProduct = groupSummarize(orders.map((o) => ({ key: o.items[0]?.productId || null, minutes: (placedAtOf(o).getTime() - o.firstTouchAt.getTime()) / 60000 })).filter((x) => x.key));

  res.json({ ok: true, data: { overall, byAd, byProduct } });
}));

// ── Щоденні звіти («Рука на пульсі») — доповнення 2026-08-31 ────────────────
// Маржа per-order = дохід − cogs − managerCost (той самий підхід, що /analytics/margin
// і /product-expenses), АЛЕ без відрахування рекламного бюджету — рекламу віднімаємо
// окремо на рівні "Прибуток", щоб не рахувати її двічі. Фінансові наслідки відмови
// (хто платить за зворотну доставку) ще НЕ визначені (чекаємо правил від Олексія) —
// тут відмова лише виключає замовлення з "успішної" виручки, без додаткових штрафів.
const dayKey = kyivDayKey;

// ── Щоденне зведення по всьому tenant (скріншот "День") ─────────────────
router.get('/analytics/daily', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const tenant = await ensureFreshUsdRate(req.tenant);
  const usdRate = Number(tenant.usdExchangeRate || 0);
  const expenseByProduct = await loadExpenseMap(tenant.id);

  const [forecastRows, orders, spendRows, leadRows, returns] = await Promise.all([
    // Усі записи до кінця періоду, а не лише всередині: курс і витрати «переходять» на наступні дні, тож потрібне останнє значення ДО початку.
    db.dayForecast.findMany({ where: { tenantId: tenant.id, ...(to ? { date: { lte: dayRange(from, to).lte } } : {}) }, orderBy: { date: 'asc' } }),
    db.order.findMany({
      where: { tenantId: tenant.id, ...placedWhere(from, to, req.query.placedBy), ...ORDER_PLACED_WHERE },
      include: { items: true, buyer: { select: { id: true } }, returns: { select: { id: true, type: true, status: true } }, stage: { select: { name: true } } },
    }),
    db.adSpendDaily.findMany({ where: { ad: { tenantId: tenant.id }, ...(from || to ? { date: dayRange(from, to) } : {}) } }),
    // «Нові повідомлення» = нові розмови з воронки (картки). Раніше — таблиця AdClick, яку з 13.09 ніхто не заповнює (0 записів).
    db.order.findMany({ where: { tenantId: tenant.id, ...periodWhere(from, to), ...LEAD_WHERE }, select: { createdAt: true, aiCostUsd: true } }),
    db.return.findMany({ where: { tenantId: tenant.id, ...(from || to ? { createdAt: { ...(from ? { gte: parseFrom(from) } : {}), ...(to ? { lte: parseTo(to) } : {}) } } : {}) } }),
  ]);

  // Для "новий/повторний клієнт" потрібна історія покупця ДО цього замовлення — рахуємо по всій базі, не тільки в періоді.
  const firstOrderAtByBuyer = new Map();
  for (const o of await db.order.findMany({ where: { tenantId: tenant.id, ...ORDER_PLACED_WHERE }, select: { buyerId: true, createdAt: true, placedAt: true }, orderBy: { placedAt: 'asc' } })) {
    if (!firstOrderAtByBuyer.has(o.buyerId)) firstOrderAtByBuyer.set(o.buyerId, placedAtOf(o));
  }

  const days = new Map(); // dayKey -> accumulator
  function bucket(key) {
    if (!days.has(key)) {
      days.set(key, {
        date: key, ordersCount: 0, refusedCount: 0, marginNonRefusedTotal: 0, managerPay: 0,
        qtySold: 0, qtyRepeat: 0, newBuyerOrders: 0,
      });
    }
    return days.get(key);
  }

  for (const order of orders) {
    const at = placedAtOf(order);
    const key = dayKey(at);
    const b = bucket(key);
    b.ordersCount += 1;
    if (order.isRefused) b.refusedCount += 1;
    else if (isReturnedOrder(order)) b.returnOrders = (b.returnOrders || 0) + 1; // замовлення цього дня, що вже мають повернення (не відмова)
    // 2026-09-12 (аудит аналітики): "фактичний продаж" — не відмова НА ПРИДБАННІ і без
    // оформленого повернення. ordersCount/refusedCount лишаються по ВСІХ замовленнях
    // (це і є суть "Відсоток відмов, %" — знаменник має включати відмови), а от
    // виручка/маржа/продана кількість нижче — лише по isRealSale, як на "Рекламних витратах".
    const isRealSale = !order.isRefused && !isReturnedOrder(order);

    let orderMargin = 0;
    for (const item of order.items) {
      const itemMargin = marginPerOrderItem(item, expenseByProduct, order.isRefused, at);
      orderMargin += itemMargin;
      // ЗП менеджера за позицію = націнка мінус маржа після ЗП (Edits 1a01e6dd: менеджери рахують заробіток як 10% від націнки)
      if (isRealSale) b.managerPay += Number(item.price) * item.quantity - itemUnit(item, expenseByProduct, at).cogs * item.quantity - itemMargin;
      // «Товарів, к-сть» = усі штуки (з допродажами; комплект — за його складом), «Замовлень» — окремим рядком.
      const pieces = itemPieces(item, expenseByProduct);
      if (isRealSale) b.qtySold += pieces;
      const isRepeat = order.buyerId && firstOrderAtByBuyer.get(order.buyerId) && firstOrderAtByBuyer.get(order.buyerId).getTime() < at.getTime();
      if (isRealSale && isRepeat) b.qtyRepeat += pieces;
    }
    if (isRealSale) b.marginNonRefusedTotal += orderMargin;

    const isNewBuyer = !order.buyerId || (firstOrderAtByBuyer.get(order.buyerId)?.getTime() === at.getTime());
    if (isRealSale && isNewBuyer) b.newBuyerOrders += 1;
  }
  // Ручні значення по днях (2026-11-06, Олексій: «окремі поля Курс і Фіксовані витрати, щоб введене сьогодні переносилось на наступний день»):
  // для дня беремо останнє ЗАДАНЕ значення на дату ≤ цього дня, інакше — з налаштувань магазину. Рядок дня без «своєї» цифри
  // (лише прогноз відмов) значення не змінює.
  const manualRows = forecastRows.map((f) => ({ key: f.date.toISOString().slice(0, 10), f }));
  const manualFor = (key, field) => {
    let val = null;
    for (const r of manualRows) { if (r.key > key) break; if (r.f[field] != null) val = Number(r.f[field]); }
    return val;
  };
  const rateFor = (key) => { const v = manualFor(key, 'usdRate'); return v != null && v > 0 ? v : usdRate; };
  for (const spend of spendRows) {
    const b = bucket(dayKey(spend.date));
    // Meta пише суму у $ (spend.currency==='USD') — конвертуємо в грн одразу тут, ОДИН раз,
    // щоб усі похідні показники нижче (прибуток/ROI/CPA/CPL/CPC/CPM) вже рахувались в одній
    // валюті з виручкою/маржею (2026-09-07, фідбек власника: "тут теж витрати в доларі"). Курс — ручний для цього дня, якщо заданий.
    b.adSpend = (b.adSpend || 0) + rowToUAH(spend.amount, spend.currency, rateFor(dayKey(spend.date)));
    if (spend.currency === 'USD') b.adSpendUsd = (b.adSpendUsd || 0) + Number(spend.amount);
    b.impressions = (b.impressions || 0) + Number(spend.impressions || 0);
    b.platformClicks = (b.platformClicks || 0) + Number(spend.clicks || 0);
    b.metaConversations = (b.metaConversations || 0) + Number(spend.conversations || 0); // розмови за даними Facebook
  }
  for (const lead of leadRows) {
    const b = bucket(dayKey(lead.createdAt));
    b.messages = (b.messages || 0) + 1;
    b.aiCostUsd = (b.aiCostUsd || 0) + Number(lead.aiCostUsd || 0); // токени ШІ-бота у розмовах, що почались цього дня
  }
  for (const ret of returns) {
    // Лише підтверджені повернення коштів: обмін і неперевірена заявка (status=new) повернення не є (18.12, Edits Олексія про ЗП).
    if (ret.type !== 'return' || ret.status === 'new') continue;
    const b = bucket(dayKey(ret.createdAt));
    b.returnsCount = (b.returnsCount || 0) + 1;
  }

  const tenantFixed = Number(tenant.dailyFixedCosts || 0);
  const tenantPayroll = Number(tenant.dailyPayrollCosts || 0);
  const tenantPayrollPct = tenant.dailyPayrollPct != null ? Number(tenant.dailyPayrollPct) : null;
  const defRefusal = tenant.forecastRefusalPct != null ? Number(tenant.forecastRefusalPct) : DEFAULT_FORECAST_REFUSAL;
  const defReturn = tenant.forecastReturnPct != null ? Number(tenant.forecastReturnPct) : DEFAULT_FORECAST_RETURN;
  const forecastByDay = new Map(forecastRows.map((f) => [f.date.toISOString().slice(0, 10), f]));

  // Власні показники з ручним введенням (Edits bb8fe39f): значення дня або останнє задане раніше (як курс і постійні витрати).
  const customRowIds = tenant.dailyLayout && Array.isArray(tenant.dailyLayout.rows) ? tenant.dailyLayout.rows.filter((r) => r.custom && r.custom.type === 'manual').map((r) => r.id) : [];
  const customByRow = new Map();
  if (customRowIds.length) {
    const toDay = to ? new Date(String(to).slice(0, 10) + 'T00:00:00Z') : null;
    const cv = await db.dayCustomValue.findMany({ where: { tenantId: tenant.id, rowId: { in: customRowIds }, ...(toDay && !Number.isNaN(toDay.getTime()) ? { date: { lte: toDay } } : {}) }, orderBy: { date: 'asc' } });
    for (const r of cv) { const a = customByRow.get(r.rowId) || []; a.push({ key: r.date.toISOString().slice(0, 10), value: Number(r.value) }); customByRow.set(r.rowId, a); }
  }
  const customFor = (key) => {
    const out = {};
    for (const id of customRowIds) {
      let last = null;
      for (const x of customByRow.get(id) || []) { if (x.key <= key) last = x; else break; }
      out[id] = last ? { value: last.value, own: last.key === key } : { value: null, own: false };
    }
    return out;
  };

  const data = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => {
    const adSpend = d.adSpend || 0; // вже в грн (сконвертовано вище: курс дня — ручний, інакше НБУ)
    const fixedManual = manualFor(date, 'fixedCosts');
    const payrollManual = manualFor(date, 'payrollCosts');
    const fixedCosts = fixedManual != null ? fixedManual : tenantFixed;
    const payrollHand = payrollManual != null ? payrollManual : tenantPayroll; // вручну вписана оплата праці (якщо не задано автоматичний % — див. нижче)
    const dayRate = rateFor(date);
    // Розмови: за даними Facebook (як в Ads Manager) — з них ціна розмови й конверсія; картки в CRM (бот показав товар) — окремо, їх завжди менше
    // (Edits 26.10, 10.11: «розмов в рази більше»). Немає даних Facebook за день (старі дні) — беремо картки.
    const cardMessages = d.messages || 0;
    const messages = d.metaConversations > 0 ? d.metaConversations : cardMessages;
    const impressions = d.impressions || 0;
    const platformClicks = d.platformClicks || 0;
    // Прогноз відмов/повернень (Edits 03.11): посилка їде кілька днів, тож свіжі дні показують ~0% відмов і завищений прибуток.
    // Клітинка дня — ПОВНИЙ очікуваний % для замовлень цього дня; маржа вже без відмов/повернень, що відбулись, тому віднімаємо лише
    // ще не відбуті (прогноз × замовлень мінус уже відомі). Свіжий день (0 відмов) = маржа × (1 − відмови − повернення).
    const fc = forecastByDay.get(date);
    const fRefusal = fc && fc.refusalPct != null ? Number(fc.refusalPct) : defRefusal;
    const fReturn = fc && fc.returnPct != null ? Number(fc.returnPct) : defReturn;
    const goodOrders = d.ordersCount - d.refusedCount - (d.returnOrders || 0);
    const avgGoodMargin = goodOrders > 0 ? d.marginNonRefusedTotal / goodOrders : 0;
    const pendingLoss = Math.max(0, (fRefusal / 100) * d.ordersCount - d.refusedCount) + Math.max(0, (fReturn / 100) * d.ordersCount - (d.returnOrders || 0));
    const marginForecast = Math.max(0, d.marginNonRefusedTotal - avgGoodMargin * pendingLoss);
    const avgGoodPay = goodOrders > 0 ? d.managerPay / goodOrders : 0;
    const managerPayForecast = Math.max(0, d.managerPay - avgGoodPay * pendingLoss); // як і маржа: мінус очікувані відмови/повернення
    const aiCost = (d.aiCostUsd || 0) * (dayRate || 0); // токени ШІ-бота, грн
    // ЗП менеджерів автоматично: % від маржі з прогнозованими відмовами (Налаштування → Загальні). Задано — ручна цифра не використовується.
    const payrollCosts = tenantPayrollPct != null ? (marginForecast * tenantPayrollPct) / 100 : payrollHand;
    const profitExpected = marginForecast - adSpend - fixedCosts - payrollCosts - aiCost;
    const profitNoPayroll = marginForecast - adSpend - fixedCosts - aiCost;
    return {
      marginTotalForecast: marginForecast,
      custom: customFor(date),
      managerPay: d.managerPay,
      managerPayForecast,
      roiForecast: adSpend > 0 ? marginForecast / adSpend : null,
      forecastRefusalPct: fRefusal,
      forecastReturnPct: fReturn,
      forecastRefusalCustom: !!(fc && fc.refusalPct != null),
      forecastReturnCustom: !!(fc && fc.returnPct != null),
      aiCost,
      aiCostUsd: d.aiCostUsd || 0,
      date,
      // Середня маржа ВДАЛОГО замовлення: ділимо на замовлення, що не відмова і не повернення (їхня маржа й є в marginTotal) — раніше повернені лишались у знаменнику (Edits 09.11, аудит).
      marginAvgNonRefused: goodOrders > 0 ? d.marginNonRefusedTotal / goodOrders : null,
      marginAvgWithRefused: d.ordersCount > 0 ? d.marginNonRefusedTotal / d.ordersCount : null,
      orderPrice: d.ordersCount > 0 ? adSpend / d.ordersCount : null, // "Ціна замовлення" = CPA
      profitPerClientNoPayroll: d.ordersCount > 0 ? profitNoPayroll / d.ordersCount : null,
      profitPerClientWithPayroll: d.ordersCount > 0 ? profitExpected / d.ordersCount : null,
      messagePrice: messages > 0 ? adSpend / messages : null, // CPL
      conversionToSale: messages > 0 ? d.ordersCount / messages : null,
      marginTotal: d.marginNonRefusedTotal,
      // Та сама маржа, але ДО ЗП менеджерів (за %): націнка всіх реальних продажів. Edits 12–13.11: Олексій звіряє «ціна − дроп» і бачить на 10% менше, бо marginTotal уже без ЗП менеджера.
      marginBeforeManagerPay: d.marginNonRefusedTotal + d.managerPay,
      adSpend,
      adSpendUsd: d.adSpendUsd || null, // сирі $ з Meta — для звірки з Ads Manager, у розрахунках не бере участі
      newMessages: messages,
      cardMessages,
      messagesFromFacebook: d.metaConversations > 0,
      qtySold: d.qtySold,
      qtyRepeat: d.qtyRepeat,
      clicks: platformClicks,
      impressions,
      roi: adSpend > 0 ? d.marginNonRefusedTotal / adSpend : null, // "Окупність"
      expectedProfit: profitExpected,
      usdExchangeRate: dayRate || null,
      // Ручні поля дня: custom = «введено саме на цей день», інакше показується перенесене з попередніх днів / із налаштувань.
      fixedCostsCustom: !!(fc && fc.fixedCosts != null), payrollCostsCustom: !!(fc && fc.payrollCosts != null), usdRateCustom: !!(fc && fc.usdRate != null),
      usdRateDefault: usdRate || null,
      refusalRate: d.ordersCount > 0 ? (d.refusedCount / d.ordersCount) * 100 : null,
      // «Відсоток повернень» — за ДНЕМ ЗАМОВЛЕННЯ, як і відмови (раніше — за днем, коли оформили повернення: 14 з 15 повернень листопада
      // стосувались замовлень з інших днів, і день показував 0% при двох поверненнях його замовлень). returnsCount лишається довідково.
      returnRate: d.ordersCount > 0 ? ((d.returnOrders || 0) / d.ordersCount) * 100 : null,
      dailyFixedCosts: fixedCosts,
      dailyPayrollCosts: payrollCosts,
      payrollAuto: tenantPayrollPct != null,
      payrollPct: tenantPayrollPct,
      profitNoPayroll,
      newCustomerCost: d.newBuyerOrders > 0 ? adSpend / d.newBuyerOrders : null,
      cpc: platformClicks > 0 ? adSpend / platformClicks : null,
      ctr: impressions > 0 ? (platformClicks / impressions) * 100 : null,
      cpm: impressions > 0 ? (adSpend / impressions) * 1000 : null,
      repeatSalesRate: d.qtySold > 0 ? (d.qtyRepeat / d.qtySold) * 100 : null,
      ordersCount: d.ordersCount,
      refusedCount: d.refusedCount,
    };
  });

  res.json({ ok: true, data });
}));

// Звірка маржі за день (Edits 10–13.11: Олексій рахує вручну «ціна − дроп» і бачить розбіжність у десятки гривень): ті самі замовлення й ті самі
// формули, що в «Щоденній аналітиці», але по кожному замовленню окремо — ціна, дроп, націнка, ЗП менеджера, прапорці. Сума «враховано» = «Маржинальний прибуток всього».
router.get('/analytics/daily-orders', asyncHandler(async (req, res) => {
  const date = String(req.query.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('date має бути у форматі YYYY-MM-DD');
  const expenseByProduct = await loadExpenseMap(req.tenant.id);
  const orders = await db.order.findMany({
    where: { tenantId: req.tenant.id, ...placedWhere(date, date, req.query.placedBy), ...ORDER_PLACED_WHERE },
    include: { items: true, buyer: { select: { fullName: true, igUsername: true } }, returns: { select: { id: true, type: true, status: true } }, stage: { select: { name: true } } },
    orderBy: { placedAt: 'asc' },
  });
  let markupSum = 0, marginSum = 0, countedN = 0, piecesSum = 0;
  const rows = orders.map((o) => {
    const at = placedAtOf(o);
    const real = !o.isRefused && !isReturnedOrder(o);
    let revenue = 0, cogs = 0, margin = 0;
    const items = o.items.map((it) => {
      const unit = itemUnit(it, expenseByProduct, at);
      const rev = Number(it.price) * it.quantity;
      const c = unit.cogs * it.quantity;
      const m = marginPerOrderItem(it, expenseByProduct, o.isRefused, at);
      revenue += rev; cogs += c; margin += m;
      return { name: it.name, qty: it.quantity, price: Number(it.price), cogsUnit: unit.cogs, revenue: rev, markup: rev - c, margin: m, noCogs: !(unit.cogs > 0), pieces: itemPieces(it, expenseByProduct) };
    });
    if (real) { countedN += 1; markupSum += revenue - cogs; marginSum += margin; piecesSum += items.reduce((s, i) => s + i.pieces, 0); }
    return {
      id: o.id, placedAt: at, buyer: (o.buyer && (o.buyer.fullName || o.buyer.igUsername)) || o.contactName || o.contactIg || null, stage: o.stage ? o.stage.name : null,
      isRefused: !!o.isRefused, hasReturn: isReturnedOrder(o), counted: real, revenue, cogs, markup: revenue - cogs, managerPay: revenue - cogs - margin, margin, items,
    };
  });
  res.json({ ok: true, data: { date, orders: rows, totals: { orders: rows.length, counted: countedN, pieces: piecesSum, markup: markupSum, margin: marginSum, managerPay: markupSum - marginSum } } });
}));

// Прогноз відмов/повернень на день (клітинка «Щоденної аналітики»): date = YYYY-MM-DD (київська доба); refusalPct/returnPct —
// число 0–99, null або '' → знову за замовчуванням (Tenant.forecastRefusalPct/forecastReturnPct, інакше 20 і 3). Не передано — не чіпаємо.
router.put('/analytics/daily-forecast', asyncHandler(async (req, res) => {
  const { date } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new ValidationError('date має бути у форматі YYYY-MM-DD');
  const parsePct = (v, label) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!(n >= 0 && n < 100)) throw new ValidationError(`${label}: від 0 до 99 %`);
    return Math.round(n * 100) / 100;
  };
  const refusalPct = parsePct(req.body.refusalPct, 'Відсоток відмов');
  const returnPct = parsePct(req.body.returnPct, 'Відсоток повернень');
  // Постійні витрати, оплата праці (грн/добу) і курс долара — вручну; діють і на наступні дні, поки не задано нове. null/'' — прибрати своє значення дня.
  const parseNum = (v, label, max) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
    if (!(n >= 0 && n <= max)) throw new ValidationError(`${label}: число від 0 до ${max}`);
    return Math.round(n * 10000) / 10000;
  };
  const fixedCosts = parseNum(req.body.fixedCosts, 'Постійні витрати', 10000000);
  const payrollCosts = parseNum(req.body.payrollCosts, 'Витрати на оплату праці', 10000000);
  const usdRate = parseNum(req.body.usdRate, 'Курс долара', 1000);
  const day = new Date(date + 'T00:00:00.000Z');
  const data = {
    ...(refusalPct !== undefined ? { refusalPct } : {}), ...(returnPct !== undefined ? { returnPct } : {}),
    ...(fixedCosts !== undefined ? { fixedCosts } : {}), ...(payrollCosts !== undefined ? { payrollCosts } : {}), ...(usdRate !== undefined ? { usdRate } : {}),
  };
  const row = await db.dayForecast.upsert({
    where: { tenantId_date: { tenantId: req.tenant.id, date: day } },
    update: data,
    create: { tenantId: req.tenant.id, date: day, ...data },
  });
  res.json({ ok: true, data: { date, refusalPct: row.refusalPct, returnPct: row.returnPct, fixedCosts: row.fixedCosts, payrollCosts: row.payrollCosts, usdRate: row.usdRate } });
}));

// ── Щоденний звіт по одному товару (скріншот "Артикул") ─────────────────
router.get('/analytics/product-daily', asyncHandler(async (req, res) => {
  const { from, to, productId } = req.query;
  if (!productId) throw new (require('@crm/errors').ValidationError)('productId обовʼязковий');
  const tenant = await ensureFreshUsdRate(req.tenant);
  const usdRate = Number(tenant.usdExchangeRate || 0);
  const expenseByProduct = await loadExpenseMap(tenant.id);

  const [ads, orders] = await Promise.all([
    db.ad.findMany({ where: { tenantId: tenant.id, productId: String(productId) } }),
    db.order.findMany({
      where: { tenantId: tenant.id, items: { some: { productId: String(productId) } }, ...placedWhere(from, to, req.query.placedBy), ...ORDER_PLACED_WHERE },
      include: { items: { where: { productId: String(productId) } }, returns: { select: { id: true, type: true, status: true } }, stage: { select: { name: true } } },
    }),
  ]);
  const adIds = ads.map((a) => a.id);

  const [spendRows, leadRows] = await Promise.all([
    db.adSpendDaily.findMany({ where: { adId: { in: adIds }, ...(from || to ? { date: dayRange(from, to) } : {}) } }),
    // Розмови про цей товар (картка воронки з цим товаром) — замість порожньої AdClick.
    db.order.findMany({ where: { tenantId: tenant.id, items: { some: { productId: String(productId) } }, ...periodWhere(from, to), ...LEAD_WHERE }, select: { createdAt: true } }),
  ]);

  const days = new Map();
  function bucket(key) {
    if (!days.has(key)) days.set(key, { date: key, ordersCount: 0, refusedCount: 0, marginGrossTotal: 0, marginNetTotal: 0, adSpend: 0, messages: 0 });
    return days.get(key);
  }
  for (const order of orders) {
    const b = bucket(dayKey(placedAtOf(order)));
    b.ordersCount += 1;
    if (order.isRefused) b.refusedCount += 1;
    let m = 0;
    for (const item of order.items) m += marginPerOrderItem(item, expenseByProduct, order.isRefused, placedAtOf(order));
    b.marginGrossTotal += m; // "Маржа всього" — до врахування відмов/повернень (навмисно гросс)
    // 2026-09-12 (аудит аналітики): "фактична" маржа має виключати і відмову, і повернення —
    // раніше тут перевірялась лише isRefused, повернутий товар усе одно рахувався проданим.
    if (!order.isRefused && !isReturnedOrder(order)) b.marginNetTotal += m;
  }
  // Meta пише суму у $ — конвертуємо в грн одразу тут (та сама логіка, що /analytics/daily).
  for (const spend of spendRows) bucket(dayKey(spend.date)).adSpend += rowToUAH(spend.amount, spend.currency, usdRate);
  for (const lead of leadRows) bucket(dayKey(lead.createdAt)).messages += 1;

  const data = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => {
    const nonRefusedOrders = d.ordersCount - d.refusedCount;
    return {
      date,
      adSpend: d.adSpend,
      messages: d.messages,
      ordersCount: d.ordersCount,
      marginPerOrder: nonRefusedOrders > 0 ? d.marginNetTotal / nonRefusedOrders : null,
      marginTotal: d.marginGrossTotal, // "Маржа всього" — гросс, до відмов
      marginTotalWithRefused: d.marginNetTotal, // "...із відмовами" — фактична
      messagePrice: d.messages > 0 ? d.adSpend / d.messages : null,
      orderPrice: d.ordersCount > 0 ? d.adSpend / d.ordersCount : null,
      // 2026-09-12: множимо на 100, як усюди інде (напр. /analytics/daily conversionToSale) —
      // фронт показує це як "%" без додаткового множення, раніше показувало сиру частку 0..1.
      conversionToOrder: d.messages > 0 ? (d.ordersCount / d.messages) * 100 : null,
      refusalRate: d.ordersCount > 0 ? (d.refusedCount / d.ordersCount) * 100 : null,
      usdExchangeRate: usdRate || null,
      roi: d.adSpend > 0 ? d.marginNetTotal / d.adSpend : null,
      profit: d.marginNetTotal - d.adSpend,
    };
  });

  res.json({ ok: true, data });
}));

function summarize(values) {
  if (!values.length) return { count: 0, avgMinutes: null, medianMinutes: null };
  const sorted = [...values].sort((a, b) => a - b);
  const avg = values.reduce((s, v) => s + v, 0) / values.length;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { count: values.length, avgMinutes: avg, medianMinutes: median };
}

function groupSummarize(rows) {
  const byKey = new Map();
  for (const r of rows) {
    const arr = byKey.get(r.key) || [];
    arr.push(r.minutes);
    byKey.set(r.key, arr);
  }
  return [...byKey.entries()].map(([key, values]) => ({ key, ...summarize(values) })).sort((a, b) => (a.avgMinutes ?? 0) - (b.avgMinutes ?? 0));
}

module.exports = router;

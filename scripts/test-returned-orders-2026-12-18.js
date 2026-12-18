'use strict';
// Клас «повернення в статистиці» (Edits Олексія про ЗП, 06.11 d442aca5; уточнення 18.12): замовлення «повернуте» ЛИШЕ поки картка
// у стадії «Повернення». Записи Return (бажання бота, підтверджені, обміни) самі продаж не скасовують — інакше «перенесла назад» не працює.
// Запуск: node scripts/test-returned-orders-2026-12-18.js
const assert = require('node:assert');
const { isReturnedOrder, REAL_SALE_ORDER_WHERE, RETURNED_STAGE } = require('../apps/api/src/lib/margin');
const { deliveryStatus } = require('../apps/api/src/lib/deliveryStatus');

let ok = 0; const t = (n, f) => { try { f(); ok++; console.log('✓', n); } catch (e) { console.log('✗', n, '\n  ', e.message); process.exitCode = 1; } };
const R = (type, status) => ({ id: 'r', type, status });
const S = (name) => ({ name });

t('картка у стадії «Повернення» — повернуте', () => assert.strictEqual(isReturnedOrder({ stage: S('Повернення') }), true));
t('перенесли з «Повернення» в іншу стадію — знову продаж, навіть якщо є підтверджений Return', () => assert.strictEqual(isReturnedOrder({ returns: [R('return', 'confirmed')], stage: S('Відправлено') }), false));
t('заявка бота (return, new) без стадії — НЕ повернуте', () => assert.strictEqual(isReturnedOrder({ returns: [R('return', 'new')], stage: S('Відправлено') }), false));
t('обмін (будь-який статус) і стадія «Обмін» продаж не скасовують', () => {
    assert.strictEqual(isReturnedOrder({ returns: [R('exchange', 'confirmed')], stage: S('Обмін') }), false);
    assert.strictEqual(isReturnedOrder({ returns: [R('exchange', 'new')], stage: S('Клієнт забрав на пошті') }), false);
});
t('стара об’єднана стадія «Повернення/обмін» — не повернення (там були й обміни)', () => assert.strictEqual(isReturnedOrder({ stage: S('Повернення/обмін') }), false));
t('без стадії / порожній обʼєкт / null — звичайний продаж', () => { assert.strictEqual(isReturnedOrder({}), false); assert.strictEqual(isReturnedOrder(null), false); });

t('Prisma-фільтр продажу: Return-записи НЕ впливають, стадія «Повернення» виключена, countsAsOrder збережено', () => {
    assert.strictEqual(REAL_SALE_ORDER_WHERE.returns, undefined);
    const n = REAL_SALE_ORDER_WHERE.NOT; assert.ok(Array.isArray(n));
    assert.ok(n.some((x) => x.stage && x.stage.countsAsOrder === false));
    assert.ok(n.some((x) => x.stage && x.stage.name === RETURNED_STAGE && RETURNED_STAGE === 'Повернення'));
    assert.strictEqual(REAL_SALE_ORDER_WHERE.isRefused, false);
});

t('бейдж посилки «Повернення» — лише за стадією «Повернення»', () => {
    assert.strictEqual(deliveryStatus({ stage: S('Повернення') }), 'returned');
    assert.notStrictEqual(deliveryStatus({ returns: [R('return', 'confirmed')], stage: S('Відправлено'), ttn: ['1'], ttnStatus: 'Відправлення в дорозі' }), 'returned');
});

// Масове видалення: лише журнал Return, ніколи не картки.
const fs = require('fs'); const src = fs.readFileSync(require('path').join(__dirname, '../apps/api/src/routes/returns.js'), 'utf8');
t('bulk-delete: є ids/exchanges/unconfirmed і не чіпає замовлення', () => {
    assert.ok(/router\.post\('\/returns\/bulk-delete'/.test(src));
    const body = src.slice(src.indexOf("'/returns/bulk-delete'"), src.indexOf("router.delete('/returns/:id'"));
    assert.ok(/scope === 'exchanges'/.test(body) && /scope === 'unconfirmed'/.test(body) && /db\.return\.deleteMany/.test(body));
    assert.ok(!/db\.order\./.test(body), 'видалення Return не має чіпати замовлення');
});

console.log(ok + ' тестів пройшло'); process.exit(process.exitCode || 0);

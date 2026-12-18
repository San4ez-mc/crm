'use strict';
// Клас «повернення в статистиці» (Edits Олексія про ЗП, 06.11 d442aca5): повернуте = ПІДТВЕРДЖЕНЕ повернення коштів або стадія «Повернення».
// Заявка бота (status=new) і обмін продаж не скасовують. Запуск: node scripts/test-returned-orders-2026-12-18.js
const assert = require('node:assert');
const { isReturnedOrder, REAL_SALE_ORDER_WHERE, CONFIRMED_RETURN_WHERE } = require('../apps/api/src/lib/margin');
const { deliveryStatus } = require('../apps/api/src/lib/deliveryStatus');

let ok = 0; const t = (n, f) => { try { f(); ok++; console.log('✓', n); } catch (e) { console.log('✗', n, '\n  ', e.message); process.exitCode = 1; } };
const R = (type, status) => ({ id: 'r', type, status });

t('заявка бота (return, new) — НЕ повернуте', () => assert.strictEqual(isReturnedOrder({ returns: [R('return', 'new')], stage: { name: 'Відправлено' } }), false));
t('підтверджене повернення — повернуте', () => assert.strictEqual(isReturnedOrder({ returns: [R('return', 'confirmed')] }), true));
t('завершене повернення — повернуте', () => assert.strictEqual(isReturnedOrder({ returns: [R('return', 'completed')] }), true));
t('підтверджений ОБМІН — продаж лишається (гроші не повертали)', () => assert.strictEqual(isReturnedOrder({ returns: [R('exchange', 'confirmed')], stage: { name: 'Обмін' } }), false));
t('менеджер переніс картку у стадію «Повернення» вручну — повернуте', () => assert.strictEqual(isReturnedOrder({ returns: [], stage: { name: 'Повернення' } }), true));
t('стадія «Обмін» сама по собі — не повернення', () => assert.strictEqual(isReturnedOrder({ returns: [], stage: { name: 'Обмін' } }), false));
t('без повернень і без стадії — звичайний продаж', () => assert.strictEqual(isReturnedOrder({ returns: [] }), false));
t('частковий випадок: є і заявка, і підтверджений обмін — не повернуте', () => assert.strictEqual(isReturnedOrder({ returns: [R('return', 'new'), R('exchange', 'confirmed')] }), false));

t('Prisma-фільтр продажу: лише підтверджені повернення виключають', () => {
    assert.deepStrictEqual(REAL_SALE_ORDER_WHERE.returns, { none: CONFIRMED_RETURN_WHERE });
    assert.deepStrictEqual(CONFIRMED_RETURN_WHERE, { type: 'return', status: { in: ['confirmed', 'completed'] } });
});
t('Prisma-фільтр продажу: стадія «Повернення» виключена, «countsAsOrder» збережено', () => {
    const n = REAL_SALE_ORDER_WHERE.NOT; assert.ok(Array.isArray(n));
    assert.ok(n.some((x) => x.stage && x.stage.countsAsOrder === false));
    assert.ok(n.some((x) => x.stage && x.stage.name === 'Повернення'));
    assert.strictEqual(REAL_SALE_ORDER_WHERE.isRefused, false);
});

t('бейдж посилки: заявка (new) не робить «Повернення»', () => assert.notStrictEqual(deliveryStatus({ returns: [R('return', 'new')], ttn: ['1'], ttnStatus: 'Відправлення прямує' }), 'returned'));
t('бейдж посилки: підтверджене — «Повернення»', () => assert.strictEqual(deliveryStatus({ returns: [R('return', 'confirmed')] }), 'returned'));

console.log(ok + ' тестів пройшло'); process.exit(process.exitCode || 0);

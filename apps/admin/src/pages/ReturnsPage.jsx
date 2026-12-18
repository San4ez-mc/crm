// §9.11 Повернення/обміни — список + форма.
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { PageHeader, Button, Select, Field, Textarea, Card, EmptyState, ErrorBanner, Badge, formatDate } from '../components/common/Common';
import Modal from '../components/common/Modal';

const STATUS_COLOR = { new: 'amber', confirmed: 'teal', completed: 'green' };
// «Очікує підтвердження» — бот лише записав бажання клієнта: у звітах і на дошці воно нічого не змінює, доки менеджер не підтвердить.
const STATUS_LABEL = { new: 'очікує підтвердження', confirmed: 'підтверджено', completed: 'завершено' };
const TYPE_LABEL = { return: 'повернення', exchange: 'обмін' };

export default function ReturnsPage() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);

  async function load() {
    setError('');
    try { setItems((await api.listReturns()).data); } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); }, []);

  async function updateStatus(id, status) {
    try { await api.updateReturn(id, { status }); load(); } catch (e) { alert(e.message); }
  }

  // Масове видалення записів (18.12, Олексій: прибрати всі обміни і помилково подані ботом повернення перед розрахунком ЗП).
  // Видаляється лише журнал; стадію картки не чіпаємо — «повернене» в звітах = картка у стадії «Повернення».
  const [picked, setPicked] = useState([]);
  const exchanges = (items || []).filter((r) => r.type === 'exchange');
  const unconfirmed = (items || []).filter((r) => r.status === 'new');
  async function bulkDelete(body, count, what) {
    if (!count) return;
    if (!window.confirm(`Видалити ${count} ${what}?\n\nВидаляються лише записи в цьому списку. Картки замовлень і їхні стадії НЕ змінюються (щоб замовлення перестало вважатись поверненим — перенесіть картку зі стадії «Повернення»). Скасувати не можна.`)) return;
    try { const r = await api.bulkDeleteReturns(body); setPicked([]); await load(); alert(`Видалено: ${r.data.deleted}`); } catch (e) { alert(e.message); }
  }
  const allPicked = items && items.length > 0 && picked.length === items.length;

  return (
    <div>
      <PageHeader title="Повернення/обміни" action={<Button onClick={() => setCreating(true)}>+ Повернення</Button>} />
      <ErrorBanner message={error} />
      {items && items.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <Button variant="danger" disabled={!picked.length} onClick={() => bulkDelete({ ids: picked }, picked.length, 'вибраних записів')}>Видалити вибрані ({picked.length})</Button>
          <Button variant="danger" disabled={!exchanges.length} onClick={() => bulkDelete({ scope: 'exchanges' }, exchanges.length, 'записів-обмінів')}>Видалити всі обміни ({exchanges.length})</Button>
          <Button variant="danger" disabled={!unconfirmed.length} onClick={() => bulkDelete({ scope: 'unconfirmed' }, unconfirmed.length, 'непідтверджених записів (подані ботом, ще не підтверджені менеджером)')}>Видалити всі непідтверджені ({unconfirmed.length})</Button>
        </div>
      )}
      {items === null ? null : items.length === 0 ? (
        <EmptyState title="Повернень ще немає" action={<Button onClick={() => setCreating(true)}>+ Повернення</Button>} />
      ) : (
        <Card>
          <table className="w-full text-sm">
            <thead className="border-b border-slate-800 text-left text-xs uppercase text-slate-500">
              <tr><th className="px-3 py-3"><input type="checkbox" checked={!!allPicked} onChange={(e) => setPicked(e.target.checked ? items.map((x) => x.id) : [])} /></th><th className="px-4 py-3">Дата</th><th className="px-4 py-3">Замовлення</th><th className="px-4 py-3">Покупець</th><th className="px-4 py-3">Тип</th><th className="px-4 py-3">Причина</th><th className="px-4 py-3">ТТН повернення</th><th className="px-4 py-3">Стадія картки</th><th className="px-4 py-3">Статус</th></tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} className="border-b border-slate-800/60 last:border-0 hover:bg-slate-800/30">
                  <td className="px-3 py-3"><input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} /></td>
                  <td className="px-4 py-3 text-slate-400">{formatDate(r.createdAt)}</td>
                  <td className="px-4 py-3"><a className="text-brand-light hover:underline" href={`/orders?open=${r.orderId}`}>#{r.orderId.slice(0, 8)}</a></td>
                  {/* Обмін по розмові без оформленого замовлення (оформлював менеджер у чаті) — покупця нема, показуємо Instagram-контакт картки. */}
                  <td className="px-4 py-3 text-slate-400">{r.order?.buyer?.fullName || r.order?.buyer?.phone || (r.order?.contactIg ? '@' + r.order.contactIg : '') || r.order?.contactName || '—'}{r.order?.funnelSessionId && <a className="ml-1.5 text-xs text-brand-light hover:underline" href={`https://flows.fineko.space/sessions/${r.order.funnelSessionId}`} target="_blank" rel="noreferrer">розмова ↗</a>}</td>
                  <td className="px-4 py-3">{TYPE_LABEL[r.type]}{r.source === 'bot' && <span className="ml-1.5"><Badge color="teal">бот</Badge></span>}</td>
                  <td className="px-4 py-3 text-slate-400">
                    {r.reason || '—'}
                    {r.exchangeFor && <div className="text-xs text-slate-300">Обмін на: {r.exchangeFor}</div>}
                    {r.details && (
                      <div className="mt-1 space-y-0.5 text-xs text-slate-300">
                        <div className="text-emerald-400">✓ Клієнт підтвердив заявку{r.details.confirmedAt ? ' · ' + formatDate(r.details.confirmedAt) : ''}</div>
                        {r.details.itemLine && <div>{r.details.itemLine}{r.details.oldSize ? ' · було ' + r.details.oldSize : ''}{r.details.newSize ? ' → ' + r.details.newSize : ''}</div>}
                        {r.details.receivedTtn && <div>Забрали по ТТН: {r.details.receivedTtn}</div>}
                        {r.details.refundCard && <div>Картка для повернення коштів: {r.details.refundCard}</div>}
                        {r.details.delivery && <div>Отримувач обміну: {[r.details.delivery.name, r.details.delivery.phone, r.details.delivery.place].filter(Boolean).join(' · ')}</div>}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 tabular-nums text-slate-400">{r.ttn || '—'}</td>
                  <td className="px-4 py-3 text-slate-400">{r.order?.stage?.name || '—'}</td>
                  <td className="px-4 py-3">
                    <Select value={r.status} onChange={(e) => updateStatus(r.id, e.target.value)} className="!w-auto py-1">
                      {Object.keys(STATUS_LABEL).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Modal isOpen={creating} title="Нове повернення" onClose={() => setCreating(false)}>
        <ReturnForm onCancel={() => setCreating(false)} onSave={async (data) => { await api.createReturn(data); setCreating(false); load(); }} />
      </Modal>
    </div>
  );
}

export function ReturnForm({ orderId: initialOrderId, onSave, onCancel }) {
  const [orderId, setOrderId] = useState(initialOrderId || '');
  const [type, setType] = useState('return');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    setError('');
    try {
      if (!orderId.trim()) throw new Error('orderId обовʼязковий');
      await onSave({ orderId: orderId.trim(), type, reason, status: 'confirmed' }); // створює менеджер вручну — це вже підтверджене повернення
    } catch (e) { setError(e.message); }
  }

  return (
    <form onSubmit={submit}>
      <ErrorBanner message={error} />
      {!initialOrderId && <Field label="ID замовлення"><input className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm" value={orderId} onChange={(e) => setOrderId(e.target.value)} /></Field>}
      <Field label="Тип">
        <Select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="return">Повернення</option>
          <option value="exchange">Обмін</option>
        </Select>
      </Field>
      <Field label="Причина"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Скасувати</Button>
        <Button type="submit">Зберегти</Button>
      </div>
    </form>
  );
}

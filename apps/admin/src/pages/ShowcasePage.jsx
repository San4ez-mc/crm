// «Популярні товари» (2026-12-14): які товари і в якому порядку сайт магазину показує в блоці популярних. Кожна зміна зберігається одразу.
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { PageHeader, Card, EmptyState, ErrorBanner, IconButton, Badge, money } from '../components/common/Common';
import ProductPicker from '../components/orders/ProductPicker';

export default function ShowcasePage() {
  const [items, setItems] = useState(null);
  const [meta, setMeta] = useState(null);
  const [products, setProducts] = useState([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([api.getShowcase(), api.listProducts({ take: 500 })])
      .then(([showcase, list]) => { setItems(showcase.data); setMeta(showcase.meta); setProducts(list.data); })
      .catch((e) => setError(e.message));
  }, []);

  async function save(ids) {
    setSaving(true); setError('');
    try {
      const res = await api.saveShowcase(ids);
      setItems(res.data); setMeta(res.meta);
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  }

  const ids = (items || []).map((x) => x.productId);
  const move = (i, step) => { const next = [...ids]; [next[i], next[i + step]] = [next[i + step], next[i]]; save(next); };
  const full = meta && ids.length >= meta.max;
  const overridden = (meta?.receivers || []).filter((r) => r.hasOwnList);

  return (
    <div className="max-w-3xl">
      <PageHeader title="Популярні товари" />
      <ErrorBanner message={error} />
      <p className="mb-4 text-sm text-slate-400">
        Ці товари сайт магазину показує в блоці популярних, у такому ж порядку. Якщо список порожній, сайт сам вирішує, що показати.
        Зміни з'являються на сайті за кілька хвилин.
      </p>
      {meta?.source && <p className="mb-4 text-xs text-amber-300">Якщо тут порожньо, сайт цього магазину бере список із магазину «{meta.source}».</p>}
      {overridden.length > 0 && <p className="mb-4 text-xs text-amber-300">Увага: у магазині «{overridden.map((r) => r.name).join('», «')}» є власний список, тож його сайт показує саме той.</p>}

      {items !== null && (
        <>
          <div className="mb-4">
            {full
              ? <p className="text-xs text-slate-500">У списку вже {meta.max} товарів — це максимум.</p>
              : <ProductPicker products={products.filter((p) => !ids.includes(p.id))} value="" onChange={(id) => save([...ids, id])} placeholder="+ Додати товар" />}
          </div>
          {items.length === 0 ? (
            <EmptyState title="Список порожній" hint="Додайте товари — сайт покаже їх у блоці популярних." />
          ) : (
            <Card className={saving ? 'pointer-events-none opacity-60' : ''}>
              <ul>
                {items.map((x, i) => (
                  <li key={x.productId} className="flex items-center gap-3 border-b border-slate-800/60 px-4 py-2.5 last:border-0">
                    <span className="w-5 shrink-0 text-right text-sm text-slate-500">{i + 1}</span>
                    {x.thumbnail ? <img src={x.thumbnail} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" /> : <div className="h-12 w-12 shrink-0 rounded-md bg-slate-800" />}
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-sm text-slate-100">{x.name}</div>
                      <div className="text-xs text-slate-500">{x.sku} · {money(x.price)}</div>
                      {x.outOfStock && <Badge color="amber">немає в наявності — на сайті не показується</Badge>}
                    </div>
                    <IconButton onClick={() => move(i, -1)} disabled={i === 0} title="Вище" aria-label="Вище" className="disabled:opacity-30">↑</IconButton>
                    <IconButton onClick={() => move(i, 1)} disabled={i === items.length - 1} title="Нижче" aria-label="Нижче" className="disabled:opacity-30">↓</IconButton>
                    <IconButton onClick={() => save(ids.filter((id) => id !== x.productId))} title="Прибрати зі списку" aria-label="Прибрати зі списку">✕</IconButton>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

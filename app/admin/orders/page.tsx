"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Printer, RefreshCw, Save, Search } from "lucide-react";
import OrderActions from "@/components/admin/OrderActions";
import { api, Badge, Drawer, Empty, ErrorBox, fmtDateTime, Lightbox, money, ORDER_TONE, PageHead, Spinner, Thumb, toast, useApi } from "@/components/admin/kit";
import type { AccountInfo, AdminOrder, DeliveryAddress, LedgerEntry } from "@/lib/admin-types";
import { LEDGER_TX_LABEL, ORDER_STATUS_LABEL, ORDER_STATUSES, PAY_METHOD, PAY_METHOD_LABEL, ROLE_LABEL, COMMISSION_STATUS_LABEL, type CommissionStatus, type OrderStatus } from "@/lib/status";

type Detail = {
  order: AdminOrder;
  customer: (AccountInfo & { debt_limit: number | null; debt_balance: number | null }) | null;
  ledger: LedgerEntry[];
  commission: { id: string; commission_amount: number; status: CommissionStatus } | null;
};

function orderInvoiceMoney(value: number, order: AdminOrder): string {
  const rate = Number(order.invoice_exchange_rate);
  if (order.invoice_currency === "SYP" && Number.isFinite(rate) && rate > 0) {
    return `${Math.round(value * rate).toLocaleString("en-US")} ل.س`;
  }
  return money(value);
}
function orderInvoiceTotal(order: AdminOrder): string {
  if (order.invoice_currency === "SYP" && order.invoice_total_syp != null) {
    return `${Math.round(Number(order.invoice_total_syp)).toLocaleString("en-US")} ل.س`;
  }
  return money(order.total_amount);
}

const STEPS: OrderStatus[] = ["pending", "approved", "shipped", "delivered"];

function Timeline({ status }: { status: OrderStatus }) {
  if (status === "cancelled") return <Badge tone="err">ملغي</Badge>;
  const at = STEPS.indexOf(status);
  return (
    <ol className="flex items-center gap-1 text-xs" aria-label="مراحل الطلب">
      {STEPS.map((s, i) => (
        <li key={s} className="flex flex-1 flex-col items-center gap-1">
          <span className={`h-1.5 w-full rounded-full ${i <= at ? "bg-[#0A84FF]" : "bg-white/15"}`} />
          <span className={i <= at ? "font-semibold text-white" : "text-white/45"}>{ORDER_STATUS_LABEL[s]}</span>
        </li>
      ))}
    </ol>
  );
}

function addressLines(a: DeliveryAddress | null | undefined): string[] {
  if (!a) return [];
  return [a.label, [a.governorate, a.area].filter(Boolean).join(" - "), a.street, a.details, a.phone && `هاتف: ${a.phone}`].filter((x): x is string => !!x);
}

/** Delivery address chosen by the customer + the tracking number the admin gives them. */
function DeliveryBox({ order, onSaved }: { order: AdminOrder; onSaved: () => void }) {
  const [tracking, setTracking] = useState(order.tracking_number ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTracking(order.tracking_number ?? ""), [order.id, order.tracking_number]);
  const lines = addressLines(order.delivery_address);
  const canTrack = order.status !== "cancelled" && order.status !== "pending";

  async function save() {
    setBusy(true);
    const r = await api(`/api/admin/orders/${order.id}/tracking`, { method: "POST", body: { tracking } });
    setBusy(false);
    if (!r.ok) return toast(r.error, "err");
    toast(tracking.trim() ? "تم حفظ رقم التتبع" : "تم مسح رقم التتبع");
    onSaved();
  }

  if (!lines.length && !canTrack) return null;
  return (
    <section className="space-y-2 text-sm">
      <h4 className="font-semibold text-white">التسليم</h4>
      {lines.length > 0 ? <div className="text-white/80">{lines.map((l, i) => <p key={i}>{l}</p>)}</div> : <p className="text-white/45">لم يحدّد العميل عنواناً.</p>}
      {canTrack && (
        <div className="flex items-center gap-2">
          <input className="inp !py-1.5" dir="ltr" maxLength={60} placeholder="رقم التتبع (يظهر للعميل)" value={tracking} onChange={(e) => setTracking(e.target.value)} />
          <button type="button" className="btn !py-1.5" disabled={busy || tracking.trim() === (order.tracking_number ?? "")} onClick={save}><Save size={14} />حفظ</button>
        </div>
      )}
    </section>
  );
}

function OrderDrawer({ id, onClose, onChanged, isWorker }: { id: string | null; onClose: () => void; onChanged: () => void; isWorker: boolean }) {
  const { data, error, loading, reload } = useApi<Detail>(id ? `/api/admin/orders/${id}` : null);
  const [zoom, setZoom] = useState<string | null>(null);
  const d = id && data?.order.id === id ? data : null; // ignore a previously opened order while the new one loads
  const o = d?.order;
  const done = () => { reload(); onChanged(); };

  return (
    <Drawer open={!!id} onClose={onClose} title={o ? `طلب #${o.order_number ?? ""}` : "تفاصيل الطلب"}>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !o && <Spinner />}
      {o && d && (
        <div className="space-y-5">
          <Timeline status={o.status} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <Badge tone={ORDER_TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</Badge>
              <Badge tone="mute">{PAY_METHOD_LABEL[o.pay_method]}</Badge>
            </div>
            <b className="text-xl text-gold">{orderInvoiceTotal(o)}</b>
          </div>
          {o.status === "cancelled" && o.status_note && <p className="rounded-xl bg-[#FF453A]/10 p-3 text-sm text-[#FF8A80]">سبب الإلغاء: {o.status_note}</p>}

          <section className="space-y-1 text-sm">
            <h4 className="font-semibold text-white">العميل</h4>
            <p className="text-white">{o.customer_name} <small className="text-white/55">({ROLE_LABEL[o.user_role]})</small></p>
            <p className="text-white/80" dir="ltr" style={{ textAlign: "right" }}>{o.customer_phone}</p>
            {d.customer && <p className="text-white/65">{[d.customer.city, d.customer.license && `ترخيص ${d.customer.license}`].filter(Boolean).join(" · ") || "—"}</p>}
            {!isWorker && d.customer?.role === "workshop" && <p className="text-white/65">الدين الحالي {money(d.customer.debt_balance)} من سقف {money(d.customer.debt_limit)}</p>}
            <p className="text-xs text-white/45">أُنشئ: {fmtDateTime(o.created_at)}</p>
          </section>

          <section>
            <h4 className="mb-2 text-sm font-semibold text-white">القطع</h4>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-white/10 text-xs text-white/45"><th className="py-1.5 text-start font-normal">القطعة</th><th className="font-normal">الكمية</th><th className="text-end font-normal">المجموع</th></tr></thead>
                <tbody>
                  {(o.items ?? []).map((it, i) => (
                    <tr key={i} className="border-b border-white/[0.07] last:border-0">
                      <td className="py-1.5 text-white">{it.name}<small className="block text-white/45">{[it.brand, it.oem_number].filter(Boolean).join(" · ")}</small></td>
                      <td className="text-center text-white/80">{it.qty} × {orderInvoiceMoney(it.unit_price, o)}</td>
                      <td className="text-end text-white">{orderInvoiceMoney(it.line_total, o)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <DeliveryBox order={o} onSaved={done} />

          {o.receipt_signed_url !== undefined && o.pay_method === PAY_METHOD.sham && (
            <section className="space-y-2">
              <h4 className="text-sm font-semibold text-white">إيصال شام كاش</h4>
              {(o.sham_transaction_number || o.sham_sender_name) && (
                <div className="space-y-1 rounded-xl border border-white/10 bg-white/[0.03] p-2.5 text-sm">
                  {o.sham_transaction_number && (
                    <p className="text-white/80">رقم العملية: <b className="text-white" dir="ltr">{o.sham_transaction_number}</b></p>
                  )}
                  {o.sham_sender_name && (
                    <p className="text-white/80">اسم المرسل: <b className="text-white">{o.sham_sender_name}</b></p>
                  )}
                </div>
              )}
              <Thumb src={o.receipt_signed_url} alt="إيصال" onOpen={setZoom} className="h-40 w-32" />
            </section>
          )}

          {d.ledger.length > 0 && (
            <section>
              <h4 className="mb-2 text-sm font-semibold text-white">قيود دفتر الدين</h4>
              <ul className="space-y-1 text-sm">
                {d.ledger.map((l) => (
                  <li key={l.id} className="flex justify-between gap-2 text-white/80"><span>{LEDGER_TX_LABEL[l.tx_type]} · {l.note ?? ""}</span><b className="text-white">{money(l.amount)}</b></li>
                ))}
              </ul>
            </section>
          )}
          {d.commission && <p className="text-sm text-white/80">عمولة المسوّق: <b className="text-white">{money(d.commission.commission_amount)}</b> <Badge tone="mute">{COMMISSION_STATUS_LABEL[d.commission.status]}</Badge></p>}

          <div className="space-y-3 border-t border-white/10 pt-4">
            <OrderActions order={o} onDone={done} allowCancel={!isWorker} />
            <Link href={`/admin/orders/${o.id}/print`} target="_blank" className="btn2 w-full"><Printer size={16} />طباعة الفاتورة / قائمة التجهيز</Link>
          </div>
        </div>
      )}
      <Lightbox src={zoom} onClose={() => setZoom(null)} />
    </Drawer>
  );
}

function OrdersInner() {
  const sp = useSearchParams();
  const initial = sp.get("status");
  const [status, setStatus] = useState<string>(initial && (ORDER_STATUSES as string[]).includes(initial) ? initial : "");
  const [pay, setPay] = useState("");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [isWorker, setIsWorker] = useState(true);
  useEffect(() => {
    fetch("/api/auth", { cache: "no-store" }).then((r) => r.json()).then((d) => setIsWorker(d?.user?.role === "worker")).catch(() => setIsWorker(false));
  }, []);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);

  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (pay) params.set("pay", pay);
  if (dq) params.set("q", dq);
  const { data, error, loading, reload } = useApi<{ orders: AdminOrder[] }>(`/api/admin/orders?${params}`);
  const list = data?.orders ?? [];

  return (
    <>
      <PageHead title="إدارة الطلبات" sub="فلترة، تفاصيل، وتحديث الحالة بنقرة واحدة">
        <button type="button" className="btn2" onClick={reload}><RefreshCw size={15} />تحديث</button>
      </PageHead>

      <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative sm:col-span-2">
          <Search size={16} className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-white/45" />
          <input className="inp pe-9" placeholder="رقم الطلب أو اسم العميل أو الهاتف" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="inp" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="الحالة">
          <option value="">كل الحالات</option>
          {ORDER_STATUSES.map((s) => <option key={s} value={s}>{ORDER_STATUS_LABEL[s]}</option>)}
        </select>
        <select className="inp" value={pay} onChange={(e) => setPay(e.target.value)} aria-label="طريقة الدفع">
          <option value="">كل طرق الدفع</option>
          {Object.values(PAY_METHOD).map((m) => <option key={m} value={m}>{PAY_METHOD_LABEL[m]}</option>)}
        </select>
      </div>

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && !list.length && <Empty>لا توجد طلبات مطابقة.</Empty>}

      {list.length > 0 && (
        <div className="grid gap-3">
          {list.map((o) => (
            <article
              key={o.id}
              className="card cursor-pointer !p-4 transition hover:border-[#0A84FF]/40 sm:!p-5"
              onClick={() => setOpen(o.id)}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="text-base font-bold text-white">طلب #{o.order_number ?? "—"}</span>
                    <Badge tone={ORDER_TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</Badge>
                  </div>
                  <p className="font-semibold text-white">{o.customer_name}</p>
                  <p className="mt-0.5 text-sm text-white/55" dir="ltr" style={{ textAlign: "right" }}>{o.customer_phone}</p>
                </div>
                <div className="text-start sm:text-end">
                  <b className="text-xl font-bold text-gold">{orderInvoiceTotal(o)}</b>
                  <p className="mt-1 text-xs text-white/50">{fmtDateTime(o.created_at)}</p>
                </div>
              </div>

              <div className="my-4 grid grid-cols-2 gap-2 rounded-2xl border border-white/[0.08] bg-black/[0.12] p-3 text-sm sm:grid-cols-3">
                <div>
                  <p className="text-xs text-white/45">طريقة الدفع</p>
                  <p className="mt-1 font-medium text-white/85">{PAY_METHOD_LABEL[o.pay_method]}</p>
                </div>
                <div>
                  <p className="text-xs text-white/45">حالة الطلب</p>
                  <p className="mt-1 font-medium text-white/85">{ORDER_STATUS_LABEL[o.status]}</p>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <p className="text-xs text-white/45">رقم الطلب</p>
                  <p className="mt-1 font-medium text-white/85">#{o.order_number ?? "—"}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="btn2 !px-4 !py-2" onClick={() => setOpen(o.id)}>عرض التفاصيل</button>
                <OrderActions order={o} onDone={reload} allowCancel={!isWorker} />
              </div>
            </article>
          ))}
        </div>
      )}
      <OrderDrawer id={open} onClose={() => setOpen(null)} onChanged={reload} isWorker={isWorker} />
    </>
  );
}

export default function OrdersPage() {
  return <Suspense fallback={<Spinner />}><OrdersInner /></Suspense>;
}

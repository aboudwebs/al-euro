"use client";

import { useState } from "react";
import { MessageSquareText, RefreshCw, Send } from "lucide-react";
import { api, Badge, Empty, ErrorBox, fmtDateTime, PageHead, Spinner, toast, useApi } from "@/components/admin/kit";

type Ticket = {
  id: string;
  user_id: string;
  category: string;
  subject: string;
  message: string;
  status: "open" | "in_progress" | "answered" | "closed";
  admin_reply: string | null;
  created_at: string;
  updated_at: string;
};

const CATEGORY: Record<string, string> = {
  orders: "الطلبات",
  account: "الحساب وتسجيل الدخول",
  payment: "الدفع والفواتير",
  workshop: "الورشات والدليل",
  technical: "مشكلة تقنية",
  other: "موضوع آخر",
};

const STATUS: Record<Ticket["status"], string> = {
  open: "مفتوح",
  in_progress: "قيد المعالجة",
  answered: "تم الرد",
  closed: "مغلق",
};

export default function SupportTicketsPage() {
  const { data, error, loading, reload } = useApi<{ tickets: Ticket[] }>("/api/admin/support/tickets");
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, Ticket["status"]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const tickets = data?.tickets ?? [];

  async function save(ticket: Ticket) {
    const reply = replies[ticket.id] ?? ticket.admin_reply ?? "";
    const status = statuses[ticket.id] ?? ticket.status;
    if (status === "answered" && !reply.trim()) {
      toast("أضف الرد قبل تحويل الطلب إلى تم الرد", "err");
      return;
    }
    setBusy(ticket.id);
    const result = await api<{ ticket: Ticket }>("/api/admin/support/tickets", {
      method: "PUT",
      body: { id: ticket.id, status, adminReply: reply },
    });
    setBusy(null);
    if (!result.ok) {
      toast(result.error, "err");
      return;
    }
    toast("تم تحديث طلب الدعم");
    reload();
  }

  return (
    <>
      <PageHead title="طلبات الدعم الفني" sub="مراجعة طلبات المستخدمين والرد عليها ومتابعة حالتها">
        <button type="button" className="btn2" onClick={reload}><RefreshCw size={15} />تحديث</button>
      </PageHead>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && tickets.length === 0 && <Empty>لا توجد طلبات دعم حالياً.</Empty>}
      <div className="grid gap-3">
        {tickets.map((ticket) => {
          const status = statuses[ticket.id] ?? ticket.status;
          return (
            <article key={ticket.id} className="card space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="font-semibold text-white">{ticket.subject}</h2>
                  <p className="mt-1 text-xs text-white/50">{CATEGORY[ticket.category] ?? "موضوع آخر"} · {fmtDateTime(ticket.created_at)}</p>
                  <p className="mt-1 break-all text-[11px] text-white/35" dir="ltr">{ticket.user_id}</p>
                </div>
                <Badge tone={ticket.status === "answered" ? "ok" : ticket.status === "closed" ? "mute" : ticket.status === "open" ? "warn" : "info"}>{STATUS[ticket.status]}</Badge>
              </div>
              <p className="whitespace-pre-wrap rounded-xl bg-black/25 p-3 text-sm leading-7 text-white/80">{ticket.message}</p>
              {ticket.admin_reply && <div className="rounded-xl border border-[#30D158]/20 bg-[#30D158]/5 p-3 text-sm text-white/75"><b className="mb-1 block text-[#30D158]">الرد الحالي</b>{ticket.admin_reply}</div>}
              <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
                <label className="space-y-1 text-xs text-white/55">حالة الطلب
                  <select className="inp" value={status} onChange={(e) => setStatuses((old) => ({ ...old, [ticket.id]: e.target.value as Ticket["status"] }))}>
                    {Object.entries(STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs text-white/55">رد الإدارة
                  <textarea className="inp min-h-20" maxLength={3000} value={replies[ticket.id] ?? ticket.admin_reply ?? ""} onChange={(e) => setReplies((old) => ({ ...old, [ticket.id]: e.target.value }))} placeholder="اكتب الرد الذي سيظهر للمستخدم..." />
                </label>
              </div>
              <div className="flex justify-end">
                <button type="button" className="btn" disabled={busy === ticket.id} onClick={() => save(ticket)}>
                  {busy === ticket.id ? <RefreshCw size={15} className="animate-spin" /> : <Send size={15} />}
                  حفظ الرد والحالة
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {tickets.length > 0 && <p className="mt-4 flex items-center gap-2 text-xs text-white/40"><MessageSquareText size={14} /> يعرض آخر {tickets.length} طلب دعم.</p>}
    </>
  );
}

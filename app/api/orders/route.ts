import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { requireUser } from "@/lib/account-api";
import { PAY_METHOD } from "@/lib/status";
import { removeImage, storeImage } from "@/lib/uploads";
import { getStableInvoiceRate } from "@/lib/syr-rates";
import { attachReceipt, claimReceipt, releaseReceipt } from "@/lib/receipt-fingerprint";
import { BodyTooLargeError, readFormDataLimited } from "@/lib/http";

export const dynamic = "force-dynamic";

const MAX_ITEM_QUANTITY = 100;
const MAX_DISTINCT_ITEMS = 50;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RECEIPT_BUCKET = "receipts";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = UUID_RE;
const LIST_FIELDS = "id, order_number, customer_order_number, total_amount, cashback_used, amount_due, pay_method, status, status_note, created_at, items, refund_status, refund_note, refunded_at, invoice_currency, invoice_exchange_rate, invoice_total_syp, invoice_cashback_used_syp, invoice_amount_due_syp";

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Body: multipart/form-data with
 *   items   JSON string  { "<partId>": quantity }
 *   pay     "sham" | "cod" | "debt" | "cashback" (cashback only when it covers the full order)
 *   receipt image file (required for "sham")
 *   addressId required id of one of the customer's saved addresses (public.user_addresses); a copy of it is stored
 *             with the order so a later edit or deletion of the address does not change old orders
 *
 * Prices, stock and totals come from the database, never from the client. The order is saved with status
 * "pending"; debt orders do NOT touch debt_balance / debt_ledger yet - that happens when an admin approves them.
 */
export async function POST(req: Request) {
  let uploadedPath: string | null = null;
  // Fingerprint of the receipt image while this request owns it (released again if no order is created).
  let claimedReceipt: { fingerprint: string; userId: string } | null = null;
  const giveBackReceipt = async () => {
    if (claimedReceipt) await releaseReceipt(claimedReceipt.fingerprint, claimedReceipt.userId);
    claimedReceipt = null;
  };
  try {
    const auth = await requireUser({ requireVerifiedPhone: true, rejectPendingDeletion: true, allowCustomer: true });
    if (!auth.ok) return auth.response;

    let form: FormData;
    try {
      form = await readFormDataLimited(req);
    } catch (err) {
      if (err instanceof BodyTooLargeError) return reply({ error: "حجم الطلب كبير جداً" }, 413);
      return reply({ error: "بيانات الطلب غير صالحة" }, 400);
    }

    const idempotencyKey = req.headers.get("idempotency-key")?.trim() ?? "";
    if (!IDEMPOTENCY_RE.test(idempotencyKey)) return reply({ error: "تعذر التحقق من محاولة التأكيد. أعد فتح صفحة السلة" }, 400);

    const cashbackRaw = form.get("cashbackUsed");
    const cashbackUsed = cashbackRaw == null || cashbackRaw === "" ? 0 : Number(cashbackRaw);
    if (!Number.isFinite(cashbackUsed) || cashbackUsed < 0 || cashbackUsed > 1_000_000_000) {
      return reply({ error: "قيمة الكاش باك غير صالحة" }, 400);
    }

    const invoiceCurrencyRaw = form.get("invoiceCurrency");
    const invoiceCurrency = invoiceCurrencyRaw == null ? "USD" : String(invoiceCurrencyRaw);
    if (invoiceCurrency !== "USD" && invoiceCurrency !== "SYP") {
      return reply({ error: "عملة الفاتورة غير صالحة" }, 400);
    }

    const pay = form.get("pay");
    if (pay !== PAY_METHOD.sham && pay !== PAY_METHOD.cod && pay !== PAY_METHOD.debt && pay !== PAY_METHOD.cashback) {
      return reply({ error: "طريقة دفع غير صالحة" }, 400);
    }
    if (auth.user.role === "customer" && (pay !== PAY_METHOD.sham && pay !== PAY_METHOD.cod || cashbackUsed !== 0)) {
      return reply({ error: "حساب الزبون المستقل يقبل شام كاش أو التسليم باليد فقط، دون كاش باك أو دين" }, 403);
    }

    let requested: Record<string, unknown>;
    try {
      const parsed = JSON.parse(String(form.get("items") ?? ""));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
      requested = parsed as Record<string, unknown>;
    } catch {
      return reply({ error: "السلة فارغة أو غير صالحة" }, 400);
    }

    const ids = Object.keys(requested);
    if (!ids.length || ids.length > MAX_DISTINCT_ITEMS) return reply({ error: "السلة فارغة أو غير صالحة" }, 400);
    for (const id of ids) {
      const qty = requested[id];
      if (!SAFE_ID.test(id) || typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > MAX_ITEM_QUANTITY) {
        return reply({ error: "توجد قطعة أو كمية غير صالحة في السلة" }, 400);
      }
    }

    const db = getSupabaseAdmin();

    // requireUser re-reads the account, checks its active state and enforces phone verification.
    const user = auth.user;

    // Resolve a retry before checking today's stock or prices: the original order
    // may already have been approved while the client's response was lost.
    const addressId = form.get("addressId");
    if (typeof addressId !== "string" || !addressId.trim()) {
      return reply({ error: "يجب إضافة عنوان شحن محفوظ قبل تأكيد الطلب" }, 400);
    }
    const shamTxRaw = form.get("shamTransactionNumber");
    const shamSenderRaw = form.get("shamSenderName");
    const shamTransactionNumber = typeof shamTxRaw === "string" ? shamTxRaw.trim() : "";
    const shamSenderName = typeof shamSenderRaw === "string" ? shamSenderRaw.trim() : "";
    if (shamTransactionNumber.length > 120 || shamSenderName.length > 120) {
      return reply({ error: "بيانات تحويل شام كاش طويلة جداً" }, 400);
    }
    const receiptFileForHash = form.get("receipt");
    if (receiptFileForHash && typeof receiptFileForHash !== "string" && receiptFileForHash.size > 5 * 1024 * 1024) {
      return reply({ error: "حجم الصورة يجب ألا يتجاوز 5 ميغابايت" }, 413);
    }
    const receiptHash = receiptFileForHash && typeof receiptFileForHash !== "string"
      ? createHash("sha256").update(Buffer.from(await receiptFileForHash.arrayBuffer())).digest("hex")
      : null;
    const requestHash = createHash("sha256").update(JSON.stringify({
      items: Object.keys(requested).sort().map((id) => [id, requested[id]]),
      pay,
      invoiceCurrency,
      cashbackUsed,
      addressId: typeof addressId === "string" ? addressId.trim() : null,
      receiptHash,
      shamTransactionNumber: pay === PAY_METHOD.sham && shamTransactionNumber ? shamTransactionNumber : null,
      shamSenderName: pay === PAY_METHOD.sham && shamSenderName ? shamSenderName : null,
    })).digest("hex");

    const { data: previousOrder, error: previousOrderError } = await db
      .from("orders")
      .select("id, order_number, customer_order_number, pay_method, total_amount, cashback_used, amount_due, request_hash, invoice_currency, invoice_exchange_rate, invoice_total_syp, invoice_cashback_used_syp, invoice_amount_due_syp")
      .eq("user_id", user.id)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (previousOrderError) {
      console.error("[api/orders] idempotency lookup:", previousOrderError);
      return reply({ error: "تعذر التحقق من محاولة الطلب السابقة" }, 500);
    }
    if (previousOrder) {
      if (previousOrder.request_hash !== requestHash) {
        return reply({ error: "مفتاح التأكيد مرتبط بطلب مختلف. حدّث السلة قبل المحاولة مجدداً" }, 409);
      }
      return reply({
        ok: true,
        orderId: previousOrder.id,
        orderNumber: previousOrder.order_number,
        customerOrderNumber: previousOrder.customer_order_number,
        pay: previousOrder.pay_method,
        total: previousOrder.total_amount,
        cashbackUsed: previousOrder.cashback_used,
        amountDue: previousOrder.amount_due,
        invoiceCurrency: previousOrder.invoice_currency ?? "USD",
        invoiceExchangeRate: previousOrder.invoice_exchange_rate,
        invoiceTotalSyp: previousOrder.invoice_total_syp,
        invoiceCashbackUsedSyp: previousOrder.invoice_cashback_used_syp,
        invoiceAmountDueSyp: previousOrder.invoice_amount_due_syp,
        duplicate: true,
      });
    }

    const { data: rows, error: partsError } = await db
      .from("parts")
      .select("id, name, brand, oem_number, price, stock")
      .in("id", ids)
      .eq("is_active", true);
    if (partsError) {
      console.error("[api/orders] parts lookup:", partsError);
      return reply({ error: "تعذر التحقق من القطع" }, 500);
    }
    if (!rows || rows.length !== ids.length) {
      return reply({ error: "بعض القطع لم تعد متاحة، حدّث السلة وحاول مجدداً" }, 400);
    }

    const lines = [];
    let total = 0;
    for (const part of rows) {
      const qty = requested[String(part.id)] as number;
      if (Number(part.stock) < qty) return reply({ error: `الكمية المطلوبة من «${part.name}» غير متوفرة حاليًا` }, 400);
      const unit = Number(part.price);
      const lineTotal = Math.round(unit * qty * 100) / 100;
      total += lineTotal;
      lines.push({ part_id: String(part.id), name: part.name, brand: part.brand, oem_number: part.oem_number, qty, unit_price: unit, line_total: lineTotal });
    }
    total = Math.round(total * 100) / 100;
    if (!Number.isFinite(total) || total <= 0) return reply({ error: "قيمة الطلب غير صالحة" }, 400);

    if (cashbackUsed > 0 && user.role !== "workshop") {
      return reply({ error: "استخدام الكاش باك متاح لحسابات الورشات فقط" }, 403);
    }
    if (cashbackUsed > Number(user.cashback_balance ?? 0)) {
      return reply({ error: "رصيد الكاش باك المتاح غير كافٍ، حدّث الرصيد وحاول مجدداً" }, 400);
    }
    if (cashbackUsed > total) return reply({ error: "الكاش باك لا يمكن أن يتجاوز إجمالي الطلب" }, 400);
    const amountDue = Math.round((total - cashbackUsed) * 100) / 100;
    if (pay === PAY_METHOD.cashback && amountDue > 0) {
      return reply({ error: "الدفع بالكاش باك يتطلب تغطية كامل قيمة الطلب" }, 400);
    }
    const finalPayMethod = amountDue === 0 ? PAY_METHOD.cashback : pay;

    let invoiceExchangeRate: number | null = null;
    let invoiceTotalSyp: number | null = null;
    let invoiceCashbackUsedSyp: number | null = null;
    let invoiceAmountDueSyp: number | null = null;
    if (invoiceCurrency === "SYP") {
      const rate = await getStableInvoiceRate(true);
      if (!rate?.stable) {
        return reply({
          code: "SYP_INVOICE_UNAVAILABLE",
          error: "سعر الصرف متقلب أو لم يعد حديثاً. يجب تحويل عملة الفاتورة إلى الدولار قبل تأكيد الطلب.",
        }, 409);
      }
      invoiceExchangeRate = rate.rate;
      invoiceTotalSyp = Math.round(total * rate.rate);
      invoiceCashbackUsedSyp = Math.round(cashbackUsed * rate.rate);
      invoiceAmountDueSyp = Math.round(amountDue * rate.rate);
    }

    if (pay === PAY_METHOD.debt) {
      if (user.role !== "workshop") {
        return reply({ error: "غير مصرح: الدفع عبر دفتر الدين متاح حصريًا لحسابات الورشات المعتمدة" }, 403);
      }
      const limit = Number(user.debt_limit);
      const available = limit - Number(user.debt_balance);
      if (!(limit > 0)) return reply({ error: "لم يُحدَّد سقف دين لحسابك بعد، تواصل مع الإدارة" }, 400);
      if (amountDue > available) {
        return reply({ error: `قيمة الطلب تتجاوز سقف الدين المتاح (${Math.max(0, available)}$)` }, 400);
      }
    }

    // Optional delivery address: it must belong to the signed-in customer.
    let deliveryAddress: Record<string, string | null> | null = null;
    if (!UUID_RE.test(addressId.trim())) return reply({ error: "عنوان التسليم غير صالح" }, 400);
    const { data: address, error: addressError } = await db
      .from("user_addresses")
      .select("label, governorate, area, street, details, phone")
      .eq("id", addressId.trim())
      .eq("user_id", user.id)
      .maybeSingle();
    if (addressError) {
      console.error("[api/orders] address lookup:", addressError);
      return reply({ error: "تعذر التحقق من عنوان التسليم" }, 500);
    }
    if (!address) return reply({ error: "عنوان التسليم غير موجود، اختر عنواناً آخر" }, 400);
    deliveryAddress = address;

    let receiptPath: string | null = null;
    if (pay === PAY_METHOD.sham && amountDue > 0) {
      if (!shamTransactionNumber) {
        return reply({ error: "يرجى إدخال رقم عملية شام كاش" }, 400);
      }
      if (!shamSenderName) {
        return reply({ error: "يرجى إدخال اسم المرسل في شام كاش" }, 400);
      }
      const file = form.get("receipt");
      if (!file || typeof file === "string" || (file as Blob).size === 0) {
        return reply({ error: "يرجى إرفاق إشعار تحويل شام كاش" }, 400);
      }
      // One receipt, one order: the image's SHA-256 is claimed before anything is stored (see lib/receipt-fingerprint.ts).
      if (receiptHash) {
        const claim = await claimReceipt(receiptHash, String(user.id));
        if (!claim.ok) return reply({ error: claim.message }, claim.status);
        if (claim.tracked) claimedReceipt = { fingerprint: receiptHash, userId: String(user.id) };
      }
      const stored = await storeImage(RECEIPT_BUCKET, String(user.id), file);
      if (!stored.ok) {
        await giveBackReceipt();
        return reply({ error: stored.error }, stored.status);
      }
      receiptPath = stored.path;
      uploadedPath = stored.path;
    }

    const { data: result, error: createError } = await db.rpc("create_workshop_order", {
      p_user_id: user.id,
      p_customer_name: user.name,
      p_customer_phone: user.phone,
      p_user_role: user.role,
      p_items: lines,
      p_total_amount: total,
      p_pay_method: finalPayMethod,
      p_receipt_url: receiptPath,
      p_delivery_address: deliveryAddress,
      p_cashback_used: cashbackUsed,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
      p_invoice_currency: invoiceCurrency,
      p_invoice_exchange_rate: invoiceExchangeRate,
      p_invoice_total_syp: invoiceTotalSyp,
      p_invoice_cashback_used_syp: invoiceCashbackUsedSyp,
      p_invoice_amount_due_syp: invoiceAmountDueSyp,
      p_sham_transaction_number: finalPayMethod === PAY_METHOD.sham && amountDue > 0 ? shamTransactionNumber : null,
      p_sham_sender_name: finalPayMethod === PAY_METHOD.sham && amountDue > 0 ? shamSenderName : null,
    });

    if (createError || !result) {
      console.error("[api/orders] create RPC:", createError);
      await removeImage(RECEIPT_BUCKET, uploadedPath);
      await giveBackReceipt();
      const message = createError?.message ?? "تعذر حفظ الطلب، حاول مجدداً";
      const safeMessage = message.includes("مفتاح التأكيد") || message.includes("رصيد الكاش باك")
        || message.includes("الكاش باك") || message.includes("سقف الدين")
        || message.includes("شام كاش")
        ? message
        : "تعذر حفظ الطلب، حاول مجدداً";
      return reply({ error: safeMessage }, 400);
    }

    // The order exists now: tie the receipt fingerprint to it at once (or give it back for a duplicate answer).
    if (result.created === false) {
      await giveBackReceipt();
    } else if (claimedReceipt) {
      await attachReceipt(claimedReceipt.fingerprint, claimedReceipt.userId, String(result.orderId));
      claimedReceipt = null;
    }
    uploadedPath = result.created === false ? uploadedPath : null;

    const { data: customerSequenceRow, error: customerSequenceError } = await db
      .from("orders")
      .select("customer_order_number")
      .eq("id", result.orderId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (customerSequenceError) {
      console.error("[api/orders] customer order number lookup:", customerSequenceError);
      return reply({ error: "تم حفظ الطلب لكن تعذر تحميل رقمه، حدّث صفحة الطلبات" }, 500);
    }

    if (result.created === false && uploadedPath) {
      await removeImage(RECEIPT_BUCKET, uploadedPath);
      uploadedPath = null;
    }
    return reply({
      ok: true,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      customerOrderNumber: customerSequenceRow?.customer_order_number ?? null,
      pay: result.pay,
      total: result.total,
      cashbackUsed: result.cashbackUsed,
      amountDue: result.amountDue,
      invoiceCurrency: result.invoiceCurrency ?? invoiceCurrency,
      invoiceExchangeRate: result.invoiceExchangeRate ?? invoiceExchangeRate,
      invoiceTotalSyp: result.invoiceTotalSyp ?? invoiceTotalSyp,
      invoiceCashbackUsedSyp: result.invoiceCashbackUsedSyp ?? invoiceCashbackUsedSyp,
      invoiceAmountDueSyp: result.invoiceAmountDueSyp ?? invoiceAmountDueSyp,
      shamTransactionNumber: result.shamTransactionNumber ?? (finalPayMethod === PAY_METHOD.sham && amountDue > 0 ? shamTransactionNumber : null),
      shamSenderName: result.shamSenderName ?? (finalPayMethod === PAY_METHOD.sham && amountDue > 0 ? shamSenderName : null),
      duplicate: result.created === false,
    });
  } catch (err) {
    console.error("[api/orders] POST:", err);
    await removeImage(RECEIPT_BUCKET, uploadedPath);
    await giveBackReceipt();
    return reply({ error: "حدث خطأ غير متوقع في الخادم" }, 500);
  }
}

/** The signed-in customer's own orders (status, and the reason when an order was rejected / cancelled). */
export async function GET() {
  try {
    const auth = await requireUser({ allowCustomer: true });
    if (!auth.ok) return auth.response;

    const db = getSupabaseAdmin();
    const list = (fields: string) =>
      db.from("orders").select(fields).eq("user_id", auth.user.id).order("created_at", { ascending: false }).limit(30);
    // tracking_number / delivery_address / sham_* come from migrations; without them the list still loads.
    let { data, error } = await list(`${LIST_FIELDS}, tracking_number, delivery_address, sham_transaction_number, sham_sender_name`);
    if (error?.code === "42703") ({ data, error } = await list(`${LIST_FIELDS}, tracking_number, delivery_address`));
    if (error?.code === "42703") ({ data, error } = await list(LIST_FIELDS));
    if (error) {
      console.error("[api/orders] list:", error);
      return reply({ error: "تعذر تحميل طلباتك" }, 500);
    }
    return reply({ orders: data ?? [] });
  } catch (err) {
    console.error("[api/orders] GET:", err);
    return reply({ error: "حدث خطأ غير متوقع في الخادم" }, 500);
  }
}

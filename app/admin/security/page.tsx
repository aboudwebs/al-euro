"use client";
import { useState } from "react";
import { Eye, EyeOff, ShieldCheck, KeyRound } from "lucide-react";
import { api, ErrorBox, PageHead, Spinner, toast, useApi } from "@/components/admin/kit";

type Status = { enrolled: boolean; available: boolean; emergencyBypass: boolean };

export default function SecurityPage() {
  const { data, error, loading, reload } = useApi<Status>("/api/admin/2fa");
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    const r = await api<Record<string, unknown>>("/api/admin/2fa", { method: "POST", body });
    setBusy(false);
    if (!r.ok) {
      toast(r.error, "err");
      return null;
    }
    return r.data;
  }

  async function begin() {
    const r = await act({ action: "begin" });
    if (r) setSetup({ secret: String(r.secret), otpauthUri: String(r.otpauthUri) });
  }
  async function confirm() {
    const r = await act({ action: "confirm", code });
    if (r) {
      setRecovery(r.recoveryCodes as string[]);
      setSetup(null);
      setCode("");
      reload();
    }
  }
  async function disable() {
    const r = await act({ action: "disable", password, code });
    if (r) {
      toast("تم إيقاف التحقق بخطوتين");
      setPassword("");
      setCode("");
      reload();
    }
  }

  async function changePassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (newPassword !== confirmPassword) { toast("كلمتا المرور الجديدتان غير متطابقتين", "err"); return; }
    if (newPassword.length < 8) { toast("كلمة المرور يجب أن تكون 8 أحرف على الأقل", "err"); return; }
    setPasswordBusy(true);
    const r = await api<{ message?: string }>("/api/admin/password", { method: "POST", body: { currentPassword, newPassword } });
    setPasswordBusy(false);
    if (!r.ok) { toast(r.error, "err"); return; }
    setCurrentPassword(""); setNewPassword(""); setConfirmPassword("");
    toast(r.data?.message || "تم تغيير كلمة المرور");
  }

  if (loading) return <Spinner />;
  if (error || !data) return <ErrorBox message={error || "تعذر التحميل"} onRetry={reload} />;

  return (
    <div className="space-y-4">
      <PageHead title="الأمان" sub="التحقق بخطوتين لحساب المدير" />
      <section className="card space-y-3">
        <div className="flex items-center gap-2 text-white"><ShieldCheck size={20} /><h2 className="font-semibold">تطبيق المصادقة (TOTP)</h2></div>
        {!data.available && <p className="text-sm text-[#FFD60A]">الميزة غير مفعّلة بعد على الخادم: يلزم تطبيق ترحيل قاعدة البيانات الخاص بها.</p>}
        {data.emergencyBypass && <p className="text-sm text-[#FF6961]">تنبيه: مفتاح الطوارئ ADMIN_2FA_DISABLED مفعّل على الخادم، والتحقق بخطوتين متجاوز حالياً. احذفه من Render.</p>}
        {data.available && !data.enrolled && !setup && (
          <>
            <p className="text-sm text-white/70">عند التفعيل سيُطلب رمز من التطبيق مع كل تسجيل دخول للإدارة. لن يتغير شيء قبل إتمام الإعداد.</p>
            <button className="btn" disabled={busy} onClick={begin}>بدء الإعداد</button>
          </>
        )}
        {setup && (
          <div className="space-y-3">
            <p className="text-sm text-white/70">أضف الحساب في تطبيق المصادقة (مثل Google Authenticator) عبر المفتاح التالي، ثم اكتب الرمز المكوّن من 6 أرقام:</p>
            <code dir="ltr" className="block select-all break-all rounded-xl bg-black/30 p-3 text-sm text-white">{setup.secret}</code>
            <a className="text-sm text-[#0A84FF]" href={setup.otpauthUri}>فتح في تطبيق المصادقة</a>
            <input className="inp" dir="ltr" inputMode="numeric" maxLength={6} placeholder="000000" value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn" disabled={busy || code.length !== 6} onClick={confirm}>تأكيد وتفعيل</button>
          </div>
        )}
        {recovery && (
          <div className="space-y-2 rounded-xl border border-[#FFD60A]/40 bg-[#FFD60A]/10 p-3">
            <p className="text-sm text-white">رموز الاسترداد (تظهر مرة واحدة فقط؛ كل رمز يُستخدم مرة واحدة). احفظها في مكان آمن:</p>
            <ul dir="ltr" className="grid grid-cols-2 gap-1 font-mono text-sm text-white">{recovery.map((c) => <li key={c}>{c}</li>)}</ul>
          </div>
        )}
        {data.enrolled && (
          <div className="space-y-3">
            <p className="text-sm text-[#30D158]">التحقق بخطوتين مفعّل.</p>
            <p className="text-sm text-white/70">لإيقافه أدخل كلمة المرور ورمز التطبيق (أو رمز استرداد):</p>
            <input className="inp" type="password" autoComplete="current-password" placeholder="كلمة المرور" value={password} onChange={(e) => setPassword(e.target.value)} />
            <input className="inp" dir="ltr" placeholder="رمز التطبيق أو رمز الاسترداد" value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn2" disabled={busy || !password || !code} onClick={disable}>إيقاف التحقق بخطوتين</button>
          </div>
        )}
      </section>
      <section className="card space-y-3">
        <div className="flex items-center gap-2 text-white"><KeyRound size={20} /><h2 className="font-semibold">تغيير كلمة مرور المدير</h2></div>
        <p className="text-sm text-white/65">أدخل كلمة المرور الحالية ثم الجديدة. يجب أن تتكون الجديدة من 8 أحرف على الأقل. سيتم إنهاء الجلسات الأخرى بعد التغيير.</p>
        <form className="space-y-3" onSubmit={changePassword}>
          <div className="relative">
            <input className="inp pe-12" type={showPasswords ? "text" : "password"} autoComplete="current-password" placeholder="كلمة المرور الحالية" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
            <button type="button" onClick={() => setShowPasswords((v) => !v)} aria-label={showPasswords ? "إخفاء كلمات المرور" : "إظهار كلمات المرور"} className="absolute inset-y-0 end-2 flex items-center px-3 text-white/65 hover:text-white">{showPasswords ? <EyeOff size={19} /> : <Eye size={19} />}</button>
          </div>
          <input className="inp" type={showPasswords ? "text" : "password"} autoComplete="new-password" placeholder="كلمة المرور الجديدة" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={8} maxLength={128} required />
          <input className="inp" type={showPasswords ? "text" : "password"} autoComplete="new-password" placeholder="تأكيد كلمة المرور الجديدة" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} minLength={8} maxLength={128} required />
          <button type="submit" className="btn" disabled={passwordBusy || !currentPassword || !newPassword || !confirmPassword}>{passwordBusy ? "جارٍ تغيير كلمة المرور..." : "حفظ كلمة المرور الجديدة"}</button>
        </form>
      </section>
    </div>
  );
}

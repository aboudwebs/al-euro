import { redirect } from "next/navigation";
import AdminShell from "@/components/admin/AdminShell";
import { getSession } from "@/lib/session";
import { getSupabaseAdmin } from "@/lib/supabase";

export const metadata = { title: "لوحة إدارة اليورو" };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Middleware validates the signed cookie; this server-side check also confirms
  // the account is still active and its database role has not changed.
  const session = await getSession().catch(() => null);
  if (!session || (session.role !== "admin" && session.role !== "worker")) {
    redirect("/admin/login");
  }

  const { data: account, error } = await getSupabaseAdmin()
    .from("users")
    .select("role, is_active")
    .eq("id", session.id)
    .maybeSingle();

  if (error || !account || account.is_active === false || account.role !== session.role ||
      (account.role !== "admin" && account.role !== "worker")) {
    redirect("/admin/login");
  }

  return <AdminShell>{children}</AdminShell>;
}

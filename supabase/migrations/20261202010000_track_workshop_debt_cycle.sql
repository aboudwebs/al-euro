-- Track one debt cycle from the first unpaid debit until the balance returns to zero.
-- Additional debits and partial payments must not restart the 30-day clock.

alter table public.users
  add column if not exists debt_started_at timestamptz,
  add column if not exists debt_reminder_sent_at timestamptz;

create or replace function public.track_workshop_debt_cycle()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_previous_balance numeric;
begin
  if new.tx_type = 'debit' then
    v_previous_balance := coalesce(new.balance_after, 0) - coalesce(new.amount, 0);

    if v_previous_balance <= 0 and coalesce(new.balance_after, 0) > 0 then
      update public.users
         set debt_started_at = new.created_at,
             debt_reminder_sent_at = null
       where id = new.workshop_id
         and role = 'workshop';
    end if;
  elsif new.tx_type = 'payment' and coalesce(new.balance_after, 0) <= 0 then
    update public.users
       set debt_started_at = null,
           debt_reminder_sent_at = null
     where id = new.workshop_id
       and role = 'workshop';
  end if;

  return new;
end;
$$;

drop trigger if exists debt_ledger_track_cycle on public.debt_ledger;
create trigger debt_ledger_track_cycle
after insert on public.debt_ledger
for each row execute function public.track_workshop_debt_cycle();

revoke all on function public.track_workshop_debt_cycle() from public, anon, authenticated;
grant execute on function public.track_workshop_debt_cycle() to service_role;

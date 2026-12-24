-- ============================================================================
-- The customer side of the portal: a switch, off
--
-- From Peniel (24 Dec 2026): the portal is for Peniel Industry PLC's own
-- staff only. The customer side (breweries signing in to see their orders,
-- certificates, deliveries, artwork, documents and messages) is switched
-- off, not deleted: customers, brands, orders and deliveries stay for staff,
-- and an admin can switch it back on (Ops → Settings → Customer portal).
--
--   * portal_settings key 'customer_portal' = {"on": true | false}; missing
--     means off.
--   * app.customer_portal_on() reads it.
--   * app.my_company_id(), which every customer view, customer function and
--     customer storage rule goes through, returns nothing while it is off:
--     a customer account reads nothing and can write nothing, even straight
--     through the database API.
--
-- The app also turns customer sign-ins away and sends no customer emails
-- while it is off. Safe to run more than once.
-- ============================================================================

alter table public.portal_settings drop constraint if exists portal_settings_key_check;
alter table public.portal_settings add constraint portal_settings_key_check
  check (key in ('emails_off', 'report_recipients', 'coa', 'plant', 'customer_portal'));

create or replace function app.customer_portal_on()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select (s.value ->> 'on')::boolean from public.portal_settings s where s.key = 'customer_portal'), false)
$$;
revoke all on function app.customer_portal_on() from public;
grant execute on function app.customer_portal_on() to authenticated;

create or replace function app.my_company_id()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select p.company_id from public.profiles p
  where p.user_id = auth.uid() and p.active and p.role = 'customer_user'
    and app.customer_portal_on()
$$;

-- Off, unless it was switched on already.
insert into public.portal_settings (key, value) values ('customer_portal', '{"on": false}'::jsonb)
on conflict (key) do nothing;

select key, value from public.portal_settings where key = 'customer_portal';

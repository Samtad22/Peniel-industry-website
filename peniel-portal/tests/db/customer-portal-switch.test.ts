// The customer side switched off (20261224000001): app.my_company_id() gives
// nothing, so a customer account reads nothing and writes nothing, even
// straight through the database. The sample data has it on.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { as, createUser, errorCode, HAB, HAB_BRAND_HABESHA, pool } from "./helpers.ts";

after(() => pool.end());

const MIGRATION = new URL("../../supabase/migrations/20261224000001_customer_portal_switch.sql", import.meta.url);
const setPortal = (on: boolean) =>
  pool.query("insert into public.portal_settings (key, value) values ('customer_portal', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify({ on })]);
const count = (user: string, view: string) => as(user, async (db) => Number((await db.query(`select count(*) from public.${view}`)).rows[0].count));

test("off: a customer reads nothing and can't place an order; on: as before", async () => {
  const buyer = await createUser({ email: "buyer@portal-switch.test", role: "customer_user", companyId: HAB });
  const admin = await createUser({ email: "admin@portal-switch.test", role: "admin" });
  assert.ok((await count(buyer, "customer_orders")) > 0, "on in the sample data");

  await setPortal(false);
  for (const view of ["customer_orders", "customer_brands", "customer_company", "customer_order_deliveries", "customer_finished_stock"]) {
    assert.equal(await count(buyer, view), 0, view);
  }
  assert.ok(await errorCode(as(buyer, (db) => db.query("select * from public.customer_create_order($1, 'PO-OFF', 1000000)", [HAB_BRAND_HABESHA]))));
  // Staff are not affected.
  assert.ok(Number((await as(admin, (db) => db.query("select count(*) from public.orders"))).rows[0].count) > 0);

  await setPortal(true);
  assert.ok((await count(buyer, "customer_orders")) > 0);
});

test("the migration starts it off, and leaves a setting that is there", async () => {
  await pool.query("delete from public.portal_settings where key = 'customer_portal'");
  await pool.query(readFileSync(MIGRATION, "utf8"));
  assert.equal((await pool.query("select app.customer_portal_on() as on")).rows[0].on, false);
  await setPortal(true);
  await pool.query(readFileSync(MIGRATION, "utf8"));
  assert.equal((await pool.query("select app.customer_portal_on() as on")).rows[0].on, true);
  // Only the known keys.
  assert.equal(await errorCode(pool.query("insert into public.portal_settings (key, value) values ('nope', '{}')")), "23514");
});

import ConfirmForm from "@/components/ui/ConfirmForm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { deleteEntry, publishOrder, setEntryPublished } from "@/app/ops/production/actions";
import OpsHeader from "@/components/ops/OpsHeader";
import { KpiStrip, SectionHead } from "@/components/ops/OpsKit";
import Bars from "@/components/ui/Bars";
import { CustomerSees, InternalOnly } from "@/components/ui/Visibility";
import { requireStaff } from "@/lib/auth";
import { addisDateISO, formatDate, formatDateTime, formatDayMonth, formatQty } from "@/lib/format";
import { dailyGood, loadEntries } from "@/lib/production";
import { projectCompletion, rejectPct } from "@/lib/production-math";
import { opsRolesFor } from "@/lib/roles";
import { shortLine } from "@/lib/staff-orders";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Production by order" };

type Order = {
  id: string;
  order_no: string;
  quantity: number;
  status: string;
  confirmed_due_date: string | null;
  revised_due_date: string | null;
  companies: { name: string } | null;
  brands: { name: string } | null;
};

/** One order's production, and what its customer sees (design 1h). */
export default async function OrderProductionPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireStaff(opsRolesFor("production"));
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const today = addisDateISO(new Date());

  const [{ data: o }, entries, { data: linkData }] = await Promise.all([
    supabase
      .from("orders")
      .select("id, order_no, quantity, status, confirmed_due_date, revised_due_date, companies(name), brands(name)")
      .eq("id", id)
      .maybeSingle<Order>(),
    loadEntries(supabase, { orderId: id }),
    // The printed stillages its entries were pressed from.
    supabase
      .from("production_entry_stillages")
      .select("print_run_id, print_runs(stillage_no, used_up_at), production_entries!inner(order_id, entry_date)")
      .eq("production_entries.order_id", id)
      .returns<{ print_run_id: string; print_runs: { stillage_no: string | null; used_up_at: string | null } | null; production_entries: { order_id: string; entry_date: string } | null }[]>(),
  ]);
  if (!o) notFound();
  const usedStillages = [...new Set((linkData ?? []).map((l) => l.print_run_id))].map((rid) => {
    const mine = (linkData ?? []).filter((l) => l.print_run_id === rid);
    const dates = mine.map((l) => l.production_entries?.entry_date ?? "").filter(Boolean).sort();
    return { id: rid, no: mine[0].print_runs?.stillage_no ?? `#${rid.slice(0, 4)}`, entries: mine.length, from: dates[0], to: dates.at(-1), usedUp: mine[0].print_runs?.used_up_at ?? null };
  }).sort((a, b) => (a.from ?? "").localeCompare(b.from ?? ""));

  const canPublish = me.role === "admin" || me.role === "production";
  const quantity = Number(o.quantity);
  const good = entries.reduce((s, e) => s + e.produced - e.rejects, 0);
  const publishedGood = entries.filter((e) => e.published).reduce((s, e) => s + e.produced - e.rejects, 0);
  const produced = entries.reduce((s, e) => s + e.produced, 0);
  const rejects = entries.reduce((s, e) => s + e.rejects, 0);
  const pending = entries.filter((e) => !e.published);
  const lastPub = entries
    .filter((e) => e.published_at)
    .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""))[0];
  const daily = dailyGood(entries, today, 14);
  const due = o.revised_due_date ?? o.confirmed_due_date;
  const projection = projectCompletion(daily, quantity - good, today);
  const lines = [...new Set(entries.map((e) => shortLine(e.line)))].sort();
  const pct = quantity ? Math.min(100, Math.round((good / quantity) * 100)) : 0;

  return (
    <>
      <OpsHeader
        crumb={{ label: "Production", href: "/ops/production", current: "by order" }}
        title={o.order_no}
        sub={`${o.companies?.name ?? "-"} · ${o.brands?.name ?? "-"} · ${formatQty(quantity)} crowns`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/ops/orders/${o.id}/preview`} target="_blank" className="customer-only btn btn-secondary text-text">
              Preview as customer ↗
            </Link>
            <Link href={`/ops/orders/${o.id}`} className="btn btn-secondary text-text">
              Order page →
            </Link>
          </div>
        }
      />

      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b-2 px-4 py-4 sm:px-8 ${pending.length ? "border-accent-700 bg-accent text-bg" : "border-divider bg-surface"}`}
      >
        <b>{pending.length ? `${pending.length} ${pending.length === 1 ? "entry" : "entries"} not yet published` : "Customer is up to date"}</b>
        <span className="text-[13px]">
          {lastPub
            ? `Last published ${formatDateTime(lastPub.published_at)}${lastPub.published_by ? ` by ${lastPub.published_by}` : ""}`
            : "Nothing published yet"}
        </span>
        {canPublish && pending.length > 0 && (
          <form action={publishOrder} className="ml-auto">
            <input type="hidden" name="order_id" value={o.id} />
            <button type="submit" className="btn bg-bg !text-text hover:bg-neutral-200">
              Publish now ↑
            </button>
          </form>
        )}
      </div>

      <KpiStrip
        items={[
          {
            label: "Completed / ordered",
            value: formatQty(good),
            sub: (
              <span className="flex flex-col gap-1">
                <span>of {formatQty(quantity)} ordered</span>
                <span className="h-1.5 bg-surface">
                  <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
                </span>
                Customer sees {formatQty(publishedGood)} (published)
              </span>
            ),
          },
          {
            label: "Projected completion",
            value: projection ? formatDayMonth(projection.date) : "-",
            sub: `${projection ? `at ${formatQty(projection.perDay)}/day` : "no recent output"}${due ? ` · due ${formatDayMonth(due)}` : ""}`,
          },
          {
            label: "Camera reject rate",
            value: produced ? `${rejectPct(rejects, produced).toFixed(2)}%` : "-",
            sub: "sorted by hand; the customer sees the waste after sorting",
          },
          { label: "Lines used · internal", value: lines.join(" · ") || "-", sub: `${entries.length} entries` },
        ]}
      />

      <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_560px]">
        <div className="border-divider px-4 py-6 sm:px-8 xl:border-r-2">
          <div className="mb-4">
            <SectionHead title="Daily output · 14 days">
              <CustomerSees>Customer sees published days</CustomerSees>
            </SectionHead>
          </div>
          <Bars
            bars={daily.map((d, i) => ({
              label: `${formatDayMonth(d.date)} · ${formatQty(d.good)}${d.unpublished ? " (not all published)" : ""}`,
              value: d.good,
              hot: i === daily.length - 1,
              muted: d.unpublished,
            }))}
            title={`Good output per day for ${o.order_no}, last 14 days`}
            start={formatDayMonth(daily[0].date)}
            end={formatDayMonth(daily.at(-1)!.date)}
          />
          <p className="mb-0 mt-2 text-[12px] opacity-60">Grey bars include entries not yet published.</p>

          <div className="mb-2 mt-8">
            <SectionHead title="Printed sheets pressed">
              <InternalOnly />
            </SectionHead>
          </div>
          {usedStillages.length === 0 ? (
            <p className="m-0 text-[13px] opacity-60">No stillages named yet. Each daily entry names the stillages it was pressed from.</p>
          ) : (
            <div className="text-[13px]">
              {usedStillages.map((s) => (
                <div key={s.id} className="flex justify-between gap-3 border-b border-divider py-2">
                  <span>
                    <b className="font-mono">{s.no}</b> · {s.entries} {s.entries === 1 ? "entry" : "entries"} · {s.from === s.to ? formatDate(s.from) : `${formatDayMonth(s.from)} to ${formatDate(s.to)}`}
                  </span>
                  <span className={s.usedUp ? "opacity-70" : "font-extrabold"}>{s.usedUp ? `Used up ${formatDayMonth(s.usedUp)}` : "At the press"}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-4 py-6 sm:px-8 xl:pl-6">
          <div className="mb-2">
            <SectionHead title="Records">
              <InternalOnly />
            </SectionHead>
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[500px]">
              <div className="th-row grid grid-cols-[80px_44px_44px_minmax(0,1fr)_70px_120px] gap-2 border-b border-divider py-1.5">
                <span>Date</span>
                <span>Shift</span>
                <span>Line</span>
                <span className="text-right">Produced</span>
                <span className="text-right">Camera rejects</span>
                <span>Published</span>
              </div>
              {entries.length === 0 && <p className="m-0 py-3 text-[13px] opacity-60">No entries yet.</p>}
              {entries.map((e) => (
                <div key={e.id} className="grid grid-cols-[80px_44px_44px_minmax(0,1fr)_70px_120px] items-center gap-2 border-b border-divider py-2 text-[13px]">
                  <span>{formatDayMonth(e.entry_date)}</span>
                  <span>{e.shift}</span>
                  <span>{shortLine(e.line)}</span>
                  <b className="text-right tabular-nums">{e.produced.toLocaleString("en-US")}</b>
                  <span className="text-right tabular-nums">{e.rejects.toLocaleString("en-US")}</span>
                  <span className="flex items-center gap-2 text-[12px]">
                    {canPublish ? (
                      <form action={setEntryPublished}>
                        <input type="hidden" name="id" value={e.id} />
                        <input type="hidden" name="published" value={String(!e.published)} />
                        <button
                          type="submit"
                          className={`cursor-pointer border-0 bg-transparent p-0 text-[12px] font-extrabold ${e.published ? "text-neutral-700" : "text-accent-700"}`}
                          title={e.published ? "Unpublish (hide from the customer)" : "Publish to the customer"}
                        >
                          {e.published ? `✓ ${formatDate(e.published_at)}` : "Publish"}
                        </button>
                      </form>
                    ) : (
                      <span className={e.published ? "opacity-70" : "font-extrabold text-accent-700"}>{e.published ? "✓" : "Pending"}</span>
                    )}
                    {me.role === "admin" && (
                      <ConfirmForm
                        action={deleteEntry}
                        fields={{ id: e.id }}
                        message={`Delete this entry (${e.produced.toLocaleString("en-US")} crowns, shift ${e.shift})? Use this when it was entered by mistake.${e.published ? " It is published: the customer's output for that day goes down by it." : ""}`}
                        label="Delete"
                        title="Delete this entry"
                        className="cursor-pointer border-0 bg-transparent p-0 text-[12px] underline"
                      />
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <p className="mb-0 mt-2 text-[12px] opacity-60">
            Published entries are frozen: unpublish one to correct it. Admin can delete any entry.
          </p>
        </div>
      </div>
    </>
  );
}

// The dashboard page (spec v14 D5, D6): four read-only views inside Telegram. Text is set with textContent only.
import { groupedBars, lineRuns, niceMax, shekels, shortAmount, slotX, type Box } from "./charts.js";
import type { BudgetLine, MonthDetail, MonthView, TrendView, YearView } from "./types.js";

interface TelegramWebApp {
  initData: string;
  ready(): void;
  expand(): void;
  colorScheme?: "light" | "dark";
}
declare global { interface Window { Telegram?: { WebApp?: TelegramWebApp } } }

const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(0, 4)}`;
const shortMonth = (m: string) => (MONTHS[Number(m.slice(5, 7)) - 1] ?? m).slice(0, 3);
const SVG = "http://www.w3.org/2000/svg";

type Attrs = Record<string, string | number | undefined>;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Array<Node | string>): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) node.setAttribute(k, String(v));
  node.append(...kids);
  return node;
}
function svg(tag: string, attrs: Attrs = {}, text?: string): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

const tg = window.Telegram?.WebApp;
const view = document.getElementById("view")!;
const tabs = document.getElementById("tabs")!;

class Unauthorized extends Error {}
/** Thrown when another tab was opened while this answer was on its way, so an old view never covers a new one. */
class Stale extends Error {}
// Each go() bumps this; fetches are the views' only waits, so checking it after each one is enough.
let loading = 0;
async function api<T>(path: string, params: Record<string, string | null>): Promise<T> {
  const at = loading;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null) q.set(k, v);
  const res = await fetch(`/api/${path}?${q}`, { headers: { "x-telegram-init-data": tg?.initData ?? "" } });
  if (res.status === 401) throw new Unauthorized();
  if (!res.ok) throw new Error(String(res.status));
  const body = (await res.json()) as T;
  if (at !== loading) throw new Stale();
  return body;
}

function show(...nodes: Array<Node | string>): void { view.replaceChildren(...nodes); }
function message(text: string): void { show(el("p", { class: "hint" }, text)); }
function failed(error: unknown): void {
  if (error instanceof Stale) return;
  message(error instanceof Unauthorized ? "אין גישה או שהחיבור ישן. סגרו ופתחו שוב מהבוט." : "משהו נכשל בטעינה. נסו שוב בעוד רגע.");
}

// ---- state ----
const thisYear = new Date().getFullYear();
let year = thisYear;
let yearData: YearView | null = null;
let month: string | null = null;
let trendPick: { category: string; label: string | null } | null = null;
type Tab = "year" | "month" | "budget" | "trend";
let tab: Tab = "year";

async function loadYear(): Promise<YearView> {
  if (!yearData || yearData.year !== year) yearData = await api<YearView>("year", { year: String(year) });
  return yearData;
}
const filled = (y: YearView) => y.months.filter((m) => m.source !== "missing").map((m) => m.month);

function go(next: Tab): void {
  tab = next;
  loading += 1;
  for (const b of tabs.querySelectorAll("button")) b.classList.toggle("on", b.dataset["tab"] === next);
  message("טוען…");
  const run = { year: yearView, month: monthView, budget: budgetView, trend: trendView }[next];
  run().catch(failed);
}

function yearPicker(): HTMLElement {
  const box = el("div", { class: "picker" });
  for (const y of [thisYear - 1, thisYear]) {
    const b = el("button", { class: y === year ? "on" : "" }, String(y));
    b.addEventListener("click", () => { year = y; month = null; go(tab); });
    box.append(b);
  }
  return box;
}

async function monthPicker(): Promise<HTMLElement> {
  const y = await loadYear();
  const months = filled(y);
  if (!month || !months.includes(month)) month = months.at(-1) ?? null;
  const select = el("select", { "aria-label": "חודש" });
  for (const m of [...months].reverse()) {
    const o = el("option", { value: m }, monthName(m));
    if (m === month) o.selected = true;
    select.append(o);
  }
  select.addEventListener("change", () => { month = select.value; go(tab); });
  return el("div", { class: "picker" }, yearPicker(), select);
}

/** The axis top amount, at the chart's top left corner, written left to right so it is never cut at the edge. */
function topTick(box: Box, top: number): SVGElement {
  return svg("text", { x: 2, y: box.pad - 6, class: "tick", "text-anchor": "start", direction: "ltr" }, shortAmount(top));
}

// ---- view 1: year by month ----
async function yearView(): Promise<void> {
  const y = await loadYear();
  const box: Box = { width: 340, height: 180, pad: 18 };
  const series = [y.months.map((m) => m.expenses), y.months.map((m) => m.income), y.months.map((m) => m.savings)];
  const top = niceMax(series.flat());
  const chart = svg("svg", { viewBox: `0 0 ${box.width} ${box.height + 16}`, class: "chart", role: "img", "aria-label": "הוצאות, הכנסות וחיסכון לפי חודש" });
  chart.append(svg("line", { x1: box.pad, x2: box.width - box.pad, y1: box.height - box.pad, y2: box.height - box.pad, class: "axis" }));
  chart.append(topTick(box, top));
  for (const b of groupedBars(series, box, top)) {
    const rect = svg("rect", { x: b.x, y: b.y, width: b.w, height: b.h, class: `s${b.series} tap` });
    rect.append(svg("title", {}, `${monthName(y.months[b.index]!.month)}: ${shekels(b.value)}`));
    rect.addEventListener("click", () => { month = y.months[b.index]!.month; go("month"); });
    chart.append(rect);
  }
  y.months.forEach((m, i) => chart.append(svg("text", { x: slotX(i, 12, box), y: box.height + 4, class: "tick", "text-anchor": "middle" }, shortMonth(m.month))));
  const legend = el("div", { class: "legend" }, el("span", { class: "k s0" }, "הוצאות"), el("span", { class: "k s1" }, "הכנסות"), el("span", { class: "k s2" }, "חיסכון"));

  const table = el("table", {}, el("tr", {}, el("th", {}, "חודש"), el("th", {}, "הכנסות"), el("th", {}, "הוצאות"), el("th", {}, "חיסכון"), el("th", {}, "מאזן")));
  for (const m of y.months) {
    if (m.source === "missing") continue;
    const row = el("tr", { class: "tap" }, el("td", {}, monthName(m.month) + (m.source === "db" ? " *" : "")),
      el("td", {}, shekels(m.income ?? 0)), el("td", {}, shekels(m.expenses ?? 0)), el("td", {}, shekels(m.savings ?? 0)),
      el("td", { class: (m.balance ?? 0) < 0 ? "neg" : "pos" }, shekels(m.balance ?? 0)));
    row.addEventListener("click", () => { month = m.month; go("month"); });
    table.append(row);
  }
  const note = y.months.some((m) => m.source === "db") ? el("p", { class: "hint" }, "* חודש פתוח: מהחיובים שכבר נקלטו, עוד לא מהגיליון.") : "";
  show(yearPicker(), chart, legend, filled(y).length ? table : el("p", { class: "hint" }, "אין עדיין נתונים לשנה הזאת."), note);
}

// ---- view 2: blocks → labels → rows ----
function chargesList(d: MonthDetail): HTMLElement {
  const list = el("div", { class: "charges" });
  for (const l of d.labels) {
    if (l.from === "sheet") list.append(el("p", { class: "hint" }, `📄 מהגיליון, בלי שמות: ${l.charges.map((c) => shekels(c.amount)).join(" · ")}`));
    else for (const c of l.charges) list.append(el("div", { class: "charge" }, el("span", {}, c.date ? `${c.date.slice(8, 10)}.${c.date.slice(5, 7)}` : ""), el("span", { class: "grow" }, c.merchant ?? ""), el("span", {}, shekels(c.amount))));
    if (l.sheetTotal !== null) list.append(el("p", { class: "hint" }, `⚠️ השורות לא מסתכמות לגיליון (${shekels(l.sheetTotal)})`));
  }
  if (!d.labels.length) list.append(el("p", { class: "hint" }, "אין חיובים."));
  return list;
}

async function monthView(): Promise<void> {
  const picker = await monthPicker();
  if (!month) { show(picker, el("p", { class: "hint" }, "אין עדיין נתונים לשנה הזאת.")); return; }
  const m = await api<MonthView>("month", { month });
  const list = el("div", { class: "list" });
  for (const b of m.blocks) {
    const labels = el("div", { class: "sub", hidden: "" });
    const head = el("button", { class: "row" }, el("span", { class: "grow" }, b.category), el("span", {}, shekels(b.total)));
    head.addEventListener("click", () => { labels.hidden = !labels.hidden; });
    for (const l of b.labels) {
      const rows = el("div", { class: "sub", hidden: "" });
      const lh = el("button", { class: "row label" }, el("span", { class: "grow" }, l.label), el("span", {}, shekels(l.total)));
      let loaded = false;
      lh.addEventListener("click", () => {
        rows.hidden = !rows.hidden;
        if (loaded || rows.hidden) return;
        loaded = true;
        rows.replaceChildren(el("p", { class: "hint" }, "טוען…"));
        api<MonthDetail>("detail", { month: m.month, category: b.category, label: l.label })
          .then((d) => rows.replaceChildren(chargesList(d)))
          .catch((e: unknown) => { loaded = false; rows.replaceChildren(el("p", { class: "hint" }, e instanceof Unauthorized ? "אין גישה. פתחו שוב מהבוט." : "הטעינה נכשלה.")); });
      });
      labels.append(lh, rows);
    }
    list.append(head, labels);
  }
  const source = m.source === "db" ? el("p", { class: "hint" }, "חודש פתוח: מהחיובים שכבר נקלטו.") : "";
  show(picker, source, m.blocks.length ? list : el("p", { class: "hint" }, "אין נתונים לחודש הזה."));
}

// ---- view 3: budget vs actual ----
function budgetRow(l: BudgetLine): HTMLElement {
  const budget = l.budget ?? 0;
  const over = l.kind === "expense" ? l.actual > budget : l.actual < budget;
  const left = budget - l.actual;
  const pct = budget > 0 ? Math.min(100, (l.actual / budget) * 100) : 100;
  const bar = svg("svg", { viewBox: "0 0 100 6", preserveAspectRatio: "none", class: "meter" });
  bar.append(svg("rect", { x: 0, y: 0, width: 100, height: 6, class: "track" }));
  bar.append(svg("rect", { x: 100 - pct, y: 0, width: pct, height: 6, class: over ? "bad" : "good" }));
  const name = l.subcategory ?? l.category;
  const leftText = l.kind === "expense" ? (left >= 0 ? `נשאר ${shekels(left)}` : `חריגה ${shekels(-left)}`) : (left > 0 ? `חסר ${shekels(left)}` : "הושג");
  return el("div", { class: l.subcategory ? "budget label" : "budget" },
    el("div", { class: "row" }, el("span", { class: "grow" }, name), el("span", {}, `${shekels(l.actual)} / ${shekels(budget)}`)),
    bar, el("div", { class: over ? "hint neg" : "hint" }, leftText));
}

async function budgetView(): Promise<void> {
  const picker = await monthPicker();
  if (!month) { show(picker, el("p", { class: "hint" }, "אין עדיין נתונים לשנה הזאת.")); return; }
  const m = await api<MonthView>("month", { month });
  if (!m.budget.has) { show(picker, el("p", { class: "hint" }, "אין עדיין תקציב לחודש הזה.")); return; }
  const list = el("div", { class: "list" });
  for (const b of m.budget.blocks) {
    list.append(budgetRow(b));
    for (const l of m.budget.labels.filter((x) => x.category === b.category)) list.append(budgetRow(l));
  }
  for (const l of m.budget.labels.filter((x) => !m.budget.blocks.some((b) => b.category === x.category))) list.append(budgetRow(l));
  show(picker, m.source === "db" ? el("p", { class: "hint" }, "חודש פתוח: מהחיובים שכבר נקלטו.") : "", list);
}

// ---- view 4: label trends ----
async function trendView(): Promise<void> {
  const y = await loadYear();
  const withData = y.blocks.filter((b) => b.labels.length);
  if (!withData.length) { show(yearPicker(), el("p", { class: "hint" }, "אין עדיין נתונים לשנה הזאת.")); return; }
  // Start on the first expense block: income and savings are in the list too, but rarely what a trend is asked for.
  const first = withData.find((b) => b.category !== "הכנסות" && b.category !== "השקעות וחסכונות") ?? withData[0]!;
  if (!trendPick || !withData.some((b) => b.category === trendPick!.category)) trendPick = { category: first.category, label: null };
  const pick = trendPick;
  const blockSelect = el("select", { "aria-label": "בלוק" });
  for (const b of withData) { const o = el("option", { value: b.category }, b.category); o.selected = b.category === pick.category; blockSelect.append(o); }
  blockSelect.addEventListener("change", () => { trendPick = { category: blockSelect.value, label: null }; go("trend"); });
  const labelSelect = el("select", { "aria-label": "שורה" }, el("option", { value: "" }, "כל הבלוק"));
  for (const l of withData.find((b) => b.category === pick.category)!.labels) { const o = el("option", { value: l }, l); o.selected = l === pick.label; labelSelect.append(o); }
  labelSelect.addEventListener("change", () => { trendPick = { category: pick.category, label: labelSelect.value || null }; go("trend"); });

  const t = await api<TrendView>("trend", { year: String(year), category: pick.category, label: pick.label });
  const box: Box = { width: 340, height: 180, pad: 18 };
  const now = t.points.map((p) => p.value);
  const before = t.points.map((p) => p.lastYear);
  const top = niceMax([...now, ...before]);
  const chart = svg("svg", { viewBox: `0 0 ${box.width} ${box.height + 16}`, class: "chart", role: "img", "aria-label": "מגמה לפי חודש" });
  chart.append(svg("line", { x1: box.pad, x2: box.width - box.pad, y1: box.height - box.pad, y2: box.height - box.pad, class: "axis" }));
  chart.append(topTick(box, top));
  ([[before, "line s3"], [now, "line s0"]] as const).forEach(([values, cls]) => {
    for (const run of lineRuns(values, box, top)) {
      chart.append(svg("polyline", { points: run.map((p) => `${p.x},${p.y}`).join(" "), class: cls }));
      for (const p of run) {
        const dot = svg("circle", { cx: p.x, cy: p.y, r: 3, class: cls.replace("line", "dot") });
        dot.append(svg("title", {}, `${monthName(t.points[p.index]!.month)}: ${shekels(p.value)}`));
        chart.append(dot);
      }
    }
  });
  t.points.forEach((p, i) => chart.append(svg("text", { x: slotX(i, 12, box), y: box.height + 4, class: "tick", "text-anchor": "middle" }, shortMonth(p.month))));
  const legend = el("div", { class: "legend" }, el("span", { class: "k s0" }, String(t.year)), el("span", { class: "k s3" }, String(t.year - 1)));
  const table = el("table", {}, el("tr", {}, el("th", {}, "חודש"), el("th", {}, String(t.year)), el("th", {}, String(t.year - 1))));
  for (const p of t.points) {
    if (p.value === null && p.lastYear === null) continue;
    table.append(el("tr", {}, el("td", {}, shortMonth(p.month)), el("td", {}, p.value === null ? "–" : shekels(p.value)), el("td", {}, p.lastYear === null ? "–" : shekels(p.lastYear))));
  }
  show(yearPicker(), el("div", { class: "picker" }, blockSelect, labelSelect), chart, legend, table);
}

// ---- start ----
function start(): void {
  if (!tg?.initData) { tabs.hidden = true; message("פתחו את הדשבורד מתוך הבוט בטלגרם."); return; }
  tg.ready();
  tg.expand();
  const names: Array<[Tab, string]> = [["year", "שנה"], ["month", "חודש"], ["budget", "תקציב"], ["trend", "מגמות"]];
  for (const [id, text] of names) {
    const b = el("button", { "data-tab": id }, text);
    b.addEventListener("click", () => go(id));
    tabs.append(b);
  }
  go("year");
}

start();

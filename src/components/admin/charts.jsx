"use client";

import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from "recharts";
import { date, money, number } from "@/lib/admin/format";

const palette = ["#758d4f", "#ea762d", "#247b80", "#d1ae75", "#193b32", "#a6a08c"];
const colors = { gross: "#e97832", net: "#247b80", refunded: "#a67152", paid: "#708748", pending: "#e97832", failed: "#9f5149", customers: "#247b80", requests: "#a67152" };
const labels = { gross: "Pendapatan kotor", net: "Estimasi bersih", refunded: "Refund", paid: "Dibayar", pending: "Menunggu", failed: "Gagal", customers: "Pelanggan", requests: "Permintaan refund" };
const rupiah = ["gross", "net", "refunded"];

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return <div className="ta-chart-tooltip"><strong>{date(label)}</strong>
    {payload.map(({ dataKey, value }) => <p key={dataKey}><span>{labels[dataKey]}</span><b>{rupiah.includes(dataKey) ? money(value) : number(value)}</b></p>)}
  </div>;
}

function axisValue(value, currency) {
  if (!currency || !value) return number(value);
  return value >= 1000000 ? number(value / 1000000) + "\u00A0jt" : number(value / 1000) + "\u00A0rb";
}

export function TrendChart({ data, series, bars = false, compact = false }) {
  const currency = series.some((key) => rupiah.includes(key));
  const axes = <>
    <CartesianGrid stroke="var(--ta-line)" vertical={false} strokeDasharray="3 5" />
    <XAxis dataKey="date" tickFormatter={(value) => date(value).split(" ").slice(0, 2).join(" ")} tick={{ fill: "var(--ta-muted)", fontSize: 11 }} tickLine={false} axisLine={false} />
    <YAxis width={53} tickFormatter={(value) => axisValue(value, currency)} tick={{ fill: "var(--ta-muted)", fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={currency} />
    <Tooltip content={<ChartTooltip />} />
    {series.length > 1 && <Legend formatter={(value) => labels[value]} iconSize={8} wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />}
  </>;
  const settings = { data, margin: { top: 10, right: 12, bottom: 0, left: 0 } };
  return <div className={compact ? "ta-chart ta-chart-short" : "ta-chart"} role="img" aria-label={"Grafik " + series.map((key) => labels[key]).join(", ")}>
    <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 450, height: compact ? 188 : 246 }}>
      {bars ? <BarChart {...settings}>{axes}{series.map((key) => <Bar key={key} dataKey={key} fill={colors[key]} radius={[4, 4, 0, 0]} isAnimationActive={false} />)}</BarChart>
        : <AreaChart {...settings}>{axes}{series.map((key) => <Area key={key} dataKey={key} type="monotone" stroke={colors[key]} fill={colors[key]} fillOpacity={.13}
          strokeWidth={2.3} dot={{ r: 3, fill: colors[key], strokeWidth: 0 }} activeDot={{ r: 5 }} isAnimationActive={false} />)}</AreaChart>}
    </ResponsiveContainer>
  </div>;
}

export function DonutChart({ items, noun }) {
  const total = items.reduce((sum, item) => sum + item.value, 0);
  return <div className="ta-donut-layout">
    <div className="ta-donut" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 166, height: 166 }}>
        <PieChart><Pie data={total ? items : [{ name: "Kosong", value: 1 }]} dataKey="value" nameKey="name" innerRadius="63%" outerRadius="90%" paddingAngle={2} stroke="none" isAnimationActive={false}>
          {(total ? items : [{ name: "Kosong" }]).map(({ name }, index) => <Cell key={name} fill={total ? palette[index % palette.length] : "var(--ta-line)"} />)}
        </Pie></PieChart>
      </ResponsiveContainer>
      <div className="ta-donut-center"><strong>{number(total)}</strong><small>{noun}</small></div>
    </div>
    <ul>{items.map(({ name, value }, index) => <li key={name}><i style={{ background: palette[index % palette.length] }} /><span>{name}</span>
      <b>{number(value)}</b><small>{total ? Math.round(value * 100 / total) : 0}%</small></li>)}</ul>
  </div>;
}

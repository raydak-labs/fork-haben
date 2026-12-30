import { ACCOUNTS, bareinnahmeAnteil, istNichtSteuerbareDirekteinnahme, istSphaerenEinnahme, kategorieAnteil, kategorieArt, section4Note } from "@haben/core";
import { and, asc, eq, gte, inArray, lt, notInArray, type SQL, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import type { RevenueSource } from "./vat-figures.ts";

/**
 * Direkt gebuchte Erlöse am Zahlungstag; steuerfreie Erlöse nach § 4 am Leistungstag (USt 1 E 2026, Zeile 23).
 * Die Gegenzeile einer aufgehobenen Zuordnung wirkt mit umgekehrtem Vorzeichen am Tag der Aufhebung (#782).
 */
export async function direktKategorieQuellen(q: Db | Tx, start: string, end: string): Promise<RevenueSource[]> {
  const revenue: RevenueSource[] = [];
  const direkterLeistungstag = sql<string | null>`case when ${schema.allocations.reversesId} is null then ${schema.allocations.serviceDate} end`;
  const direktTag = sql<string>`coalesce(${direkterLeistungstag}, ${schema.allocations.date}, ${schema.bankTransactions.bookingDate})`;
  const rows = await q
    .select({
      date: direktTag,
      transactionId: schema.allocations.transactionId,
      amount: schema.allocations.amount,
      category: schema.allocations.category,
      taxRate: schema.allocations.taxRate,
      taxExemption: schema.allocations.taxExemption,
      counterparty: schema.bankTransactions.counterpartyName,
    })
    .from(schema.allocations)
    .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.id, schema.allocations.transactionId))
    .where(and(eq(schema.allocations.kind, "kategorie"), gte(direktTag, start), lt(direktTag, end)));
  for (const r of rows) {
    // Nicht steuerbare Einnahme (#1131): kein Umsatz, keine Kennzahl (UStAE 1.3 Abs. 1)
    if (!r.category || r.taxRate === null || kategorieArt(r.category) !== "einnahme" || istNichtSteuerbareDirekteinnahme(r.category)) continue;
    const { base, tax } = kategorieAnteil({ kategorie: r.category, steuersatz: r.taxRate }, r.amount);
    revenue.push({
      type: "direkt",
      date: r.date,
      invoiceId: "",
      transactionId: r.transactionId,
      number: "Direkt gebucht",
      customer: r.counterparty,
      treatment: r.category === "steuerfrei" ? "steuerfrei" : r.taxRate === 0 ? "kleinunternehmer" : "regulaer",
      ...(r.taxExemption && {
        exemptionProvision: r.taxExemption.provision,
        ancillary: r.taxExemption.ancillary,
        exemptionReason: section4Note(r.taxExemption.provision) ?? undefined,
      }),
      rate: r.taxRate,
      base,
      tax,
    });
  }
  return revenue;
}

/**
 * Bareinnahmen ohne Rechnung im Kassenbuch (#276): am Tag der Bareinnahme, bei Ist wie bei Soll
 * (packages/core/src/bareinnahme.ts); der Storno mit umgekehrtem Vorzeichen an seinem Tag
 */
export async function bareinnahmeQuellen(q: Db | Tx, start: string, end: string): Promise<RevenueSource[]> {
  const revenue: RevenueSource[] = [];
  const rows = await q
    .select({
      id: schema.cashEntries.id,
      date: schema.cashEntries.date,
      amount: schema.cashEntries.amount,
      text: schema.cashEntries.text,
      treatment: schema.cashEntries.taxTreatment,
      rate: schema.cashEntries.taxRate,
    })
    .from(schema.cashEntries)
    .where(and(eq(schema.cashEntries.kind, "einnahme"), gte(schema.cashEntries.date, start), lt(schema.cashEntries.date, end)));
  for (const r of rows) {
    // Spende und Zuschuss (#3769) sind kein Umsatz, wie in direktKategorieQuellen
    if (!r.treatment || r.rate === null || istSphaerenEinnahme(r.treatment)) continue;
    const { base, tax } = bareinnahmeAnteil({ behandlung: r.treatment, steuersatz: r.rate }, r.amount);
    revenue.push({
      type: "kasse",
      date: r.date,
      invoiceId: "",
      cashEntryId: r.id,
      number: "Bareinnahme",
      customer: r.text,
      treatment: r.treatment,
      rate: r.rate,
      base,
      tax,
    });
  }
  return revenue;
}

const UST_19 = [ACCOUNTS.SKR03.ust[1900], ACCOUNTS.SKR04.ust[1900]];

/** Umsatzsteuer auf den Sachbezug aus den Lohnbuchungen; der Storno mit umgekehrtem Vorzeichen am selben Tag */
export async function sachbezugQuellen(q: Db | Tx, start: string, end: string): Promise<RevenueSource[]> {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const summe = (steuer: SQL) => sql<number>`coalesce(sum(${l.credit} - ${l.debit}) filter (where ${steuer}), 0)`.mapWith(Number);
  const rows = await q
    .select({ date: e.date, description: e.description, base: summe(notInArray(l.account, UST_19)), tax: summe(inArray(l.account, UST_19)) })
    .from(e)
    .innerJoin(l, eq(l.entryId, e.id))
    .where(and(eq(e.sourceType, "lohn"), eq(l.taxCode, "USt19"), gte(e.date, start), lt(e.date, end)))
    .groupBy(e.id)
    .orderBy(asc(e.date), asc(e.createdAt), asc(e.id));
  return rows.map(({ date, description, base, tax }) => ({
    type: "sachbezug",
    date,
    invoiceId: "",
    number: "Sachbezug",
    customer: description,
    treatment: "regulaer",
    rate: 1900,
    base,
    tax,
  }));
}

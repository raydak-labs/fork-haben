import { isDeepStrictEqual } from "node:util";
import {
  type Bundesland,
  istNachAustritt,
  laufendesEntgelt,
  lohnabrechnung,
  type LohnabrechnungEingabe,
  type LohnabrechnungErgebnis,
  monatsgrenzen,
  monatsname,
  inCents,
} from "@haben/core";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import type { PayslipMitarbeiter } from "../../db/schema.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { abrechnungPdf } from "./abrechnung-pdf.ts";
import {
  type Bezuege,
  bezuegeAus,
  bezuegeEingabe,
  einmalzahlungSchema,
  leistungSchema,
  type Lohnmonat,
  mitUebernommenen,
  NICHT_UEBERNOMMEN,
  uebernommeneLeistungen,
  type Zusatz,
} from "./bezuege.ts";
import { bucheAbrechnung, bucheStorno } from "./buchung.ts";
import { type Employee, fehlendeAngaben, hinweiseZuStammdaten, LohnError, payslipMitarbeiter } from "./employees.ts";
import { storeGeneratedPdf } from "../../erzeugtes-pdf.ts";

/*
 * Lohnabrechnung je Monat und Mitarbeiter: Entwurf rechnen (`lohnabrechnung` in @haben/core), prüfen, festschreiben
 * (gesperrt und versiegelt, mit PDF), stornieren. Nach einem Storno entsteht eine neue Abrechnung desselben Monats, die
 * auf die stornierte verweist; die stornierte bleibt unverändert (GoBD). Festschreiben bucht die Abrechnung ins Journal,
 * ein Storno die Gegenbuchung (buchung.ts).
 */

export type Payslip = typeof schema.payslips.$inferSelect;

const monthSchema = z.object({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) });

export const abrechnenSchema = monthSchema.extend({ zahltag: z.iso.date("Zahltag im Format JJJJ-MM-TT") });
export const entwurfSchema = z.object({
  id: z.uuid(),
  /** Entgelt dieses Monats in Cent; ohne Angabe das Monatsgehalt aus den Stammdaten */
  entgelt: inCents(z.number().int().min(1, "Entgelt fehlt").max(10_000_000_00)).nullable().default(null),
  /** Alle Einträge zusammen: Was fehlt, steht danach nicht mehr im Entwurf */
  einmalzahlung: einmalzahlungSchema.nullable().default(null),
  leistungen: z.array(leistungSchema).max(10).default([]),
});
export const nachAustrittSchema = abrechnenSchema.extend({ employeeId: z.uuid(), einmalzahlung: einmalzahlungSchema });
export const festschreibenSchema = z.object({ id: z.uuid() });
export const stornoSchema = z.object({ id: z.uuid(), grund: z.string().trim().max(500).default("") });

/** Bundesland der Betriebsstätte: Kirchensteuersatz und Pflegeversicherung in Sachsen */
async function bundesland(q: Db | Tx): Promise<Bundesland> {
  const company = await loadCompany(q);
  if (!company.bundesland) throw new LohnError("In den Firmendaten fehlt das Bundesland; davon hängen Kirchensteuer und Pflegeversicherung ab.");
  return company.bundesland;
}

/** Ein Gesellschafter-Geschäftsführer, dessen Statusfeststellung Versicherungspflicht ergeben hat, wird nicht ohne SV gerechnet */
function stammdatenFehler(m: PayslipMitarbeiter): string | null {
  if (m.lohn.art === "ggf" && m.statusfeststellung === "versicherungspflichtig") {
    return "Die Statusfeststellung hat Versicherungspflicht ergeben; der Mitarbeiter ist kein Gesellschafter-Geschäftsführer ohne SV-Pflicht.";
  }
  return null;
}

/** Rechnet den Monat für einen Mitarbeiter, ohne zu speichern */
export function berechne(
  e: Employee,
  year: number,
  month: number,
  land: Bundesland,
  mehr: Zusatz & Pick<LohnabrechnungEingabe, "entgelt"> = {},
): LohnabrechnungErgebnis & { mitarbeiter: PayslipMitarbeiter } {
  const mitarbeiter = payslipMitarbeiter(e);
  const fehler = stammdatenFehler(mitarbeiter);
  if (fehler) return { ok: false, grund: "ungueltig", meldung: fehler, mitarbeiter };
  const r = lohnabrechnung({
    jahr: year,
    monat: month,
    stammdaten: mitarbeiter.lohn,
    geburtsdatum: mitarbeiter.geburtsdatum,
    bundesland: land,
    ...mehr,
  });
  return r.ok ? { ...r, hinweise: [...hinweiseZuStammdaten(mitarbeiter), ...r.hinweise], mitarbeiter } : { ...r, mitarbeiter };
}

/** Rechnet einen Entwurf mit seinen Bezügen, ohne zu speichern */
async function berechneMitBezuegen(tx: Tx, e: Employee, m: Lohnmonat, land: Bundesland, entgelt: number, bezuege: Bezuege) {
  const { eingabe, hinweise } = await bezuegeEingabe(tx, e, m, entgelt, bezuege);
  const r = berechne(e, m.year, m.month, land, { ...eingabe, entgelt });
  return r.ok ? { ...r, hinweise: [...r.hinweise, ...hinweise] } : r;
}

/** Rechnet einen Monat ohne Abrechnung mit dem, was sein Entwurf aus der vorigen übernimmt, ohne zu speichern */
export async function berechneMitUebernommenen(q: Db | Tx, e: Employee, year: number, month: number, land: Bundesland, mehr: Pick<Zusatz, "zahltag"> = {}) {
  const uebernommen = await uebernommeneLeistungen(q, e.id, year, month);
  return mitUebernommenen(uebernommen, (leistungen) => berechne(e, year, month, land, { ...mehr, leistungen }));
}

const gehaltImMonat = (e: Employee, year: number, month: number) => (istNachAustritt(e.austritt, year, month) ? 0 : e.monatsgehalt);

/** Spalten einer Abrechnung aus dem Ergebnis der Rechnung */
function werte(r: Extract<ReturnType<typeof berechne>, { ok: true }>) {
  return {
    mitarbeiter: r.mitarbeiter,
    bestandteile: r.bestandteile,
    brutto: r.brutto,
    steuerBrutto: r.steuerBrutto,
    svBrutto: r.svBrutto,
    pauschalBrutto: r.pauschalBrutto,
    lohnsteuer: r.lohnsteuer,
    soli: r.soli,
    kirchensteuer: r.kirchensteuer,
    svArbeitnehmer: r.sv.arbeitnehmer,
    svArbeitgeber: r.sv.arbeitgeber,
    pauschsteuer: r.sv.pauschsteuer,
    sv: r.sv,
    netto: r.netto,
    auszahlung: r.auszahlung,
    steuertage: r.steuertage,
    svTage: r.svTage,
    stufe: r.stufe,
    gegenpruefen: false,
    hinweise: r.hinweise,
  };
}

/** Mitarbeiter, die im Monat beschäftigt sind */
export async function beschaeftigteImMonat(year: number, month: number, q: Db | Tx, forUpdate = false): Promise<Employee[]> {
  const { erster, letzter } = monatsgrenzen(year, month);
  const query = q
    .select()
    .from(schema.employees)
    .where(and(lte(schema.employees.eintritt, letzter), or(isNull(schema.employees.austritt), gte(schema.employees.austritt, erster))))
    .orderBy(asc(schema.employees.personalnummer));
  return forUpdate ? query.for("update") : query;
}

export async function payslipsImMonat(year: number, month: number, q: Db | Tx) {
  const rows = await q
    .select({ p: schema.payslips, storno: schema.payslipCancellations })
    .from(schema.payslips)
    .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, schema.payslips.id))
    .where(and(eq(schema.payslips.year, year), eq(schema.payslips.month, month)))
    .orderBy(asc(schema.payslips.createdAt));
  return rows.map((r) => ({ ...r.p, storno: r.storno }));
}

export type PayslipMitStorno = Awaited<ReturnType<typeof payslipsImMonat>>[number];

/** Die nicht stornierte Abrechnung des Mitarbeiters im Monat und die zuletzt stornierte ohne neue Abrechnung */
export function stand(payslips: PayslipMitStorno[]) {
  const aktiv = payslips.find((p) => !p.storno && (p.stufe !== "C" || p.lockedAt)) ?? null;
  const ersetzt = new Set(payslips.map((p) => p.replacesId).filter(Boolean));
  const offenStorniert = payslips.filter((p) => p.storno && !ersetzt.has(p.id)).at(-1) ?? null;
  return { aktiv, offenStorniert };
}

/** Stammdaten seit dem Entwurf geändert: der Entwurf ist neu zu rechnen, bevor er festgeschrieben wird */
export function veraltet(p: Payslip, e: Employee): boolean {
  // jsonb ordnet die Schlüssel neu; verglichen wird der Inhalt
  return !isDeepStrictEqual(p.mitarbeiter, payslipMitarbeiter(e));
}

/**
 * Der Entwurf hat die Werte, die die Rechnung jetzt mit seinem Entgelt ergibt. Das Bundesland der Firma (Kirchensteuer,
 * Pflegeversicherung in Sachsen) steht nicht in der Abrechnung; ändert es sich nach dem Entwurf oder rechnet Haben nach
 * einem Update anders, fiele das sonst nicht auf.
 */
function wieGerechnet(p: Payslip, r: Extract<ReturnType<typeof berechne>, { ok: true }>): boolean {
  const gespeichert = { ...p, hinweise: p.hinweise.filter((h) => !h.startsWith(NICHT_UEBERNOMMEN)) };
  return Object.entries(werte(r)).every(([k, v]) => isDeepStrictEqual(gespeichert[k as keyof Payslip], v));
}

/** Lohnläufe mit eingetragenem Zahltag */
export async function lohnlaeufe(q: Db | Tx) {
  const { year: jahr, month: monat, zahltag } = schema.payrollRuns;
  return q
    .select({ jahr, monat, zahltag: sql<string>`${zahltag}` })
    .from(schema.payrollRuns)
    .where(isNotNull(zahltag));
}

/** Lohnlauf des Monats; legt ihn an oder setzt einen geänderten Zahltag. Ohne Zahltag bleibt seiner. */
async function lohnlauf(tx: Tx, year: number, month: number, zahltag: string | null): Promise<string> {
  const [run] = await tx
    .select()
    .from(schema.payrollRuns)
    .where(and(eq(schema.payrollRuns.year, year), eq(schema.payrollRuns.month, month)))
    .for("update");
  if (run) {
    if (zahltag !== null && run.zahltag !== zahltag) await tx.update(schema.payrollRuns).set({ zahltag }).where(eq(schema.payrollRuns.id, run.id));
    return run.id;
  }
  const [neu] = await tx.insert(schema.payrollRuns).values({ year, month, zahltag }).onConflictDoNothing().returning({ id: schema.payrollRuns.id });
  // Ohne Zeile hat ihn gerade ein gleichzeitiger Vorgang angelegt
  return neu ? neu.id : lohnlauf(tx, year, month, zahltag);
}

/**
 * Rechnet den Monat für die Stufen A und B ohne aktive Abrechnung und legt Entwürfe an, mit den monatlichen Leistungen
 * der vorigen Abrechnung. Wer sich nicht rechnen lässt,
 * steht mit dem Grund in `fehler`; für ihn entsteht nichts.
 */
export async function abrechnen(actor: string, input: z.input<typeof abrechnenSchema>) {
  const { year, month, zahltag } = abrechnenSchema.parse(input);
  return withActor(actor, async (tx) => {
    // Zuerst die Zeilen sperren, dann schreiben (Reihenfolge der Sperren, docs/architektur-ablauf.md)
    const alle = await beschaeftigteImMonat(year, month, tx, true);
    const employees = alle.filter((e) => e.art !== "beschaeftigt");
    if (alle.length && !employees.length)
      throw new LohnError("Keine intern abzurechnenden Mitarbeiter im Monat. Sozialversicherungspflichtig Beschäftigte bitte extern abrechnen.");
    const land = await bundesland(tx);
    const payslips = await payslipsImMonat(year, month, tx);
    const runId = await lohnlauf(tx, year, month, zahltag);
    // Ein geänderter Zahltag gilt auch für die bearbeitbaren Entwürfe des Monats
    await tx
      .update(schema.payslips)
      .set({ zahltag, updatedAt: new Date() })
      .where(
        and(
          eq(schema.payslips.year, year),
          eq(schema.payslips.month, month),
          isNull(schema.payslips.lockedAt),
          ne(schema.payslips.stufe, "C"),
          // Nach einem früheren Wechsel zu C bleibt auch der alte Minijob-Entwurf beim damaligen Zahltag.
          inArray(
            schema.payslips.employeeId,
            employees.map((e) => e.id),
          ),
          sql`${schema.payslips.zahltag} <> ${zahltag}`,
        ),
      );
    const fehler: { name: string; meldung: string }[] = [];
    let angelegt = 0;
    for (const e of employees) {
      const { aktiv, offenStorniert } = stand(payslips.filter((p) => p.employeeId === e.id));
      if (aktiv) continue;
      const { ergebnis: r, hinweise } = await berechneMitUebernommenen(tx, e, year, month, land, { zahltag });
      if (!r.ok) {
        fehler.push({ name: `${e.vorname} ${e.nachname}`, meldung: r.meldung });
        continue;
      }
      const spalten = werte({ ...r, hinweise: [...r.hinweise, ...hinweise] });
      await tx.insert(schema.payslips).values({ runId, employeeId: e.id, year, month, zahltag, replacesId: offenStorniert?.id ?? null, ...spalten });
      angelegt += 1;
    }
    return { angelegt, fehler };
  });
}

/**
 * Entwurf nur mit einer Einmalzahlung für einen Gesellschafter-Geschäftsführer, dessen Beschäftigung vor dem Monat geendet
 * hat; „Monat abrechnen“ erfasst ihn nicht. Der Zahltag gilt nur für diese Abrechnung, nicht für den Lohnlauf der anderen.
 */
export async function einmalzahlungNachAustritt(actor: string, input: z.input<typeof nachAustrittSchema>): Promise<void> {
  const { employeeId, year, month, zahltag, einmalzahlung } = nachAustrittSchema.parse(input);
  await withActor(actor, async (tx) => {
    const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, employeeId)).for("update");
    if (!e) throw new LohnError("Den Mitarbeiter gibt es nicht.");
    if (!istNachAustritt(e.austritt, year, month)) {
      throw new LohnError(`${e.vorname} ${e.nachname} ist im ${monatsname(year, month)} beschäftigt. Trag die Einmalzahlung im Entwurf des Monats ein.`);
    }
    const { aktiv, offenStorniert } = stand((await payslipsImMonat(year, month, tx)).filter((p) => p.employeeId === e.id));
    if (aktiv) throw new LohnError("Für den Monat gibt es schon eine Abrechnung.");
    const r = await berechneMitBezuegen(tx, e, { id: null, year, month, zahltag }, await bundesland(tx), 0, { einmalzahlung, leistungen: [] });
    if (!r.ok) throw new LohnError(r.meldung);
    const runId = await lohnlauf(tx, year, month, null);
    await tx.insert(schema.payslips).values({ runId, employeeId: e.id, year, month, zahltag, replacesId: offenStorniert?.id ?? null, ...werte(r) });
  });
}

/** Entwurf sperren; ein festgeschriebener ist nicht zu ändern */
async function entwurfZumAendern(tx: Tx, id: string): Promise<{ p: Payslip; e: Employee }> {
  const [p] = await tx.select().from(schema.payslips).where(eq(schema.payslips.id, id)).for("update");
  if (!p) throw new LohnError("Die Abrechnung gibt es nicht.");
  if (p.stufe === "C") throw new LohnError("Abrechnungen der Stufe C sind nur noch lesbar.");
  if (p.lockedAt) throw new LohnError("Die Abrechnung ist festgeschrieben; korrigieren geht nur mit Storno.");
  const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, p.employeeId)).for("update");
  return { p, e: e! };
}

/** Rechnet einen Entwurf mit den aktuellen Stammdaten neu, auf Wunsch mit anderem Entgelt, einer Einmalzahlung und Leistungen */
export async function entwurfNeuBerechnen(actor: string, input: z.input<typeof entwurfSchema>): Promise<{ auszahlung: number }> {
  const { id, entgelt, ...bezuege } = entwurfSchema.parse(input);
  return withActor(actor, async (tx) => {
    const { p, e } = await entwurfZumAendern(tx, id);
    const r = await berechneMitBezuegen(tx, e, p, await bundesland(tx), entgelt ?? gehaltImMonat(e, p.year, p.month), bezuege);
    if (!r.ok) throw new LohnError(r.meldung);
    await tx
      .update(schema.payslips)
      .set({ ...werte(r), updatedAt: new Date() })
      .where(eq(schema.payslips.id, id));
    return { auszahlung: r.auszahlung };
  });
}

export async function entwurfLoeschen(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await entwurfZumAendern(tx, id);
    await tx.delete(schema.payslips).where(eq(schema.payslips.id, id));
  });
}

/**
 * Schreibt einen Entwurf fest: mit PDF, danach gesperrt und versiegelt (Trigger aus 0127), und bucht ihn. Abgelehnt, wenn
 * Angaben für die Entgeltbescheinigung fehlen, die Stammdaten seit dem Entwurf geändert sind oder sich die Abrechnung nicht buchen lässt.
 */
export async function festschreiben(actor: string, input: z.input<typeof festschreibenSchema>, heute: string): Promise<void> {
  const { id } = festschreibenSchema.parse(input);
  await withActor(actor, async (tx) => {
    const { p, e } = await entwurfZumAendern(tx, id);
    if (veraltet(p, e)) throw new LohnError("Die Stammdaten haben sich seit dem Entwurf geändert. Den Entwurf neu berechnen und prüfen.");
    const r = await berechneMitBezuegen(tx, e, p, await bundesland(tx), laufendesEntgelt(p.bestandteile), bezuegeAus(p.bestandteile));
    if (!r.ok) throw new LohnError(r.meldung);
    if (!wieGerechnet(p, r)) {
      throw new LohnError(
        "Haben rechnet inzwischen ein anderes Ergebnis, etwa wegen eines anderen Bundeslands, der anderen Abrechnungen des Jahres oder nach einem Update. Den Entwurf neu berechnen und prüfen.",
      );
    }
    const fehlt = fehlendeAngaben(p.mitarbeiter);
    if (fehlt.length > 0) throw new LohnError(`Für die Entgeltbescheinigung fehlt: ${fehlt.join(", ")}.`);
    const pdf = await abrechnungPdf(p, { entwurf: false, heute, q: tx });
    await tx
      .update(schema.payslips)
      .set({ sha256: await storeGeneratedPdf(tx, pdf), lockedAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.payslips.id, id));
    await bucheAbrechnung(tx, p);
  });
}

/**
 * Storniert eine festgeschriebene Abrechnung und legt, wenn sich der Monat mit den aktuellen Stammdaten rechnen lässt,
 * gleich den Entwurf der neuen Abrechnung an: mit dem Monatsgehalt und den übrigen Bezügen der stornierten. Gibt dessen id zurück, sonst null mit dem Grund.
 */
export async function stornieren(
  actor: string,
  input: z.input<typeof stornoSchema>,
  heute: string,
): Promise<{ entwurf: string | null; meldung: string | null }> {
  const { id, grund } = stornoSchema.parse(input);
  return withActor(actor, async (tx) => {
    const [p] = await tx.select().from(schema.payslips).where(eq(schema.payslips.id, id)).for("update");
    if (!p) throw new LohnError("Die Abrechnung gibt es nicht.");
    if (p.stufe === "C") throw new LohnError("Abrechnungen der Stufe C sind nur noch lesbar.");
    if (!p.lockedAt) throw new LohnError("Ein Entwurf wird nicht storniert, sondern gelöscht oder neu berechnet.");
    const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, p.employeeId)).for("update");
    const [schon] = await tx.select().from(schema.payslipCancellations).where(eq(schema.payslipCancellations.payslipId, id));
    if (schon) throw new LohnError("Die Abrechnung ist schon storniert.");
    const land = await bundesland(tx);
    await tx.insert(schema.payslipCancellations).values({ payslipId: id, date: heute, reason: grund });
    await bucheStorno(tx, p, heute);
    const r = await berechneMitBezuegen(tx, e!, p, land, gehaltImMonat(e!, p.year, p.month), bezuegeAus(p.bestandteile));
    if (!r.ok) return { entwurf: null, meldung: r.meldung };
    const [neu] = await tx
      .insert(schema.payslips)
      .values({ runId: p.runId, employeeId: p.employeeId, year: p.year, month: p.month, zahltag: p.zahltag, replacesId: p.id, ...werte(r) })
      .returning({ id: schema.payslips.id });
    return { entwurf: neu!.id, meldung: null };
  });
}

/** Festgeschriebene Abrechnungen eines Mitarbeiters im Jahr, mit Storno, nach Monat */
export async function abrechnungenDesJahres(employeeId: string, year: number, q: Db | Tx = db) {
  const rows = await q
    .select({ p: schema.payslips, storno: schema.payslipCancellations })
    .from(schema.payslips)
    .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, schema.payslips.id))
    .where(and(eq(schema.payslips.employeeId, employeeId), eq(schema.payslips.year, year), sql`${schema.payslips.lockedAt} is not null`))
    .orderBy(asc(schema.payslips.month), asc(schema.payslips.createdAt));
  return rows.map((r) => ({ ...r.p, storno: r.storno }));
}

export async function getPayslip(id: string, q: Db | Tx = db): Promise<Payslip | null> {
  const [row] = await q.select().from(schema.payslips).where(eq(schema.payslips.id, id));
  return row ?? null;
}

import {
  type Bestandteil,
  dienstwagenMonatswert,
  EINMALZAHLUNGEN,
  einmalzahlungAus,
  formatEuro,
  inCents,
  type Leistung,
  type LeistungEingabe,
  leistungVon,
  type LohnabrechnungEingabe,
  monatsgrenzen,
  monatsname,
  voraussichtlicherJahresarbeitslohn,
  wiederkehrendeLeistungen,
} from "@haben/core";
import { and, desc, eq, isNull, lt, ne, or } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "../../db/index.ts";
import type { Employee } from "./employees.ts";

/*
 * Bezüge neben dem laufenden Entgelt: Was der Nutzer am Entwurf einträgt, ergänzt um das, was Haben aus den anderen
 * Abrechnungen des Jahres weiß. Gespeichert ist beides nur in den Bestandteilen der Abrechnung.
 */

const cent = inCents(z.number().int().min(1).max(10_000_000_00));

export const einmalzahlungSchema = z.object({
  art: z.enum(Object.keys(EINMALZAHLUNGEN) as [keyof typeof EINMALZAHLUNGEN]),
  bezeichnung: z.string().trim().min(1, "Die Einmalzahlung braucht eine Bezeichnung.").max(80),
  betrag: cent,
  /** Voraussichtlicher Jahresarbeitslohn ohne die Einmalzahlung; null: Haben schlägt ihn vor */
  jahresarbeitslohn: inCents(z.number().int().min(0).max(100_000_000_00)).nullable().default(null),
});

/** Was der Nutzer zu einer Leistung einträgt; den Rest von `LeistungEingabe` ergänzt Haben */
export const leistungSchema = z.discriminatedUnion("art", [
  z.object({ art: z.literal("internet"), betrag: cent }),
  z.object({ art: z.literal("gutschein"), betrag: cent }),
  z.object({ art: z.literal("erholung"), betrag: cent }),
  z.object({
    art: z.literal("essen"),
    mahlzeiten: z.number().int().min(1).max(31),
    zuschuss: cent,
    eigenanteil: inCents(z.number().int().min(0).max(1_000_00)).default(0),
  }),
]);

type LeistungEintrag = z.output<typeof leistungSchema>;

export interface Bezuege {
  einmalzahlung: z.output<typeof einmalzahlungSchema> | null;
  leistungen: LeistungEintrag[];
}

function eintragAus({ art, essen }: Leistung, betrag: number): LeistungEintrag {
  if (art !== "essen") return { art, betrag };
  if (!essen) throw new Error("Essenszuschuss ohne Mahlzeiten");
  return { art, ...essen };
}

/** Die Bezüge einer gespeicherten Abrechnung, wie sie eingetragen wurden */
export function bezuegeAus(bestandteile: readonly Bestandteil[]): Bezuege {
  const e = einmalzahlungAus(bestandteile);
  return {
    einmalzahlung: e ? { art: e.art, bezeichnung: e.bezeichnung, betrag: e.betrag, jahresarbeitslohn: e.geschaetzt ? null : e.jahresarbeitslohn } : null,
    leistungen: bestandteile.flatMap((b) => (b.leistung ? [eintragAus(b.leistung, b.betrag)] : [])),
  };
}

/** Der Monat, für den gerechnet wird; `id` ist die Abrechnung selbst, die beim Blick auf das Jahr nicht mitzählt */
export interface Lohnmonat {
  id: string;
  year: number;
  month: number;
  zahltag: string;
}

async function andereAbrechnungen(tx: Tx, employeeId: string, m: Lohnmonat) {
  const p = schema.payslips;
  return tx
    .select({ monat: p.month, bestandteile: p.bestandteile })
    .from(p)
    .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, p.id))
    .where(and(eq(p.employeeId, employeeId), eq(p.year, m.year), ne(p.id, m.id), isNull(schema.payslipCancellations.id)));
}

/** Monate des Jahres, in denen der Mitarbeiter beschäftigt ist, auch nur für einen Teil */
function beschaeftigt(e: Employee, year: number): number[] {
  return Array.from({ length: 12 }, (_, i) => i + 1).filter((monat) => {
    const { erster, letzter } = monatsgrenzen(year, monat);
    return e.eintritt <= letzter && (e.austritt === null || e.austritt >= erster);
  });
}

export type Zusatz = Pick<LohnabrechnungEingabe, "zahltag" | "einmalzahlung" | "leistungen">;
type AndereAbrechnung = Awaited<ReturnType<typeof andereAbrechnungen>>[number];

/** Eingaben der Rechnung aus den eingetragenen Bezügen, mit Hinweisen zu dem, was Haben dabei angenommen hat */
export async function bezuegeEingabe(tx: Tx, e: Employee, m: Lohnmonat, entgelt: number, bezuege: Bezuege): Promise<{ eingabe: Zusatz; hinweise: string[] }> {
  const abrechnungen = await andereAbrechnungen(tx, e.id, m);
  const erholungBisher = abrechnungen.reduce((s, a) => s + leistungVon(a.bestandteile, "erholung"), 0);
  const leistungen = bezuege.leistungen.map((l) => (l.art === "erholung" ? { ...l, bisher: erholungBisher } : l));
  const { einmalzahlung, hinweise } = einmalzahlungEingabe(e, m, entgelt, bezuege.einmalzahlung, abrechnungen);
  return { eingabe: { zahltag: m.zahltag, leistungen, ...(einmalzahlung ? { einmalzahlung } : {}) }, hinweise };
}

function einmalzahlungEingabe(
  e: Employee,
  m: Lohnmonat,
  entgelt: number,
  z: Bezuege["einmalzahlung"],
  abrechnungen: AndereAbrechnung[],
): Pick<Zusatz, "einmalzahlung"> & { hinweise: string[] } {
  if (!z) return { hinweise: [] };
  if (z.jahresarbeitslohn !== null) return { einmalzahlung: { ...z, jahresarbeitslohn: z.jahresarbeitslohn, geschaetzt: false }, hinweise: [] };
  const { betrag, ohneAbrechnung } = voraussichtlicherJahresarbeitslohn({
    monat: m.month,
    entgelt,
    monatsgehalt: e.monatsgehalt,
    sachbezugIm: (monat) => dienstwagenMonatswert(e.dienstwagen, monatsgrenzen(m.year, monat)),
    beschaeftigt: beschaeftigt(e, m.year),
    abrechnungen,
  });
  const hinweise = [
    `Voraussichtlicher Jahresarbeitslohn ohne ${z.bezeichnung}: ${formatEuro(betrag)}, aus den Abrechnungen ${m.year} und dem Monatsgehalt für die übrigen Monate.`,
    ...(ohneAbrechnung.length > 0
      ? [
          `Ohne Abrechnung in Haben und deshalb mit dem Monatsgehalt gezählt: ${ohneAbrechnung.map((monat) => monatsname(m.year, monat)).join(", ")}. War der Lohn dort anders, trag den Jahresarbeitslohn selbst ein.`,
        ]
      : []),
    ...(e.eintritt > monatsgrenzen(m.year, 1).erster
      ? [`Eintritt im Jahr ${m.year}: Arbeitslohn aus einem früheren Dienstverhältnis des Jahres kennt Haben nicht (§ 39b Abs. 3 EStG).`]
      : []),
  ];
  return { einmalzahlung: { ...z, jahresarbeitslohn: betrag, geschaetzt: true }, hinweise };
}

/** Leistungen, die ein neuer Entwurf aus der letzten Abrechnung davor übernimmt */
export async function uebernommeneLeistungen(tx: Tx, employeeId: string, year: number, month: number): Promise<LeistungEingabe[]> {
  const p = schema.payslips;
  const [vorher] = await tx
    .select({ bestandteile: p.bestandteile })
    .from(p)
    .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, p.id))
    .where(and(eq(p.employeeId, employeeId), isNull(schema.payslipCancellations.id), or(lt(p.year, year), and(eq(p.year, year), lt(p.month, month)))))
    .orderBy(desc(p.year), desc(p.month))
    .limit(1);
  return vorher ? wiederkehrendeLeistungen(vorher.bestandteile) : [];
}

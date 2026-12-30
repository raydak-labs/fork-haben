import {
  type Bestandteil,
  dienstwagenMonatswert,
  EINMALZAHLUNGEN,
  einmalzahlungAus,
  formatEuro,
  inCents,
  istNachAustritt,
  type Leistung,
  type LeistungEingabe,
  leistungVon,
  type LohnabrechnungEingabe,
  type LohnabrechnungErgebnis,
  monatsgrenzen,
  monatsname,
  voraussichtlicherJahresarbeitslohn,
  wiederkehrendeLeistungen,
} from "@haben/core";
import { and, desc, eq, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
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

/** Der Monat, für den gerechnet wird; `id` ist die Abrechnung selbst, die beim Blick auf das Jahr nicht mitzählt, null vor dem Anlegen */
export interface Lohnmonat {
  id: string | null;
  year: number;
  month: number;
  zahltag: string;
}

/** Für Auswertungen zählen frühere Abrechnungen der Stufe C erst ab der Festschreibung. */
export function ohneAlteEntwuerfe() {
  const p = schema.payslips;
  return or(isNotNull(p.lockedAt), ne(p.stufe, "C"));
}

async function andereAbrechnungen(tx: Tx, employeeId: string, m: Lohnmonat) {
  const p = schema.payslips;
  return tx
    .select({ monat: p.month, bestandteile: p.bestandteile })
    .from(p)
    .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, p.id))
    .where(
      and(
        eq(p.employeeId, employeeId),
        eq(p.year, m.year),
        m.id === null ? undefined : ne(p.id, m.id),
        isNull(schema.payslipCancellations.id),
        ohneAlteEntwuerfe(),
      ),
    );
}

/** Monate des Jahres mit Lohn: beschäftigt, auch nur für einen Teil (`teilweise`), und nicht als ruhend vermerkt */
function monateMitLohn(e: Employee, year: number): { monat: number; teilweise: boolean }[] {
  return Array.from({ length: 12 }, (_, i) => i + 1).flatMap((monat) => {
    const { erster, letzter } = monatsgrenzen(year, monat);
    const kennung = erster.slice(0, 7);
    const ruhend = e.lohnVermerke.some((v) => v.grund === "ruhend" && v.von <= kennung && (v.bis === null || kennung <= v.bis));
    if (ruhend || e.eintritt > letzter || (e.austritt !== null && e.austritt < erster)) return [];
    return [{ monat, teilweise: e.eintritt > erster || (e.austritt !== null && e.austritt < letzter) }];
  });
}

/** Sachbezug Dienstwagen eines Monats nach den Stammdaten; mit der Beschäftigung endet auch ein Wagen ohne eingetragenes Ende */
const dienstwagenIm = (e: Employee, year: number, monat: number) =>
  istNachAustritt(e.austritt, year, monat) ? 0 : dienstwagenMonatswert(e.dienstwagen, monatsgrenzen(year, monat));

const monatsliste = (year: number, monate: readonly number[]) => monate.map((monat) => monatsname(year, monat)).join(", ");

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

/** Der schon abgerechnete Lohn des Jahres gehört immer zum Jahresarbeitslohn (R 39b.6 LStR) */
function zuNiedrig(jahresarbeitslohn: number, e: Employee, m: Lohnmonat, entgelt: number, abrechnungen: AndereAbrechnung[]): string[] {
  const monate = abrechnungen.map((a) => a.monat).filter((monat) => monat < m.month);
  const { betrag } = voraussichtlicherJahresarbeitslohn({
    monat: m.month,
    entgelt,
    monatsgehalt: 0,
    sachbezugIm: (monat) => dienstwagenIm(e, m.year, monat),
    beschaeftigt: [...monate, m.month],
    abrechnungen,
  });
  return jahresarbeitslohn < betrag
    ? [
        `Der eingetragene Jahresarbeitslohn von ${formatEuro(jahresarbeitslohn)} ist kleiner als der Lohn, den Haben ${m.year} schon abgerechnet hat (${formatEuro(betrag)}). Die Lohnsteuer ist dann zu niedrig.`,
      ]
    : [];
}

function einmalzahlungEingabe(
  e: Employee,
  m: Lohnmonat,
  entgelt: number,
  z: Bezuege["einmalzahlung"],
  abrechnungen: AndereAbrechnung[],
): Pick<Zusatz, "einmalzahlung"> & { hinweise: string[] } {
  if (!z) return { hinweise: [] };
  if (z.jahresarbeitslohn !== null) {
    const { jahresarbeitslohn } = z;
    return { einmalzahlung: { ...z, jahresarbeitslohn, geschaetzt: false }, hinweise: zuNiedrig(jahresarbeitslohn, e, m, entgelt, abrechnungen) };
  }
  const monate = monateMitLohn(e, m.year);
  const { betrag, ohneAbrechnung } = voraussichtlicherJahresarbeitslohn({
    monat: m.month,
    entgelt,
    monatsgehalt: e.monatsgehalt,
    sachbezugIm: (monat) => dienstwagenIm(e, m.year, monat),
    beschaeftigt: monate.map(({ monat }) => monat),
    abrechnungen,
  });
  const teilmonate = monate.flatMap(({ monat, teilweise }) => (teilweise && !abrechnungen.some((a) => a.monat === monat) ? [monat] : []));
  const hinweise = [
    `Voraussichtlicher Jahresarbeitslohn ohne ${z.bezeichnung}: ${formatEuro(betrag)}, aus den Abrechnungen ${m.year} und dem Monatsgehalt für die übrigen Monate.`,
    ...(ohneAbrechnung.length > 0
      ? [
          `Ohne Abrechnung in Haben und deshalb mit dem Monatsgehalt gezählt: ${monatsliste(m.year, ohneAbrechnung)}. War der Lohn dort anders, trag den Jahresarbeitslohn selbst ein.`,
        ]
      : []),
    ...(teilmonate.length > 0
      ? [`Teilmonat und trotzdem mit dem vollen Monatsgehalt gezählt: ${monatsliste(m.year, teilmonate)}. Trag den Jahresarbeitslohn selbst ein.`]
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
    .where(
      and(
        eq(p.employeeId, employeeId),
        isNull(schema.payslipCancellations.id),
        ohneAlteEntwuerfe(),
        or(lt(p.year, year), and(eq(p.year, year), lt(p.month, month))),
      ),
    )
    .orderBy(desc(p.year), desc(p.month))
    .limit(1);
  return vorher ? wiederkehrendeLeistungen(vorher.bestandteile) : [];
}

/** Beginn eines Hinweises, der nur beim Anlegen entsteht; ein Neuberechnen ohne die Leistung hat ihn nicht */
export const NICHT_UEBERNOMMEN = "Aus der vorigen Abrechnung nicht übernommen: ";

/**
 * Rechnet mit den übernommenen Leistungen. Was nach einer Änderung der Stammdaten nicht mehr geht (etwa pauschal versteuerte
 * mit Kirchensteuerpflicht), fällt mit einem Hinweis weg, statt den Entwurf zu verhindern: Nur dort ließe es sich entfernen.
 */
export function mitUebernommenen<R extends LohnabrechnungErgebnis>(
  leistungen: readonly LeistungEingabe[],
  rechne: (leistungen: readonly LeistungEingabe[]) => R,
): { ergebnis: R; hinweise: string[] } {
  const einzeln = leistungen.map((l) => ({ l, r: rechne([l]) }));
  return {
    ergebnis: rechne(einzeln.flatMap(({ l, r }) => (r.ok ? [l] : []))),
    hinweise: einzeln.flatMap(({ r }) => (r.ok ? [] : [`${NICHT_UEBERNOMMEN}${r.meldung}`])),
  };
}

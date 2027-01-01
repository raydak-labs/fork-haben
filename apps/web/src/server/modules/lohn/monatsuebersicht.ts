import { istNachAustritt, monatsgrenzen, monatsname } from "@haben/core";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { gebuchteAbrechnungen } from "./buchung.ts";
import { fehlendeAngaben } from "./employees.ts";
import { berechneMitUebernommenen, beschaeftigteImMonat, payslipsImMonat, stand, veraltet } from "./payroll.ts";

/**
 * Übersicht eines Monats: je beschäftigtem Mitarbeiter (und jedem mit Abrechnung im Monat) die Abrechnungen, und wo
 * keine aktive besteht, was die Rechnung jetzt ergäbe oder warum sie nicht geht
 */
export async function monatsuebersicht(year: number, month: number) {
  const [company, employees, payslips, [run], ausgeschieden] = await Promise.all([
    loadCompany(),
    beschaeftigteImMonat(year, month, db),
    payslipsImMonat(year, month, db),
    db
      .select()
      .from(schema.payrollRuns)
      .where(and(eq(schema.payrollRuns.year, year), eq(schema.payrollRuns.month, month))),
    db
      .select()
      .from(schema.employees)
      .where(and(eq(schema.employees.art, "ggf"), lt(schema.employees.austritt, monatsgrenzen(year, month).erster)))
      .orderBy(asc(schema.employees.personalnummer)),
  ]);
  // Auch wer nicht mehr beschäftigt ist, aber im Monat eine Abrechnung hat
  const ids = new Set([...employees.map((e) => e.id), ...payslips.map((p) => p.employeeId)]);
  const alle =
    ids.size > employees.length
      ? await db
          .select()
          .from(schema.employees)
          .where(inArray(schema.employees.id, [...ids]))
      : employees;
  const gebucht = await gebuchteAbrechnungen(payslips.map((p) => p.id));
  const zeilen = await Promise.all(
    alle
      .sort((a, b) => a.personalnummer - b.personalnummer)
      .map(async (e) => {
        const eigene = payslips.filter((p) => p.employeeId === e.id);
        const { aktiv } = stand(eigene);
        const vorschau =
          aktiv || e.art === "beschaeftigt" || istNachAustritt(e.austritt, year, month)
            ? null
            : company.bundesland
              ? (await berechneMitUebernommenen(db, e, year, month, company.bundesland)).ergebnis
              : null;
        return {
          employee: { id: e.id, personalnummer: e.personalnummer, name: `${e.vorname} ${e.nachname}`, art: e.art },
          hatAktiveAbrechnung: Boolean(aktiv),
          payslips: eigene.map((p) => ({
            ...p,
            pdf: undefined,
            fehlend: p.stufe === "C" ? [] : fehlendeAngaben(p.mitarbeiter),
            veraltet: p.stufe !== "C" && !p.lockedAt && veraltet(p, e),
            gebucht: gebucht.has(p.id),
          })),
          vorschau:
            vorschau &&
            (vorschau.ok
              ? { ok: true as const, netto: vorschau.netto, brutto: vorschau.brutto, auszahlung: vorschau.auszahlung }
              : { ok: false as const, grund: vorschau.grund, meldung: vorschau.meldung }),
        };
      }),
  );
  // Können nur noch eine Einmalzahlung bekommen
  const ohneAbrechnung = ausgeschieden
    .filter((e) => !zeilen.some((z) => z.employee.id === e.id && z.hatAktiveAbrechnung))
    .map((e) => ({ id: e.id, name: `${e.vorname} ${e.nachname}` }));
  return { year, month, name: monatsname(year, month), zahltag: run?.zahltag ?? null, bundesland: company.bundesland, zeilen, ausgeschieden: ohneAbrechnung };
}

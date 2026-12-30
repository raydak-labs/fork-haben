import type postgres from "postgres";
import { leeren } from "../../test-db.ts";
import type { EmployeeInput } from "./employees.ts";

/* Gemeinsames für die Postgres-Tests der Bezüge: Firma, Geschäftsführerin und Entwürfe. Nur von Tests importiert. */

export const ACTOR = "test-user";
export const HEUTE = "2026-12-20";

/** Gesellschafter-Geschäftsführerin ohne SV, kirchensteuerpflichtig */
export const GGF: EmployeeInput = {
  vorname: "Erika",
  nachname: "Muster",
  strasse: "Lindenweg 1",
  plz: "28195",
  ort: "Bremen",
  geburtsdatum: "1980-04-12",
  steuerId: "86095742719",
  steuerklasse: 1,
  konfession: "ev",
  art: "ggf",
  monatsgehalt: 6000_00,
  krankenversicherung: "gesetzlich",
  zusatzbeitrag: 290,
  kinderlosenzuschlag: true,
  statusfeststellung: "versicherungsfrei",
  eintritt: "2024-01-01",
};

export async function neueFirma(sql: postgres.Sql) {
  await leeren(sql)`truncate payslip_cancellations, payslips, payroll_runs, employees, journal_entries, journal_lines, company cascade`;
  await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
    values (1, 'Nordlicht Software GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR04', 'soll', 'gmbh')`;
}

interface Zeile {
  id: string;
  brutto: number;
  lohnsteuer: number;
  soli: number;
  kirchensteuer: number;
  auszahlung: number;
  hinweise: string[];
}

/** `offen` liest den Entwurf eines Monats, `entwurf` rechnet den Monat 2026 vorher ab */
export function entwuerfe(sql: postgres.Sql, lohn: typeof import("./index.ts")) {
  async function offen(employeeId: string, month: number): Promise<Zeile> {
    const [p] = await sql<Zeile[]>`select * from payslips where employee_id = ${employeeId} and month = ${month} and locked_at is null`;
    if (!p) throw new Error(`Kein Entwurf im Monat ${month}`);
    return p;
  }
  async function entwurf(employeeId: string, month: number, zahltag = `2026-${String(month).padStart(2, "0")}-28`): Promise<Zeile> {
    await lohn.abrechnen(ACTOR, { year: 2026, month, zahltag });
    return offen(employeeId, month);
  }
  return { offen, entwurf };
}

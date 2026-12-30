import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { vorpruefungAdresse } from "../../../lib/vorpruefung-ziel.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, entwuerfe, GGF, neueFirma, HEUTE } from "./test-bezuege.ts";

/* Was Bezüge neben dem Monatsgehalt in anderen Ansichten und Monaten bewirken, mit Postgres (docs/lohn-abrechnung.md) */

const OHNE_KIRCHE = { ...GGF, konfession: null };
const ROLLER = { art: "sachbezug", bezeichnung: "E-Roller", lohnwert: 300_00, umsatzsteuerwert: 1190_00 } as const;
const INTERNET = { art: "internet", betrag: 50_00 } as const;

describe.skipIf(!testDatabaseUrl)("Folgen der Bezüge neben dem Monatsgehalt (Postgres)", () => {
  let lohn: typeof import("./index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let sql: postgres.Sql;
  let entwurf: ReturnType<typeof entwuerfe>["entwurf"];

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("./index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    auswertungen = await import("../auswertungen/index.ts");
    ({ entwurf } = entwuerfe(sql, lohn));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => neueFirma(sql));

  type Leistungen = Parameters<typeof lohn.entwurfNeuBerechnen>[1]["leistungen"];

  async function mitLeistungen(id: string, month: number, leistungen: Leistungen): Promise<string> {
    const p = await entwurf(id, month);
    await lohn.entwurfNeuBerechnen(ACTOR, { id: p.id, leistungen });
    await lohn.festschreiben(ACTOR, { id: p.id }, HEUTE);
    return p.id;
  }

  it("Monatsübersicht: nennt vorab denselben Betrag wie der Entwurf mit den übernommenen Leistungen", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await mitLeistungen(id, 8, [INTERNET, ROLLER]);
    const { vorschau } = (await lohn.monatsuebersicht(2026, 9)).zeilen[0]!;
    const september = await entwurf(id, 9);
    expect(september.brutto).toBe(6300_00);
    expect(vorschau).toEqual({ ok: true, brutto: 6300_00, netto: expect.any(Number), auszahlung: september.auszahlung });
  });

  it("Vorprüfung im Quartal: der Hinweis führt in den Monat des ersten offenen Lohnentwurfs", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    const q3 = { year: 2026, month: 43 };
    const hinweis = async () => (await auswertungen.vorpruefung(q3, await vat.computeVatFigures(q3))).find((h) => h.link === "/lohn");
    for (const month of [8, 7]) await lohn.entwurfNeuBerechnen(ACTOR, { id: (await entwurf(id, month)).id, leistungen: [ROLLER] });
    expect((await hinweis())!.text).toMatch(/^2 Lohnabrechnungen/);
    expect(vorpruefungAdresse((await hinweis())!, q3)).toBe("/lohn?jahr=2026&monat=7");
  });
});

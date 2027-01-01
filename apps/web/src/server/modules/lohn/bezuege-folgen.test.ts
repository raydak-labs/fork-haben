import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { vorpruefungAdresse } from "../../../lib/vorpruefung-ziel.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, entwuerfe, GGF, neueFirma, HEUTE } from "./test-bezuege.ts";

/* Was Bezüge neben dem Monatsgehalt in anderen Ansichten und Monaten bewirken, mit Postgres (docs/lohn-abrechnung.md) */

const OHNE_KIRCHE = { ...GGF, konfession: null };
const ROLLER = { art: "sachbezug", bezeichnung: "E-Roller", lohnwert: 300_00, umsatzsteuerwert: 1190_00 } as const;
const INTERNET = { art: "internet", betrag: 50_00 } as const;
const ERHOLUNG = { art: "erholung", betrag: 156_00 } as const;
// Laufend 1.289,33 € (lohnabrechnung.test.ts); pauschal auf 50 €: 12,50 € und 0,68 € Soli
const NETTO = 6000_00 - 1289_33;

describe.skipIf(!testDatabaseUrl)("Folgen der Bezüge neben dem Monatsgehalt (Postgres)", () => {
  let lohn: typeof import("./index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let sql: postgres.Sql;
  let offen: ReturnType<typeof entwuerfe>["offen"];
  let entwurf: ReturnType<typeof entwuerfe>["entwurf"];

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("./index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    auswertungen = await import("../auswertungen/index.ts");
    ({ offen, entwurf } = entwuerfe(sql, lohn));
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

  it("Anmeldungszeitraum: die pauschale Lohnsteuer zählt zur Grenze von 5.000 € (§ 41a Abs. 2 EStG)", async () => {
    const { withActor } = await import("../../db/actor.ts");
    const buchhaltung = await import("../buchhaltung/index.ts");
    await withActor(ACTOR, async (tx) =>
      buchhaltung.post(tx, await buchhaltung.openBooks(tx), {
        date: "2026-10-01",
        description: "Beginn",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: "1800", debit: 1000_00, credit: 0, taxCode: null },
          { account: "2180", debit: 0, credit: 1000_00, taxCode: null },
        ],
      }),
    );
    const id = await lohn.saveEmployee(ACTOR, null, { ...OHNE_KIRCHE, eintritt: "2026-10-01", monatsgehalt: 3100_00 });
    await mitLeistungen(id, 10, [INTERNET, ERHOLUNG]);
    const [p] = await sql<{ lohnsteuer: number }[]>`select lohnsteuer::int from payslips`;
    // Ohne die pauschale Lohnsteuer (12,50 + 39,00 €) bliebe es beim Kalendervierteljahr
    expect(p!.lohnsteuer * 12).toBeLessThan(5000_00);
    expect(await lohn.turnusDesJahres(2026)).toMatchObject({ turnus: "monatlich", vorschlag: { jahresbetrag: (p!.lohnsteuer + 51_50) * 12 } });
  });

  it("Liquiditätsvorschau: pauschale Steuer und übernommener Internetzuschuss zählen in Auszahlung und Lohnsteuer", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await mitLeistungen(id, 8, [INTERNET]);
    const { anteile } = await lohn.lohnVorschau("2026-09-10", "2026-09-30");
    expect(anteile.map(({ monat, betrag, herkunft, lohnsteuer }) => [monat, betrag, herkunft, lohnsteuer])).toEqual([
      [8, NETTO + 50_00, "gebucht", 1289_33 + 13_18],
      [9, NETTO + 50_00, "gerechnet", 1289_33 + 13_18],
    ]);
  });

  it("Liquiditätsvorschau: ein Monat mit Erholungsbeihilfe wird nicht fortgeschrieben", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await mitLeistungen(id, 7, []);
    await mitLeistungen(id, 8, [ERHOLUNG]);
    // Das Faktorverfahren rechnet Haben nicht
    await lohn.saveEmployee(ACTOR, id, { ...OHNE_KIRCHE, steuerklasse: 4, faktor: 900 });
    const { anteile } = await lohn.lohnVorschau("2026-09-10", "2026-09-30");
    expect(anteile.find((a) => a.monat === 9)).toMatchObject({ herkunft: "fortgeschrieben", betrag: NETTO, lohnsteuer: 1289_33 });
  });

  it("übernimmt den Internetzuschuss vom Dezember in den Januar", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await mitLeistungen(id, 12, [INTERNET]);
    await lohn.abrechnen(ACTOR, { year: 2027, month: 1, zahltag: "2027-01-28" });
    expect((await offen(id, 1)).auszahlung).toBe(NETTO + 50_00);
  });

  it("übernimmt nichts aus einer stornierten Abrechnung", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await mitLeistungen(id, 7, [{ art: "internet", betrag: 30_00 }]);
    const august = await mitLeistungen(id, 8, [INTERNET]);
    const { entwurf: neu } = await lohn.stornieren(ACTOR, { id: august }, HEUTE);
    await lohn.entwurfLoeschen(ACTOR, neu!);
    expect((await entwurf(id, 9)).auszahlung).toBe(NETTO + 30_00);
  });

  it("nennt bei Eintritt im Jahr den unbekannten früheren Arbeitslohn", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, { ...OHNE_KIRCHE, eintritt: "2026-04-01" });
    const p = await entwurf(id, 5);
    await lohn.entwurfNeuBerechnen(ACTOR, { id: p.id, einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme", betrag: 1000_00 } });
    expect((await offen(id, 5)).hinweise.join(" ")).toMatch(/54\.000,00.*Eintritt im Jahr 2026/);
  });

  it("schreibt einen Entwurf mit dem Hinweis „nicht übernommen“ ohne Neuberechnen fest", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await mitLeistungen(id, 8, [INTERNET]);
    await lohn.saveEmployee(ACTOR, id, {
      ...OHNE_KIRCHE,
      art: "minijob",
      monatsgehalt: 500_00,
      krankenkasse: "Techniker Krankenkasse",
      krankenkasseBetriebsnummer: "15027365",
      personengruppe: "109",
      beitragsgruppen: "6500",
      taetigkeitsschluessel: "431143111",
      svNummer: "12120480m123",
      u1Satz: 80,
      u2Satz: 22,
      kinderlosenzuschlag: false,
      statusfeststellung: "",
    });
    const september = await entwurf(id, 9);
    expect(september.hinweise.join(" ")).toContain("nicht übernommen");
    await lohn.festschreiben(ACTOR, { id: september.id }, HEUTE);
    const [fest] = await sql`select locked_at is not null as fest from payslips where id = ${september.id}`;
    expect(fest!.fest).toBe(true);
  });

  it("Zahlung nach dem Austritt: nach Storno und gelöschtem Entwurf verweist die neue Abrechnung auf die stornierte", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, { ...OHNE_KIRCHE, steuerklasse: 6, austritt: "2025-09-30" });
    const zahlung = {
      employeeId: id,
      year: 2026,
      month: 5,
      zahltag: "2026-05-12",
      einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 20_000_00, jahresarbeitslohn: 0 },
    } as const;
    await lohn.einmalzahlungNachAustritt(ACTOR, zahlung);
    const p = await offen(id, 5);
    await lohn.festschreiben(ACTOR, { id: p.id }, HEUTE);
    const { entwurf: neu } = await lohn.stornieren(ACTOR, { id: p.id }, HEUTE);
    await lohn.entwurfLoeschen(ACTOR, neu!);
    await lohn.einmalzahlungNachAustritt(ACTOR, zahlung);
    const [ersatz] = await sql`select replaces_id from payslips where locked_at is null`;
    expect(ersatz!.replaces_id).toBe(p.id);
  });

  it("Vorprüfung: offene Entwürfe mit Umsatzsteuer zählen nur im Zeitraum", async () => {
    const id = await lohn.saveEmployee(ACTOR, null, OHNE_KIRCHE);
    await lohn.entwurfNeuBerechnen(ACTOR, { id: (await entwurf(id, 8)).id, leistungen: [ROLLER] });
    const august = [{ year: 2026, month: 8 }];
    expect(await lohn.entwuerfeMitUmsatzsteuer({ von: "2026-08-01", bis: "2026-08-31" })).toEqual(august);
    expect(await lohn.entwuerfeMitUmsatzsteuer({ von: "2026-07-01", bis: "2026-09-30" })).toEqual(august);
    expect(await lohn.entwuerfeMitUmsatzsteuer({ von: "2026-09-01", bis: "2026-09-30" })).toEqual([]);
    expect(await lohn.entwuerfeMitUmsatzsteuer({ von: "2026-07-01", bis: "2026-07-31" })).toEqual([]);
  });

  it("Lohnsteuerbescheinigung: Einmalzahlung bei Eintritt im Jahr kommt aus der gespeicherten Abrechnung an (Großbuchstabe S)", async () => {
    const { lstbMitarbeiter } = await import("./bescheinigung-stand.ts");
    const id = await lohn.saveEmployee(ACTOR, null, { ...OHNE_KIRCHE, eintritt: "2026-04-01" });
    const p = await entwurf(id, 4);
    await lohn.entwurfNeuBerechnen(ACTOR, { id: p.id, einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme", betrag: 1000_00 } });
    await lohn.festschreiben(ACTOR, { id: p.id }, HEUTE);
    const [m] = await lstbMitarbeiter(2026, "2027-01-10");
    expect(m!.ergebnis).toMatchObject({ status: "nicht-unterstuetzt", meldung: expect.stringContaining("Großbuchstabe S") });
  });
});

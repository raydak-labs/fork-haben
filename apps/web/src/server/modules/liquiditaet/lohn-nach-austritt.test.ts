import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, firma, GGF, MINIJOB } from "./test-liquiditaet.ts";

/*
 * Eine Einmalzahlung nach dem Austritt hat ihren eigenen Zahltag: Die Termine der anderen in der Liquiditätsvorschau und
 * die Fristen der SV-Meldungen richten sich nicht nach ihr.
 */

const HEUTE = "2026-06-14";

describe.skipIf(!testDatabaseUrl)("Zahltage der anderen nach einer Einmalzahlung nach dem Austritt (Postgres)", () => {
  let sql: postgres.Sql;
  let lohn: typeof import("../lohn/index.ts");
  let adapter: typeof import("./lohn.ts");
  let kontext: typeof import("./kontext.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("../lohn/index.ts");
    adapter = await import("./lohn.ts");
    kontext = await import("./kontext.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const loehne = async () =>
    (await adapter.lohnPostenLaden(await kontext.ladeKontext(HEUTE, "13w"))).posten
      .filter((p) => p.quelle.art === "lohn" && p.quelle.id >= "2026-06")
      .map((p) => [p.quelle.id, p.datum]);
  const svZahltage = async () => (await lohn.svLohnDaten()).zahltage.sort();
  const entwurf = async (month: number) =>
    (await sql<{ id: string }[]>`select id from payslips where year = 2026 and month = ${month} and locked_at is null`)[0]!.id;

  it.each([
    {
      lohn: "zum 10. des Folgemonats",
      zahltage: ["2026-04-10", "2026-05-08", "2026-06-10"],
      erwartet: [
        ["2026-06", "2026-07-10"],
        ["2026-07", "2026-08-10"],
        ["2026-08", "2026-09-10"],
      ],
    },
    {
      lohn: "zum 15.",
      zahltage: ["2026-03-13", "2026-04-15", "2026-05-15"],
      erwartet: [
        ["2026-06", "2026-06-15"],
        ["2026-07", "2026-07-15"],
        ["2026-08", "2026-08-14"],
      ],
    },
  ])("Lohn $lohn: bleiben als Entwurf, gelöscht, festgeschrieben und storniert gleich", async ({ zahltage, erwartet }) => {
    await leeren(sql)`truncate payslip_cancellations, payslips, payroll_runs, employees, lsta_turnus, year_closings cascade`;
    await firma(sql, { rechtsform: "gmbh", kontenrahmen: "SKR04", versteuerung: "soll" });
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, { ...GGF, konfession: null });
    const max = { ...GGF, vorname: "Max", steuerId: MINIJOB.steuerId, konfession: null, steuerklasse: 6, austritt: "2025-09-30" } as const;
    const employeeId = await lohn.saveEmployee(ACTOR, null, max);
    for (const [i, zahltag] of zahltage.entries()) {
      await lohn.abrechnen(ACTOR, { year: 2026, month: i + 3, zahltag });
      await lohn.festschreiben(ACTOR, { id: await entwurf(i + 3) }, HEUTE);
    }
    const unveraendert = async () => {
      expect(await loehne()).toEqual(erwartet);
      expect(await svZahltage()).toEqual(zahltage);
    };
    await unveraendert();

    const zahlung = {
      employeeId,
      year: 2026,
      month: 6,
      zahltag: "2026-06-12",
      einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 20_000_00, jahresarbeitslohn: 0 },
    } as const;
    await lohn.einmalzahlungNachAustritt(ACTOR, zahlung);
    await unveraendert();
    await lohn.entwurfLoeschen(ACTOR, await entwurf(6));
    await unveraendert();

    await lohn.einmalzahlungNachAustritt(ACTOR, zahlung);
    const id = await entwurf(6);
    await lohn.festschreiben(ACTOR, { id }, HEUTE);
    await unveraendert();
    await lohn.stornieren(ACTOR, { id }, HEUTE);
    await unveraendert();

    // Erst der Lauf der anderen gibt dem Monat seinen Zahltag
    await lohn.abrechnen(ACTOR, { year: 2026, month: 6, zahltag: "2026-06-26" });
    expect((await loehne())[0]).toEqual(["2026-06", "2026-06-26"]);
    expect(await svZahltage()).toEqual([...zahltage, "2026-06-26"].sort());
  });
});

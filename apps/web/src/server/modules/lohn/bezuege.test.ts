import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { EmployeeInput } from "./employees.ts";

/* Bezüge neben dem Monatsgehalt mit Postgres: Entwurf, Festschreiben mit Buchung, Storno und Lohnkonto (docs/lohn-abrechnung.md) */

const GGF: EmployeeInput = {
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

describe.skipIf(!testDatabaseUrl)("Bezüge neben dem Monatsgehalt (Postgres)", () => {
  let lohn: typeof import("./index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-12-20";

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("./index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    auswertungen = await import("../auswertungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate payslip_cancellations, payslips, payroll_runs, employees, journal_entries, journal_lines, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht Software GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR04', 'soll', 'gmbh')`;
  });

  type Zeile = { id: string; brutto: number; lohnsteuer: number; soli: number; kirchensteuer: number; auszahlung: number; hinweise: string[] };

  async function entwurf(employeeId: string, month: number, zahltag = `2026-${String(month).padStart(2, "0")}-28`): Promise<Zeile> {
    await lohn.abrechnen(actor, { year: 2026, month, zahltag });
    return offen(employeeId, month);
  }

  async function offen(employeeId: string, month: number): Promise<Zeile> {
    const [p] = await sql<Zeile[]>`select * from payslips where employee_id = ${employeeId} and month = ${month} and locked_at is null`;
    if (!p) throw new Error(`Kein Entwurf im Monat ${month}`);
    return p;
  }

  const buchung = (payslipId: string) =>
    sql`select l.account, l.debit::int, l.credit::int from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${payslipId} order by l.account, l.debit`.values();

  const tantieme = { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 20_000_00 } as const;

  it("Tantieme: Vorschlag für den Jahresarbeitslohn, Festschreiben, Buchung und Lohnkonto", async () => {
    const id = await lohn.saveEmployee(actor, null, GGF);
    const p = await entwurf(id, 5);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, einmalzahlung: tantieme });
    const mit = await offen(id, 5);
    // Laufend 1.289,33 + 116,03 €; auf 20.000 € bei 72.000 € Jahresarbeitslohn 8.322,00 + 457,71 + 748,98 € (sonstiger-bezug.test.ts)
    expect(mit).toMatchObject({ brutto: 26_000_00, lohnsteuer: 1289_33 + 8322_00, soli: 457_71, kirchensteuer: 116_03 + 748_98 });
    expect(mit.hinweise.join(" ")).toMatch(/72\.000,00.*Januar 2026, Februar 2026, März 2026, April 2026/);

    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect(await buchung(p.id)).toEqual([
      ["3720", 0, mit.auszahlung],
      ["3730", 0, 26_000_00 - mit.auszahlung],
      ["6024", 6000_00, 0],
      ["6026", 20_000_00, 0],
    ]);
    const konto = await lohn.lohnkontoDesJahres(id, 2026);
    expect(konto!.konto.zeilen[0]).toMatchObject({ brutto: 26_000_00, sonstigeBezuege: 20_000_00 });

    // Eine spätere Einmalzahlung rechnet die frühere mit ein (§ 39b Abs. 3 EStG)
    const august = await entwurf(id, 8);
    await lohn.entwurfNeuBerechnen(actor, { id: august.id, einmalzahlung: { art: "sonstige", bezeichnung: "Prämie", betrag: 1000_00 } });
    expect((await offen(id, 8)).hinweise.join(" ")).toContain("92.000,00");
  });

  it("schreibt einen Vorschlag nicht fest, den eine andere Abrechnung überholt hat; ein eigener Wert bleibt", async () => {
    const id = await lohn.saveEmployee(actor, null, GGF);
    const april = await entwurf(id, 4);
    const mai = await entwurf(id, 5);
    await lohn.entwurfNeuBerechnen(actor, { id: mai.id, einmalzahlung: tantieme });
    await lohn.entwurfNeuBerechnen(actor, { id: april.id, entgelt: 3000_00 });
    await expect(lohn.festschreiben(actor, { id: mai.id }, heute)).rejects.toThrow(/anderen Abrechnungen des Jahres/);
    await lohn.entwurfNeuBerechnen(actor, { id: mai.id, einmalzahlung: { ...tantieme, jahresarbeitslohn: 72_000_00 } });
    await lohn.festschreiben(actor, { id: mai.id }, heute);
  });

  it("anderes Entgelt und Einmalzahlung zusammen bleiben beim Festschreiben getrennt", async () => {
    const id = await lohn.saveEmployee(actor, null, GGF);
    const p = await entwurf(id, 5);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, entgelt: 7000_00, einmalzahlung: tantieme });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect((await buchung(p.id)).slice(2)).toEqual([
      ["6024", 7000_00, 0],
      ["6026", 20_000_00, 0],
    ]);
  });

  it("mit Dienstwagen: der Sachbezug zählt zum Jahresarbeitslohn, Festschreiben und Buchung halten Gehalt, Tantieme und Wagen auseinander", async () => {
    // 40.000 € Listenpreis ohne Fahrten zur Arbeit: 400 € je Monat
    const dienstwagen = { listenpreis: 40_000_00, antrieb: "verbrenner", entfernungKm: 0, ab: "2026-01-01", bis: null } as const;
    const id = await lohn.saveEmployee(actor, null, { ...GGF, dienstwagen });
    const p = await entwurf(id, 5);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, entgelt: 7000_00, einmalzahlung: { ...tantieme, jahresarbeitslohn: 7000_00 } });
    expect((await offen(id, 5)).hinweise.join(" ")).toMatch(/schon abgerechnet hat \(7\.400,00/);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, entgelt: 7000_00, einmalzahlung: tantieme });
    const mit = await offen(id, 5);
    // 7.000 € im Mai, 6.000 € in den elf anderen Monaten und zwölfmal der Wagen
    expect(mit.hinweise.join(" ")).toContain("77.800,00");
    expect(mit.brutto).toBe(27_400_00);
    expect(await lohnHinweise(5)).toEqual(["1 Lohnabrechnung mit umsatzsteuerpflichtigem Sachbezug noch nicht festgeschrieben."]);

    await lohn.festschreiben(actor, { id: p.id }, heute);
    // Im Wert des Wagens stecken 19 % Umsatzsteuer: 63,87 €
    expect(await buchung(p.id)).toEqual([
      ["3720", 0, mit.auszahlung],
      ["3730", 0, 27_000_00 - mit.auszahlung],
      ["3806", 0, 63_87],
      ["4947", 0, 336_13],
      ["6024", 7000_00, 0],
      ["6026", 20_000_00, 0],
      ["6073", 400_00, 0],
    ]);
  });

  it("Storno: der neue Entwurf behält die Einmalzahlung", async () => {
    const id = await lohn.saveEmployee(actor, null, GGF);
    const p = await entwurf(id, 5);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, einmalzahlung: tantieme });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect((await lohn.stornieren(actor, { id: p.id }, heute)).meldung).toBeNull();
    expect((await offen(id, 5)).brutto).toBe(26_000_00);
    expect((await buchung(p.id)).filter(([konto]) => konto === "6026")).toEqual([
      ["6026", 0, 20_000_00],
      ["6026", 20_000_00, 0],
    ]);
  });

  it("Internetzuschuss und Erholungsbeihilfe: Buchung, Lohnkonto, Anmeldung und Übernahme in den nächsten Monat", async () => {
    const id = await lohn.saveEmployee(actor, null, { ...GGF, konfession: null });
    const p = await entwurf(id, 8);
    const erholung = { art: "erholung", betrag: 156_00 } as const;
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [{ art: "internet", betrag: 50_00 }, erholung] });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    const netto = 6000_00 - 1289_33;
    // Pauschal 51,50 € Lohnsteuer und 2,82 € Soli (leistungen.test.ts)
    expect(await buchung(p.id)).toEqual([
      ["3720", 0, netto + 206_00],
      ["3730", 0, 1289_33 + 54_32],
      ["6024", 6000_00, 0],
      ["6037", 54_32, 0],
      ["6067", 206_00, 0],
    ]);
    const [zeile] = (await lohn.lohnkontoDesJahres(id, 2026))!.konto.zeilen;
    expect(zeile).toMatchObject({ brutto: 6000_00, steuerBrutto: 6000_00, pauschalBrutto: 206_00, pauschsteuer: 54_32, lohnsteuer: 1289_33 });

    const anmeldung = await lohn.lstaOverview({ year: 2026, zeitraum: 8 }, heute);
    expect(anmeldung.kennzahlen).toMatchObject({ kz41: { lfdJahr: 51_50 }, kz42: { lfdJahr: 1289_33 }, kz49: { lfdJahr: 2_82 }, kz83: 1289_33 + 54_32 });

    const september = await entwurf(id, 9);
    expect(september.auszahlung).toBe(netto + 50_00);
    await expect(lohn.entwurfNeuBerechnen(actor, { id: september.id, leistungen: [erholung] })).rejects.toThrow(/schon 156,00 € abgerechnet/);
  });

  it("Internetzuschuss mit Kirchensteuerpflicht: die Firma trägt auch die Kirchensteuer, die Anmeldung nennt sie bei der Konfession", async () => {
    const id = await lohn.saveEmployee(actor, null, GGF);
    const p = await entwurf(id, 8);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [{ art: "internet", betrag: 50_00 }] });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    // 12,50 € Lohnsteuer, darauf 0,68 € Soli und 9 % = 1,12 € Kirchensteuer
    expect((await buchung(p.id)).slice(1)).toEqual([
      ["3730", 0, 1289_33 + 116_03 + 14_30],
      ["6024", 6000_00, 0],
      ["6037", 14_30, 0],
      ["6067", 50_00, 0],
    ]);
    const { kennzahlen } = await lohn.lstaOverview({ year: 2026, zeitraum: 8 }, heute);
    expect(kennzahlen).toMatchObject({ kirche: { kz61: { lfdJahr: 116_03 + 1_12 } }, kz83: 1289_33 + 116_03 + 14_30 });
    expect((await lohn.lohnkontoDesJahres(id, 2026))!.konto.zeilen[0]).toMatchObject({ kirchensteuer: 116_03, pauschsteuer: 14_30 });
  });

  it("Übernahme nach geänderten Stammdaten: was nicht mehr geht, fällt mit Hinweis weg, statt den Entwurf zu verhindern", async () => {
    const id = await lohn.saveEmployee(actor, null, { ...GGF, konfession: null });
    const p = await entwurf(id, 8);
    const leistungen = [
      { art: "internet", betrag: 50_00 },
      { art: "gutschein", betrag: 40_00 },
    ] as const;
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [...leistungen] });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    await lohn.saveEmployee(actor, id, { ...GGF, art: "minijob", monatsgehalt: 500_00 });
    const september = await entwurf(id, 9);
    const [zeile] = await sql`select bestandteile from payslips where id = ${september.id}`;
    expect(zeile!.bestandteile.slice(1).map((b: { bezeichnung: string }) => b.bezeichnung)).toEqual([]);
    expect(september.hinweise.join(" ")).toMatch(/nicht übernommen: Internetzuschuss ist nur für Gesellschafter-Geschäftsführer/);
  });

  it("Jahresarbeitslohn: ruhende Monate zählen nicht, ein Teilmonat steht im Hinweis", async () => {
    const id = await lohn.saveEmployee(actor, null, { ...GGF, austritt: "2026-11-15" });
    await lohn.saveLohnVermerke(actor, id, [{ von: "2026-02", bis: "2026-03", grund: "ruhend" }]);
    const p = await entwurf(id, 8);
    await lohn.entwurfNeuBerechnen(actor, {
      id: p.id,
      einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 1000_00, jahresarbeitslohn: null },
    });
    // Januar bis November ohne Februar und März
    expect((await offen(id, 8)).hinweise.join(" ")).toMatch(/54\.000,00.*Teilmonat .*November 2026/);
  });

  it("Tantieme nach dem Austritt: Entwurf ohne Gehalt, Buchung, Anmeldung, Storno; „Monat abrechnen“ legt nichts an", async () => {
    const erika = await lohn.saveEmployee(actor, null, GGF);
    const id = await lohn.saveEmployee(actor, null, { ...GGF, vorname: "Max", steuerklasse: 6, konfession: null, austritt: "2025-09-30" });
    await entwurf(erika, 5);
    expect((await lohn.monatsuebersicht(2026, 5)).ausgeschieden).toEqual([{ id, name: "Max Muster" }]);

    const zahlung = { employeeId: id, year: 2026, month: 5, zahltag: "2026-05-12" };
    await expect(lohn.einmalzahlungNachAustritt(actor, { ...zahlung, einmalzahlung: tantieme })).rejects.toThrow(/Angaben der Person/);
    const eintrag = { ...zahlung, einmalzahlung: { ...tantieme, jahresarbeitslohn: 0 } };
    await expect(lohn.einmalzahlungNachAustritt(actor, { ...eintrag, employeeId: erika })).rejects.toThrow(/beschäftigt/);
    await lohn.einmalzahlungNachAustritt(actor, eintrag);
    await expect(lohn.einmalzahlungNachAustritt(actor, eintrag)).rejects.toThrow(/schon eine Abrechnung/);
    const monat = await lohn.monatsuebersicht(2026, 5);
    expect(monat).toMatchObject({ ausgeschieden: [], zahltag: "2026-05-28" });

    const p = await offen(id, 5);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, einmalzahlung: eintrag.einmalzahlung });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect(await buchung(p.id)).toEqual([
      ["3720", 0, 16_453_00],
      ["3730", 0, 3547_00],
      ["6026", 20_000_00, 0],
    ]);
    expect((await lohn.lstaOverview({ year: 2026, zeitraum: 5 }, heute)).kennzahlen).toMatchObject({ kz42: { lfdJahr: 3547_00 }, kz86: 1 });
    expect((await lohn.lohnkontoDesJahres(id, 2026))!.konto.zeilen).toMatchObject([{ brutto: 20_000_00, sonstigeBezuege: 20_000_00 }]);
    expect((await lohn.stornieren(actor, { id: p.id }, heute)).meldung).toBeNull();
    expect((await offen(id, 5)).brutto).toBe(20_000_00);

    // Ohne Lohnlauf im Monat bestimmt die Zahlung nicht den Zahltag der anderen
    await lohn.einmalzahlungNachAustritt(actor, { ...eintrag, month: 6, zahltag: "2026-06-12" });
    expect((await lohn.monatsuebersicht(2026, 6)).zahltag).toBe("2026-06-30");
    expect((await offen(id, 6)).hinweise.join(" ")).toMatch(/kleiner als der Lohn.*20\.000,00/);
  });

  it("Gutschein: steht nur im Lohnkonto, wird nicht gebucht und in den nächsten Monat übernommen", async () => {
    const id = await lohn.saveEmployee(actor, null, { ...GGF, konfession: null });
    const p = await entwurf(id, 8);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [{ art: "gutschein", betrag: 50_00 }] });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect((await buchung(p.id)).map(([konto]) => konto)).toEqual(["3720", "3730", "6024"]);
    expect((await lohn.lohnkontoDesJahres(id, 2026))!.konto.zeilen[0]).toMatchObject({ steuerfrei: 50_00, pauschalBrutto: 0 });
    const september = await entwurf(id, 9);
    expect(september.auszahlung).toBe(p.auszahlung);
    const [zeile] = await sql`select bestandteile from payslips where id = ${september.id}`;
    expect(zeile!.bestandteile[1]).toMatchObject({ betrag: 50_00, leistung: { art: "gutschein" } });
  });

  it("Essenszuschuss: übersteht Festschreiben und Storno, das Lohnkonto trennt den steuerfreien Teil", async () => {
    const id = await lohn.saveEmployee(actor, null, { ...GGF, konfession: null });
    const p = await entwurf(id, 8);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [{ art: "essen", mahlzeiten: 15, zuschuss: 7_67, eigenanteil: 3_00 }] });
    await lohn.festschreiben(actor, { id: p.id }, heute);
    // 15 × 7,67 = 115,05 €, davon 15 × (4,57 − 3,00) = 23,55 € pauschal: 5,88 € Lohnsteuer und 0,32 € Soli
    const zeilen = async () => (await lohn.lohnkontoDesJahres(id, 2026))!.konto;
    expect((await zeilen()).zeilen[0]).toMatchObject({ pauschalBrutto: 23_55, steuerfrei: 91_50, pauschsteuer: 6_20 });
    await lohn.stornieren(actor, { id: p.id }, heute);
    expect((await zeilen()).summe).toMatchObject({ pauschalBrutto: 0, steuerfrei: 0, pauschsteuer: 0 });
    expect((await offen(id, 8)).auszahlung).toBe(6000_00 - 1289_33 + 115_05);
  });

  /** Was die Vorprüfung der Voranmeldung zu offenen Lohnentwürfen sagt */
  async function lohnHinweise(month: number) {
    const zeitraum = { year: 2026, month };
    const hinweise = await auswertungen.vorpruefung(zeitraum, await vat.computeVatFigures(zeitraum));
    return hinweise.filter((h) => h.link === "/lohn").map((h) => h.text);
  }

  it.each(["soll", "ist"])("Sachbezug (%s-Versteuerung): Lohnsteuer, Lohnkonto, Voranmeldung, Übernahme und Storno", async (versteuerung) => {
    await sql`update company set versteuerung = ${versteuerung}`;
    const id = await lohn.saveEmployee(actor, null, { ...GGF, konfession: null });
    const p = await entwurf(id, 8);
    const roller = { art: "sachbezug", bezeichnung: "E-Roller", lohnwert: 300_00, umsatzsteuerwert: 1190_00 } as const;
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [roller] });
    expect(await lohnHinweise(8)).toEqual(["1 Lohnabrechnung mit umsatzsteuerpflichtigem Sachbezug noch nicht festgeschrieben."]);
    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect(await lohnHinweise(8)).toEqual([]);
    expect((await auswertungen.gesamtumsatzForYear(2026)).items).toMatchObject([{ net: 1000_00, occurredOn: "2026-08-31", decision: "included" }]);
    const [zeile] = (await lohn.lohnkontoDesJahres(id, 2026))!.konto.zeilen;
    expect(zeile).toMatchObject({ brutto: 6300_00, sachbezug: 300_00, steuerBrutto: 6300_00 });
    expect((await buchung(p.id)).filter(([konto]) => !/^(37|6024)/.test(konto as string))).toEqual([
      ["3806", 0, 190_00],
      ["4946", 890_00, 0],
      ["4947", 0, 1000_00],
      ["6073", 300_00, 0],
    ]);
    const august = () => vat.computeVatFigures({ year: 2026, month: 8 });
    const f = await august();
    expect(f).toMatchObject({ kz81: 1000_00, tax81: 190_00 });
    expect(f.revenue).toMatchObject([{ type: "sachbezug", base: 1000_00, tax: 190_00, date: "2026-08-31" }]);

    const september = await entwurf(id, 9);
    expect(september.brutto).toBe(6300_00);
    await lohn.festschreiben(actor, { id: september.id }, heute);

    expect((await lohn.stornieren(actor, { id: p.id }, heute)).meldung).toBeNull();
    expect((await offen(id, 8)).brutto).toBe(6300_00);
    expect(await august()).toMatchObject({ kz81: 0, tax81: 0 });
    expect((await lohn.lohnkontoDesJahres(id, 2026))!.konto.summe.sachbezug).toBe(300_00);
  });

  it("Sachbezug als Kleinunternehmer: ohne Umsatzsteuer gebucht, zählt im Gesamtumsatz", async () => {
    await sql`update company set kleinunternehmer = true`;
    // Ohne Verlauf gilt der heutige Stand für jeden Monat
    await leeren(sql)`truncate kleinunternehmer_changes`;
    const id = await lohn.saveEmployee(actor, null, GGF);
    const p = await entwurf(id, 8);
    const roller = { art: "sachbezug", bezeichnung: "E-Roller", lohnwert: 3_00, umsatzsteuerwert: 12_00 } as const;
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, leistungen: [roller] });
    expect(await lohnHinweise(8)).toEqual([]);
    await lohn.festschreiben(actor, { id: p.id }, heute);
    expect((await buchung(p.id)).filter(([konto]) => /^(49|60[^2])/.test(konto as string))).toEqual([
      ["4946", 9_00, 0],
      ["4949", 0, 12_00],
      ["6073", 3_00, 0],
    ]);
    expect((await auswertungen.gesamtumsatzForYear(2026)).items).toMatchObject([{ net: 12_00, occurredOn: "2026-08-31", decision: "included" }]);
  });

  it("weist eine Einmalzahlung mit Zahltag im Folgejahr ab, auch wenn sich der Zahltag erst danach ändert", async () => {
    const id = await lohn.saveEmployee(actor, null, GGF);
    const p = await entwurf(id, 12);
    await lohn.entwurfNeuBerechnen(actor, { id: p.id, einmalzahlung: tantieme });
    await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2027-01-05" });
    await expect(lohn.festschreiben(actor, { id: p.id }, heute)).rejects.toThrow(/in dem sie gezahlt wird/);
  });
});

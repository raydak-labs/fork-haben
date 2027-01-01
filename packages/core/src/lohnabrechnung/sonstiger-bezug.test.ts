import { describe, expect, it } from "vitest";
import {
  dienstwagenMonatswert,
  type Einmalzahlung,
  einmalzahlungAus,
  lohnabrechnung,
  type LohnabrechnungEingabe,
  type LohnStammdaten,
  monatsgrenzen,
  voraussichtlicherJahresarbeitslohn,
} from "./index.ts";

const GGF: LohnStammdaten = {
  art: "ggf",
  monatsgehalt: 6000_00,
  eintritt: "2024-01-01",
  austritt: null,
  steuerklasse: 1,
  faktor: 1000,
  kinderfreibetraege: 0,
  konfession: "ev",
  kv: { art: "gesetzlich", zusatzbeitrag: 290 },
  pflege: { kinderlosenzuschlag: true, kinderUnter25: 0 },
  umlagen: { u1: null, u2: 0 },
  minijob: { rvBefreit: false, pauschsteuer: true },
};

const TANTIEME: Einmalzahlung = { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 20_000_00, jahresarbeitslohn: 72_000_00, geschaetzt: true };

const eingabe = (mehr: Partial<LohnabrechnungEingabe> = {}): LohnabrechnungEingabe => ({
  jahr: 2026,
  monat: 5,
  stammdaten: GGF,
  geburtsdatum: "1980-04-12",
  bundesland: "HB",
  zahltag: "2026-05-28",
  einmalzahlung: TANTIEME,
  ...mehr,
});

function rechne(e: LohnabrechnungEingabe) {
  const r = lohnabrechnung(e);
  if (!r.ok) throw new Error(r.meldung);
  return r;
}

describe("Einmalzahlung (§ 39b Abs. 3 EStG)", () => {
  it("rechnet die Tantieme mit dem Jahresarbeitslohn und den laufenden Lohn wie ohne sie", () => {
    // Laufend 1.289,33 € (BMF, lohnabrechnung.test.ts). Auf den sonstigen Bezug aus dem PAP-XML 2026 selbst
    // (pap-sonstige.test.ts): JRE4 72.000 €, SONSTB 20.000 €, StKl I, KVZ 2,9 %, PVZ 1 → STS 8.322,00 €, SOLZS 457,71 €,
    // BKS 8.322,00 €
    const r = rechne(eingabe());
    const steuer = { lohnsteuer: 8322_00, soli: 457_71, kirchensteuer: 748_98 }; // 9 % von 8.322,00 €
    expect(r).toMatchObject({
      brutto: 26_000_00,
      steuerBrutto: 26_000_00,
      svBrutto: 0,
      pauschalBrutto: 0,
      lohnsteuer: 1289_33 + steuer.lohnsteuer,
      soli: steuer.soli,
      kirchensteuer: 116_03 + steuer.kirchensteuer,
    });
    expect(r.netto).toBe(26_000_00 - r.lohnsteuer - r.soli - r.kirchensteuer);
    expect(r.auszahlung).toBe(r.netto);
    expect(r.bestandteile[1]).toEqual({
      bezeichnung: "Tantieme 2025",
      betrag: 20_000_00,
      laufend: false,
      steuerpflichtig: true,
      pauschalBesteuert: false,
      svPflichtig: false,
      gesamtbrutto: true,
      sonstigerBezug: { art: "tantieme", jahresarbeitslohn: 72_000_00, geschaetzt: true, ...steuer },
    });
  });

  it("rechnet sie in Steuerklasse VI", () => {
    // PAP-XML 2026 wie oben mit StKl VI: LSTLZZ 1.902,91 €, SOLZLZZ 24,64 €, STS 8.400,00 €, SOLZS 462,00 €
    const r = rechne(eingabe({ stammdaten: { ...GGF, steuerklasse: 6, konfession: null } }));
    expect([r.lohnsteuer, r.soli]).toEqual([1902_91 + 8400_00, 24_64 + 462_00]);
  });

  it("zieht den Altersentlastungsbetrag auch bei der Einmalzahlung ab (§ 39b Abs. 3 EStG), nicht vom Brutto", () => {
    // PAP-XML 2026 wie oben, dazu ALTER1 = 1 und AJAHR 2025: STS 8.307,00 €, SOLZS 456,88 €; laufend 1.268,58 € (BMF)
    const r = rechne(eingabe({ geburtsdatum: "1960-05-17" }));
    expect(r.bestandteile[1]!.sonstigerBezug).toMatchObject({ lohnsteuer: 8307_00, soli: 456_88, kirchensteuer: 747_63 });
    expect(r).toMatchObject({ brutto: 26_000_00, steuerBrutto: 26_000_00, lohnsteuer: 1268_58 + 8307_00 });
  });

  it("rechnet sie neben dem Sachbezug Dienstwagen: im Brutto, aber nicht ausgezahlt", () => {
    const stammdaten: LohnStammdaten = { ...GGF, dienstwagen: { listenpreis: 40_000_00, antrieb: "verbrenner", entfernungKm: 0, ab: "2026-01-01", bis: null } };
    const r = rechne(eingabe({ stammdaten }));
    const nurLaufend = rechne({ jahr: 2026, monat: 5, stammdaten, geburtsdatum: "1980-04-12", bundesland: "HB" });
    expect(r).toMatchObject({ brutto: 26_400_00, steuerBrutto: 26_400_00, sachbezugKfz: 400_00 });
    // Dieselbe Steuer auf die Einmalzahlung wie oben: Der Jahresarbeitslohn ist eingetragen
    expect(r.lohnsteuer - nurLaufend.lohnsteuer).toBe(8322_00);
    expect(r.auszahlung).toBe(r.netto - 400_00);
  });

  it("findet die Eingabe aus der gespeicherten Abrechnung wieder", () => {
    expect(einmalzahlungAus(rechne(eingabe()).bestandteile)).toEqual(TANTIEME);
    expect(einmalzahlungAus(rechne({ jahr: 2026, monat: 5, stammdaten: GGF, geburtsdatum: "1980-04-12", bundesland: "HB" }).bestandteile)).toBeUndefined();
  });

  it.each([
    ["Zahltag im Folgejahr", { monat: 12, zahltag: "2027-01-05" }, "nicht-unterstuetzt"],
    ["ohne Zahltag", { zahltag: "" }, "ungueltig"],
    ["ohne Bezeichnung", { einmalzahlung: { ...TANTIEME, bezeichnung: " " } }, "ungueltig"],
    ["kein Betrag", { einmalzahlung: { ...TANTIEME, betrag: 0 } }, "ungueltig"],
    ["Jahresarbeitslohn in Euro", { einmalzahlung: { ...TANTIEME, jahresarbeitslohn: 0.5 } }, "ungueltig"],
    ["Minijob", { stammdaten: { ...GGF, art: "minijob" as const, monatsgehalt: 500_00, konfession: null, umlagen: { u1: 0, u2: 0 } } }, "nicht-unterstuetzt"],
  ])("%s: Fehlerwert statt Rechnung", (_, mehr, grund) => {
    expect(lohnabrechnung(eingabe(mehr))).toMatchObject({ ok: false, grund });
  });
});

describe("voraussichtlicher Jahresarbeitslohn (R 39b.6 LStR)", () => {
  const gehalt = (betrag: number) =>
    rechne({ jahr: 2026, monat: 1, stammdaten: GGF, geburtsdatum: "1980-04-12", bundesland: "HB", entgelt: betrag }).bestandteile;
  const alle = Array.from({ length: 12 }, (_, i) => i + 1);
  const ohneSachbezug = () => 0;

  it("zählt gezahlten Lohn, das Entgelt des Monats und für den Rest das Monatsgehalt", () => {
    const r = voraussichtlicherJahresarbeitslohn({
      monat: 3,
      entgelt: 6500_00,
      monatsgehalt: 6000_00,
      sachbezugIm: ohneSachbezug,
      beschaeftigt: alle,
      abrechnungen: [
        { monat: 1, bestandteile: gehalt(5000_00) },
        { monat: 2, bestandteile: gehalt(5500_00) },
      ],
    });
    expect(r).toEqual({ betrag: 5000_00 + 5500_00 + 6500_00 + 9 * 6000_00, ohneAbrechnung: [] });
  });

  it("zählt frühere sonstige Bezüge des Jahres mit, künftige nicht", () => {
    const tantieme = rechne(eingabe()).bestandteile;
    const jahr = (monat: number) =>
      voraussichtlicherJahresarbeitslohn({
        monat,
        entgelt: 6000_00,
        monatsgehalt: 6000_00,
        sachbezugIm: ohneSachbezug,
        beschaeftigt: alle,
        abrechnungen: [{ monat: 5, bestandteile: tantieme }],
      }).betrag;
    expect(jahr(8)).toBe(92_000_00);
    expect(jahr(4)).toBe(72_000_00);
  });

  it("zählt pauschal besteuerten Lohn aus einem Minijob davor nicht", () => {
    const minijob = gehalt(556_00).map((b) => ({ ...b, steuerpflichtig: false, pauschalBesteuert: true }));
    const abrechnungen = [1, 2, 3, 4, 5].map((monat) => ({ monat, bestandteile: minijob }));
    const r = voraussichtlicherJahresarbeitslohn({
      monat: 6,
      entgelt: 6000_00,
      monatsgehalt: 6000_00,
      sachbezugIm: ohneSachbezug,
      beschaeftigt: alle,
      abrechnungen,
    });
    expect(r.betrag).toBe(7 * 6000_00);
  });

  it("nennt vergangene Monate ohne Abrechnung und lässt Monate ohne Beschäftigung weg", () => {
    const r = voraussichtlicherJahresarbeitslohn({
      monat: 6,
      entgelt: 6000_00,
      monatsgehalt: 6000_00,
      sachbezugIm: ohneSachbezug,
      beschaeftigt: [4, 5, 6, 7, 8],
      abrechnungen: [],
    });
    expect(r).toEqual({ betrag: 5 * 6000_00, ohneAbrechnung: [4, 5] });
  });

  it("zählt den Sachbezug Dienstwagen in jedem Monat mit, abgerechnet oder nicht", () => {
    // 40.000 € Listenpreis ohne Fahrten zur Arbeit: 400 € je Monat, überlassen ab März
    const stammdaten: LohnStammdaten = { ...GGF, dienstwagen: { listenpreis: 40_000_00, antrieb: "verbrenner", entfernungKm: 0, ab: "2026-03-01", bis: null } };
    const maerz = rechne({ jahr: 2026, monat: 3, stammdaten, geburtsdatum: "1980-04-12", bundesland: "HB" }).bestandteile;
    const r = voraussichtlicherJahresarbeitslohn({
      monat: 5,
      entgelt: 6000_00,
      monatsgehalt: 6000_00,
      sachbezugIm: (monat) => dienstwagenMonatswert(stammdaten.dienstwagen, monatsgrenzen(2026, monat)),
      beschaeftigt: alle,
      abrechnungen: [{ monat: 3, bestandteile: maerz }],
    });
    expect(r).toEqual({ betrag: 12 * 6000_00 + 10 * 400_00, ohneAbrechnung: [1, 2, 4] });
  });
});

describe("Einmalzahlung nach dem Austritt (R 39b.6 Abs. 3 LStR)", () => {
  const ausgeschieden = { ...GGF, austritt: "2025-09-30", steuerklasse: 6 as const };
  const zahlung = { ...TANTIEME, jahresarbeitslohn: 0, geschaetzt: false };
  const danach = (mehr: Partial<LohnabrechnungEingabe> = {}) => eingabe({ stammdaten: ausgeschieden, einmalzahlung: zahlung, ...mehr });

  it("rechnet nur die Einmalzahlung, ohne Gehalt", () => {
    // PAP-XML 2026: StKl VI, JRE4 0 €, SONSTB 20.000 €, KVZ 2,9 %, PVZ 1 → STS und BKS 3.547,00 €, SOLZS 0 €
    const r = rechne(danach());
    expect(r).toMatchObject({ brutto: 20_000_00, steuerBrutto: 20_000_00, svBrutto: 0, lohnsteuer: 3547_00, soli: 0, kirchensteuer: 319_23 });
    expect(r).toMatchObject({ netto: 16_133_77, auszahlung: 16_133_77, steuertage: 0, svTage: 0 });
    expect(r.bestandteile.map((b) => b.bezeichnung)).toEqual(["Tantieme 2025"]);
    expect(r.hinweise.join(" ")).toContain("nach dem Austritt");
  });

  it("rechnet keinen Sachbezug mehr für einen Dienstwagen ohne eingetragenes Ende", () => {
    const dienstwagen = { listenpreis: 40_000_00, antrieb: "verbrenner" as const, entfernungKm: 0, ab: "2025-01-01", bis: null };
    expect(rechne(danach({ stammdaten: { ...ausgeschieden, dienstwagen } }))).toEqual(rechne(danach()));
  });

  it("im Monat des Austritts bleibt das Gehalt", () => {
    expect(rechne(danach({ stammdaten: { ...ausgeschieden, austritt: "2026-05-31" } })).brutto).toBe(26_000_00);
  });

  it.each([
    ["ohne Einmalzahlung", { einmalzahlung: undefined }, "ungueltig", /keine Beschäftigung/],
    ["im Minijob", { stammdaten: { ...ausgeschieden, art: "minijob" as const } }, "ungueltig", /keine Beschäftigung/],
    ["mit vorgeschlagenem Jahresarbeitslohn", { einmalzahlung: TANTIEME }, "ungueltig", /Angaben der Person/],
    ["mit laufendem Entgelt", { entgelt: 100_00 }, "nicht-unterstuetzt", /nur eine Einmalzahlung/],
    ["mit einer Leistung", { leistungen: [{ art: "gutschein" as const, betrag: 50_00 }] }, "nicht-unterstuetzt", /nur eine Einmalzahlung/],
    ["mit Zahltag in einem anderen Monat", { zahltag: "2026-06-01" }, "nicht-unterstuetzt", /Zahltag und Monat/],
  ])("%s: Meldung statt Rechnung", (_, mehr, grund, meldung) => {
    expect(lohnabrechnung(danach(mehr))).toMatchObject({ ok: false, grund, meldung: expect.stringMatching(meldung) });
  });
});

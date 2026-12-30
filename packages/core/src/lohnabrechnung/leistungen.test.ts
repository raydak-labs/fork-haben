import { describe, expect, it } from "vitest";
import {
  type LeistungEingabe,
  lohnabrechnung,
  type LohnabrechnungEingabe,
  type LohnStammdaten,
  pauschaleSteuer,
  steuerfreieLeistungen,
  wiederkehrendeLeistungen,
} from "./index.ts";

const GGF: LohnStammdaten = {
  art: "ggf",
  monatsgehalt: 6000_00,
  eintritt: "2024-01-01",
  austritt: null,
  steuerklasse: 1,
  faktor: 1000,
  kinderfreibetraege: 0,
  konfession: null,
  kv: { art: "gesetzlich", zusatzbeitrag: 290 },
  pflege: { kinderlosenzuschlag: true, kinderUnter25: 0 },
  umlagen: { u1: null, u2: 0 },
  minijob: { rvBefreit: false, pauschsteuer: true },
};

const eingabe = (leistungen: LeistungEingabe[], mehr: Partial<LohnabrechnungEingabe> = {}): LohnabrechnungEingabe => ({
  jahr: 2026,
  monat: 8,
  stammdaten: GGF,
  geburtsdatum: "1980-04-12",
  bundesland: "HB",
  zahltag: "2026-08-28",
  leistungen,
  ...mehr,
});

function rechne(e: LohnabrechnungEingabe) {
  const r = lohnabrechnung(e);
  if (!r.ok) throw new Error(r.meldung);
  return r;
}

const INTERNET: LeistungEingabe = { art: "internet", betrag: 50_00 };
const GUTSCHEIN: LeistungEingabe = { art: "gutschein", betrag: 50_00 };
const ERHOLUNG: LeistungEingabe = { art: "erholung", betrag: 156_00, bisher: 0 };

describe("Leistungen neben dem Gehalt", () => {
  it("lassen Brutto, Steuern und Netto unberührt und kommen zur Auszahlung hinzu", () => {
    const ohne = rechne(eingabe([]));
    const mit = rechne(eingabe([INTERNET, ERHOLUNG]));
    const { bestandteile, pauschalBrutto, auszahlung, ...rest } = mit;
    expect(ohne).toMatchObject(rest);
    expect(pauschalBrutto).toBe(206_00);
    expect(auszahlung).toBe(ohne.auszahlung + 206_00);
    expect(bestandteile.slice(1).map((b) => [b.bezeichnung, b.laufend, b.leistung])).toEqual([
      // 25 % von 50 € = 12,50 €; 5,5 % davon = 0,6875 €, Bruchteile eines Cents fallen weg
      ["Internetzuschuss", true, { art: "internet", pauschal: 50_00, lohnsteuer: 12_50, soli: 68 }],
      // 25 % von 156 € = 39,00 €; 5,5 % davon = 2,145 €
      ["Erholungsbeihilfe", false, { art: "erholung", pauschal: 156_00, lohnsteuer: 39_00, soli: 2_14 }],
    ]);
    expect(pauschaleSteuer(bestandteile)).toEqual({ lohnsteuer: 51_50, soli: 2_82, kirchensteuer: 0 });
  });

  it.each([
    // 12,50 € und 39,00 € Lohnsteuer: 9 % sind 1,125 € und 3,51 €, 8 % sind 1,00 € und 3,12 €
    ["HB", 4_63],
    ["BW", 4_12],
  ] as const)("Kirchensteuerpflicht in %s: Kirchensteuer auf die pauschale Lohnsteuer trägt der Arbeitgeber", (bundesland, kirchensteuer) => {
    const ev = { bundesland, stammdaten: { ...GGF, konfession: "ev" as const } };
    const mit = rechne(eingabe([INTERNET, ERHOLUNG], ev));
    expect(pauschaleSteuer(mit.bestandteile)).toEqual({ lohnsteuer: 51_50, soli: 2_82, kirchensteuer });
    expect(mit.kirchensteuer).toBe(rechne(eingabe([], ev)).kirchensteuer);
    expect(mit.auszahlung).toBe(mit.netto + 206_00);
  });

  describe("Essenszuschuss (R 8.1 Abs. 7 Nr. 4 LStR)", () => {
    const essen = (mehr: Partial<Extract<LeistungEingabe, { art: "essen" }>> = {}): LeistungEingabe => ({
      art: "essen",
      mahlzeiten: 15,
      zuschuss: 7_67,
      eigenanteil: 0,
      ...mehr,
    });

    it.each([
      ["Höchstbetrag 2026: versteuert ist der Sachbezugswert 4,57 €", essen(), 68_55],
      ["Eigenanteil 3,00 €: versteuert sind 1,57 €", essen({ eigenanteil: 3_00 }), 23_55],
      ["Eigenanteil ab dem Sachbezugswert: ganz steuerfrei", essen({ eigenanteil: 4_57 }), 0],
      ["Eigenanteil über dem Sachbezugswert: ganz steuerfrei, keine negative Steuer", essen({ eigenanteil: 5_00 }), 0],
      ["Zuschuss unter dem Sachbezugswert: höchstens der Zuschuss", essen({ zuschuss: 2_00 }), 30_00],
    ])("%s", (_, l, pauschal) => {
      const { bestandteile, auszahlung, netto } = rechne(eingabe([l]));
      const betrag = bestandteile[1]!.betrag;
      expect(auszahlung).toBe(netto + betrag);
      expect(bestandteile[1]!.leistung).toMatchObject({ pauschal, lohnsteuer: Math.floor(pauschal / 4) });
      expect(steuerfreieLeistungen(bestandteile)).toBe(betrag - pauschal);
    });

    it.each([
      [2025, 66_00],
      [2027, 70_50],
    ])("Sachbezugswert %i für 15 Mahlzeiten: %i Cent", (jahr, pauschal) => {
      const { bestandteile } = rechne(eingabe([essen({ zuschuss: 7_00 })], { jahr, zahltag: `${jahr}-08-28` }));
      expect(bestandteile[1]!.leistung).toMatchObject({ pauschal });
    });

    it("rechnet das Beispiel mit 20 Mahlzeiten zu 1,70 € auf 15 Mahlzeiten: 25,50 € mal 25 % = 6,37 €", () => {
      // https://www.steuerschroeder.de/blog/sachbezugswerte-2027-fuer-mahlzeiten-und-dienstreisen/ (dort 34,00 € und 8,50 €)
      const { bestandteile } = rechne(eingabe([essen({ eigenanteil: 2_87 })]));
      expect(bestandteile[1]!.leistung).toMatchObject({ pauschal: 25_50, lohnsteuer: 6_37, soli: 35 });
    });

    it.each([
      ["über 7,67 € je Mahlzeit", essen({ zuschuss: 7_68 }), 2026, "nicht-unterstuetzt"],
      ["2025 über 7,50 €", essen({ zuschuss: 7_51 }), 2025, "nicht-unterstuetzt"],
      ["16 Mahlzeiten", essen({ mahlzeiten: 16 }), 2026, "nicht-unterstuetzt"],
      ["ohne Mahlzeiten", essen({ mahlzeiten: 0 }), 2026, "ungueltig"],
    ] as const)("%s: Fehlerwert statt Rechnung", (_, l, jahr, grund) => {
      expect(lohnabrechnung(eingabe([l], { jahr, zahltag: `${jahr}-08-28` }))).toMatchObject({ ok: false, grund });
    });
  });

  it("Gutschein bis 50 €: steuerfrei festgehalten, nicht ausgezahlt, auch mit Kirchensteuerpflicht", () => {
    const stammdaten = { ...GGF, konfession: "ev" as const };
    const ohne = rechne(eingabe([], { stammdaten }));
    const mit = rechne(eingabe([{ art: "gutschein", betrag: 50_00 }], { stammdaten }));
    expect(mit).toEqual({ ...ohne, bestandteile: [...ohne.bestandteile, mit.bestandteile[1]] });
    expect(mit.bestandteile[1]).toMatchObject({ pauschalBesteuert: false, steuerpflichtig: false, gesamtbrutto: false });
    expect(steuerfreieLeistungen(mit.bestandteile)).toBe(50_00);
    expect(lohnabrechnung(eingabe([{ art: "gutschein", betrag: 50_01 }]))).toMatchObject({ ok: false, grund: "nicht-unterstuetzt" });
  });

  it("übernimmt nur monatliche Leistungen in den nächsten Monat", () => {
    expect(wiederkehrendeLeistungen(rechne(eingabe([INTERNET, GUTSCHEIN, ERHOLUNG])).bestandteile)).toEqual([INTERNET, GUTSCHEIN]);
    expect(wiederkehrendeLeistungen(rechne(eingabe([ERHOLUNG])).bestandteile)).toEqual([]);
  });

  it("Erholungsbeihilfe bis 156 € im Kalenderjahr, auch in Teilen", () => {
    expect(lohnabrechnung(eingabe([{ art: "erholung", betrag: 56_00, bisher: 100_00 }])).ok).toBe(true);
    expect(lohnabrechnung(eingabe([{ art: "erholung", betrag: 56_01, bisher: 100_00 }]))).toMatchObject({ ok: false, grund: "nicht-unterstuetzt" });
  });

  it.each([
    ["Internet über 50 €", eingabe([{ art: "internet", betrag: 50_01 }]), "nicht-unterstuetzt"],
    ["kein Betrag", eingabe([{ art: "internet", betrag: 0 }]), "ungueltig"],
    ["doppelt", eingabe([INTERNET, INTERNET]), "ungueltig"],
    ["Erholungsbeihilfe im Folgejahr gezahlt", eingabe([ERHOLUNG], { monat: 12, zahltag: "2027-01-05" }), "nicht-unterstuetzt"],
    ["im Minijob", eingabe([INTERNET], { stammdaten: { ...GGF, art: "minijob", monatsgehalt: 500_00, umlagen: { u1: 0, u2: 0 } } }), "nicht-unterstuetzt"],
  ] as const)("%s: Fehlerwert statt Rechnung", (_, e, grund) => {
    expect(lohnabrechnung(e)).toMatchObject({ ok: false, grund });
  });

  it("Internetzuschuss für Dezember mit Zahltag im Januar ist laufender Arbeitslohn", () => {
    expect(lohnabrechnung(eingabe([INTERNET], { monat: 12, zahltag: "2027-01-05" })).ok).toBe(true);
  });
});

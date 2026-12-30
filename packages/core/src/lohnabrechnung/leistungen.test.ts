import { describe, expect, it } from "vitest";
import { type LeistungEingabe, lohnabrechnung, type LohnabrechnungEingabe, type LohnStammdaten, pauschaleSteuer, wiederkehrendeLeistungen } from "./index.ts";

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
const ERHOLUNG: LeistungEingabe = { art: "erholung", betrag: 156_00, bisher: 0 };

describe("pauschal versteuerte Leistungen (§ 40 Abs. 2 EStG)", () => {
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
    expect(pauschaleSteuer(bestandteile)).toEqual({ lohnsteuer: 51_50, soli: 2_82 });
  });

  it("übernimmt nur monatliche Leistungen in den nächsten Monat", () => {
    expect(wiederkehrendeLeistungen(rechne(eingabe([INTERNET, ERHOLUNG])).bestandteile)).toEqual([INTERNET]);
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
    ["mit Kirchensteuerpflicht", eingabe([INTERNET], { stammdaten: { ...GGF, konfession: "ev" } }), "nicht-unterstuetzt"],
    ["im Minijob", eingabe([INTERNET], { stammdaten: { ...GGF, art: "minijob", monatsgehalt: 500_00, umlagen: { u1: 0, u2: 0 } } }), "nicht-unterstuetzt"],
  ] as const)("%s: Fehlerwert statt Rechnung", (_, e, grund) => {
    expect(lohnabrechnung(e)).toMatchObject({ ok: false, grund });
  });

  it("Internetzuschuss für Dezember mit Zahltag im Januar ist laufender Arbeitslohn", () => {
    expect(lohnabrechnung(eingabe([INTERNET], { monat: 12, zahltag: "2027-01-05" })).ok).toBe(true);
  });
});

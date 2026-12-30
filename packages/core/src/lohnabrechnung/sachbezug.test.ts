import { describe, expect, it } from "vitest";
import {
  laufendesEntgelt,
  type LeistungEingabe,
  lohnabrechnung,
  type LohnabrechnungEingabe,
  type LohnStammdaten,
  voraussichtlicherJahresarbeitslohn,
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
  konfession: "ev",
  kv: { art: "gesetzlich", zusatzbeitrag: 290 },
  pflege: { kinderlosenzuschlag: true, kinderUnter25: 0 },
  umlagen: { u1: null, u2: 0 },
  minijob: { rvBefreit: false, pauschsteuer: true },
};

const ROLLER: LeistungEingabe = { art: "sachbezug", bezeichnung: "E-Roller", lohnwert: 60_00, umsatzsteuerwert: 240_00 };
const eingabe = (mehr: Partial<LohnabrechnungEingabe> = {}): LohnabrechnungEingabe => ({
  jahr: 2026,
  monat: 8,
  stammdaten: GGF,
  geburtsdatum: "1980-04-12",
  bundesland: "HB",
  zahltag: "2026-08-28",
  leistungen: [ROLLER],
  ...mehr,
});

function rechne(e: LohnabrechnungEingabe) {
  const r = lohnabrechnung(e);
  if (!r.ok) throw new Error(r.meldung);
  return r;
}

describe("Steuerpflichtiger Sachbezug", () => {
  it("wird versteuert wie ebenso viel Gehalt, aber nicht ausgezahlt", () => {
    const { bestandteile, auszahlung, ...rest } = rechne(eingabe());
    const { bestandteile: _, auszahlung: mehrGehalt, ...gehalt } = rechne(eingabe({ entgelt: 6060_00, leistungen: [] }));
    expect(rest).toEqual(gehalt);
    expect(rest).toMatchObject({ brutto: 6060_00, steuerBrutto: 6060_00, pauschalBrutto: 0 });
    expect(auszahlung).toBe(mehrGehalt - 60_00);
    expect(bestandteile[1]).toMatchObject({ bezeichnung: "E-Roller", betrag: 60_00, laufend: true, steuerpflichtig: true, gesamtbrutto: true });
    expect(laufendesEntgelt(bestandteile)).toBe(6000_00);
  });

  it("zählt bei einer Einmalzahlung zum laufenden Lohn und zum Jahresarbeitslohn", () => {
    const einmalzahlung = { art: "tantieme", bezeichnung: "Tantieme", betrag: 20_000_00, jahresarbeitslohn: 72_720_00, geschaetzt: false } as const;
    expect(rechne(eingabe({ einmalzahlung })).lohnsteuer).toBe(rechne(eingabe({ entgelt: 6060_00, leistungen: [], einmalzahlung })).lohnsteuer);
    const { bestandteile } = rechne(eingabe({ monat: 7, zahltag: "2026-07-28" }));
    // Juli abgerechnet mit 6.060 €, August bis Dezember mit Sachbezug, Januar bis Juni nur das Monatsgehalt
    expect(
      voraussichtlicherJahresarbeitslohn({
        monat: 8,
        entgelt: 6000_00,
        sachbezugIm: (monat) => (monat >= 8 ? 60_00 : 0),
        monatsgehalt: 6000_00,
        beschaeftigt: Array.from({ length: 12 }, (_, i) => i + 1),
        abrechnungen: [{ monat: 7, bestandteile }],
      }).betrag,
    ).toBe(72_000_00 + 6 * 60_00);
  });

  it("steht neben einem Dienstwagen aus den Stammdaten: beide zählen zum Brutto, keiner wird ausgezahlt", () => {
    const dienstwagen = { listenpreis: 42_000_00, entfernungKm: 15, ab: "2026-01-01", bis: null, antrieb: "verbrenner" as const };
    const r = rechne(eingabe({ stammdaten: { ...GGF, dienstwagen } }));
    const { auszahlung: mehrGehalt, lohnsteuer } = rechne(eingabe({ entgelt: 6669_00, leistungen: [] }));
    expect(r).toMatchObject({ brutto: 6669_00, steuerBrutto: 6669_00, sachbezugKfz: 609_00, lohnsteuer, auszahlung: mehrGehalt - 669_00 });
    expect(laufendesEntgelt(r.bestandteile)).toBe(6000_00);
    expect(wiederkehrendeLeistungen(r.bestandteile)).toEqual([ROLLER]);
    const abrechnungen = [{ monat: 7, bestandteile: r.bestandteile }];
    const jahr = { monat: 8, entgelt: 6000_00, monatsgehalt: 6000_00, sachbezugIm: () => 669_00, beschaeftigt: [7, 8], abrechnungen };
    expect(voraussichtlicherJahresarbeitslohn(jahr).betrag).toBe(2 * 6669_00);
  });

  it("geht in den nächsten Monat über, auch ohne Lohnwert", () => {
    const rad: LeistungEingabe = { art: "sachbezug", bezeichnung: "Dienstrad", lohnwert: 0, umsatzsteuerwert: 20_00 };
    for (const l of [ROLLER, rad]) expect(wiederkehrendeLeistungen(rechne(eingabe({ leistungen: [l] })).bestandteile)).toEqual([l]);
    const ohne = rechne(eingabe({ leistungen: [] }));
    expect(rechne(eingabe({ leistungen: [rad] }))).toMatchObject({ brutto: 6000_00, lohnsteuer: ohne.lohnsteuer, auszahlung: ohne.auszahlung });
  });

  it.each([
    [
      "im Minijob",
      eingabe({ stammdaten: { ...GGF, art: "minijob", monatsgehalt: 500_00, konfession: null, umlagen: { u1: 0, u2: 0 } } }),
      "nicht-unterstuetzt",
    ],
    ["ohne Werte", eingabe({ leistungen: [{ ...ROLLER, lohnwert: 0, umsatzsteuerwert: 0 }] }), "ungueltig"],
    ["negativ", eingabe({ leistungen: [{ ...ROLLER, lohnwert: -1 }] }), "ungueltig"],
    ["ohne Bezeichnung", eingabe({ leistungen: [{ ...ROLLER, bezeichnung: " " }] }), "ungueltig"],
    ["zweimal", eingabe({ leistungen: [ROLLER, ROLLER] }), "ungueltig"],
    ["höher als das Netto", eingabe({ entgelt: 100_00, leistungen: [{ ...ROLLER, lohnwert: 6000_00 }] }), "nicht-unterstuetzt"],
  ] as const)("%s: Fehlerwert statt Rechnung", (_, e, grund) => {
    expect(lohnabrechnung(e)).toMatchObject({ ok: false, grund });
  });
});

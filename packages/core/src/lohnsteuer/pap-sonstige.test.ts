import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LohnsteuerSonstigeEingabe, lohnsteuerSonstigerBezug } from "./index.ts";

/**
 * Vergleichswerte aus dem amtlichen PAP-XML selbst: `Lohnsteuer2025.xml` und `Lohnsteuer2026.xml` maschinell in eine
 * Java-Klasse umgesetzt (jedes EVAL, IF und EXECUTE wörtlich, `BigDecimal` wie vom BMF vorausgesetzt) und mit Zufallsfällen
 * ausgeführt. Von 20.000 Fällen je Jahr und noch einmal so vielen mit Altersentlastungsbetrag, alle ohne Abweichung, steht
 * hier eine Auswahl je Steuerklasse und Krankenversicherung samt den Grenzfällen beim Solidaritätszuschlag. Es sind keine
 * Antworten der Schnittstelle des BMF.
 */
type Fall = { eingabe: LohnsteuerSonstigeEingabe; STS: number; SOLZS: number; BKS: number };
const faelle = (jahr: number): Fall[] => JSON.parse(readFileSync(new URL(`../../test-fixtures/lohnsteuer/sonstige-${jahr}.json`, import.meta.url), "utf8"));

describe.each([2025, 2026])("sonstige Bezüge %i gegen das amtliche PAP-XML", (jahr) => {
  it("deckt alle Steuerklassen, private und gesetzliche Krankenversicherung ab", () => {
    expect(new Set(faelle(jahr).map((f) => `${f.eingabe.STKL}/${f.eingabe.PKV}`)).size).toBe(12);
  });

  it.each(faelle(jahr).map((f) => [JSON.stringify(f.eingabe), f] as const))("%s", (_, { eingabe, STS, SOLZS, BKS }) => {
    expect(lohnsteuerSonstigerBezug(jahr, eingabe)).toEqual({ ok: true, STS, SOLZS, BKS });
  });
});

describe("sonstige Bezüge, Grenzen", () => {
  const GF = { STKL: 1, KRV: 1, ALV: 1, PKV: 1, PKPV: 600_00 } as const;

  it("erhebt den Solidaritätszuschlag in Steuerklasse III erst über der doppelten Freigrenze (§ 3 Abs. 4a SolZG)", () => {
    // Jahressteuer mit Bezug in Klasse III zwischen 20.350 € und 40.700 €, in Klasse I über 20.350 €
    const lohn = { ...GF, JRE4: 100_000_00, SONSTB: 20_000_00 };
    expect(lohnsteuerSonstigerBezug(2026, { ...lohn, STKL: 3 })).toMatchObject({ ok: true, SOLZS: 0 });
    const eins = lohnsteuerSonstigerBezug(2026, lohn);
    expect(eins.ok && eins.SOLZS).toBe(eins.ok && Math.floor((eins.STS * 55) / 1000));
    expect(eins.ok && eins.SOLZS).toBeGreaterThan(0);
  });

  it("ist ohne Bezug null", () => {
    expect(lohnsteuerSonstigerBezug(2026, { ...GF, R: 1, JRE4: 60_000_00, SONSTB: 0 })).toEqual({ ok: true, STS: 0, SOLZS: 0, BKS: 0 });
  });

  it("rechnet 2027 vorläufig nach dem PAP 2026, wie den laufenden Arbeitslohn (BMF-Schreiben vom 4.12.2026)", () => {
    const e = { ...GF, JRE4: 60_000_00, SONSTB: 10_000_00 };
    expect(lohnsteuerSonstigerBezug(2027, e)).toEqual(lohnsteuerSonstigerBezug(2026, e));
  });

  it("rechnet kein Jahr ohne hinterlegten PAP und keinen Fall, den auch `lohnsteuer` ablehnt", () => {
    const e = { ...GF, JRE4: 60_000_00, SONSTB: 10_000_00 };
    expect(lohnsteuerSonstigerBezug(2028, e)).toEqual({ ok: false, grund: "nicht-hinterlegt", meldung: "Lohnsteuer 2028 ist noch nicht hinterlegt." });
    expect(lohnsteuerSonstigerBezug(2026, { ...e, STKL: 4, f: 950 })).toMatchObject({ ok: false, grund: "nicht-unterstuetzt" });
    expect(lohnsteuerSonstigerBezug(2026, { ...e, JRE4: -1 })).toMatchObject({ ok: false, grund: "ungueltig" });
    expect(lohnsteuerSonstigerBezug(2026, { ...e, SONSTB: 0.5 })).toMatchObject({ ok: false, grund: "ungueltig" });
  });
});

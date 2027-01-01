import type { Cents } from "../money.ts";
import { mre4alte } from "./altersentlastung.ts";
import { alsGanzzahl, type Dezimal, ganzzahl, geteilt, groesser, groesster, mal, minus, NULL, plus, runden } from "./dezimal.ts";
import { mlstjahr, mztabfb, type PapEingabe, type PapJahr, upevp, ZAHL100 } from "./pap.ts";

/**
 * Lohnsteuer, Solidaritätszuschlag und Bemessungsgrundlage der Kirchensteuer für einen sonstigen Bezug (Einmalzahlung,
 * etwa eine Tantieme) nach § 39b Abs. 3 EStG: Jahressteuer mit dem Bezug minus Jahressteuer ohne ihn.
 *
 * MSONST mit MOSONST, MRE4SONST, STSMIN und MSOLZSTS (PAP 2026 Seiten 33 bis 37, im PAP 2025 dieselbe Rechnung), von Hand
 * übertragen wie `pap.ts` und mit denselben Grenzen: ohne Versorgungsbezüge, Jahresfreibetrag und -hinzurechnungsbetrag,
 * Faktorverfahren und Vermögensbeteiligungen. Entschädigungen (§ 24 Nr. 1 EStG, im PAP JRE4ENT und SONSTENT) rechnet
 * der PAP ohne Vorsorgepauschale; auch sie fehlen.
 */

export interface PapSonstigeEingabe {
  /**
   * Voraussichtlicher Jahresarbeitslohn ohne den sonstigen Bezug in Cent. Im selben Jahr schon gezahlte sonstige Bezüge
   * gehören dazu (Erläuterung zu JRE4 im PAP).
   */
  JRE4: Cents;
  /** Sonstiger Bezug in Cent */
  SONSTB: Cents;
}

/** Ausgaben des PAP in Cent */
export interface PapSonstigeAusgabe {
  /** Lohnsteuer für den sonstigen Bezug, volle Euro */
  STS: Cents;
  /** Solidaritätszuschlag für den sonstigen Bezug */
  SOLZS: Cents;
  /** Bemessungsgrundlage des sonstigen Bezugs für die Kirchenlohnsteuer */
  BKS: Cents;
}

/** MOSONST und MRE4SONST mit MRE4ALTE und MLSTJAHR: Jahressteuer in Euro auf einen Jahresarbeitslohn in Cent, ohne und mit Kinderfreibeträgen */
function jahressteuer(e: PapEingabe, jahreslohn: Cents, p: PapJahr): { ohneKinder: Dezimal; mitKindern: Dezimal; KZTAB: 1 | 2 } {
  const ZRE4J = geteilt(ganzzahl(jahreslohn), ZAHL100, 2, "ab");
  const ZRE4 = groesster(minus(ZRE4J, mre4alte(e, ZRE4J)), NULL);
  const { ZTABFB, KZTAB, KFB } = mztabfb(e, ZRE4, p);
  const VSP = upevp(e, ZRE4J, p);
  const steuer = (freibetraege: Dezimal) => mlstjahr(e, ZRE4, freibetraege, KZTAB, VSP, p);
  return { ohneKinder: steuer(ZTABFB), mitKindern: steuer(plus(ZTABFB, KFB)), KZTAB };
}

export function papSonstigerBezug(e: PapEingabe, s: PapSonstigeEingabe, p: PapJahr): PapSonstigeAusgabe {
  const ohne = jahressteuer(e, s.JRE4, p);
  const mit = jahressteuer(e, s.JRE4 + s.SONSTB, p);
  const STS = groesster(mal(runden(minus(mit.ohneKinder, ohne.ohneKinder), 0, "ab"), ZAHL100), NULL);
  // MSOLZSTS vergleicht mit dem SOLZFREI, das MSOLZ vorher mit KZTAB multipliziert hat: in Steuerklasse III doppelt
  // (§ 3 Abs. 4a SolZG). Die Milderungszone gilt für sonstige Bezüge nicht (§ 4 Satz 4 SolZG).
  const SOLZS = groesser(mit.mitKindern, mal(p.SOLZFREI, ganzzahl(mit.KZTAB))) ? geteilt(mal(STS, p.solzSatz), ZAHL100, 0, "ab") : NULL;
  return { STS: alsGanzzahl(STS), SOLZS: alsGanzzahl(SOLZS), BKS: e.R > 0 ? alsGanzzahl(STS) : 0 };
}

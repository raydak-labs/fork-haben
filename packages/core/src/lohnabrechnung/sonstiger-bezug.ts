import { lohnkirchensteuer, lohnsteuerSonstigerBezug, type LohnsteuerEingabe } from "../lohnsteuer/index.ts";
import type { Cents } from "../money.ts";
import type { Bestandteil, Einmalzahlung, LohnabrechnungEingabe, LohnabrechnungErgebnis, SonstigerBezug } from "./typen.ts";

/*
 * Einmalzahlung als sonstiger Bezug (§ 39b Abs. 3 EStG, R 39b.6 LStR): Die Lohnsteuer ist der Unterschied der Jahressteuer
 * mit und ohne sie. Grundlage ist der voraussichtliche Jahresarbeitslohn: der schon gezahlte laufende Arbeitslohn, der
 * für den Rest des Jahres erwartete und frühere sonstige Bezüge; künftige sonstige Bezüge zählen nicht (R 39b.6 LStR).
 *
 * Sie gehört in das Jahr, in dem sie zufließt (§ 38a Abs. 1 Satz 3 EStG), der laufende Lohn in das Jahr, in dem der Monat
 * endet (Satz 2). Fallen beide auseinander, gehörte eine Abrechnung in zwei Lohnkonten: nicht unterstützt. Einem
 * beherrschenden Gesellschafter fließt sie schon mit der Fälligkeit zu (BFH vom 5.6.2024, VI R 20/22); `zahltag` ist dann
 * der Tag der Fälligkeit.
 */

type Fehler = Extract<LohnabrechnungErgebnis, { ok: false }>;
const fehler = (grund: Fehler["grund"], meldung: string): Fehler => ({ ok: false, grund, meldung });

const summe = (teile: readonly Bestandteil[]) => teile.reduce((s, b) => s + b.betrag, 0);

/** Laufender Barlohn einer Abrechnung (Gehalt oder Lohn im Minijob), ohne Einmalzahlungen und Sachbezug */
export const laufendesEntgelt = (bestandteile: readonly Bestandteil[]): Cents => summe(bestandteile.filter((b) => b.laufend && b.gesamtbrutto && !b.sachbezug));

/** Steuerpflichtige sonstige Bezüge einer Abrechnung */
export const sonstigeBezuege = (bestandteile: readonly Bestandteil[]): Cents => summe(bestandteile.filter((b) => b.sonstigerBezug));

/** Die Eingabe, aus der die Einmalzahlung einer gespeicherten Abrechnung entstanden ist */
export function einmalzahlungAus(bestandteile: readonly Bestandteil[]): Einmalzahlung | undefined {
  const b = bestandteile.find((teil) => teil.sonstigerBezug);
  if (!b?.sonstigerBezug) return undefined;
  const { art, jahresarbeitslohn, geschaetzt } = b.sonstigerBezug;
  return { art, bezeichnung: b.bezeichnung, betrag: b.betrag, jahresarbeitslohn, geschaetzt };
}

export interface JahresarbeitslohnEingabe {
  /** Monat der Einmalzahlung, 1 bis 12, mit seinem laufenden Entgelt */
  monat: number;
  entgelt: Cents;
  monatsgehalt: Cents;
  /** Laufender Sachbezug, der in diesem Monat zum Entgelt hinzukommt */
  sachbezugIm: (monat: number) => Cents;
  /** Monate der Beschäftigung im Jahr */
  beschaeftigt: readonly number[];
  /** Die anderen nicht stornierten Abrechnungen des Jahres */
  abrechnungen: readonly { monat: number; bestandteile: readonly Bestandteil[] }[];
}

/**
 * Vorschlag für den voraussichtlichen Jahresarbeitslohn ohne die Einmalzahlung. Ein Monat ohne Abrechnung zählt mit dem
 * Monatsgehalt und dem Sachbezug; `ohneAbrechnung` nennt davon die vergangenen, deren wirklichen Lohn Haben nicht kennt.
 */
export function voraussichtlicherJahresarbeitslohn(e: JahresarbeitslohnEingabe): { betrag: Cents; ohneAbrechnung: number[] } {
  const abrechnungVon = (monat: number) => e.abrechnungen.find((a) => a.monat === monat);
  const lohn = (monat: number): Cents => {
    if (monat === e.monat) return e.entgelt + e.sachbezugIm(monat);
    const a = abrechnungVon(monat);
    if (!a) return e.monatsgehalt + e.sachbezugIm(monat);
    // Pauschal besteuerter Lohn aus einem Minijob davor bleibt außer Ansatz (§ 40a Abs. 5, § 40 Abs. 3 Satz 3 EStG)
    const steuerpflichtig = a.bestandteile.filter((b) => b.steuerpflichtig);
    return summe(steuerpflichtig.filter((b) => b.laufend && b.gesamtbrutto)) + (monat < e.monat ? sonstigeBezuege(steuerpflichtig) : 0);
  };
  return {
    betrag: e.beschaeftigt.reduce((s, monat) => s + lohn(monat), 0),
    ohneAbrechnung: e.beschaeftigt.filter((monat) => monat < e.monat && !abrechnungVon(monat)),
  };
}

function pruefe(e: LohnabrechnungEingabe, z: Einmalzahlung): Fehler | null {
  if (e.stammdaten.art !== "ggf") return fehler("nicht-unterstuetzt", "Eine Einmalzahlung ist nur für Gesellschafter-Geschäftsführer unterstützt.");
  if (!Number.isSafeInteger(z.betrag) || z.betrag <= 0) return fehler("ungueltig", "Die Einmalzahlung muss ein positiver Betrag in Cent sein.");
  if (!Number.isSafeInteger(z.jahresarbeitslohn) || z.jahresarbeitslohn < 0) {
    return fehler("ungueltig", "Der voraussichtliche Jahresarbeitslohn muss ein Betrag in Cent sein.");
  }
  if (!z.bezeichnung.trim()) return fehler("ungueltig", "Die Einmalzahlung braucht eine Bezeichnung.");
  if (!e.zahltag) return fehler("ungueltig", "Für eine Einmalzahlung fehlt der Zahltag.");
  if (Number(e.zahltag.slice(0, 4)) !== e.jahr) {
    return fehler(
      "nicht-unterstuetzt",
      `Eine Einmalzahlung gehört in das Jahr, in dem sie gezahlt wird (§ 38a Abs. 1 Satz 3 EStG). Rechne sie in einem Monat ab, dessen Zahltag im selben Jahr liegt; ${e.jahr} mit Zahltag ${e.zahltag.slice(0, 4)} ist nicht unterstützt. Bei einem beherrschenden Gesellschafter zählt der Tag der Fälligkeit als Zahltag.`,
    );
  }
  return null;
}

/** Rechnet die Einmalzahlung mit denselben Lohnsteuermerkmalen wie den laufenden Lohn */
export function rechneEinmalzahlung(
  e: LohnabrechnungEingabe,
  z: Einmalzahlung,
  merkmale: LohnsteuerEingabe,
): Fehler | { bestandteil: Bestandteil & { sonstigerBezug: SonstigerBezug } } {
  const beanstandet = pruefe(e, z);
  if (beanstandet) return beanstandet;
  const { LZZ: _, RE4: __, ...rest } = merkmale;
  const st = lohnsteuerSonstigerBezug(e.jahr, { ...rest, JRE4: z.jahresarbeitslohn, SONSTB: z.betrag });
  if (!st.ok) return st;
  return {
    bestandteil: {
      bezeichnung: z.bezeichnung.trim(),
      betrag: z.betrag,
      laufend: false,
      steuerpflichtig: true,
      pauschalBesteuert: false,
      svPflichtig: false,
      gesamtbrutto: true,
      sonstigerBezug: {
        art: z.art,
        jahresarbeitslohn: z.jahresarbeitslohn,
        geschaetzt: z.geschaetzt,
        lohnsteuer: st.STS,
        soli: st.SOLZS,
        kirchensteuer: e.stammdaten.konfession ? lohnkirchensteuer(st.BKS, e.bundesland) : 0,
      },
    },
  };
}

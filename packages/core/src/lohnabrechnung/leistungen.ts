import { lohnkirchensteuer } from "../lohnsteuer/index.ts";
import type { Cents } from "../money.ts";
import { pruefeSachbezug, sachbezugAus, sachbezugBestandteil, sachbezugImBrutto } from "./sachbezug.ts";
import type { Bestandteil, Leistung, LeistungEingabe, LohnabrechnungEingabe, LohnabrechnungErgebnis } from "./typen.ts";

/*
 * Leistungen neben dem Gehalt, deren Lohnsteuer der Arbeitgeber mit 25 % pauschal übernimmt (§ 40 Abs. 2 Satz 1, Abs. 3
 * EStG). Bei der Einkommensteuer des Beschäftigten bleiben sie außer Ansatz (§ 40 Abs. 3 Satz 3 EStG), sie stehen deshalb
 * nicht im steuerpflichtigen Arbeitslohn und kommen nach dem Netto zur Auszahlung hinzu:
 * - Nr. 5: Zuschuss zu den Aufwendungen für die Internetnutzung, zusätzlich zum ohnehin geschuldeten Arbeitslohn. Bis
 *   50 € im Monat genügt die Erklärung des Beschäftigten (R 40.2 Abs. 5 LStR); darüber braucht es Nachweise, die Haben
 *   nicht prüft.
 * - Nr. 3: Erholungsbeihilfe, im Kalenderjahr höchstens 156 € für den Beschäftigten. Die Beträge für Ehegatten und Kinder
 *   rechnet Haben nicht.
 * - Nr. 1: Zuschuss zu arbeitstäglichen Mahlzeiten (Essensmarken, digitale Essenszuschüsse). Er zählt nicht mit seinem
 *   Betrag, sondern mit dem Sachbezugswert abzüglich dessen, was der Beschäftigte selbst zahlt; der Rest ist steuerfrei
 *   (R 8.1 Abs. 7 Nr. 4, R 40.2 Abs. 1 Nr. 1 LStR). Voraussetzung sind höchstens 3,10 € über dem Sachbezugswert und eine
 *   Mahlzeit je Arbeitstag. Bis 15 Zuschüsse im Monat muss der Arbeitgeber Abwesenheiten nicht einzeln feststellen; mehr
 *   rechnet Haben nicht.
 * Steuerfrei und ohne Auszahlung ist der Gutschein: Sachbezüge bis 50 € im Kalendermonat bleiben außer Ansatz, ein Gutschein
 * aber nur zusätzlich zum ohnehin geschuldeten Arbeitslohn (§ 8 Abs. 2 Satz 11 EStG). Es ist eine Freigrenze: Darüber ist der
 * ganze Betrag steuerpflichtig. Die Rechnung des Anbieters bucht der Beleg, die Abrechnung hält den Bezug nur für das
 * Lohnkonto fest (§ 4 Abs. 2 LStDV).
 * Auf die pauschale Lohnsteuer kommen 5,5 % Solidaritätszuschlag ohne Freigrenze, die nur den Abzug nach § 39b EStG und
 * die Einkommensteuer betrifft (§ 3 Abs. 3 bis 4a, § 4 SolZG). Kirchensteuer fällt nur für Mitglieder an, mit dem Satz des
 * Landes (Nachweisverfahren, Erlasse vom 8.8.2016, https://datenbank.nwb.de/Dokument/631185/). Den ermäßigten Satz für alle
 * Beschäftigten (vereinfachtes Verfahren, Kz 47) rechnet Haben nicht. Bruchteile eines Cents fallen weg.
 */

type Fehler = Extract<LohnabrechnungErgebnis, { ok: false }>;
const fehler = (grund: Fehler["grund"], meldung: string): Fehler => ({ ok: false, grund, meldung });

export const INTERNET_HOECHSTENS: Cents = 50_00;
export const GUTSCHEIN_HOECHSTENS: Cents = 50_00;
export const ERHOLUNG_HOECHSTENS: Cents = 156_00;

/**
 * Sachbezugswert eines Mittag- oder Abendessens je Kalenderjahr: ein Dreißigstel des Monatswerts (§ 2 Abs. 1 und 6 SvEV).
 * 2025: 132 €, 2026: 137 € (https://dserver.bundestag.de/brd/2025/0618-25.pdf), 2027: 141 € (BR-Drs. 503/26, verkündet in
 * https://www.recht.bund.de/bgbl/1/2026/324/VO.html)
 */
const SACHBEZUGSWERT_ESSEN: Readonly<Record<number, Cents>> = { 2025: 4_40, 2026: 4_57, 2027: 4_70 };
const ESSEN_UEBER_SACHBEZUGSWERT: Cents = 3_10;
export const ESSEN_MAHLZEITEN = 15;

/** Höchster Zuschuss je Mahlzeit; ohne hinterlegten Sachbezugswert unbekannt */
export const essenszuschussHoechstens = (jahr: number): Cents | undefined => {
  const sachbezugswert = SACHBEZUGSWERT_ESSEN[jahr];
  return sachbezugswert === undefined ? undefined : sachbezugswert + ESSEN_UEBER_SACHBEZUGSWERT;
};

const NAMEN = { internet: "Internetzuschuss", erholung: "Erholungsbeihilfe", essen: "Essenszuschuss", gutschein: "Gutschein (Sachbezug)" } as const;

type PauschalOderFrei = Exclude<LeistungEingabe, { art: "sachbezug" }>;

const betragVon = (l: PauschalOderFrei): Cents => (l.art === "essen" ? l.mahlzeiten * l.zuschuss : l.betrag);

/** Bemessungsgrundlage der pauschalen Lohnsteuer; je Mahlzeit nie mehr als der Zuschuss */
function pauschalVon(l: PauschalOderFrei, jahr: number): Cents {
  if (l.art === "gutschein") return 0;
  if (l.art !== "essen") return l.betrag;
  return l.mahlzeiten * Math.min(l.zuschuss, Math.max(0, SACHBEZUGSWERT_ESSEN[jahr]! - l.eigenanteil));
}

const summe = (teile: readonly Bestandteil[], wert: (l: Leistung, b: Bestandteil) => Cents) =>
  teile.reduce((s, b) => s + (b.leistung ? wert(b.leistung, b) : 0), 0);

/** Pauschale Steuern, die der Arbeitgeber für die Leistungen einer Abrechnung trägt (nicht im Minijob, `sv.pauschsteuer`) */
export const pauschaleSteuer = (bestandteile: readonly Bestandteil[]): { lohnsteuer: Cents; soli: Cents; kirchensteuer: Cents } => ({
  lohnsteuer: summe(bestandteile, (l) => l.lohnsteuer),
  soli: summe(bestandteile, (l) => l.soli),
  kirchensteuer: summe(bestandteile, (l) => l.kirchensteuer ?? 0),
});

export const pauschaleSteuerGesamt = (bestandteile: readonly Bestandteil[]): Cents => {
  const { lohnsteuer, soli, kirchensteuer } = pauschaleSteuer(bestandteile);
  return lohnsteuer + soli + kirchensteuer;
};

/** Leistung, die nach dem Netto zur Auszahlung hinzukommt; einen Gutschein bekommt der Beschäftigte vom Anbieter */
export const istAusgezahlteLeistung = (b: Bestandteil): boolean => b.leistung !== undefined && b.leistung.art !== "gutschein";

export const ausgezahlteLeistungen = (bestandteile: readonly Bestandteil[]): Cents =>
  bestandteile.filter(istAusgezahlteLeistung).reduce((s, b) => s + b.betrag, 0);

/** Was die Auszahlung vom Netto unterscheidet, ohne den Zuschuss zur Krankenversicherung */
export const nachDemNetto = (bestandteile: readonly Bestandteil[]): Cents => ausgezahlteLeistungen(bestandteile) - sachbezugImBrutto(bestandteile);

/** Bezüge, die mit § 40 Abs. 2 EStG pauschal besteuert sind */
export const pauschalBesteuerteLeistungen = (bestandteile: readonly Bestandteil[]): Cents => summe(bestandteile, (l) => l.pauschal);

/** Steuerfreier Teil der Leistungen */
export const steuerfreieLeistungen = (bestandteile: readonly Bestandteil[]): Cents => summe(bestandteile, (l, b) => b.betrag - l.pauschal);

export const leistungVon = (bestandteile: readonly Bestandteil[], art: Leistung["art"]): Cents =>
  bestandteile.filter((b) => b.leistung?.art === art).reduce((s, b) => s + b.betrag, 0);

/** Leistungen, die auch im nächsten Monat zu erwarten sind */
export const wiederkehrendeLeistungen = (bestandteile: readonly Bestandteil[]): LeistungEingabe[] => {
  const sachbezug = sachbezugAus(bestandteile);
  return [
    ...(["internet", "gutschein"] as const).flatMap((art) => {
      const betrag = leistungVon(bestandteile, art);
      return betrag > 0 ? [{ art, betrag }] : [];
    }),
    ...(sachbezug ? [{ art: "sachbezug" as const, ...sachbezug }] : []),
  ];
};

const euro = (cents: Cents) => `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 })} €`;

function pruefeEssen(jahr: number, l: Extract<LeistungEingabe, { art: "essen" }>): Fehler | null {
  const hoechstens = essenszuschussHoechstens(jahr);
  if (hoechstens === undefined) return fehler("nicht-hinterlegt", `Der Sachbezugswert für Mahlzeiten ${jahr} ist noch nicht hinterlegt.`);
  if (![l.mahlzeiten, l.zuschuss].every((n) => Number.isSafeInteger(n) && n > 0) || !Number.isSafeInteger(l.eigenanteil) || l.eigenanteil < 0) {
    return fehler("ungueltig", "Der Essenszuschuss braucht die Zahl der Mahlzeiten und den Zuschuss je Mahlzeit.");
  }
  if (l.mahlzeiten > ESSEN_MAHLZEITEN) {
    return fehler(
      "nicht-unterstuetzt",
      `Mehr als ${ESSEN_MAHLZEITEN} Essenszuschüsse im Monat brauchen Nachweise über jeden Arbeitstag (R 8.1 Abs. 7 Nr. 4 LStR) und sind nicht unterstützt.`,
    );
  }
  return l.zuschuss > hoechstens
    ? fehler(
        "nicht-unterstuetzt",
        `Ein Essenszuschuss über ${euro(hoechstens)} je Mahlzeit ist ${jahr} voll steuerpflichtiger Arbeitslohn und nicht unterstützt.`,
      )
    : null;
}

function pruefe(e: LohnabrechnungEingabe, l: LeistungEingabe): Fehler | null {
  if (l.art === "sachbezug") return pruefeSachbezug(e, l);
  const name = NAMEN[l.art];
  if (e.stammdaten.art !== "ggf") return fehler("nicht-unterstuetzt", `${name} ist nur für Gesellschafter-Geschäftsführer unterstützt.`);
  if (l.art === "essen") return pruefeEssen(e.jahr, l);
  if (!Number.isSafeInteger(l.betrag) || l.betrag <= 0) return fehler("ungueltig", `${name}: Der Betrag muss ein positiver Betrag in Cent sein.`);
  if (l.art === "internet") {
    return l.betrag > INTERNET_HOECHSTENS
      ? fehler(
          "nicht-unterstuetzt",
          `${name} über ${euro(INTERNET_HOECHSTENS)} im Monat braucht Einzelnachweise (R 40.2 Abs. 5 LStR) und ist nicht unterstützt.`,
        )
      : null;
  }
  if (l.art === "gutschein") {
    return l.betrag > GUTSCHEIN_HOECHSTENS
      ? fehler("nicht-unterstuetzt", `Ein Gutschein über ${euro(GUTSCHEIN_HOECHSTENS)} im Monat ist voll steuerpflichtig und nicht unterstützt.`)
      : null;
  }
  if (Number(e.zahltag?.slice(0, 4)) !== e.jahr) {
    return fehler(
      "nicht-unterstuetzt",
      `${name} gehört in das Jahr, in dem sie gezahlt wird. Rechne sie in einem Monat ab, dessen Zahltag im selben Jahr liegt.`,
    );
  }
  if (l.betrag + l.bisher > ERHOLUNG_HOECHSTENS) {
    return fehler(
      "nicht-unterstuetzt",
      `${name} über ${euro(ERHOLUNG_HOECHSTENS)} im Kalenderjahr ist nicht unterstützt (§ 40 Abs. 2 Satz 1 Nr. 3 EStG); im Jahr ${e.jahr} sind schon ${euro(l.bisher)} abgerechnet.`,
    );
  }
  return null;
}

/** Bestandteil der Abrechnung mit der pauschalen Steuer des Arbeitgebers */
function bestandteil(l: PauschalOderFrei, { jahr, stammdaten, bundesland }: LohnabrechnungEingabe): Bestandteil & { leistung: Leistung } {
  const pauschal = pauschalVon(l, jahr);
  const lohnsteuer = Math.floor((pauschal * 25) / 100);
  const kirchensteuer = stammdaten.konfession ? lohnkirchensteuer(lohnsteuer, bundesland) : 0;
  return {
    bezeichnung: NAMEN[l.art],
    betrag: betragVon(l),
    laufend: l.art !== "erholung",
    steuerpflichtig: false,
    pauschalBesteuert: pauschal > 0,
    svPflichtig: false,
    gesamtbrutto: false,
    leistung: {
      art: l.art,
      pauschal,
      lohnsteuer,
      soli: Math.floor((lohnsteuer * 55) / 1000),
      ...(kirchensteuer > 0 ? { kirchensteuer } : {}),
      ...(l.art === "essen" ? { essen: { mahlzeiten: l.mahlzeiten, zuschuss: l.zuschuss, eigenanteil: l.eigenanteil } } : {}),
    },
  };
}

export function rechneLeistungen(e: LohnabrechnungEingabe): Fehler | { bestandteile: Bestandteil[] } {
  const leistungen = e.leistungen ?? [];
  if (new Set(leistungen.map((l) => l.art)).size !== leistungen.length) return fehler("ungueltig", "Jede Leistung gibt es in einer Abrechnung nur einmal.");
  const beanstandet = leistungen.map((l) => pruefe(e, l)).find((f) => f !== null);
  if (beanstandet) return beanstandet;
  return { bestandteile: leistungen.map((l) => (l.art === "sachbezug" ? sachbezugBestandteil(l) : bestandteil(l, e))) };
}

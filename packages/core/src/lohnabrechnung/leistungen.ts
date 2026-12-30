import type { Cents } from "../money.ts";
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
 * Auf die pauschale Lohnsteuer kommen 5,5 % Solidaritätszuschlag ohne Freigrenze, die nur den Abzug nach § 39b EStG und
 * die Einkommensteuer betrifft (§ 3 Abs. 3 bis 4a, § 4 SolZG). Bruchteile eines Cents fallen weg.
 */

type Fehler = Extract<LohnabrechnungErgebnis, { ok: false }>;
const fehler = (grund: Fehler["grund"], meldung: string): Fehler => ({ ok: false, grund, meldung });

export const INTERNET_HOECHSTENS: Cents = 50_00;
export const ERHOLUNG_HOECHSTENS: Cents = 156_00;

const NAMEN = { internet: "Internetzuschuss", erholung: "Erholungsbeihilfe" } as const;

const summe = (teile: readonly Bestandteil[], wert: (l: Leistung, b: Bestandteil) => Cents) =>
  teile.reduce((s, b) => s + (b.leistung ? wert(b.leistung, b) : 0), 0);

/** Pauschale Lohnsteuer und Soli, die der Arbeitgeber für die Leistungen einer Abrechnung trägt (nicht im Minijob, `sv.pauschsteuer`) */
export const pauschaleSteuer = (bestandteile: readonly Bestandteil[]): { lohnsteuer: Cents; soli: Cents } => ({
  lohnsteuer: summe(bestandteile, (l) => l.lohnsteuer),
  soli: summe(bestandteile, (l) => l.soli),
});

/** Leistungen, die nach dem Netto zur Auszahlung hinzukommen */
export const ausgezahlteLeistungen = (bestandteile: readonly Bestandteil[]): Cents => summe(bestandteile, (_, b) => b.betrag);

/** Bezüge, die mit § 40 Abs. 2 EStG pauschal besteuert sind */
export const pauschalBesteuerteLeistungen = (bestandteile: readonly Bestandteil[]): Cents => summe(bestandteile, (l) => l.pauschal);

export const leistungVon = (bestandteile: readonly Bestandteil[], art: Leistung["art"]): Cents =>
  bestandteile.filter((b) => b.leistung?.art === art).reduce((s, b) => s + b.betrag, 0);

/** Leistungen, die auch im nächsten Monat zu erwarten sind */
export const wiederkehrendeLeistungen = (bestandteile: readonly Bestandteil[]): LeistungEingabe[] => {
  const internet = leistungVon(bestandteile, "internet");
  return internet > 0 ? [{ art: "internet", betrag: internet }] : [];
};

const euro = (cents: Cents) => `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 })} €`;

function pruefe(e: LohnabrechnungEingabe, l: LeistungEingabe): Fehler | null {
  const name = NAMEN[l.art];
  if (e.stammdaten.art !== "ggf") return fehler("nicht-unterstuetzt", `${name} ist nur für Gesellschafter-Geschäftsführer unterstützt.`);
  if (!Number.isSafeInteger(l.betrag) || l.betrag <= 0) return fehler("ungueltig", `${name}: Der Betrag muss ein positiver Betrag in Cent sein.`);
  if (e.stammdaten.konfession) {
    return fehler("nicht-unterstuetzt", `${name} mit Kirchensteuerpflicht ist nicht unterstützt: Die pauschale Kirchensteuer rechnet Haben nicht.`);
  }
  if (l.art === "internet") {
    return l.betrag > INTERNET_HOECHSTENS
      ? fehler(
          "nicht-unterstuetzt",
          `${name} über ${euro(INTERNET_HOECHSTENS)} im Monat braucht Einzelnachweise (R 40.2 Abs. 5 LStR) und ist nicht unterstützt.`,
        )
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
function bestandteil(l: LeistungEingabe): Bestandteil {
  const lohnsteuer = Math.floor((l.betrag * 25) / 100);
  return {
    bezeichnung: NAMEN[l.art],
    betrag: l.betrag,
    laufend: l.art !== "erholung",
    steuerpflichtig: false,
    pauschalBesteuert: true,
    svPflichtig: false,
    gesamtbrutto: false,
    leistung: { art: l.art, pauschal: l.betrag, lohnsteuer, soli: Math.floor((lohnsteuer * 55) / 1000) },
  };
}

export function rechneLeistungen(e: LohnabrechnungEingabe): Fehler | { bestandteile: Bestandteil[] } {
  const leistungen = e.leistungen ?? [];
  if (new Set(leistungen.map((l) => l.art)).size !== leistungen.length) return fehler("ungueltig", "Jede Leistung gibt es in einer Abrechnung nur einmal.");
  const beanstandet = leistungen.map((l) => pruefe(e, l)).find((f) => f !== null);
  return beanstandet ?? { bestandteile: leistungen.map(bestandteil) };
}

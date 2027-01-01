import type { Bestandteil } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Abrechnung } from "./abrechnung-fakten.ts";
import { AbrechnungKarte } from "./AbrechnungKarte.tsx";
import { bezuegeKurz, bezuegeWerte, leseBezuege } from "./bezuege-werte.ts";

// Die Server-Funktionen brauchen die Umgebung der App; geprüft wird hier nur das Markup des Entwurfs
vi.mock("../../server/functions/lohn.ts", () => ({
  entwurfLoeschenFn: {},
  entwurfNeuBerechnenFn: {},
  festschreibenFn: {},
  nachbuchenFn: {},
  stornierenFn: {},
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));

const entwurf = {
  id: "p1",
  stufe: "A",
  mitarbeiter: { lohn: { art: "ggf", monatsgehalt: 300000 } },
  bestandteile: [{ bezeichnung: "Gehalt", betrag: 300000, laufend: true, gesamtbrutto: true }],
  zahltag: "2026-11-30",
  brutto: 300000,
  lohnsteuer: 0,
  soli: 0,
  kirchensteuer: 0,
  svArbeitnehmer: 0,
  netto: 300000,
  auszahlung: 300000,
  svArbeitgeber: 0,
  hinweise: [],
  fehlend: [],
  veraltet: false,
  gegenpruefen: false,
  lockedAt: null,
  storno: null,
  gebucht: false,
} as unknown as Abrechnung;

const EINMAL = {
  bezeichnung: "Tantieme 2025",
  betrag: 2000000,
  laufend: false,
  gesamtbrutto: true,
  sonstigerBezug: { art: "tantieme", jahresarbeitslohn: 3600000, geschaetzt: false, lohnsteuer: 0, soli: 0, kirchensteuer: 0 },
} as unknown as Bestandteil;

describe("Bezüge im Formular", () => {
  it("liest die Felder und stellt sie aus der Abrechnung wieder her", () => {
    const w = bezuegeWerte([...entwurf.bestandteile, EINMAL]);
    expect(leseBezuege(w)).toMatchObject({
      bezuege: { einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 2000000, jahresarbeitslohn: 3600000 }, leistungen: [] },
    });
    expect(leseBezuege({ ...w, einmalBezeichnung: " ", jahresarbeitslohn: "" })).toMatchObject({
      bezuege: { einmalzahlung: { bezeichnung: "Tantieme", jahresarbeitslohn: null } },
    });
    expect(leseBezuege(bezuegeWerte(entwurf.bestandteile))).toMatchObject({ bezuege: { einmalzahlung: null, leistungen: [] } });
    const internet = { bezeichnung: "Internetzuschuss", betrag: 5000, leistung: { art: "internet" } } as unknown as Bestandteil;
    expect(leseBezuege(bezuegeWerte([...entwurf.bestandteile, internet]))).toMatchObject({ bezuege: { leistungen: [{ art: "internet", betrag: 5000 }] } });
  });

  it("liest den Essenszuschuss und stellt ihn wieder her", () => {
    const essen = { mahlzeiten: 15, zuschuss: 767, eigenanteil: 300 };
    const b = { bezeichnung: "Essenszuschuss", betrag: 11505, leistung: { art: "essen", essen } } as unknown as Bestandteil;
    const werte = bezuegeWerte([b]);
    expect(leseBezuege(werte)).toMatchObject({ bezuege: { leistungen: [{ art: "essen", ...essen }] } });
    expect(leseBezuege({ ...werte, mahlzeiten: "", essenZuschuss: "x" })).toMatchObject({ bezuege: { leistungen: [] }, fehler: { essenZuschuss: null } });
  });

  it.each([
    ["Betrag", { einmalBetrag: "viel" }, { einmalBetrag: /Betrag der Einmalzahlung/ }],
    ["negativer Betrag", { einmalBetrag: "-5" }, { einmalBetrag: /Betrag der Einmalzahlung/ }],
    ["fehlender Betrag", { einmalBetrag: "" }, { einmalBetrag: /Betrag der Einmalzahlung/ }],
    ["Jahresarbeitslohn", { jahresarbeitslohn: "x" }, { jahresarbeitslohn: /Jahresarbeitslohn/ }],
    ["Internetzuschuss", { internet: "x" }, { internet: /Internetzuschuss/ }],
    ["Mahlzeiten und ihr Zuschuss", { mahlzeiten: "viele" }, { mahlzeiten: /Zahl der bezuschussten Mahlzeiten/, essenZuschuss: /Essenszuschuss je Mahlzeit/ }],
    ["Eigenanteil", { mahlzeiten: "15", essenZuschuss: "7", essenEigenanteil: "-1" }, { essenEigenanteil: /Eigenanteil/ }],
    [
      "Fahrzeug ohne Wert für die Umsatzsteuer",
      { sachbezugLohnwert: "3" },
      { sachbezugUmsatzsteuerwert: /Umsatzsteuer ein, etwa 240,00, ohne Umsatzsteuer 0,00\.$/ },
    ],
    ["Fahrzeug ohne jeden Wert", { sachbezugLohnwert: "0", sachbezugUmsatzsteuerwert: "0" }, { sachbezugLohnwert: /einen Wert/ }],
    ["Fahrzeug", { sachbezugLohnwert: "x", sachbezugUmsatzsteuerwert: "0,00" }, { sachbezugLohnwert: /Lohnsteuer/ }],
  ])("%s nicht lesbar: die Meldung steht an genau diesen Feldern", (_, mehr, meldungen) => {
    const { fehler } = leseBezuege({ ...bezuegeWerte([EINMAL]), ...mehr });
    const gemeldet = Object.fromEntries(Object.entries(fehler).filter(([, meldung]) => meldung !== null));
    expect(gemeldet).toEqual(Object.fromEntries(Object.entries(meldungen).map(([feld, muster]) => [feld, expect.stringMatching(muster)])));
  });

  it("verlangt den Jahresarbeitslohn nur nach dem Austritt und nimmt dort 0,00 an", () => {
    const w = { ...bezuegeWerte([EINMAL]), jahresarbeitslohn: "" };
    expect(leseBezuege(w).fehler.jahresarbeitslohn).toBeNull();
    expect(leseBezuege(w, true).fehler.jahresarbeitslohn).toMatch(/Jahresarbeitslohn/);
    expect(leseBezuege({ ...w, jahresarbeitslohn: "0,00" }, true)).toMatchObject({
      bezuege: { einmalzahlung: { jahresarbeitslohn: 0 } },
      fehler: { jahresarbeitslohn: null },
    });
  });

  it("übernimmt eine Vorgabe nicht als eigene Bezeichnung, wenn die Art wechselt", () => {
    const w = bezuegeWerte([{ ...EINMAL, bezeichnung: "Tantieme" }]);
    expect(leseBezuege({ ...w, einmalArt: "sonstige" }).bezuege.einmalzahlung?.bezeichnung).not.toBe("Tantieme");
  });

  it("nennt in den zugeklappten Zeilen, was eingetragen ist", () => {
    const leer = bezuegeWerte([]);
    expect(bezuegeKurz(leer)).toEqual({ einmalzahlung: "keine", leistungen: "keine", fahrzeug: "keins" });
    const voll = {
      ...bezuegeWerte([EINMAL]),
      internet: "40",
      gutschein: "50",
      mahlzeiten: "15",
      essenZuschuss: "7",
      sachbezugLohnwert: "3",
      sachbezugUmsatzsteuerwert: "12",
      sachbezugBezeichnung: "E-Roller",
    };
    const kurz = Object.values(bezuegeKurz(voll)).map((text) => text.replace(/\u00a0/g, " "));
    expect(kurz).toEqual(["Tantieme 2025 20.000,00 €", "Internetzuschuss 40,00 €, Gutschein 50,00 €, Essenszuschuss 105,00 €", "E-Roller 3,00 €"]);
  });

  it("nennt einen Abschnitt unvollständig, solange er sich nicht lesen lässt", () => {
    const w = { ...bezuegeWerte([]), einmalArt: "tantieme" as const, mahlzeiten: "1,5", essenZuschuss: "7", sachbezugLohnwert: "x" };
    expect(bezuegeKurz(w)).toEqual({ einmalzahlung: "unvollständig", leistungen: "unvollständig", fahrzeug: "unvollständig" });
  });

  it("führt den Gutschein unter der Auszahlung, damit die Beträge darüber aufgehen", () => {
    const gutschein = { bezeichnung: "Gutschein (Sachbezug)", betrag: 5000, leistung: { art: "gutschein", pauschal: 0 } } as unknown as Bestandteil;
    const html = renderToStaticMarkup(
      createElement(AbrechnungKarte, { p: { ...entwurf, bestandteile: [...entwurf.bestandteile, gutschein] }, nummer: 1, name: "Erika Muster" }),
    );
    const zeilen = [...html.matchAll(/<th scope="row"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(zeilen.indexOf("Gutschein (Sachbezug), steuerfrei, nicht ausgezahlt")).toBeGreaterThan(zeilen.indexOf("Auszahlung"));
  });

  it("zeigt die Felder nur beim Gesellschafter-Geschäftsführer", () => {
    const html = (p: Abrechnung) => renderToStaticMarkup(createElement(AbrechnungKarte, { p, nummer: 1, name: "Erika Muster" }));
    expect(html({ ...entwurf, bestandteile: [...entwurf.bestandteile, EINMAL] })).toContain("davon Tantieme 2025");
    expect(html(entwurf)).toContain("Einmalzahlung");
    expect(html({ ...entwurf, mitarbeiter: { ...entwurf.mitarbeiter, lohn: { ...entwurf.mitarbeiter.lohn, art: "minijob" } } })).not.toContain("Einmalzahlung");
  });
});

describe("Entwurf einer Lohnabrechnung (#2108)", () => {
  it("zeigt C-Entwürfe nur noch mit Beträgen und PDF", () => {
    const p: Abrechnung = { ...entwurf, stufe: "C", gegenpruefen: true, hinweise: ["Entwurf, gegenprüfen"] };
    const html = renderToStaticMarkup(createElement(AbrechnungKarte, { p, nummer: 1, name: "Erika Muster" }));
    expect(html).toContain("nur lesbar");
    expect(html).toContain("Entwurf ansehen (PDF)");
    expect(html).toContain("Auszahlung");
    expect(html).not.toMatch(/gegenprüfen|Festschreiben|Neu berechnen|Entwurf löschen|Stornieren/);
  });

  it("hängt den Hinweis zum leeren Entgelt per aria-describedby an das Feld", () => {
    const html = renderToStaticMarkup(createElement(AbrechnungKarte, { p: entwurf, nummer: 1, name: "Erika Muster" }));
    const feld = /<label[^>]*for="([^"]+)"[^>]*>Entgelt dieses Monats<\/label>/.exec(html);
    expect(feld).not.toBeNull();
    const beschreibung = new RegExp(`<input[^>]*id="${feld![1]}"[^>]*>`).exec(html)?.[0].match(/aria-describedby="([^"]+)"/)?.[1] ?? "";
    const texte = beschreibung
      .split(" ")
      .map((id) => new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html)?.[1]?.trim())
      .filter(Boolean);
    expect(texte).toContain("Leer lassen für das Monatsgehalt");
    expect(html).not.toContain("(leer: Monatsgehalt)");
  });
});

describe("Abrechnung mit Dienstwagen (#2293)", () => {
  const bezug = { laufend: true, steuerpflichtig: true, pauschalBesteuert: false, svPflichtig: false, gesamtbrutto: true };
  const mit = {
    ...entwurf,
    mitarbeiter: { lohn: { art: "ggf", monatsgehalt: 6000_00 } },
    brutto: 6609_00,
    lohnsteuer: 1500_00,
    netto: 5109_00,
    auszahlung: 4500_00,
    bestandteile: [
      { ...bezug, bezeichnung: "Geschäftsführergehalt", betrag: 6000_00 },
      { ...bezug, bezeichnung: "Dienstwagen, private Nutzung (1 %)", betrag: 420_00, sachbezug: "kfz" },
      { ...bezug, bezeichnung: "Dienstwagen, Fahrten zur ersten Tätigkeitsstätte (0,03 % je km, 15 km)", betrag: 189_00, sachbezug: "kfz" },
    ],
  } as unknown as Abrechnung;
  const karte = (p: Abrechnung) => renderToStaticMarkup(createElement(AbrechnungKarte, { p, nummer: 1, name: "Erika Muster" }));
  const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\u00a0/g, " ");

  it("zieht den Sachbezug zwischen Netto und Auszahlung ab, damit die Beträge aufgehen", () => {
    const zeilen = text(/<table.*?<\/table>/s.exec(karte(mit))![0]);
    expect(zeilen).toMatch(/Netto\|+5\.109,00 €\|+Sachbezug Dienstwagen \(im Brutto enthalten, nicht ausgezahlt\)\|+-609,00 €\|+Auszahlung\|+4\.500,00 €/);
  });

  it("schlägt als Entgelt des Monats den Barlohn vor, nicht das Brutto samt Sachbezug", () => {
    const html = karte(mit);
    expect(html.replace(/\u00a0/g, " ")).toContain('placeholder="6.000,00 €"');
    expect(html).toContain("Leer lassen für das Monatsgehalt. Den Sachbezug Dienstwagen rechnet Haben hinzu.");
  });

  it("ohne Dienstwagen bleibt die Karte wie bisher", () => {
    const html = karte(entwurf);
    expect(html).not.toContain("Sachbezug Dienstwagen");
    expect(html.replace(/\u00a0/g, " ")).toContain('placeholder="3.000,00 €"');
  });
});

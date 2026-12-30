import type { Bestandteil } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { type Abrechnung, AbrechnungKarte } from "./AbrechnungKarte.tsx";
import { bezuegeWerte, leseBezuege } from "./BezuegeFelder.tsx";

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
    expect(leseBezuege(w)).toEqual({
      ok: true,
      bezuege: { einmalzahlung: { art: "tantieme", bezeichnung: "Tantieme 2025", betrag: 2000000, jahresarbeitslohn: 3600000 }, leistungen: [] },
    });
    expect(leseBezuege({ ...w, einmalBezeichnung: " ", jahresarbeitslohn: "" })).toMatchObject({
      bezuege: { einmalzahlung: { bezeichnung: "Tantieme", jahresarbeitslohn: null } },
    });
    expect(leseBezuege(bezuegeWerte(entwurf.bestandteile))).toEqual({ ok: true, bezuege: { einmalzahlung: null, leistungen: [] } });
    const internet = { bezeichnung: "Internetzuschuss", betrag: 5000, leistung: { art: "internet" } } as unknown as Bestandteil;
    expect(leseBezuege(bezuegeWerte([...entwurf.bestandteile, internet]))).toMatchObject({ bezuege: { leistungen: [{ art: "internet", betrag: 5000 }] } });
  });

  it("liest den Essenszuschuss und stellt ihn wieder her", () => {
    const essen = { mahlzeiten: 15, zuschuss: 767, eigenanteil: 300 };
    const b = { bezeichnung: "Essenszuschuss", betrag: 11505, leistung: { art: "essen", essen } } as unknown as Bestandteil;
    const werte = bezuegeWerte([b]);
    expect(leseBezuege(werte)).toMatchObject({ bezuege: { leistungen: [{ art: "essen", ...essen }] } });
    expect(leseBezuege({ ...werte, mahlzeiten: "" })).toMatchObject({ ok: true, bezuege: { leistungen: [] } });
  });

  it.each([
    ["Betrag", { einmalBetrag: "viel" }, /Betrag der Einmalzahlung/],
    ["negativer Betrag", { einmalBetrag: "-5" }, /Betrag der Einmalzahlung/],
    ["Jahresarbeitslohn", { jahresarbeitslohn: "x" }, /Jahresarbeitslohn/],
    ["Internetzuschuss", { internet: "x" }, /Internetzuschuss/],
    ["Mahlzeiten", { mahlzeiten: "viele" }, /Zahl der bezuschussten Mahlzeiten/],
    ["Essenszuschuss", { mahlzeiten: "15" }, /Essenszuschuss je Mahlzeit/],
  ])("%s nicht lesbar: Meldung statt Senden", (_, mehr, meldung) => {
    expect(leseBezuege({ ...bezuegeWerte([EINMAL]), ...mehr })).toEqual({ ok: false, meldung: expect.stringMatching(meldung) });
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

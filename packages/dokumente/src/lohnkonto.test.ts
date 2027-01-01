import { lohnkonto } from "@haben/core";
import { describe, expect, it } from "vitest";
import { lohnkontoPdfData } from "./lohnkonto.ts";

describe("Spalten des Lohnkontos", () => {
  it("jeder Betrag steht unter seinem Spaltenkopf, in der Zeile und in der Summe (§ 4 Abs. 2 LStDV)", () => {
    const konto = lohnkonto(
      2026,
      {
        vorname: "Erika",
        nachname: "Muster",
        geburtsdatum: "1980-04-12",
        anschrift: ["Lindenweg 1"],
        steuerId: "86095742719",
        personalnummer: "1",
        eintritt: "2024-01-01",
        austritt: null,
        merkmale: "",
        sozialversicherung: "",
      },
      [
        {
          zahltag: "2026-10-28",
          monat: 10,
          storno: false,
          merkmale: "",
          brutto: 1_00,
          sachbezug: 2_00,
          steuerBrutto: 3_00,
          sonstigeBezuege: 4_00,
          steuerfrei: 5_00,
          pauschalBrutto: 6_00,
          lohnsteuer: 7_00,
          soli: 8_00,
          kirchensteuer: 9_00,
          pauschsteuer: 10_00,
          svArbeitnehmer: 11_00,
          svArbeitgeber: 12_00,
          netto: 13_00,
        },
      ],
    );
    const data = lohnkontoPdfData({ lohnkonto: konto, arbeitgeber: { name: "N", strasse: "H", plz: "28217", ort: "Bremen" }, heute: "2026-11-05" });
    const erwartet = {
      Brutto: "1,00",
      "davon Sachbezug": "2,00",
      "Steuer-pflichtig": "3,00",
      "davon einmalig": "4,00",
      "Steuer-frei": "5,00",
      "Pauschal versteuert": "6,00",
      "Lohn-steuer": "7,00",
      Soli: "8,00",
      "Kirchen-steuer": "9,00",
      "Pausch-steuer": "10,00",
      "SV AN": "11,00",
      "SV AG": "12,00",
      Netto: "13,00",
    };
    const koepfe = data.spalten.map((s) => s.replace("-\n", "-").replace("\n", " "));
    const je = (werte: string[]) => Object.fromEntries(koepfe.map((k, i) => [k, werte[i]!] as const).slice(4));
    expect(je(data.zeilen[0]!)).toEqual(erwartet);
    expect(je(data.summe)).toEqual(erwartet);
  });
});

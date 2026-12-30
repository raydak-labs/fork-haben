import { formatEuro } from "@haben/core";
import type { getLohn } from "../../server/functions/lohn.ts";

export type Lohn = Awaited<ReturnType<typeof getLohn>>;
export type Abrechnung = Lohn["monat"]["zeilen"][number]["payslips"][number];

/** Fakten einer Rückfrage zu einer Abrechnung */
export const abrechnungFakten = (name: string, p: Abrechnung) => [
  { label: "Person", value: name },
  { label: "Brutto", value: formatEuro(p.brutto) },
  { label: "Auszahlung", value: formatEuro(p.auszahlung), strong: true },
];

import { type Bestandteil, formatEuro, istAusgezahlteLeistung, pauschaleSteuerGesamt, sachbezugAus, sachbezugKfzAus } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type CSSProperties, useState } from "react";
import { formatDate } from "../../lib/format.ts";
import { useAction } from "../../lib/use-action.ts";
import { nachbuchenFn, stornierenFn } from "../../server/functions/lohn.ts";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Field } from "../Field.tsx";
import { Status, type StatusLook } from "../Status.tsx";
import { ScrollTable } from "../ScrollTable.tsx";
import { NewTabLink } from "../NewTabLink.tsx";
import { type Abrechnung, abrechnungFakten } from "./abrechnung-fakten.ts";
import { EntwurfAktionen } from "./EntwurfAktionen.tsx";

/*
 * Eine Abrechnung im Monat: Beträge, Hinweise und je nach Stand die Aktionen. Ein Entwurf lässt sich neu rechnen (auf
 * Wunsch mit anderem Entgelt dieses Monats, einer Einmalzahlung und Leistungen), löschen und festschreiben (das bucht
 * sie); eine festgeschriebene nur stornieren (mit Gegenbuchung). Eine vor der Lohnbuchung festgeschriebene Abrechnung lässt sich
 * nachbuchen. Mit Dienstwagen (#2293) steht der Sachbezug im Brutto und geht nach dem Netto wieder ab; das Entgelt des
 * Monats ist der Barlohn ohne ihn.
 */

const STUFE = { A: "Stufe A", B: "Stufe B", C: "Stufe C" } as const;

function status(p: Abrechnung): StatusLook & { detail: string | null } {
  if (p.storno) return { text: "Storniert", tone: "danger", detail: `am ${formatDate(p.storno.date)}` };
  if (p.lockedAt) return { text: "Festgeschrieben", tone: "ok", detail: p.gebucht ? "und gebucht" : null };
  if (p.stufe === "C") return { text: "Entwurf", draft: true, detail: "nur lesbar" };
  return { text: "Entwurf", draft: true, detail: null };
}

/** Wie eine Leistung neben dem Gehalt besteuert ist, für die Zeile in der Karte */
function versteuerung(b: Bestandteil): string {
  const pauschal = b.leistung?.pauschal ?? 0;
  if (!istAusgezahlteLeistung(b)) return "steuerfrei, nicht ausgezahlt";
  if (pauschal === 0) return "steuerfrei";
  return pauschal === b.betrag ? "pauschal versteuert" : `davon ${formatEuro(pauschal)} pauschal versteuert`;
}

function zeilenStil(label: string): CSSProperties | undefined {
  if (label === "Netto" || label === "Auszahlung") return { fontWeight: 600 };
  return label.startsWith("davon ") ? { color: "var(--text-subtle)", paddingLeft: 24 } : undefined;
}

function Betraege({ p }: { p: Abrechnung }) {
  const dienstwagen = sachbezugKfzAus(p.bestandteile);
  const einmalig = p.bestandteile.filter((b) => b.sonstigerBezug);
  const leistung = (b: Bestandteil): [string, number] => [`${b.bezeichnung}, ${versteuerung(b)}`, b.betrag];
  const nichtAusgezahlt = p.bestandteile.filter((b) => b.leistung && !istAusgezahlteLeistung(b));
  const sachbezug = sachbezugAus(p.bestandteile);
  const zeilen: [string, number][] = [
    ["Brutto", p.brutto],
    ...einmalig.map((b): [string, number] => [`davon ${b.bezeichnung}`, b.betrag]),
    ...(sachbezug ? [[`davon ${sachbezug.bezeichnung} (Sachbezug)`, sachbezug.lohnwert] satisfies [string, number]] : []),
    ["Lohnsteuer", -p.lohnsteuer],
    ["Solidaritätszuschlag", -p.soli],
    ["Kirchensteuer", -p.kirchensteuer],
    ["Sozialversicherung (Anteil Beschäftigte)", -p.svArbeitnehmer],
    ["Netto", p.netto],
    ...p.bestandteile.filter(istAusgezahlteLeistung).map(leistung),
    ...(dienstwagen > 0 ? ([["Sachbezug Dienstwagen (im Brutto enthalten, nicht ausgezahlt)", -dienstwagen]] as [string, number][]) : []),
    ...(sachbezug ? [[`${sachbezug.bezeichnung}, schon erhalten`, -sachbezug.lohnwert] satisfies [string, number]] : []),
    ["Auszahlung", p.auszahlung],
    ...nichtAusgezahlt.map(leistung),
    ["Arbeitgeber zusätzlich (Anteile, Umlagen, Pauschsteuer)", p.svArbeitgeber + pauschaleSteuerGesamt(p.bestandteile)],
  ];
  return (
    <ScrollTable className="report-table" aria-label="Beträge">
      <tbody>
        {zeilen.map(([label, betrag]) => (
          <tr key={label}>
            <th scope="row" style={zeilenStil(label)}>
              {label}
            </th>
            <td className="num" style={{ ...zeilenStil(label), paddingLeft: undefined }}>
              {formatEuro(betrag)}
            </td>
          </tr>
        ))}
      </tbody>
    </ScrollTable>
  );
}

/** Zustand der Aktionen; liegt in der Karte, damit die Meldung bleibt, wenn der Entwurf nach dem Festschreiben verschwindet */
type Aktion = ReturnType<typeof useAction>;

/** Festgeschrieben, aber noch nicht gebucht: vor der Lohnbuchung festgeschrieben */
function Nachbuchen({ p, aktion }: { p: Abrechnung; aktion: Aktion }) {
  const router = useRouter();
  const buchen = useServerFn(nachbuchenFn);
  const { busy, run } = aktion;
  return (
    <div className="banner banner-info stack" role="note" style={{ gap: 8 }}>
      <span>Diese Abrechnung ist festgeschrieben, aber noch nicht gebucht.</span>
      <div className="actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await buchen({ data: p.id });
              await router.invalidate();
            }, "Abrechnung gebucht.")
          }
        >
          Jetzt buchen
        </button>
      </div>
    </div>
  );
}

function Storno({ p, name, aktion }: { p: Abrechnung; name: string; aktion: Aktion }) {
  const router = useRouter();
  const storno = useServerFn(stornierenFn);
  const { busy, run } = aktion;
  const [offen, setOffen] = useState(false);
  const [grund, setGrund] = useState("");
  return (
    <div className="actions">
      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setOffen(true)}>
        Stornieren
      </button>
      <ConfirmDialog
        open={offen}
        title={`Abrechnung mit Zahltag ${formatDate(p.zahltag)} stornieren?`}
        facts={abrechnungFakten(name, p)}
        confirmLabel="Stornieren"
        danger
        onConfirm={() =>
          void run(async () => {
            const r = await storno({ data: { id: p.id, grund } });
            await router.invalidate();
            if (r.meldung) throw new Error(`Storniert. Eine neue Abrechnung ließ sich nicht rechnen: ${r.meldung}`);
          }, "Storniert; die neue Abrechnung steht als Entwurf bereit.")
        }
        onClose={() => setOffen(false)}
      >
        <p>
          Haben hält das Storno mit Tag und Grund fest, lässt die Abrechnung unverändert, bucht gegen und legt gleich einen neuen Entwurf für denselben Monat
          an.
        </p>
        <Field label="Grund des Stornos">{(control) => <input {...control} value={grund} onChange={(e) => setGrund(e.target.value)} maxLength={500} />}</Field>
      </ConfirmDialog>
    </div>
  );
}

/** `nummer`: die wievielte Abrechnung des Mitarbeiters im Monat, damit jede Karte nach Stornos einen eigenen Namen hat */
export function AbrechnungKarte({ p, nummer, name }: { p: Abrechnung; nummer: number; name: string }) {
  const aktion = useAction();
  const s = status(p);
  const titel = `${nummer}. Abrechnung ${STUFE[p.stufe]}, Zahltag ${formatDate(p.zahltag)}`;
  return (
    <section className="stack" style={{ gap: 10 }} aria-label={`${titel}, ${[s.text, s.detail].filter(Boolean).join(" ")}`}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <h3 style={{ margin: 0 }}>{titel}</h3>
        <Status tone={s.tone} emphasis={s.emphasis} draft={s.draft} inline edge detail={s.detail}>
          {s.text}
        </Status>
      </div>
      <Betraege p={p} />
      {p.stufe !== "C" &&
        p.hinweise.map((h) => (
          <div key={h} className="banner banner-info" role="note">
            {h}
          </div>
        ))}
      {!p.lockedAt && p.fehlend.length > 0 && (
        <div className="banner banner-danger" role="note">
          Für die Entgeltbescheinigung fehlt: {p.fehlend.join(", ")}. Ergänze die Stammdaten und rechne den Entwurf neu.
        </div>
      )}
      {p.veraltet && (
        <div className="banner banner-danger" role="note">
          Die Stammdaten haben sich seit dem Entwurf geändert. Rechne den Entwurf neu, bevor du ihn festschreibst.
        </div>
      )}
      {p.storno?.reason && <p className="small muted">Grund des Stornos: {p.storno.reason}</p>}
      <div className="actions">
        <NewTabLink href={`/api/lohn/abrechnung/${p.id}`}>{p.lockedAt ? "Entgeltabrechnung (PDF)" : "Entwurf ansehen (PDF)"}</NewTabLink>
      </div>
      {p.stufe !== "C" && !p.lockedAt && <EntwurfAktionen p={p} name={name} aktion={aktion} />}
      {p.lockedAt && !p.storno && !p.gebucht && <Nachbuchen p={p} aktion={aktion} />}
      {p.stufe !== "C" && p.lockedAt && !p.storno && <Storno p={p} name={name} aktion={aktion} />}
      <NoticeBanner notice={aktion.notice} />
    </section>
  );
}

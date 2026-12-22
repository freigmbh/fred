import { readConfiguration, type StoredDiagnosticFailure } from "@fred/contracts";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import type { Denial } from "./policy";

export const skippedReviewMessage = {
  de: "Prüfkriterien und Code unverändert. Keine erneute Prüfung.",
  en: "Review criteria and code are unchanged. No new review was needed.",
};

export function german(configuration?: string) {
  return configuration !== undefined && readConfiguration(configuration).active.review.language === "de";
}

export async function germanForMr(ctx: QueryCtx, scope: Pick<Doc<"reviewJobs">, "projectId" | "mrIid">) {
  const review = await ctx.db.query("reviewJobs").withIndex("by_mr", (q) => q.eq("projectId", scope.projectId).eq("mrIid", scope.mrIid))
    .filter((q) => q.eq(q.field("provider"), "fred")).order("desc").first();
  return german(review?.configuration);
}

export function germanDenial({ gate, reason }: Denial) {
  switch (gate) {
    case "maintenance": return "FRED wird gewartet. Bitte fordere danach eine neue Prüfung an.";
    case "disabled": return "FRED ist deaktiviert.";
    case "developer_blocked": return reason.replace(/^blocked/, "Zugriff gesperrt");
    case "provider_disallowed": return "Dieser Anbieter ist nicht zugelassen.";
    case "budget_exhausted": return reason.replace("budget reached", "Budget ausgeschöpft").replace(" USD of ", " USD von ");
  }
}

const failures = {
  authentication: "Anmeldung beim Anbieter fehlgeschlagen",
  quota: "Kontingent des Anbieters aufgebraucht",
  rate_limit: "Anfragelimit des Anbieters erreicht",
  invalid_request: "Anfrage ungültig oder zu groß",
  configuration: "Fehlerhafte Konfiguration",
  process: "Prozess abgebrochen",
  transport: "Verbindung zum Anbieter fehlgeschlagen",
  output: "Ungültige Modellantwort",
  timeout: "Zeitlimit überschritten",
  controller: "Verbindung zur Steuerung oder Zugriff auf den Auftrag verloren",
  gitlab: "GitLab-Anfrage fehlgeschlagen",
  sandbox: "Unzulässiger Dateizugriff",
  checkout: "Repository konnte nicht ausgecheckt werden",
  provider: "Fehler beim Anbieter",
  unexpected: "Unerwarteter Fehler bei der Prüfung",
} satisfies Record<StoredDiagnosticFailure["category"], string>;

export function germanFailure(failure: StoredDiagnosticFailure | undefined, text: string) {
  if (text === "No permitted review configuration is available") return "Keine zulässige Konfiguration verfügbar";
  if (failure?.code === "target_checkout_failed") return "Ziel-Commit nicht abrufbar. Prüfe den Repository-Zugriff";
  if (failure?.code === "review_input_too_large") return "Anweisungen und Metadaten überschreiten das Eingabelimit";
  if (failure?.code === "diff_recovery_failed") return "GitLab hat keinen vollständigen Diff geliefert";
  return failure ? failures[failure.category] : "Prüfung nicht möglich. Prüfe die Projektverbindung";
}

export const findingCommandPermissionDenied = "Only the MR author, current assignees, and project members with Maintainer access or higher can change findings.";

const rejections = new Map([
  [findingCommandPermissionDenied, "Nur der MR-Autor, aktuell zugewiesene Personen und Projektmitglieder mit mindestens der Rolle Maintainer dürfen Befunde ändern."],
  ["Only a dismissal or retraction can be undone.", "Nur das Verwerfen oder Zurückziehen lässt sich rückgängig machen."],
  ["That finding belongs to a retired reviewer account. FRED can only change its own findings.", "FRED kann nur eigene Befunde ändern."],
  ["Finding or decision does not belong to this merge request.", "Dieser Befund oder diese Entscheidung gehört nicht zu diesem Merge Request."],
  ["That decision was never applied; the review that advertised it did not complete.", "Die frühere Prüfung wurde abgebrochen. Die Entscheidung wurde nie angewendet."],
]);

export async function rejectionMessage(ctx: QueryCtx, scope: Pick<Doc<"reviewJobs">, "projectId" | "mrIid">, reason: string) {
  return await germanForMr(ctx, scope) ? `Befehl abgelehnt: ${rejections.get(reason) ?? "Verwende die aktuelle Referenz des Befunds oder der Entscheidung."}`
    : `Finding command rejected: ${reason}`;
}

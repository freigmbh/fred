const hints = new Map([
  ["Tip: add REVIEW.md at the repository root or in a changed folder to define review rules and reference review skills.",
    "Mit REVIEW.md im Stammverzeichnis oder einem geänderten Ordner kannst du Regeln und Skills festlegen."],
  ["Some instructions exceeded the 64 KiB prompt allowance. All stages were asked to read them separately.",
    "Die Anweisungen überschreiten 64 KiB. Alle Prüfschritte wurden angewiesen, sie separat zu lesen."],
  ["GitLab capped this MR's file list. Findings for files recovered beyond that list appear in the summary only.",
    "GitLab hat die Dateiliste gekürzt. Befunde zu nachgeladenen Dateien stehen nur in der Zusammenfassung."],
  ["The merge base moved since the previous review, so the comparison would include target branch commits; this review covers the full MR.",
    "Der gemeinsame Ausgangspunkt hat sich geändert. FRED prüft den gesamten Merge Request."],
  ["The previous review baseline or complete incremental diff was unavailable; this review covers the full MR.",
    "Der vorherige Stand oder die Änderungen seitdem waren nicht vollständig verfügbar. FRED prüft den gesamten Merge Request."],
  ["This commit was deliberately re-requested; this review covers the full MR again.",
    "Die Prüfung wurde erneut angefordert. FRED prüft den gesamten Merge Request."],
  ["The previous review criteria are unknown, so this review covers the full MR.",
    "Die früheren Prüfkriterien sind unbekannt. FRED prüft den gesamten Merge Request."],
  ["The merge base moved, so this review covers the full MR.",
    "Der gemeinsame Ausgangspunkt hat sich geändert. FRED prüft den gesamten Merge Request."],
  ["The review criteria changed, so this review covers the full MR.",
    "Die Prüfkriterien haben sich geändert. FRED prüft den gesamten Merge Request."],
  ["Diff ranges were available on demand through read_diff. This does not establish which ranges the model read.",
    "Änderungen waren über read_diff abrufbar. Welche Abschnitte das Modell gelesen hat, ist unbekannt."],
  ["No changes since the previous review; earlier findings are validated again because a review that posted some of them did not complete.",
    "Keine Änderungen seit der letzten Prüfung. FRED prüft ältere Befunde aus einer abgebrochenen Prüfung erneut."],
  ["Usage accounting is incomplete for this review; recorded spend may be below the provider bill.",
    "Die Verbrauchsdaten sind unvollständig. Die tatsächlichen Kosten können höher sein."],
  ["OpenRouter HTTP responses are synthetic.", "Die Antworten von OpenRouter sind simuliert."],
]);

export function germanHint(hint: string) {
  if (hint.startsWith("Skill ")) {
    if (hint.includes(" is ambiguous.")) return `${hint.split(" is ambiguous.")[0]} ist mehrdeutig. Verwende den vollständigen Pfad zu SKILL.md.`;
    return `${hint.split(" is unavailable")[0]} ist im Ziel-Commit nicht verfügbar.`;
  }
  if (hint.startsWith("GitLab omitted the rename patch for ")) {
    return hint.replace("GitLab omitted the rename patch for ", "GitLab hat die Umbenennung ausgelassen: ")
      .replace("` to `", "` → `").replace("; its findings appear in the summary only.", ". Befunde stehen nur in der Zusammenfassung.");
  }
  return hints.get(hint) ?? hint;
}

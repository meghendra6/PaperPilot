import { element } from "./dom";
import {
  addResearchWorkspaceCandidate,
  checkResearchWorkspaceChanges,
  bindResearchWorkspaceCandidatePDF,
  linkResearchWorkspaceCandidateItem,
  updateResearchWorkspaceCandidateNote,
} from "./facade";
import { candidateBindingState } from "./persistence/candidates";
import type { ResearchWorkspaceProjectDetails } from "./projectController";
import {
  button,
  logProjectError,
  reportSaveError,
  setMessage,
  textInput,
  warnRunningAnalysis,
} from "./projectSurfaceShared";
import { getSelectedLibraryItems } from "./selectionSnapshot";
import {
  currentField,
  isUnsavedText,
  nameText,
  trackSentText,
  type TextField,
} from "./unsavedText";

const noteKey = (candidateID: string) => `candidate-note:${candidateID}`;

export function renderProjectCandidateInbox(
  doc: Document,
  root: HTMLElement,
  details: ResearchWorkspaceProjectDetails,
  refresh: () => Promise<void>,
) {
  const panel = element(doc, "section", "pprw-project-panel");
  panel.append(
    element(doc, "h3", "", "Candidate inbox"),
    element(
      doc,
      "p",
      "pprw-muted",
      "Keep promising papers before a PDF is available. Linking uses the exact existing Zotero item or PDF you select; it does not download files or create library items.",
    ),
  );
  const candidatesRevision = details.candidatesRevision;
  if (candidatesRevision === undefined) {
    panel.append(
      element(
        doc,
        "p",
        "pprw-project-warning",
        "The candidate inbox could not be read. Existing files were preserved.",
      ),
    );
    return panel;
  }
  if (details.candidates?.some((candidate) => candidate.binding))
    panel.append(
      button(doc, "Refresh linked PDF status", async () => {
        setMessage(root, "Checking exact linked PDF availability…");
        await checkResearchWorkspaceChanges(details.project.projectID);
        await refresh();
      }),
    );
  const title = textInput(doc, "Candidate title");
  const doi = textInput(doc, "DOI (optional)");
  const url = textInput(doc, "Discovery URL (optional)");
  const note = textInput(doc, "Why is this paper useful? (optional)");
  nameText("the new candidate", title, doi, url, note);
  panel.append(
    title,
    doi,
    url,
    note,
    button(doc, "Save candidate", async () => {
      const typedNote = note.value.trim();
      const saved = trackSentText(title, doi, url, note);
      const candidate = await addResearchWorkspaceCandidate({
        projectID: details.project.projectID,
        metadata: {
          title: title.value.trim(),
          ...(doi.value.trim() ? { doi: doi.value.trim() } : {}),
          ...(url.value.trim() ? { url: url.value.trim() } : {}),
        },
        provenance: {
          kind: "manual",
          ...(url.value.trim() ? { url: url.value.trim() } : {}),
        },
        userNote: typedNote,
      });
      if (typedNote && typedNote !== candidate.userNote) {
        // Saving a candidate that is already in the inbox changes nothing,
        // so its new note goes to the row that can save it.
        await refresh();
        const row = (
          Array.from(root.querySelectorAll("[data-restore-key]")) as TextField[]
        ).find(
          (field) =>
            field.dataset.restoreKey === noteKey(candidate.candidateID),
        );
        const { title: name } = candidate.metadata;
        if (!row || isUnsavedText(row)) {
          setMessage(
            root,
            `“${name}” is already in the inbox, so this note was not saved. Save the note in its row below first.`,
            "warning",
          );
          return;
        }
        row.value = typedNote;
        row.dataset.dirty = "true";
        for (const field of [title, doi, url, note].map(currentField)) {
          field.value = field.defaultValue = "";
          delete field.dataset.dirty;
        }
        row.focus();
        setMessage(
          root,
          `“${name}” is already in the inbox. Your note is in its row below. Choose Save note to replace the earlier note.`,
          "warning",
        );
        return;
      }
      saved();
      await refresh();
    }),
  );
  for (const candidate of details.candidates ?? []) {
    const row = element(doc, "article", "pprw-project-card");
    const source = details.sources.find(
      (entry) => entry.sourceID === candidate.binding?.sourceID,
    );
    row.append(
      element(doc, "h4", "", candidate.metadata.title),
      element(
        doc,
        "p",
        "pprw-muted",
        `${candidateBindingState(candidate, source)} · ${candidate.provenance.kind}${candidate.metadata.doi ? ` · DOI ${candidate.metadata.doi}` : ""}`,
      ),
    );
    if (candidate.provenance.url || candidate.metadata.url)
      row.append(
        element(
          doc,
          "p",
          "pprw-muted",
          candidate.provenance.url || candidate.metadata.url,
        ),
      );
    if (candidate.binding)
      row.append(
        element(
          doc,
          "p",
          "pprw-muted",
          `Linked PDF: library ${candidate.binding.libraryID} · ${candidate.binding.attachmentKey}`,
        ),
      );
    else if (candidate.zoteroItem)
      row.append(
        element(
          doc,
          "p",
          "pprw-muted",
          `Linked Zotero item: library ${candidate.zoteroItem.libraryID} · ${candidate.zoteroItem.itemKey}`,
        ),
      );
    const userNote = textInput(
      doc,
      `Review note for ${candidate.metadata.title}`,
      candidate.userNote ?? "",
    );
    nameText("a candidate note", userNote);
    userNote.dataset.restoreKey = noteKey(candidate.candidateID);
    let shown = {
      revision: candidatesRevision,
      note: candidate.userNote ?? "",
    };
    row.append(
      userNote,
      button(doc, "Save note", async () => {
        try {
          const note = userNote.value.trim();
          const sent = trackSentText(userNote);
          const saved = await updateResearchWorkspaceCandidateNote({
            projectID: details.project.projectID,
            candidateID: candidate.candidateID,
            shown,
            userNote: note,
          });
          sent();
          shown = { revision: saved.revision, note };
          // An older redraw that is under way would show the earlier note.
          await refresh().catch(logProjectError);
          setMessage(root, "Candidate note saved.");
        } catch (error) {
          await reportSaveError(root, error, refresh);
        }
      }),
    );
    const linkSelection = async (pdf: boolean) => {
      const items = getSelectedLibraryItems();
      if (items.length !== 1)
        throw new Error(
          `Select exactly one existing ${pdf ? "PDF attachment row" : "bibliographic item"} in Zotero first.`,
        );
      const selected = items[0];
      if (Boolean(selected.isAttachment?.()) !== pdf)
        throw new Error(
          pdf
            ? "Select the exact PDF attachment row, not its parent item."
            : "Select the bibliographic parent item, not an attachment.",
        );
      const label = String(selected.getField?.("title") || selected.key);
      if (
        !doc.defaultView?.confirm(
          `Link “${candidate.metadata.title}” to “${label}” in library ${selected.libraryID} (${selected.key})?${pdf ? " This adds that exact PDF to the project; analysis does not start." : " PDF selection remains a separate step."}`,
        )
      )
        return;
      setMessage(
        root,
        pdf
          ? "Loading and linking the selected PDF…"
          : "Linking the selected Zotero item…",
      );
      let added = false;
      if (pdf) {
        const { members } = await bindResearchWorkspaceCandidatePDF({
          projectID: details.project.projectID,
          candidateID: candidate.candidateID,
          attachmentID: selected.id,
        });
        added = members.length > details.members.length;
      } else
        await linkResearchWorkspaceCandidateItem({
          projectID: details.project.projectID,
          candidateID: candidate.candidateID,
          itemID: selected.id,
        });
      await refresh();
      if (added)
        warnRunningAnalysis(
          root,
          details.project.projectID,
          "PDF linked. It changes which papers this project includes, so the running analysis may not complete. If it stops, run it again.",
        );
    };
    row.append(
      button(doc, "Link selected Zotero item", () => linkSelection(false)),
      button(doc, "Link selected PDF", () => linkSelection(true)),
    );
    panel.append(row);
  }
  return panel;
}

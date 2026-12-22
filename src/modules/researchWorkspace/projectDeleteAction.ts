import { deleteResearchWorkspaceProject } from "./facade";
import {
  button,
  describePageLoss,
  disposeOperations,
  hasRunningOperation,
  logProjectError,
  setMessage,
} from "./projectSurfaceShared";

interface ProjectToDelete {
  projectID: string;
  name: string;
}

/**
 * Success is announced only after project cleanup and home refresh finish.
 * `redrawProject` is given on the page of this project, which then loses its
 * text. The home keeps the text in its forms.
 */
export async function deleteProjectFromSurface(
  root: HTMLElement,
  project: ProjectToDelete,
  renderHome: () => Promise<void>,
  redrawProject?: () => Promise<void>,
) {
  const confirmed =
    root.ownerDocument.defaultView?.confirm(
      `Permanently delete “${project.name}”? This removes its documents, imported PDF copies, saved versions, conversations, research artifacts, project-owned temporary files, and project-managed exports and backups. This cannot be undone. Original Zotero items and attachments, and files saved separately, will be preserved.${redrawProject ? describePageLoss(root) : ""}`,
    ) ?? false;
  if (!confirmed) return;
  setMessage(root, `Deleting “${project.name}”…`);
  // The deletion waits for a running analysis, so the analysis stops first.
  const stopped = hasRunningOperation(root);
  if (stopped) disposeOperations(root);
  try {
    await deleteResearchWorkspaceProject(project.projectID);
  } catch (error) {
    // The stopped analysis area no longer works. The other fields keep their
    // text, because the page of the same project is drawn again.
    if (stopped) await redrawProject?.().catch(logProjectError);
    throw error;
  }
  disposeOperations(root);
  await renderHome();
  setMessage(root, `Deleted “${project.name}”.`, "success");
}

export function projectDeleteButton(
  root: HTMLElement,
  project: ProjectToDelete,
  renderHome: () => Promise<void>,
  redrawProject?: () => Promise<void>,
) {
  const node = button(root.ownerDocument, "Delete project…", () =>
    deleteProjectFromSurface(root, project, renderHome, redrawProject),
  );
  node.setAttribute("aria-label", `Delete project ${project.name}`);
  return node;
}

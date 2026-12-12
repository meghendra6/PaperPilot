import {
  assertRequestContextCurrent,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { evidenceQuoteKey } from "../autoHighlight/pdfMatch";
import {
  ResearchWorkspaceEvidenceVerifier,
  type EvidenceVerificationDependencies,
} from "../researchWorkspace/evidenceVerification";
import {
  openVerifiedResearchWorkspaceEvidence,
  type EvidenceNavigationDependencies,
} from "../researchWorkspace/evidenceNavigation";
import {
  normalizeChatCitationCandidates,
  type ChatCitationCandidate,
} from "./chatAnswer";
import type { ChatCitation } from "./chatTypes";

export interface ChatCitationDependencies
  extends EvidenceVerificationDependencies {
  assertCurrent?: (snapshot: RequestContextSnapshot) => Promise<void>;
  navigation?: EvidenceNavigationDependencies;
}

/** Older records kept both the model's text and the matched PDF passage. */
export function citationForDisplay(citation: ChatCitation): ChatCitation {
  const { reference } = citation;
  if (citation.status !== "verified") return citation;
  if (
    !reference ||
    reference.verification?.status !== "verified" ||
    reference.verification.method !== "pdf-exact-quote" ||
    !Number.isSafeInteger(reference.pageIndex) ||
    (reference.pageIndex ?? -1) < 0 ||
    typeof citation.quote !== "string" ||
    reference.sourceID !== citation.sourceID ||
    typeof reference.exactQuote !== "string" ||
    !reference.exactQuote.trim() ||
    evidenceQuoteKey(reference.exactQuote) !==
      evidenceQuoteKey(citation.quote) ||
    (citation.pageIndex !== undefined &&
      citation.pageIndex !== reference.pageIndex)
  )
    return { ...citation, status: "unverified", reference: undefined };
  return {
    ...citation,
    quote: reference.exactQuote,
    pageIndex: reference.pageIndex,
  };
}

export async function verifyChatCitations(
  candidates: ChatCitationCandidate[],
  snapshot: RequestContextSnapshot,
  dependencies: ChatCitationDependencies = {},
): Promise<ChatCitation[]> {
  const admitted = normalizeChatCitationCandidates(
    candidates,
    new Set([snapshot.sourceID]),
  );
  const base = (candidate: ChatCitationCandidate): ChatCitation => ({
    ...candidate,
    sourceFingerprint: snapshot.contentFingerprint,
    status: "unverified",
  });
  const assertCurrent =
    dependencies.assertCurrent ?? assertRequestContextCurrent;
  try {
    await assertCurrent(snapshot);
  } catch {
    return admitted.map((candidate) => ({
      ...base(candidate),
      status: "stale",
    }));
  }
  const verifier = new ResearchWorkspaceEvidenceVerifier(
    [
      {
        sourceID: snapshot.sourceID,
        libraryID: snapshot.source.libraryID,
        attachmentKey: snapshot.source.attachmentKey,
        attachmentID: snapshot.attachmentID,
        contentFingerprint: snapshot.contentFingerprint,
      },
    ],
    dependencies,
  );
  const citations: ChatCitation[] = [];
  for (const candidate of admitted) {
    const reference = await verifier.verify({
      ...candidate,
      libraryID: snapshot.source.libraryID,
      attachmentKey: snapshot.source.attachmentKey,
    });
    citations.push(
      citationForDisplay({
        ...base(candidate),
        status: reference?.verification.status ?? "unverified",
        ...(reference ? { reference } : {}),
      }),
    );
  }
  try {
    await assertCurrent(snapshot);
  } catch {
    return citations.map((citation) => ({
      ...citation,
      status: "stale",
      reference: undefined,
    }));
  }
  return citations;
}

export async function openChatCitation(
  citation: ChatCitation,
  snapshot: RequestContextSnapshot,
  dependencies: ChatCitationDependencies = {},
) {
  if (
    citation.sourceID !== snapshot.sourceID ||
    citation.sourceFingerprint !== snapshot.contentFingerprint
  )
    throw new Error(
      "The source has changed. Verify the quote against the current PDF first.",
    );
  const [current] = await verifyChatCitations(
    [
      {
        id: citation.id,
        sourceID: citation.sourceID,
        quote: citation.quote,
        ...(citation.pageIndex === undefined
          ? {}
          : { pageIndex: citation.pageIndex }),
      },
    ],
    snapshot,
    dependencies,
  );
  if (!current?.reference || current.status !== "verified")
    throw new Error("The quote cannot be verified in the current PDF.");
  const reference = current.reference;
  await openVerifiedResearchWorkspaceEvidence(reference, {
    ...dependencies.navigation,
    // This exact reference was just rechecked with the chat source snapshot.
    // Reuse that result instead of extracting the same PDF a second time.
    verifyCurrent: async () => reference,
  });
}

export function chatCitationLabel(citation: ChatCitation) {
  return citation.status === "verified"
    ? "PDF passage matched"
    : citation.status === "stale"
      ? "Source changed"
      : citation.status === "source-unavailable"
        ? "PDF unavailable"
        : "Location unverified";
}

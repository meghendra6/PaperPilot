/** PDF user-space rectangle `[left, bottom, right, top]` in points. */
export type PdfRect = readonly [number, number, number, number];

export type FigureKind =
  | "table"
  | "chart"
  | "diagram"
  | "image"
  | "equation"
  | "other";

/** Where a statement comes from: the pixels, the paper text, or the model. */
export type FigureEvidenceBasis = "visual" | "paper-text" | "inference";

export type FigureLabelKind = "figure" | "table" | "algorithm" | "other";

/** One Zotero image annotation drawn with the reader's area tool. */
export interface FigureRegion {
  /** Parent paper item; the run reservation and engine mode use this ID. */
  itemID: number;
  attachmentID: number;
  libraryID: number;
  annotationKey: string;
  pageIndex: number;
  pageLabel: string;
  rect: PdfRect;
  comment: string;
  dateModified: string;
}

/** Deterministic, non-authoritative hints computed from local PDF text. */
export interface FigureLocatorHints {
  label?: string;
  labelKind?: FigureLabelKind;
  caption?: string;
  regionText?: string;
}

export interface FigureKeyPoint {
  text: string;
  basis: FigureEvidenceBasis;
  /** Candidate passage only. The local PDF verifier owns matching and location. */
  quote?: string;
}

export interface FigureExplanation {
  kind: FigureKind;
  label: string;
  title: string;
  summary: string;
  howToRead: string[];
  keyPoints: FigureKeyPoint[];
  paperContext: string;
  caveats: string[];
  /** One bounded pp-draw body without Markdown fences. */
  drawing?: string;
}

export interface FigureTurn {
  question: string;
  answer: FigureExplanation;
}

/** Kept only in the open area window. Never used as paper evidence. */
export interface FigureFollowUp {
  sourceKey: string;
  initial: FigureExplanation;
  recent: readonly FigureTurn[];
  question: string;
}

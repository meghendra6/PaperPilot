// The mark that publishers and indexes put around the title of a retracted
// paper. A colon, a dash or brackets must set it apart, because a paper about
// retractions can start with the same word ("Retracted papers in ...").
const STATUS =
  "(?:retracted|withdrawn)(?: (?:article|paper|chapter|manuscript|abstract|publication)| on [\\w ,]{4,30})?";
const NAMED_NOTICE =
  "(?:(?:retraction|withdrawal) (?:note|notice|statement)|(?:notice|statement) of (?:retraction|withdrawal))";
const NOTICE = `(?:${NAMED_NOTICE}|retraction|withdrawal)`;
const SEPARATOR = "(?: ?[:\\u2014]| [\\u2013-](?= ))";
const QUOTES = "[ \"'\\u2018\\u2019\\u201c\\u201d]{0,3}";

/** "[Retracted] Title", "RETRACTED ARTICLE: Title" */
const before = (words: string) =>
  `(?:[\\[(] ?${words} ?[\\])]|\\b${words}${SEPARATOR})${QUOTES}`;
/** "Retraction Note: Title", "Retraction notice to “Title”" */
const NOTICE_BEFORE = `(?:${before(NOTICE)}|\\b${NAMED_NOTICE} (?:to|of|for)\\b ?:?${QUOTES}|\\b(?:retraction|withdrawal) (?:to|of|for) ?:${QUOTES})`;
/** "Title (Retracted)", "Title – RETRACTED", also before the name of the site */
const STATUS_AFTER = `[."'\\u2019\\u201d]{0,2}(?: ?[\\[(] ?${STATUS}(?:[.,;:] [^\\])]{0,200})? ?[\\])]|${SEPARATOR} ?${STATUS}(?= ?(?:$|[|\\u2013\\u2014-] )))`;

const LEADING_STATUS = new RegExp(`^${before(STATUS)}`, "i");
const TRAILING_STATUS = new RegExp(`${STATUS_AFTER}$`, "i");
const LEADING_NAMED_NOTICE = new RegExp(`^${NAMED_NOTICE}\\b`, "i");
const LEADING_NOTICE = new RegExp(`^${NOTICE_BEFORE}`, "i");

// All functions expect text with collapsed white space.

/** Whether a title carries the mark itself, so the paper needs no other check. */
export function hasRetractionMark(title: string) {
  return (
    LEADING_STATUS.test(title) ||
    TRAILING_STATUS.test(title) ||
    (LEADING_NAMED_NOTICE.test(title) && LEADING_NOTICE.test(title))
  );
}

/**
 * The title of the retracted paper behind a marked record or a notice.
 * A notice is a record of its own, with its own DOI and a later year.
 */
export function parseRetractedTitle(title: string) {
  if (LEADING_NOTICE.test(title)) {
    return {
      isNotice: true,
      title: title
        .replace(LEADING_NOTICE, "")
        // Elsevier adds the journal: “Title” [Sci. Total Environ. 123 (2020) 1].
        .replace(/\s*\[[^\]]*\]\s*$/, ""),
    };
  }
  if (!LEADING_STATUS.test(title) && !TRAILING_STATUS.test(title)) {
    return undefined;
  }
  return {
    isNotice: false,
    title: title.replace(LEADING_STATUS, "").replace(TRAILING_STATUS, ""),
  };
}

/** Whether a page puts the mark directly before or after a paper's title. */
export function marksTitleAsRetracted(page: string, titlePattern: string) {
  return new RegExp(
    `(?:${before(STATUS)}|${NOTICE_BEFORE})${titlePattern}|${titlePattern}${STATUS_AFTER}`,
    "iu",
  ).test(page);
}

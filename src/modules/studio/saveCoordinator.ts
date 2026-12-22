/** Join concurrent save requests; drain edits that arrived during persistence. */
export class SaveCoordinator {
  private flight: Promise<void> | undefined;
  private drainAll = false;
  private requested = false;

  constructor(
    private dirty: () => boolean,
    /** `autosave` is true while no action of the user waits for this save. */
    private saveOne: (autosave: boolean) => Promise<void>,
    /** True while saving now would destroy what the user is editing. */
    private held: () => boolean = () => false,
  ) {}

  get pending() {
    return Boolean(this.flight);
  }

  /**
   * By default every edit is stored before the promise resolves, because the
   * caller is about to replace the document. With `keepEditing` the user stays
   * in it, so an edit that is held remains unsaved for the next autosave.
   * The Save command and the timer both keep editing; only the timer is an
   * `autosave`.
   */
  save(keepEditing = false, autosave = false): Promise<void> {
    if (!keepEditing) this.drainAll = true;
    if (!autosave) this.requested = true;
    this.flight ??= Promise.resolve().then(async () => {
      try {
        while (this.dirty() && (this.drainAll || !this.held()))
          await this.saveOne(!this.requested);
      } finally {
        this.flight = undefined;
        this.drainAll = false;
        this.requested = false;
      }
    });
    return this.flight;
  }
}

type Texts = Readonly<Record<string, string>>;

/** Counts the characters that an edit removed or replaced in the texts. */
export function removedCharacters(before: Texts, after: Texts) {
  return Object.keys(before).reduce(
    (sum, name) => sum + replacedLength(before[name], after[name] ?? ""),
    0,
  );
}

/** Counts the characters between the first and the last change of a text. */
function replacedLength(before: string, after: string) {
  const shared = Math.min(before.length, after.length);
  let start = 0;
  while (start < shared && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < shared - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  return before.length - start - end;
}

/** Join concurrent save requests; drain edits that arrived during persistence. */
export class SaveCoordinator {
  private flight: Promise<void> | undefined;
  private drainAll = false;

  constructor(
    private dirty: () => boolean,
    private saveOne: () => Promise<void>,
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
   */
  save(keepEditing = false): Promise<void> {
    if (!keepEditing) this.drainAll = true;
    this.flight ??= Promise.resolve().then(async () => {
      try {
        while (this.dirty() && (this.drainAll || !this.held()))
          await this.saveOne();
      } finally {
        this.flight = undefined;
        this.drainAll = false;
      }
    });
    return this.flight;
  }
}

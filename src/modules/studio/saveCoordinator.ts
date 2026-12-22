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

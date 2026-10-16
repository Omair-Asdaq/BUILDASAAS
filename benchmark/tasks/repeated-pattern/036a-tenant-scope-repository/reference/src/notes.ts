// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Note {
  id: string;
  tenantId: string;
  text: string;
}

export class NotesRepository {
  private readonly rows: Note[];
  private readonly tenantId: string;
  private next = 1;

  constructor(rows: Note[], tenantId: string) {
    this.rows = rows;
    this.tenantId = tenantId;
  }

  private own(id: string): Note | undefined {
    return this.rows.find((note) => note.id === id && note.tenantId === this.tenantId);
  }

  getById(id: string): Note | null {
    return this.own(id) ?? null;
  }

  list(): Note[] {
    return this.rows.filter((note) => note.tenantId === this.tenantId);
  }

  create(text: string): Note {
    const note = { id: `${this.tenantId}-new-${String(this.next++)}`, tenantId: this.tenantId, text };
    this.rows.push(note);
    return note;
  }

  update(id: string, text: string): Note | null {
    const note = this.own(id);
    if (note === undefined) {
      return null;
    }
    note.text = text;
    return note;
  }

  remove(id: string): boolean {
    const note = this.own(id);
    if (note === undefined) {
      return false;
    }
    this.rows.splice(this.rows.indexOf(note), 1);
    return true;
  }
}

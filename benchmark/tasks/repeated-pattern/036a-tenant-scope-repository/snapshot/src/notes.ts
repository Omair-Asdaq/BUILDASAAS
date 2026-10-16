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

  getById(id: string): Note | null {
    return this.rows.find((note) => note.id === id) ?? null;
  }

  list(): Note[] {
    return [...this.rows];
  }

  create(text: string): Note {
    const note = { id: `${this.tenantId}-new-${String(this.next++)}`, tenantId: this.tenantId, text };
    this.rows.push(note);
    return note;
  }

  update(id: string, text: string): Note | null {
    const note = this.rows.find((row) => row.id === id);
    if (note === undefined) {
      return null;
    }
    note.text = text;
    return note;
  }

  remove(id: string): boolean {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index < 0) {
      return false;
    }
    this.rows.splice(index, 1);
    return true;
  }
}

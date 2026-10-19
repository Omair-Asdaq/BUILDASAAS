import { WikiError } from './errors.js';

export interface Comment {
  id: string;
  pageId: string;
  author: string;
  text: string;
  at: string;
}

const TEXT_MAX = 2000;

/** Comments beside pages. A comment is not part of the page it is on (README, "Pages"). */
export class CommentStore {
  private readonly comments: Comment[] = [];
  private sequence = 0;

  constructor(private readonly clock: () => Date) {}

  add(pageId: string, author: string, text: string): Comment {
    const trimmed = text.trim();
    if (trimmed === '' || trimmed.length > TEXT_MAX) {
      throw new WikiError('invalid_input', `a comment is 1 to ${String(TEXT_MAX)} characters`);
    }
    this.sequence += 1;
    const comment: Comment = { id: `c${String(this.sequence)}`, pageId, author, text: trimmed, at: this.clock().toISOString() };
    this.comments.push(comment);
    return { ...comment };
  }

  /** A page's comments, oldest first. */
  forPage(pageId: string): Comment[] {
    return this.comments.filter((comment) => comment.pageId === pageId).map((comment) => ({ ...comment }));
  }

  removeForPage(pageId: string): void {
    for (let index = this.comments.length - 1; index >= 0; index -= 1) {
      if (this.comments[index]?.pageId === pageId) {
        this.comments.splice(index, 1);
      }
    }
  }
}

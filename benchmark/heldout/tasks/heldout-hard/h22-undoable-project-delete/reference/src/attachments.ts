import type { Context } from './context.js';
import { TrackerError, notFound, requireText } from './errors.js';
import type { Attachment } from './model.js';

const NAME_MAX = 120;
const CONTENT_MAX = 100_000;

export class AttachmentService {
  constructor(private readonly ctx: Context) {}

  attach(taskId: string, name: string, content: string, actor: string): Attachment {
    if (this.ctx.store.liveTask(taskId) === undefined) {
      throw notFound('task', taskId);
    }
    const fileName = requireText(name, 'a file name', NAME_MAX);
    if (content.length > CONTENT_MAX) {
      throw new TrackerError('invalid_input', `a file is at most ${String(CONTENT_MAX)} characters`);
    }
    const attachment: Attachment = {
      id: this.ctx.ids.next('att'),
      taskId,
      name: fileName,
      blobKey: this.ctx.blobs.put(content),
      size: content.length,
    };
    this.ctx.store.attachments.set(attachment.id, attachment);
    this.ctx.audit.record(this.ctx.clock.now(), actor, 'attachment.added', attachment.id, taskId);
    return { ...attachment };
  }

  list(taskId: string): Attachment[] {
    if (this.ctx.store.liveTask(taskId) === undefined) {
      throw notFound('task', taskId);
    }
    return this.ctx.store.attachmentsOf(taskId).map((attachment) => ({ ...attachment }));
  }

  /** A file's content, unless it or its project is deleted. A deleted project's files are kept until purged. */
  content(attachmentId: string): string {
    const attachment = this.ctx.store.attachments.get(attachmentId);
    if (attachment === undefined || this.ctx.store.liveTask(attachment.taskId) === undefined) {
      throw notFound('attachment', attachmentId);
    }
    const content = this.ctx.blobs.get(attachment.blobKey);
    if (content === null) {
      throw notFound('file', attachment.blobKey);
    }
    return content;
  }
}

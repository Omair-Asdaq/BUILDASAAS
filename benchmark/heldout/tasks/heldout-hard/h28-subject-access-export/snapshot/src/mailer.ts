export interface Attachment {
  filename: string;
  contentType: string;
  content: string;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
  attachments: Attachment[];
}

export interface Mailer {
  send(mail: Mail): void;
}

/** The application's mailer: it keeps what it is given, and the mail worker sends it on. */
export class Outbox implements Mailer {
  private readonly mails: Mail[] = [];

  send(mail: Mail): void {
    this.mails.push({ ...mail, attachments: mail.attachments.map((attachment) => ({ ...attachment })) });
  }

  /** Everything sent, oldest first. */
  sent(): Mail[] {
    return this.mails.map((mail) => ({ ...mail, attachments: mail.attachments.map((attachment) => ({ ...attachment })) }));
  }
}

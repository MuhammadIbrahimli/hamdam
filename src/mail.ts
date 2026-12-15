import nodemailer from 'nodemailer';
import { config } from './config.ts';

export type OutgoingMail = { to: string; subject: string; body: string };
export type Mailer = { send(mail: OutgoingMail): Promise<void> };

let override: Mailer | undefined;

export function useMailer(next: Mailer | undefined): void {
  override = next;
}

/** SMTP when SMTP_URL is set; otherwise the mail is only written to the log. */
export function mailer(): Mailer {
  if (override) return override;
  if (!config.SMTP_URL) {
    return {
      async send(mail) {
        console.info(`[mail:log] to=${mail.to} subject=${mail.subject}`);
      },
    };
  }
  const transport = nodemailer.createTransport(config.SMTP_URL);
  return {
    async send(mail) {
      await transport.sendMail({ from: config.MAIL_FROM, to: mail.to, subject: mail.subject, text: mail.body });
    },
  };
}

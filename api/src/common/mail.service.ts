import { Injectable, Logger } from "@nestjs/common";
import nodemailer from "nodemailer";
import { env } from "./config";

export type Mail = { to: string; subject: string; text: string; html: string };
/** sent = delivered to the SMTP server; otherwise why not ("not_configured" = no SMTP settings yet). */
export type MailResult = { sent: true } | { sent: false; reason: "not_configured" | "failed" };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Sends e-mail through the SMTP server in the settings (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM).
 *  Without SMTP_HOST nothing is sent and the caller shows the details on screen instead. */
@Injectable()
export class MailService {
  private readonly log = new Logger("Mail");
  private transport: nodemailer.Transporter | null = null;

  get configured() { return !!env.smtp.host && !!env.smtp.from; }

  async send(m: Mail): Promise<MailResult> {
    if (!this.configured) return { sent: false, reason: "not_configured" };
    const s = env.smtp;
    this.transport ??= nodemailer.createTransport({
      host: s.host, port: s.port, secure: s.secure,                       // secure = TLS from the start (port 465)
      auth: s.user ? { user: s.user, pass: s.pass } : undefined,
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000,
    });
    try {
      await this.transport.sendMail({ from: s.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
      return { sent: true };
    } catch (e) {
      this.log.warn(`e-mail to ${m.to.replace(/^(.).*@/, "$1***@")} failed: ${(e as Error).message}`);
      return { sent: false, reason: "failed" };
    }
  }

  /** The "your NetraIQ login" e-mail: login address, username, temporary password, must change on first sign-in. */
  loginMail(p: { to: string; company: string; username: string; password: string; loginUrl: string; reset?: boolean }): Mail {
    const subject = p.reset ? `NetraIQ: your password for ${p.company} was reset` : `Your NetraIQ login for ${p.company}`;
    const intro = p.reset
      ? `The password of your NetraIQ login for ${p.company} was reset by the administrator.`
      : `An account has been created for ${p.company} on NetraIQ.`;
    const text = [
      "Hello,", "", intro, "",
      `Sign in at: ${p.loginUrl}`, `Username:   ${p.username}`, `Temporary password: ${p.password}`, "",
      "You will be asked to choose your own password when you sign in. Please do not share this e-mail.", "",
      "NetraIQ",
    ].join("\n");
    const row = (k: string, v: string, mono = false) =>
      `<tr><td style="padding:6px 12px 6px 0;color:#666">${k}</td><td style="padding:6px 0;font-weight:600${mono ? ";font-family:Consolas,monospace" : ""}">${v}</td></tr>`;
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222;max-width:520px">
<p>Hello,</p><p>${esc(intro)}</p>
<table style="border-collapse:collapse;margin:12px 0">
${row("Sign in at", `<a href="${esc(p.loginUrl)}">${esc(p.loginUrl)}</a>`)}
${row("Username", esc(p.username), true)}
${row("Temporary password", esc(p.password), true)}
</table>
<p>You will be asked to choose your own password when you sign in. Please do not share this e-mail.</p>
<p style="color:#666">NetraIQ</p></div>`;
    return { to: p.to, subject, text, html };
  }
}

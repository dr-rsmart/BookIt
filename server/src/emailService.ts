/**
 * BookIt! Email Delivery Service (ctp-now parity)
 * ------------------------------------------------
 * Ported from ctp-now's EmailService delivery path: Resend HTTP API first,
 * then a dependency-free raw-socket SMTP fallback (implicit TLS on 465,
 * STARTTLS on 587). Sender defaults to admin@smartpatel.tech.
 */

import crypto from 'crypto';
import net from 'net';
import tls from 'tls';
import config from './config.js';
import { logger } from './logger.js';

export const DEFAULT_SENDER_EMAIL = 'admin@smartpatel.tech';

export function extractAddress(addr: string): string {
  const match = String(addr || '').match(/<([^>]+)>/);
  return match ? match[1].trim() : String(addr || '').trim();
}

export function wrapBase64(content: string): string {
  const b64 = Buffer.from(content, 'utf8').toString('base64');
  return b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

export function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** RFC 2047 encoded-word for non-ASCII subjects (hardening over ctp-now). */
export function encodeSubject(subject: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(subject)
    ? subject
    : `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`;
}

export function buildMimePayload(opts: {
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}): string {
  const replyToAddress = extractAddress(opts.replyTo || opts.from);
  const boundary = `bookit-${crypto.randomUUID()}`;
  const messageId = `<${crypto.randomUUID()}@book-it.tech>`;
  const headers = [
    `From: ${opts.from}`,
    `Reply-To: ${replyToAddress}`,
    `To: ${opts.to}`,
    `Subject: ${encodeSubject(opts.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    `MIME-Version: 1.0`,
  ];
  if (!opts.html) {
    return [
      ...headers,
      `Content-Type: text/plain; charset=utf-8`,
      `Content-Transfer-Encoding: base64`,
      ``,
      wrapBase64(opts.text),
      `.`,
    ].join('\r\n');
  }
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(opts.text),
    `--${boundary}`,
    `Content-Type: text/html; charset=utf-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(opts.html),
    `--${boundary}--`,
    `.`,
  ].join('\r\n');
}

export interface SmtpOptions {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  security?: 'implicit' | 'starttls' | 'none';
  timeoutMs?: number;
}

/** Dependency-free SMTP client (ctp-now parity + STARTTLS hardening for 587). */
export function sendSmtpMail(options: SmtpOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const security = options.security ?? (options.port === 465 ? 'implicit' : 'starttls');
    if (security === 'none' && process.env.NODE_ENV === 'production') {
      logger.error('[email] Refusing cleartext SMTP in production');
      resolve(false);
      return;
    }

    let socket: net.Socket | tls.TLSSocket =
      security === 'implicit'
        ? tls.connect(options.port, options.host, { servername: options.host })
        : net.connect(options.port, options.host);

    let finished = false;
    let dataAccepted = false;
    const timer = setTimeout(() => {
      logger.error({ host: options.host, port: options.port }, '[email] SMTP connection timed out');
      done(dataAccepted);
    }, options.timeoutMs ?? 10_000);
    timer.unref();

    function done(ok: boolean) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(ok);
    }

    let buffer = '';
    const pending: Array<(line: string) => void> = [];
    function attach(sock: net.Socket | tls.TLSSocket) {
      sock.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\r\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (/^\d{3}-/.test(line)) continue; // multi-line continuation
          if (!/^\d{3} /.test(line)) continue;
          const waiter = pending.shift();
          if (waiter) waiter(line);
        }
      });
      sock.on('error', (err) => {
        if (!dataAccepted) {
          logger.error({ err: err.message, host: options.host }, '[email] SMTP socket error');
        }
        done(dataAccepted);
      });
      sock.on('close', () => done(dataAccepted));
      sock.on('end', () => done(dataAccepted));
    }
    attach(socket);

    const waitResponse = () => new Promise<string>((res) => pending.push(res));
    const send = (cmd: string) => socket.write(`${cmd}\r\n`);
    const codeOf = (line: string) => Number(line.slice(0, 3));

    const fromAddress = extractAddress(options.from);
    const toAddress = extractAddress(options.to);
    const cleanPass = options.pass ? options.pass.replace(/\s+/g, '') : undefined;
    const mimePayload = buildMimePayload(options);

    (async () => {
      try {
        let line = await waitResponse(); // server greeting
        if (codeOf(line) >= 400) return done(false);

        const ehlo = async () => {
          send('EHLO book-it.tech');
          line = await waitResponse();
          return codeOf(line) < 400;
        };

        if (security === 'starttls') {
          if (!(await ehlo())) return done(false);
          send('STARTTLS');
          line = await waitResponse();
          if (codeOf(line) !== 220) return done(false);
          const plain = socket as net.Socket;
          plain.removeAllListeners('data');
          plain.removeAllListeners('error');
          plain.removeAllListeners('close');
          plain.removeAllListeners('end');
          buffer = '';
          socket = tls.connect({ socket: plain, servername: options.host });
          attach(socket);
          if (!(await ehlo())) return done(false);
        } else {
          if (!(await ehlo())) return done(false);
        }

        if (options.user && cleanPass) {
          const authToken = Buffer.from(`\0${options.user}\0${cleanPass}`).toString('base64');
          send(`AUTH PLAIN ${authToken}`);
          line = await waitResponse();
          if (codeOf(line) >= 400) return done(false);
        }

        send(`MAIL FROM:<${fromAddress}>`);
        line = await waitResponse();
        if (codeOf(line) >= 400) return done(false);

        send(`RCPT TO:<${toAddress}>`);
        line = await waitResponse();
        if (codeOf(line) >= 400) return done(false);

        send('DATA');
        line = await waitResponse();
        if (codeOf(line) !== 354) return done(false);

        send(mimePayload);
        line = await waitResponse();
        if (codeOf(line) >= 200 && codeOf(line) < 300) dataAccepted = true;
        else return done(false);

        send('QUIT');
        done(true);
      } catch {
        done(dataAccepted);
      }
    })();
  });
}

export interface EmailDeliveryResult {
  delivered: boolean;
  channel: 'resend' | 'smtp' | 'none';
  sender: string;
}

export function isSmtpConfigured(): boolean {
  const pass = (process.env.SMTP_PASS || process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  return Boolean(pass);
}

export function isEmailConfigured(): boolean {
  return Boolean(config.resendApiKey) || isSmtpConfigured();
}

/**
 * Spam-safety gate: real outbound email is only enabled in production, or when
 * explicitly opted-in via EMAIL_ALLOW_NON_PROD=true. Local dev / test never
 * blasts real inboxes on every change or cron tick.
 */
export function isLiveEmailEnabled(): boolean {
  if (process.env.NODE_ENV === 'test') return false;
  if (!config.isProduction && process.env.EMAIL_ALLOW_NON_PROD !== 'true') return false;
  return isEmailConfigured();
}

/** ctp-now parity ladder: Resend HTTP API first, raw-socket SMTP fallback second. */
export async function deliverEmail(params: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  from?: string;
}): Promise<EmailDeliveryResult> {
  const from = (
    params.from ||
    process.env.SMTP_FROM ||
    process.env.MAIL_FROM ||
    config.notifyEmailFrom
  ).trim();
  const replyTo = params.replyTo || DEFAULT_SENDER_EMAIL;
  const recipientEmail = extractAddress(params.to);

  if (!isLiveEmailEnabled()) {
    logger.info(
      { to: recipientEmail, subject: params.subject },
      '[email] Suppressed (non-production). Set EMAIL_ALLOW_NON_PROD=true to send live.',
    );
    return { delivered: false, channel: 'none', sender: extractAddress(from) };
  }

  if (config.resendApiKey && process.env.NODE_ENV !== 'test') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [recipientEmail],
          reply_to: replyTo,
          subject: params.subject,
          text: params.text,
          ...(params.html ? { html: params.html } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { delivered: true, channel: 'resend', sender: extractAddress(from) };
      logger.warn({ status: res.status }, '[email] Resend API rejected delivery');
    } catch (err) {
      logger.warn({ err }, '[email] Resend request failed');
    }
  }

  // SMTP env is read at call time (ctp-now parity) so it is Railway-configurable
  // without rebuilds and testable against a local mock server.
  const smtpHost = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpUser = (process.env.SMTP_USER || DEFAULT_SENDER_EMAIL).trim();
  const smtpPass =
    (process.env.SMTP_PASS || process.env.SMTP_PASSWORD || '').replace(/\s+/g, '') || undefined;

  if (smtpHost && smtpPass && process.env.NODE_ENV !== 'test') {
    const sent = await sendSmtpMail({
      host: smtpHost,
      port: smtpPort,
      user: smtpUser,
      pass: smtpPass,
      from,
      replyTo,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    if (sent) return { delivered: true, channel: 'smtp', sender: smtpUser };
    logger.error({ smtpHost, smtpPort, recipientEmail }, '[email] SMTP delivery failed');
  }

  return { delivered: false, channel: 'none', sender: extractAddress(from) };
}

// ── BookIt!-branded HTML templates (ctp-now structure, BookIt palette) ──

function emailShell(title: string, inner: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background-color:#FFF9F7;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#291822;">
  <div style="max-width:540px;margin:0 auto;background-color:#FFFFFF;border:1px solid #F3DFD9;border-radius:24px;overflow:hidden;">
    <div style="padding:20px 28px;border-bottom:1px solid #F3DFD9;text-align:center;">
      <div style="font-size:24px;font-weight:900;color:#EE361C;">BookIt!</div>
      <div style="font-size:12px;color:#6E5A64;margin-top:4px;">Book appointments across South Africa</div>
    </div>
    <div style="padding:28px;">${inner}</div>
    <div style="padding:14px 28px;background-color:#FFF9F7;border-top:1px solid #F3DFD9;font-size:11px;color:#6E5A64;text-align:center;">
      Sent by BookIt! · <a href="mailto:${DEFAULT_SENDER_EMAIL}" style="color:#EE361C;">${DEFAULT_SENDER_EMAIL}</a>
    </div>
  </div>
</body>
</html>`;
}

/** Generic branded wrapper for any outbox notification, with optional CTA. */
export function buildNotificationHtml(title: string, body: string, ctaUrl?: string, trackToken?: string): string {
  const paragraphs = String(body || '')
    .split('\n')
    .filter((p) => p.trim())
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#291822;">${escapeHtml(p)}</p>`,
    )
    .join('');
  const cta = ctaUrl
    ? `<div style="text-align:center;margin:22px 0 6px;"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:13px 28px;background-color:#EE361C;color:#FFFFFF;font-weight:700;font-size:14px;text-decoration:none;border-radius:999px;">View in BookIt!</a></div>`
    : '';
  const pixel = trackToken
    ? `<img src="${config.publicWebUrl}/api/track/open/${trackToken}" width="1" height="1" alt="" style="display:none;" />`
    : '';
  return emailShell(
    title,
    `<h2 style="margin:0 0 14px;font-size:19px;color:#291822;">${escapeHtml(title)}</h2>${paragraphs}${cta}${pixel}`,
  );
}

/** Rich booking details card — labeled rows + action button, BookIt branding. */
export function buildBookingEmailHtml(opts: {
  title: string;
  intro?: string;
  rows: Array<[string, string]>;
  ctaUrl?: string;
  ctaLabel?: string;
  trackToken?: string;
}): string {
  const rowsHtml = opts.rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:7px 14px 7px 0;font-size:12px;color:#6E5A64;white-space:nowrap;vertical-align:top;font-weight:700;">${escapeHtml(label)}</td><td style="padding:7px 0;font-size:14px;color:#291822;line-height:1.5;">${escapeHtml(value)}</td></tr>`,
    )
    .join('');
  const intro = opts.intro
    ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#291822;">${escapeHtml(opts.intro)}</p>`
    : '';
  const cta = opts.ctaUrl
    ? `<div style="text-align:center;margin:22px 0 6px;"><a href="${escapeHtml(opts.ctaUrl)}" style="display:inline-block;padding:13px 28px;background-color:#EE361C;color:#FFFFFF;font-weight:700;font-size:14px;text-decoration:none;border-radius:999px;">${escapeHtml(opts.ctaLabel || 'View in BookIt!')}</a></div>`
    : '';
  const inner = `<h2 style="margin:0 0 12px;font-size:19px;color:#291822;">${escapeHtml(opts.title)}</h2>${intro}<div style="background-color:#FFF9F7;border:1px solid #F3DFD9;border-radius:12px;padding:8px 16px;"><table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rowsHtml}</table></div>${cta}${opts.trackToken ? `<img src="${config.publicWebUrl}/api/track/open/${opts.trackToken}" width="1" height="1" alt="" style="display:none;" />` : ''}`;
  return emailShell(opts.title, inner);
}

/** OTP code email — ctp-now-style code box, BookIt branding. */
export function buildOtpEmailHtml(code: string): string {
  const inner = `
    <h2 style="margin:0 0 12px;font-size:19px;color:#291822;">Verify your email</h2>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#291822;">Enter this 6-digit code to confirm your booking:</p>
    <div style="padding:18px;background-color:#FFF9F7;border:2px solid #EE361C;border-radius:12px;text-align:center;font-family:monospace;font-size:32px;font-weight:800;letter-spacing:8px;color:#291822;margin-bottom:20px;">${escapeHtml(code)}</div>
    <p style="margin:0;font-size:12px;line-height:1.5;color:#6E5A64;">This code expires in <strong>10 minutes</strong> and can only be used once. If you did not request it, you can safely ignore this email. Never share this code with anyone.</p>`;
  return emailShell('Your BookIt! verification code', inner);
}

/** Password reset email with CTA button. */
export function buildResetEmailHtml(resetUrl: string): string {
  const inner = `
    <h2 style="margin:0 0 12px;font-size:19px;color:#291822;">Reset your password</h2>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#291822;">We received a password reset request for your BookIt! account. Click below to choose a new password:</p>
    <div style="text-align:center;margin-bottom:20px;"><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:13px 28px;background-color:#EE361C;color:#FFFFFF;font-weight:700;font-size:14px;text-decoration:none;border-radius:999px;">Reset password</a></div>
    <p style="margin:0;font-size:12px;line-height:1.5;color:#6E5A64;">This link is valid for <strong>1 hour</strong>. If you did not request a reset, you can safely ignore this email — your password has not been changed.</p>`;
  return emailShell('Reset your BookIt! password', inner);
}
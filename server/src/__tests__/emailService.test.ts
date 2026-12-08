/**
 * Email Service tests (ctp-now parity path)
 * ------------------------------------------
 * Pure MIME/helper tests + a local mock SMTP server exercising the raw-socket
 * client (success, multi-line EHLO, AUTH failure, timeout). No real network.
 */

import { describe, it, expect, afterAll } from 'vitest';
import net from 'net';
import {
  extractAddress,
  wrapBase64,
  escapeHtml,
  encodeSubject,
  buildMimePayload,
  sendSmtpMail,
  buildNotificationHtml,
  buildOtpEmailHtml,
  buildResetEmailHtml,
  DEFAULT_SENDER_EMAIL,
} from '../emailService.js';

describe('email helpers', () => {
  it('extracts bare addresses from display-name form', () => {
    expect(extractAddress('BookIt! <admin@smartpatel.tech>')).toBe('admin@smartpatel.tech');
    expect(extractAddress('admin@smartpatel.tech')).toBe('admin@smartpatel.tech');
    expect(extractAddress('')).toBe('');
  });

  it('wraps base64 at 76 columns and roundtrips content', () => {
    const text = 'Hello BookIt! '.repeat(30);
    const wrapped = wrapBase64(text);
    for (const line of wrapped.split('\r\n')) expect(line.length).toBeLessThanOrEqual(76);
    expect(Buffer.from(wrapped.replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe(text);
  });

  it('escapes HTML and encodes non-ASCII subjects (RFC 2047)', () => {
    expect(escapeHtml('<a href="x">&\'')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    expect(encodeSubject('Plain ASCII')).toBe('Plain ASCII');
    const encoded = encodeSubject('BookIt! — confirmation');
    expect(encoded.startsWith('=?UTF-8?B?')).toBe(true);
    expect(Buffer.from(encoded.slice(10, -2), 'base64').toString('utf8')).toBe(
      'BookIt! — confirmation',
    );
  });

  it('builds text-only and multipart MIME payloads with correct headers', () => {
    const textOnly = buildMimePayload({
      from: 'BookIt! <admin@smartpatel.tech>',
      to: 'Sipho <sipho@bookit.com>',
      subject: 'Test',
      text: 'body text',
    });
    expect(textOnly).toContain('From: BookIt! <admin@smartpatel.tech>');
    expect(textOnly).toContain('Reply-To: admin@smartpatel.tech');
    expect(textOnly).toContain('Content-Type: text/plain; charset=utf-8');
    expect(textOnly.endsWith('\r\n.')).toBe(true);

    const multipart = buildMimePayload({
      from: 'BookIt! <admin@smartpatel.tech>',
      to: 'sipho@bookit.com',
      subject: 'Test',
      text: 'body text',
      html: '<p>body text</p>',
    });
    expect(multipart).toContain('multipart/alternative');
    expect(multipart).toContain('Content-Type: text/html; charset=utf-8');
  });

  it('renders branded templates with escaped content and CTA', () => {
    expect(DEFAULT_SENDER_EMAIL).toBe('admin@smartpatel.tech');
    const notif = buildNotificationHtml(
      'Booking <confirmed>',
      'Line 1\nLine 2',
      'https://book-it.tech/r/abc',
    );
    expect(notif).toContain('Booking &lt;confirmed&gt;');
    expect(notif).toContain('https://book-it.tech/r/abc');
    expect(notif).toContain('admin@smartpatel.tech');
    expect(buildOtpEmailHtml('123456')).toContain('123456');
    expect(buildResetEmailHtml('https://book-it.tech/reset-password?token=x')).toContain(
      'reset-password?token=x',
    );
  });
});

// ── Mock SMTP server ──

interface MockSmtp {
  server: net.Server;
  port: number;
  received: string[];
  close: () => Promise<void>;
}

async function startMockSmtp(authResponse: string, silent = false): Promise<MockSmtp> {
  const received: string[] = [];
  const server = net.createServer((sock) => {
    if (silent) return; // never respond → client timeout path
    sock.write('220 mock ESMTP ready\r\n');
    let buf = '';
    let inData = false;
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end === -1) return;
          received.push(`DATA_PAYLOAD:${buf.slice(0, end)}`);
          buf = buf.slice(end + 5);
          inData = false;
          sock.write('250 2.0.0 Ok: queued\r\n');
          continue;
        }
        const idx = buf.indexOf('\r\n');
        if (idx === -1) return;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        received.push(line);
        if (line.startsWith('EHLO')) sock.write('250-mock greets you\r\n250 OK\r\n');
        else if (line.startsWith('AUTH')) sock.write(authResponse);
        else if (line.startsWith('MAIL')) sock.write('250 OK\r\n');
        else if (line.startsWith('RCPT')) sock.write('250 OK\r\n');
        else if (line === 'DATA') {
          inData = true;
          sock.write('354 go ahead\r\n');
        } else if (line === 'QUIT') {
          sock.write('221 bye\r\n');
          sock.end();
        }
      }
    });
    sock.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    server,
    port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const opened: MockSmtp[] = [];
afterAll(async () => {
  for (const m of opened) await m.close();
});

describe('raw-socket SMTP client (mock server)', () => {
  it('delivers via EHLO → AUTH → MAIL → RCPT → DATA with correct envelope', async () => {
    const mock = await startMockSmtp('235 2.7.0 Accepted\r\n');
    opened.push(mock);
    const ok = await sendSmtpMail({
      host: '127.0.0.1',
      port: mock.port,
      security: 'none',
      user: 'admin@smartpatel.tech',
      pass: 'app password with spaces',
      from: 'BookIt! <admin@smartpatel.tech>',
      to: 'Sipho <sipho@bookit.com>',
      subject: 'Your BookIt! code: 123456',
      text: 'code 123456',
      html: '<p>code 123456</p>',
      timeoutMs: 5000,
    });
    expect(ok).toBe(true);
    expect(mock.received.some((l) => l.startsWith('EHLO book-it.tech'))).toBe(true);
    const auth = mock.received.find((l) => l.startsWith('AUTH PLAIN'));
    expect(auth).toBeTruthy();
    const decoded = Buffer.from(auth!.split(' ')[2], 'base64').toString('utf8');
    expect(decoded).toBe('\0admin@smartpatel.tech\0apppasswordwithspaces');
    expect(mock.received).toContain('MAIL FROM:<admin@smartpatel.tech>');
    expect(mock.received).toContain('RCPT TO:<sipho@bookit.com>');
    const payload = mock.received.find((l) => l.startsWith('DATA_PAYLOAD:'))!;
    expect(payload).toContain('Subject: Your BookIt! code: 123456');
    expect(payload).toContain('multipart/alternative');
  }, 15_000);

  it('returns false on AUTH rejection', async () => {
    const mock = await startMockSmtp('535 5.7.8 Authentication failed\r\n');
    opened.push(mock);
    const ok = await sendSmtpMail({
      host: '127.0.0.1',
      port: mock.port,
      security: 'none',
      user: 'admin@smartpatel.tech',
      pass: 'wrong',
      from: 'BookIt! <admin@smartpatel.tech>',
      to: 'sipho@bookit.com',
      subject: 'Test',
      text: 'test',
      timeoutMs: 5000,
    });
    expect(ok).toBe(false);
  }, 15_000);

  it('times out against a silent server', async () => {
    const mock = await startMockSmtp('', true);
    opened.push(mock);
    const ok = await sendSmtpMail({
      host: '127.0.0.1',
      port: mock.port,
      security: 'none',
      from: 'BookIt! <admin@smartpatel.tech>',
      to: 'sipho@bookit.com',
      subject: 'Test',
      text: 'test',
      timeoutMs: 300,
    });
    expect(ok).toBe(false);
  }, 15_000);
});
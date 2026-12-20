import nodemailer from 'nodemailer';

export interface InvitationMail {
  to: string;
  url: string;
  expiresAt: Date;
}

export interface Mailer {
  sendInvitation(mail: InvitationMail): Promise<void>;
}

export function createMailer(config: {
  host: string; port: number; secure: boolean; user?: string; pass?: string; from: string; tlsServername?: string;
}): Mailer {
  const transport = nodemailer.createTransport({
    host: config.host, port: config.port, secure: config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
    tls: config.tlsServername ? { servername: config.tlsServername } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  });
  return {
    async sendInvitation({ to, url, expiresAt }) {
      const result = await transport.sendMail({
        from: config.from, to, subject: 'Приглашение в TSUQueue',
        text: `Вас пригласили в TSUQueue — систему очередей на коллоквиумы.\n\nУстановите пароль по одноразовой ссылке:\n${url}\n\nСсылка действует 72 часа (до ${expiresAt.toISOString()}).\nЕсли вы не ожидали приглашение, проигнорируйте это письмо.`,
      });
      if (result.rejected.length) throw new Error('SMTP rejected recipient');
    },
  };
}

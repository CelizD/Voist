import { MailService } from './mail.service';

describe('MailService', () => {
  const OLD = process.env;
  beforeEach(() => { process.env = { ...OLD }; });
  afterAll(() => { process.env = OLD; });

  it('sin RESEND_API_KEY no llama a la red', async () => {
    delete process.env.RESEND_API_KEY;
    const f = jest.spyOn(global, 'fetch');
    await expect(new MailService().sendVerification('a@b.com', 'tok')).resolves.toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it('envía a Resend con auth, remitente y el token en el cuerpo', async () => {
    process.env.RESEND_API_KEY = 're_test';
    process.env.MAIL_FROM = 'Voist <hola@voist.app>';
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(new MailService().sendPasswordReset('a@b.com', 'abc123')).resolves.toBe(true);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_test');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ from: 'Voist <hola@voist.app>', to: ['a@b.com'] });
    expect(body.text).toContain('abc123');
    expect(body.html).toContain('reset-password?token=abc123');
  });

  it('un error de Resend o de red no lanza excepción', async () => {
    process.env.RESEND_API_KEY = 're_test';
    const svc = new MailService();
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response('nope', { status: 422 }));
    await expect(svc.send({ to: 'a@b.com', subject: 's', text: 't' })).resolves.toBe(false);
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('red caída'));
    await expect(svc.send({ to: 'a@b.com', subject: 's', text: 't' })).resolves.toBe(false);
  });
});

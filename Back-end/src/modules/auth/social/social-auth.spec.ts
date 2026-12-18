import { generateKeyPairSync } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { SocialAuthService } from './social-auth.service';
import { __resetAppleKeys, verifyApple, verifyGoogle } from './social-tokens';

const okJson = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);

describe('social tokens', () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_IDS = 'web.apps.googleusercontent.com,ios.apps.googleusercontent.com';
    process.env.APPLE_CLIENT_IDS = 'com.vendly.app';
    __resetAppleKeys();
  });

  describe('google', () => {
    const info = (over: Record<string, string> = {}) => ({ aud: 'ios.apps.googleusercontent.com', iss: 'https://accounts.google.com', sub: 'g-123', email: 'Ada@Gmail.com', email_verified: 'true', name: 'Ada Obi', exp: String(Math.floor(Date.now() / 1000) + 600), ...over });

    it('accepts a token for one of our client ids', async () => {
      const id = await verifyGoogle('tok', jest.fn(() => okJson(info())) as any);
      expect(id).toEqual({ provider: 'google', sub: 'g-123', email: 'ada@gmail.com', email_verified: true, name: 'Ada Obi' });
    });

    it('rejects tokens for other apps, expired tokens and unconfigured servers', async () => {
      await expect(verifyGoogle('tok', jest.fn(() => okJson(info({ aud: 'someone-else' }))) as any)).rejects.toThrow(/not meant for Vendly/);
      await expect(verifyGoogle('tok', jest.fn(() => okJson(info({ exp: '1000' }))) as any)).rejects.toThrow(/expired/);
      process.env.GOOGLE_CLIENT_IDS = '';
      delete process.env.GOOGLE_APP_ID;
      await expect(verifyGoogle('tok', jest.fn() as any)).rejects.toThrow(/not set up/);
    });
  });

  describe('apple', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
    const keys = jest.fn(() => okJson({ keys: [jwk] }));
    const sign = (claims: Record<string, unknown>, opts: jwt.SignOptions = {}) =>
      jwt.sign({ email: 'ada@privaterelay.appleid.com', email_verified: 'true', ...claims }, privateKey, { algorithm: 'RS256', keyid: 'k1', issuer: 'https://appleid.apple.com', audience: 'com.vendly.app', subject: 'a-001', expiresIn: 600, ...opts });

    it('verifies the signature against Apple’s published key', async () => {
      const id = await verifyApple(sign({}), keys as any);
      expect(id).toMatchObject({ provider: 'apple', sub: 'a-001', email: 'ada@privaterelay.appleid.com', email_verified: true });
    });

    it('rejects a token for another app or signed by someone else', async () => {
      await expect(verifyApple(sign({}, { audience: 'com.other.app' }), keys as any)).rejects.toThrow(/could not confirm/);
      const forger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
      const forged = jwt.sign({ email: 'x@y.com' }, forger, { algorithm: 'RS256', keyid: 'k1', issuer: 'https://appleid.apple.com', audience: 'com.vendly.app', subject: 'a-001' });
      await expect(verifyApple(forged, keys as any)).rejects.toThrow(/could not confirm/);
    });
  });
});

jest.mock('./social-tokens', () => {
  const actual = jest.requireActual('./social-tokens');
  return { ...actual, verifyGoogle: jest.fn(actual.verifyGoogle), verifyApple: jest.fn(actual.verifyApple) };
});
import * as tokens from './social-tokens';
import * as bcrypt from 'bcrypt';

describe('SocialAuthService', () => {
  const prisma: any = {
    account: { findUnique: jest.fn(), create: jest.fn() },
    user: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn((args) => ({ op: 'user.update', args })) },
    ucode: { deleteMany: jest.fn((args) => ({ op: 'ucode.deleteMany', args })) },
    $transaction: jest.fn((ops) => Promise.all(ops)),
  };
  const users: any = { createUser: jest.fn(), verifyLoginCode: jest.fn() };
  const auth: any = { login: jest.fn().mockResolvedValue({ success: true, authorization: { access_token: 'jwt' } }), revokeAllSessions: jest.fn().mockResolvedValue(undefined) };
  const service = new SocialAuthService(prisma, users, auth);
  const identity = { provider: 'google' as const, sub: 'g-123', email: 'ada@gmail.com', email_verified: true, name: 'Ada Obi' };
  const active = { id: 'u1', email: 'ada@gmail.com', status: 1, deleted_at: null, email_verified_at: null, type: 'CLIENT' };
  const verified = { ...active, email_verified_at: new Date('2026-01-01') };

  beforeEach(() => {
    jest.clearAllMocks();
    (tokens.verifyGoogle as jest.Mock).mockResolvedValue(identity);
    prisma.user.findUnique.mockResolvedValue(active);
  });

  it('signs in an already linked account', async () => {
    prisma.account.findUnique.mockResolvedValue({ user_id: 'u1' });
    await expect(service.signIn({ provider: 'google', id_token: 't' })).resolves.toMatchObject({ success: true });
    expect(prisma.account.create).not.toHaveBeenCalled();
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { email_verified_at: expect.any(Date) } });
    expect(auth.login).toHaveBeenCalledWith({ email: 'ada@gmail.com', userId: 'u1' });
  });

  it('links an existing email account the first time', async () => {
    prisma.account.findUnique.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
    prisma.user.findUnique.mockResolvedValue(verified);
    await service.signIn({ provider: 'google', id_token: 't' });
    expect(prisma.account.create).toHaveBeenCalledWith({ data: { user_id: 'u1', type: 'oauth', provider: 'google', provider_account_id: 'g-123' } });
    expect(users.createUser).not.toHaveBeenCalled();
    // a verified account keeps its password and sessions
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auth.revokeAllSessions).not.toHaveBeenCalled();
  });

  describe('linking an account whose email was never verified', () => {
    beforeEach(() => {
      prisma.account.findUnique.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
    });

    it('drops the password, two-step sign-in, codes and sessions the sign-up left, then verifies and links', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...active, is_two_factor_enabled: 1 });
      // whoever signed up set up two-step sign-in: the email's owner isn't asked for that code
      await expect(service.signIn({ provider: 'google', id_token: 't' })).resolves.toMatchObject({ success: true });
      expect(users.verifyLoginCode).not.toHaveBeenCalled();

      const wipe = prisma.user.update.mock.calls[0][0];
      expect(wipe).toMatchObject({ where: { id: 'u1' }, data: { two_factor_secret: null, is_two_factor_enabled: 0 } });
      expect(wipe.data).not.toHaveProperty('email_verified_at');
      // a new random password, stored hashed like any other
      expect(wipe.data.password).toMatch(/^\$2[aby]\$/);
      expect(prisma.ucode.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u1' } });
      expect(auth.revokeAllSessions).toHaveBeenCalledWith('u1');

      // then, in this order: verified, linked, signed in
      expect(prisma.user.update).toHaveBeenLastCalledWith({ where: { id: 'u1' }, data: { email_verified_at: expect.any(Date) } });
      expect(prisma.account.create).toHaveBeenCalledWith({ data: { user_id: 'u1', type: 'oauth', provider: 'google', provider_account_id: 'g-123' } });
      const order = (m: jest.Mock) => m.mock.invocationCallOrder[0];
      expect(order(auth.revokeAllSessions)).toBeLessThan(order(prisma.account.create));
      expect(order(prisma.account.create)).toBeLessThan(order(auth.login));
      expect(order(auth.revokeAllSessions)).toBeLessThan(prisma.user.update.mock.invocationCallOrder[1]);
    });

    it('the old password no longer matches', async () => {
      await service.signIn({ provider: 'google', id_token: 't' });
      const hash = prisma.user.update.mock.calls[0][0].data.password;
      await expect(bcrypt.compare('the-pre-registered-password', hash)).resolves.toBe(false);
    });

    it('leaves the account unverified and unlinked when the sessions could not be ended', async () => {
      auth.revokeAllSessions.mockRejectedValueOnce(new Error('Redis is down'));
      await expect(service.signIn({ provider: 'google', id_token: 't' })).rejects.toThrow('Redis is down');
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(prisma.account.create).not.toHaveBeenCalled();
      expect(auth.login).not.toHaveBeenCalled();
    });
  });

  it('asks a brand-new user for a role, then creates the account', async () => {
    prisma.account.findUnique.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(service.signIn({ provider: 'google', id_token: 't' })).resolves.toMatchObject({ needs_role: true });
    users.createUser.mockResolvedValue({ success: true, data: { id: 'u2' } });
    prisma.user.findUnique.mockResolvedValue({ ...active, id: 'u2' });
    await expect(service.signIn({ provider: 'google', id_token: 't', role: 'VENDOR' })).rejects.toThrow(/Terms of Service/);
    expect(users.createUser).not.toHaveBeenCalled();
    await service.signIn({ provider: 'google', id_token: 't', role: 'VENDOR', accepted_terms: true });
    expect(users.createUser).toHaveBeenCalledWith(expect.objectContaining({ email: 'ada@gmail.com', name: 'Ada Obi', type: 'VENDOR', accepted_terms: true }));
    expect(auth.login).toHaveBeenCalledWith({ email: 'ada@gmail.com', userId: 'u2' });
  });

  it('refuses suspended accounts and admins, and unverified emails', async () => {
    prisma.account.findUnique.mockResolvedValue({ user_id: 'u1' });
    prisma.user.findUnique.mockResolvedValueOnce({ ...active, status: 0 });
    await expect(service.signIn({ provider: 'google', id_token: 't' })).rejects.toThrow(/suspended/);
    prisma.user.findUnique.mockResolvedValueOnce({ ...active, type: 'ADMIN' });
    await expect(service.signIn({ provider: 'google', id_token: 't' })).rejects.toThrow(/Admins/);
    prisma.account.findUnique.mockResolvedValue(null);
    (tokens.verifyGoogle as jest.Mock).mockResolvedValue({ ...identity, email_verified: false });
    await expect(service.signIn({ provider: 'google', id_token: 't' })).rejects.toThrow(/isn’t verified/);
  });

  describe('two-step sign-in', () => {
    beforeEach(() => prisma.user.findUnique.mockResolvedValue({ ...active, is_two_factor_enabled: 1 }));

    it('asks for the code instead of signing in, like a password sign-in', async () => {
      prisma.account.findUnique.mockResolvedValue({ user_id: 'u1' });
      const err = await service.signIn({ provider: 'google', id_token: 't' }).catch((e) => e);
      expect(err).toMatchObject({ status: 401, message: 'Token is required' });
      expect(auth.login).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('refuses a wrong code and signs in with the right one, checking the Google token again', async () => {
      prisma.account.findUnique.mockResolvedValue({ user_id: 'u1' });
      users.verifyLoginCode.mockResolvedValueOnce(false);
      await expect(service.signIn({ provider: 'google', id_token: 't', token: '000000' })).rejects.toMatchObject({ status: 401, message: 'Invalid token' });
      users.verifyLoginCode.mockResolvedValueOnce(true);
      await expect(service.signIn({ provider: 'google', id_token: 't2', token: '123456' })).resolves.toMatchObject({ success: true });
      expect(users.verifyLoginCode).toHaveBeenLastCalledWith('u1', '123456');
      expect(tokens.verifyGoogle).toHaveBeenLastCalledWith('t2');
      expect(auth.login).toHaveBeenCalledTimes(1);
    });

    it('links an existing (verified) email account only once the code is right', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...verified, is_two_factor_enabled: 1 });
      prisma.account.findUnique.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
      await expect(service.signIn({ provider: 'google', id_token: 't' })).rejects.toThrow('Token is required');
      expect(prisma.account.create).not.toHaveBeenCalled();
      users.verifyLoginCode.mockResolvedValueOnce(true);
      await service.signIn({ provider: 'google', id_token: 't', token: '123456' });
      expect(prisma.account.create).toHaveBeenCalledWith({ data: { user_id: 'u1', type: 'oauth', provider: 'google', provider_account_id: 'g-123' } });
    });
  });

  it('turns token problems into a 401', async () => {
    (tokens.verifyGoogle as jest.Mock).mockRejectedValue(new tokens.SocialTokenError('Google could not confirm this sign-in. Try again.'));
    await expect(service.signIn({ provider: 'google', id_token: 't' })).rejects.toMatchObject({ status: 401 });
  });
});

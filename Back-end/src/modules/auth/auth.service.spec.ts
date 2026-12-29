import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { UserRepository } from 'src/common/repository/user/user.repository';
import { UcodeRepository } from 'src/common/repository/ucode/ucode.repository';
import * as bcrypt from 'bcrypt';
import { IdentityService } from '../identity/identity.service';

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('hashed-password'),
  compare: jest.fn().mockResolvedValue(true),
}));

const mockUser = {
  id: 'user-1',
  name: 'Jane Doe',
  email: 'jane@test.com',
  password: 'hashed-password',
  is_email_verified: true,
  two_factor_enabled: false,
  two_factor_secret: null,
  type: 'CUSTOMER',
};

const mockUserRepo = {
  getUserDetails: jest.fn(),
  exist: jest.fn(),
  validatePassword: jest.fn(),
};

const mockUcodeRepo = {
  createToken: jest.fn(),
  verifyToken: jest.fn(),
  validateToken: jest.fn(),
};

const mockJwt = {
  sign: jest.fn().mockReturnValue('mock-token'),
  verify: jest.fn().mockReturnValue({ userId: 'user-1' }),
};

const mockMail = {
  sendOtpCodeToEmail: jest.fn().mockResolvedValue(undefined),
  sendVerificationLink: jest.fn().mockResolvedValue(undefined),
};

const mockPrisma = {
  user: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  uCode: {
    create: jest.fn(),
    findFirst: jest.fn(),
    deleteMany: jest.fn(),
  },
};

const mockRedis = {
  get: jest.fn(),
  set: jest.fn().mockResolvedValue('OK'),
  del: jest.fn().mockResolvedValue(1),
  eval: jest.fn().mockResolvedValue(1),
  sadd: jest.fn().mockResolvedValue(1),
  srem: jest.fn().mockResolvedValue(1),
  smembers: jest.fn().mockResolvedValue([]),
  expire: jest.fn().mockResolvedValue(1),
  incr: jest.fn(),
};

/** A tiny Redis (get/set/del, and the rotate script's compare-and-swap) for the refresh tests. */
function memoryRedis() {
  const store = new Map<string, { value: string; ttl?: number }>();
  mockRedis.get.mockImplementation(async (k: string) => store.get(k)?.value ?? null);
  mockRedis.set.mockImplementation(async (k: string, value: string, _ex?: string, ttl?: number) => {
    store.set(k, { value, ttl });
    return 'OK';
  });
  mockRedis.del.mockImplementation(async (...keys: string[]) => keys.filter((k) => store.delete(k)).length);
  const sets = new Map<string, Set<string>>();
  mockRedis.sadd.mockImplementation(async (k: string, v: string) => void (sets.get(k) ?? sets.set(k, new Set()).get(k)!).add(v));
  mockRedis.srem.mockImplementation(async (k: string, ...vs: string[]) => void vs.forEach((v) => sets.get(k)?.delete(v)));
  mockRedis.smembers.mockImplementation(async (k: string) => [...(sets.get(k) ?? [])]);
  mockRedis.eval.mockImplementation(async (_script: string, _n: number, current: string, previous: string, presented: string, next: string, ttl: number, grace: number) => {
    if (store.get(current)?.value !== presented) return 0;
    store.set(current, { value: next, ttl });
    store.set(previous, { value: presented, ttl: grace });
    return 1;
  });
  return store;
}

describe('AuthService', () => {
  let service: AuthService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: JwtService, useValue: mockJwt },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MailService, useValue: mockMail },
        { provide: UserRepository, useValue: mockUserRepo },
        { provide: UcodeRepository, useValue: mockUcodeRepo },
        { provide: IdentityService, useValue: { status: jest.fn(), purgeForUser: jest.fn().mockResolvedValue(undefined) } },
        {
          provide: 'default_IORedisModuleConnectionToken',
          useValue: mockRedis,
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('me', () => {
    it('should return user data for valid userId', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ id: 'user-1', name: 'Jane Doe', email: 'jane@test.com', avatar: null, type: 'CUSTOMER' });

      const result: any = await service.me('user-1');
      expect(result.success).toBe(true);
      expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1' } }));
    });

    it('should report an unknown userId', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);

      const result: any = await service.me('bad-id');
      expect(result).toEqual({ success: false, message: 'User not found' });
    });
  });

  describe('login', () => {
    it('should return tokens and store the refresh token as a new session', async () => {
      mockUserRepo.getUserDetails.mockResolvedValue(mockUser);

      const result: any = await service.login({ email: 'jane@test.com', userId: 'user-1' });

      expect(result.success).toBe(true);
      expect(result.authorization).toEqual({ type: 'bearer', access_token: 'mock-token', refresh_token: 'mock-token' });
      expect(mockJwt.sign).toHaveBeenCalledWith(
        { email: 'jane@test.com', sub: 'user-1', type: 'CUSTOMER', sid: expect.stringMatching(/^[0-9a-f]{24}$/) },
        expect.any(Object),
      );
      const sid = mockJwt.sign.mock.calls[0][0].sid;
      expect(mockRedis.set).toHaveBeenCalledWith(`refresh_token:user-1:${sid}`, 'mock-token', 'EX', 604800);
      expect(mockRedis.sadd).toHaveBeenCalledWith('refresh_sessions:user-1', sid);
    });

    describe('one session per device', () => {
      beforeEach(() => mockUserRepo.getUserDetails.mockResolvedValue(mockUser));
      afterEach(() => {
        mockJwt.verify.mockReturnValue({ userId: 'user-1' });
        mockJwt.sign.mockImplementation(() => 'mock-token');
      });

      /** Signs in and returns the session id and refresh token it was given. */
      async function signIn(n: number) {
        mockJwt.sign.mockImplementation((p: any) => (p.typ === 'refresh' ? `refresh-${n}` : `access-${n}`));
        await service.login({ email: 'jane@test.com', userId: 'user-1' });
        return { sid: mockJwt.sign.mock.calls.at(-1)![0].sid as string, refresh: `refresh-${n}` };
      }
      const refreshWith = (d: { sid: string; refresh: string }) => {
        mockJwt.verify.mockReturnValueOnce({ sub: 'user-1', typ: 'refresh', sid: d.sid });
        return service.refreshToken(d.refresh) as Promise<any>;
      };

      it('signing in on a second device keeps the first one signed in', async () => {
        memoryRedis();
        const phone = await signIn(1);
        const laptop = await signIn(2);
        expect(phone.sid).not.toBe(laptop.sid);
        mockJwt.sign.mockImplementation((p: any) => (p.typ === 'refresh' ? 'rotated' : 'a'));
        expect((await refreshWith(phone)).success).toBe(true);
        expect((await refreshWith(laptop)).success).toBe(true);
        // the rotated tokens stay in their own sessions
        expect(mockJwt.sign).toHaveBeenCalledWith(expect.objectContaining({ sid: phone.sid, typ: 'refresh' }), expect.anything());
      });

      it('signing out ends only that device', async () => {
        const store = memoryRedis();
        const phone = await signIn(1);
        const laptop = await signIn(2);
        await service.revokeRefreshToken('user-1', phone.sid);
        expect((await refreshWith(phone)).success).toBe(false);
        expect(store.has(`refresh_token:user-1:${laptop.sid}`)).toBe(true);
        expect((await refreshWith(laptop)).success).toBe(true);
      });

      it('switching roles renews the same session instead of starting another', async () => {
        memoryRedis();
        await service.login({ email: 'jane@test.com', userId: 'user-1', sid: 'abc' });
        expect(mockJwt.sign).toHaveBeenLastCalledWith(expect.objectContaining({ sid: 'abc', typ: 'refresh' }), expect.anything());
      });

      it('deleting the account ends every session and the old single slot', async () => {
        const store = memoryRedis();
        const phone = await signIn(1);
        const laptop = await signIn(2);
        store.set('refresh_token:user-1', { value: 'legacy' });
        (mockUserRepo as any).deletionBlocker = jest.fn().mockResolvedValue(null);
        (mockUserRepo as any).deleteUser = jest.fn().mockResolvedValue({ success: true });
        await service.deleteAccount('user-1');
        expect([...store.keys()]).toEqual([]);
        expect((await refreshWith(phone)).success).toBe(false);
        expect((await refreshWith(laptop)).success).toBe(false);
      });

      it('keeps the account, its sessions and its ID check while bookings are unsettled', async () => {
        const store = memoryRedis();
        await signIn(1);
        const reason = 'You can’t delete your account yet. 1 booking is still open: finish or cancel it first. Then try again.';
        (mockUserRepo as any).deletionBlocker = jest.fn().mockResolvedValue(reason);
        (mockUserRepo as any).deleteUser = jest.fn();
        const purge = jest.spyOn((service as any).identity, 'purgeForUser');
        expect(await service.deleteAccount('user-1')).toEqual({ success: false, message: reason });
        expect((mockUserRepo as any).deleteUser).not.toHaveBeenCalled();
        expect(purge).not.toHaveBeenCalled();
        expect([...store.keys()].length).toBeGreaterThan(0);
      });

      describe('password reset and change', () => {
        beforeEach(() => {
          (mockUserRepo as any).changePassword = jest.fn().mockResolvedValue(undefined);
          (mockUcodeRepo as any).verifycheckToken = jest.fn().mockResolvedValue(true);
          (mockUcodeRepo as any).deleteToken = jest.fn().mockResolvedValue(undefined);
        });

        it('a reset signs every device out, and says so', async () => {
          const store = memoryRedis();
          const phone = await signIn(1);
          const laptop = await signIn(2);
          store.set('refresh_token:user-1', { value: 'legacy' });
          mockUserRepo.exist.mockResolvedValue(mockUser);
          const result: any = await service.resetPassword({ email: 'jane@test.com', token: '123456', password: 'new-password' });
          expect(result).toEqual({ success: true, message: 'Password updated successfully. You’ve been signed out on your other devices.' });
          expect([...store.keys()]).toEqual([]);
          expect((await refreshWith(phone)).success).toBe(false);
          expect((await refreshWith(laptop)).success).toBe(false);
        });

        it('a reset stops taking codes after too many wrong ones for that email', async () => {
          memoryRedis();
          mockUserRepo.exist.mockResolvedValue(mockUser);
          (mockUcodeRepo as any).verifycheckToken.mockResolvedValue(false);
          mockRedis.incr.mockResolvedValueOnce(6);
          const result: any = await service.resetPassword({ email: 'jane@test.com', token: '123456', password: 'new-password' });
          expect(result).toEqual({ success: false, message: 'Too many wrong codes. Please request a new code.' });
          expect((mockUcodeRepo as any).verifycheckToken).not.toHaveBeenCalled();
          expect((mockUserRepo as any).changePassword).not.toHaveBeenCalled();
        });

        describe('email change', () => {
          beforeEach(() => {
            mockUserRepo.getUserDetails.mockResolvedValue(mockUser);
            mockPrisma.user.findUnique.mockResolvedValue({ password: 'hashed-password' });
            (mockUcodeRepo as any).validateToken = jest.fn().mockResolvedValue(true);
            (mockUserRepo as any).changeEmail = jest.fn().mockResolvedValue(undefined);
          });

          it('needs the current password: a session alone changes nothing', async () => {
            memoryRedis();
            (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);
            for (const current_password of [undefined, 'wrong']) {
              const res: any = await service.changeEmail({ user_id: 'user-1', new_email: 'new@test.com', token: '123456', current_password });
              expect(res.success).toBe(false);
              expect(res.message).toMatch(/current password/);
            }
            const req: any = await service.requestEmailChange('user-1', 'new@test.com');
            expect(req.success).toBe(false);
            expect((mockUcodeRepo as any).validateToken).not.toHaveBeenCalled();
            expect(mockUcodeRepo.createToken).not.toHaveBeenCalled();
            expect((mockUserRepo as any).changeEmail).not.toHaveBeenCalled();
          });

          it('with the password and the code, changes it and signs the other devices out', async () => {
            const store = memoryRedis();
            const phone = await signIn(1);
            const laptop = await signIn(2);
            const res: any = await service.changeEmail({ user_id: 'user-1', new_email: 'new@test.com', token: '123456', current_password: 'pw', sid: laptop.sid });
            expect(res).toEqual({ success: true, message: 'Email updated successfully. You’ve been signed out on your other devices.' });
            expect((mockUserRepo as any).changeEmail).toHaveBeenCalledWith({ user_id: 'user-1', new_email: 'new@test.com' });
            expect(store.has(`refresh_token:user-1:${phone.sid}`)).toBe(false);
            expect(store.has(`refresh_token:user-1:${laptop.sid}`)).toBe(true);
          });

          it('stops taking codes for an address after too many wrong ones', async () => {
            memoryRedis();
            mockRedis.incr.mockResolvedValueOnce(6);
            const res: any = await service.changeEmail({ user_id: 'user-1', new_email: 'new@test.com', token: '000000', current_password: 'pw' });
            expect(res).toEqual({ success: false, message: 'Too many wrong codes. Please request a new code.' });
            expect((mockUcodeRepo as any).validateToken).not.toHaveBeenCalled();
          });
        });

        it('a change keeps the device that made it and signs the others out', async () => {
          const store = memoryRedis();
          const phone = await signIn(1);
          const laptop = await signIn(2);
          store.set('refresh_token:user-1', { value: 'legacy' });
          mockUserRepo.validatePassword.mockResolvedValue(true);
          const result: any = await service.changePassword({ user_id: 'user-1', oldPassword: 'old-password', newPassword: 'new-password', sid: laptop.sid });
          expect(result.message).toMatch(/signed out on your other devices/);
          expect(store.has('refresh_token:user-1')).toBe(false);
          mockJwt.sign.mockImplementation((p: any) => (p.typ === 'refresh' ? 'rotated' : 'a'));
          expect((await refreshWith(phone)).success).toBe(false);
          expect((await refreshWith(laptop)).success).toBe(true);
        });

        it('a change from a token older than sessions keeps that old slot only', async () => {
          const store = memoryRedis();
          const phone = await signIn(1);
          store.set('refresh_token:user-1', { value: 'legacy' });
          mockUserRepo.validatePassword.mockResolvedValue(true);
          await service.changePassword({ user_id: 'user-1', oldPassword: 'old-password', newPassword: 'new-password' });
          expect(store.get('refresh_token:user-1')?.value).toBe('legacy');
          expect(store.has(`refresh_token:user-1:${phone.sid}`)).toBe(false);
        });

        it('a wrong current password changes nothing', async () => {
          const store = memoryRedis();
          await signIn(1);
          mockUserRepo.validatePassword.mockResolvedValue(false);
          expect(await service.changePassword({ user_id: 'user-1', oldPassword: 'nope', newPassword: 'new-password', sid: 'x' })).toEqual({ success: false, message: 'Invalid password' });
          expect([...store.keys()].length).toBeGreaterThan(0);
        });
      });

      it('reads the session from either token for sign-out', () => {
        mockJwt.verify.mockReturnValueOnce({ sub: 'user-1', sid: 's1' });
        expect(service.sessionFromTokens({ access: 'a' })).toEqual({ userId: 'user-1', sid: 's1' });
        mockJwt.verify.mockReturnValueOnce({ sub: 'user-1' });
        expect(service.sessionFromTokens({ access: 'old' })).toEqual({ userId: 'user-1' });
      });
    });
  });

  describe('wrong code limit', () => {
    beforeEach(() => {
      const tries = new Map<string, number>();
      mockRedis.incr.mockImplementation(async (k: string) => tries.set(k, (tries.get(k) ?? 0) + 1).get(k));
      mockRedis.del.mockImplementation(async (k: string) => Number(tries.delete(k)));
      mockUserRepo.exist.mockResolvedValue({ id: 'user-1', email: 'jane@test.com' });
      mockUcodeRepo.verifyToken.mockResolvedValue({ success: false, message: 'Invalid token' });
    });

    it('stops checking codes after 5 wrong ones for an email, even the right one', async () => {
      for (let i = 0; i < 5; i++) expect(((await service.verifyToken({ email: 'jane@test.com', token: '000000' })) as any).message).toBe('Invalid token');
      mockUcodeRepo.verifyToken.mockResolvedValue({ success: true });
      const sixth: any = await service.verifyToken({ email: 'Jane@Test.com', token: '482913' });
      expect(sixth).toEqual({ success: false, message: 'Too many wrong codes. Please request a new code.' });
      expect(mockUcodeRepo.verifyToken).toHaveBeenCalledTimes(5);
    });

    it('starts again when a new code is sent', async () => {
      for (let i = 0; i < 6; i++) await service.verifyToken({ email: 'jane@test.com', token: '000000' });
      mockUcodeRepo.createToken.mockResolvedValue('123456');
      await service.forgotPassword('jane@test.com');
      mockUcodeRepo.verifyToken.mockResolvedValue({ success: true });
      expect(((await service.verifyToken({ email: 'jane@test.com', token: '123456' })) as any).success).toBe(true);
    });
  });

  describe('verifyEmail', () => {
    const fresh = { id: 'user-1', email: 'jane@test.com', type: 'CLIENT', status: 1, email_verified_at: null, deleted_at: null, is_two_factor_enabled: false };
    const verify = async (user: object, signIn = true) => {
      memoryRedis();
      mockRedis.incr.mockResolvedValue(1);
      mockUserRepo.exist.mockResolvedValue({ ...fresh, ...user });
      mockUserRepo.getUserDetails.mockResolvedValue({ ...fresh, ...user });
      return (await service.verifyEmail({ email: 'jane@test.com', token: '482913', signIn })) as any;
    };
    beforeEach(() => mockUcodeRepo.validateToken.mockResolvedValue(true));

    it('signs a new account in with its first code', async () => {
      expect(await verify({})).toMatchObject({ success: true, type: 'CLIENT', authorization: { access_token: 'mock-token' } });
    });

    it.each([
      ['already confirmed', { email_verified_at: new Date() }],
      ['suspended', { status: 0 }],
      ['deleted', { deleted_at: new Date() }],
      ['using two-step sign-in', { is_two_factor_enabled: true }],
      ['an admin', { type: 'ADMIN' }],
    ])('never signs in an account that is %s', async (_why, user) => {
      expect(await verify(user)).toEqual({ success: true, message: 'Email verified successfully' });
    });

    it('only signs in when asked to (the app signs in by itself), and never with a wrong code', async () => {
      expect((await verify({}, false)).authorization).toBeUndefined();
      mockUcodeRepo.validateToken.mockResolvedValue(false);
      expect(await verify({})).toEqual({ success: false, message: 'Invalid token' });
    });
  });

  describe('forgotPassword', () => {
    it('should send OTP when user exists', async () => {
      mockUserRepo.exist.mockResolvedValue({ id: 'user-1', name: 'Jane Doe' });
      mockUcodeRepo.createToken.mockResolvedValue('123456');

      const result: any = await service.forgotPassword('jane@test.com');
      expect(result.success).toBe(true);
      expect(mockMail.sendOtpCodeToEmail).toHaveBeenCalledWith({ email: 'jane@test.com', name: 'Jane Doe', otp: '123456' });
      // long enough to check the code, then choose the password on the next page
      expect(mockUcodeRepo.createToken).toHaveBeenCalledWith({ userId: 'user-1', isOtp: true, time: 15 });
    });

    it('gives the same answer for unknown emails, so accounts cannot be discovered', async () => {
      mockUserRepo.exist.mockResolvedValue(null);

      const known: any = await (async () => {
        mockUserRepo.exist.mockResolvedValueOnce({ id: 'user-1', name: 'Jane' });
        mockUcodeRepo.createToken.mockResolvedValueOnce('1');
        return service.forgotPassword('jane@test.com');
      })();
      const unknown: any = await service.forgotPassword('nobody@test.com');

      expect(unknown).toEqual(known);
      expect(mockMail.sendOtpCodeToEmail).toHaveBeenCalledTimes(1);
    });
  });

  describe('refreshToken', () => {
    it('authenticates with the refresh token alone and rotates it', async () => {
      const store = memoryRedis();
      store.set('refresh_token:user-1', { value: 'valid-refresh' });
      mockJwt.verify.mockReturnValueOnce({ sub: 'user-1', typ: 'refresh' });
      mockJwt.sign.mockReturnValueOnce('new-access').mockReturnValueOnce('new-refresh');
      mockUserRepo.getUserDetails.mockResolvedValue(mockUser);

      const result: any = await service.refreshToken('valid-refresh');
      expect(result.success).toBe(true);
      expect(result.authorization.access_token).toBe('new-access');
      expect(result.authorization.refresh_token).toBe('new-refresh');
      // new refresh token is stored (rotation) and marked as a refresh token; the old one is kept 30 s
      expect(store.get('refresh_token:user-1')).toEqual({ value: 'new-refresh', ttl: 604800 });
      expect(store.get('refresh_token_prev:user-1')).toEqual({ value: 'valid-refresh', ttl: 30 });
      expect(mockJwt.sign).toHaveBeenCalledWith(expect.objectContaining({ typ: 'refresh' }), expect.anything());
    });

    describe('two tabs refreshing at once', () => {
      beforeEach(() => {
        mockUserRepo.getUserDetails.mockResolvedValue(mockUser);
        mockJwt.verify.mockReturnValue({ sub: 'user-1', typ: 'refresh' });
      });
      afterEach(() => mockJwt.verify.mockReturnValue({ userId: 'user-1' }));

      it('lets the token just replaced in, with the current refresh token and no second rotation', async () => {
        const store = memoryRedis();
        store.set('refresh_token:user-1', { value: 'r1' });
        mockJwt.sign.mockReturnValueOnce('a2').mockReturnValueOnce('r2');
        const first: any = await service.refreshToken('r1');
        expect(first.authorization).toMatchObject({ access_token: 'a2', refresh_token: 'r2' });

        // the other tab still had r1
        mockJwt.sign.mockReturnValueOnce('a3').mockReturnValueOnce('never-used');
        const second: any = await service.refreshToken('r1');
        expect(second.success).toBe(true);
        expect(second.authorization).toEqual({ type: 'bearer', access_token: 'a3', refresh_token: 'r2' });
        expect(store.get('refresh_token:user-1')?.value).toBe('r2');
        expect(mockRedis.eval).toHaveBeenCalledTimes(1);
      });

      it('handles both arriving before either rotated: one rotates, the other gets its token', async () => {
        const store = memoryRedis();
        store.set('refresh_token:user-1', { value: 'r1' });
        let n = 0;
        mockJwt.sign.mockImplementation(() => `t${++n}`);
        const [a, b]: any[] = await Promise.all([service.refreshToken('r1'), service.refreshToken('r1')]);
        mockJwt.sign.mockImplementation(() => 'mock-token');
        expect(a.success && b.success).toBe(true);
        const current = store.get('refresh_token:user-1')!.value;
        expect(a.authorization.refresh_token).toBe(current);
        expect(b.authorization.refresh_token).toBe(current);
      });

      it('refuses an older token, the replaced one after the grace window, and any after sign-out', async () => {
        const store = memoryRedis();
        store.set('refresh_token:user-1', { value: 'r3' });
        store.set('refresh_token_prev:user-1', { value: 'r2' });
        expect(((await service.refreshToken('r1')) as any).success).toBe(false);
        store.delete('refresh_token_prev:user-1'); // 30 seconds later
        expect(((await service.refreshToken('r2')) as any).success).toBe(false);

        store.set('refresh_token_prev:user-1', { value: 'r2' });
        await service.revokeRefreshToken('user-1');
        expect(store.has('refresh_token:user-1') || store.has('refresh_token_prev:user-1')).toBe(false);
        expect(((await service.refreshToken('r2')) as any).success).toBe(false);
        expect(((await service.refreshToken('r3')) as any).success).toBe(false);
      });
    });

    it('rejects a refresh token that does not match the stored one', async () => {
      mockJwt.verify.mockReturnValueOnce({ sub: 'user-1', typ: 'refresh' });
      mockRedis.get.mockResolvedValue('stored-token');

      const result: any = await service.refreshToken('wrong-token');
      expect(result.success).toBe(false);
      expect(mockJwt.sign).not.toHaveBeenCalled();
    });

    it('rejects an access token presented as a refresh token', async () => {
      mockJwt.verify.mockReturnValueOnce({ sub: 'user-1' });

      const result: any = await service.refreshToken('an-access-token');
      expect(result.success).toBe(false);
      expect(mockRedis.get).not.toHaveBeenCalled();
    });

    it('rejects an expired or forged refresh token', async () => {
      mockJwt.verify.mockImplementationOnce(() => {
        throw new Error('jwt expired');
      });

      const result: any = await service.refreshToken('expired');
      expect(result.success).toBe(false);
    });

    it('refuses to refresh a deleted account', async () => {
      mockJwt.verify.mockReturnValueOnce({ sub: 'user-1', typ: 'refresh' });
      mockRedis.get.mockResolvedValue('valid-refresh');
      mockUserRepo.getUserDetails.mockResolvedValue({ ...mockUser, deleted_at: new Date() });

      const result: any = await service.refreshToken('valid-refresh');
      expect(result.success).toBe(false);
    });
  });

  describe('get2FAStatus', () => {
    it('should return enabled status', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ is_two_factor_enabled: 1 });

      const result: any = await service.get2FAStatus('user-1');
      expect(result.data.enabled).toBe(true);
    });

    it('should return disabled status', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ is_two_factor_enabled: 0 });

      const result: any = await service.get2FAStatus('user-1');
      expect(result.data.enabled).toBe(false);
    });
  });

  describe('validateUser', () => {
    const verified = { ...mockUser, email_verified_at: new Date(), is_two_factor_enabled: 0 };

    it('should return the user without the password for valid credentials', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(verified);
      mockUserRepo.validatePassword.mockResolvedValue(true);

      const result = await service.validateUser('jane@test.com', 'password');
      expect(result.id).toBe('user-1');
      expect(result.password).toBeUndefined();
    });

    it('should reject a wrong password', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(verified);
      mockUserRepo.validatePassword.mockResolvedValue(false);

      await expect(service.validateUser('jane@test.com', 'wrong')).rejects.toThrow(UnauthorizedException);
    });

    it('should reject an unverified email', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ ...verified, email_verified_at: null });
      mockUserRepo.validatePassword.mockResolvedValue(true);

      await expect(service.validateUser('jane@test.com', 'password')).rejects.toThrow(/verify your email/);
    });

    it('should reject a suspended account', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ ...verified, status: 0 });
      mockUserRepo.validatePassword.mockResolvedValue(true);

      await expect(service.validateUser('jane@test.com', 'password')).rejects.toThrow(/suspended/);
    });

    it('should reject an unknown email', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);

      await expect(service.validateUser('nobody@test.com', 'any')).rejects.toThrow(UnauthorizedException);
    });

    it('gives the same answer for an unknown email and a wrong password', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);
      const unknown = await service.validateUser('nobody@test.com', 'any').catch((e) => e.message);
      mockPrisma.user.findFirst.mockResolvedValue(verified);
      mockUserRepo.validatePassword.mockResolvedValue(false);
      const wrong = await service.validateUser('jane@test.com', 'wrong').catch((e) => e.message);
      expect(unknown).toBe('Email or password is incorrect');
      expect(wrong).toBe(unknown);
    });
  });
  describe('push token', () => {
    beforeEach(() => ((mockPrisma.user as any).updateMany = jest.fn().mockResolvedValue({ count: 1 })));

    it('signing out forgets the phone only if it is still the one on file', async () => {
      await service.forgetPushToken('user-1', 'ExponentPushToken[a]');
      expect((mockPrisma.user as any).updateMany).toHaveBeenCalledWith({ where: { id: 'user-1', push_token: 'ExponentPushToken[a]' }, data: { push_token: null } });
    });

    it('a phone belongs to the account that signed in on it last', async () => {
      await service.savePushToken('user-2', 'ExponentPushToken[a]');
      expect((mockPrisma.user as any).updateMany).toHaveBeenCalledWith({ where: { push_token: 'ExponentPushToken[a]', id: { not: 'user-2' } }, data: { push_token: null } });
      expect(mockPrisma.user.update).toHaveBeenCalledWith({ where: { id: 'user-2' }, data: { push_token: 'ExponentPushToken[a]' } });
    });
  });

  describe('notification settings', () => {
    it('reads every switch as on until the user changes it', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ notification_prefs: null });
      const res = await service.notificationPrefs('user-1');
      expect(res.data).toEqual({ booking_updates: true, messages: true, payments: true, reminders: true, review_requests: true, email: true });
    });

    it('changes only the switches sent and saves the full set', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ notification_prefs: { messages: false } });
      const res = await service.updateNotificationPrefs('user-1', { review_requests: false });
      const saved = { booking_updates: true, messages: false, payments: true, reminders: true, review_requests: false, email: true };
      expect(res.data).toEqual(saved);
      expect(mockPrisma.user.update).toHaveBeenCalledWith({ where: { id: 'user-1' }, data: { notification_prefs: saved } });
    });
  });
});

describe('AuthService ending sign-ins: sockets and pushes', () => {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const redis: any = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (...ks: string[]) => ks.filter((k) => store.delete(k)).length),
    smembers: jest.fn(async (k: string) => [...(sets.get(k) ?? [])]),
    srem: jest.fn(async (k: string, ...vs: string[]) => void vs.forEach((v) => sets.get(k)?.delete(v))),
  };
  const prisma: any = { user: { update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
  const sockets: any = { disconnectSessions: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService({} as any, prisma, {} as any, {} as any, {} as any, redis, {} as any, undefined, sockets);
  const ended = () => sockets.disconnectSessions.mock.calls.at(-1)[1] as (sid?: string) => boolean;

  beforeEach(() => {
    store.clear();
    sets.clear();
    sets.set('refresh_sessions:u1', new Set(['phone', 'laptop']));
    jest.clearAllMocks();
  });

  it('a password change closes the other devices’ sockets and stops pushes to a phone signed in elsewhere', async () => {
    await service.savePushToken('u1', 'ExponentPushToken[x]', 'phone');
    await service.revokeAllSessions('u1', { sid: 'laptop' });
    expect(ended()('phone')).toBe(true);
    expect(ended()('laptop')).toBe(false);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: 'u1', push_token: { not: null } }, data: { push_token: null } });
  });

  it('keeps pushes going to the device that made the change', async () => {
    await service.savePushToken('u1', 'ExponentPushToken[x]', 'laptop');
    prisma.user.updateMany.mockClear();
    await service.revokeAllSessions('u1', { sid: 'laptop' });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('signing out one device closes only its sockets, and its pushes only if it is the phone on file', async () => {
    await service.savePushToken('u1', 'ExponentPushToken[x]', 'phone');
    prisma.user.updateMany.mockClear();
    store.set('refresh_token:u1:laptop', 'r');
    await service.revokeRefreshToken('u1', 'laptop');
    expect(ended()('laptop')).toBe(true);
    expect(ended()('phone')).toBe(false);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    store.set('refresh_token:u1:phone', 'r');
    await service.revokeRefreshToken('u1', 'phone');
    expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
  });

  it('a password reset ends every device, pushes included', async () => {
    await service.revokeAllSessions('u1');
    expect(ended()('anything')).toBe(true);
    expect(ended()(undefined)).toBe(true);
    expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
  });
});

import { hashBackupCode, looksLikeBackupCode, makeBackupCodes, normalizeBackupCode } from './backup-codes';
import { UserRepository } from '../../common/repository/user/user.repository';

describe('backup codes', () => {
  it('makes ten different codes shaped xxxxx-xxxxx, without look-alike characters', () => {
    const { codes, hashes } = makeBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
    expect(hashes).toEqual(codes.map(hashBackupCode));
    expect(hashes[0]).not.toContain(codes[0].replace('-', ''));
  });

  it('accepts the code however it is typed', () => {
    expect(normalizeBackupCode(' K7M2Q-X9P4T ')).toBe('k7m2qx9p4t');
    expect(hashBackupCode('K7M2Q X9P4T')).toBe(hashBackupCode('k7m2q-x9p4t'));
  });

  it('tells a backup code from an authenticator code', () => {
    expect(looksLikeBackupCode('k7m2q-x9p4t')).toBe(true);
    expect(looksLikeBackupCode('K7M2QX9P4T')).toBe(true);
    expect(looksLikeBackupCode('123456')).toBe(false);
    expect(looksLikeBackupCode('k7m2q')).toBe(false);
  });
});

describe('checking a sign-in code', () => {
  const prisma: any = { $executeRaw: jest.fn(), user: { update: jest.fn() } };
  const repo = new UserRepository(prisma);
  beforeEach(() => jest.clearAllMocks());

  it('checks a 6-digit code with the authenticator app', async () => {
    const totp = jest.spyOn(repo, 'verify2FA').mockResolvedValue(true);
    expect(await repo.verifyLoginCode('u1', ' 123456 ')).toBe(true);
    expect(totp).toHaveBeenCalledWith('u1', '123456');
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('uses up a backup code (works once)', async () => {
    const totp = jest.spyOn(repo, 'verify2FA');
    prisma.$executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    expect(await repo.verifyLoginCode('u1', 'K7M2Q-X9P4T')).toBe(true);
    expect(await repo.verifyLoginCode('u1', 'k7m2q-x9p4t')).toBe(false);
    expect(totp).not.toHaveBeenCalled();
    const [, hash, user] = prisma.$executeRaw.mock.calls[0];
    expect(hash).toBe(hashBackupCode('k7m2qx9p4t'));
    expect(user).toBe('u1');
  });

  it('refuses an empty code', async () => {
    expect(await repo.verifyLoginCode('u1', '  ')).toBe(false);
  });

  it('keeps only hashes when making new codes', async () => {
    const codes = await repo.newBackupCodes('u1');
    const saved = prisma.user.update.mock.calls[0][0].data.two_factor_backup_codes;
    expect(saved).toEqual(codes.map(hashBackupCode));
  });
});

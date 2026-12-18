import { AuthService } from './auth.service';

describe('turning two-step login off', () => {
  const repo = { getUserDetails: jest.fn(), verifyLoginCode: jest.fn(), disable2FA: jest.fn() };
  const service = new AuthService({} as any, {} as any, {} as any, repo as any, {} as any, {} as any, {} as any);
  beforeEach(() => {
    jest.clearAllMocks();
    repo.getUserDetails.mockResolvedValue({ id: 'u1' });
  });

  it('needs a current code', async () => {
    const res = await service.disable2FA('u1');
    expect(res.success).toBe(false);
    expect(repo.disable2FA).not.toHaveBeenCalled();
  });

  it('refuses a wrong code', async () => {
    repo.verifyLoginCode.mockResolvedValue(false);
    const res = await service.disable2FA('u1', '123456');
    expect(res.success).toBe(false);
    expect(repo.disable2FA).not.toHaveBeenCalled();
  });

  it('turns it off with a right code', async () => {
    repo.verifyLoginCode.mockResolvedValue(true);
    const res = await service.disable2FA('u1', ' 654321 ');
    expect(repo.verifyLoginCode).toHaveBeenCalledWith('u1', '654321');
    expect(repo.disable2FA).toHaveBeenCalledWith('u1');
    expect(res.success).toBe(true);
  });
});

describe('turning two-step login on', () => {
  const repo = { getUserDetails: jest.fn(), verify2FA: jest.fn(), enable2FA: jest.fn(), newBackupCodes: jest.fn() };
  const service = new AuthService({} as any, {} as any, {} as any, repo as any, {} as any, {} as any, {} as any);
  beforeEach(() => {
    jest.clearAllMocks();
    repo.getUserDetails.mockResolvedValue({ id: 'u1' });
  });

  it('needs a code from the authenticator app', async () => {
    const res = await service.enable2FA('u1');
    expect(res).toEqual({
      success: false,
      message: 'Enter the code from your authenticator app to turn on two-step login.',
    });
    expect(repo.enable2FA).not.toHaveBeenCalled();
  });

  it('refuses a wrong code', async () => {
    repo.verify2FA.mockResolvedValue(false);
    const res = await service.enable2FA('u1', '123456');
    expect(res.success).toBe(false);
    expect(repo.enable2FA).not.toHaveBeenCalled();
  });

  it('turns it on with a right code', async () => {
    repo.verify2FA.mockResolvedValue(true);
    const res = await service.enable2FA('u1', ' 654321 ');
    expect(repo.verify2FA).toHaveBeenCalledWith('u1', '654321');
    expect(repo.enable2FA).toHaveBeenCalledWith('u1');
    expect(res.success).toBe(true);
  });

  it('hands back backup codes to show once', async () => {
    repo.verify2FA.mockResolvedValue(true);
    repo.newBackupCodes.mockResolvedValue(['aaaaa-bbbbb']);
    const res: any = await service.enable2FA('u1', '654321');
    expect(res.data.backup_codes).toEqual(['aaaaa-bbbbb']);
  });
});

describe('new backup codes', () => {
  const prisma = { user: { findUnique: jest.fn() } };
  const repo = { verify2FA: jest.fn(), newBackupCodes: jest.fn() };
  const service = new AuthService({} as any, prisma as any, {} as any, repo as any, {} as any, {} as any, {} as any);
  beforeEach(() => jest.clearAllMocks());

  it('needs two-step login on', async () => {
    prisma.user.findUnique.mockResolvedValue({ is_two_factor_enabled: 0 });
    const res = await service.regenerateBackupCodes('u1', '123456');
    expect(res.success).toBe(false);
    expect(repo.newBackupCodes).not.toHaveBeenCalled();
  });

  it('needs a right code from the app (a backup code is not enough)', async () => {
    prisma.user.findUnique.mockResolvedValue({ is_two_factor_enabled: 1 });
    repo.verify2FA.mockResolvedValue(false);
    expect((await service.regenerateBackupCodes('u1', 'aaaaa-bbbbb')).success).toBe(false);
    expect((await service.regenerateBackupCodes('u1')).success).toBe(false);
    expect(repo.newBackupCodes).not.toHaveBeenCalled();
  });

  it('makes new ones with a right code', async () => {
    prisma.user.findUnique.mockResolvedValue({ is_two_factor_enabled: 1 });
    repo.verify2FA.mockResolvedValue(true);
    repo.newBackupCodes.mockResolvedValue(['ccccc-ddddd']);
    const res: any = await service.regenerateBackupCodes('u1', '654321');
    expect(res).toEqual({ success: true, data: { backup_codes: ['ccccc-ddddd'] } });
  });
});

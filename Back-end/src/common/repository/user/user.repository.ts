import { Injectable } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { UserType } from 'prisma/generated/client';
import * as QRCode from 'qrcode';
import * as speakeasy from 'speakeasy';
import appConfig from '../../../config/app.config';
import { PrismaService } from '../../../prisma/prisma.service';
import { ArrayHelper } from '../../helper/array.helper';
import { TanvirStorage } from 'src/common/lib/Disk/TanvirStorage';
import { PHOTOS, safeStoredName } from 'src/common/helper/upload-files';
import { normalizeEmail } from 'src/common/helper/email';
import { hashBackupCode, looksLikeBackupCode, makeBackupCodes } from 'src/modules/auth/backup-codes';

@Injectable()
export class UserRepository {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * get user by email
   * @param email
   * @returns
   */
  async getUserByEmail(email: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        email: email,
      },
    });
    return user;
  }

  // email varification
  async verifyEmail({ email }) {
    const user = await this.prisma.user.findFirst({
      where: {
        email: email,
      },
    });
    return user;
  }

  /**
   * get user details
   * @returns
   */
  async getUserDetails(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId,
      },
      include: {
        role_users: {
          include: {
            role: {
              include: {
                permission_roles: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    return user;
  }

  /**
   * Check existance
   * @returns
   */
  async exist({ field, value }) {
    const model = await this.prisma.user.findFirst({
      where: {
        [field]: value,
      },
    });
    return model;
  }

  /**
   * Create su admin user
   * @param param0
   * @returns
   */
  async createSuAdminUser({ username, email, password }) {
    try {
      password = await bcrypt.hash(password, appConfig().security.salt);

      const user = await this.prisma.user.create({
        data: {
          username: username,
          email: email,
          password: password,
          type: UserType.ADMIN,
          roles: [UserType.ADMIN],
        },
      });
      return user;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Invite user under tenant
   * @param param0
   * @returns
   */
  async inviteUser({
    name,
    username,
    email,
    role_id,
  }: {
    name: string;
    username: string;
    email: string;
    role_id: string;
  }) {
    try {
      const user = await this.prisma.user.create({
        data: {
          name: name,
          username: username,
          email: email,
        },
      });
      if (user) {
        // attach role
        await this.attachRole({
          user_id: user.id,
          role_id: role_id,
        });
        return user;
      } else {
        return false;
      }
    } catch (error) {
      throw error;
    }
  }

  /**
   * Attach a role to a user
   * @param param0
   * @returns
   */
  async attachRole({ user_id, role_id }: { user_id: string; role_id: string }) {
    const role = await this.prisma.roleUser.create({
      data: {
        user_id: user_id,
        role_id: role_id,
      },
    });
    return role;
  }

  /**
   * update user role
   * @param param0
   * @returns
   */
  async syncRole({ user_id, role_id }: { user_id: string; role_id: string }) {
    const role = await this.prisma.roleUser.updateMany({
      where: {
        AND: [
          {
            user_id: user_id,
          },
        ],
      },
      data: {
        role_id: role_id,
      },
    });
    return role;
  }

  /**
   * create user under a tenant
   * @param param0
   * @returns
   */
  async createUser({
    first_name,
    last_name,
    name,
    address,
    phone,
    business_name,
    email,
    password,
    image,
    type,
    role_id,
    accepted_terms,
  }: {
    first_name?: string;
    last_name?: string;
    name?: string;
    address?: string;
    phone?: string;
    business_name?: string;
    email: string;
    password: string;
    image?: Express.Multer.File;
    type?: string;
    role_id?: string;
    accepted_terms?: boolean;
  }) {
    try {
      // -------------------------
      // Step 1: Prepare basic user data
      // -------------------------
      const data: any = {};

      if (first_name) data.first_name = first_name;
      if (last_name) data.last_name = last_name;
      if (name) data.name = name;
      if (address) data.location = address;
      if (phone) data.phone_number = phone;
      if (accepted_terms) data.terms_accepted_at = new Date();

      // -------------------------
      // Step 2: Upload avatar if provided
      // -------------------------
      if (image) {
        const fileName = safeStoredName(image.buffer, PHOTOS);
        await TanvirStorage.put(
          appConfig().storageUrl.avatar + '/' + fileName,
          image.buffer,
        );
        data.avatar = fileName;
      }

      // -------------------------
      // Step 3: Check email uniqueness
      // -------------------------
      if (email) {
        email = normalizeEmail(email);
        const userEmailExist = await this.exist({
          field: 'email',
          value: String(email),
        });
        if (userEmailExist) {
          return { success: false, message: 'Email already exists' };
        }
        data.email = email;
      }

      // -------------------------
      // Step 4: Hash password
      // -------------------------
      if (password) {
        data.password = await bcrypt.hash(password, appConfig().security.salt);
      }

      // -------------------------
      // Step 5: Validate user type
      // -------------------------
      if (type && ArrayHelper.inArray(type, Object.values(UserType))) {
        data.type = type as UserType;
      } else if (type) {
        return { success: false, message: 'Invalid user type' };
      }

      // -------------------------
      // Step 6: Prepare VendorProfile if user is VENDOR
      // -------------------------
      const createData: any = { ...data };
      // the account starts out holding the role it signed up with
      createData.roles = [data.type ?? UserType.CUSTOMER];
      if (data.type === UserType.VENDOR) {
        const vendorprofile: any = {};
        if (business_name) vendorprofile.business_name = business_name;

        createData.vendorProfile = {
          create: {
            ...vendorprofile,
            license_status: 'PENDING', // default
          },
        };
      }

      // -------------------------
      // Step 7: Create user with Prisma
      // -------------------------
      const user = await this.prisma.user.create({
        data: createData,
        include: {
          vendorProfile: true,
        },
      });

      // -------------------------
      // Step 8: Attach role if provided
      // -------------------------
      if (user && role_id) {
        await this.attachRole({ user_id: user.id, role_id });
      }

      // -------------------------
      // Step 9: Return response
      // -------------------------
      return {
        success: true,
        message: 'User created successfully',
        data: user,
      };
    } catch (error) {
      return { success: false, message: error.message };
    }
  }
  /**
   * create user under a tenant
   * @param param0
   * @returns
   */
  async updateUser(
    user_id: string,
    {
      name,
      email,
      password,
      role_id = null,
      type,
    }: {
      name?: string;
      email?: string;
      password?: string;
      role_id?: string;
      type?: string;
    },
  ) {
    try {
      const data = {};
      if (name) {
        data['name'] = name;
      }
      if (email) {
        email = normalizeEmail(email);
        // Check if email already exist
        const userEmailExist = await this.exist({
          field: 'email',
          value: String(email),
        });

        if (userEmailExist) {
          return {
            success: false,
            message: 'Email already exist',
          };
        }
        data['email'] = email;
      }
      if (password) {
        data['password'] = await bcrypt.hash(
          password,
          appConfig().security.salt,
        );
      }

      if (type && ArrayHelper.inArray(type, Object.values(UserType))) {
        data['type'] = type as UserType;
      } else if (type) {
        return {
          success: false,
          message: 'Invalid user type',
        };
      }

      const existUser = await this.prisma.user.findFirst({
        where: {
          id: user_id,
        },
      });

      if (!existUser) {
        return {
          success: false,
          message: 'User not found',
        };
      }

      const user = await this.prisma.user.update({
        where: {
          id: user_id,
        },
        data: {
          ...data,
        },
      });

      if (user) {
        if (role_id) {
          // attach role
          await this.attachRole({
            user_id: user.id,
            role_id: role_id,
          });
        }

        return {
          success: true,
          message: 'User updated successfully',
          data: user,
        };
      } else {
        return {
          success: false,
          message: 'User update failed',
        };
      }
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  /**
   * delete user
   * @param param0
   * @returns
   */
  /** Removes personal data but keeps the row so bookings, contracts and audit logs stay intact. */
  async anonymizeUser(user_id: string) {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user_id },
        data: {
          name: 'Deleted user',
          first_name: null,
          last_name: null,
          email: `deleted-${user_id}@deleted.invalid`,
          password: null,
          avatar: null,
          location: null,
          phone_number: null,
          birthday: null,
          about_me: null,
          address: null,
          bio: null,
          domain: null,
          username: null,
          country: null,
          state: null,
          city: null,
          zip_code: null,
          gender: null,
          date_of_birth: null,
          availability: null,
          push_token: null,
          two_factor_secret: null,
          is_two_factor_enabled: 0,
          status: 0,
          deleted_at: now,
          anonymized_at: now,
        },
      }),
      this.prisma.vendorProfile.updateMany({
        where: { user_id },
        data: { about_me: null, address: null, license_photo: [], saved_signature_key: null, deleted_at: now },
      }),
      this.prisma.vendorListing.updateMany({
        where: { vendor_id: user_id, deleted_at: null },
        data: { deleted_at: now, status: 'PAUSED' },
      }),
      this.prisma.vendorContract.updateMany({
        where: { vendor_id: user_id, status: 'ACTIVE' },
        data: { status: 'ARCHIVED' },
      }),
      this.prisma.account.deleteMany({ where: { user_id } }),
      this.prisma.ucode.deleteMany({ where: { user_id } }),
      this.prisma.userPaymentMethod.deleteMany({ where: { user_id } }),
      this.prisma.savedListing.deleteMany({ where: { user_id } }),
      this.prisma.eventRequest.updateMany({ where: { customer_id: user_id, status: 'OPEN' }, data: { status: 'CLOSED' } }),
    ]);
  }

  /**
   * Why this user's account can't be deleted yet, or null: bookings (as customer or vendor) whose
   * money isn't settled, money left in (or owed to) the Vendly balance, or a withdrawal still being
   * checked. Deleting now would leave the other party, a refund or a payout hanging.
   */
  async deletionBlocker(user_id: string): Promise<string | null> {
    const mine = { OR: [{ customer_id: user_id }, { vendor_id: user_id }], deleted_at: null };
    const [active, unreleased, disputes, user, withdrawals] = await Promise.all([
      this.prisma.booking.count({ where: { ...mine, status: { in: ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] } } }),
      // done but the vendor isn't paid yet: money was taken, or a payment is still due
      this.prisma.booking.count({
        where: {
          ...mine,
          status: 'COMPLETED',
          released_at: null,
          AND: [{ OR: [{ paid_at: { not: null } }, { installments: { some: { kind: 'charge', status: { in: ['SCHEDULED', 'FAILED', 'PROCESSING'] } } } }] }],
        },
      }),
      this.prisma.booking.count({ where: { ...mine, dispute_opened_at: { not: null }, dispute_resolved_at: null } }),
      this.prisma.user.findUnique({ where: { id: user_id }, select: { balance: true } }),
      // a withdrawal Stripe hasn't confirmed yet: its money may still come back to the balance
      this.prisma.paymentTransaction.count({ where: { user_id, type: 'withdraw', status: { in: ['pending', 'needs_review'] } } }),
    ]);
    const balance = Math.round(Number(user?.balance ?? 0) * 100) / 100;
    if (!active && !unreleased && !disputes && !balance && !withdrawals) return null;
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const todo: string[] = [];
    if (active) todo.push(`${plural(active, 'booking is', 'bookings are')} still open: finish or cancel ${active === 1 ? 'it' : 'them'} first`);
    if (unreleased) todo.push(`${plural(unreleased, 'completed booking hasn’t', 'completed bookings haven’t')} been settled yet: the vendor is paid a few days after completion, once any payment due is made`);
    if (disputes) todo.push(`${plural(disputes, 'booking has', 'bookings have')} an open dispute: Vendly will resolve ${disputes === 1 ? 'it' : 'them'} first`);
    if (balance > 0) todo.push(`You have $${balance.toFixed(2)} in your Vendly balance: withdraw it first, or contact support if you can’t`);
    if (balance < 0) todo.push(`You owe Vendly $${(-balance).toFixed(2)} from an earlier refund: contact support to settle it`);
    if (withdrawals) todo.push(`${plural(withdrawals, 'withdrawal is', 'withdrawals are')} still being processed: wait for ${withdrawals === 1 ? 'it' : 'them'} to finish, or contact support`);
    return `You can’t delete your account yet. ${todo.join('. ')}. Then try again.`;
  }

  async deleteUser(user_id: string) {
    try {
      // check if user exist
      const existUser = await this.prisma.user.findFirst({
        where: {
          id: user_id,
        },
      });
      if (!existUser) {
        return {
          success: false,
          message: 'User not found',
        };
      }
      const blocker = await this.deletionBlocker(user_id);
      if (blocker) return { success: false, message: blocker };

      // Signed contracts are legal records kept for 7 years, and bookings belong to the
      // other party too, so users with either are anonymised instead of deleted.
      const [bookings, contracts, signatures] = await Promise.all([
        this.prisma.booking.count({ where: { OR: [{ customer_id: user_id }, { vendor_id: user_id }] } }),
        this.prisma.vendorContract.count({ where: { vendor_id: user_id } }),
        this.prisma.contractSignature.count({ where: { user_id } }),
      ]);
      if (bookings || contracts || signatures) {
        await this.anonymizeUser(user_id);
        return {
          success: true,
          message: 'Account deleted. Signed contracts are kept for 7 years for legal records.',
          anonymized: true,
        };
      }

      await this.prisma.user.delete({
        where: {
          id: user_id,
        },
      });
      return {
        success: true,
        message: 'User deleted successfully',
      };
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  // change password
  async changePassword({
    email,
    password,
  }: {
    email: string;
    password: string;
  }) {
    try {
      password = await bcrypt.hash(password, appConfig().security.salt);
      const user = await this.prisma.user.update({
        where: {
          email: email,
        },
        data: {
          password: password,
        },
      });
      return user;
    } catch (error) {
      throw error;
    }
  }

  // change email
  async changeEmail({
    user_id,
    new_email,
  }: {
    user_id: string;
    new_email: string;
  }) {
    try {
      const user = await this.prisma.user.update({
        where: {
          id: user_id,
        },
        data: {
          email: new_email,
        },
      });
      return user;
    } catch (error) {
      throw error;
    }
  }

  // validate password
  async validatePassword({
    email,
    password,
  }: {
    email: string;
    password: string;
  }) {
    const user = await this.prisma.user.findFirst({
      where: {
        email: email,
      },
    });
    if (user) {
      const isValid = await bcrypt.compare(password, user.password);
      return isValid;
    } else {
      return false;
    }
  }

  // convert user type to admin/vendor
  async convertTo(user_id: string, type: string = 'vendor') {
    try {
      const userDetails = await this.getUserDetails(user_id);
      if (!userDetails) {
        return {
          success: false,
          message: 'User not found',
        };
      }
      if (userDetails.type == UserType.EDITOR) {
        return {
          success: false,
          message: 'User is already an editor',
        };
      }
      await this.prisma.user.update({
        where: { id: user_id },
        data: { type: type as UserType },
      });

      return {
        success: true,
        message: 'Converted to ' + type + ' successfully',
      };
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  // generate two factor secret
  async generate2FASecret(user_id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: user_id },
    });

    if (!user) {
      return {
        success: false,
        message: 'User not found',
      };
    }

    // a new secret would replace the one in use: someone holding only a session could take over (or
    // lock the owner out of) two-step login. Turning it off needs a current code first.
    if (user.is_two_factor_enabled) {
      return {
        success: false,
        message: 'Two-step login is already on. Turn it off with a code from your authenticator app before setting it up again.',
      };
    }

    const secret = speakeasy.generateSecret();
    await this.prisma.user.update({
      where: { id: user_id },
      data: { two_factor_secret: secret.base32 },
    });

    const otpAuthUrl = secret.otpauth_url;

    const qrCode = await QRCode.toDataURL(otpAuthUrl);

    return {
      success: true,
      message: '2FA secret generated successfully',
      data: {
        secret: secret.base32,
        qrCode: qrCode,
      },
    };
  }

  // verify two factor
  async verify2FA(user_id: string, token: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: user_id } });

    if (!user || !user.two_factor_secret) return false;

    const isValid = speakeasy.totp.verify({
      secret: user.two_factor_secret,
      encoding: 'base32',
      token,
    });

    return isValid;
  }

  // enable two factor
  /**
   * A code for two-step login: the 6-digit code from the authenticator app, or one of the person's
   * backup codes, which is used up (removed in the same statement, so it can't be used twice).
   */
  async verifyLoginCode(user_id: string, token: string): Promise<boolean> {
    const code = (token ?? '').trim();
    if (!code) return false;
    if (!looksLikeBackupCode(code)) return this.verify2FA(user_id, code);
    const hash = hashBackupCode(code);
    const used = await this.prisma.$executeRaw`
      UPDATE "users" SET "two_factor_backup_codes" = array_remove("two_factor_backup_codes", ${hash})
      WHERE "id" = ${user_id} AND ${hash} = ANY("two_factor_backup_codes")`;
    return used === 1;
  }

  /** New backup codes, replacing any earlier ones; the plain codes are returned to show once. */
  async newBackupCodes(user_id: string) {
    const { codes, hashes } = makeBackupCodes();
    await this.prisma.user.update({ where: { id: user_id }, data: { two_factor_backup_codes: hashes } });
    return codes;
  }

  async enable2FA(user_id: string) {
    const user = await this.prisma.user.update({
      where: { id: user_id },
      data: { is_two_factor_enabled: 1 },
    });
    return user;
  }

  // disable two factor
  async disable2FA(user_id: string) {
    const user = await this.prisma.user.update({
      where: { id: user_id },
      data: { is_two_factor_enabled: 0, two_factor_secret: null, two_factor_backup_codes: [] },
    });
    return user;
  }
}

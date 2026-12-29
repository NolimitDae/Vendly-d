import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileFieldsInterceptor, FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { UserType } from 'prisma/generated/enums';
import { LocalAuthGuard } from 'src/modules/auth/guards/local-auth.guard';
import { AuthService } from './auth.service';
import { SwitchRoleDto } from './dto/switch-role.dto';
import { UpdateNotificationPrefsDto } from './dto/notification-prefs.dto';

// Admin and internal accounts are never self-service: an open ADMIN type would hand anyone the dashboard.
const SELF_SIGNUP_TYPES: string[] = [UserType.CLIENT, UserType.CUSTOMER, UserType.VENDOR, UserType.EVENT_PLANNER];
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ChangeEmailBodyDto, ChangePasswordBodyDto, DeleteAccountBodyDto, EmailBodyDto, EmailTokenBodyDto, LogoutBodyDto, PushTokenBodyDto, RefreshBodyDto, RequestEmailChangeBodyDto, ResetPasswordBodyDto, TokenBodyDto } from './dto/auth-bodies.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import {
  CSRF_MESSAGE,
  REFRESH_COOKIE,
  clearAuthCookies,
  csrfBlocked,
  hasAuthCookies,
  isWebClient,
  readCookie,
  resolveAuthToken,
  webSession,
} from './auth-cookies';

const ALLOWED_IMAGE_MIMETYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const ALLOWED_DOC_MIMETYPES = [...ALLOWED_IMAGE_MIMETYPES, 'application/pdf'];

function imageFileFilter(_req: any, file: Express.Multer.File, cb: Function) {
  if (ALLOWED_IMAGE_MIMETYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new HttpException('Only JPEG, PNG, WebP, and GIF images are allowed', HttpStatus.BAD_REQUEST), false);
  }
}

function docFileFilter(_req: any, file: Express.Multer.File, cb: Function) {
  if (ALLOWED_DOC_MIMETYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new HttpException('Only images and PDF files are allowed for documents', HttpStatus.BAD_REQUEST), false);
  }
}

@ApiBearerAuth('admin-token')
@ApiBearerAuth('customer-token')
@ApiBearerAuth('vendor-token')
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  // *get user details
  @ApiOperation({
    summary: 'Get current user',
    description:
      "Returns the authenticated user's profile information. Requires a valid Bearer token.",
  })
  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@Req() req: Request) {
    try {
      const user_id = req.user.userId;

      const response = await this.authService.me(user_id);

      return response;
    } catch (error) {
      return {
        success: false,
        message: 'Failed to fetch user details',
      };
    }
  }

  // *register user
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('register')
  @ApiOperation({
    summary: 'Register a new user',
    description: 'Creates a new user account. Sends an OTP code.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'User registration payload with optional profile image',
    type: CreateUserDto,
  })
  @UseInterceptors(
    FileInterceptor('image', {
      storage: memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024 },
      fileFilter: imageFileFilter,
    }),
  )
  async create(
    @Body() data: CreateUserDto,
    @UploadedFile() image: Express.Multer.File,
  ) {
    try {
      const first_name = data.first_name;
      const last_name = data.last_name;
      const email = data.email;
      const name = `${first_name} ${last_name}`;
      const address = data.address;
      const phone = data.phone;
      const business_name = data.business_name;
      const password = data.password;
      const type = data.type;

      if (!first_name) {
        throw new HttpException(
          'First name not provided',
          HttpStatus.UNAUTHORIZED,
        );
      }

      if (!last_name) {
        throw new HttpException(
          'Last name not provided',
          HttpStatus.UNAUTHORIZED,
        );
      }

      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }

      if (!password) {
        throw new HttpException(
          'Password not provided',
          HttpStatus.UNAUTHORIZED,
        );
      }

      if (type && !SELF_SIGNUP_TYPES.includes(type)) {
        throw new HttpException('Invalid account type', HttpStatus.BAD_REQUEST);
      }

      const response = await this.authService.register({
        first_name: first_name,
        last_name: last_name,
        name: name,
        address: address,
        phone: phone,
        business_name: business_name,
        email: email,
        password: password,
        type: type,
        image: image,
        accepted_terms: data.accepted_terms,
      });

      return response;
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }


  // *login user
  @ApiOperation({
    summary: 'Login user',
    description: 'Authenticates a user with email and password.',
  })
  @ApiBody({
    description: 'User login credentials',
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'john@example.com',
          description: 'Registered email address',
        },
        password: {
          type: 'string',
          format: 'password',
          example: 'P@ssw0rd123',
          description: 'Account password',
        },
      },
    },
  })
  @Throttle({ short: { limit: 10, ttl: 60000 } })
  @UseGuards(LocalAuthGuard)
  @Post('login')
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const user_id = req.user.id;
      const user_email = req.user.email;

      const response = await this.authService.login({
        userId: user_id,
        email: user_email,
      });

      // the website (X-Requested-With: vendly-web) gets HttpOnly cookies instead of tokens in the
      // body; the app gets the tokens as before
      return webSession(req, res, response);
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  // *add documentation  
  @UseGuards(JwtAuthGuard)
  @Post('add-license')
  @UseInterceptors(
    FilesInterceptor('license', 2, {
      storage: memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024 },
      fileFilter: docFileFilter,
    }),
  )
  async addLicense(
    @Req() req: Request,
    @UploadedFiles() license: Express.Multer.File[],
  ) {
      const user_id = req.user.userId;
      return await this.authService.addLicense(user_id, license);
  }  

  

  // *update user
  @ApiOperation({
    summary: 'Update user profile',
    description:
      "Updates the authenticated user's profile. Supports optional profile image upload (max 5MB). Only provided fields will be updated.",
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'User profile update payload with optional image',
    type: UpdateUserDto,
  })
  @UseGuards(JwtAuthGuard)
  @Patch('update')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image', maxCount: 1 },
        { name: 'banner', maxCount: 1 },
        { name: 'logo', maxCount: 1 },
      ],
      {
        storage: memoryStorage(),
        limits: { fileSize: 5 * 1024 * 1024 },
        fileFilter: imageFileFilter,
      },
    ),
  )
  async updateUser(
    @Req() req: Request,
    @Body() data: UpdateUserDto,
    @UploadedFiles() files: { image?: Express.Multer.File[]; banner?: Express.Multer.File[]; logo?: Express.Multer.File[] } = {},
  ) {
    try {
      const user_id = req.user.userId;
      const response = await this.authService.updateUser(user_id, data, files.image?.[0], {
        banner: files.banner?.[0],
        logo: files.logo?.[0],
      });
      return response;
    } catch (error) {
      return {
        success: false,
        message: 'Failed to update user',
      };
    }
  }

  // *forgot password
  @ApiOperation({
    summary: 'Forgot password',
    description:
      'Sends a password reset OTP to the provided email address if it is registered.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'john@example.com',
          description: 'Registered email address',
        },
      },
    },
  })
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  @Post('forgot-password')
  async forgotPassword(@Body() data: EmailBodyDto) {
    try {
      const email = data.email;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      return await this.authService.forgotPassword(email);
    } catch (error) {
      return {
        success: false,
        message: 'Something went wrong',
      };
    }
  }

  // *verify email
  @ApiOperation({
    summary: 'Verify email',
    description:
      "Verifies a user's email using the OTP code sent during registration.",
  })
  @ApiBody({
    type: VerifyEmailDto,
    description: 'Email and OTP token for verification',
  })
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('verify-email')
  async verifyEmail(@Body() data: VerifyEmailDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const email = data.email;
      const token = data.token;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      if (!token) {
        throw new HttpException('Token not provided', HttpStatus.UNAUTHORIZED);
      }
      // a new account on the website is signed in with this (HttpOnly cookies); the app signs in by itself
      const response = await this.authService.verifyEmail({ email, token, signIn: isWebClient(req) });
      return webSession(req, res, response);
    } catch (error) {
      return {
        success: false,
        message: 'Failed to verify email',
      };
    }
  }

  // *resend verification email to verify the email
  @ApiOperation({
    summary: 'Resend verification email',
    description:
      'Resends the email verification OTP to the provided email address.',
  })
  @ApiBody({
    description: 'Email address to resend verification OTP',
    schema: {
      type: 'object',
      required: ['email'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'john@example.com',
          description: 'Email to resend OTP to',
        },
      },
    },
  })
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  @Post('resend-verification-email')
  async resendVerificationEmail(@Body() data: EmailBodyDto) {
    try {
      const email = data.email;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      return await this.authService.resendVerificationEmail(email);
    } catch (error) {
      return {
        success: false,
        message: 'Failed to resend verification email',
      };
    }
  }

  // *reset password if user forget the password
  @ApiOperation({
    summary: 'Reset password',
    description:
      "Resets the user's password using the OTP token received via email.",
  })
  @ApiBody({
    description: 'Email, OTP token, and new password',
    schema: {
      type: 'object',
      required: ['email', 'token', 'password'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'john@example.com',
          description: 'Registered email address',
        },
        token: {
          type: 'string',
          example: '123456',
          description: 'OTP token received via email',
        },
        password: {
          type: 'string',
          format: 'password',
          example: 'NewP@ssw0rd123',
          description: 'New password (min 8 characters)',
          minLength: 8,
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Password reset successfully.' })
  @ApiResponse({
    status: 400,
    description: 'Invalid token or email not found.',
  })
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('reset-password')
  async resetPassword(
    @Body() data: ResetPasswordBodyDto,
  ) {
    try {
      const email = data.email;
      const token = data.token;
      const password = data.password;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      if (!token) {
        throw new HttpException('Token not provided', HttpStatus.UNAUTHORIZED);
      }
      if (!password) {
        throw new HttpException(
          'Password not provided',
          HttpStatus.UNAUTHORIZED,
        );
      }
      // same rule as sign-up
      if (String(password).length < 8) {
        return { success: false, message: 'Password must be at least 8 characters long' };
      }
      return await this.authService.resetPassword({
        email: email,
        token: token,
        password: password,
      });
    } catch (error) {
      return {
        success: false,
        message: 'Something went wrong',
      };
    }
  }

  // *resend token
  @ApiOperation({
    summary: 'Resend reset password token',
    description:
      'Resends the password reset OTP token to the provided email address.',
  })
  @ApiBody({
    description: 'Email address to resend reset OTP',
    schema: {
      type: 'object',
      required: ['email'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'john@example.com',
          description: 'Registered email address',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Reset token resent to email.' })
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  @Post('resend-token')
  async resendToken(@Body() data: EmailBodyDto) {
    try {
      const email = data.email;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      return await this.authService.resendToken(email);
    } catch (error) {
      return {
        success: false,
        message: 'Failed to resend password reset token',
      };
    }
  }

  // *verify token
  @ApiOperation({
    summary: 'Verify reset password token',
    description:
      'Validates the password reset OTP token before allowing the password reset.',
  })
  @ApiBody({
    description: 'Email and OTP token to verify',
    schema: {
      type: 'object',
      required: ['email', 'token', 'current_password'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'john@example.com',
          description: 'Registered email address',
        },
        token: {
          type: 'string',
          example: '123456',
          description: 'OTP token received via email',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Token verified successfully.' })
  @ApiResponse({ status: 400, description: 'Invalid or expired token.' })
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('verify-token')
  async verifyToken(@Body() data: EmailTokenBodyDto) {
    try {
      const email = data.email;
      const token = data.token;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      if (!token) {
        throw new HttpException('Token not provided', HttpStatus.UNAUTHORIZED);
      }
      return await this.authService.verifyToken({
        email: email,
        token: token,
      });
    } catch (error) {
      return {
        success: false,
        message: 'Failed to verify token',
      };
    }
  }

  // change password if user want to change the password
  @ApiOperation({
    summary: 'Change password',
    description:
      "Changes the authenticated user's password. Requires the current (old) password for verification.",
  })
  @ApiBody({
    description: 'Old and new password for password change',
    schema: {
      type: 'object',
      required: ['old_password', 'new_password'],
      properties: {
        old_password: {
          type: 'string',
          format: 'password',
          example: 'OldP@ssw0rd123',
          description: 'Current password',
        },
        new_password: {
          type: 'string',
          format: 'password',
          example: 'NewP@ssw0rd456',
          description: 'New password (min 8 characters)',
          minLength: 8,
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Password changed successfully.' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized or incorrect old password.',
  })
  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  async changePassword(
    @Req() req: Request,
    @Body() data: ChangePasswordBodyDto,
  ) {
    try {
      // const email = data.email;
      const user_id = req.user.userId;

      const oldPassword = data.old_password;
      const newPassword = data.new_password;
      // if (!email) {
      //   throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      // }
      if (!oldPassword) {
        throw new HttpException(
          'Old password not provided',
          HttpStatus.UNAUTHORIZED,
        );
      }
      if (!newPassword) {
        throw new HttpException(
          'New password not provided',
          HttpStatus.UNAUTHORIZED,
        );
      }
      // same rule as sign-up and reset
      if (String(newPassword).length < 8) {
        return { success: false, message: 'Password must be at least 8 characters long' };
      }
      return await this.authService.changePassword({
        // email: email,
        user_id: user_id,
        oldPassword: oldPassword,
        newPassword: newPassword,
        // this device stays signed in; every other session ends
        sid: req.user.sid,
      });
    } catch (error) {
      return {
        success: false,
        message: 'Failed to change password',
      };
    }
  }
  //-----------------------------------------------(end)----------------------------------------------------------------------

  @ApiOperation({
    summary: 'Refresh access token',
    description:
      'Generates a new access token using a valid refresh token. The user must be authenticated.',
  })
  @ApiBody({
    description: 'Refresh token to generate new access token',
    schema: {
      type: 'object',
      required: ['refresh_token'],
      properties: {
        refresh_token: {
          type: 'string',
          example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          description: 'Valid refresh token received during login',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'New access token generated.' })
  @ApiResponse({
    status: 401,
    description: 'Invalid or expired refresh token.',
  })
  // No JwtAuthGuard: this must work after the access token has expired. The refresh token itself
  // is the credential (verified in AuthService.refreshToken).
  @Post('refresh-token')
  async refreshToken(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: RefreshBodyDto = {},
  ) {
    try {
      const web = isWebClient(req);
      // the website's refresh token is in an HttpOnly cookie (read only with the website header,
      // which a cross-site request can't add); a token in the body (the app, or a website session
      // from before cookies) still works and, from the website, moves it onto cookies
      const fromCookie = !body?.refresh_token && web ? readCookie(req, REFRESH_COOKIE) : null;
      const response = await this.authService.refreshToken(body?.refresh_token || fromCookie || '');
      if (web && !response.success && fromCookie) clearAuthCookies(req, res);

      return webSession(req, res, response);
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @ApiOperation({
    summary: 'Logout user',
    description:
      'Revokes the current refresh token and logs out the authenticated user.',
  })
  @ApiResponse({ status: 200, description: 'Logged out successfully.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  // No JwtAuthGuard: the website must be able to sign out (and drop its cookies) after the access
  // token has expired. The app still signs out with its Bearer token as before.
  @Post('logout')
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: LogoutBodyDto = {},
  ) {
    if (csrfBlocked(req)) throw new ForbiddenException(CSRF_MESSAGE);
    const web = isWebClient(req);
    // signing out of the website always drops its cookies, even if the session already ended
    if (web || hasAuthCookies(req)) clearAuthCookies(req, res);
    try {
      // only this device's session; the user stays signed in elsewhere
      const session = this.authService.sessionFromTokens({
        access: resolveAuthToken(req)?.token,
        refresh: body?.refresh_token || (web ? readCookie(req, REFRESH_COOKIE) : null),
      });
      if (!session) {
        if (web) return { success: true, message: 'Logged out' };
        throw new UnauthorizedException();
      }
      // this phone stops getting the account's pushes (only if it's still the one on file)
      if (body?.push_token) await this.authService.forgetPushToken(session.userId, body.push_token).catch(() => null);
      const response = await this.authService.revokeRefreshToken(session.userId, session.sid);
      return response;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @Get('google')
  @UseGuards(AuthGuard('google'))
  async googleLogin(): Promise<any> {
    return HttpStatus.OK;
  }

  @Get('google/redirect')
  @UseGuards(AuthGuard('google'))
  async googleLoginRedirect(@Req() req: Request): Promise<any> {
    return {
      statusCode: HttpStatus.OK,
      data: req.user,
    };
  }

  @Get('facebook')
  @UseGuards(AuthGuard('facebook'))
  async facebookLogin(): Promise<any> {
    return HttpStatus.OK;
  }

  @Get('facebook/redirect')
  @UseGuards(AuthGuard('facebook'))
  async facebookLoginRedirect(@Req() req: Request): Promise<any> {
    return { statusCode: HttpStatus.OK, data: req.user };
  }

  // --------------change password---------

  // --------------end change password---------

  // -------change email address------
  @ApiOperation({
    summary: 'Request email change',
    description:
      'Sends an OTP to the new email address to initiate an email change request.',
  })
  @ApiBody({
    description: 'New email address for the change request',
    schema: {
      type: 'object',
      required: ['email'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'newemail@example.com',
          description: 'New email address to change to',
        },
        current_password: {
          type: 'string',
          description: 'The account\'s current password',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'OTP sent to new email address.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  @Post('request-email-change')
  async requestEmailChange(
    @Req() req: Request,
    @Body() data: RequestEmailChangeBodyDto,
  ) {
    try {
      const user_id = req.user.userId;
      const email = data.email;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      return await this.authService.requestEmailChange(user_id, email, data.current_password);
    } catch (error) {
      return {
        success: false,
        message: 'Something went wrong',
      };
    }
  }

  @ApiOperation({
    summary: 'Change email address',
    description:
      'Confirms email change using the OTP token sent to the new email address.',
  })
  @ApiBody({
    description: 'New email address and OTP token for confirmation',
    schema: {
      type: 'object',
      required: ['email', 'token', 'current_password'],
      properties: {
        email: {
          type: 'string',
          format: 'email',
          example: 'newemail@example.com',
          description: 'New email address to change to',
        },
        token: {
          type: 'string',
          example: '123456',
          description: 'OTP token received at new email address',
        },
        current_password: {
          type: 'string',
          description: 'The account\'s current password',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Email changed successfully.' })
  @ApiResponse({ status: 400, description: 'Invalid token.' })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('change-email')
  async changeEmail(
    @Req() req: Request,
    @Body() data: ChangeEmailBodyDto,
  ) {
    try {
      const user_id = req.user.userId;
      const email = data.email;

      const token = data.token;
      if (!email) {
        throw new HttpException('Email not provided', HttpStatus.UNAUTHORIZED);
      }
      if (!token) {
        throw new HttpException('Token not provided', HttpStatus.UNAUTHORIZED);
      }
      return await this.authService.changeEmail({
        user_id: user_id,
        new_email: email,
        token: token,
        current_password: data.current_password,
        sid: req.user.sid,
      });
    } catch (error) {
      return {
        success: false,
        message: 'Something went wrong',
      };
    }
  }
  // -------end change email address------

  // --------- 2FA ---------
  @ApiOperation({ summary: 'Get 2FA status', description: 'Returns whether 2FA is enabled for the current user.' })
  @UseGuards(JwtAuthGuard)
  @Get('2fa-status')
  async get2FAStatus(@Req() req: Request) {
    try {
      const user_id = req.user.userId;
      return await this.authService.get2FAStatus(user_id);
    } catch (error) {
      return { success: false, message: error.message };
    }
  }

  @ApiOperation({
    summary: 'Generate 2FA secret',
    description:
      'Generates a new TOTP secret key and QR code for setting up Two-Factor Authentication (2FA).',
  })
  @ApiResponse({ status: 200, description: '2FA secret and QR code returned.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @UseGuards(JwtAuthGuard)
  @Post('generate-2fa-secret')
  async generate2FASecret(@Req() req: Request) {
    try {
      const user_id = req.user.userId;
      return await this.authService.generate2FASecret(user_id);
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @ApiOperation({
    summary: 'Verify 2FA token',
    description:
      'Verifies a TOTP token from the authenticator app to validate 2FA setup.',
  })
  @ApiBody({
    description: '2FA OTP token from authenticator app',
    schema: {
      type: 'object',
      required: ['token'],
      properties: {
        token: {
          type: 'string',
          example: '123456',
          description: '6-digit TOTP code from authenticator app',
          minLength: 6,
          maxLength: 6,
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: '2FA token verified.' })
  @ApiResponse({ status: 401, description: 'Invalid 2FA token.' })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('verify-2fa')
  async verify2FA(@Req() req: Request, @Body() data: TokenBodyDto) {
    try {
      const user_id = req.user.userId;
      const token = data.token;
      return await this.authService.verify2FA(user_id, token);
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @ApiOperation({
    summary: 'Enable 2FA',
    description:
      'Enables Two-Factor Authentication for the authenticated user. Requires 2FA to have been set up first (generate-2fa-secret) and a current code from the authenticator app (`token`).',
  })
  @ApiResponse({ status: 200, description: '2FA enabled successfully.' })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('enable-2fa')
  async enable2FA(@Req() req: Request, @Body() data: TokenBodyDto = {}) {
    try {
      const user_id = req.user.userId;
      // a current code is required, so 2FA is never switched on before the app is set up
      return await this.authService.enable2FA(user_id, data?.token);
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @ApiOperation({
    summary: 'Make new 2FA backup codes',
    description: 'Replaces the backup codes (the old ones stop working). Needs a current code from the authenticator app (`token`).',
  })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('2fa-backup-codes')
  async regenerateBackupCodes(@Req() req: Request, @Body() data: TokenBodyDto = {}) {
    return this.authService.regenerateBackupCodes(req.user.userId, data?.token);
  }

  @ApiOperation({
    summary: 'Disable 2FA',
    description:
      'Disables Two-Factor Authentication for the authenticated user. Needs a current code from the authenticator app (`token`).',
  })
  @ApiResponse({ status: 200, description: '2FA disabled successfully.' })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('disable-2fa')
  async disable2FA(@Req() req: Request, @Body() data: TokenBodyDto = {}) {
    try {
      const user_id = req.user.userId;
      // a current code is required, so a stolen session alone can't switch 2FA off
      return await this.authService.disable2FA(user_id, data?.token);
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }
  // --------- end 2FA ---------

  @ApiOperation({ summary: 'The roles this login holds, the one in use, and whether my ID is verified' })
  @UseGuards(JwtAuthGuard)
  @Get('roles')
  async roles(@Req() req: Request) {
    return this.authService.roles(req.user.userId);
  }

  @ApiOperation({
    summary: 'Switch to (or add) customer, vendor or planner. Needs an approved ID check; returns fresh tokens.',
  })
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 5, ttl: 60_000 } })
  @Post('roles/switch')
  async switchRole(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: SwitchRoleDto) {
    // fresh tokens: cookies for the website, in the body for the app
    return webSession(req, res, await this.authService.switchRole(req.user.userId, body.role, { business_name: body.business_name, sid: req.user.sid }));
  }

  @ApiOperation({
    summary: 'Short-lived token for the website to open its realtime (Socket.IO) connection',
    description:
      'The website keeps its login in an HttpOnly cookie that page scripts cannot read, so it asks for a two-minute token to hand to the socket handshake. The token only opens sockets; it is refused as an API access token.',
  })
  @UseGuards(JwtAuthGuard)
  @Get('socket-token')
  socketToken(@Req() req: Request) {
    return this.authService.socketToken(req.user.userId, req.user.sid);
  }

  @ApiOperation({ summary: 'Delete my account (users with bookings or signed contracts are anonymised)' })
  @UseGuards(JwtAuthGuard)
  @Delete('account')
  async deleteAccount(@Req() req: Request, @Body() body: DeleteAccountBodyDto) {
    if (body?.confirm !== 'DELETE') {
      throw new BadRequestException('Type DELETE to confirm. Signed contracts are kept for 7 years for legal records.');
    }
    const userId = req.user.userId;
    const result = await this.authService.deleteAccount(userId);
    if (!result.success) throw new BadRequestException(result.message);
    return result;
  }

  @ApiOperation({
    summary: 'My notification settings',
    description: 'Which optional pushes and emails I get. Security messages, receipts, refunds, disputes and contracts are always sent.',
  })
  @UseGuards(JwtAuthGuard)
  @Get('notification-prefs')
  async notificationPrefs(@Req() req: Request) {
    return this.authService.notificationPrefs(req.user.userId);
  }

  @ApiOperation({ summary: 'Change some of my notification settings (true or false per switch)' })
  @UseGuards(JwtAuthGuard)
  @Patch('notification-prefs')
  async updateNotificationPrefs(@Req() req: Request, @Body() body: UpdateNotificationPrefsDto) {
    return this.authService.updateNotificationPrefs(req.user.userId, body);
  }

  @ApiOperation({ summary: 'Save Expo push token for mobile notifications' })
  @UseGuards(JwtAuthGuard)
  @Post('push-token')
  async savePushToken(
    @Req() req: Request,
    @Body() body: PushTokenBodyDto,
  ) {
    try {
      const userId = req.user.userId;
      await this.authService.savePushToken(userId, body.token, req.user.sid);
      return { success: true };
    } catch (error) {
      return { success: false, message: error.message };
    }
  }
}

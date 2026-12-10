import { BadRequestException, ConflictException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { User, Role, VerificationTokenType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailDeliveryStatus, MailService } from '../mail/mail.service';
import { VerificationService } from './verification.service';
import * as crypto from 'crypto';

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_MAX_ATTEMPTS = 5;

const hashOtp = (otp: string) => crypto.createHash('sha256').update(otp).digest('hex');

@Injectable()
export class EmailChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly verificationService: VerificationService,
  ) {}

  private buildVerifyUrl(token: string): string {
    const origins = this.configService
      .getOrThrow<string>('CORS_ORIGINS')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    const frontendUrl = origins[origins.length - 1];

    if (!frontendUrl) {
      throw new InternalServerErrorException('CORS_ORIGINS is not configured');
    }

    return `${frontendUrl.replace(/\/$/, '')}/verify-email?token=${token}`;
  }

  /**
   * Switches the account to the new email, marks it unverified until the
   * owner clicks the link emailed to that address, and invalidates any link
   * sent earlier. Callers must check the address is free in the org first.
   * A failed send is reported rather than thrown, since the change is
   * already committed and can be retried via "Resend verification".
   */
  async changeEmail(userId: string, newEmail: string): Promise<{ user: User; emailDelivery: EmailDeliveryStatus }> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { email: newEmail, isVerified: false, verifiedAt: null },
      include: { org: { select: { name: true } } },
    });

    const token = await this.verificationService.issueToken(user.id, VerificationTokenType.USER_VERIFY);
    const emailDelivery = await this.mailService.attempt(() =>
      this.mailService.sendEmailChangeVerification({
        to: newEmail,
        name: user.name,
        // Super Admins have no org.
        orgName: user.role === Role.SUPER_ADMIN ? null : (user.org?.name ?? null),
        verifyUrl: this.buildVerifyUrl(token),
      }),
    );

    const { org, ...updated } = user;
    return { user: updated, emailDelivery };
  }

  /**
   * Admin-initiated change, step 1: emails a 6-digit code to the NEW address.
   * Nothing on the account changes yet. Any earlier pending code for this user
   * stops working. A failed send is thrown, since without the code the change
   * cannot go ahead.
   */
  async requestAdminChangeOtp(params: {
    userId: string;
    name: string;
    newEmail: string;
    orgName: string;
    requestedById: string;
  }): Promise<{ expiresAt: Date }> {
    await this.assertEmailFree(params.userId, params.newEmail);

    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    await this.prisma.$transaction([
      this.prisma.emailChangeOtp.updateMany({
        where: { userId: params.userId, consumedAt: null },
        data: { consumedAt: new Date() },
      }),
      this.prisma.emailChangeOtp.create({
        data: {
          userId: params.userId,
          newEmail: params.newEmail,
          requestedById: params.requestedById,
          otpHash: hashOtp(otp),
          expiresAt,
        },
      }),
    ]);

    await this.mailService.sendEmailChangeOtp({
      to: params.newEmail,
      name: params.name,
      otp,
      orgName: params.orgName,
    });

    return { expiresAt };
  }

  /**
   * Admin-initiated change, step 2: checks the code and only then switches the
   * login email. The new address is proven, so the account is marked verified;
   * links sent to the old address stop working.
   */
  async confirmAdminChange(userId: string, otp: string): Promise<{ oldEmail: string; newEmail: string }> {
    const record = await this.prisma.emailChangeOtp.findFirst({
      where: { userId, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    if (!record || record.expiresAt < new Date()) {
      throw new BadRequestException('This OTP is invalid or has expired. Please send a new one.');
    }
    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      throw new BadRequestException('Too many incorrect attempts. Please send a new OTP.');
    }
    if (record.otpHash !== hashOtp(otp)) {
      await this.prisma.emailChangeOtp.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
      throw new BadRequestException('Incorrect OTP.');
    }

    // The address may have been taken while the code was in flight.
    await this.assertEmailFree(userId, record.newEmail);

    const now = new Date();
    const { email: oldEmail } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });

    try {
      await this.prisma.$transaction([
        this.prisma.emailChangeOtp.update({ where: { id: record.id }, data: { consumedAt: now } }),
        this.prisma.user.update({
          where: { id: userId },
          data: { email: record.newEmail, isVerified: true, verifiedAt: now },
        }),
        this.prisma.verificationToken.updateMany({
          where: { userId, consumedAt: null },
          data: { consumedAt: now },
        }),
      ]);
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException('A user with this email already exists');
      }
      throw err;
    }

    return { oldEmail, newEmail: record.newEmail };
  }

  private async assertEmailFree(userId: string, email: string): Promise<void> {
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing && existing.id !== userId) {
      throw new ConflictException('A user with this email already exists');
    }
  }
}

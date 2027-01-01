import type { Request } from 'express';
import mongoose from 'mongoose';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../config/env';
import { withTransaction } from '../config/database';
import {
  generateOpaqueToken,
  generateSixDigitOtp,
  hashOtp,
  hashPassword,
  sha256,
  timingSafeEqualHex,
  verifyDummyPassword,
  verifyPassword,
} from '../common/crypto';
import { Errors } from '../common/errors';
import { normalizeEmail, normalizePhone, slugify } from '../common/normalize';
import type { AccountType, AdminPermission, AuthContext } from '../common/types';
import {
  getEffectiveAdminPermissions,
  getPermissionsForRole,
  isPlatformStaff,
  resolveAccountType,
} from '../permissions/rbac';
import { User } from '../models/User';
import { Organization } from '../models/Organization';
import { Membership } from '../models/Membership';
import { Session } from '../models/Session';
import { OtpRecord, type OtpPurpose } from '../models/OtpRecord';
import { PasswordResetToken } from '../models/PasswordResetToken';
import { enqueueEmail, enqueueSms } from '../queues/queues';
import { isDevEmailAdapter } from '../integrations/messaging/emailAdapter';
import { isDevSmsAdapter } from '../integrations/messaging/smsAdapter';
import { recordAudit } from './audit.service';
import { sendWelcomeNotificationEmail } from './emailNotification.service';

export interface RegisterInput {
  name: string;
  email: string;
  phone: string;
  password: string;
  organizationName: string;
}

export interface SessionBundle {
  token: string;
  expiresAt: Date;
  user: {
    id: string;
    name: string;
    email: string;
    phone: string;
    isSuperAdmin: boolean;
    accountType: AccountType;
    adminPermissions: AdminPermission[];
    emailVerified: boolean;
    phoneVerified: boolean;
    hasPassword: boolean;
    status: string;
  };
  activeOrganization: {
    id: string;
    name: string;
    slug: string;
    plan: string;
    status: string;
    role: string;
    walletBalance: number;
    permissions: string[];
  };
  memberships: Array<{
    organizationId: string;
    organizationName: string;
    organizationSlug: string;
    role: string;
    status: string;
  }>;
}

async function createSessionForUser(
  userId: mongoose.Types.ObjectId,
  organizationId: mongoose.Types.ObjectId,
  req?: Request,
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateOpaqueToken(32);
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + env.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);

  await Session.create({
    userId,
    activeOrganizationId: organizationId,
    tokenHash,
    expiresAt,
    ipAddress: req?.ip || '',
    userAgent: (req?.header('user-agent') || '').slice(0, 300),
    lastSeenAt: new Date(),
  });

  return { token, expiresAt };
}

export async function buildSessionBundle(
  userId: string,
  activeOrgId?: string,
): Promise<Omit<SessionBundle, 'token' | 'expiresAt'>> {
  const user = await User.findById(userId).select('+passwordHash').lean();
  if (!user) throw Errors.notFound('User');

  const memberships = await Membership.find({ userId: user._id, status: 'active' })
    .populate<{ organizationId: { _id: mongoose.Types.ObjectId; name: string; slug: string; plan: string; status: string; walletBalance: number } }>('organizationId')
    .lean();

  const validMemberships = memberships.filter((m) => m.organizationId && m.organizationId.status !== 'suspended');

  let activeMembership = activeOrgId
    ? validMemberships.find((m) => String(m.organizationId._id) === activeOrgId)
    : validMemberships[0];

  const accountType = resolveAccountType(user);
  const adminPermissions = getEffectiveAdminPermissions(accountType, user.adminPermissions);
  const superAdmin = accountType === 'super_admin';

  if (!activeMembership && isPlatformStaff(accountType) && activeOrgId) {
    const org = await Organization.findById(activeOrgId).lean();
    if (org) {
      return {
        user: {
          id: String(user._id),
          name: user.name,
          email: user.email,
          phone: user.phone || '',
          isSuperAdmin: superAdmin,
          accountType,
          adminPermissions,
          emailVerified: Boolean(user.emailVerifiedAt),
          phoneVerified: Boolean(user.phoneVerifiedAt),
          hasPassword: Boolean(user.passwordHash),
          status: user.status,
        },
        activeOrganization: {
          id: String(org._id),
          name: org.name,
          slug: org.slug,
          plan: org.plan,
          status: org.status,
          role: superAdmin ? 'super_admin' : accountType,
          walletBalance: org.walletBalance,
          permissions: getPermissionsForRole(superAdmin ? 'super_admin' : 'support'),
        },
        memberships: validMemberships.map((m) => ({
          organizationId: String(m.organizationId._id),
          organizationName: m.organizationId.name,
          organizationSlug: m.organizationId.slug,
          role: m.role,
          status: m.status,
        })),
      };
    }
  }

  if (!activeMembership) {
    throw Errors.forbidden('No active organization workspace found for this account');
  }

  const org = activeMembership.organizationId;
  const effectiveRole = superAdmin ? 'super_admin' : activeMembership.role;

  return {
    user: {
      id: String(user._id),
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      isSuperAdmin: superAdmin,
      accountType,
      adminPermissions,
      emailVerified: Boolean(user.emailVerifiedAt),
      phoneVerified: Boolean(user.phoneVerifiedAt),
      hasPassword: Boolean(user.passwordHash),
      status: user.status,
    },
    activeOrganization: {
      id: String(org._id),
      name: org.name,
      slug: org.slug,
      plan: org.plan,
      status: org.status,
      role: effectiveRole,
      walletBalance: org.walletBalance,
      permissions: getPermissionsForRole(effectiveRole),
    },
    memberships: validMemberships.map((m) => ({
      organizationId: String(m.organizationId._id),
      organizationName: m.organizationId.name,
      organizationSlug: m.organizationId.slug,
      role: m.role,
      status: m.status,
    })),
  };
}

export async function registerUser(input: RegisterInput, req?: Request): Promise<SessionBundle> {
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);

  const existing = await User.findOne({ $or: [{ email }, { phone }] }).lean();
  if (existing) {
    throw Errors.conflict(
      'An account with this email or mobile number already exists.',
      'ACCOUNT_EXISTS',
    );
  }

  const passwordHash = await hashPassword(input.password);
  const slug = slugify(input.organizationName);

  const created = await withTransaction(async (session) => {
    const [user] = await User.create(
      [
        {
          name: input.name.trim(),
          email,
          phone,
          passwordHash,
          status: 'active', // Allows immediate dashboard onboarding; verification banner shown until OTP verified
          accountType: 'seller',
          adminPermissions: [],
          isSuperAdmin: false,
          lastLoginAt: new Date(),
        },
      ],
      { session },
    );

    const [org] = await Organization.create(
      [
        {
          name: input.organizationName.trim(),
          slug,
          ownerId: user._id,
          plan: 'starter',
          status: 'active',
          walletBalance: 0,
        },
      ],
      { session },
    );

    await Membership.create(
      [
        {
          userId: user._id,
          organizationId: org._id,
          role: 'org_owner',
          status: 'active',
        },
      ],
      { session },
    );

    return { user, org };
  });

  const { token, expiresAt } = await createSessionForUser(created.user._id, created.org._id, req);

  void sendWelcomeNotificationEmail({
    userId: String(created.user._id),
    organizationId: String(created.org._id),
    name: created.user.name,
    email,
    organizationName: created.org.name,
    isGoogleSignup: false,
  });

  await recordAudit({
    actorId: String(created.user._id),
    actorEmail: email,
    organizationId: String(created.org._id),
    action: 'auth.register',
    resource: 'user',
    resourceId: String(created.user._id),
    outcome: 'success',
    req,
    metadata: { organizationSlug: slug },
  });

  const bundle = await buildSessionBundle(String(created.user._id), String(created.org._id));
  return { token, expiresAt, ...bundle };
}

export async function loginWithPassword(
  emailRaw: string,
  password: string,
  req?: Request,
): Promise<SessionBundle> {
  const email = normalizeEmail(emailRaw);
  const user = await User.findOne({ email }).select('+passwordHash');

  if (!user) {
    await verifyDummyPassword(password);
    throw Errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  if (!user.passwordHash) {
    throw Errors.unauthorized(
      'This account was created with Google Sign-In. Please click "Continue with Google".',
      'USE_GOOGLE_SIGNIN',
    );
  }

  const valid = await verifyPassword(user.passwordHash, password);
  if (!valid) {
    await recordAudit({
      actorId: String(user._id),
      actorEmail: email,
      action: 'auth.login',
      resource: 'session',
      outcome: 'failure',
      req,
      metadata: { reason: 'invalid_password' },
    });
    throw Errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  if (user.status !== 'active') {
    throw Errors.forbidden('Your account is suspended or pending activation', 'ACCOUNT_INACTIVE');
  }

  const membership = await Membership.findOne({ userId: user._id, status: 'active' }).sort({
    createdAt: 1,
  });
  if (!membership) {
    throw Errors.forbidden('No active organization workspace found', 'NO_MEMBERSHIP');
  }

  user.lastLoginAt = new Date();
  await user.save();

  const { token, expiresAt } = await createSessionForUser(user._id, membership.organizationId, req);

  await recordAudit({
    actorId: String(user._id),
    actorEmail: email,
    organizationId: String(membership.organizationId),
    action: 'auth.login',
    resource: 'session',
    outcome: 'success',
    req,
  });

  const bundle = await buildSessionBundle(String(user._id), String(membership.organizationId));
  return { token, expiresAt, ...bundle };
}

export async function sendOtp(
  contactRaw: string,
  purpose: OtpPurpose,
  channel: 'email' | 'sms',
): Promise<{ message: string; expiresInSeconds: number; devOtp?: string }> {
  const contact = channel === 'email' ? normalizeEmail(contactRaw) : normalizePhone(contactRaw);

  const recent = await OtpRecord.findOne({
    contact,
    purpose,
    consumedAt: null,
  }).sort({ createdAt: -1 });

  if (recent) {
    const elapsedSec = (Date.now() - recent.lastSentAt.getTime()) / 1000;
    if (elapsedSec < env.OTP_RESEND_COOLDOWN_SECONDS) {
      const wait = Math.ceil(env.OTP_RESEND_COOLDOWN_SECONDS - elapsedSec);
      throw Errors.tooManyRequests(`Please wait ${wait}s before requesting a new OTP.`, wait);
    }
  }

  const user = await User.findOne(channel === 'email' ? { email: contact } : { phone: contact }).lean();
  const otp = generateSixDigitOtp();
  const otpHash = hashOtp(contact, purpose, otp);
  const expiresAt = new Date(Date.now() + env.OTP_EXPIRY_MINUTES * 60 * 1000);

  await OtpRecord.create({
    userId: user?._id ?? null,
    contact,
    channel,
    purpose,
    otpHash,
    expiresAt,
    attempts: 0,
    maxAttempts: env.OTP_MAX_ATTEMPTS,
    resendCount: recent ? recent.resendCount + 1 : 0,
    lastSentAt: new Date(),
  });

  // Never leak account existence on login/reset requests
  if (channel === 'email') {
    await enqueueEmail({
      to: contact,
      subject: `Speed Express OTP: ${otp}`,
      html: `<p>Your Speed Express verification code is <strong>${otp}</strong>. Valid for ${env.OTP_EXPIRY_MINUTES} minutes.</p>`,
      text: `Your Speed Express verification code is ${otp}. Valid for ${env.OTP_EXPIRY_MINUTES} minutes.`,
    });
  } else {
    await enqueueSms({
      to: contact,
      body: `Your Speed Express OTP is ${otp}. Valid for ${env.OTP_EXPIRY_MINUTES} minutes. Do not share this code.`,
    });
  }

  const exposeDevCode =
    !env.isProduction &&
    env.OTP_EXPOSE_DEV_CODE &&
    ((channel === 'email' && isDevEmailAdapter()) || (channel === 'sms' && isDevSmsAdapter()));

  return {
    message: `If an eligible account exists, a 6-digit OTP has been sent via ${channel}.`,
    expiresInSeconds: env.OTP_EXPIRY_MINUTES * 60,
    ...(exposeDevCode ? { devOtp: otp } : {}),
  };
}

export async function verifyOtpAndAct(
  contactRaw: string,
  channel: 'email' | 'sms',
  purpose: OtpPurpose,
  otp: string,
  req?: Request,
): Promise<{ verified: boolean; session?: SessionBundle; resetToken?: string }> {
  const contact = channel === 'email' ? normalizeEmail(contactRaw) : normalizePhone(contactRaw);
  const record = await OtpRecord.findOne({
    contact,
    purpose,
    consumedAt: null,
  })
    .sort({ createdAt: -1 })
    .select('+otpHash');

  if (!record || record.expiresAt.getTime() <= Date.now()) {
    throw Errors.badRequest('Invalid or expired OTP', undefined, 'OTP_INVALID');
  }

  if (record.attempts >= record.maxAttempts) {
    throw Errors.tooManyRequests('Maximum OTP verification attempts exceeded. Request a new code.');
  }

  const candidateHash = hashOtp(contact, purpose, otp);
  if (!timingSafeEqualHex(record.otpHash, candidateHash)) {
    record.attempts += 1;
    await record.save();
    throw Errors.badRequest('Incorrect OTP code', { attemptsLeft: record.maxAttempts - record.attempts }, 'OTP_INVALID');
  }

  record.consumedAt = new Date();
  await record.save();

  const user = await User.findOne(channel === 'email' ? { email: contact } : { phone: contact });
  if (!user) {
    throw Errors.badRequest('Invalid or expired OTP', undefined, 'OTP_INVALID');
  }

  if (purpose === 'verify_email') {
    user.emailVerifiedAt = new Date();
    await user.save();
    return { verified: true };
  }

  if (purpose === 'verify_phone') {
    user.phoneVerifiedAt = new Date();
    await user.save();
    return { verified: true };
  }

  if (purpose === 'reset_password') {
    const rawResetToken = generateOpaqueToken(32);
    await PasswordResetToken.create({
      userId: user._id,
      tokenHash: sha256(rawResetToken),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    return { verified: true, resetToken: rawResetToken };
  }

  // purpose === 'login'
  if (user.status !== 'active') {
    throw Errors.forbidden('Your account is suspended', 'ACCOUNT_INACTIVE');
  }

  const membership = await Membership.findOne({ userId: user._id, status: 'active' }).sort({
    createdAt: 1,
  });
  if (!membership) throw Errors.forbidden('No active organization workspace found');

  user.lastLoginAt = new Date();
  if (channel === 'sms' && !user.phoneVerifiedAt) user.phoneVerifiedAt = new Date();
  if (channel === 'email' && !user.emailVerifiedAt) user.emailVerifiedAt = new Date();
  await user.save();

  const { token, expiresAt } = await createSessionForUser(user._id, membership.organizationId, req);
  const bundle = await buildSessionBundle(String(user._id), String(membership.organizationId));

  await recordAudit({
    actorId: String(user._id),
    actorEmail: user.email,
    organizationId: String(membership.organizationId),
    action: 'auth.login_otp',
    resource: 'session',
    outcome: 'success',
    req,
  });

  return { verified: true, session: { token, expiresAt, ...bundle } };
}

export async function logoutSession(sessionId: string, auth?: AuthContext, req?: Request): Promise<void> {
  await Session.updateOne({ _id: sessionId }, { $set: { revokedAt: new Date() } });
  if (auth) {
    await recordAudit({
      actorId: auth.userId,
      actorEmail: auth.email,
      organizationId: auth.organizationId,
      action: 'auth.logout',
      resource: 'session',
      resourceId: sessionId,
      outcome: 'success',
      req,
    });
  }
}

export async function logoutAllSessions(userId: string, auth?: AuthContext, req?: Request): Promise<number> {
  const result = await Session.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  if (auth) {
    await recordAudit({
      actorId: userId,
      actorEmail: auth.email,
      organizationId: auth.organizationId,
      action: 'auth.logout_all',
      resource: 'session',
      outcome: 'success',
      req,
      metadata: { revokedCount: result.modifiedCount },
    });
  }
  return result.modifiedCount;
}

export async function switchOrganization(
  auth: AuthContext,
  targetOrgId: string,
): Promise<Omit<SessionBundle, 'token' | 'expiresAt'>> {
  const org = await Organization.findById(targetOrgId).lean();
  if (!org || org.status === 'suspended') {
    throw Errors.notFound('Organization');
  }

  if (!auth.isSuperAdmin) {
    const membership = await Membership.findOne({
      userId: auth.userId,
      organizationId: targetOrgId,
      status: 'active',
    }).lean();
    if (!membership) {
      throw Errors.forbidden('You do not belong to the requested organization');
    }
  }

  await Session.updateOne(
    { _id: auth.sessionId },
    { $set: { activeOrganizationId: org._id } },
  );

  return buildSessionBundle(auth.userId, String(org._id));
}

export async function forgotPassword(emailRaw: string): Promise<{ message: string; devResetToken?: string }> {
  const email = normalizeEmail(emailRaw);
  const user = await User.findOne({ email }).lean();

  let devResetToken: string | undefined;
  if (user) {
    const rawToken = generateOpaqueToken(32);
    await PasswordResetToken.create({
      userId: user._id,
      tokenHash: sha256(rawToken),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    await enqueueEmail({
      to: email,
      subject: 'Reset your Speed Express password',
      html: `<p>Use this link to reset your password (expires in 15 min): <a href="${env.allowedOrigins[0]}/reset-password?token=${rawToken}">Reset Password</a></p>`,
      text: `Reset your password at: ${env.allowedOrigins[0]}/reset-password?token=${rawToken}`,
    });

    if (!env.isProduction && env.OTP_EXPOSE_DEV_CODE && isDevEmailAdapter()) {
      devResetToken = rawToken;
    }
  }

  return {
    message: 'If an account matches that email, a password reset link has been sent.',
    ...(devResetToken ? { devResetToken } : {}),
  };
}

let googleClient: OAuth2Client | null = null;
function getGoogleClient(): OAuth2Client {
  if (!googleClient) {
    googleClient = new OAuth2Client(env.GOOGLE_CLIENT_ID || undefined);
  }
  return googleClient;
}

export async function loginWithGoogle(credential: string, req?: Request): Promise<SessionBundle> {
  if (!env.GOOGLE_CLIENT_ID) {
    throw Errors.badRequest(
      'Google Sign-In is not configured on the server yet. Add GOOGLE_CLIENT_ID to backend .env.',
      undefined,
      'GOOGLE_NOT_CONFIGURED',
    );
  }

  const client = getGoogleClient();
  let payload;
  try {
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: env.GOOGLE_CLIENT_ID,
    });
    payload = ticket.getPayload();
  } catch {
    throw Errors.unauthorized('Invalid or expired Google Sign-In token', 'INVALID_GOOGLE_TOKEN');
  }

  if (!payload || !payload.email || !payload.email_verified) {
    throw Errors.unauthorized('Your Google account email must be verified to sign in', 'GOOGLE_EMAIL_UNVERIFIED');
  }

  const email = normalizeEmail(payload.email);
  const googleId = payload.sub;
  const displayName = (payload.name || email.split('@')[0] || 'Seller').trim().slice(0, 120);
  const avatarUrl = payload.picture || '';

  let user = await User.findOne({ $or: [{ googleId }, { email }] });
  let activeOrgId: string;
  let isNewUser = false;

  if (!user) {
    isNewUser = true;
    const firstName = displayName.split(/\s+/)[0] || 'Seller';
    const orgName = `${firstName} Express Workspace`;
    const slug = slugify(orgName);

    const created = await withTransaction(async (session) => {
      const [newUser] = await User.create(
        [
          {
            name: displayName,
            email,
            googleId,
            avatarUrl,
            authProvider: 'google',
            emailVerifiedAt: new Date(),
            status: 'active',
            accountType: 'seller',
            adminPermissions: [],
            isSuperAdmin: false,
            lastLoginAt: new Date(),
          },
        ],
        { session },
      );

      const [newOrg] = await Organization.create(
        [
          {
            name: orgName,
            slug,
            ownerId: newUser._id,
            plan: 'starter',
            status: 'active',
            walletBalance: 0,
          },
        ],
        { session },
      );

      await Membership.create(
        [
          {
            userId: newUser._id,
            organizationId: newOrg._id,
            role: 'org_owner',
            status: 'active',
          },
        ],
        { session },
      );

      return { newUser, newOrg };
    });

    user = created.newUser;
    activeOrgId = String(created.newOrg._id);

    void sendWelcomeNotificationEmail({
      userId: String(user._id),
      organizationId: activeOrgId,
      name: user.name,
      email,
      organizationName: created.newOrg.name,
      isGoogleSignup: true,
    });
  } else {
    if (user.status !== 'active') {
      throw Errors.forbidden('Your account is suspended or pending activation', 'ACCOUNT_INACTIVE');
    }

    if (!user.googleId) {
      user.googleId = googleId;
      user.authProvider = user.authProvider === 'local' ? 'both' : user.authProvider;
    }
    if (!user.emailVerifiedAt) user.emailVerifiedAt = new Date();
    if (!user.avatarUrl && avatarUrl) user.avatarUrl = avatarUrl;
    user.lastLoginAt = new Date();
    await user.save();

    const membership = await Membership.findOne({ userId: user._id, status: 'active' }).sort({
      createdAt: 1,
    });
    if (!membership) {
      throw Errors.forbidden('No active organization workspace found', 'NO_MEMBERSHIP');
    }
    activeOrgId = String(membership.organizationId);
  }

  const { token, expiresAt } = await createSessionForUser(
    user._id,
    new mongoose.Types.ObjectId(activeOrgId),
    req,
  );

  await recordAudit({
    actorId: String(user._id),
    actorEmail: email,
    organizationId: activeOrgId,
    action: isNewUser ? 'auth.register_google' : 'auth.login_google',
    resource: 'session',
    outcome: 'success',
    req,
  });

  const bundle = await buildSessionBundle(String(user._id), activeOrgId);
  return { token, expiresAt, ...bundle };
}

export async function updateUserProfile(
  auth: AuthContext,
  input: { name: string; phone?: string },
  req?: Request,
) {
  const user = await User.findById(auth.userId);
  if (!user) throw Errors.notFound('User');

  user.name = input.name.trim();
  if (input.phone && input.phone.trim()) {
    const normalized = normalizePhone(input.phone);
    if (normalized !== user.phone) {
      const taken = await User.findOne({ phone: normalized, _id: { $ne: user._id } }).lean();
      if (taken) {
        throw Errors.conflict('This mobile number is already registered with another account.', 'PHONE_EXISTS');
      }
      user.phone = normalized;
      user.phoneVerifiedAt = null;
    }
  }
  await user.save();

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'user.profile.update',
    resource: 'user',
    resourceId: auth.userId,
    outcome: 'success',
    req,
  });

  return buildSessionBundle(auth.userId, auth.organizationId);
}

export async function changeUserPassword(
  auth: AuthContext,
  currentPassword: string | undefined,
  newPassword: string,
  req?: Request,
) {
  const user = await User.findById(auth.userId).select('+passwordHash');
  if (!user) throw Errors.notFound('User');

  if (user.passwordHash) {
    if (!currentPassword) {
      throw Errors.badRequest('Current password is required to change your password.');
    }
    const ok = await verifyPassword(user.passwordHash, currentPassword);
    if (!ok) {
      throw Errors.unauthorized('Current password is incorrect', 'INVALID_CURRENT_PASSWORD');
    }
  }

  user.passwordHash = await hashPassword(newPassword);
  if (user.authProvider === 'google') user.authProvider = 'both';
  await user.save();

  // Revoke other active sessions while keeping the current session alive
  await Session.updateMany(
    { userId: user._id, _id: { $ne: auth.sessionId }, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'user.password.change',
    resource: 'user',
    resourceId: auth.userId,
    outcome: 'success',
    req,
  });
}

export async function listActiveSessions(auth: AuthContext) {
  const sessions = await Session.find({
    userId: auth.userId,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  })
    .sort({ lastSeenAt: -1 })
    .select('ipAddress userAgent lastSeenAt createdAt expiresAt')
    .lean();

  return sessions.map((s) => ({
    id: String(s._id),
    ipAddress: s.ipAddress || 'Unknown IP',
    userAgent: s.userAgent || 'Browser Session',
    lastSeenAt: s.lastSeenAt,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    isCurrent: String(s._id) === auth.sessionId,
  }));
}

export async function revokeSingleSession(auth: AuthContext, sessionId: string, req?: Request) {
  const session = await Session.findOneAndUpdate(
    { _id: sessionId, userId: auth.userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { new: true },
  );
  if (!session) throw Errors.notFound('Session');

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'auth.session.revoke',
    resource: 'session',
    resourceId: sessionId,
    outcome: 'success',
    req,
  });
}

export async function resetPassword(rawToken: string, newPassword: string): Promise<void> {
  const tokenHash = sha256(rawToken);
  const record = await PasswordResetToken.findOne({
    tokenHash,
    consumedAt: null,
  });

  if (!record || record.expiresAt.getTime() <= Date.now()) {
    throw Errors.badRequest('Invalid or expired password reset token', undefined, 'INVALID_RESET_TOKEN');
  }

  const passwordHash = await hashPassword(newPassword);
  await withTransaction(async (session) => {
    await User.updateOne({ _id: record.userId }, { $set: { passwordHash } }, { session });
    await PasswordResetToken.updateOne(
      { _id: record._id },
      { $set: { consumedAt: new Date() } },
      { session },
    );
    // Revoke all active sessions on password reset for security
    await Session.updateMany(
      { userId: record.userId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
      { session },
    );
  });
}

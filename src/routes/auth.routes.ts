import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { rateLimit } from '../middleware/rateLimit';
import { clearSessionCookie, requireAuth, setSessionCookie } from '../middleware/auth';
import { sendSuccess } from '../common/response';
import {
  buildSessionBundle,
  changeUserPassword,
  forgotPassword,
  listActiveSessions,
  loginWithGoogle,
  loginWithPassword,
  logoutAllSessions,
  logoutSession,
  registerUser,
  resetPassword,
  revokeSingleSession,
  sendOtp,
  switchOrganization,
  updateUserProfile,
  verifyOtpAndAct,
} from '../services/auth.service';
import { env } from '../config/env';

export const authRouter = Router();

const authLimiter = rateLimit({
  keyPrefix: 'auth',
  maxRequests: 20,
  windowSeconds: 60,
});

const otpLimiter = rateLimit({
  keyPrefix: 'otp',
  maxRequests: 6,
  windowSeconds: 300,
});

const registerSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().min(10).max(18),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
  organizationName: z.string().min(2).max(140),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const googleLoginSchema = z.object({
  credential: z.string().min(20, 'Invalid Google credential'),
});

const sendOtpSchema = z.object({
  contact: z.string().min(5).max(150),
  channel: z.enum(['email', 'sms']),
  purpose: z.enum(['verify_email', 'verify_phone', 'login', 'reset_password']),
});

const verifyOtpSchema = z.object({
  contact: z.string().min(5).max(150),
  channel: z.enum(['email', 'sms']),
  purpose: z.enum(['verify_email', 'verify_phone', 'login', 'reset_password']),
  otp: z.string().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
});

const forgotSchema = z.object({
  email: z.string().email(),
});

const resetSchema = z.object({
  token: z.string().min(16),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
});

const switchOrgSchema = z.object({
  organizationId: z.string().regex(/^[0-9a-fA-F]{24}$/),
});

authRouter.post('/register', authLimiter, validate({ body: registerSchema }), async (req, res, next) => {
  try {
    const bundle = await registerUser(req.body, req);
    setSessionCookie(res, bundle.token, bundle.expiresAt);
    sendSuccess(
      res,
      {
        user: bundle.user,
        activeOrganization: bundle.activeOrganization,
        memberships: bundle.memberships,
        // Include token only for non-browser API clients; browser uses HttpOnly cookie
        sessionToken: !env.isProduction ? bundle.token : undefined,
      },
      201,
    );
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authLimiter, validate({ body: loginSchema }), async (req, res, next) => {
  try {
    const bundle = await loginWithPassword(req.body.email, req.body.password, req);
    setSessionCookie(res, bundle.token, bundle.expiresAt);
    sendSuccess(res, {
      user: bundle.user,
      activeOrganization: bundle.activeOrganization,
      memberships: bundle.memberships,
      sessionToken: !env.isProduction ? bundle.token : undefined,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/google', authLimiter, validate({ body: googleLoginSchema }), async (req, res, next) => {
  try {
    const bundle = await loginWithGoogle(req.body.credential, req);
    setSessionCookie(res, bundle.token, bundle.expiresAt);
    sendSuccess(res, {
      user: bundle.user,
      activeOrganization: bundle.activeOrganization,
      memberships: bundle.memberships,
      sessionToken: !env.isProduction ? bundle.token : undefined,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/send-otp', otpLimiter, validate({ body: sendOtpSchema }), async (req, res, next) => {
  try {
    const result = await sendOtp(req.body.contact, req.body.purpose, req.body.channel);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/verify-otp', authLimiter, validate({ body: verifyOtpSchema }), async (req, res, next) => {
  try {
    const result = await verifyOtpAndAct(
      req.body.contact,
      req.body.channel,
      req.body.purpose,
      req.body.otp,
      req,
    );
    if (result.session) {
      setSessionCookie(res, result.session.token, result.session.expiresAt);
      sendSuccess(res, {
        verified: true,
        user: result.session.user,
        activeOrganization: result.session.activeOrganization,
        memberships: result.session.memberships,
        sessionToken: !env.isProduction ? result.session.token : undefined,
      });
      return;
    }
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', requireAuth, async (req, res, next) => {
  try {
    await logoutSession(req.auth!.sessionId, req.auth, req);
    clearSessionCookie(res);
    sendSuccess(res, { message: 'Signed out successfully' });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout-all', requireAuth, async (req, res, next) => {
  try {
    const revokedCount = await logoutAllSessions(req.auth!.userId, req.auth, req);
    clearSessionCookie(res);
    sendSuccess(res, { message: 'Signed out from all devices', revokedCount });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const bundle = await buildSessionBundle(req.auth!.userId, req.auth!.organizationId);
    sendSuccess(res, bundle);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/switch-organization', requireAuth, validate({ body: switchOrgSchema }), async (req, res, next) => {
  try {
    const bundle = await switchOrganization(req.auth!, req.body.organizationId);
    sendSuccess(res, bundle);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/forgot-password', otpLimiter, validate({ body: forgotSchema }), async (req, res, next) => {
  try {
    const result = await forgotPassword(req.body.email);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/reset-password', authLimiter, validate({ body: resetSchema }), async (req, res, next) => {
  try {
    await resetPassword(req.body.token, req.body.password);
    sendSuccess(res, { message: 'Password reset successfully. Please sign in with your new password.' });
  } catch (err) {
    next(err);
  }
});

const updateProfileSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(120),
  phone: z.string().min(10, 'Enter a valid 10-digit mobile number').max(18).optional().or(z.literal('')),
});

authRouter.patch('/profile', requireAuth, validate({ body: updateProfileSchema }), async (req, res, next) => {
  try {
    const bundle = await updateUserProfile(req.auth!, req.body, req);
    sendSuccess(res, bundle);
  } catch (err) {
    next(err);
  }
});

const changePasswordSchema = z.object({
  currentPassword: z.string().optional(),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128)
    .regex(/[A-Z]/, 'Include at least one uppercase letter')
    .regex(/[0-9]/, 'Include at least one number'),
});

authRouter.post('/change-password', requireAuth, validate({ body: changePasswordSchema }), async (req, res, next) => {
  try {
    await changeUserPassword(req.auth!, req.body.currentPassword, req.body.newPassword, req);
    sendSuccess(res, { message: 'Password updated. Other active sessions have been signed out.' });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    const items = await listActiveSessions(req.auth!);
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

authRouter.delete('/sessions/:id', requireAuth, async (req, res, next) => {
  try {
    await revokeSingleSession(req.auth!, String(req.params.id), req);
    sendSuccess(res, { revoked: true });
  } catch (err) {
    next(err);
  }
});

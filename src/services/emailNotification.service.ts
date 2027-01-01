import { logger } from '../config/logger';
import { env } from '../config/env';
import { emailAdapter } from '../integrations/messaging/emailAdapter';
import {
  buildOrderCreatedEmail,
  buildShipmentBookedInvoiceEmail,
  buildShipmentStatusEmail,
  buildTestEmail,
  buildWelcomeEmail,
  type OrderEmailItem,
} from '../integrations/messaging/emailTemplates';
import { EmailLog, type EmailTemplateType } from '../models/EmailLog';
import { Organization } from '../models/Organization';
import { User } from '../models/User';
import { enqueueEmail, getQueueStatus } from '../queues/queues';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(email?: string | null): email is string {
  return Boolean(email && EMAIL_RE.test(email.trim()));
}

async function dispatchAndLog(params: {
  to: string;
  template: EmailTemplateType;
  subject: string;
  html: string;
  text: string;
  organizationId?: string | null;
  referenceType?: string;
  referenceId?: string;
  forceImmediate?: boolean;
}): Promise<{ status: 'sent' | 'failed'; provider: string; messageId?: string; error?: string }> {
  const cleanTo = params.to.trim().toLowerCase();
  if (!isValidEmail(cleanTo)) {
    return { status: 'failed', provider: env.EMAIL_PROVIDER, error: 'Invalid recipient email' };
  }

  try {
    const useQueue = !params.forceImmediate && getQueueStatus().mode === 'bullmq-redis';
    let messageId = '';
    let provider: string = env.EMAIL_PROVIDER;

    if (useQueue) {
      await enqueueEmail({
        to: cleanTo,
        subject: params.subject,
        html: params.html,
        text: params.text,
      });
      messageId = 'queued-bullmq';
    } else {
      const res = await emailAdapter.send({
        to: cleanTo,
        subject: params.subject,
        html: params.html,
        text: params.text,
      });
      messageId = res.messageId;
      provider = res.provider;
    }

    await EmailLog.create({
      organizationId: params.organizationId || null,
      template: params.template,
      to: cleanTo,
      subject: params.subject,
      referenceType: params.referenceType || '',
      referenceId: params.referenceId || '',
      provider,
      status: 'sent',
      messageId,
      error: '',
    }).catch(() => {});

    return { status: 'sent', provider, messageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Email send failed';
    logger.warn({ err, to: cleanTo, template: params.template }, 'Transactional email failed');

    await EmailLog.create({
      organizationId: params.organizationId || null,
      template: params.template,
      to: cleanTo,
      subject: params.subject,
      referenceType: params.referenceType || '',
      referenceId: params.referenceId || '',
      provider: env.EMAIL_PROVIDER,
      status: 'failed',
      messageId: '',
      error: message.slice(0, 400),
    }).catch(() => {});

    return { status: 'failed', provider: env.EMAIL_PROVIDER, error: message };
  }
}

export async function sendWelcomeNotificationEmail(input: {
  userId?: string;
  organizationId?: string;
  name: string;
  email: string;
  organizationName: string;
  isGoogleSignup?: boolean;
}): Promise<void> {
  const email = buildWelcomeEmail({
    name: input.name,
    organizationName: input.organizationName,
    email: input.email,
    isGoogleSignup: input.isGoogleSignup,
  });

  await dispatchAndLog({
    to: input.email,
    template: 'welcome',
    subject: email.subject,
    html: email.html,
    text: email.text,
    organizationId: input.organizationId,
    referenceType: 'user',
    referenceId: input.userId || input.email,
  });
}

export async function sendOrderCreatedEmails(input: {
  organizationId: string;
  organizationName: string;
  sellerName: string;
  sellerEmail: string;
  orderNumber: string;
  paymentMode: 'prepaid' | 'cod';
  orderValue: number;
  codAmount: number;
  numberOfBoxes: number;
  tags: string[];
  chargedWeightGrams: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  customer: {
    name: string;
    phone: string;
    email?: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  items: OrderEmailItem[];
}): Promise<void> {
  const dimensionsText = `${input.lengthCm} × ${input.breadthCm} × ${input.heightCm} cm`;

  const tasks: Promise<unknown>[] = [];

  if (isValidEmail(input.sellerEmail)) {
    const msg = buildOrderCreatedEmail({
      recipientType: 'seller',
      recipientName: input.sellerName,
      organizationName: input.organizationName,
      orderNumber: input.orderNumber,
      paymentMode: input.paymentMode,
      orderValue: input.orderValue,
      codAmount: input.codAmount,
      numberOfBoxes: input.numberOfBoxes,
      tags: input.tags,
      chargedWeightGrams: input.chargedWeightGrams,
      dimensionsText,
      customer: input.customer,
      items: input.items,
    });
    tasks.push(
      dispatchAndLog({
        to: input.sellerEmail,
        template: 'order_created_seller',
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        organizationId: input.organizationId,
        referenceType: 'order',
        referenceId: input.orderNumber,
      }),
    );
  }

  const customerEmail = input.customer.email?.trim().toLowerCase();
  if (
    isValidEmail(customerEmail) &&
    customerEmail !== input.sellerEmail.trim().toLowerCase()
  ) {
    const msg = buildOrderCreatedEmail({
      recipientType: 'customer',
      recipientName: input.customer.name,
      organizationName: input.organizationName,
      orderNumber: input.orderNumber,
      paymentMode: input.paymentMode,
      orderValue: input.orderValue,
      codAmount: input.codAmount,
      numberOfBoxes: input.numberOfBoxes,
      tags: input.tags,
      chargedWeightGrams: input.chargedWeightGrams,
      dimensionsText,
      customer: input.customer,
      items: input.items,
    });
    tasks.push(
      dispatchAndLog({
        to: customerEmail,
        template: 'order_created_customer',
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        organizationId: input.organizationId,
        referenceType: 'order',
        referenceId: input.orderNumber,
      }),
    );
  }

  await Promise.allSettled(tasks);
}

export async function sendShipmentBookedEmails(input: {
  organizationId: string;
  organizationName: string;
  sellerName: string;
  sellerEmail: string;
  orderNumber: string;
  awb: string;
  pieceAwbs: string[];
  numberOfBoxes: number;
  tags: string[];
  invoiceNumber: string;
  invoiceDate: Date;
  courierName: string;
  serviceName: string;
  mode: 'air' | 'surface';
  paymentMode: 'prepaid' | 'cod';
  codAmount: number;
  orderValue: number;
  chargedWeightGrams: number;
  estimatedDeliveryDate: Date;
  shippingCharge: number;
  codCharge: number;
  gstAmount: number;
  totalCharge: number;
  isIntraState: boolean;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  customerEmail?: string;
  deliverySnapshot: {
    name: string;
    phone: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  items: OrderEmailItem[];
}): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  if (isValidEmail(input.sellerEmail)) {
    const msg = buildShipmentBookedInvoiceEmail({
      ...input,
      recipientType: 'seller',
      recipientName: input.sellerName,
    });
    tasks.push(
      dispatchAndLog({
        to: input.sellerEmail,
        template: 'shipment_booked_invoice',
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        organizationId: input.organizationId,
        referenceType: 'shipment',
        referenceId: input.awb,
      }),
    );
  }

  const customerEmail = input.customerEmail?.trim().toLowerCase();
  if (
    isValidEmail(customerEmail) &&
    customerEmail !== input.sellerEmail.trim().toLowerCase()
  ) {
    const msg = buildShipmentBookedInvoiceEmail({
      ...input,
      recipientType: 'customer',
      recipientName: input.deliverySnapshot.name,
    });
    tasks.push(
      dispatchAndLog({
        to: customerEmail,
        template: 'shipment_booked_customer',
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        organizationId: input.organizationId,
        referenceType: 'shipment',
        referenceId: input.awb,
      }),
    );
  }

  await Promise.allSettled(tasks);
}

export async function sendShipmentStatusNotificationEmail(input: {
  organizationId: string;
  createdByUserId?: string | null;
  orderNumber: string;
  awb: string;
  status: string;
  location: string;
  description: string;
}): Promise<void> {
  const notifyStatuses = new Set(['out_for_delivery', 'delivered', 'ndr', 'rto_initiated', 'cancelled']);
  if (!notifyStatuses.has(input.status)) return;

  try {
    let recipientEmail = '';
    let recipientName = 'Seller';

    if (input.createdByUserId) {
      const user = await User.findById(input.createdByUserId).select('email name').lean();
      if (user?.email) {
        recipientEmail = user.email;
        recipientName = user.name || 'Seller';
      }
    }
    if (!recipientEmail) {
      const org = await Organization.findById(input.organizationId).select('supportEmail name').lean();
      if (org?.supportEmail) {
        recipientEmail = org.supportEmail;
        recipientName = org.name || 'Seller';
      }
    }
    if (!isValidEmail(recipientEmail)) return;

    const msg = buildShipmentStatusEmail({
      recipientName,
      orderNumber: input.orderNumber,
      awb: input.awb,
      status: input.status,
      location: input.location,
      description: input.description,
    });

    await dispatchAndLog({
      to: recipientEmail,
      template: 'shipment_status',
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      organizationId: input.organizationId,
      referenceType: 'shipment',
      referenceId: input.awb,
    });
  } catch (err) {
    logger.warn({ err, awb: input.awb }, 'Status notification email lookup failed');
  }
}

export async function sendAdminTestEmail(to: string, organizationId?: string) {
  const msg = buildTestEmail(to, env.EMAIL_PROVIDER);
  return dispatchAndLog({
    to,
    template: 'test',
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    organizationId,
    referenceType: 'test',
    referenceId: `test-${Date.now()}`,
    forceImmediate: true,
  });
}

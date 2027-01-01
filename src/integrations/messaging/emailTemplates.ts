import { env } from '../../config/env';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inr(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateIn(date?: Date | string | null): string {
  if (!date) return '—';
  const d = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function getPublicAppBaseUrl(): string {
  if (env.PUBLIC_APP_URL) return env.PUBLIC_APP_URL.replace(/\/+$/, '');
  const firstClean = env.allowedOrigins.find((o) => !o.includes('*'));
  return (firstClean || 'https://speedxpress.in').replace(/\/+$/, '');
}

function renderEmailShell(opts: {
  preheader: string;
  badge: string;
  title: string;
  subtitle: string;
  bodyHtml: string;
  primaryCta?: { label: string; url: string };
  secondaryCta?: { label: string; url: string };
}): string {
  const baseUrl = getPublicAppBaseUrl();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(opts.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#eef4ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <span style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(opts.preheader)}</span>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#eef4ff;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #dbeafe;box-shadow:0 8px 24px rgba(7,22,49,0.06);">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#071631 0%,#0f3b8f 100%);padding:26px 28px;color:#ffffff;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <span style="font-size:20px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;">Speed <span style="color:#38bdf8;">Express</span></span>
                  </td>
                  <td align="right">
                    <span style="display:inline-block;background-color:rgba(56,189,248,0.18);border:1px solid rgba(56,189,248,0.35);color:#bae6fd;font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;padding:5px 10px;border-radius:999px;">${esc(opts.badge)}</span>
                  </td>
                </tr>
              </table>
              <h1 style="margin:18px 0 6px 0;font-size:22px;line-height:1.3;font-weight:800;color:#ffffff;">${esc(opts.title)}</h1>
              <p style="margin:0;font-size:13px;line-height:1.5;color:#dbeafe;">${esc(opts.subtitle)}</p>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding:26px 28px;">
              ${opts.bodyHtml}

              ${
                opts.primaryCta || opts.secondaryCta
                  ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:24px;">
                      <tr>
                        ${
                          opts.primaryCta
                            ? `<td style="padding-right:10px;">
                                <a href="${esc(opts.primaryCta.url)}" style="display:inline-block;background-color:#0f52ba;color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;padding:12px 22px;border-radius:10px;">${esc(opts.primaryCta.label)}</a>
                              </td>`
                            : ''
                        }
                        ${
                          opts.secondaryCta
                            ? `<td>
                                <a href="${esc(opts.secondaryCta.url)}" style="display:inline-block;background-color:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1;text-decoration:none;font-size:13px;font-weight:700;padding:11px 18px;border-radius:10px;">${esc(opts.secondaryCta.label)}</a>
                              </td>`
                            : ''
                        }
                      </tr>
                    </table>`
                  : ''
              }
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 28px;font-size:11px;line-height:1.6;color:#64748b;">
              <strong style="color:#0f172a;">Speed Express Courier &amp; Logistics</strong><br />
              Saki Naka, Andheri East, Mumbai • Open Daily 10:00 AM – 10:00 PM IST<br />
              Need help? Reply to this email or visit <a href="${esc(baseUrl)}/contact" style="color:#0f52ba;text-decoration:none;font-weight:600;">${esc(baseUrl)}/contact</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildWelcomeEmail(input: {
  name: string;
  organizationName: string;
  email: string;
  isGoogleSignup?: boolean;
}) {
  const baseUrl = getPublicAppBaseUrl();
  const dashboardUrl = `${baseUrl}/dashboard`;
  const ratesUrl = `${baseUrl}/dashboard/rates`;

  const subject = `Welcome to Speed Express, ${input.name}! Your workspace is ready`;

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#334155;">
      Hi <strong>${esc(input.name)}</strong>,
    </p>
    <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#334155;">
      Welcome aboard! Your Speed Express workspace <strong>${esc(input.organizationName)}</strong> is active and ready to ship parcels across India by Air, Surface, and Premium express routes.
    </p>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin-bottom:18px;">
      <tr>
        <td style="padding:14px 16px;font-size:12px;color:#475569;">
          <strong style="display:block;color:#0f172a;font-size:13px;margin-bottom:6px;">Account Summary</strong>
          Workspace: <strong>${esc(input.organizationName)}</strong><br />
          Login Email: <strong>${esc(input.email)}</strong><br />
          Sign-in Method: <strong>${input.isGoogleSignup ? 'Google Sign-In' : 'Email & Password'}</strong>
        </td>
      </tr>
    </table>

    <p style="margin:0 0 10px 0;font-size:13px;font-weight:700;color:#071631;">Get started in 3 quick steps:</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;line-height:1.6;color:#334155;">
      <tr>
        <td style="padding:6px 0;vertical-align:top;width:28px;"><strong>1.</strong></td>
        <td style="padding:6px 0;"><strong>Add a Pickup Warehouse</strong> under <em>Settings &amp; Team</em> so couriers know where to pick up your parcels.</td>
      </tr>
      <tr>
        <td style="padding:6px 0;vertical-align:top;"><strong>2.</strong></td>
        <td style="padding:6px 0;"><strong>Check Live Rates</strong> using dead &amp; volumetric weight comparison across By Road, By Air, and Premium partners.</td>
      </tr>
      <tr>
        <td style="padding:6px 0;vertical-align:top;"><strong>3.</strong></td>
        <td style="padding:6px 0;"><strong>Create &amp; Book Orders</strong> to generate thermal shipping labels, multi-box AWBs, and GST tax invoices automatically.</td>
      </tr>
    </table>
  `;

  const html = renderEmailShell({
    preheader: `Your Speed Express workspace ${input.organizationName} is ready.`,
    badge: 'Welcome',
    title: 'Welcome to Speed Express',
    subtitle: 'Your domestic air & surface shipping control tower is live.',
    bodyHtml,
    primaryCta: { label: 'Open Dashboard', url: dashboardUrl },
    secondaryCta: { label: 'Check Shipping Rates', url: ratesUrl },
  });

  const text = [
    `Hi ${input.name},`,
    ``,
    `Welcome to Speed Express! Your workspace "${input.organizationName}" is ready.`,
    `Login Email: ${input.email}`,
    ``,
    `Quick Start:`,
    `1. Add a Pickup Warehouse in Settings & Team`,
    `2. Compare live rates: ${ratesUrl}`,
    `3. Create your first order & print labels: ${dashboardUrl}`,
    ``,
    `Speed Express Courier & Logistics (Open daily 10:00 AM - 10:00 PM IST)`,
  ].join('\n');

  return { subject, html, text };
}

export interface OrderEmailItem {
  name: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
}

export function buildOrderCreatedEmail(input: {
  recipientType: 'seller' | 'customer';
  recipientName: string;
  organizationName: string;
  orderNumber: string;
  paymentMode: 'prepaid' | 'cod';
  orderValue: number;
  codAmount: number;
  numberOfBoxes: number;
  tags: string[];
  chargedWeightGrams: number;
  dimensionsText: string;
  customer: {
    name: string;
    phone: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  items: OrderEmailItem[];
}) {
  const baseUrl = getPublicAppBaseUrl();
  const isSeller = input.recipientType === 'seller';

  const subject = isSeller
    ? `Order Created: ${input.orderNumber} (${inr(input.orderValue)} • ${input.paymentMode.toUpperCase()})`
    : `Order Confirmed: ${input.orderNumber} from ${input.organizationName}`;

  const itemRows = input.items
    .map(
      (item) => `
      <tr>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a;">
          <strong>${esc(item.name)}</strong>${item.sku ? `<br /><span style="color:#64748b;font-size:11px;">SKU: ${esc(item.sku)}</span>` : ''}
        </td>
        <td align="center" style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#334155;">${item.quantity}</td>
        <td align="right" style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a;font-weight:600;">${inr(item.unitPrice * item.quantity)}</td>
      </tr>`,
    )
    .join('');

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#334155;">
      Hi <strong>${esc(input.recipientName)}</strong>,
    </p>
    <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#334155;">
      ${
        isSeller
          ? `Your new order <strong>${esc(input.orderNumber)}</strong> has been created and is marked <strong>Ready to Ship</strong>. Click <em>Ship Now</em> in your dashboard whenever you are ready to select a courier partner and generate the AWB &amp; GST invoice.`
          : `Thank you! Your order <strong>${esc(input.orderNumber)}</strong> with <strong>${esc(input.organizationName)}</strong> has been registered with Speed Express. We will email your live tracking number as soon as it is dispatched.`
      }
    </p>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f0f7ff;border:1px solid #bfdbfe;border-radius:12px;margin-bottom:18px;">
      <tr>
        <td style="padding:14px 16px;font-size:12px;color:#1e3a8a;width:50%;">
          <span style="text-transform:uppercase;font-size:10px;font-weight:700;letter-spacing:0.06em;color:#3b82f6;">Order Number</span><br />
          <strong style="font-size:15px;color:#071631;font-family:monospace;">${esc(input.orderNumber)}</strong>
        </td>
        <td align="right" style="padding:14px 16px;font-size:12px;color:#1e3a8a;width:50%;">
          <span style="text-transform:uppercase;font-size:10px;font-weight:700;letter-spacing:0.06em;color:#3b82f6;">Payment Mode</span><br />
          <strong style="font-size:14px;color:#071631;">${input.paymentMode === 'cod' ? `COD (${inr(input.codAmount)})` : 'PREPAID'}</strong>
        </td>
      </tr>
    </table>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;border-collapse:separate;margin-bottom:18px;">
      <thead>
        <tr style="background-color:#f8fafc;">
          <th align="left" style="padding:9px 10px;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Item</th>
          <th align="center" style="padding:9px 10px;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Qty</th>
          <th align="right" style="padding:9px 10px;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${itemRows}
        <tr style="background-color:#f8fafc;">
          <td colspan="2" align="right" style="padding:10px;font-size:12px;font-weight:700;color:#334155;">Order Value</td>
          <td align="right" style="padding:10px;font-size:13px;font-weight:800;color:#071631;">${inr(input.orderValue)}</td>
        </tr>
      </tbody>
    </table>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:12px;color:#475569;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;">
      <tr>
        <td style="width:55%;vertical-align:top;padding:12px 14px;">
          <strong style="display:block;font-size:11px;text-transform:uppercase;color:#64748b;margin-bottom:4px;">Delivery Address</strong>
          <strong style="color:#0f172a;">${esc(input.customer.name)}</strong><br />
          ${esc(input.customer.addressLine1)}<br />
          ${esc(input.customer.city)}, ${esc(input.customer.state)} – ${esc(input.customer.pincode)}<br />
          Phone: ${esc(input.customer.phone)}
        </td>
        <td style="width:45%;vertical-align:top;padding:12px 14px;border-left:1px solid #e2e8f0;">
          <strong style="display:block;font-size:11px;text-transform:uppercase;color:#64748b;margin-bottom:4px;">Package Info</strong>
          Boxes: <strong>${input.numberOfBoxes}</strong><br />
          Billed Wt: <strong>${(input.chargedWeightGrams / 1000).toFixed(2)} kg</strong><br />
          Size: <strong>${esc(input.dimensionsText)}</strong>
          ${input.tags.length > 0 ? `<br />Tag #: <strong>${esc(input.tags.join(', '))}</strong>` : ''}
        </td>
      </tr>
    </table>
  `;

  const html = renderEmailShell({
    preheader: `Order ${input.orderNumber} (${inr(input.orderValue)}) created on Speed Express.`,
    badge: isSeller ? 'New Order' : 'Order Confirmed',
    title: isSeller ? `Order ${input.orderNumber} Created` : `Order ${input.orderNumber} Confirmed`,
    subtitle: isSeller
      ? 'Ready to book a courier partner and generate your GST invoice.'
      : `Dispatched by ${input.organizationName} via Speed Express.`,
    bodyHtml,
    primaryCta: isSeller
      ? { label: 'Book Shipment (Ship Now)', url: `${baseUrl}/dashboard/orders` }
      : { label: 'Track Orders', url: `${baseUrl}/track` },
  });

  const text = [
    `Hi ${input.recipientName},`,
    ``,
    `Order ${input.orderNumber} (${inr(input.orderValue)}, ${input.paymentMode.toUpperCase()}) has been created.`,
    `Deliver To: ${input.customer.name}, ${input.customer.addressLine1}, ${input.customer.city} ${input.customer.pincode}`,
    `Boxes: ${input.numberOfBoxes} | Billed Weight: ${(input.chargedWeightGrams / 1000).toFixed(2)} kg`,
    input.tags.length > 0 ? `Tag #: ${input.tags.join(', ')}` : '',
    isSeller ? `Open Orders: ${baseUrl}/dashboard/orders` : `Track: ${baseUrl}/track`,
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

export function buildShipmentBookedInvoiceEmail(input: {
  recipientType: 'seller' | 'customer';
  recipientName: string;
  organizationName: string;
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
  deliverySnapshot: {
    name: string;
    phone: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  items: OrderEmailItem[];
}) {
  const baseUrl = getPublicAppBaseUrl();
  const isSeller = input.recipientType === 'seller';
  const trackUrl = `${baseUrl}/track?awb=${encodeURIComponent(input.awb)}`;
  const invoiceUrl = `${baseUrl}/dashboard/shipments/${encodeURIComponent(input.awb)}/invoice`;
  const labelUrl = `${baseUrl}/dashboard/shipments/${encodeURIComponent(input.awb)}/label`;

  const subject = isSeller
    ? `Shipment Booked & Invoice ${input.invoiceNumber} — AWB ${input.awb}`
    : `Your Order ${input.orderNumber} is Dispatched! Track AWB ${input.awb}`;

  const itemRows = input.items
    .map(
      (item) => `
      <tr>
        <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a;">${esc(item.name)}</td>
        <td align="center" style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#334155;">${item.quantity}</td>
        <td align="right" style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a;">${inr(item.unitPrice * item.quantity)}</td>
      </tr>`,
    )
    .join('');

  const sellerInvoiceTable = isSeller
    ? `
      <p style="margin:20px 0 8px 0;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;color:#071631;">
        GST Tax Invoice — ${esc(input.invoiceNumber)} (${esc(formatDateIn(input.invoiceDate))})
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #cbd5e1;border-radius:10px;overflow:hidden;border-collapse:separate;">
        <tr>
          <td style="padding:9px 12px;font-size:12px;color:#334155;border-bottom:1px solid #e2e8f0;">Courier Freight (${esc(input.serviceName)}, ${(input.chargedWeightGrams / 1000).toFixed(2)} kg, SAC 996812)</td>
          <td align="right" style="padding:9px 12px;font-size:12px;font-weight:600;color:#0f172a;border-bottom:1px solid #e2e8f0;">${inr(input.shippingCharge)}</td>
        </tr>
        ${
          input.codCharge > 0
            ? `<tr>
                <td style="padding:9px 12px;font-size:12px;color:#334155;border-bottom:1px solid #e2e8f0;">COD Handling Fee</td>
                <td align="right" style="padding:9px 12px;font-size:12px;font-weight:600;color:#0f172a;border-bottom:1px solid #e2e8f0;">${inr(input.codCharge)}</td>
              </tr>`
            : ''
        }
        ${
          input.isIntraState
            ? `<tr>
                <td style="padding:9px 12px;font-size:12px;color:#475569;border-bottom:1px solid #e2e8f0;">CGST @ 9%</td>
                <td align="right" style="padding:9px 12px;font-size:12px;color:#0f172a;border-bottom:1px solid #e2e8f0;">${inr(input.cgstAmount)}</td>
              </tr>
              <tr>
                <td style="padding:9px 12px;font-size:12px;color:#475569;border-bottom:1px solid #e2e8f0;">SGST @ 9%</td>
                <td align="right" style="padding:9px 12px;font-size:12px;color:#0f172a;border-bottom:1px solid #e2e8f0;">${inr(input.sgstAmount)}</td>
              </tr>`
            : `<tr>
                <td style="padding:9px 12px;font-size:12px;color:#475569;border-bottom:1px solid #e2e8f0;">IGST @ 18%</td>
                <td align="right" style="padding:9px 12px;font-size:12px;color:#0f172a;border-bottom:1px solid #e2e8f0;">${inr(input.igstAmount)}</td>
              </tr>`
        }
        <tr style="background-color:#eff6ff;">
          <td style="padding:11px 12px;font-size:13px;font-weight:800;color:#071631;">Total Freight Debited (Wallet)</td>
          <td align="right" style="padding:11px 12px;font-size:15px;font-weight:800;color:#0f52ba;">${inr(input.totalCharge)}</td>
        </tr>
      </table>`
    : '';

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#334155;">
      Hi <strong>${esc(input.recipientName)}</strong>,
    </p>
    <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#334155;">
      ${
        isSeller
          ? `Your shipment for order <strong>${esc(input.orderNumber)}</strong> is booked with <strong>${esc(input.serviceName)}</strong>. Below are your tracking AWB, box slips, and GST tax invoice summary.`
          : `Great news! Your order <strong>${esc(input.orderNumber)}</strong> from <strong>${esc(input.organizationName)}</strong> has been booked for dispatch via <strong>${esc(input.serviceName)}</strong>.`
      }
    </p>

    <!-- Highlighted AWB Card -->
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:linear-gradient(135deg,#f0f7ff 0%,#e0f2fe 100%);border:1px solid #7dd3fc;border-radius:12px;margin-bottom:18px;">
      <tr>
        <td style="padding:16px 18px;">
          <span style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.1em;color:#0369a1;">AWB Tracking Number</span><br />
          <span style="font-size:22px;font-weight:800;font-family:monospace;color:#071631;letter-spacing:0.04em;">${esc(input.awb)}</span><br />
          <span style="font-size:12px;color:#334155;">
            ${esc(input.courierName)} • ${esc(input.mode.toUpperCase())} • ETA: <strong>${esc(formatDateIn(input.estimatedDeliveryDate))}</strong>
          </span>
          ${
            input.numberOfBoxes > 1
              ? `<div style="margin-top:8px;font-size:11px;color:#0f172a;"><strong>${input.numberOfBoxes} Boxes:</strong> <span style="font-family:monospace;">${esc(input.pieceAwbs.join(', '))}</span></div>`
              : ''
          }
          ${
            input.tags.length > 0
              ? `<div style="margin-top:4px;font-size:11px;color:#0f172a;"><strong>Tag #:</strong> <span style="font-family:monospace;">${esc(input.tags.join(', '))}</span></div>`
              : ''
          }
        </td>
      </tr>
    </table>

    <!-- Package & Consignee Info -->
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:10px;margin-bottom:16px;">
      <tr>
        <td style="width:58%;padding:12px 14px;font-size:12px;color:#475569;vertical-align:top;">
          <strong style="display:block;font-size:10px;text-transform:uppercase;color:#64748b;margin-bottom:4px;">Deliver To</strong>
          <strong style="color:#0f172a;">${esc(input.deliverySnapshot.name)}</strong><br />
          ${esc(input.deliverySnapshot.addressLine1)}<br />
          ${esc(input.deliverySnapshot.city)}, ${esc(input.deliverySnapshot.state)} – ${esc(input.deliverySnapshot.pincode)}<br />
          Phone: ${esc(input.deliverySnapshot.phone)}
        </td>
        <td style="width:42%;padding:12px 14px;font-size:12px;color:#475569;border-left:1px solid #e2e8f0;vertical-align:top;">
          <strong style="display:block;font-size:10px;text-transform:uppercase;color:#64748b;margin-bottom:4px;">Shipment Details</strong>
          Order #: <strong>${esc(input.orderNumber)}</strong><br />
          Payment: <strong>${input.paymentMode === 'cod' ? `COD (${inr(input.codAmount)})` : 'PREPAID'}</strong><br />
          Order Value: <strong>${inr(input.orderValue)}</strong>
        </td>
      </tr>
    </table>

    <!-- Goods Summary -->
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;border-collapse:separate;">
      <thead>
        <tr style="background-color:#f8fafc;">
          <th align="left" style="padding:8px 10px;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Item</th>
          <th align="center" style="padding:8px 10px;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Qty</th>
          <th align="right" style="padding:8px 10px;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Value</th>
        </tr>
      </thead>
      <tbody>${itemRows}</tbody>
    </table>

    ${sellerInvoiceTable}

    ${
      isSeller
        ? `<p style="margin:14px 0 0 0;font-size:12px;color:#64748b;">
            Need thermal shipping slips? <a href="${esc(labelUrl)}" style="color:#0f52ba;font-weight:700;text-decoration:none;">Print ${input.numberOfBoxes} label${input.numberOfBoxes > 1 ? 's' : ''}</a> • <a href="${esc(trackUrl)}" style="color:#0f52ba;font-weight:700;text-decoration:none;">Live Tracking</a>
          </p>`
        : ''
    }
  `;

  const html = renderEmailShell({
    preheader: `AWB ${input.awb} booked via ${input.serviceName}. ${isSeller ? `Invoice ${input.invoiceNumber} — ${inr(input.totalCharge)}.` : `ETA ${formatDateIn(input.estimatedDeliveryDate)}.`}`,
    badge: isSeller ? 'Shipment Booked & Invoice' : 'Dispatched',
    title: isSeller ? `Shipment Booked — ${input.awb}` : 'Your Parcel is On the Way',
    subtitle: isSeller
      ? `Tax Invoice ${input.invoiceNumber} • ${input.serviceName}`
      : `Order ${input.orderNumber} • ETA ${formatDateIn(input.estimatedDeliveryDate)}`,
    bodyHtml,
    primaryCta: isSeller
      ? { label: 'View / Print GST Invoice', url: invoiceUrl }
      : { label: 'Track Parcel Live', url: trackUrl },
    secondaryCta: isSeller ? { label: 'Track Parcel', url: trackUrl } : undefined,
  });

  const textLines = [
    `Hi ${input.recipientName},`,
    ``,
    `Shipment booked for order ${input.orderNumber}!`,
    `AWB: ${input.awb}`,
    input.numberOfBoxes > 1 ? `Piece AWBs: ${input.pieceAwbs.join(', ')}` : '',
    `Courier: ${input.serviceName} (${input.mode.toUpperCase()})`,
    `Estimated Delivery: ${formatDateIn(input.estimatedDeliveryDate)}`,
    `Payment: ${input.paymentMode === 'cod' ? `COD (${inr(input.codAmount)})` : 'PREPAID'}`,
    isSeller ? `Invoice #: ${input.invoiceNumber}` : '',
    isSeller ? `Total Freight Charged: ${inr(input.totalCharge)} (incl. GST ${inr(input.gstAmount)})` : '',
    `Track Live: ${trackUrl}`,
    isSeller ? `View Invoice: ${invoiceUrl}` : '',
    isSeller ? `Print Labels: ${labelUrl}` : '',
  ];

  return { subject, html, text: textLines.filter(Boolean).join('\n') };
}

export function buildShipmentStatusEmail(input: {
  recipientName: string;
  orderNumber: string;
  awb: string;
  status: string;
  location: string;
  description: string;
}) {
  const baseUrl = getPublicAppBaseUrl();
  const trackUrl = `${baseUrl}/track?awb=${encodeURIComponent(input.awb)}`;
  const readableStatus = input.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  const subject = `Shipment Update (${readableStatus}): AWB ${input.awb}`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:14px;color:#334155;">Hi <strong>${esc(input.recipientName)}</strong>,</p>
    <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#334155;">
      Status for your shipment <strong>${esc(input.awb)}</strong> (Order <strong>${esc(input.orderNumber)}</strong>) has changed to <strong>${esc(readableStatus)}</strong>.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
      <tr>
        <td style="padding:14px 16px;font-size:13px;color:#334155;">
          <strong>Location:</strong> ${esc(input.location || 'Speed Express Hub')}<br />
          <strong>Details:</strong> ${esc(input.description || readableStatus)}
        </td>
      </tr>
    </table>
  `;

  const html = renderEmailShell({
    preheader: `AWB ${input.awb} is now ${readableStatus}.`,
    badge: readableStatus,
    title: `Shipment ${readableStatus}`,
    subtitle: `AWB ${input.awb} • Order ${input.orderNumber}`,
    bodyHtml,
    primaryCta: { label: 'Track Shipment', url: trackUrl },
  });

  const text = `Hi ${input.recipientName},\nAWB ${input.awb} (${input.orderNumber}) is now ${readableStatus}.\nLocation: ${input.location}\nDetails: ${input.description}\nTrack: ${trackUrl}`;

  return { subject, html, text };
}

export function buildTestEmail(recipientEmail: string, provider: string) {
  const baseUrl = getPublicAppBaseUrl();
  const subject = 'Speed Express — Email Delivery Test Successful';
  const html = renderEmailShell({
    preheader: 'Your Speed Express transactional email provider is working.',
    badge: 'Test Email',
    title: 'Email Configuration Verified',
    subtitle: `Sent via ${provider.toUpperCase()} provider.`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#334155;">
        Your Speed Express email pipeline is working properly for <strong>${esc(recipientEmail)}</strong>.
      </p>
      <p style="margin:0;font-size:13px;color:#475569;">
        Welcome emails, order confirmations, shipment booking alerts, and GST invoices will now be delivered automatically.
      </p>
    `,
    primaryCta: { label: 'Open Admin Panel', url: `${baseUrl}/dashboard/admin` },
  });
  const text = `Speed Express email test succeeded via ${provider} for ${recipientEmail}.`;
  return { subject, html, text };
}

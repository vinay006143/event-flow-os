import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { NotificationLogModel, type INotificationLog } from './notification.model.js';
import { BookingModel } from '../bookings/booking.model.js';
import { TicketModel } from '../tickets/ticket.model.js';
import { renderTicketPng } from '../tickets/ticket.renderer.js';
import { AttendeeModel } from '../attendees/attendee.model.js';
import { getOrCreateEventConfig } from '../event/event.service.js';
import { BadRequestError, NotFoundError } from '../../utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let cachedWelcomePosterBuffer: Buffer | null | undefined;

async function getWelcomePosterBuffer(): Promise<Buffer | null> {
  if (cachedWelcomePosterBuffer !== undefined) return cachedWelcomePosterBuffer;
  const candidates = [
    path.resolve(process.cwd(), 'client/public/assets/event/poster-hero.jpg'),
    path.resolve(process.cwd(), '../client/public/assets/event/poster-hero.jpg'),
    path.resolve(__dirname, '../../../../client/public/assets/event/poster-hero.jpg'),
  ];
  for (const filePath of candidates) {
    try {
      const buf = await fs.readFile(filePath);
      cachedWelcomePosterBuffer = buf;
      return buf;
    } catch {
      // try next path
    }
  }
  cachedWelcomePosterBuffer = null;
  return null;
}

interface SendResult {
  success: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface NotificationAttachment {
  filename: string;
  mimeType: string;
  buffer?: Buffer;
  url?: string;
  cid?: string;
}

export interface AdminAttachmentInput {
  filename?: string;
  mimeType?: string;
  dataUrl?: string;
  url?: string;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;

function parseAdminImageAttachment(input?: AdminAttachmentInput): NotificationAttachment | undefined {
  if (!input) return undefined;
  const filename = (input.filename || 'attachment.png').replace(/[^a-zA-Z0-9._-]/g, '_');

  if (input.dataUrl) {
    const match = input.dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
    const rawMime = match?.[1];
    const rawBase64 = match?.[2];
    if (!rawMime || !rawBase64) {
      throw new BadRequestError('Unsupported image format. Upload PNG, JPG, WEBP, or GIF image.');
    }
    const mimeType = rawMime.toLowerCase() === 'image/jpg' ? 'image/jpeg' : rawMime.toLowerCase();
    const buffer = Buffer.from(rawBase64.replace(/\s+/g, ''), 'base64');
    if (buffer.length === 0) {
      throw new BadRequestError('Attached image file is empty');
    }
    if (buffer.length > MAX_IMAGE_ATTACHMENT_BYTES) {
      throw new BadRequestError('Attached image exceeds maximum size of 5 MB');
    }
    return { filename, mimeType, buffer };
  }

  if (input.url) {
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      throw new BadRequestError('Attachment image URL must be a valid URL');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestError('Attachment image URL must start with http:// or https://');
    }
    const mimeType =
      input.mimeType && ALLOWED_IMAGE_MIME_TYPES.has(input.mimeType.toLowerCase())
        ? input.mimeType.toLowerCase()
        : 'image/png';
    return { filename, mimeType, url: parsed.toString() };
  }

  return undefined;
}

function buildAttachmentLogMeta(attachments: NotificationAttachment[] = []) {
  const first = attachments[0];
  if (!first) {
    return { hasAttachment: false, attachmentCount: 0 };
  }
  const totalBytes = attachments.reduce((sum, a) => sum + (a.buffer?.length ?? 0), 0);
  return {
    hasAttachment: true,
    attachmentName: first.filename,
    attachmentMimeType: first.mimeType,
    attachmentCount: attachments.length,
    attachmentSizeBytes: totalBytes > 0 ? totalBytes : undefined,
    attachmentUrl: first.url,
  };
}

async function uploadWhatsAppMedia(att: NotificationAttachment): Promise<string> {
  if (!att.buffer) {
    throw new Error('Cannot upload media without binary buffer');
  }
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', att.mimeType);
  form.append('file', new Blob([new Uint8Array(att.buffer)], { type: att.mimeType }), att.filename);

  const response = await fetch(
    `${env.WHATSAPP_API_URL}/${env.WHATSAPP_PHONE_NUMBER_ID}/media`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
      },
      body: form,
    },
  );
  const data = (await response.json()) as { id?: string; error?: { message?: string } };
  if (!response.ok || !data.id) {
    throw new Error(data.error?.message ?? `WhatsApp media upload failed (${response.status})`);
  }
  return data.id;
}

async function sendViaWhatsAppAdapter(
  to: string,
  text: string,
  attachments: NotificationAttachment[] = [],
): Promise<SendResult> {
  if (env.WHATSAPP_PROVIDER_MODE === 'meta_cloud' && env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_ACCESS_TOKEN) {
    const cleanPhone = to.replace(/[^0-9]/g, '');
    const formattedPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;

    const primaryImage = attachments[0];
    let payload: Record<string, unknown>;

    if (primaryImage) {
      const caption = text.slice(0, 1024);
      if (primaryImage.buffer) {
        const mediaId = await uploadWhatsAppMedia(primaryImage);
        payload = {
          messaging_product: 'whatsapp',
          to: formattedPhone,
          type: 'image',
          image: { id: mediaId, caption },
        };
      } else if (primaryImage.url) {
        payload = {
          messaging_product: 'whatsapp',
          to: formattedPhone,
          type: 'image',
          image: { link: primaryImage.url, caption },
        };
      } else {
        payload = {
          messaging_product: 'whatsapp',
          to: formattedPhone,
          type: 'text',
          text: { body: text },
        };
      }
    } else {
      payload = {
        messaging_product: 'whatsapp',
        to: formattedPhone,
        type: 'text',
        text: { body: text },
      };
    }

    const response = await fetch(
      `${env.WHATSAPP_API_URL}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
    );
    const data = (await response.json()) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!response.ok) {
      return { success: false, error: data.error?.message ?? `WhatsApp HTTP ${response.status}` };
    }
    return { success: true, providerMessageId: data.messages?.[0]?.id };
  }

  // Development adapter
  logger.info(
    {
      to,
      preview: text.slice(0, 120),
      attachmentCount: attachments.length,
      attachments: attachments.map((a) => ({
        filename: a.filename,
        mimeType: a.mimeType,
        bytes: a.buffer?.length ?? 0,
        url: a.url,
      })),
    },
    '[DEV WHATSAPP ADAPTER] Message dispatched',
  );
  return { success: true, providerMessageId: `dev-wa-${Date.now()}` };
}

async function deliverNotification(
  log: INotificationLog,
  fullBody: string,
  attachments: NotificationAttachment[] = [],
): Promise<INotificationLog> {
  log.attempts += 1;
  try {
    if (log.channel !== 'WHATSAPP') {
      log.status = 'FAILED';
      log.lastError = 'Email notifications are disabled; use WhatsApp delivery.';
      await log.save();
      return log;
    }

    const res = await sendViaWhatsAppAdapter(log.recipient, fullBody, attachments);

    if (res.success) {
      log.status = 'SENT';
      log.providerMessageId = res.providerMessageId;
      log.sentAt = new Date();
      log.lastError = undefined;
    } else {
      log.status = 'FAILED';
      log.lastError = res.error ?? 'Unknown delivery failure';
    }
  } catch (err) {
    log.status = 'FAILED';
    log.lastError = err instanceof Error ? err.message : 'Notification exception';
  }
  await log.save();
  return log;
}

export async function dispatchRegistrationGreetingNotification(bookingId: string): Promise<INotificationLog | null> {
  const booking = await BookingModel.findById(bookingId);
  if (!booking) return null;
  const event = await getOrCreateEventConfig();

  if (!booking.whatsappOptIn || !event.notifications.whatsappEnabled || !booking.primaryContact.mobile) {
    return null;
  }

  const posterBuf = await getWelcomePosterBuffer();
  const attachments: NotificationAttachment[] = posterBuf
    ? [
        {
          filename: 'night-of-devotion-welcome.jpg',
          mimeType: 'image/jpeg',
          buffer: posterBuf,
        },
      ]
    : [];

  const waText = [
    `🙏 Namaste ${booking.primaryContact.fullName},`,
    `Thank you for registering for *${event.name}* (${event.subtitle})!`,
    `Booking Reference: ${booking.bookingReference} • Group Capacity: ${booking.totalTickets} Member(s)`,
    `Your official 8:14 Group QR Ticket Pass image will be sent here as soon as payment is verified.`,
    `📍 ${event.venue.name}, ${event.venue.city}`,
  ].join('\n');

  const waLog = await NotificationLogModel.create({
    bookingId: booking._id,
    bookingReference: booking.bookingReference,
    channel: 'WHATSAPP',
    templateType: 'BOOKING_CONFIRMATION',
    recipient: booking.primaryContact.mobile,
    subject: `Thank you for registering — ${event.name}`,
    messagePreview: waText.slice(0, 1000),
    status: 'QUEUED',
    providerMode: env.WHATSAPP_PROVIDER_MODE,
    ...buildAttachmentLogMeta(attachments),
  });

  return deliverNotification(waLog, waText, attachments);
}

export async function dispatchBookingTicketsNotifications(bookingId: string): Promise<INotificationLog[]> {
  const booking = await BookingModel.findById(bookingId);
  if (!booking) throw new NotFoundError('Booking not found');
  const tickets = await TicketModel.find({ bookingId: booking._id, status: 'ISSUED' });
  const event = await getOrCreateEventConfig();

  const ticketAttachments: NotificationAttachment[] = [];
  for (const t of tickets) {
    try {
      const png = await renderTicketPng(t, event);
      ticketAttachments.push({
        filename: `${t.ticketId}-pass.png`,
        mimeType: 'image/png',
        buffer: png,
      });
    } catch (err) {
      logger.warn({ ticketId: t.ticketId, err }, 'Could not render ticket PNG attachment; falling back to link only');
    }
  }

  const logs: INotificationLog[] = [];
  const passLinks = tickets.map(
    (t) =>
      `${t.attendeeName} (${t.ticketId}${(t.groupSize ?? 1) > 1 ? ` • ${t.groupSize} Members` : ''}): ${env.FRONTEND_URL}/ticket/${t.secureReference}`,
  );

  // WhatsApp per booking (with Thank You greeting + attached 8:14 PNG pass image + pass link)
  if (booking.whatsappOptIn && event.notifications.whatsappEnabled && booking.primaryContact.mobile) {
    const waText = [
      `🙏 Namaste ${booking.primaryContact.fullName},`,
      `Thank you for registering for *${event.name}* (${event.subtitle})!`,
      `Your booking ${booking.bookingReference} (${booking.totalTickets} member(s)) is confirmed and your official QR Ticket Pass image is attached.`,
      `📍 Venue: ${event.venue.name}, ${event.venue.city}`,
      `🎟️ Ticket Pass:`,
      ...passLinks,
      `We look forward to welcoming you! ✨`,
    ].join('\n');

    const waAttachments = ticketAttachments.slice(0, 1);
    const waLog = await NotificationLogModel.create({
      bookingId: booking._id,
      bookingReference: booking.bookingReference,
      ticketId: tickets[0]?.ticketId,
      channel: 'WHATSAPP',
      templateType: 'TICKET_DELIVERY',
      recipient: booking.primaryContact.mobile,
      subject: `Thank you & Ticket Pass — ${booking.bookingReference}`,
      messagePreview: waText.slice(0, 1000),
      status: 'QUEUED',
      providerMode: env.WHATSAPP_PROVIDER_MODE,
      ...buildAttachmentLogMeta(waAttachments),
    });
    logs.push(await deliverNotification(waLog, waText, waAttachments));
  }

  return logs;
}

export async function sendOtpNotification(params: {
  mobile: string;
  otp: string;
}): Promise<void> {
  const text = `Your EventFlow OS verification OTP is ${params.otp}. Valid for ${env.OTP_EXPIRES_MINUTES} minutes. Do not share it with anyone.`;

  const waLog = await NotificationLogModel.create({
    channel: 'WHATSAPP',
    templateType: 'OTP',
    recipient: params.mobile,
    messagePreview: 'Verification OTP dispatched',
    status: 'QUEUED',
    providerMode: env.WHATSAPP_PROVIDER_MODE,
  });
  await deliverNotification(waLog, text);
}

export async function retryNotificationById(logId: string): Promise<INotificationLog> {
  const log = await NotificationLogModel.findById(logId);
  if (!log) throw new NotFoundError('Notification log not found');

  if (log.bookingId && (log.templateType === 'TICKET_DELIVERY' || log.templateType === 'TICKET_RESEND')) {
    const results = await dispatchBookingTicketsNotifications(String(log.bookingId));
    return results[0] ?? log;
  }

  return deliverNotification(log, log.messagePreview);
}

export type BroadcastAudience = 'ALL_ACTIVE' | 'CHECKED_IN' | 'NOT_CHECKED_IN' | 'TICKET_TYPE';

interface ResolvedBroadcastRecipient {
  attendeeName: string;
  mobile: string;
  ticketId: string;
  bookingId: string;
  bookingReference: string;
  ticketTypeName: string;
}

function personalizeMessage(template: string, recipient: ResolvedBroadcastRecipient): string {
  return template
    .replace(/\{\{\s*name\s*\}\}/gi, recipient.attendeeName)
    .replace(/\{\{\s*ticketId\s*\}\}/gi, recipient.ticketId)
    .replace(/\{\{\s*bookingRef\s*\}\}/gi, recipient.bookingReference)
    .replace(/\{\{\s*category\s*\}\}/gi, recipient.ticketTypeName);
}

async function resolveBroadcastRecipients(params: {
  audience: BroadcastAudience;
  ticketTypeId?: string;
}): Promise<ResolvedBroadcastRecipient[]> {
  const statusFilter =
    params.audience === 'CHECKED_IN'
      ? ['CHECKED_IN']
      : params.audience === 'NOT_CHECKED_IN'
        ? ['ISSUED', 'CHECKED_OUT']
        : ['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'];

  const ticketFilter: Record<string, unknown> = { status: { $in: statusFilter } };
  if (params.audience === 'TICKET_TYPE' && params.ticketTypeId) {
    ticketFilter.ticketTypeId = params.ticketTypeId;
  }

  const tickets = await TicketModel.find(ticketFilter).lean();
  if (tickets.length === 0) return [];

  const [attendees, bookings] = await Promise.all([
    AttendeeModel.find({ _id: { $in: tickets.map((t) => t.attendeeId) }, status: 'ACTIVE' })
      .select('fullName mobile')
      .lean(),
    BookingModel.find({ _id: { $in: tickets.map((t) => t.bookingId) }, status: 'PAID' })
      .select('primaryContact')
      .lean(),
  ]);

  const attMap = new Map(attendees.map((a) => [String(a._id), a]));
  const bookMap = new Map(bookings.map((b) => [String(b._id), b]));

  const resolved: ResolvedBroadcastRecipient[] = [];
  for (const t of tickets) {
    const att = attMap.get(String(t.attendeeId));
    const bk = bookMap.get(String(t.bookingId));
    if (!bk) continue;

    const mobile = (att?.mobile || t.attendeeMobile || bk.primaryContact?.mobile || '').trim();
    if (!mobile) continue;

    resolved.push({
      attendeeName: att?.fullName || t.attendeeName,
      mobile,
      ticketId: t.ticketId,
      bookingId: String(t.bookingId),
      bookingReference: t.bookingReference,
      ticketTypeName: t.ticketTypeName,
    });
  }

  return resolved;
}

export async function previewBroadcastRecipients(params: {
  audience: BroadcastAudience;
  ticketTypeId?: string;
}) {
  const list = await resolveBroadcastRecipients(params);
  const uniquePhones = new Set(list.map((r) => r.mobile.replace(/[^0-9]/g, '')).filter(Boolean));

  return {
    attendeeCount: list.length,
    uniqueWhatsAppCount: uniquePhones.size,
    whatsappMode: env.WHATSAPP_PROVIDER_MODE,
  };
}

export async function broadcastAdminAnnouncement(params: {
  channels?: Array<'WHATSAPP'>;
  audience: BroadcastAudience;
  ticketTypeId?: string;
  subject: string;
  message: string;
  attachment?: AdminAttachmentInput;
}) {
  const parsedAttachment = parseAdminImageAttachment(params.attachment);
  const waAttachments = parsedAttachment ? [parsedAttachment] : [];
  const logAttachmentMeta = buildAttachmentLogMeta(waAttachments);

  const recipients = await resolveBroadcastRecipients({
    audience: params.audience,
    ticketTypeId: params.ticketTypeId,
  });

  if (recipients.length === 0) {
    throw new BadRequestError('No matching confirmed attendees found for this audience');
  }

  const event = await getOrCreateEventConfig();
  const seenPhones = new Set<string>();

  const stats = {
    recipientCount: recipients.length,
    whatsapp: { attempted: 0, sent: 0, failed: 0 },
    attachment: parsedAttachment
      ? {
          filename: parsedAttachment.filename,
          mimeType: parsedAttachment.mimeType,
          sizeBytes: parsedAttachment.buffer?.length,
          url: parsedAttachment.url,
        }
      : null,
  };

  for (const r of recipients) {
    const personalized = personalizeMessage(params.message, r);
    const phoneKey = r.mobile.replace(/[^0-9]/g, '') || r.mobile;
    if (seenPhones.has(phoneKey)) continue;
    seenPhones.add(phoneKey);
    stats.whatsapp.attempted += 1;
    const waText = params.subject
      ? `*${params.subject}*\n\n${personalized}\n\n— ${event.name}`
      : `${personalized}\n\n— ${event.name}`;
    const log = await NotificationLogModel.create({
      bookingId: r.bookingId,
      bookingReference: r.bookingReference,
      ticketId: r.ticketId,
      channel: 'WHATSAPP',
      templateType: 'ANNOUNCEMENT',
      recipient: r.mobile,
      subject: params.subject,
      messagePreview: waText.slice(0, 1000),
      status: 'QUEUED',
      providerMode: env.WHATSAPP_PROVIDER_MODE,
      ...logAttachmentMeta,
    });
    const out = await deliverNotification(log, waText, waAttachments);
    if (out.status === 'SENT') stats.whatsapp.sent += 1;
    else stats.whatsapp.failed += 1;
  }

  return stats;
}

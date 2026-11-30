import type { Request } from 'express';
import type { CheckinResult } from '@eventflow/shared';
import { TicketModel, type ITicket, type ITicketMember } from '../tickets/ticket.model.js';
import { GateModel, type IGate } from '../gates/gate.model.js';
import { ScannerDeviceModel, type IScannerDevice } from '../devices/device.model.js';
import { CheckinModel } from './checkin.model.js';
import { getOrCreateEventConfig } from '../event/event.service.js';
import { verifyQrTokenFormat } from '../../utils/crypto.js';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { recordAudit } from '../audit/audit.service.js';
import type { AuthenticatedUser } from '../../middleware/auth.middleware.js';

export interface TicketMemberView {
  attendeeId: string;
  fullName: string;
  ticketTypeId: string;
  ticketTypeName: string;
  checkedIn: boolean;
  checkedOut: boolean;
  checkedInAt?: Date;
  checkedOutAt?: Date;
  status: string;
}

export interface TicketScanSummary {
  ticketId: string;
  bookingReference: string;
  attendeeName: string;
  ticketTypeName: string;
  status: string;
  groupSize: number;
  checkedInCount: number;
  checkedOutCount: number;
  pendingCount: number;
  members: TicketMemberView[];
  checkedInAt?: Date;
  checkedOutAt?: Date;
}

export interface ScanEvaluationResponse {
  admitted: boolean;
  result: CheckinResult;
  message: string;
  ticket?: TicketScanSummary;
  gate?: { id: string; code: string; name: string };
  scannedAt: Date;
}

export interface InspectQrResponse {
  valid: boolean;
  result: CheckinResult;
  message: string;
  canCheckIn: boolean;
  canCheckOut: boolean;
  recommendedAction: 'CHECK_IN' | 'CHECK_OUT' | null;
  ticket?: TicketScanSummary;
  gate?: { id: string; code: string; name: string };
  scannedAt: Date;
}

function getEffectiveMembers(ticket: ITicket): ITicketMember[] {
  if (ticket.members && ticket.members.length > 0) {
    return ticket.members.map((m) => ({
      attendeeId: m.attendeeId,
      fullName: m.fullName,
      mobile: m.mobile,
      ticketTypeId: m.ticketTypeId,
      ticketTypeName: m.ticketTypeName,
      checkedIn: Boolean(m.checkedIn),
      checkedOut: Boolean(m.checkedOut),
      checkedInAt: m.checkedInAt,
      checkedOutAt: m.checkedOutAt,
      status: m.status ?? 'ACTIVE',
    }));
  }
  return [
    {
      attendeeId: ticket.attendeeId,
      fullName: ticket.attendeeName,
      mobile: ticket.attendeeMobile,
      ticketTypeId: ticket.ticketTypeId,
      ticketTypeName: ticket.ticketTypeName,
      checkedIn: ticket.status === 'CHECKED_IN',
      checkedOut: ticket.status === 'CHECKED_OUT',
      checkedInAt: ticket.checkedInAt,
      checkedOutAt: ticket.checkedOutAt,
      status: 'ACTIVE',
    },
  ];
}

function buildTicketSummary(ticket: ITicket): TicketScanSummary {
  const members = getEffectiveMembers(ticket);
  const activeMembers = members.filter((m) => m.status === 'ACTIVE');
  const groupSize = ticket.groupSize && ticket.groupSize > 0 ? ticket.groupSize : activeMembers.length || 1;
  const checkedInCount = activeMembers.filter((m) => m.checkedIn).length;
  const checkedOutCount = activeMembers.filter((m) => m.checkedOut).length;
  const pendingCount = Math.max(0, activeMembers.length - checkedInCount - checkedOutCount);

  return {
    ticketId: ticket.ticketId,
    bookingReference: ticket.bookingReference,
    attendeeName: ticket.attendeeName,
    ticketTypeName: ticket.ticketTypeName,
    status: ticket.status,
    groupSize,
    checkedInCount,
    checkedOutCount,
    pendingCount,
    members: activeMembers.map((m) => ({
      attendeeId: String(m.attendeeId),
      fullName: m.fullName,
      ticketTypeId: String(m.ticketTypeId),
      ticketTypeName: m.ticketTypeName,
      checkedIn: m.checkedIn,
      checkedOut: m.checkedOut,
      checkedInAt: m.checkedInAt,
      checkedOutAt: m.checkedOutAt,
      status: m.status,
    })),
    checkedInAt: ticket.checkedInAt,
    checkedOutAt: ticket.checkedOutAt,
  };
}

function isTicketAllowedAtGate(ticket: ITicket, gate: IGate): boolean {
  if (gate.allowedTicketTypeIds.length === 0) return true;
  const allowedSet = new Set(gate.allowedTicketTypeIds.map((id) => String(id)));
  const catIds =
    ticket.ticketTypeIds && ticket.ticketTypeIds.length > 0
      ? ticket.ticketTypeIds.map((id) => String(id))
      : [String(ticket.ticketTypeId)];
  return catIds.some((id) => allowedSet.has(id));
}

async function logCheckinAttempt(params: {
  ticket?: ITicket | null;
  gate?: { _id: unknown; code: string; name: string } | null;
  actor: AuthenticatedUser;
  device?: { _id: unknown; deviceCode: string } | null;
  method: 'QR_SCAN' | 'MANUAL_LOOKUP';
  result: CheckinResult;
  message: string;
}) {
  await CheckinModel.create({
    ticketDocId: params.ticket?._id,
    ticketId: params.ticket?.ticketId,
    bookingId: params.ticket?.bookingId,
    bookingReference: params.ticket?.bookingReference,
    attendeeId: params.ticket?.attendeeId,
    attendeeName: params.ticket?.attendeeName,
    ticketTypeName: params.ticket?.ticketTypeName,
    gateId: params.gate?._id,
    gateCode: params.gate?.code,
    gateName: params.gate?.name,
    staffId: params.actor.id,
    staffName: params.actor.name,
    deviceId: params.device?._id,
    deviceCode: params.device?.deviceCode,
    method: params.method,
    result: params.result,
    message: params.message,
  });
}

async function resolveAndAuthorizeGateAndDevice(params: {
  gateId: string;
  deviceId?: string;
  actor: AuthenticatedUser;
}): Promise<{ gate: IGate; device: IScannerDevice | null; gateAuthorized: boolean }> {
  const gate = await GateModel.findById(params.gateId);
  if (!gate || !gate.isActive) {
    throw new NotFoundError('Selected gate is inactive or does not exist');
  }

  let device: IScannerDevice | null = null;
  if (params.deviceId) {
    device = await ScannerDeviceModel.findOne({
      $or: [
        ...(params.deviceId.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: params.deviceId }] : []),
        { deviceCode: params.deviceId.toUpperCase() },
      ],
    });
    if (!device || device.status !== 'ACTIVE') {
      throw new ForbiddenError('Scanner device is not authorized or has been suspended', 'DEVICE_UNAUTHORIZED');
    }
    device.lastActivityAt = new Date();
    await device.save();
  }

  const gateAuthorized =
    params.actor.role === 'admin' || params.actor.assignedGateIds.includes(String(gate._id));

  return { gate, device, gateAuthorized };
}

async function executeAtomicTicketCheckin(params: {
  ticket: ITicket;
  gate: IGate;
  gateAuthorized: boolean;
  device: IScannerDevice | null;
  actor: AuthenticatedUser;
  method: 'QR_SCAN' | 'MANUAL_LOOKUP';
  memberIds?: string[];
}): Promise<ScanEvaluationResponse> {
  const { ticket, gate, gateAuthorized, device, actor, method, memberIds } = params;
  const scannedAt = new Date();

  if (!gateAuthorized || !gate) {
    const message = 'Staff member is not assigned to this gate';
    await logCheckinAttempt({ ticket, gate, actor, device, method, result: 'UNAUTHORIZED_GATE', message });
    return {
      admitted: false,
      result: 'UNAUTHORIZED_GATE',
      message,
      ticket: buildTicketSummary(ticket),
      scannedAt,
    };
  }

  if (!isTicketAllowedAtGate(ticket, gate)) {
    const message = `${ticket.ticketTypeName} tickets are not permitted at ${gate.name}`;
    await logCheckinAttempt({ ticket, gate, actor, device, method, result: 'UNAUTHORIZED_GATE', message });
    return {
      admitted: false,
      result: 'UNAUTHORIZED_GATE',
      message,
      ticket: buildTicketSummary(ticket),
      gate: { id: String(gate._id), code: gate.code, name: gate.name },
      scannedAt,
    };
  }

  if (ticket.status === 'CANCELLED') {
    const message = 'Ticket has been cancelled';
    await logCheckinAttempt({ ticket, gate, actor, device, method, result: 'CANCELLED', message });
    return {
      admitted: false,
      result: 'CANCELLED',
      message,
      ticket: buildTicketSummary(ticket),
      scannedAt,
    };
  }

  if (ticket.status === 'REFUNDED') {
    const message = 'Ticket has been refunded and is no longer valid';
    await logCheckinAttempt({ ticket, gate, actor, device, method, result: 'REFUNDED', message });
    return {
      admitted: false,
      result: 'REFUNDED',
      message,
      ticket: buildTicketSummary(ticket),
      scannedAt,
    };
  }

  if (ticket.status === 'REVOKED' || ticket.status === 'REISSUED') {
    const message =
      ticket.status === 'REISSUED'
        ? 'This pass was replaced by a reissued ticket'
        : 'Ticket has been revoked by event administration';
    await logCheckinAttempt({ ticket, gate, actor, device, method, result: 'REVOKED', message });
    return {
      admitted: false,
      result: 'REVOKED',
      message,
      ticket: buildTicketSummary(ticket),
      scannedAt,
    };
  }

  const members = getEffectiveMembers(ticket);
  const selectedSet = memberIds && memberIds.length > 0 ? new Set(memberIds.map(String)) : null;

  const eligibleToCheckIn = members.filter((m) => {
    if (m.status !== 'ACTIVE' || m.checkedIn) return false;
    if (selectedSet) return selectedSet.has(String(m.attendeeId));
    return true;
  });

  if (eligibleToCheckIn.length === 0) {
    const latest = (await TicketModel.findById(ticket._id)) ?? ticket;
    const message = `Already checked in${latest.checkedInAt ? ` at ${latest.checkedInAt.toISOString()}` : ''}`;
    await logCheckinAttempt({
      ticket: latest,
      gate,
      actor,
      device,
      method,
      result: 'ALREADY_CHECKED_IN',
      message,
    });
    return {
      admitted: false,
      result: 'ALREADY_CHECKED_IN',
      message,
      ticket: buildTicketSummary(latest),
      gate: { id: String(gate._id), code: gate.code, name: gate.name },
      scannedAt,
    };
  }

  const admitIds = new Set(eligibleToCheckIn.map((m) => String(m.attendeeId)));
  const updatedMembers = members.map((m) => {
    if (admitIds.has(String(m.attendeeId))) {
      return {
        ...m,
        checkedIn: true,
        checkedOut: false,
        checkedInAt: scannedAt,
      };
    }
    return m;
  });

  const activeUpdated = updatedMembers.filter((m) => m.status === 'ACTIVE');
  const insideCount = activeUpdated.filter((m) => m.checkedIn).length;
  const outCount = activeUpdated.filter((m) => m.checkedOut).length;
  const remainingPending = Math.max(0, activeUpdated.length - insideCount - outCount);
  const nextStatus = insideCount > 0 ? 'CHECKED_IN' : ticket.status;

  // Optimistic atomic guard on updatedAt + status prevents concurrent duplicate check-in
  const checkedInTicket = await TicketModel.findOneAndUpdate(
    {
      _id: ticket._id,
      status: { $in: ['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'] },
      updatedAt: ticket.updatedAt,
    },
    {
      $set: {
        status: nextStatus,
        groupSize: activeUpdated.length || ticket.groupSize || 1,
        checkedInCount: insideCount,
        checkedOutCount: outCount,
        members: updatedMembers,
        checkedInAt: ticket.checkedInAt ?? scannedAt,
        checkedInGateId: gate._id,
        checkedInStaffId: actor.id,
      },
    },
    { new: true },
  );

  if (!checkedInTicket) {
    const latest = (await TicketModel.findById(ticket._id)) ?? ticket;
    const message = `Already checked in${latest.checkedInAt ? ` at ${latest.checkedInAt.toISOString()}` : ''}`;
    await logCheckinAttempt({
      ticket: latest,
      gate,
      actor,
      device,
      method,
      result: 'ALREADY_CHECKED_IN',
      message,
    });
    return {
      admitted: false,
      result: 'ALREADY_CHECKED_IN',
      message,
      ticket: buildTicketSummary(latest),
      gate: { id: String(gate._id), code: gate.code, name: gate.name },
      scannedAt,
    };
  }

  const enteredNames = eligibleToCheckIn.map((m) => m.fullName).join(', ');
  const message =
    activeUpdated.length > 1
      ? `Checked in ${eligibleToCheckIn.length} member(s) (${enteredNames}) — ${insideCount}/${activeUpdated.length} inside, ${remainingPending} not arrived yet`
      : `Entry approved for ${checkedInTicket.attendeeName} (${checkedInTicket.ticketTypeName})`;

  await logCheckinAttempt({
    ticket: checkedInTicket,
    gate,
    actor,
    device,
    method,
    result: 'VALID',
    message,
  });

  return {
    admitted: true,
    result: 'VALID',
    message,
    ticket: buildTicketSummary(checkedInTicket),
    gate: { id: String(gate._id), code: gate.code, name: gate.name },
    scannedAt,
  };
}

export async function scanAndCheckinQr(params: {
  qrToken: string;
  gateId: string;
  deviceId?: string;
  actor: AuthenticatedUser;
}): Promise<ScanEvaluationResponse> {
  const eventConfig = await getOrCreateEventConfig();
  if (!eventConfig.operations.checkinOpen) {
    throw new ForbiddenError('Gate check-ins are currently paused by the administrator', 'CHECKIN_PAUSED');
  }

  const { gate, device, gateAuthorized } = await resolveAndAuthorizeGateAndDevice({
    gateId: params.gateId,
    deviceId: params.deviceId,
    actor: params.actor,
  });

  const scannedAt = new Date();
  const parsed = verifyQrTokenFormat(params.qrToken);
  if (!parsed.valid) {
    const message = 'Invalid or tampered QR ticket token';
    await logCheckinAttempt({
      gate,
      actor: params.actor,
      device,
      method: 'QR_SCAN',
      result: 'INVALID',
      message,
    });
    return { admitted: false, result: 'INVALID', message, scannedAt };
  }

  if (parsed.eventId !== eventConfig.eventCode) {
    const message = `Ticket belongs to event "${parsed.eventId}", expected "${eventConfig.eventCode}"`;
    await logCheckinAttempt({
      gate,
      actor: params.actor,
      device,
      method: 'QR_SCAN',
      result: 'WRONG_EVENT',
      message,
    });
    return { admitted: false, result: 'WRONG_EVENT', message, scannedAt };
  }

  const ticket = await TicketModel.findOne({ qrTokenHash: parsed.tokenHash });
  if (!ticket) {
    const message = 'Ticket not found in system records';
    await logCheckinAttempt({
      gate,
      actor: params.actor,
      device,
      method: 'QR_SCAN',
      result: 'INVALID',
      message,
    });
    return { admitted: false, result: 'INVALID', message, scannedAt };
  }

  return executeAtomicTicketCheckin({
    ticket,
    gate,
    gateAuthorized,
    device,
    actor: params.actor,
    method: 'QR_SCAN',
  });
}

export async function manualCheckinByTicketId(
  params: { ticketId: string; gateId: string; deviceId?: string; actor: AuthenticatedUser },
  req?: Request,
): Promise<ScanEvaluationResponse> {
  const eventConfig = await getOrCreateEventConfig();
  if (!eventConfig.operations.checkinOpen) {
    throw new ForbiddenError('Gate check-ins are currently paused by the administrator', 'CHECKIN_PAUSED');
  }

  const { gate, device, gateAuthorized } = await resolveAndAuthorizeGateAndDevice({
    gateId: params.gateId,
    deviceId: params.deviceId,
    actor: params.actor,
  });

  const ticket = await TicketModel.findOne({ ticketId: params.ticketId.trim().toUpperCase() });
  if (!ticket) {
    throw new NotFoundError('Ticket ID not found');
  }

  const res = await executeAtomicTicketCheckin({
    ticket,
    gate,
    gateAuthorized,
    device,
    actor: params.actor,
    method: 'MANUAL_LOOKUP',
  });

  await recordAudit({
    actorId: params.actor.id,
    actorRole: params.actor.role,
    actorEmail: params.actor.email,
    action: 'MANUAL_CHECKIN_ATTEMPT',
    entityType: 'Ticket',
    entityId: String(ticket._id),
    entityReference: ticket.ticketId,
    result: res.admitted ? 'SUCCESS' : 'FAILURE',
    req,
    metadata: { gateCode: gate.code, checkinResult: res.result },
  });

  return res;
}

export async function reverseCheckin(
  ticketDocId: string,
  reason: string,
  actor: AuthenticatedUser,
  req?: Request,
) {
  const ticket = await TicketModel.findById(ticketDocId);
  if (!ticket) throw new NotFoundError('Ticket not found');
  if (ticket.status !== 'CHECKED_IN' && ticket.status !== 'CHECKED_OUT' && (ticket.checkedInCount ?? 0) === 0) {
    throw new ForbiddenError('Ticket is not currently checked in');
  }

  ticket.status = 'ISSUED';
  ticket.checkedInCount = 0;
  ticket.checkedOutCount = 0;
  ticket.checkedInAt = undefined;
  ticket.checkedOutAt = undefined;
  ticket.checkedInGateId = undefined;
  ticket.checkedInStaffId = undefined;
  if (ticket.members && ticket.members.length > 0) {
    for (const m of ticket.members) {
      m.checkedIn = false;
      m.checkedOut = false;
      m.checkedInAt = undefined;
      m.checkedOutAt = undefined;
    }
  }
  await ticket.save();

  await recordAudit({
    actorId: actor.id,
    actorRole: 'admin',
    actorEmail: actor.email,
    action: 'CHECKIN_REVERSED',
    entityType: 'Ticket',
    entityId: String(ticket._id),
    entityReference: ticket.ticketId,
    req,
    metadata: { reason },
  });

  return ticket;
}

async function executeAtomicTicketCheckout(params: {
  ticket: ITicket;
  gate: IGate;
  gateAuthorized: boolean;
  device: IScannerDevice | null;
  actor: AuthenticatedUser;
  method: 'QR_SCAN' | 'MANUAL_LOOKUP';
  memberIds?: string[];
}): Promise<ScanEvaluationResponse> {
  const { ticket, gate, gateAuthorized, device, actor, method, memberIds } = params;
  const scannedAt = new Date();

  if (!gateAuthorized || !gate) {
    const message = 'Staff member is not assigned to this gate';
    await logCheckinAttempt({ ticket, gate, actor, device, method, result: 'UNAUTHORIZED_GATE', message });
    return {
      admitted: false,
      result: 'UNAUTHORIZED_GATE',
      message,
      ticket: buildTicketSummary(ticket),
      scannedAt,
    };
  }

  if (ticket.status === 'CANCELLED' || ticket.status === 'REFUNDED' || ticket.status === 'REVOKED' || ticket.status === 'REISSUED') {
    const resMap: Record<string, CheckinResult> = {
      CANCELLED: 'CANCELLED',
      REFUNDED: 'REFUNDED',
      REVOKED: 'REVOKED',
      REISSUED: 'REVOKED',
    };
    const result = resMap[ticket.status] ?? 'INVALID';
    const message = `Ticket status is ${ticket.status}`;
    await logCheckinAttempt({ ticket, gate, actor, device, method, result, message });
    return {
      admitted: false,
      result,
      message,
      ticket: buildTicketSummary(ticket),
      scannedAt,
    };
  }

  const members = getEffectiveMembers(ticket);
  const selectedSet = memberIds && memberIds.length > 0 ? new Set(memberIds.map(String)) : null;

  const eligibleToCheckOut = members.filter((m) => {
    if (m.status !== 'ACTIVE' || !m.checkedIn) return false;
    if (selectedSet) return selectedSet.has(String(m.attendeeId));
    return true;
  });

  if (eligibleToCheckOut.length === 0) {
    const latest = (await TicketModel.findById(ticket._id)) ?? ticket;
    const message =
      latest.status === 'CHECKED_OUT'
        ? `Attendee already checked out${latest.checkedOutAt ? ` at ${latest.checkedOutAt.toISOString()}` : ''}`
        : 'No selected attendee is currently checked in';
    await logCheckinAttempt({
      ticket: latest,
      gate,
      actor,
      device,
      method,
      result: 'NOT_CHECKED_IN',
      message,
    });
    return {
      admitted: false,
      result: 'NOT_CHECKED_IN',
      message,
      ticket: buildTicketSummary(latest),
      gate: { id: String(gate._id), code: gate.code, name: gate.name },
      scannedAt,
    };
  }

  const exitIds = new Set(eligibleToCheckOut.map((m) => String(m.attendeeId)));
  const updatedMembers = members.map((m) => {
    if (exitIds.has(String(m.attendeeId))) {
      return {
        ...m,
        checkedIn: false,
        checkedOut: true,
        checkedOutAt: scannedAt,
      };
    }
    return m;
  });

  const activeUpdated = updatedMembers.filter((m) => m.status === 'ACTIVE');
  const insideCount = activeUpdated.filter((m) => m.checkedIn).length;
  const outCount = activeUpdated.filter((m) => m.checkedOut).length;
  const nextStatus = insideCount > 0 ? 'CHECKED_IN' : 'CHECKED_OUT';

  const checkedOutTicket = await TicketModel.findOneAndUpdate(
    { _id: ticket._id, status: 'CHECKED_IN', updatedAt: ticket.updatedAt },
    {
      $set: {
        status: nextStatus,
        groupSize: activeUpdated.length || ticket.groupSize || 1,
        checkedInCount: insideCount,
        checkedOutCount: outCount,
        members: updatedMembers,
        checkedOutAt: scannedAt,
      },
    },
    { new: true },
  );

  if (!checkedOutTicket) {
    const latest = (await TicketModel.findById(ticket._id)) ?? ticket;
    const message = 'Attendee check-out state changed concurrently; please rescan';
    await logCheckinAttempt({
      ticket: latest,
      gate,
      actor,
      device,
      method,
      result: 'NOT_CHECKED_IN',
      message,
    });
    return {
      admitted: false,
      result: 'NOT_CHECKED_IN',
      message,
      ticket: buildTicketSummary(latest),
      gate: { id: String(gate._id), code: gate.code, name: gate.name },
      scannedAt,
    };
  }

  const exitedNames = eligibleToCheckOut.map((m) => m.fullName).join(', ');
  const message =
    activeUpdated.length > 1
      ? `Checked out ${eligibleToCheckOut.length} member(s) (${exitedNames}) — ${insideCount} remaining inside`
      : `Check-out recorded for ${checkedOutTicket.attendeeName} (${checkedOutTicket.ticketTypeName})`;

  await logCheckinAttempt({
    ticket: checkedOutTicket,
    gate,
    actor,
    device,
    method,
    result: 'CHECKED_OUT',
    message,
  });

  return {
    admitted: true,
    result: 'CHECKED_OUT',
    message,
    ticket: buildTicketSummary(checkedOutTicket),
    gate: { id: String(gate._id), code: gate.code, name: gate.name },
    scannedAt,
  };
}

export async function inspectQrTicket(params: {
  qrToken: string;
  gateId: string;
  deviceId?: string;
  actor: AuthenticatedUser;
}): Promise<InspectQrResponse> {
  const eventConfig = await getOrCreateEventConfig();
  if (!eventConfig.operations.checkinOpen) {
    throw new ForbiddenError('Gate check-ins are currently paused by the administrator', 'CHECKIN_PAUSED');
  }

  const { gate, gateAuthorized } = await resolveAndAuthorizeGateAndDevice({
    gateId: params.gateId,
    deviceId: params.deviceId,
    actor: params.actor,
  });

  const scannedAt = new Date();
  const parsed = verifyQrTokenFormat(params.qrToken);
  if (!parsed.valid) {
    return {
      valid: false,
      result: 'INVALID',
      message: 'Invalid or tampered QR ticket token',
      canCheckIn: false,
      canCheckOut: false,
      recommendedAction: null,
      scannedAt,
    };
  }

  if (parsed.eventId !== eventConfig.eventCode) {
    return {
      valid: false,
      result: 'WRONG_EVENT',
      message: `Ticket belongs to event "${parsed.eventId}", expected "${eventConfig.eventCode}"`,
      canCheckIn: false,
      canCheckOut: false,
      recommendedAction: null,
      scannedAt,
    };
  }

  const ticket = await TicketModel.findOne({ qrTokenHash: parsed.tokenHash });
  if (!ticket) {
    return {
      valid: false,
      result: 'INVALID',
      message: 'Ticket not found in system records',
      canCheckIn: false,
      canCheckOut: false,
      recommendedAction: null,
      scannedAt,
    };
  }

  const ticketSummary = buildTicketSummary(ticket);
  const gateSummary = { id: String(gate._id), code: gate.code, name: gate.name };

  if (!gateAuthorized) {
    return {
      valid: false,
      result: 'UNAUTHORIZED_GATE',
      message: 'Staff member is not assigned to this gate',
      canCheckIn: false,
      canCheckOut: false,
      recommendedAction: null,
      ticket: ticketSummary,
      gate: gateSummary,
      scannedAt,
    };
  }

  if (!isTicketAllowedAtGate(ticket, gate)) {
    return {
      valid: false,
      result: 'UNAUTHORIZED_GATE',
      message: `${ticket.ticketTypeName} tickets are not permitted at ${gate.name}`,
      canCheckIn: false,
      canCheckOut: false,
      recommendedAction: null,
      ticket: ticketSummary,
      gate: gateSummary,
      scannedAt,
    };
  }

  if (ticket.status === 'CANCELLED' || ticket.status === 'REFUNDED' || ticket.status === 'REVOKED' || ticket.status === 'REISSUED') {
    const resultMap: Record<string, CheckinResult> = {
      CANCELLED: 'CANCELLED',
      REFUNDED: 'REFUNDED',
      REVOKED: 'REVOKED',
      REISSUED: 'REVOKED',
    };
    return {
      valid: false,
      result: resultMap[ticket.status] ?? 'INVALID',
      message: `Ticket cannot be used because its status is ${ticket.status}`,
      canCheckIn: false,
      canCheckOut: false,
      recommendedAction: null,
      ticket: ticketSummary,
      gate: gateSummary,
      scannedAt,
    };
  }

  const canEnterCount = ticketSummary.members.filter((m) => !m.checkedIn).length;
  const canExitCount = ticketSummary.members.filter((m) => m.checkedIn).length;
  const canCheckIn = canEnterCount > 0;
  const canCheckOut = canExitCount > 0;
  const recommendedAction: 'CHECK_IN' | 'CHECK_OUT' | null = canCheckIn
    ? 'CHECK_IN'
    : canCheckOut
      ? 'CHECK_OUT'
      : null;

  let message: string;
  if (ticketSummary.groupSize > 1) {
    if (ticketSummary.pendingCount > 0 && ticketSummary.checkedInCount > 0) {
      message = `Group Pass (${ticketSummary.groupSize}): ${ticketSummary.checkedInCount} already checked in, ${ticketSummary.pendingCount} pending/late arrival. Tick arriving member(s) and submit.`;
    } else if (canCheckIn) {
      message = `Group Pass (${ticketSummary.groupSize} members): Tick the members arriving now and submit Check In.`;
    } else {
      message = `All ${ticketSummary.groupSize} members are currently checked in. Tick member(s) below to Check Out.`;
    }
  } else if (canCheckOut && !canCheckIn) {
    message = `${ticket.attendeeName} is currently checked in. Select Check Out or verify entry status.`;
  } else {
    message = `Valid pass for ${ticket.attendeeName}. Select Check In or Check Out and submit.`;
  }

  return {
    valid: true,
    result: 'VALID',
    message,
    canCheckIn,
    canCheckOut,
    recommendedAction,
    ticket: ticketSummary,
    gate: gateSummary,
    scannedAt,
  };
}

export async function processTicketGateAction(
  params: {
    qrToken?: string;
    ticketId?: string;
    action: 'CHECK_IN' | 'CHECK_OUT';
    memberIds?: string[];
    gateId: string;
    deviceId?: string;
    actor: AuthenticatedUser;
  },
  req?: Request,
): Promise<ScanEvaluationResponse> {
  const eventConfig = await getOrCreateEventConfig();
  if (!eventConfig.operations.checkinOpen) {
    throw new ForbiddenError('Gate check-ins are currently paused by the administrator', 'CHECKIN_PAUSED');
  }

  const { gate, device, gateAuthorized } = await resolveAndAuthorizeGateAndDevice({
    gateId: params.gateId,
    deviceId: params.deviceId,
    actor: params.actor,
  });

  let ticket: ITicket | null = null;
  let method: 'QR_SCAN' | 'MANUAL_LOOKUP' = 'QR_SCAN';

  if (params.qrToken) {
    const parsed = verifyQrTokenFormat(params.qrToken);
    if (!parsed.valid) {
      return { admitted: false, result: 'INVALID', message: 'Invalid or tampered QR ticket token', scannedAt: new Date() };
    }
    if (parsed.eventId !== eventConfig.eventCode) {
      return {
        admitted: false,
        result: 'WRONG_EVENT',
        message: `Ticket belongs to event "${parsed.eventId}", expected "${eventConfig.eventCode}"`,
        scannedAt: new Date(),
      };
    }
    ticket = await TicketModel.findOne({ qrTokenHash: parsed.tokenHash });
    method = 'QR_SCAN';
  } else if (params.ticketId) {
    ticket = await TicketModel.findOne({ ticketId: params.ticketId.trim().toUpperCase() });
    method = 'MANUAL_LOOKUP';
  }

  if (!ticket) {
    throw new NotFoundError('Ticket not found');
  }

  const res =
    params.action === 'CHECK_OUT'
      ? await executeAtomicTicketCheckout({
          ticket,
          gate,
          gateAuthorized,
          device,
          actor: params.actor,
          method,
          memberIds: params.memberIds,
        })
      : await executeAtomicTicketCheckin({
          ticket,
          gate,
          gateAuthorized,
          device,
          actor: params.actor,
          method,
          memberIds: params.memberIds,
        });

  await recordAudit({
    actorId: params.actor.id,
    actorRole: params.actor.role,
    actorEmail: params.actor.email,
    action: params.action === 'CHECK_OUT' ? 'GATE_CHECKOUT_ACTION' : 'GATE_CHECKIN_ACTION',
    entityType: 'Ticket',
    entityId: String(ticket._id),
    entityReference: ticket.ticketId,
    result: res.admitted ? 'SUCCESS' : 'FAILURE',
    req,
    metadata: { gateCode: gate.code, method, checkinResult: res.result, memberCount: params.memberIds?.length },
  });

  return res;
}

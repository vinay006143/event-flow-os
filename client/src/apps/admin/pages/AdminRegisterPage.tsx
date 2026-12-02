import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  RefreshCw,
  Tag,
  Ticket,
  UserPlus,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../../services/api';
import { formatCurrency } from '../../../lib/utils';
import { Button, Card, Input, Select, StatusBadge } from '../../../components/ui/primitives';
import {
  WhatsAppShareControls,
  WhatsAppShareStatusBadge,
} from '../../../components/admin/WhatsAppShareControls';

function Label({ children }: { children: React.ReactNode }) {
  return <label className="mb-1 block text-xs font-semibold text-stone-700">{children}</label>;
}

interface RegistrationResult {
  booking: {
    _id: string;
    bookingReference: string;
    primaryContact: { fullName: string; mobile: string };
    totalTickets: number;
    subtotalAmount: number;
    discountAmount: number;
    finalAmount: number;
    promoCode?: string;
    status: string;
    whatsappShareStatus?: 'NOT_SENT' | 'SENT';
  };
  payment?: {
    _id: string;
    merchantTransactionId: string;
    status: string;
    amount: number;
  } | null;
  ticket?: {
    _id: string;
    ticketId: string;
    secureReference: string;
    groupSize?: number;
    status: string;
  } | null;
}

function normalizeMobileInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('91')) {
    return digits.slice(-10);
  }
  return digits.slice(0, 10);
}

export function AdminRegisterPage() {
  const queryClient = useQueryClient();

  const { data: ticketTypes = [], refetch: refetchTicketTypes } = useQuery({
    queryKey: ['admin-ticket-types'],
    queryFn: async () => (await api.get('/ticket-types')).data.data as Array<Record<string, unknown>>,
  });

  const { data: eventConfig } = useQuery({
    queryKey: ['public-event'],
    queryFn: async () => (await api.get('/event/public')).data.data,
  });

  const [ticketTypeId, setTicketTypeId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState<{ code: string; discountAmount: number } | null>(null);
  const [applyingPromo, setApplyingPromo] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<'PAID' | 'PENDING_PAYMENT'>('PAID');
  const [submitting, setSubmitting] = useState(false);
  const [confirmingPayment, setConfirmingPayment] = useState(false);
  const [result, setResult] = useState<RegistrationResult | null>(null);

  useEffect(() => {
    if (!ticketTypeId && ticketTypes.length > 0) {
      const firstAvailable =
        ticketTypes.find((t) => {
          const rem =
            t.availableQuantity !== undefined
              ? Number(t.availableQuantity)
              : Number(t.capacity) - Number(t.soldQuantity) - Number(t.reservedQuantity);
          return rem > 0;
        }) ?? ticketTypes[0];
      if (firstAvailable) {
        setTicketTypeId(String(firstAvailable.id || firstAvailable._id));
      }
    }
  }, [ticketTypes, ticketTypeId]);

  const selectedTicketType = ticketTypes.find(
    (t) => String(t.id || t._id) === ticketTypeId,
  );
  const availableSeats = selectedTicketType
    ? Math.max(
        0,
        selectedTicketType.availableQuantity !== undefined
          ? Number(selectedTicketType.availableQuantity)
          : Number(selectedTicketType.capacity) -
              Number(selectedTicketType.soldQuantity) -
              Number(selectedTicketType.reservedQuantity),
      )
    : 0;
  const unitPrice = selectedTicketType ? Number(selectedTicketType.price) : 0;
  const estimatedSubtotal = unitPrice * quantity;
  const discountAmount = appliedPromo ? Math.min(estimatedSubtotal, appliedPromo.discountAmount) : 0;
  const estimatedTotal = Math.max(0, estimatedSubtotal - discountAmount);

  // Clear applied promo preview when category/quantity/code changes
  useEffect(() => {
    if (appliedPromo && appliedPromo.code !== promoCode.trim().toUpperCase()) {
      setAppliedPromo(null);
    }
  }, [promoCode, appliedPromo]);

  const handleValidatePromo = async () => {
    if (!promoCode.trim() || !ticketTypeId) return;
    setApplyingPromo(true);
    try {
      const cleanedMobile = normalizeMobileInput(mobile);
      const res = await api.post('/promo-codes/validate', {
        code: promoCode.trim().toUpperCase(),
        items: [{ ticketTypeId, quantity }],
        ...(cleanedMobile ? { userMobile: cleanedMobile } : {}),
      });
      setAppliedPromo({
        code: String(res.data.data.code),
        discountAmount: Number(res.data.data.discountAmount || 0),
      });
      toast.success(`Promo ${res.data.data.code} applied (-${formatCurrency(Number(res.data.data.discountAmount || 0))})`);
    } catch (err) {
      setAppliedPromo(null);
      toast.error(err instanceof Error ? err.message : 'Invalid promo code');
    } finally {
      setApplyingPromo(false);
    }
  };

  const resetForm = () => {
    setQuantity(1);
    setFullName('');
    setMobile('');
    setPromoCode('');
    setAppliedPromo(null);
    setPaymentStatus('PAID');
    setResult(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticketTypeId) {
      toast.error('Please select a ticket category');
      return;
    }

    const cleanedMobile = normalizeMobileInput(mobile);
    if (!/^[6-9]\d{9}$/.test(cleanedMobile)) {
      toast.error('Enter a valid 10-digit WhatsApp number');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post('/bookings/admin', {
        items: [{ ticketTypeId, quantity }],
        primaryContact: {
          fullName: fullName.trim(),
          mobile: cleanedMobile,
        },
        paymentStatus,
        ...(promoCode.trim() ? { promoCode: promoCode.trim().toUpperCase() } : {}),
        whatsappOptIn: true,
      });

      setResult(res.data.data);
      toast.success(
        paymentStatus === 'PAID'
          ? 'Participant registered and ticket issued!'
          : 'Participant registered with Pending Payment.',
      );
      refetchTicketTypes();
      queryClient.invalidateQueries({ queryKey: ['admin-bookings'] });
      queryClient.invalidateQueries({ queryKey: ['admin-whatsapp-share'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Admin registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPendingPayment = async () => {
    if (!result?.booking?._id) return;
    setConfirmingPayment(true);
    try {
      const res = await api.post(`/bookings/${result.booking._id}/confirm-payment`, {});
      setResult(res.data.data);
      toast.success('Payment confirmed! Ticket issued and ready to share on WhatsApp.');
      refetchTicketTypes();
      queryClient.invalidateQueries({ queryKey: ['admin-bookings'] });
      queryClient.invalidateQueries({ queryKey: ['admin-whatsapp-share'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Payment confirmation failed');
    } finally {
      setConfirmingPayment(false);
    }
  };

  const registrationSuspended = eventConfig?.operations?.registrationOpen === false;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Admin Participant Registration</h2>
          <p className="text-xs text-stone-600">
            Select a ticket category configured in Ticket Categories, enter participant details, confirm payment status, and share on WhatsApp.
          </p>
        </div>
        <div
          className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold ${
            registrationSuspended
              ? 'border-red-300 bg-red-50 text-red-800'
              : 'border-emerald-300 bg-emerald-50 text-emerald-800'
          }`}
        >
          {registrationSuspended ? (
            <>
              <AlertTriangle className="h-3.5 w-3.5" />
              Public Registrations Suspended (Admin Active)
            </>
          ) : (
            <>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Public Registrations: Open
            </>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="p-6 lg:col-span-7">
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-stone-700">
                    Ticket Category Selection *
                  </label>
                  <Link
                    to="/admin/ticket-types"
                    className="text-[11px] font-semibold text-amber-800 hover:underline"
                  >
                    Manage Ticket Categories →
                  </Link>
                </div>
                <Select
                  value={ticketTypeId}
                  onChange={(e) => {
                    setTicketTypeId(e.target.value);
                    setAppliedPromo(null);
                  }}
                  required
                >
                  <option value="">Select category from Ticket Categories...</option>
                  {ticketTypes.map((tt) => {
                    const id = String(tt.id || tt._id);
                    const rem =
                      tt.availableQuantity !== undefined
                        ? Number(tt.availableQuantity)
                        : Math.max(
                            0,
                            Number(tt.capacity) - Number(tt.soldQuantity) - Number(tt.reservedQuantity),
                          );
                    return (
                      <option key={id} value={id}>
                        {String(tt.name)} ({String(tt.code)}) — {formatCurrency(Number(tt.price))} • {rem} left
                        {tt.isActive === false ? ' [Inactive]' : ''}
                      </option>
                    );
                  })}
                </Select>
              </div>
              <div>
                <Label>Pass Quantity *</Label>
                <Input
                  type="number"
                  min={1}
                  max={Math.max(1, Math.min(50, availableSeats))}
                  value={quantity}
                  onChange={(e) => {
                    setQuantity(Math.max(1, Number(e.target.value) || 1));
                    setAppliedPromo(null);
                  }}
                  required
                />
                <p className="mt-1 text-[11px] text-stone-500">{availableSeats} seats left</p>
              </div>
            </div>

            {selectedTicketType && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-stone-700">
                <div>
                  <span className="font-bold text-stone-900">
                    {String(selectedTicketType.name)}
                  </span>{' '}
                  <span className="font-mono text-[11px] text-stone-500">
                    ({String(selectedTicketType.code)})
                  </span>
                  {selectedTicketType.description ? (
                    <span className="ml-2 text-stone-600">
                      — {String(selectedTicketType.description)}
                    </span>
                  ) : null}
                </div>
                <div className="font-bold text-amber-900">
                  {formatCurrency(unitPrice)} / pass
                </div>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Name *</Label>
                <Input
                  placeholder="Participant full name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </div>
              <div>
                <Label>WhatsApp Number *</Label>
                <Input
                  type="tel"
                  placeholder="10-digit WhatsApp mobile"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  required
                />
              </div>
            </div>

            <div>
              <Label>Promo Code (Optional)</Label>
              <div className="flex gap-2">
                <Input
                  placeholder="e.g. SANATANAM10"
                  value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={!promoCode.trim() || applyingPromo}
                  onClick={handleValidatePromo}
                >
                  <Tag className="h-4 w-4" />
                  {applyingPromo ? 'Checking...' : 'Apply'}
                </Button>
              </div>
              {appliedPromo && (
                <p className="mt-1 text-xs font-semibold text-emerald-700">
                  Applied {appliedPromo.code}: -{formatCurrency(appliedPromo.discountAmount)}
                </p>
              )}
            </div>

            <div>
              <Label>Payment Confirmation *</Label>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setPaymentStatus('PAID')}
                  className={`flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition ${
                    paymentStatus === 'PAID'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                      : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  <CheckCircle2
                    className={`mt-0.5 h-5 w-5 shrink-0 ${
                      paymentStatus === 'PAID' ? 'text-emerald-600' : 'text-stone-400'
                    }`}
                  />
                  <div>
                    <div className="text-sm font-bold">Paid</div>
                    <div className="text-xs opacity-80">
                      Issue QR pass immediately &amp; share on WhatsApp.
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentStatus('PENDING_PAYMENT')}
                  className={`flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition ${
                    paymentStatus === 'PENDING_PAYMENT'
                      ? 'border-amber-600 bg-amber-50 text-amber-950'
                      : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  <Clock
                    className={`mt-0.5 h-5 w-5 shrink-0 ${
                      paymentStatus === 'PENDING_PAYMENT' ? 'text-amber-600' : 'text-stone-400'
                    }`}
                  />
                  <div>
                    <div className="text-sm font-bold">Not Paid (Pending)</div>
                    <div className="text-xs opacity-80">
                      Save registration now and confirm payment later.
                    </div>
                  </div>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3">
              <div>
                <div className="text-xs font-medium text-stone-500">Total Payable</div>
                <div className="text-lg font-extrabold text-stone-900">
                  {formatCurrency(estimatedTotal)}
                  {discountAmount > 0 && (
                    <span className="ml-2 text-xs font-semibold text-emerald-700">
                      (Saved {formatCurrency(discountAmount)})
                    </span>
                  )}
                </div>
              </div>
              <Button type="submit" size="lg" disabled={submitting || availableSeats < quantity}>
                <UserPlus className="h-4 w-4" />
                {submitting
                  ? 'Submitting...'
                  : paymentStatus === 'PAID'
                    ? 'Register & Issue Ticket'
                    : 'Register as Not Paid'}
              </Button>
            </div>
          </form>
        </Card>

        <Card className="p-6 lg:col-span-5">
          {!result ? (
            <div className="flex h-full flex-col items-center justify-center py-10 text-center text-stone-500">
              <Ticket className="h-10 w-10 text-amber-700/60" />
              <h3 className="mt-3 text-base font-bold text-stone-900">
                Ticket &amp; WhatsApp Share Panel
              </h3>
              <p className="mt-1 max-w-xs text-xs">
                Once registered, booking status, payment confirmation, and WhatsApp ticket share options appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    Booking Reference
                  </div>
                  <div className="font-mono text-xl font-black text-stone-900">
                    {result.booking.bookingReference}
                  </div>
                </div>
                <StatusBadge status={result.booking.status} />
              </div>

              <div className="space-y-1.5 rounded-xl bg-stone-50 p-3.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-stone-500">Name</span>
                  <span className="font-bold text-stone-900">
                    {result.booking.primaryContact.fullName}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-stone-500">WhatsApp Number</span>
                  <span className="font-mono font-semibold text-stone-800">
                    {result.booking.primaryContact.mobile}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-stone-500">Pass Quantity</span>
                  <span className="font-semibold text-stone-900">
                    {result.booking.totalTickets} Pass(es)
                  </span>
                </div>
                {result.booking.promoCode && (
                  <div className="flex justify-between">
                    <span className="text-stone-500">Promo Applied</span>
                    <span className="font-mono font-semibold text-emerald-700">
                      {result.booking.promoCode} (-{formatCurrency(result.booking.discountAmount)})
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-stone-500">Amount</span>
                  <span className="font-bold text-stone-900">
                    {formatCurrency(result.booking.finalAmount)}
                  </span>
                </div>
              </div>

              {result.booking.status !== 'PAID' ? (
                <div className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-4">
                  <div className="flex items-start gap-2 text-amber-950">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="text-xs">
                      <div className="font-bold">Payment Not Confirmed Yet</div>
                      <p className="mt-0.5 opacity-90">
                        Click below once payment is received to generate the QR ticket and share on WhatsApp.
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    className="w-full"
                    disabled={confirmingPayment}
                    onClick={handleConfirmPendingPayment}
                  >
                    <CreditCard className="h-4 w-4" />
                    {confirmingPayment ? 'Confirming Payment...' : 'Confirm Payment & Issue Ticket'}
                  </Button>
                </div>
              ) : (
                <div className="space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs">
                      <span className="font-bold text-emerald-900">Ticket Issued: </span>
                      <span className="font-mono font-bold text-emerald-800">
                        {result.ticket?.ticketId || 'Issued'}
                      </span>
                    </div>
                    <WhatsAppShareStatusBadge status={result.booking.whatsappShareStatus} />
                  </div>

                  {result.ticket?.secureReference && (
                    <div>
                      <a
                        href={`/ticket/${result.ticket.secureReference}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 hover:underline"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open Public QR Ticket Pass
                      </a>
                    </div>
                  )}

                  <div className="pt-1">
                    <div className="mb-2 text-xs font-bold text-stone-700">
                      Share Ticket on WhatsApp
                    </div>
                    <WhatsAppShareControls
                      bookingId={result.booking._id}
                      participantName={result.booking.primaryContact.fullName}
                      mobile={result.booking.primaryContact.mobile}
                      bookingReference={result.booking.bookingReference}
                      ticketId={result.ticket?.ticketId}
                      secureReference={result.ticket?.secureReference}
                      groupSize={result.booking.totalTickets}
                      whatsappShareStatus={result.booking.whatsappShareStatus}
                      onStatusUpdated={() =>
                        setResult((prev) =>
                          prev
                            ? {
                                ...prev,
                                booking: {
                                  ...prev.booking,
                                  whatsappShareStatus:
                                    prev.booking.whatsappShareStatus === 'SENT' ? 'NOT_SENT' : 'SENT',
                                },
                              }
                            : prev,
                        )
                      }
                    />
                  </div>
                </div>
              )}

              <Button type="button" variant="outline" className="w-full" onClick={resetForm}>
                <RefreshCw className="h-4 w-4" /> Register Another Participant
              </Button>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

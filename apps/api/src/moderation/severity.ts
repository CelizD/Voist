import { ReportReason, ReportSeverity } from '@prisma/client';

/**
 * Severidad según el motivo (Plan Maestro, «Moderación proactiva»): crítico se oculta de inmediato; alto se
 * oculta y se revisa en menos de 12 h; medio es spam, se revisa en 48 h; bajo suele ser un motivo mal elegido.
 */
const BY_REASON: Record<ReportReason, ReportSeverity> = {
  ILLEGAL: 'CRITICAL', VIOLENCE: 'CRITICAL', SELF_HARM: 'CRITICAL',
  HARASSMENT: 'HIGH', HATE: 'HIGH', SEXUAL: 'HIGH',
  SPAM: 'MEDIUM',
  OTHER: 'LOW',
};
export const severityOf = (reason: ReportReason): ReportSeverity => BY_REASON[reason];

const HOUR = 3_600_000;
export const SLA_MS: Record<ReportSeverity, number> = { CRITICAL: HOUR, HIGH: 12 * HOUR, MEDIUM: 48 * HOUR, LOW: 7 * 24 * HOUR };
export const dueAtFor = (severity: ReportSeverity, from = new Date()) => new Date(from.getTime() + SLA_MS[severity]);

/** Con tantas personas distintas denunciando por un motivo grave (HIGH) se oculta sin esperar a nadie. */
export const HIDE_AFTER_HIGH_REPORTERS = 2;

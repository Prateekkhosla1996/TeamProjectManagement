import { z } from "zod";

// One-time email codes for sign-in and sign-up.
export const OTP_LENGTH = 6;
export const OTP_TTL_MINUTES = 10;
export const verifyCodeSchema = z.object({
  challenge: z.string().min(20).max(100),
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
});
export const resendCodeSchema = z.object({ challenge: z.string().min(20).max(100) });

/** Returned by sign-in and sign-up when an emailed code is needed to finish. */
export interface OtpChallenge {
  otpRequired: true;
  challenge: string;
  /** Masked, e.g. "pr***@example.com". */
  email: string;
  expiresInMinutes: number;
  /** Local development only. */
  devCode?: string;
}

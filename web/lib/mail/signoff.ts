/**
 * How a person ends their emails, from their profile: their own "Email Sign-Off" wording when they
 * wrote one, else Name / Title / Company / Phone, each line only when it is filled in. Every AI that
 * writes mail on someone's behalf signs with exactly this, never a placeholder.
 */
export type SignerProfile = { full_name?: string | null; job_title?: string | null; phone?: string | null; signature?: string | null } | null | undefined;

export function signOffFor(p: SignerProfile, company?: string | null): string {
  const own = String(p?.signature || '').trim();
  if (own) return own;
  return [p?.full_name, p?.job_title, company, p?.phone].map((s) => String(s || '').trim()).filter(Boolean).join('\n');
}

/** The instruction every email-writing prompt carries. */
export function signOffRule(signOff: string): string {
  return signOff
    ? `End the email with this sign-off, exactly as written (line breaks included), after a closing such as "Regards," only if the sign-off does not already start with one. Never add a placeholder like [Your Name]:\n${signOff}`
    : 'End the email with a short closing and no name. Never add a placeholder like [Your Name].';
}

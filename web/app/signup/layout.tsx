import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Start a workspace', description: 'Set up a Bloomgard CMA workspace for your sales team: quotes, inbox and follow-ups with an AI agent.', alternates: { canonical: '/signup' } };

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return children;
}

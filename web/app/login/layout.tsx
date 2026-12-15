import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Sign in', description: 'Sign in to your Bloomgard CMA workspace.', alternates: { canonical: '/login' } };

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}

import type { Metadata } from 'next';

// Private: a signed-in workspace or a client's own quote link. Never in search results.
export const metadata: Metadata = { robots: { index: false, follow: false, googleBot: { index: false, follow: false } } };

export default function PrivateLayout({ children }: { children: React.ReactNode }) {
  return children;
}

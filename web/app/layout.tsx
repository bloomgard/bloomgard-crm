import "./globals.css"; // <--- THIS LINE IS MANDATORY
import type { Metadata } from "next";
import { SITE_URL, SITE_NAME, SITE_TITLE, SITE_DESCRIPTION, FAQS } from "@/lib/site";
import { Instrument_Serif, Geist, Geist_Mono } from "next/font/google";

// Jaali design-system typography, exposed as CSS variables for the whole app.
const display = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-display" });
const sans = Geist({ subsets: ["latin"], variable: "--font-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: ['AI sales desk', 'quotation software', 'quote management', 'CRM for manufacturers', 'B2B sales CRM India', 'AI email replies', 'sales follow-up automation', 'price list', 'Bloomgard'],
  alternates: { canonical: '/' },
  openGraph: { type: 'website', url: SITE_URL, siteName: SITE_NAME, title: SITE_TITLE, description: SITE_DESCRIPTION, locale: 'en_IN', images: [{ url: '/brand/app-512.png', width: 512, height: 512, alt: SITE_NAME }] },
  twitter: { card: 'summary', title: SITE_TITLE, description: SITE_DESCRIPTION, images: ['/brand/app-512.png'] },
  robots: { index: true, follow: true, googleBot: { index: true, follow: true, 'max-snippet': -1, 'max-image-preview': 'large' } },
  ...(process.env.GOOGLE_SITE_VERIFICATION ? { verification: { google: process.env.GOOGLE_SITE_VERIFICATION } } : {}),
};

// what the product is, for search engines and AI assistants (schema.org)
const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'Organization', '@id': `${SITE_URL}/#org`, name: 'Bloomgard', url: SITE_URL, logo: `${SITE_URL}/brand/app-512.png` },
    { '@type': 'WebSite', '@id': `${SITE_URL}/#site`, name: SITE_NAME, url: SITE_URL, publisher: { '@id': `${SITE_URL}/#org` } },
    { '@type': 'SoftwareApplication', name: SITE_NAME, url: SITE_URL, applicationCategory: 'BusinessApplication', operatingSystem: 'Web, Android, iOS', description: SITE_DESCRIPTION, publisher: { '@id': `${SITE_URL}/#org` }, offers: { '@type': 'Offer', availability: 'https://schema.org/InStock', priceSpecification: { '@type': 'PriceSpecification', priceCurrency: 'INR', description: 'Priced to your team size; contact sales' } } },
    { '@type': 'FAQPage', mainEntity: FAQS.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body className="antialiased bg-white text-black">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
        {children}
      </body>
    </html>
  );
}
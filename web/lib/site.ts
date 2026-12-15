/** The public address search engines and AI assistants should know CMA by. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://cma.bloomgard.co').replace(/\/+$/, '');
export const SITE_NAME = 'Bloomgard CMA';
export const SITE_TITLE = 'Bloomgard CMA: AI sales desk for quotations, inbox and follow-ups';
export const SITE_DESCRIPTION = 'Bloomgard CMA runs quotations, the sales inbox and follow-ups in one workspace, with an AI agent that reads every client email, drafts the reply and the quote from your own catalogue and price lists, and waits for your OK. Built for B2B manufacturers and distributors in India.';

/** The landing page's questions, also given to search engines as an FAQ. */
export const FAQS = [
  { q: "Does the AI send emails on its own?", a: "No. Replies to inbound client emails are saved as drafts for you to read, edit and send. Follow-up emails go out only when you approve them." },
  { q: "What happens if a client asks about a product we do not list?", a: "The draft says you will confirm and follow up. Bloomgard AI is told to use only the codes, names, units and rates in your Master Data, and never to guess." },
  { q: "Can we load our catalogue from Excel?", a: "Yes. Upload a sheet, map each column to a field, and Bloomgard builds the code, name, unit and rate links for you. You can edit any cell afterwards." },
  { q: "Where do client replies arrive?", a: "At an inbound address for your workspace, and optionally one per person. Forward from your own mailbox or use it as the reply-to on quotes." },
  { q: "Who can see what?", a: "Agents see their own quotes and threads. Managers and admins see the whole pipeline. Each workspace's data is separated at database level." },
  { q: "How do we get started?", a: "Contact us and we will set up a workspace, verify your sending domain, and load your catalogue with you." },
];

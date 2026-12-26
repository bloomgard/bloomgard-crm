"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FAQS } from "@/lib/site";
import {
  Bell, Bot, Check, ChevronDown, Clock, Copy, Database, FileText, Folder, House,
  Inbox, Magnet, Mail, Moon, ShieldCheck, Sun, X,
} from "lucide-react";
import styles from "./landing.module.css";
import BrandLockup from '@/components/BrandLockup';


const CONTACT_EMAIL = "support@bloomgard.co";
const PREWRITTEN_BODY =
  "Hello%20Bloomgard%20Team%2C%0A%0AI%20am%20interested%20in%20upgrading%20my%20operational%20infrastructure.%20Please%20reach%20out%20to%20discuss%20implementation%20and%20details.%0A%0AThank%20you%2C%0A%5BYour%20Name%5D";

/* ───────────────────────── Content ───────────────────────── */
const PILLARS = [
  { icon: FileText, title: "Quotations", text: "Build quotes from fields you define, revise them as Rev-1, Rev-2, and send a PDF in your own template." },
  { icon: Database, title: "Master data", text: "Your catalogue as a spreadsheet. Import from Excel, link code to name to unit to rate, and let one choice fill the line." },
  { icon: Inbox, title: "Inbox", text: "Every client reply is filed against its quote by the QN number. Star, sort and answer without leaving Bloomgard." },
  { icon: Bell, title: "Follow-ups", text: "Quiet quotes surface hottest first. Search by client, set how many days count as quiet, and approve a follow-up." },
  { icon: Magnet, title: "Lead capture", text: "Turn an enquiry email into a quotation in one click, with the line items already matched to your catalogue." },
  { icon: Bot, title: "Bloomgard AI", text: "Ask about your pipeline, inbox and catalogue in plain English. Answers come from your own records." },
];

const STEPS = [
  { t: "Capture", d: "A client replies to your quote. It reaches the workspace through your own inbound address and is filed against the right quote by its QN number." },
  { t: "Read", d: "Bloomgard AI summarises the email and pulls out the client and each line item, resolving products against your Master Data." },
  { t: "Draft", d: "A reply is written from your catalogue, your tone settings and your team's recent replies, and signed with your name and title." },
  { t: "Approve", d: "You read it, edit it, and press Send reply. It goes from your workspace address on the same thread, and is logged to the quote." },
  { t: "Sort", d: "The thread moves from Incoming to Outgoing. Quotes that go quiet reappear under Pending follow-ups, hottest first." },
];

const FEATURES = [
  {
    title: "Quotations", sub: "From first line to PDF",
    items: [
      "Field Configurator: your sections, fields and calculations",
      "Revisions numbered Rev-1, Rev-2 and so on",
      "Quote PDF from your own HTML template and logo",
      "Email quotes with attachments from your domain",
      "Pipeline statuses you name yourself",
      "Docs library of every generated quote",
    ],
  },
  {
    title: "Master data", sub: "One catalogue, no re-typing",
    items: [
      "Excel-style grid with inline editing",
      "Import from Excel with column mapping",
      "Parent-to-child links: code, name, unit, rate",
      "Dropdowns in the quote form fed from the grid",
      "Plain-English notes the AI reads per field",
      "Values captured automatically from your quotes",
    ],
  },
  {
    title: "Email", sub: "Capture, read, draft",
    items: [
      "Inbound address for the workspace, and one per person",
      "Replies filed against quotes by QN number",
      "Inbox with read, star and delete",
      "AI summary and extracted quote for every email",
      "Reply drafts grounded in Master Data",
      "Send from your own verified domain",
    ],
  },
  {
    title: "Follow-ups", sub: "Nothing quietly goes cold",
    items: [
      "Pending, Incoming and Outgoing tabs",
      "Hot, warm and cold by days since contact",
      "Search by quote number or client",
      "Days-quiet filter you control",
      "Approve an AI follow-up with one click",
      "Every message logged to the quote",
    ],
  },
  {
    title: "AI controls", sub: "You set the voice",
    items: [
      "Tone, English level and urgency settings",
      "Standing instructions the AI must follow",
      "Routing rules for topics that need a colleague",
      "Your name, title and sign-off on every draft",
      "Replies are drafted, never sent for you",
      "Token and email usage tracked per workspace",
    ],
  },
  {
    title: "Teams and admin", sub: "Built for more than one person",
    items: [
      "Agent, manager and admin roles",
      "Managers see the whole pipeline, agents their own",
      "Invite teammates from Settings",
      "Workspace data isolated by row-level security",
      "Dashboard with charts across the pipeline",
      "Day and Night themes",
    ],
  },
];

const AI_GUARDS = [
  { t: "Never sent on its own", d: "Replies to client emails arrive as drafts. The send button is always pressed by a person." },
  { t: "Only what is in your catalogue", d: "If a product is not in Master Data, the draft says you will confirm. It does not invent one." },
  { t: "Writes as you", d: "Your name, title and sign-off, with the tone your team already uses. No placeholder brackets to clean up." },
];

const STANDARD = [
  "Unlimited quote PDFs",
  "Pipeline tracking across the team",
  "Master Data grid and Excel import",
  "Inbox with inbound capture",
  "Dashboards for managers and agents",
  "Day and Night themes",
];

const WITH_AI = [
  "Everything in Standard",
  "AI summary and extracted quote for every email",
  "Reply drafts grounded in your Master Data",
  "AI follow-ups, sent when you approve",
  "Quote from an enquiry email in one click",
  "Bloomgard AI: ask your records questions",
];



const PLANS = [
  { name: "Standard", sub: "The workspace", text: "Quotations, Master Data, inbox and dashboards for the whole team.", items: STANDARD, ai: false },
  { name: "Bloomgard AI", sub: "With the AI core", text: "Everything in Standard, plus an assistant that reads the inbox and drafts for you.", items: WITH_AI, ai: true },
];

/* The sample screens */
const SIDEBAR = [
  { icon: House, label: "Home" }, { icon: FileText, label: "Quotes", n: "21" }, { icon: Inbox, label: "Inbox", n: "2" },
  { icon: Clock, label: "Follow ups", n: "3" }, { icon: ShieldCheck, label: "Permissions" }, { icon: Magnet, label: "Lead Gen" }, { icon: Folder, label: "Docs" },
];
const MAILS = [
  { who: "Ramesh Iyer", when: "4:20 pm", text: "Rate for BX-CORR-A4", waiting: true },
  { who: "Priya Nair", when: "2:05 pm", text: "PO for QN-2026-011", waiting: true },
  { who: "Delta Buildmart", when: "Yesterday", text: "Thank you, received", waiting: false },
  { who: "Apex Packaging", when: "Tuesday", text: "Revised drawing attached", waiting: false },
];
const QUIET = [
  { who: "Apex Packaging", qn: "QN-2026-021", days: 2, temp: "Hot", amount: "₹6,98,250" },
  { who: "Delta Buildmart", qn: "QN-2026-017", days: 8, temp: "Warm", amount: "₹2,74,050" },
  { who: "Northgate Logistics", qn: "QN-2026-009", days: 19, temp: "Cold", amount: "₹1,12,400" },
];

type Theme = "system" | "light" | "dark";

/* ───────────────────────── Page ───────────────────────── */
/**
 * Like Gmail: a device that is already signed in goes straight to the workspace; only visitors see this page.
 * Supabase keeps the session in localStorage, so this runs in the browser. The inline copy executes while the
 * HTML is still being parsed (before the landing page paints); the effect below covers client-side navigation.
 */
const hasStoredSession = () => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      if (!/^sb-.+-auth-token$/.test(k)) continue;
      const v = JSON.parse(localStorage.getItem(k) || "null");
      if (v && (v.refresh_token || v.currentSession?.refresh_token)) return true;
    }
  } catch { /* storage blocked: treat as signed out */ }
  return false;
};
const SIGNED_IN_REDIRECT = `(function(){try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i)||"";if(!/^sb-.+-auth-token$/.test(k))continue;var v=JSON.parse(localStorage.getItem(k)||"null");if(v&&(v.refresh_token||(v.currentSession&&v.currentSession.refresh_token))){document.documentElement.style.visibility="hidden";location.replace("/dashboard");return;}}}catch(e){}})();`;

const AGENT_POWERS = [
  { t: "Answers from your data", d: "Reads quotes, clients, emails and the catalogue, and shows which tools it used.", q: "Which pending quotes over ₹50,000 went quiet this month?" },
  { t: "Acts, with your OK", d: "Sends email, creates quotes, edits prices and moves statuses. Every change waits on a card and is re-checked on the server.", q: "Reply to Priya with the revised rate." },
  { t: "Builds your workspace", d: "Adds modules, fields and log modules to the quote form, and adds teammates with a generated password.", q: "Create an Action log with Call, Visit and Meeting." },
  { t: "Charts and exports", d: "Draws charts from live numbers and hands you CSV or Excel files in the chat.", q: "Export October's Approved quotes to Excel." },
  { t: "Reads your spreadsheets", d: "Upload a price list: it matches columns by their values, orders the chain, and asks when unsure.", q: "Import this sheet into the catalogue." },
  { t: "Connects your domain", d: "Registers your email domain, lists every DNS record, checks them live and tells you what is missing.", q: "Which DNS records am I still missing?" },
];

export default function BloomgardLanding() {
  const router = useRouter();
  const [showContact, setShowContact] = useState(false);
  const [copied, setCopied] = useState(false);
  const [theme, setTheme] = useState<Theme>("system");
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    if (hasStoredSession()) router.replace("/dashboard");
  }, [router]);

  // The Android (Capacitor) shell opens the app straight to the sign-in screen.
  useEffect(() => {
    const w = window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } };
    const native =
      !!w.Capacitor?.isNativePlatform?.() ||
      window.origin.includes("capacitor") ||
      (window.location.hostname === "localhost" && /;\s*wv\)/.test(navigator.userAgent));
    if (native) router.replace("/login");
  }, [router]);

  // Theme: follow the system until the visitor picks one.
  useEffect(() => {
    try {
      const saved = localStorage.getItem("bg-landing-theme") as Theme | null;
      if (saved === "light" || saved === "dark") setTheme(saved);
    } catch { /* storage unavailable */ }
  }, []);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setIsDark(theme === "dark" || (theme === "system" && mq.matches));
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [theme]);
  const toggleTheme = () => {
    const next: Theme = isDark ? "light" : "dark";
    setTheme(next);
    try { localStorage.setItem("bg-landing-theme", next); } catch { /* ignore */ }
  };

  // Smooth anchors, unless the visitor prefers reduced motion.
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return;
    const el = document.documentElement;
    const prev = el.style.scrollBehavior;
    el.style.scrollBehavior = "smooth";
    return () => { el.style.scrollBehavior = prev; };
  }, []);

  // Escape closes dialogs.
  useEffect(() => {
    if (!showContact) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowContact(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showContact]);

  const copyEmail = async () => {
    try { await navigator.clipboard.writeText(CONTACT_EMAIL); } catch { /* ignore */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const openContact = () => setShowContact(true);

  return (
    <>
    <script dangerouslySetInnerHTML={{ __html: SIGNED_IN_REDIRECT }} suppressHydrationWarning />
    <div className={styles.root} data-theme={theme === "system" ? undefined : theme}>
      <a href="#main" className={styles.skip}>Skip to content</a>

      <header className={styles.nav}>
        <a href="#top" className={styles.brand} aria-label="Bloomgard, home"><BrandLockup height={27} /></a>
        <nav className={styles.navLinks} aria-label="Sections">
          <a href="#agent">AI agent</a>
          <a href="#platform">Platform</a>
          <a href="#email">Email and AI</a>
          <a href="#features">Features</a>
          <a href="#pricing">Pricing</a>
          <a href="#faq">Questions</a>
        </nav>
        <div className={styles.navActions}>
          <button type="button" className={`${styles.btn} ${styles.quiet} ${styles.icon}`} onClick={toggleTheme}
            aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}>
            {isDark ? <Sun /> : <Moon />}
          </button>
          <button type="button" className={`${styles.btn} ${styles.quiet}`} onClick={() => router.push("/login")}>Log in</button>
          <button type="button" className={`${styles.btn} ${styles.navDemo}`} onClick={openContact}>Book a demo</button>
        </div>
      </header>

      <main id="main" className={styles.main}>
        {/* Hero: the words on the ground, then the app as it looks */}
        <section id="top" className={styles.hero}>
          <h1 className={styles.h1}>Your sales desk, <em>run by AI.</em></h1>
          <div className={styles.heroSide}>
            <p className={styles.lede}>
              Bloomgard runs your quotations, inbox and follow-ups in one workspace, with an AI agent at its centre.
              Ask in plain words: it reads every quote, email and price, drafts the reply, builds the quote, and
              waits for your OK before anything changes.
            </p>
            <div className={styles.actions}>
              <button type="button" className={`${styles.btn} ${styles.large} ${styles.main1}`} onClick={() => router.push("/signup")}>Create your workspace</button>
              <button type="button" className={`${styles.btn} ${styles.large}`} onClick={openContact}>Book a demo</button>
            </div>
          </div>
        </section>

        <figure className={styles.app}>
          <div className={styles.appFrame} role="img" aria-label="Example of the Bloomgard inbox: a client asks for a rate and the AI has drafted a reply, not sent">
            <div className={styles.side}>
              {SIDEBAR.map(({ icon: Icon, label, n }) => (
                <span key={label} className={label === "Inbox" ? styles.on : undefined}><Icon />{label}{n && <i>{n}</i>}</span>
              ))}
            </div>
            <div className={`${styles.pane} ${styles.screen}`}>
              <div className={styles.bar}><p className={styles.screenTitle}><b>Inbox.</b> Two waiting on you</p><span className={styles.fakeBtn}>New message</span></div>
              <div className={styles.mail}>
                <div className={styles.mailList}>
                  {MAILS.map((m, i) => (
                    <div key={m.who} className={i === 0 ? styles.on : undefined}>
                      <p><b>{m.who}</b><span>{m.when}</span></p>
                      <p>{m.waiting && <i className={styles.dot} />}{m.text}</p>
                    </div>
                  ))}
                </div>
                <div className={styles.thread}>
                  <p className={styles.pair}><b>Ramesh Iyer</b><span>Northgate Logistics · QN-2026-014</span></p>
                  <p>Please confirm the rate for BX-CORR-A4 and your lead time for 4,000 pieces to Pune.</p>
                  <div className={styles.group}>
                    <p className={styles.pair}><b>AI suggested reply</b><span><i className={styles.dot} />Draft, not sent</span></p>
                    <p>
                      Hi Ramesh, BX-CORR-A4 (Corrugated Box A4, 305 × 215 × 250 mm) is ₹24.00 per piece. I will confirm the
                      lead time for 4,000 pieces to Pune and come back to you today.
                    </p>
                    <p className={styles.soft}>Asha Menon · Sales manager</p>
                    <div className={styles.fakeRow}><span className={styles.soft}>Rate from Master Data</span><span className={styles.fakeBtn}>Edit</span><span className={`${styles.fakeBtn} ${styles.fakeMain}`}>Send reply</span></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <figcaption>Sample data. In your workspace the rates, codes and sign-off are your own.</figcaption>
        </figure>

        {/* The AI agent */}
        <section id="agent" className={`${styles.pane} ${styles.section}`}>
          <div className={styles.head}>
            <h2 className={styles.h2}>Tell it what you need. <em>It does the work.</em></h2>
            <p>
              The AI agent is where Bloomgard opens: on a conversation, not a dashboard. It reads your whole workspace with
              tools you can see, and anything that changes data waits on a card for your OK.
            </p>
          </div>
          <div className={styles.agent}>
            <div className={`${styles.group} ${styles.chat}`} role="img" aria-label="Example: the agent preparing a status change and an email for approval">
              <p className={styles.said}>Mark QN-2026-014 approved and email Priya the PO confirmation.</p>
              <ul className={styles.did}><li><Check />Opened the quote</li><li><Check />Prepared the status change</li><li><Check />Drafted the email</li></ul>
              <div className={styles.card}>
                <p className={styles.pair}><b>Change quote status</b><span><i className={styles.dot} />Needs your OK</span></p>
                <p className={styles.kv}><span>Quote</span>QN-2026-014 · Apex Packaging</p>
                <p className={styles.kv}><span>Status</span>Quotation Given → Approved</p>
                <div className={styles.fakeRow}><span className={`${styles.fakeBtn} ${styles.fakeMain}`}>Confirm</span><span className={styles.fakeBtn}>Dismiss</span></div>
              </div>
              <p>Both are ready. Nothing changes until you confirm.</p>
            </div>
            <ul className={`${styles.rows} ${styles.two}`}>
              {AGENT_POWERS.map((p) => (
                <li key={p.t}><h3>{p.t}</h3><p>{p.d}</p><p className={styles.quote}>“{p.q}”</p></li>
              ))}
            </ul>
          </div>
        </section>

        {/* Platform: one pane per part */}
        <section id="platform" className={styles.open}>
          <div className={styles.head}>
            <h2 className={styles.h2}>One workspace. <em>The whole quote.</em></h2>
            <p>
              Most quotes live across a mailbox, a spreadsheet and a PDF folder. Bloomgard keeps the catalogue, the
              conversation and the follow-up in the same place, so nobody has to ask where it stands.
            </p>
          </div>
          <div className={styles.tiles}>
            {PILLARS.map(({ icon: Icon, title, text }) => (
              <div key={title} className={`${styles.pane} ${styles.tile}`}><Icon aria-hidden="true" /><h3>{title}</h3><p>{text}</p></div>
            ))}
          </div>
        </section>

        {/* Email and AI */}
        <section id="email" className={`${styles.pane} ${styles.section}`}>
          <div className={styles.head}>
            <h2 className={styles.h2}>Every email, <em>read and answered.</em></h2>
            <p>Five steps, in this order, for every client message. Two of them are yours.</p>
          </div>
          <div className={styles.halves}>
            <ol className={`${styles.rows} ${styles.steps}`}>
              {STEPS.map((s, i) => <li key={s.t}><span>{i + 1}</span><div><h3>{s.t}</h3><p>{s.d}</p></div></li>)}
            </ol>
            <div>
              <div className={styles.group} role="img" aria-label="Example of the Follow-ups screen with hot, warm and cold quotes">
                <div className={styles.seg}><span className={styles.on}>Pending 3</span><span>Incoming 2</span><span>Outgoing 5</span></div>
                <div className={styles.quiet3}>
                  {QUIET.map((f) => (
                    <div key={f.qn}>
                      <p className={styles.pair}><b>{f.who}</b><span className={styles.amount}>{f.amount}</span></p>
                      <p className={styles.pair}><span>{f.qn} · {f.days} days quiet</span><span>{f.temp === "Hot" && <i className={styles.dot} />}{f.temp}</span></p>
                    </div>
                  ))}
                </div>
              </div>
              <p className={styles.caption}>Sample data. Temperature is days since the last contact; an unanswered client reply is always hot.</p>
            </div>
          </div>
        </section>

        {/* How the AI behaves */}
        <section className={`${styles.pane} ${styles.section}`} aria-labelledby="band-title">
          <div className={styles.head}>
            <h2 id="band-title" className={styles.h2}>The AI drafts. <em>You decide.</em></h2>
            <p>Three rules it keeps in every workspace.</p>
          </div>
          <div className={styles.three}>
            {AI_GUARDS.map((g) => <div key={g.t} className={styles.group}><h3>{g.t}</h3><p>{g.d}</p></div>)}
          </div>
        </section>

        {/* Features */}
        <section id="features" className={`${styles.pane} ${styles.section}`}>
          <div className={styles.head}>
            <h2 className={styles.h2}>Features. <em>Everything in the workspace.</em></h2>
            <p>What you can use today, grouped by the job it does.</p>
          </div>
          <div className={styles.features}>
            {FEATURES.map((g) => (
              <div key={g.title}>
                <h3>{g.title}. <span>{g.sub}</span></h3>
                <ul className={styles.rows}>{g.items.map((it) => <li key={it}>{it}</li>)}</ul>
              </div>
            ))}
          </div>
        </section>

        {/* Plans */}
        <section id="pricing" className={styles.open}>
          <div className={styles.head}>
            <h2 className={styles.h2}>Two plans. <em>Priced to your team.</em></h2>
            <p>Tell us how many people quote and how many emails you handle. We will send a price, not a pricing page.</p>
          </div>
          <div className={styles.plans}>
            {PLANS.map((p) => (
              <div key={p.name} className={`${styles.pane} ${styles.plan}`}>
                <h3>{p.name}. <span>{p.sub}</span></h3>
                <p>{p.text}</p>
                <ul className={styles.rows}>{p.items.map((f) => <li key={f}><Check aria-hidden="true" />{f}</li>)}</ul>
                <button type="button" className={`${styles.btn} ${styles.large} ${p.ai ? styles.main1 : ""}`} onClick={openContact}>Contact sales</button>
              </div>
            ))}
          </div>
        </section>

        {/* Questions */}
        <section id="faq" className={`${styles.pane} ${styles.section} ${styles.faq}`}>
          <h2 className={styles.h2}>Questions. <em>Before you ask.</em></h2>
          <div className={styles.rows}>
            {FAQS.map((f) => (
              <details key={f.q}><summary>{f.q}<ChevronDown aria-hidden="true" /></summary><p>{f.a}</p></details>
            ))}
          </div>
        </section>

        <section className={`${styles.pane} ${styles.section} ${styles.last}`}>
          <h2 className={styles.h2}>See it <em>on your own emails.</em></h2>
          <div className={styles.actions}>
            <button type="button" className={`${styles.btn} ${styles.large} ${styles.main1}`} onClick={openContact}>Book a demo</button>
            <button type="button" className={`${styles.btn} ${styles.large}`} onClick={() => router.push("/login")}>Log in</button>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div>
          <BrandLockup height={20} />
          <p>Quotes, email and follow-ups for teams that quote for a living. Made in Mumbai.</p>
          <p>© Bloomgard 2026</p>
        </div>
        <div><h2>Product</h2><a href="#agent">AI agent</a><a href="#platform">Platform</a><a href="#email">Email and AI</a><a href="#features">Features</a><a href="#pricing">Plans</a></div>
        <div>
          <h2>Sign in</h2>
          <button type="button" onClick={() => router.push("/login")}>Log in</button>
          <button type="button" onClick={() => router.push("/signup")}>Create account</button>
        </div>
        <div><h2>Contact</h2><button type="button" onClick={openContact}>Book a demo</button><a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></div>
      </footer>

      {showContact && (
        <div className={styles.overlay} onMouseDown={(e) => { if (e.target === e.currentTarget) setShowContact(false); }}>
          <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="contact-title">
            <div className={styles.dialogHead}>
              <h2 id="contact-title">Contact sales</h2>
              <button type="button" className={`${styles.btn} ${styles.quiet} ${styles.icon}`} onClick={() => setShowContact(false)} aria-label="Close"><X /></button>
            </div>
            <p>Copy our address, or open a message in Gmail.</p>
            <p className={styles.group}>{CONTACT_EMAIL}</p>
            <div className={styles.actions}>
              <button type="button" className={`${styles.btn} ${styles.main1}`} onClick={copyEmail} autoFocus>
                {copied ? <><Check /> Copied</> : <><Copy /> Copy email address</>}
              </button>
              <a
                className={styles.btn}
                href={`https://mail.google.com/mail/?view=cm&fs=1&to=${CONTACT_EMAIL}&cc=anshag239@gmail.com&su=Bloomgard%20Enterprise%20Inquiry&body=${PREWRITTEN_BODY}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Mail /> Open in Gmail
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}

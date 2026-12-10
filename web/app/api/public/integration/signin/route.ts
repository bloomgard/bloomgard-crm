/** Where BeC-P's sign-in form checks passwords. Both values are public: every browser on the CMA has them. */
export async function GET() {
  return Response.json({ url: process.env.NEXT_PUBLIC_SUPABASE_URL || '', anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '' });
}

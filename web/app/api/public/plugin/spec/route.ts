import { appSpec } from '@/lib/platform/apps';

/** The fixed vocabulary a plugin manifest may use. Public: it holds nothing about any workspace. */
export async function GET() {
  return Response.json(await appSpec(), { headers: { 'Cache-Control': 'public, max-age=300' } });
}

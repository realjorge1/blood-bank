import { runtime as getRuntime, local } from '@/lib/data/runtime';

export async function GET(request: Request) {
  const secret = process.env['CRON_SECRET'];
  if (
    local ||
    !secret ||
    secret.length < 32 ||
    request.headers.get('authorization') !== 'Bearer ' + secret
  )
    return new Response(null, { status: 401 });
  try {
    const result = await (await getRuntime()).sweep();
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    process.stderr.write(
      'Expiry sweep failed. Check inventory and database connectivity immediately.\n',
    );
    return new Response(null, { status: 500 });
  }
}

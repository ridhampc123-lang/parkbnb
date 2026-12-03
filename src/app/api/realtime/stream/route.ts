import { getServerSession } from '@/lib/auth/session';
import { canUserReceiveEvent, realtimeBus } from '@/lib/realtime/event-bus';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const session = await getServerSession();
  const userId = session.isAuthenticated && session.user ? session.user.id : null;
  const role = session.isAuthenticated ? session.role : 'guest';

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      // Send initial connection payload with current bus revision
      safeEnqueue(
        `event: connected\ndata: ${JSON.stringify({
          revision: realtimeBus.getRevision(),
          authenticated: Boolean(userId),
          role,
        })}\n\n`
      );

      const unsubscribe = realtimeBus.subscribe((event) => {
        if (!canUserReceiveEvent(event, userId, role)) return;
        safeEnqueue(`event: update\ndata: ${JSON.stringify(event)}\n\n`);
      });

      const heartbeat = setInterval(() => {
        safeEnqueue(`: keepalive ${Date.now()}\n\n`);
      }, 25_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Ignore already closed stream
        }
      };

      request.signal.addEventListener('abort', cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

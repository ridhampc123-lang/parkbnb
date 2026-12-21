import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { canUserReceiveEvent, realtimeBus } from '@/lib/realtime/event-bus';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Single shared maintenance watcher across all connected SSE clients in this Node instance
// (replaces one setInterval(getMaintenanceState, 3_000) per open browser tab).
type MaintenanceWatcherListener = (chunk: string) => void;
const maintListeners = new Set<MaintenanceWatcherListener>();
let sharedMaintInterval: ReturnType<typeof setInterval> | null = null;
let lastSharedMaintenanceEnabled: boolean | null = null;

function ensureSharedMaintenanceWatcher(initialEnabled: boolean) {
  if (lastSharedMaintenanceEnabled === null) {
    lastSharedMaintenanceEnabled = initialEnabled;
  }
  if (sharedMaintInterval) return;

  sharedMaintInterval = setInterval(async () => {
    if (maintListeners.size === 0) {
      if (sharedMaintInterval) {
        clearInterval(sharedMaintInterval);
        sharedMaintInterval = null;
      }
      return;
    }

    try {
      const latest = await getMaintenanceState();
      if (latest.enabled !== lastSharedMaintenanceEnabled) {
        lastSharedMaintenanceEnabled = latest.enabled;
        const chunk = `event: update\ndata: ${JSON.stringify({
          revision: Date.now(),
          timestamp: new Date().toISOString(),
          domain: 'system',
          action: latest.enabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
          isPublic: true,
          patch: {
            emergencyMaintenanceMode: latest.enabled,
            supportHotline: latest.supportHotline,
            supportEmail: latest.supportEmail,
          },
        })}\n\n`;
        for (const listener of maintListeners) {
          listener(chunk);
        }
      }
    } catch {
      // Ignore transient polling errors
    }
  }, 10_000);
}

function releaseSharedMaintenanceWatcher(listener: MaintenanceWatcherListener) {
  maintListeners.delete(listener);
  if (maintListeners.size === 0 && sharedMaintInterval) {
    clearInterval(sharedMaintInterval);
    sharedMaintInterval = null;
  }
}

export async function GET(request: Request) {
  const [session, maintenance] = await Promise.all([
    getServerSession(),
    getMaintenanceState(),
  ]);
  const userId = session.isAuthenticated && session.user ? session.user.id : null;
  const role = session.isAuthenticated ? session.role : 'guest';
  const isStaff = isStaffRole(role);

  const encoder = new TextEncoder();
  let cleanupStream: (() => void) | null = null;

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

      // Send initial connection payload with current bus revision and maintenance state
      safeEnqueue(
        `event: connected\ndata: ${JSON.stringify({
          revision: realtimeBus.getRevision(),
          authenticated: Boolean(userId),
          role,
          maintenanceMode: maintenance.enabled,
        })}\n\n`
      );

      const unsubscribe = realtimeBus.subscribe(async (event) => {
        if (!canUserReceiveEvent(event, userId, role)) return;
        // During maintenance mode, never leak non-system operational updates to non-staff clients
        if (event.domain !== 'system' && !isStaff) {
          const current = await getMaintenanceState();
          if (current.enabled) return;
        }
        safeEnqueue(`event: update\ndata: ${JSON.stringify(event)}\n\n`);
      });

      const maintListener: MaintenanceWatcherListener = (chunk) => safeEnqueue(chunk);
      maintListeners.add(maintListener);
      ensureSharedMaintenanceWatcher(maintenance.enabled);

      const heartbeat = setInterval(() => {
        safeEnqueue(`: keepalive ${Date.now()}\n\n`);
      }, 25_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        releaseSharedMaintenanceWatcher(maintListener);
        unsubscribe();
        request.signal.removeEventListener('abort', cleanup);
        try {
          controller.close();
        } catch {
          // Ignore already closed stream
        }
      };

      cleanupStream = cleanup;
      request.signal.addEventListener('abort', cleanup, { once: true });
    },
    cancel() {
      cleanupStream?.();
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

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import {
  createUniqueRealtimeChannel,
  removeRealtimeChannelSafely,
} from '../src/lib/supabase/realtime-channel';
import { isStaleServerActionError } from '../src/lib/ui/stale-action-recovery';

describe('Realtime Channel Safety, Error Boundaries & Auth Flow Resilience', () => {
  it('1. createUniqueRealtimeChannel issues strictly unique topics on repeated mounts (prevents after-subscribe crash)', () => {
    const requestedTopics: string[] = [];
    const mockSupabase = {
      channel(topic: string) {
        requestedTopics.push(topic);
        return { topic, on() { return this; }, subscribe() { return this; } };
      },
    } as any;

    const base = 'realtime-notifs-70a4b4bf-1069-4661-84e3-b8dfed5ec44c';
    createUniqueRealtimeChannel(mockSupabase, base);
    createUniqueRealtimeChannel(mockSupabase, base);
    createUniqueRealtimeChannel(mockSupabase, base);

    assert.equal(requestedTopics.length, 3);
    assert.equal(new Set(requestedTopics).size, 3);
    assert.ok(requestedTopics.every((t) => t.startsWith(base)));
  });

  it('2. removeRealtimeChannelSafely handles null, sync throw, and rejected promise safely on unmount', async () => {
    assert.doesNotThrow(() => removeRealtimeChannelSafely(null, null));

    const throwingClient = {
      removeChannel() {
        throw new Error('Channel already detached');
      },
    } as any;
    assert.doesNotThrow(() => removeRealtimeChannelSafely(throwingClient, {} as any));

    const rejectingClient = {
      removeChannel() {
        return Promise.reject(new Error('Socket closing'));
      },
    } as any;
    assert.doesNotThrow(() => removeRealtimeChannelSafely(rejectingClient, {} as any));
    await new Promise((r) => setTimeout(r, 15));
  });

  it('3. NotificationBell, NotificationCenter, and usePortalRealtimeSync all use safe unique realtime channel helpers', () => {
    const files = [
      'src/components/notifications/notification-bell.tsx',
      'src/components/notifications/notification-center.tsx',
      'src/lib/realtime/use-portal-sync.ts',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.ok(
        content.includes('createUniqueRealtimeChannel'),
        `${rel} must use createUniqueRealtimeChannel`
      );
      assert.ok(
        content.includes('removeRealtimeChannelSafely'),
        `${rel} must use removeRealtimeChannelSafely`
      );
      assert.equal(
        /supabase\.channel\(/.test(content),
        false,
        `${rel} must not call raw static supabase.channel(...) directly`
      );
    }
  });

  it('4. Login supports ?next= and ?redirect= safely, staff roles route cleanly, and global-error.tsx exists', () => {
    const loginContent = fs.readFileSync(
      path.join(process.cwd(), 'src/app/(auth)/login/page.tsx'),
      'utf8'
    );
    const registerContent = fs.readFileSync(
      path.join(process.cwd(), 'src/app/(auth)/register/page.tsx'),
      'utf8'
    );

    assert.ok(loginContent.includes("params.get('redirect') || params.get('next')"));
    assert.ok(loginContent.includes('isStaffRole'));
    assert.ok(registerContent.includes('window.location.assign'));
    assert.ok(fs.existsSync(path.join(process.cwd(), 'src/app/global-error.tsx')));
  });

  it('5. Stale Server Action detection identifies hashed ID mismatches cleanly without false positives', () => {
    assert.equal(
      isStaleServerActionError(
        new Error('Server Action "404f9b2996df74bbc1af837667fce9e0eea2332ae2" was not found on the server.')
      ),
      true
    );
    assert.equal(
      isStaleServerActionError(new Error('Failed to find Server Action "abc123"')),
      true
    );
    assert.equal(isStaleServerActionError(new Error('Invalid password entered.')), false);
  });
});

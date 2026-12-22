import { NextResponse } from 'next/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const fullName = String(body.fullName || '').trim();
    const phone = body.phone ? String(body.phone).trim() : null;
    const asHost = Boolean(body.asHost);
    const role = asHost ? 'provider' : 'customer';

    if (!email || !password || !fullName) {
      return NextResponse.json(
        { success: false, error: 'Full name, email, and password are required.' },
        { status: 400 }
      );
    }
    if (password.length < 6) {
      return NextResponse.json(
        { success: false, error: 'Password must be at least 6 characters.' },
        { status: 400 }
      );
    }

    const adminClient = getSupabaseServiceRoleClient();
    if (!adminClient) {
      return NextResponse.json(
        { success: false, error: 'Server registration is not configured.' },
        { status: 503 }
      );
    }

    const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        phone,
        role,
      },
    });

    if (createErr || !created?.user?.id) {
      const msg = (createErr?.message || '').toLowerCase();
      if (
        createErr?.status === 422 ||
        msg.includes('already') ||
        msg.includes('exists') ||
        msg.includes('duplicate')
      ) {
        return NextResponse.json(
          { success: false, error: 'An account with this email already exists. Please sign in.' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { success: false, error: createErr?.message || 'Registration failed.' },
        { status: 400 }
      );
    }

    const userId = created.user.id;

    await adminClient.from('profiles').upsert({
      id: userId,
      full_name: fullName,
      email,
      phone,
      role,
      status: 'active',
    });

    if (asHost) {
      await adminClient.from('provider_profiles').upsert({
        id: userId,
        provider_type: 'individual_residential',
        verification_status: 'draft',
      });
    }

    return NextResponse.json({ success: true, userId }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Unexpected registration error.' },
      { status: 500 }
    );
  }
}

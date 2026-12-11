-- =========================================================================
-- ParkBnB Direct Customer <-> Owner Booking Messaging System
-- Strictly restricted to authenticated users with an eligible booked space.
-- Enforces participant ownership & RLS protection across PostgreSQL & Realtime.
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.booking_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
  space_id UUID NOT NULL REFERENCES public.parking_spaces(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'archived')),
  last_message_at TIMESTAMPTZ,
  last_message_preview TEXT,
  customer_unread_count INTEGER NOT NULL DEFAULT 0 CHECK (customer_unread_count >= 0),
  provider_unread_count INTEGER NOT NULL DEFAULT 0 CHECK (provider_unread_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.booking_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.booking_conversations(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('customer', 'provider', 'admin', 'system')),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) >= 1 AND char_length(body) <= 1500),
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for fast inbox sorting & chat thread loading
CREATE INDEX IF NOT EXISTS idx_booking_conversations_customer_last
  ON public.booking_conversations(customer_id, last_message_at DESC NULLS LAST, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_booking_conversations_provider_last
  ON public.booking_conversations(provider_id, last_message_at DESC NULLS LAST, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_booking_conversations_space
  ON public.booking_conversations(space_id);

CREATE INDEX IF NOT EXISTS idx_booking_messages_conversation_created
  ON public.booking_messages(conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_booking_messages_booking_created
  ON public.booking_messages(booking_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_booking_messages_unread_lookup
  ON public.booking_messages(conversation_id, is_read, sender_id)
  WHERE is_read = false;

-- updated_at trigger on booking_conversations
CREATE OR REPLACE FUNCTION public.touch_booking_conversations_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_booking_conversations_updated_at ON public.booking_conversations;
CREATE TRIGGER trg_booking_conversations_updated_at
  BEFORE UPDATE ON public.booking_conversations
  FOR EACH ROW EXECUTE FUNCTION public.touch_booking_conversations_updated_at();

-- Enable Row Level Security
ALTER TABLE public.booking_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_messages ENABLE ROW LEVEL SECURITY;

-- Conversation Policies
DROP POLICY IF EXISTS "Participants and staff can view booking conversations" ON public.booking_conversations;
CREATE POLICY "Participants and staff can view booking conversations"
  ON public.booking_conversations
  FOR SELECT TO authenticated
  USING (
    auth.uid() = customer_id
    OR auth.uid() = provider_id
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'support_agent')
    )
  );

DROP POLICY IF EXISTS "Verified booked participants can create conversations" ON public.booking_conversations;
CREATE POLICY "Verified booked participants can create conversations"
  ON public.booking_conversations
  FOR INSERT TO authenticated
  WITH CHECK (
    (auth.uid() = customer_id OR auth.uid() = provider_id)
    AND EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id
        AND b.space_id = space_id
        AND b.customer_id = customer_id
        AND b.provider_id = provider_id
        AND b.status IN ('confirmed', 'active', 'completed', 'disputed')
    )
  );

DROP POLICY IF EXISTS "Participants can update their booking conversations" ON public.booking_conversations;
CREATE POLICY "Participants can update their booking conversations"
  ON public.booking_conversations
  FOR UPDATE TO authenticated
  USING (
    auth.uid() = customer_id
    OR auth.uid() = provider_id
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'support_agent')
    )
  );

-- Message Policies
DROP POLICY IF EXISTS "Participants and staff can read booking messages" ON public.booking_messages;
CREATE POLICY "Participants and staff can read booking messages"
  ON public.booking_messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.booking_conversations c
      WHERE c.id = conversation_id
        AND (
          c.customer_id = auth.uid()
          OR c.provider_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = auth.uid()
              AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'support_agent')
          )
        )
    )
  );

DROP POLICY IF EXISTS "Booked participants can send direct messages" ON public.booking_messages;
CREATE POLICY "Booked participants can send direct messages"
  ON public.booking_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.booking_conversations c
      JOIN public.bookings b ON b.id = c.booking_id
      WHERE c.id = conversation_id
        AND c.booking_id = booking_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
        AND b.status IN ('confirmed', 'active', 'completed', 'disputed')
    )
  );

DROP POLICY IF EXISTS "Recipients can mark incoming messages read" ON public.booking_messages;
CREATE POLICY "Recipients can mark incoming messages read"
  ON public.booking_messages
  FOR UPDATE TO authenticated
  USING (
    sender_id <> auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.booking_conversations c
      WHERE c.id = conversation_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
    )
  );

-- Enable Realtime streaming for messages & conversations
ALTER TABLE IF EXISTS public.booking_conversations REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.booking_messages REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
  tables_to_publish text[] := ARRAY['booking_conversations', 'booking_messages'];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY tables_to_publish LOOP
      IF to_regclass('public.' || tbl) IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1 FROM pg_publication_tables
          WHERE pubname = 'supabase_realtime'
            AND schemaname = 'public'
            AND tablename = tbl
        ) THEN
          EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;

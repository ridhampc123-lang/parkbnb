-- =====================================================================
-- ParkBnB Support Tickets & Messages Schema Enhancements
-- Ensures optional triage/note columns and high-speed support indexes exist
-- Safe, idempotent migration (preserves existing tickets and messages)
-- =====================================================================

ALTER TABLE public.support_tickets
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS internal_notes text,
  ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS messages jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Support ticket lookup indexes (customer/host dashboard + admin dispute triage)
CREATE INDEX IF NOT EXISTS idx_support_tickets_user_created
  ON public.support_tickets (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_created
  ON public.support_tickets (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_messages_ticket_created
  ON public.support_messages (ticket_id, created_at ASC);

-- Add bank_name to provider_profiles and rejection_reason to parking_spaces
ALTER TABLE public.provider_profiles
  ADD COLUMN IF NOT EXISTS bank_name text;

ALTER TABLE public.parking_spaces
  ADD COLUMN IF NOT EXISTS rejection_reason text;

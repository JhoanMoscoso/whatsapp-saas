-- Add 'woocommerce' to integration_provider so WooCommerce API credentials
-- can be stored per workspace in the integrations table.
--
-- Own file, alone: ALTER TYPE ... ADD VALUE cannot run in the same
-- transaction as anything that uses the new value (AGENTS.md 5, enum caveat).

ALTER TYPE public.integration_provider ADD VALUE IF NOT EXISTS 'woocommerce';

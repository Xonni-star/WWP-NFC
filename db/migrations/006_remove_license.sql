-- Migration 006: Remove license tables
-- License management has been removed from Wachtwerk-Pro.
-- These tables are no longer needed and are dropped safely.
-- Existing production data (employees, sites, bookings, devices) is NOT affected.

DROP TABLE IF EXISTS license_verifications;
DROP TABLE IF EXISTS license_installations;
DROP TABLE IF EXISTS license_local_state;

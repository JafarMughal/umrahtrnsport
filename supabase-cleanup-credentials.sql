-- ============================================================================
-- UMRAH TRANSPORT SYSTEM — POST-MIGRATION CREDENTIAL CLEANUP SCRIPT
-- ============================================================================
-- Run this script in Supabase Dashboard -> SQL Editor AFTER you have:
--   1. Run supabase-security-hardening.sql
--   2. Verified all users exist in Authentication -> Users and public.profiles
--   3. Confirmed login & role permissions work cleanly in the application
-- ============================================================================

-- 1. PRE-CLEANUP AUDIT: Verify migrated users in auth.users & public.profiles
SELECT
    u.id,
    u.email,
    p.username,
    p.role,
    p.disabled,
    p.created_at
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
ORDER BY p.created_at NULLS LAST, u.email;

-- 2. Inspect legacy 'users' node in app_data before deletion (optional)
SELECT node_name, updated_at
FROM public.app_data
WHERE node_name = 'users';

-- 3. Permanently remove the legacy 'users' credential node from app_data
DELETE FROM public.app_data
WHERE node_name = 'users';

-- 4. Verify zero credential fields (passwordHash, passwordSalt, passwordAlgo)
--    remain anywhere inside public.app_data
SELECT node_name
FROM public.app_data
WHERE data::text ~* '"(passwordHash|passwordSalt|passwordAlgo)"';

-- 5. Verify RLS is enabled and active policies on app_data & profiles
SELECT schemaname, tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename;

SELECT schemaname, tablename, policyname, roles, cmd
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, cmd, policyname;

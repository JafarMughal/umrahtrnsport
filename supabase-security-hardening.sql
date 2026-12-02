-- ============================================================================
-- UMRAH TRANSPORT SYSTEM — SUPABASE SERVER-SIDE SECURITY HARDENING (RLS)
-- ============================================================================
-- Run this SQL in Supabase Dashboard -> SQL Editor AFTER you:
--   1. Enable "Email" provider in Authentication -> Providers -> Email
--   2. Disable "Confirm email" (and optionally turn off public signups)
--   3. Create your real user accounts in Authentication -> Users
--      (e.g. jafarmughal@umrahtransport.com, admin@umrahtransport.com)
-- ============================================================================

-- 1. Remove the insecure public read/write policy
DROP POLICY IF EXISTS "Allow public read-write" ON public.app_data;

-- 2. Allow ONLY authenticated users (valid JWT session) to read app_data
CREATE POLICY "Authenticated users can read app_data"
ON public.app_data
FOR SELECT
TO authenticated
USING (auth.role() = 'authenticated');

-- 3. Allow ONLY authenticated users to insert/update non-admin nodes,
--    while restricting 'users' and 'rolePermissions' changes to superadmin emails
CREATE POLICY "Authenticated users can insert app_data"
ON public.app_data
FOR INSERT
TO authenticated
WITH CHECK (
    auth.role() = 'authenticated'
    AND (
        node_name NOT IN ('users', 'rolePermissions')
        OR lower(coalesce(auth.jwt() ->> 'email', '')) IN (
            'admin@umrahtransport.com',
            'jafarmughal@umrahtransport.com',
            'jafarmughal@gmail.com'
        )
    )
);

CREATE POLICY "Authenticated users can update app_data"
ON public.app_data
FOR UPDATE
TO authenticated
USING (auth.role() = 'authenticated')
WITH CHECK (
    auth.role() = 'authenticated'
    AND (
        node_name NOT IN ('users', 'rolePermissions')
        OR lower(coalesce(auth.jwt() ->> 'email', '')) IN (
            'admin@umrahtransport.com',
            'jafarmughal@umrahtransport.com',
            'jafarmughal@gmail.com'
        )
    )
);

-- 4. Block anonymous / unauthenticated access completely
REVOKE ALL ON public.app_data FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.app_data TO authenticated;

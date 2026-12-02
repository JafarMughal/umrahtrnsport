-- ============================================================================
-- UMRAH TRANSPORT SYSTEM — SUPABASE SECURITY HARDENING & RLS MIGRATION
-- ============================================================================
-- Run this complete script in: Supabase Dashboard -> SQL Editor
--
-- BEFORE / AFTER DASHBOARD CHECKLIST:
--   1. Authentication -> Providers -> Email:
--        - Ensure Email provider is ENABLED.
--        - Disable "Confirm email" (since internal @umrahtransport.com addresses
--          do not receive external mail).
--        - Recommended: Disable "Allow new users to sign up" for maximum
--          security, and create users via Dashboard -> Authentication -> Users
--          (or an admin Edge Function). Even if public signups remain enabled,
--          new signups are created with disabled = true and blocked by RLS
--          until a superadmin activates them.
--   2. Authentication -> Users:
--        - Ensure every real user has an account in Authentication -> Users
--          using their mapped email (e.g. admin@umrahtransport.com,
--          jafarmughal@umrahtransport.com).
--   3. Run this SQL script.
--   4. Verify your superadmin & user rows in public.profiles, test sign-in,
--      and then run supabase-cleanup-credentials.sql to purge legacy
--      passwordHash / passwordSalt records from public.app_data.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. DEDICATED PROFILES TABLE LINKED TO auth.users(id)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username text NOT NULL UNIQUE,
    email text NOT NULL UNIQUE,
    role text NOT NULL DEFAULT 'viewer'
        CHECK (role IN ('superadmin', 'admin', 'operator', 'viewer')),
    disabled boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by text NOT NULL DEFAULT 'system',
    last_login date
);

CREATE INDEX IF NOT EXISTS idx_profiles_role_disabled
    ON public.profiles (role, disabled);

-- ----------------------------------------------------------------------------
-- 2. BACKFILL PROFILES FOR EXISTING auth.users (MIGRATING ROLES SAFELY)
--    Reads role/disabled metadata (never passwords) from legacy app_data.'users'
--    if present, and ensures designated superadmin accounts are active.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    legacy_users jsonb := '[]'::jsonb;
    au record;
    matched_legacy jsonb;
    candidate_username text;
    final_username text;
    candidate_role text;
    candidate_disabled boolean;
BEGIN
    SELECT d.data::jsonb
      INTO legacy_users
      FROM public.app_data d
     WHERE d.node_name = 'users'
       AND jsonb_typeof(d.data::jsonb) = 'array'
     LIMIT 1;

    IF legacy_users IS NULL THEN
        legacy_users := '[]'::jsonb;
    END IF;

    FOR au IN
        SELECT u.id,
               lower(coalesce(u.email, '')) AS email,
               u.raw_user_meta_data,
               u.raw_app_meta_data,
               u.created_at
          FROM auth.users u
         WHERE u.email IS NOT NULL
    LOOP
        candidate_username := coalesce(
            nullif(trim(au.raw_user_meta_data ->> 'username'), ''),
            nullif(split_part(au.email, '@', 1), ''),
            'user_' || left(au.id::text, 8)
        );

        -- Match legacy entry by username (ignoring non-alphanumeric differences)
        SELECT elem
          INTO matched_legacy
          FROM jsonb_array_elements(legacy_users) AS elem
         WHERE lower(regexp_replace(coalesce(elem ->> 'username', ''), '[^a-z0-9._-]', '', 'g'))
             = lower(regexp_replace(candidate_username, '[^a-z0-9._-]', '', 'g'))
         LIMIT 1;

        candidate_role := coalesce(
            nullif(au.raw_app_meta_data ->> 'role', ''),
            nullif(matched_legacy ->> 'role', ''),
            'viewer'
        );

        IF candidate_role NOT IN ('superadmin', 'admin', 'operator', 'viewer') THEN
            candidate_role := 'viewer';
        END IF;

        candidate_disabled := coalesce((matched_legacy ->> 'disabled')::boolean, false);

        -- Ensure designated bootstrap superadmin accounts are superadmin & active
        IF au.email IN (
            'admin@umrahtransport.com',
            'jafarmughal@umrahtransport.com',
            'jafarmughal@gmail.com'
        ) THEN
            candidate_role := 'superadmin';
            candidate_disabled := false;
        END IF;

        -- Prevent username collision if multiple auth users share the same local-part
        final_username := candidate_username;
        IF EXISTS (
            SELECT 1
              FROM public.profiles p
             WHERE lower(p.username) = lower(final_username)
               AND p.id <> au.id
        ) THEN
            final_username := candidate_username || '_' || left(au.id::text, 6);
        END IF;

        INSERT INTO public.profiles (id, username, email, role, disabled, created_at, created_by)
        VALUES (
            au.id,
            final_username,
            au.email,
            candidate_role,
            candidate_disabled,
            coalesce(au.created_at, now()),
            coalesce(nullif(matched_legacy ->> 'createdBy', ''), 'migration')
        )
        ON CONFLICT (id) DO NOTHING;
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 3. AUTO-PROVISION TRIGGER ON auth.users (SAFE DEFAULT: disabled = true)
--    Prevents unauthorized self-signups from gaining access even if public
--    signups are enabled in Supabase Auth. Superadmin activates users via UI
--    or SQL/Dashboard.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    base_uname text;
    final_uname text;
    init_role text;
    init_disabled boolean;
BEGIN
    base_uname := coalesce(
        nullif(trim(NEW.raw_user_meta_data ->> 'username'), ''),
        nullif(split_part(lower(coalesce(NEW.email, '')), '@', 1), ''),
        'user_' || left(NEW.id::text, 8)
    );

    final_uname := base_uname;
    IF EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.username) = lower(final_uname)) THEN
        final_uname := base_uname || '_' || left(NEW.id::text, 6);
    END IF;

    init_role := coalesce(nullif(NEW.raw_app_meta_data ->> 'role', ''), 'viewer');
    IF init_role NOT IN ('superadmin', 'admin', 'operator', 'viewer') THEN
        init_role := 'viewer';
    END IF;

    -- Only trust explicit app_metadata.disabled when set server-side;
    -- default to disabled = true so unapproved signups cannot access app_data.
    IF NEW.raw_app_meta_data ? 'disabled' THEN
        init_disabled := coalesce((NEW.raw_app_meta_data ->> 'disabled')::boolean, true);
    ELSE
        init_disabled := true;
    END IF;

    INSERT INTO public.profiles (id, username, email, role, disabled, created_by)
    VALUES (
        NEW.id,
        final_uname,
        lower(coalesce(NEW.email, '')),
        init_role,
        init_disabled,
        'auth-trigger'
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_new_auth_user();

-- ----------------------------------------------------------------------------
-- 4. SECURITY DEFINER RLS HELPER FUNCTIONS (NO RECURSION, REAL-TIME CHECK)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_app_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT p.role
      FROM public.profiles p
     WHERE p.id = auth.uid()
       AND coalesce(p.disabled, false) = false
     LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT auth.role() = 'authenticated'
       AND public.current_app_role() IN ('superadmin', 'admin', 'operator', 'viewer');
$$;

CREATE OR REPLACE FUNCTION public.is_superadmin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT auth.role() = 'authenticated'
       AND public.current_app_role() = 'superadmin';
$$;

CREATE OR REPLACE FUNCTION public.can_manage_settings()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT auth.role() = 'authenticated'
       AND public.current_app_role() IN ('superadmin', 'admin');
$$;

CREATE OR REPLACE FUNCTION public.can_write_app_data()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT auth.role() = 'authenticated'
       AND public.current_app_role() IN ('superadmin', 'admin', 'operator');
$$;

-- Safe self-update RPC exclusively for updating own last_login date
CREATE OR REPLACE FUNCTION public.touch_my_last_login()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.role() <> 'authenticated' OR auth.uid() IS NULL THEN
        RETURN;
    END IF;

    UPDATE public.profiles
       SET last_login = CURRENT_DATE
     WHERE id = auth.uid()
       AND coalesce(disabled, false) = false;
END;
$$;

REVOKE ALL ON FUNCTION public.current_app_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_superadmin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_manage_settings() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_write_app_data() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.touch_my_last_login() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.current_app_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_superadmin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_settings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_write_app_data() TO authenticated;
GRANT EXECUTE ON FUNCTION public.touch_my_last_login() TO authenticated;

-- Guardrail trigger so superadmin cannot leave the system with zero active superadmins
CREATE OR REPLACE FUNCTION public.guard_last_superadmin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    other_active_superadmins integer;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.role = 'superadmin' AND coalesce(OLD.disabled, false) = false THEN
            SELECT count(*)
              INTO other_active_superadmins
              FROM public.profiles
             WHERE role = 'superadmin'
               AND coalesce(disabled, false) = false
               AND id <> OLD.id;
            IF other_active_superadmins = 0 THEN
                RAISE EXCEPTION 'Cannot delete the last active superadmin profile';
            END IF;
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.role = 'superadmin' AND coalesce(OLD.disabled, false) = false
           AND (NEW.role <> 'superadmin' OR coalesce(NEW.disabled, false) = true) THEN
            SELECT count(*)
              INTO other_active_superadmins
              FROM public.profiles
             WHERE role = 'superadmin'
               AND coalesce(disabled, false) = false
               AND id <> OLD.id;
            IF other_active_superadmins = 0 THEN
                RAISE EXCEPTION 'Cannot demote or disable the last active superadmin';
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_last_superadmin ON public.profiles;
CREATE TRIGGER trg_guard_last_superadmin
    BEFORE UPDATE OR DELETE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_last_superadmin();

-- ----------------------------------------------------------------------------
-- 5. ENABLE RLS ON ALL PUBLIC TABLES & DROP EXISTING INSECURE POLICIES
-- ----------------------------------------------------------------------------
ALTER TABLE public.app_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Explicit drops for known legacy policy names
DROP POLICY IF EXISTS "Allow public read-write" ON public.app_data;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.app_data;
DROP POLICY IF EXISTS "Enable insert for all users" ON public.app_data;
DROP POLICY IF EXISTS "Enable update for all users" ON public.app_data;
DROP POLICY IF EXISTS "Enable delete for all users" ON public.app_data;
DROP POLICY IF EXISTS "Authenticated users can read app_data" ON public.app_data;
DROP POLICY IF EXISTS "Authenticated users can insert app_data" ON public.app_data;
DROP POLICY IF EXISTS "Authenticated users can update app_data" ON public.app_data;

-- Dynamic sweep: enable RLS on every table in public schema, clear all policies
-- on app_data & profiles, and drop any anon/public policies on any other table.
DO $$
DECLARE
    tbl record;
    pol record;
BEGIN
    FOR tbl IN
        SELECT tablename
          FROM pg_tables
         WHERE schemaname = 'public'
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl.tablename);
    END LOOP;

    FOR pol IN
        SELECT policyname, tablename
          FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename IN ('app_data', 'profiles')
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', pol.policyname, pol.tablename);
    END LOOP;

    FOR pol IN
        SELECT policyname, tablename
          FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename NOT IN ('app_data', 'profiles')
           AND ('public' = ANY(roles) OR 'anon' = ANY(roles))
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', pol.policyname, pol.tablename);
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 6. STRICT PRIVILEGE GRANTS & RLS POLICIES FOR public.app_data
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.app_data FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_data TO authenticated;

CREATE POLICY "Active authenticated users can select app_data"
    ON public.app_data
    FOR SELECT
    TO authenticated
    USING (
        public.is_active_user()
        AND node_name <> 'users'
    );

CREATE POLICY "Active authorized users can insert app_data"
    ON public.app_data
    FOR INSERT
    TO authenticated
    WITH CHECK (
        public.is_active_user()
        AND node_name <> 'users'
        AND (
            (node_name = 'rolePermissions' AND public.is_superadmin())
            OR (node_name = 'settings' AND public.can_manage_settings())
            OR (node_name NOT IN ('users', 'rolePermissions', 'settings') AND public.can_write_app_data())
        )
    );

CREATE POLICY "Active authorized users can update app_data"
    ON public.app_data
    FOR UPDATE
    TO authenticated
    USING (
        public.is_active_user()
        AND node_name <> 'users'
        AND (
            (node_name = 'rolePermissions' AND public.is_superadmin())
            OR (node_name = 'settings' AND public.can_manage_settings())
            OR (node_name NOT IN ('users', 'rolePermissions', 'settings') AND public.can_write_app_data())
        )
    )
    WITH CHECK (
        public.is_active_user()
        AND node_name <> 'users'
        AND (
            (node_name = 'rolePermissions' AND public.is_superadmin())
            OR (node_name = 'settings' AND public.can_manage_settings())
            OR (node_name NOT IN ('users', 'rolePermissions', 'settings') AND public.can_write_app_data())
        )
    );

CREATE POLICY "Only active superadmins can delete app_data"
    ON public.app_data
    FOR DELETE
    TO authenticated
    USING (public.is_superadmin());

-- ----------------------------------------------------------------------------
-- 7. STRICT PRIVILEGE GRANTS & RLS POLICIES FOR public.profiles
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO authenticated;

-- Users can read only their own profile (needed to check disabled status);
-- active superadmins can list all profiles in the Admin Panel.
CREATE POLICY "Users read own profile or superadmin reads all"
    ON public.profiles
    FOR SELECT
    TO authenticated
    USING (
        auth.role() = 'authenticated'
        AND (id = auth.uid() OR public.is_superadmin())
    );

CREATE POLICY "Only active superadmin can insert profiles"
    ON public.profiles
    FOR INSERT
    TO authenticated
    WITH CHECK (public.is_superadmin());

CREATE POLICY "Only active superadmin can update profiles"
    ON public.profiles
    FOR UPDATE
    TO authenticated
    USING (public.is_superadmin())
    WITH CHECK (public.is_superadmin());

CREATE POLICY "Only active superadmin can delete non-superadmin profiles"
    ON public.profiles
    FOR DELETE
    TO authenticated
    USING (
        public.is_superadmin()
        AND id <> auth.uid()
        AND role <> 'superadmin'
    );

COMMIT;

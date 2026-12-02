// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//  AUTHENTICATION & PROFILE-BASED RBAC (SUPABASE AUTH)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const _AUTH_FAIL_KEY = 'uts_login_attempts';
const _MAX_LOGIN_ATTEMPTS = 5;
const _LOCKOUT_MS = 30 * 1000;

let _interactiveLoginInProgress = false;

// Clean up any legacy client-side auth/password storage keys
function _cleanupLegacyAuthStorage() {
    const legacyKeys = [
        'uts_active_session',
        'uts_session_token',
        'uts_logged_in_user',
        'uts_users',
        'uts_delete_pwd',
        'uts_delete_pwd_hash'
    ];
    legacyKeys.forEach(k => {
        try { sessionStorage.removeItem(k); } catch (e) { }
        try { localStorage.removeItem(k); } catch (e) { }
    });
}
_cleanupLegacyAuthStorage();

// ── LOGIN RATE LIMITER (UX THROTTLE) ──
function _getFailState() {
    try {
        const raw = sessionStorage.getItem(_AUTH_FAIL_KEY);
        return raw ? JSON.parse(raw) : { count: 0, lockUntil: 0 };
    } catch (e) {
        return { count: 0, lockUntil: 0 };
    }
}

function _recordLoginFailure() {
    const st = _getFailState();
    st.count = (st.count || 0) + 1;
    if (st.count >= _MAX_LOGIN_ATTEMPTS) {
        st.lockUntil = Date.now() + _LOCKOUT_MS;
        st.count = 0;
    }
    try { sessionStorage.setItem(_AUTH_FAIL_KEY, JSON.stringify(st)); } catch (e) { }
    return st;
}

function _resetLoginFailures() {
    try { sessionStorage.removeItem(_AUTH_FAIL_KEY); } catch (e) { }
}

// ── PROFILE HELPERS ──
function _mapProfileRow(row) {
    if (!row || typeof row !== 'object') return null;
    return {
        id: row.id,
        username: row.username || (row.email ? String(row.email).split('@')[0] : ''),
        email: row.email || '',
        role: row.role || 'viewer',
        disabled: Boolean(row.disabled),
        createdAt: row.created_at ? String(row.created_at).slice(0, 10) : '',
        createdBy: row.created_by || 'system',
        lastLogin: row.last_login ? String(row.last_login).slice(0, 10) : ''
    };
}

function extractUsernameFromAuth(authUser, profile) {
    if (profile && profile.username) return String(profile.username).trim();
    if (authUser && authUser.user_metadata && authUser.user_metadata.username) {
        return String(authUser.user_metadata.username).trim();
    }
    if (authUser && authUser.email) return String(authUser.email).split('@')[0];
    return '';
}

async function fetchCurrentUserProfile(authUser) {
    if (typeof sbClient === 'undefined' || !sbClient || !authUser || !authUser.id) {
        return { profile: null, error: new Error('No authenticated Supabase user') };
    }
    try {
        const { data, error } = await sbClient
            .from('profiles')
            .select('id, username, email, role, disabled, created_at, created_by, last_login')
            .eq('id', authUser.id)
            .maybeSingle();

        if (error) return { profile: null, error };
        return { profile: data ? _mapProfileRow(data) : null, error: null };
    } catch (e) {
        return { profile: null, error: e };
    }
}

async function fetchAllProfiles() {
    if (typeof sbClient === 'undefined' || !sbClient || !isSuperAdmin) return [];
    try {
        const { data, error } = await sbClient
            .from('profiles')
            .select('id, username, email, role, disabled, created_at, created_by, last_login')
            .order('created_at', { ascending: true });

        if (error) {
            console.warn('Profiles fetch note:', error.message || error);
            return users;
        }
        users = Array.isArray(data) ? data.map(_mapProfileRow).filter(Boolean) : [];
        if (typeof window !== 'undefined') window.users = users;
        if (typeof renderAdminUserTable === 'function') renderAdminUserTable();
        return users;
    } catch (e) {
        console.warn('Profiles fetch note:', e && e.message);
        return users;
    }
}

// ── ROLE & UI AUTH STATE ──
function setCurrentUserRole(username, profileOverride = null) {
    const profile = profileOverride || (typeof currentUserProfile !== 'undefined' ? currentUserProfile : null);
    if (profile && profile.role) {
        currentUserRole = profile.role;
    } else {
        const clean = (username || '').toLowerCase();
        const found = (users || []).find(x => x && x.username && x.username.toLowerCase() === clean);
        currentUserRole = (found && found.role) ? found.role : 'viewer';
    }
    isSuperAdmin = (currentUserRole === 'superadmin');
}

function checkAuth() {
    const mainAppContainer = document.getElementById('main-app-container');
    const loginPage = document.getElementById('login-container');
    const L = T[lang] || T.ur;

    if (loggedInUser) {
        mainAppContainer.style.display = 'block';
        loginPage.style.display = 'none';
        document.getElementById('lbl-logged-in-user').textContent = (L.loggedUser || 'User: ') + loggedInUser;
        const btnLogout = document.getElementById('btn-logout');
        if (btnLogout) {
            const span = btnLogout.querySelector('.logout-text');
            if (span) span.textContent = L.logout || 'Log Out';
            else btnLogout.textContent = L.logout || 'Log Out';
        }
        const initialEl = document.getElementById('sidebar-user-initial');
        if (initialEl && loggedInUser) {
            initialEl.textContent = loggedInUser.charAt(0).toUpperCase();
        }
        enforcePermissions();
    } else {
        mainAppContainer.style.display = 'none';
        loginPage.style.display = 'flex';

        const rememberedUname = (() => {
            try { return localStorage.getItem('uts_remember_user') || ''; } catch (e) { return ''; }
        })();
        const uInput = document.getElementById('li-username');
        const pInput = document.getElementById('li-password');
        const remCheck = document.getElementById('li-remember-me');

        if (uInput) {
            uInput.value = rememberedUname;
            uInput.placeholder = L.usernamePlaceholder || 'صارف نام درج کریں...';
        }
        if (pInput) {
            pInput.value = '';
            pInput.placeholder = L.passwordPlaceholder || 'پاس ورڈ درج کریں...';
        }
        if (remCheck) {
            remCheck.checked = Boolean(rememberedUname);
        }

        setTimeout(() => {
            if (uInput && !uInput.value) {
                uInput.focus();
            } else if (pInput) {
                pInput.focus();
            }
        }, 120);

        const titleEl = document.getElementById('login-title');
        if (titleEl) titleEl.textContent = L.loginTitle || 'سسٹم میں لاگ ان کریں';

        const subEl = document.getElementById('app-sub-login');
        if (subEl) {
            const subText = (fbAppSub && fbAppSub[lang]) || L.appSub || 'Umrah Transport Management System';
            subEl.textContent = subText;
        }

        const lblU = document.getElementById('lbl-li-username');
        if (lblU) {
            const span = lblU.querySelector('span');
            if (span) span.textContent = L.username || 'صارف نام';
        }

        const lblP = document.getElementById('lbl-li-password');
        if (lblP) {
            const span = lblP.querySelector('span');
            if (span) span.textContent = L.password || 'پاس ورڈ';
        }

        const lblRem = document.getElementById('lbl-remember-me');
        if (lblRem) lblRem.textContent = L.rememberMe || 'مجھے یاد رکھیں';

        const lblCaps = document.getElementById('lbl-caps-warning');
        if (lblCaps) lblCaps.textContent = L.capsWarning || 'کیپس لاک (Caps Lock) آن ہے';

        const lblSec = document.getElementById('lbl-secure-text');
        if (lblSec) lblSec.textContent = L.secureCloud || 'محفوظ کلاؤڈ';

        const btnText = document.getElementById('btn-login-text');
        if (btnText) btnText.textContent = L.login || 'لاگ ان کریں';

        const customLogoImg = document.getElementById('login-custom-logo');
        const defaultLogoSvg = document.getElementById('login-default-svg');
        if (customLogoImg && defaultLogoSvg) {
            const safeSrc = typeof safeImgSrc === 'function' ? safeImgSrc(fbLogo) : fbLogo;
            if (safeSrc) {
                customLogoImg.src = safeSrc;
                customLogoImg.style.display = 'block';
                defaultLogoSvg.style.display = 'none';
            } else {
                customLogoImg.style.display = 'none';
                defaultLogoSvg.style.display = 'block';
            }
        }

        document.querySelectorAll('.login-lang-pill').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-lang') === lang);
        });
    }
}

function switchLoginLang(newLang) {
    if (typeof setLang === 'function') {
        setLang(newLang);
    } else {
        lang = newLang;
        try { localStorage.setItem('uts_lang', newLang); } catch (e) { }
    }
    checkAuth();
}
window.switchLoginLang = switchLoginLang;

function checkCapsLock(event) {
    const capsBadge = document.getElementById('caps-lock-warning');
    if (!capsBadge || !event || !event.getModifierState) return;
    const isCaps = event.getModifierState('CapsLock');
    capsBadge.style.display = isCaps ? 'flex' : 'none';
}
window.checkCapsLock = checkCapsLock;

function clearSessionState() {
    records = [];
    deletedRecords = [];
    payments = [];
    users = [];
    dailyNotes = [];
    umrahBookings = [];
    umrahVouchers = [];
    currentUserProfile = null;
    loggedInUser = null;
    currentUserRole = null;
    isSuperAdmin = false;
    if (typeof window !== 'undefined') {
        window.users = users;
        window.currentUserProfile = null;
    }
}

async function login() {
    const L = T[lang] || T.ur;
    const usernameInput = (document.getElementById('li-username').value || '').trim();
    const passwordInput = document.getElementById('li-password').value || '';
    const btnSubmit = document.getElementById('btn-login-submit');
    const spinner = document.getElementById('login-spinner');
    const arrowIcon = document.getElementById('btn-login-arrow');
    const btnText = document.getElementById('btn-login-text');

    const failState = _getFailState();
    if (failState.lockUntil && Date.now() < failState.lockUntil) {
        const secs = Math.ceil((failState.lockUntil - Date.now()) / 1000);
        al('al-login', `بہت زیادہ غلط کوششیں! ${secs} سیکنڈ بعد دوبارہ کوشش کریں`, 'er');
        return;
    }

    const setBtnLoading = (loading) => {
        if (!btnSubmit) return;
        btnSubmit.disabled = loading;
        if (spinner) spinner.style.display = loading ? 'inline-block' : 'none';
        if (arrowIcon) arrowIcon.style.display = loading ? 'none' : 'inline-block';
        if (btnText) btnText.textContent = loading ? (L.verifying || 'تصدیق ہو رہی ہے...') : (L.login || 'لاگ ان کریں');
    };

    if (!usernameInput || !passwordInput) {
        al('al-login', L.entryRequired || 'صارف نام اور پاس ورڈ درج کریں', 'er');
        return;
    }

    if (typeof sbClient === 'undefined' || !sbClient || !sbClient.auth) {
        al('al-login', 'سسٹم سرور (Supabase Auth) دستیاب نہیں ہے', 'er');
        return;
    }

    const email = typeof getEmail === 'function' ? getEmail(usernameInput) : '';
    if (!email) {
        _recordLoginFailure();
        al('al-login', L.invalidLogin || 'غلط صارف نام یا پاس ورڈ', 'er');
        return;
    }

    setBtnLoading(true);
    _interactiveLoginInProgress = true;

    try {
        // 1. Authenticate strictly via Supabase Auth (server-side verification)
        const { data, error } = await sbClient.auth.signInWithPassword({
            email,
            password: passwordInput
        });

        if (error || !data || !data.user || !data.session) {
            const errCode = String((error && error.code) || '').toLowerCase();
            const errMsg = String((error && error.message) || '');
            const errStatus = error && error.status;
            if (error) {
                console.warn('Supabase Auth login error:', { status: errStatus, code: errCode, message: errMsg });
            }

            let uiErrMsg = L.invalidLogin || 'غلط صارف نام یا پاس ورڈ';
            if (errCode === 'email_provider_disabled' || /email logins are disabled|provider.*disabled/i.test(errMsg)) {
                uiErrMsg = lang === 'en'
                    ? 'Email login is disabled in Supabase. Enable Authentication -> Providers -> Email.'
                    : (lang === 'ar'
                        ? 'تسجيل الدخول بالبريد معطل في Supabase. فعّل Email Provider.'
                        : 'Supabase میں Email Login بند ہے — Authentication → Providers → Email کو Enable کریں۔');
            } else if (errCode === 'email_not_confirmed' || /email not confirmed/i.test(errMsg)) {
                uiErrMsg = lang === 'en'
                    ? 'Email is not confirmed yet. Confirm the user in Supabase Authentication -> Users.'
                    : (lang === 'ar'
                        ? 'البريد الإلكتروني غير مؤكد. قم بتأكيد المستخدم في لوحة Supabase.'
                        : 'ای میل ابھی تصدیق شدہ (Confirmed) نہیں ہے — Supabase Users میں یوزر کو Confirm کریں۔');
            } else if (errCode === 'over_request_rate_limit' || errStatus === 429) {
                uiErrMsg = lang === 'en'
                    ? 'Too many login requests. Please wait a moment and try again.'
                    : 'بہت زیادہ لاگ ان کوششیں — چند لمحوں بعد دوبارہ کوشش کریں۔';
            } else if (errStatus === 422 && errMsg) {
                uiErrMsg = lang === 'en'
                    ? `Login rejected (${errCode || 422}): ${errMsg}`
                    : `لاگ ان مسترد (${errCode || 422}): ${errMsg}`;
            }

            if (errCode !== 'email_provider_disabled' && errCode !== 'email_not_confirmed') {
                _recordLoginFailure();
            }
            setBtnLoading(false);
            al('al-login', uiErrMsg, 'er');
            const pInput = document.getElementById('li-password');
            if (pInput) { pInput.select(); pInput.focus(); }
            return;
        }

        // 2. Fetch linked profile from public.profiles to verify active status & role
        const { profile, error: profErr } = await fetchCurrentUserProfile(data.user);

        if (profErr || !profile) {
            await sbClient.auth.signOut().catch(() => {});
            clearSessionState();
            setBtnLoading(false);
            al('al-login', 'آپ کا پروفائل فعال نہیں ہے یا موجود نہیں۔ ایڈمن سے رابطہ کریں', 'er');
            return;
        }

        // 3. Immediately reject & sign out disabled users
        if (profile.disabled === true) {
            await sbClient.auth.signOut().catch(() => {});
            clearSessionState();
            setBtnLoading(false);
            al('al-login', 'یہ اکاؤنٹ غیر فعال ہے۔ ایڈمن سے رابطہ کریں', 'er');
            return;
        }

        _resetLoginFailures();
        _cleanupLegacyAuthStorage();

        const resolvedUsername = extractUsernameFromAuth(data.user, profile);
        const remCheck = document.getElementById('li-remember-me');
        const remember = Boolean(remCheck && remCheck.checked);
        if (remember) {
            try { localStorage.setItem('uts_remember_user', resolvedUsername); } catch (e) { }
        } else {
            try { localStorage.removeItem('uts_remember_user'); } catch (e) { }
        }

        currentUserProfile = profile;
        if (typeof window !== 'undefined') window.currentUserProfile = profile;
        loggedInUser = resolvedUsername;
        setCurrentUserRole(loggedInUser, profile);

        // Best-effort last_login update via security-definer RPC
        try {
            Promise.resolve(sbClient.rpc('touch_my_last_login')).catch(() => {});
        } catch (e) { }

        if (isSuperAdmin) {
            await fetchAllProfiles();
        }

        al('al-login', L.loginSuccess || 'لاگ ان کامیاب', 'ok');
        setBtnLoading(false);
        checkAuth();

        if (typeof window.loadData === 'function') {
            window.loadData({ force: true });
        }

        setTimeout(() => {
            if (loggedInUser) {
                const defTab = canDo('entry') ? 'entry' : 'records';
                const defBtn = document.getElementById('nav-' + defTab) || document.querySelector(`#main-nav button[onclick*="${defTab}"]`);
                showPage(defTab, defBtn);
            }
        }, 400);

    } catch (err) {
        console.error('Login process error:', err);
        await sbClient.auth.signOut().catch(() => {});
        clearSessionState();
        setBtnLoading(false);
        al('al-login', L.invalidLogin || 'غلط صارف نام یا پاس ورڈ', 'er');
    } finally {
        _interactiveLoginInProgress = false;
    }
}

async function logout() {
    if (typeof flushPendingFbWrites === 'function') {
        await flushPendingFbWrites();
    }
    if (typeof detachSmartMetaListener === 'function') {
        detachSmartMetaListener();
    }
    try {
        if (typeof sbClient !== 'undefined' && sbClient && sbClient.auth) {
            await sbClient.auth.signOut();
        }
    } catch (e) {
        console.warn('Logout note:', e);
    }

    // Clear auth tokens & cached business data from browser storage
    _cleanupLegacyAuthStorage();
    try { sessionStorage.removeItem(_AUTH_FAIL_KEY); } catch (e) { }
    const sensitiveLsKeys = [
        'uts_records', 'uts_deletedRecords', 'uts_payments', 'uts_parties',
        'uts_sectors', 'uts_shirkas', 'uts_transports', 'uts_vehicleRates',
        'uts_transportNatures', 'uts_partyCodes', 'uts_dailyNotes',
        'uts_hajiParties', 'uts_umrahBookings', 'uts_umrahVouchers',
        'uts_rolePermissions', 'uts_fb_has_cache', 'uts_fb_meta', 'uts_fb_dirty',
        'uts_fb_last_check'
    ];
    sensitiveLsKeys.forEach(k => {
        try { localStorage.removeItem(k); } catch (e) { }
    });

    clearSessionState();
    checkAuth();
}

// ── SUPER ADMIN USER MANAGEMENT (VIA public.profiles + SUPABASE AUTH) ──
async function addUser() {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const L = T[lang] || T.ur;
    const u = document.getElementById('adm-su-username').value.trim();
    const p = document.getElementById('adm-su-password').value;
    const roleEl = document.getElementById('adm-su-role');
    const role = roleEl ? roleEl.value : 'operator';

    if (!u || !p) { al('adm-al-su', L.entryRequired || 'صارف نام اور پاس ورڈ ضروری ہے', 'er'); return; }
    if (/[^a-zA-Z0-9._-]/.test(u)) {
        al('adm-al-su', 'صارف نام صرف انگریزی حروف، نمبرز، ڈاٹ (.) یا انڈراسکور (_) پر مشتمل ہونا چاہیے', 'er');
        return;
    }
    if (p.length < 6) { al('adm-al-su', 'پاس ورڈ کم از کم 6 حروف کا ہونا چاہیے', 'er'); return; }
    if (users.some(x => x && x.username && x.username.toLowerCase() === u.toLowerCase())) {
        al('adm-al-su', L.userExists || 'یہ صارف نام پہلے سے موجود ہے', 'er');
        return;
    }

    if (typeof sbClient === 'undefined' || !sbClient || typeof secondarySbClient === 'undefined' || !secondarySbClient) {
        al('adm-al-su', 'Supabase کنکشن دستیاب نہیں ہے', 'er');
        return;
    }

    const email = typeof getEmail === 'function' ? getEmail(u) : '';
    if (!email) {
        al('adm-al-su', 'درست صارف نام درج کریں', 'er');
        return;
    }

    const addBtn = document.getElementById('adm-btn-add-user');
    if (addBtn) addBtn.disabled = true;

    try {
        // 1. Register user in Supabase Auth via non-persisting secondary client
        const { data: signUpData, error: signUpErr } = await secondarySbClient.auth.signUp({
            email,
            password: p,
            options: { data: { username: u } }
        });

        if (signUpErr) {
            const msg = String(signUpErr.message || '');
            if (/signup|not allowed|disabled/i.test(msg)) {
                al('adm-al-su', `Supabase میں عوامی سائن اپ بند ہے۔ براہ کرم Supabase Dashboard → Authentication → Users میں "${email}" شامل کریں اور فہرست ریفریش کریں۔`, 'er');
            } else {
                al('adm-al-su', `اکاؤنٹ بنانے میں خرابی: ${msg}`, 'er');
            }
            return;
        }

        const newUserId = signUpData && signUpData.user ? signUpData.user.id : null;
        if (!newUserId) {
            al('adm-al-su', 'یوزر ID موصول نہیں ہوئی — Supabase Auth میں Confirm Email بند کر کے دوبارہ کوشش کریں', 'er');
            return;
        }

        // 2. Activate and assign role in public.profiles using the superadmin session
        const { error: profErr } = await sbClient
            .from('profiles')
            .upsert({
                id: newUserId,
                username: u,
                email,
                role,
                disabled: false,
                created_by: loggedInUser || 'admin'
            }, { onConflict: 'id' });

        if (profErr) {
            al('adm-al-su', `پروفائل محفوظ کرنے میں خرابی: ${profErr.message || profErr}`, 'er');
            return;
        }

        await fetchAllProfiles();
        document.getElementById('adm-su-username').value = '';
        document.getElementById('adm-su-password').value = '';
        al('adm-al-su', 'یوزر کامیابی سے شامل ہوگیا', 'ok');
    } catch (e) {
        al('adm-al-su', `خرابی: ${(e && e.message) || e}`, 'er');
    } finally {
        if (addBtn) addBtn.disabled = false;
    }
}

async function deleteUser(idx) {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const L = T[lang] || T.ur;
    const user = users[idx];
    if (!user || !user.id) return;
    if (user.username === loggedInUser) { alert(L.userDeleteErrorSelf || 'آپ خود کو حذف نہیں کر سکتے!'); return; }
    if (user.role === 'superadmin') { alert('سوپر ایڈمن کو حذف نہیں کیا جا سکتا'); return; }
    if (!(await verifyPassword(L.userDeleteConfirm || 'کیا یہ یوزر حذف کریں؟'))) return;

    const { error } = await sbClient
        .from('profiles')
        .delete()
        .eq('id', user.id);

    if (error) {
        alert('یوزر حذف کرنے میں خرابی: ' + (error.message || error));
        return;
    }

    users.splice(idx, 1);
    renderAdminUserTable();
    al('adm-al-su', 'یوزر کا پروفائل اور سسٹم رسائی حذف کر دی گئی', 'ok');
}

async function toggleUserDisabled(idx) {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const user = users[idx];
    if (!user || !user.id) return;
    if (user.username === loggedInUser) { alert('آپ خود کو غیر فعال نہیں کر سکتے!'); return; }
    if (user.role === 'superadmin') { alert('سوپر ایڈمن کو غیر فعال نہیں کیا جا سکتا'); return; }

    const nextDisabled = !user.disabled;
    const { error } = await sbClient
        .from('profiles')
        .update({ disabled: nextDisabled })
        .eq('id', user.id);

    if (error) {
        alert('حیثیت تبدیل کرنے میں خرابی: ' + (error.message || error));
        renderAdminUserTable();
        return;
    }

    user.disabled = nextDisabled;
    renderAdminUserTable();
}

async function changeUserRole(idx, newRole) {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const user = users[idx];
    if (!user || !user.id) return;
    if (user.role === 'superadmin' && newRole !== 'superadmin') {
        const saCount = users.filter(u => u.role === 'superadmin' && !u.disabled).length;
        if (saCount <= 1) {
            alert('کم از کم ایک فعال سوپر ایڈمن ضروری ہے!');
            renderAdminUserTable();
            return;
        }
    }

    const { error } = await sbClient
        .from('profiles')
        .update({ role: newRole })
        .eq('id', user.id);

    if (error) {
        alert('رول تبدیل کرنے میں خرابی: ' + (error.message || error));
        renderAdminUserTable();
        return;
    }

    user.role = newRole;
    if (currentUserProfile && currentUserProfile.id === user.id) {
        currentUserProfile.role = newRole;
        setCurrentUserRole(loggedInUser, currentUserProfile);
        enforcePermissions();
    }
    renderAdminUserTable();
}

function renderUsers() {
    renderAdminUserTable();
}

if (typeof window !== 'undefined') {
    window.extractUsernameFromAuth = extractUsernameFromAuth;
    window.fetchCurrentUserProfile = fetchCurrentUserProfile;
    window.fetchAllProfiles = fetchAllProfiles;
    window.setCurrentUserRole = setCurrentUserRole;
    window.clearSessionState = clearSessionState;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//  AUTH & CRYPTOGRAPHIC PASSWORD / SESSION MANAGEMENT
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const _AUTH_SESSION_KEY = 'uts_active_session';
const _AUTH_REMEMBER_SESSION_KEY = 'uts_session_token';
const _AUTH_FAIL_KEY = 'uts_login_attempts';
const _PBKDF2_ITERATIONS = 100000;
const _MAX_LOGIN_ATTEMPTS = 5;
const _LOCKOUT_MS = 30 * 1000;

// Constant-time string comparison to reduce timing leaks
function _constTimeEq(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const len = Math.max(a.length, b.length);
    let diff = a.length ^ b.length;
    for (let i = 0; i < len; i++) {
        diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    }
    return diff === 0;
}

// Pure-JS SHA-256 fallback only used when crypto.subtle is unavailable (non-secure non-localhost origins)
function _fallbackSha256Hex(str) {
    const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const bytes = new TextEncoder().encode(str);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const W = new Uint32Array(64);
    const rotr = (n, x) => (x >>> n) | (x << (32 - n));

    for (let i = 0; i < paddedLen; i += 64) {
        for (let t = 0; t < 16; t++) W[t] = view.getUint32(i + t * 4, false);
        for (let t = 16; t < 64; t++) {
            const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
            const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
            W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let t = 0; t < 64; t++) {
            const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
            const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        H = [
            (H[0] + a) >>> 0, (H[1] + b) >>> 0, (H[2] + c) >>> 0, (H[3] + d) >>> 0,
            (H[4] + e) >>> 0, (H[5] + f) >>> 0, (H[6] + g) >>> 0, (H[7] + h) >>> 0
        ];
    }
    return H.map(x => x.toString(16).padStart(8, '0')).join('');
}

function _randomHex(byteLen = 16) {
    const arr = new Uint8Array(byteLen);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(arr);
    } else {
        for (let i = 0; i < byteLen; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

async function _deriveHash(password, salt, algo) {
    const pwdStr = String(password || '');
    const saltStr = String(salt || '');

    if (algo === 'pbkdf2-sha256' && typeof crypto !== 'undefined' && crypto.subtle) {
        const enc = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey(
            'raw',
            enc.encode(pwdStr),
            { name: 'PBKDF2' },
            false,
            ['deriveBits']
        );
        const derivedBits = await crypto.subtle.deriveBits(
            {
                name: 'PBKDF2',
                salt: enc.encode(saltStr),
                iterations: _PBKDF2_ITERATIONS,
                hash: 'SHA-256'
            },
            keyMaterial,
            256
        );
        return Array.from(new Uint8Array(derivedBits), b => b.toString(16).padStart(2, '0')).join('');
    }

    // Fallback iterated SHA-256
    let digest = _fallbackSha256Hex(saltStr + ':' + pwdStr);
    for (let i = 0; i < 2000; i++) {
        digest = _fallbackSha256Hex(digest + ':' + saltStr);
    }
    return digest;
}

async function _createPasswordRecord(password) {
    const salt = _randomHex(16);
    const algo = (typeof crypto !== 'undefined' && crypto.subtle) ? 'pbkdf2-sha256' : 'js-sha256-iter';
    const hash = await _deriveHash(password, salt, algo);
    return { passwordHash: hash, passwordSalt: salt, passwordAlgo: algo };
}

async function _verifyPasswordRecord(inputPassword, userObj) {
    if (!userObj || !inputPassword) return false;
    if (userObj.passwordHash && userObj.passwordSalt) {
        const algo = userObj.passwordAlgo || 'pbkdf2-sha256';
        try {
            const candidate = await _deriveHash(inputPassword, userObj.passwordSalt, algo);
            return _constTimeEq(candidate, userObj.passwordHash);
        } catch (e) {
            return false;
        }
    }
    // Legacy plaintext fallback only if migration hasn't run yet (immediately migrated right after)
    if (typeof userObj.password === 'string' && userObj.password.length > 0) {
        return _constTimeEq(String(inputPassword), String(userObj.password));
    }
    return false;
}

// Migrate any legacy plaintext password fields to PBKDF2 hashes and delete plaintext field
async function _migratePlaintextUsers(saveIfChanged = true) {
    if (!Array.isArray(users) || !users.length) return false;
    let changed = false;
    for (const u of users) {
        if (!u || typeof u !== 'object') continue;
        if (typeof u.password === 'string' && u.password.length > 0 && !u.passwordHash) {
            const rec = await _createPasswordRecord(u.password);
            u.passwordHash = rec.passwordHash;
            u.passwordSalt = rec.passwordSalt;
            u.passwordAlgo = rec.passwordAlgo;
            delete u.password;
            changed = true;
        } else if (Object.prototype.hasOwnProperty.call(u, 'password')) {
            delete u.password;
            changed = true;
        }
    }
    if (changed && saveIfChanged && typeof svU === 'function') {
        svU();
    }
    return changed;
}

window._createPasswordRecord = _createPasswordRecord;
window._verifyPasswordRecord = _verifyPasswordRecord;
window._migratePlaintextUsers = _migratePlaintextUsers;

// ── SESSION HELPERS ──
function _saveActiveSession(username, remember) {
    const now = Date.now();
    const token = _randomHex(24);
    const sessionObj = {
        username,
        token,
        issuedAt: now,
        expiresAt: now + (12 * 60 * 60 * 1000) // 12h tab session
    };
    try {
        sessionStorage.setItem(_AUTH_SESSION_KEY, JSON.stringify(sessionObj));
    } catch (e) { }

    if (remember) {
        const longSession = {
            username,
            token,
            issuedAt: now,
            expiresAt: now + (7 * 24 * 60 * 60 * 1000) // 7 days when Remember Me checked
        };
        try { localStorage.setItem(_AUTH_REMEMBER_SESSION_KEY, JSON.stringify(longSession)); } catch (e) { }
    } else {
        try { localStorage.removeItem(_AUTH_REMEMBER_SESSION_KEY); } catch (e) { }
    }
    try { localStorage.removeItem('uts_logged_in_user'); } catch (e) { }
}

function getVerifiedSessionUser() {
    const now = Date.now();
    const readSess = (storage, key) => {
        try {
            const raw = storage.getItem(key);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !parsed.username || !parsed.token || !parsed.expiresAt) return null;
            if (now > Number(parsed.expiresAt)) {
                storage.removeItem(key);
                return null;
            }
            return parsed;
        } catch (e) {
            return null;
        }
    };

    const sess = readSess(sessionStorage, _AUTH_SESSION_KEY) || readSess(localStorage, _AUTH_REMEMBER_SESSION_KEY);
    if (!sess) return null;

    // Validate user against cached users list if available
    if (Array.isArray(users) && users.length > 0) {
        const found = users.find(x => x && x.username && x.username.toLowerCase() === sess.username.toLowerCase());
        if (!found || found.disabled) return null;
    }
    return sess.username;
}
window.getVerifiedSessionUser = getVerifiedSessionUser;

// ── LOGIN RATE LIMITER ──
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

// ── ROLE & UI AUTH STATE ──
function setCurrentUserRole(username) {
    const clean = (username || '').toLowerCase();
    const found = (users || []).find(x => x && x.username && x.username.toLowerCase() === clean);
    if (found) {
        currentUserRole = found.role || 'viewer';
    } else if (clean === 'admin' || clean === 'jafarmughal') {
        currentUserRole = 'superadmin';
    } else {
        currentUserRole = 'viewer';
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

async function _fetchRemoteUsersIfMissing() {
    if (typeof sbClient === 'undefined' || !sbClient) return;
    try {
        const { data, error } = await sbClient
            .from('app_data')
            .select('data')
            .eq('node_name', 'users')
            .maybeSingle();
        if (!error && data && Array.isArray(data.data) && data.data.length > 0) {
            users = data.data;
        }
    } catch (e) {
        console.warn('Remote users lookup note:', e && e.message);
    }
}

async function login() {
    const L = T[lang] || T.ur;
    const usernameInput = document.getElementById('li-username').value.trim();
    const passwordInput = document.getElementById('li-password').value;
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

    setBtnLoading(true);

    try {
        const cleanUname = usernameInput.includes('@') ? usernameInput.split('@')[0] : usernameInput;
        const lowerUname = cleanUname.toLowerCase();
        let loginOk = false;

        // 1. Primary: Check Supabase Auth (active when Email Provider is enabled)
        if (typeof sbClient !== 'undefined' && sbClient && sbClient.auth) {
            try {
                const email = usernameInput.includes('@') ? usernameInput : getEmail(usernameInput);
                const { data, error } = await sbClient.auth.signInWithPassword({ email, password: passwordInput });
                if (!error && data && data.user) {
                    loginOk = true;
                }
            } catch (e) {
                // Fallback to hashed local/DB verification if Supabase Email Auth is disabled
            }
        }

        // 2. Load users from localStorage or Supabase if empty (e.g., fresh browser or post-logout)
        if (!Array.isArray(users) || !users.length) {
            try {
                const rawUsers = localStorage.getItem('uts_users');
                if (rawUsers) users = JSON.parse(rawUsers);
            } catch (e) { }
        }
        if (!Array.isArray(users) || !users.length) {
            await _fetchRemoteUsersIfMissing();
        }
        if (!Array.isArray(users) || !users.length) {
            // Brand-new empty installation: seed single hashed admin
            const adminHash = await _createPasswordRecord('admin123');
            users = [{
                username: 'admin',
                ...adminHash,
                role: 'superadmin',
                disabled: false,
                createdAt: new Date().toISOString().slice(0, 10),
                createdBy: 'system'
            }];
            if (typeof svU === 'function') svU();
        }

        // Migrate any legacy plaintext passwords immediately
        await _migratePlaintextUsers(true);

        let found = users.find(x => x && x.username && x.username.toLowerCase() === lowerUname);

        // 3. Verify password strictly against cryptographic hash (NO backdoors!)
        if (!loginOk && found) {
            loginOk = await _verifyPasswordRecord(passwordInput, found);
        }

        if (!loginOk) {
            _recordLoginFailure();
            setBtnLoading(false);
            al('al-login', L.invalidLogin || 'غلط صارف نام یا پاس ورڈ', 'er');
            const pInput = document.getElementById('li-password');
            if (pInput) { pInput.select(); pInput.focus(); }
            return;
        }

        // Check if user is disabled
        if (found && found.disabled) {
            if (typeof sbClient !== 'undefined' && sbClient && sbClient.auth) {
                await sbClient.auth.signOut().catch(() => {});
            }
            setBtnLoading(false);
            al('al-login', 'یہ اکاؤنٹ غیر فعال ہے۔ ایڈمن سے رابطہ کریں', 'er');
            return;
        }

        _resetLoginFailures();

        const remCheck = document.getElementById('li-remember-me');
        const remember = Boolean(remCheck && remCheck.checked);
        if (remember) {
            try { localStorage.setItem('uts_remember_user', cleanUname); } catch (e) { }
        } else {
            try { localStorage.removeItem('uts_remember_user'); } catch (e) { }
        }

        loggedInUser = cleanUname;
        _saveActiveSession(loggedInUser, remember);

        if (!found) {
            const isFirstAdmin = (lowerUname === 'admin' || lowerUname === 'jafarmughal');
            const rec = await _createPasswordRecord(passwordInput);
            found = {
                username: loggedInUser,
                ...rec,
                role: isFirstAdmin ? 'superadmin' : 'operator',
                disabled: false,
                createdAt: new Date().toISOString().slice(0, 10),
                createdBy: 'system'
            };
            users.push(found);
            if (typeof svU === 'function') svU();
        } else if ((found.username === 'admin' || found.username === 'jafarmughal') && found.role !== 'superadmin') {
            found.role = 'superadmin';
            if (typeof svU === 'function') svU();
        }

        setCurrentUserRole(loggedInUser);

        const todayStr = new Date().toISOString().slice(0, 10);
        if (found && found.lastLogin !== todayStr) {
            found.lastLogin = todayStr;
            if (typeof svU === 'function') svU();
        }

        al('al-login', L.loginSuccess || 'لاگ ان کامیاب', 'ok');
        setBtnLoading(false);
        checkAuth();

        if (typeof window.loadData === 'function') {
            window.loadData();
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
        setBtnLoading(false);
        al('al-login', L.invalidLogin || 'غلط صارف نام یا پاس ورڈ', 'er');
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

    // Clear auth session tokens & sensitive cached data from browser storage
    try { sessionStorage.removeItem(_AUTH_SESSION_KEY); } catch (e) { }
    try { sessionStorage.removeItem(_AUTH_FAIL_KEY); } catch (e) { }
    const sensitiveLsKeys = [
        'uts_logged_in_user', _AUTH_REMEMBER_SESSION_KEY,
        'uts_records', 'uts_deletedRecords', 'uts_payments', 'uts_parties',
        'uts_sectors', 'uts_shirkas', 'uts_transports', 'uts_vehicleRates',
        'uts_transportNatures', 'uts_partyCodes', 'uts_users', 'uts_dailyNotes',
        'uts_hajiParties', 'uts_umrahBookings', 'uts_umrahVouchers',
        'uts_rolePermissions', 'uts_fb_has_cache', 'uts_fb_meta', 'uts_fb_dirty',
        'uts_fb_last_check', 'uts_delete_pwd'
    ];
    sensitiveLsKeys.forEach(k => {
        try { localStorage.removeItem(k); } catch (e) { }
    });

    // Clear in-memory sensitive arrays
    records = [];
    deletedRecords = [];
    payments = [];
    users = [];
    dailyNotes = [];
    umrahBookings = [];
    umrahVouchers = [];

    loggedInUser = null;
    currentUserRole = null;
    isSuperAdmin = false;
    checkAuth();
}

async function initUsers() {
    if (!users || !users.length) {
        const adminHash = await _createPasswordRecord('admin123');
        users = [{
            username: 'admin',
            ...adminHash,
            role: 'superadmin',
            disabled: false,
            createdAt: new Date().toISOString().slice(0, 10),
            createdBy: 'system'
        }];
        if (typeof svU === 'function') svU();
    } else {
        let migrated = false;
        users.forEach(u => {
            if ((u.username === 'admin' || u.username === 'jafarmughal') && u.role !== 'superadmin') {
                u.role = 'superadmin';
                migrated = true;
            }
            if (u.disabled === undefined) { u.disabled = false; migrated = true; }
            if (!u.createdAt) { u.createdAt = '2024-01-01'; migrated = true; }
        });
        const hashed = await _migratePlaintextUsers(false);
        if (migrated || hashed) {
            if (typeof svU === 'function') svU();
        }
    }
}

async function addUser() {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const L = T[lang] || T.ur;
    const u = document.getElementById('adm-su-username').value.trim();
    const p = document.getElementById('adm-su-password').value;
    const roleEl = document.getElementById('adm-su-role');
    const role = roleEl ? roleEl.value : 'operator';

    if (!u || !p) { al('adm-al-su', L.entryRequired || 'صارف نام اور پاس ورڈ ضروری ہے', 'er'); return; }
    if (p.length < 6) { al('adm-al-su', 'پاس ورڈ کم از کم 6 حروف کا ہونا چاہیے', 'er'); return; }
    if (users.some(x => x && x.username && x.username.toLowerCase() === u.toLowerCase())) {
        al('adm-al-su', L.userExists || 'یہ صارف نام پہلے سے موجود ہے', 'er');
        return;
    }

    const hashRec = await _createPasswordRecord(p);

    // Optional: also register in Supabase Auth if Email Provider is enabled
    if (typeof secondarySbClient !== 'undefined' && secondarySbClient && secondarySbClient.auth) {
        try {
            await secondarySbClient.auth.signUp({ email: getEmail(u), password: p });
        } catch (e) { }
    }

    users.push({
        username: u,
        ...hashRec,
        role: role,
        disabled: false,
        createdAt: new Date().toISOString().slice(0, 10),
        createdBy: loggedInUser || 'admin'
    });
    if (typeof svU === 'function') svU();
    renderAdminUserTable();
    document.getElementById('adm-su-username').value = '';
    document.getElementById('adm-su-password').value = '';
    al('adm-al-su', 'یوزر کامیابی سے شامل ہوگیا', 'ok');
}

async function deleteUser(idx) {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const L = T[lang] || T.ur;
    const user = users[idx];
    if (!user) return;
    if (user.username === loggedInUser) { alert(L.userDeleteErrorSelf || 'آپ خود کو حذف نہیں کر سکتے!'); return; }
    if (user.role === 'superadmin') { alert('سوپر ایڈمن کو حذف نہیں کیا جا سکتا'); return; }
    if (!(await verifyPassword(L.userDeleteConfirm || 'کیا یہ یوزر حذف کریں؟'))) return;
    users.splice(idx, 1);
    if (typeof svU === 'function') svU();
    renderAdminUserTable();
}

async function toggleUserDisabled(idx) {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const user = users[idx];
    if (!user) return;
    if (user.username === loggedInUser) { alert('آپ خود کو غیر فعال نہیں کر سکتے!'); return; }
    if (user.role === 'superadmin') { alert('سوپر ایڈمن کو غیر فعال نہیں کیا جا سکتا'); return; }
    user.disabled = !user.disabled;
    if (typeof svU === 'function') svU();
    renderAdminUserTable();
}

async function changeUserRole(idx, newRole) {
    if (!canDo('adminPanel')) { alert('اجازت نہیں'); return; }
    const user = users[idx];
    if (!user) return;
    if (user.role === 'superadmin' && newRole !== 'superadmin') {
        const saCount = users.filter(u => u.role === 'superadmin').length;
        if (saCount <= 1) { alert('کم از کم ایک سوپر ایڈمن ضروری ہے!'); return; }
    }
    user.role = newRole;
    if (typeof svU === 'function') svU();
    renderAdminUserTable();
}

function renderUsers() {
    renderAdminUserTable();
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//  FIREBASE INIT & SMART QUOTA-SAVER SYNC ENGINE
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
let _loadDataPromise = null;
let _appBootDone = false;
let _metaListenerRef = null;
let _metaListenerHandler = null;

function _toFbArray(v) {
    return Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
}

function _hasStorageNode(node) {
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem('uts_' + node) !== null;
    } catch (e) {
        return false;
    }
}

function _defaultShirkasList() {
    return [];
}

function _defaultNaturesList() {
    return [];
}

function _applySingleFbNode(node, rawVal, { isRemote = false, serverTs = 0, mergeRecords = false } = {}) {
    let normalizedVal = rawVal;

    switch (node) {
        case 'records': {
            const incomingRaw = _toFbArray(rawVal);
            // Deduplicate incoming by id in case remote already contains duplicate entries
            const incomingSeen = new Set();
            const incoming = incomingRaw.filter(r => {
                if (!r || !r.id) return Boolean(r);
                if (incomingSeen.has(r.id)) return false;
                incomingSeen.add(r.id);
                return true;
            });

            const isDirty = (typeof isFbNodeDirty === 'function' && isFbNodeDirty('records'));
            if (isRemote && isDirty && Array.isArray(records) && records.length) {
                // Only merge when local browser actually has unsaved changes (isDirty === true).
                // Never resurrect locally-deleted records or duplicate locally-edited vouchers.
                const deletedIds = new Set(
                    (Array.isArray(deletedRecords) ? deletedRecords : [])
                        .map(d => d && d.id)
                        .filter(Boolean)
                );
                const localById = new Map();
                const localVoucherMaxTs = new Map();
                records.forEach(r => {
                    if (!r) return;
                    if (r.id) localById.set(r.id, r);
                    const vNorm = (r.voucher || '').trim().toLowerCase();
                    if (vNorm && vNorm !== '—') {
                        const ts = Date.parse(r.updatedAt || r.createdAt || '') || 0;
                        if (!localVoucherMaxTs.has(vNorm) || ts > localVoucherMaxTs.get(vNorm)) {
                            localVoucherMaxTs.set(vNorm, ts);
                        }
                    }
                });

                const remoteVoucherMaxTs = new Map();
                incoming.forEach(r => {
                    if (!r) return;
                    const vNorm = (r.voucher || '').trim().toLowerCase();
                    if (vNorm && vNorm !== '—') {
                        const ts = Date.parse(r.updatedAt || r.createdAt || '') || 0;
                        if (!remoteVoucherMaxTs.has(vNorm) || ts > remoteVoucherMaxTs.get(vNorm)) {
                            remoteVoucherMaxTs.set(vNorm, ts);
                        }
                    }
                });

                // Keep remote records that weren't deleted locally and don't belong to a voucher edited more recently locally
                const keptIncoming = incoming.filter(r => {
                    if (!r) return false;
                    if (r.id && deletedIds.has(r.id)) return false;
                    if (r.id && localById.has(r.id)) return false;
                    const vNorm = (r.voucher || '').trim().toLowerCase();
                    if (vNorm && vNorm !== '—' && localVoucherMaxTs.has(vNorm)) {
                        const lTs = localVoucherMaxTs.get(vNorm) || 0;
                        const rTs = remoteVoucherMaxTs.get(vNorm) || 0;
                        if (lTs >= rTs) return false;
                    }
                    return true;
                });

                records = [...keptIncoming, ...records];
                if (typeof _dirtyFbNodes !== 'undefined') _dirtyFbNodes['records'] = true;
                if (typeof _pendingFbWrites !== 'undefined') _pendingFbWrites['records'] = JSON.stringify(records);
                if (typeof _persistDirtyMap === 'function') _persistDirtyMap();
                if (typeof _scheduleFbFlush === 'function') _scheduleFbFlush();
            } else {
                records = incoming;
            }
            normalizedVal = records;
            break;
        }
        case 'deletedRecords':
            deletedRecords = _toFbArray(rawVal);
            normalizedVal = deletedRecords;
            break;
        case 'payments': {
            const incoming = _toFbArray(rawVal);
            const isDirty = (typeof isFbNodeDirty === 'function' && isFbNodeDirty('payments'));
            if (Array.isArray(payments) && payments.length && isDirty) {
                const fbIds = new Set(incoming.map(p => p && p.id).filter(Boolean));
                const localOnly = payments.filter(p => p && p.id && !fbIds.has(p.id));
                payments = localOnly.length ? [...incoming, ...localOnly] : incoming;
            } else {
                payments = incoming;
            }
            normalizedVal = payments;
            break;
        }
        case 'parties':
            parties = _toFbArray(rawVal);
            normalizedVal = parties;
            break;
        case 'sectors':
            sectors = _toFbArray(rawVal);
            normalizedVal = sectors;
            break;
        case 'shirkas':
            shirkas = _toFbArray(rawVal);
            normalizedVal = shirkas;
            break;
        case 'transports':
            transports = _toFbArray(rawVal);
            normalizedVal = transports;
            break;
        case 'vehicleRates':
            vehicleRates = _toFbArray(rawVal);
            normalizedVal = vehicleRates;
            break;
        case 'transportNatures':
            transportNatures = _toFbArray(rawVal);
            normalizedVal = transportNatures;
            break;
        case 'partyCodes':
            partyCodes = (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) ? rawVal : {};
            normalizedVal = partyCodes;
            break;
        case 'dailyNotes': {
            const incoming = _toFbArray(rawVal);
            const isDirty = (typeof isFbNodeDirty === 'function' && isFbNodeDirty('dailyNotes'));
            if (Array.isArray(dailyNotes) && dailyNotes.length && isDirty) {
                const fbIds = new Set(incoming.map(n => n && (n.id || n.ref)).filter(Boolean));
                const localOnly = dailyNotes.filter(n => n && (n.id || n.ref) && !fbIds.has(n.id || n.ref));
                dailyNotes = localOnly.length ? [...incoming, ...localOnly] : incoming;
            } else {
                dailyNotes = incoming;
            }
            normalizedVal = dailyNotes;
            break;
        }
        case 'hajiParties':
            hajiParties = _toFbArray(rawVal);
            normalizedVal = hajiParties;
            break;
        case 'umrahBookings': {
            const incoming = _toFbArray(rawVal);
            const isDirty = (typeof isFbNodeDirty === 'function' && isFbNodeDirty('umrahBookings'));
            if (Array.isArray(umrahBookings) && umrahBookings.length && isDirty) {
                const fbIds = new Set(incoming.map(b => b && b.id).filter(Boolean));
                const localOnly = umrahBookings.filter(b => b && b.id && !fbIds.has(b.id));
                umrahBookings = localOnly.length ? [...incoming, ...localOnly] : incoming;
            } else if (!incoming.length && (rawVal === undefined || rawVal === null)) {
                try {
                    const localUB = JSON.parse(localStorage.getItem('uts_umrahBookings') || '[]');
                    if (Array.isArray(localUB) && localUB.length > 0 && !localStorage.getItem('uts_fb_has_cache')) {
                        umrahBookings = localUB;
                        normalizedVal = umrahBookings;
                        if (typeof svUB === 'function') svUB();
                        return;
                    }
                } catch (e) { }
                umrahBookings = incoming;
            } else {
                umrahBookings = incoming;
            }
            normalizedVal = umrahBookings;
            break;
        }
        case 'umrahVouchers': {
            const incoming = _toFbArray(rawVal);
            const isDirty = (typeof isFbNodeDirty === 'function' && isFbNodeDirty('umrahVouchers'));
            if (Array.isArray(umrahVouchers) && umrahVouchers.length && isDirty) {
                const fbIds = new Set(incoming.map(v => v && v.id).filter(Boolean));
                const localOnly = umrahVouchers.filter(v => v && v.id && !fbIds.has(v.id));
                umrahVouchers = localOnly.length ? [...incoming, ...localOnly] : incoming;
            } else if (!incoming.length && (rawVal === undefined || rawVal === null)) {
                try {
                    const localUV = JSON.parse(localStorage.getItem('uts_umrahVouchers') || '[]');
                    if (Array.isArray(localUV) && localUV.length > 0 && !localStorage.getItem('uts_fb_has_cache')) {
                        umrahVouchers = localUV;
                        normalizedVal = umrahVouchers;
                        if (typeof svUV === 'function') svUV();
                        return;
                    }
                } catch (e) { }
                umrahVouchers = incoming;
            } else {
                umrahVouchers = incoming;
            }
            normalizedVal = umrahVouchers;
            break;
        }
        case 'rolePermissions':
            if (rawVal && typeof rawVal === 'object') {
                if (typeof applyGranularPerms === 'function') applyGranularPerms(rawVal);
                normalizedVal = rolePermissions;
            } else {
                normalizedVal = rolePermissions;
            }
            break;
        case 'settings': {
            const s = (rawVal && typeof rawVal === 'object') ? rawVal : {};
            fbLogo = s.logo || null;
            fbAppName = s.appName || {};
            fbAppSub = s.appSub || {};
            normalizedVal = { logo: fbLogo || null, appName: fbAppName || {}, appSub: fbAppSub || {} };
            break;
        }
        default:
            return;
    }

    if (isRemote && typeof markFbNodeSynced === 'function') {
        const stillDirty = typeof isFbNodeDirty === 'function' && isFbNodeDirty(node);
        if (!stillDirty) {
            markFbNodeSynced(node, normalizedVal, serverTs);
        }
    }
}

function hydrateAllFromLocalCache() {
    const nodes = typeof FB_SYNC_NODES !== 'undefined' ? FB_SYNC_NODES : [
        'records', 'deletedRecords', 'payments', 'parties', 'sectors', 'shirkas',
        'transports', 'vehicleRates', 'transportNatures', 'partyCodes',
        'dailyNotes', 'hajiParties', 'umrahBookings', 'umrahVouchers',
        'rolePermissions', 'settings'
    ];
    let foundAny = false;
    nodes.forEach(node => {
        if (node === 'users') return;
        try {
            const raw = localStorage.getItem('uts_' + node);
            if (raw !== null) {
                foundAny = true;
                const parsed = JSON.parse(raw);
                _applySingleFbNode(node, parsed, { isRemote: false });
                if (typeof seedLastSyncedFromCache === 'function') {
                    seedLastSyncedFromCache(node, raw);
                }
            }
        } catch (e) { }
    });
    const explicitlyCached = (() => {
        try { return localStorage.getItem('uts_fb_has_cache') === '1'; } catch (e) { return false; }
    })();
    _applyDefaultsAndCleanup(false);
    return explicitlyCached || foundAny;
}

function _applyDefaultsAndCleanup(allowWrite) {
    const canPersistDefaults = Boolean(allowWrite) && (typeof canDo !== 'function' || canDo('entry') || canDo('settings'));
    const L = (typeof T !== 'undefined' && (T[lang] || T.ur)) ? (T[lang] || T.ur) : { defaultParties: [], defaultSectors: [] };

    // Auto-discover parties from existing records/payments; filter out any fake/dummy names
    const recParties = (records || []).map(r => r && r.party).filter(Boolean);
    const payParties = (payments || []).map(p => p && p.party).filter(Boolean);
    const combinedP = Array.from(new Set([...(parties || []), ...recParties, ...payParties]))
        .filter(p => !_LEGACY_PARTY_NAMES.has((p || '').trim()));
    if (combinedP.length !== (parties || []).length || (parties || []).some(p => _LEGACY_PARTY_NAMES.has((p || '').trim()))) {
        parties = combinedP;
        if (canPersistDefaults && typeof svP === 'function') svP();
    }

    // Auto-discover sectors from records if sectors is empty or smaller
    const recSectors = (records || []).map(r => r && r.sector).filter(Boolean);
    const combinedS = Array.from(new Set([...(sectors || []), ...recSectors]));
    if (combinedS.length !== (sectors || []).length) {
        sectors = combinedS;
        if (canPersistDefaults && typeof svS === 'function') svS();
    }

    // Auto-discover transports from records; filter out fake/dummy transports if not in records
    const recTransports = (records || []).map(r => r && r.transport).filter(Boolean);
    const combinedTr = Array.from(new Set([...(transports || []), ...recTransports]));
    const cleanedTr = combinedTr.filter(t => {
        const isDummy = (t === 'بس' || t === 'وین' || t === 'کار' || t === 'کوچ');
        if (isDummy && !recTransports.includes(t)) return false;
        return true;
    });
    if (cleanedTr.length !== (transports || []).length) {
        transports = cleanedTr;
        if (canPersistDefaults && typeof svTr === 'function') svTr();
    }

    if (!transportNatures || !transportNatures.length) {
        const saved = (records || []).map(r => r && r.transportNature).filter(Boolean);
        transportNatures = Array.from(new Set([..._defaultNaturesList(), ...saved]));
        if (canPersistDefaults && typeof svTN === 'function') svTN();
    }

    // Clean out fake/dummy shirkas; keep only user-defined shirkas and real records shirkas
    const recShirkas = (records || []).map(r => r && r.shirka).filter(Boolean);
    const combinedSh = Array.from(new Set([...(shirkas || []), ...recShirkas]))
        .filter(s => !_LEGACY_SHIRKA_NAMES.has((s || '').trim()));
    if (combinedSh.length !== (shirkas || []).length || (shirkas || []).some(s => _LEGACY_SHIRKA_NAMES.has((s || '').trim()))) {
        shirkas = combinedSh;
        if (canPersistDefaults && typeof svSh === 'function') svSh();
    }

    if (typeof getCode === 'function') {
        parties.forEach(p => getCode(p));
    }

    const cleanedHp = (hajiParties || []).filter(hp => !_LEGACY_HAJI_NAMES.has(hp));
    if (cleanedHp.length !== (hajiParties || []).length) {
        hajiParties = cleanedHp;
        if (canPersistDefaults && typeof svHP === 'function') svHP();
    } else if ((!hajiParties || !hajiParties.length) && Array.isArray(records) && records.length > 0) {
        const hSet = new Set();
        records.forEach(r => {
            if (r && r.newParty) {
                r.newParty.split(',').map(s => s.trim()).filter(Boolean).forEach(s => {
                    if (!_LEGACY_HAJI_NAMES.has(s)) hSet.add(s);
                });
            }
        });
        hajiParties = Array.from(hSet);
        if (hajiParties.length && canPersistDefaults && typeof svHP === 'function') svHP();
    }
}

function _refreshUiAfterNodes(changedNodes = null) {
    const allChanged = !changedNodes || changedNodes.size === 0;
    const has = (n) => allChanged || changedNodes.has(n);

    if (has('settings')) {
        if (typeof applyLogo === 'function') applyLogo(fbLogo);
        if (typeof loadAppName === 'function') loadAppName(lang);
    }
    if (has('parties') || has('sectors') || has('transports') || has('shirkas') || has('hajiParties') || has('transportNatures') || has('partyCodes') || has('records')) {
        if (typeof refreshAllDrops === 'function') refreshAllDrops();
    }

    const activePage = typeof document !== 'undefined' ? document.querySelector('.page.active') : null;
    if (activePage) {
        if (activePage.id === 'page-home' && typeof renderDashboard === 'function') renderDashboard();
        if (activePage.id === 'page-entry') {
            if (typeof initEntryPage === 'function') initEntryPage();
            else {
                if (typeof todayStats === 'function') todayStats();
                if (typeof fillTransportNatureDropdown === 'function') fillTransportNatureDropdown();
            }
        }
        if (activePage.id === 'page-payment' && typeof renderPayments === 'function') renderPayments();
        if (activePage.id === 'page-ledger') {
            if (typeof switchToTab === 'function') switchToTab('ledger');
            else if (typeof renderLedger === 'function') renderLedger();
        }
        if (activePage.id === 'page-records') {
            if (typeof initRecordsPage === 'function') initRecordsPage();
            else if (typeof filterRecords === 'function') filterRecords();
        }
        if (activePage.id === 'page-dailynote') {
            if (typeof fillTransportNatureDropdown === 'function') fillTransportNatureDropdown();
            if (typeof renderDailyNoteReport === 'function') renderDailyNoteReport();
        }
        if (activePage.id === 'page-report' && typeof genReport === 'function') genReport();
        if (activePage.id === 'page-admin' && typeof renderAdminPanel === 'function') renderAdminPanel();
        if (activePage.id === 'page-umrah') {
            if (has('umrahBookings') && typeof renderUmrahBookings === 'function') renderUmrahBookings();
            if ((has('umrahVouchers') || has('umrahBookings')) && typeof renderUmrahVouchers === 'function') renderUmrahVouchers();
        }
        if (activePage.id === 'page-settings') {
            if (typeof renderRateList === 'function') renderRateList();
            if (typeof renderPartyList === 'function') renderPartyList();
            if (typeof renderSectorList === 'function') renderSectorList();
            if (typeof renderTransportList === 'function') renderTransportList();
            if (typeof renderNatureList === 'function') renderNatureList();
            if (typeof renderShirkaList === 'function') renderShirkaList();
            if (typeof renderHajiPartyList === 'function') renderHajiPartyList();
        }
        if (activePage.id === 'page-ksa-detail' && typeof onKsaDetailPageShow === 'function') {
            onKsaDetailPageShow();
        }
    }

    if (has('rolePermissions')) {
        if (typeof enforcePermissions === 'function') enforcePermissions();
    }
    if (typeof updateFbSyncIndicator === 'function') updateFbSyncIndicator();
}

async function _finishDataBoot(changedNodes = null) {
    if (typeof setCurrentUserRole === 'function' && loggedInUser) {
        setCurrentUserRole(loggedInUser, typeof currentUserProfile !== 'undefined' ? currentUserProfile : null);
    }
    isFirebaseReady = true;
    const fbLoader = typeof document !== 'undefined' ? document.getElementById('firebase-loader') : null;
    if (fbLoader) fbLoader.style.display = 'none';

    if (!_appBootDone) {
        _appBootDone = true;
        if (typeof applyLogo === 'function') applyLogo(fbLogo);
        if (typeof setLang === 'function') setLang(lang);
        if (typeof checkAuth === 'function') checkAuth();
        if (typeof refreshAllDrops === 'function') refreshAllDrops();
        if (loggedInUser && typeof showPage === 'function' && typeof currentActiveTab !== 'undefined') {
            showPage(currentActiveTab);
        }
        const eDate = typeof document !== 'undefined' ? document.getElementById('e-date') : null;
        if (eDate && typeof today === 'function') eDate.value = today();
        const pDate = typeof document !== 'undefined' ? document.getElementById('p-date') : null;
        if (pDate && typeof today === 'function') pDate.value = today();
        if (typeof setNextVoucher === 'function') setNextVoucher();
        if (typeof renderDailyNoteReport === 'function') renderDailyNoteReport();
    } else if (changedNodes && changedNodes.size > 0) {
        _refreshUiAfterNodes(changedNodes);
    }

    syncMetaListenerWithMode();
    if (typeof updateFbSyncIndicator === 'function') updateFbSyncIndicator();
}

function _withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('FIREBASE_TIMEOUT')), ms);
        promise.then(
            v => { clearTimeout(timer); resolve(v); },
            err => { clearTimeout(timer); reject(err); }
        );
    });
}

function detachSmartMetaListener() {
    if (_metaListenerRef && typeof sbClient !== 'undefined' && sbClient) {
        try { sbClient.removeChannel(_metaListenerRef); } catch (e) { }
    }
    _metaListenerRef = null;
    _metaListenerHandler = null;
}

function attachSmartMetaListener() {
    detachSmartMetaListener();
    if (typeof sbClient === 'undefined' || !sbClient || !loggedInUser) return;
    if (typeof getFbSyncMode === 'function' && getFbSyncMode() !== 'live') return;

    try {
        _metaListenerRef = sbClient.channel('app_data_live')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'app_data' }, (payload) => {
                const row = payload.new;
                if (!row || !row.node_name) return;
                const node = row.node_name;
                if (typeof isFbNodeDirty === 'function' && isFbNodeDirty(node)) return;

                const rTs = row.updated_at ? new Date(row.updated_at).getTime() : Date.now();
                const lTs = Number((typeof getLocalFbMeta === 'function' ? getLocalFbMeta() : {})[node] || 0);
                if (rTs <= lTs) return;

                const updated = new Set([node]);
                _applySingleFbNode(node, row.data, {
                    isRemote: true,
                    serverTs: rTs,
                    mergeRecords: false
                });
                if (typeof setFbLastCheckAt === 'function') setFbLastCheckAt(Date.now());
                _refreshUiAfterNodes(updated);
            })
            .subscribe();
    } catch (e) {
        console.warn('Supabase realtime listener setup error:', e);
    }
}

function syncMetaListenerWithMode() {
    const mode = typeof getFbSyncMode === 'function' ? getFbSyncMode() : 'eco';
    if (mode === 'live' && loggedInUser) {
        attachSmartMetaListener();
    } else {
        detachSmartMetaListener();
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    if (typeof loadComponentPages === 'function') {
        await loadComponentPages();
    }

    window.loadData = async (options = {}) => {
        if (typeof options === 'boolean') options = { force: options };
        const force = Boolean(options && options.force);
        const forceFull = Boolean(options && options.forceFull);

        if (_loadDataPromise) return _loadDataPromise;

        _loadDataPromise = (async () => {
            if (typeof sbClient === 'undefined' || !sbClient || !sbClient.auth) {
                if (typeof clearSessionState === 'function') clearSessionState();
                await _finishDataBoot(null);
                return;
            }

            let session = null;
            try {
                const { data: sessionRes } = await sbClient.auth.getSession();
                session = sessionRes ? sessionRes.session : null;
            } catch (e) {
                session = null;
            }

            if (!session || !session.user || !loggedInUser) {
                if (typeof clearSessionState === 'function') clearSessionState();
                isFirebaseReady = true;
                const fbLoader = typeof document !== 'undefined' ? document.getElementById('firebase-loader') : null;
                if (fbLoader) fbLoader.style.display = 'none';
                if (typeof checkAuth === 'function') checkAuth();
                return;
            }

            const hasCache = hydrateAllFromLocalCache();
            const syncMode = typeof getFbSyncMode === 'function' ? getFbSyncMode() : 'eco';
            const ttlMs = (typeof getFbCacheTtlSec === 'function' ? getFbCacheTtlSec() : 180) * 1000;
            const lastCheck = typeof getFbLastCheckAt === 'function' ? getFbLastCheckAt() : 0;
            const cacheFresh = hasCache && ttlMs > 0 && (Date.now() - lastCheck) < ttlMs;

            // Eco/Manual cache hit: 0 remote reads!
            if (!force && !forceFull && hasCache && (syncMode === 'manual' || (syncMode === 'eco' && cacheFresh))) {
                if (typeof _fbQuotaStats !== 'undefined') _fbQuotaStats.cacheHits++;
                if (typeof flushPendingFbWrites === 'function') {
                    flushPendingFbWrites();
                }
                _applyDefaultsAndCleanup(true);
                await _finishDataBoot(null);
                return;
            }

            try {
                // Timeout helper to prevent infinite network hangs (12s allows normal cloud latency)
                const withTimeout = (prom, ms = 12000) => {
                    let t;
                    return Promise.race([
                        prom,
                        new Promise((_, reject) => { t = setTimeout(() => reject(new Error('Supabase request timeout (' + ms + 'ms)')), ms); })
                    ]).finally(() => clearTimeout(t));
                };

                // Always push local pending edits BEFORE reading remote data so nothing local is overwritten
                if (typeof flushPendingFbWrites === 'function') {
                    try {
                        await withTimeout(flushPendingFbWrites(), 6000);
                    } catch (e) {
                        console.warn('flushPendingFbWrites note:', e && e.message);
                    }
                }

                const { data: rows, error } = await withTimeout(
                    sbClient.from('app_data').select('node_name, data, updated_at').neq('node_name', 'users'),
                    12000
                );

                if (error) {
                    throw error;
                }

                if (typeof _fbQuotaStats !== 'undefined') _fbQuotaStats.nodeReads += (rows ? rows.length : 1);

                // Sync any local nodes that don't exist in Supabase yet (only for roles allowed to write)
                const canWriteMissing = typeof canDo !== 'function' || canDo('entry') || canDo('settings');
                const remoteNodeSet = new Set((rows || []).map(r => r && r.node_name));
                const missingRows = [];
                const nowIso = new Date().toISOString();
                const nodes = typeof FB_SYNC_NODES !== 'undefined' ? FB_SYNC_NODES : [];

                if (canWriteMissing) {
                    nodes.forEach(node => {
                        if (node === 'users') return;
                        if (node === 'rolePermissions' && typeof isSuperAdmin !== 'undefined' && !isSuperAdmin) return;
                        if (node === 'settings' && typeof canDo === 'function' && !canDo('settings')) return;
                        if (!remoteNodeSet.has(node)) {
                            const raw = localStorage.getItem('uts_' + node);
                            if (raw !== null) {
                                try {
                                    missingRows.push({
                                        node_name: node,
                                        data: JSON.parse(raw),
                                        updated_at: nowIso
                                    });
                                } catch (e) { }
                            }
                        }
                    });
                }

                if (missingRows.length > 0) {
                    console.log('Syncing missing local nodes to Supabase:', missingRows.map(r => r.node_name));
                    try {
                        await withTimeout(sbClient.from('app_data').upsert(missingRows, { onConflict: 'node_name' }), 5000);
                    } catch (e) {
                        console.warn('Upsert missing rows note:', e && e.message);
                    }
                }

                const changed = new Set();
                // Apply deletedRecords before records so record merging sees up-to-date deletions
                const orderedRows = [...(rows || [])].sort((a, b) => {
                    if (a?.node_name === 'deletedRecords' && b?.node_name !== 'deletedRecords') return -1;
                    if (b?.node_name === 'deletedRecords' && a?.node_name !== 'deletedRecords') return 1;
                    return 0;
                });
                orderedRows.forEach(r => {
                    if (!r || !r.node_name || r.node_name === 'users') return;
                    const rTs = r.updated_at ? new Date(r.updated_at).getTime() : Date.now();
                    _applySingleFbNode(r.node_name, r.data, {
                        isRemote: true,
                        serverTs: rTs,
                        mergeRecords: false
                    });
                    changed.add(r.node_name);
                });

                try { localStorage.setItem('uts_fb_has_cache', '1'); } catch (e) { }
                if (typeof setFbLastCheckAt === 'function') setFbLastCheckAt(Date.now());
                if (typeof _fbQuotaStats !== 'undefined') _fbQuotaStats.lastError = '';
                console.log("Supabase sync successful: " + (rows ? rows.length : 0) + " nodes loaded.");
                _applyDefaultsAndCleanup(true);
                await _finishDataBoot(changed);

            } catch (error) {
                console.info("Supabase sync note: " + ((error && error.message) || 'Cloud pending') + " — Using local data.");
                if (typeof _fbQuotaStats !== 'undefined') _fbQuotaStats.lastError = (error && error.message) || 'Read error';

                // Check if user was disabled or session invalidated server-side
                const isAuthErr = Boolean(error && (error.status === 401 || error.status === 403 || error.code === '42501' || /jwt|auth|permission|row-level/i.test(error.message || '')));
                if (isAuthErr && typeof fetchCurrentUserProfile === 'function') {
                    try {
                        const { profile } = await fetchCurrentUserProfile(session.user);
                        if (!profile || profile.disabled === true) {
                            await sbClient.auth.signOut().catch(() => {});
                            if (typeof clearSessionState === 'function') clearSessionState();
                            if (typeof checkAuth === 'function') checkAuth();
                            if (profile && profile.disabled === true) {
                                al('al-login', 'یہ اکاؤنٹ غیر فعال ہے۔ ایڈمن سے رابطہ کریں', 'er');
                            }
                            return;
                        }
                    } catch (e) { }
                }

                if (!hasCache) {
                    showFirebaseStatusNotice(error);
                }
                _applyDefaultsAndCleanup(false);
                await _finishDataBoot(null);
            }
        })().finally(() => {
            _loadDataPromise = null;
        });

        return _loadDataPromise;
    };

    window.syncFirebaseNow = async function syncFirebaseNow(forceFull = false) {
        if (typeof window.loadData === 'function') {
            await window.loadData({ force: true, forceFull: Boolean(forceFull) });
        }
    };
    window.attachSmartMetaListener = attachSmartMetaListener;
    window.detachSmartMetaListener = detachSmartMetaListener;
    window.syncMetaListenerWithMode = syncMetaListenerWithMode;
    window.hydrateAllFromLocalCache = hydrateAllFromLocalCache;

    const setupAuthAndBoot = async (user) => {
        if (user && typeof sbClient !== 'undefined' && sbClient && sbClient.auth && typeof fetchCurrentUserProfile === 'function') {
            const { profile, error } = await fetchCurrentUserProfile(user);
            const isDisabled = Boolean(profile && profile.disabled === true);
            const isAuthReject = Boolean(error && (error.status === 401 || error.status === 403 || /jwt|auth|expired|invalid/i.test(error.message || '')));

            if (isDisabled || (!error && !profile) || isAuthReject) {
                await sbClient.auth.signOut().catch(() => {});
                if (typeof clearSessionState === 'function') clearSessionState();
                detachSmartMetaListener();
                if (!isFirebaseReady) {
                    isFirebaseReady = true;
                    const fbLoader = document.getElementById('firebase-loader');
                    if (fbLoader) fbLoader.style.display = 'none';
                }
                if (typeof checkAuth === 'function') checkAuth();
                if (isDisabled && typeof al === 'function') {
                    al('al-login', 'یہ اکاؤنٹ غیر فعال ہے۔ ایڈمن سے رابطہ کریں', 'er');
                }
                return;
            }

            if (profile) {
                currentUserProfile = profile;
                if (typeof window !== 'undefined') window.currentUserProfile = profile;
                loggedInUser = typeof extractUsernameFromAuth === 'function'
                    ? extractUsernameFromAuth(user, profile)
                    : (profile.username || (user.email || '').split('@')[0]);
                hydrateAllFromLocalCache();
                if (typeof setCurrentUserRole === 'function') setCurrentUserRole(loggedInUser, profile);

                const fbLoader = typeof document !== 'undefined' ? document.getElementById('firebase-loader') : null;
                if (fbLoader) fbLoader.style.display = 'none';

                if (isSuperAdmin && typeof fetchAllProfiles === 'function') {
                    fetchAllProfiles().catch(() => {});
                }
                if (typeof window.loadData === 'function') window.loadData();
                return;
            }
        }

        // Unauthenticated or unverified state: keep sensitive arrays empty and show login screen
        if (typeof clearSessionState === 'function') {
            clearSessionState();
        } else {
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
        }
        if (typeof _cleanupLegacyAuthStorage === 'function') _cleanupLegacyAuthStorage();
        detachSmartMetaListener();
        if (!isFirebaseReady) {
            isFirebaseReady = true;
            const fbLoader = document.getElementById('firebase-loader');
            if (fbLoader) fbLoader.style.display = 'none';
        }
        if (typeof checkAuth === 'function') checkAuth();
    };

    // Safety watchdog: guarantee loader is hidden within 2.5s even if network or auth hangs
    setTimeout(() => {
        const fbLoader = typeof document !== 'undefined' ? document.getElementById('firebase-loader') : null;
        if (fbLoader && fbLoader.style.display !== 'none') {
            console.warn('Firebase loader safety timeout triggered: Dismissing loader to display local app');
            fbLoader.style.display = 'none';
            if (!isFirebaseReady) isFirebaseReady = true;
            if (typeof checkAuth === 'function') checkAuth();
        }
    }, 2500);

    let authBootTriggered = false;
    const triggerBootOnce = (user) => {
        if (authBootTriggered) return;
        authBootTriggered = true;
        setupAuthAndBoot(user);
    };

    if (typeof sbClient !== 'undefined' && sbClient && sbClient.auth) {
        sbClient.auth.onAuthStateChange((event, session) => {
            if (event === 'INITIAL_SESSION') {
                triggerBootOnce(session ? session.user : null);
            } else if (event === 'SIGNED_OUT') {
                if ((typeof _interactiveLoginInProgress === 'undefined' || !_interactiveLoginInProgress) && loggedInUser) {
                    if (typeof clearSessionState === 'function') clearSessionState();
                    detachSmartMetaListener();
                    if (typeof checkAuth === 'function') checkAuth();
                }
            } else if (event === 'SIGNED_IN') {
                if ((typeof _interactiveLoginInProgress === 'undefined' || !_interactiveLoginInProgress) && !loggedInUser && session && session.user) {
                    setupAuthAndBoot(session.user);
                }
            }
        });
        // Fallback: If INITIAL_SESSION does not fire within 350ms, check getSession directly
        setTimeout(() => {
            if (!authBootTriggered) {
                if (typeof sbClient.auth.getSession === 'function') {
                    sbClient.auth.getSession().then(({ data }) => {
                        triggerBootOnce(data && data.session ? data.session.user : null);
                    }).catch(() => {
                        triggerBootOnce(null);
                    });
                } else {
                    triggerBootOnce(null);
                }
            }
        }, 350);
    } else {
        triggerBootOnce(null);
    }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//  EXPOSE FUNCTIONS GLOBALLY
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
window.verifyPassword = verifyPassword;
window.confirmDeleteModal = confirmDeleteModal;
window.closeDeleteModal = closeDeleteModal;
window.login = login;
window.logout = logout;
window.addUser = addUser;
window.deleteUser = deleteUser;
window.toggleUserDisabled = toggleUserDisabled;
window.changeUserRole = changeUserRole;
window.renderAdminUserTable = renderAdminUserTable;
window.renderAdminPanel = renderAdminPanel;
window.switchAdminTab = switchAdminTab;
window.onPermToggle = onPermToggle;
window.savePermissions = savePermissions;
window.saveAdminUsers = saveAdminUsers;
window.canDo = canDo;
window.getMyPerms = getMyPerms;
window.enforcePermissions = enforcePermissions;
window.applyGranularPerms = applyGranularPerms;
window.setLang = setLang;
window.showPage = showPage;
window.addFromSettings = addFromSettings;
window.deleteItem = deleteItem;
window.onTransportChange = onTransportChange;
window.calcE = calcE;
window.addEntry = addEntry;
window.editRecord = editRecord;
window.deleteRecord = deleteRecord;
window.clearEntryForm = clearEntryForm;
window.addPayment = addPayment;
window.deletePay = deletePay;
window.clearLedgerFilter = clearLedgerFilter;
window.renderLedger = renderLedger;
window.filterRecords = filterRecords;
window.clearFilter = clearFilter;
window.toggleReportParty = toggleReportParty;
window.genReport = genReport;
window.printCurrentPage = printCurrentPage;
window.exportReportExcel = exportReportExcel;
window.exportLedgerExcel = exportLedgerExcel;
window.tripTypeLabel = tripTypeLabel;
window.clearDailyNoteReport = clearDailyNoteReport;
window.renderDailyNoteReport = renderDailyNoteReport;
window.fillTransportNatureDropdown = fillTransportNatureDropdown;
window.handleLogoUpload = handleLogoUpload;
window.handleLogoDrop = handleLogoDrop;
window.removeLogo = removeLogo;
window.saveAppSettings = saveAppSettings;
window.switchSettingsTab = switchSettingsTab;
window.editItem = editItem;
window.cancelEditItem = cancelEditItem;
window.saveItemEdit = saveItemEdit;
window.sdFilter = sdFilter;
window.sdOpen = sdOpen;
window.sdBlur = sdBlur;
window.sdSelect = sdSelect;
window.openModal = openModal;
window.closeModal = closeModal;
window.confirmModal = confirmModal;
window.todayStats = todayStats;
window.renderUsers = renderUsers;
window.renderPartyList = renderPartyList;
window.renderSectorList = renderSectorList;
window.renderTransportList = renderTransportList;
window.renderNatureList = renderNatureList;
window.renderShirkaList = renderShirkaList;
window.renderHajiPartyList = renderHajiPartyList;
window.svTN = svTN;
window.renderPayments = renderPayments;
window.renderPayHead = renderPayHead;
window.renderRecHead = renderRecHead;
window.renderRecords = renderRecords;
window.setNextVoucher = setNextVoucher;
window.genVoucher = genVoucher;
window.uid = uid;
window.fd = fd;
window.sar = sar;
window.today = today;
window.getCode = getCode;
window.genCode = genCode;
window.isSharing = isSharing;
window.formatTime12 = formatTime12;
window.L_arrow = L_arrow;
window.togglePasswordVisibility = togglePasswordVisibility;
window.exportReportExcel = exportReportExcel;
window.exportLedgerExcel = exportLedgerExcel;
window.copyVoucher = copyVoucher;
window.closeCopyModal = closeCopyModal;
window.confirmCopyVoucher = confirmCopyVoucher;
window.openEditRecordModal = typeof openEditRecordModal !== 'undefined' ? openEditRecordModal : null;
window.closeEditRecordModal = typeof closeEditRecordModal !== 'undefined' ? closeEditRecordModal : null;
window.saveRecordEditModal = typeof saveRecordEditModal !== 'undefined' ? saveRecordEditModal : null;
window.calcEditRecordTotal = typeof calcEditRecordTotal !== 'undefined' ? calcEditRecordTotal : null;
window.toggleEditFlightDetails = typeof toggleEditFlightDetails !== 'undefined' ? toggleEditFlightDetails : null;
window.filterTableColumns = filterTableColumns;
window.switchRecordsTab = switchRecordsTab;
window.toggleRecordCheck = toggleRecordCheck;
window.filterPayments = filterPayments;

// ← یہ فنکشن بھی گلوبل کر دیں تاکہ app.js کال کر سکے
window.initRecordsPage = initRecordsPage;
window.exportAllDataBackup = typeof exportAllDataBackup !== 'undefined' ? exportAllDataBackup : null;
window.copyBackupToClipboard = typeof copyBackupToClipboard !== 'undefined' ? copyBackupToClipboard : null;
window.importAllDataBackup = typeof importAllDataBackup !== 'undefined' ? importAllDataBackup : null;
window.pasteBackupFromPrompt = typeof pasteBackupFromPrompt !== 'undefined' ? pasteBackupFromPrompt : null;
window.openKsaDetail = typeof openKsaDetail !== 'undefined' ? openKsaDetail : null;
window.ksaDetailGoBack = typeof ksaDetailGoBack !== 'undefined' ? ksaDetailGoBack : null;
window.ksaDetailChangeDate = typeof ksaDetailChangeDate !== 'undefined' ? ksaDetailChangeDate : null;
window.renderKsaDetailTable = typeof renderKsaDetailTable !== 'undefined' ? renderKsaDetailTable : null;
window.onKsaDetailPageShow = typeof onKsaDetailPageShow !== 'undefined' ? onKsaDetailPageShow : null;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//  FIREBASE STATUS NOTICE
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
function showFirebaseStatusNotice(error) {
    const isPerm = Boolean(error && (error.code === '42501' || error.status === 401 || error.status === 403 || /permission|rls|row-level|jwt|auth/i.test(error.message || '')));
    let msg = isPerm
        ? '🔒 سپابیس (Supabase) اجازت یا سیشن کی تصدیق نہیں ہو سکی — براہ کرم دوبارہ لاگ ان کریں۔'
        : '⚠️ سپابیس (Supabase) ڈیٹا بیس سے رابطہ نہیں ہو سکا — لوکل ڈیٹا استعمال ہو رہا ہے۔';
    let el = document.getElementById('fb-status-banner');
    if (!el) {
        el = document.createElement('div');
        el.id = 'fb-status-banner';
        el.className = 'no-print';
        el.style.cssText = `
            background: ${isPerm ? '#FEF2F2' : '#FFFBEB'};
            color: ${isPerm ? '#991B1B' : '#92400E'};
            border-bottom: 1px solid ${isPerm ? '#F87171' : '#FCD34D'};
            padding: 10px 18px;
            font-size: 13.5px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            position: sticky;
            top: 0;
            z-index: 9999;
            direction: rtl;
        `;
        const wrap = document.querySelector('.app-main') || document.body;
        wrap.prepend(el);
    }
    el.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;">
            <span style="font-size:16px;">${isPerm ? '🔒' : '📡'}</span>
            <span>${msg}</span>
        </div>
        <button onclick="this.parentElement.remove()" style="background:none;border:none;cursor:pointer;font-size:16px;color:inherit;">✕</button>
    `;
}
window.showFirebaseStatusNotice = showFirebaseStatusNotice;
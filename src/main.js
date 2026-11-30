const { app, BrowserWindow, ipcMain, protocol, Tray, Menu, nativeImage, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { findCredentials, LcuClient } = require('./lcu');
const { loadGameData, loadMastery } = require('./gamedata');
const engine = require('./engine');
const { OpggProvider, mergeStats } = require('./opgg');
const { LOADING_PHASES, readLoadingPlayers, visibilityStats, playerCard, playerKey, refreshPlayerStats } = require('./players');
const { lanePlan } = require('./laneplan');
const { laneVariantOptions, compareLaneVariants } = require('./lane-variants');
const { botLanePlan, rememberAllyRoles } = require('./bot-plan');
const { PickPools, comparison: comparePoolPicks } = require('./pick-pool');
const { poolBans } = require('./pool-bans');
let pickPools;
const { gamePlan } = require('./gameplan');
const crypto = require('crypto');
const { initUpdates } = require('./updater');
const { createDesktop, DEFAULT_SHORTCUT } = require('./desktop');
const { roleQuestsEnabled } = require('./rolequests');
const { ChoiceStore, choiceKey, savedRunes, runeSignature, validateChoices, compatibleSavedChoices, validateRunes, serialQueue } = require('./choices');
const draftlab = require('./draftlab');
const { createReport, readReport } = require('./build-report');
const { normalizeExpectation } = require('./build-expectation');
const { ReplayLibrary, replayEntries, checkReplay } = require('./replay-checks');
let replayLibrary;
const mayhem = require('./mayhem');
const { LiveClient, componentCredit } = require('./liveclient');
const { shopPlan } = require('./shop-plan');
const { itemFitsResource } = require('./itemrules');
const liveClient = new LiveClient();
const augmentVision = require('./augment-vision');
const augmentScreen = require('./augment-screen');
const {WindowsOcr}=require('./windows-ocr');
const windowsOcr=new WindowsOcr();
const {AugmentClicks}=require('./augment-clicks');
const augmentClicks=new AugmentClicks();
const {AugmentOverlay}=require('./augment-overlay');
let augmentOverlay=null;
// Odznaki są widoczne tylko, gdy gra ma fokus, a karty były na ostatnich klatkach.
const OVERLAY_FRESH_MS=1600;
const overlayVisible=()=>settings.augmentOverlay!==false && augmentClicks.active() && !!loading?.overlayCardsAt && Date.now()-loading.overlayCardsAt<OVERLAY_FRESH_MS;
const augmentOffers=require('./augment-offers');
const {testOfferScreenshot}=require('./augment-screenshot');
const screenshotOcr=new WindowsOcr();
const {compareAugments,compareKnown}=require('./mayhem-compare');
const {activationFor,questProgress}=require('./mayhem-cost');
const {headlinerView}=require('./headliners');
const {synergies}=require('./augment-synergies');
const {MatchReview}=require('./match-review');
const { MatchupNotes, matchupContexts, recordMatchup } = require('./matchup-notes');
const { MayhemFavorites } = require('./mayhem-favorites');
const {augmentImpact}=require('./augment-impact');
const {readoutFor,BuildChanges}=require('./build-insight');
const {purchaseKey,canBuy,withPurchaseGoal,PurchaseGoal}=require('./next-purchase');
const {skipChoices,replacement}=require('./match-skips');
const {dataFreshness,patchOf}=require('./data-freshness');
let purchaseGoal;
const {ownerKey,gameId:validGameId,ResultResolver}=require('./match-result');
const training = require('./training');
const resultResolver=new ResultResolver();
const {HeadlinerConsensus,automaticHeadliner,applyHeadliner}=require('./headliner-vision');
const headlinerConsensus=new HeadlinerConsensus();
let matchReview;
let matchupNotes;
let mayhemFavorites;
const {AugmentTrace}=require('./augment-trace');
const offerTracker=new augmentOffers.OfferTracker(traceAugment);
const offerHistory=require('./offer-history');
const augmentCatalog=require('./augment-catalog');
const visionCatalog=augmentCatalog.augments;
const visionConsensus = new augmentVision.Consensus();
let visionConfig = null, visionRevision = 0, visionToken = '', visionLastFrame = 0;
const { isAram, modeFromFlow } = require('./modes');
const { writeRunePage } = require('./rune-import');
const offlineGame = require('./gamedata').buildGameData(require('../data/catalog.json'));
const choiceWrites = serialQueue();
let choicesStore;
let mayhemSession;
const withChoices = (alias, state) => ({ ...state, choices: choicesStore?.get(alias, state) || {} });
const buildFor = (alias, state) => ({ ...engine.buildFor(alias, withChoices(alias, state), game, data), scope: choiceKey(alias, state) });
const runesFor = (alias, state = lastSelectState) => engine.runePageFor(alias, game, data, withChoices(alias, state));

const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();

protocol.registerSchemesAsPrivileged([{ scheme: 'lcuasset', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let desktop = null;
let lcu = null;
let game = null;
let lastSessionJson = '';
let lastState = null;
let polling = false;

// Dane użytkownika (champions.json w folderze aplikacji w AppData) mają pierwszeństwo przed wbudowanymi.
// Gdy aplikacja dostaje nowszą wersję danych, stary plik użytkownika trafia do kopii zapasowej.
function loadData() {
  const userFile = path.join(app.getPath('userData'), 'champions.json');
  const bundledFile = path.join(__dirname, '..', 'data', 'champions.json');
  const bundled = JSON.parse(fs.readFileSync(bundledFile, 'utf8'));
  let user = null;
  try { user = JSON.parse(fs.readFileSync(userFile, 'utf8')); } catch { /* brak pliku lub błąd składni */ }
  if (!user || (user.version || 1) < bundled.version) {
    try {
      if (fs.existsSync(userFile)) fs.copyFileSync(userFile, userFile.replace(/\.json$/, `.backup-v${(user && user.version) || 1}.json`));
      fs.copyFileSync(bundledFile, userFile);
      user = bundled;
    } catch { /* brak uprawnień, użyj wbudowanych */ }
  }
  if (!user) return { data: bundled, file: bundledFile };
  // Brakujące sekcje uzupełnij z wbudowanych danych.
  return { data: { ...bundled, ...user }, file: userFile };
}
let { data: baseData, file: dataFile } = { data: null, file: null };
// Dane efektywne = nasze dane + nakładka ze statystyk OP.GG.
let data = null;

// ---------- statystyki OP.GG ----------

const userFile = (name) => path.join(app.getPath('userData'), name);
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeJson = (file, value) => { try { fs.writeFileSync(file, JSON.stringify(value)); } catch { /* brak zapisu */ } };
const log = (line) => { try { fs.appendFileSync(userFile('log.txt'), `${new Date().toISOString()} ${line}\n`); } catch { /* brak zapisu */ } };

let settings = { stats: true, autoRunes: true, autoItemSet: true, autoPopup: true, launchAtLogin: false, keyboardShortcut: DEFAULT_SHORTCUT };
// Włączamy funkcje dopiero po potwierdzeniu obsługiwanej kolejki przez klienta.
let currentMode = 'unsupported';
let currentQueueId = null;
let trainingAccount = null;
let currentMayhemPool = 'KIWI';
let currentRoleQuests = false;
function detectMode(flow) {
  const gameMode = String((flow && flow.gameData && flow.gameData.queue && flow.gameData.queue.gameMode) || '').toUpperCase();
  const nextMode = modeFromFlow(flow);
  const queueId = flow?.gameData?.queue?.id ?? null;
  const pool = gameMode === 'KIWI_JADE' ? 'KIWI_JADE' : 'KIWI';
  const roleQuests = roleQuestsEnabled(flow);
  const changed = nextMode !== currentMode || queueId !== currentQueueId || pool !== currentMayhemPool || roleQuests !== currentRoleQuests;
  if (changed) {
    lastSessionJson = '';
    lastSelectState = null;
    lastFinal = null;
    lastImportedRunes = null;
    lastObservedRunes = null;
    autoRunes = { key:'', done:'', error:'' };
    autoItemSet = { key:'', done:'', error:'' };
    loading = null;
  }
  currentMode = nextMode;
  currentQueueId = queueId;
  currentMayhemPool = pool;
  currentRoleQuests = roleQuests;
  if (changed) {
    recomputeData();
    if (game && !stats.meta && (nextMode === 'classic' || nextMode === 'aram')) loadMeta();
  }
  return currentMode;
}
let provider = null;
const stats = { meta: null, analyses: {} };
const queue = [];
let running = 0;
let refreshTimer = null;

function recomputeData() {
  data = !['mayhem','practice'].includes(currentMode) && settings.stats && game ? mergeStats(baseData, stats, game) : baseData;
}

// Po nadejściu nowych statystyk przelicz widok (z małym opóźnieniem, żeby nie migał przy serii odpowiedzi).
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { recomputeData(); lastSessionJson = ''; loadingDirty = true; }, 400);
}

function initStats() {
  const poolFile = userFile('pick-pools.json');
  pickPools = new PickPools(readJson(poolFile, {}), value => {
    fs.writeFileSync(poolFile + '.tmp', JSON.stringify(value), 'utf8');
    fs.renameSync(poolFile + '.tmp', poolFile);
  });
  replayLibrary = new ReplayLibrary(readJson(userFile('saved-build-reports.json'),[]),entries=>{
    const file=userFile('saved-build-reports.json');
    fs.writeFileSync(file+'.tmp',JSON.stringify(entries)); fs.renameSync(file+'.tmp',file);
  });
  purchaseGoal=new PurchaseGoal(readJson(userFile('next-purchase.json'),null),value=>{
    const file=userFile('next-purchase.json');fs.writeFileSync(file+'.tmp',JSON.stringify(value));fs.renameSync(file+'.tmp',file);
  });
  try { visionConfig=augmentVision.migrateConfig(readJson(userFile('augment-screen.json'),null)); }
  catch { visionConfig={enabled:true,mode:'auto'}; }
  choicesStore = new ChoiceStore(readJson(userFile('choices.json'), {}), value => {
    const file = userFile('choices.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(value));
    fs.renameSync(file + '.tmp', file);
  });
  mayhemSession = new mayhem.MayhemSession(readJson(userFile('mayhem-session.json'), null), value => {
    const file = userFile('mayhem-session.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(value)); fs.renameSync(file + '.tmp', file);
  });
  settings = { ...settings, ...readJson(userFile('settings.json'), {}) };
  matchReview = new MatchReview(readJson(userFile('match-review.json'), {}), value => {
    const file=userFile('match-review.json');fs.writeFileSync(file+'.tmp',JSON.stringify(value));fs.renameSync(file+'.tmp',file);
  }, () => readJson(userFile('augment-diagnostics.json'), null));
  if(matchReview.value.active)matchReview.gap();
  const noteFile = userFile('matchup-notes.json');
  matchupNotes = new MatchupNotes(readJson(noteFile,[]), entries => {
    fs.writeFileSync(noteFile+'.tmp',JSON.stringify(entries),'utf8');
    fs.renameSync(noteFile+'.tmp',noteFile);
  });
  const favoritesFile = userFile('mayhem-favorites.json');
  mayhemFavorites = new MayhemFavorites(readJson(favoritesFile,[]), entries => {
    fs.writeFileSync(favoritesFile+'.tmp',JSON.stringify(entries),'utf8');
    fs.renameSync(favoritesFile+'.tmp',favoritesFile);
  });
  provider = new OpggProvider({
    endpoint: process.env.OPGG_ENDPOINT || undefined,
    cache: readJson(userFile('opgg-cache.json'), {}),
    saveCache: (cache) => writeJson(userFile('opgg-cache.json'), cache),
    log,
  });
}

function loadMeta() {
  if (!settings.stats || !game || currentMode === 'practice') return;
  provider.meta(game).then((meta) => {
    if (meta) { stats.meta = meta; scheduleRefresh(); }
  }).catch(() => {});
}

const attempted = new Map();

function requestAnalysis(alias, position, mode = currentMode, replace = true) {
  if (mode !== 'classic' && mode !== 'aram') return;
  // OP.GG wymaga pozycji; bez niej (champion spoza danych, zanim wczyta się meta) spróbujemy przy następnym odświeżeniu.
  // Na ARAM-ie pozycja nic nie zmienia, ale pole jest wymagane, więc wystarczy dowolna.
  if (mode === 'aram') position = position || 'middle';
  if (!settings.stats || !alias || !game || !position) return;
  const key = `${alias}:${position}:${mode}`;
  if (stats.analyses[alias] && stats.analyses[alias]._key === key) return;
  // Analiza dla innej roli lub trybu (np. Cho'Gath z topa, gdy grasz nim w jungli) nie może dawać run i czarów:
  // usuwamy ją od razu, do czasu nowej obowiązują własne dane.
  if (stats.analyses[alias] && replace) { delete stats.analyses[alias]; scheduleRefresh(); }
  if (queue.some((q) => q.key === key)) return;
  // Nieudane zapytanie ponawiaj najwcześniej po 5 minutach.
  if (Date.now() - (attempted.get(key) || 0) < 5 * 60 * 1000) return;
  attempted.set(key, Date.now());
  queue.push({ key, alias, position, mode });
  pump();
}

function pump() {
  while (running < 2 && queue.length) {
    const job = queue.shift();
    running++;
    provider.analysis(job.alias, job.position, game, job.mode).then((a) => {
      if (a) { stats.analyses[job.alias] = { ...a, _key: job.key }; scheduleRefresh(); }
    }).catch(() => {}).finally(() => { running--; pump(); });
  }
}

const roleOf = (alias) => ((data.champions[alias] || {}).roles || [])[0] || '';
const dataRole = (pos) => (pos === 'utility' ? 'support' : pos);

function draftPickPool(state) {
  const pool = comparePoolPicks(state, currentQueueId, game, data, pickPools);
  if (!pool || !state.banPhase || !state.myBanTurn) return pool;
  const bans = poolBans(state, pool, game, baseData, settings.stats ? stats.analyses : {});
  if (pool.cards.length === 2 && !bans.blocked) {
    for (const card of pool.cards) requestAnalysis(card.alias, dataRole(pool.role), 'classic');
  }
  return { ...pool, bans };
}

// Które analizy są potrzebne teraz: Twój champion, widoczni przeciwnicy, aktualne sugestie.
function requestNeeded(state, picks) {
  const aliasOf = (id) => game.championsById.get(id)?.alias;
  const myPos = dataRole(state.me ? state.me.position : '');
  // Twój champion i sugestie mają pierwszeństwo: przeciwnik tym samym championem nie podmienia ich analizy.
  const mine = new Set();
  if (state.me && state.me.championId) { const a = aliasOf(state.me.championId); mine.add(a); requestAnalysis(a, myPos || roleOf(a)); }
  for (const s of [...picks.list, ...(picks.masteryList || [])]) { mine.add(s.alias); requestAnalysis(s.alias, myPos || roleOf(s.alias)); }
  for (const e of state.enemies) if (e.championId) { const a = aliasOf(e.championId); requestAnalysis(a, roleOf(a), currentMode, !mine.has(a)); }
  for (const id of state.bench || []) requestAnalysis(aliasOf(id), roleOf(aliasOf(id)));
}

const shownBuildReports = new Map();
let reportSession = '';
function send(state) {
  state.compactShortcutLabel = desktop?.shortcutLabel() || null;
  const b=state.final?.build||state.build,analysisKey=b?.fromStats?stats.analyses[b.alias]?._key:null;
  const [analysisAlias,analysisRole,analysisMode]=(analysisKey||'').split(':');
  state.dataStatus=dataFreshness(game||offlineGame,{connected:!!lcu&&!['no-client','error'].includes(state.status),mode:state.mode||currentMode,
    analysisAt:analysisKey?provider?.cache?.[`analysis:${analysisAlias}:${analysisRole}${analysisMode==='aram'?':aram':''}`]?.at:null,baseSource:b?.baseSource,
    runeSource:(state.final?.myChampion||state.myChampion)?.runes?.runeSource});
  if(['idle','no-client'].includes(state.status))state.recentMatch=matchReview?.latest()||null;
  const session = b && ['champselect','loading-screen'].includes(state.status)
    ? JSON.stringify([state.status,loading?.gameId || loading?.sessionId || '',b.alias,b.mode]) : '';
  if (session !== reportSession) { shownBuildReports.clear(); reportSession = session; }
  if (session && game && lastSelectState?.mode === b.mode && game.championsById.get(lastSelectState.me?.championId)?.alias === b.alias) {
    const report = createReport(withChoices(b.alias,lastSelectState),b,game,{
      version:app.getVersion(),patch:state.dataStatus.version,gold:b.shop?.gold
    });
    b.reportToken = crypto.createHash('sha256').update(session).update(JSON.stringify(report)).digest('hex');
    const skipped=b.matchSkips && mayhemSession.value?.skips?.findLast(entry=>b.mayhem.skipped.includes(entry.id));
    shownBuildReports.set(b.reportToken,{report,skipped});
    if (shownBuildReports.size > 8) shownBuildReports.delete(shownBuildReports.keys().next().value);
  }
  if(visionToken && (state.status!=='loading-screen' || !state.final?.build?.mayhem
    ||state.final.build.mayhem.matchKey!==lastState?.final?.build?.mayhem?.matchKey))stopVisionWorkers();
  lastState = state;
  if (win && !win.isDestroyed()) win.webContents.send('state', state);
}

// Obrazek championa: kafelek z aktualnej grafiki skina (wybranego albo podstawowego) zamiast starych kwadratowych ikon.
// Gdy klient nie ma kafelka, protokół lcuasset podaje zwykłą ikonę.
const champJson = new Map();
let tileFailLogged = false;
async function tilePathFor(championId, skinId) {
  if (!champJson.has(championId)) champJson.set(championId, lcu.get(`/lol-game-data/assets/v1/champions/${championId}.json`).catch(() => null));
  const c = await champJson.get(championId);
  // Nieudane pobranie (np. klient jeszcze się ładuje) nie może na stałe zostawić starej ikony.
  if (!c) champJson.delete(championId);
  const skins = (c && c.skins) || [];
  const skin = skins.find((x) => x.id === skinId)
    || skins.find((x) => (x.chromas || []).some((ch) => ch.id === skinId))
    || skins.find((x) => x.isBase) || skins[0];
  return skin ? skin.tilePath || skin.loadScreenPath || '' : '';
}

function champView(id, skinId = 0) {
  const c = game && game.championsById.get(id);
  if (!c) return null;
  const skin = skinId > 0 && Math.floor(skinId / 1000) === id ? skinId : id * 1000;
  const icon = `lcuasset://lcu/lol-game-data/assets/v1/champion-tiles/${id}/${skin}.jpg`;
  return { id, alias: c.alias, name: c.name, icon };
}

async function tick() {
  if (polling) return;
  polling = true;
  try {
    if (!lcu) {
      desktop?.setBookmarkGame(null);
      trainingAccount = null;
      const creds = await findCredentials();
      if (!creds) return send({ status: 'no-client' });
      lcu = new LcuClient(creds);
      game = null;
    }
    const phase = await lcu.get('/lol-gameflow/v1/gameflow-phase').catch(() => undefined);
    if (phase!=='InProgress') desktop?.setBookmarkGame(null);
    if (phase === undefined) { matchReview?.gap(); lcu = null; loading = null; return send({ status: 'no-client' }); }
    if(visionToken && phase!=='InProgress')stopVisionWorkers();
    // Przejścia faz są niezależne od odświeżania statystyk i zawartości draftu.
    const active = phase === 'ChampSelect' || LOADING_PHASES.includes(phase);
    const flow = active ? await lcu.get('/lol-gameflow/v1/session').catch(() => null) : null;
    // During an established game a transient read failure is handled by the
    // existing stale-snapshot path. A new session always needs positive proof.
    if (active && (flow || !loading || phase === 'ChampSelect')) detectMode(flow);
    if (phase==='InProgress') desktop?.setBookmarkGame(
      Number(flow?.gameData?.queue?.id)===420 && modeFromFlow(flow)==='classic' ? validGameId(flow.gameData.gameId) : null);
    desktop?.observePhase(active && currentMode === 'unsupported' ? 'Unsupported' : phase);
    if (game && currentMode === 'mayhem') refreshAugmentCatalog(lcu);
    if (active && currentMode === 'unsupported') return send({ status:'unsupported', mode:currentMode, phase });
    if (!game) {
      game = await loadGameData(lcu).catch(() => null);
      if (!game) return send({ status: 'loading' });
      recomputeData();
      loadMeta();
      refreshAugmentCatalog(lcu);
    }
    if (LOADING_PHASES.includes(phase)) {
      lastSessionJson = '';
      if (flow && loading?.gameId && String(loading.gameId) !== String(flow.gameData?.gameId)) loading=null;
      if (!loading || flow) {
        const players = await readLoadingPlayers(lcu, flow, loading, lastSelectState).catch(() => null);
        if (!players) return send({ status: 'idle', phase });
        applyScoreboardIds(players, loading?.scoreboardIds);
        if (!loading) {
          loading = { ...players, summaries: {} };
          loadingDirty = true;
          const others = [...players.allies, ...players.enemies].filter(p => !p.isMe);
          if (others.length && others.every(p => p.anonymous)) log(`gracze: brak widocznych nazw w sesji gry ${JSON.stringify(visibilityStats(flow?.gameData))}`);
          autoExportItemSetForLoading();
        } else if (JSON.stringify([players.allies,players.enemies]) !== JSON.stringify([loading.allies,loading.enemies])) {
          Object.assign(loading, players);
          const visible = new Set([...players.allies,...players.enemies].filter(p=>!p.anonymous).map(playerKey));
          for (const key of Object.keys(loading.summaries)) if (!visible.has(key)) delete loading.summaries[key];
          loadingDirty = true;
        }
      }
      if (loading) fetchPlayerStats(loading);
      // ARAM/Mayhem: ponawiamy zestaw pod skład wroga do startu gry, jeśli pierwsza próba została pominięta lub się zmieniła.
      if (loading && !loading.liveAt) autoExportItemSetForLoading();
      if (phase === 'InProgress') await syncLiveInventory();
      if (!loading) return;
      if (loading.liveStatus === 'live' && Date.now()-(loading.liveAt||0)>=6000) {
        loading.liveStatus='stale'; loading.liveSnapshot=null; loadingDirty=true;matchReview?.gap();
      }
      if (loadingDirty) { loadingDirty = false; send(buildLoadingView()); }
      return;
    }
    if(['PreEndOfGame','EndOfGame','WaitingForStats','None','Lobby','ChampSelect','Matchmaking','ReadyCheck'].includes(phase))
      matchReview?.finish(['PreEndOfGame','EndOfGame','WaitingForStats'].includes(phase)?'ended':'left');
    else matchReview?.gap();
    loading = null;
    if (phase !== 'ChampSelect') {
      trainingAccount = null;
      currentMode = 'unsupported';
      lastSelectState = null;
      lastFinal = null;
      resultResolver.poll(matchReview,lcu).then(changed=>{
        if(changed&&lastState?.status==='idle')send({...lastState});
      }).catch(()=>{});
      lastSessionJson = '';
      lastImportedRunes = null; lastObservedRunes = null;
      autoRunes = { key: '', done: '', error: '' };
      autoItemSet = { key: '', done: '', error: '' };
      return send({ status: 'idle', phase });
    }
    const session = await lcu.get('/lol-champ-select/v1/session');
    if (!session) return;
    await choiceWrites(() => preserveManualRunes(engine.readSession(session, currentMode, { roleQuestsEnabled: currentRoleQuests })));
    // Bany i dostępność z osobnych list klienta: akcje w sesji nie zawsze pokazują ban od razu.
    const [pickable, disabled] = await Promise.all([
      lcu.get('/lol-champ-select/v1/pickable-champion-ids').catch(() => null),
      lcu.get('/lol-champ-select/v1/disabled-champion-ids').catch(() => null),
    ]);
    session.extra = { pickable: Array.isArray(pickable) ? pickable : [], disabled: Array.isArray(disabled) ? disabled : [] };
    const draftGameId = training.draftId(flow, session);
    if (Number(currentQueueId) === 420 && draftGameId &&
      (trainingAccount?.id !== draftGameId || (!trainingAccount.owner && Date.now() >= trainingAccount.retryAt))) {
      const own = await lcu.get('/lol-summoner/v1/current-summoner').catch(()=>null);
      trainingAccount = {id:draftGameId, owner:ownerKey(own?.puuid), retryAt:Date.now()+5000};
    }
    const json = JSON.stringify([draftGameId, trainingAccount?.owner, session.myTeam, session.theirTeam, session.actions, session.bans, session.timer && session.timer.phase, session.benchChampions, session.extra]);
    if (json === lastSessionJson) return;
    if (!lastSessionJson) {
      // Nowy champ select: odśwież listę posiadanych championów.
      const owned = await lcu.get('/lol-champions/v1/owned-champions-minimal');
      if (owned) game.owned = new Set(owned.filter((c) => c.id > 0).map((c) => c.id));
      const mastery = await loadMastery(lcu);
      if (mastery.map.size) game.mastery = mastery.map;
    }
    lastSessionJson = json;
    send(buildView(session, draftGameId));
    autoImportRunes();
    autoExportItemSet();
  } catch (err) {
    desktop?.setBookmarkGame(null);
    matchReview?.gap();
    send({ status: 'error', message: String(err && err.message || err) });
    lcu = null;
  } finally {
    polling = false;
  }
}

// ---------- ekran ładowania ----------

let loading = null;
let loadingDirty = false;
async function markReplayMoment(sessionId) {
  const target=loading, client=lcu, started=Date.now();
  const me=target?.allies.find(p=>p.isMe), own=game?.championsById.get(me?.championId);
  if (!client || !own || !me.puuid || validGameId(target.gameId)!==sessionId || !desktop?.canBookmark(sessionId)) return;
  // Read the game's clock on keypress. The regular inventory poll may be stale
  // after a pause, reconnect, account switch or change of game.
  const time=await liveClient.gameClock(me,own.alias,'CLASSIC');
  if (time===null) return;
  const [phase,flow,summoner]=await Promise.all([client.get('/lol-gameflow/v1/gameflow-phase'),
    client.get('/lol-gameflow/v1/session'),client.get('/lol-summoner/v1/current-summoner')]);
  if (Date.now()-started>2500 || target!==loading || client!==lcu || !desktop.canBookmark(sessionId) ||
    phase!=='InProgress' || modeFromFlow(flow)!=='classic' || Number(flow.gameData.queue.id)!==420 ||
    validGameId(flow.gameData.gameId)!==sessionId || summoner?.puuid!==me.puuid) return;
  matchReview.bookmark({key:`${target.gameId}:${own.alias}:classic`,alias:own.alias,name:own.name,mode:'classic',
    gameId:target.gameId,championId:me.championId,owner:ownerKey(me.puuid)},time);
}

async function syncLiveInventory() {
  const target = loading, me = target.allies.find(p=>p.isMe), state = loadingSelectState(me);
  if (!state || Date.now() < (target.nextLivePoll || 0)) return;
  target.nextLivePoll = Date.now()+2000;
  const alias = game.championsById.get(me.championId)?.alias;
  let result;
  const pool = currentMode === 'mayhem' ? state.mayhemPool : {practice:'PRACTICETOOL', aram:'ARAM', classic:'CLASSIC'}[currentMode];
  try { result = await liveClient.inventory(me,alias,pool,game,{ mode:currentMode, enemies:target.enemies, allies:settings.stats ? target.allies : undefined, training:Number(currentQueueId)===420,
    sideBoots:currentRoleQuests && ['bottom','adc'].includes(me.position) }); }
  catch { result = { status:'waiting' }; }
  // Żądanie może skończyć się już po zamknięciu meczu. Nigdy nie przenosimy
  // ekwipunku do kolejnego meczu ani do testera draftów.
  const [phase, flow] = await Promise.all([
    lcu.get('/lol-gameflow/v1/gameflow-phase').catch(()=>null), lcu.get('/lol-gameflow/v1/session').catch(()=>null),
  ]);
  const sameSession = () => loading === target && (currentMode !== 'mayhem' || mayhemSession.value?.key === state.mayhemKey);
  if (!sameSession() || phase !== 'InProgress') return;
  if (!flow?.gameData || modeFromFlow(flow) !== currentMode) return;
  if (target.gameId && String(flow.gameData.gameId) !== String(target.gameId)) { loading=null; return; }
  await choiceWrites(async () => {
    if (!sameSession()) return;
    const oldInventory = currentMode === 'mayhem' ? mayhemSession.value.inventory : target.liveInventory;
    const status = result.status === 'live' && result.inventory ? 'live' : oldInventory ? 'stale' : 'waiting';
    if (target.liveStatus !== status) { target.liveStatus=status; loadingDirty=true; }
    // Riot ID z tablicy wyników trafia tylko do kart graczy w tym meczu, nie do zapisów meczu.
    const { identities, ...liveResult } = result || {};
    if (identities?.length) {
      const before = JSON.stringify(target.scoreboardIds || {});
      target.scoreboardIds = { ...(target.scoreboardIds || {}), ...Object.fromEntries(identities.map(i => [`${i.side}:${i.championId}`, { gameName:i.gameName, tagLine:i.tagLine }])) };
      if (JSON.stringify(target.scoreboardIds) !== before) { applyScoreboardIds(target, target.scoreboardIds); loadingDirty = true; }
    }
    const snapshot = status === 'live' ? liveResult : null;
    if(!snapshot)matchReview?.gap();
    if (JSON.stringify(target.liveSnapshot) !== JSON.stringify(snapshot)) loadingDirty=true;
    target.liveSnapshot=snapshot;
    if (snapshot) {
      target.liveAt=Date.now();
      if(Array.isArray(snapshot.enemies))target.enemiesAt=target.liveAt;
      // Refresh the timestamp even when the contents of a snapshot are equal.
      loadingDirty=true;
      if (currentMode === 'mayhem') { if (mayhemSession.setInventory(state.mayhemKey,result.inventory)) loadingDirty=true; }
      else { target.liveInventory=result.inventory; }
    }
  });
}

function applyScoreboardIds(players, ids) {
  if (!ids || !players) return;
  for (const [side, list] of [['ally', players.allies], ['enemy', players.enemies]]) for (const p of list || []) {
    const id = ids[`${side}:${p.championId}`];
    if (id && p.anonymous && !p.hidden && !p.isMe) Object.assign(p, { gameName: id.gameName, tagLine: id.tagLine, anonymous: false, fromScoreboard: true });
  }
}
function fetchPlayerStats(target) {
  if (!settings.stats || currentMode === 'practice') return;
  return refreshPlayerStats(target, p => provider.summoner({gameName:p.gameName, tagLine:p.tagLine, region:target.region}),
    () => loading === target && settings.stats, () => { loadingDirty = true; });
}

function buildLoadingView() {
  const me = loading.allies.find((p) => p.isMe);
  if (currentMode === 'practice') {
    return {status:'loading-screen', mode:currentMode, final:me?.championId ? finalWithEnemies(me) : null, allies:[], enemies:[]};
  }
  const cardOf = (p) => playerCard(p, settings.stats && !p.anonymous ? loading.summaries[playerKey(p)]||null:null, game,Date.now(),currentMode);
  const scores = settings.stats && loading.liveStatus === 'live' && Date.now() - loading.liveAt < 6000 ? loading.liveSnapshot?.scoreboard : null;
  const card = (p, side) => ({
    ...cardOf(p),
    matchScore: scores?.[side]?.[p.championId] || null,
    championView: champView(p.championId, p.skinId),
    pending: settings.stats && loading.summaries[playerKey(p)] === undefined && !!p.gameName&&!!p.tagLine,
    statsDisabled:!settings.stats,
  });
  const aram = isAram(currentMode);
  let plan = null;
  if (!aram) try { plan = lanePlan(me, loading.enemies, cardOf, game, data); } catch (err) { log(`plan linii: ${err.message}`); }
  if (plan) {
    // Winrate matchupu z OP.GG: analiza Twojego championa (z pamięci podręcznej lub nowe zapytanie).
    requestAnalysis(game.championsById.get(me.championId)?.alias, plan.role);
    plan.me.icon = champView(plan.me.championId).icon;
    plan.opponent.icon = champView(plan.opponent.championId).icon;
  }
  let teamPlan = null;
  if (currentMode !== 'mayhem') try { teamPlan = gamePlan(loading.allies, loading.enemies, aram ? null : cardOf, game, data, currentMode); } catch (err) { log(`plan gry: ${err.message}`); }
  const enemies = loading.enemies.map(p => card(p, 'enemies'));
  if (plan && enemies[plan.opponentIndex]) {
    enemies[plan.opponentIndex].laneOpponent = true;
    enemies[plan.opponentIndex].laneInferred = plan.inferred;
  }
  let noteReminders = [];
  if (Number(currentQueueId) === 420 && me?.championId && loading.gameId) {
    const own = game.championsById.get(me.championId);
    const sameDraft = String(loading.gameId) === botDraft?.gameId && me.championId === botDraft.meId;
    const role = training.knownRole(me.position) || (sameDraft ? botDraft.positions.get(me.championId) : null);
    if (own && currentMode==='classic') {
      const meta = {key:`${loading.gameId}:${own.alias}:${currentMode}`, gameId:loading.gameId,
        owner:ownerKey(me.puuid), alias:own.alias, name:own.name, mode:currentMode, championId:me.championId};
      training.recordTraining(matchReview, meta, currentQueueId, role, loading.liveStatus==='live' ? loading.liveSnapshot : null);
      const contexts = matchupContexts(loading,currentQueueId,currentMode,game,botDraft);
      recordMatchup(matchReview,meta,contexts);
      noteReminders = matchupNotes.reminders(meta.owner,contexts);
    }
  }
  return {
    status: 'loading-screen',
    region: loading.region,
    noteReminders,
    bookmarkShortcut:Number(currentQueueId)===420 && currentMode==='classic' ? desktop?.bookmarkStatus() : null,
    plan,
    botPlan: botLanePlan({ me, allies: loading.allies, enemies: loading.enemies, mode: currentMode, gameId: loading.gameId },
      currentQueueId, game, data, botDraft),
    gamePlan: teamPlan,
    mode: currentMode,
    final: finalWithEnemies(me,plan),
    allies: loading.allies.map(p => card(p, 'allies')),
    enemies,
    statsEnabled: settings.stats,
    statsStatus: settings.stats ? (provider.profileStatus || provider.status) : { ok: false, message: 'Profile OP.GG wyłączone' },
  };
}

let lastSelectState = null;
let lastFinal = null;
let botDraft = null;

// Build z champ selecta przeliczony na ekranie ładowania, gdy znamy już wszystkich przeciwników
// (na ARAM-ie w wyborze postaci nie widać wroga).
function loadingSelectState(me) {
  const s = lastSelectState;
  if (!me?.championId) return null;
  const base = s?.me?.championId === me.championId ? s : { me, allies:loading.allies, bans:new Set(), allLocked:true };
  const alias = game.championsById.get(me.championId)?.alias;
  if (!loading.sessionId) loading.sessionId = crypto.randomUUID();
  const session = currentMode === 'mayhem' && alias ? mayhemSession.ensure(loading.gameId || loading.sessionId, alias, currentMayhemPool) : null;
  return { ...base, me:{ ...base.me, ...me }, allies:loading.allies, mode:currentMode, roleQuestsEnabled:currentRoleQuests,
    enemies: loading.enemies.map(({championId, position}) => ({championId, position})),
    mayhem:session ? mayhem.effectiveSelection(session) : undefined,
    skippedItems:session?.skips?.map(entry=>entry.id) || [],
    liveInventory:session ? session.autoInventory !== false ? session.inventory : null : loading.liveInventory,
    liveEnemies:loading.liveStatus === 'live' && Date.now()-(loading.liveAt||0)<6000 ? loading.liveSnapshot?.enemies : null,
    mayhemKey:session?.key, mayhemPool:currentMayhemPool };
}
function finalWithEnemies(me,lane) {
  const s = loadingSelectState(me);
  if (!s) return lastFinal;
  const alias = game.championsById.get(me.championId)?.alias;
  try {
    lastSelectState = s;
    const natural = { ...buildFor(alias, s), provisional:false };
    const liveStatus = currentMode === 'mayhem' && mayhemSession.value?.autoInventory === false ? 'manual'
      : loading.liveStatus === 'live' && Date.now()-(loading.liveAt||0)>=6000 ? 'stale' : loading.liveStatus || 'waiting';
    const goal=purchaseGoal.ensure(purchaseKey(loading.gameId||loading.sessionId,alias,currentMode,ownerKey(me.puuid)));
    const result=withPurchaseGoal(alias,withChoices(alias,s),game,data,natural,goal.id);
    if(goal.id && !result.active && (liveStatus==='live' || !itemFitsResource(goal.id,game,alias)))
      purchaseGoal.set(goal.key,goal.revision,null,result.reason);
    const build={...result.build,provisional:false};
    const naturalShop=shopPlan(natural,loading.liveSnapshot,game,liveStatus);
    if(result.active&&naturalShop.target?.id!==goal.id)build.purchaseAlternative=naturalShop.target;
    build.shop = { ...shopPlan(build,loading.liveSnapshot,game,liveStatus),
      enemies:liveStatus === 'live' && Array.isArray(s.liveEnemies) ? 'live' : 'waiting' };
    const options=[...natural.items,natural.boots,natural.mayhem?.nextItem,...(naturalShop.comparison||[]).map(o=>o.target)]
      .filter((i,index,all)=>i?.id&&!i.owned&&canBuy(i.id,game,natural)&&all.findIndex(x=>x?.id===i.id)===index);
    build.purchaseGoal={...purchaseGoal.value,name:game.items.get(purchaseGoal.value.id)?.name||null,
      active:!!result.active,canEdit:liveStatus==='live'&&Number.isFinite(loading.liveSnapshot?.gold),
      notice:purchaseGoal.value.notice||(!result.active&&goal.id?result.reason:''),options:options.map(i=>({id:i.id,name:i.name})),
      suggestion:result.active&&naturalShop.target?.id!==goal.id?naturalShop.target:null};
    if (build.mayhem) {
      const auto = mayhemSession.value?.autoInventory !== false;
      if (loading.gameId) build.matchSkips={key:s.mayhemKey,revision:mayhemSession.value.skipRevision || 0,
        options:skipChoices(build),entries:(mayhemSession.value.skips || []).map(entry=>({
          id:entry.id,name:game.items.get(entry.id)?.name || String(entry.id),replacement:entry.replacement,
          active:build.mayhem.skipped.includes(entry.id)
        }))};
      const next = build.mayhem.nextItem;
      if (next && s.liveInventory) {
        const credit = componentCredit(next.id,s.liveInventory,game);
        if (credit > 0) next.components = { credit, remaining:Math.max(0,(game.items.get(next.id)?.priceTotal || 0)-credit) };
      }
      build.mayhem = { ...build.mayhem, matchKey:s.mayhemKey, pool:s.mayhemPool,
        headliner:headlinerView(s.mayhem?.headliner,s.mayhem),synergies:synergies(s.mayhem),
        headlinerDetection:{auto:automaticHeadliner(mayhemSession.value),source:mayhemSession.value.headlinerSource||'manual',
          available:!!visionConfig?.enabled&&visionConfig.mode==='auto'},
        live:{ auto, status:auto ? loading.liveStatus || 'waiting' : 'manual', inventory:mayhemSession.value?.inventory || null },
        screen:{ enabled:!!visionConfig?.enabled, config:visionConfig, revision:visionRevision,
          status:visionConfig?.enabled ? loading.visionStatus || 'waiting' : 'off', error:loading.visionError||null,
          missed:!!loading.visionMissed,diagnostics:loading.visionDiagnostics||null } };
      const undo=augmentScreen.undoCandidate(mayhemSession.value);
      build.mayhem.undo=undo?{token:undo.token,names:undo.ids.map(id=>visionCatalog.find(a=>a.id===id)?.name).filter(Boolean)}:null;
      const costs={selection:s.mayhem,game,manual:!auto,
        inventory:liveStatus==='live'?loading.liveSnapshot?.inventory:null,
        gold:liveStatus==='live'?loading.liveSnapshot?.gold:null};
      build.mayhem.quests=questProgress(costs,mayhemSession.value.questReceipts);
      const display=loading.offerDisplay;
      const current=display?.presented;
      const visible=current && Date.now()-current.at<augmentOffers.OFFER_HOLD_MS;
      const shownCards=visible && (current.stable?display.cards:current.cards);
      const offer=shownCards && {ids:shownCards.map(c=>c.id)};
      if(visible&&!offer){
        build.mayhem.partialOffer={token:current.token,held:current.held,cards:current.cards.map(c=>{
          const card=visionCatalog.find(a=>a.id===c.id);
          return card?{id:card.id,name:card.name,english:card.english}:null;
        })};
      }
      const recovery=!visible && loading.visionMissed && recoverableOffer();
      if(recovery)build.mayhem.missedOffer={token:recovery.id,cards:recovery.cards.map(({id,name,english,grade})=>({id,name,english,grade}))};
      if(visionConfig?.enabled && visionConfig.mode==='auto'){
        const past=unconfirmedHistory(s);
        const summarize=o=>({token:o.id,time:o.time,cards:o.cards.map(({id,name,english,grade})=>({id,name,english,grade,owned:s.mayhem.augments.includes(id)}))});
        const last=matchReview.value.active?.offers?.at(-1);
        if(!visible && !recovery && past.includes(last))build.mayhem.lastOffer=summarize(last);
        build.mayhem.earlierOffers=past.filter(o=>o!==last).map(summarize);
      }
      if(offer){
        const enemy=engine.teamProfile(s.enemies.filter(e=>e.championId).map(e=>engine.champInfo(game.championsById.get(e.championId)?.alias,game,data)));
        const champion=engine.champInfo(alias,game,data);
        const comparison=compareAugments(offer.ids,{champion,selection:s.mayhem,build,game,pool:s.mayhemPool,enemy});
        let offerSnapshot=null;
        if(comparison&&(liveStatus==='live'||liveStatus==='manual')){
          const scenario=withChoices(alias,s);
          const key=JSON.stringify([offer.ids,s.mayhem,s.skippedItems,s.liveInventory,s.liveEnemies,s.enemies.map(e=>e.championId),scenario.choices,goal.id,liveStatus]);
          if(loading.offerPreview?.key!==key||loading.offerPreview.game!==game||loading.offerPreview.data!==data){
            try {offerSnapshot=offerHistory.snapshotOffer(offer.ids,scenario,alias,goal.id,game,data,liveStatus);}
            catch(error){log(`porównanie zakupów z kart: ${error.message}`);}
            loading.offerPreview={key,game,data,snapshot:offerSnapshot};
          } else offerSnapshot=loading.offerPreview.snapshot;
        }
        if(comparison)for(const card of comparison.cards)card.activation=activationFor(card,{...costs,enemy,champion,offerSnapshot});
        build.mayhem.comparison=comparison?{...comparison,provisional:!current.stable,held:current.held,paused:!augmentClicks.active()}:null;
        if(comparison)augmentOverlay?.update(shownCards,comparison);else showPartialOverlay(current,s,alias,build);
      } else if(visible) showPartialOverlay(current,s,alias,build);
      else augmentOverlay?.clear();
    }
    const insightContext={key:`${loading.gameId||loading.sessionId}:${alias}:${currentMode}`,status:liveStatus,
      liveAt:loading.liveAt,enemiesAt:loading.enemiesAt,enemies:s.liveEnemies,inventory:s.liveInventory,
      gold:loading.liveSnapshot?.gold,session:currentMode==='mayhem'?mayhemSession.value:null,screenAt:loading.visionAt};
    build.readout=readoutFor(build,insightContext);
    loading.buildChanges ||= new BuildChanges();
    build.lastChange=loading.buildChanges.observe(build,insightContext);
    if(currentMode!=='practice' && (liveStatus==='live'||(liveStatus==='manual' && loading.liveStatus==='live' && Date.now()-(loading.liveAt||0)<6000)))matchReview?.observe({key:`${loading.gameId||loading.sessionId}:${alias}:${currentMode}`,
      alias,name:game.championsById.get(me.championId)?.name||alias,mode:currentMode,snapshot:loading.liveSnapshot,build,
      compareAugment:id=>augmentImpact(id,withChoices(alias,s),build,goal.id,game,data),
      replayReport:()=>createReport(withChoices(alias,s),build,game,{
        version:app.getVersion(),patch:patchOf(game.provenance?.version),gold:build.shop?.gold
      }),
      gameId:loading.gameId,championId:me.championId,owner:ownerKey(me.puuid),
      shopGame:Number(currentQueueId)===420 && currentMode==='classic' && loading.gameId ? game : null,lane});
    return { myChampion: { ...champView(me.championId,me.skinId), locked:true, runes:runesFor(alias,s) }, build };
  } catch (err) { log(`build na ekranie ładowania: ${err.message}`); return lastFinal; }
}

function buildView(session, gameId) {
  const state = engine.readSession(session, currentMode, { ...session.extra, roleQuestsEnabled: currentRoleQuests });
  state.gameId = gameId;
  botDraft = rememberAllyRoles(state, currentQueueId, gameId);
  lastSelectState = state;
  const me = state.me;
  const myAlias = me && me.championId ? game.championsById.get(me.championId)?.alias : null;
  const view = { status:'champselect', mode:state.mode, myChampion:null, build:null };
  if (myAlias) {
    view.myChampion = { ...champView(me.championId, me.skinId), locked:me.locked, provisional:!state.allLocked, runes:runesFor(myAlias, state) };
    view.build = { ...buildFor(myAlias, state), provisional:!state.allLocked };
  }
  if (view.build && state.allLocked) lastFinal = { myChampion:view.myChampion, build:view.build };
  else if (!state.allLocked) lastFinal = null;
  if (currentMode === 'practice') return view;
  const aram = isAram(state.mode);
  // Na ARAM-ie nie ma wyboru z całej puli: zamiast sugestii ranking championów z ławki.
  const picks = aram ? { list: [], blind: false, laneOpponent: null } : engine.suggestPicks(state, game, data);
  const pickPool = draftPickPool(state);
  requestNeeded(state, picks);
  return {
    ...view,
    botPlan: botLanePlan(state, currentQueueId, game, data),
    pickPool,
    laneVariants: laneVariantOptions(state,currentQueueId,game,data),
    aramChoices: aram ? engine.aramChoices(state, game, data).map((c) => ({ ...c, icon: champView(c.championId).icon })) : [],
    phase: state.phase,
    allLocked: state.allLocked,
    myPosition: me ? me.position : '',
    training: training.draftTraining(currentQueueId, gameId, trainingAccount?.owner, me?.position, matchReview.value.trainingChoice),
    positionLabel: engine.POSITION_LABELS[me ? me.position : ''] || '',
    allies: state.allies.map((a) => ({
      champion: champView(a.championId, a.skinId), locked: a.locked, isMe: a.isMe,
      position: aram ? '' : engine.POSITION_LABELS[a.position] || '',
    })),
    enemies: state.enemies.map((e) => ({ champion: champView(e.championId, e.skinId), locked: e.locked })),
    enemyProfile: engine.enemyProfile(state, game, data),
    suggestions: picks.list.map((s) => ({ ...s, icon: champView(s.championId).icon })),
    masterySuggestions: (picks.masteryList || []).map((s) => ({ ...s, icon: champView(s.championId).icon })),
    blind: picks.blind,
    laneOpponent: picks.laneOpponent,
    banPhase: state.banPhase,
    myBanTurn: state.myBanTurn,
    bans: state.banPhase ? engine.suggestBans(state, game, data).map((b) => ({ ...b, icon: champView(b.championId).icon })) : [],
    compositions: engine.compositions(state, game, data),
    metaSource: (data.meta && data.meta.source) || '',
    statsStatus: currentMode === 'mayhem' ? { ok:true, message:'Mayhem · baza championa i wybrane augmenty' } : settings.stats ? provider.status : { ok: false, message: 'OP.GG wyłączone' },
    statsEnabled: settings.stats,
    autoRunes: autoRunesView(),
    autoItemSet: autoItemSetView(),
    _state: { me: me && { spell1Id: me.spell1Id, spell2Id: me.spell2Id } },
    dataFile,
  };
}

// ---------- akcje wywoływane z interfejsu (tylko na kliknięcie użytkownika) ----------

const RUNE_PREFIX = 'CS Assist';
let runePageOwners;

let lastImportedRunes = null;
let lastObservedRunes = null;
async function preserveManualRunes(state) {
  if (state?.mode !== 'classic' && state?.mode !== 'aram') return null;
  const alias = game?.championsById.get(state?.me?.championId)?.alias;
  if (!alias || !lcu) return null;
  const current = await lcu.get('/lol-perks/v1/currentpage').catch(() => null);
  try { validateRunes(current, game); } catch { return null; }
  const scope = choiceKey(alias, state);
  const previous = lastImportedRunes?.scope === scope ? lastImportedRunes : lastObservedRunes?.scope === scope ? lastObservedRunes : null;
  if (previous && runeSignature(previous.page) !== runeSignature(current)) {
    const own = choicesStore.get(alias, state);
    own.runes = savedRunes(current);
    choicesStore.set(alias, state, own);
    lastImportedRunes = null;
    lastSessionJson = '';
    autoRunes.done = 'Zachowano runy zmienione w kliencie';
  }
  lastObservedRunes = { scope, page: savedRunes(current) };
  return current;
}
async function importRunes(alias, automatic = false) {
  if (currentMode === 'mayhem') throw new Error('W Mayhem runy są wyłączone.');
  if (!lcu || !game || currentMode === 'unsupported' || lastState?.status !== 'champselect') throw new Error('Import wymaga wyboru postaci w obsługiwanej kolejce.');
  if (automatic && (lastState?.status !== 'champselect' || game.championsById.get(lastSelectState?.me?.championId)?.alias !== alias)) return { ok: true, skipped: true };
  const currentPage = automatic ? await preserveManualRunes(lastSelectState) : null;
  const page = runesFor(alias);
  if (automatic && runeSignature(currentPage) === runeSignature(page)) return { ok: true, name: page.pinned ? 'Zachowane własne runy' : page.name };
  const body = { name: page.name, primaryStyleId: page.primaryStyleId, subStyleId: page.subStyleId, selectedPerkIds: page.selectedPerkIds, current: true };
  const file = userFile('rune-page-owners.json');
  runePageOwners ||= readJson(file, {}) || {};
  await verifyActionMode('ChampSelect');
  await writeRunePage(lcu, body, runePageOwners, (account, entry) => {
    runePageOwners[account] = entry;
    fs.writeFileSync(file+'.tmp', JSON.stringify(runePageOwners));
    fs.renameSync(file+'.tmp',file);
  });
  lastImportedRunes = { scope: choiceKey(alias, lastSelectState), page: savedRunes(page) };
  return { ok: true, name: page.name };
}

// Automatyczny import run, gdy wszyscy zablokowali championów (raz na dany skład; można wyłączyć w ustawieniach).
let autoRunes = { key: '', done: '', error: '' };
async function autoImportRunes() {
  if (currentMode !== 'classic' && currentMode !== 'aram') return;
  const s = lastSelectState;
  if (!settings.autoRunes || !s || !s.allLocked || !s.me || !s.me.championId) return;
  const alias = game.championsById.get(s.me.championId)?.alias;
  // Gdy dojdą statystyki OP.GG dla Twojego championa, runy importują się jeszcze raz (już z aktualnego patcha).
  const key = [alias, ...s.enemies.map((e) => `${e.championId}@${e.position||''}`), statsKey(alias), choiceKey(alias, s), JSON.stringify(choicesStore.get(alias, s))].join(':');
  if (!alias || key === autoRunes.key) return;
  const target = autoRunes = { key, done: '', error: '' };
  try {
    const res = await choiceWrites(() => importRunes(alias, true));
    if (res.skipped) target.key = '';
    else target.done = res.name;
  } catch (err) {
    target.error = String(err && err.message || err);
    log(`auto-import run: ${target.error}`);
  }
  if (target === autoRunes && lastState?.status === 'champselect') send({ ...lastState, autoRunes: autoRunesView() });
}
const autoRunesView = () => ({ enabled: settings.autoRunes, done: autoRunes.done, error: autoRunes.error });

async function setSpells(alias) {
  if (!lcu || !game || !lastState || lastState.status !== 'champselect') throw new Error('Brak aktywnego wyboru postaci');
  await verifyActionMode('ChampSelect');
  const { ids } = engine.spellsFor(alias, lastSelectState, game, data);
  const body = engine.orderSpells(ids, lastState._state.me);
  const res = await lcu.request('PATCH', '/lol-champ-select/v1/session/my-selection', body);
  if (!res.ok) throw new Error(`Klient odrzucił czary (${res.status})`);
  return { ok: true };
}

// Grupy zestawów po początku tytułu („Blitz: Ahri” → „Blitz”), żeby gracz mógł sam zdecydować, które usunąć.
const itemSetGroup = (title) => {
  const t = String(title || '').trim();
  const m = /^(.+?)(?::| - | \| )/.exec(t);
  return (m ? m[1] : t.split(/\s+/)[0] || 'bez nazwy').slice(0, 30);
};
function itemSetGroups(sets) {
  const groups = new Map();
  for (const set of sets) {
    const name = itemSetGroup(set.title);
    const g = groups.get(name) || { name, count: 0, bytes: 0 };
    g.count += 1;
    g.bytes += Buffer.byteLength(JSON.stringify(set));
    groups.set(name, g);
  }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 6).map((g) => ({ ...g, kb: Math.ceil(g.bytes / 1024) }));
}
async function itemSetsUrl() {
  const me = await lcu.get('/lol-summoner/v1/current-summoner');
  if (!me || !me.summonerId) throw new Error('Nie udało się odczytać konta z klienta');
  return { me, url: `/lol-item-sets/v1/item-sets/${me.summonerId}/sets` };
}

// Zestaw przedmiotów w sklepie: zastępuje poprzedni zestaw tej aplikacji, pozostałe zestawy gracza zostają.
async function exportItemSet(alias, state = lastSelectState) {
  if (!lcu || !game || !state) throw new Error('Brak aktywnego wyboru postaci');
  await verifyActionMode();
  if (state.mode !== currentMode) throw Error('Tryb gry zmienił się przed zapisem zestawu.');
  const build = buildFor(alias, state);
  const set = engine.itemSetFor(build, alias, state, game, data);
  const { me, url } = await itemSetsUrl();
  // Bez poprawnego odczytu nie zapisujemy: PUT na pustej liście skasowałby zestawy z innych aplikacji.
  const read = await lcu.request('GET', url);
  if (!read.ok || !read.data || typeof read.data !== 'object') {
    const err = new Error(`Klient nie udostępnił listy zestawów (${read.status}). Ponawiam.`);
    err.transient = true;
    throw err;
  }
  const current = read.data;
  const others = (current.itemSets || []).filter((s) => !String(s.title || '').startsWith(RUNE_PREFIX));
  const uid = crypto.randomUUID();
  const body = { ...current, accountId: current.accountId || me.accountId, timestamp: Date.now(), itemSets: [...others, { ...set, uid }] };
  const res = await lcu.request('PUT', url, body);
  if (!res.ok) {
    const message = (res.data && res.data.message) || '';
    log(`zestaw przedmiotów: ${res.status} ${message} (${others.length} innych zestawów, ${Buffer.byteLength(JSON.stringify(body))} B)`);
    // Klient ma limit rozmiaru wszystkich zestawów razem. Nie usuwamy niczego sami: gracz wybiera, które zestawy skasować.
    if (res.status === 413 || /too large/i.test(message)) {
      const err = new Error(`W kliencie jest za dużo zestawów przedmiotów (${others.length}, razem ${Math.ceil(Buffer.byteLength(JSON.stringify(current)) / 1024)} KB), więc nie przyjmuje nowego. Usuń część z nich poniżej.`);
      err.extra = { itemSetGroups: itemSetGroups(others) };
      throw err;
    }
    const err = new Error(message || `Klient odrzucił zestaw przedmiotów (${res.status})`);
    err.transient = res.status >= 500 || res.status === 404 || res.status === 409;
    throw err;
  }
  // Klient potrafi odpowiedzieć 2xx i nie zapisać zestawu (np. tuż po zmianie fazy). Sprawdzamy, czy nasz zestaw jest na liście.
  const check = await lcu.request('GET', url);
  if (check.ok && Array.isArray(check.data?.itemSets) && !check.data.itemSets.some((x) => x.uid === uid || x.title === set.title)) {
    const err = new Error('Klient nie zachował zestawu przedmiotów. Ponawiam zapis.');
    err.transient = true;
    log(`zestaw przedmiotów: brak zestawu po zapisie (${check.data.itemSets.length} zestawów)`);
    throw err;
  }
  return { ok: true, name: set.title };
}

// Automatyczny zestaw w sklepie: po zablokowaniu wszystkich (na ARAM-ie po każdej zamianie championa).
let autoItemSet = { key: '', done: '', error: '' };
const statsKey = (alias) => (settings.stats && stats.analyses[alias] ? stats.analyses[alias]._key : '');
const autoItemSetView = () => ({ enabled: settings.autoItemSet, done: autoItemSet.done, error: autoItemSet.error, groups: autoItemSet.groups || null });
const ITEM_SET_RETRIES = [1500, 4000, 9000];
async function runAutoItemSet(alias, state, key, attempt = 0) {
  if (!alias || (key === autoItemSet.key && !attempt)) return;
  if (attempt && (autoItemSet.key !== key || autoItemSet.done)) return;
  const target = autoItemSet = { key, done: '', error: '', attempt };
  try {
    const result = await choiceWrites(() => {
      const active = lastState?.status === 'champselect' || (lastState?.status === 'loading-screen' && isAram(currentMode));
      if (!active || game.championsById.get(lastSelectState?.me?.championId)?.alias !== alias || choiceKey(alias, lastSelectState) !== choiceKey(alias, state)) return { skipped: true };
      return exportItemSet(alias, state);
    });
    if (result.skipped) target.key = '';
    else target.done = result.name;
  } catch (err) {
    target.error = String(err && err.message || err);
    target.groups = (err.extra && err.extra.itemSetGroups) || null;
    log(`auto-zestaw: ${target.error}${attempt ? ` (próba ${attempt + 1})` : ''}`);
    // Chwilowe błędy klienta (5xx, brak listy, zestaw nie zapisany) ponawiamy kilka razy dla tego samego draftu.
    if (err.transient && attempt < ITEM_SET_RETRIES.length)
      setTimeout(() => { if (autoItemSet === target) runAutoItemSet(alias, state, key, attempt + 1); }, ITEM_SET_RETRIES[attempt]);
  }
  if (target === autoItemSet && lastState?.status === 'champselect') send({ ...lastState, autoItemSet: autoItemSetView() });
}
function autoExportItemSet() {
  if (currentMode === 'practice') return;
  const s = lastSelectState;
  if (!settings.autoItemSet || !s || !s.allLocked || !s.me || !s.me.championId) return;
  const alias = game.championsById.get(s.me.championId)?.alias;
  runAutoItemSet(alias, s, [alias, ...s.enemies.map((e) => e.championId), statsKey(alias), choiceKey(alias, s), JSON.stringify(choicesStore.get(alias, s))].join(':'));
}
// ARAM: w wyborze postaci nie widać wroga, więc na ekranie ładowania wysyłamy zestaw jeszcze raz, już pod skład wroga.
function autoExportItemSetForLoading() {
  if (!settings.autoItemSet || !isAram(currentMode) || !loading) return;
  const me = loading.allies.find((p) => p.isMe);
  const s = loadingSelectState(me);
  if (!s) return;
  const alias = game.championsById.get(me.championId)?.alias;
  runAutoItemSet(alias, s, [alias, ...s.enemies.map((e) => e.championId), statsKey(alias), choiceKey(alias, s), JSON.stringify(choicesStore.get(alias, s))].join(':'));
}

// Bieżące karty Mayhem z klienta: nowe augmenty z patcha są rozpoznawane bez aktualizacji aplikacji.
let augmentCatalogClient = null, augmentCatalogRetryAt = 0;
async function refreshAugmentCatalog(client) {
  if (!client || augmentCatalogClient === client || Date.now() < augmentCatalogRetryAt) return;
  augmentCatalogClient = client;
  try {
    const [lists, cards] = await Promise.all([
      client.get('/lol-game-data/assets/v1/augment-lists.json'),
      client.get('/lol-game-data/assets/v1/cherry-augments.json'),
    ]);
    const version = game?.provenance?.version;
    const result = augmentCatalog.mergeLive(lists, cards, { patch: patchOf(version) });
    if (result.added || result.renamed) log(`katalog augmentów z klienta: ${result.active} aktywnych, nowe ${result.added}, inne nazwy ${result.renamed}`);
  } catch (err) {
    if (augmentCatalogClient === client) { augmentCatalogClient = null; augmentCatalogRetryAt = Date.now() + 60000; }
    log(`katalog augmentów z klienta: ${err.message}`);
  }
}

const wrap = (fn) => async (_e, ...args) => {
  try { return await fn(...args); } catch (err) { return { ok: false, error: String(err.message || err), ...(err.extra || {}) }; }
};

ipcMain.handle('set-training-goal',wrap(async input => {
  if (!lcu || lastState?.status !== 'champselect') throw Error('Cel można ustawić podczas draftu solo/duo.');
  const [phase,flow,session,own] = await Promise.all([
    lcu.get('/lol-gameflow/v1/gameflow-phase'), lcu.get('/lol-gameflow/v1/session'),
    lcu.get('/lol-champ-select/v1/session'), lcu.get('/lol-summoner/v1/current-summoner'),
  ]);
  const role = session?.myTeam?.find(p => p.cellId === session.localPlayerCellId)?.assignedPosition;
  const owner = ownerKey(own?.puuid), id = training.draftId(flow,session);
  if (phase !== 'ChampSelect' || lastState?.status !== 'champselect' || modeFromFlow(flow) !== 'classic' ||
    trainingAccount?.owner !== owner || lastState.training?.gameId !== id)
    throw Error('Draft uległ zmianie. Otwórz bieżący wybór postaci.');
  const view = training.setTrainingGoal(matchReview,{queueId:flow.gameData.queue.id,id,owner,position:role},input);
  send({...lastState,training:view});
  return {ok:true};
}));

async function verifyActionMode(requiredPhase) {
  if (currentMode === 'practice') throw Error('W Practice Tool asystent pokazuje build i zakupy.');
  const [phase, flow] = await Promise.all([lcu.get('/lol-gameflow/v1/gameflow-phase'), lcu.get('/lol-gameflow/v1/session')]);
  const validPhase = requiredPhase ? phase === requiredPhase : phase === 'ChampSelect' || LOADING_PHASES.includes(phase);
  if (!validPhase || currentMode === 'unsupported' || currentMode !== modeFromFlow(flow)) throw Error('Poczekaj na potwierdzenie obsługiwanej kolejki.');
}

// Usuwa zestawy z wybranej grupy (tylko na kliknięcie gracza), żeby zrobić miejsce na zestaw aplikacji.
async function cleanItemSets(group) {
  if (!lcu) throw new Error('Brak połączenia z klientem');
  const { url } = await itemSetsUrl();
  const current = (await lcu.get(url)) || {};
  const sets = current.itemSets || [];
  const keep = sets.filter((x) => itemSetGroup(x.title) !== group);
  const res = await lcu.request('PUT', url, { ...current, timestamp: Date.now(), itemSets: keep });
  if (!res.ok) throw new Error((res.data && res.data.message) || `Klient odrzucił zmianę (${res.status})`);
  log(`usunięto ${sets.length - keep.length} zestawów „${group}”`);
  autoItemSet.key = '';
  return { ok: true, removed: sets.length - keep.length };
}
ipcMain.handle('clean-item-sets', wrap(cleanItemSets));
ipcMain.handle('import-runes', wrap(alias => choiceWrites(() => importRunes(alias))));
ipcMain.handle('set-spells', wrap(setSpells));
ipcMain.handle('export-item-set', wrap(alias => choiceWrites(() => exportItemSet(alias))));
ipcMain.handle('get-state', () => lastState);
ipcMain.handle('get-view-mode',()=>desktop?.isCompact()||false);
ipcMain.handle('set-view-mode',wrap(compact=>{
  if(typeof compact!=='boolean')throw Error('Nieprawidłowy widok.');
  desktop?.setCompact(compact);return {ok:true};
}));
ipcMain.handle('set-next-purchase',wrap(input=>choiceWrites(async()=>{
  if(!loading||lastState?.status!=='loading-screen')throw Error('Cel zakupu ustawisz podczas meczu.');
  const target=loading,me=target.allies.find(p=>p.isMe),state=loadingSelectState(me);
  const alias=game.championsById.get(me?.championId)?.alias;
  const key=purchaseKey(target.gameId||target.sessionId,alias,currentMode,ownerKey(me.puuid));
  if(input?.key!==key||purchaseGoal.value?.key!==key||input.revision!==purchaseGoal.value.revision)throw Error('Mecz lub cel się zmienił. Otwórz zakup ponownie.');
  if(input.id!==null){
    const [phase,flow]=await Promise.all([lcu.get('/lol-gameflow/v1/gameflow-phase'),lcu.get('/lol-gameflow/v1/session')]);
    if(loading!==target||phase!=='InProgress'||!target.gameId||String(flow?.gameData?.gameId)!==String(target.gameId)
      ||target.liveStatus!=='live'||Date.now()-(target.liveAt||0)>=6000||!Number.isFinite(target.liveSnapshot?.gold))throw Error('Poczekaj na świeży odczyt bieżącego meczu.');
    const view=finalWithEnemies(me)?.build;
    if(!view?.purchaseGoal?.options.some(i=>i.id===input.id))throw Error('Ten przedmiot nie jest już dostępny w planie. Wybierz cel ponownie.');
    const base=buildFor(alias,state),result=withPurchaseGoal(alias,withChoices(alias,state),game,data,base,input.id);
    if(!result.active)throw Error(result.reason||'Nie można przypiąć tego celu.');
  }
  purchaseGoal.set(key,input.revision,input.id,input.id===null?'Przywrócono automatyczny plan.':'');
  loadingDirty=true;send(buildLoadingView());return {ok:true};
})));

ipcMain.handle('edit-match-skip',wrap(input=>choiceWrites(async()=>{
  if (!input?.key || !Number.isSafeInteger(input.id) || input.id<=0) throw Error('Wybierz przedmiot z bieżącego planu.');
  const state=mayhemContext(input.key), session=mayhemSession.value;
  if (!loading.gameId) throw Error('Czekam na identyfikator tego meczu z klienta.');
  if ((session.skipRevision || 0)!==input.revision) throw Error('Lista pominięć uległa zmianie. Odśwież plan.');
  const skips=[...(session.skips || [])];
  if (input.action==='restore') {
    const index=skips.findIndex(entry=>entry.id===input.id);
    if (index<0) throw Error('Ten przedmiot już może wrócić do planu.');
    skips.splice(index,1);
  } else if (input.action==='skip') {
    const before=finalWithEnemies(state.me)?.build;
    if (!before?.matchSkips?.options.some(item=>item.id===input.id) || skips.some(entry=>entry.id===input.id))
      throw Error('Wybierz nieprzypięty zakup z aktualnego planu. Ekwipunek i przedmioty wymagane przez quest mają pierwszeństwo.');
    const scenario=withChoices(before.alias,state);
    const report=createReport(scenario,before,game,{version:app.getVersion(),patch:lastState.dataStatus?.version,gold:before.shop?.gold});
    const next={...scenario,skippedItems:[...state.skippedItems,input.id]};
    const natural=engine.buildFor(before.alias,next,game,data);
    const after=withPurchaseGoal(before.alias,next,game,data,natural,before.nextPurchase?.id).build;
    skips.push({id:input.id,report,replacement:replacement(before,after,input.id)});
  } else throw Error('Nieznana zmiana planu zakupów.');
  mayhemSession.patch(input.key,{skips,skipRevision:input.revision+1});
  loadingDirty=true;send(buildLoadingView());
  return {ok:true};
})));

function choiceContext(alias, scope) {
  if (!game || !lastSelectState || game.championsById.get(lastSelectState.me?.championId)?.alias !== alias) throw new Error('Wybór postaci się zmienił. Odśwież własne wybory.');
  if (scope && scope !== choiceKey(alias, lastSelectState)) throw new Error('Rola lub tryb się zmieniły. Otwórz własne wybory ponownie.');
  return lastSelectState;
}
function refreshChoices(alias, state) {
  lastSessionJson = ''; loadingDirty = true; autoItemSet.key = ''; autoRunes.key = '';
  if (lastState?.status === 'champselect' && lastState.myChampion?.alias === alias) {
    const next = { ...lastState, build: { ...buildFor(alias, state), provisional: lastState.build?.provisional },
      myChampion: { ...lastState.myChampion, runes: runesFor(alias, state) } };
    if (state.allLocked) lastFinal = { build: next.build, myChampion: next.myChampion };
    send(next);
  }
}
ipcMain.handle('get-choices', wrap((alias) => {
  const state = choiceContext(alias);
  return { ok: true, choices: compatibleSavedChoices(choicesStore.get(alias,state),alias,game), scope: choiceKey(alias, state), catalog: draftlab.catalog(game, data, state, alias) };
}));
ipcMain.handle('edit-choices', wrap((input) => choiceWrites(async () => {
  const state = choiceContext(input.alias, input.scope);
  if (state.mode === 'mayhem' && ['runes','client-runes','unpin-runes'].includes(input.action)) throw new Error('W Mayhem runy są wyłączone.');
  let own = compatibleSavedChoices(choicesStore.get(input.alias,state),input.alias,game);
  if (input.action === 'item') {
    if (input.slot === 'boots') own.boots = own.boots === Number(input.id) ? null : Number(input.id);
    else {
      const slot = Number(input.slot), id = Number(input.id), same = own.items.some(p => p.slot === slot && p.id === id);
      own.items = own.items.filter(p => p.slot !== slot);
      if (!same) own.items.push({ slot, id });
    }
  } else if (input.action === 'items') { own.items = input.items; own.boots = input.boots; }
  else if (input.action === 'reset-items') { own.items = []; own.boots = null; }
  else if (input.action === 'runes') own.runes = savedRunes(runesFor(input.alias, state));
  else if (input.action === 'client-runes') {
    if (!lcu) throw new Error('Uruchom klienta i wybierz własną stronę run.');
    own.runes = validateRunes(await lcu.get('/lol-perks/v1/currentpage'), game);
  } else if (input.action === 'unpin-runes') { own.runes = null; lastImportedRunes = null; lastObservedRunes = null; }
  else throw new Error('Nieznana zmiana wyborów.');
  own = validateChoices(own, engine.buildFor(input.alias, { ...state, choices: {} }, game, data), input.alias, state, game);
  choicesStore.set(input.alias, state, own);
  refreshChoices(input.alias, state);
  return { ok: true, choices: own };
})));
ipcMain.handle('draft-catalog', wrap(() => ({ ok: true, ...draftlab.catalog(game || offlineGame, baseData) })));
ipcMain.handle('preview-lane-variants', wrap(input => {
  if(lastState?.status!=='champselect' || !lastState.laneVariants || input?.key!==lastState.laneVariants.key || !lastSelectState)
    throw Error('Draft uległ zmianie. Otwórz podgląd ponownie.');
  const alias=game.championsById.get(lastSelectState.me.championId).alias;
  return {ok:true,rows:compareLaneVariants(withChoices(alias,lastSelectState),currentQueueId,game,data,input.ids)};
}));
ipcMain.handle('get-pick-pools', wrap(() => {
  const champions = [...(game || offlineGame).championsByAlias.values()]
    .filter(c => !c.alias.startsWith('Jade_')).map(c => ({ alias: c.alias, name: c.name }))
    .sort((a,b) => a.name.localeCompare(b.name, 'pl'));
  return { ok: true, roles: pickPools.roles, champions };
}));
ipcMain.handle('edit-pick-pool', wrap(input => {
  pickPools.edit(input, game || offlineGame);
  if (lastState?.status === 'champselect' && lastSelectState && game)
    send({ ...lastState, pickPool: draftPickPool(lastSelectState) });
  return { ok: true, roles: pickPools.roles };
}));
let buildReportDraft = null;
ipcMain.handle('capture-build-report', wrap(token => {
  const shown = shownBuildReports.get(token);
  if (!shown) throw Error('Build się zmienił. Otwórz zgłoszenie jeszcze raz.');
  // A regression should replay the recommendation that caused the skip.
  const report = shown.skipped?.report || shown.report;
  buildReportDraft = {token:crypto.randomUUID(),report,currentReport:shown.skipped ? shown.report : null};
  const catalog = draftlab.catalog(game || offlineGame,baseData,report.scenario,report.scenario.alias);
  const suggestedItem=shown.skipped && (game || offlineGame).items.get(shown.skipped.id);
  const items = [...new Map([...catalog.items,...catalog.boots,...report.observed.plan,report.observed.questSlot,...shown.report.observed.plan,suggestedItem]
    .filter(Boolean).map(i=>[i.id,{id:i.id,name:i.name}])).values()].sort((a,b)=>a.name.localeCompare(b.name,'pl')||a.id-b.id);
  return {ok:true,...buildReportDraft,items,suggestedExclusion:shown.skipped?.id || null};
}));
ipcMain.handle('save-build-report', wrap(async (token, input, source) => {
  const draft = buildReportDraft;
  if (!draft || draft.token !== token) throw Error('Otwórz ponownie podgląd zgłoszenia.');
  const expectation = normalizeExpectation(input);
  const original = source==='current' && draft.currentReport ? draft.currentReport : draft.report;
  const report = expectation ? {...original,expectation} : original;
  const {filePath,canceled} = await dialog.showSaveDialog(win,{
    title:'Zapisz anonimowe zgłoszenie buildu',defaultPath:`build-${draft.report.scenario.alias}.json`,
    filters:[{name:'Zgłoszenie Champ Select Assistant',extensions:['json']}]
  });
  if (!canceled && filePath) {
    const tempFile = filePath + '.' + crypto.randomUUID() + '.tmp';
    try {
      await fs.promises.writeFile(tempFile,JSON.stringify(report,null,2),{encoding:'utf8',flag:'wx'});
      await fs.promises.rename(tempFile,filePath);
    } finally { await fs.promises.rm(tempFile,{force:true}); }
    if (expectation) replayLibrary.add(report);
  }
  return {ok:true,saved:!canceled && !!filePath};
}));
ipcMain.handle('read-build-report', wrap(text => {
  const report = readReport(text);
  draftlab.preview(report.scenario,game || offlineGame,baseData);
  return {ok:true,report};
}));
ipcMain.handle('preview-draft', wrap((input) => ({ ok: true, ...draftlab.preview(input, game || offlineGame, baseData) })));
ipcMain.handle('inspect-items', wrap(() => ({ok:true, items:draftlab.inspectionCatalog(game || offlineGame)})));
ipcMain.handle('inspect-draft-item', wrap((input,id) => ({ok:true, ...draftlab.preview(input,game || offlineGame,baseData,{inspectItem:id})})));
ipcMain.handle('mayhem-catalog', wrap(pool => ({ ok:true, ...mayhem.choicesCatalog(pool === 'KIWI_JADE' ? pool : 'KIWI') })));
ipcMain.handle('match-reviews',wrap(()=>({ok:true,matches:matchReview.list()})));
async function noteAccount() {
  const summoner = await lcu?.get('/lol-summoner/v1/current-summoner');
  const owner = ownerKey(summoner?.puuid);
  if (!owner) throw Error('Połącz klienta LoL, aby otworzyć notes swojego konta.');
  return owner;
}
ipcMain.handle('replay-bookmarks',wrap(async key=>({ok:true,...matchReview.bookmarks(key,await noteAccount())})));
ipcMain.handle('first-shop-review',wrap(async key=>({ok:true,trip:matchReview.firstShopReview(key,await noteAccount())})));
ipcMain.handle('edit-replay-bookmark',wrap(async input=>({ok:true,
  mark:matchReview.editBookmark(input?.key,await noteAccount(),input?.time,input?.text)})));
ipcMain.handle('matchup-notes',wrap(async key => ({ok:true,
  ...matchupNotes.view(await noteAccount(),matchReview.value.matches.find(m=>m.key===key))})));
ipcMain.handle('edit-matchup-note',wrap(async input => {
  const owner = await noteAccount();
  const view = matchupNotes.edit(owner,matchReview.value.matches.find(m=>m.key===input?.match),input);
  if (loading) loadingDirty = true;
  return {ok:true,...view};
}));
const currentReplays = () => replayEntries(matchReview.value.matches,replayLibrary);
ipcMain.handle('check-saved-matches',wrap(async () => {
  const {entries,missing}=currentReplays(), catalog=game || offlineGame, currentData=baseData, checks=[];
  for (const entry of entries.values()) {
    checks.push(checkReplay(entry,catalog,currentData));
    await new Promise(resolve=>setImmediate(resolve));
  }
  return {ok:true,version:app.getVersion(),patch:patchOf(catalog.provenance?.version),missing,
    checks};
}));
ipcMain.handle('manage-replay',wrap(input=>{
  if (input?.action==='import') {
    const report=readReport(input.text);
    // Keep a valid historical file even when its champion, augment or item
    // is missing from today's catalogue. checkReplay reports that case separately.
    return {ok:true,id:replayLibrary.add(report)};
  }
  if (typeof input?.id!=='string') throw Error('Wybierz zapisany przypadek.');
  const entry=currentReplays().entries.get(input.id);
  if (!entry) throw Error('Ta sytuacja wypadła już z historii meczu.');
  if (input.action==='remove') { replayLibrary.remove(entry.caseId); return {ok:true}; }
  if (input.action==='keep') return {ok:true,id:replayLibrary.add(entry.report)};
  if (input.action==='open') return {ok:true,report:entry.report};
  throw Error('Nieznana operacja na zapisanym przypadku.');
}));
ipcMain.handle('open-riot-policy',wrap(async()=>{await require('electron').shell.openExternal('https://support-developer.riotgames.com/hc/en-us/articles/22698591841939-General-Policies');return {ok:true};}));
ipcMain.handle('review-feedback',wrap(input=>({ok:true,match:matchReview.feedback(input?.key,input)})));
ipcMain.handle('correct-offer-choice',wrap(input=>{
  const match=matchReview.value.matches.find(m=>m.mode==='mayhem' && m.key===input?.key);
  offerHistory.correctOffer(match,input?.offerId,input?.cardId);
  matchReview.persist();
  return {ok:true,match};
}));
ipcMain.handle('mayhem-favorites',wrap(() => ({ok:true,entries:mayhemFavorites.list()})));
ipcMain.handle('add-mayhem-favorite',wrap(key => {
  const match = matchReview.value.matches.find(m => m.key === key);
  return {ok:true,...mayhemFavorites.add(match)};
}));
ipcMain.handle('edit-mayhem-favorite',wrap(({id,note}) => {
  mayhemFavorites.note(id,note); return {ok:true};
}));
ipcMain.handle('remove-mayhem-favorite',wrap(id => {
  mayhemFavorites.remove(id); return {ok:true};
}));
function mayhemContext(key) {
  if (currentMode !== 'mayhem' || lastState?.status !== 'loading-screen' || !loading) throw Error('Augmenty meczu można zmieniać po rozpoczęciu Mayhem. Do symulacji użyj testera draftów.');
  const state = loadingSelectState(loading.allies.find(p => p.isMe));
  if (!state || (key && state.mayhemKey !== key)) throw Error('Mecz się zmienił. Otwórz augmenty ponownie.');
  return state;
}
ipcMain.handle('get-mayhem', wrap(() => {
  const state = mayhemContext(), alias = game.championsById.get(state.me.championId).alias;
  return { ok:true, matchKey:state.mayhemKey, alias, selection:mayhemSession.value.selection,
    questReceipts:mayhemSession.value.questReceipts||[],
    autoHeadliner:automaticHeadliner(mayhemSession.value),headlinerSource:mayhemSession.value.headlinerSource||'manual',
    autoInventory:mayhemSession.value.autoInventory !== false,
    screenAugments:mayhemSession.value.screenSlots || [],
    screenUndoRevision:mayhemSession.value.screenUndoRevision || 0,
    ...mayhem.choicesCatalog(state.mayhemPool), items:draftlab.catalog(game,baseData,state,alias) };
}));
ipcMain.handle('set-mayhem', wrap(input => choiceWrites(async () => {
  if (!input?.matchKey) throw Error('Brak identyfikatora meczu. Otwórz augmenty ponownie.');
  const state = mayhemContext(input.matchKey), alias = game.championsById.get(state.me.championId).alias;
  if((input.screenUndoRevision||0)!==(mayhemSession.value.screenUndoRevision||0))throw Error('W międzyczasie cofnięto rozpoznanie. Otwórz edytor ponownie, aby zachować tę poprawkę.');
  if (input.autoInventory !== undefined && typeof input.autoInventory !== 'boolean') throw Error('Nieprawidłowy tryb odczytu ekwipunku.');
  const automatic = input.autoInventory ?? mayhemSession.value.autoInventory !== false;
  // Formularz otwarty przed zakupem nie może cofnąć świeżego odczytu z gry.
  const merged=augmentScreen.manualSelection(mayhemSession.value,input.selection,
    Array.isArray(input.knownScreenAugments)?input.knownScreenAugments:[]);
  if(input.headlinerEdited!==true)merged.selection.headliner=mayhemSession.value.selection.headliner;
  if(input.headlinerEdited===true&&typeof input.autoHeadliner!=='boolean')throw Error('Nieprawidłowy tryb wykrywania Headlinera.');
  if(input.headlinerEdited===true&&input.autoHeadliner)delete merged.selection.headliner;
  const selection = mayhem.validateSelection(automatic ? { ...merged.selection, owned:[], ownedBoots:null } : merged.selection,game,alias,state.mayhemPool);
  const removed=mayhemSession.value.selection.augments.filter(id=>!selection.augments.includes(id));
  mayhemSession.set(state.mayhemKey,selection);
  forgetOfferPicks(state,removed);
  mayhemSession.patch(state.mayhemKey,{screenIgnored:merged.screenIgnored,screenHistory:merged.screenHistory});
  mayhemSession.setAutoInventory(state.mayhemKey,automatic);
  if(input.headlinerEdited===true){mayhemSession.patch(state.mayhemKey,{autoHeadliner:input.autoHeadliner,headlinerSource:'manual'});headlinerConsensus.reset();}
  loading.visionMissed=false;
  loadingDirty = true; send(buildLoadingView());
  return { ok:true };
})));

ipcMain.handle('undo-augment-recognition',wrap(input=>choiceWrites(async()=>{
  if(!input?.matchKey||typeof input.token!=='string')throw Error('Brak rozpoznania do cofnięcia.');
  const state=mayhemContext(input.matchKey),next=augmentScreen.undoRecognition(mayhemSession.value,input.token);
  mayhemSession.patch(state.mayhemKey,{selection:next.selection,screenHistory:next.screenHistory,
    screenIgnored:next.screenIgnored,screenUndoRevision:next.screenUndoRevision});
  forgetOfferPicks(state,state.mayhem.augments.filter(id=>!next.selection.augments.includes(id)),input.token);
  loading.visionMissed=false;offerTracker.reset();visionConsensus.reset();loadingDirty=true;visionStatus('undone');
  return {ok:true};
})));
function recoverableOffer(){
  const last=matchReview.value.active?.offers?.at(-1);
  return last && last.id===loading?.recoveryOffer && last.id===loading.historyFrame?.recordId
    && !last.picked && !last.replacedBy ? last : null;
}
function historyMatch(state) {
  const me=state.me, champ=game.championsById.get(me.championId);
  return {key:`${loading.gameId||loading.sessionId}:${champ.alias}:mayhem`,alias:champ.alias,
    name:champ.name,mode:'mayhem',gameId:loading.gameId,championId:me.championId,owner:ownerKey(me.puuid)};
}
function unconfirmedHistory(state){
  const display=loading.offerDisplay, latest=matchReview.value.active?.offers?.at(-1);
  const includeLatest=!!latest && !display?.reroll && !offerTracker.pending && !offerTracker.down &&
    !display?.presented && (!loading.historyFrame || loading.recoveryOffer===latest.id);
  return offerHistory.earlierOffers(matchReview.value.active,historyMatch(state),state.mayhemPool,includeLatest);
}
function forgetOfferPicks(state,ids,receipt) {
  const match=matchReview.value.active;
  if (ids.length && match?.key===historyMatch(state).key && offerHistory.withdrawPicks(match,ids,receipt)) matchReview.persist();
}
function rememberOfferFrame(ids,at,state,partial) {
  const pool=state.mayhemPool;
  if (!offerHistory.validOffer(ids,pool)) return null;
  const previous=loading.historyFrame;
  loading.historyFrame=offerHistory.newFrame(loading.historyFrame,ids,at,()=>{
    const meta=historyMatch(state);
    const fresh=loading.liveStatus==='live' && Date.now()-(loading.liveAt||0)<6000;
    const time=fresh && Number.isFinite(loading.liveSnapshot?.gameTime) ? Math.floor(loading.liveSnapshot.gameTime) : null;
    const inventory=mayhemSession.value.autoInventory===false ? 'manual' : fresh && state.liveInventory ? 'live' : 'unknown';
    const goalKey=purchaseKey(loading.gameId||loading.sessionId,meta.alias,'mayhem',meta.owner);
    const goal=purchaseGoal.value?.key===goalKey ? purchaseGoal.value.id : null;
    const scenario=withChoices(meta.alias,state);
    let snapshot;
    try { snapshot=offerHistory.snapshotOffer(ids,scenario,meta.alias,goal,game,data,inventory); }
    catch (error) {
      log(`historia ofert Mayhem: ${error.message}`);
      snapshot=offerHistory.snapshotOffer(ids,scenario,meta.alias,goal,game,data,'unknown');
    }
    const slot=partial?.filled ? partial.cards.findIndex(c=>!c.id) : -1;
    const corrects=slot>=0 && previous?.recordId && !previous.reroll && ids[slot]!==previous.ids[slot]
      && ids.every((id,i)=>i===slot||id===previous.ids[i]) ? previous.recordId : null;
    return {pool,meta,time,snapshot,corrects};
  });
  return loading.historyFrame;
}
function saveOfferFrame(frame,pickId,receipt,source) {
  if (!frame) return;
  if(!frame.recordId){
    const shown=lastState?.final?.build?.mayhem;
    const cards=shown?.comparison?.cards;
    if(shown?.matchKey===mayhemSession.value?.key && offerHistory.sameCards(frame.ids,cards?.map(c=>c.id)))
      frame.snapshot.cards.forEach((c,i)=>{c.grade=cards[i].grade;});
  }
  const match=matchReview.ensureActive(frame.meta,frame.time);
  if (match && offerHistory.recordOffer(match,frame,pickId,receipt,source)) matchReview.persist();
  if(frame.recordId){
    loading.recoveryOffer=pickId?null:frame.recordId;
    loading.offerWasOnScreen=!pickId;
  }
}
ipcMain.handle('edit-live-offer',wrap(input=>choiceWrites(()=>{
  if(!input?.matchKey||!Number.isSafeInteger(input.token))throw Error('Brakuje bieżącej oferty.');
  const state=mayhemContext(input.matchKey);
  if(!visionConfig?.enabled || visionConfig.mode!=='auto')throw Error('Włącz automatyczny odczyt kart.');
  if(input.action==='fill'){
    const p=loading.offerDisplay?.current;
    if(!p || loading.offerDisplay.cards || p.token!==input.token || p.held || Date.now()-p.at>=augmentOffers.OFFER_HOLD_MS)
      throw Error('Oferta uległa zmianie. Otwórz aktualne karty.');
    const ids=p.cards.map(c=>c.id||input.id);
    if(!offerHistory.validOffer(ids,state.mayhemPool))throw Error('Wybierz inną kartę z puli tego meczu.');
    const frame=rememberOfferFrame(ids,p.at,state);
    frame.rects=p.cards.map(c=>c.rect);frame.visible=true;frame.aspect=p.aspect;
    saveOfferFrame(frame);
    p.filled=input.id;
    loading.visionMissed=false;
  }else if(input.action==='confirm' || input.action==='confirm-earlier'){
    const earlier=input.action==='confirm-earlier';
    const offer=earlier ? unconfirmedHistory(state).find(o=>o.id===input.token)
      : loading.visionMissed&&recoverableOffer();
    if(!offer || offer.id!==input.token || !offer.cards.some(c=>c.id===input.id))
      throw Error('Ten wybór jest już zapisany albo pojawiła się kolejna oferta.');
    const session=mayhemSession.value;
    if(session.selection.augments.includes(input.id))throw Error('Ta karta jest już zapisana.');
    const receipt=crypto.randomUUID(),screenIgnored=(session.screenIgnored||[]).filter(id=>id!==input.id);
    const next=augmentScreen.reconcile({...session,screenIgnored},[...new Set([...(session.screenSlots||[]),input.id])],
      game,state.mayhemPool,{token:receipt,at:Date.now()});
    mayhemSession.patch(state.mayhemKey,{selection:next.selection,screenSlots:next.screenSlots,screenHistory:next.screenHistory,screenIgnored});
    if(earlier){
      offerHistory.confirmEarlierOffer(offer,input.id,receipt);
      matchReview.persist();
      send(buildLoadingView());
      return {ok:true};
    }
    saveOfferFrame(loading.historyFrame,input.id,receipt,'confirmed');
    offerTracker.reset();loading.visionMissed=false;loading.offerDisplay?.clear(Date.now());
  }else throw Error('Nieznana operacja na kartach.');
  loadingDirty=true;visionStatus(input.action==='fill'?'offers':'detected');
  return {ok:true};
})));
function visionStatus(status,error=null) {
  if(loading){
    const trace=currentAugmentTrace();
    if(trace?.dirty || Date.now()-(loading.visionSavedAt||0)>=5000 || loading.visionStatus!==status)
      persistVisionDiagnostics(status,error,trace);
  }
  if(!loading || loading.visionStatus===status&&loading.visionError===error&&!loadingDirty)return;
  loading.visionStatus=status;loading.visionError=error;loadingDirty=false;send(buildLoadingView());
}
// Dwie odczytane karty i jedna nieczytelna: odznaki dla znanych, „?” nad trzecią.
function showPartialOverlay(current,s,alias,build){
  const cards=current?.cards;
  if(!augmentOverlay||!cards||![3,4].includes(cards.length)||cards.filter(c=>c.id).length<2)return augmentOverlay?.clear();
  try{
    const enemy=engine.teamProfile(s.enemies.filter(e=>e.championId).map(e=>engine.champInfo(game.championsById.get(e.championId)?.alias,game,data)));
    const partial=compareKnown(cards.map(c=>c.id||null),{champion:engine.champInfo(alias,game,data),selection:s.mayhem,build,game,pool:s.mayhemPool,enemy});
    if(partial)augmentOverlay.update(cards,partial);else augmentOverlay.clear();
  }catch(err){log(`nakładka (niepełna oferta): ${err.message}`);augmentOverlay.clear();}
}
function currentAugmentTrace(){
  const key=mayhemSession?.value?.key;
  if(!key || !loading || currentMode!=='mayhem' || String(loading.gameId||loading.sessionId)!==String(mayhemSession.value.gameId))return null;
  if(loading.clickTrace?.key!==key){
    const nameOf=id=>{
      const card=visionCatalog.find(a=>a.id===id);
      return card?.english&&card.english!==card.name ? card.name+' ('+card.english+')' : card?.name||String(id);
    };
    loading.clickTrace=new AugmentTrace(key,nameOf,readJson(userFile('augment-diagnostics.json'),null));
    loading.visionDiagnostics={...loading.visionDiagnostics,clickTrace:loading.clickTrace.entries};
  }
  return loading.clickTrace;
}
function traceAugment(event,at,details){
  if(currentAugmentTrace()?.record(event,at,details))loadingDirty=true;
}
function persistVisionDiagnostics(status,error,trace){
  const now=Date.now();
  const value={...loading.visionDiagnostics,version:app.getVersion(),at:now,status,error,matchKey:trace?.key||null,
    focused:augmentClicks.active(),inputAgeMs:augmentClicks.lastSeen?now-augmentClicks.lastSeen:null,
    streak:offerTracker.streak,pending:offerTracker.pending?.id||null,saved:mayhemSession.value?.selection?.augments?.length||0};
  const file=userFile('augment-diagnostics.json');
  try{
    fs.writeFileSync(file+'.tmp',JSON.stringify(value));fs.renameSync(file+'.tmp',file);
    if(trace)trace.dirty=false;
  }catch{/* Diagnostics must never interrupt a selection. */}
  loading.visionSavedAt=now;
}
function noteVisionRead(){
  const now=Date.now();loading.visionAt=now;
  if(now-(loading.visionReportedAt||0)>=2000){loading.visionReportedAt=now;loadingDirty=true;}
}
ipcMain.handle('augment-screen-source',wrap(async matchKey=>{
  const state=mayhemContext(matchKey);
  if(await lcu.get('/lol-gameflow/v1/gameflow-phase')!=='InProgress')throw Error('Odczyt obrazu działa podczas meczu Mayhem.');
  const handle=await augmentScreen.gameWindowHandle();
  if(!handle)throw Error('Nie widzę okna gry. Użyj okna bez ramek.');
  const sources=await require('electron').desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false});
  const source=augmentScreen.sourceForHandle(sources,handle);
  mayhemContext(matchKey);
  if(!source)throw Error('Nie mogę odczytać okna gry. Użyj trybu okna bez ramek.');
  visionToken=crypto.randomUUID();visionLastFrame=0;visionConsensus.reset();headlinerConsensus.reset();
  offerTracker.reset();
  const display=loading.offerDisplay ||= new augmentOffers.OfferDisplay();
  if(visionConfig?.mode==='auto')augmentClicks.start(handle,event=>{
    if(loading?.offerDisplay!==display)return;
    // The watcher emits focus heartbeats every 250 ms. A heartbeat must not
    // invalidate new card geometry just verified in compact view.
    if(event.type==='focus'&&!event.focused&&offerTracker.paused)return;
    if(event.type==='down'){
      // Klik w grze (wybór, przerzut) chowa odznaki do następnej klatki z kartami.
      loading.overlayCardsAt=0;augmentOverlay?.tick();
      const visible=display.presented||display.candidate;
      const slot=visible && event.at>=visible.at && event.at-visible.at<augmentOffers.OFFER_HOLD_MS
        ?offerHistory.rerollSlot(visible.cards.map(c=>c.rect),event,visible.aspect):-1;
      if(slot>=0){
        // A quick reroll can arrive before the second OCR pass. The actual
        // button press corroborates the freshly seen, fully bounded lineup.
        const frame=loading.historyFrame;
        if(frame && frame.seenAt===visible.at && event.at-frame.seenAt<=3500 &&
          offerHistory.sameCards(frame.ids,visible.cards.map(c=>c.id))){
          if(!frame.recordId)saveOfferFrame(frame);
          frame.visible=true;
        }
        display.invalidateReroll(slot,event.at);
        offerTracker.abort('reroll',event.at);
        traceAugment('reroll',event.at,{slot:slot+1,id:visible.cards[slot].id});
        loading.offerWasOnScreen=false;loading.recoveryOffer=null;loading.visionMissed=false;loadingDirty=true;
      }
    }
    offerHistory.rerollInput(loading.historyFrame,event);
    if(event.type==='cancel'){
      if(event.sourceEnded)display.hold(event.at);
      else{display.clear(event.at);loading.recoveryOffer=null;loading.offerWasOnScreen=false;loading.visionMissed=false;}
      loadingDirty=true;
    }
    if(event.type==='focus'&&!event.focused){
      if(offerTracker.hasChoiceInput())loading.visionMissed=true;
      headlinerConsensus.reset();loadingDirty=true;
    }
    offerTracker.input(event);
    if(event.type==='focus'&&!event.focused && !display.current)visionStatus('paused');
    else if(loadingDirty)visionStatus(loading?.visionStatus||'scanning');
  });
  win.webContents.setBackgroundThrottling(false);
  return {ok:true,sourceId:source.id,token:visionToken,pool:state.mayhemPool};
}));
function stopVisionWorkers(keepDisplay=false){
  if(visionToken && loading?.clickTrace){
    offerTracker.abort('capture-ended',Date.now());
    if(loading.clickTrace.dirty)persistVisionDiagnostics(loading.visionStatus||'paused',null,loading.clickTrace);
  }
  if(keepDisplay===true){
    const display=loading?.offerDisplay,key=display?.uiKey;
    display?.hold(Date.now());
    if(display?.uiKey!==key)loadingDirty=true;
  }else if(loading){
    offerHistory.rerollInput(loading.historyFrame,{type:'cancel'});
    loading.offerDisplay?.clear();loading.recoveryOffer=null;loading.offerWasOnScreen=false;loading.visionMissed=false;
  }
  visionToken='';visionConsensus.reset();headlinerConsensus.reset();
  if(loading)loading.overlayCardsAt=0;
  augmentOverlay?.clear();
  windowsOcr.stop();augmentClicks.stop();offerTracker.reset();
  if(win&&!win.isDestroyed())win.webContents.setBackgroundThrottling(true);
}
ipcMain.handle('stop-augment-capture',(_event,retryMatch)=>stopVisionWorkers(
  !!retryMatch && retryMatch===lastState?.final?.build?.mayhem?.matchKey && visionConfig?.enabled && visionConfig.mode==='auto'));
ipcMain.handle('set-augment-screen',wrap(input=>choiceWrites(async()=>{
  const state=mayhemContext(input?.matchKey);
  const config=augmentVision.validateConfig(input.config);
  writeJson(userFile('augment-screen.json'),config);visionConfig=config;visionRevision++;visionConsensus.reset();
  offerTracker.reset();
  if(!config.enabled)stopVisionWorkers();
  else if(config.mode!=='auto')augmentClicks.stop();
  loading.visionStatus=config.enabled?'waiting':'off';loading.visionError=null;send(buildLoadingView());
  return {ok:true,matchKey:state.mayhemKey};
})));
ipcMain.handle('augment-screen-problem',wrap(input=>{
  mayhemContext(input?.matchKey);visionConsensus.reset();offerTracker.abort('capture-error',Date.now());
  const error=typeof input.error==='string'?input.error.slice(0,220):'Nie udało się odczytać obrazu gry. Użyj okna bez ramek.';
  visionStatus('capture-error',error);return {ok:true};
}));
ipcMain.handle('augment-screen-preview',wrap(async input=>{
  const state=mayhemContext(input?.matchKey);
  if(!visionToken || input.token!==visionToken)throw Error('Otwórz odczyt ekranu ponownie.');
  const result=await windowsOcr.read(input.png);
  mayhemContext(input.matchKey);
  if(result?.error==='language')throw Error('Windows nie ma OCR po polsku ani angielsku. Dodaj odpowiedni język OCR w ustawieniach Windows.');
  if(!result?.readings)throw Error('OCR nie odczytał obrazu. Sprawdź, czy w zaznaczonym obszarze widać nazwę.');
  const detected=augmentVision.recognizeText(result.readings,visionCatalog,state.mayhemPool);
  return {ok:true,...detected,name:visionCatalog.find(a=>a.id===detected.id)?.name};
}));
ipcMain.handle('test-offer-screenshot',wrap(async input=>{
  if(screenshotOcr.pending)throw Error('Trwa odczyt poprzedniego zrzutu.');
  try{return {ok:true,...await testOfferScreenshot(input,screenshotOcr,visionCatalog)};}
  finally{screenshotOcr.stop();}
}));
ipcMain.handle('augment-screen-frame',wrap(async input=>{
  const state=mayhemContext(input?.matchKey);
  if(!visionConfig?.enabled || !visionToken || input.token!==visionToken || input.revision!==visionRevision
    || !Number.isSafeInteger(input.frame) || input.frame<=visionLastFrame)return {ok:false,error:'Nieaktualny odczyt obrazu.'};
  visionLastFrame=input.frame;
  if(visionConfig.mode==='auto')return readAutomaticAugment(input,state);
  if(!augmentVision.sameLayout(visionConfig,input.width,input.height)){visionConsensus.reset();visionStatus('layout');return {ok:true};}
  const result=await windowsOcr.read(input.png);
  return choiceWrites(async()=>{
  mayhemContext(input.matchKey);
  if(!visionConfig?.enabled || input.token!==visionToken || input.revision!==visionRevision)return {ok:false,error:'Nieaktualny odczyt.'};
    if(!result?.readings){visionConsensus.reset();visionStatus(result?.error==='language'?'language':'ocr-error');return {ok:true};}
    noteVisionRead();
  const matches=[augmentVision.recognizeText(result.readings,visionCatalog,state.mayhemPool)];
  const stable=visionConsensus.observe(`${state.mayhemKey}:${visionRevision}:${visionToken}`,matches);
  if(stable.some(Boolean)){
    try{
      const known=mayhemSession.value.screenSlots || [];
      const next=augmentScreen.reconcile(mayhemSession.value,[...known,...stable.filter(id=>id&&!known.includes(id))],game,state.mayhemPool,{token:crypto.randomUUID(),at:Date.now()});
      if(JSON.stringify(next)!==JSON.stringify(mayhemSession.value)){
        mayhemSession.patch(state.mayhemKey,{selection:next.selection,screenSlots:next.screenSlots,screenHistory:next.screenHistory});loadingDirty=true;
      }
    }catch{visionStatus('conflict');return {ok:true};}
  }
  visionStatus(matches.some(m=>m.status==='ambiguous')?'ambiguous':matches.some(m=>m.status==='match')?'reading':'unreadable');
  if(loadingDirty){loadingDirty=false;send(buildLoadingView());}
  return {ok:true};
  });
}));
async function readAutomaticAugment(input,state){
  const display=loading.offerDisplay;
  if(!augmentClicks.child || !display)return {ok:false,error:'Ponawiam odczyt okna gry.'};
  const active=augmentClicks.active();
  if(!active&&!offerTracker.paused)offerTracker.input({type:'focus',focused:false,sourceStale:augmentClicks.focused,at:Date.now()});
  const focusedAtCapture=active&&input.at>=offerTracker.resumedAt;
  const grid=augmentOffers.readGrid(input.grid);
  loading.visionDiagnostics={...(loading.visionDiagnostics||{}),width:input.width,height:input.height,
    frame:input.frame,frameValid:!!grid?.valid,receivedAt:Date.now()};
  function unavailable(status){
    const key=display.uiKey;
    display.hold(Date.now());
    if(key!==display.uiKey)loadingDirty=true;
    offerTracker.abort(status,Date.now());headlinerConsensus.reset();visionStatus(status);
    return {ok:true};
  }
  if(!Number.isInteger(input.width)||!Number.isInteger(input.height)||input.width<640||input.height<400||input.width>10000||input.height>10000
    ||!Number.isSafeInteger(input.at)||Math.abs(Date.now()-input.at)>1500||!grid?.valid)return unavailable('unreadable-frame');
  const started=Date.now(),result=await augmentOffers.readOfferOcr(windowsOcr,input,grid),readMs=Date.now()-started;
  return choiceWrites(async()=>{
    const currentState=mayhemContext(input.matchKey);
    if(!visionConfig?.enabled||visionConfig.mode!=='auto'||input.token!==visionToken||input.revision!==visionRevision)return {ok:false,error:'Nieaktualny odczyt.'};
    // Reject pre-reroll pixels everywhere, including the offer history and the click tracker.
    if(input.at<=display.after)return {ok:true};
    if(!result?.layouts)return unavailable(result?.error==='language'?'language':'ocr-error');
    noteVisionRead();
    const focusedNow=augmentClicks.active();
    const canTrack=focusedAtCapture && focusedNow && input.at>offerTracker.cancelledAt && input.at>=offerTracker.resumedAt;
    if(canTrack && automaticHeadliner(mayhemSession.value)&&!mayhemSession.value.selection.headliner){
      const headliner=headlinerConsensus.observe(`${state.mayhemKey}:${visionToken}:${visionRevision}`,result,input.at);
      const patch=headliner&&applyHeadliner(mayhemSession.value,headliner);
      if(patch){mayhemSession.patch(state.mayhemKey,patch);loadingDirty=true;}
    }
    const detected=augmentOffers.detectOffer({...result,crop:augmentVision.offerCrop(input.width,input.height)},grid,visionCatalog,state.mayhemPool);
    const cards=detected.cards||detected.partial;
    loading.visionDiagnostics={...loading.visionDiagnostics,readMs,
      titles:detected.candidates.length,cards:detected.cards?.length||0,
      recognizedIds:detected.candidates.map(c=>c.id)};
    if(display.waitingForReroll(cards,input.at)){
      traceAugment('waiting',input.at);
      visionStatus('rerolling');return {ok:true};
    }
    if(cards)traceAugment('offer',input.at,{ids:cards.map(c=>c.id),focused:focusedNow});
    else if(result.titleBandAttempted)traceAugment('missing-layout',input.at,{titleCount:new Set(detected.candidates.map(c=>c.id)).size});
    const prior=display.current,uiKey=display.uiKey,aspect=input.width/input.height;
    const gesture=offerTracker.pending?.cards;
    const id=canTrack?offerTracker.observe({...detected,grid,at:input.at,aspect,active:true,readMs}):null;
    display.observe(cards,input.at,aspect,grid,detected.candidates);
    const shown=display.current;
    const readable=list=>[3,4].includes(list?.length)&&list.filter(c=>c.id).length>=2;
    if(readable(cards)||shown&&!shown.held&&shown.at===input.at&&readable(shown.cards))loading.overlayCardsAt=input.at;
    else if(!cards&&!shown)loading.overlayCardsAt=0;
    augmentOverlay?.tick();
    if(display.uiKey!==uiKey)loadingDirty=true;
    if(!focusedNow){
      const confirmed=display.current;
      const ids=confirmed && (!cards || !confirmed.held) ? confirmed.cards.map(c=>c.id) : null;
      offerTracker.preview(cards,ids,input.at,grid,detected.candidates,aspect);
    }
    if(cards?.some((c,i)=>c.id&&c.id!==loading.historyFrame?.ids?.[i])){
      loading.recoveryOffer=null;loading.visionMissed=false;
    }
    if(detected.cards){
      const frame=rememberOfferFrame(detected.cards.map(c=>c.id),input.at,currentState,prior);
      if(frame){
        frame.rects=detected.cards.map(c=>c.rect);frame.aspect=aspect;frame.visible=true;
        if(display.current && !display.current.held && display.cards)saveOfferFrame(frame);
      }
    }else if(loading.historyFrame)loading.historyFrame.visible=!!display.current?.filled && !display.current.held;
    if(cards||id)loading.visionMissed=false;
    else if(!display.current && !offerTracker.pending && !offerTracker.down && loading.offerWasOnScreen && recoverableOffer()){
      loading.visionMissed=true;loading.offerWasOnScreen=false;loadingDirty=true;
    }
    let saved=false;
    if(id){
      let failure='validation';
      try{
        const known=mayhemSession.value.screenSlots||[];
        const receipt=crypto.randomUUID();
        const next=augmentScreen.reconcile(mayhemSession.value,[...new Set([...known,id])],game,state.mayhemPool,{token:receipt,at:Date.now()});
        const selected=next.selection.augments.includes(id),alreadySelected=mayhemSession.value.selection.augments.includes(id);
        failure='write';
        if(JSON.stringify(next)!==JSON.stringify(mayhemSession.value)){
          mayhemSession.patch(state.mayhemKey,{selection:next.selection,screenSlots:next.screenSlots,screenHistory:next.screenHistory});loadingDirty=true;
        }
        saved=selected&&!alreadySelected;
        if(saved)traceAugment('saved',Date.now(),{id});
        else traceAugment('discard',Date.now(),{id,reason:alreadySelected?'duplicate':'ignored'});
        failure='history';
        if(selected && offerHistory.sameCards(gesture?.map(c=>c.id),loading.historyFrame?.ids)) {
          saveOfferFrame(loading.historyFrame,id,receipt);
        }
        if(saved){
          const linked=matchReview.value.active?.offers?.some(offer=>offer.receipt===receipt);
          traceAugment(linked?'history':'partial-history',Date.now(),{id});
        }
        display.clear(input.at);loading.visionMissed=false;loading.offerWasOnScreen=false;loadingDirty=true;
      }catch{traceAugment('discard',Date.now(),{id,reason:failure});visionStatus(saved?'detected':'conflict');return {ok:true};}
    }
    const status=saved?'detected':offerTracker.pending?'confirming':display.current?.held?'held-offer':
      display.cards?'offers':display.current?'partial-offer':detected.cards?'reading-offers':
      loading.visionMissed?'missed':display.reroll?'rerolling':detected.candidates.length?'partial':focusedNow?'scanning':'paused';
    visionStatus(status);
    if(loadingDirty){loadingDirty=false;send(buildLoadingView());}
    return {ok:true};
  });
}
app.on('before-quit',stopVisionWorkers);
app.on('before-quit',()=>screenshotOcr.stop());

// ---------- aktualizacje ----------

let updates = null;
let update = null;
ipcMain.handle('get-update', () => update);
ipcMain.handle('app-version', () => app.getVersion());
ipcMain.handle('update-action', () => {
  if (!updates || !update) return { ok: false };
  if (update.state === 'downloading') return { ok: false };
  if (update.state === 'ready') updates.install();
  else updates.openPage();
  return { ok: true };
});
ipcMain.handle('open-data-file', () => require('electron').shell.showItemInFolder(dataFile));
ipcMain.handle('reload-data', wrap(async () => {
  ({ data: baseData, file: dataFile } = loadData());
  recomputeData();
  lastSessionJson = '';
  return { ok: true };
}));

ipcMain.handle('toggle-stats', wrap(async () => {
  settings.stats = !settings.stats;
  writeJson(userFile('settings.json'), settings);
  recomputeData();
  if (settings.stats) loadMeta();
  if(loading){if(settings.stats)fetchPlayerStats(loading);loadingDirty=true;send(buildLoadingView());}
  lastSessionJson = '';
  return { ok: true, enabled: settings.stats };
}));
ipcMain.handle('toggle-auto-item-set', wrap(async () => {
  settings.autoItemSet = !settings.autoItemSet;
  writeJson(userFile('settings.json'), settings);
  autoItemSet.key = '';
  lastSessionJson = '';
  return { ok: true, enabled: settings.autoItemSet };
}));
ipcMain.handle('toggle-auto-runes', wrap(async () => {
  settings.autoRunes = !settings.autoRunes;
  writeJson(userFile('settings.json'), settings);
  autoRunes.key = '';
  lastSessionJson = '';
  return { ok: true, enabled: settings.autoRunes };
}));
// Skąd brać grafiki championów (Cho'Gath jako przykład): status każdej ścieżki.
async function tileDiagnostics(id) {
  const status = (p) => (p ? lcu.raw('GET', p).then((r) => r.status).catch((e) => String(e.message)) : null);
  const tilePath = await tilePathFor(id, id * 1000).catch(() => '');
  return { tilePath, viaJson: await status(tilePath), legacy: await status(`/lol-game-data/assets/v1/champion-tiles/${id}/${id * 1000}.jpg`), icon: await status(`/lol-game-data/assets/v1/champion-icons/${id}.png`) };
}
// Skórka wybrana w champ select: czy klient ma jej kafelek (diagnostyka "starych" ikon).
async function skinDiagnostics(championId, skinId) {
  const tilePath = await tilePathFor(championId, skinId).catch(() => '');
  const status = tilePath ? await lcu.raw('GET', tilePath).then((r) => r.status).catch((e) => String(e.message)) : null;
  return { championId, skinId, tilePath, status };
}
// Zestawy przedmiotów: ile ich jest i ile zajmują (bez treści), żeby zobaczyć, czemu klient ich nie przyjmuje.
async function itemSetDiagnostics() {
  const me = await lcu.get('/lol-summoner/v1/current-summoner').catch(() => null);
  if (!me || !me.summonerId) return null;
  const current = await lcu.get(`/lol-item-sets/v1/item-sets/${me.summonerId}/sets`).catch(() => null);
  const sets = (current && current.itemSets) || [];
  return { count: sets.length, bytes: Buffer.byteLength(JSON.stringify(current || {})), groups: itemSetGroups(sets) };
}

// Surowe odpowiedzi maestrii z każdego endpointu (Twoje konto), żeby sprawdzić, skąd brakuje championów.
async function masteryDiagnostics() {
  const me = await lcu.get('/lol-summoner/v1/current-summoner').catch(() => null);
  const out = { account: me ? { gameName: me.gameName, tagLine: me.tagLine, summonerId: me.summonerId } : null, endpoints: {} };
  for (const p of require('./gamedata').masteryPaths(me)) {
    const res = await lcu.raw('GET', p).catch((err) => ({ status: 0, body: Buffer.from(String(err.message)) }));
    let body = null;
    try { body = JSON.parse(res.body.toString('utf8')); } catch { body = res.body.toString('utf8').slice(0, 300); }
    const list = require('./gamedata').masteryList(body);
    out.endpoints[p.replace(/[0-9a-f-]{30,}/i, '{puuid}')] = {
      status: res.status,
      count: list ? list.length : null,
      shape: list ? Object.keys(list[0] || {}) : typeof body === 'object' && body ? Object.keys(body).slice(0, 20) : body,
      sample: list ? list.slice(0, 60).map((x) => ({ championId: x.championId, championLevel: x.championLevel, championPoints: x.championPoints })) : null,
    };
  }
  return out;
}

ipcMain.handle('stats-diagnostics', wrap(async () => {
  // Twoje konto jako przykładowy gracz: plik pokaże też odpowiedzi narzędzi profilu i historii gier.
  let player = null;
  if (lcu) {
    const me = await lcu.get('/lol-summoner/v1/current-summoner').catch(() => null);
    const locale = await lcu.get('/riotclient/region-locale').catch(() => null);
    const region = String((locale && (locale.webRegion || locale.region)) || '').toUpperCase();
    if (me && me.gameName && me.tagLine) player = { gameName: me.gameName, tagLine: me.tagLine, region };
  }
  const report = await provider.diagnostics(game || require('./gamedata').emptyGameData(), undefined, undefined, player);
  // Dane z klienta do sprawdzenia banów i maestrii (bez danych innych graczy: tylko komórki, championy i akcje).
  if (lcu) {
    const session = await lcu.get('/lol-champ-select/v1/session').catch(() => null);
    const mastery = await loadMastery(lcu).catch(() => null);
    const team = (list) => (list || []).map((p) => ({ cellId: p.cellId, championId: p.championId, championPickIntent: p.championPickIntent, assignedPosition: p.assignedPosition, selectedSkinId: p.selectedSkinId }));
    report.lcu = {
      champSelect: session ? {
        localPlayerCellId: session.localPlayerCellId, myTeam: team(session.myTeam), theirTeam: team(session.theirTeam),
        actions: session.actions, bans: session.bans, phase: session.timer && session.timer.phase,
        pickable: await lcu.get('/lol-champ-select/v1/pickable-champion-ids').catch((e) => String(e.message)),
        disabled: await lcu.get('/lol-champ-select/v1/disabled-champion-ids').catch((e) => String(e.message)),
        skins: await Promise.all([...(session.myTeam || []), ...(session.theirTeam || [])].filter((p) => p.championId > 0)
          .map((p) => skinDiagnostics(p.championId, p.selectedSkinId || p.championId * 1000))),
      } : null,
      mastery: mastery ? { counts: mastery.raw, champions: mastery.map.size } : null,
      masteryRaw: await masteryDiagnostics(),
      tiles: await tileDiagnostics(31),
      itemSets: await itemSetDiagnostics(),
    };
  }
  const file = path.join(app.getPath('documents'), 'champ-select-diagnostyka-opgg.json');
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  require('electron').shell.showItemInFolder(file);
  return { ok: !report.error, file, error: report.error };
}));

app.whenReady().then(() => {
  if (!primaryInstance) return;
  ({ data: baseData, file: dataFile } = loadData());
  data = baseData;
  initStats();
  // Ikony z klienta (wymagają autoryzacji, więc pobiera je proces główny).
  // Obrazki z klienta trzymane w pamięci: kolejne odświeżenia widoku nie pytają klienta o to samo.
  const assetCache = new Map();
  protocol.handle('lcuasset', async (request) => {
    const url = new URL(request.url);
    const hit = assetCache.get(url.pathname);
    if (hit) return new Response(hit.body, { status: 200, headers: { 'Content-Type': hit.type } });
    if (!lcu) return new Response(null, { status: 503 });
    try {
      // Kafelek skina: ścieżka z danych championa (tilePath, np. ASSETS/Characters/.../*_tile_*.jpg), potem stara ścieżka
      // champion-tiles, a na końcu zwykła ikona championa.
      const tile = /^\/lol-game-data\/assets\/v1\/champion-tiles\/(\d+)\/(\d+)\.jpg$/.exec(url.pathname);
      let res = null;
      let fallback = false;
      if (tile) {
        const tilePath = await tilePathFor(Number(tile[1]), Number(tile[2]));
        if (tilePath) res = await lcu.raw('GET', tilePath);
        if (!res || res.status !== 200) res = await lcu.raw('GET', url.pathname);
        if (res.status !== 200) {
          if (!tileFailLogged) { tileFailLogged = true; log(`kafelek championa ${url.pathname} (${tilePath || 'brak tilePath'}): ${res.status}, używam ikony`); }
          res = await lcu.raw('GET', `/lol-game-data/assets/v1/champion-icons/${tile[1]}.png`);
          fallback = true;
        }
      } else {
        res = await lcu.raw('GET', url.pathname);
      }
      // Zastępczej ikony nie zapamiętujemy: przy następnym odświeżeniu spróbujemy znowu pobrać kafelek skina.
      if (res.status === 200 && !fallback) {
        if (assetCache.size > 600) assetCache.delete(assetCache.keys().next().value);
        assetCache.set(url.pathname, { body: res.body, type: res.headers['content-type'] || 'image/png' });
      }
      return new Response(res.body, { status: res.status, headers: { 'Content-Type': res.headers['content-type'] || 'image/png', 'Cache-Control': fallback ? 'no-store' : 'max-age=86400' } });
    } catch {
      return new Response(null, { status: 502 });
    }
  });

  win = new BrowserWindow({
    show: false,
    width: 1100, height: 760, minWidth: 820, minHeight: 600,
    backgroundColor: '#0e1116',
    title: 'Champ Select Assistant',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  augmentOverlay = new AugmentOverlay({ BrowserWindow, screen:require('electron').screen, log,
    rect:()=>augmentClicks.rect, visible:overlayVisible });
  desktop = createDesktop({ app, win, Tray, Menu, nativeImage, globalShortcut, screen:require('electron').screen,settings,
    onOverlayChange:enabled=>augmentOverlay?.setEnabled(enabled),
    onBookmark:markReplayMoment,
    onShortcutChange:()=>{if(lastState && desktop)send(lastState);},
    onViewMode:compact=>win.webContents.send('view-mode',compact),
    saveSettings: () => writeJson(userFile('settings.json'), settings), log,
    notify: message => { dialog.showMessageBox({ type: 'info', title: 'Skrót klawiaturowy', message }).catch(err => log(err.message)); } });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  updates = initUpdates((u) => {
    update = u;
    if (win && !win.isDestroyed()) win.webContents.send('update', u);
  }, log);
  tick();
  setInterval(tick, 1000);
});

app.on('window-all-closed', () => app.quit());

const prisma = require("../config/db");
const playerCard = require("../services/playerCardService");
const { hashPassword, comparePassword } = require("../utils/password");
const { levelFromTotalXp } = require("../utils/xp");
const { enqueueLevelUps } = require("../services/rewardService");
const { awardLevelUps } = require("../services/seasonPassService");
const { multiplierFor } = require("../services/eventsService");
const transferService = require("../services/transferService");
const { getStripeClient } = require("../config/stripe");
const { bumpMissions } = require("../services/missionsService");
const { trackFeature, trackEconomy } = require("../services/analyticsService");
const { syncAchievements } = require("../services/achievementsService");
const { getGameSettings } = require("../services/settingsService");
const { TRAIT_TIERS, TRAIT_RESPEC_TOKENS, parseTraits } = require("../utils/traits");

// Absolute origin the player's browser is served from — used to build the
// Stripe Checkout success/cancel redirect targets. No trailing slash.
const APP_URL = (process.env.APP_URL || "http://localhost:5173").replace(/\/+$/, "");

const ATTRIBUTE_FIELDS = {
  viteza: "attrSpeed",
  tehnica: "attrTechnique",
  pase: "attrPassing",
  fizic: "attrPhysical",
  aparare: "attrDefense",
  atac: "attrAttack",
};

const ENERGY_COST_PER_SESSION = 10;
const XP_PER_SESSION = 80;
// Training mini-game: how well the player timed the drill. The client reports
// it, so the bonus is deliberately small — the most a forged request can gain
// is the same +25% an honest perfect hit earns.
const TRAIN_QUALITY_XP = { perfect: 1.25, good: 1.1 };
const ATTRIBUTE_CAP = 1000;

const ENERGY_MAX = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// SHOP CATALOG
// The game has no payment provider wired up, so every "real money" purchase
// (priceEur) is *simulated*: the resources are granted immediately and no
// balance is charged. Token purchases really do spend the player's tokens.
// `bonus` is a percentage added on top of the headline amount when granted.
// ---------------------------------------------------------------------------

// Energy packs — bought with real money (simulated).
const ENERGY_PACKS = [
  { id: "energy_100", energy: 100, bonus: 0, priceEur: 2.49 },
  { id: "energy_250", energy: 250, bonus: 0, priceEur: 4.99, tag: "POPULAR" },
  { id: "energy_550", energy: 550, bonus: 10, priceEur: 9.99 },
  { id: "energy_1200", energy: 1200, bonus: 20, priceEur: 19.99 },
];

// Currency (cash) packs — bought with real money (simulated).
const CURRENCY_PACKS = [
  { id: "cash_10k", cash: 10000, bonus: 0, priceEur: 1.99 },
  { id: "cash_30k", cash: 30000, bonus: 0, priceEur: 4.99, tag: "BEST_VALUE" },
  { id: "cash_75k", cash: 75000, bonus: 15, priceEur: 9.99 },
  { id: "cash_160k", cash: 160000, bonus: 25, priceEur: 19.99 },
];

// Energy refills — bought with tokens (really spends tokens).
const TOKEN_ENERGY_PACKS = [
  { id: "trefill_50", energy: 50, bonus: 0, tokens: 5 },
  { id: "trefill_120", energy: 120, bonus: 0, tokens: 10 },
  { id: "trefill_300", energy: 300, bonus: 10, tokens: 20 },
  { id: "trefill_650", energy: 650, bonus: 20, tokens: 40 },
];

// Repeatable "Super Value" bundle — real money (simulated).
const SHOP_BUNDLE = { id: "bundle_super", cash: 75000, energy: 550, priceEur: 14.99 };

// One-time discounted Starter Pack — real money (simulated), once per account.
const STARTER_PACK = { id: "starter_pack", cash: 50000, energy: 400, tokens: 15, priceEur: 2.99, valueEur: 12.99 };

const { dailyCashForLevel } = require("../utils/dailyBonus");

function withBonus(amount, bonus) {
  return amount + Math.round((amount * (bonus || 0)) / 100);
}

// Login streak: claiming within 48h of the previous claim keeps it alive.
// Each day adds +15% cash up to day 7, and every 7th day adds bonus tokens.
const STREAK_WINDOW_MS = 2 * DAY_MS;
const STREAK_STEP_PCT = 15;
const STREAK_CAP_DAYS = 7;
const STREAK_WEEK_TOKENS = 2;

function dailyGiftState(user, settings) {
  const last = user.lastDailyGiftAt ? new Date(user.lastDailyGiftAt).getTime() : 0;
  const availableAtMs = last ? last + DAY_MS : 0;
  const ready = Date.now() >= availableAtMs;

  const alive = !!last && Date.now() - last < STREAK_WINDOW_MS;
  const streak = alive ? user.giftStreak || 0 : 0; // what the player holds right now
  const nextStreak = streak + 1;                   // what the next claim makes it
  const bonusPct = (Math.min(nextStreak, STREAK_CAP_DAYS) - 1) * STREAK_STEP_PCT;

  return {
    ready,
    availableAt: availableAtMs ? new Date(availableAtMs).toISOString() : null,
    cash: Math.round(dailyCashForLevel(user.level, settings) * (1 + bonusPct / 100)),
    tokens: 1 + (nextStreak % STREAK_CAP_DAYS === 0 ? STREAK_WEEK_TOKENS : 0),
    streak,
    nextStreak,
    bonusPct,
    streakCap: STREAK_CAP_DAYS,
    // The streak is lost if the gift isn't claimed by this moment.
    streakExpiresAt: alive ? new Date(last + STREAK_WINDOW_MS).toISOString() : null,
  };
}

function publicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

// GET /api/players/me
async function getMe(req, res) {
  res.json({ user: publicUser(req.user), progression: levelFromTotalXp(req.user.xp) });
}

// PATCH /api/players/me   { firstName?, lastName?, nationality? }
async function updateProfile(req, res, next) {
  try {
    const { firstName, lastName, nationality } = req.body;
    if (nationality !== undefined && nationality !== null && !/^[A-Z]{2}$/.test(nationality)) {
      return res.status(400).json({ error: "Naționalitate invalidă." });
    }
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        firstName: firstName ?? undefined,
        lastName: lastName ?? undefined,
        nationality: nationality !== undefined ? nationality : undefined,
      },
    });
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/tutorial-seen — dismiss the one-time onboarding tutorial.
async function markTutorialSeen(req, res, next) {
  try {
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: { tutorialSeenAt: new Date() },
    });
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
}

// Page ids that have a one-time "coach tip".
const TIP_PAGES = ["dashboard", "training", "team", "competitions", "match", "predictions", "events", "shop", "manage"];

// POST /api/players/me/page-tip-seen   { page }
// Records that the player has dismissed the coach tip for one page.
async function markPageTipSeen(req, res, next) {
  try {
    const page = String((req.body || {}).page || "");
    if (!TIP_PAGES.includes(page)) {
      return res.status(400).json({ error: "Pagină necunoscută." });
    }
    let seen = [];
    try { seen = JSON.parse(req.user.pageTipsSeenJson || "[]"); } catch { seen = []; }
    if (!Array.isArray(seen)) seen = [];
    if (!seen.includes(page)) seen.push(page);
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: { pageTipsSeenJson: JSON.stringify(seen) },
    });
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/manager-notice/dismiss — acknowledge the "you were
// elected manager" notice so it stops showing.
async function dismissManagerNotice(req, res, next) {
  try {
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: { managerElectedAt: null },
    });
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
}

// PATCH /api/players/me/password   { currentPassword, newPassword }
async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body;
    // Accounts created via Google/Facebook have no local password yet — they may
    // set an initial one here without providing a current password.
    const hasLocalPassword = !!req.user.passwordHash;

    if (!newPassword || (hasLocalPassword && !currentPassword)) {
      return res.status(400).json({ error: "Parola curentă și noua parolă sunt obligatorii." });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: "Noua parolă trebuie să aibă minimum 8 caractere." });
    }

    if (hasLocalPassword) {
      const valid = await comparePassword(currentPassword, req.user.passwordHash);
      if (!valid) return res.status(401).json({ error: "Parola curentă este incorectă." });
    }

    const passwordHash = await hashPassword(newPassword);
    await prisma.user.update({ where: { id: req.user.id }, data: { passwordHash } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/train   { attribute: "viteza"|"tehnica"|"pase"|"fizic"|"aparare"|"atac", quality?: "perfect"|"good" }
async function train(req, res, next) {
  try {
    const { attribute, quality } = req.body;
    const field = ATTRIBUTE_FIELDS[attribute];
    if (!field) {
      return res.status(400).json({ error: `Atribut invalid. Valori acceptate: ${Object.keys(ATTRIBUTE_FIELDS).join(", ")}.` });
    }

    const user = req.user;
    if (user.energy < ENERGY_COST_PER_SESSION) {
      return res.status(409).json({ error: "Energie insuficientă pentru antrenament." });
    }
    if (user[field] >= ATTRIBUTE_CAP) {
      return res.status(409).json({ error: "Acest atribut este deja la nivel maxim." });
    }

    // A live DOUBLE_TRAINING_XP event multiplies the XP from this session.
    const qualityMult = TRAIN_QUALITY_XP[quality] || 1;
    const xpGain = Math.round(XP_PER_SESSION * qualityMult * (await multiplierFor("DOUBLE_TRAINING_XP")));
    // Relative, conditional update: concurrent sessions (double tap, two
    // tabs) each pay their own energy and can never push energy below zero or
    // the attribute past its cap — previously both wrote the same absolute
    // values read before the request, granting XP twice for one energy cost.
    let derived;
    let levelBefore = null; // set when this session crossed a player level
    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.user.updateMany({
        where: { id: user.id, energy: { gte: ENERGY_COST_PER_SESSION }, [field]: { lt: ATTRIBUTE_CAP } },
        data: {
          [field]: { increment: 1 },
          energy: { decrement: ENERGY_COST_PER_SESSION },
          xp: { increment: xpGain },
        },
      });
      if (r.count === 0) {
        throw Object.assign(new Error("Energie insuficientă sau atribut deja la maxim."), { status: 409 });
      }
      let u = await tx.user.findUnique({ where: { id: user.id } });
      derived = levelFromTotalXp(u.xp);
      if (derived.level !== u.level) {
        const prevLevel = u.level;
        levelBefore = prevLevel;
        u = await tx.user.update({ where: { id: user.id }, data: { level: derived.level } });
        await enqueueLevelUps(tx, user.id, prevLevel, derived.level);
      }
      return u;
    }).catch((err) => {
      if (err.status) { res.status(err.status).json({ error: err.message }); return null; }
      throw err;
    });
    if (!updated) return;

    trackFeature("TRAIN");
    await bumpMissions(user.id, "TRAIN");
    if (quality === "perfect") await bumpMissions(user.id, "PERFECT");
    if (levelBefore != null && derived.level > levelBefore) await awardLevelUps(user.id, levelBefore, derived.level);

    res.json({ user: publicUser(updated), progression: derived, xpGain });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/trait   { tier: 10|25|50, trait }
// Picks the specialisation for one level milestone (utils/traits.js). The
// first pick in a tier is free; replacing it costs TRAIT_RESPEC_TOKENS.
async function chooseTrait(req, res, next) {
  try {
    const user = req.user;
    const tier = String(req.body.tier);
    const { trait } = req.body;
    const options = TRAIT_TIERS[tier];
    if (!options || !options.includes(trait)) return res.status(400).json({ error: "Specializare invalidă." });
    if (user.level < Number(tier)) {
      return res.status(409).json({ error: `Această specializare se deblochează la nivelul ${tier}.` });
    }

    const traits = parseTraits(user.traitsJson);
    if (traits[tier] === trait) return res.json({ user: publicUser(user), cost: 0 });

    const cost = traits[tier] ? TRAIT_RESPEC_TOKENS : 0;
    if (user.tokens < cost) {
      return res.status(409).json({ error: `Schimbarea specializării costă ${cost} tokeni. Disponibil: ${user.tokens}.` });
    }

    traits[tier] = trait;
    // Conditional on the balance still covering the cost (no overdraw on concurrent requests).
    const r = await prisma.user.updateMany({
      where: { id: user.id, tokens: { gte: cost } },
      data: { traitsJson: JSON.stringify(traits), tokens: { decrement: cost } },
    });
    if (r.count === 0) return res.status(409).json({ error: `Schimbarea specializării costă ${cost} tokeni.` });
    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    trackFeature("TRAIT");
    if (cost) trackEconomy("TRAIT_RESPEC", { tokens: -cost });
    res.json({ user: publicUser(updated), cost });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/resign
async function resign(req, res, next) {
  try {
    const user = req.user;
    if (!user.teamId) return res.status(409).json({ error: "Nu faci parte din nicio echipă." });

    const wasManager = user.role === "MANAGER";

    await prisma.$transaction([
      prisma.teamHistory.updateMany({
        where: { userId: user.id, teamId: user.teamId, leftAt: null },
        data: { leftAt: new Date(), reason: "RESIGNED" },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: { teamId: null, role: wasManager ? "PLAYER" : undefined },
      }),
    ]);

    res.json({
      success: true,
      message: wasManager
        ? "Ai demisionat din echipă. Rolul de manager a fost eliberat — ai redevenit jucător."
        : "Ai demisionat din echipă. Poți alege o altă echipă disponibilă.",
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/join   { teamId }   — for a player currently without a team
async function joinTeam(req, res, next) {
  try {
    const user = req.user;
    if (user.teamId) return res.status(409).json({ error: "Ești deja într-o echipă. Demisionează mai întâi." });

    const { teamId } = req.body;
    if (!teamId) return res.status(400).json({ error: "Echipa este obligatorie." });

    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team) return res.status(404).json({ error: "Echipa nu există." });

    const squadCount = await prisma.user.count({ where: { teamId } });
    if (squadCount >= 30) return res.status(409).json({ error: "Echipa selectată are deja lotul complet (30 de jucători)." });

    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { teamId } }),
      prisma.teamHistory.create({ data: { userId: user.id, teamId, reason: "JOINED" } }),
    ]);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    res.json({ user: publicUser(updated) });
  } catch (err) {
    next(err);
  }
}

// GET /api/players/:id/profile — public player page: trophy case, team
// history (a player can represent several teams within one season), and
// current-season stats.
// GET /api/players/me/card — my card + numbers already worn at my club.
async function getMyCard(req, res, next) {
  try {
    const [card, taken] = await Promise.all([
      playerCard.getCard(req.user.id),
      playerCard.takenNumbers(req.user.teamId, req.user.id),
    ]);
    res.json({ card, takenNumbers: taken });
  } catch (err) { next(err); }
}

// PATCH /api/players/me/card   { shirtNumber?: 1..99|null, shirtName?: string|null }
async function updateMyCard(req, res, next) {
  try {
    const card = await playerCard.updateCard(req.user, req.body || {});
    const taken = await playerCard.takenNumbers(req.user.teamId, req.user.id);
    res.json({ card, takenNumbers: taken });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, suggestions: err.suggestions });
    next(err);
  }
}

/**
 * Fields of a user that anyone may see on GET /players/:id/profile (the route
 * needs no login). An allow-list on purpose: a new column on User stays
 * private until it is added here — email, OAuth ids, verification / reset
 * codes, economy and energy state must never leave through this route.
 */
const PUBLIC_PROFILE_FIELDS = [
  "id", "firstName", "lastName", "avatarUrl", "role", "position", "nationality",
  "teamId", "level", "traitsJson", "shirtNumber", "shirtName",
  "attrSpeed", "attrTechnique", "attrPassing", "attrPhysical", "attrDefense", "attrAttack",
  "totalGoals", "totalAssists", "totalMatches", "mvpCount", "createdAt",
];
const PUBLIC_TEAM_FIELDS = ["id", "name", "city", "colorHex", "colorHex2", "logoUrl", "leagueId"];
const PUBLIC_LEAGUE_FIELDS = ["id", "name", "type", "season", "status", "flag", "seasonNumber"];

const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));

function toPublicProfile(user) {
  const out = pick(user, PUBLIC_PROFILE_FIELDS);
  if (user.team) {
    out.team = pick(user.team, PUBLIC_TEAM_FIELDS);
    if (user.team.league) out.team.league = pick(user.team.league, PUBLIC_LEAGUE_FIELDS);
  } else {
    out.team = null;
  }
  return out;
}

async function getPlayerProfile(req, res, next) {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: { team: { include: { league: true } } },
    });
    // Squad-filler bots have no public profile.
    if (!user || user.isBot) return res.status(404).json({ error: "Jucătorul nu există." });

    const TEAM_SUMMARY = { select: { id: true, name: true, colorHex: true, logoUrl: true } };

    const trophyLinks = await prisma.trophyPlayer.findMany({
      where: { userId: user.id },
      include: { trophy: { include: { team: TEAM_SUMMARY } } },
      orderBy: { trophy: { awardedAt: "desc" } },
    });
    const trophies = trophyLinks.map(tp => tp.trophy);

    const teamHistory = await prisma.teamHistory.findMany({
      where: { userId: user.id },
      include: { team: TEAM_SUMMARY },
      orderBy: { joinedAt: "desc" },
    });

    const transfers = await prisma.transfer.findMany({
      where: { playerId: user.id },
      include: { fromTeam: TEAM_SUMMARY, toTeam: TEAM_SUMMARY },
      orderBy: { createdAt: "desc" },
    });

    let seasonStats = { goals: 0, assists: 0 };
    // Whole current season, every competition and every club the player
    // turned out for — a mid-season transfer must not wipe the goals he
    // scored before it. Same scope as the card's apps/rating (playerCard).
    const currentSeason = await require("../services/seasonService").findCurrentSeason(prisma);
    if (currentSeason) {
      const seasonLeagues = await prisma.league.findMany({ where: { seasonId: currentSeason.id }, select: { id: true } });
      const leagueIds = seasonLeagues.map(l => l.id);
      const [goals, assists] = await Promise.all([
        prisma.matchEvent.count({ where: { type: "GOAL", scorerId: user.id, match: { leagueId: { in: leagueIds } } } }),
        prisma.matchEvent.count({ where: { type: "GOAL", assistId: user.id, match: { leagueId: { in: leagueIds } } } }),
      ]);
      seasonStats = { goals, assists };
    }

    const [achievements, card, seasonHistory, seasonPasses] = await Promise.all([
      syncAchievements(user), playerCard.getCard(user.id),
      require("../services/playerSeasonHistory").playerSeasonHistory(user.id),
      // Completed Season Passes — distinctions in the trophy cabinet.
      require("../services/seasonPassService").completedPasses(user.id),
    ]);

    res.json({ user: toPublicProfile(user), trophies, teamHistory, transfers, seasonStats, achievements, card, seasonHistory, seasonPasses });
  } catch (err) {
    next(err);
  }
}

// GET /api/players/me/transfer-offers — my pending transfer offers (feed)
async function listMyTransferOffers(req, res, next) {
  try {
    await transferService.expireStaleOffers();
    const offers = await prisma.transferOffer.findMany({
      where: { targetUserId: req.user.id, status: "PENDING" },
      include: {
        toTeam: { select: { id: true, name: true, colorHex: true } },
        fromTeam: { select: { id: true, name: true, colorHex: true } },
        fromManager: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ offers: offers.map(o => ({ ...o, expiresAt: transferService.offerExpiresAt(o) })) });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/transfer-offers/:id/accept
async function acceptTransferOffer(req, res, next) {
  try {
    const updated = await transferService.acceptOffer(req.user.id, req.params.id);
    res.json({ user: publicUser(updated) });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/transfer-offers/:id/decline
async function declineTransferOffer(req, res, next) {
  try {
    await transferService.declineOffer(req.user.id, req.params.id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

// GET /api/players/me/shop — full shop catalog + the player's wallet + daily-gift state.
async function getShop(req, res) {
  const u = req.user;
  res.json({
    energyPacks: ENERGY_PACKS,
    currencyPacks: CURRENCY_PACKS,
    tokenEnergyPacks: TOKEN_ENERGY_PACKS,
    bundle: SHOP_BUNDLE,
    starterPack: STARTER_PACK,
    starterPackClaimed: !!u.starterPackClaimedAt,
    dailyGift: dailyGiftState(u, await getGameSettings()),
    energy: u.energy,
    energyMax: ENERGY_MAX,
    cash: u.cash,
    tokens: u.tokens,
  });
}

// Resolves a shop catalog entry for one of the four real-money kinds into
// the resources it grants + its EUR price. Shared by checkout-session
// creation (below) so the Stripe line item and the snapshotted grant always
// agree with the catalog. Throws { status } errors the controller maps to
// an HTTP response.
function resolveRealMoneyPack(kind, packId, user) {
  if (kind === "energy") {
    const pack = ENERGY_PACKS.find((p) => p.id === packId);
    if (!pack) throw Object.assign(new Error("Pachet de energie invalid."), { status: 400 });
    const energy = withBonus(pack.energy, pack.bonus);
    return { grant: { cash: 0, energy, tokens: 0 }, priceEur: pack.priceEur, label: `Flash Cup — ${energy} energie` };
  }
  if (kind === "currency") {
    const pack = CURRENCY_PACKS.find((p) => p.id === packId);
    if (!pack) throw Object.assign(new Error("Pachet de cash invalid."), { status: 400 });
    const cash = withBonus(pack.cash, pack.bonus);
    return { grant: { cash, energy: 0, tokens: 0 }, priceEur: pack.priceEur, label: `Flash Cup — ${cash} cash` };
  }
  if (kind === "bundle") {
    return { grant: { cash: SHOP_BUNDLE.cash, energy: SHOP_BUNDLE.energy, tokens: 0 }, priceEur: SHOP_BUNDLE.priceEur, label: "Flash Cup — Pachet Super Value" };
  }
  if (kind === "starter") {
    if (user.starterPackClaimedAt) {
      throw Object.assign(new Error("Pachetul de început a fost deja revendicat."), { status: 409 });
    }
    return { grant: { cash: STARTER_PACK.cash, energy: STARTER_PACK.energy, tokens: STARTER_PACK.tokens }, priceEur: STARTER_PACK.priceEur, label: "Flash Cup — Starter Pack" };
  }
  throw Object.assign(new Error("Tip de achiziție invalid."), { status: 400 });
}

function randomSuffix(len = 8) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  let out = "";
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

// POST /api/players/me/shop/checkout   { kind: "energy"|"currency"|"bundle"|"starter", packId }
// Creates a Stripe Checkout Session for a real-money shop item and a
// matching PENDING ShopOrder. Grants NOTHING itself — fulfillment happens
// only in the Stripe webhook handler once payment is confirmed. Returns the
// hosted Checkout URL for the client to redirect the browser to.
async function createShopCheckout(req, res, next) {
  // Real-money purchases are switched off until payments are ready for
  // production. Set REAL_MONEY_SHOP_ENABLED=true to turn them back on.
  if (process.env.REAL_MONEY_SHOP_ENABLED !== "true") {
    return res.status(403).json({ error: "Plățile cu bani reali nu sunt disponibile momentan." });
  }
  try {
    const { kind, packId } = req.body;
    const user = req.user;

    let resolved;
    try {
      resolved = resolveRealMoneyPack(kind, packId, user);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    const { grant, priceEur, label } = resolved;
    const amountTotal = Math.round(priceEur * 100); // EUR -> cents

    const stripe = getStripeClient();
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: user.email,
      client_reference_id: user.id,
      // payment_method_types intentionally omitted — lets Stripe show the
      // best payment methods for the buyer (dynamic payment methods).
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: amountTotal,
          product_data: { name: label, description: "Flash Cup — resurse de joc" },
        },
      }],
      metadata: { userId: user.id, kind, packId: packId || kind },
      success_url: `${APP_URL}/?shop=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/?shop=cancel`,
      integration_identifier: `flashcup_shop_${randomSuffix()}`,
    });

    await prisma.shopOrder.create({
      data: {
        userId: user.id,
        kind,
        packId: packId || kind,
        currency: "eur",
        amountTotal,
        grantCash: grant.cash,
        grantEnergy: grant.energy,
        grantTokens: grant.tokens,
        stripeCheckoutSessionId: session.id,
      },
    });

    res.json({ url: session.url, sessionId: session.id });
  } catch (err) {
    next(err);
  }
}

// GET /api/players/me/shop/orders/:sessionId
// Lets the client poll a Checkout Session's fulfillment status after the
// player returns from Stripe (success_url) — fulfillment itself always
// happens in the webhook handler, never here.
async function getShopOrderStatus(req, res, next) {
  try {
    const order = await prisma.shopOrder.findUnique({ where: { stripeCheckoutSessionId: req.params.sessionId } });
    if (!order || order.userId !== req.user.id) {
      return res.status(404).json({ error: "Comanda nu a fost găsită." });
    }
    res.json({
      status: order.status,
      kind: order.kind,
      packId: order.packId,
      grant: { cash: order.grantCash, energy: order.grantEnergy, tokens: order.grantTokens },
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/shop/token-energy   { packId }
// Really spends the player's tokens for energy.
async function buyTokenEnergy(req, res, next) {
  try {
    const { packId } = req.body;
    const pack = TOKEN_ENERGY_PACKS.find((p) => p.id === packId);
    if (!pack) return res.status(400).json({ error: "Pachet de reîncărcare invalid." });

    const user = req.user;
    if (user.tokens < pack.tokens) {
      return res.status(409).json({ error: "Tokeni insuficienți pentru acest pachet." });
    }

    const energyGained = withBonus(pack.energy, pack.bonus);
    const r = await prisma.user.updateMany({
      where: { id: user.id, tokens: { gte: pack.tokens } },
      data: { energy: { increment: energyGained }, tokens: { decrement: pack.tokens } },
    });
    if (r.count === 0) return res.status(409).json({ error: "Tokeni insuficienți pentru acest pachet." });
    const updated = await prisma.user.findUnique({ where: { id: user.id } });

    trackFeature("TOKEN_ENERGY");
    trackEconomy("TOKEN_ENERGY", { tokens: -pack.tokens });
    res.json({
      user: publicUser(updated),
      progression: levelFromTotalXp(updated.xp),
      purchase: { packId: pack.id, energyGained, tokensSpent: pack.tokens },
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/players/me/shop/daily-gift — manual daily-gift claim (24h cooldown).
async function claimDailyGift(req, res, next) {
  try {
    const user = req.user;
    const state = dailyGiftState(user, await getGameSettings());
    if (!state.ready) {
      return res.status(409).json({ error: "Cadoul zilnic nu este încă disponibil.", availableAt: state.availableAt });
    }

    // Compare-and-set on lastDailyGiftAt: of two concurrent claims only the
    // first matches, so the gift can't be collected twice.
    const r = await prisma.user.updateMany({
      where: { id: user.id, lastDailyGiftAt: user.lastDailyGiftAt },
      data: {
        cash: { increment: state.cash },
        tokens: { increment: state.tokens },
        lastDailyGiftAt: new Date(),
        giftStreak: state.nextStreak,
      },
    });
    if (r.count === 0) return res.status(409).json({ error: "Cadoul zilnic a fost deja revendicat." });
    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    trackFeature("DAILY_GIFT");
    trackEconomy("DAILY_GIFT", { cash: state.cash, tokens: state.tokens });
    await bumpMissions(user.id, "GIFT");

    res.json({
      user: publicUser(updated),
      progression: levelFromTotalXp(updated.xp),
      claim: { cash: state.cash, tokens: state.tokens, streak: state.nextStreak, bonusPct: state.bonusPct },
    });
  } catch (err) {
    next(err);
  }
}

// GET /api/players/economy — the admin-editable, level-scaled economy numbers
// the client needs to preview rewards (e.g. the daily gift in the header).
async function getEconomy(req, res, next) {
  try {
    const s = await getGameSettings();
    res.json({
      dailyGiftBaseCash: s.dailyGiftBaseCash,
      dailyGiftCashPerLevel: s.dailyGiftCashPerLevel,
      betStakeBase: s.betStakeBase,
      betStakePerLevel: s.betStakePerLevel,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getEconomy,
  getMe, updateProfile, changePassword, train, chooseTrait, resign, joinTeam, getPlayerProfile,
  listMyTransferOffers, acceptTransferOffer, declineTransferOffer, getMyCard, updateMyCard,
  getShop, createShopCheckout, getShopOrderStatus, buyTokenEnergy, claimDailyGift,
  markTutorialSeen, dismissManagerNotice, markPageTipSeen,
};

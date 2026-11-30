/**
 * Match simulator.
 *
 * A side is a list of players — { id, level, position, energy, attrs } —
 * plus (optionally) the tactics from its saved Lineup. What decides a match:
 *
 *   level       the base: summed squad level (+5% at home, + crowd influence)
 *               sets how the expected goals split between the two sides
 *   attributes  attack / technique / speed / passing build a side's attacking
 *               rating, defense / physical its defensive one; attack-vs-defense
 *               scales expected goals, and the same numbers decide WHO scores
 *               and assists. Speed additionally powers a counter-attacking side
 *   fitness     a player short on energy at kickoff plays below himself
 *   tactics     each setup's own attack/defense trade-off (tactics.js), plus
 *               how the two setups match up against each other
 *   cards       a sending-off weakens the side for the rest of the match
 *
 * Final scores are still drawn with randomness (poissonish) around the
 * expected values, so results aren't purely mechanical.
 */
const { tacticModifiers, matchupAttackMod } = require("./tactics");

const HOME_ADVANTAGE = 1.05; // +5%, per spec
const INFLUENCE_WEIGHT = 0.05; // how many "strength points" one influence point is worth

const DEFAULT_ATTR = 30; // schema default for every attr* column
const FULL_FITNESS_ENERGY = 60; // at or above this a player is at 100%
const MIN_FITNESS = 0.8; // …and at 0 energy he's at 80%
const ATTR_EDGE_WEIGHT = 0.6; // how hard attack-vs-defense ratings pull expected goals
const COUNTER_SPEED_WEIGHT = 0.25; // extra pull from the speed gap for a CONTRAATAC side
const RED_CARD_SWING = 0.3; // a full match a man down: -30% own / +30% opponent expected goals
const PENALTY_GOAL_SHARE = 0.1; // fraction of goals that come from the spot

// Team roles (Lineup.captainId / penaltyTakerId / cornerTakerId)
const CAPTAIN_BONUS = 1.03; // a named captain on the pitch: +3% team strength
const CORNER_TAKER_SHARE = 0.7; // share of the side's corners the designated taker delivers

// Traits (utils/traits.js) — what each on-pitch specialisation is worth
const TRAIT_SKILL = 1.25; // POACHER finishing / PLAYMAKER creativity / ROCK defending
const SPEEDSTER_PACE = 1.3;
const ENGINE_ENERGY_BONUS = 30; // an ENGINE player tires as if he had this much more energy
const FAIR_PLAY_CARD_FACTOR = 0.4;
const TEAM_TRAIT_STEP = 0.03; // per TALISMAN (own goals) / WALL (goals conceded), max two counted

const GROUP_OF = {
  GK: "GK",
  DC: "DEF", LB: "DEF", RB: "DEF",
  DMC: "MID", MC: "MID", ML: "MID", MR: "MID", AMC: "MID", AML: "MID", AMR: "MID",
  ST: "FWD", LW: "FWD", RW: "FWD",
};
// How much each line counts toward the team's attacking / defensive rating.
const ATTACK_ROLE = { FWD: 3, MID: 2, DEF: 1, GK: 0 };
const DEFENSE_ROLE = { GK: 3, DEF: 3, MID: 1.5, FWD: 0.5 };

// Attackers/wingers are more likely to score; midfielders more likely to assist.
const SCORER_WEIGHTS = { ST: 6, LW: 4, RW: 4, AMC: 3, AML: 2, AMR: 2, MC: 1, ML: 1, MR: 1, GK: 0.05 };
const ASSIST_WEIGHTS = { AMC: 4, MC: 3, ML: 3, MR: 3, AML: 2, AMR: 2, ST: 1, LW: 2, RW: 2, DMC: 1, GK: 0.3 };
// Cards mostly go to the players actually doing the tackling.
const CARD_WEIGHTS = { DC: 5, DMC: 4, LB: 3, RB: 3, MC: 2, ML: 2, MR: 2, AMC: 1, GK: 0.3 };

const YELLOWS_PER_SIDE = 1.4;
const CARD_PRESSING = { SCAZUT: 0.8, MEDIU: 1, RIDICAT: 1.3 };
const CARD_MARKING = { ZONAL: 1, OM_LA_OM: 1.15 };
const SECOND_YELLOW_CHANCE = 0.35; // a booked player who fouls again usually gets away with a warning
const STRAIGHT_RED_CHANCE = 0.02;

function averageLevel(players) {
  if (!players.length) return 1;
  const sum = players.reduce((acc, p) => acc + p.level, 0);
  return Math.round(sum / players.length);
}

function totalLevel(players) {
  return players.reduce((acc, p) => acc + p.level, 0);
}

/* ---------------- player-level ratings ---------------- */

const attr = (p, key) => p.attrs?.[key] ?? DEFAULT_ATTR;
const has = (p, trait) => Array.isArray(p.traits) && p.traits.includes(trait);
const boost = (p, trait, factor) => (has(p, trait) ? factor : 1);

/** 0.8..1 — how much of himself a player brings, from his energy at kickoff. */
function fitness(p) {
  const energy = (p.energy ?? 100) + (has(p, "ENGINE") ? ENGINE_ENERGY_BONUS : 0);
  return MIN_FITNESS + (1 - MIN_FITNESS) * Math.max(0, Math.min(1, energy / FULL_FITNESS_ENERGY));
}

const attackScore = (p) =>
  (0.45 * attr(p, "attack") + 0.25 * attr(p, "technique") + 0.15 * attr(p, "speed") + 0.15 * attr(p, "passing")) * fitness(p);
const defenseScore = (p) => (0.6 * attr(p, "defense") + 0.4 * attr(p, "physical")) * fitness(p) * boost(p, "ROCK", TRAIT_SKILL);
const finishing = (p) => (0.7 * attr(p, "attack") + 0.3 * attr(p, "technique")) * fitness(p) * boost(p, "POACHER", TRAIT_SKILL);
const creativity = (p) => (0.7 * attr(p, "passing") + 0.3 * attr(p, "technique")) * fitness(p) * boost(p, "PLAYMAKER", TRAIT_SKILL);
const pace = (p) => attr(p, "speed") * fitness(p) * boost(p, "SPEEDSTER", SPEEDSTER_PACE);
const discipline = (p) => boost(p, "FAIR_PLAY", FAIR_PLAY_CARD_FACTOR); // lower = booked less often

function mean(players, fn) {
  if (!players.length) return DEFAULT_ATTR;
  return players.reduce((acc, p) => acc + fn(p), 0) / players.length;
}

/** Mean of `scoreFn` over the squad, each player weighted by his line's `roles` weight. */
function lineRating(squad, scoreFn, roles) {
  let sum = 0, weight = 0;
  for (const p of squad) {
    const w = roles[GROUP_OF[p.position] || "MID"];
    sum += scoreFn(p) * w;
    weight += w;
  }
  return weight > 0 ? sum / weight : DEFAULT_ATTR;
}

/** Normalised gap between two ratings, -1..1 (0 when they're level). */
function edge(a, b) {
  return a + b > 0 ? (a - b) / (a + b) : 0;
}

/* ---------------- expected goals ---------------- */

/**
 * The pre-match picture: each side's expected goals, before anything that
 * happens during play (cards). Shared by the simulator and by the prediction
 * odds (oddsService), so the odds a player is quoted come from the very
 * formula that will decide the match.
 *
 * opts: { homeInfluence, awayInfluence, homeTactics, awayTactics, homeRoles,
 * awayRoles } — tactics are { style, marking, pressing } or null (no complete
 * saved lineup → neutral); roles are { captainId, penaltyTakerId,
 * cornerTakerId } or null.
 */
function expectedGoals(homeSquad, awaySquad, {
  homeInfluence = 0, awayInfluence = 0, homeTactics = null, awayTactics = null,
  homeRoles = null, awayRoles = null,
} = {}) {
  const strengthOf = (squad, roles) => squad.reduce((acc, p) => acc + p.level * fitness(p), 0)
    * (roles?.captainId && squad.some(p => p.id === roles.captainId) ? CAPTAIN_BONUS : 1);
  const homeStrength = strengthOf(homeSquad, homeRoles) * HOME_ADVANTAGE + homeInfluence * INFLUENCE_WEIGHT;
  const awayStrength = strengthOf(awaySquad, awayRoles) + awayInfluence * INFLUENCE_WEIGHT;
  const diff = (homeStrength - awayStrength) / (homeStrength + awayStrength || 1); // -1..1

  const homeMods = homeTactics ? tacticModifiers(homeTactics) : { attackMod: 1, defenseMod: 1 };
  const awayMods = awayTactics ? tacticModifiers(awayTactics) : { attackMod: 1, defenseMod: 1 };

  // Attack-vs-defense from trained attributes. Two untrained squads (all 30s)
  // sit at exactly 1 — attributes only matter once somebody has trained.
  const attrMod = (attackers, defenders) => 1 + ATTR_EDGE_WEIGHT * edge(
    lineRating(attackers, attackScore, ATTACK_ROLE),
    lineRating(defenders, defenseScore, DEFENSE_ROLE)
  );
  // A counter-attacking side lives off being quicker than the opponent.
  const counterMod = (tactics, own, opp) => (tactics?.style === "CONTRAATAC"
    ? 1 + COUNTER_SPEED_WEIGHT * edge(mean(own, pace), mean(opp, pace))
    : 1);

  // Team-wide traits: a TALISMAN lifts his side's goals, a WALL cuts the opponent's.
  const carriers = (squad, trait) => Math.min(2, squad.filter(p => has(p, trait)).length);
  const auraMod = (own, opp) =>
    (1 + TEAM_TRAIT_STEP * carriers(own, "TALISMAN")) * (1 - TEAM_TRAIT_STEP * carriers(opp, "WALL"));

  const home = Math.max(0.1, 1.3 + diff * 2.2)
    * homeMods.attackMod * awayMods.defenseMod
    * matchupAttackMod(homeTactics, awayTactics)
    * attrMod(homeSquad, awaySquad)
    * auraMod(homeSquad, awaySquad)
    * counterMod(homeTactics, homeSquad, awaySquad);
  const away = Math.max(0.1, 1.1 - diff * 2.2)
    * awayMods.attackMod * homeMods.defenseMod
    * matchupAttackMod(awayTactics, homeTactics)
    * attrMod(awaySquad, homeSquad)
    * auraMod(awaySquad, homeSquad)
    * counterMod(awayTactics, awaySquad, homeSquad);

  return { homeExpected: home, awayExpected: away, diff };
}

function poissonish(expected) {
  // Cheap approximation without external deps: random draws around the
  // expected value, floored at 0.
  const noise = (Math.random() - 0.5) * 2; // -1..1
  const value = expected + noise * Math.max(1, expected * 0.6);
  return Math.max(0, Math.round(value));
}

/** Exact distribution of poissonish(expected): P(goals = k) for k = 0..maxGoals. */
function goalDistribution(expected, maxGoals = 14) {
  const spread = Math.max(1, expected * 0.6);
  const lo = expected - spread, hi = expected + spread;
  const overlap = (a, b) => Math.max(0, Math.min(b, hi) - Math.max(a, lo)) / (hi - lo);
  const pmf = [overlap(-Infinity, 0.5)];
  for (let k = 1; k <= maxGoals; k++) pmf.push(overlap(k - 0.5, k + 0.5));
  return pmf;
}

/** P(home win) / P(draw) / P(away win) over 90 minutes, for a pair of expected goals. */
function outcomeProbabilities(homeExpected, awayExpected) {
  const home = goalDistribution(homeExpected);
  const away = goalDistribution(awayExpected);
  let win = 0, draw = 0, loss = 0;
  for (let h = 0; h < home.length; h++) {
    for (let a = 0; a < away.length; a++) {
      const p = home[h] * away[a];
      if (h > a) win += p; else if (h === a) draw += p; else loss += p;
    }
  }
  const total = win + draw + loss || 1;
  return { home: win / total, draw: draw / total, away: loss / total };
}

/** True Poisson draw (Knuth) — used for small event counts like cards. */
function poisson(lambda) {
  const limit = Math.exp(-lambda);
  let k = 0, p = 1;
  do { k++; p *= Math.random(); } while (p > limit);
  return k - 1;
}

/* ---------------- events ---------------- */

/** Picks one player, weighted by position (`positionWeights`) × how he rates on `skill` vs the group. */
function pickWeightedPlayer(players, positionWeights, skill = null) {
  if (!players.length) return null;
  const avg = skill ? mean(players, skill) || 1 : 1;
  const weights = players.map(p => {
    const byPosition = positionWeights[p.position] ?? 1;
    const bySkill = skill ? Math.max(0.3, Math.min(3, skill(p) / avg)) : 1;
    return byPosition * bySkill;
  });
  let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < players.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return players[i];
  }
  return players[players.length - 1];
}

// Picks a minute not already used by another event, so the Match Day
// timeline never has two things landing on the exact same tick. Falls back
// to a random minute (rare collision) once the 90-minute clock is dense.
function pickUniqueMinute(usedMinutes, from = 1, to = 90) {
  const draw = () => from + Math.floor(Math.random() * (to - from + 1));
  for (let attempt = 0; attempt < 12; attempt++) {
    const minute = draw();
    if (!usedMinutes.has(minute)) {
      usedMinutes.add(minute);
      return minute;
    }
  }
  const minute = draw();
  usedMinutes.add(minute);
  return minute;
}

/**
 * Bookings for one side. A second yellow for the same player turns into a
 * RED_CARD (detail SECOND_YELLOW); a straight red is rare. At most one
 * sending-off per side. Returns { events, sentOff: { playerId, minute } | null }.
 */
function buildCards(squad, teamId, tactics, pressure, usedMinutes) {
  const events = [];
  let sentOff = null;
  if (!squad.length) return { events, sentOff };

  const rate = YELLOWS_PER_SIDE
    * (CARD_PRESSING[tactics?.pressing] ?? 1)
    * (CARD_MARKING[tactics?.marking] ?? 1)
    * (1 + Math.max(0, pressure) * 0.5); // the side being outplayed fouls more
  const minutes = Array.from({ length: Math.min(6, poisson(rate)) }, () => pickUniqueMinute(usedMinutes))
    .sort((a, b) => a - b);

  const booked = new Set();
  for (const minute of minutes) {
    const available = squad.filter(p => !sentOff || p.id !== sentOff.playerId);
    const player = pickWeightedPlayer(available, CARD_WEIGHTS, discipline);
    if (!player) break;
    if (booked.has(player.id)) {
      if (sentOff || Math.random() > SECOND_YELLOW_CHANCE) continue; // one dismissal per side is plenty
      sentOff = { playerId: player.id, minute };
      events.push({ minute, type: "RED_CARD", detail: "SECOND_YELLOW", teamId, scorerId: player.id, assistId: null });
    } else {
      booked.add(player.id);
      events.push({ minute, type: "CARD", detail: null, teamId, scorerId: player.id, assistId: null });
    }
  }

  if (!sentOff && Math.random() < STRAIGHT_RED_CHANCE) {
    const minute = pickUniqueMinute(usedMinutes, 15, 88);
    const player = pickWeightedPlayer(squad, CARD_WEIGHTS, discipline);
    sentOff = { playerId: player.id, minute };
    events.push({ minute, type: "RED_CARD", detail: "STRAIGHT", teamId, scorerId: player.id, assistId: null });
  }

  return { events, sentOff };
}

/** The players a side still has on the pitch at `minute`. */
function onPitch(squad, sentOff, minute) {
  return sentOff && minute > sentOff.minute ? squad.filter(p => p.id !== sentOff.playerId) : squad;
}

function buildGoalEvents(count, squad, teamId, sentOff, usedMinutes, roles = null) {
  const events = [];
  for (let i = 0; i < count; i++) {
    const minute = pickUniqueMinute(usedMinutes);
    const players = onPitch(squad, sentOff, minute);
    if (!players.length) {
      // Nobody to credit (an empty roster) — the goal still has to exist as
      // an event, or the replay's running score would never reach the result.
      events.push({ minute, type: "GOAL", detail: null, teamId, scorerId: null, assistId: null });
      continue;
    }

    if (Math.random() < PENALTY_GOAL_SHARE) {
      // From the spot — the designated taker if he's on the pitch, otherwise
      // the side's best finisher. No assist.
      const taker = players.find(p => p.id === roles?.penaltyTakerId)
        || players.reduce((best, p) => (finishing(p) > finishing(best) ? p : best), players[0]);
      events.push({ minute, type: "GOAL", detail: "PENALTY", teamId, scorerId: taker.id, assistId: null });
      continue;
    }

    const scorer = pickWeightedPlayer(players, SCORER_WEIGHTS, finishing);
    const others = players.filter(p => p.id !== scorer.id);
    const assist = others.length && Math.random() < 0.7 ? pickWeightedPlayer(others, ASSIST_WEIGHTS, creativity) : null;
    events.push({ minute, type: "GOAL", detail: null, teamId, scorerId: scorer.id, assistId: assist ? assist.id : null });
  }
  return events;
}

// Flavor events (SHOT, CHANCE, CORNER, PENALTY_MISS) — same shape as a goal
// event; `scorerId` here just means "the player involved" (who took the
// shot / won the corner / stepped up for the penalty). When `assist` is
// given, there's a chance of a second player too — for CHANCE that's who set
// it up, for PENALTY_MISS that's who won the penalty. These exist so the
// Match Day Live timeline (and its commentary, see
// frontend/src/lib/matchCommentary.js) has a natural rhythm between goals.
// `designated` ({ id, share }) hands that share of these events to one named
// player while he's on the pitch — the corner taker, the penalty taker.
function buildFlavorEvents(count, squad, teamId, type, sentOff, usedMinutes, main, assist = null, designated = null) {
  const events = [];
  for (let i = 0; i < count; i++) {
    const minute = pickUniqueMinute(usedMinutes);
    const players = onPitch(squad, sentOff, minute);
    const named = designated?.id && Math.random() < designated.share ? players.find(p => p.id === designated.id) : null;
    const player = named || pickWeightedPlayer(players, main.weights, main.skill);
    if (!player) continue;
    let assistId = null;
    if (assist) {
      const others = players.filter(p => p.id !== player.id);
      if (others.length && Math.random() < 0.6) assistId = pickWeightedPlayer(others, assist.weights, assist.skill).id;
    }
    events.push({ minute, type, detail: null, teamId, scorerId: player.id, assistId });
  }
  return events;
}

/**
 * homeSquad/awaySquad: arrays of { id, level, position, energy, attrs }
 * homeTeamId/awayTeamId: ids to stamp onto generated events
 * opts: see expectedGoals() — crowd influence accumulated via choreographies
 *   before kickoff (matches.controller.js addChoreography) and each side's
 *   tactics from its saved Lineup.
 */
function simulateMatch(homeSquad, awaySquad, homeTeamId, awayTeamId, opts = {}) {
  const { homeTactics = null, awayTactics = null, homeRoles = null, awayRoles = null } = opts;
  const homeAvg = averageLevel(homeSquad);
  const awayAvg = averageLevel(awaySquad);
  const homeTotal = totalLevel(homeSquad);
  const awayTotal = totalLevel(awaySquad);

  const { homeExpected: homePre, awayExpected: awayPre, diff } = expectedGoals(homeSquad, awaySquad, opts);

  // Cards come first: a sending-off changes the rest of the match, so it
  // has to be known before the goals are drawn.
  const usedMinutes = new Set();
  const homeCards = buildCards(homeSquad, homeTeamId, homeTactics, -diff, usedMinutes);
  const awayCards = buildCards(awaySquad, awayTeamId, awayTactics, diff, usedMinutes);

  // A man down from minute m → the swing applies to the share of the match left.
  const remaining = (sentOff) => (sentOff ? (90 - sentOff.minute) / 90 : 0);
  const homeDown = remaining(homeCards.sentOff);
  const awayDown = remaining(awayCards.sentOff);
  const homeBaseExpected = homePre * (1 - RED_CARD_SWING * homeDown) * (1 + RED_CARD_SWING * awayDown);
  const awayBaseExpected = awayPre * (1 - RED_CARD_SWING * awayDown) * (1 + RED_CARD_SWING * homeDown);

  const homeGoals = poissonish(homeBaseExpected);
  const awayGoals = poissonish(awayBaseExpected);

  const goalEvents = [
    ...buildGoalEvents(homeGoals, homeSquad, homeTeamId, homeCards.sentOff, usedMinutes, homeRoles),
    ...buildGoalEvents(awayGoals, awaySquad, awayTeamId, awayCards.sentOff, usedMinutes, awayRoles),
  ];

  // Flavor events scale with each side's attacking tempo (the same
  // "expected goals" figure used above), so a one-sided game reads as
  // one-sided in the timeline too, not just on the scoreboard.
  const shooter = { weights: SCORER_WEIGHTS, skill: finishing };
  const creator = { weights: ASSIST_WEIGHTS, skill: creativity };
  const flavorFor = (squad, teamId, expected, sentOff, roles) => [
    ...buildFlavorEvents(Math.round(2 + expected * 2.5), squad, teamId, "SHOT", sentOff, usedMinutes, shooter),
    ...buildFlavorEvents(1 + Math.floor(Math.random() * 2), squad, teamId, "CHANCE", sentOff, usedMinutes, shooter, creator),
    ...buildFlavorEvents(Math.round(1 + expected), squad, teamId, "CORNER", sentOff, usedMinutes, creator, null,
      { id: roles?.cornerTakerId, share: CORNER_TAKER_SHARE }),
    // Rare, dramatic beat — a penalty won and then missed/saved. (Penalties
    // that go in are GOAL events with detail PENALTY, see buildGoalEvents.)
    ...buildFlavorEvents(Math.random() < 0.06 ? 1 : 0, squad, teamId, "PENALTY_MISS", sentOff, usedMinutes, shooter, creator,
      { id: roles?.penaltyTakerId, share: 1 }),
  ];
  const flavorEvents = [
    ...flavorFor(homeSquad, homeTeamId, homeBaseExpected, homeCards.sentOff, homeRoles),
    ...flavorFor(awaySquad, awayTeamId, awayBaseExpected, awayCards.sentOff, awayRoles),
  ];

  const events = [...goalEvents, ...homeCards.events, ...awayCards.events, ...flavorEvents]
    .sort((a, b) => a.minute - b.minute);

  return { homeGoals, awayGoals, homeAvg, awayAvg, homeTotal, awayTotal, events };
}

/**
 * Plays out a penalty shootout kick by kick: five alternating kicks each
 * (stopping as soon as one side can no longer be caught), then sudden death.
 * `homeEdge` (0..1, 0.5 = even) nudges each side's conversion rate so the
 * stronger squad wins slightly more often, same spirit as regulation time.
 * Takers rotate through the squad, best finishers first — after each
 * side's designated penalty taker (`first.HOME` / `first.AWAY` user ids).
 *
 * Returns { homeScore, awayScore, homeWins, kicks: [{ side, playerId, scored }] }.
 */
function simulateShootout(homeSquad, awaySquad, homeEdge = 0.5, first = {}) {
  const rank = (p) => (SCORER_WEIGHTS[p.position] ?? 1) * finishing(p);
  const order = (squad, firstId) => [...squad].sort(
    (a, b) => (b.id === firstId) - (a.id === firstId) || rank(b) - rank(a)
  );
  const takers = { HOME: order(homeSquad, first.HOME), AWAY: order(awaySquad, first.AWAY) };
  const lean = Math.max(0.3, Math.min(0.7, homeEdge)) - 0.5; // -0.2..0.2
  const chance = { HOME: 0.75 + lean * 0.3, AWAY: 0.75 - lean * 0.3 };
  const score = { HOME: 0, AWAY: 0 };
  const taken = { HOME: 0, AWAY: 0 };
  const kicks = [];

  const kick = (side, forced = null) => {
    const squad = takers[side];
    const player = squad.length ? squad[taken[side] % squad.length] : null;
    const scored = forced ?? Math.random() < chance[side];
    taken[side]++;
    if (scored) score[side]++;
    kicks.push({ side, playerId: player ? player.id : null, scored });
  };
  const decided = () =>
    score.HOME > score.AWAY + (5 - taken.AWAY) || score.AWAY > score.HOME + (5 - taken.HOME);

  // Best of five — stop once the trailing side can't catch up any more.
  for (let round = 0; round < 5; round++) {
    kick("HOME");
    if (decided()) break;
    kick("AWAY");
    if (decided()) break;
  }
  // Sudden death — capped so a freak run can't loop forever; if it is still
  // level at the cap, one last pair is settled by the edge.
  let rounds = 0;
  while (score.HOME === score.AWAY && rounds < 15) {
    kick("HOME");
    kick("AWAY");
    rounds++;
  }
  if (score.HOME === score.AWAY) {
    const winner = Math.random() < 0.5 + lean ? "HOME" : "AWAY";
    kick("HOME", winner === "HOME");
    kick("AWAY", winner === "AWAY");
  }

  return { homeScore: score.HOME, awayScore: score.AWAY, homeWins: score.HOME > score.AWAY, kicks };
}

/**
 * A "crowd goal" earned by chanting fans during a live match broadcast
 * (services/liveMatchService.js). Scorer/assister are drawn with the same
 * position + skill weighting as regular goals; players in `excludeIds`
 * (already sent off) can't be involved.
 */
function buildCrowdGoal(squad, teamId, minute, excludeIds = []) {
  const available = squad.filter(p => !excludeIds.includes(p.id));
  const scorer = pickWeightedPlayer(available, SCORER_WEIGHTS, finishing);
  const assist = Math.random() < 0.6
    ? pickWeightedPlayer(available.filter(p => p.id !== scorer?.id), ASSIST_WEIGHTS, creativity)
    : null;
  return { minute, type: "GOAL", detail: "CROWD", teamId, scorerId: scorer?.id || null, assistId: assist?.id || null };
}

module.exports = {
  simulateMatch, simulateShootout, expectedGoals, outcomeProbabilities,
  averageLevel, totalLevel, fitness, buildCrowdGoal,
};

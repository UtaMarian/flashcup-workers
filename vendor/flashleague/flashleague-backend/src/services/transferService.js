const prisma = require("../config/db");

const SQUAD_LIMIT = 30;
// A pending offer with no answer expires after 72h. Expiry is applied lazily
// (on every transfer read/write) — no worker job needed.
const OFFER_TTL_MS = 72 * 60 * 60 * 1000;

function fail(message, status = 409) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const offerCutoff = () => new Date(Date.now() - OFFER_TTL_MS);
const offerExpiresAt = (offer) => new Date(new Date(offer.createdAt).getTime() + OFFER_TTL_MS);

/** Marks every PENDING offer older than 72h as EXPIRED. Cheap (indexed). */
function expireStaleOffers() {
  return prisma.transferOffer.updateMany({
    where: { status: "PENDING", createdAt: { lt: offerCutoff() } },
    data: { status: "EXPIRED", resolvedAt: new Date() },
  });
}

/**
 * Estimated market value — a reference point for asking prices, driven by
 * level (dominant, super-linear) plus career output. Rounded to 500.
 */
function marketValue(p) {
  const lvl = Math.max(1, p.level || 1);
  const raw = 2000 + 400 * lvl ** 1.5 + 300 * (p.totalGoals || 0) + 200 * (p.totalAssists || 0) + 25 * (p.totalMatches || 0);
  return Math.round(raw / 500) * 500;
}

/** BARGAIN (<= 85% of value) | FAIR | PRICEY (> 115%). */
function priceVerdict(price, value) {
  if (!value) return "FAIR";
  const r = price / value;
  return r <= 0.85 ? "BARGAIN" : r <= 1.15 ? "FAIR" : "PRICEY";
}

/**
 * The target player accepts a pending TransferOffer.
 *   FREE_AGENT — player has no club; just joins `toTeam` (fee 0).
 *   PURCHASE   — player is at `fromTeam` which listed them; on accept the
 *                `fee` moves from the buyer's club budget to the seller's,
 *                the listing is marked SOLD and the player is reassigned.
 * Every state change is conditional inside one transaction (offer still
 * PENDING, listing still LISTED, buyer budget still >= fee, player still at
 * the expected club), so concurrent accepts can't double-spend a budget or
 * move a player twice. A single `Transfer` row records the completed move.
 * Returns the fresh user row.
 */
async function acceptOffer(userId, offerId) {
  const offer = await prisma.transferOffer.findUnique({ where: { id: offerId }, include: { listing: true } });
  if (!offer) throw fail("Oferta nu există.", 404);
  if (offer.targetUserId !== userId) throw fail("Această ofertă nu îți este adresată.", 403);
  if (offer.status !== "PENDING") throw fail("Oferta nu mai este activă.");
  if (offerExpiresAt(offer) <= new Date()) {
    await expireStaleOffers();
    throw fail("Oferta a expirat (72h fără răspuns).");
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  const playerName = `${user.firstName} ${user.lastName}`;
  const toSquadCount = await prisma.user.count({ where: { teamId: offer.toTeamId } });
  if (toSquadCount >= SQUAD_LIMIT) throw fail("Echipa care te-a ofertat are deja lotul complet (30 de jucători).");

  const now = new Date();
  const claimOffer = async (tx) => {
    const flip = await tx.transferOffer.updateMany({
      where: { id: offer.id, status: "PENDING" },
      data: { status: "ACCEPTED", resolvedAt: now },
    });
    if (flip.count !== 1) throw fail("Oferta nu mai este activă.");
  };

  if (offer.kind === "FREE_AGENT") {
    if (user.teamId) throw fail("Ești deja într-o echipă. Demisionează mai întâi.");
    await prisma.$transaction(async (tx) => {
      await claimOffer(tx);
      const moved = await tx.user.updateMany({ where: { id: userId, teamId: null }, data: { teamId: offer.toTeamId } });
      if (moved.count !== 1) throw fail("Ești deja într-o echipă. Demisionează mai întâi.");
      await tx.teamHistory.create({ data: { userId, teamId: offer.toTeamId, reason: "JOINED" } });
      await tx.transferOffer.updateMany({
        where: { targetUserId: userId, status: "PENDING", id: { not: offer.id } },
        data: { status: "EXPIRED", resolvedAt: now },
      });
      await tx.transfer.create({ data: { playerId: userId, fromTeamId: null, toTeamId: offer.toTeamId, fee: 0, kind: "OFFER" } });
      await tx.post.create({
        data: {
          teamId: offer.toTeamId,
          authorId: offer.fromManagerId,
          type: "TEXT",
          text: `Transfer nou — ${playerName}, jucător liber de contract, s-a alăturat clubului nostru.`,
        },
      });
    });
    return prisma.user.findUnique({ where: { id: userId } });
  }

  // PURCHASE
  if (!offer.listing || offer.listing.status !== "LISTED") throw fail("Listarea nu mai este activă.");
  if (user.teamId !== offer.fromTeamId) throw fail("Nu mai faci parte din clubul care te-a listat.");
  const fromTeam = await prisma.team.findUnique({ where: { id: offer.fromTeamId }, select: { name: true } });

  await prisma.$transaction(async (tx) => {
    await claimOffer(tx);
    const sold = await tx.transferListing.updateMany({
      where: { id: offer.listing.id, status: "LISTED" },
      data: { status: "SOLD", toTeamId: offer.toTeamId, soldPrice: offer.fee, soldAt: now },
    });
    if (sold.count !== 1) throw fail("Listarea nu mai este activă.");
    const paid = await tx.team.updateMany({
      where: { id: offer.toTeamId, budget: { gte: offer.fee } },
      data: { budget: { decrement: offer.fee } },
    });
    if (paid.count !== 1) throw fail("Clubul cumpărător nu mai are buget suficient.");
    await tx.team.update({ where: { id: offer.fromTeamId }, data: { budget: { increment: offer.fee } } });
    const moved = await tx.user.updateMany({ where: { id: userId, teamId: offer.fromTeamId }, data: { teamId: offer.toTeamId } });
    if (moved.count !== 1) throw fail("Nu mai faci parte din clubul care te-a listat.");
    await tx.teamHistory.updateMany({
      where: { userId, teamId: offer.fromTeamId, leftAt: null },
      data: { leftAt: now, reason: "TRANSFERRED" },
    });
    await tx.teamHistory.create({ data: { userId, teamId: offer.toTeamId, reason: "TRANSFERRED" } });
    await tx.transferOffer.updateMany({
      where: { status: "PENDING", id: { not: offer.id }, OR: [{ targetUserId: userId }, { listingId: offer.listing.id }] },
      data: { status: "EXPIRED", resolvedAt: now },
    });
    await tx.transfer.create({ data: { playerId: userId, fromTeamId: offer.fromTeamId, toTeamId: offer.toTeamId, fee: offer.fee, kind: "MARKET" } });
    await tx.post.create({
      data: {
        teamId: offer.toTeamId,
        authorId: offer.fromManagerId,
        type: "TEXT",
        text: `Transfer nou — ${playerName} s-a transferat de la ${fromTeam?.name || "alt club"} și s-a alăturat clubului nostru.`,
      },
    });
  });
  return prisma.user.findUnique({ where: { id: userId } });
}

async function declineOffer(userId, offerId) {
  const offer = await prisma.transferOffer.findUnique({ where: { id: offerId } });
  if (!offer) throw fail("Oferta nu există.", 404);
  if (offer.targetUserId !== userId) throw fail("Această ofertă nu îți este adresată.", 403);
  const res = await prisma.transferOffer.updateMany({
    where: { id: offerId, status: "PENDING" },
    data: { status: "DECLINED", resolvedAt: new Date() },
  });
  if (res.count !== 1) throw fail("Oferta nu mai este activă.");
}

module.exports = {
  acceptOffer, declineOffer, expireStaleOffers, marketValue, priceVerdict, offerExpiresAt,
  SQUAD_LIMIT, OFFER_TTL_MS,
};

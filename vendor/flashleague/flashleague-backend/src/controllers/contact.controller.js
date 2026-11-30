const prisma = require("../config/db");
const logger = require("../config/logger");
const { sendMail, escapeHtml } = require("../utils/mailer");

const TOPICS = ["GENERAL", "BUG", "ACCOUNT", "PAYMENT", "OTHER"];
const STATUSES = ["NEW", "READ", "RESOLVED"];

const AUTHOR_SELECT = {
  select: { id: true, firstName: true, lastName: true, email: true, role: true },
};

const REPLIES_INCLUDE = {
  orderBy: { createdAt: "asc" },
  include: { admin: { select: { id: true, firstName: true, lastName: true } } },
};

const MESSAGE_INCLUDE = { user: AUTHOR_SELECT, replies: REPLIES_INCLUDE };

function view(m) {
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    topic: m.topic,
    subject: m.subject,
    message: m.message,
    status: m.status,
    handledAt: m.handledAt,
    createdAt: m.createdAt,
    replies: (m.replies || []).map(r => ({
      id: r.id,
      body: r.body,
      emailDelivered: r.emailDelivered,
      emailError: r.emailError,
      createdAt: r.createdAt,
      admin: r.admin ? { id: r.admin.id, firstName: r.admin.firstName, lastName: r.admin.lastName } : null,
    })),
    user: m.user
      ? {
          id: m.user.id,
          firstName: m.user.firstName,
          lastName: m.user.lastName,
          email: m.user.email,
          role: m.user.role,
        }
      : null,
  };
}

// POST /api/contact — any authenticated user files a support/contact message.
async function createMessage(req, res, next) {
  try {
    const { topic, subject, message } = req.body || {};
    const subj = String(subject || "").trim();
    const body = String(message || "").trim();
    if (subj.length < 3) {
      return res.status(400).json({ error: "Subiectul trebuie să aibă cel puțin 3 caractere." });
    }
    if (body.length < 10) {
      return res.status(400).json({ error: "Mesajul trebuie să aibă cel puțin 10 caractere." });
    }
    const t = TOPICS.includes(topic) ? topic : "GENERAL";
    const created = await prisma.contactMessage.create({
      data: {
        userId: req.user.id,
        name: `${req.user.firstName} ${req.user.lastName}`.trim(),
        email: req.user.email,
        topic: t,
        subject: subj.slice(0, 160),
        message: body.slice(0, 4000),
      },
    });
    res.status(201).json({ message: view(created) });
  } catch (err) {
    next(err);
  }
}

// GET /api/contact — admin only. Every submission, newest first (optional ?status=).
async function listMessages(req, res, next) {
  try {
    const { status } = req.query;
    const where = STATUSES.includes(status) ? { status } : {};
    const [messages, all, unread] = await Promise.all([
      prisma.contactMessage.findMany({
        where,
        orderBy: { createdAt: "desc" },
        include: MESSAGE_INCLUDE,
      }),
      prisma.contactMessage.count(),
      prisma.contactMessage.count({ where: { status: "NEW" } }),
    ]);
    res.json({ messages: messages.map(view), counts: { all, unread } });
  } catch (err) {
    next(err);
  }
}

// PATCH /api/contact/:id — admin only. Move NEW → READ → RESOLVED.
async function updateMessage(req, res, next) {
  try {
    const { status } = req.body || {};
    if (!STATUSES.includes(status)) {
      return res.status(400).json({ error: "Stare invalidă." });
    }
    const existing = await prisma.contactMessage.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Formular inexistent." });
    const updated = await prisma.contactMessage.update({
      where: { id: req.params.id },
      data: {
        status,
        handledAt: status === "RESOLVED" ? new Date() : existing.handledAt,
      },
      include: MESSAGE_INCLUDE,
    });
    res.json({ message: view(updated) });
  } catch (err) {
    next(err);
  }
}

function buildReplyEmail(msg, body, admin) {
  const subject = `Re: ${msg.subject} — Flash Cup`;
  const quoted = msg.message.split("\n").map(l => `> ${l}`).join("\n");
  const text =
    `Salut, ${msg.name}!\n\n${body}\n\n` +
    `— ${admin.firstName}, echipa Flash Cup\n\n` +
    `Mesajul tău (${new Date(msg.createdAt).toLocaleString("ro-RO")}):\n${quoted}\n`;
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:560px;color:#13212B">` +
    `<p>Salut, <b>${escapeHtml(msg.name)}</b>!</p>` +
    `<div style="white-space:pre-wrap">${escapeHtml(body)}</div>` +
    `<p style="margin-top:16px">— ${escapeHtml(admin.firstName)}, echipa Flash Cup</p>` +
    `<hr style="border:none;border-top:1px solid #ddd;margin:20px 0">` +
    `<p style="color:#667;font-size:12px;margin:0 0 6px">Mesajul tău: <b>${escapeHtml(msg.subject)}</b></p>` +
    `<blockquote style="margin:0;padding-left:12px;border-left:3px solid #ccc;color:#556;white-space:pre-wrap">${escapeHtml(msg.message)}</blockquote>` +
    `</div>`;
  return { to: msg.email, subject, text, html };
}

// POST /api/contact/:id/reply — admin only. Emails a reply to the author,
// stores it on the thread and (by default) marks the message RESOLVED.
async function replyToMessage(req, res, next) {
  try {
    const body = String(req.body?.body || "").trim();
    const resolve = req.body?.resolve !== false;
    if (body.length < 2) return res.status(400).json({ error: "Răspunsul este prea scurt." });
    if (body.length > 5000) return res.status(400).json({ error: "Răspunsul poate avea maximum 5000 de caractere." });

    const msg = await prisma.contactMessage.findUnique({ where: { id: req.params.id } });
    if (!msg) return res.status(404).json({ error: "Formular inexistent." });

    let emailDelivered = false;
    let emailError = null;
    try {
      ({ delivered: emailDelivered } = await sendMail(buildReplyEmail(msg, body, req.user)));
      if (!emailDelivered) emailError = "Email neconfigurat (RESEND_API_KEY sau SMTP_HOST/SMTP_PORT lipsesc)";
    } catch (err) {
      emailError = String(err.message || err).slice(0, 300);
      logger.error({ err: emailError, messageId: msg.id }, "[contact] reply email failed");
    }

    await prisma.contactReply.create({
      data: { messageId: msg.id, adminId: req.user.id, body, emailDelivered, emailError },
    });
    const updated = await prisma.contactMessage.update({
      where: { id: msg.id },
      data: resolve
        ? { status: "RESOLVED", handledAt: new Date() }
        : { status: msg.status === "NEW" ? "READ" : msg.status },
      include: MESSAGE_INCLUDE,
    });
    res.status(201).json({ message: view(updated), emailDelivered, emailError });
  } catch (err) {
    next(err);
  }
}

module.exports = { createMessage, listMessages, updateMessage, replyToMessage, TOPICS, STATUSES };

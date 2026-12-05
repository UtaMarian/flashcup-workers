const jwt = require("jsonwebtoken");

const DEV_FALLBACK_SECRET = "dev-secret-change-me";
const KNOWN_PLACEHOLDERS = new Set([DEV_FALLBACK_SECRET, "change-this-to-a-long-random-string"]);
const MIN_SECRET_LENGTH = 32;

/**
 * In production the API refuses to start without a real signing secret: a
 * missing or placeholder JWT_SECRET would let anyone mint admin tokens.
 * Outside production a fixed dev secret keeps local setup frictionless.
 */
function resolveSecret(env = process.env) {
  const secret = env.JWT_SECRET || "";
  if (env.NODE_ENV === "production") {
    if (!secret || KNOWN_PLACEHOLDERS.has(secret) || secret.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `JWT_SECRET lipsește sau este nesigur — în producție trebuie să fie un șir aleator de cel puțin ${MIN_SECRET_LENGTH} de caractere ` +
        "(ex. `node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"`)."
      );
    }
    return secret;
  }
  return secret || DEV_FALLBACK_SECRET;
}

const SECRET = resolveSecret();
const EXPIRES_IN = process.env.JWT_EXPIRES_IN || "7d";

function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    SECRET,
    { expiresIn: EXPIRES_IN }
  );
}

function verifyToken(token) {
  return jwt.verify(token, SECRET);
}

module.exports = { signToken, verifyToken, resolveSecret };

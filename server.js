
const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const cors = require("cors");
const nodemailer = require("nodemailer");
const { Chess } = require("chess.js");
const { OAuth2Client } = require("google-auth-library");

const {
  UNO_ENGINE,
  evaluatePosition,
  findBestMove,
  findBestUnoAction,
  findMateInOne,
   testMateGenerator,
 testAcademyProblem,
getAcademyProblem,
generateMateInOnePuzzle,
generateWinPiecePuzzle
} = require("./uno-chess-engine");

console.log(
  "🧠 MOTEUR CHARGÉ :",
  UNO_ENGINE.name,
  "| Version :",
  UNO_ENGINE.version
);




const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});
const tokenTableReady = pool.query(`
  CREATE TABLE IF NOT EXISTS auth_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
  )
`);
  const resetTableReady = pool.query(`
  CREATE TABLE IF NOT EXISTS password_resets (
    user_id INTEGER PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
  )
`);
const googleClient = new OAuth2Client(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  "https://onrender.com"
);



const phoneTableReady = pool.query(`
  CREATE TABLE IF NOT EXISTS phone_verifications (
    phone TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
  )
`);

async function createAuthTokenForUser(userId) {
  await tokenTableReady;
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await pool.query(
    `INSERT INTO auth_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
    [tokenHash, userId, expiresAt]
  );
  return rawToken;
}

const app = express();
const server = http.createServer(app);

const FRONTEND_URL = "https://u-n-o-chess.vercel.app";
app.set("trust proxy", 1);
app.use(express.json({ limit: "5mb" }));


app.use(cors({
  origin: FRONTEND_URL,
  credentials: true
}));

// JOURNAL DES REQUÊTES
app.use((req, res, next) => {
  console.log("REQUÊTE HTTP REÇUE :", req.method, req.url);
  next();
});

// SESSION
const sessionMiddleware = session({
  store: new PgSession({
    pool,
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
});

app.use(sessionMiddleware);
// ==========================================
// CONNEXION VIA SUPABASE (E-MAIL, GITHUB/DISCORD, SMS)
// ==========================================
app.post("/api/auth/supabase", async (req, res) => {
  try {
    const { access_token } = req.body;
    if (!access_token) {
      return res.status(400).json({ error: "Jeton Supabase manquant." });
    }

    // Vérification du jeton auprès de ton projet Supabase
   const sbResponse = await fetch("https://" + "nllfihyzdtyybcwqbhbp.supabase.co/auth/v1/user", {
      headers: {
        Authorization: `Bearer ${access_token}`,
        apikey: "sb_publishable_2eafvsFPqpGm85QV8evXbg_Gaw51y5o"
      }
    });

    if (!sbResponse.ok) {
      return res.status(401).json({ error: "Session Supabase invalide ou expirée." });
    }

    const sbUser = await sbResponse.json();
    const email = sbUser.email
      ? sbUser.email.toLowerCase()
      : sbUser.phone
      ? `${sbUser.phone.replace("+", "")}@phone.unochess.local`
      : null;

    if (!email) {
      return res.status(400).json({ error: "Aucune adresse e-mail ou numéro trouvé." });
    }

    let userRes = await pool.query("SELECT id, is_banned FROM users WHERE email = $1", [email]);
    let userId;

    if (userRes.rows.length > 0) {
      if (userRes.rows[0].is_banned) {
        return res.status(403).json({ error: "Ton compte est banni." });
      }
      userId = userRes.rows[0].id;
    } else {
      const rawName = sbUser.user_metadata?.user_name || sbUser.user_metadata?.full_name || email.split("@")[0];
      const baseName = rawName.replace(/[^a-zA-Z0-9_]/g, "").slice(0, 14) || "Joueur";
      const uniqueUsername = `${baseName}_${Math.floor(100 + Math.random() * 900)}`;
      const dummyHash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10);
      const avatar = sbUser.user_metadata?.avatar_url || "";

          await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS has_password BOOLEAN DEFAULT TRUE");

      const insertRes = await pool.query(
        `INSERT INTO users (username, email, password_hash, avatar, classical_kilo, fatality_kilo, has_password)
         VALUES ($1, $2, $3, $4, 1000, 1000, FALSE) RETURNING id`,
        [uniqueUsername, email, dummyHash, avatar]
      );
      userId = insertRes.rows[0].id;
    }


    await tokenTableReady;
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await pool.query(
      `INSERT INTO auth_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
      [tokenHash, userId, expiresAt]
    );

    res.json({ token: rawToken });
  } catch (error) {
    console.error("Erreur Auth Supabase :", error);
    res.status(500).json({ error: "Erreur lors de la connexion." });
  }
});

// ==========================================
// AUTHENTIFICATION GOOGLE OAUTH
// ==========================================
app.get("/api/auth/google", (req, res) => {
  const url = googleClient.generateAuthUrl({
    access_type: "offline",
    scope: ["profile", "email"],
    prompt: "select_account"
  });
  res.redirect(url);
});

app.get("/api/auth/google/callback", async (req, res) => {
  try {
    const { code } = req.query;
    const { tokens } = await googleClient.getToken(code);
    googleClient.setCredentials(tokens);

    const ticket = await googleClient.verifyIdToken({
      idToken: tokens.id_token,
      audience: process.env.GOOGLE_CLIENT_ID
    });
    const payload = ticket.getPayload();
    const email = payload.email.toLowerCase();
    const avatar = payload.picture || "";

    let userRes = await pool.query("SELECT id, is_banned FROM users WHERE email = $1", [email]);
    let userId;

    if (userRes.rows.length > 0) {
      if (userRes.rows[0].is_banned) {
        return res.redirect(`${FRONTEND_URL}/?auth_error=banned`);
      }
      userId = userRes.rows[0].id;
    } else {
      const baseName = (payload.given_name || email.split("@")[0]).replace(/[^a-zA-Z0-9_]/g, "").slice(0, 14) || "Joueur";
      const uniqueUsername = `${baseName}_${Math.floor(100 + Math.random() * 900)}`;
      const dummyHash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10);

      const insertRes = await pool.query(
        `INSERT INTO users (username, email, password_hash, avatar, classical_kilo, fatality_kilo)
         VALUES ($1, $2, $3, $4, 1000, 1000) RETURNING id`,
        [uniqueUsername, email, dummyHash, avatar]
      );
      userId = insertRes.rows[0].id;
    }

    const token = await createAuthTokenForUser(userId);
    res.redirect(`${FRONTEND_URL}/?token=${token}`);
  } catch (error) {
    console.error("Erreur Google Auth :", error);
    res.redirect(`${FRONTEND_URL}/?auth_error=google_failed`);
  }
});

// ==========================================
// AUTHENTIFICATION PAR TÉLÉPHONE (SMS)
// ==========================================
app.post("/api/auth/phone/send", async (req, res) => {
  try {
    await phoneTableReady;
    const phone = (req.body.phone || "").trim();
    if (!/^\+?[1-9]\d{7,14}$/.test(phone)) {
      return res.status(400).json({ error: "Format invalide. Utilise l'indicatif pays (ex: +15141234567)." });
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await pool.query(
      `INSERT INTO phone_verifications (phone, code_hash, expires_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (phone) DO UPDATE SET code_hash = $2, expires_at = $3`,
      [phone, codeHash, expiresAt]
    );

    console.log(`[SMS UNO.CHESS] Code pour ${phone} : ${code}`);
    res.json({ message: "Code envoyé ! (Regarde les logs Render pour tester)" });
  } catch (error) {
    console.error("Erreur envoi SMS :", error);
    res.status(500).json({ error: "Impossible d'envoyer le SMS." });
  }
});

app.post("/api/auth/phone/verify", async (req, res) => {
  try {
    await phoneTableReady;
    const phone = (req.body.phone || "").trim();
    const code = (req.body.code || "").trim();

    const verif = await pool.query(
      "SELECT code_hash FROM phone_verifications WHERE phone = $1 AND expires_at > NOW()",
      [phone]
    );

    const codeHash = crypto.createHash("sha256").update(code).digest("hex");
    if (!verif.rows.length || verif.rows[0].code_hash !== codeHash) {
      return res.status(400).json({ error: "Code invalide ou expiré." });
    }

    await pool.query("DELETE FROM phone_verifications WHERE phone = $1", [phone]);

    const techEmail = `${phone.replace("+", "")}@phone.unochess.local`;
    let userRes = await pool.query("SELECT id, is_banned FROM users WHERE email = $1", [techEmail]);
    let userId;

    if (userRes.rows.length > 0) {
      if (userRes.rows[0].is_banned) return res.status(403).json({ error: "Compte banni." });
      userId = userRes.rows[0].id;
    } else {
      const uniqueUsername = `Joueur_${phone.slice(-4)}_${Math.floor(10 + Math.random() * 89)}`;
      const dummyHash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10);
      const insertRes = await pool.query(
        `INSERT INTO users (username, email, password_hash, classical_kilo, fatality_kilo)
         VALUES ($1, $2, $3, 1000, 1000) RETURNING id`,
        [uniqueUsername, techEmail, dummyHash]
      );
      userId = insertRes.rows[0].id;
    }

    const token = await createAuthTokenForUser(userId);
    res.json({ token });
  } catch (error) {
    console.error("Erreur vérification SMS :", error);
    res.status(500).json({ error: "Erreur lors de la vérification." });
  }
});


// PROBLÈMES FIXES DE L'ACADÉMIE

app.get("/api/academy/problem", requireLogin, (req, res) => {
  try {
    const mode = req.query.mode === "fatality"
      ? "fatality"
      : "classique";

    const number = Math.max(
      1,
      Math.min(10, parseInt(req.query.number, 10) || 1)
    );

    const puzzle = getAcademyProblem(mode, number);

    if (!puzzle) {
      return res.status(404).json({
        error: "Aucun problème disponible."
      });
    }

    const testGame = new Chess(puzzle.fen);

    const match = {
      mode,
      chess: testGame,
      hands: {
        [puzzle.side]: puzzle.hand,
        [puzzle.side === "w" ? "b" : "w"]: []
      },
      activeColor: puzzle.activeColor,
      discard: puzzle.discard
    };

    const result = findMateInOne(match, puzzle.side);

    if (!result || !result.solutions?.length) {
      return res.status(500).json({
        error: "Aucune solution gagnante trouvée pour ce niveau."
      });
    }

    puzzle.solutions = result.solutions;

    res.json({
      ...puzzle,
      id: "ACADEMY-" + mode + "-" + number,
      level: number,
      mode
    });

  } catch (error) {
    console.error("ERREUR ACADÉMIE :", error);

    res.status(500).json({
      error: "Erreur pendant le chargement du problème."
    });
  }
});


// =====================================
// ACADÉMIE — PROBLÈMES INFINIS
// =====================================




app.get("/api/academy/infinite", requireLogin, (req, res) => {
  try {
    const number = Math.max(
      1,
      Number.parseInt(req.query.number, 10) || 1
    );

    const position = (number - 1) % 90 + 1;

    let category;
    let type;

    if (position <= 9) {
      category = "debutant";
      type = "mat-en-un";
    } else {
      category = "milieu";
      type = "gagner-une-piece";
    }

    const mode = Math.random() < 0.5
      ? "classique"
      : "fatality";

    let puzzle;

    if (type === "mat-en-un") {
      puzzle = generateMateInOnePuzzle(
        300,
        mode,
        2000
      );
    } else {
      puzzle = generateWinPiecePuzzle(
        2500,
        mode
      );
    }

    if (!puzzle) {
      return res.status(500).json({
        error: "Impossible de générer un problème."
      });
    }

    res.json({
      ...puzzle,
      mode,
      infinite: true,
      number,
      category,
      type
    });

  } catch (error) {
    console.error("ERREUR PROBLÈME INFINI :", error);

    res.status(500).json({
      error: "Erreur pendant la génération du problème."
    });
  }
});



app.get("/api/academy/test", requireLogin, (req, res) => {
  try {
    const mode = req.query.mode === "fatality"
      ? "fatality"
      : "classique";

    const number = Math.max(
      1,
      Math.min(10, parseInt(req.query.number, 10) || 1)
    );

    const result = testAcademyProblem(mode, number);

res.json({
  ...result,
  mode,
  number
});

  } catch (error) {
    console.error("ERREUR TEST ACADÉMIE :", error);

    res.status(500).json({
      success: false,
      error: "Erreur pendant le test."
    });
  }
});


app.use((req, res, next) => {
  console.log("REQUÊTE HTTP REÇUE :", req.method, req.url);
  next();
});


const io = new Server(server, {
  cors: {
    origin: FRONTEND_URL,
    methods: ["GET", "POST"],
    credentials: true
  }
});

const waitingPlayers = new Map();
const activeRooms = new Map();
const socketUsers = new Map();

const COLORS = ["rouge", "jaune", "vert", "bleu"];


async function requireLogin(req, res, next) {
  try {
    const authorization = req.headers.authorization || "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : null;

    let userId = null;

    if (token) {
      await tokenTableReady;

      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      const result = await pool.query(
        `SELECT user_id
         FROM auth_tokens
         WHERE token_hash = $1
         AND expires_at > NOW()`,
        [tokenHash]
      );

      if (result.rows.length) {
        userId = result.rows[0].user_id;
      }
    }

    if (!userId && req.session.userId) {
      userId = req.session.userId;
    }

    if (!userId) {
      return res.status(401).json({
        error: "Tu dois être connecté."
      });
    }

    // VÉRIFICATION DU COMPTE ET DU BAN
    const userResult = await pool.query(
      `SELECT is_banned, ban_reason, ban_until
       FROM users
       WHERE id = $1`,
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(401).json({
        error: "Compte introuvable."
      });
    }

    const user = userResult.rows[0];

    if (user.is_banned) {
      const banExpired =
        user.ban_until &&
        new Date(user.ban_until) <= new Date();

      if (banExpired) {
        await pool.query(
          `UPDATE users
           SET is_banned = FALSE,
               ban_reason = '',
               ban_until = NULL
           WHERE id = $1`,
          [userId]
        );
      } else {
        return res.status(403).json({
          error: "Ton compte est banni.",
          reason: user.ban_reason || "Aucune raison indiquée.",
          until: user.ban_until
        });
      }
    }

    req.userId = userId;
    next();

  } catch (error) {
    console.error("Erreur authentification :", error);

    res.status(500).json({
      error: "Erreur lors de la vérification de la connexion."
    });
  }
}
// RÉCUPÉRER LE RÔLE D'UN JOUEUR
async function getUserRole(userId) {
  const result = await pool.query(
    "SELECT role FROM users WHERE id = $1",
    [userId]
  );

  return result.rows[0]?.role || "joueur";
}

// VÉRIFIER SI LE JOUEUR EST ADMIN OU PROPRIÉTAIRE
async function requireAdmin(req, res, next) {
  try {
    const role = await getUserRole(req.userId);

    if (role !== "admin" && role !== "proprietaire") {
      return res.status(403).json({
        error: "Tu n'as pas les permissions nécessaires."
      });
    }

    req.userRole = role;
    next();

  } catch (error) {
    console.error("Erreur permissions admin :", error);

    res.status(500).json({
      error: "Erreur lors de la vérification des permissions."
    });
  }
}

// VÉRIFIER SI LE JOUEUR EST PROPRIÉTAIRE
async function requireOwner(req, res, next) {
  try {
    const role = await getUserRole(req.userId);

    if (role !== "proprietaire") {
      return res.status(403).json({
        error: "Seul le propriétaire peut effectuer cette action."
      });
    }

    req.userRole = role;
    next();

  } catch (error) {
    console.error("Erreur permissions propriétaire :", error);

    res.status(500).json({
      error: "Erreur lors de la vérification des permissions."
    });
  }
}
// =====================================
// MOT DE PASSE OUBLIÉ (POSTGRESQL + RESEND/SMTP)
// =====================================
app.post(["/api/forgot-password", "/forgot-password"], async (req, res) => {
  try {
    await resetTableReady;
    const identifier = String(req.body?.identifier || "").trim();
    console.log("🔑 [RESET] Demande reçue pour :", identifier);

    if (!identifier) {
      return res.status(400).json({ error: "Entre ton pseudo ou ton e-mail." });
    }

    if (
      !process.env.MAILJET_API_KEY ||
      !process.env.MAILJET_SECRET_KEY ||
      !process.env.MAILJET_SENDER_EMAIL
    ) {
      console.error("❌ [RESET] Variables Mailjet manquantes !");
      return res.status(500).json({ error: "Variables Mailjet manquantes sur Render." });
    }

    const userRes = await pool.query(
      `SELECT id, username, email
       FROM users
       WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)
       LIMIT 1`,
      [identifier]
    );

    if (!userRes.rows.length || !userRes.rows[0].email) {
      console.log("⚠️ [RESET] Aucun compte trouvé pour :", identifier);
      return res.status(404).json({ error: "Aucun compte avec une adresse e-mail associée n'a été trouvé." });
    }

    const user = userRes.rows[0];
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");

    await pool.query(
      `INSERT INTO password_resets (user_id, code_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '15 minutes')
       ON CONFLICT (user_id)
       DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at`,
      [user.id, codeHash]
    );

    console.log(`📨 [RESET] Envoi Mailjet de ${process.env.MAILJET_SENDER_EMAIL.trim()} vers ${user.email.trim()}...`);

    const authHeader = "Basic " + Buffer.from(
      `${process.env.MAILJET_API_KEY.trim()}:${process.env.MAILJET_SECRET_KEY.trim()}`
    ).toString("base64");

    const p1 = "https://";
    const p2 = ["api", "mailjet", "com"].join(".");
    const p3 = "/v3.1/send";

    const mailRes = await fetch(p1 + p2 + p3, {
      method: "POST",
      headers: {
        "Authorization": authHeader,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        Messages: [
          {
            From: {
              Email: process.env.MAILJET_SENDER_EMAIL.trim(),
              Name: "UNO.CHESS"
            },
            To: [
              {
                Email: user.email.trim(),
                Name: user.username
              }
            ],
            Subject: "Code de réinitialisation UNO.CHESS",
            HTMLPart: `<p>Bonjour <b>${user.username}</b>,</p>
                       <p>Ton code à 6 chiffres pour réinitialiser ton mot de passe UNO.CHESS est : <b style="font-size:22px;">${code}</b></p>
                       <p>Ce code expire dans 15 minutes.</p>`
          }
        ]
      })
    });

    const rawText = await mailRes.text();
    console.log("📬 [RESET] Réponse brute Mailjet (", mailRes.status, ") :", rawText);

    if (!mailRes.ok) {
      return res.status(500).json({ error: `Refus Mailjet (${mailRes.status}) : ${rawText}` });
    }

    console.log("✅ [RESET] Code envoyé avec succès à :", user.email);
    res.json({ message: "Un code à 6 chiffres a été envoyé à ton adresse e-mail !" });
  } catch (err) {
    console.error("💥 [RESET] Erreur critique :", err);
    res.status(500).json({ error: "Erreur réseau : " + (err.cause?.message || err.message) });
  }
});




app.post(["/api/reset-password", "/reset-password"], async (req, res) => {
  try {
    await resetTableReady;
    const identifier = String(req.body?.identifier || "").trim();
    const code = String(req.body?.code || "").trim();
    const newPassword = String(req.body?.newPassword || "");

    if (!identifier || !code || newPassword.length < 6) {
      return res.status(400).json({
        error: "Code à 6 chiffres et nouveau mot de passe (min. 6 caractères) requis."
      });
    }

    const userRes = await pool.query(
      `SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1) LIMIT 1`,
      [identifier]
    );

    if (!userRes.rows.length) {
      return res.status(404).json({ error: "Compte introuvable." });
    }

    const userId = userRes.rows[0].id;
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");

    const resetRes = await pool.query(
      `SELECT user_id FROM password_resets
       WHERE user_id = $1 AND code_hash = $2 AND expires_at > NOW()`,
      [userId, codeHash]
    );

    if (!resetRes.rows.length) {
      return res.status(400).json({ error: "Code invalide ou expiré." });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    const colsRes = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'users'`
    );
    const colNames = colsRes.rows.map(r => r.column_name);
    const pwdCol = colNames.includes("password_hash")
      ? "password_hash"
      : colNames.includes("password")
      ? "password"
      : null;

    if (!pwdCol) {
      return res.status(500).json({ error: "Colonne mot de passe introuvable." });
    }

    await pool.query(`UPDATE users SET ${pwdCol} = $1 WHERE id = $2`, [passwordHash, userId]);
    await pool.query(`DELETE FROM password_resets WHERE user_id = $1`, [userId]);

    res.json({ message: "Mot de passe modifié avec succès !" });
  } catch (err) {
    console.error("Erreur /api/reset-password :", err);
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});

// PROMOUVOIR OU RÉTROGRADER UN JOUEUR (PROPRIÉTAIRE UNIQUEMENT)
app.post("/api/owner/set-role/:targetId", requireLogin, requireOwner, async (req, res) => {
  try {
    const targetId = Number(req.params.targetId);
    const { newRole } = req.body;

    if (!Number.isInteger(targetId) || targetId <= 0) {
      return res.status(400).json({ error: "Joueur invalide." });
    }

    if (!["admin", "joueur"].includes(newRole)) {
      return res.status(400).json({ error: "Rôle invalide." });
    }

    if (targetId === Number(req.userId)) {
      return res.status(400).json({ error: "Tu ne peux pas modifier ton propre rôle." });
    }

    const targetResult = await pool.query("SELECT id, username, role FROM users WHERE id = $1", [targetId]);
    if (!targetResult.rows.length) {
      return res.status(404).json({ error: "Joueur introuvable." });
    }

    if (targetResult.rows[0].role === "proprietaire") {
      return res.status(403).json({ error: "Impossible de modifier le rôle d'un propriétaire." });
    }

    await pool.query("UPDATE users SET role = $1 WHERE id = $2", [newRole, targetId]);

    res.json({
      success: true,
      role: newRole,
      message: newRole === "admin"
        ? `⭐ ${targetResult.rows[0].username} a été promu Administrateur !`
        : `📉 ${targetResult.rows[0].username} a été rétrogradé Joueur.`
    });
  } catch (error) {
    console.error("Erreur changement de rôle :", error);
    res.status(500).json({ error: "Impossible de modifier le rôle du joueur." });
  }
});

// BANNIR UN JOUEUR
app.post("/api/admin/ban/:userId", requireLogin, requireAdmin, async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const { duration, reason } = req.body;

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Joueur invalide." });
    }

    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: "Une raison est obligatoire." });
    }

    if (!["1d", "7d", "30d", "permanent"].includes(duration)) {
      return res.status(400).json({ error: "Durée invalide." });
    }

    const target = await pool.query(
      "SELECT id, username, role FROM users WHERE id = $1",
      [userId]
    );

    if (!target.rows.length) {
      return res.status(404).json({ error: "Joueur introuvable." });
    }

    if (target.rows[0].role === "proprietaire") {
      return res.status(403).json({
        error: "Le propriétaire ne peut pas être banni."
      });
    }
    // Un administrateur ne peut pas bannir un autre administrateur.
if (
  target.rows[0].role === "admin" &&
  req.userRole !== "proprietaire"
) {
  return res.status(403).json({
    error: "Seul le propriétaire peut bannir un administrateur."
  });
}

    const banUntil = duration === "permanent"
      ? null
      : new Date(Date.now() + ({
          "1d": 1,
          "7d": 7,
          "30d": 30
        }[duration] * 24 * 60 * 60 * 1000));

    await pool.query(
      `UPDATE users
       SET is_banned = TRUE,
           ban_reason = $1,
           ban_until = $2
       WHERE id = $3`,
      [reason.trim(), banUntil, userId]
    );

    res.json({
      success: true,
      message: "Joueur banni avec succès."
    });

  } catch (error) {
    console.error("Erreur BAN :", error);
    res.status(500).json({ error: "Erreur lors du bannissement." });
  }
});
// DÉBANNIR UN JOUEUR
app.post("/api/admin/unban/:userId", requireLogin, requireAdmin, async (req, res) => {
  try {
    const userId = Number(req.params.userId);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Joueur invalide." });
    }

    const result = await pool.query(
      `UPDATE users
       SET is_banned = FALSE,
           ban_reason = '',
           ban_until = NULL
       WHERE id = $1
       RETURNING username`,
      [userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Joueur introuvable." });
    }

    res.json({
      success: true,
      message: result.rows[0].username + " a été débanni."
    });

  } catch (error) {
    console.error("Erreur UNBAN :", error);
    res.status(500).json({ error: "Erreur lors du débannissement." });
  }
});
// CONSULTER LE STATUT BAN D'UN JOUEUR
app.get("/api/admin/ban-status/:userId", requireLogin, requireAdmin, async (req, res) => {
  try {
    const userId = Number(req.params.userId);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        error: "Joueur invalide."
      });
    }

      const result = await pool.query(
      `SELECT username, role, is_banned, ban_reason, ban_until
       FROM users
       WHERE id = $1`,
      [userId]
    );


    if (!result.rows.length) {
      return res.status(404).json({
        error: "Joueur introuvable."
      });
    }

    res.json({
      player: result.rows[0]
    });

  } catch (error) {
    console.error("Erreur statut BAN :", error);
    res.status(500).json({
      error: "Impossible de consulter le statut BAN."
    });
  }
});
/* =====================================================
   KILO
   ===================================================== */

function calculateKiloChange(winnerKilo, loserKilo) {
  const difference = Math.abs(
    Number(winnerKilo) - Number(loserKilo)
  );

  return Math.min(
    100,
    10 + Math.floor(difference / 100) * 10
  );
}


async function settleMatch(matchId, winnerId, loserId, history = []) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT id, player1, player2, status, mode
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      [matchId]
    );

    if (!result.rows.length) {
      throw new Error("Partie introuvable.");
    }

    const match = result.rows[0];

    if (match.status !== "pending") {
      throw new Error("Partie déjà terminée.");
    }

    const validPlayers =
      (
        Number(match.player1) === Number(winnerId) &&
        Number(match.player2) === Number(loserId)
      ) ||
      (
        Number(match.player2) === Number(winnerId) &&
        Number(match.player1) === Number(loserId)
      );

    if (!validPlayers) {
      throw new Error("Joueurs invalides.");
    }

    // Choisir le KILO correspondant au mode
    const kiloColumn = match.mode === "fatality"
      ? "fatality_kilo"
      : "classical_kilo";

    const users = await client.query(
      `SELECT id, ${kiloColumn} AS kilo
       FROM users
       WHERE id = ANY($1::integer[])
       ORDER BY id
       FOR UPDATE`,
      [[Number(winnerId), Number(loserId)]]
    );

    if (users.rows.length !== 2) {
      throw new Error("Joueur introuvable.");
    }

    const winner = users.rows.find(
      u => Number(u.id) === Number(winnerId)
    );

    const loser = users.rows.find(
      u => Number(u.id) === Number(loserId)
    );

    const gain = calculateKiloChange(
      winner.kilo,
      loser.kilo
    );

    const loss = Math.min(gain, Number(loser.kilo));

    await client.query(
      `UPDATE users
       SET ${kiloColumn} = ${kiloColumn} + $1
       WHERE id = $2`,
      [gain, winnerId]
    );

    await client.query(
      `UPDATE users
       SET ${kiloColumn} = GREATEST(0, ${kiloColumn} - $1)
       WHERE id = $2`,
      [loss, loserId]
    );

    await client.query(
      `UPDATE matches
       SET winner = $1,
           status = 'finished',
           settled_at = CURRENT_TIMESTAMP,
           kilo_change = $2,
           history = $3::jsonb
       WHERE id = $4`,
      [winnerId, gain, JSON.stringify(history), matchId]
    );
    // ENREGISTRER L'ÉVOLUTION DES KILO
    const updatedUsers = await client.query(
      `SELECT id, ${kiloColumn} AS kilo
       FROM users
       WHERE id = ANY($1::integer[])`,
      [[Number(winnerId), Number(loserId)]]
    );

    for (const user of updatedUsers.rows) {
      await client.query(
        `INSERT INTO kilo_history (user_id, mode, kilo)
         VALUES ($1, $2, $3)`,
        [user.id, match.mode === "fatality" ? "fatality" : "classical", user.kilo]
      );
    }
    await client.query("COMMIT");

    return { gain, loss };

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function finishDraw(matchId, history = []) {
  await pool.query(
    `UPDATE matches
     SET status = 'finished',
         winner = NULL,
         settled_at = CURRENT_TIMESTAMP,
         kilo_change = 0,
         history = $2::jsonb
     WHERE id = $1 AND status = 'pending'`,
    [matchId, JSON.stringify(history)]
  );
}

async function abandonMatch(matchId) {
  await pool.query(
    `UPDATE matches
     SET status = 'abandoned',
         settled_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'pending'`,
    [matchId]
  );
}

/* =====================================================
   BASE DE DONNÉES
   ===================================================== */

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      kilo INTEGER NOT NULL DEFAULT 1000,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx
    ON users (LOWER(username))
  `);
  await pool.query(`
  ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS description TEXT DEFAULT ''
`);
    // SYSTÈME DE BAN
  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_banned BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS ban_reason TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS ban_until TIMESTAMP NULL
  `);

  // RÔLES DES COMPTES
  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'joueur'
  `);
    // PROPRIÉTAIRE OFFICIEL DE UNO.CHESS
  await pool.query(`
   UPDATE users
SET role = 'proprietaire'
WHERE username = 'OWNER_LANCEURDAMIR'
  `);
    await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS classical_kilo INTEGER NOT NULL DEFAULT 1000,
    ADD COLUMN IF NOT EXISTS fatality_kilo INTEGER NOT NULL DEFAULT 1000
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS matches (
      id SERIAL PRIMARY KEY,
      player1 INTEGER NOT NULL REFERENCES users(id),
      player2 INTEGER NOT NULL REFERENCES users(id),
      winner INTEGER REFERENCES users(id),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    ALTER TABLE matches
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'
  `);

  await pool.query(`
    ALTER TABLE matches
    ADD COLUMN IF NOT EXISTS settled_at TIMESTAMP
  `);

  await pool.query(`
    ALTER TABLE matches
    ADD COLUMN IF NOT EXISTS kilo_change INTEGER
  `);
  await pool.query(`
  ALTER TABLE matches
  ADD COLUMN IF NOT EXISTS mode TEXT DEFAULT 'classical'
`);
  await pool.query(`
  ALTER TABLE matches
  ADD COLUMN IF NOT EXISTS history JSONB NOT NULL DEFAULT '[]'::jsonb
`);
  
   await pool.query(`
    CREATE TABLE IF NOT EXISTS friend_requests (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(sender_id, receiver_id),
      CHECK(sender_id <> receiver_id),
      CHECK(status IN ('pending', 'accepted', 'rejected'))
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS private_messages (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS clubs (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      emblem TEXT DEFAULT '♟️',
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS club_members (
      id SERIAL PRIMARY KEY,
      club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(club_id, user_id),
      CHECK(role IN ('owner', 'admin', 'member'))
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS club_messages (
      id SERIAL PRIMARY KEY,
      club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
    // HISTORIQUE DES KILO
  await pool.query(`
    CREATE TABLE IF NOT EXISTS kilo_history (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('classical', 'fatality')),
      kilo INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
}
/* =====================================================
   COMPTES
   ===================================================== */


app.get("/", (req, res) => {
  res.send("UNO CHESS server is running!");
});

app.post("/api/register", async (req, res) => {
  try {
    const { email, username, password } = req.body;
    if (
      typeof email !== "string" ||
      typeof username !== "string" ||
      typeof password !== "string"
    ) {
      return res.status(400).json({ error: "Informations invalides." });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: "Adresse email invalide." });
    }
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(cleanUsername)) {
      return res.status(400).json({ error: "Pseudo : 3 à 20 caractères, lettres, chiffres ou _." });
    }
    if (password.length < 8 || password.length > 100) {
      return res.status(400).json({ error: "Mot de passe : 8 à 100 caractères." });
    }

    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `INSERT INTO users (email, username, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username, kilo`,
      [cleanEmail, cleanUsername, hash]
    );

    const token = crypto.randomBytes(32).toString("hex");
    await tokenTableReady;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    await pool.query(
      `INSERT INTO auth_tokens (token_hash, user_id, expires_at)
       VALUES ($1, $2, NOW() + (7 * INTERVAL '1 day'))`,
      [tokenHash, result.rows[0].id]
    );

    if (req.session) {
      req.session.userId = result.rows[0].id;
    }

    return res.status(201).json({
      token: token,
      user: result.rows[0]
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Cet email ou ce pseudo est déjà utilisé." });
    }
    console.error("Erreur register :", error);
    return res.status(500).json({ error: "Erreur du serveur." });
  }
});


app.post("/api/login", async (req, res) => {
  try {
    const { email, password, rememberMe } = req.body;
    if (typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "Informations invalides." });
    }

    const result = await pool.query(
      `SELECT id, username, kilo, password_hash, is_banned, ban_reason, ban_until
       FROM users WHERE email = $1`,
      [email.trim().toLowerCase()]
    );

    if (!result.rows.length) {
      return res.status(401).json({ error: "Email ou mot de passe incorrect." });
    }

    const user = result.rows[0];
    if (!(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Email ou mot de passe incorrect." });
    }

    // VÉRIFICATION DU BAN
    if (user.is_banned) {
      const banExpired = user.ban_until && new Date(user.ban_until) <= new Date();
      if (banExpired) {
        await pool.query(
          `UPDATE users SET is_banned = FALSE, ban_reason = '', ban_until = NULL WHERE id = $1`,
          [user.id]
        );
      } else {
        return res.status(403).json({
          error: "Ton compte est banni.",
          reason: user.ban_reason || "Aucune raison indiquée.",
          until: user.ban_until
        });
      }
    }

    // CRÉATION DU TOKEN DIRECTE (SANS ATTENDRE req.session.save)
    const token = crypto.randomBytes(32).toString("hex");
    await tokenTableReady;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    const tokenDuration = rememberMe === true
      ? 30 * 24 * 60 * 60 * 1000
      : 7 * 24 * 60 * 60 * 1000;

    await pool.query(
      `INSERT INTO auth_tokens (token_hash, user_id, expires_at)
       VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 millisecond'))
       ON CONFLICT (token_hash) DO UPDATE
       SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at`,
      [tokenHash, user.id, tokenDuration]
    );

    // Sauvegarde de session en arrière-plan (non bloquante)
    if (req.session) {
      req.session.userId = user.id;
    }

    return res.json({
      token: token,
      user: {
        id: user.id,
        username: user.username,
        kilo: user.kilo
      }
    });
  } catch (error) {
    console.error("Erreur login :", error);
    return res.status(500).json({ error: "Erreur du serveur." });
  }
});



// =====================================
// CONNEXION EN INVITÉ
// =====================================
const guestTokens = new Map();

app.post("/api/guest", (req, res) => {
  try {
    // Nettoyer les invités expirés
    for (const [hash, guest] of guestTokens) {
      if (guest.expiresAt <= Date.now()) {
        guestTokens.delete(hash);
      }
    }

    // Générer un pseudo aléatoire
    let username;

    do {
      username = "Guest" + crypto.randomInt(
        100000,
        1000000000
      );
    } while (
      [...guestTokens.values()].some(
        guest => guest.username === username
      )
    );

    const token = crypto.randomBytes(32).toString("hex");

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const guest = {
      guestId: "guest_" + crypto.randomBytes(16).toString("hex"),
      username,
      expiresAt: Date.now() + 8 * 60 * 60 * 1000
    };

    guestTokens.set(tokenHash, guest);

    res.json({
      token,
      guest: {
        id: guest.guestId,
        username: guest.username,
        isGuest: true
      }
    });

  } catch (error) {
    console.error("Erreur création invité :", error);

    res.status(500).json({
      error: "Impossible de créer une session invitée."
    });
  }
});




// =====================================
// DÉCONNEXION D'UN INVITÉ
// =====================================
app.post("/api/guest/logout", (req, res) => {
  try {
    const authorization = req.headers.authorization || "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : null;

    if (token) {
      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      guestTokens.delete(tokenHash);
    }

    res.json({
      message: "Session invité supprimée."
    });

  } catch (error) {
    console.error("Erreur déconnexion invité :", error);

    res.status(500).json({
      error: "Impossible de fermer la session invité."
    });
  }
});


app.post("/api/logout", async (req, res) => {
  try {
    const authorization = req.headers.authorization || "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : null;

    if (token) {
      await tokenTableReady;

      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      await pool.query(
        "DELETE FROM auth_tokens WHERE token_hash = $1",
        [tokenHash]
      );
    }

    req.session.destroy(error => {
      if (error) {
        console.error("Erreur déconnexion :", error);
        return res.status(500).json({
          error: "Impossible de fermer la session."
        });
      }

      res.clearCookie("connect.sid", {
        httpOnly: true,
        secure: true,
        sameSite: "none"
      });

      res.json({
        message: "Déconnexion réussie."
      });
    });

  } catch (error) {
    console.error("Erreur logout :", error);
    res.status(500).json({
      error: "Erreur pendant la déconnexion."
    });
  }
});

app.get("/api/me", requireLogin, async (req, res) => {
  try {
    console.log("SESSION /api/me :", req.session.userId);
    console.log("ID DU COMPTE CONNECTÉ :", req.userId);
    console.log("TOKEN REÇU :", req.headers.authorization ? "OUI" : "NON");
   if (!req.userId) {
  return res.status(401).json({
    error: "Tu n'es pas connecté."
  });
}

   const result = await pool.query(
`SELECT id, username, kilo, classical_kilo, fatality_kilo, avatar, description, role
 FROM users
 WHERE id = $1`,
 [req.userId]
);
    if (!result.rows.length) {
      return res.status(401).json({
        error: "Compte introuvable."
      });
    }
    console.log(
  "COMPTE CONNECTÉ :",
  result.rows[0].username,
  "| ID :",
  result.rows[0].id
);

    res.json({
      user: result.rows[0]
    });

  } catch (error) {
    console.error("Erreur /api/me :", error);
    res.status(500).json({
      error: "Erreur lors du chargement du profil."
    });
  }
});
// HISTORIQUE KILO DU JOUEUR CONNECTÉ
app.get("/api/kilo-history", requireLogin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT mode, kilo, created_at
       FROM kilo_history
       WHERE user_id = $1
       ORDER BY created_at ASC, id ASC`,
      [req.userId]
    );

    res.json({
      history: result.rows
    });

  } catch (error) {
    console.error("Erreur historique KILO :", error);

    res.status(500).json({
      error: "Impossible de charger l'historique KILO."
    });
  }
});

app.post("/api/update-profile", requireLogin, async (req, res) => {
  try {
    const { avatar, description } = req.body;

   if (
  typeof avatar !== "string" ||
  avatar.length > 6500000 ||
  (
    avatar &&
    !(
      /^https?:\/\/\S+$/i.test(avatar) ||
      /^data:image\/(png|jpeg|webp|gif);base64,/i.test(avatar)
    )
  )
) {
  return res.status(400).json({
    error: "Photo invalide ou trop volumineuse."
  });
}

    if (
      typeof description !== "string" ||
      description.trim().split(/\s+/).filter(Boolean).length > 15
    ) {
      return res.status(400).json({
        error: "La description ne doit pas dépasser 15 mots."
      });
    }

    const result = await pool.query(
      `UPDATE users
       SET avatar = $1, description = $2
       WHERE id = $3
       RETURNING id, username, kilo, avatar, description`,
      [avatar.trim(), description.trim(), req.userId]
    );

    res.json({ user: result.rows[0] });

  } catch (error) {
    console.error("Erreur modification profil :", error);
    res.status(500).json({
      error: "Impossible de modifier le profil."
    });
  }
});
app.post("/api/change-username", requireLogin, async (req, res) => {
  try {
    const username = req.body.username;

    if (
      typeof username !== "string" ||
      !/^[a-zA-Z0-9_]{3,20}$/.test(username.trim())
    ) {
      return res.status(400).json({
        error: "Pseudo invalide : 3 à 20 caractères (lettres, chiffres et _)."
      });
    }

    const result = await pool.query(
      `UPDATE users
       SET username = $1
       WHERE id = $2
       RETURNING id, username, classical_kilo, fatality_kilo`,
      [username.trim(), req.userId]
    );

    res.json({ user: result.rows[0] });

  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "Ce pseudo est déjà utilisé."
      });
    }

    console.error(error);
    res.status(500).json({
      error: "Erreur du serveur."
    });
  }
});

app.post("/api/change-password", requireLogin, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (
      typeof newPassword !== "string" ||
      newPassword.length < 8 ||
      newPassword.length > 100
    ) {
      return res.status(400).json({
        error: "Le nouveau mot de passe doit contenir entre 8 et 100 caractères."
      });
    }

    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS has_password BOOLEAN DEFAULT TRUE");

    const result = await pool.query(
      "SELECT password_hash, has_password FROM users WHERE id = $1",
      [req.userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Compte introuvable." });
    }

    if (result.rows[0].has_password !== false) {
      if (typeof currentPassword !== "string" || !currentPassword) {
        return res.status(400).json({ error: "Entre ton mot de passe actuel." });
      }
      const valid = await bcrypt.compare(currentPassword, result.rows[0].password_hash);
      if (!valid) {
        return res.status(401).json({ error: "Mot de passe actuel incorrect." });
      }
    }

    const hash = await bcrypt.hash(newPassword, 12);

    await pool.query(
      "UPDATE users SET password_hash = $1, has_password = TRUE WHERE id = $2",
      [hash, req.userId]
    );

    res.json({ message: "Mot de passe enregistré avec succès !" });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Erreur du serveur." });
  }
});



/* NOUVELLE ROUTE DU CLASSEMENT */
// ===============================
// 💬 MESSAGES DES CLUBS
// ===============================



app.get("/api/leaderboard", requireLogin, async (req, res) => {
  try {
    const mode = req.query.mode === "fatality"
      ? "fatality"
      : "classical";

    const kiloColumn = mode === "fatality"
      ? "fatality_kilo"
      : "classical_kilo";

    const result = await pool.query(
      `SELECT id, username, ${kiloColumn} AS kilo
       FROM users
       ORDER BY ${kiloColumn} DESC, username ASC
       LIMIT 50`
    );

    res.json({
      mode,
      leaderboard: result.rows
    });

  } catch (error) {
    console.error("Erreur classement :", error);
    res.status(500).json({
      error: "Impossible de charger le classement."
    });
  }
});

app.get("/api/search-player", requireLogin, async (req, res) => {
  try {
    const username = String(req.query.username || "").trim();

    if (username.length < 3 || username.length > 20) {
      return res.status(400).json({
        error: "Le pseudo doit contenir entre 3 et 20 caractères."
      });
    }

    const result = await pool.query(
      `SELECT
   u.id,
   u.username,
   u.classical_kilo,
   u.fatality_kilo,
   u.avatar,
   u.description,
   (
     SELECT COUNT(*) + 1
     FROM users other
     WHERE other.classical_kilo > u.classical_kilo
        OR (
          other.classical_kilo = u.classical_kilo
          AND other.username < u.username
        )
   ) AS classical_rank,
   (
     SELECT COUNT(*) + 1
     FROM users other
     WHERE other.fatality_kilo > u.fatality_kilo
        OR (
          other.fatality_kilo = u.fatality_kilo
          AND other.username < u.username
        )
   ) AS fatality_rank
 FROM users u
 WHERE LOWER(u.username) = LOWER($1)
 LIMIT 1`,
      [username]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: "Aucun joueur trouvé avec ce pseudo."
      });
    }

    res.json({
      player: result.rows[0]
    });

  } catch (error) {
    console.error("Erreur recherche joueur :", error);
    res.status(500).json({
      error: "Impossible de rechercher ce joueur."
    });
  }
});


// RECHERCHER UN JOUEUR PAR PSEUDO
app.get("/api/players/search/:username", requireLogin, async (req, res) => {
  try {
    const username = (req.params.username || "").trim();

    if (!username) {
      return res.status(400).json({ error: "Pseudo requis." });
    }

    const result = await pool.query(
      `SELECT id, username, avatar, description, classical_kilo, fatality_kilo
       FROM users
       WHERE LOWER(username) = LOWER($1)
       LIMIT 1`,
      [username]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Aucun joueur trouvé avec ce pseudo." });
    }

    res.json({ player: result.rows[0] });
  } catch (error) {
    console.error("Erreur recherche joueur :", error);
    res.status(500).json({ error: "Erreur lors de la recherche du joueur." });
  }
});


app.get("/api/players/:id", requireLogin, async (req, res) => {
  try {
    const playerId = Number(req.params.id);

   const playerResult = await pool.query(
`SELECT
   u.id,
   u.username,
   u.kilo,
   u.classical_kilo,
   u.fatality_kilo,
   u.avatar,
   u.description,

   (
     SELECT COUNT(*) + 1
     FROM users other
     WHERE other.classical_kilo > u.classical_kilo
        OR (
          other.classical_kilo = u.classical_kilo
          AND other.username < u.username
        )
   ) AS classical_rank,

   (
     SELECT COUNT(*) + 1
     FROM users other
     WHERE other.fatality_kilo > u.fatality_kilo
        OR (
          other.fatality_kilo = u.fatality_kilo
          AND other.username < u.username
        )
   ) AS fatality_rank

 FROM users u
 WHERE u.id = $1`,
 [playerId]
);

    if (playerResult.rows.length === 0) {
      return res.status(404).json({
        error: "Joueur introuvable."
      });
    }

    const historyResult = await pool.query(
      `SELECT
         m.id,
         m.status,
         m.mode,
         m.history,
         m.winner,
         m.settled_at,
         m.kilo_change,
m.player1,
m.player2,
         CASE
           WHEN m.player1 = $1 THEN u2.username
           ELSE u1.username
         END AS opponent,
         CASE
           WHEN m.winner IS NULL THEN 'NUL'
           WHEN m.winner = $1 THEN 'VICTOIRE'
           ELSE 'DÉFAITE'
         END AS result
       FROM matches m
       JOIN users u1 ON u1.id = m.player1
       JOIN users u2 ON u2.id = m.player2
       WHERE (m.player1 = $1 OR m.player2 = $1)
         AND m.status = 'finished'
       ORDER BY m.settled_at DESC
       LIMIT 20`,
      [playerId]
    );

    res.json({
      player: playerResult.rows[0],
      history: historyResult.rows
    });

  } catch (error) {
    console.error("Erreur profil joueur :", error);
    res.status(500).json({
      error: "Impossible de charger le profil."
    });
  }
});

app.post("/api/clubs", requireLogin, async (req, res) => {
  try {
    const { name, description, emblem } = req.body;

    if (
      typeof name !== "string" ||
      name.trim().length < 3 ||
      name.trim().length > 30
    ) {
      return res.status(400).json({
        error: "Le nom du club doit contenir entre 3 et 30 caractères."
      });
    }

    if (
      description !== undefined &&
      (typeof description !== "string" || description.length > 300)
    ) {
      return res.status(400).json({
        error: "La description ne doit pas dépasser 300 caractères."
      });
    }

    const result = await pool.query(
      `INSERT INTO clubs (name, description, emblem, owner_id)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [
        name.trim(),
        description || "",
        typeof emblem === "string" ? emblem.slice(0, 10) : "♟️",
        req.userId
      ]
    );

    await pool.query(
      `INSERT INTO club_members (club_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [result.rows[0].id, req.userId]
    );

    res.status(201).json({
      message: "Club créé avec succès !",
      club: result.rows[0]
    });

  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "Ce nom de club est déjà utilisé."
      });
    }

    console.error("Erreur création club :", error);
    res.status(500).json({
      error: "Impossible de créer le club."
    });
  }
});

app.get("/api/clubs", requireLogin, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        c.id,
        c.name,
        c.description,
        c.emblem,
        c.owner_id,
        u.username AS owner_name,
        COUNT(cm.user_id)::INTEGER AS member_count,
        EXISTS (
          SELECT 1
          FROM club_members mine
          WHERE mine.club_id = c.id
          AND mine.user_id = $1
        ) AS is_member
      FROM clubs c
      JOIN users u ON u.id = c.owner_id
      LEFT JOIN club_members cm ON cm.club_id = c.id
      GROUP BY c.id, u.username
      ORDER BY member_count DESC, c.created_at DESC
    `, [req.userId]);

    res.json({ clubs: result.rows });

  } catch (error) {
    console.error("Erreur chargement clubs :", error);
    res.status(500).json({
      error: "Impossible de charger les clubs."
    });
  }
});

app.post("/api/clubs/:id/join", requireLogin, async (req, res) => {
  try {
    const clubId = Number(req.params.id);

    if (!Number.isInteger(clubId) || clubId <= 0) {
      return res.status(400).json({ error: "Club invalide." });
    }

    const club = await pool.query(
      "SELECT id FROM clubs WHERE id = $1",
      [clubId]
    );

    if (!club.rows.length) {
      return res.status(404).json({ error: "Club introuvable." });
    }

    await pool.query(
      `INSERT INTO club_members (club_id, user_id, role)
       VALUES ($1, $2, 'member')
       ON CONFLICT (club_id, user_id) DO NOTHING`,
      [clubId, req.userId]
    );

    res.json({ message: "Tu as rejoint le club !" });

  } catch (error) {
    console.error("Erreur rejoindre club :", error);
    res.status(500).json({
      error: "Impossible de rejoindre ce club."
    });
  }
});

// RÉCUPÉRER LES MESSAGES D'UN CLUB

app.get("/api/clubs/:id/messages", requireLogin, async (req, res) => {
  try {
    const clubId = Number(req.params.id);

    if (!Number.isInteger(clubId) || clubId <= 0) {
      return res.status(400).json({ error: "Club invalide." });
    }

    const membership = await pool.query(
      `SELECT 1 FROM club_members
       WHERE club_id = $1 AND user_id = $2`,
      [clubId, req.userId]
    );

    if (!membership.rows.length) {
      return res.status(403).json({
        error: "Tu dois être membre de ce club pour voir son chat."
      });
    }

    const result = await pool.query(
      `SELECT * FROM (
         SELECT
           m.id,
           m.content,
           m.created_at,
           u.username
         FROM club_messages m
         JOIN users u ON u.id = m.user_id
         WHERE m.club_id = $1
         ORDER BY m.created_at DESC
         LIMIT 100
       ) recent
       ORDER BY created_at ASC`,
      [clubId]
    );

    res.json({ messages: result.rows });

  } catch (error) {
    console.error("Erreur chargement chat club :", error);
    res.status(500).json({
      error: "Impossible de charger les messages."
    });
  }
});


// ENVOYER UN MESSAGE DANS UN CLUB
async function notifyMentionedUsers(text, senderId, contextLabel) {
  if (!text || typeof text !== "string") return;

  // Repère tous les @PSEUDO (ex: @FOUAD_THE_POOF)
  const matches = [...text.matchAll(/@([a-zA-Z0-9_-]{2,25})/g)];
  if (!matches.length) return;

  const uniqueUsernames = [...new Set(matches.map(m => m[1]))];

  try {
    const senderRes = await pool.query("SELECT username FROM users WHERE id = $1", [senderId]);
    const senderName = senderRes.rows[0]?.username || "Un joueur";

    for (const targetUsername of uniqueUsernames) {
      if (targetUsername.toLowerCase() === senderName.toLowerCase()) continue;

      const userRes = await pool.query(
        "SELECT id, username FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1",
        [targetUsername]
      );
      if (!userRes.rows.length) continue;

      const targetUserId = String(userRes.rows[0].id);

      // Recherche tous les sockets connectés de ce joueur dans socketUsers
      for (const [sockId, connectedUserId] of socketUsers.entries()) {
        if (String(connectedUserId) === targetUserId) {
          const targetSocket = io.sockets.sockets.get(sockId);
          if (targetSocket && targetSocket.connected) {
            targetSocket.emit("mention-notification", {
              from: senderName,
              context: contextLabel,
              excerpt: text.slice(0, 90)
            });
          }
        }
      }
    }
  } catch (err) {
    console.error("Erreur notification mention :", err);
  }
}



app.post("/api/clubs/:id/messages", requireLogin, async (req, res) => {
  try {
    const clubId = Number(req.params.id);
    const content = String(req.body.content || "").trim();

    if (!Number.isInteger(clubId) || clubId <= 0) {
      return res.status(400).json({ error: "Club invalide." });
    }

    if (!content || content.length > 1000) {
      return res.status(400).json({
        error: "Le message doit contenir entre 1 et 1000 caractères."
      });
    }

    const membership = await pool.query(
      `SELECT 1 FROM club_members
       WHERE club_id = $1 AND user_id = $2`,
      [clubId, req.userId]
    );

    if (!membership.rows.length) {
      return res.status(403).json({
        error: "Tu dois être membre de ce club pour écrire."
      });
    }

    const result = await pool.query(
      `INSERT INTO club_messages (club_id, user_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, content, created_at`,
      [clubId, req.userId, content]
    );

      const userResult = await pool.query(
      "SELECT username FROM users WHERE id = $1",
      [req.userId]
    );
    const clubInfo = await pool.query("SELECT name FROM clubs WHERE id = $1", [clubId]);
    const clubName = clubInfo.rows[0]?.name || "un club";
    await notifyMentionedUsers(content, req.userId, `dans le club ${clubName}`);


    res.json({
      message: "Message envoyé !",
      messageData: {
        ...result.rows[0],
        username: userResult.rows[0]?.username || "Joueur"
      }
    });

  } catch (error) {
    console.error("Erreur envoi message club :", error);
    res.status(500).json({
      error: "Impossible d'envoyer le message."
    });
  }
});

app.delete("/api/clubs/:id/leave", requireLogin, async (req, res) => {
  try {
    const clubId = Number(req.params.id);

    if (!Number.isInteger(clubId) || clubId <= 0) {
      return res.status(400).json({ error: "Club invalide." });
    }

    const result = await pool.query(
      `DELETE FROM club_members
       WHERE club_id = $1
       AND user_id = $2
       AND role <> 'owner'
       RETURNING id`,
      [clubId, req.userId]
    );

    if (!result.rows.length) {
      return res.status(400).json({
        error: "Tu n'es pas membre ou tu es propriétaire du club."
      });
    }

    res.json({ message: "Tu as quitté le club." });

  } catch (error) {
    console.error("Erreur quitter club :", error);
    res.status(500).json({
      error: "Impossible de quitter le club."
    });
  }
});
app.get("/api/clubs/:id/members", requireLogin, async (req, res) => {
  try {
    const clubId = Number(req.params.id);

    if (!Number.isInteger(clubId) || clubId <= 0) {
      return res.status(400).json({ error: "Club invalide." });
    }

    const membership = await pool.query(
      `SELECT id FROM club_members
       WHERE club_id = $1 AND user_id = $2`,
      [clubId, req.userId]
    );

    if (!membership.rows.length) {
      return res.status(403).json({
        error: "Tu dois rejoindre ce club pour voir ses membres."
      });
    }

    const result = await pool.query(
      `SELECT u.id, u.username, cm.role, cm.joined_at
       FROM club_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.club_id = $1
       ORDER BY
         CASE cm.role
           WHEN 'owner' THEN 1
           WHEN 'admin' THEN 2
           ELSE 3
         END,
         cm.joined_at ASC`,
      [clubId]
    );

    res.json({ members: result.rows });

  } catch (error) {
    console.error("Erreur membres club :", error);
    res.status(500).json({
      error: "Impossible de charger les membres."
    });
  }
});



/* =====================================================
   MESSAGES PRIVÉS
   ===================================================== */

app.post("/api/messages", requireLogin, async (req, res) => {
  try {
    const receiverId = Number(req.body.receiverId);
    const content = req.body.content;

    if (
      !Number.isInteger(receiverId) ||
      receiverId <= 0 ||
   receiverId === Number(req.userId) ||
      typeof content !== "string" ||
      !content.trim() ||
      content.trim().length > 1000
    ) {
      return res.status(400).json({
        error: "Message invalide."
      });
    }

 
    const result = await pool.query(
      `INSERT INTO private_messages
       (sender_id, receiver_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, sender_id, receiver_id, content, created_at`,
      [
      Number(req.userId),
        receiverId,
        content.trim()
      ]
    );
    await notifyMentionedUsers(content.trim(), req.userId, "en message privé");

    res.status(201).json({
      message: result.rows[0]
    });

  } catch (error) {
    console.error("Erreur envoi DM :", error);

    res.status(500).json({
      error: "Impossible d'envoyer le message."
    });
  }
});
app.get("/api/messages/:friendId", requireLogin, async (req, res) => {
  try {
    const userId = Number(req.userId);
    const friendId = Number(req.params.friendId);

    if (
      !Number.isInteger(friendId) ||
      friendId <= 0 ||
      friendId === userId
    ) {
      return res.status(400).json({
        error: "Joueur invalide."
      });
    }

  

    const result = await pool.query(
      `SELECT id, sender_id, receiver_id, content, created_at
       FROM private_messages
       WHERE
         (sender_id = $1 AND receiver_id = $2)
         OR
         (sender_id = $2 AND receiver_id = $1)
       ORDER BY created_at ASC, id ASC
       LIMIT 200`,
      [userId, friendId]
    );

    res.json({
      messages: result.rows
    });

  } catch (error) {
    console.error("Erreur lecture DM :", error);

    res.status(500).json({
      error: "Impossible de charger la conversation."
    });
  }
});

app.get("/api/inbox", requireLogin, async (req, res) => {
  try {
    const userId = Number(req.userId);

    const result = await pool.query(
      `SELECT DISTINCT ON (u.id)
         u.id AS sender_id,
         u.username,
         pm.content,
         pm.created_at
       FROM private_messages pm
       JOIN users u ON u.id = pm.sender_id
       WHERE pm.receiver_id = $1
       ORDER BY u.id, pm.created_at DESC, pm.id DESC`,
      [userId]
    );

    res.json({
      messages: result.rows
    });

  } catch (error) {
    console.error("Erreur boîte de réception :", error);

    res.status(500).json({
      error: "Impossible de charger la boîte de réception."
    });
  }
});

/* =====================================================
   CARTES UNO CÔTÉ SERVEUR
   ===================================================== */

function makeDeck(mode = "classical") {
  const deck = [];
  const fatality = mode === "fatality";

  for (const color of COLORS) {
    for (let n = 0; n <= 9; n++) {
      deck.push({ value: String(n), color });
    }

 const specialCards = fatality
  ? ["+2", "+6", "↔", "PASSE"]
  : ["+2", "↔", "PASSE"];
    for (const value of specialCards) {
      deck.push({ value, color });
    }
  }

 for (let i = 0; i < 4; i++) {
  deck.push({ value: "JOKER", color: "joker" });
  deck.push({ value: "+4", color: "joker" });

  if (fatality) {
    deck.push({ value: "+10", color: "joker" });
  }
}
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  return deck;
}
function drawCard(match) {
  if (match.deck.length === 0) {
    match.deck = makeDeck(match.mode);
  }

  return match.deck.pop();
}

function cardMatches(card, match) {
  if (!card || !match || !match.discard) return false;
  // En mode FATALITY, les cartes +4 et +10 peuvent toujours être jouées
  if (match.mode === "fatality" && (card.value === "+4" || card.value === "+10")) {
    return true;
  }
  return (
    card.color === "joker" ||
    card.color === match.activeColor ||
    card.value === match.discard.value
  );
}

function allowedPiece(card, piece, mode = "classical") {
  if (!card) return false;
  // En mode FATALITY, les cartes +4 et +10 autorisent toutes les pièces
  if (mode === "fatality" && (card.value === "+4" || card.value === "+10")) {
    return true;
  }
  if (card.color === "joker") return true;
  if (card.color === "rouge") return piece === "r" || piece === "q";
  if (card.color === "bleu") return piece === "n";
  if (card.color === "vert") return piece === "b";
  if (card.color === "jaune") return piece === "p";
  return false;
}


function bestColorFor(cards) {
  const counts = {
    rouge: 0,
    jaune: 0,
    vert: 0,
    bleu: 0
  };

  for (const card of cards) {
    if (counts[card.color] !== undefined) {
      counts[card.color]++;
    }
  }

  let best = "rouge";

  for (const color of COLORS) {
    if (counts[color] > counts[best]) best = color;
  }

  return best;
}


function hasPlayableAction(match, side) {
  const cards = match.hands[side];

  if (match.chess.turn() !== side) return false;

  const moves = match.chess.moves({ verbose: true });
console.log("CARTES ET DÉFENSES :", {
  side,
  activeColor: match.activeColor,
  discard: match.discard,
  cards: cards.map(card => ({
    value: card.value,
    color: card.color,
    matches: cardMatches(card, match)
  })),
  moves: moves.map(move => ({
    from: move.from,
    to: move.to,
    piece: move.piece
  }))
});
  return cards.some(card => {
    if (!cardMatches(card, match)) return false;

    return moves.some(move => {
      if (!allowedPiece(card, move.piece)) return false;

      const playedMove = match.chess.move({
        from: move.from,
        to: move.to,
        promotion: "q"
      });

      if (!playedMove) return false;

      const kingSafe = !match.chess.isCheck();

      match.chess.undo();

      return kingSafe;
    });
  });
}

function hasUnoLegalDefense(match, side) {

  // Pas d'échec : pas de mat UNO
  if (!match.chess.isCheck()) return true;

  // Si ce n'est pas le tour du joueur, ne pas déclarer mat
  if (match.chess.turn() !== side) return true;

  // Vérifier s'il possède une défense autorisée par ses cartes
  return hasPlayableAction(match, side);
}
function passChessTurn(match, nextSide) {
  const fen = match.chess.fen();
  const fields = fen.split(" ");

  console.log("AVANT PASSAGE :", {
    fen,
    nextSide,
    currentTurn: fields[1]
  });

  if (fields[1] === nextSide) return true;

  fields[3] = "-";

  if (fields[1] === "b" && nextSide === "w") {
    fields[5] = String(Number(fields[5]) + 1);
  }

  fields[1] = nextSide;

  const newFen = fields.join(" ");
  const result = match.chess.load(newFen);

  console.log("RÉSULTAT PASSAGE :", {
    newFen,
    result,
    finalFen: match.chess.fen()
  });

return match.chess.turn() === nextSide;
}

/* =====================================================
   ÉTAT DE PARTIE ET SYNCHRONISATION
   ===================================================== */


function publicState(match, userId) {
  const side = String(userId) === String(match.whiteUser)
    ? "w"
    : "b";

  const opponentSide = side === "w" ? "b" : "w";

  return {
    matchId: match.id,
    mode: match.mode,
    history: match.history || [],
    fen: match.chess.fen(),
    color: side === "w" ? "white" : "black",
    turn: match.chess.turn(),
    yourTurn: match.chess.turn() === side,
    hand: match.hands[side],
    opponentCardCount: match.hands[opponentSide].length,
    discard: match.discard,
    activeColor: match.activeColor,
    finished: match.finished
  };
}

function sendStates(room, match) {
  for (const socketId of match.players) {
    const socket = io.sockets.sockets.get(socketId);
    if (!socket) continue;

    const userId = socketUsers.get(socketId);

    socket.emit(
      "online-state",
      publicState(match, userId)
    );
  }
}

function createMatchState(id, whiteUser, blackUser, mode = "classical") {
  const match = {
    id,
    mode,
    chess: new Chess(),
    deck: makeDeck(mode),
    hands: { w: [], b: [] },
    discard: null,
    activeColor: "rouge",
    whiteUser,
    blackUser,
    players: [],
    finished: false
  };

const startingCards = mode === "fatality" ? 15 : 7;
for (let i = 0; i < startingCards; i++) {
  match.hands.w.push(drawCard(match));
  match.hands.b.push(drawCard(match));
}

  match.discard = drawCard(match);

 while (
  match.discard.value === "JOKER" ||
  match.discard.value === "+4" ||
  match.discard.value === "+10"
) {
    match.deck.push(match.discard);
    match.discard = drawCard(match);
  }

  match.activeColor = match.discard.color;

  return match;
}

/* =====================================================
   FIN DE PARTIE
   ===================================================== */


async function finishOnlineMatch(room, match, winnerId) {
  if (match.finished || match.finishing) return;

  match.finishing = true;

  try {
    const history = match.history || [];

    // Une partie avec un invité ne modifie aucun KILO
    if (match.hasGuest) {
      match.finished = true;

      io.to(room).emit("online-finished", {
        draw: winnerId === null,
        kiloAwarded: false,
        winnerId: winnerId === null ? null : winnerId,
        message: winnerId === null
          ? "Match nul ! Aucun KILO attribué."
          : "Partie terminée ! Aucun KILO attribué en mode invité."
      });

      return;
    }
      if (match.challengeBet && match.challengeBet > 0 && winnerId && !match.hasGuest) {
    const loserId = String(winnerId) === String(match.whiteUser) ? match.blackUser : match.whiteUser;
    await pool.query("UPDATE users SET kilo = GREATEST(0, kilo - $1) WHERE id = $2", [match.challengeBet, loserId]);
    await pool.query("UPDATE users SET kilo = kilo + $1 WHERE id = $2", [match.challengeBet, winnerId]);
  }
        // --- ATTRIBUTION DES POINTS DE TOURNOI ARÈNE ---
    if (match.tournamentId && tournaments.has(match.tournamentId)) {
      const t = tournaments.get(match.tournamentId);
      const wPlayer = t.players.get(match.whiteUser);
      const bPlayer = t.players.get(match.blackUser);

      if (winnerId === null) {
        if (wPlayer) { wPlayer.points += 1; wPlayer.streak = 0; wPlayer.games += 1; }
        if (bPlayer) { bPlayer.points += 1; bPlayer.streak = 0; bPlayer.games += 1; }
      } else {
        const isWhiteWin = String(winnerId) === String(match.whiteUser);
        const winnerStats = isWhiteWin ? wPlayer : bPlayer;
        const loserStats = isWhiteWin ? bPlayer : wPlayer;

        if (winnerStats) {
          winnerStats.streak += 1;
          winnerStats.points += winnerStats.streak >= 2 ? 3 : 2;
          winnerStats.games += 1;
        }
        if (loserStats) {
          loserStats.streak = 0;
          loserStats.games += 1;
        }
      }
      io.emit("tournament-updated", getTournamentPayload(t));
    }
     // --- ATTRIBUTION DES POINTS DE TOURNOI INTER-CLUBS ---
    if (match.clubTournamentId && clubTournaments.has(match.clubTournamentId)) {
      const ct = clubTournaments.get(match.clubTournamentId);
      const wPlayer = ct.players.get(Number(match.whiteUser));
      const bPlayer = ct.players.get(Number(match.blackUser));

      if (winnerId === null) {
        if (wPlayer) {
          wPlayer.points += 1; wPlayer.streak = 0; wPlayer.games += 1;
          const c = ct.clubs.get(String(wPlayer.clubId));
          if (c) c.points += 1;
        }
        if (bPlayer) {
          bPlayer.points += 1; bPlayer.streak = 0; bPlayer.games += 1;
          const c = ct.clubs.get(String(bPlayer.clubId));
          if (c) c.points += 1;
        }
      } else {
        const isWhiteWin = Number(winnerId) === Number(match.whiteUser);
        const winnerStats = isWhiteWin ? wPlayer : bPlayer;
        const loserStats = isWhiteWin ? bPlayer : wPlayer;
        if (winnerStats) {
          winnerStats.streak += 1;
          const pts = winnerStats.streak >= 2 ? 3 : 2;
          winnerStats.points += pts;
          winnerStats.games += 1;
          const c = ct.clubs.get(String(winnerStats.clubId));
          if (c) c.points += pts;
        }
        if (loserStats) {
          loserStats.streak = 0;
          loserStats.games += 1;
        }
      }
      io.to(ct.id).emit("club-tournament-updated", serializeClubTournament(ct));
    }



    if (winnerId === null) {
      await finishDraw(match.id, history);

      match.finished = true;

      io.to(room).emit("online-finished", {
        draw: true,
        message: "Match nul ! Aucun KILO gagné ou perdu."
      });

      return;
    }

    const loserId =
      Number(winnerId) === Number(match.whiteUser)
        ? match.blackUser
        : match.whiteUser;

    const result = await settleMatch(
      match.id,
      winnerId,
      loserId,
      history
    );

    match.finished = true;

    io.to(room).emit("online-finished", {
      draw: false,
      winnerId: Number(winnerId),
      winnerGain: result.gain,
      loserLoss: result.loss
    });

  } catch (error) {
    match.finishing = false;
    console.error("Settlement error:", error);

    io.to(room).emit("online-finished", {
      draw: false,
      kiloAwarded: false,
      message: "Erreur lors de l'enregistrement du résultat."
    });
  }
}
   

/* =====================================================
   ACTIONS DE PARTIE VALIDÉES
   ===================================================== */

function evaluateOnlinePosition(match) {
  const chess = match.chess;

  if (chess.isCheckmate()) {
    return chess.turn() === "b" ? -100000 : 100000;
  }

  if (chess.isDraw() || chess.isStalemate()) return 0;

  let score = 0;

  const values = {
    p: 100,
    n: 320,
    b: 330,
    r: 500,
    q: 900,
    k: 0
  };

  const position = chess.board();

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = position[r][c];
      if (!piece) continue;

      const value = values[piece.type] || 0;
      score += piece.color === "b" ? value : -value;

      const centerBonus =
        (3.5 - Math.abs(3.5 - r)) +
        (3.5 - Math.abs(3.5 - c));

      score += piece.color === "b"
        ? centerBonus * 3
        : -centerBonus * 3;
    }
  }

  const whiteHand = match.hands.w || [];
  const blackHand = match.hands.b || [];

  score += (whiteHand.length - blackHand.length) * 65;

  score += blackHand.filter(c => c.color === "joker").length * 18;
  score -= whiteHand.filter(c => c.color === "joker").length * 18;

  return score;
}

async function handleOnlineAction(socket, data) {
  if (!data || typeof data.room !== "string") return;

  const match = activeRooms.get(data.room);

  if (!match || match.finished) return;
  if (!match.players.includes(socket.id)) return;

const userId = socketUsers.get(socket.id);

if (userId === undefined || userId === null) {
  socket.emit("game-error", {
    message: "Identité du joueur introuvable."
  });
  return;
}

let side;

if (String(userId) === String(match.whiteUser)) {
  side = "w";
} else if (String(userId) === String(match.blackUser)) {
  side = "b";
} else {
  socket.emit("game-error", {
    message: "Ce joueur ne participe pas à cette partie."
  });
  return;
}
  console.log("DIAGNOSTIC TOUR :", {
  room: data.room,
  userId,
  whiteUser: match.whiteUser,
  blackUser: match.blackUser,
  side,
  chessTurn: match.chess.turn()
});
  if (match.chess.turn() !== side) {
    socket.emit("game-error", {
      message: "Ce n'est pas ton tour."
    });
    return;
  }

  if (data.type === "draw") {
    if (hasPlayableAction(match, side)) {
      socket.emit("game-error", {
        message: "Tu as une carte jouable : tu dois la jouer."
      });
      return;
    }

    match.hands[side].push(drawCard(match));

    const nextSide = side === "w" ? "b" : "w";

    if (!passChessTurn(match, nextSide)) {
      socket.emit("game-error", {
        message: "Impossible de passer le tour."
      });
      return;
    }

    sendStates(data.room, match);
    return;
  }

  if (data.type !== "move") return;

  if (
    !Number.isInteger(data.cardIndex) ||
    data.cardIndex < 0 ||
    data.cardIndex >= match.hands[side].length ||
    typeof data.from !== "string" ||
    typeof data.to !== "string"
  ) {
    socket.emit("game-error", {
      message: "Action invalide."
    });
    return;
  }

  const card = match.hands[side][data.cardIndex];

  if (!cardMatches(card, match)) {
    socket.emit("game-error", {
      message: "Cette carte ne correspond pas à la carte défaussée."
    });
    return;
  }

  const piece = match.chess.get(data.from);

  if (!piece || piece.color !== side) {
    socket.emit("game-error", {
      message: "Cette pièce ne t'appartient pas."
    });
    return;
  }

  if (!allowedPiece(card, piece.type)) {
    socket.emit("game-error", {
      message: "Cette carte ne permet pas de déplacer cette pièce."
    });
    return;
  }

  const legalMoves = match.chess.moves({
    square: data.from,
    verbose: true
  });

  if (!legalMoves.some(move => move.to === data.to)) {
    socket.emit("game-error", {
      message: "Déplacement illégal."
    });
    return;
  }

const beforeFen = match.chess.fen();
const beforeScore = evaluateOnlinePosition(match);

const move = match.chess.move({
  from: data.from,
  to: data.to,
  promotion: "q"
});

if (!move) {
  socket.emit("game-error", {
    message: "Déplacement impossible."
  });
  return;
}




match.hands[side].splice(data.cardIndex, 1);
match.discard = card;


  const opponentSide = side === "w" ? "b" : "w";
if (match.mode === "fatality") {
  console.log("MODE FATALITY ACTIF");
}
 
const penaltyCards = {
  "+2": 2,
  "+4": 4,
  "+6": 6,
  "+10": 10
};

const penalty = penaltyCards[card.value] || 0;

if (penalty > 0) {
  for (let i = 0; i < penalty; i++) {
    match.hands[opponentSide].push(drawCard(match));
  }
}

if (
  card.value === "PASSE" &&
  match.hands[opponentSide].length > 0
) {
  match.hands[opponentSide].splice(0, 1);
}

if (card.value === "↔" || card.color === "joker") {
  match.activeColor = bestColorFor(match.hands[side]);
} else {
  match.activeColor = card.color;
}

const afterScore = evaluateOnlinePosition(match);

const beforeAdvantage = side === "b" ? beforeScore : -beforeScore;
const afterAdvantage = side === "b" ? afterScore : -afterScore;
const change = afterAdvantage - beforeAdvantage;

const precision = Math.max(0, Math.min(100,
  80 + Math.max(-20, Math.min(20, change / 25))
));

const risky =
  !!move.captured ||
  move.san.includes("+") ||
  penalty > 0 ||
  card.value === "PASSE" ||
  card.value === "JOKER";

let category;

if (change >= 250) {
  category = "brilliant";
} else if (change >= 80) {
  category = "excellent";
} else if (risky && change >= -180) {
  category = "gambling";
} else if (change >= -30) {
  category = "good";
} else if (change >= -100) {
  category = "inaccuracy";
} else if (change >= -250) {
  category = "error";
} else {
  category = "blunder";
}

if (!Array.isArray(match.history)) {
  match.history = [];
}

const number = Math.floor(match.history.length / 2) + 1;

match.history.push({
  ply: match.history.length,
  number,
  side,
  san: move.san,
  from: move.from,
  to: move.to,
  piece: move.piece,
  captured: move.captured || null,
  card: card.value,
  color: card.color,
  uno: card.value,
  category,
  precision,
  change,
  beforeScore,
  afterScore,
  explanation: "Évaluation estimée de la position.",
  beforeFen,
  afterFen: match.chess.fen()
});

if (match.hands[side].length === 0) {
  sendStates(data.room, match);
  await finishOnlineMatch(data.room, match, userId);
  return;
}


 /* ÉCHEC ET MAT CLASSIQUE OU ÉCHEC ET MAT UNO */

console.log("DIAGNOSTIC FIN DE PARTIE :", {
  chessCheck: match.chess.isCheck(),
  chessCheckmate: match.chess.isCheckmate(),
  chessTurn: match.chess.turn(),
  opponentSide,
  opponentCards: match.hands[opponentSide].length,
  opponentHasDefense: hasUnoLegalDefense(match, opponentSide)
});

if (match.chess.isCheckmate() || !hasUnoLegalDefense(match, opponentSide)) {
  console.log("VICTOIRE DÉCLARÉE PAR LE BLOC ÉCHEC ET MAT");
  sendStates(data.room, match);
  await finishOnlineMatch(data.room, match, userId);
  return;
}

  if (
    match.chess.isDraw() ||
    match.chess.isStalemate()
  ) {
    await finishOnlineMatch(data.room, match, null);
    return;
  }



  sendStates(data.room, match);
}

/* =====================================================
   SOCKET.IO
   ===================================================== */

io.engine.use(sessionMiddleware);
// =====================================================
// DÉFIS DIRECTS ENTRE JOUEURS
// =====================================================

const pendingChallenges = new Map();
// =====================================================
// SYSTÈME DE TOURNOIS ARÈNE (STYLE CHESS.COM)
// =====================================================
const tournaments = new Map();

function ensureDefaultTournaments() {
  const defaultList = [
    {
      id: "arena-classical-rapid-24h",
      title: "UNO.CHESS 10+0 Rapide • Marathon 24h",
      mode: "classical",
      startHour: "09:00",
      timeControlLabel: "10 min",
      durationLabel: "24 h",
      durationMs: 24 * 60 * 60 * 1000
    },
    {
      id: "arena-fatality-bullet-24h",
      title: "🔥 Fatality Chaos 1+1 Bullet Festival",
      mode: "fatality",
      startHour: "10:00",
      timeControlLabel: "1 + 1",
      durationLabel: "24 h",
      durationMs: 24 * 60 * 60 * 1000
    },
    {
      id: "arena-classical-blitz-3",
      title: "3 + 0 Blitz Classical Arena",
      mode: "classical",
      startHour: "12:00",
      timeControlLabel: "3 min",
      durationLabel: "2 h",
      durationMs: 2 * 60 * 60 * 1000
    },
    {
      id: "arena-fatality-rapid-10",
      title: "🔥 10 + 0 Fatality Rapid Arena",
      mode: "fatality",
      startHour: "14:00",
      timeControlLabel: "10 min",
      durationLabel: "2 h",
      durationMs: 2 * 60 * 60 * 1000
    },
    {
      id: "arena-classical-rapid-10",
      title: "10 + 0 Classical Rapid Arena",
      mode: "classical",
      startHour: "16:00",
      timeControlLabel: "10 min",
      durationLabel: "2 h",
      durationMs: 2 * 60 * 60 * 1000
    },
    {
      id: "arena-fatality-blitz-5",
      title: "🔥 5 + 0 Fatality Blitz Explosion",
      mode: "fatality",
      startHour: "18:00",
      timeControlLabel: "5 min",
      durationLabel: "3 h",
      durationMs: 3 * 60 * 60 * 1000
    },
    {
      id: "arena-classical-beginner",
      title: "15 + 10 Rapide (≤1199 KILO) Arène Espoirs",
      mode: "classical",
      startHour: "20:00",
      timeControlLabel: "15 + 10",
      durationLabel: "3 h",
      durationMs: 3 * 60 * 60 * 1000
    },
    {
      id: "arena-grand-prix-nocturne",
      title: "👑 Grand Prix Nocturne UNO.CHESS (Doubles KILO)",
      mode: "classical",
      startHour: "22:00",
      timeControlLabel: "5 + 3",
      durationLabel: "4 h",
      durationMs: 4 * 60 * 60 * 1000
    }
  ];

  for (const cfg of defaultList) {
    if (!tournaments.has(cfg.id)) {
      tournaments.set(cfg.id, {
        ...cfg,
        status: "live",
        endsAt: Date.now() + (cfg.initialRemainingMs || cfg.durationMs),
        players: new Map(),
        queue: []
      });
    }
  }
}
ensureDefaultTournaments();

// Renouvelle automatiquement les arènes et récompense le Top 3 en KILO
// TERMINE AUTOMATIQUEMENT LES TOURNOIS
setInterval(() => {
  for (const t of tournaments.values()) {
    if (t.status === "ended" || Date.now() < t.endsAt) {
      continue;
    }

    // Le tournoi est définitivement terminé
    t.status = "ended";

    // Vider la file d'attente, mais conserver le classement
    t.queue = [];

    // Récompenser le Top 3 une seule fois
    const ranking = [...t.players.entries()]
      .sort((a, b) => b[1].points - a[1].points);

    const prizes = [100, 50, 25];

    ranking.slice(0, 3).forEach(([uid, player], index) => {
      if (player.points > 0) {
        pool.query(
          "UPDATE users SET kilo = kilo + $1 WHERE id = $2",
          [prizes[index], uid]
        ).catch(console.error);
      }
    });

    io.emit("tournament-updated", getTournamentPayload(t));
  }
}, 1000);

function getTournamentPayload(t) {
  const leaderboard = [...t.players.entries()]
    .map(([id, p]) => ({ id, ...p }))
    .sort((a, b) => b.points - a.points || b.streak - a.streak);
  const playerNames = leaderboard.map(p => p.username);
 return {
  id: t.id,
  title: t.title,
  mode: t.mode,
  status: t.status,
    startHour: t.startHour,
    timeControlLabel: t.timeControlLabel,
    durationLabel: t.durationLabel,
    endsAt: t.endsAt,
    playerCount: t.players.size,
    playerNames,
    leaderboard
  };
}

 // =====================================================
// PUBLICATIONS DE CLUBS (STYLE CHESS.COM)
// =====================================================
const clubPostsReady = pool.query(`
  CREATE TABLE IF NOT EXISTS club_posts (
    id SERIAL PRIMARY KEY,
    club_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    likes INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS club_post_comments (
    id SERIAL PRIMARY KEY,
    post_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
  );
`);

// 1. Lire toutes les publications d'un club (avec leurs commentaires)
app.get("/api/clubs/:clubId/posts", requireLogin, async (req, res) => {
  try {
    await clubPostsReady;
    const clubId = Number(req.params.clubId);
    const postsRes = await pool.query(
      `SELECT p.id, p.title, p.content, p.likes, p.created_at, u.username AS author_username
       FROM club_posts p
       JOIN users u ON u.id = p.author_id
       WHERE p.club_id = $1
       ORDER BY p.created_at DESC
       LIMIT 30`,
      [clubId]
    );
    const postIds = postsRes.rows.map(p => p.id);
    let commentsByPost = {};
    if (postIds.length > 0) {
      const commRes = await pool.query(
        `SELECT c.id, c.post_id, c.content, c.created_at, u.username AS author_username
         FROM club_post_comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.post_id = ANY($1::int[])
         ORDER BY c.created_at ASC`,
        [postIds]
      );
      commRes.rows.forEach(c => {
        if (!commentsByPost[c.post_id]) commentsByPost[c.post_id] = [];
        commentsByPost[c.post_id].push(c);
      });
    }
    const posts = postsRes.rows.map(p => ({ ...p, comments: commentsByPost[p.id] || [] }));
    res.json({ posts });
  } catch (err) {
    console.error("Erreur GET /api/clubs/:clubId/posts:", err);
    res.status(500).json({ error: "Impossible de charger les publications." });
  }
});

// 2. Créer une nouvelle publication dans un club
app.post("/api/clubs/:clubId/posts", requireLogin, async (req, res) => {
  try {
    await clubPostsReady;
    const clubId = Number(req.params.clubId);
    const title = String(req.body.title || "").trim().slice(0, 100);
    const content = String(req.body.content || "").trim().slice(0, 1500);
    if (!title || !content) return res.status(400).json({ error: "Titre et contenu requis." });

    const mem = await pool.query(
      "SELECT 1 FROM club_members WHERE club_id = $1 AND user_id = $2",
      [clubId, req.userId]
    );
    if (!mem.rows.length) return res.status(403).json({ error: "Rejoins le club pour publier." });

    await pool.query(
      "INSERT INTO club_posts (club_id, author_id, title, content) VALUES ($1, $2, $3, $4)",
      [clubId, req.userId, title, content]
    );
    const clubInfo = await pool.query("SELECT name FROM clubs WHERE id = $1", [clubId]);
const clubName = clubInfo.rows[0]?.name || "un club";
await notifyMentionedUsers(`${title} ${content}`, req.userId, `dans le forum du club ${clubName}`);

    res.json({ success: true });
  } catch (err) {
    console.error("Erreur POST /api/clubs/:clubId/posts:", err);
    res.status(500).json({ error: "Impossible de publier." });
  }
});

// 3. Liker une publication
app.post("/api/clubs/posts/:postId/like", requireLogin, async (req, res) => {
  try {
    await clubPostsReady;
    const postId = Number(req.params.postId);
    await pool.query("UPDATE club_posts SET likes = likes + 1 WHERE id = $1", [postId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Erreur like." });
  }
});

// 4. Commenter une publication
app.post("/api/clubs/posts/:postId/comments", requireLogin, async (req, res) => {
  try {
    await clubPostsReady;
    const postId = Number(req.params.postId);
    const content = String(req.body.content || "").trim().slice(0, 400);
    if (!content) return res.status(400).json({ error: "Commentaire vide." });

    await pool.query(
      "INSERT INTO club_post_comments (post_id, author_id, content) VALUES ($1, $2, $3)",
      [postId, req.userId, content]
    );
    await notifyMentionedUsers(content, req.userId, "dans un commentaire de club");
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Impossible d'ajouter le commentaire." });
  }
});

  // =====================================================
// PARAMÈTRES SOCIAUX : BLOCAGES & SIGNALEMENTS
// =====================================================
const reportsReady = pool.query(`
  CREATE TABLE IF NOT EXISTS social_reports (
    id SERIAL PRIMARY KEY,
    reporter_id INTEGER NOT NULL,
    target_type TEXT NOT NULL,
    target_name TEXT NOT NULL,
    reason TEXT NOT NULL,
    details TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
  )
`);

// 1. Liste des utilisateurs bloqués
app.get("/api/blocked-users", requireLogin, async (req, res) => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS blocked_users (
        blocker_id INTEGER NOT NULL,
        blocked_id INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (blocker_id, blocked_id)
      )
    `);
    const result = await pool.query(
      `SELECT u.id, u.username, u.avatar
       FROM blocked_users ub
       JOIN users u ON u.id = ub.blocked_id
       WHERE ub.blocker_id = $1
       ORDER BY u.username ASC`,
      [req.userId]
    );
    res.json({ blocked: result.rows });
  } catch (err) {
    console.error("Erreur GET /api/blocked-users:", err);
    res.status(500).json({ error: "Impossible de charger les utilisateurs bloqués." });
  }
});

// 2. Débloquer un utilisateur
app.post("/api/unblock-user", requireLogin, async (req, res) => {
  try {
    const targetId = Number(req.body.targetId);
    if (!targetId) return res.status(400).json({ error: "Joueur invalide." });
    await pool.query(
      `DELETE FROM blocked_users WHERE blocker_id = $1 AND blocked_id = $2`,
      [req.userId, targetId]
    );
    res.json({ success: true, message: "Utilisateur débloqué." });
  } catch (err) {
    console.error("Erreur POST /api/unblock-user:", err);
    res.status(500).json({ error: "Impossible de débloquer cet utilisateur." });
  }
});


// 3. Signaler un club ou un joueur
app.post("/api/social-report", requireLogin, async (req, res) => {
  try {
    await reportsReady;
    const { targetType, targetName, reason, details } = req.body;
    if (!["club", "player"].includes(targetType)) {
      return res.status(400).json({ error: "Type de signalement invalide." });
    }
    if (!targetName || !String(targetName).trim()) {
      return res.status(400).json({ error: "Indique le nom concerné." });
    }
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ error: "Choisis un motif de signalement." });
    }

    await pool.query(
      `INSERT INTO social_reports (reporter_id, target_type, target_name, reason, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        req.userId,
        targetType,
        String(targetName).trim().slice(0, 60),
        String(reason).trim().slice(0, 80),
        String(details || "").trim().slice(0, 500)
      ]
    );
    res.json({ success: true, message: "✅ Signalement envoyé à l'équipe de modération UNO.CHESS." });
  } catch (err) {
    console.error("Erreur POST /api/social-report:", err);
    res.status(500).json({ error: "Erreur lors de l'envoi du signalement." });
  }
});
// 4. Lire tous les signalements (réservé admin et propriétaire)
app.get("/api/admin/reports", requireLogin, requireAdmin, async (req, res) => {
  try {
    await reportsReady;
    await pool.query(`ALTER TABLE social_reports ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending'`);

    const result = await pool.query(`
      SELECT 
        r.id,
        r.reporter_id,
        COALESCE(u.username, 'Joueur') AS reporter_name,
        r.target_type,
        r.target_name,
        r.reason,
        r.details,
        COALESCE(r.status, 'pending') AS status,
        r.created_at
      FROM social_reports r
      LEFT JOIN users u ON u.id = r.reporter_id
      ORDER BY r.created_at DESC
      LIMIT 100
    `);

    res.json({ reports: result.rows });
  } catch (err) {
    console.error("Erreur GET /api/admin/reports:", err);
    res.status(500).json({ error: "Impossible de charger les signalements." });
  }
});

// 5. Marquer un signalement comme traité
app.post("/api/admin/resolve-report", requireLogin, requireAdmin, async (req, res) => {
  try {
    await reportsReady;
    await pool.query(`ALTER TABLE social_reports ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending'`);

    const reportId = Number(req.body.reportId);
    if (!Number.isInteger(reportId) || reportId <= 0) {
      return res.status(400).json({ error: "Signalement invalide." });
    }

    await pool.query(`UPDATE social_reports SET status = 'resolved' WHERE id = $1`, [reportId]);
    res.json({ success: true });
  } catch (err) {
    console.error("Erreur POST /api/admin/resolve-report:", err);
    res.status(500).json({ error: "Impossible de traiter le signalement." });
  }
});


io.on("connection", async socket => {
 
  // =====================================================
// TOURNOIS INTER-CLUBS (LIEN & QR CODE)
// =====================================================
const clubTournaments = new Map();

function serializeClubTournament(t) {
  const clubStandings = Array.from(t.clubs.values()).sort((a, b) => b.points - a.points);
  const playerStandings = Array.from(t.players.values()).sort((a, b) => b.points - a.points);
  return {
    id: t.id,
    title: t.title,
    mode: t.mode,
    endsAt: t.endsAt,
    clubStandings,
    playerStandings
  };
}
  let userId = null;
  let isGuest = false;
  let guestUsername = null;

  try {
    const authorization = socket.handshake.auth?.token;

    if (authorization) {
      await tokenTableReady;

      const tokenHash = crypto
        .createHash("sha256")
        .update(authorization)
        .digest("hex");

      // Vérifier d'abord un compte normal
      const result = await pool.query(
        `SELECT user_id
         FROM auth_tokens
         WHERE token_hash = $1
         AND expires_at > NOW()`,
        [tokenHash]
      );

      if (result.rows.length) {
        userId = result.rows[0].user_id;
      } else {
        // Vérifier ensuite une session invitée
        const guest = guestTokens.get(tokenHash);

        if (guest && guest.expiresAt > Date.now()) {
          userId = guest.guestId;
          isGuest = true;
          guestUsername = guest.username;
        }
      }
    }

    if (!userId) {
      userId = socket.request.session?.userId;
    }

  } catch (error) {
    console.error("Erreur authentification Socket.IO :", error);
    socket.disconnect(true);
    return;
  }

  if (!userId) {
    socket.disconnect(true);
    return;
  }

  // Les invités n'ont pas de compte à vérifier dans la base
  if (!isGuest) {
    const banResult = await pool.query(
      `SELECT is_banned, ban_until
       FROM users
       WHERE id = $1`,
      [userId]
    );

    if (!banResult.rows.length) {
      socket.disconnect(true);
      return;
    }

    const banUser = banResult.rows[0];

    if (banUser.is_banned) {
      const banExpired =
        banUser.ban_until &&
        new Date(banUser.ban_until) <= new Date();

      if (banExpired) {
        await pool.query(
          `UPDATE users
           SET is_banned = FALSE,
               ban_reason = '',
               ban_until = NULL
           WHERE id = $1`,
          [userId]
        );
      } else {
        socket.emit("account-banned", {
          message: "Ton compte est banni."
        });

        socket.disconnect(true);
        return;
      }
    }
  }

  // Enregistrer l'identité du joueur
  socket.data.isGuest = isGuest;
  socket.data.guestUsername = guestUsername;

  socketUsers.set(socket.id, userId);

  
// CHARGER LES AMIS ET LES DEMANDES
socket.on("get-friends-data", async () => {
  if (socket.data.isGuest) return;
  try {
    const myId = Number(userId);

    const friendsResult = await pool.query(
      `SELECT
         u.id,
         u.username
       FROM friend_requests fr
       JOIN users u
         ON u.id = CASE
           WHEN fr.sender_id = $1 THEN fr.receiver_id
           ELSE fr.sender_id
         END
       WHERE fr.status = 'accepted'
         AND (fr.sender_id = $1 OR fr.receiver_id = $1)
       ORDER BY u.username ASC`,
      [myId]
    );

    const requestsResult = await pool.query(
      `SELECT
         fr.id AS request_id,
         u.id AS sender_id,
         u.username
       FROM friend_requests fr
       JOIN users u ON u.id = fr.sender_id
       WHERE fr.receiver_id = $1
         AND fr.status = 'pending'
       ORDER BY fr.id DESC`,
      [myId]
    );

    const onlineIds = [...socketUsers.values()];

    const friends = friendsResult.rows.map(friend => ({
      ...friend,
      online: onlineIds.includes(Number(friend.id))
    }));

    socket.emit("friends-data", {
      friends,
      requests: requestsResult.rows
    });

  } catch (error) {
    console.error("Erreur chargement des amis :", error);
    socket.emit("friend-request-error", "Impossible de charger les amis.");
  }
});
  // --- GESTION DES DÉFIS DIRECTS PAR LIEN ---
  if (!global.activeChallenges) global.activeChallenges = {};

  socket.on("create_challenge", ({ code, bet, username }) => {
    if (!code) return;
    global.activeChallenges[code] = {
      creatorId: socket.id,
      creatorUserId: userId,
      creatorIsGuest: socket.data.isGuest,
      creatorName: username || "Joueur 1",
      bet: Number(bet) || 0,
      createdAt: Date.now()
    };
  });

  socket.on("cancel_challenge", ({ code }) => {
    if (code && global.activeChallenges[code]) {
      delete global.activeChallenges[code];
    }
  });
    // --- ÉVÉNEMENTS TOURNOIS ARÈNE ---
  socket.on("get-tournaments", () => {
    ensureDefaultTournaments();
    const list = [...tournaments.values()].map(getTournamentPayload);
    socket.emit("tournaments-list", list);
  });

  socket.on("join-tournament", async ({ tournamentId }) => {
    if (socket.data.isGuest) {
      socket.emit("tournament-error", "Les tournois sont réservés aux joueurs connectés avec un compte.");
      return;
    }
    const t = tournaments.get(tournamentId);
    if (!t) return;

    if (t.status === "ended" || Date.now() >= t.endsAt) {
  t.status = "ended";
  t.queue = [];
  socket.emit("tournament-error", "Ce tournoi est terminé. Tu ne peux plus rejoindre la file.");
  io.emit("tournament-updated", getTournamentPayload(t));
  return;
}

    const resUser = await pool.query("SELECT username FROM users WHERE id = $1", [userId]);
    const username = resUser.rows[0]?.username || "Joueur";

    if (!t.players.has(userId)) {
      t.players.set(userId, { username, points: 0, streak: 0, games: 0, searching: false });
    }
    const playerStats = t.players.get(userId);
    playerStats.searching = true;

    t.queue = t.queue.filter(q => q.userId !== userId && io.sockets.sockets.get(q.socketId)?.connected);

    const opponentEntry = t.queue.shift();
    if (!opponentEntry) {
      t.queue.push({ userId, socketId: socket.id, username });
      io.emit("tournament-updated", getTournamentPayload(t));
      socket.emit("tournament-waiting", { tournamentId: t.id });
      return;
    }

    const oppSocket = io.sockets.sockets.get(opponentEntry.socketId);
    if (!oppSocket || !oppSocket.connected) {
      t.queue.push({ userId, socketId: socket.id, username });
      return;
    }

    playerStats.searching = false;
    const oppStats = t.players.get(opponentEntry.userId);
    if (oppStats) oppStats.searching = false;

    const result = await pool.query(
      `INSERT INTO matches (player1, player2, status, mode) VALUES ($1, $2, 'pending', $3) RETURNING id`,
      [opponentEntry.userId, userId, t.mode]
    );
    const matchId = result.rows[0].id;
    const room = "uno-chess-" + matchId;
    const match = createMatchState(matchId, opponentEntry.userId, userId, t.mode);
    match.players = [oppSocket.id, socket.id];
    match.tournamentId = t.id;

    activeRooms.set(room, match);
    oppSocket.join(room);
    socket.join(room);

    oppSocket.emit("tournament-match-start", { tournamentId: t.id });
    socket.emit("tournament-match-start", { tournamentId: t.id });

       const oppRes = await pool.query("SELECT username, avatar, classical_kilo, fatality_kilo FROM users WHERE id = $1", [opponentEntry.userId]);
    const myRes = await pool.query("SELECT username, avatar, classical_kilo, fatality_kilo FROM users WHERE id = $1", [userId]);

    oppSocket.emit("game-found", { room, color: "white", mode: t.mode, opponent: myRes.rows[0] });
    socket.emit("game-found", { room, color: "black", mode: t.mode, opponent: oppRes.rows[0] });

    sendStates(room, match);
    io.emit("tournament-updated", getTournamentPayload(t));
  });
    socket.on("register-tournament", async ({ tournamentId }) => {
    if (socket.data.isGuest) return;
    const t = tournaments.get(tournamentId);
    if (!t) return;
      if (t.status === "ended" || Date.now() >= t.endsAt) {
  t.status = "ended";
  t.queue = [];
  socket.emit("tournament-error", "Ce tournoi est terminé.");
  io.emit("tournament-updated", getTournamentPayload(t));
  return;
}
    const resUser = await pool.query("SELECT username FROM users WHERE id = $1", [userId]);
    const username = resUser.rows[0]?.username || "Joueur";
    if (!t.players.has(userId)) {
      t.players.set(userId, { username, points: 0, streak: 0, games: 0, searching: false });
    }
    io.emit("tournament-updated", getTournamentPayload(t));
  });


  socket.on("leave-tournament-queue",({ tournamentId }) => {
      // --- ÉVÉNEMENTS TOURNOIS INTER-CLUBS (LIEN & QR CODE) ---
  socket.on("create-club-tournament", async ({ title, clubId, mode, durationMinutes }) => {
    try {
      if (socket.data.isGuest) return socket.emit("tournament-error", "Compte requis.");

      const clubRes = await pool.query(
        `SELECT c.id, c.name, c.emblem FROM clubs c
         JOIN club_members cm ON c.id = cm.club_id
         WHERE c.id = $1 AND cm.user_id = $2`,
        [Number(clubId), Number(userId)]
      );
      if (!clubRes.rows.length) {
        return socket.emit("tournament-error", "Tu dois être membre de ce club.");
      }

      const club = clubRes.rows[0];
      const code = "club-" + crypto.randomBytes(4).toString("hex");
      const durationMs = (Number(durationMinutes) || 60) * 60 * 1000;

      const tournament = {
        id: code,
        title: (title || `Duel Inter-Clubs : ${club.name}`).slice(0, 60),
        mode: mode === "fatality" ? "fatality" : "classical",
        endsAt: Date.now() + durationMs,
        clubs: new Map([[String(club.id), { id: club.id, name: club.name, emblem: club.emblem, points: 0 }]]),
        players: new Map()
      };

      clubTournaments.set(code, tournament);
      socket.emit("club-tournament-created", serializeClubTournament(tournament));
    } catch (err) {
      console.error("Erreur create-club-tournament:", err);
      socket.emit("tournament-error", "Impossible de créer le tournoi inter-clubs.");
    }
  });

  socket.on("join-club-tournament-link", async ({ code, clubId }) => {
    try {
      if (socket.data.isGuest) return socket.emit("tournament-error", "Connecte-toi pour rejoindre.");

      const t = clubTournaments.get(code);
      if (!t || Date.now() >= t.endsAt) {
        return socket.emit("tournament-error", "Ce tournoi inter-clubs est introuvable ou terminé.");
      }

      const clubRes = await pool.query(
        `SELECT c.id, c.name, c.emblem FROM clubs c
         JOIN club_members cm ON c.id = cm.club_id
         WHERE cm.user_id = $1 ${clubId ? "AND c.id = $2" : ""} LIMIT 1`,
        clubId ? [Number(userId), Number(clubId)] : [Number(userId)]
      );
      if (!clubRes.rows.length) {
        return socket.emit("tournament-error", "Rejoins d'abord un club dans Paramètres > Social !");
      }

      const resUser = await pool.query("SELECT username FROM users WHERE id = $1", [Number(userId)]);
      const username = resUser.rows[0]?.username || "Joueur";
      const club = clubRes.rows[0];

      if (!t.clubs.has(String(club.id))) {
        t.clubs.set(String(club.id), { id: club.id, name: club.name, emblem: club.emblem, points: 0 });
      }

      if (!t.players.has(Number(userId))) {
        t.players.set(Number(userId), {
          userId: Number(userId),
          username,
          clubId: club.id,
          clubName: club.name,
          points: 0,
          streak: 0,
          games: 0,
          searching: false,
          socketId: socket.id
        });
      } else {
        t.players.get(Number(userId)).socketId = socket.id;
      }

      socket.join(code);
      io.to(code).emit("club-tournament-updated", serializeClubTournament(t));
      socket.emit("club-tournament-joined", serializeClubTournament(t));
    } catch (err) {
      console.error("Erreur join-club-tournament-link:", err);
    }
  });

  socket.on("search-club-tournament-match", async ({ code }) => {
    try {
      const t = clubTournaments.get(code);
      if (!t || Date.now() >= t.endsAt) return;

      const me = t.players.get(Number(userId));
      if (!me) return;
      me.socketId = socket.id;
      me.searching = true;

      let opponent = null;
      for (const p of t.players.values()) {
        const oppSock = io.sockets.sockets.get(p.socketId);
        if (p.userId !== me.userId && p.searching && String(p.clubId) !== String(me.clubId) && oppSock?.connected) {
          opponent = p;
          break;
        }
      }

      if (!opponent) {
        io.to(code).emit("club-tournament-updated", serializeClubTournament(t));
        return;
      }

      me.searching = false;
      opponent.searching = false;
      const oppSocket = io.sockets.sockets.get(opponent.socketId);

      const result = await pool.query(
        `INSERT INTO matches (player1, player2, status, mode) VALUES ($1, $2, 'pending', $3) RETURNING id`,
        [opponent.userId, me.userId, t.mode]
      );
      const matchId = result.rows[0].id;
      const room = "uno-chess-" + matchId;
      const match = createMatchState(matchId, opponent.userId, me.userId, t.mode);
      match.players = [oppSocket.id, socket.id];
      match.clubTournamentId = t.id;
      activeRooms.set(room, match);

      oppSocket.join(room);
      socket.join(room);

      oppSocket.emit("tournament-match-start", { tournamentId: t.id, endsAt: t.endsAt });
      socket.emit("tournament-match-start", { tournamentId: t.id, endsAt: t.endsAt });

      const oppRes = await pool.query("SELECT username, avatar, classical_kilo, fatality_kilo FROM users WHERE id = $1", [opponent.userId]);
      const myRes = await pool.query("SELECT username, avatar, classical_kilo, fatality_kilo FROM users WHERE id = $1", [me.userId]);

      oppSocket.emit("game-found", { room, color: "white", mode: t.mode, opponent: myRes.rows[0] });
      socket.emit("game-found", { room, color: "black", mode: t.mode, opponent: oppRes.rows[0] });
      sendStates(room, match);

      io.to(code).emit("club-tournament-updated", serializeClubTournament(t));
    } catch (err) {
      console.error("Erreur search-club-tournament-match:", err);
    }
  });

    const t = tournaments.get(tournamentId);
    if (!t) return;
    t.queue = t.queue.filter(q => q.userId !== userId);
    const p = t.players.get(userId);
    if (p) p.searching = false;
    io.emit("tournament-updated", getTournamentPayload(t));
  });


  socket.on("join_challenge", async ({ code }) => {
    try {
      const challenge = global.activeChallenges[code];
      if (!challenge) {
        socket.emit("challenge_error", "Ce lien de défi a expiré ou n'existe plus.");
        return;
      }
      if (challenge.creatorId === socket.id || String(challenge.creatorUserId) === String(userId)) {
        socket.emit("challenge_error", "Tu ne peux pas rejoindre ton propre lien de défi !");
        return;
      }

      const creatorSocket = io.sockets.sockets.get(challenge.creatorId);
      if (!creatorSocket || !creatorSocket.connected) {
        delete global.activeChallenges[code];
        socket.emit("challenge_error", "Le créateur du défi s'est déconnecté.");
        return;
      }

      const bet = Number(challenge.bet) || 0;
      const hasGuest = challenge.creatorIsGuest || socket.data.isGuest;

      if (bet > 0) {
        if (hasGuest) {
          socket.emit("challenge_error", "Les invités ne peuvent pas rejoindre un défi avec mise en KILO.");
          return;
        }
        // Vérifier que les deux joueurs ont assez de KILO
        const res1 = await pool.query("SELECT kilo FROM users WHERE id = $1", [challenge.creatorUserId]);
        const res2 = await pool.query("SELECT kilo FROM users WHERE id = $1", [userId]);
        const kilo1 = res1.rows[0]?.kilo || 0;
        const kilo2 = res2.rows[0]?.kilo || 0;

        if (kilo1 < bet) {
          delete global.activeChallenges[code];
          socket.emit("challenge_error", "Le créateur du défi n'a plus assez de KILO.");
          return;
        }
        if (kilo2 < bet) {
          socket.emit("challenge_error", `Tu n'as pas assez de KILO pour accepter ce défi (${bet} KILO requis).`);
          return;
        }
      }

      delete global.activeChallenges[code];

      creatorSocket.emit("challenge_started");
      socket.emit("challenge_started");

      let matchId;
      if (!hasGuest) {
        const result = await pool.query(
          `INSERT INTO matches (player1, player2, status, mode)
           VALUES ($1, $2, 'pending', 'classical')
           RETURNING id`,
          [challenge.creatorUserId, userId]
        );
        matchId = result.rows[0].id;
      } else {
        matchId = "guest_" + crypto.randomBytes(12).toString("hex");
      }

      const room = "uno-chess-" + matchId;
      const creatorIsWhite = Math.random() < 0.5;
      const whiteUserId = creatorIsWhite ? challenge.creatorUserId : userId;
      const blackUserId = creatorIsWhite ? userId : challenge.creatorUserId;
      const whiteSocket = creatorIsWhite ? creatorSocket : socket;
      const blackSocket = creatorIsWhite ? socket : creatorSocket;

      const match = createMatchState(matchId, whiteUserId, blackUserId, "classical");
      match.hasGuest = hasGuest;
      match.players = [whiteSocket.id, blackSocket.id];
      match.challengeBet = bet; // On mémorise la mise en KILO pour la fin de la partie

      activeRooms.set(room, match);

      whiteSocket.join(room);
      blackSocket.join(room);

      whiteSocket.emit("game-found", {
        room,
        color: "white",
        mode: "classical"
      });

      blackSocket.emit("game-found", {
        room,
        color: "black",
        mode: "classical"
      });

      sendStates(room, match);
    } catch (error) {
      console.error("Erreur join_challenge :", error);
      socket.emit("challenge_error", "Impossible de démarrer le défi.");
    }
  });



// ENVOYER UNE DEMANDE D'AMI
// ENVOYER UNE DEMANDE D'AMI (EN LIGNE OU HORS LIGNE)
socket.on("send-friend-request", async (targetId) => {
  if (socket.data.isGuest) return;
  try {
    const senderId = Number(userId);
    targetId = Number(targetId);

    if (
      !Number.isInteger(targetId) ||
      targetId <= 0 ||
      targetId === senderId
    ) {
      socket.emit("friend-request-error", "Joueur invalide.");
      return;
    }

    // Vérifier que les deux joueurs existent dans la base de données
    const result = await pool.query(
      `SELECT id, username FROM users WHERE id = $1`,
      [senderId]
    );

    const targetUser = await pool.query(
      `SELECT id FROM users WHERE id = $1`,
      [targetId]
    );

    if (!result.rows.length || !targetUser.rows.length) {
      socket.emit("friend-request-error", "Compte introuvable.");
      return;
    }

    const existing = await pool.query(
      `SELECT id, status FROM friend_requests
       WHERE (sender_id = $1 AND receiver_id = $2)
          OR (sender_id = $2 AND receiver_id = $1)`,
      [senderId, targetId]
    );

    if (existing.rows.some(row => row.status === "accepted")) {
      socket.emit("friend-request-error", "Vous êtes déjà amis.");
      return;
    }

    if (existing.rows.some(row => row.status === "pending")) {
      socket.emit("friend-request-error", "Une demande existe déjà.");
      return;
    }

    await pool.query(
      `DELETE FROM friend_requests
       WHERE (sender_id = $1 AND receiver_id = $2)
          OR (sender_id = $2 AND receiver_id = $1)`,
      [senderId, targetId]
    );

    const inserted = await pool.query(
      `INSERT INTO friend_requests (sender_id, receiver_id)
       VALUES ($1, $2)
       RETURNING id`,
      [senderId, targetId]
    );

    // Si le joueur est connecté en direct, lui envoyer la notification immédiatement
    const targetOnline = [...socketUsers.entries()].find(
      ([, id]) => Number(id) === targetId
    );

    if (targetOnline) {
      const targetSocket = io.sockets.sockets.get(targetOnline[0]);
      if (targetSocket) {
        targetSocket.emit("friend-request-received", {
          requestId: inserted.rows[0].id,
          senderId,
          username: result.rows[0].username
        });
      }
    }

    socket.emit("friend-request-sent", {
      message: "Demande d'ami envoyée !"
    });

  } catch (error) {
    console.error("Erreur demande d'ami :", error);
    socket.emit("friend-request-error", "Impossible d'envoyer la demande.");
  }
});

// ACCEPTER UNE DEMANDE D'AMI
socket.on("accept-friend-request", async (requestId) => {
  if (socket.data.isGuest) return;
  try {
    const result = await pool.query(
      `UPDATE friend_requests
       SET status = 'accepted'
       WHERE id = $1
         AND receiver_id = $2
         AND status = 'pending'
       RETURNING sender_id`,
      [Number(requestId), Number(userId)]
    );

    if (!result.rows.length) {
      socket.emit("friend-request-error", "Demande invalide ou expirée.");
      return;
    }

    socket.emit("friend-request-accepted", {
      message: "Vous êtes maintenant amis !"
    });

    const senderId = result.rows[0].sender_id;

    const senderSocket = [...socketUsers.entries()].find(
      ([, id]) => id === senderId
    );

    if (senderSocket) {
      const connectedSocket = io.sockets.sockets.get(senderSocket[0]);

      if (connectedSocket) {
        connectedSocket.emit("friend-request-accepted", {
          message: "Ta demande d'ami a été acceptée !"
        });
      }
    }

  } catch (error) {
    console.error("Erreur acceptation ami :", error);
    socket.emit("friend-request-error", "Impossible d'accepter la demande.");
  }
});
  // BLOQUER UN JOUEUR (SUPPRIME L'AMITIÉ ET ENREGISTRE LE BLOCAGE)
socket.on("block-user", async (targetId) => {
  if (socket.data.isGuest) return;
  try {
    const myId = Number(userId);
    targetId = Number(targetId);

    if (!Number.isInteger(targetId) || targetId <= 0 || targetId === myId) {
      socket.emit("friend-request-error", "Joueur invalide.");
      return;
    }

    // Créer la table des joueurs bloqués si elle n'existe pas encore
    await pool.query(`
      CREATE TABLE IF NOT EXISTS blocked_users (
        blocker_id INTEGER NOT NULL,
        blocked_id INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (blocker_id, blocked_id)
      )
    `);

    // Supprimer l'amitié ou toute demande en attente entre les deux joueurs
    await pool.query(
      `DELETE FROM friend_requests
       WHERE (sender_id = $1 AND receiver_id = $2)
          OR (sender_id = $2 AND receiver_id = $1)`,
      [myId, targetId]
    );

    // Ajouter dans la liste des bloqués
    await pool.query(
      `INSERT INTO blocked_users (blocker_id, blocked_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [myId, targetId]
    );

    socket.emit("user-blocked-success", { targetId });
  } catch (error) {
    console.error("Erreur blocage joueur :", error);
    socket.emit("friend-request-error", "Impossible de bloquer ce joueur.");
  }
});


// REFUSER UNE DEMANDE D'AMI
socket.on("reject-friend-request", async (requestId) => {
  if (socket.data.isGuest) return;
  try {
    const result = await pool.query(
      `UPDATE friend_requests
       SET status = 'rejected'
       WHERE id = $1
         AND receiver_id = $2
         AND status = 'pending'
       RETURNING sender_id`,
      [Number(requestId), Number(userId)]
    );

    if (!result.rows.length) {
      socket.emit("friend-request-error", "Demande invalide ou expirée.");
      return;
    }

    socket.emit("friend-request-rejected", {
      message: "Demande refusée."
    });

  } catch (error) {
    console.error("Erreur refus ami :", error);
    socket.emit("friend-request-error", "Impossible de refuser la demande.");
  }
});

// ENVOYER UN DÉFI

socket.on("send-challenge", async (targetId, mode = "classical") => {
  if (socket.data.isGuest) return;
  try {
    targetId = Number(targetId);
    const challengerId = Number(userId);

    if (!["classical", "fatality"].includes(mode)) {
      socket.emit("challenge-error", "Mode de jeu invalide.");
      return;
    }

    if (
      !Number.isInteger(targetId) ||
      targetId <= 0 ||
      targetId === challengerId
    ) {
      socket.emit("challenge-error", "Joueur invalide.");
      return;
    }

    const alreadyPlaying = [...activeRooms.values()].some(
      match =>
        match.whiteUser === challengerId ||
        match.blackUser === challengerId ||
        match.whiteUser === targetId ||
        match.blackUser === targetId
    );

    if (alreadyPlaying) {
      socket.emit("challenge-error", "Un des joueurs a déjà une partie en cours.");
      return;
    }

    const targetOnline = [...socketUsers.entries()].find(
      ([, id]) => id === targetId
    );

   if (!targetOnline) {
  socket.emit("challenge-error", "Ce joueur n'est pas connecté.");
  return;
}

const targetSocket = io.sockets.sockets.get(targetOnline[0]);

if (!targetSocket) {
  socket.emit("challenge-error", "Ce joueur n'est plus connecté.");
  return;
}

// Retirer les deux joueurs de la file d'attente
if (waitingPlayers.get(challengerId) === socket) {
  waitingPlayers.delete(challengerId);
}

if (waitingPlayers.get(targetId) === targetSocket) {
  waitingPlayers.delete(targetId);
}
    

    const challengeId = `${challengerId}-${targetId}-${Date.now()}`;

    pendingChallenges.set(challengeId, {
      challengerId,
      targetId,
      challengerSocket: socket.id,
      mode
    });

    const challenger = await pool.query(
      "SELECT username FROM users WHERE id = $1",
      [challengerId]
    );

    targetSocket.emit("challenge-received", {
      challengeId,
      challengerId,
      username: challenger.rows[0]?.username || "Joueur",
      mode
    });

    socket.emit("challenge-sent", {
      message: "Défi envoyé !",
      mode
    });

  } catch (error) {
    console.error("Erreur défi :", error);
    socket.emit("challenge-error", "Impossible d'envoyer le défi.");
  }
});


// ACCEPTER UN DÉFI
socket.on("accept-challenge", async (challengeId) => {
  if (socket.data.isGuest) return;
  try {
    const challenge = pendingChallenges.get(challengeId);

    if (!challenge || challenge.targetId !== Number(userId)) {
      socket.emit("challenge-error", "Défi invalide ou expiré.");
      return;
    }

    const challengerSocket = io.sockets.sockets.get(
      challenge.challengerSocket
    );

    if (!challengerSocket || !challengerSocket.connected) {
      pendingChallenges.delete(challengeId);
      socket.emit("challenge-error", "Le joueur qui t'a défié est déconnecté.");
      return;
    }

    const alreadyPlaying = [...activeRooms.values()].some(
      match =>
        match.whiteUser === challenge.challengerId ||
        match.blackUser === challenge.challengerId ||
        match.whiteUser === challenge.targetId ||
        match.blackUser === challenge.targetId
    );

    if (alreadyPlaying) {
      pendingChallenges.delete(challengeId);
      socket.emit("challenge-error", "Un des joueurs a déjà une partie en cours.");
      return;
    }

   const result = await pool.query(
  `INSERT INTO matches (player1, player2, status, mode)
   VALUES ($1, $2, 'pending', $3)
   RETURNING id`,
  [challenge.challengerId, challenge.targetId, challenge.mode || "classical"]
);

    const matchId = result.rows[0].id;
    const room = "uno-chess-" + matchId;

   const match = createMatchState(
  matchId,
  challenge.challengerId,
  challenge.targetId,
  challenge.mode || "classical"
);

    match.players = [challengerSocket.id, socket.id];

    activeRooms.set(room, match);

    challengerSocket.join(room);
    socket.join(room);

   challengerSocket.emit("game-found", {
  room,
  color: "white",
  mode: match.mode
});

socket.emit("game-found", {
  room,
  color: "black",
  mode: match.mode
});

    sendStates(room, match);

    pendingChallenges.delete(challengeId);

  } catch (error) {
    console.error("Erreur acceptation défi :", error);
    socket.emit("challenge-error", "Impossible de démarrer la partie.");
  }
});

// REFUSER UN DÉFI
socket.on("reject-challenge", (challengeId) => {
    if (socket.data.isGuest) return;
  const challenge = pendingChallenges.get(challengeId);

  if (!challenge || challenge.targetId !== Number(userId)) return;

  const challengerSocket = io.sockets.sockets.get(
    challenge.challengerSocket
  );

  if (challengerSocket) {
    challengerSocket.emit("challenge-rejected", {
      message: "Ton défi a été refusé."
    });
  }

  pendingChallenges.delete(challengeId);
});

 

socket.on("find-game", async (requestedMode = "classical") => {
  const playerId = userId;

  console.log("RECHERCHE REÇUE POUR :", playerId);

  const mode = ["classical", "fatality"].includes(requestedMode)
    ? requestedMode
    : "classical";

  const alreadyPlaying = [...activeRooms.values()].some(
    match =>
      match.whiteUser === playerId ||
      match.blackUser === playerId
  );

  if (alreadyPlaying) {
    socket.emit("game-error", {
      message: "Tu as déjà une partie en cours."
    });
    return;
  }

  if (waitingPlayers.has(playerId)) return;

  socket.data.gameMode = mode;

  let opponent = null;
  let opponentId = null;

  for (const [id, waitingSocket] of waitingPlayers) {
    if (
      id !== playerId &&
      waitingSocket.connected &&
      socketUsers.has(waitingSocket.id) &&
      (waitingSocket.data.gameMode || "classical") === mode
    ) {
      opponent = waitingSocket;
      opponentId = socketUsers.get(waitingSocket.id);
      waitingPlayers.delete(id);
      break;
    }
  }

  if (!opponent) {
    waitingPlayers.set(playerId, socket);
    console.log("JOUEUR EN ATTENTE :", playerId, "MODE :", mode);
    socket.emit("waiting");
    return;
  }

  try {
    const hasGuest =
      socket.data.isGuest || opponent.data.isGuest;

    let matchId;

    // Si les deux joueurs ont un compte, enregistrer la partie
    if (!hasGuest) {
      const result = await pool.query(
        `INSERT INTO matches (player1, player2, status, mode)
         VALUES ($1, $2, 'pending', $3)
         RETURNING id`,
        [opponentId, playerId, mode]
      );

      matchId = result.rows[0].id;
    } else {
      // Partie temporaire : aucun enregistrement en base
      matchId = "guest_" + crypto.randomBytes(12).toString("hex");
    }

    const room = "uno-chess-" + matchId;

    const match = createMatchState(
      matchId,
      opponentId,
      playerId,
      mode
    );

    match.hasGuest = hasGuest;
    match.players = [opponent.id, socket.id];

    activeRooms.set(room, match);

    opponent.join(room);
    socket.join(room);

    opponent.emit("game-found", {
      room,
      color: "white",
      mode
    });

    socket.emit("game-found", {
      room,
      color: "black",
      mode
    });

    sendStates(room, match);

  } catch (error) {
    console.error("Erreur matchmaking :", error);

    waitingPlayers.delete(opponentId);

    socket.emit("game-error", {
      message: "Impossible de créer la partie."
    });

    opponent.emit("game-error", {
      message: "Impossible de créer la partie."
    });
  }
});



// CHAT EN DIRECT PENDANT UNE PARTIE
socket.on("game-chat-send", async (message) => {
  try {
    if (typeof message !== "string") return;

    const cleanMessage = message.trim().slice(0, 200);
    if (!cleanMessage) return;

    // Vérifier que le joueur participe à une partie
    for (const [room, match] of activeRooms) {
      if (!match.players.includes(socket.id)) continue;

      let username;

      if (socket.data.isGuest) {
        // Utiliser le pseudo temporaire de l'invité
        username = socket.data.guestUsername;
      } else {
        // Récupérer le pseudo du compte normal
        const result = await pool.query(
          "SELECT username FROM users WHERE id = $1",
          [Number(userId)]
        );

        username = result.rows[0]?.username || "Joueur";
      }

      io.to(room).emit("game-chat-message", {
        username,
        message: cleanMessage
      });

      return;
    }
  } catch (error) {
    console.error("Erreur chat :", error);
  }
});

  socket.on("game-action", data => {
    handleOnlineAction(socket, data).catch(error => {
      console.error(error);

      socket.emit("game-error", {
        message: "Erreur pendant cette action."
      });
    });
  });

 socket.on("cancel-search", () => {
  if (waitingPlayers.get(userId) === socket) {
    waitingPlayers.delete(userId);
  }
});

    // PROPOSER / ACCEPTER / REFUSER LA NULLE EN LIGNE
  socket.on("offer-draw", ({ room }) => {
    if (!room) return;
    socket.to(room).emit("draw-offered");
  });

 socket.on("accept-draw", async ({ room }) => {
  const match = activeRooms.get(room);
  if (!match || match.finished) return;
  await finishOnlineMatch(room, match, null);
  activeRooms.delete(room);
});

socket.on("resign-game", async ({ room }) => {
  const match = activeRooms.get(room);
  if (!match || match.finished) return;
  const userId = socketUsers.get(socket.id);
  const winnerId = String(userId) === String(match.whiteUser) 
    ? match.blackUser 
    : match.whiteUser;
  await finishOnlineMatch(room, match, winnerId);
  activeRooms.delete(room);
});



 
socket.on("disconnect", () => {
  if (waitingPlayers.get(userId) === socket) {
    waitingPlayers.delete(userId);
  }

  socketUsers.delete(socket.id);

  for (const [room, match] of activeRooms) {
    if (!match.players.includes(socket.id)) continue;

    activeRooms.delete(room);

    if (!match.finished) {
      if (!match.hasGuest) {
        abandonMatch(match.id).catch(console.error);
      }

      socket.to(room).emit("opponent-disconnected", {
        message: "Ton adversaire s'est déconnecté. Aucun KILO n'est attribué."
      });
    }
  }
});
});

/* =====================================================
   DÉMARRAGE
   ===================================================== */

const PORT = process.env.PORT || 3000;

initDatabase()
  .then(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(
        "UNO.CHESS server started on port " + PORT
      );
    });
  })
  .catch(error => {
    console.error("Database initialization failed:", error);
    process.exit(1);
  });

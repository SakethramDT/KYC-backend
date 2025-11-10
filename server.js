const axios =require("axios");
const FormData = require("form-data");

const express = require('express');
const http = require('http');
const { spawn } = require("child_process");
const crypto = require("crypto");
const socketio = require('socket.io');
const logWithTimestamp = (msg, userId = "") => {
  console.log(`[${new Date().toISOString()}][OCR:${userId}] ${msg}`);
};
const bodyParser = require('body-parser');
const cors = require('cors');
const { Pool } = require('pg');
const router = express.Router();
const app = express();
const server = http.createServer(app);
const io = socketio(server, {
  
  cors: {
    origin: "*",
    methods: ["GET", "POST","PUT"], 
    credentials: true,
    }
});
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);
 
const os = require('os');
 

app.use(express.json({ limit: "50mb" }));

// Configure upload directory with large storage
const UPLOAD_DIR = '/mnt/data/uploads';
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}
 
// Enhanced Multer configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const uniquePrefix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, `${uniquePrefix}-${file.originalname}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
    fieldSize: 10 * 1024 * 1024 // 10MB
  },
  fileFilter: (req, file, cb) => {
    const validTypes = [
      'image/jpeg', 
      'image/png', 
      'application/pdf',
      'image/jpg'
    ];
    cb(null, validTypes.includes(file.mimetype));
  }
});

// CORS configuration
const allowedOrigins = [
  '*',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'https://uaeid-stg.digitaltrusttech.com:3000',
  'http://localhost:3000',
  'http://127.0.0.1:3000',

];

const corsOptions = {
  origin: function (origin, callback) {
    // allow server-to-server or curl (no origin header)
    if (!origin) return callback(null, true);

    // allow listed origins
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    console.warn('CORS blocked origin:', origin);
    return callback(new Error('CORS: origin not allowed'), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'Accept',
    'X-Requested-With',
    'Idempotency-Key'
  ],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions)); // preflight support

app.use(bodyParser.json());
app.use('/uploads', express.static(UPLOAD_DIR));

// DB Connection
const pool = new Pool({
  user: 'postgres',
  host: '164.52.217.141',
  database: 'video_kyc',
  password: 'admin@753',
  port: 6432,
  max: 20, // Max connections
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000
});


const SEARCH_ANN_URL = 'http://164.52.217.141:7089/search_ann';
const VERIFY_IMAGES_URL = 'http://164.52.217.141:7089/verify_images';
const REQUEST_TIMEOUT_MS = 10000;

async function callSearchAnn(payload) {
  return axios.post(SEARCH_ANN_URL, payload, { timeout: REQUEST_TIMEOUT_MS }).then(r => r.data);
}

async function callVerifyImages(payload) {
  return axios.post(VERIFY_IMAGES_URL, payload, { timeout: REQUEST_TIMEOUT_MS }).then(r => r.data);
}


//create tables if not exists

const createTables = async () => {
  try {
    await pool.query(`
      CREATE EXTENSION IF NOT EXISTS "pgcrypto";
      
      CREATE TABLE IF NOT EXISTS login (
        user_id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        status TEXT DEFAULT 'personal_info',
        current_step TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );



      /*CREATE TABLE IF NOT EXISTS video_calls (
        call_id SERIAL PRIMARY KEY,
        user_id INT REFERENCES user_data(user_id),
        admin_id INT REFERENCES adminlogin(user_id),
        room_id TEXT REFERENCES video_rooms(room_id),
        requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        joined_at TIMESTAMP,
        ended_at TIMESTAMP,
        duration INTERVAL,
        call_status TEXT DEFAULT 'pending',
        decision TEXT,
        decision_time TIMESTAMP
      );*/

      -- New table: user_data
      CREATE TABLE IF NOT EXISTS user_data (
          user_id           TEXT PRIMARY KEY, 
          kyc_id            UUID DEFAULT gen_random_uuid(),
          username          TEXT,
          name              TEXT NOT NULL,
          email             TEXT NOT NULL,
          date_of_birth     DATE,
          gender            TEXT,
          nationality       TEXT,
          id_issue_date     DATE,
          id_expiry_date    DATE,
          created_at        TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          assigned_to       TEXT,
          status            TEXT DEFAULT 'pending',
          is_claim          BOOLEAN DEFAULT TRUE,
          is_emailed        BOOLEAN DEFAULT FALSE
      );



      CREATE TABLE IF NOT EXISTS adminlogin (
        user_id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        status TEXT DEFAULT 'active',
        is_available BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE TABLE IF NOT EXISTS video_rooms (
        room_id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES user_data(user_id),
        admin_id INT REFERENCES adminlogin(user_id),
        status TEXT DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      

      -- New table: user_documents
      CREATE TABLE IF NOT EXISTS user_documents (
          user_id                        TEXT PRIMARY KEY, 
          user_document_front_base64     TEXT,
          user_document_front_timestamp  TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          user_document_back_base64      TEXT,
          user_document_back_timestamp   TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          agent_document_front_base64    TEXT,
          agent_document_front_timestamp TIMESTAMP WITHOUT TIME ZONE,
          agent_document_back_base64     TEXT,
          agent_document_back_timestamp  TIMESTAMP WITHOUT TIME ZONE,
          captured_image_base64          TEXT,
          captured_image_timestamp       TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          last_updated                   TIMESTAMP WITHOUT TIME ZONE,
      
          CONSTRAINT user_documents_id_number_fkey
              FOREIGN KEY (user_id) 
              REFERENCES user_data(user_id) 
              ON DELETE CASCADE
      );

      --New table : verification_results
      CREATE TABLE IF NOT EXISTS verification_results (
          user_id                   TEXT PRIMARY KEY, 
          created_at              TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          face_11_matched         BOOLEAN,
          face_11_score           NUMERIC(10,4),
          face_1n_match_found     BOOLEAN,
          date_of_birth           DATE,
          date_of_expiry          DATE,
          date_of_issue           DATE,
          full_name               TEXT,
          full_name_arabic        TEXT,
          identity_card_number    VARCHAR(50),
          issuing_state_code      VARCHAR(10),
          issuing_state_name      TEXT,
          document_number         VARCHAR(50),
          nationality             TEXT,
          nationality_arabic      TEXT,
          gender                  TEXT,
          gender_arabic           TEXT,
          liveness_score          NUMERIC(10,4),
      
          CONSTRAINT verification_results_id_number_fkey
              FOREIGN KEY (user_id) 
              REFERENCES user_data(user_id) 
              ON DELETE CASCADE
      );

            -- 1_create_appointments.sql
      CREATE EXTENSION IF NOT EXISTS btree_gist;
      
      CREATE TABLE IF NOT EXISTS appointments (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,            
        agent_id BIGINT NOT NULL,
        time_range tstzrange NOT NULL,    
        start_time timestamptz NOT NULL,
        end_time timestamptz NOT NULL,
        duration_minutes INT NOT NULL,
        document_id TEXT NULL,
        slot_index INT NULL,
        day_date date NOT NULL,
        status TEXT NOT NULL DEFAULT 'scheduled',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      
      --index + exclusion constraint to prevent overlapping appointments for same agent
      CREATE INDEX IF NOT EXISTS idx_appointments_agent_time_gist
        ON appointments USING gist (agent_id, time_range);
      
      ALTER TABLE appointments
        ADD CONSTRAINT IF NOT EXISTS appointments_no_overlap_for_agent
        EXCLUDE USING gist (agent_id WITH =, time_range WITH &&);
      
    `);
    console.log('‚úÖ Tables ready');
  } catch (err) {
    console.error('Error creating tables', err);
  }
};

createTables();



//node mailer setup


const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: 'nvnlsindhu1@gmail.com',      // your Gmail
    pass: 'ckzo htkb gpmc shvd'    // 16-char App Password
  }
});

/*async function sendKYCEmail(to, status) {
  let subject, text, html;

  if (status === 'completed') {
    subject = 'Your KYC is Completed';
    text = 'Congratulations! Your KYC verification is successfully completed.';
    html = '<h3>Congratulations!</h3><p>Your KYC verification is <b>successfully completed</b>.</p>';
  } else if (status === 'rejected') {
    subject = 'Your KYC is Rejected';
    text = 'We are sorry. Your KYC verification has been rejected. Please check your details and resubmit.';
    html = '<h3>Sorry!</h3><p>Your KYC verification has been <b>rejected</b>. Please check your details and resubmit.</p>';
  }

  const mailOptions = {
    from: '"DigitalTrust Technologies" <yourgmail@gmail.com>',
    to,
    subject,
    text,
    html
  };

  return transporter.sendMail(mailOptions);
}*/

async function fetchPdfFromApi(userId) {
  const url = `http://164.52.217.141:5000/api/kyc/pdf?userId=${encodeURIComponent(userId)}`;
  const resp = await axios.get(url, { responseType: 'arraybuffer' });
  return Buffer.from(resp.data);
}

async function sendKYCEmail(to, status, userId, details = {}) {
  let subject, text, html;

  const {
    name,
    date,         // e.g., '2025-10-22'
    timeLabel,    // e.g., '09:30 - 10:00 AM'
    officer,      // e.g., 'Ram'
    appointmentId // optional
  } = details;

  if (status === 'completed') {
    subject = '‚úÖ Your KYC is Completed';
    text = `Congratulations! Your KYC verification has been successfully completed.`;
    html = `
      <h2 style="color:#2563eb;">Congratulations!</h2>
      <p>Your KYC verification with Reference ID: <b>${userId}</b> has been <b>successfully completed</b>.</p>
      <p>A PDF copy of your submitted details is attached for your reference.</p>
      <p>Thank you for verifying your identity with Digital Trust Technologies.</p>
    `;
  } 
  else if (status === 'rejected') {
    subject = '‚ö†Ô∏è Your KYC is Rejected';
    text = `We‚Äôre sorry. Your KYC verification was rejected. Please review and resubmit your details.`;
    html = `
      <h2 style="color:#d32f2f;">We‚Äôre Sorry</h2>
      <p>Your KYC verification with Reference ID: <b>${userId}</b> has been <b>rejected</b>.</p>
      <p>A PDF of your submission is attached. Please review it and resubmit your KYC.</p>
      <p>If you believe this was an error, please contact our support team.</p>
    `;
  } 
  else if (status === 'scheduled') {
    subject = ' Your KYC Appointment is Scheduled';
    text = `Your KYC appointment has been scheduled successfully.`;
    html = `
      <h2 style="color:#2563eb;">Your KYC Appointment is Scheduled!</h2>
      <p>Hello <b>${name || "User"}</b>,</p>
      <p>Your KYC verification appointment has been successfully scheduled.</p>
      <table style="border-collapse:collapse;margin-top:12px;">
        <tr>
          <td style="padding:6px 10px;"><b>Reference ID:</b></td>
          <td style="padding:6px 10px;">${userId}</td>
        </tr>
        ${appointmentId ? `<tr><td style="padding:6px 10px;"><b>Appointment ID:</b></td><td style="padding:6px 10px;">${appointmentId}</td></tr>` : ""}
        <tr>
          <td style="padding:6px 10px;"><b>Date:</b></td>
          <td style="padding:6px 10px;">${date || "‚Äî"}</td>
        </tr>
        <tr>
          <td style="padding:6px 10px;"><b>Time:</b></td>
          <td style="padding:6px 10px;">${timeLabel || "‚Äî"}</td>
        </tr>
        
      </table>

      <p style="margin-top:18px;"> Please ensure you have your original ID document ready during the session.</p>
      <p> The session link and additional instructions will be sent before your scheduled time.</p>

      <p style="margin-top:20px;">Thank you,<br><b>Digital Trust Technologies Team</b></p>
    `;
  }

  const mailOptions = {
    from: '"DigitalTrust Technologies" <no-reply@digitaltrust.com>',
    to,
    subject,
    text,
    html,
  };

  // Optional attachment (for completed or rejected)
  if (status === 'completed' || status === 'rejected') {
    const pdfBuffer = await fetchPdfFromApi(userId);
    mailOptions.attachments = [
      {
        filename: `kyc_${userId}.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf',
      },
    ];
  }

  return transporter.sendMail(mailOptions);
}



// Function to start listening with auto-reconnect
async function startKYCListener() {
  let client;

  const connectAndListen = async () => {
    try {
      client = await pool.connect();
      await client.query('LISTEN kyc_status_channel');
      console.log('Listening to KYC notifications...');

      /*client.on('notification', async (msg) => {
        try {
          const userId = msg.payload;
          console.log(`KYC status change detected for user_id: ${userId}`);

          const res = await pool.query('SELECT email, status, is_emailed FROM user_data WHERE user_id = $1', [userId]);
          if (res.rows.length === 0) return;

          const { email, status, is_emailed } = res.rows[0];
          
          if (!is_emailed && (status === 'completed' || status === 'rejected')) {
              await sendKYCEmail(email, status);
            
              await pool.query(
                'UPDATE user_data SET is_emailed = TRUE WHERE user_id = $1',
                [userId]
              );
            
              console.log(`Email sent and is_emailed updated for user_id ${userId}`);
          }

        } catch (err) {
          console.error('Error handling notification:', err);
        }
      });*/
      
      client.on('notification', async (msg) => {
        try {
          const userId = msg.payload;
          console.log(`KYC status change detected for user_id: ${userId}`);
      
          const res = await pool.query(
            'SELECT email, status, is_emailed, is_doc_uploaded_emailed FROM user_data WHERE user_id = $1',
            [userId]
          );
          if (res.rows.length === 0) return;
      
          const { email, status, is_emailed, is_doc_uploaded_emailed } = res.rows[0];
          
          if (!is_doc_uploaded_emailed && status === 'pending') {
            //await sendKYCEmail(email, status, userId);
            await pool.query(
              'UPDATE user_data SET is_doc_uploaded_emailed = TRUE WHERE user_id = $1',
              [userId]
            );
            //console.log(`Ì†ΩÌ≥ß Document uploaded email sent for user_id ${userId}`);
          }
      
          if (!is_emailed && (status === 'completed' || status === 'rejected')) {
            await sendKYCEmail(email, status, userId);
            await pool.query(
              'UPDATE user_data SET is_emailed = TRUE WHERE user_id = $1',
              [userId]
            );
            console.log(`Ì†ΩÌ≥ß Completion/rejection email sent for user_id ${userId}`);
          }
      
        } catch (err) {
          console.error('Error handling notification:', err);
        }
      });


      client.on('error', (err) => {
        console.error('DB client error, reconnecting...', err);
        setTimeout(connectAndListen, 5000);
      });

      client.on('end', () => {
        console.log('DB connection ended, reconnecting...');
        setTimeout(connectAndListen, 5000);
      });

    } catch (err) {
      console.error('Failed to connect or listen, retrying in 5s', err);
      setTimeout(connectAndListen, 5000);
    }
  };

  connectAndListen();
}

// Start the listener 
startKYCListener();







app.use(express.json({ limit: "50mb" }));     // raise body limit
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

const rnd = (ext) => `${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;

//pdf api to generate it from .py script
// normalize scores to 0..100
const normalizeScore = (v) => {
  if (v == null) return 0;
  const n = Number(v);
  if (Number.isNaN(n)) return 0;
  if (n <= 1) return Math.round(n * 100); // probability -> %
  return Math.max(0, Math.min(100, Math.round(n)));
};
// helper: ensure proper data URL form + padding and strip whitespace
const normalizeDataUrl = (value, fallbackMime = "image/png") => {
  if (!value) return null;
  // collapse whitespace/newlines that may come from DB
  let s = String(value).replace(/\s+/g, "");

  // Already data URL? ensure padding
  if (s.startsWith("data:")) {
    const [, header, b64] = s.match(/^data:([^;]+);base64,(.*)$/i) || [];
    if (!header || !b64) return null;
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return `data:${header};base64,${padded}`;
  }

  // Plain base64: wrap + pad 
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  return `data:${fallbackMime};base64,${padded}`;
};
 
app.get("/api/kyc/pdf", async (req, res) => {
  const userId = req.query.userId;
  if (!userId) return res.status(400).json({ error: "Missing userId" });

  try {
    // ONE query: user_data + user_documents + latest verification_results
    const sql = `
      SELECT
        -- Applicant Information (user_data)
        ud.user_id,
        ud.kyc_id,
        ud.name,
        ud.email,
        ud.nationality,
        ud.date_of_birth       AS user_dob,
        ud.gender,
        ud.id_issue_date,
        ud.id_expiry_date,
        ud.created_at          AS user_created_at,
        ud.assigned_to,
        ud.status,

        -- Document Verification (user_documents)
        doc.agent_document_front_base64 AS doc_front_b64,
        doc.agent_document_back_base64  AS doc_back_b64,
        doc.captured_image_base64       AS selfie_b64,

        -- OCR + Automated Verification (latest verification_results)
        vr.created_at                   AS vr_created_at,
        vr.identity_card_number,
        vr.full_name                    AS ocr_full_name_en,
        vr.full_name_arabic             AS ocr_full_name_ar,
        vr.date_of_birth                AS ocr_dob,
        vr.date_of_issue                AS ocr_issue,
        vr.date_of_expiry               AS ocr_expiry,
        vr.issuing_state_code,
        vr.issuing_state_name,
        vr.nationality                  AS ocr_nat,
        vr.nationality_arabic,
        vr.liveness_score,
        vr.face_11_score,
        vr.face_1n_match_found
      FROM user_data ud
      LEFT JOIN user_documents doc
        ON doc.user_id = ud.user_id
      LEFT JOIN LATERAL (
        SELECT *
        FROM verification_results v
        WHERE v.user_id = ud.user_id
        ORDER BY v.created_at DESC
        LIMIT 1
      ) vr ON TRUE
      WHERE ud.user_id = $1
    `;

    const { rows } = await pool.query(sql, [userId]);
    if (!rows.length) return res.status(404).json({ error: "User not found" });
    const r = rows[0];

    // Build payload for Python (section -> table mapping)
    const payload = {
      // Applicant Information -> user_data
      user_id: r.user_id,
      kyc_id: r.kyc_id,
      name: r.name,
      email:r.email,
      nationality: r.nationality,
      dob: r.user_dob,
      gender:r.gender,
      issued: r.id_issue_date,
      expiry:r.id_expiry_date,
      created_at: r.user_created_at,
      status: r.status,

      // OCR Extracted Details -> verification_results
      ocr_id: r.identity_card_number,
      ocr_name_ar: r.ocr_full_name_ar || "",
      ocr_name_en: r.ocr_full_name_en || r.name,
      ocr_dob: r.ocr_dob,
      ocr_issue: r.ocr_issue,
      ocr_expiry: r.ocr_expiry,
      ocr_code: r.issuing_state_code,
      ocr_issue_state:r.issuing_state_name,
      ocr_nat: r.ocr_nat,
      ocr_nat_ar:r.nationality_arabic,

      // Document Verification -> user_documents (base64 strings supported by Python script)
      doc_front: normalizeDataUrl(r.doc_front_b64, "image/png"),
      doc_back:  normalizeDataUrl(r.doc_back_b64,  "image/png"),
      selfie:    normalizeDataUrl(r.selfie_b64,    "image/jpeg"),

      // Automated Verification Results -> verification_results
      liveness: normalizeScore(r.liveness_score),
      face1: normalizeScore(r.face_11_score),
      faceN: r.face_1n_match_found ? 100 : 0, // boolean -> %; adjust if you add numeric score

      // Final Decision -> user_data
      final_status: r.status === "completed" ? "Completed" : "Rejected",
      reviewed_by: r.assigned_to || "admin",
    };

    // Write payload and spawn Python
    const tmpDir = path.join(__dirname, "tmp");
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    const jsonPath = path.join(tmpDir, `${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(jsonPath, JSON.stringify(payload), "utf8");

    const pdfPath = path.join(tmpDir, `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
    const args = [
      path.join(__dirname, "generate_uae_kyc_report.py"),
      "--input", jsonPath,
      "--output", pdfPath,
      "--watermark", path.join(__dirname, "assets/watermark.png"),
      "--emblem", path.join(__dirname, "assets/uae_emblem.png"),
      "--verified", path.join(__dirname, "assets/verified.png"),
      "--rejected", path.join(__dirname, "assets/rejected.png"),
      "--location", "Abu Dhabi, UAE",
    ];

    const pythonCmd = process.env.PYTHON || "python3";
    const py = spawn(pythonCmd, args, { cwd: __dirname });

    let stderr = "";
    py.stderr.on("data", (d) => (stderr += d.toString()));
    py.on("close", (code) => {
      try {
        if (code !== 0 || !fs.existsSync(pdfPath)) {
          console.error("Python failed:", stderr);
          return res.status(500).json({ error: "PDF generation failed", detail: stderr });
        }
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'attachment; filename="kyc_report.pdf"');
        const stream = fs.createReadStream(pdfPath);
        stream.pipe(res);
        stream.on("close", () => {
          // cleanup
          fs.unlink(jsonPath, () => {});
          fs.unlink(pdfPath, () => {});
        });
      } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Server error" });
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server exception" });
  }
});





// Ì†ΩÌ¥ê Login or Register (username only)
app.post("/api/login", async (req, res) => {
  const { username } = req.body;

  try {
    // Check existing user
    const result = await pool.query(
      `SELECT * FROM login WHERE username = $1`,
      [username]
    );

    if (result.rows.length > 0) {
      const user = result.rows[0];
      return res.json({ 
        user,
        nextStep: user.status || 'personal_info'
      });
    }

    // New user
    const insert = await pool.query(
      `INSERT INTO login (username, status) 
       VALUES ($1, 'personal_info') 
       RETURNING *`,
      [username]
    );

    res.json({ 
      user: insert.rows[0],
      nextStep: 'personal_info'
    });
  } catch (err) {
    console.error("Login Error", err);
    res.status(500).json({ error: "Login failed" });
  }
});
// Ì†ΩÌø¢ Document Upload with Immediate Response
// Ì†ΩÌø¢ Document Upload with Immediate Response
/*
app.post('/api/users', upload.single('document'), async (req, res) => {
  const trace = (message) => console.log(`[${new Date().toISOString()}] ${message}`);
  
  try {
    // Validate required fields
    const requiredFields = ['username', 'name', 'id_number'];
    const missingFields = requiredFields.filter(field => !req.body[field]);
    
    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Missing required fields: ${missingFields.join(', ')}`
      });
    }
    
    if (!req.file) {
      return res.status(400).json({ 
        success: false, 
        error: "Document file is required" 
      });
    }
    
    // Verify file was saved
    const stats = fs.statSync(req.file.path);
    if (stats.size !== req.file.size) {
      throw new Error('File size mismatch after upload');
    }
    
    // Insert user data immediately (without transaction)
    const client = await pool.connect();
    try {
      const userResult = await client.query(`
        INSERT INTO users (
          username, name, date_of_birth, gender,
          nationality, id_number, id_issue_date,
          id_expiry_date, document_url, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'document_uploaded')
        RETURNING user_id
      `, [
        req.body.username,
        req.body.name,
        req.body.date_of_birth || null,
        req.body.gender || null,
        req.body.nationality || null,
        req.body.id_number,
        req.body.id_issue_date || null,
        req.body.id_expiry_date || null,
        req.file.filename
      ]);
      
      const userId = userResult.rows[0].user_id;
      trace(`User created: ${userId}`);
      
      // Update login status
      await client.query(`
        UPDATE login 
        SET status = 'document_uploaded'
        WHERE username = $1
      `, [req.body.username]);
      
    } finally {
      client.release();
    }

    // Prepare immediate response
    const document_url = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;
    res.json({
      success: true,
      message: "Document received. Processing agent assignment...",
      document_url,
      username: req.body.username
    });
    
    // Process agent assignment in background
    processAdminAssignmentAsync(req.body)
      .then(result => {
        trace(`Agent ${result.agent} assigned to ${req.body.username} in room ${result.roomId}`);
      })
      .catch(err => {
        console.error(`Background processing failed: ${err.message}`);
        // Implement retry logic or notification here if needed
      });

  } catch (error) {
    console.error('Upload endpoint error:', error);
    
    // Cleanup file if it was uploaded
    if (req.file?.path) {
      fs.unlinkSync(req.file.path);
    }
    
    res.status(500).json({
      success: false,
      error: error.message || 'Upload processing failed'
    });
  }
});
*/


app.post("/api/call-images", async (req, res) => {
  const { userId, images } = req.body;
  const { front, back, face } = images || {};

  if (!userId || !front || !back || !face) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  try {
    const query = `
      INSERT INTO user_documents (
        user_id,
        agent_document_front_base64,
        agent_document_front_timestamp,
        agent_document_back_base64,
        agent_document_back_timestamp,
        captured_image_base64,
        captured_image_timestamp
      )
      VALUES ($1, $2, CURRENT_TIMESTAMP, $3, CURRENT_TIMESTAMP, $4, CURRENT_TIMESTAMP)
      ON CONFLICT (user_id)
      DO UPDATE SET
        agent_document_front_base64 = EXCLUDED.agent_document_front_base64,
        agent_document_front_timestamp = CURRENT_TIMESTAMP,
        agent_document_back_base64 = EXCLUDED.agent_document_back_base64,
        agent_document_back_timestamp = CURRENT_TIMESTAMP,
        captured_image_base64 = EXCLUDED.captured_image_base64,
        captured_image_timestamp = CURRENT_TIMESTAMP
      RETURNING *;
    `;

    const { rows } = await pool.query(query, [userId, front, back, face]);

    res.json({ success: true, data: rows[0] });
  } catch (error) {
    console.error("Error saving call images:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});



app.post('/api/users', upload.fields([
  { name: 'document_front', maxCount: 1 },
  { name: 'document_back', maxCount: 1 }
]), async (req, res) => {
  const trace = (message) => console.log(`[${new Date().toISOString()}] ${message}`);
  
  try {
    const requiredFields = ['username', 'name', 'user_id'];
    const missingFields = requiredFields.filter(field => !req.body[field]);
    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Missing required fields: ${missingFields.join(', ')}`
      });
    }

    if (!req.files?.document_front || !req.files?.document_back) {
      return res.status(400).json({ 
        success: false, 
        error: "Both front and back document files are required" 
      });
    }

    const frontFile = req.files.document_front[0];
    const backFile = req.files.document_back[0];

    //const frontBase64 = fs.readFileSync(frontFile.path, { encoding: 'base64' });
    //const backBase64 = fs.readFileSync(backFile.path, { encoding: 'base64' });
    
    const frontBase64 = `data:${frontFile.mimetype};base64,${fs.readFileSync(frontFile.path, { encoding: 'base64' })}`;
    const backBase64 = `data:${backFile.mimetype};base64,${fs.readFileSync(backFile.path, { encoding: 'base64' })}`;


    const client = await pool.connect();
    let userId;
    
    try {
      await client.query('BEGIN');

      // 1Ô∏è‚É£ Insert into user_data
      const userResult = await client.query(`
        INSERT INTO user_data (
          username, name, date_of_birth, gender,
          nationality, user_id, id_issue_date,
          id_expiry_date, status, email
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'document_uploading', $9)
        RETURNING user_id
      `, [
        req.body.username,
        req.body.name,
        req.body.date_of_birth || null,
        req.body.gender || null,
        req.body.nationality || null,
        req.body.user_id,
        req.body.id_issue_date || null,
        req.body.id_expiry_date || null,
         req.body.email
      ]);

      userId = userResult.rows[0].user_id;
      trace(`User created: ${userId}`);
      
        
        
      

      // 2Ô∏è‚É£ Insert into user_documents (base64 values)
      await client.query(`
        INSERT INTO user_documents (
          user_id, 
          user_document_front_base64, 
          user_document_front_timestamp, 
          user_document_back_base64, 
          user_document_back_timestamp
        ) VALUES ($1, $2, CURRENT_TIMESTAMP, $3, CURRENT_TIMESTAMP)
      `, [
        userId,
        frontBase64,
        backBase64
      ]);

      // 3Ô∏è‚É£ Update login status
      await client.query(`
        UPDATE login 
        SET status = 'document_uploaded'
        WHERE username = $1
      `, [req.body.username]);

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }   
    

    res.json({
      success: true,
      message: "Documents received and stored in base64 format",
      username: req.body.username
    });
    /*
    console.log(userId);
    runOCRInBackground(userId, frontFile, backFile);

    processAdminAssignmentAsync(req.body)
      .then(result => {
        trace(`Agent ${result.agent} assigned to ${req.body.username} in room ${result.roomId}`);
      })
      .catch(err => {
        console.error(`Background processing failed: ${err.message}`);
      }); */

  } catch (error) {
    console.error('Upload endpoint error:', error);
    if (req.files?.document_front) fs.unlinkSync(req.files.document_front[0].path);
    if (req.files?.document_back) fs.unlinkSync(req.files.document_back[0].path);
    
    res.status(500).json({
      success: false,
      error: error.message || 'Upload processing failed'
    });
  }
});

async function runOCRInBackground(userId, frontFile, backFile) {
  const trace = (msg) => console.log(`[OCR:${userId}] ${msg}`);

  const parseDdMmYyyyToIso = (s) => {
    if (!s || typeof s !== "string") return null;
    // Accept 16/10/1989 or 16-10-1989 variants
    const m = s.trim().match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (!m) return null;
    let dd = m[1].padStart(2, "0");
    let mm = m[2].padStart(2, "0");
    let yyyy = m[3];
    if (yyyy.length === 2) {
      // naive 2-digit year handling: assume 19xx or 20xx? keep as-is or reject
      // we'll assume 19xx if >= 50, else 20xx (optional)
      const yy = Number(yyyy);
      yyyy = yy >= 50 ? `19${yyyy}` : `20${yyyy}`;
    }
    return `${yyyy}-${mm}-${dd}`; // ISO date string (yyyy-mm-dd)
  };

  console.log(userId);

  try {
    const formData = new FormData();
    formData.append("front_image", fs.createReadStream(frontFile.path), {
      filename: frontFile.originalname,
      contentType: frontFile.mimetype
    });
    formData.append("back_image", fs.createReadStream(backFile.path), {
      filename: backFile.originalname,
      contentType: backFile.mimetype
    });
    const OCR_URL = "http://164.52.215.144:7089/extract_id_data";
    const maxRetries = 3;
    let attempt = 0;
    let ocrResponse;

    // --- Retry Loop ---
    while (attempt < maxRetries) {
      attempt++;
      try {
        trace(`Attempt ${attempt}/${maxRetries} ‚Üí contacting OCR server...`);
        ocrResponse = await axios.post(OCR_URL, formData, {
          headers: formData.getHeaders(),
          timeout: 60000,
        });
        trace(`OCR request succeeded on attempt ${attempt}`);
        break; // success ‚Üí exit retry loop
      } catch (err) {
        trace(`OCR attempt ${attempt} failed: ${err.message}`);
        if (attempt >= maxRetries) {
          throw err; // exhausted retries
        }
        const wait = 5000 * attempt; // simple backoff
        trace(`Retrying in ${wait / 1000}s...`);
        await new Promise((res) => setTimeout(res, wait));
      }
    }
    
    const ocrData = ocrResponse.data;
    trace("OCR completed");
    logWithTimestamp("Ocr completed");
    
    // Remove portrait data for safe logging
    let logData;
    try {
      logData = JSON.parse(JSON.stringify(ocrData));
      if (logData.front?.portrait) delete logData.front.portrait;
      if (logData.back?.portrait) delete logData.back.portrait;
    } catch (e) {
      logData = "[Unable to stringify OCR response]";
    }
    
    console.log(`[OCR:${userId}] OCR API response (excluding portraits):`, logData);


    // --- Map OCR output shape to DB fields ---
    // The OCR response shape you shared:
    // {
    //   front: { fields: { english_name, arabic_name, id_number, nationality_english, nationality_arabic, ... }, portrait: "<base64>" },
    //   back:  { fields: { dob, doe, card_number, sex_english, sex_arabic, MRZ, ... }, portrait: "<base64>" }
    // }
    const frontFields = (ocrData && ocrData.front && ocrData.front.fields) || {};
    const backFields = (ocrData && ocrData.back && ocrData.back.fields) || {};

    // Normalize / prefer fields:
    const extracted = {
      // dates: convert DD/MM/YYYY -> YYYY-MM-DD (ISO-ish)
      date_of_birth: parseDdMmYyyyToIso(backFields.dob || frontFields.dob || frontFields["Date of Birth"] || backFields["Date of Birth"]) || null,
      date_of_expiry: parseDdMmYyyyToIso(backFields.doe || backFields["Date of Expiry"]) || null,
      // some OCRs may return issue date; try common keys
      date_of_issue: parseDdMmYyyyToIso(backFields.doi || frontFields.doi || frontFields["Date of Issue"]) || null,

      // names
      full_name: frontFields.english_name || frontFields["Full Name"] || frontFields.name || null,
      full_name_arabic: frontFields.arabic_name || frontFields["Full Name-Arabic (U.A.E.)"] || null,

      // identity/document numbers
      identity_card_number: frontFields.id_number || frontFields["Identity Card Number"] || null,
      // prefer explicit card_number on back, fallback to MRZ document number or id_number
      document_number: backFields.card_number || (backFields.MRZ ? (backFields.MRZ.match(/[A-Z0-9]{5,}/) ? backFields.MRZ.match(/[A-Z0-9]{5,}/)[0] : null) : null) || frontFields.id_number || null,

      // nationality and gender
      nationality: frontFields.nationality_english || frontFields["nationality_english"] || frontFields["Nationality"] || null,
      nationality_arabic: frontFields.nationality_arabic || frontFields["Nationality-Arabic (U.A.E.)"] || null,
      gender: backFields.sex_english || backFields["Sex"] || null,
      gender_arabic: backFields.sex_arabic || backFields["Sex-Arabic (U.A.E.)"] || null,

      // MRZ raw for debugging
      mrz: backFields.MRZ || null,

      // portraits (base64 strings) ‚Äî we won't persist them into verification_results here,
      // but we attach them to the extracted object. If you want to persist portraits,
      // add columns to verification_results or store them in user_documents / object storage.
      portrait_front: (ocrData.front && ocrData.front.portrait) || null,
      portrait_back: (ocrData.back && ocrData.back.portrait) || null,
    };

    // Log what we extracted (avoid logging large base64)
    trace(`OCR extracted: name="${extracted.full_name}", id="${extracted.identity_card_number || extracted.document_number}", dob="${extracted.date_of_birth}"`);

    const client = await pool.connect();
    try {
      // Check if a verification_results row already exists for this user
      const existing = await client.query(
        "SELECT user_id FROM verification_results WHERE user_id = $1",
        [userId]
      );

      if (existing.rowCount > 0) {
        // Ì†ΩÌ¥Ñ Update only OCR fields; use COALESCE to avoid overwriting existing values
        await client.query(`
          UPDATE verification_results
          SET 
            date_of_birth = COALESCE(date_of_birth, $2),
            date_of_expiry = COALESCE(date_of_expiry, $3),
            date_of_issue = COALESCE(date_of_issue, $4),
            full_name = COALESCE(full_name, $5),
            full_name_arabic = COALESCE(full_name_arabic, $6),
            identity_card_number = COALESCE(identity_card_number, $7),
            issuing_state_code = COALESCE(issuing_state_code, $8),
            issuing_state_name = COALESCE(issuing_state_name, $9),
            document_number = COALESCE(document_number, $10),
            nationality = COALESCE(nationality, $11),
            nationality_arabic = COALESCE(nationality_arabic, $12),
            gender = COALESCE(gender, $13),
            gender_arabic = COALESCE(gender_arabic, $14),
            mrz = COALESCE(mrz, $15),
            portrait_front_base64 = COALESCE(portrait_front_base64, $16)
          WHERE user_id = $1
        `, [
          userId,
          extracted.date_of_birth,
          extracted.date_of_expiry,
          extracted.date_of_issue,
          extracted.full_name,
          extracted.full_name_arabic,
          extracted.identity_card_number,
          null, // issuing_state_code
          null, // issuing_state_name
          extracted.document_number,
          extracted.nationality,
          extracted.nationality_arabic,
          extracted.gender,
          extracted.gender_arabic,
          extracted.mrz,
          extracted.portrait_front // base64 string or null
        ]);

        logWithTimestamp("OCR results updated in existing row");
      } else {
        // ‚ûï Insert new row
        await client.query(`
          INSERT INTO verification_results (
            user_id,
            date_of_birth,
            date_of_expiry,
            date_of_issue,
            full_name,
            full_name_arabic,
            identity_card_number,
            issuing_state_code,
            issuing_state_name,
            document_number,
            nationality,
            nationality_arabic,
            gender,
            gender_arabic,
            mrz,
            portrait_front_base64
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
          )
        `, [
          userId,
          extracted.date_of_birth,
          extracted.date_of_expiry,
          extracted.date_of_issue,
          extracted.full_name,
          extracted.full_name_arabic,
          extracted.identity_card_number,
          null,
          null,
          extracted.document_number,
          extracted.nationality,
          extracted.nationality_arabic,
          extracted.gender,
          extracted.gender_arabic,
          extracted.mrz,
          extracted.portrait_front
        ]);

        trace("OCR results inserted");
      }
    } finally {
      client.release();
    }

  } catch (err) {
    console.error(`[OCR:${userId}] failed:`, err.message || err);
  } finally {
    // Ì†æÌ∑π Cleanup happens here, after OCR is done (success or fail)
    try {
      fs.unlinkSync(frontFile.path);
      fs.unlinkSync(backFile.path);
      trace("Temp files cleaned up");
    } catch (e) {
      console.warn(`[OCR:${userId}] cleanup failed:`, e.message || e);
    }
  }
}




async function processAdminAssignmentAsync(userId) {
  const trace = (message) => console.log(`[AGENT-ASSIGN:${userId}] ${message}`);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
/*
    // 1. Get user ID with retry
    let userResult;
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts) {
      userResult = await client.query(
        `SELECT user_id FROM user_data WHERE username = $1`,
        [username]
      );
      if (userResult.rows.length > 0) break;
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempts));
    }

    if (!userResult?.rows[0]) {
      throw new Error('User record not found after retries');
    }
    const userId = userResult.rows[0].user_id;  */

    // 2. Assign first available agent (wait if none are available)
    let agentResult;
    while (true) {
      agentResult = await client.query(`
        WITH available_admin AS (
          SELECT user_id, username
          FROM adminlogin
          WHERE status = 'active'
            AND is_available = true
          ORDER BY created_at ASC
          LIMIT 1
          FOR UPDATE   
        )
        UPDATE adminlogin
        SET is_available = false,
            last_assignment = NOW()
        FROM available_admin
        WHERE adminlogin.user_id = available_admin.user_id
        RETURNING adminlogin.user_id AS agent_id, adminlogin.username;
      `);

      if (agentResult.rows[0]) break;  // agent assigned
      trace('No available agents, waiting 2 seconds...');
      await new Promise(resolve => setTimeout(resolve, 2000));  // wait before retrying
    }

    const agent = agentResult.rows[0];
    trace(`Assigned agent: ${agent.username}`);

    // 3. Create video room
    const roomId = `room-${uuidv4()}`;
    await client.query(`
      INSERT INTO video_rooms (
        user_id, admin_id, room_id, status, created_at
      ) VALUES ($1, $2, $3, 'pending', NOW())
    `, [userId, agent.agent_id, roomId]);

    // 4. Update user record
    await client.query(`
      UPDATE user_data 
      SET assigned_to = $1,
          status = 'pending'
      WHERE user_id = $2
    `, [agent.username, userId]);

    await client.query('COMMIT');
    trace(`Room ${roomId} created successfully`);

    return {
      success: true,
      roomId,
      agent: agent.username,
      userId,
      adminId: agent.agent_id
    };

  } catch (error) {
    await client.query('ROLLBACK');
    trace(`Assignment failed: ${error.message}`);

    // Retry after delay if not caused by no available agents
    setTimeout(() => processAdminAssignmentAsync(userId), 5000);
    throw error;
  } finally {
    client.release();
  }
}


//user-side kyc summary
app.get("/api/kyc-summary/:username", async (req, res) => {
  const { username } = req.params;

  try {
    const query = `
      SELECT 
        ud.name AS "Full Name",
        ud.email AS "Email",
        TO_CHAR(ud.date_of_birth, 'YYYY-MM-DD') AS "Date of Birth",
        ud.gender AS "Gender",
        ud.nationality AS "Nationality",
        ud.user_id AS "ID Number",
        TO_CHAR(ud.id_issue_date, 'YYYY-MM-DD') AS "ID Issue Date",
        TO_CHAR(ud.id_expiry_date, 'YYYY-MM-DD') AS "ID Expiry Date",
        ud.status AS "Status",
        doc.user_document_front_base64 AS "Document Front",
        doc.user_document_back_base64 AS "Document Back",
        doc.captured_image_base64 AS "Face Image"
      FROM user_data ud
      LEFT JOIN user_documents doc ON ud.user_id = doc.user_id
      WHERE ud.username = $1
      LIMIT 1
    `;

    const { rows } = await pool.query(query, [username]);

    if (rows.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json(rows[0]);
  } catch (error) {
    console.error("Error fetching verification results:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});






app.get("/api/verification-results/:userId", async (req, res) => {
  const { userId } = req.params;

  try {
    const query = `
      SELECT 
        nationality AS "Nationality",
        full_name AS "Full Name",
        identity_card_number AS "Identity Card Number",
        TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS "Date of Birth",
        TO_CHAR(date_of_issue, 'YYYY-MM-DD') AS "Date of Issue",
        TO_CHAR(date_of_expiry, 'YYYY-MM-DD') AS "Date of Expiry",
        issuing_state_name AS "Issuing State Name",
        issuing_state_code AS "Issuing State Code",
        full_name_arabic AS "Full Name-Arabic (U.A.E.)",
        liveness_score, face_11_matched,face_1n_match_found
      FROM verification_results
      WHERE user_id = $1
      LIMIT 1
    `;

    const { rows } = await pool.query(query, [userId]);

    if (rows.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json(rows[0]);
  } catch (error) {
    console.error("Error fetching user details:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});



// New endpoint to check user status
app.get('/api/user-status/:username', async (req, res) => {
  const { username } = req.params;

  try {
    const result = await pool.query(`
      SELECT 
        u.status AS user_status,
        vr.room_id,
        al.username AS agent
      FROM user_data u
      LEFT JOIN video_rooms vr ON u.user_id = vr.user_id
        AND vr.status IN ('pending', 'active')
      LEFT JOIN adminlogin al ON vr.admin_id::int = al.user_id
      WHERE u.username = $1
      ORDER BY vr.created_at DESC
      LIMIT 1;
    `, [username]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    const row = result.rows[0];
    res.json({
      status: row.user_status || 'pending',
      room_id: row.room_id || null,
      agent: row.agent || null
    });

  } catch (err) {
    console.error('Status check failed:', err);
    res.status(500).json({ error: "Status check failed" });
  }
});



app.get('/api/get-room-id', async (req, res) => {
  const { user_id, agent_username } = req.query;

  if (!user_id || !agent_username) {
    return res.status(400).json({ error: 'user_id and agent_username are required' });
  }

  try {
    // 1. Check if there's already a pending room for the user (reuse it)
    const existingRoom = await pool.query(
      `SELECT room_id FROM video_rooms
       WHERE user_id = $1 AND status = 'pending'
       ORDER BY created_at DESC LIMIT 1`,
      [user_id]
    );

    if (existingRoom.rows.length > 0) {
      return res.json({ room_id: existingRoom.rows[0].room_id });
    }

    // 2. Get the agent's ID
    const agentResult = await pool.query(
      `SELECT user_id AS admin_id FROM adminlogin WHERE username = $1`,
      [agent_username]
    );

    if (agentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    const admin_id = agentResult.rows[0].admin_id;

    // 3. Create a new room
    const room_id = `room-${uuidv4()}`;
    await pool.query(
      `INSERT INTO video_rooms (user_id, admin_id, room_id, status, created_at)
       VALUES ($1, $2, $3, 'pending', NOW())`,
      [user_id, admin_id, room_id]
    );

    return res.json({ room_id });

  } catch (err) {
    console.error('Room ID error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});



//to get the details of user and agent for video call
router.get('/api/users/:id', async (req, res) => {
  const sessionId = req.params.id;

  try {
    const result = await pool.query(
      `SELECT u.*, a.user_id AS assigned_to_id 
       FROM user_data u 
       LEFT JOIN adminlogin a 
       ON LOWER(u.assigned_to) = LOWER(a.username)
       WHERE u.user_id = $1`,
      [sessionId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching user details:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Agent login
app.post('/agent/login', async (req, res) => {
  const { username } = req.body;

  try {
    const result = await pool.query(
      'SELECT * FROM adminlogin WHERE username = $1',
      [username]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ status: 'fail', message: 'Invalid username' });
    }

    return res.json({ status: 'success', message: 'Login successful', username });
  } catch (e) {
    console.error(e);
    res.status(500).json({ status: 'error', message: e.message });
  }
});

// GET /agent/users?agent_name=agent007
app.get('/agent/users', async (req, res) => {
  const { agent_name } = req.query;

  try {
    let query = 'SELECT * FROM user_data';
    let values = [];

    if (agent_name && agent_name !== 'agentadmin') {
      query += ' WHERE assigned_to = $1';
      values.push(agent_name);
    }

    const result = await pool.query(query, values);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});
 
app.get('/agent/users/stats', async (req, res) => {
  const agentName = req.query.agent; // agent name should be passed as query param

  try {
    let queryFilter = '';
    const queryParams = [];

    if (agentName && agentName.toLowerCase() !== 'admin') {
      queryFilter = 'WHERE assigned_to = $1';
      queryParams.push(agentName);
    }

    const total = await pool.query(
      `SELECT COUNT(*) FROM user_data ${queryFilter}`,
      queryParams
    );

    const pendingStatuses = ['pending', 'claim-to-review', 'in-progress', 'document_uploaded', 'review'];
    const pending = await pool.query(
      `SELECT COUNT(*) FROM user_data ${queryFilter ? queryFilter + ' AND' : 'WHERE'} status = ANY($${queryParams.length + 1})`,
      [...queryParams, pendingStatuses]
    );

    const completed = await pool.query(
      `SELECT COUNT(*) FROM user_data ${queryFilter ? queryFilter + ' AND' : 'WHERE'} status = 'completed'`,
      queryParams
    );

    const rejected = await pool.query(
      `SELECT COUNT(*) FROM user_data ${queryFilter ? queryFilter + ' AND' : 'WHERE'} status = 'rejected'`,
      queryParams
    );

    const totalWithStatus = await pool.query(
      `SELECT COUNT(*) FROM user_data ${queryFilter ? queryFilter + ' AND' : 'WHERE'} status IS NOT NULL`,
      queryParams
    );

    const totalSessions = +total.rows[0].count;
    const pendingSessions = +pending.rows[0].count;
    const completedToday = +completed.rows[0].count;
    const rejectedCount = +rejected.rows[0].count;
    const totalWith = +totalWithStatus.rows[0].count;

    const rejectionRate = totalWith
      ? ((rejectedCount / totalWith) * 100).toFixed(2) + '%'
      : '0%';

    res.json({
      total_sessions: totalSessions,
      pending_sessions: pendingSessions,
      completed_today: completedToday,
      rejection_rate: rejectionRate,
    });
  } catch (err) {
    console.error('Error fetching stats:', err);
    res.status(500).json({ error: 'Failed to retrieve stats' });
  }
});

/*
app.post('/api/users/:user_id/assign-agent', async (req, res) => {
  const { user_id } = req.params;

  try {
    const result = await pool.query(
      'SELECT username FROM users WHERE user_id = $1',
      [user_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const username = result.rows[0].username;

    // Call your existing assignment logic
    const assignment = await processAdminAssignmentAsync({ username });

    res.json({
      message: 'Agent assigned successfully',
      assigned_to: assignment.agent,
      room_id: assignment.roomId,
      user_id: assignment.userId,
      admin_id: assignment.adminId
    });
  } catch (err) {
    console.error('Error during agent assignment:', err);
    res.status(500).json({ error: 'Agent assignment failed' });
  }
});*/

//PUT /api/users/:user_id/status - Manually update user status
app.put('/api/users/:user_id/claim-status-assign', async (req, res) => {
  const { user_id } = req.params;
  const { status,assigned_to,is_claim } = req.body;
  if (!status) {
    return res.status(400).json({ error: 'Status is required' });
  }

  try {
    const result = await pool.query(`
      UPDATE user_data
      SET status = $1, assigned_to=$2,is_claim=$3
      WHERE user_id = $4
    `, [status,assigned_to,is_claim, user_id]);

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({success:true, message: 'Status updated successfully' });
  } catch (err) {
    console.error('Error updating status:', err);
    res.status(500).json({ error: 'Status update failed' });
  }
});



//after call end the status updated to review
app.put("/api/users/:id/status", async (req, res) => {
  const userId =  (req.params.id);
  const { status } = req.body;

  if (!status) {
    return res.status(400).json({ error: "Status is required" });
  }

  try {
    const result = await pool.query(
      "UPDATE user_data SET status = $1 WHERE user_id = $2 RETURNING *",
      [status, userId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    return res.json({
      message: "Status updated",
      success:true,
      user: result.rows[0],
    });
  } catch (err) {
    console.error("DB error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
});
/* 
app.post('/api/verification-results', async (req, res) => {
  const client = await pool.connect();
  console.log('Incoming payload:', JSON.stringify(req.body, null, 2));
  try {
    const { user_id, result } = req.body || {};

    // Validate inputs
    if (typeof user_id !== 'number' || !Number.isInteger(user_id)) {
      return res.status(400).json({ error: 'user_id (integer) is required' });
    }
    if (!result || typeof result !== 'object') {
      return res.status(400).json({ error: 'result object is required' });
    }

    // Extract values from result
    const matchedRaw = result?.face_verification?.matched;
    const scoreRaw   = result?.face_verification?.score;
    const matchesRaw = result?.face_1N_verification?.matches_found;
    const liveness   = result?.liveness.score;
    // Normalize to table types
    const face_11_matched =
      typeof matchedRaw === 'boolean' ? matchedRaw : null;

    let face_11_score = null;
    if (typeof scoreRaw === 'number') {
      face_11_score = Number(scoreRaw.toFixed(4));
    } else if (typeof scoreRaw === 'string' && scoreRaw.trim() !== '') {
      const n = Number(scoreRaw);
      face_11_score = Number.isFinite(n) ? Number(n.toFixed(4)) : null;
    }
    
    let liveness_score=null;
    if(typeof liveness === 'number') {
      liveness_score = Number(liveness.toFixed(4));
    } else if(typeof liveness === 'string' && liveness.trim() !== '') {
      const n = Number(liveness);
      liveness_score = Number.isFinite(n) ? Number(n.toFixed(4)) : null;
    }

    let face_1n_match_found = null; // boolean ‚Äî true if matches_found > 0
    if (typeof matchesRaw === 'number') {
      face_1n_match_found = matchesRaw > 0;
    } else if (typeof matchesRaw === 'string' && matchesRaw.trim() !== '') {
      const n = Number(matchesRaw);
      face_1n_match_found = Number.isFinite(n) ? n > 0 : null;
    }

    await client.query('BEGIN');

    // Try UPDATE first
    const updateQ = `
      UPDATE verification_results
         SET face_11_matched = $2,
             face_11_score = $3,
             face_1n_match_found = $4,
             liveness_score=$5,
             created_at = CURRENT_TIMESTAMP
       WHERE user_id = $1
       RETURNING id, user_id, created_at, face_11_matched, face_11_score, face_1n_match_found,liveness_score
    `;
    const updateParams = [user_id, face_11_matched, face_11_score, face_1n_match_found,liveness_score];
    const upd = await client.query(updateQ, updateParams);
    
    let record;
    if (upd.rowCount === 1) {
      record = upd.rows[0];
    } else {
      // No existing row for this user_id ‚Üí INSERT
      const insertQ = `
        INSERT INTO verification_results
          (user_id, face_11_matched, face_11_score, face_1n_match_found,liveness_score)
        VALUES ($1, $2, $3, $4,$5)
        RETURNING id, user_id, created_at, face_11_matched, face_11_score, face_1n_match_found,liveness_score
      `;
      const ins = await client.query(insertQ, updateParams);
      record = ins.rows[0];
    }

    await client.query('COMMIT');
    return res.status(200).json({ success: true, record });
  } 
  catch (err) {
    await client.query('ROLLBACK');
    console.error('Upsert verification_results failed:', err);
    return res.status(500).json({ success: false, error: err.message });
    
  } 
  finally {
    client.release();
  }
});*/

app.post('/api/verification-results', async (req, res) => {
  const client = await pool.connect();
  try {
    console.log('Incoming verification result payload:', JSON.stringify(req.body, null, 2));

    const { user_id, result } = req.body || {};

   
    if (!user_id || typeof user_id !== 'string') {
      return res.status(400).json({ error: 'Valid string user_id is required' });
    }


    if (!result || typeof result !== 'object') {
      return res.status(400).json({ error: 'result object is required' });
    }

    const matchedRaw = result?.face_verification?.matched;
    const scoreRaw = result?.face_verification?.score;
    const matchesRaw = result?.face_1N_verification?.matches_found;
    const liveness = result?.liveness?.score;

    const face_11_matched = typeof matchedRaw === 'boolean' ? matchedRaw : null;

    let face_11_score = null;
    if (typeof scoreRaw === 'number') {
      face_11_score = Number(scoreRaw.toFixed(4));
    } else if (typeof scoreRaw === 'string' && scoreRaw.trim() !== '') {
      const n = Number(scoreRaw);
      face_11_score = Number.isFinite(n) ? Number(n.toFixed(4)) : null;
    }

    let liveness_score = null;
    if (typeof liveness === 'number') {
      liveness_score = Number(liveness.toFixed(4));
    } else if (typeof liveness === 'string' && liveness.trim() !== '') {
      const n = Number(liveness);
      liveness_score = Number.isFinite(n) ? Number(n.toFixed(4)) : null;
    }

    let face_1n_match_found = null;
    if (typeof matchesRaw === 'number') {
      face_1n_match_found = matchesRaw > 0;
    } else if (typeof matchesRaw === 'string' && matchesRaw.trim() !== '') {
      const n = Number(matchesRaw);
      face_1n_match_found = Number.isFinite(n) ? n > 0 : null;
    }

    console.log('Normalized values:', {
      face_11_matched,
      face_11_score,
      face_1n_match_found,
      liveness_score
    });

    await client.query('BEGIN');

    const updateQ = `
      UPDATE verification_results
         SET face_11_matched = $2,
             face_11_score = $3,
             face_1n_match_found = $4,
             liveness_score = $5,
             created_at = CURRENT_TIMESTAMP
       WHERE user_id = $1
       RETURNING  user_id, created_at, face_11_matched, face_11_score, face_1n_match_found, liveness_score
    `;
    const updateParams = [user_id, face_11_matched, face_11_score, face_1n_match_found, liveness_score];
    const upd = await client.query(updateQ, updateParams);

    let record;
    if (upd.rowCount === 1) {
      record = upd.rows[0];
    } else {
      const insertQ = `
        INSERT INTO verification_results
          (user_id, face_11_matched, face_11_score, face_1n_match_found, liveness_score)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING  user_id, created_at, face_11_matched, face_11_score, face_1n_match_found, liveness_score
      `;
      const ins = await client.query(insertQ, updateParams);
      record = ins.rows[0];
    }

    await client.query('COMMIT');
    return res.status(200).json({ success: true, record });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Upsert verification_results failed:', err.stack || err);
    return res.status(500).json({ success: false, error: err.message });
  } finally {
    client.release();
  }
});



//get user_data
app.get('/api/get-user/:userId', async (req, res) => {
  const { userId } = req.params;

  try {
    const result = await pool.query(
      `SELECT * FROM user_data WHERE user_id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    console.error('Error fetching user:', err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

app.get('/get-id-number/:userId', async (req, res) => {
  const { userId } = req.params;

  try {
    const result = await pool.query(
      'SELECT id_number FROM user_data WHERE user_id = $1',
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json({ id_number: result.rows[0].id_number });
  } catch (err) {
    console.error('Error fetching id_number:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ‚úÖ Get user images
app.get('/api/get-images/:userId', async (req, res) => {
  const { userId } = req.params;

  try {
    const result = await pool.query(
      `SELECT user_id,
              agent_document_front_base64,
              agent_document_back_base64,
              captured_image_base64
       FROM user_documents
       WHERE user_id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'No documents found' });
    }

    res.json({ success: true, documents: result.rows[0] });
  } catch (err) {
    console.error('Error fetching images:', err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});






// GET /api/timeslots?day_date=YYYY-MM-DD
app.get('/api/timeslots', async (req, res) => {
  try {
    const day_date = req.query.day_date;
    if (!day_date) return res.status(400).json({ error: 'Missing day_date' });

    const SLOT_MINUTES = 30;
    const START_HOUR = 9;
    const END_HOUR = 18;

    const slots = [];
    let index = 0;
    for (let h = START_HOUR; h < END_HOUR; h++) {
      for (let m = 0; m < 60; m += SLOT_MINUTES) {
        const start = new Date(`${day_date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`);
        const end = new Date(start.getTime() + SLOT_MINUTES * 60000);
        const label = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} - ${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
        slots.push({
          slot_index: index++,
          time_label: label,
          start_iso: start.toISOString(),
          end_iso: end.toISOString(),
          duration_minutes: SLOT_MINUTES,
          available: true, // placeholder, will be computed
          seats_total: 0,
          seats_taken: 0
        });
      }
    }

    // Get all active agents (count only)
    const agentsRes = await pool.query(
      `SELECT user_id FROM adminlogin WHERE status='active'`
    );
    const agents = agentsRes.rows.map(r => r.user_id);
    const totalAgents = agents.length;

    if (totalAgents === 0) {
      // set available false, seats_total 0
      return res.json(slots.map(s => ({ ...s, available: false, seats_total: 0, seats_taken: 0 })));
    }

    // Build a map from slot (by start_iso) to slot object for fast lookup
    const slotMap = new Map(slots.map(s => [s.start_iso, s]));

    // Get appointments for that date with status in ('scheduled','pending','ongoing') 
    // (pending counts against capacity as "seat blocked")
    const apptsRes = await pool.query(
      `SELECT agent_id, start_time, end_time, status, slot_index
       FROM appointments
       WHERE day_date = $1 AND status IN ('scheduled', 'ongoing', 'pending')`,
      [day_date]
    );
    const appts = apptsRes.rows;

    // Count seats taken per slot_index (preferred) falling back to start_time matching
    const seatsBySlotIndex = new Map();
    for (const a of appts) {
      // prefer slot_index if it's present and known; otherwise match by start_time
      const idx = (a.slot_index != null) ? String(a.slot_index) : null;
      if (idx != null) {
        seatsBySlotIndex.set(idx, (seatsBySlotIndex.get(idx) || 0) + 1);
      } else {
        // attempt to map by start_time ISO
        const st = new Date(a.start_time).toISOString();
        const sObj = slotMap.get(st);
        if (sObj) {
          sObj.seats_taken = (sObj.seats_taken || 0) + 1;
        }
      }
    }

    // Apply counts to slots
    for (const s of slots) {
      const idxKey = String(s.slot_index);
      const taken = seatsBySlotIndex.get(idxKey) || s.seats_taken || 0;
      s.seats_total = totalAgents;
      s.seats_taken = taken;
      s.available = (taken < totalAgents);
    }

    return res.json(slots);
  } catch (err) {
    console.error('GET /api/timeslots error:', err);
    res.status(500).json({ error: 'Failed to fetch timeslots' });
  }
});




/**
 * POST /api/book
 * Body: {
 *   user_id,                    // required - existing user id
 *   start_time,                 // required - ISO string (UTC recommended)
 *   duration_minutes,           // required - integer
 *   document_id?,               // optional
 *   slot_index?,                // optional (for UI mapping)
 *   day_date?                   // optional YYYY-MM-DD (used for convenience)
 * }
 *
 * Response:
 *  201 => { appointment: {...}, assigned_agent_id: <int>, message: '...' }
 *  400 => validation errors
 *  404 => user not found
 *  409 => conflict (no agents or time overlap)
 *  500 => server error
 *
 * NOTE: Make sure your appointments table has:
 *   time_range tstzrange NOT NULL
 *   and an exclusion constraint: EXCLUDE USING gist (agent_id WITH =, time_range WITH &&)
 */
app.post('/api/book', async (req, res) => {
  const {
    user_id,
    username,
    name,
    email,
    date_of_birth,
    gender,
    nationality,
    start_time,
    duration_minutes,
    slot_index = null,
    day_date = null,
    // Individual document fields (no array)
    user_document_front_base64 = null,
    user_document_back_base64 = null,
  } = req.body || {};

  if (!user_id || !start_time || !duration_minutes) {
    return res.status(400).json({ error: 'Missing required fields: user_id, start_time, duration_minutes' });
  }

  const start = new Date(start_time);
  if (Number.isNaN(start.getTime())) {
    return res.status(400).json({ error: 'Invalid start_time' });
  }

  const duration = Number(duration_minutes);
  if (!Number.isFinite(duration) || duration <= 0) {
    return res.status(400).json({ error: 'Invalid duration_minutes' });
  }

  const end = new Date(start.getTime() + duration * 60000);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1) Upsert user_data
    const upsertUserSql = `
      INSERT INTO user_data (user_id, name, email, date_of_birth, gender, nationality)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (user_id) DO UPDATE
        SET name = COALESCE(EXCLUDED.name, user_data.name),
            email = COALESCE(EXCLUDED.email, user_data.email),
            date_of_birth = COALESCE(EXCLUDED.date_of_birth, user_data.date_of_birth),
            gender = COALESCE(EXCLUDED.gender, user_data.gender),
            nationality = COALESCE(EXCLUDED.nationality, user_data.nationality)
      RETURNING user_id;
    `;
    await client.query(upsertUserSql, [
      user_id,
      name || null,
      email || null,
      date_of_birth || null,
      gender || null,
      nationality || null,
    ]);

    // 2) Upsert user_documents (individual fields) - only if any of the fields were provided
    // We'll RETURN the stored values so we can include them in the response.
    let returnedUserDocuments = null;
    if (user_document_front_base64 || user_document_back_base64) {
      const upsertDocsSql = `
        INSERT INTO user_documents (
          user_id,
          user_document_front_base64,
          user_document_back_base64,
          last_updated
        )
        VALUES ($1, $2, $3, NOW())
        ON CONFLICT (user_id) DO UPDATE
          SET user_document_front_base64 = COALESCE(EXCLUDED.user_document_front_base64, user_documents.user_document_front_base64),
              user_document_back_base64  = COALESCE(EXCLUDED.user_document_back_base64, user_documents.user_document_back_base64),
              last_updated               = NOW()
        RETURNING
          user_id,
          user_document_front_base64,
          user_document_back_base64,
          last_updated;
      `;
      const upsertDocsParams = [
        user_id,
        user_document_front_base64 || null,
        user_document_back_base64 || null,
      ];

      const docRes = await client.query(upsertDocsSql, upsertDocsParams);
      if (docRes.rows && docRes.rows[0]) {
        returnedUserDocuments = {
          user_id: docRes.rows[0].user_id,
          user_document_front_base64: docRes.rows[0].user_document_front_base64 || null,
          user_document_back_base64: docRes.rows[0].user_document_back_base64 || null,
          last_updated: docRes.rows[0].last_updated || null,
        };
      }
    }

    // 3) Check seats / capacity
    const agentsRes = await client.query(`SELECT COUNT(*) AS cnt FROM adminlogin WHERE status = 'active'`);
    const totalAgents = Number(agentsRes.rows[0]?.cnt || 0);
    if (totalAgents === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'No active agents available' });
    }

    let seatsTaken = 0;
    const dayDateToUse = day_date || start.toISOString().split('T')[0];

    if (slot_index != null) {
      const countRes = await client.query(
        `SELECT COUNT(*) AS cnt FROM appointments WHERE day_date = $1 AND slot_index = $2 AND status IN ('scheduled')`,
        [dayDateToUse, slot_index]
      );
      seatsTaken = Number(countRes.rows[0]?.cnt || 0);
    } else {
      const countRes = await client.query(
        `SELECT COUNT(*) AS cnt FROM appointments WHERE day_date = $1 AND status IN ('scheduled') AND NOT (end_time <= $2 OR start_time >= $3)`,
        [dayDateToUse, start.toISOString(), end.toISOString()]
      );
      seatsTaken = Number(countRes.rows[0]?.cnt || 0);
    }

    if (seatsTaken >= totalAgents) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Selected timeslot is fully booked' });
    }

       // 4) Insert appointment
    const insertApptSql = `
      INSERT INTO appointments
        (user_id, agent_id, time_range, start_time, end_time, duration_minutes, slot_index, day_date, status)
      VALUES
        ($1, NULL, tstzrange($2::timestamptz, $3::timestamptz, '[)'), $2::timestamptz, $3::timestamptz, $4, $5, $6, 'scheduled')
      RETURNING id, user_id, agent_id, start_time, end_time, duration_minutes, day_date, status, slot_index;
    `;
    const insertParams = [
      user_id,
      start.toISOString(),
      end.toISOString(),
      duration,
      slot_index,
      dayDateToUse,
    ];

    const insertRes = await client.query(insertApptSql, insertParams);
    const appointment = insertRes.rows[0];

    // 5) Update user_data status to 'scheduled'
    const updateUserStatusSql = `
      UPDATE user_data
      SET status = 'scheduled'
      WHERE user_id = $1;
    `;
    await client.query(updateUserStatusSql, [user_id]);

    await client.query('COMMIT');
    
        // --- AFTER COMMIT: kick off background tasks (OCR + agent assignment) ---
    try {
      // FIRE & FORGET OCR: only if we have base64 images
      (async () => {
        try {
          // pick whichever base64 we persisted in returnedUserDocuments OR request-level ones
          const frontBase64 = (returnedUserDocuments && returnedUserDocuments.user_document_front_base64)
            || user_document_front_base64;
          const backBase64 = (returnedUserDocuments && returnedUserDocuments.user_document_back_base64)
            || user_document_back_base64;

          if (frontBase64 && backBase64) {
            // helper to create a temp file from a data URL or plain base64
            const makeTempFileFromBase64 = (b64, label) => {
              // strip data:...;base64, if present
              const raw = b64.includes(',') ? b64.split(',')[1] : b64;
              const buffer = Buffer.from(raw, 'base64');

              const filename = `${user_id}_${label}_${uuidv4()}.jpg`; // default to jpg; change if you detect mime
              const tmpPath = path.join(os.tmpdir(), filename);
              fs.writeFileSync(tmpPath, buffer);
              return {
                path: tmpPath,
                originalname: filename,
                mimetype: 'image/jpeg' // change detection logic if you need to support png, etc.
              };
            };

            const frontFile = makeTempFileFromBase64(frontBase64, 'front');
            const backFile = makeTempFileFromBase64(backBase64, 'back');

            // call runOCRInBackground but do not await it (it will cleanup files)
            try {
              runOCRInBackground(user_id, frontFile, backFile);
              console.log(`[BOOK:${user_id}] OCR job started`);
            } catch (ocrStartErr) {
              console.error(`[BOOK:${user_id}] Failed to start OCR job:`, ocrStartErr);
              // cleanup if the helper didn't handle cleanup
              try { fs.unlinkSync(frontFile.path); } catch(e) {}
              try { fs.unlinkSync(backFile.path); } catch(e) {}
            }
          } else {
            console.log(`[BOOK:${user_id}] No images available for OCR`);
          }
        } catch (bgErr) {
          console.error(`[BOOK:${user_id}] OCR background error:`, bgErr);
        }
      })();
  /*
      // FIRE & FORGET agent assignment: we want to assign an agent and then update appointment record
      (async () => {
        try {
          // prepare body expected by processAdminAssignmentAsync.
          // That function looks up user by username, but we may only have user_id.
          // If you have username, pass it; otherwise we can pass { username: existingUserName } after read.
          // For safety, try to read username from user_data first.
          const client2 = await pool.connect();
          try {
            //const uRes = await client2.query(`SELECT username FROM user_data WHERE user_id = $1`, [user_id]);
            //const username = uRes.rows[0] ? uRes.rows[0].username : null;

            //const assignBody = { username: username || '', user_id }; // adjust processAdminAssignmentAsync to accept user_id fallback if needed

            // call assignment function
            const assignResult = await processAdminAssignmentAsync(user_id);
            console.log(`[BOOK:${user_id}] Agent assignment result:`, assignResult);

            // if assignment succeeded, update appointments and user_data with agent details
            if (assignResult && assignResult.success && assignResult.adminId) {
              const dbClient = await pool.connect();
              try {
                await dbClient.query('BEGIN');
                await dbClient.query(
                  `UPDATE appointments SET agent_id = $1 WHERE id = $2`,
                  [assignResult.adminId, appointment.id]
                );
                await dbClient.query(
                  `UPDATE user_data SET assigned_to = $1 WHERE user_id = $2`,
                  [assignResult.agent, user_id]
                );
                await dbClient.query('COMMIT');
                console.log(`[BOOK:${user_id}] Appointment ${appointment.id} updated with agent ${assignResult.agent}`);
              } catch (uErr) {
                try { await dbClient.query('ROLLBACK'); } catch (e) {}
                console.error(`[BOOK:${user_id}] Failed to persist agent assignment:`, uErr);
              } finally {
                dbClient.release();
              }

              // optional: send notification/email to user and agent about assignment
              // sendAssignmentNotification(assignResult.agent, user_id, appointment.id)
            }
          } finally {
            client2.release();
          }
        } catch (assignErr) {
          console.error(`[BOOK:${user_id}] Agent assignment background error:`, assignErr);
          // (Optional) schedule a retry via setTimeout or better: push to a queue
        }
      })(); */

    } catch (bgStartErr) {
      console.error('[BOOK] Failed to start background tasks:', bgStartErr);
      
    }

    
    
    
    console.log('[BOOK] Appointment created:', appointment);
    console.log('[BOOK] user_data status updated to "scheduled" for user_id:', user_id);


    // 5) Trigger KYC scheduling email (non-blocking)
    if (email) {
      const timeLabel = `${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - ${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const dateStr = start.toISOString().split('T')[0];
      const officerName = 'To be assigned';

      (async () => {
        try {
          console.log('[MAIL] Sending KYC appointment email to:', email);
          await sendKYCEmail(email, 'scheduled', user_id, {
            name,
            date: dateStr,
            timeLabel,
            officer: officerName,
            appointmentId: appointment.id,
          });
          console.log('[MAIL] KYC appointment email sent successfully to', email);
        } catch (mailErr) {
          console.error('[MAIL] Failed to send KYC appointment email:', mailErr);
        }
      })();
    }

    return res.status(201).json({
      appointment,
      assigned_agent_id: null,
      assigned_agent_username: null,
      user_documents: returnedUserDocuments || {},
      message: 'Appointment created and pending agent assignment. Confirmation email sent.',
    });

  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) { /* ignore */ }
    console.error('POST /api/book error:', err);

    // handle specific Postgres error code for exclusion/overlap if you used an exclusion constraint
    if (err && err.code === '23P01') {
      return res.status(409).json({ error: 'Requested time overlaps with an existing appointment for this agent' });
    }

    return res.status(500).json({ error: 'Failed to create appointment' });
  } finally {
    // ensure the client is always released
    try { client.release(); } catch (e) { /* ignore */ }
  }
});




app.get('/api/officer/dashboard', async (req, res) => {
  const client = await pool.connect();
  try {
    let { agent_id } = req.query;
    let agentIdNumeric = null;

    // normalize agent_id: numeric string -> numeric, otherwise try lookup by username
    if (agent_id !== undefined && agent_id !== null && String(agent_id).trim() !== '') {
      const candidate = String(agent_id).trim();
      if (/^\d+$/.test(candidate)) {
        agentIdNumeric = parseInt(candidate, 10);
      } else {
        const lookup = await client.query(
          'SELECT user_id FROM adminlogin WHERE username = $1 LIMIT 1',
          [candidate]
        );
        if (lookup.rows.length > 0) agentIdNumeric = lookup.rows[0].user_id;
        else agentIdNumeric = null; // fallback to global
      }
    }
    const agentAsText = agentIdNumeric != null ? String(agentIdNumeric) : null;

    /* ---------------------------
       Check verification_results schema (to know which columns we can safely reference)
       --------------------------- */
    let verificationExists = false;
    let verificationCols = [];
    try {
      const vrCheck = await client.query(`SELECT to_regclass('public.verification_results') IS NOT NULL AS exists;`);
      verificationExists = vrCheck.rows[0].exists;
      if (verificationExists) {
        const colsRes = await client.query(
          `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='verification_results';`
        );
        verificationCols = colsRes.rows.map(r => r.column_name);
      }
    } catch (e) {
      verificationExists = false;
      verificationCols = [];
    }

    /* ---------------------------
       1) Sessions
       --------------------------- */
    const sessionsSql = `
      SELECT
        a.id AS appointment_id,
        ud.user_id,
        COALESCE(ud.name, ud.username, '') AS user_name,
        a.start_time,
        a.end_time,
        a.status AS appointment_status,
        a.duration_minutes,
        a.agent_id,
        al.username AS officer_username,
        vr.room_id AS video_room_id
      FROM appointments a
      JOIN user_data ud ON ud.user_id = a.user_id
      LEFT JOIN adminlogin al ON al.user_id::bigint = a.agent_id::bigint
      LEFT JOIN video_rooms vr ON vr.user_id = ud.user_id
      WHERE a.start_time > (now() - interval '2 days')
      ${agentIdNumeric != null ? ' AND a.agent_id = $1' : ''}
      ORDER BY a.start_time ASC
      LIMIT 50;
    `;
    const sessionsParams = agentIdNumeric != null ? [agentIdNumeric] : [];
    const sessionsResult = await client.query(sessionsSql, sessionsParams);
    const sessions = sessionsResult.rows.map(r => {
      const now = new Date();
      const start = r.start_time ? new Date(r.start_time) : null;
      const end = r.end_time ? new Date(r.end_time) : null;
      let status = (r.appointment_status || 'scheduled');
      if (start && end && now >= start && now <= end) status = 'live';
      const name = r.user_name || '';
      const parts = name.trim().split(/\s+/).filter(Boolean);
      const initials = parts.length === 0 ? '' : (parts.length === 1 ? parts[0][0] : parts[0][0] + parts[parts.length-1][0]).toUpperCase();
      return {
        id: r.appointment_id,
        user_id: r.user_id,
        name: r.user_name,
        initials,
        time: start ? start.toISOString() : null,
        officer: r.officer_username || '',
        status,
        duration_minutes: r.duration_minutes,
        room_id: r.video_room_id || null
      };
    });

    /* ---------------------------
       2) Pending Reviews
       --------------------------- */
    let pendingSql, pendingParams;
    if (agentIdNumeric != null) {
      pendingSql = `
        SELECT ud.user_id, ud.name, ud.username, ud.created_at,
               COALESCE(ud.name, ud.username) AS display_name
        FROM user_data ud
        WHERE lower(ud.status) IN ('pending_review','needs_review','pending')
          AND ud.assigned_to = $1
        ORDER BY ud.created_at ASC
        LIMIT 20;
      `;
      pendingParams = [agentAsText];
    } else {
      pendingSql = `
        SELECT ud.user_id, ud.name, ud.username, ud.created_at,
               COALESCE(ud.name, ud.username) AS display_name
        FROM user_data ud
        WHERE lower(ud.status) IN ('pending_review','needs_review','pending')
        ORDER BY ud.created_at ASC
        LIMIT 20;
      `;
      pendingParams = [];
    }
    const pendingResult = await client.query(pendingSql, pendingParams);
    const pendingReviews = pendingResult.rows.map(r => ({
      id: r.user_id,
      name: r.display_name,
      initials: (() => {
        const nm = r.display_name || '';
        const p = nm.trim().split(/\s+/).filter(Boolean);
        if (p.length === 0) return '';
        if (p.length === 1) return p[0][0].toUpperCase();
        return (p[0][0] + p[p.length-1][0]).toUpperCase();
      })(),
      timeAgo: (() => {
        if (!r.created_at) return '';
        const diffMs = Date.now() - new Date(r.created_at).getTime();
        const days = Math.floor(diffMs / (1000*60*60*24));
        if (days >= 365) return `over ${Math.floor(days/365)} year(s) ago`;
        if (days >= 30) return `${Math.floor(days/30)} month(s) ago`;
        if (days >= 1) return `${days} day(s) ago`;
        const hours = Math.floor(diffMs / (1000*60*60));
        if (hours >= 1) return `${hours} hour(s) ago`;
        const minutes = Math.floor(diffMs / (1000*60));
        return `${Math.max(minutes,1)} minute(s) ago`;
      })()
    }));

    /* ---------------------------
       3) Recent Activity
       Build verification event_status from available verification_results columns.
       --------------------------- */
    const appointmentEventsSql = `
      SELECT a.updated_at AS ts, ud.name AS subject_name, a.status AS event_status, 'appointment' AS source
      FROM appointments a
      JOIN user_data ud ON ud.user_id = a.user_id
      ${agentIdNumeric != null ? ' WHERE a.agent_id = $1' : ''}
    `;
    const roomEventsSql = `
      SELECT vr.created_at AS ts, ud.name AS subject_name, vr.status AS event_status, 'video_room' AS source
      FROM video_rooms vr
      JOIN user_data ud ON ud.user_id = vr.user_id
      ${agentIdNumeric != null ? ' WHERE ud.assigned_to = $2' : ''}
    `;

    // Create a safe verification events SQL that uses only existing columns.
    let verificationEventsSql = '';
    if (verificationExists) {
      // Build a CASE expression using columns that exist
      // Prioritize boolean face_11_matched, then face_1n_match_found, then liveness_score, then full_name/dates presence
      const pieces = [];
      if (verificationCols.includes('face_11_matched')) {
        pieces.push(`WHEN vr2.face_11_matched IS TRUE THEN 'face_11_matched'`);
      }
      if (verificationCols.includes('face_1n_match_found')) {
        pieces.push(`WHEN vr2.face_1n_match_found IS TRUE THEN 'face_1n_match_found'`);
      }
      if (verificationCols.includes('liveness_score')) {
        // include liveness score as string if present
        pieces.push(`WHEN vr2.liveness_score IS NOT NULL THEN 'liveness:' || vr2.liveness_score::text`);
      }
      // fallback: if full_name present treat as 'doc_parsed'
      if (verificationCols.includes('full_name')) {
        pieces.push(`WHEN vr2.full_name IS NOT NULL THEN 'doc_parsed'`);
      }

      // If we have at least one piece, assemble CASE, otherwise return NULL for status
      if (pieces.length > 0) {
        const caseExpr = `CASE ${pieces.join(' ')} ELSE NULL END`;
        verificationEventsSql = `
          SELECT vr2.created_at AS ts, ud.name AS subject_name, (${caseExpr})::text AS event_status, 'verification_result' AS source
          FROM verification_results vr2
          JOIN user_data ud ON ud.user_id = vr2.user_id
          ${agentIdNumeric != null ? ' WHERE ud.assigned_to = $2' : ''}
        `;
      } else {
        // verification exists but no useful columns to synthesize status
        verificationEventsSql = `
          SELECT vr2.created_at AS ts, ud.name AS subject_name, NULL::text AS event_status, 'verification_result' AS source
          FROM verification_results vr2
          JOIN user_data ud ON ud.user_id = vr2.user_id
          ${agentIdNumeric != null ? ' WHERE ud.assigned_to = $2' : ''}
        `;
      }
    }

    const unionParts = [appointmentEventsSql, roomEventsSql];
    if (verificationEventsSql) unionParts.push(verificationEventsSql);

    const recentActivitySql = `
      SELECT subject_name, event_status, source, ts
      FROM (
        ${unionParts.join('\nUNION ALL\n')}
      ) x
      WHERE ts IS NOT NULL
      ORDER BY ts DESC
      LIMIT 30;
    `;
    const recentParams = agentIdNumeric != null ? [agentIdNumeric, agentAsText] : [];
    const recentResult = await client.query(recentActivitySql, recentParams);
    const recentActivity = recentResult.rows.map(r => {
      const st = (r.event_status || '').toString().toLowerCase();
      let type = 'clock';
      if (st.includes('reject') || st.includes('fail') || st.includes('no_match')) type = 'rejected';
      else if (st.includes('complete') || st.includes('verified') || st.includes('face_11_matched') || st.includes('face_1n_match')) type = 'completed';
      else if (st.includes('pending') || st.includes('review') || st.includes('needs')) type = 'pending';
      return { name: r.subject_name || 'Unknown', status: r.event_status || '', time: r.ts ? new Date(r.ts).toISOString() : null, type };
    });

    /* ---------------------------
       4) Stats (single query) - pending subquery filters by assigned_to when agent provided
       --------------------------- */
   // pendingSubquery (unchanged)
   // ---------------------------
// pendingSubquery
// When agent provided we filter pending by assigned_to = $1 (string)
// When agent not provided we don't filter.
// ---------------------------
const pendingSubquery = agentIdNumeric != null
  ? `(
      SELECT COUNT(*) FROM user_data ud
      WHERE lower(ud.status) IN ('pending','pending_review','needs_review')
        AND ud.assigned_to = $1
    )`
  : `(
      SELECT COUNT(*) FROM user_data ud
      WHERE lower(ud.status) IN ('pending','pending_review','needs_review')
    )`;

// ---------------------------
// statsSql
// todays_sessions counts rows whose start_time::date = current_date (ignores agent/status)
// total_registered_today counts appointments created today (created_at::date = current_date)
// active_now and completed_today are provided as before (active_now uses timestamps)
// ---------------------------
const statsSql = `
  SELECT
    -- total appointments CREATED today (registered today), irrespective of agent/status
    COUNT(*) FILTER (
      WHERE a.created_at::date = current_date
    ) AS total_registered_today,

    -- NEW: total sessions whose start_time date == today (ignores agent/status)
    COUNT(*) FILTER (
      WHERE a.start_time::date = current_date
    ) AS todays_sessions,

    -- sessions currently active (now between start_time and end_time)
    COUNT(*) FILTER (
      WHERE now() >= a.start_time
        AND now() <= a.end_time
    ) AS active_now,

    -- sessions completed today (end_time's date == today)
    COUNT(*) FILTER (
      WHERE lower(a.status) = 'completed'
        AND a.end_time::date = current_date
    ) AS completed_today,

    ${pendingSubquery} AS pending_review
  FROM appointments a;
`;

// ---------------------------
// statsParams
// If agent provided, pass assigned_to value (as text) for pendingSubquery ($1)
// otherwise no params.
// ---------------------------
const statsParams = agentIdNumeric != null ? [agentAsText] : [];

    const statsResult = await client.query(statsSql, statsParams);
    const s = statsResult.rows[0] || {};
    const statsOut = {
      todaysSessions: parseInt(s.todays_sessions, 10) || 0,
      activeNow: parseInt(s.active_now, 10) || 0,
      pendingReviewCount: parseInt(s.pending_review, 10) || 0,
      completedToday: parseInt(s.completed_today, 10) || 0
    };

    /* ---------------------------
       5) Performance (weekly)
       --------------------------- */
    let perfSql, perfParams;
    if (agentIdNumeric != null) {
      perfSql = `
        WITH ap AS (
          SELECT a.* FROM appointments a
          WHERE a.start_time >= (now() - interval '7 days') AND a.agent_id = $1
        )
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE lower(a.status) = 'completed') AS completed,
               COUNT(*) FILTER (WHERE lower(a.status) LIKE '%reject%') AS rejected,
               AVG(a.duration_minutes) FILTER (WHERE a.duration_minutes IS NOT NULL AND lower(a.status) = 'completed') AS avg_duration
        FROM ap a;
      `;
      perfParams = [agentIdNumeric];
    } else {
      perfSql = `
        WITH ap AS (
          SELECT a.* FROM appointments a
          WHERE a.start_time >= (now() - interval '7 days')
        )
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE lower(a.status) = 'completed') AS completed,
               COUNT(*) FILTER (WHERE lower(a.status) LIKE '%reject%') AS rejected,
               AVG(a.duration_minutes) FILTER (WHERE a.duration_minutes IS NOT NULL AND lower(a.status) = 'completed') AS avg_duration
        FROM ap a;
      `;
      perfParams = [];
    }
    const perfResult = await client.query(perfSql, perfParams);
    const performance = { successRate: '0%', avgDurationMinutes: 'N/A', rejectionRate: '0%', customerRating: 'N/A' };
    if (perfResult.rows.length) {
      const r = perfResult.rows[0];
      const total = parseInt(r.total, 10) || 0;
      const completed = parseInt(r.completed, 10) || 0;
      const rejected = parseInt(r.rejected, 10) || 0;
      performance.successRate = total > 0 ? +(completed / total * 100).toFixed(2) + '%' : '0%';
      performance.avgDurationMinutes = r.avg_duration ? +parseFloat(r.avg_duration).toFixed(1) + ' min' : 'N/A';
      performance.rejectionRate = total > 0 ? +(rejected / total * 100).toFixed(2) + '%' : '0%';
    }

    // No rating column found in verification_results -> keep customerRating as 'N/A'

    // Final payload
    const payload = { sessions, pendingReviews, recentActivity, stats: statsOut, performance };
    res.json({ ok: true, data: payload });
  } catch (err) {
    console.error('Error building dashboard payload:', err);
    res.status(500).json({ ok: false, error: 'Failed to build dashboard payload', details: err.message });
  } finally {
    client.release();
  }
});


/**
 * GET /api/kyc/confirm-slot/:kyc_id
 * - Fetch user_data by kyc_id
 * - Find the next scheduled appointment for that user (status = 'scheduled')
 * - Return user + slot info and canConfirm flag
 */
app.get('/api/kyc/confirm-slot/:kyc_id', async (req, res) => {
  const { kyc_id } = req.params;
  if (!kyc_id) return res.status(400).json({ message: 'Missing kyc_id' });

  const client = await pool.connect();
  try {
    // 1) find user_data by kyc_id
    const userQ = `SELECT user_id, kyc_id, name, email FROM user_data WHERE kyc_id = $1 LIMIT 1`;
    const userRes = await client.query(userQ, [kyc_id]);
    if (userRes.rowCount === 0) {
      return res.status(404).json({ message: 'User not found' });
    }
    const user = userRes.rows[0];

    // 2) find the next scheduled appointment for that user
    // adjust ordering logic to your needs (next upcoming, earliest scheduled, etc.)
    const apptQ = `
      SELECT id, user_id, start_time, end_time, duration_minutes, status, day_date, time_range
      FROM appointments
      WHERE user_id = $1 AND status = 'scheduled'
      ORDER BY start_time ASC
      LIMIT 1
    `;
    const apptRes = await client.query(apptQ, [user.user_id]);

    if (apptRes.rowCount === 0) {
      return res.json({
        user: { id: user.user_id, kyc_id: user.kyc_id, name: user.name, email: user.email },
        slot: null,
        canConfirm: false,
        message: 'No scheduled appointment found',
      });
    }

    const appt = apptRes.rows[0];

    return res.json({
      user: { id: user.user_id, kyc_id: user.kyc_id, name: user.name, email: user.email },
      slot: {
        id: appt.id,
        start_time: appt.start_time,
        end_time: appt.end_time,
        duration_minutes: appt.duration_minutes,
        status: appt.status,
        day_date: appt.day_date,
        time_range: appt.time_range,
      },
      canConfirm: appt.status === 'scheduled',
    });
  } catch (err) {
    console.error('GET /api/kyc/confirm-slot error', err);
    return res.status(500).json({ message: 'Internal server error' });
  } finally {
    client.release();
  }
});


// --- helper: background assignment starter (non-blocking) ---
async function startAgentAssignmentBackground(pool, userId, appointment) {
  // run in background (invoked without await). Defensive: multiple attempts with backoff.
  const maxAttempts = 3;
  const baseDelayMs = 500; // exponential backoff base

  // small helper to sleep
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // Quick idempotency check: if appointment already has agent_id, skip.
      const c = await pool.connect();
      try {
        const apSel = await c.query(
          `SELECT id, agent_id FROM appointments WHERE id = $1 LIMIT 1`,
          [appointment.id]
        );
        if (apSel.rowCount === 0) {
          console.warn(`[ASSIGN:${userId}] Appointment ${appointment.id} not found; aborting assignment.`);
          return;
        }
        if (apSel.rows[0].agent_id) {
          console.log(`[ASSIGN:${userId}] Appointment ${appointment.id} already assigned (agent_id=${apSel.rows[0].agent_id})`);
          return;
        }
      } finally {
        c.release();
      }

      // If your processAdminAssignmentAsync needs username, read it here (optional)
      // const c2 = await pool.connect();
      // let username = null;
      // try {
      //   const uRes = await c2.query(`SELECT username FROM user_data WHERE user_id = $1 LIMIT 1`, [userId]);
      //   username = uRes.rowCount ? uRes.rows[0].username : null;
      // } finally {
      //   c2.release();
      // }

      // Call your assignment function. Prefer passing userId, or username if available.
      // This function is expected to return something like { success: true, adminId, agent }.
      const assignResult = await processAdminAssignmentAsync(userId /* or { userId, username } if your fn supports it */);
      console.log(`[ASSIGN:${userId}] attempt ${attempt} assignment result:`, assignResult);

      if (!assignResult || !assignResult.success) {
        throw new Error(`assignment failed or returned unsuccessful result: ${JSON.stringify(assignResult)}`);
      }

      // persist agent info
      const agentId = assignResult.adminId || assignResult.agentId || null;
      // an agent name or identifier to store on user_data (best-effort)
      const assignedTo = assignResult.agent || assignResult.admin || assignResult.adminName || null;

      if (!agentId) {
        // If assignment succeeded conceptually but no agent id was returned, log and stop
        console.warn(`[ASSIGN:${userId}] assignment succeeded but no agent id returned: ${JSON.stringify(assignResult)}`);
        return;
      }

      const dbClient = await pool.connect();
      try {
        await dbClient.query('BEGIN');
        await dbClient.query(
          `UPDATE appointments SET agent_id = $1, updated_at = now() WHERE id = $2`,
          [agentId, appointment.id]
        );
        if (assignedTo) {
          await dbClient.query(
            `UPDATE user_data SET assigned_to = $1, updated_at = now() WHERE user_id = $2`,
            [assignedTo, userId]
          );
        } else {
          // fallback: still record adminId into assigned_to (string)
          await dbClient.query(
            `UPDATE user_data SET assigned_to = $1, updated_at = now() WHERE user_id = $2`,
            [String(agentId), userId]
          );
        }
        await dbClient.query('COMMIT');
        console.log(`[ASSIGN:${userId}] Persisted agent assignment appointment=${appointment.id} agent=${agentId}`);
        // optional: enqueue notifications here (email, push)
        return; // success -> exit
      } catch (uErr) {
        try { await dbClient.query('ROLLBACK'); } catch (e) { /* ignore */ }
        throw uErr; // will be caught by outer try to maybe retry
      } finally {
        dbClient.release();
      }

    } catch (err) {
      console.error(`[ASSIGN:${userId}] attempt ${attempt} failed:`, err);
      if (attempt < maxAttempts) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        console.log(`[ASSIGN:${userId}] retrying in ${delay}ms...`);
        await sleep(delay);
        continue;
      } else {
        console.error(`[ASSIGN:${userId}] giving up after ${maxAttempts} attempts. Consider pushing to a job queue for manual retry.`);
        return;
      }
    }
  }
}

// --- your existing route, updated to call the background helper ---
app.post('/api/kyc/confirm-slot/:kyc_id', async (req, res) => {
  const { kyc_id } = req.params;
  const { status } = req.body || {};

  if (!kyc_id) return res.status(400).json({ message: 'Missing kyc_id' });
  if (!status) return res.status(400).json({ message: 'Missing status in request body' });

  // Normalise and validate
  const normalized = String(status).toLowerCase();
  const allowed = new Set(['confirmed', 'cancelled']);
  if (!allowed.has(normalized)) {
    return res.status(400).json({ message: `Invalid status. Allowed: ${[...allowed].join(', ')}` });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1) find and lock user row for this kyc_id
    const userQ = `SELECT user_id, name, email, status FROM user_data WHERE kyc_id = $1 LIMIT 1 FOR UPDATE`;
    const userRes = await client.query(userQ, [kyc_id]);

    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'User not found for provided kyc_id' });
    }

    const user = userRes.rows[0];
    const userId = user.user_id;

    // 2) find the next scheduled appointment for this user and lock it
    const apptSelectQ = `
      SELECT id, user_id, status, start_time, end_time, duration_minutes, day_date, time_range, agent_id
      FROM appointments
      WHERE user_id = $1 AND status = 'scheduled'
      ORDER BY start_time ASC
      LIMIT 1
      FOR UPDATE
    `;
    const apptRes = await client.query(apptSelectQ, [userId]);

    if (apptRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'No scheduled appointment found for this user' });
    }

    const appt = apptRes.rows[0];

    // Defensive: ensure we operate only on expected states
    const currentStatus = String(appt.status || '').toLowerCase();

    // If appointment is already in requested state -> idempotent success (but still update user_data)
    if (currentStatus === normalized) {
      // Update user_data.status to requested value (idempotent)
      const updateUserStatusQ = `
        UPDATE user_data
        SET status = $1, updated_at = now()
        WHERE user_id = $2
        RETURNING user_id, status, updated_at
      `;
      const userUpdRes = await client.query(updateUserStatusQ, [normalized, userId]);

      await client.query('COMMIT');

      // If already confirmed and appointment already had agent, we still return; if confirmed and no agent
      // we can still start background assignment (it's idempotent because startAgentAssignmentBackground checks agent_id)
      if (normalized === 'confirmed') {
        // start assignment but don't await it
        startAgentAssignmentBackground(pool, userId, { id: appt.id });
      }

      return res.json({
        confirmed: normalized === 'confirmed',
        cancelled: normalized === 'cancelled',
        slot: {
          id: appt.id,
          start_time: appt.start_time,
          end_time: appt.end_time,
          duration_minutes: appt.duration_minutes,
          status: appt.status,
          day_date: appt.day_date,
          time_range: appt.time_range,
        },
        user: {
          id: user.user_id,
          name: user.name,
          email: user.email,
          kyc_id,
          status: userUpdRes.rows[0] ? userUpdRes.rows[0].status : user.status
        },
        message: `Appointment already ${normalized}`,
      });
    }

    // If the appointment is not in 'scheduled' state, reject to avoid surprising transitions
    if (currentStatus !== 'scheduled') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `Appointment is not in scheduled state (status=${appt.status})` });
    }

    // 4) update the appointment to requested status (confirmed or cancelled)
    const updateApptQ = `
      UPDATE appointments
      SET status = $1, updated_at = now()
      WHERE id = $2
      RETURNING id, user_id, start_time, end_time, duration_minutes, status, day_date, time_range, created_at, updated_at, agent_id
    `;
    const updRes = await client.query(updateApptQ, [normalized, appt.id]);
    const updatedAppt = updRes.rows[0];

    // 5) update the corresponding user's status
    const updateUserStatusQ = `
      UPDATE user_data
      SET status = $1, updated_at = now()
      WHERE user_id = $2
      RETURNING user_id, status, updated_at
    `;
    const userUpdRes = await client.query(updateUserStatusQ, [normalized, userId]);

    await client.query('COMMIT');

    // kick off agent assignment asynchronously if confirmed
    if (normalized === 'confirmed') {
      // run in background - do NOT await
      startAgentAssignmentBackground(pool, userId, updatedAppt)
        .catch((err) => {
          // any unhandled error from the background starter should be logged
          console.error(`[BOOK:${userId}] Background assignment top-level error:`, err);
        });
    }

    // 6) return the updated appointment and updated user info
    return res.json({
      confirmed: normalized === 'confirmed',
      cancelled: normalized === 'cancelled',
      slot: {
        id: updatedAppt.id,
        start_time: updatedAppt.start_time,
        end_time: updatedAppt.end_time,
        duration_minutes: updatedAppt.duration_minutes,
        status: updatedAppt.status,
        day_date: updatedAppt.day_date,
        time_range: updatedAppt.time_range,
        created_at: updatedAppt.created_at,
        updated_at: updatedAppt.updated_at,
      },
      user: {
        id: user.user_id,
        name: user.name,
        email: user.email,
        kyc_id,
        status: userUpdRes.rows[0] ? userUpdRes.rows[0].status : user.status,
        status_updated_at: userUpdRes.rows[0] ? userUpdRes.rows[0].updated_at : user.updated_at
      },
      message: `Appointment ${normalized}`,
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('POST /api/kyc/confirm-slot/:kyc_id error:', err);
    return res.status(500).json({ message: 'Internal server error' });
  } finally {
    client.release();
  }
});





const socketIdToUserId = new Map();
const socketIdToRole = new Map();
const ALLOWED_CAPTURE_TYPES = new Set(['face', 'front_card', 'back_card']);


io.on('connection', (socket) => {
  console.log('Socket connected:', socket.id);
  
  // Helper to safely get other socket ids in a room
  const getOtherSocketIdsInRoom = (roomId) => {
    const room = io.sockets.adapter.rooms.get(roomId);
    if (!room) return [];
    return Array.from(room).filter(id => id !== socket.id);
  };

  // JOIN ROOM
  // client sends: { roomId, userId, role }
  socket.on('join-room', (data = {}) => {
    try {
      const { roomId, userId, role } = data;
      if (!roomId || !userId) {
        console.warn('join-room missing roomId/userId', data);
        return;
      }

      socket.join(roomId);
      socketIdToUserId.set(socket.id, userId);
      socketIdToRole.set(socket.id, role || null);
      socket.data.userId = userId;
      socket.data.role = role || null;

      // confirm to joining socket
      socket.emit('joined', { roomId, userId });
      console.log(`User ${userId} joined room ${roomId} (socket ${socket.id})`);

      // notify others in room that this user connected
      socket.to(roomId).emit('user-connected', { userId, role });

      // If there are other users, notify this joining user of the first other user's id
      const otherSocketIds = getOtherSocketIdsInRoom(roomId);
      if (otherSocketIds.length > 0) {
        const otherSocketId = otherSocketIds[0];
        const otherUserId = socketIdToUserId.get(otherSocketId) || null;
        // clients expect a 'ready' payload like: { userId: <otherUserId> }
        if (otherUserId) {
          socket.emit('ready', { userId: otherUserId });
        }
      }
    } catch (err) {
      console.error('join-room error', err);
    }
  });

  // READY - forward ready messages from one peer to others in room
  // payload: { roomId, userId }
  socket.on('ready', (data = {}) => {
    const { roomId, userId } = data;
    if (!roomId || !userId) return;
    socket.to(roomId).emit('ready', { userId });
  });

  // OFFER - forward offer to other peers in the room
  // client emits: { offer, roomId, userId }
  socket.on('offer', (data = {}) => {
    const { offer, roomId } = data;
    const senderId = data.userId || socketIdToUserId.get(socket.id) || null;
    if (!roomId || !offer) return;
    // send to all other sockets in room (socket.to(...) excludes sender)
    socket.to(roomId).emit('offer', { offer, senderId });
  });

  // ANSWER - forward answer to other peers in the room
  // client emits: { answer, roomId, userId }
  socket.on('answer', (data = {}) => {
    const { answer, roomId } = data;
    const senderId = data.userId || socketIdToUserId.get(socket.id) || null;
    if (!roomId || !answer) return;
    socket.to(roomId).emit('answer', { answer, senderId });
  });

  // ICE CANDIDATE - forward ICE candidate
  // client emits: { candidate, roomId, userId }
  socket.on('ice-candidate', (data = {}) => {
    const { candidate, roomId } = data;
    const senderId = data.userId || socketIdToUserId.get(socket.id) || null;
    if (!roomId || !candidate) return;
    socket.to(roomId).emit('ice-candidate', { candidate, senderId });
  });

  // END CALL
  // client emits: roomId (or { roomId: ... })
  socket.on('end-call', (payload) => {
    const roomId = typeof payload === 'string' ? payload : (payload && payload.roomId);
    if (roomId) {
      socket.to(roomId).emit('call-ended');
      console.log(`Call ended in room: ${roomId}`);
    }
  });
  
  socket.on('agent-captured', (payload = {}) => {
    try {
      const { roomId, type } = payload;
      if (!roomId || !type) return;
      if (!ALLOWED_CAPTURE_TYPES.has(type)) {
        console.warn('Invalid capture type', type);
        return;
      }
      // Forward to everyone else in the room (agent -> user(s))
      // Use socket.to(roomId).emit to exclude the emitter
      socket.to(roomId).emit('agent-captured', { type, from: socket.data.userId || null, ts: Date.now() });
      console.log(`Relayed agent-captured ${type} in room ${roomId}`);
    } catch (err) {
      console.error('agent-captured relay error', err);
    }
  });
  
  // OCR / guidance events - simply forward to room
  socket.on('ocr-hint', (data = {}) => {
    const { roomId, from, message } = data;
    if (!roomId) return;
    socket.to(roomId).emit('ocr-hint', { from: from || socketIdToUserId.get(socket.id), message });
  });
 
  socket.on('ocr-phase', (data = {}) => {
    const { roomId, from, phase, side } = data;
    if (!roomId) return;
    socket.to(roomId).emit('ocr-phase', { from: from || socketIdToUserId.get(socket.id), phase, side });
  });
 
  socket.on('ocr-status', (data = {}) => {
    const { roomId, from, message, timestamp } = data;
    if (!roomId) return;
    socket.to(roomId).emit('ocr-status', { from: from || socketIdToUserId.get(socket.id), message, timestamp });
  });
  socket.on('end-call', ({ roomId, from }) => {
    // send to everyone in the room (including agent). To exclude sender use socket.to(roomId).emit(...)
    io.to(roomId).emit('call-ended', { roomId, from });
  });
  // on disconnect, notify rooms about user-disconnected and clean maps
  socket.on('disconnect', (reason) => {
    const userId = socketIdToUserId.get(socket.id) || null;
    const role = socketIdToRole.get(socket.id) || null; 
    console.log(`Socket disconnected ${socket.id} (user=${userId}) reason=${reason}`);

    // Notify every room this socket was in (except the personal room socket.id)
    for (const roomId of socket.rooms) {
      if (roomId === socket.id) continue;
      socket.to(roomId).emit('user-disconnected', { userId, role });
    }

    socketIdToUserId.delete(socket.id);
    socketIdToRole.delete(socket.id);
  });
});

// Ì†ΩÌ¥ä Start server
server.listen(5000, () => {
  console.log('Ì†ΩÌ∫Ä Server + Socket.IO running at http://localhost:5000');
});
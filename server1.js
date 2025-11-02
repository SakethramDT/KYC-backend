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
    methods: ["GET", "POST","PUT"]
  }
});
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);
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

app.use(cors({ origin: '*' }));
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

      
      
    `);
    console.log('âœ… Tables ready');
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
    from: '"Digital Trust Technologies" <yourgmail@gmail.com>',
    to,
    subject,
    text,
    html
  };

  return transporter.sendMail(mailOptions);
}*/



async function sendKYCEmail(to, status, userId) {
  let subject, text, html;

  if (status === 'completed') {
    subject = 'Your KYC is Completed';
    text = `Congratulations! Your KYC verification is successfully completed.`;
    html = `<h3>Congratulations!</h3><p>Your KYC verification with Reference ID: <b>${userId}</b> is <b>successfully completed</b>. A PDF of your submitted details is attached for your reference.</p>`;
  } else if (status === 'rejected') {
    subject = 'Your KYC is Rejected';
    text = `We are sorry. Your KYC verification has been rejected. Please check your details and resubmit.`;
    html = `<h3>Sorry!</h3><p>Your KYC verification with Reference ID: <b>${userId}</b> has been <b>rejected</b>. A PDF of your submitted details is attached for your reference. Please check your details and resubmit.</p>`;
  } else if (status === 'pending') {
    subject = 'Your KYC has been Submitted';
    text = `Your KYC has been submitted successfully`;
    html = `<h3>KYC Submitted</h3><p>Your KYC with Reference ID: <b>${userId}</b> has been <b>submitted successfully</b></p>`;
  }

  const mailOptions = {
    from: '"Digital Trust Technologies"',
    to,
    subject,
    text,
    html
  };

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
            await sendKYCEmail(email, status, userId);
            await pool.query(
              'UPDATE user_data SET is_doc_uploaded_emailed = TRUE WHERE user_id = $1',
              [userId]
            );
            console.log(`í ½í³§ Document uploaded email sent for user_id ${userId}`);
          }
      
          if (!is_emailed && (status === 'completed' || status === 'rejected')) {
            await sendKYCEmail(email, status, userId);
            await pool.query(
              'UPDATE user_data SET is_emailed = TRUE WHERE user_id = $1',
              [userId]
            );
            console.log(`í ½í³§ Completion/rejection email sent for user_id ${userId}`);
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
        ud.nationality,
        ud.date_of_birth       AS user_dob,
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
        vr.nationality                  AS ocr_nat,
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
      kyc_id: r.kyc_id,
      name: r.name,
      nationality: r.nationality,
      dob: r.user_dob,
      issued: r.id_issue_date,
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
      ocr_nat: r.ocr_nat,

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





// í ½í´ Login or Register (username only)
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
// í ½í¿¢ Document Upload with Immediate Response
// í ½í¿¢ Document Upload with Immediate Response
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

      // 1ï¸âƒ£ Insert into user_data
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
      
        
        
      

      // 2ï¸âƒ£ Insert into user_documents (base64 values)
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

      // 3ï¸âƒ£ Update login status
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
    
    console.log(userId);
    runOCRInBackground(userId, frontFile, backFile);

    processAdminAssignmentAsync(req.body)
      .then(result => {
        trace(`Agent ${result.agent} assigned to ${req.body.username} in room ${result.roomId}`);
      })
      .catch(err => {
        console.error(`Background processing failed: ${err.message}`);
      });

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

    const ocrResponse = await axios.post(
      "https://328b76b1b9b6.ngrok-free.app/extract_id_data/",
      formData,
      { headers: formData.getHeaders() }
    );

    const ocrData = ocrResponse.data;
    trace("OCR completed");
    logWithTimestamp("Ocr completed");

    const client = await pool.connect();
    try {
      // Check if a verification_results row already exists for this user
      const existing = await client.query(
        "SELECT user_id FROM verification_results WHERE user_id = $1",
        [userId]
      );

      if (existing.rowCount > 0) {
        // í ½í´„ Update only OCR fields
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
            gender_arabic = COALESCE(gender_arabic, $14)
          WHERE user_id = $1
        `, [
          userId,
          ocrData["Date of Birth"] ? ocrData["Date of Birth"].split("-").reverse().join("-") : null,
          ocrData["Date of Expiry"] ? ocrData["Date of Expiry"].split("-").reverse().join("-") : null,
          ocrData["Date of Issue"] ? ocrData["Date of Issue"].split("-").reverse().join("-") : null,
          ocrData["Full Name"] || null,
          ocrData["Full Name-Arabic (U.A.E.)"] || null,
          ocrData["Identity Card Number"] || null,
          ocrData["Issuing State Code"] || null,
          ocrData["Issuing State Name"] || null,
          ocrData?.MRZ?.["Document Number"] || null,
          ocrData["Nationality"] || null,
          ocrData["Nationality-Arabic (U.A.E.)"] || null,
          ocrData["Sex"] || null,
          ocrData["Sex-Arabic (U.A.E.)"] || null
        ]);
        logWithTimestamp("OCR results updated in existing row");
      } else {
        // âž• Insert new row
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
            gender_arabic
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
          )
        `, [
          userId,
          ocrData["Date of Birth"] ? ocrData["Date of Birth"].split("-").reverse().join("-") : null,
          ocrData["Date of Expiry"] ? ocrData["Date of Expiry"].split("-").reverse().join("-") : null,
          ocrData["Date of Issue"] ? ocrData["Date of Issue"].split("-").reverse().join("-") : null,
          ocrData["Full Name"] || null,
          ocrData["Full Name-Arabic (U.A.E.)"] || null,
          ocrData["Identity Card Number"] || null,
          ocrData["Issuing State Code"] || null,
          ocrData["Issuing State Name"] || null,
          ocrData?.MRZ?.["Document Number"] || null,
          ocrData["Nationality"] || null,
          ocrData["Nationality-Arabic (U.A.E.)"] || null,
          ocrData["Sex"] || null,
          ocrData["Sex-Arabic (U.A.E.)"] || null
        ]);
        trace("OCR results inserted");
      }
    } finally {
      client.release();
    }

  } catch (err) {
    console.error(`[OCR:${userId}] failed:`, err.message);
  } finally {
    // í ¾í·¹ Cleanup happens here, after OCR is done (success or fail)
    try {
      fs.unlinkSync(frontFile.path);
      fs.unlinkSync(backFile.path);
      trace("Temp files cleaned up");
    } catch (e) {
      console.warn(`[OCR:${userId}] cleanup failed:`, e.message);
    }
  }
}




async function processAdminAssignmentAsync(body) {
  const trace = (message) => console.log(`[AGENT-ASSIGN:${body.username}] ${message}`);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Get user ID with retry
    let userResult;
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts) {
      userResult = await client.query(
        `SELECT user_id FROM user_data WHERE username = $1`,
        [body.username]
      );
      if (userResult.rows.length > 0) break;
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempts));
    }

    if (!userResult?.rows[0]) {
      throw new Error('User record not found after retries');
    }
    const userId = userResult.rows[0].user_id;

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
    setTimeout(() => processAdminAssignmentAsync(body), 5000);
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

    let face_1n_match_found = null; // boolean â€” true if matches_found > 0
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
      // No existing row for this user_id â†’ INSERT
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

// âœ… Get user images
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

// í ½í´´ SOCKET.IO Events for WebRTC
// Room management
// Update socket.io events
io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('join-room', (data) => {
    const { roomId, userId, role } = data;
    if (!roomId || !userId) {
      console.log('Invalid join-room parameters');
      return;
    }

    socket.join(roomId);
    console.log(`User ${userId} (${role}) joined room: ${roomId}`);
    
    // Notify others in the room
    socket.to(roomId).emit('user-connected', { userId });
  });
  
  socket.on('offer', (data) => {
    socket.to(data.roomId).emit('offer', {
      offer: data.offer,
      senderId: data.userId
    });
  });
  socket.on('ready', ({ roomId, userId }) => {
    socket.to(roomId).emit('ready', { userId });
  });

  socket.on('answer', (data) => {
    socket.to(data.roomId).emit('answer', {
      answer: data.answer,
      senderId: data.userId
    });
  });

  socket.on('ice-candidate', (data) => {
    socket.to(data.roomId).emit('ice-candidate', {
      candidate: data.candidate,
      senderId: data.userId
    });
  });
  
  socket.on('capture-json', (payload) => {
    try {
      const { roomId, userId, type } = payload || {};
      if (!roomId || !type) {
        console.warn('capture-json missing required fields', payload);
        return;
      }
      // Forward to other sockets in the room (agent clients)
      // Event name agent-capture-json (agent should listen for this)
      socket.to(roomId).emit('agent-capture-json', payload);
      console.log(`Forwarded capture-json (${type}) from ${userId} to room ${roomId}`);
      // Optionally notify uploader that server received it (debug)
      socket.emit('capture-json-received', { ok: true, type });
      // And optionally notify agent side (duplicate notice)
      socket.to(roomId).emit('agent-capture-json-received', { from: userId, type });
    } catch (err) {
      console.error('capture-json forward error', err);
    }
  });

  // If you also want to accept binary 'capture' events keep that support here (optional)
  socket.on('capture', (meta, binary) => {
    try {
      const { roomId, userId, type } = meta || {};
      if (!roomId || !type) return;
      // forward binary if needed
      socket.to(roomId).emit('agent-capture', meta, binary);
      console.log(`Forwarded binary capture (${type}) from ${userId} to room ${roomId}`);
    } catch (err) {
      console.error('capture forward error', err);
    }
  });

  // ========== existing OCR lifecycle handlers (kept) ==========
  socket.on('confirm-front', ({ roomId, from }) => {
    if (!roomId) return;
    socket.to(roomId).emit('ocr-hint', { from, message: 'id-captured front' });
    socket.to(roomId).emit('ocr-phase', { from, phase: 'id-front-captured', side: 'front' });

    // NEW: let client know agent accepted the front capture (client expects 'agent-capture-ack')
    socket.to(roomId).emit('agent-capture-ack', { item: 'front_card', accepted: true, from });

    // optional server-side follow-up to instruct to detect back
    setTimeout(() => {
      socket.to(roomId).emit('ocr-hint', { from: 'server', message: 'detecting-id back' });
      socket.to(roomId).emit('ocr-phase', { from: 'server', phase: 'detecting-id', side: 'back' });
    }, 700);
  });

  socket.on('confirm-back', ({ roomId, from }) => {
    if (!roomId) return;
    socket.to(roomId).emit('ocr-hint', { from, message: 'id-captured back' });
    socket.to(roomId).emit('ocr-phase', { from, phase: 'id-back-captured', side: 'back' });

    // NEW: agent ack for back card
    socket.to(roomId).emit('agent-capture-ack', { item: 'back_card', accepted: true, from });
  });

  // request recapture (agent forces client to recapture face and cards)
  socket.on('request-recapture', ({ roomId, from }) => {
    if (!roomId) return;
    socket.to(roomId).emit('ocr-phase', { from, phase: 'recapture' });
    socket.to(roomId).emit('ocr-hint', { from, message: 'recapture' });
    // also send a dedicated recapture event if client expects it
    socket.to(roomId).emit('agent-recapture', { from, reason: 'agent_requested' });
  });

  // face-captured: agent can call this or server-side flow can emit it
  socket.on('face-captured', ({ roomId, from }) => {
    if (!roomId) return;
    socket.to(roomId).emit('ocr-hint', { from, message: 'face-captured' });
    socket.to(roomId).emit('ocr-phase', { from, phase: 'face-captured' });

    // optional: acknowledge face accepted (if applicable)
    socket.to(roomId).emit('agent-capture-ack', { item: 'face', accepted: true, from });

    setTimeout(() => {
      socket.to(roomId).emit('ocr-hint', { from: 'server', message: 'detecting-id' });
      socket.to(roomId).emit('ocr-phase', { from: 'server', phase: 'detecting-id', side: 'front' });
    }, 800);
  });

  // general relay helpers (allow clients to emit ocr-hint / ocr-phase messages to room)
  socket.on('ocr-hint', ({ roomId, from, message }) => {
    if (!roomId) return;
    socket.to(roomId).emit('ocr-hint', { from, message });
  });

  socket.on('ocr-phase', ({ roomId, from, phase, side }) => {
    if (!roomId) return;
    socket.to(roomId).emit('ocr-phase', { from, phase, side });
  });
  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
  });
});
 

// í ½í´Š Start server
server.listen(5000, () => {
  console.log('í ½íº€ Server + Socket.IO running at http://localhost:5000');
});
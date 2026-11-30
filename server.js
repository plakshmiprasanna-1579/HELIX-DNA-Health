
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const low = require('lowdb');
const FileSync = require('lowdb/adapters/FileSync');
const path = require('path');

require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}

const adapter = new FileSync(path.join(__dirname, 'helix-db.json'));
const db = low(adapter);

db.defaults({
  users: [],
  dna_uploads: [],
  snp_variants: [],
  ai_analyses: [],
  disease_risks: [],
  chat_logs: [],
  nutrition_plans: [],
  _nextId: {
    users: 1,
    uploads: 1,
    snps: 1,
    analyses: 1,
    risks: 1,
    chats: 1
  }
}).write();

app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '10mb' }));

// Gemini configuration
function getGeminiModel() {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured on the server');
  }

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

  return genAI.getGenerativeModel({
    model: 'gemini-2.5-flash'
  });
}

// Authentication middleware
function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'No token' });
  }

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// Database ID generator
function nextId(type) {
  const id = db.get(`_nextId.${type}`).value();

  db.set(`_nextId.${type}`, id + 1).write();

  return id;
}

// Registration
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, full_name } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password required'
      });
    }

    const exists = db.get('users').find({ email }).value();

    if (exists) {
      return res.status(409).json({
        error: 'Email already registered'
      });
    }

    const hash = await bcrypt.hash(password, 10);

    const user = {
      id: nextId('users'),
      email,
      password_hash: hash,
      full_name,
      created_at: new Date().toISOString()
    };

    db.get('users').push(user).write();

    const token = jwt.sign(
      { id: user.id, email },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    const { password_hash, ...safe } = user;

    res.status(201).json({ user: safe, token });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = db.get('users').find({ email }).value();

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({
        error: 'Invalid credentials'
      });
    }

    const token = jwt.sign(
      { id: user.id, email },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    const { password_hash, ...safe } = user;

    res.json({ user: safe, token });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Current user
app.get('/api/auth/me', auth, (req, res) => {
  const user = db.get('users')
    .find({ id: req.user.id })
    .value();

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const { password_hash, ...safe } = user;

  res.json(safe);
});

// DNA upload
app.post('/api/dna/paste', auth, (req, res) => {
  try {
    const { raw_text } = req.body;

    if (!raw_text) {
      return res.status(400).json({
        error: 'No data provided'
      });
    }

    const snps = parseDNA(raw_text);

    if (!snps.length) {
      return res.status(400).json({
        error: 'No valid SNPs found'
      });
    }

    const upload_id = nextId('uploads');

    db.get('dna_uploads').push({
      id: upload_id,
      user_id: req.user.id,
      filename: 'pasted_data',
      raw_content: raw_text,
      snp_count: snps.length,
      created_at: new Date().toISOString()
    }).write();

    snps.forEach(s => {
      db.get('snp_variants').push({
        id: nextId('snps'),
        upload_id,
        user_id: req.user.id,
        rs_id: s.rs_id,
        genotype: s.genotype
      }).write();
    });

    res.json({
      upload_id,
      snp_count: snps.length
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DNA upload history
app.get('/api/dna/uploads', auth, (req, res) => {
  res.json(
    db.get('dna_uploads')
      .filter({ user_id: req.user.id })
      .value()
  );
});

// Gemini AI Analysis
app.post('/api/ai/analyze', auth, async (req, res) => {
  try {
    const { upload_id } = req.body;

    if (!upload_id) {
      return res.status(400).json({
        error: 'Upload ID is required'
      });
    }

    const snps = db.get('snp_variants')
      .filter({
        upload_id: Number(upload_id),
        user_id: req.user.id
      })
      .value();

    if (!snps.length) {
      return res.status(404).json({
        error: 'No DNA data found for this upload'
      });
    }

    const dnaContext = snps
      .map(s => `${s.rs_id}\t${s.genotype}`)
      .join('\n');

    const prompt = `
You are HELIX, an AI DNA genomics information assistant.

Explain genetic information in clear, simple and scientific language.

DNA data:
${dnaContext}

Provide these sections:

## Disease Risk Assessment
## Foods to Avoid
## Foods to Emphasize
## Supplement Information
## Lifestyle Recommendations

Important safety instructions:
- Do not diagnose diseases.
- Do not prescribe medicines or supplements.
- Do not present genetic predictions as confirmed health conditions.
- Explain that DNA variants alone cannot determine a person's health.
- Recommend discussing genetic findings with a qualified healthcare professional.
- If the data does not support a conclusion, clearly say so.
`;

    const model = getGeminiModel();
    const result = await model.generateContent(prompt);
    const report = result.response.text();

    db.get('ai_analyses').push({
      id: nextId('analyses'),
      upload_id: Number(upload_id),
      user_id: req.user.id,
      report_text: report,
      created_at: new Date().toISOString()
    }).write();

    res.json({ report });

  } catch (e) {
    console.error('AI Analysis Error:', e.message);

    res.status(500).json({
      error: 'AI analysis failed. Please check the server API configuration.'
    });
  }
});

// Gemini AI Chat
app.post('/api/ai/chat', auth, async (req, res) => {
  try {
    const { messages, upload_id } = req.body;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: 'Messages are required'
      });
    }

    let dnaContext = '';

    if (upload_id) {
      const snps = db.get('snp_variants')
        .filter({
          upload_id: Number(upload_id),
          user_id: req.user.id
        })
        .value();

      if (snps.length) {
        dnaContext = snps
          .map(s => `${s.rs_id}\t${s.genotype}`)
          .join('\n');
      }
    }

    const conversation = messages
      .filter(m =>
        m &&
        ['user', 'assistant'].includes(m.role) &&
        typeof m.content === 'string'
      )
      .map(m =>
        `${m.role === 'assistant' ? 'HELIX' : 'User'}: ${m.content}`
      )
      .join('\n');

    if (!conversation) {
      return res.status(400).json({
        error: 'No valid messages provided'
      });
    }

    const prompt = `
You are HELIX, an AI DNA health information assistant.

Be professional, clear, helpful and scientific.
Use simple English when explaining complex topics.

${dnaContext ? `User DNA information:\n${dnaContext}` : ''}

Conversation:
${conversation}

Important safety instructions:
- Do not diagnose diseases.
- Do not prescribe treatment or supplements.
- Explain that genetic risk does not mean certainty.
- Do not make unsupported medical claims.
- Recommend consulting a qualified healthcare professional for medical decisions.
`;

    const model = getGeminiModel();
    const result = await model.generateContent(prompt);
    const reply = result.response.text();

    res.json({ reply });

  } catch (e) {
    console.error('AI Chat Error:', e.message);

    res.status(500).json({
      error: 'AI chat failed. Please check the server API configuration.'
    });
  }
});

// Disease risk calculation
app.get('/api/risk/:upload_id', auth, (req, res) => {
  const uploadId = Number(req.params.upload_id);

  const upload = db.get('dna_uploads')
    .find({ id: uploadId, user_id: req.user.id })
    .value();

  if (!upload) {
    return res.status(404).json({
      error: 'DNA upload not found'
    });
  }

  const snps = db.get('snp_variants')
    .filter({
      upload_id: uploadId,
      user_id: req.user.id
    })
    .value();

  res.json({
    risks: computeRisks(snps)
  });
});

// Health check
app.get('/health', (_, res) => {
  res.json({
    status: 'ok',
    db: 'helix-db.json',
    users: db.get('users').value().length
  });
});

// DNA parser
function parseDNA(raw) {
  const snps = [];

  for (const line of raw.split('\n')) {
    if (line.startsWith('#') || !line.trim()) continue;

    const rsMatch = line.match(/rs\d+/i);

    if (!rsMatch) continue;

    const parts = line.trim().split(/\t|,|\s+/);

    const geno = parts.find(p =>
      /^[ACGT]{1,2}$/.test(p) ||
      /^[ACGT]\/[ACGT]$/.test(p)
    );

    if (geno) {
      snps.push({
        rs_id: rsMatch[0].toLowerCase(),
        genotype: geno.replace('/', '')
      });
    }
  }

  return snps;
}

// Existing risk calculation logic
function computeRisks(snps) {
  const map = Object.fromEntries(
    snps.map(s => [s.rs_id, s.genotype])
  );

  return [
    {
      disease: 'Cardiovascular Disease',
      score: map['rs429358'] === 'CC' ? 65 :
             map['rs429358'] === 'TC' ? 40 : 20,
      level: map['rs429358'] === 'CC' ? 'high' :
             map['rs429358'] === 'TC' ? 'medium' : 'low'
    },
    {
      disease: "Alzheimer's Risk",
      score: map['rs429358'] === 'CC' ? 70 :
             map['rs429358'] === 'TC' ? 40 : 15,
      level: map['rs429358'] === 'CC' ? 'high' :
             map['rs429358'] === 'TC' ? 'medium' : 'low'
    },
    {
      disease: 'Obesity (FTO)',
      score: map['rs9939609'] === 'AA' ? 65 :
             map['rs9939609'] === 'AT' ? 40 : 20,
      level: map['rs9939609'] === 'AA' ? 'high' :
             map['rs9939609'] === 'AT' ? 'medium' : 'low'
    },
    {
      disease: 'Lactose Intolerance',
      score: map['rs4988235'] === 'CC' ? 80 :
             map['rs4988235'] === 'CT' ? 40 : 10,
      level: map['rs4988235'] === 'CC' ? 'high' :
             map['rs4988235'] === 'CT' ? 'medium' : 'low'
    },
    {
      disease: 'MTHFR Folate Issue',
      score: map['rs1801133'] === 'TT' ? 75 :
             map['rs1801133'] === 'CT' ? 45 : 15,
      level: map['rs1801133'] === 'TT' ? 'high' :
             map['rs1801133'] === 'CT' ? 'medium' : 'low'
    },
    {
      disease: 'Depression Risk',
      score: map['rs6265'] === 'TT' ? 50 :
             map['rs6265'] === 'CT' ? 30 : 15,
      level: map['rs6265'] === 'TT' ? 'high' :
             map['rs6265'] === 'CT' ? 'medium' : 'low'
    }
  ];
}

// Main page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Start server
app.listen(PORT, () => {
  console.log(`\nHELIX API running on port ${PORT}`);
  console.log('Database: helix-db.json');
  console.log(`Health check: /health\n`);
});

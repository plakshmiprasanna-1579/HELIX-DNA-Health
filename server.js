const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Anthropic = require('@anthropic-ai/sdk');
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
  _nextId: { users: 1, uploads: 1, snps: 1, analyses: 1, risks: 1, chats: 1 }
}).write();

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '10mb' }));

function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

function nextId(type) {
  const id = db.get(`_nextId.${type}`).value();
  db.set(`_nextId.${type}`, id + 1).write();
  return id;
}

app.post('/api/auth/register', async (req, res) => {
  const { email, password, full_name } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const exists = db.get('users').find({ email }).value();
  if (exists) return res.status(409).json({ error: 'Email already registered' });
  const hash = await bcrypt.hash(password, 10);
  const user = { id: nextId('users'), email, password_hash: hash, full_name, created_at: new Date().toISOString() };
  db.get('users').push(user).write();
  const token = jwt.sign({ id: user.id, email }, JWT_SECRET, { expiresIn: '7d' });
  const { password_hash, ...safe } = user;
  res.status(201).json({ user: safe, token });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const user = db.get('users').find({ email }).value();
  if (!user || !(await bcrypt.compare(password, user.password_hash)))
    return res.status(401).json({ error: 'Invalid credentials' });
  const token = jwt.sign({ id: user.id, email }, JWT_SECRET, { expiresIn: '7d' });
  const { password_hash, ...safe } = user;
  res.json({ user: safe, token });
});

app.get('/api/auth/me', auth, (req, res) => {
  const user = db.get('users').find({ id: req.user.id }).value();
  const { password_hash, ...safe } = user;
  res.json(safe);
});

app.post('/api/dna/paste', auth, (req, res) => {
  const { raw_text } = req.body;
  if (!raw_text) return res.status(400).json({ error: 'No data provided' });
  const snps = parseDNA(raw_text);
  if (!snps.length) return res.status(400).json({ error: 'No valid SNPs found' });
  const upload_id = nextId('uploads');
  db.get('dna_uploads').push({ id: upload_id, user_id: req.user.id, filename: 'pasted_data', raw_content: raw_text, snp_count: snps.length, created_at: new Date().toISOString() }).write();
  snps.forEach(s => db.get('snp_variants').push({ id: nextId('snps'), upload_id, user_id: req.user.id, rs_id: s.rs_id, genotype: s.genotype }).write());
  res.json({ upload_id, snp_count: snps.length });
});

app.get('/api/dna/uploads', auth, (req, res) => {
  res.json(db.get('dna_uploads').filter({ user_id: req.user.id }).value());
});

app.post('/api/ai/analyze', auth, async (req, res) => {
  const { upload_id } = req.body;
  const snps = db.get('snp_variants').filter({ upload_id: Number(upload_id) }).value();
  const dnaContext = snps.map(s => `${s.rs_id}\t${s.genotype}`).join('\n');
  try {
    const message = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1500,
      system: `You are HELIX, an advanced AI DNA genomics health analyst. Be professional, warm and scientific. Always recommend consulting healthcare professionals.`,
      messages: [{ role: 'user', content: `Analyze this DNA data:\n\n${dnaContext}\n\nProvide:\n## Disease Risk Assessment\n## Foods to Avoid\n## Foods to Emphasize\n## Supplement Protocol\n## Lifestyle Recommendations` }]
    });
    const report = message.content[0].text;
    db.get('ai_analyses').push({ id: nextId('analyses'), upload_id: Number(upload_id), user_id: req.user.id, report_text: report, created_at: new Date().toISOString() }).write();
    res.json({ report });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/ai/chat', auth, async (req, res) => {
  const { messages, upload_id } = req.body;
  let dnaContext = '';
  if (upload_id) {
    const snps = db.get('snp_variants').filter({ upload_id: Number(upload_id), user_id: req.user.id }).value();
    if (snps.length) dnaContext = `\n\nUser DNA:\n${snps.map(s => `${s.rs_id}\t${s.genotype}`).join('\n')}`;
  }
  try {
    const message = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 800,
      system: `You are HELIX, an AI DNA health analyst.` + dnaContext,
      messages: messages.map(m => ({ role: m.role, content: m.content }))
    });
    res.json({ reply: message.content[0].text });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/risk/:upload_id', auth, (req, res) => {
  const snps = db.get('snp_variants').filter({ upload_id: Number(req.params.upload_id) }).value();
  res.json({ risks: computeRisks(snps) });
});

app.get('/health', (_, res) => {
  res.json({ status: 'ok', db: 'helix-db.json', users: db.get('users').value().length });
});

function parseDNA(raw) {
  const snps = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith('#') || !line.trim()) continue;
    const rsMatch = line.match(/rs\d+/i);
    if (!rsMatch) continue;
    const parts = line.trim().split(/\t|,|\s+/);
    const geno = parts.find(p => /^[ACGT]{1,2}$/.test(p) || /^[ACGT]\/[ACGT]$/.test(p));
    if (geno) snps.push({ rs_id: rsMatch[0].toLowerCase(), genotype: geno.replace('/', '') });
  }
  return snps;
}

function computeRisks(snps) {
  const map = Object.fromEntries(snps.map(s => [s.rs_id, s.genotype]));
  return [
    { disease: 'Cardiovascular Disease', score: map['rs429358']==='CC'?65:map['rs429358']==='TC'?40:20, level: map['rs429358']==='CC'?'high':map['rs429358']==='TC'?'medium':'low' },
    { disease: "Alzheimer's Risk",       score: map['rs429358']==='CC'?70:map['rs429358']==='TC'?40:15, level: map['rs429358']==='CC'?'high':map['rs429358']==='TC'?'medium':'low' },
    { disease: 'Obesity (FTO)',          score: map['rs9939609']==='AA'?65:map['rs9939609']==='AT'?40:20, level: map['rs9939609']==='AA'?'high':map['rs9939609']==='AT'?'medium':'low' },
    { disease: 'Lactose Intolerance',    score: map['rs4988235']==='CC'?80:map['rs4988235']==='CT'?40:10, level: map['rs4988235']==='CC'?'high':map['rs4988235']==='CT'?'medium':'low' },
    { disease: 'MTHFR Folate Issue',     score: map['rs1801133']==='TT'?75:map['rs1801133']==='CT'?45:15, level: map['rs1801133']==='TT'?'high':map['rs1801133']==='CT'?'medium':'low' },
    { disease: 'Depression Risk',        score: map['rs6265']==='TT'?50:map['rs6265']==='CT'?30:15, level: map['rs6265']==='TT'?'high':map['rs6265']==='CT'?'medium':'low' },
  ];
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`\n🧬 HELIX API running at http://localhost:${PORT}`);
  console.log(`📊 Database: helix-db.json`);
  console.log(`✅ Test: http://localhost:${PORT}/health\n`);
});
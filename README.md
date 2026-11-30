# 🧬 HELIX — DNA Health AI Platform

> Upload your DNA. Discover your risks. Eat right for your genes.

A full-stack real-time genomic health application powered by:
- **Claude AI (Anthropic)** — disease analysis & personalized nutrition
- **ClinVar** — clinically significant variant database (NIH/NCBI)
- **GWAS Catalog** — genome-wide association studies (EBI)
- **dbSNP** — SNP frequency & metadata (NCBI)
- **PharmGKB** — pharmacogenomics (Stanford)

---

## 🗂️ Project Structure

```
helix-backend/
├── server.js           # Express API server
├── schema.sql          # PostgreSQL schema (tables + seed data)
├── seed-genomics.js    # Real-time genomic data seeder
├── package.json
├── Dockerfile
├── docker-compose.yml  # Full stack: API + DB + Redis + Nginx
├── nginx.conf
└── .env.example        # Copy to .env and fill values
```

---

## 🚀 Quick Start

### Option A — Docker (recommended)

```bash
# 1. Clone and configure
git clone <your-repo>
cd helix-backend
cp .env.example .env
# Edit .env with your DB password, JWT secret, and Anthropic API key

# 2. Launch full stack
docker-compose up -d

# 3. Seed genomic data (runs once)
docker-compose exec api node seed-genomics.js
```

App will be available at `http://localhost:3000`

---

### Option B — Local Development

```bash
# 1. Install PostgreSQL 14+ and create database
createdb helix_db
psql -d helix_db -f schema.sql

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env
# Edit .env

# 4. Seed real genomic data
node seed-genomics.js

# 5. Start dev server
npm run dev
```

---

## 📡 API Endpoints

### Authentication
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Register new user |
| POST | `/api/auth/login` | Login, receive JWT |
| GET | `/api/auth/me` | Get current user |

### DNA Upload
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/dna/upload` | Upload VCF/23andMe/txt file |
| POST | `/api/dna/paste` | Paste raw SNP text |
| GET | `/api/dna/uploads` | List user's uploads |

### Genomic Annotation
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/genomics/annotate/:upload_id` | Annotate all SNPs via ClinVar + dbSNP |
| GET | `/api/genomics/snp/:rs_id` | Look up single SNP |

### AI Analysis
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/ai/analyze` | Full AI health report |
| POST | `/api/ai/chat` | Conversational AI (HELIX bot) |
| GET | `/api/ai/analyses` | List past analyses |
| GET | `/api/ai/analyses/:id` | Get specific analysis |

### Disease Risk
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/risk/:upload_id` | Compute disease risk scores |

### Nutrition
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/nutrition/:upload_id` | AI nutrition plan |

---

## 🗄️ Database Schema

| Table | Description |
|-------|-------------|
| `users` | Patient accounts (email, auth) |
| `dna_uploads` | Raw DNA file uploads |
| `snp_variants` | Parsed SNPs per upload |
| `snp_annotations` | Cached ClinVar/dbSNP/GWAS data |
| `known_snp_database` | Pre-seeded clinical SNP reference |
| `disease_risks` | Computed risk scores |
| `ai_analyses` | Full AI-generated reports |
| `nutrition_plans` | AI nutrition plans (JSON) |
| `chat_logs` | HELIX bot conversation history |
| `audit_log` | Security audit trail |

---

## 🌐 Real Genomic Data Sources

| Source | Data | API | Cost |
|--------|------|-----|------|
| **NCBI ClinVar** | Disease-causing variants | REST (NCBI E-utils) | Free |
| **GWAS Catalog** | Population risk associations | REST (EBI) | Free |
| **dbSNP** | Allele frequencies | REST (NCBI) | Free |
| **PharmGKB** | Drug-gene interactions | REST | Free |

All APIs are used without authentication (free tier) or with optional NCBI API key for higher rate limits.

---

## 🔒 Security Features

- JWT authentication (7-day expiry)
- bcrypt password hashing (cost factor 12)
- Rate limiting: 100 req/15min general, 10 req/min AI endpoints
- Helmet.js security headers
- CORS configured to frontend origin
- Non-root Docker user
- Nginx SSL termination + security headers

---

## 📋 Sample SNP Input Format

```
# Tab-separated (23andMe style)
rs429358    TC
rs1801133   CT
rs9939609   AA
rs4988235   CC

# Or space-separated
rs4680 AG
rs6265 CT
```

---

## ⚠️ Medical Disclaimer

HELIX is an informational tool. Genetic risk scores are based on population studies and do not constitute medical diagnosis. Always consult a licensed physician or genetic counselor for health decisions.

---

## 📜 License

MIT — Built with ❤️ and 🧬

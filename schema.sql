-- ═══════════════════════════════════════════════════════════════
-- HELIX DNA HEALTH AI — PostgreSQL Schema
-- Run this file once to initialize the database:
--   psql -U postgres -d helix_db -f schema.sql
-- ═══════════════════════════════════════════════════════════════

-- Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";   -- fuzzy text search on SNP annotations

-- ───────────────────────────────────────────────────────────────
-- USERS
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email           VARCHAR(255) UNIQUE NOT NULL,
  password_hash   TEXT NOT NULL,
  full_name       VARCHAR(255),
  date_of_birth   DATE,
  sex             VARCHAR(10),             -- 'male' | 'female' | 'other'
  ethnicity       VARCHAR(100),            -- helps with population-specific risk calibration
  is_verified     BOOLEAN DEFAULT FALSE,
  is_active       BOOLEAN DEFAULT TRUE,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);

-- ───────────────────────────────────────────────────────────────
-- DNA UPLOADS
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS dna_uploads (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename        VARCHAR(500) NOT NULL,
  raw_content     TEXT,                    -- stored for re-processing
  snp_count       INTEGER DEFAULT 0,
  file_format     VARCHAR(50),             -- 'vcf' | '23andme' | 'ancestry' | 'text'
  genome_build    VARCHAR(20) DEFAULT 'GRCh38',
  is_processed    BOOLEAN DEFAULT FALSE,
  processing_error TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_dna_uploads_user ON dna_uploads(user_id);

-- ───────────────────────────────────────────────────────────────
-- SNP VARIANTS (parsed from user upload)
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS snp_variants (
  id              BIGSERIAL PRIMARY KEY,
  upload_id       UUID NOT NULL REFERENCES dna_uploads(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rs_id           VARCHAR(30) NOT NULL,    -- e.g. rs429358
  genotype        VARCHAR(10) NOT NULL,    -- e.g. TC, AA, GG
  chromosome      VARCHAR(10),             -- e.g. 1, X, MT
  position        BIGINT,                  -- genomic position
  strand          CHAR(1) DEFAULT '+',
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (upload_id, rs_id)
);

CREATE INDEX idx_snp_variants_upload ON snp_variants(upload_id);
CREATE INDEX idx_snp_variants_user ON snp_variants(user_id);
CREATE INDEX idx_snp_variants_rsid ON snp_variants(rs_id);

-- ───────────────────────────────────────────────────────────────
-- SNP ANNOTATIONS (cached from ClinVar, dbSNP, GWAS)
-- Shared across all users — one row per rs_id
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS snp_annotations (
  rs_id                 VARCHAR(30) PRIMARY KEY,
  gene                  VARCHAR(100),
  chromosome            VARCHAR(10),
  position              BIGINT,
  alleles               VARCHAR(20),         -- ref/alt e.g. A/G
  maf                   DECIMAL(8,6),         -- minor allele frequency
  clinical_significance VARCHAR(200),         -- from ClinVar
  condition             TEXT,                 -- associated disease/trait
  review_status         VARCHAR(200),
  clinvar_id            VARCHAR(50),
  gwas_traits           JSONB,               -- array of GWAS trait associations
  pharmgkb_data         JSONB,               -- pharmacogenomics info
  source                VARCHAR(100) DEFAULT 'clinvar+dbsnp+gwas',
  last_updated          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_snp_annotations_gene ON snp_annotations(gene);
CREATE INDEX idx_snp_annotations_condition ON snp_annotations USING gin(to_tsvector('english', COALESCE(condition,'')));

-- ───────────────────────────────────────────────────────────────
-- DISEASE RISK SCORES (computed per upload)
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS disease_risks (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  upload_id         UUID NOT NULL REFERENCES dna_uploads(id) ON DELETE CASCADE,
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  disease_name      VARCHAR(200) NOT NULL,
  risk_score        DECIMAL(5,2),           -- 0–100
  risk_level        VARCHAR(20),            -- 'low' | 'medium' | 'high'
  contributing_snps JSONB,                  -- array of rs_ids that drove the score
  population_avg    DECIMAL(5,2),           -- for comparison
  percentile        INTEGER,                -- user's percentile vs population
  computed_at       TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (upload_id, disease_name)
);

CREATE INDEX idx_disease_risks_upload ON disease_risks(upload_id);
CREATE INDEX idx_disease_risks_user ON disease_risks(user_id);

-- ───────────────────────────────────────────────────────────────
-- AI ANALYSES (full reports)
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ai_analyses (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  upload_id       UUID NOT NULL REFERENCES dna_uploads(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_text     TEXT NOT NULL,
  report_html     TEXT,                    -- pre-rendered for display
  model_used      VARCHAR(100),
  tokens_used     INTEGER,
  analysis_type   VARCHAR(50) DEFAULT 'full',  -- 'full' | 'cardiovascular' | 'nutrition' | etc.
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_ai_analyses_upload ON ai_analyses(upload_id);
CREATE INDEX idx_ai_analyses_user ON ai_analyses(user_id);

-- ───────────────────────────────────────────────────────────────
-- NUTRITION PLANS (AI-generated, per upload)
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS nutrition_plans (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  upload_id       UUID UNIQUE NOT NULL REFERENCES dna_uploads(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_json       JSONB NOT NULL,          -- { avoid:[], eat:[], supplements:[], meal_plan:{} }
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ───────────────────────────────────────────────────────────────
-- CHAT LOGS
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chat_logs (
  id              BIGSERIAL PRIMARY KEY,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  upload_id       UUID REFERENCES dna_uploads(id) ON DELETE SET NULL,
  session_id      UUID DEFAULT uuid_generate_v4(),
  role            VARCHAR(20) NOT NULL,    -- 'user' | 'assistant'
  content         TEXT NOT NULL,
  tokens          INTEGER,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_chat_logs_user ON chat_logs(user_id);
CREATE INDEX idx_chat_logs_session ON chat_logs(session_id);

-- ───────────────────────────────────────────────────────────────
-- KNOWN SNP DATABASE (static reference, pre-seeded)
-- Contains well-known clinically significant SNPs used for
-- offline risk computation without external API calls
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS known_snp_database (
  rs_id               VARCHAR(30) PRIMARY KEY,
  gene                VARCHAR(100) NOT NULL,
  chromosome          VARCHAR(10),
  alleles             VARCHAR(20),           -- ref/alt
  risk_allele         VARCHAR(5),
  associated_disease  VARCHAR(300) NOT NULL,
  disease_category    VARCHAR(100),          -- 'cardiovascular' | 'metabolic' | 'neurological' | etc.
  risk_description    TEXT,
  effect_size         DECIMAL(8,4),          -- odds ratio or beta
  p_value             DECIMAL(15,10),
  population          VARCHAR(50) DEFAULT 'European',
  evidence_level      VARCHAR(20),           -- 'strong' | 'moderate' | 'preliminary'
  clinvar_significance VARCHAR(100),
  food_interactions   TEXT,                  -- nutrigenomics notes
  drug_interactions   TEXT,                  -- pharmacogenomics notes
  source_study        VARCHAR(300),
  pmid                VARCHAR(20)            -- PubMed ID
);

-- Seed with key SNPs (well-established associations)
INSERT INTO known_snp_database (rs_id, gene, chromosome, alleles, risk_allele, associated_disease, disease_category, risk_description, evidence_level, food_interactions, drug_interactions, pmid) VALUES
  ('rs429358','APOE','19','T/C','C','Alzheimer''s Disease, Cardiovascular Disease','neurological','APOE ε4 allele — 3–4x increased Alzheimer''s risk, elevated LDL cholesterol','strong','Avoid saturated fats; increase omega-3s, antioxidants','Affects statin metabolism','10631141'),
  ('rs7412','APOE','19','C/T','T','Alzheimer''s Disease, Cardiovascular Disease','neurological','APOE ε2 allele — reduces Alzheimer''s risk but raises Familial Dyslipoproteinemia risk','strong','Mediterranean diet recommended','—','10631141'),
  ('rs1801133','MTHFR','1','C/T','T','Folate metabolism disorder, Neural tube defects, Cardiovascular risk','metabolic','C677T variant reduces MTHFR enzyme activity 30–70%; elevated homocysteine','strong','Avoid folic acid (use methylfolate); avoid alcohol; eat dark leafy greens','Methotrexate toxicity risk elevated','14694080'),
  ('rs9939609','FTO','16','T/A','A','Obesity, Type 2 Diabetes','metabolic','AA genotype: ~1.67x higher obesity risk, ~3kg higher BMI on average','strong','Avoid high-calorie dense foods; low glycaemic diet; avoid sugar-sweetened beverages','—','17434869'),
  ('rs4680','COMT','22','G/A','A','Dopamine metabolism, Pain sensitivity, Anxiety, Cognitive function','neurological','Met/Met (AA) — slower dopamine breakdown, better cognitive function but higher stress/pain sensitivity','strong','Avoid excess caffeine; limit alcohol; increase magnesium','Affects opioid analgesic response','11827942'),
  ('rs4988235','LCT','2','C/T','C','Lactose Intolerance','metabolic','CC genotype: lactase enzyme absent in adulthood — cannot digest milk sugar','strong','Avoid dairy / use lactase supplements or lactose-free products','—','11788828'),
  ('rs1800497','ANKK1','11','G/A','A','Dopamine receptor function, Addiction risk, ADHD','neurological','Taq1A variant reduces D2 receptor density ~30%; associated with increased addiction susceptibility','moderate','Avoid alcohol; moderate caffeine; increase tyrosine-rich foods','Affects antipsychotic and Parkinson''s drug response','16399363'),
  ('rs6265','BDNF','11','C/T','T','Depression, Cognitive decline, Memory','neurological','Val66Met variant reduces BDNF secretion; associated with depression and hippocampal volume reduction','moderate','Increase omega-3s, curcumin; regular aerobic exercise critical','—','12700174'),
  ('rs1799945','HFE','6','C/G','G','Hereditary Hemochromatosis (iron overload)','metabolic','H63D variant causes iron accumulation in organs; liver/heart/pancreas damage if untreated','strong','Avoid iron-fortified foods, red meat (limit); avoid vitamin C with meals; no alcohol','Avoid iron supplements','9207785'),
  ('rs1801282','PPARG','3','C/G','G','Type 2 Diabetes, Insulin resistance, Obesity','metabolic','Pro12Ala variant affects fat cell formation and insulin sensitivity','moderate','Mediterranean diet; avoid trans fats; increase olive oil and fish','Affects thiazolidinedione (diabetes drug) efficacy','10889048'),
  ('rs53576','OXTR','3','A/G','A','Social bonding, Stress response, Empathy','neurological','AA genotype associated with lower empathy, higher stress reactivity, less social bonding','moderate','Increase magnesium; avoid caffeine excess; mindfulness beneficial','—','19910785'),
  ('rs1042522','TP53','17','C/G','G','Cancer susceptibility (multiple types)','oncological','Pro72Arg affects p53 apoptotic function; Pro allele associated with reduced cancer cell clearance','moderate','Increase cruciferous vegetables; avoid processed meats; antioxidant-rich diet','—','11875518'),
  ('rs12255372','TCF7L2','10','G/T','T','Type 2 Diabetes','metabolic','Strongest genetic risk factor for T2D; TT genotype 2x risk vs GG','strong','Low glycaemic index diet; avoid refined sugars; increase fibre','Affects sulfonylurea response','16415884'),
  ('rs1815739','ACTN3','11','C/T','T','Athletic performance — power vs endurance','other','XX (TT) genotype: no alpha-actinin-3 in fast-twitch muscle; better endurance, reduced power/sprint ability','strong','Increase protein intake for muscle recovery; creatine may help power athletes','—','12879365'),
  ('rs53576','OXTR','3','A/G','A','Oxytocin receptor — social behaviour','neurological','Affects oxytocin signaling; social cognition, stress management','moderate','Magnesium glycinate supports; probiotics benefit gut-brain axis','—','19910785')
ON CONFLICT (rs_id) DO NOTHING;

-- ───────────────────────────────────────────────────────────────
-- ADMIN / AUDIT LOG
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  action      VARCHAR(100) NOT NULL,
  resource    VARCHAR(200),
  ip_address  INET,
  user_agent  TEXT,
  metadata    JSONB,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_audit_log_user ON audit_log(user_id);
CREATE INDEX idx_audit_log_action ON audit_log(action);
CREATE INDEX idx_audit_log_time ON audit_log(created_at);

-- ───────────────────────────────────────────────────────────────
-- UPDATE TRIGGER (auto-update updated_at)
-- ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trg_nutrition_updated BEFORE UPDATE ON nutrition_plans FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Done
SELECT 'HELIX schema created successfully.' AS status;

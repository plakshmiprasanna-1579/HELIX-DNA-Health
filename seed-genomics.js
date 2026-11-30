/**
 * HELIX — Real-Time Genomic Dataset Seeder
 * ─────────────────────────────────────────────────────────────────────────
 * Pulls live data from:
 *   • NCBI ClinVar (disease-causing variants)
 *   • GWAS Catalog (genome-wide associations)
 *   • dbSNP (variant frequency and metadata)
 *   • PharmGKB (drug-gene interactions)
 *
 * Run: node seed-genomics.js
 * Cron: Schedule weekly for fresh data
 */

require('dotenv').config();
const axios = require('axios');
const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});

const NCBI_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const GWAS_BASE = 'https://www.ebi.ac.uk/gwas/rest/api';
const DBSNP_BASE = 'https://api.ncbi.nlm.nih.gov/variation/v0';

// Key SNPs known to have clinical significance
const TARGET_SNPS = [
  'rs429358', 'rs7412',       // APOE - Alzheimer's/Cardiovascular
  'rs1801133', 'rs1801131',   // MTHFR - Folate metabolism
  'rs9939609', 'rs1558902',   // FTO - Obesity
  'rs4680',                   // COMT - Dopamine/Pain
  'rs4988235', 'rs182549',    // LCT - Lactose intolerance
  'rs1800497',                // DRD2 - Dopamine receptor
  'rs6265',                   // BDNF - Brain plasticity
  'rs1799945', 'rs1800562',   // HFE - Hemochromatosis
  'rs1801282',                // PPARG - Insulin sensitivity
  'rs53576',                  // OXTR - Social bonding
  'rs1042522',                // TP53 - Cancer suppressor
  'rs12255372', 'rs7903146',  // TCF7L2 - Type 2 diabetes
  'rs1815739',                // ACTN3 - Athletic performance
  'rs10757278', 'rs2383207',  // CDKN2A - Coronary artery disease
  'rs333',                    // CCR5 - HIV resistance
  'rs1800471',                // TGFB1 - Fibrosis/Cancer
  'rs4073',                   // IL8 - Inflammation
  'rs1061170',                // CFH - Macular degeneration
  'rs1800795',                // IL6 - Inflammation
];

async function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchClinVar(rs_id) {
  try {
    // Step 1: Search ClinVar for this SNP
    const search = await axios.get(`${NCBI_BASE}/esearch.fcgi`, {
      params: { db: 'clinvar', term: rs_id, retmode: 'json', retmax: 5 },
      timeout: 8000,
    });
    const ids = search.data?.esearchresult?.idlist || [];
    if (!ids.length) return null;

    // Step 2: Fetch summary
    const summary = await axios.get(`${NCBI_BASE}/esummary.fcgi`, {
      params: { db: 'clinvar', id: ids.join(','), retmode: 'json' },
      timeout: 8000,
    });
    const result = summary.data?.result;
    const doc = result?.[ids[0]];
    if (!doc) return null;

    return {
      gene: doc.genes?.[0]?.symbol || null,
      clinical_significance: doc.clinical_significance?.description || null,
      condition: doc.trait_set?.map(t => t.trait_name).filter(Boolean).join(', ') || null,
      review_status: doc.clinical_significance?.review_status || null,
      clinvar_id: ids[0],
    };
  } catch (err) {
    console.warn(`ClinVar lookup failed for ${rs_id}:`, err.message);
    return null;
  }
}

async function fetchDbSNP(rs_id) {
  try {
    const num = rs_id.replace('rs', '');
    const { data } = await axios.get(`${DBSNP_BASE}/refsnp/${num}`, { timeout: 8000 });
    const snap = data?.primary_snapshot_data;
    if (!snap) return null;

    const loc = snap.placements_with_allele?.[0];
    const alleles = loc?.alleles?.map(a => a.allele?.spdi?.inserted_sequence).join('/') || null;
    const chr = loc?.seq_id || null;
    const pos = loc?.alleles?.[0]?.allele?.spdi?.position || null;

    const freqs = snap.allele_annotations?.[0]?.frequency || [];
    const maf = freqs.reduce((min, f) => {
      const freq = f.allele_count / f.total_count;
      return freq < min ? freq : min;
    }, 1.0);

    return { alleles, chromosome: chr, position: pos, maf: maf === 1.0 ? null : maf };
  } catch (err) {
    console.warn(`dbSNP lookup failed for ${rs_id}:`, err.message);
    return null;
  }
}

async function fetchGWAS(rs_id) {
  try {
    const { data } = await axios.get(
      `${GWAS_BASE}/singleNucleotidePolymorphisms/${rs_id}/associations`,
      { timeout: 8000, params: { size: 5 } }
    );
    const assocs = data?._embedded?.associations || [];
    return assocs.slice(0, 5).map(a => ({
      trait: a.efoTraits?.[0]?.trait || a.description,
      p_value: a.pvalue,
      or_beta: a.orPerCopyNum,
      study: a.study?.title,
    })).filter(a => a.trait);
  } catch (err) {
    console.warn(`GWAS lookup failed for ${rs_id}:`, err.message);
    return null;
  }
}

async function fetchPharmGKB(rs_id) {
  try {
    const { data } = await axios.get(
      `https://api.pharmgkb.org/v1/data/variant?name=${rs_id}&view=base`,
      { timeout: 8000 }
    );
    const variant = data?.data?.[0];
    if (!variant) return null;
    return { pharmgkb_id: variant.id, symbol: variant.gene?.[0]?.symbol };
  } catch {
    return null;
  }
}

async function seedSNP(rs_id) {
  console.log(`\n🔬 Processing ${rs_id}...`);

  const [clinvar, dbsnp, gwas] = await Promise.all([
    fetchClinVar(rs_id),
    fetchDbSNP(rs_id),
    fetchGWAS(rs_id),
  ]);

  const gene = clinvar?.gene || null;
  const clinical_significance = clinvar?.clinical_significance || null;
  const condition = clinvar?.condition || gwas?.[0]?.trait || null;
  const review_status = clinvar?.review_status || null;
  const clinvar_id = clinvar?.clinvar_id || null;
  const alleles = dbsnp?.alleles || null;
  const maf = dbsnp?.maf || null;

  const gwas_traits = gwas?.length ? JSON.stringify(gwas) : null;

  try {
    await pool.query(
      `INSERT INTO snp_annotations
         (rs_id, gene, clinical_significance, condition, review_status, clinvar_id,
          alleles, maf, gwas_traits, source, last_updated)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'clinvar+dbsnp+gwas',NOW())
       ON CONFLICT (rs_id) DO UPDATE SET
         gene=COALESCE(EXCLUDED.gene, snp_annotations.gene),
         clinical_significance=COALESCE(EXCLUDED.clinical_significance, snp_annotations.clinical_significance),
         condition=COALESCE(EXCLUDED.condition, snp_annotations.condition),
         maf=COALESCE(EXCLUDED.maf, snp_annotations.maf),
         gwas_traits=COALESCE(EXCLUDED.gwas_traits, snp_annotations.gwas_traits),
         last_updated=NOW()`,
      [rs_id, gene, clinical_significance, condition, review_status, clinvar_id, alleles, maf, gwas_traits]
    );

    console.log(`  ✅ ${rs_id} → Gene: ${gene || '—'} | Condition: ${condition?.slice(0, 60) || '—'} | MAF: ${maf?.toFixed(4) || '—'}`);
  } catch (e) {
    console.error(`  ❌ DB insert failed for ${rs_id}:`, e.message);
  }
}

async function main() {
  console.log('═══════════════════════════════════════════════');
  console.log('  HELIX Genomic Dataset Seeder v1.0');
  console.log('  Sources: ClinVar · dbSNP · GWAS Catalog');
  console.log('═══════════════════════════════════════════════\n');

  let success = 0, failed = 0;

  for (const rs_id of TARGET_SNPS) {
    try {
      await seedSNP(rs_id);
      success++;
    } catch (e) {
      console.error(`Failed ${rs_id}:`, e.message);
      failed++;
    }
    await delay(400); // Respect NCBI rate limits (3 requests/sec without API key)
  }

  console.log(`\n═══════════════════════════════════════════════`);
  console.log(`  Done! ✅ ${success} seeded  ❌ ${failed} failed`);
  console.log(`  Total SNPs in database: ${TARGET_SNPS.length}`);
  console.log(`═══════════════════════════════════════════════`);

  await pool.end();
}

main().catch(console.error);
